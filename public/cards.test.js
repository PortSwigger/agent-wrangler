import { setProviderMetadata } from './provider-metadata.js';
import { registeredAgents, providerMetadata } from '../server/agents/index.js';
setProviderMetadata(registeredAgents().map(providerMetadata));
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  STATUS_WORDS, PR_DOT_TITLE,
  linkChipsHtml, drawableLinks, visibleTaskLinkCount, sessionCardHtml, devcontainerChip, workerStatusWord, workerRowHtml,
  workflowBoxHtml, renderTileCards, snoozedRowHtml, taskBodyHostHtml,
  tileHtml, ghostHtml, mailBadgeHtml, mailBlockedHtml, modelPillHtml, compactPillHtml, tokenChipHtml, cardPillHostHtml,
  visibleSubAgents, SUBAGENT_RECENT_MS, subagentZoneHtml, subagentPillHtml, subagentRowHtml,
  subagentDividerHtml, CORE_CHIPS,
} from './cards.js';
import { SAMPLE_SESSION } from './sample-session.js';
import { maxContextWindowFor } from '../server/agents/index.js';
import { chip as jiraChip } from '../server/extensions/builtin/jira/public/index.js';

// A render context matching app.js `cardCtx()`. Derived-status helpers are the real
// shapes (a status word, a bar affordance, a snooze phase) so the builders exercise
// the same branches they do on the board.
function ctx(over = {}) {
  return {
    selectedCard: null,
    selectedNewSlot: null,
    flashingPr: new Set(),
    collapsedWorkflows: new Set(),
    collapsedSnoozed: new Set(),
    activitySortedTasks: new Set(),
    justFinished: new Set(),
    cardState: (s) => s.status || 'idle',
    barWord: (s) => (s.managed ? (STATUS_WORDS[s.status] || '?') : 'resume'),
    phaseOf: (s) => (s.snooze && s.snooze.until ? 'asleep' : 'awake-none'),
    ADHOC_ID: 'adhoc',
    isChildFullView: (s) => Boolean(s.childFullView),
    linkChip: (l) => {
      const c = jiraChip(l, null, { settings: () => ({}) });
      return c && { key: 'jira:jira', href: '', icon: '', ...c };
    },
    ...over,
  };
}

const sess = (over = {}) => {
  const s = { sessionId: 's1', label: 'my session', cwd: '/home/me/repo', managed: true, status: 'working', agent: 'claude', ...over };
  return { deckId: 'd1', cardKey: `d1/${s.sessionId}`, ...s };
};

test('linkChipsHtml: empty / non-array → empty string', () => {
  assert.equal(linkChipsHtml(null, ctx()), '');
  assert.equal(linkChipsHtml([], ctx()), '');
  assert.equal(linkChipsHtml(undefined, ctx()), '');
});

test('linkChipsHtml: a PR link renders #number, an anchor, and a status dot', () => {
  const html = linkChipsHtml([{ type: 'pr', number: 42, url: 'https://github.com/o/r/pull/42', checkStatus: 'passing' }], ctx());
  assert.match(html, /#42/);
  assert.match(html, /<a class="link-chip"/);
  assert.match(html, /href="https:\/\/github.com\/o\/r\/pull\/42"/);
  assert.match(html, /pr-dot pr-passing/);
  assert.match(html, new RegExp(PR_DOT_TITLE.passing));
});

test('linkChipsHtml: no dot when checkStatus is none/absent', () => {
  assert.doesNotMatch(linkChipsHtml([{ type: 'pr', number: 1, url: 'https://x/pull/1', checkStatus: 'none' }], ctx()), /pr-dot/);
  assert.doesNotMatch(linkChipsHtml([{ type: 'pr', number: 1, url: 'https://x/pull/1' }], ctx()), /pr-dot/);
});

test('linkChipsHtml: flashingPr adds the one-shot alert modifier for that url', () => {
  const url = 'https://x/pull/7';
  const html = linkChipsHtml([{ type: 'pr', number: 7, url, checkStatus: 'failing' }], ctx({ flashingPr: new Set([url]) }));
  assert.match(html, /pr-dot--alert/);
});

test('linkChipsHtml: dirty renders its own dot and takes precedence over checkStatus', () => {
  const html = linkChipsHtml([{ type: 'pr', number: 3, url: 'https://x/pull/3', checkStatus: 'passing', dirty: true }], ctx());
  assert.match(html, /pr-dot pr-dirty/);
  assert.doesNotMatch(html, /pr-passing/);
});

test('linkChipsHtml: jira link uses its key; a non-http url renders as a span, not a link', () => {
  const jira = linkChipsHtml([{ type: 'jira', key: 'ENT-9', url: 'https://jira/ENT-9' }], ctx());
  assert.match(jira, /ENT-9/);
  const unsafe = linkChipsHtml([{ type: 'jira', key: 'ENT-9', url: 'javascript:alert(1)' }], ctx());
  assert.match(unsafe, /<span class="link-chip"/);
  assert.doesNotMatch(unsafe, /<a /);
});

test('linkChipsHtml: a non-pr link nothing answers for draws no chip, and drawableLinks drops it', () => {
  const links = [{ type: 'jira', key: 'ENT-9' }, { type: 'pr', number: 7, url: 'https://x/pull/7' }];
  const off = ctx({ linkChip: () => null });
  assert.doesNotMatch(linkChipsHtml(links, off), /ENT-9/);
  assert.match(linkChipsHtml(links, off), /#7/);
  assert.deepEqual(drawableLinks(links, off).map((l) => l.type), ['pr']);
  assert.deepEqual(drawableLinks(links, ctx()).map((l) => l.type), ['jira', 'pr']);
});

test('sessionCardHtml: escapes label, carries data-sid and the card key, marks selection', () => {
  const html = sessionCardHtml(sess({ label: '<x>' }), ctx({ selectedCard: 'd1/s1' }));
  assert.match(html, /data-sid="s1" draggable="[a-z]+" data-card="d1\/s1"/);
  assert.match(html, /&lt;x&gt;/);
  assert.match(html, /session-card [^"]*selected/);
});

test('sessionCardHtml: carries the card.pill slot host, between the core chips and the links', () => {
  const html = sessionCardHtml(sess({ links: [{ type: 'pr', url: 'https://github.com/o/r/pull/1', number: 1 }] }), ctx());
  assert.match(html, /<span class="card-meta-ext"><\/span>/);
  assert.ok(html.indexOf('card-meta-ext') < html.indexOf('card-meta-links'), 'the host sits before the right-aligned links');
  assert.ok(html.indexOf('card-meta-ext') > html.indexOf('class="card-meta"'), 'and inside the chips row');
  // Empty and unconditional: cards.js knows nothing about which extensions are
  // loaded — app.js mountCardPills fills the hosts after the render.
  assert.equal(cardPillHostHtml(), '<span class="card-meta-ext"></span>');
  assert.equal((sessionCardHtml(sess(), ctx()).match(/card-meta-ext/g) || []).length, 1);
});

// A worker spine row has no chip row to host a pill; a snoozed row is not a card.
test('workerRowHtml and snoozedRowHtml carry no card.pill host', () => {
  assert.doesNotMatch(workerRowHtml(sess(), ctx()), /card-meta-ext/);
  assert.doesNotMatch(snoozedRowHtml(sess({ snooze: { until: Date.now() + 1000 } }), ctx()), /card-meta-ext/);
});

test('sessionCardHtml: a slot selection suppresses the card ring', () => {
  const html = sessionCardHtml(sess(), ctx({ selectedCard: 'd1/s1', selectedNewSlot: 'adhoc' }));
  assert.doesNotMatch(html, /session-card [^"]*\bselected\b/);
});

test('sessionCardHtml: dormant (unmanaged) session gets the dormant class', () => {
  assert.match(sessionCardHtml(sess({ managed: false }), ctx()), /session-card [^"]*dormant/);
});

test('sessionCardHtml: codex cost is prefixed with ~, claude is not', () => {
  assert.match(sessionCardHtml(sess({ agent: 'codex', usd: 1.5 }), ctx()), /~1\.50/);
  assert.match(sessionCardHtml(sess({ agent: 'claude', usd: 1.5 }), ctx()), /(?<!~)1\.50/);
});

test('sessionCardHtml: shows the short model label with a CPU icon only when resolved', () => {
  const known = sessionCardHtml(sess({ modelPill: { label: 'gpt-5.6 sol', title: 'gpt-5.6-sol' } }), ctx());
  const unknown = sessionCardHtml(sess({ modelPill: null }), ctx());
  assert.match(known, /<span class="card-tag model-pill" title="gpt-5\.6-sol" data-chip="core:model"><svg class="icon"[^>]*>[^]*<\/svg><span class="model-pill-label">gpt-5\.6 sol<\/span><\/span>/);
  assert.doesNotMatch(unknown, /model-pill/);
});

test('modelPillHtml: keeps the label in its own truncatable element', () => {
  const html = modelPillHtml({ label: 'an-unrecognised-model-with-a-very-long-id', title: 'raw-model-id' });
  assert.match(html, /<span class="model-pill-label">an-unrecognised-model-with-a-very-long-id<\/span>/);
});

test('tokenChipHtml: empty unless expanded AND tokens are present', () => {
  assert.equal(tokenChipHtml({ tokens: { input: 1000, output: 2000 } }), ''); // no `expanded`
  assert.equal(tokenChipHtml({ tokens: { input: 1000, output: 2000 } }, { expanded: false }), '');
  assert.equal(tokenChipHtml({}, { expanded: true }), ''); // no tokens
});

test('tokenChipHtml: leads with its icon, input before output, only once expanded', () => {
  const html = tokenChipHtml({ tokens: { input: 45600, output: 12300 } }, { expanded: true });
  assert.match(html, /<span class="card-tag" title="[^"]*"><svg class="icon"[^>]*>[^]*<\/svg>45\.6k in · 12\.3k out<\/span>/);
});

test('compactPillHtml: empty when there is nothing to show', () => {
  assert.equal(compactPillHtml({ agent: 'codex' }), '');
  assert.equal(compactPillHtml({ agent: 'codex', autoCompactTokens: null, modelContextWindow: null }), '');
});

test('compactPillHtml: no text label — just the icon, a bare figure, and a tooltip carrying the meaning', () => {
  const html = compactPillHtml({ autoCompactTokens: 250000 });
  assert.match(html, /<span class="card-tag" title="[^"]*250,000[^"]*"><svg class="icon"[^>]*>[^]*<\/svg>250k<\/span>/);
  assert.doesNotMatch(html, /compact@|>cap |>max /);
  assert.match(html, /Auto-compaction ceiling/);
});

test('compactPillHtml: falls back to the model\'s own context window, prefixed "~" as inferred, tooltip says estimated', () => {
  const html = compactPillHtml({ agent: 'codex', modelContextWindow: 200000 });
  assert.match(html, />~200k<\/span>/);
  assert.match(html, /Auto-compaction ceiling, estimated from the model&#39;s default context window/);
});

test('compactPillHtml: a Claude session with no threshold shows "auto", with the context window only in the tooltip', () => {
  for (const agent of [undefined, 'claude']) {
    const html = compactPillHtml({ agent, modelContextWindow: 1000000 });
    assert.match(html, /<\/svg>auto<\/span>/);
    assert.doesNotMatch(html, /~1m|>1m</);
    assert.match(html, /title="[^"]*Claude Code decides[^"]*v2\.1\.334[^"]*Model context window: 1,000,000 tokens"/);
  }
});

test('compactPillHtml: a Claude session with an unknown model window still shows "auto", tooltip says the window is unknown', () => {
  for (const s of [{}, { agent: 'claude', modelContextWindow: null }, { agent: 'claude', autoCompactTokens: null, modelContextWindow: null }, { agent: 'claude', autoCompactTokens: 0, modelContextWindow: 0 }]) {
    const html = compactPillHtml(s);
    assert.match(html, /<\/svg>auto<\/span>/);
    assert.match(html, /Model context window: unknown"/);
  }
});

test('compactPillHtml: an adopted Sonnet session, whose 200k/1M window is ambiguous, still shows "auto"', () => {
  const modelContextWindow = maxContextWindowFor('claude', 'claude-sonnet-4-6', null);
  assert.equal(modelContextWindow, null);
  assert.match(compactPillHtml({ agent: 'claude', modelContextWindow }), /<\/svg>auto<\/span>/);
});

test('compactPillHtml: a null or 0 Claude threshold counts as unset', () => {
  for (const autoCompactTokens of [null, 0]) {
    assert.match(compactPillHtml({ agent: 'claude', autoCompactTokens, modelContextWindow: 200000 }), /<\/svg>auto<\/span>/);
  }
});

test('compactPillHtml: an explicit Claude threshold shows its number even with an unknown window', () => {
  assert.match(compactPillHtml({ agent: 'claude', autoCompactTokens: 250000, modelContextWindow: null }), /<\/svg>250k<\/span>/);
});

test('compactPillHtml: an explicit Claude threshold still shows its number', () => {
  const html = compactPillHtml({ agent: 'claude', autoCompactTokens: 250000, modelContextWindow: 1000000 });
  assert.match(html, /<\/svg>250k<\/span>/);
  assert.doesNotMatch(html, />auto</);
});

test('compactPillHtml: agents without their own default keep the "~" context-window estimate', () => {
  for (const agent of ['codex', 'gemini']) {
    assert.match(compactPillHtml({ agent, modelContextWindow: 272000 }), /<\/svg>~272k<\/span>/);
  }
  assert.equal(compactPillHtml({ agent: 'agy', modelContextWindow: null }), '');
});

test('compactPillHtml: an explicit threshold wins over the inferred model window', () => {
  const html = compactPillHtml({ autoCompactTokens: 500000, modelContextWindow: 200000 });
  assert.match(html, />500k<\/span>/);
  assert.doesNotMatch(html, /~500k/);
});

test('sessionCardHtml: two SEPARATE pills — the compaction ceiling shows even collapsed, the in/out breakdown only once expanded', () => {
  const s = sess({ autoCompactTokens: 500000, tokens: { input: 2000, output: 1000 } });
  const collapsed = sessionCardHtml(s, ctx());
  assert.match(collapsed, /Auto-compaction ceiling[^"]*" data-chip="core:compact"><svg[^>]*>[^]*<\/svg>500k<\/span>/);
  assert.doesNotMatch(collapsed, /in ·/);
  const expanded = sessionCardHtml(s, ctx(), { expanded: true });
  assert.match(expanded, /2\.0k in · 1\.0k out/);
  assert.match(expanded, />500k<\/span>/);
  // Two distinct chips, not one merged pill (a lifetime total and a fixed
  // per-turn ceiling don't share a scale — see compactPillHtml's comment).
  const spans = expanded.match(/<span class="card-tag"[^>]*>.*?<\/span>/gs) || [];
  const tokenSpan = spans.find((sp) => sp.includes('in ·'));
  assert.ok(tokenSpan, 'the token-usage span exists');
  assert.doesNotMatch(tokenSpan, /500k/);
  // Token usage comes before the compaction ceiling in the row.
  assert.ok(expanded.indexOf('in ·') < expanded.indexOf('500k'), 'token usage precedes the compaction pill');
});

test('sessionCardHtml: no compaction/token pill at all when nothing is set', () => {
  assert.doesNotMatch(sessionCardHtml(sess(), ctx()), /Auto-compaction ceiling/);
});

test('sessionCardHtml: long bar word is clipped to 6 chars with a full-text title', () => {
  const html = sessionCardHtml(sess(), ctx({ barWord: () => 'implementing' }));
  assert.match(html, /title="implementing"/);
  assert.match(html, /<span>implem<\/span>/);
});

// The devcontainer bring-up hint (dropped from the focus-mode activity line when we
// adopted main's card redesign) is re-surfaced as a state on the dc chip.
test('devcontainerChip: bring-up (working + waitingFor) shows the starting hint', () => {
  const html = devcontainerChip({ runtime: 'devcontainer', status: 'working', waitingFor: 'starting container' });
  assert.match(html, /runtime-dc--starting/);
  assert.match(html, /⬢ starting container/);
});

test('devcontainerChip: a fatal bring-up failure reads as an alert', () => {
  const html = devcontainerChip({ runtime: 'devcontainer', status: 'needs-you', waitingFor: 'container bring-up failed' });
  assert.match(html, /runtime-dc--failed/);
  assert.match(html, /⬢ bring-up failed/);
});

// A running container: an ordinary working session (no hint) OR a real needs-you
// prompt both stay the plain "⬢ dc" chip — main removed the generic waitingFor line
// and this must not resurrect it for non-bring-up prompts.
test('devcontainerChip: a running container stays the plain dc chip', () => {
  assert.match(devcontainerChip({ runtime: 'devcontainer', status: 'working', waitingFor: null }), /runtime-dc"[^>]*>⬢ dc/);
  assert.match(devcontainerChip({ runtime: 'devcontainer', status: 'needs-you', waitingFor: 'which file?' }), /runtime-dc"[^>]*>⬢ dc/);
});

test('sessionCardHtml: the dc bring-up chip renders on the card meta line for a devcontainer session', () => {
  const html = sessionCardHtml(sess({ runtime: 'devcontainer', status: 'working', waitingFor: 'starting container' }), ctx());
  assert.match(html, /runtime-dc--starting/);
  // A local session never gets a dc chip regardless of status/waitingFor.
  assert.doesNotMatch(sessionCardHtml(sess({ status: 'working', waitingFor: 'starting container' }), ctx()), /runtime-dc/);
});

test('sessionCardHtml: the sub-agent zone nests INSIDE the card, not after it — so it always reads as belonging to this card', () => {
  const s = sess({ subAgents: [{ id: 'r', agentType: 'a', label: 'L', kind: 'background', status: 'running', startedAt: null, endedAt: null, usd: null }] });
  const html = sessionCardHtml(s, ctx({ subagentShown: new Set(['s1']) }));
  const cardOpen = html.indexOf('<div class="session-card');
  const cardClose = html.lastIndexOf('</div>');
  const rowIdx = html.indexOf('data-subagent-id="r"');
  assert.ok(rowIdx > cardOpen && rowIdx < cardClose, 'the row must sit between the card\'s own open and close tags');
});

test('mailBadgeHtml: no unread mail → empty string (no pill at all)', () => {
  assert.equal(mailBadgeHtml(sess({ mail: null })), '');
  assert.equal(mailBadgeHtml(sess({ mail: { unread: 0, notifiedAt: null, amber: false } })), '');
  assert.equal(mailBadgeHtml(sess()), ''); // no `mail` field at all
});

test('mailBadgeHtml: normal unread mail renders the count, no "stale" class', () => {
  const html = mailBadgeHtml(sess({ mail: { unread: 3, notifiedAt: Date.now(), amber: false } }));
  assert.match(html, /class="mail-badge"/);
  assert.doesNotMatch(html, /stale/);
  assert.match(html, />3<\/span>$/);
});

test('mailBadgeHtml: stale (amber) unread mail adds the stale class and swaps to the filled envelope glyph — no background either way', () => {
  const normal = mailBadgeHtml(sess({ mail: { unread: 1, notifiedAt: Date.now(), amber: false } }));
  const stale = mailBadgeHtml(sess({ mail: { unread: 1, notifiedAt: Date.now(), amber: true } }));
  assert.match(stale, /class="mail-badge stale"/);
  assert.doesNotMatch(normal, /fill="currentColor"/); // outline glyph
  assert.match(stale, /fill="currentColor"/); // filled glyph — the shape carries the stale signal, not a background
});

test('mailBadgeHtml: senders ride the tooltip, not the visible count', () => {
  const html = mailBadgeHtml(sess({ mail: { unread: 2, notifiedAt: Date.now(), amber: false, senders: ['sess_abc', 'sess_def'] } }));
  assert.match(html, /title="[^"]*from sess_abc, sess_def[^"]*"/);
  assert.match(html, />2<\/span>$/); // visible text is just the count, session ids never shown as the pill's label
});

test('sessionCardHtml: the mail badge sits on the name row, before the agent icon', () => {
  const html = sessionCardHtml(sess({ mail: { unread: 2, notifiedAt: Date.now(), amber: false } }), ctx());
  assert.match(html, /<div class="card-name-row">[\s\S]*mail-badge[\s\S]*agent-ico[\s\S]*<\/div>/);
});

test('sessionCardHtml: no mail badge when there is no unread mail', () => {
  const html = sessionCardHtml(sess({ mail: { unread: 0, notifiedAt: null, amber: false } }), ctx());
  assert.doesNotMatch(html, /mail-badge/);
});

test('workerRowHtml: unread mail badge is visible for fresh and stale mail, absent when empty', () => {
  const fresh = workerRowHtml(sess({ mail: { unread: 2, notifiedAt: Date.now(), amber: false } }), ctx());
  const stale = workerRowHtml(sess({ mail: { unread: 2, notifiedAt: Date.now(), amber: true } }), ctx());
  assert.match(fresh, /class="mail-badge"[^>]*>.*2<\/span>/);
  assert.match(stale, /class="mail-badge stale"[^>]*>.*2<\/span>/);
  assert.doesNotMatch(workerRowHtml(sess({ mail: null }), ctx()), /mail-badge/);
});

test('snoozedRowHtml: never renders mail, even when the session has stale unread mail (an asleep session not reading mail is not news)', () => {
  const html = snoozedRowHtml({ sessionId: 's1', label: 'z', snooze: { until: Date.now() + 1000 }, mail: { unread: 5, notifiedAt: 1, amber: true } });
  assert.doesNotMatch(html, /mail-badge/);
  assert.doesNotMatch(html, /worker-mail-dot/);
});

test('workerStatusWord: dormant → resume; just-finished → done; else the status word', () => {
  assert.equal(workerStatusWord(sess({ managed: false }), ctx()), 'resume');
  assert.equal(workerStatusWord(sess({ status: 'needs-you' }), ctx()), STATUS_WORDS['needs-you']);
  assert.equal(workerStatusWord(sess({ status: 'idle' }), ctx({ justFinished: new Set(['s1']) })), 'done');
  assert.equal(workerStatusWord(sess({ status: 'working' }), ctx()), 'busy');
});

// An api-error needs-you is retryable by just sending another message, unlike
// every other needs-you reason — 'reply' (the generic word) would wrongly
// suggest the same "go answer a prompt" affordance the red dot already implies
// for a permission prompt or OAuth screen.
test('workerStatusWord: api-error needs-you reads "error", not the generic "reply"', () => {
  assert.equal(workerStatusWord(sess({ status: 'needs-you', waitingReason: 'api-error' }), ctx()), 'error');
});

test('workerRowHtml: carries data-sid and the status word as the dot tooltip, not visible text', () => {
  const html = workerRowHtml(sess({ label: 'w', status: 'working' }), ctx());
  assert.match(html, /worker-row/);
  assert.match(html, /data-sid="s1"/);
  assert.match(html, /worker-dot" title="busy"/);
  assert.doesNotMatch(html, /worker-status/);
});

test('workerRowHtml: a workflow-run child gets the violet wf-child box with the workflow symbol leading the row', () => {
  const html = workerRowHtml(sess({ label: 'w', workflow: { phase: 'build' } }), ctx());
  assert.match(html, /worker-row [^"]*wf-child/);
  assert.ok(html.indexOf('wf-ico') < html.indexOf('worker-dot'), 'symbol comes before the status dot and name');
  assert.doesNotMatch(html, />Workflow</);
  assert.doesNotMatch(workerRowHtml(sess({ label: 'w' }), ctx()), /wf-child|wf-ico/);
});

test('renderTileCards: a full-view workflow-run child keeps the violet box and frame, without the Workflow header', () => {
  const parent = sess({ sessionId: 'p1', label: 'parent' });
  const child = sess({ sessionId: 'c1', label: 'run', parentSession: 'p1', childFullView: true, workflow: { phase: 'plan' } });
  const html = renderTileCards([parent, child], ctx({ isChildFullView: (s) => s.childFullView === true }));
  assert.match(html, /class="spine-full-row wf-child" data-child-sid="c1" data-depth="0" data-parent-sid="p1" draggable="true"><span class="wf-ico"/);
  assert.match(html, /session-card [^"]*wf-orchestrator[^"]*" data-sid="c1"/);
  assert.doesNotMatch(html, /wf-title/);
});

test('workerRowHtml: is its own drag unit, tagged with data-child-sid so app.js tells it from a top-level card', () => {
  const html = workerRowHtml(sess({ label: 'w' }), ctx());
  assert.match(html, /data-child-sid="s1" data-depth="0" data-parent-sid="" draggable="true"/);
});

test('workerRowHtml: renders a trailing worker-ring element as the halo — not row-level outline/box-shadow, which the join line paints over', () => {
  const html = workerRowHtml(sess({ label: 'w', status: 'working' }), ctx());
  assert.match(html, /<span class="worker-ring" aria-hidden="true"><\/span>\s*<\/div>$/);
});

test('workerRowHtml: marks selection like a top-level card, suppressed by a slot selection', () => {
  const selected = workerRowHtml(sess(), ctx({ selectedCard: 'd1/s1' }));
  assert.match(selected, /worker-row [^"]*selected/);
  const slotted = workerRowHtml(sess(), ctx({ selectedCard: 'd1/s1', selectedNewSlot: 'adhoc' }));
  assert.doesNotMatch(slotted, /worker-row [^"]*\bselected\b/);
});

test('workerRowHtml: automatic completion keeps the done dot but suppresses its halo', () => {
  const html = workerRowHtml(sess({ status: 'idle' }), ctx({
    justFinished: new Set(['s1']),
    cardState: () => 'just-finished',
  }));
  assert.match(html, /worker-row just-finished done-quiet/);
  assert.match(html, /worker-dot" title="done"/);
});

test('workerRowHtml: manual unread keeps its halo even when the child also just finished', () => {
  for (const justFinished of [new Set(), new Set(['s1'])]) {
    const html = workerRowHtml(sess({ status: 'idle' }), ctx({
      justFinished, unread: new Set(['s1']), cardState: () => 'just-finished',
    }));
    assert.match(html, /worker-row just-finished/);
    assert.doesNotMatch(html, /done-quiet/);
  }
});

test('workerRowHtml: completion suppression preserves selection and snooze alarms', () => {
  const html = workerRowHtml(sess({ status: 'idle' }), ctx({
    justFinished: new Set(['s1']), selectedCard: 'd1/s1',
    cardState: () => 'just-finished snooze-alarm',
  }));
  assert.match(html, /worker-row just-finished snooze-alarm done-quiet selected/);
});

test('renderTileCards: full-view children retain their completion halo', () => {
  const parent = sess({ sessionId: 'p1' });
  const child = sess({ sessionId: 'c1', parentSession: 'p1', childFullView: true, status: 'idle' });
  const html = renderTileCards([parent, child], ctx({
    justFinished: new Set(['c1']),
    cardState: (s) => s.sessionId === 'c1' ? 'just-finished' : 'working',
  }));
  assert.match(html, /session-card just-finished/);
  assert.doesNotMatch(html, /done-quiet/);
});

test('workerRowHtml: cost renders as a card-tag pill with the dollar icon, matching the full card, codex still gets the ~ prefix', () => {
  const html = workerRowHtml(sess({ usd: 1.5 }), ctx());
  assert.match(html, /<span class="card-tag" title="cost so far">.*1\.50<\/span>/);
  assert.doesNotMatch(html, /worker-cost/);
  const codex = workerRowHtml(sess({ agent: 'codex', usd: 1.5 }), ctx());
  assert.match(codex, /~1\.50/);
});

test('workerRowHtml: no cost pill when usd is absent/zero', () => {
  assert.doesNotMatch(workerRowHtml(sess({ usd: 0 }), ctx()), /card-tag/);
  assert.doesNotMatch(workerRowHtml(sess(), ctx()), /card-tag/);
});

test('workerRowHtml: link chips render alongside the cost pill, inside worker-meta, before the trailing ring', () => {
  const s = sess({ usd: 2, links: [{ type: 'jira', key: 'ENT-9', url: 'https://jira/ENT-9' }] });
  const html = workerRowHtml(s, ctx());
  assert.match(html, /<span class="worker-meta"><span class="card-tag"[^>]*>.*<\/span><span class="card-meta-links">.*ENT-9.*<\/span><\/span>/);
  const metaIdx = html.indexOf('worker-meta');
  const ringIdx = html.indexOf('worker-ring');
  assert.ok(metaIdx > -1 && metaIdx < ringIdx, 'worker-meta must render before the trailing ring');
});

test('workerRowHtml: no links → no card-meta-links span', () => {
  assert.doesNotMatch(workerRowHtml(sess({ links: [] }), ctx()), /card-meta-links/);
  assert.doesNotMatch(workerRowHtml(sess(), ctx()), /card-meta-links/);
});

const asRows = (sessions) => sessions.map((session, i) => ({ session, depth: 0, indent: 0, more: i < sessions.length - 1, guides: [] }));

test('workflowBoxHtml: solo run shows no chevron and no spine', () => {
  const html = workflowBoxHtml(sess({ sessionId: 'orch' }), [], ctx());
  assert.match(html, /wf-count">solo/);
  assert.doesNotMatch(html, /wf-chevron/);
  assert.doesNotMatch(html, /workflow-spine/);
});

test('workflowBoxHtml: workers render a spine; collapsed hides it but keeps the chevron', () => {
  const orch = sess({ sessionId: 'orch' });
  const workers = asRows([sess({ sessionId: 'w1', label: 'w1' }), sess({ sessionId: 'w2', label: 'w2' })]);
  const open = workflowBoxHtml(orch, workers, ctx());
  assert.match(open, /wf-count">2 workers/);
  assert.match(open, /workflow-spine/);
  assert.match(open, /▾/);
  const collapsed = workflowBoxHtml(orch, workers, ctx({ collapsedWorkflows: new Set(['orch']) }));
  assert.match(collapsed, /workflow-box collapsed/);
  assert.doesNotMatch(collapsed, /workflow-spine/);
  assert.match(collapsed, /▸/);
});

test('renderTileCards: a worker present under its run is folded into the spine, not drawn flat', () => {
  const orch = sess({ sessionId: 'orch', workflow: { issue: 'ENT-1' } });
  const worker = sess({ sessionId: 'w1', label: 'w1', parentSession: 'orch' });
  const html = renderTileCards([orch, worker], ctx());
  assert.equal(html.match(/data-sid="w1"/g).length, 1); // once, on the spine row
  assert.match(html, /worker-row/);
  assert.match(html, /workflow-box/);
});

test('renderTileCards: an orphan child (its parent absent) falls back to a plain card', () => {
  const worker = sess({ sessionId: 'w1', label: 'w1', parentSession: 'gone' });
  const html = renderTileCards([worker], ctx());
  assert.match(html, /session-card/);
  assert.doesNotMatch(html, /worker-row/);
});

test('renderTileCards: a child of a NON-workflow parent gets a plain always-visible spine, no box/header', () => {
  const parent = sess({ sessionId: 'p1', label: 'reviewed session' });
  const child = sess({ sessionId: 'c1', label: 'review', parentSession: 'p1' });
  const html = renderTileCards([parent, child], ctx());
  assert.equal(html.match(/data-sid="c1"/g).length, 1); // once, on the spine row
  assert.match(html, /worker-row/);
  assert.match(html, /child-spine/);
  assert.doesNotMatch(html, /workflow-box/);
  assert.doesNotMatch(html, /wf-title/); // no "Workflow" header
  assert.doesNotMatch(html, /wf-chevron/); // no collapse toggle
});

test('renderTileCards: a plain parent + spine is wrapped in one .child-group element, not two independent siblings', () => {
  // #grid.focus-mode .task-body is a multi-column CSS grid — two independent
  // top-level siblings land in whatever column auto-placement happens to put
  // them, visibly detaching a parent from its children. The wrapper keeps them
  // one grid item regardless.
  const parent = sess({ sessionId: 'p1', label: 'parent' });
  const child = sess({ sessionId: 'c1', label: 'child', parentSession: 'p1' });
  const html = renderTileCards([parent, child], ctx());
  const groupMatch = html.match(/<div class="child-group" data-sid="p1" draggable="true">([\s\S]*)<\/div>\s*$/);
  assert.ok(groupMatch, 'expected a single .child-group wrapper, carrying the parent\'s data-sid + draggable, around the card + spine');
  assert.match(groupMatch[1], /child-spine/);
  // The card nested inside yields drag/reorder to the wrapper — same split as a
  // workflow box's orchestrator card — so it must not also be independently
  // draggable (double-registering the drag source app.js wires up).
  assert.match(groupMatch[1], /session-card [^"]*" data-sid="p1" draggable="false"/);
});

test('renderTileCards: a workflow run with a live team is wrapped in a .child-group too, and its .workflow-box yields drag to the wrapper', () => {
  const orch = sess({ sessionId: 'orch', workflow: { issue: 'ENT-1' }, teammates: [{ name: 't1', color: 'blue' }] });
  const html = renderTileCards([orch], ctx());
  const groupMatch = html.match(/<div class="child-group" data-sid="orch" draggable="true">([\s\S]*)<\/div>\s*$/);
  assert.ok(groupMatch, 'expected a single .child-group wrapper, carrying the run\'s data-sid + draggable, around the box + team spine');
  assert.match(groupMatch[1], /team-spine/);
  assert.match(groupMatch[1], /workflow-box[^"]*" data-sid="orch" draggable="false"/);
});

test('renderTileCards: a solo parent (no children) is NOT wrapped in a .child-group', () => {
  const parent = sess({ sessionId: 'p1', label: 'parent' });
  const html = renderTileCards([parent], ctx());
  assert.doesNotMatch(html, /child-group/);
});

test('renderTileCards: a grandchild draws inside its root\'s workflow spine, stepped in one level', () => {
  const orch = sess({ sessionId: 'orch', workflow: { issue: 'ENT-1' } });
  const worker = sess({ sessionId: 'w1', label: 'w1', parentSession: 'orch' });
  const grandchild = sess({ sessionId: 'gc1', label: 'gc1', parentSession: 'w1' });
  const html = renderTileCards([orch, worker, grandchild], ctx());
  assert.equal(html.match(/data-sid="w1"/g).length, 1);
  assert.equal(html.match(/data-sid="gc1"/g).length, 1, 'gc1 renders exactly once, as a row — not promoted to a card');
  const gc1Row = html.split('\n').find((line) => line.includes('data-sid="gc1"'));
  assert.match(gc1Row, /worker-row/);
  assert.match(gc1Row, /--indent:1/);
  const w1Row = html.split('\n').find((line) => line.includes('data-sid="w1"'));
  assert.doesNotMatch(w1Row, /--indent/);
  assert.equal(html.match(/class="workflow-spine"/g).length, 1, 'one spine holds the whole subtree');
});

test('renderTileCards: a deep chain under a plain parent is one flat spine, each row one level further in', () => {
  const root = sess({ sessionId: 'r', label: 'r' });
  const chain = [1, 2, 3].map((n) => sess({ sessionId: `c${n}`, label: `c${n}`, parentSession: n === 1 ? 'r' : `c${n - 1}` }));
  const html = renderTileCards([root, ...chain], ctx());
  assert.equal(html.match(/class="child-spine"/g).length, 1);
  for (const [id, indent] of [['c1', null], ['c2', 1], ['c3', 2]]) {
    const row = html.split('\n').find((line) => line.includes(`data-sid="${id}"`) && line.includes('worker-row'));
    assert.match(row, indent == null ? /^(?!.*--indent)/ : new RegExp(`--indent:${indent}`));
  }
});

test('renderTileCards: a sibling after a subtree keeps its trunk running through it, via spine-more and a guide', () => {
  const root = sess({ sessionId: 'r', label: 'r' });
  const a = sess({ sessionId: 'a', label: 'a', parentSession: 'r' });
  const a1 = sess({ sessionId: 'a1', label: 'a1', parentSession: 'a' });
  const b = sess({ sessionId: 'b', label: 'b', parentSession: 'r' });
  const html = renderTileCards([root, a, a1, b], ctx());
  const rowOf = (id) => html.split('\n').find((line) => line.includes(`data-sid="${id}"`) && line.includes('worker-row'));
  assert.match(rowOf('a'), /spine-more/);
  assert.match(rowOf('a1'), /spine-guide/);
  assert.doesNotMatch(rowOf('b'), /spine-more/);
});

test('renderTileCards: a full-view child with children of its own is followed by their rows', () => {
  const root = sess({ sessionId: 'r', label: 'r' });
  const mid = sess({ sessionId: 'm', label: 'm', parentSession: 'r', childFullView: true });
  const leaf = sess({ sessionId: 'l', label: 'l', parentSession: 'm' });
  const html = renderTileCards([root, mid, leaf], ctx());
  assert.match(html, /spine-full-row/);
  assert.equal(html.match(/data-sid="l"/g).length, 1);
});

test('renderTileCards: a "full view" child (ctx.isChildFullView) draws a real .session-card in the spine, not a .worker-row', () => {
  const parent = sess({ sessionId: 'p1', label: 'parent' });
  const child = sess({ sessionId: 'c1', label: 'full child', parentSession: 'p1', childFullView: true });
  const html = renderTileCards([parent, child], ctx());
  assert.equal(html.match(/data-sid="c1"/g).length, 1); // once, on the spine's own card
  assert.match(html, /spine-full-row/);
  assert.match(html, /child-spine/);
  const c1Row = html.split('\n').find((line) => line.includes('data-sid="c1"'));
  assert.match(c1Row, /session-card/);
  assert.doesNotMatch(c1Row, /worker-row/);
  // The card is non-draggable; its .spine-full-row wrapper is the child's own
  // drag unit, so dragging it moves the child, not the whole parent group.
  assert.match(c1Row, /session-card [^"]*" data-sid="c1" draggable="false"/);
  assert.match(html, /class="spine-full-row" data-child-sid="c1" data-depth="0" data-parent-sid="p1" draggable="true"/);
});

test('renderTileCards: a full-view child falls back to a compact row via the server-wide default when no per-session override is set', () => {
  const parent = sess({ sessionId: 'p1', label: 'parent' });
  const child = sess({ sessionId: 'c1', label: 'child', parentSession: 'p1' }); // no childFullView field
  const byDefault = renderTileCards([parent, child], ctx({ isChildFullView: () => true }));
  assert.match(byDefault, /spine-full-row/);
  const byDefaultOff = renderTileCards([parent, child], ctx({ isChildFullView: () => false }));
  assert.doesNotMatch(byDefaultOff, /spine-full-row/);
  assert.match(byDefaultOff, /worker-row/);
});

test('workflowBoxHtml: a full-view worker draws in the workflow spine too, wrapped the same way', () => {
  const orch = sess({ sessionId: 'orch' });
  const workers = asRows([sess({ sessionId: 'w1', label: 'w1', childFullView: true }), sess({ sessionId: 'w2', label: 'w2' })]);
  const html = workflowBoxHtml(orch, workers, ctx());
  assert.match(html, /workflow-spine/);
  assert.match(html, /spine-full-row/);
  const w1Row = html.split('\n').find((line) => line.includes('data-sid="w1"'));
  assert.match(w1Row, /session-card/);
  const w2Row = html.split('\n').find((line) => line.includes('data-sid="w2"'));
  assert.match(w2Row, /worker-row/);
});

test('snoozedRowHtml: greyed name-only row with a wake button and data-sid', () => {
  const html = snoozedRowHtml(sess({ snooze: { until: Date.now() + 3600_000 } }));
  assert.match(html, /snoozed-row/);
  assert.match(html, /data-sid="s1"/);
  assert.match(html, /snooze-wake/);
});

test('taskBodyHostHtml: one empty, escaped host keyed by the tile id', () => {
  assert.equal(taskBodyHostHtml('adhoc'), '<div class="task-body-ext" data-task-body="adhoc"></div>');
  assert.match(taskBodyHostHtml('a"b'), /data-task-body="a&quot;b"/);
});

test('tileHtml: placeholder tile renders a bare placeholder div', () => {
  assert.match(tileHtml({ kind: 'placeholder', col: 0, rowStart: 0, span: 1 }, ctx()), /task-placeholder/);
});

test('tileHtml: every tile, Unassigned included, carries a task.body host keyed by its id, after the cards', () => {
  const notask = tileHtml({ kind: 'notask', col: 0, rowStart: 0, span: 1, sessions: [] }, ctx());
  assert.match(notask, /task-cell no-task/);
  assert.match(notask, /Unassigned/);
  assert.match(notask, /<div class="task-body-ext" data-task-body="adhoc"><\/div>/);
  const tile = { kind: 'task', col: 0, rowStart: 0, span: 1, sessions: [sess()], task: { id: 'T1', name: 'T', links: [] } };
  const html = tileHtml(tile, ctx());
  assert.match(html, /data-task-body="T1"/);
  assert.ok(html.indexOf('session-card') < html.indexOf('data-task-body'));
});

test('tileHtml: an empty tile keeps its empty-state hint (extensions hide it themselves)', () => {
  const html = tileHtml({ kind: 'task', col: 0, rowStart: 0, span: 1, sessions: [], task: { id: 'T1', name: 'T', links: [] } }, ctx());
  assert.match(html, /cell-empty-body/);
});

test('tileHtml: with several decks a task tile names its deck; another deck\'s tile offers a new session only while that deck is reachable', () => {
  const tile = (task) => ({ kind: 'task', col: 0, rowStart: 0, span: 1, sessions: [], task: { links: [], ...task } });
  const plain = tileHtml(tile({ id: 'T1', name: 'T' }), ctx({ ownDeckId: 'deck-a' }));
  assert.doesNotMatch(plain, /task-deck|on-deck/, 'one deck: no deck name');
  const own = tileHtml(tile({ id: 'T1', name: 'T', deckId: 'deck-a', deckName: 'Laptop A', deckColour: '#336699' }), ctx({ ownDeckId: 'deck-a' }));
  assert.match(own, /<span class="task-deck"[^>]*>Laptop A<\/span><span class="task-name"/);
  assert.match(own, /--deck-colour:#336699;/);
  assert.match(own, /task-new-sess/);
  assert.match(own, /data-task-body="T1"/);
  const remote = tileHtml(tile({ id: 'deck-b/T1', name: 'T', deckId: 'deck-b', deckName: 'Laptop B', deckUnreachable: true }), ctx({ ownDeckId: 'deck-a' }));
  assert.match(remote, /task-cell on-deck deck-unreachable"/);
  assert.match(remote, />Laptop B · unreachable</);
  assert.doesNotMatch(remote, /task-new-sess/);
  assert.match(remote, /data-task-body="deck-b\/T1"/);
  assert.doesNotMatch(remote, /empty-new-sess/);
  const reachable = tileHtml(tile({ id: 'deck-b/T1', name: 'T', deckId: 'deck-b', deckName: 'Laptop B' }), ctx({ ownDeckId: 'deck-a' }));
  assert.match(reachable, /task-new-sess/);
  assert.match(reachable, /empty-new-sess/);
});

test('tileHtml: task.button contributions draw before the New session robot, escaped, with a plus for a missing icon', () => {
  const asked = [];
  const taskButtons = (key) => { asked.push(key); return [{ key: 'qs:go', title: 'Quick <session>', icon: '' }, { key: 'x:"y"', title: 'Other', icon: '<svg><path d="M1 1"/></svg>' }]; };
  const html = tileHtml({ kind: 'task', col: 0, rowStart: 0, span: 1, sessions: [], task: { id: 'T1', name: 'T', links: [] } }, ctx({ taskButtons }));
  assert.match(html, /<button class="task-ext-btn" data-task-button="qs:go" title="Quick &lt;session&gt;" aria-label="Quick &lt;session&gt;"><svg/);
  assert.match(html, /data-task-button="x:&quot;y&quot;"[^>]*><svg><path d="M1 1"\/><\/svg><\/button><button class="task-new-sess"/);
  const notask = tileHtml({ kind: 'notask', col: 0, rowStart: 0, span: 1, sessions: [] }, ctx({ taskButtons }));
  assert.match(notask, /<span class="task-name">Unassigned<\/span>\s*<button class="task-ext-btn"/);
  const remote = tileHtml({ kind: 'task', col: 0, rowStart: 0, span: 1, sessions: [], task: { id: 'deck-b/T1', name: 'T', links: [], deckId: 'deck-b', deckName: 'B', deckUnreachable: true } }, ctx({ ownDeckId: 'deck-a', taskButtons }));
  assert.doesNotMatch(remote, /task-ext-btn/, 'an unreachable deck offers no new session, extension buttons included');
  assert.equal(asked[0], 'T1');
  assert.doesNotMatch(tileHtml({ kind: 'task', col: 0, rowStart: 0, span: 1, sessions: [], task: { id: 'T1', name: 'T', links: [] } }, ctx()), /task-ext-btn/);
});

test('visibleTaskLinkCount: keeps every link that fits and reserves the overflow badge only when needed', () => {
  assert.equal(visibleTaskLinkCount([30, 40, 50], 132, 20, 6), 3);
  assert.equal(visibleTaskLinkCount([30, 40, 50], 104, 20, 6), 2);
  assert.equal(visibleTaskLinkCount([30, 40, 50], 60, 20, 6), 1);
  assert.equal(visibleTaskLinkCount([30, 40, 50], 20, 20, 6), 0);
});

test('task header hides chips moved into link overflow', () => {
  const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');
  assert.match(css, /\.task-link-list \.link-chip\[hidden\] \{\s*display: none;\s*\}/);
});

test('tileHtml: task tile exposes every link as a candidate for inline display', () => {
  const tile = {
    kind: 'task', col: 0, rowStart: 0, span: 1, sessions: [],
    task: { id: 'T1', name: 'My <task>', links: [
      { type: 'jira', key: 'ENT-1', url: 'https://j/ENT-1' },
      { type: 'pr', number: 2, url: 'https://x/pull/2' },
    ] },
  };
  const html = tileHtml(tile, ctx());
  assert.match(html, /data-taskid="T1"/);
  assert.match(html, /My &lt;task&gt;/);
  assert.match(html, /ENT-1/);
  assert.match(html, /#2/);
  assert.match(html, /task-link-list/);
  assert.match(html, /link-overflow/);
});

test('tileHtml: carries the restored-task halo class only when this tile is the just-restored task', () => {
  const tile = { kind: 'task', col: 0, rowStart: 0, span: 1, sessions: [], task: { id: 'T1', name: 'T', links: [] } };
  assert.match(tileHtml(tile, ctx({ restoredTaskId: 'T1' })), /task-cell task-restored-flash"/);
  assert.doesNotMatch(tileHtml(tile, ctx({ restoredTaskId: 'T2' })), /task-restored-flash/);
  assert.doesNotMatch(tileHtml(tile, ctx()), /task-restored-flash/);
  const notask = { kind: 'notask', col: 0, rowStart: 0, span: 1, sessions: [] };
  assert.match(tileHtml(notask, ctx({ restoredTaskId: 'adhoc' })), /task-cell no-task task-restored-flash"/);
  assert.doesNotMatch(tileHtml(notask, ctx({ restoredTaskId: 'T1' })), /task-restored-flash/);
});

test('tileHtml: both tile kinds carry the actions kebab (sort/focus/minimise/memory/delete now live in its menu)', () => {
  const task = { kind: 'task', col: 0, rowStart: 0, span: 1, sessions: [], task: { id: 'T1', name: 'T', links: [] } };
  const notask = { kind: 'notask', col: 0, rowStart: 0, span: 1, sessions: [] };
  assert.match(tileHtml(task, ctx()), /task-actions-btn"/);
  assert.match(tileHtml(notask, ctx()), /task-actions-btn"/);
});

test('tileHtml: asleep sessions sink under a snoozed divider', () => {
  const tile = {
    kind: 'task', col: 0, rowStart: 0, span: 1,
    sessions: [sess({ sessionId: 'a', snooze: { until: 1 } })],
    task: { id: 'T1', name: 'T', links: [] },
  };
  const html = tileHtml(tile, ctx());
  assert.match(html, /snooze-divider/);
  assert.match(html, /snoozed-row/);
});

test('tileHtml: a collapsed snoozed block keeps the toggle pill but drops the rows', () => {
  const tile = {
    kind: 'task', col: 0, rowStart: 0, span: 1,
    sessions: [sess({ sessionId: 'a', snooze: { until: 1 } })],
    task: { id: 'T1', name: 'T', links: [] },
  };
  const html = tileHtml(tile, ctx({ collapsedSnoozed: new Set(['T1']) }));
  assert.match(html, /snooze-toggle/);
  assert.match(html, /data-tile="T1"/);
  assert.doesNotMatch(html, /snoozed-row/);
});

test('ghostHtml: an empty grid cell renders the new-task drop target', () => {
  assert.match(ghostHtml({ col: 1, row: 2 }), /new-task-drop/);
  assert.match(ghostHtml({ col: 1, row: 2 }), /grid-column:2; grid-row:3;/);
});

const NOW = 1_000_000_000_000;
const mkSa = (o) => ({ id: o.id || 'x', agentType: o.agentType || 'a', label: o.label || 'L', kind: o.kind || 'background', status: o.status || 'completed', startedAt: null, endedAt: o.endedAt ?? null, usd: o.usd ?? null });

test('visibleSubAgents default (Active): running OR finished within RECENT_MS', () => {
  const list = [
    mkSa({ id: 'run', status: 'running' }),
    mkSa({ id: 'recent', status: 'completed', endedAt: NOW - 60_000 }),
    mkSa({ id: 'old', status: 'completed', endedAt: NOW - SUBAGENT_RECENT_MS - 1 }),
    mkSa({ id: 'legacy', kind: 'legacy', status: 'completed', endedAt: NOW - SUBAGENT_RECENT_MS - 1 }),
  ];
  const ids = visibleSubAgents(list, { showFinished: false, now: NOW }).map((a) => a.id);
  assert.deepEqual(ids, ['run', 'recent']);
});

test('visibleSubAgents showFinished reveals everything including old + legacy', () => {
  const list = [mkSa({ id: 'old', status: 'completed', endedAt: NOW - 1e9 }), mkSa({ id: 'legacy', kind: 'legacy', endedAt: null })];
  assert.equal(visibleSubAgents(list, { showFinished: true, now: NOW }).length, 2);
});

test('visibleSubAgents tolerates null/undefined', () => {
  assert.deepEqual(visibleSubAgents(null, { showFinished: false, now: NOW }), []);
});

test('visibleSubAgents: reverse-chronological — running first (no matter how old it started), then most-recently-finished', () => {
  const list = [
    mkSa({ id: 'finished-earlier', status: 'completed', endedAt: NOW - 1000 }),
    mkSa({ id: 'running', status: 'running', startedAt: NOW - 1e9 }),
    mkSa({ id: 'finished-later', status: 'completed', endedAt: NOW - 500 }),
  ];
  const ids = visibleSubAgents(list, { showFinished: true, now: NOW }).map((a) => a.id);
  assert.deepEqual(ids, ['running', 'finished-later', 'finished-earlier']);
});

test('subagentZoneHtml renders nothing when the card is not toggled shown', () => {
  const s = { sessionId: 'c1', subAgents: [mkSa({ id: 'r', status: 'running' })] };
  assert.equal(subagentZoneHtml(s, { subagentShown: new Set(), now: NOW }), '');
});

test('subagentZoneHtml renders nothing when shown but the Active filter is empty', () => {
  const s = { sessionId: 'c1', subAgents: [mkSa({ status: 'completed', endedAt: NOW - 1e9 })] };
  assert.equal(subagentZoneHtml(s, { subagentShown: new Set(['c1']), now: NOW }), '');
});

test('subagentZoneHtml rows carry data-subagent-id and NOT data-sid, once shown, with no redundant heading', () => {
  const s = { sessionId: 'c1', subAgents: [mkSa({ id: 'r', status: 'running' })] };
  const html = subagentZoneHtml(s, { subagentShown: new Set(['c1']), now: NOW });
  assert.doesNotMatch(html, /subagent-divider/);
  assert.match(html, /data-subagent-id="r"/);
  assert.match(html, /data-owner-sid="c1"/);
  assert.doesNotMatch(html, /data-sid=/);
});

test('subagentZoneHtml only ever shows the Active filter — old rows never appear even when shown', () => {
  const s = { sessionId: 'c1', subAgents: [mkSa({ id: 'old', status: 'completed', endedAt: NOW - 1e9 })] };
  assert.equal(subagentZoneHtml(s, { subagentShown: new Set(['c1']), now: NOW }), '');
});

test('subagentPillHtml: no sub-agents → empty; reflects the show/hide toggle when active', () => {
  assert.equal(subagentPillHtml({ sessionId: 'c1', subAgents: [] }, { subagentShown: new Set() }), '');
  const s = { sessionId: 'c1', subAgents: [mkSa({ status: 'running' })] };
  const hidden = subagentPillHtml(s, { subagentShown: new Set(), now: NOW });
  assert.doesNotMatch(hidden, /showing/);
  assert.doesNotMatch(hidden, /disabled/);
  const shown = subagentPillHtml(s, { subagentShown: new Set(['c1']), now: NOW });
  assert.match(shown, /class="card-tag subagent-pill showing"/);
});

test('subagentPillHtml: label is active\\/total', () => {
  const s = { sessionId: 'c1', subAgents: [mkSa({ id: 'a', status: 'running' }), mkSa({ id: 'b', status: 'completed', endedAt: NOW - 1e9 })] };
  assert.match(subagentPillHtml(s, { subagentShown: new Set(), now: NOW }), />1\/2</);
});

test('subagentPillHtml: disabled (and never "showing") when nothing is currently active', () => {
  const s = { sessionId: 'c1', subAgents: [mkSa({ status: 'completed', endedAt: NOW - 1e9 })] };
  const html = subagentPillHtml(s, { subagentShown: new Set(['c1']), now: NOW });
  assert.match(html, /<button class="card-tag subagent-pill" aria-disabled="true"/);
  assert.match(html, />0\/1</);
});

test('subagentRowHtml shows the label and cost when present; status reads off the dot alone, no verbal word', () => {
  const html = subagentRowHtml(mkSa({ id: 'r', label: 'my agent', agentType: 'general-purpose', status: 'running', usd: 0.42 }), 'c1');
  assert.match(html, /my agent/);
  assert.match(html, /\$0\.42/);
  assert.doesNotMatch(html, />run</);
  assert.doesNotMatch(html, />done</);
  assert.match(html, /class="subagent-agent-icon" title="general-purpose"/);
  assert.match(html, /class="subagent-dot" title="running"/);
});

test('subagentDividerHtml carries the label and any extra control passed in', () => {
  assert.match(subagentDividerHtml(), /subagent-label/);
  assert.match(subagentDividerHtml('<button id="x"></button>'), /<button id="x">/);
});

test('sessionCardHtml: a card.cost ceiling reads $spent / $ceiling, even before any spend', () => {
  const withCeiling = (ceiling) => ctx({ costCeiling: () => ceiling });
  assert.match(sessionCardHtml(sess({ usd: 8.08 }), withCeiling({ usd: 50, reached: false })), /8\.08 \/ \$50\.00<\/span>/);
  assert.match(sessionCardHtml(sess({ usd: 0 }), withCeiling({ usd: 50, reached: false })), /0\.00 \/ \$50\.00/);
  assert.doesNotMatch(sessionCardHtml(sess({ usd: 8.08 }), withCeiling({ usd: 50, reached: false })), /cost-limit-reached/);
  assert.match(sessionCardHtml(sess({ usd: 51 }), withCeiling({ usd: 50, reached: true })), /card-tag cost-limit-reached[^>]*spend limit \$50\.00 reached/);
  assert.doesNotMatch(sessionCardHtml(sess({ usd: 0 }), ctx()), /cost so far/);
});

const chipKeys = (html) => [...html.matchAll(/data-chip="([^"]+)"/g)].map((m) => m[1]);

test('the sample session renders every core chip, each keyed, and CORE_CHIPS matches the markup', () => {
  const html = sessionCardHtml(SAMPLE_SESSION, ctx({ linkChip: () => null }), { expanded: true });
  assert.deepEqual(chipKeys(html), CORE_CHIPS.map((c) => c.key));
  assert.doesNotMatch(html, / hidden[ >]/);
});

test('ctx.hiddenChips hides exactly those keys, keeps the pill host, and keys the PR and extension link chips separately', () => {
  const hiddenChips = new Set(['core:cost', 'core:pr']);
  const html = sessionCardHtml(SAMPLE_SESSION, ctx({ hiddenChips }), { expanded: true });
  const hidden = [...html.matchAll(/data-chip="([^"]+)" hidden/g)].map((m) => m[1]);
  assert.deepEqual(hidden, ['core:cost', 'core:pr']);
  assert.match(html, /<span class="card-meta-ext"><\/span>/);
  assert.match(html, /data-chip="jira:jira">/);
});


test('tileHtml: a drag placeholder preserves the tall task height', () => {
  const html = tileHtml({ kind: 'placeholder', col: 0, rowStart: 1, span: 1, placeholderHeight: 617 }, ctx());
  assert.match(html, /height:617px/);
});

test('tileHtml: a snoozed child is not listed under the snoozed divider with its snoozed parent', () => {
  const tile = {
    kind: 'task', col: 0, rowStart: 0, span: 1,
    sessions: [
      sess({ sessionId: 'p', snooze: { until: 1 } }),
      sess({ sessionId: 'k', parentSession: 'p', snooze: { until: 1 } }),
    ],
    task: { id: 'T1', name: 'T', links: [] },
  };
  const html = tileHtml(tile, ctx());
  assert.equal((html.match(/class="snoozed-row/g) || []).length, 1);
  assert.match(html, /snoozed 1</);
});

test('mailBlockedHtml: only unread mail held by a draft shows the notice', () => {
  assert.equal(mailBlockedHtml(sess({ mail: null })), '');
  assert.equal(mailBlockedHtml(sess({ mail: { unread: 1 } })), '');
  assert.equal(mailBlockedHtml(sess({ mail: { unread: 0, draftBlocked: true } })), '');
  assert.match(mailBlockedHtml(sess({ mail: { unread: 1, draftBlocked: true } })), /Mail waiting: an unsent draft in the prompt box is blocking it/);
});

test('a held status notice is visible without unread mail', () => {
  const html = sessionCardHtml(sess({ statusNoticeBlocked: true, mail: null }), ctx(), { expanded: true });
  assert.match(html, /Status notice waiting/);
  assert.doesNotMatch(sessionCardHtml(sess({ statusNoticeBlocked: false }), ctx(), { expanded: true }), /Status notice waiting/);
});

test('a blocked automated notification is visible without unread mail', () => {
  assert.match(mailBlockedHtml(sess({ notificationBlocked: true, mail: null })), /Notifications blocked: unsent text/);
  assert.equal(mailBlockedHtml(sess({ notificationBlocked: false, mail: null })), '');
});

test('compact child rows expose blocked delivery without requiring the full card', () => {
  const html = workerRowHtml(sess({ notificationBlocked: true, mail: null }), ctx());
  assert.match(html, /Notifications blocked/);
  assert.match(html, /unsent text in the prompt box needs attention/);
});
