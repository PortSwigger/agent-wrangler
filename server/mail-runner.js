import { deliverMailNotification } from './mailbox-delivery.js';
import { composeMailNotification } from './mail-notification.js';
import { COMPOSER_BLOCKED_REASON } from './pane-deferral.js';
import { log as defaultLog } from './log.js';

// A held notification is silent by design, so one stuck for good looks exactly
// like one waiting out a long turn. After this long, say why — once.
export const DEFER_LOG_AFTER_MS = 60_000;
// A notification held this long by a non-empty prompt box is surfaced on the
// card: the human is the only one who can clear it, and the log line is not
// where they look.
export const DRAFT_SURFACE_AFTER_MS = 120_000;
// A recipient not deferred for this long has been delivered, read or dropped by
// some other path, so its next deferral starts a fresh episode. Comfortably
// above the ~10s settle retry so a live episode is never split.
const DEFER_EPISODE_GAP_MS = 30_000;

// Per-recipient deferral episodes, logged once each when they outlast
// DEFER_LOG_AFTER_MS. An episode lasts while ANY message it has seen is still
// unread: mail joining a held batch, or a read_mail({id}) of part of it, keeps
// it going; a drain to zero followed by fresh mail starts a new one. In memory:
// a restart starts the clock again, which only delays a log line.
export function createDeferralTracker({ log = defaultLog } = {}) {
  const episodes = new Map();
  return {
    deferred(to, reason, now, unreadIds = []) {
      let ep = episodes.get(to);
      const sameBatch = ep && (unreadIds.length
        ? unreadIds.some((id) => ep.unread.has(id))
        : ep.unread.size === 0);
      if (!sameBatch || now - ep.lastAt > DEFER_EPISODE_GAP_MS) {
        ep = { since: now, logged: false };
        episodes.set(to, ep);
      }
      ep.unread = new Set(unreadIds);
      ep.lastAt = now;
      // The reason can flip (busy, then idle with a draft); only an unbroken
      // run of the draft reason counts towards surfacing it.
      if (reason?.startsWith(COMPOSER_BLOCKED_REASON)) ep.draftSince ??= now;
      else ep.draftSince = null;
      if (!ep.logged && now - ep.since >= DEFER_LOG_AFTER_MS) {
        ep.logged = true;
        log(`[mail] notification to ${to} deferred ${Math.round((now - ep.since) / 1000)}s: ${reason || 'unknown reason'}`);
      }
    },
    // True while a live episode has been held by a draft for DRAFT_SURFACE_AFTER_MS.
    // Cleared by resolved() on delivery, or once the episode stops being retried.
    draftBlocked(to, now = Date.now()) {
      const ep = episodes.get(to);
      return !!ep && ep.draftSince != null
        && now - ep.lastAt <= DEFER_EPISODE_GAP_MS
        && now - ep.draftSince >= DRAFT_SURFACE_AFTER_MS;
    },
    resolved(to) { episodes.delete(to); },
    prune(now) {
      for (const [to, ep] of episodes) if (now - ep.lastAt > DEFER_EPISODE_GAP_MS) episodes.delete(to);
    },
  };
}

// Process every due settle window and notify live recipients over their transport.
// Terminal delivery protects drafts and dialogs; Claude's paste fallback waits idle.
// Dormant mail stays unread and is retried until the session is resumed.
// `takeDueSettles` durably marks attempts in progress and load recovery re-opens
// them after a server restart. The in-flight guard prevents overlapping sweeps.
// Isolates failures per recipient so one bad delivery can't abort the sweep.
//
// Info mail never starts a turn: a batch with no new action mail waits, unread
// and still due, until its recipient's board status says it is mid-turn, and is
// then taken on that sweep, without waiting out its settle window, and delivered
// the way action mail reaches a working session. Action recipients go first so a
// slow info delivery never delays them. Without a `statusFor` dep nothing is held.
export async function sweepDueSettles(deps, now = Date.now()) {
  const { mailStore, onError, deferrals } = deps;
  let notified = 0;
  const reopen = new Set();
  const infoGate = deps.statusFor ? (to) => {
    const entry = deps.sessionManager.entryFor(to);
    if (!entry || entry.archivedAt) return undefined;
    return deps.statusFor(to) === 'working' ? 'now' : 'hold';
  } : undefined;
  const due = mailStore.takeDueSettles(now, infoGate)
    .map((to) => ({ to, infoOnly: !!deps.statusFor && !mailStore.promptPending(to) }))
    .sort((a, b) => a.infoOnly - b.infoOnly);
  for (const { to, infoOnly } of due) {
    try {
      const pending = mailStore.unreadMessages(to);
      if (!pending.length) {
        mailStore.clearSettle(to);
        deferrals?.resolved(to);
        continue;
      }
      const mode = await deliverMailNotification(to, composeMailNotification(pending), infoOnly ? { ...deps, infoOnly: true } : deps);
      if (mode.mode === 'skip') {
        mailStore.markUndeliverable(to);
        deferrals?.resolved(to);
      } else if (mode.mode === 'error') {
        // Re-arm a fresh settle window after failed delivery.
        reopen.add(to);
        onError?.(to, new Error(mode.error || 'mail delivery failed'));
      } else if (mode.mode === 'deferred') {
        reopen.add(to);
        if (infoOnly) deferrals?.resolved(to);
        else deferrals?.deferred(to, mode.reason, now, pending.map((m) => m.id));
      } else {
        mailStore.markNotified(to, now);
        deferrals?.resolved(to);
        notified += 1;
      }
    } catch (err) {
      reopen.add(to);
      try { onError?.(to, err); } catch { /* surfacing must never crash the sweep */ }
    }
  }
  mailStore.reopenSettles([...reopen], now);
  deferrals?.prune(now);
  return notified;
}

// Build the guarded tick. A recent-resume MCP readiness wait can outlast the
// poll cadence, so overlapping sweeps are skipped.
export function createMailSettleSweeper(deps) {
  let sweeping = false;
  deps = { deferrals: createDeferralTracker({ log: deps.log }), ...deps };
  return async function sweep(now = Date.now()) {
    if (sweeping) return { skipped: true };
    sweeping = true;
    try {
      const notified = await sweepDueSettles(deps, now);
      return { skipped: false, notified };
    } finally {
      sweeping = false;
    }
  };
}
