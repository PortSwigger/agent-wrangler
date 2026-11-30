import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { AGY_BACKGROUND_RE, AGY_TOOL_PREFIX, TURN_STALE_MS, agy, agyClassify, agyComposer, agyFooterModel, agyInstructions, agyLaunchSecretEnv, agyModeArgs, agyModelArgs, agySessionSettings, agyTermsNotice, AGY_TERMS_NOTICE } from './agy.js';
import { collectLaunchContext } from '../launch-context.js';
import { runtimeFor } from '../runtimes/index.js';
import { adapterFor, effortError, launchTargetError, modelPillFor, providerMetadata, supportsRemoteControl } from './index.js';
import { decode, encode, msgAt, strAt, timestamp } from './agy-proto.js';
import { AGY_DIR, BOARD_ROOT, IDS_DIR, clearRecordedTurn, conversationCwd, conversationInFlight, conversationTasks, discoverAgyLiveId, readConversation, recordedLiveId, recordedTurn, syncMirror } from './agy-db.js';
import { DATA_DIR } from '../data-dir.js';
import { createAgyChatScanner, extractAgyLine } from './agy-transcript.js';
import { analyzeAgy, listResumableAgy, scanDaily, scanMonth } from './agy-usage.js';
import { ensureAgyRoot, pluginFiles } from './agy-config.js';
import { sessionStart, subagentStopFile, turnEvent, turnFile } from './agy-hook.js';
import { alwaysLoaded, messagesOf } from './agy-mcp-bridge.js';
import { SessionManager, suspendableSessions } from '../session-manager.js';
import { hasBackgroundShell } from '../tmux-scraper.js';
import { buildGraph } from '../state-reader.js';
import { resolveHeadlessTarget } from '../headless.js';
import { agyCostUsd } from '../pricing.js';
import { dispatchModels } from './listing.js';

const ID = '0c0cd5a7-f7aa-4713-9aca-ff89cba0cfb5';
const T0 = Date.UTC(2026, 10, 20, 10, 0, 0);
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'aw-agy-'));

// A conversation database shaped like agy 1.5.13's (agy-db.js has the field map).
function step(type, { at, status = 3, user, reply, call, output, error, usage, model = 7 } = {}) {
  const meta = { 1: timestamp(at), 11: model };
  if (usage) meta[9] = { 1: model, 2: usage.input, 3: usage.output, 5: usage.cacheRead, 9: usage.thinking };
  if (call) meta[4] = { 1: call.id, 2: call.name, 3: JSON.stringify(call.args) };
  const body = { 1: type, 4: status, 5: meta };
  if (user != null) body[19] = { 2: user, 3: { 1: user } };
  if (reply) body[20] = { 1: reply.text || '', 3: reply.thinking, 7: (reply.calls || []).map((c) => ({ 1: c.id, 2: c.name, 3: JSON.stringify(c.args) })) };
  if (output != null) body[140] = { 2: { 1: output } };
  if (error) body[24] = { 3: { 1: 'Agent execution terminated due to error.', 2: error } };
  return encode(body);
}

function makeDb(dir, id, steps, { workspaces = ['/work/repo'], createdAt = T0, tasks = {} } = {}) {
  const file = path.join(dir, 'conversations', `${id}.db`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('create table if not exists steps (idx integer primary key, step_type integer, status integer, step_payload blob, task_details blob)');
  db.exec('create table if not exists gen_metadata (idx integer primary key, data blob, size integer)');
  db.exec("create table if not exists trajectory_metadata_blob (id text primary key default 'main', data blob)");
  db.prepare('insert or replace into gen_metadata (idx, data, size) values (0, ?, 0)').run(encode({ 1: { 3: 7, 19: 'gemini-4-neon' } }));
  db.prepare("insert or replace into trajectory_metadata_blob (id, data) values ('main', ?)").run(encode({
    1: workspaces.map((w) => ({ 1: pathToFileURL(w).href })), 2: timestamp(createdAt), 6: id,
  }));
  db.exec('delete from steps');
  const ins = db.prepare('insert into steps (idx, step_type, status, step_payload, task_details) values (?, ?, ?, ?, ?)');
  steps.forEach((s, i) => ins.run(i, decode(s)[1][0], decode(s)[4][0], s, tasks[i] ? encode(tasks[i]) : null));
  db.close();
  return file;
}

const CONVERSATION = [
  step(14, { at: T0 + 1000, user: 'List the files' }),
  step(101, { at: T0 + 1100 }),
  step(15, { at: T0 + 2000, reply: { thinking: '**Planning**', calls: [{ id: 'c1', name: 'run_command', args: { CommandLine: 'ls' } }] }, usage: { input: 9000, output: 40, cacheRead: 0, thinking: 20 } }),
  step(132, { at: T0 + 3000, call: { id: 'c1', name: 'run_command', args: { CommandLine: 'ls' } }, output: 'a.txt\nb.txt' }),
  step(15, { at: T0 + 4000, reply: { text: 'Two files: a.txt and b.txt.' }, usage: { input: 300, output: 60, cacheRead: 9000, thinking: 10 } }),
];

test('protobuf round trip reads nested fields by number', () => {
  const buf = encode({ 1: 14, 5: { 1: timestamp(T0 + 1234) }, 19: { 2: 'hé llo' } });
  const msg = decode(buf);
  assert.equal(msg[1][0], 14);
  assert.equal(strAt(msg, 19, 2), 'hé llo');
  assert.equal(msgAt(msg, 5, 1)[1][0], Math.floor((T0 + 1234) / 1000));
  assert.equal(decode(Buffer.from([0x0a, 0x09])), null);
});

test('launch passes model and effort separately, the board root, trust and MCP grants', () => {
  const cmd = agy.buildLaunch({ sessionId: 'card-1', cwd: '/work/repo', intent: '-fix it', model: 'gemini-4-neon', effort: 'high' });
  assert.match(cmd, / agy '--mode' 'auto' '--model' 'gemini-4-neon' '--effort' 'high' '--add-dir' '[^']*agy\/root'/);
  assert.doesNotMatch(cmd, /--prompt-interactive|fix it/, 'a prompt on the command line would start a turn before the board\'s MCP server');
  assert.equal(agy.launchCarriesIntent, false);
  assert.ok(agy.terminal.warmUp);
  assert.match(cmd, /AW_AGY_MCP_URL='http:\/\/127\.0\.0\.1:\d+\/mcp'/);
  assert.match(cmd, /AW_AGY_CONTEXT='Your working directory is \/work\/repo/);
  assert.match(cmd, /AW_AGY_CWD='\/work\/repo'/);
  assert.doesNotMatch(cmd, /GEMINI_API_KEY/);
  const settings = JSON.parse(/'--settings' '(\{[^']*\})'/.exec(cmd)[1]);
  assert.ok(settings.trustedWorkspaces.includes('/work/repo'));
  assert.ok(settings.permissions.allow.includes('mcp(agent-wrangler/rename_session)'));
  const resume = agy.buildResume({ sessionId: 'card-1', cwd: '/work/repo', resumeId: ID, model: 'gemini-4-carbon', effort: 'xhigh' });
  assert.match(resume, /'--model' 'gemini-4-carbon' '--add-dir'/);
  assert.match(resume, new RegExp(`'--conversation' '${ID}'$`));
  assert.doesNotMatch(resume, /--effort/, 'carbon has no xhigh, so the effort is dropped rather than refused by agy');
});

test('session settings keep the user\'s own trust and permission entries', () => {
  const s = agySessionSettings({ cwd: '/b', user: { trustedWorkspaces: ['/a'], permissions: { allow: ['command(git status)'], deny: ['command(rm)'] } } });
  assert.deepEqual(s.trustedWorkspaces, ['/a', '/b']);
  assert.deepEqual(s.permissions.deny, ['command(rm)']);
  assert.equal(s.permissions.allow[0], 'command(git status)');
});

test("Google's terms notice shows unless agy is on a Gemini API key", () => {
  assert.equal(agyTermsNotice({ modelProvider: 'gemini' }), null);
  for (const user of [{}, { modelProvider: 'vertex' }, { modelProvider: 'Gemini' }, { modelProvider: 7 }]) {
    assert.equal(agyTermsNotice(user), AGY_TERMS_NOTICE, JSON.stringify(user));
  }
  assert.match(AGY_TERMS_NOTICE.text, /personal Google account, Google AI Pro or Ultra/);
  assert.match(AGY_TERMS_NOTICE.text, /Gemini API key, Vertex AI or Gemini Enterprise/);
  assert.deepEqual(AGY_TERMS_NOTICE.links.map((l) => l.url), ['https://antigravity.google/terms', 'https://antigravity.google/docs/faq']);
});

test("the dispatch notice follows agy's settings file, and a missing or broken one counts as a sign-in", () => {
  const file = path.join(AGY_DIR, 'settings.json');
  const saved = fs.existsSync(file) ? fs.readFileSync(file) : null;
  fs.mkdirSync(AGY_DIR, { recursive: true });
  try {
    fs.rmSync(file, { force: true });
    assert.equal(agy.dispatchNotice(), AGY_TERMS_NOTICE);
    fs.writeFileSync(file, '{not json');
    assert.equal(agy.dispatchNotice(), AGY_TERMS_NOTICE);
    fs.writeFileSync(file, JSON.stringify({ model: 'Gemini 4 Neon (High)' }));
    assert.equal(agy.dispatchNotice(), AGY_TERMS_NOTICE);
    fs.writeFileSync(file, JSON.stringify({ modelProvider: 'gemini' }));
    assert.equal(agy.dispatchNotice(), null);
  } finally {
    if (saved) fs.writeFileSync(file, saved);
    else fs.rmSync(file, { force: true });
  }
});

test('permission modes and models map to agy flags', () => {
  assert.deepEqual(agyModeArgs('acceptEdits'), ['--mode', 'accept-edits']);
  assert.deepEqual(agyModeArgs('manual'), []);
  assert.deepEqual(agyModeArgs('bypassPermissions'), ['--dangerously-skip-permissions']);
  assert.throws(() => agyModeArgs('dontAsk'), /not supported for agy/);
  assert.deepEqual(agyModelArgs('default', 'high'), []);
  assert.deepEqual(agyModelArgs('gemini-3.1-pro', 'medium'), ['--model', 'gemini-3.1-pro']);
});

test('registry: agy is a provider with no fork, remote control or Claude models', () => {
  assert.equal(adapterFor('agy'), agy);
  const meta = providerMetadata(agy);
  assert.equal(meta.fork, false);
  assert.equal(providerMetadata(adapterFor('codex')).fork, true);
  assert.equal(meta.headless, true);
  assert.equal(supportsRemoteControl('agy'), false);
  assert.equal(agy.presetsSessionId, false);
  assert.equal(launchTargetError('agy', 'gemini-4-neon', 'xhigh'), null);
  assert.match(effortError('agy', 'xhigh', 'gemini-4-argon'), /Unknown effort/);
  assert.match(launchTargetError('agy', 'opus'), /"opus" is a claude model/);
  assert.deepEqual(modelPillFor('agy', 'gemini-4-neon', 'gemini-4-neon'), { label: 'neon 4', title: 'gemini-4-neon' });
  assert.ok(agy.matchProcess('/Users/me/.local/bin/agy --mode auto') && !agy.matchProcess('agyx'));
});

test('the board plugin carries a stdio MCP bridge and the SessionStart, PreInvocation, PostInvocation and Stop hooks', () => {
  const files = pluginFiles();
  const server = files['mcp_config.json'].mcpServers['agent-wrangler'];
  assert.equal(server.command, process.execPath);
  assert.match(server.args[0], /agy-mcp-bridge\.js$/);
  const hooks = files['hooks.json']['agent-wrangler'];
  assert.deepEqual(Object.keys(hooks), ['SessionStart', 'PreInvocation', 'PostInvocation', 'Stop'], 'no per-tool hooks: agy runs each one synchronously in its loop');
  for (const event of Object.keys(hooks)) assert.match(hooks[event][0].command, new RegExp(`agy-hook\\.js' '${event}'$`));
  const root = ensureAgyRoot({ root: tmp() });
  assert.ok(fs.existsSync(path.join(root, '.agents', 'plugins', 'agent-wrangler', 'plugin.json')));
});

test('SessionStart records the conversation and hands over instructions once', () => {
  const dir = tmp();
  const env = { AW_SESSION_ID: 'card-9', AW_AGY_IDS_DIR: dir, AW_AGY_CONTEXT: 'be good', AW_AGY_CWD: '/work/repo' };
  assert.deepEqual(sessionStart({ conversationId: ID }, env, 5), { injectSteps: [{ systemMessage: { systemMessage: 'be good' } }] });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'card-9.json'), 'utf8')), { conversationId: ID, at: 5, cwd: '/work/repo' });
  assert.equal(conversationCwd(ID, { idsDir: dir, agyDir: tmp() }), '/work/repo');
  assert.equal(sessionStart({ conversationId: ID }, env, 6), null, 'a resume of the same conversation is not told twice');
  assert.equal(sessionStart({ conversationId: ID }, {}), null);
});

const SUB = '22222222-3333-4444-8555-666666666666';
const turnOf = (dir, card) => JSON.parse(fs.readFileSync(turnFile(dir, card), 'utf8'));

test('PreInvocation, PostInvocation and Stop record the card\'s turn, and a subagent\'s are ignored', () => {
  const dir = tmp();
  const env = { AW_SESSION_ID: 'card-9', AW_AGY_IDS_DIR: dir };
  turnEvent('PreInvocation', { conversationId: ID }, env, 10);
  assert.equal(fs.existsSync(turnFile(dir, 'card-9')), false, 'nothing is recorded before SessionStart names the card\'s conversation');
  sessionStart({ conversationId: ID, lastUserInput: 'fix it' }, env, 11);
  turnEvent('PreInvocation', { conversationId: ID }, env, 12);
  assert.deepEqual(turnOf(dir, 'card-9'), { conversationId: ID, state: 'working', at: 12 });
  // PostInvocation runs once a model call and its tools are done.
  turnEvent('PostInvocation', { conversationId: ID }, env, 12.5);
  assert.deepEqual(turnOf(dir, 'card-9'), { conversationId: ID, state: 'working', at: 12.5 });
  // A subagent starts mid-turn: its SessionStart has no user input, and its own
  // turn ends while the parent's still runs (agy 1.5.15).
  sessionStart({ conversationId: SUB, lastUserInput: '' }, env, 13);
  turnEvent('PreInvocation', { conversationId: SUB }, env, 14);
  turnEvent('PostInvocation', { conversationId: SUB }, env, 14.5);
  turnEvent('Stop', { conversationId: SUB, terminationReason: 'NO_TOOL_CALL' }, env, 15);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'card-9.json'), 'utf8')).conversationId, ID, 'the card stays on its own conversation');
  assert.deepEqual(turnOf(dir, 'card-9'), { conversationId: ID, state: 'working', at: 12.5 });
  turnEvent('Stop', { conversationId: ID, terminationReason: 'NO_TOOL_CALL' }, env, 16);
  assert.deepEqual(turnOf(dir, 'card-9'), { conversationId: ID, state: 'idle', at: 16, reason: 'NO_TOOL_CALL' });
  turnEvent('Stop', { conversationId: ID }, {}, 17);
  assert.equal(turnOf(dir, 'card-9').at, 16, 'outside a board launch nothing is written');
});

// agy 1.5.19's Stop says `fullyIdle: false` while the conversation still has a
// background task or subagent it will wake up for, and true once nothing but
// daemons is left.
test('Stop records whether the conversation still waits on background work', () => {
  const dir = tmp();
  const env = { AW_SESSION_ID: 'card-9', AW_AGY_IDS_DIR: dir };
  sessionStart({ conversationId: ID, lastUserInput: 'fix it' }, env, 1);
  turnEvent('Stop', { conversationId: ID, terminationReason: 'NO_TOOL_CALL', fullyIdle: false }, env, 2);
  assert.deepEqual(turnOf(dir, 'card-9'), { conversationId: ID, state: 'idle', at: 2, reason: 'NO_TOOL_CALL', fullyIdle: false });
  assert.equal(recordedTurn('card-9', dir).fullyIdle, false);
  // Its subagent's Stop speaks for the subagent's own work only (agy 1.5.19: a
  // subagent said true while its parent's backgrounded command still ran), so it
  // is not the card's turn; one with nothing left of its own is kept apart.
  turnEvent('Stop', { conversationId: SUB, terminationReason: 'NO_TOOL_CALL', fullyIdle: false }, env, 2.5);
  assert.equal(fs.existsSync(subagentStopFile(dir, 'card-9')), false, 'a subagent still waiting on its own task');
  turnEvent('Stop', { conversationId: SUB, terminationReason: 'NO_TOOL_CALL', fullyIdle: true }, env, 3);
  assert.equal(turnOf(dir, 'card-9').fullyIdle, false);
  assert.equal(recordedTurn('card-9', dir).subagentStoppedAt, 3, 'a subagent stopped since the card\'s Stop');
  turnEvent('PreInvocation', { conversationId: ID }, env, 4);
  assert.deepEqual(turnOf(dir, 'card-9'), { conversationId: ID, state: 'working', at: 4 }, 'woken by the work it waited on');
  assert.equal('subagentStoppedAt' in recordedTurn('card-9', dir), false, 'a running turn has none');
  turnEvent('Stop', { conversationId: ID, terminationReason: 'NO_TOOL_CALL', fullyIdle: true }, env, 5);
  assert.equal(recordedTurn('card-9', dir).fullyIdle, true);
  assert.equal('subagentStoppedAt' in recordedTurn('card-9', dir), false, 'one that stopped before this Stop is not given');
  turnEvent('Stop', { conversationId: ID, fullyIdle: 'no' }, env, 6);
  assert.equal('fullyIdle' in recordedTurn('card-9', dir), false, 'only a boolean is recorded');
});

test('a new conversation begun while idle, or with a prompt, becomes the card\'s', () => {
  const dir = tmp();
  const env = { AW_SESSION_ID: 'card-9', AW_AGY_IDS_DIR: dir };
  sessionStart({ conversationId: ID, lastUserInput: 'fix it' }, env, 1);
  turnEvent('Stop', { conversationId: ID }, env, 2);
  sessionStart({ conversationId: SUB, lastUserInput: '' }, env, 3);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'card-9.json'), 'utf8')).conversationId, SUB, 'not mid-turn: /clear, then a prompt agy sent no text for');
  turnEvent('PreInvocation', { conversationId: SUB }, env, 4);
  sessionStart({ conversationId: ID, lastUserInput: 'and now this' }, env, 5);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'card-9.json'), 'utf8')).conversationId, ID, 'a start that carries the user\'s prompt is never a subagent');
});

test('the board reads the turn of the conversation the card is on', () => {
  const idsDir = tmp();
  const env = { AW_SESSION_ID: 'card-9', AW_AGY_IDS_DIR: idsDir };
  assert.equal(recordedTurn('card-9', idsDir), null);
  sessionStart({ conversationId: ID, lastUserInput: 'fix it' }, env, 1);
  assert.equal(recordedTurn('card-9', idsDir), null, 'no turn recorded yet');
  turnEvent('PreInvocation', { conversationId: ID }, env, 2);
  assert.deepEqual(recordedTurn('card-9', idsDir), { conversationId: ID, state: 'working', at: 2 });
  turnEvent('Stop', { conversationId: ID, terminationReason: 'NO_TOOL_CALL' }, env, 3);
  assert.deepEqual(recordedTurn('card-9', idsDir), { conversationId: ID, state: 'idle', at: 3, reason: 'NO_TOOL_CALL' });
  fs.writeFileSync(path.join(idsDir, 'card-9.json'), JSON.stringify({ conversationId: SUB, at: 4 }));
  assert.equal(recordedTurn('card-9', idsDir), null, 'a turn of the card\'s previous conversation is not its turn now');
  fs.writeFileSync(path.join(idsDir, 'card-9.json'), JSON.stringify({ conversationId: ID, at: 5 }));
  clearRecordedTurn('card-9', idsDir);
  assert.equal(recordedTurn('card-9', idsDir), null);
  clearRecordedTurn('card-9', idsDir);
});

test('a launch or resume clears the card\'s recorded turn', () => {
  const card = `card-${process.pid}`;
  const env = { AW_SESSION_ID: card, AW_AGY_IDS_DIR: path.join(DATA_DIR, 'agy', 'ids') };
  sessionStart({ conversationId: ID, lastUserInput: 'fix it' }, env, 1);
  turnEvent('PreInvocation', { conversationId: ID }, env, 2);
  assert.equal(recordedTurn(card)?.state, 'working');
  turnEvent('Stop', { conversationId: SUB, fullyIdle: true }, env, 3);
  assert.ok(fs.existsSync(subagentStopFile(env.AW_AGY_IDS_DIR, card)));
  agy.buildResume({ sessionId: card, cwd: '/work/repo', resumeId: ID });
  assert.equal(recordedTurn(card), null, 'a pane killed mid-turn leaves no turn running');
  assert.equal(fs.existsSync(subagentStopFile(env.AW_AGY_IDS_DIR, card)), false, 'nor a subagent\'s stop');
});

test('the instructions name the board tools by agy\'s function names', () => {
  assert.equal(AGY_TOOL_PREFIX, 'mcp_agent-wrangler_agent-wrangler_');
  const text = agyInstructions({ sessionId: 'card-1', cwd: '/work/repo' });
  assert.match(text, /board tools are your functions named mcp_agent-wrangler_agent-wrangler_<tool>/);
  assert.match(text, /Call mcp_agent-wrangler_agent-wrangler_rename_session with \{"target":"card-1"/);
});

test('agy is not offered the show-image skill: its Chat draws no tool images', () => {
  const text = agyInstructions({ sessionId: 'card-1', cwd: '/work/repo' });
  assert.match(text, /read_mail/, 'the other nudges are still there');
  assert.doesNotMatch(text, /show_image|skills\/show-image\//);
  assert.doesNotMatch(agyInstructions({ sessionId: 'card-1', cwd: '/work/repo', disabledSkills: null }), /skills\/show-image\//);
});

test('the MCP bridge marks every board tool always-loaded, leaving other replies alone', () => {
  const reply = { jsonrpc: '2.0', id: 3, result: { tools: [{ name: 'rename_session', inputSchema: {} }, { name: 'job_report', _meta: { x: 1 } }], nextCursor: 'n' } };
  const out = alwaysLoaded(reply);
  assert.deepEqual(out.result.tools.map((t) => t._meta), [{ 'antigravity/alwaysLoad': true }, { x: 1, 'antigravity/alwaysLoad': true }]);
  assert.equal(out.result.nextCursor, 'n');
  assert.equal(reply.result.tools[0]._meta, undefined, 'the reply it was given is not changed');
  const error = { jsonrpc: '2.0', id: 3, error: { code: -1, message: 'no' } };
  assert.equal(alwaysLoaded(error), error);
});

function agyManager() {
  const sm = new SessionManager();
  sm._save = () => {};
  sm.refreshAlive = async () => {};
  sm._resolveLiveId = async () => null;
  const launched = [];
  const prepared = [];
  sm._newSession = async (tmux, dir, inner) => { launched.push(inner); };
  sm._prepareFirstTurn = (args) => { prepared.push(args); };
  return { sm, launched, prepared };
}

test('a dispatch launches agy bare and has the board type the intent after the MCP warm-up', async () => {
  const { sm, launched, prepared } = agyManager();
  const { sessionId, tmux } = await sm.dispatch({ cwd: os.tmpdir(), intent: 'fix the login page', agent: 'agy', model: 'gemini-4-neon' });
  assert.doesNotMatch(launched[0], /--prompt-interactive|fix the login page/);
  assert.deepEqual(prepared, [{ agent: 'agy', tmux, socket: sm.socket, text: 'fix the login page' }]);
  assert.equal(sm.entryFor(sessionId).intent, 'fix the login page', 'the card keeps its intent');
});

test('a resumed agy pane is warmed up before anything is typed into it', async () => {
  const { sm, prepared } = agyManager();
  sm.map.set('card-r', { tmux: 'ag_old', cwd: os.tmpdir(), agent: 'agy', liveSessionId: ID, intent: 'x' });
  sm.killForSession = async () => {};
  const { tmux } = await sm.resume('card-r', os.tmpdir());
  assert.deepEqual(prepared, [{ agent: 'agy', tmux, socket: sm.socket, text: '' }]);
});

test('the MCP bridge reads JSON and SSE replies', () => {
  assert.deepEqual(messagesOf('application/json', '{"id":1}'), [{ id: 1 }]);
  assert.deepEqual(messagesOf('text/event-stream', 'event: message\ndata: {"id":2}\n\n: ping\n\n'), [{ id: 2 }]);
  assert.deepEqual(messagesOf('application/json', ''), []);
});

test('the database reads as settled steps, and the mirror only grows', () => {
  const agyDir = tmp();
  const mirrorDir = tmp();
  const file = makeDb(agyDir, ID, [...CONVERSATION, step(15, { at: T0 + 5000, status: 2, reply: { text: 'still writing' } })]);
  const convo = readConversation(file);
  assert.deepEqual(convo.records.map((r) => r.kind), ['user', 'assistant', 'tool', 'assistant'], 'system message skipped, the step in progress held back');
  assert.equal(convo.records[1].model, 'gemini-4-neon');
  assert.deepEqual(convo.meta.workspaces, ['/work/repo']);
  const out = syncMirror(ID, { agyDir, mirrorDir });
  const first = fs.readFileSync(out, 'utf8');
  assert.equal(first.trim().split('\n').length, 5);
  assert.equal(syncMirror(ID, { agyDir, mirrorDir }), out);
  makeDb(agyDir, ID, [...CONVERSATION, step(15, { at: T0 + 5000, reply: { text: 'done' } })]);
  syncMirror(ID, { agyDir, mirrorDir });
  const second = fs.readFileSync(out, 'utf8');
  assert.ok(second.startsWith(first), 'earlier byte offsets stay valid');
  assert.match(second.slice(first.length), /"text":"done"/);
  makeDb(agyDir, ID, CONVERSATION.slice(0, 1));
  syncMirror(ID, { agyDir, mirrorDir });
  assert.match(fs.readFileSync(out, 'utf8').trim().split('\n').at(-1), /"rewindTo":1/);
});

// agy 1.5.19's step statuses (CortexStepStatus): 8 generating, 2 running, 9
// waiting on a permission prompt, 3 done, 6 canceled (an Esc), 7 error (a
// declined call). Real conversations showed each of these as the last step.
test('the last step says whether a conversation\'s turn is still in flight', () => {
  const agyDir = tmp();
  const last = (s) => { makeDb(agyDir, ID, [CONVERSATION[0], s]); return conversationInFlight(ID, { agyDir })?.inFlight; };
  const call = { id: 'c1', name: 'run_command', args: { CommandLine: 'sleep 60' } };
  assert.equal(last(step(15, { at: T0, status: 8, reply: { text: '' } })), true, 'a model call under way');
  assert.equal(last(step(132, { at: T0, status: 2, call })), true, 'a command running');
  assert.equal(last(step(132, { at: T0, status: 9, call })), true, 'a permission prompt');
  assert.equal(last(step(132, { at: T0, status: 6, call })), false, 'an Esc while a command ran');
  assert.equal(last(step(15, { at: T0, status: 6, reply: { text: 'half a st' } })), false, 'an Esc mid-reply');
  assert.equal(last(step(132, { at: T0, status: 7, call })), false, 'a declined call');
  assert.equal(last(step(15, { at: T0, reply: { text: 'Done.' } })), false, 'a finished reply that calls no tool');
  assert.equal(last(step(17, { at: T0, error: 'quota' })), false, 'an error step');
  assert.equal(last(step(15, { at: T0, reply: { calls: [call] } })), null, 'a reply whose tool runs next');
  assert.equal(last(step(132, { at: T0, call, output: 'ok' })), null, 'a tool\'s result');
  assert.equal(last(step(14, { at: T0, user: 'go' })), null, 'a prompt');
  assert.equal(last(step(101, { at: T0 })), null, 'a system message');
  const file = makeDb(agyDir, ID, CONVERSATION);
  assert.equal(conversationInFlight(ID, { agyDir }).at, fs.statSync(file).mtimeMs, 'when the database last changed');
  assert.equal(conversationInFlight(SUB, { agyDir }), null, 'no database');
  assert.equal(conversationInFlight('not-an-id', { agyDir }), null);
});

// agy 1.5.19 keeps each background task on the step that started it
// (`task_details`, field 6 set for a daemon), running until the task ends.
test('a conversation\'s running background tasks are counted apart from its daemons', () => {
  const agyDir = tmp();
  const run = (cmd, status, daemon) => ({ status, step: step(132, { at: T0, status, call: { id: cmd, name: 'run_command', args: { CommandLine: cmd } } }), task: { 1: `${ID}/task-${cmd}`, 4: cmd, ...(daemon ? { 6: 1 } : {}), 7: cmd } });
  const ran = [run('python3 -m http.server 8000', 2, true), run('sleep 35', 2, false), run('sleep 1', 3, false), run('npm run dev', 6, true)];
  makeDb(agyDir, ID, [CONVERSATION[0], ...ran.map((r) => r.step)], { tasks: Object.fromEntries(ran.map((r, i) => [i + 1, r.task])) });
  assert.deepEqual(conversationTasks(ID, { agyDir }), { tasks: 1, daemons: 1 }, 'finished and cancelled tasks are not counted');
  makeDb(agyDir, ID, CONVERSATION);
  assert.deepEqual(conversationTasks(ID, { agyDir }), { tasks: 0, daemons: 0 });
  assert.equal(conversationTasks(SUB, { agyDir }), null, 'no database');
  const old = path.join(agyDir, 'conversations', `${SUB}.db`);
  const db = new DatabaseSync(old);
  db.exec('create table steps (idx integer primary key, step_type integer, status integer, step_payload blob)');
  db.close();
  assert.equal(conversationTasks(SUB, { agyDir }), null, 'a database with no task_details column');
});

test('chat view, search and usage read the mirror', async () => {
  const agyDir = tmp();
  const mirrorDir = tmp();
  makeDb(agyDir, ID, CONVERSATION);
  const lines = fs.readFileSync(syncMirror(ID, { agyDir, mirrorDir }), 'utf8').split('\n');
  const scanner = createAgyChatScanner();
  const events = scanner.selectLive(lines.map((l) => scanner.pushTagged(l)));
  assert.deepEqual(events.map((e) => e.kind), ['user', 'thinking', 'tool', 'assistant']);
  assert.equal(events[2].target, 'ls');
  assert.equal(events[2].output, 'a.txt\nb.txt');
  assert.equal(events[3].model, 'gemini-4-neon');
  scanner.pushTagged(JSON.stringify({ rewindTo: 2 }));
  assert.equal(scanner.takeRewound(), true);
  assert.equal(extractAgyLine(lines[1]).record.text, 'List the files');
  assert.deepEqual(extractAgyLine(lines[0]).meta, { id: ID, cwd: '/work/repo' });
  const a = await analyzeAgy(ID, { agyDir, mirrorDir });
  assert.deepEqual(a.tokens, { input: 9300, output: 100, cacheWrite: 0, cacheRead: 9000 });
  assert.equal(a.model, 'gemini-4-neon');
  assert.equal(a.summary, 'List the files');
  assert.ok(a.usd > 0);
  assert.equal(a.usd, agyCostUsd(a.totals));
  const { candidates } = await listResumableAgy(new Set(), { agyDir, mirrorDir, now: Date.now() });
  assert.deepEqual(candidates.map((c) => [c.sessionId, c.cwd, c.agent]), [[ID, '/work/repo', 'agy']]);
});

test('without a board record the launch folder comes from agy\'s history, not the sorted workspaces', () => {
  const agyDir = tmp();
  const memory = path.join(DATA_DIR, 'memory', 'scratch', 'card');
  makeDb(agyDir, ID, CONVERSATION, { workspaces: [BOARD_ROOT, memory, '/work/repo'] });
  assert.equal(conversationCwd(ID, { agyDir, idsDir: tmp() }), '/work/repo');
  fs.writeFileSync(path.join(agyDir, 'history.jsonl'), `${JSON.stringify({ display: 'hi', workspace: '/work/other', conversationId: ID })}\n`);
  assert.equal(conversationCwd(ID, { agyDir, idsDir: tmp() }), '/work/other');
});

test('discovery takes the hook record, else the newest conversation begun in the folder', () => {
  const agyDir = tmp();
  const idsDir = tmp();
  const cwd = tmp();
  const other = '11111111-2222-4333-8444-555555555555';
  makeDb(agyDir, ID, CONVERSATION, { workspaces: ['/x/agy/root', cwd], createdAt: Date.now() });
  makeDb(agyDir, other, CONVERSATION, { workspaces: ['/elsewhere'], createdAt: Date.now() });
  assert.equal(discoverAgyLiveId({ sessionId: 'card', cwd, agyDir, idsDir, launchedAt: Date.now() - 5000 }), ID);
  assert.equal(discoverAgyLiveId({ sessionId: 'card', cwd, agyDir, idsDir, excludeIds: new Set([ID]) }), null);
  assert.equal(discoverAgyLiveId({ sessionId: 'card', cwd, agyDir, idsDir, mintedAfter: Date.now() + 60_000 }), null);
  fs.writeFileSync(path.join(idsDir, 'card.json'), JSON.stringify({ conversationId: other, at: Date.now() }));
  assert.equal(discoverAgyLiveId({ sessionId: 'card', cwd, agyDir, idsDir }), other);
});

// `/clear` in agy starts a fresh conversation in the same pane. The board's
// SessionStart hook moves the card's record to it, and the graph tick is what
// repoints the card (agy.readLive → noteLiveSessionId). These use the real
// AGY_DIR and IDS_DIR, which test-setup.js points at throwaway folders.
const OLD = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa';
function clearedAgyCard(card, newId) {
  const sm = new SessionManager();
  sm._save = () => {};
  sm.map.clear();
  sm.map.set(card, { agent: 'agy', tmux: `ag_${card}`, cwd: '/work/repo', intent: 'fix the login page', liveSessionId: OLD, createdAt: T0 });
  sm.alive = new Set([`ag_${card}`]);
  makeDb(AGY_DIR, OLD, CONVERSATION);
  sessionStart({ conversationId: newId }, { AW_SESSION_ID: card, AW_AGY_IDS_DIR: IDS_DIR, AW_AGY_CWD: '/work/repo' });
  const pane = { tmuxName: `ag_${card}`, socket: '', claudePid: null, agent: 'agy', cwd: '/work/repo', command: 'agy', paneTitle: '' };
  const tick = () => buildGraph(sm, async () => ({}), { runtimeResolver: () => ({}), discover: async () => [pane], capture: async () => '' });
  return { sm, tick, entry: () => sm.map.get(card) };
}

test('an agy card\'s liveSessionId follows the recorded post-/clear conversation, with the old id in priorLiveSessionIds', async () => {
  const NEW = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb';
  const { tick, entry } = clearedAgyCard('card-clear', NEW);
  makeDb(AGY_DIR, NEW, CONVERSATION);
  const graph = await tick();
  assert.equal(entry().liveSessionId, NEW, 'the card follows the conversation agy is on');
  assert.deepEqual(entry().priorLiveSessionIds, [OLD], 'the pre-/clear conversation is kept for its spend');
  assert.equal(graph.sessions.find((s) => s.sessionId === 'card-clear').liveSessionId, NEW);
  await tick();
  assert.deepEqual(entry().priorLiveSessionIds, [OLD], 'unchanged on the next tick');
});

test('the swap waits until the new conversation\'s database exists', async () => {
  const NEW = 'cccccccc-3333-4333-8333-cccccccccccc';
  const { tick, entry } = clearedAgyCard('card-wait', NEW);
  assert.equal(recordedLiveId('card-wait'), null, 'recorded, but agy has no database for it yet');
  assert.equal(agy.readLive({ sessionId: 'card-wait' }), null);
  await tick();
  assert.equal(entry().liveSessionId, OLD, 'still on the resumable conversation');
  assert.equal(entry().priorLiveSessionIds, undefined);
  makeDb(AGY_DIR, NEW, CONVERSATION);
  assert.equal(agy.readLive({ sessionId: 'card-wait' }).liveSid, NEW);
  await tick();
  assert.equal(entry().liveSessionId, NEW);
  assert.deepEqual(entry().priorLiveSessionIds, [OLD]);
});

test('agy readLive reads nothing without a card id or a record', () => {
  assert.equal(agy.readLive(), null);
  assert.equal(agy.readLive({ sessionId: 'card-never-launched' }), null);
});

// Each conversation's replies land on its own day: the pre-/clear one on T0's,
// the post-/clear one on the next.
const turn = (at, text) => [
  step(14, { at, user: text }),
  step(15, { at: at + 1000, reply: { text: 'Done.' }, usage: { input: 1000, output: 50, cacheRead: 0, thinking: 0 } }),
];

test('agy daily and monthly usage give a row for both the pre- and post-/clear conversations, owner only on the current one', async () => {
  const before = 'dddddddd-4444-4444-8444-dddddddddddd';
  const after = 'eeeeeeee-5555-4555-8555-eeeeeeeeeeee';
  makeDb(AGY_DIR, before, turn(T0, 'first task'));
  makeDb(AGY_DIR, after, turn(T0 + 86_400_000, 'second task'));
  const entry = { agent: 'agy', liveSessionId: after, priorLiveSessionIds: [before, after] };
  const raw = [];
  const failed = await scanDaily({
    cardId: 'card-usage', entry, task: { key: 'adhoc' }, raw,
    blankTokens: () => ({ input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }),
    dayKeyOf: (ts) => new Date(ts).toISOString().slice(0, 10),
  });
  assert.equal(failed, 0);
  assert.deepEqual(raw.map((r) => [path.basename(r.file, '.jsonl'), r.owner, Object.keys(r.days)]), [
    [after, true, ['2026-11-21']],
    [before, false, ['2026-11-20']],
  ], 'one row per conversation, current first, a repeated id counted once');
  assert.ok(raw.every((r) => Object.values(r.days)[0].usd > 0));

  const sessions = [];
  const unresolved = await scanMonth({
    cardId: 'card-usage', entry, agent: 'agy', label: 'x', sessions, taskNameFor: () => null,
    monthStart: Date.UTC(2026, 10, 1), monthEnd: Date.UTC(2026, 11, 1),
  });
  assert.equal(unresolved, 0);
  assert.deepEqual(sessions.map((s) => [path.basename(s.file, '.jsonl'), s.owner, s.tokens.input]), [
    [after, true, 1000],
    [before, false, 1000],
  ]);
  assert.equal(await scanMonth({ cardId: 'card-none', entry: { agent: 'agy' }, sessions: [], taskNameFor: () => null, monthStart: 0, monthEnd: 1 }), 1, 'a card with no conversation on disk is unresolved');
});

// Panes captured from agy 1.5.13 (paths shortened).
const RULE = '─'.repeat(80);
const IDLE = `  Antigravity CLI 1.5.13\n  Gemini API key\n${RULE}\n> hello\n  Ready! How can I help?\n${RULE}\n>\n${RULE}\n? for shortcuts                                Gemini 4 Neon · high\n`;
const MENU = `${RULE}\n> /fo\n${RULE}\n> /fork          Create a branch\n  /effort        Set the reasoning effort\n  ↑/↓ Navigate · enter Select · tab Complete\nesc to cancel                                   Gemini 4 Neon · medium\n`;
const TRUST = 'Accessing workspace:\n/work/repo\nDo you trust the contents of this project?\nAntigravity CLI requires permission to read, edit, and execute files here.\n> Yes, I trust this folder\n  No, exit\n';
const BUSY = `${RULE}\n> fix it\n⠋ Thinking\n${RULE}\n>\n${RULE}\nesc to interrupt                                Gemini 4 Neon · high\n`;

test('pane status, composer and footer model', () => {
  assert.deepEqual(agyClassify(IDLE), { status: 'idle' });
  assert.equal(agyComposer(IDLE), '');
  assert.equal(agyFooterModel(IDLE), 'Gemini 4 Neon · high');
  assert.equal(agyClassify(MENU).status, 'idle', 'the slash menu\'s `esc to cancel` is not a turn');
  assert.equal(agyComposer(MENU), '/fo');
  assert.deepEqual(agyClassify(TRUST), { status: 'needs-you', waitingFor: 'Do you trust the contents of this project' });
  assert.deepEqual(agyClassify(BUSY), { status: 'working' });
  assert.equal(agy.terminal.composerIsEmpty(IDLE), true);
  assert.equal(agy.terminal.composerIsEmpty(`${RULE}\n> draft\n${RULE}\n? for shortcuts\n`), false);
});

// Panes captured from agy 1.5.15 (paths shortened).
const pane = (name) => fs.readFileSync(new URL(`../fixtures/agy-pane/${name}.txt`, import.meta.url), 'utf8');

test('a background task or subagent area under the prompt box leaves the status readable', () => {
  assert.deepEqual(agyClassify(pane('task-idle')), { status: 'idle' });
  assert.equal(agyComposer(pane('task-idle')), '');
  assert.equal(agy.terminal.composerIsEmpty(pane('task-idle')), true);
  assert.equal(agyFooterModel(pane('task-idle')), 'Gemini 4 Neon · medium');
  assert.equal(agyFooterModel(pane('subagent-idle')), 'Gemini 4 Neon · medium');
  assert.deepEqual(agyClassify(pane('task-working')), { status: 'working' });
  assert.equal(agy.terminal.composerIsEmpty(pane('task-working')), false);
  assert.equal(agy.terminal.composerIsEmpty(pane('task-working'), { allowWhileWorking: true }), true);
  assert.deepEqual(agyClassify(pane('task-draft')), { status: 'idle' });
  assert.equal(agyComposer(pane('task-draft')), 'a draft');
  assert.deepEqual(agyClassify(pane('subagent-idle')), { status: 'idle' });
  assert.equal(agy.terminal.composerIsEmpty(pane('subagent-idle')), true);
  assert.deepEqual(agyClassify(pane('subagent-blocked')), { status: 'needs-you', waitingFor: 'needs approval for Bash' });
  const multiline = `${RULE}\n> line one\n  line two\n${RULE}\n  ● [08:36:17] sleep 90 running\n${RULE}\n? for shortcuts\n`;
  assert.equal(agyComposer(multiline), 'line one\nline two');
  const dialog = `${RULE}\n> run it\n${RULE}\nRequesting permission for:\n   sleep 90\n${RULE}\nesc to cancel\n`;
  assert.equal(agyComposer(dialog), null, 'a dialog under the rule is not a task area');
});

// Panes captured from agy 1.5.15 and 1.5.19 with `/statusline echo "my-status | …"`,
// which replaces agy's footer, `esc to cancel` and the model with its output.
test('a custom status line: the spinner row and the hooks\' turn say busy, dialogs still read off the pane', () => {
  const now = 1_000_000;
  const working = { turn: { state: 'working', at: now - 1000 }, now };
  const stale = { turn: { state: 'working', at: now - TURN_STALE_MS }, now };
  const idle = { turn: { state: 'idle', at: now - 500, reason: 'NO_TOOL_CALL' }, now };
  // Between turns, and in a frame without the spinner, the pane shows only the
  // prompt box and the status line's own output.
  assert.deepEqual(agyClassify(pane('statusline-idle')), { status: 'idle' }, 'nothing recorded: the pane alone');
  assert.deepEqual(agyClassify(pane('statusline-idle'), idle), { status: 'idle', rawStatus: 'idle' });
  assert.deepEqual(agyClassify(pane('statusline-idle'), working), { status: 'working', rawStatus: 'working' }, 'a model call the hooks just recorded');
  // The spinner row above the prompt box says a turn runs, recorded or not.
  for (const name of ['statusline-working', 'statusline-reply']) {
    assert.deepEqual(agyClassify(pane(name)), { status: 'working' }, name);
    assert.equal(agyClassify(pane(name), stale).status, 'working', name);
    assert.equal(agyClassify(pane(name), idle).status, 'working', name);
    assert.equal(agy.terminal.composerIsEmpty(pane(name)), false, name);
  }
  assert.deepEqual(agyClassify(pane('statusline-permission')), { status: 'needs-you', waitingFor: 'Requesting permission' });
  for (const name of ['statusline-idle', 'statusline-working', 'statusline-permission']) assert.equal(agyFooterModel(pane(name)), null, name);
  assert.equal(agy.terminal.composerIsEmpty(pane('statusline-idle')), true);
  assert.deepEqual(agy.terminal.classify(pane('statusline-idle'), { tailLines: 60, strictWorking: true }), { status: 'idle' }, 'a pane-only caller');
});

test('the recorded turn rides along as rawStatus only when it agrees with the answer', () => {
  const now = 1_000_000;
  const working = { turn: { state: 'working', at: now - 1000 }, now };
  const stale = { turn: { state: 'working', at: now - TURN_STALE_MS }, now };
  const stop = { turn: { state: 'idle', at: now - 500, reason: 'NO_TOOL_CALL' }, now };
  // The hooks decided (the test above has a Stop and a fresh model call), or
  // the pane agrees with a running turn past the grace.
  assert.deepEqual(agyClassify(pane('statusline-timer'), stale), { status: 'working', rawStatus: 'working' });
  // A running turn whose pane reads idle is the pane's word alone (an Esc that
  // ran no Stop, or a frame whose spinner row was missed): the board debounces it.
  assert.deepEqual(agyClassify(pane('statusline-idle'), stale), { status: 'idle' });
  assert.deepEqual(agyClassify(pane('statusline-interrupted'), stale), { status: 'idle' });
  // So does anything else the pane decided against the turn.
  assert.deepEqual(agyClassify(pane('statusline-timer'), stop), { status: 'working' });
  assert.deepEqual(agyClassify(pane('statusline-permission'), working), { status: 'needs-you', waitingFor: 'Requesting permission' });
});

// Panes captured from agy 1.5.19 with the same status line, sampled every 0.3 s
// through long turns: the spinner's text gets a timer once a step has run a
// second (`⣾  Running command... 12s`), the thinking summary stands in for it,
// a queued message or a Tip sits under it, and on a 34-column pane agy clips the
// Tip. `statusline-wrapped-tip` was taken the instant tmux narrowed a pane to 40
// columns, before agy redrew it: tmux wrapped the Tip onto a second row (and
// split each rule into several, put back to one there).
const SPINNING = ['statusline-timer', 'statusline-thinking-tip', 'statusline-queued', 'statusline-narrow', 'statusline-wrapped-tip'];

test('the spinner row reads working with a timer, a queued message or a Tip, wrapped or not, under it', () => {
  const now = 1_000_000;
  const stale = { turn: { state: 'working', at: now - TURN_STALE_MS }, now };
  for (const name of SPINNING) {
    assert.deepEqual(agyClassify(pane(name)), { status: 'working' }, name);
    assert.deepEqual(agyClassify(pane(name), stale), { status: 'working', rawStatus: 'working' }, name);
    assert.equal(agyFooterModel(pane(name)), null, name);
  }
});

test('a spinner row needs only a braille frame and text', () => {
  const row = '⣾  Running command... 12s';
  const timer = pane('statusline-timer');
  assert.ok(timer.includes(row));
  for (const text of ['⣾  Running command', '⣾  Running command…', '⣾  Running command… 12s', '⠋ Thinking'])
    assert.equal(agyClassify(timer.replace(row, text)).status, 'working', text);
  // Reply text is indented, so a braille character opening one of its lines is not the spinner.
  assert.equal(agyClassify(timer.replace(row, '  ⣾  Running command...')).status, 'idle');
});

test('the spinner is looked for in the last six rows above the prompt box, past a Tip and its wrap', () => {
  const box = `${RULE}\n>\n${RULE}\nmy-status | 12:00:00\n`;
  const above = (...rows) => `${rows.join('\n')}\n${box}`;
  assert.equal(agyClassify(above('⣽  Working...', 'a', 'b', 'c', 'd', 'e')).status, 'working');
  assert.equal(agyClassify(above('⣽  Working...', 'a', 'b', 'c', 'd', 'e', 'f')).status, 'idle', 'too far above the box');
  assert.equal(agyClassify(above('x', '⣽  Working... 3s', '└ Tip: one', 'two', 'three', 'four', 'five')).status, 'working', 'a Tip wrapped over five rows');
  assert.equal(agyClassify(above('⣽  Working...', '└ Tip: one', 'a', 'b', 'c', 'd', 'e', 'f')).status, 'idle', 'a Tip out of reach is no Tip');
});

test('agy\'s own footer saying it waits outranks a model call the hooks just recorded', () => {
  const working = { turn: { state: 'working', at: 1000 }, now: 2000 };
  assert.equal(agyClassify(pane('task-idle'), working).status, 'idle');
  assert.equal(agyClassify(IDLE, working).status, 'idle');
  assert.equal(agyClassify(pane('task-draft'), working).status, 'working', 'a draft hides the hint, so the turn decides');
});

// Panes captured from agy 1.5.19: an Esc while a command ran and a declined
// permission prompt, both under the custom status line (agy draws its
// Interrupted row under the declined one), and an Esc under agy's own footer,
// which then says it waits. None of these runs the Stop hook.
test('a turn an Esc or a declined prompt ended reads idle though the hooks still say it runs', () => {
  const now = 1_000_000;
  const working = { turn: { state: 'working', at: now - 1000 }, now };
  for (const name of ['statusline-interrupted', 'statusline-esc-command', 'statusline-declined', 'footer-interrupted'])
    assert.deepEqual(agyClassify(pane(name), working), { status: 'idle' }, name);
  // A mark an earlier turn left sits above the prompt that began this one.
  assert.ok(pane('statusline-idle').includes('User declined the tool call'));
  assert.deepEqual(agyClassify(pane('statusline-idle'), working), { status: 'working', rawStatus: 'working' });
  const mark = '  ⎿  Interrupted · What should Antigravity CLI do instead?';
  assert.ok(pane('statusline-esc-command').includes(mark));
  assert.equal(agyClassify(pane('statusline-esc-command').replace(mark, `${mark}\n\n> and now this`), working).status, 'working');
  assert.equal(agyClassify(pane('statusline-esc-command').replace(mark, '  Interrupted · What should Antigravity CLI do instead?'), working).status, 'working', 'reply text is not the mark');
});

test('a recorded turn runs on past a minute-long tool phase, until nothing has moved for TURN_STALE_MS', () => {
  const now = 10_000_000;
  const since = (ms, steps = null) => ({ turn: { state: 'working', at: now - ms }, steps, now });
  assert.equal(TURN_STALE_MS, 15 * 60_000);
  assert.deepEqual(agyClassify(pane('statusline-idle'), since(60_000)), { status: 'working', rawStatus: 'working' });
  assert.deepEqual(agyClassify(pane('statusline-idle'), since(TURN_STALE_MS)), { status: 'idle' });
  assert.deepEqual(agyClassify(pane('statusline-idle'), since(TURN_STALE_MS, { inFlight: true, at: now - 1000 })), { status: 'working', rawStatus: 'working' }, 'a database that changed since');
});

test('the conversation\'s last step ends a recorded turn only when written after the hooks ran', () => {
  const now = 1_000_000;
  const turn = { state: 'working', at: now - 5000 };
  const read = (steps, name = 'statusline-idle') => agyClassify(pane(name), { turn, steps, now });
  assert.deepEqual(read({ inFlight: false, at: now - 1000 }), { status: 'idle' }, 'cut short or finished since: an idle the board debounces');
  assert.deepEqual(read({ inFlight: false, at: now - 9000 }), { status: 'working', rawStatus: 'working' }, 'the end of the turn before');
  for (const steps of [{ inFlight: true, at: now - 1000 }, { inFlight: null, at: now - 1000 }, null])
    assert.deepEqual(read(steps), { status: 'working', rawStatus: 'working' }, JSON.stringify(steps));
  assert.equal(read({ inFlight: false, at: now }, 'statusline-timer').status, 'working', 'the spinner row outranks it');
});

test('classifyOptions reads the card\'s turn, and its conversation\'s last step only while the turn runs', () => {
  const card = `card-steps-${process.pid}`;
  const conversation = '33333333-4444-4555-8666-777777777777';
  const env = { AW_SESSION_ID: card, AW_AGY_IDS_DIR: IDS_DIR };
  sessionStart({ conversationId: conversation, lastUserInput: 'go' }, env, 1);
  turnEvent('PreInvocation', { conversationId: conversation }, env, 2);
  assert.deepEqual(agy.terminal.classifyOptions({ sessionId: card }), { turn: { conversationId: conversation, state: 'working', at: 2 }, steps: null, tasks: null }, 'no database yet');
  makeDb(AGY_DIR, conversation, [CONVERSATION[0], step(132, { at: T0, status: 6, call: { id: 'c1', name: 'run_command', args: {} } })]);
  assert.equal(agy.terminal.classifyOptions({ sessionId: card }).steps.inFlight, false);
  turnEvent('Stop', { conversationId: conversation }, env, 3);
  assert.equal(agy.terminal.classifyOptions({ sessionId: card }).steps, null, 'a Stop needs no database read');
  assert.equal(agy.terminal.classifyOptions({ sessionId: card }).tasks, null);
  turnEvent('Stop', { conversationId: conversation, fullyIdle: false }, env, 4);
  assert.deepEqual(agy.terminal.classifyOptions({ sessionId: card }), {
    turn: { conversationId: conversation, state: 'idle', at: 4, fullyIdle: false }, steps: null, tasks: { tasks: 0, daemons: 0 },
  }, 'a Stop that left background work reads the running tasks');
});

// Panes captured from agy 1.5.19 under the custom status line, sampled every
// 0.25 s with the plugin's hook payloads (paths shortened):
//   - statusline-subagent-wait: the parent's turn ended (Stop, fullyIdle false)
//     and its subagent's row runs under the prompt box until it reports back;
//   - statusline-subagent-final: the parent's last reply is out and its Stop said
//     fullyIdle false, as the subagent was still winding down (its own Stop came
//     0.6 s later, and its row went 1.6 s after the parent's Stop);
//   - statusline-task-wait: a `sleep 35` agy moved to the background (Stop,
//     fullyIdle false) beside a daemon, a dev server;
//   - statusline-daemon: the daemon alone, after a Stop that said fullyIdle true;
//   - statusline-slash-menu / statusline-tasks-panel: agy's `/` menu and its
//     `/tasks` panel, drawn where the task rows were.
const STOP = (fullyIdle) => ({ conversationId: ID, state: 'idle', at: 1000, reason: 'NO_TOOL_CALL', ...(fullyIdle == null ? {} : { fullyIdle }) });

test('a Stop that leaves a subagent or a background task to wake for keeps the card busy while it shows', () => {
  const waiting = { turn: STOP(false), now: 2000 };
  assert.deepEqual(agyClassify(pane('statusline-subagent-wait'), { ...waiting, tasks: { tasks: 0, daemons: 0 } }), { status: 'working' }, 'a subagent\'s row: busy, debounced like a scrape');
  assert.deepEqual(agyClassify(pane('statusline-task-wait'), { ...waiting, tasks: { tasks: 1, daemons: 1 } }), { status: 'working' }, 'a backgrounded command beside a daemon');
  assert.deepEqual(agyClassify(pane('statusline-subagent-wait'), waiting), { status: 'working' }, 'no database to read: any row holds it');
  // agy's own footer says it waits all the while, with the count beside it.
  for (const name of ['task-idle', 'subagent-idle']) assert.deepEqual(agyClassify(pane(name), waiting), { status: 'working' }, name);
  // The `/tasks` panel hides the rows, but the database still has the task.
  assert.deepEqual(agyClassify(pane('statusline-tasks-panel'), { ...waiting, tasks: { tasks: 1, daemons: 1 } }), { status: 'working' });
  assert.deepEqual(agyClassify(pane('statusline-tasks-panel'), { ...waiting, tasks: { tasks: 0, daemons: 1 } }), { status: 'idle' });
  // A dialog still asks, and a new turn still reads off the spinner and the hooks.
  assert.deepEqual(agyClassify(pane('subagent-blocked'), waiting), { status: 'needs-you', waitingFor: 'needs approval for Bash' });
  assert.deepEqual(agyClassify(pane('statusline-timer'), waiting), { status: 'working' });
});

test('once only daemons are left the Stop reads idle, and only a fullyIdle one at once', () => {
  const after = (fullyIdle, tasks) => ({ turn: STOP(fullyIdle), tasks, now: 2000 });
  // A parent's last Stop said fullyIdle false for a subagent winding down: busy
  // while its row shows, then an idle the board debounces, a daemon's row or not.
  assert.deepEqual(agyClassify(pane('statusline-subagent-final'), after(false, { tasks: 0, daemons: 0 })), { status: 'working' });
  // agy takes the area away with its last row, rule and all.
  const gone = pane('statusline-subagent-final').replace(/^ {2}● Agent\(self: Sleep Runner\)[^\n]*\n─+\n/m, '');
  assert.ok(gone !== pane('statusline-subagent-final') && agyComposer(gone) === '' && !hasBackgroundShell(gone, 'agy'));
  assert.deepEqual(agyClassify(gone, after(false, { tasks: 0, daemons: 0 })), { status: 'idle' });
  // The subagent's own Stop (fullyIdle true) came 0.6 s after the parent's: the
  // parent is not waiting to wake, so that idle is done at once.
  const wound = { turn: { ...STOP(false), subagentStoppedAt: 1700 }, tasks: { tasks: 0, daemons: 1 }, now: 2000 };
  assert.deepEqual(agyClassify(gone, wound), { status: 'idle', rawStatus: 'idle' });
  assert.deepEqual(agyClassify(pane('statusline-subagent-final'), { ...wound, tasks: { tasks: 0, daemons: 0 } }), { status: 'working' }, 'not while a row still shows');
  assert.deepEqual(agyClassify(gone, { ...wound, turn: { ...wound.turn, subagentStoppedAt: 900 } }), { status: 'idle' }, 'a subagent that stopped before it');
  assert.deepEqual(agyClassify(pane('statusline-daemon'), after(false, { tasks: 0, daemons: 1 })), { status: 'idle' }, 'a daemon\'s row is never a wait');
  // A daemon leaves Stop's fullyIdle true (agy 1.5.19): done at once.
  assert.deepEqual(agyClassify(pane('statusline-daemon'), after(true, { tasks: 0, daemons: 1 })), { status: 'idle', rawStatus: 'idle' });
  assert.deepEqual(agyClassify(pane('statusline-daemon'), after(true, null)), { status: 'idle', rawStatus: 'idle' });
  assert.deepEqual(agyClassify(pane('statusline-daemon'), after(undefined, null)), { status: 'idle', rawStatus: 'idle' }, 'a Stop from an agy that sends no fullyIdle');
});

test('a task, daemon or subagent row reads as a background job, under agy\'s own footer or a status line', () => {
  assert.equal(agy.terminal.backgroundShellPattern, AGY_BACKGROUND_RE);
  for (const name of ['task-idle', 'task-working', 'task-draft', 'task-plan', 'subagent-idle', 'subagent-blocked', 'statusline-timer',
    'statusline-subagent-wait', 'statusline-subagent-final', 'statusline-task-wait', 'statusline-daemon'])
    assert.equal(hasBackgroundShell(pane(name), 'agy'), true, name);
  for (const name of ['statusline-idle', 'statusline-working', 'statusline-reply', 'statusline-permission', 'statusline-declined',
    'statusline-slash-menu', 'statusline-tasks-panel', 'footer-interrupted', 'accept-edits', 'plan'])
    assert.equal(hasBackgroundShell(pane(name), 'agy'), false, name);
  for (const text of [IDLE, MENU, BUSY]) assert.equal(hasBackgroundShell(text, 'agy'), false);
  // The footer's count alone, and no area: a multi-line draft, or a reply's own rules, which are indented.
  assert.equal(hasBackgroundShell(`${RULE}\n>\n${RULE}\n? for shortcuts   Gemini 4 Neon · medium · 2 subagent(s)\n`, 'agy'), true);
  assert.equal(hasBackgroundShell(`${RULE}\n> line one\n  line two\n${RULE}\nmy-status\n`, 'agy'), false);
  assert.equal(hasBackgroundShell(`  ${RULE}\n  a reply\n  ${RULE}\n${RULE}\n>\n${RULE}\nmy-status\n`, 'agy'), false);
});

// The auto-suspend guard and the board's JOB state read the graph's
// hasBackgroundShell, which comes off the pane (state-reader.js).
test('an idle agy card with a daemon running reports hasBackgroundShell, so it is not suspended', async () => {
  const card = `card-daemon-${process.pid}`;
  const sm = new SessionManager();
  sm._save = () => {};
  sm.map.clear();
  sm.map.set(card, { agent: 'agy', tmux: `ag_${card}`, cwd: '/work/repo', intent: 'start the dev server', createdAt: T0 });
  sm.alive = new Set([`ag_${card}`]);
  const tmuxPane = { tmuxName: `ag_${card}`, socket: '', claudePid: null, agent: 'agy', cwd: '/work/repo', command: 'agy', paneTitle: '' };
  const graphFor = async (text) => (await buildGraph(sm, async () => ({}), { runtimeResolver: () => ({}), discover: async () => [tmuxPane], capture: async () => text })).sessions.find((s) => s.sessionId === card);
  const node = await graphFor(pane('statusline-daemon'));
  assert.equal(node.status, 'idle');
  assert.equal(node.hasBackgroundShell, true);
  const candidate = (n) => ({ sessionId: card, managed: true, attached: false, status: n.status, hasBackgroundShell: n.hasBackgroundShell, lastActivity: 0 });
  assert.deepEqual(suspendableSessions([candidate(node)], { idleMs: 1, now: Date.now() }), []);
  const quiet = await graphFor(pane('statusline-idle'));
  assert.equal(quiet.hasBackgroundShell, false);
  assert.equal(suspendableSessions([candidate(quiet)], { idleMs: 1, now: Date.now() }).length, 1, 'with nothing running it is');
});

test('a mode placeholder in an empty composer reads as empty', () => {
  for (const name of ['accept-edits', 'plan', 'task-plan']) {
    assert.equal(agyComposer(pane(name)), '', name);
    assert.equal(agy.terminal.composerIsEmpty(pane(name)), true, name);
  }
  const auto = `${RULE}\n> Auto mode: edits & safe commands auto-approved (shift+tab to cycle)\n${RULE}\n? for shortcuts       auto · Gemini 4 Neon · low\n`;
  assert.equal(agy.terminal.composerIsEmpty(auto), true);
  assert.equal(agyComposer(`${RULE}\n> Plan mode: tidy this up\n${RULE}\n? for shortcuts\n`), 'Plan mode: tidy this up');
});

test('headless runs a piped prompt with every tool denied and reads its JSON', async () => {
  const target = resolveHeadlessTarget({ agent: 'agy' }, { background: null });
  assert.equal(target.model, 'gemini-3.8-flash');
  const cmd = await agy.headless.command({ prompt: 'Summarise.', stdin: 'PAYLOAD', model: 'gemini-3.8-flash', secretEnv: async () => ({}) });
  assert.equal(cmd.file, 'agy');
  assert.equal(cmd.stdin, 'PAYLOAD\n\nSummarise.');
  assert.ok(!cmd.args.includes('-p'));
  assert.deepEqual(cmd.args.slice(cmd.args.indexOf('--model'), cmd.args.indexOf('--model') + 4), ['--model', 'gemini-3.8-flash', '--effort', 'low']);
  assert.ok(JSON.parse(cmd.args[cmd.args.indexOf('--settings') + 1]).permissions.deny.includes('command(*)'));
  assert.deepEqual(agy.headless.parse('{"conversation_id":"c","status":"SUCCESS","response":" ok ","usage":{}}'), { text: 'ok', liveSessionId: 'c', error: null });
  assert.equal(agy.headless.parse('error: x\n{"conversation_id":"","status":"ERROR","response":"","error":"auth failed"}').error, 'auth failed');
});

// ---- Gemini API key from the Keychain ----------------------------------------

test('GEMINI_API_KEY: a key already in the env wins and the Keychain is never read', async () => {
  let looked = 0;
  const lookup = async () => { looked += 1; return 'from-keychain'; };
  assert.deepEqual(await agyLaunchSecretEnv({ env: { GEMINI_API_KEY: 'explicit' }, platform: 'darwin', lookup }), {});
  assert.equal(looked, 0);
});

test('GEMINI_API_KEY: falls back to the Keychain on macOS only', async () => {
  const lookup = async () => ' from-keychain\n';
  assert.deepEqual(await agyLaunchSecretEnv({ env: {}, platform: 'darwin', lookup }), { GEMINI_API_KEY: 'from-keychain' });
  assert.deepEqual(await agyLaunchSecretEnv({ env: {}, platform: 'linux', lookup }), {});
});

test('GEMINI_API_KEY: a failed or empty lookup is silent and adds nothing', async () => {
  const logged = [];
  const orig = { error: console.error, warn: console.warn, log: console.log };
  console.error = console.warn = console.log = (...a) => logged.push(a);
  try {
    assert.deepEqual(await agyLaunchSecretEnv({ env: {}, platform: 'darwin', lookup: async () => { throw new Error('item not found'); } }), {});
    assert.deepEqual(await agyLaunchSecretEnv({ env: {}, platform: 'darwin', lookup: async () => undefined }), {});
    assert.deepEqual(await agyLaunchSecretEnv({ env: {}, platform: 'darwin', lookup: async () => '  ' }), {});
  } finally {
    Object.assign(console, orig);
  }
  assert.deepEqual(logged, []);
});

test('GEMINI_API_KEY: a pane launch gets it as a secret, never on the command line', async () => {
  const orig = agy.launchSecretEnv;
  agy.launchSecretEnv = async () => ({ GEMINI_API_KEY: 'sk-test-secret' });
  try {
    const ctx = await collectLaunchContext({ sid: 'card-1', agent: 'agy' }, { ext: {}, onError: () => {} });
    assert.deepEqual(ctx.secretEnv, { GEMINI_API_KEY: 'sk-test-secret' });
    const cmd = agy.buildLaunch({ sessionId: 'card-1', cwd: '/work/repo', launchContext: ctx });
    const wrapped = await runtimeFor('local').wrapLaunch({ inner: cmd, secretEnvFile: '/data/launch-secrets/ag_x.env' });
    assert.doesNotMatch(wrapped, /sk-test-secret|GEMINI_API_KEY/);
    assert.match(wrapped, /^\. '\/data\/launch-secrets\/ag_x\.env' && rm -f/);
    // Other agents never get it.
    const claude = await collectLaunchContext({ sid: 'card-2', agent: 'claude' }, { ext: {}, onError: () => {} });
    assert.equal(claude.secretEnv, undefined);
    // An extension's own GEMINI_API_KEY is left alone.
    const ext = { hooks: { 'session.launchContext': [{ extId: 'x', fn: () => ({ secretEnv: { GEMINI_API_KEY: 'from-ext' } }) }] } };
    assert.equal((await collectLaunchContext({ sid: 'card-3', agent: 'agy' }, { ext, onError: () => {} })).secretEnv.GEMINI_API_KEY, 'from-ext');
    // A failing lookup leaves the launch as it was.
    agy.launchSecretEnv = async () => { throw new Error('boom'); };
    assert.equal((await collectLaunchContext({ sid: 'card-4', agent: 'agy' }, { ext: {}, onError: () => {} })).secretEnv, undefined);
  } finally {
    agy.launchSecretEnv = orig;
  }
});

test('GEMINI_API_KEY: a headless run gets it in its process env, the caller\'s key winning', async () => {
  const secretEnv = async ({ env }) => (env.GEMINI_API_KEY ? {} : { GEMINI_API_KEY: 'from-keychain' });
  const viaKeychain = await agy.headless.command({ prompt: 'P', model: 'gemini-3.8-flash', env: {}, secretEnv });
  assert.equal(viaKeychain.env.GEMINI_API_KEY, process.env.GEMINI_API_KEY || 'from-keychain');
  assert.ok(!viaKeychain.args.some((a) => a.includes('from-keychain')));
  const explicit = await agy.headless.command({ prompt: 'P', model: 'gemini-3.8-flash', env: { GEMINI_API_KEY: 'explicit' }, secretEnv });
  assert.equal(explicit.env.GEMINI_API_KEY, 'explicit');
});

test('the dispatch list says what Auto effort each Gemini family runs at', () => {
  const byValue = Object.fromEntries(dispatchModels(agy).map((m) => [m.value, m.autoEffort]));
  assert.equal(byValue['gemini-4-neon'], 'medium');
  assert.equal(byValue['gemini-4-hydrogen'], 'medium');
  assert.equal(byValue['gemini-3.1-pro'], 'low');
});

test('a tool policy adds its exact names to the user\'s own permission denies on launch and resume', () => {
  const toolPolicy = { sources: ['slack'], fingerprint: 'f', rules: [
    { extId: 'slack', kind: 'tool', value: 'mcp(claude_ai_Slack/slack_send_message)', agents: ['agy'], reason: 'Blocked.' },
    { extId: 'slack', kind: 'tool', value: 'mcp__claude_ai_Slack__slack_send_message', agents: ['claude'], reason: 'Claude only.' },
  ] };
  const launchContext = { env: {}, addDirs: [], toolPolicy };
  for (const cmd of [
    agy.buildLaunch({ sessionId: 'card-1', cwd: '/work/repo', launchContext }),
    agy.buildResume({ sessionId: 'card-1', cwd: '/work/repo', resumeId: ID, launchContext }),
  ]) {
    const settings = JSON.parse(/'--settings' '(\{[^']*\})'/.exec(cmd)[1]);
    assert.ok(settings.permissions.deny.includes('mcp(claude_ai_Slack/slack_send_message)'));
    assert.ok(!settings.permissions.deny.includes('mcp__claude_ai_Slack__slack_send_message'));
  }
  const s = agySessionSettings({ cwd: '/b', user: { permissions: { deny: ['command(rm)'] } }, deny: ['mcp(s/w)', 'command(rm)'] });
  assert.deepEqual(s.permissions.deny, ['command(rm)', 'mcp(s/w)']);
  assert.deepEqual(agy.toolPolicy, { patterns: false, bin: 'agy', minVersion: '1.5.18' });
});

test('agy refuses to build a launch whose policy holds a pattern for it', () => {
  const toolPolicy = { sources: ['slack'], fingerprint: 'f', rules: [{ extId: 'slack', kind: 'pattern', value: 'mcp.*', agents: null, reason: 'x' }] };
  assert.throws(() => agy.buildLaunch({ sessionId: 'c', cwd: '/w', launchContext: { env: {}, addDirs: [], toolPolicy } }), /pattern/);
});
