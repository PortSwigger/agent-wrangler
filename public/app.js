import { setProviderMetadata, providerMetadataFor, canSwitchProviderModel, needsYouTitle } from './provider-metadata.js';
import { parseViewHash } from './hash-view.js';
import { dispatchPick, readDispatchPick, saveDispatchPick } from './dispatch-preferences.js';
import { createDispatchModelPicker } from './dispatch-model-picker.js';
import { effortsOf } from './model-front.js';
import { createSoundMigration } from './sound-migration.js';
import { finishStep } from './finish-tracking.js';
/* global Terminal, FitAddon, WebLinksAddon, ClipboardAddon, Unicode11Addon */
import {
  snoozePhase, resolveUntil, wakeLabel,
  toDatetimeLocalValue, parseDatetimeLocal, customSnoozeValid, snoozeSetMessage,
} from './snooze.js';
import { snapshotTaskRects, taskAtPoint } from './task-drag.js';
import { taskContentHeight, watchTaskScrollEdges } from './task-scroll.js';
import { createAdditionalFolders } from './additional-folders.js';
import { runtimeHasLocation } from './dispatch-repos.js';
import { createDispatchWaiter } from './dispatch-waiter.js';
import { storedPrompt, copyPromptText, createLaunchDraft } from './copy-prompt.js';
import { focusReturnTarget } from './terminal-dialog.js';
import {
  gridRowHeight, fittedSpan, spanForHeight,
  columnsForWidth, computeLayout, orderSessions, sortByLastActivity, sortAsleepLast, tileSpan,
  localSwapPlacement, visibleTileIds, pruneMinimised, expandFocusToMinimised,
} from './layout.js';
import { workflowPhaseLabel, isWorkflowRun, isWorkflowWorker, computeAbsorption, sessionGroups, MAX_SPINE_INDENT } from './workflow.js';
import { complementaryModel, REVIEW_PROMPT, reviewDispatchOpts } from './review.js';
import { cascadeSummary, cascadeDialogBody, worktreeStillInUse, containerStillInUse } from './archive-cascade.js';
import { attachCandidates, nestingDepth, orderAttachCandidates } from './attach-picker.js';
import { nestTargetsFor, childDropAction, mergeSessionOrder, gridSlotAt, subtreeEnd, childSlotAt } from './session-drag.js';
import { compileWhen, parseWhen, whenValid, cadenceSummary, formatNextRun, actionSummary } from './schedules.js';
import {
  TERMINAL_ICON, ROBOT_ICON, PENCIL_ICON, X_ICON, FORK_ICON, KEBAB_ICON, FOCUS_ICON,
  MAXIMIZE_ICON, MINIMIZE_ICON, MINIMISE_ICON, ARCHIVE_ICON, RESTART_ICON, CLOCK_ICON, BELL_ICON, WAKE_ICON, MOON_ICON, PROMOTE_ICON, ATTACH_ICON, CHEVRON_RIGHT_ICON,
  CHECK_ICON, PLUS_ICON, MINUS_ICON, FILTER_ICON, SORT_ICON,
  agentIcon, PR_ICON, GITHUB_ICON, WORKFLOW_ICON, DIFF_ICON, COPY_ICON,
} from './icons.js';
import {
  TERM_FONT_SIZES, DEFAULT_TERM_FONT_SIZE, normalizeFontSize,
} from './term-font.js';
import {
  CHAT_FONT_SIZES, DEFAULT_CHAT_FONT_SIZE, normalizeChatFontSize,
} from './chat-font.js';
import { shouldReturnToChat } from './chat-handoff.js';
import { createSlots } from './slots.js';
import { createBoardTargets } from './board-targets.js';
import { createDialogReporter } from './dialog-reporter.js';
import { createSessionPanel } from './session-panel.js';
import { createRailButtons } from './rail-buttons.js';
import { MODEL_FRONT } from './model-front-api.js';
import { createClientExtensionLoader } from './extensions.js';
import { updatePanelEl, restartPanelEl, shouldReloadForVersion, updateAvailable, rolledBackText, updateToastText, outdatedExtensions, extUpdateKeys, extUpdateIsNew, extUpdateToastText, extUpdatesEl, extUpdateStatusFor } from './update-panel.js';
import { extensionsPanelEl, extensionSettingRowsEl, commitFocusedField, focusedFieldState, restoreFocusedField, consentBodyEl, consentButtonLabels, progressText, uninstallBodyText, AUTO_UPDATE_WARNING, TRANSIENT_PROGRESS_PHASES, createConsentTracker, RESTART_NOTE as EXT_RESTART_NOTE, AUTO_RESTART_NOTE as EXT_AUTO_RESTART_NOTE, UNINSTALL_RESTART_NOTE as EXT_UNINSTALL_RESTART_NOTE } from './extensions-panel.js';
import { HINT_CHARS, hintLabels } from './hints.js';
import { currentModelValue } from './model-menu.js';
import {
  wtSlug, truncate, esc, tildify, timeAgo, throbDelayStyle, pad2,
  repoRoot, branchBadge, mostCommonCwd as mostCommonCwdPure, displayStatus,
  anyModalOpen as anyModalOpenIn,
} from './util.js';
import { STATUS_WORDS, waitingStatusWord, CORE_CHIPS, sessionCardHtml, linkChipsHtml, tileHtml, ghostHtml, visibleTaskLinkCount, visibleSubAgents, subagentRowHtml, subagentDividerHtml, modelPillHtml, compactPillHtml, tokenChipHtml, costTagHtml } from './cards.js';
import { SAMPLE_SESSION } from './sample-session.js';
import { readTerminalTheme, readTerminalFont, setCustomStyles, loadedStyles, onThemeChange, initStyles, renderThemeRows, selectStyle, themeButtonHtml } from './theme.js';
import { toast, setToastPosition, setToastSnoozeHandlers, releaseHeldToasts } from './toast.js';
import { createDeckClient, restoreCompat, stateToGraph, supportedItems, DECK_API_MAJOR } from './deck-client.js';
import { deckOrigin } from './deck-origin.js';
import { cardKey, sessionIdOf, deckIdOf, stampDeck } from './card-key.js';
import { createRemoteDecks, createDeckList, mergeDeckGraphs, routeDeck, deckLabel, deckColour, extensionDecks, deckPickerOptions, deckRuntimes, deckRunsAgent, sessionsOnDeck, scheduleActionForDeck, OWN_ENTRY, remoteTaskView, scopeCall, scopeReply } from './decks.js';
import { connectCloudDeck } from './cloud-deck.js';
import { mountDecksPanel } from './decks-panel.js';
import { setLegacyReporter, withCompatFields } from './legacy-surface.js';
import { toActionCall } from './deck-actions.js';
import { createNotifications } from './notifications.js';
import { createInputGates } from './input-gate.js';
import { prToastActions, prCheckToastOptions, prAlertToastOptions, prToastSuppressed } from './pr-check-notification.js';
import { NOTIFICATION_SNOOZE_KEY, createSnoozeStore, snoozeMinutes, stillTrue, notificationKey, createPopupTracker } from './notification-snooze.js';
import { showSystemBanner, hideSystemBanner } from './system-banner.js';
import { openFork, openCustomSnooze } from './modals.js';
import { createRenderer } from './markdown-preview.js';
import { openFilePreview } from './file-preview.js';
import { createExtFileViewer } from './ext-file-viewer.js';
import { createMarkdownLinkProvider } from './term-links.js';
import { createPrLinkProvider } from './pr-links.js';
import { createBoardOpen } from './board-open.js';
import { onBoard } from './off-board.js';
import { clearableSessions } from './clear-statuses.js';
import { openDiffPanel, toggleDiffPanel, closeDiffPanel, isDiffPanelOpen, diffPanelCard, diffPanelScope, onDiffPanelClosed, onDiff, onDiffCommentsResult, setDiffFullscreen, setDiffPanelWidth } from './diff-view.js';
import { openUsagePanel, onUsage } from './usage.js';
import { initSearchView, onEnterSearchView, onSearchResults, onSearchStatus, onAdopted, onAdoptFailed, clearSearch, refreshSearchTaskFilter } from './search.js';
import { CODEX_POLICY_FALLBACK, syncCodexPolicyControls, fillCodexPolicyControls, readCodexPolicyControls } from './codex-policy-field.js';
import { initSettings, flashSettingsSaved, getSetting, setSetting, migrateLegacySettings, LEGACY_SERVER_SETTING_IDS, setExtensionDefs, setRuntimeOptions, setBackgroundModelOptions, EXT_SETTING_PREFIX, openSettings, refreshThemeRows, refreshDeckSettings, OWN_DECK } from './settings.js';
import { CODEX_DEFAULT_SETTINGS, deckSettingValue, deckSettingFrame, settingsDeckChoices, startupChoices } from './deck-settings.js';
import { createDeckSettingsPanels } from './deck-settings-panels.js';
import { mountOutsideClientsPanel } from './outside-clients-panel.js';
import { mountCardChipsPanel } from './card-chips-panel.js';
import { sidebarWidthFromDrag, gridWidthFromSidebarDrag } from './sidebar-side.js';
import { initChatView } from './chat-view.js';
import { createTerminalImagePaste } from './terminal-image-paste.js';
import { createIntentImages } from './intent-images.js';
import { createExtImageStaging } from './ext-image-staging.js';
import { createStagedPreviews } from './staged-previews.js';
import { viewForSession as resolveSessionView } from './session-view.js';
import { dispatchModePresentation } from './dispatch-mode.js';
import { enhanceSelects } from './select-dd.js';
import { autoCompactPresetTokens, normalizeAutoCompactPresetForAgentChange } from './auto-compact-presets.js';
import { keybindings } from './keybindings.js';
import { registerCoreBindings } from './core-keybindings.js';
import { createSessionEmbed } from './session-embed.js';
import { minimizedSummary, shouldRestoreMinimized } from './dispatch-minimize.js';

let currentView = 'grid';

// Mac-style glyphs for the board's Ctrl+Cmd+<key> shortcut family (registered
// in keybindings.js via core-keybindings.js) — shown as trailing hints in
// the Actions dropdown and button tooltips, so each binding's letter lives in
// one place instead of being duplicated across every place it's displayed.
const kbd = (glyph) => `<span class="kbd-hint">${glyph}</span>`;
const KBD_TERMINAL = kbd('⌃⌘T');
const KBD_FORK = kbd('⌃⌘B'); // "Branch" — Ctrl+Cmd+F collides with macOS/Chrome's own Enter Full Screen
const KBD_RESTART = kbd('⌃⌘R');
const KBD_PEER_REVIEW = kbd('⌃⌘P'); // freed R for Restart; peer review moved here
const KBD_MAXIMIZE = '⌃⌘M'; // plain text: used inside a button `title` tooltip, not menu HTML
const KBD_SNOOZE = kbd('⌃⌘S');
const KBD_DIFF = kbd('⌃⌘G');
// Keys recognized by the Ctrl+Cmd board-shortcut family below — one list so
// the key filter and the swallow-inside-xterm list (attachCustomKeyEventHandler)
// can't drift apart silently.
const CTRL_CMD_KEYS = new Set(['n', 'delete', 'backspace', 't', 'b', 'r', 'p', 'm', 's', 'g']);

const MIN_KEY = 'aw.minimisedTaskIds';
const LEGACY_FOCUS_KEY = 'aw.focusedTaskId';
// The set of minimised tile ids (task ids or ADHOC_ID). Focus is not a separate
// state: a "focused" task is simply the only one NOT in this set. Persisted as a
// JSON array; a legacy single-value focus is migrated on the first render that
// knows the task list (see renderGrid).
let minimisedIds = readMinimised();
let legacyFocusedId = minimisedIds ? null : (localStorage.getItem(LEGACY_FOCUS_KEY) || null);
if (!minimisedIds) minimisedIds = new Set();

function readMinimised() {
  try {
    const raw = localStorage.getItem(MIN_KEY);
    if (raw == null) return null; // signal "no new-format value yet" for migration
    const arr = JSON.parse(raw);
    return new Set(Array.isArray(arr) ? arr : []);
  } catch { return new Set(); }
}

function persistMinimised() {
  localStorage.setItem(MIN_KEY, JSON.stringify([...minimisedIds]));
}

// Minimise one tile into the tray. Guarded so the board never empties: if this id
// is the last visible tile, it's a no-op (see visibleTileIds' own fallback too).
function minimise(id) {
  if (visibleTileIds(currentOrder(), minimisedIds).filter((x) => x !== id).length === 0) return;
  minimisedIds.add(id);
  persistMinimised();
  renderGrid();
}

function setMinimisedTasks(ids) {
  if (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string' || !id)) return false;
  const order = currentOrder();
  const next = pruneMinimised(new Set(ids), new Set(order));
  if (order.length && next.size === order.length) return false;
  if (next.size === minimisedIds.size && [...next].every((id) => minimisedIds.has(id))) return true;
  minimisedIds = next;
  persistMinimised();
  renderGrid();
  return true;
}

function focusOnly(id) {
  minimisedIds = new Set(currentOrder().filter((x) => x !== id));
  persistMinimised();
  renderGrid();
}

function unminimise(id) {
  minimisedIds.delete(id);
  persistMinimised();
  renderGrid();
}

function restoreAll() {
  minimisedIds = new Set();
  persistMinimised();
  renderGrid();
}

export let latestSessions = [];
// The board's own deck (GET /deck's deckId). Other decks in the board's deck
// list add their sessions beside its own (decks.js).
let boardDeckId = null;
// The deck whose reply or event is being handled right now, while it is not
// the board's own: a session id it names bare is one of its sessions.
let msgDeckId = null;
// The card key for a session id a deck sent bare (a deck event, an
// extension's argument, a #session= link).
export const cardOf = (sessionId) => cardKey(msgDeckId || boardDeckId, sessionId);
export const sessionByCard = (card) => (card ? latestSessions.find((x) => x.cardKey === card) || null : null);
export let latestHistory = [];
export let latestTasks = { tasks: [], assignments: {} };
// The other decks' tasks and schedules, ids scoped by deck (decks.js
// remoteTaskView). Empty while the board shows only its own deck.
let remoteBoard = remoteTaskView([]);
// The own deck's name and colour for its task tiles, while the board shows
// more than one deck; null otherwise.
let ownTaskDeck = null;
let trustCodexLaunchCwd = true; // server config flag, carried on every graph push
let trustClaudeLaunchCwd = true; // likewise
let autoFixPrChecksDefault = true; // server config flag, carried on every graph push
let mailWakesDormant = false;
let suppressNudgedPrToasts = true;
let prModelFooter = true;
let defaultSessionCwd = ''; // server config value, carried on every graph push
let defaultRuntime = 'local'; // server config value; openModal falls back to local when it isn't offered
let ownRuntimeOffer = []; // graph.runtimeOffer: [{ id, location, unavailable? }]
// Settings › Background model (server config, resolved, every graph push).
let backgroundModel = null;
// Settings › Sessions' Codex sandbox/approval defaults (server config, every
// graph push): what the dialog's Codex controls prefill from.
let codexPolicyDefaults = { ...CODEX_POLICY_FALLBACK };
// Whether the dispatch draft was already on a Codex model at the last sync, so
// switching TO Codex prefills from Settings and re-syncs while it stays keep edits.
let codexPolicyDraftWasCodex = false;
// The server's loaded extensions [{id, enabled, label, help, defaultEnabled}],
// carried on every graph push — what the generic `ext:<id>` settings toggles
// read back, and what mounts/unmounts each one's slot contributions. The
// identity fields are fixed at server boot; `enabled` is live.
let autoUpdate = 'notify';
let refreshSessionsAfterUpdate = false;
let latestExtensions = [];
// The latest graph as received, handed whole to extension slot updates
// (slots.update) so an extension reads its own contribution off it — the core
// never learns those keys.
let latestGraph = null;
// The extension slots (slots.js) and the loader that fills them from the
// server's `extensions` connect message. `extApi` is what every extension's
// mount() receives (plus a per-extension namespaced storage slots adds):
// `send` for control messages, the current selection, and a way to ask for a
// panel re-render — deliberately NOT the board's internals. Declared up here,
// before any render can run, because renderPanel reads `slots` directly.
//
// `extHandlerTypes` is which control types each extension registered server-side,
// and it is what slots.js binds each extension's `send` to — a frame aimed at
// anything else is refused in the browser. Filled from BOTH server inputs for the
// same reason syncClientExtensions listens to both: the `extensions` connect
// message lands before the first graph, and the graph re-reports it every tick.
// A missing entry means "allow nothing", so a board that has heard neither fails
// closed and reports rather than forwarding blind.
const extHandlerTypes = new Map();
// And which core dispatch-modal rows each extension's manifest disclosed it may
// hide (`hideDispatchField`). The DISCLOSURE half of the dispatch.field veto,
// filled from the same two inputs and for the same reason: a contribution's own
// `hides` is filtered against it in slots.js, so the browser half can never
// widen what the server half declared, and an extension the board has heard
// nothing about hides nothing.
const extHideDispatchFields = new Map();
// And each extension's `requires` grant, for the client-only capabilities
// slots.js checks (cards:hideChips). Same two inputs, same fail-closed default.
const extRequires = new Map();
// And each extension's declared `keybindings` ([{ combo, scope }]) — the ceiling
// api.keys.bind is checked against, like extHideDispatchFields.
const extKeybindings = new Map();
// Extension labels, for the Shortcuts tab's group titles.
const extLabels = new Map();
// Each extension's `{ branch, enabled }` early-adopter facts, for api.earlyAdopter.
// Absent when its manifest declares no branch.
const extEarlyAdopter = new Map();
// The host API version the server serves, announced alongside the manifest.
// Handed to each extension's client api as `version` — the browser counterpart
// of the `engines.wranglerApi` range its manifest declares server-side.
let hostApiVersion = null;
function noteExtClientFacts(list) {
  for (const e of Array.isArray(list) ? list : []) {
    if (!e || typeof e.id !== 'string') continue;
    if (Array.isArray(e.handlerTypes)) extHandlerTypes.set(e.id, e.handlerTypes);
    if (Array.isArray(e.hideDispatchField)) extHideDispatchFields.set(e.id, e.hideDispatchField);
    if (Array.isArray(e.requires)) extRequires.set(e.id, e.requires);
    if (Array.isArray(e.keybindings)) extKeybindings.set(e.id, e.keybindings);
    if (typeof e.label === 'string' && e.label) extLabels.set(e.id, e.label);
    if ('earlyAdopter' in e) {
      if (typeof e.earlyAdopter?.branch === 'string' && e.earlyAdopter.branch) extEarlyAdopter.set(e.id, { branch: e.earlyAdopter.branch, enabled: e.earlyAdopter.enabled === true });
      else extEarlyAdopter.delete(e.id);
    }
  }
}
// `extApi.send` stays the RAW send: the per-extension binding happens inside
// slots.apiFor, which is the only place the extension id is known.
const notifications = createNotifications({ document });
setToastPosition(getSetting('toastPosition'));
// Back api.targets / api.front and api.rail (slots binds the extension id).
const boardTargets = createBoardTargets({
  doc: document,
  view: () => currentView,
  session: () => sessionIdOf(selectedCard),
  extOfView: (v) => (typeof v === 'string' && v.startsWith(EXT_VIEW_PREFIX) ? v.slice(EXT_VIEW_PREFIX.length).split(':')[0] : null),
  panel: () => openPanelView(),
  terminal: () => (openPanelView() === 'terminal' && current?.term.element
    ? { el: current.term.element, focus: () => { current?.term.focus(); if (current) acknowledge(current.sessionId); } }
    : null),
});

// What the open session's panel shows, on the board or lent to an extension
// view (api.mountSession): 'chat', 'terminal' (a live pane attached) or null.
function openPanelView() {
  const card = selectedCard;
  if (!card || document.getElementById('sidebar')?.classList.contains('collapsed')) return null;
  const shows = (el) => Boolean(el) && !el.hidden && el.checkVisibility?.() !== false;
  if (shows(document.getElementById('chat-wrap'))) return 'chat';
  if (current?.card === card && shows(document.getElementById('term-wrap'))) return 'terminal';
  return null;
}

// Backs `api.sessionPanel` (1.68.0); slots checks session:type before type().
const WHEEL_NOTCHES_PER_TICK = 25;
let wheelBurst = 0;
const sessionPanel = createSessionPanel({
  view: openPanelView,
  session: () => sessionByCard(selectedCard),
  gateFor: (card) => inputGates.get(card),
  chat: () => ({ stream: chatView.stream, append: (t) => chatView.appendText(t), submit: () => chatView.submit() }),
  terminal: () => {
    const t = current;
    if (!t) return null;
    return {
      rows: t.term.rows,
      // As the wheel does: one synthetic notch per report, aimed at the
      // screen's middle, so xterm encodes it for whatever mouse mode the pane is
      // in. Paced like a fast flick: Claude's TUI drops part of a burst of
      // hundreds at once. A newer scroll cancels what is left of the last.
      wheel: (dir, notches) => {
        const screen = t.term.element?.querySelector('.xterm-screen');
        const r = screen?.getBoundingClientRect();
        if (!r?.width || !r.height) return false;
        const init = { deltaY: dir, deltaMode: WheelEvent.DOM_DELTA_LINE, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, bubbles: true, cancelable: true };
        const burst = ++wheelBurst;
        let left = notches;
        const step = () => {
          if (burst !== wheelBurst || current !== t) return;
          for (let n = Math.min(WHEEL_NOTCHES_PER_TICK, left); n > 0; n--, left--) screen.dispatchEvent(new WheelEvent('wheel', init));
          if (left > 0) setTimeout(step, 16);
        };
        step();
        return true;
      },
      // xterm's own paste, bracketed as a human's paste is.
      paste: (text) => t.term.paste(text),
      enter: () => {
        if (t.ws.readyState !== 1 || !inputGates.allow(t.card, '\r')) return false;
        t.ws.send('\r');
        return true;
      },
    };
  },
  sendMessage: (sessionId, text) => send({ type: 'message', sessionId, text }),
});
const railButtons = createRailButtons({ doc: document });
const slots = createSlots({
  document,
  onExtensionRemoved: (id) => { notifications.clear(id); sessionEmbed.dropExtension(id); boardTargets.dropExtension(id); railButtons.dropExtension(id); },
  storage: (() => { try { return localStorage; } catch { return null; } })(),
  handlerTypesFor: (id) => extHandlerTypes.get(id) || [],
  hideDispatchFieldsFor: (id) => extHideDispatchFields.get(id) || [],
  requiresFor: (id) => extRequires.get(id) || [],
  keybindingsFor: (id) => extKeybindings.get(id) || [],
  labelFor: (id) => extLabels.get(id) || id,
  keys: keybindings,
  coreChips: CORE_CHIPS,
  // An extension's hideChips (or its removal) changed the veto: redraw the
  // board, which re-syncs the pills too (wireGridEvents → mountCardPills).
  // Deferred a microtask so a burst of calls — and a call from inside a
  // render — lands as one render after it.
  onChipsChanged: () => {
    if (chipsRenderQueued) return;
    chipsRenderQueued = true;
    queueMicrotask(() => { chipsRenderQueued = false; if (latestGraph) renderGrid(); });
  },
  version: () => hostApiVersion,
  themeButtonHtml,
  // api.refreshInputGates(), or a gate's extension going away. Deferred like
  // onChipsChanged so a timer firing for every card lands as one pass.
  onInputGatesChanged: () => {
    if (inputGatesQueued) return;
    inputGatesQueued = true;
    queueMicrotask(() => { inputGatesQueued = false; refreshInputGates(); });
  },
});
let chipsRenderQueued = false;
let inputGatesQueued = false;
// Sessions a `session.inputGate` extension has locked: typed input is dropped
// at their terminals (pointer reports still pass, so the wheel scrolls) and the
// chat composer is disabled with the gate's reason. Told once per lock.
const inputGates = createInputGates({
  gateFor: (s) => slots.inputGate(s, latestGraph, extApi),
  notify: (_sid, g) => toast(`Input locked: ${g.reason}`, false, { snooze: false }),
});
function refreshInputGates() {
  if (!inputGates.refresh(latestSessions)) return;
  chatView.setInputGate(inputGates.get(selectedCard));
}
function openSessionInBoard(sessionId, { diff = false, onClose = null, open = null } = {}) {
  selectionBeforeView = null;
  setView('grid');
  const card = cardOf(sessionId);
  if (sessionByCard(card)) {
    const dropped = boardOpen.drop();
    if (dropped && pendingSelect === dropped) pendingSelect = null;
    landOnCard(card, { diff, onClose, open }, focusSession);
    return;
  }
  boardOpen.request(card, { diff, onClose, open });
  setPendingSelect(card);
  send({ type: 'resume', sessionId });
  toast('Restoring…', false, { snooze: false });
}

// The rest of openSessionInBoard, once the card is on the board: now for a live
// one, or from tryFulfillPending when a restored one comes back. Selecting alone
// is not landing on it — its tile may be in the tray, and a long task list can
// leave the card below the tile's fold — and `diff` then lays the card's diff
// panel over the grid, on the scope `open` asked for (diff-view.js). The watch
// goes on first so a panel this replaces does not fire the old caller's onClose
// (board-open.js).
function landOnCard(card, { diff, onClose, open = null }, select) {
  if (diff) boardOpen.watchDiff(card, onClose);
  const tile = assignedTaskId(sessionByCard(card) || sessionIdOf(card)) || ADHOC_ID;
  if (minimisedIds.has(tile)) unminimise(tile);
  select(card);
  document.querySelector(`#grid .session-card[data-card="${CSS.escape(card)}"]`)
    ?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (!diff) return;
  // A maximised session pane and the diff panel each hide the other's surface.
  if (maximized) setMaximized(false);
  openDiffPanel(card, open);
}
const boardOpen = createBoardOpen();
onDiffPanelClosed((card) => {
  boardOpen.diffClosed(card);
  // An embedded panel's Diff button goes back to Chat/Terminal (api.mountSession).
  if (sessionEmbed.active() && selectedCard === card) renderPanel(card);
});

function scrollTaskIntoView(taskId) {
  const sel = taskId === ADHOC_ID ? '.task-cell[data-entity="no-task"]' : `.task-cell[data-taskid="${CSS.escape(taskId)}"]`;
  document.querySelector(sel)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}

// Show a task's tile: the grid, the tile out of the tray if it was minimised,
// scrolled into view with the restore pulse. A task that is not on the live
// board (archived, deleted) toasts instead.
function openTaskInBoard(taskId) {
  setView('grid');
  if (!currentOrder().includes(taskId)) { toast('Task is not on the board', true, { snooze: false }); return false; }
  // A maximised session pane or an open diff panel hides #grid entirely.
  if (maximized) setMaximized(false);
  if (isDiffPanelOpen()) closeDiffPanel();
  if (minimisedIds.has(taskId)) unminimise(taskId);
  // The diff panel keeps #grid hidden through its slide-out; flashing renders
  // the grid, which must be measurable first.
  const reveal = () => {
    if (currentView !== 'grid' || maximized || gridHidden()) return;
    flashRestoredTask(taskId);
    scrollTaskIntoView(taskId);
  };
  if (gridHidden()) setTimeout(reveal, 300); else reveal();
  return true;
}

// Lazy + memoised so <script> load order can't break module init: window.markdownit
// is only read on first render, by which point the classic vendor <script> has run.
let renderMarkdown;
let extFileViewer;
const migrateSoundPreference = createSoundMigration();

const extApi = {
  board: boardTargets,
  railButtons,
  sessionPanel,
  send,
  // Backs `api.act`; slots binds the id, so only `ext.<own id>.*` is reachable.
  act: (extId, name, opts) => deckAct(`ext.${extId}.${name}`, opts),
  // Backs `api.act`'s `deck` option: the call goes to that deck alone.
  actOnDeck: (deckId, extId, name, opts) => deckActOn(deckId, `ext.${extId}.${name}`, opts),
  // Backs `api.styles()`.
  styles: loadedStyles,
  markdownPreview: (md) => (renderMarkdown ||= createRenderer(window.markdownit))(md),
  selectedSessionId: () => sessionIdOf(selectedCard),
  requestPanelRender: () => { if (selectedCard) renderPanel(selectedCard); },
  // Show a card from an extension's own view (a job's session, say): the board's
  // grid, selected if it is there, otherwise resumed and selected when the next
  // graph brings it back — the same sequence as a Search result's Restore. openTask is the
  // task counterpart. They are the only board navigation an extension has;
  // slots.apiFor exposes them and has already refused anything that is not an id.
  openSession: (sessionId) => openSessionInBoard(sessionId),
  // openSession, then the card's diff panel; slots.apiFor has wrapped onClose
  // and checked `open`, the `{ mode, prUrl }` the panel opens on.
  openDiff: (sessionId, { onClose, open = null } = {}) => openSessionInBoard(sessionId, { diff: true, onClose, open }),
  openTask: openTaskInBoard,
  // Tuck a task tile into the tray, as its header's Minimise does. Only a tile
  // on the live board counts (an archived or unknown id would sit in the
  // minimised set until the next prune), and minimise() itself refuses the last
  // visible tile — so report whether the tile really went.
  setMinimisedTasks,
  minimiseTask: (taskId) => {
    if (!currentOrder().includes(taskId) || minimisedIds.has(taskId)) return false;
    minimise(taskId);
    return minimisedIds.has(taskId);
  },
  // Backs `api.openFile`; slots has checked the capability and bound the id.
  openExtFile: (extId, p) => (extFileViewer ||= createExtFileViewer({ document, act: deckAct, renderMarkdown: (md) => extApi.markdownPreview(md) })).open(extId, p),
  // Backs `api.images.stage`.
  stageImage: (file) => extImageStaging.stage(file),
  // Back `api.earlyAdopter`; slots binds the id.
  earlyAdopterFor: (extId) => extEarlyAdopter.get(extId),
  setEarlyAdopter: setEarlyAdopterAcked,
  // Backs `api.updateStatus()`; slots binds the id.
  updateStatusFor: (extId) => extUpdateStatusFor(extId, { mode: autoUpdate, background: extBgUpdates, checkAll: extUpdateStatuses, checkAllAt: extUpdatesCheckedAt }),
  // Back `api.updateStatus.core()` and `api.updateStatus.openSettings(tab)`.
  coreUpdateAvailable: () => coreUpdateAvailable(),
  openSettingsTab: (tab) => openSettings(tab),
  // Backs `api.agents()`; slots hands each caller a deep copy.
  agents: () => availableAgents,
  modelFront: MODEL_FRONT,
  // Backs slots' per-extension `api.settings()`, which binds the id.
  settingsFor: (extId) => latestExtensions.find((e) => e.id === extId)?.settingValues,
  // Backs `api.settings.set` (slots binds the id). Sent through the RAW send
  // on purpose — ext-setting-set is core's handler, never an extension's own
  // type — which is safe only because the id is forced by slots and the server
  // validates against that manifest's defs.
  setExtSetting: setExtSettingAcked,
  // Backs `api.cards.renderSample`.
  renderSampleCard,
  // Backs `api.openDispatch`: the dispatch modal as a promise.
  openDispatchAcked,
  // Backs `api.dispatch.submit` (throws; slots turns that into a rejection).
  submitDispatchFromExt,
  // Backs `api.runtimes()`: the Runtime select's options, each with the agents it takes.
  runtimes: listDispatchRuntimes,
  // Back `api.ui.notify`/`withdraw`; slots forces the owner to the caller.
  notify: (owner, opts) => notifications.show(owner, opts),
  withdrawNotification: (owner, id) => notifications.withdraw(owner, id),
  // Backs `api.ui.toast`: the board's own stack, so it shows on every view.
  // `owner` is forced by slots; the stack sets every string as text.
  toast: (_owner, o) => toast(o.text, o.severity, { actions: o.actions, details: o.detail }),
  // Backs `api.requestBoardRender`: the task.body counterpart of
  // requestPanelRender, for content that changes a tile's size.
  requestBoardRender: () => { if (currentView === 'grid' && !gridEditing()) renderGrid(); },
  // Backs `api.mountSession`; slots has checked the element and the id and
  // bound the extension. Lent at once if the element's view is on screen
  // (or not in the document yet), otherwise parked until it is.
  mountSession: (extId, el, sessionId, { onMaximize = null, view = null, open = null } = {}) => {
    const host = extViewHosts.get(currentView);
    const active = el.isConnected ? Boolean(host?.contains(el)) : isExtView(currentView);
    return sessionEmbed.mount(el, sessionId, { extId, onMaximize, view, open, active });
  },
};

// ── api.mountSession: the board's session panel inside an extension view ────
// session-embed.js moves the nodes; these say what showing and letting go mean.
// While lent, main.session-embedded keeps the board's resize handle out of it.
const sessionEmbed = createSessionEmbed({
  document,
  parts: () => ({
    sidebar: document.getElementById('sidebar'),
    diffPanel: document.getElementById('diff-panel'),
    diffAnchor: document.getElementById('term-wrap'),
  }),
  show: showEmbeddedSession,
  cardOf,
  release: releaseEmbeddedSession,
});

// Let go of the lent panel: parked (its view went off screen) or dropped. A
// diff open on the embed's session is kept as the owner's next view, on the
// scope it showed, so unpark reopens on Diff where the human left it.
function releaseEmbeddedSession(o) {
  if (isDiffPanelOpen()) {
    if (diffPanelCard() === o.card) { o.view = 'diff'; o.open = diffPanelScope(); }
    closeDiffPanel();
  }
  if (pendingSelect === o.card) pendingSelect = null;
  if (selectedCard) deselectSession(); else hideSidebar();
  document.querySelector('main').classList.remove('session-embedded');
}

// A live session is selected as a card click would; a dormant one is resumed
// first, as its card does; one that is not on the board at all (archived) is
// restored and selected when the next graph brings it back (tryFulfillPending).
function showEmbeddedSession(card, o) {
  document.querySelector('main').classList.add('session-embedded');
  o.wrap?.classList.remove('pending');
  const s = sessionByCard(card);
  if (s && !s.managed) { resumeDormant(card); applyEmbedView(o); return; }
  if (s) { selectSession(card); applyEmbedView(o); return; }
  if (selectedCard) deselectSession();
  if (isDiffPanelOpen()) closeDiffPanel();
  o.wrap?.classList.add('pending');
  showSidebar();
  document.getElementById('panel').innerHTML = '<div class="panel-empty">Restoring…</div>';
  setPendingLink(o.sessionId);
  send({ type: 'resume', sessionId: o.sessionId });
}

// The view a mount or show asked for (`{ view: 'diff' }`, with the `open` scope
// it opens on), applied once the session is selected and then forgotten, as the
// panel's own Diff button does.
function applyEmbedView(o) {
  if (o.view !== 'diff') return;
  const open = o.open || null;
  o.view = null;
  o.open = null;
  openDiffPanel(o.card, open);
  renderPanel(o.card);
}

// Lend the panel to the current view if it holds the embed's element, take it
// back otherwise. Called on every view switch and graph tick, so an element
// dropped without unmount (its view re-drew over it) never strands the panel.
function syncSessionEmbed() {
  sessionEmbed.reclaimOrphan();
  const o = sessionEmbed.owner();
  if (!o) return;
  if (extViewHosts.get(currentView)?.contains(o.el)) sessionEmbed.unpark();
  else sessionEmbed.park();
}

// api.openDispatch({ taskId, intent, lockTask, cwd, images }): open the dispatch
// modal as openDispatch does; resolves with the `dispatched` ack once the human
// launches, null if they cancel or a later call supersedes this one, and rejects
// when a launch is already awaiting its ack (see dispatch-waiter.js). `cwd`
// prefills the folder and `images` (names from api.images.stage) become chips.
function openDispatchAcked({ taskId = null, intent = '', lockTask = false, cwd = '', images = [] } = {}) {
  const unpickable = taskDeckUnpickable(taskId);
  if (unpickable) { toast(`${unpickable} is unreachable`, true); return Promise.resolve(null); }
  return dispatchWaiter.open(() => openDispatch(taskId, {
    ...(intent ? { intent } : {}), ...(cwd ? { cwd } : {}), ...(images.length ? { images } : {}), lockTask,
  }));
}

// Pending api.settings.set promises, by reqId, settled by `ext-setting-result`.
const extSettingPending = new Map();
let extSettingSeq = 0;
function setExtSettingAcked(extId, key, value) {
  const reqId = `s${++extSettingSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      extSettingPending.delete(reqId);
      reject(new Error('Saving the setting timed out'));
    }, 10000);
    extSettingPending.set(reqId, {
      resolve: () => {
        // Optimistic, like the detail pane's settings rows: the next graph carries the same value.
        const live = latestExtensions.find((e) => e.id === extId);
        if (live) live.settingValues = { ...(live.settingValues || {}), [key]: value };
        resolve();
      },
      reject,
      timer,
    });
    send({ type: 'ext-setting-set', id: extId, key, value, reqId });
  });
}
// api.earlyAdopter.set, the same way: settled by `ext-early-adopter-result`.
const extEarlyAdopterPending = new Map();
function setEarlyAdopterAcked(extId, on) {
  const reqId = `e${++extSettingSeq}`;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      extEarlyAdopterPending.delete(reqId);
      reject(new Error('Saving the early-adopter choice timed out'));
    }, 10000);
    extEarlyAdopterPending.set(reqId, {
      resolve: (stored) => {
        const facts = extEarlyAdopter.get(extId);
        if (facts) extEarlyAdopter.set(extId, { ...facts, enabled: stored });
        resolve(stored);
      },
      reject,
      timer,
    });
    send({ type: 'ext-set-early-adopter', id: extId, on, reqId });
  });
}
function settleEarlyAdopter(msg) {
  const p = extEarlyAdopterPending.get(msg.reqId);
  if (!p) return;
  extEarlyAdopterPending.delete(msg.reqId);
  clearTimeout(p.timer);
  if (msg.ok) p.resolve(msg.on === true); else p.reject(new Error(String(msg.error || 'Early-adopter choice refused')));
}
function settleExtSetting(msg) {
  const p = extSettingPending.get(msg.reqId);
  if (!p) return;
  extSettingPending.delete(msg.reqId);
  clearTimeout(p.timer);
  if (msg.ok) p.resolve(); else p.reject(new Error(String(msg.error || 'Setting refused')));
}

// Live sample cards (api.cards.renderSample): host `.card-meta-ext` → the
// fake session and that preview's own hidden set. mountCardPills reconciles
// them in the SAME syncHosts call as the board's hosts — separately, each
// render would tear down the other's pills.
const sampleHosts = new Map();
function pruneSampleHosts() {
  for (const host of [...sampleHosts.keys()]) if (!host.isConnected) sampleHosts.delete(host);
}
function renderSampleCard(el, _extId, hidden) {
  if (!el) return;
  pruneSampleHosts();
  el.innerHTML = sessionCardHtml(SAMPLE_SESSION, { ...cardCtx(), hiddenChips: hidden, selectedCard: null }, { expanded: true });
  // Inert: never wired (no wireGridEvents), not focusable, not clickable.
  const card = el.querySelector('.session-card');
  if (card) {
    card.style.pointerEvents = 'none';
    card.removeAttribute('tabindex');
    card.removeAttribute('role');
    card.setAttribute('draggable', 'false');
    card.setAttribute('aria-hidden', 'true');
  }
  const host = el.querySelector('.card-meta-ext');
  if (host) sampleHosts.set(host, { session: SAMPLE_SESSION, hidden });
  mountCardPills(document);
}
const clientExtensions = createClientExtensionLoader(slots, { api: extApi, pairs: pairsWithDeck });
// A board half is mounted only when the deck lists its id with the same
// boardApi (an entry without one pairs with the API the deck serves). Before
// the descriptor has answered there is nothing to pair against, so it loads;
// an id the descriptor does not list yet waits for the refresh that follows.
function pairsWithDeck(entry) {
  const listed = deck.descriptor()?.extensions;
  if (!Array.isArray(listed)) return true;
  const mine = listed.find((e) => e?.id === entry.id);
  if (!mine) return null;
  const want = boardApiWanted(entry.id);
  return want == null || mine.boardApi === want;
}
// The boardApi a deck must list an extension with for this board's half of it
// to pair: the half's own, else the API this board serves.
function boardApiWanted(extId) {
  const entry = extClientManifest.find((e) => e?.id === extId);
  return entry ? (entry.boardApi ?? hostApiVersion) : null;
}
// The `extensions` connect message announces which extensions ship a client
// module and where it lives; `graph.extensions[].enabled` (re-read from config
// server-side every rebuild) is what decides whether each one is actually
// mounted right now. Keeping the announcement here is what lets a settings flip
// mount or unmount without a reload — see syncClientExtensions.
let extClientManifest = [];

// Bring the mounted client extensions in line with what the server says is on.
// Called from both inputs — the connect announcement and every graph — because
// either can move first: a reconnect re-announces before any graph arrives, and
// a settings flip changes only `enabled` on a graph the manifest already covers.
// Nothing is awaited by the caller: one extension failing to import must never
// hold up a render, and the loader already reports and drops it.
function syncClientExtensions() {
  // Extension runtimes ride graph.extensions, not the client module, so they
  // follow every enable/disable/quarantine whether or not the extension ships
  // a browser half at all.
  syncExtRuntimeOptions();
  // An update (and the restart after it) re-announces a mounted id with new
  // asset URLs; the old module can't be swapped out in place, so start over.
  if (clientExtensions.staleIds(extClientManifest).length) { location.reload(); return; }
  const enabled = new Set(latestExtensions.filter((e) => e.enabled).map((e) => e.id));
  let unmounted = false;
  for (const { id } of extClientManifest) {
    if (!enabled.has(id) && clientExtensions.unload(id)) unmounted = true;
  }
  // And anything still mounted that the manifest no longer lists at all — an
  // uninstall drops the id from BOTH the announcement and the graph, so the
  // loop above never sees it and its DOM would sit there until a reload.
  for (const id of clientExtensions.loadedIds()) {
    if (!extClientManifest.some((e) => e.id === id) && clientExtensions.unload(id)) unmounted = true;
  }
  // A panel re-render is what draws the gap the unmount left, and what gives a
  // freshly-loaded contribution its host to mount into.
  if (unmounted) { extApi.requestPanelRender(); extApi.requestBoardRender(); renderExtViews(); syncDispatchExtFields(); }
  trackExtLoad(clientExtensions.load(extClientManifest.filter((e) => enabled.has(e.id)))
    .then((changed) => { if (changed) { extApi.requestPanelRender(); extApi.requestBoardRender(); renderExtViews(); syncDispatchExtFields(); } }));
}
let sessionsDir = '';
let homeDir = ''; // server's home dir, so scratch paths display ~-collapsed
let proposedCwd = ''; // absolute scratch path shown (~-collapsed) for the open dialog

let dispatchMode = 'standard'; // 'standard' | 'workflow' — the dispatch modal's selected mode card
let modalMode = 'launch';  // 'launch' | 'schedule-create' | 'schedule-edit' | 'subagent' — #modal is reused for all
let autoCompactTokens;
let autoCompactAgent = 'claude';
let editingScheduleId = null; // the schedule being edited in 'schedule-edit' mode
let subagentModalReq = null; // { sessionId, subagentId } — the in-flight fetch, to correlate its async reply
let scheduleAction = 'dispatch'; // 'dispatch' | 'session' — a schedule's action kind
// The dialog is minimised to #dispatch-minimized (see minimizeDispatch).
let dispatchMinimized = false;
const minimizedEl = document.getElementById('dispatch-minimized');
let latestSchedules = { schedules: [] };
let wtBranchEdited = false;
let wtFolderEdited = false;
let modelEdited = false;   // user explicitly picked a model — don't clobber it on repopulate
let effortEdited = false;  // user explicitly picked an effort — preserve across repopulate if still offered
let reviewMode = false;    // true while the dispatch dialog is open as a review session (peerReviewSession())
// The source session id when the dispatch dialog was opened via "Review session"
// (or any future opener passing opts.parentSession) — implicit context from how
// the dialog opened, not a user-facing toggle. Reset alongside reviewMode.
let parentSessionId = null;
let wtValidation = null;   // last {ok, repoName, repoRoot, reason} for wtLastCwd
let wtLastCwd = null;      // cwd wtValidation belongs to (stale once cwd changes)
let wtPending = false;     // a worktree dispatch is awaiting ack
// The promise behind api.openDispatch() (dispatch-waiter.js holds the rules).
const dispatchWaiter = createDispatchWaiter();
const launchDraft = createLaunchDraft();
const copyPrompt = (text) => copyPromptText(text, { toast });

// Available agents + their models, replaced by the server's `agents` message on
// connect (the lists are the server's live model catalogs — never copied here).
let availableAgents = [];
// The deck the open new-session dialog starts its session on: another deck's
// id, or null for the board's own. Only a launch picks another deck.
let dispatchDeck = null;
// The deck whose agents #m-model lists now.
let modelSelectDeck = null;
// The agents the dialog offers: on another deck, those the picked runtime runs there.
function dispatchRuntime() {
  const runtimes = deckRuntimes(remoteDecks.entryFor(dispatchDeck)?.descriptor);
  return runtimes.find((r) => r.id === document.getElementById('m-runtime').value) || runtimes[0];
}
function dispatchAgentList() {
  if (!dispatchDeck) return availableAgents;
  const runtime = dispatchRuntime();
  return availableAgents.filter((a) => deckRunsAgent([runtime], a.id));
}
const noDispatchAgent = () => Boolean(dispatchDeck) && dispatchAgentList().length === 0;

// A deck re-reads which agent CLIs it has on each GET /deck, so the dialog
// re-reads the picked deck's descriptor to see one installed since it connected.
function refreshDispatchDeckAgents() {
  const deckId = dispatchDeck;
  const client = deckId && remoteDecks.clientFor(deckId);
  if (!client) return;
  client.refresh().then(() => {
    if (dispatchDeck !== deckId || modal.classList.contains('hidden')) return;
    syncDispatchRuntimes();
    populateModelSelect();
    syncRuntimeToggle();
    dispatchModelPicker?.sync();
    renderWorktreeState();
  });
}

let dispatchModelPicker = null;

function currentDispatchPick() {
  const model = document.getElementById('m-model');
  return { agent: model.options[model.selectedIndex]?.dataset.agent, model: model.value, effort: document.getElementById('m-effort').value };
}

function rememberedDispatchPick() {
  try { return readDispatchPick(localStorage); } catch { return null; }
}

function rememberDispatchPick() {
  try { saveDispatchPick(localStorage, currentDispatchPick()); } catch {}
}

function applyDispatchPick(explicit) {
  const pick = dispatchPick(dispatchAgentList(), rememberedDispatchPick(), explicit);
  if (!pick) return;
  const model = document.getElementById('m-model');
  model.selectedIndex = [...model.options].findIndex((o) => o.value === pick.model && o.dataset.agent === pick.agent);
  modelEdited = true;
  populateEffortSelect();
  document.getElementById('m-effort').value = pick.effort;
  effortEdited = true;
}

function populateModelSelect() {
  const sel = document.getElementById('m-model');
  if (!sel) return;
  const prev = modelEdited ? currentDispatchPick() : undefined;
  sel.innerHTML = '';
  modelSelectDeck = dispatchDeck;
  const agents = dispatchAgentList();
  const single = agents.length === 1;
  for (const a of agents) {
    const parent = single ? sel : document.createElement('optgroup');
    if (!single) { parent.label = a.label; sel.appendChild(parent); }
    for (const m of a.models) {
      const opt = document.createElement('option');
      opt.value = m.value;
      opt.textContent = m.label;
      opt.dataset.agent = a.id;
      if (m.default && a.id === agents[0]?.id) opt.selected = true;
      parent.appendChild(opt);
    }
  }
  // Preserve only a user's explicit choice across a repopulate; otherwise let the
  // server-marked default win (the seed's default must not clobber it on first load).
  applyDispatchPick(prev);
  modelEdited = Boolean(prev);
  syncNoAgentState();
  syncQuickLaunch();
  populateEffortSelect();
  syncAutoCompactPresets();
}

function syncNoAgentState() {
  const none = noDispatchAgent();
  document.getElementById('m-model-picker').classList.toggle('hidden', none);
  const note = document.getElementById('m-no-agents');
  note.classList.toggle('hidden', !none);
  if (none) note.textContent = dispatchRuntime().id === 'local' ? 'No agent is installed on this deck.' : `No agent is installed for ${dispatchRuntime().label} on this deck.`;
}

function syncAutoCompactPresets() {
  const modelSel = document.getElementById('m-model');
  const agent = modelSel?.options[modelSel.selectedIndex]?.dataset.agent ?? 'claude';
  const available = new Set(autoCompactPresetTokens(agent));
  document.querySelectorAll('.auto-compact-preset').forEach((button) => {
    const tokens = button.dataset.autoCompactTokens;
    const visible = tokens === '' || available.has(Number(tokens));
    button.classList.toggle('hidden', !visible);
    const selected = tokens === '' ? autoCompactTokens == null : Number(tokens) === autoCompactTokens;
    button.classList.toggle('on', selected);
    button.setAttribute('aria-pressed', selected ? 'true' : 'false');
  });
}

// The effort levels depend on the agent that owns the selected model (agent is
// folded into the model optgroups), so this repopulates whenever the model changes.
// A leading blank option means "pass nothing" → the agent's own default effort.
function populateEffortSelect() {
  const eff = document.getElementById('m-effort');
  const modelSel = document.getElementById('m-model');
  if (!eff || !modelSel) return;
  const prev = eff.value;
  const agentId = modelSel.options[modelSel.selectedIndex]?.dataset.agent ?? 'claude';
  const agent = availableAgents.find((a) => a.id === agentId);
  const efforts = effortsOf(agent, agent?.models.find((m) => m.value === modelSel.value));
  eff.innerHTML = '';
  const def = document.createElement('option');
  def.value = '';
  def.textContent = 'Auto';
  eff.appendChild(def);
  for (const e of efforts) {
    const opt = document.createElement('option');
    opt.value = e.value;
    opt.textContent = e.label;
    eff.appendChild(opt);
  }
  // Keep an explicit pick only if the (possibly new) agent still offers it; else
  // fall back to Default rather than stranding a level the agent can't take.
  if (effortEdited && prev && efforts.some((e) => e.value === prev)) eff.value = prev;
  else eff.value = '';
  dispatchModelPicker?.sync();
}

// The three models offered as one-click "Launch with X" shortcuts (⌘1–⌘3). Derived
// from the user's own history: every session persists the model it launched with
// (carried onto board + history nodes), so we rank by how often each was chosen.
// Opus/Sonnet/Fable backfill any empty slot so a fresh install still shows three buttons.
const QUICK_LAUNCH_FALLBACK = ['opus', 'sonnet', 'fable'];
let quickLaunchModels = [...QUICK_LAUNCH_FALLBACK];
// Recompute the top-3 most-used models from live + archived sessions. Only models
// still offered in the current list count (a retired model can't be a launch target).
function computeQuickLaunchModels() {
  const offered = new Set(dispatchAgentList().flatMap((a) => a.models.map((m) => m.value)));
  const counts = new Map();
  for (const s of [...latestSessions, ...latestHistory]) {
    const m = s.model;
    if (m && offered.has(m)) counts.set(m, (counts.get(m) || 0) + 1);
  }
  const ranked = [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([m]) => m);
  const picks = [];
  for (const m of [...ranked, ...QUICK_LAUNCH_FALLBACK]) {
    if (offered.has(m) && !picks.includes(m)) picks.push(m);
    if (picks.length === 3) break;
  }
  quickLaunchModels = picks;
}
// The bare model name for a value, drawn from the live model list so it tracks the
// server's labels; strips the " · <context>" suffix and falls back to the raw value.
function modelShortLabel(value) {
  for (const a of availableAgents) {
    const m = a.models.find((x) => x.value === value);
    if (m) return (m.label.split('·')[0] || '').trim() || value;
  }
  return value;
}
// A play glyph in the Launch button's accent colour marks each quick button as a
// launch action, standing in for the old "Launch with" text.
const QUICK_LAUNCH_ICON = '<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="currentColor"><path d="M7 4.5v15a1 1 0 0 0 1.5.86l12-7.5a1 1 0 0 0 0-1.72l-12-7.5A1 1 0 0 0 7 4.5z"/></svg>';
// Label the three quick-launch buttons from the current model list, and hide the whole
// group outside launch mode (schedule mode reuses #modal but has no "launch now").
function syncQuickLaunch() {
  const wrap = document.getElementById('m-quick-launch');
  if (!wrap) return;
  wrap.classList.toggle('hidden', scheduleMode());
  computeQuickLaunchModels();
  [1, 2, 3].forEach((n, i) => {
    const btn = document.getElementById(`m-quick-${n}`);
    const value = quickLaunchModels[i];
    if (!btn) return;
    // Fewer than three offered models (e.g. a trimmed model list) leaves a slot empty.
    btn.style.display = value ? '' : 'none';
    if (!value) return;
    const name = modelShortLabel(value);
    btn.innerHTML = `${QUICK_LAUNCH_ICON}${esc(name)} <span class="kbd">⌘${i + 1}</span>`;
    btn.title = `Launch with ${name} (⌘${i + 1})`;
  });
}
// One-click launch on a specific model: point the select at it (marking it an
// explicit choice) and run the normal dispatch path so worktree/validation still apply.
function quickLaunch(value) {
  if (modal.classList.contains('hidden') || scheduleMode()) return;
  const sel = document.getElementById('m-model');
  const opt = [...sel.options].find((o) => o.value === value);
  if (!opt) return;
  sel.value = value;
  modelEdited = true;
  populateEffortSelect();
  rememberDispatchPick();
  syncRuntimeToggle();
  submitDispatch();
}

// The bar word for the left status bar, mirroring the displayed state. Dormant
// (no live tmux) wins regardless of the frozen `idle` the server reports for it.
function barWord(s) {
  // Every dormant card — suspended, crashed, or rebooted — needs the same action:
  // click to resume. So the bar word is the affordance ('resume'), not the cause.
  // A restarting card is only momentarily unmanaged (tmux down between kill and
  // relaunch); keep its normal word rather than flashing 'resume' for that window.
  if (!s.managed && !s.restarting) return 'resume';
  // An autopilot run shows its current phase in the bar, winning over every live
  // word (busy/idle/reply/unread/done) but not over the dormant resume affordance.
  const phase = workflowPhaseLabel(s.workflow);
  if (phase) return phase;
  // needs-you (red) outranks a manual unread bookmark — a live block beats a cue.
  if (s.status === 'needs-you') return waitingStatusWord(s.waitingReason);
  if (unread.has(s.sessionId)) return 'unread';
  if (justFinished.has(s.sessionId)) return 'done';
  return STATUS_WORDS[displayStatus(s)] || '?';
}


function applyGraph(graph) {
  latestSessions = graph.sessions || [];
  // history is the one key the server may leave OUT: it's the archive of every
  // session ever set aside and it changes a handful of times a day against a ~2s
  // broadcast, so it rides only the ticks that change it (server/deck/state.js).
  // Keyed on PRESENCE, never truthiness — purging the last archive sends a real
  // empty array, and `|| []` would read that as "unchanged" and never clear.
  if ('history' in graph) latestHistory = graph.history || [];
  latestTasks = graph.tasks || { tasks: [], assignments: {} };
  if (currentView === 'search') refreshSearchTaskFilter();
  latestSchedules = graph.schedules || { schedules: [] };
  migrateLegacySettings(graph.legacyBoardSettings);
  trustCodexLaunchCwd = graph.trustCodexLaunchCwd !== false;
  trustClaudeLaunchCwd = graph.trustClaudeLaunchCwd !== false;
  autoFixPrChecksDefault = graph.autoFixPrChecksDefault !== false;
  mailWakesDormant = graph.mailWakesDormant === true;
  suppressNudgedPrToasts = graph.suppressNudgedPrToasts !== false;
  prModelFooter = graph.prModelFooter !== false;
  defaultSessionCwd = typeof graph.defaultSessionCwd === 'string' ? graph.defaultSessionCwd : '';
  defaultRuntime = typeof graph.defaultRuntime === 'string' && graph.defaultRuntime ? graph.defaultRuntime : 'local';
  ownRuntimeOffer = Array.isArray(graph.runtimeOffer) ? graph.runtimeOffer : [];
  backgroundModel = graph.backgroundModel && typeof graph.backgroundModel === 'object' ? graph.backgroundModel : null;
  codexPolicyDefaults = graph.codexPolicyDefaults && typeof graph.codexPolicyDefaults === 'object' ? { ...CODEX_POLICY_FALLBACK, ...graph.codexPolicyDefaults } : { ...CODEX_POLICY_FALLBACK };
  const prevAutoUpdate = autoUpdate;
  autoUpdate = graph.autoUpdate || 'notify';
  if (autoUpdate !== prevAutoUpdate) slots.updateStatusChanged();
  refreshSessionsAfterUpdate = graph.refreshSessionsAfterUpdate === true;
  const prevSettingValues = new Map(latestExtensions.map((e) => [e.id, JSON.stringify(e.settingValues || {})]));
  latestExtensions = Array.isArray(graph.extensions) ? graph.extensions : [];
  noteExtClientFacts(latestExtensions);
  // api.settings.onChange: only an extension whose values actually moved.
  for (const e of latestExtensions) {
    const was = prevSettingValues.get(e.id);
    if (was !== undefined && was !== JSON.stringify(e.settingValues || {})) slots.settingsChanged(e.id, e.settingValues || {});
  }
  setExtensionDefs(latestExtensions);
  // An open panel follows the list, but ONLY when the list itself changed: this
  // runs on every ~2s graph tick, and a blind re-render would wipe a half-typed
  // git URL out of the install field. The signature is the serialised list for
  // the same reason the deck state stream compares serialised history — anything
  // narrower has to be kept in step with the server's record by hand.
  //
  // Load-bearing after a RESTART: `config` (which clears the pending-removal
  // note) is the first frame of a reconnect and the fresh graph arrives after
  // it, so without this the panel re-drew the just-uninstalled extension as an
  // ordinary installed row and kept it there until a manual page refresh.
  //
  // The signature deliberately EXCLUDES settingValues: the detail pane's
  // settings fields hold what a human is part-way through typing, and a value
  // landing (often their own) must not rebuild them from under them. A value
  // changed in ANOTHER tab catches up on the next remount.
  const extSignature = JSON.stringify(latestExtensions.map(({ settingValues, ...rest }) => rest));
  if (extSignature !== lastExtSignature) {
    lastExtSignature = extSignature;
    remountExtensions();
  }
  // A quarantined BUILTIN is a repo bug, and without this it reads as a feature
  // that quietly vanished — the settings row carries the reason, but nobody
  // opens Settings to find out why something they never turned off is gone.
  // Deliberately NO "dismiss for today": an installed extension's quarantine
  // stays on its own row (and raises nothing here), so anything that reaches
  // this banner is Agent Wrangler's own fault and must stay visible until fixed.
  // Boot-fixed, so re-asserting it on every graph is idempotent.
  quarantinedBuiltins = Array.isArray(graph.quarantinedBuiltins) ? graph.quarantinedBuiltins : [];
  const hadToolSchemaFailures = toolSchemaFailures.length > 0;
  toolSchemaFailures = Array.isArray(graph.toolSchemaFailures) ? graph.toolSchemaFailures : [];
  if (hadToolSchemaFailures && !toolSchemaFailures.length && !fdBannerActive) hideSystemBanner();
  const hadMissingFiles = missingExtensionFiles.length > 0;
  missingExtensionFiles = Array.isArray(graph.missingExtensionFiles) ? graph.missingExtensionFiles : [];
  if (hadMissingFiles && !missingExtensionFiles.length && !fdBannerActive) hideSystemBanner();
  const hadRestartPending = restartPendingExts.length > 0;
  const pending = (graph.extensions || []).filter((e) => e.restartPending);
  restartPendingExts = pending.map((e) => e.label || e.id);
  // The banner's × dismissal is keyed to exactly these installed commits, so
  // dismissing one update never hides a later one (the reason this banner was
  // first made undismissable).
  restartPendingKey = pending.map((e) => `${e.id}@${e.installedSha}`).sort().join(',');
  if (hadRestartPending && !restartPendingExts.length && !fdBannerActive) hideSystemBanner();
  // Unlike the quarantine line this one can clear while the page is open (the
  // Restart tmux button), and syncStandingBanner only ever shows, so hide it here.
  const wasStale = staleGuiSession;
  staleGuiSession = graph.staleGuiSession || null;
  if (wasStale && !staleGuiSession && !fdBannerActive) hideSystemBanner();
  syncStandingBanner();
  latestGraph = graph;
  // `enabled` is live server-side, so this is where a settings flip becomes a
  // mount or an unmount. After `latestGraph` is assigned, because the render it
  // can ask for reads that — and before the renderPanel further down, so the
  // panel is drawn against the contributions that survive this tick.
  if (latestExtensions.some((e) => e.id === 'sounds')) migrateSoundPreference(send);
  extGraphSeen = true;
  syncClientExtensions();
  // After the sync above, so the Settings row offers exactly what #m-runtime does.
  setRuntimeOptions([...document.getElementById('m-runtime').options].filter((o) => !o.dataset.unavailable).map((o) => ({ value: o.value, label: o.dataset.label || o.textContent })));
  // Every `view` contribution gets this graph. AFTER syncClientExtensions, so a
  // view that has only just registered is updated in the same tick it appears
  // rather than staying blank until the next one — and unconditionally, because
  // a view is a whole pane with no other render path of its own.
  updateExtViews();
  syncSessionEmbed();
  trackJustFinished(latestSessions);
  refreshInputGates();
  // The Schedules panel is data-driven off the live rebuild (no server timer) —
  // re-render it whenever it's open so toggles/edits/fires reflect at once.
  if (!document.getElementById('schedules-modal').classList.contains('hidden')) renderSchedules();

  // Skip the board while maximized OR diffing: both make #grid display:none, so
  // renderGrid would measure zero width/height and compute a collapsed layout — one
  // column, since columnsForWidth floors a zero width to 1 (setMaximized and
  // closeDiffPanel each re-render once #grid has real dimensions again).
  // Also skip while a card menu is open — replacing #grid's innerHTML resets any
  // scrolled task list's scrollTop to 0, and restoring it fires a real 'scroll'
  // event that would otherwise close the menu right back out from under the user
  // on every ~4s poll (closeCardMenu re-renders to catch up once it's dismissed).
  renderGridIfVisible();
  refreshFolderList();

  tryFulfillScheduledFocus();
  tryFulfillPending();

  const active = document.activeElement;
  const editing = active && active.id === 'rename-input';
  if (selectedCard && !editing) {
    const sel = sessionByCard(selectedCard);
    // The return half of the needs-you round trip, checked BEFORE renderPanel so
    // the panel it draws already shows the view we are switching to (otherwise
    // the Chat/Terminal toggle would render one tick behind the pane it labels).
    // applySessionView routes through renderSidebar, the single place that
    // decides which view shows — so this also gets the terminal torn down for
    // free rather than leaving one attached behind the hidden pane.
    if (sel && shouldReturnToChat({
      armedFor: chatHandoffFor,
      selected: selectedCard,
      status: displayStatus(sel),
      view: viewForSession(selectedCard),
    })) {
      disarmChatHandoff();
      setSessionView(selectedCard, 'chat');
      applySessionView(selectedCard);
    }
    renderPanel(selectedCard);
    if (sel && holdForRestart(sel)) {
      // spinner held — don't attach the dying pane
    } else if (sel && sel.managed && viewForSession(selectedCard) !== 'chat' && (!current || current.card !== selectedCard)) {
      // viewForSession guard: renderSidebar's chat branch calls closeTerminal(), which
      // nulls `current` — without this check, the very next ~4s graph tick re-attaches
      // a terminal into the hidden #term-wrap. FitAddon can't measure a display:none
      // element, so xterm stays at its 80x24 default and /pty opens tmux attach at
      // cols=80&rows=24, squeezing the agent's REAL pane (and any co-attached terminal)
      // to 80 columns for as long as the chat view stays open — plus a stolen focus()
      // that silently clears the needs-you flash, and a leaked pty/socket per session.
      openTerminal(sel);
    }
  }
}

function setView(view) {
  awaitingExtView = null;
  if (currentView === 'search' && view === 'grid') clearSearch();
  currentView = view;
  // The diff panel overlays the board, so leaving grid must dismiss it. An
  // embedded one is the embed's to keep (syncSessionEmbed below).
  if (view !== 'grid' && isDiffPanelOpen() && !sessionEmbed.active()) closeDiffPanel();
  document.querySelectorAll('.layouts button').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  const gridEl = document.getElementById('grid');
  gridEl.classList.toggle('hidden', view !== 'grid');
  // renderGrid() re-adds focus-mode when grid is shown again.
  if (view !== 'grid') gridEl.classList.remove('focus-mode');
  const searchEl = document.getElementById('search');
  if (searchEl) searchEl.classList.toggle('hidden', view !== 'search');
  // Every extension view host, shown only when it is the current one. Done for
  // ALL of them on every setView rather than just the pair being swapped, so a
  // host created while another view was current starts hidden.
  for (const [key, host] of extViewHosts) host.classList.toggle('hidden', key !== view);
  syncSessionEmbed();
  if (selectedCard && (view === 'search' || (isExtView(view) && !sessionEmbed.active()))) {
    const previous = selectedCard;
    deselectSession();
    selectionBeforeView = previous;
  }
  if (view === 'grid') {
    const previous = selectionBeforeView;
    selectionBeforeView = null;
    if (previous && sessionByCard(previous)) selectSession(previous);
    else renderGrid();
  } else if (view === 'search') onEnterSearchView();
  // Mirror the view into the URL hash so a refresh re-lands here (Search is a
  // deep link, like a selected session). syncHash prefers the view over selection.
  syncHash();
}
function selectRailView(view) {
  setView(view !== 'grid' && currentView === view ? 'grid' : view);
}
document.querySelectorAll('.layouts button').forEach((btn) => {
  btn.addEventListener('click', () => selectRailView(btn.dataset.view));
});

// ── Extension views (slots.js `view`) ──────────────────────────────────────
// A view contribution gets a whole top-level pane of its own beside the board
// and Search, reached by its own rail button and its own #view= hash. All three
// — the button, the host, the route — are DERIVED from what is registered right
// now, so an extension toggled off takes its chrome with it and one toggled on
// gets it without a reload. Keyed `ext:<extId>:<id>`: a compound key is what
// keeps two extensions (or one extension's two views) from colliding in
// `currentView` and in the hash, and the `ext:` prefix is what tells every
// view-shaped check below that this is not one of the board's own.
const EXT_VIEW_PREFIX = 'ext:';
const extViewHosts = new Map(); // view key -> its host element in #ext-views
function isExtView(view) {
  return typeof view === 'string' && view.startsWith(EXT_VIEW_PREFIX) && extViewHosts.has(view);
}
function extViewKey(c) {
  return `${EXT_VIEW_PREFIX}${c.extId}:${c.id}`;
}

// Bring the rail buttons and the view hosts in line with the registered `view`
// contributions, then mount each one into its OWN host (`only`, see slots.js).
// Called from syncClientExtensions — the one place that learns an extension has
// loaded or been switched off — and deliberately not from a render path: this
// chrome changes on a toggle, not on a graph tick.
function renderExtViews() {
  const views = slots.contributions('view');
  const wanted = new Map(views.map((c) => [extViewKey(c), c]));
  const layouts = document.querySelector('.layouts');
  const container = document.getElementById('ext-views');
  if (!layouts || !container) return;
  for (const [key, host] of [...extViewHosts]) {
    if (wanted.has(key)) continue;
    extViewHosts.delete(key);
    host.remove();
    layouts.querySelector(`button[data-view="${CSS.escape(key)}"]`)?.remove();
    // The view we were looking at has just gone (its extension was switched
    // off): fall back to the board rather than leaving an empty <main>.
    if (currentView === key) setView('grid');
  }
  for (const [key, c] of wanted) {
    if (extViewHosts.has(key)) continue;
    const host = document.createElement('div');
    host.className = 'ext-view hidden';
    host.dataset.view = key;
    container.appendChild(host);
    extViewHosts.set(key, host);
    const btn = document.createElement('button');
    btn.dataset.view = key;
    btn.title = c.label;
    btn.setAttribute('aria-label', c.label);
    // The icon is markup from the extension's own client module — the same
    // trust level as the module itself, which already owns a whole pane — so
    // it goes in as HTML. A view with none gets its label's initial rather than
    // an invisible button.
    if (c.icon) btn.innerHTML = c.icon;
    else btn.textContent = c.label.slice(0, 1).toUpperCase();
    btn.addEventListener('click', () => selectRailView(key));
    layouts.appendChild(btn);
  }
  updateExtViews();
  // A deep link can land before the extension's module has loaded, so the hash
  // is re-read once its view finally exists (hashView refuses an unknown one).
  settleDeepView();
}

// A cold load of #view=ext:<id>:<view> names a view whose extension module has
// not loaded yet. The grid stays hidden meanwhile (awaitingExtView) so the board
// never flashes; this selects the view once it registers, or — when the
// extensions have finished loading without it (off, unknown) — falls back to the
// board and clears the hash.
let awaitingExtView = null;
let extGraphSeen = false;
let extLoadsInFlight = 0;
// A second sync mid-import resolves at once (the loader already marked the id
// loaded), so the verdict waits for every load in flight, not the first to settle.
function trackExtLoad(promise) {
  extLoadsInFlight++;
  return promise.finally(() => { if (--extLoadsInFlight === 0) settleDeepView(true); });
}
function settleDeepView(loaded = false) {
  const deep = hashView();
  if (deep && deep !== currentView && isExtView(deep)) { setView(deep); return; }
  if (!awaitingExtView) return;
  if (isExtView(awaitingExtView)) { setView(awaitingExtView); return; }
  if (!loaded || !extGraphSeen) return;
  releaseAwaitingView();
}
function releaseAwaitingView() {
  if (!awaitingExtView) return;
  awaitingExtView = null;
  document.getElementById('grid').classList.remove('hidden');
  renderGrid();
  syncHash();
}
const AWAITING_EXT_VIEW_TIMEOUT_MS = 10000;

// Hand every mounted view contribution the CURRENT graph. Split out of
// renderExtViews and called from applyGraph as well, because a view is the one
// slot with no render path of its own: the panel slots are updated from
// renderPanel and the card pills from wireGridEvents, but a view's host is
// created once and then nothing came back to it. Its `update(el, session,
// graph)` was effectively dead — syncHosts was already being handed
// latestGraph, which is what makes it clear that was an oversight and not a
// design — so a contribution could only ever render what the graph happened to
// say at mount, and went stale until a reload. A view is a whole pane; the one
// thing it must do is track the board.
//
// Only the syncHosts call, never renderExtViews' chrome reconciliation: that
// creates and destroys rail buttons and re-reads the hash for a deep link, none
// of which may happen on a ~4s tick.
function updateExtViews() {
  const wanted = new Map(slots.contributions('view').map((c) => [extViewKey(c), c]));
  const counts = new Map();
  slots.syncHosts('view', [...extViewHosts].map(([key, host]) => ({ host, only: wanted.get(key) })), extApi, latestGraph,
    (b) => counts.set(extViewKey(b), b.count));
  // Anything that reported NOTHING this round is cleared: a view with no
  // `badge`, one whose badge threw and was dropped mid-tick, and one that is
  // simply back to zero all land here, so a count can never outlive what
  // produced it (see slots.js reportBadges).
  for (const [key, c] of wanted) setExtViewBadge(key, c.label, counts.get(key) || 0);
}

// The rail badge for one view: CORE owns the element, the extension owns only
// the number. An extension could smuggle a badge into its `icon` markup —
// `renderExtViews` puts that in as HTML — but the rail is the board's chrome,
// so it would be positioning itself against a button core lays out, untested by
// anything here and re-invented by the next extension. The count goes in as
// text, same rule as every other third-party string, and is capped because the
// button is 40px wide and a four-digit count would burst it.
function setExtViewBadge(key, label, count) {
  const btn = document.querySelector(`.layouts button[data-view="${CSS.escape(key)}"]`);
  if (!btn) return;
  let span = btn.querySelector('.ext-view-badge');
  if (!count) {
    span?.remove();
    // The button's whole accessible name is its aria-label (the icon is
    // decorative markup), so the count has to live there too or it is invisible
    // to a screen reader.
    btn.setAttribute('aria-label', label);
    return;
  }
  if (!span) {
    span = document.createElement('span');
    span.className = 'ext-view-badge';
    btn.appendChild(span);
  }
  span.textContent = count > 99 ? '99+' : String(count);
  btn.setAttribute('aria-label', `${label} (${span.textContent})`);
}

// ── Task Grid view ─────────────────────────────────────────────────────────
const ADHOC_ID = 'adhoc';   // reserved order id for the movable Ad-hoc tile (see TaskStore.ADHOC)
// Sessions that finished (working→idle) and want your eyes. A persisted set, not
// a transient timer: the cyan alarm holds until you click the card (acknowledge),
// surviving a refresh or server restart. Membership changes only on a working→idle
// transition (add), an acknowledgement (remove), or the session leaving idle
// (remove) — see trackJustFinished and acknowledge.
const JUST_FINISHED_KEY = 'wrangler.justFinished';
const justFinished = (() => {
  try { return new Set(JSON.parse(localStorage.getItem(JUST_FINISHED_KEY)) || []); } catch { return new Set(); }
})();
function persistJustFinished() {
  try { localStorage.setItem(JUST_FINISHED_KEY, JSON.stringify([...justFinished])); } catch {}
}
// "Unread" is a manual, sticky twin of justFinished: a user bookmark that reuses
// the cyan "done" alarm but, unlike justFinished, is set/cleared only by hand (the
// card menu) or by opening the session — never derived from status, so it survives
// re-renders and reloads. Per-browser, like justFinished — it's a personal "come
// back to this" cue, not shared session lifecycle (which would live server-side).
const UNREAD_KEY = 'wrangler.unread';
const unread = (() => {
  try { return new Set(JSON.parse(localStorage.getItem(UNREAD_KEY)) || []); } catch { return new Set(); }
})();
function persistUnread() {
  try { localStorage.setItem(UNREAD_KEY, JSON.stringify([...unread])); } catch {}
}
function setUnread(sessionId, on) {
  if (on === unread.has(sessionId)) return;
  if (on) unread.add(sessionId); else unread.delete(sessionId);
  persistUnread();
  if (currentView === 'grid') renderGrid();
}
// Sessions the user has acknowledged (clicked/focused) — consumed by the card
// render to suppress the needs-you flash. We store the session's `updatedAt` at
// acknowledgement time, not just its id: `updatedAt` is rewritten on every
// status change, so a *new* needs-you episode never matches a stale ack and
// the alarm correctly re-arms — even across a leave→re-enter cycle that happened
// while this tab was closed (when the prune below never ran). Persisted to
// localStorage so a plain refresh, which isn't a new transition, stays quiet.
const ACK_KEY = 'wrangler.acknowledged';
const acknowledgedAt = (() => {
  try { return new Map(Object.entries(JSON.parse(localStorage.getItem(ACK_KEY)) || {})); } catch { return new Map(); }
})();
function persistAcknowledged() {
  try { localStorage.setItem(ACK_KEY, JSON.stringify(Object.fromEntries(acknowledgedAt))); } catch {}
}
function acknowledge(sessionId) {
  const s = latestSessions.find((x) => x.sessionId === sessionId);
  acknowledgedAt.set(sessionId, s?.updatedAt ?? null);
  persistAcknowledged();
  // A click is also what clears a just-finished alarm — drop it from the set so
  // the card settles all the way to idle (no lingering stripe, unlike needs-you).
  if (justFinished.delete(sessionId)) persistJustFinished();
}
// Acknowledged only if it's the *same* episode we acknowledged (updatedAt match).
function isAcknowledged(s) {
  return acknowledgedAt.has(s.sessionId) && acknowledgedAt.get(s.sessionId) === s.updatedAt;
}

// Task creation: after asking the server to make a task, focus its title for
// editing as soon as the new tile arrives in the graph.
let autoEditTaskId = null;

// Session reorder drag-and-drop: the dragged card is hidden and a single
// dashed placeholder (`placeholderEl`) slides through the list to show where it
// will land; `dragActive` keeps background re-renders from rebuilding the grid
// mid-drag and stranding these transient nodes.
let dragActive = false;
let draggedCard = null;
let placeholderEl = null;
// The card whose Nest zone a session drag is over: dropping now nests the
// dragged session under it. The zones (addNestZones) sit apart from the
// reorder area, so reordering and nesting never compete for the same spot.
let nestTargetEl = null;
// True after the cursor was last over a Nest zone, until it is over some other
// card: crossing the gap between two stacked zones then leaves the placeholder
// where it is, so the cards don't shift under the cursor.
let nestLane = false;
// Placeholder sizes (shapePlaceholder): a dragged child's own row height, a
// full top-level card's height (a child dragged out lands as one), and the
// dragged unit's own height.
let childRowHeight = 0;
let topLevelCardHeight = 0;
let dragUnitHeight = 0;
// While a Nest zone is hovered the placeholder previews the nest: it moves
// into the target's spine (or `previewSpine`, a temporary spine, when the
// target has none yet), and the old slot closes, so spacing matches the
// result. `previewReturn` is where the placeholder goes back to when the
// preview ends. `nestZoneRect` is the zone's rect when the preview began:
// closing the old slot can shift the target, so the preview holds for as long
// as the cursor stays in that rect, rather than flickering off and on.
let previewSpine = null;
// A dragged spine row's own descendants: the rows below it in its spine that
// move with it (nesting has no depth limit), hidden for the drag like the row.
// `subtreeHeight` is their drawn height plus the gaps between them, which the
// placeholder adds so it previews the whole subtree, not one row.
let draggedSubtree = [];
let subtreeHeight = 0;
// The dragged session's own card height (its card inside a group), the shape
// it keeps as a full-view child.
let dragCardHeight = 0;
// A bare top-level card being previewed as a parent is wrapped, with its
// temporary spine, in this `.child-group`, the same unit a real parent with
// children renders as. In a multi-column body each direct child is its own
// grid cell, so an unwrapped spine would land in the next column instead of
// under the card.
let previewGroup = null;
let previewReturn = null;
let nestZoneRect = null;
// The insert line a multi-column task shows instead of a moving gap
// (updateInsertLine).
let insertLineEl = null;
// Per-drag caches for the dragover hot path (it fires every few dozen ms):
// the sessions the dragged one may nest under, and each body's column check.
// Both hold for the whole drag, as nothing re-renders mid-drag. Reset at
// dragstart (beginDragCaches) and dragend.
let dragNestTargets = new Set();
let dragMultiColumn = new Map();
let dragColumnGap = new Map();
// The cursor position of the last session dragover handled. The browser keeps
// firing dragover while the cursor is held still; with nothing re-rendering
// mid-drag, an unchanged position can change nothing, so those are skipped.
let lastDragPoint = null;

function beginDragCaches(sessionId, card = null) {
  // Nesting is worked out on the own deck's sessions; another deck's card
  // moves between that deck's tasks only.
  const remote = deckIdOf(card) && deckIdOf(card) !== boardDeckId;
  dragNestTargets = remote ? new Set() : nestTargetsFor(sessionId, latestSessions, assignedTaskId);
  dragMultiColumn = new Map();
  dragColumnGap = new Map();
  lastDragPoint = null;
}

function endDragCaches() {
  dragNestTargets = new Set();
  dragMultiColumn = new Map();
  dragColumnGap = new Map();
  lastDragPoint = null;
}

let taskDragActive = false;
let draggedTaskId = null;
let taskDropTargetId = null;
// The canonical tile geometry, snapshotted once at drag-start — see
// taskTargetAt for why hit-testing needs a fixed reference instead of the live,
// preview-swapped DOM.
let taskCellRects = null;
let taskDropAfter = false;

// One reusable placeholder, moved (never duplicated) during a reorder drag.
function ensurePlaceholder() {
  if (!placeholderEl) {
    placeholderEl = document.createElement('div');
    placeholderEl.className = 'session-placeholder';
  }
  return placeholderEl;
}
function removePlaceholder() {
  if (placeholderEl && placeholderEl.parentNode) placeholderEl.parentNode.removeChild(placeholderEl);
}
function setNestTarget(card) {
  if (nestTargetEl === card) return;
  nestTargetEl?.classList.remove('nest-target');
  nestTargetEl = card;
  card?.classList.add('nest-target');
}

// The id a session drag unit stands for: a nested child row carries
// data-child-sid, every top-level unit data-sid.
function dragUnitSid(el) {
  return el.dataset.childSid || el.dataset.sid;
}

// During a session drag, give every card and spine row the dragged session
// could nest under (dragNestTargets: same task, not its own descendants) a Nest
// zone: a labelled drop target on its right-hand side. Nesting has no depth
// limit, so a child row is a target too. The zones go when the board
// re-renders at dragend.
function addNestZones(grid) {
  for (const card of grid.querySelectorAll('.task-body .session-card, .task-body .worker-row[data-child-sid]')) {
    if (draggedCard?.contains(card) || !dragNestTargets.has(card.dataset.sid)) continue;
    const zone = document.createElement('div');
    // In a multi-column body a card's left and right halves pick the insert
    // slot, so its Nest zone sits in the middle instead of on the right. A
    // compact row's zone is a slimmer fit for its height.
    const row = card.classList.contains('worker-row') ? ' row' : '';
    zone.className = `${isMultiColumn(card.closest('.task-body')) ? 'nest-zone center' : 'nest-zone'}${row}`;
    zone.innerHTML = `${ATTACH_ICON}<span>Nest</span>`;
    card.appendChild(zone);
  }
}

// A full top-level card's height in `body` (the tallest drawn there, else the
// row's own height), for a child dragged out to a top-level slot.
function topLevelHeightIn(body, fallback) {
  const cards = body.querySelectorAll(':scope > .session-card:not(.dragging-hidden), :scope > .child-group > .session-card, :scope > .workflow-box > .session-card');
  return Math.max(fallback, ...[...cards].map((c) => c.offsetHeight));
}

// Whether a task body lays its cards out in more than one column (focus
// mode's grid). There a moving gap would reflow every later card into the
// next column, so the drag shows an insert line instead.
function isMultiColumn(body) {
  if (dragMultiColumn.has(body)) return dragMultiColumn.get(body);
  const cs = getComputedStyle(body);
  const multi = cs.display === 'grid' && cs.gridTemplateColumns.trim().split(/\s+/).length > 1;
  dragMultiColumn.set(body, multi);
  return multi;
}

// Put the placeholder in `parent` before `ref` (null appends), unless it is
// there already. Returns whether it moved, so a dragover that lands on the
// same slot (most of them) writes nothing to the DOM and forces no layout.
function placePlaceholder(parent, ref) {
  if (ref === placeholderEl) return false;
  if (placeholderEl.parentNode === parent && placeholderEl.nextSibling === ref) return false;
  parent.insertBefore(placeholderEl, ref);
  return true;
}

// A task body's top-level drag units, in reading order.
function topUnits(body) {
  return [...body.querySelectorAll(':scope > .session-card, :scope > .workflow-box, :scope > .child-group')];
}

// The height the dragged session will have as a child: its own row's, if it
// is one already; else a full card's if it will show in full view (its own
// setting, or the new-child default the server stamps on attach), else a
// compact row's.
function childShapeHeight() {
  if (draggedCard?.dataset.childSid) return childRowHeight;
  const s = latestSessions.find((x) => x.sessionId === dragUnitSid(draggedCard));
  if (s && isChildFullView(s)) return dragCardHeight;
  return document.querySelector('#grid .worker-row')?.offsetHeight || 30;
}

// The spine rows of `spine` a drop can land among, with their place in the
// subtree (cards.js childDragAttrs): the dragged row and its subtree are
// hidden, and the placeholder is not a row.
function spineRowsIn(spine) {
  return [...spine.querySelectorAll(':scope > [data-child-sid]:not(.dragging-hidden)')].map((el) => {
    const rect = el.getBoundingClientRect();
    return { el, parent: el.dataset.parentSid, depth: Number(el.dataset.depth) || 0, top: rect.top, bottom: rect.bottom };
  });
}

// Put the placeholder in `spine` before row `index` of `rows` (rows.length
// appends), as a child of `parentSid` at `depth`. Returns whether anything
// changed.
function placeInSpine(spine, rows, index, parentSid, depth) {
  const moved = placePlaceholder(spine, rows[index]?.el || null);
  const indent = String(Math.min(depth, MAX_SPINE_INDENT));
  if (!moved && placeholderEl.dataset.parentSid === parentSid && placeholderEl.dataset.indent === indent) return false;
  placeholderEl.dataset.parentSid = parentSid;
  placeholderEl.dataset.indent = indent;
  return true;
}

// Give the placeholder the shape the dragged session will have where it now
// sits. In a spine it is a child: a row (or full-view card) with the spine's
// connector. Among the top-level cards it is a full card (a dragged child
// becomes one) or the dragged unit's own size, and in a multi-column body it
// hides behind the insert line. Worked out afresh after every move, so it
// never keeps a stale shape from an earlier spot.
function shapePlaceholder() {
  if (!placeholderEl?.parentNode || !draggedCard) return;
  const inSpine = !!placeholderEl.parentNode.closest('.child-spine, .workflow-spine');
  const body = placeholderEl.closest('.task-body');
  const line = !inSpine && !!body && isMultiColumn(body);
  placeholderEl.classList.toggle('in-spine', inSpine);
  placeholderEl.classList.toggle('as-line', line);
  if (inSpine) placeholderEl.style.setProperty('--indent', placeholderEl.dataset.indent || '0');
  else {
    delete placeholderEl.dataset.parentSid;
    delete placeholderEl.dataset.indent;
    placeholderEl.style.removeProperty('--indent');
  }
  // A dragged row brings its subtree: as a child it stays rows under it, and
  // promoted it becomes a card with those rows as its spine (8px below the
  // card, where rows sit 6px apart).
  const h = inSpine ? childShapeHeight() + subtreeHeight
    : draggedCard.dataset.childSid ? topLevelCardHeight + (subtreeHeight ? subtreeHeight + 2 : 0)
      : dragUnitHeight;
  placeholderEl.style.height = `${h}px`;
  updateInsertLine(line ? body : null);
}

// Draw the multi-column insert line in the gap at the placeholder's slot:
// before the unit after it, else after the last unit. Hidden for null.
function updateInsertLine(body) {
  if (!body) { insertLineEl?.remove(); insertLineEl = null; return; }
  const units = topUnits(body);
  let next = placeholderEl.nextElementSibling;
  while (next && !units.includes(next)) next = next.nextElementSibling;
  let prev = placeholderEl.previousElementSibling;
  while (prev && !units.includes(prev)) prev = prev.previousElementSibling;
  const ref = next || prev;
  if (!ref) { updateInsertLine(null); return; }
  const rect = ref.getBoundingClientRect();
  if (!dragColumnGap.has(body)) dragColumnGap.set(body, parseFloat(getComputedStyle(body).columnGap) || 12);
  const gap = dragColumnGap.get(body);
  const x = next ? rect.left - gap / 2 : rect.right + gap / 2;
  if (!insertLineEl) {
    insertLineEl = document.createElement('div');
    insertLineEl.className = 'insert-line';
    document.body.appendChild(insertLineEl);
  }
  insertLineEl.style.left = `${x - 1.5}px`;
  insertLineEl.style.top = `${rect.top}px`;
  insertLineEl.style.height = `${rect.height}px`;
}

// The session whose spine `spine` is: a plain parent's .child-group, a
// workflow run's box, or the target of a temporary nest-preview spine.
function spineParentSid(spine) {
  return spine.dataset.parentSid || spine.closest('.child-group, .workflow-box')?.dataset.sid || null;
}

// Show what nesting under `card` will do: move the placeholder to the end of
// its subtree, shaped as the child it will be, closing the old slot. `card` is
// a top-level card, or a row in a spine (a compact .worker-row, or the card
// inside a full-view row): then the placeholder goes after that row's own
// subtree, one indent step in. A top-level card with no spine yet (a bare
// card, a solo or collapsed workflow) gets a temporary one right after it.
function enterNestPreview(card, zone) {
  const sid = card.dataset.sid;
  if (previewReturn && placeholderEl.dataset.nestFor === sid) return;
  exitNestPreview();
  previewReturn = {
    parent: placeholderEl.parentNode, next: placeholderEl.nextSibling,
    parentSid: placeholderEl.dataset.parentSid, indent: placeholderEl.dataset.indent,
  };
  nestZoneRect = zone.getBoundingClientRect();
  placeholderEl.dataset.nestFor = sid;
  const inSpine = card.closest('.child-spine, .workflow-spine');
  if (inSpine) {
    const rowEl = card.closest('[data-child-sid]');
    const rows = spineRowsIn(inSpine);
    const i = rows.findIndex((r) => r.el === rowEl);
    placeInSpine(inSpine, rows, i < 0 ? rows.length : subtreeEnd(rows, i), sid, (i < 0 ? 0 : rows[i].depth) + 1);
    shapePlaceholder();
    return;
  }
  const host = card.closest('.child-group, .workflow-box');
  const group = host && host.dataset.sid === sid ? host : null;
  let into = group?.querySelector(':scope > .child-spine, :scope > .workflow-spine') || null;
  if (!into) {
    previewSpine = document.createElement('div');
    previewSpine.className = 'child-spine';
    previewSpine.dataset.parentSid = sid;
    if (!host && card.parentNode.classList.contains('task-body')) {
      // data-sid keeps it counted as the card's unit (bucketOrderFromDom,
      // topUnits) while the card sits inside it.
      previewGroup = document.createElement('div');
      previewGroup.className = 'child-group';
      previewGroup.dataset.sid = sid;
      card.before(previewGroup);
      previewGroup.append(card, previewSpine);
    } else card.after(previewSpine);
    into = previewSpine;
  }
  // A top-level card's spine is its whole subtree, so its end is the spine's.
  placeInSpine(into, [], 0, sid, 0);
  shapePlaceholder();
}

// End a nest preview: the placeholder goes back to the slot it held.
function exitNestPreview() {
  if (!previewReturn) return;
  delete placeholderEl.dataset.nestFor;
  // Unwrap first: the slot to return to may sit right before the card.
  if (previewGroup) {
    const card = previewGroup.querySelector(':scope > .session-card');
    if (card) previewGroup.before(card);
    previewGroup.remove();
    previewGroup = null;
  }
  previewSpine?.remove();
  previewSpine = null;
  const { parent, next, parentSid, indent } = previewReturn;
  if (next && next.parentNode === parent) parent.insertBefore(placeholderEl, next);
  else parent.appendChild(placeholderEl);
  if (parentSid) { placeholderEl.dataset.parentSid = parentSid; placeholderEl.dataset.indent = indent; }
  previewReturn = null;
  nestZoneRect = null;
  shapePlaceholder();
}

function inRect(rect, x, y) {
  return x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom;
}

// The child spine under a drag of a nested child that will take it, or null:
// its own spine (a reorder among its siblings), or another top-level parent's
// spine it could nest under (a move to that parent, among its direct children,
// at the slot it's dropped in; a deeper parent is reached by its Nest zone).
// Only a child drag uses spines: a top-level card dragged past a parent's
// spine reorders as usual and nests only through a Nest zone.
function spineDropTarget(e, cell) {
  if (!draggedCard?.dataset.childSid) return null;
  const spine = e.target.closest?.('.child-spine, .workflow-spine');
  if (!spine || !cell.contains(spine)) return null;
  if (spine === draggedCard.parentNode) return spine;
  return dragNestTargets.has(spineParentSid(spine)) ? spine : null;
}

// Whether `sessionId` is a workflow worker: its orchestrator's run tracks it,
// so it can't be promoted (see the Promote menu item).
function isWorkerSid(sessionId) {
  const byId = new Map(latestSessions.map((x) => [x.sessionId, x]));
  return !!byId.get(sessionId) && isWorkflowWorker(byId.get(sessionId), byId);
}

// Promote a dragged child, or refuse with a toast when it's a workflow worker
// (the server refuses that too, so the drop would only snap back silently).
// Returns whether the move can go ahead.
function promoteDraggedChild(sessionId) {
  if (isWorkerSid(sessionId)) {
    toast('A workflow worker stays with its run. Drag it within its spine to reorder it.', true, { snooze: false });
    return false;
  }
  promoteSession(sessionId);
  return true;
}

// Before a dragged nested child moves to another task, promote it, so it
// doesn't keep a parent link to a session it no longer sits with.
function releaseChildForMove(sessionId) {
  if (!latestSessions.find((x) => x.sessionId === sessionId)?.parentSession) return true;
  return promoteDraggedChild(sessionId);
}

// Place a dragged child's placeholder in `spine` at viewport-Y `y`: among its
// own siblings in its own spine, or among the spine owner's direct children in
// another. With no other sibling to sit beside, it keeps its own slot.
// Returns whether anything changed.
function placeChildInSpine(spine, y) {
  const own = spine === draggedCard.parentNode;
  const parentSid = own ? draggedCard.dataset.parentSid : spineParentSid(spine);
  const depth = own ? Number(draggedCard.dataset.depth) || 0 : 0;
  const rows = spineRowsIn(spine);
  const slot = childSlotAt(rows, parentSid, y);
  if (slot == null) {
    if (!own) return placeInSpine(spine, rows, rows.length, parentSid, depth);
    const moved = placePlaceholder(spine, draggedCard);
    placeholderEl.dataset.parentSid = parentSid;
    placeholderEl.dataset.indent = String(Math.min(depth, MAX_SPINE_INDENT));
    return moved;
  }
  return placeInSpine(spine, rows, slot, parentSid, depth);
}

// The bucket's new session order after a drop at the placeholder: every
// top-level unit followed by its children, in DOM order (querySelectorAll
// returns a parent before its descendants), with the dragged session at the
// placeholder's slot and its hidden source skipped. Children are included so
// their order inside a spine is stored too, not reset by a top-level reorder.
function bucketOrderFromDom(body, draggedSid, previous) {
  const order = [];
  for (const node of body.querySelectorAll(':scope > .session-card, :scope > .workflow-box, :scope > .child-group, [data-child-sid], .session-placeholder')) {
    if (node === placeholderEl) order.push(draggedSid);
    else if (node !== draggedCard) order.push(dragUnitSid(node));
  }
  return mergeSessionOrder(order, previous);
}

// The card the placeholder should sit *before* for a given cursor Y — the first
// card whose midpoint is below the cursor; null means past the last card (append
// to the end). Continuous across cards and the gaps between them, so the
// placeholder tracks the cursor smoothly. The hidden source card is excluded.
function dragAfterElement(body, y) {
  // A workflow box, or a .child-group wrapping a parent-with-children, is one
  // reorderable unit standing in for its top-level session, so each counts here
  // while the (non-draggable) card/box nested inside does not. `:scope >` keeps
  // this to body's direct children only — without it, querySelectorAll also
  // matches a still-draggable card/box buried inside another bucket's DOM subtree
  // (there is none here, but nesting one level deep is exactly what .child-group
  // does), and body.insertBefore(placeholder, after) requires `after` to be a
  // direct child of body or it throws.
  const cards = [...body.querySelectorAll(':scope > .session-card[draggable="true"]:not(.dragging-hidden), :scope > .workflow-box[draggable="true"]:not(.dragging-hidden), :scope > .child-group[draggable="true"]:not(.dragging-hidden)')];
  for (const card of cards) {
    const rect = card.getBoundingClientRect();
    if (y < rect.top + rect.height / 2) return card;
  }
  return null;
}

// True while the diff panel has #grid hidden (`main.diffing #grid { display: none }`).
// Read off the DOM class, NOT isDiffPanelOpen(): closeDiffPanel clears its own state
// immediately but keeps the class for the ~220ms slide-out, so only the class tracks
// whether #grid is actually measurable.
function gridHidden() {
  return document.querySelector('main').classList.contains('diffing');
}

// True while a task name is being edited inline or a session is being dragged,
// so background re-renders (the ~4s poll, the just-finished timer) don't rebuild
// the grid and steal focus / abort the drag.
function gridEditing() {
  if (dragActive || taskDragActive) return true;
  // An extension-owned drag (slots api.claimDrag) in progress.
  if (document.querySelector('[data-ext-drag]')) return true;
  const a = document.activeElement;
  if (!a || !a.classList) return false;
  return a.classList.contains('task-name-input')
    // The todos extension's inline inputs live in `.task-body-ext`; only a text
    // field there is mid-edit (a focused button or link is not).
    || (['INPUT', 'TEXTAREA'].includes(a.tagName) && Boolean(a.closest?.('.task-body-ext')))
    // Anything focused inside the extension panel host, generically: the core
    // doesn't know an extension's classes, and a grid re-render steals focus.
    || Boolean(a.closest?.('#panel-sections'));
}

// An extension-owned drag (slots api.claimDrag, held for the gesture) is in
// progress: core's cell dragover/drop highlight stands aside for it.
const extDragActive = () => Boolean(document.querySelector('[data-ext-drag]'));

// Per-session scratch dirs (sessionsDir/<timestamp>, minted for folderless
// dispatches and never reused) are throwaway — never suggest one as a folder to
// start a new session in.
function isScratchDir(cwd) { return !!sessionsDir && (cwd === sessionsDir || cwd.startsWith(`${sessionsDir}/`)); }
// Collapse a leading home dir to `~` for display (scratch dirs live under
// ~/.agent-wrangler/sessions, so the proposed path reads honestly as its real
// location rather than a repo-relative ./sessions/… that no longer exists).
function tildeCollapse(p) {
  return homeDir && (p === homeDir || p.startsWith(`${homeDir}/`)) ? `~${p.slice(homeDir.length)}` : p;
}

// Themed replacement for the native confirm(): an in-app modal matching the
// other dialogs. Resolves 'ok' on OK / Enter, 'cancel' on Cancel / Escape /
// backdrop click, or 'extra' on the optional third button (only shown when
// `extraLabel` is given — a middle choice alongside OK/Cancel, e.g. archive's
// "Kill jobs & archive" vs "Archive anyway" vs "Cancel"). Listeners are torn
// down on close so repeated opens don't leak.
function confirmDialog({ title = 'Confirm', body = '', okLabel = 'OK', danger = false, extraLabel = null, extraDanger = false } = {}) {
  const modal = document.getElementById('confirm-modal');
  document.getElementById('confirm-title').textContent = title;
  document.getElementById('confirm-body').textContent = body;
  const ok = document.getElementById('confirm-ok');
  const cancel = document.getElementById('confirm-cancel');
  const extra = document.getElementById('confirm-extra');
  ok.textContent = okLabel;
  // A destructive confirm (e.g. Stop & archive) paints the OK button filled-red
  // rather than the default accent; toggle per call so a reused modal resets.
  ok.classList.toggle('danger-strong', danger);
  extra.classList.toggle('hidden', !extraLabel);
  if (extraLabel) {
    extra.textContent = extraLabel;
    extra.classList.toggle('danger-strong', extraDanger);
  } else {
    // Reset so a later dialog that omits extraLabel can't inherit stale text/
    // styling left over from an earlier call that used the third button.
    extra.textContent = '';
    extra.classList.remove('danger-strong');
  }
  modal.classList.remove('hidden');
  ok.focus();
  return new Promise((resolve) => {
    const done = (val) => {
      modal.classList.add('hidden');
      ok.removeEventListener('click', onOk);
      cancel.removeEventListener('click', onCancel);
      extra.removeEventListener('click', onExtra);
      modal.removeEventListener('keydown', onKey);
      modal.removeEventListener('mousedown', onBackdrop);
      resolve(val);
    };
    const onOk = () => done('ok');
    const onCancel = () => done('cancel');
    const onExtra = () => done('extra');
    const onKey = (e) => {
      if (e.key === 'Escape') { e.preventDefault(); done('cancel'); }
      else if (e.key === 'Enter') { e.preventDefault(); done('ok'); }
    };
    const onBackdrop = (e) => { if (e.target === modal) done('cancel'); };
    ok.addEventListener('click', onOk);
    cancel.addEventListener('click', onCancel);
    extra.addEventListener('click', onExtra);
    modal.addEventListener('keydown', onKey);
    modal.addEventListener('mousedown', onBackdrop);
  });
}
// The session's snooze phase (null | 'asleep' | 'awake'), via the pure module.
function phaseOf(s) { return snoozePhase(s.snooze, Date.now()); }
// "Currently snoozed and hidden" — the question every Snooze/Unsnooze toggle asks.
// A *fired* snooze still carries its object (awake phase, driving the alarm), so a
// raw Boolean(s.snooze) wrongly reads it as asleep — always route toggles here.
function isAsleep(s) { return phaseOf(s) === 'asleep'; }

// View-state class for a card. 'just-finished' is layered on by Task 10.
// An acknowledged needs-you card keeps the steady-red 'focused' modifier so the
// alarm (flash + ring) is suppressed while the red state stripe stays (see
// acknowledgedAt).
function cardState(s) {
  let base = justFinished.has(s.sessionId)
    ? 'just-finished'
    : (s.status === 'needs-you' && isAcknowledged(s) ? 'needs-you focused' : displayStatus(s));
  // A manual unread bookmark reuses the cyan just-finished alarm (no new CSS) and
  // persists until the card is opened — but a live needs-you (red) outranks it.
  if (unread.has(s.sessionId) && base !== 'needs-you' && base !== 'needs-you focused') base = 'just-finished';
  // A fired snooze adds the amber alarm; the status class above still drives the
  // stripe, snooze-flash wins the animation (see styles.css).
  return phaseOf(s) === 'awake' ? `${base} snooze-alarm` : base;
}

// Which (still-existing) task a session belongs to, or null for No-task. Takes
// a session id of the own deck's, or a session record: another deck's session
// is in none of this board's tasks.
function assignedTaskId(ref) {
  if (ref && typeof ref === 'object') {
    if (ref.deckId && ref.deckId !== boardDeckId) {
      const rid = remoteBoard.assignments[ref.cardKey];
      return rid && remoteBoard.tasks.some((t) => t.id === rid && !t.archivedAt) ? rid : null;
    }
    ref = ref.sessionId;
  }
  const id = latestTasks.assignments[ref];
  return id && latestTasks.tasks.some((t) => t.id === id && !t.archivedAt) ? id : null;
}

// Every task on the board: the own deck's, then each other deck's.
const boardTasks = () => (remoteBoard.tasks.length ? [...latestTasks.tasks, ...remoteBoard.tasks] : latestTasks.tasks);
const findTask = (id) => latestTasks.tasks.find((t) => t.id === id) || remoteBoard.tasks.find((t) => t.id === id) || null;
const isRemoteTask = (id) => remoteBoard.tasks.some((t) => t.id === id);
// What a task.body / task.action subject adds for another deck's task: its deck
// and its id there. Slots offers such a task only to contributions registered
// with `decks: true`.
const deckTaskFields = (task) => (task && isRemoteTask(task.id) ? { deckId: task.deckId, deckTaskId: task.localId } : {});
const bucketOrder = (id) => (latestTasks.sessionOrder || {})[id] || remoteBoard.sessionOrder[id];
// A task as its tile draws it: with more than one deck on the board, each tile
// names its deck, so the tasks read grouped under their decks' names.
function tileTask(task) {
  if (!task || task.deckName || !ownTaskDeck) return task;
  return { ...task, ...ownTaskDeck };
}

export function taskForSession(sessionId) {
  const id = assignedTaskId(sessionId);
  return id ? latestTasks.tasks.find((t) => t.id === id) || null : null;
}

// Read-only link chips are drawn by cards.js linkChipsHtml. All mutation is via
// MCP — there's deliberately no add/remove affordance here.
// PR urls whose dot is mid one-shot failure flash. Module-scope like
// justFinished so linkChipsHtml reads it on every render — the flash survives
// re-renders and we re-render again when the window closes (flashPr).
const flashingPr = new Set();

// The task tile to halo right after a task-unarchive lands us back on the
// board (see the 'task-unarchived' WS handler) — a one-shot pulse so the
// restore is visually obvious, same re-render-driven flash pattern as flashPr.
let restoredTaskId = null;
function flashRestoredTask(taskId) {
  restoredTaskId = taskId;
  renderGrid();
  setTimeout(() => { restoredTaskId = null; renderGridIfVisible(); }, 1800);
}

// Workflow boxes the user has collapsed (hiding their worker spine), keyed on the
// orchestrator card id. Client-only view state — like unread, it's a personal
// "fold this away" cue, persisted to localStorage so it survives a refresh.
const COLLAPSED_SNOOZED_KEY = 'wrangler.collapsedSnoozed';
const collapsedSnoozed = (() => {
  try { return new Set(JSON.parse(localStorage.getItem(COLLAPSED_SNOOZED_KEY)) || []); } catch { return new Set(); }
})();
function toggleSnoozedCollapse(tileKey) {
  if (collapsedSnoozed.has(tileKey)) collapsedSnoozed.delete(tileKey);
  else collapsedSnoozed.add(tileKey);
  try { localStorage.setItem(COLLAPSED_SNOOZED_KEY, JSON.stringify([...collapsedSnoozed])); } catch {}
  selectedNewSlot = null;
  const hadFocus = Boolean(document.activeElement?.closest?.('.snooze-toggle'));
  if (currentView === 'grid') renderGrid();
  if (hadFocus) document.querySelector(`.snooze-toggle[data-tile="${CSS.escape(tileKey)}"]`)?.focus();
}
const COLLAPSED_WF_KEY = 'wrangler.collapsedWorkflows';
const collapsedWorkflows = (() => {
  try { return new Set(JSON.parse(localStorage.getItem(COLLAPSED_WF_KEY)) || []); } catch { return new Set(); }
})();
function toggleWorkflowCollapse(sessionId) {
  if (collapsedWorkflows.has(sessionId)) collapsedWorkflows.delete(sessionId);
  else collapsedWorkflows.add(sessionId);
  try { localStorage.setItem(COLLAPSED_WF_KEY, JSON.stringify([...collapsedWorkflows])); } catch {}
  if (currentView === 'grid') renderGrid();
}

// The set of buckets (task ids, or ADHOC_ID) sorted by last activity rather than the
// stored drag order — a client-only view preference like collapsedWorkflows, persisted
// so it survives a refresh. While a bucket is in here, intra-task reorder is suppressed.
const ACTIVITY_SORT_KEY = 'wrangler.activitySortedTasks';
const activitySortedTasks = (() => {
  try { return new Set(JSON.parse(localStorage.getItem(ACTIVITY_SORT_KEY)) || []); } catch { return new Set(); }
})();
function toggleActivitySort(bucketId) {
  if (activitySortedTasks.has(bucketId)) activitySortedTasks.delete(bucketId);
  else activitySortedTasks.add(bucketId);
  try { localStorage.setItem(ACTIVITY_SORT_KEY, JSON.stringify([...activitySortedTasks])); } catch {}
  if (currentView === 'grid') renderGrid();
}
// A bucket's sessions in display order: last-activity sort when toggled on, else the
// stored drag order. The single chooser behind every board/focused/nav ordering site.
function sortBucketSessions(sessions, bucketId) {
  return activitySortedTasks.has(bucketId)
    ? sortByLastActivity(sessions)
    : orderSessions(sessions, bucketOrder(bucketId));
}

// Feeds tileSpan (layout.js) the secondary-weight counts it needs, all derived from
// exactly what renderTileCards (cards.js) draws: computeAbsorption decides which
// sessions fold into a parent's spine (an orphan renders as its own top-level
// card instead and must NOT be counted in either number). Takes the same non-asleep subset tileHtml
// uses (an asleep session is shown as its own flat snoozed row, never nested,
// regardless of parentSession).
//
// `absorbed` is the STRUCTURAL count — every session folded into some spine,
// full stop, regardless of whether that spine is currently shown. `visible` is
// how many of those rows are actually drawn right now — 0 for a collapsed
// workflow box's workers. The two must stay distinct: a collapsed session is
// still absorbed (it never becomes its own full card just because its spine is
// hidden), so tileSpan uses `absorbed` to pull it out of the full-weight active
// count, and only uses `visible` for the light weight actually being rendered.
// Collapsing conflated into one number used to re-inflate the tile on collapse
// instead of shrinking it (verified against a live board) — keep them separate.
//
// `workflowBoxCount` counts top-level (non-absorbed) sessions that isWorkflowRun
// — every one of them renders wrapped in its own `.workflow-box` (cards.js),
// solo or with workers, collapsed or not, so this is independent of collapse
// state (unlike `visible`).
// `fullView` counts absorbed children currently drawn as a full card (see
// isChildFullView/cards.js childRowHtml) — these weigh like a top-level active
// card (CARD_STRIDE_PX), not the light CHILD_STRIDE_PX `visible` rows below, so
// they're split out rather than folded into `visible`. Same collapse exemption:
// a collapsed workflow box's workers draw nothing, full-view or not.
function childRowCounts(activeSessions) {
  const { absorbed } = computeAbsorption(activeSessions);
  let visible = 0;
  let fullView = 0;
  // Full-view children that are actually drawn (so, same collapse exemption as
  // `visible`) — a full-view child renders via sessionCardHtml same as a
  // top-level card, so it can ALSO show its own sub-agent zone (see below);
  // this set is what tells that loop such a child isn't zone-less like a plain
  // compact `.worker-row`.
  const drawnFullView = new Set();
  // A collapsed workflow box hides its WHOLE subtree, however deep, so the walk
  // goes per top-level group rather than per parent.
  for (const { session, descendants } of sessionGroups(activeSessions)) {
    if (isWorkflowRun(session) && collapsedWorkflows.has(session.sessionId)) continue;
    for (const c of descendants) {
      if (isChildFullView(c)) { fullView += 1; drawnFullView.add(c.sessionId); }
      else visible += 1;
    }
  }
  // Live team-member rows are always-drawn secondary rows on a top-level lead's
  // spine (never collapsed). Count them for the tile weight, but only for a lead
  // that actually renders — an absorbed session draws no spine. They are not
  // sessions, so `absorbed` is unchanged.
  for (const s of activeSessions) {
    if (!absorbed.has(s.sessionId)) visible += (s.teammates?.length || 0);
  }
  const workflowBoxCount = activeSessions.filter((s) => !absorbed.has(s.sessionId) && isWorkflowRun(s)).length;
  // Sub-agent zones (cards.js subagentZoneHtml) render on any session drawn via
  // sessionCardHtml — a plain top-level card, OR an absorbed child currently
  // shown "Full view" (drawnFullView above); a compact `.worker-row` child has
  // no zone of its own. Mirrors the exact render-time check otherwise: shown
  // pill, has sub-agents, and at least one currently-recent row (an empty zone
  // renders nothing, per subagentZoneHtml).
  const now = Date.now();
  let subagentRowCount = 0, subagentZoneCount = 0;
  for (const s of activeSessions) {
    const drawsCard = !absorbed.has(s.sessionId) || drawnFullView.has(s.sessionId);
    if (!drawsCard || !isSubagentShown(s.sessionId)) continue;
    const rows = visibleSubAgents(s.subAgents || [], { showFinished: false, now }).length;
    if (rows > 0) { subagentRowCount += rows; subagentZoneCount += 1; }
  }
  return { visible, absorbed: absorbed.size, workflowBoxCount, subagentRowCount, subagentZoneCount, fullView };
}

// Per-card sub-agent zone visibility: which card ids currently show their zone at
// all (the card has no Active/Show-finished filter of its own — that lives on the
// panel, see renderPanel — just on/off). Client-only, localStorage-persisted, keyed
// on card id — exactly like collapsedWorkflows. Stored as an id → bool map of
// EXPLICIT overrides (not a plain "shown" Set) so a card the user has toggled by
// hand keeps its own choice no matter how the subagentsExpandedByDefault setting
// moves later; a card never explicitly touched just follows the current default.
// Legacy shape was a bare array of "shown" ids (back when the default was always
// collapsed) — read as explicit `true` overrides so old choices still mean "shown".
const SUBAGENT_SHOWN_KEY = 'wrangler.subagentShown';
const subagentShownOverrides = (() => {
  try {
    const parsed = JSON.parse(localStorage.getItem(SUBAGENT_SHOWN_KEY));
    if (Array.isArray(parsed)) return new Map(parsed.map((id) => [id, true]));
    if (parsed && typeof parsed === 'object') return new Map(Object.entries(parsed));
  } catch { /* fall through to empty */ }
  return new Map();
})();
function persistSubagentShownOverrides() {
  try { localStorage.setItem(SUBAGENT_SHOWN_KEY, JSON.stringify(Object.fromEntries(subagentShownOverrides))); } catch {}
}
function isSubagentShown(sessionId) {
  return subagentShownOverrides.has(sessionId) ? subagentShownOverrides.get(sessionId) : getSetting('subagentsExpandedByDefault');
}
function toggleSubagentShown(sessionId) {
  subagentShownOverrides.set(sessionId, !isSubagentShown(sessionId));
  persistSubagentShownOverrides();
  if (currentView === 'grid') renderGrid();
}

// A child's own full-view choice (card menu, stored with the session)
// wins; a child never toggled follows this board's default.
function isChildFullView(s) {
  return typeof s.childFullView === 'boolean' ? s.childFullView : getSetting('childFullViewByDefault');
}
function toggleChildFullView(sessionId, on) {
  send({ type: 'set-child-full-view', sessionId, enabled: on });
}

function flashPr(url) {
  flashingPr.add(url);
  renderGrid(); // re-render so the alert class lands now
  setTimeout(() => { flashingPr.delete(url); renderGrid(); }, 4000);
}

// What the board's cards hide: the user's Settings › Card chips choice plus
// every extension's hideChips() veto.
function boardHiddenChips() {
  const hidden = slots.hiddenChips();
  for (const key of getSetting('hiddenCardChips') || []) hidden.add(key);
  return hidden;
}

// The view-state bundle the pure card/tile builders in ./cards.js read. app.js
// owns these singletons (selection, flash sets, collapse set) and the derived-
// status helpers; cardCtx() snapshots them for a render pass.
function cardCtx() {
  return {
    selectedCard, selectedNewSlot, flashingPr, collapsedWorkflows, collapsedSnoozed, activitySortedTasks, restoredTaskId,
    ownDeckId: boardDeckId,
    justFinished, unread, cardState, barWord, phaseOf, ADHOC_ID,
    // Duck-types the old Set-based ctx.subagentShown (cards.js only ever calls
    // .has(id)) while actually resolving the default-vs-explicit-override split.
    subagentShown: { has: isSubagentShown }, now: Date.now(),
    isChildFullView,
    costCeiling: (s) => slots.costCeiling(s, latestGraph),
    linkChip: (l) => slots.linkChip(l, latestGraph, extApi),
    taskButtons: (tileKey) => slots.taskButtons(taskSubject(tileKey), latestGraph, extApi),
    hiddenChips: boardHiddenChips(),
  };
}

// The combined display order (task ids + the Ad-hoc sentinel). Falls back to
// tasks-then-Ad-hoc and tolerates a stale order missing freshly added ids.
function currentOrder() {
  // Archived tasks (taskStore.archiveTask) stay in latestTasks.tasks forever —
  // filtering them out here is what actually drops them off the live board;
  // they still resolve fine anywhere a lookup is scoped to an already-visible id.
  const ids = latestTasks.tasks.filter((t) => !t.archivedAt).map((t) => t.id);
  const valid = new Set([...ids, ADHOC_ID]);
  const order = [...new Set((Array.isArray(latestTasks.order) ? latestTasks.order : []).filter((id) => valid.has(id)))];
  for (const id of ids) if (!order.includes(id)) order.push(id);
  if (!order.includes(ADHOC_ID)) order.push(ADHOC_ID);
  const live = new Set(remoteBoard.tasks.filter((t) => !t.archivedAt).map((t) => t.id));
  for (const id of remoteBoard.order) if (live.has(id)) order.push(id);
  return order;
}

let snoozeWakeTimer = null;
// Re-render when the soonest asleep session is due to wake, so its amber alarm
// appears on time without a server round-trip. Phase is a pure until-vs-now
// comparison, so a plain re-render flips asleep -> awake.
function scheduleSnoozeWake() {
  clearTimeout(snoozeWakeTimer);
  const now = Date.now();
  const dues = latestSessions
    .filter((s) => phaseOf(s) === 'asleep')
    .map((s) => s.snooze.until);
  if (!dues.length) return;
  const next = Math.min(...dues);
  // +250ms so now >= until holds when we re-render; cap so setTimeout stays sane.
  const delay = Math.min(Math.max(next - now + 250, 0), 21474836);
  snoozeWakeTimer = setTimeout(() => { if (currentView === 'grid') renderGrid(); }, delay);
}

// Resolves a .task-body's owning bucket id: a real task's data-taskid, or
// ADHOC_ID for the no-task cell (which carries data-entity="no-task" instead,
// same convention used elsewhere in this file for the Unassigned bucket).
function taskBodyBucketId(body) {
  const cell = body.closest('[data-taskid], [data-entity="no-task"]');
  if (!cell) return null;
  return cell.dataset.entity === 'no-task' ? ADHOC_ID : cell.dataset.taskid;
}

function captureScrollState(el) {
  const bodies = new Map();
  for (const body of el.querySelectorAll('.task-body')) {
    const taskId = taskBodyBucketId(body);
    if (taskId) bodies.set(taskId, body.scrollTop);
  }
  const tray = el.querySelector('.tray-pills');
  return { grid: el.scrollTop, bodies, tray: tray ? tray.scrollTop : 0 };
}

function restoreScrollState(el, { grid, bodies, tray }) {
  el.scrollTop = grid;
  for (const body of el.querySelectorAll('.task-body')) {
    const taskId = taskBodyBucketId(body);
    if (taskId && bodies.has(taskId)) body.scrollTop = bodies.get(taskId);
  }
  const trayPills = el.querySelector('.tray-pills');
  if (trayPills) trayPills.scrollTop = tray;
}

function reconcileMinimised(orderIds) {
  const validIds = new Set(orderIds);
  if (legacyFocusedId != null) {
    minimisedIds = expandFocusToMinimised(orderIds, legacyFocusedId);
    legacyFocusedId = null;
    localStorage.removeItem(LEGACY_FOCUS_KEY);
    persistMinimised();
  }
  let pruned = pruneMinimised(minimisedIds, validIds);
  if (orderIds.length && pruned.size === orderIds.length) pruned = new Set();
  if (pruned.size !== minimisedIds.size) { minimisedIds = pruned; persistMinimised(); }
}

function trayContext() {
  return {
    tasks: currentOrder().map((id) => {
      const task = id === ADHOC_ID ? null : tileTask(findTask(id));
      return { id, name: task ? task.name : 'Unassigned', adhoc: !task, ...(task?.deckName ? { deckName: task.deckName } : {}) };
    }),
    minimisedIds: [...minimisedIds],
  };
}

const trayHost = document.createElement('div');
trayHost.className = 'tray-pills';
let extensionTrayActive = false;

// Rows each task tile's rendered content was measured to need at its current
// column width, keyed by tile id (see layout.js fittedSpan). Only a tile whose
// content outgrows its estimate has an entry; it is re-measured on every render,
// so a tile whose content shrinks drops back to its estimate.
const measuredTileSpans = new Map();

function renderGrid(trayPass = 0, fitPass = 0) {
  // Only the grid view lays the board out: focus mode's `display: flex` would
  // otherwise bring a hidden board back beside Search or an extension view.
  // setView('grid') renders it again on the way back.
  if (currentView !== 'grid') return;
  const el = document.getElementById('grid');
  // Migrate a legacy single-value focus once the task list is known, then prune
  // stale ids. minimisedIds drives everything below: the board shows every tile
  // NOT in the set; the tray (trayHtml) shows those that are.
  const orderIds = currentOrder();
  reconcileMinimised(orderIds);

  extensionTrayActive = slots.syncTray(trayHost, extApi, trayContext(), latestGraph);
  const visible = visibleTileIds(orderIds, minimisedIds);
  // Exactly one visible tile → the big expanded focus view (unchanged look). More
  // than one → the normal packed grid. The tray is appended by both paths.
  if (visible.length === 1) { renderFocusedTile(el, visible[0]); return; }
  el.classList.remove('focus-mode');
  const byTask = new Map(boardTasks().map((t) => [t.id, []]));
  const noTask = [];
  for (const s of onBoard(latestSessions)) {
    const tid = assignedTaskId(s);
    if (tid) byTask.get(tid).push(s);
    else noTask.push(s);
  }
  const adhocOrdered = sortBucketSessions(noTask, ADHOC_ID);
  const adhocSessions = sortAsleepLast(adhocOrdered, phaseOf);
  const gridStyle = getComputedStyle(el);
  const gap = parseFloat(gridStyle.rowGap) || 0;
  const paddingY = parseFloat(gridStyle.paddingTop) + parseFloat(gridStyle.paddingBottom);
  const paddingX = parseFloat(gridStyle.paddingLeft) + parseFloat(gridStyle.paddingRight);
  el.style.setProperty('--board-row-gap', `${gap}px`);
  const hasTray = extensionTrayActive || minimisedIds.size > 0;
  const trayHeight = hasTray ? el.querySelector(':scope > .focus-switcher')?.getBoundingClientRect().height || 0 : null;
  const rowHeight = gridRowHeight(el.clientHeight, trayHeight, { gap, paddingY });
  function buildTiles() {
    const tileById = new Map(
      boardTasks().map((task) => {
        const ordered = sortBucketSessions(byTask.get(task.id) || [], task.id);
        const sessions = sortAsleepLast(ordered, phaseOf);
        // Tile height the `task.body` extensions want (e.g. the TODO zone); 0
        // when none is registered, which is also what a disabled one contributes.
        const bodyPx = slots.taskBodyWeight(task.id, latestGraph, { taskId: task.id, ...deckTaskFields(task) });
        const { visible: childRowCount, absorbed: absorbedChildCount, workflowBoxCount, subagentRowCount, subagentZoneCount, fullView: childFullViewCount } = childRowCounts(sessions.filter((s) => phaseOf(s) !== 'asleep'));
        return [task.id, { kind: 'task', id: task.id, task: tileTask(task), sessions, estimate: tileSpan(sessions, rowHeight, bodyPx, phaseOf, childRowCount, absorbedChildCount, workflowBoxCount, subagentRowCount, subagentZoneCount, childFullViewCount, collapsedSnoozed.has(task.id), gap) }];
      })
    );
    const {
      visible: adhocChildRowCount, absorbed: adhocAbsorbedChildCount, workflowBoxCount: adhocWorkflowBoxCount,
      subagentRowCount: adhocSubagentRowCount, subagentZoneCount: adhocSubagentZoneCount, fullView: adhocChildFullViewCount,
    } = childRowCounts(adhocSessions.filter((s) => phaseOf(s) !== 'asleep'));
    const adhocBodyPx = slots.taskBodyWeight(ADHOC_ID, latestGraph);
    tileById.set(ADHOC_ID, { kind: 'notask', id: ADHOC_ID, sessions: adhocSessions, estimate: tileSpan(adhocSessions, rowHeight, adhocBodyPx, phaseOf, adhocChildRowCount, adhocAbsorbedChildCount, adhocWorkflowBoxCount, adhocSubagentRowCount, adhocSubagentZoneCount, adhocChildFullViewCount, collapsedSnoozed.has(ADHOC_ID), gap) });
    const tiles = visible.map((id) => tileById.get(id)).filter(Boolean)
      .map((tile) => ({ ...tile, span: fittedSpan(tile.estimate, measuredTileSpans.get(tile.id)) }));
    return computeLayout(tiles, columnsForWidth(el, paddingX));
  }

  const canonical = buildTiles();
  let { placed, cols, rows } = canonical;
  if (taskDragActive && draggedTaskId && taskDropTargetId && taskDropTargetId !== draggedTaskId) {
    if (cols === 1) {
      const height = taskCellRects?.find((cell) => cell.id === draggedTaskId)?.rect.height;
      placed = canonical.placed.map((tile) => {
        if (tile.id === draggedTaskId) return { ...tile, kind: 'placeholder', placeholderHeight: height };
        if (tile.id === taskDropTargetId) return { ...tile, moveTarget: true, moveAfter: taskDropAfter };
        return tile;
      });
    } else {
      const swapped = localSwapPlacement(canonical.placed, draggedTaskId, taskDropTargetId);
      if (swapped) { placed = swapped.placed; rows = swapped.rows; }
    }
  }

  el.classList.toggle('single-column', cols === 1);
  el.classList.add('scrolling');
  el.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  el.style.gridTemplateRows = hasTray ? `repeat(${rows}, ${rowHeight}px) minmax(0, 1fr) auto` : '';
  el.style.gridAutoRows = `${rowHeight}px`;
  // Ghost "＋ new task" drop targets for every empty cell — invisible until a
  // session drag arms the grid (see armNewTask). Dropping one creates a task.
  const occupied = new Set();
  for (const p of placed) for (let r = p.rowStart; r < p.rowStart + p.span; r++) occupied.add(`${p.col}:${r}`);
  const ghosts = [];
  for (let c = 0; c < cols; c++) for (let r = 0; r < rows; r++) if (!occupied.has(`${c}:${r}`)) ghosts.push({ col: c, row: r });

  const scrollState = captureScrollState(el);
  const ctx = cardCtx();
  el.innerHTML = placed.map((t) => tileHtml(t, ctx)).join('') + ghosts.map(ghostHtml).join('') + trayHtml(visible);
  // Pin the tray to its own row spanning every column (grid-column via CSS). In the
  // scrolling layout it takes the last explicit track, after the spacer row that
  // keeps it at the bottom when the tiles don't fill the board.
  const tray = el.querySelector(':scope > .focus-switcher');
  if (tray) tray.style.gridRow = el.classList.contains('scrolling') ? `${rows + 2}` : '';
  wireGridEvents(el);
  wireTray(el);
  restoreScrollState(el, scrollState);
  if (tray && trayPass < 2 && Math.abs(tray.getBoundingClientRect().height - trayHeight) > 0.5) {
    renderGrid(trayPass + 1, fitPass);
    return;
  }
  // Grow a tile whose cards wrapped taller than tileSpan's estimate into the
  // rows it needs, then lay out once more. Each tile is measured on its own
  // content only, so neighbours never size each other and rows keep their fixed
  // height. Skipped mid-drag so the preview's spans hold still. Bounded: a
  // re-layout can change the column count and so the wrapping it measured.
  if (!taskDragActive && fitPass < 2 && fitTilesToContent(el, placed, rowHeight, gap)) {
    renderGrid(trayPass, fitPass + 1);
    return;
  }
  // A re-render replaces every element hint mode is pointing at, so re-resolve
  // the markers rather than letting the ~4s graph poll strand them over
  // detached nodes. After the scroll restore, since hint targets depend on what
  // is visible. A no-op unless hint mode is up.
  syncHints();

  // Freshly created task → drop straight into naming it.
  if (autoEditTaskId) {
    const cell = el.querySelector(`.task-cell[data-taskid="${CSS.escape(autoEditTaskId)}"]`);
    if (cell) {
      autoEditTaskId = null;
      beginTaskRename(cell, true);
    }
  }
  scheduleSnoozeWake();
}

// Re-measure every rendered task tile into measuredTileSpans; true when any
// tile's span would change, so the caller lays the board out again.
function fitTilesToContent(el, placed, rowHeight, gap) {
  let changed = false;
  for (const tile of placed) {
    if (tile.kind !== 'task' && tile.kind !== 'notask') continue;
    const cell = el.querySelector(tile.kind === 'notask' ? ':scope > .task-cell.no-task' : `:scope > .task-cell[data-taskid="${CSS.escape(tile.id)}"]`);
    if (!cell) continue;
    const measured = spanForHeight(taskContentHeight(cell), rowHeight, gap);
    const previous = measuredTileSpans.get(tile.id) || 0;
    const next = measured > tile.estimate ? measured : 0;
    if (next) measuredTileSpans.set(tile.id, next);
    else measuredTileSpans.delete(tile.id);
    if (next !== previous) changed = true;
  }
  return changed;
}

function renderFocusedTile(el, id) {
  const isAdhoc = id === ADHOC_ID;
  const sessions = sortAsleepLast(
    sortBucketSessions(
      onBoard(latestSessions).filter((s) => isAdhoc ? !assignedTaskId(s) : assignedTaskId(s) === id),
      id
    ),
    phaseOf
  );
  const tile = isAdhoc
    ? { kind: 'notask', id: ADHOC_ID, sessions, span: 1 }
    : { kind: 'task', id, task: tileTask(findTask(id)), sessions, span: 1 };
  el.classList.add('focus-mode');
  el.classList.remove('scrolling', 'single-column');
  el.style.gridTemplateColumns = '';
  el.style.gridTemplateRows = '';
  el.style.gridAutoRows = '';
  const scrollState = captureScrollState(el);
  el.innerHTML = tileHtml(tile, cardCtx(), { focusMode: true }) + trayHtml([id]);
  wireGridEvents(el);
  wireTray(el);
  restoreScrollState(el, scrollState);
  // A re-render replaces every element hint mode is pointing at, so re-resolve
  // the markers rather than letting the ~4s graph poll strand them over
  // detached nodes. After the scroll restore, since hint targets depend on what
  // is visible. A no-op unless hint mode is up.
  syncHints();
}

// Status class for a single session's switcher dot — same hue vocabulary as the
// card stripe but static (no animation).
function sessionDotStatus(s) {
  if (!s.managed) return 'idle';
  if (s.status === 'needs-you') return 'needs-you';
  if (justFinished.has(s.sessionId)) return 'just-finished';
  return displayStatus(s) || 'idle';
}

// The bottom tray: the tiles NOT in `visible` (so grid and tray can never show the
// same tile), one pill each. Reuses the .focus-switcher strip styling.
function trayHtml(visible) {
  if (extensionTrayActive) return '<div class="focus-switcher"><div data-tray-host></div></div>';
  const visibleSet = new Set(visible);
  const mins = currentOrder()
    .filter((id) => !visibleSet.has(id))
    .map((id) => (id === ADHOC_ID ? { id: ADHOC_ID, name: 'Unassigned' } : findTask(id)))
    .filter(Boolean);
  if (!mins.length) return '';
  const pills = mins.map((t) => {
    const sessions = sortBucketSessions(
      onBoard(latestSessions).filter((s) => {
        const tid = assignedTaskId(s);
        return (t.id === ADHOC_ID ? !tid : tid === t.id) && !isAsleep(s);
      }),
      t.id
    );
    const dots = sessions.map((s) => `<span class="switcher-dot ${esc(sessionDotStatus(s))}"></span>`).join('');
    return `<button class="switcher-pill" data-taskid="${esc(t.id)}" title="Restore ${esc(t.name)}">
      <span class="switcher-name">${esc(t.name)}</span><span class="switcher-dots">${dots}</span>
    </button>`;
  }).join('');
  // Restore-all sits first among the pills, wrapping and scrolling with them.
  return `<div class="focus-switcher"><div class="tray-pills"><button class="tray-restore-all" title="Restore all minimised tasks">Restore all</button>${pills}</div></div>`;
}

function wireTray(el) {
  const placeholder = el.querySelector('[data-tray-host]');
  if (placeholder) { placeholder.replaceWith(trayHost); return; }
  // Shift+click a pill to focus on just that task (everything else minimises),
  // same as the kebab menu's Focus action — a plain click only restores this one
  // alongside whatever's already visible.
  el.querySelectorAll('.switcher-pill').forEach((b) => {
    b.addEventListener('click', (e) => {
      if (e.shiftKey) return focusOnly(b.dataset.taskid);
      unminimise(b.dataset.taskid);
      scrollTaskIntoView(b.dataset.taskid);
    });
    b.addEventListener('contextmenu', (e) => {
      const taskId = b.dataset.taskid;
      if (taskId === ADHOC_ID) return;
      const task = findTask(taskId);
      if (!task) return;
      e.preventDefault();
      e.stopPropagation();
      mountMenu([
        { label: 'Archive task', icon: ARCHIVE_ICON, danger: true, run: () => archiveTask(taskId, task.name) },
      ], e.clientX, e.clientY);
    });
  });
  const restore = el.querySelector('.tray-restore-all');
  if (restore) restore.addEventListener('click', restoreAll);
}

// Same select-or-resume behavior a plain click on a card triggers — shared
// with the disabled sub-agent pill, which falls through to this instead of
// toggling (see wireGridEvents).
function focusSession(card) {
  const s = sessionByCard(card);
  if (s && !s.managed) resumeDormant(card);
  else selectSession(card);
}

// The `card.pill` slot's hosts: one `.card-meta-ext` per rendered card
// (cards.js cardPillHostHtml), reconciled as a SET because the board rebuilds
// its whole grid via innerHTML — every host is a fresh element each render, and
// a card that has gone is a host that simply isn't in this list, which is how
// its element gets torn down (slots.js syncHosts). Each host is updated with
// ITS OWN card's session, never the selected one, which is the difference from
// the panel slots' mountInto/update pair.
//
// A host whose data-card is no longer in the graph is skipped rather than mounted
// with a null session: a contribution reads the session it is handed, and the
// card is about to disappear on the next render anyway.
function mountCardPills(el) {
  const byCard = new Map(latestSessions.map((s) => [s.cardKey, s]));
  const entries = [];
  for (const host of el.querySelectorAll('.card-meta-ext')) {
    const s = byCard.get(host.closest('.session-card')?.dataset.card);
    if (s) entries.push({ host, session: s });
  }
  pruneSampleHosts();
  for (const [host, { session, hidden }] of sampleHosts) {
    if (!entries.some((e) => e.host === host)) entries.push({ host, session, hidden, sample: true });
  }
  slots.syncHosts('card.pill', entries, extApi, latestGraph);
}

// The `task.body` slot's hosts: one `.task-body-ext` per rendered tile
// (cards.js taskBodyHostHtml), Unassigned included, reconciled as a SET exactly
// like the card pills — every host is a fresh element each render, and a tile
// that has gone is torn down by omission. Each host's subject is its own tile's
// `{ taskId, adhocId, container }`.
function mountTaskBodies(el) {
  const entries = [];
  for (const host of el.querySelectorAll('.task-body-ext')) {
    const taskId = host.dataset.taskBody;
    if (taskId) entries.push({ host, session: { taskId, adhocId: ADHOC_ID, container: host, ...deckTaskFields(findTask(taskId)) } });
  }
  slots.syncHosts('task.body', entries, extApi, latestGraph);
}

let stopTaskScrollEdges = null;

function wireGridEvents(el) {
  // Both render paths (renderGrid and renderFocusedTile) end here, so this is
  // the one place the freshly-built cards' extension pill hosts can be filled
  // without the two sites drifting apart.
  mountCardPills(el);
  mountTaskBodies(el);
  stopTaskScrollEdges?.();
  stopTaskScrollEdges = watchTaskScrollEdges(el);
  // A worker spine row opens/menus exactly like a card (same data-sid contract), so
  // it shares this binding rather than a parallel one. A sub-agent row is included
  // here (not just via the panel's own binding) so the board's flat zone rows open
  // the detail modal too.
  el.querySelectorAll('.session-card, .worker-row, .subagent-row, .team-row').forEach((card) => {
    // A sub-agent row now nests INSIDE its owning .session-card (not a sibling
    // after it), so a click on the row bubbles up into the card's own listener
    // too. `rowAncestor !== card` catches exactly that bubbled case (the row's
    // OWN listener has rowAncestor === card, so it's unaffected) and bails before
    // the card acts on a click that its nested row already handled.
    const bubbledFromRow = (e) => {
      const rowAncestor = e.target.closest('.subagent-row');
      return rowAncestor != null && rowAncestor !== card;
    };
    const activate = (e) => {
      if (e.target.closest('button') || e.target.closest('.link-chip') || bubbledFromRow(e)) return;
      // A sub-agent row is a read-only artifact, not a session: open its detail
      // modal rather than selecting/resuming (it carries no data-sid).
      if (card.classList.contains('subagent-row')) {
        openSubagentModal(card.dataset.ownerSid, card.dataset.subagentId);
        return;
      }
      // A team-member row is not a session (it shares the lead's tmux, has no
      // card id): focus the lead so its shared session attaches.
      if (card.classList.contains('team-row')) {
        focusSession(card.dataset.leadCard);
        return;
      }
      focusSession(card.dataset.card);
    };
    card.addEventListener('click', activate);
    // Keyboard activation for the role="button"/tabindex on the row (and for
    // Vimium, which focuses a hint then activates it). Only act when the row
    // itself is focused — Enter inside a nested control is that control's.
    card.addEventListener('keydown', (e) => {
      if (e.target !== card) return;
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); activate(e); }
    });
    card.addEventListener('contextmenu', (e) => {
      if (card.classList.contains('subagent-row') || card.classList.contains('team-row') || bubbledFromRow(e)) return; // not a session — no card menu
      e.preventDefault();
      openCardMenu(card.dataset.card, e.clientX, e.clientY);
    });
    // Middle-click stops & archives in one gesture (same handler as the menu's
    // Stop & archive, no confirm — the post-archive toast offers immediate Resume).
    // The action runs on auxclick (button release); the mousedown preventDefault
    // only suppresses the browser's middle-button autoscroll cursor.
    card.addEventListener('mousedown', (e) => {
      if (e.button === 1) e.preventDefault();
    });
    card.addEventListener('auxclick', (e) => {
      if (e.button !== 1) return;
      if (card.classList.contains('subagent-row') || card.classList.contains('team-row') || bubbledFromRow(e)) return; // not a session — nothing to archive
      if (e.target.closest('button') || e.target.closest('.link-chip')) return;
      e.preventDefault();
      archiveSession(card.dataset.sid);
    });
  });
  // The show/hide pill on a card toggles that card's sub-agent zone visibility.
  // When disabled (no recent sub-agents — see subagentPillHtml), it's not a
  // native `disabled` button, so the click still fires here; fall through to
  // the same focus behavior clicking anywhere else on the card would trigger,
  // rather than swallowing it.
  el.querySelectorAll('.subagent-pill').forEach((pill) => {
    pill.addEventListener('click', (e) => {
      if (pill.getAttribute('aria-disabled') === 'true') {
        focusSession(pill.dataset.card);
        return;
      }
      e.stopPropagation();
      toggleSubagentShown(pill.dataset.sid);
    });
  });
  // Clicking a workflow header folds its worker spine away (and back). Keyboard-
  // reachable since the head carries role="button"/tabindex when it has workers.
  el.querySelectorAll('.workflow-head[role="button"]').forEach((head) => {
    const sid = head.closest('.workflow-box')?.dataset.sid;
    if (!sid) return;
    head.addEventListener('click', () => toggleWorkflowCollapse(sid));
    head.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); toggleWorkflowCollapse(sid); }
    });
  });
  el.querySelectorAll('.snooze-toggle').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      toggleSnoozedCollapse(btn.dataset.tile);
    });
  });
  el.querySelectorAll('.snoozed-row').forEach((row) => {
    row.addEventListener('contextmenu', (e) => {
      e.preventDefault();
      openCardMenu(row.dataset.card, e.clientX, e.clientY);
    });
  });
  // The wake-now sun on a snoozed row: the only way to unsnooze without right-clicking.
  // A snoozed session is often also suspended (≥1h snooze tore its tmux down), so
  // waking it must resume — not just select it onto the dead "Resume a copy" panel.
  el.querySelectorAll('.snooze-wake').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      wakeSession(btn.dataset.card);
    });
  });
  // Right-click anywhere on a task tile (but not on a card/row/button, which carry
  // their own menus) opens the task menu — a discoverable superset of the header
  // icon buttons, plus whatever `task.action` extensions add (New TODO, from the todos extension).
  el.querySelectorAll('.task-cell').forEach((cell) => {
    cell.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.session-card, .worker-row, .subagent-row, .snoozed-row, .task-body-ext [draggable], .workflow-head, button, input, .link-chip')) return;
      e.preventDefault();
      openTaskMenu(cell, e.clientX, e.clientY);
    });
  });
  wireGridDnd(el);
  wireTaskControls(el);
}

// Right-click menu on a session card: the same per-session actions as the detail
// panel's header, calling the same handlers so there's no second code path to
// keep in sync. One menu lives on <body> at a time; any dismissal (outside
// mousedown, Escape, scroll, resize) tears it down along with its listeners.
let overflowMenuEl = null;
let taskLinkResizeObserver = null;
function closeOverflowMenu() {
  if (!overflowMenuEl) return;
  overflowMenuEl.remove();
  overflowMenuEl = null;
  document.removeEventListener('mousedown', onOverflowMenuDismiss, true);
}
function onOverflowMenuDismiss(e) {
  if (overflowMenuEl && !overflowMenuEl.contains(e.target)) closeOverflowMenu();
}

let cardMenuEl = null;
// A flyout opened off a row with `submenu` (e.g. "Attach to…") — a second,
// independent floating element anchored beside its trigger row rather than a
// replacement for cardMenuEl, so the root menu stays open behind it (mirrors
// a native OS context menu's child menu). Only one deep — no submenu opens a
// further submenu of its own today.
let subMenuEl = null;
function closeSubMenu() {
  if (!subMenuEl) return;
  subMenuEl.remove();
  subMenuEl = null;
}
function closeCardMenu() {
  if (!cardMenuEl) return;
  closeSubMenu();
  cardMenuEl.remove();
  cardMenuEl = null;
  document.removeEventListener('mousedown', onCardMenuDismiss, true);
  document.removeEventListener('keydown', onCardMenuKey, true);
  window.removeEventListener('scroll', closeCardMenu, true);
  window.removeEventListener('resize', closeCardMenu);
  // applyGraph skips renderGrid while cardMenuEl is set (see there) so the poll
  // can't yank the menu closed mid-display; catch up once things settle. Deferred
  // to a microtask because mountMenu calls closeCardMenu() BEFORE it.run() — an
  // item's own handler runs right after this returns and may still need the
  // pre-close DOM (Rename, and an extension's New TODO, capture their tile's cell and
  // focus a fresh input into it) or may open a new menu itself (Snooze…). Rendering here
  // synchronously would yank that DOM out from under it; by the time this
  // microtask runs, gridEditing()/cardMenuEl reflect whatever run() just did.
  queueMicrotask(() => {
    if (currentView === 'grid' && !gridEditing() && !cardMenuEl) renderGrid();
  });
}
function onCardMenuDismiss(e) {
  if (subMenuEl?.contains(e.target)) return;
  if (cardMenuEl?.contains(e.target)) return;
  closeCardMenu();
}
// Move focus among the CURRENT front menu's real rows (the submenu if one is
// open, else the root — buttons only, since separators/headers are plain divs
// and querySelectorAll('.context-menu-item') already skips them for free).
// Wraps at the ends; starts from the first row if focus isn't currently on
// one of them (e.g. it landed elsewhere via Tab).
function focusMenuItem(dir) {
  const menu = subMenuEl || cardMenuEl;
  if (!menu) return;
  const items = Array.from(menu.querySelectorAll('.context-menu-item'));
  if (!items.length) return;
  const i = items.indexOf(document.activeElement);
  const next = i < 0 ? (dir > 0 ? 0 : items.length - 1) : (i + dir + items.length) % items.length;
  items[next].focus();
}
function onCardMenuKey(e) {
  // Escape closes one level at a time, like a native menu: the submenu first
  // (if open), then the root — never both in one press.
  if (e.key === 'Escape') {
    e.preventDefault();
    if (subMenuEl) { closeSubMenu(); cardMenuEl?.querySelector('.context-menu-item')?.focus(); }
    else closeCardMenu();
    return;
  }
  if (e.key === 'ArrowDown') { e.preventDefault(); focusMenuItem(1); return; }
  if (e.key === 'ArrowUp') { e.preventDefault(); focusMenuItem(-1); return; }
  // ArrowRight opens the focused row's submenu (if it has one); ArrowLeft
  // backs out of an open submenu to its trigger row — the standard nested
  // context-menu keyboard model.
  if (e.key === 'ArrowRight' && !subMenuEl) {
    const el = document.activeElement;
    if (el?.dataset.hasSubmenu) { e.preventDefault(); el.click(); }
    return;
  }
  if (e.key === 'ArrowLeft' && subMenuEl) {
    e.preventDefault();
    closeSubMenu();
    cardMenuEl?.querySelector('.context-menu-item')?.focus();
    return;
  }
  // Enter/Space activate the focused row via the browser's own native button
  // behavior — nothing to wire up here as long as a row actually has focus.
}
// Build a context-menu <div> from an items array ({label, icon?, trailing?,
// keepOpen?, run, submenu?, danger?, sep?, header?}) — shared by the root menu
// (mountMenu) and a flyout (openSubMenu). `trailing` is an optional
// right-aligned glyph (e.g. a tick marking an on/off toggle's state) —
// present-but-empty still reserves the slot so a toggle can fill it in place.
// `keepOpen` leaves the menu open after a click (for in-place toggles). `run`
// receives the click event. `submenu` (an items array, built eagerly like any
// other item) makes the row open a flyout instead of running an action — it
// takes over the trailing slot with a disclosure arrow.
function buildMenuEl(items) {
  const menu = document.createElement('div');
  menu.className = 'context-menu';
  for (const it of items) {
    if (it.sep) {
      const d = document.createElement('div');
      d.className = 'context-menu-sep';
      menu.appendChild(d);
      continue;
    }
    if (it.header) {
      const h = document.createElement('div');
      h.className = 'context-menu-header';
      h.textContent = it.header;
      menu.appendChild(h);
      continue;
    }
    const b = document.createElement('button');
    b.className = `context-menu-item${it.danger ? ' danger' : ''}`;
    const trailing = it.submenu
      ? `<span class="context-menu-trailing">${CHEVRON_RIGHT_ICON}</span>`
      : ('trailing' in it ? `<span class="context-menu-trailing">${it.trailing || ''}</span>` : '');
    b.innerHTML = `${it.icon || ''}<span>${esc(it.label)}</span>${trailing}`;
    if (it.title) b.title = it.title;
    if (it.disabled) b.disabled = true;
    if (it.submenu) {
      b.dataset.hasSubmenu = '1';
      b.setAttribute('aria-haspopup', 'true');
      // Own click, not the plain-item listener below: opens a flyout beside
      // this row and leaves the root menu (and any other open submenu) alone
      // rather than dismissing anything.
      b.addEventListener('click', (e) => { e.stopPropagation(); openSubMenu(it.submenu, b); });
    } else {
      // Pass the click event through so an item can react to modifier keys.
      // Other items ignore it. keepOpen items (in-place toggles) leave the
      // menu mounted; the rest dismiss the whole stack (root + any submenu).
      b.addEventListener('click', (e) => { if (!it.keepOpen) closeCardMenu(); it.run(e); });
    }
    menu.appendChild(b);
  }
  return menu;
}
// Open (or replace) the flyout beside `anchorEl` — a row inside cardMenuEl
// that declared `submenu`. Positioned to the anchor row's right by default,
// flipped to its left if it would overflow the viewport; vertically clamped
// like the root menu. Only one submenu is ever open at a time.
function openSubMenu(items, anchorEl) {
  closeSubMenu();
  const menu = buildMenuEl(items);
  menu.style.visibility = 'hidden';
  document.body.appendChild(menu);
  const anchor = anchorEl.getBoundingClientRect();
  const { width, height } = menu.getBoundingClientRect();
  const left = anchor.right + width > window.innerWidth - 4
    ? Math.max(4, anchor.left - width)
    : anchor.right;
  menu.style.left = `${left}px`;
  menu.style.top = `${Math.max(4, Math.min(anchor.top, window.innerHeight - height - 4))}px`;
  menu.style.visibility = '';
  subMenuEl = menu;
  menu.querySelector('.context-menu-item')?.focus();
}
// Build + mount a context menu from an items array at (x,y), clamped into the
// viewport — see buildMenuEl for the item shape. Returns nothing; sets
// cardMenuEl.
function mountMenu(items, x, y) {
  closeCardMenu();
  const menu = buildMenuEl(items);
  // Mount hidden to measure, then clamp inside the viewport so a card near the
  // right/bottom edge flips the menu back rather than spilling off-screen.
  menu.style.visibility = 'hidden';
  document.body.appendChild(menu);
  const { width, height } = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - height - 4))}px`;
  menu.style.visibility = '';
  cardMenuEl = menu;
  document.addEventListener('mousedown', onCardMenuDismiss, true);
  document.addEventListener('keydown', onCardMenuKey, true);
  window.addEventListener('scroll', closeCardMenu, true);
  window.addEventListener('resize', closeCardMenu);
  // Land focus on the first row immediately so a keyboard-opened menu (e.g.
  // Ctrl+Cmd+S) is navigable right away — arrow keys move focus (see
  // onCardMenuKey), Enter/Space activate the focused row natively.
  menu.querySelector('.context-menu-item')?.focus();
}

// Shared "Auto-fix PR checks" toggle row for the card + Actions menus. keepOpen
// so a click flips it in place (the tick updates optimistically off a local
// `on`) rather than dismissing the menu; the server round-trip + next graph poll
// reconcile the persisted state. run gets the click event — its currentTarget is
// the row button, whose trailing slot holds the tick.
// Every file link clicked in a session's chat or terminal: a `file.open`
// extension may take it, otherwise the board's own preview opens.
function openFile(path, { card, source }) {
  const sessionId = sessionIdOf(card);
  if (slots.fileOpen({ path, sessionId, source }, latestGraph, extApi)) return;
  openFilePreview(path, { card });
}

// `card.action` extension items for one card, in the menu's own item shape.
// Sits with the per-session settings (auto-fix, auto-merge) in both the card
// right-click menu and the pane's Actions menu. `hint` is extension TEXT, so it
// is escaped into the trailing slot; slots.js has already guarded `run`.
function extMenuItems(s) {
  return slots.menuItems(s, latestGraph, extApi).map((it) => ({
    label: it.label,
    icon: it.icon,
    danger: it.danger,
    run: it.run,
    ...(it.hint ? { trailing: `<span class="context-menu-hint">${esc(it.hint)}</span>` } : {}),
  }));
}

// The subject a task tile hands its `task.action` and `task.button`
// contributions: `{ id, name, adhoc }`, the no-task tile carrying ADHOC_ID, plus
// deckId/deckTaskId for another deck's task.
function taskSubject(tileKey) {
  const isNoTask = tileKey === ADHOC_ID;
  const task = isNoTask ? null : findTask(tileKey);
  return { id: tileKey, name: task?.name ?? null, adhoc: isNoTask, ...deckTaskFields(task) };
}

// `task.action` extension items for one task tile's right-click menu, in the
// same item shape as extMenuItems. The subject is the tile — `{ id, name,
// adhoc }`, the no-task tile carrying ADHOC_ID — not the DOM cell.
function extTaskMenuItems(taskId, isNoTask) {
  // Core carries Minimise in both task menus, so the legacy minimise-task
  // extension's own item is dropped rather than shown twice.
  return slots.taskMenuItems(taskSubject(isNoTask ? ADHOC_ID : taskId), latestGraph, extApi)
    .filter((it) => !(it.extId === 'minimise-task' && it.label === 'Minimise'))
    .map((it) => ({
      label: it.label,
      icon: it.icon,
      danger: it.danger,
      run: it.run,
      ...(it.hint ? { trailing: `<span class="context-menu-hint">${esc(it.hint)}</span>` } : {}),
    }));
}

function taskMinimiseMenuItem(taskId) {
  const adhoc = taskId === ADHOC_ID;
  const task = { id: taskId, name: adhoc ? 'Unassigned' : findTask(taskId)?.name, adhoc };
  return slots.trayMinimiseItem(task, latestGraph, extApi)
    || { label: 'Minimise', icon: MINIMISE_ICON, run: () => minimise(taskId) };
}

function openTaskViewMenu(x, y) {
  const item = slots.trayBackgroundItem(latestGraph, extApi);
  mountMenu([
    deckEntries.length > 1
      ? { label: 'New task', icon: PLUS_ICON, submenu: newTaskDeckItems() }
      : { label: 'New task', icon: PLUS_ICON, run: () => createTask() },
    ...(item ? [item] : []),
  ], x, y);
}

function autoFixMenuItem(s) {
  let on = Boolean(s.autoFixPrChecks);
  return {
    label: 'Auto-fix PR checks',
    action: 'session.auto-fix-pr-checks',
    icon: GITHUB_ICON,
    trailing: on ? CHECK_ICON : '',
    keepOpen: true,
    run: (e) => {
      on = !on;
      send({ type: 'auto-fix-pr-checks', sessionId: s.sessionId, enabled: on });
      const t = e.currentTarget.querySelector('.context-menu-trailing');
      if (t) t.innerHTML = on ? CHECK_ICON : '';
    },
  };
}

// Shared "Auto-merge when checks pass" toggle, sibling to autoFixMenuItem. When
// on, the server merges this session's PR on the passing transition. Defaults
// OFF (merging is consequential), so the optimistic tick starts blank.
function autoMergeMenuItem(s) {
  let on = Boolean(s.autoMergeOnPass);
  return {
    label: 'Auto-merge when checks pass',
    action: 'session.auto-merge-on-pass',
    icon: GITHUB_ICON,
    trailing: on ? CHECK_ICON : '',
    keepOpen: true,
    run: (e) => {
      on = !on;
      send({ type: 'auto-merge-on-pass', sessionId: s.sessionId, enabled: on });
      const t = e.currentTarget.querySelector('.context-menu-trailing');
      if (t) t.innerHTML = on ? CHECK_ICON : '';
    },
  };
}

// "Peer review session": open the dispatch dialog pre-filled to launch a fresh
// session that reviews this one's work — same folder (so it sees the live,
// uncommitted WIP), the complementary agent (Claude↔Codex), and a seeded review
// prompt. Shares the dir without owning a worktree — see the review-session design.
function peerReviewSession(sessionId) {
  const s = latestSessions.find((sess) => sess.sessionId === sessionId);
  if (!s) return;
  openDispatch(assignedTaskId(sessionId), reviewDispatchOpts(sessionId, s));
}

// "Full view" toggle row for a CHILD session's card/Actions menu (a session with
// parentSession set — a workflow worker, or any other nested child; a merely
// `spawnedBy` top-level session already renders full and never offers this).
// Same keepOpen/optimistic-tick shape as autoFixMenuItem, PLUS an immediate
// renderGrid() — unlike autoFix/autoMerge (whose persisted state only changes
// a small chip, invisible until the menu next re-renders anyway), this toggle
// reshapes the whole row (compact `.worker-row` ↔ full `.session-card`), so
// waiting for the poll-driven rebuild on menu close reads as broken rather
// than just stale. Safe to call synchronously here even though a card menu is
// open: mountMenu appends the menu to <body>, not inside #grid, so re-rendering
// the grid can't yank it out from under the click that's still running — unlike
// the poll-driven renderGridIfVisible() (gated on !cardMenuEl for exactly that
// reason against OTHER in-flight interactions, e.g. Rename's captured input).
// `s` is the live latestSessions entry AT THE TIME THE MENU OPENED — but a
// graph poll (every ~4s) reassigns `latestSessions` to brand-new objects even
// while the menu stays open (applyGraph only skips the *render* while
// cardMenuEl is set, not the reassignment), so `s` can go stale/detached
// mid-menu. `run` below re-resolves the CURRENT entry by id and mutates that
// one too, or the immediate renderGrid() reads the untouched array and
// silently no-ops until the menu closes and a later poll catches up.
function childFullViewMenuItem(s) {
  const sessionId = s.sessionId;
  let on = isChildFullView(s);
  return {
    label: 'Full view',
    action: 'session.set-child-full-view',
    icon: MAXIMIZE_ICON,
    trailing: on ? CHECK_ICON : '',
    keepOpen: true,
    run: (e) => {
      const live = latestSessions.find((x) => x.sessionId === sessionId);
      on = !(live ? isChildFullView(live) : on);
      if (live) live.childFullView = on;
      s.childFullView = on;
      toggleChildFullView(sessionId, on);
      const t = e.currentTarget.querySelector('.context-menu-trailing');
      if (t) t.innerHTML = on ? CHECK_ICON : '';
      if (currentView === 'grid') renderGrid();
    },
  };
}

// Promote ("Detach"): clear parentSession, moving a nested child (and any of
// its OWN children, untouched) to the top level. Quiet — no confirm dialog
// (reversible: Attach undoes it) and no success toast; the board re-renders
// off the next graph push. Failure (e.g. a workflow-worker guard) surfaces
// via the generic {type:'error'} handler's toast.
function promoteSession(sessionId) {
  send({ type: 'detach', sessionId });
}

// Attach: nest `sessionId` under `parentSessionId`. Same quiet, no-toast
// pattern as promoteSession.
function attachSession(sessionId, parentSessionId) {
  send({ type: 'attach', sessionId, parentSessionId });
}

// "Attach to…" flyout items (opened via buildMenuEl's `submenu` support, a
// true child menu beside its trigger row — see openSubMenu): every other
// session on this one's task/bucket, excluding itself, its current parent,
// and its own current descendants (attachCandidates), the recorded spawner
// pinned first (orderAttachCandidates) and tagged, each label indented by its
// CURRENT nesting depth so the picker shows the tree shape being chosen into.
function attachMenuItems(sessionId) {
  const s = latestSessions.find((sess) => sess.sessionId === sessionId);
  if (!s) return [];
  const byId = new Map(latestSessions.filter((sess) => sess.deckId === s.deckId).map((sess) => [sess.sessionId, sess]));
  const candidates = orderAttachCandidates(attachCandidates(sessionId, onBoard(latestSessions).filter((x) => x.deckId === s.deckId), assignedTaskId), s.spawnedBy);
  return candidates.map((c) => {
    const depth = nestingDepth(c, byId);
    const prefix = depth ? '— '.repeat(depth) : '';
    const spawnerTag = c.sessionId === s.spawnedBy ? ' (spawner)' : '';
    return { label: `${prefix}${c.label}${spawnerTag}`, icon: ATTACH_ICON, run: () => attachSession(sessionId, c.sessionId) };
  });
}

// An agent whose adapter cannot branch a conversation (agy) offers no Fork.
const canFork = (s) => providerMetadataFor(s?.agent).fork !== false;
const canResume = (s) => providerMetadataFor(s?.agent).resume !== false;

function openCardMenu(card, x, y) {
  const s = sessionByCard(card);
  if (!s) return;
  actingCard = card;
  const { sessionId } = s;
  const snoozed = isAsleep(s);
  const byId = new Map(latestSessions.map((sess) => [sess.sessionId, sess]));
  // Rename edits the panel title, so select first to open the panel — exactly
  // what the pencil button assumes. Fork/Archive act on the id directly.
  const items = [
    { label: 'Rename', icon: PENCIL_ICON, action: 'session.rename', run: () => { selectSession(card); beginRename(card); } },
    ...(!snoozed && canFork(s) ? [{ label: 'Fork', icon: FORK_ICON, action: 'session.fork', run: () => openFork(sessionId) }] : []),
    ...(!snoozed ? [{ label: 'Peer review session…', icon: PLUS_ICON, action: 'session.dispatch', run: () => peerReviewSession(sessionId) }] : []),
    { label: 'View diff', icon: DIFF_ICON, action: 'session.view-diff', trailing: KBD_DIFF, run: () => openDiffPanel(card) },
    { label: 'Copy reference', icon: COPY_ICON, run: () => copySessionReference(s) },
    ...(storedPrompt(s) ? [{ label: 'Copy prompt', icon: COPY_ICON, run: () => copyPrompt(storedPrompt(s)) }] : []),
    ...(s.exitOutput ? [{ label: 'Show last output', icon: ROBOT_ICON, run: () => selectSession(card) }] : []),
    { sep: true },
    ...(snoozed ? [
      { label: 'Unsnooze', icon: CLOCK_ICON, action: 'session.snooze-clear', run: () => wakeSession(card) },
      { label: 'Extend snooze…', icon: CLOCK_ICON, action: 'session.snooze-set', run: () => openSnoozeMenu(sessionId, x, y) },
    ] : [
      { label: 'Snooze…', icon: CLOCK_ICON, action: 'session.snooze-set', run: () => openSnoozeMenu(sessionId, x, y) },
      unread.has(sessionId)
        ? { label: 'Mark read', icon: BELL_ICON, run: () => setUnread(sessionId, false) }
        : { label: 'Mark unread', icon: BELL_ICON, run: () => setUnread(sessionId, true) },
    ]),
    // The PR-check toggles are per-session settings, not actions — set them off behind
    // their own divider, just above Archive, rather than mixed in with the actions.
    ...(!snoozed ? [{ sep: true }, autoFixMenuItem(s), autoMergeMenuItem(s), ...extMenuItems(s)]
      : (extMenuItems(s).length ? [{ sep: true }, ...extMenuItems(s)] : [])),
    { sep: true },
    // Restart (kill tmux + relaunch with --resume) only makes sense while the
    // session is live; a dormant/snoozed card already offers Resume elsewhere.
    ...(s.managed && canResume(s) ? [{ label: 'Restart', icon: RESTART_ICON, action: 'session.resume', run: () => restartSession(sessionId) }] : []),
    // Promote is offered only for a nested session, and never for a workflow
    // worker (its orchestrator's autopilot run tracks it — promoting would
    // desync that). Attach is offered whenever there's at least one valid
    // same-task target to attach under.
    ...(s.parentSession && !isWorkflowWorker(s, byId) ? [{ label: 'Promote to full session', icon: PROMOTE_ICON, action: 'session.detach', run: () => promoteSession(sessionId) }] : []),
    // "Full view" only makes sense for a genuine CHILD (parentSession set) — a
    // top-level session already renders full, whether or not it's `spawnedBy`.
    ...(s.parentSession ? [childFullViewMenuItem(s)] : []),
    ...(attachCandidates(sessionId, onBoard(latestSessions).filter((x) => x.deckId === s.deckId), assignedTaskId).length ? [{ label: 'Attach to…', icon: ATTACH_ICON, action: 'session.attach', submenu: attachMenuItems(sessionId) }] : []),
    { label: 'Archive', icon: ARCHIVE_ICON, action: 'session.archive', danger: true, run: () => archiveSession(sessionId) },
  ];
  mountMenu(supportedItems(items, (action) => canAct(action, s)), x, y);
}

// A line to paste into another agent's chat: the id is what read_session_transcript
// takes, and naming the tool saves the reader a list_sessions lookup.
function copySessionReference(s) {
  const ref = `Agent Wrangler session "${s.label || s.sessionId.slice(0, 8)}" (id: ${s.sessionId}) — read it with the read_session_transcript tool`;
  const p = navigator.clipboard?.writeText(ref);
  if (!p) return toast('Clipboard unavailable', true, { snooze: false });
  p.then(() => toast('Copied session reference', 'success', { duration: 1500, snooze: false }), () => toast('Could not copy to clipboard', true, { snooze: false }));
}

// The session pane header's "Actions" overflow menu — the inline icon row
// collapsed into one menu. Anchored under the Actions button; reuses the same
// mountMenu primitive as the card right-click menu. Mirrors that menu's
// fork/snooze entries but drops Rename (the title click owns it).
function openActionsMenu(card, x, y) {
  const s = sessionByCard(card);
  if (!s) return;
  actingCard = card;
  const { sessionId } = s;
  const byId = new Map(latestSessions.map((sess) => [sess.sessionId, sess]));
  const items = [
    ...(canFork(s) ? [{ label: 'Fork session', icon: FORK_ICON, action: 'session.fork', trailing: KBD_FORK, run: () => openFork(sessionId) }] : []),
    { label: 'Peer review session…', icon: PLUS_ICON, action: 'session.dispatch', trailing: KBD_PEER_REVIEW, run: () => peerReviewSession(sessionId) },
    // Re-rendered so an embedded panel's Diff button lights up (api.mountSession).
    { label: 'View diff', icon: DIFF_ICON, action: 'session.view-diff', trailing: KBD_DIFF, run: () => { openDiffPanel(card); if (sessionEmbed.active()) renderPanel(card); } },
    // Gated on `cwd`, not `managed` — the server handler (open-terminal-for-session.js)
    // only needs entry.cwd to create an independent shell tmux; it doesn't touch the
    // agent's own pane, so this works on a dormant session too (a bad cwd just surfaces
    // the handler's own error) and doesn't care whether the panel is showing Chat or
    // Terminal for this session.
    ...(s.cwd ? [{ label: 'Open terminal', icon: TERMINAL_ICON, action: 'session.open-terminal', trailing: KBD_TERMINAL, run: () => send({ type: 'open-terminal-for-session', sessionId }) }] : []),
    { label: 'Copy reference', icon: COPY_ICON, run: () => copySessionReference(s) },
    ...(storedPrompt(s) ? [{ label: 'Copy prompt', icon: COPY_ICON, run: () => copyPrompt(storedPrompt(s)) }] : []),
    isAsleep(s)
      ? { label: 'Unsnooze', icon: CLOCK_ICON, action: 'session.snooze-clear', trailing: KBD_SNOOZE, run: () => wakeSession(card) }
      : { label: 'Snooze…', icon: CLOCK_ICON, action: 'session.snooze-set', trailing: KBD_SNOOZE, run: () => openSnoozeMenu(sessionId, x, y) },
    autoFixMenuItem(s),
    autoMergeMenuItem(s),
    ...extMenuItems(s),
    { sep: true },
    ...(s.managed && canResume(s) ? [{ label: 'Restart', icon: RESTART_ICON, action: 'session.resume', trailing: KBD_RESTART, run: () => restartSession(sessionId) }] : []),
    ...(s.parentSession && !isWorkflowWorker(s, byId) ? [{ label: 'Promote to full session', icon: PROMOTE_ICON, action: 'session.detach', run: () => promoteSession(sessionId) }] : []),
    ...(s.parentSession ? [childFullViewMenuItem(s)] : []),
    ...(attachCandidates(sessionId, onBoard(latestSessions).filter((x) => x.deckId === s.deckId), assignedTaskId).length ? [{ label: 'Attach to…', icon: ATTACH_ICON, action: 'session.attach', submenu: attachMenuItems(sessionId) }] : []),
    { label: 'Stop & archive', icon: ARCHIVE_ICON, action: 'session.archive', danger: true, run: () => archiveSession(sessionId) },
  ];
  mountMenu(supportedItems(items, (action) => canAct(action, s)), x, y);
}

// Mirrors set-session-model.js's own refusals, so the chat view only offers the
// menu where the server would honour it. Kept as one named predicate rather than
// inline conditions because the two sides have to agree: a mismatch here shows a
// menu whose every choice fails.
function canSwitchModel(s) {
  return canSwitchProviderModel(s && { managed: s.managed, agent: s.agent, status: displayStatus(s) });
}

// What this browser last asked for, per card id. Needed only to break one
// ambiguity: the pane's status bar says "Sonnet 5.5" for both `sonnet` and
// `sonnet[1m]`, so the label alone cannot say which row to tick. In-memory and
// unpersisted — it is a tie-break, not a record, and it is only trusted when the
// pane still agrees with it (see isCurrentModel).
const lastModelSet = new Map();

// Pick a model for a live session — the chat view's model chip. Sends the same
// `/model <name>` the pane takes; the board confirms it on the next turn via
// modelPill (read from the transcript), so nothing is assumed here.
function openModelMenu(sessionId, x, y) {
  const s = latestSessions.find((sess) => sess.sessionId === sessionId);
  if (!canSwitchModel(s)) return;
  const provider = availableAgents.find((a) => a.id === (s.agent ?? 'claude'));
  const models = provider?.models || [];
  if (!models.length) return;
  // Ticked against what the CHIP shows, which is the pane's own live label —
  // not s.modelPill, which is derived from the last assistant message and so
  // still names the old model right after a switch. That mismatch was the bug:
  // the menu claimed Opus was selected while the pane said Sonnet.
  const current = chatView.currentModelLabel();
  const ticked = currentModelValue(models, current, lastModelSet.get(sessionId));
  mountMenu([
    // Said once, up front, because it is genuinely surprising: /model is not
    // scoped to this session. Verified — it writes "model" into
    // ~/.claude/settings.json, so it becomes the default for every new Claude
    // session, launched by Agent Wrangler or not.
    ...(provider.controls?.modelSwitchNote ? [{ header: provider.controls.modelSwitchNote }] : []),
    ...models.map((m) => ({
      label: m.label,
      // `trailing` rather than `icon`, and present on every row even when empty:
      // that is what reserves the slot so the labels stay aligned instead of the
      // checked row sitting indented from the rest (same idiom as the auto-fix and
      // auto-merge menu items).
      trailing: m.value === ticked ? CHECK_ICON : '',
      run: () => {
        lastModelSet.set(sessionId, m.value);
        send({ type: 'set-session-model', sessionId, model: m.value });
      },
    })),
  ], x, y);
}

function clearableInTask(taskId) {
  const isAdhoc = taskId === ADHOC_ID;
  const sessions = onBoard(latestSessions).filter((s) => {
    const tid = assignedTaskId(s);
    return isAdhoc ? !tid : tid === taskId;
  });
  return clearableSessions(sessions, { justFinished, unread, isAcknowledged, phaseOf });
}

function clearTaskStatuses(taskId) {
  let hadUnread = false;
  let hadJustFinished = false;
  for (const s of clearableInTask(taskId)) {
    acknowledgedAt.set(s.sessionId, s.updatedAt ?? null);
    if (justFinished.delete(s.sessionId)) hadJustFinished = true;
    if (unread.delete(s.sessionId)) hadUnread = true;
    if (phaseOf(s) === 'awake') send({ type: 'snooze-clear', sessionId: s.sessionId, card: s.cardKey });
  }
  persistAcknowledged();
  if (hadJustFinished) persistJustFinished();
  if (hadUnread) persistUnread();
  if (currentView === 'grid') renderGrid();
}

function clearStatusesMenuItems(taskId) {
  return clearableInTask(taskId).length
    ? [{ label: 'Clear statuses', icon: BELL_ICON, run: () => clearTaskStatuses(taskId) }]
    : [];
}

// The task tile's kebab menu combines view actions and extension task actions.
// Archive is available only for real tasks. Sort stays open as a ticked toggle.
function openTaskActionsMenu(taskId, x, y) {
  const isAdhoc = taskId === ADHOC_ID;
  const task = isAdhoc ? null : findTask(taskId);
  if (!isAdhoc && !task) return;
  const extItems = extTaskMenuItems(isAdhoc ? null : taskId, isAdhoc);
  const sortOn = activitySortedTasks.has(taskId);
  const items = [
    { label: 'Focus', icon: FOCUS_ICON, run: () => focusOnly(taskId) },
    taskMinimiseMenuItem(taskId),
    ...clearStatusesMenuItems(taskId),
    { label: 'Sort by activity', icon: SORT_ICON, keepOpen: true, trailing: sortOn ? CHECK_ICON : '',
      run: (e) => {
        toggleActivitySort(taskId);
        const now = activitySortedTasks.has(taskId);
        const slot = e.currentTarget.querySelector('.context-menu-trailing');
        if (slot) slot.innerHTML = now ? CHECK_ICON : '';
      } },
    ...(extItems.length || !isAdhoc ? [{ sep: true }, ...extItems] : []),
    ...(isAdhoc ? [] : [
      { label: 'Archive task', icon: ARCHIVE_ICON, danger: true, run: () => archiveTask(taskId, task.name) },
    ]),
  ];
  mountMenu(items, x, y);
}

// Second-level menu: pick a snooze duration. Each preset resolves to an absolute
// `until` via the pure module. (A custom date/time picker is a day-2 follow-up.)
function openSnoozeMenu(sessionId, x, y) {
  const now = Date.now();
  const setUntil = (until) => {
    if (!until) return;
    // Presets are instant and comment-less — the note field lives only on the
    // Custom modal (snoozeSetMessage carries no comment when none is given).
    send(snoozeSetMessage(sessionId, until));
    // Snoozing sets a session aside — if it's the one open, close its view (and
    // clear the #session deep link, so a refresh doesn't reopen it). Detaches the
    // terminal only; the tmux session keeps running.
    if (cardOf(sessionId) === selectedCard) deselectSession();
  };
  const items = [
    { label: '1 hour', icon: CLOCK_ICON, run: () => setUntil(resolveUntil('1h', now)) },
    { label: '4 hours', icon: CLOCK_ICON, run: () => setUntil(resolveUntil('4h', now)) },
    { label: 'Until tomorrow (8am)', icon: CLOCK_ICON, run: () => setUntil(resolveUntil('tomorrow', now)) },
    { label: 'Next week (Mon 8am)', icon: CLOCK_ICON, run: () => setUntil(resolveUntil('next-week', now)) },
    { sep: true },
    { label: 'Custom…', icon: CLOCK_ICON, run: () => openCustomSnooze(sessionId) },
  ];
  mountMenu(items, x, y);
}

function archiveTaskFromCell(cell) {
  archiveTask(cell.dataset.taskid, cell.querySelector('.task-name').textContent);
}

// Archive a task: sets it aside (durably — see taskStore.archiveTask) rather
// than deleting it, and cascade-archives any of its currently-live sessions the
// same way "Archive all" does for a session's descendant tree. Only that live
// cascade is consequential enough to confirm; an empty task archives instantly
// with the same delete-style Restore-toast UX. The final toast waits for the
// server's task-archived reply (not fired optimistically here) since the
// cascade's kill-jobs-first wait can take several seconds per session.
async function archiveTask(taskId, name) {
  const liveCount = latestSessions.filter((s) => assignedTaskId(s) === taskId).length;
  if (liveCount > 0) {
    const result = await confirmDialog({
      title: 'Archive this task?',
      body: `"${name}" has ${liveCount} running session${liveCount > 1 ? 's' : ''}. Archiving the task archives ${liveCount > 1 ? 'them' : 'it'} too — stopped but individually resumable later. The task and its sessions can be found and restored under Search's Archived filter at any time, exactly as they are now.`,
      okLabel: 'Archive task',
      danger: true,
    });
    if (result !== 'ok') return;
    toast('Archiving task…', false, { snooze: false });
  }
  send({ type: 'task-archive', taskId });
}

// Restore an archived task, from Search's archived rows (a later, deliberate
// action — unlike the toast's immediate force-restore right after archiving).
// Looks up sessions still cascade-archived with this task (viaTaskArchive)
// fresh at click time, so a session already resumed individually since the
// archive isn't double-counted or double-resumed. Zero cascaded sessions skips
// the dialog entirely — there's nothing to choose between. Search's browse
// list no longer visually singles out which rows would come back with the
// task (every task cluster looks the same now — see search.js), so this
// dialog is the one place left that names them.
export async function restoreTaskWithPrompt(taskId, name) {
  const cascaded = latestHistory.filter((h) => h.viaTaskArchive === taskId);
  if (!cascaded.length) {
    send({ type: 'task-unarchive', taskId, restoreSessions: false });
    toast('Task restored', false, { snooze: false });
    return;
  }
  const names = cascaded.map((h) => h.label || h.sessionId.slice(0, 8));
  const body = `This task has ${cascaded.length} session${cascaded.length > 1 ? 's' : ''} that ${cascaded.length > 1 ? 'were' : 'was'} archived along with it. Restore ${cascaded.length > 1 ? 'them' : 'it'} too?\n\n${names.map((n) => `• ${n}`).join('\n')}`;
  const result = await confirmDialog({
    title: `Restore "${name}"?`,
    body,
    okLabel: 'Restore task + sessions',
    extraLabel: 'Task only',
  });
  if (result === 'cancel') return;
  send({ type: 'task-unarchive', taskId, restoreSessions: result === 'ok' });
  toast(result === 'ok' ? 'Task and sessions restored' : 'Task restored', false, { snooze: false });
}

function openTaskMenu(cell, x, y) {
  const isNoTask = cell.dataset.entity === 'no-task';
  const taskId = isNoTask ? null : cell.dataset.taskid;
  const extItems = extTaskMenuItems(taskId, isNoTask);
  const items = [
    { label: 'New session', icon: TERMINAL_ICON, run: () => openDispatch(taskId) },
    ...(!isNoTask ? [
      { label: 'Rename', icon: PENCIL_ICON, run: () => beginTaskRename(cell) },
    ] : []),
    taskMinimiseMenuItem(isNoTask ? ADHOC_ID : taskId),
    ...clearStatusesMenuItems(isNoTask ? ADHOC_ID : taskId),
    ...(extItems.length ? [{ sep: true }, ...extItems] : []),
    ...(!isNoTask ? [
      { sep: true },
      { label: 'Archive task', icon: ARCHIVE_ICON, danger: true, run: () => archiveTaskFromCell(cell) },
    ] : []),
  ];
  mountMenu(items, x, y);
}

// HTML5 drag-and-drop. Sessions carry {kind:'session', sessionId}; task headers
// carry {kind:'task', taskId} for reordering.
function wireGridDnd(el) {
  // Task reordering is handled on the persistent #grid element, not per-cell:
  // each dragover re-renders the packed board (the swap preview reflows columns),
  // which would destroy a cell's own listeners mid-drag and can slide the
  // placeholder or a ghost cell under the cursor. Listening on #grid (wired once)
  // means moves and drops register anywhere on the board, and the swap target is
  // derived from tile geometry rather than whatever element is under the cursor.
  if (!el._taskDndWired) {
    el._taskDndWired = true;
    el.addEventListener('dragover', (e) => {
      if (!taskDragActive) return;
      e.preventDefault();
      const t = taskTargetAt(e.clientX, e.clientY);
      const rect = taskCellRects?.find((cell) => cell.id === t)?.rect;
      const after = el.classList.contains('single-column') && rect
        ? e.clientY + el.scrollTop >= (rect.top + rect.bottom) / 2 : false;
      // Over a gap/placeholder → keep the current target so the preview is steady.
      if (t === draggedTaskId) {
        if (taskDropTargetId !== null) { taskDropTargetId = null; renderGrid(); }
      } else if (t && (t !== taskDropTargetId || after !== taskDropAfter)) {
        taskDropTargetId = t;
        taskDropAfter = after;
        renderGrid();
      }
    });
    el.addEventListener('drop', (e) => {
      if (!taskDragActive) return;
      e.preventDefault();
      commitTaskReorder();
    });
  }

  // A workflow box drags as one unit (its data-sid is the orchestrator's); the
  // orchestrator card nested inside is draggable="false" so it never starts its own
  // drag — only the box does. A plain parent-with-children (or a workflow box that
  // also has a live team) is wrapped one level further in a .child-group (cards.js
  // childGroupHtml/renderTileCards), which is what carries data-sid + draggable
  // there — the card/box nested inside is rendered non-draggable (`nested`) for the
  // same reason the orchestrator card is. Without this, the card nested inside a
  // .child-group would still be independently draggable, but sitting one DOM level
  // too deep: the placeholder would land inside the wrapper instead of .task-body,
  // and the wrapper itself (having no data-sid) would silently drop out of the
  // reordered array the drop handler below reconstructs — the parent then ranks
  // Infinity (orderSessions) and keeps sinking to the bottom on every unrelated
  // drag in that task. A snoozed row carries the same data-sid + draggable
  // contract, so it gets identical wiring — its drop reassigns via task-assign and
  // the card stays snoozed (snooze lives on the mapping entry, untouched by assign).
  // A nested child (a spine's .worker-row or .spine-full-row, data-child-sid) is
  // its own drag unit too: stopPropagation keeps the enclosing group from
  // starting a drag of the parent. It reorders within its spine, moves to
  // another parent (its spine or its Nest zone), or, dropped among the
  // top-level cards, is promoted.
  el.querySelectorAll('.session-card[draggable="true"], .workflow-box[draggable="true"], .child-group[draggable="true"], .snoozed-row[draggable="true"], [data-child-sid][draggable="true"]').forEach((card) => {
    card.addEventListener('dragstart', (e) => {
      if (e.target.closest('.link-chip')) { e.preventDefault(); return; }
      e.stopPropagation();
      e.dataTransfer.effectAllowed = 'move';
      const cardKeyOf = card.dataset.card || card.querySelector('[data-card]')?.dataset.card || null;
      e.dataTransfer.setData('text/plain', JSON.stringify({ kind: 'session', sessionId: dragUnitSid(card), card: cardKeyOf }));
      draggedCard = card;
      dragActive = true;
      beginDragCaches(dragUnitSid(card), cardKeyOf);
      armNewTask(true); // reveal the "drop to create" landing area immediately
      // Defer one tick: the native drag image (the floating card) is
      // snapshotted synchronously now, so the card must still look intact. Then
      // hide the source and drop a single placeholder into its slot.
      setTimeout(() => {
        if (draggedCard !== card || !card.parentNode) return;
        const ph = ensurePlaceholder();
        const body = card.closest('.task-body');
        dragUnitHeight = card.offsetHeight;
        childRowHeight = card.dataset.childSid ? card.offsetHeight : 0;
        topLevelCardHeight = body ? topLevelHeightIn(body, card.offsetHeight) : card.offsetHeight;
        // The session's own card (a group's lead card), and the rows that move
        // with it: a row's descendants follow it in its spine, deeper than it; a
        // group's are its whole spine.
        dragCardHeight = card.matches('.session-card') ? card.offsetHeight
          : card.querySelector(':scope > .session-card, :scope > .workflow-box > .session-card, .session-card')?.offsetHeight || card.offsetHeight;
        draggedSubtree = [];
        if (card.dataset.childSid) {
          const depth = Number(card.dataset.depth) || 0;
          for (let r = card.nextElementSibling; r && r.dataset.childSid && (Number(r.dataset.depth) || 0) > depth; r = r.nextElementSibling) draggedSubtree.push(r);
        }
        const subtreeRows = card.dataset.childSid ? draggedSubtree : [...card.querySelectorAll('[data-child-sid]')];
        subtreeHeight = subtreeRows.reduce((sum, r) => sum + r.offsetHeight + 6, 0);
        // A top-level card in a multi-column body stays in place, dimmed: hiding
        // it would reflow every later card into the next column.
        const dim = !card.dataset.childSid && body && isMultiColumn(body);
        card.parentNode.insertBefore(ph, card);
        if (card.dataset.childSid) {
          ph.dataset.parentSid = card.dataset.parentSid;
          ph.dataset.indent = String(Math.min(Number(card.dataset.depth) || 0, MAX_SPINE_INDENT));
        }
        card.classList.add(dim ? 'drag-source' : 'dragging-hidden');
        for (const r of draggedSubtree) r.classList.add('dragging-hidden');
        shapePlaceholder();
        // The placeholder and Nest zones only exist from here on, so a dragover
        // handled before this tick must not let the same position be skipped.
        lastDragPoint = null;
        addNestZones(el);
      }, 0);
    });
    card.addEventListener('dragend', () => {
      card.classList.remove('dragging-hidden', 'drag-source');
      for (const r of draggedSubtree) r.classList.remove('dragging-hidden');
      draggedSubtree = [];
      subtreeHeight = 0;
      exitNestPreview();
      removePlaceholder();
      updateInsertLine(null);
      endDragCaches();
      setNestTarget(null);
      nestLane = false;
      draggedCard = null;
      dragActive = false;
      armNewTask(false);
      // The hidden source + placeholder only ever touched this client's DOM;
      // rebuild from canonical order (a committed drop updated it optimistically).
      if (currentView === 'grid') renderGrid();
    });
    // Placeholder positioning lives entirely in the cell dragover handler below,
    // which computes the slot from the cursor Y against the card midpoints.
  });
  el.querySelectorAll('.task-head[draggable="true"]').forEach((head) => {
    const cell = head.closest('.task-cell');
    const id = cell.dataset.entity === 'no-task' ? ADHOC_ID : cell.dataset.taskid;
    head.addEventListener('dragstart', (e) => {
      if (e.target.closest('.link-chip')) { e.preventDefault(); return; }
      e.stopPropagation();
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', JSON.stringify({ kind: 'task', taskId: id }));
      draggedTaskId = id;
      taskDragActive = true;
      taskDropTargetId = null;
      taskDropAfter = false;
      taskCellRects = snapshotTaskCellRects(); // see taskTargetAt
    });
    head.addEventListener('dragend', () => {
      taskDragActive = false;
      draggedTaskId = null;
      taskDropTargetId = null;
      taskCellRects = null;
      // Rebuild from canonical order (a committed drop updated it optimistically).
      if (currentView === 'grid') renderGrid();
    });
  });

  el.querySelectorAll('.new-task-drop').forEach((g) => {
    g.addEventListener('dragover', (e) => { e.preventDefault(); g.classList.add('drop'); });
    g.addEventListener('dragleave', () => g.classList.remove('drop'));
    g.addEventListener('drop', (e) => {
      e.preventDefault();
      g.classList.remove('drop');
      let p;
      try { p = JSON.parse(e.dataTransfer.getData('text/plain')); } catch { return; }
      if (p.kind === 'session') createTask(p.sessionId, p.card);
    });
  });

  el.querySelectorAll('.task-cell').forEach((cell) => {
    cell.addEventListener('dragover', (e) => {
      // An extension-owned drag (api.claimDrag): leave dragover to the extension —
      // no preventDefault, no drop-target highlight.
      if (extDragActive()) return;
      e.preventDefault();
      // A task reorder is driven by the #grid handler above; the cell just stays
      // out of the way (no drop-target highlight) and lets the event bubble.
      if (taskDragActive) return;
      // Held still: nothing to recompute (preventDefault above still accepts the
      // drop). See lastDragPoint.
      if (dragActive) {
        if (lastDragPoint && lastDragPoint.x === e.clientX && lastDragPoint.y === e.clientY && lastDragPoint.cell === cell) return;
        lastDragPoint = { x: e.clientX, y: e.clientY, cell };
      }
      // Still inside the Nest zone's rect from when its preview began: hold the
      // preview, whatever the shifted cards now put under the cursor.
      if (nestZoneRect && inRect(nestZoneRect, e.clientX, e.clientY)) { cell.classList.remove('drop-target'); return; }
      // Over a card's Nest zone: that card is the only affordance, and the
      // placeholder previews the nest in its spine. Checked before the
      // activity-sort bail below, since nesting needs no manual order.
      const zone = e.target.closest?.('.nest-zone');
      const nest = zone && cell.contains(zone) ? zone.closest('.worker-row, .session-card') : null;
      // In a gap straight after a Nest zone (e.g. between two stacked zones):
      // hold the preview and its target, until the cursor is over a card.
      const overCard = e.target.closest?.('.session-card, .worker-row, .spine-full-row, .snoozed-row, .session-placeholder');
      if (!nest && nestLane && !overCard) return;
      nestLane = !!nest;
      setNestTarget(nest);
      if (nest) {
        cell.classList.remove('drop-target');
        if (placeholderEl?.parentNode && cell.contains(draggedCard)) enterNestPreview(nest, zone);
        return;
      }
      exitNestPreview();
      // Same-task reorder in progress (the hidden source lives in this cell):
      // the placeholder is the only affordance, so skip the cell highlight and
      // slide it to the slot the cursor points at. An activity-sorted bucket owns
      // its own order, so the placeholder stays put — no reorder preview.
      if (placeholderEl && cell.contains(draggedCard)) {
        const bucket = cell.dataset.entity === 'no-task' ? ADHOC_ID : cell.dataset.taskid;
        if (activitySortedTasks.has(bucket)) return;
        // Over a child spine that takes the dragged session: its own (reorder
        // among siblings) or another parent's (move to that parent, at this
        // slot). Anywhere else among the cards is a top-level slot.
        const spine = spineDropTarget(e, cell);
        if (spine) {
          if (placeChildInSpine(spine, e.clientY)) shapePlaceholder();
          return;
        }
        const body = cell.querySelector('.task-body');
        if (body && isMultiColumn(body)) {
          // Pick the slot by where the cursor is across the row as well as down
          // it (gridSlotAt); the placeholder hides behind the insert line, so
          // nothing reflows mid-drag.
          const units = topUnits(body);
          const slot = gridSlotAt(units.map((u) => u.getBoundingClientRect()), e.clientX, e.clientY);
          const unit = slot && units[slot.index];
          if (unit && placePlaceholder(body, slot.after ? unit.nextSibling : unit)) shapePlaceholder();
        } else if (body && placePlaceholder(body, dragAfterElement(body, e.clientY))) shapePlaceholder();
        return;
      }
      cell.classList.add('drop-target');
    });
    cell.addEventListener('dragleave', (e) => {
      // Some browsers give no relatedTarget for a move between elements inside
      // the tile, so the cursor still being over the tile also counts as not
      // leaving it.
      if (cell.contains(e.relatedTarget) || inRect(cell.getBoundingClientRect(), e.clientX, e.clientY)) return;
      cell.classList.remove('drop-target');
      if (nestTargetEl && cell.contains(nestTargetEl)) setNestTarget(null);
      // Left the tile: a nest preview (and the gap-holding nest lane) ends here,
      // and so does the insert line (a drop elsewhere reassigns, not reorders).
      nestLane = false;
      exitNestPreview();
      if (placeholderEl?.classList.contains('as-line')) updateInsertLine(null);
    });
    cell.addEventListener('drop', (e) => {
      if (extDragActive()) return;
      e.preventDefault();
      cell.classList.remove('drop-target');
      let p;
      try { p = JSON.parse(e.dataTransfer.getData('text/plain')); } catch { return; }
      const isNoTask = cell.dataset.entity === 'no-task';
      const taskId = cell.dataset.taskid;
      // Dropped on a card's Nest zone: nest under it (the same attach the
      // "Attach to…" menu sends; the server re-checks every rule). The nest
      // preview put the placeholder in its spine, so the reorder path below
      // stores the new child last among its siblings, where the preview drew
      // it. An activity-sorted bucket has no manual order, so it only attaches.
      const nestSid = (nestTargetEl || e.target.closest?.('.nest-zone')?.closest('.worker-row, .session-card'))?.dataset.sid;
      setNestTarget(null);
      const nestBucket = isNoTask ? ADHOC_ID : taskId;
      if (p.kind === 'session' && nestSid && (activitySortedTasks.has(nestBucket) || !previewReturn)) {
        attachSession(p.sessionId, nestSid);
        return;
      }
      if (p.kind === 'session') {
        // Same bucket (a task, or Ad-hoc for unassigned sessions) → reorder: build
        // the new order by walking the DOM, dropping the dragged session in at the
        // placeholder's slot and skipping its hidden source. Otherwise (re)assign
        // to this cell's task, or to Ad hoc when dropped on the unassigned tile.
        const bucket = isNoTask ? ADHOC_ID : taskId;
        const dragged = sessionByCard(p.card) || p;
        const remote = Boolean(dragged.deckId && dragged.deckId !== boardDeckId);
        const sameBucket = isNoTask ? !assignedTaskId(dragged) : assignedTaskId(dragged) === taskId;
        // Unassigned's order is the own deck's: another deck's card keeps its place there.
        if (remote && sameBucket && isNoTask) return;
        // An activity-sorted bucket has no manual order to write — a same-bucket drop
        // is a no-op (dragend rebuilds from canonical order). Cross-bucket still reassigns.
        if (bucket && sameBucket && activitySortedTasks.has(bucket)) return;
        if (bucket && sameBucket && placeholderEl) {
          const body = cell.querySelector('.task-body');
          // A workflow box, or a .child-group wrapping a parent-with-children, is
          // a direct child standing in for its top-level session. Without the
          // .child-group match, a parent-with-children has no data-sid at this
          // level and silently drops out of `order` on every drag in its task — it
          // then ranks Infinity (orderSessions) and sinks to the bottom regardless
          // of where it's actually dropped.
          const order = bucketOrderFromDom(body, p.sessionId, latestTasks.sessionOrder?.[bucket]);
          // Landed in another parent's spine → nest there; a child landed among
          // the top-level cards → promote it. Either goes before the order lands.
          const inSpine = placeholderEl.parentNode?.closest?.('.child-spine, .workflow-spine');
          const newParent = inSpine ? placeholderEl.dataset.parentSid || spineParentSid(inSpine) : null;
          const action = childDropAction({
            spineParent: newParent,
            currentParent: latestSessions.find((x) => x.sessionId === p.sessionId)?.parentSession || null,
            drawnAsChild: draggedCard?.dataset.childSid === p.sessionId,
          });
          if (action === 'attach') attachSession(p.sessionId, newParent);
          else if (action === 'promote' && !promoteDraggedChild(p.sessionId)) return;
          // Optimistic, like the order below: dragend re-renders before the
          // server's graph lands, and would briefly draw the old parent link.
          const live = action && latestSessions.find((x) => x.sessionId === p.sessionId);
          if (live) live.parentSession = action === 'attach' ? newParent : undefined;
          latestTasks.sessionOrder = latestTasks.sessionOrder || {};
          latestTasks.sessionOrder[bucket] = order; // optimistic; server confirms on next graph
          send({ type: 'task-reorder-sessions', taskId: bucket, order });
        } else if (remote || releaseChildForMove(p.sessionId)) send({ type: 'task-assign', sessionId: p.sessionId, card: p.card || null, taskId: isNoTask ? null : taskId });
      }
      // Task drops are handled by the #grid drop handler (commits at the current
      // slot wherever the cursor lands).
    });
  });
}

// Snapshot of every task-cell's id + rect, taken once at drag-start (before any
// swap preview has ever applied) — the canonical, un-swapped geometry.
function snapshotTaskCellRects() {
  return snapshotTaskRects(document.getElementById('grid'), ADHOC_ID);
}

// The tile id under the cursor at (x, y), or null over a gap/ghost/placeholder.
// Hit-tests the geometry CACHED at drag-start (taskCellRects), never the live
// DOM. The live DOM reflects whatever swap the cursor last previewed, and that's
// self-referential: swapping tile A out from under the cursor can put tile B
// there; B's own hit-test then flips the preview back to A, which puts A back
// under the cursor — an infinite flicker between the two states every dragover,
// even with the cursor perfectly still. Confirmed with both the old and new
// packing algorithm, so it's the live-DOM hit-test that's at fault, not either
// packer. A fixed pre-drag snapshot breaks the loop: the target only changes
// when the cursor actually moves to a different cell in the ORIGINAL layout.
function taskTargetAt(x, y) {
  const rects = taskCellRects || snapshotTaskCellRects();
  return taskAtPoint(rects, x, y, document.getElementById('grid'));
}

function commitTaskReorder() {
  if (!draggedTaskId || !taskDropTargetId || taskDropTargetId === draggedTaskId) return;
  // Each deck orders its own tasks; Unassigned sits among the own deck's.
  const deckOfTile = (id) => findTask(id)?.deckId || null;
  if (deckOfTile(draggedTaskId) !== deckOfTile(taskDropTargetId)) {
    toast("Tasks stay with their own deck's tasks", true, { snooze: false });
    return;
  }
  const order = currentOrder();
  const i = order.indexOf(draggedTaskId);
  const j = order.indexOf(taskDropTargetId);
  if (i < 0 || j < 0) return;
  const move = document.getElementById('grid').classList.contains('single-column');
  if (move) {
    order.splice(i, 1);
    const target = order.indexOf(taskDropTargetId);
    order.splice(target + (taskDropAfter ? 1 : 0), 0, draggedTaskId);
  } else [order[i], order[j]] = [order[j], order[i]];
  latestTasks.order = order;
  send({ type: 'task-reorder', taskId: draggedTaskId, targetId: taskDropTargetId,
    ...(move ? { mode: 'move', after: taskDropAfter } : {}) });
}

// Swap a task's name span for an inline input. Enter/blur commits, Escape cancels.
function beginTaskRename(cell, isNew = false) {
  const taskId = cell.dataset.taskid;
  if (!taskId) return;
  const nameEl = cell.querySelector('.task-name');
  if (!nameEl || nameEl.querySelector('input')) return;
  const current = nameEl.textContent;
  nameEl.innerHTML = `<input class="task-name-input" value="${esc(current)}">`;
  const input = nameEl.querySelector('input');
  input.focus();
  input.select();
  let settled = false;
  const finish = (save) => {
    if (settled) return;
    settled = true;
    if (!save && isNew) {
      send({ type: 'task-delete', taskId, undoCreate: true });
      input.blur();
      renderGrid();
      return;
    }
    const name = input.value.trim();
    if (save && (isNew || (name && name !== current))) {
      send({ type: 'task-rename', taskId, name: name || current });
      const t = findTask(taskId);
      if (t) t.name = name || current; // optimistic; server confirms on next graph
    }
    renderGrid();
  };
  input.addEventListener('keydown', (e) => {
    // stopPropagation: finish() synchronously re-renders this input away, so a
    // bubbling Enter would reach the window handler with the input already gone —
    // the isTypingTarget guard would miss it and a selected "new session" slot
    // would wrongly open the dispatch modal.
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
}

function fitTaskLinkLists(el) {
  el.querySelectorAll('.task-link-list').forEach((list) => {
    const chips = [...list.querySelectorAll('.link-chip')];
    const overflow = list.querySelector('.link-overflow');
    if (!overflow) return;
    chips.forEach((chip) => { chip.hidden = false; });
    overflow.hidden = true;
    const availableWidth = list.clientWidth;
    const widths = chips.map((chip) => chip.getBoundingClientRect().width);
    const gap = Number.parseFloat(getComputedStyle(list).columnGap) || 0;
    let visible = chips.length;
    if (widths.reduce((sum, width) => sum + width, 0) + gap * (chips.length - 1) > availableWidth) {
      overflow.hidden = false;
      overflow.textContent = `+${chips.length}`;
      visible = visibleTaskLinkCount(widths, availableWidth, overflow.getBoundingClientRect().width, gap);
      while (visible < chips.length) {
        overflow.textContent = `+${chips.length - visible}`;
        const next = visibleTaskLinkCount(widths, availableWidth, overflow.getBoundingClientRect().width, gap);
        if (next <= visible) break;
        visible = next;
      }
      chips.slice(visible).forEach((chip) => { chip.hidden = true; });
      overflow.textContent = `+${chips.length - visible}`;
    }
    const links = JSON.parse(list.dataset.taskLinks || '[]');
    overflow.dataset.overflowLinks = JSON.stringify(links.slice(visible));
  });
}

function wireTaskControls(el) {
  taskLinkResizeObserver?.disconnect();
  fitTaskLinkLists(el);
  if (typeof ResizeObserver !== 'undefined') {
    taskLinkResizeObserver = new ResizeObserver(() => fitTaskLinkLists(el));
    el.querySelectorAll('.task-head').forEach((head) => taskLinkResizeObserver.observe(head));
  }
  el.querySelectorAll('.link-overflow').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      closeOverflowMenu();
      let links;
      try { links = JSON.parse(btn.dataset.overflowLinks || '[]'); } catch { return; }
      const r = btn.getBoundingClientRect();
      const menu = document.createElement('div');
      menu.className = 'link-overflow-menu';
      menu.innerHTML = linkChipsHtml(links, cardCtx());
      menu.style.visibility = 'hidden';
      document.body.appendChild(menu);
      const mw = menu.offsetWidth, mh = menu.offsetHeight;
      const left = Math.max(4, Math.min(r.right - mw, window.innerWidth - mw - 4));
      const top = r.bottom + 5 + mh > window.innerHeight ? r.top - mh - 5 : r.bottom + 5;
      menu.style.top = `${top}px`;
      menu.style.left = `${left}px`;
      menu.style.visibility = '';
      overflowMenuEl = menu;
      document.addEventListener('mousedown', onOverflowMenuDismiss, true);
    });
  });

  el.querySelectorAll('.task-new-sess, .empty-new-sess, .new-sess-row').forEach((b) =>
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const cell = b.closest('.task-cell');
      openDispatch(cell.dataset.entity === 'no-task' ? null : cell.dataset.taskid);
    })
  );
  el.querySelectorAll('.task-ext-btn').forEach((b) =>
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const cell = b.closest('.task-cell');
      const tileKey = cell.dataset.entity === 'no-task' ? ADHOC_ID : cell.dataset.taskid;
      slots.runTaskButton(b.dataset.taskButton, taskSubject(tileKey), latestGraph, extApi, e);
    })
  );
  el.querySelectorAll('.task-actions-btn').forEach((b) =>
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      const cell = b.closest('.task-cell');
      const id = cell.dataset.entity === 'no-task' ? ADHOC_ID : cell.dataset.taskid;
      const r = b.getBoundingClientRect();
      openTaskActionsMenu(id, r.left, r.bottom + 4);
    })
  );
  el.querySelectorAll('.task-cell:not(.no-task) .task-name').forEach((n) =>
    n.addEventListener('dblclick', (e) => { e.stopPropagation(); beginTaskRename(n.closest('.task-cell')); })
  );
}


// Ask the server to create a task. Optionally seed it with a session.
function createTask(sessionId, card = null) {
  send({ type: 'task-create', sessionId, draft: true, card });
}
// With more than one deck, a new task asks which deck it goes on; one that is
// not connected is listed but cannot be picked.
function newTaskDeckItems() {
  return deckPickerOptions(boardDecks()).map((o) => ({
    label: o.label, disabled: o.disabled,
    run: () => (o.value ? send({ type: 'task-create', draft: true, deck: o.value }) : createTask()),
  }));
}

function onTaskCreated(msg) {
  autoEditTaskId = msg.taskId;
  renderGridIfVisible();
}

// Turn the "＋ New task" button into (armed) / out of a drop landing area.
// Armed the moment a session drag begins; hover adds the stronger "drop" state.
function armNewTask(on) {
  const btn = document.getElementById('new-task');
  if (btn) {
    btn.classList.toggle('armed', on);
    if (!on) btn.classList.remove('drop');
  }
  // Reveal the in-grid ghost drop targets too.
  const grid = document.getElementById('grid');
  if (grid) grid.classList.toggle('arming', on);
}

// Rail "＋ New task" button: click to create, or drop a session on it to
// create a task seeded with that session.
(function initNewTask() {
  const btn = document.getElementById('new-task');
  if (!btn) return;
  // The new task opens straight into renaming its cell, which only the board
  // shows — so pressed from Search or an extension view, go back to it first.
  btn.addEventListener('click', () => {
    if (currentView !== 'grid') setView('grid');
    if (deckEntries.length < 2) { createTask(); return; }
    const r = btn.getBoundingClientRect();
    mountMenu([{ header: 'New task on' }, ...newTaskDeckItems()], r.left, r.bottom + 4);
  });
  const grid = document.getElementById('grid');
  if (grid) {
    grid.addEventListener('contextmenu', (e) => {
      if (e.target.closest('.task-cell')) return;
      e.preventDefault();
      openTaskViewMenu(e.clientX, e.clientY);
    });
  }
  btn.addEventListener('dragover', (e) => { e.preventDefault(); btn.classList.add('drop'); });
  btn.addEventListener('dragleave', () => btn.classList.remove('drop'));
  btn.addEventListener('drop', (e) => {
    e.preventDefault();
    let p;
    try { p = JSON.parse(e.dataTransfer.getData('text/plain')); } catch { armNewTask(false); return; }
    armNewTask(false);
    if (p.kind === 'session') createTask(p.sessionId, p.card);
  });
})();
// Track working→idle transitions: a finished session enters the persisted
// just-finished set and alarms (cyan flash) until you click it. No timer — the
// set is the source of truth, so the alarm survives refresh/restart and clears
// only on a click (acknowledge) or the session leaving idle. Going back through
// `working` is what re-arms a later finish, so no per-episode key is needed.
//
// The set is driven by a session's *settled* status, not its raw per-poll one:
// a scrape-classified session (no hook file, so rawStatus is null) flips
// idle↔working on whether "esc to interrupt" is in the pane, so a single noisy
// poll would flash the cyan alarm then yank it a tick later — exactly the
// flash-then-vanish you'd see on a session you never touched. Such a status only
// settles once observed on two consecutive polls. Hook-driven sessions (rawStatus
// set) are authoritative and don't flap, so they settle instantly — no latency
// hit on the common case; only the flappy scrape/resume-fork sessions pay the
// extra poll (settled-status.js).
//
// A turn that ends with background work still running is held as 'job' and
// finishes only when that work is gone (finish-tracking.js).
let prevStatusById = new Map(); // last *settled* record — drives the transition
let lastRawById = new Map();    // last raw observation — confirms a status settling

function trackJustFinished(sessions) {
  const nextRaw = new Map();
  const nextSettled = new Map();
  let jfChanged = false;
  // At most ONE finish cue per poll tick, however many sessions land in the same
  // one — five simultaneous finishes should not stack five overlapping chimes.
  // A first load can't ring: prevStatusById starts empty, so nothing reads as a
  // transition until the second poll.
  let playFinishCue = false;
  for (const s of sessions) {
    const step = finishStep(s, prevStatusById.get(s.sessionId), lastRawById.get(s.sessionId));
    const settled = step.settled.status;
    if (step.finished) {
      justFinished.add(s.sessionId); jfChanged = true;
      if (!playFinishCue && !focusSuppresses('session', s.sessionId) && !notifSnooze.allActive()) playFinishCue = true;
    }
    if (settled !== 'idle' && justFinished.delete(s.sessionId)) jfChanged = true;
    // The needs-you ack re-arm stays on the raw status: needs-you is hook-driven
    // (never scraped), so it doesn't flap, and clearing an ack only ever re-arms
    // the alarm — the safe direction for an attention signal.
    if (s.status !== 'needs-you') acknowledgedAt.delete(s.sessionId);
    nextRaw.set(s.sessionId, step.raw);
    nextSettled.set(s.sessionId, step.settled);
  }
  for (const sid of [...justFinished]) if (!nextSettled.has(sid) && justFinished.delete(sid)) jfChanged = true;
  // Drop unread bookmarks for sessions that have left the board (archived/gone) —
  // they'd never match a rendered card again. setUnread persists; mirror that here.
  let unreadChanged = false;
  for (const sid of [...unread]) if (!nextSettled.has(sid) && unread.delete(sid)) unreadChanged = true;
  if (unreadChanged) persistUnread();
  for (const sid of [...acknowledgedAt.keys()]) if (!nextSettled.has(sid)) acknowledgedAt.delete(sid);
  persistAcknowledged();
  if (jfChanged) persistJustFinished();
  prevStatusById = nextSettled;
  lastRawById = nextRaw;
  if (playFinishCue) slots.notificationCue('finished', extApi);
}

// Post-archive toast with an immediate Resume action; drops the selection if the
// archived session was open. Shared by the manual archive button and the
// server-driven auto-archive on exit. `archivedIds` (default: just this session)
// is threaded to worktreeCleanupAction for a cascade, where every archived
// descendant must be excluded from the "still in use" check too.
function archivedToast(sessionId, text, worktree, archivedIds = [sessionId]) {
  const card = cardOf(sessionId);
  if (selectedCard === card) selectAfterArchive(card);
  const actions = canResume(sessionByCard(card)) ? [{ label: 'Resume', onClick: () => { setPendingSelect(card); send({ type: 'resume', sessionId }); } }] : [];
  const cleanup = worktreeCleanupAction(sessionId, worktree, archivedIds);
  if (cleanup) actions.push(cleanup);
  const stopContainer = containerStopAction(sessionId, archivedIds);
  if (stopContainer) actions.push(stopContainer);
  // A worktree cleanup or a container-stop offer is worth acting on deliberately,
  // so give it the longer 15s window (and the bar lets the user see it); plain
  // archives keep 10s.
  toast(text, false, { actions, duration: (cleanup || stopContainer) ? 15000 : 10000, id: `archived:${sessionId}` });
}

// The "Stop container" button for an archived devcontainer session: `devcontainer
// up` leaves its container running indefinitely, so offer to stop it and reclaim
// the RAM. Mirrors worktreeCleanupAction (offered on the toast, never automatic —
// leaving it up keeps resume fast, so stopping is the user's explicit choice), and
// like it is WITHHELD while another tracked devcontainer session still shares the
// same cwd/container (a dispatch/resume/fork against the same repo reuse one) — see
// containerStillInUse. Reads runtime/cwd off the still-present board node (archive
// is deferred server-side, so `latestSessions` still holds the target at toast
// time). `archivedIds` excludes the session(s) archived in this same operation.
function containerStopAction(sessionId, archivedIds = [sessionId]) {
  const s = latestSessions.find((x) => x.sessionId === sessionId);
  if (!s || s.runtime !== 'devcontainer' || !s.cwd) return null;
  if (containerStillInUse(s.cwd, latestSessions, archivedIds)) return null;
  return { label: 'Stop container', onClick: () => send({ type: 'stop-container', sessionId }) };
}

// Archiving the open session shouldn't fling the selection to some OTHER task:
// land on a same-task session card (the one above it, or else the next one down)
// if the tile still has one. If not — the archived session was the tile's last —
// don't light up its "new session" slot either; that reads as the board inviting
// you to start something, when really nothing is left to point at. Just deselect.
// A no-longer-present session (or an empty board) also just deselects.
function selectAfterArchive(card) {
  const group = navTileGroups().find((g) => g.targets.some((t) => t.card === card));
  const i = group ? group.targets.findIndex((t) => t.card === card) : -1;
  const candidate = i < 0 ? null : (group.targets[i - 1] || group.targets[i + 1]);
  const neighbour = candidate?.card != null ? candidate : null;
  // selectSession() re-renders the sidebar for a *live* session, which closes the
  // old terminal itself. deselectSession() closes it too, so either branch leaves
  // no stranded terminal behind (e.g. tmux's dead-pane "[exited]").
  if (neighbour) applyNavTarget(neighbour);
  else deselectSession();
}

// The cleanup button for an archived worktree session: delete the worktree dir
// while it exists, else offer its lingering branch, else nothing. The server is
// authoritative — these only pick which message to send. `worktree` is the
// node's `{ path, branch, dirExists, branchExists }` (or null). Refuses to offer
// deletion while some OTHER tracked session (any relationship) still points at
// that exact directory — e.g. a review sharing its reviewed session's cwd with
// no worktree of its own — since deleting it would pull the rug out from under
// it. `archivedIds` (default: just this session) excludes sessions already known
// to be archived in the SAME operation (a cascade's target + descendants),
// computed off the same descendant list the dialog used rather than a
// network round-trip — see worktreeStillInUse.
function runtimeIdHasLocation(runtimeId) {
  return Boolean(runtimeId) && latestExtensions.some((e) => e.runtimes?.some((r) => r?.id === runtimeId && r.location));
}

// The commits archiving would lose, as the confirm dialog's body.
function unpushedBody(unpushed) {
  const blocks = unpushed.map((f) => [
    unpushed.length > 1 ? `${f.label}:` : null,
    ...f.repos.map((r) => r.error
      ? `${r.repo || r.dir || 'Session'}: ${r.error}`
      : [`${r.repo || r.dir} (${r.commits.length}${r.commits.length >= 20 ? '+' : ''} commit${r.commits.length === 1 ? '' : 's'})`,
        ...r.commits.slice(0, 5).map((c) => `  ${c.sha}  ${c.subject}`),
        ...(r.commits.length > 5 ? ['  …'] : [])].join('\n')),
  ].filter(Boolean).join('\n'));
  return `These commits are on no remote branch, so archiving would lose them:\n\n${blocks.join('\n\n')}\n\nPush them first, or archive anyway?`;
}

function worktreeCleanupAction(sessionId, worktree, archivedIds = [sessionId]) {
  if (!worktree) return null;
  if (worktreeStillInUse(worktree.path, latestSessions, archivedIds)) return null;
  if (worktree.dirExists) return { label: 'Delete worktree', onClick: () => send({ type: 'worktree-remove', sessionId }) };
  if (worktree.branchExists) return { label: 'Delete branch', onClick: () => send({ type: 'branch-delete', sessionId }) };
  return null;
}

// Archive a session: stop its process and set it aside. No confirm prompt — the
// toast offers an immediate Resume, and it's recoverable from Search's Archived
// filter anyway.
// A worktree-backed session also gets a cleanup action on the toast.
// EXCEPT when it has a live background job: killing the pane kills that job
// outright, with no chance for the agent to wrap it up or report back — so this
// one case gets an upfront 3-way choice instead. (On Claude this is also what
// produces the "No completion record was found" noise on the next resume; Codex
// degrades more gracefully there, but the interrupted-job risk is the same for
// both, so the wording below stays agent-neutral rather than naming that one
// Claude-specific symptom.)
//
// A session with any not-yet-archived descendant (a workflow worker, a review,
// any nested child) gets a DIFFERENT upfront choice instead — archiving it alone
// would strand live/dormant children as orphan cards with no warning. See the
// child-sessions design §5.
async function archiveSession(sessionId) {
  const s = latestSessions.find((x) => x.sessionId === sessionId);
  const { count, descendants } = s ? cascadeSummary(s, latestSessions) : { count: 0 };
  // A card at a remote location is checked for unpushed commits server-side
  // first, so its toast waits for the 'archived' (or 'archive-unpushed') reply.
  const showArchived = s && runtimeIdHasLocation(s.runtime)
    ? () => toast('Checking for unpushed commits…', false, { snooze: false })
    : archivedToast;

  if (count > 0) {
    const result = await confirmDialog({
      title: 'Archive connected sessions?',
      body: cascadeDialogBody(s, latestSessions),
      okLabel: 'Archive all',
      extraLabel: 'Archive only this one',
      danger: true,
    });
    if (result === 'cancel') return;
    if (result === 'ok') {
      const archivedIds = [sessionId, ...descendants.map((d) => d.sessionId)];
      send({ type: 'archive', sessionId, cascade: true, killJobsFirst: true });
      showArchived(sessionId, 'Archiving connected sessions…', s.worktree, archivedIds);
      return;
    }
    // "Archive only this one" (no further prompt — the user already confirmed
    // intent via this dialog): archive just the target, still nudging its OWN
    // background shell if it has one (the existing solo safety net), leaving
    // every descendant running unchanged.
    if (s.hasBackgroundShell) {
      send({ type: 'archive', sessionId, killJobsFirst: true });
      showArchived(sessionId, 'Stopping background jobs, then archiving…', s.worktree);
    } else {
      send({ type: 'archive', sessionId });
      showArchived(sessionId, 'Session archived', s.worktree);
    }
    return;
  }

  // No descendants: the existing solo-archive path, unchanged.
  if (s?.hasBackgroundShell) {
    const result = await confirmDialog({
      title: 'Background job still running',
      body: `${s.label || 'This session'} still has a background job running. Archiving kills its terminal immediately, interrupting that job with no chance for it to finish or report back.\n\nAsk it to stop the job first, or archive immediately anyway?`,
      okLabel: 'Kill jobs & archive',
      extraLabel: 'Archive anyway',
      extraDanger: true,
    });
    if (result === 'cancel') return;
    if (result === 'ok') {
      send({ type: 'archive', sessionId, killJobsFirst: true });
      showArchived(sessionId, 'Stopping background jobs, then archiving…', s.worktree);
      return;
    }
    // result === 'extra': archive immediately, same as the no-background-shell path.
  }
  send({ type: 'archive', sessionId });
  showArchived(sessionId, 'Session archived', s?.worktree);
}

// Restart a live session: kill its tmux and relaunch with --resume, so the fresh
// process re-reads current MCP/env config while the conversation continues. It's
// the same server-side operation as the dormant-session Resume, so it rides the
// same `resume` message. Modeled on archiveSession's solo path, minus the
// cascade/descendants branch — restart is scoped to exactly one session and never
// touches its children (see the restart-session design). No archivedToast (the
// session never leaves the board, so there's no restore/Resume action to offer);
// a live background job gets the same 3-way choice Archive uses, since killing the
// pane to relaunch interrupts that job just as archiving would.
async function restartSession(sessionId) {
  const s = latestSessions.find((x) => x.sessionId === sessionId);
  if (!s) return;
  if (s.hasBackgroundShell) {
    const result = await confirmDialog({
      title: 'Background job still running',
      body: `${s.label || 'This session'} still has a background job running. Restarting kills its terminal immediately, interrupting that job with no chance for it to finish or report back.\n\nAsk it to stop the job first, or restart immediately anyway?`,
      okLabel: 'Kill jobs & restart',
      extraLabel: 'Restart anyway',
      extraDanger: true,
    });
    if (result === 'cancel') return;
    if (result === 'ok') { beginRestart(sessionId, s, true); return; }
    // result === 'extra': restart immediately, same as the no-background-shell path.
  }
  beginRestart(sessionId, s, false);
}

// Cards with a restart in flight → { tmux: pre-restart name, timer }. While an
// entry is here, the open terminal shows a "Restarting…" spinner instead of the
// dying tmux pane ("[exited]"): resume() kills the old pane (kept by remain-on-exit)
// and relaunches under a NEW tmux name, and the /pty stays bound to the dead pane
// until we deliberately re-attach. We hold the spinner until the graph reports a
// DIFFERENT tmux name (the fresh pane) and only then attach to it — see holdForRestart.
const restartingTerms = new Map();
function beginRestart(sessionId, s, killJobsFirst) {
  const card = s.cardKey;
  const prev = restartingTerms.get(card);
  if (prev) clearTimeout(prev.timer);
  send(killJobsFirst ? { type: 'resume', sessionId, killJobsFirst: true } : { type: 'resume', sessionId });
  toast('Restarting…', false, { snooze: false });
  // Fallback keyed PER SESSION (not one shared timer): two concurrent restarts must
  // not cancel each other's timeout, or a failed relaunch could strand a stuck
  // spinner. If the fresh tmux never shows, stop holding so the panel reverts to
  // whatever the session actually is now.
  const timer = setTimeout(() => restartingTerms.delete(card), 20000);
  restartingTerms.set(card, { tmux: s.tmux || '', timer });
  // Swap the open terminal for the spinner immediately, so the [exited] pane never
  // flashes; the graph handler keeps it until the relaunched pane attaches.
  if (selectedCard === card) showRestartingPlaceholder();
}

// True while we're still waiting for a restart's relaunched pane — the caller must
// then NOT attach the old (dead) terminal. Clears the entry once the new tmux name
// appears (or the session is gone), so the next attach is the fresh pane.
function holdForRestart(s) {
  const entry = restartingTerms.get(s.cardKey);
  if (!entry) return false;
  if (s.managed && s.tmux && s.tmux !== entry.tmux) {
    clearTimeout(entry.timer);
    restartingTerms.delete(s.cardKey);
    return false;
  }
  showRestartingPlaceholder();
  return true;
}

function showRestartingPlaceholder() {
  if (current) closeTerminal();
  const term = document.getElementById('term');
  if (!term || term.dataset.restarting === '1') return; // idempotent across graph pushes
  term.dataset.restarting = '1';
  term.innerHTML = '<div class="term-note term-restarting"><span class="spinner"></span><p>Restarting…</p></div>';
}

// --- selection / panel ---

export let selectedCard = null;
let selectionBeforeView = null;
// Keyboard nav can also land on a tile's "new session" slot rather than a session
// card: this holds that tile's id (a task id, or ADHOC_ID for Unassigned), and is
// mutually exclusive with selectedCard. Enter on it opens the dispatch dialog.
// Board-only — no panel/terminal/hash, just a highlight (re-derived each render).
let selectedNewSlot = null;
// A card we want to select as soon as the board contains it: set by a Resume
// click (jump to the restored session once it's back) and by the URL hash on
// load / back-forward. Fulfilled in applyGraph; survives until the session shows.
let pendingSelect = null;
// A #session= link read before GET /deck has named the board's deck, so it
// cannot be a card key yet; tryFulfillPending turns it into pendingSelect.
let pendingLink = null;
let pendingScheduledFocus = null;
let scheduleNotificationId = 0;
// Setter so split-out views (search.js) can arm a post-resume jump without
// owning the binding (ES live bindings are read-only to importers).
export function setPendingSelect(card) { selectionBeforeView = null; pendingLink = null; pendingSelect = card; }
function setPendingLink(sessionId) {
  if (boardDeckId) setPendingSelect(cardOf(sessionId));
  else { selectionBeforeView = null; pendingSelect = null; pendingLink = sessionId; }
}

// In-app "maximize the agent window" view state: a transient toggle (no
// persistence) that expands #sidebar to fill the content area, hiding the task
// board. The class lives on <main> so it survives panel re-renders; the #term
// ResizeObserver reflows the xterm + pty for free when the width changes.
let maximized = false;
export function setMaximized(on) {
  maximized = on;
  document.querySelector('main').classList.toggle('maximized', on);
  // The diff view's own fullscreen also hides #sidebar (mirroring this feature in
  // the other direction) — the two are mutually exclusive so neither state can
  // leave both #diff-panel and #sidebar hidden at once (a blank content area).
  if (on) setDiffFullscreen(false);
  // Restoring un-hides #grid: re-render now that it has real dimensions again so
  // the board reflects current data at the correct size immediately, rather than
  // showing a stale/collapsed layout until the next ~4s poll. Guarded, because
  // setDiffFullscreen(true) calls this with `false` while main.diffing is set — #grid
  // is hidden then, so measuring it would collapse the board to one column. This also
  // inherits renderGridIfVisible's !cardMenuEl check, which this path did not have
  // before; a menu can't survive into a restore anyway (closeCardMenu is bound to
  // `resize`, and entering maximize hides #grid), so the two agree in practice.
  if (!on) renderGridIfVisible();
}

// Every background re-render goes through here: the board's column count is now
// width-derived, so rendering while #grid is hidden collapses it to one column.
export function renderGridIfVisible() {
  if (currentView === 'grid' && !gridEditing() && !maximized && !gridHidden() && !cardMenuEl) renderGrid();
}

// Shared by the panel's Fullscreen/Restore button and the Ctrl+Cmd+M shortcut.
// Syncs the button's own glyph/title immediately — the render-time version only
// recomputes on the next ~4s poll, so without this the toggle looks stale for up
// to a poll interval.
function toggleMaximize() {
  setMaximized(!maximized);
  const maxBtn = document.getElementById('panel-maximize');
  if (maxBtn) {
    maxBtn.title = maximized ? `Restore (${KBD_MAXIMIZE})` : `Fullscreen (${KBD_MAXIMIZE})`;
    maxBtn.innerHTML = maximized ? MINIMIZE_ICON : MAXIMIZE_ICON;
    maxBtn.classList.toggle('active', maximized);
  }
}

// User picked a session: show details + open terminal. Clicking a card is an
// acknowledgement — persist it so the needs-you alarm stays quiet across a
// refresh, not just while this card happens to be the selected one.
function selectSession(card) {
  if (cardUnreachable(card)) {
    toast(`${deckNameOf(deckIdOf(card))} is unreachable — its cards come back when it does`, true);
    return;
  }
  actingCard = null;
  selectionBeforeView = null;
  // Moving the selection to a DIFFERENT session dismisses a diff panel still
  // showing the previous one — the diff is coupled to a single session's terminal,
  // so it shouldn't linger over another. Re-selecting the same session keeps it.
  if (isDiffPanelOpen() && diffPanelCard() !== card) closeDiffPanel();
  // Selecting a different card ends any trip in progress. shouldReturnToChat
  // already refuses to fire for a card that isn't the open one, so this is
  // belt-and-braces — but it also means re-opening that card later doesn't
  // inherit a stale arm.
  if (selectedCard !== card) disarmChatHandoff();
  selectedCard = card;
  selectedNewSlot = null;
  const sessionId = sessionIdOf(card);
  acknowledge(sessionId);
  // Opening a session is "I've come back to it" — wake it for good. Harmless
  // (server no-ops) if it wasn't snoozed.
  const s = sessionByCard(card);
  if (s && s.snooze) send({ type: 'snooze-clear', sessionId, card });
  // Opening an unread card is "I've read it" — drop the manual bookmark.
  setUnread(sessionId, false);
  renderPanel(card);
  if (s) renderSidebar(s);
  syncShellTerminal(card);
  if (currentView === 'grid') renderGrid();
  syncHash();
}

// Clicking a dormant card resumes-and-attaches in one action (no "Resume" button
// step). pendingSelect makes the view jump to the terminal once the resumed tmux
// appears in the next graph. If the resume silently fails (still dormant after a
// grace period), surface the dead pane's last output so a failing resume isn't an
// invisible click-loop. The resume-needs-dir opt-in still interrupts server-side
// when the launch dir is gone. selectSession also clears any snooze (waking a
// card that was suspended by a >=1h snooze) — clicking it IS "wake now".
// Cards with a resume in flight. While a card is in here, renderSidebar shows a
// "Resuming…" placeholder instead of the dormant "Resume a copy" panel — otherwise
// that panel flashes for the ~1s between sending the resume and the resumed tmux
// appearing in the next graph (the session is still managed:false meanwhile).
const resuming = new Set();
let resumeFailTimer = null;
function resumeDormant(card) {
  // An agent the board no longer runs (Gemini CLI) opens read-only: Chat still reads it.
  if (cardUnreachable(card) || !canResume(sessionByCard(card))) { selectSession(card); return; }
  resuming.add(card);
  setPendingSelect(card);
  send({ type: 'resume', sessionId: sessionIdOf(card), card });
  toast('Resuming…', false, { snooze: false });
  selectSession(card);
  // Re-arm a single timer so repeated clicks during the window don't stack
  // multiple failure toasts firing 8s apart.
  clearTimeout(resumeFailTimer);
  resumeFailTimer = setTimeout(() => {
    resumeFailTimer = null;
    abandonResume(card);
    const s = sessionByCard(card);
    if (s && !s.managed) toast(s.exitOutput ? 'Resume failed — see last output' : 'Resume failed');
  }, 8000);
}

// Drop a resume's "Resuming…" placeholder and redraw the open card, which is
// still dormant. Dropping the flag alone left the placeholder up until the next
// sidebar render, and a card that won't resume never triggers one. The server
// sends `error` when it refuses a resume (relaunchRefusal, a missing
// transcript), so that handler calls this too, rather than waiting out the timer.
function abandonResume(card) {
  if (!resuming.delete(card)) return;
  if (selectedCard === card) applySessionView(card);
}

// Wake a snoozed session (the sun button / "Unsnooze"). Clears the snooze, then —
// because a ≥1h snooze also suspends — resumes if it's dormant rather than dropping
// the user on the dead "Resume a copy" panel. A still-running snoozed session just
// re-opens. resumeDormant's own selectSession also clears the snooze, so the
// dormant branch doesn't need the explicit send.
function wakeSession(card) {
  const s = sessionByCard(card);
  if (s && !s.managed) resumeDormant(card);
  else { send({ type: 'snooze-clear', sessionId: sessionIdOf(card), card }); selectSession(card); }
}

// Drop the current selection: close its terminal and hide the sidebar. Used by
// the Search view (no-session state) and when the selected session is archived.
export function deselectSession() {
  selectionBeforeView = null;
  selectedCard = null;
  selectedNewSlot = null;
  closeTerminal();
  // Hide (don't destroy) the shell terminal pane — it restores when reselected.
  if (currentShellTerm) {
    currentShellTerm.pane.style.display = 'none';
    if (currentShellTerm.handle) currentShellTerm.handle.style.display = 'none';
  }
  hideSidebar();
  if (currentView === 'grid') renderGrid();
  syncHash();
}

// The session id deep-linked in the URL hash (#session=<id>), or null.
function hashSessionId() {
  const m = (location.hash || '').match(/^#session=(.+)$/);
  if (!m) return null;
  try { return decodeURIComponent(m[1]); } catch { return null; }
}

// The view a hash deep-links (#view=search), else null. Mutually exclusive with
// a #session link — that view carries no selection. Legacy #view=history
// bookmarks resolve to Search (the view that replaced History); new hashes only
// ever write search (syncHash writes from HASH_VIEWS).
const HASH_VIEWS = ['search'];
// A view is deep-linkable if it is one of the board's own or an extension view
// that is registered RIGHT NOW — an unknown `ext:` key is refused rather than
// selected, so a stale bookmark (or one for an extension that is off) lands on
// the board instead of a blank pane. renderExtViews re-reads the hash once a
// view registers, which is what makes a deep link survive the load race.
function isHashView(view) {
  return HASH_VIEWS.includes(view) || isExtView(view);
}
function hashView() {
  const parsed = parseViewHash(location.hash);
  if (!parsed) return null;
  if (parsed.view === 'history') return 'search';
  return isHashView(parsed.view) ? parsed.view : null;
}

// Mirror the current view/selection into the hash so a refresh re-lands here.
// The view wins over a selection (they're mutually exclusive). Cleared via
// replaceState so no bare "#" lingers. Skip writes that already match to avoid a
// hashchange feedback loop.
function syncHash() {
  const target = isHashView(currentView)
    ? `#view=${currentView}`
    : selectedCard ? `#session=${encodeURIComponent(sessionIdOf(selectedCard))}` : '';
  if (target) {
    if (location.hash !== target && !location.hash.startsWith(`${target}&`)) location.hash = target;
  } else if (location.hash) {
    history.replaceState(null, '', location.pathname + location.search);
  }
}

// Select pendingSelect once the board actually contains it (a Resume needs a
// round-trip before the session reappears; a deep link needs the first graph).
function tryFulfillPending() {
  if (pendingLink && boardDeckId) setPendingLink(pendingLink);
  if (!pendingSelect) return;
  if (!sessionByCard(pendingSelect)) return;
  const target = pendingSelect;
  selectionBeforeView = null;
  // An embed's restore lands in the embed, not on the board.
  const embed = sessionEmbed.active();
  const embedded = embed?.card === target;
  if (currentView !== 'grid' && !embedded) setView('grid');
  pendingSelect = null;
  if (embedded) { embed.wrap?.classList.remove('pending'); selectSession(target); applyEmbedView(embed); return; }
  const req = boardOpen.claim(target);
  if (req) landOnCard(target, req, selectSession);
  else selectSession(target);
}

window.addEventListener('hashchange', () => {
  if (awaitingExtView) {
    if (parseViewHash(location.hash)?.view === awaitingExtView) return;
    awaitingExtView = null;
    document.getElementById('grid').classList.remove('hidden');
  }
  const view = hashView();
  // Re-sync even when the view didn't change, so a legacy alias in the hash
  // (#view=history) is normalized to what syncHash would write.
  if (view) { if (currentView !== view) setView(view); else syncHash(); return; }
  const id = hashSessionId();
  if (id) {
    if (selectedCard && sessionIdOf(selectedCard) === id) return;
    setPendingLink(id);
    tryFulfillPending();
  } else {
    selectionBeforeView = null;
    if (currentView !== 'grid') setView('grid');
    else deselectSession();
  }
});

// True when the board is collapsed onto a single visible tile (renderGrid's same
// guard — everything else minimised). Drives the keyboard follow-along below.
function focusModeActive() {
  return visibleTileIds(currentOrder(), minimisedIds).length === 1;
}

// The flat keyboard-nav order: tiles in display order, each contributing its
// session cards (asleep excluded — they render as non-clickable greyed rows a
// click can't reach either) followed by a single virtual "new session" slot
// (`card: null`). So an empty tile still offers one target (its slot), and
// arrowing past a tile's last card lands on its slot before crossing into the
// next tile. The Ad-hoc tile is included normally, in and out of focus mode
// alike — it's a focusable tile like any other.
//
// Cards are taken in DRAWN order (sessionGroups), never the flat stored order:
// an absorbed child renders on its parent's spine, i.e. at the parent's slot, so
// walking the stored order made Shift+Cmd+↓ jump to a spine row sitting somewhere
// else entirely on screen. A collapsed workflow box draws no spine at all, so its
// workers are dropped here rather than reordered — same rule as asleep, don't
// offer the keyboard a target the board isn't drawing.
function navTargets() {
  const byTask = new Map(boardTasks().map((t) => [t.id, []]));
  const noTask = [];
  for (const s of onBoard(latestSessions)) {
    const tid = assignedTaskId(s);
    if (tid && byTask.has(tid)) byTask.get(tid).push(s);
    else noTask.push(s);
  }
  const targets = [];
  for (const id of currentOrder()) {
    const arr = id === ADHOC_ID ? noTask : (byTask.get(id) || []);
    const active = sortBucketSessions(arr.filter((s) => phaseOf(s) !== 'asleep'), id);
    for (const { session, descendants } of sessionGroups(active)) {
      targets.push({ tileId: id, card: session.cardKey });
      if (isWorkflowRun(session) && collapsedWorkflows.has(session.sessionId)) continue;
      for (const c of descendants) targets.push({ tileId: id, card: c.cardKey });
    }
    targets.push({ tileId: id, card: null }); // the tile's "new session" slot
  }
  return targets;
}

// navTargets grouped into consecutive per-tile runs, for task-level nav. Every
// tile has ≥1 target (its slot at minimum), so empty tasks are reachable too.
function navTileGroups() {
  const groups = [];
  for (const t of navTargets()) {
    const last = groups[groups.length - 1];
    if (last && last.tileId === t.tileId) last.targets.push(t);
    else groups.push({ tileId: t.tileId, targets: [t] });
  }
  return groups;
}

// The key identifying the current selection within navTargets — a card key, or
// `new:<tileId>` for a slot. navTargetKey produces the same key for a target.
function navKey() { return selectedNewSlot != null ? `new:${selectedNewSlot}` : selectedCard; }
function navTargetKey(t) { return t.card == null ? `new:${t.tileId}` : t.card; }
// The selection can sit on a session that is NOT a nav target: collapse a workflow
// box (or snooze) while one of its workers is open and the row stops being drawn,
// while the panel stays on it. Anchor on its nearest drawn ancestor so the next
// arrow steps from where the eye is, instead of resetting to the top of the board.
function navAnchorKey(targets) {
  const key = navKey();
  if (selectedNewSlot != null) return key;
  const has = (k) => targets.some((t) => navTargetKey(t) === k);
  const byCard = new Map(latestSessions.map((s) => [s.cardKey, s]));
  const seen = new Set(); // parentSession shouldn't cycle; never hang if it does
  let card = selectedCard;
  while (card && !has(card) && !seen.has(card)) {
    seen.add(card);
    const s = byCard.get(card);
    card = s?.parentSession ? cardKey(s.deckId, s.parentSession) : null;
  }
  return card && has(card) ? card : key;
}
// Move the selection onto a nav target: a session card opens (terminal/panel), a
// slot just highlights (Enter then dispatches into its tile).
function applyNavTarget(t) { if (t.card == null) selectNewSlot(t.tileId); else selectSession(t.card); }

// Shift+Cmd+Left / Shift+Cmd+Right: move the selection to the previous / next
// task (reverse / forward reading order), landing on that task's first
// target — its top session, or its "new session" slot when the task is empty.
// Wraps at the ends. In focus mode the board follows along (focusOnly on the
// new task).
function moveTaskFocus(dir) {
  const groups = navTileGroups();
  if (!groups.length) return;
  const key = navAnchorKey(groups.flatMap((g) => g.targets));
  const ti = groups.findIndex((g) => g.targets.some((t) => navTargetKey(t) === key));
  const next = ti < 0 ? (dir > 0 ? 0 : groups.length - 1)
    : (ti + dir + groups.length) % groups.length;
  const group = groups[next];
  if (focusModeActive()) focusOnly(group.tileId);
  applyNavTarget(group.targets[0]);
}

// Shift+Cmd+Up / Shift+Cmd+Down: scroll the selection up / down through the
// flat target list — each task's sessions then its "new session" slot,
// crossing into the adjacent task at the bounds and wrapping around the whole
// board at the global ends. In focus mode the board follows a task crossing.
function moveSessionFocus(dir) {
  const flat = navTargets();
  if (!flat.length) return;
  const key = navAnchorKey(flat);
  const i = flat.findIndex((t) => navTargetKey(t) === key);
  const target = i < 0 ? flat[0] : flat[(i + dir + flat.length) % flat.length];
  if (focusModeActive() && (i < 0 || flat[i].tileId !== target.tileId)) focusOnly(target.tileId);
  applyNavTarget(target);
}

// Keyboard nav landed on a tile's "new session" slot. It carries no session, so we
// just move the highlight there (renderGrid re-derives it) — crucially WITHOUT
// touching selectedCard, so an open chat/terminal stays put while you aim at
// the slot. Enter dispatches into the tile. Scroll the lit target into view: it's
// appended after the last card and can sit just below the tile's fold, which is
// what made it feel like an invisible element got selected "at the end".
function selectNewSlot(tileId) {
  selectionBeforeView = null;
  selectedNewSlot = tileId;
  // Keep the terminal open but blur it: while focused, xterm would ALSO emit a stray
  // \r for the Enter that's meant to launch (the leak openTerminal documents), and
  // the keyboard cursor now lives on the board, not the agent's input. Arrowing back
  // to the session re-opens+focuses via renderSidebar, so this is free to undo.
  current?.term?.blur();
  if (currentView !== 'grid') return;
  renderGrid();
  document.querySelector('#grid .new-sess-row.selected, #grid .empty-new-sess.selected')
    ?.scrollIntoView({ block: 'nearest' });
}

// A typing target swallows the shortcut — but NOT the xterm helper textarea, so
// keyboard nav still chains after selecting a session focuses its terminal.
function isTypingTarget(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'INPUT') return true;
  if (el.tagName === 'TEXTAREA') return !el.classList.contains('xterm-helper-textarea');
  return false;
}

// Same idea, but for the Ctrl+Cmd+<letter> chord family (and Ctrl+Cmd+A hint
// mode) only: that modifier combo never inserts a character into any field on
// any OS/browser, so the chat composer has no more claim on it than the xterm
// helper textarea does — unlike bare Enter or Shift+Cmd+arrows (real typing/
// text-selection inside the composer), which must keep using isTypingTarget
// above and treat #chat-input as occupied.
function isTypingTargetForChords(el) {
  if (!el) return false;
  if (el.isContentEditable) return true;
  if (el.tagName === 'INPUT') return true;
  if (el.tagName === 'TEXTAREA') return el.id !== 'chat-input' && !el.classList.contains('xterm-helper-textarea');
  return false;
}

// Shift+Cmd+arrows navigate the board's session selection (see moveTaskFocus /
// moveSessionFocus): Left/Right switches task, Up/Down switches session within
// it — matches how the board is laid out (tasks side by side, sessions stacked).
// The "Flip navigating task / session hotkeys" setting (Settings panel) swaps the
// axes for anyone who prefers the original Up/Down=task, Left/Right=session.
// Shift distinguishes these from the terminal's plain
// Cmd+←/→ word-jump (which the term handler ignores when Shift is held).
// Deliberately NOT aliased to Ctrl+Cmd+arrows like the letter family below
// (N/T/B/R/M/S/Delete) — Ctrl+Left/Right is macOS Mission Control's
// system-wide "move a space" shortcut, bound above the browser, so it can't be
// preventDefault'd from JS; confirmed empirically (an audible "no more spaces
// that way" beep on every press). That's an OS-level collision specific to
// Ctrl+Arrow, not to Ctrl+Cmd+<letter> generally, so only an arrow alias would
// have been affected — there just isn't one. Grid view only, and inert while a
// modal, context menu, or a real text input is in play. preventDefault stops
// the browser's own shift+cmd+←/→ text-selection/scroll.
// (Registered as `board.nav` in registerCoreBindings below.)

// Enter while the keyboard selection sits on a "new session" slot opens the
// dispatch dialog for that tile (Unassigned → no preset task). Same gating as the
// nav shortcut; a no-op when a real session (or nothing) is selected, so it never
// shadows the input-scoped Enter handlers (modal/rename/todo — all excluded here).
// (Registered as `board.openSlot` in registerCoreBindings below.)

// Ctrl+Cmd family: board actions that must fire even while the terminal holds
// focus. Ctrl+Cmd+N opens the new-session dialog; Ctrl+Cmd+Delete (or
// Ctrl+Cmd+Backspace — the default Mac keyboard has no forward-delete key, so
// Backspace is the only way to reach this chord on it) stops + archives the
// selected session, or — with the new-session slot selected on an otherwise
// empty task — deletes that task; Ctrl+Cmd+T is a toggle for a plain shell
// terminal in the selected session's cwd. Opening it is the same "Open
// terminal" action as the Actions menu (`open-terminal-for-session`) — so you
// can drop a shell alongside the agent's terminal (or its chat view — the
// shell pane mounts as its own sibling under #sidebar, independent of
// #term-wrap/#chat-wrap, so it's visible either way) without reaching for the
// mouse mid-conversation. Gated on `selectedSession?.cwd` (matching the
// Actions menu row, and the only thing the server handler actually needs) —
// NOT on `current.card === selectedCard` (the agent's own terminal
// being attached) as it used to be, since that's false whenever the panel is
// showing Chat instead of Terminal for a perfectly live session (openTerminal
// deliberately skips attaching then, see viewForSession guard above) and made
// this chord a no-op there. If a shell terminal for this session is ALREADY
// open, the same chord closes it instead (closeShellTerminal() — a pure
// client-side teardown, so it's allowed even if the agent session has since
// gone dormant) rather than replacing it with a fresh one, mirroring how M is
// a single toggle for maximize/restore.
//
// Ctrl+Cmd+B forks the selected session ("Branch" — Ctrl+Cmd+F was the natural
// letter but collides with macOS/Chrome's own Enter Full Screen chord).
// Ctrl+Cmd+R opens a review session. Ctrl+Cmd+M toggles the panel's
// maximize/restore (mirrors the Fullscreen/Restore button — one key, both
// directions, via the shared toggleMaximize()). Ctrl+Cmd+S mirrors the Actions
// menu's Snooze…/Unsnooze row; a keyboard shortcut has no click position to
// anchor a picker menu at, so it anchors under the panel's #actions-btn instead
// (snoozeSelected()). Ctrl+Cmd+D toggles the working-tree diff panel for the
// selected session (open, or close if already showing it). All are no-ops without
// a selected session, and (per the Actions menu they mirror) work on a
// dormant/unmanaged session too — except R (Restart), which genuinely needs a
// live tmux to kill and relaunch.
//
// A separate family from Shift+Cmd nav — Ctrl+Cmd+<key> is essentially never
// browser-reserved (unlike Cmd+N / Shift+Cmd+N) and emits no terminal bytes, so
// it survives both. The terminal's Cmd+⌫ clear-line chord requires no Ctrl, so
// it's swallowed separately below before it can fire for this Ctrl+Cmd+Backspace
// chord. Same gating as nav: grid view only, inert while a modal, context menu,
// or real text input is in play — via isTypingTargetForChords, not
// isTypingTarget: neither the xterm helper textarea NOR the chat composer
// (#chat-input) is a typing target for THIS family, since Ctrl+Cmd+<letter>
// never inserts a character into either one, so both chain straight off an
// attached terminal or a mid-prompt chat composer alike.
//
// CAPTURE PHASE, deliberately (third arg true). This is the real fix for the
// long-broken Ctrl+Cmd+D "open diff from a focused terminal": Ctrl+Cmd+D is
// macOS's system "Look Up" chord, and with the xterm helper textarea focused the
// focused-text-field's default/OS handling consumes that keystroke *before* it
// reaches a window BUBBLE listener — so a bubble-phase handler here simply never
// fired (verified live: injecting anything that stops propagation before the
// window-bubble hop reproduces the exact "diff won't open" symptom). Both prior
// fixes only moved/scoped preventDefault *inside* the bubble-phase listener, which
// can't help when the listener never runs. Listening in the CAPTURE phase runs us
// at the very first dispatch step — ahead of the textarea and its default action —
// so the page wins the race for every chord in the family, terminal-focused or not.
// (Registered as the `chord.*` bindings in registerCoreBindings below — capture
// phase, for the reason above.)

// `/` opens the Search view (which focuses its input on entry — see
// onEnterSearchView; pressing it while already there just refocuses the box).
// Guarded like the other global key listeners: inert while a modal or card menu
// is open, and while typing — including the xterm helper textarea, which
// isTypingTarget deliberately exempts for the chord family but which must
// swallow a bare "/" (it's an ordinary character to type at an agent).
// (Registered as `search.open` in registerCoreBindings below.)

// ---- Hint jump (⌃⌘A) --------------------------------------------------
// Label every session on the board with a letter, then type it to open that
// session — a Vimium-style link hinter scoped to the grid. A hint activates its
// target by clicking it, deliberately: wireGridEvents already decides what a
// card, a worker row, a team row and a sub-agent row each do when clicked
// (select, resume a dormant one, focus a team lead, open the sub-agent modal),
// and none of that should exist twice.
//
// Everything the board treats as activatable is a target — .team-row rides on
// .worker-row, so this selector is wireGridEvents' own list, plus each task
// header's "New session" button: the one thing on the board worth reaching by
// keyboard that isn't a session. Only the header button — .empty-new-sess and
// .new-sess-row are the same action drawn elsewhere in the same tile, and two
// labels for one action would just spend a letter twice.
const HINT_TARGETS = '.session-card, .worker-row, .subagent-row, .task-new-sess';

// { layer, hints: [{ key, el, label, marker }], typed, … listeners }, or null.
let hintMode = null;

// `el`'s visible rect after every scrolling ancestor has clipped it, or null if
// there's nothing left to point at — see positionMarker for which of its edges
// a given marker is anchored to. A card scrolled
// out of its task tile still has a viewport rect — the tile clips painting, not
// geometry — so without this a hint would float over whatever is drawn where
// the hidden card would have been, and typing it would open a session that
// isn't on screen.
function hintRect(el) {
  const r = el.getBoundingClientRect();
  let [top, left, bottom, right] = [r.top, r.left, r.bottom, r.right];
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const st = getComputedStyle(p);
    if (st.overflow === 'visible' && st.overflowX === 'visible' && st.overflowY === 'visible') continue;
    const pr = p.getBoundingClientRect();
    top = Math.max(top, pr.top); left = Math.max(left, pr.left);
    bottom = Math.min(bottom, pr.bottom); right = Math.min(right, pr.right);
  }
  top = Math.max(top, 0); left = Math.max(left, 0);
  bottom = Math.min(bottom, window.innerHeight); right = Math.min(right, window.innerWidth);
  if (bottom - top < 8 || right - left < 8) return null;
  return { top, left, bottom, right };
}

// Targets in board order (DOM order is tile order, then session order within a
// tile), each with a key that survives a re-render. A team row carries only its
// lead's id and several members can share one lead, so the key counts repeats
// rather than pretending the id is unique.
function collectHintTargets() {
  const grid = document.getElementById('grid');
  if (!grid) return [];
  const seen = new Map();
  const out = [];
  for (const el of grid.querySelectorAll(HINT_TARGETS)) {
    const rect = hintRect(el);
    if (!rect) continue;
    // A New-session button belongs to its tile, not to any session, so it is
    // keyed on the bucket it dispatches into — the same id its own click
    // handler resolves, so the label survives the tile being reordered.
    const isNew = el.classList.contains('task-new-sess');
    const base = isNew
      ? `new:${taskBodyBucketId(el) || ADHOC_ID}`
      : el.classList.contains('subagent-row')
        ? `sa:${el.dataset.ownerSid}/${el.dataset.subagentId}`
        : el.classList.contains('team-row') ? `team:${el.dataset.leadCard}` : `s:${el.dataset.card}`;
    const n = (seen.get(base) || 0) + 1;
    seen.set(base, n);
    out.push({ key: `${base}#${n}`, el, rect, side: isNew ? 'left' : 'corner' });
  }
  return out;
}

// A marker's default home is its target's top-left corner: a card dwarfs a
// label, so a corner marker hides nothing worth reading. A task header's "New
// session" button is barely bigger than the label itself, so its marker goes to
// the LEFT of the button and centred on it instead — covering the icon would
// hide the very thing being labelled, and the header's other side is already up
// against the kebab. Anchored by `right`, because the marker's own width isn't
// known until it has been laid out; the vertical centring is the .hint-left
// transform, for the same reason.
const HINT_LEFT_GAP_PX = 4;

function positionMarker(marker, t) {
  if (t.side === 'left') {
    marker.style.right = `${Math.max(0, window.innerWidth - t.rect.left + HINT_LEFT_GAP_PX)}px`;
    marker.style.top = `${(t.rect.top + t.rect.bottom) / 2}px`;
    return;
  }
  marker.style.left = `${t.rect.left}px`;
  marker.style.top = `${t.rect.top}px`;
}

function buildHintMarkers(targets) {
  hintMode.layer.innerHTML = '';
  const labels = hintLabels(targets.length);
  hintMode.hints = targets.map((t, i) => {
    const marker = document.createElement('div');
    marker.className = t.side === 'left' ? 'hint-marker hint-left' : 'hint-marker';
    for (const ch of labels[i]) {
      const span = document.createElement('span');
      span.textContent = ch;
      marker.appendChild(span);
    }
    positionMarker(marker, t);
    hintMode.layer.appendChild(marker);
    return { key: t.key, el: t.el, label: labels[i], marker };
  });
  paintHints();
}

// Show only the markers still matching, and grey the part already typed.
function paintHints() {
  for (const h of hintMode.hints) {
    const on = h.label.startsWith(hintMode.typed);
    h.marker.style.display = on ? '' : 'none';
    [...h.marker.children].forEach((span, i) => span.classList.toggle('hint-typed', i < hintMode.typed.length));
  }
}

// Called after every grid render (and on scroll/resize). Same targets ⇒ just
// re-point at the fresh elements and move the markers. A different set means
// the labels no longer mean what the user saw, so they're rebuilt and anything
// half-typed is dropped — re-labelling under a live prefix would activate a
// session nobody aimed at.
function syncHints() {
  if (!hintMode) return;
  const targets = collectHintTargets();
  if (!targets.length) { deactivateHints(); return; }
  const same = targets.length === hintMode.hints.length
    && targets.every((t, i) => t.key === hintMode.hints[i].key);
  if (!same) { hintMode.typed = ''; buildHintMarkers(targets); return; }
  targets.forEach((t, i) => {
    const h = hintMode.hints[i];
    h.el = t.el;
    positionMarker(h.marker, t);
  });
}

function activateHints() {
  const targets = collectHintTargets();
  if (!targets.length) return;
  const layer = document.createElement('div');
  layer.className = 'hint-layer';
  document.body.appendChild(layer);
  hintMode = {
    layer, hints: [], typed: '',
    onKey: (e) => onHintKey(e),
    onReflow: () => syncHints(),
    onDown: () => deactivateHints(),
  };
  buildHintMarkers(targets);
  // Capture phase, and every accepted key is stopped dead there: the terminal
  // usually holds focus when this is pressed, and a hint letter that reached
  // xterm would be typed at the agent.
  window.addEventListener('keydown', hintMode.onKey, true);
  window.addEventListener('scroll', hintMode.onReflow, true);
  window.addEventListener('resize', hintMode.onReflow);
  window.addEventListener('mousedown', hintMode.onDown, true);
}

function deactivateHints() {
  if (!hintMode) return;
  window.removeEventListener('keydown', hintMode.onKey, true);
  window.removeEventListener('scroll', hintMode.onReflow, true);
  window.removeEventListener('resize', hintMode.onReflow);
  window.removeEventListener('mousedown', hintMode.onDown, true);
  hintMode.layer.remove();
  hintMode = null;
}

function onHintKey(e) {
  if (['Shift', 'Meta', 'Control', 'Alt'].includes(e.key)) return;
  // Any other chord is meant for the browser or the board, not for us: stand
  // down and let it through untouched (the ⌃⌘A toggle itself is handled
  // by the listener below, which runs first).
  if (e.metaKey || e.ctrlKey || e.altKey) { deactivateHints(); return; }
  e.preventDefault();
  e.stopImmediatePropagation();
  if (e.key === 'Escape') { deactivateHints(); return; }
  if (e.key === 'Backspace') {
    if (!hintMode.typed) deactivateHints();
    else { hintMode.typed = hintMode.typed.slice(0, -1); paintHints(); }
    return;
  }
  if (e.key.length !== 1) return;
  const ch = e.key.toLowerCase();
  if (!HINT_CHARS.includes(ch)) return; // swallowed, so a typo doesn't reach the terminal
  const typed = hintMode.typed + ch;
  const matches = hintMode.hints.filter((h) => h.label.startsWith(typed));
  if (!matches.length) { deactivateHints(); return; }
  // Labels are prefix-free (hints.js), so one survivor is the answer, not a
  // step towards a longer one.
  if (matches.length === 1) {
    const el = matches[0].el;
    deactivateHints();
    el.click();
    return;
  }
  hintMode.typed = typed;
  paintHints();
}

// ⌃⌘A opens hint mode (and closes it again — the chord is a toggle, so the
// same keypress that put the labels up takes them down). Kept OUT of
// CTRL_CMD_KEYS despite sharing the modifiers: that family acts on the session
// already selected, while this one is how you reach a different one. It was
// Shift+⌘+F (Vimium's F), but Shift+⌘+<letter> is where Chrome keeps its own
// chords — ⇧⌘F toggles fullscreen on macOS, reported live — and the handler's
// gating means the browser wins on every view the hinter is inert in. ⌃⌘ is
// the board's own namespace; the letter is the one free home-row key under the
// left hand (S/D/F/G are the family or macOS Look Up / fullscreen). Same gating
// as the rest — grid view only, inert behind a modal, a card menu or a real
// text input (isTypingTargetForChords, same as the family above: neither the
// xterm helper textarea nor the chat composer counts) — and capture phase for
// the same reason the family is, so it fires with the terminal OR the chat
// composer focused.
// ---- Keybinding registry wiring ----------------------------------------
// Every board-level shortcut is a registry entry (public/keybindings.js,
// definitions in core-keybindings.js). The gating each one had as a bare
// window listener lives on in its `when`, unchanged: the registry's scopes
// pick which bindings are candidates, `when` keeps the exact old conditions.
const anyModalOpen = () => anyModalOpenIn(document);
// The nav / Enter gate: grid view, no card menu, no modal, and not typing in a
// real text field (the xterm helper textarea doesn't count — see isTypingTarget).
const boardIdle = () => currentView === 'grid' && !cardMenuEl && !isTypingTarget(document.activeElement) && !anyModalOpen();
// The ⌃⌘ family's gate: as boardIdle but the chat composer doesn't count either.
const chordGate = () => currentView === 'grid' && !cardMenuEl && !isTypingTargetForChords(document.activeElement) && !anyModalOpen();
const dispatchModalEl = document.getElementById('modal');
keybindings.configure({
  isDispatchOpen: () => Boolean(dispatchModalEl && !dispatchModalEl.classList.contains('hidden')),
  isModalOpen: () => Boolean(cardMenuEl) || anyModalOpen(),
  isBoardIdle: boardIdle,
});
keybindings.install(window);
const withSelected = (fn) => ({ when: chordGate, run: () => { if (selectedCard) fn(selectedCard); } });
// Dispatch-dialog bindings only act on keys aimed at the dialog itself, like
// the modal-scoped listener they replace.
const inDispatchModal = (e) => Boolean(dispatchModalEl?.contains(e.target));
registerCoreBindings(keybindings, {
  'board.nav': {
    when: boardIdle,
    run: (e) => {
      // The "Flip navigating task / session hotkeys" setting swaps the axes; read live.
      const dirs = getSetting('flipNavHotkeys')
        ? { ArrowUp: 'taskPrev', ArrowDown: 'taskNext', ArrowLeft: 'sessPrev', ArrowRight: 'sessNext' }
        : { ArrowLeft: 'taskPrev', ArrowRight: 'taskNext', ArrowUp: 'sessPrev', ArrowDown: 'sessNext' };
      const action = dirs[e.key];
      if (action === 'taskPrev') moveTaskFocus(-1);
      else if (action === 'taskNext') moveTaskFocus(1);
      else if (action === 'sessPrev') moveSessionFocus(-1);
      else if (action === 'sessNext') moveSessionFocus(1);
    },
  },
  'board.openSlot': {
    when: () => selectedNewSlot != null && boardIdle() && !document.activeElement?.closest?.('.snooze-toggle'),
    run: () => openDispatch(selectedNewSlot === ADHOC_ID ? null : selectedNewSlot),
  },
  'chord.new': { when: chordGate, run: () => openDispatch(currentTaskSelection()) },
  'chord.terminal': withSelected((card) => {
    if (currentShellTerm && currentShellTerm.card === card) { closeShellTerminal(); return; }
    if (sessionByCard(card)?.cwd) send({ type: 'open-terminal-for-session', sessionId: sessionIdOf(card), card });
  }),
  'chord.fork': withSelected((card) => { if (canFork(sessionByCard(card))) openFork(sessionIdOf(card)); }),
  // Restart matches its menu gate — only a live (managed) session, since a dormant
  // one already offers Resume. Peer review works on any session, like its menu row.
  'chord.restart': withSelected((card) => {
    const s = sessionByCard(card);
    if (s?.managed && canResume(s)) restartSession(sessionIdOf(card));
  }),
  'chord.peerReview': withSelected((card) => peerReviewSession(sessionIdOf(card))),
  'chord.maximize': withSelected(() => toggleMaximize()),
  'chord.snooze': withSelected((card) => snoozeSelected(card)),
  'chord.diff': withSelected((card) => toggleDiffPanel(card)),
  'chord.archive': withSelected((card) => archiveSession(sessionIdOf(card))),
  // A toggle: while hint mode is up the same chord takes the labels down,
  // whatever else is going on. Stops immediate propagation so hint mode's own
  // capture listener doesn't also see it.
  'chord.hints': {
    when: () => Boolean(hintMode) || chordGate(),
    run: (e) => {
      e.stopImmediatePropagation();
      if (hintMode) deactivateHints(); else activateHints();
    },
  },
  // Inert while typing anywhere — including the xterm helper textarea, where a
  // bare "/" is an ordinary character for the agent — and behind a modal or menu.
  'search.open': {
    when: () => {
      const el = document.activeElement;
      if (el && (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')) return false;
      return !cardMenuEl && !anyModalOpen();
    },
    run: () => { if (currentView !== 'search') setView('search'); else onEnterSearchView(); },
  },
  'dispatch.submit': { when: inDispatchModal, run: () => submitDispatch() },
  'dispatch.quickLaunch': {
    when: (e) => inDispatchModal(e) && !scheduleMode() && !dispatchFieldHidden('quickLaunch'),
    run: (e) => {
      const n = Number(e.key) || Number(String(e.code || '').replace('Digit', ''));
      quickLaunch(quickLaunchModels[n - 1]);
    },
  },
  'dispatch.cancel': { when: inDispatchModal, run: () => cancelModal() },
});

// Ctrl+Cmd+S: same Snooze…/Unsnooze branch as the Actions menu's row, but a
// keyboard shortcut has no click position to anchor the duration picker at —
// anchor it under the panel's Actions button instead (present whenever a
// session is selected, regardless of managed state — see renderPanel).
function snoozeSelected(card) {
  const s = sessionByCard(card);
  if (!s) return;
  if (isAsleep(s)) { wakeSession(card); return; }
  const btn = document.getElementById('actions-btn');
  const r = btn ? btn.getBoundingClientRect() : { left: 20, bottom: 20 };
  openSnoozeMenu(s.sessionId, r.left, r.bottom + 4);
}

// The task the keyboard selection currently sits in, for pre-selecting the
// new-session dialog: the highlighted new-session slot's task, else the selected
// session's assigned task. Returns null (no preset) for the Ad-hoc tile or no
// selection — same shape openDispatch expects.
function currentTaskSelection() {
  if (selectedNewSlot != null) return selectedNewSlot === ADHOC_ID ? null : selectedNewSlot;
  if (selectedCard) return assignedTaskId(sessionByCard(selectedCard) || sessionIdOf(selectedCard));
  return null;
}

// Sessions-per-row is viewport-derived, so re-pack the board when the window
// resizes. Debounced to skip the intermediate sizes during a drag-resize, and
// guarded like the graph re-render so it never steals focus mid-edit/drag.
let gridResizeTimer = null;
window.addEventListener('resize', () => {
  if (currentView !== 'grid') return;
  clearTimeout(gridResizeTimer);
  gridResizeTimer = setTimeout(() => {
    renderGridIfVisible();
  }, 150);
});

function showSidebar() {
  document.getElementById('sidebar').classList.remove('collapsed');
  document.getElementById('drag-handle').classList.remove('hidden');
}
function hideSidebar() {
  document.getElementById('sidebar').classList.add('collapsed');
  document.getElementById('drag-handle').classList.add('hidden');
  // Single chokepoint for closePanel() and deselectSession() (the latter fires on
  // the Search switch), so dropping maximize here means we never land on an empty
  // maximized sidebar.
  setMaximized(false);
  // The diff is a supporting view of the session's terminal, so hiding the session
  // panel (close / deselect / Search switch) closes the diff too — it must never
  // outlive the session it belongs to. No-op when the diff is already closed.
  closeDiffPanel();
  // Same reasoning for the chat view: its 2s poll must not keep running for a
  // session nobody is looking at once the panel closes. renderSidebar mounts it
  // per-session but only unmounts on a SWITCH to the terminal view, so closing/
  // deselecting while chat is showing needs its own unmount here. No-op when
  // nothing is mounted.
  chatView.unmount();
  // Closing the panel ends the trip: there is no view left to return to.
  disarmChatHandoff();
}

// Which side of the board the session pane sits on. Per-browser (like the theme
// and the pane's own width) rather than shared: it describes the screen you're
// sitting at, not the board. `main.term-left` is the whole mechanism — styles.css
// reorders #sidebar/#drag-handle and moves the border; nothing here measures or
// positions anything, so there's no geometry to keep in sync and no xterm refit
// (the pane's width doesn't change, only where the row puts it).
function applyTerminalSide(side = getSetting('terminalSide')) {
  document.querySelector('main').classList.toggle('term-left', side === 'left');
}
applyTerminalSide();

// Drag-to-resize the boundary between the grid and the sidebar. #grid (not
// #sidebar) is the one whose width is pinned in px — see styles.css's
// `main:has(#sidebar:not(.collapsed)) #grid` rule — so that a window resize
// changes the conversation pane's width instead of reflowing the session
// columns. sidebarWidthFromDrag still computes the pane's own intended width
// from the mouse position (it already handles both #sidebar sides); this just
// converts that into the complementary #grid width so the boundary tracks the
// cursor exactly as before.
(function initSidebarResize() {
  const handle = document.getElementById('drag-handle');
  const sidebar = document.getElementById('sidebar');
  const grid = document.getElementById('grid');
  const main = document.querySelector('main');
  const saved = localStorage.getItem('cm-grid-w');
  if (saved) grid.style.width = saved;
  let dragging = false;
  handle.addEventListener('mousedown', (e) => {
    dragging = true;
    handle.classList.add('dragging');
    document.body.classList.add('dragging');
    e.preventDefault();
  });
  window.addEventListener('mousemove', (e) => {
    if (!dragging) return;
    // The clamp + which-edge-to-measure-from lives in the sidebar-side leaf so it
    // can be unit-tested from both sides; the side is read per-drag rather than
    // captured, so flipping the setting mid-session needs no re-wiring here.
    const sidebarW = sidebarWidthFromDrag({
      clientX: e.clientX,
      rect: sidebar.getBoundingClientRect(),
      viewportWidth: window.innerWidth,
      onLeft: getSetting('terminalSide') === 'left',
    });
    const gridW = gridWidthFromSidebarDrag({
      mainWidth: main.getBoundingClientRect().width,
      handleWidth: handle.getBoundingClientRect().width,
      sidebarWidth: sidebarW,
    });
    const width = `${gridW}px`;
    grid.style.width = width;
    if (isDiffPanelOpen()) setDiffPanelWidth(width);
  });
  window.addEventListener('mouseup', () => {
    if (!dragging) return;
    dragging = false;
    handle.classList.remove('dragging');
    document.body.classList.remove('dragging');
    localStorage.setItem('cm-grid-w', grid.style.width);
    // On mouseup, not mousemove: a full re-render per mouse event would rebuild every
    // tile mid-drag.
    renderGridIfVisible();
  });
})();

// Managed sessions get a live terminal; others get an explanation + Resume.
function renderSidebar(s) {
  showSidebar();
  // The view branch goes here, not in selectSession: this function owns the whole
  // terminal lifecycle (openTerminal / closeTerminal / the dormant + exited notes
  // it writes into #term), so branching anywhere else would let a terminal attach
  // land on top of the chat view.
  if (viewForSession(s.cardKey) === 'chat') {
    // Chat renders from the transcript on disk, so it works for dormant and exited
    // sessions alike — none of the managed/unmanaged handling below applies, and
    // that is the point: this view shows sessions the terminal cannot. NOT archived:
    // renderSidebar is only reached via selectSession/applySessionView, both of which
    // look the session up in latestSessions, which excludes archived sessions.
    document.getElementById('term-wrap').hidden = true;
    closeTerminal(); // no-op when nothing is attached
    chatView.mount(s.cardKey);
    chatView.setInputGate(inputGates.get(s.cardKey));
    // AFTER mount, which resets the view's cached status to null: selectSession calls
    // renderPanel (the only other setStatus caller) BEFORE this function, so without
    // re-seeding here an already-working session shows no "Working — running X" line
    // until the next ~4s graph rebuild, while Stop — driven off the same status — is
    // already visible. The two must never disagree.
    chatView.setStatus(displayStatus(s), s.waitingFor, s.waitingReason);
    // Same reasoning for the model: mount clears it so a session switch cannot
    // leave the previous session's model showing, which means it has to be
    // re-seeded here or the chip stays blank until the next graph rebuild.
    chatView.setModel(s.modelPill, { switchable: canSwitchModel(s) });
    // Same reasoning again: mount clears it, so a dead session's last output
    // has to be re-seeded here or it stays hidden until the next graph rebuild.
    chatView.setExitNotice(s.exitOutput);
    return;
  }
  chatView.unmount();
  document.getElementById('term-wrap').hidden = false;
  if (s.managed) {
    if (holdForRestart(s)) return; // restart in flight — hold the spinner, not the dead pane
    resuming.delete(s.cardKey); // resumed — drop the in-flight placeholder
    openTerminal(s);
    return;
  }
  closeTerminal();
  const term = document.getElementById('term');
  // A resume we just kicked off: show a placeholder, not the dormant panel, so the
  // "Resume a copy" page doesn't flash before the live terminal attaches.
  if (resuming.has(s.cardKey)) {
    term.innerHTML = '<div class="term-note"><p>Resuming…</p></div>';
    return;
  }
  const where = s.exitOutput
    ? `its previous terminal exited`
    : s.tty && s.tty !== '??'
    ? `it's running in another terminal (<code>${esc(s.tty)}</code>)`
    : `it has no controlling terminal (detached/background)`;
  const exitBlock = s.exitOutput
    ? `<p class="muted">Last output from the exited terminal:</p><pre class="term-exit">${esc(s.exitOutput)}</pre>`
    : '';
  term.innerHTML = `<div class="term-note">
    <p>This session isn't running in tmux, so its live terminal can't be attached — ${where}.</p>
    ${exitBlock}
    ${canResume(s) ? `<button id="resume-btn">▶ Resume a copy in a new terminal</button>
    <p class="muted">${esc(providerMetadataFor(s?.agent).forkHelp || 'Branch this conversation into a fresh session. The original keeps running independently.')}</p>`
    : `<p class="muted">${esc(providerMetadataFor(s?.agent).label)} sessions can't be resumed any more; the Chat tab still reads this one.</p>`}
  </div>`;
  term.querySelector('#resume-btn')?.addEventListener('click', () => {
    send({ type: 'resume', sessionId: s.sessionId, card: s.cardKey });
    toast('Resuming…', false, { snooze: false });
  });
}

// Re-apply the current view choice for a session already selected — what the
// Chat/Terminal toggle calls. Routes through renderSidebar so there is exactly ONE
// place that decides which view is showing.
function applySessionView(card) {
  const s = sessionByCard(card);
  if (s) renderSidebar(s);
}

// Swap the panel title for an input to rename the session. Enter/blur commits,
// Escape cancels. An empty value clears the custom name (reverts to default).
function beginRename(card) {
  const titleEl = document.getElementById('session-name');
  if (!titleEl || titleEl.querySelector('input')) return;
  const s = sessionByCard(card);
  const sessionId = sessionIdOf(card);
  // The "[FORK] " marker is added server-side (withForkMark) for un-renamed forks;
  // strip it when seeding so the edit field is just the name. Renaming makes the
  // name user-chosen, which drops the marker server-side.
  const seed = s ? s.label.replace(/^\[FORK\] /, '') : '';
  titleEl.innerHTML = `<input id="rename-input" class="rename-input" value="${esc(seed)}">`;
  const input = titleEl.querySelector('#rename-input');
  input.focus();
  input.select();
  let settled = false;
  const finish = (save) => {
    if (settled) return;
    settled = true;
    if (save) {
      const name = input.value.trim();
      // Unchanged: skip the send and toast, and keep an un-renamed fork's marker.
      if (name !== seed.trim()) {
        send({ type: 'rename', sessionId, name, card });
        if (s && name) s.label = name; // optimistic (rename drops the marker); server confirms on next graph
        toast(name ? 'Renamed' : 'Name reset', false, { snooze: false });
      }
    }
    renderPanel(card);
  };
  input.addEventListener('keydown', (e) => {
    // stopPropagation: finish() synchronously re-renders this input away, so a
    // bubbling Enter would reach the window handler with the input already gone —
    // the isTypingTarget guard would miss it and a selected "new session" slot
    // would wrongly open the dispatch modal.
    if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); finish(true); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); }
  });
  input.addEventListener('blur', () => finish(true));
}

// The panel's own sub-agent state is independent of the board card's (a card
// disables its pill at 0 active — fine there, since the card only ever shows the
// Active filter; the panel's own "All" filter is the one place finished sub-agents
// are reachable at all, so the panel's collapse toggle must stay enabled and
// separately tracked). Both the collapse state and the Recent/All filter are
// persisted per card id — same override-map pattern as the board card's own
// subagentShownOverrides (see toggleSubagentShown), but its own key/Map so
// toggling one never toggles the other or the card's. Both the collapse state
// and the Recent/All filter default to their "off" state (absent from the map):
// the collapse state falls back to subagentsExpandedByDefault, the filter
// always falls back to Recent. Being keyed per session rather than an in-memory
// flag, both survive a hard refresh instead of resetting to a hardcoded default
// on every fresh page load — there's no session-switch reset to write here at
// all (contrast the old code, which had to remember to reset a transient flag);
// each session's own state is just looked up fresh from its Map/Set.
// Which view each session's sidebar shows. Asked by card key; stored under the
// session's CARD id (never the live id) like every other per-session field, and
// persisted so a reload keeps your choice. A session toggled by hand keeps it no
// matter how chatViewDefault moves.
const CHAT_VIEW_KEY = 'cm-session-view';
// Type-checked like panelSubagentShownOverrides below: a corrupted/tampered
// value that still parses as valid JSON (a bare string, number, etc.) is not an
// object, so setSessionView's `all[sessionId] = view` — outside any try/catch —
// would throw a strict-mode TypeError assigning a property to a primitive.
// Falling back to {} here keeps that assignment always safe.
function readSessionViews() {
  try {
    const parsed = JSON.parse(localStorage.getItem(CHAT_VIEW_KEY));
    return (parsed && typeof parsed === 'object') ? parsed : {};
  } catch { return {}; }
}
function viewForSession(card) {
  const stored = readSessionViews()[sessionIdOf(card)];
  return resolveSessionView(stored, getSetting('chatViewDefault'));
}
function setSessionView(card, view) {
  const all = readSessionViews();
  all[sessionIdOf(card)] = view;
  try { localStorage.setItem(CHAT_VIEW_KEY, JSON.stringify(all)); } catch {}
}

// The card id currently on a "go answer the prompt, then come back" round trip
// (armed by the chat view's `Terminal →` button). Deliberately in-memory and
// NOT persisted alongside the view choice above: it describes a trip in
// progress, so surviving a reload would drop someone into an automatic view
// switch they could no longer connect to anything they did. See
// chat-handoff.js for the return condition.
let chatHandoffFor = null;
function disarmChatHandoff() {
  chatHandoffFor = null;
}

const PANEL_SA_SHOWN_KEY = 'wrangler.panelSubagentShown';
const panelSubagentShownOverrides = (() => {
  try {
    const parsed = JSON.parse(localStorage.getItem(PANEL_SA_SHOWN_KEY));
    if (Array.isArray(parsed)) return new Map(parsed.map((id) => [id, true]));
    if (parsed && typeof parsed === 'object') return new Map(Object.entries(parsed));
  } catch { /* fall through to empty */ }
  return new Map();
})();
function isPanelSubagentShown(sessionId) {
  return panelSubagentShownOverrides.has(sessionId) ? panelSubagentShownOverrides.get(sessionId) : getSetting('subagentsExpandedByDefault');
}
function togglePanelSubagentShown(sessionId) {
  panelSubagentShownOverrides.set(sessionId, !isPanelSubagentShown(sessionId));
  try { localStorage.setItem(PANEL_SA_SHOWN_KEY, JSON.stringify(Object.fromEntries(panelSubagentShownOverrides))); } catch {}
}
const PANEL_SA_FILTER_KEY = 'wrangler.panelSubagentShowFinished';
const panelSubagentShowFinishedIds = (() => {
  try { return new Set(JSON.parse(localStorage.getItem(PANEL_SA_FILTER_KEY)) || []); } catch { return new Set(); }
})();
function togglePanelSubagentShowFinished(sessionId) {
  if (panelSubagentShowFinishedIds.has(sessionId)) panelSubagentShowFinishedIds.delete(sessionId);
  else panelSubagentShowFinishedIds.add(sessionId);
  try { localStorage.setItem(PANEL_SA_FILTER_KEY, JSON.stringify([...panelSubagentShowFinishedIds])); } catch {}
}

// Build the detail panel (no terminal side-effects, so it's safe to re-render
// on live updates). The header structurally replicates a board card: a
// .card-bar-alike vertical status strip on the left (status word, no waitingFor —
// the live terminal already shows what's happening) and .card-tag pill chips for
// every meta segment, plus the sub-agent zone — collapsible via its own pill,
// styled and labelled (active/total) like the board card's, but never disabled
// and never sharing the card's state (see comment above).
function renderPanel(card) {
  const s = sessionByCard(card);
  if (!s) return;
  const { sessionId } = s;
  // Extension panel sections (#panel-sections, a #panel SIBLING) are
  // mounted once and updated from the same call site, for the same reason. The
  // meta-chip slot is mounted further down, once the chips row it lives in has
  // been rebuilt.
  slots.mountInto('panel.section', document.getElementById('panel-sections'), extApi);
  slots.update('panel.section', s, latestGraph);
  // Both persisted per session id (see the two maps above) — looked up fresh
  // on every render, no reset-on-session-switch bookkeeping needed.
  const panelSubagentShown = isPanelSubagentShown(sessionId);
  const panelSubagentShowFinished = panelSubagentShowFinishedIds.has(sessionId);
  const view = viewForSession(card);
  // Lent to an extension view (api.mountSession): the diff is a third view in
  // place rather than a panel over the board, the extension owns leaving (no
  // Close), and Fullscreen is offered only when it said what that means.
  const embed = sessionEmbed.active();
  const diffing = Boolean(embed) && isDiffPanelOpen() && diffPanelCard() === card;
  const segOn = (v) => (diffing ? v === 'diff' : v === view);
  const showMax = !embed || Boolean(embed.onMaximize);
  const maxOn = embed ? embed.maximized : maximized;
  // Mirror the card's transient cyan "just-finished" edge in the header.
  const stateClass = justFinished.has(sessionId) ? 'just-finished' : displayStatus(s);
  if (view === 'chat') {
    chatView.setInputGate(inputGates.get(card));
    chatView.setStatus(displayStatus(s), s.waitingFor, s.waitingReason);
    chatView.setModel(s.modelPill, { switchable: canSwitchModel(s) });
    chatView.setExitNotice(s.exitOutput);
  }
  const barWordPanel = barWord(s); // same vocabulary as the card bar; no waitingFor
  // Meta as .card-tag chips (full parity with the board card), each omitted when empty.
  const chips = [];
  const active = timeAgo(s.lastActivity);
  if (active) chips.push(`<span class="card-tag">${CLOCK_ICON}${esc(active)}</span>`);
  const costChip = costTagHtml(s, slots.costCeiling(s, latestGraph), { showZero: true });
  if (costChip) chips.push(costChip);
  if (s.modelPill) chips.push(modelPillHtml(s.modelPill));
  if (s.permissionMode && (providerMetadataFor(s.agent).controls?.permissionModes?.length || 0) > 1) chips.push(`<span class="card-tag" title="Launch permission mode">${esc(s.permissionMode)}</span>`);
  // The panel is never "collapsed" like a small board tile, so it always shows
  // the token breakdown.
  if (s.tokens) chips.push(tokenChipHtml(s, { expanded: true }));
  const compactPill = compactPillHtml(s);
  if (compactPill) chips.push(compactPill);
  if (s.tasks?.running) chips.push(`<span class="card-tag">${esc(s.tasks.running)} running${s.tasks.kinds?.length ? ` (${s.tasks.kinds.map(esc).join(', ')})` : ''}</span>`);
  if (s.tasks?.queued) chips.push(`<span class="card-tag">${esc(s.tasks.queued)} queued</span>`);
  // Extension chips are mounted into this row AFTER it is written — see the
  // panel.metaChip slot below.
  const saList = Array.isArray(s.subAgents) ? s.subAgents : [];
  const saRecentCount = visibleSubAgents(saList, { showFinished: false, now: Date.now() }).length;
  if (saList.length) {
    // Same +/- toggle icon as the card's own pill (subagentPillHtml).
    const saToggleIcon = `<span class="subagent-toggle-icon">${panelSubagentShown ? MINUS_ICON : PLUS_ICON}</span>`;
    chips.push(`<button class="card-tag subagent-pill${panelSubagentShown ? ' showing' : ''}" id="panel-sa-toggle" title="${panelSubagentShown ? 'Hide' : 'Show'} sub-agents">${ROBOT_ICON}${saRecentCount}/${saList.length}${saToggleIcon}</button>`);
  }
  const pathTitle = esc([s.cwd, ...(s.addDirs || [])].filter(Boolean).join('\n'));
  // The sub-agent zone: rendered only once shown (the pill above), with its own
  // Active/All filter pill in the divider. Reuses subagentRowHtml; rows open the
  // same modal (§4).
  const saRows = visibleSubAgents(saList, { showFinished: panelSubagentShowFinished, now: Date.now() });
  // "Recent", not "Active" — the filter includes sub-agents that already finished
  // (within SUBAGENT_RECENT_MS), so "Active" would overclaim what's actually shown.
  const saPillHtml = `<button class="card-tag subagent-pill${panelSubagentShowFinished ? ' showing' : ''}" id="panel-sa-pill" title="${panelSubagentShowFinished ? 'Show recent only' : 'Show all'}">${FILTER_ICON}${panelSubagentShowFinished ? 'All' : 'Recent'}</button>`;
  const saDisclosure = (saList.length && panelSubagentShown)
    ? `<div class="sess-subagents">${subagentDividerHtml(saPillHtml)}${saRows.length ? saRows.map((sa) => subagentRowHtml(sa, s.sessionId)).join('') : `<div class="sess-subagents-empty">${ROBOT_ICON}No matching sub-agents</div>`}</div>`
    : '';
  const body = `
        <div class="sess-row1">
          <span class="sess-name" id="session-name" title="Click to rename">${esc(s.label)}</span>
          <span class="sess-acts">
            <span class="chat-seg" role="group" aria-label="Session view">
              <button type="button" class="chat-seg-btn${segOn('chat') ? ' on' : ''}" data-view="chat" aria-pressed="${segOn('chat')}">Chat</button>
              <button type="button" class="chat-seg-btn${segOn('terminal') ? ' on' : ''}" data-view="terminal" aria-pressed="${segOn('terminal')}">Terminal</button>
              ${embed ? `<button type="button" class="chat-seg-btn${diffing ? ' on' : ''}" data-view="diff" aria-pressed="${diffing}">Diff</button>` : ''}
            </span>
            <button id="actions-btn" class="sess-actions-btn" title="Session actions">${KEBAB_ICON}Actions</button>
            ${showMax || !embed ? '<span class="sess-acts-divider"></span>' : ''}
            ${showMax ? `<button id="panel-maximize" class="icon-ghost${maxOn ? ' active' : ''}" title="${maxOn ? 'Restore' : 'Fullscreen'}${embed ? '' : ` (${KBD_MAXIMIZE})`}">${maxOn ? MINIMIZE_ICON : MAXIMIZE_ICON}</button>` : ''}
            ${embed ? '' : `<button id="panel-close" class="icon-ghost" title="Close">${X_ICON}</button>`}
          </span>
        </div>
        <div class="sess-path">
          <span class="sess-loc" title="${pathTitle}">📁 ${s.cwd ? esc(tildify(s.cwd)) : '—'}</span>
          ${branchBadge(s.branch)}
          ${s.addDirs?.length ? `<span class="sess-more">+${s.addDirs.length}</span>` : ''}
        </div>
        <div class="sess-meta">${chips.join('')}<span class="sess-meta-ext"></span>${s.links?.length ? `<span class="sess-meta-links">${linkChipsHtml(s.links, cardCtx())}</span>` : ''}</div>
        ${saDisclosure}`;
  const panel = document.getElementById('panel');
  // Keep the status bar a persistent element: the ~4s graph poll re-renders the
  // panel, and reassigning innerHTML would recreate the bar and restart its CSS
  // throb mid-cycle (a visible "jump"). So on the same session, refresh the state
  // class + bar word + body and leave the bar element itself be.
  const hdr = panel.querySelector('.sess-hdr');
  if (hdr && hdr.dataset.card === card) {
    hdr.className = `sess-hdr ${esc(stateClass)}`;
    const barSpan = hdr.querySelector('.sess-bar > span');
    if (barSpan) barSpan.textContent = barWordPanel;
    // Reassigning innerHTML recreates .sess-subagents from scratch, so its own
    // scroll position (independent of the panel's) would silently reset to the
    // top on every ~4s graph poll while scrolled into a long list. Carry it over.
    const prevScroll = hdr.querySelector('.sess-subagents')?.scrollTop;
    hdr.querySelector('.sess-body').innerHTML = body;
    if (prevScroll) {
      const newZone = hdr.querySelector('.sess-subagents');
      if (newZone) newZone.scrollTop = prevScroll;
    }
  } else {
    panel.innerHTML = `<div class="sess-hdr ${esc(stateClass)}" data-card="${esc(card)}"${throbDelayStyle(stateClass)}><span class="sess-bar"><span>${esc(barWordPanel)}</span></span><div class="sess-body">${body}</div></div>`;
  }
  const closeBtn = panel.querySelector('#panel-close');
  if (closeBtn) closeBtn.addEventListener('click', closePanel);
  const maxBtn = panel.querySelector('#panel-maximize');
  if (maxBtn) maxBtn.addEventListener('click', () => {
    if (!embed) { toggleMaximize(); return; }
    embed.maximized = !embed.maximized;
    embed.onMaximize(embed.maximized);
    renderPanel(card);
  });
  const nameEl = panel.querySelector('#session-name');
  if (nameEl) nameEl.addEventListener('click', () => beginRename(card));
  const saPill = panel.querySelector('#panel-sa-pill');
  if (saPill) saPill.addEventListener('click', (e) => { e.stopPropagation(); togglePanelSubagentShowFinished(sessionId); renderPanel(card); });
  const saToggle = panel.querySelector('#panel-sa-toggle');
  if (saToggle) saToggle.addEventListener('click', (e) => { e.stopPropagation(); togglePanelSubagentShown(sessionId); renderPanel(card); });
  // The chips row above was just rebuilt via innerHTML, so its .sess-meta-ext
  // host (between the core chips and the right-aligned links) is a fresh
  // element every render: mountInto re-mounts each extension chip into it
  // (mount-once is per host element, see slots.js) — the same cadence the
  // sub-agent pills' click wiring two lines up runs at.
  slots.mountInto('panel.metaChip', panel.querySelector('.sess-meta-ext'), extApi);
  slots.update('panel.metaChip', s, latestGraph);
  panel.querySelectorAll('.subagent-row').forEach((row) => {
    row.addEventListener('click', () => openSubagentModal(row.dataset.ownerSid, row.dataset.subagentId));
  });
  // The eight inline icons collapsed into one "Actions" overflow menu, anchored
  // directly beneath the button (left edge, just below it). Fork/snooze/
  // archive all live inside it now; rename moved to the title click.
  const actionsBtn = panel.querySelector('#actions-btn');
  if (actionsBtn) actionsBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const r = actionsBtn.getBoundingClientRect();
    openActionsMenu(card, r.left, r.bottom + 4);
  });
  panel.querySelectorAll('.chat-seg-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const next = btn.dataset.view;
      // Disarmed BEFORE the no-op early return below, not after: pressing
      // `Terminal` while already in the handoff's terminal is exactly how
      // someone says "I want to stay here", and that press changes no view at
      // all. Clearing after the return would ignore the one gesture that most
      // needs to be honoured.
      disarmChatHandoff();
      if (next === 'diff') { openDiffPanel(card); renderPanel(card); return; }
      if (diffing) closeDiffPanel();
      if (next === viewForSession(card)) { if (diffing) renderPanel(card); return; }
      setSessionView(card, next);
      applySessionView(card);
      renderPanel(card);
    });
  });
}

// --- terminal ---
let current = null;
// Terminal font size is a single global preference — it applies to every
// terminal, the open one and any opened later — persisted like the other cm-*
// client settings. Read through the pure normalizer so a stale/garbage/legacy
// value can never break the terminal.
const TERM_FONT_KEY = 'cm-term-fontsize';
function termFontSize() {
  try { return normalizeFontSize(localStorage.getItem(TERM_FONT_KEY)); } catch { return DEFAULT_TERM_FONT_SIZE; }
}
function setTermFontSize(size) {
  const n = normalizeFontSize(size);
  try { localStorage.setItem(TERM_FONT_KEY, String(n)); } catch {}
  // Apply live: xterm doesn't reflow on a fontSize change, so refit recalculates
  // cols/rows off the new metrics; the ResizeObserver then syncs the pty resize.
  if (current && current.term) {
    current.term.options.fontSize = n;
    try { current.fit.fit(); } catch {}
  }
}
// Give a terminal the theme's monospace font once the browser has it. xterm
// measures its cell size when the family changes, so a web font that arrives
// after that would be drawn on the fallback font's grid. When the face was
// still loading, the family is cycled through a placeholder so xterm sees a
// change and measures again.
function syncTermFont(term, fit) {
  const family = readTerminalFont();
  const spec = `${termFontSize()}px ${family}`;
  const loaded = !document.fonts || document.fonts.check(spec);
  const apply = () => {
    try {
      if (!loaded) term.options.fontFamily = 'monospace';
      term.options.fontFamily = family;
      fit.fit();
    } catch {}
  };
  if (loaded) { if (term.options.fontFamily !== family) apply(); return; }
  document.fonts.load(spec).then(apply, apply);
}
// Rendered into the settings modal's Appearance section: one segmented button per
// preset size. Font size is a single global preference (every terminal), not
// per-session. Pure — no DOM writes; settings.js splices this into the modal body
// it re-renders on every open, and routes clicks back to setTermFontSize.
function fontSizeRowHtml() {
  const cur = termFontSize();
  return TERM_FONT_SIZES.map((size) =>
    `<button class="fontsize-opt${size === cur ? ' active' : ''}" data-size="${size}">${size} px</button>`).join('');
}

// --- chat font size ---
// A separate preference from the terminal's, with its own key, presets and
// default (see chat-font.js): the two surfaces are read completely differently —
// one is a fixed-width grid of program output, the other is prose — so one
// number cannot serve both.
//
// Applied as a CSS custom property rather than by restyling elements, because
// every size inside the chat view is an `em` fraction of #chat-wrap's own
// font-size (see styles.css): setting the one variable scales the prose, the
// chips, the tool rows and the composer together. Set on <html> so it survives
// the chat pane being absent from the DOM tree's render path while hidden.
const CHAT_FONT_KEY = 'cm-chat-fontsize';
function chatFontSize() {
  try { return normalizeChatFontSize(localStorage.getItem(CHAT_FONT_KEY)); } catch { return DEFAULT_CHAT_FONT_SIZE; }
}
function applyChatFontSize(n) {
  document.documentElement.style.setProperty('--chat-font-size', `${n}px`);
}
function setChatFontSize(size) {
  const n = normalizeChatFontSize(size);
  try { localStorage.setItem(CHAT_FONT_KEY, String(n)); } catch {}
  applyChatFontSize(n);
}
function chatFontSizeRowHtml() {
  const cur = chatFontSize();
  return CHAT_FONT_SIZES.map((size) =>
    `<button class="fontsize-opt${size === cur ? ' active' : ''}" data-size="${size}">${size} px</button>`).join('');
}
function closeTerminal() {
  if (!current) return;
  try { current.ws.close(); } catch {}
  try { current.term.dispose(); } catch {}
  document.getElementById('term').removeEventListener('click', current.clickHandler);
  current.detachImagePaste?.();
  current = null;
}

// --- shell terminal pane ---
let currentShellTerm = null; // { pane, handle, term, fit, ws, card }

function closeShellTerminal() {
  if (!currentShellTerm) return;
  try { currentShellTerm.ws.close(); } catch {}
  try { currentShellTerm.term.dispose(); } catch {}
  currentShellTerm.handle?.remove();
  currentShellTerm.pane.remove();
  currentShellTerm = null;
}

// Show or hide the shell terminal pane based on whether it belongs to the card.
function syncShellTerminal(card) {
  if (!currentShellTerm) return;
  const visible = currentShellTerm.card === card;
  currentShellTerm.pane.style.display = visible ? '' : 'none';
  if (currentShellTerm.handle) currentShellTerm.handle.style.display = visible ? '' : 'none';
  if (visible) try { currentShellTerm.fit.fit(); } catch {}
}

// A registered shell tmux attached into `body`: the xterm, its /pty socket and
// the size sync. `onEnd(ws)` runs when that socket closes.
// `card` is the card a sidebar shell belongs to, so its lock covers it.
function connectShellXterm(body, terminalId, onEnd, card = null, deckId = null) {
  const term = new Terminal({
    fontSize: termFontSize(), fontFamily: readTerminalFont(),
    theme: readTerminalTheme(), cursorBlink: true,
    allowTransparency: true,
    // Same reason as the agent terminal: tmux runs with `mouse on`, so a plain drag is
    // reported to the pane instead of selecting — Option-drag is the only local select.
    macOptionClickForcesSelection: true,
    // Unicode11Addon's activate() calls the proposed term.unicode API.
    allowProposedApi: true,
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  attachClipboard(term);
  attachUnicode11(term);
  term.open(body);
  fit.fit();
  syncTermFont(term, fit);
  term.focus();

  const shellDeck = card ? deckIdOf(card) : deckId;
  const ws = new WebSocket(`${originForDeck(shellDeck).ws}/pty?terminalId=${encodeURIComponent(terminalId)}&cols=${term.cols}&rows=${term.rows}`);
  ws.binaryType = 'arraybuffer';
  ws.onmessage = (ev) => term.write(typeof ev.data === 'string' ? ev.data : new Uint8Array(ev.data));
  term.onData((d) => ws.readyState === 1 && inputGates.allow(card, d) && ws.send(d));
  ws.onclose = () => onEnd(ws);

  // Assert our true size once the socket is open so tmux's idea of our size can't
  // drift from what xterm renders (the source of redraw garble); the server
  // forces a repaint after the resize.
  const syncSize = () => {
    try {
      fit.fit();
      if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
    } catch { /* disposed */ }
  };
  ws.onopen = syncSize;
  const ro = new ResizeObserver(syncSize);
  ro.observe(body);
  return { term, fit, ws, ro };
}

// --- extension terminal dialog ---
// `terminals.create({ presentation: 'dialog' })` lands here, in the requesting
// tab only, over whatever is open (usually Settings, which stays as it was).
// Closing detaches: the server keeps the shell, and the extension's next create
// with the same key presents it again. Escape belongs to the shell, so only the
// Close button closes the dialog.
let terminalDialog = null; // { terminalId, term, ws, ro, opener, scope }
const terminalModal = document.getElementById('terminal-modal');

function detachTerminalDialog() {
  if (!terminalDialog) return null;
  const { term, ws, ro, opener, scope } = terminalDialog;
  terminalDialog = null;
  try { ro.disconnect(); } catch {}
  try { ws.close(); } catch {}
  try { term.dispose(); } catch {}
  document.getElementById('terminal-modal-body').replaceChildren();
  return { opener, scope };
}

function closeTerminalDialog() {
  const { opener = null, scope = null } = detachTerminalDialog() ?? {};
  if (terminalModal.open) terminalModal.close();
  focusReturnTarget(opener, document, scope)?.focus();
}

function openTerminalDialog({ terminalId, command, title, deckId = null }) {
  if (terminalDialog?.terminalId === terminalId) { terminalDialog.term.focus(); return; }
  const prior = terminalModal.contains(document.activeElement) ? null : document.activeElement;
  const { opener = prior, scope = prior?.closest?.('[id$="-modal"]') ?? null } = detachTerminalDialog() ?? {};
  document.getElementById('terminal-modal-title').textContent = title || 'Terminal';
  const preview = document.getElementById('terminal-modal-preview');
  preview.querySelector('code').textContent = command || '';
  preview.classList.toggle('hidden', !command);
  const ended = document.getElementById('terminal-modal-ended');
  ended.classList.add('hidden');
  if (!terminalModal.open) terminalModal.showModal();
  const body = document.getElementById('terminal-modal-body');
  const conn = connectShellXterm(body, terminalId, (closed) => {
    if (terminalDialog?.ws === closed) ended.classList.remove('hidden');
  }, null, deckId);
  terminalDialog = { terminalId, ...conn, opener, scope };
}

document.getElementById('terminal-modal-close').addEventListener('click', closeTerminalDialog);
terminalModal.addEventListener('cancel', (e) => e.preventDefault());

// Open (or replace) the shell terminal pane below #term-wrap in the sidebar.
// `command` (if non-empty) is already pre-populated server-side; we show it
// in a DOM preview so it's immune to ANSI tricks inside the xterm canvas.
function openShellTerminal({ terminalId, command, sessionId, deckId = null }) {
  closeShellTerminal();
  showSidebar();

  const sidebar = document.getElementById('sidebar');

  // Drag handle between the agent terminal and the shell pane.
  const handle = document.createElement('div');
  handle.className = 'shell-term-drag-handle';
  sidebar.appendChild(handle);

  const pane = document.createElement('div');
  pane.className = 'shell-terminal-pane';

  const commandPreview = command
    ? `<div class="terminal-command-preview"><code>${esc(command)}</code></div>`
    : '';
  pane.innerHTML = `
    <div class="shell-terminal-header">
      <span class="shell-terminal-label">Terminal</span>
      <button class="shell-terminal-close" title="Close terminal">${X_ICON}</button>
    </div>
    ${commandPreview}
    <div class="shell-terminal-body"></div>`;
  sidebar.appendChild(pane);

  // Vertical drag-to-resize: drag handle adjusts the shell pane flex-basis.
  (function initShellResize() {
    let dragging = false;
    handle.addEventListener('mousedown', (e) => {
      dragging = true;
      handle.classList.add('dragging');
      document.body.classList.add('dragging');
      e.preventDefault();
    });
    window.addEventListener('mousemove', (e) => {
      if (!dragging) return;
      const sidebarRect = sidebar.getBoundingClientRect();
      const h = Math.min(sidebarRect.height - 100, Math.max(80, sidebarRect.bottom - e.clientY));
      pane.style.flexBasis = `${h}px`;
    });
    window.addEventListener('mouseup', () => {
      if (!dragging) return;
      dragging = false;
      handle.classList.remove('dragging');
      document.body.classList.remove('dragging');
    });
  })();

  pane.querySelector('.shell-terminal-close').addEventListener('click', closeShellTerminal);

  const body = pane.querySelector('.shell-terminal-body');
  // Server-side kill on disconnect removes the registry entry; client-side close
  // removes the pane from DOM. No reconnect — shell terminals are one-shot.
  const card = sessionId ? cardKey(deckId || boardDeckId, sessionId) : null;
  const { term, fit, ws } = connectShellXterm(body, terminalId, (closed) => {
    if (currentShellTerm && currentShellTerm.ws === closed) closeShellTerminal();
  }, card, deckId);

  // Hide immediately if the terminal belongs to a session other than the currently selected one.
  const visible = !card || card === selectedCard;
  if (!visible) {
    pane.style.display = 'none';
    if (handle) handle.style.display = 'none';
  }

  currentShellTerm = { pane, handle, term, fit, ws, card };
}

// tmux runs with `mouse on` (so the wheel scrolls its copy-mode scrollback). In a
// pane whose app does NOT grab the mouse — Codex, a plain shell — a click-drag
// therefore lands in tmux copy-mode, not the app: a yellow selection that on
// release copies out via OSC 52 (the sessions force `set-clipboard on`) and
// vanishes. xterm.js drops OSC 52 unless a clipboard addon handles it, so that
// copy silently never reached the system clipboard — the reported "orange
// highlight, copy doesn't work". This write-only provider lands it in the browser
// clipboard and flashes a toast: the copy-mode highlight vanishes on release, so
// the toast is the only confirmation the copy actually happened. Reads are refused
// so a rogue pane can't exfiltrate the clipboard via OSC 52. (Claude grabs the
// mouse itself, so its drags never enter copy-mode — this only bites the
// non-capturing panes, but loading it everywhere is harmless.) Guard via globalThis
// so a bare `ClipboardAddon` — which is *undeclared*, not undefined, if the vendored
// script 404s — can't throw a ReferenceError and kill the terminal-open path.
function attachClipboard(term) {
  if (typeof globalThis.ClipboardAddon?.ClipboardAddon !== 'function') return;
  // The addon's constructor is (base64?, provider?) despite its typings claiming
  // (provider?) — verified against the shipped 0.1.0 bundle. Pass undefined to keep
  // the default base64 codec and supply the provider second, or the decode breaks
  // and the read-refusing provider is silently ignored.
  term.loadAddon(new globalThis.ClipboardAddon.ClipboardAddon(undefined, {
    readText: () => Promise.resolve(''),
    writeText: (_sel, text) => {
      if (!text) return;
      const p = navigator.clipboard?.writeText(text);
      if (!p) return;
      return p.then(() => { if (text && text.trim()) toast('Copied to clipboard', 'success', { duration: 1500, snooze: false }); }, () => {});
    },
  }));
}

// xterm.js 5.x defaults to its Unicode v6 width tables, which call emoji like ✅
// (U+2705) 1 column wide; tmux's own wcwidth (glibc) calls it 2. That one-column
// disagreement between tmux's cursor math and xterm's drawing spills the tail of
// any line containing one onto the next screen row. Unicode11Addon's tables agree
// with tmux. Guarded like attachClipboard — a missing/404'd vendored script must
// never throw and kill the terminal-open path.
function attachUnicode11(term) {
  if (typeof globalThis.Unicode11Addon?.Unicode11Addon !== 'function') return;
  term.loadAddon(new globalThis.Unicode11Addon.Unicode11Addon());
  term.unicode.activeVersion = '11';
}

function openTerminal(s) {
  if (!originForDeck(s.deckId)) return;
  closeTerminal();
  showSidebar();
  const term = new Terminal({
    fontSize: termFontSize(), fontFamily: readTerminalFont(),
    theme: readTerminalTheme(), cursorBlink: true,
    // Honor an rgba --term-bg so a style's wallpaper can show through the canvas;
    // opaque (dark/light) backgrounds render unchanged.
    allowTransparency: true,
    // xterm.js 5.x's default OSC 8 handler shows a confirm() before window.open(),
    // which is disruptive and can cause the popup blocker to suppress the open after
    // the dialog is dismissed. Open directly — the click is already a user gesture.
    linkHandler: { activate: (_ev, uri) => window.open(uri, '_blank', 'noopener') },
    // Unicode11Addon's activate() calls the proposed term.unicode API.
    allowProposedApi: true,
    // Both panes' tmux runs `mouse on` (session-manager `_newSession`), which puts the
    // pane in mouse-reporting mode: xterm hands a click-drag to the pty rather than
    // selecting, and an app that grabs the mouse (Claude's TUI) just drops it. xterm
    // only selects anyway when SelectionService.shouldForceSelection() is true, and on
    // macOS that reads `altKey && macOptionClickForcesSelection` — it never consults
    // shiftKey, so Shift-drag CANNOT be made to work there and this option is the
    // entire escape hatch. Left at its `false` default, highlight-and-copy is dead in
    // every pane on macOS. Copy itself needs nothing: xterm's own `copy` listener
    // writes the selection out, so Cmd+C works the moment a selection exists.
    macOptionClickForcesSelection: true,
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  // Make URLs in the pane clickable (Cmd/Ctrl-click → new tab). The link layer fires
  // on the DOM click, so it works regardless of tmux mouse mode. Guarded: a missing
  // global must never throw here, or it kills the whole terminal open path.
  if (typeof WebLinksAddon?.WebLinksAddon === 'function') {
    term.loadAddon(new WebLinksAddon.WebLinksAddon((event, uri) => {
      window.open(uri, '_blank', 'noopener,noreferrer');
    }));
  }
  // A second link layer: filesystem paths to markdown files → open in the
  // preview modal. A raw link provider (not another WebLinksAddon) — the URL
  // addon's link computer rejects any match new URL() can't parse, which drops
  // every filesystem path. The URL addon above is unaffected: a .md path never
  // looks like an http(s) URL, and vice-versa. s.cwd is the base a relative
  // path (docs/x.md) resolves against.
  try {
    term.registerLinkProvider(createMarkdownLinkProvider(term, (p) => openFile(p, { card: s.cardKey, source: 'terminal' }), s.cwd));
  } catch (err) {
    console.error('[term-links]', err);
  }
  // A third link layer: GitHub PR refs ("PR #1027") → open the PR in a new tab.
  // Only when the session's repo slug is known (derived server-side from the git
  // remote). Raw provider for the same reason as the .md provider above ("PR #N"
  // is not a valid new URL()). Guarded so a throw never kills the terminal open.
  if (s.repoSlug) {
    try {
      term.registerLinkProvider(createPrLinkProvider(term, s.repoSlug,
        (uri) => window.open(uri, '_blank', 'noopener')));
    } catch (err) {
      console.error('[pr-links]', err);
    }
  }
  attachClipboard(term);
  attachUnicode11(term);
  const el = document.getElementById('term');
  el.innerHTML = '';
  delete el.dataset.restarting; // leaving the spinner state — attaching a real pane
  term.open(el);
  fit.fit();
  syncTermFont(term, fit);
  // Clicking the terminal puts keyboard focus on the Claude input and marks the
  // session as user-attended so its card stops flashing needs-you.
  const clickHandler = () => { term.focus(); acknowledge(s.sessionId); };
  el.addEventListener('click', clickHandler);
  term.textarea?.addEventListener('focus', () => acknowledge(s.sessionId));
  // Text that rode along with a pasted image goes through xterm's own paste, so
  // it is bracketed exactly as a plain text paste would be.
  const detachImagePaste = terminalImagePaste.attach(el, { sessionId: s.sessionId, card: s.cardKey, pasteText: (t) => term.paste(t) });
  const ws = new WebSocket(`${originForDeck(s.deckId).ws}/pty?sessionId=${encodeURIComponent(s.sessionId)}&cols=${term.cols}&rows=${term.rows}`);
  ws.binaryType = 'arraybuffer';
  ws.onmessage = (ev) => term.write(typeof ev.data === 'string' ? ev.data : new Uint8Array(ev.data));
  term.onData((d) => ws.readyState === 1 && inputGates.allow(s.cardKey, d) && ws.send(d));
  // The pty socket can drop without us asking — a server restart (launchd), the
  // server-side `tmux attach` exiting, or a network blip. Unlike the control
  // socket it has no re-poll, so a silent drop leaves the terminal dead: the
  // textarea keeps focus but keystrokes hit a closed socket and vanish, which
  // reads as "lost focus" until you reclick the card. Re-attach (tmux preserves
  // the pane, and openTerminal re-focuses), but only while this is still the live
  // terminal for the still-selected session: closeTerminal()/navigation null or
  // swap `current` synchronously, so an intentional close — whose onclose fires a
  // tick later — finds the guard false and stays closed. The `managed` recheck
  // stops a reconnect storm when the tmux is genuinely gone (the next graph poll
  // flips the panel to the Resume view).
  ws.onclose = () => {
    if (!current || current.ws !== ws || selectedCard !== s.cardKey) return;
    setTimeout(() => {
      if (!current || current.ws !== ws || selectedCard !== s.cardKey) return;
      const sel = sessionByCard(s.cardKey);
      if (sel && sel.managed) openTerminal(sel);
    }, 1200);
  };
  // Custom keys, all on keydown only and returning false so xterm doesn't ALSO
  // emit its own bytes (a CR for Enter, cursor moves for arrows):
  //
  // Translate macOS editing chords into the bytes Claude's input understands.
  // CRUCIAL: we call e.preventDefault() ourselves. Returning false tells xterm to
  // skip the key, but xterm then does NOT preventDefault — so the browser still
  // delivers the keystroke to xterm's hidden textarea, and for Enter that leaks a
  // stray \r to the pty on top of ours, which submits. That leak (not the byte
  // choice) is why prior Shift+Enter attempts submitted: Option+Enter works
  // because xterm's native path preventDefaults; the Cmd+Arrow chords only seemed
  // fine because arrow keys insert no text to leak.
  //   Shift+Enter → \x1b\r  : Meta+Enter — Claude's native newline insert (same
  //                            bytes xterm emits for the working Option+Enter).
  //   Cmd+←/→     → \x1bb / \x1bf : readline backward/forward-word. (Shift+Cmd+←/→
  //                            is left for the board's session nav, so we skip it.)
  //   Cmd+⌫       → \x15   : Ctrl-U, delete from cursor to start of line.
  const editingKeys = providerMetadataFor(s.agent).terminal?.editingKeys || {};
  const sendKey = (bytes, e) => { if (ws.readyState === 1) ws.send(bytes); e.preventDefault(); return false; };
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    // The board's whole Ctrl+Cmd+<key> shortcut family (CTRL_CMD_KEYS) —
    // swallow here so xterm doesn't emit a stray byte (e.g. forward-delete
    // \x1b[3~, or the Ctrl-U below) before the window handler acts. Checked
    // before the plain Cmd+⌫ clear-line chord since that one doesn't gate on Ctrl.
    if (e.metaKey && e.ctrlKey && CTRL_CMD_KEYS.has(e.key.toLowerCase())) { e.preventDefault(); return false; }
    if (e.key === 'Enter' && e.shiftKey && editingKeys.newline) return sendKey(editingKeys.newline, e);
    if (e.metaKey && !e.shiftKey && e.key === 'ArrowLeft' && editingKeys.wordLeft) return sendKey(editingKeys.wordLeft, e);
    if (e.metaKey && !e.shiftKey && e.key === 'ArrowRight' && editingKeys.wordRight) return sendKey(editingKeys.wordRight, e);
    if (e.metaKey && e.key === 'Backspace' && editingKeys.clearLine) return sendKey(editingKeys.clearLine, e);
    return true;
  });
  let lastCols = term.cols;
  let lastRows = term.rows;
  // Re-fit and push our size to the pty. `force` re-asserts even when the count is
  // unchanged: used on (re)attach so the open-time query-string size — computed
  // before layout/fonts fully settle, and never re-sent if the ResizeObserver's
  // initial fire beats the socket open — is corrected to the real terminal size.
  // Without force we skip no-op resizes, since a redundant tmux resize repaints.
  const syncSize = (force) => {
    try {
      fit.fit();
      if (force || term.cols !== lastCols || term.rows !== lastRows) {
        lastCols = term.cols;
        lastRows = term.rows;
        if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'resize', cols: term.cols, rows: term.rows }));
      }
    } catch {
      /* terminal disposed */
    }
  };
  // Assert our true size once the socket is open (so tmux's idea of our size
  // matches what xterm renders); the server forces a repaint after the resize.
  ws.onopen = () => syncSize(true);
  const ro = new ResizeObserver(() => syncSize(false));
  ro.observe(el);
  current = { term, ws, fit, ro, clickHandler, detachImagePaste, sessionId: s.sessionId, card: s.cardKey };
  // Selecting a session lands keyboard focus on the Claude input so the user can
  // type immediately — without this they'd have to click the terminal a second
  // time. The textarea focus listener above marks the session user-attended.
  term.focus();
}

// Close the detail panel + terminal and clear the selection, so the periodic
// graph refresh doesn't silently re-open the sidebar for the still-selected card.
function closePanel() {
  selectionBeforeView = null;
  selectedCard = null;
  closeTerminal();
  hideSidebar();
  if (currentView === 'grid') renderGrid();
}

// --- new session modal ---
const modal = document.getElementById('modal');
// Recency-ordered, de-duplicated recent folders for the dispatch dropdown. A
// custom dropdown (not <datalist>) so we can anchor it below the input and cap it.
let recentFolders = [];
// Folders the user dismissed from the recents list, per browser.
const HIDDEN_RECENTS_KEY = 'aw.hiddenRecentFolders';
function hiddenRecents() { try { return new Set(JSON.parse(localStorage.getItem(HIDDEN_RECENTS_KEY) || '[]')); } catch { return new Set(); } }
function hideRecentFolder(path) {
  const set = hiddenRecents(); set.add(path);
  try { localStorage.setItem(HIDDEN_RECENTS_KEY, JSON.stringify([...set])); } catch {}
  recentFolders = recentFolders.filter((p) => p !== path);
}
const additionalFolders = createAdditionalFolders({
  list: document.getElementById('m-add-dirs'), add: document.getElementById('m-add-dir'),
  send: dialogSend, recentFolders: () => recentFolders, onChange: syncScheduleGo,
});
let suggestIndex = -1;
// Filesystem completion for whatever is typed, answered by the 'browse-folders'
// control message. `fsProbed` is the exact input value the reply belongs to —
// the control socket doesn't serialize handlers, so a reply that lost the race
// with a later keystroke is dropped rather than rendered against the wrong text.
let fsFolders = [];
let fsProbed = null;
// Whether the list SHOULD be showing, which is not the same as whether it is —
// a render with nothing to show hides the box but leaves the intent standing, so
// the reply that arrives ~a keystroke later can open it. Reading the box's own
// `hidden` class instead is what made drilling into a picked folder dead-end:
// selection renders an empty list (the probe is still in flight), and the reply
// then saw a hidden box and declined to re-render.
let suggestWanted = false;
let cwdExists = null;   // null = no opinion yet / blank field
// Whether dispatch could mkdir -p the typed path (same tri-state as cwdExists, and
// only meaningful alongside `exists === false`). It's what separates "will be
// created" from a real refusal, so the two always arrive on the same reply and
// can't desync.
let cwdCreatable = null;
let browseTimer = null;
function requestFolderBrowse() {
  const raw = document.getElementById('m-cwd').value;
  if (raw === fsProbed) return;
  clearTimeout(browseTimer);
  browseTimer = setTimeout(() => dialogSend({ type: 'browse-folders', path: raw }), 90);
}
function onFolderBrowse(msg) {
  if (additionalFolders.onBrowse(msg)) return;
  if (msg.path !== document.getElementById('m-cwd').value) return; // stale keystroke
  fsProbed = msg.path;
  fsFolders = msg.entries || [];
  cwdExists = msg.exists;
  cwdCreatable = msg.creatable ?? null;
  renderCwdState();
  renderFolderSuggest();
}
// A folder that isn't there splits two ways. `dispatch` already mkdir -p's a typed
// cwd (_ensureCwd), so a creatable one is a perfectly good launch and only earns a
// hint — the hint IS the safeguard, since it's the only thing between a typo and a
// stray empty folder. One that can't be made (a file sits at that path, an
// unwritable parent, a relative path) would die in mkdir after the dialog closed,
// so that stays a refusal. Blank is fine (it falls back to proposedCwd), which is
// why `exists` is a tri-state and only `false` gets this far. Creatability is read
// as "only an explicit true unblocks": a reply that somehow carries no verdict
// falls back to refusing, which is the safe direction. A scratch path is exempt
// outright: the dialog proposes a fresh timestamped sessions dir that deliberately
// doesn't exist yet, so "missing" is the normal state for one.
function cwdGone() { return cwdExists === false && !isScratchDir(cwdField()); }
function cwdBlocked() { return cwdGone() && cwdCreatable !== true; }
function cwdWillCreate() { return cwdGone() && cwdCreatable === true; }
function renderCwdState() {
  const el = document.getElementById('m-cwd-msg');
  if (el) {
    const blocked = cwdBlocked();
    el.textContent = blocked ? "That folder can't be created — something else is at that path, or it's not writable."
      : cwdWillCreate() ? "That folder doesn't exist yet — it'll be created."
      : '';
    el.className = blocked ? 'worktree-msg error' : cwdWillCreate() ? 'worktree-msg hint' : 'worktree-msg hidden';
  }
  document.getElementById('m-cwd').classList.toggle('input-error', cwdBlocked());
  renderWorktreeState();
}
function refreshFolderList() {
  // Live sessions and history both, so a folder survives the session ending;
  // newest activity first so the most relevant folders lead.
  const items = [
    ...latestSessions.flatMap((s) => [s.cwd, ...(s.addDirs || [])].map((c) => ({ cwd: c, at: s.lastActivity || 0 }))),
    ...latestHistory.map((h) => ({ cwd: h.cwd, at: h.archivedAt || 0 })),
  ].filter((x) => x.cwd && !isScratchDir(x.cwd)).map((x) => ({ cwd: repoRoot(x.cwd), at: x.at }))
    // repoRoot can't fold a worktrees.noindex dir without its branch, and those
    // pile up (extensions mint one per run), crowding the real repo off the top.
    .filter((x) => !x.cwd.includes('/worktrees.noindex/'));
  items.sort((a, b) => b.at - a.at);
  const seen = new Set();
  recentFolders = [];
  const hidden = hiddenRecents();
  for (const { cwd } of items) if (!seen.has(cwd) && !hidden.has(cwd)) { seen.add(cwd); recentFolders.push(cwd); }
  if (!document.getElementById('folder-suggest')?.classList.contains('hidden')) renderFolderSuggest();
}
// The folder field's canonical value. Picking a folder from the dropdown leaves a
// trailing '/' behind (that's what makes the next keystroke list its children), so
// strip it here — an unnormalised cwd would break isScratchDir's equality test and
// reach dispatch/validate-worktree as a different string for the same folder.
function cwdField() { return document.getElementById('m-cwd').value.trim().replace(/(?!^)\/+$/, ''); }
function renderFolderSuggest() {
  const box = document.getElementById('folder-suggest');
  const input = document.getElementById('m-cwd');
  if (!box || !input) return;
  if (!suggestWanted) { closeSuggestBox(box); return; }
  const q = input.value.trim().toLowerCase();
  // Recents lead (a substring match, so a bare project name finds it wherever it
  // lives), then real sibling/child folders on disk so you can walk down a tree
  // you've never launched in. De-duplicated: a recent folder that's also on disk
  // right here shows once, as a recent.
  const recents = recentFolders.filter((p) => !q || p.toLowerCase().includes(q)).slice(0, 8);
  const seen = new Set(recents.map((p) => p.replace(/\/+$/, '')));
  const matches = [
    ...recents.map((p) => ({ path: p, recent: true })),
    ...fsFolders.filter((p) => !seen.has(p)).map((p) => ({ path: p, recent: false })),
  ].slice(0, 12);
  if (suggestIndex >= matches.length) suggestIndex = matches.length - 1;
  if (!matches.length) { closeSuggestBox(box); return; } // nothing yet — stays wanted
  box.innerHTML = matches
    .map((m, i) => `<div class="suggest-item${i === suggestIndex ? ' active' : ''}" data-path="${esc(m.path)}">${esc(m.path)}${m.recent ? '<span class="suggest-remove" title="Remove from recents (Shift+Delete)">✕</span><span class="suggest-tag">recent</span>' : ''}</div>`)
    .join('');
  box.classList.remove('hidden');
}
function closeSuggestBox(box) {
  if (box) { box.classList.add('hidden'); box.innerHTML = ''; }
}
// The user-intent close (blur, Escape, a pick that ends the interaction): unlike an
// empty render, this also drops the intent, so a late reply can't pop the list open.
function hideFolderSuggest() {
  suggestWanted = false;
  closeSuggestBox(document.getElementById('folder-suggest'));
  suggestIndex = -1;
}
// The most frequent cwd among a task's sessions (ties → most recently active),
// used to default the dialog's folder when targeting a task. '' if none.
// Collapse each cwd to its repo root first, so a task whose sessions ran in
// worktrees defaults to the repo (a valid dispatch target), never a worktree
// path — and worktrees of the same repo aggregate instead of splitting the vote.
function mostCommonCwd(sessions) { return mostCommonCwdPure(sessions, sessionsDir); }
// The picked deck's tasks: another deck's by their scoped ids.
function populateTaskSelect(selectedId) {
  const sel = document.getElementById('m-task');
  if (!sel) return;
  const tasks = dispatchDeck ? remoteBoard.tasks.filter((t) => t.deckId === dispatchDeck) : latestTasks.tasks;
  sel.innerHTML = ['<option value="">Unassigned (no task)</option>']
    .concat(tasks.filter((t) => !t.archivedAt).map((t) => `<option value="${esc(t.id)}">${esc(t.name)}</option>`))
    .join('');
  sel.value = selectedId && tasks.some((t) => t.id === selectedId && !t.archivedAt) ? selectedId : '';
}

// The deck picker, shown when launching or creating a schedule while the board
// has more than one deck. A deck that cannot be picked falls back to the board's own.
const deckPickerMode = () => modalMode === 'launch' || modalMode === 'schedule-create';
function syncDeckPicker() {
  const row = document.getElementById('m-deck-row');
  const sel = document.getElementById('m-deck');
  const show = deckPickerMode() && deckEntries.length > 1;
  row.classList.toggle('hidden', !show);
  if (!show) { sel.innerHTML = ''; delete sel.dataset.html; return; }
  const options = deckPickerOptions(boardDecks());
  const html = options.map((o) => `<option value="${esc(o.value)}"${o.disabled ? ' disabled' : ''}>${esc(o.label)}</option>`).join('');
  if (sel.dataset.html !== html) { sel.innerHTML = html; sel.dataset.html = html; }
  const want = options.find((o) => o.value === (dispatchDeck || ''));
  if (!want || want.disabled) dispatchDeck = null;
  sel.value = dispatchDeck || '';
}

// The runtimes the picked deck offers: the board's own (built-ins and its
// extensions'), or another deck's from its descriptor, each with its agents.
const OWN_RUNTIME_OPTIONS = [...document.getElementById('m-runtime').options].map((o) => ({ value: o.value, label: o.textContent }));
function syncDispatchRuntimes() {
  const rt = document.getElementById('m-runtime');
  const was = rt.value;
  rt.innerHTML = '';
  const add = (value, label) => {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    rt.appendChild(opt);
  };
  if (dispatchDeck) {
    for (const r of deckRuntimes(remoteDecks.entryFor(dispatchDeck)?.descriptor)) add(r.id, r.label);
  } else {
    for (const o of OWN_RUNTIME_OPTIONS) add(o.value, o.label);
    syncExtRuntimeOptions();
  }
  applyRuntimeOffer();
  rt.value = [...rt.options].some((o) => o.value === was && !o.disabled) ? was : firstOpenRuntime();
}

// The deck's own word on each runtime (graph.runtimeOffer, or another deck's
// descriptor): one it doesn't offer is hidden, and one it offers but can't launch
// on (a location runtime beside one on its own machine) is disabled with the
// reason shown under the select. The server refuses both either way.
function applyRuntimeOffer() {
  const rt = document.getElementById('m-runtime');
  const offer = dispatchDeck ? deckRuntimes(remoteDecks.entryFor(dispatchDeck)?.descriptor) : ownRuntimeOffer;
  const reasons = [];
  for (const opt of rt.options) {
    const found = offer.find((r) => r.id === opt.value);
    opt.dataset.location = String(Boolean(found?.location));
    const reason = found?.unavailable || '';
    const base = opt.dataset.label || opt.textContent.replace(/ — unavailable$/, '');
    opt.dataset.label = base;
    const notOffered = Boolean(reason) && !found?.location;
    opt.hidden = notOffered;
    if (reason) opt.dataset.unavailable = reason; else delete opt.dataset.unavailable;
    opt.title = reason;
    opt.textContent = reason && !notOffered ? `${base} — unavailable` : base;
    if (reason && !notOffered) reasons.push(reason);
  }
  const note = document.getElementById('m-runtime-note');
  if (note) {
    note.textContent = reasons.join(' ');
    note.classList.toggle('hidden', !reasons.length);
  }
}

function firstOpenRuntime() {
  const rt = document.getElementById('m-runtime');
  return [...rt.options].find((o) => !o.disabled && !o.dataset.unavailable)?.value || '';
}

// Moves the open dialog onto another deck (or back to the board's own): its
// tasks, folder, runtimes and agents become that deck's.
function setDispatchDeck(deckId) {
  const next = deckId || null;
  if (next === dispatchDeck) return;
  dispatchDeck = next;
  if (intentImages.names().length || intentImages.busy() || intentImages.failed()) { intentImages.reset(); toast('Attachments are kept by one deck: paste them again for this one.', false, { snooze: false }); }
  populateTaskSelect(null);
  if (scheduleMode()) populateTargetSelect(null);
  syncDispatchRuntimes();
  populateModelSelect();
  setDispatchCwdDefaults();
  syncRuntimeToggle();
  fsFolders = []; fsProbed = null; cwdExists = null; cwdCreatable = null; renderCwdState();
  syncWorktreeFields();
  requestFolderBrowse();
  syncDispatchExtFields();
  syncScheduleGo();
  refreshDispatchDeckAgents();
}
// A deck that comes or goes while the dialog is open updates the picker; one
// that can no longer be picked hands the dialog back to the board's own deck.
function refreshDeckPicker() {
  if (modal.classList.contains('hidden') || !deckPickerMode()) return;
  const was = dispatchDeck;
  syncDeckPicker();
  if (was === dispatchDeck) return;
  dispatchDeck = was;
  setDispatchDeck(null);
}
document.getElementById('m-deck').addEventListener('change', (e) => setDispatchDeck(e.target.value));

// The calls the open dialog makes while filling itself in (folder completion,
// worktree checks, staged images) go to the deck it launches on.
function dialogSend(frame) {
  return send(dispatchDeck ? { ...frame, deck: dispatchDeck } : frame);
}
function setDispatchPending(p) { wtPending = p; renderWorktreeState(); }

// Message + Launch-gating for a classified worktree target (see classifyWorktreeTarget
// server-side). `warn` is informational (Launch stays enabled — reading it is the
// confirmation); `error` blocks Launch. `new`/unknown → no message.
function worktreeStatusMsg(v) {
  const b = document.getElementById('m-wt-branch').value.trim();
  switch (v.status) {
    case 'existing-branch':
      return { cls: 'warn', text: `Branch \`${b}\` already exists — it'll be checked out into a new worktree.` };
    case 'adopt':
      return { cls: 'warn', text: `A worktree for \`${b}\` already exists at ${v.conflictPath} — the session will start in it.` };
    case 'branch-in-use':
      return { cls: 'error', blocks: true, text: `Branch \`${b}\` is already checked out at ${v.conflictPath} — pick a different branch.` };
    case 'folder-blocked':
      return { cls: 'error', blocks: true, text: `${v.folderPath} already exists and isn't an adoptable worktree — pick a different branch or folder.` };
    default:
      return null;
  }
}

// Single source of truth for the worktree controls + Launch button, given the
// current cwd and the latest validation. States:
//  - scratch/blank cwd: worktree N/A → tickbox disabled+off, fields disabled,
//    accent hint. A normal session is fine here, so Launch stays enabled.
//  - real folder, not a git repo, toggle ON: can't make the worktree the user
//    asked for → fields disabled, red error, Launch DISABLED. Untick (tickbox
//    stays enabled) to launch a normal session, or pick a repo.
//  - real git repo: everything enabled.
function renderWorktreeState() {
  const box = document.getElementById('m-worktree');
  const cwd = cwdField();
  const scratch = !cwd || isScratchDir(cwd);
  const nonGit = !scratch && box.checked && wtValidation && wtValidation.ok === false;

  // Scratch/blank: a worktree is impossible, so hide the checkbox entirely and
  // let the message carry the explanation under the "Worktree" title.
  document.getElementById('m-worktree-row').classList.toggle('hidden', scratch);
  box.disabled = scratch;
  if (scratch) box.checked = false;

  // Fields are shown (slide in) only when worktree mode is usable: ticked, real
  // git repo. Otherwise they slide away and the message explains why.
  const fieldsActive = box.checked && !scratch && !nonGit;
  document.getElementById('m-worktree-fields-wrap').classList.toggle('open', fieldsActive);
  document.getElementById('m-wt-branch').disabled = !fieldsActive;
  document.getElementById('m-wt-folder').disabled = !fieldsActive;

  const inWorktree = box.checked && wtValidation && wtValidation.ok && wtValidation.inWorktree;
  // The target branch (typed or auto-derived from intent) may already exist /
  // already have a worktree. The server classifies it; we surface it live —
  // including for the untouched auto-derived default, so reusing an existing
  // worktree by leaving the fields alone still warns instead of silently
  // bumping to a new one.
  const wt = (box.checked && !scratch && !nonGit && wtValidation && wtValidation.ok) ? worktreeStatusMsg(wtValidation) : null;
  const msgEl = document.getElementById('m-worktree-msg');
  if (scratch) {
    msgEl.textContent = 'Not available for scratch sessions — set a git project folder above to use a worktree.';
    msgEl.className = 'worktree-msg hint';
  } else if (nonGit) {
    msgEl.textContent = `${wtValidation.reason} — untick to launch here without a worktree, or pick a folder that's a git repo.`;
    msgEl.className = 'worktree-msg error';
  } else if (wt) {
    msgEl.textContent = wt.text;
    msgEl.className = `worktree-msg ${wt.cls}`;
  } else if (inWorktree) {
    // Legal, but the new worktree branches off the main checkout, not this one.
    msgEl.textContent = 'This folder is itself a worktree — the new one will branch from the main checkout, not this worktree.';
    msgEl.className = 'worktree-msg hint';
  } else {
    msgEl.className = 'worktree-msg hidden';
  }

  // Launch is blocked while a worktree is being created, when one is requested but
  // impossible (non-git), or when the target can't be made (branch busy elsewhere,
  // folder occupied) — i.e. the session can't be created as asked.
  const go = document.getElementById('m-go');
  // In schedule mode the worktree validation is advisory (the authoritative
  // create+classify happens at fire time), so Save is gated only by the picker.
  if (scheduleMode()) { syncScheduleGo(); return; }
  go.disabled = wtPending || nonGit || cwdBlocked() || Boolean(wt && wt.blocks) || noDispatchAgent();
  go.textContent = wtPending ? 'Creating…' : 'Launch';
}

// Toggle/blank logic + kick a server validation when on with a real cwd.
function syncWorktreeFields() {
  const cwd = cwdField();
  if (cwd !== wtLastCwd) { wtValidation = null; wtLastCwd = cwd; } // cwd changed → revalidate
  renderWorktreeState();
  refreshWorktreeDefaults();
  validateWorktree();
}

// Branch default from intent; folder default from branch — unless user-edited.
function refreshWorktreeDefaults() {
  const branchEl = document.getElementById('m-wt-branch');
  const folderEl = document.getElementById('m-wt-folder');
  if (!wtBranchEdited) branchEl.value = wtSlug(document.getElementById('m-intent').value);
  if (!wtFolderEdited) {
    const branch = branchEl.value || 'work';
    if (wtValidation && wtValidation.ok && wtValidation.repoRoot) {
      // Full path: in the repo's sibling worktrees.noindex folder by default, but
      // the user can edit it to place the worktree anywhere.
      const parent = wtValidation.repoRoot.replace(/\/[^/]*$/, '');
      folderEl.value = `${parent}/worktrees.noindex/${wtValidation.repoName}-${branch}`;
    } else {
      // Before validation lands we don't know the repo root — show a bare name.
      const repo = (cwdField() || proposedCwd || '').replace(/\/+$/, '').split('/').pop() || 'repo';
      folderEl.value = `worktrees.noindex/${repo}-${branch}`;
    }
  }
}

function validateWorktree() {
  const cwd = cwdField();
  const box = document.getElementById('m-worktree');
  if (!box.checked || !cwd || isScratchDir(cwd)) return; // only need git-ness when worktree is on for a real folder
  // Always classify the real target — refreshWorktreeDefaults() keeps the branch
  // field current with the auto-derived slug even when untouched, so this
  // catches existing-branch / adopt / blocked targets whether typed or auto-derived.
  const branch = document.getElementById('m-wt-branch').value.trim();
  dialogSend({ type: 'validate-worktree', cwd, branch });
}

function onWorktreeValidation(msg) {
  wtValidation = msg;
  renderWorktreeState();
  refreshWorktreeDefaults();
}

// Mode selection (Standard vs Workflow), driven by the two mode cards. In workflow
// mode the "intent" is really an issue, and the session always runs in an auto
// worktree created server-side — so relabel the field, swap the manual worktree
// controls for a one-line confirmation (they'd be a misleading no-op), and echo the
// mode on the Launch button. The worktree is sent directly from submitDispatch,
// never via the m-worktree checkbox. A review session (reviewMode) hides both the
// worktree box (it must share the source's dir to see uncommitted WIP, so a fresh
// worktree would defeat it) and the Standard/Workflow selector (a review is always
// Standard).
function syncWorkflow() {
  const on = dispatchMode === 'workflow';
  const presentation = dispatchModePresentation(dispatchMode);
  document.getElementById('m-mode-standard').classList.toggle('selected', presentation.standardPressed);
  document.getElementById('m-mode-workflow').classList.toggle('selected', presentation.workflowPressed);
  document.getElementById('m-mode-standard').setAttribute('aria-pressed', String(presentation.standardPressed));
  document.getElementById('m-mode-workflow').setAttribute('aria-pressed', String(presentation.workflowPressed));
  document.getElementById('m-intent-label').textContent = presentation.intentLabel;
  document.getElementById('m-intent').placeholder = presentation.intentPlaceholder;
  document.getElementById('m-mode-cards').classList.toggle('hidden', reviewMode);
  document.querySelector('.worktree-box').classList.toggle('hidden', on || reviewMode);
  document.getElementById('m-wf-worktree-note').classList.toggle('hidden', !on);
  document.getElementById('m-wf-auto-merge-row').classList.toggle('hidden', !on);
  const go = document.getElementById('m-go');
  // Schedule mode owns the Save label (see syncScheduleGo); only set the launch
  // labels here. The violet wf tint applies in both (a scheduled workflow run).
  if (!scheduleMode()) go.textContent = presentation.launchLabel;
  go.classList.toggle('wf', on);
  syncRuntimeToggle();
  // Standard <-> workflow changes which core fields are meaningful, so a
  // contribution gets to redraw (and re-veto) for it.
  syncDispatchExtFields();
}
function setDispatchMode(mode) { dispatchMode = mode; syncWorkflow(); }

// The runtime picker defaults to Local (host), which takes every agent. Each other
// runtime says which agents it runs: an extension's from its manifest `agents`
// (graph.extensions[].runtimes, ['claude'] when left out), a built-in's as
// Claude-only (devcontainer's status/cost hooks read Claude paths). For an agent
// a runtime doesn't list, disable its <option> and snap the value back to local —
// a stale selection must not survive an agent swap. Workflow runs ARE supported
// (the issue-to-pr skill dir is copied into the container). The loop reads
// rt.options at call time, so it covers the built-ins in index.html and the
// options syncExtRuntimeOptions appends alike. The server enforces the same rule
// (runtimeAgentError), so this is the dialog's courtesy, not the guard. On
// another deck it runs the other way: the picked runtime decides the agents
// offered (dispatchAgentList), from what that deck says it has installed.
function runtimeAllowsAgent(opt, agent) {
  if (!opt || opt.value === 'local' || dispatchDeck) return true;
  const agents = opt.dataset.ext
    ? latestExtensions.find((e) => e.id === opt.dataset.ext)?.runtimes?.find((r) => r?.id === opt.value)?.agents
    : null;
  return (Array.isArray(agents) ? agents : ['claude']).includes(agent);
}

function syncRuntimeToggle() {
  const sel = document.getElementById('m-model');
  const agent = sel.options[sel.selectedIndex]?.dataset.agent ?? 'claude';
  const rt = document.getElementById('m-runtime');
  for (const opt of rt.options) opt.disabled = Boolean(opt.dataset.unavailable) || !runtimeAllowsAgent(opt, agent);
  const cur = rt.options[rt.selectedIndex];
  if (cur && cur.disabled) rt.value = firstOpenRuntime();
  const foldersEnabled = rt.value === 'local';
  additionalFolders.setEnabled(foldersEnabled);
  document.getElementById('m-add-dirs-note').classList.toggle('hidden', foldersEnabled);
  const remote = selectedRuntimeHasLocation();
  document.getElementById('m-folder-row').classList.toggle('hidden', remote);
  if (remote) document.getElementById('m-worktree').checked = false;
  syncCodexPolicyRow(agent);
}

// A remote session starts in the working directory provided by its runtime.
function selectedRuntimeHasLocation() {
  const rt = document.getElementById('m-runtime');
  const opt = rt?.options[rt.selectedIndex];
  if (opt?.dataset.location === 'true') return true;
  return Boolean(opt) && runtimeHasLocation(latestExtensions, opt.dataset.ext, opt.value);
}

// Whether this provider takes the Codex sandbox/approval policy (its adapter's
// launch.codexPolicy, carried as controls.codexPolicy).
function takesCodexPolicy(agent) {
  return providerMetadataFor(agent).controls?.codexPolicy === true;
}

// The Codex sandbox/approval controls show only for a draft whose provider takes
// them. Switching TO one prefills them from Settings as they are now; re-syncs
// while the draft stays on one keep what was picked.
function syncCodexPolicyRow(agent) {
  const row = document.getElementById('m-codex-policy-row');
  if (!row) return;
  const codex = takesCodexPolicy(agent);
  row.classList.toggle('hidden', !codex);
  if (codex && !codexPolicyDraftWasCodex) fillCodexPolicyControls(row, codexPolicyDefaults);
  codexPolicyDraftWasCodex = codex;
}

// Extension-contributed runtimes (manifest `runtimes`, carried per extension
// as graph.extensions[].runtimes [{id, label}]) join the two built-in options
// in #m-runtime, tagged data-ext so they — and only they — are ever removed
// again. Only an enabled, unquarantined extension offers its runtimes; the
// server carries `runtimes: []` for a quarantined one, but `enabled` is ours to
// check. Reconciled in place rather than rebuilt, because this runs on every
// graph tick and an open modal's selection must survive it. A selection whose
// provider has gone falls back to local — the server would refuse it anyway.
function syncExtRuntimeOptions() {
  const rt = document.getElementById('m-runtime');
  if (!rt || dispatchDeck) return;
  const want = new Map(); // runtime id -> { extId, label }; the first provider wins
  for (const e of latestExtensions) {
    if (!e.enabled || e.quarantine || !Array.isArray(e.runtimes)) continue;
    for (const r of e.runtimes) {
      if (typeof r?.id === 'string' && r.id && !want.has(r.id)) want.set(r.id, { extId: e.id, label: String(r.label || r.id) });
    }
  }
  const selected = rt.value;
  let changed = false;
  for (const opt of [...rt.options]) {
    if (!opt.dataset.ext) continue;
    const w = want.get(opt.value);
    if (w && w.extId === opt.dataset.ext) {
      if (opt.dataset.label !== w.label) { opt.textContent = w.label; opt.dataset.label = w.label; }
      want.delete(opt.value);
    } else { opt.remove(); changed = true; }
  }
  for (const [id, { extId, label }] of want) {
    // Never shadow an option already there (a built-in of the same id).
    if ([...rt.options].some((o) => o.value === id)) continue;
    const opt = document.createElement('option');
    opt.value = id;
    opt.dataset.ext = extId;
    opt.textContent = label; // third-party string: text, never markup
    opt.dataset.label = label;
    rt.appendChild(opt);
    changed = true;
  }
  applyRuntimeOffer();
  if (!changed) return;
  rt.value = [...rt.options].some((o) => o.value === selected) ? selected : firstOpenRuntime();
  // A freshly appended option starts enabled; re-gate it for a non-Claude agent.
  syncRuntimeToggle();
}

// #modal is reused for three jobs (modalMode): launching now, creating a schedule,
// editing one. scheduleMode() gates every divergence; the dispatch fields are read
// identically in all three so a scheduled dispatch is byte-for-byte a manual one.
function scheduleMode() { return modalMode === 'schedule-create' || modalMode === 'schedule-edit'; }

// Refresh the modal's chrome (title, When section, primary button) for modalMode.
function syncModalChrome() {
  // Sub-agent detail is a read-only reuse of #modal (a new modalMode): hide every
  // launch/schedule field + the primary action, show only the detail block.
  const isSub = modalMode === 'subagent';
  document.getElementById('m-subagent').classList.toggle('hidden', !isSub);
  document.getElementById('m-dispatch-fields').classList.toggle('hidden', isSub);
  document.getElementById('m-session-fields').classList.add('hidden');
  document.getElementById('m-go').classList.toggle('hidden', isSub);
  document.getElementById('m-minimize').classList.toggle('hidden', isSub);
  document.getElementById('m-quick-launch')?.classList.toggle('hidden', isSub);
  if (isSub) { document.getElementById('m-when').classList.add('hidden'); return; }
  const sched = scheduleMode();
  document.getElementById('m-intent-paste').hidden = sched;
  syncQuickLaunch();
  document.getElementById('m-when').classList.toggle('hidden', !sched);
  document.getElementById('m-title').textContent = modalMode === 'schedule-edit'
    ? 'Edit schedule' : modalMode === 'schedule-create' ? 'Schedule a session' : 'Dispatch a new session';
  // Launch mode is always a dispatch (no action selector, dispatch fields visible).
  if (!sched) {
    document.getElementById('m-dispatch-fields').classList.remove('hidden');
    document.getElementById('m-task-fields').classList.remove('hidden');
    document.getElementById('m-session-fields').classList.add('hidden');
    return;
  }
  syncWhenRows();
  syncScheduleAction();
}

// Show the dispatch fields or the existing-session fields for the selected action.
// The message is now always optional (one field, no per-kind relabelling — the
// server resumes-or-messages by liveness at fire time). Re-runs Save validity.
// Schedule mode only.
function syncScheduleAction() {
  const isDispatch = scheduleAction === 'dispatch';
  document.getElementById('m-task-fields').classList.toggle('hidden', !isDispatch);
  document.getElementById('m-session-fields').classList.toggle('hidden', isDispatch);
  document.querySelectorAll('#m-sch-action .sched-action-btn').forEach((b) => {
    const on = b.dataset.action === scheduleAction;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  syncScheduleGo();
}

function setScheduleAction(kind) {
  scheduleAction = kind;
  syncScheduleAction();
}

// Fill the target-session dropdown from the board, annotating each with its current
// state (running / dormant) so the picker is informative — the server branches by
// liveness at fire time (resume if dormant, message into the pane if live).
function populateTargetSelect(selectedId) {
  const sel = document.getElementById('m-sch-target');
  const sessions = sessionsOnDeck(latestSessions, dispatchDeck, boardDeckId).sort((a, b) => (a.label || '').localeCompare(b.label || ''));
  sel.innerHTML = sessions.length
    ? sessions.map((s) => `<option value="${esc(s.sessionId)}">${esc(s.label || s.sessionId)} · ${s.managed ? 'running' : 'dormant'}</option>`).join('')
    : '<option value="">No sessions on the board</option>';
  if (selectedId && sessions.some((s) => s.sessionId === selectedId)) sel.value = selectedId;
}

// The friendly picker's three cadences swap which inputs show; Save is gated on
// whenValid. Re-rendered on every picker change.
function syncWhenRows() {
  const cadence = document.getElementById('m-sch-cadence').value;
  document.getElementById('m-sch-at-row').classList.toggle('hidden', cadence !== 'once');
  document.getElementById('m-sch-time-row').classList.toggle('hidden', cadence === 'once');
  document.getElementById('m-sch-weekdays-row').classList.toggle('hidden', cadence !== 'daily');
  document.getElementById('m-sch-days-row').classList.toggle('hidden', cadence !== 'weekly');
  syncScheduleGo();
}
function syncScheduleGo() {
  if (!scheduleMode()) return;
  const go = document.getElementById('m-go');
  go.textContent = 'Save schedule';
  go.disabled = !(whenValid(readPicker(), Date.now()) && scheduleActionValid()) || (scheduleAction === 'dispatch' && noDispatchAgent());
}
function scheduleActionValid() {
  if (scheduleAction === 'dispatch') return !additionalFolders.invalid();
  return Boolean(document.getElementById('m-sch-target').value);
}
// Build the schedule's action payload from the form for the selected kind. Dispatch
// reuses readDispatchFields verbatim (so a scheduled dispatch is byte-for-byte a
// manual one); the session action carries the target + optional message text.
function readScheduleAction() {
  if (scheduleAction === 'dispatch') return { kind: 'dispatch', dispatch: readDispatchFields() };
  return {
    kind: 'session',
    sessionId: document.getElementById('m-sch-target').value,
    message: document.getElementById('m-sch-message').value.trim(),
    ...(document.getElementById('m-sch-focus').checked ? { focus: true } : {}),
  };
}
function readPicker() {
  return {
    cadence: document.getElementById('m-sch-cadence').value,
    at: document.getElementById('m-sch-at').value,
    time: document.getElementById('m-sch-time').value,
    weekdaysOnly: document.getElementById('m-sch-weekdays').checked,
    days: [...document.querySelectorAll('#m-sch-days .day-toggle.on')].map((b) => Number(b.dataset.day)),
  };
}
function fillPicker(p) {
  document.getElementById('m-sch-cadence').value = p.cadence;
  document.getElementById('m-sch-at').value = p.at || '';
  document.getElementById('m-sch-time').value = p.time || '09:00';
  document.getElementById('m-sch-weekdays').checked = Boolean(p.weekdaysOnly);
  document.querySelectorAll('#m-sch-days .day-toggle').forEach((b) => {
    const on = p.days.includes(Number(b.dataset.day));
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
}

// The dispatch payload, read EXACTLY as submitDispatch reads it, so a scheduled
// dispatch and a manual one carry the same fields (runDispatch is the shared body).
//
// Split in two on purpose. `readCoreDispatchFields` is the CORE half — the form
// as the board itself reads it — and `readDispatchFields` is that plus the
// `dispatch.field` extension merge. The split is not cosmetic: a contribution's
// ctx carries `draft`, which must be the core read, or building a ctx would
// re-enter every contribution's `fields()`, which builds a ctx, which…
function readCoreDispatchFields() {
  const sel = document.getElementById('m-model');
  const model = sel.value.trim();
  const wfOn = dispatchMode === 'workflow';
  const agent = sel.options[sel.selectedIndex]?.dataset.agent ?? 'claude';
  // !reviewMode makes the "a review never creates a worktree" invariant explicit
  // (the box is also hidden+unchecked in review mode, but don't rely on that alone).
  const wtOn = !wfOn && !reviewMode && document.getElementById('m-worktree').checked && !document.getElementById('m-worktree').disabled;
  // Runtime picker; Local is the default and sent as undefined (the server stores
  // only non-local). A runtime that doesn't list the agent resolves to local
  // regardless of a stale selection (see syncRuntimeToggle) — a dispatch safety net.
  const rtSel = document.getElementById('m-runtime');
  const runtime = runtimeAllowsAgent(rtSel.options[rtSel.selectedIndex], agent) ? rtSel.value : 'local';
  const remote = runtime !== 'local' && selectedRuntimeHasLocation();
  return {
    cwd: remote ? undefined : cwdField() || proposedCwd,
    addDirs: remote ? [] : additionalFolders.values(),
    intent: document.getElementById('m-intent').value.trim(),
    model: model || undefined,
    effort: document.getElementById('m-effort').value || undefined,
    autoCompactTokens,
    agent,
    taskId: document.getElementById('m-task').value || undefined,
    workflow: wfOn || undefined,
    autoMergeOnPass: wfOn && document.getElementById('m-wf-auto-merge').checked || undefined,
    worktree: (wfOn || (wtOn && !remote)) || undefined,
    worktreeBranch: wtOn ? document.getElementById('m-wt-branch').value.trim() : undefined,
    worktreeFolderName: wtOn && wtFolderEdited ? document.getElementById('m-wt-folder').value.trim() : undefined,
    // Standard mode never auto-bumps on collision — the classify-and-warn/block
    // flow above handles it, letting the user see and fix a conflict. Only
    // Workflow (fleet) mode forces auto, since each run needs a guaranteed-fresh,
    // isolated checkout.
    worktreeAuto: wfOn,
    parentSession: parentSessionId || undefined,
    runtime: runtime !== 'local' ? runtime : undefined,
    codexPolicy: takesCodexPolicy(agent) ? readCodexPolicyControls(document.getElementById('m-codex-policy-row')) : undefined,
  };
}

// Core + the extension merge. Because it sits in the ONE shared read,
// submitDispatch, readScheduleAction (scheduled dispatch) and the ⌘1–⌘3
// quickLaunch path all get it for free — the same shared read that already
// makes a scheduled dispatch byte-for-byte a manual one.
function readDispatchFields() {
  const core = readCoreDispatchFields();
  return { ...core, ...slots.dispatchFields(dispatchFieldCtx(core)) };
}

// What a `dispatch.field` contribution is handed as its `update`/merge context.
// `draft` is the CORE read — never the merged one, or building a ctx would
// re-enter every contribution's fields(). The agent list is a snapshot rather
// than a live handle onto board state.
function dispatchFieldCtx(core = readCoreDispatchFields()) {
  return {
    mode: scheduleMode() ? 'schedule' : 'launch',
    draft: core,
    agents: availableAgents,
  };
}

// Which core row each hideable dispatch field lives in (index.html): quickLaunch,
// model, effort, autoCompactTokens, runtime and worktree. `quickLaunch`'s row is
// an outer wrapper round #m-quick-launch, which syncQuickLaunch hides itself in
// schedule mode. Growing DISPATCH_FIELDS
// server-side means adding a row id here and a wrapper there. `worktree`'s row
// is an OUTER wrapper round .worktree-box, because syncWorkflow already toggles
// the box's own `hidden` for workflow/review mode — the veto and that toggle
// each own one element and never undo each other.
const DISPATCH_FIELD_ROWS = {
  quickLaunch: 'm-quick-launch-row',
  model: 'm-model-row',
  effort: 'm-effort-row',
  autoCompactTokens: 'm-auto-compact-row',
  runtime: 'm-runtime-row',
  worktree: 'm-worktree-box-row',
};

// The last veto applied — read by the dispatch.quickLaunch binding, so hiding
// `quickLaunch` also hands ⌘1–⌘3 to extension bindings.
let vetoedDispatchFields = new Set();
function dispatchFieldHidden(name) { return vetoedDispatchFields.has(name); }

// Recomputed WHOLE every call, never incrementally: that is what lifts the veto
// of a contribution slots.js has thrown out, and what clears everything in the
// subagent case where there are no hosts at all.
//
// The veto is PRESENTATION ONLY. A hidden #m-effort still holds its value and
// readCoreDispatchFields still reads it into `effort`; an extension that hides
// a core field is expected to write that key back through fields(), and if it
// does not the payload carries whatever the hidden control last held.
//
// `ctx` is syncDispatchExtFields' own, so a function `hides` sees the same core
// draft `update` just did. It is null in subagent mode, where every
// contribution has just been torn down and so no `hides` is ever called.
function applyDispatchFieldVeto(ctx) {
  const hidden = new Set(slots.hiddenDispatchFields(ctx));
  vetoedDispatchFields = hidden;
  for (const [name, id] of Object.entries(DISPATCH_FIELD_ROWS)) {
    document.getElementById(id)?.classList.toggle('hidden', hidden.has(name));
  }
}

// Reconcile the dispatch modal's three anchor hosts against the registered
// `dispatch.field` contributions. The ctx rides in the `session` position
// because that is what sync() hands `update` as its second argument —
// update(el, ctx, graph) — so do not "fix" the name.
//
// In `subagent` modalMode the host list is EMPTY, so every contribution tears
// down by omission (slots' own rule) rather than sitting invisible inside a
// hidden block, and the veto below then clears naturally.
//
// Deliberately NOT on the graph tick, unlike `view`: these hosts exist only
// while the modal is open and a human is driving it, so the call sites are
// openModal, the #m-model and #m-runtime change listeners, syncWorkflow and
// syncClientExtensions.
function syncDispatchExtFields() {
  const ctx = modalMode === 'subagent' ? null : dispatchFieldCtx();
  const entries = ctx === null ? [] : [...document.querySelectorAll('.ext-dispatch-slot')]
    .map((host) => ({ host, at: host.dataset.at, session: ctx }));
  // The graph only carries `history` on ticks where it changed (server/deck/state.js),
  // so hand contributions the cached copy rather than whatever the last tick had.
  slots.syncHosts('dispatch.field', entries, extApi, latestGraph && { ...latestGraph, history: latestHistory });
  applyDispatchFieldVeto(ctx);
  dispatchModelPicker?.sync();
}

// The per-open lifecycle call (slots.openDispatchFields): once per openModal,
// after every core field is reset and the anchors are synced, before the modal
// is shown. `saved` is the saved dispatch's whole `ext` bag when editing a
// schedule — slots narrows it to each extension's own slice. The veto is re-run
// because a throwing `open` removes its contribution, and that must lift
// whatever it was hiding.
function openDispatchExtFields(saved) {
  const ctx = { ...dispatchFieldCtx(), editing: modalMode === 'schedule-edit' };
  slots.openDispatchFields(ctx, saved);
  applyDispatchFieldVeto(ctx);
  dispatchModelPicker?.sync();
}

// One opener for all three modalModes. `schedule` (when editing) pre-fills every
// field from the saved dispatch + picker; otherwise the form defaults as for a
// launch, with the cwd defaulted from the target task's sessions.
function openModal({ mode, taskId = null, schedule = null, keepImages = [] }) {
  hideMinimizedCard();
  modalMode = mode;
  editingScheduleId = schedule?.id || null;
  // The action kind (and its dispatch bag) come off schedule.action; a launch is
  // always a dispatch. A legacy schedule with a bare top-level dispatch still works.
  const action = schedule?.action || (schedule?.dispatch ? { kind: 'dispatch', dispatch: schedule.dispatch } : null);
  scheduleAction = action?.kind || 'dispatch';
  const d = (action?.kind === 'dispatch' ? action.dispatch : null) || {};
  document.getElementById('m-sch-focus').checked = action?.kind === 'session' && action.focus === true;
  document.getElementById('m-sch-message').value = action && action.kind !== 'dispatch' ? (action.message || '') : '';
  const wantTask = typeof taskId === 'string' ? taskId : (d.taskId || null);
  dispatchDeck = mode === 'launch' && isRemoteTask(wantTask) ? findTask(wantTask).deckId : null;
  syncDeckPicker();
  refreshDispatchDeckAgents();
  populateTargetSelect(action?.sessionId);
  populateTaskSelect(wantTask);
  dispatchMode = d.workflow ? 'workflow' : 'standard'; // never sticky otherwise
  setDispatchCwdDefaults();
  if (schedule) document.getElementById('m-cwd').value = d.cwd || '';
  additionalFolders.reset(d.addDirs || []);
  document.getElementById('m-intent').value = d.intent || '';
  // Images an openDispatch is about to adopt keep their previews through the reset.
  intentImages.reset({ keep: keepImages });
  autoCompactTokens = d.autoCompactTokens;
  if (modelSelectDeck !== dispatchDeck) populateModelSelect();
  applyDispatchPick(schedule ? d : undefined);
  autoCompactAgent = document.getElementById('m-model').options[document.getElementById('m-model').selectedIndex]?.dataset.agent ?? 'claude';
  // A scheduled worktree restores the checkbox; workflow mode drives its own.
  document.getElementById('m-worktree').checked = Boolean(d.worktree) && !d.workflow;
  // Restore the saved runtime, or for a new session the Default runtime setting;
  // syncWorkflow→syncRuntimeToggle re-gates by agent. The extension options go
  // in first so an extension runtime can be selected; one whose extension is now
  // off or gone matches no option (the select reads back '') and falls back to local.
  syncDispatchRuntimes();
  const rtSel = document.getElementById('m-runtime');
  const wantRuntime = (schedule ? d.runtime : defaultRuntime) || 'local';
  rtSel.value = wantRuntime;
  if (rtSel.value !== wantRuntime || rtSel.options[rtSel.selectedIndex]?.disabled) rtSel.value = firstOpenRuntime();
  if (dispatchDeck) populateModelSelect();
  document.getElementById('m-wf-auto-merge').checked = Boolean(d.autoMergeOnPass);
  // A saved schedule restores its Codex pick; a new draft starts from Settings.
  // Marked as already-Codex so the syncs below do not refill over a schedule's.
  fillCodexPolicyControls(document.getElementById('m-codex-policy-row'), schedule && d.codexPolicy ? d.codexPolicy : codexPolicyDefaults);
  codexPolicyDraftWasCodex = takesCodexPolicy(autoCompactAgent);
  document.getElementById('m-advanced-options').open = false;
  dispatchModelPicker?.reset();
  populateEffortSelect();
  if (schedule) {
    const effort = document.getElementById('m-effort');
    effort.value = [...effort.options].some((o) => o.value === (d.effort || '')) ? (d.effort || '') : '';
    effortEdited = Boolean(d.effort);
  }
  wtBranchEdited = false; wtFolderEdited = false; wtValidation = null; wtLastCwd = null; wtPending = false;
  // A reopened dialog must not inherit the last folder's verdict — the field it
  // belonged to may have been refilled from a different task.
  fsFolders = []; fsProbed = null; cwdExists = null; cwdCreatable = null; suggestWanted = false; renderCwdState();
  reviewMode = false;
  parentSessionId = null;
  document.getElementById('m-sch-name').value = schedule?.name || '';
  fillPicker(schedule ? parseWhen(schedule.when) : defaultPicker());
  syncModalChrome();
  syncWorkflow();
  syncAutoCompactPresets();
  // syncWorkflow() above has already synced once, but the form was not yet in
  // its final shape then (syncAutoCompactPresets, syncWorktreeFields and
  // modalMode's chrome all still to settle) — and the double call is harmless:
  // mount is idempotent per host element and the veto recompute is whole.
  syncDispatchExtFields();
  setDispatchPending(false);
  syncWorktreeFields();
  requestFolderBrowse();
  suggestIndex = -1;
  // Last, so a contribution's open() sees the form exactly as it will be shown.
  openDispatchExtFields(d.ext);
  modal.classList.remove('hidden');
  (scheduleMode() ? document.getElementById('m-sch-name') : document.getElementById('m-intent')).focus();
}
// Default the repo to the task's dominant cwd. Live sessions win; if the task
// has none left on the board (e.g. all archived) fall back to its history —
// archived entries keep their task assignment + cwd — so the repo isn't lost.
// Folders dismissed from the recents list are skipped here too.
function cwdForTask(sel) {
  const hidden = hiddenRecents();
  const pick = (list) => mostCommonCwd(list.filter((s) => assignedTaskId(s) === sel && !(s.cwd && hidden.has(repoRoot(s.cwd, s.worktree)))));
  return pick(latestSessions) || pick(latestHistory);
}
// The folder field for the picked deck and task. The board's own deck proposes
// a fresh timestamped scratch folder (shown relative, sent absolute); another
// deck makes its own when the field is left blank.
function setDispatchCwdDefaults() {
  const now = new Date();
  const stamp = `${now.getFullYear()}${pad2(now.getMonth() + 1)}${pad2(now.getDate())}${pad2(now.getHours())}${pad2(now.getMinutes())}${pad2(now.getSeconds())}`;
  proposedCwd = !dispatchDeck && sessionsDir ? `${sessionsDir}/${stamp}` : '';
  const cwdInput = document.getElementById('m-cwd');
  const selected = document.getElementById('m-task').value;
  cwdInput.value = (selected && cwdForTask(selected)) || (dispatchDeck ? '' : defaultSessionCwd);
  cwdInput.placeholder = dispatchDeck ? `A new scratch folder on ${deckNameOf(dispatchDeck)}`
    : proposedCwd ? tildeCollapse(proposedCwd) : '/Users/you/vcs/project';
}
// Default one-off ~1h out (rounded to the minute), 09:00 for recurring.
function defaultPicker() {
  return { cadence: 'once', at: toDatetimeLocalValue(Date.now() + 3600e3), time: '09:00', weekdaysOnly: false, days: [] };
}
// Another deck's task whose deck cannot take a session now: its name, else null.
function taskDeckUnpickable(taskId) {
  const task = isRemoteTask(taskId) ? findTask(taskId) : null;
  if (!task) return null;
  return remoteDecks.entryFor(task.deckId)?.status === 'ready' ? null : (task.deckName || deckNameOf(task.deckId));
}
function openDispatch(taskId = null, opts = {}) {
  if (shouldRestoreMinimized({ minimized: dispatchMinimized, mode: modalMode, draftTaskId: document.getElementById('m-task').value || null, taskId, opts })) {
    restoreDispatch();
    return;
  }
  const unpickable = taskDeckUnpickable(taskId);
  if (unpickable) { toast(`${unpickable} is unreachable`, true); return; }
  const taskSel = document.getElementById('m-task');
  if (taskSel) taskSel.disabled = Boolean(opts.lockTask);
  document.getElementById('m-deck').disabled = Boolean(opts.lockTask);
  openModal({ mode: 'launch', taskId, keepImages: opts.images || [] });
  // The source session's exact folder must win over openModal's task-dominant cwd.
  if (opts.cwd) {
    document.getElementById('m-cwd').value = opts.cwd;
    // Re-check the folder as typing into the field does, so the worktree box
    // reflects this folder rather than the one openModal filled in.
    syncWorktreeFields();
    requestFolderBrowse();
  }
  if (opts.addDirs) additionalFolders.reset(opts.addDirs);
  // Already-staged images (api.openDispatch), after openModal's reset cleared the last ones.
  if (opts.images) intentImages.adopt(opts.images);
  // Implicit nesting context (e.g. a review's source session) — not a user toggle,
  // so it isn't reflected in any dialog control; just carried through to dispatch.
  if (opts.parentSession) parentSessionId = opts.parentSession;
  // "Review session" passes the source agent → configure the dialog as a review:
  // flip the model to the complementary agent, seed the review prompt (only if the
  // field is empty, never clobbering typed text), and hide the worktree box (a review
  // must share the source's dir). reviewMode persists so a mode toggle keeps it hidden.
  if (opts.sourceAgent) {
    reviewMode = true;
    const m = complementaryModel(opts.sourceAgent, availableAgents);
    if (m) { document.getElementById('m-model').value = m; modelEdited = true; }
    const intent = document.getElementById('m-intent');
    if (!intent.value.trim()) intent.value = REVIEW_PROMPT;
    syncWorkflow(); // re-apply visibility now that reviewMode is set (hides the worktree box)
  }
  if (opts.intent) {
    document.getElementById('m-intent').value = opts.intent;
    refreshWorktreeDefaults();
  }
}
function openScheduleEditor(schedule = null) {
  openModal({ mode: schedule ? 'schedule-edit' : 'schedule-create', schedule });
}

// Open the read-only sub-agent detail modal (from either the card spine or the panel
// disclosure) and fire the on-demand fetch. Does NOT run openModal's launch/schedule
// field population — it's a distinct mode of the same #modal shell.
function openSubagentModal(sessionId, subagentId) {
  if (!sessionId || !subagentId) return;
  hideMinimizedCard();
  modalMode = 'subagent';
  subagentModalReq = { sessionId, subagentId };
  syncModalChrome();
  document.getElementById('m-title').textContent = 'Sub-agent';
  document.getElementById('m-sa-prompt').textContent = 'Loading…';
  document.getElementById('m-sa-tools').textContent = '';
  document.getElementById('m-sa-result').textContent = '';
  modal.classList.remove('hidden');
  // Every other modal mode focuses a field on open, so a keydown (notably
  // Escape → cancelModal, bound on #modal itself) bubbles up from inside it.
  // This mode has no field to focus, so without this Escape silently did
  // nothing — focus never left whatever was clicked to open the modal.
  document.getElementById('m-cancel').focus();
  send({ type: 'subagent-detail', sessionId, subagentId });
}

// Render the async detail reply — but only if the modal is still open on the SAME
// sub-agent (the user may have clicked another row, or closed it, while in flight).
function onSubagentDetail(msg) {
  if (modalMode !== 'subagent' || !subagentModalReq) return;
  if (subagentModalReq.sessionId !== msg.sessionId || subagentModalReq.subagentId !== msg.subagentId) return;
  document.getElementById('m-sa-prompt').textContent = msg.prompt || '(no prompt recorded)';
  const tools = document.getElementById('m-sa-tools');
  if (msg.toolCalls === null) {
    tools.textContent = 'Not available for this sub-agent';
  } else if (!msg.toolCalls.length) {
    tools.textContent = '(no tool calls)';
  } else {
    tools.innerHTML = `<ol class="sa-tool-list">${msg.toolCalls.map((t) => `<li><span class="sa-tool-name">${esc(t.name)}</span> <span class="sa-tool-target">${esc(t.target || '')}</span></li>`).join('')}</ol>`;
  }
  document.getElementById('m-sa-result').textContent = msg.result || '(no result recorded)';
}

// Returns true only when the dispatch was sent (callers other than
// submitDispatchFromExt ignore it). `over.ext` (submitDispatchFromExt only)
// merges over each extension's own slice.
function submitDispatch(over) {
  if (modal.classList.contains('hidden')) return false;
  if (modalMode === 'subagent') return false; // read-only view: no primary action
  if (noDispatchAgent() && (!scheduleMode() || scheduleAction === 'dispatch')) return false;
  if (scheduleMode()) { submitSchedule(); return false; }
  const fields = readDispatchFields();
  for (const [extId, slice] of Object.entries(over?.ext || {})) {
    fields.ext ||= {};
    const prev = fields.ext[extId];
    fields.ext[extId] = prev && typeof prev === 'object' && !Array.isArray(prev) ? { ...prev, ...slice } : slice;
  }
  const wfOn = dispatchMode === 'workflow';
  const wtOn = fields.worktree && !wfOn;
  // Cmd+Enter bypasses the disabled Launch button, so re-check here too.
  if (!selectedRuntimeHasLocation() && cwdBlocked()) { renderCwdState(); return false; }
  if (additionalFolders.invalid()) { toast('Choose an existing folder for each additional folder.', false, { snooze: false }); return false; }
  if (fields.runtime && fields.runtime !== 'local' && fields.addDirs.length) { toast('Additional folders require a local launch.', false, { snooze: false }); return false; }
  if (intentImages.failed()) { toast('Discard the failed paste before launching.', true); return false; }
  if (intentImages.busy()) { toast('Still attaching files — launch again in a moment.', false, { snooze: false }); return false; }
  const imageNames = intentImages.names();
  if (imageNames.length && fields.runtime && fields.runtime !== 'local') { toast('Attachments in the first prompt need a local launch.', false, { snooze: false }); return false; }
  if (imageNames.length) fields.imageNames = imageNames;
  const blocked = slots.validateDispatch(dispatchFieldCtx(fields));
  if (blocked) { toast(blocked, false, { snooze: false }); return false; }
  if (wtOn && wtValidation && wtValidation.ok === false) {
    document.getElementById('m-worktree-msg').classList.remove('hidden');
    return false; // can't create a worktree here — let the user untick or fix the folder
  }
  // A classified target the server says is impossible (branch busy / folder occupied)
  // blocks dispatch — Launch is disabled for it, but Cmd+Enter reaches here directly.
  if (wtOn && wtValidation && wtValidation.ok && worktreeStatusMsg(wtValidation)?.blocks) return false;
  const sent = dispatchDeck
    ? send({ type: 'dispatch', ...fields, taskId: findTask(fields.taskId)?.localId, deck: dispatchDeck })
    : send({ type: 'dispatch', ...fields });
  if (!sent) return false;
  // The names now belong to this dispatch; a relaunch must not claim them again.
  intentImages.reset();
  dispatchWaiter.submit();
  // Both a workflow run and a manual worktree create the worktree server-side, so
  // keep the dialog open (pending) until the 'dispatched' ack lands.
  if (wfOn || wtOn) { wtPending = true; setDispatchPending(true); toast(wfOn ? 'Starting workflow…' : 'Creating worktree…', false, { snooze: false }); return true; }
  // The prompt leaves the dialog now, so hold it until the server answers: a
  // refusal offers it back from the error toast.
  launchDraft.hold(document.getElementById('m-intent').value);
  modal.classList.add('hidden');
  document.getElementById('m-intent').value = '';
  toast('Launching session…', false, { snooze: false });
  return true;
}

// api.dispatch.submit({ model?, effort?, runtime? }): launch the open dispatch
// modal as the human would, optionally on a given model/effort/runtime (each
// must be offered). A runtime that owns its models (`ownsModel`, i.e. it
// defines validateModel) takes `model` as `ext.<extId>.model` instead, exactly
// as spawn_session hands it over; its own preflight validates it.
// Resolves once the dispatch is SENT, not launched — a worktree/workflow
// dispatch is still pending then; openDispatch's promise carries the ack.
function submitDispatchFromExt({ model, effort, runtime } = {}) {
  if (modal.classList.contains('hidden') || modalMode !== 'launch') throw new Error('dispatch modal is not open in launch mode');
  let extModel = null;
  if (runtime != null) {
    const rt = document.getElementById('m-runtime');
    const opt = [...rt.options].find((o) => o.value === runtime);
    if (!opt || opt.disabled) throw new Error(`runtime not offered: ${runtime}`);
    if (opt.dataset.ext && model != null && runtimeOwnsModel(opt.dataset.ext, runtime)) {
      extModel = { extId: opt.dataset.ext, model };
      model = undefined;
    }
  }
  if (model != null) {
    const sel = document.getElementById('m-model');
    if (![...sel.options].some((o) => o.value === model)) throw new Error(`model not offered: ${model}`);
    sel.value = model;
    modelEdited = true;
    syncRuntimeToggle();
    populateEffortSelect();
  }
  if (effort != null) {
    const eff = document.getElementById('m-effort');
    if (![...eff.options].some((o) => o.value === effort)) throw new Error(`effort not offered: ${effort}`);
    eff.value = effort;
    effortEdited = true;
  }
  // After the model, whose agent gates the runtime options. A runtime outside
  // that agent's set is refused rather than snapped back to Local.
  if (runtime != null) {
    const rt = document.getElementById('m-runtime');
    rt.value = runtime;
    syncRuntimeToggle();
    if (rt.value !== runtime) throw new Error(`runtime not offered for this model: ${runtime}`);
    syncDispatchExtFields();
  }
  if (!submitDispatch(extModel ? { ext: { [extModel.extId]: { model: extModel.model } } } : undefined)) throw new Error('dispatch blocked by validation');
  return true;
}

// [{ id, label, ownsModel, ownLaunch, agents }] for every #m-runtime option, whatever the
// current model's agent disables (a quick launch picks its own model). `agents`
// is the agent ids it offers, from the known ones; null for local (every agent).
function listDispatchRuntimes() {
  const agentIds = availableAgents.map((a) => a.id);
  return [...document.getElementById('m-runtime').options].map((o) => ({
    id: o.value,
    label: o.dataset.label || o.textContent,
    ownsModel: Boolean(o.dataset.ext) && runtimeOwnsModel(o.dataset.ext, o.value),
    ownLaunch: Boolean(o.dataset.ext) && runtimeOwnLaunch(o.dataset.ext, o.value),
    agents: o.value === 'local' ? null : agentIds.filter((a) => runtimeAllowsAgent(o, a)),
    location: Boolean(o.dataset.ext) && runtimeIdHasLocation(o.value),
    unavailable: o.dataset.unavailable || null,
  }));
}

function runtimeOwnLaunch(extId, runtimeId) {
  const e = latestExtensions.find((x) => x.id === extId);
  return Boolean(e?.runtimes?.find((r) => r?.id === runtimeId)?.ownLaunch);
}

function runtimeOwnsModel(extId, runtimeId) {
  const e = latestExtensions.find((x) => x.id === extId);
  return Boolean(e?.runtimes?.find((r) => r?.id === runtimeId)?.ownsModel);
}

// Save a schedule: compile the picker → `when`, read the same dispatch fields a
// launch sends, and create/update. Worktree validation is advisory here (the
// authoritative create happens at fire time), so we never block on it.
function submitSchedule() {
  const picker = readPicker();
  if (!whenValid(picker, Date.now()) || !scheduleActionValid()) { syncScheduleGo(); return; }
  const when = compileWhen(picker);
  if (!when) { syncScheduleGo(); return; }
  const name = document.getElementById('m-sch-name').value.trim();
  const action = readScheduleAction();
  const editing = modalMode === 'schedule-edit';
  const sent = editing
    ? send({ type: 'schedule-update', id: editingScheduleId, patch: { name, when, action } })
    : dispatchDeck
      ? send({ type: 'schedule-create', name, when, action: scheduleActionForDeck(action, remoteBoard.tasks), deck: dispatchDeck })
      : send({ type: 'schedule-create', name, when, action });
  if (!sent) return;
  closeModal();
  openSchedulesPanel(); // back to the list, which the rebuild refreshes
  toast(editing ? 'Schedule saved' : 'Schedule created', false, { snooze: false });
}

// Close #modal and reset to launch mode. If we were editing/creating a schedule,
// the caller decides whether to reopen the panel.
function closeModal() {
  hideMinimizedCard();
  modal.classList.add('hidden');
  dispatchWaiter.close({ wasPending: wtPending });
  wtPending = false; setDispatchPending(false);
  modalMode = 'launch'; editingScheduleId = null;
  subagentModalReq = null;
  document.getElementById('m-task').disabled = false;
  document.getElementById('m-deck').disabled = false;
}
// Dismiss (Cancel/Escape): drop back to the Schedules panel when we came from it,
// so editing a schedule round-trips through the panel rather than the bare board.
function cancelModal() {
  const reopen = scheduleMode();
  closeModal();
  if (reopen) openSchedulesPanel();
}

// Minimise: collapse the dialog to a small card (#dispatch-minimized) bottom-left
// so the human can copy something off the board and come back. The form is only
// hidden, never reset, so restoring shows it exactly as it was left. While
// minimised #modal is .hidden, so every "is the dialog open" check (shortcuts,
// board nav, submitDispatch) treats it as closed.
function hideMinimizedCard() {
  dispatchMinimized = false;
  minimizedEl.hidden = true;
}
function minimizeDispatch() {
  if (modal.classList.contains('hidden') || modalMode === 'subagent') return;
  // A worktree/workflow launch awaiting its ack closes the dialog itself.
  if (wtPending) return;
  const taskSel = document.getElementById('m-task');
  const s = minimizedSummary({
    title: document.getElementById('m-title').textContent,
    taskId: taskSel.value,
    taskName: taskSel.options[taskSel.selectedIndex]?.textContent,
    intent: scheduleMode() && scheduleAction === 'session'
      ? document.getElementById('m-sch-message').value
      : document.getElementById('m-intent').value,
  });
  document.getElementById('dm-title').textContent = s.title;
  document.getElementById('dm-task').textContent = s.task || '';
  const intentEl = document.getElementById('dm-intent');
  intentEl.textContent = s.intent || 'No prompt yet';
  intentEl.classList.toggle('empty', !s.intent);
  modal.classList.add('hidden');
  dispatchMinimized = true;
  minimizedEl.hidden = false;
}
function restoreDispatch() {
  if (!dispatchMinimized) return;
  hideMinimizedCard();
  modal.classList.remove('hidden');
  const focus = scheduleMode()
    ? document.getElementById(scheduleAction === 'session' ? 'm-sch-message' : 'm-intent')
    : document.getElementById('m-intent');
  focus?.focus();
}
document.getElementById('m-minimize').innerHTML = MINIMISE_ICON;
document.getElementById('m-minimize').addEventListener('click', minimizeDispatch);
document.getElementById('dm-discard').innerHTML = X_ICON;
document.getElementById('dm-restore').addEventListener('click', restoreDispatch);
document.getElementById('dm-discard').addEventListener('click', cancelModal);

document.getElementById('new-session').addEventListener('click', () => openDispatch());
// Seed --chat-font-size from the stored preference at startup. The terminal's
// size needs no equivalent: it is read per-terminal at construction, whereas
// this one is a CSS variable that has to exist before the chat view first
// renders (nothing else would ever set it on a page that never opens Settings).
applyChatFontSize(chatFontSize());
// Global settings live in their own module (registry + centered #settings-modal),
// opened from the bottom-rail gear (#settings-btn). initSettings wires both.
// The server bridge backs scope:'server' entries: reads come off the flag the
// graph carries, writes go through the control WS (the local assignment keeps the
// modal's optimistic toggle honest until the rebuild echoes back). The appearance
// bridge hands the Appearance section its theme rows + font-size row (bespoke
// widgets owned by theme.js / this module — settings.js just composes them in).
// Quarantined BUILTIN extensions, from the graph. A repo bug that silently
// contributed nothing reads as a feature that quietly vanished — the settings
// row carries the reason, but nobody opens Settings to ask why something they
// never turned off is missing. Deliberately with NO "dismiss for today": an
// INSTALLED extension's quarantine stays on its own row and raises nothing
// here, so anything reaching this banner is Agent Wrangler's own fault and must
// stay visible until it is fixed. That is also why it needs no dismiss-key
// namespace of its own, though system-banner.js now has one for the producers
// that do.
let quarantinedBuiltins = [];
let toolSchemaFailures = [];
let restartPendingExts = [];
let restartPendingKey = '';
let missingExtensionFiles = [];
// #system-banner is one slot and the fd watchdog is the more urgent producer, so
// it wins while active and this line is re-asserted when it clears.
let fdBannerActive = false;

let rolledBackUpdate = null;

// `{ socket }` when the tmux server hosting the agents is in an old macOS login
// session (server/gui-session.js), from the graph. App windows an agent opens
// there, such as a Playwright browser, can't come to the front or take typing.
let staleGuiSession = null;
// True from the confirmed "Restart tmux" click until the server answers, so the
// banner (redrawn on every graph) drops the button instead of offering it twice.
let tmuxRestarting = false;

async function restartTmux() {
  const result = await confirmDialog({
    title: 'Restart tmux?',
    body: 'This stops every running agent session, and any terminal opened from the board. Their cards stay on the board and you can resume each one. The new tmux server starts in your current login session, so windows that agents open will work normally.',
    okLabel: 'Restart tmux',
    danger: true,
  });
  if (result !== 'ok') return;
  tmuxRestarting = true;
  syncStandingBanner();
  send({ type: 'restart-tmux' });
}

function syncStandingBanner() {
  if (deckStatus === 'incompatible') {
    const api = deck.descriptor()?.api;
    showSystemBanner(`⚠ This deck speaks API ${api || 'of an unknown version'}, which this board cannot use (it needs ${DECK_API_MAJOR}.x). The board will not act on it.`);
    return;
  }
  if (fdBannerActive) return;
  if (toolSchemaFailures.length) {
    const names = toolSchemaFailures.map(({ extId }) => latestExtensions.find((e) => e.id === extId)?.label || extId);
    showSystemBanner(`⚠ Extension${names.length === 1 ? '' : 's'} ${names.join(', ')}: some tools couldn't be loaded; see wrangler.log`);
    return;
  }
  if (quarantinedBuiltins.length) {
    const many = quarantinedBuiltins.length !== 1;
    showSystemBanner(`⚠ Built-in extension${many ? 's' : ''} quarantined at startup (${quarantinedBuiltins.join(', ')}) — see Settings › Extensions for why`);
    return;
  }
  if (missingExtensionFiles.length) {
    const names = missingExtensionFiles.map((e) => e.label === e.id ? e.id : `${e.label} (${e.id})`);
    showSystemBanner(`⚠ Loaded extension files are missing (${names.join(', ')}) — restore the files or reinstall the extension`);
    return;
  }
  if (staleGuiSession) {
    if (tmuxRestarting) showSystemBanner('Restarting tmux…');
    else showSystemBanner('⚠ Agents are in an old macOS login session, so windows they open (such as a Playwright browser) can\'t take focus.', { level: 1, kind: 'gui-session', action: { label: 'Restart tmux', onClick: restartTmux } });
    return;
  }
  if (restartPendingExts.length) {
    if (extRestarting) { showSystemBanner('Restarting Agent Wrangler…'); return; }
    showSystemBanner(`⚠ Extension update installed but not loaded (${restartPendingExts.join(', ')}) — restart Agent Wrangler so sessions see its new tools`, {
      level: 1,
      kind: `ext-restart-pending:${restartPendingKey}`,
      forever: true,
      close: true,
      // Only offered when the server can restart itself: under a bare launcher
      // an exit would just kill the board.
      action: canRestartServer ? { label: 'Restart', onClick: () => { restartForExtensions(); syncStandingBanner(); } } : null,
    });
    return;
  }
  const rollback = rolledBackText(rolledBackUpdate);
  if (rollback) showSystemBanner(`⚠ ${rollback}`, { level: 1, kind: `update-rollback:${rolledBackUpdate.target}`, forever: true });
}

// Extensions panel state. All of it is per-browser and in memory: Check all's
// results, the progress line describes a run that cannot outlive this tab's
// socket, and the mount point is rebuilt on every settings open.
let extUpdateStatuses = {};
// When this tab's last Check all answered, for api.updateStatus()'s checkedAt.
let extUpdatesCheckedAt = null;
// The server's last background extension check (Notify and Auto only), from the
// connect config and `ext-update-status`. It fills the rows Check all would, so
// an outdated extension shows its Update button without a manual check.
let extBgUpdates = null;
let extChecking = false;
let extInstallProgress = '';
let extInstallPhase = '';
let extInstallBusy = false;
// The attempt the consent modal is open for, and how to close it without
// answering: one dialog at a time, and a disclosure offered twice (the reply and
// a reconnect's re-query) must not stack a second set of listeners.
const extConsent = createConsentTracker();
let closeExtConsent = null;
// Bumped by every install this tab starts, so a pending query's answer, which
// predates that install, cannot clear its busy state.
let extInstallGen = 0;
const beginExtInstall = (frame) => {
  extInstallGen += 1;
  extInstallBusy = true;
  extInstallPhase = 'cloning';
  extInstallProgress = progressText('cloning');
  send(frame);
  remountExtensions();
};
// Asks the server for a disclosure still awaiting a decision: its first copy
// went only to the socket that asked, which a reload or a dropped connection
// loses. "Nothing pending" closes a modal left open for an attempt settled
// while this tab was away (another tab answered, or the server restarted), and
// with nothing running either, the install this tab was waiting on is over.
function queryExtInstallPending() {
  if (!deck.canSend('admin.ext-install-pending')) return;
  const call = toActionCall({ type: 'ext-install-pending' });
  const openAtSend = extConsent.open;
  const genAtSend = extInstallGen;
  deck.act(call.action, call).then((r) => {
    const data = r?.ok ? r.data : null;
    if (data?.type === 'ext-install-disclosure') { openExtConsent(data); return; }
    if (data?.type !== 'ext-install-pending' || data.tempId) return;
    if (extConsent.nothingPending(openAtSend) === 'close') closeExtConsent?.();
    if (!data.running && genAtSend === extInstallGen && extInstallBusy && !extConsent.open) {
      extInstallBusy = false;
      if (!TRANSIENT_PROGRESS_PHASES.has(extInstallPhase)) { extInstallPhase = ''; extInstallProgress = ''; }
    }
    remountExtensions();
  });
}
let extRestarting = false;
// Ids uninstalled in THIS process. The server's extension list is a boot
// snapshot, so an uninstalled extension keeps appearing until the restart
// actually drops it — without this the row simply sat there unchanged and the
// uninstall looked like it had done nothing at all.
const extPendingRemoval = new Set();
// The id of an extension installed in this process, which has the mirror-image
// problem: it is in no list until the restart loads it, so its restart
// affordance has to ride the install form.
let extPendingInstall = '';
// Whether the server can restart itself (it is under launchd/systemd). Off for a
// bare launcher (`bin/agent-wrangler`), where an exit would just kill the board.
let canRestartServer = false;
// The mount point settings.js hands over, kept so a progress broadcast arriving
// while the modal is open can re-render in place rather than wait for a reopen.
let extPanelHost = null;
// The serialised extension list the open panel was last drawn from — see
// applyGraph, which re-mounts only when this moves.
let lastExtSignature = null;

let updatePhase = 'idle';
let updateStatus = null;
let updateError = '';
let updatePanelHost = null;
let seenCodeVersion = null;
// Why this install cannot update from the board (managed by Homebrew, not a Git
// checkout), from the connect config; null when it can.
let updateUnavailable = null;
// An upgrade repointed AW_INSTALL_ROOT under this running server, from the
// connect config and `install-drift`; null when the install matches.
let installDrift = null;
let installDriftRestarting = false;
let restartStatus = null;
const UPDATE_IN_FLIGHT = new Set(['checking', 'applying', 'restarting']);

function mountUpdatePanel(host) {
  updatePanelHost = host;
  if (!host) return;
  host.textContent = '';
  // The Automatic updates row means nothing to an install the board cannot
  // update, and a Notify or Auto value carried over in config.json is ignored by
  // the server, so the row is hidden rather than left looking live.
  host.parentElement?.querySelector('.setting-row[data-id="autoUpdate"]')?.classList.toggle('hidden', Boolean(updateUnavailable));
  const restart = restartPanelEl({
    drift: installDrift,
    restartStatus,
    canRestart: canRestartServer,
    restarting: restartStatus?.phase === 'draining' || restartStatus?.phase === 'restarting' || installDriftRestarting || updatePhase === 'restarting' || extRestarting,
    onRestart: () => { installDriftRestarting = true; send({ type: 'restart-server' }); remountUpdatePanel(); },
  });
  if (restart) host.append(restart);
  host.append(updatePanelEl({
    phase: updatePhase,
    status: updateStatus,
    error: updateError,
    unavailable: updateUnavailable,
    onCheck: () => { updatePhase = 'checking'; send({ type: 'update-check' }); remountUpdatePanel(); },
    onApply: () => { updatePhase = 'applying'; send({ type: 'update-apply' }); remountUpdatePanel(); },
  }));
  const exts = extUpdatesEl({ summary: extBgUpdates, mode: autoUpdate, onOpen: () => openSettings('extensions') });
  if (exts) host.append(exts);
}

// Off means no background check, so a result left over from before the switch
// lights nothing.
const outdatedExtCount = () => (autoUpdate === 'off' ? 0 : outdatedExtensions(extBgUpdates).length);

// The Extensions tab label carries the outdated count while Settings is open.
function syncExtTabCount() {
  const tab = document.getElementById('settings-tab-extensions');
  if (!tab) return;
  const n = outdatedExtCount();
  let badge = tab.querySelector('.settings-tab-count');
  if (!n) { badge?.remove(); return; }
  if (!badge) {
    badge = document.createElement('span');
    badge.className = 'settings-tab-count';
    tab.append(badge);
  }
  badge.textContent = String(n);
  badge.title = `${n} out of date`;
}

// Agent Wrangler's own half of the Settings dot: an update to install, or an
// upgrade waiting on a restart. Extensions read it as api.updateStatus.core().
const coreUpdateAvailable = () => updateAvailable(updateStatus) || Boolean(installDrift);

const remountUpdatePanel = () => {
  document.getElementById('settings-btn')?.classList.toggle('has-update', coreUpdateAvailable() || outdatedExtCount() > 0);
  syncExtTabCount();
  if (updatePanelHost?.isConnected) mountUpdatePanel(updatePanelHost);
  slots.updateStatusChanged();
};

const UPDATE_TOASTED_KEY = 'aw-update-toasted';

function readUpdateToasted() {
  try { return localStorage.getItem(UPDATE_TOASTED_KEY); } catch { return null; }
}

const EXT_UPDATE_TOASTED_KEY = 'aw-ext-update-toasted';
const UPDATE_TOAST_MS = 15000;
// A core update and extension updates found in the same check share one toast
// (id 'update'): whichever lands second replaces the first's toast with both
// folded in, keeping the core toast's actions.
let shownUpdateToast = null;

function showUpdateToast({ core = null, ext = null }) {
  const recent = shownUpdateToast && Date.now() - shownUpdateToast.at < UPDATE_TOAST_MS ? shownUpdateToast : {};
  core = core || recent.core || null;
  ext = ext || recent.ext || null;
  shownUpdateToast = { at: Date.now(), core, ext };
  if (!core) {
    toast(extUpdateToastText(ext), false, { actions: [{ label: 'View', onClick: () => openSettings('extensions') }], duration: UPDATE_TOAST_MS, id: 'update' });
    return;
  }
  const text = (ext && extUpdateToastText(ext, { core: true })) || updateToastText(core);
  const actions = [{ label: 'View', onClick: () => openSettings('updates') }];
  if (core.canApply) actions.push({ label: 'Update now', onClick: () => { updatePhase = 'applying'; send({ type: 'update-apply' }); remountUpdatePanel(); } });
  toast(text, false, { actions, duration: UPDATE_TOAST_MS, id: 'update' });
}

function toastNewUpdate(status, { userAsked }) {
  const text = updateToastText(status, { lastToasted: readUpdateToasted(), userAsked });
  try { if (updateAvailable(status)) localStorage.setItem(UPDATE_TOASTED_KEY, status.remote); } catch { /* private window — it may toast again next load */ }
  if (text) showUpdateToast({ core: status });
}

// Deduped on the set of id@remote-head, so only an extension newly behind (or a
// remote that moved again) toasts; one updated away never does.
function toastNewExtUpdates(summary) {
  if (autoUpdate === 'off') return;
  let last = [];
  try { last = JSON.parse(localStorage.getItem(EXT_UPDATE_TOASTED_KEY) || '[]'); } catch { /* unreadable — treat as never toasted */ }
  try { localStorage.setItem(EXT_UPDATE_TOASTED_KEY, JSON.stringify(extUpdateKeys(summary))); } catch { /* private window — it may toast again next load */ }
  if (extUpdateIsNew(summary, Array.isArray(last) ? last : [])) showUpdateToast({ ext: summary });
}

function applyExtUpdateStatus(summary) {
  if (!summary) return;
  extBgUpdates = summary;
  toastNewExtUpdates(summary);
  remountUpdatePanel();
  remountExtensions();
}

// What the Extensions rows are drawn from: the background check underneath,
// Check all's fresher answer on top.
function extRowStatuses() {
  const bg = autoUpdate === 'off' ? [] : (extBgUpdates?.extensions || []);
  return { ...Object.fromEntries(bg.map((e) => [e.id, e])), ...extUpdateStatuses };
}

function applyUpdateStatus(status) {
  if (!status) return;
  toastNewUpdate(status, { userAsked: updatePhase === 'checking' });
  updateStatus = status;
  if (!UPDATE_IN_FLIGHT.has(updatePhase)) { updatePhase = 'status'; updateError = ''; }
  remountUpdatePanel();
}

function noteRolledBack(rolledBack) {
  rolledBackUpdate = rolledBack || null;
  syncStandingBanner();
}

function noteCodeVersion(version) {
  if (shouldReloadForVersion(seenCodeVersion, version)) {
    location.reload();
    return;
  }
  if (version) seenCodeVersion = version;
  if (UPDATE_IN_FLIGHT.has(updatePhase)) { updatePhase = 'idle'; updateStatus = null; remountUpdatePanel(); }
}

function noteRestartStatus(status, { notify = true } = {}) {
  restartStatus = status || null;
  if (status?.phase === 'pending') {
    installDriftRestarting = false;
    extRestarting = false;
    updatePhase = 'error';
    updateError = status.message;
    if (notify) toast(status.message, true);
    // Takes the restart banner back from "Restarting…" to its Restart button.
    if (restartPendingExts.length) syncStandingBanner();
  }
  remountUpdatePanel();
  remountExtensions();
}

function noteConfigUpdate(msg) {
  updateUnavailable = msg.updateUnavailable || null;
  installDrift = msg.installDrift || null;
  installDriftRestarting = false;
  noteCodeVersion(msg.codeVersion);
  applyUpdateStatus(msg.update);
  applyExtUpdateStatus(msg.extensionUpdates);
  noteRolledBack(msg.updateRolledBack);
  noteRestartStatus(msg.restartStatus, { notify: false });
  // applyUpdateStatus skips a null status, and a restart that cleared the drift
  // must still take its notice and the Settings dot away.
  remountUpdatePanel();
}

// Everything that moves the rows' update data remounts them, so this is also
// where an extension's api.updateStatus.onChange hears it (deduped in slots).
const remountExtensions = () => {
  slots.updateStatusChanged();
  if (extPanelHost?.isConnected) mountExtensionsPanel(extPanelHost);
};

// A settled report — "Up to date.", "Cancelled. Nothing was installed." — is
// about a moment, not a state, and left on screen it reads as a standing
// property of the extension. Cleared a few seconds later; anything the reader
// still has to act on (a newer commit, a failed fetch on a row, a pending
// restart) is deliberately not on this timer.
const EXT_TRANSIENT_MS = 6000;
let extTransientTimer = null;
function clearExtTransientLater() {
  clearTimeout(extTransientTimer);
  extTransientTimer = setTimeout(() => {
    for (const [id, status] of Object.entries(extUpdateStatuses)) {
      if (!status?.behind && !status?.error) delete extUpdateStatuses[id];
    }
    if (TRANSIENT_PROGRESS_PHASES.has(extInstallPhase)) { extInstallProgress = ''; extInstallPhase = ''; }
    remountExtensions();
  }, EXT_TRANSIENT_MS);
}

// The selected extension, the filter text, the add pane's mode and search
// text, and the "Update all" queue — kept here so a remount on the next graph
// keeps them.
let extSelectedId = '';
let extFilter = '';
let extAdding = false;
let extAddMode = 'browse';
let extBrowseQuery = '';
let extUpdateQueue = [];
// "Update & restart": set on approval of the update in flight, then promoted to
// the queue-wide flag only once that update's install reports `done`, so a
// failed or cancelled one never restarts. The restart waits for the queue.
let extRestartOnDone = false;
let extRestartAfterUpdates = false;
// The GitHub browser in the add pane: searched when the pane is opened and on
// Refresh, then kept for the life of the page so reopening it costs nothing.
let extBrowse = null;
const searchExtBrowse = () => { extBrowse = { loading: true, repos: extBrowse?.repos || [] }; send({ type: 'ext-browse' }); };
// The detail pane's settings.panel host, torn down before every remount.
let extSettingsPanelHost = null;

const startExtUpdate = (entry) => beginExtInstall({ type: 'ext-install', url: entry.origin });

const restartForExtensions = () => { extRestarting = true; send({ type: 'restart-server' }); remountExtensions(); remountUpdatePanel(); };

// One update at a time: each goes through its own consent modal, so the next
// starts only once the last has settled.
function runNextExtUpdate() {
  if (extInstallBusy) return;
  const next = extUpdateQueue.shift();
  if (next) startExtUpdate(next);
  else if (extRestartAfterUpdates) { extRestartAfterUpdates = false; restartForExtensions(); }
}

// The selected extension's Settings section: its own `settings.panel`
// contributions above the manifest rows, and a Save button for those panels
// when any has a `save` (the manifest rows commit on change). Null when it has
// neither.
function extSettingsEl(entry) {
  const content = document.createElement('div');
  const panelHost = document.createElement('div');
  panelHost.className = 'ext-settings-panel';
  content.append(panelHost);
  const panels = slots.mountInto('settings.panel', panelHost, extApi, { onlyExt: entry.id });
  if (panels) extSettingsPanelHost = panelHost;
  else panelHost.remove();
  const hasRows = (entry.settings || []).some((d) => !d.hidden);
  if (!panels && !hasRows) return null;
  if (hasRows) {
    content.append(extensionSettingRowsEl(entry, {
      onSettingChange: ({ key, value }) => {
        send({ type: 'ext-setting-set', id: entry.id, key, value });
        flashSettingsSaved();
        // Written back into our own copy as well as sent, so a remount before
        // the confirming graph arrives shows what was just set.
        const live = latestExtensions.find((e) => e.id === entry.id);
        if (live) live.settingValues = { ...(live.settingValues || {}), [key]: value };
      },
    }));
  }
  if (panels && slots.hasPanelSave(panelHost)) {
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'ext-btn ext-btn-primary ext-settings-save';
    save.textContent = 'Save';
    save.addEventListener('click', async () => {
      try {
        await slots.savePanels(panelHost);
        flashSettingsSaved();
      } catch (err) {
        // A rejecting save leaves the panel as it is; the extension shows its own error.
        console.error(`[ext:${entry.id}] settings panel save failed`, err);
      }
    });
    content.append(save);
  }
  return content;
}

// Every Settings open lands the tab on the add pane, so the GitHub browser is
// the first thing it shows; remounts after that keep whatever was picked since.
function openExtensionsPanel(host) {
  extAdding = true;
  extAddMode = 'browse';
  if (!extBrowse) searchExtBrowse();
  mountExtensionsPanel(host);
  queryExtInstallPending();
}

function mountExtensionsPanel(host) {
  extPanelHost = host;
  if (!host) return;
  const refocus = focusedFieldState(host);
  commitFocusedField(host);
  if (extSettingsPanelHost) {
    slots.unmountHost('settings.panel', extSettingsPanelHost);
    extSettingsPanelHost = null;
    pruneSampleHosts();
  }
  host.textContent = '';
  syncExtTabCount();
  host.append(extensionsPanelEl({
    entries: latestExtensions,
    statuses: extRowStatuses(),
    checking: extChecking,
    progress: extInstallProgress,
    busy: extInstallBusy,
    installsOff: deck.descriptor()?.extensionInstalls === false,
    pendingRemoval: [...extPendingRemoval],
    pendingInstall: extPendingInstall,
    canRestart: canRestartServer,
    restarting: extRestarting,
    selectedId: extSelectedId,
    filter: extFilter,
    adding: extAdding,
    browse: extBrowse,
    addMode: extAddMode,
    browseQuery: extBrowseQuery,
    onSelect: (id) => { extSelectedId = id; extAdding = false; remountExtensions(); },
    onFilter: (text) => { extFilter = text; },
    onBrowseQuery: (text) => { extBrowseQuery = text; },
    onAddMode: (mode) => {
      extAddMode = mode;
      remountExtensions();
      restoreFocusedField(host, { key: mode === 'url' ? 'url' : 'gh-search' });
    },
    onAdd: () => { extAdding = true; if (!extBrowse) searchExtBrowse(); remountExtensions(); },
    onBrowse: () => { searchExtBrowse(); remountExtensions(); },
    onInstall: (url, ref) => beginExtInstall({ type: 'ext-install', url, ...(ref ? { ref } : {}) }),
    // An update IS an install against the recorded origin — same frame, same
    // consent modal, same handler. There is deliberately no separate path.
    onUpdate: (entry) => { extUpdateQueue = []; extRestartAfterUpdates = false; startExtUpdate(entry); },
    onUpdateAll: (entries) => { extUpdateQueue = [...entries]; extRestartAfterUpdates = false; runNextExtUpdate(); },
    onUninstall: async (entry) => {
      const answer = await confirmDialog({
        title: `Uninstall ${entry.label || entry.id}?`,
        body: uninstallBodyText(entry),
        okLabel: 'Uninstall',
        danger: true,
      });
      if (answer === 'ok') send({ type: 'ext-uninstall', id: entry.id });
    },
    onCheckUpdates: () => { extUpdateStatuses = {}; extChecking = true; send({ type: 'ext-check-updates' }); remountExtensions(); },
    // Turning it ON is the decision, so only that asks; off never needs one.
    onAutoUpdate: async (entry, on) => {
      if (on) {
        const answer = await confirmDialog({
          title: `Auto-update ${entry.label || entry.id}?`,
          body: AUTO_UPDATE_WARNING,
          okLabel: 'Turn on auto-update',
          danger: true,
        });
        if (answer !== 'ok') return;
      }
      send({ type: 'ext-set-auto-update', id: entry.id, on });
    },
    onRestart: restartForExtensions,
    settingsEl: extSettingsEl,
  }));
  restoreFocusedField(host, refocus);
}

// The consent step. The modal is opened by the server's DISCLOSURE reply, never
// by the click that asked for it: nothing may be approved before Agent Wrangler
// has actually read the manifest and lockfile it is describing.
function openExtConsent(payload) {
  if (!extConsent.accepts(payload.tempId)) return;
  closeExtConsent?.();
  extInstallBusy = true;
  extInstallPhase = 'disclosed';
  extInstallProgress = progressText('disclosed');
  remountExtensions();
  const modal = document.getElementById('ext-consent-modal');
  const body = document.getElementById('ext-consent-body');
  document.getElementById('ext-consent-title').textContent = payload.update ? 'Update extension' : 'Install extension';
  body.textContent = '';
  body.append(consentBodyEl(payload));
  const ok = document.getElementById('ext-consent-ok');
  const later = document.getElementById('ext-consent-later');
  const cancel = document.getElementById('ext-consent-cancel');
  // An update that widens `requires` needs a fresh yes; one that does not is
  // still shown, because a human asked for it and the dependency diff is worth
  // reading — but the button says which of the two this is.
  const labels = consentButtonLabels(payload, canRestartServer);
  ok.textContent = labels.ok;
  later.classList.toggle('hidden', !labels.later);
  if (labels.later) later.textContent = labels.later;
  modal.classList.remove('hidden');
  cancel.focus();
  const detach = () => {
    modal.classList.add('hidden');
    ok.removeEventListener('click', onOk);
    later.removeEventListener('click', onLater);
    cancel.removeEventListener('click', onCancel);
    modal.removeEventListener('keydown', onKey);
    modal.removeEventListener('mousedown', onBackdrop);
    closeExtConsent = null;
  };
  // Closed without answering: the attempt was settled elsewhere or superseded.
  const close = () => { detach(); extConsent.retire(payload.tempId); };
  const done = (approve, restart = false) => {
    detach();
    extRestartOnDone = restart;
    const sent = send({ type: 'ext-consent', tempId: payload.tempId, approve, ...(approve && (payload.downgrade || payload.requiresDowngradeConfirmation) ? { allowDowngrade: true } : {}) });
    extConsent.answered(payload.tempId, sent);
  };
  const onOk = () => done(true, Boolean(labels.later));
  const onLater = () => done(true);
  const onCancel = () => done(false);
  // No Enter-to-approve, unlike confirmDialog: this dialog grants a process
  // full access to the machine, so approving must be a deliberate click.
  const onKey = (e) => { if (e.key === 'Escape') { e.preventDefault(); done(false); } };
  const onBackdrop = (e) => { if (e.target === modal) done(false); };
  ok.addEventListener('click', onOk);
  later.addEventListener('click', onLater);
  cancel.addEventListener('click', onCancel);
  modal.addEventListener('keydown', onKey);
  modal.addEventListener('mousedown', onBackdrop);
  extConsent.opened(payload.tempId);
  closeExtConsent = close;
}

// Settings' deck picker names a deck by its deck list entry id; any deck but
// the board's own is read off its own graph and written over its deck API. A
// value just written shows until that deck sends its next state.
const remoteSettingOverlay = new Map();
const remoteSettingsDeck = (key) => (key && key !== OWN_DECK ? boardDecks().find((d) => d.id === key && !d.own && d.deckId) || null : null);
function remoteSettingGet(d, id) {
  const overlay = remoteSettingOverlay.get(d.id);
  if (overlay?.graph === d.graph && Object.hasOwn(overlay.values, id)) return overlay.values[id];
  return deckSettingValue(d.graph, id);
}
function remoteSettingSet(d, id, value) {
  const frame = deckSettingFrame(id, value);
  if (!frame) return;
  const overlay = remoteSettingOverlay.get(d.id);
  remoteSettingOverlay.set(d.id, { graph: d.graph, values: { ...(overlay?.graph === d.graph ? overlay.values : {}), [id]: value } });
  send({ ...frame, deck: d.deckId });
}
const deckSettingsPanels = createDeckSettingsPanels({
  deckOf: (deckId) => boardDecks().find((d) => d.deckId === deckId && !d.own) || null,
  sendTo: (deckId, frame) => send({ ...frame, deck: deckId }),
  get: (id, deckId) => { const d = boardDecks().find((x) => x.deckId === deckId && !x.own); return d ? remoteSettingGet(d, id) : undefined; },
  set: (id, value, deckId) => { const d = boardDecks().find((x) => x.deckId === deckId && !x.own); if (d) remoteSettingSet(d, id, value); },
});
function releaseExtensionsPanel() {
  if (extSettingsPanelHost) {
    slots.unmountHost('settings.panel', extSettingsPanelHost);
    extSettingsPanelHost = null;
    pruneSampleHosts();
  }
  extPanelHost = null;
}

initSettings({
  server: {
    options: (id, key) => {
      const d = remoteSettingsDeck(key);
      if (!d || id !== 'defaultRuntime') return null;
      return deckRuntimes(d.descriptor).map((r) => ({ value: r.id, label: r.label }));
    },
    get: (id, key) => {
      const remote = remoteSettingsDeck(key);
      if (remote) return remoteSettingGet(remote, id);
      if (id === 'trustCodexLaunchCwd') return trustCodexLaunchCwd;
      if (id === 'trustClaudeLaunchCwd') return trustClaudeLaunchCwd;
      if (id === 'autoFixPrChecksDefault') return autoFixPrChecksDefault;
      if (id === 'suppressNudgedPrToasts') return suppressNudgedPrToasts;
      if (id === 'mailWakesDormant') return mailWakesDormant;
      if (id === 'prModelFooter') return prModelFooter;
      if (id === 'defaultSessionCwd') return defaultSessionCwd;
      if (id === 'defaultRuntime') return defaultRuntime;
      if (id === 'backgroundModel') return backgroundModel ? `${backgroundModel.agent}:${backgroundModel.model}` : undefined;
      if (CODEX_DEFAULT_SETTINGS[id]) return codexPolicyDefaults[CODEX_DEFAULT_SETTINGS[id]];
      if (id === 'autoUpdate') return autoUpdate;
      if (id === 'refreshSessionsAfterUpdate') return refreshSessionsAfterUpdate;
      // Every extension toggle (`ext:<id>`, built by setExtensionDefs) reads
      // back off graph.extensions — one rung for all of them, no per-extension
      // branch. Undefined for an unknown id so settings.js falls back to its
      // default.
      if (id.startsWith(EXT_SETTING_PREFIX)) {
        return latestExtensions.find((e) => e.id === id.slice(EXT_SETTING_PREFIX.length))?.enabled;
      }
      return undefined;
    },
    set: (id, value, key) => {
      const remote = remoteSettingsDeck(key);
      if (remote) { remoteSettingSet(remote, id, value); return; }
      if (id === 'trustCodexLaunchCwd') {
        trustCodexLaunchCwd = Boolean(value);
        send({ type: 'set-trust-codex-launch-cwd', enabled: trustCodexLaunchCwd });
      } else if (id === 'trustClaudeLaunchCwd') {
        trustClaudeLaunchCwd = Boolean(value);
        send({ type: 'set-trust-claude-launch-cwd', enabled: trustClaudeLaunchCwd });
      } else if (id === 'autoFixPrChecksDefault') {
        autoFixPrChecksDefault = Boolean(value);
        send({ type: 'set-auto-fix-pr-checks-default', enabled: autoFixPrChecksDefault });
      } else if (id === 'suppressNudgedPrToasts') {
        suppressNudgedPrToasts = Boolean(value);
        send({ type: 'set-suppress-nudged-pr-toasts', enabled: suppressNudgedPrToasts });
      } else if (id === 'mailWakesDormant') {
        mailWakesDormant = Boolean(value);
        send({ type: 'set-mail-wakes-dormant', enabled: mailWakesDormant });
      } else if (id === 'prModelFooter') {
        prModelFooter = Boolean(value);
        send({ type: 'set-pr-model-footer', enabled: prModelFooter });
      } else if (id === 'defaultSessionCwd') {
        defaultSessionCwd = String(value || '').trim();
        send({ type: 'set-default-session-cwd', cwd: defaultSessionCwd });
      } else if (id === 'defaultRuntime') {
        defaultRuntime = String(value || 'local');
        send({ type: 'set-default-runtime', runtime: defaultRuntime });
      } else if (id === 'backgroundModel') {
        // `<agent>:<model>`: an agent id never holds a colon, a model value may.
        const raw = String(value || '');
        const at = raw.indexOf(':');
        if (at > 0) {
          backgroundModel = { agent: raw.slice(0, at), model: raw.slice(at + 1) };
          send({ type: 'set-background-model', ...backgroundModel });
        }
      } else if (CODEX_DEFAULT_SETTINGS[id]) {
        const key = CODEX_DEFAULT_SETTINGS[id];
        codexPolicyDefaults = { ...codexPolicyDefaults, [key]: value };
        send({ type: 'set-codex-policy-default', key, value });
      } else if (id === 'autoUpdate') {
        autoUpdate = value;
        send({ type: 'set-auto-update-mode', mode: autoUpdate });
        remountUpdatePanel();
        remountExtensions();
      } else if (id === 'refreshSessionsAfterUpdate') {
        refreshSessionsAfterUpdate = Boolean(value);
        send({ type: 'set-refresh-sessions-after-update', enabled: refreshSessionsAfterUpdate });
      } else if (id.startsWith(EXT_SETTING_PREFIX)) {
        // Nothing flips locally: the server fixed the extension's tools/handlers
        // at boot, so the toggle only records the choice (read back off the next
        // graph) and the help text says it takes effect after a restart.
        send({ type: 'extension-enabled', id: id.slice(EXT_SETTING_PREFIX.length), enabled: Boolean(value) });
      }
    },
  },
  // Settings whose effect is LAYOUT rather than behaviour: nothing re-reads them
  // on its own, so they have to be applied on the flip itself.
  onChange: (id, value) => {
    if (id === 'terminalSide') applyTerminalSide(value);
    else if (id === 'toastPosition') setToastPosition(value);
    else if (LEGACY_SERVER_SETTING_IDS.includes(id) && latestGraph) applyGraph(latestGraph);
    else if (id === 'hiddenCardChips') renderGrid();
  },
  cardChips: {
    mount: (host) => mountCardChipsPanel(host, {
      chips: () => [...CORE_CHIPS, ...slots.chipContributions()],
      hidden: () => getSetting('hiddenCardChips') || [],
      setHidden: (keys) => setSetting('hiddenCardChips', keys),
      // The union, as the board draws it, so a chip an extension hides is gone
      // from the sample too.
      renderSample: (el) => renderSampleCard(el, null, boardHiddenChips()),
    }),
  },
  appearance: {
    themeRowsHtml: renderThemeRows,
    fontSizeRowHtml,
    chatFontSizeRowHtml,
    onThemeSelect: selectStyle,
    onFontSize: setTermFontSize,
    onChatFontSize: setChatFontSize,
  },
  extensions: {
    mount: (host, key) => {
      const remote = remoteSettingsDeck(key);
      if (!remote) { deckSettingsPanels.mountExtensions(null, null); openExtensionsPanel(host); return; }
      releaseExtensionsPanel();
      deckSettingsPanels.mountExtensions(host, remote.deckId);
    },
  },
  updates: {
    mount: (host, key) => {
      const remote = remoteSettingsDeck(key);
      if (!remote) { deckSettingsPanels.mountUpdates(null, null); mountUpdatePanel(host); return; }
      updatePanelHost = null;
      deckSettingsPanels.mountUpdates(host, remote.deckId);
    },
  },
  decks: { mount: (el) => mountDecksPanel(el, decksPanelBridge) },
  // Settings › Automation's Outside MCP clients, read from and minted on the
  // deck chosen in the picker (the board's own when there is one deck).
  outsideClients: {
    mount: (host, key) => {
      if (!host) return;
      const remote = remoteSettingsDeck(key);
      mountOutsideClientsPanel(host, {
        act: (action, args) => (remote ? deckActOn(remote.deckId, action, { args }) : deck.act(action, { args })),
        copy: (text) => navigator.clipboard?.writeText(text),
        toast,
      });
    },
  },
  deckScope: {
    decks: () => settingsDeckChoices(boardDecks()),
    startup: (key) => startupChoices(boardDecks().find((d) => d.id === key)?.descriptor),
  },
});
document.getElementById('m-cancel').addEventListener('click', cancelModal);
document.getElementById('m-go').addEventListener('click', () => submitDispatch());
[1, 2, 3].forEach((n) =>
  document.getElementById(`m-quick-${n}`).addEventListener('click', () => quickLaunch(quickLaunchModels[n - 1])));
document.getElementById('m-worktree').addEventListener('change', syncWorktreeFields);
document.getElementById('m-mode-standard').addEventListener('click', () => setDispatchMode('standard'));
document.getElementById('m-mode-workflow').addEventListener('click', () => setDispatchMode('workflow'));
// Schedule "When" picker: each change re-evaluates which rows show + Save validity.
document.getElementById('m-sch-cadence').addEventListener('change', syncWhenRows);
document.getElementById('m-sch-at').addEventListener('input', syncScheduleGo);
document.getElementById('m-sch-time').addEventListener('input', syncScheduleGo);
document.getElementById('m-sch-weekdays').addEventListener('change', syncScheduleGo);
document.querySelectorAll('#m-sch-days .day-toggle').forEach((b) => b.addEventListener('click', () => {
  const on = !b.classList.contains('on');
  b.classList.toggle('on', on);
  b.setAttribute('aria-pressed', on ? 'true' : 'false');
  syncScheduleGo();
}));
document.querySelectorAll('#m-sch-action .sched-action-btn').forEach((b) =>
  b.addEventListener('click', () => setScheduleAction(b.dataset.action)));
document.getElementById('m-sch-target').addEventListener('change', syncScheduleGo);
document.getElementById('m-sch-message').addEventListener('input', syncScheduleGo);
document.getElementById('m-cwd').addEventListener('input', () => { syncWorktreeFields(); requestFolderBrowse(); });
document.getElementById('m-intent').addEventListener('input', () => { refreshWorktreeDefaults(); validateWorktree(); });
document.getElementById('m-intent-copy').addEventListener('click', () => copyPrompt(document.getElementById('m-intent').value));
// Strip disallowed chars as you type, preserving the cursor (1:1 → '-').
function wtSanitize(el, re) {
  const pos = el.selectionStart, cleaned = el.value.replace(re, '-');
  if (cleaned !== el.value) { el.value = cleaned; el.setSelectionRange(pos, pos); }
}
document.getElementById('m-wt-branch').addEventListener('input', (e) => { wtSanitize(e.target, /[^a-zA-Z0-9-]/g); wtBranchEdited = true; refreshWorktreeDefaults(); validateWorktree(); });
document.getElementById('m-wt-folder').addEventListener('input', (e) => { wtSanitize(e.target, /[^a-zA-Z0-9/._~-]/g); wtFolderEdited = true; });
document.getElementById('m-model').addEventListener('change', () => {
  modelEdited = true;
  const sel = document.getElementById('m-model');
  const agent = sel.options[sel.selectedIndex]?.dataset.agent ?? 'claude';
  autoCompactTokens = normalizeAutoCompactPresetForAgentChange(autoCompactTokens, autoCompactAgent, agent);
  autoCompactAgent = agent;
  populateEffortSelect();
  syncRuntimeToggle();
  syncAutoCompactPresets();
  rememberDispatchPick();
  // A contribution drawing a per-agent control needs the agent swap.
  syncDispatchExtFields();
});
// And the runtime choice, for a contribution that reacts to it (its update
// sees ctx.draft.runtime, a function `hides` the same draft).
document.getElementById('m-runtime').addEventListener('change', () => {
  if (!dispatchDeck) return;
  populateModelSelect();
  dispatchModelPicker?.sync();
  renderWorktreeState();
});
document.getElementById('m-runtime').addEventListener('change', syncRuntimeToggle);
document.getElementById('m-runtime').addEventListener('change', syncDispatchExtFields);
for (const id of ['m-codex-approve-for-me', 'm-codex-bypass']) {
  document.getElementById(id).addEventListener('change', () => syncCodexPolicyControls(document.getElementById('m-codex-policy-row')));
}
document.getElementById('m-auto-compact-presets').addEventListener('click', (e) => {
  const button = e.target.closest('.auto-compact-preset');
  if (!button) return;
  autoCompactTokens = button.dataset.autoCompactTokens === '' ? undefined : Number(button.dataset.autoCompactTokens);
  const sel = document.getElementById('m-model');
  autoCompactAgent = sel.options[sel.selectedIndex]?.dataset.agent ?? 'claude';
  syncAutoCompactPresets();
});
document.getElementById('m-effort').addEventListener('change', () => { effortEdited = true; rememberDispatchPick(); syncDispatchExtFields(); });
dispatchModelPicker = createDispatchModelPicker({
  root: document.getElementById('m-model-picker'),
  storage: (() => { try { return localStorage; } catch { return null; } })(),
  agents: () => dispatchAgentList(),
  read: () => {
    const model = document.getElementById('m-model');
    return { agent: model.options[model.selectedIndex]?.dataset.agent ?? 'claude', model: model.value, effort: document.getElementById('m-effort').value };
  },
  select: (pick) => {
    const model = document.getElementById('m-model');
    model.selectedIndex = [...model.options].findIndex((o) => o.value === pick.model && o.dataset.agent === pick.agent);
    model.dispatchEvent(new Event('change', { bubbles: true }));
    const effort = document.getElementById('m-effort');
    effort.value = pick.effort;
    effort.dispatchEvent(new Event('change', { bubbles: true }));
  },
});
enhanceSelects(document.getElementById('modal'));
// ⌘Enter / ⌘1–⌘3 / Escape are `dispatch.*` registry bindings (see registerCoreBindings).
(() => {
  const input = document.getElementById('m-cwd');
  const box = document.getElementById('folder-suggest');
  input.addEventListener('focus', () => { suggestIndex = -1; suggestWanted = true; requestFolderBrowse(); renderFolderSuggest(); });
  input.addEventListener('input', () => { suggestIndex = -1; suggestWanted = true; renderFolderSuggest(); });
  // Picking a folder leaves the caret inside it (trailing '/') and prefetches its
  // children, but closes the list so it doesn't cover the launch buttons. A click
  // in the field, a keystroke or ArrowDown re-opens it on those children, so a deep
  // path is still reachable by repeated selection.
  function pickFolder(path) {
    input.value = `${path.replace(/\/+$/, '')}/`;
    fsProbed = null; fsFolders = [];
    hideFolderSuggest();
    requestFolderBrowse();
    syncWorktreeFields();
  }
  function reopenFolderSuggest() { suggestIndex = -1; suggestWanted = true; renderFolderSuggest(); }
  // Focus stays in the field after a pick, so a click there fires no focus event.
  input.addEventListener('mousedown', () => { if (document.activeElement === input && !suggestWanted) reopenFolderSuggest(); });
  input.addEventListener('blur', () => setTimeout(hideFolderSuggest, 120)); // let a click land first
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' && !suggestWanted) { e.preventDefault(); reopenFolderSuggest(); return; }
    if (box.classList.contains('hidden')) return;
    const items = [...box.querySelectorAll('.suggest-item')];
    if (e.key === 'ArrowDown') { e.preventDefault(); suggestIndex = Math.min(suggestIndex + 1, items.length - 1); renderFolderSuggest(); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); suggestIndex = Math.max(suggestIndex - 1, 0); renderFolderSuggest(); }
    else if (e.key === 'Enter' && suggestIndex >= 0 && !e.metaKey && !e.ctrlKey) { e.preventDefault(); pickFolder(items[suggestIndex].dataset.path); }
    else if (e.key === 'Delete' && e.shiftKey && items[suggestIndex]?.querySelector('.suggest-remove')) { e.preventDefault(); hideRecentFolder(items[suggestIndex].dataset.path); renderFolderSuggest(); }
    // Tab completes to the highlighted folder (or the top one if none is highlighted).
    else if (e.key === 'Tab' && !e.shiftKey && items.length) { e.preventDefault(); pickFolder(items[Math.max(suggestIndex, 0)].dataset.path); }
    else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); hideFolderSuggest(); } // first Esc closes the dropdown, not the dialog
  });
  box.addEventListener('mousedown', (e) => {
    const item = e.target.closest('.suggest-item');
    if (!item) return;
    e.preventDefault(); // keep focus; avoids the blur-hide race
    if (e.target.closest('.suggest-remove')) { hideRecentFolder(item.dataset.path); renderFolderSuggest(); return; }
    pickFolder(item.dataset.path);
  });
})();

// --- Schedules panel ---
// A list-only surface over graph.schedules: toggle/run-now/delete act in place
// (their schedule-* control messages rebuild the graph, which re-renders the list);
// New/Edit hand off to #modal in schedule mode and round-trip back here.
const schedulesModal = document.getElementById('schedules-modal');
function openSchedulesPanel() { schedulesModal.classList.remove('hidden'); renderSchedules(); }
function closeSchedulesPanel() { schedulesModal.classList.add('hidden'); }

function renderSchedules() {
  const el = document.getElementById('schedules-list');
  if (!el) return;
  const list = [...(latestSchedules.schedules || []), ...remoteBoard.schedules];
  if (!list.length) {
    el.innerHTML = '<div class="sched-empty">No schedules yet. Create one to launch, resume, or message a session on a one-off or recurring cadence.</div>';
    return;
  }
  const labelFor = (deckId) => (id) => latestSessions.find((x) => x.sessionId === id && (!deckId || x.deckId === deckId))?.label;
  const rowHtml = (s) => {
    const remote = Boolean(s.deckId);
    const meta = [cadenceSummary(s.when), truncate(actionSummary(s.action, labelFor(s.deckId)), 44)].filter(Boolean).join(' · ');
    const next = s.enabled ? formatNextRun(s.nextRunAt, Date.now()) : '';
    const badge = s.missed ? '<span class="sched-badge">missed</span>' : '';
    const nextHtml = s.enabled
      ? `<span class="sched-next">${esc(next) || '—'}</span>`
      : '<span class="sched-next off">disabled</span>';
    // Another deck's schedule is edited from that deck's own board: the
    // editor's folders, tasks and agents are this deck's.
    const edit = remote ? '' : '<button class="sched-edit" title="Edit" aria-label="Edit">✎</button>';
    return `<div class="sched-row${s.enabled ? '' : ' disabled'}${s.deckUnreachable ? ' deck-unreachable' : ''}" data-id="${esc(s.id)}">
      <label class="sched-enable" title="${s.enabled ? 'Disable' : 'Enable'}"><input type="checkbox" ${s.enabled ? 'checked' : ''}${s.deckUnreachable ? ' disabled' : ''} /></label>
      <div class="sched-main">
        <div class="sched-name">${esc(s.name)}${badge}</div>
        <div class="sched-meta">${esc(meta)}</div>
      </div>
      ${nextHtml}
      <div class="sched-actions">
        <button class="sched-run" title="Run now" aria-label="Run now">▶</button>
        ${edit}
        <button class="sched-del" title="Delete" aria-label="Delete">✕</button>
      </div>
    </div>`;
  };
  // With more than one deck, each deck's schedules sit under its name.
  if (ownTaskDeck) {
    const groups = [{ ...ownTaskDeck, rows: latestSchedules.schedules || [] }];
    for (const s of remoteBoard.schedules) {
      let g = groups.find((x) => x.deckId === s.deckId);
      if (!g) groups.push(g = { deckId: s.deckId, deckName: s.deckName, deckColour: s.deckColour, deckUnreachable: s.deckUnreachable, rows: [] });
      g.rows.push(s);
    }
    el.innerHTML = groups.filter((g) => g.rows.length).map((g) => `<div class="sched-deck"${g.deckColour ? ` style="--deck-colour:${esc(g.deckColour)}"` : ''}>
      <div class="sched-deck-name">${esc(g.deckName)}${g.deckUnreachable ? ' · unreachable' : ''}</div>
      ${g.rows.map(rowHtml).join('')}
    </div>`).join('');
  } else el.innerHTML = list.map(rowHtml).join('');
  const byId = (id) => list.find((s) => s.id === id);
  el.querySelectorAll('.sched-row').forEach((row) => {
    const id = row.dataset.id;
    row.querySelector('.sched-enable input').addEventListener('change', (e) =>
      send({ type: 'schedule-toggle', id, enabled: e.target.checked }));
    row.querySelector('.sched-run').addEventListener('click', () => {
      if (send({ type: 'schedule-run-now', id })) toast(`Running "${byId(id)?.name || 'schedule'}" now…`, false, { snooze: false });
    });
    row.querySelector('.sched-edit')?.addEventListener('click', () => {
      closeSchedulesPanel();
      openScheduleEditor(byId(id));
    });
    row.querySelector('.sched-del').addEventListener('click', () => {
      const name = byId(id)?.name || 'schedule';
      if (send({ type: 'schedule-delete', id })) toast(`Schedule "${name}" deleted`, false, { snooze: false });
    });
  });
}

document.getElementById('usage-btn').addEventListener('click', openUsagePanel);
document.getElementById('schedules-btn').addEventListener('click', openSchedulesPanel);
document.getElementById('schedules-close').addEventListener('click', closeSchedulesPanel);
document.getElementById('schedules-new').addEventListener('click', () => { closeSchedulesPanel(); openScheduleEditor(null); });
schedulesModal.addEventListener('keydown', (e) => { if (e.key === 'Escape') { e.preventDefault(); closeSchedulesPanel(); } });
schedulesModal.addEventListener('mousedown', (e) => { if (e.target === schedulesModal) closeSchedulesPanel(); });

function onScheduleFired(msg) {
  const viewSession = () => {
    pendingScheduledFocus = { card: cardOf(msg.sessionId), expiresAt: Date.now() + 8000 };
    tryFulfillScheduledFocus();
  };
  if (msg.focus === true && msg.sessionId) {
    viewSession();
    return;
  }
  const name = msg.name && msg.name !== 'Untitled schedule'
    ? msg.name
    : latestSessions.find((s) => s.sessionId === msg.sessionId)?.label || msg.label || msg.sessionId?.slice(0, 8) || 'Untitled schedule';
  notifications.show('core_schedules', {
    id: String(++scheduleNotificationId),
    title: `Scheduled "${name}" started`,
    actions: msg.sessionId ? [{ id: 'view', label: 'View session', primary: true }] : [],
  }).then((answer) => {
    if (answer === 'view' && msg.sessionId) viewSession();
  });
}

function tryFulfillScheduledFocus() {
  if (!pendingScheduledFocus) return;
  if (Date.now() >= pendingScheduledFocus.expiresAt) {
    pendingScheduledFocus = null;
    return;
  }
  if (!sessionByCard(pendingScheduledFocus.card)?.managed) return;
  const target = pendingScheduledFocus.card;
  pendingScheduledFocus = null;
  if (isDiffPanelOpen()) closeDiffPanel();
  disarmChatHandoff();
  setSessionView(target, 'terminal');
  selectionBeforeView = null;
  if (currentView !== 'grid') setView('grid');
  if (maximized) setMaximized(false);
  boardOpen.drop();
  pendingSelect = null;
  landOnCard(target, { diff: false, onClose: null }, selectSession);
}

// --- deck connection ---
// The deck only sends a state frame when something in it changed (server/deck/state.js),
// so an idle board can go minutes without one. What the board draws still moves
// with the clock — "5m ago" tags, a comment-less snooze waking, a finished
// sub-agent leaving the recent window — so after this long without a frame the
// last graph is re-applied as-is, which is exactly what an unchanged server tick
// used to do.
const IDLE_REAPPLY_MS = 30000;
let idleReapply = null;
function armIdleReapply() {
  clearTimeout(idleReapply);
  idleReapply = setTimeout(() => {
    applyDecks();
    armIdleReapply();
  }, IDLE_REAPPLY_MS);
}
let deckStatus = 'connecting';
// The own deck's last graph, before the other decks' sessions join it.
let ownGraph = null;
let ownCompatFields = null;
// The own deck's last `ext` state map, for api.decks().
let ownExt = null;
// The board server's deck list (decks.js createDeckList); the own deck first.
let deckEntries = [];
const deck = createDeckClient({
  onStatus: (status) => {
    const was = deckStatus;
    deckStatus = status;
    if (was === 'incompatible') hideSystemBanner();
    syncStandingBanner();
    syncDeckControls();
    if (deckEntries.length > 1) applyDecks();
    else syncExtDecks();
    remountDecksPanel();
  },
  onState: (frame) => {
    boardDeckId = deck.descriptor()?.deckId || boardDeckId;
    ownExt = frame.ext && typeof frame.ext === 'object' ? frame.ext : null;
    slots.setExtState(frame.ext);
    ownGraph = stampDeck(stateToGraph(frame), boardDeckId);
    ownCompatFields = frame.compat?.sessionFields || null;
    applyDecks();
    armIdleReapply();
  },
  onEvent: (frame) => onDeckMessage(frame.data),
  // A #view=search deep link runs setView before this socket exists, so its
  // index-status request is dropped. Re-issue it on open — which also refreshes
  // the view after a reconnect.
  onOpen: () => { slots.connected(); dialogReporter.resend(); if (currentView === 'search') onEnterSearchView(); },
  onClose: () => chatView.onConnectionClosed(),
});
// Tells the server how many dialogs are open, so an unattended restart waits
// for them to close instead of reloading over what the human is typing.
const dialogReporter = createDialogReporter({ doc: document, send: (frame) => deck.signal(frame) });
// An extension's use of a board adapter, reported to the deck as telemetry.
setLegacyReporter((surface, ext) => deck.act('deck.deprecation', { args: { surface, ext } }).then((r) => r.ok || r.error?.code === 'unsupported' || r.error?.code === 'invalid'));
const DECK_CACHE_PREFIX = 'aw-deck-cache-';
const remoteDeckCache = {
  get: (entry) => { try { return JSON.parse(localStorage.getItem(DECK_CACHE_PREFIX + entry.id) || 'null'); } catch { return null; } },
  set: (entry, value) => { try { localStorage.setItem(DECK_CACHE_PREFIX + entry.id, JSON.stringify(value)); } catch {} },
  drop: (entry) => { try { localStorage.removeItem(DECK_CACHE_PREFIX + entry.id); } catch {} },
};
const remoteDecks = createRemoteDecks({
  ownDeckId: () => boardDeckId,
  cache: remoteDeckCache,
  onChange: () => { applyDecks(); remountDecksPanel(); refreshDeckPicker(); },
  onEvent: (deckId, frame) => onRemoteDeckMessage(deckId, frame.data),
});
let cloudConnection = null;
const deckList = createDeckList({
  onList: (list, gateway) => {
    if (gateway !== (cloudConnection?.gateway ?? null)) cloudConnection = gateway ? { gateway } : null;
    deckEntries = list;
    remoteDecks.sync(list);
    applyDecks();
    remountDecksPanel();
  },
});
const ownDeckEntry = () => deckEntries.find((e) => e.own) || { id: OWN_ENTRY, own: true, name: '', colour: null };
// Every deck on the board as the deck list and settings show it: the own deck
// first, then each other deck in list order.
function boardDecks() {
  const own = ownDeckEntry();
  return [
    { id: own.id, entry: own, own: true, deckId: boardDeckId, status: deckStatus, live: Boolean(ownGraph), descriptor: deck.descriptor(), ext: ownExt, name: deckLabel(own, deck.descriptor()), colour: deckColour(own.colour), duplicate: null },
    ...remoteDecks.list(),
  ];
}
const deckNameOf = (deckId) => boardDecks().find((d) => d.deckId === deckId)?.name || 'That deck';
function applyDecks() {
  syncExtDecks();
  refreshDeckSettings();
  deckSettingsPanels.refresh();
  if (!ownGraph) return;
  const [own, ...remotes] = boardDecks();
  const multi = deckEntries.length > 1;
  remoteBoard = remoteTaskView(multi ? remotes : []);
  ownTaskDeck = multi ? { deckId: boardDeckId, deckName: own.name, deckColour: own.colour } : null;
  const merged = mergeDeckGraphs({ ...own, graph: ownGraph }, remotes, { multi });
  applyGraph(restoreCompat(merged, ownCompatFields, withCompatFields, (r) => r.deckId === boardDeckId));
}
// Hands every board half the decks that report its extension (api.decks()).
function syncExtDecks() {
  slots.setExtDecks(extensionDecks(boardDecks(), boardApiWanted));
}
function clientForDeck(deckId) {
  return !deckId || deckId === boardDeckId ? deck : remoteDecks.clientFor(deckId);
}
// Where a deck's API is: the own deck's loopback port, or the URL another
// deck was added by. Null for a deck no longer on the board.
export function originForDeck(deckId) {
  return !deckId || deckId === boardDeckId ? deckOrigin() : remoteDecks.originFor(deckId);
}
// A card is disabled while its deck is not connected; its last state stays.
const cardUnreachable = (card) => Boolean(sessionByCard(card)?.deckUnreachable) || (deckIdOf(card) && !clientForDeck(deckIdOf(card)));
function withDeckContext(deckId, fn) {
  const was = msgDeckId;
  msgDeckId = deckId && deckId !== boardDeckId ? deckId : null;
  try { fn(); } finally { msgDeckId = was; }
}
// The card a person last opened a menu on: when two decks hold the same
// session id, a call naming it bare goes to this card's deck.
let actingCard = null;
const deckForCall = (sessionId, card = null) => routeDeck({
  card, sessionId, sessions: latestSessions, hint: actingCard || selectedCard, context: msgDeckId, own: boardDeckId, deckIdOf,
});
// Whether the card's deck can do `action` for it: it advertises the action,
// the card does not list it as unsupported, and (for another deck than the
// board's own) it is connected.
const canAct = (action, s = null) => {
  const client = clientForDeck(s?.deckId);
  if (!client || (client !== deck && client.status() !== 'ready')) return false;
  return client.supports(action, s);
};
// Board-wide controls name their action in data-deck-action. Before the first
// handshake answers, nothing is hidden.
function syncDeckControls() {
  const known = deckStatus === 'ready' || deckStatus === 'incompatible';
  for (const el of document.querySelectorAll('[data-deck-action]')) {
    el.classList.toggle('deck-unsupported', known && !canAct(el.dataset.deckAction));
  }
}

// Sends a control message as its deck action. Returns false, sending nothing,
// when the deck is not connected or does not offer the action. The reply a
// handler makes is the result's data and goes through the same ladder as an
// event; a refused or failed action arrives there as an `error`.
// `card` (a card key) names the card the message is about, which decides the
// deck it goes to; without it the session id does (deckForCall).
export function send(obj, extId = null) {
  const { card = null, deck: toDeck = null, ...named } = obj || {};
  // A task or schedule id names its deck (decks.js scopeCall); a call that
  // would move a session or task onto another deck's is refused here.
  const scope = scopeCall(named);
  let deckId = deckForCall(named.sessionId, card);
  const owner = scope.deckId === undefined ? deckId : scope.deckId || boardDeckId;
  if (!toDeck && (scope.conflict || ((card || named.sessionId) && deckId !== owner))) {
    toast('Tasks stay on their own deck: move it to a task on the same deck', true, { snooze: false });
    return false;
  }
  // An extension's frame may name its deck outright (`deck`, slots checks it).
  deckId = toDeck || owner;
  const frame = scope.frame;
  const call = toActionCall(frame, extId);
  if (!call) return false;
  const client = clientForDeck(deckId);
  if (!client || !client.canSend(call.action)) {
    if (client === deck) { if (deckStatus === 'ready') toast(`This deck does not offer ${call.action}`, true); }
    else toast(client?.status() === 'ready' ? `${deckNameOf(deckId)} does not offer ${call.action}` : `${deckNameOf(deckId)} is unreachable`, true);
    return false;
  }
  const remote = deckId && deckId !== boardDeckId ? deckId : null;
  client.act(call.action, call).then((r) => withDeckContext(deckId, () => {
    if (r.ok) { if (r.data && typeof r.data.type === 'string' && !deckSettingsPanels.note(remote, r.data)) onDeckMessage(scopeReply(r.data, remote)); }
    else onDeckMessage({ type: 'error', message: r.error?.message || 'The action failed' });
  }));
  return true;
}
// An action sent to one deck by its id, whatever session it names.
export function deckActOn(deckId, action, opts = {}) {
  const client = clientForDeck(deckId);
  if (!client) return Promise.resolve({ ok: false, data: null, error: { code: 'failed', message: 'That deck is not on this board' } });
  return client.act(action, opts);
}
export function deckAct(action, { card = null, ...opts } = {}) {
  const client = clientForDeck(deckForCall(opts.session, card));
  if (!client) return Promise.resolve({ ok: false, data: null, error: { code: 'failed', message: 'That deck is not on this board' } });
  return client.act(action, opts);
}
// What another deck may tell the board: news about its own sessions. Its
// settings, extensions and updates are its own and stay off this board.
const REMOTE_DECK_MESSAGES = new Set([
  'notify', 'diff', 'diff-comments-result', 'pr-checks', 'pr-merge', 'pr-dirty', 'pr-unresolved',
  'auto-archived', 'archived', 'archive-unpushed', 'worktree-removed', 'container-stopped', 'branch-deleted', 'branch-delete-blocked',
  'forked', 'resume-needs-dir', 'open-terminal', 'subagent-detail', 'chat', 'message-result',
  'paste-image-result', 'interrupt-restore', 'model-set', 'error',
  'schedule-fired', 'schedule-error', 'schedule-missed',
]);
function onRemoteDeckMessage(deckId, msg) {
  if (deckSettingsPanels.note(deckId, msg)) return;
  if (!msg || (!REMOTE_DECK_MESSAGES.has(msg.type) && !String(msg.type).startsWith('ext:'))) return;
  withDeckContext(deckId, () => onDeckMessage(msg));
}
function remountDecksPanel() {
  const el = document.getElementById('settings-decks');
  if (el) mountDecksPanel(el, decksPanelBridge);
}
async function connectConfiguredDeck() {
  const attempt = cloudConnection;
  if (!attempt || attempt.busy) return;
  const saved = deckEntries.find((entry) => entry.cloud);
  attempt.busy = true;
  attempt.error = '';
  const progress = (message) => { attempt.message = message; remountDecksPanel(); };
  progress('Checking cloud deck access…');
  try {
    await connectCloudDeck(attempt.gateway, progress);
    if (attempt === cloudConnection) await deckList.change({ op: 'register-cloud', gateway: attempt.gateway });
  } catch (err) {
    attempt.error = err.message;
  } finally {
    // A new gateway sign-in may represent a different developer at this URL.
    if (saved && cloudConnection === attempt) remoteDecks.reopen(saved.id);
    attempt.busy = false;
    attempt.message = '';
    remountDecksPanel();
  }
}
const decksPanelBridge = {
  decks: boardDecks,
  cloud: () => cloudConnection,
  connectCloud: connectConfiguredDeck,
  change: (op) => deckList.change(op),
  toast,
};
function connect() {
  deck.start();
  deckList.start();
}
function onDeckMessage(msg) {
  if (!msg || typeof msg.type !== 'string') return;
  // A `config` is the first frame of every connect, so it is also how the board
  // learns a restart finished: the pending install/removal notes describe a
  // boot snapshot that has just been replaced, and the process holding them is
  // gone either way.
  if (msg.type === 'config') {
    sessionsDir = msg.sessionsDir || '';
    homeDir = msg.homeDir || '';
    canRestartServer = Boolean(msg.canRestart);
    extRestarting = false;
    noteConfigUpdate(msg);
    extPendingRemoval.clear();
    extPendingInstall = '';
    remountExtensions();
    extConsent.reconnected();
    queryExtInstallPending();
    // canRestart decides whether the restart banner offers its button.
    if (restartPendingExts.length) syncStandingBanner();
  }
  // Sent on EVERY connect (before the first graph); the loader is idempotent
  // per id, so a reconnect registers nothing twice. Not awaited — an
  // extension that fails to load is logged and dropped, never the board's
  // problem. A render is asked for once something new registered, since the
  // first graph may already have been applied while the module was in flight.
  else if (msg.type === 'extensions') { deck.refresh().then(() => { syncDeckControls(); syncClientExtensions(); syncExtDecks(); }); extClientManifest = Array.isArray(msg.list) ? msg.list : []; hostApiVersion = typeof msg.version === 'string' ? msg.version : null; noteExtClientFacts(extClientManifest); syncClientExtensions(); }
  // An extension's server half talking to its own browser half: host.broadcast
  // FORCES the frame's type to `ext:<its own id>` (host-api/v1.js), so the
  // prefix can never collide with a core type and the id in it is the whole
  // address. slots.dispatchMessage fails closed — only listeners that
  // extension's own module subscribed are called, and an unknown or unloaded
  // id reaches nothing. This branch is the whole reason such a frame is no
  // longer dropped off the end of this ladder.
  else if (typeof msg.type === 'string' && msg.type.startsWith('ext:')) slots.dispatchMessage(msg, { deck: msgDeckId });
  // Success is silent on purpose: the model chip changes on the next turn, off
  // the transcript, which is real confirmation rather than this reply's
  // optimism. Only a refusal needs saying, because nothing else would show it.
  // The install/update flow. Progress is broadcast (so a second tab watching
  // the same install follows it) and the terminal phases are ALSO replied, so
  // the modal never depends on a broadcast it might have missed.
  else if (msg.type === 'ext-install-progress') {
    const consent = extConsent.progress(msg);
    if (consent === 'query') queryExtInstallPending();
    else if (consent === 'close') closeExtConsent?.();
    extInstallProgress = progressText(msg.phase, msg);
    extInstallPhase = msg.phase;
    if (msg.phase === 'failed' || msg.phase === 'cancelled' || msg.phase === 'done') extInstallBusy = false;
    if (TRANSIENT_PROGRESS_PHASES.has(msg.phase)) {
      if (msg.phase === 'done' && extRestartOnDone) extRestartAfterUpdates = true;
      extRestartOnDone = false;
    }
    if (TRANSIENT_PROGRESS_PHASES.has(msg.phase)) clearExtTransientLater();
    remountExtensions();
    if (TRANSIENT_PROGRESS_PHASES.has(msg.phase)) runNextExtUpdate();
  }
  else if (msg.type === 'ext-install-disclosure') openExtConsent(msg);
  // The server refused it — the extension needs a host API this Agent Wrangler server does
  // not serve. Nothing changed on disk. An update's reason replaces its update
  // button (hasUpdate) and sits on its row until the next check; the `failed`
  // progress broadcast already carries the same line for a fresh install.
  else if (msg.type === 'ext-install-incompatible') {
    if (msg.update) extUpdateStatuses[msg.id] = { ...extUpdateStatuses[msg.id], incompatible: msg.message };
    remountExtensions();
  }
  else if (msg.type === 'ext-install-done') {
    extInstallBusy = false;
    // An install is live now — the server registers and activates it in
    // process, and re-announces, so its client half arrives on its own. Only
    // an UPDATE of an already-registered id still needs the restart (two
    // versions of one extension must never run at once), and only that case
    // leaves a pending-install row with its restart button.
    if (msg.installed) {
      extPendingInstall = msg.restartRequired ? msg.id : '';
      // Reinstalling an id uninstalled earlier in THIS process: only a `config`
      // frame clears the removal set, so without this the freshly installed —
      // and live — row comes back struck through under its own "Uninstalled"
      // note, and keeps the head's restart button up for a removal that has
      // been superseded.
      extPendingRemoval.delete(msg.id);
      // The row's "a newer commit is available" note came from the last check
      // and nothing else refreshes it — not this frame, not the restart (the
      // page survives it), and not the transient timer, which keeps `behind`
      // on purpose. Left in place it re-offers the update just applied, and a
      // second Update clones the same sha again.
      delete extUpdateStatuses[msg.id];
      if (extBgUpdates) extBgUpdates = { ...extBgUpdates, extensions: extBgUpdates.extensions.filter((e) => e.id !== msg.id) };
      remountUpdatePanel();
      // `automatic`: the update tick applied it for an extension that opted
      // in, and every tab is told, so the restart button is up wherever the
      // human looks next.
      if (msg.automatic) toast(`Auto-updated ${msg.id}. ${canRestartServer ? EXT_AUTO_RESTART_NOTE : EXT_RESTART_NOTE}`);
      else if (msg.restartRequired) toast(`Installed ${msg.id}. ${EXT_RESTART_NOTE}`);
      else if (msg.active === false) toast(`Installed ${msg.id}. Turn it on to start it.`);
      else toast(`Installed ${msg.id} and live. Running sessions pick up its tools when they next resume.`);
    }
    remountExtensions();
  }
  else if (msg.type === 'ext-uninstall-done') {
    extPendingRemoval.add(msg.id);
    toast(`Uninstalled ${msg.id}. ${EXT_UNINSTALL_RESTART_NOTE}`);
    remountExtensions();
  }
  else if (msg.type === 'ext-browse-results') {
    extBrowse = { loading: false, repos: Array.isArray(msg.repos) ? msg.repos : [], error: msg.error || '' };
    remountExtensions();
  }
  else if (msg.type === 'ext-updates') {
    extUpdateStatuses = Object.fromEntries((msg.extensions || []).map((e) => [e.id, e]));
    extUpdatesCheckedAt = Date.now();
    extChecking = false;
    clearExtTransientLater();
    remountExtensions();
  }
  else if (msg.type === 'ext-update-status') applyExtUpdateStatus(msg);
  else if (msg.type === 'update-status') { applyUpdateStatus(msg); updatePhase = 'status'; remountUpdatePanel(); }
  // `extensions`: the restart loads auto-applied extension updates only.
  else if (msg.type === 'update-applied') { updatePhase = 'restarting'; if (msg.extensions) extRestarting = true; remountUpdatePanel(); remountExtensions(); }
  else if (msg.type === 'install-drift') { installDrift = msg.drift || null; remountUpdatePanel(); }
  else if (msg.type === 'update-error') { updatePhase = 'error'; updateError = msg.message || ''; remountUpdatePanel(); }
  // The board is about to lose this socket; ws.onclose already retries every
  // 1.5s, so the panel only has to keep saying "Restarting…" until it is back.
  else if (msg.type === 'restart-status') noteRestartStatus(msg);
  else if (msg.type === 'restart-ack') { extRestarting = true; remountExtensions(); remountUpdatePanel(); }
  else if (msg.type === 'model-set') { if (!msg.ok) toast(msg.reason || 'Could not switch model.'); }
  else if (msg.type === 'agents') { setProviderMetadata(msg.providers || msg.agents); if (Array.isArray(msg.agents) && msg.agents.length) { availableAgents = msg.agents; slots.agentsChanged(availableAgents); setBackgroundModelOptions(availableAgents); } populateModelSelect(); }
  else if (msg.type === 'notify') notify(msg.session);
  else if (msg.type === 'diff') onDiff(msg);
  else if (msg.type === 'diff-comments-result') onDiffCommentsResult(msg);
  else if (msg.type === 'pr-checks') onPrChecks(msg);
  else if (msg.type === 'pr-merge') onPrMerge(msg);
  else if (msg.type === 'pr-dirty') onPrDirty(msg);
  else if (msg.type === 'pr-unresolved') onPrComments(msg);
  else if (msg.type === 'schedule-fired') onScheduleFired(msg);
  else if (msg.type === 'schedule-error') toast(`Schedule "${msg.name}" failed: ${msg.message}`, true);
  else if (msg.type === 'prepare-warnings') toastLaunchWarnings(msg.warnings || []);
  else if (msg.type === 'schedule-missed') toast(`Schedule "${msg.name}" was overdue and skipped`, true);
  else if (msg.type === 'snooze-wake-error') toast(`Auto-wake failed for "${msg.label}" — the snooze was cleared`, true);
  else if (msg.type === 'wake-refused') toast(`Couldn't wake "${msg.label}" for new mail: ${msg.message}`, true);
  else if (msg.type === 'pr-wake-error') toast(`Couldn't wake "${msg.label}" for PR #${msg.number}: ${msg.message}`, true, prAlertToastOptions());
  else if (msg.type === 'fd-warning') {
    // #system-banner is one slot, so the producers have to take turns: an
    // fd leak is the most urgent and wins while it is active, and clearing it
    // re-asserts the quarantine or rollback line (which is otherwise never
    // redrawn) rather than leaving the slot blank.
    fdBannerActive = Boolean(msg.active);
    if (msg.active) showSystemBanner(`⚠ Server open file count is climbing (currently ${msg.count}) — possible leak, check server logs`, { level: msg.level, kind: 'fd' });
    else {
      hideSystemBanner();
      syncStandingBanner();
    }
  }
  else if (msg.type === 'auto-archived') archivedToast(msg.session.sessionId, `${msg.session.label} exited — archived`, msg.session.worktree);
  // The "Kill jobs & archive" outcome — the immediate toast in archiveSession()
  // already fired; this replaces it once the nudge/wait/teardown actually finish.
  else if (msg.type === 'archive-unpushed') {
    confirmDialog({
      title: 'Unpushed commits',
      body: unpushedBody(msg.unpushed || []),
      okLabel: 'Archive anyway',
      danger: true,
    }).then((result) => {
      if (result === 'ok') send({ ...msg.request, allowUnpushed: true });
      else toast('Archive cancelled — nothing was changed.', false, { snooze: false });
    });
  }
  else if (msg.type === 'archived' && msg.plain) {
    archivedToast(msg.sessionId, 'Session archived', latestSessions.find((x) => x.sessionId === msg.sessionId)?.worktree || null);
  }
  else if (msg.type === 'archived') {
    const worktree = latestSessions.find((x) => x.sessionId === msg.sessionId)?.worktree || null;
    const archivedIds = [msg.sessionId, ...(msg.childIds || [])];
    archivedToast(msg.sessionId, msg.unclean
      ? 'Archived — the background job may have been interrupted uncleanly'
      : 'Background jobs stopped — archived cleanly', worktree, archivedIds);
  }
  else if (msg.type === 'task-created') onTaskCreated(msg);
  // The single toast for task-archive (no separate immediate one when the task
  // had no live sessions — see archiveTask() — so this never double-fires).
  else if (msg.type === 'task-archived') {
    const n = msg.archivedSessions || 0;
    const sessionsNote = n > 0 ? ` (${n} session${n > 1 ? 's' : ''})` : '';
    toast(msg.unclean
      ? `Task archived${sessionsNote} — a background job may have been interrupted uncleanly`
      : `Task archived${sessionsNote}`, false, {
      label: 'Restore task',
      duration: 10000,
      // Force through, no dialog — this is an immediate undo of the action the
      // user just took, so it restores the task AND every session it just
      // cascaded. The deliberate "task only vs. task + sessions" choice only
      // applies later, from Search's archived rows (see restoreTaskWithPrompt).
      onClick: () => send({ type: 'task-unarchive', taskId: msg.taskId, restoreSessions: true }),
    });
  }
  // Nav signal for a task restore (toast or Search): jump back to the board
  // and halo the tile, decoupled from the slower per-session resumes a
  // restoreSessions:true restore may still be doing in the background.
  else if (msg.type === 'task-unarchived') {
    setView('grid');
    flashRestoredTask(msg.taskId);
  }
  else if (msg.type === 'worktree-removed') {
    const card = cardOf(msg.sessionId);
    if (msg.branchExists) toast('Worktree removed', false, { actions: [{ label: 'Delete branch', onClick: () => send({ type: 'branch-delete', sessionId: msg.sessionId, card }) }], duration: 15000 });
    else toast('Worktree removed', false, { snooze: false });
  }
  else if (msg.type === 'container-stopped') toast(msg.stopped ? 'Container stopped' : 'No running container to stop', false, { snooze: false });
  else if (msg.type === 'branch-deleted') toast(`Branch ${msg.branch} deleted`, 'success', { snooze: false });
  else if (msg.type === 'branch-delete-blocked') {
    const card = cardOf(msg.sessionId);
    confirmDialog({
      title: 'Branch has unmerged commits',
      body: `Git wouldn't delete branch ${msg.branch}:\n\n${msg.reason}\n\nForce-delete it anyway? Its unmerged commits will be lost.`,
      okLabel: 'Force delete',
    }).then((result) => { if (result === 'ok') send({ type: 'branch-delete', sessionId: msg.sessionId, force: true, card }); });
  }
  else if (msg.type === 'forked') { setPendingSelect(cardOf(msg.sessionId)); tryFulfillPending(); }
  // Search adopted an off-board conversation onto the board (or found it already
  // had a card). The card id is minted server-side, so this reply is the first
  // moment the view knows what to jump to — same deferred select as a fork.
  else if (msg.type === 'adopted') { setPendingSelect(cardOf(msg.sessionId)); tryFulfillPending(); onAdopted(msg); }
  else if (msg.type === 'adopt-failed') { toast(msg.message); onAdoptFailed(msg); }
  else if (msg.type === 'resume-needs-dir') {
    const forking = msg.action === 'fork';
    const verb = forking ? 'fork' : 'resume';
    const card = cardOf(msg.sessionId);
    confirmDialog({
      title: 'Original folder was deleted',
      body: `The folder this session ran in is gone:\n\n${tildeCollapse(msg.dir)}\n\nRecreate it and ${verb} anyway? The full conversation is restored from the transcript — but the working files that were in that folder won't be.`,
      okLabel: `Recreate & ${verb}`,
    }).then((result) => {
      if (result !== 'ok') { toast(`${forking ? 'Fork' : 'Resume'} cancelled — original folder is gone.`, false, { snooze: false }); return; }
      if (forking) send({ type: 'fork', sessionId: msg.sessionId, recreateDir: true, prompt: msg.prompt || '', name: msg.name || '', card });
      else send({ type: 'resume', sessionId: msg.sessionId, recreateDir: true, card });
    });
  }
  else if (msg.type === 'open-terminal' && msg.presentation === 'dialog') openTerminalDialog({ terminalId: msg.terminalId, command: msg.command || '', title: msg.title || '', deckId: msgDeckId || boardDeckId });
  else if (msg.type === 'open-terminal') openShellTerminal({ terminalId: msg.terminalId, command: msg.command || '', sessionId: msg.sessionId || null, deckId: msgDeckId || boardDeckId });
  else if (msg.type === 'styles') { setCustomStyles(msg.styles); refreshThemeRows(); }
  else if (msg.type === 'subagent-detail') onSubagentDetail(msg);
  else if (msg.type === 'chat') chatView.onChatReply(msg);
  else if (msg.type === 'message-result') chatView.onMessageResult(msg);
  else if (msg.type === 'paste-image-result') { if (!terminalImagePaste.onResult(msg) && !intentImages.onResult(msg) && !extImageStaging.onResult(msg)) chatView.onPasteImageResult(msg); }
  else if (msg.type === 'interrupt-restore') chatView.onInterruptRestore(msg);
  else if (msg.type === 'usage') onUsage(msg);
  else if (msg.type === 'search-results') onSearchResults(msg);
  else if (msg.type === 'search-status') onSearchStatus(msg);
  else if (msg.type === 'worktree-validation') onWorktreeValidation(msg);
  else if (msg.type === 'folder-browse') onFolderBrowse(msg);
  else if (msg.type === 'dispatched') {
    if (wtPending) {
      wtPending = false; setDispatchPending(false);
      modal.classList.add('hidden');
      document.getElementById('m-intent').value = '';
    }
    launchDraft.ack();
    dispatchWaiter.ack(msg);
  }
  else if (msg.type === 'ext-setting-result') settleExtSetting(msg);
  else if (msg.type === 'ext-early-adopter-result') settleEarlyAdopter(msg);
  else if (msg.type === 'restart-tmux-done') {
    tmuxRestarting = false;
    toast('tmux restarted. Resume your sessions to bring them back.');
  }
  else if (msg.type === 'error') {
    dispatchWaiter.error({ modalOpen: wtPending });
    // A refused restart-tmux comes back as a bare error too; put the button back.
    if (tmuxRestarting) { tmuxRestarting = false; syncStandingBanner(); }
    if (wtPending) {
      wtPending = false; setDispatchPending(false);
      // Workflow mode hides the worktree box, so its message slot is invisible —
      // surface the failure as a toast there; otherwise show it inline. An
      // extension's `worktree` veto hides the outer row instead, same outcome.
      const box = document.querySelector('.worktree-box');
      if (box.classList.contains('hidden') || box.closest('.dispatch-field.hidden')) { toast(msg.message, true); }
      else {
        const el = document.getElementById('m-worktree-msg');
        el.textContent = msg.message; el.classList.remove('hidden', 'hint'); el.classList.add('error');
      }
    } else {
      const draft = launchDraft.refused();
      toast(msg.message, true, draft ? { actions: [{ label: 'Copy prompt', primary: true, onClick: () => copyPrompt(draft) }] } : undefined);
      // A refused resume comes back as a bare error with no session id, so
      // every in-flight resume gives up its placeholder. A resume that's still
      // on its way just shows the dormant panel until its tmux appears.
      if (resuming.size) { clearTimeout(resumeFailTimer); resumeFailTimer = null; [...resuming].forEach(abandonResume); }
    }
  }
}

// One toast for a launch's warnings: a single one as it is, several as a count
// with the list behind Details, so none is lost under the next.
function toastLaunchWarnings(warnings) {
  if (!warnings.length) return;
  if (warnings.length === 1) return toast(warnings[0], 'warning');
  toast(`${warnings.length} launch warnings`, 'warning', { details: warnings.map((w) => `• ${w}`).join('\n') });
}

// --- notifications + toast ---
// While focused, an event belonging to any OTHER task is silenced — toast, browser
// Notification and PR-dot flash alike — so focus mode actually removes the
// distraction. `ownerId` is a session id for session-scope events, a task id for
// task-scope ones. Outside focus mode this is always false (nothing changes).
function focusSuppresses(scope, ownerId) {
  if (!focusModeActive()) return false;
  const focusedId = visibleTileIds(currentOrder(), minimisedIds)[0];
  const taskId = scope === 'task' ? ownerId : (assignedTaskId(ownerId) || ADHOC_ID);
  return taskId !== focusedId;
}

// Notification snooze (notification-snooze.js): the clock on a notification
// toast holds it for the length chosen in Settings, "Snooze all" holds every
// notification on screen and any that arrive until it ends. A held one comes
// back only if it is still true, and a newer one about the same session or PR
// replaces it. Holding happens after the focus/nudge checks above have had
// their say, so a notification they drop is never held.
const notifSnooze = createSnoozeStore({ storage: (() => { try { return localStorage; } catch { return null; } })() });
let notifSnoozeTimer = null;
const snoozeLength = () => snoozeMinutes(getSetting('notificationSnoozeMinutes'));

const popups = createPopupTracker();
const trackPopup = (msg, popup) => popups.track(msg, popup);

function holdNotification(msg, resurfaced) {
  if (!resurfaced) notifSnooze.supersede(msg);
  if (!notifSnooze.allActive()) return false;
  notifSnooze.holdForAll(msg);
  return true;
}

function prLinkByUrl(url) {
  for (const owner of [...latestSessions, ...boardTasks()]) {
    const link = owner.links?.find((l) => l.type === 'pr' && l.url === url);
    if (link) return link;
  }
  return null;
}

function scheduleResurface() {
  clearTimeout(notifSnoozeTimer);
  const wake = notifSnooze.nextWake();
  if (wake != null) notifSnoozeTimer = setTimeout(resurfaceSnoozed, Math.min(Math.max(wake - Date.now(), 0) + 250, 2 ** 31 - 1));
}

// Waits for the first graph: until then every session would read as gone.
function resurfaceSnoozed() {
  if (!latestGraph) { clearTimeout(notifSnoozeTimer); notifSnoozeTimer = setTimeout(resurfaceSnoozed, 2000); return; }
  const lookup = { session: (id) => latestSessions.find((s) => s.sessionId === id), prLink: prLinkByUrl };
  const due = notifSnooze.takeDue();
  if (!notifSnooze.allActive()) releaseHeldToasts();
  for (const msg of due) {
    if (!stillTrue(msg, lookup)) continue;
    if (msg.type === 'notify') notify(msg.session, true);
    else if (msg.type === 'pr-checks') onPrChecks(msg, true);
    else if (msg.type === 'pr-merge') onPrMerge(msg, true);
    else if (msg.type === 'pr-dirty') onPrDirty(msg, true);
    else if (msg.type === 'pr-unresolved') onPrComments(msg, true);
  }
  scheduleResurface();
}

setToastSnoozeHandlers({
  title: () => `Snooze for ${snoozeLength()} minutes`,
  minutes: snoozeLength,
  allActive: () => notifSnooze.allActive(),
  snooze: (msg) => { popups.close([notificationKey(msg)]); notifSnooze.hold(msg, snoozeLength()); },
  snoozeAll: (msgs) => { popups.close(); notifSnooze.snoozeAll(msgs, snoozeLength()); },
});
notifSnooze.subscribe(scheduleResurface);
window.addEventListener('storage', (e) => { if (e.key === NOTIFICATION_SNOOZE_KEY) notifSnooze.reload(); });
scheduleResurface();

function notify(session, resurfaced = false) {
  if (focusSuppresses('session', session.sessionId)) return;
  const msg = { type: 'notify', session };
  if (holdNotification(msg, resurfaced)) return;
  const body = `${session.label}${session.waitingFor ? ' — ' + session.waitingFor : ''}`;
  slots.notificationCue('needs-you', extApi);
  if (window.Notification && Notification.permission === 'granted') {
    const n = new Notification(needsYouTitle(session), { body });
    n.onclick = () => { window.focus(); selectSession(session.cardKey); };
    trackPopup(msg, n);
  }
  toast(`⚠ ${body}`, false, { snooze: msg });
}

// A PR's CI checks crossed into passing/failing (one-time, server-detected).
// Passing → default accent toast, no card flash; failing → red .err toast + a
// one-shot flash on the PR dot. Reuses the browser Notification path like notify().
// Toast/notification phrasing per notifiable PR status. `failing` and
// `changes-requested` are action items (red toast + dot flash); `passing`
// (mergeable) and `awaiting-review` are progress (accent toast, no flash).
const PR_CHECK_TEXT = {
  passing: 'all checks passing, mergeable',
  failing: 'required checks are now failing',
  'awaiting-review': 'all checks passing, awaiting review',
  'changes-requested': 'changes requested on review',
};
// Repo name (just the <repo>, not owner/repo) from a PR url, for the toast prefix.
function prRepoName(url) {
  const m = /github\.com\/[^/]+\/([^/]+)\/pull\/\d+/.exec(url || '');
  return m ? m[1] : '';
}
function onPrChecks(msg, resurfaced = false) {
  if (focusSuppresses(msg.scope, msg.sessionId) || prToastSuppressed(msg, suppressNudgedPrToasts)) return;
  if (holdNotification(msg, resurfaced)) return;
  const isErr = msg.status === 'failing' || msg.status === 'changes-requested';
  // Omit the `(<repo>)` segment entirely for an enterprise/malformed url (prRepoName
  // returns '') rather than rendering bare `()` — mirrors the server's prPaneNudge.
  const repo = prRepoName(msg.url);
  const label = repo ? `PR #${msg.number} (${repo})` : `PR #${msg.number}`;
  const phrase = PR_CHECK_TEXT[msg.status] || msg.status;
  const shortSha = typeof msg.headSha === 'string' ? msg.headSha.slice(0, 7) : '';
  const text = `[Agent Wrangler] ${label}: ${phrase}${shortSha ? ` (${shortSha})` : ''}`;
  toast(text, isErr, { ...prCheckToastOptions(msg.status, msg.scope, msg.sessionId, openSessionInBoard, openTaskInBoard), snooze: msg });
  if (window.Notification && Notification.permission === 'granted') {
    const n = new Notification(text);
    n.onclick = () => { window.focus(); prToastActions(msg.scope, msg.sessionId, openSessionInBoard, openTaskInBoard)[0]?.onClick(); };
    trackPopup(msg, n);
  }
  if (isErr) flashPr(msg.url);
}

// Agent Wrangler auto-merged (or tried to) a session's PR on the passing
// transition, because that session opted into "Auto-merge when checks pass".
// Success → accent toast; failure → red .err toast + a one-shot dot flash, so a
// blocked merge (branch protection, conflicts) is visible rather than silent.
function onPrMerge(msg, resurfaced = false) {
  if (focusSuppresses(msg.scope, msg.sessionId) || prToastSuppressed(msg, suppressNudgedPrToasts)) return;
  if (holdNotification(msg, resurfaced)) return;
  const text = msg.ok
    ? `PR #${msg.number} auto-merged`
    : `PR #${msg.number} auto-merge failed: ${msg.error}`;
  toast(text, !msg.ok, { ...prCheckToastOptions(msg.ok ? 'passing' : 'failing', msg.scope, msg.sessionId, openSessionInBoard, openTaskInBoard), snooze: msg });
  if (!msg.ok) flashPr(msg.url);
}

// A linked PR just became DIRTY (merge conflicts with its base branch) — always
// an alert, unlike onPrChecks where only some statuses are errors. Mirrors
// onPrChecks' shape (focus-suppressed toast + browser Notification + dot flash).
function onPrDirty(msg, resurfaced = false) {
  if (focusSuppresses(msg.scope, msg.sessionId) || prToastSuppressed(msg, suppressNudgedPrToasts)) return;
  if (holdNotification(msg, resurfaced)) return;
  const repo = prRepoName(msg.url);
  const label = repo ? `PR #${msg.number} (${repo})` : `PR #${msg.number}`;
  const text = `[Agent Wrangler] ${label}: merge conflicts with the base branch`;
  toast(text, true, { ...prAlertToastOptions(msg.scope, msg.sessionId, openSessionInBoard, openTaskInBoard), snooze: msg });
  if (window.Notification && Notification.permission === 'granted') {
    const n = new Notification(text);
    n.onclick = () => { window.focus(); prToastActions(msg.scope, msg.sessionId, openSessionInBoard, openTaskInBoard)[0]?.onClick(); };
    trackPopup(msg, n);
  }
  flashPr(msg.url);
}

// A linked PR's unresolved review-thread count just increased (forward-only —
// see notifier.js for why "cleared" is deliberately not a notification).
// Always an alert, like onPrDirty; mirrors its exact shape (focus-suppressed
// toast + browser Notification + dot flash). Notification-only — no new
// persistent PR-dot/card UI beyond the existing transient flash.
function onPrComments(msg, resurfaced = false) {
  if (focusSuppresses(msg.scope, msg.sessionId) || prToastSuppressed(msg, suppressNudgedPrToasts)) return;
  if (holdNotification(msg, resurfaced)) return;
  const repo = prRepoName(msg.url);
  const label = repo ? `PR #${msg.number} (${repo})` : `PR #${msg.number}`;
  const phrase = `${msg.delta} new unresolved review thread${msg.delta === 1 ? '' : 's'} (${msg.count} unresolved total)`;
  const text = `[Agent Wrangler] ${label}: ${phrase}`;
  toast(text, true, { ...prAlertToastOptions(msg.scope, msg.sessionId, openSessionInBoard, openTaskInBoard), snooze: msg });
  if (window.Notification && Notification.permission === 'granted') {
    const n = new Notification(text);
    n.onclick = () => { window.focus(); prToastActions(msg.scope, msg.sessionId, openSessionInBoard, openTaskInBoard)[0]?.onClick(); };
    trackPopup(msg, n);
  }
  flashPr(msg.url);
}
// Re-theme a live terminal when the style changes — registered here so theme.js
// stays decoupled from the terminal's `current` handle.
onThemeChange((theme) => {
  if (current) current.term.options.theme = readTerminalTheme();
  if (current) syncTermFont(current.term, current.fit);
  if (currentShellTerm) syncTermFont(currentShellTerm.term, currentShellTerm.fit);
  slots.themeChanged(theme);
});
initStyles();

// Constructed once; openTerminal attaches it to each agent terminal it opens.
const terminalImagePaste = createTerminalImagePaste({ send, toast });
// The dispatch dialog's intent box. Off for schedules: a staged image is pruned
// within a week, and a schedule can fire long after that.
// One browser-side preview map for the dialog's chips. A paste is remembered on
// upload; an extension's staged image only when api.openDispatch hands its name
// to the dialog (adoptBlob), so the same thumbnail shows either way.
const stagedPreviews = createStagedPreviews();
const extImageStaging = createExtImageStaging({ send, previews: stagedPreviews });
const intentImages = createIntentImages({
  input: document.getElementById('m-intent'),
  pasteButton: document.getElementById('m-intent-paste'),
  listEl: document.getElementById('m-intent-attachments'),
  send: dialogSend,
  toast,
  previews: stagedPreviews,
  // The overlay, not the card: .modal-card scrolls and has a backdrop-filter,
  // either of which would clip or re-anchor the fixed-position preview.
  previewHost: modal,
  adoptBlob: (name) => extImageStaging.takeBlob(name),
  enabled: () => !scheduleMode() && modalMode !== 'subagent',
});

// Constructed once: renderSidebar/applySessionView mount/unmount it per session,
// and the WS dispatch below feeds it every 'chat' poll reply.
const chatView = initChatView({
  send,
  cardOf,
  onSubagentClick: (card, subagentId) => openSubagentModal(sessionIdOf(card), subagentId),
  onOpenDiff: (card) => openDiffPanel(card),
  onPickModel: (card, rect) => openModelMenu(sessionIdOf(card), rect.left, rect.bottom + 6),
  // Arms the round trip before switching: applyGraph brings the view back once
  // the session leaves needs-you, i.e. once the prompt has been answered.
  onGoTerminal: (card) => {
    chatHandoffFor = card;
    setSessionView(card, 'terminal');
    applySessionView(card);
    renderPanel(card);
  },
  // The same destination the terminal's .md link provider uses, so a path opens
  // the same preview whichever view it was clicked in.
  onOpenFile: (path, card) => openFile(path, { card, source: 'chat' }),
  // Looked up per click/render rather than pushed in on mount: the chat view only
  // ever needs the cwd of the session it is showing, and latestSessions is already
  // the live answer.
  cwdFor: (card) => sessionByCard(card)?.cwd || null,
  // A tool result's image, read out of the transcript by the card's own deck.
  fetchImage: (card, ref) => deckAct('session.chat-image', { session: sessionIdOf(card), args: { ref }, card }),
});

if (window.Notification && Notification.permission === 'default') Notification.requestPermission();
// Restore the deep link on load. #view=search (or a legacy #view=history
// bookmark, resolved to Search) switches straight to the Search view; otherwise
// a #session link is fulfilled once the first graph contains it.
initSearchView();
if (hashView()) setView(hashView());
else {
  const coldView = parseViewHash(location.hash)?.view;
  if (coldView?.startsWith(EXT_VIEW_PREFIX)) {
    awaitingExtView = coldView;
    document.getElementById('grid').classList.add('hidden');
    setTimeout(releaseAwaitingView, AWAITING_EXT_VIEW_TIMEOUT_MS);
  } else setPendingLink(hashSessionId());
}
populateModelSelect();
connect();
