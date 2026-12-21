// Chrome normally restores installed apps itself. If an update dropped the
// window, the board server survives and can reopen the same macOS app shim.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const CHROME = 'com.google.Chrome';

// Chromium's GenerateAppIdFromManifestId hashes twice and encodes each
// hex digit as a-p. Our manifest ID defaults to the absolute start_url.
function appBundle(host) {
  const sha256 = (data) => createHash('sha256').update(data).digest();
  const hex = sha256(sha256(`http://${host}/`)).toString('hex').slice(0, 32);
  return `${CHROME}.app.${hex.replace(/./g, (c) => 'abcdefghijklmnop'[parseInt(c, 16)])}`;
}

export function createChromeAppRestore({
  platform = process.platform, env = process.env, exec = promisify(execFile),
  wait = (ms) => delay(ms, undefined, { ref: false }),
} = {}) {
  // AW_NO_OPEN only governs server startup. An already open window is opt-in.
  if (platform !== 'darwin' || env.AW_RESTORE_CHROME_APP === '0') return null;
  const windows = new Map();

  async function running(bundle) {
    // Ask Launch Services for the running build. The copy on disk can
    // already be the new version while Chrome waits for a relaunch.
    const { stdout } = await exec('/usr/bin/lsappinfo', [
      '-all', 'info', '-only', 'pid', '-only', 'version', bundle,
    ], { timeout: 2000 });
    if (!stdout.trim()) return null;
    const pid = /"pid"\s*=\s*(\d+)/.exec(stdout)?.[1];
    const version = /"CFBundleVersion"\s*=\s*"([\d.]+)"/.exec(stdout)?.[1];
    if (!pid || !version) throw new Error('Unrecognised lsappinfo output');
    return { pid, version };
  }

  async function restore(bundle, state) {
    const closed = Date.now();
    const before = await state.before;
    if (!before) return;
    // An ordinary window close leaves Chrome running. If it exited,
    // give its built-in session restore first chance to reopen the app.
    await wait(5000);
    if (windows.get(bundle) !== state || (await running(CHROME))?.pid === before.pid) return;
    await wait(10000);
    if (windows.get(bundle) !== state || Date.now() - closed > 30000) return;
    const after = await running(CHROME);
    if (!after || after.pid === before.pid || after.version === before.version) return;
    if (await running(bundle) || windows.get(bundle) !== state) return;
    await exec('/usr/bin/open', ['-g', '-b', bundle], { timeout: 5000 });
  }

  return (req, port) => {
    const { host } = req.headers;
    if (req.headers['sec-fetch-site'] !== 'same-origin' ||
        !['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress) ||
        ![`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`].includes(host)) return;
    const bundle = appBundle(host);
    let state = windows.get(bundle);
    if (!state?.count) {
      // A reconnect supersedes any pending restore, including a reload.
      const before = Promise.all([running(CHROME), running(bundle)])
        .then(([chrome, app]) => app && chrome).catch(() => null);
      state = { before, count: 0 };
      windows.set(bundle, state);
    }
    state.count++;
    req.once('close', () => {
      if (--state.count) return;
      // No launch on a failed probe, or retry if the app was uninstalled.
      restore(bundle, state).catch(() => {}).finally(() => {
        if (windows.get(bundle) === state) windows.delete(bundle);
      });
    });
  };
}
