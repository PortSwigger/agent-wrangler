import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';

// Removing what a worktree's devcontainer left in Docker: its containers, and
// for the compose project that is the worktree's own, the networks, the
// `<project>_…` volumes and the image compose built for it.
//
// A leaf: node builtins only. Two callers share it. The `worktree-remove`
// handler takes the containers down before git deletes the folder
// (removeWorktreeContainers), and the reaper
// (devcontainer-reaper.js) takes everything once the folder is gone, however it
// went.
//
// What may be removed is decided by planTeardown, a pure function over four
// listings, so the rules are tested without Docker:
//
//   - A container is the folder's when its `devcontainer.local_folder` label is
//     the folder, or it has no such label and its compose working directory is
//     inside the folder (a sidecar of the devcontainer's project).
//   - A compose project is looked at only when one of the folder's devcontainer
//     containers carries it, or its name is the one the devcontainer CLI gives a
//     folder (`<folder name>_devcontainer`). Any other compose stack started
//     from inside the folder is never touched.
//   - Networks, volumes and images go only for a project named after the folder
//     and only while every container of that project is the folder's. A project
//     named by the compose file (`name:`) is the same project in every
//     checkout, so only the folder's own containers are removed from it.
//   - Volumes by the project label AND the `<project>_` name; images by the
//     project label AND the `<project>-` tag, removed by tag and never forced,
//     so Docker refuses one a container still uses. Base images and build cache
//     are not looked at.
//
// Never `docker compose down`: it takes the project's file from disk, which is
// gone, and `-v` would take volumes the project only borrows.

const LIST_TIMEOUT_MS = 10 * 1000;
const STOP_TIMEOUT_MS = 30 * 1000;
// A volume holding a build cache of a few GB can take Docker Desktop well over
// 20s to delete. The reaper is in no hurry, and nothing waits on it.
const REMOVE_TIMEOUT_MS = 3 * 60 * 1000;

const PROJECT = 'com.docker.compose.project';
const FOLDER = 'devcontainer.local_folder';
const WORKDIR = 'com.docker.compose.project.working_dir';

// Every call is bounded: a daemon that is down fails at once, one that hangs is
// killed at the timeout. Rejects with a one-line reason.
export const dockerRun = (args, { timeout = LIST_TIMEOUT_MS } = {}) => new Promise((resolve, reject) => {
  execFile('docker', args, { timeout, killSignal: 'SIGKILL', maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
    if (!err) return resolve(String(stdout));
    const line = String(stderr || '').trim().split('\n').filter(Boolean).pop();
    reject(new Error(err.killed ? `docker ${args[0]} took longer than ${Math.round(timeout / 1000)}s` : line || String(err.message).split('\n')[0]));
  });
});

const lines = (out) => String(out || '').split('\n').filter((l) => l.trim());
const cells = (out) => lines(out).map((l) => l.split('\t').map((c) => c.trim()));
const short = (e) => String(e?.message || e).split('\n')[0].slice(0, 200);

export async function listContainers(run = dockerRun) {
  const out = await run(['ps', '-a', '--no-trunc', '--format', `{{.ID}}\t{{.Label "${PROJECT}"}}\t{{.Label "${FOLDER}"}}\t{{.Label "${WORKDIR}"}}`]);
  return cells(out).map(([id, project = '', folder = '', workdir = '']) => ({ id, project, folder, workdir }));
}

async function listVolumes(run) {
  return cells(await run(['volume', 'ls', '--format', `{{.Name}}\t{{.Label "${PROJECT}"}}`])).map(([name, project = '']) => ({ name, project }));
}

async function listNetworks(run) {
  return cells(await run(['network', 'ls', '--no-trunc', '--format', `{{.ID}}\t{{.Name}}\t{{.Label "${PROJECT}"}}`])).map(([id, name, project = '']) => ({ id, name, project }));
}

// `docker image ls` cannot print a label, so: the tags of every image compose
// built, narrowed by name to the projects asked about, then one inspect for the
// label itself. An image deleted between the two calls fails the inspect, and
// with it the pass, which is tried again later.
async function listImages(run, projects) {
  const tags = lines(await run(['image', 'ls', '--filter', `label=${PROJECT}`, '--format', '{{.Repository}}:{{.Tag}}']))
    .map((t) => t.trim()).filter((t) => !t.includes('<none>') && projects.some((p) => t.startsWith(`${p}-`)));
  if (!tags.length) return [];
  const labels = String(await run(['image', 'inspect', '--format', `{{index .Config.Labels "${PROJECT}"}}`, ...tags])).split('\n');
  return tags.map((tag, i) => ({ tag, project: (labels[i] || '').trim() }));
}

// The compose project name for a directory name, as compose v2 and the
// devcontainer CLI derive it: lower-cased, anything outside [a-z0-9_-] dropped.
export const composeProjectName = (name) => String(name || '').toLowerCase().replace(/[^-_a-z0-9]/g, '');

// The project the devcontainer CLI starts for a folder whose compose file sits
// in `.devcontainer/`, which is the name its leftovers are found by once no
// container is left to say so.
export function devcontainerProjectOf(folder) {
  const base = composeProjectName(path.basename(path.resolve(folder)));
  return base ? `${base}_devcontainer` : '';
}

// The spellings Docker may have recorded for a folder: as given, and resolved
// through symlinks while it still exists.
function spellings(folder) {
  const given = path.resolve(folder);
  try { return [...new Set([given, fs.realpathSync(given)])]; } catch { return [given]; }
}

const inside = (roots, p) => !!p && roots.some((r) => p === r || p.startsWith(r + path.sep));

export function planTeardown(folder, { containers = [], volumes = [], networks = [], images = [] } = {}) {
  const roots = spellings(folder);
  const belongs = (c) => (c.folder ? roots.includes(c.folder) : inside(roots, c.workdir));
  const devcontainers = containers.filter((c) => c.folder && roots.includes(c.folder));
  const named = devcontainerProjectOf(folder);
  const base = composeProjectName(path.basename(roots[0]));
  const seen = new Set(devcontainers.map((c) => c.project).filter(Boolean));
  // A compose file beside the repo root names the project after the folder
  // alone. That name is only trusted with a devcontainer container to back it:
  // without one it could be any stack someone ran from the root.
  const own = new Set([named, ...(seen.has(base) ? [base] : [])].filter(Boolean));
  const plan = { folder: roots[0], projects: [], containers: devcontainers.filter((c) => !c.project).map((c) => c.id), networks: [], volumes: [], images: [], skipped: [] };
  for (const project of new Set([...seen, ...own])) {
    const all = containers.filter((c) => c.project === project);
    const mine = all.filter(belongs);
    plan.containers.push(...mine.map((c) => c.id));
    if (mine.length < all.length) {
      plan.skipped.push({ project, why: 'another folder has containers in it' });
      continue;
    }
    if (!own.has(project)) {
      if (mine.length) plan.skipped.push({ project, why: 'not named after the folder, so its volumes and image may be shared' });
      continue;
    }
    const nets = networks.filter((n) => n.project === project);
    const vols = volumes.filter((v) => v.project === project && v.name.startsWith(`${project}_`));
    const imgs = images.filter((i) => i.project === project && i.tag.startsWith(`${project}-`));
    if (!mine.length && !nets.length && !vols.length && !imgs.length) continue;
    plan.projects.push(project);
    plan.networks.push(...nets.map((n) => ({ id: n.id, name: n.name })));
    plan.volumes.push(...vols.map((v) => v.name));
    plan.images.push(...imgs.map((i) => i.tag));
  }
  plan.containers = [...new Set(plan.containers)];
  return plan;
}

const nothing = (plan) => !plan.containers.length && !plan.networks.length && !plan.volumes.length && !plan.images.length;

async function carryOut(plan, run) {
  const removed = { containers: [], networks: [], volumes: [], images: [] };
  const failed = [];
  const attempt = async (kind, name, args, timeout) => {
    try { await run(args, { timeout }); removed[kind].push(name); } catch (e) { failed.push({ kind, name, why: short(e) }); }
  };
  // One thing per call after the containers: a volume Docker refuses must not
  // keep the next volume, or the image, from going.
  if (plan.containers.length) {
    try {
      // -v takes the containers' anonymous volumes with them; named ones stay.
      await run(['rm', '-f', '-v', ...plan.containers], { timeout: STOP_TIMEOUT_MS });
      removed.containers.push(...plan.containers);
    } catch (e) { failed.push({ kind: 'containers', name: `${plan.containers.length} container(s)`, why: short(e) }); }
  }
  for (const n of plan.networks) await attempt('networks', n.name, ['network', 'rm', n.id], REMOVE_TIMEOUT_MS);
  for (const v of plan.volumes) await attempt('volumes', v, ['volume', 'rm', v], REMOVE_TIMEOUT_MS);
  for (const tag of plan.images) await attempt('images', tag, ['image', 'rm', tag], REMOVE_TIMEOUT_MS);
  return { removed, failed };
}

// Everything the devcontainers of `folders` left in Docker. Never throws:
// `{ unreachable }` when Docker cannot be listed (not installed, down, hung),
// otherwise `{ folders: [{ folder, projects, removed, failed, skipped }] }` with
// one entry per folder that had something. `stillWanted(folder)` is asked again
// just before each folder's removals, so a folder that came back while Docker
// was being listed is left alone; `dryRun` plans and removes nothing.
export async function teardownFolders(folders, { run = dockerRun, stillWanted = () => true, dryRun = false } = {}) {
  const wanted = [...new Set((folders || []).filter((f) => typeof f === 'string' && path.isAbsolute(f)))];
  if (!wanted.length) return { folders: [] };
  let state;
  try {
    const containers = await listContainers(run);
    const volumes = await listVolumes(run);
    const networks = await listNetworks(run);
    const projects = [...new Set(wanted.flatMap((f) => [devcontainerProjectOf(f), composeProjectName(path.basename(f))]).filter(Boolean))];
    const images = await listImages(run, projects);
    state = { containers, volumes, networks, images };
  } catch (e) {
    return { unreachable: short(e), folders: [] };
  }
  const out = [];
  for (const folder of wanted) {
    const plan = planTeardown(folder, state);
    if (nothing(plan)) continue;
    if (dryRun) { out.push({ ...plan, removed: null, failed: [] }); continue; }
    if (!stillWanted(folder)) continue;
    out.push({ folder: plan.folder, projects: plan.projects, skipped: plan.skipped, ...await carryOut(plan, run) });
  }
  return { folders: out };
}

// The containers of a worktree that is about to be deleted, and nothing else:
// a running one that mounts the worktree's git admin dir makes
// `git worktree remove` fail. The rest of its project is the reaper's, once the
// folder is gone. Bounded and best-effort, so Docker being down or slow costs
// the removal a few seconds and never fails it. Returns the ids removed.
export async function removeWorktreeContainers(folder, { run = dockerRun } = {}) {
  try {
    const plan = planTeardown(folder, { containers: await listContainers(run) });
    if (!plan.containers.length) return [];
    await run(['rm', '-f', '-v', ...plan.containers], { timeout: STOP_TIMEOUT_MS });
    return plan.containers;
  } catch {
    return [];
  }
}
