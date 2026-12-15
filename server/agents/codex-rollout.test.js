import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { analyzeCodex, codexSubagentDetail, listResumableCodex, activityInRangeCodex, findRollout, findRolloutChain, buildRolloutIndex, uuidFromName } from './codex-rollout.js';

test('uuidFromName returns the leading conversation id from a resumed rollout name', () => {
  assert.equal(uuidFromName('rollout-2026-09-28T13-59-30-01a0c473-2740-7970-8667-e6f359444905_01a0e819-57a8-7823-b332-3a6efe7548d3.jsonl'), '01a0c473-2740-7970-8667-e6f359444905');
  assert.equal(uuidFromName('rollout-2026-09-28T13-59-30-01a0c473-2740-7970-8667-e6f359444905.jsonl'), '01a0c473-2740-7970-8667-e6f359444905');
});

function fixtureSessions() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cxr-'));
  const day = path.join(root, '2026', '06', '10');
  fs.mkdirSync(day, { recursive: true });
  const uuid = '11111111-2222-3333-4444-555555555555';
  const file = path.join(day, `rollout-2026-06-10T09-00-00-${uuid}.jsonl`);
  const usage = (i, c, o) => ({ input_tokens: i, cached_input_tokens: c, output_tokens: o, total_tokens: i + o });
  const lines = [
    { type: 'session_meta', payload: { id: uuid, cwd: '/work/proj' } },
    { type: 'turn_context', payload: { model: 'gpt-5.5' } },
    { type: 'event_msg', payload: { type: 'user_message', message: 'Fix the parser bug' } },
    { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage(1000, 0, 200), last_token_usage: usage(1000, 0, 200) } } },
    { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage(1500, 200, 300), last_token_usage: usage(500, 200, 100) } } },
  ];
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return { root, uuid };
}

test('analyzeCodex uses cumulative total_token_usage (last), nets out cache, estimates USD', async () => {
  const { root, uuid } = fixtureSessions();
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  // last total_token_usage: input 1500 (incl 200 cached), output 300
  assert.equal(r.tokens.input, 1300);   // 1500 - 200 cached
  assert.equal(r.tokens.cacheRead, 200);
  assert.equal(r.tokens.output, 300);
  assert.ok(r.usd > 0);
  assert.equal(r.summary, 'Fix the parser bug');
  assert.deepEqual(r.subAgents, []);
});

test('analyzeCodex streams a rollout with a multi-megabyte record', async (t) => {
  const { root, uuid } = fixtureSessions();
  const file = path.join(root, '2026', '06', '10', `rollout-2026-06-10T09-00-00-${uuid}.jsonl`);
  fs.appendFileSync(file, JSON.stringify({ type: 'response_item', payload: {
    type: 'custom_tool_call_output', output: [{ type: 'input_text', text: 'x'.repeat(5 * 1024 * 1024) }],
  } }) + '\n');
  const readFile = fsp.readFile;
  t.mock.method(fsp, 'readFile', async (target, ...args) => {
    if (target === file) throw new Error('rollouts must not use readFile');
    return readFile(target, ...args);
  });

  const r = await analyzeCodex(uuid, { sessionsDir: root });

  assert.equal(r.tokens.input, 1300);
  assert.equal(r.summary, 'Fix the parser bug');
  assert.notEqual(r.lastActivity, null);
});

test('analyzeCodex preserves transcript availability when its stream cannot be opened', async (t) => {
  const { root, uuid } = fixtureSessions();
  const index = await buildRolloutIndex(root);
  const file = index.get(uuid);
  const createReadStream = fs.createReadStream;
  let attempted = false;
  t.mock.method(fs, 'createReadStream', (target, ...args) => {
    if (target === file) {
      attempted = true;
      throw new Error('rollout unavailable');
    }
    return createReadStream(target, ...args);
  });

  const r = await analyzeCodex(uuid, { sessionsDir: root, index });

  assert.equal(attempted, true);
  assert.equal(r.hasTranscript, true);
  assert.equal(r.lastActivity, null);
});

function resumedUsageFixture(oldCounts, newCounts, kind = 'rewind') {
  const interrupt = kind === 'interrupt';
  const uuid = interrupt ? '01a0c473-2740-7970-8667-e6f359444905' : '01a0e9b4-6b88-7e81-98c4-3db1929502a3';
  const { root } = rolloutTree([]);
  const oldDay = path.join(root, '2026', '09', interrupt ? '21' : '28');
  const newDay = path.join(root, '2026', '09', interrupt ? '28' : '29');
  fs.mkdirSync(oldDay, { recursive: true });
  fs.mkdirSync(newDay, { recursive: true });
  const oldFile = path.join(oldDay, `rollout-${interrupt ? '2026-09-21T15-51-16' : '2026-09-28T21-28-30'}-${uuid}.jsonl`);
  const newFile = path.join(newDay, `rollout-${interrupt ? '2026-09-28T13-59-30' : '2026-09-29T09-52-14'}-${uuid}_${interrupt ? '01a0e819-57a8-7823-b332-3a6efe7548d3' : '01a0ec5d-555a-7f10-abc5-35aa3badf9e4'}.jsonl`);
  const meta = { type: 'session_meta', payload: { session_id: uuid, id: uuid, thread_source: 'user' } };
  const usage = (input) => ({ input_tokens: input, cached_input_tokens: 0, output_tokens: 0, total_tokens: input });
  const tokenCount = (total, last) => ({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: usage(total), last_token_usage: usage(last) } } });
  const lines = (counts) => [meta, { type: 'turn_context', payload: { model: 'gpt-6-sol' } }, ...counts.map(([total, last]) => tokenCount(total, last))];
  fs.writeFileSync(oldFile, lines(oldCounts).map((line) => JSON.stringify(line)).join('\n') + '\n');
  fs.writeFileSync(newFile, lines(newCounts).map((line) => JSON.stringify(line)).join('\n') + '\n');
  return { root, uuid, oldFile, newFile };
}

const requestUsage = (input, cached = 0, output = 0) => ({
  input_tokens: input, cached_input_tokens: cached, output_tokens: output, total_tokens: input + output,
});
const response = (id, usage, extra = {}) => ({
  type: 'token_usage_record', payload: { response_id: id, usage, ...extra },
});
const compacted = (record, id = record.payload.response_id) => ({
  type: 'compacted', payload: { compaction_response_id: id, latest_token_usage_record: record.payload },
});
const snapshot = (total, last) => ({
  type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } },
});
function appendEntries(file, ...entries) {
  fs.appendFileSync(file, entries.map(JSON.stringify).join('\n') + '\n');
}

test('analyzeCodex counts each compaction once across windows and resumed rollouts', async () => {
  const { root, uuid, oldFile, newFile } = resumedUsageFixture([[100, 100]], []);
  const first = response('first', requestUsage(80, 30, 4));
  const second = response('second', requestUsage(80, 30, 4));
  appendEntries(oldFile, first, compacted(first), snapshot(requestUsage(100), requestUsage(100)),
    response('ordinary', requestUsage(20)), snapshot(requestUsage(120), requestUsage(20)),
    compacted(second));
  appendEntries(newFile, compacted(first), second, compacted(second),
    response('resumed', requestUsage(10)), snapshot(requestUsage(130), requestUsage(10)));
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.deepEqual(r.tokens, { input: 230, cacheRead: 60, output: 8, cacheWrite: 0 });
});

test('analyzeCodex prices a compaction identically when the counter omits, includes or batches it', async () => {
  const large = requestUsage(300_000, 200_000, 1000);
  const compact = response('compact', large, { model: 'gpt-6-sol' });
  const next = requestUsage(10_000, 1000, 200);
  const combined = requestUsage(310_000, 201_000, 1200);
  const ordinary = response('next', next);
  for (const [mode, entries] of Object.entries({
    omitted: [ordinary, snapshot(next, next)],
    included: [snapshot(large, large), ordinary, snapshot(combined, next)],
    batched: [ordinary, snapshot(combined, next)],
    'missing last usage': [ordinary, snapshot(combined)],
    'combined last usage': [ordinary, snapshot(combined, combined)],
    'counter-only next call': [snapshot(combined, next)],
  })) {
    const { root, uuid } = fixtureTimestamped([
      { type: 'turn_context', payload: { model: 'gpt-6-luna' } },
      compact, compacted(compact), ...entries,
    ]);
    const r = await analyzeCodex(uuid, { sessionsDir: root });
    const long = { input: 100_000, cacheRead: 200_000, output: 1000 };
    assert.deepEqual(r.totals, {
      'gpt-6-sol': { ...long, long },
      'gpt-6-luna': { input: 9000, cacheRead: 1000, output: 200 },
    }, mode);
    assert.ok(Math.abs(r.usd - 0.49601) < 1e-10, mode);
  }
});

test('analyzeCodex keeps counter-only history alongside a recorded long final response', async () => {
  const final = requestUsage(300_000, 200_000, 1000);
  const { root, uuid } = fixtureTimestamped([
    { type: 'turn_context', payload: { model: 'gpt-6-sol' } },
    response('final', final, { thread_token_usage: requestUsage(700_000, 200_000, 1200) }),
    snapshot(requestUsage(700_000, 200_000, 1200), final),
  ]);
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.deepEqual(r.totals['gpt-6-sol'], {
    input: 500_000, cacheRead: 200_000, output: 1200,
    long: { input: 100_000, cacheRead: 200_000, output: 1000 },
  });
});

test('analyzeCodex keeps final response spend and context stable when its counter arrives late', async () => {
  const id = '11111111-2222-3333-4444-555555555555';
  const { root, files } = rolloutTree([id]);
  const file = files[id];
  const modelsCachePath = fixtureModelsCache([{ slug: 'example', contextWindow: 1000 }]);
  const final = response('final', requestUsage(300, 100, 10), { model: 'gpt-6-sol' });
  appendEntries(file, { type: 'session_meta', payload: { id } },
    { type: 'turn_context', payload: { model: 'example' } },
    snapshot(requestUsage(100), requestUsage(100)), final, final);
  const analyze = () => analyzeCodex(id, { sessionsDir: root, modelsCachePath });
  const before = await analyze();
  assert.deepEqual(before.tokens, { input: 300, cacheRead: 100, output: 10, cacheWrite: 0 });
  assert.equal(before.contextPercent, 30);
  appendEntries(file, snapshot(requestUsage(400, 100, 10), final.payload.usage));
  const after = await analyze();
  assert.deepEqual(after.totals, before.totals);
  assert.equal(after.usd, before.usd);
  assert.equal(after.contextPercent, 30);
});

test('analyzeCodex ignores restored history, foreign responses and incomplete records for spend', async () => {
  const { root, uuid, newFile } = resumedUsageFixture([[100, 100]], []);
  const history = response('old', requestUsage(200));
  appendEntries(newFile, compacted(history, null), compacted(history, 'different'),
    response('foreign', requestUsage(200), { thread_id: 'another-thread' }),
    response('partial', { input_tokens: 20 }), response('bad', requestUsage(20, 30)),
    response(null, requestUsage(50)), snapshot(requestUsage(100), requestUsage(100)));
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.tokens.input, 100);
  assert.equal(r.tokens.cacheRead, 0);
});

test('analyzeCodex reconciles a delayed final response across a resume and keeps counter-only calls', async () => {
  const { root, uuid, oldFile, newFile } = resumedUsageFixture([[100, 100]], []);
  const tail = response('tail', requestUsage(30));
  appendEntries(oldFile, tail);
  appendEntries(newFile, tail, snapshot(requestUsage(130), requestUsage(30)),
    response('resumed', requestUsage(30)), snapshot(requestUsage(160), requestUsage(30)),
    snapshot(requestUsage(190), requestUsage(30)));
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.tokens.input, 190);
});

test('analyzeCodex bills a sub-agent’s own compaction and final response once in the parent', async () => {
  const { root, uuid } = fixtureSessions();
  const id = '77777777-7777-7777-7777-777777777777';
  const file = path.join(root, `rollout-2026-06-10T09-05-00-${id}.jsonl`);
  const owner = { thread_id: id, session_id: uuid, model: 'gpt-6-sol' };
  const compact = response('compact', requestUsage(200), owner);
  const meta = { id, session_id: uuid, parent_thread_id: uuid, thread_source: 'subagent' };
  appendEntries(file, { type: 'session_meta', payload: meta },
    response('inherited', requestUsage(999), { thread_id: uuid }),
    compact, compacted(compact), response('tail', requestUsage(100), owner));
  const child = await analyzeCodex(id, { sessionsDir: root });
  const parent = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(child.tokens.input, 300);
  assert.equal(parent.tokens.input, 1600);
  assert.equal(parent.subAgentUsd, child.usd);
  assert.equal(parent.subAgents[0].usd, child.usd);
});

test('analyzeCodex counts each new call when an interrupt resume carries the old cumulative counter', async () => {
  const { root, uuid } = resumedUsageFixture([[100, 100], [200, 100], [200, 100]], [[260, 60], [310, 50]], 'interrupt');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.tokens.input, 310);
  assert.ok(Math.abs(r.usd - 310 * 2 / 1_000_000) < 1e-12);
});

test('analyzeCodex prices a resumed call under its new model', async () => {
  const { root, uuid, newFile } = resumedUsageFixture([[100, 100], [200, 100]], [[260, 60]]);
  const lines = fs.readFileSync(newFile, 'utf8').trimEnd().split('\n');
  lines[1] = JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-6-luna' } });
  fs.writeFileSync(newFile, lines.join('\n') + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.totals['gpt-6-sol'].input, 200);
  assert.equal(r.totals['gpt-6-luna'].input, 60);
  assert.ok(Math.abs(r.usd - (200 * 2 + 60 * 0.1) / 1_000_000) < 1e-12);
});

test('analyzeCodex keeps the previous model until a continuation changes it', async () => {
  const { root, uuid, newFile } = resumedUsageFixture([[100, 100]], [[160, 60]]);
  const lines = fs.readFileSync(newFile, 'utf8').trimEnd().split('\n');
  lines.splice(1, 1);
  fs.writeFileSync(newFile, lines.join('\n') + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.deepEqual(r.totals, { 'gpt-6-sol': { input: 160, output: 0, cacheRead: 0 } });
});

test('analyzeCodex does not carry a fallback model into a continuation', async () => {
  const { root, uuid, oldFile, newFile } = resumedUsageFixture([[100, 100]], [[130, 30], [170, 40]]);
  const oldLines = fs.readFileSync(oldFile, 'utf8').trimEnd().split('\n');
  oldLines.splice(1, 1);
  fs.writeFileSync(oldFile, oldLines.join('\n') + '\n');
  const newLines = fs.readFileSync(newFile, 'utf8').trimEnd().split('\n');
  const model = newLines.splice(1, 1)[0];
  newLines.splice(2, 0, model);
  fs.writeFileSync(newFile, newLines.join('\n') + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.totals['gpt-5.5-codex'].input, 100);
  assert.equal(r.totals['gpt-6-sol'].input, 70);
});

test('analyzeCodex does not rebill a dip and recovery within a continuation', async () => {
  const { root, uuid } = resumedUsageFixture([[100, 100]], [[160, 60], [150, 60], [160, 60]]);
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.tokens.input, 160);
});

test('analyzeCodex ignores a resumed file re-emitting the previous token snapshot', async () => {
  const { root, uuid } = resumedUsageFixture([[100, 100], [200, 100]], [[200, 100], [260, 60]]);
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.tokens.input, 260);
});

test('analyzeCodex counts a resumed call whose cumulative total collides with the previous snapshot', async () => {
  const { root, uuid, newFile } = resumedUsageFixture([[100, 100], [200, 100]], [[200, 100]]);
  const lines = fs.readFileSync(newFile, 'utf8').trimEnd().split('\n');
  lines.splice(2, 0, JSON.stringify({ type: 'response_item', payload: {
    type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'New response after rewind' }],
  } }));
  fs.writeFileSync(newFile, lines.join('\n') + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.tokens.input, 300);
});

test('analyzeCodex counts a resumed collision when the call only emitted reasoning', async () => {
  const { root, uuid, newFile } = resumedUsageFixture([[100, 100], [200, 100]], [[200, 100]]);
  const lines = fs.readFileSync(newFile, 'utf8').trimEnd().split('\n');
  lines.splice(2, 0, JSON.stringify({ type: 'response_item', payload: { type: 'reasoning', summary: [] } }));
  fs.writeFileSync(newFile, lines.join('\n') + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.tokens.input, 300);
});

test('analyzeCodex counts a resumed collision when the call only emitted a tool request', async () => {
  const { root, uuid, newFile } = resumedUsageFixture([[100, 100], [200, 100]], [[200, 100]]);
  const lines = fs.readFileSync(newFile, 'utf8').trimEnd().split('\n');
  lines.splice(2, 0, JSON.stringify({ type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: '{}' } }));
  fs.writeFileSync(newFile, lines.join('\n') + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.tokens.input, 300);
});

test('analyzeCodex floors missing and empty last usage at the prior cumulative baseline', async () => {
  for (const last of [undefined, {}]) {
    const { root, uuid, newFile } = resumedUsageFixture([[100, 100], [200, 100]], []);
    const usage = { input_tokens: 240, cached_input_tokens: 0, output_tokens: 0, total_tokens: 240 };
    fs.appendFileSync(newFile, JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: {
      total_token_usage: usage, ...(last === undefined ? {} : { last_token_usage: last }),
    } } }) + '\n');
    const r = await analyzeCodex(uuid, { sessionsDir: root });
    assert.equal(r.tokens.input, 240);
  }
});

test('analyzeCodex does not add a reset cumulative total when last usage is missing', async () => {
  const { root, uuid, newFile } = resumedUsageFixture([[100, 100], [200, 100]], []);
  fs.appendFileSync(newFile, JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: {
    total_token_usage: { input_tokens: 140, cached_input_tokens: 0, output_tokens: 0, total_tokens: 140 },
  } } }) + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.tokens.input, 200);
});

test('analyzeCodex prices a long call from the cumulative delta when last usage is empty', async () => {
  const { root, uuid, newFile } = resumedUsageFixture([[100_000, 100_000]], []);
  fs.appendFileSync(newFile, JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: {
    total_token_usage: { input_tokens: 400_000, cached_input_tokens: 0, output_tokens: 0, total_tokens: 400_000 },
    last_token_usage: {},
  } } }) + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.tokens.input, 400_000);
  assert.ok(Math.abs(r.usd - (100_000 * 2 + 300_000 * 4) / 1_000_000) < 1e-9);
});

test('analyzeCodex includes spend before a rewind that resets the cumulative counter', async () => {
  const { root, uuid, oldFile, newFile } = resumedUsageFixture([[100, 100], [200, 100]], [[140, 40], [190, 50]]);
  const modelsCachePath = fixtureModelsCache([{ slug: 'gpt-6-sol', contextWindow: 200 }]);
  fs.appendFileSync(oldFile, JSON.stringify({ type: 'token_usage_record', payload: { usage: { input_tokens: 180 } } }) + '\n');
  fs.appendFileSync(newFile, JSON.stringify({ type: 'token_usage_record', payload: { usage: { input_tokens: 50 } } }) + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root, modelsCachePath });
  assert.equal(r.tokens.input, 290);
  assert.ok(Math.abs(r.usd - 290 * 2 / 1_000_000) < 1e-12);
  assert.equal(r.contextPercent, 25);
});

test('analyzeCodex keeps the unsplit cumulative total when a rate-limit update repeats the last call', async () => {
  const { root, uuid } = fixtureSessions();
  const file = path.join(root, '2026', '06', '10', `rollout-2026-06-10T09-00-00-${uuid}.jsonl`);
  fs.appendFileSync(file, JSON.stringify({ type: 'event_msg', payload: { type: 'token_count', info: {
    total_token_usage: { input_tokens: 1500, cached_input_tokens: 200, output_tokens: 300, total_tokens: 1800 },
    last_token_usage: { input_tokens: 500, cached_input_tokens: 200, output_tokens: 100, total_tokens: 600 },
  } } }) + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.deepEqual(r.tokens, { input: 1300, output: 300, cacheWrite: 0, cacheRead: 200 });
});

test('analyzeCodex bills requests over 272K prompt tokens at the long-context rate', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cxr-'));
  const day = path.join(root, '2026', '06', '10');
  fs.mkdirSync(day, { recursive: true });
  const uuid = '99999999-2222-3333-4444-555555555555';
  const usage = (i, c, o) => ({ input_tokens: i, cached_input_tokens: c, output_tokens: o, total_tokens: i + o });
  const tc = (total, last) => ({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } } });
  const lines = [
    { type: 'session_meta', payload: { id: uuid, cwd: '/work/proj' } },
    { type: 'turn_context', payload: { model: 'gpt-6-sol' } },
    tc(usage(100_000, 0, 1_000), usage(100_000, 0, 1_000)),
    tc(usage(400_000, 0, 2_000), usage(300_000, 0, 1_000)),
    // Rate-limit-only re-emit: same running total, must not count the long request twice.
    tc(usage(400_000, 0, 2_000), usage(300_000, 0, 1_000)),
  ];
  fs.writeFileSync(path.join(day, `rollout-2026-06-10T09-00-00-${uuid}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  // Short: 100K in @ $2, 1K out @ $10. Long: 300K in @ $4, 1K out @ $15.
  const expected = (100_000 * 2 + 1_000 * 10 + 300_000 * 4 + 1_000 * 15) / 1_000_000;
  assert.ok(Math.abs(r.usd - expected) < 1e-9, `${r.usd} !== ${expected}`);
});

test('analyzeCodex prices each request at the model in force when it ran', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cxr-'));
  const day = path.join(root, '2026', '06', '10');
  fs.mkdirSync(day, { recursive: true });
  const uuid = '88888888-2222-3333-4444-555555555555';
  const usage = (i, c, o) => ({ input_tokens: i, cached_input_tokens: c, output_tokens: o, total_tokens: i + o });
  const tc = (total, last) => ({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } } });
  const lines = [
    { type: 'session_meta', payload: { id: uuid, cwd: '/work/proj' } },
    tc(usage(1_000, 0, 0), usage(1_000, 0, 0)),
    { type: 'turn_context', payload: { model: 'gpt-6-sol' } },
    tc(usage(11_000, 4_000, 500), usage(10_000, 4_000, 500)),
    { type: 'turn_context', payload: { model: 'gpt-6-luna' } },
    tc(usage(111_000, 54_000, 2_500), usage(100_000, 50_000, 2_000)),
  ];
  fs.writeFileSync(path.join(day, `rollout-2026-06-10T09-00-00-${uuid}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  // Pre-turn_context usage goes to the first model named.
  assert.deepEqual(r.totals, {
    'gpt-6-sol': { input: 7_000, output: 500, cacheRead: 4_000 },
    'gpt-6-luna': { input: 50_000, output: 2_000, cacheRead: 50_000 },
  });
  assert.equal(r.model, 'gpt-6-luna');
  const expected = (7_000 * 2 + 500 * 10 + 4_000 * 0.2 + 50_000 * 0.1 + 2_000 * 0.5 + 50_000 * 0.01) / 1_000_000;
  assert.ok(Math.abs(r.usd - expected) < 1e-9, `${r.usd} !== ${expected}`);
});

test('analyzeCodex gives pre-context usage to the first model named, even one with no usage of its own', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cxr-'));
  const day = path.join(root, '2026', '06', '10');
  fs.mkdirSync(day, { recursive: true });
  const uuid = '77777777-2222-3333-4444-555555555555';
  const tc = (i) => ({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: i, cached_input_tokens: 0, output_tokens: 0 } } } });
  const lines = [
    { type: 'session_meta', payload: { id: uuid, cwd: '/work/proj' } },
    tc(100),
    { type: 'turn_context', payload: { model: 'gpt-6-sol' } },
    { type: 'turn_context', payload: { model: 'gpt-6-luna' } },
    tc(110),
  ];
  fs.writeFileSync(path.join(day, `rollout-2026-06-10T09-00-00-${uuid}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.totals['gpt-6-sol'].input, 100);
  assert.equal(r.totals['gpt-6-luna'].input, 10);
});

test('analyzeCodex never double-counts or goes negative when a counter dips across a model switch', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cxr-'));
  const day = path.join(root, '2026', '06', '10');
  fs.mkdirSync(day, { recursive: true });
  const uuid = '66666666-2222-3333-4444-555555555555';
  const tc = (i, o, last) => ({ type: 'event_msg', payload: { type: 'token_count', info: {
    total_token_usage: { input_tokens: i, cached_input_tokens: 0, output_tokens: o },
    last_token_usage: last || { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 },
  } } });
  const ctx = (model) => ({ type: 'turn_context', payload: { model } });
  const lines = [
    { type: 'session_meta', payload: { id: uuid, cwd: '/work/proj' } },
    ctx('gpt-6-sol'),
    tc(300_000, 100, { input_tokens: 300_000, cached_input_tokens: 0, output_tokens: 100 }),
    ctx('gpt-6-luna'),
    tc(200_000, 90),
    ctx('gpt-6-sol'),
    tc(400_000, 110, { input_tokens: 400_000, cached_input_tokens: 0, output_tokens: 20 }),
  ];
  fs.writeFileSync(path.join(day, `rollout-2026-06-10T09-00-00-${uuid}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.deepEqual(r.tokens, { input: 400_000, output: 110, cacheWrite: 0, cacheRead: 0 });
  assert.deepEqual(r.totals['gpt-6-luna'], { input: 0, output: 0, cacheRead: 0 });
  assert.deepEqual(r.totals['gpt-6-sol'].long, { input: 400_000, output: 110, cacheRead: 0 });
});

test('analyzeCodex keeps long-context usage within its bucket when input dips as cache rises', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cxr-'));
  const day = path.join(root, '2026', '06', '10');
  fs.mkdirSync(day, { recursive: true });
  const uuid = '55555555-2222-3333-4444-555555555555';
  const tc = (total, last) => ({ type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: total, last_token_usage: last } } });
  const lines = [
    { type: 'session_meta', payload: { id: uuid, cwd: '/work/proj' } },
    { type: 'turn_context', payload: { model: 'gpt-6-sol' } },
    tc({ input_tokens: 300_001, cached_input_tokens: 0, output_tokens: 100 }, { input_tokens: 300_001, cached_input_tokens: 0, output_tokens: 100 }),
    tc({ input_tokens: 200_000, cached_input_tokens: 100_000, output_tokens: 200 }, { input_tokens: 100_000, cached_input_tokens: 100_000, output_tokens: 100 }),
  ];
  fs.writeFileSync(path.join(day, `rollout-2026-06-10T09-00-00-${uuid}.jsonl`), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  const t = r.totals['gpt-6-sol'];
  for (const k of ['input', 'output', 'cacheRead']) assert.ok(t.long[k] <= t[k], `${k}: long ${t.long[k]} > ${t[k]}`);
});

test('analyzeCodex folds native sub-agent usage into its parent and exposes a completed row', async () => {
  const { root, uuid } = fixtureSessions();
  const child = '66666666-7777-8888-9999-aaaaaaaaaaaa';
  const file = path.join(root, '2026', '06', '10', `rollout-2026-06-10T09-05-00-${child}.jsonl`);
  fs.writeFileSync(file, [
    { timestamp: '2026-06-10T09:05:00.000Z', type: 'session_meta', payload: {
      id: child, parent_thread_id: uuid, thread_source: 'subagent', agent_path: '/root/investigate_parser', agent_role: 'worker',
    } },
    { type: 'turn_context', payload: { model: 'gpt-5.5' } },
    { timestamp: '2026-06-10T09:06:00.000Z', type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 400, cached_input_tokens: 100, output_tokens: 50 } } } },
    { timestamp: '2026-06-10T09:07:00.000Z', type: 'event_msg', payload: { type: 'task_complete' } },
  ].map((line) => JSON.stringify(line)).join('\n') + '\n');

  const parent = await analyzeCodex(uuid, { sessionsDir: root });
  const own = await analyzeCodex(child, { sessionsDir: root });

  assert.equal(parent.tokens.input, 1600);
  assert.equal(parent.tokens.cacheRead, 300);
  assert.equal(parent.tokens.output, 350);
  assert.equal(parent.subAgentUsd, own.usd);
  assert.ok(parent.usd > own.usd);
  assert.deepEqual(parent.subAgents, [{
    id: child,
    agentType: 'worker',
    label: 'investigate_parser',
    kind: 'background',
    status: 'completed',
    startedAt: Date.parse('2026-06-10T09:05:00.000Z'),
    endedAt: Date.parse('2026-06-10T09:07:00.000Z'),
    usd: own.usd,
  }]);
});

test('analyzeCodex includes a resumed sub-agent rollout in parent and child spend', async () => {
  const { root, uuid } = fixtureSessions();
  const child = '66666666-7777-8888-9999-aaaaaaaaaaaa';
  const day = path.join(root, '2026', '06', '10');
  const oldFile = path.join(day, `rollout-2026-06-10T09-05-00-${child}.jsonl`);
  const newFile = path.join(day, `rollout-2026-06-10T09-10-00-${child}_01a0ec5d-555a-7f10-abc5-35aa3badf9e4.jsonl`);
  const meta = { type: 'session_meta', payload: { id: child, session_id: child, parent_thread_id: uuid, thread_source: 'subagent' } };
  const model = { type: 'turn_context', payload: { model: 'gpt-5.5' } };
  const count = (input) => ({ type: 'event_msg', payload: { type: 'token_count', info: {
    total_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 0, total_tokens: input },
    last_token_usage: { input_tokens: input, cached_input_tokens: 0, output_tokens: 0, total_tokens: input },
  } } });
  fs.writeFileSync(oldFile, [meta, model, count(100)].map((line) => JSON.stringify(line)).join('\n') + '\n');
  fs.writeFileSync(newFile, [meta, model, count(30)].map((line) => JSON.stringify(line)).join('\n') + '\n');
  const own = await analyzeCodex(child, { sessionsDir: root });
  const parent = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(own.tokens.input, 130);
  assert.equal(parent.tokens.input, 1430);
  assert.equal(parent.subAgents[0].usd, own.usd);
  fs.appendFileSync(oldFile, JSON.stringify(count(150)) + '\n');
  const refreshed = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(refreshed.tokens.input, 1480, 'a change in an older child file invalidates the parent cost cache');
});

test('findRolloutChain uses a sub-agent metadata id when session_id names its parent', async () => {
  const { root, uuid } = fixtureSessions();
  const child = '62626262-7777-8888-9999-aaaaaaaaaaaa';
  const file = path.join(root, '2026', '06', '10', `rollout-2026-06-10T09-05-00-${child}.jsonl`);
  fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: {
    id: child, session_id: uuid, thread_source: 'subagent', parent_thread_id: uuid,
  } }) + '\n');
  assert.deepEqual(await findRolloutChain(child, root), [file]);
});

test('codexSubagentDetail reads prompt, tool calls, and result from a child rollout', async () => {
  const { root, uuid } = fixtureSessions();
  const child = '12121212-3434-5656-7878-909090909090';
  const file = path.join(root, '2026', '06', '10', `rollout-2026-06-10T09-05-00-${child}.jsonl`);
  fs.writeFileSync(file, [
    { type: 'session_meta', payload: { id: child, parent_thread_id: uuid, thread_source: 'subagent' } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Inspect the parser' }] } },
    { type: 'response_item', payload: { type: 'function_call', name: 'exec_command', arguments: JSON.stringify({ command: 'npm test' }) } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'The parser is sound.' }] } },
  ].map((line) => JSON.stringify(line)).join('\n') + '\n');

  assert.deepEqual(await codexSubagentDetail(uuid, child, { sessionsDir: root }), {
    prompt: 'Inspect the parser',
    toolCalls: [{ name: 'exec_command', target: 'npm test' }],
    result: 'The parser is sound.',
  });
});

test('codexSubagentDetail uses the native agent_message task path when its payload is encrypted', async () => {
  const { root, uuid } = fixtureSessions();
  const child = '21212121-3434-5656-7878-909090909090';
  const file = path.join(root, '2026', '06', '10', `rollout-2026-06-10T09-05-00-${child}.jsonl`);
  fs.writeFileSync(file, [
    { type: 'session_meta', payload: { id: child, parent_thread_id: uuid, thread_source: 'subagent' } },
    { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'You are an agent in a team.' }] } },
    { type: 'response_item', payload: { type: 'agent_message', author: '/root', recipient: '/root/investigate_parser', content: [{ type: 'input_text', text: 'Message Type: NEW_TASK\nTask name: /root/investigate_parser\nSender: /root\nPayload:\n' }, { type: 'encrypted_content', text: '' }] } },
  ].map((line) => JSON.stringify(line)).join('\n') + '\n');

  assert.deepEqual(await codexSubagentDetail(uuid, child, { sessionsDir: root }), {
    prompt: 'investigate_parser', toolCalls: [], result: null,
  });
});

test('analyzeCodex keeps a multi-turn sub-agent running after a later task start', async () => {
  const { root, uuid } = fixtureSessions();
  const child = '31313131-3434-5656-7878-909090909090';
  const file = path.join(root, '2026', '06', '10', `rollout-2026-06-10T09-05-00-${child}.jsonl`);
  fs.writeFileSync(file, [
    { timestamp: '2026-06-10T09:05:00.000Z', type: 'session_meta', payload: { id: child, parent_thread_id: uuid, thread_source: 'subagent' } },
    { timestamp: '2026-06-10T09:06:00.000Z', type: 'event_msg', payload: { type: 'task_started' } },
    { timestamp: '2026-06-10T09:07:00.000Z', type: 'event_msg', payload: { type: 'task_complete' } },
    { timestamp: '2026-06-10T09:08:00.000Z', type: 'event_msg', payload: { type: 'task_started' } },
  ].map((line) => JSON.stringify(line)).join('\n') + '\n');

  const { subAgents } = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(subAgents[0].status, 'running');
  assert.equal(subAgents[0].endedAt, null);
});

// The Codex CLI stopped writing EventMsg-shaped `user_message`/`agent_message`
// lines entirely around 2026-08-19 — every rollout since is `response_item`
// only. These fixtures pin the current shape so this file's own fixtures don't
// mask the regression the old event_msg-only ones did.
function fixtureResponseItemSessions() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cxr-ri-'));
  const day = path.join(root, '2026', '09', '10');
  fs.mkdirSync(day, { recursive: true });
  const uuid = 'aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
  const file = path.join(day, `rollout-2026-09-10T09-00-00-${uuid}.jsonl`);
  const lines = [
    { type: 'session_meta', payload: { id: uuid, cwd: '/work/proj' } },
    { type: 'turn_context', payload: { model: 'gpt-5.6-terra' } },
    { type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'You are an agent...' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions\n\nDo not add comments.' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'Fix the parser bug' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'On it.' }] } },
  ];
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return { root, uuid };
}

test('analyzeCodex reads the summary from a response_item message (current rollout shape)', async () => {
  const { root, uuid } = fixtureResponseItemSessions();
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.summary, 'Fix the parser bug');
  assert.equal(r.currentModel, 'gpt-5.6-terra');
});

test('analyzeCodex skips a synthetic response_item user message (AGENTS.md, developer role) when picking the summary', async () => {
  const { root, uuid } = fixtureResponseItemSessions();
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.notEqual(r.summary, '# AGENTS.md instructions\n\nDo not add comments.');
});

// Caught in review: isSyntheticCodexMessage originally short-circuited on a
// blanket `text.startsWith('<')`, which is stricter than chat-events.js's own
// isSyntheticCodex (prefix-list only). A real human message that happens to
// start with '<' (pasted XML/HTML/markdown) must still be picked up.
test('analyzeCodex uses a real user message that starts with "<" as the summary, rather than treating it as synthetic', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cxr-angle-'));
  const day = path.join(root, '2026', '09', '10');
  fs.mkdirSync(day, { recursive: true });
  const uuid = 'bbbbbbbb-cccc-dddd-eeee-ffffffffffff';
  const file = path.join(day, `rollout-2026-09-10T09-00-00-${uuid}.jsonl`);
  fs.writeFileSync(file, [
    { type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<config><value>hello</value></config>' }] } },
    { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'got it' }] } },
  ].map((l) => JSON.stringify(l)).join('\n') + '\n');
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.summary, '<config><value>hello</value></config>');
});

test('listResumableCodex reads the summary from a response_item message', async () => {
  const { root, uuid } = fixtureResponseItemSessions();
  const { candidates } = await listResumableCodex(new Set(), { sessionsDir: root, now: Date.parse('2026-09-10T10:00:00Z') });
  assert.equal(candidates[0].summary, 'Fix the parser bug');
});

test('analyzeCodex returns nulls for an unknown id', async () => {
  const { root } = fixtureSessions();
  const r = await analyzeCodex('00000000-0000-0000-0000-000000000000', { sessionsDir: root });
  assert.equal(r.usd, null);
  assert.equal(r.tokens, null);
  assert.equal(r.hasTranscript, false);
});

test('analyzeCodex keeps the latest completed turn model when a new turn is pending', async () => {
  const { root, uuid } = fixtureTimestamped([
    { type: 'turn_context', payload: { model: 'gpt-5.5' } },
    { type: 'event_msg', payload: { type: 'agent_message', message: 'done' } },
    { type: 'turn_context', payload: { model: 'gpt-5.6-sol' } },
  ]);
  const r = await analyzeCodex(uuid, { sessionsDir: root });
  assert.equal(r.currentModel, 'gpt-5.5');
});

// A models_cache.json fixture, in the same shape Codex's own CLI writes under
// ~/.codex/models_cache.json — analyzeCodex must never hand-copy these numbers.
function fixtureModelsCache(models) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cxmc-'));
  const file = path.join(dir, 'models_cache.json');
  fs.writeFileSync(file, JSON.stringify({ models: models.map((m) => ({ slug: m.slug, context_window: m.contextWindow })) }));
  return file;
}

test('analyzeCodex computes contextPercent from the latest per-call usage, not the cumulative total', async () => {
  const { root, uuid } = fixtureTimestamped([
    { type: 'turn_context', payload: { model: 'gpt-5.6-terra' } },
    // Cumulative usage (token_count) is huge, so contextPercent would read as
    // ~100% almost immediately if it were derived from this instead.
    { type: 'event_msg', payload: { type: 'token_count', info: { total_token_usage: { input_tokens: 20_000_000, output_tokens: 50_000 } } } },
    { type: 'token_usage_record', payload: { usage: { input_tokens: 54_400, cached_input_tokens: 50_000, output_tokens: 200, total_tokens: 54_600 } } },
  ]);
  const modelsCachePath = fixtureModelsCache([{ slug: 'gpt-5.6-terra', contextWindow: 272_000 }]);
  const r = await analyzeCodex(uuid, { sessionsDir: root, modelsCachePath });
  assert.equal(r.contextPercent, 20); // 54400 / 272000 = 20%
});

test('analyzeCodex clamps contextPercent at 100 rather than reporting over', async () => {
  const { root, uuid } = fixtureTimestamped([
    { type: 'turn_context', payload: { model: 'gpt-5.6-sol' } },
    { type: 'token_usage_record', payload: { usage: { input_tokens: 500_000 } } },
  ]);
  const modelsCachePath = fixtureModelsCache([{ slug: 'gpt-5.6-sol', contextWindow: 272_000 }]);
  const r = await analyzeCodex(uuid, { sessionsDir: root, modelsCachePath });
  assert.equal(r.contextPercent, 100);
});

test('analyzeCodex reports contextPercent as null for a model absent from the cache, rather than guessing', async () => {
  const { root, uuid } = fixtureTimestamped([
    { type: 'turn_context', payload: { model: 'gpt-5.4-mini' } },
    { type: 'token_usage_record', payload: { usage: { input_tokens: 10_000 } } },
  ]);
  const modelsCachePath = fixtureModelsCache([{ slug: 'gpt-5.6-sol', contextWindow: 272_000 }]);
  const r = await analyzeCodex(uuid, { sessionsDir: root, modelsCachePath });
  assert.equal(r.contextPercent, null);
});

test('analyzeCodex reports contextPercent as null when the models cache file does not exist', async () => {
  const { root, uuid } = fixtureTimestamped([
    { type: 'turn_context', payload: { model: 'gpt-5.6-terra' } },
    { type: 'token_usage_record', payload: { usage: { input_tokens: 10_000 } } },
  ]);
  const r = await analyzeCodex(uuid, { sessionsDir: root, modelsCachePath: path.join(os.tmpdir(), 'does-not-exist-models-cache.json') });
  assert.equal(r.contextPercent, null);
});

test('analyzeCodex reports contextPercent as null before any per-call usage record has been seen', async () => {
  const { root, uuid } = fixtureTimestamped([
    { type: 'turn_context', payload: { model: 'gpt-5.6-terra' } },
  ]);
  const modelsCachePath = fixtureModelsCache([{ slug: 'gpt-5.6-terra', contextWindow: 272_000 }]);
  const r = await analyzeCodex(uuid, { sessionsDir: root, modelsCachePath });
  assert.equal(r.contextPercent, null);
});

test('analyzeCodex returns contextPercent: null for an unknown id', async () => {
  const { root } = fixtureSessions();
  const r = await analyzeCodex('00000000-0000-0000-0000-000000000000', { sessionsDir: root });
  assert.equal(r.contextPercent, null);
});

// Adversarial review (PR #148): analyzeCodex's own result cache is keyed on the
// rollout FAMILY's signature (file sizes/mtimes), which does not change when
// Codex CLI refreshes models_cache.json in place — so the fix that folds the
// cache file's own mtime into that signature is load-bearing. Prove it here
// rather than only asserting it by inspection: same session, same rollout
// (nothing about it changes between the two calls), only the models cache
// mutates — a stale cache would keep serving the FIRST contextPercent forever.
test('analyzeCodex invalidates its own result cache when models_cache.json changes, even though no rollout file did', async () => {
  const { root, uuid } = fixtureTimestamped([
    { type: 'turn_context', payload: { model: 'gpt-5.6-terra' } },
    { type: 'token_usage_record', payload: { usage: { input_tokens: 54_400 } } },
  ]);
  const modelsCachePath = fixtureModelsCache([{ slug: 'gpt-5.6-terra', contextWindow: 272_000 }]);
  const first = await analyzeCodex(uuid, { sessionsDir: root, modelsCachePath });
  assert.equal(first.contextPercent, 20); // 54400 / 272000

  // Codex CLI refreshes its cache in place with a smaller window for the same
  // model — nudge the mtime forward explicitly so this doesn't depend on the
  // filesystem's clock resolution happening to tick between the two writes.
  const bumpedMtime = (fs.statSync(modelsCachePath).mtimeMs + 60_000) / 1000;
  fs.writeFileSync(modelsCachePath, JSON.stringify({ models: [{ slug: 'gpt-5.6-terra', context_window: 100_000 }] }));
  fs.utimesSync(modelsCachePath, bumpedMtime, bumpedMtime);

  const second = await analyzeCodex(uuid, { sessionsDir: root, modelsCachePath });
  assert.equal(second.contextPercent, 54); // 54400 / 100000, rounded — NOT the stale 20
});

test('listResumableCodex surfaces sessions with cwd + summary, tagged codex', async () => {
  const { root, uuid } = fixtureSessions();
  const { candidates, total } = await listResumableCodex(new Set(), { sessionsDir: root, now: Date.parse('2026-06-10T10:00:00Z') });
  assert.equal(total, 1);
  assert.equal(candidates[0].sessionId, uuid);
  assert.equal(candidates[0].cwd, '/work/proj');
  assert.equal(candidates[0].summary, 'Fix the parser bug');
  assert.equal(candidates[0].agent, 'codex');
});

test('listResumableCodex lists a conversation once after a same-id resume', async () => {
  const { root, uuid } = fixtureSessions();
  const day = path.join(root, '2026', '06', '10');
  const resumed = path.join(day, `rollout-2026-06-10T10-00-00-${uuid}_01a0e819-57a8-7823-b332-3a6efe7548d3.jsonl`);
  fs.writeFileSync(resumed, JSON.stringify({ type: 'session_meta', payload: { id: uuid, cwd: '/work/proj' } }) + '\n');
  const { candidates } = await listResumableCodex(new Set(), { sessionsDir: root, now: Date.now() });
  assert.equal(candidates.filter((candidate) => candidate.sessionId === uuid).length, 1);
});

test('listResumableCodex prefers a resumed file minted in the same second', async () => {
  const { root, uuid } = fixtureSessions();
  const day = path.join(root, '2026', '06', '10');
  const resumed = path.join(day, `rollout-2026-06-10T09-00-00-${uuid}_01a0e819-57a8-7823-b332-3a6efe7548d3.jsonl`);
  fs.writeFileSync(resumed, JSON.stringify({ type: 'session_meta', payload: { id: uuid, cwd: '/work/proj' } }) + '\n');
  const { candidates } = await listResumableCodex(new Set(), { sessionsDir: root, now: Date.now() });
  assert.equal(candidates.find((candidate) => candidate.sessionId === uuid)?.summary, null);
});

test('listResumableCodex excludes ids already shown', async () => {
  const { root, uuid } = fixtureSessions();
  const { total } = await listResumableCodex(new Set([uuid]), { sessionsDir: root, now: Date.parse('2026-06-10T10:00:00Z') });
  assert.equal(total, 0);
});

test('listResumableCodex excludes native sub-agent rollouts', async () => {
  const { root, uuid } = fixtureSessions();
  const child = '41414141-3434-5656-7878-909090909090';
  fs.writeFileSync(path.join(root, '2026', '06', '10', 'rollout-2026-06-10T09-05-00-' + child + '.jsonl'), [
    { type: 'session_meta', payload: { id: child, parent_thread_id: uuid, thread_source: 'subagent' } },
  ].map((line) => JSON.stringify(line)).join('\n') + '\n');

  const { candidates } = await listResumableCodex(new Set(), { sessionsDir: root, now: Date.parse('2026-06-10T10:00:00Z') });
  assert.deepEqual(candidates.map((candidate) => candidate.sessionId), [uuid]);
});

function fixtureTimestamped(lines) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cxr-ts-'));
  const uuid = '99999999-8888-7777-6666-555555555555';
  const file = path.join(root, `rollout-2026-07-01T00-00-00-${uuid}.jsonl`);
  fs.writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return { root, uuid };
}

test('activityInRangeCodex counts user_message/agent_message turns with a timestamp in range', async () => {
  const { root, uuid } = fixtureTimestamped([
    { timestamp: '2026-07-01T09:00:00.000Z', type: 'event_msg', payload: { type: 'user_message', message: 'hi' } },
    { timestamp: '2026-07-01T09:00:05.000Z', type: 'event_msg', payload: { type: 'agent_message', message: 'hello' } },
    { timestamp: '2026-07-02T09:00:00.000Z', type: 'event_msg', payload: { type: 'user_message', message: 'next day' } },
  ]);
  const start = Date.parse('2026-07-01T00:00:00.000Z');
  const end = start + 86_400_000;
  const r = await activityInRangeCodex(uuid, start, end, root);
  assert.equal(r.messageCount, 2);
  assert.equal(r.firstActivity, start + 9 * 3_600_000);
  assert.equal(r.lastActivity, start + 9 * 3_600_000 + 5000);
});

test('activityInRangeCodex ignores non-message event kinds (token_count, task_started)', async () => {
  const { root, uuid } = fixtureTimestamped([
    { timestamp: '2026-07-01T09:00:00.000Z', type: 'session_meta', payload: {} },
    { timestamp: '2026-07-01T09:00:01.000Z', type: 'event_msg', payload: { type: 'task_started' } },
    { timestamp: '2026-07-01T09:00:02.000Z', type: 'event_msg', payload: { type: 'token_count' } },
  ]);
  const start = Date.parse('2026-07-01T00:00:00.000Z');
  const end = start + 86_400_000;
  const r = await activityInRangeCodex(uuid, start, end, root);
  assert.equal(r.messageCount, 0);
});

// Current rollouts (post ~2026-08-19) carry no event_msg user_message/agent_message
// lines at all — only response_item. This is the shape that matters going forward.
test('activityInRangeCodex counts response_item user/assistant messages (current rollout shape)', async () => {
  const { root, uuid } = fixtureTimestamped([
    { timestamp: '2026-07-01T09:00:00.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] } },
    { timestamp: '2026-07-01T09:00:05.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hello' }] } },
    { timestamp: '2026-07-02T09:00:00.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'next day' }] } },
  ]);
  const start = Date.parse('2026-07-01T00:00:00.000Z');
  const end = start + 86_400_000;
  const r = await activityInRangeCodex(uuid, start, end, root);
  assert.equal(r.messageCount, 2);
  assert.equal(r.firstActivity, start + 9 * 3_600_000);
  assert.equal(r.lastActivity, start + 9 * 3_600_000 + 5000);
});

test('activityInRangeCodex excludes a developer-role response_item and a synthetic user-role one (AGENTS.md, environment_context)', async () => {
  const { root, uuid } = fixtureTimestamped([
    { timestamp: '2026-07-01T09:00:00.000Z', type: 'response_item', payload: { type: 'message', role: 'developer', content: [{ type: 'input_text', text: 'instructions' }] } },
    { timestamp: '2026-07-01T09:00:01.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<environment_context>...</environment_context>' }] } },
    { timestamp: '2026-07-01T09:00:02.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '# AGENTS.md instructions' }] } },
    { timestamp: '2026-07-01T09:00:03.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'a real prompt' }] } },
  ]);
  const start = Date.parse('2026-07-01T00:00:00.000Z');
  const end = start + 86_400_000;
  const r = await activityInRangeCodex(uuid, start, end, root);
  assert.equal(r.messageCount, 1);
});

// Pre-8/19 rollouts carry BOTH shapes for the same turn (event_msg mirrors
// response_item verbatim — see chat-events.js's own comment on this). ORing
// the two shapes together would double the true turn count on every legacy
// rollout; response_item must win outright when it has anything at all.
test('activityInRangeCodex does not double-count a legacy rollout that carries both event_msg and response_item for the same turn', async () => {
  const { root, uuid } = fixtureTimestamped([
    { timestamp: '2026-07-01T09:00:00.000Z', type: 'event_msg', payload: { type: 'user_message', message: 'hi' } },
    { timestamp: '2026-07-01T09:00:00.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'hi' }] } },
    { timestamp: '2026-07-01T09:00:05.000Z', type: 'event_msg', payload: { type: 'agent_message', message: 'hello' } },
    { timestamp: '2026-07-01T09:00:05.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'hello' }] } },
  ]);
  const start = Date.parse('2026-07-01T00:00:00.000Z');
  const end = start + 86_400_000;
  const r = await activityInRangeCodex(uuid, start, end, root);
  assert.equal(r.messageCount, 2);
});

// Caught in review: on a legacy rollout with a real '<'-leading user message,
// the (previously overbroad) synthetic filter dropped the user turn from the
// "current" tally while the assistant turn still made it non-zero — so the
// per-file preference picked the undercounted "current" tally over the
// correct "legacy" one. Confirms the fix, not just the filter unit-level.
test('activityInRangeCodex counts a "<"-leading real message on a mixed legacy/current rollout without losing it to the tally preference', async () => {
  const { root, uuid } = fixtureTimestamped([
    { timestamp: '2026-07-01T09:00:00.000Z', type: 'event_msg', payload: { type: 'user_message', message: '<config>hello</config>' } },
    { timestamp: '2026-07-01T09:00:00.000Z', type: 'response_item', payload: { type: 'message', role: 'user', content: [{ type: 'input_text', text: '<config>hello</config>' }] } },
    { timestamp: '2026-07-01T09:00:05.000Z', type: 'event_msg', payload: { type: 'agent_message', message: 'got it' } },
    { timestamp: '2026-07-01T09:00:05.000Z', type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: 'got it' }] } },
  ]);
  const start = Date.parse('2026-07-01T00:00:00.000Z');
  const end = start + 86_400_000;
  const r = await activityInRangeCodex(uuid, start, end, root);
  assert.equal(r.messageCount, 2);
});

test('activityInRangeCodex returns null when no rollout exists for the id', async () => {
  const { root } = fixtureTimestamped([]);
  const r = await activityInRangeCodex('00000000-0000-0000-0000-000000000000', 0, 1, root);
  assert.equal(r, null);
});


// --- findRollout ---------------------------------------------------------
// Deliberately parallel to transcript-reader.test.js's findTranscript tests,
// including the #96 stale-path case: the two resolvers are the Claude and Codex
// halves of one job (conversation-file.js), and they have to behave alike.

function rolloutTree(uuids) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'cxr-find-'));
  const day = path.join(root, '2026', '09', '06');
  fs.mkdirSync(day, { recursive: true });
  const files = {};
  for (const uuid of uuids) {
    const file = path.join(day, `rollout-2026-09-06T09-00-00-${uuid}.jsonl`);
    fs.writeFileSync(file, '');
    files[uuid] = file;
  }
  return { root, files };
}

test('findRollout: resolves a session id to its rollout, deep in the date tree', async () => {
  const a = '11111111-1111-1111-1111-111111111111';
  const b = '22222222-2222-2222-2222-222222222222';
  const { root, files } = rolloutTree([a, b]);
  assert.equal(await findRollout(a, root), files[a]);
  assert.equal(await findRollout(b, root), files[b]);
});

test('findRollout: a resumed rollout uses its leading conversation id and supersedes the old file', async () => {
  const uuid = '01a0c473-2740-7970-8667-e6f359444905';
  const suffix = '01a0e819-57a8-7823-b332-3a6efe7548d3';
  const { root } = rolloutTree([]);
  const day = path.join(root, '2026', '09', '06');
  const oldFile = path.join(day, `rollout-2026-09-28T13-00-00-${uuid}.jsonl`);
  const liveFile = path.join(day, `rollout-2026-09-28T13-59-30-${uuid}_${suffix}.jsonl`);
  fs.writeFileSync(oldFile, '');
  fs.writeFileSync(liveFile, '');
  assert.equal(await findRollout(uuid, root), liveFile);
  assert.equal((await buildRolloutIndex(root)).get(uuid), liveFile);
  assert.equal(await findRollout(suffix, root), null);
});

test('findRolloutChain: includes both interrupt and rewind resumes in filename order, verifying metadata', async () => {
  const uuid = '01a0c473-2740-7970-8667-e6f359444905';
  const suffix = '01a0e819-57a8-7823-b332-3a6efe7548d3';
  const { root } = rolloutTree([]);
  const names = [
    `rollout-2026-09-21T15-51-16-${uuid}.jsonl`,
    `rollout-2026-09-28T13-59-30-${uuid}_${suffix}.jsonl`,
    `rollout-2026-09-29T09-52-14-${uuid}_01a0ec5d-555a-7f10-abc5-35aa3badf9e4.jsonl`,
  ];
  const files = names.map((name, i) => {
    const day = path.join(root, '2026', '09', String(21 + i).padStart(2, '0'));
    fs.mkdirSync(day, { recursive: true });
    const file = path.join(day, name);
    fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { session_id: uuid, id: uuid, thread_source: 'user' } }) + '\n');
    return file;
  });
  const impostor = path.join(root, '2026', '09', '23', `rollout-2026-09-30T00-00-00-${uuid}_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jsonl`);
  fs.writeFileSync(impostor, JSON.stringify({ type: 'session_meta', payload: { id: uuid, session_id: suffix, thread_source: 'user' } }) + '\n');
  assert.deepEqual(await findRolloutChain(uuid, root), files);
  assert.deepEqual(await findRolloutChain(suffix, root), []);
});

test('findRolloutChain: cached chain discovers a later resume after the path TTL', async () => {
  const uuid = '01a0e9b4-6b88-7e81-98c4-3db1929502a3';
  const { root } = rolloutTree([]);
  const day = path.join(root, '2026', '09', '29');
  const oldFile = path.join(day, `rollout-2026-09-28T21-28-30-${uuid}.jsonl`);
  const nextFile = path.join(day, `rollout-2026-09-29T09-52-14-${uuid}_01a0ec5d-555a-7f10-abc5-35aa3badf9e4.jsonl`);
  const meta = JSON.stringify({ type: 'session_meta', payload: { session_id: uuid, id: uuid, thread_source: 'user' } }) + '\n';
  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(oldFile, meta);
  assert.deepEqual(await findRolloutChain(uuid, root), [oldFile]);
  fs.writeFileSync(nextFile, meta);
  const realNow = Date.now;
  Date.now = () => realNow() + 6000;
  try {
    assert.deepEqual(await findRolloutChain(uuid, root), [oldFile, nextFile]);
  } finally {
    Date.now = realNow;
  }
});

test('findRolloutChain: a repeat chat poll does not rewalk or reread rollout headers', async () => {
  const uuid = '01a0e9b4-6b88-7e81-98c4-3db1929502a3';
  const { root } = rolloutTree([]);
  const day = path.join(root, '2026', '09', '29');
  const file = path.join(day, `rollout-2026-09-29T09-52-14-${uuid}.jsonl`);
  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ type: 'session_meta', payload: { session_id: uuid, base_instructions: 'x'.repeat(20_000) } }) + '\n');
  const realReaddir = fsp.readdir;
  const realOpen = fsp.open;
  let walks = 0;
  let opens = 0;
  fsp.readdir = (...args) => { walks += 1; return realReaddir(...args); };
  fsp.open = (...args) => { opens += 1; return realOpen(...args); };
  try {
    assert.deepEqual(await findRolloutChain(uuid, root), [file]);
    const firstWalks = walks;
    const firstOpens = opens;
    assert.ok(firstWalks > 0 && firstOpens > 0);
    assert.deepEqual(await findRolloutChain(uuid, root), [file]);
    assert.equal(walks, firstWalks);
    assert.equal(opens, firstOpens);
  } finally {
    fsp.readdir = realReaddir;
    fsp.open = realOpen;
  }
});

test('findRolloutChain: resolving many ids shares one candidate-tree walk', async () => {
  const ids = ['11111111-1111-1111-1111-111111111111', '22222222-2222-2222-2222-222222222222'];
  const { root, files } = rolloutTree(ids);
  for (const id of ids) fs.writeFileSync(files[id], JSON.stringify({ type: 'session_meta', payload: { session_id: id } }) + '\n');
  const realReaddir = fsp.readdir;
  let walks = 0;
  fsp.readdir = (...args) => { walks += 1; return realReaddir(...args); };
  try {
    await findRolloutChain(ids[0], root);
    const afterFirst = walks;
    await findRolloutChain(ids[1], root);
    assert.equal(walks, afterFirst);
  } finally {
    fsp.readdir = realReaddir;
  }
});

test('findRolloutChain: evicts old conversations instead of retaining paths forever', async () => {
  const { root } = rolloutTree([]);
  const day = path.join(root, '2026', '09', '29');
  fs.mkdirSync(day, { recursive: true });
  const ids = Array.from({ length: 51 }, (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`);
  for (const id of ids) {
    fs.writeFileSync(path.join(day, `rollout-2026-09-29T09-52-14-${id}.jsonl`),
      JSON.stringify({ type: 'session_meta', payload: { session_id: id } }) + '\n');
  }
  const realOpen = fsp.open;
  let opens = 0;
  fsp.open = (...args) => { opens += 1; return realOpen(...args); };
  try {
    for (const id of ids) assert.equal((await findRolloutChain(id, root)).length, 1);
    const before = opens;
    await findRolloutChain(ids[0], root);
    assert.ok(opens > before, 'the oldest chain is revalidated after the cache fills');
  } finally {
    fsp.open = realOpen;
  }
});

test('findRollout: an already cached old rollout gives way to a later resume', async () => {
  const uuid = '01a0c473-2740-7970-8667-e6f359444905';
  const suffix = '01a0e819-57a8-7823-b332-3a6efe7548d3';
  const { root } = rolloutTree([]);
  const day = path.join(root, '2026', '09', '06');
  const oldFile = path.join(day, `rollout-2026-09-28T13-00-00-${uuid}.jsonl`);
  const liveFile = path.join(day, `rollout-2026-09-28T13-59-30-${uuid}_${suffix}.jsonl`);
  fs.writeFileSync(oldFile, '');
  assert.equal(await findRollout(uuid, root), oldFile);
  fs.writeFileSync(liveFile, '');
  const realNow = Date.now;
  Date.now = () => realNow() + 6000;
  try {
    assert.equal(await findRollout(uuid, root), liveFile);
  } finally {
    Date.now = realNow;
  }
});

test('findRollout: an unknown id is null, and the miss is NOT cached', async () => {
  const uuid = '33333333-3333-3333-3333-333333333333';
  const { root } = rolloutTree([]);
  assert.equal(await findRollout(uuid, root), null);
  // Codex discovers a session's live id post-launch, so a rollout can appear
  // moments after the first lookup. Caching the miss would leave that session's
  // chat view permanently empty with nothing to invalidate it.
  const day = path.join(root, '2026', '09', '06');
  const late = path.join(day, `rollout-2026-09-06T09-30-00-${uuid}.jsonl`);
  fs.writeFileSync(late, '');
  assert.equal(await findRollout(uuid, root), late);
});

test('findRollout: a repeat lookup is served from cache without re-walking the tree', async () => {
  // The performance claim the chat view rests on, asserted rather than assumed:
  // the view polls every 2s, and a walk of ~/.codex/sessions per poll is the
  // cost this cache exists to remove. Counting readdir calls is the only way to
  // see the difference — the return value is identical either way.
  const uuid = '44444444-4444-4444-4444-444444444444';
  const { root, files } = rolloutTree([uuid]);
  const realReaddir = fsp.readdir;
  let reads = 0;
  fsp.readdir = (...args) => { reads += 1; return realReaddir(...args); };
  try {
    assert.equal(await findRollout(uuid, root), files[uuid]);
    assert.ok(reads > 0, 'the first lookup walks the tree');
    const afterFirst = reads;
    for (let i = 0; i < 5; i += 1) assert.equal(await findRollout(uuid, root), files[uuid]);
    assert.equal(reads, afterFirst, 'five more polls must not walk the tree again');
  } finally {
    fsp.readdir = realReaddir;
  }
});

test('findRollout: a cached path that stops existing is evicted, not returned forever', async () => {
  // The Codex half of PR #96. A rollout pruned or moved under a cached path used
  // to freeze that session; the hit is re-checked with existsSync instead.
  const uuid = '55555555-5555-5555-5555-555555555555';
  const { root, files } = rolloutTree([uuid]);
  assert.equal(await findRollout(uuid, root), files[uuid]);
  fs.rmSync(files[uuid]);
  assert.equal(await findRollout(uuid, root), null, 'the dead cached path must not be handed back');

  const day = path.join(root, '2026', '09', '07');
  fs.mkdirSync(day, { recursive: true });
  const moved = path.join(day, `rollout-2026-09-07T09-00-00-${uuid}.jsonl`);
  fs.writeFileSync(moved, '');
  assert.equal(await findRollout(uuid, root), moved, 'and the re-walk finds it in its new home');
});

test('findRollout: ignores files that are not named like a rollout', async () => {
  const uuid = '66666666-6666-6666-6666-666666666666';
  const { root } = rolloutTree([]);
  const day = path.join(root, '2026', '09', '06');
  fs.writeFileSync(path.join(day, `${uuid}.jsonl`), '');
  fs.writeFileSync(path.join(day, `rollout-2026-09-06T09-00-00-${uuid}.txt`), '');
  assert.equal(await findRollout(uuid, root), null);
});

test('findRollout: a missing sessions dir is null, never a throw', async () => {
  const root = path.join(os.tmpdir(), 'cxr-does-not-exist-', String(Date.now()));
  assert.equal(await findRollout('77777777-7777-7777-7777-777777777777', root), null);
});
