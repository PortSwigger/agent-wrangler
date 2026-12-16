import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import manifest, { dir, SETTINGS } from './manifest.js';
import { DATA_DIR, inboxFile } from './data-dir.js';

test('the manifest keeps the installed id, requires and engines', () => {
  assert.equal(manifest.id, 'needsyou');
  assert.deepEqual(manifest.requires, ['sessions:read', 'tasks:read', 'deliver', 'board:rebuild', 'schema:zod']);
  assert.equal(manifest.engines.wranglerApi, '^2.1.0');
  assert.equal(manifest.defaultEnabled, true);
});

test('the manifest declares the four settings and no defaults', () => {
  assert.deepEqual(SETTINGS.map((s) => [s.key, s.type]), [
    ['includeTransientApiErrors', 'toggle'],
    ['maxOpenPerSession', 'number'],
    ['retentionDays', 'number'],
    ['toastNotifications', 'toggle'],
  ]);
  assert.ok(SETTINGS.every((s) => !('default' in s)));
  assert.deepEqual(SETTINGS.filter((s) => s.onWhenUnset).map((s) => s.key), ['toastNotifications']);
  assert.deepEqual([SETTINGS[1].min, SETTINGS[1].max], [1, 20]);
  assert.deepEqual([SETTINGS[2].min, SETTINGS[2].max], [1, 90]);
});

test('every declared asset and skill exists', () => {
  for (const rel of [manifest.board.client, manifest.board.styles, ...manifest.skills.map((s) => `skills/${s}/SKILL.md`)]) {
    assert.ok(fs.existsSync(path.join(dir, rel)), rel);
  }
  assert.match(fs.readFileSync(path.join(dir, 'skills/needs-you/SKILL.md'), 'utf8'), /^---\nname: needs-you\n/);
});

test('requests live in the extension\'s own folder, DATA_DIR/needsyou/inbox.json', () => {
  assert.equal(inboxFile(), path.join(DATA_DIR, 'needsyou', 'inbox.json'));
});

test('the installed copy\'s inbox.json is left alone and not read; the built-in starts empty and saves to its own folder', () => {
  fs.rmSync(path.dirname(inboxFile()), { recursive: true, force: true });
  const old = path.join(DATA_DIR, 'inbox.json');
  const bytes = JSON.stringify({ version: 1, items: [{ id: 'x' }], canAsk: {} });
  fs.writeFileSync(old, bytes);
  const store = manifest.stores.inbox({ id: 'inbox', extId: 'needsyou', log: () => {} });
  assert.deepEqual(store.snapshot(), []);
  store.create({ source: 'agent', kind: 'decision', sessionId: 's1', taskId: null, title: 'New', body: '', options: [], allowFreeText: true });
  assert.ok(fs.existsSync(inboxFile()));
  assert.equal(fs.readFileSync(old, 'utf8'), bytes);
});

test('the store factory reads maxOpenPerSession through the bag settings view', () => {
  const values = { maxOpenPerSession: 1 };
  const bag = { id: 'inbox', extId: 'needsyou', log: () => {}, settings: { get: (k) => values[k], all: () => ({ ...values }) } };
  const store = manifest.stores.inbox(bag);
  assert.equal(store.maxOpenPerSession(), 1);
  values.maxOpenPerSession = 7;
  assert.equal(store.maxOpenPerSession(), 7);
  assert.equal(manifest.stores.inbox({ id: 'inbox', log: () => {} }).maxOpenPerSession(), 5);
});

test('no own file imports the root index.js or a forbidden core module', () => {
  const bad = [/from\s+['"](\.\.\/)+index\.js['"]/, /\/(session-manager|state-reader|tmux-scraper)\.js['"]/, /\/host-api\//];
  const files = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      if (['node_modules', '.git'].includes(e.name)) continue;
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(m?js)$/.test(e.name) && !/\.test\.m?js$/.test(e.name)) files.push(p);
    }
  };
  walk(dir);
  for (const f of files) {
    for (const line of fs.readFileSync(f, 'utf8').split('\n')) {
      if (!/^\s*(import|export)\b.*\bfrom\b|^\s*import\s*\(/.test(line)) continue;
      for (const re of bad) assert.doesNotMatch(line, re, `${path.relative(dir, f)}: ${line.trim()}`);
    }
  }
});
