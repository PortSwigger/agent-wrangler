import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { setTimeout as delay } from 'node:timers/promises';
import { armExitWatchdog, WATCHDOG } from './exit-watchdog.js';
import { installShutdownLog } from './shutdown-log.js';

const here = (file) => new URL(file, import.meta.url).href;

const STALL = 'Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, STALL_MS);';

function runChild(body, { stallMs = 'Infinity', stderr: stderrFd = 'pipe' } = {}) {
  const code = `
    import fs from 'node:fs';
    import { armExitWatchdog } from ${JSON.stringify(here('./exit-watchdog.js'))};
    import { installShutdownLog } from ${JSON.stringify(here('./shutdown-log.js'))};
    import { createRestartBarrier } from ${JSON.stringify(here('./restart-barrier.js'))};
    const STALL_MS = ${stallMs};
    const stall = () => { ${STALL} };
    ${body}
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', code], { stdio: ['ignore', 'pipe', stderrFd] });
  let stdout = '';
  let stderr = '';
  child.stdout.on('data', (s) => { stdout += s; });
  child.stderr?.on('data', (s) => { stderr += s; });
  const startedAt = Date.now();
  const closed = new Promise((resolve) => child.on('close', (code, signal) => resolve({ code, signal, stdout, stderr, ms: Date.now() - startedAt })));
  return { child, closed };
}

function guard(t, child) {
  t.after(() => { if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
}

const SHUTDOWN = `
  const shutdown = installShutdownLog({
    onLine: (line) => fs.writeSync(2, line + '\\n'),
    exitWatchdog: (pid) => armExitWatchdog({ pid, afterMs: 300 }),
  });
  process.on('exit', stall);
`;

test('a restart whose process.exit() stalls is SIGKILLed and leaves a trace', { timeout: 10000 }, async (t) => {
  const { child, closed } = runChild(`
    ${SHUTDOWN}
    const barrier = createRestartBarrier({ settleMs: 0, exit: (reason) => { shutdown.noteReason(reason); process.exit(0); } });
    shutdown.onSignal((signal, finish) => barrier.request('signal ' + signal, { afterDrain: finish }));
    barrier.request('update');
  `);
  guard(t, child);
  const result = await closed;
  assert.equal(result.signal, 'SIGKILL');
  assert.match(result.stderr, /shutting down \(update\)/);
  assert.match(result.stderr, /\[agent-wrangler\] exit stalled for 0\.3s — watchdog sent SIGKILL to pid \d+/);
  assert.ok(result.ms < 5000, `took ${result.ms}ms`);
});

test('a SIGTERM stop whose process.exit() stalls is SIGKILLed too', { timeout: 10000 }, async (t) => {
  const { child, closed } = runChild(`
    ${SHUTDOWN}
    const barrier = createRestartBarrier({ settleMs: 0 });
    shutdown.onSignal((signal, finish) => barrier.request('signal ' + signal, { afterDrain: finish }));
    process.kill(process.pid, 'SIGTERM');
    setInterval(() => {}, 1000);
  `);
  guard(t, child);
  const result = await closed;
  assert.equal(result.signal, 'SIGKILL');
  assert.match(result.stderr, /shutting down \(signal SIGTERM\)/);
  assert.match(result.stderr, /exit stalled .* SIGKILL/);
});

test('a stderr sink that blocks cannot hold up the kill', { timeout: 10000 }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-exit-watchdog-'));
  const fifo = path.join(dir, 'stderr');
  execFileSync('mkfifo', [fifo]);
  const reader = fs.openSync(fifo, fs.constants.O_RDONLY | fs.constants.O_NONBLOCK);
  const filler = fs.openSync(fifo, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK);
  try { for (;;) fs.writeSync(filler, Buffer.alloc(4096)); } catch (err) { if (err.code !== 'EAGAIN') throw err; }
  fs.closeSync(filler);
  const writer = fs.openSync(fifo, fs.constants.O_WRONLY);
  const { child } = runChild(`
    installShutdownLog({
      onLine: () => {},
      exitWatchdog: (pid) => fs.writeSync(1, String(armExitWatchdog({ pid, afterMs: 300 }).pid)),
    });
    process.on('exit', stall);
    process.exit(0);
  `, { stderr: writer });
  fs.closeSync(writer);
  let watchdogPid = 0;
  child.stdout.on('data', (s) => { watchdogPid = Number(s); });
  guard(t, child);
  t.after(() => {
    try { if (watchdogPid) process.kill(watchdogPid, 'SIGKILL'); } catch { /* already gone */ }
    fs.closeSync(reader);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const startedAt = Date.now();
  const [, signal] = await once(child, 'exit');
  assert.equal(signal, 'SIGKILL');
  assert.ok(Date.now() - startedAt < 3000, `took ${Date.now() - startedAt}ms`);
  let drained = '';
  const buf = Buffer.alloc(65536);
  const deadline = Date.now() + 3000;
  while (!drained.includes('exit stalled') && Date.now() < deadline) {
    try { drained += buf.toString('utf8', 0, fs.readSync(reader, buf)).replace(/\0/g, ''); } catch (err) { if (err.code !== 'EAGAIN') throw err; await delay(20); }
  }
  assert.match(drained, /exit stalled for 0\.3s — watchdog sent SIGKILL/);
});

function runWatchdogSource({ ppid, afterMs = 0, onWrite = () => {} }) {
  const events = [];
  const fakeProcess = {
    argv: ['node', '123', String(afterMs)],
    get ppid() { events.push(`ppid ${ppid()}`); return ppid(); },
    kill: (pid, sig) => events.push(`kill ${pid} ${sig}`),
    exit: () => { events.push('exit'); throw new Error('exited'); },
  };
  let tick;
  const fakeFs = { writeSync: () => { events.push('write'); onWrite(); } };
  vm.runInNewContext(WATCHDOG, { require: () => fakeFs, process: fakeProcess, setInterval: (fn) => { tick = fn; }, Date });
  try { tick(); } catch (err) { if (err.message !== 'exited') throw err; }
  return events;
}

test('the parent check is the last thing before the signal, and logging comes after it', () => {
  let parent = 123;
  const events = runWatchdogSource({ ppid: () => parent, onWrite: () => { parent = 1; } });
  assert.deepEqual(events, ['ppid 123', 'kill 123 SIGKILL', 'write', 'exit']);
});

test('the watchdog signals nothing once its parent is gone, and nothing before the deadline', () => {
  assert.deepEqual(runWatchdogSource({ ppid: () => 1 }), ['ppid 1', 'exit']);
  assert.deepEqual(runWatchdogSource({ ppid: () => 123, afterMs: 60000 }), ['ppid 123']);
});

test('a normal exit leaves no trace and the watchdog goes with it', { timeout: 10000 }, async (t) => {
  const { child, closed } = runChild(`
    installShutdownLog({
      onLine: () => {},
      exitWatchdog: (pid) => fs.writeSync(1, String(armExitWatchdog({ pid, afterMs: 300 }).pid)),
    });
    process.exit(0);
  `);
  guard(t, child);
  const result = await closed;
  assert.equal(result.code, 0);
  assert.equal(result.signal, null);
  assert.doesNotMatch(result.stderr, /exit stalled/);
  const watchdogPid = Number(result.stdout);
  assert.ok(watchdogPid > 0);
  await new Promise((r) => setTimeout(r, 400));
  assert.throws(() => process.kill(watchdogPid, 0), { code: 'ESRCH' });
});

test('an in-process unref\'d timer cannot fire once exit is blocked, which is why the watchdog is a separate process', { timeout: 10000 }, async (t) => {
  const { child, closed } = runChild(`
    setTimeout(() => { fs.writeSync(2, 'timer fired'); process.kill(process.pid, 'SIGKILL'); }, 50).unref();
    process.on('exit', stall);
    process.exit(0);
  `, { stallMs: 1000 });
  guard(t, child);
  const result = await closed;
  assert.equal(result.code, 0);
  assert.equal(result.signal, null);
  assert.doesNotMatch(result.stderr, /timer fired/);
});

test('the watchdog is armed with the pid before the shutdown line, and a failure to arm cannot block the exit', () => {
  const lifecycle = new EventEmitter();
  lifecycle.exit = () => {};
  const order = [];
  installShutdownLog({ process: lifecycle, pid: 42, onLine: () => order.push('line'), exitWatchdog: (pid) => { order.push(pid); throw new Error('spawn failed'); } });
  lifecycle.emit('exit', 0);
  assert.deepEqual(order, [42, 'line']);
});

test('no watchdog is armed unless one is passed', () => {
  const lifecycle = new EventEmitter();
  installShutdownLog({ process: lifecycle, onLine: () => {} });
  assert.equal(lifecycle.listenerCount('exit'), 1);
});

test('armExitWatchdog spawns a detached node watchdog with an empty env, and swallows a spawn that throws', () => {
  const calls = [];
  const fake = { on: () => {}, unref: () => calls.push('unref') };
  armExitWatchdog({ pid: 99, afterMs: 1234, spawnFn: (cmd, args, opts) => { calls.push({ cmd, args: args.slice(2), opts }); return fake; } });
  assert.equal(calls[0].cmd, process.execPath);
  assert.deepEqual(calls[0].args, ['99', '1234']);
  assert.equal(calls[0].opts.detached, true);
  assert.deepEqual(calls[0].opts.env, {});
  assert.equal(calls[1], 'unref');
  assert.equal(armExitWatchdog({ spawnFn: () => { throw new Error('EAGAIN'); } }), null);
});

test('the watchdog waits 10s by default before killing a stalled exit', () => {
  let args;
  armExitWatchdog({ pid: 99, spawnFn: (cmd, a) => { args = a.slice(2); return {}; } });
  assert.deepEqual(args, ['99', '10000']);
});
