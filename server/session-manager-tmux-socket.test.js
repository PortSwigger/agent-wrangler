import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { writeConfig } from './config-store.js';
import { DATA_DIR } from './data-dir.js';
import { SessionManager } from './session-manager.js';
import { generateSocketName, tmuxSocketArgs } from './tmux-socket.js';
import { capturePane } from './tmux-scraper.js';

const exec = promisify(execFile);

// Both paths live under the test harness's throwaway data directory. Even a
// failing assertion between unlink and restart must leave no server behind.
function fixture(t) {
  assert.equal(process.env.AW_TEST_SETUP, '1');
  const name = generateSocketName();
  writeConfig({ tmuxSocket: name });
  const prior = process.env.TMUX_TMPDIR;
  process.env.TMUX_TMPDIR = DATA_DIR;
  const file = path.join(DATA_DIR, 'tmux', name);
  const named = (...args) => exec('tmux', ['-L', name, ...args]);
  t.after(async () => {
    await exec('tmux', ['-S', file, 'kill-server']).catch(() => {});
    await named('kill-server').catch(() => {});
    if (prior === undefined) delete process.env.TMUX_TMPDIR;
    else process.env.TMUX_TMPDIR = prior;
  });
  return { name, file, named };
}

const start = ['-f', '/dev/null', 'new-session', '-d', '-s', 'original', 'echo ready && /bin/sleep 60'];
const identify = ['display-message', '-p', '-t', 'original', '#{pid} #{pane_pid}'];

test('upgrade and temporary socket cleanup preserve the original server and pane across restart', async (t) => {
  const { name, file, named } = fixture(t);
  await named(...start);
  const { stdout: before } = await named(...identify);
  const { stdout: old } = await named('display-message', '-p', '#{socket_path}');
  const manager = new SessionManager();
  await manager.init();
  assert.deepEqual(tmuxSocketArgs(name), ['-S', file]);
  assert.equal(fs.statSync(file).ino, fs.statSync(old.trim()).ino);
  fs.unlinkSync(old.trim());
  await manager.refreshAlive();
  assert.ok(manager.alive.has('original'));

  const restarted = new SessionManager();
  await restarted.init();
  assert.ok(restarted.alive.has('original'));
  await restarted._tmux(name, ['new-session', '-d', '-s', 'second', '/bin/sleep 60']);
  assert.equal((await restarted._tmux(name, identify)).stdout, before);
  await restarted.refreshAlive();
  assert.deepEqual(restarted.alive, new Set(['original', 'second']));
  assert.deepEqual(restarted.scanSockets(), [name]);
  assert.deepEqual(tmuxSocketArgs(''), []);
  assert.deepEqual(tmuxSocketArgs('aw-other'), ['-L', 'aw-other']);
});

test('a fresh install starts tmux in a private directory and reuses it', async (t) => {
  const { name, file } = fixture(t);
  const manager = new SessionManager();
  await manager.init();
  assert.deepEqual(tmuxSocketArgs(name), ['-S', file]);
  assert.equal(fs.statSync(path.dirname(file)).mode & 0o077, 0);
  assert.equal(fs.existsSync(file), false, 'discovery alone never starts tmux');
  await manager._tmux(name, start);
  assert.ok(fs.statSync(file).isSocket());
  const restarted = new SessionManager();
  await restarted.init();
  assert.ok(restarted.alive.has('original'));
  await t.waitFor(async () => assert.match(await capturePane('original', 10, name), /ready/));
});

test('an inconclusive upgrade probe keeps the live named socket', async (t) => {
  const { name, file, named } = fixture(t);
  await named(...start);
  const manager = new SessionManager();
  const run = manager._tmux.bind(manager);
  manager._tmux = async (socket, args) => {
    if (args[0] === 'display-message') throw new Error('probe failed');
    return run(socket, args);
  };
  await manager.init();
  assert.deepEqual(tmuxSocketArgs(name), ['-L', name]);
  assert.equal(fs.existsSync(file), false);
  assert.ok(manager.alive.has('original'));
});
