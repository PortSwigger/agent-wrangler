import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createPaneDeferral, MAX_PENDING_PER_CARD } from './pane-deferral.js';
import { sendText } from './tmux-scraper.js';

const E = '\x1b';
// The composer as capturePaneStyled renders it: an SGR-prefixed `❯` line whose
// tail is whatever the human has typed. Empty tail ⇒ paneComposerIsEmpty true.
const composer = (body = '') => `${E}[39m❯ ${body}`;
const codexComposer = () => `${E}[1m›${E}[0m ${E}[2mAsk Codex to do anything${E}[0m`;

function deps({ live = { c1: { tmux: 'cc_one', socket: '' } }, pane = composer(), agent = 'claude', captureThrows = false, sendThrows = false } = {}) {
  const sent = [];
  const captures = [];
  // A function lets a test change what the pane shows between calls.
  const paneOf = typeof pane === 'function' ? pane : () => pane;
  return {
    sent,
    captures,
    tmuxFor: (id) => live[id]?.tmux ?? null,
    socketFor: (id) => live[id]?.socket ?? '',
    agentFor: () => agent,
    capture: async (name, lines, socket) => {
      captures.push({ name, lines, socket });
      if (captureThrows) throw new Error('pane gone');
      return paneOf();
    },
    sendText: async (name, text, socket) => {
      if (sendThrows) throw new Error('tmux gone');
      sent.push({ name, text, socket });
    },
  };
}

test('a confirmed-empty composer takes the paste immediately and queues nothing', async () => {
  const d = deps();
  const pd = createPaneDeferral(d);

  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 merged' }), 'sent');

  assert.deepEqual(d.sent, [{ name: 'cc_one', text: 'PR #1 merged', socket: '' }]);
  assert.deepEqual(pd.pending('c1'), []);
});

test('a pane the board is still preparing defers the paste', async () => {
  const d = deps();
  let held = true;
  const pd = createPaneDeferral({ ...d, paneHeld: (name) => held && name === 'cc_one' });

  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'You have mail' }), 'deferred');
  assert.deepEqual(d.sent, []);
  held = false;
  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'You have mail' }), 'sent');
});

test('an empty Codex composer takes the notification immediately', async () => {
  const d = deps({ pane: codexComposer(), agent: 'codex' });
  const pd = createPaneDeferral(d);

  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'You have mail' }), 'sent');

  assert.deepEqual(d.sent, [{ name: 'cc_one', text: 'You have mail', socket: '' }]);
  assert.deepEqual(pd.pending('c1'), []);
});

test('PR notices reach a working Codex pane with a clear composer', async () => {
  const pane = [`${E}[1m•${E}[0m Working (27m 09s • esc to interrupt)`, codexComposer()].join('\n');
  const d = deps({ pane, agent: 'codex' });
  const pd = createPaneDeferral({ ...d, statusFor: () => 'working' });

  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 merged — link removed' }), 'sent');
  assert.deepEqual(d.sent, [{ name: 'cc_one', text: 'PR #1 merged — link removed', socket: '' }]);
  assert.deepEqual(pd.pending('c1'), []);
});

test('held Codex PR notices drain together during a turn after drafts and dialogs clear', async () => {
  const working = `${E}[1m•${E}[0m Working (27m 09s • esc to interrupt)`;
  let pane = `${working}\n${E}[1m›${E}[0m a human draft`;
  let status = 'working';
  const d = deps({ pane: () => pane, agent: 'codex' });
  const pd = createPaneDeferral({ ...d, statusFor: () => status });
  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 checks failing' }), 'deferred');
  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'PR #2 auto-merge failed' }), 'deferred');
  assert.deepEqual(await pd.drain(), []);
  assert.deepEqual(d.sent, []);

  // A transient dialog blocks even when an old composer is still visible.
  pane = ['1. Update now', '2. Skip', '3. Skip until next version', 'press enter to continue', codexComposer()].join('\n');
  assert.deepEqual(await pd.drain(), []);
  assert.deepEqual(d.sent, []);

  pane = `${working}\n${codexComposer()}`;
  status = 'needs-you';
  assert.deepEqual(await pd.drain(), []);
  status = 'working';
  assert.deepEqual(await pd.drain(), ['c1']);
  assert.deepEqual(d.sent, [{ name: 'cc_one', text: 'PR #1 checks failing\nPR #2 auto-merge failed', socket: '' }]);
  assert.deepEqual(pd.pending('c1'), []);
  assert.deepEqual(await pd.drain(), []);
  assert.equal(d.sent.length, 1);
});

test('PR notices defer for a Codex dialog or uncertain board state before the first paste', async () => {
  const dialog = ['1. Update now', '2. Skip', '3. Skip until next version', 'press enter to continue', codexComposer()].join('\n');
  for (const [pane, status] of [[dialog, 'working'], [codexComposer(), 'needs-you'], [codexComposer(), 'unknown']]) {
    const d = deps({ pane, agent: 'codex' });
    const pd = createPaneDeferral({ ...d, statusFor: () => status });
    assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 conflicts' }), 'deferred');
    assert.deepEqual(d.sent, []);
    assert.deepEqual(pd.pending('c1'), ['PR #1 conflicts']);
  }
});

test('mail waits for a working turn to finish without entering the volatile notification queue', async () => {
  const d = deps();
  let status = 'working';
  const pd = createPaneDeferral({ ...d, classify: () => ({ status }) });
  const notification = { id: 'c1', text: 'New mail', deferWhileWorking: true, queueOnDefer: false };

  assert.equal(await pd.deliverOrDefer(notification), 'deferred');
  assert.deepEqual(d.sent, []);
  assert.deepEqual(pd.pending('c1'), []);

  status = 'idle';
  assert.equal(await pd.deliverOrDefer(notification), 'sent');
  assert.deepEqual(d.sent, [{ name: 'cc_one', text: 'New mail', socket: '' }]);
});

test('mail status capture includes working indicators above a long task list', async () => {
  const pane = ['• Working (12s · esc to interrupt)', ...Array.from({ length: 20 }, (_, i) => `todo ${i}`), composer()].join('\n');
  const d = deps({ pane });
  const pd = createPaneDeferral(d);

  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'New mail', deferWhileWorking: true, queueOnDefer: false }), 'deferred');
  assert.equal(d.captures[0].lines, 60);
  assert.deepEqual(d.sent, []);
});

test('mail notification waits when the board still reports a working turn during a pane redraw', async () => {
  const pane = composer();
  const d = deps({ pane });
  const pd = createPaneDeferral({ ...d, statusFor: () => 'working' });

  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'New mail', deferWhileWorking: true, queueOnDefer: false }), 'deferred');
  assert.deepEqual(d.sent, []);
});

test('mail notification waits for a needs-you board state instead of treating it as idle', async () => {
  const pane = composer();
  const d = deps({ pane });
  const pd = createPaneDeferral({ ...d, statusFor: () => 'needs-you' });

  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'New mail', deferWhileWorking: true, queueOnDefer: false }), 'deferred');
  assert.deepEqual(d.sent, []);
});

test('idle mail delivery ignores quoted working text in pane history', async () => {
  const pane = ['grep result: esc to interrupt', ...Array.from({ length: 20 }, (_, i) => `todo ${i}`), composer()].join('\n');
  const d = deps({ pane });
  const pd = createPaneDeferral(d);

  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'New mail', deferWhileWorking: true, queueOnDefer: false }), 'sent');
  assert.equal(d.captures[0].lines, 60);
  assert.deepEqual(d.sent, [{ name: 'cc_one', text: 'New mail', socket: '' }]);
});

test('mail readiness gate runs only after the recipient is idle and the composer is empty', async () => {
  const d = deps();
  let status = 'working';
  let readyChecks = 0;
  const pd = createPaneDeferral({ ...d, classify: () => ({ status }) });
  const notification = { id: 'c1', text: 'New mail', deferWhileWorking: true, queueOnDefer: false, beforeSend: async () => { readyChecks += 1; } };

  assert.equal(await pd.deliverOrDefer(notification), 'deferred');
  assert.equal(readyChecks, 0);
  status = 'idle';
  assert.equal(await pd.deliverOrDefer(notification), 'sent');
  assert.equal(readyChecks, 1);
});

test('mail rechecks the pane after the readiness gate before pasting', async () => {
  let pane = composer();
  const d = deps({ pane: () => pane });
  const pd = createPaneDeferral(d);
  const notification = {
    id: 'c1', text: 'New mail', deferWhileWorking: true, queueOnDefer: false,
    beforeSend: async () => { pane = composer('human started typing'); },
  };

  assert.equal(await pd.deliverOrDefer(notification), 'deferred');
  assert.equal(d.captures.length, 2);
  assert.deepEqual(d.sent, []);
});

test('a Codex draft stays protected when output contains a Claude prompt mark', async () => {
  const strayClaudeMark = `${E}[0m    ${E}[2m───── ❯ ${E}[0m`;
  const codexDraft = `${E}[1m›${E}[0m explain this failure`;
  const d = deps({ pane: [strayClaudeMark, codexDraft].join('\n'), agent: 'codex' });
  const pd = createPaneDeferral(d);

  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'You have mail' }), 'deferred');
  assert.deepEqual(d.sent, []);
  assert.deepEqual(pd.pending('c1'), ['You have mail']);
});

test('a composer holding a human draft defers the paste instead of fusing with it', async () => {
  const d = deps({ pane: composer('why is the build fai') });
  const pd = createPaneDeferral(d);

  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 merged' }), 'deferred');

  assert.deepEqual(d.sent, [], 'nothing may land on top of a half-typed prompt');
  assert.deepEqual(pd.pending('c1'), ['PR #1 merged']);
});

test('a pane that cannot be read defers — emptiness is confirmed, never assumed', async () => {
  const d = deps({ captureThrows: true });
  const pd = createPaneDeferral(d);

  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 merged' }), 'deferred');
  assert.deepEqual(d.sent, []);
  assert.deepEqual(pd.pending('c1'), ['PR #1 merged']);
});

test('a dormant card (no live pane) defers without touching tmux', async () => {
  const d = deps({ live: {} });
  const pd = createPaneDeferral(d);

  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 merged' }), 'deferred');
  assert.deepEqual(d.captures, [], 'no pane to capture');
  assert.deepEqual(pd.pending('c1'), ['PR #1 merged']);
});

test('an explicit tmux/socket overrides the lookup (the post-resume pane)', async () => {
  const d = deps({ live: {} });
  const pd = createPaneDeferral(d);

  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'checks passing', tmux: 'cc_fresh', socket: 'sock' }), 'sent');
  assert.deepEqual(d.sent, [{ name: 'cc_fresh', text: 'checks passing', socket: 'sock' }]);
});

test('drain leaves the queue alone while the draft is still there', async () => {
  const d = deps({ pane: composer('still typing') });
  const pd = createPaneDeferral(d);
  await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 merged' });

  assert.deepEqual(await pd.drain(), []);
  assert.deepEqual(d.sent, []);
  assert.deepEqual(pd.pending('c1'), ['PR #1 merged']);
});

test('drain delivers everything queued as ONE paste, in order, once the composer clears', async () => {
  let body = 'still typing';
  const d = deps({ pane: () => composer(body) });
  const pd = createPaneDeferral(d);
  await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 merged' });
  await pd.deliverOrDefer({ id: 'c1', text: 'PR #2 checks passing' });

  body = '';
  assert.deepEqual(await pd.drain(), ['c1']);

  assert.deepEqual(d.sent, [
    { name: 'cc_one', text: 'PR #1 merged\nPR #2 checks passing', socket: '' },
  ], 'one bracketed paste, so the agent gets one turn rather than two interleaved ones');
  assert.deepEqual(pd.pending('c1'), []);
});

test('onSent fires once a deferred line is pasted by a drain, including a deduplicated repeat', async () => {
  let body = 'typing';
  const d = deps({ pane: () => composer(body) });
  const pd = createPaneDeferral(d);
  const calls = [];
  await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 failing', onSent: () => calls.push('a') });
  await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 failing', onSent: () => calls.push('b') });

  await pd.drain();
  assert.deepEqual(calls, []);
  body = '';
  await pd.drain();
  assert.deepEqual(calls, ['a', 'b']);
});

test('onSent is not called for an immediate paste or a failed drain', async () => {
  let fail = true;
  const d = deps();
  const pd = createPaneDeferral({ ...d, sendText: async (name, text) => { if (fail) throw new Error('gone'); d.sent.push(text); } });
  const calls = [];
  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 failing', onSent: () => calls.push('x') }), 'deferred');
  await pd.drain();
  assert.deepEqual(calls, []);
  fail = false;
  await pd.drain();
  assert.deepEqual(calls, ['x']);
  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'PR #2', onSent: () => calls.push('y') }), 'sent');
  assert.deepEqual(calls, ['x']);
});

test('drain with an empty queue costs nothing — no pane is captured', async () => {
  const d = deps();
  const pd = createPaneDeferral(d);

  assert.deepEqual(await pd.drain(), []);
  assert.deepEqual(d.captures, []);
});

test('overlapping drains deliver once', async () => {
  let body = 'typing';
  const d = deps({ pane: () => composer(body) });
  const pd = createPaneDeferral(d);
  await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 merged' });

  // Both drains now see an empty composer; the in-flight guard must stop the
  // second from re-sending the lines the first is already committing.
  body = '';
  const [a, b] = await Promise.all([pd.drain(), pd.drain()]);

  assert.equal([...a, ...b].length, 1, 'exactly one drain claimed the card');
  assert.equal(d.sent.length, 1);
});

test('a failed paste keeps the lines queued for the next drain', async () => {
  const d = deps({ sendThrows: true });
  const pd = createPaneDeferral(d);

  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 merged' }), 'deferred');
  assert.deepEqual(pd.pending('c1'), ['PR #1 merged'], 'a lost paste must not be a lost notification');
});

test('an identical consecutive line is not queued twice', async () => {
  const d = deps({ pane: composer('typing') });
  const pd = createPaneDeferral(d);
  await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 checks failing' });
  await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 checks failing' });

  assert.deepEqual(pd.pending('c1'), ['PR #1 checks failing']);
});

test('the queue is capped, dropping the OLDEST — a days-old draft cannot grow it without bound', async () => {
  const d = deps({ pane: composer('typing') });
  const pd = createPaneDeferral(d);
  for (let i = 0; i <= MAX_PENDING_PER_CARD; i += 1) {
    await pd.deliverOrDefer({ id: 'c1', text: `line ${i}` });
  }

  const q = pd.pending('c1');
  assert.equal(q.length, MAX_PENDING_PER_CARD);
  assert.equal(q[0], 'line 1', 'oldest dropped');
  assert.equal(q.at(-1), `line ${MAX_PENDING_PER_CARD}`, 'newest kept');
});

test('queues are per card', async () => {
  const d = deps({ live: { c1: { tmux: 'cc_one', socket: '' }, c2: { tmux: 'cc_two', socket: 's2' } }, pane: composer('typing') });
  const pd = createPaneDeferral(d);
  await pd.deliverOrDefer({ id: 'c1', text: 'for one' });
  await pd.deliverOrDefer({ id: 'c2', text: 'for two' });

  assert.deepEqual(pd.pending('c1'), ['for one']);
  assert.deepEqual(pd.pending('c2'), ['for two']);
});

test('mail reaches an idle Codex pane whose prompt mark arrives as reset+bold', async () => {
  const pane = fs.readFileSync(new URL('./fixtures/codex-idle-pane-reset-bold-prompt.txt', import.meta.url), 'utf8');
  const d = deps({ pane, agent: 'codex' });
  const pd = createPaneDeferral({ ...d, statusFor: () => 'idle' });

  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'New mail', deferWhileWorking: true, queueOnDefer: false }), 'sent');
  assert.deepEqual(d.sent, [{ name: 'cc_one', text: 'New mail', socket: '' }]);
});

test('a deferred delivery tells the caller which check held it back', async () => {
  const reasonFor = async (overrides, opts = {}) => {
    const d = { ...deps(), ...overrides };
    const reasons = [];
    const pd = createPaneDeferral(d);
    const res = await pd.deliverOrDefer({
      id: 'c1', text: 'New mail', deferWhileWorking: true, queueOnDefer: false,
      onDefer: (r) => reasons.push(r), ...opts,
    });
    assert.equal(res, 'deferred');
    assert.equal(reasons.length, 1);
    return reasons[0];
  };

  assert.equal(await reasonFor({ tmuxFor: () => null }), 'no tmux target');
  assert.equal(await reasonFor({ statusFor: () => 'needs-you' }), 'board status needs-you');
  assert.equal(await reasonFor({ capture: async () => '' }), 'pane capture empty');
  assert.equal(await reasonFor({ capture: async () => { throw new Error('gone'); } }), 'pane check failed: gone');
  assert.equal(await reasonFor({ classify: () => ({ status: 'working' }) }), 'pane classified working');
  assert.equal(await reasonFor({ capture: async () => composer('half a prompt') }), 'composer not confirmed empty');
  assert.equal(await reasonFor({}, { beforeSend: async () => false }), 'beforeSend declined');
  assert.equal(await reasonFor({}, { beforeSend: async () => { throw new Error('mcp'); } }), 'beforeSend failed: mcp');
  assert.equal(await reasonFor({ sendText: async () => { throw new Error('tmux gone'); } }), 'paste failed: tmux gone');
  assert.equal(await reasonFor({}, { deferWhileWorking: false, tmux: 'cc_one', beforeSend: async () => false }), 'beforeSend declined');
});

test('a throwing onDefer hook does not change the delivery outcome', async () => {
  const d = deps({ pane: composer('typing') });
  const pd = createPaneDeferral(d);
  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'x', onDefer: () => { throw new Error('boom'); } }), 'deferred');
  assert.deepEqual(pd.pending('c1'), ['x']);
});

for (const draft of ['\n  Review this draft before sending.', 'Review this draft ❯', 'Review this draft\n  ❯']) {
  test(`multiline or quoted-marker draft defers notifications without Enter: ${JSON.stringify(draft)}`, async () => {
    const frame = `${E}[38;5;244m${'─'.repeat(100)}`;
    let pane = [frame, composer(draft), frame, `${E}[39m  ⏵⏵ auto mode on`].join('\n');
    const commands = [];
    const pd = createPaneDeferral({
      ...deps({ pane: () => pane }),
      sendText: (name, text, socket) => sendText(name, text, socket, async (sock, args) => {
        commands.push(args);
      }, { wait: async () => {} }),
    });
    assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 checks failing' }), 'deferred');
    assert.deepEqual(await pd.drain(), []);
    assert.deepEqual(commands, []);
    pane = [frame, composer(''), frame].join('\n');
    assert.deepEqual(await pd.drain(), ['c1']);
    assert.equal(commands.filter((args) => args.includes('Enter')).length, 1);
    assert.deepEqual(pd.pending('c1'), []);
  });
}

test('a queued notification is dropped when the recipient becomes ineligible', async () => {
  let eligible = true;
  let pane = composer('draft');
  const d = deps({ pane: () => pane });
  const pd = createPaneDeferral(d);
  await pd.deliverOrDefer({ id: 'c1', text: 'notice', canDeliver: () => eligible });
  eligible = false;
  pane = composer();
  assert.deepEqual(await pd.drain(), []);
  assert.deepEqual(pd.pending('c1'), []);
  assert.deepEqual(d.sent, []);
});

test('a queued recipient becoming ineligible during pane capture is not pasted', async () => {
  let eligible = true;
  let draining = false;
  const d = deps();
  const pd = createPaneDeferral({ ...d, capture: async () => {
    if (!draining) return composer('draft');
    eligible = false;
    return composer();
  } });
  await pd.deliverOrDefer({ id: 'c1', text: 'notice', canDeliver: () => eligible });
  draining = true;
  assert.deepEqual(await pd.drain(), []);
  assert.deepEqual(d.sent, []);
});

test('a queued idle-only Claude notice does not hold PR notices back during a turn', async () => {
  let status = 'needs-you';
  let pane = composer('draft');
  const d = deps({ pane: () => pane });
  const pd = createPaneDeferral({ ...d, statusFor: () => status });
  await pd.deliverOrDefer({ id: 'c1', text: 'child notice', deferWhileWorking: true });
  await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 merged' });
  status = 'working';
  const frame = `${E}[38;5;244m${'─'.repeat(100)}`;
  pane = [frame, composer(), frame, '✻ Thinking (5s · esc to interrupt)'].join('\n');
  assert.deepEqual(await pd.drain(), ['c1']);
  assert.deepEqual(d.sent.map((s) => s.text), ['PR #1 merged']);
  assert.deepEqual(pd.pending('c1'), ['child notice']);
  status = 'idle';
  pane = composer();
  await pd.drain();
  assert.deepEqual(d.sent.map((s) => s.text), ['PR #1 merged', 'child notice']);
});

test('queued Codex notices retain permission to drain during a turn', async () => {
  let pane = `${E}[1m›${E}[0m draft`;
  const d = deps({ pane: () => pane, agent: 'codex' });
  const pd = createPaneDeferral({ ...d, statusFor: () => 'working' });
  await pd.deliverOrDefer({ id: 'c1', text: 'notice', deferWhileWorking: true, allowWhileWorking: true });
  pane = `${E}[1m•${E}[0m Working (5s • esc to interrupt)\n${codexComposer()}`;
  assert.deepEqual(await pd.drain(), ['c1']);
  assert.deepEqual(d.sent.map((s) => s.text), ['notice']);
});

test('queued notices retain their readiness gate and recheck the composer after it', async () => {
  let pane = composer('draft');
  let ready = false;
  let draftOnReady = false;
  let checks = 0;
  const d = deps({ pane: () => pane });
  const pd = createPaneDeferral(d);
  await pd.deliverOrDefer({ id: 'c1', text: 'notice', beforeSend: async () => {
    checks++;
    if (draftOnReady) pane = composer('new draft');
    return ready;
  } });
  pane = composer();
  assert.deepEqual(await pd.drain(), []);
  assert.equal(checks, 1);
  ready = true;
  draftOnReady = true;
  assert.deepEqual(await pd.drain(), []);
  draftOnReady = false;
  pane = composer();
  assert.deepEqual(await pd.drain(), ['c1']);
  assert.deepEqual(d.sent.map((s) => s.text), ['notice']);
});

test('a readiness hook changing the composer protects every queued delivery policy', async () => {
  let pane = composer('draft');
  const d = deps({ pane: () => pane });
  const pd = createPaneDeferral(d);
  await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 merged' });
  await pd.deliverOrDefer({ id: 'c1', text: 'notice', deferWhileWorking: true,
    beforeSend: async () => { pane = composer('new draft'); } });
  pane = composer();
  assert.deepEqual(await pd.drain(), []);
  assert.deepEqual(d.sent, []);
  assert.deepEqual(pd.pending('c1'), ['PR #1 merged', 'notice']);
});


test('dropping a status notice during snooze preserves queued PR nudges', async () => {
  let snoozed = false;
  let pane = composer('draft');
  const d = deps({ pane: () => pane });
  const pd = createPaneDeferral(d);
  await pd.deliverOrDefer({ id: 'c1', text: 'child idle', canDeliver: () => !snoozed });
  await pd.deliverOrDefer({ id: 'c1', text: 'PR #1 checks failing' });
  snoozed = true;
  assert.deepEqual(await pd.drain(), []);
  assert.deepEqual(pd.pending('c1'), ['PR #1 checks failing']);
  pane = composer();
  assert.deepEqual(await pd.drain(), ['c1']);
  assert.deepEqual(d.sent.map((s) => s.text), ['PR #1 checks failing']);
});

for (const [name, pane, check, traits] of [
  ['mouse fragments', `${E}[1m›${E}[0m [<35;79;1M[<35;78;1M<35;77;2M;54;9M[`, 'mouse-fragments', { mouseFragmentsOnly: true, approvalSelector: false }],
  ['approval selector', `  ${E}[1;7m› 1. Allow                   ${E}[0;7mRun the tool and continue${E}[0m`, 'approval-selector', { mouseFragmentsOnly: false, approvalSelector: true }],
]) {
  test(`Codex ${name} has a named, content-free deferral diagnostic`, async () => {
    const d = deps({ pane, agent: 'codex' });
    const reasons = [];
    const pd = createPaneDeferral(d);
    assert.equal(await pd.deliverOrDefer({
      id: 'c1', text: 'New mail', queueOnDefer: false,
      onDefer: (reason) => reasons.push(reason),
    }), 'deferred');
    assert.deepEqual(d.sent, []);
    assert.deepEqual(pd.pending('c1'), []);
    assert.match(reasons[0], /: \{/);
    const diagnostic = JSON.parse(reasons[0].slice(reasons[0].indexOf(': ') + 2));
    assert.equal(diagnostic.check, check);
    assert.equal(diagnostic.mouseFragmentsOnly, traits.mouseFragmentsOnly);
    assert.equal(diagnostic.approvalSelector, traits.approvalSelector);
    assert.equal(typeof diagnostic.length, 'number');
    assert.equal(diagnostic.escapeOnly, false);
    assert.doesNotMatch(reasons[0], /35;79|Run the tool|Allow/);
  });
}

test('a Codex approval diagnostic survives the board needs-you gate', async () => {
  const pane = `  ${E}[1;7m› 1. Allow ${E}[0;7mRun the tool and continue${E}[0m`;
  const d = deps({ pane, agent: 'codex' });
  const pd = createPaneDeferral({ ...d, statusFor: () => 'needs-you' });
  let reason;
  assert.equal(await pd.deliverOrDefer({ id: 'c1', text: 'New mail', onDefer: (r) => { reason = r; } }), 'deferred');
  assert.match(reason, /^board status needs-you: /);
  assert.equal(JSON.parse(reason.slice(reason.indexOf(': ') + 2)).check, 'approval-selector');
  assert.deepEqual(d.sent, []);
});

test('concurrent direct notifications cannot paste into the same composer', async () => {
  let release;
  const held = new Promise((resolve) => { release = resolve; });
  const d = deps();
  d.sendText = async (name, text) => { d.sent.push(text); await held; };
  const pd = createPaneDeferral(d);
  const first = pd.deliverOrDefer({ id: 'c1', text: 'first' });
  await new Promise((resolve) => setImmediate(resolve));
  let secondSent = false;
  const second = pd.deliverOrDefer({ id: 'c1', text: 'second', onSent: () => { secondSent = true; } });
  await new Promise((resolve) => setImmediate(resolve));
  const observed = [...d.sent];
  release();
  await first;
  assert.equal(await second, 'deferred');
  assert.deepEqual(observed, ['first']);
  await pd.drain();
  assert.deepEqual(d.sent, ['first', 'second']);
  assert.equal(secondSent, true);
});

test('info mail refuses an idle pane and joins a working Codex turn', async () => {
  let status = 'idle';
  const working = [`${E}[1m•${E}[0m Working (1m 02s • esc to interrupt)`, codexComposer()].join('\n');
  const d = deps({ pane: () => (status === 'working' ? working : codexComposer()), agent: 'codex' });
  const pd = createPaneDeferral({ ...d, statusFor: () => status });
  const info = { id: 'c1', text: 'New mail', deferWhileWorking: true, allowWhileWorking: true, requireWorking: true, queueOnDefer: false };

  assert.equal(await pd.deliverOrDefer(info), 'deferred');
  assert.deepEqual(d.sent, []);

  status = 'working';
  assert.equal(await pd.deliverOrDefer(info), 'sent');
  assert.deepEqual(d.sent, [{ name: 'cc_one', text: 'New mail', socket: '' }]);
});

test('info mail never reaches a Claude pane through the paste fallback', async () => {
  const d = deps();
  for (const status of ['idle', 'working']) {
    const pd = createPaneDeferral({ ...d, statusFor: () => status });
    const info = { id: 'c1', text: 'New mail', deferWhileWorking: true, allowWhileWorking: true, requireWorking: true, queueOnDefer: false };
    assert.equal(await pd.deliverOrDefer(info), 'deferred', status);
  }
  assert.deepEqual(d.sent, []);
});
