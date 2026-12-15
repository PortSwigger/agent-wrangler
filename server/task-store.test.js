import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { TaskStore, ADHOC } from './task-store.js';
import { batchLinkStatusWrites } from './pr-link-status.js';

function tmpFile() {
  return path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'aw-tasks-')), 'tasks.json');
}

// Render the display order as names (the Ad-hoc sentinel maps to itself).
function orderNames(store) {
  const snap = store.snapshot();
  const byId = new Map(snap.tasks.map((t) => [t.id, t.name]));
  return snap.order.map((id) => byId.get(id) || id);
}

test('createTask appends in order and persists', () => {
  const file = tmpFile();
  const store = new TaskStore(file);
  const a = store.createTask({ name: 'Alpha' });
  store.createTask({ name: 'Beta' });
  assert.match(a.id, /^t_/);

  const reloaded = new TaskStore(file);
  const snap = reloaded.snapshot();
  assert.deepEqual(snap.tasks.map((t) => t.name), ['Alpha', 'Beta']);
  assert.equal(snap.tasks[0].slot, undefined);
  // New tasks append after the Ad-hoc tile, and the order persists across reload.
  assert.deepEqual(orderNames(reloaded), ['adhoc', 'Alpha', 'Beta']);
});

test('createTask seeds an assignment when given a sessionId', () => {
  const store = new TaskStore(tmpFile());
  const t = store.createTask({ name: 'Work', sessionId: 'sess-1' });
  assert.equal(store.snapshot().assignments['sess-1'], t.id);
});

test('createTask throws past the 19-task cap', () => {
  const store = new TaskStore(tmpFile());
  for (let i = 0; i < 19; i++) store.createTask({ name: `T${i}` });
  assert.throws(() => store.createTask({ name: 'Twentieth' }), /limit/i);
});

test('renameTask updates the name and is a no-op on blank/unchanged', () => {
  const file = tmpFile();
  const store = new TaskStore(file);
  const t = store.createTask({ name: 'Old' });
  assert.equal(store.renameTask(t.id, 'New'), true);
  assert.equal(store.snapshot().tasks[0].name, 'New');
  assert.equal(store.renameTask(t.id, 'New'), false);
  assert.equal(new TaskStore(file).snapshot().tasks[0].name, 'New');
});

test('assign sets and clears a session→task mapping; unknown task ignored', () => {
  const store = new TaskStore(tmpFile());
  const t = store.createTask({ name: 'Work' });
  store.assign('sess-1', t.id);
  assert.equal(store.snapshot().assignments['sess-1'], t.id);
  store.assign('sess-1', null);
  assert.equal(store.snapshot().assignments['sess-1'], undefined);
  store.assign('sess-2', 't_nope');
  assert.equal(store.snapshot().assignments['sess-2'], undefined);
});

test('archiveTask stamps archivedAt; unarchiveTask clears it; both no-op when already in that state', () => {
  const store = new TaskStore(tmpFile());
  const t = store.createTask({ name: 'Work' });
  assert.equal(store.archiveTask(t.id, 1000), true);
  assert.equal(store.snapshot().tasks[0].archivedAt, 1000);
  assert.equal(store.archiveTask(t.id, 2000), false); // already archived
  assert.equal(store.snapshot().tasks[0].archivedAt, 1000); // unchanged

  assert.equal(store.unarchiveTask(t.id), true);
  assert.equal(store.snapshot().tasks[0].archivedAt, undefined);
  assert.equal(store.unarchiveTask(t.id), false); // not currently archived
});

test('archiveTask/unarchiveTask return false for an unknown id', () => {
  const store = new TaskStore(tmpFile());
  assert.equal(store.archiveTask('t_nope'), false);
  assert.equal(store.unarchiveTask('t_nope'), false);
});

test('archiveTask survives a reload', () => {
  const file = tmpFile();
  const store = new TaskStore(file);
  const t = store.createTask({ name: 'Work' });
  store.archiveTask(t.id, 1000);

  const reloaded = new TaskStore(file);
  assert.equal(reloaded.snapshot().tasks[0].archivedAt, 1000);
});

test('archiveTask leaves assignments, sessionOrder, links, and order untouched', () => {
  const store = new TaskStore(tmpFile());
  const t = store.createTask({ name: 'Work' });
  store.assign('s1', t.id);
  store.setLinks(t.id, [{ type: 'pr', url: 'https://x' }]);
  const before = store.snapshot();

  store.archiveTask(t.id);
  const after = store.snapshot();
  assert.deepEqual(after.assignments, before.assignments);
  assert.deepEqual(after.sessionOrder, before.sessionOrder);
  assert.deepEqual(after.order, before.order);
  assert.deepEqual(store.getLinks(t.id), [{ type: 'pr', url: 'https://x' }]);
});

test('createTask counts only non-archived tasks against the cap', () => {
  const store = new TaskStore(tmpFile());
  for (let i = 0; i < 19; i++) store.createTask({ name: `T${i}` });
  const snap = store.snapshot();
  store.archiveTask(snap.tasks[0].id);
  // One archived → back under the cap, so a 20th (live) task is allowed.
  assert.doesNotThrow(() => store.createTask({ name: 'Fresh room' }));
  assert.throws(() => store.createTask({ name: 'Over again' }), /limit/i);
});

test('assign refuses an archived task, same as an unknown one', () => {
  const store = new TaskStore(tmpFile());
  const t = store.createTask({ name: 'Work' });
  store.archiveTask(t.id);
  assert.equal(store.assign('s1', t.id), false);
  assert.equal(store.snapshot().assignments['s1'], undefined);
});

test('reorderTask swaps two entries (tasks or the Ad-hoc sentinel)', () => {
  const store = new TaskStore(tmpFile());
  const a = store.createTask({ name: 'A' });
  const b = store.createTask({ name: 'B' });
  const c = store.createTask({ name: 'C' });
  assert.deepEqual(orderNames(store), ['adhoc', 'A', 'B', 'C']);
  // Swap A and C → [adhoc, C, B, A]
  store.reorderTask(a.id, c.id);
  assert.deepEqual(orderNames(store), ['adhoc', 'C', 'B', 'A']);
  // Ad hoc swaps like any tile: swap it with B → [B, C, adhoc, A]
  store.reorderTask(ADHOC, b.id);
  assert.deepEqual(orderNames(store), ['B', 'C', 'adhoc', 'A']);
  // No-ops: onto itself, null/missing target, unknown id
  assert.equal(store.reorderTask(b.id, b.id), false);
  assert.equal(store.reorderTask(a.id, null), false);
  assert.equal(store.reorderTask('t_nope', a.id), false);
});

test('reorderSession stores the supplied order; prunes on unassign', () => {
  const file = tmpFile();
  const store = new TaskStore(file);
  const t = store.createTask({ name: 'Work' });
  store.assign('s1', t.id);
  store.assign('s2', t.id);
  store.assign('s3', t.id); // order: [s1, s2, s3]
  assert.deepEqual(store.snapshot().sessionOrder[t.id], ['s1', 's2', 's3']);

  // The supplied order is stored verbatim → [s3, s1, s2]
  assert.equal(store.reorderSession(t.id, ['s3', 's1', 's2']), true);
  assert.deepEqual(store.snapshot().sessionOrder[t.id], ['s3', 's1', 's2']);

  // Sessions not assigned to the task are filtered out
  store.reorderSession(t.id, ['s1', 's2', 's3', 'sX']);
  assert.deepEqual(store.snapshot().sessionOrder[t.id], ['s1', 's2', 's3']);

  // Persists across reload
  assert.deepEqual(new TaskStore(file).snapshot().sessionOrder[t.id], ['s1', 's2', 's3']);

  // Unknown bucket / no-op return false
  assert.equal(store.reorderSession('t_nope', ['s1']), false);
  assert.equal(store.reorderSession(t.id, ['s1', 's2', 's3']), false);

  // Unassign prunes from the order list
  store.unassign('s2');
  assert.deepEqual(store.snapshot().sessionOrder[t.id], ['s1', 's3']);

  // Reassigning elsewhere prunes from the old task's list
  const t2 = store.createTask({ name: 'Other' });
  store.assign('s1', t2.id);
  assert.deepEqual(store.snapshot().sessionOrder[t.id], ['s3']);
  assert.deepEqual(store.snapshot().sessionOrder[t2.id], ['s1']);
});

test('reorderSession orders the Ad-hoc bucket (unassigned sessions)', () => {
  const file = tmpFile();
  const store = new TaskStore(file);
  const t = store.createTask({ name: 'Work' });
  store.assign('s2', t.id); // s1, s3 remain unassigned
  // Ad-hoc accepts unassigned sessions and filters out assigned ones
  assert.equal(store.reorderSession(ADHOC, ['s3', 's1', 's2']), true);
  assert.deepEqual(store.snapshot().sessionOrder[ADHOC], ['s3', 's1']);
  // Persists across reload
  assert.deepEqual(new TaskStore(file).snapshot().sessionOrder[ADHOC], ['s3', 's1']);
  // Assigning a previously-unassigned session prunes it from the Ad-hoc list
  store.assign('s3', t.id);
  assert.deepEqual(store.snapshot().sessionOrder[ADHOC], ['s1']);
});

test('bumpToEnd moves a session to the end of its bucket\'s stored order; persists; no-op when unordered/unknown', () => {
  const file = tmpFile();
  const store = new TaskStore(file);
  const t = store.createTask({ name: 'Work' });
  store.assign('s1', t.id);
  store.assign('s2', t.id);
  store.assign('s3', t.id); // order: [s1, s2, s3]

  assert.equal(store.bumpToEnd('s1'), true);
  assert.deepEqual(store.snapshot().sessionOrder[t.id], ['s2', 's3', 's1']);
  // Persists across reload
  assert.deepEqual(new TaskStore(file).snapshot().sessionOrder[t.id], ['s2', 's3', 's1']);

  // Already at the end: still true, order unchanged
  assert.equal(store.bumpToEnd('s1'), true);
  assert.deepEqual(store.snapshot().sessionOrder[t.id], ['s2', 's3', 's1']);

  // A session with no explicit order in its bucket (e.g. never-dragged Ad-hoc) is a no-op
  assert.equal(store.bumpToEnd('s_unassigned'), false);

  // An unknown session id is a no-op
  assert.equal(store.bumpToEnd('s_nope'), false);
});

test('loads and migrates the old slot-based format, preserving order', () => {
  const file = tmpFile();
  fs.writeFileSync(
    file,
    JSON.stringify({
      tasks: [
        { id: 't_2', name: 'Second', slot: 5 },
        { id: 't_1', name: 'First', slot: 0 },
      ],
      assignments: { 'sess-1': 't_1' },
      noTaskSlot: 8,
    })
  );
  const store = new TaskStore(file);
  const snap = store.snapshot();
  assert.deepEqual(snap.tasks.map((t) => t.name), ['First', 'Second']);
  assert.equal(snap.tasks[0].slot, undefined);
  assert.equal(snap.assignments['sess-1'], 't_1');
  // No stored order → reconciled to tasks-then-Ad-hoc (the old pinned position).
  assert.deepEqual(orderNames(store), ['First', 'Second', 'adhoc']);
});

test('taskFor returns the assigned task {id,name}, or null when unassigned/unknown', () => {
  const file = tmpFile();
  const store = new TaskStore(file);
  const t = store.createTask({ name: 'Alpha', sessionId: 's1' });
  assert.deepEqual(store.taskFor('s1'), { id: t.id, name: 'Alpha' });
  assert.equal(store.taskFor('s2'), null);
  store.unassign('s1');
  assert.equal(store.taskFor('s1'), null);
});

test('isAssignedToArchivedTask: true only for an assignment to a currently-archived task', () => {
  const store = new TaskStore(tmpFile());
  const t = store.createTask({ name: 'Alpha', sessionId: 's1' });
  // Live task: false.
  assert.equal(store.isAssignedToArchivedTask('s1'), false);
  // Unassigned session: false.
  assert.equal(store.isAssignedToArchivedTask('nobody'), false);
  store.archiveTask(t.id);
  assert.equal(store.isAssignedToArchivedTask('s1'), true);
  store.unarchiveTask(t.id);
  assert.equal(store.isAssignedToArchivedTask('s1'), false);
});

test('task links default to empty and round-trip via set/getLinks', () => {
  const store = new TaskStore(tmpFile());
  const t = store.createTask({ name: 'Login' });
  assert.deepEqual(store.getLinks(t.id), []);
  const links = [{ type: 'jira', key: 'ENT-1', url: 'https://x/ENT-1' }];
  assert.equal(store.setLinks(t.id, links), true);
  assert.deepEqual(store.getLinks(t.id), links);
});

test('setLinks replaces the whole list and persists across reload', () => {
  const f = tmpFile();
  const store = new TaskStore(f);
  const t = store.createTask({ name: 'Login' });
  store.setLinks(t.id, [{ type: 'jira', key: 'ENT-1' }]);
  store.setLinks(t.id, [{ type: 'jira', key: 'ENT-2' }]);
  const reloaded = new TaskStore(f);
  assert.deepEqual(reloaded.getLinks(t.id), [{ type: 'jira', key: 'ENT-2' }]);
});

test('setLinks/getLinks on an unknown task id are safe', () => {
  const store = new TaskStore(tmpFile());
  assert.equal(store.setLinks('nope', []), false);
  assert.deepEqual(store.getLinks('nope'), []);
});

test('prLinks lists pr links with their task id', () => {
  const store = new TaskStore(tmpFile());
  const t = store.createTask({ name: 'Login' });
  store.setLinks(t.id, [
    { type: 'jira', key: 'ENT-1' },
    { type: 'pr', url: 'https://github.com/a/b/pull/1', repo: 'a/b', number: 1 },
  ]);
  assert.deepEqual(store.prLinks(), [{ ownerId: t.id, url: 'https://github.com/a/b/pull/1', number: 1, checkStatus: undefined, headSha: undefined, dirty: undefined, unresolvedCount: undefined }]);
});

test('prLinks flags an archived task\'s links until it is restored', () => {
  const store = new TaskStore(tmpFile());
  const t = store.createTask({ name: 'Login' });
  store.setLinks(t.id, [{ type: 'pr', url: 'https://github.com/a/b/pull/1', number: 1 }]);
  store.archiveTask(t.id);
  assert.equal(store.prLinks()[0].archived, true);
  assert.equal(store.isArchived(t.id), true);
  store.unarchiveTask(t.id);
  assert.equal(store.prLinks()[0].archived, undefined);
  assert.equal(store.isArchived(t.id), false);
});

test('updateLinkStatus writes checkStatus/headSha/dirty onto the matching pr link only', () => {
  const store = new TaskStore(tmpFile());
  const t = store.createTask({ name: 'Login' });
  store.setLinks(t.id, [
    { type: 'jira', key: 'ENT-1' },
    { type: 'pr', url: 'https://github.com/a/b/pull/1', repo: 'a/b', number: 1 },
  ]);
  assert.equal(store.updateLinkStatus(t.id, 'https://github.com/a/b/pull/1', 'passing', true, '2026-06-16T00:00:00Z', undefined, '293558cba987'), true);
  const links = store.getLinks(t.id);
  assert.equal(links.find((l) => l.type === 'pr').checkStatus, 'passing');
  assert.equal(links.find((l) => l.type === 'pr').headSha, '293558cba987');
  assert.equal(links.find((l) => l.type === 'pr').dirty, true);
  assert.equal(links.find((l) => l.type === 'jira').checkStatus, undefined);
  assert.equal(store.updateLinkStatus(t.id, 'https://github.com/a/b/pull/1', 'passing', true, '2026-06-16T01:00:00Z'), false);
  assert.equal(store.getLinks(t.id).find((l) => l.type === 'pr').headSha, '293558cba987');
});

test('updateLinkStatus is a no-op for an unknown task or url', () => {
  const store = new TaskStore(tmpFile());
  const t = store.createTask({ name: 'Login' });
  store.setLinks(t.id, [{ type: 'pr', url: 'https://github.com/a/b/pull/1', repo: 'a/b', number: 1 }]);
  assert.equal(store.updateLinkStatus('nope', 'https://github.com/a/b/pull/1', 'passing', false, 'x'), false);
  assert.equal(store.updateLinkStatus(t.id, 'https://github.com/a/b/pull/999', 'passing', false, 'x'), false);
});

test('updateLinkStatus returns false when checkStatus AND dirty are unchanged (but still refreshes the in-memory fetch time)', () => {
  const store = new TaskStore(tmpFile());
  const t = store.createTask({ name: 'Login' });
  store.setLinks(t.id, [{ type: 'pr', url: 'https://github.com/a/b/pull/1', repo: 'a/b', number: 1 }]);
  assert.equal(store.updateLinkStatus(t.id, 'https://github.com/a/b/pull/1', 'passing', false, '2026-06-16T00:00:00Z'), true);
  assert.equal(store.updateLinkStatus(t.id, 'https://github.com/a/b/pull/1', 'passing', false, '2026-06-16T01:00:00Z'), false);
  const link = store.getLinks(t.id).find((l) => l.type === 'pr');
  assert.equal(link.checkStatus, 'passing');
  assert.equal(link.checkStatusFetchedAt, '2026-06-16T01:00:00Z');
});

test('updateLinkStatus returns true when only dirty changes (checkStatus stable)', () => {
  const store = new TaskStore(tmpFile());
  const t = store.createTask({ name: 'Login' });
  store.setLinks(t.id, [{ type: 'pr', url: 'https://github.com/a/b/pull/1', repo: 'a/b', number: 1 }]);
  assert.equal(store.updateLinkStatus(t.id, 'https://github.com/a/b/pull/1', 'pending', false, 'x'), true);
  assert.equal(store.updateLinkStatus(t.id, 'https://github.com/a/b/pull/1', 'pending', true, 'y'), true);
});

test('updateLinkStatus writes unresolvedCount but excludes it from the changed check (renders nowhere, so it must not force a graph rebuild)', () => {
  const store = new TaskStore(tmpFile());
  const t = store.createTask({ name: 'Login' });
  store.setLinks(t.id, [{ type: 'pr', url: 'https://github.com/a/b/pull/1', repo: 'a/b', number: 1 }]);
  assert.equal(store.updateLinkStatus(t.id, 'https://github.com/a/b/pull/1', 'pending', false, 'x', 2), true);
  assert.equal(store.getLinks(t.id).find((l) => l.type === 'pr').unresolvedCount, 2);
  // same checkStatus/dirty, unresolvedCount alone changes -> still written, but NOT reported changed
  assert.equal(store.updateLinkStatus(t.id, 'https://github.com/a/b/pull/1', 'pending', false, 'y', 5), false);
  assert.equal(store.getLinks(t.id).find((l) => l.type === 'pr').unresolvedCount, 5);
  // a genuine checkStatus change alongside a stable unresolvedCount still reports changed
  assert.equal(store.updateLinkStatus(t.id, 'https://github.com/a/b/pull/1', 'failing', false, 'z', 5), true);
});

const PR = 'https://github.com/a/b/pull/1';

function countingStore(file = tmpFile()) {
  const store = new TaskStore(file);
  const t = store.createTask({ name: 'Login' });
  store.setLinks(t.id, [{ type: 'pr', url: PR, repo: 'a/b', number: 1 }]);
  store.updateLinkStatus(t.id, PR, 'passing', false, '2026-06-16T00:00:00Z', 0, 'aaa111');
  store.flushLinkStatus();
  let writes = 0;
  const save = store._save.bind(store);
  store._save = () => { writes += 1; save(); };
  return { store, t, file, writes: () => writes };
}

test('a poll pass with no status change writes nothing', () => {
  const { store, t, file, writes } = countingStore();
  const before = fs.readFileSync(file, 'utf8');
  for (const at of ['01', '02', '03']) store.updateLinkStatus(t.id, PR, 'passing', false, `2026-06-16T${at}:00:00Z`, 0, 'aaa111');
  assert.equal(store.flushLinkStatus(), false);
  assert.equal(writes(), 0);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  assert.equal(store.getLinks(t.id)[0].checkStatusFetchedAt, '2026-06-16T03:00:00Z');
});

test('a poll pass with changes writes once, for each persisted field', () => {
  for (const [checkStatus, dirty, unresolved, sha] of [
    ['failing', false, 0, 'aaa111'],
    ['passing', true, 0, 'aaa111'],
    ['passing', false, 2, 'aaa111'],
    ['passing', false, 0, 'bbb222'],
  ]) {
    const { store, t, file, writes } = countingStore();
    store.updateLinkStatus(t.id, PR, checkStatus, dirty, '2026-06-16T01:00:00Z', unresolved, sha);
    store.updateLinkStatus(t.id, PR, checkStatus, dirty, '2026-06-16T02:00:00Z', unresolved, sha);
    assert.equal(store.flushLinkStatus(), true);
    assert.equal(store.flushLinkStatus(), false);
    assert.equal(writes(), 1);
    const link = JSON.parse(fs.readFileSync(file, 'utf8')).tasks[0].links[0];
    assert.deepEqual([link.checkStatus, link.dirty, link.unresolvedCount, link.headSha], [checkStatus, dirty, unresolved, sha]);
  }
});

test('any save during a pass covers pending status, so the flush does not write again', () => {
  const { store, t, writes } = countingStore();
  store.updateLinkStatus(t.id, PR, 'failing', false, '2026-06-16T01:00:00Z', 0, 'aaa111');
  store.setLinks(t.id, store.getLinks(t.id));
  assert.equal(store.flushLinkStatus(), false);
  assert.equal(writes(), 1);
});

test('the fetch time is never persisted and is absent after a restart', () => {
  const { store, t, file } = countingStore();
  store.setLinks(t.id, store.getLinks(t.id));
  assert.equal(store.getLinks(t.id)[0].checkStatusFetchedAt, '2026-06-16T00:00:00Z');
  assert.equal('checkStatusFetchedAt' in JSON.parse(fs.readFileSync(file, 'utf8')).tasks[0].links[0], false);

  const reloaded = new TaskStore(file);
  const link = reloaded.getLinks(t.id)[0];
  assert.equal(link.checkStatusFetchedAt, undefined);
  assert.deepEqual([link.checkStatus, link.dirty, link.unresolvedCount, link.headSha], ['passing', false, 0, 'aaa111']);
  assert.equal(reloaded.updateLinkStatus(t.id, PR, 'passing', false, '2026-06-16T05:00:00Z', 0, 'aaa111'), false);
  assert.equal(reloaded.flushLinkStatus(), false);
  assert.equal(reloaded.getLinks(t.id)[0].checkStatusFetchedAt, '2026-06-16T05:00:00Z');
});

function sweepStore() {
  const file = tmpFile();
  const store = new TaskStore(file);
  const t = store.createTask({ name: 'Login' });
  const urls = [1, 2, 3].map((n) => `https://github.com/a/b/pull/${n}`);
  store.setLinks(t.id, urls.map((url, i) => ({ type: 'pr', url, repo: 'a/b', number: i + 1, checkStatus: 'pending' })));
  let writes = 0;
  const save = store._save.bind(store);
  store._save = () => { writes += 1; save(); };
  return { store, t, file, urls, writes: () => writes };
}

test('a poll pass mixing merged-link removals and a status change writes once', async () => {
  const { store, t, file, urls, writes } = sweepStore();
  await batchLinkStatusWrites([store], async () => {
    assert.equal(store.removePolledPrLink(t.id, urls[0]), true);
    assert.equal(store.removePolledPrLink(t.id, urls[1]), true);
    assert.equal(store.removePolledPrLink(t.id, urls[1]), false);
    store.updateLinkStatus(t.id, urls[2], 'passing', false, 'now', 0, 'aaa111');
    assert.equal(writes(), 0);
  });
  assert.equal(writes(), 1);
  const stored = JSON.parse(fs.readFileSync(file, 'utf8')).tasks[0].links;
  assert.deepEqual(stored.map((l) => [l.url, l.checkStatus]), [[urls[2], 'passing']]);
});

test('a poll pass that throws still writes its pending changes once', async () => {
  const { store, t, file, urls, writes } = sweepStore();
  await assert.rejects(batchLinkStatusWrites([store], async () => {
    store.removePolledPrLink(t.id, urls[0]);
    store.updateLinkStatus(t.id, urls[1], 'failing', false, 'now', 0, 'aaa111');
    throw new Error('gh failed');
  }), /gh failed/);
  assert.equal(writes(), 1);
  const stored = JSON.parse(fs.readFileSync(file, 'utf8')).tasks[0].links;
  assert.deepEqual(stored.map((l) => l.checkStatus), ['failing', 'pending']);
});

test('a poll pass with nothing to change writes nothing', async () => {
  const { store, t, urls, writes } = sweepStore();
  store.updateLinkStatus(t.id, urls[0], 'pending', false, 'a', 0, 'aaa111');
  store.flushLinkStatus();
  const before = writes();
  await batchLinkStatusWrites([store], async () => {
    store.updateLinkStatus(t.id, urls[0], 'pending', false, 'b', 0, 'aaa111');
    store.removePolledPrLink(t.id, 'https://github.com/a/b/pull/99');
  });
  assert.equal(writes(), before);
});

test('a fetch time left on disk by an older version is dropped on load', () => {
  const file = tmpFile();
  fs.writeFileSync(file, JSON.stringify({ tasks: [{ id: 't1', name: 'Login', links: [{ type: 'pr', url: PR, checkStatus: 'passing', checkStatusFetchedAt: 'old' }] }] }));
  const store = new TaskStore(file);
  assert.equal(store.getLinks('t1')[0].checkStatusFetchedAt, undefined);
  assert.equal(store.getLinks('t1')[0].checkStatus, 'passing');
});

test('deleteTask removes the task, its order slot, its session order and unassigns its sessions', () => {
  const file = tmpFile();
  const store = new TaskStore(file);
  const a = store.createTask({ name: 'Alpha', sessionId: 's1' });
  const b = store.createTask({ name: 'Beta', sessionId: 's2' });
  assert.deepEqual(store.deleteTask(a.id), ['s1']);
  const snap = new TaskStore(file).snapshot();
  assert.deepEqual(snap.tasks.map((t) => t.id), [b.id]);
  assert.deepEqual(snap.order, ['adhoc', b.id]);
  assert.equal(snap.assignments.s1, undefined);
  assert.equal(snap.assignments.s2, b.id);
  assert.equal(snap.sessionOrder[a.id], undefined);
});

test('deleteTask on an unknown id is a null no-op', () => {
  const store = new TaskStore(tmpFile());
  assert.equal(store.deleteTask('t_nope'), null);
});

// Core no longer understands TODOs (the todos extension owns them), but it keeps
// the raw `todos` value from the file as an opaque pass-through.
test('snapshot() has no todos; a legacy todos value survives load/save unchanged', () => {
  const file = tmpFile();
  const legacy = { t_gone: [{ id: 'td_x', text: 'orphan', createdAt: 9 }], adhoc: [{ id: 'td_y', text: 'keep', createdAt: 1 }] };
  fs.writeFileSync(file, JSON.stringify({ tasks: [], order: ['adhoc'], assignments: {}, sessionOrder: {}, todos: legacy }));
  const store = new TaskStore(file);
  assert.equal('todos' in store.snapshot(), false);
  store.createTask({ name: 'Work' }); // forces a save
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).todos, legacy);
});

test('a legacy todos value is dropped from memory once the file no longer has it, so a stale copy is not rewritten', () => {
  const file = tmpFile();
  const legacy = { adhoc: [{ id: 'td_y', text: 'keep', createdAt: 1 }] };
  fs.writeFileSync(file, JSON.stringify({ tasks: [], order: ['adhoc'], assignments: {}, sessionOrder: {}, todos: legacy }));
  const store = new TaskStore(file);
  const onDisk = JSON.parse(fs.readFileSync(file, 'utf8'));
  delete onDisk.todos;
  fs.writeFileSync(file, JSON.stringify(onDisk));
  store.createTask({ name: 'Work' });
  assert.equal('todos' in JSON.parse(fs.readFileSync(file, 'utf8')), false);
  store.createTask({ name: 'More' });
  assert.equal('todos' in JSON.parse(fs.readFileSync(file, 'utf8')), false);
});

test('a file without todos is saved without a todos key', () => {
  const file = tmpFile();
  const store = new TaskStore(file);
  store.createTask({ name: 'Work' });
  assert.equal('todos' in JSON.parse(fs.readFileSync(file, 'utf8')), false);
});


test('reorderTask move inserts before or after its target and persists the shifted order', () => {
  const file = tmpFile();
  const store = new TaskStore(file);
  const a = store.createTask({ name: 'A' });
  const b = store.createTask({ name: 'B' });
  const c = store.createTask({ name: 'C' });
  store.reorderTask(a.id, c.id, { move: true, after: true });
  assert.deepEqual(orderNames(store), ['adhoc', 'B', 'C', 'A']);
  store.reorderTask(a.id, b.id, { move: true });
  assert.deepEqual(orderNames(store), ['adhoc', 'A', 'B', 'C']);
  store.reorderTask(ADHOC, c.id, { move: true, after: true });
  assert.deepEqual(orderNames(new TaskStore(file)), ['A', 'B', 'C', 'adhoc']);
  assert.equal(store.reorderTask(a.id, a.id, { move: true }), false);
  assert.equal(store.reorderTask(a.id, 'missing', { move: true }), false);
});
