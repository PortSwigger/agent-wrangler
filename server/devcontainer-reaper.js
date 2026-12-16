import fs from 'node:fs';
import path from 'node:path';
import { teardownFolders, listContainers } from './runtimes/devcontainer-teardown.js';
import { log } from './log.js';

// Removes from Docker what the devcontainer of a worktree left behind, once the
// worktree's folder is gone. Whoever removes a worktree may clean Docker up
// first (the `worktree-remove` handler takes the containers down; an extension
// that runs steps in worktrees may remove what its containers point at), but
// that is one attempt, made while Docker happens to answer and a container
// still says what is whose, and a human with `git worktree remove` makes none.
// So nothing here hooks a removal. It notices the folder missing instead, which
// covers every way one goes and whatever an earlier attempt missed.
//
// It does two things, a minute apart at most:
//
//   - While a watched worktree is on disk, it lists the devcontainers Docker
//     has and tells the ledger (devcontainer-ledger.js) which compose project
//     each was seen running for which folder. That record is the only proof of
//     ownership left once the container is gone, so it is taken while the
//     container is there, whoever started it: this server's devcontainer
//     runtime, or an agent in a local session.
//   - Once a watched folder is missing, it removes what the devcontainer left.
//     What may go is devcontainer-teardown's planTeardown: only a project
//     proven to be the folder's, by a container now or by the ledger. A folder
//     nothing was recorded for (it never ran Docker, or its devcontainer came
//     and went before this existed) loses nothing, whatever Docker holds under
//     the name its project would have had.
//
// `folders()` names the worktrees to watch: every worktree a mapped session,
// archived or not, was started in (session-manager's worktreePaths), and with
// them every worktree the ledger still holds a record for. A devcontainer for
// any other folder is recorded (a second folder in a project is what makes it
// shared) and never removed.
//
// Cheap by construction, so it can tick every minute without touching session
// start: a tick is one stat per watched folder and one `docker ps` narrowed to
// devcontainers, skipped when no watched worktree is on disk. A folder with
// nothing left is settled for the life of the process (the first tick after a
// start is therefore the one that sweeps old leftovers); one whose removal
// failed is tried again after RETRY_MS; Docker not answering backs the whole
// thing off for DOCKER_RETRY_MS. Nothing awaits a sweep.

const RETRY_MS = 10 * 60 * 1000;
const DOCKER_RETRY_MS = 5 * 60 * 1000;

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function summary(r) {
  const parts = [
    r.removed.containers.length && count(r.removed.containers.length, 'container'),
    r.removed.networks.length && count(r.removed.networks.length, 'network'),
    r.removed.volumes.length && count(r.removed.volumes.length, 'volume'),
    r.removed.images.length && count(r.removed.images.length, 'image'),
  ].filter(Boolean);
  const out = [];
  if (parts.length) out.push(`removed ${parts.join(', ')}${r.projects.length ? ` (project ${r.projects.join(', ')})` : ''}`);
  if (r.failed.length) out.push(`could not remove ${r.failed.map((f) => `${f.name} (${f.why})`).join('; ')}`);
  for (const s of r.skipped || []) out.push(`left ${s.project} alone: ${s.why}`);
  return out.join('; ') || 'removed nothing';
}

const realpathOf = (p) => { try { return fs.realpathSync(p); } catch { return null; } };

export function createDevcontainerReaper({
  folders, ledger = null, teardown = teardownFolders, list = () => listContainers(undefined, { devcontainersOnly: true }),
  exists = fs.existsSync, realpath = realpathOf, now = Date.now, say = log,
} = {}) {
  const settled = new Map(); // folder -> when it may be looked at again (Infinity: nothing left)
  let dockerAfter = 0;
  let unreachable = false;
  let running = null;
  let again = false;

  // Gone means the folder is missing while the directory it sat in is there. A
  // missing parent is an unmounted disk or a moved worktrees root, not a
  // removed worktree, and says nothing about what its devcontainers are worth.
  const gone = (folder) => !exists(folder) && exists(path.dirname(folder));

  // Once watched, a folder stays watched for the life of the process: a session
  // record deleted between its worktree going and Docker answering must not
  // take the folder off the list with its leftovers still there. Across a
  // restart the ledger's record keeps it watched.
  const watched = new Set();

  // The watched worktree a folder is, given as Docker labelled it: itself, or
  // the worktree it resolves to through symlinks (resolved while both exist).
  let resolved = null;
  function worktreeOf(labelled) {
    if (watched.has(labelled)) return labelled;
    if (!resolved) {
      resolved = new Map();
      for (const folder of watched) { const real = exists(folder) && realpath(folder); if (real) resolved.set(real, folder); }
    }
    return resolved.get(labelled) || null;
  }

  function due() {
    const out = [];
    for (const folder of [...folders(), ...(ledger?.worktrees() || [])]) if (typeof folder === 'string' && path.isAbsolute(folder)) watched.add(folder);
    resolved = null;
    for (const folder of watched) {
      // A folder that is back (a session resumed into a recreated worktree)
      // starts over: its next disappearance is a new one.
      if (!gone(folder)) { settled.delete(folder); continue; }
      if ((settled.get(folder) ?? 0) <= now()) out.push(folder);
    }
    return out;
  }

  // Which project each devcontainer is running for which folder, written down
  // while the container is there to say so. Quiet when Docker does not answer:
  // nothing is owed to anyone, and the next sighting records the same thing.
  async function sight() {
    if (!ledger || ![...watched].some((folder) => exists(folder))) return;
    try {
      ledger.observe(await list(), { worktreeOf });
    } catch {
      dockerAfter = now() + DOCKER_RETRY_MS;
    }
  }

  async function pass() {
    const wanted = due();
    if (now() < dockerAfter) return [];
    // A removal lists every container itself and tells the ledger before it
    // removes any, so a pass asks Docker for one or the other.
    if (!wanted.length) { await sight(); return []; }
    const res = await teardown(wanted, { stillWanted: gone, ledger, worktreeOf });
    if (res.unreachable) {
      dockerAfter = now() + DOCKER_RETRY_MS;
      if (!unreachable) say(`[devcontainer-reaper] Docker did not answer (${res.unreachable}); ${count(wanted.length, 'removed worktree')} will be checked again later`);
      unreachable = true;
      return [];
    }
    unreachable = false;
    const results = new Map(res.folders.map((r) => [r.folder, r]));
    for (const folder of wanted) {
      const r = results.get(path.resolve(folder));
      settled.set(folder, r?.failed.length ? now() + RETRY_MS : Infinity);
      // Nothing more will be removed for it, so its record has done its work. A
      // failed removal keeps it: by the retry no container is left as proof.
      if (!r?.failed.length && gone(folder)) ledger?.forget(folder);
      if (r) say(`[devcontainer-reaper] ${r.folder} is gone: ${summary(r)}`);
    }
    return res.folders;
  }

  // One sweep at a time; a call during one runs another straight after it, so a
  // folder removed mid-sweep is not left for the next tick.
  function sweep() {
    if (running) { again = true; return running; }
    running = (async () => {
      const done = [];
      try {
        do { again = false; done.push(...await pass()); } while (again);
      } catch (e) {
        say(`[devcontainer-reaper] sweep failed: ${String(e?.message || e).split('\n')[0]}`);
      } finally {
        running = null;
      }
      return done;
    })();
    return running;
  }

  return {
    sweep,
    // For a removal this server just did itself: sweep now, and give Docker
    // another chance even if it did not answer a moment ago.
    kick() { dockerAfter = 0; return sweep(); },
    // For a caller about to remove a watched worktree's containers itself
    // (removeWorktreeContainers): what to tell the ledger with, as of now.
    watching() { due(); return worktreeOf; },
  };
}
