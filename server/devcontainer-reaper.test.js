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

// --- The ledger: sightings while a worktree is there, proof once it is gone. ---

// The harness above with a ledger double and a fake `docker ps` of devcontainers.
function withLedger(opts = {}) {
  const h = harness(opts);
  h.ledger = { observed: [], forgotten: [], recorded: opts.recorded || [] };
  h.ledger.observe = (containers, o) => h.ledger.observed.push({ containers, worktreeOf: o.worktreeOf });
  h.ledger.forget = (folder) => h.ledger.forgotten.push(folder);
  h.ledger.worktrees = () => h.ledger.recorded;
  h.lists = 0;
  h.listing = [{ id: 'app', project: 'p', folder: LIVE, workdir: `${LIVE}/.devcontainer` }];
  h.reaper = createDevcontainerReaper({
    folders: () => h.folders,
    ledger: h.ledger,
    exists: (p) => h.present.has(p),
    realpath: (p) => (opts.real || {})[p] || p,
    now: () => h.time,
    say: (line) => h.said.push(line),
    list: async () => { h.lists++; if (h.listFails) throw new Error('Cannot connect to the Docker daemon'); return h.listing; },
    teardown: async (wanted, o) => { h.asked.push(wanted); h.opts = o; return h.result(wanted); },
  });
  return h;
}

test('sweep: while a watched worktree is on disk, tells the ledger which devcontainers Docker has', async () => {
  const h = withLedger({ present: ['/work/trees', LIVE, GONE] });
  await h.reaper.sweep();
  assert.equal(h.lists, 1);
  assert.deepEqual(h.ledger.observed[0].containers, h.listing);
  assert.equal(h.ledger.observed[0].worktreeOf(LIVE), LIVE);
  assert.equal(h.ledger.observed[0].worktreeOf('/some/other/checkout'), null);
  assert.deepEqual(h.asked, [], 'and removes nothing');
});

test('sweep: a folder Docker spelled through a symlink is the watched worktree it resolves to', async () => {
  const h = withLedger({ present: ['/work/trees', LIVE], folders: [LIVE], real: { [LIVE]: '/private/work/trees/repo-job-2-live' } });
  await h.reaper.sweep();
  assert.equal(h.ledger.observed[0].worktreeOf('/private/work/trees/repo-job-2-live'), LIVE);
});

test('sweep: asks Docker nothing when no watched worktree is on disk and none is missing', async () => {
  const h = withLedger({ folders: [], present: ['/work/trees'] });
  await h.reaper.sweep();
  assert.equal(h.lists, 0);
  assert.deepEqual(h.asked, []);
});

test('sweep: Docker not answering a sighting backs off without a word', async () => {
  const h = withLedger({ present: ['/work/trees', LIVE, GONE] });
  h.listFails = true;
  await h.reaper.sweep();
  h.time += 60 * 1000;
  await h.reaper.sweep();
  assert.equal(h.lists, 1);
  assert.deepEqual(h.said, []);
  h.listFails = false;
  h.time += 5 * 60 * 1000;
  await h.reaper.sweep();
  assert.equal(h.ledger.observed.length, 1);
});

test('sweep: a removal is handed the ledger, and lists Docker itself instead of a second sighting', async () => {
  const h = withLedger();
  await h.reaper.sweep();
  assert.equal(h.opts.ledger, h.ledger);
  assert.equal(h.opts.worktreeOf(GONE), GONE);
  assert.equal(h.lists, 0);
});

test('sweep: a worktree is forgotten once nothing more will be removed for it, and not before', async () => {
  const failing = (wanted) => ({ folders: wanted.map((f) => ({ ...removedAll(f), failed: [{ kind: 'volumes', name: 'v3', why: 'in use' }] })) });
  const h = withLedger({ result: failing });
  await h.reaper.sweep();
  assert.deepEqual(h.ledger.forgotten, [], 'a failed removal keeps the record: by the retry no container is left as proof');
  h.result = (wanted) => ({ folders: wanted.map(removedAll) });
  h.time += 10 * 60 * 1000;
  await h.reaper.sweep();
  assert.deepEqual(h.ledger.forgotten, [GONE]);
});

test('sweep: Docker not answering, or the folder coming back, forgets nothing', async () => {
  const h = withLedger({ result: () => ({ unreachable: 'down', folders: [] }) });
  await h.reaper.sweep();
  assert.deepEqual(h.ledger.forgotten, []);
  const back = withLedger();
  back.result = () => { back.present.add(GONE); return { folders: [] }; };
  await back.reaper.sweep();
  assert.deepEqual(back.ledger.forgotten, []);
});

test('sweep: a worktree the ledger holds a record for is watched after its session record is gone', async () => {
  const h = withLedger({ folders: [], recorded: [GONE] });
  await h.reaper.sweep();
  assert.deepEqual(h.asked, [[GONE]]);
});

test('sweep: says what it left alone and why', async () => {
  const left = (folder) => ({ folder, projects: [], skipped: [{ project: 'repo-job-1-fix_devcontainer', why: 'nothing recorded that this worktree ran it (2 volumes left)' }], removed: { containers: [], networks: [], volumes: [], images: [] }, failed: [] });
  const h = withLedger({ result: (wanted) => ({ folders: wanted.map(left) }) });
  await h.reaper.sweep();
  assert.equal(h.said[0], `[devcontainer-reaper] ${GONE} is gone: left repo-job-1-fix_devcontainer alone: nothing recorded that this worktree ran it (2 volumes left)`);
});

test('watching: names the watched worktree a folder is, as of now', () => {
  const h = withLedger({ present: ['/work/trees', LIVE, GONE] });
  const worktreeOf = h.reaper.watching();
  assert.equal(worktreeOf(GONE), GONE);
  assert.equal(worktreeOf('/work/trees/unwatched'), null);
});
