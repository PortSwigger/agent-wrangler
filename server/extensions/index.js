import path from 'node:path';
import semver from 'semver';
import { pinnedUpdateReason } from './provenance.js';
import { readConfig, extensionEnabled, extensionSettings } from '../config-store.js';
import { SKILLS_ROOT, skillAt, skillsIn } from '../skill-catalog.js';
import { validateSettingDef } from './setting-constraints.js';
import { normalizeCodexPolicy } from './codex-policy.js';
import { normaliseTelemetryDecl, VERSION_RE } from './telemetry-schema.js';
import { isValidBranchName } from '../worktree.js';
import { BOARD_FIELDS, manifestHalves } from './manifest-halves.js';
import { warnLegacy } from '../deck/legacy.js';
import { clientViewFor } from '../session-api/client-view.js';
import { parseCombo, SCOPES as KEY_SCOPES } from '../../public/keybindings.js';
import checklist from './builtin/checklist/index.js';
import todos from './builtin/todos/index.js';
import adversarialReview from './builtin/adversarial-review/index.js';
import taskMemory from './builtin/task-memory/index.js';
import jira from './builtin/jira/index.js';
import sounds from './builtin/sounds/index.js';
import themes from './builtin/themes/index.js';
import needsyou from './builtin/needsyou/index.js';

// The extensions API: one manifest per optional feature, gated as a unit by
// `extensions.<id>` in config.json (config-store's extensionEnabled, defaulting
// to the manifest's own `defaultEnabled`). The loaded object is a LIVE REGISTRY,
// not a boot snapshot: `loadExtensions` fills it once and `registerExtension` /
// `unregisterExtension` mutate that same object afterwards, so an install or a
// settings flip takes effect in-process. Every consumer below reads the object's
// fields at CALL time, which is what makes mutating it in place enough — and why
// nothing may ever REASSIGN `loaded.list` (server/index.js and the control
// handlers hold that array by reference).
//
// What a live change cannot do is unload code: Node keeps an imported module
// forever, so an uninstall deregisters and deactivates but the module itself
// stays in the cache until a restart, and an UPDATE of an already-registered id
// keeps restart semantics rather than run two versions at once.
//
// This module is a LEAF and every builtin manifest must stay leaf-compatible: it
// is imported by server/mcp/client-config.js and server/agent-skills.js, which the
// agent adapters (server/agents/*) import, so nothing under server/extensions/**
// may import session-manager / state-reader / tmux-scraper / index.js / the
// host-api/ directory (asserted by index.test.js). A manifest's tools, handlers,
// hooks and sweeps therefore reach the server only through the per-extension
// `host` façade they are handed, built by server/index.js from this loader's
// `requires` list — the loader itself cannot build one, since a builder binds
// singletons it may not import. `semver` below is an npm package, not a server
// module, so importing it breaches nothing: the leaf rule is about reaching back
// into the server core, not about third-party code.
//
// BUILTIN is the shipped set: each entry is a manifest living in its own
// directory, `server/extensions/builtin/<id>/` (index.js exporting `dir` from
// import.meta.url and the manifest as default, an optional `public/` for
// client/styles, an optional `skills/<name>/SKILL.md`). Registering one is a
// single import plus a row in this array — everything below already routes
// through the loader's lists, and the invariants over the real set (index.test.js)
// pick the new entry up without edits. `checklist`, `todos`, `adversarial-review`, `task-memory`, `jira`, `sounds`, `themes` and `needsyou` are the shipped set. The directory name MUST equal the
// manifest id, the same rule an installed extension is held to (external.js).
export const BUILTIN = [
  checklist,
  todos,
  adversarialReview,
  taskMemory,
  jira,
  sounds,
  themes,
  needsyou,
];

// Every graph key rebuildOnce (server/index.js) sets itself. A contributor
// colliding with one would silently overwrite core state on every ~4s tick,
// where nothing may log — so it is refused at boot instead (assertGraphKeys,
// run by index.js against the real stores once they exist).
export const RESERVED_GRAPH_KEYS = new Set([
  'nodes', 'edges', 'sessions', 'history', 'generatedAt', 'tasks', 'schedules', 'extensions',
  'legacyBoardSettings', 'trustCodexLaunchCwd', 'trustClaudeLaunchCwd',
  'autoFixPrChecksDefault', 'mailWakesDormant', 'suppressNudgedPrToasts', 'prModelFooter', 'defaultSessionCwd', 'defaultRuntime', 'runtimeOffer',
  'codexPolicyDefaults', 'backgroundModel', 'quarantinedBuiltins', 'toolSchemaFailures', 'missingExtensionFiles',
]);

// The CLOSED capability vocabulary a manifest's `requires` is drawn from. It
// lives HERE rather than beside the builders because the loader validates
// `requires` at manifest-load time and cannot import the non-leaf host-api/.
// host-api/index.test.js asserts V1_BUILDERS' keys and this set match in BOTH
// directions — that test is what keeps the two in step without an import, so a
// new capability is a two-file change by design.
export const CAPABILITIES = new Set([
  'schema:zod',
  'sessions:read', 'sessions:wake', 'sessions:archive', 'sessions:spawn', 'sessions:env', 'sessions:kill',
  'tasks:read', 'tasks:write', 'tasks:archive',
  'memory:read', 'memory:append',
  'events',
  'deliver',
  'board:rebuild', 'board:broadcast',
  'terminals:create',
  'schedules:read', 'schedules:write',
  'mail:read', 'mail:send',
  'usage:read',
  'sessions:bill',
  'sessions:interrupt',
  'links:read',
  'links:write',
  'images:keep',
  'files:view',
  'agents:read',
  'agents:headless',
  'agents:headless-tool',
  'operations:run',
  'telemetry:emit',
]);

// Capabilities with NO server façade: grants the BROWSER half checks (slots.js
// apiFor) rather than anything buildHostApi binds. They share the manifest's
// `requires` list, so the consent dialog discloses them like any other, but
// buildHostApi skips them and V1_BUILDERS has no key for them — which is why
// they are a separate set, disjoint from CAPABILITIES (host-api/index.test.js).
//   cards:hideChips — hide chips in the board cards' meta row (api.cards).
//   files:open — open the file links clicked in chat and the terminal (file.open).
//   board:press — press the board's buttons, cards and menu rows (api.targets.press).
//   session:type — type and send prompts into the open session (api.sessionPanel.type).
//   board:wasm-worker — checked by the board server, not slots.js: while an
//     enabled extension holds it, every board page is sent WASM_WORKER_CSP
//     (http-handler.js) instead of BOARD_CSP.
export const BOARD_WASM_WORKER = 'board:wasm-worker';
export const CLIENT_CAPABILITIES = new Set(['cards:hideChips', 'files:open', 'board:press', 'session:type', BOARD_WASM_WORKER]);

// Whether an enabled extension holds `capability`, read live so an enable,
// disable, quarantine or uninstall changes the answer on the next request.
export function enabledHolds(loaded, capability) {
  return loaded.list.some((e) => e.enabled && !e.quarantine && e.requires.includes(capability));
}

// The CLOSED vocabulary a manifest's `hideDispatchField` is drawn from: the
// core dispatch-modal fields an extension may take over by drawing its own
// control in the `dispatch.field` slot (public/slots.js). Deliberately SMALL —
// each name is a field the core draws AND a commitment that app.js has a row id
// for it (DISPATCH_FIELD_ROWS) and index.html a wrapper. Widening it is a MINOR
// and three more edits; `worktree` (1.19.0) is the fifth, for a runtime that
// cannot honour a worktree at all. `quickLaunch` (1.28.0) is the sixth: the
// ⌘1–⌘3 buttons, for an extension that ranks its own quick launches — hiding
// it also frees those keys for the extension's bindings. Keep it at six unless
// a real extension needs more.
//
// A STATIC array on the manifest, not a function, for the same reason
// `requires` is: the board has to know what an extension may suppress before
// any of its code runs, and a function could answer differently per call. (A
// contribution's own `hides` MAY be a function of the draft — that only picks
// WHEN to hide, inside the ceiling this array declares.)
export const DISPATCH_FIELDS = new Set(['effort', 'autoCompactTokens', 'runtime', 'model', 'worktree', 'quickLaunch']);

// `onBeforeDispatch` is the one hook that runs while the session does not yet
// exist anywhere: it fires after dispatch has settled the card id, cwd and
// worktree but BEFORE the launch command is built and the pane started, which
// is the only window in which an extension can persist state that the agent's
// very first tool call may already depend on. `onDispatch` fires after the
// entry is saved — correct for anything reacting to a new card, too late for an
// invariant the launched process itself relies on.
// What one extension's session hook is handed: the payload as fired, except
// `ext` — the dispatch's `{ [extId]: data }` bag from the dialog's
// dispatch.field contributions — narrowed to THIS extension's slice (null when
// it sent none), so no extension reads what a sibling's browser half sent.
export function hookPayloadFor(extId, payload) {
  if (!payload || !('ext' in payload)) return payload;
  const bag = payload.ext && typeof payload.ext === 'object' ? payload.ext : {};
  return { ...payload, ext: Object.hasOwn(bag, extId) ? bag[extId] : null };
}

export const SESSION_HOOKS = ['onBeforeDispatch', 'onArchive', 'onFork', 'onPurge', 'onDispatch', 'onResume'];

// Hooks whose RETURN VALUE core uses, declared on the manifest's `hooks` object
// (the lifecycle hooks above are fire-and-forget and live under `session`).
//   session.launchContext({ sid, task, agent, runtime, reason, parentId?, ext, host })
//     -> { env?, addDirs?, codexConfig?, refuse?, refuseIfSet? } | Promise of it — see server/launch-context.js.
//   session.prepare({ sessionId, taskId, cwd, repoRoot, willCreateWorktree, agent, spawnedBy, ext, runtime, ownLaunch, host })
//     -> void | { abort?, warnings? } | Promise of it — awaited in order before a
//     NEW session's worktree is created; see server/session-prepare.js.
//   links.normalise({ link, host })
//     -> the stored link | undefined — a SYNCHRONOUS claim on a link type. Return
//     undefined for a type that is not yours; throw to reject an invalid link of
//     yours. See server/mcp/links.js.
export const VALUE_HOOKS = ['session.launchContext', 'session.prepare', 'session.beforeSpawn', 'session.spawned', 'links.normalise'];
export const LAUNCH_PHASES = ['dispatch', 'resume', 'fork'];
export const LOCATION_HOOKS = ['provision', 'open', 'suspend', 'resume', 'delete', 'unpushed', 'transcript', 'diff', 'codexId'];
const ID_RE = /^[a-z][a-z0-9-]*$/;

// A settings DEF, not a value: what the Extensions tab draws a row for and what
// ext-setting-set validates an incoming value against. Keys are camelCase and
// namespaced per extension in config.json (`extensionSettings.<id>.<key>`), so
// two manifests can both declare `registryUrl` with no collision and nothing
// needs a `reg` claim for them — only the within-manifest duplicate check below.
//
// No `default` on a def: an unset setting reads as `undefined` and the extension
// supplies its own fallback. A def-level default would be a fourth thing to
// validate and a second place a default can disagree with the code reading it,
// and an extension that is deliberately inert until a value is set needs
// `undefined` to be distinguishable from a value.
//
// No `secret` type either. A masked input that still round-trips through
// config.json in plaintext would imply a protection that does not exist, and
// nothing about an extension is protected from an extension anyway — the
// capability list is disclosure, not a sandbox.
//
// Constraint fields (`min`/`max`/`step` on a number, `maxLength`/`pattern` on
// text, `options` on a select) are DECLARATIVE: their legality is checked here
// via validateSettingDef, and a value is measured against them on the write
// path (ext-setting-set) by checkSettingValue — both from
// setting-constraints.js, so the two cannot drift. The Extensions panel mirrors
// them onto the native input as an AFFORDANCE; the server write path is the
// enforcement, and it rejects rather than clamps.
const SETTING_KEY_RE = /^[a-z][a-zA-Z0-9]*$/;
const SETTING_TYPES = ['text', 'number', 'toggle', 'select', 'list', 'textarea'];

const HEADLESS_TOOL_RE = /^[A-Za-z0-9_.:-]{1,200}$/;
const HEADLESS_TOOL_KEYS = new Set(['tool', 'source']);

// The tools `host.agents.headlessTool` may name, declared up front so the
// consent dialog can show them: `[{ tool, source? }]`, `source` being the MCP
// server source Claude reports for the tool's server (`claudeai` for a
// claude.ai connector), checked on every run.
function validateHeadlessTools(ext) {
  if (ext.headlessTools == null) return;
  if (!Array.isArray(ext.headlessTools)) fail(ext, 'headlessTools must be an array of { tool, source? }');
  if (ext.headlessTools.length && !(ext.requires || []).includes('agents:headless-tool')) fail(ext, 'headlessTools requires the agents:headless-tool capability');
  for (const [i, t] of ext.headlessTools.entries()) {
    if (!t || typeof t !== 'object' || Array.isArray(t)) fail(ext, `headlessTools[${i}] must be { tool, source? }`);
    for (const k of Object.keys(t)) if (!HEADLESS_TOOL_KEYS.has(k)) fail(ext, `headlessTools[${i}]: unknown key "${k}"`);
    if (typeof t.tool !== 'string' || !HEADLESS_TOOL_RE.test(t.tool)) fail(ext, `headlessTools[${i}].tool must match ${HEADLESS_TOOL_RE}`);
    if (t.source !== undefined && (typeof t.source !== 'string' || !HEADLESS_TOOL_RE.test(t.source))) fail(ext, `headlessTools[${i}].source must match ${HEADLESS_TOOL_RE}`);
  }
}

function fail(ext, reason) {
  const id = ext && typeof ext.id === 'string' ? ext.id : '<no id>';
  throw new Error(`Extension ${id}: ${reason}`);
}

// Agent Wrangler's own skill names, read once: this is on the boot path for every
// manifest. SKILLS_ROOT may sit behind AW_INSTALL_ROOT's symlink, which an
// upgrade repoints under a running process, so the set is the boot version's;
// manifests are validated once at boot too, against that same version.
// They are the OTHER half of what a `skills` entry may resolve to — an
// extension has always been able to gate an in-repo skill without shipping one.
let repoNames = null;
function inRepoSkillNames() {
  if (!repoNames) repoNames = new Set(skillsIn(SKILLS_ROOT).map((e) => e.name));
  return repoNames;
}

// Does this manifest SHIP `<dir>/skills/<name>`? The frontmatter `name` has to
// agree with the declared one, or the catalog would publish the skill under a
// name the manifest never claimed — and therefore never gates and never
// disables with itself.
function shipsSkill(dir, name) {
  if (typeof dir !== 'string' || !path.isAbsolute(dir)) return false;
  return skillAt(path.join(dir, 'skills', name))?.name === name;
}

// Throws (naming the extension) on any manifest shape the rest of the server
// would otherwise misread silently. `dir` is the manifest module's own directory
// (it exports it from import.meta.url) — the only thing a `client` path may
// resolve inside, and only under its public/ subdir, since that is what the
// /ext/<id>/ static route will serve.
export function validateManifest(ext, { dir = ext?.dir, repoSkills = inRepoSkillNames() } = {}) {
  if (!ext || typeof ext !== 'object') throw new Error('Extension <no id>: manifest is not an object');
  if (typeof ext.id !== 'string' || !ID_RE.test(ext.id)) fail(ext, `id must match ${ID_RE} (got ${JSON.stringify(ext.id)})`);
  // `core` is Agent Wrangler's own telemetry emitter (`core.*` events), so no
  // extension may take the id and emit as it.
  if (ext.id === 'core') fail(ext, 'id "core" is reserved for Agent Wrangler itself');
  if (typeof ext.label !== 'string' || !ext.label) fail(ext, 'label must be a non-empty string');
  if (ext.board != null) {
    if (typeof ext.board !== 'object' || Array.isArray(ext.board)) fail(ext, `board must be an object of ${BOARD_FIELDS.join(', ')}`);
    for (const k of Object.keys(ext.board)) if (!BOARD_FIELDS.includes(k)) fail(ext, `board.${k} is not a board field (known: ${BOARD_FIELDS.join(', ')})`);
    for (const k of BOARD_FIELDS) if (ext[k] != null) fail(ext, `${k} belongs under board in a manifest that has a board half`);
  }
  if (ext.boardApi != null && (typeof ext.boardApi !== 'string' || semver.validRange(ext.boardApi) == null)) {
    fail(ext, 'boardApi must be a valid semver range');
  }
  const board = manifestHalves(ext).board;
  const boardKey = (k) => (ext.board != null ? `board.${k}` : k);
  if (ext.help != null && typeof ext.help !== 'string') fail(ext, 'help must be a string');
  // Consent-modal and settings-row prose. Optional, and third-party strings for
  // an installed extension — checked only for TYPE here; every consumer renders
  // them via textContent, so nothing downstream cares what is in them.
  for (const key of ['description', 'author', 'homepage']) {
    if (ext[key] != null && typeof ext[key] !== 'string') fail(ext, `${key} must be a string`);
  }
  // What of the host façade this manifest gets. An undeclared capability's key
  // is structurally absent, so a typo here is a TypeError deep in a tool rather
  // than anything a human would connect back to the manifest — refuse at boot.
  if (ext.requires != null) {
    if (!Array.isArray(ext.requires) || ext.requires.some((c) => typeof c !== 'string' || !c)) {
      fail(ext, 'requires must be an array of capability names');
    }
    for (const c of ext.requires) {
      if (!CAPABILITIES.has(c) && !CLIENT_CAPABILITIES.has(c)) fail(ext, `unknown capability "${c}" (known: ${[...CAPABILITIES, ...CLIENT_CAPABILITIES].sort().join(', ')})`);
    }
  }
  // `version` (1.72.0, optional): the extension's own version, stamped on its
  // telemetry events as `emitterVersion`.
  if (ext.version != null && (typeof ext.version !== 'string' || !VERSION_RE.test(ext.version))) {
    fail(ext, 'version must be a version like 1.2.3');
  }
  // `telemetry` (1.72.0): an event catalogue to emit (`telemetry:emit`). Shape
  // and capability are checked here; the loader carries the normalised form for
  // index.js to register. Where events go is core's, never a manifest's.
  const tele = normaliseTelemetryDecl(ext.telemetry, Array.isArray(ext.requires) ? ext.requires : []);
  if (tele.error) fail(ext, tele.error);
  // Which core dispatch-modal rows this extension's browser half may hide. The
  // DISCLOSURE half of the two-key veto — a contribution's own `hides` is
  // filtered against it client-side, so the browser can never widen what the
  // manifest declared.
  if (ext.hideDispatchField != null) {
    if (!Array.isArray(ext.hideDispatchField) || ext.hideDispatchField.some((f) => typeof f !== 'string' || !f)) {
      fail(ext, 'hideDispatchField must be an array of dispatch field names');
    }
    for (const f of ext.hideDispatchField) {
      if (!DISPATCH_FIELDS.has(f)) fail(ext, `unknown dispatch field "${f}" (known: ${[...DISPATCH_FIELDS].sort().join(', ')})`);
    }
  }
  // The keys this extension's browser half may bind via api.keys.bind (1.26.0):
  // `[{ combo, scope }]`. The disclosure half, like hideDispatchField — the
  // board drops any bind() whose combo+scope isn't declared here.
  if (ext.keybindings != null) {
    if (!Array.isArray(ext.keybindings) || ext.keybindings.some((k) => !k || typeof k !== 'object' || typeof k.combo !== 'string' || typeof k.scope !== 'string')) {
      fail(ext, 'keybindings must be an array of { combo, scope }');
    }
    for (const k of ext.keybindings) {
      try { parseCombo(k.combo); } catch (err) { fail(ext, `keybindings: ${err.message}`); }
      if (!KEY_SCOPES.includes(k.scope)) fail(ext, `keybindings: unknown scope "${k.scope}" (known: ${KEY_SCOPES.join(', ')})`);
    }
  }
  // The host API range this manifest was written against. Only its SHAPE is
  // checked here — whether the served version satisfies it is buildHostApi's
  // call, since this leaf does not know what version is served. Duplicated
  // one-liner, deliberately: see host-api/version.js isValidRange.
  if (ext.engines?.wranglerApi != null) {
    const range = ext.engines.wranglerApi;
    if (typeof range !== 'string' || semver.validRange(range) == null) {
      fail(ext, 'engines.wranglerApi must be a valid semver range');
    }
  }
  // The branch an opted-in install follows instead of the default (1.39.0),
  // mirrored in package.json's wranglerExtension block so it is consented to.
  if (ext.earlyAdopter != null) {
    if (typeof ext.earlyAdopter !== 'object' || Array.isArray(ext.earlyAdopter) || !isValidBranchName(ext.earlyAdopter.branch)) {
      fail(ext, 'earlyAdopter must be { branch } with a plain git branch name');
    }
  }
  if (ext.stores != null) {
    if (typeof ext.stores !== 'object') fail(ext, 'stores must be an object of factories');
    for (const [name, factory] of Object.entries(ext.stores)) {
      if (typeof factory !== 'function') fail(ext, `stores.${name} must be a factory function`);
    }
  }
  if (ext.settings != null) {
    if (!Array.isArray(ext.settings)) fail(ext, 'settings must be an array of setting definitions');
    const keys = new Set();
    const themeToggles = new Set();
    for (const [i, s] of ext.settings.entries()) {
      if (!s || typeof s !== 'object') fail(ext, `settings[${i}] is not an object`);
      if (typeof s.key !== 'string' || !SETTING_KEY_RE.test(s.key)) fail(ext, `settings[${i}].key must match ${SETTING_KEY_RE} (got ${JSON.stringify(s.key)})`);
      if (keys.has(s.key)) fail(ext, `duplicate setting key "${s.key}"`);
      keys.add(s.key);
      if (!SETTING_TYPES.includes(s.type)) fail(ext, `settings.${s.key}.type must be one of ${SETTING_TYPES.join(', ')}`);
      if (typeof s.label !== 'string' || !s.label) fail(ext, `settings.${s.key}.label must be a non-empty string`);
      // Third-party prose. Type-checked only, exactly like description/author/
      // homepage above — every consumer renders these via textContent.
      for (const k of ['help', 'placeholder']) {
        if (s[k] != null && typeof s[k] !== 'string') fail(ext, `settings.${s.key}.${k} must be a string`);
      }
      // `hidden` keeps the def off the Extensions dialog's rows: a value the
      // extension manages itself (a settings.panel, api.settings.set) and a
      // human has no row-shaped way to edit. Any type may carry it.
      if (s.hidden != null && typeof s.hidden !== 'boolean') fail(ext, `settings.${s.key}.hidden must be a boolean`);
      // `theme` (1.46.0) makes a toggle switch one of this manifest's own
      // `themes`: false leaves it out of the picker and its assets unserved.
      if (s.theme != null) {
        if (s.type !== 'toggle') fail(ext, `settings.${s.key}.theme is only valid on a toggle setting`);
        if (board.themes == null) fail(ext, `settings.${s.key}.theme requires the manifest's themes`);
        if (typeof s.theme !== 'string' || !ID_RE.test(s.theme)) fail(ext, `settings.${s.key}.theme must be a theme id matching ${ID_RE}`);
        if (themeToggles.has(s.theme)) fail(ext, `settings.${s.key}.theme "${s.theme}" is already switched by another setting`);
        themeToggles.add(s.theme);
      }
      const badConstraint = validateSettingDef(s);
      if (badConstraint) fail(ext, `settings.${s.key}.${badConstraint}`);
    }
  }
  for (const [i, t] of (ext.tools || []).entries()) {
    if (!t || typeof t.name !== 'string' || !t.name) fail(ext, `tools[${i}] has no name`);
    if (typeof t.handler !== 'function') fail(ext, `tool ${t.name} has no handler function`);
  }
  for (const [i, h] of (ext.handlers || []).entries()) {
    if (!h || typeof h.type !== 'string' || !h.type) fail(ext, `handlers[${i}] has no type`);
    if (typeof h.handler !== 'function') fail(ext, `handler ${h.type} has no handler function`);
  }
  // A declared skill must RESOLVE, to one of exactly two places: an in-repo
  // agent-skills/skills/<name> (all a manifest could name before an extension
  // could ship one, and still how it gates one) or its own
  // `<dir>/skills/<name>/SKILL.md`. A name matching neither was silently inert
  // — the manifest claimed a skill, the catalog had never heard of the
  // directory, and nothing anywhere said so.
  //
  // Shipping a directory that SHADOWS an in-repo skill is refused rather than
  // resolved either way round: the catalog keeps the in-repo one, so the
  // extension's copy would be dead content reading exactly like the skill the
  // agent is actually getting.
  for (const [i, s] of (ext.skills || []).entries()) {
    if (typeof s !== 'string' || !s) fail(ext, `skills[${i}] must be a skill name`);
    if (repoSkills.has(s)) {
      if (shipsSkill(dir, s)) fail(ext, `skill "${s}" collides with the in-repo skill of the same name`);
    } else if (!shipsSkill(dir, s)) {
      fail(ext, `unknown skill "${s}" — neither agent-skills/skills/${s} in Agent Wrangler nor skills/${s}/SKILL.md declaring \`name: ${s}\` under this extension`);
    }
  }
  if (ext.skillsFor != null && typeof ext.skillsFor !== 'function') fail(ext, 'skillsFor must be a function');
  if (ext.codexPolicy != null && typeof ext.codexPolicy !== 'function') fail(ext, 'codexPolicy must be a function');
  // A required tool policy (server/tool-policy.js), asked on every launch.
  if (ext.toolPolicy != null && typeof ext.toolPolicy !== 'function') fail(ext, 'toolPolicy must be a function');
  validateHeadlessTools(ext);
  if (ext.hideTool != null && typeof ext.hideTool !== 'function') fail(ext, 'hideTool must be a function');
  validateClientScopes(ext);
  if (ext.graph != null && typeof ext.graph !== 'function') fail(ext, 'graph must be a function');
  if (ext.onTaskDelete != null && typeof ext.onTaskDelete !== 'function') fail(ext, 'onTaskDelete must be a function');
  if (ext.hooks != null) {
    if (typeof ext.hooks !== 'object' || Array.isArray(ext.hooks)) fail(ext, 'hooks must be an object');
    for (const [k, fn] of Object.entries(ext.hooks)) {
      if (!VALUE_HOOKS.includes(k)) fail(ext, `unknown hook "${k}" (known: ${VALUE_HOOKS.join(', ')})`);
      if (typeof fn !== 'function') fail(ext, `hooks["${k}"] must be a function`);
    }
  }
  // Lifecycle: `activate({ host })` runs when the extension turns on (boot, an
  // install, a settings flip) and `deactivate({ host })` when it turns off. Where
  // a store or watcher is started and stopped. A throwing activate quarantines
  // the extension; a throwing deactivate is logged and ignored.
  for (const k of ['activate', 'deactivate']) {
    if (ext[k] != null && typeof ext[k] !== 'function') fail(ext, `${k} must be a function`);
  }
  if (ext.session != null) {
    if (typeof ext.session !== 'object') fail(ext, 'session must be an object of hooks');
    for (const [k, fn] of Object.entries(ext.session)) {
      if (!SESSION_HOOKS.includes(k)) fail(ext, `unknown session hook "${k}" (known: ${SESSION_HOOKS.join(', ')})`);
      if (typeof fn !== 'function') fail(ext, `session.${k} must be a function`);
    }
  }
  for (const [i, s] of (ext.sweeps || []).entries()) {
    if (!s || typeof s.id !== 'string' || !s.id) fail(ext, `sweeps[${i}] has no id`);
    if (!(typeof s.everyMs === 'number' && Number.isFinite(s.everyMs) && s.everyMs > 0)) fail(ext, `sweep ${s.id} everyMs must be a positive finite number`);
    if (typeof s.run !== 'function') fail(ext, `sweep ${s.id} has no run function`);
  }
  // Runtimes: where an agent process runs (server/runtimes/index.js holds the
  // contract, the same one the built-ins follow). Shape only here — whether an
  // id is free is stageExtension's call, against the built-ins and every other
  // extension. `buildLaunch` replaces the agent's own command, and 1.19.0
  // defines it at dispatch only, so a runtime using it must say it can't be
  // resumed: one that claimed otherwise would hand resume a card with no
  // conversation behind it.
  if (ext.runtimes != null) {
    if (!Array.isArray(ext.runtimes)) fail(ext, 'runtimes must be an array of runtime definitions');
    const ids = new Set();
    for (const [i, rt] of ext.runtimes.entries()) {
      if (!rt || typeof rt !== 'object') fail(ext, `runtimes[${i}] is not an object`);
      if (typeof rt.id !== 'string' || !ID_RE.test(rt.id)) fail(ext, `runtimes[${i}].id must match ${ID_RE} (got ${JSON.stringify(rt.id)})`);
      if (ids.has(rt.id)) fail(ext, `duplicate runtime id "${rt.id}"`);
      ids.add(rt.id);
      if (typeof rt.label !== 'string' || !rt.label) fail(ext, `runtime ${rt.id} label must be a non-empty string`);
      const launchers = ['wrapLaunch', 'buildLaunch'].filter((k) => rt[k] != null);
      if (launchers.length !== 1) fail(ext, `runtime ${rt.id} must define exactly one of wrapLaunch or buildLaunch`);
      for (const k of ['wrapLaunch', 'buildLaunch', 'preflight', 'readLive', 'analyze', 'cost', 'deliver', 'launchStatus', 'validateModel']) {
        if (rt[k] != null && typeof rt[k] !== 'function') fail(ext, `runtime ${rt.id} ${k} must be a function`);
      }
      // `agents` (1.37.0): the agent ids it runs. Shape only — this leaf can't
      // import the adapters to check the ids — and absent means ['claude'].
      if (rt.agents != null) {
        if (!Array.isArray(rt.agents) || !rt.agents.length || !rt.agents.every((a) => typeof a === 'string' && a)) {
          fail(ext, `runtime ${rt.id} agents must be a non-empty array of agent ids`);
        }
        if (new Set(rt.agents).size !== rt.agents.length) fail(ext, `runtime ${rt.id} agents has a duplicate`);
      }
      for (const k of ['resumable', 'skipsHostResumeGuard', 'liveByTmux', 'statusEvents']) {
        if (rt[k] != null && typeof rt[k] !== 'boolean') fail(ext, `runtime ${rt.id} ${k} must be a boolean`);
      }
      if (rt.buildLaunch && rt.resumable !== false) fail(ext, `runtime ${rt.id} uses buildLaunch, so it must declare resumable: false`);
      if (rt.location != null) {
        if (typeof rt.location !== 'object' || Array.isArray(rt.location)) fail(ext, `runtime ${rt.id} location must be an object`);
        if (rt.buildLaunch) fail(ext, `runtime ${rt.id} location needs wrapLaunch, not buildLaunch`);
        if (typeof rt.location.provision !== 'function') fail(ext, `runtime ${rt.id} location.provision must be a function`);
        for (const k of LOCATION_HOOKS) {
          if (k !== 'provision' && rt.location[k] != null && typeof rt.location[k] !== 'function') fail(ext, `runtime ${rt.id} location.${k} must be a function`);
        }
        for (const k of Object.keys(rt.location)) {
          if (!LOCATION_HOOKS.includes(k) && k !== 'suspendIdleHours') fail(ext, `runtime ${rt.id} location.${k} is not a location hook`);
        }
        const idle = rt.location.suspendIdleHours;
        if (idle != null && typeof idle !== 'function' && !(typeof idle === 'number' && Number.isFinite(idle) && idle >= 0)) {
          fail(ext, `runtime ${rt.id} location.suspendIdleHours must be a non-negative number or a function`);
        }
      }
    }
  }
  // `client` and `styles` are the two asset paths, checked identically: both are
  // served by the /ext/<id>/ static route, so both must resolve under the
  // manifest's own public/ and nowhere else.
  for (const k of ['client', 'styles']) {
    if (board[k] == null) continue;
    const key = boardKey(k);
    if (typeof board[k] !== 'string' || !board[k]) fail(ext, `${key} must be a relative path string`);
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) fail(ext, `${key} requires the manifest to export its absolute \`dir\``);
    const base = path.resolve(dir);
    const pubDir = path.join(base, 'public');
    const resolved = path.resolve(base, board[k]);
    if (!resolved.startsWith(base + path.sep) || !resolved.startsWith(pubDir + path.sep)) {
      fail(ext, `${key} "${board[k]}" must resolve inside ${pubDir}`);
    }
  }
  // `themes` (1.43.0): a directory of `<id>/theme.json` + assets, read by
  // server/styles.js. Inside the manifest's own dir but not necessarily public/:
  // theme.json is compiled, never served, and only declared assets are.
  if (board.themes != null) {
    const key = boardKey('themes');
    if (typeof board.themes !== 'string' || !board.themes) fail(ext, `${key} must be a relative path string`);
    if (typeof dir !== 'string' || !path.isAbsolute(dir)) fail(ext, `${key} requires the manifest to export its absolute \`dir\``);
    const base = path.resolve(dir);
    if (!path.resolve(base, board.themes).startsWith(base + path.sep)) fail(ext, `${key} "${board.themes}" must resolve inside ${base}`);
  }
  return true;
}

// The loader's `themeDirs` as server/styles.js reads them: each with `off`, the
// theme ids whose `theme` toggle is set to false. Read at call time, so a toggle
// flip reaches /api/styles, the asset route and the next `styles` frame without
// re-staging; unset counts as on.
export function themeSources(themeDirs, valuesFor = extensionSettings) {
  return themeDirs.map(({ id, dir, toggles = {} }) => {
    const values = valuesFor(id);
    return { id, dir, off: Object.keys(toggles).filter((t) => values[toggles[t]] === false) };
  });
}

// What `graph.extensions` carries every rebuild. Identity/label/help/defaultEnabled
// come off the registered entry; `enabled` is re-read from config on EVERY call,
// so the settings toggle takes an extension's UI off the board on the next tick.
//
// `bootEnabled` keeps its name for the client's sake but now means "ACTIVE in
// this process right now" — its tools, handlers, stores and client asset are
// registered. `enabled` is the config value. The two differ only in the window
// between a toggle and its activation settling, and for a quarantined entry,
// which reports both false however loudly config says otherwise.
//
// `handlerTypes` is the one addition the client half needs rather than the
// human: the browser façade binds an extension's `send` to its OWN registered
// types (public/slots.js), so this array is what makes that possible. A handful
// of short strings per extension — nowhere near graph.history's
// problem — and deliberately off the per-card path.
// `quarantine` short-circuits `enabled` in BOTH directions: the config may well
// say this extension is on, but it is contributing nothing, so reporting it
// enabled would draw a live-looking toggle over a feature that is not there.
// The extra fields are the installed-extension row's own content (origin, SHA,
// author, description) and are third-party strings — the client renders every
// one of them through `textContent`.
export function extensionsForGraph(list, enabledFor = extensionEnabled, valuesFor = extensionSettings, installed = {}) {
  return list.map(({
    id, label, help, defaultEnabled, enabled: bootEnabled, handlerTypes, hideDispatchField, keybindings,
    quarantine, external, description, author, homepage, provenance, requires, settings, runtimes, earlyAdopterBranch, toolPolicy, headlessTools,
  }) => ({
    id, label, help, defaultEnabled, bootEnabled: Boolean(bootEnabled) && !quarantine,
    enabled: quarantine ? false : enabledFor(id, defaultEnabled),
    handlerTypes: [...(handlerTypes || [])],
    hideDispatchField: [...(hideDispatchField || [])],
    keybindings: (keybindings || []).map(({ combo, scope }) => ({ combo, scope })),
    quarantine: quarantine || null,
    external: Boolean(external),
    description: description || '',
    author: author || '',
    homepage: homepage || '',
    requires: [...(requires || [])],
    // Disclosure: it blocks tools for every agent, and the tools it may run alone.
    toolPolicy: Boolean(toolPolicy),
    headlessTools: (headlessTools || []).map((t) => ({ ...t })),
    // The runtimes it contributes, for the dispatch dialog's Runtime select.
    // Filled only while the extension is staged (empty for a disabled or
    // quarantined row, like `handlerTypes`), and the client ALSO filters to an
    // enabled, non-quarantined entry, so a toggle-off drops the option on the
    // next tick even before its unregister has settled.
    // `ownsModel` (1.33.0): the runtime defines `validateModel`, so a model
    // given with it to api.dispatch.submit rides `ext.<extId>.model`.
    // `agents` (1.37.0): the agent ids it takes, ['claude'] when the manifest
    // leaves it out; the dialog disables the option for any other agent.
    runtimes: (runtimes || []).map(({ id: rid, label: rlabel, ownsModel, ownLaunch, agents, location }) => ({ id: rid, label: rlabel, ownsModel: Boolean(ownsModel), ownLaunch: Boolean(ownLaunch), agents: [...(agents || ['claude'])], location: Boolean(location) })),
    // The setting DEFS (third-party prose, rendered via textContent) plus the
    // current VALUES, re-read from config on every rebuild for exactly the
    // reason `enabled` is: an edit in another tab, or by hand in config.json,
    // has to reach the panel. A quarantined row keeps its defs — the panel
    // draws them DISABLED, which says "this is what it would want" rather than
    // hiding the rows and making a broken extension look like one with nothing
    // to configure.
    //
    // A handful of short defs and values per extension, the same order of cost
    // as `requires` and `handlerTypes` above, and deliberately off the per-card
    // path for the same reason.
    settings: (settings || []).map((s) => ({ ...s })),
    settingValues: valuesFor(id),
    // Only the fields the pane shows, never the whole record: `requires` on
    // it is the CONSENTED set, which is an update-flow input and not something
    // the board needs on every tick.
    origin: provenance?.originUrl || '',
    sha: provenance?.sha || '',
    runningSha: provenance?.sha || '',
    // What is on disk NOW, from the live record, against `sha` above, which is
    // what this process loaded. They differ after an in-place update, whose code
    // only loads on a restart; `restartPending` is the board's persistent
    // "restart to load it" flag, surviving a reload that drops the install
    // reply's one-shot notice.
    installedSha: installed[id]?.sha || '',
    pinnedRef: installed[id]?.ref || null,
    autoUpdateBlocked: pinnedUpdateReason(installed[id]),
    restartPending: Boolean(external && provenance?.sha && installed[id]?.sha && installed[id].sha !== provenance.sha),
    // The auto-update opt-in, for the detail pane's switch. False for a
    // builtin or hand-placed entry, which has no record to carry it.
    autoUpdate: Boolean(provenance?.autoUpdate),
    // Backs the client `api.earlyAdopter`; null when the manifest declares no
    // branch. The host draws nothing for it.
    earlyAdopter: earlyAdopterFacts(earlyAdopterBranch, provenance),
  }));
}

function earlyAdopterFacts(branch, provenance) {
  return branch ? { branch, enabled: provenance?.earlyAdopter === true } : null;
}

// Boot-time check for a graph contributor's keys, run once against the real
// stores (index.js) rather than every tick — see RESERVED_GRAPH_KEYS.
export function assertGraphKeys(id, contribution) {
  if (!contribution || typeof contribution !== 'object') throw new Error(`Extension ${id}: graph contributor must return an object`);
  for (const k of Object.keys(contribution)) {
    if (RESERVED_GRAPH_KEYS.has(k)) throw new Error(`Extension ${id}: graph key "${k}" is reserved by the core graph`);
  }
}

// `coreToolNames`/`coreHandlerTypes` are the core registries' names, passed in by
// index.js (this leaf cannot import the registries — they pull in
// session-manager). An adapter's memoised call passes none, which is fine: the
// cross-registry check only has to run once, at boot, and index.js runs first.
//
// FAILURE POSTURE: a manifest the rest of the server would misread does NOT
// throw out of here — it QUARANTINES, landing in `out.list` as
// `{ enabled: false, quarantine: '<reason>' }` and contributing nothing (no
// tools, handlers, stores, graph keys, hooks, sweeps or client asset). This
// deliberately overrides the façade design's boot-fail tier: with third-party
// manifests in `builtin` (external.js appends them) one bad directory must not
// take the whole board down. It covers BUILTINS too — a repo bug that quietly
// vanished reads as a feature that was never there — so index.js logs every
// quarantine once at boot and the board raises a persistent banner for a
// quarantined builtin.
//
// Collision order is load-bearing: `builtin` comes first, externals are
// appended, and every name check is first-come — so a builtin wins every tie by
// construction and the EXTERNAL entry is the one quarantined.
//
// `coreRuntimeIds` is the same idea for runtimes (server/runtimes/index.js's
// BUILTIN_RUNTIME_IDS), passed in because importing the runtime registry from
// this leaf would close a cycle through runtimes/devcontainer → agents/claude.
export function loadExtensions({ cfg = readConfig(), builtin = BUILTIN, coreToolNames = [], coreHandlerTypes = [], coreRuntimeIds = [] } = {}) {
  const reg = {
    ids: new Set(),
    toolNames: new Set(coreToolNames),
    handlerTypes: new Set(coreHandlerTypes),
    runtimeIds: new Set(coreRuntimeIds),
    storeNames: new Set(),
    // SHIPPED skill names only. The in-repo ones are not in here and cannot be
    // claimed: several manifests gating `checklist` is ordinary, two
    // directories answering to one catalog name is not.
    skillNames: new Set(),
  };
  const out = {
    list: [],
    stores: {},
    handlers: [],
    tools: [],
    allowedToolNames: [],
    skillIds: [],
    disabledSkillIds: [],
    graphContributors: [],
    sessionHooks: Object.fromEntries(SESSION_HOOKS.map((k) => [k, []])),
    // name -> [{ extId, fn }] for the VALUE_HOOKS (core uses their return).
    hooks: Object.fromEntries(VALUE_HOOKS.map((k) => [k, []])),
    skillGates: [],
    taskDeleteHooks: [],
    codexPolicies: [],
    // `[{ id, fn }]` per enabled extension declaring `toolPolicy`.
    toolPolicies: [],
    toolFilters: [],
    // `[{ key, extId, id, label, description, tools, exclusive }]`, one per
    // scope an ENABLED manifest declares for outside MCP clients (`key` is
    // `<extId>:<id>`), in load order.
    clientScopes: [],
    sweeps: [],
    // The raw runtime definitions, tagged with their owner. server/index.js
    // binds each to its extension's façade and registers the bound copy with
    // the runtime registry on activate — this leaf only stages and names them.
    runtimes: [],
    clientManifest: [],
    dirs: {},
    // `[{ id, dir, toggles }]`, one per ENABLED extension with a `themes` dir,
    // in load order — server/styles.js merges these into the theme list
    // through themeSources below. `toggles` maps a theme id to the setting key
    // that switches it.
    themeDirs: [],
    // The name registry, carried ON the object rather than kept local to this
    // call: a later registerExtension has to claim names against the same sets,
    // and a later unregisterExtension has to release them, or a reinstall of the
    // same id (or a re-enable) collides with the copy it just removed.
    _reg: reg,
    // id -> the manifest object as it was passed in, for every non-quarantined
    // entry INCLUDING a disabled one. A boot-disabled extension staged nothing,
    // so this map is the only thing a later live ENABLE can re-stage from; a
    // quarantined entry has no manifest worth keeping.
    _manifests: new Map(),
  };
  for (const ext of builtin) {
    // Pre-quarantined by discovery — a directory that never yielded a usable
    // manifest (external.js). There is nothing to stage, only a row to show.
    if (ext?.quarantine) { out.list.push(quarantinedEntry(ext, ext.quarantine)); continue; }
    try {
      stageExtension(ext, { cfg, out, reg });
    } catch (err) {
      out.list.push(quarantinedEntry(ext, reasonOf(err, ext?.id)));
    }
  }
  return out;
}

// The `Extension <id>: ` prefix `fail()` adds is noise once the reason is shown
// on that extension's own settings row, so it comes straight back off here.
function reasonOf(err, id) {
  const msg = err?.message || String(err);
  const prefix = `Extension ${typeof id === 'string' && id ? id : '<no id>'}: `;
  return msg.startsWith(prefix) ? msg.slice(prefix.length) : msg;
}

// A row exists even for a manifest nothing could be read off, so the settings
// panel can name WHICH extension is broken and why — an absent row is exactly
// the "feature that quietly vanished" this posture must not produce. The id
// falls back to the directory-derived one external.js carries, then to a
// placeholder.
function quarantinedEntry(ext, quarantine) {
  const id = typeof ext?.id === 'string' && ext.id ? ext.id : '<no id>';
  return {
    id,
    label: typeof ext?.label === 'string' && ext.label ? ext.label : id,
    help: '',
    description: '',
    author: '',
    homepage: '',
    defaultEnabled: false,
    enabled: false,
    requires: [],
    range: null,
    storeNames: [],
    settings: [],
    skills: [],
    handlerTypes: [],
    hideDispatchField: [],
    keybindings: [],
    runtimes: [],
    external: Boolean(ext?.external),
    dir: typeof ext?.dir === 'string' ? ext.dir : null,
    provenance: ext?.provenance ?? null,
    earlyAdopterBranch: null,
    telemetry: { events: null },
    version: null,
    boardApi: null,
    // Kept for a manifest that failed validation, so its policy is still
    // required (tool-policy.js declaresToolPolicy) instead of failing open.
    toolPolicy: typeof ext?.toolPolicy === 'function',
    headlessTools: [],
    quarantine,
  };
}

// Everything a manifest contributes is computed into locals FIRST and written to
// `out`/`reg` only once the whole entry has validated. A manifest that collides
// half-way through (two tools, the second name taken) would otherwise leave its
// first tool registered under an extension that contributes nothing — the exact
// half-state the quarantine posture exists to avoid. That atomicity is also what
// lets registerExtension hand an install's collision straight back to the
// handler with nothing written.
//
// A row whose id `reg` no longer holds was RELEASED by unregisterExtension (a
// disable, or an uninstall-then-reinstall of the same id) and is replaced at its
// own index, so the settings tab's ordering does not jump under a re-enable. An
// id `reg` still holds is a genuine duplicate and fails.
function stageExtension(ext, { cfg, out, reg }) {
  validateManifest(ext);
  if (reg.ids.has(ext.id)) fail(ext, 'duplicate extension id');
  const { board, unsplitBoard } = manifestHalves(ext);
  const at = out.list.findIndex((e) => e.id === ext.id);
  const place = (entry) => { if (at >= 0) out.list[at] = entry; else out.list.push(entry); };
  const enabled = extensionEnabled(ext.id, ext.defaultEnabled, cfg);
  // `requires`/`range`/`storeNames` are the façade's build inputs, carried on
  // the list entry because index.js — not this leaf — is what can build one.
  // `handlerTypes` is filled below, as the handlers are collected: it is what
  // tells the BOARD which control types this extension owns, so the client
  // façade's `send` can refuse a frame aimed at anything else.
  //
  // `external`/`dir`/`provenance` are what let the settings row tell an
  // installed extension from a shipped one and offer Uninstall/Update for it.
  const listEntry = {
    id: ext.id,
    label: ext.label,
    help: ext.help || '',
    description: typeof ext.description === 'string' ? ext.description : '',
    author: typeof ext.author === 'string' ? ext.author : '',
    homepage: typeof ext.homepage === 'string' ? ext.homepage : '',
    defaultEnabled: Boolean(ext.defaultEnabled),
    enabled,
    requires: [...(ext.requires || [])],
    range: ext.engines?.wranglerApi ?? null,
    storeNames: Object.keys(ext.stores || {}),
    // Copied, not referenced: the entry is what extensionsForGraph reads every
    // tick and what ext-setting-set validates against, and a manifest that
    // mutated its own defs array afterwards must not be able to move either.
    //
    // Unlike every other contribution on this entry, settings claim NOTHING and
    // release nothing: no tool, handler, store, hook, sweep or asset, and no
    // name in `reg` (keys are namespaced by extension id in config.json). So
    // there is nothing to stage atomically beyond the entry itself and nothing
    // for unregisterExtension to take back.
    settings: (ext.settings || []).map((s) => ({ ...s })),
    // Kept on the entry purely so a late quarantine (below) can move this
    // manifest's skills from the enabled list to the disabled one by id.
    skills: [...(ext.skills || [])],
    handlerTypes: [],
    // Copied, not referenced, like `requires`/`settings`: this is what the
    // board's veto is checked against and a manifest must not be able to widen
    // it after the fact. Claims no name in `reg` and stages nothing, so
    // unregisterExtension has nothing to take back.
    hideDispatchField: [...(ext.hideDispatchField || [])],
    // Same: copied so the declared keys can't widen after validation.
    keybindings: (ext.keybindings || []).map(({ combo, scope }) => ({ combo, scope })),
    // `{ id, label }` per contributed runtime, filled below once they have all
    // claimed their ids — so a disabled row carries none, and unregister
    // empties it again.
    runtimes: [],
    external: Boolean(ext.external),
    dir: typeof ext.dir === 'string' ? ext.dir : null,
    provenance: ext.provenance ?? null,
    earlyAdopterBranch: ext.earlyAdopter?.branch ?? null,
    // The normalised `telemetry` declaration (its events, null when absent)
    // and the version stamped on them. Registered with core
    // telemetry by index.js on activate, taken back on deactivate.
    telemetry: normaliseTelemetryDecl(ext.telemetry, ext.requires || []),
    version: typeof ext.version === 'string' ? ext.version : null,
    boardApi: board.boardApi,
    toolPolicy: typeof ext.toolPolicy === 'function',
    headlessTools: (ext.headlessTools || []).map(({ tool, source }) => ({ tool, ...(source === undefined ? {} : { source }) })),
    quarantine: null,
  };
  if (!enabled) {
    reg.ids.add(ext.id);
    place(listEntry);
    out._manifests?.set(ext.id, ext);
    out.disabledSkillIds.push(...(ext.skills || []));
    return;
  }
  const tools = [];
  const handlers = [];
  const stores = [];
  // What this manifest SHIPS, as opposed to the in-repo skills it merely gates
  // — validateManifest has already resolved every declared name, so anything
  // not in-repo is one of its own. Claimed globally exactly as a tool name is:
  // the catalog is one flat namespace keyed by the frontmatter `name`, so two
  // extensions shipping one name would otherwise resolve by load order.
  const shipped = (ext.skills || []).filter((s) => !inRepoSkillNames().has(s));
  for (const s of shipped) if (reg.skillNames.has(s)) fail(ext, `skill name "${s}" is already registered`);
  for (const t of ext.tools || []) {
    if (reg.toolNames.has(t.name) || tools.some((s) => s.name === t.name)) fail(ext, `tool name "${t.name}" is already registered`);
    // Tagged with its owner as it is collected: each frame is invoked with
    // THAT extension's façade, so the tag is how mcp/server.js and
    // control/router.js tell an extension's tool/handler from a core one (an
    // untagged one is core and still gets deps/ctx). Same for handlers and
    // session hooks below — sweeps were already tagged.
    tools.push({ ...t, extId: ext.id });
  }
  for (const h of ext.handlers || []) {
    if (reg.handlerTypes.has(h.type) || handlers.some((s) => s.type === h.type)) fail(ext, `handler type "${h.type}" is already registered`);
    handlers.push({ ...h, extId: ext.id });
  }
  for (const [name, factory] of Object.entries(ext.stores || {})) {
    if (reg.storeNames.has(name)) fail(ext, `store name "${name}" is already registered`);
    stores.push([name, factory]);
  }
  // One namespace with the built-ins (seeded from coreRuntimeIds) and every
  // other extension, first-come like a tool name — so `local` is never
  // claimable, and of two externals naming one runtime the later is the one
  // quarantined. validateManifest has already refused a within-manifest dupe.
  const runtimes = [];
  for (const rt of ext.runtimes || []) {
    if (reg.runtimeIds.has(rt.id)) fail(ext, `runtime id "${rt.id}" is already registered`);
    runtimes.push({ ...rt, extId: ext.id });
  }

  reg.ids.add(ext.id);
  place(listEntry);
  out._manifests?.set(ext.id, ext);
  for (const t of tools) { reg.toolNames.add(t.name); out.tools.push(t); out.allowedToolNames.push(t.name); }
  for (const h of handlers) { reg.handlerTypes.add(h.type); out.handlers.push(h); listEntry.handlerTypes.push(h.type); }
  for (const [name, factory] of stores) { reg.storeNames.add(name); out.stores[name] = factory; }
  for (const rt of runtimes) {
    reg.runtimeIds.add(rt.id);
    out.runtimes.push(rt);
    listEntry.runtimes.push({ id: rt.id, label: rt.label, ownsModel: typeof rt.validateModel === 'function', ownLaunch: Boolean(rt.buildLaunch), agents: [...(rt.agents || ['claude'])], location: Boolean(rt.location) });
  }
  for (const s of shipped) reg.skillNames.add(s);
  out.skillIds.push(...(ext.skills || []));
  // A RE-registration has to undo the suppression its own unregister added, or
  // the same skill is nudged and actively suppressed at once. Inert at boot,
  // where nothing has been disabled yet.
  if (ext.skills?.length) {
    const back = new Set(ext.skills);
    out.disabledSkillIds = out.disabledSkillIds.filter((s) => !back.has(s));
  }
  // A gate can only ever narrow THIS manifest's own declared skills (its
  // `skills` list is passed back to it and its answer is intersected below),
  // so one extension can never silently suppress another's.
  if (ext.skillsFor) out.skillGates.push({ id: ext.id, skills: [...(ext.skills || [])], gate: ext.skillsFor });
  if (ext.codexPolicy) out.codexPolicies.push({ id: ext.id, fn: ext.codexPolicy });
  if (ext.toolPolicy) out.toolPolicies.push({ id: ext.id, fn: ext.toolPolicy });
  if (ext.hideTool) out.toolFilters.push({ id: ext.id, hide: ext.hideTool });
  for (const sc of ext.clientScopes || []) out.clientScopes.push(clientScopeEntry(ext, sc));
  if (ext.graph) out.graphContributors.push({ id: ext.id, contribute: ext.graph });
  if (ext.onTaskDelete) out.taskDeleteHooks.push({ id: ext.id, fn: ext.onTaskDelete });
  for (const [k, fn] of Object.entries(ext.session || {})) out.sessionHooks[k].push({ extId: ext.id, fn });
  for (const [k, fn] of Object.entries(ext.hooks || {})) out.hooks[k].push({ extId: ext.id, fn });
  for (const s of ext.sweeps || []) out.sweeps.push({ extId: ext.id, ...s });
  if (ext.dir) out.dirs[ext.id] = ext.dir;
  // Kept in list order, not push order: a re-enable re-stages at the row's own
  // index, and must not move its themes behind another extension's on an id tie.
  if (unsplitBoard) warnLegacy(`An unsplit manifest (${ext.id}: top-level client, styles or themes)`, 'a board: { client, styles, themes } half beside boardApi', { use: 'manifest.unsplit', ext: ext.id });
  if (board.themes) {
    const order = (id) => out.list.findIndex((e) => e.id === id);
    const toggles = Object.fromEntries((ext.settings || []).filter((d) => d.theme).map((d) => [d.theme, d.key]));
    out.themeDirs.push({ id: ext.id, dir: path.resolve(ext.dir, board.themes), toggles });
    out.themeDirs.sort((a, b) => order(a.id) - order(b.id));
  }
  // Omitted rather than nulled when absent, so the announcement a stock
  // install sends is byte-identical to the pre-styles one.
  //
  // An INSTALLED extension's asset URLs carry its pinned commit as `?v=`, which
  // a builtin (no provenance) has nothing to add and so keeps the bare path.
  // The browser caches an ES module per URL for the life of the page, so a
  // reinstall or an update of the same id would otherwise re-announce a URL the
  // tab has already resolved and silently re-register the OLD client half —
  // the mirror of the `?t=` the server's own import is cache-busted with. The
  // static route splits the query off before resolving, so it costs nothing.
  const assetVersion = ext.provenance?.sha ? `?v=${ext.provenance.sha.slice(0, 12)}` : '';
  if (board.client || board.styles) {
    out.clientManifest.push({
      id: ext.id,
      ...(board.client ? { client: extAssetUrl(ext.id, board.client) + assetVersion } : {}),
      ...(board.styles ? { styles: extAssetUrl(ext.id, board.styles) + assetVersion } : {}),
      // Paired with the deck's GET /deck entry for this id: the board mounts
      // the half only when the two name the same boardApi. Omitted when the
      // manifest declares none, and the deck then lists the API it serves.
      ...(board.boardApi ? { boardApi: board.boardApi } : {}),
      // The control types this extension's BROWSER half may send, carried on
      // the connect announcement as well as on graph.extensions because the
      // announcement lands before the first graph — and slots.js fails closed
      // until it has heard one of the two. Omitted when it has none, keeping a
      // handler-less extension's entry byte-identical to the pre-façade one.
      ...(listEntry.handlerTypes.length ? { handlerTypes: [...listEntry.handlerTypes] } : {}),
      // The core dispatch rows this extension's `dispatch.field` contributions
      // may veto — same two inputs, same reason, and omitted when empty so an
      // extension that hides nothing keeps a byte-identical entry.
      ...(listEntry.hideDispatchField.length ? { hideDispatchField: [...listEntry.hideDispatchField] } : {}),
      // The declared keybindings, for api.keys.bind — same reason, omitted when empty.
      ...(listEntry.keybindings.length ? { keybindings: listEntry.keybindings.map((k) => ({ ...k })) } : {}),
      // The capability grant, for the same fail-closed reason as handlerTypes:
      // a client-only capability (cards:hideChips) is checked by slots.js, which
      // must know the grant before the first graph. Omitted when empty.
      ...(listEntry.requires.length ? { requires: [...listEntry.requires] } : {}),
      // api.earlyAdopter, for the same before-the-first-graph reason. Omitted
      // when the manifest declares no branch.
      ...(listEntry.earlyAdopterBranch ? { earlyAdopter: earlyAdopterFacts(listEntry.earlyAdopterBranch, ext.provenance) } : {}),
    });
  }
}

// Stage a manifest into an ALREADY-LOADED registry: the install handler's last
// step, and the enable handler's first. Everything a live change needs beyond
// this is index.js's side (stores, façade, hooks, sweeps) — see
// activateExtension there; this is purely the leaf's half.
//
// Throws on a validation failure or a name collision with NOTHING written, since
// staging commits only at the end — so an install that cannot be registered
// leaves no half-extension behind and the caller only has to undo the disk half.
// It never pushes a quarantined row: an install must fail outright rather than
// land a broken row, while boot and the enable path quarantine deliberately.
export function registerExtension(loaded, manifest, { cfg = readConfig() } = {}) {
  stageExtension(manifest, { cfg, out: loaded, reg: loaded._reg });
  return loaded.list.find((e) => e.id === manifest.id);
}

// The inverse: take every contribution of `id` back out of the registry and
// release its names, so the same id can be staged again (a re-enable, or a
// reinstall after an uninstall). `remove: false` keeps the ROW — a disabled or
// quarantined extension still has to appear in the settings list saying why —
// while `remove: true` is uninstall, where the extension is gone entirely.
//
// Releasing the names in `_reg` is the part with no boot-time equivalent: before
// this the registry only ever grew, so a second staging of the same id (or of a
// tool name the row still held) would have failed as a duplicate.
export function unregisterExtension(loaded, id, { remove = false } = {}) {
  const entry = loaded.list.find((e) => e.id === id);
  const reg = loaded._reg;
  if (reg) {
    reg.ids.delete(id);
    // Read off the live lists BEFORE they are filtered — the row itself carries
    // its handler types and store names, but never its tool names.
    for (const t of loaded.tools) if (t.extId === id) reg.toolNames.delete(t.name);
    for (const h of loaded.handlers) if (h.extId === id) reg.handlerTypes.delete(h.type);
    for (const rt of loaded.runtimes || []) if (rt.extId === id) reg.runtimeIds?.delete(rt.id);
    for (const name of entry?.storeNames || []) reg.storeNames.delete(name);
    // In-repo names were never claimed, so dropping them here is a no-op — the
    // row carries both kinds and telling them apart again would only be a
    // second place the rule lives.
    for (const s of entry?.skills || []) reg.skillNames.delete(s);
  }
  if (entry) {
    entry.enabled = false;
    entry.runtimes = [];
  }
  loaded.runtimes = (loaded.runtimes || []).filter((rt) => rt.extId !== id);
  loaded.tools = loaded.tools.filter((t) => t.extId !== id);
  loaded.allowedToolNames = loaded.tools.map((t) => t.name);
  loaded.handlers = loaded.handlers.filter((h) => h.extId !== id);
  loaded.sweeps = loaded.sweeps.filter((s) => s.extId !== id);
  loaded.graphContributors = loaded.graphContributors.filter((g) => g.id !== id);
  loaded.skillGates = loaded.skillGates.filter((g) => g.id !== id);
  loaded.taskDeleteHooks = loaded.taskDeleteHooks.filter((h) => h.id !== id);
  loaded.codexPolicies = loaded.codexPolicies.filter((p) => p.id !== id);
  loaded.toolPolicies = (loaded.toolPolicies || []).filter((p) => p.id !== id);
  loaded.toolFilters = loaded.toolFilters.filter((f) => f.id !== id);
  loaded.clientScopes = (loaded.clientScopes || []).filter((sc) => sc.extId !== id);
  loaded.clientManifest = loaded.clientManifest.filter((c) => c.id !== id);
  for (const name of entry?.storeNames || []) delete loaded.stores[name];
  for (const k of SESSION_HOOKS) loaded.sessionHooks[k] = loaded.sessionHooks[k].filter((h) => h.extId !== id);
  for (const k of VALUE_HOOKS) loaded.hooks[k] = loaded.hooks[k].filter((h) => h.extId !== id);
  delete loaded.dirs[id];
  loaded.themeDirs = (loaded.themeDirs || []).filter((t) => t.id !== id);
  const skills = new Set(entry?.skills || []);
  loaded.skillIds = loaded.skillIds.filter((s) => !skills.has(s));
  if (remove) {
    // SPLICED, never reassigned: index.js's extBag and every ctx.ext hold this
    // array by reference, so a fresh array would leave them reading the old one.
    const at = loaded.list.findIndex((e) => e.id === id);
    if (at >= 0) loaded.list.splice(at, 1);
    loaded._manifests?.delete(id);
    // An extension that is GONE should neither be nudged nor actively
    // suppressed — there is no longer a feature for the suppression to describe.
    loaded.disabledSkillIds = loaded.disabledSkillIds.filter((s) => !skills.has(s));
  } else {
    // Its skills leave the nudge and the Codex catalog with it, and join the
    // DISABLED list — an unregistered extension's skill must be actively
    // suppressed rather than merely unmentioned, exactly as a toggled-off one's is.
    for (const s of skills) if (!loaded.disabledSkillIds.includes(s)) loaded.disabledSkillIds.push(s);
  }
  return entry || null;
}

// Quarantine an extension that only failed once the NON-leaf half reached it —
// a store factory that threw, an unsatisfiable `engines.wranglerApi` caught by
// buildHostApi, a graph contributor claiming a reserved key. All of those happen
// in index.js, AFTER the manifest's contributions are registered, so this has to
// unregister them by id rather than simply decline to add them. Boot is no
// longer the only moment it can happen: a live ENABLE runs the same activation.
export function quarantineExtension(loaded, id, reason) {
  unregisterExtension(loaded, id);
  const entry = loaded.list.find((e) => e.id === id);
  if (entry) entry.quarantine = reason;
  return reason;
}

function extAssetUrl(id, rel) {
  return `/ext/${id}/${path.posix.relative('public', rel.split(path.sep).join('/'))}`;
}

// Per-launch skill gating. The manifest-level `skills` list is all-or-nothing
// (a disabled extension's skills drop out of the nudge and the Codex catalog for
// every session); a `skillsFor` gate is what makes the same call PER SESSION,
// which is what a feature whose launches are of two kinds — an automation run
// versus an ordinary one — needs.
//
// Returns the skill names to suppress for THIS launch, which is the direction
// that composes: `agent-skills.js` already filters a global disabled list, and a
// per-launch value threaded down as `disabledSkills` adds nothing new to the
// adapters beyond one more array. A gate that throws suppresses nothing for its
// own extension and never touches another's — a broken gate must not silently
// strip an unrelated feature's skill out of a real launch.
// `hostApiFor(extId)` rather than one shared bag: each gate is called with its
// OWN extension's façade, so a gate reads only what its manifest declared.
export function createSkillGate(ext, hostApiFor = () => undefined, onError = () => {}) {
  return function disabledSkillsFor(context = {}) {
    const out = [];
    for (const { id, skills, gate } of ext.skillGates) {
      let keep;
      try {
        keep = gate({ ...context, host: hostApiFor(id), skills: [...skills] });
      } catch (err) {
        onError(`[ext:${id}] skillsFor failed`, err);
        continue;
      }
      const kept = new Set(Array.isArray(keep) ? keep : skills);
      for (const name of skills) if (!kept.has(name)) out.push(name);
    }
    return out;
  };
}

// The `onTaskDelete` fan-out: called by the task delete handler AFTER core has
// removed the task, with `{ taskId, host }` where `host` is that extension's OWN
// façade. It exists so an extension keyed by task id (todos, task memory) can
// drop what it holds for a task that is gone, instead of discovering the orphan
// on its next read. Hooks are read off the live registry on every call, so a
// disabled, uninstalled or quarantined extension (unregisterExtension removes its
// hook) is simply never asked; `hostApiFor(id)` returning nothing skips a hook
// whose façade has gone in the same window. Sequential and awaited, and ERRORS
// ARE ISOLATED PER EXTENSION: a throw is logged and the next extension is still
// told, because a task is already deleted by the time this runs and there is
// nothing left to abort.
export function createTaskDeleteNotifier(ext, hostApiFor = () => undefined, onError = () => {}) {
  return async function fireTaskDelete(taskId) {
    for (const { id, fn } of [...ext.taskDeleteHooks]) {
      const host = hostApiFor(id);
      if (!host) continue;
      try {
        await fn({ taskId, host });
      } catch (err) {
        onError(`[ext:${id}] onTaskDelete failed`, err);
      }
    }
  };
}

// Per-launch Codex autonomy (sandbox, approval, --approve-for-me, bypass). A
// `codexPolicy` hook is asked at the same three points as a skill gate, and only
// for a Codex launch, with `{ phase, sessionId, entry, ext }` (plus `parentId`
// at fork, since the fork has no entry of its own yet). `ext` is the answering
// extension's OWN façade. The answer goes through normalizeCodexPolicy, so a bad
// field is dropped and the rest applies. The first usable answer wins; a later
// one is logged as a collision and discarded. A throw fails open for that
// extension only, and the next is still asked. Synchronous, like `skillsFor`: a
// returned Promise is an invalid answer, logged and dropped. `undefined` means
// the core defaults (codexPolicyArgs).
export function createCodexPolicyResolver(ext, hostApiFor = () => undefined, onError = () => {}) {
  return function codexPolicyFor(context = {}) {
    let winner;
    let winnerId;
    for (const { id, fn } of ext.codexPolicies) {
      let raw;
      try {
        raw = fn({ ...context, ext: hostApiFor(id) });
      } catch (err) {
        onError(`[ext:${id}] codexPolicy failed`, err);
        continue;
      }
      const policy = normalizeCodexPolicy(raw, { extId: id, onError });
      if (policy === undefined) continue;
      if (winner !== undefined) {
        onError(`[ext:${id}] codexPolicy ignored; ${winnerId} already answered`);
        continue;
      }
      winner = policy;
      winnerId = id;
    }
    return winner;
  };
}

// `clientScopes`: what an outside MCP client (docs/session-api.md, Outside
// clients) may be given. Each scope names only tools THIS manifest declares, so
// no grant can ever reach a core tool or another extension's: that is what
// keeps session tools, mail and messages out of a client's reach. `exclusive`
// means at most one live client may hold the scope.
const SCOPE_ID_RE = /^[a-z][a-z0-9-]{0,31}$/;
function validateClientScopes(ext) {
  if (ext.clientScopes == null) return;
  if (!Array.isArray(ext.clientScopes)) fail(ext, 'clientScopes must be an array');
  const own = new Set((ext.tools || []).map((t) => t?.name));
  const ids = new Set();
  for (const [i, sc] of ext.clientScopes.entries()) {
    if (!sc || typeof sc !== 'object') fail(ext, `clientScopes[${i}] must be an object`);
    if (typeof sc.id !== 'string' || !SCOPE_ID_RE.test(sc.id)) fail(ext, `clientScopes[${i}].id must match ${SCOPE_ID_RE}`);
    if (ids.has(sc.id)) fail(ext, `clientScopes has two scopes with id "${sc.id}"`);
    ids.add(sc.id);
    if (typeof sc.label !== 'string' || !sc.label.trim()) fail(ext, `clientScopes.${sc.id}.label must be a non-empty string`);
    if (sc.description != null && typeof sc.description !== 'string') fail(ext, `clientScopes.${sc.id}.description must be a string`);
    if (sc.exclusive != null && typeof sc.exclusive !== 'boolean') fail(ext, `clientScopes.${sc.id}.exclusive must be a boolean`);
    if (!Array.isArray(sc.tools) || !sc.tools.length) fail(ext, `clientScopes.${sc.id}.tools must name at least one tool`);
    for (const name of sc.tools) {
      if (!own.has(name)) fail(ext, `clientScopes.${sc.id}.tools names "${String(name)}", which is not one of this extension's tools`);
    }
  }
}

const clientScopeEntry = (ext, sc) => ({
  key: `${ext.id}:${sc.id}`,
  extId: ext.id,
  id: sc.id,
  label: sc.label,
  description: sc.description || '',
  tools: [...new Set(sc.tools)],
  exclusive: sc.exclusive === true,
});

// Per-caller MCP tool visibility. Unlike every other extension surface this one
// shapes tools an extension does NOT own — the point is a session KIND (a job
// run, say) that must not see `spawn_session` — so it is a veto, not a rewrite:
// a filter answers true to hide one named tool from one caller, and the tool
// stays listed unless some filter says otherwise.
//
// Fails OPEN by design. A throwing filter hides nothing and is logged: this is a
// UX narrowing, not authorization (the session API's caller check is — see
// server/session-api/check.js), so a bug here must degrade to the full tool list
// rather than silently leaving every session unable to do anything.
//
// `client` is an outside MCP client (session-api/clients.js), for which `caller`
// is null; each filter sees it as its own extension's view of it (its id, name
// and that extension's scopes), and null for a session.
export function createToolFilter(ext, hostApiFor = () => undefined, onError = () => {}) {
  if (!ext.toolFilters.length) return null;
  return function hideTool(caller, toolName, client = null) {
    for (const { id, hide } of ext.toolFilters) {
      try {
        if (hide({ host: hostApiFor(id), caller, tool: toolName, client: clientViewFor(client, id) })) return true;
      } catch (err) {
        onError(`[ext:${id}] hideTool failed`, err);
      }
    }
    return false;
  };
}

// Memoised so the leaf consumers (client-config.js, agent-skills.js,
// tools/index.js, control/router.js) can derive their lists with no threading
// through index.js — which calls this FIRST at boot, with the core registry
// names, so the server and the adapters read one and the same object. Every
// consumer keeps an injectable `{ ext }` so tests never touch this memo.
let memo = null;
let primed = false;
export function getExtensions(opts) {
  if (!memo) memo = loadExtensions(opts);
  return memo;
}

// The one ASYNC door into the memo, and the only one that includes INSTALLED
// extensions: discovery has to `await import()` each one, and `getExtensions()`
// must stay synchronous or every leaf consumer (client-config.js,
// agent-skills.js, tools/index.js, control/router.js — and through them the
// agent adapters) would have to become async for it. Keeping the async work in
// a separate function is the whole reason there is no ripple.
//
// THROWS IF THE MEMO IS ALREADY SET, which is the ordering guard: anything that
// reached `getExtensions()` before this ran silently memoised a BUILTIN-ONLY
// board — installed extensions simply absent, no error anywhere, for the life of
// the process. server/index.js awaits this before the MCP registry, the control
// router's lazy map and any adapter import.
//
// `getExtensions()` deliberately does NOT also throw when called before priming.
// It cannot: the adapters and the whole test suite legitimately call it with an
// injected `{ builtin }`/`{ cfg }` and no priming at all, and there is no way
// from this leaf to tell "the server booted in the wrong order" from either. The
// throw here already fires on exactly the bad case — something got in first —
// so a second guard would add a false-positive surface and no coverage.
export async function primeExtensions({ discover, ...opts } = {}) {
  if (memo) throw new Error('primeExtensions: extensions were already loaded — something read getExtensions() before priming, so installed extensions would be silently missing');
  // Imported dynamically so the SYNCHRONOUS consumers above — which are what
  // the agent adapters pull in — never load discovery (and through it
  // atomic-json and the filesystem walk) just to read a memo that is already
  // filled. It is also why the leaf-import scanner's `^\s*import` anchor does
  // not need to think about this line.
  const { discoverExternal } = await import('./external.js');
  const external = await (discover || discoverExternal)();
  // An installed copy of a builtin's id gets no row: the settings panel keys
  // every row by id, so a second one could be neither selected nor uninstalled.
  // server/index.js logs it instead.
  const builtin = opts.builtin || BUILTIN;
  const builtinIds = new Set(builtin.map((e) => e?.id));
  // Builtins FIRST so every first-come name check resolves a tie in their
  // favour and the EXTERNAL entry is the one quarantined.
  memo = loadExtensions({ ...opts, builtin: [...builtin, ...external.filter((e) => !builtinIds.has(e.id))] });
  memo.shadowed = external.filter((e) => builtinIds.has(e.id))
    .map((e) => ({ id: e.id, dir: e.dir ?? null, reason: e.quarantine || 'an extension with this id is built in, so this installed copy is not loaded' }));
  primed = true;
  return memo;
}

export function extensionsPrimed() {
  return primed;
}

export function _resetExtensionsForTests() {
  memo = null;
  primed = false;
}
