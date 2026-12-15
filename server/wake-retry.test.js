import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retryRetryable, WAKE_RETRY_DELAYS_MS } from './wake-retry.js';

const busy = () => Object.assign(new Error('busy'), { retryable: true });

test('the default backoff waits at most 30s at a time and about 5 minutes in all', () => {
  assert.ok(WAKE_RETRY_DELAYS_MS.every((ms) => ms <= 30000));
  const total = WAKE_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0);
  assert.ok(total >= 290000 && total <= 310000, String(total));
});

test('a retryable failure is retried after each delay until it succeeds', async () => {
  const slept = [];
  let calls = 0;
  const out = await retryRetryable(async () => { calls += 1; if (calls < 3) throw busy(); return 'ok'; }, {
    delays: [10, 20, 40], sleep: async (ms) => { slept.push(ms); },
  });
  assert.equal(out, 'ok');
  assert.equal(calls, 3);
  assert.deepEqual(slept, [10, 20]);
});

test('the last retryable failure is thrown once the delays run out', async () => {
  let calls = 0;
  await assert.rejects(retryRetryable(async () => { calls += 1; throw busy(); }, { delays: [1, 2], sleep: async () => {} }), /busy/);
  assert.equal(calls, 3);
});

test('a non-retryable failure is thrown at once', async () => {
  let calls = 0;
  const slept = [];
  await assert.rejects(retryRetryable(async () => { calls += 1; throw Object.assign(new Error('gone'), { code: 'busy' }); }, {
    delays: [1, 2], sleep: async (ms) => { slept.push(ms); },
  }), /gone/);
  assert.equal(calls, 1);
  assert.deepEqual(slept, []);
});
