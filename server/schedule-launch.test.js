import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createWakeHold, launchWithRetry, watchLaunch } from './schedule-launch.js';

test('wake hold: holds after a server start and after a sleep gap, not on a steady cadence', () => {
  const hold = createWakeHold({ tickMs: 30000, settleMs: 60000 });
  let now = 1_000_000;
  assert.equal(hold(now), true);
  now += 30000; assert.equal(hold(now), true);
  now += 30000; assert.equal(hold(now), false);
  now += 30000; assert.equal(hold(now), false);
  now += 8 * 60000; assert.equal(hold(now), true);
  now += 30000; assert.equal(hold(now), true);
  now += 30000; assert.equal(hold(now), false);
});

test('wake hold: a short maintenance wake that sleeps again re-arms on the next wake', () => {
  const hold = createWakeHold({ tickMs: 30000, settleMs: 60000 });
  let now = 0;
  hold(now); now += 30000; hold(now); now += 30000;
  assert.equal(hold(now), false);
  now += 3 * 60000; assert.equal(hold(now), true);
  now += 8 * 60000; assert.equal(hold(now), true);
  now += 30000; assert.equal(hold(now), true);
  now += 30000; assert.equal(hold(now), false);
});

function fakeDeps(outcomes) {
  const calls = { outcome: 0, relaunch: [], slept: [] };
  return {
    calls,
    deps: {
      outcome: async () => outcomes[Math.min(calls.outcome++, outcomes.length - 1)],
      relaunch: async (id) => { calls.relaunch.push(id); return true; },
      sleep: async (ms) => { calls.slept.push(ms); },
      delays: [15000, 45000],
      watchMs: 4000,
      pollMs: 2000,
    },
  };
}

test('watchLaunch polls a running launch until the watch window ends', async () => {
  const { calls, deps } = fakeDeps([{ state: 'running' }]);
  assert.deepEqual(await watchLaunch('S', deps), { state: 'running' });
  assert.equal(calls.outcome, 3);
  assert.deepEqual(calls.slept, [2000, 2000]);
});

test('watchLaunch stops at the first exit', async () => {
  const { calls, deps } = fakeDeps([{ state: 'running' }, { state: 'failed', status: 1 }]);
  assert.equal((await watchLaunch('S', deps)).state, 'failed');
  assert.equal(calls.outcome, 2);
});

test('a launch that dies during startup is relaunched in place after a backoff', async () => {
  const { calls, deps } = fakeDeps([{ state: 'failed', status: 1, output: 'boom' }, { state: 'running' }]);
  let launches = 0;
  const result = await launchWithRetry(async () => { launches++; return { sessionId: 'S' }; }, deps);
  assert.deepEqual(result, { sessionId: 'S' });
  assert.equal(launches, 1);
  assert.deepEqual(calls.relaunch, ['S']);
  assert.equal(calls.slept[0], 15000);
});

test('a launch that keeps dying is reported after the last retry', async () => {
  const { calls, deps } = fakeDeps([{ state: 'failed', status: 1, output: 'Failed to load cloud config bundle' }]);
  await assert.rejects(
    launchWithRetry(async () => ({ sessionId: 'S' }), deps),
    /exited during startup 3 times \(exit 1\): Failed to load cloud config bundle/,
  );
  assert.deepEqual(calls.relaunch, ['S', 'S']);
  assert.deepEqual(calls.slept, [15000, 45000]);
});

for (const state of ['running', 'exited', 'gone']) {
  test(`a launch whose outcome is ${state} is not relaunched`, async () => {
    const { calls, deps } = fakeDeps([{ state }]);
    await launchWithRetry(async () => ({ sessionId: 'S' }), { ...deps, watchMs: 0 });
    assert.deepEqual(calls.relaunch, []);
  });
}

test('a card archived before its relaunch is left alone', async () => {
  const { calls, deps } = fakeDeps([{ state: 'failed', status: 1 }]);
  const result = await launchWithRetry(async () => ({ sessionId: 'S' }), { ...deps, relaunch: async () => false });
  assert.deepEqual(result, { sessionId: 'S' });
  assert.deepEqual(calls.slept, [15000]);
});

test('a failed first launch is not retried', async () => {
  const { calls, deps } = fakeDeps([{ state: 'running' }]);
  await assert.rejects(launchWithRetry(async () => { throw new Error('bad model'); }, deps), /bad model/);
  assert.equal(calls.outcome, 0);
});

test('a relaunch waits while a wake is settling', async () => {
  const { calls, deps } = fakeDeps([{ state: 'failed', status: 1 }, { state: 'running' }]);
  const readiness = [false, false, true];
  const order = [];
  await launchWithRetry(async () => ({ sessionId: 'S' }), {
    ...deps,
    ready: () => { const r = readiness.shift(); order.push(r ? 'ready' : 'held'); return r; },
    relaunch: async (id) => { order.push('relaunch'); calls.relaunch.push(id); return true; },
  });
  assert.deepEqual(order, ['held', 'held', 'ready', 'relaunch']);
  assert.deepEqual(calls.slept.slice(0, 3), [15000, 2000, 2000]);
});
