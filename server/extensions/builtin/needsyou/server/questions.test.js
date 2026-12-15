import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateAgentRequest, normaliseItem, validateAnswer, LIMITS } from './item.js';
import { answerText } from './answer.js';
import { inboxHandlers } from './handlers/index.js';
import { makeSweeps } from './sweeps.js';
import { makeInboxTools } from './tools/index.js';
import { fakeHost, seq, clock, tempStoreFile } from './test-helpers.js';
import { CHANGED } from './store.js';

const handler = (type) => inboxHandlers.find((h) => h.type === type).handler;
const sweep = (id) => makeSweeps().find((s) => s.id === id);

const question = (id, extra = {}) => ({
  id,
  title: `Question ${id}?`,
  options: [{ id: 'yes', label: 'Yes (Recommended)' }, { id: 'no', label: 'No' }],
  ...extra,
});
const request = (extra = {}) => ({
  kind: 'decision',
  title: 'Two decisions before the release',
  body: 'Shared context.',
  questions: [question('docs', { body: 'Docs **first**?' }), question('tag')],
  ...extra,
});
const bad = (args, re) => {
  const r = validateAgentRequest(args);
  assert.equal(r.ok, false, 'expected a refusal');
  assert.match(r.error, re);
};

test('validateAgentRequest takes 2-4 questions and returns them with no top-level options', () => {
  const r = validateAgentRequest(request());
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(r.value.options, []);
  assert.deepEqual(r.value.questions, [
    { id: 'docs', title: 'Question docs?', body: 'Docs **first**?', options: [{ id: 'yes', label: 'Yes (Recommended)' }, { id: 'no', label: 'No' }] },
    { id: 'tag', title: 'Question tag?', options: [{ id: 'yes', label: 'Yes (Recommended)' }, { id: 'no', label: 'No' }] },
  ]);
  const derived = validateAgentRequest(request({ questions: [question('a', { options: [{ label: 'Ship it (Recommended)' }, { label: 'Wait' }] }), question('b')] }));
  assert.deepEqual(derived.value.questions[0].options.map((o) => o.id), ['ship-it-recommended', 'wait']);
  assert.deepEqual(validateAgentRequest({ kind: 'question', title: 'Plain' }).value.questions, []);
});

test('validateAgentRequest refuses questions the way Hive does', () => {
  bad(request({ questions: [question('a')] }), /questions needs 2 to 4 entries/);
  bad(request({ questions: ['a', 'b', 'c', 'd', 'e'].map((id) => question(id)) }), /questions needs 2 to 4 entries/);
  bad(request({ questions: 'docs' }), /questions must be an array/);
  bad(request({ questions: [question('a'), question('a')] }), /questions\[1\]\.id "a" is used twice/);
  bad(request({ questions: [question('A'), question('b')] }), /questions\[0\]\.id must match/);
  bad(request({ questions: [question('a', { title: '  ' }), question('b')] }), /questions\[0\]\.title is required/);
  bad(request({ questions: [question('a', { title: 'x'.repeat(LIMITS.questionTitle + 1) }), question('b')] }), /at most 200/);
  bad(request({ questions: [question('a', { body: 'x'.repeat(LIMITS.questionBody + 1) }), question('b')] }), /at most 4000/);
  bad(request({ questions: [question('a', { options: [{ label: 'Only (Recommended)' }] }), question('b')] }), /questions\[0\] needs 2-6 options/);
  bad(request({ questions: [question('a', { options: undefined }), question('b')] }), /questions\[0\] needs 2-6 options/);
  bad(request({ questions: [question('a', { options: [{ label: 'A' }, { label: 'B' }] }), question('b')] }), /exactly one option whose label ends with \(Recommended\); it has 0/);
  bad(request({ questions: [question('a', { options: [{ label: 'A (Recommended)' }, { label: 'B (recommended)' }] }), question('b')] }), /it has 2/);
  bad(request({ questions: [question('a', { options: [{ label: '' }, { label: 'B (Recommended)' }] }), question('b')] }), /questions\[0\]\.options\[0\]\.label is required/);
  bad(request({ questions: [question('a', { extra: 1 }), question('b')] }), /questions\[0\] has an unknown field "extra"/);
  bad(request({ options: [{ label: 'Go' }] }), /a request with questions has no top-level options/);
  bad(request({ kind: 'approval' }), /an approval asks one question/);
});

test('normaliseItem keeps valid questions, clears top-level options, and drops broken entries', () => {
  const base = { id: 'ibx_1', source: 'agent', kind: 'decision', sessionId: 's1', title: 'T', dedupeKey: 'k', state: 'open' };
  const item = normaliseItem({
    ...base,
    options: [{ id: 'x', label: 'X' }],
    questions: [question('a'), { id: 'BAD', title: 't', options: [] }, question('b', { title: 'x'.repeat(300) }), question('a')],
  });
  assert.deepEqual(item.options, []);
  assert.deepEqual(item.questions.map((q) => q.id), ['a', 'b']);
  assert.equal(item.questions[1].title.length, LIMITS.questionTitle);
  const status = normaliseItem({ ...base, source: 'status', kind: 'blocked', questions: [question('a'), question('b')], status: { episode: 'e1' } });
  assert.deepEqual(status.questions, []);
  const answered = normaliseItem({
    ...base,
    state: 'answered',
    questions: [question('a'), question('b')],
    answer: { optionId: null, text: null, answers: [{ questionId: 'a', optionId: 'yes', text: null }, { questionId: 'b', optionId: null, text: null }, { questionId: 'a', optionId: 'no' }] },
  });
  assert.deepEqual(answered.answer.answers, [{ questionId: 'a', optionId: 'yes', text: null }, { questionId: 'b', optionId: null, text: null }]);
});

test('validateAnswer: every question in order, skips as nulls, at least one answered', () => {
  const item = normaliseItem({ id: 'ibx_1', source: 'agent', kind: 'decision', sessionId: 's1', title: 'T', dedupeKey: 'k', state: 'open', questions: [question('a'), question('b'), question('c')] });
  assert.deepEqual(validateAnswer(item, { answers: [{ questionId: 'c', text: ' later ' }, { questionId: 'a', optionId: 'no', text: 'because' }] }), {
    optionId: null,
    text: null,
    answers: [
      { questionId: 'a', optionId: 'no', text: 'because' },
      { questionId: 'b', optionId: null, text: null },
      { questionId: 'c', optionId: null, text: 'later' },
    ],
  });
  assert.throws(() => validateAnswer(item, { answers: [{ questionId: 'a' }, { questionId: 'b', text: ' ' }] }), /answer at least one question, or dismiss the request/);
  assert.throws(() => validateAnswer(item, { optionId: 'yes', answers: [{ questionId: 'a', optionId: 'yes' }] }), /answer each one in answers/);
  assert.throws(() => validateAnswer(item, { text: 'all fine' }), /answer each one in answers/);
  assert.throws(() => validateAnswer(item, {}), /answer each question in answers/);
  assert.throws(() => validateAnswer(item, { answers: [{ questionId: 'z', optionId: 'yes' }] }), /not a question in this request/);
  assert.throws(() => validateAnswer(item, { answers: [{ questionId: 'a', optionId: 'yes' }, { questionId: 'a', optionId: 'no' }] }), /answers "a" twice/);
  assert.throws(() => validateAnswer(item, { answers: [{ questionId: 'a', optionId: 'maybe' }] }), /"maybe" is not one of the options for "Question a\?"/);
  assert.throws(() => validateAnswer(item, { answers: [{ questionId: 'a', text: 'x'.repeat(4001) }] }), /at most 4000/);
  assert.throws(() => validateAnswer(item, { answers: [1, 2, 3, 4] }), /more answers than questions/);
  const single = normaliseItem({ id: 'ibx_2', source: 'agent', kind: 'decision', sessionId: 's1', title: 'T', dedupeKey: 'k2', state: 'open', options: [{ id: 'a', label: 'A' }] });
  assert.throws(() => validateAnswer(single, { answers: [] }), /only for a request with several questions/);
});

function setup(opts = {}) {
  const now = clock();
  const f = fakeHost({ sessions: [{ sessionId: 's1', taskId: 't1' }], now, idGen: seq(), ...opts });
  const [requestTool, , listTool] = makeInboxTools({ now });
  const ask = async (extra = {}) => {
    const out = await requestTool.handler({ host: f.host, caller: 's1' }, request(extra));
    assert.equal(out.isError, undefined, out.content[0].text);
    return f.store.get(out.structuredContent.id);
  };
  return { ...f, now, ask, requestTool, listTool };
}

test('request_human_input queues the questions; a re-ask with the same key can swap questions and options', async () => {
  const { ask, requestTool, host, store, calls } = setup();
  const item = await ask({ dedupe_key: 'release' });
  assert.deepEqual([item.options, item.questions.map((q) => q.id), calls.rebuild], [[], ['docs', 'tag'], 1]);

  const swapped = await requestTool.handler({ host, caller: 's1' }, { kind: 'decision', title: 'One decision', options: [{ id: 'go', label: 'Go' }], dedupe_key: 'release' });
  assert.equal(swapped.structuredContent.updated, true);
  const now = store.get(item.id);
  assert.deepEqual([now.questions, now.options.map((o) => o.id), now.revision], [[], ['go'], 2]);

  await requestTool.handler({ host, caller: 's1' }, request({ dedupe_key: 'release' }));
  const back = store.get(item.id);
  assert.deepEqual([back.options, back.questions.length, back.revision], [[], 2, 3]);

  const refused = await requestTool.handler({ host, caller: 's1' }, request({ options: [{ label: 'Go' }] }));
  assert.equal(refused.isError, true);
  assert.match(refused.content[0].text, /^Invalid request: put choices inside each question/);
});

test('the tool description says when to bundle questions', () => {
  const [requestTool] = makeInboxTools();
  assert.match(requestTool.description, /2-4 independent decisions at once, pass questions/);
  assert.match(requestTool.description, /a question that depends on another's answer waits for that answer/);
});

test('inbox-answer delivers every answer, skips included, in one message', async () => {
  const { host, store, calls, ask } = setup();
  const item = await ask();
  await handler('inbox-answer')({ id: item.id, revision: item.revision, answers: [{ questionId: 'docs', optionId: 'no', text: 'Not this week.' }, { questionId: 'tag', optionId: null, text: null }] }, host);
  const done = store.get(item.id);
  assert.deepEqual([done.state, done.resolvedReason], ['resolved', 'delivered']);
  assert.equal(calls.deliver.length, 1);
  assert.equal(calls.deliver[0].text,
    `[Needs you] The human answered your request "Two decisions before the release" (${item.id}).\n`
    + '1. Question docs? [docs]\n'
    + '   Choice: No (no)\n'
    + '   Note: Not this week.\n'
    + '2. Question tag? [tag]\n'
    + '   Skipped: not answered.\n'
    + 'Skipped questions were not answered; ask again later only if you still need them.');
});

test('answerText words a standalone answer, and has no skipped line when all are answered', () => {
  const { store } = setup();
  const item = store.create({ source: 'agent', kind: 'decision', sessionId: 's1', title: 'Two', questions: [question('a'), question('b')] });
  const answered = store.answer(item.id, { answers: [{ questionId: 'a', text: 'Ask Sam' }, { questionId: 'b', optionId: 'yes' }] });
  assert.equal(answerText(answered),
    `[Needs you] The human answered your request "Two" (${item.id}).\n`
    + '1. Question a? [a]\n'
    + '   Answer: Ask Sam\n'
    + '2. Question b? [b]\n'
    + '   Choice: Yes (Recommended) (yes)');
});

test('inbox-answer refuses a bad answers frame, a single-answer frame and a changed request', async () => {
  const { host, store, calls, ask, requestTool } = setup();
  const item = await ask({ dedupe_key: 'k' });
  await assert.rejects(handler('inbox-answer')({ id: item.id, answers: 'docs' }, host), /answers must be a list/);
  await assert.rejects(handler('inbox-answer')({ id: item.id, optionId: 'yes' }, host), /answer each one in answers/);
  await assert.rejects(handler('inbox-answer')({ id: item.id, answers: [{ questionId: 'docs' }] }, host), /answer at least one question/);
  await requestTool.handler({ host, caller: 's1' }, request({ dedupe_key: 'k', body: 'New context.' }));
  await assert.rejects(handler('inbox-answer')({ id: item.id, revision: item.revision, answers: [{ questionId: 'docs', optionId: 'yes' }] }, host), (err) => err.message === CHANGED);
  assert.equal(store.get(item.id).state, 'open');
  assert.equal(calls.deliver.length, 0);
});

test('a multi-question answer survives a restart: retry and Send again resend every answer', async () => {
  const file = tempStoreFile();
  const first = setup({ file, deliver: () => ({ mode: 'live', outcome: 'unknown', error: 'not confirmed' }) });
  const item = await first.ask();
  await handler('inbox-answer')({ id: item.id, answers: [{ questionId: 'tag', optionId: 'yes' }] }, first.host);
  const sent = first.calls.deliver[0].text;
  assert.match(sent, /2\. Question tag\? \[tag\]\n {3}Choice: Yes \(Recommended\) \(yes\)/);
  assert.match(sent, /1\. Question docs\? \[docs\]\n {3}Skipped: not answered\./);

  const after = fakeHost({ file, now: first.now, sessions: [{ sessionId: 's1' }] });
  const loaded = after.store.get(item.id);
  assert.deepEqual([loaded.state, loaded.answer.delivery, loaded.answer.answers.length], ['answered', 'uncertain', 2]);
  await handler('inbox-retry')({ id: item.id, confirm: true }, after.host);
  assert.deepEqual(after.calls.deliver.map((c) => c.text), [sent]);
  assert.equal(after.store.get(item.id).resolvedReason, 'delivered');
});

test('the sweep retries a multi-question answer with the same text', async () => {
  let n = 0;
  const f = setup({ deliver: () => (n++ ? { mode: 'live' } : { mode: 'error', outcome: 'rejected', error: 'compacting' }) });
  const item = await f.ask();
  await handler('inbox-answer')({ id: item.id, answers: [{ questionId: 'docs', optionId: 'yes' }, { questionId: 'tag', optionId: 'no' }] }, f.host);
  assert.equal(f.store.get(item.id).answer.delivery, 'pending');
  f.now.tick(60_000);
  await sweep('delivery').run({ host: f.host });
  assert.equal(f.calls.deliver.length, 2);
  assert.equal(f.calls.deliver[0].text, f.calls.deliver[1].text);
  assert.equal(f.store.get(item.id).resolvedReason, 'delivered');
});

test('list_my_human_requests returns the questions and every answer, and counts as the receipt', async () => {
  const { host, ask, listTool, store } = setup({ deliver: () => ({ mode: 'error', error: 'gone' }) });
  const item = await ask();
  await handler('inbox-answer')({ id: item.id, answers: [{ questionId: 'docs', optionId: 'yes' }] }, host);
  assert.equal(store.get(item.id).answer.delivery, 'failed');
  const out = await listTool.handler({ host, caller: 's1' });
  const [listed] = out.structuredContent.requests;
  assert.deepEqual(listed.questions, [{ id: 'docs', title: 'Question docs?' }, { id: 'tag', title: 'Question tag?' }]);
  assert.deepEqual(listed.answer, {
    optionId: null,
    text: null,
    answers: [{ questionId: 'docs', optionId: 'yes', text: null }, { questionId: 'tag', optionId: null, text: null }],
  });
  assert.equal(store.get(item.id).answer.deliveryMode, 'recovered');
});
