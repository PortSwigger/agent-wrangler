// A scheduled launch often fires the moment the machine wakes, before its network
// is back, and an agent that fetches config at startup dies within a second or two.
// Two guards keep that from burning the run: the tick holds off for a settle period
// after a wake (or a server start), and a scheduled session that still exits
// during startup is relaunched in place a couple of times with backoff.

export const WAKE_SETTLE_MS = 60 * 1000;
export const LAUNCH_WATCH_MS = 20 * 1000;
export const LAUNCH_POLL_MS = 2 * 1000;
export const RELAUNCH_DELAYS_MS = [15 * 1000, 45 * 1000];

// Interval timers run on a clock that stops while the machine sleeps, so a
// wall-clock gap well past the tick period means it just woke.
export function createWakeHold({ tickMs, settleMs = WAKE_SETTLE_MS, gapFactor = 3 }) {
  let lastTick = null;
  let wokeAt = null;
  return (now) => {
    if (lastTick === null || now - lastTick > tickMs * gapFactor) wokeAt = now;
    lastTick = now;
    return now - wokeAt < settleMs;
  };
}

export async function watchLaunch(sessionId, { outcome, sleep, watchMs = LAUNCH_WATCH_MS, pollMs = LAUNCH_POLL_MS }) {
  for (let waited = 0; ; waited += pollMs) {
    const result = await outcome(sessionId);
    if (result.state !== 'running' || waited >= watchMs) return result;
    await sleep(pollMs);
  }
}

// `relaunch` returns false when the card should be left alone (archived or
// snoozed in the meantime). `ready` is false while a wake is settling.
export async function launchWithRetry(launch, { outcome, relaunch, sleep, ready = () => true, delays = RELAUNCH_DELAYS_MS, watchMs, pollMs = LAUNCH_POLL_MS }) {
  const launched = await launch();
  for (let attempt = 0; ; attempt++) {
    const result = await watchLaunch(launched.sessionId, { outcome, sleep, watchMs, pollMs });
    if (result.state !== 'failed') return launched;
    if (attempt >= delays.length) {
      throw new Error(`The scheduled session exited during startup ${attempt + 1} times (exit ${result.status}): ${result.output || 'no output'}`);
    }
    await sleep(delays[attempt]);
    while (!ready()) await sleep(pollMs);
    if (!(await relaunch(launched.sessionId))) return launched;
  }
}
