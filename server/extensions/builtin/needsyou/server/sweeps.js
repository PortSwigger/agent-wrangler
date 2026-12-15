import { deliverAnswer, isDue } from './answer.js';
import { settleInbox } from './data-dir.js';

// Expiry, delivery and retention sweeps (docs/specs/ws5-lifecycle.md). A sweep is
// `{ id, everyMs, run({ host }) }`, fire-and-forget; a throw is logged by the host.
// Quiet by design: one log line only on a tick that changed something, counts only.

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 7;
const BOOT_DELAY_MS = 30_000;
const SETTLE_EVERY_MS = 5_000;

function retentionMs(host) {
  const v = host.settings?.get?.('retentionDays');
  const days = Number.isFinite(v) && v >= 1 && v <= 90 ? v : DEFAULT_RETENTION_DAYS;
  return days * DAY_MS;
}

async function removeExpiredResolved(host) {
  const store = host.stores.inbox;
  const cutoff = store.now() - retentionMs(host);
  const ids = store.snapshot()
    .filter((i) => i.state === 'resolved' && i.updatedAt < cutoff)
    .map((i) => i.id);
  if (!ids.length) return;
  const n = store.remove(ids);
  if (n) {
    host.log?.(`retention removed ${n} resolved item${n === 1 ? '' : 's'}`);
    await host.rebuild();
  }
}

async function resolveExpired(host) {
  const store = host.stores.inbox;
  const t = store.now();
  const hit = store.resolveWhere((i) => i.source === 'agent' && i.state === 'open' && i.expiresAt != null && i.expiresAt <= t, 'expired');
  if (hit.length) {
    host.log?.(`expiry resolved ${hit.length} item${hit.length === 1 ? '' : 's'}`);
    await host.rebuild();
  }
}

// Sends every answer still waiting, oldest first: never attempted (the
// server stopped first) or due an automatic retry. Closure notices are never
// sent from here: a sweep is not the human acting, and sending could wake a
// card. They wait for the agent's next tool call. One send at a time; a sweep
// tick that finds one still running leaves it to that run.
const running = new WeakSet();
async function sendDue(host) {
  const store = host.stores.inbox;
  if (running.has(store)) return;
  running.add(store);
  let sent = 0;
  try {
    for (const { id } of store.snapshot().reverse()) {
      // Re-read: an earlier send in this tick may have taken long enough for
      // this item to be received, dismissed, archived or removed meanwhile.
      const item = store.get(id);
      const t = store.now();
      let after;
      if (item?.state === 'answered' && isDue(item.answer, t)) after = await deliverAnswer(host, store, id);
      else continue;
      if (after?.updatedAt !== item.updatedAt) sent++;
    }
  } finally {
    running.delete(store);
  }
  if (sent) {
    host.log?.(`delivery sent ${sent} waiting message${sent === 1 ? '' : 's'}`);
    await host.rebuild();
  }
}

// Sweeps have only `everyMs`, so the "once, 30 s after activation" retention
// run is a short-interval sweep that does its work on its first tick for each
// store instance. The wrangler builds the store afresh on every activation, so
// keying on it (not a closure flag) runs it again after a disable and enable.
// Later ticks are a WeakSet lookup and nothing more.
export function makeSweeps({ paths = {} } = {}) {
  const bootDone = new WeakSet();
  const settled = new WeakSet();
  return [
    {
      id: 'settle-file',
      everyMs: SETTLE_EVERY_MS,
      run: ({ host }) => {
        const store = host.stores.inbox;
        if (settled.has(store)) return;
        if (settleInbox(store, { ...paths, log: (line) => host.log?.(line) })) settled.add(store);
      },
    },
    { id: 'retention', everyMs: 60 * 60 * 1000, run: ({ host }) => removeExpiredResolved(host) },
    { id: 'expiry', everyMs: 60 * 1000, run: ({ host }) => resolveExpired(host) },
    { id: 'delivery', everyMs: 15 * 1000, run: ({ host }) => sendDue(host) },
    {
      id: 'retention-boot',
      everyMs: BOOT_DELAY_MS,
      run: ({ host }) => {
        const store = host.stores.inbox;
        if (bootDone.has(store)) return;
        bootDone.add(store);
        return removeExpiredResolved(host);
      },
    },
  ];
}

export const inboxSweeps = makeSweeps();
