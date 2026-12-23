import { z } from 'zod';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import os from 'node:os';
import { runInNewContext } from 'node:vm';
import { adapterFor } from '../agents/index.js';
import { CAPABILITIES, CLIENT_CAPABILITIES } from '../extensions/index.js';
import { buildHostApi, buildExtSettings } from './index.js';
import { V1_BUILDERS, usdByCard } from './v1.js';
import { getModelFrontTool } from '../mcp/tools/get-model-front.js';
import { HOST_API_VERSION } from './version.js';
import { MailboxStore } from '../mailbox-store.js';
import { _resetUsageCache } from '../usage-scan-memo.js';
import { createEventBus } from '../events.js';
import { createExtFiles } from '../ext-files.js';
import { createRestartBarrier } from '../restart-barrier.js';
import { runWithOrigin } from '../request-origin.js';

const ALWAYS = ['id', 'version', 'stores', 'settings', 'log', 'extension'];

function wiring(overrides = {}) {
  return {
    core: {
      sessionManager: {
        activeEntries: () => [{ sessionId: 'c1', cwd: '/a', liveSessionId: 'uuid' }],
        entryFor: (id) => (id === 'c1' ? { cwd: '/a', liveSessionId: 'uuid' } : null),
        resume: () => {},
        dispatch: async () => ({ sessionId: 'new', tmux: 'cc_new', cwd: '/a' }),
        killForSession: () => {},
        setAutoFixPrChecks: () => {},
        recordPriorLiveSessionId: () => true,
      },
      taskStore: { taskFor: () => null, snapshot: () => ({ tasks: [] }), assign: () => {} },
    },
    // `memory.*` is provided by the task-memory extension's store while it is
    // active; the default wiring has one, a test passes `memoryProvider: () => null`
    // for the disabled case.
    memoryProvider: () => ({ read: () => 'md', hasMemory: () => true, append: () => {} }),
    events: createEventBus(),
    deliver: () => {},
    rebuild: () => {},
    broadcast: () => {},
    archiveSession: () => {},
    archiveTask: async () => ({ archived: false, sessionIds: [], unclean: false }),
    extTerminals: { create: () => {}, alive: async () => false },
    interruptSession: async () => true,
    scheduleStore: { snapshot: () => [], create: () => {}, update: () => {}, delete: () => {} },
    mailStore: { unreadInfo: () => null, list: () => [], append: () => {} },
    scanUsage: async () => ({ sessions: [] }),
    extFiles: createExtFiles(),
    ...overrides,
  };
}

test('V1_BUILDERS keys and CAPABILITIES match in both directions', () => {
  assert.deepEqual(Object.keys(V1_BUILDERS).sort(), [...CAPABILITIES].sort());
});

test('a facade has exactly its declared capabilities plus the always-present keys', () => {
  const host = buildHostApi({ id: 'x', requires: ['board:rebuild'], ...wiring() });
  assert.deepEqual(Object.keys(host).sort(), [...ALWAYS, 'rebuild'].sort());
  assert.equal(host.id, 'x');
  assert.equal(host.version, HOST_API_VERSION);
});

test('an undeclared capability is ABSENT, not a throwing method', () => {
  const host = buildHostApi({ id: 'x', requires: ['board:rebuild'], ...wiring() });
  assert.equal(host.sessions, undefined);
  assert.equal('sessions' in host, false);
  assert.equal('deliver' in host, false);
});

test('capabilities sharing a namespace merge into one object', () => {
  const host = buildHostApi({ id: 'x', requires: ['sessions:read', 'sessions:wake'], ...wiring() });
  assert.equal(typeof host.sessions.list, 'function');
  assert.equal(typeof host.sessions.wake, 'function');
  assert.equal(host.sessions.archive, undefined);
});

test('the facade and every nested sub-object are frozen', () => {
  const host = buildHostApi({ id: 'x', requires: [...CAPABILITIES], ...wiring() });
  assert.ok(Object.isFrozen(host));
  for (const key of ['sessions', 'tasks', 'memory', 'events', 'mail', 'schedules', 'terminals', 'stores', 'settings']) {
    assert.ok(Object.isFrozen(host[key]), key);
  }
  assert.throws(() => { host.rebuild = () => {}; }, TypeError);
  assert.throws(() => { host.sessions.kill = () => {}; }, TypeError);
});

test('host.stores carries only what was wired for this extension', () => {
  const host = buildHostApi({ id: 'x', requires: [], stores: { mine: 1 }, ...wiring() });
  assert.deepEqual(Object.keys(host.stores), ['mine']);
});

// -- host.settings ---------------------------------------------------------
const DEFS = [{ key: 'registryUrl', type: 'text', label: 'Registry URL' }, { key: 'auto', type: 'toggle', label: 'Auto' }];

test('host.settings is UNGATED — present on a facade that declared no capabilities at all', () => {
  const host = buildHostApi({ id: 'x', requires: [], ...wiring() });
  assert.equal('settings' in host, true, 'the extension\'s own values are not a core surface to gate');
  assert.deepEqual(host.settings.all(), {}, 'no defs declared, so no vocabulary');
});

test('host.settings reads ITS OWN id only, and never as a caller-passable argument', () => {
  const asked = [];
  const host = buildHostApi({
    id: 'x', requires: [], settingDefs: DEFS,
    readSettings: (id) => { asked.push(id); return { x: { registryUrl: 'https://mine' }, other: { registryUrl: 'https://theirs' } }[id] || {}; },
    ...wiring(),
  });
  assert.equal(host.settings.get('registryUrl'), 'https://mine');
  assert.deepEqual(host.settings.all(), { registryUrl: 'https://mine', auto: undefined });
  // There is no signature through which a sibling's block could be reached:
  // `id` is closed over, exactly like broadcast's type and mail.send's from.
  assert.equal(host.settings.get('registryUrl', 'other'), 'https://mine');
  assert.deepEqual([...new Set(asked)], ['x']);
});

test('host.settings reads THROUGH on every call, so an edit lands without a restart', () => {
  let stored = {};
  const host = buildHostApi({ id: 'x', requires: [], settingDefs: DEFS, readSettings: () => stored, ...wiring() });
  assert.equal(host.settings.get('registryUrl'), undefined);
  stored = { registryUrl: 'https://later' };
  assert.equal(host.settings.get('registryUrl'), 'https://later', 'the facade is built once per activation; the value is not');
  assert.deepEqual(host.settings.all(), { registryUrl: 'https://later', auto: undefined });
});

test('a key the manifest never declared reads undefined from both get and all', () => {
  const host = buildHostApi({ id: 'x', requires: [], settingDefs: DEFS, readSettings: () => ({ registryUrl: 'https://mine', stray: 'ignored' }), ...wiring() });
  assert.equal(host.settings.get('stray'), undefined, 'a typo is the extension\'s own bug, with nothing to leak into');
  assert.deepEqual(Object.keys(host.settings.all()), ['registryUrl', 'auto'], 'get and all agree about the vocabulary');
});

// The store-factory half of the same surface (server/index.js activateExtension
// hands a factory this, since a factory runs before any facade exists). Same
// builder, so the narrowing, the read-through and the declared vocabulary
// cannot drift between the two callers.
test('buildExtSettings is the ONE definition, and host.settings is built from it', () => {
  let stored = { alpha: { registryUrl: 'https://alpha' }, beta: { registryUrl: 'https://beta' } };
  const forFactory = buildExtSettings({ id: 'alpha', settingDefs: DEFS, readSettings: (id) => stored[id] || {} });
  assert.equal(forFactory.get('registryUrl'), 'https://alpha');
  assert.equal(forFactory.get('registryUrl', 'beta'), 'https://alpha', 'the id is closed over, not a caller-passable argument');
  assert.equal(forFactory.get('stray'), undefined, 'only the declared vocabulary');
  stored = { alpha: { registryUrl: 'https://edited' } };
  assert.equal(forFactory.get('registryUrl'), 'https://edited', 'read THROUGH, so a store built at boot still sees an edit');
  assert.equal(Object.isFrozen(forFactory), true);
  // And the facade's own key is the same thing, with nothing extra on it.
  const host = buildHostApi({ id: 'alpha', requires: [], settingDefs: DEFS, readSettings: (id) => stored[id] || {}, ...wiring() });
  assert.deepEqual(Object.keys(host.settings), Object.keys(forFactory));
  assert.deepEqual(host.settings.all(), forFactory.all());
});

test('an unknown capability throws naming the extension', () => {
  assert.throws(
    () => buildHostApi({ id: 'boom', requires: ['sessions:teleport'], ...wiring() }),
    /Extension boom: unknown capability "sessions:teleport"/,
  );
});

test('a non-array requires throws naming the extension', () => {
  assert.throws(() => buildHostApi({ id: 'boom', requires: 'board:rebuild', ...wiring() }), /Extension boom: requires must be an array/);
});

test('a range the server does not serve throws at build; one it serves builds', () => {
  assert.throws(
    () => buildHostApi({ id: 'boom', requires: [], range: `>${HOST_API_VERSION}`, ...wiring() }),
    new RegExp(`Extension boom: needs host API >${HOST_API_VERSION.replace(/\./g, '\\.')}`),
  );
  assert.ok(buildHostApi({ id: 'ok', requires: [], range: `^${HOST_API_VERSION}`, ...wiring() }));
  assert.ok(buildHostApi({ id: 'ok', requires: [], range: null, ...wiring() }));
});

test('a board half whose boardApi the server does not serve throws at build, like the range', () => {
  assert.throws(
    () => buildHostApi({ id: 'boom', requires: [], boardApi: `>${HOST_API_VERSION}`, ...wiring() }),
    /Extension boom: its board half needs board API >/,
  );
  assert.ok(buildHostApi({ id: 'ok', requires: [], boardApi: `^${HOST_API_VERSION}`, ...wiring() }));
});

test('broadcast forces type: ext:<id> whatever the payload says', () => {
  const seen = [];
  const host = buildHostApi({ id: 'x', requires: ['board:broadcast'], ...wiring({ broadcast: (o) => seen.push(o) }) });
  host.broadcast({ type: 'graph', a: 1 });
  assert.deepEqual(seen, [{ type: 'ext:x', a: 1 }]);
});

test('mail.send forces from: ext:<id>', () => {
  const seen = [];
  const host = buildHostApi({ id: 'x', requires: ['mail:send'], ...wiring({ mailStore: { append: (to, m) => seen.push({ to, ...m }) } }) });
  host.mail.send('c1', 'hello');
  assert.deepEqual(seen, [{ to: 'c1', from: 'ext:x', body: 'hello' }]);
});

test('mail.send passes an info type through and still forces from', () => {
  const seen = [];
  const host = buildHostApi({ id: 'x', requires: ['mail:send'], ...wiring({ mailStore: { append: (to, m) => seen.push({ to, ...m }) } }) });
  host.mail.send('c1', 'fyi', { type: 'info', from: 'sess_other' });
  assert.deepEqual(seen, [{ to: 'c1', from: 'ext:x', body: 'fyi', type: 'info' }]);
});

test('wake and kill force reason: ext:<id> and cannot be overridden by an argument', () => {
  const resumed = [];
  const killed = [];
  const w = wiring();
  w.core.sessionManager.resume = (id, cwd, opts) => resumed.push({ id, cwd, opts });
  w.core.sessionManager.killForSession = (id, opts) => killed.push({ id, opts });
  const host = buildHostApi({ id: 'x', requires: ['sessions:wake', 'sessions:kill'], ...w });
  host.sessions.wake('c1', { reason: 'message' });
  host.sessions.kill('c1', { reason: 'message' });
  assert.deepEqual(resumed, [{ id: 'c1', cwd: undefined, opts: { reason: 'ext:x' } }]);
  assert.deepEqual(killed, [{ id: 'c1', opts: { reason: 'ext:x' } }]);
});

test('sessions:interrupt passes the card id straight to the composed interruptSession', async () => {
  const seen = [];
  const host = buildHostApi({ id: 'x', requires: ['sessions:interrupt'], ...wiring({ interruptSession: async (sid) => { seen.push(sid); return sid === 'c1'; } }) });
  assert.equal(await host.sessions.interrupt('c1'), true);
  assert.equal(await host.sessions.interrupt('gone'), false);
  assert.deepEqual(seen, ['c1', 'gone']);
});

// -- links:write -----------------------------------------------------------
// A links wiring over one real card's link list, with the normalise hooks of
// two extensions: `x` claims `cloud`, `other` claims `jira`.
function linksWiring({ links = [], rebuilds = [], requires = ['links:write'] } = {}) {
  const stored = { c1: links };
  const hooks = [
    { extId: 'x', fn: ({ link, host }) => {
      if (link.type !== 'cloud') return undefined;
      if (!link.key) throw new Error('cloud links need a key');
      return { type: 'cloud', key: link.key, url: link.url, by: host.id };
    } },
    { extId: 'other', fn: ({ link }) => (link.type === 'jira' ? { type: 'jira', key: link.key } : undefined) },
  ];
  let host;
  const w = wiring({
    rebuild: () => { rebuilds.push(1); },
    linkNormalisersFor: (id) => hooks.filter((h) => h.extId === id),
    hostApiFor: () => host,
  });
  w.core.sessionManager.getLinks = (sid) => [...(stored[sid] || [])];
  w.core.sessionManager.setLinks = (sid, next) => { stored[sid] = [...next]; return true; };
  host = buildHostApi({ id: 'x', requires, ...w });
  return { host, stored, rebuilds };
}

test('links:write get returns a copy of the card\'s links, [] for an unknown card', () => {
  const { host, stored } = linksWiring({ links: [{ type: 'pr', url: 'https://github.com/o/r/pull/1' }] });
  const got = host.links.get('c1');
  assert.deepEqual(got, stored.c1);
  got[0].url = 'mutated';
  assert.equal(stored.c1[0].url, 'https://github.com/o/r/pull/1');
  assert.deepEqual(host.links.get('gone'), []);
});

test('links:read exposes observations and returns independent link copies', () => {
  const { host, stored } = linksWiring({
    requires: ['links:read'],
    links: [{ type: 'pr', url: 'https://github.com/o/r/pull/1' }],
  });
  assert.deepEqual(Object.keys(host.links), ['get', 'prObservation', 'prObservations']);
  const got = host.links.get('c1');
  assert.deepEqual(got, stored.c1);
  got[0].url = 'mutated';
  got.push({ type: 'pr', url: 'extra' });
  assert.deepEqual(host.links.get('c1'), [{ type: 'pr', url: 'https://github.com/o/r/pull/1' }]);
  assert.deepEqual(host.links.get('gone'), []);
});

for (const requires of [['links:read', 'links:write'], ['links:write', 'links:read']]) {
  test(`${requires.join(' + ')} preserves get and attach`, () => {
    const { host, stored, rebuilds } = linksWiring({ requires });
    const link = host.links.attach('c1', { type: 'cloud', key: 'session_1' });
    assert.deepEqual(host.links.get('c1'), [link]);
    assert.deepEqual(stored.c1, [link]);
    assert.deepEqual(host.links.get('gone'), []);
    assert.equal(rebuilds.length, 1);
  });
}

test('links:write attach runs the CALLER\'s own normalise, appends, then upserts in place, and rebuilds', () => {
  const { host, stored, rebuilds } = linksWiring({ links: [{ type: 'pr', url: 'https://github.com/o/r/pull/1' }] });
  const first = host.links.attach('c1', { type: 'cloud', key: 'session_1' });
  assert.deepEqual(first, { type: 'cloud', key: 'session_1', url: undefined, by: 'x' });
  assert.equal(stored.c1.length, 2);
  host.links.attach('c1', { type: 'cloud', key: 'session_1', url: 'https://claude.ai/code/session_1' });
  assert.equal(stored.c1.length, 2, 'a matching link is replaced, not duplicated');
  assert.equal(stored.c1[1].url, 'https://claude.ai/code/session_1');
  assert.equal(stored.c1[0].type, 'pr', 'other links are untouched');
  assert.equal(rebuilds.length, 2);
});

test('links:write attach refuses a type the caller does not claim, a throwing normalise, and an unknown card', () => {
  const { host, stored } = linksWiring();
  assert.throws(() => host.links.attach('c1', { type: 'jira', key: 'ABC-1' }), /no links\.normalise hook that claims "jira"/);
  assert.throws(() => host.links.attach('c1', { type: 'pr', url: 'https://github.com/o/r/pull/2' }), /claims "pr"/);
  assert.throws(() => host.links.attach('c1', { type: 'cloud' }), /cloud links need a key/);
  assert.throws(() => host.links.attach('gone', { type: 'cloud', key: 'session_1' }), /unknown session gone/);
  assert.deepEqual(stored.c1, []);
  assert.equal(stored.gone, undefined, 'an unknown card is never adopted');
});

// -- sessions:spawn --------------------------------------------------------
// A spawn wiring that records the dispatch payload and everything the builder
// does around it, so a test can assert the NAMES the options arrive under —
// the whole point of the builder is that it is the translation layer.
function spawnWiring() {
  const seen = { dispatch: [], assigned: [], autoFix: [] };
  const w = wiring();
  w.core.sessionManager.dispatch = async (opts) => {
    seen.dispatch.push(opts);
    return { sessionId: 'NEWCARD', tmux: 'cc_new', cwd: opts.cwd || '/a' };
  };
  w.core.sessionManager.entryFor = (id) => (id === 'NEWCARD'
    ? { worktree: { path: '/repo-worktree-fix', branch: 'fix', repoRoot: '/repo', createdAt: 7 } }
    : null);
  w.core.sessionManager.setAutoFixPrChecks = (sid, on) => seen.autoFix.push({ sid, on });
  w.core.taskStore.assign = (sid, taskId) => seen.assigned.push({ sid, taskId });
  return { seen, host: buildHostApi({ id: 'x', requires: ['sessions:spawn'], ...w }) };
}

test('spawn forwards every option to dispatch under its own name', async () => {
  const { seen, host } = spawnWiring();
  await host.sessions.spawn({
    cwd: '/repo', intent: 'do it', agent: 'codex', model: 'gpt-5.5', effort: 'high',
    autoCompactTokens: 120000, parentSession: 'c1',
    worktree: { branch: 'fix', base: 'refs/remotes/origin/main', auto: true, folderName: '/elsewhere/wt' },
    addDirs: ['/repo/.git'], autoMergeOnPass: true,
  });
  const [opts] = seen.dispatch;
  assert.equal(opts.cwd, '/repo');
  assert.equal(opts.intent, 'do it');
  assert.equal(opts.agent, 'codex');
  assert.equal(opts.model, 'gpt-5.5');
  assert.equal(opts.effort, 'high');
  assert.equal(opts.autoCompactTokens, 120000);
  assert.equal(opts.parentSession, 'c1');
  assert.equal(opts.worktree, true);
  assert.equal(opts.worktreeBranch, 'fix');
  assert.equal(opts.worktreeBase, 'refs/remotes/origin/main');
  assert.equal(opts.worktreeAuto, true);
  assert.equal(opts.worktreeFolderName, '/elsewhere/wt');
  assert.deepEqual(opts.addDirs, ['/repo/.git']);
  assert.equal(opts.autoMergeOnPass, true);
  assert.equal('spawnedBy' in opts, false, 'lineage is core-managed; an extension has no id to claim there');
});

test('spawn with no worktree option asks dispatch for none', async () => {
  const { seen, host } = spawnWiring();
  await host.sessions.spawn({ cwd: '/repo', intent: 'plain' });
  const [opts] = seen.dispatch;
  assert.equal(opts.worktree, undefined);
  assert.equal('addDirs' in opts, false);
  assert.equal('autoMergeOnPass' in opts, false);
  assert.equal('taskId' in opts, false, 'no task asked for, none forwarded');
  assert.equal(opts.launchReason, 'spawn');
});

test('spawn returns the resolved worktree summary beside the dispatch result', async () => {
  const { host } = spawnWiring();
  const res = await host.sessions.spawn({ cwd: '/repo', worktree: { branch: 'fix' } });
  assert.equal(res.sessionId, 'NEWCARD');
  assert.equal(res.tmux, 'cc_new');
  assert.deepEqual(res.worktree, { branch: 'fix', path: '/repo-worktree-fix', repoRoot: '/repo' });
  assert.ok(Object.isFrozen(res.worktree), 'the same frozen summary shape sessions:read reports');
  assert.equal('createdAt' in res.worktree, false, 'a summary, not the stored record');
});

test('spawn taskId rides dispatch (the launch context reads it BEFORE launch) and assigns the task after', async () => {
  const { seen, host } = spawnWiring();
  await host.sessions.spawn({ cwd: '/repo', taskId: 't1' });
  // The task has to reach dispatch itself, before the pane: a tasks.assign
  // afterwards cannot replace it for Codex (it resolves its writable roots once,
  // at launch), so the launch context must already know the task.
  assert.equal(seen.dispatch[0].taskId, 't1');
  assert.deepEqual(seen.assigned, [{ sid: 'NEWCARD', taskId: 't1' }]);
});

test('spawn autoFixPrChecks goes through the setter, since dispatch has no argument for it', async () => {
  const { seen, host } = spawnWiring();
  await host.sessions.spawn({ cwd: '/repo', autoFixPrChecks: false });
  assert.deepEqual(seen.autoFix, [{ sid: 'NEWCARD', on: false }]);
  assert.equal('autoFixPrChecks' in seen.dispatch[0], false);
  const untouched = spawnWiring();
  await untouched.host.sessions.spawn({ cwd: '/repo' });
  assert.deepEqual(untouched.seen.autoFix, [], 'absent means "inherit the default", not "off"');
});

test('spawn offBoard stamps the CALLER\'s id, and absent or false asks for a board card', async () => {
  const { seen, host } = spawnWiring();
  await host.sessions.spawn({ cwd: '/repo', offBoard: true });
  await host.sessions.spawn({ cwd: '/repo', offBoard: false });
  await host.sessions.spawn({ cwd: '/repo' });
  assert.equal(seen.dispatch[0].offBoard, 'x', 'forced to the extension\'s own id');
  assert.equal('offBoard' in seen.dispatch[1], false);
  assert.equal('offBoard' in seen.dispatch[2], false);
});

test('spawn remoteControl rides dispatch as { name } for Claude, and is absent otherwise', async () => {
  const { seen, host } = spawnWiring();
  await host.sessions.spawn({ cwd: '/repo', remoteControl: { name: ' Phone ' } });
  await host.sessions.spawn({ cwd: '/repo', agent: 'claude', remoteControl: { name: 'Phone' } });
  await host.sessions.spawn({ cwd: '/repo' });
  assert.deepEqual(seen.dispatch[0].remoteControl, { name: 'Phone' }, 'the default agent is Claude');
  assert.deepEqual(seen.dispatch[1].remoteControl, { name: 'Phone' });
  assert.equal('remoteControl' in seen.dispatch[2], false, 'an ordinary spawn never asks for Remote Control');
});

test('spawn disallowedTools rides dispatch deduplicated for Claude, and is absent otherwise', async () => {
  const { seen, host } = spawnWiring();
  await host.sessions.spawn({ cwd: '/repo', disallowedTools: ['AskUserQuestion', 'AskUserQuestion', 'mcp__srv__tool'] });
  await host.sessions.spawn({ cwd: '/repo', agent: 'claude', disallowedTools: [] });
  await host.sessions.spawn({ cwd: '/repo' });
  assert.deepEqual(seen.dispatch[0].disallowedTools, ['AskUserQuestion', 'mcp__srv__tool'], 'the default agent is Claude');
  assert.equal('disallowedTools' in seen.dispatch[1], false, 'an empty list is no option');
  assert.equal('disallowedTools' in seen.dispatch[2], false);
});

test('spawn disallowedTools takes Claude permission rules beside tool names, spaces intact', async () => {
  const { seen, host } = spawnWiring();
  const rules = ['AskUserQuestion', 'Bash(gh pr merge:*)', 'Bash(terraform apply:*)', 'WebFetch(domain:example.com)', 'mcp__srv__tool(x)'];
  await host.sessions.spawn({ cwd: '/repo', disallowedTools: [...rules, 'Bash(gh pr merge:*)'] });
  assert.deepEqual(seen.dispatch[0].disallowedTools, rules);
});

test('a mistyped spawn option is REFUSED by name, never launched around', async () => {
  const { seen, host } = spawnWiring();
  const bad = [
    [{ worktree: true }, /worktree must be an object/],
    [{ worktree: [] }, /worktree must be an object/],
    [{ worktree: { baseRef: 'main' } }, /worktree has unknown option\(s\) baseRef/],
    [{ worktree: { branch: 3 } }, /worktree\.branch must be a string/],
    [{ worktree: { auto: 'yes' } }, /worktree\.auto must be a boolean/],
    [{ addDirs: '/repo' }, /addDirs must be an array/],
    [{ addDirs: ['relative/path'] }, /addDirs entries must be absolute/],
    [{ addDirs: [null] }, /addDirs entries must be absolute/],
    [{ taskId: 7 }, /taskId must be a non-empty task id/],
    [{ taskId: '' }, /taskId must be a non-empty task id/],
    [{ autoMergeOnPass: 'true' }, /autoMergeOnPass must be a boolean/],
    [{ autoFixPrChecks: 1 }, /autoFixPrChecks must be a boolean/],
    [{ offBoard: 'other-ext' }, /offBoard must be a boolean/],
    [{ remoteControl: 'Phone' }, /remoteControl must be an object/],
    [{ remoteControl: true }, /remoteControl must be an object/],
    [{ remoteControl: { label: 'Phone' } }, /remoteControl has unknown option\(s\) label/],
    [{ remoteControl: {} }, /remoteControl\.name must be a non-empty single-line string/],
    [{ remoteControl: { name: '  ' } }, /remoteControl\.name must be a non-empty single-line string/],
    [{ remoteControl: { name: 'a\nb' } }, /remoteControl\.name must be a non-empty single-line string/],
    [{ remoteControl: { name: '--help' } }, /remoteControl\.name must not start with "-"/],
    [{ agent: 'codex', remoteControl: { name: 'Phone' } }, /codex.*does not support Remote Control/],
    [{ disallowedTools: 'AskUserQuestion' }, /disallowedTools must be an array/],
    [{ disallowedTools: [''] }, /disallowedTools entries must be tool names/],
    [{ disallowedTools: [7] }, /disallowedTools entries must be tool names/],
    [{ disallowedTools: ['Bash(rm:*'] }, /disallowedTools entries must be tool names/],
    [{ disallowedTools: ['Bash()'] }, /disallowedTools entries must be tool names/],
    [{ disallowedTools: ['Bash(   )'] }, /disallowedTools entries must be tool names/],
    [{ disallowedTools: ['Bash (rm:*)'] }, /disallowedTools entries must be tool names/],
    [{ disallowedTools: ['(rm:*)'] }, /disallowedTools entries must be tool names/],
    [{ disallowedTools: ['Bash(a)(b)'] }, /disallowedTools entries must be tool names/],
    [{ disallowedTools: ['Bash(echo (x))'] }, /disallowedTools entries must be tool names/],
    [{ disallowedTools: ['Bash(rm\n-rf)'] }, /disallowedTools entries must be tool names/],
    [{ disallowedTools: [`Bash(${'x'.repeat(257)})`] }, /disallowedTools entries must be tool names/],
    [{ disallowedTools: ['-p'] }, /disallowedTools entries must be tool names/],
    [{ disallowedTools: ['Ask User'] }, /disallowedTools entries must be tool names/],
    [{ disallowedTools: Array(65).fill('Read') }, /disallowedTools holds at most 64/],
    [{ agent: 'codex', disallowedTools: ['AskUserQuestion'] }, /codex.*does not support disallowedTools/],
  ];
  for (const [args, re] of bad) {
    await assert.rejects(() => host.sessions.spawn({ cwd: '/repo', ...args }), re, JSON.stringify(args));
  }
  assert.deepEqual(seen.dispatch, [], 'a refusal happens before anything is launched');
});

test('sessions:read hands back projections, never live entries', () => {
  const host = buildHostApi({ id: 'x', requires: ['sessions:read'], ...wiring() });
  const [row] = host.sessions.list();
  assert.equal('liveSessionId' in row, false);
  assert.equal(row.sessionId, 'c1');
  assert.ok(Object.isFrozen(row));
  assert.equal(host.sessions.get('nope'), null);
});

test('sessions:read joins the latest graph for get, list and forTask', () => {
  const entries = [{ sessionId: 'c1' }, { sessionId: 'c2' }];
  let nodes = [{ sessionId: 'c1', status: 'idle', managed: false, hasBackgroundShell: false }];
  let graphReads = 0;
  const host = buildHostApi({ id: 'x', requires: ['sessions:read'], ...wiring({
    core: {
      sessionManager: { activeEntries: () => entries, entryFor: (id) => entries.find((e) => e.sessionId === id) },
      taskStore: { taskFor: () => ({ id: 't1' }) },
      graph: () => { graphReads++; return { sessions: nodes }; },
    },
  }) });
  assert.equal(host.sessions.get('c1').dormant, true);
  assert.equal(host.sessions.get('c2').status, null);
  const lastTurn = { outcome: 'error', errorKind: 'server_error', at: 123 };
  nodes[0].lastTurn = lastTurn;
  assert.deepEqual(host.sessions.get('c1').lastTurn, lastTurn);
  assert.deepEqual(host.sessions.list().map((r) => r.lastTurn), [lastTurn, null]);
  assert.deepEqual(host.sessions.forTask('t1').map((r) => r.lastTurn), [lastTurn, null]);
  graphReads = 0;
  assert.deepEqual(host.sessions.list().map((r) => r.status), ['idle', null]);
  assert.equal(graphReads, 1);
  nodes = [{ sessionId: 'c1', status: 'needs-you', managed: true, waitingReason: 'permission', hasBackgroundShell: true }];
  const row = host.sessions.get('c1');
  assert.equal(row.status, 'needs-you');
  assert.equal(row.waitingReason, 'permission');
  assert.equal(row.hasBackgroundShell, true);
  assert.equal(row.dormant, false);
  assert.deepEqual(host.sessions.forTask('t1').map((r) => r.status), ['needs-you', null]);
  assert.deepEqual(host.sessions.forTask('other'), []);
});

test('the server core wiring supplies live graph status to extension sessions', () => {
  const src = readFileSync(new URL('../index.js', import.meta.url), 'utf8');
  const binding = src.match(/const extCore = ([\s\S]*?);/)[1];
  const context = {
    ...wiring().core,
    lastGraph: { sessions: [{ sessionId: 'c1', status: 'working', managed: true }] },
  };
  const core = runInNewContext(`(${binding})`, context);
  const host = buildHostApi({ id: 'x', requires: ['sessions:read'], ...wiring({ core }) });
  assert.equal(host.sessions.get('c1').status, 'working');
  context.lastGraph = { sessions: [{ sessionId: 'c1', status: 'idle', managed: false }] };
  assert.equal(host.sessions.list()[0].status, 'idle');
  assert.equal(host.sessions.get('c1').dormant, true);
});

test('sessions:read reports the hosting extension of an off-board card, null for a board card', () => {
  const entries = { c1: { cwd: '/a' }, c2: { cwd: '/b', offBoard: 'jobs' } };
  const host = buildHostApi({ id: 'x', requires: ['sessions:read'], ...wiring({
    core: {
      sessionManager: {
        activeEntries: () => Object.entries(entries).map(([sessionId, e]) => ({ sessionId, ...e })),
        entryFor: (id) => entries[id] ?? null,
      },
      taskStore: { taskFor: () => null },
    },
  }) });
  assert.deepEqual(host.sessions.list().map((r) => [r.sessionId, r.offBoard]), [['c1', null], ['c2', 'jobs']]);
  assert.equal(host.sessions.get('c2').offBoard, 'jobs');
});

test('host.log prefixes the message and keeps an Error its own argument', () => {
  const lines = [];
  const host = buildHostApi({ id: 'x', requires: [], log: (...a) => lines.push(a), ...wiring() });
  const err = new Error('boom');
  host.log('something', err);
  host.log(err);
  assert.deepEqual(lines[0], ['[ext:x] something', err]);
  assert.deepEqual(lines[1], ['[ext:x]', err]);
});

// ---- usage:read ----------------------------------------------------------
// A scanAllDaily result in the shape the scanner produces: one row per transcript
// a card owned, each with per-day bags carrying `usd`, the Codex-estimate slice
// `estimatedUsd` and the per-model split `byModel` (which also carries tokens the
// façade does not hand on).
const tok = { input: 1, output: 1, cacheRead: 0, cacheWrite: 0 };
const day = (usd, estimatedUsd = 0, byModel) => ({ usd, estimatedUsd, ...(byModel && { byModel }) });
const SCAN = { sessions: [
  { file: '/t/a.jsonl', cardId: 'c1', days: {
    '2026-09-01': day(1, 0, { 'claude-opus-4-1': { usd: 1, estimatedUsd: 0, tokens: tok } }),
    '2026-09-02': day(2, 0, {
      'claude-opus-4-1': { usd: 1.5, estimatedUsd: 0, tokens: tok },
      'claude-haiku-4-5': { usd: 0.5, estimatedUsd: 0, tokens: tok },
    }),
  } },
  // A `/clear` left an earlier transcript behind: a second row on the SAME card,
  // one of whose days overlaps the first row's.
  { file: '/t/b.jsonl', cardId: 'c1', days: {
    '2026-09-02': day(1, 0, { 'claude-opus-4-1': { usd: 1, estimatedUsd: 0, tokens: tok } }),
    '2026-09-03': day(3, 0, { 'claude-sonnet-4-5': { usd: 3, estimatedUsd: 0, tokens: tok } }),
  } },
  // A Codex card: the whole bag is estimated.
  { file: null, cardId: 'c2', days: { '2026-09-01': day(0.5, 0.5, { 'gpt-5-codex': { usd: 0.5, estimatedUsd: 0.5, tokens: tok } }) } },
  // A row the scanner could not tie to a card contributes to nobody.
  { file: '/t/z.jsonl', cardId: null, days: { '2026-09-01': day(99) } },
] };

const BY_CARD = [
  { cardId: 'c1', usd: 7, estimatedUsd: 0, days: {
    '2026-09-01': { usd: 1, estimatedUsd: 0, byModel: { 'claude-opus-4-1': { usd: 1, estimatedUsd: 0 } } },
    '2026-09-02': { usd: 3, estimatedUsd: 0, byModel: {
      'claude-opus-4-1': { usd: 2.5, estimatedUsd: 0 },
      'claude-haiku-4-5': { usd: 0.5, estimatedUsd: 0 },
    } },
    '2026-09-03': { usd: 3, estimatedUsd: 0, byModel: { 'claude-sonnet-4-5': { usd: 3, estimatedUsd: 0 } } },
  } },
  { cardId: 'c2', usd: 0.5, estimatedUsd: 0.5, days: {
    '2026-09-01': { usd: 0.5, estimatedUsd: 0.5, byModel: { 'gpt-5-codex': { usd: 0.5, estimatedUsd: 0.5 } } },
  } },
];

test('usdByCard sums every row and day a card owned, keeping the estimate as a dollar slice', () => {
  assert.deepEqual(usdByCard(SCAN), BY_CARD);
  assert.deepEqual(usdByCard(null), []);
  assert.deepEqual(usdByCard({ sessions: [{ cardId: 'c', days: undefined }] }), [{ cardId: 'c', usd: 0, estimatedUsd: 0, days: {} }]);
});

test('usdByCard splits each day by model, merging rows that share a day, and keeps no tokens', () => {
  const [c1] = usdByCard(SCAN);
  const dayTotal = Object.values(c1.days).reduce((sum, d) => sum + d.usd, 0);
  assert.equal(dayTotal, c1.usd, 'the days add up to the card total');
  for (const d of Object.values(c1.days)) {
    const modelTotal = Object.values(d.byModel).reduce((sum, m) => sum + m.usd, 0);
    assert.equal(modelTotal, d.usd, 'each day\'s models add up to the day');
    for (const m of Object.values(d.byModel)) assert.deepEqual(Object.keys(m), ['usd', 'estimatedUsd']);
  }
});

test('usdByCard keeps a day whose bag has no byModel, with an empty model split', () => {
  assert.deepEqual(usdByCard({ sessions: [{ cardId: 'c', days: { '2026-09-01': day(2, 1) } }] }), [
    { cardId: 'c', usd: 2, estimatedUsd: 1, days: { '2026-09-01': { usd: 2, estimatedUsd: 1, byModel: {} } } },
  ]);
});

test('usage.byCard goes THROUGH the shared scan memo and hands back a frozen result', async () => {
  _resetUsageCache();
  try {
    let scans = 0;
    const host = buildHostApi({ id: 'x', requires: ['usage:read'], ...wiring({ scanUsage: async () => { scans += 1; return SCAN; } }) });
    const first = await host.usage.byCard();
    const second = await host.usage.byCard();
    assert.equal(scans, 1, 'two reads inside the TTL are one scan');
    assert.deepEqual(first, BY_CARD);
    assert.deepEqual(second, first);
    assert.ok(Object.isFrozen(first));
    assert.ok(Object.isFrozen(first[0]));
    assert.throws(() => { first[0].usd = 0; }, TypeError);
    assert.ok(Object.isFrozen(first[0].days['2026-09-02'].byModel['claude-opus-4-1']));
    assert.throws(() => { first[0].days['2026-09-02'].byModel['claude-opus-4-1'].usd = 0; }, TypeError);
  } finally {
    _resetUsageCache();
  }
});

test('usage is ABSENT without usage:read, and sessions.bill is ABSENT without sessions:bill', () => {
  const host = buildHostApi({ id: 'x', requires: ['sessions:read'], ...wiring() });
  assert.equal('usage' in host, false);
  assert.equal('bill' in host.sessions, false);
});

// ---- agents:read ---------------------------------------------------------
test('agents is ABSENT without agents:read', () => {
  const host = buildHostApi({ id: 'x', requires: ['sessions:read'], ...wiring() });
  assert.equal('agents' in host, false);
});

test('agents.list() lists every registered agent from the real registry with their capability flags', async () => {
  const host = buildHostApi({ id: 'x', requires: ['agents:read'], ...wiring() });
  const agents = await host.agents.list();
  assert.deepEqual(agents.map((a) => a.id), ['claude', 'codex', 'agy'], 'Gemini CLI, kept only to read old sessions, is not offered');
  const [claude, codex, agy] = agents;
  assert.deepEqual(agy.capabilities, { disallowedTools: false, remoteControl: false, askUserTool: null, sandbox: false, mailWhileWorking: false, headless: true });
  assert.equal(agy.models.find((m) => m.value === 'default').resolved, null);
  assert.equal(agy.models.find((m) => m.value === 'gemini-4-neon').resolved, 'gemini-4-neon');
  assert.equal(claude.label, 'Claude');
  assert.equal(claude.available, true);
  assert.equal(typeof codex.available, 'boolean');
  assert.deepEqual(claude.capabilities, { disallowedTools: true, remoteControl: true, askUserTool: 'AskUserQuestion', sandbox: false, mailWhileWorking: true, headless: true });
  assert.deepEqual(codex.capabilities, { disallowedTools: false, remoteControl: false, askUserTool: null, sandbox: true, mailWhileWorking: false, headless: true });
  const opus = claude.models.find((m) => m.value === 'opus');
  assert.equal(opus.resolved, adapterFor('claude').modelId('opus'));
  assert.match(opus.resolved, /^claude-opus-/);
  assert.equal(opus.default, true);
  assert.deepEqual(opus.efforts, claude.efforts.map((e) => e.value));
  assert.equal(claude.models.find((m) => m.value === 'opusplan').resolved, null, 'opusplan runs two models');
  for (const m of codex.models) assert.equal(m.resolved, m.value, 'a Codex value already is its id');
  for (const a of agents) {
    assert.equal(a.models.filter((m) => m.default).length, 1, `${a.id} has one default`);
    for (const m of a.models) {
      assert.deepEqual(Object.keys(m).sort(), ['autoEffort', 'background', 'default', 'efforts', 'label', 'resolved', 'value']);
      assert.ok(m.autoEffort === null || a.efforts.some((e) => e.value === m.autoEffort), `${a.id}/${m.value} autoEffort`);
    }
  }
});

test('agents.list() marks the Background model, Claude Haiku by default', async () => {
  const host = buildHostApi({ id: 'x', requires: ['agents:read'], ...wiring() });
  const marked = (await host.agents.list()).flatMap((a) => a.models.filter((m) => m.background).map((m) => [a.id, m.value]));
  assert.deepEqual(marked, [['claude', 'haiku']]);
});

test('agents.front() projects the installed-agent MCP front and freezes fresh results', async () => {
  let agents = [
    { id: 'claude', available: true, efforts: [{ value: 'low' }, { value: 'high' }], models: [{ value: 'opus', efforts: ['low', 'high'] }] },
    { id: 'codex', available: true, efforts: [{ value: 'low' }, { value: 'xhigh' }], models: [{ value: 'gpt-6.1-terra', efforts: ['low', 'xhigh'] }, { value: 'gpt-6-luna', efforts: ['low'] }] },
    { id: 'unavailable', available: false, efforts: [], models: [] },
  ];
  const host = buildHostApi({ id: 'x', requires: ['agents:read'], ...wiring({ listAgents: async () => agents }) });
  for (const options of [undefined, { agent: 'claude' }, { maxUsd: 1 }, { minQuality: 60 }, { agent: 'claude', maxUsd: 1 }]) {
    const installed = agents.filter((a) => a.available);
    const { structuredContent: { reviewAgent, providers, ...expected } } = await getModelFrontTool.handler({ deps: { agents: async () => installed } }, options);
    const result = await host.agents.front(options);
    assert.deepEqual(result, expected);
    assert.ok(Object.isFrozen(result.front));
    assert.ok(Object.isFrozen(result.units));
    if (result.front.length) assert.throws(() => { result.front[0].quality = 0; }, TypeError);
  }
  assert.equal((await host.agents.front({ agent: 'claude' })).front.find((p) => p.effort === 'low').onCurve, false);
  agents = [agents[0]];
  assert.equal((await host.agents.front()).front.find((p) => p.effort === 'low').onCurve, true);
  agents = [];
  assert.deepEqual((await host.agents.front()).front, []);
});

test('agents.front() restricts candidates before dominance and curve calculation', async () => {
  const agents = [
    { id: 'claude', available: true, efforts: [{ value: 'low' }, { value: 'high' }], models: [{ value: 'opus' }, { value: 'sonnet' }] },
    { id: 'codex', available: true, efforts: [{ value: 'low' }, { value: 'xhigh' }], models: [{ value: 'gpt-6.2-sol' }, { value: 'gpt-6-luna' }] },
    { id: 'offline', available: false, efforts: [], models: [] },
  ];
  const before = structuredClone(agents);
  const host = buildHostApi({ id: 'x', requires: ['agents:read'], ...wiring({ listAgents: async () => agents }) });
  const all = await host.agents.front();
  assert.equal(all.front.some((p) => p.model === 'sonnet'), false);
  const claude = await host.agents.front({ agents: ['claude'] });
  assert.ok(claude.front.some((p) => p.model === 'sonnet'), 'removing Codex promotes Sonnet');
  assert.ok(claude.front.every((p) => p.agent === 'claude'));
  assert.equal(claude.front.find((p) => p.model === 'opus' && p.effort === 'low').onCurve, true);
  assert.equal((await host.agents.front({ agent: 'claude' })).front.some((p) => p.model === 'opus' && p.effort === 'low'), false, 'filtering after dominance keeps GPT-6.2 Sol low beating it');
  const excluded = await host.agents.front({ excludeModels: ['gpt-6.2-sol', 'gpt-6-luna'] });
  assert.deepEqual(excluded, claude);
  const onlySonnet = await host.agents.front({ agents: ['claude'], excludeModels: ['opus'] });
  assert.ok(onlySonnet.front.length > 0);
  assert.ok(onlySonnet.front.every((p) => p.model === 'sonnet'));
  assert.ok(Object.isFrozen(onlySonnet.front[0]));
  assert.deepEqual((await host.agents.front({ agents: [] })).front, []);
  assert.deepEqual((await host.agents.front({ agents: ['claude'], agent: 'codex' })).front, []);
  assert.deepEqual(await host.agents.front({ agents: ['claude', 'codex', 'claude'], excludeModels: ['unknown'] }), all);
  assert.deepEqual(await host.agents.front(), all, 'restrictions do not persist');
  assert.deepEqual(agents, before, 'the catalog is not mutated');
  const filtered = await host.agents.front({ agents: ['claude'], maxUsd: 2, minQuality: 30 });
  assert.deepEqual(filtered.front, claude.front.filter((p) => p.usd <= 2 && p.quality >= 30));
});

test('agents.front() validates candidate restrictions', async () => {
  const host = buildHostApi({ id: 'x', requires: ['agents:read'], ...wiring({ listAgents: async () => [
    { id: 'claude', available: true, models: [], efforts: [] },
    { id: 'offline', available: false, models: [], efforts: [] },
  ] }) });
  for (const agents of [null, 'claude', {}, [null], [1], ['']]) {
    await assert.rejects(host.agents.front({ agents }), /agents must be an array of non-empty strings/);
  }
  for (const agents of [['missing'], ['offline']]) {
    await assert.rejects(host.agents.front({ agents }), /Unknown or unavailable agent/);
  }
  for (const excludeModels of [null, 'opus', {}, [null], [1], ['']]) {
    await assert.rejects(host.agents.front({ excludeModels }), /excludeModels must be an array of non-empty strings/);
  }
});

test('agents.front() requires agents:read and rejects unavailable agents and invalid filters', async () => {
  const headless = buildHostApi({ id: 'x', requires: ['agents:headless'], ...wiring() });
  assert.equal('front' in headless.agents, false);
  const host = buildHostApi({ id: 'x', requires: ['agents:read'], ...wiring({ listAgents: async () => [] }) });
  await assert.rejects(host.agents.front({ agent: 'missing' }), /Unknown or unavailable agent/);
  for (const maxUsd of [0, -1, NaN, Infinity, '1']) await assert.rejects(host.agents.front({ maxUsd }), /maxUsd/);
  for (const minQuality of [-1, 101, NaN, '1']) await assert.rejects(host.agents.front({ minQuality }), /minQuality/);
});

// ---- agents:headless -----------------------------------------------------
test('agents.headless is ABSENT without agents:headless, and agents:read alone does not bring it', () => {
  assert.equal('agents' in buildHostApi({ id: 'x', requires: ['sessions:read'], ...wiring() }), false);
  const reader = buildHostApi({ id: 'x', requires: ['agents:read'], ...wiring() });
  assert.deepEqual(Object.keys(reader.agents), ['list', 'front']);
  const both = buildHostApi({ id: 'x', requires: ['agents:read', 'agents:headless'], ...wiring() });
  assert.deepEqual(Object.keys(both.agents).sort(), ['front', 'headless', 'list']);
});

test('agents.headless passes only the documented options through and returns a frozen result with an error message', async () => {
  const calls = [];
  const runHeadless = async (o) => { calls.push(o); return { text: null, liveSessionId: 'T-1', agent: 'codex', model: 'm', error: new Error('exit 1') }; };
  const host = buildHostApi({ id: 'x', requires: ['agents:headless'], ...wiring({ runHeadless }) });
  const out = await host.agents.headless({ prompt: 'P', stdin: 'S', agent: 'codex', model: 'm', effort: 'low', timeoutMs: 5, env: { LEAK: '1' }, execFile: () => {} });
  assert.deepEqual(calls, [{ prompt: 'P', stdin: 'S', agent: 'codex', model: 'm', effort: 'low', timeoutMs: 5 }]);
  assert.deepEqual(out, { text: null, liveSessionId: 'T-1', agent: 'codex', model: 'm', error: 'exit 1' });
  assert.ok(Object.isFrozen(out));
  await assert.rejects(host.agents.headless('P'), /agents\.headless: pass \{ prompt/);
});

test('agents.headless rejects a bad call through the real runner without running anything', async () => {
  const host = buildHostApi({ id: 'x', requires: ['agents:headless'], ...wiring() });
  await assert.rejects(host.agents.headless({ prompt: 'P', agent: 'nope' }), /Unknown agent "nope"/);
  await assert.rejects(host.agents.headless({ prompt: 'P', agent: 'claude', model: 'gpt-x' }), /Unknown model "gpt-x"/);
  await assert.rejects(host.agents.headless({ stdin: 'x' }), /prompt must be a non-empty string/);
});

test('agents.list() reads afresh each call and its rows are frozen', async () => {
  let calls = 0;
  const listAgents = async () => { calls += 1; return [{ id: 'fixture', models: [{ value: 'm' }], capabilities: { sandbox: false } }]; };
  const host = buildHostApi({ id: 'x', requires: ['agents:read'], ...wiring({ listAgents }) });
  const first = await host.agents.list();
  await host.agents.list();
  assert.equal(calls, 2);
  assert.ok(Object.isFrozen(first[0].models[0]));
  assert.throws(() => { first[0].capabilities.sandbox = true; }, TypeError);
});

// ---- sessions:bill -------------------------------------------------------
test('sessions.bill forwards both ids to recordPriorLiveSessionId and returns its boolean', () => {
  const calls = [];
  const host = buildHostApi({
    id: 'x',
    requires: ['sessions:bill'],
    ...wiring({ core: { ...wiring().core, sessionManager: { recordPriorLiveSessionId: (sid, live, agent) => { calls.push([sid, live, agent]); return sid === 'c1'; } } } }),
  });
  assert.equal(host.sessions.bill('c1', 'head-1'), true);
  assert.equal(host.sessions.bill('missing', 'head-1'), false);
  assert.equal(host.sessions.bill('c1', 'thread-1', 'codex'), true);
  assert.deepEqual(calls, [['c1', 'head-1', undefined], ['missing', 'head-1', undefined], ['c1', 'thread-1', 'codex']]);
  // Only `bill` on the namespace: no read, wake or spawn rode in with it.
  assert.deepEqual(Object.keys(host.sessions), ['bill']);
});

test('CLIENT_CAPABILITIES is disjoint from CAPABILITIES and builds no façade key', () => {
  for (const c of CLIENT_CAPABILITIES) assert.equal(CAPABILITIES.has(c), false, c);
  const host = buildHostApi({ id: 'demo', requires: ['cards:hideChips'] });
  assert.equal('cards' in host, false);
  assert.deepEqual(Object.keys(host).sort(), [...ALWAYS].sort());
});

test('tasks:read serves the Unassigned id, equal to the core ADHOC constant', async () => {
  const { ADHOC } = await import('../task-store.js');
  const host = buildHostApi({ id: 'x', requires: ['tasks:read'], ...wiring() });
  assert.equal(host.tasks.adhocId, ADHOC);
  assert.equal(host.tasks.adhocId, 'adhoc');
});

test('tasks:archive is its own grant: tasks:write alone has no archive', async () => {
  const calls = [];
  const w = wiring({ archiveTask: async (t) => { calls.push(t); return { archived: true, sessionIds: ['s1'], unclean: false }; } });
  assert.equal('archive' in buildHostApi({ id: 'x', requires: ['tasks:write'], ...w }).tasks, false);
  const host = buildHostApi({ id: 'x', requires: ['tasks:read', 'tasks:archive'], ...w });
  assert.deepEqual(await host.tasks.archive('t_1'), { archived: true, sessionIds: ['s1'], unclean: false });
  assert.deepEqual(calls, ['t_1']);
  assert.equal(typeof host.tasks.list, 'function');
});

// -- memory (provided by the task-memory extension) -------------------------
test('memory.* delegates to the provider while the task-memory extension is active', () => {
  const calls = [];
  const store = { read: (t) => `md:${t}`, hasMemory: (t) => t === 'has', append: (t, x) => calls.push([t, x]) };
  const host = buildHostApi({ id: 'x', requires: ['memory:read', 'memory:append'], ...wiring({ memoryProvider: () => store }) });
  assert.equal(host.memory.read('T1'), 'md:T1');
  assert.equal(host.memory.has('has'), true);
  assert.equal(host.memory.append('T1', 'hello'), true);
  assert.deepEqual(calls, [['T1', 'hello']]);
});

test('memory.* is "not available" — null / false, plus a logged warning — when the extension is disabled', () => {
  const logged = [];
  const host = buildHostApi({ id: 'x', requires: ['memory:read', 'memory:append'], ...wiring({ memoryProvider: () => null, log: (m) => logged.push(m) }) });
  assert.equal(host.memory.read('T1'), null);
  assert.equal(host.memory.has('T1'), false);
  assert.equal(host.memory.append('T1', 'x'), false);
  assert.equal(logged.length, 3);
  assert.match(logged[0], /\[ext:x\] memory\.read: the task-memory extension is not enabled/);
});

test('memory.* follows the provider LIVE: enabling the extension later makes it work without rebuilding the facade', () => {
  let store = null;
  const host = buildHostApi({ id: 'x', requires: ['memory:read'], ...wiring({ memoryProvider: () => store, log: () => {} }) });
  assert.equal(host.memory.read('T1'), null);
  store = { read: () => 'now', hasMemory: () => true };
  assert.equal(host.memory.read('T1'), 'now');
});

// -- events -----------------------------------------------------------------
test('events: on() subscribes under the extension id; emit() is FORCED under ext:<id>: and cannot forge a core event', () => {
  const events = createEventBus();
  const a = buildHostApi({ id: 'a', requires: ['events'], ...wiring({ events }) });
  const b = buildHostApi({ id: 'b', requires: ['events'], ...wiring({ events }) });
  const coreSeen = [];
  const bSeen = [];
  events.on('archive-review:completed', (p) => coreSeen.push(p));
  b.events.on('ext:a:ping', (p) => bSeen.push(p));
  assert.equal(a.events.emit('archive-review:completed', { forged: true }), 0, 'lands under ext:a:..., not the core name');
  assert.deepEqual(coreSeen, []);
  assert.equal(a.events.emit('ping', 1), 1);
  assert.deepEqual(bSeen, [1]);
  assert.throws(() => a.events.emit('', 1), /name must be a non-empty string/);
  assert.throws(() => a.events.on('x', 'nope'), /handler must be a function/);
});

test('events: delivery to an extension stops when it is deactivated (offOwner) or reported inactive', () => {
  const active = new Set(['a', 'b']);
  const events = createEventBus({ isActive: (id) => active.has(id) });
  const a = buildHostApi({ id: 'a', requires: ['events'], ...wiring({ events }) });
  const b = buildHostApi({ id: 'b', requires: ['events'], ...wiring({ events }) });
  const seen = [];
  a.events.on('core:thing', () => seen.push('a'));
  b.events.on('core:thing', () => seen.push('b'));
  events.emit('core:thing');
  assert.deepEqual(seen, ['a', 'b']);
  active.delete('a'); // disabled, even before its subscriptions are dropped
  events.emit('core:thing');
  assert.deepEqual(seen, ['a', 'b', 'b']);
  events.offOwner('b');
  events.emit('core:thing');
  assert.deepEqual(seen, ['a', 'b', 'b']);
});

// -- images (sessions:spawn `images`, images:keep) ---------------------------
import fs from 'node:fs';
import path from 'node:path';
import { STAGED_PASTES_DIR } from '../paste-store.js';

const stagedImage = (name) => {
  fs.mkdirSync(STAGED_PASTES_DIR, { recursive: true });
  fs.writeFileSync(path.join(STAGED_PASTES_DIR, name), 'img');
};

test('spawn images defers the intent, claims the images and hands them to the first-prompt delivery', async () => {
  const name = 'paste-1787651576100-aaaa0001.png';
  stagedImage(name);
  const delivered = [];
  const w = wiring({ deliverFirstPrompt: async (a) => { delivered.push(a); } });
  const seen = [];
  w.core.sessionManager.dispatch = async (o) => { seen.push(o); return { sessionId: 'IMG1', tmux: 'cc_img', cwd: '/a' }; };
  const host = buildHostApi({ id: 'imgx', requires: ['sessions:spawn'], ...w });
  await host.sessions.spawn({ cwd: '/a', intent: 'look at this', images: [name] });
  assert.equal(seen[0].deferIntent, true);
  assert.equal(seen[0].intent, 'look at this');
  assert.equal(delivered.length, 1);
  assert.equal(delivered[0].tmux, 'cc_img');
  assert.equal(delivered[0].text, 'look at this');
  assert.equal(delivered[0].agent, 'claude');
  assert.deepEqual(delivered[0].imagePaths.map((p) => path.basename(p)), [name]);
});

test('spawn without images launches as before and never touches first-prompt delivery', async () => {
  const { seen, host } = spawnWiring();
  await host.sessions.spawn({ cwd: '/a', intent: 'x' });
  assert.equal('deferIntent' in seen.dispatch[0], false);
});

test('spawn refuses bad images before launching anything', async () => {
  const { seen, host } = spawnWiring();
  await assert.rejects(host.sessions.spawn({ images: 'nope' }), /images must be an array/);
  await assert.rejects(host.sessions.spawn({ images: ['/etc/passwd'] }), /staged image names/);
  await assert.rejects(host.sessions.spawn({ images: ['paste-1-deadbeef.png'] }), /not staged or kept/);
  await assert.rejects(host.sessions.spawn({ images: Array(9).fill('paste-1-deadbeef.png') }), /at most 8/);
  assert.equal(seen.dispatch.length, 0);
});

test('images:keep keeps, reads back and removes an extension\'s own copy, and spawn copies from it twice', async () => {
  const name = 'paste-1787651576101-aaaa0002.png';
  stagedImage(name);
  const delivered = [];
  const w = wiring({ deliverFirstPrompt: async (a) => { delivered.push(a); } });
  const host = buildHostApi({ id: 'keeper', requires: ['images:keep', 'sessions:spawn'], ...w });
  assert.equal(host.images.keep(name), true);
  fs.rmSync(path.join(STAGED_PASTES_DIR, name));
  assert.equal(host.images.read(name).mime, 'image/png');
  await host.sessions.spawn({ cwd: '/a', intent: 'one', images: [name] });
  await host.sessions.spawn({ cwd: '/a', intent: 'two', images: [name] });
  assert.equal(delivered.length, 2);
  assert.equal(host.images.remove(name), true);
  assert.equal(host.images.read(name), null);
  assert.equal('images' in buildHostApi({ id: 'y', requires: ['sessions:spawn'], ...wiring() }), false);
});

test('files:view registers paths per extension: allow counts the viewable ones, a sibling cannot open them', async () => {
  const w = wiring();
  const a = buildHostApi({ id: 'a', requires: ['files:view'], ...w });
  const b = buildHostApi({ id: 'b', requires: ['files:view'], ...w });
  assert.equal(a.files.allow(['/x/one.md', '/x/two.txt', 'rel.md']), 1);
  assert.equal(a.files.allow('/x/pic.png'), 1);
  assert.equal(w.extFiles.has('a', '/x/one.md'), true);
  assert.equal(w.extFiles.has('b', '/x/one.md'), false);
  assert.equal((await w.extFiles.open('b', '/x/one.md')).reason, 'not-permitted');
  assert.equal(b.files.forget('/x/one.md'), 0);
  assert.equal(a.files.forget('/x/one.md'), 1);
  assert.equal('files' in buildHostApi({ id: 'y', requires: ['sessions:spawn'], ...wiring() }), false);
});

test('spawn forwards ext to dispatch whole without accepting spawnedBy', async () => {
  const { seen, host } = spawnWiring();
  const ext = { context: { selection: 'secondary' }, other: null };
  await host.sessions.spawn({ cwd: '/repo', intent: 'x', ext, spawnedBy: 'untrusted' });
  assert.deepEqual(seen.dispatch[0].ext, ext);
  assert.equal(Object.hasOwn(seen.dispatch[0], 'spawnedBy'), false);
});

test('spawn refuses malformed ext by name before dispatch', async () => {
  const { seen, host } = spawnWiring();
  for (const ext of ['secondary', [], null, new Date()]) {
    await assert.rejects(host.sessions.spawn({ cwd: '/repo', ext }), /ext must be an object keyed by extension id/);
  }
  for (const value of ['secondary', [], new Date(), 3]) {
    await assert.rejects(host.sessions.spawn({ cwd: '/repo', ext: { context: value } }), /ext\.context must be an object or null/);
  }
  assert.deepEqual(seen.dispatch, []);
});

test('spawn without ext passes no ext key', async () => {
  const { seen, host } = spawnWiring();
  await host.sessions.spawn({ cwd: '/repo' });
  assert.equal(Object.hasOwn(seen.dispatch[0], 'ext'), false);
});

function envWiring(fn) {
  const w = wiring();
  const task = { id: 't1', name: 'Example' };
  w.core.taskStore.taskFor = (sid) => sid === 'c1' ? task : null;
  return { ...w, hostApiFor: (id) => ({ id }), launchContext: async (payload, opts) => {
    const { collectLaunchContext } = await import('../launch-context.js');
    return collectLaunchContext(payload, { ...opts, ext: { hooks: { 'session.launchContext': [{ extId: 'context', fn }] } } });
  } };
}

test('sessions:env returns hook env for both agents and narrows ext for a card or a cardless run', async () => {
  const seen = [];
  const host = buildHostApi({ id: 'launcher', requires: ['sessions:env'], ...envWiring((p) => {
    seen.push(p);
    return { env: { AW_CONTEXT: p.agent }, addDirs: ['/unrelated'] };
  }) });
  for (const agent of ['claude', 'codex']) {
    assert.deepEqual(await host.sessions.launchEnv({ agent, sessionId: 'c1', ext: { context: { selection: 'secondary' }, other: { hidden: true } } }), { env: { AW_CONTEXT: agent } });
  }
  assert.deepEqual(seen[0], { sid: 'c1', task: { id: 't1', name: 'Example' }, agent: 'claude', grantPaths: 'symlink', runtime: 'local', reason: 'headless', ext: { selection: 'secondary' }, host: { id: 'context' } });
  assert.deepEqual(await host.sessions.launchEnv(), { env: { AW_CONTEXT: 'claude' } });
  assert.equal(seen[2].sid, null);
  assert.equal(seen[2].task, null);
  assert.equal(seen[2].ext, null);
  await host.sessions.launchEnv({ ext: { context: { selection: 'cardless' } } });
  assert.deepEqual(seen[3].ext, { selection: 'cardless' });
  assert.equal('sessions' in buildHostApi({ id: 'none', ...wiring() }), false);
});

test('sessions:env returns secretEnv merged into env, for the caller to hand its child process in-process', async () => {
  const host = buildHostApi({ id: 'launcher', requires: ['sessions:env'], ...envWiring(() => ({ env: { AW_PLAIN: 'p', SHARED: 'plain' }, secretEnv: { ACME_TOKEN: 'fixture-secret', SHARED: 'secret' } })) });
  assert.deepEqual(await host.sessions.launchEnv({ sessionId: 'c1' }), { env: { AW_PLAIN: 'p', ACME_TOKEN: 'fixture-secret', SHARED: 'secret' } });
});

test('sessions:env rejects a launch refusal with its reason', async () => {
  const host = buildHostApi({ id: 'launcher', requires: ['sessions:env'], ...envWiring(() => ({ refuse: 'context unavailable' })) });
  await assert.rejects(host.sessions.launchEnv({ sessionId: 'c1' }), /context unavailable/);
});

test('sessions:env rejects malformed agent, sessionId and ext by name before collecting hooks', async () => {
  let calls = 0;
  const host = buildHostApi({ id: 'launcher', requires: ['sessions:env'], ...envWiring(() => { calls++; }) });
  for (const agent of ['unknown', '', null, 7]) await assert.rejects(host.sessions.launchEnv({ agent }), /agent must name a registered provider/);
  for (const sessionId of [7, [], {}]) await assert.rejects(host.sessions.launchEnv({ sessionId }), /sessionId must be a string or null/);
  await assert.rejects(host.sessions.launchEnv({ ext: 'bad' }), /ext must be an object keyed by extension id/);
  await assert.rejects(host.sessions.launchEnv({ ext: { context: 7 } }), /ext\.context must be an object or null/);
  assert.equal(calls, 0);
});

test('terminals.create namespaces key to the extension and reads the origin from the handler context', async () => {
  const calls = [];
  const host = buildHostApi({ id: 'logins', requires: ['terminals:create'], ...wiring({ extTerminals: { create: async (opts, ctx) => { calls.push({ opts, ctx }); return { terminalId: 't_1', reused: false }; } } }) });
  const send = () => {};
  await runWithOrigin(send, () => host.terminals.create({ cwd: '/a', command: 'echo', presentation: 'dialog', title: 'Log in', key: 'login:a' }));
  await host.terminals.create({ cwd: '/a' });
  assert.deepEqual(calls[0].opts, { cwd: '/a', command: 'echo', presentation: 'dialog', title: 'Log in', key: 'logins:login:a' });
  assert.deepEqual(calls[0].ctx, { origin: send, owner: 'logins' });
  assert.deepEqual(calls[1].opts, { cwd: '/a' });
  assert.equal(calls[1].ctx.origin, null);
});

test('terminals.create refuses malformed presentation, title and key, and a dialog with no key, by name', async () => {
  let calls = 0;
  const host = buildHostApi({ id: 'x', requires: ['terminals:create'], ...wiring({ extTerminals: { create: async () => { calls++; } } }) });
  await assert.rejects(host.terminals.create({ presentation: 'modal' }), /terminals\.create: presentation must be one of sidebar, dialog/);
  await assert.rejects(host.terminals.create({ title: 7 }), /title must be a string/);
  await assert.rejects(host.terminals.create({ title: 'x'.repeat(121) }), /title must be a string/);
  for (const key of ['', 7, 'k'.repeat(201)]) await assert.rejects(host.terminals.create({ key }), /key must be a non-empty string/);
  await assert.rejects(host.terminals.create({ presentation: 'dialog' }), /a dialog needs a key/);
  assert.equal(calls, 0);
});

test('terminals.alive asks only about the calling extension\'s own terminals', async () => {
  const asked = [];
  const host = buildHostApi({ id: 'logins', requires: ['terminals:create'], ...wiring({ extTerminals: { create: async () => {}, alive: async (tid, owner) => { asked.push([tid, owner]); return true; } } }) });
  assert.equal(await host.terminals.alive('t_1'), true);
  assert.equal(await host.terminals.alive(7), false);
  assert.deepEqual(asked, [['t_1', 'logins']]);
});

test('host spawn Remote Control refuses unknown agents and missing capability before dispatch or assignment', async () => {
  const { seen, host } = spawnWiring();
  await assert.rejects(() => host.sessions.spawn({ agent: 'future-agent', remoteControl: { name: 'Phone' } }), /future-agent.*does not support Remote Control/);
  const adapter = adapterFor('claude');
  const prev = adapter.supportsRemoteControl;
  delete adapter.supportsRemoteControl;
  try {
    await assert.rejects(() => host.sessions.spawn({ remoteControl: { name: 'Phone' } }), /claude.*does not support Remote Control/);
    assert.deepEqual(seen, { dispatch: [], assigned: [], autoFix: [] });
  } finally {
    adapter.supportsRemoteControl = prev;
  }
});

// ---- telemetry:emit (1.72.0) ------------------------------------------------
test('host.telemetry is ABSENT without telemetry:emit, and offers no way to name a destination', () => {
  assert.equal('telemetry' in buildHostApi({ id: 'x', requires: [], ...wiring() }), false);
  const emitOnly = buildHostApi({ id: 'x', requires: ['telemetry:emit'], ...wiring() });
  assert.deepEqual(Object.keys(emitOnly.telemetry).sort(), ['emit', 'model', 'on', 'ref', 'repo']);
});

test('telemetry.emit forces the caller\'s own id as the emitter, so no extension can emit as another', () => {
  const calls = [];
  const telemetry = {
    on: () => true,
    emit: (...args) => { calls.push(args); return true; },
    ref: (k, v) => `${k}:${v}`,
    repo: (r) => r,
    model: (m) => m,
  };
  const host = buildHostApi({ id: 'jobs', requires: ['telemetry:emit'], ...wiring({ telemetry }) });
  assert.equal(host.telemetry.emit('step.ended', { n: 1 }), true);
  assert.deepEqual(calls, [['jobs', 'step.ended', { n: 1 }]]);
  assert.equal(host.telemetry.emit.length, 2, 'there is no emitter argument to pass');
});

test('without core telemetry wired, host.telemetry is inert', () => {
  const host = buildHostApi({ id: 'x', requires: ['telemetry:emit'], ...wiring() });
  assert.equal(host.telemetry.on(), false);
  assert.equal(host.telemetry.emit('a', {}), false);
});

test('a ^1 manifest boots on the v1 shim and its host.version says so; a ^2 one gets the current version', () => {
  assert.equal(buildHostApi({ id: 'old-ext', range: '^1.15.0' }).version, '1.96.0');
  assert.equal(buildHostApi({ id: 'old-ext', range: '^1.15.0', boardApi: '^1.74.0' }).version, '1.96.0');
  assert.equal(buildHostApi({ id: 'new-ext', range: '^2.0.0', boardApi: '^2.0.0' }).version, HOST_API_VERSION);
  assert.equal(buildHostApi({ id: 'any-ext' }).version, HOST_API_VERSION);
  assert.throws(() => buildHostApi({ id: 'too-new', range: '^1.97.0' }), /needs host API \^1\.97\.0, this server serves 2\.10\.0/);
});

test('spawn validates Codex approvalPolicy and forwards only the approval selection', async () => {
  const { seen, host } = spawnWiring();
  for (const approvalPolicy of ['on-request', 'never']) {
    await host.sessions.spawn({ agent: 'codex', approvalPolicy });
    assert.equal(seen.dispatch.at(-1).approvalPolicy, approvalPolicy);
    assert.equal('codexPolicy' in seen.dispatch.at(-1), false);
  }
  await host.sessions.spawn({ agent: 'codex' });
  assert.equal('codexPolicy' in seen.dispatch.at(-1), false);
  for (const approvalPolicy of ['untrusted', 'on-failure', '', null, 42, {}]) {
    await assert.rejects(() => host.sessions.spawn({ agent: 'codex', approvalPolicy }), /approvalPolicy.*on-request.*never/);
  }
  for (const agent of [undefined, 'claude', 'gemini']) {
    await assert.rejects(() => host.sessions.spawn({ agent, approvalPolicy: 'never' }), /approvalPolicy.*Codex/);
  }
  assert.equal(seen.dispatch.length, 3);
});

test('mail:read lists sender and time metadata without exposing message text', () => {
  const mailStore = new MailboxStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-host-mail-')), 'mail.json'));
  mailStore.append('recipient', { from: 'sender', body: 'private message' }, 123);
  const host = buildHostApi({ id: 'x', requires: ['mail:read'], ...wiring({ mailStore }) });
  const listed = host.mail.list('recipient');
  assert.equal(listed.length, 1);
  assert.equal(listed[0].from, 'sender');
  assert.equal(listed[0].at, 123);
  assert.equal(listed[0].type, 'action');
  assert.equal('body' in listed[0], false);
  assert.equal('excerpt' in listed[0], false);
  assert.deepEqual(Object.keys(host.mail).sort(), ['list', 'unread']);
  assert.equal(mailStore.drain('recipient')[0].body, 'private message');
});


test('an extension can read only its own live install receipt', () => {
  let installedSha = 'b'.repeat(40);
  const runningSha = 'a'.repeat(40);
  const asked = [];
  const host = buildHostApi({ id: 'x', ...wiring(), readExtensionReceipt: (id) => { asked.push(id); return { installedSha, runningSha, restartPending: installedSha !== runningSha }; } });
  assert.deepEqual(host.extension.receipt('other'), { installedSha, runningSha, restartPending: true });
  installedSha = runningSha;
  assert.equal(host.extension.receipt().restartPending, false);
  assert.deepEqual(asked, ['x', 'x']);
  const receipt = host.extension.receipt();
  receipt.runningSha = 'changed';
  assert.equal(host.extension.receipt().runningSha, runningSha);
});

test('schema:zod serves the core zod instance only when declared', () => {
  assert.equal(buildHostApi({ id: 'x' }).schema, undefined);
  const host = buildHostApi({ id: 'x', requires: ['schema:zod'], range: '^2.1.0' });
  assert.equal(host.schema.z, z);
  assert.ok(Object.isFrozen(host.schema));
  const schema = host.schema.z.object({ name: host.schema.z.string() });
  assert.equal(schema instanceof z.ZodObject, true);
  assert.equal(z.toJSONSchema(schema).properties.name.type, 'string');
  assert.deepEqual(schema.parse({ name: 'example' }), { name: 'example' });
});

// ---- agents:headless-tool --------------------------------------------------
test('agents.headlessTool runs only a tool this manifest declared, with its declared source and its own id', async () => {
  const asked = [];
  const runHeadlessTool = async (opts) => { asked.push(opts); return { text: 'DONE', liveSessionId: 'L', agent: 'claude', model: 'haiku', error: null, toolCalls: [{ input: { a: 1 }, output: 'ok', isError: false }], usage: { input_tokens: 1 }, costUsd: 0.1 }; };
  const headlessTools = [{ tool: 'mcp__s__send', source: 'claudeai' }];
  const host = buildHostApi({ id: 'slack', requires: ['agents:headless-tool'], headlessTools, ...wiring({ runHeadlessTool }) });
  const out = await host.agents.headlessTool({ tool: 'mcp__s__send', prompt: 'P', stdin: 'S', effort: 'low', timeoutMs: 5, maxTurns: 2, profile: { configDir: '/p' }, callerId: 'forged', source: 'user' });
  assert.deepEqual(asked[0], { tool: 'mcp__s__send', source: 'claudeai', callerId: 'slack', prompt: 'P', stdin: 'S', effort: 'low', timeoutMs: 5, maxTurns: 2, profile: { configDir: '/p' } });
  assert.ok(Object.isFrozen(out) && Object.isFrozen(out.toolCalls) && Object.isFrozen(out.toolCalls[0]));
  assert.equal(out.text, 'DONE');
  await assert.rejects(host.agents.headlessTool({ tool: 'mcp__s__other', prompt: 'P' }), /not one of this extension's headlessTools/);
  await assert.rejects(host.agents.headlessTool('P'), /agents\.headlessTool: pass \{ tool, prompt/);
  assert.equal(asked.length, 1);
  assert.equal(buildHostApi({ id: 'x', requires: ['agents:headless'], ...wiring() }).agents.headlessTool, undefined);
});

test('agents.headlessTool turns a run error into a message string', async () => {
  const runHeadlessTool = async () => ({ text: null, liveSessionId: 'L', agent: 'claude', model: 'haiku', error: new Error('boom'), toolCalls: [], usage: null, costUsd: null });
  const host = buildHostApi({ id: 'slack', requires: ['agents:headless-tool'], headlessTools: [{ tool: 't' }], ...wiring({ runHeadlessTool }) });
  assert.equal((await host.agents.headlessTool({ tool: 't', prompt: 'P' })).error, 'boom');
});

// ---- operations:run ----------------------------------------------------------
test('operations.run admits work through the restart barrier under the extension\'s own label', async () => {
  const barrier = createRestartBarrier({ exit: () => {} });
  const host = buildHostApi({ id: 'slack', requires: ['operations:run'], ...wiring({ restartBarrier: barrier, extActive: () => true }) });
  let release;
  const work = host.operations.run('send draft', () => new Promise((r) => { release = r; }));
  assert.deepEqual(barrier.outstanding().map((o) => o.label), ['ext:slack:send draft']);
  assert.equal(host.operations.accepting(), true);
  release('sent');
  assert.equal(await work, 'sent');
  assert.equal(barrier.inFlight(), 0);
  await assert.rejects(host.operations.run('boom', async () => { throw new Error('x'); }), /x/);
  assert.equal(barrier.inFlight(), 0);
  await assert.rejects(host.operations.run('', () => 1), /label must be/);
  await assert.rejects(host.operations.run('ok', 'nope'), /fn must be a function/);
});

test('operations.run refuses new work while draining and once the extension is inactive', async () => {
  const barrier = createRestartBarrier({ exit: () => {}, timeoutMs: 50 });
  let active = true;
  const host = buildHostApi({ id: 'slack', requires: ['operations:run'], ...wiring({ restartBarrier: barrier, extActive: () => active }) });
  let release;
  const held = host.operations.run('held', () => new Promise((r) => { release = r; }));
  const drain = barrier.request('test');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(host.operations.accepting(), false);
  await assert.rejects(host.operations.run('late', () => 1), (err) => err.code === 'restarting');
  release();
  await held;
  await drain;
  active = false;
  const idle = createRestartBarrier({ exit: () => {} });
  const off = buildHostApi({ id: 'slack', requires: ['operations:run'], ...wiring({ restartBarrier: idle, extActive: () => active }) });
  assert.equal(off.operations.accepting(), false);
  await assert.rejects(off.operations.run('x', () => 1), /slack is not active/);
});
