import { createAdditionalFolders } from './additional-folders.js';
import { runtimeHasLocation } from './dispatch-repos.js';
import { createLaunchDraft } from './copy-prompt.js';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { dispatchModePresentation } from './dispatch-mode.js';
import { createBoardOpen } from './board-open.js';
import { cardKey, sessionIdOf } from './card-key.js';
import { scheduleActionForDeck } from './decks.js';
import { adapterFor, providerMetadata } from '../server/agents/index.js';

const html = readFileSync(join(import.meta.dirname, 'index.html'), 'utf8');
const dispatch = html.match(/<div id="m-dispatch-fields">([\s\S]*?)<\/div>\s*<div id="m-subagent"/)?.[1];

test('dispatch modal keeps the primary form compact and puts optional controls in Advanced options', () => {
  assert.ok(dispatch, 'dispatch form should exist');
  assert.match(dispatch, /<div class="mode-segmented" id="m-mode-cards" role="group" aria-label="Session type">/);
  assert.doesNotMatch(dispatch, /id="m-mode-helper"/);
  assert.doesNotMatch(dispatch, /class="mode-card"/);
  assert.match(dispatch, /class="mode-segment-desc">Free-text prompt in any folder\.<\/span>/);
  assert.match(dispatch, /class="mode-segment-desc">Issue to PR autopilot\.<\/span>/);

  const worktree = dispatch.indexOf('class="worktree-box"');
  const advanced = dispatch.indexOf('id="m-advanced-options"');
  assert.ok(worktree >= 0 && worktree < advanced, 'worktree controls should remain before Advanced options');
  assert.match(dispatch, /<details class="advanced-options" id="m-advanced-options">/);

  const advancedMarkup = dispatch.slice(advanced, dispatch.indexOf('</details>', advanced));
  assert.doesNotMatch(advancedMarkup, /id="m-effort"/);
  for (const id of ['m-runtime', 'm-auto-compact-presets', 'm-wf-auto-merge']) {
    assert.match(advancedMarkup, new RegExp(`id="${id}"`));
  }
  assert.doesNotMatch(advancedMarkup, /id="m-auto-compact-tokens"/);
  assert.match(advancedMarkup, /data-auto-compact-tokens="50000"[^>]*>50k<\/button>/);
  assert.match(advancedMarkup, /data-auto-compact-tokens="100000"[^>]*>100k<\/button>/);
  assert.match(advancedMarkup, /data-auto-compact-tokens="250000"[^>]*>250k<\/button>/);
  assert.match(advancedMarkup, /data-auto-compact-tokens="500000"[^>]*>500k<\/button>/);
  assert.match(advancedMarkup, /data-auto-compact-tokens="1000000"[^>]*>1m<\/button>/);
});

test('workflow mode presentation updates the compact control and contextual copy', () => {
  assert.deepEqual(dispatchModePresentation('standard'), {
    standardPressed: true,
    workflowPressed: false,
    intentLabel: 'Intent / first prompt',
    intentPlaceholder: 'What should the agent work on?',
    launchLabel: 'Launch',
  });
  assert.deepEqual(dispatchModePresentation('workflow'), {
    standardPressed: false,
    workflowPressed: true,
    intentLabel: 'Issue (Jira key, GitHub issue, or description)',
    intentPlaceholder: 'ENT-1234, a GitHub issue URL or #number, or a free-text task',
    launchLabel: 'Start workflow',
  });
});

// ── The `dispatch.field` anchor hosts and the hideable core rows ──────────
test('the dispatch modal carries the three dispatch.field anchor hosts', () => {
  for (const at of ['top', 'model', 'advanced']) {
    assert.match(dispatch, new RegExp(`<div class="ext-dispatch-slot" data-at="${at}"></div>`));
  }
});

test('the `model` anchor host sits OUTSIDE #m-model-row, so hiding model keeps the extension control', () => {
  const rowStart = dispatch.indexOf('id="m-model-row"');
  const rowEnd = dispatch.indexOf('</div>', dispatch.indexOf('<select id="m-model">'));
  const host = dispatch.indexOf('data-at="model"');
  assert.ok(rowStart >= 0 && rowEnd > rowStart, '#m-model-row should wrap the model label and select');
  assert.ok(host > rowEnd, 'the model anchor host must come after #m-model-row closes, not inside it');
});

test('the `top` anchor host sits between the intent block and the Folder label', () => {
  const intent = dispatch.indexOf('id="m-intent"');
  const host = dispatch.indexOf('data-at="top"');
  const folder = dispatch.indexOf('<label>Folder (cwd)</label>');
  assert.ok(intent >= 0 && intent < host && host < folder, 'top host belongs after the intent block, before Folder');
});

test('the `advanced` anchor host is the last thing in the Advanced options body', () => {
  const body = dispatch.indexOf('class="advanced-options-body"');
  const autoMerge = dispatch.indexOf('id="m-wf-auto-merge-row"');
  const host = dispatch.indexOf('data-at="advanced"');
  assert.ok(body >= 0 && body < autoMerge && autoMerge < host, 'advanced host belongs inside the body, after the auto-merge row');
});

test('All models holds both backing selects, with the extension model anchor outside the picker', () => {
  const picker = dispatch.indexOf('id="m-model-picker"');
  const readout = dispatch.indexOf('class="model-front-readout"');
  const firstSection = dispatch.indexOf('<details class="model-front-section');
  assert.ok(picker < readout && readout < firstSection);
  assert.equal((dispatch.match(/name="dispatch-model-chooser"/g) || []).length, 3);
  assert.match(dispatch, /class="model-front-section model-front-recommended"[^>]* open>/);
  const any = dispatch.indexOf('id="m-any-model"');
  const model = dispatch.indexOf('id="m-model"');
  const effort = dispatch.indexOf('id="m-effort"');
  const end = dispatch.indexOf('</details>', any);
  const host = dispatch.indexOf('data-at="model"');
  assert.ok(any < model && model < effort && effort < end && end < host);
});

test('every hideable core field is wrapped in its own id\'d .dispatch-field row', () => {
  const rows = {
    'm-model-row': ['<label>Model</label>', 'id="m-model"'],
    'm-effort-row': ['<label>Effort</label>', 'id="m-effort"'],
    'm-auto-compact-row': ['<label>Auto-compaction threshold</label>', 'id="m-auto-compact-presets"'],
    'm-runtime-row': ['<label>Runtime</label>', 'id="m-runtime"'],
    'm-worktree-box-row': ['class="worktree-box"', 'id="m-worktree"'],
  };
  for (const [id, parts] of Object.entries(rows)) {
    const start = dispatch.indexOf(`<div class="dispatch-field" id="${id}">`);
    assert.ok(start >= 0, `${id} should exist as a .dispatch-field wrapper`);
    // Bounded by the next wrapper (or the end), so a part living in a SIBLING
    // row cannot satisfy this row's assertion.
    const rest = dispatch.slice(start + 1);
    const nextRow = rest.indexOf('<div class="dispatch-field"');
    const slice = nextRow >= 0 ? rest.slice(0, nextRow) : rest;
    for (const part of parts) assert.ok(slice.includes(part), `${id} should wrap ${part}`);
  }
});

test('the worktree box sits inside its own #m-worktree-box-row wrapper, the workflow note outside it', () => {
  const row = dispatch.indexOf('<div class="dispatch-field" id="m-worktree-box-row">');
  const box = dispatch.indexOf('<div class="worktree-box">');
  const note = dispatch.indexOf('id="m-wf-worktree-note"');
  assert.ok(row >= 0 && row < box && box < note);
});

// ── app.js behaviour, run from its own source ──────────────────────────────
// app.js cannot be imported under node:test (xterm, WebSocket and the live DOM
// at import — see module-syntax.test.js), so the functions under test are cut
// out of its source by brace-matching and run against a stub DOM. A `head` runs
// up to and including the body's opening brace (so a destructured parameter is
// not mistaken for it). Brace-naive, fine for the plain functions picked here.
const appSrc = readFileSync(join(import.meta.dirname, 'app.js'), 'utf8');
function appDecl(head) {
  const start = appSrc.indexOf(head);
  assert.ok(start >= 0 && head.endsWith('{'), `app.js should declare ${head}`);
  let depth = 0;
  for (let j = start + head.length - 1; j < appSrc.length; j++) {
    if (appSrc[j] === '{') depth++;
    else if (appSrc[j] === '}' && --depth === 0) return appSrc.slice(start, j + 1);
  }
  throw new Error(`unbalanced ${head}`);
}
// `prelude` declares the free variables the cut-out declarations read; `names`
// are handed back so the test can call them.
function loadApp(heads, names, prelude, scope) {
  const body = `${prelude}\n${heads.map(appDecl).join('\n')}\nreturn { ${names.join(', ')} };`;
  return new Function(...Object.keys(scope), body)(...Object.values(scope));
}

// Just enough <select>/<option> for the runtime picker: value reads the
// selected option, a value matching nothing reads back '' (as in a browser),
// and removing the selected option snaps the selection to the first one.
function stubOption(value = '') {
  return {
    value, textContent: '', dataset: {}, disabled: false, parent: null,
    remove() {
      const p = this.parent; const at = p.options.indexOf(this);
      const wasSelected = p.selectedIndex === at;
      p.options.splice(at, 1);
      if (wasSelected) p.selectedIndex = p.options.length ? 0 : -1;
      else if (p.selectedIndex > at) p.selectedIndex--;
    },
  };
}
function stubSelect(values) {
  const sel = {
    options: [],
    selectedIndex: 0,
    get value() { return this.options[this.selectedIndex]?.value ?? ''; },
    set value(v) { this.selectedIndex = this.options.findIndex((o) => o.value === v); },
    appendChild(o) { o.parent = this; this.options.push(o); return o; },
  };
  for (const v of values) sel.appendChild(stubOption(v));
  return sel;
}

function runtimeHarness(agent = 'claude') {
  const rt = stubSelect(['local', 'devcontainer']);
  const model = { selectedIndex: 0, options: [{ dataset: { agent } }] };
  const add = { addEventListener() {} };
  const additionalFolders = createAdditionalFolders({ list: {}, add, send() {} });
  const note = { hidden: true, classList: { toggle: (_name, hidden) => { note.hidden = hidden; } } };
  const toggled = (hidden) => { const el = { hidden, classList: { toggle: (_name, h) => { el.hidden = h; } } }; return el; };
  const folderRow = toggled(false);
  const worktree = { checked: false };
  const runtimeNote = { textContent: '', hidden: true, classList: { toggle: (_name, h) => { runtimeNote.hidden = h; } } };
  const document = {
    getElementById: (id) => ({ 'm-runtime': rt, 'm-model': model, 'm-add-dirs-note': note, 'm-folder-row': folderRow, 'm-worktree': worktree, 'm-runtime-note': runtimeNote })[id],
    createElement: () => stubOption(),
  };
  const app = loadApp(
    ['function runtimeAllowsAgent(opt, agent) {', 'function syncRuntimeToggle() {', 'function selectedRuntimeHasLocation() {', 'function syncCodexPolicyRow(agent) {', 'function syncExtRuntimeOptions() {', 'function applyRuntimeOffer() {', 'function firstOpenRuntime() {', 'function listDispatchRuntimes() {', 'function runtimeOwnLaunch(extId, runtimeId) {', 'function runtimeOwnsModel(extId, runtimeId) {', 'function runtimeIdHasLocation(runtimeId) {'],
    ['syncExtRuntimeOptions', 'syncRuntimeToggle', 'setExtensions', 'setOffer', 'firstOpenRuntime', 'listDispatchRuntimes'],
    'const availableAgents = [{ id: \'claude\' }]; let latestExtensions = []; let dispatchDeck = null; let ownRuntimeOffer = []; const remoteDecks = { entryFor: () => null }; const deckRuntimes = () => []; const setExtensions = (v) => { latestExtensions = v; }; const setOffer = (v) => { ownRuntimeOffer = v; };',
    { document, additionalFolders, runtimeHasLocation },
  );
  return { rt, add, note, runtimeNote, folderRow, worktree, ...app };
}
const ext = (over = {}) => ({ id: 'sbx', enabled: true, quarantine: null, runtimes: [{ id: 'sandbox', label: 'Sandbox <b>' }], ...over });

test('a location runtime the deck cannot launch on is disabled with its reason, and one it does not offer is hidden', () => {
  const { rt, runtimeNote, syncExtRuntimeOptions, syncRuntimeToggle, setExtensions, setOffer, listDispatchRuntimes } = runtimeHarness();
  setExtensions([ext({ runtimes: [{ id: 'sandbox', label: 'Sandbox', location: true }] })]);
  setOffer([{ id: 'local', location: false }, { id: 'devcontainer', location: false }, { id: 'sandbox', location: true, unavailable: 'Mixed deck: pick runtimes.' }]);
  syncExtRuntimeOptions();
  syncRuntimeToggle();
  const box = rt.options.find((o) => o.value === 'sandbox');
  assert.equal(box.disabled, true);
  assert.equal(box.hidden, false);
  assert.equal(box.textContent, 'Sandbox — unavailable');
  assert.equal(box.dataset.unavailable, 'Mixed deck: pick runtimes.');
  assert.equal(runtimeNote.textContent, 'Mixed deck: pick runtimes.');
  assert.equal(runtimeNote.hidden, false);
  assert.deepEqual(listDispatchRuntimes().map((r) => [r.id, r.label, r.location, r.unavailable]), [
    ['local', '', false, null], ['devcontainer', '', false, null], ['sandbox', 'Sandbox', true, 'Mixed deck: pick runtimes.'],
  ], 'api.runtimes() says why');

  setOffer([{ id: 'local', location: false, unavailable: 'Not offered.' }, { id: 'devcontainer', location: false, unavailable: 'Not offered.' }, { id: 'sandbox', location: true }]);
  syncExtRuntimeOptions();
  syncRuntimeToggle();
  assert.deepEqual(rt.options.map((o) => [o.value, Boolean(o.hidden), o.disabled]), [['local', true, true], ['devcontainer', true, true], ['sandbox', false, false]]);
  assert.equal(box.textContent, 'Sandbox');
  assert.equal(rt.value, 'sandbox', 'a hidden runtime is never left selected');
  assert.equal(runtimeNote.hidden, true);
});

test('an enabled, unquarantined extension\'s runtimes are appended to #m-runtime, tagged data-ext', () => {
  const { rt, syncExtRuntimeOptions, setExtensions } = runtimeHarness();
  setExtensions([ext()]);
  syncExtRuntimeOptions();
  syncExtRuntimeOptions(); // idempotent: never a second copy
  assert.deepEqual(rt.options.map((o) => [o.value, o.dataset.ext]), [['local', undefined], ['devcontainer', undefined], ['sandbox', 'sbx']]);
  assert.equal(rt.options[2].textContent, 'Sandbox <b>', 'the third-party label is set as text');
});

test('an extension runtime goes when its extension is disabled or quarantined, and a stale selection falls back to local', () => {
  for (const off of [{ enabled: false }, { quarantine: { reason: 'boom' }, runtimes: [] }, { quarantine: { reason: 'boom' } }]) {
    const { rt, syncExtRuntimeOptions, setExtensions } = runtimeHarness();
    setExtensions([ext()]);
    syncExtRuntimeOptions();
    rt.value = 'sandbox';
    setExtensions([ext(off)]);
    syncExtRuntimeOptions();
    assert.deepEqual(rt.options.map((o) => o.value), ['local', 'devcontainer'], JSON.stringify(off));
    assert.equal(rt.value, 'local');
  }
});

test('a surviving selection is kept across a reconcile, and a built-in id is never shadowed', () => {
  const { rt, syncExtRuntimeOptions, setExtensions } = runtimeHarness();
  setExtensions([ext({ runtimes: [{ id: 'sandbox', label: 'Sandbox' }, { id: 'devcontainer', label: 'Theirs' }] })]);
  syncExtRuntimeOptions();
  rt.value = 'devcontainer';
  setExtensions([ext({ runtimes: [{ id: 'sandbox', label: 'Sandbox' }, { id: 'vm', label: 'VM' }] })]);
  syncExtRuntimeOptions();
  assert.deepEqual(rt.options.map((o) => [o.value, o.dataset.ext]), [['local', undefined], ['devcontainer', undefined], ['sandbox', 'sbx'], ['vm', 'sbx']]);
  assert.equal(rt.value, 'devcontainer');
});

test('an extension runtime with no agents is Claude-only, like devcontainer', () => {
  const { rt, syncExtRuntimeOptions, setExtensions } = runtimeHarness('codex');
  setExtensions([ext()]);
  syncExtRuntimeOptions();
  assert.equal(rt.options.find((o) => o.value === 'sandbox').disabled, true);
  assert.equal(rt.options.find((o) => o.value === 'devcontainer').disabled, true);
  assert.equal(rt.options.find((o) => o.value === 'local').disabled, false);
});

test('an extension runtime is offered to each agent its `agents` lists, and only those', () => {
  const runtimes = [{ id: 'sandbox', label: 'Sandbox', agents: ['claude', 'codex'] }, { id: 'codexonly', label: 'Codex only', agents: ['codex'] }];
  const codex = runtimeHarness('codex');
  codex.setExtensions([ext({ runtimes })]);
  codex.syncExtRuntimeOptions();
  assert.deepEqual(codex.rt.options.map((o) => [o.value, o.disabled]), [['local', false], ['devcontainer', true], ['sandbox', false], ['codexonly', false]]);
  codex.rt.value = 'sandbox';
  codex.syncRuntimeToggle();
  assert.equal(codex.rt.value, 'sandbox', 'a listed agent keeps its selection');
  const claude = runtimeHarness('claude');
  claude.setExtensions([ext({ runtimes })]);
  claude.syncExtRuntimeOptions();
  claude.rt.value = 'codexonly';
  claude.syncRuntimeToggle();
  assert.deepEqual(claude.rt.options.map((o) => [o.value, o.disabled]), [['local', false], ['devcontainer', false], ['sandbox', false], ['codexonly', true]]);
  assert.equal(claude.rt.value, 'local', 'an unlisted agent snaps back to local');
});

test('openModal adds the extension runtimes BEFORE restoring a saved runtime, and falls back to local', () => {
  const open = appDecl('function openModal({ mode, taskId = null, schedule = null, keepImages = [] }) {');
  const sync = open.indexOf('syncDispatchRuntimes()');
  const restore = open.indexOf('rtSel.value = wantRuntime;');
  assert.ok(sync >= 0 && restore > sync, 'the picked deck\'s runtimes must be in place before the runtime prefill');
  assert.match(appDecl('function syncDispatchRuntimes() {'), /syncExtRuntimeOptions\(\)/, 'the board\'s own deck adds its extension runtimes');
  assert.match(open.slice(restore), /if \(rtSel\.value !== wantRuntime \|\| rtSel\.options\[rtSel\.selectedIndex\]\?\.disabled\) rtSel\.value = firstOpenRuntime\(\);/);
  assert.match(appDecl('function syncClientExtensions() {'), /syncExtRuntimeOptions\(\);/);
});

// openModal's real runtime prefill, run against the stub select: a new session
// takes the Default runtime setting, a schedule keeps its saved runtime, and
// anything not offered (or not for this agent, via syncRuntimeToggle) is Local.
function prefillRuntime({ agent = 'claude', exts = [], defaultRuntime, schedule = null, d = {} }) {
  const h = runtimeHarness(agent);
  h.setExtensions(exts);
  h.syncExtRuntimeOptions();
  const open = appDecl('function openModal({ mode, taskId = null, schedule = null, keepImages = [] }) {');
  const from = open.indexOf("  const rtSel = document.getElementById('m-runtime');");
  const to = open.indexOf('rtSel.value = firstOpenRuntime();', from) + 'rtSel.value = firstOpenRuntime();'.length;
  const document = { getElementById: (id) => ({ 'm-runtime': h.rt })[id] };
  new Function('document', 'defaultRuntime', 'schedule', 'd', 'firstOpenRuntime', open.slice(from, to))(document, defaultRuntime, schedule, d, h.firstOpenRuntime);
  h.syncRuntimeToggle();
  return h.rt.value;
}

test('a new session pre-selects the Default runtime setting, falling back to local when it is not offered or not for this agent', () => {
  assert.equal(prefillRuntime({ defaultRuntime: 'devcontainer' }), 'devcontainer');
  assert.equal(prefillRuntime({ defaultRuntime: 'sandbox', exts: [ext()] }), 'sandbox');
  assert.equal(prefillRuntime({ defaultRuntime: 'sandbox', exts: [ext({ enabled: false })] }), 'local', 'its extension is off');
  assert.equal(prefillRuntime({ defaultRuntime: 'sandbox' }), 'local', 'its extension is gone');
  assert.equal(prefillRuntime({ defaultRuntime: 'devcontainer', agent: 'codex' }), 'local', 'devcontainer is Claude-only');
  assert.equal(prefillRuntime({ defaultRuntime: 'local' }), 'local');
});

test('a schedule restores its own saved runtime, never the Default runtime setting', () => {
  assert.equal(prefillRuntime({ defaultRuntime: 'devcontainer', schedule: {}, d: {} }), 'local');
  assert.equal(prefillRuntime({ defaultRuntime: 'local', schedule: {}, d: { runtime: 'devcontainer' } }), 'devcontainer');
});

// The real #m-runtime wiring line, the real syncDispatchExtFields /
// applyDispatchFieldVeto / DISPATCH_FIELD_ROWS and the real slots.js, against
// a stub modal.
async function dispatchExtHarness() {
  const { createSlots } = await import('./slots.js');
  const make = () => {
    const classes = new Set();
    const el = {
      children: [], dataset: {}, className: '', parentNode: null, listeners: {},
      classList: { toggle: (c, on) => { if (on) classes.add(c); else classes.delete(c); }, contains: (c) => classes.has(c) },
      appendChild(c) { this.children.push(c); c.parentNode = el; return c; },
      removeChild(c) { this.children.splice(this.children.indexOf(c), 1); c.parentNode = null; return c; },
      addEventListener(type, fn) { (this.listeners[type] ||= []).push(fn); },
      fire(type) { for (const fn of this.listeners[type] || []) fn({ target: el }); },
    };
    return el;
  };
  const els = Object.fromEntries(['m-runtime', 'm-quick-launch-row', 'm-quick-launch', 'm-model-row', 'm-effort-row', 'm-auto-compact-row', 'm-runtime-row', 'm-worktree-box-row', 'worktree-box']
    .map((id) => [id, make()]));
  els['m-runtime'].value = 'local';
  const top = make(); top.dataset.at = 'top';
  const document = {
    getElementById: (id) => els[id] || null,
    querySelectorAll: (q) => (q === '.ext-dispatch-slot' ? [top] : []),
    createElement: () => make(),
  };
  const slots = createSlots({ document, storage: null, onError: () => {}, hideDispatchFieldsFor: (id) => (id === 'x' ? ['worktree', 'runtime'] : id === 'q' ? ['quickLaunch'] : []) });
  const wiring = appSrc.match(/^document\.getElementById\('m-runtime'\)\.addEventListener\('change', syncDispatchExtFields\);$/m)?.[0];
  assert.ok(wiring, 'app.js should wire #m-runtime change to syncDispatchExtFields');
  const app = loadApp(
    ['const DISPATCH_FIELD_ROWS = {', 'function dispatchFieldHidden(name) {', 'function dispatchFieldCtx(core = readCoreDispatchFields()) {', 'function applyDispatchFieldVeto(ctx) {', 'function syncDispatchExtFields() {', 'function openDispatchExtFields(saved) {', 'function scheduleMode() {'],
    ['syncDispatchExtFields', 'openDispatchExtFields', 'setModalMode', 'dispatchFieldHidden', 'setGraph'],
    `let modalMode = 'launch'; const setModalMode = (m) => { modalMode = m; };
     const availableAgents = []; const dispatchModelPicker = null;
     const readCoreDispatchFields = () => ({ runtime: document.getElementById('m-runtime').value });
     let vetoedDispatchFields = new Set();
     const extApi = {}; let latestGraph = null; let latestHistory = [];
     const setGraph = (g, h) => { latestGraph = g; if (h) latestHistory = h; };
     ${wiring}`,
    { document, slots },
  );
  return { els, slots, ...app };
}

test('a change on #m-runtime re-syncs dispatch.field contributions with the new runtime', async () => {
  const { els, slots, syncDispatchExtFields } = await dispatchExtHarness();
  const seen = [];
  slots.register('dispatch.field', 'x', { id: 'a', at: 'top', mount() {}, update: (el, ctx) => seen.push(ctx.draft.runtime) });
  syncDispatchExtFields();
  els['m-runtime'].value = 'sandbox';
  els['m-runtime'].fire('change');
  assert.deepEqual(seen, ['local', 'sandbox']);
});

test('the worktree veto toggles only #m-worktree-box-row, never the inner .worktree-box', async () => {
  const { els, slots, syncDispatchExtFields, setModalMode } = await dispatchExtHarness();
  slots.register('dispatch.field', 'x', { id: 'a', at: 'top', mount() {}, hides: (draft) => (draft?.runtime === 'sandbox' ? ['worktree'] : []) });
  els['worktree-box'].classList.toggle('hidden', true); // syncWorkflow's own state, e.g. workflow mode
  syncDispatchExtFields();
  assert.equal(els['m-worktree-box-row'].classList.contains('hidden'), false);
  els['m-runtime'].value = 'sandbox';
  els['m-runtime'].fire('change');
  assert.equal(els['m-worktree-box-row'].classList.contains('hidden'), true);
  assert.equal(els['m-runtime-row'].classList.contains('hidden'), false);
  assert.equal(els['worktree-box'].classList.contains('hidden'), true, 'the veto must not touch the inner box');
  // Subagent mode tears every contribution down, which lifts the veto.
  setModalMode('subagent');
  syncDispatchExtFields();
  assert.equal(els['m-worktree-box-row'].classList.contains('hidden'), false);
  assert.equal(els['worktree-box'].classList.contains('hidden'), true);
});

test('openModal fires the per-open hook once, after its last sync and just before the modal is shown', () => {
  const open = appDecl('function openModal({ mode, taskId = null, schedule = null, keepImages = [] }) {');
  const calls = open.match(/openDispatchExtFields\(/g) || [];
  assert.equal(calls.length, 1);
  const hook = open.indexOf('openDispatchExtFields(d.ext)');
  assert.ok(hook > open.lastIndexOf('syncDispatchExtFields()'), 'open() must follow the final anchor sync');
  assert.ok(hook > open.indexOf('syncWorktreeFields()'), 'open() must follow every core reset');
  assert.ok(hook < open.indexOf("modal.classList.remove('hidden')"), 'open() must run before the modal is shown');
  // The saved bag comes from the same `d` every core field is restored from.
  assert.match(open, /const d = \(action\?\.kind === 'dispatch' \? action\.dispatch : null\) \|\| \{\};/);
});

test('openDispatchExtFields hands open() editing, mode and its own saved slice', async () => {
  const { slots, syncDispatchExtFields, openDispatchExtFields, setModalMode } = await dispatchExtHarness();
  const seen = [];
  slots.register('dispatch.field', 'x', { id: 'a', at: 'top', mount() {}, open: (el, ctx) => seen.push([ctx.mode, ctx.editing, ctx.saved, ctx.draft.runtime]) });
  syncDispatchExtFields();
  openDispatchExtFields(undefined);
  setModalMode('schedule-create');
  openDispatchExtFields(undefined);
  setModalMode('schedule-edit');
  openDispatchExtFields({ x: { usd: 50 }, y: { usd: 1 } });
  openDispatchExtFields({ y: { usd: 1 } });
  assert.deepEqual(seen, [
    ['launch', false, null, 'local'],
    ['schedule', false, null, 'local'],
    ['schedule', true, { usd: 50 }, 'local'],
    // Editing a schedule saved with nothing for this extension: null, but editing.
    ['schedule', true, null, 'local'],
  ]);
});

test('a throwing open() lifts its veto before the modal is shown', async () => {
  const { els, slots, syncDispatchExtFields, openDispatchExtFields } = await dispatchExtHarness();
  slots.register('dispatch.field', 'x', { id: 'a', at: 'top', hides: ['runtime'], mount() {}, open() { throw new Error('boom'); } });
  syncDispatchExtFields();
  assert.equal(els['m-runtime-row'].classList.contains('hidden'), true);
  openDispatchExtFields(undefined);
  assert.equal(els['m-runtime-row'].classList.contains('hidden'), false);
});

test('runtime selection disables folder assignment for devcontainers and restores it for local agents', () => {
  const { rt, add, note, syncRuntimeToggle } = runtimeHarness();
  rt.value = 'devcontainer';
  syncRuntimeToggle();
  assert.equal(add.disabled, true);
  assert.equal(note.hidden, false);
  rt.value = 'local';
  syncRuntimeToggle();
  assert.equal(add.disabled, false);
  assert.equal(note.hidden, true);
  const codex = runtimeHarness('codex');
  codex.rt.value = 'devcontainer';
  codex.syncRuntimeToggle();
  assert.equal(codex.rt.value, 'local');
  assert.equal(codex.add.disabled, false);
});

test('extension runtimes disable additional folder grants until Local is selected', () => {
  const { rt, add, note, syncRuntimeToggle, syncExtRuntimeOptions, setExtensions } = runtimeHarness();
  setExtensions([ext()]);
  syncExtRuntimeOptions();
  rt.value = 'sandbox';
  syncRuntimeToggle();
  assert.equal(add.disabled, true);
  assert.equal(note.hidden, false);
  rt.value = 'local';
  syncRuntimeToggle();
  assert.equal(add.disabled, false);
  assert.equal(note.hidden, true);
});

test('a runtime with a location hides the host folder and clears worktree mode', () => {
  const { rt, folderRow, worktree, syncRuntimeToggle, syncExtRuntimeOptions, setExtensions } = runtimeHarness();
  setExtensions([ext({ runtimes: [{ id: 'sandbox', label: 'Sandbox', location: true }, { id: 'box', label: 'Box' }] })]);
  syncExtRuntimeOptions();
  worktree.checked = true;
  rt.value = 'sandbox';
  syncRuntimeToggle();
  assert.equal(folderRow.hidden, true);
  assert.equal(worktree.checked, false);
  rt.value = 'box';
  syncRuntimeToggle();
  assert.equal(folderRow.hidden, false);
  rt.value = 'local';
  syncRuntimeToggle();
  assert.equal(folderRow.hidden, false);
});

// The provider metadata the browser gets, built from the real adapters.
const codexPolicyMetadata = (id) => providerMetadata(adapterFor(id));

test('Codex quick launch restores retained grants when switching from a non-local Claude runtime', () => {
  for (const runtime of ['devcontainer', 'sandbox']) {
    const rt = stubSelect(['local', runtime]);
    const model = stubSelect(['claude-model', 'codex-model']);
    model.options[0].dataset.agent = 'claude';
    model.options[1].dataset.agent = 'codex';
    const element = () => ({ append() {}, replaceChildren() {}, addEventListener() {} });
    const document = {
      createElement: element,
      getElementById: (id) => ({
        'm-runtime': rt, 'm-model': model,
        'm-add-dirs-note': { classList: { toggle() {} } },
        'm-codex-policy-row': { classList: { toggle() {} } },
      })[id] || { value: '', checked: false, classList: { toggle() {} } },
    };
    const additionalFolders = createAdditionalFolders({ list: element(), add: element(), document, send() {} });
    additionalFolders.reset(['/extra']);
    const app = loadApp(
      ['function quickLaunch(value) {', 'function runtimeAllowsAgent(opt, agent) {', 'function syncRuntimeToggle() {', 'function selectedRuntimeHasLocation() {', 'function syncCodexPolicyRow(agent) {', 'function takesCodexPolicy(agent) {', 'function readCoreDispatchFields() {', 'function firstOpenRuntime() {'],
      ['quickLaunch', 'syncRuntimeToggle', 'dispatched'],
      `let modelEdited = false; const dispatchMode = 'standard'; const reviewMode = false; const dispatchDeck = null;
       const autoCompactTokens = undefined; const parentSessionId = null;
       let codexPolicyDraftWasCodex = false; const codexPolicyDefaults = {};
       const dispatched = []; const submitDispatch = () => dispatched.push(readCoreDispatchFields());`,
      { document, additionalFolders, runtimeHasLocation, latestExtensions: [], modal: { classList: { contains: () => false } },
        scheduleMode: () => false, cwdField: () => '/repo', populateEffortSelect() {}, rememberDispatchPick() {},
        providerMetadataFor: codexPolicyMetadata,
        fillCodexPolicyControls() {}, readCodexPolicyControls: () => ({ sandbox: 'workspace-write', approval: 'never', approveForMe: false, bypass: false }) },
    );
    rt.value = runtime;
    app.syncRuntimeToggle();
    assert.deepEqual(additionalFolders.values(), []);
    app.quickLaunch('codex-model');
    assert.equal(app.dispatched[0].agent, 'codex');
    assert.equal(app.dispatched[0].runtime, undefined);
    assert.deepEqual(app.dispatched[0].addDirs, ['/extra']);
  }
});

// The Codex sandbox/approval row: the real syncRuntimeToggle → syncCodexPolicyRow
// → readCoreDispatchFields chain with the real codex-policy-field.js helpers
// against a stub row.
async function codexPolicyHarness() {
  const field = await import('./codex-policy-field.js');
  const rt = stubSelect(['local']);
  const model = stubSelect(['claude-model', 'codex-model']);
  model.options[0].dataset.agent = 'claude';
  model.options[1].dataset.agent = 'codex';
  const hidden = new Set(['row']);
  const ctl = {
    'm-codex-sandbox': stubSelect(['read-only', 'workspace-write', 'danger-full-access']),
    'm-codex-approval': stubSelect(['on-request', 'never']),
    'm-codex-approve-for-me': { checked: false, disabled: false },
    'm-codex-bypass': { checked: false, disabled: false },
    'm-codex-danger': { hidden: true },
  };
  const row = {
    classList: { toggle: (c, on) => { if (on) hidden.add('row'); else hidden.delete('row'); } },
    querySelector: (sel) => ctl[sel.slice(1)],
  };
  const document = {
    getElementById: (id) => ({ 'm-runtime': rt, 'm-model': model, 'm-add-dirs-note': { classList: { toggle() {} } }, 'm-codex-policy-row': row })[id] || { value: '', checked: false, classList: { toggle() {} } },
  };
  const app = loadApp(
    ['function runtimeAllowsAgent(opt, agent) {', 'function syncRuntimeToggle() {', 'function selectedRuntimeHasLocation() {', 'function syncCodexPolicyRow(agent) {', 'function takesCodexPolicy(agent) {', 'function readCoreDispatchFields() {'],
    ['syncRuntimeToggle', 'readCoreDispatchFields', 'setDefaults'],
    `const dispatchMode = 'standard'; const reviewMode = false; const autoCompactTokens = undefined; const parentSessionId = null;
     let codexPolicyDraftWasCodex = false; let codexPolicyDefaults = {};
     const setDefaults = (v) => { codexPolicyDefaults = v; };`,
    { document, additionalFolders: { setEnabled() {}, values: () => [] }, runtimeHasLocation, latestExtensions: [], cwdField: () => '/repo', providerMetadataFor: codexPolicyMetadata, ...field },
  );
  return { ...app, model, ctl, rowHidden: () => hidden.has('row') };
}

test('the Codex sandbox/approval row shows for a Codex draft only, prefilled from Settings, and rides the payload', async () => {
  const h = await codexPolicyHarness();
  h.setDefaults({ sandbox: 'read-only', approval: 'on-request', approveForMe: false, bypass: false });
  h.model.value = 'claude-model';
  h.syncRuntimeToggle();
  assert.equal(h.rowHidden(), true);
  assert.equal(h.readCoreDispatchFields().codexPolicy, undefined, 'a Claude draft sends no Codex policy');

  h.model.value = 'codex-model';
  h.syncRuntimeToggle();
  assert.equal(h.rowHidden(), false);
  assert.equal(h.ctl['m-codex-sandbox'].value, 'read-only');
  assert.equal(h.ctl['m-codex-approval'].value, 'on-request');
  assert.deepEqual(h.readCoreDispatchFields().codexPolicy, { sandbox: 'read-only', approval: 'on-request', approveForMe: false, bypass: false });

  // An edit survives a re-sync while the draft stays on Codex.
  h.ctl['m-codex-sandbox'].value = 'danger-full-access';
  h.syncRuntimeToggle();
  assert.equal(h.ctl['m-codex-sandbox'].value, 'danger-full-access');

  h.ctl['m-codex-bypass'].checked = true;
  assert.deepEqual(h.readCoreDispatchFields().codexPolicy, { bypass: true });
});

function scheduleHarness(kind = 'dispatch', editing = false, { deck = null, refuse = false } = {}) {
  const sent = [];
  const state = { invalid: true, closed: false };
  const go = { disabled: false };
  const document = { getElementById: (id) => id === 'm-go' ? go : { value: id === 'm-sch-target' ? 'S1' : 'Example' } };
  const action = kind === 'dispatch' ? { kind, dispatch: { cwd: '/repo', addDirs: ['/extra'], ...(deck ? { taskId: `${deck}/t1` } : {}) } } : { kind: 'session', sessionId: 'S1' };
  const app = loadApp(
    ['function scheduleActionValid() {', 'function syncScheduleGo() {', 'function submitSchedule() {'],
    ['submitSchedule', 'syncScheduleGo'],
    `const scheduleAction = ${JSON.stringify(kind)}; const modalMode = ${JSON.stringify(editing ? 'schedule-edit' : 'schedule-create')}; const editingScheduleId = 'SCH1'; const dispatchDeck = ${JSON.stringify(deck)}; const noDispatchAgent = () => false;`,
    {
      document, additionalFolders: { invalid: () => state.invalid },
      scheduleMode: () => true, readPicker: () => ({}), whenValid: () => true,
      compileWhen: () => '2027-01-01T09:00:00Z', readScheduleAction: () => action,
      remoteBoard: { tasks: deck ? [{ id: `${deck}/t1`, localId: 't1' }] : [] }, scheduleActionForDeck,
      send: (msg) => (refuse ? false : sent.push(msg) > 0), closeModal: () => { state.closed = true; },
      openSchedulesPanel() {}, toast() {},
    },
  );
  return { ...app, sent, state, go };
}

for (const editing of [false, true]) {
  test(`a known-invalid folder blocks dispatch schedule ${editing ? 'editing' : 'creation'}`, () => {
    const { submitSchedule, syncScheduleGo, sent, state, go } = scheduleHarness('dispatch', editing);
    syncScheduleGo();
    assert.equal(go.disabled, true);
    submitSchedule();
    assert.deepEqual(sent, []);
    assert.equal(state.closed, false);
    state.invalid = false;
    syncScheduleGo();
    assert.equal(go.disabled, false);
    submitSchedule();
    assert.equal(sent.length, 1);
    assert.equal(sent[0].type, editing ? 'schedule-update' : 'schedule-create');
    assert.equal(state.closed, true);
  });
}

test('a schedule created on another deck goes to that deck, naming its task by that deck\'s id', () => {
  const { submitSchedule, sent, state } = scheduleHarness('dispatch', false, { deck: 'deckb' });
  state.invalid = false;
  submitSchedule();
  assert.equal(sent.length, 1);
  assert.equal(sent[0].deck, 'deckb');
  assert.equal(sent[0].action.dispatch.taskId, 't1');
  assert.equal(state.closed, true);
});

test('a schedule the board could not send keeps the dialog open', () => {
  const { submitSchedule, state } = scheduleHarness('dispatch', false, { deck: 'deckb', refuse: true });
  state.invalid = false;
  submitSchedule();
  assert.equal(state.closed, false);
});

test('session schedules ignore folder errors in the unused dispatch fields', () => {
  const { submitSchedule, sent, go } = scheduleHarness('session');
  submitSchedule();
  assert.equal(sent[0].type, 'schedule-create');
  assert.equal(go.disabled, false);
});


test('session schedule includes focus only when checked; dispatch ignores it', () => {
  const fields = { 'm-sch-target': { value: 'CARD1' }, 'm-sch-message': { value: ' ping ' }, 'm-sch-focus': { checked: true } };
  const app = loadApp(['function readScheduleAction() {'], ['readScheduleAction'], "let scheduleAction = 'session';", {
    document: { getElementById: (id) => fields[id] }, readDispatchFields: () => ({ intent: 'launch' }),
  });
  assert.deepEqual(app.readScheduleAction(), { kind: 'session', sessionId: 'CARD1', message: 'ping', focus: true });
  fields['m-sch-focus'].checked = false;
  assert.equal(app.readScheduleAction().focus, undefined);
  const dispatchApp = loadApp(['function readScheduleAction() {'], ['readScheduleAction'], "let scheduleAction = 'dispatch';", {
    document: { getElementById: (id) => fields[id] }, readDispatchFields: () => ({ intent: 'launch' }),
  });
  fields['m-sch-focus'].checked = true;
  assert.deepEqual(dispatchApp.readScheduleAction(), { kind: 'dispatch', dispatch: { intent: 'launch' } });
});

// Card keys as app.js makes them, for the deck 'd1'. `latestSessions` is
// stamped the way onState stamps a graph.
const CARD_PRELUDE = "let boardDeckId = 'd1'; let pendingLink = null; const cardOf = (sid) => cardKey(boardDeckId, sid); const stamp = (list) => list.map((x) => ({ ...x, cardKey: cardOf(x.sessionId) })); const sessionByCard = (c) => (c ? latestSessions.find((x) => x.cardKey === c) || null : null);";

function scheduledFocusHarness(sessions = []) {
  const selected = [], landed = [], views = {}, notices = [];
  const diff = { open: false };
  const boardOpen = createBoardOpen();
  const clock = { now: 0 };
  const app = loadApp(
    ['function onScheduleFired(msg) {', 'function tryFulfillScheduledFocus() {', 'function tryFulfillPending() {'],
    ['onScheduleFired', 'tryFulfillScheduledFocus', 'state'],
    `let selectionBeforeView = null; let pendingSelect = null; let pendingScheduledFocus = null; let scheduleNotificationId = 0; let latestSessions = []; let currentView = 'search'; let maximized = false; ${CARD_PRELUDE} const state = { set sessions(value) { latestSessions = stamp(value); }, get pending() { return pendingScheduledFocus?.card ?? pendingScheduledFocus; }, get view() { return currentView; }, get pendingSelect() { return pendingSelect; }, set pendingSelect(v) { pendingSelect = v; } };`,
    { cardKey, Date: { now: () => clock.now }, toast() {}, notifications: { show: (owner, opts) => new Promise((resolve) => notices.push({ owner, opts, answer: resolve })) }, selectSession: (id) => selected.push(id), setView: () => {}, setMaximized: () => {},
      landOnCard: (id, opts, select) => { landed.push(id); select(id); },
      setSessionView: (id, view) => { views[id] = view; }, disarmChatHandoff() {},
      isDiffPanelOpen: () => diff.open, closeDiffPanel: () => { diff.open = false; }, boardOpen },
  );
  app.state.sessions = sessions;
  return { ...app, boardOpen, selected, landed, views, notices, diff, clock };
}

test('persistent schedule notification navigates only when View session is clicked', async () => {
  const app = scheduledFocusHarness([{ sessionId: 'CARD1', managed: true }]);
  app.onScheduleFired({ name: 'Morning work', sessionId: 'CARD1', focus: false });
  assert.equal(app.notices[0].opts.title, 'Scheduled "Morning work" started');
  assert.equal(app.notices[0].opts.actions[0].label, 'View session');
  assert.deepEqual(app.selected, []);
  assert.equal(app.state.view, 'search');
  app.notices[0].answer('view');
  await Promise.resolve();
  assert.deepEqual(app.landed, ['d1/CARD1']);
  assert.equal(app.views['d1/CARD1'], 'terminal');
});

for (const name of [undefined, '', 'Untitled schedule']) {
  test(`schedule notification uses the target title for unnamed schedule (${JSON.stringify(name)})`, () => {
    const app = scheduledFocusHarness([{ sessionId: 'CARD1', label: 'Check release build', managed: true }]);
    app.onScheduleFired({ name, sessionId: 'CARD1' });
    assert.equal(app.notices[0].opts.title, 'Scheduled "Check release build" started');
    assert.deepEqual(app.selected, []);
  });
}

test('schedule notification keeps an explicit name when the target has a title', () => {
  const app = scheduledFocusHarness([{ sessionId: 'CARD1', label: 'Check release build', managed: true }]);
  app.onScheduleFired({ name: 'Morning work', sessionId: 'CARD1', label: 'Release worker' });
  assert.equal(app.notices[0].opts.title, 'Scheduled "Morning work" started');
});

test('unnamed dispatch notification uses the supplied title before board state arrives', () => {
  const app = scheduledFocusHarness();
  app.onScheduleFired({ name: 'Untitled schedule', sessionId: 'NEW1', label: 'Check release build' });
  assert.equal(app.notices[0].opts.title, 'Scheduled "Check release build" started');
});

for (const label of ['12345678', 'Older worker title']) {
  test(`unnamed schedule notification prefers its board title over server label ${JSON.stringify(label)}`, () => {
    const app = scheduledFocusHarness([{ sessionId: 'CARD1', label: 'Current worker title', managed: true }]);
    app.onScheduleFired({ name: 'Untitled schedule', sessionId: 'CARD1', label });
    assert.equal(app.notices[0].opts.title, 'Scheduled "Current worker title" started');
  });
}

test('unnamed schedule notification identifies a target absent from board state', () => {
  const app = scheduledFocusHarness();
  app.onScheduleFired({ name: 'Untitled schedule', sessionId: '12345678-1234-1234-1234-123456789abc' });
  assert.equal(app.notices[0].opts.title, 'Scheduled "12345678" started');
});

for (const [label, sessions] of [
  ['dispatch', []],
  ['existing-session', [{ sessionId: 'NEW1', managed: false }]],
]) {
  test(`${label} View session waits for the live target without launching or resuming it`, async () => {
    const app = scheduledFocusHarness(sessions);
    app.onScheduleFired({ name: 'Morning work', sessionId: 'NEW1' });
    app.notices[0].answer('view');
    await Promise.resolve();
    assert.deepEqual(app.selected, []);
    app.state.sessions = [{ sessionId: 'OTHER', managed: true }];
    app.tryFulfillScheduledFocus();
    assert.deepEqual(app.selected, []);
    app.state.sessions = [{ sessionId: 'NEW1', managed: true }];
    app.tryFulfillScheduledFocus();
    assert.deepEqual(app.landed, ['d1/NEW1']);
  });
}

test('View session expires for a missing target and starts its wait at click time', async () => {
  const app = scheduledFocusHarness();
  app.onScheduleFired({ name: 'Missing', sessionId: 'GONE' });
  app.clock.now = 10000;
  app.notices[0].answer('view');
  await Promise.resolve();
  assert.equal(app.state.pending, 'd1/GONE');
  app.clock.now = 18000;
  app.state.sessions = [{ sessionId: 'GONE', managed: true }];
  app.tryFulfillScheduledFocus();
  assert.equal(app.state.pending, null);
  assert.deepEqual(app.landed, []);
});

test('schedule notification has no navigation action without a target id', () => {
  const app = scheduledFocusHarness();
  app.onScheduleFired({ name: 'Missing' });
  assert.deepEqual(app.notices[0].opts.actions, []);
  assert.deepEqual(app.selected, []);
});

test('closing a schedule notification leaves selection alone', async () => {
  const app = scheduledFocusHarness([{ sessionId: 'CARD1', managed: true }]);
  app.onScheduleFired({ id: 'schedule1', name: 'Morning work', sessionId: 'CARD1' });
  app.notices[0].answer(null);
  await Promise.resolve();
  assert.deepEqual(app.selected, []);
  assert.equal(app.state.pending, null);
});

test('focused schedule opens the terminal without another notification', () => {
  const app = scheduledFocusHarness([{ sessionId: 'CARD1', managed: true }]);
  app.onScheduleFired({ name: 'Ping', sessionId: 'CARD1' });
  assert.deepEqual(app.selected, []);
  app.onScheduleFired({ name: 'Ping', sessionId: 'CARD1', focus: true });
  assert.deepEqual(app.selected, ['d1/CARD1']);
  assert.equal(app.views['d1/CARD1'], 'terminal');
  assert.deepEqual(app.landed, ['d1/CARD1']);
  assert.equal(app.state.pending, null);
  assert.equal(app.notices.length, 1);
});

test('focused schedule waits for resumed target to be live without requesting another resume', () => {
  const app = scheduledFocusHarness([{ sessionId: 'CARD1', managed: false }]);
  app.onScheduleFired({ name: 'Wake', sessionId: 'CARD1', focus: true });
  assert.deepEqual(app.notices, []);
  app.tryFulfillScheduledFocus();
  assert.deepEqual(app.selected, []);
  assert.equal(app.state.pending, 'd1/CARD1');
  app.state.sessions = [{ sessionId: 'CARD1', managed: true }];
  app.tryFulfillScheduledFocus();
  assert.deepEqual(app.selected, ['d1/CARD1']);
  assert.equal(app.views['d1/CARD1'], 'terminal');
});


test('scheduled focus dismisses a diff panel so the target terminal is visible', () => {
  const app = scheduledFocusHarness([{ sessionId: 'CARD1', managed: true }]);
  app.diff.open = true;
  app.onScheduleFired({ name: 'Ping', sessionId: 'CARD1', focus: true });
  assert.equal(app.diff.open, false);
  assert.deepEqual(app.selected, ['d1/CARD1']);
});


test('scheduled focus discards an older pending select and board-open request', () => {
  const app = scheduledFocusHarness([{ sessionId: 'CARD1', managed: true }]);
  app.state.pendingSelect = 'd1/OLD';
  app.boardOpen.request('d1/OLD', { diff: true, onClose: null });
  app.onScheduleFired({ name: 'Ping', sessionId: 'CARD1', focus: true });
  assert.equal(app.state.pendingSelect, null);
  assert.equal(app.boardOpen.claim('d1/OLD'), null);
});

test('scheduled focus expires after a failed resume instead of jumping to a later wake', () => {
  const app = scheduledFocusHarness([{ sessionId: 'CARD1', managed: false }]);
  app.onScheduleFired({ name: 'Wake', sessionId: 'CARD1', focus: true });
  app.diff.open = true;
  app.clock.now = 8000;
  app.state.sessions = [{ sessionId: 'CARD1', managed: true }];
  app.tryFulfillScheduledFocus();
  assert.equal(app.state.pending, null);
  assert.deepEqual(app.selected, []);
  assert.deepEqual(app.views, {});
  assert.equal(app.diff.open, true);
});

// ── openSessionInBoard: api.openSession / api.openDiff from an extension view ──
function boardOpenHarness(sessions = [], { minimised = [], tiles = {}, embed = null } = {}) {
  const log = [];
  const boardOpen = createBoardOpen();
  const minimisedIds = new Set(minimised);
  const app = loadApp(
    ['function openSessionInBoard(sessionId, { diff = false, onClose = null, open = null } = {}) {', 'function landOnCard(card, { diff, onClose, open = null }, select) {', 'function tryFulfillPending() {', 'function applyEmbedView(o) {', 'function setPendingSelect(card) {', 'function setPendingLink(sessionId) {'],
    ['openSessionInBoard', 'tryFulfillPending', 'state'],
    `let selectionBeforeView = null; let pendingSelect = null; let latestSessions = []; let currentView = 'ext:jobs:board'; let maximized = false; const ADHOC_ID = 'adhoc'; ${CARD_PRELUDE} const state = { set sessions(v) { latestSessions = stamp(v); }, get pending() { return pendingSelect; }, set pending(v) { pendingSelect = v; }, set maximized(v) { maximized = v; }, set view(v) { currentView = v; } };`,
    {
      cardKey, sessionIdOf, boardOpen, minimisedIds, CSS: { escape: (x) => x },
      sessionEmbed: { active: () => embed },
      setView: (v) => { log.push(`view:${v}`); app.state.view = v; },
      send: (f) => log.push(`send:${f.type}:${f.sessionId}`),
      toast: () => {},
      assignedTaskId: (ref) => tiles[typeof ref === 'object' ? ref.sessionId : ref] || null,
      unminimise: (id) => { minimisedIds.delete(id); log.push(`unminimise:${id}`); },
      focusSession: (sid) => log.push(`focus:${sid}`),
      selectSession: (sid) => log.push(`select:${sid}`),
      document: { querySelector: (sel) => ({ scrollIntoView: () => log.push(`scroll:${sel.match(/data-card="([^"]+)"/)[1]}`) }) },
      setMaximized: (on) => log.push(`maximized:${on}`),
      openDiffPanel: (sid, open) => log.push(open ? `diff:${sid}:${open.mode}:${open.prUrl}` : `diff:${sid}`),
      renderPanel: (sid) => log.push(`render:${sid}`),
    },
  );
  app.state.sessions = sessions;
  return { ...app, log, boardOpen, minimisedIds };
}

test('openSession on a live card shows the grid, restores its tile from the tray and scrolls to it', () => {
  const app = boardOpenHarness([{ sessionId: 'S1' }], { minimised: ['T1'], tiles: { S1: 'T1' } });
  app.openSessionInBoard('S1');
  assert.deepEqual(app.log, ['view:grid', 'unminimise:T1', 'focus:d1/S1', 'scroll:d1/S1']);
});

test('openSession on an archived card restores it, then lands on it when the graph brings it back', () => {
  const app = boardOpenHarness([], { minimised: ['adhoc'] });
  app.openSessionInBoard('S1');
  assert.deepEqual(app.log, ['view:grid', 'send:resume:S1']);
  assert.equal(app.state.pending, 'd1/S1');
  app.tryFulfillPending();
  assert.equal(app.log.length, 2, 'nothing to land on until the card is back');
  app.state.sessions = [{ sessionId: 'S1' }];
  app.tryFulfillPending();
  // selectSession, not focusSession: the card has just been resumed, so it must
  // not be resumed again.
  assert.deepEqual(app.log.slice(2), ['unminimise:adhoc', 'select:d1/S1', 'scroll:d1/S1']);
});

// api.mountSession restoring an archived session: it lands in the embed, in the
// extension's own view, and never sends the reader to the board.
test('a restore an embedded panel asked for lands in the embed, not on the board', () => {
  const removed = [];
  const app = boardOpenHarness([], { embed: { sessionId: 'S1', card: 'd1/S1', wrap: { classList: { remove: (c) => removed.push(c) } } } });
  app.state.pending = 'd1/S1';
  app.state.sessions = [{ sessionId: 'S1' }];
  app.tryFulfillPending();
  assert.deepEqual(app.log, ['select:d1/S1']);
  assert.deepEqual(removed, ['pending']);
  assert.equal(app.state.pending, null);
});

test('a restore an embedded panel asked to open on its diff lands on the diff, once', () => {
  const embed = { sessionId: 'S1', card: 'd1/S1', view: 'diff', wrap: null };
  const app = boardOpenHarness([], { embed });
  app.state.pending = 'd1/S1';
  app.tryFulfillPending();
  assert.deepEqual(app.log, [], 'nothing until the card is back');
  app.state.sessions = [{ sessionId: 'S1' }];
  app.tryFulfillPending();
  assert.deepEqual(app.log, ['select:d1/S1', 'diff:d1/S1', 'render:d1/S1']);
  assert.equal(embed.view, null);
});

// showEmbeddedSession: what a mount or a handle's show does with the session.
function embedShowHarness(sessions) {
  const log = [];
  const app = loadApp(
    ['function showEmbeddedSession(card, o) {', 'function applyEmbedView(o) {', 'function setPendingSelect(card) {', 'function setPendingLink(sessionId) {'],
    ['showEmbeddedSession'],
    `let selectionBeforeView = null; let pendingSelect = null; let selectedCard = null; let latestSessions = []; ${CARD_PRELUDE} latestSessions = stamp(sessions);`,
    {
      cardKey, sessionIdOf, sessions,
      document: { querySelector: () => ({ classList: { add() {} } }), getElementById: () => ({}) },
      resumeDormant: (sid) => log.push(`resume:${sid}`),
      selectSession: (sid) => log.push(`select:${sid}`),
      deselectSession: () => {},
      isDiffPanelOpen: () => false,
      closeDiffPanel: () => {},
      showSidebar: () => {},
      send: (f) => log.push(`send:${f.type}:${f.sessionId}`),
      openDiffPanel: (sid) => log.push(`diff:${sid}`),
      renderPanel: (sid) => log.push(`render:${sid}`),
    },
  );
  return { ...app, log };
}

test('an embedded show with view: diff opens a live or dormant session on its diff, and without it on the session\'s own view', () => {
  const app = embedShowHarness([{ sessionId: 'L', managed: true }, { sessionId: 'D', managed: false }]);
  const o = { sessionId: 'L', card: 'd1/L', view: 'diff', wrap: null };
  app.showEmbeddedSession('d1/L', o);
  assert.deepEqual(app.log, ['select:d1/L', 'diff:d1/L', 'render:d1/L']);
  assert.equal(o.view, null, 'applied once');
  app.log.length = 0;
  app.showEmbeddedSession('d1/L', o);
  assert.deepEqual(app.log, ['select:d1/L'], 'no view: Chat/Terminal as the session last had it');
  app.log.length = 0;
  app.showEmbeddedSession('d1/D', { sessionId: 'D', card: 'd1/D', view: 'diff', wrap: null });
  assert.deepEqual(app.log, ['resume:d1/D', 'diff:d1/D', 'render:d1/D']);
});

// The embed's view went off screen (the human went to the grid) and came back:
// sessionEmbed parks (release) and unparks (show) the same owner.
function embedParkHarness(diffCard, scope) {
  const log = [];
  let open = diffCard;
  const app = loadApp(
    ['function releaseEmbeddedSession(o) {', 'function showEmbeddedSession(card, o) {', 'function applyEmbedView(o) {', 'function setPendingSelect(card) {', 'function setPendingLink(sessionId) {'],
    ['releaseEmbeddedSession', 'showEmbeddedSession'],
    `let selectionBeforeView = null; let pendingSelect = null; let selectedCard = 'd1/L'; let latestSessions = []; ${CARD_PRELUDE} latestSessions = stamp([{ sessionId: 'L', managed: true }]);`,
    {
      cardKey, sessionIdOf,
      document: { querySelector: () => ({ classList: { add() {}, remove() {} } }), getElementById: () => ({}) },
      resumeDormant: (sid) => log.push(`resume:${sid}`),
      selectSession: (sid) => log.push(`select:${sid}`),
      deselectSession: () => log.push('deselect'),
      hideSidebar: () => {},
      isDiffPanelOpen: () => open !== null,
      diffPanelCard: () => open,
      diffPanelScope: () => (open ? scope : null),
      closeDiffPanel: () => { open = null; log.push('close-diff'); },
      showSidebar: () => {},
      send: (f) => log.push(`send:${f.type}:${f.sessionId}`),
      openDiffPanel: (sid, o) => { open = sid; log.push(o ? `diff:${sid}:${o.mode}:${o.prUrl}` : `diff:${sid}`); },
      renderPanel: (sid) => log.push(`render:${sid}`),
    },
  );
  return { ...app, log };
}

test('an embedded panel left on Diff reopens on Diff, on the same scope, after a trip to the grid', () => {
  const prUrl = 'https://github.com/acme/widgets/pull/7';
  const app = embedParkHarness('d1/L', { mode: 'pr', prUrl });
  const o = { sessionId: 'L', card: 'd1/L', view: null, open: null, wrap: null };
  app.releaseEmbeddedSession(o);
  app.showEmbeddedSession(o.card, o);
  assert.deepEqual(app.log, ['close-diff', 'deselect', 'select:d1/L', `diff:d1/L:pr:${prUrl}`, 'render:d1/L']);
  assert.equal(o.view, null, 'applied once');
});

test('an embedded panel left on Chat/Terminal, or with another session\'s diff open, comes back without a diff', () => {
  for (const diffCard of [null, 'd1/OTHER']) {
    const app = embedParkHarness(diffCard, { mode: 'branch', prUrl: null });
    const o = { sessionId: 'L', card: 'd1/L', view: null, open: null, wrap: null };
    app.releaseEmbeddedSession(o);
    app.showEmbeddedSession(o.card, o);
    assert.deepEqual(app.log.filter((l) => l.startsWith('diff:')), []);
    assert.equal(o.view, null);
  }
});

test('openDiff on a live card lands on it, then opens its diff panel and reports the close', () => {
  const app = boardOpenHarness([{ sessionId: 'S1' }]);
  app.state.maximized = true;
  let closed = 0;
  app.openSessionInBoard('S1', { diff: true, onClose: () => { closed += 1; } });
  assert.deepEqual(app.log, ['view:grid', 'focus:d1/S1', 'scroll:d1/S1', 'maximized:false', 'diff:d1/S1']);
  app.boardOpen.diffClosed('d1/S1');
  assert.equal(closed, 1);
});

test('openDiff on an archived card opens the diff only once the restored card is back', () => {
  const app = boardOpenHarness([]);
  let closed = 0;
  app.openSessionInBoard('S1', { diff: true, onClose: () => { closed += 1; } });
  assert.ok(!app.log.includes('diff:d1/S1'));
  app.state.sessions = [{ sessionId: 'S1' }];
  app.tryFulfillPending();
  assert.deepEqual(app.log.slice(-3), ['select:d1/S1', 'scroll:d1/S1', 'diff:d1/S1']);
  app.boardOpen.diffClosed('d1/S1');
  assert.equal(closed, 1);
});

test('openDiff with a scope opens the panel on it, on a live card and on a restored one', () => {
  const live = boardOpenHarness([{ sessionId: 'S1' }]);
  live.openSessionInBoard('S1', { diff: true, open: { mode: 'auto', prUrl: null } });
  assert.equal(live.log.at(-1), 'diff:d1/S1:auto:null');
  const restored = boardOpenHarness([]);
  restored.openSessionInBoard('S1', { diff: true, open: { mode: 'pr', prUrl: 'https://github.com/acme/widgets/pull/7' } });
  restored.state.sessions = [{ sessionId: 'S1' }];
  restored.tryFulfillPending();
  assert.equal(restored.log.at(-1), 'diff:d1/S1:pr:https://github.com/acme/widgets/pull/7');
});

test('an embedded restore opens the diff on the scope it asked for, once', () => {
  const embed = { sessionId: 'S1', card: 'd1/S1', view: 'diff', open: { mode: 'branch', prUrl: null }, wrap: null };
  const app = boardOpenHarness([{ sessionId: 'S1' }], { embed });
  app.state.pending = 'd1/S1';
  app.tryFulfillPending();
  assert.deepEqual(app.log, ['select:d1/S1', 'diff:d1/S1:branch:null', 'render:d1/S1']);
  assert.equal(embed.view, null);
  assert.equal(embed.open, null);
});

test('a live card asked for while another is restoring drops the restore\'s pending jump', () => {
  const app = boardOpenHarness([{ sessionId: 'S2' }]);
  app.openSessionInBoard('S1', { diff: true });
  app.openSessionInBoard('S2');
  assert.equal(app.state.pending, null);
  app.state.sessions = [{ sessionId: 'S1' }, { sessionId: 'S2' }];
  app.tryFulfillPending();
  assert.ok(!app.log.includes('select:d1/S1') && !app.log.includes('diff:d1/S1'), 'S1 coming back does not steal the board');
});

// ── quickLaunch as a hideable field (1.28.0) ───────────────────────────────
test('#m-quick-launch sits inside its own #m-quick-launch-row wrapper in .modal-actions', () => {
  const actions = html.slice(html.indexOf('<div class="modal-actions">'));
  const row = actions.indexOf('<div class="dispatch-field quick-launch-row" id="m-quick-launch-row">');
  const inner = actions.indexOf('<div class="quick-launch" id="m-quick-launch">');
  const cancel = actions.indexOf('id="m-cancel"');
  assert.ok(row >= 0 && row < inner && inner < cancel);
});

test('a quickLaunch veto hides #m-quick-launch-row and gates the ⌘1–⌘3 binding; removing it brings both back', async () => {
  const { els, slots, syncDispatchExtFields, dispatchFieldHidden } = await dispatchExtHarness();
  slots.register('dispatch.field', 'q', { id: 'ql', at: 'top', mount() {}, hides: ['quickLaunch'] });
  els['m-quick-launch'].classList.toggle('hidden', true); // syncQuickLaunch's schedule-mode state
  syncDispatchExtFields();
  assert.equal(els['m-quick-launch-row'].classList.contains('hidden'), true);
  assert.equal(dispatchFieldHidden('quickLaunch'), true);
  slots.removeExtension('q');
  syncDispatchExtFields();
  assert.equal(els['m-quick-launch-row'].classList.contains('hidden'), false);
  assert.equal(dispatchFieldHidden('quickLaunch'), false);
  assert.equal(els['m-quick-launch'].classList.contains('hidden'), true, 'the veto must not touch the inner group');
  // The core binding's `when` reads the same veto, so it falls through to an
  // extension binding on the same keys (keybindings.js tries the next candidate).
  const binding = appSrc.slice(appSrc.indexOf("'dispatch.quickLaunch': {"));
  assert.match(binding.slice(0, binding.indexOf('run:')), /when: \(e\) => inDispatchModal\(e\) && !scheduleMode\(\) && !dispatchFieldHidden\('quickLaunch'\)/);
});

test('dispatch.field update sees the cached history on a tick whose graph carried none', async () => {
  const { slots, syncDispatchExtFields, setGraph } = await dispatchExtHarness();
  const seen = [];
  slots.register('dispatch.field', 'x', { id: 'a', at: 'top', mount() {}, update: (el, ctx, graph) => seen.push(graph) });
  setGraph({ sessions: [{ sessionId: 's' }] }, [{ sessionId: 'h', model: 'opus', effort: 'high' }]);
  syncDispatchExtFields();
  assert.deepEqual(seen.at(-1).history, [{ sessionId: 'h', model: 'opus', effort: 'high' }]);
  assert.deepEqual(seen.at(-1).sessions, [{ sessionId: 's' }]);
});

// ── submitDispatchFromExt (api.dispatch.submit, 1.28.0) ────────────────────
function extSubmitHarness({ mode = 'launch', hidden = false, images = [], imagesBusy = false, pasteFailed = false, runtimeAgentGate = true, slotRegistry = null } = {}) {
  const model = stubSelect(['opus', 'sonnet']);
  const runtime = stubSelect(['local', 'devcontainer']);
  for (const [id, ext] of [['bifrost', 'bifrost'], ['toy', 'toy']]) { const o = runtime.appendChild(stubOption(id)); o.dataset.ext = ext; }
  const effort = stubSelect(['', 'low', 'high']);
  const modalClasses = new Set(hidden ? ['hidden'] : []);
  const sent = []; const calls = []; const notices = [];
  const state = { cwdBlocked: false, effortsAfterModel: null };
  const els = { 'm-model': model, 'm-effort': effort, 'm-intent': { value: 'x' }, 'm-runtime': runtime };
  const document = { getElementById: (id) => els[id] || { classList: { remove() {}, add() {} } } };
  const launchDraft = createLaunchDraft();
  const app = loadApp(
    ['function scheduleMode() {', 'function readDispatchFields() {', 'function dispatchFieldCtx(core = readCoreDispatchFields()) {', 'function submitDispatch(over) {', 'function submitDispatchFromExt({ model, effort, runtime } = {}) {', 'function runtimeOwnsModel(extId, runtimeId) {'],
    ['submitDispatch', 'submitDispatchFromExt', 'flags', 'pickDeck'],
    `let modalMode = ${JSON.stringify(mode)}; let modelEdited = false; let effortEdited = false;
     let dispatchDeck = null; const pickDeck = (id) => { dispatchDeck = id; }; const noDispatchAgent = () => false;
     const findTask = (id) => (id === 'deck-b/t_1' ? { id, deckId: 'deck-b', localId: 't_1' } : null);
     let wtPending = false; const dispatchMode = 'standard'; const wtValidation = null; const availableAgents = [];
     const flags = () => ({ modelEdited, effortEdited });
     const latestExtensions = [{ id: 'bifrost', runtimes: [{ id: 'bifrost', ownsModel: true }] }, { id: 'toy', runtimes: [{ id: 'toy', ownsModel: false }] }];
     const readCoreDispatchFields = () => { const rt = document.getElementById('m-runtime').value; return { model: document.getElementById('m-model').value, effort: document.getElementById('m-effort').value || undefined, worktree: false, addDirs: [], runtime: rt !== 'local' ? rt : undefined, taskId: state.taskId }; };
     const syncRuntimeToggle = () => { calls.push('syncRuntimeToggle'); if (state.snapRuntime) document.getElementById('m-runtime').value = 'local'; };
     const syncDispatchExtFields = () => calls.push('syncDispatchExtFields');
     const populateEffortSelect = () => { calls.push('populateEffortSelect'); if (state.effortsAfterModel) { const e = document.getElementById('m-effort'); e.options.length = 0; for (const v of state.effortsAfterModel) e.appendChild(stubOption(v)); } };`,
    {
      document, stubOption, calls, state,
      modal: { classList: { contains: (c) => modalClasses.has(c), add: (c) => modalClasses.add(c) } },
      slots: slotRegistry || { dispatchFields: () => (state.extSlices ? { extra: 1, ext: state.extSlices } : { extra: 1 }), validateDispatch: () => null },
      selectedRuntimeHasLocation: () => false, cwdBlocked: () => state.cwdBlocked, renderCwdState() {},
      additionalFolders: { invalid: () => false },
      send: (m) => !state.refuseSend && sent.push(m), dispatchWaiter: { submit() {} }, toast: (message) => notices.push(message), launchDraft,
      submitSchedule: () => calls.push('submitSchedule'), worktreeStatusMsg: () => null, setDispatchPending() {},
      intentImages: {
        busy: () => imagesBusy, failed: () => pasteFailed, names: () => images.slice(),
        reset: () => { state.imageResets = (state.imageResets || 0) + 1; },
      },
    },
  );
  return { app, sent, calls, state, modalClasses, notices, launchDraft, els };
}

test('a plain launch holds its prompt until the server answers, so a refusal can offer it back', () => {
  const { app, launchDraft, els } = extSubmitHarness();
  els['m-intent'].value = 'A long first prompt\nwith two lines';
  assert.equal(app.submitDispatch(), true);
  assert.equal(els['m-intent'].value, '', 'the dialog still clears its prompt on send');
  assert.equal(launchDraft.refused(), 'A long first prompt\nwith two lines');
});

test('dispatch.submit rejects unless the modal is open in launch mode', () => {
  for (const opts of [{ hidden: true }, { mode: 'schedule-create' }, { mode: 'schedule-edit' }, { mode: 'subagent' }]) {
    const { app, sent, calls } = extSubmitHarness(opts);
    assert.throws(() => app.submitDispatchFromExt({}), /not open in launch mode/);
    assert.deepEqual(sent, []);
    assert.ok(!calls.includes('submitSchedule'));
  }
});

test('dispatch.submit sets model + effort, marks both edited, and sends them with the fields() merge', () => {
  const { app, sent, calls, modalClasses } = extSubmitHarness();
  assert.equal(app.submitDispatchFromExt({ model: 'sonnet', effort: 'high' }), true);
  assert.deepEqual(app.flags(), { modelEdited: true, effortEdited: true });
  assert.deepEqual(calls, ['syncRuntimeToggle', 'populateEffortSelect']);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].type, 'dispatch');
  assert.equal(sent[0].model, 'sonnet');
  assert.equal(sent[0].effort, 'high');
  assert.equal(sent[0].extra, 1);
  assert.ok(modalClasses.has('hidden'), 'a plain launch closes the modal');
});

test('dispatch.submit with no options launches whatever the modal holds', () => {
  const { app, sent } = extSubmitHarness();
  app.submitDispatchFromExt();
  assert.equal(sent[0].model, 'opus');
  assert.deepEqual(app.flags(), { modelEdited: false, effortEdited: false });
});

test('a launch on another deck goes to that deck alone, naming its task by the id it has there', () => {
  const { app, sent, modalClasses } = extSubmitHarness();
  app.pickDeck('deck-b');
  assert.equal(app.submitDispatch(), true);
  assert.equal(sent[0].deck, 'deck-b');
  assert.equal(sent[0].type, 'dispatch');
  assert.ok(modalClasses.has('hidden'));
  const withTask = extSubmitHarness();
  withTask.app.pickDeck('deck-b');
  withTask.state.taskId = 'deck-b/t_1';
  withTask.app.submitDispatch();
  assert.equal(withTask.sent[0].taskId, 't_1');
  assert.equal(withTask.sent[0].deck, 'deck-b');
});

test('a launch the board could not send keeps the dialog open', () => {
  const h = extSubmitHarness();
  h.app.pickDeck('deck-b');
  h.state.refuseSend = true;
  assert.equal(h.app.submitDispatch(), false);
  assert.equal(h.modalClasses.has('hidden'), false);
});

test('dispatch.submit rejects a model or effort the modal does not offer', () => {
  let h = extSubmitHarness();
  assert.throws(() => h.app.submitDispatchFromExt({ model: 'haiku' }), /model not offered: haiku/);
  assert.deepEqual(h.sent, []);
  h = extSubmitHarness();
  assert.throws(() => h.app.submitDispatchFromExt({ effort: 'max' }), /effort not offered: max/);
  assert.deepEqual(h.sent, []);
  // Efforts are checked AFTER the model change repopulates them.
  h = extSubmitHarness();
  h.state.effortsAfterModel = ['', 'low'];
  assert.throws(() => h.app.submitDispatchFromExt({ model: 'sonnet', effort: 'high' }), /effort not offered: high/);
});

test('dispatch.submit sets an offered runtime and lets the ext fields redraw for it', () => {
  const { app, sent, calls } = extSubmitHarness();
  assert.equal(app.submitDispatchFromExt({ model: 'sonnet', runtime: 'devcontainer' }), true);
  assert.deepEqual(calls, ['syncRuntimeToggle', 'populateEffortSelect', 'syncRuntimeToggle', 'syncDispatchExtFields']);
  assert.equal(sent[0].runtime, 'devcontainer');
  assert.equal(sent[0].model, 'sonnet');
  assert.equal('ext' in sent[0], false);
});

test('dispatch.submit hands a model-owning runtime its model as ext.<extId>.model, leaving the core model alone', () => {
  const { app, sent, state } = extSubmitHarness();
  state.extSlices = { bifrost: { other: 1 } };
  assert.equal(app.submitDispatchFromExt({ model: 'gpt-5.4', effort: 'high', runtime: 'bifrost' }), true);
  assert.equal(sent[0].runtime, 'bifrost');
  assert.equal(sent[0].model, 'opus', 'the core select is untouched');
  assert.equal(sent[0].effort, 'high');
  assert.deepEqual(sent[0].ext, { bifrost: { other: 1, model: 'gpt-5.4' } });
  assert.deepEqual(app.flags(), { modelEdited: false, effortEdited: true });
});

test('dispatch.submit still checks the model against the modal for a runtime that does not own its models', () => {
  const { app, sent } = extSubmitHarness();
  assert.throws(() => app.submitDispatchFromExt({ model: 'gpt-5.4', runtime: 'toy' }), /model not offered: gpt-5.4/);
  assert.deepEqual(sent, []);
});

test('dispatch.submit rejects a runtime the modal does not offer, or one the model\'s agent snaps back', () => {
  let h = extSubmitHarness();
  assert.throws(() => h.app.submitDispatchFromExt({ runtime: 'nope' }), /runtime not offered: nope/);
  assert.deepEqual(h.sent, []);
  h = extSubmitHarness();
  h.state.snapRuntime = true;
  assert.throws(() => h.app.submitDispatchFromExt({ runtime: 'devcontainer' }), /runtime not offered for this model: devcontainer/);
  assert.deepEqual(h.sent, []);
});

test('dispatch.submit rejects when core validation blocks the launch', () => {
  const { app, sent, state } = extSubmitHarness();
  state.cwdBlocked = true;
  assert.throws(() => app.submitDispatchFromExt({ model: 'opus' }), /dispatch blocked by validation/);
  assert.deepEqual(sent, []);
});

test('dispatch carries the intent box images by name, then clears them so a relaunch cannot reuse them', () => {
  const { app, sent, state } = extSubmitHarness({ images: ['paste-1-abcd.png'] });
  assert.equal(app.submitDispatchFromExt(), true);
  assert.deepEqual(sent[0].imageNames, ['paste-1-abcd.png']);
  assert.equal(state.imageResets, 1);
  const plain = extSubmitHarness();
  plain.app.submitDispatchFromExt();
  assert.equal('imageNames' in plain.sent[0], false, 'no images, no field');
});

test('dispatch keeps the draft and warns instead of sending instructions after a failed paste', () => {
  const { app, sent, notices, els } = extSubmitHarness({ pasteFailed: true });
  els['m-intent'].value = 'Review this file';
  assert.throws(() => app.submitDispatchFromExt(), /blocked/);
  assert.equal(sent.length, 0);
  assert.equal(els['m-intent'].value, 'Review this file');
  assert.match(notices.at(-1), /discard the failed paste/i);
});

test('dispatch waits while an intent image is still uploading', () => {
  const { app, sent } = extSubmitHarness({ images: [], imagesBusy: true });
  assert.throws(() => app.submitDispatchFromExt(), /blocked/);
  assert.equal(sent.length, 0);
});

// ── api.openDispatch's cwd and images (1.36.0) ──────────────────────────────
// The real openDispatchAcked and openDispatch against a stub modal: openModal
// is reduced to the resets it performs, so the test can see that the
// extension's folder and images land AFTER them.
function openDispatchHarness() {
  const log = [];
  const els = { 'm-task': { disabled: false }, 'm-deck': { disabled: false }, 'm-cwd': { value: '' }, 'm-intent': { value: '' } };
  const document = { getElementById: (id) => els[id] };
  const intentImages = { reset: () => log.push('reset'), adopt: (names) => log.push(['adopt', names]) };
  const dispatchWaiter = { open: (show) => { show(); return Promise.resolve(null); } };
  const app = loadApp(
    ["function openDispatchAcked({ taskId = null, intent = '', lockTask = false, cwd = '', images = [] } = {}) {", 'function openDispatch(taskId = null, opts = {}) {'],
    ['openDispatchAcked'],
    `const openModal = ({ taskId }) => { log.push(['openModal', taskId]); document.getElementById('m-cwd').value = '/task/default'; intentImages.reset(); };
     const additionalFolders = { reset: () => {} };
     const taskDeckUnpickable = () => null;
     const shouldRestoreMinimized = () => false; const dispatchMinimized = false; const modalMode = 'launch';
     let parentSessionId = null; let reviewMode = false;
     const refreshWorktreeDefaults = () => log.push('refreshWorktreeDefaults');
     const syncWorktreeFields = () => log.push('syncWorktreeFields');
     const requestFolderBrowse = () => log.push('requestFolderBrowse');`,
    { document, intentImages, dispatchWaiter, log },
  );
  return { els, log, ...app };
}

test('api.openDispatch prefills the folder and adopts staged images after the open resets', async () => {
  const { els, log, openDispatchAcked } = openDispatchHarness();
  await openDispatchAcked({ taskId: 't1', intent: 'look', cwd: '/work/project', images: ['paste-1-abcd.png'] });
  assert.equal(els['m-cwd'].value, '/work/project');
  assert.equal(els['m-intent'].value, 'look');
  // A prefilled folder is re-checked exactly as typing into the field does, so
  // the worktree box reflects the new folder rather than the task default.
  assert.deepEqual(log, [['openModal', 't1'], 'reset', 'syncWorktreeFields', 'requestFolderBrowse', ['adopt', ['paste-1-abcd.png']], 'refreshWorktreeDefaults']);
});

test('api.openDispatch without cwd or images leaves the task default and adopts nothing', async () => {
  const { els, log, openDispatchAcked } = openDispatchHarness();
  await openDispatchAcked({ taskId: null });
  assert.equal(els['m-cwd'].value, '/task/default');
  assert.deepEqual(log, [['openModal', null], 'reset']);
});


test('the client runtime list exposes ownLaunch and location for extension runtimes and false for built-ins', () => {
  const runtime = stubSelect(['local', 'devcontainer']);
  for (const id of ['own', 'wrapped']) {
    const option = runtime.appendChild(stubOption(id));
    option.dataset.ext = 'toy';
  }
  const heads = ['function listDispatchRuntimes() {', 'function runtimeOwnsModel(extId, runtimeId) {', 'function runtimeAllowsAgent(opt, agent) {', 'function runtimeOwnLaunch(extId, runtimeId) {', 'function runtimeIdHasLocation(runtimeId) {'];
  const app = loadApp(heads, ['listDispatchRuntimes'], `
    const dispatchDeck = null;
    const availableAgents = [{ id: 'claude' }, { id: 'codex' }];
    const latestExtensions = [{ id: 'toy', runtimes: [{ id: 'own', ownLaunch: true, location: true, agents: ['claude', 'codex'] }, { id: 'wrapped', ownLaunch: false }] }];
  `, { document: { getElementById: () => runtime } });
  assert.deepEqual(app.listDispatchRuntimes().map(({ id, ownLaunch, location }) => ({ id, ownLaunch, location })), [
    { id: 'local', ownLaunch: false, location: false }, { id: 'devcontainer', ownLaunch: false, location: false },
    { id: 'own', ownLaunch: true, location: true }, { id: 'wrapped', ownLaunch: false, location: false },
  ]);
});


test('a mounted dispatch field blocks submit, toasts its reason and rejects api.dispatch.submit without sending', async () => {
  const { slots, syncDispatchExtFields } = await dispatchExtHarness();
  let blocked = true;
  const seen = [];
  slots.register('dispatch.field', 'guard', { id: 'guard', at: 'top', mount() {}, validate(el, ctx) { seen.push(ctx.draft.model); return blocked ? 'blocked' : null; } });
  syncDispatchExtFields();
  const { app, sent, notices, modalClasses, state } = extSubmitHarness({ slotRegistry: slots });
  assert.equal(app.submitDispatch(), false);
  assert.deepEqual(notices, ['blocked']);
  assert.deepEqual(sent, []);
  assert.equal(state.imageResets, undefined);
  assert.equal(modalClasses.has('hidden'), false);
  assert.throws(() => app.submitDispatchFromExt(), /dispatch blocked by validation/);
  assert.deepEqual(sent, []);
  assert.deepEqual(seen, ['opus', 'opus']);
  blocked = false;
  assert.equal(app.submitDispatch(), true);
  assert.equal(sent.length, 1);
});
