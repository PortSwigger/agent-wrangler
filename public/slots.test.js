import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SLOT_NAMES, DISPATCH_ANCHORS, createSlots, namespacedStorage, safeChipIcon } from './slots.js';

// A DOM stub sufficient for the mount/update bookkeeping — no jsdom, matching
// the rest of public/'s tests.
function stubDocument() {
  const make = () => {
    const el = {
      children: [],
      className: '',
      dataset: {},
      parentNode: null,
      appendChild(c) { this.children.push(c); c.parentNode = el; return c; },
      removeChild(c) { const at = this.children.indexOf(c); if (at >= 0) this.children.splice(at, 1); c.parentNode = null; return c; },
    };
    return el;
  };
  return { createElement: make, make };
}

function harness(opts = {}) {
  const document = stubDocument();
  const errors = [];
  const slots = createSlots({ document, storage: null, onError: (msg) => errors.push(String(msg)), ...opts });
  return { document, slots, errors };
}

test('register refuses an unknown slot name and a malformed contribution', () => {
  const { slots } = harness();
  assert.throws(() => slots.register('panel.footer', 'x', { id: 'a', mount() {} }), /Unknown slot "panel.footer"/);
  assert.throws(() => slots.register('panel.section', 'x', { mount() {} }), /has no id/);
  assert.throws(() => slots.register('panel.section', 'x', { id: 'a' }), /no mount function/);
  slots.register('panel.section', 'x', { id: 'a', mount() {} });
  assert.throws(() => slots.register('panel.section', 'x', { id: 'a', mount() {} }), /already registered/);
  assert.deepEqual(SLOT_NAMES, ['panel.section', 'panel.metaChip', 'card.pill', 'view', 'dispatch.field', 'card.action', 'card.cost', 'task.action', 'settings.panel', 'task.body', 'link.chip', 'notification.cue', 'file.open', 'session.inputGate', 'board.tray', 'task.button']);
  // A view needs a label before it has a host: the rail button is drawn from it.
  assert.throws(() => slots.register('view', 'x', { id: 'v', mount() {} }), /in view has no label/);
  // An optional `badge` of the wrong type is a typo that would otherwise be
  // skipped in silence, leaving a rail button that never says anything.
  assert.throws(() => slots.register('view', 'x', { id: 'v', label: 'Jobs', mount() {}, badge: 3 }), /badge must be a function/);
  slots.register('view', 'x', { id: 'v', label: 'Jobs', mount() {} });
});

test('forExtension binds the extension id so a module cannot register under another', () => {
  const { slots } = harness();
  const reg = slots.forExtension('checklist');
  reg.register('panel.section', { id: 'panel', mount() {} });
  assert.deepEqual(slots.contributions('panel.section'), [{ extId: 'checklist', id: 'panel', mounted: false }]);
});

test('mountInto creates one child per contribution and mounts once per host element', () => {
  const { document, slots } = harness();
  const mounts = [];
  slots.register('panel.metaChip', 'a', { id: 'pill', mount: (el, api) => mounts.push(['a', el, api]) });
  slots.register('panel.metaChip', 'b', { id: 'pill', mount: (el, api) => mounts.push(['b', el, api]) });
  const host = document.make();
  assert.equal(slots.mountInto('panel.metaChip', host, { send: 'S' }), 2);
  assert.equal(host.children.length, 2);
  assert.equal(host.children[0].dataset.ext, 'a');
  assert.equal(host.children[0].dataset.contrib, 'pill');
  assert.equal(host.children[0].className, 'ext-slot');
  assert.equal(mounts.length, 2);
  // Same host again: nothing re-mounted, no extra children.
  slots.mountInto('panel.metaChip', host, { send: 'S' });
  assert.equal(mounts.length, 2);
  assert.equal(host.children.length, 2);
  // The api carries the base plus a per-extension storage, stable by identity —
  // and its own `send`, wrapping the base one (see the bound-send tests below).
  assert.equal(typeof mounts[0][2].send, 'function');
  assert.equal(typeof mounts[0][2].storage.get, 'function');
  assert.notEqual(mounts[0][2], mounts[1][2], 'each extension gets its own api object');
});

test('a fresh host element (an innerHTML-rebuilt chips row) re-mounts and unmounts the old element', () => {
  const { document, slots } = harness();
  const log = [];
  slots.register('panel.metaChip', 'a', { id: 'pill', mount: (el) => log.push(['mount', el]), unmount: (el) => log.push(['unmount', el]) });
  const host1 = document.make();
  slots.mountInto('panel.metaChip', host1, {});
  const first = log[0][1];
  const host2 = document.make();
  slots.mountInto('panel.metaChip', host2, {});
  assert.deepEqual(log.map(([k]) => k), ['mount', 'unmount', 'mount']);
  assert.equal(log[1][1], first);
  assert.equal(host2.children.length, 1);
  assert.equal(slots.contributions('panel.metaChip')[0].mounted, true);
});

test('update calls every mounted contribution and skips unmounted ones', () => {
  const { document, slots } = harness();
  const calls = [];
  slots.register('panel.section', 'a', { id: 'p', mount() {}, update: (el, s, g) => calls.push(['a', s, g]) });
  slots.register('panel.section', 'b', { id: 'p', mount() {}, update: (el, s, g) => calls.push(['b', s, g]) });
  slots.register('panel.section', 'c', { id: 'p', mount() {} }); // no update: fine
  slots.update('panel.section', { sessionId: 's1' }, { x: 1 });
  assert.deepEqual(calls, [], 'nothing mounted yet, nothing called');
  slots.mountInto('panel.section', document.make(), {});
  const graph = { checklists: {} };
  slots.update('panel.section', { sessionId: 's1' }, graph);
  assert.deepEqual(calls, [['a', { sessionId: 's1' }, graph], ['b', { sessionId: 's1' }, graph]]);
});

test('a throwing update removes only that contribution, reports it, and drops its element', () => {
  const { document, slots, errors } = harness();
  const calls = [];
  slots.register('panel.section', 'bad', { id: 'p', mount() {}, update() { throw new Error('boom'); } });
  slots.register('panel.section', 'good', { id: 'p', mount() {}, update: () => calls.push('good') });
  const host = document.make();
  slots.mountInto('panel.section', host, {});
  assert.equal(host.children.length, 2);
  slots.update('panel.section', null, {});
  assert.deepEqual(calls, ['good']);
  assert.equal(host.children.length, 1);
  assert.equal(host.children[0].dataset.ext, 'good');
  assert.deepEqual(slots.contributions('panel.section').map((c) => c.extId), ['good']);
  assert.equal(errors.length, 1);
  assert.match(errors[0], /\[ext:bad\] p update failed/);
  // The survivor keeps being updated afterwards.
  slots.update('panel.section', null, {});
  assert.deepEqual(calls, ['good', 'good']);
});

test('a throwing mount removes that contribution without stopping the others', () => {
  const { document, slots, errors } = harness();
  slots.register('panel.metaChip', 'bad', { id: 'p', mount() { throw new Error('nope'); } });
  slots.register('panel.metaChip', 'good', { id: 'p', mount() {} });
  const host = document.make();
  assert.equal(slots.mountInto('panel.metaChip', host, {}), 1);
  assert.equal(host.children.length, 1);
  assert.equal(host.children[0].dataset.ext, 'good');
  assert.match(errors[0], /\[ext:bad\] p mount failed/);
});

test('syncHosts mounts one element per card host and updates each with its own session', () => {
  const { document, slots } = harness();
  const updates = [];
  slots.register('card.pill', 'a', { id: 'pill', mount() {}, update: (el, s) => updates.push([el, s?.sessionId]) });
  const h1 = document.make(); const h2 = document.make();
  const s1 = { sessionId: 's1' }; const s2 = { sessionId: 's2' };
  assert.equal(slots.syncHosts('card.pill', [{ host: h1, session: s1 }, { host: h2, session: s2 }], {}, { g: 1 }), 2);
  assert.equal(h1.children.length, 1);
  assert.equal(h2.children.length, 1);
  assert.deepEqual(updates.map(([, id]) => id), ['s1', 's2'], 'each host is updated with ITS card\'s session');
  assert.notEqual(updates[0][0], updates[1][0], 'a separate element per host');
  // A second pass over the SAME hosts re-updates without re-mounting.
  slots.syncHosts('card.pill', [{ host: h1, session: s1 }, { host: h2, session: s2 }], {});
  assert.equal(h1.children.length, 1);
  assert.deepEqual(updates.map(([, id]) => id), ['s1', 's2', 's1', 's2']);
});

test('syncHosts tears down a host left out of the set, and mountInto still means one host only', () => {
  const { document, slots } = harness();
  const log = [];
  slots.register('card.pill', 'a', { id: 'pill', mount: (el) => log.push(['mount', el]), unmount: (el) => log.push(['unmount', el]) });
  const h1 = document.make(); const h2 = document.make();
  slots.syncHosts('card.pill', [{ host: h1 }, { host: h2 }], {});
  const firstEl = h1.children[0];
  // The card h1 rendered is gone: its element is torn down by omission, h2 keeps its own.
  assert.equal(slots.syncHosts('card.pill', [{ host: h2 }], {}), 1);
  assert.equal(h1.children.length, 0);
  assert.equal(h2.children.length, 1);
  assert.deepEqual(log.filter(([k]) => k === 'unmount').map(([, el]) => el), [firstEl]);
  // Nothing on screen at all (a board with no cards) tears the slot right down.
  assert.equal(slots.syncHosts('card.pill', [], {}), 0);
  assert.equal(h2.children.length, 0);
  assert.equal(slots.contributions('card.pill')[0].mounted, false);
  // An entry with no host is skipped rather than mounted anywhere.
  assert.equal(slots.syncHosts('card.pill', [{ host: null, session: { sessionId: 'x' } }], {}), 0);
});

test('a throwing card contribution is removed from EVERY host, not just the one that threw', () => {
  const { document, slots, errors } = harness();
  const good = [];
  slots.register('card.pill', 'bad', { id: 'pill', mount() {}, update(el, s) { if (s.sessionId === 's2') throw new Error('boom'); } });
  slots.register('card.pill', 'good', { id: 'pill', mount() {}, update: (el, s) => good.push(s.sessionId) });
  const h1 = document.make(); const h2 = document.make();
  slots.syncHosts('card.pill', [{ host: h1, session: { sessionId: 's1' } }, { host: h2, session: { sessionId: 's2' } }], {});
  assert.deepEqual(slots.contributions('card.pill').map((c) => c.extId), ['good']);
  assert.deepEqual(h1.children.map((c) => c.dataset.ext), ['good'], 'the first host loses it too');
  assert.deepEqual(h2.children.map((c) => c.dataset.ext), ['good']);
  assert.deepEqual(good, ['s1', 's2']);
  assert.match(errors[0], /\[ext:bad\] pill update failed/);
});

test('removeExtension unmounts and drops every contribution of one extension across slots', () => {
  const { document, slots } = harness();
  const unmounted = [];
  slots.register('panel.section', 'a', { id: 'panel', mount() {}, unmount: () => unmounted.push('a-panel') });
  slots.register('panel.metaChip', 'a', { id: 'pill', mount() {}, unmount: () => unmounted.push('a-pill') });
  slots.register('panel.metaChip', 'b', { id: 'pill', mount() {} });
  const h1 = document.make(); const h2 = document.make();
  slots.mountInto('panel.section', h1, {});
  slots.mountInto('panel.metaChip', h2, {});
  slots.removeExtension('a');
  assert.deepEqual(unmounted.sort(), ['a-panel', 'a-pill']);
  assert.equal(h1.children.length, 0);
  assert.equal(h2.children.length, 1);
  assert.deepEqual(slots.contributions('panel.metaChip').map((c) => c.extId), ['b']);
  assert.deepEqual(slots.contributions('panel.section'), []);
});

test('namespacedStorage prefixes keys, swallows storage failures, and raw() escapes the prefix', () => {
  const backing = new Map();
  const fake = {
    getItem: (k) => (backing.has(k) ? backing.get(k) : null),
    setItem: (k, v) => backing.set(k, String(v)),
    removeItem: (k) => backing.delete(k),
  };
  const s = namespacedStorage('ext.checklist.', fake);
  s.set('open', '1');
  assert.equal(backing.get('ext.checklist.open'), '1');
  assert.equal(s.get('open'), '1');
  assert.equal(s.get('missing'), null);
  s.remove('open');
  assert.equal(s.get('open'), null);
  s.raw('wrangler.checklistOpen').set('{"a":true}');
  assert.equal(backing.get('wrangler.checklistOpen'), '{"a":true}');
  assert.equal(s.raw('wrangler.checklistOpen').get(), '{"a":true}');

  const throwing = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); } };
  const t = namespacedStorage('p.', throwing);
  assert.equal(t.get('x'), null);
  assert.doesNotThrow(() => t.set('x', '1'));
  assert.doesNotThrow(() => t.remove('x'));
  const none = namespacedStorage('p.', undefined);
  assert.equal(none.get('x'), null);
  assert.doesNotThrow(() => none.set('x', '1'));
});


// ── The `view` slot ───────────────────────────────────────────────────────
// A view's host is ITS host, not a shared one: `only` is what keeps two views
// out of each other's pane (every other slot deliberately puts every
// contribution into every host).
test('syncHosts with `only` mounts each view into its own host and nowhere else', () => {
  const { document, slots } = harness();
  slots.register('view', 'jobs', { id: 'board', label: 'Jobs', mount() {} });
  slots.register('view', 'logs', { id: 'stream', label: 'Logs', mount() {} });
  const jobsHost = document.make();
  const logsHost = document.make();
  slots.syncHosts('view', [
    { host: jobsHost, only: { extId: 'jobs', id: 'board' } },
    { host: logsHost, only: { extId: 'logs', id: 'stream' } },
  ]);
  assert.equal(jobsHost.children.length, 1);
  assert.equal(jobsHost.children[0].dataset.ext, 'jobs');
  assert.equal(logsHost.children.length, 1);
  assert.equal(logsHost.children[0].dataset.ext, 'logs');
});

test('a view left out of the entry list is torn down, and the others are untouched', () => {
  const { document, slots } = harness();
  const unmounted = [];
  slots.register('view', 'jobs', { id: 'board', label: 'Jobs', mount() {}, unmount: () => unmounted.push('jobs') });
  slots.register('view', 'logs', { id: 'stream', label: 'Logs', mount() {} });
  const jobsHost = document.make();
  const logsHost = document.make();
  const all = [
    { host: jobsHost, only: { extId: 'jobs', id: 'board' } },
    { host: logsHost, only: { extId: 'logs', id: 'stream' } },
  ];
  slots.syncHosts('view', all);
  slots.syncHosts('view', [all[1]]);
  assert.deepEqual(unmounted, ['jobs']);
  assert.equal(jobsHost.children.length, 0);
  assert.equal(logsHost.children.length, 1, 'a host nobody addressed this round is not a host to evict from');
});

test('contributions carries the label and icon the board draws a rail button from', () => {
  const { slots } = harness();
  slots.register('view', 'jobs', { id: 'board', label: 'Jobs', icon: '<svg/>', mount() {} });
  assert.deepEqual(slots.contributions('view'), [{ extId: 'jobs', id: 'board', mounted: false, label: 'Jobs', icon: '<svg/>' }]);
  // Absent rather than undefined for the slots that need neither.
  slots.register('panel.section', 'jobs', { id: 'p', mount() {} });
  assert.deepEqual(slots.contributions('panel.section'), [{ extId: 'jobs', id: 'p', mounted: false }]);
});

// ── The rail badge ────────────────────────────────────────────────────────
// A view's `badge()` is the one thing it cannot draw itself: core owns the rail
// button, so the extension returns a number and nothing else. It is evaluated
// on the SAME tick as update — app.js's updateExtViews passes `onBadge` to
// syncHosts — and under the same throw-and-drop rule.
function viewHarness(contributions) {
  const h = harness();
  const hosts = new Map();
  for (const c of contributions) {
    h.slots.register('view', c.extId, c);
    hosts.set(c, h.document.make());
  }
  const badges = [];
  const tick = (graph = null) => {
    badges.length = 0;
    h.slots.syncHosts('view', [...hosts].map(([c, host]) => ({ host, only: { extId: c.extId, id: c.id } })), {}, graph, (b) => badges.push(b));
    return badges;
  };
  return { ...h, hosts, tick };
}

test('a view badge is evaluated on the view tick and reported with the count it returned', () => {
  let count = 3;
  const seen = [];
  const { tick } = viewHarness([
    { extId: 'jobs', id: 'board', label: 'Jobs', mount() {}, badge: (graph) => { seen.push(graph); return count; } },
  ]);
  const graph = { sessions: [] };
  assert.deepEqual(tick(graph), [{ extId: 'jobs', id: 'board', count: 3 }]);
  // The badge counts what the BOARD says, so it gets the graph the tick carried.
  assert.deepEqual(seen, [graph]);
  count = 12;
  assert.deepEqual(tick(graph), [{ extId: 'jobs', id: 'board', count: 12 }]);
});

test('a falsy, absent or unusable count reports nothing to draw', () => {
  const values = [0, null, undefined, NaN, -2, 'lots', {}];
  let at = 0;
  const { tick } = viewHarness([
    { extId: 'jobs', id: 'board', label: 'Jobs', mount() {}, badge: () => values[at] },
    // No badge at all: reports NOTHING rather than a zero — the caller clears
    // whatever it did not hear about, which covers this and a dropped one too.
    { extId: 'logs', id: 'stream', label: 'Logs', mount() {} },
  ]);
  for (at = 0; at < values.length; at += 1) {
    assert.deepEqual(tick(), [{ extId: 'jobs', id: 'board', count: 0 }], `${String(values[at])} draws nothing`);
  }
  // A fractional count is floored, not rounded up into existence.
  at = values.push(2.7) - 1;
  assert.deepEqual(tick(), [{ extId: 'jobs', id: 'board', count: 2 }]);
  at = values.push(0.4) - 1;
  assert.deepEqual(tick(), [{ extId: 'jobs', id: 'board', count: 0 }]);
});

test('a throwing badge removes that contribution and reports it, like a throwing update', () => {
  const { slots, errors, hosts, tick } = viewHarness([
    { extId: 'bad', id: 'v', label: 'Bad', mount() {}, badge() { throw new Error('boom'); } },
    { extId: 'good', id: 'v', label: 'Good', mount() {}, badge: () => 1 },
  ]);
  const badges = tick();
  assert.deepEqual(badges, [{ extId: 'good', id: 'v', count: 1 }]);
  assert.deepEqual(slots.contributions('view').map((c) => c.extId), ['good']);
  assert.equal([...hosts.values()][0].children.length, 0, 'its element goes with it');
  assert.equal(errors.length, 1);
  assert.match(errors[0], /\[ext:bad\] v badge failed — contribution removed/);
  // The survivor keeps being asked on the next tick.
  assert.deepEqual(tick(), [{ extId: 'good', id: 'v', count: 1 }]);
});

test('a badge is only asked for once the contribution is drawn, and after its update', () => {
  const order = [];
  const { slots, hosts, tick } = viewHarness([
    { extId: 'jobs', id: 'board', label: 'Jobs', mount: () => order.push('mount'), update: () => order.push('update'), badge: () => { order.push('badge'); return 1; } },
  ]);
  tick();
  assert.deepEqual(order, ['mount', 'update', 'badge'], 'a badge reads what the update it shares a tick with just settled');
  // Torn down (its host left the set): nothing drawn is nothing to count for.
  order.length = 0;
  assert.deepEqual(slots.syncHosts('view', [], {}, null, () => order.push('badge')), 0);
  assert.deepEqual(order, []);
  assert.equal([...hosts.values()][0].children.length, 0);
});

test('a caller that passes no onBadge never calls badge at all (card.pill is unchanged)', () => {
  const { document, slots } = harness();
  let asked = 0;
  slots.register('card.pill', 'a', { id: 'pill', mount() {}, badge: () => { asked += 1; return 5; } });
  slots.syncHosts('card.pill', [{ host: document.make(), session: { sessionId: 'CARD1' } }]);
  assert.equal(asked, 0);
});

test('an entry with no `only` still reaches every contribution (card.pill is unchanged)', () => {
  const { document, slots } = harness();
  slots.register('card.pill', 'a', { id: 'pill', mount() {} });
  slots.register('card.pill', 'b', { id: 'pill', mount() {} });
  const host = document.make();
  slots.syncHosts('card.pill', [{ host, session: { sessionId: 'CARD1' } }]);
  assert.equal(host.children.length, 2);
});

// ── The bound `send` (the browser mirror of the server façade's forced values) ──
// An extension may only drive the control handlers IT registered: without this,
// an extension's client half could send `dispatch` or another extension's frame,
// which is exactly what the server-side façade stops it doing over MCP.
function sendHarness(types) {
  const sent = [];
  const h = harness({ handlerTypesFor: () => types, version: '9.9.9' });
  const api = { send: (f) => sent.push(f) };
  let captured = null;
  h.slots.register('panel.section', 'fake', { id: 'a', mount(el, a) { captured = a; } });
  h.slots.mountInto('panel.section', h.document.make(), api);
  return { ...h, sent, api: captured };
}

test('send forwards a frame whose type the extension registered', () => {
  const { api, sent, errors } = sendHarness(['fake-do']);
  api.send({ type: 'fake-do', text: 'x' });
  assert.deepEqual(sent, [{ type: 'fake-do', text: 'x' }]);
  assert.deepEqual(errors, []);
});

test('send drops a frame whose type the extension did not register, and reports it', () => {
  const { api, sent, errors } = sendHarness(['fake-do']);
  api.send({ type: 'dispatch', cwd: '/' });
  api.send({ type: 'other-ext-do' });
  api.send('not a frame');
  assert.deepEqual(sent, [], 'nothing reached the socket');
  assert.equal(errors.length, 3);
  assert.match(errors[0], /\[ext:fake\] send refused: "dispatch"/);
  assert.match(errors[2], /send refused: "null"/);
});

test('an extension with no known handler types fails CLOSED', () => {
  const { api, sent, errors } = sendHarness([]);
  api.send({ type: 'fake-do' });
  assert.deepEqual(sent, []);
  assert.match(errors[0], /\(none\)/);
});

test('the api carries the host API version', () => {
  assert.equal(sendHarness(['fake-do']).api.version, '9.9.9');
});

// ── openSession (the one piece of board navigation an extension gets) ─────────
// An extension's `send` may not carry the core `resume` frame, and nothing else
// reaches the view or the selection — so the base api implements it and apiFor
// exposes it, refusing anything that is not a session id the way it refuses a
// foreign send.
function openHarness() {
  const opened = [];
  const h = harness();
  const api = { openSession: (sid) => opened.push(sid) };
  let captured = null;
  h.slots.register('view', 'fake', { id: 'v', label: 'Fake', mount(el, a) { captured = a; } });
  h.slots.mountInto('view', h.document.make(), api);
  return { ...h, opened, api: captured };
}

test('openSession hands a session id to the base api', () => {
  const { api, opened, errors } = openHarness();
  api.openSession('abc123');
  assert.deepEqual(opened, ['abc123']);
  assert.deepEqual(errors, []);
});

test('openSession refuses anything that is not a session id, and reports it', () => {
  const { api, opened, errors } = openHarness();
  api.openSession('');
  api.openSession(42);
  api.openSession({ sessionId: 'abc123' });
  api.openSession();
  assert.deepEqual(opened, [], 'nothing reached the board');
  assert.equal(errors.length, 4);
  assert.match(errors[0], /\[ext:fake\] openSession refused: expected a session id, got ""/);
  assert.match(errors[2], /got \{"sessionId":"abc123"\}/);
});

test('openSession is a no-op against a base api that does not supply it', () => {
  const h = harness();
  let captured = null;
  h.slots.register('panel.section', 'fake', { id: 'a', mount(el, a) { captured = a; } });
  h.slots.mountInto('panel.section', h.document.make(), { send() {} });
  assert.doesNotThrow(() => captured.openSession('abc123'));
  assert.deepEqual(h.errors, []);
});

// ── mountSession (1.42.0): the board's panel inside the extension's element ───
function mountHarness() {
  const calls = [];
  const h = harness();
  const base = {
    mountSession: (extId, el, sid, opts) => {
      const call = { extId, el, sid, opts, shown: [sid], showViews: [], unmounted: 0, current: sid };
      calls.push(call);
      return {
        get sessionId() { return call.current; },
        show: (id, { view } = {}) => { call.shown.push(id); call.showViews.push(view); call.current = id; return true; },
        unmount: () => { call.unmounted++; call.current = null; },
      };
    },
  };
  let captured = null;
  h.slots.register('view', 'fake', { id: 'v', label: 'Fake', mount(el, a) { captured = a; } });
  h.slots.mountInto('view', h.document.make(), base);
  return { ...h, calls, api: captured };
}

test('mountSession hands the element, the id and the extension to the base api, and returns a handle', () => {
  const { api, calls, errors } = mountHarness();
  const el = { nodeType: 1 };
  const handle = api.mountSession(el, 'abc123');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].extId, 'fake');
  assert.equal(calls[0].el, el);
  assert.equal(calls[0].sid, 'abc123');
  assert.equal(calls[0].opts.onMaximize, null);
  assert.equal(handle.sessionId, 'abc123');
  assert.equal(handle.show('def456'), true);
  assert.equal(handle.sessionId, 'def456');
  handle.unmount();
  assert.equal(calls[0].unmounted, 1);
  assert.equal(handle.sessionId, null);
  assert.ok(Object.isFrozen(handle));
  assert.deepEqual(errors, []);
});

test('mountSession refuses a non-element or a non-id, and the handle refuses a non-id show', () => {
  const { api, calls, errors } = mountHarness();
  assert.equal(api.mountSession(null, 'abc123'), null);
  assert.equal(api.mountSession({}, 'abc123'), null);
  assert.equal(api.mountSession({ nodeType: 3 }, 'abc123'), null);
  assert.equal(api.mountSession({ nodeType: 1 }, ''), null);
  assert.equal(api.mountSession({ nodeType: 1 }, 42), null);
  assert.equal(calls.length, 0, 'nothing reached the board');
  assert.equal(errors.length, 5);
  assert.match(errors[0], /\[ext:fake\] mountSession refused: expected an element/);
  assert.match(errors[4], /mountSession refused: expected a session id, got 42/);
  const handle = api.mountSession({ nodeType: 1 }, 'abc123');
  assert.equal(handle.show(''), false);
  assert.deepEqual(calls[0].shown, ['abc123']);
  assert.match(errors[5], /mountSession show refused/);
});

test('mountSession wraps onMaximize so a throwing one is reported, not thrown into the board', () => {
  const { api, calls, errors } = mountHarness();
  const seen = [];
  api.mountSession({ nodeType: 1 }, 'abc123', { onMaximize: (on) => { seen.push(on); throw new Error('boom'); } });
  assert.doesNotThrow(() => calls[0].opts.onMaximize(true));
  assert.deepEqual(seen, [true]);
  assert.match(errors[0], /\[ext:fake\] mountSession onMaximize threw: boom/);
});

test('mountSession passes view: \'diff\' through, on mount and on show, and reports any other view', () => {
  const { api, calls, errors } = mountHarness();
  calls.length = 0;
  const base = calls;
  const handle = api.mountSession({ nodeType: 1 }, 'abc123', { view: 'diff' });
  assert.equal(base[0].opts.view, 'diff');
  api.mountSession({ nodeType: 1 }, 'abc123');
  assert.equal(base[1].opts.view, null, 'no option opens on the session\'s own view');
  api.mountSession({ nodeType: 1 }, 'abc123', { view: 'terminal' });
  assert.equal(base[2].opts.view, null);
  assert.match(errors[0], /\[ext:fake\] mountSession view ignored: expected 'diff', got "terminal"/);
  assert.deepEqual(errors.length, 1);
  assert.equal(handle.show('def456', { view: 'diff' }), true);
  assert.equal(handle.show('ghi789'), true);
  assert.equal(handle.show('jkl012', { view: 7 }), true);
  assert.match(errors[1], /mountSession show view ignored: expected 'diff', got 7/);
  assert.deepEqual(base[0].showViews, ['diff', null, null]);
});

test('mountSession passes the diff scope with view: diff, on mount and on show, and reports it without', () => {
  const calls = [];
  const h = harness();
  const base = {
    mountSession: (extId, el, sid, opts) => {
      calls.push(opts);
      return { sessionId: sid, show: (id, o) => { calls.push(o); return true; }, unmount() {} };
    },
  };
  let api = null;
  h.slots.register('view', 'fake', { id: 'v', label: 'Fake', mount(el, a) { api = a; } });
  h.slots.mountInto('view', h.document.make(), base);
  const handle = api.mountSession({ nodeType: 1 }, 'abc123', { view: 'diff', mode: 'auto' });
  handle.show('def456', { view: 'diff', mode: 'pr', prUrl: 'https://github.com/acme/widgets/pull/7' });
  handle.show('ghi789', { view: 'diff' });
  handle.show('jkl012', { mode: 'branch' });
  assert.deepEqual(calls.map((o) => [o.view, o.open]), [
    ['diff', { mode: 'auto', prUrl: null }],
    ['diff', { mode: 'pr', prUrl: 'https://github.com/acme/widgets/pull/7' }],
    ['diff', null],
    [null, null],
  ]);
  assert.equal(h.errors.length, 1);
  assert.match(h.errors[0], /\[ext:fake\] mountSession show mode and prUrl ignored: they need view: 'diff'/);
});

test('a view that cannot be stringified is still reported and ignored, never thrown', () => {
  const { api, calls, errors } = mountHarness();
  const circular = {}; circular.self = circular;
  const handle = api.mountSession({ nodeType: 1 }, 'abc123', { view: 1n });
  assert.equal(calls[0].opts.view, null);
  assert.match(errors[0], /mountSession view ignored: expected 'diff', got bigint/);
  assert.equal(handle.show('def456', { view: circular }), true);
  assert.equal(handle.show('ghi789', { view: () => {} }), true);
  assert.deepEqual(calls[0].showViews, [null, null]);
  assert.match(errors[1], /mountSession show view ignored: expected 'diff', got object/);
  assert.match(errors[2], /got \(\) => \{\}/);
});

test('mountSession is null against a base api that does not supply it', () => {
  const h = harness();
  let captured = null;
  h.slots.register('view', 'fake', { id: 'v', label: 'Fake', mount(el, a) { captured = a; } });
  h.slots.mountInto('view', h.document.make(), { send() {} });
  assert.equal(captured.mountSession({ nodeType: 1 }, 'abc123'), null);
  assert.deepEqual(h.errors, []);
});

// ── openDiff (1.27.0): openSession plus the card's diff panel ────────────────
function diffHarness() {
  const opened = [];
  const h = harness();
  let captured = null;
  h.slots.register('view', 'fake', { id: 'v', label: 'Fake', mount(el, a) { captured = a; } });
  h.slots.mountInto('view', h.document.make(), { openDiff: (sid, opts) => opened.push({ sid, opts }) });
  return { ...h, opened, api: captured };
}

test('openDiff hands the session id and a wrapped onClose to the base api', () => {
  const { api, opened, errors } = diffHarness();
  let closed = 0;
  api.openDiff('abc123', { onClose: () => { closed += 1; } });
  assert.equal(opened.length, 1);
  assert.equal(opened[0].sid, 'abc123');
  opened[0].opts.onClose();
  assert.equal(closed, 1);
  assert.deepEqual(errors, []);
});

test('openDiff without an onClose passes none, and a throwing onClose is reported', () => {
  const { api, opened, errors } = diffHarness();
  api.openDiff('a');
  api.openDiff('b', { onClose: 'not a function' });
  assert.equal(opened[0].opts.onClose, null);
  assert.equal(opened[1].opts.onClose, null);
  api.openDiff('c', { onClose: () => { throw new Error('boom'); } });
  assert.doesNotThrow(() => opened[2].opts.onClose());
  assert.equal(errors.length, 1);
  assert.match(errors[0], /\[ext:fake\] openDiff onClose threw: boom/);
});

test('openDiff passes the scope to open on, and none without a mode', () => {
  const { api, opened, errors } = diffHarness();
  api.openDiff('a');
  api.openDiff('b', { mode: 'auto' });
  api.openDiff('c', { mode: 'pr', prUrl: 'https://github.com/acme/widgets/pull/7' });
  api.openDiff('d', { mode: 'branch' });
  api.openDiff('e', { mode: 'uncommitted' });
  assert.deepEqual(opened.map((o) => o.opts.open), [
    null,
    { mode: 'auto', prUrl: null },
    { mode: 'pr', prUrl: 'https://github.com/acme/widgets/pull/7' },
    { mode: 'branch', prUrl: null },
    { mode: 'uncommitted', prUrl: null },
  ]);
  assert.deepEqual(errors, []);
});

test('openDiff reports an unknown mode or a bad prUrl and still opens the diff', () => {
  const { api, opened, errors } = diffHarness();
  api.openDiff('a', { mode: 'working-tree' });
  api.openDiff('b', { mode: 'pr', prUrl: 42 });
  api.openDiff('c', { prUrl: 'https://github.com/acme/widgets/pull/7' });
  assert.deepEqual(opened.map((o) => o.opts.open), [null, { mode: 'pr', prUrl: null }, null]);
  assert.equal(errors.length, 3);
  assert.match(errors[0], /\[ext:fake\] openDiff mode ignored: expected one of 'auto', 'pr', 'branch', 'uncommitted', got "working-tree"/);
  assert.match(errors[1], /openDiff prUrl ignored: expected a pull request URL, got 42/);
  assert.match(errors[2], /openDiff prUrl ignored: it needs a mode/);
});

test('openDiff refuses anything that is not a session id, and reports it', () => {
  const { api, opened, errors } = diffHarness();
  api.openDiff('');
  api.openDiff({ sessionId: 'abc123' });
  assert.deepEqual(opened, []);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /\[ext:fake\] openDiff refused: expected a session id, got ""/);
});

test('openDiff is a no-op against a base api that does not supply it', () => {
  const h = harness();
  let captured = null;
  h.slots.register('panel.section', 'fake', { id: 'a', mount(el, a) { captured = a; } });
  h.slots.mountInto('panel.section', h.document.make(), { send() {} });
  assert.doesNotThrow(() => captured.openDiff('abc123', { onClose() {} }));
  assert.deepEqual(h.errors, []);
});

// ── settings (1.13.0): the extension's own current values, read live ─────────
test('settings reads this extension\'s own values live, as a copy', () => {
  const h = harness();
  let captured = null;
  const values = { fake: { bypass: true } };
  h.slots.register('task.action', 'fake', { id: 't', items: (task, g, a) => { captured = a; return []; } });
  h.slots.taskMenuItems({ id: 't1', name: 'T', adhoc: false }, {}, { settingsFor: (id) => values[id] });
  assert.deepEqual(captured.settings(), { bypass: true });
  captured.settings().bypass = false;
  assert.equal(values.fake.bypass, true, 'a caller cannot write through');
  values.fake = { bypass: false };
  assert.deepEqual(captured.settings(), { bypass: false }, 'read at call time, not captured');
});

test('settings is an empty object when the base api has none', () => {
  const h = harness();
  let captured = null;
  h.slots.register('task.action', 'fake', { id: 't', items: (task, g, a) => { captured = a; return []; } });
  h.slots.taskMenuItems({ id: 't1', name: 'T', adhoc: false }, {}, {});
  assert.deepEqual(captured.settings(), {});
});

// ── minimiseTask (the tile-level counterpart to openSession) ─────────────────
// The minimised set is app.js view state, not a control frame, so the base api
// implements it; apiFor refuses a non-id and passes the base api's answer back.
function minimiseHarness(answer = true) {
  const minimised = [];
  const h = harness();
  let captured = null;
  h.slots.register('task.action', 'fake', { id: 't', items: (task, g, a) => { captured = a; return []; } });
  h.slots.taskMenuItems({ id: 't1', name: 'T', adhoc: false }, {}, { minimiseTask: (id) => { minimised.push(id); return answer; } });
  return { ...h, minimised, api: captured };
}

test('minimiseTask hands a task id to the base api and returns its answer', () => {
  const { api, minimised, errors } = minimiseHarness(true);
  assert.equal(api.minimiseTask('t1'), true);
  assert.deepEqual(minimised, ['t1']);
  assert.deepEqual(errors, []);
  assert.equal(minimiseHarness(null).api.minimiseTask('t1'), false, 'a falsy answer is false, not undefined');
});

test('minimiseTask refuses anything that is not a task id, and reports it', () => {
  const { api, minimised, errors } = minimiseHarness();
  assert.equal(api.minimiseTask(''), false);
  assert.equal(api.minimiseTask({ id: 't1' }), false);
  assert.equal(api.minimiseTask(), false);
  assert.deepEqual(minimised, [], 'nothing reached the board');
  assert.equal(errors.length, 3);
  assert.match(errors[0], /\[ext:fake\] minimiseTask refused: expected a task id, got ""/);
});

test('minimiseTask is a no-op against a base api that does not supply it', () => {
  const h = harness();
  let captured = null;
  h.slots.register('panel.section', 'fake', { id: 'a', mount(el, a) { captured = a; } });
  h.slots.mountInto('panel.section', h.document.make(), { send() {} });
  assert.equal(captured.minimiseTask('t1'), false);
  assert.deepEqual(h.errors, []);
});

// ── onMessage / dispatchMessage (the INBOUND half) ─────────────────────────────
// A server-side host.broadcast forces its frame's type to `ext:<its own id>`, so
// the id in the type is the whole address. These assert the two things that make
// that safe: an extension hears only its OWN frames, and a board that has heard
// nothing about an id dispatches nowhere.
test('onMessage delivers a frame to the extension the type names, and to nobody else', () => {
  const { slots } = harness();
  const mine = [];
  const theirs = [];
  slots.forExtension('peer-messaging').onMessage((m) => mine.push(m));
  slots.forExtension('checklist').onMessage((m) => theirs.push(m));
  assert.equal(slots.dispatchMessage({ type: 'ext:peer-messaging', kind: 'delivered', mode: 'live' }), 1);
  assert.deepEqual(mine, [{ type: 'ext:peer-messaging', kind: 'delivered', mode: 'live' }]);
  assert.deepEqual(theirs, []);
});

test('every listener of one extension is called, and each gets its own copy of the frame', () => {
  const { slots } = harness();
  const seen = [];
  const reg = slots.forExtension('x');
  reg.onMessage((m) => { seen.push(m); m.mode = 'clobbered'; });
  reg.onMessage((m) => seen.push(m));
  assert.equal(slots.dispatchMessage({ type: 'ext:x', mode: 'live' }), 2);
  assert.equal(seen[1].mode, 'live', 'the first listener could not reshape what the second one sees');
});

test('an extension the board has heard nothing about receives nothing, silently', () => {
  const { slots, errors } = harness();
  assert.equal(slots.dispatchMessage({ type: 'ext:never-installed', kind: 'x' }), 0);
  // Deliberately NOT reported, unlike a refused send: an extension with no
  // client half is an ordinary state and a broadcast per tick would print a
  // line per tick.
  assert.deepEqual(errors, []);
});

test('a malformed frame IS reported — only a core bug can produce one', () => {
  const { slots, errors } = harness();
  assert.equal(slots.dispatchMessage({ type: 'graph' }), 0);
  assert.equal(slots.dispatchMessage({ type: 'ext:' }), 0);
  assert.equal(slots.dispatchMessage('not a frame'), 0);
  assert.equal(errors.length, 3);
  assert.match(errors[0], /dispatchMessage: "graph" is not an ext:<id> frame/);
});

test('onMessage returns an unsubscribe, which is what a per-host mount must call', () => {
  const { slots } = harness();
  const seen = [];
  const off = slots.forExtension('x').onMessage((m) => seen.push(m));
  slots.dispatchMessage({ type: 'ext:x', n: 1 });
  off();
  slots.dispatchMessage({ type: 'ext:x', n: 2 });
  assert.deepEqual(seen.map((m) => m.n), [1]);
});

test('onMessage refuses a non-function and still returns a callable unsubscribe', () => {
  const { slots, errors } = harness();
  const off = slots.forExtension('x').onMessage('nope');
  assert.equal(typeof off, 'function');
  off();
  assert.equal(slots.dispatchMessage({ type: 'ext:x' }), 0);
  assert.match(errors[0], /\[ext:x\] onMessage needs a function/);
});

test('a throwing listener is reported and KEPT — unlike a throwing contribution', () => {
  const { slots, errors } = harness();
  const seen = [];
  const reg = slots.forExtension('x');
  reg.onMessage(() => { throw new Error('boom'); });
  reg.onMessage((m) => seen.push(m.n));
  assert.equal(slots.dispatchMessage({ type: 'ext:x', n: 1 }), 2, 'the second listener still ran');
  assert.equal(slots.dispatchMessage({ type: 'ext:x', n: 2 }), 2, 'the thrower was not deafened');
  assert.deepEqual(seen, [1, 2]);
  assert.equal(errors.length, 2);
  assert.match(errors[0], /\[ext:x\] onMessage listener failed/);
});

test('removeExtension stops an extension HEARING as well as drawing', () => {
  const { slots } = harness();
  const seen = [];
  slots.forExtension('x').onMessage((m) => seen.push(m));
  slots.removeExtension('x');
  assert.equal(slots.dispatchMessage({ type: 'ext:x' }), 0);
  assert.deepEqual(seen, []);
});

test('the per-extension api carries the same onMessage, bound to its own id', () => {
  const { api, slots } = sendHarness(['fake-do']);
  const seen = [];
  api.onMessage((m) => seen.push(m.n));
  assert.equal(slots.dispatchMessage({ type: 'ext:fake', n: 7 }), 1);
  assert.equal(slots.dispatchMessage({ type: 'ext:other', n: 8 }), 0);
  assert.deepEqual(seen, [7]);
});


// ── The `dispatch.field` slot ─────────────────────────────────────────────
// The first slot that shapes a CORE form. Entries carry `at` — the group-shaped
// twin of `only` — and a contribution may veto named core rows through `hides`,
// which is filtered against what its MANIFEST disclosed.
function dispatchHarness(declared = {}) {
  return harness({ hideDispatchFieldsFor: (id) => declared[id] || [] });
}

test('register refuses a dispatch.field with no anchor, a bad anchor, or a bad hides', () => {
  const { slots } = dispatchHarness();
  assert.deepEqual(DISPATCH_ANCHORS, ['top', 'model', 'advanced']);
  assert.throws(() => slots.register('dispatch.field', 'x', { id: 'a', mount() {} }), /in dispatch\.field has no at/);
  assert.throws(() => slots.register('dispatch.field', 'x', { id: 'a', at: 'sidebar', mount() {} }), /unknown dispatch anchor "sidebar"/);
  assert.throws(() => slots.register('dispatch.field', 'x', { id: 'a', at: 'model', hides: 'effort', mount() {} }), /hides must be an array/);
  assert.throws(() => slots.register('dispatch.field', 'x', { id: 'a', at: 'model', hides: [''], mount() {} }), /hides must be an array/);
  slots.register('dispatch.field', 'x', { id: 'a', at: 'model', hides: ['effort'], mount() {} });
});

test('syncHosts routes each dispatch.field contribution to its own anchor, and shares one anchor', () => {
  const { document, slots } = dispatchHarness();
  slots.register('dispatch.field', 'a', { id: 'one', at: 'top', mount() {} });
  slots.register('dispatch.field', 'b', { id: 'two', at: 'model', mount() {} });
  slots.register('dispatch.field', 'c', { id: 'three', at: 'advanced', mount() {} });
  slots.register('dispatch.field', 'd', { id: 'four', at: 'model', mount() {} });
  const top = document.make(); const model = document.make(); const advanced = document.make();
  slots.syncHosts('dispatch.field', [
    { host: top, at: 'top' }, { host: model, at: 'model' }, { host: advanced, at: 'advanced' },
  ]);
  assert.deepEqual(top.children.map((c) => c.dataset.ext), ['a']);
  // Unlike `only`, an anchor is a GROUP: every contribution addressed to it lands there.
  assert.deepEqual(model.children.map((c) => c.dataset.ext), ['b', 'd']);
  assert.deepEqual(advanced.children.map((c) => c.dataset.ext), ['c']);
});

test('an entry with no `at` still reaches every contribution (card.pill is unchanged)', () => {
  const { document, slots } = dispatchHarness();
  slots.register('dispatch.field', 'a', { id: 'one', at: 'top', mount() {} });
  slots.register('dispatch.field', 'b', { id: 'two', at: 'model', mount() {} });
  const host = document.make();
  slots.syncHosts('dispatch.field', [{ host }]);
  assert.equal(host.children.length, 2);
});

test('a dispatch.field whose anchor host is omitted is torn down', () => {
  const { document, slots } = dispatchHarness();
  const unmounted = [];
  slots.register('dispatch.field', 'a', { id: 'one', at: 'top', mount() {}, unmount: () => unmounted.push('a') });
  slots.register('dispatch.field', 'b', { id: 'two', at: 'model', mount() {} });
  const top = document.make(); const model = document.make();
  slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }, { host: model, at: 'model' }]);
  slots.syncHosts('dispatch.field', [{ host: model, at: 'model' }]);
  assert.deepEqual(unmounted, ['a']);
  assert.equal(top.children.length, 0);
  assert.equal(model.children.length, 1);
  // The subagent case: no hosts at all tears everything down.
  slots.syncHosts('dispatch.field', []);
  assert.equal(model.children.length, 0);
});

test('dispatchFields merges in registration order, drops undefined and keeps null', () => {
  const { document, slots } = dispatchHarness();
  slots.register('dispatch.field', 'a', { id: 'one', at: 'top', mount() {}, fields: () => ({ effort: 'low', model: undefined, taskId: null }) });
  slots.register('dispatch.field', 'b', { id: 'two', at: 'model', mount() {}, fields: () => 'nope' });
  slots.register('dispatch.field', 'c', { id: 'three', at: 'advanced', mount() {} });
  const top = document.make(); const model = document.make(); const advanced = document.make();
  slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }, { host: model, at: 'model' }, { host: advanced, at: 'advanced' }]);
  assert.deepEqual(slots.dispatchFields({}), { effort: 'low', taskId: null });
});

test('dispatchFields reports a colliding key and lets the last writer win', () => {
  const { document, slots, errors } = dispatchHarness();
  slots.register('dispatch.field', 'a', { id: 'one', at: 'top', mount() {}, fields: () => ({ effort: 'low' }) });
  slots.register('dispatch.field', 'b', { id: 'two', at: 'model', mount() {}, fields: () => ({ effort: 'high' }) });
  const top = document.make(); const model = document.make();
  slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }, { host: model, at: 'model' }]);
  assert.deepEqual(slots.dispatchFields({}), { effort: 'high' });
  assert.match(errors.join('\n'), /overwrites dispatch field "effort"/);
});

test('an unmounted dispatch.field contributes no payload and no veto', () => {
  const { slots } = dispatchHarness({ a: ['effort'] });
  slots.register('dispatch.field', 'a', { id: 'one', at: 'top', hides: ['effort'], mount() {}, fields: () => ({ effort: 'low' }) });
  assert.deepEqual(slots.dispatchFields({}), {});
  assert.deepEqual(slots.hiddenDispatchFields(), []);
});

test('a throwing fields() removes the contribution, and its veto goes with it', () => {
  const { document, slots, errors } = dispatchHarness({ a: ['effort'] });
  slots.register('dispatch.field', 'a', {
    id: 'one', at: 'top', hides: ['effort'], mount() {},
    fields() { throw new Error('boom'); },
  });
  const top = document.make();
  slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }]);
  assert.deepEqual(slots.hiddenDispatchFields(), ['effort']);
  assert.deepEqual(slots.dispatchFields({}), {});
  assert.match(errors.join('\n'), /fields failed — contribution removed/);
  assert.deepEqual(slots.contributions('dispatch.field'), []);
  assert.equal(top.children.length, 0);
  // Fails OPEN on health: the core row comes back.
  assert.deepEqual(slots.hiddenDispatchFields(), []);
});

test('hiddenDispatchFields honours only what the manifest disclosed, and reports once', () => {
  const { document, slots, errors } = dispatchHarness({ a: ['effort'] });
  slots.register('dispatch.field', 'a', { id: 'one', at: 'top', hides: ['effort', 'cwd'], mount() {} });
  const top = document.make();
  slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }]);
  assert.deepEqual(slots.hiddenDispatchFields(), ['effort']);
  slots.hiddenDispatchFields();
  slots.hiddenDispatchFields();
  assert.equal(errors.filter((e) => /cannot hide "cwd"/.test(e)).length, 1);
});

test('hiddenDispatchFields fails closed for an extension the board has heard nothing about', () => {
  const { document, slots, errors } = harness();
  slots.register('dispatch.field', 'a', { id: 'one', at: 'top', hides: ['effort'], mount() {} });
  const top = document.make();
  slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }]);
  assert.deepEqual(slots.hiddenDispatchFields(), []);
  assert.match(errors.join('\n'), /cannot hide "effort"/);
});

test('dispatchFields nests ext(el) under the contribution\'s own extension id', () => {
  const { document, slots, errors } = dispatchHarness();
  slots.register('dispatch.field', 'a', { id: 'one', at: 'top', mount() {}, ext: () => ({ usd: 50 }) });
  slots.register('dispatch.field', 'a', { id: 'two', at: 'model', mount() {}, ext: () => ({ note: 'x' }) });
  slots.register('dispatch.field', 'b', { id: 'three', at: 'advanced', mount() {}, ext: () => undefined, fields: () => ({ ext: { a: { usd: 1 } }, effort: 'low' }) });
  const top = document.make(); const model = document.make(); const advanced = document.make();
  slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }, { host: model, at: 'model' }, { host: advanced, at: 'advanced' }]);
  assert.deepEqual(slots.dispatchFields({}), { ext: { a: { usd: 50, note: 'x' } }, effort: 'low' });
  assert.match(errors.join('\n'), /cannot write dispatch field "ext"/);
});

test('a throwing ext(el) removes the contribution', () => {
  const { document, slots, errors } = dispatchHarness();
  slots.register('dispatch.field', 'a', { id: 'one', at: 'top', mount() {}, ext: () => { throw new Error('boom'); }, fields: () => ({ effort: 'low' }) });
  const top = document.make();
  slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }]);
  assert.deepEqual(slots.dispatchFields({}), {});
  assert.match(errors.join('\n'), /ext failed — contribution removed/);
  assert.equal(slots.contributions('dispatch.field').length, 0);
});

test('fields(el, ctx) and ext(el, ctx) are handed the dispatch ctx', () => {
  const { document, slots } = dispatchHarness();
  const seen = [];
  slots.register('dispatch.field', 'a', {
    id: 'one', at: 'top', mount() {},
    fields: (el, ctx) => { seen.push(['fields', el.dataset.ext, ctx]); return { runtime: ctx.draft.runtime }; },
    ext: (el, ctx) => { seen.push(['ext', el.dataset.ext, ctx]); return { mode: ctx.mode }; },
  });
  const top = document.make();
  slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }]);
  const ctx = { mode: 'launch', draft: { runtime: 'sandbox' }, agents: [] };
  assert.deepEqual(slots.dispatchFields(ctx), { ext: { a: { mode: 'launch' } }, runtime: 'sandbox' });
  assert.deepEqual(seen, [['ext', 'a', ctx], ['fields', 'a', ctx]]);
});

// A function `hides` follows the form's draft — say, hiding the worktree row
// for a runtime that brings its own isolation.
test('register accepts a function hides, and refuses one that is neither array nor function', () => {
  const { slots } = dispatchHarness();
  slots.register('dispatch.field', 'x', { id: 'a', at: 'model', hides: () => [], mount() {} });
  assert.throws(() => slots.register('dispatch.field', 'x', { id: 'b', at: 'model', hides: { effort: true }, mount() {} }), /hides must be an array of dispatch field names or a function/);
  assert.throws(() => slots.register('dispatch.field', 'x', { id: 'c', at: 'model', hides: 7, mount() {} }), /or a function/);
});

test('a function hides is called with ctx.draft and filtered against the manifest like a static list', () => {
  const { document, slots, errors } = dispatchHarness({ a: ['worktree'] });
  const drafts = [];
  slots.register('dispatch.field', 'a', {
    id: 'one', at: 'top', mount() {},
    hides: (draft) => { drafts.push(draft); return draft?.runtime === 'sandbox' ? ['worktree', 'effort'] : []; },
  });
  const top = document.make();
  slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }]);
  assert.deepEqual(slots.hiddenDispatchFields({ draft: { runtime: 'local' } }), []);
  assert.deepEqual(slots.hiddenDispatchFields({ draft: { runtime: 'sandbox' } }), ['worktree']);
  slots.hiddenDispatchFields({ draft: { runtime: 'sandbox' } });
  assert.equal(errors.filter((e) => /cannot hide "effort"/.test(e)).length, 1);
  // No ctx at all (nothing to read a draft from) reaches the function as undefined.
  assert.deepEqual(slots.hiddenDispatchFields(), []);
  assert.deepEqual(drafts, [{ runtime: 'local' }, { runtime: 'sandbox' }, { runtime: 'sandbox' }, undefined]);
});

test('a throwing function hides removes the contribution, taking its fields with it', () => {
  const { document, slots, errors } = dispatchHarness({ a: ['effort'] });
  slots.register('dispatch.field', 'a', {
    id: 'one', at: 'top', mount() {}, fields: () => ({ effort: 'low' }),
    hides() { throw new Error('boom'); },
  });
  const top = document.make();
  slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }]);
  assert.deepEqual(slots.dispatchFields({}), { effort: 'low' });
  assert.deepEqual(slots.hiddenDispatchFields({ draft: {} }), []);
  assert.match(errors.join('\n'), /one hides failed — contribution removed/);
  assert.deepEqual(slots.contributions('dispatch.field'), []);
  assert.equal(top.children.length, 0);
  assert.deepEqual(slots.dispatchFields({}), {});
});

test('a function hides that returns a non-array is treated exactly like a throw', () => {
  for (const bad of ['effort', null, undefined, { effort: true }]) {
    const { document, slots, errors } = dispatchHarness({ a: ['effort'] });
    slots.register('dispatch.field', 'a', { id: 'one', at: 'top', mount() {}, fields: () => ({ effort: 'low' }), hides: () => bad });
    const top = document.make();
    slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }]);
    assert.deepEqual(slots.hiddenDispatchFields({ draft: {} }), [], String(bad));
    assert.match(errors.join('\n'), /hides failed — contribution removed/);
    assert.deepEqual(slots.contributions('dispatch.field'), []);
    assert.deepEqual(slots.dispatchFields({}), {});
  }
});

// `open(el, ctx)` is the per-open lifecycle call: the anchor hosts are static,
// so mount keeps the last open's element, and update cannot tell an open from a
// model change.
test('register refuses a non-function open', () => {
  const { slots } = dispatchHarness();
  assert.throws(() => slots.register('dispatch.field', 'x', { id: 'a', at: 'top', mount() {}, open: true }), /open must be a function/);
  slots.register('dispatch.field', 'x', { id: 'b', at: 'top', mount() {}, open() {} });
});

test('openDispatchFields calls each mounted open once, with the ctx and only its own saved slice', () => {
  const { document, slots } = dispatchHarness();
  const seen = [];
  const updates = [];
  slots.register('dispatch.field', 'a', { id: 'one', at: 'top', mount() {}, update: () => updates.push('a'), open: (el, ctx) => seen.push(['a', el.dataset.ext, ctx]) });
  slots.register('dispatch.field', 'b', { id: 'two', at: 'model', mount() {}, open: (el, ctx) => seen.push(['b', el.dataset.ext, ctx]) });
  slots.register('dispatch.field', 'c', { id: 'three', at: 'advanced', mount() {} }); // no open: skipped
  slots.register('dispatch.field', 'd', { id: 'four', at: 'top', mount() {}, open: () => seen.push(['d']) }); // never mounted below
  const top = document.make(); const model = document.make(); const advanced = document.make();
  slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }, { host: model, at: 'model' }, { host: advanced, at: 'advanced' }]);
  slots.syncHosts('dispatch.field', [{ host: model, at: 'model' }, { host: advanced, at: 'advanced' }]);
  slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }, { host: model, at: 'model' }, { host: advanced, at: 'advanced' }]);
  seen.length = 0;
  const saved = { a: { usd: 50 }, z: { secret: 1 } };
  const ctx = { mode: 'schedule', draft: { model: 'opus' }, agents: [], editing: true };
  slots.openDispatchFields(ctx, saved);
  assert.deepEqual(seen.map((s) => s.slice(0, 2)), [['a', 'a'], ['b', 'b'], ['d']]);
  assert.deepEqual(seen[0][2], { ...ctx, saved: { usd: 50 } });
  assert.deepEqual(seen[1][2], { ...ctx, saved: null }, 'an extension with no slice gets null, never a sibling\'s');
  // A fresh copy: an extension mutating its slice must not reach the schedule.
  seen[0][2].saved.usd = 1;
  assert.equal(saved.a.usd, 50);
  assert.deepEqual(updates, ['a', 'a'], 'open does not re-run update');
});

test('openDispatchFields with no saved bag hands every open saved: null', () => {
  const { document, slots } = dispatchHarness();
  const seen = [];
  slots.register('dispatch.field', 'a', { id: 'one', at: 'top', mount() {}, open: (el, ctx) => seen.push(ctx.saved) });
  slots.syncHosts('dispatch.field', [{ host: document.make(), at: 'top' }]);
  slots.openDispatchFields({ mode: 'launch' });
  slots.openDispatchFields({ mode: 'launch' }, 'not a bag');
  assert.deepEqual(seen, [null, null]);
});

test('a throwing open removes the contribution, and its veto goes with it', () => {
  const { document, slots, errors } = dispatchHarness({ a: ['effort'] });
  slots.register('dispatch.field', 'a', { id: 'one', at: 'top', hides: ['effort'], mount() {}, fields: () => ({ effort: 'low' }), open() { throw new Error('boom'); } });
  slots.register('dispatch.field', 'b', { id: 'two', at: 'top', mount() {}, open() {} });
  const top = document.make();
  slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }]);
  assert.deepEqual(slots.hiddenDispatchFields(), ['effort']);
  slots.openDispatchFields({ mode: 'launch' });
  assert.match(errors.join('\n'), /one open failed — contribution removed/);
  assert.deepEqual(slots.contributions('dispatch.field').map((c) => c.id), ['two']);
  assert.deepEqual(top.children.map((c) => c.dataset.ext), ['b']);
  assert.deepEqual(slots.hiddenDispatchFields(), []);
  assert.deepEqual(slots.dispatchFields({}), {});
});

test('card.action and card.cost are value slots: they need items/cost, not mount', () => {
  const { slots } = harness();
  assert.throws(() => slots.register('card.action', 'a', { id: 'x', mount() {} }), /has no items function/);
  assert.throws(() => slots.register('card.cost', 'a', { id: 'x', mount() {} }), /has no cost function/);
  slots.register('card.action', 'a', { id: 'x', items: () => [] });
  slots.register('card.cost', 'a', { id: 'x', cost: () => null });
});

test('menuItems collects each card.action\'s items, skips malformed ones and guards run()', () => {
  const { slots, errors } = harness();
  const ran = [];
  slots.register('card.action', 'a', { id: 'x', items: (s, g, api) => [{ label: `Limit ${s.sessionId}`, hint: '$5.00', run: () => ran.push(s.sessionId, typeof api.send) }, { label: '' }] });
  slots.register('card.action', 'b', { id: 'y', items: () => [{ label: 'Boom', run: () => { throw new Error('bad'); } }] });
  slots.register('card.action', 'c', { id: 'z', items: () => { throw new Error('nope'); } });
  const items = slots.menuItems({ sessionId: 'c1' }, {}, {});
  assert.deepEqual(items.map((i) => [i.extId, i.label, i.hint]), [['a', 'Limit c1', '$5.00'], ['b', 'Boom', '']]);
  items[0].run(); items[1].run();
  assert.deepEqual(ran, ['c1', 'function']);
  assert.match(errors.join('\n'), /without a label and run/);
  assert.match(errors.join('\n'), /menu item "Boom" failed/);
  assert.match(errors.join('\n'), /z items failed — contribution removed/);
  assert.equal(slots.contributions('card.action').length, 2);
});

test('task.action is a value slot: it needs items, not mount', () => {
  const { slots } = harness();
  assert.throws(() => slots.register('task.action', 'a', { id: 'x', mount() {} }), /has no items function/);
  slots.register('task.action', 'a', { id: 'x', items: () => [] });
});

test('taskMenuItems collects each task.action\'s items for the tile, with the same guards as menuItems', () => {
  const { slots, errors } = harness();
  const ran = [];
  slots.register('task.action', 'a', { id: 'x', items: (t, g, api) => [{ label: `Minimise ${t.id}`, hint: t.name, run: () => ran.push(t.id, typeof api.minimiseTask) }, { label: 'No run' }] });
  slots.register('task.action', 'b', { id: 'y', items: () => [{ label: 'Boom', run: () => { throw new Error('bad'); } }] });
  slots.register('task.action', 'c', { id: 'z', items: () => { throw new Error('nope'); } });
  // A card.action contribution is not a task item, and vice versa.
  slots.register('card.action', 'd', { id: 'w', items: () => [{ label: 'Card only', run() {} }] });
  const items = slots.taskMenuItems({ id: 't1', name: 'Ship it', adhoc: false }, {}, {});
  assert.deepEqual(items.map((i) => [i.extId, i.label, i.hint]), [['a', 'Minimise t1', 'Ship it'], ['b', 'Boom', '']]);
  items[0].run(); items[1].run();
  assert.deepEqual(ran, ['t1', 'function']);
  assert.match(errors.join('\n'), /without a label and run/);
  assert.match(errors.join('\n'), /menu item "Boom" failed/);
  assert.match(errors.join('\n'), /z items failed — contribution removed/);
  assert.equal(slots.contributions('task.action').length, 2);
  assert.deepEqual(slots.menuItems({ sessionId: 'c1' }, {}, {}).map((i) => i.label), ['Card only']);
});

test('task.button is a value slot: it needs button, not mount', () => {
  const { slots } = harness();
  assert.throws(() => slots.register('task.button', 'a', { id: 'x', mount() {} }), /has no button function/);
  slots.register('task.button', 'a', { id: 'x', button: () => null });
});

test('taskButtons draws each task.button that answers for the tile, with keys, escaped-later text and a checked icon', () => {
  const { slots, errors } = harness();
  const svg = '<svg viewBox="0 0 16 16"><path d="M1 1h14"/></svg>';
  slots.register('task.button', 'a', { id: 'quick', button: (t) => ({ title: `Quick in ${t.name}`, icon: svg, run() {} }) });
  slots.register('task.button', 'b', { id: 'bad-icon', button: () => ({ title: 'Plain', icon: '<svg><script>x</script></svg>', run() {} }) });
  slots.register('task.button', 'c', { id: 'none', button: () => null });
  slots.register('task.button', 'd', { id: 'no-run', button: () => ({ title: 'Broken' }) });
  slots.register('task.button', 'e', { id: 'throws', button: () => { throw new Error('nope'); } });
  const got = slots.taskButtons({ id: 't1', name: 'Ship it', adhoc: false }, {}, {});
  assert.deepEqual(got, [
    { key: 'a:quick', title: 'Quick in Ship it', icon: svg },
    { key: 'b:bad-icon', title: 'Plain', icon: '' },
  ]);
  assert.match(errors.join('\n'), /without a title and run/);
  assert.match(errors.join('\n'), /throws button failed — contribution removed/);
  assert.equal(slots.contributions('task.button').length, 4);
});

test('runTaskButton runs the clicked button for its tile, asks afresh, and contains a throw', () => {
  const { slots, errors } = harness();
  const ran = [];
  let offer = true;
  slots.register('task.button', 'a', { id: 'quick', button: (t, g, api) => (offer ? { title: 'Quick', run: (e) => ran.push(t.id, e, typeof api) } : null) });
  slots.register('task.button', 'b', { id: 'boom', button: () => ({ title: 'Boom', run: () => { throw new Error('bad'); } }) });
  assert.equal(slots.runTaskButton('a:quick', { id: 't1' }, {}, {}, 'evt'), true);
  assert.deepEqual(ran, ['t1', 'evt', 'object']);
  assert.equal(slots.runTaskButton('b:boom', { id: 't1' }, {}, {}), true);
  assert.match(errors.join('\n'), /boom task button failed/);
  assert.equal(slots.runTaskButton('a:missing', { id: 't1' }, {}, {}), false);
  offer = false;
  assert.equal(slots.runTaskButton('a:quick', { id: 't1' }, {}, {}), false);
  assert.equal(ran.length, 3);
});

test('task.button: another deck\'s task offers only contributions registered with decks: true', () => {
  const { slots } = harness();
  slots.register('task.button', 'old', { id: 'x', button: () => ({ title: 'Old', run() {} }) });
  slots.register('task.button', 'new', { id: 'y', decks: true, button: (t) => ({ title: `New ${t.deckTaskId ?? t.id}`, run() {} }) });
  assert.deepEqual(slots.taskButtons({ id: 't1' }, {}, {}).map((b) => b.title), ['Old', 'New t1']);
  assert.deepEqual(slots.taskButtons({ id: 'd2/t9', deckId: 'd2', deckTaskId: 't9' }, {}, {}).map((b) => b.title), ['New t9']);
  assert.equal(slots.runTaskButton('old:x', { id: 'd2/t9', deckId: 'd2', deckTaskId: 't9' }, {}, {}), false);
});

test('costCeiling takes the first positive answer and reports a second one once', () => {
  const { slots, errors } = harness();
  slots.register('card.cost', 'a', { id: 'x', cost: (s) => (s.sessionId === 'c1' ? { usd: 50, reached: true } : null) });
  slots.register('card.cost', 'b', { id: 'y', cost: () => ({ usd: 10 }) });
  slots.register('card.cost', 'c', { id: 'z', cost: () => ({ usd: -1 }) });
  assert.deepEqual(slots.costCeiling({ sessionId: 'c1' }, {}), { usd: 50, reached: true });
  assert.deepEqual(slots.costCeiling({ sessionId: 'c2' }, {}), { usd: 10, reached: false });
  slots.costCeiling({ sessionId: 'c1' }, {});
  assert.equal(errors.filter((e) => /also set a cost ceiling/.test(e)).length, 1);
});

// ── cards:hideChips (1.14.0) ────────────────────────────────────────────────
const CORE = [{ key: 'core:age', label: 'Age' }, { key: 'core:cost', label: 'Cost' }];
function chipHarness(granted = ['a', 'b'], opts = {}) {
  let changed = 0;
  const h = harness({
    coreChips: CORE,
    requiresFor: (id) => (granted.includes(id) ? ['cards:hideChips'] : undefined),
    onChipsChanged: () => { changed += 1; },
    ...opts,
  });
  const apiOf = (extId, base = {}) => {
    let api;
    h.slots.register('card.action', extId, { id: `probe-${Math.random()}`, items: (_s, _g, a) => { api = a; return []; } });
    h.slots.menuItems({}, {}, base);
    return api;
  };
  return { ...h, apiOf, changed: () => changed };
}

test('cards.* throws without the capability, fails closed on undefined, and works with it', () => {
  const h = chipHarness(['a']);
  const denied = h.apiOf('x');
  assert.ok(denied.cards, 'the key stays present');
  assert.throws(() => denied.cards.chips(), /\[ext:x\] cards\.chips requires the cards:hideChips capability/);
  assert.throws(() => denied.cards.hideChips([]), /requires the cards:hideChips capability/);
  assert.throws(() => denied.cards.renderSample({}), /requires the cards:hideChips capability/);
  const ok = h.apiOf('a');
  ok.cards.hideChips(['core:age']);
  assert.deepEqual([...h.slots.hiddenChips()], ['core:age']);
  ok.cards.hideChips('core:age');
  assert.match(h.errors.at(-1), /hideChips needs an array/);
  assert.deepEqual([...h.slots.hiddenChips()], ['core:age'], 'a malformed call is ignored');
});

test('hideChips from two extensions is a union; removeExtension drops only its own and fires chipsChanged', () => {
  const h = chipHarness();
  h.apiOf('a').cards.hideChips(['core:age', 'b:pill']);
  h.apiOf('b').cards.hideChips(['core:cost']);
  assert.deepEqual([...h.slots.hiddenChips()].sort(), ['b:pill', 'core:age', 'core:cost']);
  const before = h.changed();
  h.slots.removeExtension('a');
  assert.equal(h.changed(), before + 1);
  assert.deepEqual([...h.slots.hiddenChips()], ['core:cost']);
});

test('chips() lists core then live pills, labels falling back to the id', () => {
  const h = chipHarness();
  h.slots.register('card.pill', 'b', { id: 'effort', label: 'Effort', mount() {} });
  h.slots.register('card.pill', 'c', { id: 'plain', mount() {} });
  assert.throws(() => h.slots.register('card.pill', 'c', { id: 'bad', label: 3, mount() {} }), /label must be a string/);
  assert.deepEqual(h.apiOf('a').cards.chips(), [
    { key: 'core:age', label: 'Age', source: 'core' },
    { key: 'core:cost', label: 'Cost', source: 'core' },
    { key: 'b:effort', label: 'Effort', source: 'b' },
    { key: 'c:plain', label: 'plain', source: 'c' },
  ]);
});

test('renderSample hands the base api the extension id and a Set', () => {
  const h = chipHarness();
  const calls = [];
  const api = h.apiOf('a', { renderSampleCard: (el, id, hidden) => calls.push([el, id, [...hidden]]) });
  api.cards.renderSample('EL', { hidden: ['core:age'] });
  assert.deepEqual(calls, [['EL', 'a', ['core:age']]]);
});

test('syncHosts(card.pill) skips a hidden key and tears it down when it becomes hidden; data-chip is set', () => {
  const h = chipHarness();
  const log = [];
  h.slots.register('card.pill', 'b', { id: 'pill', mount: () => log.push('mount'), unmount: () => log.push('unmount') });
  const host = h.document.make();
  h.slots.syncHosts('card.pill', [{ host }], {});
  assert.equal(host.children.length, 1);
  assert.equal(host.children[0].dataset.chip, 'b:pill');
  h.apiOf('a').cards.hideChips(['b:pill']);
  h.slots.syncHosts('card.pill', [{ host }], {});
  assert.equal(host.children.length, 0);
  assert.deepEqual(log, ['mount', 'unmount']);
  // A per-entry `hidden` overrides the union (a sample card's draft).
  h.slots.syncHosts('card.pill', [{ host, hidden: new Set() }], {});
  assert.equal(host.children.length, 1);
  assert.deepEqual(h.slots.contributions('card.pill').map((c) => c.id), ['pill'], 'never dropped');
});

test('a board entry and a sample entry in one syncHosts call are both mounted, neither tearing down the other', () => {
  const h = chipHarness();
  h.slots.register('card.pill', 'b', { id: 'pill', mount() {} });
  const board = h.document.make();
  const sample = h.document.make();
  h.slots.syncHosts('card.pill', [{ host: board }, { host: sample, sample: true, hidden: new Set() }], {});
  h.slots.syncHosts('card.pill', [{ host: board }, { host: sample, sample: true, hidden: new Set() }], {});
  assert.equal(board.children.length, 1);
  assert.equal(sample.children.length, 1);
  // Hidden in the sample only.
  h.slots.syncHosts('card.pill', [{ host: board }, { host: sample, sample: true, hidden: new Set(['b:pill']) }], {});
  assert.equal(board.children.length, 1);
  assert.equal(sample.children.length, 0);
});

test('a pill throwing on the sample card is skipped there only, not dropped from the board', () => {
  const h = chipHarness();
  h.slots.register('card.pill', 'b', { id: 'pill', mount() {}, update: (_el, s) => { if (s?.sample) throw new Error('boom'); } });
  const board = h.document.make();
  const sample = h.document.make();
  h.slots.syncHosts('card.pill', [{ host: board, session: { sessionId: 's' } }, { host: sample, sample: true, session: { sample: true } }], {});
  assert.equal(board.children.length, 1);
  assert.equal(sample.children.length, 0);
  assert.equal(h.slots.contributions('card.pill').length, 1);
  assert.match(h.errors.join('\n'), /failed on the sample card/);
});

// ── settings.panel + settings.set/onChange (1.14.0) ──────────────────────────
test('settings.panel mounts only the owning extension\'s contribution; save is awaited, unmountHost tears down', async () => {
  const h = harness();
  const log = [];
  h.slots.register('settings.panel', 'a', { id: 'p', mount: () => log.push('mount a'), unmount: () => log.push('unmount a'), save: async () => { log.push('save a'); } });
  h.slots.register('settings.panel', 'b', { id: 'p', mount: () => log.push('mount b') });
  assert.throws(() => h.slots.register('settings.panel', 'c', { id: 'p', mount() {}, save: 1 }), /save must be a function/);
  const host = h.document.make();
  assert.equal(h.slots.mountInto('settings.panel', host, {}, { onlyExt: 'a' }), 1);
  assert.deepEqual(log, ['mount a']);
  await h.slots.savePanels(host);
  assert.deepEqual(log, ['mount a', 'save a']);
  h.slots.unmountHost('settings.panel', host);
  assert.deepEqual(log, ['mount a', 'save a', 'unmount a']);
  assert.equal(host.children.length, 0);
});

test('hasPanelSave is true only when a panel mounted in the host has a save', () => {
  const h = harness();
  h.slots.register('settings.panel', 'a', { id: 'p', mount() {}, save: async () => {} });
  h.slots.register('settings.panel', 'b', { id: 'p', mount() {} });
  const withSave = h.document.make();
  const without = h.document.make();
  h.slots.mountInto('settings.panel', withSave, {}, { onlyExt: 'a' });
  assert.equal(h.slots.hasPanelSave(withSave), true);
  h.slots.mountInto('settings.panel', without, {}, { onlyExt: 'b' });
  assert.equal(h.slots.hasPanelSave(without), false);
});

test('savePanels propagates a rejecting save', async () => {
  const h = harness();
  h.slots.register('settings.panel', 'a', { id: 'p', mount() {}, save: () => Promise.reject(new Error('nope')) });
  const host = h.document.make();
  h.slots.mountInto('settings.panel', host, {}, { onlyExt: 'a' });
  await assert.rejects(() => h.slots.savePanels(host), /nope/);
});

test('settings() stays callable; set forwards to the base api with the forced id; onChange fires via settingsChanged', async () => {
  const h = harness();
  let api;
  h.slots.register('card.action', 'a', { id: 'probe', items: (_s, _g, x) => { api = x; return []; } });
  const writes = [];
  h.slots.menuItems({}, {}, {
    settingsFor: () => ({ hidden: ['x'] }),
    setExtSetting: (id, key, value) => { writes.push([id, key, value]); return key === 'bad' ? Promise.reject(new Error('refused')) : Promise.resolve(); },
  });
  assert.deepEqual(api.settings(), { hidden: ['x'] });
  await api.settings.set('hidden', ['y']);
  assert.deepEqual(writes, [['a', 'hidden', ['y']]]);
  await assert.rejects(() => api.settings.set('bad', 1), /refused/);
  const got = [];
  const off = api.settings.onChange((v) => { got.push(v); throw new Error('listener bug'); });
  assert.equal(h.slots.settingsChanged('a', { hidden: ['z'] }), 1);
  assert.deepEqual(got, [{ hidden: ['z'] }]);
  assert.match(h.errors.at(-1), /onChange listener failed/);
  assert.equal(h.slots.settingsChanged('a', {}), 1, 'kept after throwing');
  off();
  assert.equal(h.slots.settingsChanged('a', {}), 0);
  api.settings.onChange(() => {});
  h.slots.removeExtension('a');
  assert.equal(h.slots.settingsChanged('a', {}), 0, 'subscriptions die with the extension');
});

test('agents() is a deep copy of the base list; onChange hears agentsChanged until unsubscribed or removed', () => {
  const h = harness();
  const list = [{ id: 'claude', label: 'Claude', models: [{ value: 'opus', label: 'Opus', default: true }], efforts: [{ value: 'high', label: 'High' }] }];
  const api = h.slots.forExtension('a', { agents: () => list }).api;
  const got = api.agents();
  assert.deepEqual(got, list);
  got[0].models.push({ value: 'x' });
  assert.equal(list[0].models.length, 1, 'no write-through into board state');
  assert.deepEqual(h.slots.forExtension('b', {}).api.agents(), [], 'no base list reads as empty');

  const seen = [];
  const off = api.agents.onChange((v) => { seen.push(v); throw new Error('listener bug'); });
  assert.equal(h.slots.agentsChanged(list), 1);
  assert.deepEqual(seen, [list]);
  assert.notEqual(seen[0], list);
  assert.match(h.errors.at(-1), /agents\.onChange listener failed/);
  assert.equal(h.slots.agentsChanged(list), 1, 'kept after throwing');
  off();
  assert.equal(h.slots.agentsChanged(list), 0);
  api.agents.onChange(() => {});
  h.slots.removeExtension('a');
  assert.equal(h.slots.agentsChanged(list), 0, 'subscriptions die with the extension');
});

test('updateStatus() reads only the calling extension\'s own entry, as a copy', () => {
  const h = harness();
  const table = { a: { behind: true, commits: 3, capped: false, branch: 'main', checkedAt: 1 }, b: { behind: false, commits: 0, capped: false, branch: 'next', checkedAt: 1 } };
  const asked = [];
  const base = { updateStatusFor: (id, ...rest) => { asked.push([id, ...rest]); return table[id] ?? null; } };
  const a = h.slots.forExtension('a', base).api;
  const b = h.slots.forExtension('b', base).api;
  const c = h.slots.forExtension('c', base).api;
  assert.deepEqual(a.updateStatus(), table.a);
  assert.deepEqual(b.updateStatus(), table.b);
  assert.equal(c.updateStatus(), null, 'no entry reads as null');
  assert.deepEqual(a.updateStatus('b'), table.a, 'an argument cannot name another extension');
  assert.ok(asked.every(([id, ...rest]) => ['a', 'b', 'c'].includes(id) && rest.length === 0));
  assert.deepEqual(asked.filter(([id]) => id === 'b').length, 1, 'only b asked about b');
  const got = a.updateStatus();
  got.commits = 99;
  assert.equal(table.a.commits, 3, 'no write-through into board state');
  assert.equal(h.slots.forExtension('d', {}).api.updateStatus(), null, 'an older base api has none');
});

test('updateStatus.onChange hears only its own changes, deduped, until unsubscribed or removed', () => {
  const h = harness();
  const table = { a: null, b: null };
  const base = { updateStatusFor: (id) => table[id] };
  const a = h.slots.forExtension('a', base).api;
  const b = h.slots.forExtension('b', base).api;
  const seenA = [];
  const seenB = [];
  const offA = a.updateStatus.onChange((v) => { seenA.push(v); throw new Error('listener bug'); });
  b.updateStatus.onChange((v) => seenB.push(v));
  assert.equal(h.slots.updateStatusChanged(), 0, 'nothing moved');
  table.a = { behind: true, commits: 2, capped: false, branch: 'main', checkedAt: 5 };
  assert.equal(h.slots.updateStatusChanged(), 1);
  assert.deepEqual(seenA, [table.a]);
  assert.notEqual(seenA[0], table.a);
  assert.deepEqual(seenB, [], 'b never hears a\'s status');
  assert.match(h.errors.at(-1), /updateStatus\.onChange listener failed/);
  assert.equal(h.slots.updateStatusChanged(), 0, 'unchanged is not re-sent');
  table.a = null;
  assert.equal(h.slots.updateStatusChanged(), 1, 'kept after throwing; null is a change too');
  assert.deepEqual(seenA.at(-1), null);
  offA();
  table.a = { behind: false, commits: 0, capped: false, branch: 'main', checkedAt: 6 };
  assert.equal(h.slots.updateStatusChanged(), 0);
  table.b = { behind: false, commits: 0, capped: false, branch: 'next', checkedAt: 6 };
  assert.equal(h.slots.updateStatusChanged(), 1);
  assert.deepEqual(seenB, [table.b]);
  h.slots.removeExtension('b');
  table.b = null;
  assert.equal(h.slots.updateStatusChanged(), 0, 'subscriptions die with the extension');
  assert.doesNotThrow(() => a.updateStatus.onChange('nope'));
  assert.match(h.errors.at(-1), /updateStatus\.onChange needs a function/);
});

test('updateStatus.core() reads Agent Wrangler\'s own update, and core.onChange hears it deduped', () => {
  const h = harness();
  let available = false;
  const base = { coreUpdateAvailable: () => available };
  const a = h.slots.forExtension('a', base).api;
  const b = h.slots.forExtension('b', base).api;
  assert.deepEqual(a.updateStatus.core(), { available: false });
  assert.deepEqual(h.slots.forExtension('c', {}).api.updateStatus.core(), { available: false }, 'an older base api reads as not available');
  const seenA = [];
  const seenB = [];
  const offA = a.updateStatus.core.onChange((v) => { seenA.push(v); throw new Error('listener bug'); });
  b.updateStatus.core.onChange((v) => seenB.push(v));
  assert.equal(h.slots.updateStatusChanged(), 0, 'nothing moved');
  available = true;
  assert.equal(h.slots.updateStatusChanged(), 2, 'every subscribed extension hears it');
  assert.deepEqual(seenA, [{ available: true }]);
  assert.deepEqual(seenB, [{ available: true }]);
  assert.match(h.errors.at(-1), /updateStatus\.core\.onChange listener failed/);
  assert.equal(h.slots.updateStatusChanged(), 0, 'unchanged is not re-sent');
  offA();
  available = false;
  assert.equal(h.slots.updateStatusChanged(), 1);
  assert.deepEqual(seenB.at(-1), { available: false });
  h.slots.removeExtension('b');
  available = true;
  assert.equal(h.slots.updateStatusChanged(), 0, 'subscriptions die with the extension');
  assert.doesNotThrow(() => a.updateStatus.core.onChange('nope'));
  assert.match(h.errors.at(-1), /updateStatus\.core\.onChange needs a function/);
});

test('updateStatus.openSettings opens only the Updates or Extensions tab', () => {
  const h = harness();
  const opened = [];
  const a = h.slots.forExtension('a', { openSettingsTab: (tab) => opened.push(tab) }).api;
  assert.equal(a.updateStatus.openSettings('updates'), true);
  assert.equal(a.updateStatus.openSettings('extensions'), true);
  assert.deepEqual(opened, ['updates', 'extensions']);
  assert.equal(a.updateStatus.openSettings('general'), false);
  assert.equal(a.updateStatus.openSettings(), false);
  assert.deepEqual(opened, ['updates', 'extensions'], 'another tab opens nothing');
  assert.match(h.errors.at(-1), /updateStatus\.openSettings takes 'updates' or 'extensions'/);
  assert.equal(h.slots.forExtension('b', {}).api.updateStatus.openSettings('updates'), false, 'an older base api opens nothing');
});

// ── registrar.api (1.14.0) ──────────────────────────────────────────────────
test('registrar.api is the contribution api, gated, and cleaned up by removeExtension', () => {
  let chipsChanged = 0;
  const h = harness({
    requiresFor: (id) => (id === 'ok' ? ['cards:hideChips'] : undefined),
    onChipsChanged: () => { chipsChanged += 1; },
  });
  const base = { settingsFor: () => ({ a: 1 }) };
  const reg = h.slots.forExtension('ok', base);
  const api = reg.api;
  assert.equal(reg.api, api, 'built once');
  let mountedApi = null;
  reg.register('panel.section', { id: 'p', mount: (el, a) => { mountedApi = a; } });
  h.slots.mountInto('panel.section', h.document.make(), base);
  assert.equal(mountedApi, api, 'same object a contribution gets');
  assert.deepEqual(api.settings(), { a: 1 });

  assert.throws(() => h.slots.forExtension('denied', base).api.cards.hideChips([]), /requires the cards:hideChips capability/);

  const seen = [];
  api.settings.onChange((v) => seen.push(v));
  api.cards.hideChips(['core:age']);
  assert.deepEqual([...h.slots.hiddenChips()], ['core:age']);
  assert.equal(h.slots.settingsChanged('ok', { a: 2 }), 1);
  const before = chipsChanged;
  h.slots.removeExtension('ok');
  assert.equal(chipsChanged, before + 1);
  assert.deepEqual([...h.slots.hiddenChips()], []);
  assert.equal(h.slots.settingsChanged('ok', { a: 3 }), 0);
  assert.deepEqual(seen, [{ a: 2 }]);
});

// ── task.body (1.15.0) ──────────────────────────────────────────────────────

test('task.body: a host per tile, mount gets (el, api, ctx), update gets (el, ctx, graph); a gone tile is torn down by omission', () => {
  const { document, slots } = harness();
  const calls = [];
  slots.register('task.body', 'todos', {
    id: 'zone',
    mount: (el, api, ctx) => calls.push(['mount', ctx.taskId]),
    update: (el, ctx, graph) => calls.push(['update', ctx.taskId, graph.g]),
    unmount: () => calls.push(['unmount']),
  });
  const a = document.make(); const b = document.make(); const adhoc = document.make();
  const ctxFor = (taskId, host) => ({ taskId, adhocId: 'adhoc', container: host });
  slots.syncHosts('task.body', [
    { host: a, session: ctxFor('t1', a) }, { host: b, session: ctxFor('t2', b) }, { host: adhoc, session: ctxFor('adhoc', adhoc) },
  ], {}, { g: 1 });
  assert.deepEqual(calls.filter((c) => c[0] === 'mount').map((c) => c[1]), ['t1', 't2', 'adhoc']);
  assert.deepEqual(calls.filter((c) => c[0] === 'update').map((c) => c[1]), ['t1', 't2', 'adhoc']);
  assert.equal(a.children.length, 1);
  slots.syncHosts('task.body', [{ host: a, session: ctxFor('t1', a) }, { host: adhoc, session: ctxFor('adhoc', adhoc) }], {}, { g: 2 });
  assert.equal(b.children.length, 0);
  assert.equal(calls.filter((c) => c[0] === 'unmount').length, 1);
});

test('task.body: taskBodyWeight sums weights, ignores absent/invalid ones, and a throwing weight is 0 and reported once', () => {
  const { slots, errors } = harness();
  assert.equal(slots.taskBodyWeight('t1'), 0);
  slots.register('task.body', 'a', { id: 'w', mount() {}, weight: (id, g) => (id === 't1' ? 30 + g.extra : 0) });
  slots.register('task.body', 'b', { id: 'w', mount() {}, weight: () => 12 });
  slots.register('task.body', 'c', { id: 'none', mount() {} });
  slots.register('task.body', 'd', { id: 'bad', mount() {}, weight: () => NaN });
  slots.register('task.body', 'e', { id: 'neg', mount() {}, weight: () => -5 });
  slots.register('task.body', 'f', { id: 'boom', mount() {}, weight: () => { throw new Error('x'); } });
  assert.equal(slots.taskBodyWeight('t1', { extra: 8 }), 50);
  assert.equal(slots.taskBodyWeight('t2', { extra: 8 }), 12);
  assert.equal(errors.filter((e) => /weight failed/.test(e)).length, 1);
  // The throwing contribution is kept (a measurement pass must not cost it its UI).
  assert.equal(slots.contributions('task.body').length, 6);
});

test('task.body and task.action: another deck\'s task reaches only contributions registered with decks: true', () => {
  const { document, slots } = harness();
  const mounted = [];
  slots.register('task.body', 'old', { id: 'zone', mount: (el, api, ctx) => mounted.push(['old', ctx.taskId]), weight: () => 10 });
  slots.register('task.body', 'new', { id: 'zone', decks: true, mount: (el, api, ctx) => mounted.push(['new', ctx.taskId, ctx.deckId, ctx.deckTaskId]), weight: (id, g, task) => (task ? 7 : 3) });
  const own = document.make(); const remote = document.make();
  slots.syncHosts('task.body', [
    { host: own, session: { taskId: 'T1', adhocId: 'adhoc', container: own } },
    { host: remote, session: { taskId: 'deck-b/T1', adhocId: 'adhoc', container: remote, deckId: 'deck-b', deckTaskId: 'T1' } },
  ], {}, {});
  assert.deepEqual(mounted, [['old', 'T1'], ['new', 'T1', undefined, undefined], ['new', 'deck-b/T1', 'deck-b', 'T1']]);
  assert.equal(slots.taskBodyWeight('T1', {}, { taskId: 'T1' }), 13);
  assert.equal(slots.taskBodyWeight('deck-b/T1', {}, { taskId: 'deck-b/T1', deckId: 'deck-b', deckTaskId: 'T1' }), 7);
  slots.register('task.action', 'old', { id: 'a', items: () => [{ label: 'Old', run() {} }] });
  slots.register('task.action', 'new', { id: 'a', decks: true, items: (task) => [{ label: `New ${task.deckTaskId ?? task.id}`, run() {} }] });
  assert.deepEqual(slots.taskMenuItems({ id: 'T1', name: 'x', adhoc: false }, {}, {}).map((i) => i.label), ['Old', 'New T1']);
  assert.deepEqual(slots.taskMenuItems({ id: 'deck-b/T1', name: 'x', adhoc: false, deckId: 'deck-b', deckTaskId: 'T1' }, {}, {}).map((i) => i.label), ['New T1']);
});

test('api.send with deck goes to a deck reporting this extension, and another deck\'s message arrives marked fromDeck', () => {
  const sent = [];
  const { slots, errors } = harness({ handlerTypesFor: () => ['ping'] });
  const api = slots.forExtension('probe', { send: (f, extId) => sent.push([f, extId]) }).api;
  slots.setExtDecks(new Map([['probe', [
    { deckId: 'deck-a', name: 'A', own: true, status: 'ready', state: null },
    { deckId: 'deck-b', name: 'B', own: false, status: 'ready', state: null },
    { deckId: 'deck-c', name: 'C', own: false, status: 'incompatible', state: null },
  ]]]));
  api.send({ type: 'ping', deck: 'deck-b' });
  api.send({ type: 'ping', deck: 'deck-c' });
  api.send({ type: 'ping', deck: 'nowhere' });
  api.send({ type: 'ping' });
  assert.deepEqual(sent, [[{ type: 'ping', deck: 'deck-b' }, 'probe'], [{ type: 'ping' }, 'probe']]);
  assert.match(errors.join('\n'), /C runs this extension with an incompatible boardApi/);
  assert.match(errors.join('\n'), /no deck on this board reports this extension/);

  const heard = [];
  api.onMessage((m) => heard.push(m));
  slots.dispatchMessage({ type: 'ext:probe', n: 1, fromDeck: 'deck-b' });
  slots.dispatchMessage({ type: 'ext:probe', n: 2 }, { deck: 'deck-b' });
  slots.dispatchMessage({ type: 'ext:probe', n: 3 }, { deck: 'deck-c' });
  slots.dispatchMessage({ type: 'ext:probe', n: 4 }, { deck: 'nowhere' });
  assert.deepEqual(heard, [{ type: 'ext:probe', n: 1 }, { type: 'ext:probe', n: 2, fromDeck: 'deck-b' }]);
});

test('task.body: weight must be a function', () => {
  const { slots } = harness();
  assert.throws(() => slots.register('task.body', 'x', { id: 'a', mount() {}, weight: 3 }), /weight must be a function/);
});

test('task.body: a throwing mount removes the contribution, others carry on', () => {
  const { document, slots, errors } = harness();
  slots.register('task.body', 'bad', { id: 'a', mount() { throw new Error('no'); } });
  slots.register('task.body', 'ok', { id: 'a', mount() {} });
  const host = document.make();
  slots.syncHosts('task.body', [{ host, session: { taskId: 't1', adhocId: 'adhoc', container: host } }], {}, {});
  assert.equal(slots.contributions('task.body').length, 1);
  assert.ok(errors.some((e) => /mount failed/.test(e)));
});

// ── openDispatch / requestBoardRender (1.15.0) ──────────────────────────────

test('api.openDispatch forwards validated options and resolves with the ack; rejects bad input or an absent base', async () => {
  const { slots } = harness();
  let api; const seen = [];
  slots.register('panel.section', 'ext1', { id: 's', mount: (el, a) => { api = a; } });
  const host = harness().document.make();
  slots.mountInto('panel.section', host, { openDispatchAcked: async (o) => { seen.push(o); return { sessionId: 'S' }; } });
  assert.deepEqual(await api.openDispatch({ taskId: 't1', intent: 'do', lockTask: true }), { sessionId: 'S' });
  assert.deepEqual(seen[0], { taskId: 't1', intent: 'do', lockTask: true, cwd: '', images: [] });
  await api.openDispatch();
  assert.deepEqual(seen[1], { taskId: null, intent: '', lockTask: false, cwd: '', images: [] });
  await assert.rejects(api.openDispatch({ taskId: 5 }), /taskId must be/);
  await assert.rejects(api.openDispatch({ intent: 5 }), /intent must be/);
  const { slots: s2 } = harness();
  let api2;
  s2.register('panel.section', 'ext1', { id: 's', mount: (el, a) => { api2 = a; } });
  s2.mountInto('panel.section', harness().document.make(), {});
  await assert.rejects(api2.openDispatch({}), /not available/);
});

test('api.openDispatch (1.36.0) forwards cwd and staged image names, copied, and rejects bad ones', async () => {
  const { slots } = harness();
  let api; const seen = [];
  slots.register('panel.section', 'ext1', { id: 's', mount: (el, a) => { api = a; } });
  slots.mountInto('panel.section', harness().document.make(), { openDispatchAcked: async (o) => { seen.push(o); return null; } });
  const images = ['paste-1-abcd.png', 'paste-2-ef01.jpg'];
  await api.openDispatch({ taskId: 't1', cwd: '/work/project', images });
  assert.deepEqual(seen[0], { taskId: 't1', intent: '', lockTask: false, cwd: '/work/project', images });
  assert.notEqual(seen[0].images, images, 'the caller keeps its own array');
  await assert.rejects(api.openDispatch({ cwd: 5 }), /cwd must be a string/);
  await assert.rejects(api.openDispatch({ images: 'paste-1-abcd.png' }), /images must be an array of staged image names/);
  await assert.rejects(api.openDispatch({ images: ['paste-1-abcd.png', ''] }), /images must be an array of staged image names/);
  await assert.rejects(api.openDispatch({ images: [{ name: 'paste-1-abcd.png' }] }), /images must be an array of staged image names/);
  assert.equal(seen.length, 1, 'a rejected call never opens the modal');
});

// ── dispatch.submit (1.28.0) ─────────────────────────────────────────────────

test('api.dispatch.submit validates model/effort/runtime, passes them through and rejects when the base throws or is absent', async () => {
  const { slots } = harness();
  let api; const seen = []; let fail = null;
  slots.register('panel.section', 'ext1', { id: 's', mount: (el, a) => { api = a; } });
  slots.mountInto('panel.section', harness().document.make(), {
    submitDispatchFromExt: (o) => { seen.push(o); if (fail) throw new Error(fail); return true; },
  });
  assert.equal(await api.dispatch.submit({ model: 'opus', effort: 'high' }), true);
  assert.deepEqual(seen[0], { model: 'opus', effort: 'high', runtime: undefined });
  await api.dispatch.submit();
  assert.deepEqual(seen[1], { model: undefined, effort: undefined, runtime: undefined });
  await api.dispatch.submit({ model: 'gpt-5.4', runtime: 'bifrost' });
  assert.deepEqual(seen[2], { model: 'gpt-5.4', effort: undefined, runtime: 'bifrost' });
  await assert.rejects(api.dispatch.submit({ model: 5 }), /model must be a non-empty string/);
  await assert.rejects(api.dispatch.submit({ model: '' }), /model must be a non-empty string/);
  await assert.rejects(api.dispatch.submit({ effort: 3 }), /effort must be a string/);
  await assert.rejects(api.dispatch.submit({ runtime: '' }), /runtime must be a non-empty string/);
  await assert.rejects(api.dispatch.submit({ runtime: 1 }), /runtime must be a non-empty string/);
  assert.equal(seen.length, 3, 'bad input never reaches the base');
  fail = 'model not offered: x';
  await assert.rejects(api.dispatch.submit({ model: 'x' }), /\[ext:ext1\] dispatch\.submit: model not offered: x/);
  const { slots: s2 } = harness();
  let api2;
  s2.register('panel.section', 'ext1', { id: 's', mount: (el, a) => { api2 = a; } });
  s2.mountInto('panel.section', harness().document.make(), {});
  await assert.rejects(api2.dispatch.submit({}), /not available/);
});

test('api.runtimes returns a fresh copy of the base list, and [] when the base has none', () => {
  const { slots } = harness();
  let api;
  const list = [{ id: 'local', label: 'Local', ownsModel: false }, { id: 'bifrost', label: 'Bifrost', ownsModel: true }];
  slots.register('panel.section', 'ext1', { id: 's', mount: (el, a) => { api = a; } });
  slots.mountInto('panel.section', harness().document.make(), { runtimes: () => list });
  const got = api.runtimes();
  assert.deepEqual(got, list);
  got[0].id = 'x';
  assert.equal(list[0].id, 'local');
  const { slots: s2 } = harness();
  let api2;
  s2.register('panel.section', 'ext1', { id: 's', mount: (el, a) => { api2 = a; } });
  s2.mountInto('panel.section', harness().document.make(), {});
  assert.deepEqual(api2.runtimes(), []);
});

test('api.requestBoardRender calls the base api and tolerates its absence', () => {
  const { slots } = harness();
  let api; let n = 0;
  slots.register('panel.section', 'ext1', { id: 's', mount: (el, a) => { api = a; } });
  slots.mountInto('panel.section', harness().document.make(), { requestBoardRender: () => { n += 1; } });
  api.requestBoardRender();
  assert.equal(n, 1);
});


// ── api.openFile / api.files ─────────────────────────────────────────────────
function filesHarness(requires, base) {
  const h = harness({ requiresFor: () => requires });
  let captured = null;
  h.slots.register('task.action', 'fake', { id: 't', items: (task, g, a) => { captured = a; return []; } });
  h.slots.taskMenuItems({ id: 't1', name: 'T', adhoc: false }, {}, base);
  return { ...h, api: captured };
}

test('api.files is present with files:view: canOpen by extension, types() a fresh list', () => {
  const { api } = filesHarness(['files:view'], {});
  assert.equal(api.files.canOpen('/a/b.md'), true);
  assert.equal(api.files.canOpen('/a/b.txt'), false);
  assert.ok(api.files.types().some((t) => t.ext === '.md' && t.kind === 'markdown'));
  assert.notEqual(api.files.types(), api.files.types());
});

test('api.files is undefined without files:view, and openFile says not-permitted', async () => {
  const { api } = filesHarness([], { openExtFile: () => assert.fail('must not reach the base api') });
  assert.equal(api.files, undefined);
  assert.deepEqual(await api.openFile('/a/b.md'), { ok: false, reason: 'not-permitted' });
});

test('api.openFile binds the extension id, passes the reply through and never rejects', async () => {
  const calls = [];
  const base = { openExtFile: async (id, p) => { calls.push([id, p]); return p.endsWith('.md') ? { ok: true, junk: 1 } : { ok: false, reason: 'not-found' }; } };
  const { api } = filesHarness(['files:view'], base);
  assert.deepEqual(await api.openFile('/a/b.md'), { ok: true });
  assert.deepEqual(await api.openFile('/a/gone.png'), { ok: false, reason: 'not-found' });
  assert.deepEqual(calls, [['fake', '/a/b.md'], ['fake', '/a/gone.png']]);
  assert.equal(api.openExtFile, undefined);
  assert.deepEqual(await api.openFile(''), { ok: false, reason: 'invalid-path' });
  assert.deepEqual(await api.openFile(7), { ok: false, reason: 'invalid-path' });
  const boom = filesHarness(['files:view'], { openExtFile: () => { throw new Error('x'); } }).api;
  assert.deepEqual(await boom.openFile('/a/b.md'), { ok: false, reason: 'error' });
  const bare = filesHarness(['files:view'], {}).api;
  assert.deepEqual(await bare.openFile('/a/b.md'), { ok: false, reason: 'unavailable' });
});

// ── api.ui.markdownPreview ───────────────────────────────────────────────────
function uiHarness(base) {
  const h = harness();
  let captured = null;
  h.slots.register('task.action', 'fake', { id: 't', items: (task, g, a) => { captured = a; return []; } });
  h.slots.taskMenuItems({ id: 't1', name: 'T', adhoc: false }, {}, base);
  return { ...h, api: captured };
}

test('ui.markdownPreview delegates to the base api and returns its HTML', () => {
  const { api } = uiHarness({ markdownPreview: (md) => `<p>${md}</p>` });
  assert.equal(api.ui.markdownPreview('hi'), '<p>hi</p>');
  assert.ok(Object.isFrozen(api.ui));
});

test('ui.markdownPreview refuses a non-string, reports it, and gives an empty string', () => {
  const { api, errors } = uiHarness({ markdownPreview: () => 'x' });
  assert.equal(api.ui.markdownPreview(42), '');
  assert.equal(errors.length, 1);
  assert.match(errors[0], /\[ext:fake\] ui\.markdownPreview refused/);
});

test('ui.markdownPreview is empty when the base api has no renderer', () => {
  assert.equal(uiHarness({}).api.ui.markdownPreview('x'), '');
});

test('ui.notify forces the owner, normalises actions and passes the answer back', async () => {
  const seen = [];
  const { api } = uiHarness({ notify: (owner, o) => { seen.push([owner, o]); return Promise.resolve('archive'); } });
  assert.equal(await api.ui.notify({ id: 'k', title: 'T', actions: [{ id: 'archive', label: 'Archive', primary: 1, extra: 'x' }] }), 'archive');
  assert.deepEqual(seen, [['fake', { id: 'k', title: 'T', body: '', actions: [{ id: 'archive', label: 'Archive', primary: true }] }]]);
});

test('ui.notify refuses a malformed card without raising anything', async () => {
  let raised = 0;
  const { api, errors } = uiHarness({ notify: () => { raised += 1; return 'x'; } });
  assert.equal(await api.ui.notify({ title: 'T' }), null);
  assert.equal(await api.ui.notify({ id: 'k' }), null);
  assert.equal(await api.ui.notify({ id: 'k', title: 'T', body: 3 }), null);
  assert.equal(await api.ui.notify({ id: 'k', title: 'T', actions: [{ id: 'a' }] }), null);
  assert.equal(raised, 0);
  assert.equal(errors.length, 4);
  assert.match(errors[0], /\[ext:fake\] ui\.notify refused: id/);
});

test('ui.toast forwards a valid toast to the board stack and wraps its actions', () => {
  const seen = [];
  const clicked = [];
  const { api, errors } = uiHarness({ toast: (owner, o) => seen.push([owner, o]) });
  assert.equal(api.ui.toast({ text: 'Saved' }), true);
  assert.equal(api.ui.toast({ severity: 'error', text: 'Refused', detail: 'why', actions: [{ label: 'Retry', onClick: () => clicked.push('retry'), extra: 1 }] }), true);
  assert.deepEqual(seen.map(([owner, o]) => [owner, o.severity, o.text, o.detail, o.actions.map((a) => a.label)]), [
    ['fake', 'info', 'Saved', '', []],
    ['fake', 'error', 'Refused', 'why', ['Retry']],
  ]);
  seen[1][1].actions[0].onClick();
  assert.deepEqual(clicked, ['retry']);
  assert.equal(errors.length, 0);
});

test('ui.toast reports a throwing action instead of raising it', () => {
  let action;
  const { api, errors } = uiHarness({ toast: (owner, o) => { [action] = o.actions; } });
  api.ui.toast({ text: 'Undo?', actions: [{ label: 'Undo', onClick: () => { throw new Error('boom'); } }] });
  assert.doesNotThrow(() => action.onClick());
  assert.match(errors[0], /\[ext:fake\] ui\.toast action threw: boom/);
});

test('ui.toast refuses a malformed toast without showing anything', () => {
  let shown = 0;
  const { api, errors } = uiHarness({ toast: () => { shown += 1; } });
  const fn = () => {};
  assert.equal(api.ui.toast(), false);
  assert.equal(api.ui.toast({ text: '  ' }), false);
  assert.equal(api.ui.toast({ text: 'x', severity: 'fatal' }), false);
  assert.equal(api.ui.toast({ text: 'x', detail: 3 }), false);
  assert.equal(api.ui.toast({ text: 'x', actions: 'Undo' }), false);
  assert.equal(api.ui.toast({ text: 'x', actions: [1, 2, 3, 4].map(() => ({ label: 'a', onClick: fn })) }), false);
  assert.equal(api.ui.toast({ text: 'x', actions: [{ label: 'Undo' }] }), false);
  assert.equal(shown, 0);
  assert.equal(errors.length, 7);
  assert.match(errors[0], /\[ext:fake\] ui\.toast refused: text/);
  assert.match(errors[2], /severity must be one of success, info, warning, error/);
});

test('ui.toast is false on a board without the stack', () => {
  assert.equal(uiHarness({}).api.ui.toast({ text: 'x' }), false);
});

test('ui.withdraw forces the owner; removing an extension reports it for cleanup', () => {
  const withdrawn = [];
  const removed = [];
  const h = harness({ onExtensionRemoved: (id) => removed.push(id) });
  let api;
  h.slots.register('task.action', 'fake', { id: 't', items: (task, g, a) => { api = a; return []; } });
  h.slots.taskMenuItems({ id: 't1', name: 'T', adhoc: false }, {}, { withdrawNotification: (o, id) => withdrawn.push([o, id]) });
  api.ui.withdraw('k');
  api.ui.withdraw(5);
  assert.deepEqual(withdrawn, [['fake', 'k']]);
  h.slots.removeExtension('fake');
  assert.deepEqual(removed, ['fake']);
});

test('api.claimDrag marks an element [data-ext-drag], unclaims, refuses non-elements, and clears on removeExtension', () => {
  const { slots, errors } = harness();
  const attrs = () => {
    const a = new Map();
    return { a, setAttribute: (k, v) => a.set(k, v), removeAttribute: (k) => a.delete(k) };
  };
  const api = slots.forExtension('x', {}).api;
  const el = attrs();
  const unclaim = api.claimDrag(el);
  assert.equal(el.a.get('data-ext-drag'), 'x');
  unclaim();
  assert.equal(el.a.has('data-ext-drag'), false);
  const noop = api.claimDrag(null);
  assert.equal(typeof noop, 'function');
  assert.match(errors.at(-1), /claimDrag needs an element/);
  const el2 = attrs();
  api.claimDrag(el2);
  slots.removeExtension('x');
  assert.equal(el2.a.has('data-ext-drag'), false, 'a removed extension cannot leave the board frozen');
});

test('file.open needs files:open, and the first contribution returning true takes the file', () => {
  const { slots, errors } = harness({ requiresFor: (id) => (id === 'none' ? [] : ['files:open']) });
  const file = { path: '/r/docs/plan.md', sessionId: 's1', source: 'chat' };
  assert.equal(slots.fileOpen(file, {}, {}), false, 'nobody registered: the board previews it');
  assert.throws(() => slots.register('file.open', 'none', { id: 'o', open: () => true }), /needs the files:open capability/);
  assert.throws(() => slots.register('file.open', 'a', { id: 'o', mount() {} }), /no open function/);
  const asked = [];
  slots.register('file.open', 'boom', { id: 'o', open: () => { asked.push('boom'); throw new Error('x'); } });
  slots.register('file.open', 'pass', { id: 'o', open: (f) => { asked.push(`pass:${f.source}`); return 'yes'; } });
  slots.register('file.open', 'take', { id: 'o', open: (f) => { asked.push(`take:${f.sessionId}`); return true; } });
  slots.register('file.open', 'late', { id: 'o', open: () => { asked.push('late'); return true; } });
  assert.equal(slots.fileOpen(file, {}, {}), true);
  assert.deepEqual(asked, ['boom', 'pass:chat', 'take:s1'], 'only a literal true claims it, and later ones are not asked');
  assert.equal(errors.filter((e) => /boom.*open failed/.test(e)).length, 1);
  asked.length = 0;
  slots.fileOpen(file, {}, {});
  assert.deepEqual(asked, ['pass:chat', 'take:s1'], 'a throwing contribution is removed');
});

test('linkChip returns the first contribution that answers, with its veto key, and a null for a link nobody claims', () => {
  const { slots } = harness();
  slots.register('link.chip', 'jira', { id: 'jira', chip: (l) => (l.type === 'jira' ? { label: l.key, href: 'https://j/' + l.key } : null) });
  assert.deepEqual(slots.linkChip({ type: 'jira', key: 'ENT-1' }, {}, {}), { key: 'jira:jira', label: 'ENT-1', href: 'https://j/ENT-1', icon: '' });
  assert.equal(slots.linkChip({ type: 'other' }, {}, {}), null);
  assert.deepEqual(slots.chipContributions().map((c) => c.key), ['jira:jira']);
  assert.throws(() => slots.register('link.chip', 'x', { id: 'bad', mount() {} }), /no chip function/);
});

test('linkChip drops a throwing contribution and skips an answer with no label', () => {
  const { slots, errors } = harness();
  slots.register('link.chip', 'a', { id: 'boom', chip: () => { throw new Error('x'); } });
  slots.register('link.chip', 'b', { id: 'blank', chip: () => ({ label: '' }) });
  assert.equal(slots.linkChip({ type: 't' }, {}, {}), null);
  assert.equal(errors.length, 2);
  slots.linkChip({ type: 't' }, {}, {});
  assert.equal(errors.length, 3, 'the throwing one is gone; only the blank one reports again');
});

test('safeChipIcon keeps a plain path-only svg and refuses anything that could carry script', () => {
  const ok = '<svg class="icon" viewBox="0 0 24 24" fill="#2684FF"><path d="M1 1h2"/></svg>';
  assert.equal(safeChipIcon(ok), ok);
  for (const bad of ['<svg onload="x()"><path d="M1"/></svg>', '<svg><script>x()</script></svg>', '<svg><path d="M1" fill="url(#a)"/></svg>', '<img src=x>', '', null, 5]) {
    assert.equal(safeChipIcon(bad), '', String(bad));
  }
});

test('openTask hands a task id to the base api and returns its answer', () => {
  const opened = [];
  const h = harness();
  let api = null;
  h.slots.register('task.action', 'fake', { id: 't', items: (task, g, a) => { api = a; return []; } });
  h.slots.taskMenuItems({ id: 't1', name: 'T', adhoc: false }, {}, { openTask: (id) => { opened.push(id); return id === 't1'; } });
  assert.equal(api.openTask('t1'), true);
  assert.equal(api.openTask('gone'), false);
  assert.equal(api.openTask(''), false);
  assert.equal(api.openTask({ id: 't1' }), false);
  assert.deepEqual(opened, ['t1', 'gone']);
  assert.equal(h.errors.length, 2);
  assert.match(h.errors[0], /\[ext:fake\] openTask refused: expected a task id, got ""/);
});

// ── api.keys.bind (1.26.0) ──
test('api.keys.bind registers a declared combo+scope under the extension, refuses an undeclared one, and unbinds on removal', async () => {
  const { createKeybindings } = await import('./keybindings.js');
  const keys = createKeybindings({ mac: true });
  const { slots, errors } = harness({
    keys,
    keybindingsFor: (id) => (id === 'ql' ? [{ combo: 'mod+shift+l', scope: 'dispatch' }] : []),
    labelFor: (id) => (id === 'ql' ? 'Quick launch' : id),
  });
  const api = slots.forExtension('ql').api;
  let ran = 0;
  const off = api.keys.bind({ combo: 'cmd+shift+l', scope: 'dispatch', run: () => { ran += 1; }, description: 'Launch' });
  // Declared as mod+…, bound as cmd+… — not the same combo, so refused.
  assert.match(errors.at(-1), /keys\.bind refused: "cmd\+shift\+l" \(dispatch\) is not in this extension's manifest keybindings \(mod\+shift\+l \(dispatch\)\)/);
  assert.equal(typeof off, 'function');
  api.keys.bind({ combo: 'mod+shift+l', scope: 'global', run: () => {} });
  assert.match(errors.at(-1), /not in this extension's manifest keybindings/);
  api.keys.bind({ combo: 'mod+shift+l', scope: 'dispatch', run: () => { ran += 1; }, description: 'Launch' });
  assert.deepEqual(keys.describe(), [{ group: 'Quick launch', owner: 'ql', rows: [{ keys: '⇧⌘L', description: 'Launch' }] }]);
  keys.configure({ isDispatchOpen: () => true });
  const e = { key: 'L', metaKey: true, shiftKey: true, preventDefault() {}, stopPropagation() {} };
  assert.equal(keys.dispatch(e), true);
  assert.equal(ran, 1);
  slots.removeExtension('ql');
  assert.deepEqual(keys.describe(), []);
  assert.equal(keys.dispatch(e), false);
});

test('api.keys.bind with no registry reports instead of throwing', () => {
  const { slots, errors } = harness({ keybindingsFor: () => [{ combo: 'ctrl+k', scope: 'global' }] });
  const off = slots.forExtension('x').api.keys.bind({ combo: 'ctrl+k', scope: 'global', run: () => {} });
  assert.equal(typeof off, 'function');
  assert.match(errors.at(-1), /no keybinding registry/);
});

test('notification cues reach enabled contributors and stop on removal', async () => {
  const { slots, errors } = harness();
  const received = [];
  const api = { source: 'board' };
  slots.forExtension('sound', api).register('notification.cue', {
    id: 'sound', cue: (kind, bound) => received.push([kind, bound.source]),
  });
  slots.notificationCue('finished', api);
  assert.deepEqual(received, [['finished', 'board']]);
  slots.register('notification.cue', 'broken', { id: 'throw', cue() { throw Error('broken'); } });
  slots.register('notification.cue', 'rejected', { id: 'reject', cue() { return Promise.reject(Error('blocked')); } });
  slots.notificationCue('needs-you', api);
  await new Promise(setImmediate);
  assert.deepEqual(received[1], ['needs-you', 'board']);
  assert.equal(errors.length, 2);
  slots.removeExtension('sound');
  slots.notificationCue('finished', api);
  assert.equal(received.length, 2);
});

test('session.inputGate answers the first gate, skips working sessions and drops a throwing gate', () => {
  const { slots, errors } = harness();
  const api = { source: 'board' };
  assert.throws(() => slots.register('session.inputGate', 'x', { id: 'g' }), /no gate function/);
  slots.register('session.inputGate', 'quiet', { id: 'none', gate: () => null });
  slots.register('session.inputGate', 'bad', { id: 'noreason', gate: () => ({ label: 'x' }) });
  const seen = [];
  slots.forExtension('lock', api).register('session.inputGate', {
    id: 'cold', gate: (s, graph, bound) => { seen.push([s.sessionId, graph.n, bound.source]); return s.cold ? { reason: '  Cache expired  ', label: 'Locked' } : null; },
  });
  slots.register('session.inputGate', 'later', { id: 'second', gate: () => ({ reason: 'never asked' }) });
  assert.deepEqual(slots.inputGate({ sessionId: 'a', status: 'idle', cold: true }, { n: 1 }, api), { key: 'lock:cold', reason: 'Cache expired', label: 'Locked' });
  assert.deepEqual(seen, [['a', 1, 'board']]);
  assert.match(errors.at(-1), /bad\] noreason returned an input gate without a reason/);
  // A working session is never locked, whatever an extension says.
  assert.equal(slots.inputGate({ sessionId: 'a', status: 'working', cold: true }, {}, api), null);
  assert.equal(seen.length, 1);
  slots.register('session.inputGate', 'boom', { id: 'throw', gate() { throw Error('boom'); } });
  slots.removeExtension('lock');
  slots.removeExtension('later');
  assert.equal(slots.inputGate({ sessionId: 'a', status: 'idle' }, {}, api), null);
  assert.match(errors.at(-1), /boom\] throw gate failed — contribution removed/);
  assert.deepEqual(slots.contributions('session.inputGate').map((c) => c.id), ['none', 'noreason']);
});

test('api.refreshInputGates and removing a gate both ask the board to re-evaluate', () => {
  let asked = 0;
  const { slots } = harness({ onInputGatesChanged: () => { asked++; } });
  const api = slots.forExtension('lock').api;
  api.refreshInputGates();
  assert.equal(asked, 1);
  slots.removeExtension('lock'); // no gate registered: nothing to unlock
  assert.equal(asked, 1);
  slots.forExtension('lock').register('session.inputGate', { id: 'g', gate: () => null });
  slots.removeExtension('lock');
  assert.equal(asked, 2);
});

test('connection listeners refresh extension state on reconnect and disappear on disable', () => {
  const { slots } = harness();
  let refreshed = 0;
  slots.forExtension('sounds').api.onConnect(() => refreshed++);
  slots.connected(); slots.connected();
  assert.equal(refreshed, 2);
  slots.removeExtension('sounds');
  slots.connected();
  assert.equal(refreshed, 2);
});

test('api.earlyAdopter is absent without a declared branch; branch and enabled() read live, set(on) forces the id', async () => {
  const h = harness();
  let facts = null;
  const sent = [];
  const base = { earlyAdopterFor: (id) => (id === 'a' ? facts : null), setEarlyAdopter: async (id, on) => { sent.push([id, on]); return on; } };
  const api = h.slots.forExtension('a', base).api;
  assert.equal(api.earlyAdopter, undefined);
  facts = { branch: 'next', enabled: false };
  const ea = api.earlyAdopter;
  assert.equal(ea.branch, 'next');
  assert.equal(ea.enabled(), false);
  assert.equal(api.earlyAdopter, ea, 'built once, so it compares by identity');
  facts = { branch: 'next', enabled: true };
  assert.equal(ea.enabled(), true);
  assert.equal(await ea.set(true), true);
  assert.deepEqual(sent, [['a', true]]);
  await assert.rejects(ea.set('yes'), /needs true or false/);
  assert.equal(h.slots.forExtension('b', base).api.earlyAdopter, undefined, 'another extension sees only its own');
});

test('api.themeButtonHtml hands the injected picker button through', () => {
  const calls = [];
  const api = harness({ themeButtonHtml: (style, opts) => { calls.push([style, opts]); return '<button>'; } }).slots.forExtension('a', {}).api;
  assert.equal(api.themeButtonHtml({ id: 'sky' }, { active: true }), '<button>');
  assert.deepEqual(calls, [[{ id: 'sky' }, { active: true }]]);
  assert.equal(harness().slots.forExtension('a', {}).api.themeButtonHtml({ id: 'sky' }), '');
});

test('api.onThemeChange hears themeChanged until unsubscribed or the extension is removed', () => {
  const h = harness();
  const api = h.slots.forExtension('a', {}).api;
  const seen = [];
  const off = api.onThemeChange((t) => { seen.push(t); throw new Error('listener bug'); });
  h.slots.themeChanged({ id: 'light', base: 'light' });
  h.slots.themeChanged({ id: 'sky', base: 'weird' });
  assert.deepEqual(seen, [{ id: 'light', base: 'light' }, { id: 'sky', base: 'dark' }]);
  assert.equal(h.errors.filter((e) => /onThemeChange listener failed/.test(e)).length, 2, 'a throwing listener is reported, not fatal');
  off();
  h.slots.themeChanged({ id: 'dark', base: 'dark' });
  assert.equal(seen.length, 2);
  h.slots.forExtension('b', {}).api.onThemeChange((t) => seen.push(t));
  h.slots.removeExtension('b');
  h.slots.themeChanged({ id: 'dark', base: 'dark' });
  assert.equal(seen.length, 2);
  assert.equal(typeof api.onThemeChange('nope'), 'function');
});


test('register refuses a dispatch field with a non-function validate', () => {
  const { slots } = dispatchHarness();
  assert.throws(() => slots.register('dispatch.field', 'x', { id: 'bad', at: 'top', mount() {}, validate: true }), /validate must be a function/);
});

test('validateDispatch returns the first meaningful string in registration order with its mounted element and context', () => {
  const { document, slots } = dispatchHarness();
  const seen = [];
  for (const [id, at, answer] of [['blank', 'top', '  '], ['non-string', 'top', 7], ['first', 'model', 'blocked'], ['later', 'top', 'later']]) {
    slots.register('dispatch.field', id, { id, at, mount() {}, validate(el, ctx) { seen.push([id, el.dataset.ext, ctx]); return answer; } });
  }
  slots.syncHosts('dispatch.field', [{ host: document.make(), at: 'top' }, { host: document.make(), at: 'model' }]);
  const ctx = { draft: { runtime: 'local' } };
  assert.equal(slots.validateDispatch(ctx), 'blocked');
  assert.deepEqual(seen, [['blank', 'blank', ctx], ['non-string', 'non-string', ctx], ['first', 'first', ctx]]);
});

test('validateDispatch ignores unmounted fields and fields without validation', () => {
  const { document, slots } = dispatchHarness();
  slots.register('dispatch.field', 'x', { id: 'unmounted', at: 'model', mount() {}, validate() { throw new Error('must not run'); } });
  slots.register('dispatch.field', 'y', { id: 'plain', at: 'top', mount() {} });
  slots.register('dispatch.field', 'y', { id: 'allowed', at: 'top', mount() {}, validate: () => null });
  slots.syncHosts('dispatch.field', [{ host: document.make(), at: 'top' }]);
  assert.equal(slots.validateDispatch({}), null);
  assert.equal(slots.contributions('dispatch.field').length, 3);
});

test('a throwing validator is reported and removed with its field veto, then validation continues', () => {
  const { document, slots, errors } = dispatchHarness({ a: ['effort'] });
  slots.register('dispatch.field', 'a', { id: 'broken', at: 'top', hides: ['effort'], mount() {}, validate() { throw new Error('boom'); } });
  slots.register('dispatch.field', 'b', { id: 'blocker', at: 'model', mount() {}, validate: () => 'blocked after crash' });
  const top = document.make();
  slots.syncHosts('dispatch.field', [{ host: top, at: 'top' }, { host: document.make(), at: 'model' }]);
  assert.deepEqual(slots.hiddenDispatchFields(), ['effort']);
  assert.equal(slots.validateDispatch({}), 'blocked after crash');
  assert.match(errors.join('\n'), /validate failed — contribution removed/);
  assert.deepEqual(slots.contributions('dispatch.field').map((c) => c.id), ['blocker']);
  assert.deepEqual(slots.hiddenDispatchFields(), []);
  assert.equal(top.children.length, 0);
});

test('hosted dispatch fields keep independent state, read, validate, restore saved slices and unmount', () => {
  const { document, slots, errors } = harness();
  const opens = [];
  const unmounted = [];
  slots.register('dispatch.field', 'context', {
    id: 'choice', at: 'model',
    mount(el, api, ctx) { el.value = 'board'; el.ctx = ctx; el.owner = api.storage; },
    open(el, ctx) { opens.push(ctx); el.value = ctx.saved?.selection || el.value; },
    ext: (el) => ({ selection: el.value }),
    fields: (el) => ({ effort: el.value, model: undefined }),
    validate: (el) => el.value === 'bad' ? 'selection unavailable' : null,
    update(el, ctx, graph) { el.updated = [ctx, graph]; },
    hides() { throw new Error('host must ignore hides'); },
    unmount(el) { unmounted.push(el); },
  });
  const board = document.make();
  slots.syncHosts('dispatch.field', [{ host: board, at: 'model' }]);
  const root = document.make();
  const baseApi = { agents: () => [{ id: 'codex' }] };
  const ctx = { mode: 'job', draft: { agent: 'codex' } };
  const handle = slots.forExtension('launcher', baseApi).api.dispatchFields.mount(root, ctx, {
    saved: { context: { selection: 'saved' }, other: { private: true } },
  });
  assert.deepEqual(root.children[0].ctx, { ...ctx, agents: [{ id: 'codex' }] });
  assert.deepEqual(opens[0].saved, { selection: 'saved' });
  opens[0].saved.selection = 'mutated';
  assert.deepEqual(handle.read(), { effort: 'saved', ext: { context: { selection: 'saved' } } });
  assert.deepEqual(slots.dispatchFields(ctx), { effort: 'board', ext: { context: { selection: 'board' } } });
  assert.equal(handle.validate(), null);
  root.children[0].value = 'bad';
  assert.equal(handle.validate(), 'selection unavailable');
  assert.equal(slots.validateDispatch(ctx), null);
  const graph = { revision: 2 };
  handle.update({ ...ctx, draft: { agent: 'claude' } }, graph);
  assert.deepEqual(root.children[0].updated, [{ mode: 'job', draft: { agent: 'claude' }, agents: [{ id: 'codex' }] }, graph]);
  slots.syncHosts('dispatch.field', [{ host: board, at: 'model' }]);
  slots.update('dispatch.field', { mode: 'launch' }, { revision: 3 });
  assert.equal(root.children.length, 1);
  assert.equal(root.children[0].updated[0].mode, 'job');
  handle.unmount();
  handle.unmount();
  assert.equal(root.children.length, 0);
  assert.deepEqual(handle.read(), {});
  assert.equal(handle.validate(), null);
  assert.equal(unmounted.length, 1);
  assert.equal(board.children.length, 1);
  assert.deepEqual(errors, []);
});

test('hosted fields mount in anchor order, merge payloads, validate first message and exclude later registrations', () => {
  const { document, slots, errors } = harness();
  const order = [];
  for (const [id, at, answer] of [['last', 'advanced', 'last block'], ['first', 'top', ''], ['middle', 'model', 'first block']]) {
    slots.register('dispatch.field', 'context', {
      id, at, mount() { order.push(id); },
      ext: () => ({ [id]: true }),
      fields: () => ({ effort: id, model: undefined }),
      validate: () => answer,
    });
  }
  const h = slots.forExtension('launcher').api.dispatchFields.mount(document.make(), { mode: 'job' });
  assert.deepEqual(order, ['first', 'middle', 'last']);
  assert.deepEqual(h.read(), { effort: 'middle', ext: { context: { last: true, first: true, middle: true } } });
  assert.equal(h.validate(), 'last block');
  assert.equal(errors.length, 2);
  slots.register('dispatch.field', 'late', { id: 'late', at: 'top', mount() {}, fields: () => ({ late: true }) });
  assert.equal(h.read().late, undefined);
});

for (const phase of ['mount', 'open', 'update', 'fields', 'ext', 'validate']) {
  test(`a throwing hosted ${phase} removes the contribution from every host`, () => {
    const { document, slots, errors } = harness();
    let broken = false;
    slots.register('dispatch.field', 'context', {
      id: 'choice', at: 'model', mount() {},
      [phase]() { if (broken) throw new Error('broken field'); },
    });
    const board = document.make();
    slots.syncHosts('dispatch.field', [{ host: board, at: 'model' }]);
    const api = slots.forExtension('launcher').api;
    const one = document.make();
    const first = api.dispatchFields.mount(one, { mode: 'job' });
    broken = true;
    const two = document.make();
    const second = api.dispatchFields.mount(two, { mode: 'job' });
    if (phase === 'update') second.update({ mode: 'job' }, {});
    if (phase === 'fields' || phase === 'ext') second.read();
    if (phase === 'validate') second.validate();
    assert.deepEqual(slots.contributions('dispatch.field'), []);
    assert.equal(board.children.length + one.children.length + two.children.length, 0);
    assert.deepEqual(first.read(), {});
    assert.match(errors[0], new RegExp(`${phase} failed`));
  });
}

test('removing the hosting extension tears down its dispatch handles', () => {
  const { document, slots } = harness();
  slots.register('dispatch.field', 'context', { id: 'choice', at: 'model', mount() {}, ext: () => ({ choice: true }) });
  const root = document.make();
  const h = slots.forExtension('launcher').api.dispatchFields.mount(root, { mode: 'job' });
  slots.removeExtension('launcher');
  assert.equal(root.children.length, 0);
  assert.deepEqual(h.read(), {});
  assert.equal(slots.contributions('dispatch.field').length, 1);
});

test('hosted payload and validation use the board registration order across anchors', () => {
  const { document, slots } = harness();
  for (const [id, at] of [['advanced', 'advanced'], ['top', 'top']]) {
    slots.register('dispatch.field', id, { id, at, mount() {}, fields: () => ({ effort: id }), validate: () => `${id} block` });
  }
  slots.syncHosts('dispatch.field', [{ host: document.make(), at: 'top' }, { host: document.make(), at: 'advanced' }]);
  const h = slots.forExtension('launcher').api.dispatchFields.mount(document.make(), { mode: 'job' });
  assert.deepEqual(h.read(), slots.dispatchFields({ mode: 'launch' }));
  assert.equal(h.validate(), slots.validateDispatch({ mode: 'launch' }));
});

test('board.tray owns one persistent mount and reports collisions once', () => {
  const { document, slots, errors } = harness();
  const log = [];
  for (const ext of ['first', 'second']) slots.register('board.tray', ext, {
    id: 'tray', mount: () => log.push(ext), unmount: () => log.push(`off:${ext}`),
  });
  const host = document.make();
  assert.equal(slots.syncTray(host, {}, { tasks: [], minimisedIds: [] }, {}), true);
  slots.syncTray(host, {}, { tasks: [], minimisedIds: [] }, {});
  assert.deepEqual(log, ['first']);
  assert.equal(host.children.length, 1);
  assert.equal(errors.length, 1);
  slots.removeExtension('first');
  slots.syncTray(host, {}, { tasks: [], minimisedIds: [] }, {});
  assert.deepEqual(log, ['first', 'off:first', 'second']);
  slots.removeExtension('second');
  assert.equal(host.children.length, 0);
  assert.equal(slots.syncTray(host, {}, { tasks: [], minimisedIds: [] }, {}), false);
});

test('board.tray receives ordered task and minimised snapshots on every core view change', () => {
  const { document, slots } = harness();
  const seen = [];
  slots.register('board.tray', 'owner', { id: 'tray', mount() {}, update(el, ctx) {
    seen.push(structuredClone(ctx));
    ctx.tasks[0].name = 'changed'; ctx.minimisedIds.push('wrong');
  } });
  const host = document.make();
  const tasks = [{ id: 'b', name: 'Beta', adhoc: false }, { id: '__adhoc__', name: 'Unassigned', adhoc: true }, { id: 'a', name: 'Alpha', adhoc: false }];
  const ctx = { tasks, minimisedIds: ['a'] };
  slots.syncTray(host, {}, ctx, {});
  slots.syncTray(host, {}, { tasks, minimisedIds: ['b', 'a'] }, {});
  assert.deepEqual(seen.map((x) => x.tasks.map((t) => t.id)), [['b', '__adhoc__', 'a'], ['b', '__adhoc__', 'a']]);
  assert.deepEqual(seen.map((x) => x.minimisedIds), [['a'], ['b', 'a']]);
  assert.equal(tasks[0].name, 'Beta');
  assert.deepEqual(ctx.minimisedIds, ['a']);
});

for (const phase of ['mount', 'update']) test(`board.tray ${phase} failure cleans up and promotes the next owner`, () => {
  const { document, slots } = harness();
  let cleanups = 0;
  slots.register('board.tray', 'bad', { id: 'tray', mount() {}, [phase]() { throw Error('broken'); }, unmount() { cleanups++; } });
  slots.register('board.tray', 'good', { id: 'tray', mount() {} });
  const host = document.make();
  assert.equal(slots.syncTray(host, {}, { tasks: [], minimisedIds: [] }, {}), true);
  assert.equal(cleanups, 1);
  assert.equal(host.children[0].dataset.ext, 'good');
  slots.removeExtension('good');
  assert.equal(slots.syncTray(host, {}, { tasks: [], minimisedIds: [] }, {}), false);
});

test('only the mounted tray owner replaces Minimise, including Unassigned; failures restore core', () => {
  const { document, slots, errors } = harness();
  const calls = [];
  for (const ext of ['first', 'second']) slots.register('board.tray', ext, {
    id: 'tray', mount() {}, minimiseItem(task, graph, api) {
      return { label: 'Manage profiles…', run: () => calls.push([ext, task.id]) };
    },
  });
  assert.equal(slots.trayMinimiseItem({ id: 'a' }, {}, {}), null);
  slots.syncTray(document.make(), {}, { tasks: [], minimisedIds: [] }, {});
  slots.trayMinimiseItem({ id: '__adhoc__', adhoc: true }, {}, {}).run();
  assert.deepEqual(calls, [['first', '__adhoc__']]);
  slots.removeExtension('first');
  assert.equal(slots.trayMinimiseItem({ id: 'a' }, {}, {}), null);
  slots.removeExtension('second');
  slots.register('board.tray', 'broken', { id: 'tray', mount() {}, minimiseItem() { throw Error('broken'); } });
  const host = document.make();
  slots.syncTray(host, {}, { tasks: [], minimisedIds: [] }, {});
  assert.equal(slots.trayMinimiseItem({ id: 'a' }, {}, {}), null);
  assert.equal(host.children.length, 0);
  assert.ok(errors.some((x) => x.includes('minimiseItem')));
});

test('setMinimisedTasks validates the complete input before forwarding a snapshot', () => {
  const { slots } = harness();
  const applied = [];
  const api = slots.forExtension('example', { setMinimisedTasks(ids) { applied.push(ids); return ids.length === 0; } }).api;
  for (const ids of [null, 'a', new Set(['a']), ['a', 2], ['']]) assert.equal(api.setMinimisedTasks(ids), false);
  assert.deepEqual(applied, []);
  const ids = ['a'];
  assert.equal(api.setMinimisedTasks(ids), false);
  ids.push('b');
  assert.deepEqual(applied, [['a']]);
  assert.equal(api.setMinimisedTasks([]), true);
});

test('only the mounted tray owner adds a background action, without a task target', () => {
  const { document, slots } = harness();
  const graph = { tasks: [] }, calls = [];
  for (const ext of ['first', 'second']) slots.register('board.tray', ext, {
    id: 'tray', mount() {}, backgroundItem(...args) {
      calls.push([ext, ...args]);
      return { label: 'Manage profiles…', run: () => ext };
    },
  });
  assert.equal(slots.trayBackgroundItem(graph, {}), null);
  const host = document.make();
  slots.syncTray(host, {}, { tasks: [], minimisedIds: [] }, graph);
  assert.equal(slots.trayBackgroundItem(graph, {}).run(), 'first');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].length, 3);
  assert.equal(calls[0][1], graph);
  assert.equal(typeof calls[0][2].setMinimisedTasks, 'function');
  slots.removeExtension('first');
  assert.equal(slots.trayBackgroundItem(graph, {}), null);
  slots.syncTray(host, {}, { tasks: [], minimisedIds: [] }, graph);
  assert.equal(slots.trayBackgroundItem(graph, {}).run(), 'second');
  slots.removeExtension('second');
  assert.equal(slots.trayBackgroundItem(graph, {}), null);
});

for (const failure of ['throw', 'malformed']) test(`tray background ${failure} restores core and cleans up`, () => {
  const { document, slots, errors } = harness();
  let cleanup = 0, renders = 0;
  slots.register('board.tray', 'owner', {
    id: 'tray', mount() {}, unmount() { cleanup++; }, backgroundItem() {
      if (failure === 'throw') throw Error('broken');
      return { label: 'Missing run' };
    },
  });
  const host = document.make();
  slots.syncTray(host, {}, { tasks: [], minimisedIds: [] }, {});
  assert.equal(slots.trayBackgroundItem({}, { requestBoardRender() { renders++; } }), null);
  assert.equal(cleanup, 1);
  assert.equal(renders, 1);
  assert.equal(host.children.length, 0);
  assert.ok(errors.some((x) => x.includes('backgroundItem')));
});

test('tray background callback is optional, validated and catches action failures', () => {
  const { document, slots, errors } = harness();
  assert.throws(() => slots.register('board.tray', 'invalid', { id: 'tray', mount() {}, backgroundItem: true }), /backgroundItem/);
  slots.register('board.tray', 'owner', { id: 'tray', mount() {} });
  const host = document.make();
  slots.syncTray(host, {}, { tasks: [], minimisedIds: [] }, {});
  assert.equal(slots.trayBackgroundItem({}, {}), null);
  slots.removeExtension('owner');
  slots.register('board.tray', 'owner', { id: 'tray', mount() {}, backgroundItem: () => ({ label: 'Manage', run() { throw Error('broken'); } }) });
  slots.syncTray(host, {}, { tasks: [], minimisedIds: [] }, {});
  assert.doesNotThrow(() => slots.trayBackgroundItem({}, {}).run());
  assert.equal(host.children.length, 1);
  assert.ok(errors.some((x) => x.includes('backgroundItem')));
});

// A stand-in for app.js's board-targets.js and rail-buttons.js, recording calls.
function fakeBoard() {
  const calls = [];
  const subs = { targets: new Set(), front: new Set() };
  const board = {
    list: () => [{ key: 'session:s1', kind: 'session', label: 'one', where: 'board', primary: false, rect: { x: 0, y: 0, width: 9, height: 9 } }],
    press: (key) => { calls.push(['press', key]); return key === 'session:s1'; },
    front: () => ({ view: 'grid', ext: null, dialog: null, menu: false, session: null }),
    onTargets: (fn) => { subs.targets.add(fn); return () => subs.targets.delete(fn); },
    onFront: (fn) => { subs.front.add(fn); return () => subs.front.delete(fn); },
    setBadges: (extId, map) => calls.push(['badges', extId, map]),
  };
  const railButtons = { add: (extId, opts) => { calls.push(['rail', extId, opts.id]); return { update() {}, remove() {} }; } };
  return { board, railButtons, calls, subs };
}

test('targets: list and onChange pass through; press needs board:press and a key', () => {
  const h = harness({ requiresFor: (id) => (id === 'p' ? ['board:press'] : []) });
  const f = fakeBoard();
  const p = h.slots.forExtension('p', f).api;
  const q = h.slots.forExtension('q', f).api;
  assert.equal(p.targets.list()[0].key, 'session:s1');
  assert.equal(p.board, undefined, 'the raw board is not on the api');
  assert.equal(p.railButtons, undefined);
  assert.equal(p.targets.press('session:s1'), true);
  assert.equal(p.targets.press('nope'), false);
  assert.equal(p.targets.press(''), false);
  assert.equal(q.targets.press('session:s1'), false, 'no capability, no press');
  assert.deepEqual(f.calls.filter((c) => c[0] === 'press').map((c) => c[1]), ['session:s1', 'nope']);
  assert.ok(h.errors.some((e) => /targets\.press refused: needs the board:press capability/.test(e)));
  const heard = [];
  p.targets.onChange((list) => heard.push(list.length));
  for (const fn of f.subs.targets) fn([1, 2]);
  assert.deepEqual(heard, [2]);
  q.targets.onChange(() => { throw new Error('boom'); });
  for (const fn of f.subs.targets) fn([]);
  assert.ok(h.errors.some((e) => /\[ext:q\] targets\.onChange listener failed/.test(e)), 'a throwing listener is reported under its extension');
});

test('targets.badges is bound to the caller and refuses a non-object', () => {
  const h = harness();
  const f = fakeBoard();
  const a = h.slots.forExtension('a', f).api;
  a.targets.badges({ 'session:s1': 'blue' });
  a.targets.badges();
  a.targets.badges(['x']);
  assert.deepEqual(f.calls.filter((c) => c[0] === 'badges'), [['badges', 'a', { 'session:s1': 'blue' }], ['badges', 'a', {}]]);
  assert.ok(h.errors.some((e) => /targets\.badges needs an object/.test(e)));
});

test('front() is a copy, and its and targets\' subscriptions die with the extension', () => {
  const h = harness();
  const f = fakeBoard();
  const a = h.slots.forExtension('a', f).api;
  const got = a.front();
  assert.deepEqual(got, { view: 'grid', ext: null, dialog: null, menu: false, session: null });
  got.view = 'x';
  assert.equal(a.front().view, 'grid');
  a.front.onChange(() => {});
  const off = a.targets.onChange(() => {});
  a.targets.onChange(() => {});
  assert.equal(f.subs.front.size, 1);
  assert.equal(f.subs.targets.size, 2);
  off();
  assert.equal(f.subs.targets.size, 1);
  h.slots.removeExtension('a');
  assert.equal(f.subs.front.size, 0);
  assert.equal(f.subs.targets.size, 0);
  assert.equal(h.slots.forExtension('b', {}).api.front(), null, 'an older base api has no front');
  assert.deepEqual(h.slots.forExtension('b', {}).api.targets.list(), []);
});

test('rail.button hands the caller\'s id and options to the board', () => {
  const h = harness();
  const f = fakeBoard();
  const a = h.slots.forExtension('a', f).api;
  const handle = a.rail.button({ id: 'mic', label: 'Voice', onPress() {} });
  assert.equal(typeof handle.update, 'function');
  assert.deepEqual(f.calls.filter((c) => c[0] === 'rail'), [['rail', 'a', 'mic']]);
  assert.equal(h.slots.forExtension('b', {}).api.rail.button({ id: 'x' }), null);
});

test('sessionPanel: view and scroll pass through; type needs session:type and is bound to no raw panel', () => {
  const h = harness({ requiresFor: (id) => (id === 'p' ? ['session:type'] : []) });
  const calls = [];
  const sessionPanel = {
    view: () => 'terminal',
    scroll: (how) => { calls.push(['scroll', how]); return how === 'top' ? { ok: true, view: 'terminal', moved: true } : { ok: false, reason: how ? 'no-panel' : 'bad-scroll' }; },
    type: (text, opts) => { calls.push(['type', text, opts]); return text === 'locked' ? { ok: false, reason: 'gated' } : { ok: true, view: 'terminal', submitted: opts.submit }; },
  };
  const p = h.slots.forExtension('p', { sessionPanel }).api;
  const q = h.slots.forExtension('q', { sessionPanel }).api;
  assert.equal(p.sessionPanel.view(), 'terminal');
  assert.deepEqual(p.sessionPanel.scroll('top'), { ok: true, view: 'terminal', moved: true });
  assert.deepEqual(q.sessionPanel.scroll('page-up'), { ok: false, reason: 'no-panel' }, 'scrolling needs no capability');
  assert.deepEqual(p.sessionPanel.type('hi', { submit: true }), { ok: true, view: 'terminal', submitted: true });
  assert.deepEqual(p.sessionPanel.type('hi', { submit: 'yes' }).submitted, false, 'only a true submit submits');
  assert.deepEqual(p.sessionPanel.type('locked'), { ok: false, reason: 'gated' });
  assert.deepEqual(q.sessionPanel.type('hi'), { ok: false, reason: 'capability' });
  assert.deepEqual(p.sessionPanel.type('hi', 'submit'), { ok: false, reason: 'bad-options' });
  assert.equal(calls.filter((c) => c[0] === 'type').length, 3, 'refusals never reach the panel');
  assert.ok(h.errors.some((e) => /\[ext:q\] sessionPanel\.type refused: needs the session:type capability/.test(e)));
  assert.ok(!h.errors.some((e) => /gated|no-panel/.test(e)), 'an ordinary state is answered, not reported');
  p.sessionPanel.scroll();
  assert.ok(h.errors.some((e) => /sessionPanel\.scroll refused: bad-scroll/.test(e)));
  assert.equal(p.sessionPanel, p.sessionPanel, 'one frozen object');
  assert.equal(p.sessionPanel.raw, undefined);
  const old = h.slots.forExtension('old', {}).api;
  assert.equal(old.sessionPanel.view(), null, 'an older base api has no panel');
  assert.deepEqual(old.sessionPanel.scroll('top'), { ok: false, reason: 'no-panel' });
});

test('api.state reads only this extension\'s own ext.<id> state, as a frozen copy, and onState hears it change', () => {
  const { slots, errors } = harness();
  const api = slots.forExtension('todos').api;
  assert.equal(api.state(), null, 'null before the first state frame');
  const heard = [];
  const off = api.onState((s) => heard.push(s));
  const live = { todos: { items: [1] } };
  slots.setExtState({ todos: live, other: { secret: 1 } });
  const got = api.state();
  assert.deepEqual(got, live);
  assert.ok(Object.isFrozen(got) && Object.isFrozen(got.todos.items));
  assert.notEqual(got, live, 'a copy, so a caller cannot write into board state');
  assert.equal(api.state(), got, 'the same copy until the next frame');
  slots.setExtState({ todos: live, other: { secret: 2 } });
  assert.equal(heard.length, 1, 'another extension\'s change is not heard');
  slots.setExtState({ todos: { todos: { items: [1, 2] } } });
  assert.deepEqual(heard.at(-1), { todos: { items: [1, 2] } });
  off();
  slots.setExtState({});
  assert.equal(heard.length, 2);
  assert.equal(api.onState('x')(), undefined);
  assert.match(errors.join('\n'), /onState needs a function/);
});

test('api.act runs ext.<own id>.<name> through the base api and resolves with the result frame', async () => {
  const calls = [];
  const { slots } = harness();
  const baseApi = { act: async (extId, name, opts) => { calls.push([extId, name, opts]); return { ok: true, data: { n: 1 }, error: null }; } };
  const api = slots.forExtension('todos', baseApi).api;
  assert.deepEqual(await api.act('todo-add', { text: 'x' }, { session: 's1' }), { ok: true, data: { n: 1 }, error: null });
  assert.deepEqual(calls, [['todos', 'todo-add', { session: 's1', args: { text: 'x' } }]]);
  assert.equal((await api.act('')).error.code, 'invalid');
  assert.equal((await api.act('x', [1])).error.code, 'invalid');
  const bare = harness().slots.forExtension('todos', {}).api;
  assert.equal((await bare.act('x')).error.code, 'unsupported');
  const throwing = harness().slots.forExtension('todos', { act: async () => { throw new Error('gone'); } }).api;
  assert.deepEqual(await throwing.act('x'), { ok: false, data: null, error: { code: 'failed', message: 'gone' } });
});

test('api.decks lists each deck reporting this extension, state({ deck }) reads that deck\'s copy, and act({ deck }) goes to that deck alone', async () => {
  const calls = [];
  const { slots, errors } = harness();
  const baseApi = {
    act: async () => { throw new Error('a deck call must not be routed by session'); },
    actOnDeck: async (deckId, extId, name, opts) => { calls.push([deckId, extId, name, opts]); return { ok: true, data: { deckId }, error: null }; },
  };
  const api = slots.forExtension('probe', baseApi).api;
  assert.equal(api.actOnDeck, undefined, 'the deck-bound base call is not a member');
  assert.deepEqual(api.decks(), [], 'no decks before the board has heard from one');
  const heard = [];
  const off = api.decks.onChange((list) => heard.push(list.map((d) => [d.deckId, d.status])));
  const rows = [
    { deckId: 'deck-a', name: 'A', colour: null, own: true, status: 'ready', boardApi: '^1.81.0', state: { count: 1 } },
    { deckId: 'deck-b', name: 'B', colour: '#3fae6a', own: false, status: 'ready', boardApi: '^1.81.0', state: { count: 5 } },
    { deckId: 'deck-c', name: 'C', colour: null, own: false, status: 'incompatible', boardApi: '^1.76.0', state: null },
  ];
  slots.setExtDecks(new Map([['probe', rows], ['other', [{ deckId: 'deck-a', status: 'ready', state: { secret: 1 } }]]]));
  const list = api.decks();
  assert.deepEqual(list.map((d) => [d.deckId, d.status, d.own]), [['deck-a', 'ready', true], ['deck-b', 'ready', false], ['deck-c', 'incompatible', false]]);
  assert.ok(Object.isFrozen(list) && Object.isFrozen(list[0]));
  assert.equal(list[0].state, undefined, 'state is read through api.state({ deck })');
  assert.deepEqual(heard, [[['deck-a', 'ready'], ['deck-b', 'ready'], ['deck-c', 'incompatible']]]);
  assert.deepEqual(api.state({ deck: 'deck-b' }), { count: 5 });
  assert.ok(Object.isFrozen(api.state({ deck: 'deck-b' })));
  assert.equal(api.state({ deck: 'deck-b' }), api.state({ deck: 'deck-b' }), 'the same copy until that deck\'s state moves');
  assert.equal(api.state({ deck: 'deck-c' }), null, 'an incompatible deck\'s state is not handed over');
  assert.equal(api.state({ deck: 'nowhere' }), null);

  assert.deepEqual(await api.act('bump', { n: 1 }, { deck: 'deck-b' }), { ok: true, data: { deckId: 'deck-b' }, error: null });
  assert.deepEqual(calls, [['deck-b', 'probe', 'bump', { session: null, args: { n: 1 } }]]);
  assert.equal((await api.act('bump', {}, { deck: 'deck-c' })).error.code, 'incompatible');
  assert.equal((await api.act('bump', {}, { deck: 'nowhere' })).error.code, 'invalid');
  assert.equal(calls.length, 1, 'refused calls reach no deck');

  slots.setExtDecks(new Map([['probe', rows], ['other', [{ deckId: 'deck-a', status: 'ready', state: { secret: 2 } }]]]));
  assert.equal(heard.length, 1, 'another extension\'s change is not heard');
  slots.setExtDecks(new Map([['probe', rows.map((r) => (r.deckId === 'deck-b' ? { ...r, state: { count: 6 } } : r))]]));
  assert.equal(heard.length, 2, 'a deck\'s state moving is heard');
  assert.deepEqual(api.state({ deck: 'deck-b' }), { count: 6 });
  off();
  slots.setExtDecks(new Map());
  assert.equal(heard.length, 2);
  assert.equal(api.decks.onChange('x')(), undefined);
  assert.match(errors.join('\n'), /decks\.onChange needs a function/);
});

test('api.styles resolves with a copy of the board\'s style list', async () => {
  const list = [{ id: 'sea', name: 'Sea' }];
  const api = harness().slots.forExtension('themes', { styles: async () => list }).api;
  const got = await api.styles();
  assert.deepEqual(got, list);
  assert.notEqual(got, list);
  assert.deepEqual(await harness().slots.forExtension('themes', {}).api.styles(), []);
});

test('a contribution reading an extension\'s state off the graph still gets it, with one warning naming api.state()', async () => {
  const { resetLegacyWarnings } = await import('./legacy-surface.js');
  resetLegacyWarnings();
  const warned = [];
  const orig = console.warn;
  console.warn = (m) => warned.push(String(m));
  try {
    const { document, slots } = harness();
    const read = [];
    slots.register('view', 'todos', { id: 'main', label: 'Todos', mount() {}, update(_el, _ctx, graph) { read.push(graph.todos, graph.sessions); } });
    slots.setExtState({ todos: { todos: { a: 1 } } });
    const graph = { sessions: [], todos: { a: 1 } };
    const host = document.make();
    slots.syncHosts('view', [{ host, only: { extId: 'todos', id: 'main' } }], {}, graph);
    slots.syncHosts('view', [{ host, only: { extId: 'todos', id: 'main' } }], {}, graph);
    assert.deepEqual(read, [{ a: 1 }, [], { a: 1 }, []]);
    assert.equal(warned.length, 1);
    assert.match(warned[0], /graph\.todos is deprecated .* use api\.state\(\) \(the ext\.todos state\) instead/);
  } finally {
    console.warn = orig;
  }
});

test('a contribution\'s adapter reads are reported once each under its own extension, a session field included', async () => {
  const { resetLegacyWarnings, setLegacyReporter, withCompatFields } = await import('./legacy-surface.js');
  const { stateToGraph } = await import('./deck-client.js');
  resetLegacyWarnings();
  const reports = [];
  setLegacyReporter(async (use, ext) => { reports.push([use, ext]); return true; });
  const orig = console.warn;
  console.warn = () => {};
  try {
    const { document, slots } = harness();
    slots.register('view', 'old-ext', { id: 'main', label: 'Old', mount() {}, update(_el, _ctx, graph) { void graph.todos; void graph.sessions[0].pid; } });
    slots.setExtState({ todos: { todos: { a: 1 } } });
    const graph = { ...stateToGraph({ sessions: [{ sessionId: 's1' }], ext: { todos: { todos: { a: 1 } } }, compat: { sessionFields: { s1: { pid: 4 } } } }, { restore: withCompatFields }) };
    const host = document.make();
    slots.syncHosts('view', [{ host, only: { extId: 'old-ext', id: 'main' } }], {}, graph);
    slots.syncHosts('view', [{ host, only: { extId: 'old-ext', id: 'main' } }], {}, graph);
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(reports, [['board.graph-key', 'old-ext'], ['board.session-field', 'old-ext']]);
    void graph.sessions[0].pid;
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(reports.at(-1), ['board.session-field', null], 'a read outside any contribution names no extension');
  } finally {
    console.warn = orig;
    resetLegacyWarnings();
  }
});
