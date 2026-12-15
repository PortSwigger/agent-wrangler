import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDevcontainerReaper } from './devcontainer-reaper.js';

const GONE = '/work/trees/repo-job-1-fix';
const LIVE = '/work/trees/repo-job-2-live';
const removedAll = (folder) => ({ folder, projects: ['p'], skipped: [], removed: { containers: ['c'], networks: ['n'], volumes: ['v1', 'v2'], images: ['i'] }, failed: [] });

// A reaper over a fake disk (`present`: the paths that exist) and a fake
// teardown that records what it was asked to remove.
function harness({ folders = [GONE, LIVE], present = ['/work/trees', LIVE], result = (wanted) => ({ folders: wanted.map(removedAll) }) } = {}) {
  const h = { asked: [], said: [], present: new Set(present), time: 1000, folders, result };
  h.reaper = createDevcontainerReaper({
    folders: () => h.folders,
    exists: (p) => h.present.has(p),
    now: () => h.time,
    say: (line) => h.said.push(line),
    teardown: async (wanted, opts) => { h.asked.push(wanted); h.opts = opts; return h.result(wanted); },
  });
  return h;
}

test('sweep: removes the devcontainer of a worktree whose folder is gone, and never asks about a live one', async () => {
  const h = harness();
  await h.reaper.sweep();
  assert.deepEqual(h.asked, [[GONE]]);
  assert.match(h.said[0], /repo-job-1-fix is gone: removed 1 container, 1 network, 2 volumes, 1 image \(project p\)/);
});

test('sweep: asks Docker nothing while every worktree is still there', async () => {
  const h = harness({ present: ['/work/trees', LIVE, GONE] });
  await h.reaper.sweep();
  assert.deepEqual(h.asked, []);
});

test('sweep: a missing parent directory is an unmounted disk, not a removed worktree', async () => {
  const h = harness({ present: [] });
  await h.reaper.sweep();
  assert.deepEqual(h.asked, []);
});

test('sweep: a folder dealt with is not asked about again, until it comes back and goes again', async () => {
  const h = harness();
  await h.reaper.sweep();
  await h.reaper.sweep();
  assert.equal(h.asked.length, 1);
  h.present.add(GONE);
  await h.reaper.sweep();
  h.present.delete(GONE);
  await h.reaper.sweep();
  assert.equal(h.asked.length, 2);
});

test('sweep: a folder Docker held nothing of is settled quietly', async () => {
  const h = harness({ result: () => ({ folders: [] }) });
  await h.reaper.sweep();
  await h.reaper.sweep();
  assert.equal(h.asked.length, 1);
  assert.deepEqual(h.said, []);
});

test('sweep: a failed removal is tried again later, not every tick', async () => {
  const h = harness({ result: (wanted) => ({ folders: wanted.map((f) => ({ ...removedAll(f), failed: [{ kind: 'volumes', name: 'v3', why: 'docker volume took longer than 180s' }] })) }) });
  await h.reaper.sweep();
  assert.match(h.said[0], /could not remove v3 \(docker volume took longer than 180s\)/);
  h.time += 60 * 1000;
  await h.reaper.sweep();
  assert.equal(h.asked.length, 1);
  h.time += 10 * 60 * 1000;
  await h.reaper.sweep();
  assert.equal(h.asked.length, 2);
});

test('sweep: Docker not answering backs off, says so once, and settles nothing', async () => {
  const h = harness({ result: () => ({ unreachable: 'Cannot connect to the Docker daemon', folders: [] }) });
  await h.reaper.sweep();
  h.time += 60 * 1000;
  await h.reaper.sweep();
  assert.equal(h.asked.length, 1, 'not asked again inside the back-off');
  assert.equal(h.said.length, 1);
  h.result = (wanted) => ({ folders: wanted.map(removedAll) });
  h.time += 5 * 60 * 1000;
  await h.reaper.sweep();
  assert.equal(h.asked.length, 2);
  assert.match(h.said[1], /removed 1 container/);
});

test('sweep: a worktree whose session record is deleted before Docker answers is still dealt with', async () => {
  const h = harness({ result: () => ({ unreachable: 'down', folders: [] }) });
  await h.reaper.sweep();
  h.folders = [];
  h.result = (wanted) => ({ folders: wanted.map(removedAll) });
  h.time += 5 * 60 * 1000;
  await h.reaper.sweep();
  assert.deepEqual(h.asked, [[GONE], [GONE]]);
});

test('kick: sweeps at once, even inside Docker\'s back-off', async () => {
  const h = harness({ result: () => ({ unreachable: 'down', folders: [] }) });
  await h.reaper.sweep();
  h.result = (wanted) => ({ folders: wanted.map(removedAll) });
  await h.reaper.kick();
  assert.equal(h.asked.length, 2);
});

test('sweep: a folder removed while a sweep runs is taken by a second pass, and sweeps never overlap', async () => {
  const h = harness();
  let release;
  let inFlight = 0;
  let overlapped = false;
  h.result = async (wanted) => {
    if (++inFlight > 1) overlapped = true;
    if (!release) await new Promise((r) => { release = r; });
    inFlight--;
    return { folders: wanted.map(removedAll) };
  };
  const first = h.reaper.sweep();
  await new Promise((r) => setImmediate(r));
  h.present.delete(LIVE);
  const second = h.reaper.sweep();
  release();
  await Promise.all([first, second]);
  assert.deepEqual(h.asked, [[GONE], [LIVE]]);
  assert.equal(overlapped, false);
});

test('sweep: hands teardown a check that the folder is still gone, and survives teardown throwing', async () => {
  const h = harness();
  await h.reaper.sweep();
  assert.equal(h.opts.stillWanted(GONE), true);
  h.present.add(GONE);
  assert.equal(h.opts.stillWanted(GONE), false);
  const t = harness({ result: () => { throw new Error('boom'); } });
  await t.reaper.sweep();
  assert.match(t.said[0], /sweep failed: boom/);
});
