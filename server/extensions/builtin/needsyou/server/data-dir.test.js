import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import manifest from './manifest.js';
import { InboxStore } from './store.js';
import { DATA_DIR, LEGACY_INBOX_FILE, inboxFile, resolveInboxFile } from './data-dir.js';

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

test('the inbox lives in the extension\'s own folder under DATA_DIR', () => {
  assert.equal(inboxFile(), path.join(DATA_DIR, 'needsyou', 'inbox.json'));
  assert.equal(LEGACY_INBOX_FILE, path.join(DATA_DIR, 'inbox.json'));
});

test('a fresh install starts empty in the new place and writes nothing until it has to', () => {
  const { root, from, to } = paths();
  const logs = [];
  assert.equal(resolveInboxFile({ from, to, log: (m) => logs.push(m) }), to);
  assert.deepEqual(fs.readdirSync(root), []);
  assert.deepEqual(logs, []);
  const store = new InboxStore({ file: to });
  store.create(agent('First'));
  assert.ok(fs.existsSync(to));
  assert.equal(fs.existsSync(from), false);
});

test('an existing inbox moves whole, keeps a .migrated copy, and a restart neither moves nor duplicates it', () => {
  const { from, to } = paths();
  const bytes = seed(from, ['Pick a DB', 'Ship it?']);
  const logs = [];
  assert.equal(resolveInboxFile({ from, to, log: (m) => logs.push(m) }), to);
  assert.equal(fs.readFileSync(to, 'utf8'), bytes);
  assert.equal(fs.existsSync(from), false);
  assert.equal(fs.readFileSync(`${from}.migrated`, 'utf8'), bytes);
  assert.deepEqual(fs.readdirSync(path.dirname(to)), ['inbox.json'], 'no temp file is left behind');
  assert.match(logs.join('\n'), /kept as .*inbox\.json\.migrated/);
  assert.deepEqual(titles(to), ['Pick a DB', 'Ship it?']);
  assert.equal(resolveInboxFile({ from, to }), to);
  assert.deepEqual(titles(to), ['Pick a DB', 'Ship it?']);
});

test('once the new inbox exists it wins: a leftover old file is neither merged nor touched', () => {
  const { from, to } = paths();
  seed(to, ['Already moved']);
  const old = seed(from, ['Already moved', 'Stale']);
  assert.equal(resolveInboxFile({ from, to }), to);
  assert.deepEqual(titles(to), ['Already moved']);
  assert.equal(fs.readFileSync(from, 'utf8'), old);
});

test('a move that fails keeps using the old file and tries again at the next start', () => {
  const { root, from, to } = paths();
  const bytes = seed(from, ['Pick a DB']);
  fs.writeFileSync(path.join(root, 'needsyou'), 'not a folder');
  const logs = [];
  assert.equal(resolveInboxFile({ from, to, log: (m) => logs.push(m) }), from);
  assert.equal(fs.readFileSync(from, 'utf8'), bytes);
  assert.match(logs.join('\n'), /could not move/);
  fs.rmSync(path.join(root, 'needsyou'));
  assert.equal(resolveInboxFile({ from, to }), to);
  assert.deepEqual(titles(to), ['Pick a DB']);
});

test('the store factory moves the old inbox before the store reads it', () => {
  fs.rmSync(inboxFile(), { force: true });
  seed(LEGACY_INBOX_FILE, ['From the installed copy']);
  const store = manifest.stores.inbox({ id: 'inbox', extId: 'needsyou', log: () => {} });
  assert.equal(store.file, inboxFile());
  assert.deepEqual(store.snapshot().map((i) => i.title), ['From the installed copy']);
  assert.ok(fs.existsSync(`${LEGACY_INBOX_FILE}.migrated`));
});
