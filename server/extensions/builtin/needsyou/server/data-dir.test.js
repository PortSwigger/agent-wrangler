import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import manifest from './manifest.js';
import { InboxStore } from './store.js';
import { makeSweeps } from './sweeps.js';
import { DATA_DIR, LEGACY_INBOX_FILE, inboxFile, pickInboxFile, settleInbox } from './data-dir.js';

const agent = (title) => ({ source: 'agent', kind: 'decision', sessionId: 's1', taskId: 't1', title, body: '', options: [], allowFreeText: true });

function paths() {
  const root = fs.mkdtempSync(path.join(DATA_DIR, 'migrate-'));
  return { root, from: path.join(root, 'inbox.json'), to: path.join(root, 'needsyou', 'inbox.json') };
}

function seed(file, titles) {
  const store = new InboxStore({ file });
  for (const t of titles) store.create(agent(t));
  return fs.readFileSync(file, 'utf8');
}

const titles = (file) => new InboxStore({ file }).snapshot().map((i) => i.title).sort();

function listing(root) {
  const out = {};
  for (const name of fs.readdirSync(root, { recursive: true })) {
    const p = path.join(root, name);
    out[name] = fs.statSync(p).isFile() ? fs.readFileSync(p, 'utf8') : null;
  }
  return out;
}

test('the inbox lives in the extension\'s own folder under DATA_DIR', () => {
  assert.equal(inboxFile(), path.join(DATA_DIR, 'needsyou', 'inbox.json'));
  assert.equal(LEGACY_INBOX_FILE, path.join(DATA_DIR, 'inbox.json'));
});

test('a fresh install uses the new place, and settling writes nothing until there is something to save', () => {
  const { root, from, to } = paths();
  assert.equal(pickInboxFile({ from, to }), to);
  const store = new InboxStore({ file: to });
  assert.equal(settleInbox(store, { from, to }), true);
  assert.deepEqual(fs.readdirSync(root), []);
  store.create(agent('First'));
  assert.deepEqual(titles(to), ['First']);
  assert.equal(fs.existsSync(from), false);
});

test('loading an old inbox only reads: the folder is unchanged until the store is settled', () => {
  const { root, from, to } = paths();
  const bytes = seed(from, ['Pick a DB']);
  const before = listing(root);
  const store = new InboxStore({ file: pickInboxFile({ from, to }) });
  assert.equal(store.file, from);
  assert.deepEqual(store.snapshot().map((i) => i.title), ['Pick a DB']);
  assert.deepEqual(listing(root), before);
  assert.equal(fs.readFileSync(from, 'utf8'), bytes);
});

test('settling moves the store, including writes made before it ran, and keeps a .migrated copy', () => {
  const { root, from, to } = paths();
  seed(from, ['Pick a DB', 'Ship it?']);
  const store = new InboxStore({ file: pickInboxFile({ from, to }) });
  store.create(agent('Asked before the move'));
  const logs = [];
  assert.equal(settleInbox(store, { from, to, log: (m) => logs.push(m) }), true);
  assert.equal(store.file, to);
  assert.deepEqual(titles(to), ['Asked before the move', 'Pick a DB', 'Ship it?']);
  assert.equal(fs.existsSync(from), false);
  assert.deepEqual(titles(`${from}.migrated`), ['Asked before the move', 'Pick a DB', 'Ship it?']);
  assert.deepEqual(fs.readdirSync(path.dirname(to)), ['inbox.json'], 'no temp file is left behind');
  assert.match(logs.join('\n'), /moved .*needsyou\/inbox\.json/);
  assert.match(logs.join('\n'), /kept the old .* as .*inbox\.json\.migrated/);

  store.create(agent('After the move'));
  assert.deepEqual(titles(to), ['After the move', 'Asked before the move', 'Pick a DB', 'Ship it?']);
  assert.deepEqual(fs.readdirSync(root).sort(), ['inbox.json.migrated', 'needsyou']);

  const restarted = new InboxStore({ file: pickInboxFile({ from, to }) });
  assert.equal(restarted.file, to);
  assert.equal(settleInbox(restarted, { from, to }), true);
  assert.equal(restarted.snapshot().length, 4, 'a restart neither moves nor duplicates anything');
});

test('when both files exist the new one wins, and the old one is set aside unread, never merged or deleted', () => {
  const { root, from, to } = paths();
  seed(to, ['Already moved']);
  seed(`${from}.migrated`, ['Earlier backup']);
  const old = seed(from, ['Already moved', 'Stale']);
  const store = new InboxStore({ file: pickInboxFile({ from, to }) });
  assert.equal(store.file, to);
  const logs = [];
  assert.equal(settleInbox(store, { from, to, log: (m) => logs.push(m) }), true);
  assert.deepEqual(titles(to), ['Already moved']);
  assert.equal(fs.existsSync(from), false);
  assert.deepEqual(titles(`${from}.migrated`), ['Earlier backup']);
  const kept = fs.readdirSync(root).filter((n) => n.startsWith('inbox.json.migrated-'));
  assert.equal(kept.length, 1);
  assert.equal(fs.readFileSync(path.join(root, kept[0]), 'utf8'), old);
  assert.match(logs.join('\n'), /no longer read/);
});

test('a move that fails keeps the store on the old file, and a later tick finishes it', () => {
  const { root, from, to } = paths();
  const bytes = seed(from, ['Pick a DB']);
  fs.writeFileSync(path.join(root, 'needsyou'), 'not a folder');
  const store = new InboxStore({ file: pickInboxFile({ from, to }) });
  const logs = [];
  assert.equal(settleInbox(store, { from, to, log: (m) => logs.push(m) }), false);
  assert.equal(store.file, from);
  assert.equal(fs.readFileSync(from, 'utf8'), bytes);
  assert.match(logs.join('\n'), /could not move/);
  store.create(agent('While still on the old file'));
  assert.deepEqual(titles(from), ['Pick a DB', 'While still on the old file']);
  fs.rmSync(path.join(root, 'needsyou'));
  assert.equal(settleInbox(store, { from, to }), true);
  assert.deepEqual(titles(to), ['Pick a DB', 'While still on the old file']);
});

test('the store factory only reads; the settle sweep does the move', () => {
  fs.rmSync(path.dirname(inboxFile()), { recursive: true, force: true });
  const bytes = seed(LEGACY_INBOX_FILE, ['From the installed copy']);
  const store = manifest.stores.inbox({ id: 'inbox', extId: 'needsyou', log: () => {} });
  assert.equal(store.file, LEGACY_INBOX_FILE);
  assert.equal(fs.existsSync(path.dirname(inboxFile())), false);
  assert.equal(fs.readFileSync(LEGACY_INBOX_FILE, 'utf8'), bytes);

  const settle = makeSweeps().find((s) => s.id === 'settle-file');
  const host = { stores: { inbox: store }, log: () => {} };
  settle.run({ host });
  assert.equal(store.file, inboxFile());
  assert.deepEqual(titles(inboxFile()), ['From the installed copy']);
  assert.ok(fs.existsSync(`${LEGACY_INBOX_FILE}.migrated`));
  seed(LEGACY_INBOX_FILE, ['Recreated later']);
  settle.run({ host });
  assert.ok(fs.existsSync(LEGACY_INBOX_FILE), 'a settled store is not settled again');
});
