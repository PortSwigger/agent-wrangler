#!/usr/bin/env node
// First, before any other module runs: captures the install-scoped signals
// (AW_SUPERVISED, AW_INSTALL_MANAGER, AW_GIT_UPDATES, ...) and removes them from
// process.env, so no tmux server or child process started later inherits them.
import { INSTALL_ENV } from './install-env.js';
import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { WebSocketServer } from 'ws';
import openModule from 'open';

import { buildGraph, createWatcher, sessionLabel } from './state-reader.js';
import { analyze, resolveResumeDir } from './transcript-reader.js';
import { SessionManager, SESSIONS_DIR } from './session-manager.js';
import { BUILTIN_RUNTIME_IDS, registerRuntime, unregisterRuntimesFor, findRuntime, takesStatusEvents } from './runtimes/index.js';
import { runtimeOffer, startupRuntimes } from './runtimes/offer.js';
import { createStatusEventStore, createStatusEventHandler } from './status-events.js';
import { worktreeStatus } from './worktree.js';
import { TaskStore } from './task-store.js';
import { batchLinkStatusWrites } from './pr-link-status.js';
import { ScheduleStore } from './schedule-store.js';
import { MailboxStore, UNREAD_TTL_MS } from './mailbox-store.js';
import { readProvenance } from './extensions/provenance.js';
import { extensionToolSchemaFailures } from './extensions/tool-schema.js';
import { extensionToolFingerprint } from './extensions/tool-fingerprint.js';
import { primeExtensions, assertGraphKeys, extensionsForGraph, createSkillGate, createCodexPolicyResolver, createToolFilter, createTaskDeleteNotifier, quarantineExtension, registerExtension, unregisterExtension, hookPayloadFor, themeSources, enabledHolds, BOARD_WASM_WORKER } from './extensions/index.js';
import { buildHostApi, buildExtSettings } from './host-api/index.js';
import { HOST_API_VERSION } from './host-api/version.js';
import { TOOLS } from './mcp/tools/index.js';
import { CONTROL_HANDLERS } from './control/handlers/index.js';
import { deliverNotice } from './mailbox-delivery.js';
import { createStatusWatcher } from './status-notices.js';
import { createStatusNoticeRunner } from './status-notice-runner.js';
import { createMailSettleSweeper, createDeferralTracker } from './mail-runner.js';
import { createNotificationBlocks } from './notification-blocks.js';
import { createNotificationReadiness } from './notification-readiness.js';
import { mcpSeenAt } from './mcp-activity.js';
import { runDispatch } from './dispatch-runner.js';
import { createWakeHold, launchWithRetry } from './schedule-launch.js';
import { runSessionAction } from './session-action-runner.js';
import { deliverPrNudge } from './pr-nudge-runner.js';
import { createSnoozeWakeSweeper } from './snooze-wake-runner.js';
import { createFullSweepGuard } from './poll-guard.js';
import { createRebuildCoalescer } from './rebuild-coalescer.js';
import { diffNeedsYou, notifyLabel, diffCheckStatus, planCheckTransition, prPaneNudge, diffDirty, planDirtyTransition, prDirtyPaneNudge, prPaneLine, diffUnresolvedComments, planUnresolvedTransition, prUnresolvedPaneNudge, prNudgeEnabled } from './notifier.js';
import { setTmuxBin, sendText, sendKeys } from './tmux-scraper.js';
import { createPaneDeferral } from './pane-deferral.js';
import { mergePr } from './pr-status.js';
import { createPrObservationStore, createPrObservationPoller } from './pr-observations.js';
import { normalisePr, linkMatches } from './mcp/links.js';
import { shouldOpenBrowser, prStatusPollSeconds, autoAttachPrEnabled, legacyBoardSettings, trustCodexLaunchCwd, trustClaudeLaunchCwd, autoFixPrChecksDefault, suppressNudgedPrToasts, mailWakesDormant, prModelFooterEnabled, defaultSessionCwd, defaultRuntime, codexPolicyDefaults, readConfig, writeConfig, extensionSettings, applyRetiredFlagMigrations, autoUpdateMode, refreshSessionsAfterUpdate } from './config-store.js';
import { listStyles } from './styles.js';
import { availableAgents, validateDefaultModel, providerMetadata, registeredAgents, dispatchableAgents, adapterFor, resolvedModelId } from './agents/index.js';
import { dispatchModels } from './agents/listing.js';
import { createInstalledAgents } from './agents/installed.js';
import { createMcpRequestHandler } from './mcp/server.js';
import { createPrModelHandler } from './pr-model-handler.js';
import { createMessageThrottle } from './mcp/message-throttle.js';
import { bindHost, boardPort, deckPort, deckOnly, sessionApiPort } from './runtime.js';
import { createSessionApi, carriesSessionCredential } from './session-api/index.js';
import { createClientAdmin } from './session-api/client-admin.js';
import { isAllowedOrigin, isAllowedHost } from './origin-check.js';
import { createBoardServer } from './http-handler.js';
import { createBoardDecks } from './board-decks.js';
import { createDeckServer, refuseSessionCredentialUpgrade } from './deck/http.js';
import { resolveMarkdownPath } from './file-preview.js';
import { createExtFiles } from './ext-files.js';
import { attachPtyChannel, ensurePtyHelperExecutable } from './pty-channel.js';
import { TerminalRegistry } from './terminal-registry.js';
import { createShellSession, tmuxSessionAlive } from './shell-session.js';
import { createExtTerminalOpener } from './ext-terminals.js';
import { archiveCascade, descendantsOf, unpushedFor } from './control/handlers/archive.js';
import { archiveTaskCascade } from './control/handlers/tasks.js';
import { createTargets } from './control/targets.js';
import { routeControlMessage, invalidateHandlerMap, deckActions } from './control/router.js';
import { createLegacyFileRoutes, legacyGraphFrame, legacyReply, setLegacyReporter, warnLegacy } from './deck/legacy.js';
import { loadDeckId } from './deck/deck-id.js';
import { deckDescriptor, wsApiMode } from './deck/descriptor.js';
import { deckEvent } from './deck/actions.js';
import { createStateStream } from './deck/state.js';
import { acquireInstanceLock, InstanceLockError } from './instance-lock.js';
import { resolveTmuxBin, TmuxNotFoundError } from './tmux-resolve.js';
import { devShutdownConfig, devShutdownDecision } from './dev-shutdown.js';
import { createDevcontainerReaper } from './devcontainer-reaper.js';
import { createDevcontainerLedger } from './devcontainer-ledger.js';
import { removeWorktreeContainers } from './runtimes/devcontainer-teardown.js';
import { DATA_DIR } from './data-dir.js';
import { scanAllDaily } from './usage-report.js';
import { startFdWatchdog } from './fd-watchdog.js';
import { startHeapWatchdog } from './heap-watchdog.js';
import { startExtensionFileWatchdog } from './extensions/file-watchdog.js';
import { sendGuarded } from './ws-backpressure.js';
import { runArchiveReview } from './archive-review-runner.js';
import { createEventBus } from './events.js';
import { collectLaunchContext } from './launch-context.js';
import { collectToolPolicy, syncToolPolicyRequirements, requiredToolPolicyIds, declaresToolPolicy } from './tool-policy.js';
import { runHeadlessTool } from './headless-tool.js';
import { collectPrepare } from './session-prepare.js';
import { collectBeforeSpawn, notifySpawned } from './session-spawn.js';
import { createLinkNormaliser } from './mcp/links.js';
import { createExtDeliver } from './ext-deliver.js';
import { sweepStaging, sweepGenerations } from './extensions/external.js';
import { log, logWarn, logError } from './log.js';
import { dialogsFrame, createRestartBarrier, restartIsQuiet } from './restart-barrier.js';
import { installShutdownLog } from './shutdown-log.js';
import { armExitWatchdog } from './exit-watchdog.js';
import { restartSupported } from './control/handlers/restart.js';
import { startPriceCatalogRefresh, onPriceCatalogChange, knownModelId } from './price-catalog.js';
import { createTelemetry, CORE_EMITTER } from './telemetry.js';
import { createCoreTelemetry, createTranscriptTail } from './core-telemetry.js';
import { findConversationFiles } from './conversation-file.js';
import { startCodexCatalogRefresh, onCodexCatalogChange } from './agents/codex-catalog.js';
import { watchAutoEffortSources } from './agents/auto-effort.js';
import { readInstall, clearRollbackMarker, readRolledBack } from './self-update.js';
import { createUpdateService, updateSupport, installDriftStatus } from './update-service.js';
import { createExtensionUpdateCheck, currentExtensionUpdates } from './extensions/update-check.js';
import { autoUpdateExtension } from './control/handlers/extensions-install.js';
import { extensionInstallsOff } from './extensions/installs.js';
import { createInstallDriftWatch } from './install-root.js';
import { nextSessionToRefresh } from './session-refresh.js';
import { headlessRunsInFlight, backgroundModel, runHeadless } from './headless.js';
import { startupStyle, bannerLines, listenErrorMessage } from './startup-output.js';
import { VERSION } from './version.js';

const open = openModule.default || openModule;

// PORT is the board's: the address people open. Launched sessions reach MCP and
// the PR hooks on the session API's own port (sessionApiPort). PORT and DECK_PORT
// are what the board and the deck ask for (0 lets the OS pick); boardListenPort and
// deckListenPort what they got. A deck-only instance has no board: nothing listens
// on PORT, its sessions reach the deck directly, and only configured origins are boards.
const PORT = boardPort();
let boardListenPort = PORT;
const HOST = bindHost();
const DECK_ONLY = deckOnly();
const DECK_HOST = '127.0.0.1';
const DECK_PORT = deckPort();
let deckListenPort = DECK_PORT;
const boardOriginPort = () => (DECK_ONLY ? null : boardListenPort);
const deckAuthorities = () => (DECK_ONLY ? [deckListenPort] : [boardListenPort, deckListenPort]);

// Last-resort guards: a single bad PTY/AppleScript/parse must never take the
// whole dashboard down. Log and keep serving.
process.on('uncaughtException', (err) => logError('[uncaughtException]', err));
process.on('unhandledRejection', (err) => logError('[unhandledRejection]', err));

// Registered before anything can exit, so even a failed boot says why it went.
let publishRestartStatus = () => {};
// Open dialogs per board connection (a `dialogs` frame from the client), so an
// unattended restart waits until nobody is mid-typing. A socket's entry goes
// when it closes.
const openDialogs = new Map();
const dialogsOpen = () => [...openDialogs.values()].reduce((a, b) => a + b, 0);
const restartBarrier = createRestartBarrier({
  log,
  isIdle: () => headlessRunsInFlight() === 0,
  isHeld: () => dialogsOpen() > 0,
  onStatus: (status) => {
    log(`[agent-wrangler] ${status.message}`);
    publishRestartStatus(status);
  },
  exit: (reason) => { shutdownLog.noteReason(reason); process.exit(0); },
});
const shutdownLog = installShutdownLog({ exitWatchdog: (pid) => armExitWatchdog({ pid }) });
shutdownLog.onSignal((signal, finish) => restartBarrier.request(`signal ${signal}`, { afterDrain: finish }));

ensurePtyHelperExecutable();

// Load the extensions FIRST — before any store exists and before ANYTHING that
// can reach `getExtensions()`: the MCP registry, the control router's lazy
// handler map, and any adapter import that pulls in client-config.js. That
// ordering is the fragile part of installed-extension loading. The memo is
// filled once and never rechecked, so a consumer that gets in first silently
// pins a BUILTIN-ONLY board for the life of the process — installed extensions
// simply absent, with no error anywhere. `primeExtensions` throws if the memo
// is already set, which is what turns that silence into a loud boot failure.
//
// Top-level await, deliberately: discovery has to `await import()` each
// installed manifest, and this module's remaining top-level work (stores,
// façades, the graph builder) all depends on the result. Deferring it into
// main() would put the whole of that below it instead.
//
// The core registry names go in here so a manifest colliding with a core
// tool/handler is caught at boot rather than at the first frame.
//
// A bad manifest no longer FAILS boot: loadExtensions quarantines it (see its
// failure-posture comment), and the three checks below that can only run out
// here — store construction, buildHostApi, the graph-key assertion — quarantine
// through `quarantineFor` for the same reason. One bad extension must not take
// the board down now that a manifest can come from outside the repo. The try
// that remains is for a genuine LOADER bug, which is not something to limp past.
// A retired core flag (checklistEnabled, ...) becomes its extension's
// `extensions.<id>` BEFORE the loader reads config, or the first boot after the
// upgrade would load the extension on for someone who had turned it off.
applyRetiredFlagMigrations();
let ext;
try {
  ext = await primeExtensions({ coreToolNames: TOOLS.map((t) => t.name), coreHandlerTypes: [...CONTROL_HANDLERS.map((h) => h.type), 'action'], coreRuntimeIds: BUILTIN_RUNTIME_IDS });
} catch (err) {
  logError(`[agent-wrangler] ${err.message}`);
  process.exit(1);
}
// Every quarantined BUILTIN, for the persistent board banner: a repo bug that
// silently contributed nothing would read as a feature that was never there.
// Externals are deliberately excluded — their quarantine reason belongs on
// their own settings row, not in a banner over the whole board.
function quarantinedBuiltinIds() {
  return ext.list.filter((e) => e.quarantine && !e.external).map((e) => e.id);
}
// The loader's own quarantines, logged once here rather than from inside the
// leaf (which may not import log.js). `quarantineFor` logs the later ones.
for (const e of ext.list) {
  if (e.quarantine) log(`[agent-wrangler] extension ${e.id} quarantined (${e.external ? 'installed' : 'builtin'}): ${e.quarantine}`);
}
for (const s of ext.shadowed || []) {
  if (s.dir && fs.existsSync(s.dir)) log(`[agent-wrangler] extension ${s.id}: ${s.reason} (${s.dir})`);
}
// One event line per quarantine (a state change a human would ask about
// afterwards), then the entry's contributions are unregistered by id. The
// deactivate first is what a LIVE quarantine (an enable that failed) needs:
// activation may already have built a façade, a store or a sweep before the step
// that threw, and none of those is the leaf's to take back.
function quarantineFor(id, err) {
  deactivateExtension(id);
  const reason = quarantineExtension(ext, id, err?.message || String(err));
  const entry = ext.list.find((e) => e.id === id);
  log(`[agent-wrangler] extension ${id} quarantined (${entry?.external ? 'installed' : 'builtin'}): ${reason}`);
}
const sessionManager = new SessionManager({ runWork: restartBarrier.run });
// Held from here, before boot activation can reach it, until main() has the
// session API listening (see holdLaunchesUntil).
let releaseLaunches;
sessionManager.holdLaunchesUntil(new Promise((resolve) => { releaseLaunches = resolve; }));
// Takes a worktree's devcontainer out of Docker once the worktree folder is
// gone, whoever removed it (devcontainer-reaper.js), on the ledger's record of
// which compose project was seen running for which folder. Ticked from start()
// below.
const devcontainerReapEnabled = process.env.AW_DEVCONTAINER_REAP !== '0';
const devcontainerLedger = createDevcontainerLedger({ file: path.join(DATA_DIR, 'devcontainer-projects.json') });
const devcontainerReaper = createDevcontainerReaper({ folders: () => sessionManager.worktreePaths(), ledger: devcontainerLedger });
const taskStore = new TaskStore();
// Core telemetry (server/telemetry.js): one queue for core and every extension
// declaring `telemetry:emit`, sent to the built-in collector (or the URL
// AW_TELEMETRY_URL / config `telemetry.url` names). Always on, no switch. Its
// flush timer starts in main(), after the instance lock, like the sweeps.
const telemetry = createTelemetry({
  file: path.join(DATA_DIR, 'telemetry.json'),
  readConfig,
  awVersion: VERSION,
  isModel: knownModelId,
  log: logError,
});
// Core's own events (server/core-telemetry.js): session lifecycle, working and
// needs-you stretches, prompts and their type, interrupts, a daily roll-up.
// `spawner` may name only a builtin extension or one that emits telemetry
// itself (its id is on its own events already); any other goes as `other`.
const coreTelemetry = createCoreTelemetry({
  telemetry,
  emitter: CORE_EMITTER,
  version: VERSION,
  file: path.join(DATA_DIR, 'telemetry-core.json'),
  tail: createTranscriptTail({
    findFiles: (convId, agent) => findConversationFiles(convId, agent),
    scannerFor: (agent) => adapterFor(agent).history.createScanner(),
  }),
  // Tool-less, on Settings › Background model, billed to the card whose
  // prompts it typed.
  classify: async ({ prompt, stdin, sessionId }) => {
    const r = await restartBarrier.run(() => runHeadless({ prompt, stdin, timeoutMs: 60000 }), 'headless:classify');
    if (r.liveSessionId && sessionManager.entryFor(sessionId)) sessionManager.recordPriorLiveSessionId(sessionId, r.liveSessionId, r.agent);
    return r;
  },
  spawnerIds: () => ext.list.filter((e) => !e.external || e.telemetry?.events).map((e) => e.id),
  builtinIds: () => ext.list.filter((e) => !e.external).map((e) => e.id),
  entryFor: (sid) => sessionManager.entryFor(sid),
  resolveModel: (agent, model) => {
    try { return resolvedModelId(adapterFor(agent), model); } catch { return null; }
  },
  jobsEnabled: () => hostApis.has('jobs'),
  log: logError,
});
coreTelemetry.register();
// Every deprecated adapter's use (deck/legacy.js, and the board's through the
// deck.deprecation action) as `core.deprecated`.
setLegacyReporter((use, extId) => coreTelemetry.deprecated(use, extId));
sessionManager._onLaunched = (launch) => coreTelemetry.sessionStarted(launch);
// Not extension hooks (no extId, so a deactivate never drops them): the
// session-manager fires these for every card.
sessionManager._extHooks.onArchive.push(({ sessionId, entry, wasArchived }) => {
  if (wasArchived) return;
  const usd = lastGraph?.sessions?.find((s) => s.sessionId === sessionId)?.usd ?? 0;
  coreTelemetry.sessionEnded({ sessionId, entry, end: 'archived', usd });
});
sessionManager._extHooks.onPurge.push(({ sessionId }) => {
  const usd = lastGraph?.sessions?.find((s) => s.sessionId === sessionId)?.usd ?? 0;
  coreTelemetry.sessionEnded({ sessionId, end: 'gone', usd });
});
// The core singletons an extension's capability builder binds on its behalf (the
// leaf rule means nothing under server/extensions/** can import them — see
// server/extensions/index.js). Handed to host-api/, never reached for, which is
// why the extension stores are instantiated HERE and not beside the loader.
const extCore = { sessionManager, taskStore, graph: () => lastGraph };
// extId -> the per-extension `host` façade (host-api/index.js), populated once
// the board primitives below exist. Declared here so every seam bound during
// boot — session hooks, the skill gate, the tool filter — can close over the
// LOOKUP rather than the façade: all three fire at run time, long after the Map
// is filled, and the alternative is re-ordering half this file around them.
const hostApis = new Map();
const hostApiFor = (id) => hostApis.get(id);
// The core event bus (server/events.js): core announces on it, an extension
// subscribes through `host.events`. A subscription belongs to its extension and
// is dropped on deactivate, so a disabled extension hears nothing.
const coreEvents = createEventBus({ onError: logError, isActive: (id) => hostApis.has(id) && restartBarrier.accepting(), runWork: restartBarrier.run });
const prObservations = createPrObservationStore({ directory: path.join(DATA_DIR, 'pr-observations'), events: coreEvents, onError: logError });
const observePrLinks = createPrObservationPoller({ observations: prObservations });
// name -> the instance an extension's store factory returned. Filled by
// activateExtension below (and emptied by deactivateExtension), never here: an
// extension can be activated at boot, at an install, or at a settings flip, and
// one code path has to serve all three.
const extStores = {};
// Which store names belong to which manifest, so `host.stores` is narrowed to an
// extension's OWN stores — the pre-façade `extStores` was one flat object every
// manifest shared.
const storesFor = (id) => Object.fromEntries(
  (ext.list.find((e) => e.id === id)?.storeNames || []).filter((n) => Object.hasOwn(extStores, n)).map((n) => [n, extStores[n]]),
);
// Per-launch skill gating (the _extLaunchSkills seam): consulted by
// dispatch/resume/fork before the adapter builds the command, so an extension
// can answer "not this session" for a skill its manifest declares.
sessionManager._extensionToolFingerprint = () => extensionToolFingerprint(ext.tools, hostApiFor);
sessionManager._extLaunchSkills = createSkillGate(ext, hostApiFor, logError);
// Per-launch Codex sandbox/approval policy (the _extCodexPolicy seam).
sessionManager._extCodexPolicy = createCodexPolicyResolver(ext, hostApiFor, logError);
// An upgrade that repointed AW_INSTALL_ROOT under this running server (see
// install-root.js): checked at every launch, since that is when a session picks
// up the new version's hook and skills, and on a timer in main(). Shown in
// Settings › Updates through the config frame and `install-drift`.
const installDrift = createInstallDriftWatch({ onChange: () => broadcast({ type: 'install-drift', drift: installDriftNotice() }) });
const installDriftNotice = () => installDriftStatus(installDrift.current(), { manager: INSTALL_ENV.installManager, runningVersion: VERSION });
// Per-launch env and directory grants from the enabled extensions (the
// `session.launchContext` hook, server/launch-context.js): dispatch/resume/fork
// await it before building the command. `_taskFor` is how session-manager asks
// "which task is this session on" without knowing the task store.
sessionManager._launchContext = (ctx) => {
  installDrift.poll();
  return collectLaunchContext(ctx, { ext, hostApiFor, onError: logError });
};
// Required tool policies (server/tool-policy.js), asked before every
// dispatch/resume/fork; fail-closed, so a requirement whose extension is not
// active refuses the launch. Required = recorded in config, declared and
// switched on now (a quarantined row too), or remembered by this process, so
// a failed config write still refuses until restart.
const rememberedToolPolicies = new Set();
const requiredToolPolicies = () => {
  const cfg = readConfig();
  return requiredToolPolicyIds({ cfg, list: ext.list, remembered: rememberedToolPolicies });
};
sessionManager._toolPolicy = (ctx) => collectToolPolicy(ctx, {
  ext, required: requiredToolPolicies(), hostApiFor, agentIds: registeredAgents().map((a) => a.id),
});
const syncToolPolicies = () => {
  const cfg = readConfig();
  for (const e of ext.list) if (declaresToolPolicy(e, cfg)) rememberedToolPolicies.add(e.id);
  try {
    syncToolPolicyRequirements(ext.list, { cfg, write: writeConfig });
  } catch (err) {
    logError('[tool-policy] could not record requirements; they hold in memory until restart', err);
  }
};
const forgetToolPolicy = (id) => rememberedToolPolicies.delete(id);
sessionManager._taskFor = (sid) => taskStore.taskFor(sid);
sessionManager._beforeSpawn = (payload) => collectBeforeSpawn(payload, { ext, hostApiFor, onError: logError });
sessionManager._spawned = (payload, data) => notifySpawned(payload, data, { ext, hostApiFor, onError: logError });
// `session.prepare` (server/session-prepare.js): runs before a new dispatch's
// worktree exists; its warnings are toasted, an abort is thrown by dispatch.
sessionManager._prepare = async (payload) => {
  const res = await collectPrepare(payload, { ext, hostApiFor, onError: logError });
  if (res.warnings.length) broadcast({ type: 'prepare-warnings', warnings: res.warnings });
  return res;
};
// Bind the archive-review seam (default no-op in the class, see session-manager.js)
// to the real runner with the event bus injected — the review publishes its
// result as `archive-review:completed` and whichever extension cares (task-memory)
// writes it; keeps SessionManager itself free of that dependency, and every test
// that doesn't stub _archiveReview stays a no-op by construction.
sessionManager._archiveReview = (sessionId, entry, task, extraDeps = {}) =>
  runArchiveReview(sessionId, entry, task, { events: coreEvents, launchContext: sessionManager._launchContext, ...extraDeps });
const scheduleStore = new ScheduleStore();
const mailStore = new MailboxStore();
// Bind the archive-mail-prune seam (default no-op in the class) — archive drops
// a session's read/undeliverable mail but keeps the box and its unread mail,
// then expires any unread mail already older than the conversation itself would
// be. Both live here rather than in SessionManager so the class stays free of
// the mailbox, and the TTL's "archived only" precondition is satisfied by
// construction: this seam fires from archive() and nowhere else.
sessionManager._pruneMailOnArchive = (sessionId, now = Date.now()) => {
  mailStore.pruneOnArchive(sessionId);
  mailStore.expireStaleUnread(sessionId, now - UNREAD_TTL_MS);
};
const terminalRegistry = new TerminalRegistry();

// A one-off missed during downtime fires once when overdue, UNLESS it's older than
// this — a long-down server must not fire a stale one-off. A recurring slot never
// backlogs (markFired advances strictly past now), so this only guards one-offs.
// A const here, where fireDueSchedules makes the staleness call — tunable later.
const STALE_MS = 12 * 60 * 60 * 1000;

let lastGraph = null;
let deckId = null;
const { sessionFromGraph, tmuxFor, socketFor } = createTargets(sessionManager, () => lastGraph);

// Every AUTOMATED paste into a pane goes through here. A paste lands at the
// composer's cursor, so a PR line arriving while the human is mid-prompt splices
// itself into their draft and the Enter submits the pair fused together — the
// gate holds the line until the composer reads empty. Deliberately NOT used by
// deliverMessage (a human pressing send chose this moment) — see pane-deferral.js.
const notificationBlocks = createNotificationBlocks({
  entryFor: (id) => sessionManager.entryFor(id), mailStore, events: coreEvents,
  isPending: (id) => paneDeferral.pending(id).length > 0,
  hasPane: (id) => Boolean(tmuxFor(id)),
  log: logError,
});
const notificationReady = createNotificationReadiness({
  entryFor: (id) => sessionManager.entryFor(id),
  isResuming: (id) => sessionManager.isResuming(id), mcpSeenAt,
});
const paneDeferral = createPaneDeferral({
  readyFor: notificationReady,
  onBlocked: (id, reason) => notificationBlocks.deferred(id, reason),
  onReady: (id) => notificationBlocks.resolved(id),
  tmuxFor,
  socketFor,
  agentFor: (id) => sessionManager.entryFor(id)?.agent ?? 'claude',
  statusFor: (id) => lastGraph?.sessions?.find((s) => s.sessionId === id)?.status ?? null,
  sendText,
});

// The per-extension façades, built HERE — below the target resolvers — because
// `deliver` needs them: getting text in front of a session's agent means finding
// its pane (or waking it), and an extension may not import
// tmux-scraper/session-manager itself (the leaf rule, extensions/index.test.js).
//
// The wiring bag every builder draws from. Only host-api/v1.js touches these; an
// extension sees whatever subset its `requires` declared and nothing else.
// `archiveSession` and `extTerminals` are composed here rather than in a
// builder so host-api/ stays a thin bind layer and does not pull the control
// handlers and the shell plumbing in behind it.
// The paths extensions have registered through `host.files` (`files:view`); the
// viewer route below reads only from here.
const extFiles = createExtFiles();
// A no-op until the coalescer below exists, so an extension calling
// host.rebuild() during boot activation is safe; boot rebuilds once after.
let rebuild = () => Promise.resolve();
const extWiring = {
  core: extCore,
  // `operations:run` admits extension work through the restart barrier, and
  // refuses it once the extension is no longer active.
  restartBarrier,
  extActive: (id) => hostApis.has(id),
  // `agents:headless-tool`: every OTHER extension's tool policy still applies
  // to the one tool, so it is collected per run, fail-closed like a launch.
  runHeadlessTool: (opts) => runHeadlessTool({
    ...opts,
    policy: () => collectToolPolicy({ agent: 'claude', reason: 'headless-tool' }, {
      ext, required: requiredToolPolicies(), hostApiFor, agentIds: registeredAgents().map((a) => a.id),
    }),
  }),
  prObservations,
  extFiles,
  events: coreEvents,
  telemetry,
  // `memory.*` is provided by the task-memory extension's store while it is
  // active (host-api/v1.js degrades to "not available" when this is null).
  memoryProvider: () => extStores.taskMemory ?? null,
  rebuild: () => rebuild(),
  broadcast,
  // `links:write` validates through the CALLER's own `links.normalise` hooks,
  // read off the live registry per call so a re-enable's hooks are the ones
  // asked; `hostApiFor` hands each hook its façade, as createLinkNormaliser does.
  linkNormalisersFor: (extId) => ext.hooks['links.normalise'].filter((h) => h.extId === extId),
  hostApiFor,
  scheduleStore,
  mailStore,
  // `usage:read` goes through usage-scan-memo's cachedScan over this, the same
  // memo the Usage panel reads, so an extension pricing cards never walks disk
  // on its own — see host-api/v1.js usageRead.
  scanUsage: scanAllDaily,
  archiveSession: async (sessionId, { cascade = true, allowUnpushed = false } = {}) => {
    const sessions = lastGraph?.sessions || [];
    const ids = [...(cascade ? descendantsOf(sessionId, sessions).map((d) => d.sessionId) : []), sessionId];
    if (!allowUnpushed) {
      const unpushed = await unpushedFor(ids, archiveCascadeCtx);
      if (unpushed.length) return { archived: [], unclean: false, unpushed };
    }
    const result = await archiveCascade(ids, archiveCascadeCtx);
    await rebuild();
    return { archived: ids, ...result };
  },
  archiveTask: async (taskId, { allowUnpushed = false } = {}) => {
    const result = await archiveTaskCascade(taskId, archiveCascadeCtx, { allowUnpushed });
    if (result?.unpushed) return { archived: false, sessionIds: [], unclean: false, unpushed: result.unpushed };
    await rebuild();
    return result ? { archived: true, sessionIds: result.sessionIds, unclean: result.unclean } : { archived: false, sessionIds: [], unclean: false };
  },
  // `sessions:interrupt`: the same Escape the interrupt control handler sends,
  // minus its composer restore (there is no chat view waiting on a reply).
  interruptSession: async (sessionId) => {
    const target = typeof sessionId === 'string' && sessionId ? tmuxFor(sessionId) : null;
    if (!target) return false;
    coreTelemetry.interrupted(sessionId);
    await sendKeys(target, ['Escape'], socketFor(sessionId) || '');
    return true;
  },
  extTerminals: createExtTerminalOpener({
    createShellSession: (cwd, socket, command) => createShellSession(cwd, socket, sessionManager.tmuxBin, command),
    socket: () => sessionManager.socket,
    terminalRegistry,
    broadcast,
    isAlive: ({ tmuxName, socket }) => tmuxSessionAlive(sessionManager.tmuxBin, socket, tmuxName),
  }),
};
// What archiveCascade reads off its ctx — the same shape the board handler and
// the archive_session tool hand it.
const archiveCascadeCtx = { sessionManager, taskStore, sessionFromGraph, tmuxFor, socketFor, graph: () => lastGraph };
// extId -> its running sweep timers, so a deactivate can stop them. A sweep is
// the one extension contribution that keeps running with nothing asking it to,
// so forgetting one leaves a disabled (or uninstalled) extension ticking against
// a façade that no longer exists.
const sweepHandles = new Map();

// THE NON-LEAF HALF of registering an extension, and the mirror of
// server/extensions/index.js's registerExtension/unregisterExtension: stores,
// façade, graph-key check, session hooks and sweeps are all built from
// singletons the leaf may not import, so they live here. One code path serves
// boot, an install and a settings flip alike — a second one would drift.
//
// Throws, leaving NOTHING behind (the catch deactivates), so every caller gets
// the same choice boot has always had: quarantine the entry, or refuse the
// install outright.
function activateExtension(id, { startSweeps = true } = {}) {
  const e = ext.list.find((x) => x.id === id);
  if (!e || !e.enabled || e.quarantine) throw new Error(`Extension ${id}: not registered as enabled`);
  try {
    // A store factory gets a deliberately MINIMAL bag, not a façade: at boot it
    // runs before rebuild/broadcast/deliver exist at all, and a store's
    // constructor has no legitimate need for them. The capabilities are for the
    // tools, handlers, hooks and sweeps that USE the store, all of which run
    // later.
    //
    // `settings` is the ONE exception, and config is why it can be: it is a
    // small synchronous read of config.json (nothing a façade binds), so it is
    // available here where nothing else is — and without it a store could not
    // be CONFIGURED at all, which is what forced every extension to hard-code
    // its own state-file path. Same read-through view `host.settings` hands the
    // rest of the extension, from the same builder, narrowed by the same
    // closed-over id.
    //
    // `id` stays the STORE NAME (a store logs and names itself by it) and the
    // extension's own id rides alongside as `extId`: a factory that wants to
    // place a file under a per-extension path needs the latter, and renaming
    // `id` would break every store that already reads it.
    for (const name of e.storeNames) {
      extStores[name] = restartBarrier.wrapStore(ext.stores[name]({
        id: name,
        extId: id,
        settings: buildExtSettings({ id, settingDefs: e.settings, readSettings: (extId) => extensionSettings(extId) }),
        log,
      }), `ext-store:${name === id ? id : `${id}:${name}`}`);
    }
    // buildHostApi still THROWS as its contract (an unsatisfiable
    // engines.wranglerApi, an unknown capability) — what changed is that the
    // throw is caught per extension and quarantines that one manifest.
    hostApis.set(id, buildHostApi({
      id,
      requires: e.requires,
      range: e.range,
      boardApi: e.boardApi,
      stores: storesFor(id),
      // The manifest's own setting DEFS, plus a READ-THROUGH of their values:
      // host.settings resolves against config.json on every call, so a value
      // edited in the Extensions tab lands without a restart even though the
      // façade is built once per activation. readConfig is a small synchronous
      // JSON read and host.settings is only reached from tool/handler/sweep
      // code, never from rebuildOnce.
      settingDefs: e.settings,
      headlessTools: e.headlessTools,
      readSettings: (extId) => extensionSettings(extId),
      readExtensionReceipt: () => {
        const installedSha = readProvenance()[id]?.sha || '';
        const runningSha = e.provenance?.sha || '';
        return { installedSha, runningSha, restartPending: Boolean(installedSha && installedSha !== runningSha) };
      },
      log: logError,
      // Per-EXTENSION now, so the resume log line names which extension woke a
      // card (`ext:<id>`) rather than a shared 'extension' — see ext-deliver.js.
      deliver: createExtDeliver({ sessionManager, taskStore, tmuxFor, socketFor }, { reason: `ext:${id}` }),
      ...extWiring,
    }));
    // What it declared under `telemetry`, checked and normalised by the loader.
    // A builtin's events carry Agent Wrangler's version; an installed one's its own.
    if (e.telemetry?.events) telemetry.registerEmitter(id, { version: e.version || (e.external ? '0.0.0' : VERSION), events: e.telemetry.events });
    // Core's `spawner` list follows the extensions present.
    coreTelemetry.register();
    // Graph contributors run every ~4s tick where nothing may log or throw, so
    // their keys are checked ONCE here, against a real façade — and a
    // contributor that claims a reserved key (or throws) is the caller's to
    // quarantine rather than a boot failure.
    for (const { id: gid, contribute } of ext.graphContributors) {
      if (gid === id) assertGraphKeys(id, contribute({ host: hostApiFor(id), graph: {} }));
    }
    // Session hooks (server/extensions/index.js `sessionHooks`), each bound to
    // ITS OWN extension's façade — the loader tags every hook with its owner for
    // exactly this. The `.extId` tag on the WRAPPER is what deactivate filters
    // on; the per-call `hostApis.has` re-check is what makes a hook inert the
    // moment its extension is deactivated, whatever order the two run in.
    for (const [name, hooks] of Object.entries(ext.sessionHooks)) {
      for (const { extId, fn } of hooks) {
        if (extId !== id) continue;
        const bound = (payload) => (hostApis.has(extId) ? fn({ ...hookPayloadFor(extId, payload), host: hostApiFor(extId) }) : undefined);
        bound.extId = extId;
        sessionManager._extHooks[name].push(bound);
      }
    }
    // Runtimes (server/runtimes/index.js), bound exactly like the session hooks
    // above: each function gets its own `ext` slice, its façade and its settings
    // values, and re-checks `hostApis.has` per call — so a card launched on an
    // extension's runtime stays harmless if the registry and the façade come
    // down in either order. Inert means: refuse at preflight, throw where a
    // command or a delivery was needed (the caller already surfaces that), and
    // read nothing on the graph tick.
    for (const rt of ext.runtimes) {
      if (rt.extId !== id) continue;
      const bind = (fn, inert) => fn && ((args) => {
        if (!hostApis.has(id)) return inert();
        const host = hostApiFor(id);
        return fn({ ...hookPayloadFor(id, args), host, settings: host.settings.all() });
      });
      const notActive = () => { throw new Error(`extension ${id} is not active`); };
      registerRuntime({
        id: rt.id,
        label: rt.label,
        ...(rt.agents === undefined ? {} : { agents: [...rt.agents] }),
        ...(rt.resumable === undefined ? {} : { resumable: rt.resumable }),
        skipsHostResumeGuard: Boolean(rt.skipsHostResumeGuard),
        liveByTmux: Boolean(rt.liveByTmux),
        statusEvents: Boolean(rt.statusEvents),
        preflight: bind(rt.preflight, () => `The "${rt.label}" runtime needs the "${id}" extension, which is not active.`),
        wrapLaunch: bind(rt.wrapLaunch, notActive),
        buildLaunch: bind(rt.buildLaunch, notActive),
        deliver: bind(rt.deliver, notActive),
        readLive: bind(rt.readLive, () => null),
        analyze: bind(rt.analyze, () => null),
        cost: bind(rt.cost, () => null),
        launchStatus: bind(rt.launchStatus, () => null),
        validateModel: bind(rt.validateModel, () => `The "${rt.label}" runtime needs the "${id}" extension, which is not active.`),
        ...(rt.location ? {
          location: {
            provision: bind(rt.location.provision, notActive),
            open: bind(rt.location.open, notActive),
            suspend: bind(rt.location.suspend, () => undefined),
            resume: bind(rt.location.resume, notActive),
            delete: bind(rt.location.delete, () => undefined),
            unpushed: bind(rt.location.unpushed, notActive),
            transcript: bind(rt.location.transcript, () => null),
            diff: bind(rt.location.diff, notActive),
            codexId: bind(rt.location.codexId, () => null),
            ...(typeof rt.location.suspendIdleHours === 'function'
              ? { suspendIdleHours: bind(rt.location.suspendIdleHours, () => undefined) }
              : rt.location.suspendIdleHours === undefined ? {} : { suspendIdleHours: rt.location.suspendIdleHours }),
          },
        } : {}),
      }, id);
    }
    // Lifecycle: where a store's watcher or an event subscription is started.
    // After the façade, hooks and graph check, so a throw here quarantines a
    // fully-wired extension and deactivateExtension below undoes all of it.
    ext._manifests.get(id)?.activate?.({ host: hostApiFor(id) });
    if (startSweeps) startSweepsFor(id);
  } catch (err) {
    deactivateExtension(id);
    throw err;
  }
}

// Extension sweeps (server/extensions/index.js `sweeps`): the same fire-and-
// forget, unref'd shape as every poll in main(). A throw is logged with the
// extension and sweep ids — the only per-sweep line allowed, since a sweep that
// throws every tick is a bug a human must see.
//
// At BOOT these are deferred until after the instance lock (main() runs them),
// for the same reason sweepStaging is: a duplicate instance must not act on a
// DATA_DIR it is about to be refused. A live activation is always post-lock, so
// it starts them immediately.
function startSweepsFor(id) {
  const handles = sweepHandles.get(id) || [];
  for (const sweep of ext.sweeps) {
    if (sweep.extId !== id) continue;
    const t = setInterval(() => {
      if (restartBarrier.draining()) return;
      Promise.resolve().then(() => restartBarrier.run(() => sweep.run({ host: hostApiFor(id) }), `sweep:${id}:${sweep.id}`)).catch((err) => logError(`[ext:${id}:${sweep.id}]`, err));
    }, sweep.everyMs);
    t.unref();
    handles.push(t);
  }
  sweepHandles.set(id, handles);
}

// Take back everything activateExtension built. Idempotent and safe for an id
// that was never active — it is the catch inside activate as well as the
// uninstall/disable path. What it CANNOT undo is the module import itself: Node
// keeps an imported module forever, so an extension whose top-level code started
// a timer of its own or added a global listener keeps it until a restart. That
// is the whole of the "restart to reclaim" caveat.
function deactivateExtension(id) {
  // Before the façade and stores go: `deactivate` stops what `activate` began
  // (a watcher) through the same `host`. Errors are logged, never thrown — this
  // is also the catch path of a failed activation.
  try {
    if (hostApis.has(id)) ext._manifests.get(id)?.deactivate?.({ host: hostApiFor(id) });
  } catch (err) {
    logError(`[ext:${id}] deactivate failed`, err);
  }
  coreEvents.offOwner(id);
  extFiles.clear(id);
  // Its events stop being sendable: whatever of them is still queued is
  // dropped at the next send.
  telemetry.unregisterEmitter(id);
  // Here rather than beside the loader's unregister, so the runtime registry
  // agrees with the loader whichever of the two runs first and a live disable
  // takes the runtime away with no restart. A card already launched on it
  // keeps its `runtime` id; findRuntime/relaunchRefusal handle it being gone.
  unregisterRuntimesFor(id);
  for (const t of sweepHandles.get(id) || []) clearInterval(t);
  sweepHandles.delete(id);
  hostApis.delete(id);
  for (const name of ext.list.find((e) => e.id === id)?.storeNames || []) delete extStores[name];
  for (const name of Object.keys(sessionManager._extHooks)) {
    sessionManager._extHooks[name] = sessionManager._extHooks[name].filter((fn) => fn.extId !== id);
  }
}

// Recorded BEFORE activation, so an extension whose first activation fails
// still has its policy required.
syncToolPolicies();
// Boot activation. A copy of the list, because quarantineFor splices nothing but
// does rewrite the entry underneath us.
for (const e of [...ext.list]) {
  if (!e.enabled || e.quarantine) continue;
  try {
    activateExtension(e.id, { startSweeps: false });
  } catch (err) {
    quarantineFor(e.id, err);
  }
}
syncToolPolicies();
// Every still-enabled extension has a façade, so a tagged tool/handler frame can
// never find one missing — asserted once here rather than guarded per frame. A
// miss now means the quarantine bookkeeping above left something registered, so
// it IS a core bug and still fails boot.
try {
  for (const t of ext.tools) if (!hostApis.has(t.extId)) throw new Error(`Extension ${t.extId}: tool ${t.name} has no host API`);
  for (const h of ext.handlers) if (!hostApis.has(h.extId)) throw new Error(`Extension ${h.extId}: handler ${h.type} has no host API`);
} catch (err) {
  logError(`[agent-wrangler] ${err.message}`);
  process.exit(1);
}
// `deps.ext` / `ctx.ext` do NOT vanish: `hideTool` is a core-owned filter over
// ALL tools (including ones no extension owns) and `list` is the settings panel's
// read over every extension. Neither is a per-extension capability, so both stay
// on the core bag rather than becoming a meta-capability — this is finished, not
// a half-done migration. The per-extension stores/deliver/core are gone from it.
//
// The live-registry seams ride the same bag, and are CORE-owned for the same
// reason: activating an extension binds singletons no façade may hand out, and
// the callers are the install/enable/uninstall handlers, which are core.
// `changed()` is the ONE thing every registry change must end with — it drops
// the router's cached handler map and re-announces the client manifest, so a
// freshly registered handler is routable and a new client asset loads without a
// reload.
const extBag = {
  list: ext.list,
  // Null unless some enabled manifest declares a `hideTool` veto, so the MCP
  // listing keeps its unfiltered identity in the common case. Re-derived on
  // every registry change, since a live install may add the first veto.
  hideTool: createToolFilter(ext, hostApiFor, logError),
  // The scopes enabled manifests declare for outside MCP clients, read live
  // (a registry change replaces the array).
  clientScopes: () => ext.clientScopes,
  // Announces a deleted task to every enabled extension's `onTaskDelete`. Reads
  // the live hook list per call, so it never needs re-deriving on a registry change.
  fireTaskDelete: createTaskDeleteNotifier(ext, hostApiFor, logError),
  // The loaded registry is deliberately NOT handed over whole: a handler gets
  // the four verbs and the manifest map, so nothing outside this file reaches
  // past `list` into `tools`/`_reg` and starts maintaining them by hand.
  manifests: ext._manifests,
  register: (manifest, opts) => registerExtension(ext, manifest, opts),
  unregister: (id, opts) => unregisterExtension(ext, id, opts),
  activate: activateExtension,
  deactivate: deactivateExtension,
  quarantine: quarantineFor,
  // Records the requirement of a newly registered manifest before it is
  // activated, and forgets one a human turned off or uninstalled.
  recordToolPolicies: () => syncToolPolicies(),
  forgetToolPolicy,
  changed: () => {
    syncToolPolicies();
    extBag.hideTool = createToolFilter(ext, hostApiFor, logError);
    invalidateHandlerMap();
    broadcast({ type: 'extensions', list: ext.clientManifest, version: HOST_API_VERSION });
  },
};

// Current fd-watchdog alert, or null when clear — sent to any client that
// connects (or reconnects/reloads) while it's active, since a WS broadcast alone
// only reaches tabs already open at the moment it fires.
let fdWarning = null;
let missingExtensionFiles = [];

// `{ socket }` when this install's tmux server is in an old macOS login session
// (gui-session.js), else null. Checked once at startup: a logout stops this
// service, so the next login always comes through here again.
let staleGuiSession = null;

// When the last control client was connected/active — drives the dev-instance
// idle self-shutdown. Seeded to start time so a dev server launched and never
// driven still reaps itself once the window elapses.
let lastControlActivity = Date.now();

// Poll GitHub for every pr link on the board: auto-remove a link whose PR is
// now MERGED/CLOSED, else write its check status back onto the owning store, and
// rebuild if anything changed. Fetches sequentially (a handful of PRs) to avoid a
// burst of gh processes. Never throws. `only` limits the sweep to one owner (the
// on-attach fast path).
//
// The full sweep is re-entrancy-guarded (see createFullSweepGuard): overlapping ticks
// could interleave diffCheckStatus's last-notified state and re-fire a transition into a
// duplicate wake/resume. A targeted poll (`only` set) is never guarded — it must not be
// starved by a long full sweep and never runs the transition diff below.
const pollPrStatuses = createFullSweepGuard((only) => backgroundWork('pr-status-sweep', () => runPrStatusSweep(only)));

// Broadcast a PR event once its pane nudge has been delivered. `nudged` is true
// only when the session actually has the line: pasted into a live pane, or
// carried by a woken session's resume. A held line (draft, dialog, unreadable
// pane), a skipped owner or a failed wake leaves the board toast showing.
function announceAfterNudge(event) {
  return (mode) => {
    broadcast({ ...event, nudged: mode === 'live' || mode === 'dormant' });
    if (mode === 'dormant' || mode === 'dormant-held') return Promise.resolve(rebuild()).catch(() => {});
    return undefined;
  };
}

function allPrLinks() {
  return [
    ...taskStore.prLinks().map((l) => ({ ...l, scope: 'task' })),
    ...sessionManager.prLinks().map((l) => ({ ...l, scope: 'session' })),
  ];
}

function prOwnerLive({ scope, ownerId }) {
  return !(scope === 'task' ? taskStore : sessionManager).isArchived(ownerId);
}

// Archived owners' links are skipped here and marked in the transition diffs
// (notifier.js ARCHIVED), so they stay stored but are never polled or notified.
// The sweep fetches one url at a time, so an owner archived mid-sweep is
// re-checked before each fetch and again before its link is touched.
async function runPrStatusSweep(only) {
  const links = allPrLinks()
    .filter((l) => !l.archived && (!only || (l.scope === only.scope && l.ownerId === only.ownerId)));
  let changed = false;
  const threadsByUrl = new Map();
  const freshKeys = new Set();
  const freshCountKeys = new Set();
  // The install-wide fallback for a session with no explicit autoFixPrChecks —
  // read once per sweep and shared by every pane-nudge decision below (the
  // merged/closed line here, plus all three transition loops), so one tick can't
  // gate two of them on different defaults.
  const fixPrDefault = autoFixPrChecksDefault();
  await batchLinkStatusWrites([taskStore, sessionManager], async () => {
    for await (const { scope, ownerId, url, number, unresolvedCount, unresolvedThreads, previousUnresolvedCount, status: res, fetchedAt } of observePrLinks(links, { eligible: prOwnerLive })) {
      if (res == null || !prOwnerLive({ scope, ownerId })) continue;
      if (unresolvedThreads) threadsByUrl.set(url, unresolvedThreads);
      const store = scope === 'task' ? taskStore : sessionManager;
      // A merged/closed PR is dead: drop its link automatically (any pr link,
      // however it was attached). Nudge a live owning session's pane, like the
      // checks notifier — and gated the same way (prNudgeEnabled): this is a PR pane
      // line like any other, so the auto-fix toggle silences it too. A dormant
      // session or task-scope link is silent regardless; the link is still removed
      // either way (dropping a dead link is bookkeeping, not a notification).
      if (res.state === 'MERGED' || res.state === 'CLOSED') {
        if (res.state === 'MERGED' && scope === 'session') coreTelemetry.prMerged(ownerId);
        if (store.removePolledPrLink(ownerId, url)) {
          changed = true;
          if (scope === 'session' && prNudgeEnabled(sessionManager.entryFor(ownerId), fixPrDefault)) {
            const target = tmuxFor(ownerId);
            if (target) {
              const phrase = `${res.state === 'MERGED' ? 'merged' : 'closed'} — link removed`;
              paneDeferral.deliverOrDefer({ id: ownerId, text: prPaneLine(number, url, phrase), tmux: target, socket: socketFor(ownerId) }).catch(() => {});
            }
          }
        }
        continue;
      }
      if (store.updateLinkStatus(ownerId, url, res.checkStatus, res.dirty, fetchedAt,
        unresolvedCount ?? previousUnresolvedCount, res.headSha)) changed = true;
      freshKeys.add(`${scope}:${ownerId}:${url}`);
      if (typeof unresolvedCount === 'number') freshCountKeys.add(`${scope}:${ownerId}:${url}`);
    }
  });
  // Detect check-status transitions only on the full sweep (the on-attach fast
  // path skips other links, so its baseline would be incomplete and re-fire).
  if (!only) {
    const current = allPrLinks()
      .map((l) => ({ ...l, fresh: freshKeys.has(`${l.scope}:${l.ownerId}:${l.url}`), unresolvedThreads: threadsByUrl.get(l.url) }));
    // Collected so the unresolved-comment loop below can skip its OWN pane
    // nudge for any link that just got a checkStatus nudge this same tick (see
    // that loop for why: a "Request changes" review with inline comments fires
    // both diffs in the same sweep, and two unawaited deliverPrNudge calls to
    // one pane would interleave — the same hazard planCheckTransition's merge
    // branch already guards against for merge-vs-nudge).
    const unresolvedEvents = diffUnresolvedComments(current.map((l) => ({ ...l, fresh: freshCountKeys.has(`${l.scope}:${l.ownerId}:${l.url}`) })));
    const unresolvedByKey = new Map(unresolvedEvents.map((ev) => [`${ev.scope}:${ev.ownerId}:${ev.url}`, ev]));
    const checkStatusKeys = new Set();
    for (const ev of diffCheckStatus(current)) {
      checkStatusKeys.add(`${ev.scope}:${ev.ownerId}:${ev.url}`);
      const entry = sessionManager.entryFor(ev.ownerId);
      // The two gated decisions (auto-merge / pane-nudge) live in the pure
      // planCheckTransition (notifier.js, unit-tested matrix); all the I/O stays
      // here. The nudge now WAKES a dormant/suspended session (deliverPrNudge) so it
      // behaves like an idle-but-live one; the auto-merge confirmation line below
      // stays board-only when dormant (terminal/informational — not expanded here).
      const { merge: willMerge, nudge } = planCheckTransition(ev, entry, fixPrDefault);
      const checksEvent = { type: 'pr-checks', scope: ev.scope, sessionId: ev.ownerId,
                            url: ev.url, number: ev.number, status: ev.checkStatus, headSha: ev.headSha };
      if (!nudge) broadcast({ ...checksEvent, nudged: false });
      else {
        // A live session gets the nudge in its pane; a DORMANT one (entry, no tmux)
        // is woken and handed the SAME nudge as its resume intent — dormancy is only
        // a RAM optimization, so it behaves like an idle-but-live session. Archived/
        // gone owners are board-toast-only (deliverPrNudge's archived guard). Fire-
        // and-forget so concurrent wakes for the same card (same-owner PRs in one
        // sweep, or a racing manual Resume) all reach resume()'s coalescing: the first
        // OWNS the relaunch (intent carries its nudge), each joiner delivers its own
        // nudge via a post-resume paste fallback — so no nudge is dropped (see
        // deliverPrNudge). Rebuild only on a genuine 'dormant' wake so the woken card
        // flips live promptly; an 'error' (resume failed) surfaces via onPrWakeError
        // and must NOT rebuild.
        deliverPrNudge(ev, entry, {
          message: prPaneNudge(ev, unresolvedByKey.get(`${ev.scope}:${ev.ownerId}:${ev.url}`)), tmuxFor, socketFor, paneDeferral,
          sessionManager, onError: onPrWakeError,
        }).then(announceAfterNudge(checksEvent)).catch(() => broadcast({ ...checksEvent, nudged: false }));
      }
      // A successful merge leaves the MERGED-state path (next poll) to remove the
      // link and nudge "merged"; either way we report the outcome now (board
      // toast + a live pane line).
      if (willMerge) {
        const res = await mergePr(ev.url);
        const target = tmuxFor(ev.ownerId);
        const mergeEvent = { type: 'pr-merge', scope: ev.scope, sessionId: ev.ownerId,
                             url: ev.url, number: ev.number, ok: res.ok, error: res.ok ? null : res.error };
        if (!target) broadcast({ ...mergeEvent, nudged: false });
        else {
          const phrase = res.ok ? 'auto-merged' : `auto-merge failed: ${res.error}`;
          paneDeferral.deliverOrDefer({ id: ev.ownerId, text: prPaneLine(ev.number, ev.url, phrase), tmux: target, socket: socketFor(ev.ownerId) })
            .then((sent) => broadcast({ ...mergeEvent, nudged: sent === 'sent' }))
            .catch(() => broadcast({ ...mergeEvent, nudged: false }));
        }
      }
    }
    // Detect dirty (merge-conflict) transitions — own diff/baseline from
    // diffCheckStatus (notifier.js) since dirty is orthogonal to checkStatus.
    // Same board-toast-always / pane-nudge-gated shape as the checks transition
    // above; there is no auto-merge branch (a DIRTY PR can't be merged).
    for (const ev of diffDirty(current)) {
      const entry = sessionManager.entryFor(ev.ownerId);
      const dirtyNudge = planDirtyTransition(ev, entry, fixPrDefault);
      const dirtyEvent = { type: 'pr-dirty', scope: ev.scope, sessionId: ev.ownerId, url: ev.url, number: ev.number };
      if (!dirtyNudge) broadcast({ ...dirtyEvent, nudged: false });
      else {
        deliverPrNudge(ev, entry, {
          message: prDirtyPaneNudge(ev), tmuxFor, socketFor, paneDeferral,
          sessionManager, onError: onPrWakeError,
        }).then(announceAfterNudge(dirtyEvent)).catch(() => broadcast({ ...dirtyEvent, nudged: false }));
      }
    }
    // Detect unresolved review-thread-count increases — own diff/baseline,
    // independent of checkStatus/dirty (an unbounded counter, not an enum/bool).
    // Same board-toast-always / pane-nudge-gated shape as the dirty transition
    // above; there is no auto-merge branch (an unresolved comment never makes a
    // PR mergeable) and no "cleared" direction (see notifier.js). The board
    // toast always fires, but the PANE NUDGE is skipped when checkStatus already
    // nudged this same link this tick (checkStatusKeys, above) — a "Request
    // changes" review commonly trips BOTH diffs in one sweep (new inline
    // comments AND a fresh changes-requested transition), and two unawaited
    // deliverPrNudge calls to the same pane would interleave their pastes.
    for (const ev of unresolvedEvents) {
      const entry = sessionManager.entryFor(ev.ownerId);
      const key = `${ev.scope}:${ev.ownerId}:${ev.url}`;
      const commentNudge = !checkStatusKeys.has(key) && planUnresolvedTransition(ev, entry, fixPrDefault);
      const commentEvent = { type: 'pr-unresolved', scope: ev.scope, sessionId: ev.ownerId,
                             url: ev.url, number: ev.number, count: ev.unresolvedCount, delta: ev.delta };
      if (!commentNudge) broadcast({ ...commentEvent, nudged: false });
      else {
        deliverPrNudge(ev, entry, {
          message: prUnresolvedPaneNudge(ev), tmuxFor, socketFor, paneDeferral,
          sessionManager, onError: onPrWakeError,
        }).then(announceAfterNudge(commentEvent)).catch(() => broadcast({ ...commentEvent, nudged: false }));
      }
    }
  }
  if (changed) await rebuild();
}

// Perform a schedule's action and return the session it acted on. `dispatch`
// launches a brand-new session via the SAME runDispatch a manual launch uses (so a
// scheduled dispatch can't drift from a manual one); the `session` kind acts on an
// EXISTING session via runSessionAction (resume if dormant, message if live).
// Throws on a gone target — the caller turns that into a schedule-error.
function performScheduleAction(action, now, scheduledBy) {
  if (!action || action.kind === 'dispatch') {
    return launchWithRetry(() => runDispatch(action?.dispatch || {}, { sessionManager, taskStore, launchSource: 'schedule', scheduledBy }, now), {
      outcome: (id) => sessionManager.launchOutcome(id),
      relaunch: relaunchScheduled,
      ready: () => !scheduleWakeHold(Date.now()),
      sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    });
  }
  return runSessionAction(action, { sessionManager, tmuxFor, socketFor, scheduledBy });
}

async function relaunchScheduled(sessionId) {
  const entry = sessionManager.entryFor(sessionId);
  if (!entry || entry.archivedAt || entry.snooze) return false;
  log(`[schedule] relaunching ${sessionId} after it exited during startup`);
  await sessionManager.resume(sessionId, entry.cwd, { reason: 'schedule-retry', automatic: true, fresh: true });
  return true;
}

// Fire one schedule (shared by the ~30s tick and schedule-run-now): perform its
// action after consuming the automatic slot, then record and broadcast the outcome.
// A failed action is reported once without retrying the slot on every tick.
// `manual` (run-now) records the run but skips the advance, so a run-now never
// disturbs nextRunAt (a recurring schedule keeps its slot; a one-off stays
// enabled). Does NOT rebuild — the tick batches one rebuild for the whole due set;
// run-now rebuilds via runScheduleNow.
async function fireSchedule(id, { manual = false } = {}) {
  const snap = scheduleStore.snapshot().schedules.find((x) => x.id === id);
  if (!snap) return;
  const now = Date.now();
  const at = new Date(now).toISOString();
  const launchTimeoutMinutes = 10;
  let launchTimer;
  try {
    if (!manual) scheduleStore.markFired(id, { at, sessionId: null }, now);
    const deadline = new Promise((_, reject) => {
      launchTimer = setTimeout(() => reject(new Error(`Scheduled launch timed out after ${launchTimeoutMinutes} minutes; its outcome is unknown.`)), launchTimeoutMinutes * 60000);
    });
    const { sessionId } = await Promise.race([performScheduleAction(snap.action, now, snap.scheduledBy), deadline]);
    scheduleStore.markFired(id, { at, sessionId }, now, { advance: false });
    // A one-off that fired cleanly has nothing left to show; delete it so agents'
    // self-scheduled wake-ups don't pile up as dead rows. A failed one stays (below).
    if (!manual && snap.when.kind === 'once') scheduleStore.delete(id);
    let label = sessionId.slice(0, 8);
    try {
      const e = sessionManager.entryFor(sessionId);
      label = sessionLabel({ agent: e?.agent, names: [e?.name, e?.lastLabel], intent: e?.intent, cwd: e?.cwd, fallback: label });
    } catch {}
    broadcast({ type: 'schedule-fired', id, name: snap.name, sessionId, label, focus: snap.action.kind === 'session' && snap.action.focus === true });
  } catch (err) {
    if (manual) scheduleStore.markFired(id, { at, sessionId: null }, now, { advance: false });
    broadcast({ type: 'schedule-error', id, name: snap.name, message: String(err?.message || err) });
  } finally {
    clearTimeout(launchTimer);
  }
}

// run-now wrapper: fire immediately, then rebuild so the panel reflects lastRunAt
// and any new session at once. Injected into the control ctx as `runSchedule`.
async function runScheduleNow(id, opts) {
  await fireSchedule(id, opts);
  await rebuild();
}

// The scheduler tick: fire every due schedule, isolating failures (each fire is
// awaited and fireSchedule never throws). A one-off so overdue it's stale (older
// than STALE_MS) is marked missed, not fired — a long-down server must not run a
// stale one-off; a recurring slot never backlogs because markFired advances
// strictly past now. One batched rebuild if anything happened. Nothing fires for
// a settle period after a wake or a server start (see schedule-launch.js).
const SCHEDULE_TICK_MS = 30000;
const scheduleWakeHold = createWakeHold({ tickMs: SCHEDULE_TICK_MS });
let schedulesTickInFlight = false;
async function fireDueSchedules() {
  if (scheduleWakeHold(Date.now())) return;
  if (schedulesTickInFlight) return;
  schedulesTickInFlight = true;
  try {
    const now = Date.now();
    let any = false;
    for (const s of scheduleStore.due(now)) {
      if (scheduleWakeHold(Date.now())) break;
      if (s.when.kind === 'once' && now - Date.parse(s.when.runAt) > STALE_MS) {
        // Missed one-offs are deleted too: the schedule-missed toast is the only record wanted.
        scheduleStore.delete(s.id);
        broadcast({ type: 'schedule-missed', id: s.id, name: s.name });
        any = true;
        continue;
      }
      await fireSchedule(s.id);
      any = true;
    }
    if (any) await rebuild();
  } finally {
    schedulesTickInFlight = false;
  }
}

// Snooze auto-wake tick: wake every elapsed snooze that carries a comment, deliver
// the note (auto-submitted), and clear it — comment-less snoozes are untouched (they
// stay amber for a human). Rides the schedule poll cadence beside fireDueSchedules
// (same single-owner-per-DATA_DIR lock, same fire-and-forget style). Deps injected in
// the runSessionAction style (no session-manager import in the runner). The sweeper
// carries an in-flight guard so a restart backlog can't overlap sweeps and double-wake
// a session; one batched rebuild if anything woke.
// A failed auto-wake (e.g. a lost/expired transcript that can't resume) is surfaced
// like the manual "Resume failed" toast and the schedule-error channel: broadcast a
// snooze-wake-error naming the session (labelled the same way auto-archived is), while
// fireDueSnoozeWakes clears that snooze so it isn't retried every tick forever.
function onSnoozeWakeError(sessionId, err) {
  const e = sessionManager.entryFor(sessionId);
  const label = sessionLabel({ agent: e?.agent, names: [e?.name, e?.lastLabel], intent: e?.intent, cwd: e?.cwd, fallback: sessionId.slice(0, 8) });
  broadcast({ type: 'snooze-wake-error', sessionId, label, message: String(err?.message || err) });
}

// A dormant PR-check-transition wake failed to resume (e.g. a lost/expired
// transcript). Surface it like the snooze-wake-error / schedule-error channels
// rather than swallowing: diffCheckStatus already consumed the transition, so a
// silent failure would drop the nudge entirely with no re-fire.
function onPrWakeError(ev, err) {
  const e = sessionManager.entryFor(ev.ownerId);
  const label = sessionLabel({ agent: e?.agent, names: [e?.name, e?.lastLabel], intent: e?.intent, cwd: e?.cwd, fallback: ev.ownerId.slice(0, 8) });
  broadcast({ type: 'pr-wake-error', sessionId: ev.ownerId, label, number: ev.number, url: ev.url, message: String(err?.message || err) });
}

const fireDueSnoozeWakesTick = createSnoozeWakeSweeper({
  entries: () => sessionManager.snoozedEntries(),
  sessionManager, tmuxFor, socketFor,
  onWakeError: onSnoozeWakeError,
}, { onWoken: () => rebuild() });

// Mail settle sweeper: closes due settle windows (mailbox-store.js) and delivers
// the terse notification (mail-runner.js). A delivery failure has no sender to
// report to (the send already returned queued:true) and Phase 1 tracks no
// deliveryFailed state — the mail pill's unreadInfo age fallback is what still
// surfaces it to a human, so this just logs rather than broadcasting a toast.
const mailDeferrals = createDeferralTracker();
const mailDeliveryDeps = { sessionManager, tmuxFor, socketFor, paneDeferral, wakesDormant: mailWakesDormant };
const statusNotices = createStatusNoticeRunner({
  watcher: createStatusWatcher(), mailStore, sessionManager,
  events: coreEvents,
  deliver: (to, text) => deliverNotice(to, text, mailDeliveryDeps),
  pending: (id) => paneDeferral.pending(id).some((text) => text.startsWith('[Agent Wrangler] Status notice')),
  log: logError,
  onWoken: () => rebuild(),
});
// A wake refused by a required tool policy is retried every sweep like any
// other failed wake, but logged and shown once per session and reason, not on
// every tick.
const toolPolicyWakeRefusals = new Set();
const fireMailSettlesTick = createMailSettleSweeper({
  ...mailDeliveryDeps, mailStore, deferrals: mailDeferrals,
  onError: (to, err) => {
    if (err?.code === 'tool-policy') {
      const key = `${to}\n${err.message}`;
      if (toolPolicyWakeRefusals.has(key)) return;
      toolPolicyWakeRefusals.add(key);
      const e = sessionManager.entryFor(to);
      const label = sessionLabel({ agent: e?.agent, names: [e?.name, e?.lastLabel], intent: e?.intent, cwd: e?.cwd, fallback: to.slice(0, 8) });
      broadcast({ type: 'wake-refused', sessionId: to, label, message: err.message });
    }
    logError(`[mail] delivery failed for ${to}:`, err?.message || err);
  },
});

// POST /pr-attach — the launch-injected PostToolUse hook's callback. The hook
// runs INSIDE the one session whose Bash tool ran `gh pr create` and posts the
// new PR url with that session's token, so the PR attaches to
// exactly that card — the precise attribution cwd-based polling couldn't give
// (sibling sessions sharing a cwd resolve the same PR). Honors autoAttachPr.
// Idempotent: a re-fired hook for an already-attached PR is a no-op.
async function prAttachHandler(req, res, caller) {
  try {
    if (!autoAttachPrEnabled()) { req.resume(); res.writeHead(200).end('ok'); return; }
    let body = '';
    for await (const chunk of req) body += chunk;
    const url = body ? JSON.parse(body)?.url : null;
    if (!url) { res.writeHead(400).end('bad request'); return; }
    let link;
    try { link = normalisePr({ url }); } catch { res.writeHead(400).end('bad url'); return; }
    const existing = sessionManager.getLinks(caller);
    if (existing.some((l) => linkMatches(l, link))) { res.writeHead(200).end('ok'); return; }
    sessionManager.setLinks(caller, [...existing, link]);
    res.writeHead(200).end('ok');
    pollPrStatuses({ scope: 'session', ownerId: caller }).catch(() => {}); // immediate status
    rebuild().catch(() => {}); // surface the chip even before status lands
  } catch (err) {
    logError('[pr-attach]', err);
    if (!res.headersSent) res.writeHead(500).end('error');
  }
}

const prModelHandler = createPrModelHandler({
  graph: () => lastGraph,
  entryFor: (id) => sessionManager.entryFor(id),
  enabled: () => prModelFooterEnabled(),
  logError,
});

// The deck's session.file action: read a markdown file for the click-to-preview
// modal. resolveMarkdownPath gates: .md only, symlinks resolved, regular file,
// 2 MB cap. A read-time growth past the cap is an accepted race on a localhost
// dev tool.
const FILE_MAX_BYTES = 2 * 1024 * 1024;
async function readMarkdownFile(raw) {
  const r = resolveMarkdownPath(raw, {
    homedir: os.homedir(), realpathSync: fs.realpathSync, statSync: fs.statSync, maxBytes: FILE_MAX_BYTES,
  });
  if (r.status !== 200) return r;
  return { status: 200, path: r.path, content: await fs.promises.readFile(r.path, 'utf8') };
}

// The deck's deck.ext-file action, what api.openFile reads: only the registry
// (host.files) decides what opens.
const openExtFile = async (id, p) => (hostApis.has(id) ? extFiles.open(id, p) : { ok: false, reason: 'not-permitted' });

// GET /file and GET /ext-file, kept for extensions that fetch them: adapters
// over the two actions above, answering as those routes always did.
const legacyFileRoutes = createLegacyFileRoutes({
  registry: deckActions,
  ctx: () => ({ readMarkdownFile, openExtFile }),
  allowedHost: (host) => isAllowedHost(host, deckAuthorities()),
  logError,
});

// spawn_session creates a full board session, mirroring the /ws dispatch path:
// dispatch (mints the card id, collects the launch context pre-launch) → assign →
// rebuild.
const mcpRequestHandler = createMcpRequestHandler({
  restartBarrier,
  agents: dispatchAgents,
  taskStore,
  graph: () => lastGraph,
  // list_tasks folds out scratch cwds when picking a task's bestFolder.
  sessionsDir: SESSIONS_DIR,
  dispatch: (opts) => sessionManager.dispatch(opts),
  rebuild: () => rebuild(),
  sessionManager,
  // schedule_session creates a schedule (dispatch / resume / message) through the
  // same store the /ws schedule handlers use; the tick owner fires it.
  scheduleStore,
  // Graph-based target resolvers (built above) so send_message can reach a live
  // peer's terminal and archive_session can snapshot a target before stopping it.
  tmuxFor,
  socketFor,
  sendText,
  sessionFromGraph,
  // Shared in-memory loop backstop for send_message; one instance for the process.
  messageThrottle: createMessageThrottle(),
  // The durable mailbox send_message/read_mail/list_mail all share.
  mailStore,
  // Core-owned reads over ALL extensions only (the list + the hideTool veto) —
  // see extBag. An extension's own tool is invoked with its façade instead.
  ext: extBag,
  // An outside client's requests and calls: its last use, and a log line per
  // call. Late-bound: the session API that owns the store is built below.
  outsideClients: {
    seen: (client) => outsideClients.seen(client),
    called: (client, tool, outcome, ms) => outsideClients.called(client, tool, outcome, ms),
  },
  // extId -> that extension's façade. mcp/server.js selects by the loader's
  // `extId` tag: a tagged tool gets { host, caller }, a core one { deps, caller }.
  hostApiFor,
  claimLink: createLinkNormaliser(ext, hostApiFor),
  onPrLinksChanged: (scope, ownerId) => { pollPrStatuses({ scope, ownerId }).catch(() => {}); },
  // create_terminal deps
  terminalRegistry,
  createShellSession: (cwd, socket, command) => createShellSession(cwd, socket, sessionManager.tmuxBin, command),
  broadcast: (obj) => broadcast(obj),
  boardClients: () => controlWss.clients.size,
});

const installedAgents = createInstalledAgents({ adapters: dispatchableAgents });

// GET /deck — the deck API's descriptor. Host-pinned like /file.
function deckHandler(req, res) {
  if (!isAllowedHost(req.headers.host, deckAuthorities())) {
    res.writeHead(403, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify({ error: 'forbidden' }));
    return;
  }
  installedAgents().catch(() => null).then((localAgents) => {
    const body = deckDescriptor({
      deckId,
      name: os.hostname(),
      actions: deckActions().keys(),
      runtimes: runtimeOffer().map((rt) => (rt.id === 'local' && localAgents ? { ...rt, agents: localAgents } : rt)),
      offeredRuntimes: startupRuntimes(),
      extensions: ext.list,
      extensionInstalls: !extensionInstallsOff(),
      boardApi: HOST_API_VERSION,
    });
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(body));
  });
}

// The session API (server/session-api): /mcp, /pr-attach and /pr-model behind
// the per-card token check, on a port of its own. The deck keeps the same routes
// as an adapter onto it (same check, one deprecation warning) for sessions
// launched before it had its own port, whose URLs name the board's port.
// Status events (server/status-events.js): the last event per card, for cards on
// a runtime with `statusEvents: true`. A card the board has not recorded yet is
// accepted, since a hook can fire before its launch is recorded.
const statusEvents = createStatusEventStore({ file: path.join(DATA_DIR, 'session-status.json'), onError: logError });
const statusEventHandler = createStatusEventHandler({
  store: statusEvents,
  accepts: (id) => {
    const entry = sessionManager.entryFor(id);
    return !entry || takesStatusEvents(findRuntime(entry.runtime), entry.agent ?? 'claude');
  },
  onEvent: () => { rebuild().catch(() => {}); },
});

// The session API listens before the boot adopt hooks run, since an extension's
// hook may wait on a launch that needs it, but its requests wait here until the
// first rebuild has built the board its tools read.
let openSessionApi;
const sessionApiOpen = new Promise((resolve) => { openSessionApi = resolve; });
const afterBoardBuilt = (handler) => async (req, res) => {
  await sessionApiOpen;
  return handler(req, res);
};

const sessionApi = createSessionApi({
  dataDir: DATA_DIR,
  cardState: (id) => {
    const entry = sessionManager.entryFor(id);
    if (!entry) return 'unknown';
    if (entry.archivedAt) return 'archived';
    return entry.tmux && sessionManager.alive.has(entry.tmux) ? 'running' : 'stopped';
  },
  handlers: {
    '/mcp': afterBoardBuilt(mcpRequestHandler),
    '/pr-attach': afterBoardBuilt(restartBarrier.http(prAttachHandler, 'http:/pr-attach')),
    '/pr-model': afterBoardBuilt(prModelHandler),
    '/status-event': afterBoardBuilt(restartBarrier.http(statusEventHandler, 'http:/status-event')),
  },
  log, logWarn, logError,
});
// Settings' Outside MCP clients panel and the MCP layer's reports of their use
// (session-api/client-admin.js).
const outsideClients = createClientAdmin({
  clients: sessionApi.clients,
  scopes: () => ext.clientScopes,
  extLabel: (id) => ext.list.find((e) => e.id === id)?.label,
  endpoint: () => sessionApi.endpoint(),
  log,
});
// Every launch starts a fresh status lifecycle with its fresh token.
sessionManager._issueSessionToken = (id) => { statusEvents.forget(id); return sessionApi.tokens.issue(id); };
sessionManager._revokeSessionToken = (id) => { statusEvents.forget(id); sessionApi.tokens.revoke(id); };

const deckServer = createDeckServer({
  boardPort: boardOriginPort, deckHandler,
  mcpRequestHandler: sessionApi.legacyHandlers['/mcp'],
  prAttachHandler: sessionApi.legacyHandlers['/pr-attach'],
  prModelHandler: sessionApi.legacyHandlers['/pr-model'],
  fileHandler: legacyFileRoutes.file, extFileHandler: legacyFileRoutes.extFile,
});

// /ext/<id>/* resolves ONLY through the loader's `dirs`, which holds enabled
// extensions alone — so a disabled extension's client is a 404, never served.
const boardDecks = createBoardDecks({
  file: path.join(DATA_DIR, 'board-decks.json'),
  cloudGateway: process.env.AW_CLOUD_DECK_GATEWAY,
  onChange: (snapshot) => boardServer.announceDecks(snapshot),
});
const boardServer = createBoardServer({
  boardPort: () => boardListenPort,
  deckPort: () => deckListenPort,
  extensionAssets: (id) => (Object.hasOwn(ext.dirs, id) ? ext.dirs[id] : null),
  extensionThemes: () => themeSources(ext.themeDirs),
  wasmWorker: () => enabledHolds(ext, BOARD_WASM_WORKER),
  decks: boardDecks,
});

// --- WebSocket: control channel (graph + actions) and pty channel ---
const controlWss = new WebSocketServer({ noServer: true });
const ptyWss = new WebSocketServer({ noServer: true });

deckServer.on('upgrade', (req, socket, head) => {
  // CSRF gate: a cross-origin browser page can open a WS without a preflight, so
  // reject before handleUpgrade (an absent Origin is a non-browser client — allow).
  if (!isAllowedOrigin(req.headers.origin, boardOriginPort())) {
    socket.destroy();
    return;
  }
  const { pathname, search } = new URL(req.url, 'http://localhost');
  if ((pathname === '/ws' || pathname === '/pty') && carriesSessionCredential(req)) {
    refuseSessionCredentialUpgrade(socket);
    return;
  }
  if (pathname === '/ws') {
    const mode = wsApiMode(search);
    if (!mode) {
      socket.destroy();
      return;
    }
    controlWss.handleUpgrade(req, socket, head, (ws) => {
      ws.legacy = mode === 'legacy';
      controlWss.emit('connection', ws, req);
    });
  } else if (pathname === '/pty') {
    ptyWss.handleUpgrade(req, socket, head, (ws) => ptyWss.emit('connection', ws, req));
  } else {
    socket.destroy();
  }
});

// Last broadcast style set, so a dropped-in style dir pushes live but unchanged
// scans don't spam every ~4s rebuild.
let lastStylesKey = null;

function broadcastStylesIfChanged() {
  const styles = listStyles(themeSources(ext.themeDirs));
  const key = JSON.stringify(styles);
  if (key === lastStylesKey) return;
  lastStylesKey = key;
  broadcast({ type: 'styles', styles });
}

// The dispatch dialog's agent/model/effort lists — sent on connect, and again to
// every board whenever a model or price catalog refresh, or a settings file that
// decides a model's Auto effort (`autoEffort`), changes them.
async function dispatchAgents() {
  const list = await availableAgents();
  return list.map((a) => ({ ...providerMetadata(a), models: dispatchModels(a), efforts: a.efforts || [] }));
}

async function agentsMessage() {
  return { type: 'agents', agents: await dispatchAgents(), providers: registeredAgents().map(providerMetadata) };
}

function broadcastAgents() {
  agentsMessage()
    .then(broadcast)
    .catch(() => {});
}

// Every broadcast reaches a board as an event, and a legacy client as the
// event's payload (deck/legacy.js).
function broadcast(obj) {
  const event = deckEvent(obj);
  let deck = null;
  let legacy = null;
  for (const client of controlWss.clients) {
    if (client.legacy) sendGuarded(client, legacy ??= JSON.stringify(legacyReply(event)));
    else sendGuarded(client, deck ??= JSON.stringify(event));
  }
}

// readyState alone is not enough: a client that stops reading stays OPEN
// forever, so every snapshot we send it is queued in our own heap until the
// process OOMs. sendGuarded drops such a peer instead — see ws-backpressure.js
// for why terminate (not skip, not close) is the only safe option here.
// A state frame goes to each deck API client as it is, and to each legacy
// client as the graph frame built from it.
function sendStateToClients(frame, { except = null } = {}) {
  let legacy = null;
  for (const client of controlWss.clients) {
    if (client === except) continue;
    if (client.legacy) sendGuarded(client, legacy ??= legacyGraphFrame(JSON.parse(frame)));
    else sendGuarded(client, frame);
  }
}

// Sends any change the stream holds to the boards already connected. Run on
// every rebuild while one is connected, and before a new one is handed its
// snapshot, so no client misses a rev.
function flushState({ except = null } = {}) {
  if (!controlWss.clients.size) return;
  const frame = stateStream.next();
  if (frame) sendStateToClients(frame, { except });
}

// Module-scope so its "have I already sent this?" memory spans every rebuild, not
// one call — the whole saving is across ticks.
const stateStream = createStateStream();

// Wrapped below in createRebuildCoalescer — see there for why an overlapping call
// must trail rather than skip or race.
async function rebuildOnce() {
  await sessionManager.refreshAlive();
  // Sweep cleanly-exited agents into the archive before building the graph, so a
  // self-stopped session goes straight there rather than flickering through a
  // dormant Resume card. Carry the task snapshot so its archived row can still
  // show it.
  const autoArchived = await sessionManager.reconcileExitedSessions((sid) => ({
    task: taskStore.taskFor(sid),
    label: lastGraph?.sessions?.find((s) => s.sessionId === sid)?.label,
  }));
  const graph = await buildGraph(sessionManager, (sid, opts) => analyze(sid, undefined, opts), { mailStore, mailDraftBlocked: (sid, now) => mailDeferrals.draftBlocked(sid, now), statusEvents });
  graph.tasks = taskStore.snapshot();
  graph.schedules = scheduleStore.snapshot(); // drives the Schedules panel off the live rebuild
  graph.legacyBoardSettings = legacyBoardSettings();
  graph.trustCodexLaunchCwd = trustCodexLaunchCwd();
  graph.trustClaudeLaunchCwd = trustClaudeLaunchCwd();
  graph.autoFixPrChecksDefault = autoFixPrChecksDefault();
  graph.mailWakesDormant = mailWakesDormant();
  graph.suppressNudgedPrToasts = suppressNudgedPrToasts();
  graph.prModelFooter = prModelFooterEnabled();
  graph.defaultSessionCwd = defaultSessionCwd();
  graph.defaultRuntime = defaultRuntime();
  graph.runtimeOffer = runtimeOffer().map(({ id, location, unavailable }) => ({ id, location, ...(unavailable ? { unavailable } : {}) }));
  // Settings › Background model, resolved: never null, a stored pair that can
  // no longer run reads back as the default it falls back to.
  graph.backgroundModel = backgroundModel();
  graph.codexPolicyDefaults = codexPolicyDefaults();
  graph.autoUpdate = autoUpdateMode();
  graph.refreshSessionsAfterUpdate = refreshSessionsAfterUpdate();
  graph.codeVersion = codeVersion;
  // Which extensions exist and whether each is on — what the settings toggles read
  // back, and what the client mounts/unmounts its slot contributions from. `enabled`
  // is re-read from config here, not taken from ext.list's boot snapshot: see
  // extensionsForGraph.
  graph.extensions = extensionsForGraph(ext.list, undefined, undefined, readProvenance());
  // Rarely moves — a builtin quarantines at boot, or on a live enable that
  // failed — but carried on the graph
  // rather than the connect announcement so the banner survives a reconnect the
  // same way fdWarning's re-send does. A handful of short ids at most.
  graph.quarantinedBuiltins = quarantinedBuiltinIds();
  graph.toolSchemaFailures = extensionToolSchemaFailures(ext.tools, hostApiFor);
  graph.missingExtensionFiles = missingExtensionFiles;
  // Boot-fixed too, and carried the same way for the same reason.
  graph.staleGuiSession = staleGuiSession;
  // Each enabled extension's graph contribution. Only enabled ones are in the
  // list, keys were checked against the core's at boot — and no logging here: this is the 4s rebuild.
  const extState = {};
  for (const { id, contribute } of ext.graphContributors) {
    extState[id] = contribute({ host: hostApiFor(id), graph });
    Object.assign(graph, extState[id]);
  }
  lastGraph = graph;
  coreTelemetry.observe(graph.sessions);

  for (const sid of autoArchived) {
    const e = sessionManager.entryFor(sid);
    const label = sessionLabel({ agent: e?.agent, names: [e?.name, e?.lastLabel], intent: e?.intent, cwd: e?.cwd, fallback: sid.slice(0, 8) });
    broadcast({ type: 'auto-archived', session: { sessionId: sid, label, worktree: await worktreeStatus(e?.worktree) } });
  }

  for (const s of diffNeedsYou(graph.sessions)) {
    broadcast({ type: 'notify', session: { sessionId: s.sessionId, label: notifyLabel(s.label), waitingFor: s.waitingFor } });
  }
  statusNotices.run(graph).catch((error) => logError('[status-notice]', error));
  notificationBlocks.sweep();
  for (const session of graph.sessions) {
    session.statusNoticeBlocked = statusNotices.blocked(session.sessionId);
    session.notificationBlocked = notificationBlocks.blocked(session.sessionId);
  }
  // The state stream leaves history off a frame while it is unchanged, and skips
  // the frame when nothing but generatedAt moved (see deck/state.js).
  stateStream.observe(graph, extState);
  flushState();
  broadcastStylesIfChanged();
  return graph;
}

rebuild = createRebuildCoalescer(() => backgroundWork('rebuild', rebuildOnce));
let codeVersion = null;
// codeVersion as a log shows it: a checkout's short commit, a package's whole
// version (slicing "10.10.10" to seven characters would name another release).
let codeVersionLabel = null;
let updates = null;
const UPDATE_CHECK_MS = (Number(process.env.AW_UPDATE_CHECK_MINUTES) || 60) * 60 * 1000;
const ROLLBACK_CLEAR_AFTER_MS = 30000;
const QUIET_SCHEDULE_WINDOW_MS = 2 * 60 * 1000;

publishRestartStatus = (status) => broadcast({ type: 'restart-status', ...status });

async function backgroundWork(label, fn) {
  if (!restartBarrier.accepting()) return;
  return restartBarrier.run(fn, label);
}

// `force` only for a restart a human asked for; see request() in restart-barrier.js.
function exitForRestart(reason, { force = false } = {}) {
  restartBarrier.request(reason, { force }).catch((err) => logError('[restart]', err));
}

function wranglerIsQuiet() {
  return restartIsQuiet({
    barrier: restartBarrier,
    headless: headlessRunsInFlight(),
    launching: sessionManager.hasLaunchInFlight(),
    due: scheduleStore.due(Date.now() + QUIET_SCHEDULE_WINDOW_MS),
    sessions: lastGraph?.sessions || [],
  });
}

let refreshInFlight = false;
const refreshFailed = new Set();

async function refreshOneStaleSession() {
  if (refreshInFlight) return;
  refreshInFlight = true;
  try {
    await refreshNextStaleSession();
  } finally {
    refreshInFlight = false;
  }
}

async function refreshNextStaleSession() {
  if (!refreshSessionsAfterUpdate() || !codeVersion || !lastGraph) return;
  const s = nextSessionToRefresh(lastGraph.sessions || [], {
    codeVersion,
    attached: await sessionManager.attachedSessions(),
    isResuming: (id) => sessionManager.isResuming(id),
    entryFor: (id) => sessionManager.entryFor(id),
    failed: refreshFailed,
    now: Date.now(),
  });
  if (!s) return;
  const entry = sessionManager.entryFor(s.sessionId);
  const dir = await resolveResumeDir(entry?.liveSessionId || s.sessionId, { graphCwd: s.cwd, entryCwd: entry?.cwd });
  if (!dir || !fs.existsSync(dir)) {
    refreshFailed.add(s.sessionId);
    return;
  }
  if (sessionManager.entryFor(s.sessionId)?.archivedAt) return;
  log(`[agent-wrangler] restarting idle session ${s.sessionId} onto ${codeVersionLabel}`);
  memoryStore.bindSession(s.sessionId, taskStore.taskFor(s.sessionId)?.id || null);
  try {
    await sessionManager.resume(s.sessionId, dir, { reason: 'update-refresh' });
  } catch (err) {
    refreshFailed.add(s.sessionId);
    throw err;
  }
  await rebuild();
}

controlWss.on('connection', (ws) => {
  lastControlActivity = Date.now();
  // `canRestart` gates the board's own "Restart Agent Wrangler" button: a restart
  // is an exit that only comes back under a supervisor (see control/handlers/
  // restart.js), so the client must never offer it otherwise.
  // Announcements reach the board as events, then the state stream follows. A
  // legacy client is sent each event's payload, and graph frames built from
  // the state frames.
  if (ws.legacy) warnLegacy('A /ws connection without ?api=', 'GET /deck and /ws?api=1 (action frames)', { use: 'ws.legacy' });
  const wire = (obj) => JSON.stringify(ws.legacy ? legacyReply(deckEvent(obj)) : deckEvent(obj));
  const send = (obj) => ws.send(wire(obj));
  send({ type: 'config', sessionsDir: SESSIONS_DIR, homeDir: os.homedir(), canRestart: restartSupported(), codeVersion, update: updates?.latest() || null, extensionUpdates: currentExtensionUpdates(updates?.extensions()), updateUnavailable: updates?.unavailable() || null, updateRolledBack: updates?.rolledBack() || null, installDrift: installDriftNotice(), restartStatus: restartBarrier.status() });
  // Which enabled extensions ship a client module (served under /ext/<id>/),
  // each with the control types its browser half may send (slots.js binds its
  // `send` to them and fails closed until it has heard this or a graph), plus
  // the host API version this server serves. Sent before the first state
  // frame, every connect.
  send({ type: 'extensions', list: ext.clientManifest, version: HOST_API_VERSION });
  flushState({ except: ws });
  const snapshot = stateStream.snapshot();
  if (snapshot) ws.send(ws.legacy ? legacyGraphFrame(JSON.parse(snapshot)) : snapshot);
  if (fdWarning) send({ type: 'fd-warning', active: true, ...fdWarning });
  agentsMessage()
    .then((msg) => { if (ws.readyState === 1) send(msg); })
    .catch(() => {});
  // ctx is per-connection because reply() closes over this socket; the rest are
  // shared singletons + the graph-target resolvers.
  const ctx = {
    sessionManager,
    taskStore,
    scheduleStore,
    mailStore,
    // Same core-owned bag the MCP deps carry (list + hideTool); extension-enabled
    // reads ctx.ext.list. An extension's handler is invoked with its façade.
    ext: extBag,
    hostApiFor,
    rebuild,
    runSchedule: runScheduleNow,
    graph: () => lastGraph,
    // Telemetry's `core.interrupt` for the chat view's Stop.
    onInterrupt: (sid) => coreTelemetry.interrupted(sid),
    sessionFromGraph,
    tmuxFor,
    socketFor,
    // Guarded like broadcast: this is the same socket, and a client swamped by
    // snapshots must not go on accruing per-request replies either.
    reply: (obj) => { sendGuarded(ws, wire(obj)); },
    // Result frames, never wrapped.
    send: (obj) => { sendGuarded(ws, JSON.stringify(obj)); },
    readMarkdownFile,
    openExtFile,
    outsideClients,
    broadcast,
    terminalRegistry,
    createShellSession: (cwd, socket, command) => createShellSession(cwd, socket, sessionManager.tmuxBin, command),
    // The exit itself lives here, not in the handler leaf: only this module owns
    // the shutdown log, and a self-inflicted exit must record WHY or its line
    // reads exactly like the hard kill a missing reason is supposed to mean. The
    // small delay lets the ack reach the browser before the socket dies with us.
    restartBarrier,
    restart: () => exitForRestart('restart requested from the board', { force: true }),
    canRestart: restartSupported(),
    updates,
    staleGuiSession: () => staleGuiSession,
    recheckGuiSession: async () => { staleGuiSession = await sessionManager.checkGuiSession(); },
    // worktree-remove takes a worktree's containers down before git deletes the
    // folder. With the reaper on, the ledger is told what they prove first: the
    // reaper removes the rest of the project on that record, not on a name.
    removeWorktreeContainers: (dir) => removeWorktreeContainers(dir, devcontainerReapEnabled ? { ledger: devcontainerLedger, worktreeOf: devcontainerReaper.watching() } : {}),
    // After worktree-remove deleted a folder: take the rest of its devcontainer
    // now, in the background. A sweep reports its own failures and never rejects.
    reapDevcontainers: () => { if (devcontainerReapEnabled) devcontainerReaper.kick(); },
  };
  ws.on('message', (raw) => {
    lastControlActivity = Date.now();
    const dialogs = dialogsFrame(raw);
    if (dialogs !== null) {
      if (dialogs > 0) openDialogs.set(ws, dialogs);
      else openDialogs.delete(ws);
      return;
    }
    routeControlMessage(raw, ctx, { legacy: ws.legacy });
  });
  ws.on('close', () => openDialogs.delete(ws));
});

// --- PTY channel: stream a tmux attach to xterm.js ---
ptyWss.on('connection', (ws, req) => {
  attachPtyChannel(ws, req, { sessionManager, tmuxFor, socketFor, sessionFromGraph, terminalRegistry });
});

async function main() {
  // Checked before anything else: a missing tmux is an environment fact, not an
  // instance-ownership one, so failing here avoids lock acquire/release churn on
  // the failure path and doesn't depend on the exit-handler release running.
  try {
    await resolveTmuxBin();
  } catch (err) {
    if (err instanceof TmuxNotFoundError) {
      logError(`[agent-wrangler] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  // Refuse to start if another Agent Wrangler already owns this DATA_DIR — a second
  // instance would clobber tasks.json/mappings.json with its own stale snapshot
  // (the "sessions unassigned / deleted tasks reappear on restart" bug). Acquired
  // before any store write (init/rebuild) so a duplicate never gets a save in.
  let instanceLock;
  try {
    instanceLock = await acquireInstanceLock({ port: DECK_ONLY ? DECK_PORT : PORT });
  } catch (err) {
    if (err instanceof InstanceLockError) {
      logError(`[agent-wrangler] ${err.message}`);
      process.exit(1);
    }
    throw err;
  }
  // Free the lock promptly on a graceful stop (the `process.on('exit')` handler
  // inside acquire doesn't run on a bare signal) so a `kickstart -k` successor
  // doesn't have to wait out the restart-handoff grace before acquiring. Hung off
  // the shutdown log's own signal handlers rather than a second pair: those are
  // installed at module load, so a stop arriving during this slow startup is still
  // recorded — and one handler means one path down.
  shutdownLog.onShutdown(() => instanceLock.release());
  deckId = loadDeckId(DATA_DIR);
  // An interrupted install leaves only a staging directory behind, so this is
  // the whole of its recovery — and the reason the install lock can be purely
  // in-memory. After the lock, so a duplicate instance never sweeps the running
  // one's in-flight staging dir out from under it.
  sweepStaging();
  sweepGenerations(ext.list);
  // A package-managed install never runs Git, even to read a version: its
  // identity is the package version it was built from.
  const install = INSTALL_ENV.installManager ? { checkout: false, codeVersion: VERSION } : await readInstall();
  codeVersion = install.codeVersion;
  codeVersionLabel = install.checkout && codeVersion ? codeVersion.slice(0, 7) : codeVersion;
  sessionManager.codeVersion = codeVersion;
  updates = createUpdateService({
    support: updateSupport({
      installManager: INSTALL_ENV.installManager,
      checkout: install.checkout,
      supervised: INSTALL_ENV.supervised,
      gitUpdates: INSTALL_ENV.gitUpdates,
      dev: Boolean(process.env.AW_DEV),
    }),
    mode: () => autoUpdateMode(),
    isQuiet: wranglerIsQuiet,
    runWork: restartBarrier.run,
    rolledBack: readRolledBack(),
    onStatus: (status) => broadcast({ type: 'update-status', ...status }),
    onApplied: (result) => {
      if (result.extensions) {
        broadcast({ type: 'update-applied', extensions: result.extensions });
        // Unforced: an unattended restart gives up and reopens rather than cut
        // short work nobody chose to interrupt.
        exitForRestart(`auto-updated ${result.extensions.join(', ')}`);
        return;
      }
      broadcast({ type: 'update-applied', head: result.head });
      exitForRestart(`updated to ${result.head}`);
    },
    // Auto-update runs with the same core-owned bag a control frame gets; only
    // its outcome is broadcast (see autoUpdateExtension).
    checkExtensions: createExtensionUpdateCheck({
      list: () => ext.list,
      autoUpdate: (id) => autoUpdateExtension(id, { ext: extBag, rebuild, broadcast }),
    }),
    onExtensions: (summary) => broadcast({ type: 'ext-update-status', ...summary }),
    canRestart: restartSupported(),
    log,
  });
  await sessionManager.init();
  await sessionManager.refreshTmuxPath();
  await sessionManager.clearInstallEnv();
  staleGuiSession = await sessionManager.checkGuiSession();
  if (staleGuiSession) logWarn(`[gui-session] tmux server on socket ${staleGuiSession.socket} is in an old macOS login session; windows its agents open can't be focused`);
  setTmuxBin(sessionManager.tmuxBin);
  // A failed bind must end the process. Without this listener the error reaches
  // the last-resort uncaughtException guard above, which only logs — leaving a
  // process that holds the instance lock and serves nothing, which a supervisor's
  // KeepAlive never notices. The lock is released by its own exit handler.
  // Detached once listening: the server also emits 'error' for a failed accept
  // (EMFILE under fd pressure), which must stay a logged, survivable event.
  // Launches are held until this resolves, so every launch names the port the
  // session API actually got and finds it listening. Nothing awaited before it
  // can wait on a launch; the adopt hooks below can.
  try {
    await sessionApi.start({ port: sessionApiPort(), host: HOST, fixed: Boolean(process.env.AW_SESSION_API_PORT) });
  } catch (err) {
    logError(listenErrorMessage(err, err?.port, 'set AW_SESSION_API_PORT to use another'));
    process.exit(1);
  }
  releaseLaunches();
  // Re-run the launch context for every active session before the first build
  // (reason `adopt`): extensions repair per-session state that went stale while
  // the server was down (task-memory repoints each memory symlink at its task's
  // current folder), and the context is remembered for the paste dir. The
  // extensions are already active — they are activated at module load, above.
  for (const { sessionId } of sessionManager.activeEntries()) {
    await sessionManager.launchContext(sessionId, 'adopt').catch((err) => logError(`[launch-context] adopt failed for ${sessionId}`, err));
  }
  await rebuild();
  openSessionApi();

  // Watch state files for instant updates; also poll to refresh cost/liveness.
  const watcher = createWatcher();
  watcher.on('change', () => rebuild().catch(() => {}));
  setInterval(() => rebuild().catch(() => {}), 4000);
  // Suspend reconcile on a slower cadence than rebuild — teardown is rare and the
  // 4h idle threshold gives ample hysteresis. Rebuild only when it actually acts.
  setInterval(() => {
    if (restartBarrier.draining()) return;
    restartBarrier.run(() => sessionManager.reconcileSuspend(lastGraph?.sessions || [], readConfig()), 'reconcile-suspend')
      .then((ids) => { if (ids.length) return rebuild(); })
      .catch(() => {});
  }, 60000);

  // The real fd-leak canary (see fd-watchdog.js for why the ulimit alone can't be
  // one: Node self-raises its soft limit to the hard limit, so wrangler-start.sh's
  // ulimit is just a shared blast-radius backstop now, not a detector). `since` is
  // preserved across escalating levels so the banner shows how long it's been
  // climbing, not just the latest poll.
  startFdWatchdog({
    onAlert: ({ count, level }) => {
      fdWarning = { count, level, since: fdWarning?.since ?? new Date().toISOString() };
      broadcast({ type: 'fd-warning', active: true, ...fdWarning });
    },
    onClear: () => {
      fdWarning = null;
      broadcast({ type: 'fd-warning', active: false });
    },
  });

  startExtensionFileWatchdog({
    list: () => ext.list,
    onChange: (missing) => {
      missingExtensionFiles = missing;
      rebuild().catch((err) => logError('[extension-files] could not refresh board', err));
    },
  });

  // The heap's equivalent of the fd canary above. The OOM this was added for gave
  // no warning at all — the logs went straight from normal to a V8 crash dump — so
  // this is the only thing that will say the heap is climbing before it dies. Same
  // edge-triggered, once-per-level shape, and silent in the normal case.
  //
  // The alert is broadcast for parity with fd-warning, but NOTHING RENDERS IT YET
  // and that is deliberate: system-banner.js keys its "dismiss for today" on the
  // bare level number, and the fd levels (200/250/300) share that space with these
  // percentages (50/75/90) — so dismissing an fd banner would silently suppress a
  // 90%-heap one. Wiring the banner means namespacing that key first; until then
  // the console line is the alert and the client ignores this message type.
  startHeapWatchdog({
    onAlert: ({ level, pct, used, limit }) => broadcast({ type: 'heap-warning', active: true, level, pct, used, limit }),
    onClear: () => broadcast({ type: 'heap-warning', active: false }),
  });

  validateDefaultModel();
  onPriceCatalogChange(broadcastAgents);
  onCodexCatalogChange(broadcastAgents);
  watchAutoEffortSources(broadcastAgents);
  startPriceCatalogRefresh();
  startCodexCatalogRefresh();

  // The deck binds first, so the board's page names a port that answers. A
  // taken default deck port falls back to one the OS picks; one set with
  // AW_DECK_PORT is held to, as is a deck-only one: its sessions are told its port.
  await new Promise((resolve) => {
    let tryPort = DECK_PORT;
    const onDeckError = (err) => {
      if (err?.code === 'EADDRINUSE' && !process.env.AW_DECK_PORT && !DECK_ONLY && tryPort !== 0) {
        tryPort = 0;
        deckServer.listen(0, DECK_HOST);
        return;
      }
      logError(listenErrorMessage(err, tryPort, 'set AW_DECK_PORT to use another'));
      process.exit(1);
    };
    deckServer.on('error', onDeckError);
    deckServer.once('listening', () => {
      deckServer.off('error', onDeckError);
      deckListenPort = deckServer.address().port;
      log(`[agent-wrangler] deck API at http://${DECK_HOST}:${deckListenPort}`);
      resolve();
    });
    deckServer.listen(DECK_PORT, DECK_HOST);
  });

  if (DECK_ONLY) {
    const url = `http://localhost:${deckListenPort}`;
    if (startupStyle({ isTTY: process.stdout.isTTY, supervised: INSTALL_ENV.supervised }) === 'banner') {
      console.log(bannerLines({ version: VERSION, commit: install.checkout ? codeVersion : null, url, dataDir: DATA_DIR, deckOnly: true }).join('\n'));
    } else {
      log(`[agent-wrangler] deck-only at ${url} (pid ${process.pid})`);
    }
    setTimeout(() => clearRollbackMarker(), ROLLBACK_CLEAR_AFTER_MS).unref();
  }

  const onListenError = (err) => {
    logError(listenErrorMessage(err, PORT));
    process.exit(1);
  };
  if (!DECK_ONLY) boardServer.once('error', onListenError);
  if (!DECK_ONLY) boardServer.listen(PORT, HOST, () => {
    boardServer.off('error', onListenError);
    boardListenPort = boardServer.address().port;
    // Loopback presents as "localhost"; any other bind prints its actual host.
    const host = (HOST === '127.0.0.1' || HOST === '::1') ? 'localhost' : HOST;
    const url = `http://${host}:${boardListenPort}`;
    if (startupStyle({ isTTY: process.stdout.isTTY, supervised: INSTALL_ENV.supervised }) === 'banner') {
      console.log(bannerLines({ version: VERSION, commit: install.checkout ? codeVersion : null, url, dataDir: DATA_DIR }).join('\n'));
    } else {
      log(`[agent-wrangler] running at ${url} (pid ${process.pid})`);
    }
    if (shouldOpenBrowser()) open(url).catch(() => {});
    setTimeout(() => clearRollbackMarker(), ROLLBACK_CLEAR_AFTER_MS).unref();
  });

  if (!process.env.AW_DEV) {
    setTimeout(() => { if (!restartBarrier.draining()) updates.tick(); }, 60 * 1000).unref();
    setInterval(() => { if (!restartBarrier.draining()) updates.tick(); }, UPDATE_CHECK_MS).unref();
  }
  setInterval(() => installDrift.poll(), 60 * 1000).unref();
  // The devcontainers of worktrees whose folder is gone. Every minute, first a
  // minute after listen, so it is never part of a start or a dispatch: a tick is
  // a stat per worktree and one `docker ps` (which devcontainer runs for which
  // worktree, recorded while its container can still say), or the removals for
  // a worktree that is missing. Not run through backgroundWork: a restart must
  // not wait minutes for Docker to delete a volume, and a sweep cut short just
  // finishes on the next start.
  if (devcontainerReapEnabled) {
    setInterval(() => { if (restartBarrier.accepting()) devcontainerReaper.sweep(); }, 60 * 1000).unref();
  }
  setInterval(() => backgroundWork('refresh-stale-session', refreshOneStaleSession).catch((err) => logError('[agent-wrangler] session refresh failed:', err?.message || err)), 60 * 1000).unref();

  // Background PR check-status poll. setInterval fires on a fixed cadence regardless
  // of whether the prior async tick has settled, so a slow sweep CAN overlap the next
  // tick — pollPrStatuses' own in-flight guard makes an overlapping full-sweep tick a
  // no-op (see there). unref so it never keeps the process alive on its own.
  const prPoll = setInterval(() => {
    pollPrStatuses().catch(() => {});
  }, prStatusPollSeconds() * 1000);
  prPoll.unref();

  // Scheduler tick: fire due schedules. Mirrors the suspend/PR loops — fire-and-
  // forget (a slow dispatch can't stack ticks) and unref'd so it never keeps the
  // process alive. The single-instance-per-DATA_DIR lock makes this the sole
  // scheduler owner, so a schedule can never double-fire across instances.
  const schedulePoll = setInterval(() => {
    backgroundWork('schedules', fireDueSchedules).catch(() => {});
    backgroundWork('snooze-wakes', fireDueSnoozeWakesTick).catch(() => {});
  }, SCHEDULE_TICK_MS);
  schedulePoll.unref();

  // Mail settle sweep: a fixed 10s window needs a finer cadence than the 30s
  // schedule poll above to close near its deadline (spec: "~2s"). Fire one sweep
  // immediately at boot, before the interval starts, so a settle deadline that
  // passed while the server was down fires on this first sweep rather than
  // waiting up to 2s more — and, more importantly, so it's not lost entirely if
  // the process is killed again before the interval's first tick.
  backgroundWork('mail-settles', fireMailSettlesTick).catch(() => {});
  const mailPoll = setInterval(() => {
    backgroundWork('mail-settles', fireMailSettlesTick).catch(() => {});
  }, 2000);
  mailPoll.unref();

  // Drain pane notifications that were held back while the human was mid-prompt
  // (pane-deferral.js). Same 2s cadence as the mail sweep so a cleared composer
  // is served promptly rather than waiting up to a minute for the next PR poll.
  // Free when nothing is held — the queue is empty in the normal case, so the
  // tick captures no panes and runs no tmux at all. No logging here for the same
  // reason as the sweeps above: at 2s a line would be tens of thousands a day.
  const paneDrainPoll = setInterval(() => {
    backgroundWork('pane-deferral', () => paneDeferral.drain()).catch(() => {});
  }, 2000);
  paneDrainPoll.unref();

  // Keep the Usage dashboard's per-file scan cache populated even if nobody ever opens
  // the panel: Claude Code deletes its transcripts past ~30 days and a costed day only
  // outlives that deletion if it was cached first (usage-report.js
  // resolveClaudeTranscript). Daily is well inside that window. Unlike prPoll there is
  // no in-flight guard and none is needed — a sweep overlapping a panel-triggered scan
  // is a no-op by construction (both walk the same mappings, so both build a complete
  // seen-set before the eviction loop). The first run is a few minutes after listen,
  // not a whole day: a service restarted more often than the interval (a laptop
  // rebooting) would otherwise never sweep at all, which is the case this exists for.
  const usageSweep = () => scanAllDaily().catch(() => {});
  const usageWarm = setTimeout(usageSweep, 5 * 60 * 1000);
  usageWarm.unref();
  const usagePoll = setInterval(usageSweep, 24 * 60 * 60 * 1000);
  usagePoll.unref();

  // Reconcile every already-archived card's mailbox. The prune/expiry above is
  // an archive-TIME hook, so on its own it reaches only cards archived from now
  // on — a card archived last month never gets another archive() call, and its
  // mail would sit there forever. Same warm-then-daily shape (and same reason)
  // as the usage sweep: a card can also cross the TTL while the server is up.
  // Cheap — a few dozen entries against an in-memory map, no I/O unless
  // something actually changed.
  const mailRetentionSweep = () => {
    const now = Date.now();
    // `archivedEntries()` is an archived-only snapshot, but archivedAt is not
    // cleared until the END of _doResume — a resume in flight (kill, discovery,
    // transcript checks, relaunch) still reads as archived here, and expiring
    // its unread mail would strand a card that is seconds from being able to
    // read it. isResuming is the same synchronous in-flight check deliverPrNudge
    // and mailbox-delivery.js use for the same reason.
    const ids = sessionManager.archivedEntries()
      .map((e) => e.sessionId)
      .filter((id) => !sessionManager.isResuming(id));
    mailStore.reconcileArchived(ids, { staleBefore: now - UNREAD_TTL_MS });
  };
  const mailRetentionWarm = setTimeout(mailRetentionSweep, 60 * 1000);
  mailRetentionWarm.unref();
  const mailRetentionPoll = setInterval(mailRetentionSweep, 24 * 60 * 60 * 1000);
  mailRetentionPoll.unref();

  // The sweeps of every extension activated at boot, deferred to here rather
  // than started during activation: a duplicate instance must not sweep a
  // DATA_DIR it is about to be refused, the same reason sweepStaging waits. An
  // extension activated LIVE (an install, a settings flip) is always past this
  // point, so activateExtension starts its sweeps itself.
  for (const id of hostApis.keys()) startSweepsFor(id);
  telemetry.start();
  coreTelemetry.start();
  shutdownLog.onShutdown(() => { coreTelemetry.stop(); telemetry.saveNow(); });

  // Dev-instance self-shutdown: a dev server (AW_DEV set by the run-dev skill)
  // reaps itself when its data dir is wiped out from under it or it's been idle
  // with no control client — so a forgotten teardown can't leave it running
  // forever, reparented to launchd. Never fires for the production service
  // (AW_DEV unset → enabled false). Released lock comes free via the exit handler.
  const devCfg = devShutdownConfig();
  if (devCfg.enabled) {
    const devReap = setInterval(() => {
      const reason = devShutdownDecision({
        enabled: devCfg.enabled,
        idleMs: devCfg.idleMs,
        now: Date.now(),
        lastClientActivity: lastControlActivity,
        clientsConnected: controlWss.clients.size,
        dataDirExists: fs.existsSync(DATA_DIR),
      });
      if (reason) {
        shutdownLog.noteReason(`dev instance reaped: ${reason}`);
        process.exit(0);
      }
    }, 60000);
    devReap.unref();
  }
}

main().catch((err) => {
  // TmuxNotFoundError can also surface here: session-manager.init()'s own
  // resolveTmuxBin() call (after the lock is held) throws it too, on the slim
  // chance tmux vanishes between main()'s upfront check and init() running.
  if (err instanceof TmuxNotFoundError) {
    logError(`[agent-wrangler] ${err.message}`);
  } else {
    logError(err);
  }
  process.exit(1);
});
