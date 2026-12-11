import { z } from 'zod';
import { agentError } from '../agents/index.js';
import path from 'node:path';
import { deepFreeze, projectSession, projectTask, worktreeSummary } from './project.js';
import { cachedScan } from '../usage-scan-memo.js';
import { ADHOC } from '../task-store.js';
import { linkMatches } from '../mcp/links.js';
import { MAX_ATTACHMENTS_PER_MESSAGE, isPasteFileName } from '../paste-image.js';
import { imageAvailable, claimExtImages, keepStagedPaste, readKeptPaste, removeKeptPaste } from '../paste-store.js';
import { collectLaunchContext, launchProcessEnv } from '../launch-context.js';
import { deliverFirstPrompt } from '../dispatch-runner.js';
import { requestOrigin } from '../request-origin.js';
import { supportsRemoteControl, supportsDisallowedTools } from '../agents/index.js';
import { agentList } from '../agents/listing.js';
import { modelFront } from '../agents/model-front.js';
import { runHeadless } from '../headless.js';
import { codexApprovalPolicyError } from '../extensions/codex-policy.js';
import { findRuntime } from '../runtimes/index.js';
import { checkLocationBranch } from '../locations/repos.js';

// One builder per v1 capability. A builder receives the wiring bag index.js
// composed (the core singletons plus the board primitives) and returns the
// sub-object to merge onto the façade — so these functions are the ONLY place a
// singleton is touched on an extension's behalf, and a capability an extension
// did not declare has no builder run for it and therefore no key at all.
//
// Every builder is a THIN bind over a primitive the core already owns. That is
// the point: the vocabulary is closed and declared, not a second implementation
// of session lifecycle that can drift from the board's.
//
// FOUR FORCED VALUES live here — `broadcast`'s `type`, `mail.send`'s `from`,
// `wake`/`kill`'s `reason` and `terminals.create`'s `key` namespace. All four are
// closed over from the extension's own id and are not caller-passable:
// narrowness of signature IS the access control (the same reasoning as
// createExtDeliver's two arguments and the
// checklist tools' missing `session` parameter), because a runtime check the
// caller can pass a value through is not a control at all. An extension can
// never impersonate the core, or another extension, on any of the four.

const sessionsRead = ({ core }) => ({
  sessions: {
    list: () => {
      const nodes = new Map((core.graph?.()?.sessions ?? []).map((s) => [s.sessionId, s]));
      return core.sessionManager.activeEntries()
        .map((e) => projectSession(e, e.sessionId, { taskId: core.taskStore.taskFor(e.sessionId)?.id ?? null, node: nodes.get(e.sessionId) }));
    },
    get: (id) => {
      const e = core.sessionManager.entryFor(id);
      const node = core.graph?.()?.sessions?.find((s) => s.sessionId === id) ?? null;
      return e ? projectSession(e, id, { taskId: core.taskStore.taskFor(id)?.id ?? null, node }) : null;
    },
    forTask: (taskId) => {
      const nodes = new Map((core.graph?.()?.sessions ?? []).map((s) => [s.sessionId, s]));
      return core.sessionManager.activeEntries()
        .filter((e) => core.taskStore.taskFor(e.sessionId)?.id === taskId)
        .map((e) => projectSession(e, e.sessionId, { taskId, node: nodes.get(e.sessionId) }));
    },
  },
});

const sessionsWake = ({ id, core }) => ({
  sessions: {
    // reason FORCED: the resume log line exists to name WHAT woke a card, so
    // `ext:checklist` is the whole value of the line — a shared 'extension'
    // (what the pre-façade bag passed) names nothing, and a caller-supplied one
    // could claim 'message' and read as a human pressing send.
    wake: (sid, { cwd } = {}) => core.sessionManager.resume(sid, cwd, { reason: `ext:${id}` }),
  },
});

const sessionsArchive = ({ archiveSession }) => ({
  sessions: {
    archive: (sid, { cascade = true, allowUnpushed = false } = {}) => archiveSession(sid, { cascade, allowUnpushed: allowUnpushed === true }),
  },
});

// Every spawn option is type-checked HERE and refused BY NAME. This is the one
// façade method that starts a process, and dispatch is forgiving by design: a
// mistyped `addDirs` launches with no grants, a `worktree` that is not an object
// launches in the plain cwd, and either reads to the extension author as "the
// option did nothing" with no stack into core to read it from. A refusal is the
// only failure an extension can act on.
const spawnError = (msg) => { throw new TypeError(`sessions.spawn: ${msg}`); };

const WORKTREE_OPTS = ['branch', 'base', 'auto', 'folderName'];

// `{ branch?, base?, auto?, folderName? }` -> dispatch's four flat worktree
// arguments. An UNKNOWN key is refused rather than ignored: `baseRef` for
// `base` ignored is a branch cut from the wrong commit, and nothing downstream
// can tell that from a branch cut from the right one.
function spawnWorktree(worktree) {
  if (worktree === undefined || worktree === null) return {};
  if (typeof worktree !== 'object' || Array.isArray(worktree)) spawnError('worktree must be an object like { branch, base, auto, folderName }');
  const stray = Object.keys(worktree).filter((k) => !WORKTREE_OPTS.includes(k));
  if (stray.length) spawnError(`worktree has unknown option(s) ${stray.join(', ')} (known: ${WORKTREE_OPTS.join(', ')})`);
  for (const k of ['branch', 'base', 'folderName']) {
    if (worktree[k] !== undefined && typeof worktree[k] !== 'string') spawnError(`worktree.${k} must be a string`);
  }
  if (worktree.auto !== undefined && typeof worktree.auto !== 'boolean') spawnError('worktree.auto must be a boolean');
  return {
    worktree: true,
    worktreeBranch: worktree.branch ?? '',
    worktreeBase: worktree.base ?? '',
    worktreeAuto: worktree.auto ?? false,
    worktreeFolderName: worktree.folderName ?? '',
  };
}

// Absolute only, because that is all `--add-dir` means: a relative grant would
// resolve against Agent Wrangler's cwd, never the session's, so it would grant
// something nobody asked for. Existence is dispatch's business (and the
// adapter's), not the façade's.
// A runtime id, checked for existence here so a typo is refused by name;
// whether it takes the agent is dispatch's check, as for the board.
function checkRuntime(runtime) {
  if (runtime === undefined || runtime === null) return {};
  if (typeof runtime !== 'string' || !runtime) spawnError('runtime must be a runtime id string');
  if (!findRuntime(runtime)) spawnError(`unknown runtime "${runtime}"`);
  return { runtime };
}

function checkBranch(branch, base) {
  if (branch === undefined && base === undefined) return {};
  try {
    checkLocationBranch({ branch, base });
  } catch (err) {
    return spawnError(err.message);
  }
  return { ...(branch ? { branch } : {}), ...(base ? { base } : {}) };
}

function checkAddDirs(addDirs) {
  if (addDirs === undefined) return {};
  if (!Array.isArray(addDirs)) spawnError('addDirs must be an array of absolute path strings');
  for (const d of addDirs) {
    if (typeof d !== 'string' || !d || !path.isAbsolute(d)) spawnError(`addDirs entries must be absolute path strings (got ${JSON.stringify(d)})`);
  }
  return { addDirs };
}

// `{ name }` -> the session's Remote Control name, so its launch and every
// resume pass `--remote-control <name>`. Claude only: Codex has no Remote
// Control, and an option it would silently drop reads as phone control that is
// on when it is not. An unknown key is refused like `worktree`'s.
function checkRemoteControl(remoteControl, agent = 'claude') {
  if (remoteControl === undefined || remoteControl === null) return {};
  if (!isPlainObject(remoteControl)) spawnError('remoteControl must be an object like { name }');
  const stray = Object.keys(remoteControl).filter((k) => k !== 'name');
  if (stray.length) spawnError(`remoteControl has unknown option(s) ${stray.join(', ')} (known: name)`);
  const { name } = remoteControl;
  // eslint-disable-next-line no-control-regex
  if (typeof name !== 'string' || !name.trim() || /[\x00-\x1f\x7f]/.test(name)) spawnError('remoteControl.name must be a non-empty single-line string');
  // The flag's value is optional, so Claude would read a leading `-` as the next flag.
  if (name.trim().startsWith('-')) spawnError('remoteControl.name must not start with "-"');
  if (!supportsRemoteControl(agent)) spawnError(`Agent "${agent}" does not support Remote Control.`);
  return { remoteControl: { name: name.trim() } };
}

// `['AskUserQuestion', 'Bash(gh pr merge:*)', ...]` -> the tools and Claude
// permission rules the session launches without, passed as `--disallowed-tools`
// on its launch, fork and every resume. An entry is a plain tool name
// (built-ins and `mcp__server__tool`) or a deny rule `Tool(specifier)`, whose
// specifier may hold spaces but no parentheses or control characters. A rule
// is Claude's own permission check, not a sandbox: it stops the matching call,
// not a shell that reaches the same command another way. Claude only, refused
// for any other agent like remoteControl, since an option that is silently
// dropped reads as a tool that is gone when it is not. Duplicates collapse; an
// empty array is no option.
// eslint-disable-next-line no-control-regex
const TOOL_ENTRY = /^[A-Za-z][A-Za-z0-9_-]{0,127}(?:\((?=[^()]*[^()\s])[^()\x00-\x1f\x7f]{1,256}\))?$/;
const MAX_DISALLOWED_TOOLS = 64;
function checkDisallowedTools(disallowedTools, agent = 'claude') {
  if (disallowedTools === undefined || disallowedTools === null) return {};
  if (!Array.isArray(disallowedTools)) spawnError('disallowedTools must be an array of tool names or permission rules');
  if (disallowedTools.length > MAX_DISALLOWED_TOOLS) spawnError(`disallowedTools holds at most ${MAX_DISALLOWED_TOOLS} entries (got ${disallowedTools.length})`);
  for (const t of disallowedTools) {
    if (typeof t !== 'string' || !TOOL_ENTRY.test(t)) spawnError(`disallowedTools entries must be tool names like AskUserQuestion or mcp__server__tool, or rules like Bash(gh pr merge:*) (got ${JSON.stringify(t)})`);
  }
  if (!disallowedTools.length) return {};
  if (!supportsDisallowedTools(agent)) spawnError(`Agent "${agent}" does not support disallowedTools.`);
  return { disallowedTools: [...new Set(disallowedTools)] };
}

function isPlainObject(value) {
  if (!value || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function checkExt(ext, fail = spawnError) {
  if (ext === undefined) return {};
  if (!isPlainObject(ext)) fail('ext must be an object keyed by extension id');
  for (const [id, slice] of Object.entries(ext)) {
    if (slice !== null && !isPlainObject(slice)) fail(`ext.${id} must be an object or null`);
  }
  return { ext };
}

// Names, never paths: each must be a name this server minted, held in the
// staging dir (client `api.images.stage`) or in this extension's own kept store.
// Checked BEFORE the launch, because a session started without the images its
// caller meant it to have cannot be told apart from one that never wanted them.
function checkImages(extId, images) {
  if (images === undefined || images === null) return [];
  if (!Array.isArray(images)) spawnError('images must be an array of staged image names');
  if (images.length > MAX_ATTACHMENTS_PER_MESSAGE) spawnError(`images holds at most ${MAX_ATTACHMENTS_PER_MESSAGE} entries (got ${images.length})`);
  for (const n of images) {
    if (!isPasteFileName(n)) spawnError(`images entries must be staged image names (got ${JSON.stringify(n)})`);
    if (!imageAvailable(extId, n)) spawnError(`image ${n} is not staged or kept (staged images are pruned after a week)`);
  }
  return images.slice();
}

const sessionsEnv = ({ core, hostApiFor, launchContext = collectLaunchContext }) => ({
  sessions: {
    launchEnv: async ({ agent = 'claude', sessionId = null, ext = null } = {}) => {
      const fail = (message) => { throw new TypeError(`sessions.launchEnv: ${message}`); };
      if (typeof agent !== 'string' || agentError(agent)) fail(`agent must name a registered provider. ${agentError(agent) || ''}`);
      if (sessionId !== null && typeof sessionId !== 'string') fail('sessionId must be a string or null');
      if (ext !== null) checkExt(ext, fail);
      const task = sessionId === null ? null : core.taskStore.taskFor(sessionId);
      const runtime = sessionId === null ? 'local' : core.sessionManager.entryFor(sessionId)?.runtime || 'local';
      // env and secretEnv together: a headless caller hands the result to its
      // child process in-process (execFile's env), never to argv or a pane.
      return { env: launchProcessEnv(await launchContext({ sid: sessionId, task, agent, runtime, reason: 'headless', ext }, { hostApiFor })) };
    },
  },
});

const sessionsSpawn = ({ id, core, deliverFirstPrompt: deliver = deliverFirstPrompt }) => ({
  sessions: {
    // `parentSession` may name a card this extension did not create. Deliberate,
    // resolved decision — board nesting is not ownership, and the board itself
    // lets any session be re-parented (attach_session). Do not add a check.
    //
    // `spawnedBy` is deliberately NOT passable. It is core's LINEAGE field —
    // "the card whose agent asked for this one" — stamped by the spawn_* tools
    // from the calling session's own id, and an extension is not a session: it
    // has no id of its own to claim there, and any id it named would be another
    // card's. The extension's own attribution already exists on every other
    // outbound value (`ext:<id>` on wake, kill, mail and broadcast).
    spawn: async ({
      cwd, intent, agent, model, effort, autoCompactTokens, parentSession,
      worktree, addDirs, taskId, autoMergeOnPass, autoFixPrChecks, images, offBoard, ext, remoteControl, disallowedTools, approvalPolicy, runtime, branch, base,
    } = {}) => {
      const approvalError = codexApprovalPolicyError(approvalPolicy, agent);
      if (approvalError) spawnError(approvalError);
      const worktreeOpts = spawnWorktree(worktree);
      const remoteControlOpt = checkRemoteControl(remoteControl, agent);
      const disallowedToolsOpt = checkDisallowedTools(disallowedTools, agent);
      const addDirsOpt = checkAddDirs(addDirs);
      const runtimeOpt = checkRuntime(runtime);
      const branchOpt = checkBranch(branch, base);
      const extOpt = checkExt(ext);
      const imageNames = checkImages(id, images);
      if (taskId !== undefined && taskId !== null && (typeof taskId !== 'string' || !taskId)) spawnError('taskId must be a non-empty task id');
      for (const [name, v] of [['autoMergeOnPass', autoMergeOnPass], ['autoFixPrChecks', autoFixPrChecks], ['offBoard', offBoard]]) {
        if (v !== undefined && typeof v !== 'boolean') spawnError(`${name} must be a boolean`);
      }
      const result = await core.sessionManager.dispatch({
        // For telemetry's session.started: launched by this extension.
        launchSource: 'extension',
        spawner: id,
        cwd,
        intent,
        agent,
        model,
        effort,
        autoCompactTokens,
        parentSession,
        ...worktreeOpts,
        ...addDirsOpt,
        ...runtimeOpt,
        ...branchOpt,
        ...extOpt,
        ...remoteControlOpt,
        ...disallowedToolsOpt,
        ...(approvalPolicy === undefined ? {} : { approvalPolicy }),
        // Dispatch's own default is off, so `false` is simply no override.
        ...(autoMergeOnPass === undefined ? {} : { autoMergeOnPass }),
        // `taskId` is the WHOLE task binding, and it has to be one option
        // rather than a spawn followed by `tasks.assign`: the launch context
        // (session.launchContext) must see the task BEFORE the pane starts. A
        // memory extension's Claude re-reads its env path and follows a later
        // repoint; Codex resolves the writable root once at launch and never
        // sees it, so an assign after the fact would leave a Codex session
        // writing into its own scratch memory.
        ...(taskId ? { taskId } : {}),
        // Images need the booted composer, so the intent is held back from the
        // launch command and pasted after them (dispatch-runner.js).
        ...(imageNames.length ? { deferIntent: true } : {}),
        // A card the extension shows in its own view instead of the board's
        // grid. The stamp is the caller's id, FORCED like wake's reason, so an
        // extension can only ever claim a card for itself. Everything else
        // (resume, archive, billing, mail) treats it as any other card.
        ...(offBoard ? { offBoard: id } : {}),
        launchReason: 'spawn',
      });
      if (imageNames.length) {
        const agentId = agent || 'claude';
        const imagePaths = claimExtImages(id, result.sessionId, agentId, imageNames);
        // Not awaited, as in runDispatch: the TUI can take seconds to boot, and
        // deliverFirstPrompt never throws.
        deliver({ tmux: result.tmux, socket: core.sessionManager.entryFor(result.sessionId)?.socket ?? '', agent: agentId, text: intent || '', imagePaths });
      }
      // The other half of that binding, exactly as the spawn_* tools and the
      // board's own dispatch do it — a no-op if the task was archived meanwhile,
      // so the session falls back to Ad-hoc rather than failing the launch. It
      // is not a `tasks:write` escalation: the only card it can ever name is the
      // one this call just minted.
      if (taskId) core.taskStore.assign(result.sessionId, taskId);
      // autoFixPrChecks has no dispatch argument — it is a tri-state whose
      // ABSENT value means "on", so an extension driving its own PR automation
      // can only switch core's nudge off through the setter, immediately after
      // launch and long before the agent could open a PR for the poller to find.
      if (autoFixPrChecks !== undefined) core.sessionManager.setAutoFixPrChecks(result.sessionId, autoFixPrChecks);
      // `tmux` stays on the result: it is already in v1 and removing a field is
      // a breaking reshape (that is what v2.js is for), not a tidy-up. The
      // worktree record is READ BACK off the entry rather than returned by
      // dispatch, in the same shape `sessions:read` reports it — without it an
      // extension that asked for a worktree has no way to learn the branch and
      // path Agent Wrangler settled on.
      return { ...result, worktree: deepFreeze(worktreeSummary(core.sessionManager.entryFor(result.sessionId)?.worktree)) };
    },
  },
});

const sessionsKill = ({ id, core }) => ({
  sessions: {
    // reason FORCED, same reasoning as wake: the "killed" line reports confirmed
    // kills and must say who asked for one.
    kill: (sid) => core.sessionManager.killForSession(sid, { reason: `ext:${id}` }),
  },
});

// Stop a card's current turn: Escape into its pane, the key the chat view's Stop
// button sends and both TUIs read as "interrupt". Composed in index.js
// (`interruptSession`) because the pane is tmux-scraper's, which host-api/ does
// not import. Resolves `false` for a card with no live pane (dormant, archived,
// unknown) and never wakes one — there is nothing running to stop. It does NOT
// check the card is working: a second Escape on an idle Claude composer opens
// the rewind menu, so pacing is the caller's, off the graph's `status`.
const sessionsInterrupt = ({ interruptSession }) => ({
  sessions: {
    interrupt: (sid) => interruptSession(sid),
  },
});

// Bill a headless conversation to a card. Thin bind over the primitive, which
// does the validating (a missing card, an empty id, the card's CURRENT
// conversation or an unknown agent are all `false`, never a throw) and never
// touches `liveSessionId` — so an extension can make a card PAY for a one-shot
// it ran on the card's behalf, but can never make the card RESUME into it.
// `agent` (1.67.0) is the agent that ran it, as `host.agents.headless` returns
// it; omitted, the run is taken to be the card's own agent's.
const sessionsBill = ({ core }) => ({
  sessions: {
    bill: (sid, liveSessionId, agent) => core.sessionManager.recordPriorLiveSessionId(sid, liveSessionId, agent),
  },
});

// An extension's own copies of staged images. Staging is single-use (the first
// session to claim a file takes it), so work that spawns several sessions with
// the same pictures keeps them here and passes the names to spawn({ images }),
// which copies a kept name rather than moving it. Per-extension by construction:
// `id` is closed over, so a name only resolves in the caller's own store.
const imagesKeep = ({ id }) => ({
  images: {
    keep: (name) => keepStagedPaste(id, name),
    read: (name) => readKeptPaste(id, name),
    remove: (name) => removeKeptPaste(id, name),
  },
});

// The paths an extension offers the viewer (client `api.openFile`). Nothing is
// readable until registered here, and `id` is closed over, so a path registered
// by one extension never opens for another. allow() takes a path or an array and
// returns how many it accepted (absolute, normalised, a type the viewer shows);
// no disk is touched until the human opens one.
const filesView = ({ id, extFiles }) => ({
  files: {
    allow: (paths) => (Array.isArray(paths) ? paths : [paths]).filter((p) => extFiles.allow(id, p)).length,
    forget: (paths) => (Array.isArray(paths) ? paths : [paths]).filter((p) => extFiles.forget(id, p)).length,
  },
});

const tasksRead = ({ core }) => ({
  tasks: {
    // The reserved id of the Unassigned (ad hoc) tile, which participates in
    // task order and in any per-task bucketing as if it were a task. Exposed so
    // an extension keyed by task never hard-codes the literal (it is also the
    // `adhocId` in a `task.body` ctx on the browser side).
    adhocId: ADHOC,
    list: () => core.taskStore.snapshot().tasks.map((t) => projectTask(t, t.id)),
    get: (taskId) => {
      const t = core.taskStore.snapshot().tasks.find((x) => x.id === taskId);
      return t ? projectTask(t, t.id) : null;
    },
    forSession: (sid) => {
      const link = core.taskStore.taskFor(sid);
      return link ? (tasksRead({ core }).tasks.get(link.id)) : null;
    },
  },
});

const tasksWrite = ({ core }) => ({
  tasks: {
    create: (opts) => core.taskStore.createTask(opts),
    rename: (taskId, name) => core.taskStore.renameTask(taskId, name),
    assign: (sid, taskId) => core.taskStore.assign(sid, taskId),
    unassign: (sid) => core.taskStore.unassign(sid),
  },
});

// Archive the task and every live session assigned to it, exactly as the tile's
// Archive does. Its own capability rather than part of `tasks:write`: an
// existing consent to rename and assign must not silently grow into one that
// kills panes.
const tasksArchive = ({ archiveTask }) => ({
  tasks: {
    archive: (taskId, { allowUnpushed = false } = {}) => archiveTask(taskId, { allowUnpushed: allowUnpushed === true }),
  },
});

// `memory.*` is PROVIDED by the task-memory extension: index.js wires
// `memoryProvider` to that extension's store while it is active, and to null
// otherwise. With the provider gone these answer "not available" — null for a
// read, false for has/append — and say so in the log, so a third-party
// extension written against memory degrades visibly instead of throwing.
function memoryStoreFor({ id, memoryProvider, log }, what) {
  const store = memoryProvider?.() ?? null;
  if (!store) log?.(`[ext:${id}] memory.${what}: the task-memory extension is not enabled`);
  return store;
}

const memoryRead = (dep) => ({
  memory: {
    read: (taskId) => memoryStoreFor(dep, 'read')?.read(taskId) ?? null,
    has: (taskId) => memoryStoreFor(dep, 'has')?.hasMemory(taskId) ?? false,
  },
});

const memoryAppend = (dep) => ({
  memory: {
    // APPEND only, with no `write` anywhere in the vocabulary: memory.md is a
    // shared human-and-agent file and clobbering it is not an extension's call.
    // Adding a write needs a design discussion, not a follow-up commit.
    append: (taskId, text) => {
      const store = memoryStoreFor(dep, 'append');
      if (!store) return false;
      store.append(taskId, text);
      return true;
    },
  },
});

// The core event bus (server/events.js), tagged with the extension's id. `on`
// subscribes (and is dropped when the extension deactivates, so a disabled
// extension hears nothing); `emit` publishes under `ext:<id>:<name>` — FORCED,
// like broadcast's type, so an extension can announce its own events but never
// forge a core one (`archive-review:completed`) or another extension's.
const eventsCap = ({ id, events }) => ({
  events: {
    on: (name, fn) => events.on(name, fn, id),
    emit: (name, payload) => {
      if (typeof name !== 'string' || !name) throw new TypeError('events.emit: name must be a non-empty string');
      return events.emit(`ext:${id}:${name}`, payload);
    },
  },
});

// The per-extension bound deliver (createExtDeliver, already carrying this
// extension's reason). Narrow two-argument signature — see ext-deliver.js.
const deliverCap = ({ deliver }) => ({ deliver });

const boardRebuild = ({ rebuild }) => ({ rebuild: () => rebuild() });

const boardBroadcast = ({ id, broadcast }) => ({
  // `type` FORCED last so a payload naming 'graph' (or another extension's type)
  // cannot drive a core client path. The client half mirrors this on `send`.
  broadcast: (payload) => broadcast({ ...(payload && typeof payload === 'object' ? payload : {}), type: `ext:${id}` }),
});

const terminalError = (msg) => { throw new TypeError(`terminals.create: ${msg}`); };
const PRESENTATIONS = ['sidebar', 'dialog'];

// `key` FORCED into this extension's namespace, so one extension can never
// re-present (and type into) a shell another one opened; `alive` answers only
// for this extension's own terminals. The requesting tab is read here from the
// handler's async context, never taken from the caller. A dialog needs a key:
// closing it leaves the shell running, and the key is the only way back to it.
const terminalsCreate = ({ id, extTerminals }) => ({
  terminals: {
    create: async (opts = {}) => {
      const { presentation, title, key } = opts ?? {};
      if (presentation !== undefined && !PRESENTATIONS.includes(presentation)) terminalError(`presentation must be one of ${PRESENTATIONS.join(', ')}`);
      if (title !== undefined && (typeof title !== 'string' || title.length > 120)) terminalError('title must be a string of at most 120 characters');
      if (key !== undefined && (typeof key !== 'string' || !key || key.length > 200)) terminalError('key must be a non-empty string of at most 200 characters');
      if (presentation === 'dialog' && key === undefined) terminalError('a dialog needs a key, so a closed one can be presented again');
      return extTerminals.create(
        { ...opts, ...(key === undefined ? {} : { key: `${id}:${key}` }) },
        { origin: requestOrigin(), owner: id },
      );
    },
    alive: async (terminalId) => typeof terminalId === 'string' && extTerminals.alive(terminalId, id),
  },
});

const schedulesRead = ({ scheduleStore }) => ({
  schedules: {
    list: () => scheduleStore.snapshot(),
    get: (sid) => scheduleStore.snapshot().find((s) => s.id === sid) ?? null,
  },
});

const schedulesWrite = ({ scheduleStore }) => ({
  schedules: {
    // Straight through the store, never around it: schedule-store's
    // validateAction is the THIRD model-validation door (the MCP tools and
    // runDispatch are the other two), so constructing rows here would let a
    // schedule be stored against a model no adapter offers and fail at fire time.
    create: (row, now) => scheduleStore.create(row, now),
    update: (sid, patch, now) => scheduleStore.update(sid, patch, now),
    remove: (sid) => scheduleStore.delete(sid),
  },
});

const mailRead = ({ mailStore }) => ({
  mail: {
    unread: (sid) => mailStore.unreadInfo(sid),
    // Metadata only: id, from, fromLabel, at, size, state and readAt; no text.
    list: (sid) => mailStore.list(sid),
  },
});

const mailSend = ({ id, mailStore }) => ({
  mail: {
    // `from` FORCED: mail is attributable by construction, so an extension can
    // never post a message that reads as having come from a peer session.
    send: (to, text) => mailStore.append(to, { from: `ext:${id}`, body: text }),
  },
});

// cardId -> { cardId, usd, estimatedUsd, days } over a scanAllDaily result. Two
// rows can share a card (a `/clear` leaves an earlier transcript behind and each is
// its own row, and a billed headless conversation is another), so rows ACCUMULATE
// onto the card rather than replacing each other. `estimatedUsd` is the
// Codex-estimate SLICE of `usd`, a dollar amount and not a flag: any of it means
// the card's total carries an estimate. `days` (1.60.0) is the same spend split by
// the scan's UTC day bags, `{ 'YYYY-MM-DD': { usd, estimatedUsd, byModel: { model:
// { usd, estimatedUsd } } } }`, summed across the card's rows. Tokens stay behind;
// a bag without `byModel` still lands in its day with an empty model split. A row
// the scanner could not attribute to a card is skipped — there is nothing
// board-shaped to hand it to.
export function usdByCard(scan) {
  const out = new Map();
  for (const row of scan?.sessions || []) {
    if (!row.cardId) continue;
    const cur = out.get(row.cardId) || { cardId: row.cardId, usd: 0, estimatedUsd: 0, days: {} };
    for (const [date, bag] of Object.entries(row.days || {})) {
      cur.usd += bag.usd || 0;
      cur.estimatedUsd += bag.estimatedUsd || 0;
      const dayCell = (cur.days[date] ||= { usd: 0, estimatedUsd: 0, byModel: {} });
      dayCell.usd += bag.usd || 0;
      dayCell.estimatedUsd += bag.estimatedUsd || 0;
      for (const [model, mb] of Object.entries(bag.byModel || {})) {
        const modelCell = (dayCell.byModel[model] ||= { usd: 0, estimatedUsd: 0 });
        modelCell.usd += mb?.usd || 0;
        modelCell.estimatedUsd += mb?.estimatedUsd || 0;
      }
    }
    out.set(row.cardId, cur);
  }
  return [...out.values()];
}

// `scanUsage` is scanAllDaily, wired by index.js (and swapped in tests). It goes
// through the process-wide memo (usage-scan-memo.js), NEVER around it: the scan
// is O(every transcript on disk), the Usage panel already shares that memo, and a
// second consumer keeping a cache of its own would mean two full-history walks
// minutes apart for the same numbers. The result is frozen — it is the memo's
// shared rows summed, and an extension mutating what it was handed must not be
// able to move what the next caller reads.
const usageRead = ({ scanUsage }) => ({
  usage: {
    byCard: async () => deepFreeze(usdByCard(await cachedScan(scanUsage))),
  },
});

const linksRead = ({ core, prObservations }) => ({
  links: {
    get: (sid) => core.sessionManager.getLinks(sid).map((l) => ({ ...l })),
    prObservation: (url) => prObservations.get(url),
    prObservations: () => prObservations.all(),
  },
});

// Write a link onto a card from server code — a sweep that learns a URL after
// launch has no agent to call set_links for it. The link goes through the
// CALLING extension's own `links.normalise` hook(s) and nobody else's, so an
// extension can only ever store a type it claims itself: no `pr` (core's, and
// the poller's to own) and no sibling's `jira`. A hook answering undefined is
// "not my type", which here is a refusal rather than a fall-through.
//
// Session scope only, and only for a card that exists: setLinks would quietly
// ADOPT an unknown id into the registry, which is the MCP tool's business (an
// externally-discovered session) and never an extension's. Upsert by
// linkMatches, so a sweep re-attaching the same key updates it in place.
// Synchronous like the hook itself; the rebuild is fire-and-forget.
const linksWrite = ({ id, core, prObservations, linkNormalisersFor, hostApiFor, rebuild }) => {
  const normalise = (link) => {
    for (const { fn } of linkNormalisersFor(id)) {
      const out = fn({ link, host: hostApiFor(id) });
      if (out != null) return out;
    }
    throw new Error(`links.attach: ${id} has no links.normalise hook that claims ${JSON.stringify(link?.type)} links`);
  };
  return {
    links: {
      ...linksRead({ core, prObservations }).links,
      attach: (sid, link) => {
        if (!core.sessionManager.entryFor(sid)) throw new Error(`links.attach: unknown session ${sid}`);
        const stored = normalise(link);
        const links = core.sessionManager.getLinks(sid);
        const at = links.findIndex((l) => linkMatches(l, stored));
        if (at >= 0) links[at] = stored; else links.push(stored);
        core.sessionManager.setLinks(sid, links);
        Promise.resolve(rebuild()).catch(() => {});
        return stored;
      },
    },
  };
};

// Every registered agent, installed or not, with its models (each with the full
// id it resolves to) and the capability flags the registry knows, so a host
// branches on what an agent can do rather than on its id. Read fresh per call:
// the model catalogs refresh and an agent can be installed while the board runs.
const agentsRead = ({ listAgents = agentList }) => ({
  agents: {
    list: async () => deepFreeze(await listAgents()),
    front: async (options) => deepFreeze(modelFront((await listAgents()).filter((a) => a.available), options, options)),
  },
});

// A tool-less one-shot (server/headless.js): `prompt` in argv, `stdin` piped,
// every tool off, on `agent`/`model` or Settings › Background model when no
// model is named. Resolves a frozen `{ text, liveSessionId, agent, model,
// error }`, `error` a message string when the run failed (text then null);
// rejects only for a bad call (no prompt, an unknown agent, model or effort,
// an agent with no headless mode). Billing stays the caller's choice, through
// `sessions:bill` with the returned id and agent. No `env` key: a launch
// environment is the core's to collect, never an extension's to inject.
const agentsHeadless = ({ runHeadless: run = runHeadless }) => ({
  agents: {
    headless: async (opts) => {
      if (!opts || typeof opts !== 'object') throw new TypeError('agents.headless: pass { prompt, stdin?, agent?, model?, effort?, timeoutMs? }');
      const { prompt, stdin = '', agent, model, effort, timeoutMs } = opts;
      const r = await run({ prompt, stdin, agent, model, effort, timeoutMs });
      return Object.freeze({
        text: r.text,
        liveSessionId: r.liveSessionId,
        agent: r.agent,
        model: r.model,
        error: r.error ? String(r.error.message || r.error) : null,
      });
    },
  },
});

// `agents:headless-tool` (2.4.0): a one-shot on the Background model with
// exactly one tool (server/headless-tool.js), Claude only. The tool must be one
// this manifest declared in `headlessTools`, and its declared `source` and the
// caller's id are FORCED from the manifest and `id`, never from the call, so an
// extension cannot name another's tool or claim another's policy exemption.
// Resolves a frozen `{ text, liveSessionId, agent, model, error, toolCalls,
// usage, costUsd }`; rejects for a bad call or a refusal (a non-Claude
// Background model, a tool policy that blocks the tool, a tool not connected).
const HEADLESS_TOOL_OPTS = ['prompt', 'stdin', 'effort', 'timeoutMs', 'maxTurns', 'profile'];
const agentsHeadlessTool = ({ id, headlessTools = [], runHeadlessTool: run }) => ({
  agents: {
    headlessTool: async (opts) => {
      if (!opts || typeof opts !== 'object') throw new TypeError('agents.headlessTool: pass { tool, prompt, stdin?, effort?, timeoutMs?, maxTurns?, profile? }');
      const declared = headlessTools.find((t) => t.tool === opts.tool);
      if (!declared) throw new TypeError(`agents.headlessTool: ${JSON.stringify(opts.tool)} is not one of this extension's headlessTools`);
      const picked = Object.fromEntries(HEADLESS_TOOL_OPTS.filter((k) => opts[k] !== undefined).map((k) => [k, opts[k]]));
      const r = await run({ tool: declared.tool, source: declared.source, callerId: id, ...picked });
      return deepFreeze({
        text: r.text,
        liveSessionId: r.liveSessionId,
        agent: r.agent,
        model: r.model,
        error: r.error ? String(r.error.message || r.error) : null,
        toolCalls: r.toolCalls || [],
        usage: r.usage ?? null,
        costUsd: r.costUsd ?? null,
      });
    },
  },
});

// `operations:run` (2.4.0): long work an extension must not have cut short by
// a restart (a send it has recorded as started), admitted through the same
// restart barrier as core's own writes and labelled `ext:<id>:<label>` in its
// drain diagnostics. `run` rejects with `code: 'restarting'` while a restart
// drains, and once the extension has been turned off; `accepting()` says
// whether it would admit now. Tracking is not a delivery guarantee: a forced
// restart or a killed process still ends the work.
const OPERATION_LABEL_RE = /^[\x20-\x7e]{1,80}$/;
const operationsRun = ({ id, restartBarrier, extActive = () => true }) => ({
  operations: {
    accepting: () => Boolean(extActive(id) && restartBarrier.accepting()),
    run: async (label, fn) => {
      if (typeof label !== 'string' || !OPERATION_LABEL_RE.test(label)) throw new TypeError('operations.run: label must be 1-80 printable characters');
      if (typeof fn !== 'function') throw new TypeError('operations.run: fn must be a function');
      if (!extActive(id)) throw new Error(`operations.run: ${id} is not active`);
      return restartBarrier.run(() => fn(), `ext:${id}:${label}`);
    },
  },
});

// `telemetry:emit` (1.72.0): emit an event this extension declared under
// `telemetry.events`. The wire type is FORCED to `<own id>.<name>`, closed over
// like broadcast's type, so no extension can emit (or forge) another's events.
// `on()` is false only while a URL override is not a valid endpoint (telemetry
// has no off switch), so an emitter can skip building an event; `emit` still checks the data
// against the declaration then, and returns whether it was queued. `ref`,
// `repo` and `model` make the only values the `ref`, `repo` and `model` field
// types accept. Without core telemetry wired (a test) it is inert.
const telemetryEmit = ({ id, telemetry }) => ({
  telemetry: telemetry
    ? {
      on: () => telemetry.on(),
      emit: (name, data) => telemetry.emit(id, name, data),
      ref: (kind, value) => telemetry.ref(kind, value),
      repo: (raw) => telemetry.repo(raw),
      model: (raw) => telemetry.model(raw),
    }
    : { on: () => false, emit: () => false, ref: () => '0000000000000000', repo: () => 'none', model: () => 'default' },
});

// Needs you requests an extension raises for the human, kept by core so they
// survive a restart and reach whichever extension draws the queue. `extId` is
// FORCED on every producer verb, so an extension can only raise, change, read
// or withdraw its own requests, and `onChange` hears only its own answers and
// dismissals. Both subscriptions ride a private bus (never `host.events`), so
// the request text and the human's answer reach nobody else.
const subscribe = (bus, name, id, fn, where) => {
  if (typeof fn !== 'function') throw new TypeError(`${where}: handler must be a function`);
  return bus.on(name, fn, id);
};

const humanRequest = ({ id, humanRequests, humanRequestBus }) => ({
  humanRequests: {
    raise: (request) => humanRequests.raise(id, request),
    update: (key, patch) => humanRequests.update(id, key, patch),
    withdraw: (key) => humanRequests.withdraw(id, key),
    get: (key) => humanRequests.get(id, key),
    list: () => humanRequests.list(id),
    onChange: (fn) => subscribe(humanRequestBus, `owner:${id}`, id, fn, 'humanRequests.onChange'),
  },
});

const humanQueue = ({ id, humanRequests, humanRequestBus, extensionInfo = (extId) => ({ id: extId, label: extId, active: false }) }) => {
  const withExtension = (r) => (r ? deepFreeze({ ...r, extension: { ...extensionInfo(r.extId) } }) : null);
  return {
    humanQueue: {
      list: () => humanRequests.all().map(withExtension),
      get: (requestId) => withExtension(humanRequests.byId(requestId)),
      answer: (requestId, answer) => withExtension(humanRequests.answer(requestId, answer, id)),
      dismiss: (requestId) => withExtension(humanRequests.dismiss(requestId, id)),
      onChange: (fn) => {
        if (typeof fn !== 'function') throw new TypeError('humanQueue.onChange: handler must be a function');
        return humanRequestBus.on('queue', (change) => fn(deepFreeze({ type: change.type, request: withExtension(change.request) })), id);
      },
    },
  };
};

export const V1_BUILDERS = {
  'schema:zod': () => ({ schema: { z } }),
  'sessions:read': sessionsRead,
  'sessions:wake': sessionsWake,
  'sessions:archive': sessionsArchive,
  'sessions:spawn': sessionsSpawn,
  'sessions:env': sessionsEnv,
  'sessions:kill': sessionsKill,
  'tasks:read': tasksRead,
  'tasks:write': tasksWrite,
  'tasks:archive': tasksArchive,
  'memory:read': memoryRead,
  'memory:append': memoryAppend,
  events: eventsCap,
  deliver: deliverCap,
  'board:rebuild': boardRebuild,
  'board:broadcast': boardBroadcast,
  'terminals:create': terminalsCreate,
  'schedules:read': schedulesRead,
  'schedules:write': schedulesWrite,
  'mail:read': mailRead,
  'mail:send': mailSend,
  'usage:read': usageRead,
  'sessions:bill': sessionsBill,
  'sessions:interrupt': sessionsInterrupt,
  'links:read': linksRead,
  'links:write': linksWrite,
  'images:keep': imagesKeep,
  'files:view': filesView,
  'agents:read': agentsRead,
  'agents:headless': agentsHeadless,
  'agents:headless-tool': agentsHeadlessTool,
  'operations:run': operationsRun,
  'telemetry:emit': telemetryEmit,
  'human:request': humanRequest,
  'human:queue': humanQueue,
};
