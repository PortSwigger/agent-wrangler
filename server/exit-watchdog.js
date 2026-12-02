// A process.exit() can hang after the 'exit' event: libuv's exit-time destructor
// joins every threadpool thread, so one stuck on a blocking task (a DNS lookup, a
// hung filesystem call, a native addon) holds the process — and its port — forever,
// and launchd only restarts a process that actually exits. Once the main thread is
// blocked there, no timer in this process can ever run, so the backstop is a
// separate process.
//
// The watchdog kills its PARENT only while it is still the parent: process.ppid is
// read live, and once the server dies the watchdog is reparented (to launchd, or a
// subreaper on Linux), so a later read never matches a reused PID. That read is the
// last thing before the signal, leaving only the instant between the two syscalls
// for the server to die AND its PID to be reused. The log line comes after the
// kill: a stderr sink that blocks must not hold the server up with it.

import { spawn } from 'node:child_process';

export const WATCHDOG = `
const fs = require('node:fs');
const pid = Number(process.argv[1]);
const afterMs = Number(process.argv[2]);
const startedAt = Date.now();
setInterval(() => {
  const stalled = Date.now() - startedAt >= afterMs;
  if (process.ppid !== pid) process.exit(0);
  if (!stalled) return;
  try { process.kill(pid, 'SIGKILL'); } catch {}
  try {
    fs.writeSync(2, new Date().toISOString() + ' [agent-wrangler] exit stalled for ' + (afterMs / 1000) + 's — watchdog sent SIGKILL to pid ' + pid + '\\n');
  } catch {}
  process.exit(0);
}, 100);
`;

export function armExitWatchdog({ pid = process.pid, afterMs = 10000, spawnFn = spawn } = {}) {
  try {
    const child = spawnFn(process.execPath, ['-e', WATCHDOG, String(pid), String(afterMs)], {
      detached: true,
      stdio: ['ignore', 'ignore', 'inherit'],
      env: {},
    });
    child.on?.('error', () => {});
    child.unref?.();
    return child;
  } catch {
    return null;
  }
}
