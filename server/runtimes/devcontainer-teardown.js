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
// listings and what the ledger (devcontainer-ledger.js) recorded of the folder,
// so the rules are tested without Docker:
//
//   - A container is the folder's when its `devcontainer.local_folder` label is
//     the folder, or it has no such label and its compose working directory is
//     inside the folder (a sidecar of the devcontainer's project).
//   - A compose project is the folder's only on proof that ties it to the
//     folder's full path: a devcontainer container of the folder that is in it
//     now, or the ledger's record of one seen in it earlier. A folder's name is
//     never proof: a checkout called the same thing somewhere else gets the
//     same project name. With no proof nothing of the project is touched, and
//     any other compose stack started from inside the folder is never looked at.
//   - Networks, volumes and images go only for a proven project that is also
//     named after the folder, and only while it is the folder's alone: every
//     container in it is the folder's, and no other folder was ever recorded in
//     it. A project named by the compose file (`name:`) is the same project in
//     every checkout, so only the folder's own containers are removed from it.
//   - A project proven by the record alone is left whole when any of its
//     volumes, networks or images was made after the devcontainer was last
//     seen: something else has used the name since.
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

// Every container, or with `devcontainersOnly` just those a devcontainer CLI
// started (the ones the ledger records).
export async function listContainers(run = dockerRun, { devcontainersOnly = false } = {}) {
  const out = await run(['ps', '-a', '--no-trunc', ...(devcontainersOnly ? ['--filter', `label=${FOLDER}`] : []),
    '--format', `{{.ID}}\t{{.Label "${PROJECT}"}}\t{{.Label "${FOLDER}"}}\t{{.Label "${WORKDIR}"}}`]);
  return cells(out).map(([id, project = '', folder = '', workdir = '']) => ({ id, project, folder, workdir }));
}

async function listVolumes(run) {
  return cells(await run(['volume', 'ls', '--format', `{{.Name}}\t{{.Label "${PROJECT}"}}`])).map(([name, project = '']) => ({ name, project }));
}

async function listNetworks(run) {
  return cells(await run(['network', 'ls', '--no-trunc', '--format', `{{.ID}}\t{{.Name}}\t{{.Label "${PROJECT}"}}`])).map(([id, name, project = '']) => ({ id, name, project }));
}

// Docker's RFC 3339 times carry nanoseconds; NaN when it gave none.
const when = (s) => Date.parse(String(s || '').trim().replace(/(\.\d{3})\d+/, '$1'));

// `docker image ls` cannot print a label, so: the tags of every image compose
// built, narrowed by name to the projects asked about, then one inspect for the
// label itself and when the image was made. An image deleted between the two
// calls fails the inspect, and with it the pass, which is tried again later.
async function listImages(run, projects) {
  const tags = lines(await run(['image', 'ls', '--filter', `label=${PROJECT}`, '--format', '{{.Repository}}:{{.Tag}}']))
    .map((t) => t.trim()).filter((t) => !t.includes('<none>') && projects.some((p) => t.startsWith(`${p}-`)));
  if (!tags.length) return [];
  const rows = String(await run(['image', 'inspect', '--format', `{{index .Config.Labels "${PROJECT}"}}\t{{.Created}}`, ...tags])).split('\n');
  return tags.map((tag, i) => { const [project = '', created = ''] = (rows[i] || '').split('\t'); return { tag, project: project.trim(), created: when(created) }; });
}

// When each of these volumes and networks was made, set on them as `created`.
// Only asked for a project that the ledger's record alone vouches for, to tell
// whether anything joined it after its devcontainer was last seen. One that
// cannot be dated stays undated, which planTeardown reads as "made since".
const CHUNK = 100;
async function date(run, { volumes, networks }) {
  const stamp = async (items, key, args) => {
    for (let i = 0; i < items.length; i += CHUNK) {
      const part = items.slice(i, i + CHUNK);
      const made = new Map(cells(await run([...args, ...part.map((x) => x[key])])).map(([k, t]) => [k, when(t)]));
      for (const x of part) x.created = made.get(x[key]);
    }
  };
  await stamp(volumes, 'name', ['volume', 'inspect', '--format', '{{.Name}}\t{{.CreatedAt}}']);
  await stamp(networks, 'id', ['network', 'inspect', '--format', '{{.Id}}\t{{.Created}}']);
}

// The compose project name for a directory name, as compose v2 and the
// devcontainer CLI derive it: lower-cased, anything outside [a-z0-9_-] dropped.
export const composeProjectName = (name) => String(name || '').toLowerCase().replace(/[^-_a-z0-9]/g, '');

// The project the devcontainer CLI starts for a folder whose compose file sits
// in `.devcontainer/`. Any folder with the same base name gets the same one, so
// the name says which project could be a folder's own and never that it is.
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

// How much later than the devcontainer's last sighting a volume, network or
// image of its project may have been made and still be its own. Covers the
// minute between two sightings, the ledger saving a sighting up to five minutes
// late, and the clock of Docker's VM against the host's.
export const STALE_SLACK_MS = 10 * 60 * 1000;

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

// `proof` is what the ledger recorded of the folder (its claimsOf): `claims`,
// `{ <project>: { seenAt, others } }`, and `labels`, the spellings Docker had
// for the folder. Without it only containers that exist now are proof.
export function planTeardown(folder, { containers = [], volumes = [], networks = [], images = [] } = {}, { claims = {}, labels = [] } = {}) {
  const roots = [...new Set([...spellings(folder), ...labels])];
  const belongs = (c) => (c.folder ? roots.includes(c.folder) : inside(roots, c.workdir));
  const devcontainers = containers.filter((c) => c.folder && roots.includes(c.folder));
  const named = devcontainerProjectOf(folder);
  const base = composeProjectName(path.basename(roots[0]));
  const seen = new Set(devcontainers.map((c) => c.project).filter(Boolean));
  const plan = { folder: roots[0], projects: [], containers: devcontainers.filter((c) => !c.project).map((c) => c.id), networks: [], volumes: [], images: [], skipped: [] };
  for (const project of new Set([...seen, ...Object.keys(claims), named].filter(Boolean))) {
    const all = containers.filter((c) => c.project === project);
    const nets = networks.filter((n) => n.project === project);
    const vols = volumes.filter((v) => v.project === project && v.name.startsWith(`${project}_`));
    const imgs = images.filter((i) => i.project === project && i.tag.startsWith(`${project}-`));
    const present = seen.has(project);
    const claim = claims[project];
    if (!present && !claim) {
      // Only the name matches, and the name proves nothing: a worktree that
      // never ran Docker, or one whose devcontainer came and went unseen, beside
      // whatever another checkout of the same name left. Said, never removed.
      const left = [all.length && count(all.length, 'container'), nets.length && count(nets.length, 'network'), vols.length && count(vols.length, 'volume'), imgs.length && count(imgs.length, 'image')].filter(Boolean);
      if (left.length) plan.skipped.push({ project, why: `nothing recorded that this worktree ran it (${left.join(', ')} left)` });
      continue;
    }
    const mine = all.filter(belongs);
    plan.containers.push(...mine.map((c) => c.id));
    if (mine.length < all.length) {
      plan.skipped.push({ project, why: 'another folder has containers in it' });
      continue;
    }
    if (claim?.others?.length) {
      plan.skipped.push({ project, why: `it was also seen running for ${claim.others[0]}` });
      continue;
    }
    // A compose file beside the repo root names the project after the folder
    // alone; one in `.devcontainer/` after the folder and `_devcontainer`. Any
    // other name is the compose file's own (`name:`), shared by every checkout.
    if (project !== named && project !== base) {
      if (mine.length) plan.skipped.push({ project, why: 'not named after the folder, so its volumes and image may be shared' });
      continue;
    }
    if (!present) {
      const late = [...nets, ...vols, ...imgs].filter((r) => !(r.created <= claim.seenAt + STALE_SLACK_MS));
      if (late.length) {
        plan.skipped.push({ project, why: `${late.length} of its ${nets.length + vols.length + imgs.length} volumes, networks and images were made after its devcontainer was last seen` });
        continue;
      }
    }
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
// one entry per folder that had something removed or left alone on purpose.
// `stillWanted(folder)` is asked again just before each folder's removals, so a
// folder that came back while Docker was being listed is left alone; `dryRun`
// plans and removes nothing.
//
// `ledger` (devcontainer-ledger.js) is told of the containers that exist before
// any is removed, so what they prove outlives them, and is then asked what was
// recorded of each folder. Without one, only containers that exist now are
// proof. `worktreeOf` is the ledger's: the watched worktree a labelled folder is.
export async function teardownFolders(folders, { run = dockerRun, stillWanted = () => true, dryRun = false, ledger = null, worktreeOf } = {}) {
  const wanted = [...new Set((folders || []).filter((f) => typeof f === 'string' && path.isAbsolute(f)))];
  if (!wanted.length) return { folders: [] };
  let state;
  const proofs = new Map();
  try {
    const containers = await listContainers(run);
    if (ledger && !dryRun) ledger.observe(containers, { worktreeOf });
    for (const f of wanted) proofs.set(f, ledger?.claimsOf(f) || { claims: {}, labels: [] });
    const volumes = await listVolumes(run);
    const networks = await listNetworks(run);
    const projects = [...new Set(wanted.flatMap((f) => [devcontainerProjectOf(f), composeProjectName(path.basename(f))]).filter(Boolean))];
    const images = await listImages(run, projects);
    const recorded = new Set(wanted.flatMap((f) => Object.keys(proofs.get(f).claims)));
    await date(run, { volumes: volumes.filter((v) => recorded.has(v.project)), networks: networks.filter((n) => recorded.has(n.project)) });
    state = { containers, volumes, networks, images };
  } catch (e) {
    return { unreachable: short(e), folders: [] };
  }
  const out = [];
  for (const folder of wanted) {
    const plan = planTeardown(folder, state, proofs.get(folder));
    if (nothing(plan) && !plan.skipped.length) continue;
    if (dryRun) { out.push({ ...plan, removed: null, failed: [] }); continue; }
    if (!stillWanted(folder)) continue;
    out.push({ folder: plan.folder, projects: plan.projects, skipped: plan.skipped, ...await carryOut(plan, run) });
  }
  return { folders: out };
}

// The containers of a worktree that is about to be deleted, and nothing else:
// a running one that mounts the worktree's git admin dir makes
// `git worktree remove` fail. The rest of its project is the reaper's, once the
// folder is gone, so the ledger is told what these containers prove before they
// go. Bounded and best-effort, so Docker being down or slow costs the removal a
// few seconds and never fails it. Returns the ids removed.
export async function removeWorktreeContainers(folder, { run = dockerRun, ledger = null, worktreeOf } = {}) {
  try {
    const containers = await listContainers(run);
    if (ledger) ledger.observe(containers, { worktreeOf });
    const plan = planTeardown(folder, { containers }, ledger?.claimsOf(folder));
    if (!plan.containers.length) return [];
    await run(['rm', '-f', '-v', ...plan.containers], { timeout: STOP_TIMEOUT_MS });
    return plan.containers;
  } catch {
    return [];
  }
}
