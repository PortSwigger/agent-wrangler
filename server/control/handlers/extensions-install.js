import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { pathToFileURL } from 'node:url';
import semver from 'semver';
import { validateManifest } from '../../extensions/index.js';
import { externalDir, generationRoot, generationDir, tmpDir, ensureDirs, isValidExtensionId, readProvenance, recordFor, putRecord, removeRecord, setAutoUpdate, setEarlyAdopter, trackedBranch, pinnedUpdateReason } from '../../extensions/provenance.js';
import { unconsentedCapabilities, admitExternal, importViolation, foldedIntoCore } from '../../extensions/external.js';
import { assertAllowedUrl, cloneTo, readHead, lockDependencies, npmCi, lsRemoteHead, commitsSince, readDeclaration, assertExactRef, commitRelation, MissingLockfileError, MissingDeclarationError } from '../../extensions/install.js';
import { HOST_API_VERSION, V1_SHIM_VERSION, servesRange, isValidRange } from '../../host-api/version.js';
import { log } from '../../log.js';
import { assertExtensionInstallsOn, extensionInstallsOff, INSTALLS_OFF_MESSAGE } from '../../extensions/installs.js';
import { readConfig, writeConfig } from '../../config-store.js';
import { clearToolPolicyRequirement, toolPolicyRequirements } from '../../tool-policy.js';

// Installing an external extension, in two frames with a human decision between
// them: `ext-install` clones and DISCLOSES (nothing is installed, no registry is
// contacted), `ext-consent` either completes or throws the staging dir away.
// `ext-uninstall` is the third.
//
// THE TRUST FRAMING, because every message this handler produces has to carry
// it: an extension runs IN-PROCESS WITH FULL ACCESS TO THE USER'S MACHINE. The
// `requires` capability list is disclosure and accident-containment, never a
// security boundary; the browser half is trusted exactly as much as the server
// half. Installing one is as much trust as `npm install`-ing a package into the
// server. Nothing here sandboxes anything, and no copy anywhere may imply it
// does.
//
// WHEN EACH OF THESE TAKES EFFECT, because the three differ and the copy has to
// say so. A FRESH install registers and activates in this process: the row, its
// tools, handlers, stores and client asset are all live before the reply lands.
// An UPDATE — any id already carrying a row — deliberately keeps RESTART
// semantics: Node cannot unload the old module, so activating the new one would
// run two versions of one extension at once, which is worse than waiting.
// UNINSTALL deactivates and deregisters immediately but still asks for a restart
// to reclaim, for the same reason in reverse. The one lag common to all three is
// an ALREADY-RUNNING agent's MCP tools, whose `--allowedTools` is baked into its
// launch argv and only changes at its next resume.

// ONE install at a time per instance, refused rather than queued: two clones
// racing into the same staging root, or two `npm ci` runs against one tree, has
// no sensible outcome and a human who pressed the button twice wants to be told,
// not silently made to wait. In-memory is right — a restart cancels nothing
// meaningful, because an interrupted install leaves only a staging dir, which
// boot sweeps (server/extensions/external.js sweepStaging).
// `busy` is `{ url, since, tempId, awaitingConsent }` while an install is in
// flight. The lock is HELD across the human's decision on purpose — the staging
// dir is what a second install would collide with — but "the human decided" is
// not the only way a disclosure ends: closing the modal, reloading the board or
// losing the socket leaves nothing to answer with, and the handler never learns
// about any of them. So a disclosure awaiting consent is RECLAIMABLE after
// PENDING_CONSENT_TTL_MS: the next install sweeps that staging dir and takes the
// lock. Without it one abandoned modal wedged every install on the instance
// until a restart, which is a real dead end rather than the "a restart cancels
// nothing meaningful" the in-memory lock is justified by.
//
// Reclaim is gated on `awaitingConsent`, never on age alone: a clone or an
// `npm ci` is genuinely slow and is already bounded by its own execFile timeout,
// so a running install must keep refusing however long it has taken.
const PENDING_CONSENT_TTL_MS = 10 * 60 * 1000;
let busy = null;
// Staged clones this process has disclosed but not yet resolved, keyed on the
// opaque tempId the client echoes back. In memory for the same reason as the
// lock: the only durable artefact is the staging dir, and a restart having
// forgotten a pending consent is correct — the human re-runs the install.
const pending = new Map();

// The subprocess runners, injectable so the tests drive the whole install path
// with no process and no network. Deliberately a MODULE seam and never an option
// on the incoming frame: a control frame is browser-supplied, so a `_clone` a
// client could set would be arbitrary code execution offered as an API.
const REAL_RUNNERS = { clone: cloneTo, head: readHead, npm: npmCi, lsRemote: lsRemoteHead, commits: commitsSince, relation: commitRelation };
let runners = REAL_RUNNERS;

export function _setInstallRunnersForTests(next = null) {
  runners = next ? { ...REAL_RUNNERS, ...next } : REAL_RUNNERS;
}

export const _PENDING_CONSENT_TTL_MS = PENDING_CONSENT_TTL_MS;

// Backdates the pending disclosure past its TTL, so the reclaim path is tested
// without a fake clock or a ten-minute wait.
export function _agePendingConsentForTests() {
  if (busy) busy.since = Date.now() - PENDING_CONSENT_TTL_MS - 1;
}

export function _resetInstallLockForTests() {
  busy = null;
  pending.clear();
}

// Every computed path is resolved and asserted to stay under
// <DATA_DIR>/extensions/ before any write or delete, because the `id` comes
// from a third-party MANIFEST. `isValidExtensionId` already rejects a separator
// outright; this is the second, structural check, since a single missed id
// validation on a delete path is a wipe of an arbitrary directory.
function safeExtPath(id) {
  if (!isValidExtensionId(id)) throw new Error(`Refusing extension id ${JSON.stringify(id)} — must match /^[a-z][a-z0-9-]*$/`);
  const root = path.resolve(externalDir());
  const resolved = path.resolve(root, id);
  if (path.dirname(resolved) !== root) throw new Error(`Refusing extension path outside ${root}`);
  return resolved;
}

function safeStagingPath(tempId) {
  if (!/^[0-9a-f]{16}$/.test(String(tempId || ''))) throw new Error('Unknown staging id');
  const root = path.resolve(tmpDir());
  const resolved = path.resolve(root, tempId);
  if (path.dirname(resolved) !== root) throw new Error('Unknown staging id');
  return resolved;
}

function rmQuiet(dir) {
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* nothing left to do about it */ }
}

// Two spellings of one repository — the search card's clone URL and a pasted
// one — differ by a trailing `.git` or slash, and are still the same install.
// Case is NOT folded: paths are case-sensitive on many hosts, and the re-sent
// disclosure does not name the URL, so a near miss would show the wrong repo.
function sameSource(lock, url, ref) {
  const norm = (u) => String(u || '').replace(/\/+$/, '').replace(/\.git$/i, '');
  const staged = lock.tempId ? pending.get(lock.tempId) : null;
  return Boolean(staged) && norm(staged.url) === norm(url) && (staged.ref ?? null) === (ref ?? null);
}

// The disclosure still awaiting a decision, exactly as it was first built, or
// null. Re-sending it is how a board that lost the first one — its socket
// dropped during the clone, or it was reloaded — gets the dialog back, so the
// decision is never stranded behind a lock nobody can answer.
// The TTL runs from the disclosure and is NOT renewed by offering it again: a
// board that keeps reconnecting or reopening Settings must not keep an
// unanswered install holding the lock for ever. An expired one is not offered;
// the next install reclaims it.
function pendingDisclosure() {
  if (!busy?.awaitingConsent || reclaimable(busy)) return null;
  return pending.get(busy.tempId)?.disclosure || null;
}

function reofferPending(ctx) {
  const disclosure = pendingDisclosure();
  if (!disclosure) return false;
  ctx.reply(disclosure);
  return true;
}

function reclaimable(lock) {
  return Boolean(lock.awaitingConsent) && Date.now() - lock.since > PENDING_CONSENT_TTL_MS;
}

// Abandoning a disclosure leaves exactly one artefact — the staging dir — so
// reclaiming is removing it and dropping the pending entry. Deliberately silent:
// nobody asked for this install any more, and it is not a state change a human
// would ask about afterwards (server/log.js is event-only).
function reclaim(lock) {
  const staged = lock.tempId ? pending.get(lock.tempId) : null;
  if (staged) rmQuiet(staged.dir);
  if (lock.tempId) pending.delete(lock.tempId);
  busy = null;
}

// Progress is BROADCAST (the modal may be open in more than one tab, and the
// board's own state changes underneath it) and the terminal phase is ALSO
// replied, so the modal never depends solely on a broadcast it might have
// missed. Routed through ctx.broadcast, which is sendGuarded-backed like every
// other broadcast.
function progress(ctx, phase, extra = {}) {
  // Released BEFORE the terminal frame goes out: "Update all" starts the next
  // install the moment it sees one, and the handler still has a rebuild to
  // await, so a release left to its `finally` would refuse that next install.
  if (phase === 'done' || phase === 'failed' || phase === 'cancelled') busy = null;
  ctx.broadcast?.({ type: 'ext-install-progress', phase, ...extra });
}

// Only what the consent modal shows, and it comes from the clone's STATIC
// declaration (readDeclaration) rather than an imported manifest — see that
// function for why nothing here may execute the extension's code. Third-party
// data throughout; every field is rendered via textContent.
function discloseDeclared(declared) {
  return {
    id: declared.id,
    label: declared.label,
    description: declared.description,
    author: declared.author,
    homepage: declared.homepage,
    capabilities: [...declared.requires],
  };
}

// An UPDATE's decision is its diff, not its full lists — a transitive tree can
// churn by hundreds of entries, which is noise a human cannot read. So:
// capabilities in full (there are at most 17 and each one matters), dependencies
// as the DIRECT changes plus a count of the transitive churn.
//
// `reconsentNeeded` is the gate, and it is only `requires` WIDENING. Unchanged
// or narrowed proceeds on the recorded consent, because nothing new is being
// asked for. (external.js re-checks the same thing at every boot, which is what
// catches a manifest that widens itself in place on disk after consent.)
function updateDiff(record, declared, deps) {
  const priorAll = new Set(record.dependencies || []);
  const nextAll = new Set(deps.all);
  const addedCapabilities = unconsentedCapabilities([...declared.requires], record);
  const removedCapabilities = (record.requires || []).filter((c) => !declared.requires.includes(c));
  const addedDeps = deps.all.filter((d) => !priorAll.has(d));
  const removedDeps = (record.dependencies || []).filter((d) => !nextAll.has(d));
  const nameOf = (s) => s.slice(0, s.lastIndexOf('@'));
  const nextNames = new Set(deps.all.map(nameOf));
  // ADDED entries are filtered to the new version's DIRECT dependencies, which
  // is the set the manifest itself names. REMOVED cannot be filtered the same
  // way — the provenance record stores a flat list with no direct/transitive
  // mark, and adding one would only help installs made from now on — so a
  // removal is listed when the package NAME has left the tree entirely (a
  // dependency genuinely dropped, which is the thing worth reading) and is
  // otherwise just the old half of a version bump the added side already shows.
  return {
    update: true,
    priorSha: record.sha || '',
    addedCapabilities,
    removedCapabilities,
    addedDependencies: addedDeps.filter((d) => deps.direct.includes(d)),
    removedDependencies: removedDeps.filter((d) => !nextNames.has(nameOf(d))),
    addedCount: addedDeps.length,
    removedCount: removedDeps.length,
    reconsentNeeded: addedCapabilities.length > 0,
  };
}

// Why an extension declaring host API `range` cannot run on this server, or null
// when it can. Applying one anyway is no refusal at all: the install or update
// lands, then fails at activation or at the next BOOT (host-api/index.js), with
// an update having already replaced the version that worked. Said in terms of
// Agent Wrangler rather than the API, because "update Agent Wrangler" is the
// thing a human can actually do about it.
function engineMismatch(range) {
  if (servesRange(range)) return null;
  if (!isValidRange(range)) return `declares engines.wranglerApi ${JSON.stringify(range)}, which is not a valid semver range`;
  if (semver.gtr(HOST_API_VERSION, range) && semver.gtr(V1_SHIM_VERSION, range)) return `was written for an older Agent Wrangler (needs host API ${range}, this is ${HOST_API_VERSION})`;
  return `requires a newer Agent Wrangler (needs host API ${range}, this is ${HOST_API_VERSION})`;
}

// A REFUSAL, not a failure: nothing went wrong, this server simply cannot run
// that code, so the reply is its own frame (the panel puts the reason where
// the update button was) rather than a thrown error toast. The `failed` phase
// is still broadcast, because it is what releases the lock and moves "Update
// all" on to the next one. Every caller has already removed its staging dir.
function refuseIncompatible(ctx, { id, label, range, reason, tempId }) {
  const update = Boolean(recordFor(id));
  const message = `${label || id} ${reason}. ${update ? 'The installed version was left as it is.' : 'Nothing was installed.'}`;
  progress(ctx, 'failed', { id, ...(tempId ? { tempId } : {}), message });
  ctx.reply({ type: 'ext-install-incompatible', id, update, range, hostVersion: HOST_API_VERSION, message });
}

// Loaded ONLY after consent and `npm ci`, which is the first moment the
// manifest's own imports resolve and the first moment running its code is
// something the human has agreed to. `declared` is what they agreed to, so the
// manifest is held to it: a different id would install into a directory the
// disclosure never named, and a wider `requires` would take capabilities that
// were never on screen. Either fails the install rather than quarantining after
// the fact — nothing is on disk yet, so refusing is free.
function assertManifestMatchesDeclaration(manifest, declared) {
  if (manifest.id !== declared.id) {
    throw new Error(`The extension's index.js declares id "${manifest.id}" but its package.json disclosed "${declared.id}" — refusing to install a manifest that does not match what was consented to.`);
  }
  if ((manifest.earlyAdopter?.branch ?? null) !== declared.earlyAdopterBranch) {
    throw new Error(`The extension's index.js declares early-adopter branch ${JSON.stringify(manifest.earlyAdopter?.branch ?? null)} but its package.json disclosed ${JSON.stringify(declared.earlyAdopterBranch)} — refusing to install a manifest that does not match what was consented to.`);
  }
  const consented = new Set(declared.requires);
  const extra = [...new Set((manifest.requires || []).filter((c) => !consented.has(c)))];
  if (extra.length) {
    throw new Error(`The extension's index.js requires ${extra.join(', ')}, which its package.json did not disclose — refusing to install capabilities that were never consented to.`);
  }
}

// The fresh-install half: import what was just placed on disk and bring it up in
// this process. Deliberately re-runs the checks BOOT would have run rather than
// trusting the staged manifest — `importViolation` before the import (a static
// import of a server core module cycles the adapters through the server, and
// after the import it is already too late) and `admitExternal` after it, so an
// install can never admit something the next boot would quarantine.
//
// ROLLS BACK COMPLETELY on any failure: the registry, the directory and the
// provenance record all go, so a manifest whose store factory throws leaves the
// board exactly as it was. Rethrows into the caller's failure path, which
// reports it and releases the lock.
async function goLive(ctx, id, dest) {
  let registered = false;
  const requiredBefore = toolPolicyRequirements(readConfig()).includes(id);
  try {
    const violation = importViolation(dest);
    if (violation) throw new Error(`Refusing to load it: ${violation}`);
    // Cache-busted: a reinstall of the same id AFTER an uninstall would
    // otherwise get the module already in this process's ESM cache, which is
    // the version that was just deleted from disk.
    const mod = await import(`${pathToFileURL(path.join(dest, 'index.js')).href}?t=${Date.now()}`);
    const admitted = admitExternal(mod?.default, { id, dir: dest, external: true, provenance: recordFor(id) });
    if (!admitted.ok) throw new Error(admitted.quarantine);
    const entry = ctx.ext.register(admitted.entry);
    registered = true;
    ctx.ext.recordToolPolicies?.();
    // An extension config says is OFF is registered and inactive — the same end
    // state a restart would reach, and what the toggle then turns on.
    if (entry.enabled) ctx.ext.activate(id);
    ctx.ext.changed();
    return entry;
  } catch (err) {
    if (registered) {
      ctx.ext.unregister(id, { remove: true });
      // A fresh install rolls back entirely, its new tool-policy requirement
      // with it; one an earlier install recorded stays.
      if (!requiredBefore) {
        clearToolPolicyRequirement(id, { cfg: readConfig(), write: writeConfig });
        ctx.ext.forgetToolPolicy?.(id);
      }
      ctx.ext.changed();
    }
    rmQuiet(dest);
    removeRecord(id);
    throw err;
  }
}

async function loadStagedManifest(dir) {
  // A cache-busting query is what makes a re-clone of the SAME path (an update,
  // or a second attempt after a failure) read the new file rather than the
  // module already in this process's ESM cache.
  const url = `${pathToFileURL(path.join(dir, 'index.js')).href}?t=${Date.now()}`;
  let manifest;
  try {
    manifest = (await import(url))?.default;
  } catch (err) {
    throw new Error(`Could not load the extension's index.js: ${err?.message || err}`);
  }
  if (!manifest || typeof manifest !== 'object') throw new Error("The repository's index.js has no default-exported manifest object");
  // Validated against the STAGING dir, so a `client`/`styles` path is checked
  // where the files actually are; validateManifest resolves them under `dir`.
  validateManifest({ ...manifest, dir });
  return manifest;
}

// An id core ships, or one folded into core, is never installed: it would sit
// beside the built-in under the same id, or double up with it.
function coreOwns(ctx, id, label) {
  if (ctx.ext.list.some((e) => e.id === id && !e.external)) return `${label || id} is built in to Agent Wrangler, so it cannot be installed.`;
  return foldedIntoCore(id);
}

export const extInstallHandler = {
  type: 'ext-install',
  async handler(msg, ctx) {
    assertExtensionInstallsOn();
    const url = assertAllowedUrl(String(msg.url || '').trim());
    const ref = msg.ref === undefined ? undefined : assertExactRef(msg.ref);
    if (busy && !reclaimable(busy)) {
      // Asking again for the install already waiting on a decision is asking
      // for that decision back, not for a second clone.
      if (busy.awaitingConsent && sameSource(busy, url, ref) && reofferPending(ctx)) return;
      if (busy.awaitingConsent) throw new Error(`Another extension install (${busy.url}) is waiting for your confirmation. Answer or cancel it in Settings › Extensions, then try again.`);
      throw new Error(`An extension install is already running (${busy.url}). Wait for it to finish and try again.`);
    }
    if (busy) reclaim(busy);
    busy = { url, since: Date.now(), tempId: null, awaitingConsent: false };
    const tempId = crypto.randomBytes(8).toString('hex');
    busy.tempId = tempId;
    const dir = safeStagingPath(tempId);
    try {
      ensureDirs();
      progress(ctx, 'cloning', { url });
      // An installed extension from this URL that opted in to early-adopter
      // builds is reinstalled from its EA branch. Looked up server-side from the
      // record, never taken from the frame.
      const branch = ref === undefined ? earlyAdopterBranchFor(url) : null;
      await runners.clone(url, dir, { branch, ...(ref === undefined ? {} : { ref }) });
      progress(ctx, 'resolving');
      // Static read — the manifest module is NOT imported until after consent.
      let declared;
      try {
        declared = readDeclaration(dir);
      } catch (err) {
        if (err instanceof MissingDeclarationError) throw new Error('This repository declares no "wranglerExtension" block in its package.json. An external extension must declare its id, label and requires there so they can be shown to you without running any of its code.');
        throw err;
      }
      const owned = coreOwns(ctx, declared.id, declared.label);
      if (owned) throw new Error(owned);
      // Refused BEFORE anything else is read or shown: there is no point asking
      // a human to consent to an update this server would then fail to load.
      // This reads the package.json copy of the range; ext-consent checks the
      // manifest's own once it can be imported, for a repo that only put it there.
      const mismatch = engineMismatch(declared.range);
      if (mismatch) {
        rmQuiet(dir);
        refuseIncompatible(ctx, { id: declared.id, label: declared.label, range: declared.range, reason: mismatch });
        return;
      }
      const warnings = declared.warnings || [];
      for (const warning of warnings) log(`[agent-wrangler] extension ${declared.id}: ${warning}`);
      const sha = await runners.head(dir);
      if (ref && /^[0-9a-f]{40}$/i.test(ref) && sha !== ref.toLowerCase()) throw new Error('The checked out commit does not match the exact ref');
      // Refused BEFORE consent and before any registry fetch: an extension
      // whose dependency set is unpinned cannot be disclosed honestly, so there
      // is nothing to consent to.
      let deps;
      try {
        deps = lockDependencies(dir);
      } catch (err) {
        if (err instanceof MissingLockfileError) throw new Error('This repository declares dependencies but ships no package-lock.json. An extension with dependencies and no lockfile is not installable — its dependency set would be unpinned and unreviewable.');
        throw err;
      }
      const existing = recordFor(declared.id);
      // Best effort: a missing list costs the human context, not the update.
      const relation = existing?.sha && existing.sha !== sha ? await runners.relation(dir, existing.sha).catch(() => 'unknown') : 'same';
      const downgrade = relation === 'downgrade';
      const requiresDowngradeConfirmation = ['downgrade', 'diverged', 'unknown'].includes(relation);
      const history = existing ? await runners.commits(dir, existing.sha || '').catch(() => null) : null;
      const reply = {
        type: 'ext-install-disclosure',
        warnings,
        tempId,
        sha,
        ...(ref === undefined ? {} : { ref }),
        previousSha: existing?.sha || '',
        downgrade,
        requiresDowngradeConfirmation,
        relation,
        ...discloseDeclared(declared),
        dependencies: deps.direct,
        dependencyCount: deps.all.length,
        ...(existing ? updateDiff(existing, declared, deps) : { update: false, reconsentNeeded: true }),
        ...(history ? { commits: history.commits, commitsTruncated: history.truncated } : {}),
      };
      pending.set(tempId, { url, sha, declared, deps, dir, branch, ref, requiresDowngradeConfirmation, disclosure: reply });
      busy.awaitingConsent = true;
      busy.since = Date.now();
      // The lock is HELD across the human's decision, deliberately: the staging
      // dir is what a second install would collide with, and it lives until
      // consent resolves. Released by ext-consent, or by the failure path here.
      // The reply below goes only to the socket that asked, so the broadcast
      // carries the tempId: a board that reconnected during the clone asks for
      // the disclosure with ext-install-pending.
      progress(ctx, 'disclosed', { id: declared.id, tempId });
      ctx.reply(reply);
    } catch (err) {
      rmQuiet(dir);
      pending.delete(tempId);
      busy = null;
      progress(ctx, 'failed', { message: String(err?.message || err) });
      throw err;
    }
  },
};

export const extInstallPendingHandler = {
  type: 'ext-install-pending',
  async handler(msg, ctx) {
    if (reofferPending(ctx)) return;
    // `running`: a clone or `npm ci` is in flight, so a board that thinks an
    // install is under way is right to keep waiting. Otherwise nothing is, and
    // whatever it was waiting on finished while it was away.
    ctx.reply({ type: 'ext-install-pending', tempId: null, running: Boolean(busy && !busy.awaitingConsent) });
  },
};

export const extConsentHandler = {
  type: 'ext-consent',
  async handler(msg, ctx) {
    if (msg.approve) assertExtensionInstallsOn();
    const staged = pending.get(msg.tempId);
    if (!staged) throw new Error('That install is no longer pending — start it again.');
    pending.delete(msg.tempId);
    // Decided: from here the lock is an install in flight, which the TTL may
    // never reclaim and a pending query reports as running.
    if (busy?.tempId === msg.tempId) busy.awaitingConsent = false;
    const { url, sha, declared, deps, dir, branch, ref, requiresDowngradeConfirmation } = staged;
    try {
      if (!msg.approve) {
        rmQuiet(dir);
        progress(ctx, 'cancelled', { id: declared.id, tempId: msg.tempId });
        ctx.reply({ type: 'ext-install-done', id: declared.id, installed: false, cancelled: true });
        return;
      }
      if (requiresDowngradeConfirmation && msg.allowDowngrade !== true) throw new Error('This install needs explicit downgrade confirmation (allowDowngrade: true).');
      progress(ctx, 'installing', { id: declared.id, tempId: msg.tempId });
      await runners.npm(dir);
      // First point at which the manifest's imports resolve, and the first at
      // which running its code is consented to — so this is where the real
      // manifest is validated and held to what was disclosed.
      const manifest = await loadStagedManifest(dir);
      assertManifestMatchesDeclaration(manifest, declared);
      const owned = coreOwns(ctx, manifest.id, declared.label);
      if (owned) throw new Error(owned);
      // The authoritative engines check — the declaration's copy is optional and
      // may be missing or stale. Still before anything touches `dest`, so a
      // refused update leaves the installed version exactly where it was.
      const range = manifest.engines?.wranglerApi ?? null;
      const mismatch = engineMismatch(range);
      if (mismatch) {
        rmQuiet(dir);
        refuseIncompatible(ctx, { id: declared.id, label: declared.label, range, reason: mismatch, tempId: msg.tempId });
        return;
      }
      const generation = msg.tempId;
      const dest = generationDir(manifest.id, generation);
      // Anything with a row already — an update, a reinstall over a live
      // install, or a fix-by-reinstall of a QUARANTINED one — takes the restart
      // path. Read BEFORE the rename, though nothing here can change it.
      const registered = ctx.ext.list.some((e) => e.id === manifest.id);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.renameSync(dir, dest);
      try {
        putRecord({
          id: manifest.id,
          originUrl: url,
          sha,
          generation,
          ...(ref === undefined ? {} : { ref }),
          installedAt: new Date().toISOString(),
          // The CONSENTED set — the DISCLOSED list, not the manifest's, because
          // that is what the human saw and approved. The two are asserted equal
          // or narrower above, and external.js re-checks the on-disk manifest
          // against this record at every boot.
          requires: [...declared.requires],
          dependencies: deps.all,
          // An update keeps the human's auto-update and early-adopter opt-ins; a
          // fresh install (no record yet) starts with both off.
          autoUpdate: recordFor(manifest.id)?.autoUpdate === true,
          earlyAdopterBranch: declared.earlyAdopterBranch,
          earlyAdopter: recordFor(manifest.id)?.earlyAdopter === true,
        });
      } catch (err) {
        rmQuiet(dest);
        throw err;
      }
      log(`[agent-wrangler] extension ${manifest.id} installed from ${url}${branch ? ` (early-adopter branch ${branch} if present)` : ''} at ${sha.slice(0, 8)}`);
      if (registered) {
        const runningSha = ctx.ext.list.find((e) => e.id === manifest.id)?.provenance?.sha || '';
        progress(ctx, 'done', { id: manifest.id, tempId: msg.tempId, restartRequired: true });
        ctx.reply({ type: 'ext-install-done', id: manifest.id, installed: true, sha, installedSha: sha, runningSha, restartPending: sha !== runningSha, restartRequired: true });
        await ctx.rebuild();
        return;
      }
      const entry = await goLive(ctx, manifest.id, dest);
      progress(ctx, 'done', { id: manifest.id, tempId: msg.tempId });
      // `active: false` is the honest end state when config says this extension
      // is off — `defaultEnabled` absent or false, or a stale `extensions.<id>`
      // left behind by an earlier uninstall. It is registered and one toggle
      // away, and saying "installed and live" there would be a lie.
      ctx.reply({ type: 'ext-install-done', id: manifest.id, installed: true, sha, installedSha: sha, runningSha: sha, restartPending: false, active: Boolean(entry.enabled) });
      await ctx.rebuild();
    } catch (err) {
      // On ANY failure at any point the staging dir goes — it is never left
      // behind for a later boot to find half-installed.
      rmQuiet(dir);
      progress(ctx, 'failed', { id: declared.id, tempId: msg.tempId, message: String(err?.message || err) });
      throw err;
    }
  },
};

export const extUninstallHandler = {
  type: 'ext-uninstall',
  async handler(msg, ctx) {
    assertExtensionInstallsOn();
    const id = String(msg.id || '');
    const known = ctx.ext.list.find((e) => e.id === id);
    if (!known) throw new Error(`Unknown extension: ${id}`);
    if (!known.external) throw new Error(`${id} ships with Agent Wrangler and cannot be uninstalled — turn it off instead.`);
    const dest = safeExtPath(id);
    // Deactivated and deregistered BEFORE the files go: its row, tools,
    // handlers, stores, sweeps and client asset are gone on the next tick. What
    // no uninstall can undo is the module import itself — Node keeps it forever
    // — so the reply still asks for a restart to reclaim it, and anything the
    // manifest's own top-level code started (a timer, a global listener) runs
    // until then.
    ctx.ext.deactivate(id);
    ctx.ext.unregister(id, { remove: true });
    // An uninstall is a human's explicit choice, so its tool policy stops
    // being required (tool-policy.js); nothing else clears one.
    clearToolPolicyRequirement(id, { cfg: readConfig(), write: writeConfig });
    ctx.ext.forgetToolPolicy?.(id);
    rmQuiet(dest);
    rmQuiet(generationRoot(id));
    removeRecord(id);
    ctx.ext.changed();
    // Whatever the extension persisted under DATA_DIR stays — not as retention,
    // but because a store's file is chosen by the extension's own factory and
    // there is nothing here that can enumerate it. An explicit purge is deferred;
    // see the spec's Deferred section, and uninstallBodyText, which says so.
    log(`[agent-wrangler] extension ${id} uninstalled (its own saved data, wherever it put it, is left)`);
    ctx.reply({ type: 'ext-uninstall-done', id, restartRequired: true });
    await ctx.rebuild();
  },
};

export const extCheckUpdatesHandler = {
  type: 'ext-check-updates',
  async handler(msg, ctx) {
    // One `git ls-remote` per installed extension, off a button, and nothing
    // logged. The only background check is the core update tick's in Notify or
    // Auto mode (extensions/update-check.js), which the user opted into there;
    // with Automatic updates Off this button is the only traffic to whatever
    // host an extension came from.
    const provenance = readProvenance();
    const out = [];
    for (const entry of ctx.ext.list) {
      if (!entry.external) continue;
      const record = provenance[entry.id];
      // `provenance: null` — a hand-dropped directory — has no originUrl to ask
      // about, so it is skipped rather than reported as up to date.
      if (!record?.originUrl) { out.push({ id: entry.id, updatable: false }); continue; }
      const branch = trackedBranch(record);
      try {
        const head = await runners.lsRemote(record.originUrl, { branch });
        out.push({ id: entry.id, updatable: true, originUrl: record.originUrl, branch, pinnedRef: record.ref || null, autoUpdateBlocked: pinnedUpdateReason(record), sha: record.sha || '', remoteSha: head, behind: Boolean(record.sha) && head !== record.sha });
      } catch (err) {
        out.push({ id: entry.id, updatable: true, originUrl: record.originUrl, error: String(err?.message || err) });
      }
    }
    ctx.reply({ type: 'ext-updates', extensions: out });
  },
};

export const extSetAutoUpdateHandler = {
  type: 'ext-set-auto-update',
  async handler(msg, ctx) {
    const id = String(msg.id || '');
    const known = ctx.ext.list.find((e) => e.id === id);
    if (!known) throw new Error(`Unknown extension: ${id}`);
    if (!known.external) throw new Error(`${id} ships with Agent Wrangler and is updated with it.`);
    // setAutoUpdate refuses a record-less (hand-placed) extension itself.
    const record = setAutoUpdate(id, msg.on === true);
    // The loaded entry's record is what the graph reads, and it was taken at
    // boot or install; only the flag is carried over, so its commit still
    // names the code that is running.
    known.provenance = { ...known.provenance, autoUpdate: record.autoUpdate };
    log(`[agent-wrangler] extension ${id} auto-update ${record.autoUpdate ? 'on' : 'off'}`);
    ctx.reply({ type: 'ext-auto-update', id, on: record.autoUpdate });
    await ctx.rebuild();
  },
};

// api.earlyAdopter.set (1.39.0): the client sends this frame with its own id
// forced by slots.js, and the outcome is replied as `ext-early-adopter-result`
// on `reqId` so the promise settles. Nothing is fetched here: the next update
// check and update follow the new choice, which is how turning it off returns
// to the default branch.
export const extSetEarlyAdopterHandler = {
  type: 'ext-set-early-adopter',
  async handler(msg, ctx) {
    const reqId = typeof msg.reqId === 'string' && msg.reqId && msg.reqId.length <= 64 ? msg.reqId : null;
    let record;
    try {
      const id = String(msg.id || '');
      const known = ctx.ext.list.find((e) => e.id === id);
      if (!known) throw new Error(`Unknown extension: ${id}`);
      if (!known.external) throw new Error(`${id} ships with Agent Wrangler and is updated with it.`);
      record = setEarlyAdopter(id, msg.on === true);
      known.provenance = { ...known.provenance, earlyAdopter: record.earlyAdopter };
      log(`[agent-wrangler] extension ${id} early-adopter builds ${record.earlyAdopter ? `on (${record.earlyAdopterBranch})` : 'off'}`);
    } catch (err) {
      if (!reqId) throw err;
      ctx.reply({ type: 'ext-early-adopter-result', reqId, ok: false, error: String(err?.message || err) });
      return;
    }
    if (reqId) ctx.reply({ type: 'ext-early-adopter-result', reqId, ok: true, on: record.earlyAdopter });
    await ctx.rebuild();
  },
};

// The branch a (re)install from `url` clones: the early-adopter branch of an
// installed extension from that origin that opted in, else null (the default).
function earlyAdopterBranchFor(url) {
  for (const record of Object.values(readProvenance())) {
    if (record.originUrl === url && trackedBranch(record)) return trackedBranch(record);
  }
  return null;
}

// The update tick's apply path for an extension whose record opts in
// (provenance.js setAutoUpdate). It is ext-install then ext-consent, run back
// to back through the SAME handlers, so the clone, the lockfile and host API
// checks and the install lock are exactly the human path's; the only thing
// skipped is the modal, and only when it has nothing new to ask: an update
// whose `requires` does not widen. Anything else is left for the human, with
// the reason, and the extension keeps its update button.
//
// Resolves `{ applied: true, sha }` or `{ applied: false, reason, incompatible? }`
// and never throws. Progress frames are kept off the board (nobody pressed
// anything, and the panel would show it as an install of its own); a finished
// update's `ext-install-done` is broadcast instead, so every tab gets the
// restart affordance.
export async function autoUpdateExtension(id, ctx) {
  if (extensionInstallsOff()) return { applied: false, reason: INSTALLS_OFF_MESSAGE };
  const record = recordFor(id);
  if (!record?.autoUpdate || !record.originUrl) return { applied: false, reason: 'Auto-update is off.' };
  const pinned = pinnedUpdateReason(record);
  if (pinned) return { applied: false, reason: pinned };
  if (busy) return { applied: false, reason: 'another extension install was running; it is tried again at the next check' };
  const replies = [];
  const quiet = {
    ...ctx,
    broadcast: (frame) => { if (frame?.type !== 'ext-install-progress') ctx.broadcast?.(frame); },
    reply: (frame) => {
      replies.push(frame);
      if (frame.type === 'ext-install-done' && frame.installed) ctx.broadcast?.({ ...frame, automatic: true });
    },
  };
  const found = (type) => replies.find((f) => f.type === type);
  const refused = () => {
    const incompatible = found('ext-install-incompatible');
    return incompatible ? { applied: false, reason: incompatible.message, incompatible: true } : null;
  };
  try {
    await extInstallHandler.handler({ url: record.originUrl }, quiet);
    const disclosure = found('ext-install-disclosure');
    if (!disclosure) return refused() || { applied: false, reason: 'nothing was offered to install' };
    let reason = null;
    // A repository that now declares a different id would install as a new
    // extension, which is never an update.
    if (!disclosure.update || disclosure.id !== id) reason = `its repository now declares the id "${disclosure.id}"`;
    else if (disclosure.requiresDowngradeConfirmation) reason = 'the target may be a downgrade and needs explicit confirmation';
    else if (disclosure.reconsentNeeded) reason = `it now asks for ${disclosure.addedCapabilities.join(', ')}, which needs your consent`;
    if (reason) {
      await extConsentHandler.handler({ tempId: disclosure.tempId, approve: false }, quiet);
      return { applied: false, reason };
    }
    await extConsentHandler.handler({ tempId: disclosure.tempId, approve: true }, quiet);
    const done = found('ext-install-done');
    if (!done?.installed) return refused() || { applied: false, reason: 'the update did not complete' };
    log(`[agent-wrangler] extension ${id} auto-updated to ${done.sha.slice(0, 8)}; it loads when Agent Wrangler restarts`);
    return { applied: true, sha: done.sha };
  } catch (err) {
    return { applied: false, reason: String(err?.message || err) };
  }
}
