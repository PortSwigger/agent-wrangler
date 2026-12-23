import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import semver from 'semver';
import { HOST_API_VERSION, V1_SHIM_VERSION, servedVersion, servesRange, isValidRange } from './version.js';

test('HOST_API_VERSION is a real semver version', () => {
  assert.ok(semver.valid(HOST_API_VERSION), HOST_API_VERSION);
});

// Pinned, because the number is a promise to manifests: 1.1.0 added
// host.settings to alwaysPresent, 1.2.0 added the client-side onMessage seam
// (public/slots.js), 1.3.0 added `extId`/`settings` to the store factory bag
// (server/index.js), 1.4.0 added the worktree/addDirs/taskId/PR-automation
// options to `sessions:spawn` (host-api/v1.js), 1.5.0 widened the setting-def
// vocabulary, 1.6.0 added the `usage:read` and `sessions:bill` capabilities,
// 1.7.0 added the `view` slot's `badge`, 1.8.0 the client-side `openSession`
// (both public/slots.js), 1.9.0 the `dispatch.field` slot and
// `hideDispatchField` manifest key, 1.10.0 the `sessions:interrupt`
// capability, 1.11.0 the `task.action` slot and client-side `minimiseTask`
// 1.12.0 the `codexPolicy` manifest key, 1.13.0 the client `api.settings()`,
// 1.14.0 the chip veto (`cards:hideChips`), `settings.panel` and the `list` setting type,
// 1.15.0 the `task.body` slot, `claimDrag`, `openDispatch`, `onTaskDelete` and `host.tasks.adhocId`,
// 1.16.0 the `textarea` setting type,
// 1.17.0 the `hooks` manifest object, `activate`/`deactivate`, `host.events` and `host.memory`,
// 1.18.0 the `links.normalise` hook and the `link.chip` slot,
// 1.19.0 the `runtimes` manifest key, `links:write` and the `worktree` dispatch field,
// 1.20.0 the `dispatch.field` `open(el, ctx)` hook,
// 1.21.0 per-item `pattern`/`maxLength` on a `list` setting,
// 1.22.0 the runtime `launchStatus` hook,
// 1.23.0 `tasks:archive` and the client `api.ui.notify`,
// 1.24.0 the client `api.openTask`,
// 1.25.0 the client `api.agents`,
// 1.26.0 the manifest `keybindings` and client `api.keys.bind`,
// 1.27.0 the client `api.openDiff`,
// 1.28.0 node `effort`, `api.dispatch.submit` and the `quickLaunch` field,
// 1.29.0 the runtime `cost` hook and fork `parentId` on `wrapLaunch`,
// 1.30.0 the runtime `validateModel` hook,
// 1.31.0 `images:keep`, `spawn({ images })` and the client `api.images.stage`,
// 1.32.0 the `session.prepare` hook,
// 1.33.0 `runtime` on `api.dispatch.submit` and runtime `ownsModel`,
// 1.34.0 the runtime `liveByTmux` flag,
// 1.35.0 `notification.cue`, `api.onConnect` and handler `reply`,
// 1.36.0 `cwd` and `images` on the client `api.openDispatch`,
// 1.37.0 the runtime `agents` list,
// 1.38.0 `files:view`, the client `api.openFile` and `api.files`,
// and 1.39.0 `earlyAdopter`, the client `api.earlyAdopter` and `api.onThemeChange`,
// and 1.40.0 the `file.open` slot and `files:open`,
// and 1.41.0 `offBoard` on `sessions.spawn`,
// and 1.42.0 the client `api.mountSession`,
// and 1.43.0 the manifest `themes`,
// and 1.44.0 the client `api.themeButtonHtml`,
// and 1.45.0 `view: 'diff'` on `api.mountSession`,
// and 1.46.0 `theme` on a toggle setting def,
// and 1.47.0 prepare context, launch refusal/fork parent, runtime ownLaunch and dispatch validation,
// and 1.48.0 spawn extension data, hosted dispatch fields and headless launch environments,
// and 1.49.0 `autoEffort` on the client `api.agents()` models,
// and 1.50.0 dialog presentation, title and key on terminals.create, and terminals.alive,
// and 1.51.0 launch-context `refuseIfSet` and login config trust,
// and 1.52.0 the client `session.inputGate` slot and `api.refreshInputGates`,
// and 1.53.0 board.tray ownership and atomic client setMinimisedTasks,
// and 1.54.0 launch-context `codexConfig`,
// and 1.55.0 `remoteControl` on sessions.spawn,
// and 1.56.0 the client modelFront data and maths,
// and 1.58.0 `disallowedTools` on sessions.spawn,
// and 1.59.0 session status projections and session-status events,
// and 1.60.0 per-day, per-model `days` on usage.byCard rows,
// and 1.61.0 `waitingReason` 'permission' / 'auto-block' and `autoBlockSeconds` on session rows,
// and 1.62.0 launch-context `secretEnv` and `claudeHooks`,
// and 1.63.0 `waitingReason` 'permission' on Codex approval prompts,
// and 1.64.0 the client `api.updateStatus()`,
// and 1.65.0 the client `api.targets`, `api.front` and `api.rail`,
// and 1.66.0 `agents:read` and the client models' `resolved`,
// and 1.67.0 `agents:headless`, the `headless` flag, the Background model mark and sessions.bill's agent,
// and 1.68.0 the client `api.sessionPanel`, `session:type`, the Terminal target and `front().panel`,
// and 1.69.0 permission rules in sessions.spawn `disallowedTools`,
// and 1.70.0 the `links:read` capability,
// and 1.71.0 the client `api.ui.toast`,
// and 1.72.0 `telemetry:emit`, the manifest `telemetry` block and `version`,
// and 1.73.0 the telemetry `ms` type up to 366 days,
// and 1.74.0 split manifests and the board half's state, onState, act and styles,
// and 1.75.0 `deckId` and `cardKey` on the board's session rows,
// and 1.76.0 `deckName`, `deckColour` and `deckUnreachable` on them,
// 1.77.0 every deck's tasks, with `deckName`, in the `board.tray` context,
// 1.78.0 the beforeSpawn and spawned hooks
// 1.79.0 metadata-only extension mail lists
// 1.80.0 Codex approvalPolicy in sessions.spawn
// 1.81.0 the board half's per-deck `decks`, `state({ deck })`, `act`'s and `send`'s `deck`, `fromDeck` and `decks: true` task contributions,
// 1.82.0 `openDispatch` on another deck's task,
// 1.83.0 a runtime's `statusEvents`,
// 1.84.0 the runtime `location` hooks,
// 1.85.0 `sessions.spawn({ runtime, repos, branch, base })`, `allowUnpushed` and projection `repos`,
// 1.86.0 `location` in the client `api.runtimes()`,
// 1.87.0 the deck's runtime offer and `unavailable`,
// 1.89.0 live session activity and relaunch timestamps,
// 1.90.0 own-only installed and running extension receipts,
// 1.91.0 provider-neutral lastTurn outcomes,
// and a manifest declaring any of those
// ranges is saying it needs that surface to exist. An additive change bumps the
// minor and keeps every ^1.0.0 manifest served by the same builders. 2.0.0 is
// the deck API major: every 1.x range is still served, on the v1 shim (1.96.0).
test('the served version is 2.10.0, and every 1.x manifest range the v1 shim can honour passes', () => {
  assert.equal(HOST_API_VERSION, '2.10.0');
  assert.equal(V1_SHIM_VERSION, '1.96.0');
  assert.equal(servesRange('^1.96.0'), true);
  assert.equal(servesRange('^1.95.0'), true);
  assert.equal(servesRange('^1.94.0'), true);
  assert.equal(servesRange('^1.47.0'), true);
  assert.equal(servesRange('^1.48.0'), true);
  assert.equal(servesRange('^1.49.0'), true);
  assert.equal(servesRange('^1.50.0'), true);
  assert.equal(servesRange('^1.51.0'), true);
  assert.equal(servesRange('^1.52.0'), true);
  assert.equal(servesRange('^1.53.0'), true);
  assert.equal(servesRange('^1.54.0'), true);
  assert.equal(servesRange('^1.55.0'), true);
  assert.equal(servesRange('^1.56.0'), true);
  assert.equal(servesRange('^1.57.0'), true);
  assert.equal(servesRange('^1.58.0'), true);
  assert.equal(servesRange('^1.59.0'), true);
  assert.equal(servesRange('^1.60.0'), true);
  assert.equal(servesRange('^1.61.0'), true);
  assert.equal(servesRange('^1.62.0'), true);
  assert.equal(servesRange('^1.63.0'), true);
  assert.equal(servesRange('^1.64.0'), true);
  assert.equal(servesRange('^1.65.0'), true);
  assert.equal(servesRange('^1.66.0'), true);
  assert.equal(servesRange('^1.67.0'), true);
  assert.equal(servesRange('^1.68.0'), true);
  assert.equal(servesRange('^1.69.0'), true);
  assert.equal(servesRange('^1.70.0'), true);
  assert.equal(servesRange('^1.71.0'), true);
  assert.equal(servesRange('^1.72.0'), true);
  assert.equal(servesRange('^1.73.0'), true);
  assert.equal(servesRange('^1.74.0'), true);
  assert.equal(servesRange('^1.75.0'), true);
  assert.equal(servesRange('^1.76.0'), true);
  assert.equal(servesRange('^1.77.0'), true);
  assert.equal(servesRange('^1.78.0'), true);
  assert.equal(servesRange('^1.79.0'), true);
  assert.equal(servesRange('^1.80.0'), true);
  assert.equal(servesRange('^1.81.0'), true);
  assert.equal(servesRange('^1.82.0'), true);
  assert.equal(servesRange('^1.83.0'), true);
  assert.equal(servesRange('^1.84.0'), true);
  assert.equal(servesRange('^1.85.0'), true);
  assert.equal(servesRange('^1.86.0'), true);
  assert.equal(servesRange('^1.87.0'), true);
  assert.equal(servesRange('^1.88.0'), true);
  assert.equal(servesRange('^1.89.0'), true);
  assert.equal(servesRange('^1.90.0'), true);
  assert.equal(servesRange('^1.91.0'), true);
  assert.equal(servesRange('^1.92.0'), true);
  assert.equal(servesRange('^1.93.0'), true);
  assert.equal(servesRange('^1.97.0'), false);
  assert.equal(servesRange('^1.46.0'), true);
  assert.equal(servesRange('^1.45.0'), true);
  assert.equal(servesRange('^1.44.0'), true);
  assert.equal(servesRange('^1.43.0'), true);
  assert.equal(servesRange('^1.42.0'), true);
  assert.equal(servesRange('^1.41.0'), true);
  assert.equal(servesRange('^1.40.0'), true);
  assert.equal(servesRange('^1.39.0'), true);
  assert.equal(servesRange('^1.38.0'), true);
  assert.equal(servesRange('^1.37.0'), true);
  assert.equal(servesRange('^1.36.0'), true);
  assert.equal(servesRange('^1.35.0'), true);
  assert.equal(servesRange('^1.34.0'), true);
  assert.equal(servesRange('^1.33.0'), true);
  assert.equal(servesRange('^1.32.0'), true);
  assert.equal(servesRange('^1.31.0'), true);
  assert.equal(servesRange('^1.30.0'), true);
  assert.equal(servesRange('^1.29.0'), true);
  assert.equal(servesRange('^1.28.0'), true);
  assert.equal(servesRange('^1.28.0'), true);
  assert.equal(servesRange('^1.27.0'), true);
  assert.equal(servesRange('^1.26.0'), true);
  assert.equal(servesRange('^1.25.0'), true);
  assert.equal(servesRange('^1.24.0'), true);
  assert.equal(servesRange('^1.23.0'), true);
  assert.equal(servesRange('^1.22.0'), true);
  assert.equal(servesRange('^1.21.0'), true);
  assert.equal(servesRange('^1.20.0'), true);
  assert.equal(servesRange('^1.19.0'), true);
  assert.equal(servesRange('^1.18.0'), true);
  assert.equal(servesRange('^1.17.0'), true);
  assert.equal(servesRange('^1.16.0'), true);
  assert.equal(servesRange('^1.15.0'), true);
  assert.equal(servesRange('^1.14.0'), true);
  assert.equal(servesRange('^1.13.0'), true);
  assert.equal(servesRange('^1.12.0'), true);
  assert.equal(servesRange('^1.11.0'), true);
  assert.equal(servesRange('^1.10.0'), true);
  assert.equal(servesRange('^1.9.0'), true);
  assert.equal(servesRange('^1.8.0'), true);
  assert.equal(servesRange('^1.7.0'), true);
  assert.equal(servesRange('^1.6.0'), true);
  assert.equal(servesRange('^1.5.0'), true);
  assert.equal(servesRange('^1.4.0'), true);
  assert.equal(servesRange('^1.3.0'), true);
  assert.equal(servesRange('^1.2.0'), true);
  assert.equal(servesRange('^1.1.0'), true);
  assert.equal(servesRange('^1.0.0'), true);
  assert.equal(servesRange('^2.0.0'), true);
  assert.equal(servesRange('^2.1.0'), true);
  assert.equal(servesRange('^2.2.0'), true);
  assert.equal(servesRange('^2.3.0'), true);
  assert.equal(servesRange('^2.4.0'), true);
  assert.equal(servesRange('^2.5.0'), true);
  assert.equal(servesRange('^2.6.0'), true);
  assert.equal(servesRange('^2.7.0'), true);
  assert.equal(servesRange('^2.8.0'), true);
  assert.equal(servesRange('^2.9.0'), true);
  assert.equal(servesRange('^2.10.0'), true);
  assert.equal(servesRange('^2.11.0'), false);
  assert.equal(servesRange('^3.0.0'), false);
});

test('a ^1 range is served as the v1 shim, a ^2 range as the current version', () => {
  assert.equal(servedVersion('^1.15.0'), V1_SHIM_VERSION);
  assert.equal(servedVersion('^1.74.0'), V1_SHIM_VERSION);
  assert.equal(servedVersion('^1.75.0'), V1_SHIM_VERSION);
  assert.equal(servedVersion('^1.96.0'), V1_SHIM_VERSION);
  assert.equal(servedVersion('>=1.0.0'), HOST_API_VERSION, 'a range the current version meets gets it');
  assert.equal(servedVersion('^2.0.0'), HOST_API_VERSION);
  assert.equal(servedVersion(null), HOST_API_VERSION);
  assert.equal(servedVersion('^1.97.0'), null);
  assert.equal(servedVersion('not a range'), null);
});

test('an absent range is no constraint', () => {
  assert.equal(servesRange(null), true);
  assert.equal(servesRange(undefined), true);
  assert.equal(servesRange(''), true);
});

test('servesRange matches the served version', () => {
  assert.equal(servesRange(`^${HOST_API_VERSION}`), true);
  assert.equal(servesRange(`>=${HOST_API_VERSION}`), true);
  assert.equal(servesRange(`>${HOST_API_VERSION}`), false);
  assert.equal(servesRange(`<${HOST_API_VERSION}`), true, 'served on the v1 shim');
  assert.equal(servesRange('<1.0.0'), false);
});

test('a malformed range never passes', () => {
  assert.equal(isValidRange('not a range'), false);
  assert.equal(servesRange('not a range'), false);
  assert.equal(isValidRange('^1.0.0'), true);
});

test('the host API major pins the Zod major it serves', () => {
  const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
  const zodMajorByHostMajor = { 2: 4 };
  const zodMajor = zodMajorByHostMajor[semver.major(HOST_API_VERSION)];
  assert.ok(zodMajor, 'Declare the Zod major served by this host API major');
  assert.ok(semver.subset(pkg.dependencies.zod, `^${zodMajor}.0.0`),
    'A core Zod major upgrade requires a host API major bump; preserve existing API majors’ Zod contract');
});
