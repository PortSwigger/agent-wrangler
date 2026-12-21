export const HELD_PR_TOAST_MS = 60_000;

// Broadcast a PR event once its pane nudge settles. `nudged` is true only when
// the session has the line: pasted into a live pane, carried by a woken
// session's resume, or (with suppressHeld on) a held line pasted before the
// timeout. A skipped owner, a failed wake, a held line with suppressHeld off,
// or one still held at the timeout leaves the board toast showing.
export function createPrAnnouncement(event, {
  broadcast, rebuild = () => {}, suppressHeld = () => false,
  timeoutMs = HELD_PR_TOAST_MS, setTimer = setTimeout, clearTimer = clearTimeout,
}) {
  let done = false;
  let sentLate = false;
  let timer = null;
  const announce = (nudged) => {
    if (done) return;
    done = true;
    if (timer) clearTimer(timer);
    broadcast({ ...event, nudged });
  };
  return {
    onSent() {
      sentLate = true;
      if (timer) announce(true);
    },
    settle(mode) {
      if (mode === 'dormant' || mode === 'dormant-held') Promise.resolve(rebuild()).catch(() => {});
      if (mode !== 'held' && mode !== 'dormant-held') return announce(mode === 'live' || mode === 'dormant');
      if (!suppressHeld()) return announce(false);
      if (sentLate) return announce(true);
      timer = setTimer(() => announce(false), timeoutMs);
      timer?.unref?.();
    },
    fail() {
      announce(false);
    },
  };
}
