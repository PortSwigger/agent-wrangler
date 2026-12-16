import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createInboxToasts } from './inbox-toasts.js';
import { sessionMeta } from './inbox-model.js';

function notify(title, name, taskName = '') {
  const notifications = [];
  const toasts = createInboxToasts({
    settings: () => ({ toastNotifications: true }),
    ui: { notify: (value) => { notifications.push(value); }, withdraw() {} },
  }, () => {});
  toasts.update({ inbox: { items: [] } });
  const item = { id: 'request', sessionId: 'session', title, state: 'open' };
  const graph = { inbox: { items: [item], sessions: { session: { name, taskName } } } };
  toasts.update(graph);
  return { ...notifications[0], meta: sessionMeta(graph, item) };
}

test('short toast text stays intact', () => {
  const toast = notify('Choose a release', 'Worker', 'Release');
  assert.equal(toast.title, 'Choose a release');
  assert.equal(toast.body, 'Worker · Release');
});

test('exact-boundary title and body need no ellipsis', () => {
  const toast = notify('t'.repeat(120), 's'.repeat(73), 'Task');
  assert.equal(toast.title, 't'.repeat(120));
  assert.equal(toast.body, `${'s'.repeat(73)} · Task`);
  assert.equal(toast.body.length, 80);
});

test('long toast text cuts at words and preserves the task', () => {
  const title = 'Choose the release '.repeat(10).trim();
  const name = 'Investigate the deployment '.repeat(10).trim();
  const toast = notify(title, name, 'Release');
  assert.equal(toast.title, `${'Choose the release '.repeat(6).trim()}…`);
  assert.equal(toast.body, 'Investigate the deployment Investigate the deployment Investigate the… · Release');
  assert.ok(toast.body.length <= 80);
  assert.equal(toast.meta, `${name} · Release`);
});

test('unbroken names and long tasks still fit the toast body', () => {
  const toast = notify('t'.repeat(121), 's'.repeat(100), 'k'.repeat(100));
  assert.equal(toast.title, `${'t'.repeat(119)}…`);
  assert.ok(toast.body.length <= 80);
  assert.match(toast.body, / · k+…$/);
});

test('toast text collapses line breaks and repeated whitespace', () => {
  const toast = notify('Choose\n a\t release', 'Worker\n brief', 'Release\n task');
  assert.equal(toast.title, 'Choose a release');
  assert.equal(toast.body, 'Worker brief · Release task');
});

test('a long session without a task is truncated', () => {
  assert.equal(notify('Title', 's'.repeat(81)).body, `${'s'.repeat(79)}…`);
});

test('a short opening word does not discard a long URL', () => {
  const name = `Fix https://example.com/${'path'.repeat(30)}`;
  assert.equal(notify('Title', name).body, `${name.slice(0, 79)}…`);
});

test('hard cuts preserve complete emoji', () => {
  const emoji = String.fromCodePoint(0x1f600);
  const toast = notify(emoji.repeat(70), emoji.repeat(50));
  assert.equal(toast.title, `${emoji.repeat(59)}…`);
  assert.equal(toast.body, `${emoji.repeat(39)}…`);
});

function harness({ on = true, items = [] } = {}) {
  const notifications = [];
  const resolvers = new Map();
  const sent = [];
  const opened = [];
  const withdrawn = [];
  const settings = { toastNotifications: on };
  const api = {
    settings: () => settings,
    send: (frame) => sent.push(frame),
    ui: {
      notify: (value) => { notifications.push(value); return new Promise((resolve) => resolvers.set(value.id, resolve)); },
      withdraw: (id) => withdrawn.push(id),
    },
  };
  const toasts = createInboxToasts(api, (id) => opened.push(id));
  toasts.update({ inbox: { items } });
  return { toasts, notifications, sent, opened, withdrawn, settings, click: async (id, action) => { resolvers.get(id)(action); await new Promise((r) => setTimeout(r, 0)); } };
}

const graph = (items) => ({ inbox: { items, sessions: {} } });
const req = (over = {}) => ({ id: 'r1', sessionId: 's', title: 'Merge or rebase?', state: 'open', source: 'agent', updatedAt: 1, options: [], ...over });

test('two options or fewer go on the toast, the recommended one first and primary', () => {
  const h = harness();
  h.toasts.update(graph([req({ options: [{ id: 'merge', label: 'Merge' }, { id: 'rebase', label: 'Rebase (Recommended)' }] })]));
  assert.deepEqual(h.notifications[0].actions, [
    { id: 'option:rebase', label: 'Rebase', primary: true },
    { id: 'option:merge', label: 'Merge', primary: false },
    { id: 'view', label: 'View request' },
  ]);
});

test('with no recommendation the first option is primary', () => {
  const h = harness();
  h.toasts.update(graph([req({ options: [{ id: 'y', label: 'Yes' }] })]));
  assert.deepEqual(h.notifications[0].actions.map((a) => [a.id, a.primary]), [['option:y', true], ['view', undefined]]);
});

test('more options than fit, or none, give View request only', () => {
  for (const options of [[], [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }, { id: 'c', label: 'C' }]]) {
    const h = harness();
    h.toasts.update(graph([req({ options })]));
    assert.deepEqual(h.notifications[0].actions, [{ id: 'view', label: 'View request', primary: true }]);
  }
});

test('an option click on a still-open request answers it', async () => {
  const h = harness();
  const r = req({ options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] });
  h.toasts.update(graph([r]));
  await h.click('r1', 'option:b');
  assert.deepEqual(h.sent, [{ type: 'inbox-answer', id: 'r1', optionId: 'b' }]);
  assert.deepEqual(h.opened, []);
});

test('an option click after the request closed, changed or lost the option opens it instead', async () => {
  const cases = [
    (r) => ({ ...r, state: 'resolved', resolvedReason: 'withdrawn', updatedAt: 2 }),
    (r) => ({ ...r, state: 'answered', answer: { optionId: 'a', delivery: 'pending' } }),
  ];
  for (const change of cases) {
    const h = harness();
    const r = req({ options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] });
    h.toasts.update(graph([r]));
    h.toasts.update(graph([change(r)]));
    assert.deepEqual(h.withdrawn, ['r1'], 'the toast is taken down');
    await h.click('r1', 'option:b');
    assert.deepEqual(h.sent, []);
  }
  const h = harness();
  const r = req({ options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'B' }] });
  h.toasts.update(graph([r]));
  h.toasts.update(graph([{ ...r, options: [{ id: 'a', label: 'A' }], updatedAt: 2 }]));
  assert.equal(h.notifications.length, 2, 'a changed request re-raises its toast');
  assert.deepEqual(h.notifications[1].actions.map((a) => a.id), ['option:a', 'view']);
  await h.click('r1', 'option:a');
  assert.deepEqual(h.sent, [{ type: 'inbox-answer', id: 'r1', optionId: 'a' }]);
});

test('an unchanged request is not raised again on later ticks', () => {
  const h = harness();
  const r = req({ options: [{ id: 'a', label: 'A' }] });
  h.toasts.update(graph([r]));
  h.toasts.update(graph([{ ...r, readAt: 5 }]));
  assert.equal(h.notifications.length, 1);
});

test('with toasts turned off an option click sends nothing', async () => {
  const h = harness();
  h.toasts.update(graph([req({ options: [{ id: 'a', label: 'A' }] })]));
  h.settings.toastNotifications = false;
  await h.click('r1', 'option:a');
  assert.deepEqual(h.sent, []);
  assert.deepEqual(h.opened, []);
});

test('a toast answer carries the revision the toast showed', async () => {
  const h = harness();
  h.toasts.update(graph([req({ revision: 4, options: [{ id: 'a', label: 'A' }] })]));
  await h.click('r1', 'option:a');
  assert.deepEqual(h.sent, [{ type: 'inbox-answer', id: 'r1', revision: 4, optionId: 'a' }]);
});

test('a new revision in the same millisecond re-raises the toast, and the old one answers nothing', async () => {
  const h = harness();
  const r1 = req({ revision: 1, updatedAt: 7, title: 'Approve preview?', options: [{ id: 'yes', label: 'Yes' }] });
  h.toasts.update(graph([r1]));
  const r2 = { ...r1, revision: 2, title: 'Approve production?' };
  h.toasts.update(graph([r2]));
  assert.equal(h.notifications.length, 2, 'the changed request is shown again');
  assert.equal(h.notifications[1].title, 'Approve production?');
  await h.click('r1', 'option:yes');
  assert.deepEqual(h.sent, [{ type: 'inbox-answer', id: 'r1', revision: 2, optionId: 'yes' }], 'only the toast now up answers');
});

test('an old toast callback answers nothing once its request moved on', async () => {
  const sent = [];
  const opened = [];
  const pending = [];
  const api = {
    settings: () => ({ toastNotifications: true }),
    send: (frame) => sent.push(frame),
    ui: { notify: () => new Promise((resolve) => pending.push(resolve)), withdraw() {} },
  };
  const toasts = createInboxToasts(api, (id) => opened.push(id));
  toasts.update({ inbox: { items: [] } });
  const r1 = req({ revision: 1, updatedAt: 7, options: [{ id: 'yes', label: 'Yes' }] });
  toasts.update(graph([r1]));
  toasts.update(graph([{ ...r1, revision: 2, title: 'Changed' }]));
  pending[0]('option:yes');
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(sent, [], 'the replaced toast token is ignored');
});

test('a request with questions toasts its count and only View request, which opens it', async () => {
  const questions = [
    { id: 'docs', title: 'Docs first?', options: [{ id: 'y', label: 'Yes (Recommended)' }, { id: 'n', label: 'No' }] },
    { id: 'tag', title: 'Tag it?', options: [{ id: 'y', label: 'Yes (Recommended)' }, { id: 'n', label: 'No' }] },
  ];
  const h = harness();
  h.toasts.update({ inbox: { items: [req({ questions })], sessions: { s: { name: 'n'.repeat(100), taskName: 't'.repeat(100) } } } });
  const [toast] = h.notifications;
  assert.deepEqual(toast.actions, [{ id: 'view', label: 'View request', primary: true }]);
  assert.match(toast.body, /^2 questions · n+… · t+…$/);
  assert.ok(toast.body.length <= 80, toast.body);
  await h.click('r1', 'view');
  assert.deepEqual([h.opened, h.sent], [['r1'], []]);
});

test('an unset toastNotifications setting shows toasts', () => {
  for (const settings of [{}, undefined]) {
    const notifications = [];
    const toasts = createInboxToasts({
      settings: () => settings,
      ui: { notify: (value) => { notifications.push(value); }, withdraw() {} },
    }, () => {});
    toasts.update(graph([]));
    toasts.update(graph([req()]));
    assert.equal(notifications.length, 1);
  }
});
