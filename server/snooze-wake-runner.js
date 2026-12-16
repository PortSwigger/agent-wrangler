import { wakeDir } from './wake-dir.js';
import { sendText as defaultSendText } from './tmux-scraper.js';
import { descendantIdsOf } from './control/handlers/archive.js';
import { retryRetryable } from './wake-retry.js';
import { adapterFor } from './agents/index.js';
import { waitForComposerReady as defaultWaitForComposerReady, ensureSubmitted as defaultEnsureSubmitted } from './pane-ready.js';

// Automated snooze wake. A snooze that has ELAPSED (until <= now) AND carries a
// non-empty comment auto-wakes: the note is delivered auto-submitted and the snooze
// cleared. A comment-less elapsed snooze is left exactly as before — it renders amber
// and waits for a human — so this never changes comment-less behavior. An ARCHIVED
// session is never a wake candidate: archive() keeps the mapping entry (and its
// snooze) rather than deleting it, so without this guard an archived+commented+due
// snooze would resurrect a session that has left the board — mirror activeEntries'
// `!archivedAt` filter here. Pure so the "which snoozes are due" rule is unit-testable.
// `entries` is [sessionId, entry] pairs.
export function dueCommentedSnoozes(entries, now) {
  const out = [];
  for (const [sessionId, entry] of entries) {
    if (!entry || entry.archivedAt) continue; // archived sessions never auto-wake
    const snooze = entry.snooze;
    if (!snooze || typeof snooze.until !== 'number' || snooze.until > now) continue;
    const comment = typeof snooze.comment === 'string' ? snooze.comment.trim() : '';
    if (comment) out.push({ sessionId, comment });
  }
  return out;
}

// Wake ONE due commented snooze and deliver its note automatically. Mirrors
// runSessionAction's live/dormant/gone branching, but this is the AUTOMATED path so
// the note is auto-submitted:
//   - LIVE (tmux alive): sendText (paste + Enter) into the pane.
//   - DORMANT (mapping entry, no live tmux): resume with the comment as the
//     `-- <prompt>` intent so it auto-runs unattended. Where the intent is not carried
//     (an agent whose resume takes no prompt, such as Codex, or a resume joined to one
//     already in flight) the note is pasted into the woken pane instead. Contrast Part C2's MANUAL WS-resume, which prefills WITHOUT
//     Enter and passes NO intent — the two dormant-wake paths are distinct on purpose.
//   - GONE (entry forgotten, or its snooze cleared/changed since the due-scan): skip.
//     (Archived sessions keep their entry but are excluded upstream by
//     dueCommentedSnoozes, so they never reach here.)
// CLAIM IS DELIVERY: the comment is read into a local, then a SINGLE clearSnooze runs
// in the same synchronous block BEFORE either branch delivers, and its return value is
// the claim token — we proceed ONLY if we actually removed the snooze. Ordering matters
// — the WS snoozeClearHandler / resumeHandler wake the SAME session and also claim via
// clearSnooze; whichever actor's clearSnooze returns true owns the one delivery. If a
// human already claimed it, our clearSnooze returns false and we skip entirely (no
// resume, no sendText) rather than double-deliver. Symmetrically, once we claim, a
// concurrent manual wake sees clearSnooze→false and stands down. Single-threaded ⇒
// exactly one winner. An already-empty comment (cleared/changed since the due-scan)
// also short-circuits to skip before the claim.
// Deps injected (no session-manager import), like runSessionAction.
export async function wakeCommentedSnooze(sessionId, deps) {
  const { sessionManager, tmuxFor, socketFor } = deps;
  const sendText = deps.sendText ?? defaultSendText;

  const entry = sessionManager.entryFor(sessionId);
  const comment = typeof entry?.snooze?.comment === 'string' ? entry.snooze.comment.trim() : '';
  if (!comment) return { sessionId, mode: 'skip' }; // cleared/changed since the due-scan

  // clearSnooze is the atomic delivery CLAIM: read the comment and claim it in the
  // SAME synchronous block (no await between). If a HUMAN wake already claimed this
  // session (clearSnooze returns false), skip ENTIRELY — do NOT resume, do NOT
  // deliver; the manual side (snoozeClearHandler / resumeHandler) owns the single
  // delivery. Single-threaded ⇒ exactly one actor wins the claim ⇒ exactly one
  // delivery. The comment used below is the local read captured BEFORE the clear.
  const claimed = sessionManager.clearSnooze(sessionId);
  if (!claimed) return { sessionId, mode: 'skip' };
  sessionManager.clearSnoozeDescendants(descendantIdsOf(sessionId, sessionManager));

  // LIVE: deliver into the running pane (paste + Enter). We already own the claim, so
  // a concurrent Unsnooze that arrives now sees clearSnooze→false and won't re-paste.
  const target = tmuxFor(sessionId);
  if (target) {
    await sendText(target, comment, socketFor(sessionId));
    return { sessionId, mode: 'live' };
  }

  // DORMANT/suspended: resume with the comment as the relaunch prompt (auto-runs).
  // Resolve the launch dir by the LIVE id (transcript bucket), recreating a
  // cleaned-up worktree dir since there's no interactive prompt here — the
  // transcript lives under ~/.claude, so the conversation still resumes.
  const dir = await wakeDir(entry, sessionId);
  // Already CLAIMED above (clearSnooze before either branch) — deliver via the resume
  // intent so it auto-runs unattended, or paste it where the intent is not carried.
  try {
    await resumeWithNote(sessionId, dir, comment, sessionManager.entryFor(sessionId) ?? entry, deps);
  } catch (err) {
    if (err?.retryable !== true) throw err;
    // A retryable refusal is retried in the background so the serial sweep is not
    // held for minutes. The claim is already ours, so each attempt re-reads the entry:
    // archived or snoozed again cancels; a session woken meanwhile gets the note pasted.
    retryRetryable((i) => (i === 0 ? Promise.reject(err) : retryClaimedSnooze(sessionId, comment, deps)), deps.retry)
      .then((mode) => (mode === 'live' || mode === 'dormant' ? deps.onRetryWoken?.() : undefined))
      .catch((retryErr) => deps.onWakeError?.(sessionId, retryErr))
      .catch(() => {});
    return { sessionId, mode: 'retrying' };
  }
  return { sessionId, mode: 'dormant' };
}

async function retryClaimedSnooze(sessionId, comment, deps) {
  const { sessionManager, tmuxFor, socketFor } = deps;
  const sendText = deps.sendText ?? defaultSendText;
  const entry = sessionManager.entryFor(sessionId);
  if (!entry || entry.archivedAt || entry.snooze) return 'skip';
  const live = tmuxFor(sessionId);
  if (live) {
    await sendText(live, comment, socketFor(sessionId));
    return 'live';
  }
  const dir = await wakeDir(entry, sessionId);
  const fresh = sessionManager.entryFor(sessionId);
  if (!fresh || fresh.archivedAt || fresh.snooze) return 'skip';
  const woken = tmuxFor(sessionId);
  if (woken) {
    await sendText(woken, comment, socketFor(sessionId));
    return 'live';
  }
  await resumeWithNote(sessionId, dir, comment, fresh, deps);
  return 'dormant';
}

async function resumeWithNote(sessionId, dir, comment, entry, deps) {
  const { sessionManager, tmuxFor, socketFor } = deps;
  const sendText = deps.sendText ?? defaultSendText;
  const carried = !sessionManager.isResuming?.(sessionId) && adapterFor(entry.agent).resumeCarriesIntent;
  const res = await sessionManager.resume(sessionId, dir, { intent: comment, reason: 'snooze-wake' });
  if (carried) return;
  const tmux = res?.tmux ?? tmuxFor(sessionId);
  if (!tmux) throw new Error('Session resumed but produced no live pane to deliver the snooze note into.');
  const socket = socketFor(sessionId);
  const waitForComposerReady = deps.waitForComposerReady ?? defaultWaitForComposerReady;
  const ensureSubmitted = deps.ensureSubmitted ?? defaultEnsureSubmitted;
  if (!await waitForComposerReady(tmux, socket, entry.agent)) {
    throw new Error('Woke the session but its terminal input is not ready, so the snooze note was not sent.');
  }
  await sendText(tmux, comment, socket);
  if (!await ensureSubmitted(tmux, socket, { text: comment, agent: entry.agent })) {
    throw new Error('Woke the session but could not confirm the snooze note started a turn.');
  }
}

// The tick: wake every due commented snooze, isolating failures so one bad wake can't
// abort the sweep (each iteration is try/caught — a throw never aborts the rest of the
// due set). On a failure we DON'T silently retry forever: a permanently-unresumable
// commented snooze (deleted/expired transcript) would otherwise re-select and re-throw
// every tick with no UI signal, unlike the manual resume path which surfaces one
// "Resume failed" toast and stops. So mirror that: CLEAR the failed snooze (so it isn't
// re-selected next tick) and surface it via deps.onWakeError (the caller broadcasts a
// snooze-wake-error toast naming the session, the schedule-error channel's twin). Both
// steps are themselves guarded so neither can crash the sweep. Returns the count woken
// so the caller can batch one rebuild.
export async function fireDueSnoozeWakes(deps, now = Date.now()) {
  let woken = 0;
  for (const { sessionId } of dueCommentedSnoozes(deps.entries(), now)) {
    try {
      const { mode } = await wakeCommentedSnooze(sessionId, deps);
      if (mode === 'live' || mode === 'dormant') woken += 1;
    } catch (err) {
      try { deps.sessionManager.clearSnooze(sessionId); } catch { /* best effort */ }
      try { deps.onWakeError?.(sessionId, err); } catch { /* surfacing must never crash the sweep */ }
    }
  }
  return woken;
}

// Build the guarded tick that the 30s poll calls. fireDueSnoozeWakes runs serially
// and each dormant wake does a full resume (spawn tmux + CLI), so on a restart a
// backlog of past-due commented snoozes can make one sweep exceed the 30s interval.
// Without a guard the next tick would re-select the not-yet-processed sessions and
// resume them CONCURRENTLY with the still-running sweep — resuming the same session
// twice (the second killForSession kills the first agent; the note lands twice). The
// in-flight guard makes a tick that arrives mid-sweep a no-op. Returns { skipped }
// (else { skipped:false, woken }) so the skip is observable/testable. onWoken runs
// (the caller's rebuild) only after a sweep that woke something. Scoped to THIS tick —
// the schedule tick's semantics are untouched.
export function createSnoozeWakeSweeper(deps, { onWoken } = {}) {
  let sweeping = false;
  return async function sweep(now = Date.now()) {
    if (sweeping) return { skipped: true };
    sweeping = true;
    try {
      const woken = await fireDueSnoozeWakes({ ...deps, onRetryWoken: onWoken ? () => onWoken(1) : undefined }, now);
      if (woken && onWoken) await onWoken(woken);
      return { skipped: false, woken };
    } finally {
      sweeping = false;
    }
  };
}
