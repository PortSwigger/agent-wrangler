import fs from 'node:fs';
import net from 'node:net';
import { fileURLToPath } from 'node:url';

// Wakes a dormant card from activate(), the way Hive can at boot, and records
// the MCP URL its launch was given and whether anything answered there.
// server/boot-launch-gate.test.js reads the record.
const dir = fileURLToPath(new URL('.', import.meta.url));
const CARD = 'boot-launch-probe-card';

function answers(port) {
  return new Promise((resolve) => {
    const socket = net.connect({ port, host: '127.0.0.1' });
    socket.once('connect', () => { socket.destroy(); resolve(true); });
    socket.once('error', () => resolve(false));
  });
}

export default {
  id: 'boot-launch-probe',
  dir,
  label: 'Boot launch probe',
  defaultEnabled: true,
  requires: ['sessions:wake'],
  runtimes: [{
    id: 'boot-probe',
    label: 'Boot probe',
    agents: ['claude'],
    skipsHostResumeGuard: true,
    async wrapLaunch({ inner }) {
      const port = Number(/127\.0\.0\.1:(\d+)\/mcp/.exec(inner)?.[1] || 0);
      const listening = port > 0 && await answers(port);
      fs.writeFileSync(new URL('launch.json', import.meta.url), JSON.stringify({ port, listening }));
      throw new Error('boot launch probe: recorded, not launching');
    },
  }],
  activate({ host }) {
    host.sessions.wake(CARD, { cwd: dir }).catch(() => {});
  },
};
