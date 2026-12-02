import { providerMetadataFor } from './provider-metadata.js';
// Pure HTML builders for the board's cards, tiles, workflow boxes and snoozed rows. Every function returns a string and has no side effects — the view
// state each one reads (selection, flash sets, collapse set, the derived status
// helpers, etc.) is passed in as an explicit `ctx` so the module stays testable and
// app.js owns the singletons. A card element carries its card key
// (card-key.js) in data-card, which is what selecting it goes by; data-sid
// stays the deck's session id for the graph-shaped work (drag, nesting).
// `ctx` shape (see app.js `cardCtx()`):
//   { selectedCard, selectedNewSlot, flashingPr, collapsedWorkflows,
//     activitySortedTasks, justFinished, unread, cardState, barWord, phaseOf, ADHOC_ID }
import {
  CLOCK_ICON, DOLLAR_ICON, WORKFLOW_ICON, MOON_ICON, WAKE_ICON,
  ROBOT_ICON, KEBAB_ICON,
  PLUS_ICON, MINUS_ICON, MAIL_ICON, MAIL_FILLED_ICON, CPU_ICON, TOKENS_ICON, COMPACT_ICON,
  agentIcon, PR_ICON, MERGE_ICON,
} from './icons.js';
import {
  esc, timeAgo, throbDelayStyle, locationLabel, isWorktree, branchBadge, safeHttpUrl, displayStatus,
} from './util.js';
import { wakeLabel, listedAsleep } from './snooze.js';
import { isWorkflowRun, sessionGroups } from './workflow.js';
import { formatAutoCompactTokens } from './auto-compact-presets.js';

export const STATUS_WORDS = { working: 'busy', 'needs-you': 'reply', idle: 'idle', job: 'job' };

// 'auto-block' is Claude Code's timed safety check, which denies itself if left:
// still needs-you on the board, only worded as a check rather than a reply.
export function waitingStatusWord(reason) {
  if (reason === 'auto-block') return 'check';
  return reason === 'api-error' || reason === 'api-error-blocking' ? 'error' : STATUS_WORDS['needs-you'];
}

// Sub-agents finished within this window still show under the default "Recent" filter
// (a starting point — not tuned against real usage yet).
export const SUBAGENT_RECENT_MS = 5 * 60 * 1000;

// A running sub-agent has no "last update" timestamp of its own (it's still
// updating), so it sorts as the most recent thing there is — ahead of any
// finished entry, however recently that one ended.
function subAgentRecency(a) {
  return a.status === 'running' ? Infinity : (a.endedAt ?? a.startedAt ?? 0);
}

// The default "Recent" filter (not "Active" — it includes sub-agents that already finished, so "Active" would overclaim): still running, or finished within the recent window.
// "Show finished" (showFinished) reveals everything — legacy entries (always
// completed) included, so they only ever appear under "Show finished". Always
// returned in reverse-chronological order (most recently updated first, so an
// active sub-agent naturally rises to the top) — a fresh sorted copy, never the
// caller's own array.
export function visibleSubAgents(subAgents, { showFinished, now }) {
  const list = Array.isArray(subAgents) ? subAgents : [];
  const filtered = showFinished
    ? list
    : list.filter((a) => a.status === 'running' || (a.endedAt != null && now - a.endedAt <= SUBAGENT_RECENT_MS));
  return [...filtered].sort((a, b) => subAgentRecency(b) - subAgentRecency(a));
}

// One sub-agent as a plain flat row (no connector line — like the snoozed rows, whose
// divider/row visual language this mirrors). NOT a session: carries
// data-subagent-id (+ its owning card id), never data-sid, so a click opens the
// detail modal rather than selecting a session. A robot icon (agentType tooltip)
// leads, then the status dot — widened into a small pill shape rather than a
// plain circle (.subagent-row.running colours it, see styles.css) — carrying its
// own running/completed tooltip since there's no verbal "run"/"done" word.
export function subagentRowHtml(sa, sid) {
  const cost = typeof sa.usd === 'number' && sa.usd > 0 ? `$${sa.usd.toFixed(2)}` : '';
  const costTitle = typeof sa.advisorUsd === 'number' && sa.advisorUsd > 0
    ? ` title="$${sa.advisorUsd.toFixed(2)} on advisor consults"`
    : '';
  // endedAt is bumped on every transcript line while running (see
  // transcript-reader.js scanSubLine), not just at completion, so it already IS
  // "last updated" for both states — startedAt is only a fallback for a legacy
  // running entry, which has no endedAt yet.
  const updated = timeAgo(sa.endedAt ?? sa.startedAt);
  return `<div class="subagent-row ${esc(sa.status)}" data-subagent-id="${esc(sa.id)}" data-owner-sid="${esc(sid)}" title="${esc(sa.label)}" role="button" tabindex="0">
    <span class="subagent-agent-icon" title="${esc(sa.agentType)}">${ROBOT_ICON}</span>
    <span class="subagent-dot" title="${sa.status === 'running' ? 'running' : 'completed'}"></span>
    <span class="subagent-name">${esc(sa.label)}</span>
    ${updated ? `<span class="subagent-updated" title="last updated">${CLOCK_ICON}${esc(updated)}</span>` : ''}
    <span class="subagent-cost"${costTitle}>${esc(cost)}</span>
  </div>`;
}

// The zone's divider, matching the snooze divider's visual language (a faint rule +
// label pill) but with the robot icon in place of a plain text pill,
// and an optional extra control (the panel's own Recent/All pill) after it.
export function subagentDividerHtml(extra = '') {
  return `<div class="subagent-divider"><span class="subagent-label">${ROBOT_ICON}sub-agents</span>${extra}</div>`;
}

// The card's own show/hide toggle for the whole zone (distinct from the panel's
// Recent/All filter — see subagentZoneHtml). State lives in ctx.subagentShown (a
// Set of card ids), persisted like collapsedWorkflows. Rendered only when the
// session has any sub-agents at all; disabled (not clickable) when none are
// currently recent — toggling it on would show nothing, since the card's zone
// only ever renders the Recent filter. Label is recent/total so the count itself
// hints at why it may be disabled.
export function subagentPillHtml(s, ctx) {
  const list = Array.isArray(s.subAgents) ? s.subAgents : [];
  if (!list.length) return '';
  const now = ctx.now || Date.now();
  const recentCount = visibleSubAgents(list, { showFinished: false, now }).length;
  const disabled = recentCount === 0;
  const shown = !disabled && ctx.subagentShown?.has(s.sessionId);
  const title = disabled ? 'No recent sub-agents' : `${shown ? 'Hide' : 'Show'} sub-agents`;
  // +/- rather than a rotating chevron — a direction-of-rotation glyph reads as
  // "which way is open?"; a plain +/- doesn't need that interpretation at all.
  const toggleIcon = `<span class="subagent-toggle-icon">${shown ? MINUS_ICON : PLUS_ICON}</span>`;
  // card-tag + subagent-pill, always together: card-tag is the chip look (same
  // as every other card meta chip), subagent-pill only adds the toggle states.
  // aria-disabled, not the native `disabled` attribute: a disabled button
  // suppresses its click event entirely (no bubbling), which would swallow the
  // click instead of letting it fall through to the card's own focus behavior,
  // like clicking any other inert part of the card.
  return `<button class="card-tag subagent-pill${shown ? ' showing' : ''}"${disabled ? ' aria-disabled="true"' : ''} data-sid="${esc(s.sessionId)}" data-card="${esc(s.cardKey)}" title="${esc(title)}">${ROBOT_ICON}${recentCount}/${list.length}${toggleIcon}</button>`;
}

// The card's sub-agent zone: only rendered once its pill is toggled on (§subagentPillHtml),
// and then only the Recent filter (fixed — the card has no Show-finished control of its
// own, that lives on the panel). Nothing renders when toggled off, or toggled on with
// no currently-active rows — an idle session with no recent activity keeps a clean card.
// No divider/heading here (unlike the panel's zone) — the pill right above it already
// says "sub-agents", so repeating the label on the card would be pure redundancy.
export function subagentZoneHtml(s, ctx) {
  const list = Array.isArray(s.subAgents) ? s.subAgents : [];
  if (!list.length || !ctx.subagentShown?.has(s.sessionId)) return '';
  const rows = visibleSubAgents(list, { showFinished: false, now: ctx.now || Date.now() });
  if (!rows.length) return '';
  // .subagent-zone (not just bare rows) gives this its own top/bottom margins,
  // independent of each row's inter-row gap — see styles.css: extra breathing
  // room above the first row, and a negative bottom margin so the LAST row's
  // bottom edge lines up exactly with .card-bar's bottom edge (both measured
  // from the card's own padding-box bottom, which they'd otherwise miss by the
  // 2px difference between the card's 8px bottom padding and the bar's 6px inset).
  return `<div class="subagent-zone">${rows.map((sa) => subagentRowHtml(sa, s.sessionId)).join('')}</div>`;
}

// Readable dot tooltip per PR readiness status (the raw word reads oddly).
export const PR_DOT_TITLE = {
  passing: 'checks passed — ready to merge',
  failing: 'checks failing',
  pending: 'checks pending',
  'awaiting-review': 'checks passed — awaiting review',
  'changes-requested': 'changes requested',
};

// The chip an extension's `link.chip` slot draws for a link, or null. Core draws
// `pr` itself; a link nothing answers for (its extension is off) draws nothing.
function extLinkChip(l, ctx) {
  return l.type === 'pr' ? null : ctx.linkChip?.(l) || null;
}

// Links that actually draw a chip. Task tiles size and overflow their chip list
// by index, so they must not count a link that renders nothing.
export function drawableLinks(links, ctx = {}) {
  return (Array.isArray(links) ? links : []).filter((l) => l.type === 'pr' || extLinkChip(l, ctx));
}

// Read-only link chips for a task tile / session card / panel: pr (#number,
// links to the PR, with a CI status dot the server polls) and whatever an
// extension's `link.chip` slot draws for its own type (jira: key, links to the
// issue). All mutation is via MCP — there's deliberately no add/remove
// affordance here. Reads ctx.flashingPr so the one-shot failure flash survives
// re-renders.
export function linkChipsHtml(links, ctx = {}) {
  if (!Array.isArray(links) || !links.length) return '';
  const flashingPr = ctx.flashingPr || new Set();
  return links.map((l) => {
    const isPr = l.type === 'pr';
    const ext = extLinkChip(l, ctx);
    if (!isPr && !ext) return '';
    const icon = isPr ? PR_ICON : ext.icon;
    const label = esc(isPr ? (l.number != null ? `#${l.number}` : l.url) : ext.label);
    // `dirty` (merge conflicts) takes precedence over checkStatus in the dot: a
    // dirty PR can't be merged regardless of CI, and dirty is orthogonal to
    // checkStatus's own vocabulary (a DIRTY PR often still shows `pending`).
    const dot = isPr && l.dirty
      ? `<span class="pr-dot pr-dirty${flashingPr.has(l.url) ? ' pr-dot--alert' : ''}" title="merge conflicts — needs a rebase"></span>`
      : isPr && l.checkStatus && l.checkStatus !== 'none'
      ? `<span class="pr-dot pr-${esc(l.checkStatus)}${flashingPr.has(l.url) ? ' pr-dot--alert' : ''}" title="${esc(PR_DOT_TITLE[l.checkStatus] || l.checkStatus)}"></span>`
      : '';
    const inner = `${icon}${label}${dot}`;
    const href = (isPr ? l.url : ext.href) ? safeHttpUrl(isPr ? l.url : ext.href) : null;
    const cls = `link-chip${l._muted ? ' link-chip--muted' : ''}`;
    return href
      ? `<a class="${cls}" href="${esc(href)}" target="_blank" rel="noopener">${inner}</a>`
      : `<span class="${cls}">${inner}</span>`;
  }).join('');
}

export function visibleTaskLinkCount(linkWidths, availableWidth, overflowWidth, gap) {
  if (!linkWidths.length) return 0;
  const totalWidth = linkWidths.reduce((sum, width) => sum + width, 0) + gap * (linkWidths.length - 1);
  if (totalWidth <= availableWidth) return linkWidths.length;
  let usedWidth = 0;
  for (let count = 0; count < linkWidths.length; count++) {
    const nextWidth = usedWidth + linkWidths[count] + overflowWidth + gap * (count + 1);
    if (nextWidth > availableWidth) return count;
    usedWidth += linkWidths[count];
  }
  return linkWidths.length;
}

// The devcontainer chip doubles as a bring-up indicator. While the container is
// still coming up, classify() (server-side) surfaces a transient hint as
// `waitingFor`: 'starting container' rides a `working` status (a normal working
// session carries no waitingFor, so on a devcontainer node this is unambiguously
// the bring-up hint), and a fatal `devcontainer up` failure rides `needs-you` as
// 'container bring-up failed'. main removed the generic waitingFor card line; this
// is the one place it earns a chip, scoped tightly to the bring-up window so an
// ordinary needs-you prompt on a running container still just reads "⬢ dc".
export function devcontainerChip(s) {
  if (s.status === 'working' && s.waitingFor) {
    return `<span class="card-tag runtime-dc runtime-dc--starting" title="${esc(s.waitingFor)}">⬢ ${esc(s.waitingFor)}</span>`;
  }
  if (s.status === 'needs-you' && s.waitingFor === 'container bring-up failed') {
    return '<span class="card-tag runtime-dc runtime-dc--failed" title="Devcontainer bring-up failed">⬢ bring-up failed</span>';
  }
  return '<span class="card-tag runtime-dc" title="Running inside the repo devcontainer">⬢ dc</span>';
}

// The mail-badge pill: `.card-name-row`, immediately left of the agent icon —
// metadata about the card's identity ("this session has mail"), not what it's
// doing (that's `.card-meta`). Call it `mail`/`mail-badge`, NEVER `unread` —
// `public/app.js` already owns an unrelated per-browser `unread` bookmark
// feature that hijacks `barWord()`/`cardState()`; mail must never touch either
// (see CLAUDE.md). Rendered only when there is unread mail (undeliverable/read
// mail never shows a pill — s.mail.unread counts unread only, see
// mailbox-store.js unreadInfo). Stale (>=30min unnotified) switches to the
// FILLED envelope glyph rather than a chip background in either theme — no
// background was the explicit call (a tinted chip read as visual noise); the
// shape change alone carries the signal instead.
export function mailBadgeHtml(s) {
  const mail = s.mail;
  if (!mail || !mail.unread) return '';
  const stale = mail.amber;
  const age = mail.notifiedAt ? timeAgo(mail.notifiedAt) : null;
  const senders = mail.senders?.length ? ` from ${mail.senders.join(', ')}` : '';
  const title = `${mail.unread} unread message${mail.unread > 1 ? 's' : ''}${senders}`
    + (age ? ` — notified ${age}` : '')
    + (stale ? ' — unread a while, may need a nudge' : '');
  const icon = stale ? MAIL_FILLED_ICON : MAIL_ICON;
  return `<span class="mail-badge${stale ? ' stale' : ''}" title="${esc(title)}">${icon}${mail.unread}</span>`;
}

// Shown when the notification for unread mail has sat behind an unsent draft in
// the prompt box for a couple of minutes (mail-runner.js draftBlocked): only the
// human can clear it, and the badge alone reads as "mail is on its way".
export function mailBlockedHtml(s, compact = false) {
  if (!s.notificationBlocked && (!s.mail?.unread || !s.mail.draftBlocked)) return '';
  const text = s.notificationBlocked
    ? 'Notifications blocked: unsent text in the prompt box needs attention'
    : 'Mail waiting: an unsent draft in the prompt box is blocking it';
  return `<span class="card-tag mail-blocked" title="${esc(text)}">${compact ? 'Notifications blocked' : text}</span>`;
}

function statusNoticeBlockedHtml(s) {
  if (!s.statusNoticeBlocked) return '';
  const text = 'Status notice waiting to be delivered';
  return `<span class="card-tag mail-blocked" title="${esc(text)}">${text}</span>`;
}

// The `card.pill` slot's host (public/slots.js), one per card, sitting between
// the core chips and the right-aligned links — the same place in the row as the
// panel's `.sess-meta-ext`, and `display: contents` for the same reason (the
// host adds no box of its own). Rendered unconditionally and empty: this module
// is a pure string builder that knows nothing about which extensions are
// loaded, and app.js's mountCardPills is what fills the hosts after the render.
// On `.session-card` ONLY — a `.worker-row` is a one-line spine row with no chip
// row to host anything, and a `.snoozed-row` is not a card either; a full-view
// child gets one because it renders through sessionCardHtml like any card.
export function cardPillHostHtml() {
  return '<span class="card-meta-ext"></span>';
}

export function modelPillHtml(model) {
  if (!model) return '';
  return `<span class="card-tag model-pill" title="${esc(model.title)}">${CPU_ICON}<span class="model-pill-label">${esc(model.label)}</span></span>`;
}

// The output/input token usage chip — a CUMULATIVE total across the whole
// session's lifetime (every turn ever run, including ones long since
// compacted away; see transcript-reader.js summarise / codex-rollout.js
// tokensFor). Only shown once `expanded`: a small board tile has no room for
// it and it isn't glance-at-a-spine-row information. Kept as its own pill,
// separate from compactPillHtml below — an earlier version merged the two,
// but a lifetime total sitting next to a fixed per-turn ceiling read as "this
// session went over its limit" on anything but a short session, which it
// hadn't; they answer different questions and deserve different chips.
export function tokenChipHtml(s, { expanded } = {}) {
  if (!expanded || !s.tokens) return '';
  return `<span class="card-tag" title="Tokens spent so far, cumulative for the session's lifetime — input / output">${TOKENS_ICON}${(s.tokens.input / 1000).toFixed(1)}k in · ${(s.tokens.output / 1000).toFixed(1)}k out</span>`;
}

// The auto-compaction ceiling: the working-context budget the session was
// actually dispatched with when one was set (autoCompactTokens; see
// session-manager.js autoCompactTokensError), else the underlying model's own
// ceiling (modelContextWindow, see agents/index.js maxContextWindowFor),
// prefixed "~" to mark it as inferred rather than configured. An agent whose
// CLI picks its own default threshold (presentation.autoCompactDefault, e.g.
// Claude Code since v2.1.334) shows that label instead. Otherwise no text label
// (a "compact@"/"max"/"cap" prefix all either misnamed the mechanism or read
// as a hard ceiling on the much-bigger, ever-growing lifetime total in
// tokenChipHtml above) — COMPACT_ICON plus the tooltip carry the meaning
// instead. Shown even when collapsed/no token usage yet — it's a property of
// the session, not of its usage so far. Shared by the board card and the
// detail panel, same as modelPillHtml.
export function compactPillHtml(s) {
  const explicitMax = s.autoCompactTokens;
  const contextWindow = s.modelContextWindow;
  const agentDefault = providerMetadataFor(s.agent).presentation?.autoCompactDefault;
  if (!explicitMax && agentDefault) {
    const title = `${agentDefault.title}. Model context window: ${contextWindow ? `${contextWindow.toLocaleString('en-US')} tokens` : 'unknown'}`;
    return `<span class="card-tag" title="${esc(title)}">${COMPACT_ICON}${esc(agentDefault.label)}</span>`;
  }
  const maxTokens = explicitMax || contextWindow;
  if (!maxTokens) return '';
  const title = explicitMax
    ? `Auto-compaction ceiling: this session's context is compacted back down once it grows past ${maxTokens.toLocaleString('en-US')} tokens`
    : `Auto-compaction ceiling, estimated from the model's default context window: ~${maxTokens.toLocaleString('en-US')} tokens`;
  return `<span class="card-tag" title="${esc(title)}">${COMPACT_ICON}${explicitMax ? '' : '~'}${formatAutoCompactTokens(maxTokens)}</span>`;
}

// The `$` cost tag, shared by the card and the session panel's chip row.
// `ceiling` is a `card.cost` extension's `{ usd, reached }` (slots.js
// costCeiling) or null: with one, the tag reads `$8.08 / $50.00` — drawn even
// before any spend, so a limit set at dispatch is visible from the start — and
// turns red once reached. Without one it is the plain spend, hidden at $0
// unless `showZero` (the panel shows a costed $0.00; a card does not).
export function costTagHtml(s, ceiling, { titleNote = '', showZero = false } = {}) {
  const estimated = providerMetadataFor(s.agent).presentation?.estimatedCost === true;
  const spent = typeof s.usd === 'number' ? s.usd : 0;
  if (!ceiling && !(spent > 0) && !(showZero && typeof s.usd === 'number')) return '';
  const cost = `${estimated ? '~' : ''}${spent.toFixed(2)}${ceiling ? ` / $${ceiling.usd.toFixed(2)}` : ''}`;
  const title = `${estimated ? 'estimated cost so far' : 'cost so far'}${titleNote}${ceiling ? ` · spend limit $${ceiling.usd.toFixed(2)}${ceiling.reached ? ' reached' : ''}` : ''}`;
  return `<span class="card-tag${ceiling?.reached ? ' cost-limit-reached' : ''}" title="${esc(title)}">${DOLLAR_ICON}${esc(cost)}</span>`;
}

// The stable keys of the core chips sessionCardHtml draws in `.card-meta`, in
// meta-row order. Each chip carries `data-chip="<key>"`; a `card.pill`
// contribution's key is `<extId>:<contribId>` (slots.js). api.cards.chips()
// reads this list, and ctx.hiddenChips (a Set of these keys) renders a chip with
// the `hidden` attribute — on the board CARD only: the shared builders are also
// used by the detail panel and task tiles, which never apply the veto.
export const CORE_CHIPS = Object.freeze([
  { key: 'core:age', label: 'Age' },
  { key: 'core:cost', label: 'Cost' },
  { key: 'core:model', label: 'Model' },
  { key: 'core:tokens', label: 'Tokens' },
  { key: 'core:compact', label: 'Auto-compact' },
  { key: 'core:subagents', label: 'Sub-agents' },
  { key: 'core:restarting', label: 'Restarting' },
  { key: 'core:automerge', label: 'Auto-merge' },
  { key: 'core:runtime', label: 'Runtime' },
  { key: 'core:worktree', label: 'Worktree' },
  { key: 'core:pr', label: 'Pull request' },
].map((c) => Object.freeze(c)));

// Tag a chip's markup (its first element) with its key, plus `hidden` when the
// card's ctx.hiddenChips says so. Empty in, empty out.
function keyChip(html, key, ctx) {
  if (!html) return '';
  const hidden = ctx.hiddenChips?.has(key) ? ' hidden' : '';
  // Appended at the END of the opening tag so each builder's own markup (class
  // first) reads unchanged; attribute values are esc()'d, so the first `>` is it.
  return html.replace('>', ` data-chip="${esc(key)}"${hidden}>`);
}

export function sessionCardHtml(s, ctx, { expanded, wf, nested } = {}) {
  const state = ctx.cardState(s);
  // Dormant (no live tmux) gets the hollow "resume" bar and a dimmed name; the
  // server reports a frozen `idle` for it, so the bar word/treatment is what
  // tells these apart, not the status class. A restarting card is only briefly
  // unmanaged (tmux down between kill and relaunch) — keep its live skin so it
  // doesn't flicker to the dormant look, and show a small badge instead.
  const dormant = (s.managed || s.restarting) ? '' : ' dormant';
  const agentName = providerMetadataFor(s.agent).label;
  const wtTag = isWorktree(s);
  const wt = wtTag
    ? '<span class="card-tag wt" title="Running in a git worktree">⌥ wt</span>'
    : '';
  const automerge = s.autoMergeOnPass
    ? `<span class="card-tag automerge" title="Automatically merges the PR when checks pass">${MERGE_ICON}auto-merge</span>`
    : '';
  const runtimeChip = s.runtime === 'devcontainer' ? devcontainerChip(s) : '';
  const restarting = s.restarting
    ? '<span class="card-tag restarting" title="Tmux is being killed and relaunched">restarting</span>'
    : '';
  const age = s.lastActivity
    ? `<span class="card-tag">${CLOCK_ICON}${esc(timeAgo(s.lastActivity))}</span>`
    : '';
  // Advisor consults are folded into `cost` already (they're real spend) — the
  // title just breaks out how much of it was the native advisor tool, not a
  // second number to add up.
  const advisorNote = typeof s.advisorUsd === 'number' && s.advisorUsd > 0
    ? ` ($${s.advisorUsd.toFixed(2)} on advisor consults)`
    : '';
  const costEl = costTagHtml(s, ctx.costCeiling?.(s), { titleNote: advisorNote });
  // Card ring yields to the "new session" slot's ring while the keyboard selection
  // sits on a slot — the terminal stays open underneath, but only one thing is lit.
  const selected = s.cardKey === ctx.selectedCard && ctx.selectedNewSlot == null ? ' selected' : '';
  // Each link chip keyed by its own owner (core:pr, or the extension's
  // <extId>:<id>), so they can be hidden separately; the wrapper stays even when
  // every chip is hidden.
  const metaLinks = s.links?.length
    ? `<span class="card-meta-links">${s.links.map((l) => keyChip(linkChipsHtml([l], ctx), l.type === 'pr' ? 'core:pr' : extLinkChip(l, ctx)?.key, ctx)).join('')}</span>`
    : '';
  const modelPill = modelPillHtml(s.modelPill);
  const compactPill = compactPillHtml(s);
  const tokenChip = tokenChipHtml(s, { expanded });
  // The show/hide pill; the zone itself renders INSIDE the card (below), not as
  // a sibling after it — otherwise it's unclear which card a zone belongs to
  // once a tile holds more than one. Shown whenever the session has any
  // sub-agents, expanded or not.
  const subAgentPill = subagentPillHtml(s, ctx);
  const subAgentZone = subagentZoneHtml(s, ctx);
  // The bar word is the full status/phase; clip to 6 chars (matching the existing
  // 6-char words like RESUME/UNREAD) with the full label on hover when truncated.
  const bw = ctx.barWord(s);
  const bwShown = bw.length > 6 ? bw.slice(0, 6) : bw;
  const bwTitle = bw.length > 6 ? ` title="${esc(bw)}"` : '';
  // The orchestrator card sits inside a workflow box that owns drag/reorder for the
  // whole run, so the card itself isn't independently draggable; `wf-orchestrator`
  // tints its frame violet to read as the run's lead. `nested` is the plain-parent
  // equivalent: whenever childGroupHtml is about to wrap this card in a
  // `.child-group` (it has children and/or a live team), the GROUP becomes the
  // drag unit instead — same reasoning as `wf`, just without the violet tint.
  const wfCls = wf ? ' wf-orchestrator' : '';
  const draggable = (wf || nested || s.deckUnreachable) ? 'false' : 'true';
  return `<div class="session-card ${state}${dormant}${selected}${expanded ? ' expanded' : ''}${wfCls}${deckCardClass(s)}" data-sid="${esc(s.sessionId)}" draggable="${draggable}" data-card="${esc(s.cardKey)}" role="button" tabindex="0"${deckCardStyle(s, throbDelayStyle(state))}>
    <span class="card-bar"${bwTitle}><span>${esc(bwShown)}</span></span>
    <div class="card-name-row">
      ${deckBadgeHtml(s)}<span class="card-name">${esc(s.label)}</span>
      ${mailBadgeHtml(s)}
      <span class="agent-ico" title="${esc(agentName)}">${agentIcon(s.agent)}</span>
    </div>
    <div class="card-loc"><span class="card-repo" title="${esc(s.cwd)}">${locationLabel(s.cwd)}</span>${branchBadge(s.branch)}</div>
    <div class="card-meta">${keyChip(age, 'core:age', ctx)}${keyChip(costEl, 'core:cost', ctx)}${keyChip(modelPill, 'core:model', ctx)}${keyChip(tokenChip, 'core:tokens', ctx)}${keyChip(compactPill, 'core:compact', ctx)}${keyChip(subAgentPill, 'core:subagents', ctx)}${keyChip(restarting, 'core:restarting', ctx)}${keyChip(automerge, 'core:automerge', ctx)}${keyChip(runtimeChip, 'core:runtime', ctx)}${keyChip(wt, 'core:worktree', ctx)}${mailBlockedHtml(s)}${statusNoticeBlockedHtml(s)}${cardPillHostHtml()}${metaLinks}</div>
    ${subAgentZone}
  </div>`;
}

// A card's deck, drawn only while the board shows more than one deck (the
// board stamps deckName/deckColour then, public/decks.js): a coloured edge and
// a badge naming the deck. A card whose deck is not connected is greyed and
// says so, and keeps its last state.
const DECK_COLOUR = /^#[0-9a-f]{6}$/i;
export const onOwnDeck = (s, ctx) => !s.deckId || !ctx?.ownDeckId || s.deckId === ctx.ownDeckId;
export function deckCardClass(s) {
  return `${s.deckName ? ' on-deck' : ''}${s.deckUnreachable ? ' deck-unreachable' : ''}`;
}
export function deckCardStyle(s, style = '') {
  if (!s.deckName || !DECK_COLOUR.test(s.deckColour || '')) return style;
  const colour = `--deck-colour:${s.deckColour}`;
  const m = /^ style="(.*)"$/.exec(style);
  return m ? ` style="${m[1]};${colour}"` : ` style="${colour}"`;
}
export function deckBadgeHtml(s) {
  if (!s.deckName) return '';
  const title = s.deckUnreachable ? `${s.deckName} is unreachable` : `On ${s.deckName}`;
  return `<span class="deck-badge" title="${esc(title)}">${esc(s.deckName)}${s.deckUnreachable ? ' · unreachable' : ''}</span>`;
}

// A task tile's deck, named ahead of the task while the board shows more than
// one deck, so each deck's tasks read as grouped under its name.
export function taskDeckHtml(task) {
  if (!task?.deckName) return '';
  const title = task.deckUnreachable ? `${task.deckName} is unreachable` : `A task on ${task.deckName}`;
  return `<span class="task-deck" title="${esc(title)}">${esc(task.deckName)}${task.deckUnreachable ? ' · unreachable' : ''}</span>`;
}

// The status word for a worker's spine row — no longer shown as a visible label
// (the dot's colour already carries it, see .worker-dot rules in styles.css); it
// survives only as the dot's tooltip. Same vocabulary as the card bar, plus
// 'done' for a self-finished worker (the cyan just-finished state) and 'resume'
// for a dormant one.
export function workerStatusWord(s, ctx) {
  if (!s.managed && !s.restarting) return 'resume';
  if (s.status === 'needs-you') return waitingStatusWord(s.waitingReason);
  if (ctx.justFinished.has(s.sessionId)) return 'done';
  return STATUS_WORDS[displayStatus(s)] || s.status || '';
}

// How a row sits on a spine (see workflow.js spineRows): `more` marks a later
// sibling at the same level so its trunk keeps running past the row, `indent`
// steps it right, and `guides` draw the trunks of the ancestor levels still
// running beside it. A row with no `spine` (a team member, a bare call) is the
// flat depth-0 row it always was.
function spineClass(spine) {
  return spine?.more ? ' spine-more' : '';
}
function spineStyle(spine, throb = '') {
  if (!spine?.indent) return throb;
  return throb ? throb.replace(' style="', ` style="--indent:${spine.indent};`) : ` style="--indent:${spine.indent}"`;
}
// A spine row is its own drag unit (app.js wireGrid): data-child-sid marks it,
// and data-depth / data-parent-sid carry its place in the subtree, so a drag
// can tell its siblings and its descendants (the rows that move with it) from
// the page alone. A row with no `spine` (a bare call) is a direct child.
function childDragAttrs(s, spine) {
  return ` data-child-sid="${esc(s.sessionId)}" data-depth="${spine?.depth ?? 0}" data-parent-sid="${esc(s.parentSession || '')}" draggable="true"`;
}
function spineGuidesHtml(spine) {
  return (spine?.guides || []).map((up) => `<span class="spine-guide" style="--up:${up}" aria-hidden="true"></span>`).join('');
}

// One worker on its run's spine: a status dot (coloured by state, same vocabulary
// as the card bar, carried as its tooltip), the worker's name, and cost. Carries
// data-sid so a click opens it like any card, and is its own drag unit
// (childDragAttrs): reordered among its siblings, moved to another parent, or
// promoted, its own subtree moving with it. Mirrors
// sessionCardHtml's `selected` ring so a focused child session reads exactly like
// a focused top-level one. Automatic completion keeps only the status dot;
// manual unread and attention/snooze alarms retain their halos (see styles.css).
export function workerRowHtml(s, ctx, spine) {
  const state = ctx.cardState(s);
  const doneQuiet = ctx.justFinished.has(s.sessionId) && !ctx.unread?.has(s.sessionId) ? ' done-quiet' : '';
  // Same restarting exemption as the top-level card (sessionCardHtml): a worker/child
  // row being restarted is only briefly unmanaged — don't flicker it to the dormant skin.
  const dormant = (s.managed || s.restarting) ? '' : ' dormant';
  const selected = s.cardKey === ctx.selectedCard && ctx.selectedNewSlot == null ? ' selected' : '';
  const advisorNote = typeof s.advisorUsd === 'number' && s.advisorUsd > 0
    ? ` ($${s.advisorUsd.toFixed(2)} on advisor consults)`
    : '';
  // Same card-tag pill as the full session card's cost chip (sessionCardHtml
  // costEl) — composing on .card-tag, not a bespoke row-only style, so the two
  // read as the same chip whether a session is collapsed into a spine or not.
  const costEl = costTagHtml(s, ctx.costCeiling?.(s), { titleNote: advisorNote });
  // Same link chips as the full card's metaLinks, alongside the cost pill —
  // a collapsed child otherwise hides its Jira/PR links entirely.
  const metaLinks = s.links?.length
    ? `<span class="card-meta-links">${linkChipsHtml(s.links, ctx)}</span>`
    : '';
  // Keep fresh mail visible when a child is collapsed into its parent's spine.
  const mailBadge = mailBadgeHtml(s);
  // A child that is itself a workflow run keeps the workflow look in a spine:
  // the violet box (`wf-child`) with the workflow symbol leading the row.
  const wf = isWorkflowRun(s);
  const wfIco = wf ? `<span class="wf-ico" title="Workflow">${WORKFLOW_ICON}</span>` : '';
  return `<div class="worker-row ${state}${doneQuiet}${dormant}${selected}${wf ? ' wf-child' : ''}${s.deckUnreachable ? ' deck-unreachable' : ''}${spineClass(spine)}" data-sid="${esc(s.sessionId)}" data-card="${esc(s.cardKey)}"${childDragAttrs(s, spine)} title="${esc(s.label)}" role="button" tabindex="0"${spineStyle(spine, throbDelayStyle(state))}>${spineGuidesHtml(spine)}
    ${wfIco}<span class="worker-dot" title="${esc(workerStatusWord(s, ctx))}"></span>
    <span class="worker-name">${esc(s.label)}</span>
    ${mailBadge}${mailBlockedHtml(s, true)}
    <span class="worker-meta">${costEl}${metaLinks}</span>
    <span class="worker-ring" aria-hidden="true"></span>
  </div>`;
}

// A workflow run as the violet group box: a header (icon + "Workflow" + worker
// count + a collapse chevron), the orchestrator card, then the spine of its worker
// rows. The header toggles collapse (client-only, in ctx.collapsedWorkflows) — folding
// the spine away while the run itself stays visible. A solo run (no workers yet)
// shows no spine and no chevron; there is nothing to collapse. data-sid on the box
// is the orchestrator's, so the box drags/reorders as one unit in its place —
// UNLESS `nested` (the run also has a live team, so renderTileCards wraps this
// box in its own `.child-group`; that outer wrapper becomes the drag unit instead,
// same as a plain parent's card yielding to childGroupHtml — see `nested` there).
// A child (any session absorbed into a parent's spine — a workflow worker or a
// plain nested child) draws as a compact `.worker-row` by default; "Full view"
// (ctx.isChildFullView — a per-child override, or the board's child
// default) instead draws it as an ordinary top-level card, wrapped in a bare
// `.spine-full-row` div purely so it can carry the same elbow connector a
// `.worker-row` draws (see styles.css) without borrowing that class's own
// background/border/padding. The card itself is non-draggable (`nested: true`);
// the `.spine-full-row` wrapper is the child's drag unit, the same as a
// `.worker-row` (childDragAttrs), so dragging it never drags the parent group.
// A full-view child that is a workflow run gets the same violet box as its
// compact row, the workflow symbol beside the card and the card's violet frame
// (`wf`), without the top-level box's "Workflow" header.
function childRowHtml(row, ctx, { focusMode } = {}) {
  const c = row.session;
  if (!ctx.isChildFullView(c)) return workerRowHtml(c, ctx, row);
  if (isWorkflowRun(c)) {
    return `<div class="spine-full-row wf-child${spineClass(row)}"${childDragAttrs(c, row)}${spineStyle(row)}>${spineGuidesHtml(row)}<span class="wf-ico" title="Workflow">${WORKFLOW_ICON}</span>${sessionCardHtml(c, ctx, { expanded: focusMode, wf: true })}</div>`;
  }
  return `<div class="spine-full-row${spineClass(row)}"${childDragAttrs(c, row)}${spineStyle(row)}>${spineGuidesHtml(row)}${sessionCardHtml(c, ctx, { expanded: focusMode, nested: true })}</div>`;
}

export function workflowBoxHtml(orch, rows, ctx, { focusMode, nested } = {}) {
  const n = rows.length;
  const collapsed = n > 0 && ctx.collapsedWorkflows.has(orch.sessionId);
  const count = n === 0 ? 'solo' : `${n} worker${n > 1 ? 's' : ''}`;
  const chevron = n > 0 ? `<span class="wf-chevron">${collapsed ? '▸' : '▾'}</span>` : '';
  const head = `<div class="workflow-head"${n > 0 ? ' role="button" tabindex="0"' : ''} title="${n > 0 ? (collapsed ? 'Show workers' : 'Hide workers') : 'Workflow run'}">
      <span class="wf-ico">${WORKFLOW_ICON}</span>
      <span class="wf-title">Workflow</span>
      <span class="wf-spacer"></span>
      <span class="wf-count">${esc(count)}</span>
      ${chevron}
    </div>`;
  const spine = n > 0 && !collapsed
    ? `<div class="workflow-spine">${rows.map((r) => childRowHtml(r, ctx, { focusMode })).join('')}</div>`
    : '';
  return `<div class="workflow-box${collapsed ? ' collapsed' : ''}" data-sid="${esc(orch.sessionId)}" draggable="${nested ? 'false' : 'true'}">
    ${head}
    ${sessionCardHtml(orch, ctx, { expanded: focusMode, wf: true })}
    ${spine}
  </div>`;
}

// A plain (non-workflow) nested child spine: the parent renders as an ordinary
// full card, immediately followed by this always-visible spine of compact rows —
// no wrapping box, no "Workflow" header, no count, no collapse toggle. Reuses
// childRowHtml verbatim (same row markup as a workflow worker's spine, full-view
// override included) — nesting reads from position + the connector line's
// --line-color alone (see styles.css .child-spine), not a distinct accent or class.
function childSpineHtml(rows, ctx, { focusMode } = {}) {
  if (!rows.length) return '';
  return `<div class="child-spine">${rows.map((r) => childRowHtml(r, ctx, { focusMode })).join('')}</div>`;
}

// Claude Code assigns each "agent team" member a colour name (--agent-color).
// Map the ones we have a semantic CSS var for (defined in both themes, see
// styles.css) so the dot carries the member's identity; anything unmapped falls
// back to the neutral border colour — never a hardcoded hex (CLAUDE.md).
const AGENT_COLOR_VARS = {
  blue: '--blue', green: '--green', red: '--red',
  purple: '--purple', magenta: '--purple', pink: '--purple',
  cyan: '--cyan', teal: '--cyan',
};
function agentAccentVar(color) {
  return AGENT_COLOR_VARS[String(color || '').toLowerCase()] || '--border';
}

// One live "agent team" member on the lead's spine. NOT an Agent Wrangler session: it
// shares the lead's tmux (its own pane), has no card id, and isn't attachable —
// so it carries data-lead-card (a click focuses the lead, attaching the shared
// session) rather than data-sid. The dot is tinted by the member's Claude colour
// (identity) and throbs while working; the one-word status reads working/idle
// only (a team member writes no status file, so there's no needs-you signal).
export function teammateRowHtml(t, lead, now, more = false) {
  const status = t.status || 'unknown';
  const word = STATUS_WORDS[status] || status;
  const typeLabel = t.agentType && t.agentType !== t.name ? t.agentType : '';
  const throb = status === 'working' ? `;--throb-delay:-${now % 1100}ms` : '';
  const title = typeLabel ? `${t.name} · ${typeLabel}` : t.name;
  // Rides on .worker-row for the spine connector + row layout; .team-row marks it
  // as a non-session (own dot colour, no card-menu/attach — see app.js).
  return `<div class="worker-row team-row ${esc(status)}${more ? ' spine-more' : ''}" data-lead-sid="${esc(lead.sessionId)}" data-lead-card="${esc(lead.cardKey)}" style="--agent-accent:var(${agentAccentVar(t.color)})${throb}" title="${esc(title)}" role="button" tabindex="0">
    <span class="team-dot"></span>
    <span class="worker-name">${esc(t.name)}</span>
    ${typeLabel ? `<span class="team-type">${esc(typeLabel)}</span>` : ''}
    <span class="worker-status">${esc(word)}</span>
  </div>`;
}

// The team spine under a lead: an always-visible spine (same connector language
// as .child-spine) of the lead's live team members. Empty when the session runs
// no team. Rendered for any lead, whether or not it is also a workflow.
export function teamSpineHtml(lead, ctx) {
  const team = lead.teammates || [];
  if (!team.length) return '';
  return `<div class="team-spine">${team.map((t, i) => teammateRowHtml(t, lead, ctx.now, i < team.length - 1)).join('')}</div>`;
}

// A parent card + its plain child-spine, wrapped in one element (mirrors
// .workflow-box wrapping the orchestrator + its spine). Without this wrapper
// the two would be independent top-level siblings of .task-body — harmless
// under the normal board's single-column flex layout, but #grid.focus-mode
// .task-body switches to a multi-column CSS grid (auto-fit), where every
// top-level child is its own auto-placed grid item; the card and its spine
// then land in whatever column the grid's row-major placement happens to put
// them, visibly detaching a parent from its children. Wrapping them keeps
// them one grid item regardless of column count. No border/background/padding
// of its own (see .child-spine) — purely a grouping box, invisible in the
// normal flex layout where it changes nothing.
// Carries the parent's own data-sid + draggable="true" — it is now the actual
// drag/reorder unit in app.js (the card inside is rendered non-draggable via
// `nested`, same split as .workflow-box/its orchestrator card). Without this,
// the group has no data-sid at all: app.js's drop-handler DOM walk can't see it
// (dropped from the reordered array entirely) and dragging the inner card alone
// inserts the placeholder into the wrong parent — the two bugs behind a
// parent-with-children silently sinking to the bottom of its task on any drag.
function childGroupHtml(card, s, rows, ctx, opts = {}) {
  const spine = childSpineHtml(rows, ctx, opts);
  const team = teamSpineHtml(s, ctx);
  return (spine || team) ? `<div class="child-group" data-sid="${esc(s.sessionId)}" draggable="true">${card}${spine}${team}</div>` : card;
}

// Assemble a tile's active cards, folding each parent + its present children
// together. A child is pulled out of the flat flow and drawn on its parent's
// spine; an orphan child (its parent not in this tile) falls back to a plain card
// so it is never lost. An orchestrator parent (isWorkflowRun) keeps today's violet
// workflow box; any other parent gets a plain always-visible child spine. Order
// follows `active` — the parent's slot fixes where its group lands, and children
// keep their order within the spine.
//
// Nesting has no depth limit. A tile draws each top-level session (or workflow
// box) followed by ONE spine holding its whole subtree as a flat depth-first
// list of rows (workflow.js spineRows): each row steps right by its depth
// (clamped, see MAX_SPINE_INDENT) and draws its own elbow plus the trunks of the
// ancestor levels still running beside it, so a deep chain reads as a tree
// without a spine nested inside a spine. A session only folds into a parent's
// spine when that parent is present in the tile; an orphan (parent on another
// task, or snoozed away) is promoted to its own top-level card, so every session
// in `active` renders exactly once. The same helper feeds layout.js's
// tile-height weighting (and, via sessionGroups, app.js's keyboard-nav order),
// so the rendered spine and the height reserved for it — and where the keyboard
// thinks a row is — can never drift apart. An orchestrator parent
// (isWorkflowRun) keeps today's violet workflow box; any other parent gets a
// plain always-visible child spine. Order follows `active` — the root's slot
// fixes where its group lands, and rows keep their order within the spine.
export function renderTileCards(active, ctx, opts = {}) {
  return sessionGroups(active).map(({ session: s, rows }) => {
    // A live agent team hangs off the lead as its own spine, independent of the
    // parentSession child spine (a lead can have both). The workflow box already
    // wraps its own child spine, so a team is appended alongside it in one group.
    const hasTeam = (s.teammates?.length || 0) > 0;
    if (isWorkflowRun(s)) {
      const box = workflowBoxHtml(s, rows, ctx, { ...opts, nested: hasTeam });
      const team = teamSpineHtml(s, ctx);
      return team ? `<div class="child-group" data-sid="${esc(s.sessionId)}" draggable="true">${box}${team}</div>` : box;
    }
    const nested = rows.length > 0 || hasTeam;
    return childGroupHtml(sessionCardHtml(s, ctx, { expanded: opts.focusMode, nested }), s, rows, ctx, opts);
  }).join('');
}

// One asleep session: a greyed, name-only row with an amber wake-time chip.
export function snoozedRowHtml(s, ctx = null) {
  const label = wakeLabel(s.snooze.until, Date.now());
  const wakeBtn = `<button class="snooze-wake" data-card="${esc(s.cardKey)}" title="Wake now"><span class="wake-moon">${MOON_ICON}</span><span class="wake-sun">${WAKE_ICON}</span></button>`;
  const wakeChip = `<span class="snooze-chip">${CLOCK_ICON}${esc(label)}</span>`;
  return `<div class="snoozed-row${s.deckUnreachable ? ' deck-unreachable' : ''}" data-sid="${esc(s.sessionId)}" data-card="${esc(s.cardKey)}" draggable="${s.deckUnreachable ? 'false' : 'true'}"${deckCardStyle(s)}>
    ${wakeBtn}
    ${deckBadgeHtml(s)}<span class="snoozed-name">${esc(s.label)}</span>
    ${wakeChip}
  </div>`;
}

// The `task.body` slot's host: one per task tile (Unassigned included), always
// rendered so an extension can mount into an empty tile. `key` is the tile's id
// (the reserved ADHOC_ID for Unassigned). Reconciled by app.js mountTaskBodies.
export function taskBodyHostHtml(key) {
  return `<div class="task-body-ext" data-task-body="${esc(key)}"></div>`;
}

// An extension's `task.button` contributions for one tile's title bar, drawn
// before the New session robot. Title and key are text; the icon has already
// passed the SVG allow-list (slots.js safeChipIcon), and an empty one falls
// back to a plus. The click is wired in app.js by `data-task-button`.
function taskButtonsHtml(tileKey, ctx) {
  const buttons = ctx.taskButtons?.(tileKey) || [];
  return buttons.map((b) => `<button class="task-ext-btn" data-task-button="${esc(b.key)}" title="${esc(b.title)}" aria-label="${esc(b.title)}">${b.icon || PLUS_ICON}</button>`).join('');
}

export function tileHtml(tile, ctx, { focusMode } = {}) {
  const pos = focusMode ? '' : `grid-column:${tile.col + 1}; grid-row:${tile.rowStart + 1} / span ${tile.span};`;
  if (tile.kind === 'placeholder') {
    const height = Number.isFinite(tile.placeholderHeight) ? `height:${tile.placeholderHeight}px;` : '';
    return `<div class="task-placeholder" style="${pos}${height}"></div>`;
  }
  const moveClass = tile.moveTarget ? ` task-move-target task-move-${tile.moveAfter ? 'after' : 'before'}` : '';
  const active = tile.sessions.filter((s) => ctx.phaseOf(s) !== 'asleep');
  const asleep = listedAsleep(tile.sessions, ctx.phaseOf);
  const tileKey = tile.kind === 'notask' ? ctx.ADHOC_ID : tile.task.id;
  // Another deck's task starts its sessions on that deck, so while that deck is
  // unreachable the tile offers no new session.
  const noNewSession = tile.kind === 'task' && !onOwnDeck(tile.task, ctx) && Boolean(tile.task.deckUnreachable);
  const snoozedCollapsed = ctx.collapsedSnoozed.has(tileKey);
  const snoozePill = `<button class="snooze-label snooze-toggle" data-tile="${esc(tileKey)}" title="${snoozedCollapsed ? 'Show snoozed' : 'Hide snoozed'}">snoozed ${asleep.length}<span class="snooze-toggle-icon">${snoozedCollapsed ? PLUS_ICON : MINUS_ICON}</span></button>`;
  const cards = renderTileCards(active, ctx, { focusMode })
    + (asleep.length ? `<div class="snooze-divider">${snoozePill}</div>${snoozedCollapsed ? '' : asleep.map((s) => snoozedRowHtml(s, ctx)).join('')}` : '');
  const bodyHost = taskBodyHostHtml(tileKey);
  // Keyboard "new session" slot (Cmd+Shift+arrows lands here past the last card).
  // The lit target must sit where nav lands it — the *end* of the body — so on a
  // truly-empty tile we ring its big empty-state CTA, otherwise we append a compact
  // highlighted row after the cards (the small header button stays a plain mouse
  // affordance: ringing it read as nothing, since it sits at the top, not the end).
  const showEmpty = !cards;
  const slotSel = ctx.selectedNewSlot === tileKey;
  const newSess = noNewSession ? '' : `<button class="task-new-sess" title="New session in this task">${ROBOT_ICON}</button>`;
  const extButtons = noNewSession ? '' : taskButtonsHtml(tileKey, ctx);
  const emptyBody = (hint) =>
    `<div class="cell-empty-body">${noNewSession ? '' : `<button class="empty-new-sess${slotSel ? ' selected' : ''}">${ROBOT_ICON}<span>New session</span></button>`}<span class="empty-hint">${hint}</span></div>`;
  const slotRow = slotSel && !showEmpty
    ? `<button class="new-sess-row selected" title="New session in this task">${ROBOT_ICON}<span>New session</span></button>`
    : '';
  // An extension's `task.body` content is not known here, so an extension that
  // fills a tile hides the empty-state hint itself (:has() in its styles).
  const body = (hint) => (cards || emptyBody(hint)) + slotRow + bodyHost;
  if (tile.kind === 'notask') {
    const noTaskFlash = ctx.ADHOC_ID === ctx.restoredTaskId ? ' task-restored-flash' : '';
    return `<div class="task-cell no-task${noTaskFlash}${moveClass}" data-entity="no-task" style="${pos}">
      <div class="task-head" draggable="true">
        <span class="task-name">Unassigned</span>
        ${extButtons}${newSess}
        <button class="task-actions-btn" title="Task actions">${KEBAB_ICON}</button>
      </div>
      <div class="task-body">${body('or drag sessions here to unassign')}</div>
    </div>`;
  }
  const taskLinks = drawableLinks(tile.task.links, ctx);
  const linkBadge = taskLinks.length
    ? `<span class="task-link-list" data-task-links="${esc(JSON.stringify(taskLinks))}">`
      + linkChipsHtml(taskLinks, ctx)
      + `<button class="link-overflow" hidden></button></span>`
    : '';
  const restoredFlash = tile.task.id === ctx.restoredTaskId ? ' task-restored-flash' : '';
  const deckCls = tile.task.deckName ? ` on-deck${tile.task.deckUnreachable ? ' deck-unreachable' : ''}` : '';
  const deckStyle = tile.task.deckName && DECK_COLOUR.test(tile.task.deckColour || '') ? `--deck-colour:${tile.task.deckColour};` : '';
  return `<div class="task-cell${restoredFlash}${moveClass}${deckCls}" data-taskid="${esc(tile.task.id)}" style="${pos}${deckStyle}">
    <div class="task-head" draggable="true">
      ${taskDeckHtml(tile.task)}<span class="task-name" title="Double-click to rename">${esc(tile.task.name)}</span>
      ${linkBadge}
      ${extButtons}${newSess}
      <button class="task-actions-btn" title="Task actions">${KEBAB_ICON}</button>
    </div>
    <div class="task-body">${body('or drag a session here')}</div>
  </div>`;
}

export function ghostHtml(g) {
  return `<div class="new-task-drop" style="grid-column:${g.col + 1}; grid-row:${g.row + 1};">＋ new task</div>`;
}
