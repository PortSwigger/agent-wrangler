import fs from 'node:fs';
import path from 'node:path';
import { teardownFolders } from './runtimes/devcontainer-teardown.js';
import { log } from './log.js';

// Removes from Docker what the devcontainer of a worktree left behind, once the
// worktree's folder is gone. It exists because most worktrees are not removed
// through the `worktree-remove` handler: an extension that runs steps in
// worktrees deletes them with its own `git worktree remove`, a human does it in
// a terminal, and neither tells this server. So nothing here hooks a removal.
// It notices the folder missing instead, which covers every way one goes, and
// the leftovers of every run before this existed.
//
// `folders()` names the worktrees to watch: every worktree a mapped session,
// archived or not, was started in (session-manager's worktreePaths). A
// devcontainer for any other folder is never looked at, and neither is one
// whose folder still exists. What may then be removed is devcontainer-teardown's
// planTeardown.
//
// Cheap by construction, so it can tick every minute without touching session
// start: a tick is one stat per watched folder, and Docker is only asked
// anything while a folder is missing that has not been dealt with. A folder with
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
  const failed = r.failed.map((f) => `${f.name} (${f.why})`).join('; ');
  return `${parts.length ? `removed ${parts.join(', ')}` : 'removed nothing'}${failed ? `; could not remove ${failed}` : ''}`;
}

export function createDevcontainerReaper({ folders, teardown = teardownFolders, exists = fs.existsSync, now = Date.now, say = log } = {}) {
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
  // take the folder off the list with its leftovers still there.
  const watched = new Set();

  function due() {
    const out = [];
    for (const folder of folders()) if (typeof folder === 'string' && path.isAbsolute(folder)) watched.add(folder);
    for (const folder of watched) {
      // A folder that is back (a session resumed into a recreated worktree)
      // starts over: its next disappearance is a new one.
      if (!gone(folder)) { settled.delete(folder); continue; }
      if ((settled.get(folder) ?? 0) <= now()) out.push(folder);
    }
    return out;
  }

  async function pass() {
    const wanted = due();
    if (!wanted.length || now() < dockerAfter) return [];
    const res = await teardown(wanted, { stillWanted: gone });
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
      if (r) say(`[devcontainer-reaper] ${r.folder} is gone: ${summary(r)}${r.projects.length ? ` (project ${r.projects.join(', ')})` : ''}`);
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
  };
}
