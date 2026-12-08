// Settings › Appearance › Card chips: one checkbox per session-card chip, beside
// a live sample card. Built with textContent: an extension's pill label is
// third-party.
//
// `opts` is {
//   chips: () => [{ key, label }],        core chips first, then extension pills
//   hidden: () => string[],                the user's hidden keys (the setting)
//   setHidden: (keys) => void,             saves the setting
//   renderSample: (el, hiddenSet) => void, draws the sample card into el
// }

function el(tag, props = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k === 'dataset') Object.assign(node.dataset, v);
    else if (k in node) node[k] = v;
    else node.setAttribute(k, v);
  }
  node.append(...children.filter((c) => c != null));
  return node;
}

// The user's hidden list after flipping `key` to `shown`, keeping the stored
// order and any key no chip offers now (an extension that is off today keeps
// its choice for when it is back).
export function nextHiddenChips(hidden, key, shown) {
  const rest = hidden.filter((k) => k !== key);
  return shown ? rest : [...rest, key];
}

export function mountCardChipsPanel(host, { chips, hidden, setHidden, renderSample }) {
  if (!host) return;
  const list = el('div', { className: 'card-chips-list', role: 'group', ariaLabel: 'Card chips' });
  const sample = el('div', { className: 'card-chips-sample' });
  const drawSample = () => renderSample(sample, new Set(hidden()));
  const current = new Set(hidden());
  for (const chip of chips()) {
    const box = el('input', { type: 'checkbox', checked: !current.has(chip.key), dataset: { chip: chip.key } });
    box.addEventListener('change', () => {
      setHidden(nextHiddenChips(hidden(), chip.key, box.checked));
      drawSample();
    });
    list.append(el('label', { className: 'card-chips-option' }, box, el('span', { textContent: chip.label })));
  }
  host.replaceChildren(list, sample);
  drawSample();
}
