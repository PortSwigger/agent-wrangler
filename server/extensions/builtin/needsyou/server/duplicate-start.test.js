import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { acquireInstanceLock } from '../../../../instance-lock.js';
import { InboxStore } from './store.js';
import { pickInboxFile } from './data-dir.js';

const ROOT = fileURLToPath(new URL('../../../../../', import.meta.url));
const agent = (title) => ({ source: 'agent', kind: 'decision', sessionId: 's1', taskId: null, title, body: '', options: [], allowFreeText: true });

test('a refused duplicate start leaves the running instance\'s inbox alone', { timeout: 30000 }, async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-needsyou-dup-'));
  t.after(() => fs.rmSync(data, { recursive: true, force: true }));
  const from = path.join(data, 'inbox.json');
  const to = path.join(data, 'needsyou', 'inbox.json');
  const live = new InboxStore({ file: from });
  const sending = live.create(agent('Before the duplicate start'));
  live.answer(sending.id, { optionId: null, text: 'yes' });
  live.beginDelivery(sending.id);
  const lock = await acquireInstanceLock({ port: 1, sock: path.join(data, 'instance.sock') });
  t.after(() => lock.release());
  const before = fs.readFileSync(from, 'utf8');

  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: ROOT,
    env: { ...process.env, AW_DATA_DIR: data, AW_DEV: '', AW_PORT: '0', AW_DECK_PORT: '0', AW_SESSION_API_PORT: '0', AW_NO_OPEN: '1', AW_OPEN_BROWSER: '', AW_BIND_HOST: '127.0.0.1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (s) => { output += s; });
  child.stderr.on('data', (s) => { output += s; });
  const [code] = await once(child, 'exit');

  assert.equal(code, 1, output);
  assert.match(output, /already running/, output);
  assert.equal(fs.readFileSync(from, 'utf8'), before, 'the old file is untouched, recovery included');
  assert.equal(fs.existsSync(path.dirname(to)), false, output);
  assert.equal(fs.existsSync(`${from}.migrated`), false);

  live.create(agent('After the duplicate start'));
  const next = new InboxStore({ file: pickInboxFile({ from, to }) });
  assert.equal(next.file, from);
  assert.deepEqual(next.snapshot().map((i) => i.title).sort(), ['After the duplicate start', 'Before the duplicate start']);
});
