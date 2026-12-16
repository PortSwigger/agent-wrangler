import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  extensionSettingRowsEl, extensionsPanelEl, consentBodyEl, consentButtonLabels, updateStatusText, progressText,
  uninstallBodyText, TRANSIENT_PROGRESS_PHASES, TRUST_STATEMENT, createConsentTracker,
  commitFocusedField, focusedFieldState, restoreFocusedField, MAX_TEXTAREA_LENGTH, BROWSE_NOTICE, normalizeRepoUrl, updatedAgoText, AUTO_UPDATE_WARNING, INSTALLS_OFF_NOTE,
} from './extensions-panel.js';
import { MAX_TEXTAREA_LENGTH as SERVER_MAX_TEXTAREA_LENGTH } from '../server/extensions/setting-constraints.js';
import { SETTINGS as NEEDSYOU_SETTINGS } from '../server/extensions/builtin/needsyou/server/manifest.js';

// A DOM stub rather than jsdom, matching how the rest of public/ stays DOM-free
// (checklist-dom.test.js's). It records innerHTML writes so the "third-party
// strings never reach innerHTML" rule is asserted rather than merely commented.
function stubDocument() {
  const make = (tag) => {
    const el = {
      tagName: tag.toUpperCase(),
      children: [],
      className: '',
      dataset: {},
      attrs: {},
      listeners: {},
      disabled: false,
      value: '',
      // Native validation, stubbed: the gate's LOGIC is what these tests are
      // about, not the browser's own rule engine. Valid by default; a test sets
      // `_valid` false and reads `validationMessage` back off the error span.
      _valid: true,
      validationMessage: '',
      checkValidity() { return this._valid; },
      _text: null,
      _html: null,
      get childNodes() { return this.children; },
      append(...nodes) { for (const n of nodes) { this.children.push(n); n.parent = el; } },
      appendChild(c) { this.children.push(c); c.parent = el; return c; },
      setAttribute(k, v) { this.attrs[k] = v; },
      getAttribute(k) { return this.attrs[k]; },
      addEventListener(name, fn) { (this.listeners[name] ||= []).push(fn); },
      fire(name, ev = {}) { for (const fn of this.listeners[name] || []) fn(ev); },
      querySelector(sel) {
        const cls = sel.replace('.', '');
        for (const n of walk(el)) if (n !== el && String(n.className).split(' ').includes(cls)) return n;
        return null;
      },
      set textContent(v) { this._text = v; this.children.length = 0; },
      get textContent() { return this._text; },
      set innerHTML(v) { this._html = v; },
      get innerHTML() { return this._html; },
      // Backed by `className` rather than a second list, so byClass() below
      // keeps seeing whatever a toggle has just flipped on itself.
      classList: {
        contains: (c) => String(el.className).split(' ').includes(c),
        add(c) { if (!this.contains(c)) el.className = `${el.className} ${c}`.trim(); },
        remove(c) { el.className = String(el.className).split(' ').filter((x) => x && x !== c).join(' '); },
        toggle(c, on) { if (on ?? !this.contains(c)) this.add(c); else this.remove(c); },
      },
    };
    return el;
  };
  return { createElement: make, createTextNode: (t) => ({ tagName: '#text', children: [], className: '', _text: t, _html: null }) };
}

const walk = (node, out = []) => {
  out.push(node);
  for (const c of node.children || []) walk(c, out);
  return out;
};

const texts = (node) => walk(node).map((n) => n._text).filter((t) => t != null);
const byClass = (node, cls) => walk(node).filter((n) => String(n.className).split(' ').includes(cls));

function withDom(fn) {
  const prior = globalThis.document;
  globalThis.document = stubDocument();
  try { return fn(); } finally { globalThis.document = prior; }
}

const INSTALLED = {
  id: 'notes', label: 'Session notes', external: true,
  description: 'Keeps notes beside a card.', author: 'A Colleague',
  origin: 'https://example.invalid/notes.git', sha: 'abcdef0123456789',
};

const BUILTIN_A = { id: 'a', label: 'Alpha', external: false, enabled: true };
const BUILTIN_B = { id: 'b', label: 'Beta' };
const EXT1 = { ...INSTALLED, id: 'ext1', label: 'One', enabled: true };
const EXT2 = { ...INSTALLED, id: 'ext2', label: 'Two' };
const BEHIND = { updatable: true, sha: 'a'.repeat(40), remoteSha: 'b'.repeat(40), behind: true };
const listIds = (node) => byClass(node, 'ext-list-row').map((r) => r.dataset.extId);
const groupTitles = (node) => byClass(node, 'ext-group-title').map((n) => n._text);
const detailOf = (node) => byClass(node, 'ext-detail')[0];
// A panel with `entry` selected, as a click on its row leaves it.
const showing = (entry, opts = {}) => extensionsPanelEl({ entries: [entry], selectedId: entry.id, ...opts });
const buttonTexts = (node) => byClass(node, 'ext-btn').map((b) => b._text || texts(b).join(''));
// The only innerHTML the panel writes is a static icon from icons.js.
const assertNoThirdPartyHtml = (node) => {
  for (const n of walk(node)) assert.ok(n._html == null || n._html.startsWith('<svg'), `${n.className} must not take markup`);
};

test('the list pane: filter, Core then Installed groups, Add extension at the bottom', () => {
  withDom(() => {
    const panel = extensionsPanelEl({ entries: [BUILTIN_A, EXT1, BUILTIN_B, EXT2] });
    const list = byClass(panel, 'ext-list')[0];
    assert.equal(list.children[0].className, 'ext-filter');
    assert.equal(list.children[list.children.length - 1]._text, '+ Add extension');
    assert.deepEqual(groupTitles(panel), ['Core', 'Installed']);
    assert.deepEqual(listIds(panel), ['a', 'b', 'ext1', 'ext2'], 'grouped by external, order kept within each');
  });
});

test('an empty Core group is omitted; an empty Installed group says so', () => {
  withDom(() => {
    assert.deepEqual(groupTitles(extensionsPanelEl({ entries: [INSTALLED] })), ['Installed']);
    const none = extensionsPanelEl({ entries: [BUILTIN_A] });
    assert.ok(texts(none).includes('No extensions installed yet.'));
    assert.equal(texts(extensionsPanelEl({ entries: [BUILTIN_A, INSTALLED] })).includes('No extensions installed yet.'), false);
  });
});

test('a list item shows a filled dot when enabled, hollow and muted when not', () => {
  withDom(() => {
    const [on, off] = byClass(extensionsPanelEl({ entries: [EXT1, EXT2] }), 'ext-list-row');
    assert.ok(byClass(on, 'ext-dot')[0].classList.contains('on'));
    assert.equal(on.classList.contains('off'), false);
    assert.equal(byClass(off, 'ext-dot')[0].classList.contains('on'), false);
    assert.ok(off.classList.contains('off'));
    // A quarantined one is not running, whatever its flag says.
    const q = byClass(extensionsPanelEl({ entries: [{ ...EXT1, quarantine: 'broken' }] }), 'ext-list-row')[0];
    assert.ok(q.classList.contains('off'));
  });
});

test('the selected extension is highlighted and shown; clicking another selects it', () => {
  withDom(() => {
    const picked = [];
    const panel = extensionsPanelEl({ entries: [BUILTIN_A, EXT1], selectedId: 'ext1', onSelect: (id) => picked.push(id) });
    const rows = byClass(panel, 'ext-list-row');
    assert.deepEqual(rows.map((r) => r.classList.contains('selected')), [false, true]);
    assert.ok(texts(detailOf(panel)).includes('One'));
    byClass(rows[0], 'ext-list-item')[0].fire('click');
    assert.deepEqual(picked, ['a']);
    // Nothing (or something gone) selected shows the add pane and its browser,
    // with + Add extension highlighted and no row.
    for (const selectedId of ['', 'gone']) {
      const fallback = extensionsPanelEl({ entries: [BUILTIN_A, EXT1], selectedId, browse: { repos: [] } });
      assert.deepEqual(byClass(fallback, 'ext-list-row').map((r) => r.classList.contains('selected')), [false, false]);
      assert.ok(byClass(fallback, 'ext-add-btn')[0].classList.contains('selected'));
      assert.equal(byClass(detailOf(fallback), 'ext-install-url').length, 0, 'Browse GitHub is the default');
      assert.equal(byClass(detailOf(fallback), 'ext-gh').length, 1);
    }
  });
});

test('the filter hides non-matching items in place and reports the text', () => {
  withDom(() => {
    const seen = [];
    const panel = extensionsPanelEl({ entries: [BUILTIN_A, EXT1, EXT2], filter: 'tw', onFilter: (t) => seen.push(t) });
    const visible = () => byClass(panel, 'ext-list-row').filter((r) => !r.hidden).map((r) => r.dataset.extId);
    assert.deepEqual(visible(), ['ext2'], 'the filter survives a remount');
    const input = byClass(panel, 'ext-filter')[0];
    input.value = 'ALP';
    input.fire('input');
    assert.deepEqual(visible(), ['a'], 'case-insensitive');
    assert.deepEqual(seen, ['ALP']);
  });
});

test('Check all is in the Installed head, only with an origin to check, and says so while it runs', () => {
  withDom(() => {
    let checks = 0;
    assert.equal(byClass(extensionsPanelEl({ entries: [BUILTIN_A] }), 'ext-group-head').some((h) => byClass(h, 'ext-btn').length), false);
    const panel = extensionsPanelEl({ entries: [BUILTIN_A, INSTALLED], onCheckUpdates: () => { checks += 1; } });
    const [coreHead, installedHead] = byClass(panel, 'ext-group-head');
    assert.equal(byClass(coreHead, 'ext-btn').length, 0);
    assert.deepEqual(buttonTexts(installedHead), ['Check all']);
    byClass(installedHead, 'ext-btn')[0].fire('click');
    assert.equal(checks, 1);
    const check = byClass(byClass(extensionsPanelEl({ entries: [INSTALLED], checking: true }), 'ext-group-head')[0], 'ext-btn')[0];
    assert.ok(texts(check).includes('Checking…'));
    assert.equal(check.disabled, true);
  });
});

test('Update all and a per-item update button appear only once a check found a newer commit', () => {
  withDom(() => {
    const seen = [];
    const opts = { entries: [BUILTIN_A, EXT1, EXT2], onUpdate: (e) => seen.push(['one', e.id]), onUpdateAll: (es) => seen.push(['all', es.map((e) => e.id)]) };
    const before = extensionsPanelEl(opts);
    assert.deepEqual(buttonTexts(byClass(before, 'ext-group-head')[1]), ['Check all']);
    assert.equal(byClass(before, 'ext-btn-square').length, 0);
    const after = extensionsPanelEl({ ...opts, statuses: { ext2: BEHIND, ext1: { ...BEHIND, behind: false } } });
    const head = byClass(after, 'ext-group-head')[1];
    assert.deepEqual(buttonTexts(head), ['Update all', 'Check all'], 'Update all comes first');
    const [square] = byClass(after, 'ext-btn-square');
    assert.equal(square.getAttribute('aria-label'), 'Update Two');
    assert.equal(byClass(after, 'ext-list-row').find((r) => r.dataset.extId === 'ext2').children.includes(square), true);
    square.fire('click');
    byClass(head, 'ext-btn')[0].fire('click');
    assert.deepEqual(seen, [['one', 'ext2'], ['all', ['ext2']]]);
    // A pending removal is past updating.
    assert.equal(byClass(extensionsPanelEl({ ...opts, statuses: { ext2: BEHIND }, pendingRemoval: ['ext2'] }), 'ext-btn-square').length, 0);
    // So is one the server refused as needing a newer host API.
    const refused = extensionsPanelEl({ ...opts, statuses: { ext2: { ...BEHIND, incompatible: 'Two requires a newer Agent Wrangler.' } } });
    assert.equal(byClass(refused, 'ext-btn-square').length, 0);
    assert.deepEqual(buttonTexts(byClass(refused, 'ext-group-head')[1]), ['Check all']);
  });
});

test('the detail header: name, description, the enable toggle settings.js drives, and Uninstall for external only', () => {
  withDom(() => {
    const removed = [];
    const panel = showing(EXT1, { onUninstall: (e) => removed.push(e.id) });
    const head = byClass(panel, 'ext-detail-head')[0];
    assert.equal(head.dataset.id, 'ext:ext1', 'settings.js\'s delegated flip handler finds the def by this id');
    assert.ok(head.classList.contains('setting-row'));
    assert.ok(texts(head).includes('Keeps notes beside a card.'));
    assert.equal(byClass(head, 'setting-toggle')[0].getAttribute('aria-checked'), 'true');
    const uninstall = byClass(head, 'ext-btn-danger')[0];
    assert.equal(uninstall._text, 'Uninstall…');
    uninstall.fire('click');
    assert.deepEqual(removed, ['ext1']);
    const core = byClass(showing(BUILTIN_A), 'ext-detail-head')[0];
    assert.equal(byClass(core, 'ext-btn-danger').length, 0);
    assert.ok(byClass(core, 'setting-toggle')[0]);
  });
});

test('an installed extension whose on-disk commit differs from the running one says to restart', () => {
  withDom(() => {
    const stale = { ...INSTALLED, restartPending: true, installedSha: '99999999aaaa' };
    const all = texts(detailOf(showing(stale)));
    assert.ok(all.includes('Running') && all.includes('abcdef01'));
    assert.ok(all.some((t) => t.includes('99999999') && t.includes('restart Agent Wrangler to load it')));
    assert.ok(texts(showing(stale)).some((t) => t.includes('installed version differs from the running one')));
    assert.equal(texts(showing(INSTALLED)).some((t) => t.includes('differs from the running one')), false);
  });
});

test('the Source section: type, repository with an https-only Open link, and short commit', () => {
  withDom(() => {
    const detail = detailOf(showing(INSTALLED));
    const all = texts(detail);
    for (const t of ['Source', 'Type', 'Installed from git', 'Repository', 'https://example.invalid/notes.git', 'Commit', 'abcdef01']) assert.ok(all.includes(t), t);
    assert.equal(all.includes('A Colleague'), false, 'no author');
    const open = byClass(detail, 'ext-kv-open')[0];
    assert.equal(open.href, 'https://example.invalid/notes.git');
    for (const bad of ['http://example.invalid', 'ssh://git@example.invalid/x.git', 'javascript:alert(1)']) {
      const d = detailOf(showing({ ...INSTALLED, origin: bad }));
      assert.equal(byClass(d, 'ext-kv-open').length, 0, bad);
      assert.ok(texts(d).includes(bad));
    }
    const core = texts(detailOf(showing(BUILTIN_A)));
    assert.ok(core.includes('Core'));
    assert.equal(core.includes('Repository'), false);
    assert.equal(core.includes('Commit'), false);
  });
});

test('quarantine is stated plainly in the detail pane, and only via textContent', () => {
  withDom(() => {
    const panel = showing({ ...INSTALLED, quarantine: 'tool name "list_sessions" is already registered' });
    assert.ok(texts(panel).includes('tool name "list_sessions" is already registered'));
    assert.equal(byClass(panel, 'ext-row-quarantine')[0].getAttribute('role'), 'status');
  });
});

test('hostile third-party strings are inert text, not markup', () => {
  withDom(() => {
    const evil = '<img src=x onerror=alert(1)>';
    const panel = extensionsPanelEl({ entries: [{ id: 'x', label: evil, description: evil, origin: evil, quarantine: evil, external: true }], statuses: { x: BEHIND } });
    assert.ok(texts(panel).includes(evil));
    assertNoThirdPartyHtml(panel);
  });
});

test('an uninstalled extension says so in its detail, with nothing left to toggle or uninstall', () => {
  withDom(() => {
    const detail = detailOf(showing(WITH_SETTINGS, { pendingRemoval: ['notes'] }));
    assert.ok(texts(detail).some((t) => /Uninstalled\. .*stays in memory until Agent Wrangler restarts/.test(t)));
    assert.equal(byClass(detail, 'setting-toggle').length, 0);
    assert.equal(byClass(detail, 'ext-btn-danger').length, 0);
    assert.equal(byClass(detail, 'ext-setting-row').length, 0, 'nothing left to configure');
  });
});

test('Restart now sits above the detail, and only while something waits on it and the server can restart', () => {
  withDom(() => {
    let restarts = 0;
    const opts = { entries: [INSTALLED], canRestart: true, onRestart: () => { restarts += 1; } };
    assert.equal(byClass(extensionsPanelEl(opts), 'ext-btn-warn').length, 0);
    for (const pending of [{ pendingRemoval: ['notes'] }, { pendingInstall: 'other' }]) {
      const notices = byClass(extensionsPanelEl({ ...opts, ...pending }), 'ext-notices')[0];
      const btn = byClass(notices, 'ext-btn-warn')[0];
      assert.equal(btn._text, 'Restart now');
      btn.fire('click');
    }
    assert.equal(restarts, 2);
    const going = byClass(extensionsPanelEl({ ...opts, pendingRemoval: ['notes'], restarting: true }), 'ext-btn-warn')[0];
    assert.equal(going._text, 'Restarting…');
    assert.equal(going.disabled, true);
    assert.equal(byClass(extensionsPanelEl({ ...opts, canRestart: false, pendingRemoval: ['notes'] }), 'ext-btn-warn').length, 0);
  });
});

// -- setting rows ----------------------------------------------------------
const WITH_SETTINGS = {
  ...INSTALLED,
  settings: [
    { key: 'registryUrl', type: 'text', label: 'Registry URL', help: 'Where handles are published.', placeholder: 'https://…' },
    { key: 'pollMs', type: 'number', label: 'Poll interval' },
    { key: 'auto', type: 'toggle', label: 'Auto-deliver' },
  ],
  settingValues: { registryUrl: 'https://reg.invalid', pollMs: 30, auto: true },
};

test('the selected extension\'s settings render inline under Settings; none means no section', () => {
  withDom(() => {
    const seen = [];
    const detail = detailOf(showing(WITH_SETTINGS, { onSettingChange: (c) => seen.push(c) }));
    assert.ok(texts(detail).includes('Settings'));
    assert.deepEqual(byClass(detail, 'ext-setting-row').map((r) => r.dataset.key), ['registryUrl', 'pollMs', 'auto']);
    byClass(detail, 'setting-toggle').at(-1).fire('click');
    assert.deepEqual(seen, [{ id: 'notes', key: 'auto', value: false }]);
    assert.equal(texts(detailOf(showing(INSTALLED))).includes('Settings'), false);
    // Only hidden defs (a settings.panel manages them) is still nothing to draw.
    const hiddenOnly = { ...INSTALLED, settings: [{ key: 'k', type: 'text', label: 'K', hidden: true }] };
    assert.equal(texts(detailOf(showing(hiddenOnly))).includes('Settings'), false);
  });
});

test('a caller-supplied settingsEl replaces the default rows, and null omits the section', () => {
  withDom(() => {
    const custom = document.createElement('div');
    custom.textContent = 'custom';
    const asked = [];
    const panel = showing(INSTALLED, { settingsEl: (e) => { asked.push(e.id); return custom; } });
    assert.deepEqual(asked, ['notes']);
    assert.ok(walk(detailOf(panel)).includes(custom));
    assert.equal(texts(detailOf(showing(WITH_SETTINGS, { settingsEl: () => null }))).includes('Settings'), false);
  });
});

test('+ Add extension opens the add pane in the detail pane', () => {
  withDom(() => {
    let adds = 0;
    const panel = showing(INSTALLED, { onAdd: () => { adds += 1; } });
    assert.equal(byClass(panel, 'ext-install-url').length, 0);
    byClass(panel, 'ext-add-btn')[0].fire('click');
    assert.equal(adds, 1);
    const adding = extensionsPanelEl({ entries: [INSTALLED], adding: true });
    assert.equal(byClass(detailOf(adding), 'chat-seg').length, 1);
    assert.equal(byClass(adding, 'ext-list-row')[0].classList.contains('selected'), false);
  });
});

const REPO = {
  fullName: 'someone/wrangler-thing', name: 'wrangler-thing', owner: 'someone',
  avatarUrl: 'https://avatars.githubusercontent.com/u/1?v=4', description: '<b>Does a thing</b>',
  cloneUrl: 'https://github.com/someone/wrangler-thing.git', htmlUrl: 'https://github.com/someone/wrangler-thing',
  stars: 1234, language: 'JavaScript', pushedAt: '2026-10-05T00:00:00Z',
};
const MINE = { ...REPO, fullName: 'charlie/notes', name: 'notes', owner: 'charlie', cloneUrl: 'https://github.com/charlie/notes.git', htmlUrl: 'https://github.com/charlie/notes' };

test('the add pane lists GitHub repos as cards under the unvetted notice', () => {
  withDom(() => {
    const installs = [];
    const installed = { ...INSTALLED, origin: 'git@github.com:Charlie/notes.git' };
    const panel = extensionsPanelEl({
      entries: [installed], adding: true, browse: { repos: [MINE, REPO] }, onInstall: (u) => installs.push(u),
    });
    const notice = byClass(panel, 'ext-gh-notice')[0];
    assert.ok(texts(notice).includes(` ${BROWSE_NOTICE}`));
    const cards = byClass(panel, 'ext-gh-card');
    // Installed ones sink to the bottom and offer no Install button.
    assert.deepEqual(cards.map((c) => texts(byClass(c, 'ext-gh-name')[0])[0]), ['wrangler-thing', 'notes']);
    assert.equal(cards[1].classList.contains('installed'), true);
    assert.equal(byClass(cards[1], 'ext-btn').length, 0);
    byClass(cards[0], 'ext-btn')[0].fire('click');
    assert.deepEqual(installs, [REPO.cloneUrl]);
    assert.ok(texts(cards[0]).includes('1.2k'));
    assert.equal(walk(cards[0]).find((n) => n.tagName === 'IMG').src, `${REPO.avatarUrl}&s=80`);
    assertNoThirdPartyHtml(panel);
  });
});

test('the GitHub browser shows loading, error and empty states, and Refresh asks again', () => {
  withDom(() => {
    let browses = 0;
    const loading = extensionsPanelEl({ entries: [INSTALLED], adding: true, browse: { loading: true }, onBrowse: () => { browses += 1; } });
    assert.equal(byClass(loading, 'ext-gh-skeleton').length, 3);
    assert.equal(byClass(loading, 'ext-gh-refresh')[0].disabled, true);
    const failed = extensionsPanelEl({ entries: [INSTALLED], adding: true, browse: { error: 'rate limited', repos: [] }, onBrowse: () => { browses += 1; } });
    assert.ok(texts(failed).includes('Could not search GitHub: rate limited'));
    byClass(failed, 'ext-gh-refresh')[0].fire('click');
    assert.equal(browses, 1);
    const empty = extensionsPanelEl({ entries: [INSTALLED], adding: true, browse: { repos: [] } });
    assert.ok(texts(empty).includes('Nothing tagged yet.'));
    assert.equal(byClass(extensionsPanelEl({ entries: [INSTALLED], adding: true }), 'ext-gh').length, 0);
  });
});

const OTHER = {
  ...REPO, fullName: 'tidepool/cost-guard', name: 'cost-guard', owner: 'tidepool', description: 'Pauses a session over budget.',
  cloneUrl: 'https://github.com/tidepool/cost-guard.git', htmlUrl: 'https://github.com/tidepool/cost-guard',
};
const shownNames = (node) => byClass(node, 'ext-gh-card').filter((c) => !c.hidden).map((c) => texts(byClass(c, 'ext-gh-name')[0])[0]);

test('the add pane switches between Browse GitHub and Git URL, Browse by default', () => {
  withDom(() => {
    const modes = [];
    const browse = { repos: [REPO] };
    const panel = extensionsPanelEl({ entries: [], adding: true, browse, onAddMode: (m) => modes.push(m) });
    const [browseBtn, urlBtn] = byClass(panel, 'chat-seg-btn');
    assert.equal(browseBtn.getAttribute('aria-pressed'), 'true');
    assert.equal(urlBtn.getAttribute('aria-pressed'), 'false');
    assert.equal(byClass(panel, 'ext-gh').length, 1);
    assert.equal(byClass(panel, 'ext-install-url').length, 0);
    browseBtn.fire('click');
    urlBtn.fire('click');
    assert.deepEqual(modes, ['url'], 'only a switch to the other mode is reported');
    const url = extensionsPanelEl({ entries: [], adding: true, browse, addMode: 'url' });
    assert.ok(byClass(url, 'chat-seg-btn')[1].classList.contains('on'));
    assert.equal(byClass(url, 'ext-gh').length, 0);
    assert.equal(byClass(url, 'ext-install-url')[0].dataset.refocus, 'url');
    assertNoThirdPartyHtml(url);
  });
});

test('the browse search filters the fetched cards in place by name, owner or description', () => {
  withDom(() => {
    const queries = [];
    const installed = { ...INSTALLED, origin: 'https://github.com/charlie/notes' };
    const panel = extensionsPanelEl({
      entries: [installed], adding: true, browse: { repos: [MINE, REPO, OTHER] }, onBrowseQuery: (q) => queries.push(q),
    });
    const search = byClass(panel, 'ext-gh-search-input')[0];
    const meta = byClass(panel, 'ext-gh-search-meta')[0];
    const noMatch = byClass(panel, 'ext-gh-no-match')[0];
    assert.equal(search.dataset.refocus, 'gh-search');
    assert.deepEqual(shownNames(panel), ['wrangler-thing', 'cost-guard', 'notes']);
    assert.equal(meta.textContent, '');
    assert.equal(noMatch.hidden, true);
    const type = (v) => { search.value = v; search.fire('input'); };
    type('COST');
    assert.deepEqual(shownNames(panel), ['cost-guard'], 'by name, ignoring case');
    assert.equal(meta.textContent, '1 of 3');
    type(' charlie ');
    assert.deepEqual(shownNames(panel), ['notes'], 'by owner; installed cards still filter');
    type('budget');
    assert.deepEqual(shownNames(panel), ['cost-guard'], 'by description');
    type('nothing like this');
    assert.deepEqual(shownNames(panel), []);
    assert.equal(meta.textContent, '0 of 3');
    assert.equal(noMatch.hidden, false);
    assert.ok(texts(noMatch).includes('No tagged extension matches “nothing like this”.'));
    type('');
    assert.equal(shownNames(panel).length, 3);
    assert.equal(noMatch.hidden, true);
    assert.deepEqual(queries, ['COST', ' charlie ', 'budget', 'nothing like this', '']);
    assertNoThirdPartyHtml(panel);
  });
});

test('the browse search text comes back on a remount, and stays up through a Refresh', () => {
  withDom(() => {
    const again = extensionsPanelEl({ entries: [], adding: true, browse: { repos: [REPO, OTHER] }, browseQuery: 'tidepool' });
    assert.equal(byClass(again, 'ext-gh-search-input')[0].value, 'tidepool');
    assert.deepEqual(shownNames(again), ['cost-guard']);
    assert.equal(byClass(again, 'ext-gh-search-meta')[0].textContent, '1 of 2');
    const typed = [];
    const refreshing = extensionsPanelEl({
      entries: [], adding: true, browse: { loading: true, repos: [REPO] }, browseQuery: 'x', onBrowseQuery: (q) => typed.push(q),
    });
    const box = byClass(refreshing, 'ext-gh-search-input')[0];
    assert.equal(box.value, 'x');
    box.value = 'xy';
    box.fire('input');
    assert.deepEqual(typed, ['xy'], 'typing while Refresh is in flight is kept for the next remount');
    assert.equal(byClass(refreshing, 'ext-gh-no-match').length, 0, 'no verdict on skeletons');
    assert.equal(byClass(extensionsPanelEl({ entries: [], adding: true, browse: { repos: [] } }), 'ext-gh-search-input').length, 0);
  });
});

test('focusedFieldState and restoreFocusedField put the caret back after a remount', () => {
  const field = (key) => {
    const f = { dataset: { refocus: key }, selectionStart: 2, selectionEnd: 4, focused: null, range: null };
    f.focus = (opts) => { f.focused = opts; };
    f.setSelectionRange = (a, b) => { f.range = [a, b]; };
    return f;
  };
  const before = field('gh-search');
  const host = { contains: (n) => n === before };
  assert.deepEqual(focusedFieldState(host, { activeElement: before }), { key: 'gh-search', start: 2, end: 4 });
  assert.equal(focusedFieldState(host, { activeElement: { dataset: {} } }), null, 'outside the host');
  assert.equal(focusedFieldState({ contains: () => true }, { activeElement: { dataset: {} } }), null, 'not a refocus field');
  const after = field('gh-search');
  const remounted = { querySelector: (sel) => (sel === '[data-refocus="gh-search"]' ? after : null) };
  restoreFocusedField(remounted, { key: 'gh-search', start: 2, end: 4 });
  assert.deepEqual(after.focused, { preventScroll: true });
  assert.deepEqual(after.range, [2, 4]);
  restoreFocusedField(remounted, { key: 'url' });
  restoreFocusedField(remounted, null);
});

test('normalizeRepoUrl and updatedAgoText', () => {
  for (const u of ['https://github.com/A/b.git', 'git@github.com:a/B.git', 'ssh://git@github.com/a/b', 'https://github.com/a/b/']) {
    assert.equal(normalizeRepoUrl(u), 'https://github.com/a/b');
  }
  const now = Date.parse('2026-10-08T00:00:00Z');
  assert.equal(updatedAgoText('2026-10-05T00:00:00Z', now), 'Updated 3 days ago');
  assert.equal(updatedAgoText('2026-10-07T23:00:00Z', now), 'Updated 1 hour ago');
  assert.equal(updatedAgoText('nope', now), '');
});

test('a setting row carries data-ext/data-key and NO data-id — the collision guard', () => {
  withDom(() => {
    for (const row of byClass(extensionSettingRowsEl(WITH_SETTINGS), 'ext-setting-row')) {
      assert.equal(row.dataset.ext, 'notes');
      // settings.js's delegated handler looks a row up by `byId.get(dataset.id)`
      // and bails on a miss. `ext:notes` here would make a toggle-type SETTING
      // flip the EXTENSION's enable flag instead.
      assert.equal(row.dataset.id, undefined);
    }
  });
});

test('every third-party string on a setting row is text, never markup', () => {
  withDom(() => {
    const evil = '<img src=x onerror=alert(1)>';
    const wrap = extensionSettingRowsEl({
      id: 'x', settings: [{ key: 'k', type: 'text', label: evil, help: evil, placeholder: evil }], settingValues: {},
    });
    assert.ok(texts(wrap).includes(evil));
    const input = byClass(wrap, 'ext-setting-input')[0];
    assert.equal(input.placeholder, evil, 'a property assignment, not markup');
    for (const node of walk(wrap)) assert.equal(node._html, null, `${node.className} must not use innerHTML`);
  });
});

test('a value is shown in its own control, and a quarantined extension\'s controls are disabled', () => {
  withDom(() => {
    const live = extensionSettingRowsEl(WITH_SETTINGS);
    const inputs = byClass(live, 'ext-setting-input');
    assert.deepEqual(inputs.map((i) => [i.type, i.value, i.disabled]), [['text', 'https://reg.invalid', false], ['number', '30', false]]);
    assert.equal(byClass(live, 'setting-toggle')[0].getAttribute('aria-checked'), 'true');
    assert.equal(byClass(live, 'setting-toggle')[0].disabled, false);
    // An unset value is an empty field, not the string "undefined".
    assert.equal(byClass(extensionSettingRowsEl({ ...WITH_SETTINGS, settingValues: {} }), 'ext-setting-input')[0].value, '');

    // Quarantined: it is contributing nothing and could not read the value
    // back, so there is nothing to store a choice against. Merely toggled OFF
    // is deliberately NOT disabled — a value is config and persists.
    const dead = extensionSettingRowsEl({ ...WITH_SETTINGS, quarantine: 'store factory threw' });
    assert.deepEqual(byClass(dead, 'ext-setting-input').map((i) => i.disabled), [true, true]);
    assert.equal(byClass(dead, 'setting-toggle')[0].disabled, true);
    const off = extensionSettingRowsEl({ ...WITH_SETTINGS, enabled: false });
    assert.deepEqual(byClass(off, 'ext-setting-input').map((i) => i.disabled), [false, false]);
  });
});

test('a text field commits on change and on Enter, once, and never per keystroke', () => {
  withDom(() => {
    const seen = [];
    const wrap = extensionSettingRowsEl(WITH_SETTINGS, { onSettingChange: (c) => seen.push(c) });
    const [url, poll] = byClass(wrap, 'ext-setting-input');
    // Typing alone writes nothing: a control frame and a config.json write per
    // character is not a thing to ship.
    url.fire('keydown', { key: 'a' });
    assert.deepEqual(seen, []);
    url.value = 'https://other.invalid';
    url.fire('change');
    assert.deepEqual(seen, [{ id: 'notes', key: 'registryUrl', value: 'https://other.invalid' }]);
    // The browser fires `change` for Enter as well, so a re-commit of the same
    // value — and a blur that changed nothing — must not send a second frame.
    url.fire('keydown', { key: 'Enter' });
    url.fire('change');
    assert.equal(seen.length, 1);
    poll.value = '';
    poll.fire('keydown', { key: 'Enter' });
    assert.deepEqual(seen.at(-1), { id: 'notes', key: 'pollMs', value: null }, 'an empty number field clears the value');
    poll.value = '90';
    poll.fire('change');
    assert.deepEqual(seen.at(-1), { id: 'notes', key: 'pollMs', value: 90 });
    byClass(wrap, 'setting-toggle')[0].fire('click');
    assert.deepEqual(seen.at(-1), { id: 'notes', key: 'auto', value: false }, 'the toggle sends the opposite of what it shows');
  });
});

test('a toggle setting moves its own switch, and a second click sends the other value', () => {
  withDom(() => {
    const seen = [];
    const wrap = extensionSettingRowsEl(WITH_SETTINGS, { onSettingChange: (c) => seen.push(c) });
    const toggle = byClass(wrap, 'setting-toggle')[0];
    // These rows are only rebuilt on a remount, and app.js's remount signature
    // excludes settingValues on purpose — so nothing else is coming to redraw
    // this. An input keeps the typed text because the browser holds it; a
    // switch that does not move itself reads as a click that did nothing.
    assert.equal(toggle.getAttribute('aria-checked'), 'true');
    toggle.fire('click');
    assert.equal(toggle.getAttribute('aria-checked'), 'false');
    assert.ok(!/\bon\b/.test(toggle.className));
    toggle.fire('click');
    assert.equal(toggle.getAttribute('aria-checked'), 'true');
    assert.ok(/\bon\b/.test(toggle.className));
    // Captured once, the second click would have re-sent the first's value.
    assert.deepEqual(seen.map((c) => c.value), [false, true]);
  });
});

test('an onWhenUnset toggle draws On while unset and its first click stores false; a stored value wins', () => {
  withDom(() => {
    const def = { key: 'toasts', type: 'toggle', label: 'Toasts', onWhenUnset: true };
    const switchFor = (settingValues, d = def) => {
      const seen = [];
      const wrap = extensionSettingRowsEl({ ...INSTALLED, settings: [d], settingValues }, { onSettingChange: (c) => seen.push(c) });
      return { toggle: byClass(wrap, 'setting-toggle')[0], seen };
    };
    const unset = switchFor({});
    assert.equal(unset.toggle.getAttribute('aria-checked'), 'true');
    unset.toggle.fire('click');
    assert.deepEqual(unset.seen.map((c) => c.value), [false]);
    assert.equal(switchFor({ toasts: false }).toggle.getAttribute('aria-checked'), 'false');
    assert.equal(switchFor({ toasts: true }).toggle.getAttribute('aria-checked'), 'true');
    assert.equal(switchFor({}, { ...def, onWhenUnset: undefined }).toggle.getAttribute('aria-checked'), 'false');
  });
});

test('Needs you draws Toast notifications On while unset and its first click turns them off', () => {
  withDom(() => {
    const seen = [];
    const wrap = extensionSettingRowsEl({ ...INSTALLED, id: 'needsyou', settings: NEEDSYOU_SETTINGS, settingValues: {} }, { onSettingChange: (c) => seen.push(c) });
    const row = byClass(wrap, 'ext-setting-row').find((r) => r.dataset.key === 'toastNotifications');
    const toggle = byClass(row, 'setting-toggle')[0];
    assert.equal(toggle.getAttribute('aria-checked'), 'true');
    toggle.fire('click');
    assert.deepEqual(seen, [{ id: 'needsyou', key: 'toastNotifications', value: false }]);
  });
});

test('a quarantined control sends nothing even if something manages to click it', () => {
  withDom(() => {
    const seen = [];
    const wrap = extensionSettingRowsEl({ ...WITH_SETTINGS, quarantine: 'broken' }, { onSettingChange: (c) => seen.push(c) });
    byClass(wrap, 'setting-toggle')[0].fire('click');
    assert.deepEqual(seen, []);
  });
});

test('a finished update that waits on a restart says so above the detail pane', () => {
  withDom(() => {
    const panel = extensionsPanelEl({
      entries: [], pendingInstall: 'notes', progress: 'Installed notes. Restart Agent Wrangler to finish.',
      canRestart: true,
    });
    assert.ok(texts(panel).includes('Installed notes. Restart Agent Wrangler to finish.'));
  });
});

test('the install field submits a trimmed URL on click and on Enter, and never an empty one', () => {
  withDom(() => {
    const urls = [];
    const panel = extensionsPanelEl({ entries: [], addMode: 'url', onInstall: (u) => urls.push(u) });
    const input = byClass(panel, 'ext-install-url')[0];
    const go = byClass(panel, 'ext-btn-primary')[0];
    go.fire('click');
    input.value = '  ';
    go.fire('click');
    assert.deepEqual(urls, [], 'an empty URL is not sent');
    input.value = '  https://example.invalid/x.git  ';
    go.fire('click');
    let prevented = 0;
    input.fire('keydown', { key: 'Enter', preventDefault: () => { prevented += 1; } });
    input.fire('keydown', { key: 'a', preventDefault: () => { prevented += 1; } });
    assert.deepEqual(urls, ['https://example.invalid/x.git', 'https://example.invalid/x.git']);
    assert.equal(prevented, 1, 'only Enter is intercepted');
  });
});

test('the install button is disabled while an install is running', () => {
  withDom(() => {
    assert.equal(byClass(extensionsPanelEl({ busy: true, addMode: 'url' }), 'ext-btn-primary')[0].disabled, true);
    assert.equal(byClass(extensionsPanelEl({ busy: false, addMode: 'url' }), 'ext-btn-primary')[0].disabled, false);
  });
});

test('the uninstall confirmation promises no data retention and only claims live code when it is live', () => {
  // On and healthy is running RIGHT NOW — the registry is live, so there is no
  // boot snapshot left to consult.
  const live = uninstallBodyText({ ...INSTALLED, enabled: true });
  assert.match(live, /files are removed/);
  assert.match(live, /keeps running until Agent Wrangler restarts/);
  assert.doesNotMatch(live, /reinstalling picks it back up/);
  // Turned off or quarantined: there is no running code for a restart to clear,
  // and saying there is was simply wrong.
  for (const off of [{ enabled: false }, { enabled: true, quarantine: 'bad manifest' }]) {
    const text = uninstallBodyText({ ...INSTALLED, ...off });
    assert.doesNotMatch(text, /keeps running/, JSON.stringify(off));
    assert.match(text, /not running/);
  }
});

test('the consent modal leads with the trust statement, then capabilities, then dependencies', () => {
  withDom(() => {
    const body = consentBodyEl({
      id: 'notes', label: 'Session notes', description: 'Keeps notes.', author: 'A Colleague',
      sha: 'abcdef0123456789', capabilities: ['tasks:read', 'memory:append'],
      dependencies: ['left@1.0.0'], dependencyCount: 12, update: false,
    });
    const all = texts(body);
    assert.ok(all.includes(TRUST_STATEMENT));
    assert.match(TRUST_STATEMENT, /full access to this machine/);
    assert.match(TRUST_STATEMENT, /disclosure, not a sandbox/);
    assert.ok(all.includes('Install Session notes?'));
    // Order is load-bearing: the trust statement comes before any list.
    assert.ok(all.indexOf(TRUST_STATEMENT) < all.indexOf('Capabilities requested'));
    assert.ok(all.indexOf('Capabilities requested') < all.indexOf('Dependencies'));
    assert.ok(all.includes('tasks:read'));
    assert.ok(all.some((t) => /1 direct, plus 11 further packages/.test(t)));
    // `--ignore-scripts` is stated as a mitigation, never as a boundary.
    assert.ok(all.some((t) => /install scripts disabled/.test(t) && /still runs inside Agent Wrangler/.test(t)));
    for (const node of walk(body)) assert.equal(node._html, null);
  });
});

test('install review explains links:read without offering writes', () => {
  withDom(() => {
    const body = consentBodyEl({
      id: 'links-reader', label: 'Links reader', sha: 'abcdef0123456789',
      capabilities: ['links:read'], dependencies: [], update: false,
    });
    const description = 'Read the links attached to session cards, including pull requests.';
    assert.ok(texts(body).includes(`links:read: ${description}`));
    assert.ok([...walk(body)].some((node) => node.title === description));
  });
});

test('board:wasm-worker is named with its risk at install and when an update adds it', () => {
  withDom(() => {
    const line = (all) => all.find((t) => t.startsWith('board:wasm-worker: '));
    const install = texts(consentBodyEl({ id: 'voice', label: 'Voice', sha: 'abcdef0123456789', capabilities: ['board:wasm-worker'], dependencies: [], update: false }));
    assert.ok(install.includes('board:wasm-worker'));
    assert.match(line(install), /Content Security Policy for every page/);
    assert.match(line(install), /eval, new Function/);
    assert.match(line(install), /blob: URLs/);
    assert.match(line(install), /weakens the board's protection against injected script for every extension/);
    const update = texts(consentBodyEl({ id: 'voice', label: 'Voice', update: true, reconsentNeeded: true, sha: 'bbbbbbbbbb', priorSha: 'aaaaaaaaaa', addedCapabilities: ['board:wasm-worker'], removedCapabilities: [] }));
    assert.ok(update.includes('+ board:wasm-worker'));
    assert.equal(line(update), line(install));
  });
});

test('an UPDATE renders capability and dependency DIFFS, not full lists', () => {
  withDom(() => {
    const body = consentBodyEl({
      id: 'notes', label: 'Session notes', update: true, reconsentNeeded: true,
      sha: 'bbbbbbbbbb', priorSha: 'aaaaaaaaaa',
      addedCapabilities: ['sessions:kill'], removedCapabilities: ['memory:read'],
      addedDependencies: ['left@1.0.0'], removedDependencies: ['gone@0.1.0'],
      addedCount: 9, removedCount: 3,
      // Present but irrelevant to an update: the full lists must not be drawn.
      capabilities: ['tasks:read', 'sessions:kill'], dependencies: ['left@1.0.0', 'deep@2.0.0'],
    });
    const all = texts(body);
    assert.ok(all.includes('Update Session notes?'));
    assert.ok(all.includes('Capabilities changed'));
    assert.ok(all.includes('+ sessions:kill'));
    assert.ok(all.includes('− memory:read'));
    assert.equal(all.includes('Capabilities requested'), false, 'the full capability list is not drawn for an update');
    assert.ok(all.includes('Dependencies changed'));
    assert.ok(all.includes('+ left@1.0.0'));
    assert.ok(all.includes('− gone@0.1.0'));
    assert.equal(all.includes('deep@2.0.0'), false, 'an unchanged dependency is not drawn');
    // 9 added and 3 removed, 1 of each listed ⇒ 10 transitive entries hidden.
    assert.ok(all.some((t) => /the 10 not listed are transitive/.test(t)));
    assert.ok(all.includes('aaaaaaaa') && all.includes('bbbbbbbb'), 'both commits are named');
    // A widened update re-makes the consent, so the trust statement returns.
    assert.ok(all.some((t) => /full access to this machine/.test(t)));
  });
});

test('an update that widens nothing says so rather than showing an empty diff', () => {
  withDom(() => {
    const all = texts(consentBodyEl({ id: 'x', label: 'X', update: true, reconsentNeeded: false, addedCapabilities: [], removedCapabilities: [], addedCount: 0, removedCount: 0 }));
    assert.ok(all.includes('No new capabilities or dependencies.'));
    assert.equal(all.includes('Capabilities changed'), false);
    assert.equal(all.includes('Dependencies changed'), false);
    assert.equal(all.some((t) => /full access to this machine/.test(t)), false, 'the trust statement is not repeated on a no-new-consent update');
  });
});

test('an update lists the commits it brings in, and says when older ones are cut off', () => {
  withDom(() => {
    const all = texts(consentBodyEl({
      id: 'x', label: 'X', update: true, reconsentNeeded: false,
      commits: [{ sha: 'bbbbbbbb', subject: 'Fix the thing' }, { sha: 'cccccccc', subject: 'Add a tab' }],
    }));
    assert.ok(all.includes('2 new commits'));
    assert.ok(all.includes('bbbbbbbb') && all.some((t) => /Fix the thing/.test(t)));
    const cut = texts(consentBodyEl({ id: 'x', update: true, commits: [{ sha: 'b', subject: 's' }], commitsTruncated: true }));
    assert.ok(cut.includes('1+ new commits'));
    assert.ok(cut.includes('Older commits not shown.'));
  });
});

test('updateStatusText distinguishes behind, current, unreachable and provenance-less', () => {
  assert.match(updateStatusText({ updatable: true, sha: 'a'.repeat(40), remoteSha: 'b'.repeat(40), behind: true }), /newer commit is available \(bbbbbbbb\)/);
  assert.equal(updateStatusText({ updatable: true, sha: 'a'.repeat(40), remoteSha: 'a'.repeat(40), behind: false }), 'Up to date.');
  assert.match(updateStatusText({ updatable: true, error: 'host unreachable' }), /Could not reach the origin: host unreachable/);
  assert.match(updateStatusText({ updatable: false }), /placed here by hand/);
  assert.equal(updateStatusText({ updatable: true, sha: 'a'.repeat(40), remoteSha: 'b'.repeat(40), behind: true, incompatible: 'Two requires a newer Agent Wrangler (needs host API ^2.0.0, this is 1.31.0).' }), 'Two requires a newer Agent Wrangler (needs host API ^2.0.0, this is 1.31.0).');
  assert.equal(updateStatusText(null), '');
});

test('an update offers Update & restart first only where Agent Wrangler can restart itself', () => {
  const update = { update: true };
  assert.deepEqual(consentButtonLabels(update, true), { ok: 'Update & restart', later: 'Update without restarting' });
  assert.deepEqual(consentButtonLabels({ ...update, reconsentNeeded: true }, true), { ok: 'Approve, update & restart', later: 'Update without restarting' });
  assert.deepEqual(consentButtonLabels(update, false), { ok: 'Update', later: null });
  assert.deepEqual(consentButtonLabels({ ...update, reconsentNeeded: true }, false), { ok: 'Approve & update', later: null });
  // An install goes live without a restart, so it never offers one.
  assert.deepEqual(consentButtonLabels({}, true), { ok: 'Install', later: null });
  assert.deepEqual(consentButtonLabels({ reconsentNeeded: true }, true), { ok: 'Approve & install', later: null });
});

test('progress never claims an install happened before consent ran', () => {
  assert.match(progressText('cloning'), /Fetching/);
  assert.match(progressText('resolving'), /manifest and lockfile/);
  for (const phase of ['cloning', 'resolving', 'installing']) {
    assert.doesNotMatch(progressText(phase), /Installed/, phase);
  }
  // A live install is finished; only an update of an already-registered id
  // still waits on a restart, and that is what carries `restartRequired`.
  assert.match(progressText('done', { id: 'notes' }), /Installed notes and live\./);
  assert.match(progressText('done', { id: 'notes' }), /pick up its tools when they next resume/);
  assert.doesNotMatch(progressText('done', { id: 'notes' }), /Restart/);
  assert.match(progressText('done', { id: 'notes', restartRequired: true }), /Installed notes\. Restart Agent Wrangler to finish\./);
  assert.match(progressText('cancelled'), /Nothing was installed/);
  assert.match(progressText('failed', { message: 'no lockfile' }), /Failed: no lockfile/);
  assert.equal(progressText('disclosed'), '', 'the modal speaks for this phase');
});

test('a settled report fades, but anything still awaiting action does not', () => {
  // "Cancelled." and "Failed." describe a moment that has passed — and so now
  // does a finished install, in both paths: the update path's restart affordance
  // rides `pendingInstall`, not this phase, so fading the line loses nothing.
  assert.deepEqual([...TRANSIENT_PROGRESS_PHASES].sort(), ['cancelled', 'done', 'failed']);
  assert.equal(TRANSIENT_PROGRESS_PHASES.has('done'), true);
  assert.equal(updateStatusText({ checking: true }), 'Checking…');
});


// -- declared constraints ---------------------------------------------------
const CONSTRAINED = {
  ...INSTALLED,
  settings: [
    { key: 'pollSeconds', type: 'number', label: 'Poll interval', min: 15, max: 600, step: 15 },
    { key: 'registryUrl', type: 'text', label: 'Registry URL', maxLength: 30, pattern: 'https://.*' },
    { key: 'mode', type: 'select', label: 'Mode', options: [{ value: 'fast', label: 'Fast' }, { value: 'slow', label: 'Slow' }] },
  ],
  settingValues: { mode: 'slow' },
};

test('declared constraints are mirrored onto the native input, and absent when undeclared', () => {
  withDom(() => {
    const [num, text] = byClass(extensionSettingRowsEl(CONSTRAINED), 'ext-setting-input');
    assert.deepEqual([num.attrs.min, num.attrs.max, num.attrs.step], ['15', '600', '15']);
    assert.equal(text.maxLength, 30);
    assert.equal(text.attrs.pattern, 'https://.*');
    // An unconstrained setting's markup is unchanged.
    const [plainText, plainNum] = byClass(extensionSettingRowsEl(WITH_SETTINGS), 'ext-setting-input');
    assert.equal(plainText.attrs.pattern, undefined);
    assert.equal(plainText.maxLength, undefined);
    for (const k of ['min', 'max', 'step']) assert.equal(plainNum.attrs[k], undefined);
  });
});

test('an invalid value is reported and NOT committed, and the corrected one still is', () => {
  withDom(() => {
    const seen = [];
    const wrap = extensionSettingRowsEl(CONSTRAINED, { onSettingChange: (c) => seen.push(c) });
    const num = byClass(wrap, 'ext-setting-input')[0];
    num._valid = false;
    num.validationMessage = 'Please enter a valid value.';
    num.value = '20';
    num.fire('change');
    assert.deepEqual(seen, [], 'nothing is sent for a value the browser refuses');
    assert.equal(byClass(wrap, 'setting-error')[0].textContent, 'Please enter a valid value.');
    // `last` was deliberately not moved by the rejection, so the fix commits
    // rather than looking unchanged.
    num._valid = true;
    num.value = '30';
    num.fire('change');
    assert.deepEqual(seen, [{ id: 'notes', key: 'pollSeconds', value: 30 }]);
    assert.equal(byClass(wrap, 'setting-error')[0].textContent, '', 'a valid commit clears the message');
  });
});

test('a select renders a leading empty option plus the declared ones, and commits on change', () => {
  withDom(() => {
    const seen = [];
    const wrap = extensionSettingRowsEl(CONSTRAINED, { onSettingChange: (c) => seen.push(c) });
    const sel = byClass(wrap, 'ext-setting-input')[2];
    assert.equal(sel.tagName, 'SELECT');
    assert.deepEqual(sel.children.map((o) => [o.value, o.textContent]), [['', ''], ['fast', 'Fast'], ['slow', 'Slow']]);
    assert.equal(sel.value, 'slow');
    sel.value = 'fast';
    sel.fire('change');
    assert.deepEqual(seen, [{ id: 'notes', key: 'mode', value: 'fast' }]);
    // The empty option is the only clearing route a select has.
    sel.value = '';
    sel.fire('change');
    assert.deepEqual(seen.at(-1), { id: 'notes', key: 'mode', value: '' });
  });
});

test('an option label containing markup goes in as text, never innerHTML', () => {
  withDom(() => {
    const evil = '<img src=x onerror=alert(1)>';
    const wrap = extensionSettingRowsEl({
      id: 'x', settingValues: {},
      settings: [{ key: 'mode', type: 'select', label: 'Mode', options: [{ value: 'a', label: evil }] }],
    });
    assert.ok(texts(wrap).includes(evil));
    for (const node of walk(wrap)) assert.equal(node._html, null, `${node.className} must not use innerHTML`);
  });
});

const LIST_ENTRY = {
  id: 'chips', label: 'Chips', enabled: true,
  settings: [
    { key: 'hiddenChips', type: 'list', label: 'Hidden chips', hidden: true },
    { key: 'tags', type: 'list', label: 'Tags', maxItems: 3 },
  ],
  settingValues: { hiddenChips: ['a'], tags: ['x', 'y'] },
};
const listInputs = (wrap) => byClass(wrap, 'ext-setting-input');
const errorText = (wrap) => byClass(wrap, 'setting-error')[0]._text;

test('a hidden def draws no row; a visible list draws one field per item plus an add field', () => {
  withDom(() => {
    const wrap = extensionSettingRowsEl(LIST_ENTRY);
    assert.deepEqual(byClass(wrap, 'ext-setting-row').map((r) => r.dataset.key), ['tags']);
    assert.deepEqual(listInputs(wrap).map((i) => i.value), ['x', 'y', '']);
    assert.equal(byClass(wrap, 'ext-setting-list-remove').length, 2);
  });
});

test('a list editor commits the whole array on add, edit and remove', () => {
  withDom(() => {
    const sent = [];
    const wrap = extensionSettingRowsEl(LIST_ENTRY, { onSettingChange: (c) => sent.push(c.value) });
    const add = listInputs(wrap)[2];
    add.value = '  z  ';
    add.fire('keydown', { key: 'Enter' });
    assert.deepEqual(sent.at(-1), ['x', 'y', 'z']);
    const first = listInputs(wrap)[0];
    first.value = 'w';
    first.fire('change');
    assert.deepEqual(sent.at(-1), ['w', 'y', 'z']);
    byClass(wrap, 'ext-setting-list-remove')[1].fire('click');
    assert.deepEqual(sent.at(-1), ['w', 'z']);
    const blanked = listInputs(wrap)[0];
    blanked.value = ' ';
    blanked.fire('change');
    assert.deepEqual(sent.at(-1), ['z']);
    assert.deepEqual(listInputs(wrap).map((i) => i.value), ['z', '']);
  });
});

test('a list editor refuses duplicates and items past maxItems without committing', () => {
  withDom(() => {
    const sent = [];
    const wrap = extensionSettingRowsEl(
      { ...LIST_ENTRY, settingValues: { tags: ['x', 'y', 'z'] } },
      { onSettingChange: (c) => sent.push(c.value) },
    );
    const add = listInputs(wrap)[3];
    add.value = 'x';
    add.fire('keydown', { key: 'Enter' });
    assert.match(errorText(wrap), /already/);
    add.value = 'q';
    add.fire('keydown', { key: 'Enter' });
    assert.match(errorText(wrap), /At most 3/);
    assert.equal(sent.length, 0);
  });
});

test('a list editor mirrors pattern and maxLength onto every field and refuses an invalid item', () => {
  withDom(() => {
    const sent = [];
    const entry = {
      ...LIST_ENTRY,
      settings: [{ key: 'tags', type: 'list', label: 'Tags', pattern: 'env_\\w+', maxLength: 40 }],
    };
    const wrap = extensionSettingRowsEl(entry, { onSettingChange: (c) => sent.push(c.value) });
    for (const i of listInputs(wrap)) {
      assert.equal(i.attrs.pattern, 'env_\\w+');
      assert.equal(i.maxLength, 40);
    }
    const add = listInputs(wrap)[2];
    add.value = 'nope';
    add._valid = false;
    add.validationMessage = 'Please match the requested format.';
    add.fire('keydown', { key: 'Enter' });
    assert.equal(errorText(wrap), 'Please match the requested format.');
    assert.equal(sent.length, 0);
  });
});

test('a quarantined list editor is disabled', () => {
  withDom(() => {
    const wrap = extensionSettingRowsEl({ ...LIST_ENTRY, quarantine: 'bad' });
    assert.ok(listInputs(wrap).every((i) => i.disabled));
    assert.ok(byClass(wrap, 'ext-btn').every((b) => b.disabled));
  });
});

const WITH_TEXTAREA = {
  id: 'notes', label: 'Session notes', external: true,
  settings: [{ key: 'process', type: 'textarea', label: 'Review process', placeholder: 'Step one\nStep two', maxLength: 500 }],
  settingValues: { process: '1. Gather.\n2. Verify.' },
};

test('a textarea renders a multi-line control, mirrors placeholder and maxLength, and never a pattern', () => {
  withDom(() => {
    const [area] = byClass(extensionSettingRowsEl(WITH_TEXTAREA), 'ext-setting-input');
    assert.equal(area.tagName, 'TEXTAREA');
    assert.equal(area.value, '1. Gather.\n2. Verify.');
    assert.equal(area.placeholder, 'Step one\nStep two');
    assert.equal(area.maxLength, 500);
    assert.equal(area.attrs.pattern, undefined);
    assert.equal(area.type, undefined, 'a textarea has no input type');
  });
});

test('a textarea with a placeholder gets a button that copies the default text', async () => {
  await withDom(async () => {
    let copied;
    Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: (t) => { copied = t; return Promise.resolve(); } } }, configurable: true });
    const wrap = extensionSettingRowsEl({ ...WITH_TEXTAREA, settingValues: {} });
    const [btn] = byClass(wrap, 'ext-setting-copy');
    btn.fire('click');
    assert.equal(copied, 'Step one\nStep two');
    assert.equal(btn.hidden, false, 'shown while blank');
    const filled = byClass(extensionSettingRowsEl(WITH_TEXTAREA), 'ext-setting-copy')[0];
    assert.equal(filled.hidden, true, 'hidden once there is text');
    assert.equal(byClass(extensionSettingRowsEl({ ...WITH_TEXTAREA, settings: [{ key: 'p', type: 'textarea', label: 'P' }] }), 'ext-setting-copy').length, 0);
  });
});

test('Enter in a textarea is a newline: it neither commits nor is swallowed; blur commits the text verbatim', () => {
  withDom(() => {
    const seen = [];
    const wrap = extensionSettingRowsEl(WITH_TEXTAREA, { onSettingChange: (c) => seen.push(c) });
    const [area] = byClass(wrap, 'ext-setting-input');
    let prevented = 0;
    area.value = '1. Gather.\n2. Verify.\n';
    area.fire('keydown', { key: 'Enter', preventDefault: () => { prevented += 1; } });
    assert.deepEqual(seen, []);
    assert.equal(prevented, 0, 'the newline must reach the textarea');
    area.value = '  1. Gather.\n\n2. Verify.\n';
    area.fire('change');
    assert.deepEqual(seen, [{ id: 'notes', key: 'process', value: '  1. Gather.\n\n2. Verify.\n' }], 'not trimmed');
  });
});

test('a remount first blurs a focused field inside the pane, so a blur-committed edit is not lost', () => {
  const calls = [];
  const area = { blur: () => calls.push('blur') };
  const modal = { contains: (n) => n === area };
  commitFocusedField(modal, { activeElement: area });
  assert.deepEqual(calls, ['blur']);
  const outside = { blur: () => calls.push('outside') };
  commitFocusedField(modal, { activeElement: outside });
  commitFocusedField(modal, { activeElement: null });
  assert.deepEqual(calls, ['blur'], 'focus outside the pane is left alone');
});

test('a textarea with no declared maxLength still gets the server\'s cap natively', () => {
  assert.equal(MAX_TEXTAREA_LENGTH, SERVER_MAX_TEXTAREA_LENGTH, 'the browser mirror must match the server enforcement');
  withDom(() => {
    const entry = { id: 'x', settingValues: {}, settings: [{ key: 'process', type: 'textarea', label: 'Process' }] };
    const [area] = byClass(extensionSettingRowsEl(entry), 'ext-setting-input');
    assert.equal(area.maxLength, MAX_TEXTAREA_LENGTH);
  });
});

test('an extension installed from git has an Auto-update switch, off by default, that asks to change', () => {
  withDom(() => {
    const asked = [];
    const panel = showing(EXT1, { onAutoUpdate: (e, on) => asked.push([e.id, on]) });
    const row = byClass(panel, 'ext-auto-update')[0];
    assert.ok(row);
    assert.equal(row.dataset.id, undefined, 'no data-id, so settings.js\'s delegated flip cannot reach it');
    assert.ok(texts(row).includes('Auto-update'));
    const toggle = byClass(row, 'setting-toggle')[0];
    assert.equal(toggle.getAttribute('aria-checked'), 'false');
    toggle.fire('click');
    assert.deepEqual(asked, [['ext1', true]]);
    assert.equal(toggle.getAttribute('aria-checked'), 'false', 'it moves when the graph says so, not on the click');
    const on = byClass(showing({ ...EXT1, autoUpdate: true }, { onAutoUpdate: (e, v) => asked.push([e.id, v]) }), 'ext-auto-update')[0];
    byClass(on, 'setting-toggle')[0].fire('click');
    assert.deepEqual(asked.at(-1), ['ext1', false]);
  });
});

test('builtin, hand-placed and just-uninstalled extensions have no Auto-update switch', () => {
  withDom(() => {
    assert.equal(byClass(showing(BUILTIN_A), 'ext-auto-update').length, 0);
    assert.equal(byClass(showing({ ...EXT1, origin: '', sha: '' }), 'ext-auto-update').length, 0);
    assert.equal(byClass(showing(EXT1, { pendingRemoval: ['ext1'] }), 'ext-auto-update').length, 0);
  });
});

test('the auto-update warning names who can push code and that nobody reviews it', () => {
  assert.match(AUTO_UPDATE_WARNING, /by its owner, or by anyone who gains control of it/);
  assert.match(AUTO_UPDATE_WARNING, /without you reviewing the code/);
  assert.match(AUTO_UPDATE_WARNING, /asks for no new capabilities/);
});

test('an update auto-update left for the human keeps its button and says why', () => {
  withDom(() => {
    const status = { ...BEHIND, autoUpdateBlocked: 'it now asks for sessions:kill, which needs your consent' };
    assert.equal(updateStatusText(status), 'A newer commit is available (bbbbbbbb). Not updated automatically: it now asks for sessions:kill, which needs your consent.');
    assert.equal(byClass(extensionsPanelEl({ entries: [EXT1], statuses: { ext1: status } }), 'ext-btn-square').length, 1);
  });
});


test('URL installs accept an optional exact ref', () => {
  withDom(() => {
    const calls = [];
    const panel = extensionsPanelEl({ entries: [], addMode: 'url', onInstall: (...args) => calls.push(args) });
    byClass(panel, 'ext-install-url')[0].value = 'https://example.com/ext.git';
    byClass(panel, 'ext-install-ref')[0].value = ' v1.2.3 ';
    byClass(panel, 'ext-btn-primary')[0].fire('click');
    assert.deepEqual(calls, [['https://example.com/ext.git', 'v1.2.3']]);
  });
});

test('downgrade consent says explicitly which commit is being replaced', () => {
  withDom(() => {
    const payload = { id: 'notes', update: true, downgrade: true, previousSha: 'b'.repeat(40), sha: 'a'.repeat(40) };
    assert.ok(texts(consentBodyEl(payload)).some((t) => /downgrade/i.test(t) && t.includes('bbbbbbbb') && t.includes('aaaaaaaa')));
    assert.match(consentButtonLabels(payload, false).ok, /downgrade/i);
    assert.match(consentButtonLabels(payload, true).later, /downgrade/i);
  });
});


test('the Source panel shows both full receipt SHAs even when they match', () => {
  withDom(() => {
    const sha = 'a'.repeat(40);
    const panel = showing({ ...INSTALLED, runningSha: sha, installedSha: sha });
    const all = texts(detailOf(panel));
    assert.ok(all.includes('Running'));
    assert.ok(all.includes('Installed'));
    assert.equal(all.filter((value) => value === sha).length, 2);
  });
});


test('a pin reports why automatic updates are blocked without waiting for a remote check', () => {
  withDom(() => {
    const reason = 'Pinned to v1. Install without an exact ref to resume automatic updates.';
    const panel = showing({ ...INSTALLED, pinnedRef: 'v1', autoUpdate: true, autoUpdateBlocked: reason });
    assert.ok(texts(detailOf(panel)).includes(reason));
  });
});

test('installs off: install, update, uninstall and auto-update are disabled; the enable switch is not', () => {
  withDom(() => {
    const withSettings = { ...EXT1, origin: INSTALLED.origin, settings: [{ key: 'pollMs', type: 'number', label: 'Poll' }] };
    const panel = extensionsPanelEl({ entries: [withSettings], statuses: { ext1: BEHIND }, selectedId: 'ext1', installsOff: true });
    assert.ok(texts(panel).includes(INSTALLS_OFF_NOTE), 'the panel says installs are off');
    const [update] = byClass(panel, 'ext-btn-square');
    assert.equal(update.disabled, true);
    const all = byClass(panel, 'ext-btn').find((b) => b._text === 'Update all');
    assert.equal(all.disabled, true);
    const uninstall = byClass(panel, 'ext-btn-danger')[0];
    assert.equal(uninstall.disabled, true);
    const toggles = byClass(panel, 'setting-toggle');
    assert.equal(toggles.find((t) => t.attrs['aria-label'] === 'Auto-update One').disabled, true);
    assert.equal(toggles.find((t) => t.attrs['aria-label'] === 'One').disabled, false, 'the enable switch still works');

    const adding = extensionsPanelEl({ entries: [], adding: true, addMode: 'url', installsOff: true });
    const install = byClass(adding, 'ext-btn-primary').find((b) => b._text === 'Install…');
    assert.equal(install.disabled, true);
  });
});

test('installs on (the default): install, update and uninstall stay enabled', () => {
  withDom(() => {
    const panel = extensionsPanelEl({ entries: [EXT1], statuses: { ext1: BEHIND }, selectedId: 'ext1' });
    assert.ok(!texts(panel).includes(INSTALLS_OFF_NOTE));
    assert.equal(byClass(panel, 'ext-btn-square')[0].disabled, false);
    assert.equal(byClass(panel, 'ext-btn-danger')[0].disabled, false);
    const adding = extensionsPanelEl({ entries: [], adding: true, addMode: 'url' });
    assert.equal(byClass(adding, 'ext-btn-primary').find((b) => b._text === 'Install…').disabled, false);
  });
});

test('install and update consent show dependency warnings as text', () => {
  withDom(() => {
    for (const update of [false, true]) {
      const warning = 'This extension bundles zod; use host.schema.z.';
      const body = consentBodyEl({ id: 'x', update, warnings: [warning] });
      assert.ok(texts(body).includes(warning));
    }
  });
});

test('the consent tracker asks for a disclosure this tab has not shown, and closes one settled elsewhere', () => {
  const t = 'a'.repeat(16);
  const fresh = createConsentTracker();
  assert.equal(fresh.progress({ phase: 'disclosed', tempId: t }), 'query', 'the reply went to a socket that dropped');
  fresh.opened('b'.repeat(16));
  assert.equal(fresh.progress({ phase: 'disclosed', tempId: t }), 'query', 'a newer attempt replaces a stale dialog');
  fresh.opened(t);
  assert.equal(fresh.progress({ phase: 'disclosed', tempId: t }), null, 'already showing it');
  for (const phase of ['installing', 'cancelled', 'failed', 'done']) {
    const tr = createConsentTracker();
    tr.opened(t);
    assert.equal(tr.progress({ phase, tempId: t }), 'close', phase);
    assert.equal(createConsentTracker().progress({ phase, tempId: t }), null, phase);
  }
  assert.equal(fresh.progress({ phase: 'cloning' }), null, 'no attempt named');
});

test('a disclosure arriving after its attempt was settled is never shown again', () => {
  const t = 'a'.repeat(16);
  for (const phase of ['cancelled', 'installing']) {
    // query, then the decision on the same socket: the decision's progress
    // broadcast overtakes the query's result.
    const tr = createConsentTracker();
    tr.opened(t);
    assert.equal(tr.progress({ phase, tempId: t }), 'close');
    tr.retire(t);
    assert.equal(tr.accepts(t), false, `late disclosure after ${phase}`);
    assert.equal(tr.progress({ phase: 'disclosed', tempId: t }), null);
  }
  const unseen = createConsentTracker();
  unseen.progress({ phase: 'cancelled', tempId: t });
  assert.equal(unseen.accepts(t), false, 'settled before this tab ever showed it');
  const answered = createConsentTracker();
  answered.opened(t);
  answered.retire(t);
  assert.equal(answered.accepts(t), false, 'answered here');
  assert.equal(answered.accepts('b'.repeat(16)), true, 'a new attempt is still offered');
});

test('an answer is only submitted until the server confirms it, and a reconnect offers an undelivered one again', () => {
  const t = 'a'.repeat(16);
  const unsent = createConsentTracker();
  unsent.opened(t);
  unsent.answered(t, false);
  assert.equal(unsent.open, '');
  assert.equal(unsent.accepts(t), true, 'the socket was down: nothing was decided, so the attempt is still offered');
  const sent = createConsentTracker();
  sent.opened(t);
  sent.answered(t, true);
  assert.equal(sent.accepts(t), false, 'same connection: the answer is ahead of any late disclosure');
  assert.equal(sent.progress({ phase: 'disclosed', tempId: t }), 'query', 'a broadcast cannot settle it either way, so asking is harmless');
  sent.reconnected();
  assert.equal(sent.accepts(t), true, 'delivery is uncertain after a drop; the server decides by offering it or not');
  sent.progress({ phase: 'cancelled', tempId: t });
  sent.reconnected();
  assert.equal(sent.accepts(t), false, 'a confirmed decision survives reconnects');
});

test('"nothing pending" closes only the modal that was open when the query was sent', () => {
  const t = 'a'.repeat(16);
  const n = 'b'.repeat(16);
  const tr = createConsentTracker();
  tr.opened(t);
  assert.equal(tr.nothingPending(t), 'close', 'answered in another tab, or the server restarted, while this one was away');
  tr.opened(n);
  assert.equal(tr.nothingPending(t), null, 'a newer attempt opened after the query went out');
  assert.equal(tr.nothingPending(''), null, 'nothing was open');
});

// openExtConsent is the board's only consent dialog, so it is run from app.js's
// own source against stand-in elements: the dedupe and teardown are what keep a
// re-offered disclosure from stacking listeners and answering twice.
test('the consent modal is one dialog per attempt: a repeat is ignored, a new attempt replaces it unanswered', async () => {
  const { readFileSync } = await import('node:fs');
  const vm = await import('node:vm');
  const source = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function openExtConsent(');
  const fn = source.slice(start, source.indexOf('\n}\n', start) + 3);
  const element = () => {
    const listeners = new Map();
    const classes = new Set();
    return {
      textContent: '',
      classList: { add: (c) => classes.add(c), remove: (c) => classes.delete(c), toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)), contains: (c) => classes.has(c) },
      addEventListener(ev, f) { if (!listeners.has(ev)) listeners.set(ev, new Set()); listeners.get(ev).add(f); },
      removeEventListener(ev, f) { listeners.get(ev)?.delete(f); },
      fire(ev, e = {}) { for (const f of [...(listeners.get(ev) || [])]) f(e); },
      append() {},
      focus() {},
    };
  };
  const els = Object.fromEntries(['ext-consent-modal', 'ext-consent-body', 'ext-consent-title', 'ext-consent-ok', 'ext-consent-later', 'ext-consent-cancel'].map((id) => [id, element()]));
  const sent = [];
  let rendered = 0;
  const extConsent = createConsentTracker();
  const sandbox = {
    extConsent,
    document: { getElementById: (id) => els[id] },
    consentBodyEl: () => { rendered += 1; return {}; },
    consentButtonLabels: () => ({ ok: 'Approve', later: '' }),
    progressText: () => '',
    remountExtensions() {},
    send: (frame) => sent.push(JSON.parse(JSON.stringify(frame))),
    canRestartServer: false,
  };
  vm.runInNewContext(`let extInstallBusy = false, extInstallPhase = '', extInstallProgress = '', extRestartOnDone = false;
    let closeExtConsent = null;
    ${fn}
    globalThis.api = { open: openExtConsent, close: () => closeExtConsent?.(), openFor: () => extConsent.open, busy: () => extInstallBusy };`, sandbox);
  const { api } = sandbox;
  const modal = els['ext-consent-modal'];
  const a = 'a'.repeat(16);
  const b = 'b'.repeat(16);
  api.open({ tempId: a, capabilities: [] });
  api.open({ tempId: a, capabilities: [] });
  assert.equal(rendered, 1, 'a repeat of the open attempt leaves its dialog as it is');
  assert.equal(api.busy(), true, 'a recovered dialog marks the install busy');
  els['ext-consent-ok'].fire('click');
  assert.deepEqual(sent, [{ type: 'ext-consent', tempId: a, approve: true }], 'answered once, however often it was offered');
  assert.equal(modal.classList.contains('hidden'), true);
  assert.equal(api.openFor(), '');

  api.open({ tempId: a, capabilities: [] });
  assert.equal(modal.classList.contains('hidden'), true, 'a late disclosure of an answered attempt stays closed');
  sent.length = 0;
  const c = 'c'.repeat(16);
  api.open({ tempId: c, capabilities: [] });
  api.open({ tempId: b, capabilities: [] });
  assert.deepEqual(sent, [], 'the stale dialog is closed without answering');
  assert.equal(api.openFor(), b);
  els['ext-consent-cancel'].fire('click');
  assert.deepEqual(sent, [{ type: 'ext-consent', tempId: b, approve: false }]);

  sent.length = 0;
  const d = 'd'.repeat(16);
  api.open({ tempId: d, capabilities: [] });
  api.close();
  assert.equal(modal.classList.contains('hidden'), true, 'answered in another tab');
  assert.equal(api.openFor(), '');
  els['ext-consent-ok'].fire('click');
  assert.deepEqual(sent, [], 'its buttons no longer answer');

  const e = 'e'.repeat(16);
  sandbox.send = () => false;
  api.open({ tempId: e, capabilities: [] });
  els['ext-consent-ok'].fire('click');
  assert.equal(modal.classList.contains('hidden'), true);
  sandbox.send = (frame) => sent.push(JSON.parse(JSON.stringify(frame)));
  api.open({ tempId: e, capabilities: [] });
  assert.equal(api.openFor(), e, 'an answer that never left reopens when the server offers it again');
  els['ext-consent-ok'].fire('click');
  assert.deepEqual(sent, [{ type: 'ext-consent', tempId: e, approve: true }]);
  api.open({ tempId: e, capabilities: [] });
  assert.equal(modal.classList.contains('hidden'), true, 'submitted on this connection: a late disclosure stays closed');
  extConsent.reconnected();
  api.open({ tempId: e, capabilities: [] });
  assert.equal(api.openFor(), e, 'after a drop the delivery is uncertain, so the server offering it again reopens it');
});

// queryExtInstallPending is run from app.js's source with a stand-in deck whose
// answer the test controls, to check what an authoritative "nothing pending"
// does to this tab's install state.
test('a pending query that finds nothing running clears an install this tab was still waiting on', async () => {
  const { readFileSync } = await import('node:fs');
  const vm = await import('node:vm');
  const source = readFileSync(new URL('./app.js', import.meta.url), 'utf8');
  const start = source.indexOf('function queryExtInstallPending(');
  const fn = source.slice(start, source.indexOf('\n}\n', start) + 3);
  const run = (state, { answer, startAnotherInstall = false, openModal = '' }) => {
    let resolve;
    const extConsent = createConsentTracker();
    if (openModal) extConsent.opened(openModal);
    const sandbox = {
      extConsent,
      TRANSIENT_PROGRESS_PHASES,
      toActionCall: (frame) => ({ action: 'admin.ext-install-pending', frame }),
      deck: { canSend: () => true, act: () => new Promise((r) => { resolve = r; }) },
      openExtConsent() {},
      remountExtensions() {},
    };
    vm.runInNewContext(`let extInstallBusy = ${state.busy}, extInstallPhase = ${JSON.stringify(state.phase)}, extInstallProgress = 'x', extInstallGen = 0;
      let closeExtConsent = ${openModal ? `() => { extConsent.retire(${JSON.stringify(openModal)}); closeExtConsent = null; }` : 'null'};
      ${fn}
      globalThis.api = { query: queryExtInstallPending, begin: () => { extInstallGen += 1; extInstallBusy = true; extInstallPhase = 'cloning'; }, state: () => ({ busy: extInstallBusy, phase: extInstallPhase, open: extConsent.open }) };`, sandbox);
    sandbox.api.query();
    if (startAnotherInstall) sandbox.api.begin();
    resolve({ ok: true, data: answer });
    return new Promise((r) => setImmediate(() => r(JSON.parse(JSON.stringify(sandbox.api.state())))));
  };
  const none = { type: 'ext-install-pending', tempId: null, running: false };
  const running = { type: 'ext-install-pending', tempId: null, running: true };
  assert.deepEqual(await run({ busy: true, phase: 'cloning' }, { answer: none }), { busy: false, phase: '', open: '' },
    'its disclosure was missed and another tab finished the install while this one was away');
  assert.deepEqual(await run({ busy: true, phase: 'cloning' }, { answer: running }), { busy: true, phase: 'cloning', open: '' },
    'the clone is still running');
  assert.deepEqual(await run({ busy: true, phase: 'cloning' }, { answer: none, startAnotherInstall: true }), { busy: true, phase: 'cloning', open: '' },
    'an answer from before this tab started a new install cannot clear it');
  const t = 'a'.repeat(16);
  assert.deepEqual(await run({ busy: true, phase: 'disclosed' }, { answer: none, openModal: t }), { busy: false, phase: '', open: '' },
    'answered in another tab while this one was away');
  assert.deepEqual(await run({ busy: true, phase: 'disclosed' }, { answer: running, openModal: t }), { busy: true, phase: 'disclosed', open: '' },
    'approved elsewhere and still installing: the dialog goes, the wait stays');
});
