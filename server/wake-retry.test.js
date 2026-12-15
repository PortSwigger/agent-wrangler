import { test } from 'node:test';
import assert from 'node:assert/strict';
import { retryRetryable, WAKE_RETRY_DELAYS_MS } from './wake-retry.js';

const busy = () => Object.assign(new Error('busy'), { retryable: true });

test('the default backoff is six retries after 1, 2, 4, 8, 16 and 32 seconds', () => {
  assert.deepEqual(WAKE_RETRY_DELAYS_MS, [1000, 2000, 4000, 8000, 16000, 32000]);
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
