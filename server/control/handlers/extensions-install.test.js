import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createBoardServer } from '../../http-handler.js';
import {
  extInstallHandler, extInstallPendingHandler, extConsentHandler, extUninstallHandler, extCheckUpdatesHandler,
  extSetAutoUpdateHandler, extSetEarlyAdopterHandler, autoUpdateExtension,
  _resetInstallLockForTests, _setInstallRunnersForTests, _agePendingConsentForTests,
} from './extensions-install.js';
import { externalDir, installedDir, generationRoot, tmpDir, readProvenance, putRecord } from '../../extensions/provenance.js';
import { loadExtensions, registerExtension, unregisterExtension } from '../../extensions/index.js';
import { discoverExternal } from '../../extensions/external.js';
import { setExtensionInstallsOffForTest, INSTALLS_OFF_MESSAGE } from '../../extensions/installs.js';
import { extensionEnabledHandler } from './extension-enabled.js';
import { extSettingSetHandler } from './ext-setting-set.js';
import { routeControlMessage } from '../router.js';
import { readConfig, writeConfig } from '../../config-store.js';
import { DATA_DIR } from '../../data-dir.js';
import { HOST_API_VERSION } from '../../host-api/version.js';
import { createExtensionUpdateCheck } from '../../extensions/update-check.js';
import { createUpdateService } from '../../update-service.js';

// AW_DATA_DIR is a per-process temp dir (server/test-setup.js), so every path
// below is throwaway. No git and no npm ever runs: the clone is faked by writing
// the files a clone would have produced, through the module's runner seam —
// never through the incoming frame, which is browser-supplied.
function reset() {
  _resetInstallLockForTests();
  _setInstallRunnersForTests(null);
  fs.rmSync(externalDir(), { recursive: true, force: true });
  // extensions.json is a SIBLING of the extensions dir, not inside it — that
  // separation is the point of the provenance store, so clearing it needs its
  // own line here.
  fs.rmSync(path.join(DATA_DIR, 'extensions.json'), { force: true });
}

// A REAL loaded registry behind the core-owned bag index.js builds (extBag), so
// an install's register/unregister actually mutate something and the test can
// read the result; activate/deactivate are spies, since bringing an extension up
// binds singletons that only exist inside server/index.js. `builtin` entries go
// through the loader, so a bare `{id, external}` becomes the same quarantined
// row discovery would have produced — which is all the uninstall and
// check-updates paths read.
function ctx(builtin = [], { onActivate, onRecord } = {}) {
  const loaded = loadExtensions({ cfg: {}, builtin });
  const calls = { replies: [], broadcasts: [], rebuild: 0, activated: [], deactivated: [], changed: 0, forgot: [] };
  return {
    calls,
    loaded,
    ext: {
      list: loaded.list,
      manifests: loaded._manifests,
      register: (m, o) => registerExtension(loaded, m, o),
      unregister: (id, o) => unregisterExtension(loaded, id, o),
      activate: (id) => { calls.activated.push(id); onActivate?.(id); },
      deactivate: (id) => { calls.deactivated.push(id); },
      quarantine: () => {},
      changed: () => { calls.changed += 1; },
      recordToolPolicies: () => onRecord?.(),
      forgetToolPolicy: (id) => calls.forgot.push(id),
    },
    reply: (o) => calls.replies.push(o),
    broadcast: (o) => calls.broadcasts.push(o),
    rebuild: async () => { calls.rebuild += 1; },
  };
}

function reply(c, type) {
  return c.calls.replies.find((r) => r.type === type);
}

// Stands in for `git clone`: the handler's only contract with it is that the
// destination directory holds the repo afterwards.
// `declared`/`declaredRequires` default to the manifest's own id/requires, which
// is the honest case; a test passes them separately to stage a repo whose
// package.json disclosure and index.js manifest DISAGREE.
function fakeClone({
  id = 'notes', requires = [], lock = true, declaration = true, deps = true, zod = false,
  declaredId = id, declaredRequires = requires, indexThrows = false, defaultEnabled = true,
  range = null, declaredRange = range, earlyAdopter = null, declaredEarlyAdopter = earlyAdopter,
} = {}) {
  return async (_url, dest) => {
    fs.mkdirSync(dest, { recursive: true });
    const body = indexThrows
      ? "throw new Error('index.js executed at disclosure time');\n"
      : `export default {\n  id: ${JSON.stringify(id)},\n  label: 'Notes',\n  description: 'Keeps notes.',\n  author: 'A Colleague',\n  defaultEnabled: ${JSON.stringify(defaultEnabled)},\n  requires: ${JSON.stringify(requires)},\n${range ? `  engines: { wranglerApi: ${JSON.stringify(range)} },\n` : ''}${earlyAdopter ? `  earlyAdopter: { branch: ${JSON.stringify(earlyAdopter)} },\n` : ''}};\n`;
    fs.writeFileSync(path.join(dest, 'index.js'), body);
    fs.writeFileSync(path.join(dest, 'package.json'), JSON.stringify({
      name: 'notes',
      type: 'module',
      ...(deps || zod ? { dependencies: { ...(deps ? { left: '^1.0.0' } : {}), ...(zod ? { zod: '^4.6.7' } : {}) } } : {}),
      ...(declaration ? {
        wranglerExtension: {
          id: declaredId, label: 'Notes', description: 'Keeps notes.', author: 'A Colleague', requires: declaredRequires,
          ...(declaredRange ? { engines: { wranglerApi: declaredRange } } : {}),
          ...(declaredEarlyAdopter ? { earlyAdopter: { branch: declaredEarlyAdopter } } : {}),
        },
      } : {}),
    }));
    if (lock) {
      fs.writeFileSync(path.join(dest, 'package-lock.json'), JSON.stringify({
        lockfileVersion: 3,
        packages: {
          '': { name: 'notes', dependencies: { left: '^1.0.0' } },
          'node_modules/left': { version: '1.0.0' },
          'node_modules/deep': { version: '2.0.0' },
        },
      }));
    }
  };
}

function useFakes(opts = {}) {
  _setInstallRunnersForTests({ clone: fakeClone(opts), head: async () => opts.sha || 'c'.repeat(40), npm: async () => {}, relation: async () => 'upgrade', commits: opts.commits || (async () => ({ commits: [], truncated: false })) });
}

const URL_NOTES = 'https://example.invalid/notes.git';

async function disclose(c, opts = {}) {
  useFakes(opts);
  await extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, c);
  return reply(c, 'ext-install-disclosure');
}

async function install(c, opts = {}, approve = true) {
  const disclosure = await disclose(c, opts);
  await extConsentHandler.handler({ type: 'ext-consent', tempId: disclosure.tempId, approve }, c);
  return disclosure;
}

test('ext-install discloses and installs NOTHING; ext-consent completes it', async () => {
  reset();
  const c = ctx();
  const disclosure = await install(c);
  assert.equal(disclosure.id, 'notes');
  assert.equal(disclosure.label, 'Notes');
  assert.equal(disclosure.description, 'Keeps notes.');
  assert.equal(disclosure.author, 'A Colleague');
  assert.equal(disclosure.update, false);
  assert.deepEqual(disclosure.dependencies, ['left@1.0.0'], 'direct dependencies are listed');
  assert.equal(disclosure.dependencyCount, 2, 'the transitive total is a count, not a list');
  const done = reply(c, 'ext-install-done');
  assert.equal(done.installed, true);
  assert.equal(done.restartRequired, undefined, 'a fresh install goes live in this process');
  assert.equal(done.active, true);
  // Registered AND activated: the row, its contributions and its client asset
  // are all there before the reply lands.
  assert.deepEqual(c.loaded.list.map((e) => e.id), ['notes']);
  assert.deepEqual(c.calls.activated, ['notes']);
  assert.equal(c.calls.changed, 1, 'the router map and the client announcement both ride this');
  assert.ok(fs.existsSync(path.join(installedDir('notes', readProvenance().notes), 'index.js')));
  const record = readProvenance().notes;
  assert.equal(record.originUrl, URL_NOTES);
  assert.deepEqual(record.dependencies, ['deep@2.0.0', 'left@1.0.0']);
  assert.deepEqual(record.requires, []);
  assert.deepEqual(c.calls.broadcasts.map((b) => b.phase), ['cloning', 'resolving', 'disclosed', 'installing', 'done']);
  assert.equal(c.calls.rebuild, 1);
  // The installed tree is exactly what discovery loads at the next boot.
  const found = await discoverExternal();
  assert.deepEqual(found.map((e) => [e.id, e.quarantine]), [['notes', undefined]]);
  reset();
});

test('a rejected consent installs nothing and leaves no staging dir behind', async () => {
  reset();
  const c = ctx();
  await install(c, {}, false);
  assert.equal(reply(c, 'ext-install-done').cancelled, true);
  assert.equal(fs.existsSync(path.join(externalDir(), 'notes')), false);
  assert.deepEqual(fs.readdirSync(tmpDir()), []);
  assert.equal(readProvenance().notes, undefined);
  reset();
});

test('a repository with no package-lock.json is refused, and the staging dir is swept', async () => {
  reset();
  const c = ctx();
  useFakes({ lock: false });
  await assert.rejects(
    () => extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, c),
    /ships no package-lock\.json/,
  );
  assert.deepEqual(fs.readdirSync(tmpDir()), []);
  assert.equal(c.calls.broadcasts.at(-1).phase, 'failed');
  // The lock is released on the failure path, or one bad repository would wedge
  // every later install for the life of the process.
  assert.equal((await install(ctx())).id, 'notes');
  reset();
});

test('a dependency-free repository with no package-lock.json discloses an empty dependency set', async () => {
  reset();
  const c = ctx();
  useFakes({ lock: false, deps: false });
  await extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, c);
  const disclosure = c.calls.replies.find((r) => r.type === 'ext-install-disclosure');
  assert.deepEqual(disclosure.dependencies, []);
  assert.equal(disclosure.dependencyCount, 0);
  reset();
});

test('a refused URL never reaches the clone', async () => {
  reset();
  let cloned = false;
  _setInstallRunnersForTests({ clone: async () => { cloned = true; } });
  await assert.rejects(
    () => extInstallHandler.handler({ type: 'ext-install', url: 'ext::sh -c id' }, ctx()),
    /Refusing repository URL/,
  );
  assert.equal(cloned, false);
  reset();
});

test('one install at a time: a second concurrent attempt is refused, not queued', async () => {
  reset();
  const c = ctx();
  await disclose(c);
  await assert.rejects(
    () => extInstallHandler.handler({ type: 'ext-install', url: 'https://example.invalid/other.git' }, c),
    /waiting for your confirmation/,
  );
  reset();
});

test('an update diffs against the recorded consent, and only a WIDENED requires forces re-consent', async () => {
  reset();
  putRecord({
    id: 'notes',
    originUrl: URL_NOTES,
    sha: 'a'.repeat(40),
    installedAt: new Date().toISOString(),
    requires: ['tasks:read', 'memory:read'],
    dependencies: ['gone@0.1.0', 'left@0.9.0'],
  });

  // Narrowed: nothing new is being asked for, so the recorded consent stands.
  const narrowed = ctx();
  const nd = await disclose(narrowed, { requires: ['tasks:read'] });
  assert.equal(nd.update, true);
  assert.equal(nd.reconsentNeeded, false);
  assert.deepEqual(nd.addedCapabilities, []);
  assert.deepEqual(nd.removedCapabilities, ['memory:read']);
  assert.equal(nd.priorSha, 'a'.repeat(40));
  assert.deepEqual(nd.commits, []);
  assert.equal(nd.commitsTruncated, false);
  // The diff, not the full lists: `left` bumped (direct, so listed), `deep`
  // arrived transitively (counted only), `gone` left the tree entirely.
  assert.deepEqual(nd.addedDependencies, ['left@1.0.0']);
  assert.deepEqual(nd.removedDependencies, ['gone@0.1.0']);
  assert.equal(nd.addedCount, 2);
  assert.equal(nd.removedCount, 2);
  await extConsentHandler.handler({ type: 'ext-consent', tempId: nd.tempId, approve: false }, narrowed);

  const widened = ctx();
  const wd = await disclose(widened, { requires: ['tasks:read', 'sessions:kill'] });
  assert.equal(wd.reconsentNeeded, true);
  assert.deepEqual(wd.addedCapabilities, ['sessions:kill']);
  await extConsentHandler.handler({ type: 'ext-consent', tempId: wd.tempId, approve: true }, widened);
  assert.deepEqual(readProvenance().notes.requires, ['tasks:read', 'sessions:kill'], 'consent is re-recorded at the new set');
  reset();
});

test('a requires widened in place on disk after consent quarantines at the next discovery', async () => {
  reset();
  // A distinct id: Node's ESM cache is per URL, so re-importing a path an
  // earlier test already discovered would serve the OLD module. Real discovery
  // runs once per process, so this is a test artefact rather than a product one.
  await install(ctx(), { id: 'widener', requires: ['tasks:read'] });
  const file = path.join(installedDir('widener', readProvenance().widener), 'index.js');
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('["tasks:read"]', "['tasks:read','sessions:kill']"));
  const found = await discoverExternal();
  assert.match(found[0].quarantine, /widened-and-unconsented requires \(sessions:kill\)/);
  reset();
});

test('ext-uninstall removes the directory and the record, keeps store data, and refuses a builtin', async () => {
  reset();
  await install(ctx());
  const installed = installedDir('notes', readProvenance().notes);
  const c = ctx([{ id: 'notes', external: true }, { id: 'shipped', external: false }]);
  writeConfig({ toolPolicyRequirements: { notes: { since: 'x' }, shipped: { since: 'y' } } });
  await extUninstallHandler.handler({ type: 'ext-uninstall', id: 'notes' }, c);
  assert.deepEqual(Object.keys(readConfig().toolPolicyRequirements), ['shipped'], 'an uninstall clears only its own tool-policy requirement');
  writeConfig({ toolPolicyRequirements: {} });
  assert.equal(fs.existsSync(path.join(externalDir(), 'notes')), false);
  assert.equal(readProvenance().notes, undefined);
  assert.equal(fs.existsSync(installed), false);
  assert.equal(fs.existsSync(generationRoot('notes')), false);
  assert.equal(reply(c, 'ext-uninstall-done').restartRequired, true, 'the module Node already cached is what the restart reclaims');
  // Deregistered immediately, whatever the module cache still holds.
  assert.deepEqual(c.loaded.list.map((e) => e.id), ['shipped']);
  assert.deepEqual(c.calls.deactivated, ['notes']);
  assert.equal(c.calls.changed, 1);
  assert.equal(c.calls.rebuild, 1);
  await assert.rejects(() => extUninstallHandler.handler({ type: 'ext-uninstall', id: 'shipped' }, c), /ships with Agent Wrangler/);
  await assert.rejects(() => extUninstallHandler.handler({ type: 'ext-uninstall', id: 'nope' }, c), /Unknown extension/);
  reset();
});

test('a manifest id that would escape the extensions dir is refused before any write', async () => {
  reset();
  const c = ctx();
  useFakes({ id: '../escape' });
  await assert.rejects(
    () => extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, c),
    /id must match/,
    'validateManifest rejects it at disclosure, so no path is ever built from it',
  );
  assert.deepEqual(fs.readdirSync(tmpDir()), []);
  reset();
});

test('ext-check-updates asks once per installed extension, on demand, and skips a provenance-less one', async () => {
  reset();
  putRecord({ id: 'notes', originUrl: URL_NOTES, sha: 'a'.repeat(40), installedAt: '', requires: [], dependencies: [] });
  const asked = [];
  _setInstallRunnersForTests({ lsRemote: async (url) => { asked.push(url); return 'b'.repeat(40); } });
  const c = ctx([{ id: 'notes', external: true }, { id: 'handdropped', external: true }, { id: 'shipped', external: false }]);
  await extCheckUpdatesHandler.handler({ type: 'ext-check-updates' }, c);
  const { extensions } = reply(c, 'ext-updates');
  assert.deepEqual(asked, [URL_NOTES], 'one ls-remote per updatable extension, and none for a builtin');
  assert.deepEqual(extensions.map((e) => [e.id, e.updatable, e.behind ?? null]), [['notes', true, true], ['handdropped', false, null]]);
  reset();
});

test('disclosure NEVER imports the extension: an index.js that throws on import still discloses', async () => {
  // The security half of the static-declaration rule. `npm ci` has not run at
  // disclosure time either, so a manifest importing a dependency could not be
  // imported even if we wanted to — this repo's index.js throws outright, which
  // is the same thing from the handler's point of view.
  reset();
  const c = ctx();
  const disclosure = await disclose(c, { indexThrows: true });
  assert.equal(disclosure.id, 'notes');
  assert.deepEqual(disclosure.capabilities, []);
  // …and it is the CONSENT step that discovers the bad manifest, with nothing
  // installed and the staging dir gone.
  await assert.rejects(
    extConsentHandler.handler({ type: 'ext-consent', tempId: disclosure.tempId, approve: true }, c),
    /index\.js executed at disclosure time/,
  );
  assert.equal(fs.existsSync(path.join(externalDir(), 'notes')), false);
  assert.deepEqual(fs.readdirSync(tmpDir()), []);
});

test('a repo with no wranglerExtension block is refused, naming what it must declare', async () => {
  reset();
  const c = ctx();
  await assert.rejects(
    (async () => { useFakes({ declaration: false }); await extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, c); })(),
    /wranglerExtension/,
  );
  assert.deepEqual(fs.readdirSync(tmpDir()), []);
});

test('a manifest requiring more than its package.json disclosed fails the install', async () => {
  // The whole point of holding the manifest to the declaration: the human
  // consented to a list, and the code may not quietly take more than that.
  reset();
  const c = ctx();
  const disclosure = await disclose(c, { requires: ['tasks:read', 'sessions:kill'], declaredRequires: ['tasks:read'] });
  assert.deepEqual(disclosure.capabilities, ['tasks:read']);
  await assert.rejects(
    extConsentHandler.handler({ type: 'ext-consent', tempId: disclosure.tempId, approve: true }, c),
    /sessions:kill.*did not disclose/s,
  );
  assert.equal(fs.existsSync(path.join(externalDir(), 'notes')), false);
  assert.equal(readProvenance().notes, undefined);
});

test("a manifest whose id differs from the disclosed one fails the install", async () => {
  reset();
  const c = ctx();
  const disclosure = await disclose(c, { id: 'other', declaredId: 'notes' });
  assert.equal(disclosure.id, 'notes');
  await assert.rejects(
    extConsentHandler.handler({ type: 'ext-consent', tempId: disclosure.tempId, approve: true }, c),
    /does not match what was consented to/,
  );
  assert.equal(fs.existsSync(path.join(externalDir(), 'other')), false);
  assert.equal(fs.existsSync(path.join(externalDir(), 'notes')), false);
});

test('an abandoned consent is reclaimed rather than wedging every later install', async () => {
  // Closing the modal, reloading the board or losing the socket all end a
  // disclosure with nobody to answer it, and the handler is told about none of
  // them. Before this, one of those held the lock until a restart.
  reset();
  const c = ctx();
  const abandoned = await disclose(c);
  await assert.rejects(
    extInstallHandler.handler({ type: 'ext-install', url: 'https://example.invalid/other.git' }, ctx()),
    /waiting for your confirmation/,
  );
  _agePendingConsentForTests();
  const c2 = ctx();
  const fresh = await disclose(c2);
  assert.notEqual(fresh.tempId, abandoned.tempId);
  // The abandoned staging dir went with the lock — only the live one is left.
  assert.deepEqual(fs.readdirSync(tmpDir()), [fresh.tempId]);
});

// A socket that dropped: every frame sent to it is lost. Broadcasts still reach
// whichever board is connected now, which is what `board` collects.
function droppedSocket(board) {
  const c = ctx();
  c.reply = () => {};
  c.broadcast = (o) => board.calls.broadcasts.push(o);
  return c;
}

// The clone runs until the test releases it, so the board can drop and
// reconnect while it is still in flight.
function gatedClone(opts = {}) {
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const inner = fakeClone(opts);
  let clones = 0;
  _setInstallRunnersForTests({
    clone: async (url, dest, o) => { clones += 1; await gate; return inner(url, dest, o); },
    head: async () => 'c'.repeat(40), npm: async () => {}, relation: async () => 'upgrade', commits: async () => ({ commits: [], truncated: false }),
  });
  return { release, clones: () => clones };
}

async function dropDuringClone() {
  const board = ctx();
  const clone = gatedClone();
  const started = extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, droppedSocket(board));
  // Reconnected while the clone is still running: nothing to offer yet, but
  // the board is told an install is under way.
  await extInstallPendingHandler.handler({ type: 'ext-install-pending' }, board);
  assert.deepEqual(board.calls.replies, [{ type: 'ext-install-pending', tempId: null, running: true }]);
  clone.release();
  await started;
  const disclosed = board.calls.broadcasts.find((b) => b.phase === 'disclosed');
  assert.match(disclosed.tempId, /^[0-9a-f]{16}$/, 'the broadcast names the attempt, so the board knows to ask');
  await extInstallPendingHandler.handler({ type: 'ext-install-pending' }, board);
  const disclosure = reply(board, 'ext-install-disclosure');
  assert.equal(disclosure.tempId, disclosed.tempId);
  assert.equal(disclosure.id, 'notes');
  assert.deepEqual(disclosure.capabilities, []);
  return { board, disclosure, clone };
}

test('a disclosure lost to a dropped socket is offered again on reconnect, and approving it installs', async () => {
  reset();
  const { board, disclosure, clone } = await dropDuringClone();
  await extConsentHandler.handler({ type: 'ext-consent', tempId: disclosure.tempId, approve: true }, board);
  assert.equal(reply(board, 'ext-install-done').installed, true);
  assert.ok(fs.existsSync(path.join(installedDir('notes', readProvenance().notes), 'index.js')));
  assert.equal(board.calls.broadcasts.find((b) => b.phase === 'installing').tempId, disclosure.tempId, 'another tab can close its copy of the dialog');
  assert.equal(board.calls.broadcasts.find((b) => b.phase === 'done').tempId, disclosure.tempId);
  assert.equal(clone.clones(), 1);
  reset();
});

test('a disclosure lost to a dropped socket can be cancelled on reconnect, which frees the lock', async () => {
  reset();
  const { board, disclosure } = await dropDuringClone();
  await extConsentHandler.handler({ type: 'ext-consent', tempId: disclosure.tempId, approve: false }, board);
  assert.equal(reply(board, 'ext-install-done').cancelled, true);
  assert.equal(board.calls.broadcasts.find((b) => b.phase === 'cancelled').tempId, disclosure.tempId);
  assert.deepEqual(fs.readdirSync(tmpDir()), []);
  assert.equal(readProvenance().notes, undefined);
  const again = ctx();
  await extInstallPendingHandler.handler({ type: 'ext-install-pending' }, again);
  assert.deepEqual(again.calls.replies, [{ type: 'ext-install-pending', tempId: null, running: false }]);
  assert.equal((await install(ctx())).id, 'notes', 'nothing is left holding the lock');
  reset();
});

test('retrying the same URL while it awaits consent offers the pending disclosure instead of refusing', async () => {
  reset();
  const first = await disclose(ctx());
  let clones = 0;
  _setInstallRunnersForTests({ clone: async () => { clones += 1; } });
  for (const url of [URL_NOTES, 'https://example.invalid/notes', 'https://example.invalid/notes/']) {
    const retry = ctx();
    await extInstallHandler.handler({ type: 'ext-install', url }, retry);
    assert.equal(reply(retry, 'ext-install-disclosure').tempId, first.tempId, url);
  }
  assert.equal(clones, 0, 'nothing is cloned again');
  await assert.rejects(
    extInstallHandler.handler({ type: 'ext-install', url: 'https://example.invalid/Notes.git' }, ctx()),
    /waiting for your confirmation/,
    'a path differing in case may be another repository',
  );
  await assert.rejects(
    extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES, ref: 'v1.0.0' }, ctx()),
    /waiting for your confirmation/,
    'a different ref is a different install',
  );
  await assert.rejects(
    extInstallHandler.handler({ type: 'ext-install', url: 'https://example.invalid/other.git' }, ctx()),
    /waiting for your confirmation/,
  );
  assert.deepEqual(fs.readdirSync(tmpDir()), [first.tempId]);
  reset();
});

test('offering a disclosure again does not extend its lifetime: once expired it is not offered, and is reclaimed', async () => {
  reset();
  const first = await disclose(ctx());
  const offered = ctx();
  await extInstallPendingHandler.handler({ type: 'ext-install-pending' }, offered);
  assert.equal(reply(offered, 'ext-install-disclosure').tempId, first.tempId);
  _agePendingConsentForTests();
  const late = ctx();
  await extInstallPendingHandler.handler({ type: 'ext-install-pending' }, late);
  assert.deepEqual(late.calls.replies, [{ type: 'ext-install-pending', tempId: null, running: false }], 'reconnects and Settings opens cannot keep it alive');
  const retry = ctx();
  await disclose(retry);
  const fresh = reply(retry, 'ext-install-disclosure');
  assert.notEqual(fresh.tempId, first.tempId, 'a retry after expiry clones afresh rather than reviving the old one');
  assert.deepEqual(fs.readdirSync(tmpDir()), [fresh.tempId]);
  reset();
});

test('after approval the install is running: the query says so, and neither a retry nor the TTL can take the lock', async () => {
  reset();
  const c = ctx();
  const disclosure = await disclose(c);
  let release;
  const npmGate = new Promise((resolve) => { release = resolve; });
  _setInstallRunnersForTests({ clone: fakeClone(), head: async () => 'c'.repeat(40), npm: () => npmGate, relation: async () => 'upgrade', commits: async () => ({ commits: [], truncated: false }) });
  const approving = extConsentHandler.handler({ type: 'ext-consent', tempId: disclosure.tempId, approve: true }, c);
  const q = ctx();
  await extInstallPendingHandler.handler({ type: 'ext-install-pending' }, q);
  assert.deepEqual(q.calls.replies, [{ type: 'ext-install-pending', tempId: null, running: true }], 'npm ci is in flight');
  await assert.rejects(extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, ctx()), /already running/);
  _agePendingConsentForTests();
  await assert.rejects(
    extInstallHandler.handler({ type: 'ext-install', url: 'https://example.invalid/other.git' }, ctx()),
    /already running/,
    'a slow npm ci is not an abandoned disclosure',
  );
  release();
  await approving;
  assert.equal(reply(c, 'ext-install-done').installed, true);
  const after = ctx();
  await extInstallPendingHandler.handler({ type: 'ext-install-pending' }, after);
  assert.deepEqual(after.calls.replies, [{ type: 'ext-install-pending', tempId: null, running: false }]);
  reset();
});

test('retrying the same URL while it is still cloning is refused, and the query offers nothing', async () => {
  reset();
  const clone = gatedClone();
  const started = extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, ctx());
  await assert.rejects(extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, ctx()), /already running/);
  const q = ctx();
  await extInstallPendingHandler.handler({ type: 'ext-install-pending' }, q);
  assert.equal(reply(q, 'ext-install-disclosure'), undefined);
  clone.release();
  await started;
  assert.equal(clone.clones(), 1);
  reset();
});

// An UPDATE keeps restart semantics deliberately: Node cannot unload the old
// module, so activating the new one would run two versions of one extension at
// once. Any id already carrying a row takes this path, a quarantined one
// included — a fix-by-reinstall still needs the restart.
test('an id a builtin owns is refused before disclosure, with or without a saved install record', async () => {
  for (const record of [null, { id: 'notes', originUrl: URL_NOTES, sha: 'a'.repeat(40), generation: '0123456789abcdef', requires: [] }]) {
    reset();
    if (record) putRecord(record);
    const before = readProvenance().notes ?? null;
    const c = ctx([{ id: 'notes', label: 'Notes', external: false }]);
    useFakes();
    await assert.rejects(() => extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, c), /Notes is built in to Agent Wrangler, so it cannot be installed/);
    assert.equal(reply(c, 'ext-install-disclosure'), undefined);
    assert.deepEqual(readProvenance().notes ?? null, before, 'a saved record is left exactly as it was');
    assert.equal(fs.existsSync(generationRoot('notes')), false);
    assert.deepEqual(fs.readdirSync(tmpDir()), [], 'the staging dir is swept');
  }
  reset();
});

test('a builtin that appears between disclosure and consent still refuses the install', async () => {
  reset();
  const disclosure = await disclose(ctx());
  const c = ctx([{ id: 'notes', label: 'Notes', external: false }]);
  await assert.rejects(() => extConsentHandler.handler({ type: 'ext-consent', tempId: disclosure.tempId, approve: true }, c), /built in to Agent Wrangler/);
  assert.equal(reply(c, 'ext-install-done'), undefined);
  assert.equal(readProvenance().notes, undefined);
  assert.equal(fs.existsSync(generationRoot('notes')), false);
  reset();
});

test('an id folded into core is refused before disclosure', async () => {
  reset();
  const c = ctx();
  useFakes({ id: 'aw-codex-policy' });
  await assert.rejects(() => extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, c), /built in now/);
  assert.equal(reply(c, 'ext-install-disclosure'), undefined);
  assert.equal(readProvenance()['aw-codex-policy'], undefined);
  reset();
});

test('installing over an id that already has a row is an update: restart, not live', async () => {
  reset();
  const c = ctx([{ id: 'notes', label: 'Notes', defaultEnabled: true, external: true }]);
  await install(c);
  const done = reply(c, 'ext-install-done');
  assert.equal(done.installed, true);
  assert.equal(done.restartRequired, true);
  assert.equal(c.calls.broadcasts.at(-1).restartRequired, true, 'the progress line says so too');
  assert.deepEqual(c.calls.activated, [], 'the new module is never brought up beside the old one');
  assert.equal(c.calls.changed, 0);
  assert.ok(fs.existsSync(path.join(installedDir('notes', readProvenance().notes), 'index.js')), 'the files still land');
  reset();
});

// Config, not the install button, decides whether it RUNS — the same rule boot
// applies, so an install can never leave the process in a state a restart would
// not reproduce.
test('an extension config says is off installs registered-but-inactive, and says so', async () => {
  reset();
  const c = ctx();
  await install(c, { defaultEnabled: false });
  const done = reply(c, 'ext-install-done');
  assert.equal(done.installed, true);
  assert.equal(done.active, false);
  assert.deepEqual(c.loaded.list.map((e) => [e.id, e.enabled]), [['notes', false]]);
  assert.deepEqual(c.calls.activated, []);
  assert.equal(c.calls.changed, 1, 'the row is new even though nothing is running');
  reset();
});

// Everything or nothing: a manifest that cannot be brought up must leave no
// directory, no provenance record, no row — and must release the install lock.
test('a failure while going live rolls the whole install back', async () => {
  reset();
  const c = ctx([], { onActivate: () => { throw new Error('store factory exploded'); } });
  const disclosure = await disclose(c, { id: 'boom' });
  await assert.rejects(
    () => extConsentHandler.handler({ type: 'ext-consent', tempId: disclosure.tempId, approve: true }, c),
    /store factory exploded/,
  );
  assert.equal(fs.existsSync(path.join(externalDir(), 'boom')), false);
  assert.equal(readProvenance().boom, undefined);
  assert.deepEqual(c.loaded.list, []);
  assert.deepEqual(c.loaded.tools, []);
  assert.equal(c.calls.broadcasts.at(-1).phase, 'failed');
  // The lock is released, or one bad extension wedges every later install.
  assert.equal((await install(ctx())).id, 'notes');
  reset();
});

// The same id, twice in one process: the second import must not come back out
// of Node's ESM cache holding the version that was just deleted from disk.
test('a same-id reinstall after an uninstall goes live again', async () => {
  reset();
  const c = ctx();
  await install(c, { id: 'recycled' });
  await extUninstallHandler.handler({ type: 'ext-uninstall', id: 'recycled' }, c);
  assert.deepEqual(c.loaded.list, []);
  // `reply()` finds the FIRST frame of a type, so the second round needs a
  // clean slate; the registry behind the bag is deliberately the same one.
  c.calls.replies.length = 0;
  await install(c, { id: 'recycled' });
  assert.deepEqual(c.loaded.list.map((e) => e.id), ['recycled'], 'the id was released, so it stages again');
  assert.equal(reply(c, 'ext-install-done').active, true);
  reset();
});

test('an update needing a newer host API is refused before consent, and the installed version is untouched', async () => {
  reset();
  await install(ctx());
  const installedSha = readProvenance().notes.sha;
  const c = ctx([{ id: 'notes', external: true }]);
  useFakes({ range: '^99.0.0', sha: 'd'.repeat(40) });
  await extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, c);
  assert.equal(reply(c, 'ext-install-disclosure'), undefined, 'nothing is offered for consent');
  const refused = reply(c, 'ext-install-incompatible');
  assert.equal(refused.id, 'notes');
  assert.equal(refused.update, true);
  assert.equal(refused.range, '^99.0.0');
  assert.equal(refused.hostVersion, HOST_API_VERSION);
  assert.match(refused.message, new RegExp(`requires a newer Agent Wrangler \\(needs host API \\^99\\.0\\.0, this is ${HOST_API_VERSION.replace(/\./g, '\\.')}\\)`));
  assert.match(refused.message, /installed version was left as it is/);
  assert.equal(c.calls.broadcasts.at(-1).phase, 'failed', 'the failed phase releases the lock and moves Update all on');
  assert.deepEqual(fs.readdirSync(tmpDir()), [], 'the staging clone is discarded');
  assert.equal(readProvenance().notes.sha, installedSha);
  assert.ok(fs.existsSync(path.join(installedDir('notes', readProvenance().notes), 'index.js')));
  // The lock was released, so the next install proceeds.
  assert.ok(await disclose(ctx()));
  reset();
});

test('a fresh install whose range this server does not serve is refused the same way', async () => {
  reset();
  const c = ctx();
  useFakes({ range: '^0.1.0' });
  await extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, c);
  const refused = reply(c, 'ext-install-incompatible');
  assert.equal(refused.update, false);
  assert.match(refused.message, /written for an older Agent Wrangler.*Nothing was installed/s);
  assert.deepEqual(fs.readdirSync(tmpDir()), []);

  const bad = ctx();
  useFakes({ range: 'not a range' });
  await extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, bad);
  assert.match(reply(bad, 'ext-install-incompatible').message, /not a valid semver range/);
  reset();
});

test('a range only the manifest declares is still enforced at consent, before the install is replaced', async () => {
  reset();
  await install(ctx());
  const installedSha = readProvenance().notes.sha;
  const c = ctx([{ id: 'notes', external: true }]);
  const disclosure = await disclose(c, { range: '^99.0.0', declaredRange: null, sha: 'd'.repeat(40) });
  assert.ok(disclosure, 'with no range in package.json the disclosure cannot know');
  await extConsentHandler.handler({ type: 'ext-consent', tempId: disclosure.tempId, approve: true }, c);
  assert.equal(reply(c, 'ext-install-done'), undefined);
  assert.match(reply(c, 'ext-install-incompatible').message, /requires a newer Agent Wrangler/);
  assert.equal(readProvenance().notes.sha, installedSha);
  assert.ok(fs.existsSync(path.join(installedDir('notes', readProvenance().notes), 'index.js')));
  assert.deepEqual(fs.readdirSync(tmpDir()), []);
  assert.equal(c.calls.rebuild, 0);
  reset();
});

test('a range this server serves installs normally', async () => {
  reset();
  const c = ctx();
  await install(c, { range: `^${HOST_API_VERSION}` });
  assert.equal(reply(c, 'ext-install-done').installed, true);
  reset();
});

// Installed, opted in to auto-update, and registered the way boot would have
// left it, so the next install of it is an update.
async function installOptedIn(opts = {}) {
  await install(ctx(), { requires: ['tasks:read'], ...opts });
  const c = ctx([{ id: 'notes', external: true }]);
  putRecord({ ...readProvenance().notes, autoUpdate: true });
  return c;
}

test('auto-update applies an update that needs no re-consent, keeps the opt-in, and asks for a restart', async () => {
  reset();
  const c = await installOptedIn();
  useFakes({ requires: ['tasks:read'], sha: 'd'.repeat(40) });
  const result = await autoUpdateExtension('notes', c);
  assert.deepEqual(result, { applied: true, sha: 'd'.repeat(40) });
  assert.equal(readProvenance().notes.sha, 'd'.repeat(40));
  assert.equal(readProvenance().notes.autoUpdate, true, 'an update keeps the opt-in');
  // Only the outcome reaches the board: no progress, and no disclosure, since
  // nobody pressed anything.
  assert.deepEqual(c.calls.replies, []);
  assert.deepEqual(c.calls.broadcasts.map((b) => b.type), ['ext-install-done']);
  assert.equal(c.calls.broadcasts[0].restartRequired, true);
  assert.equal(c.calls.broadcasts[0].automatic, true);
  assert.deepEqual(c.calls.activated, [], 'updated code waits for the restart');
  assert.deepEqual(fs.readdirSync(tmpDir()), []);
  reset();
});

test('auto-update leaves an update that widens requires for the human, and installs nothing', async () => {
  reset();
  const c = await installOptedIn();
  const before = readProvenance().notes;
  useFakes({ requires: ['tasks:read', 'sessions:kill'], sha: 'd'.repeat(40) });
  const result = await autoUpdateExtension('notes', c);
  assert.equal(result.applied, false);
  assert.match(result.reason, /now asks for sessions:kill, which needs your consent/);
  assert.deepEqual(readProvenance().notes, before, 'the installed version and its consent are untouched');
  assert.deepEqual(c.calls.broadcasts, [], 'nothing is announced');
  assert.deepEqual(fs.readdirSync(tmpDir()), [], 'the staging clone is discarded');
  // The lock was released, so the human's own update proceeds.
  assert.equal((await disclose(ctx([{ id: 'notes', external: true }]), { requires: ['tasks:read', 'sessions:kill'] })).reconsentNeeded, true);
  reset();
});

test('auto-update is refused by the same host API and lockfile checks as a human update', async () => {
  reset();
  let c = await installOptedIn();
  useFakes({ requires: ['tasks:read'], range: '^99.0.0', sha: 'd'.repeat(40) });
  let result = await autoUpdateExtension('notes', c);
  assert.equal(result.applied, false);
  assert.equal(result.incompatible, true);
  assert.match(result.reason, /requires a newer Agent Wrangler/);
  useFakes({ requires: ['tasks:read'], lock: false, sha: 'd'.repeat(40) });
  result = await autoUpdateExtension('notes', c);
  assert.equal(result.applied, false);
  assert.match(result.reason, /no package-lock\.json/);
  assert.equal(readProvenance().notes.sha, 'c'.repeat(40));
  reset();
});

test('auto-update does nothing without the opt-in, and waits out an install already running', async () => {
  reset();
  await install(ctx());
  let cloned = 0;
  _setInstallRunnersForTests({ clone: async () => { cloned += 1; } });
  assert.equal((await autoUpdateExtension('notes', ctx())).applied, false);
  assert.equal(cloned, 0);
  putRecord({ ...readProvenance().notes, autoUpdate: true });
  await disclose(ctx(), { sha: 'e'.repeat(40) });
  const result = await autoUpdateExtension('notes', ctx());
  assert.equal(result.applied, false);
  assert.match(result.reason, /another extension install was running/);
  reset();
});

// The whole chain index.js wires: the tick's check hands the opted-in update to
// autoUpdateExtension, and the update service restarts once to load it. A human
// update of the same extension goes through the same handlers but is never the
// check's to report, so it schedules nothing.
function updateTick(c, remoteSha) {
  const applied = [];
  const svc = createUpdateService({
    check: async () => ({ head: 'h0', remote: 'h0', behind: 0, commits: [], blocked: null }),
    support: { available: true, canApply: false, reason: null },
    mode: () => 'notify',
    canRestart: true,
    onApplied: (r) => applied.push(r),
    checkExtensions: createExtensionUpdateCheck({
      list: () => c.ext.list,
      lsRemote: async () => remoteSha,
      hasGitDir: () => false,
      autoUpdate: (id) => autoUpdateExtension(id, c),
    }),
  });
  return { svc, applied };
}

test('an auto-applied update restarts Agent Wrangler once; a human update does not', async () => {
  reset();
  const c = await installOptedIn();
  useFakes({ requires: ['tasks:read'], sha: 'd'.repeat(40) });
  const auto = updateTick(c, 'd'.repeat(40));
  await auto.svc.tick();
  assert.deepEqual(auto.applied, [{ extensions: ['notes'] }]);
  assert.equal(readProvenance().notes.sha, 'd'.repeat(40));

  reset();
  const human = ctx();
  await install(human, { requires: ['tasks:read'] });
  const later = ctx([{ id: 'notes', external: true }]);
  await install(later, { requires: ['tasks:read'], sha: 'e'.repeat(40) });
  assert.equal(reply(later, 'ext-install-done').automatic, undefined);
  const tick = updateTick(later, 'e'.repeat(40));
  await tick.svc.tick();
  assert.deepEqual(tick.applied, [], 'nothing to restart for');
  reset();
});

test('ext-set-auto-update persists the opt-in for a git install and refuses builtin and hand-placed ones', async () => {
  reset();
  await install(ctx());
  assert.equal(readProvenance().notes.autoUpdate, false, 'off by default');
  const c = ctx([{ id: 'notes', external: true }, { id: 'by-hand', external: true }, { id: 'core', label: 'Core' }]);
  await extSetAutoUpdateHandler.handler({ id: 'notes', on: true }, c);
  assert.equal(readProvenance().notes.autoUpdate, true);
  assert.deepEqual(reply(c, 'ext-auto-update'), { type: 'ext-auto-update', id: 'notes', on: true });
  assert.equal(c.calls.rebuild, 1);
  await assert.rejects(extSetAutoUpdateHandler.handler({ id: 'core', on: true }, c), /ships with Agent Wrangler/);
  await assert.rejects(extSetAutoUpdateHandler.handler({ id: 'by-hand', on: true }, c), /not installed from a git URL/);
  await extSetAutoUpdateHandler.handler({ id: 'notes', on: false }, c);
  assert.equal(readProvenance().notes.autoUpdate, false);
  reset();
});

// ── early adopter ────────────────────────────────────────────────────────────

// useFakes, with every clone's `{ branch }` option recorded.
function useCloneSpy(opts = {}) {
  const clones = [];
  const clone = fakeClone(opts);
  _setInstallRunnersForTests({
    clone: async (url, dest, o = {}) => { clones.push({ url, branch: o.branch ?? null }); return clone(url, dest); },
    head: async () => opts.sha || 'c'.repeat(40), npm: async () => {}, relation: async () => 'upgrade', commits: async () => ({ commits: [], truncated: false }),
  });
  return clones;
}

async function installWith(c, opts) {
  const clones = useCloneSpy(opts);
  await extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, c);
  await extConsentHandler.handler({ type: 'ext-consent', tempId: reply(c, 'ext-install-disclosure').tempId, approve: true }, c);
  return clones;
}

test('an extension with no earlyAdopter block installs and updates from the default branch, its record off', async () => {
  reset();
  const first = await installWith(ctx(), {});
  assert.deepEqual(first, [{ url: URL_NOTES, branch: null }]);
  assert.equal(readProvenance().notes.earlyAdopterBranch, null);
  assert.equal(readProvenance().notes.earlyAdopter, false);
  const update = await installWith(ctx([{ id: 'notes', external: true }]), { sha: 'd'.repeat(40) });
  assert.deepEqual(update, [{ url: URL_NOTES, branch: null }]);
  await assert.rejects(extSetEarlyAdopterHandler.handler({ id: 'notes', on: true }, ctx([{ id: 'notes', external: true }])), /declares no early-adopter branch/);
  reset();
});

test('the declared branch is recorded at consent; the opt-in makes a reinstall clone it, and survives the update', async () => {
  reset();
  assert.deepEqual(await installWith(ctx(), { earlyAdopter: 'next' }), [{ url: URL_NOTES, branch: null }], 'a fresh install starts on the default branch');
  assert.equal(readProvenance().notes.earlyAdopterBranch, 'next');
  assert.equal(readProvenance().notes.earlyAdopter, false);
  const c = ctx([{ id: 'notes', external: true }]);
  await extSetEarlyAdopterHandler.handler({ id: 'notes', on: true, reqId: 'r1' }, c);
  assert.deepEqual(reply(c, 'ext-early-adopter-result'), { type: 'ext-early-adopter-result', reqId: 'r1', ok: true, on: true });
  assert.equal(c.calls.rebuild, 1);
  assert.deepEqual(await installWith(ctx([{ id: 'notes', external: true }]), { earlyAdopter: 'next', sha: 'e'.repeat(40) }), [{ url: URL_NOTES, branch: 'next' }]);
  assert.equal(readProvenance().notes.earlyAdopter, true, 'an update keeps the opt-in');
  assert.equal(readProvenance().notes.sha, 'e'.repeat(40));
  // Off again: the next update is from the default branch.
  await extSetEarlyAdopterHandler.handler({ id: 'notes', on: false }, ctx([{ id: 'notes', external: true }]));
  assert.deepEqual(await installWith(ctx([{ id: 'notes', external: true }]), { earlyAdopter: 'next' }), [{ url: URL_NOTES, branch: null }]);
  reset();
});

test('a manifest whose earlyAdopter branch differs from the disclosed one fails the install', async () => {
  reset();
  const c = ctx();
  useFakes({ earlyAdopter: 'next', declaredEarlyAdopter: 'beta' });
  await extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, c);
  await assert.rejects(
    extConsentHandler.handler({ type: 'ext-consent', tempId: reply(c, 'ext-install-disclosure').tempId, approve: true }, c),
    /early-adopter branch "next" but its package.json disclosed "beta"/,
  );
  assert.equal(readProvenance().notes, undefined);
  reset();
});

test('ext-check-updates asks for the EA branch only while opted in', async () => {
  reset();
  putRecord({ id: 'notes', originUrl: URL_NOTES, sha: 'a'.repeat(40), earlyAdopterBranch: 'next', earlyAdopter: true });
  const asked = [];
  _setInstallRunnersForTests({ lsRemote: async (url, o = {}) => { asked.push(o.branch ?? null); return 'b'.repeat(40); } });
  const c = ctx([{ id: 'notes', external: true }]);
  await extCheckUpdatesHandler.handler({ type: 'ext-check-updates' }, c);
  assert.equal(reply(c, 'ext-updates').extensions[0].branch, 'next');
  await extSetEarlyAdopterHandler.handler({ id: 'notes', on: false }, c);
  await extCheckUpdatesHandler.handler({ type: 'ext-check-updates' }, c);
  assert.deepEqual(asked, ['next', null]);
  reset();
});

test('ext-set-early-adopter replies a refusal on its reqId, and refuses builtin and hand-placed ones', async () => {
  reset();
  const c = ctx([{ id: 'by-hand', external: true }, { id: 'core', label: 'Core' }]);
  await extSetEarlyAdopterHandler.handler({ id: 'by-hand', on: true, reqId: 'r2' }, c);
  const refused = reply(c, 'ext-early-adopter-result');
  assert.equal(refused.ok, false);
  assert.match(refused.error, /not installed from a git URL/);
  await assert.rejects(extSetEarlyAdopterHandler.handler({ id: 'core', on: true }, c), /ships with Agent Wrangler/);
  assert.equal(c.calls.rebuild, 0);
  reset();
});


test('pinned install passes the exact ref and returns installed and running receipts', async () => {
  reset();
  const sha = 'd'.repeat(40);
  const c = ctx();
  let options;
  const clone = fakeClone();
  _setInstallRunnersForTests({ clone: async (url, dir, opts) => { options = opts; await clone(url, dir); }, head: async () => sha, npm: async () => {} });
  await extInstallHandler.handler({ url: URL_NOTES, ref: sha }, c);
  assert.equal(options.ref, sha);
  const disclosure = reply(c, 'ext-install-disclosure');
  assert.equal(disclosure.ref, sha);
  await extConsentHandler.handler({ tempId: disclosure.tempId, approve: true }, c);
  const done = reply(c, 'ext-install-done');
  assert.equal(done.installedSha, sha);
  assert.equal(done.runningSha, sha);
  assert.equal(done.restartPending, false);
  assert.equal(readProvenance().notes.ref, sha);
  reset();
});

test('a downgrade requires a distinct acknowledgement and leaves the old install intact on refusal', async () => {
  for (const allowDowngrade of [undefined, false, 'true', true]) {
    reset();
    putRecord({ id: 'notes', originUrl: URL_NOTES, sha: 'e'.repeat(40), requires: [], dependencies: [] });
    const c = ctx([{ id: 'notes', label: 'Notes', external: true, provenance: { sha: 'e'.repeat(40) } }]);
    useFakes();
    _setInstallRunnersForTests({ clone: fakeClone(), head: async () => 'c'.repeat(40), npm: async () => {}, commits: async () => null, relation: async () => 'downgrade' });
    await extInstallHandler.handler({ url: URL_NOTES, ref: 'v1' }, c);
    const disclosure = reply(c, 'ext-install-disclosure');
    assert.equal(disclosure.downgrade, true);
    const consent = extConsentHandler.handler({ tempId: disclosure.tempId, approve: true, allowDowngrade }, c);
    if (allowDowngrade === true) {
      await consent;
      assert.equal(readProvenance().notes.sha, 'c'.repeat(40));
      assert.equal(reply(c, 'ext-install-done').runningSha, 'e'.repeat(40));
      assert.equal(reply(c, 'ext-install-done').restartPending, true);
    } else {
      await assert.rejects(consent, /downgrade/i);
      assert.equal(readProvenance().notes.sha, 'e'.repeat(40));
    }
  }
  reset();
});


test('an explicit invalid ref is refused before cloning or acquiring the install lock', async () => {
  reset();
  let clones = 0;
  _setInstallRunnersForTests({ clone: async () => { clones++; } });
  for (const ref of ['', null, 'HEAD~1', 'abc1234']) await assert.rejects(extInstallHandler.handler({ url: URL_NOTES, ref }, ctx()), /ref|SHA|tag/i);
  assert.equal(clones, 0);
  await install(ctx());
  reset();
});

test('auto-update leaves a downgrade or uncertain history for explicit human consent', async () => {
  for (const relation of ['downgrade', 'unknown', 'diverged']) {
    reset();
    putRecord({ id: 'notes', originUrl: URL_NOTES, sha: 'e'.repeat(40), requires: [], dependencies: [], autoUpdate: true });
    const c = ctx([{ id: 'notes', label: 'Notes', external: true, provenance: { sha: 'e'.repeat(40) } }]);
    _setInstallRunnersForTests({ clone: fakeClone(), head: async () => 'c'.repeat(40), npm: async () => { assert.fail('no dependency install without consent'); }, commits: async () => null, relation: async () => relation });
    const result = await autoUpdateExtension('notes', c);
    assert.equal(result.applied, false);
    assert.match(result.reason, /downgrade/i);
    assert.equal(readProvenance().notes.sha, 'e'.repeat(40));
  }
  reset();
});


test('a recorded ref blocks automatic installs until an install without a ref clears it', async () => {
  reset();
  putRecord({ id: 'notes', originUrl: URL_NOTES, sha: 'e'.repeat(40), ref: 'v1', requires: [], dependencies: [], autoUpdate: true });
  const c = ctx([{ id: 'notes', label: 'Notes', external: true, provenance: { sha: 'e'.repeat(40), ref: 'v1', autoUpdate: true } }]);
  _setInstallRunnersForTests({ clone: async () => assert.fail('a pinned extension must not clone automatically') });
  const blocked = await autoUpdateExtension('notes', c);
  assert.equal(blocked.applied, false);
  assert.match(blocked.reason, /pinned to v1/i);
  await install(c);
  assert.equal(readProvenance().notes.ref, undefined);
  assert.equal(readProvenance().notes.autoUpdate, true);
  useFakes({ sha: 'd'.repeat(40) });
  assert.equal((await autoUpdateExtension('notes', c)).applied, true);
  reset();
});

const installsOff = (fn) => async () => {
  setExtensionInstallsOffForTest(() => true);
  try { await fn(); } finally { setExtensionInstallsOffForTest(null); reset(); }
};
const OFF = /Extension installs are off on this deck/;

test('installs off: install, update and uninstall are refused and nothing is cloned or removed', installsOff(async () => {
  reset();
  setExtensionInstallsOffForTest(null);
  await install(ctx(), { requires: ['tasks:read'] });
  setExtensionInstallsOffForTest(() => true);
  const before = readProvenance().notes;
  let cloned = 0;
  _setInstallRunnersForTests({ clone: async () => { cloned += 1; } });
  const c = ctx([{ id: 'notes', external: true }]);

  await assert.rejects(() => extInstallHandler.handler({ type: 'ext-install', url: 'https://example.invalid/other.git' }, c), OFF);
  await assert.rejects(() => extInstallHandler.handler({ type: 'ext-install', url: URL_NOTES }, c), OFF, 'an update is an install against the recorded origin');
  await assert.rejects(() => extUninstallHandler.handler({ type: 'ext-uninstall', id: 'notes' }, c), OFF);
  assert.deepEqual(await autoUpdateExtension('notes', (putRecord({ ...before, autoUpdate: true }), c)), { applied: false, reason: INSTALLS_OFF_MESSAGE });

  assert.equal(cloned, 0);
  assert.ok(fs.existsSync(path.join(installedDir('notes', readProvenance().notes), 'index.js')), 'the installed extension is left in place');
  assert.equal(readProvenance().notes.sha, before.sha);
  assert.deepEqual(c.calls.replies, []);
  assert.deepEqual(c.calls.deactivated, []);
}));

test('installs off: a consent staged before the deck refused installs cannot complete it', installsOff(async () => {
  reset();
  setExtensionInstallsOffForTest(null);
  const c = ctx();
  const disclosure = await disclose(c);
  setExtensionInstallsOffForTest(() => true);
  await assert.rejects(() => extConsentHandler.handler({ type: 'ext-consent', tempId: disclosure.tempId, approve: true }, c), OFF);
  assert.equal(fs.existsSync(path.join(externalDir(), 'notes')), false);
  await extConsentHandler.handler({ type: 'ext-consent', tempId: disclosure.tempId, approve: false }, c);
  assert.equal(reply(c, 'ext-install-done').cancelled, true, 'declining still clears the staged clone');
}));

test('installs off: the deck API install and uninstall actions are refused with the message', installsOff(async () => {
  reset();
  const c = ctx([{ id: 'notes', external: true }]);
  const replies = c.calls.replies;
  for (const [action, args] of [['admin.ext-install', { url: URL_NOTES }], ['admin.ext-uninstall', { id: 'notes' }]]) {
    await routeControlMessage(JSON.stringify({ type: 'action', id: action, action, args }), c);
    const r = replies.find((x) => x.id === action);
    assert.equal(r.ok, false, action);
    assert.equal(r.error.message, INSTALLS_OFF_MESSAGE, action);
  }
}));

test('installs off: turning an extension off and on and changing its settings still work', installsOff(async () => {
  reset();
  const c = ctx([{ id: 'demo', label: 'Demo', defaultEnabled: true, settings: [{ key: 'pollMs', type: 'number', label: 'Poll' }] }]);
  await extensionEnabledHandler.handler({ type: 'extension-enabled', id: 'demo', enabled: false }, c);
  assert.equal(readConfig().extensions.demo, false);
  assert.deepEqual(c.calls.deactivated, ['demo']);
  await extensionEnabledHandler.handler({ type: 'extension-enabled', id: 'demo', enabled: true }, c);
  assert.equal(readConfig().extensions.demo, true);
  assert.deepEqual(c.calls.activated, ['demo']);
  await extSettingSetHandler.handler({ type: 'ext-setting-set', id: 'demo', key: 'pollMs', value: 5000 }, c);
  assert.equal(readConfig().extensionSettings.demo.pollMs, 5000);
}));

test('without the option a deck still installs, updates and uninstalls', async () => {
  reset();
  setExtensionInstallsOffForTest(null);
  await install(ctx());
  assert.ok(fs.existsSync(path.join(installedDir('notes', readProvenance().notes), 'index.js')));
  const c = ctx([{ id: 'notes', external: true }]);
  await install(c, { sha: 'd'.repeat(40) });
  assert.equal(readProvenance().notes.sha, 'd'.repeat(40));
  await extUninstallHandler.handler({ type: 'ext-uninstall', id: 'notes' }, c);
  assert.equal(fs.existsSync(path.join(externalDir(), 'notes')), false);
  reset();
});
for (const legacy of [false, true]) {
  test(`updates preserve same-URL assets and lazy imports (${legacy ? 'legacy' : 'generation'} install)`, async () => {
    reset();
    const id = legacy ? 'legacy-notes' : 'generation-notes';
    const cloneVersion = (version) => async (url, dest) => {
      await fakeClone({ id, deps: false, lock: false })(url, dest);
      fs.writeFileSync(path.join(dest, 'index.js'), `export default {
        id: '${id}', label: 'Notes', defaultEnabled: true, client: 'public/index.js',
        load: () => import('./lazy.js'),
      };`);
      fs.writeFileSync(path.join(dest, 'lazy.js'), `export const version = '${version}';`);
      fs.mkdirSync(path.join(dest, 'public'), { recursive: true });
      for (const file of ['index.js', 'nested.js', 'style.css']) {
        fs.writeFileSync(path.join(dest, 'public', file), version);
      }
    };
    const stage = async (c, version) => {
      c.calls.replies.length = 0;
      _setInstallRunnersForTests({ clone: cloneVersion(version), head: async () => version.repeat(40), npm: async () => {}, relation: async () => 'upgrade', commits: async () => ({ commits: [], truncated: false }) });
      await extInstallHandler.handler({ url: URL_NOTES }, c);
      await extConsentHandler.handler({ tempId: reply(c, 'ext-install-disclosure').tempId, approve: true }, c);
    };
    let c;
    if (legacy) {
      const dir = path.join(externalDir(), id);
      await cloneVersion('a')(URL_NOTES, dir);
      putRecord({ id, originUrl: URL_NOTES, sha: 'a'.repeat(40), requires: [] });
      c = ctx(await discoverExternal());
    } else {
      c = ctx();
      await stage(c, 'a');
    }
    const runningDir = c.loaded.dirs[id];
    const running = (await import(pathToFileURL(path.join(runningDir, 'index.js')).href)).default;
    const server = createBoardServer({ extensionAssets: (name) => c.loaded.dirs[name] || null });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const base = `http://127.0.0.1:${server.address().port}/ext/${id}`;
      const asset = async (file) => {
        const res = await fetch(`${base}/${file}?v=running-a`);
        assert.equal(res.status, 200);
        return res.text();
      };
      assert.equal(await asset('index.js'), 'a');
      await stage(c, 'b');
      assert.equal(await asset('index.js'), 'a', 'the same versioned URL must keep the same bytes');
      await stage(c, 'c');
      assert.equal(await asset('nested.js'), 'a', 'a first fetch of a nested module uses the running generation');
      assert.equal(await asset('style.css'), 'a');
      assert.equal((await running.load()).version, 'a', 'a first lazy import uses the running generation');
      assert.equal(c.loaded.dirs[id], runningDir);
      assert.equal(c.loaded.list[0].provenance.sha, 'a'.repeat(40));
      assert.equal(readProvenance()[id].sha, 'c'.repeat(40));
      const next = await discoverExternal();
      assert.equal(next.length, 1);
      assert.notEqual(next[0].dir, runningDir);
      assert.equal(fs.readFileSync(path.join(next[0].dir, 'public/index.js'), 'utf8'), 'c');
      assert.equal((await next[0].load()).version, 'c');
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      reset();
    }
  });
}

test('reinstalling the same commit uses a new path and leaves the running generation intact', async () => {
  reset();
  const c = ctx();
  await install(c);
  const original = installedDir('notes', readProvenance().notes);
  c.calls.replies.length = 0;
  await install(c);
  const selected = installedDir('notes', readProvenance().notes);
  assert.notEqual(selected, original);
  assert.equal(c.loaded.dirs.notes, original);
  assert.ok(fs.existsSync(path.join(original, 'index.js')));
  assert.ok(fs.existsSync(path.join(selected, 'index.js')));
  reset();
});

test('a failed receipt publication preserves the prior install and removes the unpublished generation', async () => {
  reset();
  const c = ctx();
  await install(c);
  const before = readProvenance().notes;
  c.calls.replies.length = 0;
  const disclosure = await disclose(c, { sha: 'd'.repeat(40) });
  const blocked = path.join(DATA_DIR, 'extensions.json.tmp');
  fs.mkdirSync(blocked);
  try {
    await assert.rejects(() => extConsentHandler.handler({ tempId: disclosure.tempId, approve: true }, c), /EISDIR/);
    assert.deepEqual(readProvenance().notes, before);
    assert.equal(c.loaded.dirs.notes, installedDir('notes', before));
    assert.ok(fs.existsSync(path.join(c.loaded.dirs.notes, 'index.js')));
    assert.deepEqual(fs.readdirSync(generationRoot('notes')), [before.generation]);
    assert.deepEqual(fs.readdirSync(tmpDir()), []);
  } finally { fs.rmSync(blocked, { recursive: true, force: true }); reset(); }
});

test('install and update warn about package.json zod without refusing installation', async () => {
  reset();
  const c = ctx();
  const first = await install(c, { zod: true });
  assert.match(first.warnings[0], /zod.*schema:zod.*host.schema.z/);
  assert.equal(reply(c, 'ext-install-done').installed, true);
  const next = ctx();
  const update = await install(next, { zod: true });
  assert.equal(update.update, true);
  assert.deepEqual(update.warnings, first.warnings);
  assert.equal(reply(next, 'ext-install-done').installed, true);
  const clean = ctx();
  const disclosure = await disclose(clean);
  assert.deepEqual(disclosure.warnings, []);
  await extConsentHandler.handler({ tempId: disclosure.tempId, approve: false }, clean);
});

test('a failed fresh install drops the tool-policy requirement it recorded, but keeps one recorded before it', async () => {
  reset();
  const boom = () => { throw new Error('store factory exploded'); };
  const record = () => writeConfig({ toolPolicyRequirements: { ...(readConfig().toolPolicyRequirements || {}), boom: { since: 'now' } } });
  let c = ctx([], { onActivate: boom, onRecord: record });
  let disclosure = await disclose(c, { id: 'boom' });
  await assert.rejects(() => extConsentHandler.handler({ type: 'ext-consent', tempId: disclosure.tempId, approve: true }, c), /store factory exploded/);
  assert.deepEqual(readConfig().toolPolicyRequirements, {});
  assert.deepEqual(c.calls.forgot, ['boom']);
  writeConfig({ toolPolicyRequirements: { boom: { since: 'earlier' } } });
  c = ctx([], { onActivate: boom, onRecord: record });
  disclosure = await disclose(c, { id: 'boom' });
  await assert.rejects(() => extConsentHandler.handler({ type: 'ext-consent', tempId: disclosure.tempId, approve: true }, c), /store factory exploded/);
  assert.deepEqual(Object.keys(readConfig().toolPolicyRequirements), ['boom']);
  assert.deepEqual(c.calls.forgot, []);
  writeConfig({ toolPolicyRequirements: {} });
  reset();
});
