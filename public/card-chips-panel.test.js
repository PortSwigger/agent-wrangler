import { test } from 'node:test';
import assert from 'node:assert/strict';

// Just enough DOM for the panel: properties it sets, listeners it adds, and a
// tag/class querySelectorAll.
function mkEl(tag) {
  const listeners = {};
  return {
    tagName: tag.toUpperCase(), children: [], dataset: {}, attrs: {}, className: '', textContent: '', type: '', checked: false, role: '', ariaLabel: '',
    setAttribute(k, v) { this.attrs[k] = v; },
    append(...c) { this.children.push(...c.filter(Boolean)); },
    replaceChildren(...c) { this.children = []; this.append(...c); },
    addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
    fire(type) { for (const fn of listeners[type] || []) fn({}); },
    querySelectorAll(sel) { return walk(this).slice(1).filter((e) => (sel.startsWith('.') ? e.className === sel.slice(1) : e.tagName === sel.toUpperCase())); },
  };
}
const walk = (el, out = []) => { out.push(el); for (const c of el.children || []) if (typeof c === 'object') walk(c, out); return out; };
globalThis.document = { createElement: mkEl };

const { mountCardChipsPanel, nextHiddenChips } = await import('./card-chips-panel.js');

const CHIPS = [{ key: 'core:age', label: 'Age' }, { key: 'core:model', label: 'Model' }, { key: 'core:tokens', label: 'Tokens' }, { key: 'notes:pill', label: '<b>Notes</b>' }];

function mount(initial = []) {
  let hidden = initial;
  const samples = [];
  const host = mkEl('div');
  mountCardChipsPanel(host, {
    chips: () => CHIPS,
    hidden: () => hidden,
    setHidden: (keys) => { hidden = keys; },
    renderSample: (el, set) => samples.push([...set]),
  });
  return { host, samples, boxes: host.querySelectorAll('input'), hidden: () => hidden };
}

test('one checkbox per chip, labelled with its label as text, ticked unless hidden', () => {
  const { host, boxes, samples } = mount(['core:model']);
  assert.deepEqual(boxes.map((b) => [b.dataset.chip, b.checked]), [['core:age', true], ['core:model', false], ['core:tokens', true], ['notes:pill', true]]);
  assert.deepEqual(host.querySelectorAll('span').map((s) => s.textContent), ['Age', 'Model', 'Tokens', '<b>Notes</b>']);
  assert.deepEqual(samples, [['core:model']], 'the sample card draws once on mount with the hidden set');
});

test('unticking hides the chip, ticking shows it again, and the sample redraws each time', () => {
  const p = mount();
  const tokens = p.boxes[2];
  tokens.checked = false; tokens.fire('change');
  assert.deepEqual(p.hidden(), ['core:tokens']);
  const model = p.boxes[1];
  model.checked = false; model.fire('change');
  assert.deepEqual(p.hidden(), ['core:tokens', 'core:model']);
  tokens.checked = true; tokens.fire('change');
  assert.deepEqual(p.hidden(), ['core:model']);
  assert.deepEqual(p.samples.at(-1), ['core:model']);
  assert.equal(p.samples.length, 4);
});

test('a hidden key no chip offers now is kept', () => {
  assert.deepEqual(nextHiddenChips(['gone:pill'], 'core:age', false), ['gone:pill', 'core:age']);
  assert.deepEqual(nextHiddenChips(['gone:pill', 'core:age'], 'core:age', true), ['gone:pill']);
});

test('no host draws nothing', () => {
  assert.doesNotThrow(() => mountCardChipsPanel(null, {}));
});
