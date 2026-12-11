import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHumanRequestStore, hrefFor } from './human-requests.js';
import { createEventBus } from './events.js';
import { buildHostApi } from './host-api/index.js';

const upgrade = {
  key: 'store-upgrade',
  kind: 'action',
  title: 'Upgrade the Hive store',
  body: 'bd 1.4.0 needs a one-way upgrade.',
  options: [{ id: 'upgrade', label: 'Back up and upgrade' }, { id: 'later', label: 'Later' }],
  open: { view: 'overview', params: { hive: 'cell_1' } },
};

function setup(t, { active = () => true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'human-requests-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'human-requests.json');
  const bus = createEventBus({ isActive: active });
  let clock = 1000;
  const now = () => ++clock;
  const store = createHumanRequestStore({ file, bus, now });
  const labels = { hive: 'Hive', needsyou: 'Needs you', other: 'Other' };
  const wiring = {
    humanRequests: store,
    humanRequestBus: bus,
    extensionInfo: (id) => ({ id, label: labels[id] ?? id, active: active(id) }),
  };
  const hostFor = (id, requires) => buildHostApi({ id, requires, ...wiring });
  return { dir, file, bus, store, now, hostFor };
}

test('raise creates an open request with a view link and persists it', (t) => {
  const { file, hostFor } = setup(t);
  const hive = hostFor('hive', ['human:request']);
  const r = hive.humanRequests.raise(upgrade);
  assert.match(r.id, /^hrq_[a-f0-9]{12}$/);
  assert.equal(r.extId, 'hive');
  assert.equal(r.state, 'open');
  assert.equal(r.urgency, 'normal');
  assert.equal(r.href, '#view=ext:hive:overview&hive=cell_1');
  assert.ok(Object.isFrozen(r) && Object.isFrozen(r.options));
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.equal(saved.requests.length, 1);
  assert.equal(saved.requests[0].key, 'store-upgrade');
});

test('re-raising the same key is idempotent and keeps the id', (t) => {
  const { hostFor, bus } = setup(t);
  const hive = hostFor('hive', ['human:request']);
  const seen = [];
  bus.on('queue', (c) => seen.push(c.type));
  const first = hive.humanRequests.raise(upgrade);
  const again = hive.humanRequests.raise({ ...upgrade });
  assert.equal(again.id, first.id);
  assert.equal(again.updatedAt, first.updatedAt);
  assert.deepEqual(seen, ['raised']);
  assert.equal(hive.humanRequests.list().length, 1);
});

test('re-raising with new content updates the open request in place', (t) => {
  const { hostFor, bus } = setup(t);
  const hive = hostFor('hive', ['human:request']);
  const seen = [];
  bus.on('queue', (c) => seen.push(c.type));
  const first = hive.humanRequests.raise(upgrade);
  const changed = hive.humanRequests.raise({ ...upgrade, title: 'Upgrade the Hive store now', urgency: 'high' });
  assert.equal(changed.id, first.id);
  assert.equal(changed.title, 'Upgrade the Hive store now');
  assert.equal(changed.urgency, 'high');
  assert.ok(changed.updatedAt > first.updatedAt);
  assert.deepEqual(seen, ['raised', 'updated']);
});

test('update patches only the given fields of an open request', (t) => {
  const { hostFor } = setup(t);
  const hive = hostFor('hive', ['human:request']);
  const first = hive.humanRequests.raise(upgrade);
  const updated = hive.humanRequests.update('store-upgrade', { body: 'Now with a backup.' });
  assert.equal(updated.id, first.id);
  assert.equal(updated.body, 'Now with a backup.');
  assert.equal(updated.title, upgrade.title);
  assert.deepEqual(updated.options, upgrade.options);
  assert.equal(hive.humanRequests.update('missing', { body: 'x' }), null);
  const cleared = hive.humanRequests.update('store-upgrade', { open: null });
  assert.equal(cleared.href, null);
});

test('withdraw removes the request, from disk too', (t) => {
  const { file, hostFor, bus } = setup(t);
  const hive = hostFor('hive', ['human:request']);
  const seen = [];
  bus.on('queue', (c) => seen.push([c.type, c.request.key]));
  hive.humanRequests.raise(upgrade);
  assert.equal(hive.humanRequests.withdraw('store-upgrade'), true);
  assert.equal(hive.humanRequests.withdraw('store-upgrade'), false);
  assert.equal(hive.humanRequests.get('store-upgrade'), null);
  assert.deepEqual(hive.humanRequests.list(), []);
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).requests, []);
  assert.deepEqual(seen, [['raised', 'store-upgrade'], ['withdrawn', 'store-upgrade']]);
});

test('requests survive a core restart, answered state included', (t) => {
  const { file, store, now } = setup(t);
  const open = store.raise('hive', upgrade);
  const asked = store.raise('hive', { key: 'pick', kind: 'decision', title: 'Pick one', options: [{ id: 'a', label: 'A' }] });
  store.answer(asked.id, { optionId: 'a', text: ' fine ' }, 'needsyou');
  const restarted = createHumanRequestStore({ file, now });
  assert.deepEqual(restarted.get('hive', 'store-upgrade'), open);
  const answered = restarted.get('hive', 'pick');
  assert.equal(answered.state, 'answered');
  assert.equal(answered.answer.optionId, 'a');
  assert.equal(answered.answer.text, 'fine');
  assert.equal(answered.answer.by, 'needsyou');
  assert.equal(restarted.raise('hive', upgrade).id, open.id, 'a re-raise after restart is still idempotent');
});

test('an unreadable saved request is dropped, the rest load', (t) => {
  const { file } = setup(t);
  const good = createHumanRequestStore({ file }).raise('hive', upgrade);
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  saved.requests.push({ id: 'nope', extId: 'hive', key: 'bad' });
  fs.writeFileSync(file, JSON.stringify(saved));
  const dropped = [];
  const restarted = createHumanRequestStore({ file, onError: (msg) => dropped.push(msg) });
  assert.deepEqual(restarted.all().map((r) => r.id), [good.id]);
  assert.equal(dropped.length, 1);
});

test('an extension sees and changes only its own requests', (t) => {
  const { hostFor } = setup(t);
  const hive = hostFor('hive', ['human:request']);
  const other = hostFor('other', ['human:request']);
  hive.humanRequests.raise(upgrade);
  assert.deepEqual(other.humanRequests.list(), []);
  assert.equal(other.humanRequests.get('store-upgrade'), null);
  assert.equal(other.humanRequests.withdraw('store-upgrade'), false);
  assert.equal(other.humanRequests.update('store-upgrade', { title: 'Hijacked' }), null);
  const own = other.humanRequests.raise(upgrade);
  assert.equal(own.extId, 'other');
  assert.equal(own.href, '#view=ext:other:overview&hive=cell_1');
  assert.equal(hive.humanRequests.get('store-upgrade').title, upgrade.title);
});

test('the queue lists every extension\'s requests with its name and answers go to the owner alone', (t) => {
  const { hostFor } = setup(t);
  const hive = hostFor('hive', ['human:request']);
  const other = hostFor('other', ['human:request']);
  const queue = hostFor('needsyou', ['human:queue']);
  const queueSeen = [];
  queue.humanQueue.onChange((c) => queueSeen.push([c.type, c.request.extension.label]));
  const hiveSeen = [];
  const otherSeen = [];
  hive.humanRequests.onChange((c) => hiveSeen.push([c.type, c.request.answer?.optionId ?? null]));
  other.humanRequests.onChange((c) => otherSeen.push(c.type));
  const r = hive.humanRequests.raise(upgrade);
  other.humanRequests.raise({ key: 'x', kind: 'question', title: 'Other ask' });

  const listed = queue.humanQueue.list();
  assert.equal(listed.length, 2);
  const mine = listed.find((i) => i.id === r.id);
  assert.deepEqual(mine.extension, { id: 'hive', label: 'Hive', active: true });
  assert.equal(mine.href, '#view=ext:hive:overview&hive=cell_1');

  const answered = queue.humanQueue.answer(r.id, { optionId: 'upgrade' });
  assert.equal(answered.state, 'answered');
  assert.equal(answered.answer.by, 'needsyou');
  assert.equal(hive.humanRequests.get('store-upgrade').state, 'answered');
  assert.deepEqual(hiveSeen, [['answered', 'upgrade']]);
  assert.deepEqual(otherSeen, []);
  assert.deepEqual(queueSeen, [['raised', 'Hive'], ['raised', 'Other'], ['answered', 'Hive']]);
});

test('dismiss closes a request and tells its owner', (t) => {
  const { hostFor } = setup(t);
  const hive = hostFor('hive', ['human:request']);
  const queue = hostFor('needsyou', ['human:queue']);
  const seen = [];
  hive.humanRequests.onChange((c) => seen.push(c.type));
  const r = hive.humanRequests.raise(upgrade);
  const dismissed = queue.humanQueue.dismiss(r.id);
  assert.equal(dismissed.state, 'dismissed');
  assert.equal(dismissed.dismissed.by, 'needsyou');
  assert.deepEqual(seen, ['dismissed']);
  assert.throws(() => queue.humanQueue.dismiss(r.id), /is dismissed/);
  assert.throws(() => queue.humanQueue.answer(r.id, { optionId: 'later' }), /is dismissed/);
});

test('a closed request is not reopened by a re-raise until the extension withdraws it', (t) => {
  const { hostFor } = setup(t);
  const hive = hostFor('hive', ['human:request']);
  const queue = hostFor('needsyou', ['human:queue']);
  const r = hive.humanRequests.raise(upgrade);
  queue.humanQueue.dismiss(r.id);
  assert.equal(hive.humanRequests.raise(upgrade).state, 'dismissed');
  assert.equal(hive.humanRequests.update('store-upgrade', { title: 'Changed' }).title, upgrade.title);
  hive.humanRequests.withdraw('store-upgrade');
  const fresh = hive.humanRequests.raise(upgrade);
  assert.equal(fresh.state, 'open');
  assert.notEqual(fresh.id, r.id);
});

test('answers are checked against the request', (t) => {
  const { hostFor } = setup(t);
  const hive = hostFor('hive', ['human:request']);
  const queue = hostFor('needsyou', ['human:queue']);
  const r = hive.humanRequests.raise(upgrade);
  assert.throws(() => queue.humanQueue.answer(r.id, {}), /choose an option or give text/);
  assert.throws(() => queue.humanQueue.answer(r.id, { optionId: 'nope' }), /not one of this request's options/);
  assert.throws(() => queue.humanQueue.answer('hrq_000000000000', { text: 'x' }), /unknown request/);
  assert.equal(queue.humanQueue.answer(r.id, { text: 'Tomorrow' }).answer.text, 'Tomorrow');
});

test('raise rejects malformed requests', (t) => {
  const { hostFor } = setup(t);
  const hive = hostFor('hive', ['human:request']);
  const bad = [
    [{ ...upgrade, key: '' }, /key must be/],
    [{ ...upgrade, key: 'has space' }, /key must be/],
    [{ ...upgrade, kind: 'blocked' }, /kind must be one of/],
    [{ ...upgrade, title: '   ' }, /title must be/],
    [{ ...upgrade, title: 'x'.repeat(121) }, /title must be/],
    [{ ...upgrade, options: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] }, /used twice/],
    [{ ...upgrade, options: [{ id: 'Bad', label: 'A' }] }, /id must match/],
    [{ ...upgrade, urgency: 'urgent' }, /urgency must be one of/],
    [{ ...upgrade, open: { view: '../x' } }, /open.view must match/],
    [{ ...upgrade, open: { view: 'overview', params: { view: 'x' } } }, /not be "view"/],
    [{ ...upgrade, open: { view: 'overview', params: { hive: 1 } } }, /open.params.hive must be a string/],
  ];
  for (const [input, error] of bad) assert.throws(() => hive.humanRequests.raise(input), error, JSON.stringify(input));
  assert.deepEqual(hive.humanRequests.list(), []);
});

test('an extension can hold at most 100 requests', (t) => {
  const { store } = setup(t);
  for (let i = 0; i < 100; i++) store.raise('hive', { key: `k${i}`, kind: 'question', title: `Q${i}` });
  assert.throws(() => store.raise('hive', { key: 'k100', kind: 'question', title: 'Q' }), /at most 100/);
  assert.equal(store.raise('other', { key: 'k0', kind: 'question', title: 'Q' }).state, 'open');
});

test('a failed write leaves the previous state in place', (t) => {
  const { dir, store } = setup(t);
  const r = store.raise('hive', upgrade);
  fs.chmodSync(dir, 0o500);
  try {
    assert.throws(() => store.withdraw('hive', 'store-upgrade'));
  } finally {
    fs.chmodSync(dir, 0o700);
  }
  assert.equal(store.get('hive', 'store-upgrade').id, r.id);
});

test('subscriptions stop when their extension is inactive', (t) => {
  let hiveActive = true;
  const { hostFor, bus } = setup(t, { active: (id) => id !== 'hive' || hiveActive });
  const hive = hostFor('hive', ['human:request']);
  const queue = hostFor('needsyou', ['human:queue']);
  const seen = [];
  hive.humanRequests.onChange((c) => seen.push(c.type));
  const a = hive.humanRequests.raise(upgrade);
  hiveActive = false;
  queue.humanQueue.dismiss(a.id);
  assert.deepEqual(seen, []);
  assert.equal(queue.humanQueue.get(a.id).extension.active, false);
  bus.offOwner('hive');
  hiveActive = true;
  hive.humanRequests.withdraw('store-upgrade');
  const b = hive.humanRequests.raise(upgrade);
  queue.humanQueue.dismiss(b.id);
  assert.deepEqual(seen, []);
});

test('only declared capabilities appear on the facade', (t) => {
  const { hostFor } = setup(t);
  assert.equal('humanRequests' in hostFor('x', []), false);
  assert.equal('humanQueue' in hostFor('x', ['human:request']), false);
  assert.equal('humanRequests' in hostFor('x', ['human:queue']), false);
  assert.throws(() => hostFor('x', ['human:request']).humanRequests.onChange('nope'), /handler must be a function/);
  assert.throws(() => hostFor('x', ['human:queue']).humanQueue.onChange('nope'), /handler must be a function/);
});

test('hrefFor builds the extension view hash', () => {
  assert.equal(hrefFor('hive', null), null);
  assert.equal(hrefFor('hive', { view: 'overview', params: {} }), '#view=ext:hive:overview');
  assert.equal(hrefFor('hive', { view: 'overview', params: { q: 'a b&c' } }), '#view=ext:hive:overview&q=a+b%26c');
});

test('restore drops a request whose id another saved request already has', (t) => {
  const { file } = setup(t);
  const store = createHumanRequestStore({ file });
  const alpha = store.raise('alpha', { key: 'a', kind: 'question', title: 'A?' });
  store.raise('beta', { key: 'b', kind: 'question', title: 'B?' });
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  saved.requests[1].id = alpha.id;
  fs.writeFileSync(file, JSON.stringify(saved));
  const dropped = [];
  const restarted = createHumanRequestStore({ file, onError: (msg) => dropped.push(msg) });
  assert.deepEqual(restarted.all().map((r) => `${r.extId}:${r.key}`), ['alpha:a']);
  assert.match(dropped.join(), /duplicate/);
});

test('restore drops an answered request whose answer is malformed', (t) => {
  const { file } = setup(t);
  const store = createHumanRequestStore({ file });
  const r = store.raise('hive', upgrade);
  store.answer(r.id, { optionId: 'upgrade' });
  const base = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const answer of [{}, [], { optionId: 'nope' }, { optionId: 7 }, { text: '   ' }, { text: 'x'.repeat(4001) }, null]) {
    const saved = structuredClone(base);
    saved.requests[0].answer = answer;
    fs.writeFileSync(file, JSON.stringify(saved));
    const dropped = [];
    assert.deepEqual(createHumanRequestStore({ file, onError: (msg) => dropped.push(msg) }).all(), [], JSON.stringify(answer));
    assert.equal(dropped.length, 1);
  }
});
