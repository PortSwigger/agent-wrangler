import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { externalDir, generationRoot, installedDir, isValidExtensionId, readProvenance, tmpDir } from './provenance.js';

// Discovery of installed extensions: provenance selects immutable generations;
// hand-placed extensions live directly under <DATA_DIR>/extensions/<id>/.
// Each has an index.js default-exporting a manifest. DATA_DIR-relative: a fresh
// AW_DATA_DIR) starts with no installed extensions the same way it starts with
// no sessions, and server/test-setup.js redirects AW_DATA_DIR so the tests
// inherit that isolation for free.
//
// NOTHING here throws. Every failure becomes a `quarantine` reason carried on
// the returned entry, which loadExtensions turns into a settings row that
// contributes nothing — see its failure-posture comment. A directory that can
// only be half-understood must not take the board down with it.
//
// Stays a LEAF: node:fs / node:path / node:url and the provenance leaf only.

// A static import of these breaks BOOT FOR THE WHOLE SERVER, not just one
// extension: server/extensions/** is imported by mcp/client-config.js and
// agent-skills.js, which the agent adapters import, so reaching back into
// session-manager / state-reader / tmux-scraper / the server entry / host-api/
// closes a real module cycle and nothing comes up at all. That is a far worse
// failure than one broken extension, which is the entire reason this scan
// exists.
//
// It is a CORRECTNESS rule, NOT a security one, and it is trivially bypassed by
// `await import(...)` at run time. Nothing here is trying to stop hostile code:
// an extension runs in-process with full access to the machine (see the trust
// framing in the spec), so there is no boundary to enforce. It catches the
// honest mistake.
//
// Shared with index.test.js, which asserts the same list over the in-repo
// manifests — one array so the runtime scanner and the test cannot drift.
//
// The server-entry pattern requires TWO OR MORE levels for a reason: from a
// builtin at server/extensions/<id>/index.js the entry is `../../index.js` (and
// `../../../index.js` from a file in a subdirectory of one), while a SINGLE
// level can only ever be an extension's own manifest — an installed extension
// lives under <DATA_DIR>/extensions/<id>/, from which no relative path reaches
// the repo at all, so `from '../index.js'` there is a self-reference. That is
// exactly what a manifest self-check in test/ writes, and matching it quarantined
// the extension with a reason about server core modules.
export const FORBIDDEN_IMPORTS = [
  /\/(session-manager|state-reader|tmux-scraper)\.js['"]/,
  /from\s+['"](\.\.\/){2,}index\.js['"]/,
  /\/host-api\//,
];

const MAX_SCAN_BYTES = 2 * 1024 * 1024;

// An extension's own TESTS are not in the server's import graph, which is the
// same reason node_modules is skipped below: only a module the MANIFEST can
// reach closes the cycle this rule exists to prevent. Nothing imports a test
// file but a test runner, so scanning one can only produce a false positive —
// and it did, on the most obvious test an extension can ship (see
// FORBIDDEN_IMPORTS). Matched by NAME, so it costs nothing and cannot be
// mistaken for a security boundary: an extension wanting to hide a static
// import in a file called `x.test.js` has `await import()` sitting right there.
const TEST_DIRS = /^(test|tests|__tests__|spec|__mocks__)$/;
const TEST_FILES = /\.(test|spec)\.js$/;

// `<root>/skills/` is agent-facing CONTENT, not modules: Agent Wrangler reads
// SKILL.md out of it and hands the directory to an agent, and nothing in the
// server's import graph can reach a script a skill ships for its agent to run.
// Skipped at the root only — a `skills/` directory nested inside the
// extension's own code is ordinary code.
const SKILLS_DIR = 'skills';

// Every .js directly under `dir` or in its subdirectories, excluding
// node_modules — an extension's dependencies are third-party packages that
// legitimately contain anything, and they are not what this rule is about (they
// cannot be static-imported by the server's own graph, only by the manifest) —
// and excluding the extension's own tests, for the same reason.
function ownJsFiles(dir, out = [], root = dir) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (dir === root && e.name === SKILLS_DIR) continue;
      if (!TEST_DIRS.test(e.name)) ownJsFiles(full, out, root);
    } else if (e.isFile() && e.name.endsWith('.js') && !TEST_FILES.test(e.name)) out.push(full);
  }
  return out;
}

export function importViolation(dir) {
  for (const file of ownJsFiles(dir)) {
    let body;
    try {
      // Bounded: a generated or bundled file can be megabytes, and this runs at
      // boot for every installed extension.
      if (fs.statSync(file).size > MAX_SCAN_BYTES) continue;
      body = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of body.split('\n')) {
      if (/^\s*import\b/.test(line) && FORBIDDEN_IMPORTS.some((re) => re.test(line))) {
        return `${path.relative(dir, file)} statically imports a server core module (${line.trim()})`;
      }
    }
  }
  return null;
}

// Capabilities the manifest now asks for that its recorded consent does not
// cover. Checked HERE rather than at install time as well, because a manifest
// can widen `requires` in place on disk after consent — editing the file is all
// it takes — and an extension must never silently gain a capability a human
// never approved. A narrowed or unchanged set proceeds on the recorded consent.
//
// An extension with NO provenance record (a hand-dropped directory, a legitimate
// dev workflow) has nothing to compare against and is not gated: it was placed
// there by hand, which is its own consent.
export function unconsentedCapabilities(requires, record) {
  if (!record || !Array.isArray(record.requires)) return [];
  const consented = new Set(record.requires);
  return [...new Set(requires.filter((c) => !consented.has(c)))];
}

// Everything that decides whether an IMPORTED manifest may be admitted, shared
// by boot discovery and the install handler so the two cannot drift: an install
// that skipped one of these checks would land an extension boot would then
// quarantine, which reads as an install that silently did nothing.
//
// `base` is `{id, dir, external, provenance}` — the id being the DIRECTORY name,
// which is the authority the manifest is held to. Returns the entry to stage, or
// the quarantine reason discovery would have carried; the caller decides which
// of those it can live with (discovery quarantines, an install refuses).
//
// `importViolation` is deliberately NOT part of this: it runs BEFORE the import,
// and both callers have to run it there rather than after the fact.
export function admitExternal(manifest, base) {
  const folded = foldedIntoCore(base.id);
  if (folded) return { ok: false, quarantine: folded };
  if (!manifest || typeof manifest !== 'object') return { ok: false, quarantine: 'index.js has no default-exported manifest object' };
  // EXTERNAL ONLY: the id and the directory name must agree, or the on-disk
  // layout lies about what is installed — the provenance record, the /ext/<id>/
  // asset route and the uninstall path are all keyed on one of the two, and a
  // mismatch makes them disagree silently.
  if (manifest.id !== base.id) {
    return { ok: false, quarantine: `manifest id "${String(manifest.id)}" does not match its directory name "${base.id}"` };
  }
  const widened = unconsentedCapabilities([...(manifest.requires || [])], base.provenance);
  if (widened.length) {
    return { ok: false, quarantine: `widened-and-unconsented requires (${widened.join(', ')}) — reinstall to re-consent` };
  }
  // `dir` is overwritten AFTER the manifest spread: a manifest exports its own
  // `dir` from import.meta.url, and for an installed one the discovered path is
  // the authority (validateManifest resolves `client`/`styles` under it).
  return { ok: true, entry: { ...manifest, ...base } };
}

// Installed extensions whose feature now ships in core, by directory name, each
// with what replaced it. Core never loads one (its hooks would double up with
// the built-in), so discovery quarantines it before importing anything and an
// install refuses it; the row stays visible so it can be uninstalled.
export const FOLDED_INTO_CORE = {
  'aw-codex-policy': 'Codex sandbox & approvals is built in now (Settings › Sessions and the dispatch dialog\'s Advanced options) — uninstall this extension',
  needsyou: 'Needs you is built in now, so this installed copy is not loaded — delete its folder; your requests are kept',
};

export function foldedIntoCore(id) {
  return Object.hasOwn(FOLDED_INTO_CORE, id) ? FOLDED_INTO_CORE[id] : null;
}

// An interrupted install leaves nothing but a staging directory, which is the
// whole reason the install lock can be in-memory (a restart cancels nothing
// meaningful). Swept at boot rather than on a timer: there is exactly one moment
// at which no install can be in flight, and this is it.
export function sweepStaging(dir = tmpDir()) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch {
    // A staging dir that cannot be removed is a disk problem, not a reason to
    // refuse to boot — the next install fails loudly on its own.
  }
}

export async function discoverExternal({ dir = externalDir(), provenance = readProvenance(), importer = (url) => import(url) } = {}) {
  let names;
  try {
    names = fs.readdirSync(dir, { withFileTypes: true })
      // The dot-prefix skip is what excludes the install staging dir
      // (<DATA_DIR>/extensions/.tmp/), so a half-finished clone is never
      // discovered as an extension.
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort();
  } catch {
    names = [];
  }
  names = [...new Set([...names, ...Object.keys(provenance).filter((id) => isValidExtensionId(id) && Object.hasOwn(provenance[id], 'generation'))])].sort();
  const out = [];
  for (const name of names) {
    let extDir;
    try {
      extDir = installedDir(name, provenance[name], dir);
    } catch (err) {
      out.push({ id: name, external: true, provenance: provenance[name], quarantine: err.message });
      continue;
    }
    // The installation id stays authoritative even when the manifest cannot
    // load. No provenance means a hand-placed, non-updatable extension.
    const base = { id: name, dir: extDir, external: true, provenance: provenance?.[name] ?? null };
    const folded = foldedIntoCore(name);
    if (folded) { out.push({ ...base, quarantine: folded }); continue; }
    const violation = importViolation(extDir);
    if (violation) { out.push({ ...base, quarantine: violation }); continue; }
    let manifest;
    try {
      const mod = await importer(pathToFileURL(path.join(extDir, 'index.js')).href);
      manifest = mod?.default;
    } catch (err) {
      out.push({ ...base, quarantine: `could not load index.js (${err?.message || err})` });
      continue;
    }
    const admitted = admitExternal(manifest, base);
    if (!admitted.ok) { out.push({ ...base, quarantine: admitted.quarantine }); continue; }
    out.push(admitted.entry);
  }
  return out;
}

// Run only at startup, after activation and the instance lock: a second process
// must not reclaim files still used by the server holding that lock.
export function sweepGenerations(entries, { dir = externalDir(), provenance = readProvenance() } = {}) {
  const loaded = entries.filter((e) => e.external);
  const keep = new Set(loaded.map((e) => e.dir).filter(Boolean).map((p) => path.resolve(p)));
  const retain = new Set();
  for (const [id, record] of Object.entries(provenance)) {
    if (!isValidExtensionId(id)) continue;
    try {
      const selected = installedDir(id, record, dir);
      keep.add(selected);
      if (!fs.statSync(path.join(selected, 'index.js')).isFile()) retain.add(id);
    } catch { retain.add(id); }
  }
  for (const entry of loaded) if (entry.quarantine) retain.add(entry.id);
  const remove = (target) => {
    try { fs.rmSync(target, { recursive: true, force: true }); } catch { /* retry at next startup */ }
  };
  let ids;
  try { ids = fs.readdirSync(path.join(dir, '.generations'), { withFileTypes: true }); } catch { return; }
  for (const id of ids) {
    if (!id.isDirectory() || !isValidExtensionId(id.name) || !provenance[id.name]?.generation || retain.has(id.name)) continue;
    const root = generationRoot(id.name, dir);
    let generations;
    try { generations = fs.readdirSync(root, { withFileTypes: true }); } catch { continue; }
    for (const generation of generations) {
      const target = path.join(root, generation.name);
      if (generation.isDirectory() && !keep.has(target)) remove(target);
    }
  }
  for (const entry of loaded) {
    if (retain.has(entry.id) || !provenance[entry.id]?.generation) continue;
    if (entry.dir !== installedDir(entry.id, provenance[entry.id], dir)) continue;
    const legacy = installedDir(entry.id, null, dir);
    if (!keep.has(legacy)) remove(legacy);
  }
}
