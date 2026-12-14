import { settledStatus } from './settled-status.js';

// One poll of the board's finish tracking for one session (app.js
// trackJustFinished): returns what to remember for the next poll and whether
// the session just finished, which raises the done alarm and the finish chime.
//
// A turn that ends with background work still running (hasBackgroundShell: a
// background shell, monitor or MCP task) is not a finish: the card reads 'job' and
// the session is held as `awaiting`. It finishes when that work has gone while
// the session is still idle; going back to working first drops the hold, and
// only its real finish fires.
//
// The background flag is taken as each poll reads it, the same as the 'job'
// label on the card (util.js displayStatus). It is not held for a second poll:
// the server sends a new state only when something changed, so a second
// reading that agrees may never come, and the done alarm would never fire.
//
// prev: the last poll's settled record { status, awaiting }, or undefined.
// last: the last poll's raw status, or undefined.
export function finishStep(s, prev, last) {
  const status = settledStatus(s, prev?.status, last);
  let awaiting = Boolean(prev?.awaiting) && status === 'idle';
  let finished = false;
  if (status === 'idle' && (prev?.status === 'working' || awaiting)) {
    // A held session finishes only on a poll that reads idle itself: one that
    // reads working but has not settled yet may be the turn that goes on, and
    // that turn's own finish is the one to fire.
    if (s.hasBackgroundShell || s.status !== 'idle') awaiting = true;
    else { finished = true; awaiting = false; }
  }
  return { settled: { status, awaiting }, raw: s.status, finished };
}
