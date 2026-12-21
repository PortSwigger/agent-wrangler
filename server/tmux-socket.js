import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { logWarn } from './log.js';

// Per-install tmux socket isolation. Each install runs its sessions on its own
// generated tmux socket (config.json `tmuxSocket`), so a second instance (a dev
// sandbox with its own AW_DATA_DIR) is isolated by construction. Legacy sessions
// created before this feature have no recorded socket — they live on the default
// socket and are drained as they end or are resumed onto the generated socket.

// Keep the logical name in config and mappings. All tmux clients in the board
// process (including discovery, shell terminals and PTY attach) resolve it here.
let instanceSocket;

export function tmuxSocketArgs(socketName) {
  if (instanceSocket && socketName === instanceSocket.name) return ['-S', instanceSocket.file];
  return socketName ? ['-L', socketName] : [];
}

// A -L socket can disappear in a temporary-directory cleanup while tmux and
// every agent on it keep running. The next new-session would start a second
// server, leaving the first one holding the agents' transcripts open.
// Run once after acquiring the install lock, before the first discovery scan.
export async function configureInstanceSocket(name, dataDir, probeNamedSocket) {
  instanceSocket = undefined;
  // Explicitly named dev sockets and the shared default stay on their old paths.
  if (!/^aw-[0-9a-f]{8}$/.test(name) || name === process.env.AW_TMUX_SOCKET) return;
  const dir = path.join(dataDir, 'tmux');
  const file = path.join(dir, name);
  try {
    // Leave room for the terminating NUL in macOS's 104-byte sun_path.
    if (Buffer.byteLength(file) >= (process.platform === 'darwin' ? 104 : 108)) {
      throw new Error('socket path too long');
    }
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(dir);
    if (!stat.isDirectory() || stat.uid !== process.getuid() || (stat.mode & 0o077)) {
      throw new Error('tmux directory must be private to the current user');
    }
    const existing = fs.lstatSync(file, { throwIfNoEntry: false });
    if (existing) {
      if (!existing.isSocket() || existing.uid !== process.getuid()) throw new Error('unexpected socket file');
    } else {
      // Upgrade a live server in place. A second link to the same socket
      // survives removal of its temporary name, without restarting any pane.
      // Across filesystems link() fails, so keep using -L until that server exits.
      const old = await probeNamedSocket();
      if (old) {
        const source = fs.lstatSync(old);
        if (!source.isSocket() || source.uid !== process.getuid() || path.basename(old) !== name) {
          throw new Error('unexpected named socket');
        }
        fs.linkSync(old, file);
      }
    }
    instanceSocket = { name, file };
  } catch (err) {
    logWarn(`[tmux] keeping -L ${name} because ${file} is unavailable: ${err.message}`);
  }
}

// The socket a mapping entry's tmux runs on. A recorded socket wins; absent means
// a legacy (pre-migration) session, which lives on `legacySocket` — the default
// socket ('') in production, overridable for isolated migration testing.
export function socketForEntry(entry, legacySocket = '') {
  return entry?.socket || legacySocket;
}

// Which sockets discovery must scan: always this install's generated socket, plus
// the legacy socket while any non-archived legacy (socket-less) session remains.
// Once those drain, the legacy socket drops out — migration completes on its own.
// `legacySocket` is '' (the real default socket) in production.
export function socketsToScan(entries, instanceSocket, legacySocket = '') {
  const sockets = [instanceSocket];
  const hasLegacy = entries.some((e) => !e?.archivedAt && !e?.socket);
  if (hasLegacy) sockets.push(legacySocket);
  return sockets;
}

// A fresh per-install socket name.
export function generateSocketName() {
  return `aw-${crypto.randomBytes(4).toString('hex')}`;
}
