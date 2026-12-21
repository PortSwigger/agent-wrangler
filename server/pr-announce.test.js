import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPrAnnouncement, HELD_PR_TOAST_MS } from './pr-announce.js';

const EVENT = { type: 'pr-checks', sessionId: 'c1', number: 7, status: 'failing' };

function harness({ suppressHeld = true } = {}) {
  const sent = [];
  const timers = [];
  let rebuilds = 0;
  const announcement = createPrAnnouncement(EVENT, {
    broadcast: (msg) => sent.push(msg),
    rebuild: () => { rebuilds += 1; },
    suppressHeld: () => suppressHeld,
    setTimer: (fn, ms) => { const t = { fn, ms, cleared: false }; timers.push(t); return t; },
    clearTimer: (t) => { t.cleared = true; },
  });
  const fire = () => timers.filter((t) => !t.cleared).forEach((t) => t.fn());
  return { announcement, sent, timers, fire, rebuilds: () => rebuilds };
}

for (const [mode, nudged] of [['live', true], ['dormant', true], ['skip', false], ['error', false]]) {
  test(`${mode} broadcasts at once with nudged ${nudged}`, () => {
    const h = harness();
    h.announcement.settle(mode);
    assert.deepEqual(h.sent, [{ ...EVENT, nudged }]);
    assert.equal(h.timers.length, 0);
  });
}

test('a failed delivery broadcasts at once without nudged', () => {
  const h = harness();
  h.announcement.fail();
  assert.deepEqual(h.sent, [{ ...EVENT, nudged: false }]);
});

for (const mode of ['held', 'dormant-held']) {
  test(`${mode} then delivered before the timeout does not toast`, () => {
    const h = harness();
    h.announcement.settle(mode);
    assert.deepEqual(h.sent, []);
    assert.equal(h.timers[0].ms, HELD_PR_TOAST_MS);
    h.announcement.onSent();
    assert.deepEqual(h.sent, [{ ...EVENT, nudged: true }]);
    assert.equal(h.timers[0].cleared, true);
    h.fire();
    assert.equal(h.sent.length, 1);
  });

  test(`${mode} still undelivered at the timeout toasts once`, () => {
    const h = harness();
    h.announcement.settle(mode);
    h.fire();
    h.announcement.onSent();
    assert.deepEqual(h.sent, [{ ...EVENT, nudged: false }]);
  });

  test(`${mode} with the setting off toasts at once`, () => {
    const h = harness({ suppressHeld: false });
    h.announcement.settle(mode);
    assert.deepEqual(h.sent, [{ ...EVENT, nudged: false }]);
    assert.equal(h.timers.length, 0);
  });
}

test('a held line delivered before the result arrives does not toast', () => {
  const h = harness();
  h.announcement.onSent();
  assert.deepEqual(h.sent, []);
  h.announcement.settle('held');
  assert.deepEqual(h.sent, [{ ...EVENT, nudged: true }]);
  assert.equal(h.timers.length, 0);
});

test('dormant wakes rebuild the board, live and held panes do not', () => {
  for (const [mode, expected] of [['dormant', 1], ['dormant-held', 1], ['live', 0], ['held', 0], ['error', 0]]) {
    const h = harness();
    h.announcement.settle(mode);
    assert.equal(h.rebuilds(), expected, mode);
  }
});
