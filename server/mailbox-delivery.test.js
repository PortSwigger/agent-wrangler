import { test } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import fs from 'node:fs';
import { deliverMailNotification, deliverNotice } from './mailbox-delivery.js';
import { createPaneDeferral } from './pane-deferral.js';
import { composeMailNotification } from './mail-notification.js';

function deps({ live = {}, entries = {}, mcpConnectsAfterPolls = 0, mcpSeenStale = false } = {}) {
  const sent = [];
  const resumed = [];
  const mcpPolls = [];
  return {
    sent, resumed, mcpPolls,
    sessionManager: {
      entryFor: (id) => entries[id] || null,
      resume: async (...args) => { resumed.push(args); return { tmux: 'cc_woken' }; },
    },
    tmuxFor: (id) => live[id]?.tmux ?? null,
    socketFor: (id) => live[id]?.socket ?? '',
    paneDeferral: {
      deliverOrDefer: async ({ text, tmux, socket, beforeSend }) => {
        await beforeSend?.();
        sent.push({ name: tmux, text, socket });
        return 'sent';
      },
    },
    mcpSeenAt: () => {
      mcpPolls.push(sent.length);
      if (mcpSeenStale) return 1;
      return mcpPolls.length > mcpConnectsAfterPolls ? Date.now() : 0;
    },
    mcpReadyTimeoutMs: 10000,
    mcpReadyPollMs: 1,
  };
}

test('live recipient: delivers into the pane without resuming it', async () => {
  const d = deps({ live: { CARD1: { tmux: 'cc_one', socket: '/s/a' } }, entries: { CARD1: {} } });
  const mode = await deliverMailNotification('CARD1', 'you have mail', d);
  assert.deepEqual(mode, { mode: 'live' });
  assert.deepEqual(d.sent, [{ name: 'cc_one', text: 'you have mail', socket: '/s/a' }]);
  assert.equal(d.resumed.length, 0);
});

// A Claude recipient with a published socket, recording socket sends.
function socketDeps({ agent, socket = { socketPath: '/s/x.sock', keyPath: '/s/x.key' }, sendFails = false } = {}) {
  const d = deps({ live: { CARD1: { tmux: 'cc_one', socket: '/s/a' } }, entries: { CARD1: { agent, liveSessionId: 'LIVE1' } } });
  d.socketSent = [];
  d.socketLookups = [];
  d.findSocket = (id) => { d.socketLookups.push(id); return socket; };
  d.sendSocket = async (target, text) => {
    if (sendFails) throw new Error('socket send failed: ECONNREFUSED');
    d.socketSent.push({ target, text });
  };
  return d;
}

function assertSocketMarker(actual, original) {
  assert.equal(actual.slice(0, original.length), original);
  assert.match(actual.slice(original.length), /^\n\[Notification: [0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\]$/);
}

test('Claude socket notifications get fresh UUID markers on every send', async () => {
  const d = socketDeps({ agent: 'claude' });
  const text = composeMailNotification([{ from: 'same_sender', body: 'private body' }]);
  for (let i = 0; i < 3; i += 1) {
    assert.deepEqual(await deliverMailNotification('CARD1', text, d), { mode: 'live' });
  }
  assert.equal(d.socketSent.length, 3);
  for (const sent of d.socketSent) assertSocketMarker(sent.text, text);
  assert.equal(new Set(d.socketSent.map((sent) => sent.text)).size, 3);
  assert.deepEqual(d.sent, []);
});

for (const [route, options] of [
  ['Codex', { agent: 'codex' }],
  ['Claude terminal fallback without a socket', { agent: 'claude', socket: null }],
  ['Claude terminal fallback after a failed socket send', { agent: 'claude', sendFails: true }],
]) {
  test(`${route} retains the original notification text`, async () => {
    const d = socketDeps(options);
    const text = composeMailNotification([{ from: 'same_sender', body: 'private body' }]);
    for (let i = 0; i < 2; i += 1) {
      assert.deepEqual(await deliverMailNotification('CARD1', text, d), { mode: 'live' });
    }
    assert.deepEqual(d.sent.map((sent) => sent.text), [text, text]);
  });
}

test('live Claude recipient is delivered over its socket and never pasted', async () => {
  const d = socketDeps({ agent: 'claude' });
  const mode = await deliverMailNotification('CARD1', 'you have mail', d);
  assert.deepEqual(mode, { mode: 'live' });
  assert.deepEqual(d.socketSent[0].target, { socketPath: '/s/x.sock', keyPath: '/s/x.key' });
  assertSocketMarker(d.socketSent[0].text, 'you have mail');
  assert.deepEqual(d.socketLookups, ['LIVE1']);
  assert.deepEqual(d.sent, []);
});

test('an entry with no agent recorded is treated as Claude', async () => {
  const d = socketDeps({});
  await deliverMailNotification('CARD1', 'you have mail', d);
  assert.equal(d.socketSent.length, 1);
  assert.deepEqual(d.sent, []);
});

test('live Codex recipient is pasted, never sent over a socket', async () => {
  const d = socketDeps({ agent: 'codex' });
  const mode = await deliverMailNotification('CARD1', 'you have mail', d);
  assert.deepEqual(mode, { mode: 'live' });
  assert.deepEqual(d.socketSent, []);
  assert.deepEqual(d.socketLookups, []);
  assert.equal(d.sent.length, 1);
});

test('Claude recipient with no published socket falls back to the paste', async () => {
  const d = socketDeps({ agent: 'claude', socket: null });
  const mode = await deliverMailNotification('CARD1', 'you have mail', d);
  assert.deepEqual(mode, { mode: 'live' });
  assert.deepEqual(d.socketSent, []);
  assert.deepEqual(d.sent, [{ name: 'cc_one', text: 'you have mail', socket: '/s/a' }]);
});

test('a failed socket send falls back to the paste', async () => {
  const d = socketDeps({ agent: 'claude', sendFails: true });
  const mode = await deliverMailNotification('CARD1', 'you have mail', d);
  assert.deepEqual(mode, { mode: 'live' });
  assert.deepEqual(d.sent, [{ name: 'cc_one', text: 'you have mail', socket: '/s/a' }]);
});

test('the paste fallback still defers behind a draft when the socket send fails', async () => {
  const d = socketDeps({ agent: 'claude', sendFails: true });
  d.paneDeferral = { deliverOrDefer: async ({ onDefer }) => { onDefer('composer not confirmed empty'); return 'deferred'; } };
  const mode = await deliverMailNotification('CARD1', 'you have mail', d);
  assert.deepEqual(mode, { mode: 'deferred', reason: 'composer not confirmed empty' });
});

test('the MCP-ready wait runs before a socket send', async () => {
  const d = socketDeps({ agent: 'claude' });
  d.sessionManager.entryFor = () => ({ agent: 'claude', liveSessionId: 'LIVE1', relaunchedAt: Date.now() });
  d.mcpConnectsAfterPolls = 2;
  let polls = 0;
  d.mcpSeenAt = () => { polls += 1; return polls > 2 ? Date.now() + 1000 : 0; };
  d.sendSocket = async () => { d.socketSent.push({ pollsBefore: polls }); };
  await deliverMailNotification('CARD1', 'you have mail', d);
  assert.ok(d.socketSent[0].pollsBefore > 2);
});

test('action mail read during the MCP-ready wait is not sent over the socket', async () => {
  const d = socketDeps({ agent: 'claude' });
  d.sessionManager.entryFor = () => ({ agent: 'claude', liveSessionId: 'LIVE1', relaunchedAt: Date.now() });
  let unread = true;
  let polls = 0;
  d.mcpSeenAt = () => { polls += 1; if (polls > 1) { unread = false; return Date.now() + 1000; } return 0; };
  d.actionPending = () => unread;
  assert.deepEqual(await deliverMailNotification('CARD1', 'you have mail', d), { mode: 'deferred', reason: 'action mail already read' });
  assert.deepEqual(d.socketSent, []);
  assert.deepEqual(d.sent, []);
});

test('action mail still unread after the MCP-ready wait is sent over the socket', async () => {
  const d = socketDeps({ agent: 'claude' });
  d.actionPending = () => true;
  assert.deepEqual(await deliverMailNotification('CARD1', 'you have mail', d), { mode: 'live' });
  assert.equal(d.socketSent.length, 1);
});

const WORKING_SOCKET = { socketPath: '/s/x.sock', keyPath: '/s/x.key', status: 'working' };

test('info mail reaches a working Claude recipient over its socket', async () => {
  const d = socketDeps({ agent: 'claude', socket: WORKING_SOCKET });
  d.infoOnly = true;
  d.statusFor = () => 'working';
  assert.deepEqual(await deliverMailNotification('CARD1', 'fyi', d), { mode: 'live' });
  assert.equal(d.socketSent.length, 1);
});

test('info mail waits when a Claude recipient is idle', async () => {
  const d = socketDeps({ agent: 'claude' });
  d.infoOnly = true;
  d.statusFor = () => 'idle';
  assert.deepEqual(await deliverMailNotification('CARD1', 'fyi', d), { mode: 'deferred', reason: 'info mail waits for a turn' });
  assert.deepEqual(d.socketSent, []);
  assert.deepEqual(d.sent, []);
});

test('info mail waits when the recipient goes idle before the socket send', async () => {
  const d = socketDeps({ agent: 'claude', socket: WORKING_SOCKET });
  d.infoOnly = true;
  const statuses = ['working', 'idle'];
  d.statusFor = () => statuses.shift() ?? 'idle';
  assert.deepEqual(await deliverMailNotification('CARD1', 'fyi', d), { mode: 'deferred', reason: 'info mail waits for a turn' });
  assert.deepEqual(d.socketSent, []);
  assert.deepEqual(d.sent, []);
});

test('info mail waits when the board says working but the live Claude process is idle', async () => {
  const d = socketDeps({ agent: 'claude', socket: { socketPath: '/s/x.sock', keyPath: '/s/x.key', status: 'idle' } });
  d.infoOnly = true;
  d.statusFor = () => 'working';
  assert.deepEqual(await deliverMailNotification('CARD1', 'fyi', d), { mode: 'deferred', reason: 'info mail waits for a turn' });
  assert.deepEqual(d.socketSent, []);
  assert.deepEqual(d.sent, []);
  assert.deepEqual(d.socketLookups, ['LIVE1', 'LIVE1']);
});

test('info mail waits when the live Claude process goes idle before the socket send', async () => {
  const d = socketDeps({ agent: 'claude' });
  const statuses = ['working', 'idle'];
  d.findSocket = () => ({ ...WORKING_SOCKET, status: statuses.shift() ?? 'idle' });
  d.infoOnly = true;
  d.statusFor = () => 'working';
  assert.deepEqual(await deliverMailNotification('CARD1', 'fyi', d), { mode: 'deferred', reason: 'info mail waits for a turn' });
  assert.deepEqual(d.socketSent, []);
});

test('info mail to a relaunched recipient whose MCP is not ready is deferred without waiting', async () => {
  const d = socketDeps({ agent: 'claude', socket: WORKING_SOCKET });
  d.sessionManager.entryFor = () => ({ agent: 'claude', liveSessionId: 'LIVE1', relaunchedAt: Date.now() });
  d.mcpSeenAt = () => 0;
  d.infoOnly = true;
  d.statusFor = () => 'working';
  const started = Date.now();
  assert.deepEqual(await deliverMailNotification('CARD1', 'fyi', d), { mode: 'deferred', reason: 'info mail waits for MCP' });
  assert.ok(Date.now() - started < 1000);
  assert.deepEqual(d.socketSent, []);
  assert.deepEqual(d.sent, []);
});

test('info mail never wakes a dormant recipient', async () => {
  const d = deps({ entries: { CARD1: {} } });
  d.infoOnly = true;
  d.wakesDormant = () => true;
  d.statusFor = () => 'idle';
  assert.deepEqual(await deliverMailNotification('CARD1', 'fyi', d), { mode: 'deferred', reason: 'info mail waits for a turn' });
  assert.equal(d.resumed.length, 0);
});

test('a snoozed or archived recipient never reaches the socket', async () => {
  const d = socketDeps({ agent: 'claude' });
  d.sessionManager.entryFor = () => ({ agent: 'claude', archivedAt: 1 });
  assert.deepEqual(await deliverMailNotification('CARD1', 'x', d), { mode: 'skip' });
  assert.deepEqual(d.socketSent, []);
});

test('dormant recipient keeps its mail unread without being resumed', async () => {
  const d = deps({ entries: { CARD1: { cwd: '/tmp/session' } } });
  const mode = await deliverMailNotification('CARD1', 'you have mail', d);
  assert.deepEqual(mode, { mode: 'deferred', reason: 'no tmux target' });
  assert.equal(d.resumed.length, 0);
  assert.deepEqual(d.sent, []);
});

test('dormant recipient is resumed bare, with the notification left for the gated live path', async () => {
  const d = deps({ entries: { CARD1: { cwd: os.tmpdir() } } });
  d.wakesDormant = () => true;
  const mode = await deliverMailNotification('CARD1', 'you have mail', d);
  assert.equal(mode.mode, 'deferred');
  assert.equal(d.resumed.length, 1);
  assert.deepEqual([d.resumed[0][0], d.resumed[0][2]], ['CARD1', { reason: 'mail', automatic: true }]);
  assert.deepEqual(d.sent, []);
});

test('a snoozed dormant recipient is never woken for mail', async () => {
  const d = deps({ entries: { CARD1: { cwd: os.tmpdir(), snooze: { until: Date.now() + 3600_000, createdAt: 1 } } } });
  d.wakesDormant = () => true;
  const mode = await deliverMailNotification('CARD1', 'x', d);
  assert.equal(mode.mode, 'deferred');
  assert.equal(d.resumed.length, 0);
});

test('a dormant recipient archived before the wake is skipped, not resumed', async () => {
  const d = deps({ entries: { CARD1: { cwd: os.tmpdir() } } });
  d.wakesDormant = () => true;
  const entry = d.sessionManager.entryFor('CARD1');
  const real = d.sessionManager.entryFor;
  let calls = 0;
  d.sessionManager.entryFor = (id) => (++calls > 1 ? { ...entry, archivedAt: 1 } : real(id));
  assert.deepEqual(await deliverMailNotification('CARD1', 'x', d), { mode: 'skip' });
  assert.equal(d.resumed.length, 0);
});

test('a recipient that went live during the directory lookup is not resumed again', async () => {
  const live = {};
  const d = deps({ live, entries: { CARD1: { cwd: os.tmpdir() } } });
  d.wakesDormant = () => true;
  const tmuxFor = d.tmuxFor;
  let calls = 0;
  d.tmuxFor = (id) => (++calls > 1 ? 'cc_other' : tmuxFor(id));
  const mode = await deliverMailNotification('CARD1', 'x', d);
  assert.equal(mode.mode, 'deferred');
  assert.equal(d.resumed.length, 0);
});

test('a resume that loses to an archive is skipped, not retried', async () => {
  const d = deps({ entries: { CARD1: { cwd: os.tmpdir() } } });
  d.wakesDormant = () => true;
  d.sessionManager.resume = async () => {
    d.sessionManager.entryFor('CARD1').archivedAt = 1;
    throw new Error('archived during resume');
  };
  assert.deepEqual(await deliverMailNotification('CARD1', 'x', d), { mode: 'skip' });
});

test('a snooze set during the wake window defers the mail without resuming', async () => {
  const d = deps({ entries: { CARD1: { cwd: os.tmpdir() } } });
  d.wakesDormant = () => true;
  const entry = d.sessionManager.entryFor('CARD1');
  let calls = 0;
  d.sessionManager.entryFor = () => (++calls > 1 ? { ...entry, snooze: { until: 1, createdAt: 1 } } : entry);
  const mode = await deliverMailNotification('CARD1', 'x', d);
  assert.equal(mode.mode, 'deferred');
  assert.equal(d.resumed.length, 0);
});

test('a resume discarded because a snooze appeared mid-launch defers instead of erroring', async () => {
  const d = deps({ entries: { CARD1: { cwd: os.tmpdir() } } });
  d.wakesDormant = () => true;
  d.sessionManager.resume = async () => {
    d.sessionManager.entryFor('CARD1').snooze = { until: 1, createdAt: 1 };
    throw new Error('discarded');
  };
  assert.equal((await deliverMailNotification('CARD1', 'x', d)).mode, 'deferred');
});

test('a failed resume propagates so the sweep reopens the settle window', async () => {
  const d = deps({ entries: { CARD1: { cwd: os.tmpdir() } } });
  d.wakesDormant = () => true;
  d.sessionManager.resume = async () => { throw new Error('boom'); };
  await assert.rejects(deliverMailNotification('CARD1', 'x', d), /boom/);
});

test('live recipient archived during its settle window is skipped', async () => {
  const d = deps({
    live: { CARD1: { tmux: 'cc_one', socket: '/s/a' } },
    entries: { CARD1: { archivedAt: Date.now() } },
  });
  const mode = await deliverMailNotification('CARD1', 'you have mail', d);
  assert.deepEqual(mode, { mode: 'skip' });
  assert.equal(d.sent.length, 0);
});

test('recently resumed live recipient waits for its new MCP connection', async () => {
  const relaunchedAt = Date.now();
  const d = deps({
    live: { CARD1: { tmux: 'cc_one', socket: '/s/a' } },
    entries: { CARD1: { relaunchedAt } },
    mcpConnectsAfterPolls: 3,
  });
  const mode = await deliverMailNotification('CARD1', 'you have mail', d);
  assert.deepEqual(mode, { mode: 'live' });
  assert.deepEqual(d.mcpPolls.slice(0, 4), [0, 0, 0, 0]);
  assert.equal(d.sent.length, 1);
});

test('old relaunch timestamp does not wait on process-local MCP state after restart', async () => {
  const d = deps({
    live: { CARD1: { tmux: 'cc_one', socket: '/s/a' } },
    entries: { CARD1: { relaunchedAt: Date.now() - 60_000 } },
    mcpSeenStale: true,
  });
  const mode = await deliverMailNotification('CARD1', 'you have mail', d);
  assert.deepEqual(mode, { mode: 'live' });
  assert.equal(d.mcpPolls.length, 0);
});

test('gone recipient is skipped', async () => {
  const mode = await deliverMailNotification('CARD1', 'you have mail', deps());
  assert.deepEqual(mode, { mode: 'skip' });
});

test('live recipient mid-prompt leaves mail unread for a durable retry', async () => {
  const pasted = [];
  const d = deps({ live: { CARD1: { tmux: 'cc_one', socket: '' } }, entries: { CARD1: {} } });
  d.paneDeferral = createPaneDeferral({
    tmuxFor: d.tmuxFor,
    socketFor: d.socketFor,
    capture: async () => `${'\x1b'}[39m❯ half a question`,
    sendText: async (name, text, socket) => { pasted.push({ name, text, socket }); },
  });
  const res = await deliverMailNotification('CARD1', '[Agent Wrangler] 📬 New mail', d);
  assert.equal(res.mode, 'deferred');
  assert.deepEqual(pasted, []);
  assert.deepEqual(d.paneDeferral.pending('CARD1'), []);
});

test('a live recipient whose pane is not ready reports why delivery was deferred', async () => {
  const d = deps({ live: { CARD1: { tmux: 'cc_one', socket: '' } }, entries: { CARD1: {} } });
  d.paneDeferral = createPaneDeferral({
    tmuxFor: d.tmuxFor, socketFor: d.socketFor,
    statusFor: () => 'working',
    capture: async () => '',
    sendText: async () => { throw new Error('must not paste'); },
  });
  const mode = await deliverMailNotification('CARD1', 'you have mail', d);
  assert.deepEqual(mode, { mode: 'deferred', reason: 'board status working' });
});

const E = '\x1b';
const codexEmpty = `${E}[1m›${E}[0m ${E}[2mAsk Codex to do anything${E}[0m`;
const codexWorking = `${E}[1m•${E}[0m Working ${E}[2m(15m 16s • esc to interrupt)${E}[0m · 1 background terminal running`;

function paneDeps({ agent = 'codex', status = 'working', pane = `${codexWorking}\n${codexEmpty}` } = {}) {
  const d = deps({ live: { CARD1: { tmux: 'cx_one', socket: '/s' } }, entries: { CARD1: { agent } } });
  d.paneDeferral = createPaneDeferral({
    tmuxFor: d.tmuxFor, socketFor: d.socketFor,
    agentFor: () => agent,
    statusFor: () => status,
    capture: async () => typeof pane === 'function' ? pane() : pane,
    sendText: async (name, text, socket) => { d.sent.push({ name, text, socket }); },
  });
  return d;
}

test('Codex mail reaches an active turn with an empty composer', async () => {
  const d = paneDeps();
  assert.deepEqual(await deliverMailNotification('CARD1', 'you have mail', d), { mode: 'live' });
  assert.deepEqual(d.sent, [{ name: 'cx_one', text: 'you have mail', socket: '/s' }]);
  assert.deepEqual(d.resumed, []);
  assert.deepEqual(d.paneDeferral.pending('CARD1'), []);
});

test('Codex mail can arrive during a pane redraw while the board still reports working', async () => {
  const d = paneDeps({ pane: codexEmpty });
  assert.deepEqual(await deliverMailNotification('CARD1', 'you have mail', d), { mode: 'live' });
  assert.equal(d.sent.length, 1);
});

for (const [label, pane] of [
  ['typed draft', `${codexWorking}\n${E}[1m›${E}[0m half a question`],
  ['typed placeholder', `${codexWorking}\n${E}[1m›${E}[0m Ask Codex to do anything`],
  ['echoed prompt', `${codexWorking}\n${E}[1;2m› Ask Codex to do anything${E}[0m`],
  ['unreadable capture', ''],
]) {
  test(`Codex mail during a turn defers for ${label}`, async () => {
    const d = paneDeps({ pane });
    const result = await deliverMailNotification('CARD1', 'you have mail', d);
    assert.equal(result.mode, 'deferred');
    assert.deepEqual(d.sent, []);
    assert.deepEqual(d.paneDeferral.pending('CARD1'), [], 'mail retries from its durable mailbox');
  });
}

for (const status of ['needs-you', 'unknown']) {
  test(`Codex mail still defers for board status ${status}`, async () => {
    const d = paneDeps({ status });
    const result = await deliverMailNotification('CARD1', 'you have mail', d);
    assert.equal(result.mode, 'deferred');
    assert.ok(result.reason.startsWith(`board status ${status}: `));
    assert.deepEqual(d.sent, []);
  });
}

test('Codex mail still defers for a pane dialog despite a working board status', async () => {
  const dialog = ['› 1. Update now', '  2. Skip', '  3. Skip until next version', '  Press Enter to continue'];
  const d = paneDeps({ pane: [...dialog, codexEmpty].join('\n') });
  const result = await deliverMailNotification('CARD1', 'you have mail', d);
  assert.equal(result.mode, 'deferred');
  assert.match(result.reason, /^pane classified needs-you: /);
  assert.deepEqual(d.sent, []);
});

test('Claude socket mail reaches a working session without touching its draft', async () => {
  const d = paneDeps({ agent: 'claude', pane: `${E}[39m❯ a human draft` });
  const socket = { socketPath: '/s/claude.sock', keyPath: '/s/claude.key' };
  const sent = [];
  d.findSocket = () => socket;
  d.sendSocket = async (target, text) => { sent.push({ target, text }); };
  assert.deepEqual(await deliverMailNotification('CARD1', 'you have mail', d), { mode: 'live' });
  assert.equal(sent.length, 1);
  assert.deepEqual(sent[0].target, socket);
  assertSocketMarker(sent[0].text, 'you have mail');
  assert.deepEqual(d.sent, []);
});

for (const socketUnavailable of [true, false]) {
  test(`Claude mail paste fallback waits until idle when its socket ${socketUnavailable ? 'is absent' : 'fails'}`, async () => {
    const d = paneDeps({ agent: 'claude', pane: `${E}[39m❯ ` });
    d.findSocket = () => socketUnavailable ? null : { socketPath: '/s/claude.sock', keyPath: '/s/claude.key' };
    d.sendSocket = async () => { throw new Error('socket unavailable'); };
    assert.deepEqual(await deliverMailNotification('CARD1', 'you have mail', d), {
      mode: 'deferred', reason: 'board status working',
    });
    assert.deepEqual(d.sent, []);
  });
}

test('Codex mail rechecks for a new draft after waiting for MCP readiness', async () => {
  let pane = `${codexWorking}\n${codexEmpty}`;
  const d = paneDeps({ pane: () => pane });
  const relaunchedAt = Date.now();
  d.sessionManager.entryFor = () => ({ agent: 'codex', relaunchedAt });
  d.mcpSeenAt = () => {
    pane = `${codexWorking}\n${E}[1m›${E}[0m a new draft`;
    return relaunchedAt + 1;
  };
  const result = await deliverMailNotification('CARD1', 'you have mail', d);
  assert.equal(result.mode, 'deferred');
  assert.match(result.reason, /^composer not confirmed empty: .* \(after beforeSend\)$/);
  assert.match(result.reason, /"check":"visible-content"/);
  assert.doesNotMatch(result.reason, /a new draft/);
  assert.deepEqual(d.sent, []);
});

test('Codex action mail read during the MCP-ready wait is not pasted', async () => {
  const d = paneDeps();
  const relaunchedAt = Date.now();
  d.sessionManager.entryFor = () => ({ agent: 'codex', relaunchedAt });
  let unread = true;
  d.mcpSeenAt = () => { unread = false; return relaunchedAt + 1; };
  d.actionPending = () => unread;
  assert.deepEqual(await deliverMailNotification('CARD1', 'you have mail', d), { mode: 'deferred', reason: 'action mail already read' });
  assert.deepEqual(d.sent, []);
});

test('Codex action mail read while the pane is rechecked is not pasted', async () => {
  let unread = true;
  let captures = 0;
  const d = paneDeps({ pane: () => { captures += 1; if (captures > 1) unread = false; return `${codexWorking}\n${codexEmpty}`; } });
  d.actionPending = () => unread;
  assert.deepEqual(await deliverMailNotification('CARD1', 'you have mail', d), { mode: 'deferred', reason: 'action mail already read' });
  assert.deepEqual(d.sent, []);
});

test('Claude terminal mail defers a blank-first-line draft, then automatically delivers after it clears', async () => {
  const d = socketDeps({ agent: 'claude', socket: null });
  const frame = `\x1b[38;5;244m${'─'.repeat(100)}`;
  let pane = [frame, '\x1b[39m❯ ', '  Review this draft before sending.', frame].join('\n');
  d.paneDeferral = createPaneDeferral({
    tmuxFor: d.tmuxFor, socketFor: d.socketFor,
    capture: async () => pane,
    sendText: async (name, text, socket) => { d.sent.push({ name, text, socket }); },
  });
  const notification = composeMailNotification([{}]);
  assert.deepEqual(await deliverMailNotification('CARD1', notification, d), {
    mode: 'deferred', reason: 'composer not confirmed empty',
  });
  assert.deepEqual(d.sent, []);
  assert.equal(d.paneDeferral.pendingCount(), 0);
  pane = [frame, '\x1b[39m❯ ', frame].join('\n');
  assert.deepEqual(await deliverMailNotification('CARD1', notification, d), { mode: 'live' });
  assert.deepEqual(d.sent, [{ name: 'cc_one', text: notification, socket: '/s/a' }]);
});

for (const entry of [null, { archivedAt: 1 }, { snooze: { until: 999 } }]) {
  test('deliverNotice skips absent, archived and snoozed subscribers ' + JSON.stringify(entry), async () => {
    const d = deps({ entries: { CARD1: entry }, live: { CARD1: { tmux: 'cc_one' } } });
    assert.equal((await deliverNotice('CARD1', '[Agent Wrangler] notice', d)).mode, 'skip');
    assert.equal(d.resumed.length + d.sent.length, 0);
  });
}

test('deliverNotice uses the live Claude socket and Codex pane transport', async () => {
  for (const agent of ['claude', 'codex']) {
    const d = socketDeps({ agent });
    assert.equal((await deliverNotice('CARD1', '[Agent Wrangler] notice', d)).mode, 'live');
    assert.equal(d.socketSent.length, agent === 'claude' ? 1 : 0);
    assert.equal(d.sent.length, agent === 'codex' ? 1 : 0);
  }
});

for (const [agent, joining] of [['claude', false], ['claude', true], ['codex', false]]) {
  test(`deliverNotice wakes dormant ${agent} (joining=${joining}) when waking is enabled`, async () => {
    const d = deps({ entries: { CARD1: { agent, cwd: os.tmpdir() } } });
    d.wakesDormant = () => true;
    d.sessionManager.isResuming = () => joining;
    assert.equal((await deliverNotice('CARD1', '[Agent Wrangler] notice', d)).mode, 'dormant');
    assert.equal(d.resumed[0][2].intent, '[Agent Wrangler] notice');
    assert.equal(d.resumed[0][2].reason, 'status-notice');
    assert.equal(d.sent.length, agent === 'claude' && !joining ? 0 : 1);
  });
}

test('deliverNotice retains a gated paste until the composer clears', async () => {
  let clear = false;
  const d = socketDeps({ agent: 'codex' });
  const delivered = [];
  const pane = '\x1b[1m›\x1b[0m ';
  d.paneDeferral = createPaneDeferral({
    tmuxFor: () => 'cx_one', agentFor: () => 'codex', statusFor: () => 'idle',
    capture: async () => clear ? pane + '\x1b[2mAsk Codex to do anything\x1b[0m' : pane + 'my draft',
    classify: () => ({ status: 'idle' }), sendText: async (_tmux, text) => delivered.push(text),
  });
  const result = await deliverNotice('CARD1', '[Agent Wrangler] notice', d);
  assert.equal(result.mode, 'deferred');
  assert.deepEqual(d.paneDeferral.pending('CARD1'), ['[Agent Wrangler] notice']);
  assert.deepEqual(delivered, []);
  clear = true;
  await d.paneDeferral.drain();
  assert.deepEqual(delivered, ['[Agent Wrangler] notice']);
});

test('a deferred Claude fallback notice waits until idle on every drain', async () => {
  let status = 'working';
  const d = socketDeps({ agent: 'claude', socket: null });
  d.paneDeferral = createPaneDeferral({
    tmuxFor: d.tmuxFor, socketFor: d.socketFor, agentFor: () => 'claude', statusFor: () => status,
    capture: async () => status === 'working' ? '\x1b[39m❯ \n✻ Thinking (5s · esc to interrupt)' : '\x1b[39m❯ ',
    sendText: async (_name, text) => d.sent.push(text),
  });
  assert.equal((await deliverNotice('CARD1', 'notice', d)).mode, 'deferred');
  assert.deepEqual(await d.paneDeferral.drain(), []);
  assert.deepEqual(d.sent, []);
  status = 'idle';
  assert.deepEqual(await d.paneDeferral.drain(), ['CARD1']);
  assert.deepEqual(d.sent, ['notice']);
});

test('deliverNotice propagates a dormant resume failure', async () => {
  const d = deps({ entries: { CARD1: { cwd: os.tmpdir() } } });
  d.wakesDormant = () => true;
  d.sessionManager.isResuming = () => false;
  d.sessionManager.resume = async () => { throw new Error('resume failed'); };
  await assert.rejects(deliverNotice('CARD1', 'notice', d), /resume failed/);
});

test('deliverNotice retries a retryable wake refusal, then wakes the subscriber', async () => {
  const d = deps({ entries: { CARD1: { agent: 'claude', cwd: os.tmpdir() } } });
  d.wakesDormant = () => true;
  d.sessionManager.isResuming = () => false;
  const resume = d.sessionManager.resume;
  let refusals = 2;
  d.sessionManager.resume = async (...a) => {
    if (refusals-- > 0) throw Object.assign(new Error('busy'), { retryable: true });
    return resume(...a);
  };
  d.retry = { delays: [1, 2, 4], sleep: async () => {} };
  assert.equal((await deliverNotice('CARD1', 'notice', d)).mode, 'dormant');
  assert.equal(d.resumed.length, 1);
});

test('deliverNotice gives up after the last retryable refusal', async () => {
  const d = deps({ entries: { CARD1: { agent: 'claude', cwd: os.tmpdir() } } });
  d.wakesDormant = () => true;
  d.sessionManager.isResuming = () => false;
  let attempts = 0;
  d.sessionManager.resume = async () => { attempts += 1; throw Object.assign(new Error('busy'), { retryable: true }); };
  d.retry = { delays: [1, 2], sleep: async () => {} };
  await assert.rejects(deliverNotice('CARD1', 'notice', d), /busy/);
  assert.equal(attempts, 3);
});

test('a subscriber archived during socket readiness receives no notice', async () => {
  const d = socketDeps({ agent: 'claude' });
  const entry = d.sessionManager.entryFor('CARD1');
  entry.relaunchedAt = Date.now();
  d.mcpSeenAt = () => { entry.archivedAt = 1; return Date.now() + 1; };
  assert.equal((await deliverNotice('CARD1', 'notice', d)).mode, 'skip');
  assert.deepEqual(d.socketSent, []);
});


test('a queued status notice is discarded if its subscriber snoozes before the pane clears', async () => {
  const entry = { agent: 'codex' };
  const d = deps({ live: { CARD1: { tmux: 'cc_one' } }, entries: { CARD1: entry } });
  let pane = '\x1b[1m›\x1b[0m draft';
  d.paneDeferral = createPaneDeferral({
    tmuxFor: d.tmuxFor, socketFor: d.socketFor, agentFor: () => 'codex',
    capture: async () => pane,
    sendText: async (_tmux, text) => d.sent.push(text),
  });
  assert.equal((await deliverNotice('CARD1', 'notice', d)).mode, 'deferred');
  entry.snooze = { until: Date.now() + 10000 };
  assert.deepEqual(await d.paneDeferral.drain(), []);
  assert.deepEqual(d.paneDeferral.pending('CARD1'), []);
  delete entry.snooze;
  pane = '\x1b[1m›\x1b[0m \x1b[2mAsk Codex to do anything\x1b[0m';
  await d.paneDeferral.drain();
  assert.deepEqual(d.sent, []);
});

for (const agent of ['claude', 'codex']) {
  test(`the shared wake setting gates dormant ${agent} status notices and mail`, async () => {
    const d = deps({ entries: { CARD1: { agent, cwd: os.tmpdir() } } });
    let enabled = false;
    d.wakesDormant = () => enabled;
    assert.equal((await deliverNotice('CARD1', 'notice', d)).mode, 'skip');
    assert.equal((await deliverMailNotification('CARD1', 'mail', d)).mode, 'deferred');
    assert.deepEqual(d.resumed, []);
    assert.deepEqual(d.sent, []);
    enabled = true;
    assert.equal((await deliverNotice('CARD1', 'notice', d)).mode, 'dormant');
    assert.equal((await deliverMailNotification('CARD1', 'mail', d)).mode, 'deferred');
    assert.equal(d.resumed.length, 2);
    assert.equal(d.resumed[0][2].reason, 'status-notice');
    assert.equal(d.resumed[1][2].reason, 'mail');
  });
}

test('status notices do not wake dormant subscribers when the setting is absent', async () => {
  const d = deps({ entries: { CARD1: { agent: 'claude', cwd: os.tmpdir() } } });
  assert.equal((await deliverNotice('CARD1', 'notice', d)).mode, 'skip');
  assert.deepEqual(d.resumed, []);
  assert.deepEqual(d.sent, []);
});

test('captured modern Codex approval continues to hold mail without pasting into the selector', async () => {
  const pane = fs.readFileSync(new URL('./fixtures/codex-approval/mcp-modern.txt', import.meta.url), 'utf8');
  const d = paneDeps({ pane, status: 'working' });
  const result = await deliverMailNotification('CARD1', 'you have mail', d);
  assert.equal(result.mode, 'deferred');
  assert.match(result.reason, /^pane classified needs-you: /);
  assert.match(result.reason, /"check":"approval-selector"/);
  assert.deepEqual(d.sent, []);
  assert.deepEqual(d.paneDeferral.pending('CARD1'), [], 'mail remains on the durable retry path');
});
