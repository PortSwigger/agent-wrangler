// The board's shared stack: up to MAX_TOASTS transient messages plus persistent
// notifications, newest nearest the chosen edge. Pure DOM and timers, so
// every module can surface feedback without importing app state; `document` and
// the clock are injected so the stacking rules are unit-testable.
//
// toast(text, isErr, opts) keeps its old signature. `isErr` is a boolean (true
// means 'error') or a severity name; the severity sets how long it stays:
// success 3 s, info 5 s, warning 8 s, and an error until it is closed.
// `opts` is either a single action `{ label, onClick, duration }` (legacy) or
// `{ actions: [{label, onClick}], duration, details, id }`:
//   duration  overrides the severity's lifetime (ms)
//   details   longer text behind a Details expander
//   id        a toast with the same id is replaced in place rather than stacked
//   snooze    false: no clock, for immediate feedback on the human's own
//             action. Any other value is handed to the snooze handler
//             (setSnoozeHandlers), which decides whether it comes back.
// Once snooze handlers are set, every toast and persistent card has a clock
// beside × unless it opted out. One without a snooze value is held here and
// shown again when the snooze length is up (a transient one with what was left
// of its lifetime); dismissing or replacing it meanwhile drops it. "Snooze all"
// shows beside "Clear all" and snoozes every clocked toast at once. While the
// handler reports Snooze all active, new persistent notifications are held too:
// their callers keep waiting, a withdrawal or replacement still applies, and
// releaseHeld() shows what Snooze all held.
// Long text is clamped to three lines, with Details to read the rest.
//
// With two or more cards the head's icon buttons are collapse, snooze all and
// clear all. Collapsed, only the newest card stays on screen (the arrow button
// flips it to the oldest), with a "+N" pill on its edge that expands the stack;
// dismissing, snoozing or answering that card reveals the next. Hidden cards
// are still live (Clear all and Snooze all act on them) and a hidden transient
// toast's lifetime is paused, so none expires unseen. Both choices are kept in
// `storage`.
//
// The stack is a manual popover, so it is drawn in the top layer. A modal
// <dialog> makes everything outside it inert, so while one is open the stack is
// moved inside the topmost one and re-shown, which puts it above that dialog
// and keeps its buttons clickable.

export const MAX_TOASTS = 3;
export const SEVERITY_MS = { success: 3000, info: 5000, warning: 8000, error: Infinity };

function severityOf(isErr, opts) {
  if (typeof isErr === 'string' && isErr in SEVERITY_MS) return isErr;
  if (isErr) return 'error';
  return opts?.severity in SEVERITY_MS ? opts.severity : 'info';
}

import { CLOCK_ICON, X_ICON, CHEVRONS_DOWN_UP_ICON, CHEVRONS_UP_DOWN_ICON, ARROW_DOWN_UP_ICON } from './icons.js';

export const COLLAPSED_KEY = 'wrangler.toastsCollapsed';
export const OLDEST_KEY = 'wrangler.toastsShowOldest';

function defaultStorage(document) {
  try { return document.defaultView?.localStorage ?? null; } catch { return null; }
}

export function createToasts({ document, position = 'top-right', setTimeout: later = globalThis.setTimeout, clearTimeout: cancel = globalThis.clearTimeout, now = () => Date.now(), storage = defaultStorage(document) }) {
  const live = []; // oldest first: { el, id, key, rank, remaining, started, timer }
  const modals = []; // open modal dialogs, in the order they opened
  let stack = null;
  let clearButton = null;
  let snoozeAllButton = null;
  let collapseButton = null;
  let orderButton = null;
  let countButton = null;
  const stored = (key) => { try { return storage?.getItem(key) === 'true'; } catch { return false; } };
  const store = (key, value) => { try { storage?.setItem(key, String(value)); } catch {} };
  let collapsed = stored(COLLAPSED_KEY);
  let oldest = stored(OLDEST_KEY);
  let head = null;
  let snoozeHandlers = null;
  const parked = []; // snoozed here, oldest first: { persistent, id, key, options | args, remaining, timer }
  let list = null;
  let held = false; // hovered or focused: every timer waits
  let listObserver = null;
  let modalObserver = null;
  let watching = false;
  let frame = null;
  let scrollAfterLayout = false;
  const requestFrame = document.defaultView?.requestAnimationFrame?.bind(document.defaultView);
  const cancelFrame = document.defaultView?.cancelAnimationFrame?.bind(document.defaultView);
  position = position === 'bottom-right' ? position : 'top-right';

  function root() {
    if (stack) return stack;
    stack = document.getElementById?.('toast') || document.createElement('div');
    stack.id = 'toast';
    stack.className = '';
    stack.setAttribute('popover', 'manual');
    stack.setAttribute('role', 'region');
    stack.setAttribute('aria-label', 'Messages');
    stack.setAttribute('data-position', position);
    clearButton = iconButton('toast-clear', X_ICON, 'Clear all', clear);
    snoozeAllButton = iconButton('toast-snooze-all', CLOCK_ICON, 'Snooze all', snoozeAll);
    collapseButton = iconButton('toast-collapse', '', '', () => setCollapsed(!collapsed));
    orderButton = iconButton('toast-order', ARROW_DOWN_UP_ICON, '', () => setOldest(!oldest));
    countButton = button('toast-count', '', () => setCollapsed(false));
    list = document.createElement('div');
    list.className = 'toast-list';
    list.id = 'toast-list';
    for (const b of [collapseButton, orderButton, countButton]) b.setAttribute('aria-controls', list.id);
    head = document.createElement('div');
    head.className = 'toast-head';
    head.append(orderButton, collapseButton, snoozeAllButton, clearButton);
    stack.append(...arranged());
    const hold = (on) => () => { held = on; for (const t of live) (on ? pause : run)(t); };
    stack.addEventListener('mouseenter', hold(true));
    stack.addEventListener('mouseleave', () => { if (!stack.matches?.(':focus-within')) hold(false)(); });
    // Keyboard focus holds them too; a mouse click on Details does not, or the
    // stack would stay frozen until the human clicked somewhere else.
    stack.addEventListener('focusin', (e) => {
      if (e.target.matches?.(':focus-visible')) hold(true)();
      if (collapsed && live.length) place();
    });
    stack.addEventListener('focusout', (e) => {
      if (stack.contains?.(e.relatedTarget)) return;
      if (!stack.matches?.(':hover')) hold(false)();
      if (collapsed && live.length) place();
    });
    // Inside a dialog, a click on a toast is not a click on the dialog's content
    // (some close on an outside click).
    for (const type of ['click', 'pointerdown', 'mousedown']) stack.addEventListener(type, (e) => e.stopPropagation());
    if (!stack.parentNode) document.body.append(stack);
    return stack;
  }

  // Where the stack must live to be on top and clickable: the topmost open
  // modal dialog, or <body>.
  function host() {
    while (modals.length && !(modals.at(-1).open && modals.at(-1).isConnected !== false)) modals.pop();
    return modals.at(-1) || document.body;
  }

  // Put the stack in its host and (re)show it in the top layer, or hide it when
  // it is empty. `raise` re-shows it even when already open, so it moves above
  // a top-layer element opened after it.
  function place(raise = false) {
    const el = root();
    const active = document.activeElement;
    const hiddenCount = showOne();
    const more = `${hiddenCount} more message${hiddenCount === 1 ? '' : 's'}`;
    clearButton.hidden = live.length < 2;
    snoozeAllButton.hidden = clearButton.hidden || !snoozeHandlers;
    if (snoozeHandlers) label(snoozeAllButton, `Snooze all: ${snoozeHandlers.title().replace(/^\w/, (c) => c.toLowerCase())}`);
    collapseButton.hidden = live.length < 2;
    collapseButton.innerHTML = collapsed ? CHEVRONS_UP_DOWN_ICON : CHEVRONS_DOWN_UP_ICON;
    label(collapseButton, collapsed ? (hiddenCount ? `Show all (${more})` : 'Show all') : `Collapse to the ${oldest ? 'oldest' : 'newest'} message`);
    collapseButton.setAttribute('aria-expanded', String(!collapsed));
    orderButton.hidden = !collapsed || live.length < 2;
    label(orderButton, oldest ? 'Showing the oldest message: show the newest' : 'Showing the newest message: show the oldest');
    orderButton.setAttribute('aria-pressed', String(oldest));
    countButton.hidden = !hiddenCount;
    countButton.textContent = `+${hiddenCount}`;
    label(countButton, `Show ${more}`);
    countButton.setAttribute('aria-expanded', 'false');
    head.hidden = clearButton.hidden && snoozeAllButton.hidden && collapseButton.hidden;
    keepFocus(active);
    const open = () => el.matches?.(':popover-open');
    if (!live.length) { held = false; stopWatching(); if (open()) el.hidePopover(); return; }
    watch();
    const want = host();
    if (el.parentNode !== want) { if (open()) el.hidePopover(); want.append(el); }
    else if (raise && open()) el.hidePopover();
    if (el.showPopover && !open()) el.showPopover();
    scheduleLayout();
    // Re-showing restarts CSS animations: start each bar where its timer is.
    for (const t of live) if (t.bar) t.bar.style.animationDelay = `${-(t.duration - left(t))}ms`;
  }

  // Collapsed: only the newest card (or the oldest, when flipped) is shown,
  // plus any card holding focus so a new arrival never pulls it from under the
  // keyboard. A hidden card's timer waits; a revealed one resumes with the time
  // it had left.
  function showOne() {
    const focused = document.activeElement;
    const shown = oldest ? live[0] : live.at(-1);
    let hiddenCount = 0;
    for (const t of live) {
      const hide = collapsed && t !== shown && !(focused && t.el.contains?.(focused));
      if (hide) hiddenCount++;
      if (t.el.hidden === hide) continue;
      t.el.hidden = hide;
      if (hide) pause(t);
      else { run(t); t.measure?.(); }
    }
    return hiddenCount;
  }

  // A head control that disappears while focused hands focus to one that
  // stays: another head control, or else the newest card's ×.
  function keepFocus(active) {
    if (![countButton, orderButton, collapseButton, snoozeAllButton, clearButton].includes(active)) return;
    if (!active.hidden && (active === countButton || !head.hidden)) return;
    const next = head.hidden ? live.find((t) => !t.el.hidden)?.closeButton : [collapseButton, clearButton, snoozeAllButton].find((b) => !b.hidden);
    next?.focus?.();
  }

  function setCollapsed(value) {
    collapsed = !!value;
    store(COLLAPSED_KEY, collapsed);
    if (!stack) return;
    place();
    scrollToNewest();
  }

  function setOldest(value) {
    oldest = !!value;
    store(OLDEST_KEY, oldest);
    if (stack) place();
  }

  // The +N count straddles the shown card's edge away from the screen edge.
  function arranged() {
    return position === 'top-right' ? [head, list, countButton] : [countButton, list, head];
  }

  function scheduleLayout() {
    if (!live.length || frame != null) return;
    if (requestFrame) frame = requestFrame(() => { frame = null; layout(); });
    else layout();
  }

  function layout() {
    if (!stack || !live.length) return;
    stack.style.setProperty('--toast-top', '12px');
    stack.style.setProperty('--toast-bottom', '12px');
    list.setAttribute('data-overflow', 'false');
    list.setAttribute('data-overflow', String(list.scrollHeight > list.clientHeight));
    if (scrollAfterLayout) { scrollAfterLayout = false; scrollToNewest(); }
  }

  function left(t) { return t.timer == null ? t.remaining : t.remaining - (now() - t.started); }

  function pause(t) {
    if (t.timer == null) return;
    cancel(t.timer);
    t.timer = null;
    t.remaining -= now() - t.started;
  }

  function run(t) {
    if (held || t.el?.hidden || t.timer != null || !Number.isFinite(t.remaining)) return;
    t.started = now();
    t.timer = later(() => dismiss(t), Math.max(0, t.remaining));
  }

  function dismiss(t, notify = true) {
    const i = live.indexOf(t);
    if (i < 0) return;
    live.splice(i, 1);
    if (t.timer != null) cancel(t.timer);
    t.el.remove();
    place();
    if (notify) t.onDismiss?.();
  }

  function clear() { for (const t of [...live]) dismiss(t); }

  const handedOver = (t) => t.snooze != null && t.snooze !== false;

  function snoozeOne(t) {
    if (!handedOver(t)) return park(t, false);
    dismiss(t, false);
    snoozeHandlers?.snooze(t.snooze);
  }

  function snoozeAll() {
    const values = live.filter(handedOver);
    for (const t of values) dismiss(t, false);
    for (const t of live.filter((x) => x.snooze !== false)) park(t, true);
    snoozeHandlers?.snoozeAll(values.map((t) => t.snooze));
  }

  function park(t, forAll) {
    const e = t.persistent ? { persistent: true, id: t.id, options: t.options } : { id: t.id, key: t.key, args: t.args, remaining: left(t) };
    dismiss(t, false);
    if (!forAll) e.timer = later(() => wake(e), snoozeHandlers.minutes() * 60e3);
    parked.push(e);
  }

  const findParked = (persistent, match) => parked.filter((e) => !!e.persistent === persistent && match(e));

  function unpark(e) {
    const i = parked.indexOf(e);
    if (i >= 0) parked.splice(i, 1);
    if (e.timer != null) cancel(e.timer);
    e.timer = null;
  }

  function wake(e) {
    e.timer = null;
    if (snoozeHandlers?.allActive?.()) return;
    unpark(e);
    reshow(e);
  }

  function reshow(e) {
    if (e.persistent) return showPersistent(e.id, e.options);
    const [text, isErr, opts] = e.args;
    show(text, isErr, { ...opts, duration: Math.max(e.remaining, SEVERITY_MS.success) });
  }

  function releaseHeld() {
    for (const e of parked.filter((x) => x.timer == null)) {
      unpark(e);
      reshow(e);
    }
  }

  function setSnoozeHandlers(handlers) {
    snoozeHandlers = handlers;
    if (stack) place();
  }

  function insert(t) {
    root();
    list.insertBefore(t.el, position === 'top-right' ? list.children[0] : null);
  }

  function scrollToNewest() {
    list.scrollTop = position === 'top-right' ? 0 : list.scrollHeight;
    scrollAfterLayout = frame != null;
  }

  function setPosition(value) {
    position = value === 'bottom-right' ? value : 'top-right';
    if (!stack) return;
    stack.setAttribute('data-position', position);
    const ordered = position === 'top-right' ? [...live].reverse() : live;
    list.replaceChildren(...ordered.map((t) => t.el));
    stack.replaceChildren(...arranged());
    place();
    scrollToNewest();
  }

  function button(className, label, onClick) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = className;
    b.textContent = label;
    b.addEventListener('click', onClick);
    return b;
  }

  function label(b, text) {
    b.title = text;
    b.setAttribute('aria-label', text);
  }

  function iconButton(className, icon, text, onClick) {
    const b = button(`toast-head-button ${className}`, '', onClick);
    b.innerHTML = icon;
    label(b, text);
    return b;
  }

  function build(t, text, severity, { actions, duration, details, body: messageBody }) {
    const el = t.el || document.createElement('div');
    el.replaceChildren();
    const clocked = snoozeHandlers && t.snooze !== false;
    el.className = `toast toast-${severity}${clocked ? ' toast-snoozable' : ''}`;
    if (t.persistent) el.classList.toggle('toast-persistent');
    el.setAttribute('role', severity === 'error' || severity === 'warning' ? 'alert' : 'status');
    // × and the clock float in the top-right corner: the title wraps beside
    // them and everything below their height, actions included, runs full width.
    const controls = document.createElement('div');
    controls.className = 'toast-controls';
    el.append(controls);
    const body = document.createElement('div');
    body.className = 'toast-text';
    body.textContent = text;
    el.append(body);
    if (messageBody) {
      const content = document.createElement('div');
      content.className = 'toast-body';
      content.textContent = messageBody;
      el.append(content);
    }
    let more = null;
    if (details) {
      more = document.createElement('div');
      more.className = 'toast-details';
      more.textContent = details;
      more.hidden = true;
      el.append(more);
    }
    const row = document.createElement('div');
    row.className = 'toast-actions';
    for (const action of actions) {
      row.append(button(`toast-action${action.primary ? ' toast-action-primary' : ''}`, action.label, () => { dismiss(t, false); action.onClick(); }));
    }
    // Opening Details means the human is reading it: it then stays until closed.
    const expander = button('toast-action toast-more', 'Details', () => {
      const expanded = el.classList.toggle('expanded');
      expander.textContent = expanded ? 'Less' : 'Details';
      expander.setAttribute('aria-expanded', String(expanded));
      if (more) more.hidden = !expanded;
      if (expanded) { pause(t); t.remaining = Infinity; t.bar?.remove(); t.bar = null; }
    });
    expander.setAttribute('aria-expanded', 'false');
    expander.hidden = !details;
    row.append(expander);
    el.append(row);
    const close = button('toast-close', '', () => dismiss(t));
    close.innerHTML = X_ICON;
    close.setAttribute('aria-label', 'Dismiss');
    controls.append(close);
    t.closeButton = close;
    if (clocked) {
      const clock = button('toast-close toast-snooze', '', () => snoozeOne(t));
      clock.innerHTML = CLOCK_ICON;
      clock.title = snoozeHandlers.title();
      clock.setAttribute('aria-label', snoozeHandlers.title());
      controls.append(clock);
    }
    if (Number.isFinite(duration)) {
      const bar = document.createElement('div');
      bar.className = 'toast-progress';
      bar.style.animationDuration = `${duration}ms`;
      el.append(bar);
      t.bar = bar;
    }
    t.measure = () => { if (body.scrollHeight > body.clientHeight + 1) expander.hidden = false; };
    return el;
  }

  // The oldest of the least important goes first: a plain message before one
  // with actions, and an error last, so a 4th toast never silently drops an
  // error or an undo while a passing note is still up.
  function evict() {
    const transient = live.filter((t) => !t.persistent);
    const lowest = Math.min(...transient.map((t) => t.rank));
    dismiss(transient.find((t) => t.rank === lowest));
  }

  function show(text, isErr, opts) {
    const args = [text, isErr, opts];
    const severity = severityOf(isErr, opts);
    const actions = opts ? (opts.actions || (opts.label ? [opts] : [])) : [];
    const duration = opts?.duration ?? SEVERITY_MS[severity];
    const details = opts?.details ? String(opts.details) : '';
    text = String(text ?? '');
    const id = opts?.id ?? null;
    // The same message again restarts its toast instead of stacking a copy.
    const key = actions.length || details ? null : `${severity}\n${text}`;
    const same = live.find((t) => !t.persistent && ((id != null && t.id === id) || (key != null && t.key === key)));
    if (same) dismiss(same);
    for (const e of findParked(false, (e) => (id != null && e.id === id) || (key != null && e.key === key))) unpark(e);
    const snooze = opts?.snooze ?? null;
    const t = { id, key, snooze, args, rank: severity === 'error' ? 2 : actions.length ? 1 : 0, duration, remaining: duration, started: 0, timer: null, bar: null };
    t.el = build(t, text, severity, { actions, duration, details });
    while (live.filter((item) => !item.persistent).length >= MAX_TOASTS) evict();
    live.push(t);
    insert(t);
    place(true);
    scrollToNewest();
    t.measure();
    run(t);
    return t.el;
  }

  function showPersistent(id, options) {
    const { title, body, actions, onDismiss } = options;
    let t = live.find((item) => item.persistent && item.id === id);
    const [held] = findParked(true, (e) => e.id === id);
    if (!t && (held || snoozeHandlers?.allActive?.())) {
      if (held) held.options = options;
      else parked.push({ persistent: true, id, options });
      return;
    }
    const fresh = !t;
    if (!t) t = { id, persistent: true, snooze: null, duration: Infinity, remaining: Infinity, timer: null };
    t.options = options;
    t.onDismiss = onDismiss;
    t.el = build(t, title, 'info', { body, actions, duration: Infinity });
    if (fresh) {
      live.push(t);
      insert(t);
    }
    place(true);
    if (fresh) scrollToNewest();
    t.measure();
  }

  // A modal dialog opening goes into the top layer above the stack; follow it.
  function watch() {
    if (watching) return;
    watching = true;
    const RO = document.defaultView?.ResizeObserver ?? globalThis.ResizeObserver;
    if (RO) {
      listObserver ||= new RO(scheduleLayout);
      listObserver.observe(list);
    }
    document.defaultView?.addEventListener?.('resize', scheduleLayout);
    document.addEventListener?.('scroll', scheduleLayout, true);
    const MO = document.defaultView?.MutationObserver ?? globalThis.MutationObserver;
    if (!MO || !document.documentElement) return;
    modals.push(...(document.querySelectorAll?.('dialog:modal') ?? []));
    modalObserver ||= new MO((records) => {
      let changed = modals.some((d) => d.isConnected === false);
      for (const r of records) {
        if (r.type === 'childList') continue;
        const d = r.target;
        if (d.tagName !== 'DIALOG' || (r.attributeName && r.attributeName !== 'open')) continue;
        changed = true;
        const i = modals.indexOf(d);
        if (i >= 0) modals.splice(i, 1);
        if (d.open && d.isConnected !== false && d.matches(':modal')) modals.push(d);
      }
      if (changed && live.length) place(true);
      else scheduleLayout();
    });
    modalObserver.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['open', 'class', 'hidden'] });
  }

  function stopWatching() {
    if (!watching) return;
    watching = false;
    if (frame != null) cancelFrame?.(frame);
    frame = null;
    scrollAfterLayout = false;
    modalObserver?.disconnect?.();
    listObserver?.disconnect?.();
    modals.length = 0;
    document.defaultView?.removeEventListener?.('resize', scheduleLayout);
    document.removeEventListener?.('scroll', scheduleLayout, true);
  }

  const dismissId = (id, persistent = false) => {
    for (const e of findParked(persistent, (e) => e.id === id)) unpark(e);
    const t = live.find((x) => !!x.persistent === persistent && x.id === id);
    if (t) dismiss(t);
  };
  return { show, showPersistent, setPosition, setSnoozeHandlers, releaseHeld, setCollapsed, collapsed: () => collapsed, setOldest, oldest: () => oldest, dismiss: dismissId, dismissPersistent: (id) => dismissId(id, true), count: () => live.length, clear };
}

const shared = new WeakMap();
export function getToasts(document) {
  if (!shared.has(document)) shared.set(document, createToasts({ document }));
  return shared.get(document);
}

export function toast(text, isErr, opts) {
  getToasts(globalThis.document).show(text, isErr, opts);
}

export function dismissToast(id) {
  shared.get(globalThis.document)?.dismiss(id);
}

export function setToastSnoozeHandlers(handlers) {
  getToasts(globalThis.document).setSnoozeHandlers(handlers);
}

export function releaseHeldToasts() {
  getToasts(globalThis.document).releaseHeld();
}

export function setToastPosition(position) {
  getToasts(globalThis.document).setPosition(position);
}
