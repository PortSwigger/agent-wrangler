import test from 'node:test';
import assert from 'node:assert/strict';

// chat-view.js had NO tests, and the two bugs that reached a human both lived in
// exactly the state it owns: a composer value that outlived its session, and an
// Esc restore that replayed a stale value. Neither was reachable from
// chat-dom/chat-group/chat-handoff, which is where the existing coverage stops.
//
// No jsdom, matching the rest of public/. Instead the handful of DOM calls the
// module actually makes (getElementById, createElement, one querySelector,
// addEventListener, and window.markdownit) are stubbed, and the module is imported
// dynamically AFTER the globals are installed — it reads `document` at call time
// inside initChatView, but markdown-preview.js reads `window.markdownit` when the
// factory runs, so ordering matters.
const descend = (node, sel) => {
  const want = String(sel).replace(/^\./, '');
  const out = [];
  for (const c of node.children || []) {
    if (String(c.className || '').split(/\s+/).includes(want)) out.push(c);
    out.push(...descend(c, sel));
  }
  return out;
};

function stubDom() {
  const listeners = new Map();
  const make = (tag = 'div') => {
    const el = {
      tagName: tag.toUpperCase(),
      children: [],
      className: '',
      dataset: {},
      style: {},
      attrs: {},
      value: '',
      hidden: false,
      disabled: false,
      placeholder: '',
      scrollHeight: 0,
      scrollTop: 0,
      clientHeight: 0,
      selectionStart: 0,
      selectionEnd: 0,
      _text: null,
      _html: null,
      _events: new Map(),
      appendChild(c) { c._parent = this; this.children.push(c); return c; },
      removeChild(c) { this.children = this.children.filter((x) => x !== c); return c; },
      setAttribute(k, v) { this.attrs[k] = v; },
      getAttribute(k) { return this.attrs[k]; },
      removeAttribute(k) { delete this.attrs[k]; },
      addEventListener(type, fn) {
        if (!this._events.has(type)) this._events.set(type, []);
        this._events.get(type).push(fn);
      },
      dispatchEvent(ev) {
        for (const fn of this._events.get(ev.type) || []) fn(ev);
        return true;
      },
      contains(node) {
        for (let n = node; n; n = n._parent) if (n === this) return true;
        return false;
      },
      focus() {},
      remove() { this._parent?.removeChild(this); },
      setSelectionRange(a, b) { this.selectionStart = a; this.selectionEnd = b; },
      // Enough for the jump-to-last-message pill: a settable rect (tests move it
      // on/off "screen" by writing to it directly) and a scrollIntoView spy.
      _rect: { top: 0, bottom: 0, left: 0, right: 0 },
      getBoundingClientRect() { return this._rect; },
      scrollIntoView(opts) { this._scrolledIntoViewWith = opts; },
      classList: {
        _set: new Set(),
        add(c) { this._set.add(c); },
        remove(c) { this._set.delete(c); },
        contains(c) { return this._set.has(c); },
      },
      // Class selectors only — that is all chat-view.js uses on an element
      // (.chat-live-label, .chat-live-elapsed, .chat-activity-chip, …), and the
      // live row it queries is built by chat-dom through this same stub.
      querySelector(sel) { return descend(this, sel)[0] ?? null; },
      querySelectorAll(sel) { return descend(this, sel); },
      // Enough for the stream's delegated markdown-link handler: an attribute
      // selector and a class selector, walked up through _parent.
      closest(sel) {
        const attr = /^\[data-([\w-]+)\]$/.exec(sel);
        const key = attr && attr[1].replace(/-([a-z])/g, (_, c) => c.toUpperCase());
        for (let n = this; n; n = n._parent) {
          if (key ? n.dataset?.[key] != null : String(n.className || '').split(/\s+/).includes(sel.replace(/^\./, ''))) return n;
        }
        return null;
      },
      get textContent() { return this._text; },
      set textContent(v) { this._text = v; this.children = []; },
      get innerHTML() { return this._html; },
      set innerHTML(v) { this._html = v; },
      // The composer's auto-grow listener reads this; a fixed value is enough.
      get title() { return this.attrs.title; },
    };
    return el;
  };

  const byId = new Map();
  for (const id of [
    'chat-wrap', 'chat-stream', 'chat-input', 'chat-send', 'chat-stop',
    'chat-hint', 'chat-suggestion', 'chat-current-model', 'chat-context-bar', 'chat-attachments',
    'chat-notice-bar', 'chat-jump-nav', 'chat-jump-prev', 'chat-jump-next', 'chat-exit-notice',
    'chat-unavailable',
  ]) byId.set(id, make(id === 'chat-input' ? 'textarea' : 'div'));

  const body = make('body');
  body.appendChild(byId.get('chat-wrap'));
  byId.get('chat-wrap').appendChild(byId.get('chat-stream'));
  byId.get('chat-wrap').appendChild(byId.get('chat-input'));
  const document = {
    body,
    activeElement: body,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(ev) {
      for (const fn of listeners.get(ev.type) || []) fn(ev);
    },
    getElementById: (id) => byId.get(id) || null,
    createElement: (tag) => make(tag),
    // fillLinked's plain-text-segment path (chat-dom.js) — the jump-pill tests
    // are the first in this suite to append a real 'user' event.
    createTextNode: (text) => ({ textContent: text }),
    // Only .chat-box is looked up this way (setStatus dims it while blocked).
    querySelector: () => make('div'),
  };
  return { document, byId, listeners };
}

async function mountView({ onSend, cwd = null, onGoTerminal, platform = 'MacIntel' } = {}) {
  const { document, byId } = stubDom();
  globalThis.document = document;
  // Just enough markdown-it for createRenderer's constructor dance. This suite is
  // about composer and restore state, never about rendered prose — chat-dom.test.js
  // owns that — so the renderer only has to exist.
  globalThis.window = {
    navigator: { platform },
    markdownit: () => ({
      renderer: { rules: {} },
      // createRenderer's markdown-path rules escape through md.utils, so the stub
      // has to carry it even though this suite never asserts on rendered prose.
      utils: { escapeHtml: (s) => String(s ?? '') },
      render: (src) => String(src ?? ''),
    }),
  };
  globalThis.Event = class { constructor(type) { this.type = type; } };
  // mount() starts a 2s poll and the live row starts a 1s tick. Neither is what
  // this suite is about, and a real timer keeps node's event loop alive so the
  // runner never exits — so they are no-ops here.
  globalThis.setInterval = () => 0;
  globalThis.clearInterval = () => {};
  // The send burst is the one timer this suite DOES assert on, so its callbacks
  // are captured rather than dropped: `timers` records what was scheduled and at
  // what delay, and cancelled entries are marked so a test can tell "armed" from
  // "armed then called off".
  const timers = [];
  globalThis.setTimeout = (fn, ms) => {
    timers.push({ fn, ms, cancelled: false });
    return timers.length;
  };
  globalThis.clearTimeout = (id) => {
    const t = timers[id - 1];
    if (t) t.cancelled = true;
  };
  const { initChatView } = await import('./chat-view.js');
  const sent = [];
  const opened = [];
  const openedFor = [];
  const view = initChatView({
    send: (m) => { sent.push(m); return onSend?.(m) ?? true; },
    cardOf: (sid) => `d1/${sid}`,
    onSubagentClick() {},
    onOpenDiff() {},
    onGoTerminal: (id) => onGoTerminal?.(id),
    onPickModel() {},
    onOpenFile: (p, sid) => { opened.push(p); openedFor.push(sid); },
    cwdFor: () => cwd,
  });
  const input = byId.get('chat-input');
  // Wire the auto-grow listener's dependency the way a browser would.
  return {
    view, sent, byId, input, opened, openedFor, document, timers,
    fire: (el, type) => el.dispatchEvent({ type }),
    // Only the still-live ones — a cancelled timeout is exactly what a browser
    // would never run.
    runTimers: () => { for (const t of timers) if (!t.cancelled) t.fn(); },
  };
}

async function mountSelectedTranscript(options) {
  const state = await mountView(options);
  state.view.mount('d1/s1');
  const stream = state.byId.get('chat-stream');
  const anchorNode = stream.appendChild(state.document.createElement('p'));
  const focusNode = stream.appendChild(state.document.createElement('p'));
  window.getSelection = () => ({ anchorNode, focusNode, toString: () => 'Selected reply' });
  return { ...state, stream };
}

for (const focus of ['body', 'transcript link']) {
  test(`Ctrl+C copies selected transcript text with focus on ${focus}`, async () => {
    const { stream, document } = await mountSelectedTranscript();
    if (focus === 'transcript link') document.activeElement = stream.appendChild(document.createElement('a'));
    const commands = [];
    document.execCommand = (command) => { commands.push(command); return true; };
    let prevented = false;
    document.dispatchEvent({ type: 'keydown', key: 'c', ctrlKey: true, preventDefault() { prevented = true; } });
    assert.deepEqual(commands, ['copy']);
    assert.equal(prevented, true);
  });
}

test('a rejected copy command leaves Ctrl+C available to the browser', async () => {
  const { document } = await mountSelectedTranscript();
  let attempted = false;
  document.execCommand = (command) => { assert.equal(command, 'copy'); attempted = true; return false; };
  document.dispatchEvent({ type: 'keydown', key: 'c', ctrlKey: true, preventDefault() { assert.fail('must allow native copy'); } });
  assert.equal(attempted, true);
});

for (const modifiers of [
  { metaKey: true }, {}, { ctrlKey: true, shiftKey: true },
  { ctrlKey: true, altKey: true }, { ctrlKey: true, metaKey: true },
]) {
  test(`copy leaves native shortcuts alone for ${JSON.stringify(modifiers)}`, async () => {
    const { document } = await mountSelectedTranscript();
    document.execCommand = () => assert.fail('must leave native shortcut alone');
    document.dispatchEvent({ type: 'keydown', key: 'c', ...modifiers, preventDefault() { assert.fail('must allow native shortcut'); } });
  });
}

for (const platform of ['Win32', 'Linux x86_64']) {
  test(`Ctrl+C uses native copy on ${platform}`, async () => {
    const { document } = await mountSelectedTranscript({ platform });
    document.execCommand = () => assert.fail('must leave native shortcut alone');
    document.dispatchEvent({ type: 'keydown', key: 'c', ctrlKey: true, preventDefault() { assert.fail('must allow native shortcut'); } });
  });
}

for (const scenario of ['handled key', 'composition', 'repeat', 'selected draft', 'shell focus', 'hidden view', 'unmounted view', 'outside selection', 'partial selection', 'empty selection']) {
  test(`Ctrl+C leaves native behavior when ${scenario}`, async () => {
    const { view, stream, byId, input, document } = await mountSelectedTranscript();
    const outside = document.createElement('div');
    if (scenario === 'selected draft') {
      document.activeElement = input;
      input.value = 'draft';
      input.setSelectionRange(0, 5);
    }
    if (scenario === 'shell focus') document.activeElement = outside;
    if (scenario === 'hidden view') byId.get('chat-wrap').hidden = true;
    if (scenario === 'unmounted view') view.unmount();
    if (scenario === 'outside selection') window.getSelection = () => ({ anchorNode: outside, focusNode: outside, toString: () => 'elsewhere' });
    if (scenario === 'partial selection') window.getSelection = () => ({ anchorNode: stream, focusNode: outside, toString: () => 'crossing views' });
    if (scenario === 'empty selection') window.getSelection = () => ({ anchorNode: stream, focusNode: stream, toString: () => '' });
    document.execCommand = () => assert.fail('must leave clipboard alone');
    document.dispatchEvent({
      type: 'keydown', key: 'c', ctrlKey: true,
      defaultPrevented: scenario === 'handled key', isComposing: scenario === 'composition',
      repeat: scenario === 'repeat',
      preventDefault() { assert.fail('must allow native behavior'); },
    });
  });
}

// --- context-window percentage chip ------------------------------------------

test('a chat reply with a contextPercent shows the bar, filled and labelled', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  view.onChatReply({ sessionId: 's1', token: 1, offset: 1, epoch: 0, events: [], contextPercent: 42 });
  const bar = byId.get('chat-context-bar');
  assert.equal(bar.hidden, false);
  assert.equal(bar.dataset.level, 'ok');
  const [track, label] = bar.children;
  assert.equal(track.children[0].style.width, '42%');
  assert.equal(label.textContent, '42%');
});

test('contextPercent thresholds match the terminal statusline (50%/70%)', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  const bar = byId.get('chat-context-bar');
  view.onChatReply({ sessionId: 's1', token: 1, offset: 1, epoch: 0, events: [], contextPercent: 10 });
  assert.equal(bar.dataset.level, 'ok');
  view.onChatReply({ sessionId: 's1', token: 1, offset: 1, epoch: 0, events: [], contextPercent: 55 });
  assert.equal(bar.dataset.level, 'warn');
  view.onChatReply({ sessionId: 's1', token: 1, offset: 1, epoch: 0, events: [], contextPercent: 85 });
  assert.equal(bar.dataset.level, 'danger');
});

// No fallback exists for this value anywhere else — unlike the model chip — so
// a reply without it must hide the bar rather than leave a stale percentage.
test('a reply with no contextPercent hides the bar, even after a previous reply showed one', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  view.onChatReply({ sessionId: 's1', token: 1, offset: 1, epoch: 0, events: [], contextPercent: 30 });
  assert.equal(byId.get('chat-context-bar').hidden, false);
  view.onChatReply({ sessionId: 's1', token: 1, offset: 2, epoch: 0, events: [], contextPercent: null });
  assert.equal(byId.get('chat-context-bar').hidden, true);
});

test('mounting a different session hides the previous one\'s context bar until its own reply arrives', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  view.onChatReply({ sessionId: 's1', token: 1, offset: 1, epoch: 0, events: [], contextPercent: 30 });
  assert.equal(byId.get('chat-context-bar').hidden, false);
  view.mount('d1/s2');
  assert.equal(byId.get('chat-context-bar').hidden, true, 'must not carry s1\'s percentage into s2\'s chip');
});

// --- the cross-session composer leak -----------------------------------------

test('a draft does not follow the reader to another session', async () => {
  const { view, byId, input } = await mountView();
  view.mount('d1/sess-1');
  input.value = 'SESSION-ONE-SECRET-PROMPT';
  view.mount('d1/sess-2');
  assert.equal(input.value, '', 'the composer opened for sess-2 must not hold sess-1 text');
  assert.equal(byId.get('chat-send').disabled, true, 'and Send must not be live over it');
});

test('switching back restores the draft rather than discarding the work', async () => {
  const { view, input } = await mountView();
  view.mount('d1/sess-1');
  input.value = 'half-written thought';
  view.mount('d1/sess-2');
  input.value = 'a different thought';
  view.mount('d1/sess-1');
  assert.equal(input.value, 'half-written thought');
  view.mount('d1/sess-2');
  assert.equal(input.value, 'a different thought');
});

test('unmount puts the draft away and leaves the shared composer empty', async () => {
  const { view, input } = await mountView();
  view.mount('d1/sess-1');
  input.value = 'unsent';
  view.unmount();
  assert.equal(input.value, '');
  view.mount('d1/sess-1');
  assert.equal(input.value, 'unsent');
});

// --- Esc: the restore is now the SERVER's answer ------------------------------

test('Esc asks the server for the prompt and loads nothing on its own', async () => {
  const { view, sent, input } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('working');
  input.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  const req = sent.find((m) => m.type === 'interrupt');
  assert.ok(req, 'the interrupt is sent');
  assert.ok(req.token, 'era-stamped so a stale reply can be dropped');
  // The old behaviour replayed a locally-held value here, which is what handed
  // back the previous prompt when Esc beat the 2s poll.
  assert.equal(input.value, '', 'nothing is put in the composer until the reply lands');
});

test('the interrupt reply fills the composer', async () => {
  const { view, sent, input } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('working');
  input.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  const { token } = sent.find((m) => m.type === 'interrupt');
  view.onInterruptRestore({ token, text: 'the prompt that was running', source: 'pane' });
  assert.equal(input.value, 'the prompt that was running');
});

test('a reply whose token does not match is ignored', async () => {
  const { view, input } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('working');
  input.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  view.onInterruptRestore({ token: 'someone-elses-token', text: 'WRONG SESSION PROMPT', source: 'pane' });
  assert.equal(input.value, '', 'an unmatched reply must never reach the composer');
});

test('a reply arriving after the view moved on cannot reach the new session', async () => {
  const { view, sent, input } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('working');
  input.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  const { token } = sent.find((m) => m.type === 'interrupt');
  // The reader switches cards while the interrupt is still in flight.
  view.mount('d1/sess-2');
  view.onInterruptRestore({ token, text: 'SESSION-ONE PROMPT', source: 'transcript' });
  assert.equal(input.value, '', "sess-1's prompt must not land in sess-2's composer");
});

test('a restore never overwrites something typed since Esc was pressed', async () => {
  const { view, sent, input } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('working');
  input.value = 'I already started typing this';
  input.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  const { token } = sent.find((m) => m.type === 'interrupt');
  view.onInterruptRestore({ token, text: 'the interrupted prompt', source: 'pane' });
  assert.equal(input.value, 'I already started typing this');
});

test('an empty reply leaves the composer alone', async () => {
  const { view, sent, input } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('working');
  input.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  const { token } = sent.find((m) => m.type === 'interrupt');
  view.onInterruptRestore({ token, text: null, source: 'none' });
  assert.equal(input.value, '');
});

test('Esc does nothing unless the session is actually working', async () => {
  const { view, sent, input } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  assert.equal(sent.some((m) => m.type === 'interrupt'), false);
});

// --- the send that follows must clear the pane -------------------------------

test('the send after an interrupt asks for the pane composer to be cleared', async () => {
  const { view, sent, input } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('working');
  input.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  const { token } = sent.find((m) => m.type === 'interrupt');
  view.onInterruptRestore({ token, text: 'original prompt', source: 'pane' });
  input.value = 'edited prompt';
  view.setStatus('idle');
  input.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: false, preventDefault() {} });
  const message = sent.find((m) => m.type === 'message');
  assert.equal(message.text, 'edited prompt');
  // Without this the edited prompt pastes onto the prompt Claude Code restored in
  // the pane and the agent receives one fused prompt.
  assert.equal(message.clearComposer, true);
});

test('an ordinary send does NOT ask for a clear — a pane draft is the human\'s', async () => {
  const { view, sent, input } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = 'just a prompt';
  input.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: false, preventDefault() {} });
  const message = sent.find((m) => m.type === 'message');
  assert.equal(message.clearComposer, undefined);
});

test('the clear is consumed by one send, not carried into the next', async () => {
  const { view, sent, input } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('working');
  input.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  view.setStatus('idle');
  input.value = 'first';
  input.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: false, preventDefault() {} });
  const first = sent.filter((m) => m.type === 'message').pop();
  view.onMessageResult({ requestId: first.requestId, sessionId: 'sess-1', ok: true });
  input.value = 'second';
  input.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: false, preventDefault() {} });
  const messages = sent.filter((m) => m.type === 'message');
  assert.equal(messages[0].clearComposer, true);
  assert.equal(messages[1].clearComposer, undefined);
});

test('switching sessions disarms the clear, so another session\'s pane is never wiped', async () => {
  const { view, sent, input } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('working');
  input.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  view.mount('d1/sess-2');
  view.setStatus('idle');
  input.value = 'a prompt for the other session';
  input.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: false, preventDefault() {} });
  const message = sent.filter((m) => m.type === 'message').pop();
  assert.equal(message.sessionId, 'sess-2');
  assert.equal(message.clearComposer, undefined);
});

// --- composer basics that nothing else covered -------------------------------

test('Shift+Enter does not send — it is how a multi-line prompt is written', async () => {
  const { view, sent, input } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = 'line one';
  input.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: true, preventDefault() {} });
  assert.equal(sent.some((m) => m.type === 'message'), false);
  assert.equal(input.value, 'line one', 'and the draft is untouched');
});

test('an IME composition Enter does not send', async () => {
  // Pressing Enter to confirm a composition is not a submit; without the guard it
  // fires before the composed text has even landed in the field.
  const { view, sent, input } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = 'にほんご';
  input.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: false, isComposing: true, preventDefault() {} });
  assert.equal(sent.some((m) => m.type === 'message'), false);
});

test('an empty composer sends nothing', async () => {
  const { view, sent, input } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = '   ';
  input.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: false, preventDefault() {} });
  assert.equal(sent.some((m) => m.type === 'message'), false);
});

test('sending empties the composer at once and keeps it locked until the matching acknowledgement', async () => {
  const { view, input, sent } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = 'once';
  input.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: false, preventDefault() {} });
  const message = sent.find((m) => m.type === 'message');
  assert.equal(input.value, '');
  assert.equal(input.disabled, true);
  view.onMessageResult({ requestId: 'other', sessionId: 'sess-1', ok: true });
  assert.equal(input.disabled, true);
  view.onMessageResult({ requestId: message.requestId, sessionId: 'sess-1', ok: true });
  assert.equal(input.value, '');
  assert.equal(input.disabled, false);
});

test('a rejected delivery retains and re-enables the composer', async () => {
  const { view, input, sent, byId } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = 'do not lose this';
  send(input);
  const message = sent.find((m) => m.type === 'message');
  view.onMessageResult({ requestId: message.requestId, sessionId: 'sess-1', ok: false, error: 'pane unavailable' });
  assert.equal(input.value, 'do not lose this');
  assert.equal(input.disabled, false);
  assert.match(byId.get('chat-hint').textContent, /Not sent: pane unavailable/);
});

test('a dropped websocket message leaves the composer editable', async () => {
  const { view, input, sent, byId } = await mountView({ onSend: () => false });
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = 'keep me';
  send(input);
  assert.equal(sent.filter((m) => m.type === 'message').length, 1);
  assert.equal(input.value, 'keep me');
  assert.equal(input.disabled, false);
  assert.match(byId.get('chat-hint').textContent, /Not sent: connection unavailable/);
});

test('a connection close releases an unacknowledged delivery and retains its draft', async () => {
  const { view, input, sent, byId } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = 'keep me after reconnect';
  send(input);
  assert.equal(sent.filter((m) => m.type === 'message').length, 1);
  view.onConnectionClosed();
  assert.equal(input.disabled, false);
  assert.equal(input.value, 'keep me after reconnect');
  assert.match(byId.get('chat-hint').textContent, /Delivery status unknown/);
});

test('an unknown delivery does not clear a terminal draft on a later send', async () => {
  const { view, input, sent } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = 'first';
  send(input);
  view.onConnectionClosed();
  input.value = 'later prompt';
  send(input);
  assert.equal(sent.filter((m) => m.type === 'message').at(-1).clearComposer, undefined);
});

test('a failed Esc-then-edit send keeps the pane-clear flag for its retry', async () => {
  let accepted = false;
  const { view, input, sent } = await mountView({ onSend: (m) => m.type === 'message' ? accepted : true });
  view.mount('d1/sess-1');
  view.setStatus('working');
  input.dispatchEvent({ type: 'keydown', key: 'Escape', preventDefault() {} });
  view.setStatus('idle');
  input.value = 'edited';
  send(input);
  accepted = true;
  send(input);
  assert.equal(sent.filter((m) => m.type === 'message').at(-1).clearComposer, true);
});

test('a second Enter while delivery is pending sends only one frame', async () => {
  const { view, input, sent } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = 'once only';
  send(input);
  send(input);
  assert.equal(sent.filter((m) => m.type === 'message').length, 1);
});

test('pending delivery in one session does not block another session', async () => {
  const { view, input, sent } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = 'first';
  send(input);
  const first = sent.find((m) => m.type === 'message');
  view.mount('d1/sess-2');
  view.setStatus('idle');
  input.value = 'second';
  send(input);
  const second = sent.filter((m) => m.type === 'message').at(-1);
  assert.notEqual(second.requestId, first.requestId);
  view.onMessageResult({ requestId: first.requestId, sessionId: 'sess-1', ok: true });
  view.onMessageResult({ requestId: second.requestId, sessionId: 'sess-2', ok: true });
  assert.equal(input.value, '');
});

// The fake DOM's appendChild does not detach from the old parent, so a re-pinned
// node is listed twice; a real DOM moves it.
const echoNodes = (byId) => [...new Set(byId.get('chat-stream').children.flatMap((c) => (c.className === 'chat-queue' ? c.children : [c])))].filter((c) => c.className === 'chat-user');

test('a sent prompt appears at once as a dashed bubble, queued once delivered, until the transcript has it', async () => {
  const { view, input, sent, byId } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = 'hello there';
  send(input);
  const [bubble] = echoNodes(byId);
  assert.equal(bubble.children.map((c) => c.textContent ?? c.data ?? c.nodeValue).join(''), 'hello there');
  assert.equal(bubble.dataset.pending, '1');
  view.onMessageResult({ requestId: sent.find((m) => m.type === 'message').requestId, sessionId: 'sess-1', ok: true });
  assert.equal(bubble.dataset.pending, 'queued');
  assert.equal(echoNodes(byId).length, 1);
});

test('the transcript copy of a prompt replaces its local echo', async () => {
  const { view, input, sent, byId } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = 'hello there';
  send(input);
  view.onMessageResult({ requestId: sent.find((m) => m.type === 'message').requestId, sessionId: 'sess-1', ok: true });
  const chat = sent.find((m) => m.type === 'chat');
  assert.equal(echoNodes(byId).length, 1);
  view.onChatReply({ sessionId: 'sess-1', token: chat.token, offset: 10, events: [{ kind: 'user', text: 'hello there' }] });
  assert.equal(echoNodes(byId).length, 1);
  assert.equal(echoNodes(byId)[0].dataset.pending, undefined);
});

test('a failed delivery removes the echo and restores the draft', async () => {
  const { view, input, sent, byId } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = 'keep me';
  send(input);
  view.onMessageResult({ requestId: sent.find((m) => m.type === 'message').requestId, sessionId: 'sess-1', ok: false, error: 'nope' });
  assert.equal(echoNodes(byId).length, 0);
  assert.equal(input.value, 'keep me');
});


// --- markdown-file links -----------------------------------------------------
// The controls inside assistant prose are built by a markdown-it renderer rule and
// never pass through appendItems, so they can only be reached by delegation off
// the stream — which is what this covers.

test('a click on a markdown-file control opens the preview at its resolved path, for the session on screen', async () => {
  const { view, byId, opened, openedFor, document } = await mountView({ cwd: '/repo' });
  view.mount('d1/sess-1');
  const btn = document.createElement('button');
  btn.dataset.mdPath = '/repo/docs/plan.md';
  byId.get('chat-stream').appendChild(btn);
  let prevented = false;
  byId.get('chat-stream').dispatchEvent({ type: 'click', target: btn, preventDefault: () => { prevented = true; } });
  assert.deepEqual(opened, ['/repo/docs/plan.md']);
  assert.deepEqual(openedFor, ['d1/sess-1']);
  assert.equal(prevented, true);
});

test('a click on ordinary stream content opens nothing', async () => {
  const { view, byId, opened, document } = await mountView({ cwd: '/repo' });
  view.mount('d1/sess-1');
  const plain = document.createElement('div');
  byId.get('chat-stream').appendChild(plain);
  byId.get('chat-stream').dispatchEvent({ type: 'click', target: plain, preventDefault() {} });
  assert.deepEqual(opened, []);
});

test('Enter and Space activate a markdown-file control — it has no href to do it for us', async () => {
  const { view, byId, opened, document } = await mountView({ cwd: '/repo' });
  view.mount('d1/sess-1');
  const link = document.createElement('a');
  link.dataset.mdPath = '/repo/docs/plan.md';
  byId.get('chat-stream').appendChild(link);
  const press = (key) => byId.get('chat-stream').dispatchEvent({ type: 'keydown', key, target: link, preventDefault() {} });
  press('Enter');
  press(' ');
  press('a');
  assert.deepEqual(opened, ['/repo/docs/plan.md', '/repo/docs/plan.md'], 'an ordinary key opens nothing');
});

// --- the composer collapsing to nothing ---------------------------------------

// The auto-grow listener sizes the box from scrollHeight, and an element that is
// not rendered (display:none somewhere above it — the sidebar hidden by the diff
// view's fullscreen, the pane hidden on unmount) reports 0. Writing that 0px back
// as the height leaves a textarea nobody can see or click once the pane returns,
// which is exactly what a human saw as "the prompt box is just an empty space".
test('a measurement taken while unrendered never becomes the composer height', async () => {
  const { view, input, fire } = await mountView();
  // The real sequence: the box was sized while visible, THEN the pane went
  // display:none and loadDraft fired — so seed a stale pixel height first, or a
  // listener that never ran at all would pass the assertions below unnoticed.
  input.scrollHeight = 54;
  fire(input, 'input');
  assert.equal(input.style.height, '54px');
  input.scrollHeight = 0; // what a display:none ancestor makes the browser report
  view.mount('d1/sess-1');
  assert.equal(input.style.height, 'auto', 'mount must reset the stale height and never pin 0px');
  input.value = 'typed while the pane happened to be hidden';
  fire(input, 'input');
  assert.equal(input.style.height, 'auto', 'nor may the auto-grow listener');
  // Once rendered again the measurement is real and must be honoured as before.
  input.scrollHeight = 54;
  fire(input, 'input');
  assert.equal(input.style.height, '54px');
  input.scrollHeight = 900;
  fire(input, 'input');
  assert.equal(input.style.height, '140px', 'the cap still applies');
});

// A send, the way a human makes one — Enter in the composer.
const send = (input) => input.dispatchEvent({ type: 'keydown', key: 'Enter', shiftKey: false, preventDefault() {} });

// --- the send burst ----------------------------------------------------------
// A send is invisible until a poll reads the turn back, and the measured write is
// ~330ms for both agents while the poll cadence is 2s — so the scheduling wait,
// not the write, was most of the delay a human saw. These pin the burst that
// closes it and, just as importantly, the cases where it must be called off.

test('the burst schedule brackets the write without outliving one poll period', async () => {
  const { SEND_BURST_MS, POLL_MS } = await import('./chat-view.js');
  assert.ok(SEND_BURST_MS.length > 1, 'a single early poll would just lose the race and wait the full period');
  for (let i = 1; i < SEND_BURST_MS.length; i++) {
    assert.ok(SEND_BURST_MS[i] > SEND_BURST_MS[i - 1], 'strictly increasing');
  }
  // Below the ~330ms median write: a poll that finds nothing is cheap, one that
  // lands early saves a whole period.
  assert.ok(SEND_BURST_MS[0] < 330, 'the first poll must not coin-flip against the median write');
  // Past the ~850ms worst write measured, so the burst still covers the outliers.
  assert.ok(SEND_BURST_MS[SEND_BURST_MS.length - 1] > 850);
  assert.ok(SEND_BURST_MS[SEND_BURST_MS.length - 1] < POLL_MS, 'a burst must never outlive the interval it front-runs');
});

test('sending brings the next polls forward instead of waiting for the tick', async () => {
  const { view, sent, input, timers, runTimers } = await mountView();
  const { SEND_BURST_MS } = await import('./chat-view.js');
  view.mount('d1/s1');
  view.setStatus('idle');
  const before = sent.filter((m) => m.type === 'chat').length;
  input.value = 'hello';
  send(input);
  const message = sent.find((m) => m.type === 'message');
  view.onMessageResult({ requestId: message.requestId, sessionId: 's1', ok: true });
  assert.deepEqual(timers.filter((t) => !t.cancelled).map((t) => t.ms), SEND_BURST_MS);
  runTimers();
  assert.equal(sent.filter((m) => m.type === 'chat').length - before, SEND_BURST_MS.length);
});

test('a burst poll carries the current token, so a stale one is still dropped', async () => {
  const { view, sent, input, runTimers } = await mountView();
  view.mount('d1/s1');
  view.setStatus('idle');
  input.value = 'hello';
  send(input);
  runTimers();
  const polls = sent.filter((m) => m.type === 'chat');
  const last = polls[polls.length - 1];
  assert.equal(last.sessionId, 's1');
  assert.equal(typeof last.token, 'number');
});

test('switching session calls the burst off — it would poll the wrong card', async () => {
  const { view, sent, input, runTimers } = await mountView();
  view.mount('d1/s1');
  view.setStatus('idle');
  input.value = 'hello';
  send(input);
  view.mount('d1/s2');
  const before = sent.filter((m) => m.type === 'chat').length;
  runTimers();
  assert.equal(sent.filter((m) => m.type === 'chat').length, before, 'nothing left armed after the remount');
});

test('closing the view calls the burst off', async () => {
  const { view, sent, input, runTimers } = await mountView();
  view.mount('d1/s1');
  view.setStatus('idle');
  input.value = 'hello';
  send(input);
  view.unmount();
  const before = sent.filter((m) => m.type === 'chat').length;
  runTimers();
  assert.equal(sent.filter((m) => m.type === 'chat').length, before);
});

// --- previous/next user-message navigator -------------------------------------

function userReply(view, offset, text) {
  view.onChatReply({ sessionId: 's1', token: 1, offset, epoch: 0, events: [{ kind: 'user', text }] });
}

test('the navigator stays hidden with no user message to jump to', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  assert.equal(byId.get('chat-jump-nav').hidden, true);
});

test('the navigator shows only once a user message scrolls out of view', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  const streamEl = byId.get('chat-stream');
  streamEl._rect = { top: 0, bottom: 400 };
  userReply(view, 1, 'hi');
  const userNode = streamEl.children.find((c) => c.className === 'chat-user');
  userNode._rect = { top: 50, bottom: 80 };
  streamEl.dispatchEvent({ type: 'scroll' });
  assert.equal(byId.get('chat-jump-nav').hidden, true, 'still on screen');
  userNode._rect = { top: -100, bottom: -20 };
  streamEl.dispatchEvent({ type: 'scroll' });
  assert.equal(byId.get('chat-jump-nav').hidden, false);
  assert.equal(byId.get('chat-jump-prev').disabled, false);
  assert.equal(byId.get('chat-jump-next').disabled, true, 'nothing below to step to');
});

test('prev and next step between user messages relative to the scroll position', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  const streamEl = byId.get('chat-stream');
  streamEl._rect = { top: 0, bottom: 400 };
  streamEl.scrollHeight = 1000;
  streamEl.clientHeight = 400;
  userReply(view, 1, 'one');
  userReply(view, 2, 'two');
  userReply(view, 3, 'three');
  const [one, two, three] = streamEl.children.filter((c) => c.className === 'chat-user');
  one._rect = { top: -500, bottom: -460 };
  two._rect = { top: -200, bottom: -160 };
  three._rect = { top: 150, bottom: 190 };
  streamEl.dispatchEvent({ type: 'scroll' });
  assert.equal(byId.get('chat-jump-nav').hidden, false);
  byId.get('chat-jump-prev').dispatchEvent({ type: 'click' });
  assert.ok(two._scrolledIntoViewWith, 'prev lands on the nearest message above');
  assert.equal(one._scrolledIntoViewWith, undefined);
  assert.equal(two.classList.contains('chat-jump-target'), true);
  byId.get('chat-jump-next').dispatchEvent({ type: 'click' });
  assert.ok(three._scrolledIntoViewWith, 'next lands on the nearest message below');
});

test('a message a jump just landed on is not the next target', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  const streamEl = byId.get('chat-stream');
  streamEl._rect = { top: 0, bottom: 400 };
  streamEl.scrollHeight = 1000;
  streamEl.clientHeight = 400;
  userReply(view, 1, 'one');
  userReply(view, 2, 'two');
  const [one, two] = streamEl.children.filter((c) => c.className === 'chat-user');
  one._rect = { top: 20, bottom: 60 };
  two._rect = { top: 300, bottom: 340 };
  streamEl.dispatchEvent({ type: 'scroll' });
  byId.get('chat-jump-next').dispatchEvent({ type: 'click' });
  assert.equal(one._scrolledIntoViewWith, undefined);
  assert.ok(two._scrolledIntoViewWith);
});

test('next is disabled when the stream is scrolled to the bottom', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  const streamEl = byId.get('chat-stream');
  streamEl._rect = { top: 0, bottom: 400 };
  streamEl.scrollHeight = 1000;
  streamEl.scrollTop = 600;
  streamEl.clientHeight = 400;
  userReply(view, 1, 'one');
  userReply(view, 2, 'two');
  const [one, two] = streamEl.children.filter((c) => c.className === 'chat-user');
  one._rect = { top: -300, bottom: -260 };
  two._rect = { top: 50, bottom: 90 };
  streamEl.dispatchEvent({ type: 'scroll' });
  assert.equal(byId.get('chat-jump-prev').disabled, false);
  assert.equal(byId.get('chat-jump-next').disabled, true);
});

test('next stays enabled just short of the bottom, where a jump can still move', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  const streamEl = byId.get('chat-stream');
  streamEl._rect = { top: 0, bottom: 400 };
  userReply(view, 1, 'one');
  userReply(view, 2, 'two');
  const [one, two] = streamEl.children.filter((c) => c.className === 'chat-user');
  streamEl.scrollHeight = 1000;
  streamEl.scrollTop = 565;
  streamEl.clientHeight = 400;
  one._rect = { top: -300, bottom: -260 };
  two._rect = { top: 50, bottom: 90 };
  streamEl.dispatchEvent({ type: 'scroll' });
  assert.equal(byId.get('chat-jump-next').disabled, false);
});

test('next from the last user message scrolls to the bottom', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  const streamEl = byId.get('chat-stream');
  streamEl._rect = { top: 0, bottom: 400 };
  userReply(view, 1, 'one');
  const [one] = streamEl.children.filter((c) => c.className === 'chat-user');
  one._rect = { top: 0, bottom: 40 };
  streamEl.scrollHeight = 1000;
  streamEl.scrollTop = 100;
  streamEl.clientHeight = 400;
  streamEl.dispatchEvent({ type: 'scroll' });
  assert.equal(byId.get('chat-jump-next').disabled, false);
  byId.get('chat-jump-next').dispatchEvent({ type: 'click' });
  assert.equal(streamEl.scrollTop, 1000);
  assert.equal(one._scrolledIntoViewWith, undefined);
});

test('the jump highlight only ever clears the bubble it was actually pulsing', async () => {
  const { view, byId, runTimers } = await mountView();
  view.mount('d1/s1');
  const streamEl = byId.get('chat-stream');
  streamEl._rect = { top: 0, bottom: 400 };
  userReply(view, 1, 'first');
  userReply(view, 2, 'second');
  const [first, second] = streamEl.children.filter((c) => c.className === 'chat-user');
  first._rect = { top: -300, bottom: -260 };
  second._rect = { top: -100, bottom: -60 };
  byId.get('chat-jump-prev').dispatchEvent({ type: 'click' });
  assert.equal(second.classList.contains('chat-jump-target'), true);
  second._rect = { top: 0, bottom: 40 };
  byId.get('chat-jump-prev').dispatchEvent({ type: 'click' });
  assert.equal(first.classList.contains('chat-jump-target'), true);
  runTimers();
  assert.equal(first.classList.contains('chat-jump-target'), false);
  assert.equal(second.classList.contains('chat-jump-target'), false);
});

test('isHumanTypedUserItem rejects Agent-Wrangler-authored notices, accepts everything else', async () => {
  const { isHumanTypedUserItem, AGENT_WRANGLER_NOTICE_PREFIX } = await import('./chat-view.js');
  assert.equal(isHumanTypedUserItem({ event: { text: 'a real question' } }), true);
  assert.equal(isHumanTypedUserItem({ event: { text: `${AGENT_WRANGLER_NOTICE_PREFIX} 📬 New mail — 1 message. Call read_mail now, then continue your work.` } }), false);
  assert.equal(isHumanTypedUserItem({ event: { text: `${AGENT_WRANGLER_NOTICE_PREFIX} PR #42: checks passing` } }), false);
  assert.equal(isHumanTypedUserItem({ event: {} }), true, 'an image-only paste has no text and is still human');
});

test('a mail/PR-nudge bubble is never the jump target, even as the newest one', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  const streamEl = byId.get('chat-stream');
  streamEl._rect = { top: 0, bottom: 400 };
  view.onChatReply({ sessionId: 's1', token: 1, offset: 1, epoch: 0, events: [{ kind: 'user', text: 'a real question' }] });
  const humanNode = streamEl.children.find((c) => c.className === 'chat-user');
  // Delivered AFTER the human's own message, and renders in the same bubble
  // style (CLAUDE.md's mailbox bullet: it belongs on screen) — but it must not
  // displace the real message as the jump target.
  view.onChatReply({ sessionId: 's1', token: 1, offset: 2, epoch: 0, events: [{ kind: 'user', text: '[Agent Wrangler] 📬 New mail — 1 message. Call read_mail now, then continue your work.' }] });
  const mailNode = streamEl.children.filter((c) => c.className === 'chat-user')[1];
  humanNode._rect = { top: -100, bottom: -20 };
  mailNode._rect = { top: 50, bottom: 80 };
  streamEl.dispatchEvent({ type: 'scroll' });
  assert.equal(byId.get('chat-jump-nav').hidden, false, 'the human message is still off screen');
  byId.get('chat-jump-prev').dispatchEvent({ type: 'click' });
  assert.ok(humanNode._scrolledIntoViewWith, 'jumped to the real message');
  assert.equal(mailNode._scrolledIntoViewWith, undefined, 'never jumped to the mail bubble');
});

test('mounting a different session resets the jump navigator', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  view.onChatReply({ sessionId: 's1', token: 1, offset: 1, epoch: 0, events: [{ kind: 'user', text: 'hi' }] });
  const streamEl = byId.get('chat-stream');
  streamEl.children.find((c) => c.className === 'chat-user')._rect = { top: -100, bottom: -20 };
  streamEl.dispatchEvent({ type: 'scroll' });
  assert.equal(byId.get('chat-jump-nav').hidden, false);
  view.mount('d1/s2');
  assert.equal(byId.get('chat-jump-nav').hidden, true, 'a fresh session has nothing yet to jump to');
});

// --- the dead-pane exit notice --------------------------------------------

test('setExitNotice renders a labelled block with the exact captured text', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  view.setExitNotice('boom: process exited 1\nAW_VERIFY_MARKER');
  const el = byId.get('chat-exit-notice');
  assert.equal(el.hidden, false);
  assert.equal(el.children.length, 2, 'a head line plus the preformatted body');
  assert.match(el.children[0].textContent, /exited/i);
  assert.equal(el.children[1].textContent, 'boom: process exited 1\nAW_VERIFY_MARKER');
});

test('setExitNotice(null) hides the block and clears its content', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  view.setExitNotice('some output');
  view.setExitNotice(null);
  const el = byId.get('chat-exit-notice');
  assert.equal(el.hidden, true);
  assert.equal(el.children.length, 0);
});

test('mounting a different session clears the previous one\'s exit notice', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  view.setExitNotice('s1 died here');
  view.mount('d1/s2');
  const el = byId.get('chat-exit-notice');
  assert.equal(el.hidden, true, 's2 has not died — must not inherit s1\'s banner');
  assert.equal(el.children.length, 0);
});

test('unmount clears the exit notice too', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  view.setExitNotice('s1 died here');
  view.unmount();
  const el = byId.get('chat-exit-notice');
  assert.equal(el.hidden, true);
});

// --- the needs-you notice bar, including the waitingFor-specific wording -----

test('setStatus(needs-you) with no waitingFor shows the generic line and blocks the composer', async () => {
  const { view, byId, input } = await mountView();
  view.mount('d1/s1');
  view.setStatus('needs-you');
  const bar = byId.get('chat-notice-bar');
  assert.equal(bar.hidden, false);
  assert.match(bar.children[0].textContent, /waiting on you/i);
  assert.equal(input.disabled, true);
  assert.equal(byId.get('chat-send').disabled, true);
});

test('setStatus(needs-you, waitingFor) shows the specific reason, not "this needs the terminal" verbatim for an unrelated cause', async () => {
  const { view, byId, input } = await mountView();
  view.mount('d1/s1');
  view.setStatus('needs-you', 'Codex has a CLI update available');
  const bar = byId.get('chat-notice-bar');
  assert.equal(bar.hidden, false);
  assert.match(bar.children[0].textContent, /Codex has a CLI update available/);
  assert.equal(input.disabled, true);
  assert.equal(byId.get('chat-send').disabled, true);
  // The regression this guards: appending a hardcoded "this needs the
  // terminal" to an arbitrary waitingFor overclaims for a reason (e.g. a
  // dropped API connection) that isn't itself a terminal matter — see
  // CLAUDE.md and the PR discussion. The wording must describe why Send is
  // blocked, not assert the underlying cause lives in the terminal.
  assert.doesNotMatch(bar.children[0].textContent, /this needs the terminal\.$/);
});

test('a "Terminal →" button is offered and calls onGoTerminal for the mounted session', async () => {
  const goTo = [];
  const { view, byId } = await mountView({ onGoTerminal: (id) => goTo.push(id) });
  view.mount('d1/s1');
  view.setStatus('needs-you', 'Codex has a CLI update available');
  const bar = byId.get('chat-notice-bar');
  bar.children[1].dispatchEvent({ type: 'click' });
  assert.deepEqual(goTo, ['d1/s1']);
});

test('setStatus(needs-you, waitingFor, "api-error") shows a non-blocking notice with no Terminal button', async () => {
  const { view, byId, input } = await mountView();
  view.mount('d1/s1');
  view.setStatus('needs-you', 'API error — connection closed mid-response', 'api-error');
  const bar = byId.get('chat-notice-bar');
  assert.equal(bar.hidden, false);
  assert.match(bar.children[0].textContent, /API error — connection closed mid-response/);
  assert.match(bar.children[0].textContent, /retry/i);
  assert.equal(bar.children.length, 1, 'no Terminal button for a retryable api error');
  assert.equal(input.disabled, false, 'sending a new message is how you retry, so the composer stays live');
  assert.doesNotMatch(bar.children[0].textContent, /this needs the terminal\.$/);
});

test('an api-error needs-you does not block Send once the composer has text', async () => {
  const { view, byId, input } = await mountView();
  view.mount('d1/s1');
  view.setStatus('needs-you', 'API error — connection closed mid-response', 'api-error');
  input.value = 'try again';
  input.dispatchEvent({ type: 'input' });
  assert.equal(byId.get('chat-send').disabled, false);
});

test('clearing needs-you re-enables the composer and hides the bar', async () => {
  const { view, byId, input } = await mountView();
  view.mount('d1/s1');
  view.setStatus('needs-you', 'Codex has a CLI update available');
  view.setStatus('idle');
  const bar = byId.get('chat-notice-bar');
  assert.equal(bar.hidden, true);
  assert.equal(input.disabled, false);
});

test('an input gate disables the composer with its reason, refuses a send and lifts cleanly', async () => {
  const { view, byId, input, sent } = await mountView();
  view.mount('d1/s1');
  view.setStatus('idle');
  input.value = 'hello';
  input.dispatchEvent({ type: 'input' });
  view.setInputGate({ reason: 'Prompt cache expired — unlock from the card' });
  assert.equal(input.disabled, true);
  assert.equal(byId.get('chat-send').disabled, true);
  assert.equal(input.placeholder, 'Prompt cache expired — unlock from the card');
  // The graph's next setStatus keeps it locked.
  view.setStatus('idle');
  assert.equal(input.disabled, true);
  const before = sent.filter((m) => m.type === 'message').length;
  send(input);
  assert.equal(sent.filter((m) => m.type === 'message').length, before);
  view.setInputGate(null);
  assert.equal(input.disabled, false);
  assert.equal(byId.get('chat-send').disabled, false);
  assert.equal(input.placeholder, 'Send a prompt…');
});

test('the suggested prompt stays hidden while a sent prompt is still echoed locally', async () => {
  const { view, input, sent, byId } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  const chat = sent.find((m) => m.type === 'chat');
  view.onChatReply({ sessionId: 'sess-1', token: chat.token, offset: 1, events: [], suggestion: 'commit and open a PR' });
  assert.equal(byId.get('chat-suggestion').hidden, false);
  input.value = 'hi';
  send(input);
  assert.equal(byId.get('chat-suggestion').hidden, true);
  view.onMessageResult({ requestId: sent.find((m) => m.type === 'message').requestId, sessionId: 'sess-1', ok: true });
  assert.equal(byId.get('chat-suggestion').hidden, true);
  view.onChatReply({ sessionId: 'sess-1', token: chat.token, offset: 5, events: [{ kind: 'user', text: 'hi' }], suggestion: 'commit and open a PR' });
  assert.equal(byId.get('chat-suggestion').hidden, false);
});

test('a queued prompt stays below output that arrives after it was sent', async () => {
  const { view, input, sent, byId } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = 'later';
  send(input);
  view.onMessageResult({ requestId: sent.find((m) => m.type === 'message').requestId, sessionId: 'sess-1', ok: true });
  const chat = sent.find((m) => m.type === 'chat');
  view.onChatReply({ sessionId: 'sess-1', token: chat.token, offset: 3, events: [{ kind: 'assistant', text: 'still working' }] });
  const kids = byId.get('chat-stream').children;
  assert.equal(kids.at(-1).className, 'chat-queue');
  assert.ok(kids.some((k) => k.className !== 'chat-user'));
});

test('queued prompts survive leaving the view and coming back', async () => {
  const { view, input, sent, byId } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = 'wait for me';
  send(input);
  view.onMessageResult({ requestId: sent.find((m) => m.type === 'message').requestId, sessionId: 'sess-1', ok: true });
  view.unmount();
  assert.equal(echoNodes(byId).length, 0);
  view.mount('d1/sess-1');
  assert.equal(echoNodes(byId).length, 1);
  const [bubble] = echoNodes(byId);
  assert.equal(bubble.dataset.pending, 'queued');
  const chat = sent.filter((m) => m.type === 'chat').at(-1);
  view.onChatReply({ sessionId: 'sess-1', token: chat.token, offset: 4, events: [{ kind: 'user', text: 'wait for me', ts: Date.now() - 60000 }] });
  assert.equal(echoNodes(byId)[0], bubble);
  view.onChatReply({ sessionId: 'sess-1', token: chat.token, offset: 9, events: [{ kind: 'user', text: 'wait for me', ts: Date.now() + 1000 }] });
  assert.equal(echoNodes(byId).length, 2);
  assert.equal(echoNodes(byId).some((n) => n.dataset.pending), false);
});

test('several queued prompts share one tray with a single heading', async () => {
  const { view, input, sent, byId } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  for (const text of ['abc', 'foobar']) {
    input.value = text;
    send(input);
    view.onMessageResult({ requestId: sent.filter((m) => m.type === 'message').at(-1).requestId, sessionId: 'sess-1', ok: true });
  }
  const trays = [...new Set(byId.get('chat-stream').children.filter((c) => c.className === 'chat-queue'))];
  assert.equal(trays.length, 1);
  assert.equal(new Set(echoNodes(byId)).size, 2);
  assert.match(trays[0].children[0].textContent, /Queued · 2 waiting/);
});

test('a send hands focus back to the composer once delivery is acknowledged', async () => {
  const { view, input, sent, document } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  let focused = 0;
  input.focus = () => { focused += 1; };
  document.activeElement = input;
  input.value = 'hello';
  send(input);
  assert.equal(input.disabled, true);
  document.activeElement = document.body;
  view.onMessageResult({ requestId: sent.find((m) => m.type === 'message').requestId, sessionId: 'sess-1', ok: true });
  assert.equal(input.disabled, false);
  assert.equal(focused, 1);
});

test('a prompt with an attachment is matched through the TUI image marker', async () => {
  const { echoMatchesEvent } = await import('./chat-view.js');
  const echo = { text: 'Explain this', images: ['a.png', 'b.png'], sentAt: 1000 };
  assert.equal(echoMatchesEvent(echo, { text: '[Image #1][Image #2]Explain this', ts: 1500 }), true);
  assert.equal(echoMatchesEvent(echo, { text: 'Explain this', ts: 1500 }), true);
  assert.equal(echoMatchesEvent({ text: '', images: ['a.png'], sentAt: 1000 }, { text: '[Image #1]', ts: 1500 }), true);
  assert.equal(echoMatchesEvent({ text: '', images: ['a.png'], sentAt: 1000 }, { text: '', ts: 1500 }), false);
  assert.equal(echoMatchesEvent({ text: '[Image #1] shows the error', images: ['a.png'], sentAt: 1000 }, { text: '[Image #2][Image #1] shows the error', ts: 1500 }), true);
  const literal = { text: 'Compare [Image #1] with [Image #2]', images: [], sentAt: 1000 };
  assert.equal(echoMatchesEvent(literal, { text: 'Compare [Image #1] with [Image #2]', ts: 1500 }), true);
  assert.equal(echoMatchesEvent({ ...literal, images: ['a.png', 'b.png'] }, { text: '[Image #1][Image #2]Compare [Image #1] with [Image #2]', ts: 1500 }), true);
});

test('a shell command sent with a space after ! leaves the pending tray once recorded', async () => {
  const { scanChatText } = await import('../server/chat-events.js');
  const { view, input, sent, byId } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  input.value = '! gh pr view 123 --repo acme/widgets';
  send(input);
  view.onMessageResult({ requestId: sent.find((m) => m.type === 'message').requestId, sessionId: 'sess-1', ok: true });
  assert.equal(echoNodes(byId)[0].dataset.pending, 'queued');
  const { events } = scanChatText(JSON.stringify({
    type: 'user', timestamp: new Date().toISOString(),
    message: { role: 'user', content: '<bash-input> gh pr view 123 --repo acme/widgets</bash-input>' },
  }), 'claude');
  const chat = sent.find((m) => m.type === 'chat');
  view.onChatReply({ sessionId: 'sess-1', token: chat.token, offset: 10, events });
  assert.equal(echoNodes(byId).length, 1);
  assert.equal(echoNodes(byId)[0].dataset.pending, undefined);
  assert.equal(byId.get('chat-stream').children.some((n) => n.className === 'chat-queue'), false);
});

test('a pasted tab the TUI expanded to spaces still matches its echo', async () => {
  const { echoMatchesEvent, echoRunMatchingEvent } = await import('./chat-view.js');
  const typed = 'error: overwritten by merge:\n\tdocs/nomenclature.md\nAborting';
  const recorded = 'error: overwritten by merge:\n    docs/nomenclature.md\nAborting';
  assert.equal(echoMatchesEvent({ text: typed, images: [], sentAt: 1000 }, { text: recorded, ts: 1500 }), true);
  assert.equal(echoMatchesEvent({ text: 'a\tb', images: [], sentAt: 1000 }, { text: 'a b', ts: 1500 }), true);
  assert.equal(echoMatchesEvent({ text: 'a b', images: [], sentAt: 1000 }, { text: 'ab', ts: 1500 }), false);
  assert.equal(echoMatchesEvent({ text: 'a\nb', images: [], sentAt: 1000 }, { text: 'a b', ts: 1500 }), false);
  const a = { text: 'one\ttwo', images: [], sentAt: 1000 };
  const b = { text: '\tthree', images: [], sentAt: 2000 };
  assert.deepEqual(echoRunMatchingEvent([a, b], { text: 'one  two    three', ts: 4000 }), [a, b]);
});

test('prompts the agent folded into one message are all matched by it', async () => {
  const { echoRunMatchingEvent } = await import('./chat-view.js');
  const e = (text, sentAt) => ({ text, images: [], sentAt });
  const a = e('first thing', 1000);
  const b = e('second thing', 2000);
  const c = e('third', 3000);
  assert.deepEqual(echoRunMatchingEvent([a, b], { text: 'first thingsecond thing', ts: 4000 }), [a, b]);
  assert.deepEqual(echoRunMatchingEvent([a, b, c], { text: 'first thing\n\nsecond thing\nthird', ts: 4000 }), [a, b, c]);
  assert.deepEqual(echoRunMatchingEvent([a, b, c], { text: 'second thingthird', ts: 4000 }), [b, c]);
  assert.deepEqual(echoRunMatchingEvent([a, b], { text: 'first thing', ts: 4000 }), []);
  assert.deepEqual(echoRunMatchingEvent([a, b], { text: 'first thingsecond thing and more', ts: 4000 }), []);
  assert.deepEqual(echoRunMatchingEvent([a, b], { text: 'first thingsecond thing', ts: -5000 }), []);
  assert.deepEqual(echoRunMatchingEvent([e('yes', 1000), e('yes', 5000)], { text: 'yesyes', ts: 2000 }), []);
  const img = { text: '', images: ['x.png'], sentAt: 1000 };
  assert.deepEqual(echoRunMatchingEvent([img, b], { text: '[Image #1]second thing', ts: 4000 }), [img, b]);
  assert.deepEqual(echoRunMatchingEvent([e('', 1000), b], { text: 'second thing', ts: 4000 }), []);
  assert.deepEqual(echoRunMatchingEvent([{ ...a, images: ['x.png'] }, b], { text: '[Image #1]first thingsecond thing', ts: 4000 }), [{ ...a, images: ['x.png'] }, b]);
});

test('history replayed by a remount cannot acknowledge a newer identical prompt', async () => {
  const { view, input, sent, byId } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  const sendOnce = () => {
    input.value = 'continue';
    send(input);
    view.onMessageResult({ requestId: sent.filter((m) => m.type === 'message').at(-1).requestId, sessionId: 'sess-1', ok: true });
  };
  sendOnce();
  const ts = Date.now() + 100;
  const reply = () => {
    const chat = sent.filter((m) => m.type === 'chat').at(-1);
    view.onChatReply({ sessionId: 'sess-1', token: chat.token, offset: 100, events: [{ kind: 'user', text: 'continue', ts }] });
  };
  reply();
  sendOnce();
  view.unmount();
  view.mount('d1/sess-1');
  reply();
  assert.equal(echoNodes(byId).filter((n) => n.dataset.pending).length, 1);
});

test('a terminal-origin prompt already shown cannot acknowledge a later identical send', async () => {
  const { view, input, sent, byId } = await mountView();
  view.mount('d1/sess-1');
  view.setStatus('idle');
  const ts = Date.now();
  const reply = () => {
    const chat = sent.filter((m) => m.type === 'chat').at(-1);
    view.onChatReply({ sessionId: 'sess-1', token: chat.token, offset: 50, events: [{ kind: 'user', text: 'continue', ts }] });
  };
  reply();
  input.value = 'continue';
  send(input);
  view.onMessageResult({ requestId: sent.find((m) => m.type === 'message').requestId, sessionId: 'sess-1', ok: true });
  view.unmount();
  view.mount('d1/sess-1');
  reply();
  assert.equal(echoNodes(byId).filter((n) => n.dataset.pending).length, 1);
});

function stubLocalStorage() {
  const store = new Map();
  globalThis.localStorage = { getItem: (k) => store.get(k) ?? null, setItem: (k, v) => store.set(k, String(v)) };
  return store;
}

test('queued prompts survive a reload and are dropped once the transcript records them', async () => {
  stubLocalStorage();
  try {
    const first = await mountView();
    first.view.mount('d1/sess-1');
    first.view.setStatus('idle');
    first.input.value = 'still waiting';
    send(first.input);
    first.view.onMessageResult({ requestId: first.sent.find((m) => m.type === 'message').requestId, sessionId: 'sess-1', ok: true });

    const reloaded = await mountView();
    reloaded.view.mount('d1/sess-1');
    const [bubble] = echoNodes(reloaded.byId);
    assert.equal(bubble.children.map((c) => c.textContent ?? c.data ?? c.nodeValue).join(''), 'still waiting');
    assert.equal(bubble.dataset.pending, 'queued');

    const chat = reloaded.sent.find((m) => m.type === 'chat');
    reloaded.view.onChatReply({ sessionId: 'sess-1', token: chat.token, offset: 10, events: [{ kind: 'user', text: 'still waiting' }] });
    assert.equal(echoNodes(reloaded.byId)[0].dataset.pending, undefined);

    const afterRecorded = await mountView();
    afterRecorded.view.mount('d1/sess-1');
    assert.equal(echoNodes(afterRecorded.byId).length, 0);
  } finally {
    delete globalThis.localStorage;
  }
});

test('a failed delivery is not persisted', async () => {
  const store = stubLocalStorage();
  try {
    const { view, input, sent } = await mountView();
    view.mount('d1/sess-1');
    view.setStatus('idle');
    input.value = 'nope';
    send(input);
    view.onMessageResult({ requestId: sent.find((m) => m.type === 'message').requestId, sessionId: 'sess-1', ok: false, error: 'x' });
    const { parseStoredEchoes } = await import('./chat-view.js');
    assert.equal(parseStoredEchoes(store.get('aw.chatEchoes')).size, 0);
  } finally {
    delete globalThis.localStorage;
  }
});

test('parseStoredEchoes drops expired and malformed entries and marks the rest queued', async () => {
  const { parseStoredEchoes, serializeEchoes, ECHO_MAX_AGE_MS } = await import('./chat-view.js');
  const now = 10_000_000;
  const raw = JSON.stringify([
    ['a', [{ requestId: 'r1', text: 'fresh', images: ['x.png'], sentAt: now - 1000 }, { text: 'old', sentAt: now - ECHO_MAX_AGE_MS - 1 }, { text: 5, sentAt: now }]],
    ['b', [{ text: 'old', sentAt: 0 }]],
    'junk',
  ]);
  const out = parseStoredEchoes(raw, now);
  assert.deepEqual([...out.keys()], ['a']);
  assert.equal(out.get('a').length, 1);
  assert.equal(out.get('a')[0].state, 'queued');
  assert.equal(out.get('a')[0].sessionId, 'a');
  assert.equal(parseStoredEchoes('not json', now).size, 0);
  assert.equal(parseStoredEchoes('{}', now).size, 0);
  assert.equal(parseStoredEchoes(serializeEchoes(out), now).get('a')[0].text, 'fresh');
});

test('blocking API errors keep the terminal action and disabled composer until recovery', async () => {
  const { view, byId, input } = await mountView();
  view.mount('d1/s1');
  view.setStatus('needs-you', 'Login expired · Please run /login', 'api-error-blocking');
  const bar = byId.get('chat-notice-bar');
  assert.equal(bar.hidden, false);
  assert.match(bar.children[0].textContent, /Login expired/);
  assert.doesNotMatch(bar.children[0].textContent, /retry/);
  assert.equal(bar.children[1].textContent, 'Terminal →');
  assert.equal(input.disabled, true);
  view.setStatus('idle');
  assert.equal(bar.hidden, true);
  assert.equal(input.disabled, false);
});

// --- a location card whose conversation Chat cannot read ---------------------

test('a reply marked unreadable says the conversation cannot be read right now, and clears once it can', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  view.onChatReply({ sessionId: 's1', token: 1, offset: 0, epoch: 0, events: [], unavailable: 'unreadable' });
  const el = byId.get('chat-unavailable');
  assert.equal(el.hidden, false);
  assert.match(el.textContent, /can't read this conversation right now/i);
  view.onChatReply({ sessionId: 's1', token: 1, offset: 10, epoch: 0, events: [{ kind: 'user', text: 'hello' }] });
  assert.equal(el.hidden, true);
  assert.equal(el.textContent, '');
});

test('a reply marked unsupported says Chat is not available for this card, and a remount clears it', async () => {
  const { view, byId } = await mountView();
  view.mount('d1/s1');
  view.onChatReply({ sessionId: 's1', token: 1, offset: 0, epoch: 0, events: [], unavailable: 'unsupported' });
  const el = byId.get('chat-unavailable');
  assert.equal(el.hidden, false);
  assert.match(el.textContent, /Chat isn't available for this card/);
  view.mount('d1/s2');
  assert.equal(el.hidden, true);
});

test('chat preserves a selected draft, waits for upload and sends a text file alone', async () => {
  const { view, sent, byId, input, fire } = await mountView();
  view.mount('d1/s1');
  input.value = 'draft';
  input.setSelectionRange(0, 5);
  const button = byId.get('chat-send');
  const paste = () => input.dispatchEvent({
    type: 'paste', preventDefault() {},
    clipboardData: { getData: (t) => t === 'text/plain' ? ' '.repeat(8000) : '' },
  });
  paste();
  assert.equal(input.value, 'draft');
  fire(button, 'click');
  assert.ok(button.disabled);
  assert.ok(!sent.some((m) => m.type === 'message'));
  await new Promise((resolve) => setImmediate(resolve));
  const upload = sent.find((m) => m.type === 'paste-image');
  view.onPasteImageResult({ token: upload.token, ok: true, name: 'paste-1-abcd.txt' });
  assert.equal(byId.get('chat-attachments').querySelector('.text-file').textContent, 'Paste 1.txt');
  input.value = '';
  fire(input, 'input');
  assert.equal(button.disabled, false);
  fire(button, 'click');
  assert.deepEqual(sent.find((m) => m.type === 'message').imageNames, ['paste-1-abcd.txt']);
});

test('chat refuses to send the draft after a disconnected upload until the failure is dismissed', async () => {
  const { view, sent, byId, input, fire } = await mountView({ onSend: (m) => m.type !== 'paste-image' });
  view.mount('d1/s1');
  input.value = 'instructions';
  input.dispatchEvent({ type: 'paste', preventDefault() {}, clipboardData: { getData: (t) => t === 'text/plain' ? 'x'.repeat(8000) : '' } });
  await new Promise((resolve) => setImmediate(resolve));
  fire(byId.get('chat-send'), 'click');
  assert.ok(!sent.some((m) => m.type === 'message'));
  fire(byId.get('chat-attachments').querySelector('.paste-failure'), 'click');
  assert.equal(byId.get('chat-send').disabled, false);
  assert.equal(input.value, 'instructions');
});

test('switching chats mid-upload leaves an interrupted paste warning on the original draft', async () => {
  const { view, byId, input } = await mountView();
  view.mount('d1/s1');
  input.value = 'draft';
  input.dispatchEvent({ type: 'paste', preventDefault() {}, clipboardData: { getData: (t) => t === 'text/plain' ? 'x'.repeat(8000) : '' } });
  view.mount('d1/s2');
  assert.equal(byId.get('chat-attachments').hidden, true);
  view.mount('d1/s1');
  assert.equal(input.value, 'draft');
  assert.equal(byId.get('chat-send').disabled, true);
  assert.match(byId.get('chat-attachments').querySelector('.paste-failure').textContent, /interrupted/);
});
