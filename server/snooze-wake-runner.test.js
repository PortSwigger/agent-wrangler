import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import { dueCommentedSnoozes, wakeCommentedSnooze, fireDueSnoozeWakes, createSnoozeWakeSweeper } from './snooze-wake-runner.js';

const NOW = 1_000_000;

test('dueCommentedSnoozes: only elapsed snoozes that carry a non-empty comment', () => {
  const entries = [
    ['live-elapsed', { snooze: { until: NOW - 1, comment: 'go' } }],
    ['no-comment', { snooze: { until: NOW - 1 } }],           // elapsed, comment-less → ignored
    ['blank-comment', { snooze: { until: NOW - 1, comment: '   ' } }], // whitespace → ignored
    ['future', { snooze: { until: NOW + 1000, comment: 'later' } }],   // not yet due → ignored
    ['unsnoozed', {}],
  ];
  assert.deepEqual(dueCommentedSnoozes(entries, NOW), [{ sessionId: 'live-elapsed', comment: 'go' }]);
});

test('dueCommentedSnoozes: an archived session is never a wake candidate (archive keeps the entry+snooze)', () => {
  const entries = [
    ['archived', { archivedAt: NOW - 100, snooze: { until: NOW - 1, comment: 'do not resurrect' } }],
    ['active', { snooze: { until: NOW - 1, comment: 'still wake me' } }],
  ];
  // The archived+commented+due snooze is excluded; the non-archived one still selects.
  assert.deepEqual(dueCommentedSnoozes(entries, NOW), [{ sessionId: 'active', comment: 'still wake me' }]);
});

function deps(overrides = {}) {
  const calls = { sendText: [], resume: [], clear: [], ready: [], submitted: [] };
  const entry = overrides.entry ?? { snooze: { until: NOW - 1, comment: 'the note' }, cwd: os.tmpdir() };
  return {
    calls,
    entry,
    entries: () => (overrides.entries ?? [['S1', entry]]),
    tmuxFor: overrides.tmuxFor ?? (() => null),
    socketFor: () => 'sockA',
    sendText: async (name, text, socket) => { calls.sendText.push({ name, text, socket }); },
    waitForComposerReady: async (name, socket, agent) => { calls.ready.push({ name, socket, agent }); return overrides.ready ?? true; },
    ensureSubmitted: async (name, socket, opts) => { calls.submitted.push({ name, socket, ...opts }); return overrides.submitted ?? true; },
    sessionManager: {
      entryFor: () => entry,
      resume: async (sid, dir, opts) => { calls.resume.push({ sid, dir, opts }); delete entry.snooze; return { tmux: 'cc_new' }; },
      clearSnooze: (sid) => { calls.clear.push(sid); delete entry.snooze; return true; },
      clearSnoozeDescendants: () => 0,
    },
  };
}

test('wake (live): delivers the note via sendText (paste + Enter) and clears the snooze', async () => {
  const d = deps({ tmuxFor: () => 'cc_live' });
  const res = await wakeCommentedSnooze('S1', d);
  assert.equal(res.mode, 'live');
  assert.deepEqual(d.calls.sendText, [{ name: 'cc_live', text: 'the note', socket: 'sockA' }]);
  assert.deepEqual(d.calls.clear, ['S1']);
  assert.deepEqual(d.calls.resume, []); // a live session is never resumed
});

test('wake (live): CLAIMS the comment (clearSnooze) BEFORE sendText, so a concurrent Unsnooze cannot double-deliver', async () => {
  const order = [];
  const d = deps({ tmuxFor: () => 'cc_live' });
  // Reading the comment from the entry the moment sendText runs must find it gone —
  // the sweep committed to delivering it and cleared it first.
  let commentAtDelivery = 'UNSET';
  d.sessionManager.clearSnooze = (sid) => { order.push('clear'); d.calls.clear.push(sid); delete d.entry.snooze; return true; };
  d.sendText = async (name, text, socket) => {
    order.push('sendText');
    commentAtDelivery = d.entry.snooze?.comment;
    d.calls.sendText.push({ name, text, socket });
  };
  const res = await wakeCommentedSnooze('S1', d);
  assert.equal(res.mode, 'live');
  assert.deepEqual(order, ['clear', 'sendText'], 'clearSnooze runs before the delivery');
  assert.equal(commentAtDelivery, undefined, 'a concurrent reader finds no comment once the sweep has claimed it');
  assert.deepEqual(d.calls.sendText, [{ name: 'cc_live', text: 'the note', socket: 'sockA' }]); // still delivered from the local copy
});

test('wake (dormant): resumes with intent=comment, then clears', async () => {
  const order = [];
  const d = deps({ tmuxFor: () => null });
  const origResume = d.sessionManager.resume;
  d.sessionManager.resume = async (...a) => { order.push('resume'); return origResume(...a); };
  const res = await wakeCommentedSnooze('S1', d);
  assert.equal(res.mode, 'dormant');
  // The comment IS the resume intent here (automated path auto-runs it).
  assert.equal(d.calls.resume.length, 1);
  assert.deepEqual(d.calls.resume[0].opts, { intent: 'the note', reason: 'snooze-wake' });
  assert.deepEqual(order, ['resume']);
  assert.deepEqual(d.calls.clear, ['S1']); // defensive clear after resume
  assert.deepEqual(d.calls.sendText, []);
});

test('wake: skips (no double-delivery) when the snooze was already cleared by a manual wake', async () => {
  const d = deps({ tmuxFor: () => 'cc_live', entry: { /* no snooze — manually woken already */ cwd: os.tmpdir() } });
  const res = await wakeCommentedSnooze('S1', d);
  assert.equal(res.mode, 'skip');
  assert.deepEqual(d.calls.sendText, []);
  assert.deepEqual(d.calls.resume, []);
  assert.deepEqual(d.calls.clear, []);
});

// Interleaving — LIVE, MANUAL WINS (sweep side): a human snoozeClearHandler already
// prefilled + claimed this live session. The sweep's own clearSnooze therefore returns
// false; it must skip ENTIRELY — no sendText — so the note isn't pasted a second time.
test('wake (live, manual wins): clearSnooze→false ⇒ skip entirely, no sendText', async () => {
  const d = deps({ tmuxFor: () => 'cc_live' });
  // Comment still readable (the sweep reads before claiming), but the claim loses: a
  // human already removed the snooze between the due-scan and this clearSnooze call.
  d.sessionManager.clearSnooze = (sid) => { d.calls.clear.push(sid); return false; };
  const res = await wakeCommentedSnooze('S1', d);
  assert.equal(res.mode, 'skip');
  assert.deepEqual(d.calls.clear, ['S1']);  // it attempted the claim
  assert.deepEqual(d.calls.sendText, []);   // but did NOT deliver — the human owns it
  assert.deepEqual(d.calls.resume, []);
});

// Interleaving — DORMANT, MANUAL WINS (sweep side): a human resumeHandler already
// claimed + relaunched-with-prefill this dormant session. The sweep's clearSnooze
// returns false, so it must NOT resume (which would double-relaunch AND re-deliver via
// the intent).
test('wake (dormant, manual wins): clearSnooze→false ⇒ skip entirely, no resume', async () => {
  const d = deps({ tmuxFor: () => null });
  d.sessionManager.clearSnooze = (sid) => { d.calls.clear.push(sid); return false; };
  const res = await wakeCommentedSnooze('S1', d);
  assert.equal(res.mode, 'skip');
  assert.deepEqual(d.calls.clear, ['S1']);
  assert.deepEqual(d.calls.resume, []);   // no relaunch, no intent delivery
  assert.deepEqual(d.calls.sendText, []);
});

// Interleaving — SWEEP WINS (both branches): the sweep's clearSnooze returns true, so it
// owns the single delivery. (The manual side losing the claim is asserted in the resume
// / snooze handler tests.) Live → exactly one sendText; dormant → exactly one resume+intent.
test('wake (live, sweep wins): clearSnooze→true ⇒ delivers exactly once via sendText', async () => {
  const d = deps({ tmuxFor: () => 'cc_live' });
  const res = await wakeCommentedSnooze('S1', d);
  assert.equal(res.mode, 'live');
  assert.deepEqual(d.calls.clear, ['S1']);
  assert.deepEqual(d.calls.sendText, [{ name: 'cc_live', text: 'the note', socket: 'sockA' }]);
});

test('wake (dormant, sweep wins): clearSnooze→true ⇒ delivers exactly once via resume intent', async () => {
  const d = deps({ tmuxFor: () => null });
  const res = await wakeCommentedSnooze('S1', d);
  assert.equal(res.mode, 'dormant');
  assert.deepEqual(d.calls.clear, ['S1']);
  assert.equal(d.calls.resume.length, 1);
  assert.deepEqual(d.calls.resume[0].opts, { intent: 'the note', reason: 'snooze-wake' });
});

test('fireDueSnoozeWakes: wakes a live commented snooze and reports one woken; ignores comment-less/not-due', async () => {
  const commented = { snooze: { until: NOW - 1, comment: 'do it' }, cwd: os.tmpdir() };
  const bare = { snooze: { until: NOW - 1 }, cwd: os.tmpdir() };       // comment-less → untouched
  const future = { snooze: { until: NOW + 5000, comment: 'x' }, cwd: os.tmpdir() };
  const byId = { A: commented, B: bare, C: future };
  const calls = { sendText: [], clear: [] };
  const d = {
    entries: () => Object.entries(byId),
    tmuxFor: (id) => `cc_${id}`,
    socketFor: () => '',
    sendText: async (name, text) => { calls.sendText.push({ name, text }); },
    taskStore: { taskFor: () => null },
    sessionManager: {
      entryFor: (id) => byId[id],
      resume: async () => ({ tmux: 'x' }),
      clearSnooze: (id) => { calls.clear.push(id); delete byId[id].snooze; return true; },
      clearSnoozeDescendants: () => 0,
    },
  };
  const woken = await fireDueSnoozeWakes(d, NOW);
  assert.equal(woken, 1);
  assert.deepEqual(calls.sendText, [{ name: 'cc_A', text: 'do it' }]); // only the commented, elapsed one
  assert.deepEqual(calls.clear, ['A']);
  assert.ok(byId.B.snooze, 'comment-less snooze stays put (still amber)');
  assert.ok(byId.C.snooze, 'not-yet-due snooze untouched');
});

test('fireDueSnoozeWakes: a failing wake surfaces an error, clears the snooze (no infinite retry), and does not abort the sweep', async () => {
  const a = { snooze: { until: NOW - 1, comment: 'boom' }, cwd: os.tmpdir() };
  const b = { snooze: { until: NOW - 1, comment: 'ok' }, cwd: os.tmpdir() };
  const byId = { A: a, B: b };
  const cleared = [];
  const errors = [];
  const d = {
    entries: () => Object.entries(byId),
    tmuxFor: (id) => `cc_${id}`,
    socketFor: () => '',
    // A's delivery keeps throwing (a permanently-unresumable session). Note the CLAIM
    // ordering means clearSnooze already ran before sendText threw — we then also clear
    // in the catch (idempotent), and either way A's snooze is gone.
    sendText: async (name) => { if (name === 'cc_A') throw new Error('tmux gone'); },
    taskStore: { taskFor: () => null },
    onWakeError: (id, err) => errors.push({ id, message: err.message }),
    sessionManager: {
      entryFor: (id) => byId[id],
      resume: async () => ({ tmux: 'x' }),
      clearSnooze: (id) => { cleared.push(id); delete byId[id].snooze; return true; },
      clearSnoozeDescendants: () => 0,
    },
  };
  const woken = await fireDueSnoozeWakes(d, NOW);
  assert.equal(woken, 1);                                   // B still woke despite A throwing
  assert.deepEqual(errors, [{ id: 'A', message: 'tmux gone' }]); // failure surfaced, naming A
  assert.equal(byId.A.snooze, undefined, 'the failed snooze is cleared, not left to retry');
  assert.ok(cleared.includes('A') && cleared.includes('B'));

  // A subsequent tick must NOT retry A (its snooze is gone) — no re-throw, no re-surface.
  errors.length = 0;
  const woken2 = await fireDueSnoozeWakes(d, NOW);
  assert.equal(woken2, 0);
  assert.deepEqual(errors, [], 'the cleared snooze is not re-selected next tick');
});

test('createSnoozeWakeSweeper: a tick arriving mid-sweep is skipped — no concurrent double-wake', async () => {
  let release;
  const gate = new Promise((r) => { release = r; }); // holds the first wake open
  let sendCount = 0;
  let rebuilds = 0;
  const entry = { snooze: { until: NOW - 1, comment: 'go' }, cwd: os.tmpdir() };
  const deps = {
    entries: () => (entry.snooze ? [['S1', entry]] : []),
    tmuxFor: () => 'cc_live',
    socketFor: () => '',
    sendText: async () => { sendCount += 1; await gate; },
    taskStore: { taskFor: () => null },
    sessionManager: {
      entryFor: () => entry,
      resume: async () => ({ tmux: 'x' }),
      clearSnooze: () => { delete entry.snooze; return true; },
      clearSnoozeDescendants: () => 0,
    },
  };
  const sweep = createSnoozeWakeSweeper(deps, { onWoken: () => { rebuilds += 1; } });

  const first = sweep(NOW);        // starts; parks inside sendText on the gate
  const second = await sweep(NOW); // arrives mid-sweep → must be skipped
  assert.deepEqual(second, { skipped: true });
  assert.equal(sendCount, 1, 'the concurrent tick did not start a second wake');

  release();
  const firstResult = await first;
  assert.deepEqual(firstResult, { skipped: false, woken: 1 });
  assert.equal(sendCount, 1, 'the note was delivered exactly once');
  assert.equal(rebuilds, 1, 'rebuild ran once, only for the sweep that woke a session');

  // The guard is released after the sweep, so a later tick runs normally (nothing due now).
  const third = await sweep(NOW);
  assert.deepEqual(third, { skipped: false, woken: 0 });
});

test('wake: the claimed target wakes its descendants too; a lost claim does not', async () => {
  const d = deps({ tmuxFor: () => 'cc_live' });
  const woke = [];
  d.sessionManager.activeEntries = () => [{ sessionId: 'S1' }, { sessionId: 'K1', parentSession: 'S1' }, { sessionId: 'K2', parentSession: 'K1' }];
  d.sessionManager.clearSnoozeDescendants = (ids) => { woke.push(ids); return ids.length; };
  await wakeCommentedSnooze('S1', d);
  assert.deepEqual(woke, [['K1', 'K2']]);

  const lost = deps();
  const wokeLost = [];
  lost.sessionManager.activeEntries = d.sessionManager.activeEntries;
  lost.sessionManager.clearSnooze = () => false;
  lost.sessionManager.clearSnoozeDescendants = (ids) => { wokeLost.push(ids); return 0; };
  await wakeCommentedSnooze('S1', lost);
  assert.deepEqual(wokeLost, []);
});

const busyRefusal = () => Object.assign(new Error('Hive is still catching up'), { retryable: true });

function retryingDeps({ refusals, onSleep = () => {} }) {
  const d = deps({ tmuxFor: () => null });
  const resume = d.sessionManager.resume;
  let left = refusals;
  d.attempts = 0;
  d.sessionManager.resume = async (...a) => { d.attempts += 1; if (left-- > 0) throw busyRefusal(); return resume(...a); };
  d.sessionManager.isResuming = () => false;
  d.errors = [];
  d.woken = 0;
  let finish;
  d.done = new Promise((r) => { finish = r; });
  d.onWakeError = (sid, err) => { d.errors.push({ sid, err }); finish(); };
  d.onRetryWoken = () => { d.woken += 1; finish(); };
  d.retry = { delays: [1, 2, 4], sleep: async () => { onSleep(d); } };
  return d;
}

test('wake (dormant): a retryable refusal retries in the background and delivers the note', async () => {
  const d = retryingDeps({ refusals: 2 });
  assert.equal((await wakeCommentedSnooze('S1', d)).mode, 'retrying');
  await d.done;
  assert.equal(d.attempts, 3);
  assert.equal(d.woken, 1);
  assert.deepEqual(d.errors, []);
  assert.equal(d.calls.resume.at(-1).opts.intent, 'the note');
});

test('wake (dormant): a refusal that outlasts every retry is surfaced once', async () => {
  const d = retryingDeps({ refusals: 99 });
  assert.equal((await wakeCommentedSnooze('S1', d)).mode, 'retrying');
  await d.done;
  assert.equal(d.attempts, 4);
  assert.equal(d.errors.length, 1);
  assert.equal(d.woken, 0);
});

test('wake (dormant): a non-retryable failure is thrown without a retry', async () => {
  const d = retryingDeps({ refusals: 0 });
  d.sessionManager.resume = async () => { d.attempts += 1; throw new Error('transcript gone'); };
  await assert.rejects(wakeCommentedSnooze('S1', d), /transcript gone/);
  assert.equal(d.attempts, 1);
});

test('wake (dormant): a session snoozed again during the backoff cancels the retry', async () => {
  const d = retryingDeps({ refusals: 99, onSleep: (dd) => { dd.entry.snooze = { until: NOW + 1000 }; } });
  assert.equal((await wakeCommentedSnooze('S1', d)).mode, 'retrying');
  await Promise.race([d.done, new Promise((r) => setTimeout(r, 50))]);
  assert.equal(d.attempts, 1);
  assert.deepEqual(d.errors, []);
  assert.equal(d.woken, 0);
});

test('wake (dormant): a session woken during the backoff gets the note pasted, not a second resume', async () => {
  let live = null;
  const d = retryingDeps({ refusals: 99, onSleep: () => { live = 'cc_woken'; } });
  d.tmuxFor = () => live;
  assert.equal((await wakeCommentedSnooze('S1', d)).mode, 'retrying');
  await d.done;
  assert.equal(d.attempts, 1);
  assert.deepEqual(d.calls.sendText, [{ name: 'cc_woken', text: 'the note', socket: 'sockA' }]);
});

test('wake (dormant): a session woken while the retry resolves its folder gets the note pasted, not a second resume', async () => {
  let live = null;
  let calls = 0;
  const d = retryingDeps({ refusals: 99 });
  d.tmuxFor = () => { calls += 1; if (calls === 2) queueMicrotask(() => { live = 'cc_manual'; }); return live; };
  assert.equal((await wakeCommentedSnooze('S1', d)).mode, 'retrying');
  await d.done;
  assert.equal(d.attempts, 1);
  assert.deepEqual(d.calls.sendText, [{ name: 'cc_manual', text: 'the note', socket: 'sockA' }]);
});

for (const [agent, joining, pasted] of [['claude', false, false], ['codex', false, true], ['claude', true, true]]) {
  test(`wake (dormant): a retried ${agent} resume (joining=${joining}) delivers the note exactly once`, async () => {
    const d = retryingDeps({ refusals: 1 });
    d.entry.agent = agent;
    d.sessionManager.isResuming = () => joining;
    assert.equal((await wakeCommentedSnooze('S1', d)).mode, 'retrying');
    await d.done;
    assert.equal(d.woken, 1);
    assert.deepEqual(d.calls.sendText, pasted ? [{ name: 'cc_new', text: 'the note', socket: 'sockA' }] : []);
  });
}

for (const [agent, joining, pasted] of [['claude', false, false], ['codex', false, true], ['claude', true, true]]) {
  test(`wake (dormant): a first ${agent} resume (joining=${joining}) delivers the note exactly once`, async () => {
    const d = deps({ tmuxFor: () => null });
    d.entry.agent = agent;
    d.sessionManager.isResuming = () => joining;
    assert.equal((await wakeCommentedSnooze('S1', d)).mode, 'dormant');
    assert.equal(d.calls.resume.length, 1);
    assert.deepEqual(d.calls.resume[0].opts, { intent: 'the note', reason: 'snooze-wake' });
    assert.deepEqual(d.calls.sendText, pasted ? [{ name: 'cc_new', text: 'the note', socket: 'sockA' }] : []);
    assert.deepEqual(d.calls.ready, pasted ? [{ name: 'cc_new', socket: 'sockA', agent }] : []);
    assert.deepEqual(d.calls.submitted, pasted ? [{ name: 'cc_new', socket: 'sockA', text: 'the note', agent }] : []);
  });
}

test('wake (dormant): a codex pane whose composer never becomes ready is not pasted into and the failure is thrown', async () => {
  const d = deps({ tmuxFor: () => null, ready: false });
  d.entry.agent = 'codex';
  await assert.rejects(wakeCommentedSnooze('S1', d), /not ready/);
  assert.equal(d.calls.resume.length, 1);
  assert.deepEqual(d.calls.sendText, []);
});

test('wake (dormant): a codex note that never starts a turn is surfaced, never re-pasted', async () => {
  const d = deps({ tmuxFor: () => null, submitted: false });
  d.entry.agent = 'codex';
  await assert.rejects(wakeCommentedSnooze('S1', d), /could not confirm/);
  assert.equal(d.calls.sendText.length, 1);
});

test('wake (dormant): a codex resume that leaves no live pane is surfaced, not reported woken', async () => {
  const d = deps({ tmuxFor: () => null });
  d.entry.agent = 'codex';
  d.sessionManager.resume = async () => ({});
  await assert.rejects(wakeCommentedSnooze('S1', d), /no live pane/);
});

test('wake (dormant): a codex wake refused then retried pastes the note once, not on the refused attempt too', async () => {
  const d = retryingDeps({ refusals: 1 });
  d.entry.agent = 'codex';
  assert.equal((await wakeCommentedSnooze('S1', d)).mode, 'retrying');
  assert.deepEqual(d.calls.sendText, []);
  await d.done;
  assert.equal(d.attempts, 2);
  assert.equal(d.calls.resume.length, 1);
  assert.deepEqual(d.calls.sendText, [{ name: 'cc_new', text: 'the note', socket: 'sockA' }]);
});
