import { wakeDir } from './wake-dir.js';
import { adapterFor } from './agents/index.js';
import { retryRetryable } from './wake-retry.js';

// Deliver a PR check-status transition nudge to the owning session, treating a
// DORMANT session exactly like an idle-but-live one — dormancy is only a RAM
// optimization (James: "behaviour should be the same for a dormant session as with
// an idle-but-live session"). ONE routing that branches on the target at fire time:
//   - LIVE (tmuxFor truthy): hand the nudge to paneDeferral, which pastes it into
//     the pane when the composer is confirmed empty and HOLDS it when the human is
//     mid-prompt (a paste lands at the cursor and would fuse with their draft).
//   - DORMANT (a mapping entry, not archived, not snoozed, no live tmux): wake it via
//     resume(). When we OWN the relaunch AND the agent's buildResume threads the intent
//     (Claude), the SAME nudge rides the resume intent so it auto-runs unattended with
//     no paste race against a booting agent (mirrors wakeCommentedSnooze). Otherwise —
//     a Codex resume (intent is a silent no-op) or ANY joined resume (coalescing ignores
//     our intent) — the nudge is pasted into the now-live pane after resume() resolves.
//   - ARCHIVED, SNOOZED, or GONE: do NOTHING — the board toast the caller already broadcast is
//     the only signal. The archived guard is load-bearing: prLinks()/entryFor()
//     surface archived entries (archive keeps the mapping entry) and resume() drops
//     archivedAt via resumeEntry, so waking one would resurrect a session that has
//     left the board — the same `!archivedAt` exclusion activeEntries() and
//     dueCommentedSnoozes() enforce.
//
// This is self-contained (its own resolveResumeDir/resume block, mirroring
// snooze-wake-runner rather than delegating to runSessionAction) so the two
// concurrency guards below can sit SYNCHRONOUSLY immediately before resume() — the
// only place they close their windows. Deps injected (no session-manager import).
// Returns the mode: 'live' (pasted) | 'held' (live pane, queued behind a draft or dialog) | 'dormant' | 'dormant-held' (woken, line queued) | 'skip' (archived/gone) | 'error' (resume
// failed). Only 'dormant' warrants the caller's rebuild(); 'error' must NOT rebuild
// (nothing woke) and is surfaced via onError instead. A retryable refusal reruns
// the whole attempt after a backoff (wake-retry.js), so every guard below sees the
// entry as it is then; onError fires once, after the retries run out.
export async function deliverPrNudge(ev, entry, deps) {
  try {
    return await retryRetryable((i) => attemptPrNudge(ev, i === 0 ? entry : deps.sessionManager.entryFor(ev.ownerId), deps), deps.retry);
  } catch (err) {
    if (!wakeFailures.has(err)) throw err;
    deps.onError?.(ev, err);
    return 'error';
  }
}

const wakeFailures = new WeakSet();
const wakeFailure = (err) => {
  const e = err instanceof Error ? err : new Error(String(err));
  wakeFailures.add(e);
  return e;
};

async function attemptPrNudge(ev, entry, deps) {
  const { message, tmuxFor, socketFor, sessionManager, paneDeferral, onSent } = deps;
  const id = ev.ownerId;

  const target = tmuxFor(id);
  if (target) {
    const sent = await paneDeferral.deliverOrDefer({ id, text: message, tmux: target, socket: socketFor(id), onSent });
    return sent === 'deferred' ? 'held' : 'live';
  }

  // Not live: archived (entry with archivedAt), snoozed (entry with snooze), or gone
  // (no entry) is board-toast-only. Snooze short-circuits here alongside archived so a
  // snoozed card never runs resolveResumeDir/resume below — a PR transition must not touch a card the user has snoozed.
  if (!entry || entry.archivedAt || entry.snooze) return 'skip';

  // Resolve the launch dir — the LAST await before resume(). A worktree dir created by
  // Agent Wrangler may have been cleaned up post-archive; recreate it (the transcript
  // lives under ~/.claude, so the conversation resumes), falling back to home.
  const dir = await wakeDir(entry, id);

  // ---- SYNCHRONOUS COMMIT BLOCK: NO await from here through resume() initiation. ----
  // FIX 1 — Archive-races-wake TOCTOU. resolveResumeDir above yielded; during that
  // window a user's archive WS message can set archivedAt on this entry, and
  // resume() → resumeEntry drops archivedAt, resurrecting a session that has left the
  // board. Re-read the entry FRESH here and, with NO await between this check and
  // resume() below, Node's single thread cannot interleave the archive handler: the
  // check→commit runs to completion in one turn, and resume() registers its _resuming
  // coalescing slot synchronously before its own first await, so the archived
  // exclusion and the resume commit are indivisible. Archived (or snoozed) in the window
  // ⇒ abort to board-toast-only (no resume, no onError). A dedicated claim TOKEN (like
  // snooze's clearSnooze) is NOT needed: snooze's token arbitrates two actors racing to
  // DELIVER ONE note; here the only contended mutation is un-archiving via resume(), and
  // the synchronous re-check + resume()'s own coalescing already make it atomic. A
  // snoozed session (Boolean(entry.snooze)) is excluded from the wake exactly like an
  // archived one — a PR transition is board-toast-only while the user has it snoozed —
  // and re-reading here also catches a snooze that lands during the resume-dir await.
  const fresh = sessionManager.entryFor(id);
  if (!fresh || fresh.archivedAt || fresh.snooze) return 'skip';

  // FIX 2 — Nudge lost to resume() coalescing (the important one). resume() returns
  // the IN-FLIGHT promise for a card id and IGNORES a later caller's opts.intent. If a
  // manual Resume (no intent) is already in _resuming, our resume(id, dir, {intent})
  // JOINS it and the nudge — the one signal meant to drive the fix — is silently,
  // PERMANENTLY dropped (diffCheckStatus already consumed the transition so it never
  // re-fires; the join SUCCEEDS so onError never runs). Detect ownership SYNCHRONOUSLY
  // right before resume() (no await, so it can't flip under us). The intent carries the
  // nudge ONLY when we OWN the relaunch AND this agent's buildResume threads the intent
  // into the relaunch command — true for Claude (`claude --resume -- <intent>`), false
  // for Codex (`codex resume` takes no trailing prompt, so the intent is a silent
  // no-op). Read the capability off the adapter (self-documenting, vs hardcoding an
  // agent-name string here). In every other dormant case — any Codex resume, or ANY
  // joined resume of either agent (coalescing ignores our intent) — deliver the nudge by
  // pasting into the now-live pane via paneDeferral after resume() resolves (the joined
  // result carries the live tmux; its socket is on the entry resume() _save()s before
  // returning). We NEVER do both — intentCarriesNudge ⇒ intent already carried it ⇒ no
  // paste — so there's no double delivery. Same-owner PRs transitioning in one sweep
  // also benefit: the first OWNS, each later one JOINS and delivers its own distinct
  // nudge, so every transition is delivered rather than the second silently coalesced.
  const owned = !sessionManager.isResuming(id);
  const intentCarriesNudge = owned && adapterFor(fresh.agent).resumeCarriesIntent;
  const res = await sessionManager.resume(id, dir, { intent: message, reason: 'pr-nudge' }).catch((err) => { throw wakeFailure(err); });
  if (!intentCarriesNudge) {
    const tmux = res?.tmux ?? tmuxFor(id);
    const socket = sessionManager.entryFor(id)?.socket ?? '';
    // No explicit pane-readiness wait here: waitForPaneReady lives in the
    // control-handlers layer, which this leaf runner must not import — so this
    // mirrors the joined path's exact timing and shares its paste-timing residual.
    if (!tmux) throw wakeFailure(new Error('resume produced no live pane to deliver the PR nudge'));
    const sent = await paneDeferral.deliverOrDefer({ id, text: message, tmux, socket, onSent }).catch((err) => { throw wakeFailure(err); });
    if (sent === 'deferred') return 'dormant-held';
  }
  return 'dormant';
}
