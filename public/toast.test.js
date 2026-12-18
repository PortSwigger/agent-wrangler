import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createToasts, MAX_TOASTS, SEVERITY_MS, COLLAPSED_KEY, OLDEST_KEY } from './toast.js';
import { fakeWorld } from './test-fixtures/toast-world.js';

const stackOf = (doc) => doc.body.children.find((c) => c.attrs.popover === 'manual');
const listOf = (doc) => stackOf(doc)?.children.find((c) => c.classList.contains('toast-list'));
const textOf = (card) => card.children.find((c) => c.className === 'toast-text').textContent;
const shown = (doc) => (listOf(doc)?.children || []).filter((c) => c.classList.contains('toast')).map(textOf);
const part = (el, cls) => {
  for (const c of el.children) {
    if (c.className.split(' ').includes(cls)) return c;
    const inner = part(c, cls);
    if (inner) return inner;
  }
  return undefined;
};
const headOf = (doc) => part(stackOf(doc), 'toast-head');
const actionsOf = (el) => part(el, 'toast-actions').children;

test('notices use theme surface and text with a theme-derived top stripe and countdown track', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  const rule = (selector) => css.slice(css.indexOf(`${selector} {`)).match(/^[^{]+\{([^}]*)\}/)[1];
  const toast = rule('.toast');
  assert.match(toast, /background: var\(--surface\);/);
  assert.match(toast, /color: var\(--fg\);/);
  assert.doesNotMatch(toast, /border-left:/);
  assert.match(toast, /--toast-accent: var\(--accent\);/);
  for (const [severity, token] of [['success', 'green'], ['warning', 'warn'], ['error', 'red']]) {
    assert.equal(rule(`.toast-${severity}`).trim(), `--toast-accent: var(--${token});`);
  }
  assert.match(rule('.toast-progress'), /background: var\(--toast-accent\);/);
  for (const selector of ['.toast::before', '.toast-progress']) {
    assert.match(rule(selector), /top: 0; height: 4px; width: 100%;/);
    assert.doesNotMatch(rule(selector), /bottom:/);
  }
  assert.match(rule('.toast::before'), /background: var\(--toast-accent\);/);
  assert.match(rule('.toast:has(.toast-progress)::before'), /background: color-mix\(in srgb, var\(--toast-accent\) 30%, var\(--surface\)\);/);
  assert.match(css, /#toast:hover \.toast-progress, #toast:has\(:focus-visible\) \.toast-progress \{ animation-play-state: paused; \}/);
  for (const selector of ['.toast-action', '.toast-close']) assert.match(rule(selector), /color: inherit;/);
  assert.doesNotMatch(css, /--toast-(?:bg|fg)/);
});

test('shadow gutters preserve card offsets and the usable content height', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  const stack = css.slice(css.indexOf('#toast {')).match(/^[^{]+\{([^}]*)\}/)[1];
  assert.match(stack, /box-sizing: content-box;/);
  assert.match(stack, /padding: 12px 12px 24px;/);
  assert.match(stack, /inset: calc\(var\(--toast-top\) - 12px\) 0 auto auto;/);
  assert.match(stack, /max-height: calc\(100dvh - var\(--toast-top\) - var\(--toast-bottom\)\);/);
  assert.match(stack, /max-width: min\(560px, calc\(100vw - 24px\)\);/);
  assert.match(css, /#toast\[data-position="bottom-right"\] \{ top: auto; bottom: calc\(var\(--toast-bottom\) - 24px\); \}/);
});

test('shadow padding passes pointer input through while cards and Clear all remain interactive', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  const rule = (selector) => css.slice(css.indexOf(`${selector} {`)).match(/^[^{]+\{([^}]*)\}/)[1];
  assert.match(rule('#toast'), /pointer-events: none;/);
  for (const selector of ['.toast', '.toast-head', '.toast-count']) assert.match(rule(selector), /pointer-events: auto;/);
});

test('Clear all has a separate fixed row outside the scrolling card list', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  const rule = (selector) => css.slice(css.indexOf(`${selector} {`)).match(/^[^{]+\{([^}]*)\}/)[1];
  assert.match(rule('#toast'), /overflow: visible;/);
  assert.match(rule('.toast-list'), /overflow-y: auto;/);
  assert.match(rule('.toast-list'), /min-height: 0;/);
  assert.match(rule('.toast-list'), /padding: 12px 12px 24px; margin: -12px -12px -24px;/);
  assert.match(rule('#toast'), /gap: 8px;/);
  assert.doesNotMatch(rule('.toast-head'), /position: sticky;/);
  assert.match(rule('.toast-head'), /flex-shrink: 0;/);
  for (const position of ['top-right', 'bottom-right']) {
    const { doc, toasts } = fakeWorld({ position });
    toasts.show('First', 'error');
    toasts.showPersistent('request', { title: 'Second', actions: [], onDismiss() {} });
    const stack = stackOf(doc);
    const list = part(stack, 'toast-list');
    const head = part(stack, 'toast-head');
    const clear = part(head, 'toast-clear');
    assert.equal(clear.hidden, false);
    assert.equal(list.children.length, 2);
    const count = part(stack, 'toast-count');
    assert.deepEqual(stack.children, position === 'top-right' ? [head, list, count] : [count, list, head]);
    list.scrollTop = 100;
    assert.equal(clear.parentNode, head);
    clear.click();
    assert.equal(toasts.count(), 0);
  }
});

test('overflowing lists contain their shadow gutters inside the allocated rows', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  const rule = css.match(/\.toast-list\[data-overflow="true"\] \{([^}]*)\}/)?.[1];
  assert.ok(rule, 'overflow needs a bounded scrollport');
  assert.match(rule, /margin-top: 0;/);
  assert.match(rule, /margin-bottom: 0;/);
  for (const position of ['top-right', 'bottom-right']) {
    const { doc, toasts } = fakeWorld({ position });
    toasts.showPersistent('first', { title: 'First', actions: [] });
    const list = listOf(doc);
    Object.defineProperty(list, 'clientHeight', { get: () => 300 });
    Object.defineProperty(list, 'scrollHeight', { get: () => toasts.count() * 60 });
    for (let i = 1; i < 16; i++) toasts.showPersistent(String(i), { title: `Card ${i}`, actions: [] });
    assert.equal(list.attrs['data-overflow'], 'true', position);
    for (let i = 1; i < 16; i++) toasts.dismissPersistent(String(i));
    assert.equal(list.attrs['data-overflow'], 'false', 'short stacks recover their full shadow gutters');
  }
});

test('modal control rows leave overflowing stacks anchored to the viewport', () => {
  for (const position of ['top-right', 'bottom-right']) {
    for (const kind of ['settings', 'modal-card', 'file-viewer', 'terminal']) {
      const { doc, clock } = fakeWorld();
      doc.documentElement = {};
      doc.defaultView = { innerWidth: 1120, innerHeight: 640, MutationObserver: class { observe() {} } };
      const native = kind === 'terminal';
      const modal = doc.createElement(native ? 'dialog' : 'div');
      modal.open = native;
      doc.body.append(modal);
      const row = doc.createElement('div');
      const footer = kind === 'settings' || kind === 'modal-card';
      row.closest = (selector) => selector === 'dialog' ? (native ? modal : null) : modal;
      row.matches = (selector) => footer && selector.includes('.modal-actions');
      row.getBoundingClientRect = () => footer
        ? { left: 100, right: 1020, top: 513, bottom: 539, width: 920, height: 26 }
        : { left: 100, right: 1020, top: 80, bottom: 112, width: 920, height: 32 };
      const rowSelector = footer ? '.modal-actions' : native ? '.terminal-dialog-head' : '.file-head';
      doc.querySelectorAll = (selector) => selector === 'dialog:modal'
        ? (native ? [modal] : []) : selector.includes(rowSelector) ? [row] : [];
      const toasts = createToasts({ document: doc, position, ...clock });
      toasts.showPersistent('first', { title: 'First', actions: [] });
      const stack = native ? modal.children[0] : stackOf(doc);
      const list = part(stack, 'toast-list');
      list.clientHeight = 300;
      Object.defineProperty(list, 'scrollHeight', { get: () => toasts.count() * 60 });
      for (let i = 1; i < 16; i++) toasts.showPersistent(String(i), { title: `Card ${i}`, actions: [] });
      assert.equal(stack.style['--toast-top'], '12px', kind);
      assert.equal(stack.style['--toast-bottom'], '12px', kind);
      assert.equal(list.attrs['data-overflow'], 'true', `${kind}: scrollport must stay within the reserved area`);
    }
  }
});

test('opening and closing native dialogs preserves corner offsets in both positions', () => {
  for (const position of ['top-right', 'bottom-right']) {
    const { doc, clock } = fakeWorld();
    let observe;
    doc.documentElement = {};
    doc.defaultView = { innerWidth: 1000, innerHeight: 800, MutationObserver: class { constructor(fn) { observe = fn; } observe() {} } };
    const dialog = doc.createElement('dialog');
    dialog.tagName = 'DIALOG';
    dialog.matches = (selector) => selector === ':modal' && dialog.open;
    doc.body.append(dialog);
    const head = doc.createElement('header');
    head.closest = (selector) => selector === 'dialog' ? dialog : null;
    head.getBoundingClientRect = () => ({ left: 400, right: 1000, top: 0, bottom: 72, width: 600, height: 72 });
    doc.querySelectorAll = (selector) => selector === 'dialog:modal' ? [] : [head];
    const toasts = createToasts({ document: doc, position, ...clock });
    toasts.show('Visible', 'error');
    const stack = stackOf(doc);
    dialog.open = true;
    observe([{ type: 'attributes', attributeName: 'open', target: dialog }]);
    assert.equal(stack.style['--toast-top'], '12px');
    assert.equal(stack.parentNode, dialog);
    dialog.open = false;
    observe([{ type: 'attributes', attributeName: 'open', target: dialog }]);
    assert.equal(stack.parentNode, doc.body);
    assert.equal(stack.style['--toast-top'], '12px');
    assert.equal(stack.style['--toast-bottom'], '12px');
  }
});

test('every timed toast has a countdown stripe and untimed notices have a solid stripe', () => {
  const { doc, toasts } = fakeWorld();
  const latest = () => listOf(doc).children.filter((c) => c.classList.contains('toast')).at(-1);
  for (const severity of ['success', 'info', 'warning', 'error']) {
    toasts.show(severity, severity);
    const bar = part(latest(), 'toast-progress');
    if (severity === 'error') assert.equal(bar, undefined);
    else assert.equal(bar.style.animationDuration, `${SEVERITY_MS[severity]}ms`);
  }
  toasts.show('Timed error', 'error', { duration: 15000 });
  assert.equal(part(latest(), 'toast-progress').style.animationDuration, '15000ms');
  toasts.show('Untimed action', 'info', { duration: Infinity, actions: [{ label: 'Act', onClick() {} }] });
  assert.equal(part(latest(), 'toast-progress'), undefined);
  toasts.showPersistent('request', { title: 'Persistent', actions: [], onDismiss() {} });
  assert.equal(part(latest(), 'toast-progress'), undefined);
});

test('centred modal headers do not move toasts at either position', () => {
  for (const position of ['top-right', 'bottom-right']) {
    for (const native of [true, false]) {
      const { doc, clock } = fakeWorld();
      doc.documentElement = {};
      doc.defaultView = {
        innerWidth: 1400, innerHeight: 900,
        MutationObserver: class { observe() {} disconnect() {} },
      };
      const modal = doc.createElement(native ? 'dialog' : 'div');
      modal.open = true;
      doc.body.append(modal);
      const head = doc.createElement('div');
      head.closest = (selector) => selector === 'dialog' ? (native ? modal : null) : (native ? null : modal);
      head.getBoundingClientRect = () => ({ left: 250, right: 1150, top: 150, bottom: 190, width: 900, height: 40 });
      const lowerHead = doc.createElement('header');
      lowerHead.closest = head.closest;
      lowerHead.getBoundingClientRect = () => ({ left: 250, right: 1150, top: 346, bottom: 380, width: 900, height: 34 });
      modal.append(head, lowerHead);
      doc.querySelectorAll = (selector) => selector === 'dialog:modal' ? (native ? [modal] : []) : [lowerHead, head];
      const toasts = createToasts({ document: doc, position, ...clock });
      toasts.show('Visible');
      toasts.showPersistent('request', { title: 'Action needed', actions: [], onDismiss() {} });
      const stack = modal.children.find((el) => el.attrs.popover === 'manual') || stackOf(doc);
      assert.equal(stack.style['--toast-top'], '12px');
      assert.ok(900 - parseInt(stack.style['--toast-top']) - parseInt(stack.style['--toast-bottom']) >= 120);
    }
  }
});

test('two toasts fired 0.3 s apart both stay up, newest last', () => {
  const { doc, clock, toasts } = fakeWorld();
  toasts.show('Session needs you', false);
  clock.advance(300);
  toasts.show('Schedule "nightly" failed', true);
  assert.deepEqual(shown(doc), ['Session needs you', 'Schedule "nightly" failed']);
  assert.equal(stackOf(doc).popoverOpen, true, 'the stack is a shown popover, so it sits in the top layer');
});

test('severity sets the lifetime: success 3 s, info 5 s, warning 8 s, error until closed', () => {
  assert.deepEqual(SEVERITY_MS, { success: 3000, info: 5000, warning: 8000, error: Infinity });
  const { doc, clock, toasts } = fakeWorld();
  toasts.show('ok', 'success');
  toasts.show('fyi');
  toasts.show('careful', 'warning');
  clock.advance(2999);
  assert.deepEqual(shown(doc), ['ok', 'fyi', 'careful']);
  clock.advance(1);
  assert.deepEqual(shown(doc), ['fyi', 'careful']);
  clock.advance(2000);
  assert.deepEqual(shown(doc), ['careful']);
  clock.advance(3000);
  assert.deepEqual(shown(doc), []);
  assert.equal(stackOf(doc).popoverOpen, false, 'an empty stack hides');
  toasts.show('broken', true);
  clock.advance(10 * 60 * 1000);
  assert.deepEqual(shown(doc), ['broken']);
  part(listOf(doc).children.find((c) => c.classList.contains('toast')), 'toast-close').click();
  assert.deepEqual(shown(doc), []);
});

test('the legacy call shapes keep working: plain, isErr, one action, actions + duration', () => {
  const { doc, clock, toasts } = fakeWorld();
  let undone = 0;
  toasts.show('Task archived', false, { label: 'Restore task', duration: 10000, onClick: () => undone++ });
  const el = listOf(doc).children.find((c) => c.classList.contains('toast'));
  assert.equal(el.className, 'toast toast-info');
  assert.equal(el.attrs.role, 'status');
  assert.equal(actionsOf(el)[0].textContent, 'Restore task');
  assert.equal(part(el, 'toast-progress').style.animationDuration, '10000ms');
  actionsOf(el)[0].click();
  assert.equal(undone, 1);
  assert.deepEqual(shown(doc), [], 'an action closes its toast');
  toasts.show('Copied', false, { duration: 1500 });
  clock.advance(1500);
  assert.deepEqual(shown(doc), []);
  toasts.show('Nope', true);
  assert.equal(listOf(doc).children.find((c) => c.classList.contains('toast')).className, 'toast toast-error');
  assert.equal(listOf(doc).children.find((c) => c.classList.contains('toast')).attrs.role, 'alert');
});

test('hovering the stack pauses every timer, and leaving resumes with the time left', () => {
  const { doc, clock, toasts } = fakeWorld();
  toasts.show('fyi');
  clock.advance(4000);
  stackOf(doc).fire('mouseenter');
  clock.advance(60000);
  assert.deepEqual(shown(doc), ['fyi']);
  toasts.show('arrived while hovered');
  clock.advance(60000);
  assert.equal(shown(doc).length, 2);
  stackOf(doc).fire('mouseleave');
  clock.advance(999);
  assert.deepEqual(shown(doc), ['fyi', 'arrived while hovered']);
  clock.advance(1);
  assert.deepEqual(shown(doc), ['arrived while hovered']);
  clock.advance(4000);
  assert.deepEqual(shown(doc), []);
});

test('a 4th toast evicts the oldest plain one before an action toast or an error', () => {
  const { doc, toasts } = fakeWorld();
  toasts.show('broken', true);
  toasts.show('archived', false, { label: 'Resume', onClick() {}, duration: 10000 });
  toasts.show('note one');
  toasts.show('note two');
  assert.equal(MAX_TOASTS, 3);
  assert.deepEqual(shown(doc), ['broken', 'archived', 'note two']);
  toasts.show('another error', true);
  assert.deepEqual(shown(doc), ['broken', 'archived', 'another error']);
  toasts.show('third error', true);
  assert.deepEqual(shown(doc), ['broken', 'another error', 'third error'], 'with no plain toast left, the action toast goes before an error');
});

test('the same message restarts its toast, and the same id replaces in place', () => {
  const { doc, clock, toasts } = fakeWorld();
  toasts.show('Not connected', true);
  toasts.show('fyi');
  toasts.show('Not connected', true);
  assert.deepEqual(shown(doc), ['fyi', 'Not connected']);
  toasts.show('Stopping background jobs…', false, { label: 'Resume', onClick() {}, id: 'archived:s1', duration: 10000 });
  clock.advance(10);
  toasts.show('Archived cleanly', false, { label: 'Resume', onClick() {}, id: 'archived:s1', duration: 10000 });
  assert.deepEqual(shown(doc), ['fyi', 'Not connected', 'Archived cleanly']);
});

test('details sit behind a Details expander that pins the toast open', () => {
  const { doc, clock, toasts } = fakeWorld();
  toasts.show('3 launch warnings', 'warning', { details: '• a\n• b\n• c' });
  const el = listOf(doc).children.find((c) => c.classList.contains('toast'));
  const more = part(el, 'toast-details');
  const expander = part(part(el, 'toast-actions'), 'toast-more');
  assert.equal(more.textContent, '• a\n• b\n• c');
  assert.equal(more.hidden, true);
  assert.equal(expander.hidden, false);
  expander.click();
  assert.equal(part(el, 'toast-progress'), undefined, 'opening Details restores a solid stripe');
  assert.equal(more.hidden, false);
  assert.equal(expander.textContent, 'Less');
  assert.equal(el.classList.contains('expanded'), true);
  clock.advance(60000);
  assert.deepEqual(shown(doc), ['3 launch warnings'], 'an opened toast stays until closed');
  const plain = toasts.show('short');
  assert.equal(part(part(plain, 'toast-actions'), 'toast-more').hidden, true, 'no expander when nothing is hidden');
});

test('a modal dialog opening moves the stack inside it and re-shows it on top', () => {
  const { doc, toasts } = fakeWorld();
  let observe;
  const dialog = doc.createElement('dialog');
  dialog.tagName = 'DIALOG';
  dialog.matches = (sel) => sel === ':modal' && dialog.open;
  doc.body.append(dialog);
  doc.documentElement = {};
  doc.defaultView = { MutationObserver: class { constructor(fn) { observe = fn; } observe() {} } };
  const watched = createToasts({ document: doc, setTimeout: () => 0, clearTimeout() {}, now: () => 0 });
  watched.show('Something broke', true);
  const stack = doc.body.children.find((c) => c.attrs.popover === 'manual');
  assert.equal(stack.parentNode, doc.body);
  dialog.open = true;
  observe([{ target: dialog }]);
  assert.equal(stack.parentNode, dialog, 'inside the modal, so it is not inert');
  assert.equal(stack.popoverOpen, true);
  const shows = stack.shows;
  dialog.open = false;
  observe([{ target: dialog }]);
  assert.equal(stack.parentNode, doc.body, 'back on <body> when the dialog closes');
  assert.equal(stack.popoverOpen, true);
  assert.ok(stack.shows > shows);
  void toasts;
});

test('index.html declares the stack as a manual popover', () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /<div id="toast" popover="manual"><\/div>/);
});

test('dismiss takes down the toast with that id and leaves the rest', () => {
  const { doc, toasts } = fakeWorld();
  toasts.show('fyi', false, { duration: Infinity });
  toasts.show('Asks to reach acme/c', 'warning', { id: 'repo-request:rr_1', duration: Infinity, actions: [{ label: 'Allow', onClick() {} }] });
  toasts.dismiss('repo-request:rr_1');
  toasts.dismiss('repo-request:gone');
  assert.deepEqual(shown(doc), ['fyi']);
});

test('Clear all appears only for multiple items and follows expiry and explicit dismissal', () => {
  const { doc, clock, toasts } = fakeWorld();
  toasts.show('First', 'success');
  const clear = part(headOf(doc), 'toast-clear');
  assert.equal(clear.hidden, true);
  toasts.show('Second', 'info', { id: 'second' });
  assert.equal(clear.hidden, false);
  clock.advance(3000);
  assert.equal(clear.hidden, true);
  toasts.show('Third', true);
  assert.equal(clear.hidden, false);
  toasts.dismiss('second');
  assert.equal(clear.hidden, true);
  toasts.clear();
  assert.equal(clear.hidden, true);
  assert.equal(stackOf(doc).popoverOpen, false);
});

test('keyboard focus pauses timers until focus leaves the shared stack', () => {
  const { doc, clock, toasts } = fakeWorld();
  const first = toasts.show('First', 'success');
  const close = part(first, 'toast-close');
  close.matches = (selector) => selector === ':focus-visible';
  clock.advance(1000);
  stackOf(doc).fire('focusin', { target: close });
  clock.advance(10000);
  assert.deepEqual(shown(doc), ['First']);
  stackOf(doc).fire('focusout', { relatedTarget: doc.body });
  clock.advance(1999);
  assert.deepEqual(shown(doc), ['First']);
  clock.advance(1);
  assert.deepEqual(shown(doc), []);
});

test('top-right is the default, newest first; changing position reorders existing notices without dismissal', () => {
  const { doc, clock } = fakeWorld();
  const toasts = createToasts({ document: doc, ...clock });
  toasts.show('Old', false, { id: 'old' });
  clock.advance(1000);
  toasts.show('New');
  assert.equal(stackOf(doc).attrs['data-position'], 'top-right');
  assert.deepEqual(shown(doc), ['New', 'Old']);
  assert.equal(stackOf(doc).children[0].className, 'toast-head');
  toasts.setPosition('bottom-right');
  assert.equal(stackOf(doc).attrs['data-position'], 'bottom-right');
  assert.deepEqual(shown(doc), ['Old', 'New']);
  assert.equal(stackOf(doc).children.at(-1).className, 'toast-head');
  clock.advance(4000);
  assert.deepEqual(shown(doc), ['New'], 'position changes preserve the remaining lifetime');
  toasts.setPosition('top-right');
  toasts.show('Newest');
  assert.deepEqual(shown(doc), ['Newest', 'New']);
});

test('layout batches into one animation frame and releases observers and pending work when empty', () => {
  const { doc, clock } = fakeWorld();
  const frames = new Map();
  const observed = new Set();
  const events = new Map();
  let nextFrame = 0;
  let mutation;
  let resize;
  let reads = 0;
  let mutationActive = false;
  doc.documentElement = {};
  doc.defaultView = {
    innerWidth: 1000, innerHeight: 800,
    requestAnimationFrame: (fn) => { frames.set(++nextFrame, fn); return nextFrame; },
    cancelAnimationFrame: (id) => frames.delete(id),
    addEventListener: (name, fn) => events.set(name, fn),
    removeEventListener: (name) => events.delete(name),
    MutationObserver: class {
      constructor(fn) { mutation = fn; }
      observe() { mutationActive = true; }
      disconnect() { mutationActive = false; }
    },
    ResizeObserver: class {
      constructor(fn) { resize = fn; }
      observe(el) { observed.add(el); }
      unobserve(el) { observed.delete(el); }
      disconnect() { observed.clear(); }
    },
  };
  doc.addEventListener = (name, fn) => events.set(name, fn);
  doc.removeEventListener = (name) => events.delete(name);
  doc.querySelectorAll = () => [];
  const toasts = createToasts({ document: doc, ...clock });
  toasts.show('First');
  const stack = stackOf(doc);
  Object.defineProperty(listOf(doc), 'scrollHeight', { get: () => { reads++; return 900; } });
  toasts.setPosition('bottom-right');
  reads = 0;
  resize();
  mutation([]);
  events.get('scroll')();
  assert.equal(reads, 0, 'geometry waits until the animation frame');
  assert.equal(frames.size, 1);
  const flush = () => { const callbacks = [...frames.values()]; frames.clear(); for (const fn of callbacks) fn(); };
  flush();
  assert.equal(reads, 2, 'one overflow measurement and one scroll to the newest notice');
  assert.equal(stackOf(doc).style['--toast-top'], '12px');
  assert.equal(listOf(doc).scrollTop, 900, 'newest notice stays visible after the frame changes the available height');
  events.get('resize')();
  toasts.clear();
  assert.equal(frames.size, 0);
  assert.equal(observed.size, 0);
  assert.equal(mutationActive, false);
  assert.equal(events.size, 0);
  toasts.show('Again');
  flush();
  assert.equal(stackOf(doc).style['--toast-top'], '12px');
  assert.equal(mutationActive, true);
  assert.ok(observed.has(listOf(doc)));
});

const handlers = (extra = {}) => ({ title: () => 'Snooze for 10 minutes', minutes: () => 10, allActive: () => false, snooze() {}, snoozeAll() {}, ...extra });
const MIN = 60e3;

test('a notification with a snooze value gets a clock beside × that hands its value to the snooze handler', () => {
  const { doc, toasts } = fakeWorld();
  const snoozed = [];
  toasts.setSnoozeHandlers(handlers({ snooze: (v) => snoozed.push(v) }));
  toasts.show('Plain');
  toasts.show('Needs you', false, { snooze: { type: 'notify' }, actions: [{ label: 'View', onClick() {} }] });
  const [, needsYou] = listOf(doc).children;
  const clock = part(needsYou, 'toast-snooze');
  assert.equal(clock.title, 'Snooze for 10 minutes');
  assert.ok(needsYou.className.includes('toast-snoozable'));
  clock.click();
  assert.deepEqual(snoozed, [{ type: 'notify' }]);
  assert.deepEqual(shown(doc), ['Plain']);
});

test('every toast with × has a clock, except feedback that opts out with snooze: false', () => {
  const { doc, toasts } = fakeWorld();
  toasts.setSnoozeHandlers(handlers());
  toasts.show('Schedule failed', true);
  toasts.show('Copied', 'success', { snooze: false });
  toasts.showPersistent('a', { title: 'Allow A?', actions: [] });
  const [generic, feedback, card] = listOf(doc).children;
  assert.ok(part(generic, 'toast-close'));
  assert.ok(part(generic, 'toast-snooze'), 'a generic toast has a clock');
  assert.ok(generic.className.includes('toast-snoozable'));
  assert.equal(part(feedback, 'toast-snooze'), undefined, 'feedback has no clock');
  assert.ok(!feedback.className.includes('toast-snoozable'));
  assert.ok(part(card, 'toast-snooze'), 'a persistent card has a clock');
  assert.ok(card.className.includes('toast-snoozable'));
});

test('feedback on the human\'s own action opts out of the clock at its call sites', () => {
  const source = (f) => readFileSync(new URL(f, import.meta.url), 'utf8');
  const app = source('./app.js');
  const feedback = [
    "'Copied to clipboard'", "'Copied session reference'", "'Renamed'", "'Archiving task…'",
    "'Archive cancelled — nothing was changed.'", "else toast('Worktree removed'", "'Container stopped'",
    "`Branch ${msg.branch} deleted`", "'Launching session…'", "'Restarting…'",
  ];
  for (const text of feedback) {
    const line = app.split('\n').find((l) => l.includes(text));
    assert.ok(line, `${text} is still in app.js`);
    assert.match(line, /snooze: false/, `${text} has no clock`);
  }
  for (const [file, text] of [['./modals.js', "'Forking…'"], ['./diff-view.js', "'Review comments sent to the agent'"], ['./search.js', "'Removed'"]]) {
    assert.match(source(file).split('\n').find((l) => l.includes(text)), /snooze: false/, `${text} has no clock`);
  }
  for (const text of ['Task archived${sessionsNote}`, false, {', "'Worktree removed', false, { actions"]) {
    const line = app.split('\n').find((l) => l.includes(text));
    assert.ok(line, `${text} is still in app.js`);
    assert.doesNotMatch(line, /snooze: false/, 'an actionable follow-up keeps its clock');
  }
});

test('no clock without snooze handlers', () => {
  const { doc, toasts } = fakeWorld();
  toasts.show('Plain');
  assert.equal(part(listOf(doc).children[0], 'toast-snooze'), undefined);
});

test('one notification shows a clock and no header buttons; two show Snooze all beside Clear all', () => {
  const { doc, toasts } = fakeWorld();
  toasts.setSnoozeHandlers(handlers({ title: () => 'Snooze for 5 minutes' }));
  toasts.showPersistent('a', { title: 'Allow A?', actions: [] });
  const snoozeAll = part(headOf(doc), 'toast-snooze-all');
  const clear = part(headOf(doc), 'toast-clear');
  assert.ok(part(listOf(doc).children[0], 'toast-snooze'));
  assert.equal(snoozeAll.hidden, true);
  assert.equal(clear.hidden, true);
  assert.equal(headOf(doc).hidden, true);
  toasts.show('Copied', 'success', { snooze: false });
  assert.equal(clear.hidden, false);
  assert.equal(snoozeAll.hidden, false, 'Snooze all shows exactly when Clear all does');
  assert.equal(snoozeAll.title, 'Snooze all: snooze for 5 minutes');
  assert.equal(snoozeAll.attrs['aria-label'], 'Snooze all: snooze for 5 minutes');
  assert.equal(clear.attrs['aria-label'], 'Clear all');
  assert.deepEqual(headOf(doc).children.map((c) => c.className), ['toast-head-button toast-order', 'toast-head-button toast-collapse', 'toast-head-button toast-snooze-all', 'toast-head-button toast-clear']);
});

test('Snooze all hands over snooze values, holds every other clocked toast, and leaves feedback on screen', () => {
  const { doc, toasts } = fakeWorld();
  let all = false;
  const calls = [];
  toasts.setSnoozeHandlers(handlers({ allActive: () => all, snoozeAll: (values) => { all = true; calls.push(values); } }));
  toasts.show('PR #1', true, { snooze: 'pr1' });
  toasts.showPersistent('a', { title: 'Allow A?', actions: [] });
  toasts.show('Schedule failed', true);
  toasts.show('Copied', 'success', { snooze: false, duration: Infinity });
  part(headOf(doc), 'toast-snooze-all').click();
  assert.deepEqual(calls, [['pr1']]);
  assert.deepEqual(shown(doc), ['Copied']);
  toasts.show('Renamed', false, { snooze: false });
  assert.deepEqual(shown(doc), ['Copied', 'Renamed'], 'new toasts still show during Snooze all');
  all = false;
  toasts.releaseHeld();
  assert.deepEqual(shown(doc), ['Copied', 'Renamed', 'Allow A?', 'Schedule failed']);
});

test('a snoozed generic toast comes back at expiry with the rest of its lifetime', () => {
  const { doc, clock, toasts } = fakeWorld();
  toasts.setSnoozeHandlers(handlers());
  const actions = [];
  toasts.show('Schedule failed', true, { actions: [{ label: 'Open', onClick: () => actions.push('open') }] });
  toasts.show('Update available', false, { duration: 10000 });
  clock.advance(4000);
  part(listOf(doc).children[0], 'toast-snooze').click();
  part(listOf(doc).children[0], 'toast-snooze').click();
  assert.equal(toasts.count(), 0);
  clock.advance(10 * MIN - 1);
  assert.equal(toasts.count(), 0);
  clock.advance(1);
  assert.deepEqual(shown(doc).sort(), ['Schedule failed', 'Update available']);
  actionsOf(listOf(doc).children.find((c) => textOf(c) === 'Schedule failed'))[0].click();
  assert.deepEqual(actions, ['open']);
  clock.advance(6000);
  assert.deepEqual(shown(doc), [], 'the update toast keeps only what was left of its 10 s');
});

test('a snoozed generic toast does not come back once it is dismissed by id or replaced', () => {
  const { doc, clock, toasts } = fakeWorld();
  toasts.setSnoozeHandlers(handlers());
  toasts.show('Archived A', false, { id: 'a', duration: Infinity });
  toasts.show('Archived B', false, { id: 'b', duration: Infinity });
  for (const el of [...listOf(doc).children]) part(el, 'toast-snooze').click();
  toasts.dismiss('a');
  toasts.show('Archived B again', false, { id: 'b', duration: Infinity });
  clock.advance(10 * MIN);
  assert.deepEqual(shown(doc), ['Archived B again']);
});

test('a snoozed persistent card stays pending and comes back at expiry only if still present', () => {
  const { doc, clock, toasts } = fakeWorld();
  toasts.setSnoozeHandlers(handlers());
  const dismissed = [];
  toasts.showPersistent('a', { title: 'Allow A?', actions: [], onDismiss: () => dismissed.push('a') });
  toasts.showPersistent('b', { title: 'Allow B?', actions: [], onDismiss: () => dismissed.push('b') });
  for (const el of [...listOf(doc).children]) part(el, 'toast-snooze').click();
  assert.equal(toasts.count(), 0);
  assert.deepEqual(dismissed, [], 'snoozing does not answer the card');
  toasts.showPersistent('a', { title: 'Allow A (updated)?', actions: [] });
  assert.equal(toasts.count(), 0, 'an update while snoozed stays held');
  toasts.dismissPersistent('b');
  toasts.releaseHeld();
  assert.equal(toasts.count(), 0, 'another snooze ending does not release an individually snoozed card');
  clock.advance(10 * MIN);
  assert.deepEqual(shown(doc), ['Allow A (updated)?']);
});

test('an individual snooze that ends during Snooze all waits for Snooze all to end', () => {
  const { doc, clock, toasts } = fakeWorld();
  let all = false;
  toasts.setSnoozeHandlers(handlers({ allActive: () => all }));
  toasts.show('Schedule failed', true);
  part(listOf(doc).children[0], 'toast-snooze').click();
  all = true;
  clock.advance(10 * MIN);
  assert.equal(toasts.count(), 0);
  all = false;
  toasts.releaseHeld();
  assert.deepEqual(shown(doc), ['Schedule failed']);
});

test('Snooze all holds persistent notifications, keeps them pending, and releases only those still present', () => {
  const { doc, toasts } = fakeWorld();
  let all = false;
  const dismissed = [];
  toasts.setSnoozeHandlers(handlers({ allActive: () => all, snoozeAll: () => { all = true; } }));
  toasts.showPersistent('a', { title: 'Allow A?', actions: [], onDismiss: () => dismissed.push('a') });
  toasts.showPersistent('b', { title: 'Allow B?', actions: [], onDismiss: () => dismissed.push('b') });
  toasts.show('Needs you', false, { snooze: 'n' });
  const snoozeAll = part(headOf(doc), 'toast-snooze-all');
  assert.equal(snoozeAll.hidden, false);
  snoozeAll.click();
  assert.equal(toasts.count(), 0);
  assert.deepEqual(dismissed, [], 'held cards are not dismissed, so their callers keep waiting');
  toasts.showPersistent('c', { title: 'Allow C?', actions: [] });
  assert.equal(toasts.count(), 0, 'a new card is held too');
  toasts.showPersistent('a', { title: 'Allow A (updated)?', actions: [] });
  toasts.dismissPersistent('b');
  assert.equal(toasts.count(), 0);
  all = false;
  toasts.releaseHeld();
  assert.deepEqual(shown(doc), ['Allow A (updated)?', 'Allow C?']);
  toasts.releaseHeld();
  assert.equal(toasts.count(), 2, 'releasing twice shows nothing twice');
});

const memoryStorage = () => { const m = new Map(); return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, String(v)), m }; };
const cards = (doc) => (listOf(doc)?.children || []).filter((c) => c.classList.contains('toast'));
const visible = (doc) => cards(doc).filter((c) => !c.hidden).map(textOf);
const collapseOf = (doc) => part(headOf(doc), 'toast-collapse');
const countOf = (doc) => part(stackOf(doc), 'toast-count');
const orderOf = (doc) => part(headOf(doc), 'toast-order');
const stackThree = (toasts) => {
  toasts.showPersistent('a', { title: 'Allow A?', actions: [], onDismiss() {} });
  toasts.show('Schedule failed', true);
  toasts.showPersistent('b', { title: 'Allow B?', actions: [], onDismiss() {} });
};

test('the collapse control appears with two or more cards, labelled and with aria-expanded', () => {
  const { doc, toasts } = fakeWorld();
  toasts.show('Only one', true);
  assert.equal(collapseOf(doc).hidden, true);
  assert.equal(countOf(doc).hidden, true);
  toasts.show('Two', true);
  const collapse = collapseOf(doc);
  assert.equal(collapse.hidden, false);
  assert.equal(collapse.attrs['aria-label'], 'Collapse to the newest message');
  assert.equal(collapse.title, 'Collapse to the newest message');
  assert.equal(collapse.attrs['aria-expanded'], 'true');
  assert.equal(collapse.attrs['aria-controls'], listOf(doc).id);
  assert.equal(collapse.tag, 'button');
  assert.equal(countOf(doc).hidden, true, 'no count while expanded');
});

test('collapsed shows only the newest card with a +N more count; the count or the control expands', () => {
  for (const position of ['top-right', 'bottom-right']) {
    for (const expander of [countOf, collapseOf]) {
      const { doc, toasts } = fakeWorld({ position });
      stackThree(toasts);
      collapseOf(doc).click();
      assert.equal(toasts.collapsed(), true);
      assert.deepEqual(visible(doc), ['Allow B?']);
      assert.equal(toasts.count(), 3, 'hidden cards are still up');
      const more = countOf(doc);
      assert.equal(more.hidden, false);
      assert.equal(more.textContent, '+2');
      assert.equal(more.attrs['aria-label'], 'Show 2 more messages');
      assert.equal(more.title, 'Show 2 more messages');
      assert.equal(more.attrs['aria-expanded'], 'false');
      assert.equal(collapseOf(doc).attrs['aria-label'], 'Show all (2 more messages)');
      assert.equal(collapseOf(doc).attrs['aria-expanded'], 'false');
      expander(doc).click();
      assert.equal(toasts.collapsed(), false);
      assert.equal(visible(doc).length, 3);
      assert.equal(countOf(doc).hidden, true);
      assert.equal(collapseOf(doc).attrs['aria-expanded'], 'true');
    }
  }
});

test('a new card arriving while collapsed becomes the visible one', () => {
  const { doc, toasts } = fakeWorld();
  toasts.setCollapsed(true);
  toasts.show('First', true);
  assert.deepEqual(visible(doc), ['First']);
  assert.equal(countOf(doc).hidden, true);
  toasts.showPersistent('a', { title: 'Allow A?', actions: [], onDismiss() {} });
  assert.deepEqual(visible(doc), ['Allow A?']);
  assert.equal(countOf(doc).textContent, '+1');
  assert.equal(countOf(doc).attrs['aria-label'], 'Show 1 more message');
});

test('dismissing, snoozing or answering the visible card reveals the next newest', () => {
  const { doc, clock, toasts } = fakeWorld();
  toasts.setSnoozeHandlers(handlers());
  const answered = [];
  toasts.show('Oldest', true);
  toasts.showPersistent('a', { title: 'Allow A?', actions: [{ label: 'Yes', onClick: () => answered.push('a') }], onDismiss() {} });
  toasts.show('Middle', true);
  toasts.show('Newest', 'info');
  toasts.setCollapsed(true);
  assert.deepEqual(visible(doc), ['Newest']);
  clock.advance(SEVERITY_MS.info);
  assert.deepEqual(visible(doc), ['Middle'], 'expiry reveals the next');
  part(cards(doc).find((c) => !c.hidden), 'toast-snooze').click();
  assert.deepEqual(visible(doc), ['Allow A?'], 'snooze reveals the next');
  actionsOf(cards(doc).find((c) => !c.hidden))[0].click();
  assert.deepEqual(answered, ['a']);
  assert.deepEqual(visible(doc), ['Oldest'], 'answering reveals the next');
  assert.equal(countOf(doc).hidden, true);
  assert.equal(collapseOf(doc).hidden, true, 'one card needs no control');
  part(cards(doc)[0], 'toast-close').click();
  assert.equal(toasts.count(), 0);
});

test('a hidden transient toast keeps its lifetime until it is revealed, even across hover', () => {
  const { doc, clock, toasts } = fakeWorld();
  toasts.setCollapsed(true);
  toasts.show('Saved', 'success');
  clock.advance(1000);
  toasts.showPersistent('a', { title: 'Allow A?', actions: [], onDismiss() {} });
  clock.advance(60000);
  stackOf(doc).fire('mouseenter');
  stackOf(doc).fire('mouseleave');
  clock.advance(60000);
  assert.equal(toasts.count(), 2, 'not expired while hidden');
  assert.equal(countOf(doc).textContent, '+1');
  toasts.dismissPersistent('a');
  assert.deepEqual(visible(doc), ['Saved']);
  clock.advance(SEVERITY_MS.success - 1000 - 1);
  assert.deepEqual(visible(doc), ['Saved']);
  clock.advance(1);
  assert.equal(toasts.count(), 0, 'resumes with what was left');
});

test('expanding resumes the timers of cards that were hidden', () => {
  const { doc, clock, toasts } = fakeWorld();
  toasts.setCollapsed(true);
  toasts.show('Saved', 'success');
  toasts.show('Other', 'error');
  clock.advance(60000);
  assert.equal(toasts.count(), 2);
  countOf(doc).click();
  clock.advance(SEVERITY_MS.success);
  assert.deepEqual(visible(doc), ['Other']);
});

test('Clear all and Snooze all still act on hidden cards', () => {
  const { doc, toasts } = fakeWorld();
  toasts.setSnoozeHandlers(handlers());
  stackThree(toasts);
  toasts.setCollapsed(true);
  part(headOf(doc), 'toast-snooze-all').click();
  assert.equal(toasts.count(), 0);
  const second = fakeWorld();
  stackThree(second.toasts);
  second.toasts.setCollapsed(true);
  part(headOf(second.doc), 'toast-clear').click();
  assert.equal(second.toasts.count(), 0);
});

test('the collapse choice is remembered across reloads and survives a position change', () => {
  const storage = memoryStorage();
  const first = fakeWorld({ storage });
  stackThree(first.toasts);
  collapseOf(first.doc).click();
  assert.equal(storage.getItem(COLLAPSED_KEY), 'true');
  const second = fakeWorld({ storage });
  assert.equal(second.toasts.collapsed(), true);
  stackThree(second.toasts);
  assert.deepEqual(visible(second.doc), ['Allow B?']);
  second.toasts.setPosition('top-right');
  assert.deepEqual(visible(second.doc), ['Allow B?']);
  assert.equal(countOf(second.doc).textContent, '+2');
  countOf(second.doc).click();
  assert.equal(storage.getItem(COLLAPSED_KEY), 'false');
  assert.equal(fakeWorld({ storage }).toasts.collapsed(), false);
  const broken = { getItem() { throw new Error('denied'); }, setItem() { throw new Error('denied'); } };
  const third = fakeWorld({ storage: broken });
  assert.equal(third.toasts.collapsed(), false);
  stackThree(third.toasts);
  third.toasts.setCollapsed(true);
  assert.deepEqual(visible(third.doc), ['Allow B?']);
});

test('a card holding keyboard focus stays shown when a newer one arrives while collapsed', () => {
  const { doc, toasts } = fakeWorld();
  toasts.setCollapsed(true);
  toasts.show('First', true);
  const close = part(cards(doc)[0], 'toast-close');
  doc.activeElement = close;
  toasts.show('Second', true);
  assert.deepEqual(visible(doc).sort(), ['First', 'Second']);
  assert.equal(countOf(doc).hidden, true);
  doc.activeElement = null;
  stackOf(doc).fire('focusout', { relatedTarget: null });
  assert.deepEqual(visible(doc), ['Second']);
});

test('hidden cards and the new controls are styled to hide', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.toast\[hidden\][^{]*\{ display: none; \}|[^{]*\.toast\[hidden\] \{ display: none; \}/);
  for (const cls of ['toast-head-button', 'toast-count']) {
    assert.match(css, new RegExp(`\\.${cls}\\[hidden\\][^{]*\\{ display: none; \\}`));
    
  }
});

test('a focus-protected older card is hidden again once focus moves elsewhere in the stack', () => {
  for (const target of [(doc) => collapseOf(doc), (doc) => part(cards(doc).at(-1), 'toast-close')]) {
    const { doc, toasts } = fakeWorld();
    toasts.setCollapsed(true);
    toasts.show('First', true);
    part(cards(doc)[0], 'toast-close').focus();
    toasts.show('Second', true);
    assert.deepEqual(visible(doc), ['First', 'Second']);
    target(doc).focus();
    assert.deepEqual(visible(doc), ['Second']);
    assert.equal(countOf(doc).textContent, '+1');
    assert.equal(countOf(doc).hidden, false);
  }
});

test('a focused head control that disappears hands focus to one that stays', () => {
  for (const control of [collapseOf, countOf]) {
    const { doc, toasts } = fakeWorld();
    toasts.setCollapsed(true);
    toasts.showPersistent('a', { title: 'Allow A?', actions: [], onDismiss() {} });
    toasts.showPersistent('b', { title: 'Allow B?', actions: [], onDismiss() {} });
    control(doc).focus();
    toasts.dismissPersistent('a');
    assert.equal(headOf(doc).hidden, true);
    assert.equal(doc.activeElement, part(cards(doc)[0], 'toast-close'), 'the remaining card\'s × takes focus');
  }
  const { doc, toasts } = fakeWorld();
  stackThree(toasts);
  toasts.setCollapsed(true);
  countOf(doc).focus();
  countOf(doc).click();
  assert.equal(countOf(doc).hidden, true);
  assert.equal(doc.activeElement, collapseOf(doc), 'expanding from +N more leaves focus on the control beside it');
});

test('the arrow flips the collapsed stack between newest and oldest, and remembers it', () => {
  const storage = memoryStorage();
  const { doc, toasts } = fakeWorld({ storage });
  stackThree(toasts);
  assert.equal(orderOf(doc).hidden, true, 'no order control while expanded');
  toasts.setCollapsed(true);
  const order = orderOf(doc);
  assert.equal(order.hidden, false);
  assert.equal(order.attrs['aria-label'], 'Showing the newest message: show the oldest');
  assert.equal(order.attrs['aria-pressed'], 'false');
  assert.equal(order.attrs['aria-controls'], listOf(doc).id);
  order.click();
  assert.deepEqual(visible(doc), ['Allow A?']);
  assert.equal(countOf(doc).textContent, '+2');
  assert.equal(order.attrs['aria-label'], 'Showing the oldest message: show the newest');
  assert.equal(order.attrs['aria-pressed'], 'true');
  assert.equal(collapseOf(doc).attrs['aria-label'], 'Show all (2 more messages)');
  assert.equal(storage.getItem(OLDEST_KEY), 'true');
  toasts.show('Newer', true);
  assert.deepEqual(visible(doc), ['Allow A?'], 'a new arrival stays behind the oldest');
  assert.equal(countOf(doc).textContent, '+3');
  toasts.dismissPersistent('a');
  assert.deepEqual(visible(doc), ['Schedule failed'], 'dismissing the oldest reveals the next oldest');
  const reloaded = fakeWorld({ storage });
  assert.equal(reloaded.toasts.oldest(), true);
  stackThree(reloaded.toasts);
  assert.deepEqual(visible(reloaded.doc), ['Allow A?']);
  orderOf(reloaded.doc).click();
  assert.deepEqual(visible(reloaded.doc), ['Allow B?']);
  assert.equal(storage.getItem(OLDEST_KEY), 'false');
});

test('expanded, the collapse control names which end it will keep', () => {
  const { doc, toasts } = fakeWorld();
  stackThree(toasts);
  toasts.setOldest(true);
  assert.equal(collapseOf(doc).attrs['aria-label'], 'Collapse to the oldest message');
});

test('the count pill sits on the shown card\'s far edge, and a card\'s × and clock match the head buttons', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  const rule = (selector) => css.slice(css.indexOf(`${selector} {`)).match(/^[^{]+\{([^}]*)\}/)[1];
  for (const selector of ['.toast-close', '.toast-head-button']) {
    assert.match(rule(selector), /width: 26px; height: 26px; padding: 0;/);
  }
  for (const selector of ['.toast-close svg', '.toast-head-button svg']) assert.match(rule(selector), /width: 15px; height: 15px;/);
  const { doc, toasts } = fakeWorld();
  toasts.setSnoozeHandlers(handlers());
  toasts.show('Saved', true);
  const close = part(cards(doc)[0], 'toast-close');
  assert.equal(close.attrs['aria-label'], 'Dismiss');
  assert.match(close.innerHTML, /<svg/);
});

test('the clock and × float in the top-right corner; text wraps beside them and actions clear them', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  const rule = (selector) => css.slice(css.indexOf(`${selector} {`)).match(/^[^{]+\{([^}]*)\}/)[1];
  assert.match(rule('.toast'), /display: flow-root; padding: 13px 12px 9px;/);
  assert.doesNotMatch(rule('.toast'), /padding-right|--toast-buttons/);
  assert.match(rule('.toast-controls'), /float: right;/);
  assert.match(rule('.toast-text'), /overflow: clip;/, 'clip, not hidden, so the title still flows around the float');
  assert.doesNotMatch(rule('.toast-text'), /-webkit-box|display:/);
  assert.match(rule('.toast-text::before'), /float: right; width: 30px; height: 0;/, 'counts the × in the fit-content width');
  assert.match(rule('.toast-snoozable .toast-text::before'), /width: 58px;/, 'and the clock beside it');
  assert.match(rule('.toast'), /min-width: min\(200px, calc\(100vw - 24px\)\)/, 'a % floor is cyclic in the fit-content popover');
  assert.match(rule('.toast-actions'), /clear: right;.*justify-content: flex-end;/);
  assert.match(rule('.toast-details'), /clear: right;/);
  assert.doesNotMatch(rule('.toast-close'), /position: absolute/);
  const { doc, toasts } = fakeWorld();
  toasts.setSnoozeHandlers(handlers());
  toasts.show('OK', true, { actions: [{ label: 'Open the deployment details', onClick() {} }] });
  toasts.showPersistent('a', { title: 'Allow A?', body: 'Details', actions: [{ label: 'Open', onClick() {} }], onDismiss() {} });
  for (const card of cards(doc)) {
    const controls = card.children[0];
    assert.equal(controls.className, 'toast-controls', 'the float comes first, so the text flows around it');
    assert.deepEqual(controls.children.map((c) => c.className), ['toast-close', 'toast-close toast-snooze']);
    assert.equal(card.children[1].className, 'toast-text');
  }
});
