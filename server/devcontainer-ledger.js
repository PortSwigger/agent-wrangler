import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic, readJsonOrLoud } from './atomic-json.js';

// Which folder a devcontainer's compose project was seen running for: the proof
// the reaper (devcontainer-reaper.js) needs before it removes a project's
// volumes, network and image once the worktree is gone.
//
// A compose project is only a name, and its volumes, network and image carry
// nothing but that name. The devcontainer CLI derives it from the folder's base
// name, so two checkouts called the same thing in different places share one
// project. The only thing in Docker that ties a project to a full path is a
// devcontainer's container, through its `devcontainer.local_folder` label, and
// the container is the first thing to go. So every sighting of such a container
// is written down here while it exists: project, the folder exactly as Docker
// recorded it, the watched worktree that folder is, and when.
//
// Every devcontainer is recorded, not only those of watched worktrees: a second
// folder seen in a project is what makes the project shared, whoever owns it.
//
//   { version: 1, projects: { <project>: { <folder as labelled>: { seenAt, worktree? } } } }
//
// A new project, folder or worktree is saved at once. `seenAt` alone moving is
// saved at most every SEEN_SAVE_MS, so a devcontainer that sits there for a day
// is not a write a minute; the reaper's staleness slack is wider than that.

const SEEN_SAVE_MS = 5 * 60 * 1000;

export function createDevcontainerLedger({ file, now = Date.now, exists = fs.existsSync, read = readJsonOrLoud, write = writeJsonAtomic } = {}) {
  const projects = new Map(); // project -> Map(folder as labelled -> { seenAt, worktree? })
  let savedAt = 0;
  let unsaved = false;

  const loaded = file ? read(file, 'devcontainer-projects.json') : null;
  for (const [project, folders] of Object.entries(loaded?.projects || {})) {
    const m = new Map();
    for (const [folder, e] of Object.entries(folders || {})) {
      if (!path.isAbsolute(folder) || !Number.isFinite(e?.seenAt)) continue;
      m.set(folder, { seenAt: e.seenAt, ...(typeof e.worktree === 'string' ? { worktree: e.worktree } : {}) });
    }
    if (m.size) projects.set(project, m);
  }

  function save(force) {
    if (!file || !unsaved || (!force && now() - savedAt < SEEN_SAVE_MS)) return;
    const out = {};
    for (const [project, m] of projects) out[project] = Object.fromEntries(m);
    try {
      write(file, { version: 1, projects: out }, { trailingNewline: true });
      savedAt = now();
      unsaved = false;
    } catch { /* the next sighting tries again; what is in memory still holds */ }
  }

  const isOf = (folder, key, e) => key === folder || e.worktree === folder;

  return {
    // `containers` as devcontainer-teardown's listContainers gives them.
    // `worktreeOf(folder as labelled)` names the watched worktree that folder
    // is, or nothing. Only a container with both labels is evidence.
    observe(containers, { worktreeOf = () => null } = {}) {
      let structural = false;
      for (const c of containers || []) {
        if (!c?.project || !c.folder || !path.isAbsolute(c.folder)) continue;
        let m = projects.get(c.project);
        if (!m) { m = new Map(); projects.set(c.project, m); structural = true; }
        const worktree = worktreeOf(c.folder) || undefined;
        const had = m.get(c.folder);
        if (!had || (worktree && had.worktree !== worktree)) structural = true;
        m.set(c.folder, { seenAt: now(), ...(worktree || had?.worktree ? { worktree: worktree || had.worktree } : {}) });
        unsaved = true;
      }
      // A checkout nobody watches that is gone has nothing left to protect.
      for (const [project, m] of projects) {
        for (const [folder, e] of m) if (!e.worktree && !exists(folder) && exists(path.dirname(folder))) { m.delete(folder); structural = true; unsaved = true; }
        if (!m.size) projects.delete(project);
      }
      save(structural);
    },

    // What is recorded of `folder`: `{ <project>: { seenAt, others: [folder] } }`,
    // `others` being every other folder seen in that project. And the spellings
    // Docker recorded for the folder, which outlive it (a symlink cannot be
    // resolved once its target is deleted).
    claimsOf(folder) {
      const claims = {};
      const labels = new Set();
      for (const [project, m] of projects) {
        const mine = [...m].filter(([key, e]) => isOf(folder, key, e));
        if (!mine.length) continue;
        for (const [key] of mine) labels.add(key);
        claims[project] = { seenAt: Math.max(...mine.map(([, e]) => e.seenAt)), others: [...m].filter(([key, e]) => !isOf(folder, key, e)).map(([key]) => key) };
      }
      return { claims, labels: [...labels] };
    },

    // Every watched worktree a devcontainer was recorded for: watched until its
    // leftovers are dealt with, even if its session record goes first.
    worktrees() {
      const out = new Set();
      for (const m of projects.values()) for (const e of m.values()) if (e.worktree) out.add(e.worktree);
      return [...out];
    },

    // The folder is gone and nothing of it is left to remove.
    forget(folder) {
      let changed = false;
      for (const [project, m] of projects) {
        for (const [key, e] of m) if (isOf(folder, key, e)) { m.delete(key); changed = true; }
        if (!m.size) projects.delete(project);
      }
      if (changed) { unsaved = true; save(true); }
    },

    flush() { save(true); },
  };
}
