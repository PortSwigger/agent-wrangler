import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createDevcontainerLedger } from './devcontainer-ledger.js';

const WT = '/work/trees/repo-job-1-fix';
const P = 'repo-job-1-fix_devcontainer';
const app = (folder = WT, project = P) => ({ id: `app-${folder}`, project, folder, workdir: `${folder}/.devcontainer` });

// A ledger over a fake clock and disk (`present`: the paths that exist), with
// every save counted. `file` is only a name here: nothing is read or written.
function harness({ present = ['/work/trees', WT, '/other', '/other/repo-job-1-fix'], stored = null } = {}) {
  const h = { time: 1000, present: new Set(present), saves: [] };
  h.ledger = createDevcontainerLedger({
    file: '/data/devcontainer-projects.json',
    now: () => h.time,
    exists: (p) => h.present.has(p),
    read: () => stored,
    write: (file, obj) => h.saves.push(JSON.parse(JSON.stringify(obj))),
  });
  return h;
}
const watching = (...folders) => ({ worktreeOf: (f) => (folders.includes(f) ? f : null) });

test('observe: records the folder and the project together, from a container that carries both', () => {
  const h = harness();
  h.ledger.observe([app(), { id: 'db', project: P, folder: '', workdir: `${WT}/.devcontainer` }, { id: 'solo', project: '', folder: WT, workdir: '' }], watching(WT));
  assert.deepEqual(h.ledger.claimsOf(WT), { claims: { [P]: { seenAt: 1000, others: [] } }, labels: [WT] });
  assert.deepEqual(h.saves.at(-1), { version: 1, projects: { [P]: { [WT]: { seenAt: 1000, worktree: WT } } } });
});

test('claimsOf: nothing for a folder no devcontainer was seen running for', () => {
  const h = harness();
  h.ledger.observe([app()], watching(WT));
  assert.deepEqual(h.ledger.claimsOf('/work/trees/repo-job-2-never-ran-docker'), { claims: {}, labels: [] });
  // Same base name, another place: the same project name, and no claim to it.
  assert.deepEqual(h.ledger.claimsOf('/elsewhere/repo-job-1-fix'), { claims: {}, labels: [] });
});

test('observe: a second folder seen in a project is kept as a rival, watched or not', () => {
  const h = harness();
  h.ledger.observe([app()], watching(WT));
  h.time = 2000;
  h.ledger.observe([app('/other/repo-job-1-fix')], watching(WT));
  assert.deepEqual(h.ledger.claimsOf(WT).claims[P], { seenAt: 1000, others: ['/other/repo-job-1-fix'] });
  // And it stays one after its container is gone, while its folder exists.
  h.ledger.observe([], watching(WT));
  assert.deepEqual(h.ledger.claimsOf(WT).claims[P].others, ['/other/repo-job-1-fix']);
});

test('observe: a rival seen first still counts against a worktree that used the name later', () => {
  const h = harness();
  h.ledger.observe([app('/other/repo-job-1-fix')], watching(WT));
  h.ledger.observe([app()], watching(WT));
  assert.deepEqual(h.ledger.claimsOf(WT).claims[P].others, ['/other/repo-job-1-fix']);
});

test('observe: an unwatched checkout that is gone is dropped; a watched worktree that is gone is kept', () => {
  const h = harness();
  h.ledger.observe([app(), app('/other/repo-job-1-fix')], watching(WT));
  h.present.delete('/other/repo-job-1-fix');
  h.present.delete(WT);
  h.ledger.observe([], watching(WT));
  assert.deepEqual(h.ledger.claimsOf(WT).claims[P], { seenAt: 1000, others: [] });
  assert.deepEqual(h.ledger.worktrees(), [WT]);
});

test('observe: an unmounted disk drops nothing', () => {
  const h = harness();
  h.ledger.observe([app('/other/repo-job-1-fix')], watching());
  h.present.delete('/other/repo-job-1-fix');
  h.present.delete('/other');
  h.ledger.observe([], watching());
  assert.deepEqual(h.saves.at(-1).projects[P], { '/other/repo-job-1-fix': { seenAt: 1000 } });
});

test('observe: the folder as Docker spelled it is tied to the watched worktree it is', () => {
  const h = harness();
  const real = '/private/work/trees/repo-job-1-fix';
  h.ledger.observe([app(real)], { worktreeOf: (f) => (f === real ? WT : null) });
  assert.deepEqual(h.ledger.claimsOf(WT), { claims: { [P]: { seenAt: 1000, others: [] } }, labels: [real] });
  assert.deepEqual(h.ledger.worktrees(), [WT]);
});

test('observe: a later sighting moves seenAt, saved at once only when something new was learnt', () => {
  const h = harness();
  h.ledger.observe([app()], watching(WT));
  assert.equal(h.saves.length, 1);
  h.time += 60 * 1000;
  h.ledger.observe([app()], watching(WT));
  assert.equal(h.saves.length, 1, 'the same sighting a minute later is not a write');
  assert.equal(h.ledger.claimsOf(WT).claims[P].seenAt, 61000, 'but it is remembered');
  h.time += 5 * 60 * 1000;
  h.ledger.observe([app()], watching(WT));
  assert.equal(h.saves.length, 2, 'five minutes on, the newer time is saved');
  h.ledger.observe([app(), app('/other/repo-job-1-fix')], watching(WT));
  assert.equal(h.saves.length, 3, 'a new folder is saved at once');
});

test('forget: drops the folder\'s records and leaves another folder\'s in the same project', () => {
  const h = harness();
  h.ledger.observe([app(), app('/other/repo-job-1-fix')], watching(WT));
  h.ledger.forget(WT);
  assert.deepEqual(h.ledger.claimsOf(WT), { claims: {}, labels: [] });
  assert.deepEqual(h.saves.at(-1).projects, { [P]: { '/other/repo-job-1-fix': { seenAt: 1000 } } });
  const saves = h.saves.length;
  h.ledger.forget(WT);
  assert.equal(h.saves.length, saves, 'nothing to forget is not a write');
});

test('a record survives a restart, and a damaged entry is ignored', () => {
  const stored = { version: 1, projects: { [P]: { [WT]: { seenAt: 500, worktree: WT }, 'relative/path': { seenAt: 1 }, '/bad/time': { seenAt: 'yesterday' } }, empty: {} } };
  const h = harness({ stored });
  assert.deepEqual(h.ledger.claimsOf(WT), { claims: { [P]: { seenAt: 500, others: [] } }, labels: [WT] });
  assert.deepEqual(h.ledger.worktrees(), [WT]);
});

test('writes a real file that a new ledger reads back', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aw-ledger-'));
  const file = path.join(dir, 'devcontainer-projects.json');
  const wt = path.join(dir, 'repo-job-1-fix');
  createDevcontainerLedger({ file, now: () => 42 }).observe([app(wt)], watching(wt));
  assert.deepEqual(createDevcontainerLedger({ file }).claimsOf(wt), { claims: { [P]: { seenAt: 42, others: [] } }, labels: [wt] });
  fs.rmSync(dir, { recursive: true, force: true });
});

test('a save that fails loses nothing held in memory', () => {
  const ledger = createDevcontainerLedger({ file: '/data/x.json', now: () => 1, exists: () => true, read: () => null, write: () => { throw new Error('disk full'); } });
  ledger.observe([app()], watching(WT));
  assert.equal(ledger.claimsOf(WT).claims[P].seenAt, 1);
});
