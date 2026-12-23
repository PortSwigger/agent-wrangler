import { classifyPane } from './tmux-scraper.js';
import { adapterFor } from './agents/index.js';
import { sendText as defaultSendText, capturePaneStyled as defaultCapture, classify as defaultClassify } from './tmux-scraper.js';
import { codexComposerDiagnostic } from './agents/composer-parsers.js';
import { paneComposerIsEmpty } from './ghost-suggestion.js';
import { paneHeld as defaultPaneHeld } from './pane-ready.js';

// Hold an AUTOMATED pane notification back while the human is mid-prompt.
//
// Every paste lands at the composer's cursor, so a PR nudge arriving while
// someone is half-way through typing splices itself into their draft — and the
// Enter that follows submits the fused text as one prompt. `/model` already
// refuses to paste for exactly this reason (set-session-model.js); this is the
// same guard applied to the notifications the SERVER decides to send: the PR
// lines in index.js, deliverPrNudge, and the mailbox announcement. A message a
// human deliberately sends from the board composer (deliverMessage) is NOT
// routed through here — they chose to send it, and it carries its own
// clearComposer semantics for the interrupt-restore case.
//
// Fail-safe direction is the whole design: `paneComposerIsEmpty` confirms
// emptiness and answers false for an unreadable capture, a missing composer
// line or a pane it could not parse, so ANY doubt defers. A deferred
// notification costs a delay; a pasted one corrupts a prompt the human is
// about to send.
//
// Deferral is unbounded in TIME on purpose — a transition never re-fires (the
// notifier's diff baselines consume it), so an expiry would silently drop the
// one signal auto-fix-checks runs on. It is bounded in SIZE only, as a memory
// backstop. The queue is in-memory: a restart drops it, which is the accepted
// trade for not adding a JSON store for text whose board toast already fired.
export const MAX_PENDING_PER_CARD = 200;

// The defer reason for a prompt box that holds (or may hold) an unsent draft.
// Exported so the mail deferral tracker can tell it from a merely busy session.
export const COMPOSER_BLOCKED_REASON = 'composer not confirmed empty';

// Enough pane history for both composer parsing and the working-state marker.
const CAPTURE_LINES = 60;

export function createPaneDeferral({
  tmuxFor, socketFor, agentFor = () => 'claude',
  statusFor = () => null,
  readyFor = () => true,
  onBlocked = () => {},
  onReady = () => {},
  sendText = defaultSendText,
  capture = defaultCapture,
  classify = defaultClassify,
  paneHeld = defaultPaneHeld,
} = {}) {
  // card id -> lines awaiting a clear composer, oldest first.
  const pending = new Map();
  // Card ids a drain is currently committing. Two overlapping drains would
  // otherwise both read the same queue and paste it twice.
  const inFlight = new Set();

  function enqueue(id, notice) {
    const q = pending.get(id) || [];
    // A repeat of the line already at the tail says nothing new — the same
    // poll-driven transition can be re-detected while the queue waits.
    const tail = q.at(-1);
    if (tail?.text !== notice.text) q.push({ ...notice, onSent: notice.onSent ? [notice.onSent] : [] });
    else if (notice.onSent) tail.onSent.push(notice.onSent);
    while (q.length > MAX_PENDING_PER_CARD) q.shift();
    pending.set(id, q);
  }

  // Why the pane is not ready for a notification, or null when it is. The
  // reason is for a log line only; every non-null answer defers.
  async function blocker(id, tmux, socket, deferWhileWorking = false, allowWhileWorking = false, requireWorking = false) {
    try {
      if (!readyFor(id) || paneHeld(tmux)) return 'agent still starting';
      const agent = agentFor(id);
      // PR notices can reach an active turn. Mail retains its agent-specific
      // timing policy, but both routes require clear input and no dialog.
      const allowWorking = !deferWhileWorking || (allowWhileWorking && adapterFor(agent).terminal.allowWhileWorking);
      const canNotify = (status) => (status === 'idle' && !requireWorking) || (allowWorking && status === 'working');
      const status = statusFor(id);
      const boardBlocker = status != null && !canNotify(status) ? `board status ${status}` : null;
      if (boardBlocker && agent !== 'codex') return boardBlocker;
      const pane = await capture(tmux, CAPTURE_LINES, socket);
      if (!pane) return boardBlocker || 'pane capture empty';
      const paneState = classifyPane(pane, agent, { tailLines: CAPTURE_LINES, strictWorking: true }, classify);
      const rejection = (reason) => agent === 'codex'
        ? `${reason}: ${JSON.stringify(codexComposerDiagnostic(pane, { approvalSelector: paneState.waitingReason === 'permission' }))}`
        : reason;
      if (boardBlocker) return rejection(boardBlocker);
      if (!canNotify(paneState.status)) return rejection(`pane classified ${paneState.status}`);
      if (!paneComposerIsEmpty(pane, agent, { allowWhileWorking: allowWorking })) return rejection(COMPOSER_BLOCKED_REASON);
      return null;
    } catch (err) {
      return `pane check failed: ${err?.message || err}`;
    }
  }

  // Paste `text` into the card's pane if its composer is confirmed empty,
  // otherwise queue it for the next drain. `tmux`/`socket` override the lookup
  // for a pane the caller already holds (deliverPrNudge's post-resume handle,
  // which tmuxFor may not report yet). `onDefer(reason)` hears why a delivery
  // was held back; `onSent()` hears when a deferred line is later pasted.
  // Returns 'sent' | 'deferred'.
  // `allowWhileWorking` lets Codex mail through the notification gate during a
  // turn, while still checking for dialogs and a confirmed-empty composer.
  // `requireWorking` (info mail, never queued) refuses an idle pane as well, so
  // the paste can only join a turn that is already running.
  async function deliverOrDefer(options) {
    const { id } = options;
    if (inFlight.has(id)) {
      if (options.queueOnDefer !== false) enqueue(id, { deferWhileWorking: false, allowWhileWorking: false, canDeliver: () => true, ...options });
      options.onDefer?.('notification delivery in progress');
      return 'deferred';
    }
    inFlight.add(id);
    try { return await deliver(options); }
    finally { inFlight.delete(id); }
  }

  async function deliver({ id, text, tmux, socket, deferWhileWorking = false, allowWhileWorking = false, requireWorking = false, queueOnDefer = true, beforeSend, onDefer, onSent, canDeliver = () => true }) {
    const defer = (reason) => {
      if (queueOnDefer) enqueue(id, { text, deferWhileWorking, allowWhileWorking, beforeSend, onSent, canDeliver });
      try { onBlocked(id, reason); } catch {}
      try { onDefer?.(reason); } catch { /* a reporting hook must never change delivery */ }
      return 'deferred';
    };
    const name = tmux ?? tmuxFor?.(id) ?? null;
    // No pane means no draft to protect and nothing to paste into: queue it and
    // let the drain deliver once the card is live again. Deliberately no
    // capture here — a dormant card must cost zero tmux execs.
    if (!name) return defer('no tmux target');
    const sock = socket ?? socketFor?.(id) ?? '';
    const before = await blocker(id, name, sock, deferWhileWorking, allowWhileWorking, requireWorking);
    if (before) return defer(before);
    if (beforeSend) {
      try {
        if (await beforeSend() === false) return defer('beforeSend declined');
      } catch (err) {
        return defer(`beforeSend failed: ${err?.message || err}`);
      }
      const after = await blocker(id, name, sock, deferWhileWorking, allowWhileWorking, requireWorking);
      if (after) return defer(`${after} (after beforeSend)`);
    }
    if (!canDeliver()) return defer('no longer deliverable');
    try {
      await sendText(name, text, sock);
    } catch (err) {
      // The pane died between capture and paste. Persistent mail retries from
      // its mailbox; other callers keep the notification in this queue.
      return defer(`paste failed: ${err?.message || err}`);
    }
    onReady(id);
    return 'sent';
  }

  function prunePending(id) {
    const lines = (pending.get(id) || []).filter((line) => line.canDeliver());
    if (lines.length) pending.set(id, lines);
    else pending.delete(id);
    return lines;
  }

  // Re-check every card holding queued lines and deliver those whose composer
  // has since cleared, as ONE paste each. Costs nothing when the map is empty,
  // which is the normal state. Returns the ids delivered.
  async function drain() {
    const delivered = [];
    for (const id of [...pending.keys()]) {
      if (inFlight.has(id)) continue;
      const q = prunePending(id);
      if (!q.length) continue;
      const name = tmuxFor?.(id) ?? null;
      if (!name) continue;
      const sock = socketFor?.(id) ?? '';
      inFlight.add(id);
      try {
        // Snapshot before the await: anything enqueued while the paste is in
        // flight belongs to the next drain, not this one.
        const lines = [...q];
        const groups = new Map();
        for (const line of lines) {
          const key = `${line.deferWhileWorking}:${line.allowWhileWorking}`;
          if (!groups.has(key)) groups.set(key, []);
          groups.get(key).push(line);
        }
        const ready = new Set();
        let needsRecheck = false;
        for (const group of groups.values()) {
          const { deferWhileWorking, allowWhileWorking } = group[0];
          const reason = await blocker(id, name, sock, deferWhileWorking, allowWhileWorking);
          if (reason) { onBlocked(id, reason); continue; }
          for (const line of group) {
            try {
              needsRecheck ||= Boolean(line.beforeSend);
              if (!line.beforeSend || await line.beforeSend() !== false) ready.add(line);
            } catch {}
          }
        }
        if (needsRecheck) {
          for (const group of groups.values()) {
            const { deferWhileWorking, allowWhileWorking } = group[0];
            if (group.some((line) => ready.has(line))) {
              const reason = await blocker(id, name, sock, deferWhileWorking, allowWhileWorking);
              if (!reason) continue;
              onBlocked(id, reason);
              for (const line of group) ready.delete(line);
            }
          }
        }
        const eligible = new Set(prunePending(id));
        const sending = lines.filter((line) => ready.has(line) && eligible.has(line));
        if (!sending.length) continue;
        // One bracketed paste (pasteBlock), so a backlog arrives as a single
        // turn — two back-to-back pastes to one pane interleave, which is the
        // same hazard index.js's checkStatusKeys suppression already guards.
        await sendText(name, sending.map((line) => line.text).join('\n'), sock);
        const rest = pending.get(id).filter((line) => !sending.includes(line));
        if (rest.length) pending.set(id, rest);
        else pending.delete(id);
        onReady(id);
        for (const line of sending) for (const cb of line.onSent) { try { cb(); } catch {} }
        delivered.push(id);
      } catch {
        // Keep the queue; the next drain retries.
      } finally {
        inFlight.delete(id);
      }
    }
    return delivered;
  }

  return {
    deliverOrDefer,
    drain,
    pending: (id) => (pending.get(id) || []).map((line) => line.text),
    pendingCount: () => [...pending.values()].reduce((n, q) => n + q.length, 0),
  };
}
