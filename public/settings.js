// Client-side user settings: a declarative registry + localStorage persistence,
// rendered into the centered #settings-modal (opened from the nav-rail gear).
//
// To ADD a Behavior setting: append one entry to SETTINGS below — the panel row,
// its persistence, and getSetting() all derive from it, no other wiring needed.
// Read a value anywhere with getSetting(id); it reads localStorage live, so a
// consumer that calls it per-use (e.g. on each keypress) always sees the current
// choice with no change-event plumbing. A setting whose effect must be visible
// the INSTANT it's flipped (layout, not behaviour — terminalSide) has nothing
// to re-read it at that moment, so those hang off the `onChange` bridge below
// instead; prefer read-per-use where it works, since it can't fall out of sync.
//
// Each entry: { id, label, help, type, default }.
//   type 'toggle' → boolean, rendered as a switch; getSetting returns a boolean.
//   type 'segmented' → one of `options` ([{ value, label }]), rendered as a row of
//     pills sharing the Appearance font-size row's styling; getSetting returns the
//     chosen `value` string. An unknown stored value (hand-edited, or left behind
//     by a renamed option) falls back to `default` rather than reaching a consumer.
//   type 'text' → a free-text string (optional `placeholder`), saved on change
//     (Enter or blur); getSetting returns the string.
//   type 'chips' → a list of strings stored as JSON (the hidden card-chip keys),
//     rendered as a mount point the `cardChips` bridge fills; getSetting returns
//     a fresh array, the default when the stored value is not a list of strings.
//   type 'select' → one of `groups` ([{ label, options: [{ value, label }] }]),
//     rendered as a dropdown with one optgroup per group, for a choice too long
//     for a row of pills; getSetting returns the chosen `value` string.
// New types extend renderRow()/readStored()/writeStored() + getSetting().
//
// scope: 'server' marks a setting persisted in the server's config.json (shared
// by every browser) instead of localStorage. Its read/write goes through the
// bridge app.js hands to initSettings — read off the latest graph, write via the
// control WS — so this module stays free of app.js imports.
//
// The modal is split into focused tabs. Appearance includes bespoke widgets owned
// by theme.js/app.js; Shortcuts renders the keybinding registry via shortcuts.js.

import { esc, anyModalOpen } from './util.js';
import { shortcutsHtml } from './shortcuts.js';
import { keybindings } from './keybindings.js';

const STORE_PREFIX = 'cm-setting-';

export const SETTINGS = [
  {
    id: 'flipNavHotkeys',
    type: 'toggle',
    label: 'Flip navigating task / session hotkeys',
    help: 'Board navigation (Shift+Cmd+arrows): by default ←/→ switch task and ↑/↓ switch session. Enable this to swap the axes.',
    default: false,
  },
  {
    id: 'subagentsExpandedByDefault',
    type: 'toggle',
    label: 'Sub-agents view expanded by default',
    help: 'Whether a session\'s sub-agents zone (board card + panel) starts expanded or collapsed. A card or panel you have toggled by hand keeps its own choice regardless of this setting.',
    default: false,
  },
  {
    id: 'autoFixPrChecksDefault',
    type: 'toggle',
    scope: 'server',
    label: 'Auto-fix PR checks by default',
    help: 'Whether a new session nudges its agent when a linked PR needs attention — failing required checks, a merge conflict, or new unresolved review threads. A session you have toggled by hand from its card menu keeps its own choice regardless of this setting.',
    default: true,
  },
  {
    id: 'suppressNudgedPrToasts',
    type: 'toggle',
    scope: 'server',
    label: 'Hide PR notifications the session already got',
    help: 'Skip the board notification for a PR status change (checks, merge conflict, review threads, auto-merge) once the owning session has the same notice in its pane. The notification still shows when the session was not nudged (auto-fix off, a task-level PR, no live session) or when a notice held back, for example behind a draft or a dialog, is still undelivered after a minute.',
    default: true,
  },
  {
    id: 'trustCodexLaunchCwd',
    type: 'toggle',
    scope: 'server',
    label: 'Skip Codex\'s trust-folder prompt',
    help: 'Codex launches/resumes/forks already run sandboxed with approvals off — this persists the folder as trusted in Codex\'s own ~/.codex/config.toml before launch (a per-invocation flag doesn\'t work; Codex ignores it), so its trust prompt never appears. For a worktree session this trusts the repo\'s main checkout, not just that worktree, so every other worktree of the same repo — and any other Codex use of it, Agent Wrangler or not — is trusted from then on too. Off restores Codex\'s normal prompt.',
    default: true,
  },
  {
    id: 'trustClaudeLaunchCwd',
    type: 'toggle',
    scope: 'server',
    label: 'Skip Claude\'s trust-folder prompt for scratch sessions and worktrees',
    help: 'Blank-cwd Claude launches run in a fresh folder under ~/.agent-wrangler/sessions, which would ask "Do you trust this folder?" every time. This marks that sessions folder as trusted in Claude\'s ~/.claude.json before launch, which also covers every scratch folder inside it. A worktree of a repo you already trust in Claude (the repo or a folder above it) is trusted too, just that worktree, never its parent folder, so jobs and auto-sessions don\'t stall on the prompt. A worktree of a repo you haven\'t trusted, and your own project folders, are never touched. Off restores Claude\'s normal prompt.',
    default: true,
  },
  {
    id: 'mailWakesDormant',
    type: 'toggle',
    scope: 'server',
    label: 'Let mail and status notices wake dormant sessions',
    help: 'Allow mail and subscribed status notices to resume dormant sessions. Off by default: mail stays unread and status notices for dormant sessions are skipped. Waking a session spends context. Archived and snoozed sessions are never woken.',
    default: false,
  },
  {
    id: 'prModelFooter',
    type: 'toggle',
    scope: 'server',
    label: 'Tag new PRs with the session\'s model',
    help: 'When a session opens a PR with gh pr create, add a last line to its description naming the model the session is running, e.g. "Model: claude-opus-5-5", so you can search PRs by model with gh search prs \'"Model: claude-opus-5-5" in:body\'. It is followed by a "Made with Agent Wrangler" line. Lines the description already has are not added again. This never attaches the PR to a card.',
    default: true,
  },
  {
    id: 'childFullViewByDefault',
    type: 'toggle',
    label: 'New child sessions show full view by default',
    help: 'A nested child session (a workflow worker, or any other child attached under a parent) normally renders as a compact row. This sets the default for every child you have not toggled by hand; a child you have toggled (its card menu\'s "Full view") keeps its own choice regardless.',
    default: false,
  },
  {
    id: 'chatViewDefault',
    type: 'toggle',
    label: 'Open sessions in chat view',
    help: 'Whether a session\'s sidebar opens in the rich chat view or the terminal. A session you have switched by hand keeps its own choice regardless of this setting.',
    default: false,
  },
  {
    id: 'defaultSessionCwd',
    type: 'text',
    scope: 'server',
    label: 'Default folder for new sessions',
    help: 'Pre-fills the Folder field when you start a session. A task whose sessions already share a folder still uses that folder. Leave blank to start in a fresh scratch folder.',
    placeholder: '~/repos',
    default: '',
  },
  {
    id: 'defaultRuntime',
    type: 'segmented',
    scope: 'server',
    // Replaced on every graph push by setRuntimeOptions: the built-ins plus each
    // enabled extension's runtimes, read off the dispatch dialog's own select.
    options: [{ value: 'local', label: 'Local (host)' }, { value: 'devcontainer', label: 'Devcontainer' }],
    label: 'Default runtime for new sessions',
    help: 'Pre-selects the Runtime field when you start a session. If the runtime is no longer offered (its extension is off) or cannot run the chosen agent, the session starts on Local. Resumed and forked sessions keep their own runtime.',
    default: 'local',
  },
  // Settings › Sessions' Codex defaults: one config.json object
  // (`codexPolicyDefaults`), one row per field. What the dispatch dialog's Codex
  // controls prefill from, and what a dispatch with no dialog (spawn_session, a
  // schedule saved without one) launches with.
  {
    id: 'codexDefaultSandbox',
    type: 'segmented',
    scope: 'server',
    options: [{ value: 'read-only', label: 'read-only' }, { value: 'workspace-write', label: 'workspace-write' }, { value: 'danger-full-access', label: 'danger-full-access' }],
    label: 'Codex sandbox for new sessions',
    help: 'Where a new Codex session may write. The dispatch dialog\'s Advanced options start from this and can change it per session; a session keeps the choice it was started with across resumes and forks.',
    default: 'workspace-write',
  },
  {
    id: 'codexDefaultApproval',
    type: 'segmented',
    scope: 'server',
    options: [{ value: 'on-request', label: 'on-request' }, { value: 'never', label: 'never' }],
    label: 'Codex approvals for new sessions',
    help: 'Whether Codex stops to ask before a command its sandbox would block. on-request (the default) waits for you: the card shows as needs-you until you answer in the session. Choose never instead to let Codex carry on without asking.',
    default: 'on-request',
  },
  {
    id: 'codexDefaultApproveForMe',
    type: 'toggle',
    scope: 'server',
    label: 'Codex approves for me by default',
    help: 'Routes approval requests through Codex\'s automatic review instead of you. Implies workspace-write and on-request, so it replaces the two settings above.',
    default: false,
  },
  {
    id: 'codexDefaultBypass',
    type: 'toggle',
    scope: 'server',
    label: 'Codex bypasses sandbox and approvals by default',
    help: 'Dangerous: runs model-generated commands with no sandbox and no approvals. Replaces every Codex setting above.',
    default: false,
  },
  // Replaced on every agents frame by setBackgroundModelOptions: one group per
  // agent that can run headless, its models from the live catalog. The value is
  // `<agent>:<model>`; app.js's bridge splits it for the server.
  {
    id: 'backgroundModel',
    type: 'select',
    scope: 'server',
    groups: [],
    label: 'Background model',
    help: 'The agent and model Agent Wrangler and its extensions use for small one-shot jobs that name no model of their own, such as the archive memory review. Each run has every tool off and is billed to the card it ran for.',
    default: 'claude:haiku',
  },
  // Which session-card chips the board hides, as a list of chip keys
  // (cards.js CORE_CHIPS, or `<extId>:<contribId>` for an extension's pill).
  // Empty by default, so every chip shows until the user opts out. The row is a
  // mount point: app.js fills it with card-chips-panel.js, which knows the chips.
  {
    id: 'hiddenCardChips',
    type: 'chips',
    label: 'Card chips',
    help: 'Choose which chips the session cards on the board show. The session panel always shows every chip. Saved for this browser.',
    default: [],
  },
  {
    id: 'terminalSide',
    type: 'segmented',
    options: [{ value: 'left', label: 'Left' }, { value: 'right', label: 'Right' }],
    label: 'Terminal position',
    help: 'Which side of the board the selected session\'s terminal / chat pane sits on. Per-browser rather than shared, like the theme and the pane\'s own drag-resized width — which side of the screen it wants to be on is a property of the machine you are sitting at. The nav rail stays on the far left either way.',
    default: 'right',
  },
  {
    id: 'toastPosition',
    type: 'segmented',
    options: [{ value: 'top-right', label: 'Top right' }, { value: 'bottom-right', label: 'Bottom right' }],
    label: 'Notification position',
    help: 'Where notifications appear on the board. Applies immediately and is saved for this browser.',
    default: 'top-right',
  },
  {
    id: 'notificationSnoozeMinutes',
    type: 'segmented',
    options: [{ value: '5', label: '5 min' }, { value: '10', label: '10 min' }, { value: '30', label: '30 min' }],
    label: 'Notification snooze length',
    help: 'How long the clock on a notification, and Snooze all beside Clear all, hide notifications. When the time is up they come back, unless they no longer apply. Saved for this browser.',
    default: '10',
  },
  {
    id: 'autoUpdate',
    type: 'segmented',
    scope: 'server',
    options: [{ value: 'off', label: 'Off' }, { value: 'notify', label: 'Notify' }, { value: 'auto', label: 'Auto' }],
    label: 'Automatic updates',
    help: 'Notify checks origin/main and your installed extensions hourly and puts a dot on Settings when an update is ready. Auto also installs Agent Wrangler updates and restarts, if the checkout is clean and no session is launching or about to start on a schedule. Extensions are never updated automatically; update them from Extensions. If an update fails to start, Agent Wrangler rolls back and skips that commit.',
    default: 'notify',
  },
  {
    id: 'refreshSessionsAfterUpdate',
    type: 'toggle',
    scope: 'server',
    label: 'Restart idle sessions after an update',
    help: 'Running sessions keep the MCP tools and skills they launched with. When this is on, sessions launched before the latest update restart one at a time after 10 idle minutes with no terminal, background job or snooze. Each restart re-reads the conversation, so the next turn pays for a new prompt cache.',
    default: false,
  },
];

// The Extensions tab's rows are not hand-listed: setExtensionDefs builds one
// toggle per server extension off graph.extensions, so a new extension needs
// no settings.js edit at all.
export const SETTINGS_TABS = [
  { id: 'appearance', label: 'Appearance', settingIds: ['terminalSide', 'toastPosition', 'notificationSnoozeMinutes', 'hiddenCardChips'] },
  { id: 'decks', label: 'Decks', settingIds: [] },
  {
    id: 'sessions',
    label: 'Sessions',
    settingIds: [
      'subagentsExpandedByDefault',
      'childFullViewByDefault', 'chatViewDefault', 'defaultSessionCwd', 'defaultRuntime',
      'codexDefaultSandbox', 'codexDefaultApproval', 'codexDefaultApproveForMe', 'codexDefaultBypass',
    ],
  },
  {
    id: 'automation',
    label: 'Automation',
    settingIds: ['autoFixPrChecksDefault', 'suppressNudgedPrToasts', 'prModelFooter', 'trustCodexLaunchCwd', 'trustClaudeLaunchCwd', 'mailWakesDormant', 'backgroundModel'],
  },
  { id: 'extensions', label: 'Extensions', settingIds: [] },
  { id: 'shortcuts', label: 'Shortcuts', settingIds: ['flipNavHotkeys'] },
  { id: 'updates', label: 'Updates', settingIds: ['autoUpdate', 'refreshSessionsAfterUpdate'] },
];

// The layout once the board shows more than one deck. Board tabs hold what is
// this browser's or the board's own (per-browser rows, the deck list, and what
// only changes how the board displays things); deck tabs hold what a deck does
// with its own sessions, read from and written to the deck chosen in the
// picker. A board with only its own deck keeps SETTINGS_TABS.
export const BOARD_TABS = [
  { id: 'appearance', label: 'Appearance', settingIds: ['terminalSide', 'toastPosition', 'notificationSnoozeMinutes', 'hiddenCardChips'] },
  { id: 'board', label: 'Board', settingIds: ['subagentsExpandedByDefault', 'childFullViewByDefault', 'chatViewDefault', 'suppressNudgedPrToasts'] },
  { id: 'decks', label: 'Decks', settingIds: [] },
  { id: 'shortcuts', label: 'Shortcuts', settingIds: ['flipNavHotkeys'] },
];
export const DECK_TABS = [
  {
    id: 'sessions',
    label: 'Sessions',
    deck: true,
    settingIds: ['defaultSessionCwd', 'defaultRuntime', 'codexDefaultSandbox', 'codexDefaultApproval', 'codexDefaultApproveForMe', 'codexDefaultBypass'],
  },
  {
    id: 'automation',
    label: 'Automation',
    deck: true,
    settingIds: ['autoFixPrChecksDefault', 'prModelFooter', 'trustCodexLaunchCwd', 'trustClaudeLaunchCwd', 'mailWakesDormant', 'backgroundModel'],
  },
  { id: 'extensions', label: 'Extensions', deck: true, settingIds: [] },
  { id: 'updates', label: 'Updates', deck: true, settingIds: ['autoUpdate', 'refreshSessionsAfterUpdate'] },
];
export const OWN_DECK = 'own';
const DECK_SETTING_IDS = new Set(DECK_TABS.flatMap((t) => t.settingIds));
// Whether a setting belongs to a deck rather than to the board: every row on a
// deck tab, and every extension toggle.
export const isDeckSetting = (id) => DECK_SETTING_IDS.has(id) || String(id).startsWith('ext:');

// Every extension toggle is a scope:'server' def under this prefix, so app.js's
// bridge handles them all with ONE `startsWith` rung instead of a branch per
// feature flag — the ladder this replaces.
export const EXT_SETTING_PREFIX = 'ext:';
// What a human is told AFTER flipping an extension toggle. The flip is now ONE
// moment in both directions — the server registers and activates on the way on,
// deactivates and deregisters on the way off — so neither line names a restart.
// The one thing still pending is an already-running agent session's MCP tools:
// `--allowedTools` is baked into its launch argv, so it gains or loses the
// extension's tools only at its next resume. Worth saying either way, because
// "the panel went and my agent still has the tools" is otherwise indistinguishable
// from a switch that did nothing. Deliberately a note on the row rather than a
// toast: it belongs beside the control that caused it, and a toast is gone before
// a reader looks down.
export function extensionFlipNote({ enabled } = {}) {
  if (enabled) return 'On. Running sessions get its tools at their next resume.';
  return 'Off. Running sessions keep its tools until their next resume.';
}

// Synthesises the Extensions tab's toggle defs from the server's loaded
// extension list [{id, label, help, defaultEnabled, enabled}] and
// refreshes the id index. Called on every graph push; the modal renders on
// open, so the rows are always current. Returns the defs for tests.
//
// `help` is passed through UNTOUCHED — an earlier version appended a blanket
// "Takes effect after Agent Wrangler restarts." to any help that did not mention
// one, which is now simply false for the half of a flip that lands on the next
// tick. Timing is the flip note's job, and it can be exact because it knows
// which direction was taken; a static sentence cannot.
export function setExtensionDefs(list) {
  const defs = (Array.isArray(list) ? list : []).map((e) => ({
    id: EXT_SETTING_PREFIX + e.id,
    type: 'toggle',
    scope: 'server',
    label: String(e.label || e.id),
    help: e.help || '',
    default: e.defaultEnabled !== false,
  }));
  for (const id of [...byId.keys()]) if (id.startsWith(EXT_SETTING_PREFIX)) byId.delete(id);
  for (const d of defs) byId.set(d.id, d);
  // Registered in the id index but NOT in the tab's settingIds: the Extensions
  // tab renders no rowHtml rows of its own any more. extensions-panel.js builds
  // one row per extension — the toggle and the origin/Update/Uninstall half in
  // the same row, rather than the same extension appearing in two lists — and
  // those rows carry this def's id, so the delegated flip handler below still
  // finds them here.
  return defs;
}

// Re-draw the Appearance tab's theme rows in place when the theme list changes
// while the modal is open (an extension contributing themes flipped on or off).
// A closed modal needs nothing: it renders the rows fresh on open.
export function refreshThemeRows() {
  const rows = document.querySelector('#settings-modal #settings-panel-appearance .theme-rows');
  if (rows) rows.innerHTML = appearanceBridge.themeRowsHtml();
}

// The Default runtime row's options, [{ value, label }], from whatever the
// dispatch dialog's Runtime select offers right now. Called on every graph push,
// like setExtensionDefs; the modal renders on open, so the row is always current.
export function setRuntimeOptions(list) {
  const def = byId.get('defaultRuntime');
  if (def && Array.isArray(list) && list.length) def.options = list;
}

// The Background model row's groups, from the agents frame: each available agent
// whose adapter can run headless, with its live models. Called on every agents
// frame; the modal renders on open, so the row is always current. Each option
// names its agent too: a closed dropdown shows the option, not its group.
export function setBackgroundModelOptions(agents) {
  const def = byId.get('backgroundModel');
  if (!def || !Array.isArray(agents)) return;
  def.groups = agents.filter((a) => a?.headless && Array.isArray(a.models) && a.models.length).map((a) => {
    const agentLabel = String(a.label || a.id);
    return {
      label: agentLabel,
      options: a.models.map((m) => ({ value: `${a.id}:${m.value}`, label: `${agentLabel} · ${m.label || m.value}` })),
    };
  });
}

// One note element per row, created on first flip and rewritten after. Never
// innerHTML: the text is ours, but the row it lands in is built from a
// server-supplied label and this module has no other escape hatch.
function showFlipNote(row, text) {
  if (!row) return;
  let note = row.querySelector('.setting-flip-note');
  if (!note) {
    note = document.createElement('div');
    note.className = 'setting-flip-note';
    note.setAttribute('role', 'status');
    row.querySelector('.setting-copy')?.appendChild(note);
  }
  note.textContent = text;
}

export function tabIndexAfterKey(index, key, count) {
  if (key === 'ArrowRight') return (index + 1) % count;
  if (key === 'ArrowLeft') return (index - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return index;
}

export function isOpenSettingsKey(event) {
  return Boolean(event.key === ',' && event.metaKey && event.ctrlKey && !event.shiftKey && !event.altKey);
}

let serverBridge = { get: () => undefined, set: () => {} };
// { themeRowsHtml(), fontSizeRowHtml(), onThemeSelect(id), onFontSize(n) } — supplied
// by app.js, which owns both the live theme and the live terminal.
let appearanceBridge = {
  themeRowsHtml: () => '', fontSizeRowHtml: () => '', chatFontSizeRowHtml: () => '',
  onThemeSelect: () => {}, onFontSize: () => {}, onChatFontSize: () => {},
};
// (id, value) after every write, either scope — see initSettings' `onChange`.
let changeBridge = () => {};
// Fills the Extensions tab's installed-extension mount point. Supplied by
// app.js, which owns the live graph and the control socket; called on every
// modal open so a row's quarantine reason and SHA are current. A no-op default
// keeps every settings test free of the extensions panel.
let extensionsBridge = { mount: () => {} };
let updatesBridge = { mount: () => {} };
let decksBridge = { mount: () => {} };
let outsideClientsBridge = { mount: () => {} };
// Fills the Card chips row: app.js knows the chips (core and extension) and
// draws the live sample card.
let cardChipsBridge = { mount: () => {} };
// { decks() } lists the board's decks for the picker as deck-settings.js
// settingsDeckChoices does, own first; { startup(key) } is that deck's startup
// choices. One deck means the single-deck layout.
let deckScope = { decks: () => [], startup: () => [] };
let selectedDeck = OWN_DECK;
let multiDeck = false;
let layoutTabs = SETTINGS_TABS;
let openModal = () => {};

const byId = new Map(SETTINGS.map((s) => [s.id, s]));

function readStored(def, deck = OWN_DECK) {
  if (def.scope === 'server') {
    const v = serverBridge.get(def.id, deck);
    return v == null ? def.default : v;
  }
  const raw = localStorage.getItem(STORE_PREFIX + def.id);
  if (raw == null) return Array.isArray(def.default) ? [...def.default] : def.default;
  if (def.type === 'toggle') return raw === '1';
  if (def.type === 'chips') {
    try {
      const list = JSON.parse(raw);
      if (Array.isArray(list) && list.every((k) => typeof k === 'string')) return list;
    } catch { /* hand-edited: fall back */ }
    return [...def.default];
  }
  // Validated, not trusted: localStorage outlives the option list that wrote it,
  // so a value no entry still offers must not reach a consumer switching on it.
  if (def.type === 'segmented') {
    return def.options.some((o) => o.value === raw) ? raw : def.default;
  }
  return raw;
}

function writeStored(def, value, deck = OWN_DECK) {
  if (def.scope === 'server') { serverBridge.set(def.id, value, deck); return; }
  const raw = def.type === 'toggle' ? (value ? '1' : '0')
    : def.type === 'chips' ? JSON.stringify(Array.isArray(value) ? value.filter((k) => typeof k === 'string') : [])
      : String(value);
  localStorage.setItem(STORE_PREFIX + def.id, raw);
}

// The single read path for consumers. Unknown id → undefined (a caller typo
// shouldn't silently masquerade as a real, unset setting).
export function openSettings(tabId) {
  openModal(tabId);
}

export function getSetting(id) {
  const def = byId.get(id);
  return def ? readStored(def) : undefined;
}

// Board settings that used to live in the server's config.json. Each browser
// copies the old value in once, the first time it sees one and has no choice
// of its own stored yet, so upgrading never resets a choice.
export const LEGACY_SERVER_SETTING_IDS = ['subagentsExpandedByDefault', 'childFullViewByDefault', 'chatViewDefault'];

export function migrateLegacySettings(legacy, storage = localStorage) {
  if (!legacy || typeof legacy !== 'object') return [];
  const migrated = [];
  for (const id of LEGACY_SERVER_SETTING_IDS) {
    if (typeof legacy[id] !== 'boolean') continue;
    try {
      if (storage.getItem(STORE_PREFIX + id) != null) continue;
      storage.setItem(STORE_PREFIX + id, legacy[id] ? '1' : '0');
      migrated.push(id);
    } catch { /* private window: the default stands */ }
  }
  return migrated;
}

export function setSetting(id, value, deck = OWN_DECK) {
  const def = byId.get(id);
  if (!def) return;
  writeStored(def, value, deck);
  if (deck === OWN_DECK) changeBridge(id, value);
}

// A deck row's def with the options that deck offers (its own runtimes, say)
// in place of the board's own deck's.
function defForDeck(def, deck) {
  if (deck === OWN_DECK || !serverBridge.options) return def;
  const options = serverBridge.options(def.id, deck);
  return Array.isArray(options) && options.length ? { ...def, options } : def;
}

const deckOfRow = (row) => (row?.closest('[data-deck-panel]') ? selectedDeck : OWN_DECK);

function rowHtml(baseDef, deck = OWN_DECK) {
  const def = defForDeck(baseDef, deck);
  const on = readStored(def, deck);
  // type dispatch: only 'toggle' today, but the switch keeps the door open for
  // select/number rows without touching the open/close/escape wiring below.
  if (def.type === 'toggle') {
    return `<div class="setting-row" data-id="${esc(def.id)}">
        <div class="setting-copy">
          <div class="setting-label">${esc(def.label)}</div>
          ${def.help ? `<div class="setting-help">${esc(def.help)}</div>` : ''}
        </div>
        <button type="button" class="setting-toggle${on ? ' on' : ''}" role="switch"
          aria-checked="${on ? 'true' : 'false'}" aria-label="${esc(def.label)}">
          <span class="setting-knob"></span>
        </button>
      </div>`;
  }
  if (def.type === 'segmented') {
    // A stored value no option offers (a server-scoped one isn't validated on
    // read) shows as the default, which is what a consumer falls back to.
    const cur = def.options.some((o) => o.value === on) ? on : def.default;
    const opts = def.options.map((o) => `<button type="button" role="radio"
          class="setting-seg-opt${o.value === cur ? ' active' : ''}"
          aria-checked="${o.value === cur ? 'true' : 'false'}"
          data-value="${esc(o.value)}">${esc(o.label)}</button>`).join('');
    return `<div class="setting-row" data-id="${esc(def.id)}">
        <div class="setting-copy">
          <div class="setting-label">${esc(def.label)}</div>
          ${def.help ? `<div class="setting-help">${esc(def.help)}</div>` : ''}
        </div>
        <div class="setting-seg" role="radiogroup" aria-label="${esc(def.label)}">${opts}</div>
      </div>`;
  }
  if (def.type === 'select') {
    const all = def.groups.flatMap((g) => g.options);
    // A stored value no option offers yet (the agents frame lands after the
    // graph, or its agent is not installed here) keeps an option of its own, so
    // the row never shows another model as the one in force.
    const cur = on || def.default;
    const extra = all.some((o) => o.value === cur) ? '' : `<option value="${esc(cur)}" selected>${esc(cur)}</option>`;
    const groups = def.groups.map((g) => `<optgroup label="${esc(g.label)}">${g.options.map((o) => `<option value="${esc(o.value)}"${o.value === cur ? ' selected' : ''}>${esc(o.label)}</option>`).join('')}</optgroup>`).join('');
    return `<div class="setting-row" data-id="${esc(def.id)}">
        <div class="setting-copy">
          <div class="setting-label">${esc(def.label)}</div>
          ${def.help ? `<div class="setting-help">${esc(def.help)}</div>` : ''}
        </div>
        <select class="setting-select" aria-label="${esc(def.label)}">${extra}${groups}</select>
      </div>`;
  }
  if (def.type === 'chips') {
    return `<div class="setting-row setting-row-chips" data-id="${esc(def.id)}">
        <div class="setting-copy">
          <div class="setting-label">${esc(def.label)}</div>
          ${def.help ? `<div class="setting-help">${esc(def.help)}</div>` : ''}
          <div class="card-chips-setting" id="settings-card-chips"></div>
        </div>
      </div>`;
  }
  if (def.type === 'text') {
    return `<div class="setting-row setting-row-text" data-id="${esc(def.id)}">
        <div class="setting-copy">
          <div class="setting-label">${esc(def.label)}</div>
          ${def.help ? `<div class="setting-help">${esc(def.help)}</div>` : ''}
          <input type="text" class="setting-text-input" value="${esc(on)}"
            placeholder="${esc(def.placeholder || '')}" autocomplete="off" spellcheck="false"
            aria-label="${esc(def.label)}" />
        </div>
      </div>`;
  }
  return '';
}

// Same label + help styling as a Behavior row (.setting-label/.setting-help), so
// Appearance's theme picker and font-size row read consistently with the toggles
// below them even though they have their own row of buttons instead of a switch.
function appearanceItemHtml(label, help, body) {
  return `<div class="appearance-item">
      <div class="setting-label">${esc(label)}</div>
      ${help ? `<div class="setting-help">${esc(help)}</div>` : ''}
      ${body}
    </div>`;
}

function startupChoicesHtml(deck) {
  const choices = deckScope.startup(deck) || [];
  const rows = choices.length
    ? choices.map((c) => `<div class="setting-row setting-row-readonly" data-startup="${esc(c.key)}">
        <div class="setting-copy"><div class="setting-label">${esc(c.label)}</div></div>
        <div class="setting-readonly-value">${esc(c.value)}</div>
      </div>`).join('')
    : '<div class="settings-empty">This deck reports no startup choices.</div>';
  return `<div class="settings-startup">
      <div class="setting-label">Startup choices</div>
      <div class="setting-help">Fixed when the deck started. Change them by restarting the deck with other options.</div>
      <div class="settings-list">${rows}</div>
    </div>`;
}

// What a deck tab shows above its rows: whose settings these are, or, for a
// deck that is not connected, only that they are unavailable (never the last
// values it sent).
function deckPanelInner(tab) {
  const choice = deckScope.decks().find((d) => d.key === selectedDeck) || { key: selectedDeck, label: 'This deck', available: false, why: 'unreachable' };
  if (!choice.available) {
    return `<div class="settings-deck-unavailable" role="status"><div class="setting-label">${esc(choice.label)} is ${esc(choice.why || 'unreachable')}</div>
      <div class="setting-help">Its settings are unavailable until the board is connected to it again.</div></div>`;
  }
  const note = `<div class="settings-deck-note">Saved on <strong>${esc(choice.label)}</strong>${choice.own ? ', this board\'s own deck' : ''}.</div>`;
  const rows = tab.settingIds.map((id) => rowHtml(byId.get(id), selectedDeck)).join('');
  let inner = `${note}<div class="settings-list">${rows}</div>`;
  if (tab.id === 'sessions') inner += startupChoicesHtml(selectedDeck);
  else if (tab.id === 'automation') inner += OUTSIDE_CLIENTS_HOST;
  else if (tab.id === 'extensions') inner = `${note}<div class="ext-installed" id="settings-ext-installed"></div>`;
  else if (tab.id === 'updates') inner = `${note}<div id="settings-updates"></div><div class="settings-list">${rows}</div>`;
  return inner;
}

// Client names are typed by people and scope labels come from extensions, so
// outside-clients-panel.js builds this section with textContent.
const OUTSIDE_CLIENTS_HOST = '<div id="settings-outside-clients" class="outside-clients"></div>';

function tabPanelHtml(tab, selected) {
  if (multiDeck && tab.deck) {
    return `<div id="settings-panel-${tab.id}" class="settings-panel${selected ? '' : ' hidden'}" data-deck-panel
      role="tabpanel" aria-labelledby="settings-tab-${tab.id}">${deckPanelInner(tab)}</div>`;
  }
  const rows = tab.settingIds.map((id) => rowHtml(byId.get(id))).join('');
  let inner = `<div class="settings-list">${rows}</div>`;
  if (tab.id === 'appearance') {
    inner = [
      appearanceItemHtml('Theme', null, `<div class="theme-rows">${appearanceBridge.themeRowsHtml()}</div>`),
      appearanceItemHtml('Terminal font size', null, `<div class="fontsize-row">${appearanceBridge.fontSizeRowHtml()}</div>`),
      appearanceItemHtml('Chat font size', 'Applies to the rich chat view only — the terminal keeps its own size above.', `<div class="fontsize-row" data-kind="chat">${appearanceBridge.chatFontSizeRowHtml()}</div>`),
      inner,
    ].join('');
  } else if (tab.id === 'automation') {
    inner += OUTSIDE_CLIENTS_HOST;
  } else if (tab.id === 'shortcuts') {
    inner += `<div class="shortcuts-list">${shortcutsHtml()}</div>`;
  } else if (tab.id === 'extensions') {
    // The WHOLE tab is a mount point: extension content is third-party (label,
    // description, origin, quarantine reason) and this function is
    // innerHTML+esc(), so extensions-panel.js builds every one of those rows
    // with textContent instead — including the toggle, which keeps builtin and
    // installed extensions in one list instead of the two that repeated each
    // other's name and description.
    inner += '<div class="ext-installed" id="settings-ext-installed"></div>';
  } else if (tab.id === 'decks') {
    // Deck names and URLs are typed by people, so decks-panel.js builds the
    // rows with textContent, as the extensions tab does.
    inner = '<div id="settings-decks" class="decks-panel"></div>';
  } else if (tab.id === 'updates') {
    inner = `<div id="settings-updates"></div>${inner}`;
  }
  return `<div id="settings-panel-${tab.id}" class="settings-panel${selected ? '' : ' hidden'}"
      role="tabpanel" aria-labelledby="settings-tab-${tab.id}">${inner}</div>`;
}

function deckPickerHtml() {
  const opts = deckScope.decks().map((d) => `<option value="${esc(d.key)}"${d.key === selectedDeck ? ' selected' : ''}>${esc(d.available ? d.label : `${d.label} (${d.why})`)}</option>`).join('');
  return `<select class="settings-deck-picker" aria-label="Deck whose settings to show">${opts}</select>`;
}

function render(body) {
  const choices = deckScope.decks();
  multiDeck = choices.length > 1;
  if (!multiDeck || !choices.some((d) => d.key === selectedDeck)) selectedDeck = OWN_DECK;
  layoutTabs = multiDeck ? [...BOARD_TABS, ...DECK_TABS] : SETTINGS_TABS;
  const selectedId = layoutTabs[0].id;
  const tabHtml = (tab) => `<button type="button" id="settings-tab-${tab.id}"
      class="settings-tab${tab.id === selectedId ? ' active' : ''}" role="tab"
      aria-selected="${tab.id === selectedId ? 'true' : 'false'}"
      aria-controls="settings-panel-${tab.id}" tabindex="${tab.id === selectedId ? '0' : '-1'}"
      data-tab="${tab.id}">${esc(tab.label)}</button>`;
  const tabs = multiDeck
    ? `<span class="settings-tab-group">Board</span>${BOARD_TABS.map(tabHtml).join('')}<span class="settings-tab-group settings-tab-group-deck">Deck</span>${deckPickerHtml()}${DECK_TABS.map(tabHtml).join('')}`
    : layoutTabs.map(tabHtml).join('');
  const panels = layoutTabs.map((tab) => tabPanelHtml(tab, tab.id === selectedId)).join('');
  body.innerHTML = `<div class="settings-tabs${multiDeck ? ' settings-tabs-grouped' : ''}" role="tablist" aria-label="Settings sections">${tabs}</div>
    <div class="settings-panels">${panels}</div>`;
}

// Redraws the deck tabs for the deck now chosen, keeping the tab shown.
function renderDeckPanels(body) {
  for (const tab of DECK_TABS) {
    const panel = body.querySelector(`#settings-panel-${tab.id}`);
    if (panel) panel.innerHTML = deckPanelInner(tab);
  }
  const picker = body.querySelector('.settings-deck-picker');
  if (picker) picker.outerHTML = deckPickerHtml();
  mountDeckHosts(body);
}

function mountDeckHosts(body) {
  extensionsBridge.mount(body.querySelector('#settings-ext-installed'), selectedDeck);
  updatesBridge.mount(body.querySelector('#settings-updates'), selectedDeck);
  outsideClientsBridge.mount(body.querySelector('#settings-outside-clients'), selectedDeck);
}

let lastDeckChoices = '';
// Called by app.js whenever a deck's connection or state moves. An open
// Settings follows: a change of how many decks there are redraws it whole, a
// change in whether the chosen deck is available redraws its deck tabs. Values
// that merely moved wait for the next open, so a half-typed field survives.
export function refreshDeckSettings() {
  const body = settingsBody;
  const choices = deckScope.decks();
  const sig = JSON.stringify(choices);
  if (sig === lastDeckChoices) return;
  lastDeckChoices = sig;
  const modal = document.getElementById('settings-modal');
  if (!body || !modal || modal.classList.contains('hidden') || detail) return;
  if ((choices.length > 1) !== multiDeck) {
    const active = body.querySelector('.settings-tab.active')?.dataset.tab;
    render(body);
    if (active && layoutTabs.some((t) => t.id === active)) selectTab(body, active);
    mountAll(body);
    return;
  }
  if (!multiDeck) return;
  if (!choices.some((d) => d.key === selectedDeck)) selectedDeck = OWN_DECK;
  renderDeckPanels(body);
}

function mountAll(body) {
  mountDeckHosts(body);
  cardChipsBridge.mount(body.querySelector('#settings-card-chips'));
  decksBridge.mount(body.querySelector('#settings-decks'));
}

let settingsBody = null;
let detail = null;
let savedTimer = null;

// Settings apply the moment they change, so the footer says so: a brief
// "Saved" beside Done, since there is no Save button to imply it.
export function flashSettingsSaved() {
  const actions = document.querySelector('#settings-modal .modal-actions');
  if (!actions) return;
  let tag = document.getElementById('settings-saved');
  if (!tag) {
    tag = document.createElement('span');
    tag.id = 'settings-saved';
    tag.className = 'settings-saved';
    tag.setAttribute('role', 'status');
    actions.prepend(tag);
  }
  tag.textContent = 'Saved';
  tag.classList.add('show');
  clearTimeout(savedTimer);
  savedTimer = setTimeout(() => tag.classList.remove('show'), 1600);
}

function endDetail(force = false) {
  if (!detail || (detail.finishing && !force)) return;
  const { el, onLeave } = detail;
  detail = null;
  onLeave?.();
  el.remove();
  settingsBody?.classList.remove('in-detail');
  document.getElementById('settings-cancel')?.remove();
  const done = document.getElementById('settings-close');
  if (done) done.textContent = 'Done';
}

// Drill-in view inside the open Settings card: hides the tab panels and shows
// `node` under a back link, so a sub-page never needs a second dialog stacked
// over this one. `saves` relabels Done as Save and adds Cancel, for views that
// hold unsaved edits. `onDone` runs when Done/Save is pressed and may reject to keep the
// view open; `onLeave` runs however the view ends (back, Escape, tab switch,
// Done, Settings closing).
export function openSettingsDetail({ title, backLabel, node, saves = false, onDone, onLeave }) {
  endDetail();
  const body = settingsBody;
  const el = document.createElement('div');
  el.className = 'settings-detail';
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'settings-detail-back';
  back.textContent = `\u2190 ${backLabel}`;
  back.addEventListener('click', () => endDetail());
  const heading = document.createElement('h4');
  heading.className = 'settings-detail-title';
  heading.textContent = title;
  el.append(back, heading, node);
  body.append(el);
  body.classList.add('in-detail');
  detail = { el, onDone, onLeave, finishing: false };
  const done = document.getElementById('settings-close');
  if (saves && done) {
    done.textContent = 'Save';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.id = 'settings-cancel';
    cancel.className = 'ghost';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => endDetail());
    done.before(cancel);
  }
  done?.focus();
  return { finish: finishDetail, leave: () => endDetail() };
}

async function finishDetail() {
  const current = detail;
  if (!current || current.finishing) return;
  current.finishing = true;
  const done = document.getElementById('settings-close');
  if (done) done.disabled = true;
  document.getElementById('settings-cancel')?.setAttribute('disabled', '');
  try {
    await current.onDone?.();
    current.finishing = false;
    if (detail === current) endDetail();
  } catch {
    // The owner reports its own failure; the view stays open to retry.
  } finally {
    current.finishing = false;
    if (done) done.disabled = false;
    document.getElementById('settings-cancel')?.removeAttribute('disabled');
  }
}

function selectTab(body, tabId, focus = false) {
  endDetail();
  if (detail) return;
  body.querySelectorAll('.settings-tab').forEach((tab) => {
    const selected = tab.dataset.tab === tabId;
    tab.classList.toggle('active', selected);
    tab.setAttribute('aria-selected', selected ? 'true' : 'false');
    tab.tabIndex = selected ? 0 : -1;
    if (selected && focus) tab.focus();
  });
  body.querySelectorAll('.settings-panel').forEach((panel) => {
    panel.classList.toggle('hidden', panel.id !== `settings-panel-${tabId}`);
  });
}

// Wire the gear button + modal once at startup. Reuses the shared modal overlay
// styling (centered, backdrop-dismiss, Escape) like every other -modal.
// `server` is the { get(id), set(id, value) } bridge for scope:'server' entries;
// `appearance` is the theme/font-size bridge described above; `onChange(id, value)`
// fires after every write, either scope.
export function initSettings({ server, appearance, onChange, extensions, updates, decks, outsideClients, cardChips, deckScope: scope } = {}) {
  if (scope) deckScope = scope;
  if (server) serverBridge = server;
  if (appearance) appearanceBridge = appearance;
  if (onChange) changeBridge = onChange;
  if (extensions) extensionsBridge = extensions;
  if (updates) updatesBridge = updates;
  if (decks) decksBridge = decks;
  if (outsideClients) outsideClientsBridge = outsideClients;
  if (cardChips) cardChipsBridge = cardChips;
  const btn = document.getElementById('settings-btn');
  const modal = document.getElementById('settings-modal');
  const body = document.getElementById('settings-body');
  if (!modal || !body) return;
  settingsBody = body;

  const closeBtn = document.getElementById('settings-close');
  // Land focus on Done so the modal-scoped Escape handler below fires on a fresh
  // open (a click-opened modal otherwise leaves focus on <body>) — same trick the
  // file-preview / schedule modals use.
  const open = (tabId) => {
    endDetail();
    selectedDeck = OWN_DECK;
    lastDeckChoices = JSON.stringify(deckScope.decks());
    render(body);
    if (typeof tabId === 'string') selectTab(body, tabId);
    // After render, because the mount point only exists once the panels are in
    // the DOM. Every open rebuilds it, so a quarantine reason or a SHA that
    // changed since the last open is current without any subscription here.
    mountAll(body);
    modal.classList.remove('hidden');
    closeBtn?.focus();
  };
  const close = () => {
    if (detail?.finishing) return;
    endDetail();
    if (modal.contains(document.activeElement)) document.activeElement.blur();
    modal.classList.add('hidden');
  };
  openModal = open;

  if (btn) btn.addEventListener('click', () => open());
  // An extension binding keys (or unloading) changes the Shortcuts tab; redraw
  // just that list so an open modal keeps its tab and scroll position.
  keybindings.subscribe(() => {
    const list = body.querySelector('.shortcuts-list');
    if (list) list.innerHTML = shortcutsHtml();
  });
  closeBtn?.addEventListener('click', () => { if (detail) finishDetail(); else close(); });
  window.addEventListener('keydown', (e) => {
    if (!isOpenSettingsKey(e)) return;
    if (!modal.classList.contains('hidden')) {
      e.preventDefault();
      return;
    }
    if (anyModalOpen(document)) return;
    e.preventDefault();
    open();
  }, true);
  modal.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    e.preventDefault();
    if (detail) { if (!detail.finishing) { endDetail(); closeBtn?.focus(); } } else close();
  });
  modal.addEventListener('mousedown', (e) => { if (e.target === modal) close(); });

  body.addEventListener('click', (e) => {
    const tab = e.target.closest('.settings-tab');
    if (tab) {
      selectTab(body, tab.dataset.tab);
      return;
    }
    // The picker's own buttons only: an extension's panel may draw the same
    // .theme-row markup (api.themeButtonHtml) and handle its clicks itself.
    const themeRow = e.target.closest('#settings-panel-appearance .theme-row');
    if (themeRow) {
      appearanceBridge.onThemeSelect(themeRow.dataset.id);
      body.querySelectorAll('#settings-panel-appearance .theme-row').forEach((r) => {
        r.classList.toggle('active', r === themeRow);
        r.setAttribute('aria-pressed', String(r === themeRow));
      });
      return;
    }
    const fontOpt = e.target.closest('.fontsize-opt');
    if (fontOpt) {
      const row = fontOpt.closest('.fontsize-row');
      const size = Number(fontOpt.dataset.size);
      if (row?.dataset.kind === 'chat') appearanceBridge.onChatFontSize(size);
      else appearanceBridge.onFontSize(size);
      // Scoped to the clicked row, NOT the whole modal body: there are two
      // .fontsize-row groups now, and a body-wide query would clear the other
      // setting's highlight on every click, showing no selection at all for it.
      row?.querySelectorAll('.fontsize-opt').forEach((r) => r.classList.toggle('active', r === fontOpt));
      return;
    }
    const segOpt = e.target.closest('.setting-seg-opt');
    if (segOpt) {
      const segRow = segOpt.closest('.setting-row');
      const segDef = byId.get(segRow?.dataset.id);
      if (!segDef || segDef.type !== 'segmented') return;
      setSetting(segDef.id, segOpt.dataset.value, deckOfRow(segRow));
      // Scoped to this row's group, like the two .fontsize-row groups above: a
      // body-wide query would clear another segmented row's highlight too.
      segRow.querySelectorAll('.setting-seg-opt').forEach((b) => {
        const active = b === segOpt;
        b.classList.toggle('active', active);
        b.setAttribute('aria-checked', active ? 'true' : 'false');
      });
      return;
    }
    const toggle = e.target.closest('.setting-toggle');
    if (!toggle) return;
    const row = toggle.closest('.setting-row');
    const def = byId.get(row?.dataset.id);
    if (!def || def.type !== 'toggle') return;
    const deck = deckOfRow(row);
    const next = !readStored(def, deck);
    setSetting(def.id, next, deck);
    toggle.classList.toggle('on', next);
    toggle.setAttribute('aria-checked', next ? 'true' : 'false');
    // Extension rows only: what just happened and what is still pending. Shown
    // on the row rather than as a toast, and only after a real flip, so an
    // unread row carries no standing warning about a state nobody chose.
    if (def.id.startsWith(EXT_SETTING_PREFIX)) {
      showFlipNote(row, extensionFlipNote({ enabled: next }));
    }
  });

  body.addEventListener('change', (e) => {
    const picker = e.target.closest('.settings-deck-picker');
    if (picker) {
      selectedDeck = picker.value;
      renderDeckPanels(body);
      body.querySelector('.settings-deck-picker')?.focus();
      return;
    }
    const select = e.target.closest('.setting-select');
    if (select) {
      const selectDef = byId.get(select.closest('.setting-row')?.dataset.id);
      if (!selectDef || selectDef.type !== 'select') return;
      setSetting(selectDef.id, select.value, deckOfRow(select));
      flashSettingsSaved();
      return;
    }
    const input = e.target.closest('.setting-text-input');
    if (!input) return;
    const def = byId.get(input.closest('.setting-row')?.dataset.id);
    if (!def || def.type !== 'text') return;
    input.value = input.value.trim();
    setSetting(def.id, input.value, deckOfRow(input));
    flashSettingsSaved();
  });

  body.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && e.target.closest('.setting-text-input')) {
      e.preventDefault();
      e.target.blur();
      return;
    }
    const tab = e.target.closest('.settings-tab');
    if (!tab) return;
    const index = layoutTabs.findIndex(({ id }) => id === tab.dataset.tab);
    const next = tabIndexAfterKey(index, e.key, layoutTabs.length);
    if (next === index) return;
    e.preventDefault();
    selectTab(body, layoutTabs[next].id, true);
  });
}
