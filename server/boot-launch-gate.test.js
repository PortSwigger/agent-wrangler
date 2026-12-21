import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';

async function until(fn, ms = 15000) {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    const value = fn();
    if (value) return value;
    await delay(20);
  }
  throw new Error('boot launch probe timed out');
}

test('a resume an extension asks for during boot activation or an adopt hook launches only once the session API is listening', { timeout: 30000 }, async (t) => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-boot-launch-'));
  const extension = path.join(data, 'extensions', 'boot-launch-probe');
  fs.cpSync(new URL('./fixtures/boot-launch-probe', import.meta.url), extension, { recursive: true });
  const socket = `aw-boot-launch-${process.pid}`;
  fs.writeFileSync(path.join(data, 'config.json'), JSON.stringify({
    extensions: { 'task-memory': false },
    autoUpdate: 'off',
    trustClaudeLaunchCwd: false,
    trustCodexLaunchCwd: false,
    tmuxSocket: socket,
  }));
  fs.writeFileSync(path.join(data, 'mappings.json'), JSON.stringify({
    'boot-launch-probe-card': {
      agent: 'claude', runtime: 'boot-probe', runtimeExt: 'boot-launch-probe',
      tmux: 'cc_bootprobe', socket, cwd: extension, intent: 'probe', createdAt: Date.now(),
    },
  }));
  const child = spawn(process.execPath, ['server/index.js'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: { ...process.env, AW_DATA_DIR: data, AW_DEV: '', AW_SUPERVISED: '', AW_GIT_UPDATES: '', AW_PORT: '0', AW_DECK_PORT: '0', AW_SESSION_API_PORT: '0', AW_TMUX_SOCKET: socket, AW_LEGACY_TMUX_SOCKET: socket, AW_NO_OPEN: '1', AW_OPEN_BROWSER: '', AW_BIND_HOST: '127.0.0.1', CHOKIDAR_USEPOLLING: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (s) => { output += s; });
  child.stderr.on('data', (s) => { output += s; });
  const stopped = once(child, 'exit');
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGKILL');
    await stopped;
    try { execFileSync('tmux', ['-L', socket, 'kill-server'], { stdio: 'ignore' }); } catch { /* no server was started */ }
    fs.rmSync(data, { recursive: true, force: true });
  });
  const records = path.join(extension, 'launches.jsonl');
  await until(() => /running at http:\/\/localhost:\d+/.test(output) || child.exitCode !== null);
  assert.match(output, /running at http:\/\/localhost:\d+/, `boot must finish while an adopt hook waits on a wake\n${output}`);
  assert.ok(fs.existsSync(path.join(extension, 'adopted')), `the adopt hook's wake must settle\n${output}`);
  const apiPort = Number(/session API at http:\/\/127\.0\.0\.1:(\d+)/.exec(output)?.[1]);
  const launches = fs.readFileSync(records, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  assert.ok(launches.length >= 1, output);
  for (const launch of launches) {
    assert.equal(launch.port, apiPort, `every launch must name the port the session API bound\n${output}`);
    assert.equal(launch.listening, true, `the session API must already be listening when a launch is built\n${output}`);
  }
});
