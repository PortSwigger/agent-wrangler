import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MailboxStore, SETTLE_MS } from './mailbox-store.js';
import { sweepDueSettles, createMailSettleSweeper, createDeferralTracker, DEFER_LOG_AFTER_MS, DRAFT_SURFACE_AFTER_MS } from './mail-runner.js';
import { createPaneDeferral } from './pane-deferral.js';

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-mailrunner-')), 'mailbox.json');
}
function deps({ mailStore, live = {}, entries = {} } = {}) {
  const sent = [];
  const resumed = [];
  const errors = [];
  return {
    mailStore, sent, resumed, errors,
    sessionManager: {
      entryFor: (id) => entries[id] || (live[id] ? {} : null),
      isResuming: () => false,
      resume: async (id, dir, opts) => { resumed.push({ id, dir, opts }); return { tmux: 'cc_woken' }; },
    },
    tmuxFor: (id) => live[id]?.tmux ?? null,
    socketFor: (id) => live[id]?.socket ?? '',
    taskStore: { taskFor: () => null },
    mcpSeenAt: () => Date.now(),
    sendText: async (name, text, socket) => { sent.push({ name, text, socket }); },
    // The live announcement goes through paneDeferral; this double records the
    // notification and lets individual tests model a deferred send.
    paneDeferral: {
      deliverOrDefer: async ({ text, tmux, socket }) => { sent.push({ name: tmux, text, socket }); return 'sent'; },
    },
    onError: (to, err) => { errors.push({ to, err }); },
  };
}

test('sweepDueSettles: notifies a live recipient and marks the window notified', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'hi' }, 0);
  const d = deps({ mailStore: store, live: { CARD1: { tmux: 'cc_one', socket: '/s' } } });
  await sweepDueSettles(d, SETTLE_MS);
  assert.equal(d.sent.length, 1);
  assert.match(d.sent[0].text, /1 message\. Call read_mail now/);
  assert.equal(d.sent[0].name, 'cc_one');
  assert.ok(store.boxes.get('CARD1').lastNotifiedAt != null);
});

test('sweepDueSettles: fan-in batch — one notification for the whole batch, not one per message', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'one' }, 0);
  store.append('CARD1', { from: 'sess_b', body: 'two' }, 100);
  const d = deps({ mailStore: store, live: { CARD1: { tmux: 'cc_one', socket: '/s' } } });
  await sweepDueSettles(d, SETTLE_MS);
  assert.equal(d.sent.length, 1);
  assert.match(d.sent[0].text, /2 messages\. Call read_mail now/);
});

// Model a successful socket write whose identical peer content is silently
// suppressed. Consumption (read_mail's drain) happens separately from sending.
for (const drainBetweenBatches of [true, false]) {
  test(`Claude successive equal-count batches survive identical-content suppression: ${drainBetweenBatches ? 'draining between batches' : 'another batch before drain'}`, async (t) => {
    const file = tmpFile();
    t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
    let store = new MailboxStore(file);
    const d = deps({
      mailStore: store,
      live: { CARD1: { tmux: 'cc_one', socket: '/s' } },
      entries: { CARD1: { agent: 'claude', liveSessionId: 'LIVE1' } },
    });
    const seen = new Set();
    const accepted = [];
    const attempts = [];
    d.findSocket = () => ({ socketPath: '/s/claude.sock', keyPath: '/s/claude.key' });
    d.sendSocket = async (_target, text) => {
      attempts.push(text);
      if (seen.has(text)) return; // A completed write does not prove consumption.
      seen.add(text);
      accepted.push(text);
    };
    const ids = [];
    const drained = [];
    const addBatch = (now) => {
      for (const body of ['first private body', 'second private body']) {
        ids.push(store.append('CARD1', { from: 'same_sender', body }, now).id);
      }
    };
    const notify = async (now, count) => {
      const before = accepted.length;
      assert.equal(await sweepDueSettles(d, now), 1);
      assert.equal(accepted.length, before + 1, 'Claude must accept each notification despite identical-content suppression');
      assert.match(accepted.at(-1), new RegExp(`^\\[Agent Wrangler\\] 📬 New mail — ${count} messages\\. Call read_mail now, then continue your work\\.`));
      assert.doesNotMatch(accepted.at(-1), /same_sender|private body|mail_/);
      assert.equal(store.unreadMessages('CARD1').length, count, 'sending leaves mail unread');
      assert.equal(store.boxes.get('CARD1').lastNotifiedAt, now);
      assert.equal(await sweepDueSettles(d, now + 1), 0, 'no duplicate settle delivery');
    };
    const drain = () => {
      drained.push(...store.drain('CARD1'));
      assert.equal(store.unreadMessages('CARD1').length, 0);
      assert.deepEqual(store.drain('CARD1'), [], 'mail is consumed only once');
    };

    addBatch(0);
    await notify(SETTLE_MS, 2);
    if (drainBetweenBatches) drain();
    addBatch(SETTLE_MS + 1);
    await notify(2 * SETTLE_MS + 1, drainBetweenBatches ? 2 : 4);
    drain();
    // Reload the mailbox between batches, as after a server restart.
    store = d.mailStore = new MailboxStore(file);
    addBatch(2 * SETTLE_MS + 2);
    await notify(3 * SETTLE_MS + 2, 2);
    // Drain the reloaded store, as the recipient would after restart.
    drained.push(...d.mailStore.drain('CARD1'));
    assert.equal(d.mailStore.unreadMessages('CARD1').length, 0);
    assert.deepEqual(drained.map((m) => m.id), ids);
    assert.ok(d.mailStore.list('CARD1').every((m) => m.state === 'read'));
    assert.equal(attempts.length, 3);
    assert.equal(new Set(attempts).size, 3);
    assert.deepEqual(d.sent, [], 'the socket path never touches the pane');
  });
}

test('Codex mail held for a draft survives restart and delivers once during the same active turn', async () => {
  const file = tmpFile();
  const store = new MailboxStore(file);
  store.append('CARD1', { from: 'sess_a', body: 'one' }, 0);
  const d = deps({
    mailStore: store,
    live: { CARD1: { tmux: 'cx_one', socket: '/s' } },
    entries: { CARD1: { agent: 'codex' } },
  });
  const E = '\x1b';
  const working = `${E}[1m•${E}[0m Working (20m · esc to interrupt)`;
  let composer = `${E}[1m›${E}[0m a human draft`;
  d.paneDeferral = createPaneDeferral({
    tmuxFor: d.tmuxFor, socketFor: d.socketFor, agentFor: () => 'codex',
    statusFor: () => 'working', capture: async () => `${working}\n${composer}`,
    sendText: d.sendText,
  });

  assert.equal(await sweepDueSettles(d, SETTLE_MS), 0);
  assert.equal(store.list('CARD1')[0].state, 'unread');
  assert.deepEqual(d.paneDeferral.pending('CARD1'), []);
  assert.deepEqual(d.sent, []);

  d.mailStore = new MailboxStore(file);
  d.mailStore.append('CARD1', { from: 'sess_b', body: 'two' }, SETTLE_MS + 1);
  composer = `${E}[1m›${E}[0m ${E}[2mAsk Codex to do anything${E}[0m`;
  assert.equal(await sweepDueSettles(d, 2 * SETTLE_MS), 1);
  assert.equal(d.sent.length, 1);
  assert.match(d.sent[0].text, /2 messages\. Call read_mail now/);
  assert.equal(d.mailStore.boxes.get('CARD1').lastNotifiedAt, 2 * SETTLE_MS);
  assert.equal(d.mailStore.unreadMessages('CARD1').length, 2, 'notification does not mark mail read');
  assert.equal(await sweepDueSettles(d, 3 * SETTLE_MS), 0);
  assert.equal(d.sent.length, 1, 'the notified batch must not be pasted again');
});

test('a working Codex draft surfaces the held-mail warning and clears it on delivery', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'guidance' }, 0);
  const d = deps({
    mailStore: store,
    live: { CARD1: { tmux: 'cx_one', socket: '/s' } },
    entries: { CARD1: { agent: 'codex' } },
  });
  const E = '\x1b';
  let composer = `${E}[1m›${E}[0m a human draft`;
  d.deferrals = createDeferralTracker({ log: () => {} });
  d.paneDeferral = createPaneDeferral({
    tmuxFor: d.tmuxFor, socketFor: d.socketFor, agentFor: () => 'codex',
    statusFor: () => 'working',
    capture: async () => `${E}[1m•${E}[0m Working (3m • esc to interrupt)\n${composer}`,
    sendText: d.sendText,
  });
  for (let now = SETTLE_MS; now <= SETTLE_MS + DRAFT_SURFACE_AFTER_MS; now += SETTLE_MS) {
    assert.equal(await sweepDueSettles(d, now), 0);
    assert.equal(d.deferrals.draftBlocked('CARD1', now), now === SETTLE_MS + DRAFT_SURFACE_AFTER_MS);
  }
  assert.deepEqual(d.sent, []);

  composer = `${E}[1m›${E}[0m ${E}[2mAsk Codex to do anything${E}[0m`;
  const deliveredAt = DRAFT_SURFACE_AFTER_MS + 2 * SETTLE_MS;
  assert.equal(await sweepDueSettles(d, deliveredAt), 1);
  assert.equal(d.deferrals.draftBlocked('CARD1', deliveredAt), false);
  assert.equal(d.sent.length, 1);
  assert.equal(store.unreadMessages('CARD1').length, 1, 'notification does not read the mail');
});

test('sweepDueSettles: deferred live delivery stays unread and retries the latest batch', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'one' }, 0);
  const d = deps({ mailStore: store, live: { CARD1: { tmux: 'cc_one', socket: '/s' } } });
  const attempted = [];
  let result = 'deferred';
  d.paneDeferral.deliverOrDefer = async ({ text }) => {
    attempted.push(text);
    return result;
  };

  await sweepDueSettles(d, SETTLE_MS);
  assert.equal(store.list('CARD1')[0].state, 'unread');
  assert.equal(store.boxes.get('CARD1').lastNotifiedAt, null);
  assert.equal(store.boxes.get('CARD1').settleDeadline, 2 * SETTLE_MS);

  store.append('CARD1', { from: 'sess_b', body: 'two' }, SETTLE_MS + 1);
  result = 'sent';
  await sweepDueSettles(d, 2 * SETTLE_MS);
  assert.match(attempted[0], /1 message/);
  assert.match(attempted[1], /2 messages/);
  assert.equal(store.boxes.get('CARD1').lastNotifiedAt, 2 * SETTLE_MS);
});

test('sweepDueSettles: persists deferred recipients in one retry update', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'one' }, 0);
  store.append('CARD2', { from: 'sess_b', body: 'two' }, 0);
  const save = store._save.bind(store);
  let saves = 0;
  store._save = () => { saves += 1; save(); };
  const d = deps({
    mailStore: store,
    live: {
      CARD1: { tmux: 'cc_one', socket: '/s/1' },
      CARD2: { tmux: 'cc_two', socket: '/s/2' },
    },
  });
  d.paneDeferral.deliverOrDefer = async () => 'deferred';

  await sweepDueSettles(d, SETTLE_MS);

  assert.equal(saves, 2, 'one save claims due windows and one persists all retry deadlines');
  assert.equal(store.boxes.get('CARD1').settleDeadline, 2 * SETTLE_MS);
  assert.equal(store.boxes.get('CARD2').settleDeadline, 2 * SETTLE_MS);
});

test('sweepDueSettles: not-yet-due recipient is left alone', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'hi' }, 0);
  const d = deps({ mailStore: store, live: { CARD1: { tmux: 'cc_one', socket: '/s' } } });
  await sweepDueSettles(d, SETTLE_MS - 1);
  assert.equal(d.sent.length, 0);
});

test('sweepDueSettles: recipient archived during the settle window is marked undeliverable, never woken', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'hi' }, 0);
  const d = deps({ mailStore: store, entries: { CARD1: { archivedAt: Date.now() } } });
  await sweepDueSettles(d, SETTLE_MS);
  assert.equal(d.sent.length, 0);
  assert.equal(d.resumed.length, 0);
  assert.equal(store.drain('CARD1').length, 0); // never delivered as if it just arrived
  assert.equal(store.getOne('CARD1', store.list('CARD1')[0].id).state, 'undeliverable');
});

test('sweepDueSettles: dormant recipient stays unread until resumed', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'hi' }, 0);
  const d = deps({ mailStore: store, entries: { CARD1: { cwd: '/tmp/session' } } });
  const notified = await sweepDueSettles(d, SETTLE_MS);
  assert.equal(notified, 0);
  assert.equal(d.resumed.length, 0);
  assert.equal(d.sent.length, 0);
  assert.equal(store.list('CARD1')[0].state, 'unread');
  assert.equal(store.boxes.get('CARD1').lastNotifiedAt, null);
  assert.equal(store.boxes.get('CARD1').settleDeadline, 2 * SETTLE_MS);
});

test('sweepDueSettles: a delivery failure is isolated (surfaced via onError) and does not abort the rest of the sweep', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'hi' }, 0);
  store.append('CARD2', { from: 'sess_b', body: 'hi' }, 0);
  const d = deps({
    mailStore: store,
    live: { CARD1: { tmux: 'cc_one', socket: '/s/1' }, CARD2: { tmux: 'cc_two', socket: '/s/2' } },
  });
  d.paneDeferral.deliverOrDefer = async ({ id, text, tmux, socket }) => {
    if (id === 'CARD1') throw new Error('tmux gone');
    d.sent.push({ name: tmux, text, socket });
    return 'sent';
  };
  await sweepDueSettles(d, SETTLE_MS);
  assert.equal(d.errors.length, 1);
  assert.equal(d.errors[0].to, 'CARD1');
  assert.match(d.errors[0].err.message, /tmux gone/);
  assert.equal(d.sent.length, 1); // CARD2 still got notified
  assert.equal(d.sent[0].name, 'cc_two');
});

test('sweepDueSettles: a deferred delivery re-arms the settle window until the pane is ready', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'hi' }, 0);
  const d = deps({ mailStore: store, live: { CARD1: { tmux: 'cc_one', socket: '/s' } } });
  let delivery = 'deferred';
  d.paneDeferral.deliverOrDefer = async ({ text, tmux, socket }) => {
    if (delivery === 'deferred') return delivery;
    d.sent.push({ name: tmux, text, socket });
    return 'sent';
  };
  await sweepDueSettles(d, SETTLE_MS);
  assert.equal(store.list('CARD1')[0].state, 'unread'); // never dropped, never marked undeliverable
  assert.equal(d.errors.length, 0);

  // A fresh window is open — the next sweep at its new deadline retries.
  const box = store.boxes.get('CARD1');
  assert.equal(box.settleDeadline, SETTLE_MS + SETTLE_MS);
  delivery = 'sent';
  await sweepDueSettles(d, SETTLE_MS + SETTLE_MS);
  assert.equal(store.boxes.get('CARD1').lastNotifiedAt, SETTLE_MS + SETTLE_MS);
});

test('sweepDueSettles: an unexpected throw also re-arms the settle window (not just an explicit error mode)', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'hi' }, 0);
  const d = deps({ mailStore: store, live: { CARD1: { tmux: 'cc_one', socket: '/s' } } });
  // The live transport is paneDeferral now, so that is what has to throw. (The
  // real one doesn't throw on a dead pane — it queues the line for its own
  // drain, which is a strictly better retry owner than re-arming the window.
  // This pins the surrounding guarantee: whatever the transport throws, the
  // mail is never dropped and the window re-arms.)
  d.paneDeferral = { deliverOrDefer: async () => { throw new Error('tmux gone'); } };
  await sweepDueSettles(d, SETTLE_MS);
  assert.equal(store.boxes.get('CARD1').settleDeadline, SETTLE_MS + SETTLE_MS);
  assert.equal(store.list('CARD1')[0].state, 'unread');
});

test('createMailSettleSweeper: an overlapping tick is a no-op (in-flight guard)', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'hi' }, 0);
  let deliveries = 0;
  const d = deps({ mailStore: store, live: { CARD1: { tmux: 'cc_one', socket: '/s' } } });
  d.paneDeferral.deliverOrDefer = async () => {
    deliveries += 1;
    await new Promise((r) => setTimeout(r, 20));
    return 'deferred';
  };
  const sweep = createMailSettleSweeper(d);
  const [a, b] = await Promise.all([sweep(SETTLE_MS), sweep(SETTLE_MS)]);
  assert.ok(a.skipped || b.skipped); // exactly one of the two ticks is skipped
  assert.equal(deliveries, 1);
});

test('createMailSettleSweeper reports live notifications', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'hi' }, 0);
  const d = deps({ mailStore: store, live: { CARD1: { tmux: 'cc_one', socket: '/s' } } });
  const sweep = createMailSettleSweeper(d);
  assert.deepEqual(await sweep(SETTLE_MS), { skipped: false, notified: 1 });
});

test('restart safety: a settle window whose deadline passed while the process was down fires on the first sweep after boot', async () => {
  const file = tmpFile();
  const store = new MailboxStore(file);
  store.append('CARD1', { from: 'sess_a', body: 'hi' }, 0);
  const reloaded = new MailboxStore(file); // simulates a restart
  const d = deps({ mailStore: reloaded, live: { CARD1: { tmux: 'cc_one', socket: '/s' } } });
  await sweepDueSettles(d, SETTLE_MS + 60 * 60 * 1000); // long down
  assert.equal(d.sent.length, 1);
});

test('a mail notification held past a minute is logged once with its reason', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'hi' }, 0);
  const d = deps({ mailStore: store, live: { CARD1: { tmux: 'cc_one', socket: '/s' } } });
  const logs = [];
  d.log = (line) => logs.push(line);
  let delivery = 'deferred';
  d.paneDeferral.deliverOrDefer = async ({ text, tmux, socket, onDefer }) => {
    if (delivery === 'sent') { d.sent.push({ name: tmux, text, socket }); return 'sent'; }
    onDefer('composer not confirmed empty');
    return 'deferred';
  };
  const sweep = createMailSettleSweeper(d);

  let now = SETTLE_MS;
  for (; now < SETTLE_MS + DEFER_LOG_AFTER_MS; now += SETTLE_MS) await sweep(now);
  assert.deepEqual(logs, []);

  await sweep(now);
  assert.deepEqual(logs, ['[mail] notification to CARD1 deferred 60s: composer not confirmed empty']);
  for (let i = 0; i < 6; i += 1) { now += SETTLE_MS; await sweep(now); }
  assert.equal(logs.length, 1);

  delivery = 'sent';
  now += SETTLE_MS;
  await sweep(now);
  assert.equal(d.sent.length, 1);

  store.append('CARD1', { from: 'sess_a', body: 'again' }, now);
  delivery = 'deferred';
  const restart = now + SETTLE_MS;
  for (now = restart; now <= restart + DEFER_LOG_AFTER_MS; now += SETTLE_MS) await sweep(now);
  assert.equal(logs.length, 2);
  assert.match(logs[1], /deferred 60s: composer not confirmed empty/);
});

test('a deferral tracker starts a fresh episode after a quiet gap', () => {
  const logs = [];
  const t = createDeferralTracker({ log: (line) => logs.push(line) });
  t.deferred('CARD1', 'no tmux target', 0);
  t.deferred('CARD1', 'no tmux target', 20_000);
  t.deferred('CARD1', 'no tmux target', 60_000);
  t.deferred('CARD1', 'no tmux target', 70_000);
  assert.deepEqual(logs, [], 'the 40s gap before 60s started a new episode');
  t.deferred('CARD1', 'pane classified working', 95_000);
  t.deferred('CARD1', 'pane classified working', 120_000);
  assert.deepEqual(logs, ['[mail] notification to CARD1 deferred 60s: pane classified working']);
});

test('mail arriving after a read_mail drain starts a fresh deferral episode', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'first' }, 0);
  const d = deps({ mailStore: store, live: { CARD1: { tmux: 'cc_one', socket: '/s' } } });
  const logs = [];
  d.log = (line) => logs.push(line);
  d.paneDeferral.deliverOrDefer = async ({ onDefer }) => { onDefer('pane classified working'); return 'deferred'; };
  const sweep = createMailSettleSweeper(d);

  let now = SETTLE_MS;
  for (; now <= SETTLE_MS + DEFER_LOG_AFTER_MS; now += SETTLE_MS) await sweep(now);
  assert.equal(logs.length, 1);

  store.drain('CARD1', now);
  store.append('CARD1', { from: 'sess_a', body: 'second' }, now);
  for (let i = 0; i < 6; i += 1) { await sweep(now); now += SETTLE_MS; }
  assert.equal(logs.length, 1, 'the new batch has only been held 50s');
  await sweep(now);
  assert.equal(logs.length, 2);
  assert.match(logs[1], /deferred 60s: pane classified working/);
});

test('a batch read before its log does not hand its start time to the next batch', () => {
  const logs = [];
  const t = createDeferralTracker({ log: (line) => logs.push(line) });
  t.deferred('CARD1', 'pane classified working', 0, ['mail_a']);
  t.deferred('CARD1', 'pane classified working', 25_000, ['mail_a']);
  t.deferred('CARD1', 'pane classified working', 50_000, ['mail_b']);
  t.deferred('CARD1', 'pane classified working', 70_000, ['mail_b']);
  assert.deepEqual(logs, []);
});

test('reading part of a held batch keeps its deferral episode running', () => {
  const logs = [];
  const t = createDeferralTracker({ log: (line) => logs.push(line) });
  t.deferred('CARD1', 'pane classified working', 0, ['mail_a', 'mail_b']);
  t.deferred('CARD1', 'pane classified working', 25_000, ['mail_a', 'mail_b']);
  t.deferred('CARD1', 'pane classified working', 50_000, ['mail_b', 'mail_c']);
  assert.deepEqual(logs, []);
  t.deferred('CARD1', 'pane classified working', 60_000, ['mail_c']);
  assert.deepEqual(logs, ['[mail] notification to CARD1 deferred 60s: pane classified working']);
});

test('a draft-held notification is surfaced only after the threshold', () => {
  const t = createDeferralTracker({ log: () => {} });
  const draft = 'composer not confirmed empty';
  for (let now = 0; now < DRAFT_SURFACE_AFTER_MS; now += 10_000) {
    t.deferred('CARD1', draft, now);
    assert.equal(t.draftBlocked('CARD1', now), false, `${now}ms`);
  }
  t.deferred('CARD1', draft, DRAFT_SURFACE_AFTER_MS);
  assert.equal(t.draftBlocked('CARD1', DRAFT_SURFACE_AFTER_MS), true);
});

test('the draft notice clears on delivery and when retries stop', () => {
  const t = createDeferralTracker({ log: () => {} });
  for (let now = 0; now <= DRAFT_SURFACE_AFTER_MS; now += 10_000) t.deferred('CARD1', 'composer not confirmed empty (after beforeSend)', now);
  assert.equal(t.draftBlocked('CARD1', DRAFT_SURFACE_AFTER_MS), true);
  assert.equal(t.draftBlocked('CARD1', DRAFT_SURFACE_AFTER_MS + 60_000), false, 'stale episode');
  t.resolved('CARD1');
  assert.equal(t.draftBlocked('CARD1', DRAFT_SURFACE_AFTER_MS), false);
});

test('other deferral reasons never surface the draft notice', () => {
  const t = createDeferralTracker({ log: () => {} });
  for (let now = 0; now <= DRAFT_SURFACE_AFTER_MS * 2; now += 10_000) t.deferred('CARD1', 'pane classified working', now);
  assert.equal(t.draftBlocked('CARD1', DRAFT_SURFACE_AFTER_MS * 2), false);
});

test('a draft reason only counts from when it began, not from a busy start', () => {
  const t = createDeferralTracker({ log: () => {} });
  for (let now = 0; now < 100_000; now += 10_000) t.deferred('CARD1', 'pane classified working', now);
  t.deferred('CARD1', 'composer not confirmed empty', 100_000);
  assert.equal(t.draftBlocked('CARD1', 100_000), false);
});

for (const [check, blockedPane] of [
  ['mouse-fragments', '\x1b[1m›\x1b[0m [<35;79;1M[<35;78;1M<35;77;2M;54;9M['],
  ['approval-selector', '  \x1b[1;7m› 1. Allow \x1b[0;7mRun the tool and continue\x1b[0m'],
]) {
  test(`held Codex mail logs ${check} without pane contents after restart`, async (t) => {
    const file = tmpFile();
    t.after(() => fs.rmSync(path.dirname(file), { recursive: true, force: true }));
    const store = new MailboxStore(file);
    store.append('CARD1', { from: 'sess_a', body: 'private mail body' }, 0);
    const d = deps({ mailStore: new MailboxStore(file), live: { CARD1: { tmux: 'cx_one' } }, entries: { CARD1: { agent: 'codex' } } });
    const logs = [];
    d.deferrals = createDeferralTracker({ log: (line) => logs.push(line) });
    let pane = blockedPane;
    d.paneDeferral = createPaneDeferral({
      tmuxFor: d.tmuxFor, agentFor: () => 'codex', capture: async () => pane, sendText: d.sendText,
    });
    for (let now = SETTLE_MS; now <= SETTLE_MS + DEFER_LOG_AFTER_MS; now += SETTLE_MS) {
      assert.equal(await sweepDueSettles(d, now), 0);
    }
    assert.equal(logs.length, 1);
    const diagnostic = JSON.parse(logs[0].slice(logs[0].indexOf('{')));
    assert.equal(diagnostic.check, check);
    assert.doesNotMatch(logs[0], /35;79|Run the tool|private mail body/);
    assert.deepEqual(d.sent, []);
    assert.equal(d.mailStore.boxes.get('CARD1').lastNotifiedAt, null);
    assert.equal(d.mailStore.unreadMessages('CARD1').length, 1);
    pane = '\x1b[1m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m';
    assert.equal(await sweepDueSettles(d, SETTLE_MS * 2 + DEFER_LOG_AFTER_MS), 1);
    assert.equal(d.sent.length, 1);
  });
}

function typedDeps({ store, live = false, status = 'idle', wakes = true } = {}) {
  const d = deps({
    mailStore: store,
    live: live ? { CARD1: { tmux: 'cc_one', socket: '/s' } } : {},
    entries: { CARD1: { cwd: os.tmpdir() } },
  });
  d.wakesDormant = () => wakes;
  d.status = status;
  d.statusFor = () => d.status;
  const calls = [];
  d.calls = calls;
  d.paneDeferral = {
    deliverOrDefer: async (args) => { calls.push(args); d.sent.push({ name: args.tmux, text: args.text, socket: args.socket }); return 'sent'; },
  };
  return d;
}

test('info mail to an idle live recipient is held without a write, then delivered when it starts working', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'status', type: 'info' }, 0);
  const d = typedDeps({ store, live: true });
  let saves = 0;
  const save = store._save.bind(store);
  store._save = () => { saves += 1; return save(); };

  assert.equal(await sweepDueSettles(d, SETTLE_MS), 0);
  assert.equal(await sweepDueSettles(d, SETTLE_MS + 60_000), 0);
  assert.equal(d.sent.length, 0);
  assert.equal(saves, 0);
  assert.equal(store.boxes.get('CARD1').settleDeadline, SETTLE_MS);
  assert.equal(store.list('CARD1')[0].state, 'unread');

  d.status = 'working';
  assert.equal(await sweepDueSettles(d, SETTLE_MS + 62_000), 1);
  assert.equal(d.sent.length, 1);
  assert.equal(d.calls[0].requireWorking, true);
  assert.equal(store.boxes.get('CARD1').lastNotifiedAt, SETTLE_MS + 62_000);
  assert.equal(store.list('CARD1')[0].state, 'unread');
});

test('info mail never wakes a dormant recipient even when mail may wake sessions', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'status', type: 'info' }, 0);
  const d = typedDeps({ store, status: null });
  assert.equal(await sweepDueSettles(d, SETTLE_MS), 0);
  assert.equal(await sweepDueSettles(d, 10 * SETTLE_MS), 0);
  assert.equal(d.resumed.length, 0);
  assert.equal(d.sent.length, 0);
  assert.equal(store.list('CARD1')[0].state, 'unread');
});

test('action mail still wakes a dormant recipient and reaches an idle live one at the settle deadline', async () => {
  const dormantStore = new MailboxStore(tmpFile());
  dormantStore.append('CARD1', { from: 'sess_a', body: 'do this' }, 0);
  const dormant = typedDeps({ store: dormantStore, status: null });
  await sweepDueSettles(dormant, SETTLE_MS);
  assert.equal(dormant.resumed.length, 1);
  assert.deepEqual(dormant.resumed[0].opts, { reason: 'mail', automatic: true });

  const liveStore = new MailboxStore(tmpFile());
  liveStore.append('CARD1', { from: 'sess_a', body: 'do this', type: 'action' }, 0);
  const live = typedDeps({ store: liveStore, live: true });
  assert.equal(await sweepDueSettles(live, SETTLE_MS - 1), 0);
  assert.equal(await sweepDueSettles(live, SETTLE_MS), 1);
  assert.equal(live.sent.length, 1);
  assert.equal(live.calls[0].requireWorking, false);
});

for (const live of [true, false]) {
  test(`action mail joining held info mail is announced together after a fresh settle window (${live ? 'live' : 'dormant'})`, async () => {
    const store = new MailboxStore(tmpFile());
    store.append('CARD1', { from: 'sess_a', body: 'status', type: 'info' }, 0);
    const d = typedDeps({ store, live, status: live ? 'idle' : null });
    assert.equal(await sweepDueSettles(d, SETTLE_MS), 0);
    store.append('CARD1', { from: 'sess_b', body: 'do this' }, 15_000);
    assert.equal(await sweepDueSettles(d, 20_000), 0);
    assert.equal(d.sent.length + d.resumed.length, 0);
    await sweepDueSettles(d, 15_000 + SETTLE_MS);
    if (live) {
      assert.equal(d.sent.length, 1);
      assert.match(d.sent[0].text, /2 messages\./);
      assert.equal(d.calls[0].requireWorking, false);
    } else {
      assert.equal(d.resumed.length, 1);
    }
  });
}

test('info mail after an unread action prompt does not prompt an idle recipient again', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'do this' }, 0);
  const d = typedDeps({ store, live: true });
  assert.equal(await sweepDueSettles(d, SETTLE_MS), 1);
  store.append('CARD1', { from: 'sess_b', body: 'status', type: 'info' }, SETTLE_MS + 5);
  assert.equal(await sweepDueSettles(d, 3 * SETTLE_MS), 0);
  assert.equal(d.sent.length, 1);
  d.status = 'working';
  assert.equal(await sweepDueSettles(d, 3 * SETTLE_MS + 1), 1);
  assert.match(d.sent[1].text, /2 messages\./);
});

test('info mail to an archived recipient is marked undeliverable, not held', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'status', type: 'info' }, 0);
  const d = typedDeps({ store });
  d.sessionManager.entryFor = () => ({ archivedAt: 1 });
  await sweepDueSettles(d, SETTLE_MS);
  assert.equal(store.list('CARD1')[0].state, 'undeliverable');
  assert.equal(d.resumed.length, 0);
});

test('held info mail survives a restart and is delivered at the next turn', async () => {
  const file = tmpFile();
  const store = new MailboxStore(file);
  store.append('CARD1', { from: 'sess_a', body: 'status', type: 'info' }, 0);
  const d = typedDeps({ store, live: true });
  assert.equal(await sweepDueSettles(d, SETTLE_MS), 0);

  d.mailStore = new MailboxStore(file);
  assert.equal(await sweepDueSettles(d, 2 * SETTLE_MS), 0);
  d.status = 'working';
  assert.equal(await sweepDueSettles(d, 3 * SETTLE_MS), 1);
  assert.equal(d.sent.length, 1);
  assert.equal(d.mailStore.list('CARD1')[0].state, 'unread');
});

test('info mail to a working recipient goes out on the first sweep that sees it', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'status', type: 'info' }, 0);
  const d = typedDeps({ store, live: true, status: 'working' });
  assert.equal(await sweepDueSettles(d, 2000), 1);
  assert.equal(d.calls[0].requireWorking, true);
});

test('info mail sent while idle reaches a recipient that works only briefly before its settle deadline', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'status', type: 'info' }, 0);
  const d = typedDeps({ store, live: true });
  assert.equal(await sweepDueSettles(d, 0), 0);
  d.status = 'working';
  assert.equal(await sweepDueSettles(d, 2000), 1);
  d.status = 'idle';
  assert.equal(await sweepDueSettles(d, SETTLE_MS), 0);
  assert.equal(d.sent.length, 1);
});

function twoRecipientDeps(store, entries) {
  const live = { CARD1: { tmux: 'cc_one', socket: '/s' }, CARD2: { tmux: 'cc_two', socket: '/s' } };
  const d = deps({ mailStore: store, live, entries });
  d.statusFor = () => 'working';
  return d;
}

test('action recipients are notified before info-only ones in the same sweep', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD2', { from: 'sess_a', body: 'status', type: 'info' }, 0);
  store.append('CARD1', { from: 'sess_b', body: 'do this' }, 0);
  const d = twoRecipientDeps(store, { CARD1: {}, CARD2: {} });
  assert.equal(await sweepDueSettles(d, SETTLE_MS), 2);
  assert.deepEqual(d.sent.map((s) => s.name), ['cc_one', 'cc_two']);
});

test('info mail to a relaunched recipient waiting on MCP never holds up action mail to another', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD2', { from: 'sess_a', body: 'status', type: 'info' }, 0);
  store.append('CARD1', { from: 'sess_b', body: 'do this' }, 0);
  const d = twoRecipientDeps(store, { CARD1: {}, CARD2: { relaunchedAt: Date.now() } });
  d.mcpSeenAt = (id) => (id === 'CARD2' ? 0 : Date.now());
  const started = Date.now();
  assert.equal(await sweepDueSettles(d, SETTLE_MS), 1);
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(d.sent.map((s) => s.name), ['cc_one']);
  assert.equal(store.list('CARD2')[0].state, 'unread');
  assert.equal(store.boxes.get('CARD2').lastNotifiedAt, null);
});

test('a pane that refuses info mail leaves it unread and keeps waiting for the turn', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'status', type: 'info' }, 0);
  const d = typedDeps({ store, live: true, status: 'working' });
  d.paneDeferral.deliverOrDefer = async ({ onDefer }) => { onDefer?.('pane idle'); return 'deferred'; };
  assert.equal(await sweepDueSettles(d, SETTLE_MS), 0);
  assert.equal(store.list('CARD1')[0].state, 'unread');
  assert.equal(store.boxes.get('CARD1').lastNotifiedAt, null);
  d.status = 'idle';
  assert.equal(await sweepDueSettles(d, 3 * SETTLE_MS), 0);
  assert.equal(store.list('CARD1')[0].state, 'unread');
});

test('a recipient whose action mail is read during an earlier delivery is not prompted for its new info mail', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'do this' }, 0);
  store.append('CARD2', { from: 'sess_b', body: 'do that' }, 0);
  const d = twoRecipientDeps(store, { CARD1: {}, CARD2: {} });
  d.statusFor = (id) => (id === 'CARD1' ? 'working' : 'idle');
  const calls = [];
  d.paneDeferral.deliverOrDefer = async (args) => {
    calls.push(args);
    if (args.tmux === 'cc_one') {
      await new Promise((r) => setTimeout(r, 5));
      store.drain('CARD2', SETTLE_MS + 1);
      store.append('CARD2', { from: 'sess_b', body: 'status', type: 'info' }, SETTLE_MS + 2);
    }
    d.sent.push({ name: args.tmux });
    return 'sent';
  };
  assert.equal(await sweepDueSettles(d, SETTLE_MS), 1);
  assert.deepEqual(d.sent.map((s) => s.name), ['cc_one']);
  assert.deepEqual(calls.map((c) => c.tmux), ['cc_one']);
  assert.equal(store.list('CARD2').find((m) => m.type === 'info').state, 'unread');

  d.statusFor = () => 'working';
  assert.equal(await sweepDueSettles(d, SETTLE_MS + 3), 1);
  assert.equal(calls.at(-1).tmux, 'cc_two');
  assert.equal(calls.at(-1).requireWorking, true);
});

test('a slow info delivery does not hold up the next tick\'s action mail or get repeated', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD2', { from: 'sess_a', body: 'status', type: 'info' }, 0);
  const d = twoRecipientDeps(store, { CARD1: {}, CARD2: {} });
  let release;
  const held = new Promise((r) => { release = r; });
  const calls = [];
  d.paneDeferral.deliverOrDefer = async (args) => {
    calls.push(args.tmux);
    if (args.tmux === 'cc_two') await held;
    return 'sent';
  };
  const sweep = createMailSettleSweeper(d);
  assert.deepEqual(await sweep(2000), { skipped: false, notified: 0 });

  store.append('CARD1', { from: 'sess_b', body: 'do this' }, 2000);
  assert.deepEqual(await sweep(2000 + SETTLE_MS), { skipped: false, notified: 1 });
  assert.deepEqual(calls, ['cc_two', 'cc_one']);
  assert.equal(store.boxes.get('CARD2').lastNotifiedAt, null);

  release();
  await sweep.settled();
  assert.equal(store.boxes.get('CARD2').lastNotifiedAt, 2000);
  await sweep(4000 + SETTLE_MS);
  assert.deepEqual(calls, ['cc_two', 'cc_one']);
});

test('an info-only recipient that gains action mail mid-sweep is announced once, when the action is due', async () => {
  const store = new MailboxStore(tmpFile());
  store.append('CARD1', { from: 'sess_a', body: 'do this' }, 0);
  store.append('CARD2', { from: 'sess_b', body: 'status', type: 'info' }, 0);
  const live = { CARD1: { tmux: 'cc_one', socket: '/s' }, CARD2: { tmux: 'cc_two', socket: '/s' }, CARD3: { tmux: 'cc_three', socket: '/s' } };
  const d = deps({ mailStore: store, live, entries: { CARD1: {}, CARD2: {}, CARD3: {} } });
  d.statusFor = () => 'working';
  const calls = [];
  d.paneDeferral.deliverOrDefer = async (args) => {
    calls.push({ tmux: args.tmux, unread: store.unreadMessages('CARD2').length });
    if (args.tmux === 'cc_one') {
      await new Promise((r) => setTimeout(r, 5));
      store.append('CARD2', { from: 'sess_c', body: 'do that' }, SETTLE_MS + 1);
      store.append('CARD3', { from: 'sess_c', body: 'and this' }, SETTLE_MS + 1);
    }
    return 'sent';
  };
  const sweep = createMailSettleSweeper(d);
  assert.deepEqual(await sweep(SETTLE_MS), { skipped: false, notified: 1 });
  assert.deepEqual(calls.map((c) => c.tmux), ['cc_one']);
  assert.equal(store.boxes.get('CARD2').deliveryStartedAt, null);
  assert.equal(store.boxes.get('CARD2').settleDeadline, 2 * SETTLE_MS + 1);

  assert.deepEqual(await sweep(SETTLE_MS + 2000), { skipped: false, notified: 0 });
  assert.deepEqual(calls.map((c) => c.tmux), ['cc_one']);

  assert.deepEqual(await sweep(2 * SETTLE_MS + 1), { skipped: false, notified: 2 });
  assert.deepEqual(calls.map((c) => c.tmux).sort(), ['cc_one', 'cc_three', 'cc_two']);
  assert.equal(calls.find((c) => c.tmux === 'cc_two').unread, 2);
  assert.equal(store.boxes.get('CARD2').lastNotifiedAt, 2 * SETTLE_MS + 1);
  await sweep.settled();
  assert.deepEqual(await sweep(4 * SETTLE_MS), { skipped: false, notified: 0 });
  assert.equal(calls.length, 3);
});
