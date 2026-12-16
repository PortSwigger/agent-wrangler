// The "Needs you" view: a triage queue (list pane) and the selected item
// (detail pane), worked one item at a time: answering or dismissing moves on,
// and `n` jumps to the top item. The list shows Open, Closed or All (0.1.4,
// C2). A closed row opens read-only: what was asked, what was chosen, how and
// when it closed, with no buttons but the header's session link. At two panes
// an X (or Escape) closes the detail (C1).
//
// Two rules hold everywhere in this file:
// - Agent-written text (titles, option labels, notes, waitingFor, session and
//   task names) goes into the DOM with textContent only. The one exception is
//   the body, which goes through the board's sanitising api.ui.markdownPreview
//   into its own `.ibx-body` container.
// - The ~4 s graph tick patches in place. Queue rows are keyed (inbox-dom.js),
//   and the detail pane is rebuilt only when what it shows changes, so scroll,
//   focus and a half-typed answer survive a tick.
import { presentItems, loadPreferences, savePreferences } from './inbox-presentation.js';
import { ICONS, kindIcon } from './icons.js';
import { patchList, setText, setAttr, setClass } from './inbox-dom.js';
import { preferTerminal, temporarilyPreferTerminal, wantsTerminal } from './inbox-session-view.js';
import {
  queueOrder, closedOrder, closedAt, closedLabel, FILTERS, itemLabel, itemIconKey, isAlarm, isUrgent, guidanceFor,
  terminalText, resolvedLabel, waitingLabel, ageLabel, sessionMeta, sessionName, spawnedByLabel, inboxOf, isUnread,
  isFailed, nextAfter, answerPayload, hasDone, donePayload, deliveryProblem, causeOf, sendingLabel, closeNoticeLabel,
  displayOptions, hasQuestions, questionCount, questionsPayload, questionAnswerLines,
} from './inbox-model.js';

export { queueOrder } from './inbox-model.js';

const LEAVE_MS = 250;
const SEND_TIMEOUT_MS = 10000;
const DISMISS_WARNING = { open: 'The agent will be told it closed without an answer.', answered: 'The agent will not get your answer.' };
const TWO_PANES_PX = 900; // styles.css: the narrow layout is a container query below this
const FILTER_KEY = 'needsyou.filter';
let groupHeadingId = 0;

const EMPTY_TEXT = {
  open: 'Nothing needs you right now.',
  closed: 'Nothing closed in the last 24 hours.',
  all: 'Nothing in the last 24 hours.',
};
const LIST_LABEL = { open: 'Open items', closed: 'Closed items', all: 'All items' };

const SHELL_HTML = `
  <section class="ibx-list-pane" aria-label="Needs you queue">
    <header class="ibx-head">
      <h2 class="ibx-heading">Needs you</h2>
      <span class="ibx-count" hidden></span>
      <div class="ibx-filters" role="group" aria-label="Show">
        <button type="button" class="ibx-filter" data-filter="open" aria-pressed="true">Open</button>
        <button type="button" class="ibx-filter" data-filter="closed" aria-pressed="false">Closed</button>
        <button type="button" class="ibx-filter" data-filter="all" aria-pressed="false">All</button>
      </div>
      <div class="ibx-presentation" role="group" aria-label="List presentation">
        <label>Group <select class="ibx-group"><option value="none">None</option><option value="task">Task</option><option value="type">Type</option></select></label>
        <label>Sort <select class="ibx-sort"><option value="recommended">Recommended</option><option value="type">Type</option><option value="waiting">Time waiting</option></select></label>
        <label>Direction <select class="ibx-direction"><option value="asc">Asc</option><option value="desc">Desc</option></select></label>
      </div>
    </header>
    <div class="ibx-queue" role="listbox" tabindex="-1" aria-label="Open items"></div>
    <p class="ibx-empty" role="status">Nothing needs you right now.</p>
  </section>
  <section class="ibx-detail-pane" aria-label="Selected item">
    <button type="button" class="ibx-btn ibx-back">${ICONS.back}<span>Back</span></button>
    <div class="ibx-detail"></div>
    <div class="ibx-terminal" hidden></div>
  </section>`;

// Resolved, or answered and still on its way: nothing left to do but look.
const isReadOnly = (item) => item.state !== 'open' && !isFailed(item);

// The remembered filter (per browser). Storage can be missing or throw (a
// private window, blocked site data): then it is Open, and nothing is kept.
function loadFilter(storage) {
  try {
    const v = storage?.getItem(FILTER_KEY);
    return FILTERS.includes(v) ? v : 'open';
  } catch { return 'open'; }
}

function saveFilter(storage, filter) {
  try { storage?.setItem(FILTER_KEY, filter); } catch { /* not remembered, still shown */ }
}

function isTyping(target) {
  return Boolean(target?.closest?.('textarea, input, select, [contenteditable=""], [contenteditable="true"]'));
}

export function createInboxView(el, api, {
  now = () => Date.now(), leaveMs = LEAVE_MS, schedule = setTimeout, cancel = clearTimeout,
  twoPanes = null, storage,
} = {}) {
  const doc = el.ownerDocument;
  if (storage === undefined) {
    try { storage = doc.defaultView?.localStorage ?? null; } catch { storage = null; }
  }
  const root = doc.createElement('div');
  root.className = 'ibx-root';
  root.tabIndex = -1;
  root.innerHTML = SHELL_HTML;
  el.appendChild(root);

  const isTwoPanes = twoPanes || (() => root.clientWidth >= TWO_PANES_PX);
  const q = (sel) => root.querySelector(sel);
  const countEl = q('.ibx-count');
  const queueEl = q('.ibx-queue');
  const emptyEl = q('.ibx-empty');
  const filterBtns = [...root.querySelectorAll('.ibx-filter')];
  const detailEl = q('.ibx-detail');
  const terminalEl = q('.ibx-terminal');
  const backBtn = q('.ibx-back');

  let graph = null;
  let items = [];
  let order = []; // the open queue
  let closed = []; // closed items, newest close first
  let prevOrderIds = [];
  let filter = loadFilter(storage);
  let preferences = loadPreferences(storage);
  let selectedId = null;
  // The selection is the list's first item, picked for a two-pane layout,
  // not one the human opened: it is not marked read, and `n` starts on it.
  let autoPicked = false;
  let detailRequested = false;
  // The human closed the detail (C1): no auto-pick until they pick a row,
  // press n, or a new item arrives.
  let userClosed = false;
  const seenIds = new Set();
  let pendingId = null;
  let detailOpen = false;
  let wantFocus = false;
  let confirming = null;
  let detailKey = null;
  let terminal = null; // { id, sessionId, handle }
  let terminalPreference = null;
  let terminalAttempted = false;
  let disposed = false;
  let pageHidden = false;
  const readSent = new Set();
  const drafts = new Map();
  // What each request said when last seen, and the ones that changed under an
  // answer the human had started: that answer is never silently sent against
  // the new text (the server's revision guard backs this up).
  const askedText = new Map();
  const changedUnder = new Set();
  const sending = new Map(); // id -> { stamp, state, timer, optionId }
  // A request with questions: which step is showing and what was picked or
  // skipped, per item. Notes live in `drafts` under noteKey.
  const steps = new Map(); // id -> { step, picks: { qid: optionId }, skipped: { qid: true } }

  const byId = (id) => items.find((i) => i.id === id) || null;
  const selected = () => (selectedId ? order.find((i) => i.id === selectedId) || closed.find((i) => i.id === selectedId) || null : null);
  const selectable = (id) => order.some((i) => i.id === id) || closed.some((i) => i.id === id);
  // The list showing, which is also what j/k walk.
  const groupsFor = (f) => presentItems(items, graph, f, preferences);
  const orderedOpen = () => groupsFor('open').flatMap((g) => g.items);
  const shown = () => groupsFor(filter).flatMap((g) => g.items);
  const isShown = (id) => shown().some((i) => i.id === id);
  const visible = () => !disposed && !pageHidden && root.isConnected && !el.closest('.hidden, [hidden]');

  // ── queue rows ──────────────────────────────────────────────────────────
  function createRow() {
    const row = doc.createElement('div');
    row.setAttribute('role', 'option');
    row.tabIndex = -1;
    row.innerHTML = `
      <span class="ibx-row-kind"><span class="ibx-row-icon"></span><span class="ibx-row-kind-label"></span></span>
      <span class="ibx-row-main"><span class="ibx-row-title"></span><span class="ibx-row-meta"></span></span>
      <span class="ibx-row-side"><span class="ibx-dot" aria-hidden="true"></span><span class="ibx-tag ibx-tag-urgent"></span><span class="ibx-tag ibx-tag-failed"></span><span class="ibx-closed-reason"></span><span class="ibx-row-age"></span></span>`;
    return row;
  }

  // The kind column: a cause icon and label for a status item, else the kind's.
  function updateKind(row, item) {
    const icon = row.querySelector('.ibx-row-icon');
    const key = itemIconKey(item);
    if (icon.dataset.kind !== key) { icon.innerHTML = kindIcon(key); icon.dataset.kind = key; }
    setText(row.querySelector('.ibx-row-kind-label'), itemLabel(item));
  }

  function rowClass(item, extra = []) {
    return ['ibx-row', ...extra, `ibx-kind-${item.kind}`, isAlarm(item) ? 'ibx-alarm' : '',
      item.id === selectedId ? 'ibx-selected' : ''].filter(Boolean).join(' ');
  }

  // One row layout for both: an open row has its dot, tags and waiting age; a
  // closed row, toned down, has how it closed and "closed 5m ago" (C2).
  function updateRow(row, item) {
    const failed = isFailed(item);
    const unread = isUnread(item);
    const done = isReadOnly(item);
    setClass(row, rowClass(item, [unread ? 'ibx-unread' : '', failed ? 'ibx-failed' : '', done ? 'ibx-closed-row' : '']));
    row.dataset.id = item.id;
    setAttr(row, 'aria-selected', String(item.id === selectedId));
    updateKind(row, item);
    const title = row.querySelector('.ibx-row-title');
    setText(title, item.title);
    setAttr(title, 'title', item.title);
    setText(row.querySelector('.ibx-row-meta'), [sessionMeta(graph, item), spawnedByLabel(graph, item)].filter(Boolean).join(' · '));
    setText(row.querySelector('.ibx-tag-urgent'), isUrgent(item) && !failed && !done ? 'Urgent' : '');
    setText(row.querySelector('.ibx-tag-failed'), failed ? 'Not delivered' : '');
    // "sending" is the age itself, so it is not said twice.
    const reason = row.querySelector('.ibx-closed-reason');
    setText(reason, done && item.state === 'resolved' ? resolvedLabel(item) : '');
    setAttr(reason, 'title', done && item.resolvedNote ? item.resolvedNote : null);
    setText(row.querySelector('.ibx-row-age'), done ? closedLabel(item, now()) : waitingLabel(item, now()));
    setAttr(row.querySelector('.ibx-dot'), 'title', unread ? 'Unread' : null);
  }

  function renderList(groups) {
    const active = doc.activeElement;
    const focusedRow = queueEl.contains(active);
    const rows = new Map([...queueEl.querySelectorAll('.ibx-row')].map((row) => [row.dataset.ibxKey, row]));
    const patchRows = (target, entries) => {
      for (const item of entries) {
        const row = rows.get(item.id);
        if (row && row.parentElement !== target) target.appendChild(row);
      }
      patchList(target, entries, { key: (i) => i.id, create: createRow, update: updateRow, leaveMs, schedule });
    };
    if (preferences.group === 'none') {
      patchRows(queueEl, groups.flatMap((g) => g.items));
      for (const group of queueEl.querySelectorAll('.ibx-item-group')) group.remove();
    } else {
      const wrappers = new Map([...queueEl.querySelectorAll('.ibx-item-group')].map((node) => [node.dataset.ibxKey, node]));
      for (const group of groups) {
        let wrapper = wrappers.get(group.key);
        if (!wrapper) {
          wrapper = make('div', 'ibx-item-group');
          wrapper.dataset.ibxKey = group.key;
          const heading = make('h3', 'ibx-group-heading');
          heading.setAttribute('role', 'presentation');
          heading.id = `ibx-group-heading-${++groupHeadingId}`;
          const list = make('div', 'ibx-group-items');
          list.setAttribute('role', 'group');
          list.setAttribute('aria-labelledby', heading.id);
          wrapper.setAttribute('role', 'presentation');
          wrapper.append(heading, list);
          wrappers.set(group.key, wrapper);
        }
        setText(wrapper.querySelector('.ibx-group-heading'), group.label);
        patchRows(wrapper.querySelector('.ibx-group-items'), group.items);
      }
      patchList(queueEl, groups, { key: (g) => g.key, create: (g) => wrappers.get(g.key), update: () => {} });
    }
    if (focusedRow && active.isConnected && doc.activeElement !== active) active.focus({ preventScroll: true });
  }

  // The head's age: how long a live item has waited, or when a read-only one
  // was asked.
  const headAge = (item) => (isReadOnly(item) ? `asked ${ageLabel(item.createdAt, now())} ago` : waitingLabel(item, now()));

  // ── detail pane ─────────────────────────────────────────────────────────
  function make(tag, className, text) {
    const n = doc.createElement(tag);
    if (className) n.className = className;
    if (text != null) n.textContent = text;
    return n;
  }

  function button(className, label, onClick, { disabled = false, title } = {}) {
    const b = make('button', `ibx-btn ${className}`, label);
    b.type = 'button';
    b.disabled = disabled;
    if (title) b.title = title;
    b.addEventListener('click', onClick);
    return b;
  }

  function renderDetailKey(item) {
    if (!item) return 'none';
    const s = inboxOf(graph)?.sessions?.[item.sessionId];
    return JSON.stringify([isTwoPanes(), item.id, item.kind, item.source, item.title, item.body, item.options, item.questions, stepsKey(item), item.allowFreeText,
      item.state, item.resolvedReason, item.answer, item.closeNotice, item.status, item.revision, changedUnder.has(item.id), item.blocking, item.urgency, s?.name, s?.taskName, sessionMeta(graph, item),
      isFailed(item) ? deliveryProblem(graph, item).text : null,
      spawnedByLabel(graph, item), confirming === item.id, sending.get(item.id)?.optionId ?? sending.has(item.id), terminal?.id === item.id]);
  }

  function renderDetail() {
    const item = selected();
    setClass(root, ['ibx-root', detailOpen && item ? 'ibx-detail-open' : ''].filter(Boolean).join(' '));
    syncTerminal(item);
    const key = renderDetailKey(item);
    if (key === detailKey) {
      const age = detailEl.querySelector('.ibx-d-age');
      if (age && item) setText(age, headAge(item));
      const closedAge = detailEl.querySelector('.ibx-d-closed-age');
      if (closedAge && item) setText(closedAge, `${ageLabel(closedAt(item), now())} ago`);
      if (!item) setText(detailEl.querySelector('.ibx-d-placeholder'), placeholderText());
      return;
    }
    detailKey = key;
    const active = doc.activeElement;
    const hadFocus = detailEl.contains(active);
    const focusRole = hadFocus ? active.dataset?.ibxRole || null : null;
    const caret = hadFocus && active.tagName === 'TEXTAREA' ? [active.selectionStart, active.selectionEnd] : null;
    detailEl.replaceChildren();
    if (!item) {
      detailEl.appendChild(make('p', 'ibx-d-placeholder', placeholderText()));
      return;
    }
    detailEl.appendChild(detailHead(item));
    if (item.source === 'status') statusText(item);
    else if (item.body) {
      const body = make('div', 'ibx-body chat-prose');
      body.innerHTML = api.ui?.markdownPreview ? api.ui.markdownPreview(item.body) : '';
      detailEl.appendChild(body);
    }
    if (isReadOnly(item)) detailEl.appendChild(readOnlyDetail(item));
    else if (item.source === 'status') detailEl.appendChild(statusActions(item));
    else if (item.state === 'open') detailEl.appendChild(agentOpenActions(item));
    else detailEl.appendChild(agentAnsweredActions(item));
    if (focusRole) {
      const target = detailEl.querySelector(`[data-ibx-role="${focusRole}"]`);
      if (target && !target.disabled) {
        target.focus({ preventScroll: true });
        if (caret && target.tagName === 'TEXTAREA') target.setSelectionRange(caret[0], caret[1]);
      } else root.focus({ preventScroll: true });
    }
  }

  // A status item: what to do (one sentence per cause), then what the
  // terminal said, once. reconcile stores it as escaped markdown, so it goes
  // through the board's sanitiser like any other body.
  function placeholderText() {
    return shown().length ? 'Select an item, or press n for the top one.' : '';
  }

  function statusText(item) {
    if (!isReadOnly(item)) detailEl.appendChild(make('p', 'ibx-d-guidance', guidanceFor(item)));
    const said = terminalText(item);
    if (!said) return;
    const box = make('section', 'ibx-from-terminal');
    box.setAttribute('aria-label', 'From the terminal');
    box.appendChild(make('h4', 'ibx-from-terminal-head', 'From the terminal'));
    const body = make('div', 'ibx-body ibx-terminal-text chat-prose');
    body.innerHTML = api.ui?.markdownPreview ? api.ui.markdownPreview(said) : '';
    box.appendChild(body);
    detailEl.appendChild(box);
  }

  function detailHead(item) {
    const head = make('header', 'ibx-d-head');
    const kinds = make('div', 'ibx-d-kinds');
    const kind = make('span', `ibx-d-kind ibx-kind-${item.kind}${isAlarm(item) ? ' ibx-alarm' : ''}`);
    kind.innerHTML = kindIcon(itemIconKey(item));
    kind.appendChild(make('span', null, itemLabel(item)));
    kinds.appendChild(kind);
    if (isUrgent(item) && !isReadOnly(item)) kinds.appendChild(make('span', 'ibx-tag ibx-tag-urgent', 'Urgent'));
    // Two panes only: at one pane, Back does this (C1).
    if (isTwoPanes()) {
      const x = button('ibx-close', '', () => closeDetail(), { title: 'Close (Esc)' });
      x.innerHTML = ICONS.close;
      x.setAttribute('aria-label', 'Close');
      x.dataset.ibxRole = 'close';
      kinds.appendChild(x);
    }
    head.appendChild(kinds);
    head.appendChild(make('h3', 'ibx-d-title', item.title));
    const meta = make('div', 'ibx-d-meta');
    const sessionBtn = button('ibx-link ibx-d-session', sessionName(graph, item.sessionId), () => openSession(item), { title: 'Open session' });
    meta.appendChild(sessionBtn);
    const task = inboxOf(graph)?.sessions?.[item.sessionId]?.taskName;
    if (task) meta.appendChild(make('span', 'ibx-d-task', task));
    meta.appendChild(make('span', 'ibx-d-age', headAge(item)));
    head.appendChild(meta);
    const spawned = spawnedByLabel(graph, item);
    if (spawned) head.appendChild(make('div', 'ibx-d-spawned', spawned));
    if (item.source === 'agent' && item.state === 'open' && !item.blocking) {
      head.appendChild(make('p', 'ibx-d-working', 'The agent is still working.'));
    }
    return head;
  }

  function dismissControls(item, actions, { primary = false } = {}) {
    if (confirming === item.id) {
      const box = make('div', 'ibx-confirm');
      box.appendChild(make('p', 'ibx-confirm-text', DISMISS_WARNING[item.state] ?? DISMISS_WARNING.answered));
      const yes = button('ibx-danger ibx-confirm-yes', 'Dismiss', () => dismiss(item));
      yes.dataset.ibxRole = 'confirm-yes';
      const no = button('ibx-confirm-no', 'Cancel', () => { confirming = null; renderDetail(); focusRole('dismiss'); });
      no.dataset.ibxRole = 'confirm-no';
      box.append(yes, no);
      actions.appendChild(box);
      return;
    }
    const b = button(`${primary ? 'ibx-primary ' : ''}ibx-dismiss`, 'Dismiss', () => startDismiss(), { disabled: sending.has(item.id), title: 'Dismiss (e)' });
    b.dataset.ibxRole = 'dismiss';
    if (primary) { b.classList.add('ibx-lead'); actions.prepend(b); } else actions.appendChild(b);
  }

  function statusActions(item) {
    const wrap = make('div', 'ibx-d-status');
    const actions = make('div', 'ibx-actions');
    const open = button('ibx-primary ibx-open-session', 'Open session', () => openSession(item));
    open.dataset.ibxRole = 'primary';
    actions.appendChild(open);
    if (typeof api.mountSession === 'function') {
      const on = terminal?.id === item.id;
      const t = button('ibx-terminal-toggle', on ? 'Hide terminal' : 'Show terminal here', () => toggleTerminal(item));
      t.setAttribute('aria-pressed', String(on));
      t.dataset.ibxRole = 'terminal';
      actions.appendChild(t);
    }
    dismissControls(item, actions);
    wrap.appendChild(actions);
    return wrap;
  }

  function optionLabel(opt, className = 'ibx-option-text') {
    const text = make('span', className);
    const head = make('span', 'ibx-option-head');
    head.appendChild(make('span', 'ibx-option-label', opt.label));
    if (opt.recommended) head.appendChild(make('span', 'ibx-tag ibx-tag-recommended', 'Recommended'));
    text.appendChild(head);
    if (opt.description) text.appendChild(make('span', 'ibx-option-desc', opt.description));
    return text;
  }

  // One click on an option answers, with any note typed below it. Send is for
  // an answer in the human's own words.
  function agentOpenActions(item) {
    if (hasQuestions(item)) return questionSteps(item);
    const wrap = make('div', 'ibx-d-answer');
    const busy = sending.has(item.id);
    const changed = changedUnder.has(item.id);
    if (changed) wrap.appendChild(make('p', 'ibx-changed', 'The agent changed this request after you started answering. Check your answer still fits before you send it.'));
    const sentOption = sending.get(item.id)?.optionId ?? null;
    const options = displayOptions(item);
    if (options.length) {
      const group = make('div', 'ibx-options');
      group.setAttribute('role', 'group');
      group.setAttribute('aria-label', 'Answer with one click');
      options.forEach((opt, i) => {
        const b = make('button', `ibx-option${opt.recommended ? ' ibx-option-recommended' : ''}`);
        b.type = 'button';
        b.disabled = busy;
        b.dataset.ibxRole = `option-${i + 1}`;
        b.dataset.optionId = opt.id;
        if (sentOption === opt.id) b.classList.add('ibx-chosen');
        b.appendChild(make('span', 'ibx-option-num', String(i + 1)));
        b.appendChild(optionLabel(opt));
        if (sentOption === opt.id) b.appendChild(make('span', 'ibx-option-sending', 'Sending…'));
        b.addEventListener('click', () => answerWith(item, opt.id));
        group.appendChild(b);
      });
      wrap.appendChild(group);
    }
    const done = hasDone(item);
    const field = make('div', 'ibx-field');
    const ta = make('textarea', 'ibx-text');
    ta.id = `ibx-text-${item.id}`;
    const label = make('label', 'ibx-text-label', options.length ? 'Add a note before choosing, or answer in your own words' : done ? 'Add a note (optional)' : 'Your answer');
    label.htmlFor = ta.id;
    ta.rows = options.length ? 2 : 3;
    ta.maxLength = 4000;
    ta.disabled = busy;
    ta.dataset.ibxRole = 'text';
    ta.value = drafts.get(item.id) || '';
    ta.addEventListener('input', () => {
      drafts.set(item.id, ta.value);
      if (changedUnder.delete(item.id)) {
        detailEl.querySelector('.ibx-changed')?.remove();
        const b = detailEl.querySelector('.ibx-send');
        if (b) b.textContent = 'Send';
      }
      const send = detailEl.querySelector('.ibx-send');
      if (send) send.disabled = busy || !answerPayload(item, { text: ta.value });
    });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); send(item); }
    });
    field.append(label, ta);
    wrap.appendChild(field);
    const actions = make('div', 'ibx-actions');
    if (done) {
      const doneBtn = button('ibx-primary ibx-done', 'Done', () => sendDone(item), { disabled: busy, title: 'Tell the agent it is done' });
      doneBtn.dataset.ibxRole = 'done';
      actions.appendChild(doneBtn);
    }
    const payload = answerPayload(item, { text: drafts.get(item.id) || '' });
    const sendLabel = busy && !sentOption ? 'Sending…' : changed ? 'Send anyway' : 'Send';
    const sendBtn = button(`${done || options.length ? '' : 'ibx-primary '}ibx-send`, sendLabel, () => send(item), { disabled: busy || !payload });
    sendBtn.dataset.ibxRole = 'send';
    actions.appendChild(sendBtn);
    actions.appendChild(make('span', 'ibx-hint', '⌘/Ctrl+Enter sends'));
    dismissControls(item, actions);
    wrap.appendChild(actions);
    return wrap;
  }

  // ── a request with questions ────────────────────────────────────────────
  // One question at a time, then a review step that sends every answer at
  // once. Clicking an option picks it and moves on; only Submit answers sends.
  function noteKey(item, q) { return `${item.id}:q:${q.id}`; }

  function stepsFor(item) {
    let form = steps.get(item.id);
    // Keyed by agent-chosen question ids, so no prototype: an id such as
    // `constructor` must not read as already skipped or picked.
    if (!form) steps.set(item.id, (form = { step: 0, picks: Object.create(null), skipped: Object.create(null) }));
    for (const [qid, optionId] of Object.entries(form.picks)) {
      const q = item.questions.find((x) => x.id === qid);
      if (!q?.options.some((o) => o.id === optionId)) delete form.picks[qid];
    }
    for (const qid of Object.keys(form.skipped)) if (!item.questions.some((x) => x.id === qid)) delete form.skipped[qid];
    form.step = Math.max(0, Math.min(form.step, item.questions.length));
    return form;
  }

  function stepsKey(item) {
    if (!hasQuestions(item) || item.state !== 'open') return null;
    const form = stepsFor(item);
    return [form.step, form.picks, form.skipped];
  }

  function answersFor(item) {
    const form = stepsFor(item);
    return item.questions.map((q) => {
      if (form.skipped[q.id]) return { questionId: q.id, optionId: null, text: null };
      const text = (drafts.get(noteKey(item, q)) || '').trim();
      return { questionId: q.id, optionId: form.picks[q.id] ?? null, text: text || null };
    });
  }

  // Whether the human has started on it: a pick, a skip or a note.
  function startedAnswering(item) {
    if (drafts.get(item.id)?.trim()) return true;
    if (!hasQuestions(item)) return false;
    const form = steps.get(item.id);
    if (form && (form.step || Object.keys(form.picks).length || Object.keys(form.skipped).length)) return true;
    return item.questions.some((q) => drafts.get(noteKey(item, q))?.trim());
  }

  function goToStep(item, step) {
    const form = stepsFor(item);
    form.step = Math.max(0, Math.min(step, item.questions.length));
    renderDetail();
    focusRole('step-title');
  }

  function pickOption(item, q, optionId) {
    if (sending.has(item.id)) return;
    const form = stepsFor(item);
    form.picks[q.id] = optionId;
    delete form.skipped[q.id];
    goToStep(item, form.step + 1);
  }

  function skipQuestion(item, q) {
    const form = stepsFor(item);
    delete form.picks[q.id];
    form.skipped[q.id] = true;
    goToStep(item, form.step + 1);
  }

  function stepProgress(item, form, answers) {
    const n = item.questions.length;
    const review = form.step >= n;
    const box = make('div', 'ibx-progress');
    box.appendChild(make('span', 'ibx-progress-text', review ? `Review · ${questionCount(item)}` : `Question ${form.step + 1} of ${n}`));
    const dots = make('ol', 'ibx-dots');
    dots.setAttribute('aria-hidden', 'true');
    item.questions.forEach((q, i) => {
      const state = i === form.step ? 'ibx-dot-current' : answers[i].optionId || answers[i].text ? 'ibx-dot-answered' : form.skipped[q.id] ? 'ibx-dot-skipped' : '';
      dots.appendChild(make('li', ['ibx-step-dot', state].filter(Boolean).join(' ')));
    });
    dots.appendChild(make('li', `ibx-step-dot ibx-dot-review${review ? ' ibx-dot-current' : ''}`));
    box.appendChild(dots);
    return box;
  }

  function stepTitle(text) {
    const h = make('h4', 'ibx-q-title', text);
    h.tabIndex = -1;
    h.dataset.ibxRole = 'step-title';
    return h;
  }

  function questionSteps(item) {
    const wrap = make('div', 'ibx-d-answer ibx-steps');
    const form = stepsFor(item);
    const answers = answersFor(item);
    if (changedUnder.has(item.id)) wrap.appendChild(make('p', 'ibx-changed', 'The agent changed this request after you started answering. Check your answers still fit before you send them.'));
    wrap.appendChild(stepProgress(item, form, answers));
    if (form.step >= item.questions.length) reviewStep(item, wrap, answers);
    else questionStep(item, wrap, form);
    return wrap;
  }

  function questionStep(item, wrap, form) {
    const q = item.questions[form.step];
    const busy = sending.has(item.id);
    const section = make('section', 'ibx-step');
    section.setAttribute('aria-label', `Question ${form.step + 1} of ${item.questions.length}`);
    section.appendChild(stepTitle(q.title));
    if (q.body) {
      const body = make('div', 'ibx-body ibx-q-body chat-prose');
      body.innerHTML = api.ui?.markdownPreview ? api.ui.markdownPreview(q.body) : '';
      section.appendChild(body);
    }
    const picked = form.skipped[q.id] ? null : form.picks[q.id] ?? null;
    const group = make('div', 'ibx-options');
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', `Options for ${q.title}`);
    displayOptions(q).forEach((opt, i) => {
      const b = make('button', `ibx-option${opt.recommended ? ' ibx-option-recommended' : ''}${picked === opt.id ? ' ibx-chosen' : ''}`);
      b.type = 'button';
      b.disabled = busy;
      b.dataset.ibxRole = `option-${i + 1}`;
      b.dataset.optionId = opt.id;
      b.setAttribute('aria-pressed', String(picked === opt.id));
      b.appendChild(make('span', 'ibx-option-num', picked === opt.id ? '✓' : String(i + 1)));
      b.appendChild(optionLabel(opt));
      b.addEventListener('click', () => pickOption(item, q, opt.id));
      group.appendChild(b);
    });
    section.appendChild(group);
    const field = make('div', 'ibx-field');
    const ta = make('textarea', 'ibx-text');
    ta.id = `ibx-text-${item.id}-${q.id}`;
    const label = make('label', 'ibx-text-label', picked ? 'Add a note (optional)' : 'Or answer in your own words');
    label.htmlFor = ta.id;
    ta.rows = 2;
    ta.maxLength = 4000;
    ta.disabled = busy;
    ta.dataset.ibxRole = 'text';
    ta.value = drafts.get(noteKey(item, q)) || '';
    ta.addEventListener('input', () => {
      drafts.set(noteKey(item, q), ta.value);
      if (ta.value.trim() && form.skipped[q.id]) {
        delete form.skipped[q.id];
        detailEl.querySelector('.ibx-skipped')?.remove();
      }
    });
    ta.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.stopPropagation(); goToStep(item, form.step + 1); }
    });
    field.append(label, ta);
    section.appendChild(field);
    if (form.skipped[q.id]) section.appendChild(make('p', 'ibx-skipped', 'Skipped. Pick an option or write an answer to include it.'));
    wrap.appendChild(section);
    const last = form.step === item.questions.length - 1;
    const actions = make('div', 'ibx-actions');
    const back = button('ibx-step-back', '‹ Back', () => goToStep(item, form.step - 1), { disabled: form.step === 0 });
    back.dataset.ibxRole = 'back';
    const skip = button('ibx-step-skip', 'Skip question', () => skipQuestion(item, q), { disabled: busy });
    skip.dataset.ibxRole = 'skip';
    const next = button('ibx-primary ibx-step-next', last ? 'Review answers ›' : 'Next ›', () => goToStep(item, form.step + 1));
    next.dataset.ibxRole = 'next';
    actions.append(back, skip, next);
    actions.appendChild(make('span', 'ibx-hint', '⌘/Ctrl+Enter moves on'));
    dismissControls(item, actions);
    wrap.appendChild(actions);
  }

  function reviewStep(item, wrap, answers) {
    const busy = sending.has(item.id);
    const section = make('section', 'ibx-step ibx-review');
    section.setAttribute('aria-label', 'Review your answers');
    section.appendChild(stepTitle('Review your answers'));
    section.appendChild(questionsSummary(item, answers, { change: !busy }));
    const any = answers.some((a) => a.optionId || a.text);
    if (!any) section.appendChild(make('p', 'ibx-changed', 'Answer at least one question, or dismiss the request.'));
    wrap.appendChild(section);
    const actions = make('div', 'ibx-actions');
    const back = button('ibx-step-back', '‹ Back', () => goToStep(item, item.questions.length - 1), { disabled: busy });
    back.dataset.ibxRole = 'back';
    const label = busy ? 'Sending…' : changedUnder.has(item.id) ? 'Submit anyway' : 'Submit answers';
    const submit = button('ibx-primary ibx-submit', label, () => submitAnswers(item), { disabled: busy || !questionsPayload(item, answers) });
    submit.dataset.ibxRole = 'submit';
    actions.append(back, submit);
    dismissControls(item, actions);
    wrap.appendChild(actions);
  }

  // Each question with what was answered, or Skipped. `answers` is null for
  // a request that closed unanswered.
  function questionsSummary(item, answers, { change = false } = {}) {
    const list = make('ol', 'ibx-summary');
    list.setAttribute('aria-label', 'Answers');
    item.questions.forEach((q, i) => {
      const li = make('li', 'ibx-summary-item');
      const head = make('div', 'ibx-summary-head');
      head.appendChild(make('strong', 'ibx-summary-title', q.title));
      if (change) {
        const b = button('ibx-link ibx-summary-change', 'Change', () => goToStep(item, i));
        b.setAttribute('aria-label', `Change answer to ${q.title}`);
        head.appendChild(b);
      }
      li.appendChild(head);
      if (answers) {
        const lines = questionAnswerLines(q, answers.find((a) => a.questionId === q.id));
        if (lines) for (const line of lines) li.appendChild(make('p', 'ibx-summary-line', line));
        else li.appendChild(make('p', 'ibx-summary-line ibx-summary-skipped', 'Skipped'));
      }
      list.appendChild(li);
    });
    return list;
  }

  function submitAnswers(item) {
    const current = answerable(item);
    if (!current) return;
    const payload = questionsPayload(current, answersFor(current));
    if (!payload) return;
    changedUnder.delete(item.id);
    markSending(current);
    api.send(payload);
    renderDetail();
  }

  // Only a failed delivery gets here; a sending or resolved item is read-only.
  function agentAnsweredActions(item) {
    const wrap = make('div', 'ibx-d-answered');
    const a = item.answer || {};
    if (hasQuestions(item)) wrap.appendChild(questionsSummary(item, a.answers));
    else {
      const opt = displayOptions(item).find((o) => o.id === a.optionId);
      if (opt) wrap.appendChild(make('p', 'ibx-answer-choice', `You chose: ${opt.label}`));
      if (a.text) wrap.appendChild(make('p', 'ibx-answer-note', `Note: ${a.text}`));
    }
    const problem = deliveryProblem(graph, item);
    wrap.appendChild(make('p', 'ibx-delivery ibx-delivery-failed', problem.text));
    const actions = make('div', 'ibx-actions');
    const busy = sending.has(item.id);
    // Retrying an archived session can't work until it is restored, so there
    // Dismiss leads and Retry stays for after a restore.
    const label = problem.uncertain ? 'Send again' : 'Retry';
    const retry = button(`${problem.archived ? '' : 'ibx-primary '}ibx-retry`, busy ? 'Retrying…' : label, () => retryItem(item), { disabled: busy });
    if (!problem.archived) retry.dataset.ibxRole = 'primary';
    actions.appendChild(retry);
    dismissControls(item, actions, { primary: problem.archived });
    wrap.appendChild(actions);
    return wrap;
  }

  // A resolved (or still-sending) item: what was asked and how it ended.
  // Nothing here can answer, dismiss or retry.
  function readOnlyDetail(item) {
    const wrap = make('div', 'ibx-d-readonly');
    const a = item.answer || {};
    if (hasQuestions(item)) wrap.appendChild(questionsSummary(item, a.answers));
    if (item.options.length) {
      const list = make('ul', 'ibx-ro-options');
      list.setAttribute('aria-label', 'Options');
      for (const opt of displayOptions(item)) {
        const chosen = a.optionId === opt.id;
        const li = make('li', `ibx-ro-option${chosen ? ' ibx-chosen' : ''}`);
        li.appendChild(optionLabel(opt));
        if (chosen) li.appendChild(make('span', 'ibx-ro-chosen', 'Your choice'));
        list.appendChild(li);
      }
      wrap.appendChild(list);
    }
    if (a.text) wrap.appendChild(make('p', 'ibx-answer-note', `Your note: ${a.text}`));

    const closed = make('p', 'ibx-d-closed');
    const how = item.state === 'answered' ? sendingLabel(item) : `Closed: ${resolvedLabel(item)}`;
    closed.appendChild(make('span', 'ibx-d-closed-reason', how));
    if (item.state === 'resolved' && item.resolvedNote) {
      closed.appendChild(doc.createTextNode(': '));
      closed.appendChild(make('span', 'ibx-d-closed-note', item.resolvedNote));
    }
    closed.appendChild(doc.createTextNode(' · '));
    const when = closedAt(item);
    const at = make('time', 'ibx-d-closed-at', new Date(when).toLocaleString());
    at.setAttribute('datetime', new Date(when).toISOString());
    closed.appendChild(at);
    closed.appendChild(doc.createTextNode(' ('));
    closed.appendChild(make('span', 'ibx-d-closed-age', `${ageLabel(when, now())} ago`));
    closed.appendChild(doc.createTextNode(')'));
    wrap.appendChild(closed);
    const told = closeNoticeLabel(item);
    if (told) wrap.appendChild(make('p', 'ibx-d-notice', told));
    return wrap;
  }

  // ── actions ─────────────────────────────────────────────────────────────
  function findRow(list, id) {
    return list.querySelector(`.ibx-row[data-id="${CSS_escape(id)}"]:not(.ibx-leaving)`);
  }

  function markSending(item, optionId = null) {
    const prev = sending.get(item.id);
    if (prev) cancel(prev.timer);
    const timer = schedule(() => { sending.delete(item.id); renderDetail(); }, SEND_TIMEOUT_MS);
    sending.set(item.id, { stamp: item.updatedAt, state: item.state, timer, optionId });
  }

  // The item as the latest graph has it, if it still asks what was shown: a
  // re-ask with the same content stays answerable, a changed one does not.
  const asked = (item) => JSON.stringify([item.kind, item.title, item.body, item.options, item.questions]);
  const answerable = (item) => {
    const current = byId(item.id);
    return current && current.source === 'agent' && current.state === 'open' && !sending.has(item.id)
      && asked(current) === asked(item) ? current : null;
  };

  function send(item) {
    const current = answerable(item);
    if (!current) return;
    const payload = answerPayload(current, { text: drafts.get(item.id) || '' });
    if (!payload) return;
    changedUnder.delete(item.id);
    markSending(current);
    api.send(payload);
    renderDetail();
  }

  function answerWith(item, optionId) {
    const current = answerable(item);
    if (!current) return;
    const payload = answerPayload(current, { optionId, text: drafts.get(item.id) || '' });
    if (!payload) return;
    changedUnder.delete(item.id);
    markSending(current, optionId);
    api.send(payload);
    renderDetail();
  }

  function sendDone(item) {
    const current = answerable(item);
    if (!current) return;
    const payload = donePayload(current, drafts.get(item.id) || '');
    if (!payload) return;
    markSending(current);
    api.send(payload);
    renderDetail();
  }

  function retryItem(item) {
    if (sending.has(item.id)) return;
    markSending(item);
    api.send({ type: 'inbox-retry', id: item.id, ...(item.answer?.delivery === 'uncertain' ? { confirm: true } : {}) });
    renderDetail();
  }

  function dismiss(item) {
    confirming = null;
    markSending(item);
    api.send({ type: 'inbox-dismiss', id: item.id });
    renderDetail();
    root.focus({ preventScroll: true });
  }

  function startDismiss() {
    const item = selected();
    if (!item || isReadOnly(item) || sending.has(item.id)) return;
    if (item.source === 'status') { dismiss(item); return; }
    confirming = item.id;
    renderDetail();
    focusRole('confirm-yes');
  }

  // A blocked session opens on its Terminal, where the prompt is.
  function openSession(item) {
    if (wantsTerminal(item)) {
      terminal?.restorePreference?.();
      if (terminal) terminal.restorePreference = null;
      preferTerminal(item.sessionId, storage);
    }
    api.openSession?.(item.sessionId);
  }

  function mountTerminal(item, { automatic = false } = {}) {
    if (typeof api.mountSession !== 'function') return;
    terminalAttempted = true;
    terminalEl.hidden = false;
    const restorePreference = automatic ? temporarilyPreferTerminal(item.sessionId, storage) : null;
    if (!automatic) preferTerminal(item.sessionId, storage);
    const active = doc.activeElement;
    try {
      const handle = api.mountSession(terminalEl, item.sessionId);
      if (handle) terminal = { id: item.id, sessionId: item.sessionId, handle, automatic, restorePreference };
    } catch { /* Open session remains available. */ }
    if (!terminal) { restorePreference?.(); closeTerminal(); }
    if (automatic && doc.activeElement !== active) {
      if (active && active !== doc.body && active.isConnected) active.focus({ preventScroll: true });
      else doc.activeElement?.blur?.();
    }
  }

  function syncTerminal(item) {
    const showDetail = visible() && (isTwoPanes() || detailOpen);
    const openStatus = wantsTerminal(item);
    const auto = detailRequested && terminalPreference === null && causeOf(item) === 'permission';
    const wanted = openStatus && (terminalPreference === true || auto);
    const live = graph?.sessions?.some((s) => s.sessionId === item?.sessionId && s.managed === true && !s.archived);
    if (terminal && (!showDetail || !wanted || (!live && terminal.automatic) || terminal.sessionId !== item.sessionId)) {
      closeTerminal();
      terminalAttempted = false;
    }
    if (showDetail && wanted && live && !terminal && !terminalAttempted) mountTerminal(item, { automatic: true });
  }

  function toggleTerminal(item) {
    if (terminal?.id === item.id) {
      terminalPreference = false;
      closeTerminal();
    } else {
      terminalPreference = true;
      closeTerminal();
      if (visible() && (isTwoPanes() || detailOpen)) mountTerminal(item);
    }
    renderDetail();
  }

  function closeTerminal() {
    if (terminal) {
      try { terminal.handle.unmount(); } catch { /* the board reports its own */ }
      terminal.restorePreference?.();
    }
    terminal = null;
    terminalEl.hidden = true;
    terminalEl.replaceChildren();
  }

  function focusRole(role) {
    const target = detailEl.querySelector(`[data-ibx-role="${role}"]`);
    if (target && !target.disabled) target.focus({ preventScroll: true });
  }

  function primaryControl() {
    const item = selected();
    if (!item) return null;
    const pick = (sel) => detailEl.querySelector(sel);
    // A read-only item has no buttons (F11); its header's session link is all there is.
    if (isReadOnly(item)) return pick('.ibx-d-session');
    if (item.source === 'status') return pick('[data-ibx-role="primary"]');
    if (isFailed(item)) return pick('[data-ibx-role="primary"]') || pick('[data-ibx-role="dismiss"]');
    if (hasDone(item)) return pick('[data-ibx-role="done"]');
    if (hasQuestions(item)) return pick('.ibx-option') || pick('[data-ibx-role="submit"]') || pick('[data-ibx-role="step-title"]');
    return pick('.ibx-option') || pick('[data-ibx-role="text"]') || pick('[data-ibx-role="send"]');
  }

  function focusPrimary() {
    const target = primaryControl();
    if (target && !target.disabled) target.focus({ preventScroll: true });
    else root.focus({ preventScroll: true });
  }

  function markRead() {
    const item = selected();
    if (!item || autoPicked || !visible() || !isUnread(item) || readSent.has(item.id)) return;
    readSent.add(item.id);
    api.send({ type: 'inbox-mark-read', ids: [item.id] });
  }

  // ── selection ───────────────────────────────────────────────────────────
  function setSelected(id) {
    if (id === selectedId) return;
    closeTerminal();
    terminalPreference = null;
    terminalAttempted = false;
    detailRequested = false;
    confirming = null;
    selectedId = id;
    autoPicked = false;
  }

  // Two panes and nothing selected: show the list's first item rather than a
  // blank pane (F5), unless the human closed the detail (C1). Focus stays put
  // and nothing is marked read.
  function autoPick() {
    const list = shown();
    if (selectedId || userClosed || !list.length || !isTwoPanes()) return;
    setSelected(list[0].id);
    autoPicked = true;
  }

  // The X, or Escape at two panes: nothing selected, and no auto-pick after.
  // Focus goes to the row that was selected, else the list.
  function closeDetail() {
    const was = selectedId;
    setSelected(null);
    userClosed = true;
    detailOpen = false;
    render();
    const row = was ? findRow(queueEl, was) : null;
    (row || queueEl).focus({ preventScroll: true });
  }

  function setFilter(next, { keepSelection = false } = {}) {
    if (!FILTERS.includes(next)) return;
    if (next !== filter) {
      filter = next;
      saveFilter(storage, filter);
    }
    if (!keepSelection && selectedId && !isShown(selectedId)) {
      setSelected(null);
      detailOpen = false;
    }
  }

  function select(id, { open = true, focus = false } = {}) {
    if (!selectable(id)) {
      pendingId = id;
      wantFocus = focus;
      return false;
    }
    pendingId = null;
    // A row the list isn't showing (a card pill, say): show a list that has it.
    if (!isShown(id)) setFilter(order.some((i) => i.id === id) ? 'open' : 'closed', { keepSelection: true });
    setSelected(id);
    userClosed = false;
    autoPicked = false; // the human picked it, even if it was already shown
    if (open) { detailOpen = true; detailRequested = true; }
    render();
    if (focus) {
      if (visible()) focusPrimary();
      else wantFocus = true;
    }
    return true;
  }

  // The top OPEN item, whatever the filter: from Closed or All it shows Open.
  function next() {
    if (!order.length) return;
    if (filter !== 'open') setFilter('open');
    const list = orderedOpen();
    const top = list[0].id;
    const target = selectedId === top && !autoPicked && list.length > 1 ? list[1].id : top;
    select(target, { open: true, focus: true });
  }

  function move(delta) {
    const list = shown();
    if (!list.length) return;
    const at = list.findIndex((i) => i.id === selectedId);
    const to = at < 0 ? (delta > 0 ? 0 : list.length - 1) : Math.max(0, Math.min(list.length - 1, at + delta));
    const id = list[to].id;
    setSelected(id);
    detailRequested = true;
    userClosed = false;
    render();
    findRow(queueEl, id)?.focus({ preventScroll: false });
  }

  // A number key moves focus to that option; Enter or Space then answers, so
  // one stray key never answers for the human.
  function focusOption(n) {
    const item = selected();
    if (!item || item.source !== 'agent' || item.state !== 'open' || sending.has(item.id)) return false;
    if (hasQuestions(item)) {
      const q = item.questions[stepsFor(item).step];
      if (!q || !displayOptions(q)[n - 1]) return false;
    } else if (!displayOptions(item)[n - 1]) return false;
    if (!detailOpen) { detailOpen = true; render(); }
    focusRole(`option-${n}`);
    return true;
  }

  // ── events ──────────────────────────────────────────────────────────────
  queueEl.addEventListener('click', (e) => {
    const row = e.target.closest('.ibx-row');
    if (row && !row.classList.contains('ibx-leaving')) select(row.dataset.id, { open: true });
  });
  for (const b of filterBtns) {
    b.addEventListener('click', () => { setFilter(b.dataset.filter); render(); });
  }
  for (const key of ['group', 'sort', 'direction']) {
    const control = q(`.ibx-${key}`);
    control.value = preferences[key];
    control.addEventListener('change', () => {
      preferences = { ...preferences, [key]: control.value };
      savePreferences(storage, preferences);
      prevOrderIds = orderedOpen().map((i) => i.id);
      render();
    });
  }
  backBtn.addEventListener('click', () => {
    detailOpen = false;
    render();
    queueEl.querySelector('.ibx-row.ibx-selected')?.focus({ preventScroll: true });
  });

  root.addEventListener('keydown', (e) => {
    // A held Enter never acts: its repeats would carry on into the next
    // request once this one is answered.
    if (e.key === 'Enter' && e.repeat && !isTyping(e.target)) { e.preventDefault(); e.stopPropagation(); return; }
    if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
    // A handled key stops here, so the board's window-level shortcuts never
    // see it as well.
    const consume = () => { e.preventDefault(); e.stopPropagation(); };
    if (e.key === 'Escape') {
      if (confirming) { confirming = null; renderDetail(); focusRole('dismiss'); consume(); return; }
      if (isTyping(e.target)) { root.focus({ preventScroll: true }); consume(); return; }
      if (isTwoPanes()) { if (selectedId) { closeDetail(); consume(); } } else if (detailOpen) { backBtn.click(); consume(); }
      return;
    }
    if (isTyping(e.target)) return;
    let handled = true;
    switch (e.key) {
      case 'n': next(); break;
      case 'j': case 'ArrowDown': move(1); break;
      case 'k': case 'ArrowUp': move(-1); break;
      case 'e': startDismiss(); break;
      case 'Enter':
        // A focused button answers Enter itself.
        if (e.target.closest('button')) { handled = false; break; }
        if (selected()) { detailOpen = true; detailRequested = true; render(); focusPrimary(); } else next();
        break;
      default:
        if (/^[1-6]$/.test(e.key)) handled = focusOption(Number(e.key));
        else handled = false;
    }
    if (handled) consume();
  });

  // The view's host toggles `hidden` as the human switches views. Coming on
  // screen is when a pending focus lands and the selected item counts as read.
  const host = el.parentElement;
  const Observer = doc.defaultView?.MutationObserver;
  let watcher = null;
  if (host && Observer) {
    watcher = new Observer(() => {
      if (!visible()) { renderDetail(); return; }
      render();
      markRead();
      if (wantFocus) { wantFocus = false; focusPrimary(); return; }
      const active = doc.activeElement;
      if (!active || active === doc.body || active.closest?.('.layouts')) root.focus({ preventScroll: true });
    });
    watcher.observe(host, { attributes: true, attributeFilter: ['class', 'hidden'] });
  }

  const onPageHide = () => { pageHidden = true; renderDetail(); };
  const onPageShow = () => { pageHidden = false; renderDetail(); };
  doc.defaultView?.addEventListener('pagehide', onPageHide);
  doc.defaultView?.addEventListener('pageshow', onPageShow);

  const Resize = doc.defaultView?.ResizeObserver;
  const resizeWatcher = Resize ? new Resize(() => renderDetail()) : null;
  resizeWatcher?.observe(root);

  // ── render ──────────────────────────────────────────────────────────────
  function render() {
    const n = order.length;
    autoPick();
    setText(countEl, n ? `${n} open` : '');
    countEl.hidden = n === 0;
    const counts = { open: n, closed: closed.length, all: n + closed.length };
    const names = { open: 'Open', closed: 'Closed', all: 'All' };
    for (const b of filterBtns) {
      const f = b.dataset.filter;
      setText(b, `${names[f]} (${counts[f]})`);
      setAttr(b, 'aria-pressed', String(f === filter));
    }
    const list = shown();
    setAttr(queueEl, 'aria-label', LIST_LABEL[filter]);
    setText(emptyEl, EMPTY_TEXT[filter]);
    emptyEl.hidden = list.length > 0;
    setClass(queueEl, `ibx-queue${preferences.sort === 'recommended' ? ' ibx-recommended' : ''}`);
    q('.ibx-direction').disabled = preferences.sort === 'recommended';
    renderList(groupsFor(filter));
    renderDetail();
    markRead();
  }

  function update(nextGraph) {
    graph = nextGraph;
    items = inboxOf(graph)?.items ?? [];
    for (const i of items) {
      const said = JSON.stringify([i.title, i.body, i.options, i.questions]);
      const was = askedText.get(i.id);
      if (was !== undefined && was !== said && startedAnswering(i)) changedUnder.add(i.id);
      askedText.set(i.id, said);
    }
    const hadFocus = root.contains(doc.activeElement);
    order = queueOrder(items);
    closed = closedOrder(items);
    // A new open item lifts the human's "closed" (C1).
    if (order.some((i) => !seenIds.has(i.id))) userClosed = false;
    for (const i of items) seenIds.add(i.id);
    for (const [id, s] of [...sending]) {
      const item = byId(id);
      if (!item || item.updatedAt !== s.stamp || item.state !== s.state) { cancel(s.timer); sending.delete(id); }
    }
    let advanced = false;
    // A queued item that left the queue moves the selection on. A closed
    // item the human opened stays put while it is still listed.
    const wasQueued = selectedId != null && prevOrderIds.includes(selectedId);
    if (selectedId && !order.some((i) => i.id === selectedId) && (wasQueued || !closed.some((i) => i.id === selectedId))) {
      const wasAuto = autoPicked;
      setSelected(nextAfter(prevOrderIds, selectedId, orderedOpen()));
      autoPicked = wasAuto && selectedId != null;
      advanced = wasQueued;
      if (!selectedId) detailOpen = false;
    }
    if (pendingId && selectable(pendingId)) {
      const focus = wantFocus;
      wantFocus = false;
      prevOrderIds = orderedOpen().map((i) => i.id);
      select(pendingId, { open: true, focus });
      return;
    }
    prevOrderIds = orderedOpen().map((i) => i.id);
    render();
    // The next item's row, not its options: a repeated Enter must not answer
    // a request the human has not read.
    if (advanced && hadFocus && visible()) (selectedId && findRow(queueEl, selectedId) || root).focus({ preventScroll: true });
  }

  function unmount() {
    disposed = true;
    doc.defaultView?.removeEventListener('pagehide', onPageHide);
    doc.defaultView?.removeEventListener('pageshow', onPageShow);
    watcher?.disconnect();
    resizeWatcher?.disconnect();
    for (const s of sending.values()) cancel(s.timer);
    sending.clear();
    closeTerminal();
    root.remove();
  }

  return { update, select, next, unmount, get selectedId() { return selectedId; } };
}

// CSS.escape where the platform has it; item ids are `ibx_<hex>`, so the
// fallback only needs to quote what a selector string could trip on.
function CSS_escape(s) {
  const g = globalThis.CSS;
  return g?.escape ? g.escape(s) : String(s).replace(/["\\]/g, '\\$&');
}
