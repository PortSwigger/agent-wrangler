import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planTeardown, teardownFolders, removeWorktreeContainers, composeProjectName, devcontainerProjectOf } from './devcontainer-teardown.js';

// A worktree that no longer exists, so its path is compared as written.
const WT = '/work/trees/repo-job-1-fix';
const P = 'repo-job-1-fix_devcontainer';

// Docker as one machine holds it: the worktree's devcontainer project (app, a
// sidecar, a network, volumes, its image) beside things that are not its.
function machine() {
  return {
    containers: [
      { id: 'app', project: P, folder: WT, workdir: `${WT}/.devcontainer` },
      { id: 'db', project: P, folder: '', workdir: `${WT}/.devcontainer` },
      // The main checkout's devcontainer, and a long-running stack.
      { id: 'main-app', project: 'repo_devcontainer', folder: '/work/repo', workdir: '/work/repo/.devcontainer' },
      { id: 'stack-api', project: 'stack-s1', folder: '', workdir: '/work/stack' },
      // A test stack an agent started from inside the worktree: not a devcontainer.
      { id: 'fixture', project: 'docker-compose', folder: '', workdir: `${WT}/test/docker-compose` },
    ],
    volumes: [
      { name: `${P}_gradle-cache`, project: P },
      { name: `${P}_shell-history`, project: P },
      // Labelled with the project but named after the main checkout's: shared.
      { name: 'repo_devcontainer_claude-config', project: P },
      { name: 'repo_devcontainer_gradle-cache', project: 'repo_devcontainer' },
      { name: 'stack-s1_data', project: 'stack-s1' },
      { name: 'a'.repeat(64), project: '' },
    ],
    networks: [
      { id: 'n1', name: `${P}_default`, project: P },
      { id: 'n2', name: 'repo_devcontainer_default', project: 'repo_devcontainer' },
      { id: 'n3', name: 'kind', project: '' },
    ],
    images: [
      { tag: `${P}-app:latest`, project: P },
      { tag: 'repo_devcontainer-app:latest', project: 'repo_devcontainer' },
    ],
  };
}

test('composeProjectName / devcontainerProjectOf: the name the devcontainer CLI gives a folder', () => {
  assert.equal(composeProjectName('Repo.Job 1'), 'repojob1');
  assert.equal(devcontainerProjectOf('/work/trees/desktop-job-740ce584-simplefuzz-port'), 'desktop-job-740ce584-simplefuzz-port_devcontainer');
  assert.equal(devcontainerProjectOf('/work/trees/worktrees.noindex'), 'worktreesnoindex_devcontainer');
});

test('planTeardown: takes the whole of the worktree\'s own project and nothing else', () => {
  const plan = planTeardown(WT, machine());
  assert.deepEqual(plan.projects, [P]);
  assert.deepEqual(plan.containers, ['app', 'db']);
  assert.deepEqual(plan.networks, [{ id: 'n1', name: `${P}_default` }]);
  assert.deepEqual(plan.volumes, [`${P}_gradle-cache`, `${P}_shell-history`]);
  assert.deepEqual(plan.images, [`${P}-app:latest`]);
  assert.deepEqual(plan.skipped, []);
});

test('planTeardown: a project that lost its containers is found by the folder\'s name', () => {
  const m = machine();
  m.containers = m.containers.filter((c) => c.project !== P);
  const plan = planTeardown(WT, m);
  assert.deepEqual(plan.containers, []);
  assert.deepEqual(plan.volumes, [`${P}_gradle-cache`, `${P}_shell-history`]);
  assert.deepEqual(plan.networks.map((n) => n.name), [`${P}_default`]);
  assert.deepEqual(plan.images, [`${P}-app:latest`]);
});

test('planTeardown: nothing for a folder Docker holds nothing of', () => {
  const plan = planTeardown('/work/trees/repo-job-2-other', machine());
  assert.deepEqual([plan.containers, plan.networks, plan.volumes, plan.images, plan.projects], [[], [], [], [], []]);
});

test('planTeardown: a sibling folder whose name only starts the same is not the folder', () => {
  const m = machine();
  m.containers.push({ id: 'sib', project: `${P}2`, folder: `${WT}-2`, workdir: `${WT}-2/.devcontainer` });
  m.volumes.push({ name: `${P}2_gradle-cache`, project: `${P}2` });
  const plan = planTeardown(WT, m);
  assert.ok(!plan.containers.includes('sib'));
  assert.ok(!plan.volumes.includes(`${P}2_gradle-cache`));
});

test('planTeardown: a same-named project with a container from another folder keeps everything it shares', () => {
  const m = machine();
  // Another checkout with the same folder name elsewhere: same project name.
  m.containers.push({ id: 'elsewhere', project: P, folder: '/other/repo-job-1-fix', workdir: '/other/repo-job-1-fix/.devcontainer' });
  const plan = planTeardown(WT, m);
  assert.deepEqual(plan.containers, ['app', 'db'], 'only the folder\'s own containers');
  assert.deepEqual([plan.networks, plan.volumes, plan.images, plan.projects], [[], [], [], []]);
  assert.equal(plan.skipped[0].project, P);
});

test('planTeardown: a project the compose file names is every checkout\'s, so only the folder\'s containers go', () => {
  const m = machine();
  m.containers = [{ id: 'app', project: 'shared', folder: WT, workdir: `${WT}/.devcontainer` }];
  m.volumes = [{ name: 'shared_gradle-cache', project: 'shared' }];
  m.networks = [{ id: 'n9', name: 'shared_default', project: 'shared' }];
  m.images = [{ tag: 'shared-app:latest', project: 'shared' }];
  const plan = planTeardown(WT, m);
  assert.deepEqual(plan.containers, ['app']);
  assert.deepEqual([plan.networks, plan.volumes, plan.images], [[], [], []]);
});

test('planTeardown: a compose file at the repo root names the project after the folder, trusted only with a devcontainer in it', () => {
  const root = 'repo-job-1-fix';
  const m = { containers: [{ id: 'app', project: root, folder: WT, workdir: WT }], volumes: [{ name: `${root}_cache`, project: root }], networks: [], images: [] };
  assert.deepEqual(planTeardown(WT, m).volumes, [`${root}_cache`]);
  // No devcontainer container: it could be any stack run from the root.
  assert.deepEqual(planTeardown(WT, { ...m, containers: [] }).volumes, []);
  assert.deepEqual(planTeardown(WT, { ...m, containers: [{ id: 'x', project: root, folder: '', workdir: WT }] }).containers, []);
});

test('planTeardown: a devcontainer with no compose project loses its container only', () => {
  const plan = planTeardown(WT, { containers: [{ id: 'solo', project: '', folder: WT, workdir: '' }] });
  assert.deepEqual(plan.containers, ['solo']);
  assert.deepEqual(plan.projects, []);
});

// A docker double over machine(): answers the listings and records every call.
function fakeDocker(m = machine(), { fail = () => null } = {}) {
  const calls = [];
  const run = async (args, opts = {}) => {
    calls.push({ args, timeout: opts.timeout });
    const why = fail(args);
    if (why) throw new Error(why);
    if (args[0] === 'ps') return m.containers.map((c) => [c.id, c.project, c.folder, c.workdir].join('\t')).join('\n');
    if (args[0] === 'volume' && args[1] === 'ls') return m.volumes.map((v) => `${v.name}\t${v.project}`).join('\n');
    if (args[0] === 'network' && args[1] === 'ls') return m.networks.map((n) => `${n.id}\t${n.name}\t${n.project}`).join('\n');
    if (args[0] === 'image' && args[1] === 'ls') return m.images.map((i) => i.tag).join('\n');
    if (args[0] === 'image' && args[1] === 'inspect') return args.slice(4).map((t) => m.images.find((i) => i.tag === t)?.project || '').join('\n');
    return '';
  };
  const removals = () => calls.map((c) => c.args).filter((a) => a[0] === 'rm' || a[1] === 'rm');
  return { run, calls, removals };
}

test('teardownFolders: removes containers, then networks, volumes and the image, one at a time and never by compose', async () => {
  const d = fakeDocker();
  const res = await teardownFolders([WT], { run: d.run });
  assert.deepEqual(d.removals(), [
    ['rm', '-f', '-v', 'app', 'db'],
    ['network', 'rm', 'n1'],
    ['volume', 'rm', `${P}_gradle-cache`],
    ['volume', 'rm', `${P}_shell-history`],
    ['image', 'rm', `${P}-app:latest`],
  ]);
  assert.ok(!d.calls.some((c) => c.args[0] === 'compose' || c.args.includes('--force') || c.args.includes('prune')));
  assert.deepEqual(res.folders[0].removed, { containers: ['app', 'db'], networks: [`${P}_default`], volumes: [`${P}_gradle-cache`, `${P}_shell-history`], images: [`${P}-app:latest`] });
  assert.deepEqual(res.folders[0].failed, []);
  assert.ok(d.calls.every((c) => c.timeout === undefined || c.timeout > 0), 'every call is bounded');
});

test('teardownFolders: one removal Docker refuses does not stop the rest', async () => {
  const d = fakeDocker(machine(), { fail: (a) => (a[0] === 'network' && a[1] === 'rm' ? 'network has active endpoints' : a.includes(`${P}_gradle-cache`) && a[1] === 'rm' ? 'volume is in use' : null) });
  const res = await teardownFolders([WT], { run: d.run });
  assert.deepEqual(res.folders[0].removed.volumes, [`${P}_shell-history`]);
  assert.deepEqual(res.folders[0].removed.images, [`${P}-app:latest`]);
  assert.deepEqual(res.folders[0].failed.map((f) => [f.kind, f.name, f.why]), [['networks', `${P}_default`, 'network has active endpoints'], ['volumes', `${P}_gradle-cache`, 'volume is in use']]);
});

test('teardownFolders: Docker not answering is reported, not thrown, and nothing is removed', async () => {
  const d = fakeDocker(machine(), { fail: (a) => (a[0] === 'ps' ? 'docker ps took longer than 10s' : null) });
  assert.deepEqual(await teardownFolders([WT], { run: d.run }), { unreachable: 'docker ps took longer than 10s', folders: [] });
  assert.deepEqual(d.removals(), []);
});

test('teardownFolders: a folder that came back while Docker was listed is left alone', async () => {
  const d = fakeDocker();
  const res = await teardownFolders([WT], { run: d.run, stillWanted: () => false });
  assert.deepEqual(res.folders, []);
  assert.deepEqual(d.removals(), []);
});

test('teardownFolders: a dry run plans and removes nothing; a clean folder is not reported', async () => {
  const d = fakeDocker();
  const res = await teardownFolders([WT, '/work/trees/repo-job-2-other'], { run: d.run, dryRun: true });
  assert.deepEqual(res.folders.map((f) => f.folder), [WT]);
  assert.deepEqual(res.folders[0].volumes, [`${P}_gradle-cache`, `${P}_shell-history`]);
  assert.deepEqual(d.removals(), []);
});

test('teardownFolders: no folders asks Docker nothing', async () => {
  const d = fakeDocker();
  assert.deepEqual(await teardownFolders([], { run: d.run }), { folders: [] });
  assert.deepEqual(await teardownFolders(['relative/path'], { run: d.run }), { folders: [] });
  assert.equal(d.calls.length, 0);
});

test('removeWorktreeContainers: removes the folder\'s containers, sidecars included, and nothing else', async () => {
  const d = fakeDocker();
  assert.deepEqual(await removeWorktreeContainers(WT, { run: d.run }), ['app', 'db']);
  assert.deepEqual(d.calls.map((c) => c.args[0]), ['ps', 'rm'], 'one listing, one removal: volumes and the image wait for the folder to be gone');
  assert.ok(d.calls[0].args.includes('-a'), 'finds stopped containers too: archive has usually stopped the app');
});

test('removeWorktreeContainers: no-op when no container ever ran for the dir', async () => {
  const d = fakeDocker({ ...machine(), containers: [] });
  assert.deepEqual(await removeWorktreeContainers(WT, { run: d.run }), []);
  assert.equal(d.calls.length, 1);
});

test('removeWorktreeContainers: degrades to [] when docker errors (never breaks the removal it follows)', async () => {
  const run = async () => { throw new Error('docker daemon not running'); };
  assert.deepEqual(await removeWorktreeContainers(WT, { run }), []);
});
