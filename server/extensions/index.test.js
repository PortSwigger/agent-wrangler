import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  hookPayloadFor,
  BUILTIN, RESERVED_GRAPH_KEYS, SESSION_HOOKS, CAPABILITIES, DISPATCH_FIELDS,
  validateManifest, assertGraphKeys, loadExtensions, getExtensions, extensionsForGraph,
  createSkillGate, createCodexPolicyResolver, createToolFilter, createTaskDeleteNotifier, quarantineExtension, registerExtension, unregisterExtension,
  primeExtensions, extensionsPrimed, _resetExtensionsForTests, themeSources, enabledHolds, BOARD_WASM_WORKER,
} from './index.js';
import { FORBIDDEN_IMPORTS } from './external.js';
import { MAX_TEXT_LENGTH, MAX_TEXTAREA_LENGTH, MAX_PATTERN_LENGTH } from './setting-constraints.js';
import { TOOLS } from '../mcp/tools/index.js';
import { CONTROL_HANDLERS } from '../control/handlers/index.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));

function manifest(overrides = {}) {
  return {
    id: 'fake',
    label: 'Fake extension',
    help: 'Does fake things.',
    defaultEnabled: true,
    dir: path.join(HERE, 'fake'),
    stores: { fake: () => ({ snapshot: () => ({ n: 1 }) }) },
    handlers: [{ type: 'fake-do', handler() {} }],
    tools: [{ name: 'fake_tool', handler() {} }],
    skills: ['mail'],
    graph: ({ host }) => ({ fakes: host.stores.fake.snapshot() }),
    session: { onPurge() {} },
    ...overrides,
  };
}

// A rejected manifest QUARANTINES rather than throwing (loadExtensions' failure
// posture), so every expectation below is on the entry's reason rather than on a
// thrown error. The `Extension <id>: ` prefix is reconstructed here because the
// loader strips it for display on the settings row.
function rejects(ext, re, opts) {
  const out = loadExtensions({ cfg: {}, builtin: [ext], ...opts });
  const entry = out.list.at(-1);
  assert.ok(entry?.quarantine, `expected a quarantine reason, got ${JSON.stringify(entry)}`);
  assert.match(`Extension ${entry.id}: ${entry.quarantine}`, re);
  assert.equal(entry.enabled, false, 'a quarantined extension is never enabled');
  return out;
}

test('validation failures quarantine the extension, naming it in the reason', () => {
  rejects(manifest({ id: undefined }), /Extension <no id>: id must match/);
  rejects(manifest({ id: 'Bad_Id' }), /Extension Bad_Id: id must match/);
  rejects(manifest({ tools: [{ handler() {} }] }), /Extension fake: tools\[0\] has no name/);
  rejects(manifest({ tools: [{ name: 'x' }] }), /Extension fake: tool x has no handler/);
  rejects(manifest({ handlers: [{ handler() {} }] }), /Extension fake: handlers\[0\] has no type/);
  rejects(manifest({ sweeps: [{ id: 's', everyMs: 0, run() {} }] }), /Extension fake: sweep s everyMs must be a positive finite number/);
  rejects(manifest({ sweeps: [{ id: 's', everyMs: Infinity, run() {} }] }), /everyMs must be a positive finite number/);
  rejects(manifest({ session: { onArchived() {} } }), /Extension fake: unknown session hook "onArchived"/);
  rejects(manifest({ session: { onPurge: true } }), /Extension fake: session.onPurge must be a function/);
  rejects(manifest({ stores: { x: 42 } }), /Extension fake: stores.x must be a factory function/);
  rejects(manifest({ graph: 'nope' }), /Extension fake: graph must be a function/);
  rejects(manifest({ label: '' }), /Extension fake: label/);
});

// Collisions quarantine the SECOND claimant, which is how a builtin wins every
// tie against an appended external one by construction (loadExtensions' order
// comment) — so each case also asserts the first extension survived intact.
test('duplicate ids, tool names and handler types quarantine the second claimant, never the first', () => {
  function collides(second, re) {
    const out = loadExtensions({ cfg: {}, builtin: [manifest(), second] });
    assert.match(`Extension ${out.list[1].id}: ${out.list[1].quarantine}`, re);
    assert.equal(out.list[0].quarantine, null, 'the first extension is untouched');
    assert.deepEqual(out.tools.map((t) => t.name), ['fake_tool']);
    assert.deepEqual(out.handlers.map((h) => h.type), ['fake-do']);
    assert.deepEqual(Object.keys(out.stores), ['fake']);
  }
  collides(manifest(), /Extension fake: duplicate extension id/);
  collides(manifest({ id: 'other', handlers: [], stores: {} }), /Extension other: tool name "fake_tool" is already registered/);
  collides(manifest({ id: 'other', tools: [], stores: {} }), /Extension other: handler type "fake-do" is already registered/);
  collides(manifest({ id: 'other', tools: [], handlers: [] }), /Extension other: store name "fake" is already registered/);
  // A manifest that collides only on its SECOND tool registers neither: the
  // whole entry is staged before anything is committed.
  const partial = loadExtensions({ cfg: {}, builtin: [manifest({ id: 'other', handlers: [], stores: {}, tools: [{ name: 'other_tool', handler() {} }, { name: 'list_sessions', handler() {} }] })], coreToolNames: TOOLS.map((t) => t.name) });
  assert.match(partial.list[0].quarantine, /tool name "list_sessions"/);
  assert.deepEqual(partial.tools, []);
  assert.deepEqual(partial.allowedToolNames, []);
  rejects(manifest({ tools: [{ name: 'list_sessions', handler() {} }] }), /tool name "list_sessions" is already registered/, { coreToolNames: TOOLS.map((t) => t.name) });
  rejects(manifest({ handlers: [{ type: 'dispatch', handler() {} }] }), /handler type "dispatch" is already registered/, { coreHandlerTypes: CONTROL_HANDLERS.map((h) => h.type) });
  // A DISABLED extension's names are not claimed — it registers nothing.
  const out = loadExtensions({ cfg: { extensions: { fake: false } }, builtin: [manifest(), manifest({ id: 'other', stores: {} })] });
  assert.deepEqual(out.tools.map((t) => t.name), ['fake_tool']);
});

test('client paths must resolve inside the manifest dir\'s public/ subdir', () => {
  rejects(manifest({ client: '../index.js' }), /Extension fake: client "\.\.\/index\.js" must resolve inside .*fake\/public/);
  rejects(manifest({ client: 'index.js' }), /must resolve inside/);
  rejects(manifest({ client: '/etc/passwd' }), /must resolve inside/);
  rejects(manifest({ client: 'public/../store.js' }), /must resolve inside/);
  rejects(manifest({ client: 'public/index.js', dir: undefined }), /client requires the manifest to export its absolute `dir`/);
  rejects(manifest({ client: 'public/index.js', dir: 'relative/dir' }), /absolute `dir`/);
  assert.ok(validateManifest(manifest({ client: 'public/index.js' })));
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ client: 'public/index.js' })] });
  assert.deepEqual(out.clientManifest, [{ id: 'fake', client: '/ext/fake/index.js', handlerTypes: ['fake-do'] }]);
  assert.deepEqual(out.dirs, { fake: path.join(HERE, 'fake') });
});

test('a manifest without `client` contributes nothing to clientManifest', () => {
  assert.deepEqual(loadExtensions({ cfg: {}, builtin: [manifest()] }).clientManifest, []);
});

test('enabled filtering: a disabled extension is listed but contributes nothing except its disabledSkillIds', () => {
  const out = loadExtensions({ cfg: { extensions: { fake: false } }, builtin: [manifest({ client: 'public/index.js', sweeps: [{ id: 's', everyMs: 1000, run() {} }] })] });
  assert.deepEqual(out.list, [{
    id: 'fake', label: 'Fake extension', help: 'Does fake things.', defaultEnabled: true, enabled: false,
    description: '', author: '', homepage: '',
    requires: [], range: null, storeNames: ['fake'], settings: [], skills: ['mail'], handlerTypes: [],
    hideDispatchField: [], keybindings: [], runtimes: [], external: false, dir: path.join(HERE, 'fake'), provenance: null, earlyAdopterBranch: null,
    telemetry: { events: null }, version: null, boardApi: null, toolPolicy: false, headlessTools: [], quarantine: null,
  }], 'a disabled extension still reports its facade inputs, but claims no handler types');
  assert.deepEqual(out.tools, []);
  assert.deepEqual(out.allowedToolNames, []);
  assert.deepEqual(out.handlers, []);
  assert.deepEqual(out.skillIds, []);
  assert.deepEqual(out.disabledSkillIds, ['mail']);
  assert.deepEqual(out.graphContributors, []);
  assert.deepEqual(out.clientManifest, []);
  assert.deepEqual(out.sweeps, []);
  assert.deepEqual(out.stores, {});
  for (const k of SESSION_HOOKS) assert.deepEqual(out.sessionHooks[k], []);
});

test('enabled: every channel is populated, allowedToolNames is derived from tools, defaultEnabled wins absent config', () => {
  const m = manifest({ defaultEnabled: false });
  assert.equal(loadExtensions({ cfg: {}, builtin: [m] }).list[0].enabled, false);
  const out = loadExtensions({ cfg: { extensions: { fake: true } }, builtin: [m] });
  assert.equal(out.list[0].enabled, true);
  assert.deepEqual(out.allowedToolNames, out.tools.map((t) => t.name));
  assert.deepEqual(out.handlers.map((h) => h.type), ['fake-do']);
  assert.deepEqual(out.skillIds, ['mail']);
  assert.deepEqual(out.disabledSkillIds, []);
  assert.equal(out.graphContributors.length, 1);
  assert.equal(out.graphContributors[0].id, 'fake');
  const stores = Object.fromEntries(Object.entries(out.stores).map(([k, f]) => [k, f()]));
  assert.deepEqual(out.graphContributors[0].contribute({ host: { stores } }), { fakes: { n: 1 } });
  assert.equal(out.sessionHooks.onPurge.length, 1);
  assert.deepEqual(out.sessionHooks.onArchive, []);
});

test('assertGraphKeys refuses a reserved core graph key and a non-object contribution', () => {
  assertGraphKeys('fake', { fakes: 1 });
  for (const k of ['sessions', 'tasks', 'schedules', 'history', 'extensions', 'missingExtensionFiles']) {
    assert.ok(RESERVED_GRAPH_KEYS.has(k));
    assert.throws(() => assertGraphKeys('fake', { [k]: 1 }), new RegExp(`Extension fake: graph key "${k}" is reserved`));
  }
  assert.throws(() => assertGraphKeys('fake', null), /must return an object/);
});

// --- invariants over the REAL builtin set ---

// BUILTIN is the shipped set, one `server/extensions/builtin/<id>/` directory
// each. These invariants run over whatever is registered, so a new builtin is
// covered by adding it to the array and nothing else. The set is allowed to be
// empty (nothing asserts a count), but a directory present under builtin/ that
// is not registered is a forgotten row, which the last assertion catches.
test('BUILTIN: every entry loads clean from its own builtin/<id> directory, enabled per defaultEnabled', () => {
  const out = loadExtensions({ cfg: {}, builtin: BUILTIN });
  assert.equal(out.list.length, BUILTIN.length);
  for (const e of out.list) {
    assert.equal(e.quarantine, null, `${e.id} quarantined: ${e.quarantine}`);
    assert.equal(e.external, false);
    assert.equal(e.enabled, e.defaultEnabled);
  }
  for (const ext of BUILTIN) {
    assert.equal(ext.dir, path.join(HERE, 'builtin', ext.id), `${ext.id} must live in builtin/${ext.id}`);
  }
  const ids = BUILTIN.map((e) => e.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('BUILTIN: every directory under builtin/ is registered', () => {
  const root = path.join(HERE, 'builtin');
  const dirs = fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];
  assert.deepEqual([...dirs].sort(), BUILTIN.map((e) => e.id).sort());
});

// The real builtin set. Asserted by id so a stray extra manifest (which would
// register tools and handlers on every install) is noticed, and so the
// invariants below never quietly pass over an empty list.
test('BUILTIN: the shipped set is exactly adversarial-review, checklist, jira, needsyou, sounds, task-memory, themes and todos', () => {
  assert.deepEqual(BUILTIN.map((e) => e.id).sort(), ['adversarial-review', 'checklist', 'jira', 'needsyou', 'sounds', 'task-memory', 'themes', 'todos']);
});

const ownedBy = (id, xs) => xs.filter((x) => x.extId === id);

test('BUILTIN: the checklist manifest loads, enabled by default, contributing its parts', () => {
  const out = loadExtensions({ cfg: {}, builtin: BUILTIN.filter((e) => e.id === 'checklist') });
  const entry = out.list.find((e) => e.id === 'checklist');
  assert.equal(entry.quarantine, null);
  assert.equal(entry.enabled, true);
  assert.deepEqual(ownedBy('checklist', out.tools).map((t) => t.name).sort(), ['add_checklist_item', 'list_checklist', 'remove_checklist_item', 'update_checklist_item']);
  assert.deepEqual(out.handlers.map((h) => h.type).sort(), ['checklist-add', 'checklist-remove', 'checklist-reorder', 'checklist-update']);
  assert.ok(out.skillIds.includes('checklist'));
  assert.deepEqual(Object.keys(out.stores), ['checklist']);
  assert.equal(out.graphContributors.length, 1);
  assert.equal(out.sessionHooks.onPurge.length, 1);
  assert.deepEqual(out.clientManifest.map((c) => [c.id, c.client, c.styles]), [['checklist', '/ext/checklist/index.js', '/ext/checklist/styles.css']]);
  assert.deepEqual(entry.requires, ['board:rebuild']);
});

test('BUILTIN: switching checklist off unregisters every contribution', () => {
  const out = loadExtensions({ cfg: { extensions: { checklist: false } }, builtin: BUILTIN.filter((e) => e.id === 'checklist') });
  assert.equal(out.list[0].enabled, false);
  assert.deepEqual(out.tools, []);
  assert.deepEqual(out.handlers, []);
  assert.equal(out.skillIds.includes('checklist'), false);
  assert.deepEqual(out.disabledSkillIds, ['checklist']);
  assert.deepEqual(out.clientManifest, []);
  assert.deepEqual(out.stores, {});
});

test('BUILTIN: the adversarial-review manifest loads, enabled by default, contributing its parts', () => {
  const out = loadExtensions({ cfg: {}, builtin: BUILTIN, coreToolNames: TOOLS.map((t) => t.name), coreHandlerTypes: CONTROL_HANDLERS.map((h) => h.type) });
  const entry = out.list.find((e) => e.id === 'adversarial-review');
  assert.deepEqual([entry.enabled, entry.quarantine ?? null, entry.external ?? false], [true, null, false]);
  assert.deepEqual(ownedBy('adversarial-review', out.tools).map((t) => t.name), ['adversarial_review_process']);
  assert.ok(out.skillIds.includes('adversarial-pr-review'));
  assert.deepEqual(entry.settings.map((s) => [s.key, s.type]), [['process', 'textarea']]);
});

test('BUILTIN: task-memory registers its handlers, store, hooks and client when enabled', () => {
  assert.ok(BUILTIN.some((e) => e.id === 'task-memory'));
  const out = loadExtensions({ cfg: {}, builtin: BUILTIN });
  const tm = out.list.find((e) => e.id === 'task-memory');
  assert.deepEqual([tm.enabled, tm.quarantine], [true, null]);
  assert.ok(['get-memory', 'set-memory'].every((t) => out.handlers.some((h) => h.type === t)));
  assert.ok(out.skillIds.includes('task-memory'));
  assert.ok(!out.disabledSkillIds.includes('task-memory'));
  assert.ok('taskMemory' in out.stores);
  assert.deepEqual(out.hooks['session.launchContext'].map((h) => h.extId), ['task-memory']);
  assert.ok(out.taskDeleteHooks.some((h) => h.id === 'task-memory'));
  assert.ok(out.sessionHooks.onPurge.some((h) => h.extId === 'task-memory'));
  assert.deepEqual(out.clientManifest.filter((c) => c.id === 'task-memory').map((c) => [c.id, c.client, c.styles]), [['task-memory', '/ext/task-memory/index.js', '/ext/task-memory/styles.css']]);
});

test('BUILTIN: disabling task-memory in config contributes nothing and suppresses its skill', () => {
  const out = loadExtensions({ cfg: { extensions: { 'task-memory': false } }, builtin: BUILTIN });
  assert.equal(out.list.find((e) => e.id === 'task-memory').enabled, false);
  assert.deepEqual(out.handlers.map((h) => h.type).filter((t) => /memory/.test(t)), []);
  assert.equal(out.stores.taskMemory, undefined);
  assert.deepEqual(out.hooks['session.launchContext'], []);
  assert.deepEqual(out.taskDeleteHooks.filter((h) => h.id === 'task-memory'), [], 'a disabled extension is not told about a deleted task');
  assert.deepEqual(out.sessionHooks.onPurge.filter((h) => h.extId === 'task-memory'), []);
  assert.deepEqual(out.clientManifest.filter((c) => c.id === 'task-memory'), []);
  assert.ok(!out.skillIds.includes('task-memory'));
  assert.ok(out.disabledSkillIds.includes('task-memory'));
});

test('BUILTIN: no collisions with the core tool/handler registries, and every graph key is unreserved', () => {
  const out = loadExtensions({ cfg: {}, builtin: BUILTIN, coreToolNames: TOOLS.map((t) => t.name), coreHandlerTypes: CONTROL_HANDLERS.map((h) => h.type) });
  const types = out.handlers.map((h) => h.type);
  assert.equal(new Set(types).size, types.length);
  const stores = Object.fromEntries(Object.entries(out.stores).map(([k, f]) => [k, f({ id: k, settings: {}, log() {} })]));
  const host = { stores, tasks: { adhocId: 'adhoc', list: () => [], get: () => null } };
  for (const { id, contribute } of out.graphContributors) assertGraphKeys(id, contribute({ host, graph: {} }));
});

test('hooks: validated by name and type; unknown hook, non-function, bad lifecycle all fail', () => {
  assert.ok(validateManifest(manifest({ hooks: { 'session.launchContext': () => ({}) } })));
  assert.throws(() => validateManifest(manifest({ hooks: { 'session.nope': () => {} } })), /unknown hook "session.nope"/);
  assert.throws(() => validateManifest(manifest({ hooks: { 'session.launchContext': 1 } })), /must be a function/);
  assert.throws(() => validateManifest(manifest({ activate: 'x' })), /activate must be a function/);
  assert.throws(() => validateManifest(manifest({ deactivate: {} })), /deactivate must be a function/);
  assert.ok(validateManifest(manifest({ activate() {}, deactivate() {}, onTaskDelete() {} })));
});

test('hooks: staged per extension and released by unregisterExtension', () => {
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ hooks: { 'session.launchContext': () => ({}) }, onTaskDelete() {} })] });
  assert.equal(loaded.hooks['session.launchContext'].length, 1);
  assert.equal(loaded.taskDeleteHooks.length, 1);
  unregisterExtension(loaded, 'fake');
  assert.equal(loaded.hooks['session.launchContext'].length, 0);
  assert.equal(loaded.taskDeleteHooks.length, 0);
});

test('BUILTIN: every manifest exports an absolute dir under server/extensions and any client resolves inside its public/', () => {
  for (const ext of BUILTIN) {
    assert.ok(path.isAbsolute(ext.dir), `${ext.id} dir must be absolute`);
    assert.ok(ext.dir.startsWith(HERE + path.sep), `${ext.id} dir must live under server/extensions`);
    assert.ok(validateManifest(ext));
  }
});

// Import-direction guard: client-config.js and agent-skills.js import this
// loader, and the agent adapters import THEM — so anything under
// server/extensions/** that reached back into the server core would cycle the
// adapters through the server. Same static-regex technique as
// public/module-syntax.test.js.
test('no module under server/extensions/** imports session-manager, state-reader, tmux-scraper or the server entry', () => {
  const files = [];
  const walk = (dir) => {
    for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) walk(p);
      else if (d.name.endsWith('.js') && !d.name.endsWith('.test.js')) files.push(p);
    }
  };
  walk(HERE);
  // Just the loader today; the guard is here so the first manifest is covered
  // the day it lands rather than needing this test remembered.
  assert.ok(files.length >= 1, `expected at least the loader, found ${files.length}`);
  // A manifest importing its OWN './x/index.js' is fine; the forbidden index.js
  // is the server entry, reached only by climbing out of server/extensions/.
  // host-api/** is the NON-leaf half of the extensions API: a builder binds the
  // singletons this directory may not touch, so the import direction is one-way
  // and the loader can only ever REPORT `requires` for index.js to build from.
  // The very array external.js's runtime scanner uses against an INSTALLED
  // extension, imported rather than copied so the two cannot drift.
  const forbidden = FORBIDDEN_IMPORTS;
  const offenders = [];
  for (const f of files) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (/^\s*import\b/.test(line) && forbidden.some((re) => re.test(line))) offenders.push(`${path.relative(HERE, f)}: ${line.trim()}`);
    }
  }
  assert.deepEqual(offenders, []);
});

test('getExtensions() memoises and _resetExtensionsForTests() clears', () => {
  _resetExtensionsForTests();
  const a = getExtensions({ cfg: {}, builtin: [manifest()] });
  const b = getExtensions({ cfg: {}, builtin: [] });
  assert.equal(a, b, 'the second call returns the first result regardless of its arguments');
  assert.deepEqual(a.list.map((e) => e.id), ['fake']);
  _resetExtensionsForTests();
  const c = getExtensions({ cfg: {}, builtin: [] });
  assert.notEqual(c, a);
  assert.deepEqual(c.list, []);
  _resetExtensionsForTests();
});

test('extensionsForGraph re-reads `enabled` per call, so a toggle lands on the next tick', () => {
  const loaded = loadExtensions({ cfg: { extensions: { fake: true } }, builtin: [manifest()] });
  assert.deepEqual(loaded.list.map((e) => e.enabled), [true], 'boot snapshot');

  // The config as it stands AFTER the toggle wrote it — the boot snapshot cannot
  // see this, which is the whole reason the graph reads it live.
  let enabled = false;
  const rows = extensionsForGraph(loaded.list, () => enabled);
  assert.deepEqual(rows.map((e) => e.enabled), [false]);
  enabled = true;
  assert.deepEqual(extensionsForGraph(loaded.list, () => enabled).map((e) => e.enabled), [true]);
});

test('extensionsForGraph reports the boot value alongside the live one', () => {
  // The pair is what the settings note reads: live, hidden-now, or the one case
  // (on in config, off at boot) that a restart has to finish.
  const booted = loadExtensions({ cfg: { extensions: { fake: false } }, builtin: [manifest()] });
  const [row] = extensionsForGraph(booted.list, () => true);
  assert.deepEqual({ enabled: row.enabled, bootEnabled: row.bootEnabled }, { enabled: true, bootEnabled: false });

  const live = loadExtensions({ cfg: { extensions: { fake: true } }, builtin: [manifest()] });
  assert.deepEqual(extensionsForGraph(live.list, () => false).map((e) => [e.enabled, e.bootEnabled]), [[false, true]]);
});

test('extensionsForGraph flags an installed extension whose on-disk sha differs from the loaded one', () => {
  const ext = { ...manifest(), external: true, provenance: { sha: 'aaaa1111' } };
  const loaded = loadExtensions({ cfg: {}, builtin: [ext] });
  const at = (sha) => extensionsForGraph(loaded.list, () => true, () => ({}), { fake: { sha } })[0];
  assert.deepEqual({ s: at('aaaa1111').restartPending, i: at('aaaa1111').installedSha }, { s: false, i: 'aaaa1111' });
  assert.deepEqual({ s: at('bbbb2222').restartPending, i: at('bbbb2222').installedSha, r: at('bbbb2222').sha }, { s: true, i: 'bbbb2222', r: 'aaaa1111' });
  assert.equal(extensionsForGraph(loaded.list, () => true, () => ({}), {})[0].restartPending, false, 'no record, nothing to compare');
});

test('extensionsForGraph carries identity off the boot snapshot, never the live read', () => {
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest()] });
  const [row] = extensionsForGraph(loaded.list, () => true);
  assert.deepEqual(
    { id: row.id, label: row.label, help: row.help, defaultEnabled: row.defaultEnabled },
    { id: 'fake', label: loaded.list[0].label, help: loaded.list[0].help, defaultEnabled: loaded.list[0].defaultEnabled },
  );
});

test('extensionsForGraph defaults to the real config reader', () => {
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest()] });
  // defaultEnabled is falsy on the fake manifest and nothing is in config.json,
  // so the live reader must agree with the snapshot rather than throw.
  assert.deepEqual(extensionsForGraph(loaded.list).map((e) => e.enabled), [Boolean(loaded.list[0].defaultEnabled)]);
});


// ── Store/sweep core deps ─────────────────────────────────────────────────
test('a store factory is handed the core deps bag rather than called bare', () => {
  let got = null;
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ stores: { s: (deps) => { got = deps; return { deps }; } } })] });
  const core = { sessionManager: {}, taskStore: {} };
  const built = Object.fromEntries(Object.entries(loaded.stores).map(([k, f]) => [k, f({ core })]));
  assert.equal(got.core, core, 'a runner-backed store cannot be constructed without them');
  assert.equal(built.s.deps.core, core);
});

// ── Per-launch skill gating ───────────────────────────────────────────────
test('createSkillGate returns the declared skills a gate left out, and only those', () => {
  const loaded = loadExtensions({
    cfg: {},
    builtin: [manifest({ skills: ['mail', 'links'], skillsFor: ({ phase }) => (phase === 'dispatch' ? ['mail'] : ['mail', 'links']) })],
  });
  const gate = createSkillGate(loaded);
  assert.deepEqual(gate({ phase: 'dispatch' }), ['links']);
  assert.deepEqual(gate({ phase: 'resume' }), []);
});

test('createSkillGate hands the gate its own declared skills plus its OWN facade', () => {
  const seen = [];
  const asked = [];
  const host = { id: 'fake' };
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ skills: ['mail'], skillsFor: (ctx) => { seen.push(ctx); return ctx.skills; } })] });
  createSkillGate(loaded, (extId) => { asked.push(extId); return host; })({ sessionId: 'CARD1', phase: 'resume' });
  assert.deepEqual(seen[0].skills, ['mail']);
  assert.equal(seen[0].host, host);
  assert.equal(seen[0].stores, undefined, 'the shared bag is gone');
  assert.equal(seen[0].core, undefined);
  assert.equal(seen[0].sessionId, 'CARD1');
  assert.deepEqual(asked, ['fake'], 'the facade is looked up by the OWNING extension id');
});

test('createSkillGate cannot suppress a skill the extension did not declare', () => {
  // The gate's answer is intersected with its own `skills`, so naming someone
  // else's skill (or task-memory, which is not an extension at all) does nothing.
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ skills: ['mail'], skillsFor: () => [] })] });
  assert.deepEqual(createSkillGate(loaded)({}), ['mail']);
});

test('a throwing gate suppresses nothing and is reported', () => {
  const errs = [];
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ skills: ['mail'], skillsFor: () => { throw new Error('boom'); } })] });
  assert.deepEqual(createSkillGate(loaded, undefined, (...a) => errs.push(a))({}), [], 'a bug here must not strip a real launch');
  assert.match(errs[0][0], /\[ext:fake\] skillsFor failed/);
});

test('no gate at all means no per-launch suppression', () => {
  assert.deepEqual(createSkillGate(loadExtensions({ cfg: {}, builtin: [manifest({ skills: ['mail'] })] }))({}), []);
});

// ── Per-launch Codex policy ───────────────────────────────────────────────
function policyExt(id, codexPolicy) {
  return { id, label: `Policy ${id}`, help: 'Answers a Codex policy.', defaultEnabled: true, dir: path.join(HERE, id), codexPolicy };
}

test('codexPolicy must be a function', () => {
  assert.throws(() => validateManifest(manifest({ codexPolicy: { sandbox: 'read-only' } })), /codexPolicy must be a function/);
});

test('createCodexPolicyResolver passes phase/sessionId/entry plus the OWN facade as ext', () => {
  const seen = [];
  const asked = [];
  const host = { id: 'facade' };
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ codexPolicy: (ctx) => { seen.push(ctx); return { sandbox: 'read-only' }; } })] });
  const entry = { agent: 'codex' };
  const out = createCodexPolicyResolver(loaded, (id) => { asked.push(id); return host; })({ phase: 'resume', sessionId: 'CARD1', entry });
  assert.deepEqual(out, { sandbox: 'read-only' });
  assert.equal(seen[0].phase, 'resume');
  assert.equal(seen[0].sessionId, 'CARD1');
  assert.equal(seen[0].entry, entry);
  assert.equal(seen[0].ext, host);
  assert.deepEqual(asked, ['fake']);
});

test('createCodexPolicyResolver: first answer wins and a collision is logged', () => {
  const errs = [];
  const loaded = loadExtensions({ cfg: {}, builtin: [
    policyExt('a', () => undefined),
    policyExt('b', () => ({ approval: 'on-request' })),
    policyExt('c', () => ({ bypass: true })),
  ] });
  assert.deepEqual(createCodexPolicyResolver(loaded, undefined, (m) => errs.push(m))({}), { approval: 'on-request' });
  assert.deepEqual(errs, ['[ext:c] codexPolicy ignored; b already answered']);
});

test('createCodexPolicyResolver: a throw is logged, fails open, and the next extension is still asked', () => {
  const errs = [];
  const loaded = loadExtensions({ cfg: {}, builtin: [
    policyExt('a', () => { throw new Error('boom'); }),
    policyExt('b', () => ({ sandbox: 'danger-full-access' })),
  ] });
  assert.deepEqual(createCodexPolicyResolver(loaded, undefined, (m) => errs.push(m))({}), { sandbox: 'danger-full-access' });
  assert.match(errs[0], /\[ext:a\] codexPolicy failed/);
  const only = loadExtensions({ cfg: {}, builtin: [policyExt('a', () => { throw new Error('boom'); })] });
  assert.equal(createCodexPolicyResolver(only, undefined, () => {})({}), undefined);
});

test('createCodexPolicyResolver normalises an invalid answer, and a Promise counts as invalid', () => {
  const errs = [];
  const loaded = loadExtensions({ cfg: {}, builtin: [policyExt('a', () => ({ sandbox: 'bogus', approval: 'never' }))] });
  assert.deepEqual(createCodexPolicyResolver(loaded, undefined, (m) => errs.push(m))({}), { approval: 'never' });
  assert.match(errs[0], /dropped sandbox="bogus"/);
  const asy = loadExtensions({ cfg: {}, builtin: [policyExt('a', async () => ({ bypass: true }))] });
  assert.equal(createCodexPolicyResolver(asy, undefined, () => {})({}), undefined);
});

test('unregister removes the extension\'s codexPolicy', () => {
  const loaded = loadExtensions({ cfg: {}, builtin: [policyExt('a', () => ({ bypass: true }))] });
  assert.equal(loaded.codexPolicies.length, 1);
  unregisterExtension(loaded, 'a');
  assert.deepEqual(loaded.codexPolicies, []);
  assert.equal(createCodexPolicyResolver(loaded)({}), undefined);
});

// ── Per-caller MCP tool filtering ─────────────────────────────────────────
test('createToolFilter is null when no manifest declares a veto', () => {
  assert.equal(createToolFilter(loadExtensions({ cfg: {}, builtin: [manifest()] })), null);
});

test('createToolFilter vetoes per caller and tool', () => {
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ hideTool: ({ caller, tool }) => caller === 'JOB1' && tool === 'spawn_session' })] });
  const hide = createToolFilter(loaded);
  assert.equal(hide('JOB1', 'spawn_session'), true);
  assert.equal(hide('JOB1', 'list_sessions'), false);
  assert.equal(hide('CARD1', 'spawn_session'), false);
});

test('a throwing veto fails OPEN and is reported', () => {
  const errs = [];
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ hideTool: () => { throw new Error('boom'); } })] });
  assert.equal(createToolFilter(loaded, undefined, (...a) => errs.push(a))('CARD1', 'list_sessions'), false);
  assert.match(errs[0][0], /\[ext:fake\] hideTool failed/);
});

test('a disabled extension contributes neither a gate nor a veto', () => {
  const off = loadExtensions({ cfg: { extensions: { fake: false } }, builtin: [manifest({ skills: ['mail'], skillsFor: () => [], hideTool: () => true })] });
  assert.deepEqual(off.skillGates, []);
  assert.equal(createToolFilter(off), null);
});

// ── Manifest validation for the new keys ──────────────────────────────────
test('skillsFor and hideTool must be functions', () => {
  assert.throws(() => validateManifest(manifest({ skillsFor: 'yes' })), /skillsFor must be a function/);
  assert.throws(() => validateManifest(manifest({ hideTool: 1 })), /hideTool must be a function/);
});

test('onBeforeDispatch is a known session hook', () => {
  assert.ok(SESSION_HOOKS.includes('onBeforeDispatch'));
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ session: { onBeforeDispatch: () => {} } })] });
  assert.equal(loaded.sessionHooks.onBeforeDispatch.length, 1);
});

// ── Stylesheet asset ──────────────────────────────────────────────────────
test('styles is path-checked exactly like client and announced beside it', () => {
  assert.throws(() => validateManifest(manifest({ styles: '../../etc/x.css' }), { dir: HERE }), /styles ".*" must resolve inside/);
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ dir: HERE, client: 'public/index.js', styles: 'public/jobs.css' })] });
  assert.deepEqual(loaded.clientManifest, [{ id: 'fake', client: '/ext/fake/index.js', styles: '/ext/fake/jobs.css', handlerTypes: ['fake-do'] }]);
});

test('an extension may ship styles with no client module', () => {
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ dir: HERE, styles: 'public/jobs.css' })] });
  assert.deepEqual(loaded.clientManifest, [{ id: 'fake', styles: '/ext/fake/jobs.css', handlerTypes: ['fake-do'] }]);
});

// -- requires / engines.wranglerApi ----------------------------------------
test('requires must be an array of known capability names', () => {
  rejects(manifest({ requires: 'board:rebuild' }), /Extension fake: requires must be an array of capability names/);
  rejects(manifest({ requires: [1] }), /requires must be an array of capability names/);
  rejects(manifest({ requires: ['board:teleport'] }), /Extension fake: unknown capability "board:teleport" \(known: /);
  assert.ok(validateManifest(manifest({ requires: [...CAPABILITIES] })));
});

test('links:read is accepted and carried onto the extension entry', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ requires: ['links:read'] })] });
  assert.deepEqual(out.list[0].requires, ['links:read']);
});

test('the capability vocabulary is closed and carried onto the list entry', () => {
  assert.ok(CAPABILITIES.has('board:rebuild'));
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ requires: ['board:rebuild'], engines: { wranglerApi: '^1.0.0' } })] });
  assert.deepEqual(out.list[0].requires, ['board:rebuild']);
  assert.equal(out.list[0].range, '^1.0.0');
  assert.deepEqual(out.list[0].storeNames, ['fake']);
});

test('engines.wranglerApi must be a valid semver RANGE; satisfaction is buildHostApi\'s call', () => {
  rejects(manifest({ engines: { wranglerApi: 'whenever' } }), /Extension fake: engines.wranglerApi must be a valid semver range/);
  rejects(manifest({ engines: { wranglerApi: 5 } }), /must be a valid semver range/);
  // A range this server could never satisfy is still SHAPE-valid here: the
  // loader does not know the served version.
  assert.ok(validateManifest(manifest({ engines: { wranglerApi: '^99.0.0' } })));
});

test('tools, handlers and session hooks come out tagged with their owning extension', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ session: { onPurge() {} } })] });
  assert.deepEqual(out.tools.map((t) => t.extId), ['fake']);
  assert.deepEqual(out.handlers.map((h) => h.extId), ['fake']);
  assert.deepEqual(out.sessionHooks.onPurge.map((h) => h.extId), ['fake']);
  assert.equal(typeof out.sessionHooks.onPurge[0].fn, 'function');
});

// -- settings defs ---------------------------------------------------------
const SETTING = { key: 'registryUrl', type: 'text', label: 'Registry URL', help: 'Where handles are published.', placeholder: 'https://…' };

test('a settings array is validated per def, and every rejection quarantines naming the extension', () => {
  assert.ok(validateManifest(manifest({ settings: [SETTING, { key: 'pollMs', type: 'number', label: 'Poll interval' }, { key: 'auto', type: 'toggle', label: 'Auto' }] })));
  rejects(manifest({ settings: {} }), /Extension fake: settings must be an array of setting definitions/);
  rejects(manifest({ settings: [null] }), /Extension fake: settings\[0\] is not an object/);
  for (const key of ['Foo', '_x', '1a', '', 'has-dash', 42]) {
    rejects(manifest({ settings: [{ ...SETTING, key }] }), /Extension fake: settings\[0\].key must match/);
  }
  rejects(manifest({ settings: [SETTING, { ...SETTING }] }), /Extension fake: duplicate setting key "registryUrl"/);
  rejects(manifest({ settings: [{ ...SETTING, type: 'secret' }] }), /Extension fake: settings.registryUrl.type must be one of text, number, toggle, select, list, textarea/);
  rejects(manifest({ settings: [{ ...SETTING, type: undefined }] }), /settings.registryUrl.type must be one of/);
  rejects(manifest({ settings: [{ ...SETTING, label: '' }] }), /Extension fake: settings.registryUrl.label must be a non-empty string/);
  rejects(manifest({ settings: [{ ...SETTING, label: 7 }] }), /settings.registryUrl.label must be a non-empty string/);
  rejects(manifest({ settings: [{ ...SETTING, help: 7 }] }), /Extension fake: settings.registryUrl.help must be a string/);
  rejects(manifest({ settings: [{ ...SETTING, placeholder: {} }] }), /Extension fake: settings.registryUrl.placeholder must be a string/);
});

// -- constraint fields -----------------------------------------------------
// A def's legality and a value's legality come from the same module
// (setting-constraints.js) so they cannot drift; this covers the def half. A
// bad constraint QUARANTINES like every other manifest fault.
const settings = (...defs) => manifest({ settings: defs });
const NUM = { key: 'pollSeconds', type: 'number', label: 'Poll interval' };
const SEL = { key: 'mode', type: 'select', label: 'Mode', options: [{ value: 'a', label: 'A' }, { value: 'b', label: 'B' }] };

test('a fully constrained settings manifest is accepted', () => {
  assert.ok(validateManifest(settings(
    { ...NUM, min: 15, max: 600, step: 15 },
    { ...SETTING, maxLength: 200, pattern: 'https://.*' },
    SEL,
    { key: 'envs', type: 'list', label: 'Envs', maxItems: 5, maxLength: 80, pattern: 'env_\\w+' },
  )));
});

test('an illegal constraint quarantines the extension, naming the setting', () => {
  for (const field of ['min', 'max', 'step']) {
    rejects(settings({ ...NUM, [field]: 'nope' }), new RegExp(`Extension fake: settings.pollSeconds.${field} must be a finite number`));
    rejects(settings({ ...NUM, [field]: Infinity }), new RegExp(`settings.pollSeconds.${field} must be a finite number`));
  }
  rejects(settings({ ...NUM, step: 0 }), /Extension fake: settings.pollSeconds.step must be greater than zero/);
  rejects(settings({ ...NUM, step: -1 }), /step must be greater than zero/);
  rejects(settings({ ...NUM, min: 10, max: 5 }), /Extension fake: settings.pollSeconds.min must not be greater than max/);
  rejects(settings({ ...SETTING, maxLength: 0 }), /Extension fake: settings.registryUrl.maxLength must be a positive integer/);
  rejects(settings({ ...SETTING, maxLength: 1.5 }), /maxLength must be a positive integer/);
  rejects(settings({ ...SETTING, maxLength: MAX_TEXT_LENGTH + 1 }), new RegExp(`maxLength must not exceed ${MAX_TEXT_LENGTH}`));
  rejects(settings({ ...SETTING, pattern: 7 }), /Extension fake: settings.registryUrl.pattern must be a string/);
  rejects(settings({ ...SETTING, pattern: '(' }), /settings.registryUrl.pattern must be a valid regular expression/);
  rejects(settings({ ...SETTING, pattern: 'a'.repeat(MAX_PATTERN_LENGTH + 1) }), new RegExp(`pattern must be at most ${MAX_PATTERN_LENGTH} characters`));
  rejects(settings({ ...SEL, options: undefined }), /Extension fake: settings.mode.options must be a non-empty array/);
  rejects(settings({ ...SEL, options: [] }), /options must be a non-empty array/);
  rejects(settings({ ...SEL, options: ['a'] }), /settings.mode.options\[0\] is not an object/);
  rejects(settings({ ...SEL, options: [{ value: 1, label: 'A' }] }), /settings.mode.options\[0\].value must be a string/);
  rejects(settings({ ...SEL, options: [{ value: 'a', label: '' }] }), /settings.mode.options\[0\].label must be a non-empty string/);
  rejects(settings({ ...SEL, options: [{ value: 'a', label: 'A' }, { value: 'a', label: 'Again' }] }), /settings.mode.options has a duplicate value "a"/);
  // Cross-type: a constraint on the wrong type is an error, never ignored.
  rejects(settings({ ...SETTING, min: 1 }), /Extension fake: settings.registryUrl.min is only valid on a number setting/);
  rejects(settings({ ...NUM, pattern: 'x' }), /settings.pollSeconds.pattern is only valid on a text or list setting/);
  rejects(settings({ key: 'auto', type: 'toggle', label: 'Auto', step: 1 }), /settings.auto.step is only valid on a number setting/);
  rejects(settings({ ...NUM, options: [{ value: 'a', label: 'A' }] }), /settings.pollSeconds.options is only valid on a select setting/);
});

test('a textarea takes maxLength up to its own larger cap, and never a pattern', () => {
  const AREA = { key: 'process', type: 'textarea', label: 'Process', placeholder: 'line one\nline two' };
  assert.ok(validateManifest(settings(AREA, { ...AREA, key: 'capped', maxLength: MAX_TEXTAREA_LENGTH })));
  assert.ok(MAX_TEXTAREA_LENGTH > MAX_TEXT_LENGTH, 'a written-out process does not fit the one-line cap');
  rejects(settings({ ...AREA, maxLength: MAX_TEXTAREA_LENGTH + 1 }), new RegExp(`settings.process.maxLength must not exceed ${MAX_TEXTAREA_LENGTH}`));
  rejects(settings({ ...AREA, maxLength: 0 }), /settings.process.maxLength must be a positive integer/);
  rejects(settings({ ...AREA, pattern: 'x' }), /settings.process.pattern is only valid on a text or list setting/);
  rejects(settings({ ...AREA, min: 1 }), /settings.process.min is only valid on a number setting/);
  rejects(settings({ ...NUM, maxLength: 5 }), /settings.pollSeconds.maxLength is only valid on a text or textarea or list setting/);
});

test('the defs land on the list entry as a COPY of the manifest\'s own array', () => {
  const defs = [{ ...SETTING }];
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ settings: defs })] });
  assert.deepEqual(out.list[0].settings, [SETTING]);
  // A manifest that mutates its own array afterwards must move neither the
  // entry the graph reads nor what ext-setting-set validates against.
  defs[0].label = 'Something else';
  defs.push({ key: 'sneaky', type: 'toggle', label: 'Sneaky' });
  assert.deepEqual(out.list[0].settings, [SETTING]);
});

test('extensionsForGraph carries the defs and the stored values, both re-read per call', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ settings: [SETTING] })] });
  let values = {};
  const rows = () => extensionsForGraph(out.list, () => true, () => values);
  assert.deepEqual(rows()[0].settings, [SETTING]);
  assert.deepEqual(rows()[0].settingValues, {});
  // The same reason `enabled` is re-read: an edit in another tab, or by hand in
  // config.json, has to reach the panel without a restart.
  values = { registryUrl: 'https://reg.invalid' };
  assert.deepEqual(rows()[0].settingValues, { registryUrl: 'https://reg.invalid' });
  // The defs are copied out too, so a graph consumer cannot write back into
  // the registry entry through them.
  rows()[0].settings[0].label = 'mutated';
  assert.equal(out.list[0].settings[0].label, 'Registry URL');
});

test('a QUARANTINED extension keeps its setting defs — the panel draws them disabled', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ settings: [SETTING] })] });
  quarantineExtension(out, 'fake', 'store factory threw');
  const [row] = extensionsForGraph(out.list, () => true, () => ({}));
  assert.equal(row.quarantine, 'store factory threw');
  assert.deepEqual(row.settings, [SETTING], 'hiding them would make a broken extension look like one with nothing to configure');
});

test('a manifest with no settings reports an empty list rather than undefined', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest()] });
  assert.deepEqual(out.list[0].settings, []);
  assert.deepEqual(extensionsForGraph(out.list, () => true, () => ({}))[0].settings, []);
});

test('extensionsForGraph carries each extension\'s own handler types', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest()] });
  assert.deepEqual(extensionsForGraph(out.list, () => true)[0].handlerTypes, ['fake-do']);
});

test('a handler-less extension omits handlerTypes from its announcement entry', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ client: 'public/index.js', handlers: [] })] });
  assert.deepEqual(out.clientManifest, [{ id: 'fake', client: '/ext/fake/index.js' }]);
});

test('primeExtensions throws if the memo is already set — the ordering guard', async () => {
  _resetExtensionsForTests();
  getExtensions({ cfg: {}, builtin: [] });
  await assert.rejects(
    () => primeExtensions({ cfg: {}, builtin: [], discover: async () => [] }),
    /already loaded/,
    'a consumer that got in first would otherwise pin a builtin-only board silently',
  );
  _resetExtensionsForTests();
});

test('getExtensions() after priming returns builtins AND externals', async () => {
  _resetExtensionsForTests();
  assert.equal(extensionsPrimed(), false);
  const installed = { id: 'installed', label: 'Installed', external: true, dir: '/tmp/installed', provenance: { id: 'installed', originUrl: 'https://example.invalid/x.git', sha: 'abc123' } };
  const primedOut = await primeExtensions({ cfg: {}, builtin: [manifest()], discover: async () => [installed] });
  assert.equal(extensionsPrimed(), true);
  assert.deepEqual(primedOut.list.map((e) => [e.id, e.external]), [['fake', false], ['installed', true]]);
  // The whole point of the separate async door: the synchronous consumers the
  // adapters use now see the installed extension too, with no signature change.
  assert.equal(getExtensions(), primedOut);
  const forGraph = extensionsForGraph(primedOut.list, () => true).find((e) => e.id === 'installed');
  assert.equal(forGraph.origin, 'https://example.invalid/x.git');
  assert.equal(forGraph.sha, 'abc123');
  _resetExtensionsForTests();
  assert.equal(extensionsPrimed(), false);
});

test('an installed copy of a builtin id gets no row and is reported as shadowed', async () => {
  _resetExtensionsForTests();
  const shadow = { id: 'fake', external: true, dir: '/tmp/fake', provenance: null, quarantine: 'Fake is built in now' };
  const clash = { ...manifest({ tools: [], handlers: [], stores: {}, skills: [] }), id: 'fake', external: true, dir: '/tmp/fake2' };
  for (const installed of [shadow, clash]) {
    const primedOut = await primeExtensions({ cfg: {}, builtin: [manifest()], discover: async () => [installed] });
    assert.deepEqual(primedOut.list.map((e) => [e.id, e.external, Boolean(e.quarantine)]), [['fake', false, false]]);
    assert.equal(primedOut.list[0].enabled, true);
    assert.deepEqual(primedOut.tools.map((t) => t.name), ['fake_tool']);
    assert.deepEqual(primedOut.shadowed, [{ id: 'fake', dir: installed.dir, reason: installed.quarantine || 'an extension with this id is built in, so this installed copy is not loaded' }]);
    _resetExtensionsForTests();
  }
});

test('a bad BUILTIN quarantines too, and the good one beside it loads', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ id: 'broken', label: '', tools: [], handlers: [], stores: {} }), manifest()] });
  assert.deepEqual(out.list.map((e) => [e.id, Boolean(e.quarantine), e.external]), [['broken', true, false], ['fake', false, false]]);
  assert.deepEqual(out.tools.map((t) => t.name), ['fake_tool'], 'the healthy extension is unaffected');
  assert.deepEqual(
    extensionsForGraph(out.list, () => true).map((e) => [e.id, e.enabled, e.bootEnabled]),
    [['broken', false, false], ['fake', true, true]],
    'a quarantined entry reports disabled even when config says on',
  );
});

test('an already-quarantined entry (discovery could not read it) becomes a row and nothing else', () => {
  const out = loadExtensions({ cfg: {}, builtin: [{ id: 'dud', external: true, quarantine: 'no index.js' }] });
  assert.deepEqual(out.list, [{
    id: 'dud', label: 'dud', help: '', description: '', author: '', homepage: '',
    defaultEnabled: false, enabled: false, requires: [], range: null, storeNames: [], settings: [], skills: [],
    handlerTypes: [], hideDispatchField: [], keybindings: [], runtimes: [], external: true, dir: null, provenance: null, earlyAdopterBranch: null,
    telemetry: { events: null }, version: null, boardApi: null, toolPolicy: false, headlessTools: [], quarantine: 'no index.js',
  }]);
  assert.deepEqual(out.tools, []);
});

test('quarantineExtension unregisters a late failure by id, leaving its siblings alone', () => {
  const other = manifest({
    id: 'other', label: 'Other', dir: path.join(HERE, 'other'),
    tools: [{ name: 'other_tool', handler() {} }], handlers: [{ type: 'other-do', handler() {} }],
    stores: { other: () => ({}) }, skills: ['links'], graph: () => ({ others: 1 }), session: { onPurge() {} },
  });
  const out = loadExtensions({
    cfg: {},
    builtin: [manifest({ client: 'public/index.js', sweeps: [{ id: 's', everyMs: 1000, run() {} }], skillsFor: () => [], hideTool: () => false }), other],
  });
  assert.equal(quarantineExtension(out, 'fake', 'unsatisfiable engines.wranglerApi'), 'unsatisfiable engines.wranglerApi');
  const entry = out.list.find((e) => e.id === 'fake');
  assert.equal(entry.enabled, false);
  assert.equal(entry.quarantine, 'unsatisfiable engines.wranglerApi');
  assert.deepEqual(out.tools.map((t) => t.name), ['other_tool']);
  assert.deepEqual(out.allowedToolNames, ['other_tool']);
  assert.deepEqual(out.handlers.map((h) => h.type), ['other-do']);
  assert.deepEqual(Object.keys(out.stores), ['other']);
  assert.deepEqual(out.sweeps, []);
  assert.deepEqual(out.graphContributors.map((g) => g.id), ['other']);
  assert.deepEqual(out.skillGates, []);
  assert.deepEqual(out.toolFilters, []);
  assert.deepEqual(out.clientManifest, []);
  assert.deepEqual(out.sessionHooks.onPurge.map((h) => h.extId), ['other']);
  assert.deepEqual(Object.keys(out.dirs), ['other']);
  // Its skill moves from the enabled list to the disabled one: a quarantined
  // extension's skill must be actively suppressed, not merely unmentioned.
  assert.deepEqual(out.skillIds, ['links']);
  assert.deepEqual(out.disabledSkillIds, ['mail']);
});

// The LIVE REGISTRY half: register/unregister mutate an already-loaded object in
// place, which is what makes an install or a settings flip take effect without a
// restart. Every test here asserts the same object the consumers read.

test('registerExtension stages a manifest into an already-loaded registry', () => {
  const out = loadExtensions({ cfg: {}, builtin: [] });
  const entry = registerExtension(out, manifest({ client: 'public/index.js' }), { cfg: {} });
  assert.equal(entry.id, 'fake');
  assert.equal(entry.enabled, true);
  assert.deepEqual(out.tools.map((t) => t.name), ['fake_tool']);
  assert.deepEqual(out.allowedToolNames, ['fake_tool']);
  assert.deepEqual(out.handlers.map((h) => h.type), ['fake-do']);
  assert.deepEqual(Object.keys(out.stores), ['fake']);
  assert.deepEqual(out.skillIds, ['mail']);
  assert.deepEqual(out.clientManifest.map((c) => c.id), ['fake']);
  assert.deepEqual(Object.keys(out.dirs), ['fake']);
  // The names are CLAIMED, not merely listed — a sibling may not take them.
  assert.ok(out._reg.ids.has('fake'));
  assert.ok(out._reg.toolNames.has('fake_tool'));
  assert.ok(out._reg.handlerTypes.has('fake-do'));
  assert.ok(out._reg.storeNames.has('fake'));
});

test('a live registration is visible through getExtensions() and its memoised consumers', async () => {
  _resetExtensionsForTests();
  const primedOut = await primeExtensions({ cfg: {}, builtin: [], discover: async () => [] });
  registerExtension(getExtensions(), manifest(), { cfg: {} });
  // Same object, mutated in place — which is the whole mechanism: every consumer
  // reads the memo's fields at call time.
  assert.equal(getExtensions(), primedOut);
  assert.deepEqual(getExtensions().tools.map((t) => t.name), ['fake_tool']);
  _resetExtensionsForTests();
});

test('registerExtension of a colliding tool name throws and leaves NOTHING registered', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest()] });
  const before = { tools: [...out.tools], list: [...out.list] };
  assert.throws(
    () => registerExtension(out, manifest({
      id: 'clash', label: 'Clash', dir: path.join(HERE, 'clash'), stores: {}, handlers: [],
      tools: [{ name: 'clash_tool', handler() {} }, { name: 'fake_tool', handler() {} }],
      skills: [], graph: null, session: {},
    }), { cfg: {} }),
    /tool name "fake_tool" is already registered/,
  );
  assert.deepEqual(out.tools, before.tools);
  assert.deepEqual(out.list, before.list);
  assert.equal(out._reg.toolNames.has('clash_tool'), false, 'the first tool must not survive the second one failing');
  assert.equal(out._reg.ids.has('clash'), false);
});

test('unregisterExtension without remove keeps the row, drops every channel and releases the names', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ client: 'public/index.js', sweeps: [{ id: 's', everyMs: 1000, run() {} }], skillsFor: () => [], hideTool: () => false })] });
  const entry = unregisterExtension(out, 'fake');
  assert.equal(entry.enabled, false);
  assert.equal(entry.quarantine, null, 'a disable is not a quarantine');
  assert.deepEqual(out.list.map((e) => e.id), ['fake']);
  assert.deepEqual(out.tools, []);
  assert.deepEqual(out.allowedToolNames, []);
  assert.deepEqual(out.handlers, []);
  assert.deepEqual(out.stores, {});
  assert.deepEqual(out.sweeps, []);
  assert.deepEqual(out.graphContributors, []);
  assert.deepEqual(out.skillGates, []);
  assert.deepEqual(out.toolFilters, []);
  assert.deepEqual(out.clientManifest, []);
  assert.deepEqual(out.dirs, {});
  assert.deepEqual(out.sessionHooks.onPurge, []);
  assert.deepEqual(out.skillIds, []);
  assert.deepEqual(out.disabledSkillIds, ['mail'], 'a switched-off extension\'s skill is actively suppressed');
  assert.equal(out._reg.ids.has('fake'), false);
  assert.equal(out._reg.toolNames.has('fake_tool'), false);
  assert.equal(out._reg.handlerTypes.has('fake-do'), false);
  assert.equal(out._reg.storeNames.has('fake'), false);
});

test('re-registering a released id REPLACES its row at the same index rather than duplicating it', () => {
  const other = manifest({
    id: 'other', label: 'Other', dir: path.join(HERE, 'other'),
    tools: [{ name: 'other_tool', handler() {} }], handlers: [{ type: 'other-do', handler() {} }],
    stores: { other: () => ({}) }, skills: [], graph: null, session: {},
  });
  const out = loadExtensions({ cfg: {}, builtin: [manifest(), other] });
  unregisterExtension(out, 'fake');
  registerExtension(out, manifest(), { cfg: {} });
  assert.deepEqual(out.list.map((e) => e.id), ['fake', 'other'], 'the tab\'s ordering must not jump under a re-enable');
  assert.equal(out.list[0].enabled, true);
  assert.deepEqual(out.tools.map((t) => t.name), ['other_tool', 'fake_tool']);
  assert.deepEqual(out.disabledSkillIds, [], 'a re-enabled extension\'s skill stops being suppressed');
});

test('unregisterExtension with remove drops the row and its manifest, and the id can be staged again', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest()] });
  unregisterExtension(out, 'fake', { remove: true });
  assert.deepEqual(out.list, []);
  assert.equal(out._manifests.has('fake'), false);
  // Neither nudged nor suppressed: there is no longer a feature to describe.
  assert.deepEqual(out.disabledSkillIds, []);
  const entry = registerExtension(out, manifest(), { cfg: {} });
  assert.equal(entry.id, 'fake');
  assert.deepEqual(out.list.map((e) => e.id), ['fake']);
  assert.deepEqual(out.tools.map((t) => t.name), ['fake_tool']);
});

test('_manifests holds a boot-DISABLED extension\'s manifest — the enable path\'s precondition', () => {
  const out = loadExtensions({ cfg: { extensions: { fake: false } }, builtin: [manifest()] });
  assert.deepEqual(out.tools, [], 'it staged nothing');
  assert.equal(out._manifests.get('fake').id, 'fake');
  // Which is what a live enable re-stages from, once config says on.
  unregisterExtension(out, 'fake');
  registerExtension(out, out._manifests.get('fake'), { cfg: { extensions: { fake: true } } });
  assert.deepEqual(out.tools.map((t) => t.name), ['fake_tool']);
});

// The browser caches an ES module per URL for the life of the page, and the
// announcement is now re-sent on every registry change — so a reinstall of the
// same id would re-register the OLD client half unless the URL moves with the
// commit. A builtin has no commit and keeps the bare path.
test('an installed extension\'s asset URLs carry its pinned commit; a builtin\'s do not', () => {
  const out = loadExtensions({
    cfg: {},
    builtin: [
      manifest({ client: 'public/index.js', styles: 'public/x.css' }),
      manifest({
        id: 'bought', label: 'Bought', dir: path.join(HERE, 'bought'), client: 'public/index.js',
        stores: {}, handlers: [], tools: [], skills: [], graph: null, session: {},
        external: true, provenance: { id: 'bought', sha: 'abcdef0123456789abcdef' },
      }),
    ],
  });
  assert.deepEqual(out.clientManifest.map((c) => [c.id, c.client, c.styles || null]), [
    ['fake', '/ext/fake/index.js', '/ext/fake/x.css'],
    ['bought', '/ext/bought/index.js?v=abcdef012345', null],
  ]);
});

test('a duplicate id STILL fails while the registry holds it', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest()] });
  assert.throws(() => registerExtension(out, manifest(), { cfg: {} }), /duplicate extension id/);
});

// ── Extension-shipped skills ──────────────────────────────────────────────
// A manifest's `skills` may now name a skill the extension SHIPS, under its own
// `<dir>/skills/<name>/SKILL.md`. Resolution is checked at load time so a typo
// quarantines instead of naming a directory the catalog has never heard of.

function shippingDir(name, { frontmatterName = name } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-ext-ships-'));
  const skillDir = path.join(dir, 'skills', name);
  fs.mkdirSync(skillDir, { recursive: true });
  fs.writeFileSync(path.join(skillDir, 'SKILL.md'), `---\nname: ${frontmatterName}\ndescription: Shipped by a test\n---\n\nBody.\n`);
  return dir;
}

test('a manifest may declare a skill it ships itself, and the name is CLAIMED like a tool name', () => {
  const dir = shippingDir('job-worker');
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ dir, skills: ['job-worker'] })] });
  assert.equal(out.list[0].quarantine, null);
  assert.deepEqual(out.skillIds, ['job-worker']);
  assert.ok(out._reg.skillNames.has('job-worker'));
  // An in-repo name is gated, not shipped, so it claims nothing: several
  // manifests may gate `mail`, only one may ship `job-worker`.
  assert.equal(loadExtensions({ cfg: {}, builtin: [manifest()] })._reg.skillNames.has('mail'), false);
});

test('a declared skill that resolves nowhere quarantines, naming the extension and the skill', () => {
  rejects(manifest({ skills: ['job-worker'] }), /Extension fake: unknown skill "job-worker" — neither agent-skills\/skills\/job-worker in Agent Wrangler nor skills\/job-worker\/SKILL\.md/);
  // A directory whose frontmatter answers to another name is the same failure:
  // the catalog would publish it under a name this manifest never declared.
  const dir = shippingDir('job-worker', { frontmatterName: 'something-else' });
  rejects(manifest({ dir, skills: ['job-worker'] }), /Extension fake: unknown skill "job-worker"/);
});

test('shipping a directory that shadows an in-repo skill quarantines rather than resolving either way', () => {
  const dir = shippingDir('mail');
  rejects(manifest({ dir, skills: ['mail'] }), /Extension fake: skill "mail" collides with the in-repo skill of the same name/);
});

test('two extensions shipping one skill name: the second is the one quarantined', () => {
  const first = shippingDir('job-worker');
  const second = shippingDir('job-worker');
  const out = loadExtensions({
    cfg: {},
    builtin: [
      manifest({ dir: first, skills: ['job-worker'] }),
      manifest({
        id: 'other', label: 'Other', dir: second, skills: ['job-worker'],
        stores: {}, handlers: [], tools: [], graph: null, session: {},
      }),
    ],
  });
  assert.equal(out.list[0].quarantine, null, 'first come wins, exactly as a tool name does');
  assert.match(out.list[1].quarantine, /skill name "job-worker" is already registered/);
  assert.deepEqual(out.skillIds, ['job-worker']);
});

test('unregistering releases a shipped skill name, so a reinstall can claim it again', () => {
  const dir = shippingDir('job-worker');
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ dir, skills: ['job-worker'] })] });
  unregisterExtension(out, 'fake', { remove: true });
  assert.equal(out._reg.skillNames.has('job-worker'), false);
  assert.deepEqual(out.skillIds, []);
  assert.deepEqual(out.disabledSkillIds, [], 'an uninstalled extension is neither nudged nor suppressed');
  assert.equal(registerExtension(out, manifest({ dir, skills: ['job-worker'] }), { cfg: {} }).quarantine, null);
  assert.deepEqual(out.skillIds, ['job-worker']);
});

test('a disabled extension claims no skill name, but its row still says what it ships', () => {
  const dir = shippingDir('job-worker');
  const out = loadExtensions({ cfg: { extensions: { fake: false } }, builtin: [manifest({ dir, skills: ['job-worker'] })] });
  assert.deepEqual(out.list[0].skills, ['job-worker'], 'the catalog reads dir+skills off the row');
  assert.deepEqual(out.disabledSkillIds, ['job-worker']);
  assert.equal(out._reg.skillNames.has('job-worker'), false);
});


// ── `hideDispatchField` — the disclosure half of the dispatch.field veto ──
test('hideDispatchField must be an array of known dispatch field names', () => {
  rejects(manifest({ hideDispatchField: 'effort' }), /Extension fake: hideDispatchField must be an array of dispatch field names/);
  rejects(manifest({ hideDispatchField: [7] }), /Extension fake: hideDispatchField must be an array of dispatch field names/);
  rejects(manifest({ hideDispatchField: [''] }), /Extension fake: hideDispatchField must be an array of dispatch field names/);
  rejects(manifest({ hideDispatchField: ['cwd'] }), /Extension fake: unknown dispatch field "cwd" \(known: autoCompactTokens, effort, model, quickLaunch, runtime, worktree\)/);
  assert.ok(validateManifest(manifest({ hideDispatchField: [...DISPATCH_FIELDS] })));
});

test('the dispatch field vocabulary is closed', () => {
  assert.deepEqual([...DISPATCH_FIELDS].sort(), ['autoCompactTokens', 'effort', 'model', 'quickLaunch', 'runtime', 'worktree']);
});

test('the declared hideDispatchField lands on the entry, the announcement and the graph, as a COPY', () => {
  const ext = manifest({ client: 'public/index.js', hideDispatchField: ['effort'] });
  const out = loadExtensions({ cfg: {}, builtin: [ext] });
  assert.deepEqual(out.list[0].hideDispatchField, ['effort']);
  ext.hideDispatchField.push('runtime');
  assert.deepEqual(out.list[0].hideDispatchField, ['effort'], 'copied, so a manifest cannot widen itself afterwards');
  assert.deepEqual(out.clientManifest, [{ id: 'fake', client: '/ext/fake/index.js', handlerTypes: ['fake-do'], hideDispatchField: ['effort'] }]);
  assert.deepEqual(extensionsForGraph(out.list, () => true)[0].hideDispatchField, ['effort']);
});

test('an extension hiding nothing omits hideDispatchField from its announcement entry', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ client: 'public/index.js', handlers: [] })] });
  assert.deepEqual(out.clientManifest, [{ id: 'fake', client: '/ext/fake/index.js' }]);
});

test('hookPayloadFor narrows a dispatch ext bag to the calling extension\'s own slice', () => {
  const payload = { sessionId: 'c1', ext: { a: { usd: 5 }, b: { secret: true } } };
  assert.deepEqual(hookPayloadFor('a', payload), { sessionId: 'c1', ext: { usd: 5 } });
  assert.deepEqual(hookPayloadFor('c', payload), { sessionId: 'c1', ext: null });
  assert.deepEqual(hookPayloadFor('a', { sessionId: 'c1', ext: null }), { sessionId: 'c1', ext: null });
  const noExt = { sessionId: 'c1' };
  assert.equal(hookPayloadFor('a', noExt), noExt);
});

test('a list setting is accepted, maxItems only on a list, and hidden must be a boolean', () => {
  const LIST = { key: 'hiddenChips', type: 'list', label: 'Hidden chips' };
  assert.ok(validateManifest(manifest({ settings: [{ ...LIST, maxItems: 200, hidden: true }] })));
  assert.ok(validateManifest(manifest({ settings: [{ key: 'auto', type: 'toggle', label: 'Auto', hidden: false }] })));
  rejects(manifest({ settings: [{ ...LIST, maxItems: 0 }] }), /settings.hiddenChips.maxItems must be a positive integer/);
  rejects(manifest({ settings: [{ ...LIST, maxItems: 501 }] }), /settings.hiddenChips.maxItems must not exceed 500/);
  rejects(manifest({ settings: [{ key: 'name', type: 'text', label: 'Name', maxItems: 3 }] }), /settings.name.maxItems is only valid on a list setting/);
  rejects(manifest({ settings: [{ ...LIST, hidden: 'yes' }] }), /settings.hiddenChips.hidden must be a boolean/);
  assert.ok(validateManifest(manifest({ settings: [{ key: 'auto', type: 'toggle', label: 'Auto', onWhenUnset: true }] })));
  rejects(manifest({ settings: [{ key: 'auto', type: 'toggle', label: 'Auto', onWhenUnset: 'yes' }] }), /settings.auto.onWhenUnset must be a boolean/);
  rejects(manifest({ settings: [{ key: 'name', type: 'text', label: 'Name', onWhenUnset: true }] }), /settings.name.onWhenUnset is only valid on a toggle setting/);
});

test('a client-only capability is accepted in requires and rides the announcement', () => {
  assert.ok(validateManifest(manifest({ requires: ['cards:hideChips'] })));
  rejects(manifest({ requires: ['cards:teleport'] }), /unknown capability "cards:teleport" \(known: .*cards:hideChips/);
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ client: 'public/index.js', handlers: [], requires: ['cards:hideChips'] })] });
  assert.deepEqual(out.clientManifest, [{ id: 'fake', client: '/ext/fake/index.js', requires: ['cards:hideChips'] }]);
});

test('board:wasm-worker is held only while an enabled extension declares it', () => {
  assert.equal(BOARD_WASM_WORKER, 'board:wasm-worker');
  assert.ok(validateManifest(manifest({ requires: [BOARD_WASM_WORKER] })));
  const holder = () => manifest({ client: 'public/index.js', requires: [BOARD_WASM_WORKER] });
  const plain = manifest({ id: 'other', label: 'Other', dir: path.join(HERE, 'other'), tools: [], handlers: [], stores: {}, skills: [], requires: ['cards:hideChips'] });
  assert.equal(enabledHolds(loadExtensions({ cfg: {}, builtin: [plain] }), BOARD_WASM_WORKER), false, 'nobody declares it');
  assert.equal(enabledHolds(loadExtensions({ cfg: { extensions: { fake: false } }, builtin: [holder(), plain] }), BOARD_WASM_WORKER), false, 'its holder is off');

  const out = loadExtensions({ cfg: {}, builtin: [holder(), plain] });
  assert.equal(enabledHolds(out, BOARD_WASM_WORKER), true);
  unregisterExtension(out, 'fake');
  assert.equal(enabledHolds(out, BOARD_WASM_WORKER), false, 'disabled live');
  registerExtension(out, holder(), { cfg: {} });
  assert.equal(enabledHolds(out, BOARD_WASM_WORKER), true, 'enabled live');
  quarantineExtension(out, 'fake', 'store factory threw');
  assert.equal(enabledHolds(out, BOARD_WASM_WORKER), false, 'quarantined');
  registerExtension(out, holder(), { cfg: {} });
  unregisterExtension(out, 'fake', { remove: true });
  assert.equal(enabledHolds(out, BOARD_WASM_WORKER), false, 'uninstalled');
});

// --- onTaskDelete ---

test('onTaskDelete must be a function', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ onTaskDelete: 'nope' })] });
  assert.match(out.list[0].quarantine, /onTaskDelete must be a function/);
});

test('onTaskDelete: each enabled extension is told with its own host, after the call, and a throw is isolated', async () => {
  const seen = [];
  const errs = [];
  const loaded = loadExtensions({ cfg: {}, builtin: [
    manifest({ id: 'a', tools: [], handlers: [], stores: {}, graph: undefined, session: undefined, skills: [], onTaskDelete: ({ taskId, host }) => { seen.push(['a', taskId, host.id]); } }),
    manifest({ id: 'b', tools: [], handlers: [], stores: {}, graph: undefined, session: undefined, skills: [], onTaskDelete: () => { throw new Error('boom'); } }),
    manifest({ id: 'c', tools: [], handlers: [], stores: {}, graph: undefined, session: undefined, skills: [], onTaskDelete: async ({ taskId, host }) => { seen.push(['c', taskId, host.id]); } }),
  ] });
  const fire = createTaskDeleteNotifier(loaded, (id) => ({ id }), (...a) => errs.push(a));
  await fire('t_1');
  assert.deepEqual(seen, [['a', 't_1', 'a'], ['c', 't_1', 'c']]);
  assert.equal(errs.length, 1);
  assert.match(errs[0][0], /\[ext:b\] onTaskDelete failed/);
});

test('onTaskDelete: disabled and quarantined extensions are never asked, and unregister takes the hook back', async () => {
  const seen = [];
  const hook = (id) => ({ taskId }) => { seen.push([id, taskId]); };
  const base = { tools: [], handlers: [], stores: {}, graph: undefined, session: undefined, skills: [] };
  const loaded = loadExtensions({ cfg: { extensions: { off: false } }, builtin: [
    manifest({ ...base, id: 'on', onTaskDelete: hook('on') }),
    manifest({ ...base, id: 'off', onTaskDelete: hook('off') }),
    manifest({ ...base, id: 'bad', label: '', onTaskDelete: hook('bad') }),
  ] });
  const fire = createTaskDeleteNotifier(loaded, (id) => ({ id }));
  await fire('t_1');
  assert.deepEqual(seen, [['on', 't_1']]);
  unregisterExtension(loaded, 'on');
  await fire('t_2');
  assert.deepEqual(seen, [['on', 't_1']]);
});

// ── `runtimes` — extension-contributed runtimes (server/runtimes/index.js) ──
const CORE_RUNTIMES = { coreRuntimeIds: ['local', 'devcontainer'] };
const toyRuntime = (overrides = {}) => ({ id: 'toyrt', label: 'Toy', wrapLaunch: async ({ inner }) => inner, ...overrides });

test('a valid runtime stages: claimed in _reg, tagged on out.runtimes, listed {id,label} on the entry and the graph', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ runtimes: [toyRuntime()] })], ...CORE_RUNTIMES });
  assert.equal(out.list[0].quarantine, null);
  assert.ok(out._reg.runtimeIds.has('toyrt'));
  assert.deepEqual(out.runtimes.map((r) => [r.id, r.extId, typeof r.wrapLaunch]), [['toyrt', 'fake', 'function']]);
  assert.deepEqual(out.list[0].runtimes, [{ id: 'toyrt', label: 'Toy', ownsModel: false, ownLaunch: false, agents: ['claude'], location: false }]);
  assert.deepEqual(extensionsForGraph(out.list, () => true)[0].runtimes, [{ id: 'toyrt', label: 'Toy', ownsModel: false, ownLaunch: false, agents: ['claude'], location: false }]);
});

test('a runtime that defines validateModel is listed with ownsModel: true, for api.dispatch.submit', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ runtimes: [toyRuntime({ validateModel: () => null })] })], ...CORE_RUNTIMES });
  assert.deepEqual(extensionsForGraph(out.list, () => true)[0].runtimes, [{ id: 'toyrt', label: 'Toy', ownsModel: true, ownLaunch: false, agents: ['claude'], location: false }]);
});

test('a runtime\'s agents ride to the graph, for the dialog to gate the option by', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ runtimes: [toyRuntime({ agents: ['claude', 'codex'] })] })], ...CORE_RUNTIMES });
  assert.equal(out.list[0].quarantine, null);
  assert.deepEqual(extensionsForGraph(out.list, () => true)[0].runtimes, [{ id: 'toyrt', label: 'Toy', ownsModel: false, ownLaunch: false, agents: ['claude', 'codex'], location: false }]);
});

test('a bad runtime agents list quarantines', () => {
  rejects(manifest({ runtimes: [toyRuntime({ agents: 'codex' })] }), /runtime toyrt agents must be a non-empty array of agent ids/);
  rejects(manifest({ runtimes: [toyRuntime({ agents: [] })] }), /agents must be a non-empty array/);
  rejects(manifest({ runtimes: [toyRuntime({ agents: ['codex', ''] })] }), /agents must be a non-empty array/);
  rejects(manifest({ runtimes: [toyRuntime({ agents: ['codex', 'codex'] })] }), /runtime toyrt agents has a duplicate/);
  assert.ok(validateManifest(manifest({ runtimes: [toyRuntime({ agents: ['codex'] })] })));
});

test('a runtime colliding with a built-in quarantines the extension', () => {
  rejects(manifest({ runtimes: [toyRuntime({ id: 'local' })] }), /Extension fake: runtime id "local" is already registered/, CORE_RUNTIMES);
  rejects(manifest({ runtimes: [toyRuntime({ id: 'devcontainer' })] }), /runtime id "devcontainer" is already registered/, CORE_RUNTIMES);
});

test('two extensions naming one runtime quarantine the second, leaving the first intact', () => {
  const out = loadExtensions({
    cfg: {},
    builtin: [manifest({ runtimes: [toyRuntime()] }), manifest({ id: 'other', tools: [], handlers: [], stores: {}, runtimes: [toyRuntime()] })],
    ...CORE_RUNTIMES,
  });
  assert.equal(out.list[0].quarantine, null);
  assert.match(out.list[1].quarantine, /runtime id "toyrt" is already registered/);
  assert.deepEqual(out.runtimes.map((r) => r.extId), ['fake']);
  assert.deepEqual(extensionsForGraph(out.list, () => true)[1].runtimes, []);
});

test('a bad runtime shape quarantines', () => {
  rejects(manifest({ runtimes: {} }), /runtimes must be an array/);
  rejects(manifest({ runtimes: [null] }), /runtimes\[0\] is not an object/);
  rejects(manifest({ runtimes: [toyRuntime({ id: 'Bad_Id' })] }), /runtimes\[0\]\.id must match/);
  rejects(manifest({ runtimes: [toyRuntime({ label: '' })] }), /runtime toyrt label must be a non-empty string/);
  rejects(manifest({ runtimes: [toyRuntime({ wrapLaunch: undefined })] }), /exactly one of wrapLaunch or buildLaunch/);
  rejects(manifest({ runtimes: [toyRuntime({ buildLaunch: async () => '', resumable: false })] }), /exactly one of wrapLaunch or buildLaunch/);
  rejects(manifest({ runtimes: [toyRuntime({ wrapLaunch: undefined, buildLaunch: async () => '' })] }), /uses buildLaunch, so it must declare resumable: false/);
  rejects(manifest({ runtimes: [toyRuntime({ wrapLaunch: undefined, buildLaunch: async () => '', resumable: true })] }), /must declare resumable: false/);
  rejects(manifest({ runtimes: [toyRuntime({ deliver: 'yes' })] }), /runtime toyrt deliver must be a function/);
  rejects(manifest({ runtimes: [toyRuntime({ preflight: {} })] }), /runtime toyrt preflight must be a function/);
  rejects(manifest({ runtimes: [toyRuntime({ launchStatus: 'ok' })] }), /runtime toyrt launchStatus must be a function/);
  rejects(manifest({ runtimes: [toyRuntime({ cost: { usd: 1 } })] }), /runtime toyrt cost must be a function/);
  rejects(manifest({ runtimes: [toyRuntime({ resumable: 'no' })] }), /runtime toyrt resumable must be a boolean/);
  rejects(manifest({ runtimes: [toyRuntime({ skipsHostResumeGuard: 1 })] }), /skipsHostResumeGuard must be a boolean/);
  rejects(manifest({ runtimes: [toyRuntime({ liveByTmux: 'yes' })] }), /runtime toyrt liveByTmux must be a boolean/);
  assert.ok(validateManifest(manifest({ runtimes: [toyRuntime({ liveByTmux: true })] })));
  rejects(manifest({ runtimes: [toyRuntime(), toyRuntime({ label: 'Again' })] }), /duplicate runtime id "toyrt"/);
  assert.ok(validateManifest(manifest({ runtimes: [toyRuntime({ cost: async () => null })] })));
  assert.ok(validateManifest(manifest({ runtimes: [toyRuntime({ location: { provision: async () => ({}) } })] })));
  assert.ok(validateManifest(manifest({ runtimes: [toyRuntime({ location: { provision: async () => ({}), open: () => ({}), suspend: async () => {}, resume: async () => {}, delete: async () => {}, unpushed: async () => [], transcript: async () => '', diff: async () => null, codexId: async () => null, suspendIdleHours: 2 } })] })));
  assert.ok(validateManifest(manifest({ runtimes: [toyRuntime({ location: { provision: async () => ({}), suspendIdleHours: () => 1 } })] })));
  rejects(manifest({ runtimes: [toyRuntime({ location: 'remote' })] }), /runtime toyrt location must be an object/);
  rejects(manifest({ runtimes: [toyRuntime({ location: { open: () => ({}) } })] }), /location\.provision must be a function/);
  rejects(manifest({ runtimes: [toyRuntime({ location: { provision: async () => ({}), suspend: 1 } })] }), /location\.suspend must be a function/);
  rejects(manifest({ runtimes: [toyRuntime({ location: { provision: async () => ({}), diff: 'x' } })] }), /location\.diff must be a function/);
  rejects(manifest({ runtimes: [toyRuntime({ location: { provision: async () => ({}), handle: () => ({}) } })] }), /location\.handle is not a location hook/);
  rejects(manifest({ runtimes: [toyRuntime({ location: { provision: async () => ({}), suspendIdleHours: -1 } })] }), /suspendIdleHours must be a non-negative number or a function/);
  rejects(manifest({ runtimes: [toyRuntime({ wrapLaunch: undefined, buildLaunch: async () => '', resumable: false, location: { provision: async () => ({}) } })] }), /location needs wrapLaunch/);
  assert.ok(validateManifest(manifest({ runtimes: [toyRuntime({ wrapLaunch: undefined, buildLaunch: async () => '', resumable: false, deliver: async () => ({ ok: true }) })] })));
});

test('unregister releases a runtime id, so a re-enable re-stages it', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ runtimes: [toyRuntime()] })], ...CORE_RUNTIMES });
  unregisterExtension(out, 'fake');
  assert.equal(out._reg.runtimeIds.has('toyrt'), false);
  assert.ok(out._reg.runtimeIds.has('local'), 'a built-in id is never released');
  assert.deepEqual(out.runtimes, []);
  assert.deepEqual(out.list[0].runtimes, []);
  registerExtension(out, manifest({ runtimes: [toyRuntime()] }), { cfg: {} });
  assert.deepEqual(out.runtimes.map((r) => r.id), ['toyrt']);
  assert.deepEqual(out.list[0].runtimes, [{ id: 'toyrt', label: 'Toy', ownsModel: false, ownLaunch: false, agents: ['claude'], location: false }]);
});

test('a disabled extension claims no runtime id', () => {
  const out = loadExtensions({
    cfg: { extensions: { fake: false } },
    builtin: [manifest({ runtimes: [toyRuntime()] }), manifest({ id: 'other', tools: [], handlers: [], stores: {}, runtimes: [toyRuntime()] })],
    ...CORE_RUNTIMES,
  });
  assert.deepEqual(out.list[0].runtimes, []);
  assert.equal(out.list[1].quarantine, null);
  assert.deepEqual(out.runtimes.map((r) => r.extId), ['other']);
});

test('onTaskDelete: an extension with no façade at fire time is skipped', async () => {
  const seen = [];
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ tools: [], handlers: [], stores: {}, graph: undefined, session: undefined, skills: [], onTaskDelete: ({ taskId }) => { seen.push(taskId); } })] });
  await createTaskDeleteNotifier(loaded, () => undefined)('t_1');
  assert.deepEqual(seen, []);
});

// ── `keybindings` — the disclosure half of api.keys.bind ──
test('keybindings must be an array of { combo, scope } with a parsable combo and a known scope', () => {
  rejects(manifest({ keybindings: 'ctrl+k' }), /Extension fake: keybindings must be an array of \{ combo, scope \}/);
  rejects(manifest({ keybindings: [{ combo: 'ctrl+k' }] }), /keybindings must be an array of \{ combo, scope \}/);
  rejects(manifest({ keybindings: [{ combo: 'hyper+k', scope: 'board' }] }), /keybindings: unknown modifier "hyper"/);
  rejects(manifest({ keybindings: [{ combo: 'ctrl+k', scope: 'everywhere' }] }), /keybindings: unknown scope "everywhere" \(known: dispatch, modal, board, global\)/);
  assert.ok(validateManifest(manifest({ keybindings: [{ combo: 'mod+shift+l', scope: 'dispatch' }, { combo: 'ctrl+cmd+k', scope: 'global' }] })));
});

test('declared keybindings land on the announcement and the graph as copies, omitted when empty', () => {
  const ext = manifest({ client: 'public/index.js', keybindings: [{ combo: 'ctrl+cmd+k', scope: 'global' }] });
  const out = loadExtensions({ cfg: {}, builtin: [ext] });
  ext.keybindings.push({ combo: 'ctrl+cmd+j', scope: 'global' });
  assert.deepEqual(out.clientManifest, [{ id: 'fake', client: '/ext/fake/index.js', handlerTypes: ['fake-do'], keybindings: [{ combo: 'ctrl+cmd+k', scope: 'global' }] }]);
  assert.deepEqual(extensionsForGraph(out.list, () => true)[0].keybindings, [{ combo: 'ctrl+cmd+k', scope: 'global' }]);
  const none = loadExtensions({ cfg: {}, builtin: [manifest({ client: 'public/index.js', handlers: [] })] });
  assert.deepEqual(none.clientManifest, [{ id: 'fake', client: '/ext/fake/index.js' }]);
});

test('earlyAdopter: a plain branch reaches the graph and the client announcement; anything else quarantines', () => {
  rejects(manifest({ earlyAdopter: 'next' }), /Extension fake: earlyAdopter must be \{ branch \}/);
  rejects(manifest({ earlyAdopter: { branch: '--upload-pack=x' } }), /earlyAdopter must be \{ branch \}/);
  rejects(manifest({ earlyAdopter: {} }), /earlyAdopter must be \{ branch \}/);

  const plain = loadExtensions({ cfg: {}, builtin: [manifest({ client: 'public/index.js' })] });
  assert.equal(extensionsForGraph(plain.list)[0].earlyAdopter, null, 'no block, no facts');
  assert.ok(!('earlyAdopter' in plain.clientManifest[0]), 'and the announcement is unchanged');

  const provenance = { originUrl: 'https://example.invalid/x.git', sha: 'a'.repeat(40), earlyAdopter: true };
  const ea = loadExtensions({ cfg: {}, builtin: [manifest({ client: 'public/index.js', earlyAdopter: { branch: 'next' }, provenance })] });
  assert.deepEqual(extensionsForGraph(ea.list)[0].earlyAdopter, { branch: 'next', enabled: true });
  assert.deepEqual(ea.clientManifest[0].earlyAdopter, { branch: 'next', enabled: true });
  ea.list[0].provenance = { ...provenance, earlyAdopter: false };
  assert.deepEqual(extensionsForGraph(ea.list)[0].earlyAdopter, { branch: 'next', enabled: false }, 'the graph reads the live opt-in');
});

test('themes must be a path inside the manifest dir', () => {
  rejects(manifest({ themes: '../themes' }), /themes "\.\.\/themes" must resolve inside .*fake/);
  rejects(manifest({ themes: '/etc' }), /must resolve inside/);
  rejects(manifest({ themes: '.' }), /must resolve inside/);
  rejects(manifest({ themes: 42 }), /themes must be a relative path string/);
  rejects(manifest({ themes: 'themes', dir: undefined }), /themes requires the manifest to export its absolute `dir`/);
  assert.ok(validateManifest(manifest({ themes: 'themes' })));
});

test('an enabled extension\'s themes dir is staged in list order and released on disable', () => {
  const a = manifest({ id: 'a', stores: {}, handlers: [], tools: [], skills: [], graph: undefined, session: undefined, themes: 'themes', dir: path.join(HERE, 'a') });
  const b = { ...a, id: 'b', dir: path.join(HERE, 'b') };
  const out = loadExtensions({ cfg: {}, builtin: [a, b] });
  assert.deepEqual(out.themeDirs, [{ id: 'a', dir: path.join(HERE, 'a', 'themes'), toggles: {} }, { id: 'b', dir: path.join(HERE, 'b', 'themes'), toggles: {} }]);
  unregisterExtension(out, 'a');
  assert.deepEqual(out.themeDirs.map((t) => t.id), ['b']);
  registerExtension(out, a, { cfg: {} });
  assert.deepEqual(out.themeDirs.map((t) => t.id), ['a', 'b']);
  const off = loadExtensions({ cfg: { extensions: { a: false } }, builtin: [a, b] });
  assert.deepEqual(off.themeDirs.map((t) => t.id), ['b']);
});

test('a toggle def\'s `theme` must name a theme id on a manifest with themes, once', () => {
  const toggle = (extra) => ({ key: 'pink', type: 'toggle', label: 'Pink', theme: 'pink', ...extra });
  assert.ok(validateManifest(manifest({ themes: 'themes', settings: [toggle()] })));
  rejects(manifest({ settings: [toggle()] }), /settings\.pink\.theme requires the manifest's themes/);
  rejects(manifest({ themes: 'themes', settings: [toggle({ type: 'text' })] }), /theme is only valid on a toggle setting/);
  rejects(manifest({ themes: 'themes', settings: [toggle({ theme: 'Pink!' })] }), /theme must be a theme id/);
  rejects(manifest({ themes: 'themes', settings: [toggle(), toggle({ key: 'pinkToo' })] }), /already switched by another setting/);
});

test('themeSources stages each theme toggle and reads it at call time: false is off, unset is on', () => {
  const a = manifest({ id: 'a', stores: {}, handlers: [], tools: [], skills: [], graph: undefined, session: undefined, themes: 'themes', dir: path.join(HERE, 'a'),
    settings: [{ key: 'pink', type: 'toggle', label: 'Pink', theme: 'pink' }, { key: 'pixelCats', type: 'toggle', label: 'Pixel Cats', theme: 'pixel-cats' }] });
  const out = loadExtensions({ cfg: {}, builtin: [a] });
  assert.deepEqual(out.themeDirs[0].toggles, { pink: 'pink', 'pixel-cats': 'pixelCats' });
  let values = {};
  const read = () => themeSources(out.themeDirs, (id) => (id === 'a' ? values : {}));
  assert.deepEqual(read(), [{ id: 'a', dir: path.join(HERE, 'a', 'themes'), off: [] }]);
  values = { pink: true, pixelCats: false };
  assert.deepEqual(read()[0].off, ['pixel-cats']);
  values = { pink: false };
  assert.deepEqual(read()[0].off, ['pink']);
});


test('runtime announcement and graph identify own-launch and wrapping runtimes', () => {
  const out = loadExtensions({ cfg: {}, builtin: [manifest({ runtimes: [
    toyRuntime({ id: 'own', label: 'Own', wrapLaunch: undefined, buildLaunch: async () => 'x', resumable: false }),
    toyRuntime(),
  ] })], ...CORE_RUNTIMES });
  assert.equal(out.list[0].quarantine, null);
  assert.deepEqual(out.list[0].runtimes.map(({ id, ownLaunch }) => ({ id, ownLaunch })), [
    { id: 'own', ownLaunch: true }, { id: 'toyrt', ownLaunch: false },
  ]);
  assert.deepEqual(extensionsForGraph(out.list, () => true)[0].runtimes.map(({ id, ownLaunch }) => ({ id, ownLaunch })), [
    { id: 'own', ownLaunch: true }, { id: 'toyrt', ownLaunch: false },
  ]);
});

// ---- telemetry (1.72.0) ----------------------------------------------------
test('a telemetry declaration needs its capability, a valid shape, and never the id core', () => {
  const events = { 'thing.done': { v: 1, fields: { n: { int: [0, 9] } } } };
  const sinks = [{ id: 'main', endpoint: 'https://collector.example.com/v1/events', accepts: ['*'] }];
  rejects(manifest({ telemetry: { events } }), /telemetry\.events needs the telemetry:emit capability/);
  rejects(manifest({ telemetry: { sinks }, requires: ['telemetry:emit'] }), /telemetry\.sinks is not supported/);
  rejects(manifest({ requires: ['telemetry:sink'] }), /unknown capability "telemetry:sink"/);
  rejects(manifest({ telemetry: { events: { e: { v: 1, fields: { prompt: 'string' } } } }, requires: ['telemetry:emit'] }), /unknown type "string"/);
  rejects(manifest({ id: 'core' }), /id "core" is reserved/);
  rejects(manifest({ version: 'one' }), /version must be a version/);
});

test('a valid telemetry declaration is carried normalised on the entry, with the manifest version', () => {
  const out = loadExtensions({
    cfg: {},
    builtin: [manifest({
      requires: ['telemetry:emit'],
      version: '1.2.3',
      telemetry: {
        events: { 'thing.done': { v: 1, fields: { n: { int: [0, 9] } } } },
      },
    })],
  });
  const [e] = out.list;
  assert.equal(e.quarantine, null);
  assert.equal(e.version, '1.2.3');
  assert.deepEqual(e.telemetry.events, { 'thing.done': { v: 1, fields: { n: { t: 'int', min: 0, max: 9, nullable: false } } } });
});

test('spawn hooks register and unload through manifest hooks', () => {
  const hooks = { 'session.beforeSpawn': () => ({}), 'session.spawned': () => {} };
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ hooks })] });
  for (const name of Object.keys(hooks)) assert.equal(loaded.hooks[name].length, 1);
  unregisterExtension(loaded, loaded.list[0].id);
  for (const name of Object.keys(hooks)) assert.deepEqual(loaded.hooks[name], []);
});


test('graph receipts explicitly name the loaded commit', () => {
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ external: true, provenance: { sha: 'a'.repeat(40) } })] });
  const [row] = extensionsForGraph(loaded.list, () => true, () => ({}), { fake: { sha: 'b'.repeat(40) } });
  assert.equal(row.runningSha, 'a'.repeat(40));
  assert.equal(row.installedSha, 'b'.repeat(40));
  assert.equal(row.restartPending, true);
  const restarted = loadExtensions({ cfg: {}, builtin: [manifest({ external: true, provenance: { sha: 'b'.repeat(40) } })] });
  const [after] = extensionsForGraph(restarted.list, () => true, () => ({}), { fake: { sha: 'b'.repeat(40) } });
  assert.equal(after.runningSha, after.installedSha);
  assert.equal(after.restartPending, false);
});


test('graph pin state and auto-update reason follow the installed record until unpinned', () => {
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ external: true, provenance: { sha: 'a'.repeat(40), ref: 'v0' } })] });
  const row = (record) => extensionsForGraph(loaded.list, () => true, () => ({}), { fake: record })[0];
  assert.equal(row({ sha: 'b'.repeat(40), ref: 'v1' }).pinnedRef, 'v1');
  assert.match(row({ sha: 'b'.repeat(40), ref: 'v1' }).autoUpdateBlocked, /pinned to v1/i);
  assert.equal(row({ sha: 'b'.repeat(40) }).pinnedRef, null);
  assert.equal(row({ sha: 'b'.repeat(40) }).autoUpdateBlocked, null);
});

test('toolPolicy must be a function, and an enabled extension contributes it until unregistered', () => {
  assert.throws(() => validateManifest(manifest({ toolPolicy: { rules: [] } })), /toolPolicy must be a function/);
  const fn = () => ({ rules: [] });
  const loaded = loadExtensions({ cfg: {}, builtin: [manifest({ toolPolicy: fn })] });
  assert.deepEqual(loaded.toolPolicies, [{ id: 'fake', fn }]);
  assert.equal(loaded.list[0].toolPolicy, true);
  unregisterExtension(loaded, 'fake');
  assert.deepEqual(loaded.toolPolicies, []);
  const off = loadExtensions({ cfg: { extensions: { fake: false } }, builtin: [manifest({ toolPolicy: fn })] });
  assert.deepEqual(off.toolPolicies, []);
  assert.equal(off.list[0].toolPolicy, true, 'the row still says the manifest declares one');
  assert.equal(extensionsForGraph(off.list, () => false)[0].toolPolicy, true);
});

test('headlessTools: declared tool names, each needing agents:headless-tool', () => {
  const ok = manifest({ requires: ['agents:headless-tool'], headlessTools: [{ tool: 'mcp__claude_ai_Slack__slack_send_message', source: 'claudeai' }] });
  assert.doesNotThrow(() => validateManifest(ok));
  const loaded = loadExtensions({ cfg: {}, builtin: [ok] });
  assert.deepEqual(loaded.list[0].headlessTools, [{ tool: 'mcp__claude_ai_Slack__slack_send_message', source: 'claudeai' }]);
  assert.deepEqual(extensionsForGraph(loaded.list)[0].headlessTools, [{ tool: 'mcp__claude_ai_Slack__slack_send_message', source: 'claudeai' }]);
  assert.throws(() => validateManifest(manifest({ headlessTools: [{ tool: 'x' }] })), /headlessTools requires the agents:headless-tool capability/);
  assert.throws(() => validateManifest(manifest({ requires: ['agents:headless-tool'], headlessTools: 'x' })), /headlessTools must be an array/);
  assert.throws(() => validateManifest(manifest({ requires: ['agents:headless-tool'], headlessTools: [{ tool: 'two words' }] })), /headlessTools\[0\]\.tool/);
  assert.throws(() => validateManifest(manifest({ requires: ['agents:headless-tool'], headlessTools: [{ tool: 'x', source: '' }] })), /headlessTools\[0\]\.source/);
  assert.throws(() => validateManifest(manifest({ requires: ['agents:headless-tool'], headlessTools: [{ tool: 'x', other: 1 }] })), /unknown key "other"/);
});
