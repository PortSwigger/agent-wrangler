import fs from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeHost, seq, clock, tempStoreFile } from './test-helpers.js';
import { CHANGED } from './store.js';
import { answerText, closeNoticeText, classifyDelivery, MAX_AUTO_RETRIES, retryDelay } from './answer.js';
import { inboxHandlers } from './handlers/index.js';
import { makeSweeps } from './sweeps.js';
import { lifecycleHooks } from './lifecycle.js';
import { needsAction } from './item.js';
import { makeInboxTools } from './tools/index.js';

const handler = (type) => inboxHandlers.find((h) => h.type === type).handler;
const sweep = (id) => makeSweeps().find((s) => s.id === id);
const tool = (name) => makeInboxTools().find((t) => t.name === name);

function setup(opts = {}) {
  const now = clock();
  const f = fakeHost({ sessions: [{ sessionId: 's1' }], now, idGen: seq(), ...opts });
  const ask = (extra = {}) => f.store.create({
    source: 'agent', kind: 'decision', sessionId: 's1', title: 'Pick one',
    options: [{ id: 'a', label: 'Option A' }, { id: 'b', label: 'Option B' }], ...extra,
  });
  return { ...f, now, ask };
}

test('revision starts at 1 and moves on every change the human could answer against, but not on a read', () => {
  const { store, ask } = setup();
  const item = ask();
  assert.equal(item.revision, 1);
  assert.equal(store.markRead([item.id]), 1);
  assert.equal(store.get(item.id).revision, 1);
  assert.equal(store.update(item.id, { title: 'Pick two' }).revision, 2);
  assert.equal(store.answer(item.id, { optionId: 'a', revision: 2 }).revision, 3);
  assert.equal(store.get(item.id).answer.revision, 2, 'the answer records the revision it answered');
  assert.equal(store.resolve(item.id, 'withdrawn').revision, 4);
});

test('an answer against an earlier revision is refused and the request stays open', () => {
  const { store, ask } = setup();
  const item = ask();
  store.update(item.id, { options: [{ id: 'c', label: 'Option C' }] });
  assert.throws(() => store.answer(item.id, { optionId: 'c', revision: 1 }), (err) => err.message === CHANGED);
  assert.equal(store.get(item.id).state, 'open');
  assert.equal(store.answer(item.id, { optionId: 'c' }).state, 'answered', 'no revision is the old protocol');
});

test('inbox-answer: a re-asked request says it changed; a withdrawn one says why it closed', async () => {
  const { host, store, calls, ask } = setup();
  const item = ask({ dedupeKey: 'agent:s1:k' });
  store.update(item.id, { body: 'More context' });
  await assert.rejects(handler('inbox-answer')({ id: item.id, optionId: 'a', revision: 1 }, host), /changed since you opened it/);
  await assert.rejects(handler('inbox-answer')({ id: item.id, optionId: 'a', revision: '2' }, host), /revision must be a whole number/);
  assert.equal(store.get(item.id).state, 'open');
  assert.equal(calls.deliver.length, 0);

  store.resolve(item.id, 'withdrawn', { note: 'answered in chat' });
  await assert.rejects(handler('inbox-answer')({ id: item.id, optionId: 'a', revision: 3 }, host), /resolved, not open: it was withdrawn by the agent/);

  const next = ask();
  await handler('inbox-answer')({ id: next.id, optionId: 'b', revision: 1 }, host);
  assert.equal(store.get(next.id).resolvedReason, 'delivered');
});

test('classifyDelivery maps every host.deliver result', () => {
  assert.deepEqual(classifyDelivery({ mode: 'live' }), { delivery: 'delivered', deliveryMode: 'live' });
  assert.deepEqual(classifyDelivery({ mode: 'dormant' }), { delivery: 'delivered', deliveryMode: 'dormant' });
  assert.deepEqual(classifyDelivery({ mode: 'live', outcome: 'unknown', error: 'not confirmed' }), { delivery: 'uncertain', deliveryError: 'not confirmed' });
  assert.deepEqual(classifyDelivery({ mode: 'dormant', outcome: 'unknown' }).delivery, 'uncertain');
  assert.deepEqual(classifyDelivery({ mode: 'error', outcome: 'rejected', error: 'compacting' }), { delivery: 'retry', deliveryError: 'compacting' });
  assert.deepEqual(classifyDelivery({ mode: 'error', outcome: 'unknown', error: 'resume threw' }), { delivery: 'uncertain', deliveryError: 'resume threw' });
  assert.deepEqual(classifyDelivery({ mode: 'error', error: 'archived' }), { delivery: 'failed', deliveryError: 'archived' });
  assert.equal(classifyDelivery({ ok: true }).delivery, 'failed');
});

test('a send the host could not confirm is uncertain: it needs the human, and is never resent without their say-so', async () => {
  const { host, store, calls, ask } = setup({ deliver: () => ({ mode: 'live', outcome: 'unknown', error: 'could not confirm it started a turn' }) });
  const item = ask();
  await handler('inbox-answer')({ id: item.id, optionId: 'a', revision: 1 }, host);
  const saved = store.get(item.id);
  assert.deepEqual([saved.state, saved.answer.delivery, saved.answer.deliveryError], ['answered', 'uncertain', 'could not confirm it started a turn']);
  assert.equal(needsAction(saved), true);

  await sweep('delivery').run({ host });
  assert.equal(calls.deliver.length, 1, 'the sweep does not resend an uncertain answer');
  await assert.rejects(handler('inbox-retry')({ id: item.id }, host), /may already have reached the session/);
  assert.equal(calls.deliver.length, 1);
  await handler('inbox-retry')({ id: item.id, confirm: true }, host);
  assert.equal(calls.deliver.length, 2);
});

test('a session that was not ready is retried automatically with backoff, then left to the human', async () => {
  let ready = false;
  const { host, store, calls, now, ask } = setup({ deliver: () => (ready ? { mode: 'live' } : { mode: 'error', outcome: 'rejected', error: 'The agent is still compacting its context.' }) });
  const item = ask();
  await handler('inbox-answer')({ id: item.id, optionId: 'a' }, host);
  let saved = store.get(item.id);
  assert.deepEqual([saved.answer.delivery, saved.answer.retries, saved.answer.retryAt], ['pending', 1, now() + retryDelay(0)]);
  assert.equal(needsAction(saved), false, 'a retry in hand needs nothing from the human');

  await sweep('delivery').run({ host });
  assert.equal(calls.deliver.length, 1, 'not due yet');
  now.tick(retryDelay(0));
  ready = true;
  await sweep('delivery').run({ host });
  saved = store.get(item.id);
  assert.deepEqual([saved.state, saved.resolvedReason, saved.answer.attempts, saved.answer.deliveryMode], ['resolved', 'delivered', 2, 'live']);
  assert.ok(saved.answer.deliveredAt);

  ready = false;
  const other = ask();
  await handler('inbox-answer')({ id: other.id, optionId: 'b' }, host);
  for (let i = 0; i < MAX_AUTO_RETRIES; i++) {
    now.tick(retryDelay(i));
    await sweep('delivery').run({ host });
  }
  saved = store.get(other.id);
  assert.deepEqual([saved.answer.delivery, saved.answer.attempts, saved.answer.retries], ['failed', MAX_AUTO_RETRIES + 1, MAX_AUTO_RETRIES]);
  assert.equal(needsAction(saved), true);
  ready = true;
  await handler('inbox-retry')({ id: other.id }, host);
  assert.equal(store.get(other.id).resolvedReason, 'delivered', 'automatic retries do not use up the human\'s');
});

test('an outcome for an attempt that is no longer the latest is dropped', async () => {
  const { store, ask } = setup();
  const item = ask();
  store.answer(item.id, { optionId: 'a' });
  const first = store.beginDelivery(item.id);
  assert.equal(store.beginDelivery(item.id), null, 'one attempt at a time');
  store.finishDelivery(item.id, 'answer', first, { delivery: 'failed', deliveryError: 'x' });
  const second = store.beginDelivery(item.id);
  assert.equal(store.finishDelivery(item.id, 'answer', first, { delivery: 'delivered' }), null);
  assert.equal(store.get(item.id).answer.delivery, 'sending');
  store.finishDelivery(item.id, 'answer', second, { delivery: 'delivered', deliveryMode: 'dormant' });
  assert.equal(store.get(item.id).resolvedReason, 'delivered');
});

test('a restart mid-send leaves the answer uncertain; a retry that was waiting is sent by the sweep', async () => {
  const file = tempStoreFile();
  const first = setup({ file });
  const sending = first.ask();
  first.store.answer(sending.id, { optionId: 'a' });
  first.store.beginDelivery(sending.id);
  const waiting = first.ask();
  first.store.answer(waiting.id, { optionId: 'b' });
  first.store.finishDelivery(waiting.id, 'answer', first.store.beginDelivery(waiting.id), { delivery: 'pending', deliveryError: 'compacting', retryAt: first.now() + 1 });
  const notice = first.ask();
  first.store.resolve(notice.id, 'dismissed');
  first.store.beginDelivery(notice.id, 'closeNotice');

  first.now.tick(10);
  const after = fakeHost({ file, now: first.now, sessions: [{ sessionId: 's1' }] });
  const was = after.store.get(sending.id);
  assert.deepEqual([was.state, was.answer.delivery], ['answered', 'uncertain']);
  assert.match(was.answer.deliveryError, /stopped while this was being sent/);
  assert.equal(after.store.get(waiting.id).answer.delivery, 'pending', 'a waiting retry is kept');
  assert.equal(after.store.get(notice.id).closeNotice.delivery, 'pending', 'a closure notice waits for the agent');
  const saved = () => JSON.parse(fs.readFileSync(file, 'utf8')).items.find((i) => i.id === sending.id).answer.delivery;
  assert.equal(saved(), 'sending', 'loading never writes: it runs before the instance lock');
  await sweep('settle-file').run({ host: after.host });
  assert.equal(saved(), 'uncertain', 'the settle sweep persists the recovery');

  await sweep('delivery').run({ host: after.host });
  assert.equal(after.store.get(waiting.id).resolvedReason, 'delivered');
  assert.equal(after.store.get(notice.id).closeNotice.delivery, 'pending', 'the sweep never sends a closure notice');
  assert.equal(after.store.get(sending.id).answer.delivery, 'uncertain');
  assert.deepEqual(after.calls.deliver.map((c) => c.text), [answerText(after.store.get(waiting.id))]);
});

test('a 0.1.18 answer still pending on upgrade may already be in the session, so it is not resent', async () => {
  const file = tempStoreFile();
  const first = setup({ file });
  const item = first.ask();
  first.store.answer(item.id, { optionId: 'a' });
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  const saved = data.items.find((i) => i.id === item.id);
  delete saved.revision;
  saved.answer = { optionId: 'a', text: null, at: saved.answer.at, delivery: 'pending', deliveryError: null, attempts: 0 };
  fs.writeFileSync(file, JSON.stringify(data));

  const after = fakeHost({ file, sessions: [{ sessionId: 's1' }] });
  const loaded = after.store.get(item.id);
  assert.deepEqual([loaded.state, loaded.revision, loaded.answer.delivery], ['answered', 1, 'uncertain']);
  assert.match(loaded.answer.deliveryError, /earlier version/);
  await sweep('delivery').run({ host: after.host });
  assert.equal(after.calls.deliver.length, 0);
});

test('the delivery sweep skips an item that changed while an earlier send was under way', async () => {
  let f;
  const now = clock();
  f = fakeHost({
    sessions: [{ sessionId: 's1' }],
    now,
    idGen: seq(),
    deliver: (sid, text) => {
      if (text.includes(firstId)) f.store.markReceived(secondId);
      return { mode: 'live' };
    },
  });
  const ask = () => f.store.create({ source: 'agent', kind: 'question', sessionId: 's1', title: 'Q' });
  const firstId = ask().id;
  const secondId = ask().id;
  for (const id of [firstId, secondId]) {
    f.store.answer(id, { text: 'go' });
    f.store.finishDelivery(id, 'answer', f.store.beginDelivery(id), { delivery: 'pending', deliveryError: 'compacting', retryAt: now() });
  }
  await sweep('delivery').run({ host: f.host });
  assert.equal(f.calls.deliver.length, 1);
  assert.equal(f.store.get(secondId).answer.deliveryMode, 'recovered');
});

test('dismissing an unanswered agent request tells its session; nothing else does', async () => {
  const { host, store, calls, ask } = setup();
  const item = ask({ title: 'Deploy to prod?' });
  await handler('inbox-dismiss')({ id: item.id }, host);
  const closed = store.get(item.id);
  assert.equal(closed.closeNotice.delivery, 'delivered');
  assert.deepEqual(calls.deliver, [{
    sessionId: 's1',
    text: `[Needs you] Your request "Deploy to prod?" (${item.id}) closed without an answer: the human dismissed it.\n`
      + 'No choice or approval was given. If you still need it, ask again with request_human_input; otherwise carry on without it.',
  }]);

  const status = store.create({ source: 'status', kind: 'blocked', sessionId: 's1', title: 'blocked', dedupeKey: 'status:s1:e1', status: { waitingFor: null, waitingReason: null, episode: 'e1' } });
  await handler('inbox-dismiss')({ id: status.id }, host);
  const answered = ask();
  store.answer(answered.id, { optionId: 'a' });
  store.setDelivery(answered.id, { delivery: 'failed', deliveryError: 'nope' });
  await handler('inbox-dismiss')({ id: answered.id }, host);
  const withdrawn = ask();
  store.resolve(withdrawn.id, 'withdrawn', { note: 'not needed' });
  for (const id of [status.id, answered.id, withdrawn.id]) assert.equal(store.get(id).closeNotice, null);
  assert.equal(calls.deliver.length, 1);
});

test('an archived session is not told, and the closed item says why it closed', async () => {
  const { host, store, calls, ask, setSession } = setup();
  const item = ask();
  setSession({ sessionId: 's1', archived: true });
  await lifecycleHooks.onArchive({ sessionId: 's1', host });
  const closed = store.get(item.id);
  assert.deepEqual([closed.resolvedReason, closed.closeNotice], ['session-archived', null]);
  assert.equal(calls.deliver.length, 0);
});

test('a dismissal notice the session refused is not sent again by the sweep', async () => {
  for (const result of [{ mode: 'error', error: 'No session s1.' }, { mode: 'error', outcome: 'rejected' }]) {
    const { host, store, calls, ask, now } = setup({ deliver: () => result });
    const item = ask();
    await handler('inbox-dismiss')({ id: item.id }, host);
    now.tick(60 * 60_000);
    await sweep('delivery').run({ host });
    const notice = store.get(item.id).closeNotice;
    assert.deepEqual([notice.delivery, notice.attempts, calls.deliver.length], ['failed', 1, 1]);
  }
});

test('every path that sends to one session waits its turn: never two sends at once', async () => {
  let inFlight = 0;
  let peak = 0;
  const releases = [];
  const { host, store, calls, now, ask } = setup({
    deliver: () => {
      inFlight++;
      peak = Math.max(peak, inFlight);
      return new Promise((r) => releases.push(() => { inFlight--; r({ mode: 'live' }); }));
    },
  });
  const swept = ask();
  store.answer(swept.id, { text: 'go' });
  store.finishDelivery(swept.id, 'answer', store.beginDelivery(swept.id), { delivery: 'pending', deliveryError: 'compacting', retryAt: now() });
  const answered = ask();
  const failed = ask();
  store.answer(failed.id, { text: 'go' });
  store.setDelivery(failed.id, { delivery: 'failed', deliveryError: 'nope' });
  const dismissed = ask();

  const running = [
    sweep('delivery').run({ host }),
    handler('inbox-answer')({ id: answered.id, optionId: 'a' }, host),
    handler('inbox-retry')({ id: failed.id }, host),
    handler('inbox-dismiss')({ id: dismissed.id }, host),
  ];
  for (let i = 0; i < 4; i++) {
    while (releases.length === 0) await new Promise((r) => setImmediate(r));
    releases.shift()();
  }
  await Promise.all(running);
  assert.equal(peak, 1);
  assert.equal(calls.deliver.length, 4);
  for (const id of [swept.id, answered.id, failed.id]) assert.equal(store.get(id).resolvedReason, 'delivered');
  assert.equal(store.get(dismissed.id).closeNotice.delivery, 'delivered');
});

test('a queued send that another path already made is not made again', async () => {
  let release;
  const { host, store, calls, ask } = setup({ deliver: () => new Promise((r) => { release = r; }) });
  const item = ask();
  store.answer(item.id, { optionId: 'a' });
  store.setDelivery(item.id, { delivery: 'failed', deliveryError: 'nope' });
  const first = handler('inbox-retry')({ id: item.id }, host);
  const second = handler('inbox-retry')({ id: item.id }, host);
  while (!release) await new Promise((r) => setImmediate(r));
  release({ mode: 'live' });
  await Promise.all([first, second]);
  assert.equal(calls.deliver.length, 1);
  assert.equal(store.get(item.id).resolvedReason, 'delivered');
});

test('a host.deliver that throws may have pasted already: uncertain, not failed', async () => {
  const { host, store, ask } = setup({ deliver: () => { throw new Error('tmux went away after paste'); } });
  const item = ask();
  await handler('inbox-answer')({ id: item.id, optionId: 'a' }, host);
  const a = store.get(item.id).answer;
  assert.deepEqual([a.delivery, a.deliveryError], ['uncertain', 'tmux went away after paste']);
  await assert.rejects(handler('inbox-retry')({ id: item.id }, host), /may already have reached the session/);
});

// A stopped card that captured exit output projects as status 'idle' and not
// dormant (host-api/project.js), so the projection cannot prove it is live:
// host.deliver to it would resume it and launch a billed agent.
const STOPPED = { sessionId: 's1', status: 'idle', dormant: false, snoozedUntil: null, suspendPending: false };

test('an expiry notice never reaches host.deliver, even across a restart, and goes with the agent\'s next tool call', async () => {
  const file = tempStoreFile();
  const first = setup({ file, sessions: [STOPPED] });
  const item = first.ask({ title: 'Deploy to prod?', expiresAt: first.now() + 1 });
  first.now.tick(2);
  await sweep('expiry').run({ host: first.host });
  await sweep('delivery').run({ host: first.host });
  assert.equal(first.store.get(item.id).resolvedReason, 'expired');

  first.now.tick(60 * 60_000);
  const after = fakeHost({ file, now: first.now, sessions: [STOPPED] });
  await sweep('expiry').run({ host: after.host });
  await sweep('delivery').run({ host: after.host });
  assert.deepEqual([first.calls.deliver.length, after.calls.deliver.length], [0, 0]);
  const waiting = after.store.get(item.id).closeNotice;
  assert.deepEqual([waiting.delivery, waiting.attempts], ['pending', 0]);

  const out = await tool('list_my_human_requests').handler({ host: after.host, caller: 's1' }, {});
  assert.deepEqual(out.structuredContent.closedWithoutAnswer, [{ id: item.id, title: 'Deploy to prod?', resolvedReason: 'expired' }]);
  assert.ok(out.content[0].text.includes(closeNoticeText(after.store.get(item.id))));
  const told = after.store.get(item.id).closeNotice;
  assert.deepEqual([told.delivery, told.deliveryMode], ['delivered', 'recovered']);
  const again = await tool('list_my_human_requests').handler({ host: after.host, caller: 's1' }, {});
  assert.equal('closedWithoutAnswer' in again.structuredContent, false, 'told once');
  assert.equal(after.calls.deliver.length, 0);
});

test('every Needs you tool hands over waiting closure notices, only the caller\'s own', async () => {
  const { host, store, ask, now } = setup({ sessions: [STOPPED, { sessionId: 's2' }] });
  const asks = () => ({ kind: 'decision', title: 'Next?', options: [{ label: 'A' }, { label: 'B' }] });
  const theirs = store.create({ source: 'agent', kind: 'decision', sessionId: 's2', title: 'Theirs', expiresAt: now() + 1 });
  const expired = ask({ expiresAt: now() + 1 });
  now.tick(2);
  await sweep('expiry').run({ host });
  const asked = await tool('request_human_input').handler({ host, caller: 's1' }, asks());
  assert.deepEqual(asked.structuredContent.closedWithoutAnswer.map((n) => n.id), [expired.id]);
  assert.equal(asked.structuredContent.id.length > 0, true);

  const failed = ask();
  store.resolve(failed.id, 'dismissed');
  store.finishDelivery(failed.id, 'closeNotice', store.beginDelivery(failed.id, 'closeNotice'), { delivery: 'failed', deliveryError: 'nope' });
  const out = await tool('withdraw_human_request').handler({ host, caller: 's1' }, { id: asked.structuredContent.id, reason: 'not needed' });
  assert.deepEqual(out.structuredContent.closedWithoutAnswer.map((n) => n.id), [failed.id]);
  assert.equal(store.get(asked.structuredContent.id).closeNotice, null, 'a withdrawal is the agent\'s own act');
  assert.equal(store.get(theirs.id).closeNotice.delivery, 'pending');
});
