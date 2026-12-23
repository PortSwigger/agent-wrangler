import semver from 'semver';

// The version of the per-extension `host` façade this server serves. A manifest
// declares the range it was written against as `engines.wranglerApi`; a mismatch
// is a BOOT failure (see host-api/index.js), not a degradation — an extension
// built for a surface this server does not offer is a mistake a human must see.
//
// Bump the MINOR for an additive capability, the MAJOR for a breaking reshape —
// and on a major, add `v2.js` and keep `v1.js` as the shim rather than editing
// the builders in place, so an old manifest's declared range keeps meaning what
// it meant. That is the whole point of carrying the version at all.
//
// An addition to `alwaysPresent` (host-api/index.js) is a MINOR too, even
// though it is not a capability at all: 1.1.0 added `host.settings`, and a
// manifest declaring `^1.1.0` is stating that it needs that key to exist.
//
// So is an addition to the CLIENT half, which is what 1.2.0 is: `api.onMessage`
// / `forExtension().onMessage` (public/slots.js), the inbound seam that makes a
// `board:broadcast` frame actually reach the same extension's browser half —
// before it, app.js's ws ladder had no `ext:` branch and dropped it. There is no
// new server-side key for it, but the number is the only thing a manifest can
// declare a dependency on, and the server serves both halves: a manifest whose
// client module calls onMessage declares `^1.2.0` and then refuses to boot
// against a server whose app.js would drop its frames, which is the whole
// purpose of carrying a version.
//
// And so is an addition to the STORE FACTORY bag, which is what 1.3.0 is:
// `extId` and a read-through `settings` beside the store name (server/index.js
// activateExtension). It is not a façade key either — a factory never gets one
// — but it is the same argument twice over: a manifest whose store factory
// reads `settings` to decide its state-file path is broken, silently, against a
// server that hands it `undefined`, and the declared range is the only thing
// that can say so.
//
// 1.4.0 is `sessions:spawn` growing the options a real extension needed to
// launch work the way core launches it: `worktree` (branch/base/auto/
// folderName, so Agent Wrangler cuts it and stamps the card's record), `addDirs`,
// `taskId` (bound BEFORE launch), `autoMergeOnPass`/`autoFixPrChecks`, and the
// resolved worktree summary on the result. Every one is additive on one
// existing method, so v1.js keeps its builders and no v2.js is needed — but an
// extension that cuts its own worktree because spawn could not is broken in a
// way only the declared range can express, which is what the number is for.
//
// 1.5.0 is the SETTING DEF vocabulary widening: a `select` type, and the
// constraint fields (`min`/`max`/`step`, `maxLength`/`pattern`, `options`)
// enforced on the write path. No façade key again, and the same argument a
// third time — a manifest declaring `type: 'select'` or a `min` is QUARANTINED
// by an older server that has never heard of either, so the declared range is
// the only thing that can say which servers it will load on.
//
// 1.6.0 adds two capabilities: `usage:read` (`host.usage.byCard()`, every card's
// spend summed over every transcript and day it owned, through the shared
// usage-scan memo) and `sessions:bill` (`host.sessions.bill(sessionId,
// liveSessionId)`, which records a headless conversation onto a card's
// `priorLiveSessionIds` so the scanners bill it there, and never repoints the
// card's live conversation). Both exist because the jobs extension had to price
// its board and bill a headless triage run to the card that asked for it, and
// neither is reachable any other way: the scan memo and the entry's prior-id
// list are core singletons a manifest may not import. Additive keys on the
// façade, so v1.js keeps its builders — and a manifest declaring `^1.6.0` is
// saying it needs those two keys to exist, which an older server's
// unknown-capability quarantine is the only thing that can honour.
//
// 1.7.0 is the other kind of CLIENT addition: a `view` contribution may carry
// `badge()`, and core draws the count it returns on the rail button it already
// builds for that view (public/slots.js reportBadges, app.js
// setExtViewBadge). No server-side key again, and the reason the number has to
// move is the reason 1.2.0 did: a manifest whose client half returns a count
// from `badge` gets SILENCE from a server whose slots.js never calls it — no
// error, no quarantine, just a rail button that never says anything — and the
// declared range is the only thing that can tell those two servers apart.
//
// 1.8.0 is the CLIENT half once more: `api.openSession(sessionId)`
// (public/slots.js apiFor, implemented by app.js's base api). It switches the
// board to the grid and selects the card if it is on the board, otherwise
// pending-selects it, sends the core `resume` frame and toasts "Restoring…" —
// what the board itself does for a Search result. An extension could do none
// of that: its `send` is bound to its OWN handler types so it may not send
// `resume`, and there is no other route to the view or the selection. No new
// server-side key, but a manifest whose client half calls `openSession` is
// broken, silently, against a server whose app.js never supplied it, and the
// declared range is the only thing that can say so.
//
// 1.9.0 is the `dispatch.field` slot (public/slots.js) plus the
// `hideDispatchField` manifest key — the first extension surface that shapes a
// CORE form. No new façade key again, and the same argument once more, from
// both halves at once: an older `slots.js` THROWS on an unknown slot name, so
// the whole client module fails to load, and an older SERVER quarantines a
// manifest declaring `hideDispatchField` outright. The declared range is the
// only thing that can say which servers such a manifest will load on.
//
// 1.10.0 adds the `sessions:interrupt` capability (`host.sessions.interrupt(
// sessionId)` → Promise<boolean>): Escape into a live card's pane, so an
// extension can stop a turn without killing the pane. Nothing else reaches a
// pane's keys — `deliver` only pastes text — and the spend-limit extension
// needed exactly this. An additive key, so v1.js keeps its builders. The same
// minor carries three CLIENT/dispatch seams that extension needed to live in
// the board's own chrome rather than beside it: the `card.action` value slot
// (items in the card and Actions menus), the `card.cost` value slot (a numeric
// ceiling core draws into the cost tag as `$8.08 / $50.00`), and a
// dispatch.field contribution's `ext(el)`, which reaches that extension's own
// `onBeforeDispatch` as `ext`. An older slots.js throws on either slot name
// and an older server drops `ext`, so only the range can say so.
//
// 1.11.0 is the CLIENT half again, for a task TILE rather than a card: the
// `task.action` value slot (items in a task tile's right-click menu, subject
// `{ id, name, adhoc }`) and `api.minimiseTask(taskId)`, which tucks the tile
// into the tray the way its header's Minimise does. Minimising is board view
// state app.js owns — not a control frame `send` could carry — so, like
// `openSession`, only the base api can reach it. An older slots.js throws on
// the slot name and has no such method, so only the range can say so.
//
// 1.12.0 is the `codexPolicy` manifest key: a synchronous per-launch hook that
// answers a Codex session's sandbox, approval policy, `--approve-for-me` and
// bypass (validated by extensions/codex-policy.js, resolved by
// createCodexPolicyResolver). No façade key, and a server older than this never
// calls the hook — the manifest loads but its policy is silently ignored, and
// every Codex launch keeps the core defaults. So a manifest declaring
// `^1.12.0` refuses to boot against such a server, which is the only way a
// human learns the policy they chose is not being applied.
//
// 1.13.0 is the CLIENT half: `api.settings()`, the extension's own current
// setting values in the browser. Without it a dispatch.field could not prefill
// from Settings, so the server half had to fill empty fields itself — which
// meant a dispatch could never turn off a toggle Settings had on. An older
// slots.js has no such method, so only the range can say so.
//
// 1.14.0 lets an extension choose which chips a board card shows. Every core
// chip in a card's meta row carries a stable `data-chip` key (cards.js
// CORE_CHIPS), a `card.pill` contribution's key is `<extId>:<id>` and it may
// carry a `label`. `api.cards` (chips, hideChips, renderSample) is gated on
// `cards:hideChips`, the first CLIENT-ONLY capability: it rides `requires` and
// is disclosed like any other, but it has no server façade, so it lives in
// CLIENT_CAPABILITIES rather than as a V1_BUILDERS key. Also the
// `settings.panel` slot (an extension's own block in its settings dialog,
// saved on Done), `api.settings.set(key, value)` → Promise and
// `api.settings.onChange(fn)`, and the `list` setting type with the `hidden`
// and `maxItems` def fields, and `registrar.api` (the contribution api, on the
// registrar register() receives, for load-time use). An older slots.js throws on the slot name and an
// older server quarantines `type: 'list'` and the unknown capability, so only
// the range can say so.
//
// 1.15.0 is what moving the board TODOs out of core needed, and it is mostly
// the CLIENT half again plus one server hook. `task.body` is a slot with one host
// per task tile (Unassigned included) whose contributions may carry
// `weight(taskId, graph)` px, summed into tile sizing; `api.claimDrag(el)` marks an element as carrying an extension-owned
// drag, so the board holds its re-renders and cell highlight while it is claimed;
// `api.openDispatch({ taskId, intent, lockTask })` opens the
// dispatch modal and resolves with the `dispatched` ack (null on cancel);
// `api.requestBoardRender()` asks for a board re-render. Server side: the
// `onTaskDelete({ taskId, host })` manifest hook and `host.tasks.adhocId`
// (under `tasks:read`). An older slots.js throws on the slot name and an older
// server never calls the hook or serves the id, so only the range can say so.
//
// 1.16.0 is the `textarea` setting type: multi-line prose with its own larger
// length cap. A vocabulary widening with no façade key — an older server
// quarantines a manifest declaring it, so only the range can say so.
//
// 1.17.0 is what moving task memory out of core needed: the `hooks` manifest
// object (value hooks core uses the return of, starting with
// `session.launchContext` for env vars and extra directory grants), the
// `activate`/`deactivate` lifecycle functions, the `events` capability
// (`host.events.on/emit`, extension events forced under `ext:<id>:`) and
// `memory:read`/`memory:append` (`host.memory`, provided by the task-memory
// extension). An older server ignores the manifest keys and refuses the
// capabilities, so only the range can say so.
//
// 1.18.0 is what moving Jira out of core needed: the `links.normalise` value hook
// (an extension claims a board link type; core keeps only `pr`) and the
// `link.chip` client value slot (the chip an extension draws for a link of its
// type). An older server ignores the hook and an older slots.js throws on the
// slot name, so only the range can say so.
//
// 1.19.0 lets an extension contribute a RUNTIME — where a session's agent runs —
// through the manifest's `runtimes` array, on the same contract the built-ins
// follow (server/runtimes/index.js): `id`, `label`, exactly one of `wrapLaunch`
// (decorate the agent's command) or `buildLaunch` (replace it), and optionally
// `preflight`, `readLive`, `analyze`, `deliver`, `resumable` and
// `skipsHostResumeGuard`. `buildLaunch` is defined at dispatch only, so a runtime
// using it must declare `resumable: false`, and resume/fork of its cards refuse.
// Around it: `preflight` is handed `{ cwd, agent, workflow, worktree, ext }`
// rather than `{ cwd }`; a runtime's `deliver` receives peer messages
// (send_message) for its cards; `spawn_session` takes a `runtime`; the
// `links:write` capability (`host.links.get/attach`, attach validated through
// the caller's own `links.normalise`) lets a sweep put a link on a card; and on
// the CLIENT, `worktree` is a fifth `hideDispatchField` name, a dispatch.field's
// `hides` may be a function of the draft, and `fields`/`ext` receive the dispatch
// ctx as a second argument. An older server ignores `runtimes` entirely (the
// manifest loads, its runtime is simply never offered) and quarantines the new
// capability and field name, so only the declared range can say so.
//
// 1.20.0 is the CLIENT half again: a `dispatch.field` contribution may carry
// `open(el, ctx)`, called once per dispatch-modal open after core has reset its
// own fields and before the modal is shown (public/slots.js
// openDispatchFields, app.js openDispatchExtFields). Its ctx is update's plus
// `editing` (a saved schedule is being restored) and `saved`, that
// extension's own slice of the saved dispatch's `ext` bag, so editing a
// schedule can finally restore an extension field. No server-side key, but an
// older slots.js never calls `open` — the field silently keeps last time's
// value — so only the declared range can say which servers honour it.
//
// 1.21.0 lets a `list` setting declare `pattern` and `maxLength`, checked
// against EACH item (server/extensions/setting-constraints.js), and the
// Extensions panel now edits a visible list instead of showing a count. An
// older server quarantines either field on a list, so only the declared range
// can say so.
//
// 1.22.0 adds an optional `launchStatus({ entry })` to the runtime contract: a
// runtime whose launch can fail after dispatch returns (a cloud hand-off) says
// whether it worked, spawn_session waits briefly for that answer and returns it
// as `launch`, and list_sessions reports it per row. An older server ignores the
// key (its loader only checks the keys it knows), so the runtime still loads but
// spawn_session reports a failed launch as a success; a manifest that needs the
// caller to hear about it declares `^1.22.0`.
//
// 1.23.0 adds the `tasks:archive` capability (`host.tasks.archive(taskId)`, the
// tile's Archive: the task and every live session assigned to it) and the
// client `api.ui.notify`/`withdraw`, a stack of persistent notifications for
// something the human did not ask about. A manifest calling either declares `^1.23.0`.
//
// 1.24.0 adds the client `api.openTask(taskId)`, the task counterpart of
// `api.openSession`: it shows the task's tile on the board, restoring it from
// the tray if it was minimised. A manifest calling it declares `^1.24.0`.
//
// 1.25.0 adds the client `api.agents()` and `api.agents.onChange(fn)`: the
// dispatch dialog's agent/model/effort list, sourced from the live catalogs,
// so an extension offering its own model picker stops hand-copying the
// vocabulary. A manifest calling it declares `^1.25.0`.
//
// 1.26.0 adds the manifest `keybindings` field and the client
// `api.keys.bind({ combo, scope, when, run, description })`: an extension's
// shortcuts go through the board's keybinding registry (public/keybindings.js)
// and are listed in Settings → Shortcuts. A manifest using either declares `^1.26.0`.
//
// 1.27.0 adds the client `api.openDiff(sessionId, { onClose })`: openSession,
// then that card's diff panel over the grid, with `onClose` called once when
// that panel closes, so a review started from an extension's own view can
// return there. The diff panel is app.js view state no frame can reach, so only
// the base api can open it. The same minor makes openSession land on the card
// rather than only select it: its tile out of the tray and the card scrolled
// into view, for a restored card as well as a live one. A manifest calling
// openDiff declares `^1.27.0`.
//
// 1.28.0 is what an extension quick-launch needs: `effort` (the launch effort,
// null when unrecorded) on graph session and history nodes, the cached
// `history` on every `dispatch.field` update graph (not only ticks where it
// changed), the client `api.dispatch.submit({ model?, effort? })`, and
// `quickLaunch` in the hideable dispatch fields (hiding it also frees ⌘1–⌘3
// for the extension's own bindings). A manifest using any declares `^1.28.0`.
//
// 1.29.0 adds an optional `cost({ entry, liveSid })` to the runtime contract,
// whose `{ usd }` replaces only the card's transcript-priced total, and passes
// `parentId` to `wrapLaunch` on fork. An older server ignores `cost` (its loader
// only checks the keys it knows), so the runtime still loads but shows the
// transcript cost; a manifest that needs its own figure declares `^1.29.0`.
//
// 1.30.0 adds an optional `validateModel({ agent, model, coreModelError })` to the
// runtime contract: a runtime that defines it owns the model vocabulary for its
// sessions, so spawn_session asks it instead of core's per-agent check and hands
// the accepted model over as `ext.<extId>.model`. An older server ignores the key,
// so spawn_session still rejects the runtime's models against the agent's list; a
// manifest that needs MCP spawns with its own models declares `^1.30.0`.
//
// 1.31.0 lets an extension put images in a session's first prompt: the client
// `api.images.stage(file)` (staging upload, resolves the server-minted name), the
// `images` option on `host.sessions.spawn()` (each pasted ahead of the prompt
// once the TUI has booted, the dispatch dialog's path) and the `images:keep`
// capability (`host.images.keep/read/remove`, the extension's own copies, which a
// spawn copies from instead of consuming, so one set of images can seed many
// sessions). A manifest using any declares `^1.31.0`.
//
// 1.32.0 adds the `session.prepare` hook (server/session-prepare.js): awaited
// before a new session's worktree is created, it may abort the dispatch or
// return warnings. A manifest declaring it declares `^1.32.0`.
//
// 1.33.0 adds `runtime` to the client's `api.dispatch.submit({ model, effort,
// runtime })`, the client `api.runtimes()`, and `ownsModel` on
// graph.extensions[].runtimes: for a runtime that
// owns its models, `model` goes to `ext.<extId>.model` as spawn_session sends it.
// An older client ignores `runtime` and launches on whatever runtime is selected,
// so a manifest that passes it declares `^1.33.0`.
//
// 1.34.0 adds an optional `liveByTmux` boolean to the runtime contract: a
// `wrapLaunch` runtime whose pane runs a wrapper process discovery can't see
// through (a sandbox's `exec` client) reads as live while its tmux is alive,
// the way a `buildLaunch` runtime already does. An older server quarantines no
// unknown runtime key, so the card silently reads as dormant there; a manifest
// that needs it declares `^1.34.0`.
//
// 1.35.0 adds notification.cue, api.onConnect and per-request extension handler replies.
//
// 1.36.0 adds `cwd` and `images` to the client `api.openDispatch`: prefill the
// dialog's folder and attach images already staged with `api.images.stage`, as
// chips the human can remove. An older client drops both silently, so the
// modal opens on the task's folder with no images; a manifest that needs them
// declares `^1.36.0`.
//
// 1.37.0 adds the optional runtime `agents` (agent ids, default ['claude']):
// dispatch and spawn_session refuse an agent the runtime doesn't list, the
// dialog disables its option for one, and graph.extensions[].runtimes and
// `api.runtimes()` carry it. An older server quarantines no unknown runtime
// key, but keeps the runtime Claude-only; a manifest that needs it declares
// `^1.37.0`.
//
// 1.38.0 adds the capability `files:view` and the client `api.openFile(path)`
// and `api.files` (`canOpen(path)`, `types()`). The extension registers the
// local files it may show with `host.files.allow(paths)`; the human opens one in
// a viewer panel (markdown rendered, images shown). `api.files` is undefined on
// an older board, so a manifest that needs it declares `^1.38.0`.
//
// 1.39.0 adds the manifest's optional `earlyAdopter: { branch }` (mirrored in
// package.json's wranglerExtension block) and a per-install opt-in that makes
// install, the update check and updates follow that branch, falling back to the
// default branch when the remote lacks it. The host draws no UI for it: the
// client gets `api.earlyAdopter` (`branch`, `enabled()`, `set(on)`) and
// `api.onThemeChange(fn)`, so an extension builds its own. An older server
// ignores the key and an older board has neither api, so a manifest that needs
// them declares `^1.39.0`.
//
// 1.40.0 adds the client value slot `file.open` and the client-only capability
// `files:open` that gates it: `open({ path, sessionId, source }, graph, api)`
// returning true takes a file link clicked in a session's chat or terminal
// (`source` 'chat' or 'terminal') instead of the board's preview. Contributions
// are asked in load order and the first true wins. An older board throws on the
// unknown slot name, so a manifest that uses it declares `^1.40.0`.
//
// 1.41.0 adds `offBoard` to `host.sessions.spawn()`: `true` stamps the card with
// the caller's extension id, and the board's grid, keyboard nav and Attach picker
// leave it out while it stays in the graph, so the extension can show and drive
// it in its own view. It resumes, archives and bills like any other card, and
// `sessions:read` reports the stamp as `offBoard`. An older server refuses no
// unknown spawn option, so the card silently lands on the board; a manifest that
// needs it declares `^1.41.0`.
//
// 1.42.0 adds the client `api.mountSession(el, sessionId, { onMaximize })`:
// the board's session panel (header controls, panel sections, chat, terminal,
// and the diff as a third view in place) lent to an extension's own element,
// resuming or restoring the session as openSession does, with a handle to swap
// the session (`show`) and give the panel back (`unmount`). An older board has
// no `api.mountSession`, so a manifest that needs it declares `^1.42.0`.
//
// 1.43.0 adds the manifest's optional `themes`: a directory (inside the
// manifest's `dir`) of `<id>/theme.json` + assets. An enabled extension's themes join the Settings theme
// picker and /api/styles, their declared assets serve from /styles/<id>/, and
// turning the extension off takes them away again. An older server ignores the
// key, so the extension loads with no themes; a manifest that uses it declares
// `^1.43.0`.
//
// 1.44.0 adds the client `api.themeButtonHtml(style, { active })`: the Settings
// theme picker's button (icon tile and colour swatch in the theme's own
// colours) for an /api/styles entry, so an extension listing themes matches the
// picker. An older board has no `api.themeButtonHtml`, so a manifest that uses
// it declares `^1.44.0`.
//
// 1.45.0 adds `view: 'diff'` to the client `api.mountSession` options and to its
// handle's `show(id, opts)`: the lent panel opens on that session's Diff
// rather than its Chat or Terminal. An older board ignores the option and opens
// on Chat or Terminal as before, so a manifest that needs it declares `^1.45.0`.
//
// 1.46.0 adds `theme` on a toggle setting def: the id of one of the manifest's
// own themes, which the toggle switches. False leaves that theme out of the
// picker and /api/styles and stops serving its assets; unset counts as on. An
// older server ignores the field, so the toggle switches nothing; a manifest
// that relies on it declares `^1.46.0`.
//
// 1.47.0 adds spawner, extension data and runtime kind to session.prepare;
// fork parentId and deliberate refusal to session.launchContext; ownLaunch to
// client runtime metadata; and validate(el, ctx) to dispatch.field. Extensions
// that depend on these launch contracts declare `^1.47.0`.
//
// 1.48.0 adds ext to sessions.spawn, client dispatchFields.mount for extension-
// owned dialogs, and sessions:env / sessions.launchEnv for headless environments.
// Launch-context hooks receive their own ext slice and reason 'headless';
// one-shot Claude runs merge the resulting env after cleaning the process env.
// Extensions that depend on these launch surfaces declare `^1.48.0`.
//
// 1.49.0 adds the optional `autoEffort` on each model of the client
// `api.agents()`: the effort level the agent uses for that model when a launch
// passes none ("Auto"), resolved from the user's and organization's settings,
// and absent when unknown. An older board never sets it, so a manifest that
// reads it declares `^1.49.0` or treats its absence as unknown.
//
// 1.50.0 adds `presentation: 'dialog'`, `title` and `key` to terminals.create,
// and terminals.alive(terminalId). A dialog (which needs a key) opens only in the
// tab whose control frame the handler is serving, over whatever is open there;
// closing it detaches and leaves the shell running, and a create with the same
// live `key` presents that shell again. The result gains `reused`. An older
// server ignores the options and opens the sidebar pane in every tab, and has no
// `alive`, so a manifest that needs either declares `^1.50.0`.
//
// 1.51.0 adds `refuseIfSet` to session.launchContext: variable names checked in
// the pane after the user's shell starts, refusing the launch when any is set.
// A launch context whose env sets CLAUDE_CONFIG_DIR also gets the default
// launch's folder trust written into that dir's .claude.json, authorised by the
// server's own Claude config. An older server ignores `refuseIfSet` and launches,
// so a manifest that relies on it declares `^1.51.0`.
//
// 1.52.0 adds the client `session.inputGate` slot and `api.refreshInputGates()`:
// a gate answering `{ reason, label? }` drops typed terminal input for that
// session (pointer reports still pass) and disables its chat composer. An older
// board never asks the slot, so a manifest that relies on it declares `^1.52.0`.
//
// 1.53.0 adds board.tray ownership, its task and background menu hooks and
// atomic client setMinimisedTasks. Extensions using them declare `^1.53.0`.
//
// 1.54.0 adds `codexConfig` to session.launchContext: nonsecret Codex config
// overrides passed as `-c key=value` on a Codex dispatch, resume and fork.
// Reserved and credential-shaped keys or values are dropped and logged. An older
// server ignores the field and launches without them, so a manifest that relies
// on it declares `^1.54.0`.
//
// 1.55.0 adds `remoteControl: { name }` to sessions.spawn: a Claude session
// launched, and resumed every time after, with `--remote-control <name>`. Any
// other agent is refused by name. An older server refuses nothing and launches
// without the flag, so a manifest that relies on it declares `^1.55.0`.
//
// 1.56.0 adds the client `api.modelFront`: deeply frozen benchmark data and
// pure maths bound to core's committed rows, including the quality/cost curve
// and fitting caller-owned programme slots to an installed catalog's front.
// There is no server capability or shared picker UI. An extension using this
// surface declares `^1.56.0`; an older board cannot supply its data or maths,
// so the range makes that missing client contract a visible boot failure.
//
// 1.58.0 adds `disallowedTools: string[]` to sessions.spawn: a Claude session
// launched, forked and resumed every time after with `--disallowed-tools`, so
// the named tools stay gone across idle-suspend, mail and snooze wakes. Entries
// are plain tool names; anything else, and any other agent, is refused. An
// older server ignores the option and launches with every tool, so a manifest
// that relies on it declares `^1.58.0`.
//
// 1.59.0 adds session status projections and session-status events for every
// session. Extensions relying on these fields or events declare `^1.59.0`.
//
// 1.60.0 adds `days` to each `host.usage.byCard()` row: the card's spend per UTC
// day, `{ 'YYYY-MM-DD': { usd, estimatedUsd, byModel: { model: { usd,
// estimatedUsd } } } }`, summed from the same day bags as `usd`. The existing
// fields are unchanged. An older server's rows have no `days`, so a manifest that
// reads it declares `^1.60.0`.
//
// 1.61.0 widens session rows' `waitingReason` for Claude: 'permission' for a
// prompt (null before), and 'auto-block' for Claude Code's timed auto-mode
// safety check, which denies itself when its countdown runs out. It adds
// `autoBlockSeconds`, the seconds that countdown had left when the board last
// read the pane. A manifest that tells the two apart declares `^1.61.0`.
//
// 1.62.0 adds `secretEnv` and `claudeHooks` to session.launchContext. `secretEnv`
// is env whose values never reach argv, the tmux start command, logs or the
// graph: a pane launch (local or devcontainer) sources and deletes a 0600 file
// before the agent starts, and a headless launch, `sessions.launchEnv` included,
// gets it in-process. `claudeHooks` adds PreToolUse and PostToolUse groups to a
// Claude launch's --settings after core's own. An older server ignores both, so
// a manifest that relies on either declares `^1.62.0`.
//
// 1.63.0 extends `waitingReason: 'permission'` to Codex: a Codex session row at
// its command or patch approval prompt (`--ask-for-approval on-request`) is
// needs-you with waitingFor 'Codex is asking for approval' and waitingReason
// 'permission' (null before). A manifest that relies on Codex approvals
// carrying the reason declares `^1.63.0`.
//
// 1.64.0 is the CLIENT half: `api.updateStatus()` (public/slots.js), the calling
// extension's own `{ behind, commits, capped, branch, checkedAt }` from the
// update checks its Extensions row reads, or null (built-in, hand-placed,
// Automatic updates Off, no check yet), with `api.updateStatus.onChange(fn)`. An
// older board has no `updateStatus`, so an extension that shows it either checks
// for the function or declares `^1.64.0`.
//
// 1.65.0 is CLIENT-only too: `api.targets` (what the board can press, under keys
// that survive redraws, a change event, `press(key)` behind the client-only
// `board:press` capability, and badges the board draws with the extension's
// text), `api.front()` with `front.onChange`, and `api.rail.button()` with its
// progress ring. An older board has none of them, so an extension that uses them
// declares `^1.65.0`.
//
// 1.66.0 adds the `agents:read` capability (`host.agents.list()`, every
// registered agent with its availability, models and capability flags) and
// `resolved`, the full model id, on each model of the client `api.agents()`. An
// older server quarantines the unknown capability and an older board's models
// have no `resolved`, so a manifest reading either declares `^1.66.0`.
//
// 1.67.0 adds the `agents:headless` capability (`host.agents.headless({ prompt,
// stdin, agent?, model?, effort?, timeoutMs? })`, a tool-less one-shot on any
// agent whose adapter has a `headless` capability, on Settings › Background
// model when no model is named), the `headless` capability flag and each
// model's `background` mark on `host.agents.list()` rows, and an optional third
// `agent` argument to `host.sessions.bill`, which bills a run by another agent
// than the card's own. An older server quarantines the unknown capability and
// lists neither field, so a manifest using any of them declares `^1.67.0`.
//
// 1.68.0 is CLIENT-only: `api.sessionPanel` for the open session's panel, on the
// board or lent to an extension view: `view()` ('chat', 'terminal' or null),
// `scroll(how)` (the Chat stream, or the Terminal by wheel reports as the wheel
// does) and `type(text, { submit })` behind the new client capability
// `session:type`, refused while the session's `session.inputGate` holds. The
// open Terminal is listed by `api.targets` as `panel:terminal` (pressing it
// focuses it) and `api.front()` gains `panel`. An older board has none of them,
// so an extension that uses them declares `^1.68.0`.
//
// 1.69.0 lets `sessions.spawn`'s `disallowedTools` hold Claude permission rules
// such as `Bash(gh pr merge:*)` beside plain tool names, each passed to Claude
// as its own argument so its spaces survive launch, resume and fork. An older
// server refuses a rule by name before anything launches, so a manifest that
// spawns with one declares `^1.69.0`.
// 1.70.0 adds `links:read`: `host.links.get(sessionId)` without attach.
// Extensions needing read-only session links declare `^1.70.0`.
//
// 1.71.0 is CLIENT-only: `api.ui.toast({ severity, text, detail, actions })`
// shows a transient message in the board's own toast stack, so it is seen on
// every view and above an open dialog. An older board has no `ui.toast`, so an
// extension that calls it either checks for the function or declares `^1.71.0`.
//
// 1.72.0 adds telemetry. `telemetry:emit` gives `host.telemetry.{on, emit, ref,
// repo, model}` for the events a manifest declares under `telemetry.events`
// (typed fields from a closed vocabulary with no string type, sent as
// `<id>.<name>`). Core owns where they go (its built-in collector, overridable
// by AW_TELEMETRY_URL or config `telemetry.url`), the queue, batching and
// retries. Telemetry is always on, with no switch. A manifest
// cannot name a destination. The manifest also gains an optional `version`,
// stamped on its events. An older server quarantines the unknown capability, so
// a manifest using it declares `^1.72.0`.
//
// 1.73.0 widens the telemetry `ms` type from 24 hours to 366 days (the
// collector's bound), so a card's or a job's whole life fits. An older server
// throws on an `ms` value past 24 hours, so an emitter sending one declares
// `^1.73.0`.
//
// 1.74.0 splits a manifest into a deck half and a board half: `board: {
// client, styles, themes }` beside a `boardApi` range, paired with the deck's
// GET /deck entry by id and boardApi (server/extensions/manifest-halves.js). An
// unsplit manifest still loads as both halves. The board half gains
// `api.state()` / `api.onState(fn)` (its own `ext.<id>` state from the state
// frame), `api.act(name, args, { session })` (its own `ext.<id>.<name>` action,
// resolving with the result) and `api.styles()` (the board's style list). An
// older server ignores `board` and loads no board half, so a split manifest
// declares `^1.74.0`.
//
// 1.75.0 names each card by deck and session: every session row the board
// hands a board half (slot updates, the graph) carries `deckId`, the id of the
// deck it is on (GET /deck), and `cardKey`, `<deckId>/<sessionId>`. Session ids
// in the API (openSession, mountSession, actions) stay as they were. An older
// board leaves both out, so a board half that reads them declares `^1.75.0`.
//
// 1.76.0 shows sessions from several decks on one board: while the board's
// deck list (server/board-decks.js) holds more than one deck, every session
// row a board half gets also carries `deckName` and `deckColour`, and
// `deckUnreachable: true` while that deck is not connected. With one deck the
// rows carry none of them, as before. A board half that reads them declares
// `^1.76.0`.
//
// 1.77.0 shows each deck's tasks on a board with several decks: the
// `board.tray` context's `tasks` also lists every other deck's tasks, with ids
// scoped `<deckId>/<taskId>`, and with more than one deck each real task
// carries `deckName`. `minimiseTask` and `setMinimisedTasks` take those ids.
// With one deck the context is as before. A tray that reads `deckName`
// declares `^1.77.0`.
//
// 1.78.0 adds manifest hooks `session.beforeSpawn` and `session.spawned` for
// new-session launches across providers and launch sources. The first can
// refuse with a reason or return extension-owned data; the second receives
// that data and the new session id after launch. Both time out and fail open;
// a timeout does not cancel extension code already running.
//
// 1.79.0 enforces the metadata-only contract of `host.mail.list(sessionId)`
// under `mail:read`: id, from, fromLabel, at, size, state and readAt, without
// bodies or excerpts. Core list_mail retains bounded previews through a
// separate accessor that is not available on the extension facade. Extensions
// relying on sender/time metadata without reading text can declare `^1.79.0`.
//
// 1.80.0 adds approvalPolicy to sessions.spawn: on-request or never for
// Codex, retaining its configured sandbox. The resolved codexPolicy persists
// for launch, resume and fork; combined bypass/approve-for-me modes are resolved
// to their underlying sandbox with the requested approval.
// Extension Codex policy answers retain precedence.
//
// 1.81.0 lets one board half serve every deck that reports its extension: the
// client `api.decks()` (each such deck with its `status`, 'ready',
// 'incompatible' when it lists the extension with another boardApi than the
// board's half, or 'unreachable') with `api.decks.onChange(fn)`, `api.state({
// deck })` for that deck's own state, and `api.act(name, args, { deck })`,
// which goes to that deck alone and is refused for an incompatible one;
// `api.send` takes `deck` the same way, and another deck's `ext:<id>` message
// arrives carrying `fromDeck`. A `task.body` or `task.action` contribution
// registered with `decks: true` is also offered another deck's task, whose
// subject carries `deckId` and `deckTaskId`. An older board has no
// `api.decks`, so a board half that uses any declares `^1.81.0`.
//
// 1.82.0 lets the client `api.openDispatch({ taskId })` name another deck's task
// by its board id (`<deckId>/<id>`): the dialog opens on that deck, in that task,
// and the session starts there. A board half that does declares `^1.82.0`.
//
// 1.83.0 adds a runtime's `statusEvents: true`: its Claude and Codex sessions post
// their status to the session API's POST /status-event, and their cards take
// status from those events instead of status files. `wrapLaunch` is handed
// `statusHook: { script }` for such a launch. A manifest that needs it declares
// `^1.83.0`.
//
// 1.84.0 adds a runtime's optional `location` (server/runtimes/index.js): its
// sessions run somewhere core cannot see. Core calls `provision` at dispatch,
// `open` before each launch, `suspend` on idle (per `suspendIdleHours`),
// `resume` before a resume or fork, `unpushed` before archive and `delete` on
// archive and forget, and reads `transcript`, `diff` and `codexId`, capping and
// shape-checking each answer. A runtime without it is unchanged.
//
// 1.85.0 lets an extension dispatch on such a runtime: `sessions.spawn({
// runtime, repos, branch, base })`. `sessions.archive` and `tasks.archive`
// refuse a location card with unpushed commits, answering `{ unpushed }`,
// unless called with `{ allowUnpushed: true }`, and a `sessions:read`
// projection carries the card's `repos`. A manifest using any declares `^1.85.0`.
//
// 1.86.0 adds `location` to the client `api.runtimes()`: true for a runtime
// whose sessions run at a location. A board half reading it declares `^1.86.0`.
//
// 1.87.0 adds the deck's runtime offer. The deck's `--runtimes <ids>` startup
// option (env `AW_RUNTIMES`), read once at start, picks the runtimes it offers;
// nothing changes it while the deck runs. A location runtime is offered only when
// every runtime the deck offers is one, so such a deck starts nothing on its own
// machine (no local launch, no plain terminal). The client `api.runtimes()` and
// graph.runtimeOffer carry `unavailable`, the reason a runtime the deck has can't
// be launched on, and the `/deck` descriptor carries `offeredRuntimes` (the
// startup pick, null for every runtime); `sessions.spawn`, `sessions.wake` and
// `api.openTerminal` refuse the same. A session at a location starts children on
// its own runtime when none is named and is refused one on this machine. A
// manifest or board half reading `unavailable` declares `^1.87.0`.
//
// 1.88.0 lets a location card gain GitHub repos after dispatch: the human adds
// them from the card, or allows a session's `request_repo`. Core appends them to
// `entry.repos` on the card and every card sharing its ref, then calls the
// runtime's `open({ ref, entry, phase: 'repos' })` before the session is told,
// so a runtime limiting what a card reaches lets the new repos through there; a
// throw adds nothing. A suspended card's runtime hears at its next `resume`
// open. A session spawned by a location session gets only the named repos its
// spawner holds; the rest are withheld (`withheldRepos` on the dispatch result)
// until the human allows a request. A runtime that reads `phase: 'repos'`
// declares `^1.88.0`.
//
// 1.89.0 session projections expose `relaunchedAt` and take `lastActivity`
// from live graph activity. Extensions relying on these declare `^1.89.0`.
//
// 1.90.0 adds own-only host.extension.receipt() and graph.extensions[].runningSha.
//
// 1.91.0 exposes provider-neutral lastTurn outcomes on session projections.
// 1.92.0 adds host.agents.front() under agents:read.
// 1.93.0 adds durable URL-keyed PR observations and pr:observation events.
// 1.94.0 adds pre-front agents and excludeModels restrictions to host.agents.front().
// 1.95.0 distinguishes manual archived restores in launchContext and onResume reasons.
//
// 2.0.0 is the major the deck API makes. The 2.x contract is what the deck
// API offers: a board half beside `boardApi` in a split manifest, its state
// through `api.state()`, the session view without the fields it drops, files
// through the session.file and deck.ext-file actions, and GET /deck, /ws?api=1
// and /pty on the deck's own port. Everything 1.x reached beyond that (an
// unsplit manifest, extension keys on the graph, the dropped session fields,
// GET /file and /ext-file, /ws without ?api=, the deck's routes on the board's
// port) is the v1 shim: adapters over the deck API (server/deck/legacy.js,
// public/legacy-surface.js) that warn once and send `core.deprecated`
// telemetry, kept until 3.0 removes them. A `^1` manifest boots on the shim
// and its `host.version` reads V1_SHIM_VERSION. No façade key was reshaped, so
// both majors build from V1_BUILDERS and no v2.js exists yet.
//
// 2.1.0 adds the `schema:zod` capability (host.schema.z).
// 2.2.0 adds the board's `task.button` slot: an icon button in a task tile's
// title bar, beside New session. Board halves using it declare `^2.2.0`.
// 2.3.0 adds the `board:wasm-worker` capability: while an enabled extension
// holds it, the board's pages are sent WASM_WORKER_CSP (http-handler.js), which
// lets a board half run a blob: worker that compiles WebAssembly and evaluates
// strings. An older server quarantines the unknown capability, so a manifest
// declaring it declares `^2.3.0`.
// 2.4.0 adds required tool policies (manifest `toolPolicy`, server/tool-policy.js),
// `agents:headless-tool` (host.agents.headlessTool, with the manifest's
// `headlessTools`) and `operations:run` (host.operations.run/accepting). An
// older server quarantines the unknown capabilities and ignores `toolPolicy`,
// so a manifest relying on any of them declares `^2.4.0`.
// 2.5.0 adds, client side only, `api.updateStatus.core()` / `.core.onChange` (is
// Agent Wrangler itself out of date) and `api.updateStatus.openSettings(tab)`
// (Settings on Updates or Extensions). Board halves feature-detect them or
// declare `^2.5.0`.
// 2.6.0 adds, client side only, `{ mode, prUrl }` on `api.openDiff` and on
// `api.mountSession`'s `view: 'diff'` (and its handle's show): the scope the diff
// opens on, 'uncommitted', 'branch', 'pr' or 'auto'. An older board ignores it
// and opens on Uncommitted, so board halves that need it declare `^2.6.0`.
// 2.7.0 adds `retryable: true` beside a `session.launchContext` `refuse`: core's
// automated wakes retry such a refusal with backoff before surfacing it. An older
// server ignores the flag and surfaces the refusal at once, so a manifest needs
// no range change to send it.
// 2.8.0 adds `onWhenUnset: true` on a toggle setting def: the Extensions panel
// draws the switch On while no value is stored, so its first click stores false.
// The stored value still reads `undefined` and the extension supplies its own
// fallback. An older board draws it Off, so a manifest needs no range change.
// 2.9.0 adds `{ type }` on `host.mail.send(to, text, { type })`: 'action' (the
// default) or 'info', which never wakes or prompts an idle or dormant recipient
// and waits for its next turn. `host.mail.list` rows carry `type` too. An older
// server ignores the option and delivers info mail as action mail, so a manifest
// that relies on the hold declares `^2.9.0`.
// 2.10.0 adds `currentEffort` on board session nodes: the effort of the session's
// latest main-thread request (Claude), else its launch `effort`. An older server
// leaves it unset, so a board half reading it falls back to `effort` or declares
// `^2.10.0`.
export const HOST_API_VERSION = '2.10.0';

// The last 1.x, which every `^1` range this server honours is served as.
export const V1_SHIM_VERSION = '1.96.0';

// The version this server serves `range` as: HOST_API_VERSION, the v1 shim, or
// null for neither. A null/absent range is "no constraint" and gets the
// current version — declaring the range is optional, getting it wrong is not.
export function servedVersion(range) {
  if (range == null || range === '') return HOST_API_VERSION;
  if (!isValidRange(range)) return null;
  if (semver.satisfies(HOST_API_VERSION, range)) return HOST_API_VERSION;
  if (semver.satisfies(V1_SHIM_VERSION, range)) return V1_SHIM_VERSION;
  return null;
}

export function servesRange(range) {
  return servedVersion(range) != null;
}

// Deliberately DUPLICATED as a one-liner in server/extensions/index.js: that
// module is a leaf (it may not import anything under host-api/), but the loader
// has to reject a malformed range at manifest-load time, before any façade
// exists. Keep the two identical; they are one definition split by the leaf rule.
export function isValidRange(range) {
  return semver.validRange(range) != null;
}
