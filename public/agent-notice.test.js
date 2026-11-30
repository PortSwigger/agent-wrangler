import { test } from 'node:test';
import assert from 'node:assert/strict';
import { agentNoticeFor, renderAgentNotice } from './agent-notice.js';

const notice = { text: 'Mind the terms.', links: [{ label: 'Terms', url: 'https://example.com/terms' }, { label: 'FAQ', url: 'https://example.com/faq' }] };
const agents = [{ id: 'claude', notice: null }, { id: 'agy', notice }];

test("the picked agent's notice is shown, and no other agent's", () => {
  assert.deepEqual(agentNoticeFor(agents, 'agy'), notice);
  assert.equal(agentNoticeFor(agents, 'claude'), null);
  assert.equal(agentNoticeFor(agents, 'codex'), null);
  assert.equal(agentNoticeFor(undefined, 'agy'), null);
  assert.equal(agentNoticeFor([{ id: 'agy', notice: { text: '' } }], 'agy'), null);
});

test('only https links are kept', () => {
  const mixed = { text: 'x', links: [{ label: 'ok', url: 'https://example.com' }, { label: 'js', url: 'javascript:alert(1)' }, { label: 'http', url: 'http://example.com' }, null] };
  assert.deepEqual(agentNoticeFor([{ id: 'agy', notice: mixed }], 'agy').links, [{ label: 'ok', url: 'https://example.com' }]);
});

// A stand-in element: enough DOM for renderAgentNotice.
function fakeElement() {
  const hidden = new Set(['hidden']);
  const el = {
    nodes: [],
    classList: { toggle: (c, on) => (on ? hidden.add(c) : hidden.delete(c)), contains: (c) => hidden.has(c) },
    replaceChildren: () => { el.nodes = []; },
    append: (n) => el.nodes.push(n),
    ownerDocument: { createElement: (tag) => ({ tag }) },
  };
  return el;
}

test('the notice renders as text with links that open in a new tab, and hides when cleared', () => {
  const el = fakeElement();
  renderAgentNotice(el, notice);
  assert.equal(el.classList.contains('hidden'), false);
  assert.equal(el.nodes[0], 'Mind the terms.');
  const links = el.nodes.filter((n) => typeof n === 'object');
  assert.deepEqual(links.map((a) => [a.textContent, a.href, a.target, a.rel]), [
    ['Terms', 'https://example.com/terms', '_blank', 'noopener noreferrer'],
    ['FAQ', 'https://example.com/faq', '_blank', 'noopener noreferrer'],
  ]);
  renderAgentNotice(el, null);
  assert.equal(el.classList.contains('hidden'), true);
  assert.deepEqual(el.nodes, []);
});
