import { beforeEach, afterEach } from 'node:test';

// Patched before happy-dom loads (dom.js imports this first), because happy-dom
// binds globalThis.setTimeout when it loads and its own timers must count too.
export const state = { depth: 0, timers: [], windows: [] };
for (const set of ['setTimeout', 'setInterval']) {
  const real = globalThis[set];
  globalThis[set] = function (...args) {
    const timer = real.apply(this, args);
    if (state.depth) state.timers.push(timer);
    return timer;
  };
}
beforeEach(() => { state.depth++; });
afterEach(async () => {
  if (--state.depth) return;
  for (const w of state.windows.splice(0)) await w.happyDOM?.close();
  for (const timer of state.timers.splice(0)) timer.unref?.();
});
