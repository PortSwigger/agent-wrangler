import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { liveState, sessionLabel, withForkMark, buildGraph, apiErrorPromotion, apiErrorReason, applyRuntimeCost, resolveRuntimeForGraph } from './state-reader.js';
import { projectSession } from './host-api/project.js';
import { SessionManager } from './session-manager.js';
import { workerStatusWord } from '../public/cards.js';
import { SESSIONS_DIR as HOOK_SESSIONS_DIR } from './claude-paths.js';
import { AGY_DIR, IDS_DIR as AGY_IDS_DIR } from './agents/agy-db.js';
import { TURN_STALE_MS } from './agents/agy.js';

// A sessions/ dir like ~/.claude/sessions: <pid>.json written by the status hook.
function makeSessionsDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aw-sessions-'));
}
function writeSessionFile(dir, pid, data) {
  fs.writeFileSync(path.join(dir, `${pid}.json`), JSON.stringify(data));
}

test('liveState maps a busy session file to working with its live (forked) id', () => {
  const dir = makeSessionsDir();
  writeSessionFile(dir, 11766, { pid: 11766, sessionId: 'forked-id', status: 'busy' });
  assert.deepEqual(liveState(11766, dir), { liveSid: 'forked-id', status: 'working', rawStatus: 'busy', waitingFor: null, name: null, updatedAt: null });
});

test('liveState surfaces needs-you and passes through waitingFor', () => {
  const dir = makeSessionsDir();
  writeSessionFile(dir, 222, { sessionId: 'f', status: 'waiting', waitingFor: 'approve plan?' });
  assert.deepEqual(liveState(222, dir), { liveSid: 'f', status: 'needs-you', rawStatus: 'waiting', waitingFor: 'approve plan?', name: null, updatedAt: null });
});

// The needs-you alarm ring is suppressed once isAcknowledged() matches the
// acknowledged updatedAt to the session's live updatedAt. Resume-forked sessions
// read status from the live (per-pid) file, so they must read updatedAt from
// there too — else it's null, null===null lets a stale ack match a fresh episode,
// and the ring never re-arms for a session you haven't looked at.
test('liveState surfaces updatedAt so resume-forks can discriminate needs-you episodes', () => {
  const dir = makeSessionsDir();
  writeSessionFile(dir, 777, { sessionId: 'f', status: 'waiting', updatedAt: 1781000000000 });
  assert.equal(liveState(777, dir).updatedAt, 1781000000000);
});

test('liveState surfaces the live fork name so the title survives a resume', () => {
  const dir = makeSessionsDir();
  writeSessionFile(dir, 555, { sessionId: 'fork', status: 'busy', name: 'Run intruder/codec experiment' });
  assert.equal(liveState(555, dir).name, 'Run intruder/codec experiment');
});

test('liveState maps idle', () => {
  const dir = makeSessionsDir();
  writeSessionFile(dir, 333, { sessionId: 'f', status: 'idle' });
  assert.equal(liveState(333, dir).status, 'idle');
});

test('liveState returns null when the file is missing (caller falls back to scrape)', () => {
  const dir = makeSessionsDir();
  assert.equal(liveState(99999, dir), null);
});

test('liveState returns null for a file without a sessionId', () => {
  const dir = makeSessionsDir();
  writeSessionFile(dir, 444, { pid: 444, status: 'busy' });
  assert.equal(liveState(444, dir), null);
});

const CWD = '/Users/me/vcs/agent-wrangler';

test('sessionLabel skips prompt normalization when a higher-priority title wins', () => {
  const intent = { replace() { throw new Error('unneeded prompt normalization'); } };
  for (const agent of ['claude', 'codex', 'gemini', 'agy']) {
    assert.equal(sessionLabel({ agent, names: ['Human title'], intent, cwd: CWD }), 'Human title');
    assert.equal(sessionLabel({ agent, aiTitle: 'Concise title', intent, cwd: CWD }), 'Concise title');
  }
  assert.equal(sessionLabel({ names: [null, 'Cached title'], intent, cwd: CWD }), 'Cached title');
  assert.equal(sessionLabel({ liveTitle: 'Live title', intent, cwd: CWD }), 'Live title');
  assert.equal(sessionLabel({ agent: 'codex', summary: 'Summary title', intent, cwd: CWD }), 'Summary title');
});

test('sessionLabel preserves normalized prompt fallback and cached summary filtering', () => {
  const intent = '  Investigate\n widgets\tcarefully 😀  ';
  for (const agent of ['claude', 'codex', 'gemini', 'agy']) {
    assert.equal(sessionLabel({ agent, names: ['', '(resumed)'], intent, cwd: CWD }), 'Investigate widgets carefully 😀');
    assert.equal(sessionLabel({ agent, names: [null, 'Investigate widgets carefully 😀'], intent, summary: 'A useful summary', cwd: CWD }),
      agent === 'claude' ? 'Investigate widgets carefully 😀' : 'A useful summary');
  }
  assert.equal(sessionLabel({ intent: '(resumed)', summary: '  Summary\n fallback ', cwd: CWD }), 'Summary fallback');
  assert.equal(sessionLabel({ intent: 'agent-wrangler-3f', cwd: CWD }), 'agent-wrangler');
  assert.equal(sessionLabel({ agent: 'codex', intent: '   ', cwd: CWD }), 'Codex session');
});

test('sessionLabel uses the intent when no explicit name is set (was falling to the folder)', () => {
  assert.equal(
    sessionLabel({ names: [null, null], intent: 'Fix the session title bug', summary: null, cwd: CWD, fallback: 'cc_ab12' }),
    'Fix the session title bug',
  );
});

test('sessionLabel prefers the live Claude title over intent and summary', () => {
  assert.equal(
    sessionLabel({ names: [], liveTitle: 'Auto-set Agent Wrangler title', intent: 'dispatched intent', summary: 'a summary', cwd: CWD }),
    'Auto-set Agent Wrangler title',
  );
});

test('sessionLabel uses a Codex rollout summary before a long launch prompt', () => {
  assert.equal(
    sessionLabel({ agent: 'codex', intent: 'Review the README and document every feature in a long initial prompt', summary: 'Review Agent Wrangler documentation', cwd: CWD }),
    'Review Agent Wrangler documentation',
  );
});

test('sessionLabel keeps a Codex prompt fallback short when no summary exists yet', () => {
  const intent = 'Please investigate all of the inconsistent session naming behavior, including the worktree fallback and the initial prompt fallback, then fix it';
  const label = sessionLabel({ agent: 'codex', intent, cwd: CWD });
  assert.ok(label.length <= 80);
  assert.notEqual(label, intent);
});

test('sessionLabel shortens a rollout summary that is just the first user message', () => {
  const intent = 'Please investigate all of the inconsistent session naming behavior, including the worktree fallback and the initial prompt fallback, then fix it';
  assert.equal(
    sessionLabel({ agent: 'codex', intent, summary: intent.slice(0, 80), cwd: CWD }),
    'Please investigate all of the inconsistent session naming…',
  );
});

test('sessionLabel uses a neutral Codex label before the first user task', () => {
  assert.equal(sessionLabel({ agent: 'codex', cwd: '/work/agent-wrangler-worktree-codex-session-names', fallback: 'cx_1234' }), 'Codex session');
});

test('sessionLabel ignores a cached Codex title truncated from the worktree name', () => {
  assert.equal(
    sessionLabel({ agent: 'codex', names: [null, 'agent-wrangler-worktr...'], summary: 'Fix Codex session names', cwd: '/nonexistent/agent-wrangler-worktree-codex-session-names' }),
    'Fix Codex session names',
  );
});

test('sessionLabel preserves a human Codex title shaped like a clipped worktree name', () => {
  assert.equal(
    sessionLabel({ agent: 'codex', names: ['agent-wrangler-worktr...'], summary: 'Fix Codex session names', cwd: '/nonexistent/agent-wrangler-worktree-codex-session-names' }),
    'agent-wrangler-worktr...',
  );
});

test('sessionLabel ignores a cached Codex label copied from the full launch prompt', () => {
  const intent = 'Please investigate all of the inconsistent session naming behavior, including the worktree fallback and the initial prompt fallback, then fix it';
  assert.equal(
    sessionLabel({ agent: 'codex', names: [null, intent], intent, summary: 'Fix Codex session names', cwd: CWD }),
    'Fix Codex session names',
  );
});

test('sessionLabel shortens a cached Codex label copied from a rollout summary', () => {
  const cached = 'Please investigate all of the inconsistent session naming behavior, including th';
  assert.equal(
    sessionLabel({ agent: 'codex', names: [null, cached], intent: '', cwd: CWD }),
    'Please investigate all of the inconsistent session naming…',
  );
});

test('sessionLabel ignores Claude Code\'s auto agent-name title (basename-hex) and falls to intent', () => {
  assert.equal(
    sessionLabel({ names: [], liveTitle: 'agent-wrangler-3f', intent: 'Fix the session title bug', summary: 'a summary', cwd: CWD }),
    'Fix the session title bug',
  );
});

test('sessionLabel ignores a bare-basename auto title too', () => {
  assert.equal(
    sessionLabel({ names: [], liveTitle: 'agent-wrangler', intent: 'Fix the bug', cwd: CWD }),
    'Fix the bug',
  );
});

test('sessionLabel keeps a real summary that merely starts with the basename (a phrase, not the auto name)', () => {
  assert.equal(
    sessionLabel({ names: [], liveTitle: 'agent-wrangler cleanup pass', intent: 'x', cwd: CWD }),
    'agent-wrangler cleanup pass',
  );
});

test('sessionLabel keeps a basename-suffixed title whose tail is not hex', () => {
  assert.equal(
    sessionLabel({ names: [], liveTitle: 'agent-wrangler-rewrite', intent: 'x', cwd: CWD }),
    'agent-wrangler-rewrite',
  );
});

test('sessionLabel ignores a truncated auto agent-name (long basename cut mid-word before the hex tail)', () => {
  const longCwd = '/Users/me/vcs/agent-wrangler-worktree-shortcut-open-terminal';
  assert.equal(
    sessionLabel({ names: [], liveTitle: 'agent-wrangler-worktree-shortcut-open-te-04', intent: 'Add Cmd+Shift+T shortcut for terminal', cwd: longCwd }),
    'Add Cmd+Shift+T shortcut for terminal',
  );
});

test('sessionLabel ignores an auto agent-name slugged from a basename with punctuation, case or spaces', () => {
  for (const [cwd, liveTitle] of [
    ['/Users/charlie.goldstraw', 'charlie-goldstraw-5c'],
    ['/x/My_Repo', 'my-repo-0a'],
    ['/x/foo..bar+baz', 'foo-bar-baz-1f'],
    ['/x/.dotfiles', 'dotfiles-e2'],
    ['/x/a b c d e', 'a-b-c-d-77'],
    ['/x/___', 'claude-9b'],
  ]) {
    assert.equal(sessionLabel({ names: [], liveTitle, intent: 'Fix the bug', cwd }), 'Fix the bug', cwd);
  }
});

test('sessionLabel ignores a poisoned cached lastLabel (auto agent-name) in the names array', () => {
  // Dormant sessions feed [entry.name, entry.lastLabel] as names; lastLabel can
  // have been snapshotted from a moment the live title was Claude's auto name.
  assert.equal(
    sessionLabel({ names: [null, 'agent-wrangler-48'], intent: 'Review the unify-issues branch', cwd: CWD }),
    'Review the unify-issues branch',
  );
});

test('sessionLabel still lets an explicit human name win over the live Claude title', () => {
  assert.equal(
    sessionLabel({ names: ['My renamed session'], liveTitle: 'Auto-set Agent Wrangler title', intent: 'x', cwd: CWD }),
    'My renamed session',
  );
});

test('sessionLabel falls through to intent when there is no live title (dormant session)', () => {
  assert.equal(
    sessionLabel({ names: [], liveTitle: null, intent: 'Fix the bug', summary: null, cwd: CWD }),
    'Fix the bug',
  );
});

test('sessionLabel prefers an explicit name over the intent, untruncated', () => {
  const longName = 'A deliberately chosen rather long custom session name kept verbatim';
  assert.equal(sessionLabel({ names: [longName], intent: 'whatever', cwd: CWD }), longName);
});

test('sessionLabel returns a long intent in full — the UI clips it via CSS', () => {
  const intent = 'a'.repeat(80);
  assert.equal(sessionLabel({ names: [], intent, cwd: CWD }), intent);
});

test('sessionLabel treats the "(resumed)" placeholder as absent and falls through to summary', () => {
  assert.equal(
    sessionLabel({ names: [], intent: '(resumed)', summary: 'Review the PR diff', cwd: CWD }),
    'Review the PR diff',
  );
});

test('sessionLabel falls to the cwd basename only when name, intent and summary are all empty', () => {
  assert.equal(sessionLabel({ names: [null], intent: '', summary: null, cwd: CWD, fallback: 'cc_ab12' }), 'agent-wrangler');
});

test('sessionLabel falls to the explicit fallback when there is no cwd either', () => {
  assert.equal(sessionLabel({ names: [], intent: '', summary: '', cwd: null, fallback: 'cc_ab12' }), 'cc_ab12');
});

test('sessionLabel returns the summary in full too when it is the chosen candidate', () => {
  const summary = 'b'.repeat(80);
  assert.equal(sessionLabel({ names: [], intent: '', summary, cwd: CWD }), summary);
});

test('sessionLabel collapses internal whitespace so a multi-line intent reads as one line', () => {
  assert.equal(
    sessionLabel({ names: [], intent: 'Review this PR please:\n\nhttps://example.com/pr/1', cwd: CWD }),
    'Review this PR please: https://example.com/pr/1',
  );
});

test('withForkMark: marks an un-named fork', () => {
  assert.equal(withForkMark('fix the bug', { forkedFrom: 'parent-O' }), '[FORK] fix the bug');
});

test('withForkMark: marks a fork still showing the inherited parent name', () => {
  assert.equal(withForkMark('Snooze sessions', { forkedFrom: 'parent-O', name: 'Snooze sessions', nameInherited: true }), '[FORK] Snooze sessions');
});

test('withForkMark: a user-renamed (user-chosen) fork shows as-is, no marker', () => {
  assert.equal(withForkMark('My fork', { forkedFrom: 'parent-O', name: 'My fork' }), 'My fork');
});

test('withForkMark: leaves a non-fork session unchanged', () => {
  assert.equal(withForkMark('fix the bug', { intent: 'fix the bug' }), 'fix the bug');
  assert.equal(withForkMark('fix the bug', undefined), 'fix the bug');
});

function makeDormantManager(entries) {
  const byId = new Map(entries.map((e) => [e.sessionId, e]));
  return {
    activeEntries: () => entries.map((e) => ({ ...e })),
    archivedEntries: () => [],
    entryFor: (id) => byId.get(id),
    entryByTmux: () => null,
    tmuxOwner: () => null,
    tmuxNameFor: () => null,
    deadTmuxNameFor: () => null,
    isArchived: () => false,
  };
}

test('buildGraph tags each session node with its agent (defaults to claude)', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'claude-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'a' },
    { sessionId: 'codex-sid', agent: 'codex', cwd: '/nonexistent/c', intent: 'b', liveSessionId: 'no-such-rollout' },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const byId = Object.fromEntries(graph.sessions.map((s) => [s.sessionId, s]));
  assert.ok(byId['claude-sid'], 'claude dormant node present');
  assert.ok(byId['codex-sid'], 'codex dormant node present');
  assert.equal(byId['claude-sid'].agent, 'claude');
  assert.equal(byId['codex-sid'].agent, 'codex');
});

test('buildGraph carries the mapping snooze onto the board node', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'snz-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'x', snooze: { until: 9999, createdAt: 1 } },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const node = graph.sessions.find((s) => s.sessionId === 'snz-sid');
  assert.deepEqual(node.snooze, { until: 9999, createdAt: 1 });
});

test('buildGraph derives a short model pill from the transcript model', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'model-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'x', model: 'opusplan' },
  ]);
  const graph = await buildGraph(mgr, async () => ({ currentModel: 'claude-sonnet-4' }));
  const node = graph.sessions.find((s) => s.sessionId === 'model-sid');
  assert.equal(node.currentModel, 'claude-sonnet-4');
  assert.deepEqual(node.modelPill, { label: 'sonnet', title: 'claude-sonnet-4' });
});

test('buildGraph carries the launch effort onto board session nodes, null when absent', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'eff-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'x', model: 'opus', effort: 'xhigh' },
    { sessionId: 'noeff-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'y', model: 'opus' },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const byId = Object.fromEntries(graph.sessions.map((s) => [s.sessionId, s]));
  assert.equal(byId['eff-sid'].effort, 'xhigh');
  assert.equal(byId['noeff-sid'].effort, null);
});

test('buildGraph reports the observed effort as currentEffort, falling back to the launch effort', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'live-eff-sid', agent: 'claude', cwd: '/nonexistent/live', intent: 'x', model: 'opus', effort: 'xhigh' },
    { sessionId: 'launch-eff-sid', agent: 'claude', cwd: '/nonexistent/launch', intent: 'y', model: 'opus', effort: 'high' },
    { sessionId: 'no-eff-sid', agent: 'claude', cwd: '/nonexistent/none', intent: 'z', model: 'opus' },
  ]);
  const graph = await buildGraph(mgr, async (sessionId) => (sessionId === 'live-eff-sid' ? { currentEffort: 'low' } : {}));
  const byId = Object.fromEntries(graph.sessions.map((s) => [s.sessionId, s]));
  assert.equal(byId['live-eff-sid'].currentEffort, 'low');
  assert.equal(byId['live-eff-sid'].effort, 'xhigh');
  assert.equal(byId['launch-eff-sid'].currentEffort, 'high');
  assert.equal(byId['no-eff-sid'].currentEffort, null);
});

test('buildGraph carries the hosting extension of an off-board card onto its node, null for a board card', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'hosted-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'x', offBoard: 'jobs' },
    { sessionId: 'board-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'y' },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const byId = Object.fromEntries(graph.sessions.map((s) => [s.sessionId, s]));
  assert.equal(byId['hosted-sid'].offBoard, 'jobs', 'still in the graph, so the extension can show it');
  assert.equal(byId['board-sid'].offBoard, null);
});

test('buildGraph falls back to the launch model when no transcript model is available', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'launch-model-sid', agent: 'codex', cwd: '/nonexistent/c', intent: 'x', model: 'gpt-5.6-sol' },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const node = graph.sessions.find((s) => s.sessionId === 'launch-model-sid');
  assert.equal(node.currentModel, null);
  assert.deepEqual(node.modelPill, { label: 'gpt-5.6 sol', title: 'gpt-5.6-sol' });
});

test('buildGraph carries a session\'s auto-compaction threshold onto the board node, null when unset', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'ctx-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'x', autoCompactTokens: 500000 },
    { sessionId: 'default-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'y' },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const byId = Object.fromEntries(graph.sessions.map((s) => [s.sessionId, s]));
  assert.equal(byId['ctx-sid'].autoCompactTokens, 500000);
  assert.equal(byId['default-sid'].autoCompactTokens, null);
});

test('buildGraph infers modelContextWindow from the launch model when no explicit threshold is set', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'sonnet1m-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'x', model: 'sonnet[1m]' },
    { sessionId: 'sonnet-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'y', model: 'sonnet' },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const byId = Object.fromEntries(graph.sessions.map((s) => [s.sessionId, s]));
  assert.equal(byId['sonnet1m-sid'].modelContextWindow, 1_000_000);
  assert.equal(byId['sonnet-sid'].modelContextWindow, 200_000);
});

test('buildGraph: with no mailStore injected, `mail` is omitted (not a fabricated empty object)', async () => {
  const mgr = makeDormantManager([{ sessionId: 'no-mail-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'x' }]);
  const graph = await buildGraph(mgr, async () => ({}));
  const node = graph.sessions.find((s) => s.sessionId === 'no-mail-sid');
  assert.equal('mail' in node, true); // the key exists (object literal), but its value is undefined
  assert.equal(node.mail, undefined);
});

test('buildGraph: carries unreadInfo from an injected mailStore onto the dormant board node, keyed on card id', async () => {
  const mgr = makeDormantManager([{ sessionId: 'mail-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'x' }]);
  const mailStore = { unreadInfo: (id) => (id === 'mail-sid' ? { unread: 3, notifiedAt: 100, amber: true } : { unread: 0, notifiedAt: null, amber: false }) };
  const graph = await buildGraph(mgr, async () => ({}), { mailStore });
  const node = graph.sessions.find((s) => s.sessionId === 'mail-sid');
  assert.deepEqual(node.mail, { unread: 3, notifiedAt: 100, amber: true });
});

test('buildGraph carries the mapping workflow marker onto the board node', async () => {
  const workflow = { issue: 'ENT-1', phase: { label: 'implementing', kind: 'active', at: 1 }, startedAt: 1 };
  const mgr = makeDormantManager([
    { sessionId: 'wf-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'x', workflow },
    { sessionId: 'nowf-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'y' },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const node = graph.sessions.find((s) => s.sessionId === 'wf-sid');
  assert.deepEqual(node.workflow, workflow);
  assert.equal(node.parentSession, null);
  const bare = graph.sessions.find((s) => s.sessionId === 'nowf-sid');
  assert.equal(bare.workflow, null, 'an entry with no workflow marker reports null');
  assert.equal(bare.parentSession, null);
});

test('buildGraph carries a generic parentSession onto the board node', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'child-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'x', parentSession: 'PARENT1' },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const node = graph.sessions.find((s) => s.sessionId === 'child-sid');
  assert.equal(node.parentSession, 'PARENT1');
  assert.equal(node.workflow, null);
});

test('buildGraph carries spawnedBy onto the board node, independent of parentSession', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'child-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'x', spawnedBy: 'CALLER1' },
    { sessionId: 'nobody-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'y' },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const node = graph.sessions.find((s) => s.sessionId === 'child-sid');
  assert.equal(node.spawnedBy, 'CALLER1');
  assert.equal(node.parentSession, null, 'spawnedBy alone does not imply nesting');
  const bare = graph.sessions.find((s) => s.sessionId === 'nobody-sid');
  assert.equal(bare.spawnedBy, null);
});

test('buildGraph: a legacy pre-migration worker (workflow:{parent}, no issue/phase/startedAt) reports parentSession + null workflow', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'legacy-worker', agent: 'claude', cwd: '/nonexistent/c', intent: 'x', workflow: { parent: 'ORCH1' } },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const node = graph.sessions.find((s) => s.sessionId === 'legacy-worker');
  assert.equal(node.workflow, null, 'a legacy worker marker must not read as its own orchestrator run');
  assert.equal(node.parentSession, 'ORCH1');
});

test('buildGraph: a real orchestrator marker (has issue/phase/startedAt) is untouched by the legacy fallback', async () => {
  const workflow = { issue: 'ENT-9', phase: { label: 'starting', kind: 'active', at: 1 }, startedAt: 1 };
  const mgr = makeDormantManager([
    { sessionId: 'orch', agent: 'claude', cwd: '/nonexistent/c', intent: 'x', workflow },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const node = graph.sessions.find((s) => s.sessionId === 'orch');
  assert.deepEqual(node.workflow, workflow);
  assert.equal(node.parentSession, null);
});

test('buildGraph carries the mapping links onto the board node', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'lnk-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'x', links: [{ type: 'jira', key: 'ENT-1' }] },
    { sessionId: 'nolnk-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'y' },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const node = graph.sessions.find((s) => s.sessionId === 'lnk-sid');
  assert.deepEqual(node.links, [{ type: 'jira', key: 'ENT-1' }]);
  const bare = graph.sessions.find((s) => s.sessionId === 'nolnk-sid');
  assert.deepEqual(bare.links, [], 'an entry with no links defaults to an empty array');
});

// graph.history is deliberately NARROW: one record per archive ever taken, sent to
// every client, so it carries only the six fields public/app.js actually reads.
// Search builds its own archived rows server-side (search/board-rows.js) and never
// reads this — the board-mirroring fields it used to carry (agent/name/intent/
// createdAt/task/worktree/workflow/parentSession/spawnedBy) were dead weight, with
// `intent` alone 1.30MB of a 1.94MB payload on a real 1015-entry board.
function makeArchiveManager(entries) {
  return {
    activeEntries: () => [],
    archivedEntries: () => entries.map((e) => ({ ...e })),
    entryFor: () => null,
    entryByTmux: () => null,
    tmuxOwner: () => null,
    tmuxNameFor: () => null,
    deadTmuxNameFor: () => null,
    isArchived: () => false,
  };
}

test('buildGraph history record carries exactly the seven fields the client reads', async () => {
  const mgr = makeArchiveManager([
    { sessionId: 'arch-sid', agent: 'claude', name: 'Named', intent: 'a very long dispatch intent',
      cwd: '/x', archivedAt: 9, createdAt: 1, model: 'opus', effort: 'high', task: { id: 'T1', name: 'Task' },
      worktree: { path: '/x-worktree-f', branch: 'f' }, parentSession: 'p',
      workflow: { issue: 'ENT-1', phase: { label: 'opened PR' } } },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  assert.deepEqual(
    Object.keys(graph.history[0]).sort(),
    ['archivedAt', 'cwd', 'effort', 'label', 'model', 'sessionId', 'viaTaskArchive'],
    'a field added here is paid for over the whole archive on every send — it needs a consumer in app.js',
  );
  assert.deepEqual(graph.history[0], {
    sessionId: 'arch-sid', label: 'Named', cwd: '/x', archivedAt: 9, model: 'opus', effort: 'high', viaTaskArchive: null,
  });
});

test('buildGraph history record carries effort as null when the entry has none', async () => {
  const mgr = makeArchiveManager([{ sessionId: 'no-eff', agent: 'claude', cwd: '/x', archivedAt: 1 }]);
  const graph = await buildGraph(mgr, async () => ({}));
  assert.equal(graph.history[0].effort, null);
});

test('buildGraph history record carries viaTaskArchive, null when absent', async () => {
  const mgr = makeArchiveManager([
    { sessionId: 'cascaded', agent: 'claude', cwd: '/x', archivedAt: 2, viaTaskArchive: 'T1' },
    { sessionId: 'solo', agent: 'claude', cwd: '/x', archivedAt: 1 },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const byId = Object.fromEntries(graph.history.map((h) => [h.sessionId, h]));
  assert.equal(byId.cascaded.viaTaskArchive, 'T1');
  assert.equal(byId.solo.viaTaskArchive, null);
});

test('buildGraph history keeps an unnamed Codex card from reverting to its full launch prompt', async () => {
  const intent = 'Please investigate all of the inconsistent session naming behavior, including the worktree fallback and the initial prompt fallback, then fix it';
  const mgr = makeArchiveManager([{ sessionId: 'cx-archive', agent: 'codex', cwd: '/nonexistent/project', archivedAt: 1, intent }]);
  const graph = await buildGraph(mgr, async () => ({}));
  assert.ok(graph.history[0].label.length <= 80);
  assert.notEqual(graph.history[0].label, intent);
});

test('buildGraph carries suspendedAt onto the dormant board node', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'susp-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'x', suspendedAt: 1781000000000 },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const node = graph.sessions.find((s) => s.sessionId === 'susp-sid');
  assert.equal(node.suspendedAt, 1781000000000);
});

test('buildGraph: a dormant node without a suspend stamp reports suspendedAt null', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'plain-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'x' },
  ]);
  const graph = await buildGraph(mgr, async () => ({}));
  const node = graph.sessions.find((s) => s.sessionId === 'plain-sid');
  assert.equal(node.suspendedAt, null);
});

test('buildGraph prefers the runtime analyze hook for a devcontainer entry; local falls through to enrich', async () => {
  const fakeRuntimeFor = (id) => id === 'devcontainer'
    ? { analyze: async () => ({ usd: 1.23, tokens: { input: 1, output: 2, cacheWrite: 0, cacheRead: 0 }, subAgents: [], lastActivity: 111, summary: null, lastMessage: null, aiTitle: null }) }
    : {}; // local/absent: no analyze hook
  const mgr = makeDormantManager([
    { sessionId: 'dc-sid', agent: 'claude', runtime: 'devcontainer', cwd: '/nonexistent/c', intent: 'x', liveSessionId: 'L1' },
    { sessionId: 'local-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'y', liveSessionId: 'L2' },
  ]);
  const enrich = async () => ({ usd: 9.99, tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }, subAgents: [] });
  const graph = await buildGraph(mgr, enrich, { runtimeResolver: fakeRuntimeFor });
  const dc = graph.sessions.find((s) => s.sessionId === 'dc-sid');
  const loc = graph.sessions.find((s) => s.sessionId === 'local-sid');
  assert.equal(dc.usd, 1.23);   // devcontainer: from the runtime hook
  assert.equal(loc.usd, 9.99);  // local: falls through to enrich (host)
});

// The chat view needs to tell an api-error needs-you (idle pane, nothing to
// do but send another message) apart from every other needs-you reason (a
// permission prompt, OAuth, a devcontainer failure — all genuinely terminal
// matters). `waitingFor` alone is a free-text string a client would have to
// pattern-match; `waitingReason` is the structured discriminator for that.
//
// Tested directly (not via buildGraph) because both call sites read a real
// running session off readSessions()/~/.claude/sessions — no injection seam —
// so the promotion logic is pulled out into its own exported function purely
// to stay testable.
test('apiErrorPromotion: promotes an idle/unknown status to needs-you, carrying the error text as waitingFor', () => {
  const text = 'API Error: Your computer went to sleep mid-response. The response above may be incomplete.';
  assert.deepEqual(apiErrorPromotion('idle', true, text), {
    status: 'needs-you',
    waitingFor: text,
    waitingReason: 'api-error',
  });
});

test('apiErrorPromotion: a login error is promoted as api-error-blocking', () => {
  assert.deepEqual(apiErrorPromotion('idle', true, 'Login expired · Please run /login'), {
    status: 'needs-you',
    waitingFor: 'Login expired · Please run /login',
    waitingReason: 'api-error-blocking',
  });
});

test('apiErrorPromotion: an error with no text is blocking, under a generic waitingFor', () => {
  assert.deepEqual(apiErrorPromotion('unknown', true), {
    status: 'needs-you',
    waitingFor: 'API error',
    waitingReason: 'api-error-blocking',
  });
});

// Claude Code's own wording for each error, copied from its bundle and from real
// transcripts. Transient ones are worth retrying once the machine is awake and
// online again; everything else needs a person (or a different prompt).
const TRANSIENT_API_ERROR_TEXTS = [
  'API Error: The response stopped arriving. The response above may be incomplete.',
  'API Error: Server error mid-response. The response above may be incomplete.',
  'API Error: Part of the response never arrived. The response above may be incomplete.',
  'API Error: The response stream was malformed. The response above may be incomplete.',
  'API Error: Your computer went to sleep mid-response. The response above may be incomplete.',
  'API Error: Connection lost mid-response. The response above may be incomplete.',
  'API Error: Connection closed mid-response. The response above may be incomplete.',
  'API Error: The response stalled before a response was produced. Try again.',
  'API Error: Part of the response never arrived and no response was produced. Try again.',
  'API Error: The response stream was malformed and no response was produced. Try again.',
  'API Error: Your computer went to sleep before a response was produced. Try again.',
  'API Error: Connection lost before a response was produced. Try again.',
  "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)",
  'API Error: Request timed out.',
  'API Error: Repeated 529 Overloaded errors',
  'API Error: Connection error.',
  'API Error: Connection lost while your computer was asleep',
  'Your computer went to sleep or its clock changed while connecting.',
];

const BLOCKING_API_ERROR_TEXTS = [
  'Login expired · Please run /login',
  'API Error: 401 Invalid API key · Please run /login',
  'Credit balance is too low',
  "You've hit your usage limit · resets 3pm",
  'Prompt is too long',
  'API Error: 400 orphaned tool_result in conversation history.',
  'API Error: 400 duplicate tool_use ID in conversation history.',
  'API Error: 400 due to tool use concurrency issues. Run /rewind to recover the conversation.',
  'API Error: Something nobody has seen before',
];

test('apiErrorReason: each transient message is api-error', () => {
  for (const text of TRANSIENT_API_ERROR_TEXTS) assert.equal(apiErrorReason(text), 'api-error', text);
});

test('apiErrorReason: login, auth, credit, usage-limit, prompt-too-long, 400 and unknown errors are api-error-blocking', () => {
  for (const text of BLOCKING_API_ERROR_TEXTS) assert.equal(apiErrorReason(text), 'api-error-blocking', text);
  assert.equal(apiErrorReason(null), 'api-error-blocking');
});

test('apiErrorPromotion: no-op when there is no apiError', () => {
  assert.equal(apiErrorPromotion('idle', false), null);
});

test('apiErrorPromotion: no-op when the file/pane already explains the state (working or needs-you)', () => {
  assert.equal(apiErrorPromotion('working', true), null);
  assert.equal(apiErrorPromotion('needs-you', true), null);
});

test('buildGraph carries runtime onto the board node (devcontainer set, local null)', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'dc-sid', agent: 'claude', runtime: 'devcontainer', cwd: '/nonexistent/c', intent: 'x' },
    { sessionId: 'local-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'y' },
  ]);
  // Stub resolver → no runtime.analyze → no docker subprocess; the runtime FIELD is
  // carried independently of enrichment.
  const graph = await buildGraph(mgr, async () => ({}), { runtimeResolver: () => ({}) });
  assert.equal(graph.sessions.find((s) => s.sessionId === 'dc-sid').runtime, 'devcontainer');
  assert.equal(graph.sessions.find((s) => s.sessionId === 'local-sid').runtime, null);
});

// The DEFAULT resolver, not a stub: a card launched on an extension's runtime
// outlives that extension being disabled or uninstalled, and the tick must still
// draw it (as a host session) rather than throw `unknown runtime` out of buildGraph.
test('buildGraph still builds a row for a card whose extension runtime is not registered', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'cloud-sid', agent: 'claude', runtime: 'cloud', runtimeExt: 'cloud', cwd: '/nonexistent/c', intent: 'x' },
  ]);
  const graph = await buildGraph(mgr, async () => ({ usd: 0.5, tokens: { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 }, subAgents: [] }));
  const node = graph.sessions.find((s) => s.sessionId === 'cloud-sid');
  assert.ok(node);
  assert.equal(node.runtime, 'cloud');
  assert.equal(resolveRuntimeForGraph('cloud').id, 'local');
});

// The DISCOVERED live-tmux loop (a Resume-fork-style node synthesized from an owned
// tmux with no live session file under its owner id) is where a devcontainer's
// bring-up/failure hint (C1's classify().waitingFor) must land — that loop has no
// dormant-manager fixture yet, so it's built here directly with `discover`/`capture`
// injected (mirroring the `runtimeResolver` seam already used above).
function makeDiscoveredManager(entry, tmuxName) {
  return {
    activeEntries: () => [],
    archivedEntries: () => [],
    entryFor: (id) => (id === entry.sessionId ? entry : undefined),
    entryByTmux: (t) => (t === tmuxName ? entry : null),
    tmuxOwner: () => null,
    tmuxNameFor: () => null,
    deadTmuxNameFor: () => null,
    isArchived: () => false,
    scanSockets: () => [''],
    socketOf: () => '',
  };
}

test('buildGraph carries transcript availability from a discovered session enrichment', async () => {
  const entry = { sessionId: 'codex-sid', agent: 'codex', liveSessionId: 'L1' };
  const mgr = makeDiscoveredManager(entry, 'cx_s1');
  const discover = async () => [{ tmuxName: 'cx_s1', claudePid: 4242, agent: 'codex', command: 'codex' }];
  const runtimeResolver = () => ({ analyze: async () => ({ hasTranscript: true, lastActivity: null }) });

  const graph = await buildGraph(mgr, async () => ({}), { discover, runtimeResolver, capture: async () => '' });

  assert.equal(graph.sessions.find((s) => s.sessionId === entry.sessionId).hasTranscript, true);
});

test('buildGraph: live Codex self-update status reaches the board with its restart reason', async () => {
  const entry = { sessionId: 'codex-update', agent: 'codex', liveSessionId: 'L1' };
  const mgr = makeDiscoveredManager(entry, 'cx_update');
  const discover = async () => [{ tmuxName: 'cx_update', claudePid: 4242, agent: 'codex', command: 'codex' }];
  const runtimeResolver = () => ({ analyze: async () => ({}) });
  for (const [pane, expected] of [
    ['Updating Codex via `brew upgrade --cask codex`...\n==> Upgrading codex', 'working'],
    ['🎉 Update ran successfully! Please restart Codex.', 'needs-you'],
  ]) {
    const graph = await buildGraph(mgr, async () => ({}), { discover, runtimeResolver, capture: async () => pane });
    const node = graph.sessions.find((s) => s.sessionId === entry.sessionId);
    assert.equal(node.status, expected);
    assert.equal(node.managed, true);
    if (expected === 'needs-you') assert.match(node.waitingFor, /restart Codex/i);
  }
});

test('buildGraph: a Codex approval prompt is needs-you with waitingReason permission', async () => {
  const entry = { sessionId: 'codex-approval', agent: 'codex', liveSessionId: 'L1' };
  const mgr = makeDiscoveredManager(entry, 'cx_approval');
  const discover = async () => [{ tmuxName: 'cx_approval', claudePid: 4243, agent: 'codex', command: 'codex' }];
  const runtimeResolver = () => ({ analyze: async () => ({}) });
  const approval = fs.readFileSync(new URL('./fixtures/codex-approval/command.txt', import.meta.url), 'utf8');
  let graph = await buildGraph(mgr, async () => ({}), { discover, runtimeResolver, capture: async () => approval });
  let node = graph.sessions.find((s) => s.sessionId === entry.sessionId);
  assert.equal(node.status, 'needs-you');
  assert.equal(node.waitingFor, 'Codex is asking for approval');
  assert.equal(node.waitingReason, 'permission');

  graph = await buildGraph(mgr, async () => ({}), { discover, runtimeResolver, capture: async () => '• Working (3s • esc to interrupt)' });
  node = graph.sessions.find((s) => s.sessionId === entry.sessionId);
  assert.equal(node.status, 'working');
  assert.equal(node.waitingReason, null);
});

test('buildGraph: confirmed Codex update exit wins over discovery and preserves Resume, output and mail', async () => {
  const mgr = new SessionManager();
  const sid = 'codex-update-exit';
  const entry = { tmux: 'cx_update_exit', agent: 'codex', liveSessionId: 'L1', socket: 'update-test', relaunchedAt: 1791451076706 };
  mgr.map.set(sid, entry);
  mgr.scanSockets = () => ['update-test'];
  mgr._tmux = async () => ({ stdout: 'cx_update_exit\x1f1\x1f0\x1f1791451142\n' });
  await mgr.refreshAlive();
  assert.deepEqual(await mgr.reconcileExitedSessions(), []);
  const exitOutput = '🎉 Update ran successfully! Please restart Codex.\nPane is dead (status 0, Thu Oct 8 10:19:02 2026)';
  const discover = async () => [{ tmuxName: entry.tmux, socket: entry.socket, claudePid: 4242, agent: 'codex', command: 'codex' }];
  const runtimeResolver = () => ({ readLive: async () => ({ liveSid: 'L1', status: 'working' }), analyze: async () => ({}) });
  const mail = { unread: 6, undeliverable: 0 };
  const graph = await buildGraph(mgr, async () => ({}), {
    discover, runtimeResolver,
    capture: async (name, lines, socket) => {
      assert.equal(name, entry.tmux);
      assert.equal(socket, entry.socket);
      return exitOutput;
    },
    mailStore: { unreadInfo: (id) => { assert.equal(id, sid); return mail; } },
  });
  assert.equal(graph.sessions.length, 1);
  const node = graph.sessions[0];
  assert.equal(node.managed, false);
  assert.equal(node.dormant, true);
  assert.equal(node.tmux, null);
  assert.equal(node.exitOutput, exitOutput);
  assert.deepEqual(node.mail, mail);
  assert.equal(workerStatusWord(node, { justFinished: new Set() }), 'resume');
});

function mockHookSession(t, session) {
  const hookPath = path.join(HOOK_SESSIONS_DIR, 'frozen-update-test.json');
  const readdir = fs.readdirSync;
  const readFile = fs.readFileSync;
  t.mock.method(fs, 'readdirSync', (dir, ...args) => dir === HOOK_SESSIONS_DIR
    ? ['frozen-update-test.json'] : readdir(dir, ...args));
  t.mock.method(fs, 'readFileSync', (file, ...args) => file === hookPath
    ? JSON.stringify(session) : readFile(file, ...args));
}

test('buildGraph: a frozen busy session file cannot override a confirmed dead pane', async (t) => {
  const entry = { sessionId: 'frozen-update', agent: 'codex', tmux: 'cx_frozen' };
  const mgr = makeDormantManager([entry]);
  mgr.deadTmuxNameFor = (id) => id === entry.sessionId ? entry.tmux : null;
  mockHookSession(t, { sessionId: entry.sessionId, pid: process.pid, status: 'busy' });
  const exitOutput = '🎉 Update ran successfully! Please restart Codex.';
  const graph = await buildGraph(mgr, async () => ({}), {
    discover: async () => [], runtimeResolver: () => ({ analyze: async () => ({}) }),
    capture: async () => exitOutput,
  });
  assert.equal(graph.sessions.length, 1);
  const node = graph.sessions[0];
  assert.equal(node.managed, false);
  assert.equal(node.dormant, true);
  assert.equal(node.status, 'idle');
  assert.equal(node.exitOutput, exitOutput);
  assert.equal(workerStatusWord(node, { justFinished: new Set() }), 'resume');
});

for (const [label, discoveredTmux, live] of [
  ['separately confirmed live pane', 'cc_running', true],
  ['dead recorded pane still discovered', 'cc_dead', false],
]) {
  test(`buildGraph: ${label} takes its actual liveness from the snapshot`, async (t) => {
    const entry = { sessionId: 'drifted-home', agent: 'claude', tmux: 'cc_dead' };
    const mgr = makeDormantManager([entry]);
    mgr.deadTmuxNameFor = (id) => id === entry.sessionId ? entry.tmux : null;
    mgr.alive = new Set(live ? [discoveredTmux] : []);
    mockHookSession(t, { sessionId: entry.sessionId, pid: process.pid, status: 'busy' });
    const graph = await buildGraph(mgr, async () => ({}), {
      discover: async () => [{ tmuxName: discoveredTmux, claudePid: process.pid, agent: 'claude' }],
      capture: async () => '• Working (1s · esc to interrupt)',
    });
    assert.equal(graph.sessions.length, 1);
    const node = graph.sessions[0];
    assert.equal(node.managed, live);
    assert.equal(node.tmux, live ? 'cc_running' : null);
    assert.equal(node.status, live ? 'working' : 'idle');
  });
}

test('buildGraph ignores a Codex pane title made from the truncated worktree name', async () => {
  const entry = { sessionId: 'cx1', agent: 'codex', cwd: '/nonexistent/agent-wrangler-worktree-codex-session-names', intent: 'Why are Codex session names sometimes the full initial prompt?', liveSessionId: 'L1' };
  const mgr = makeDiscoveredManager(entry, 'cx_1234');
  const discover = async () => [{ tmuxName: 'cx_1234', socket: '', claudePid: 4242, agent: 'codex', cwd: entry.cwd, command: 'codex', paneTitle: '⠏ agent-wrangler-worktr...' }];
  const runtimeResolver = () => ({ readLive: async () => null, analyze: async () => ({ summary: 'Fix Codex session names' }) });
  const graph = await buildGraph(mgr, async () => ({}), { runtimeResolver, discover, capture: async () => '' });
  assert.equal(graph.sessions.find((s) => s.sessionId === 'cx1').label, 'Fix Codex session names');
});

test('buildGraph: a discovered devcontainer session in bring-up reads working with a starting-container hint', async () => {
  const entry = { sessionId: 'dc1', agent: 'claude', runtime: 'devcontainer', cwd: '/nonexistent/repo', liveSessionId: 'L1' };
  const mgr = makeDiscoveredManager(entry, 'cc_dc1');
  const discover = async () => [{ tmuxName: 'cc_dc1', socket: '', claudePid: 4242, agent: 'claude', cwd: '/nonexistent/repo', command: 'devcontainer exec ... claude', paneTitle: '' }];
  const capture = async () => 'Resolving Feature dependencies...\nRunning the postCreateCommand from devcontainer.json...\nnpm install';
  const runtimeResolver = (rt) => (rt === 'devcontainer' ? { readLive: async () => null, analyze: async () => null } : {});
  const graph = await buildGraph(mgr, async () => ({}), { runtimeResolver, discover, capture });
  const node = graph.sessions.find((s) => s.sessionId === 'dc1');
  assert.ok(node, 'discovered devcontainer node present');
  assert.equal(node.status, 'working');
  assert.equal(node.waitingFor, 'starting container');
});

// Regression: a normal working pane (no bring-up markers) on the SAME discovered/
// devcontainer path must NOT get a waitingFor hint — proving the card's new `▸` line
// (added for `working` in cards.js) stays silent for an ordinary busy session.
test('buildGraph: a discovered devcontainer session with a normal working pane has no waitingFor hint', async () => {
  const entry = { sessionId: 'dc2', agent: 'claude', runtime: 'devcontainer', cwd: '/nonexistent/repo', liveSessionId: 'L2' };
  const mgr = makeDiscoveredManager(entry, 'cc_dc2');
  const discover = async () => [{ tmuxName: 'cc_dc2', socket: '', claudePid: 5252, agent: 'claude', cwd: '/nonexistent/repo', command: 'devcontainer exec ... claude', paneTitle: '' }];
  const capture = async () => 'Some tool output...\nesc to interrupt';
  const runtimeResolver = (rt) => (rt === 'devcontainer' ? { readLive: async () => null, analyze: async () => null } : {});
  const graph = await buildGraph(mgr, async () => ({}), { runtimeResolver, discover, capture });
  const node = graph.sessions.find((s) => s.sessionId === 'dc2');
  assert.ok(node, 'discovered devcontainer node present');
  assert.equal(node.status, 'working');
  assert.equal(node.waitingFor, null);
});

// Same discriminator, on the discovered-live-tmux path (the other of the two
// near-identical apiErrorNeedsYou sites in state-reader.js).
test('buildGraph: an apiError from a discovered live session carries a structured waitingReason', async () => {
  const entry = { sessionId: 'err-disc', agent: 'claude', cwd: '/nonexistent/repo', liveSessionId: 'L1' };
  const mgr = makeDiscoveredManager(entry, 'cc_errdisc');
  const discover = async () => [{ tmuxName: 'cc_errdisc', socket: '', claudePid: 9999, agent: 'claude', cwd: '/nonexistent/repo', command: 'claude', paneTitle: '' }];
  const capture = async () => 'nothing interesting here';
  const text = 'API Error: Your computer went to sleep mid-response. The response above may be incomplete.';
  const runtimeResolver = () => ({ readLive: async () => null, analyze: async () => ({ apiError: true, apiErrorText: text }) });
  const graph = await buildGraph(mgr, async () => ({}), { runtimeResolver, discover, capture });
  const node = graph.sessions.find((s) => s.sessionId === 'err-disc');
  assert.ok(node, 'discovered node present');
  assert.equal(node.status, 'needs-you');
  assert.equal(node.waitingFor, text);
  assert.equal(node.waitingReason, 'api-error');
});

test('buildGraph: a login api-error from a discovered live session is api-error-blocking', async () => {
  const entry = { sessionId: 'err-login', agent: 'claude', cwd: '/nonexistent/repo', liveSessionId: 'L1' };
  const mgr = makeDiscoveredManager(entry, 'cc_errlogin');
  const discover = async () => [{ tmuxName: 'cc_errlogin', socket: '', claudePid: 9999, agent: 'claude', cwd: '/nonexistent/repo', command: 'claude', paneTitle: '' }];
  const capture = async () => 'nothing interesting here';
  const runtimeResolver = () => ({ readLive: async () => null, analyze: async () => ({ apiError: true, apiErrorText: 'Login expired · Please run /login' }) });
  const graph = await buildGraph(mgr, async () => ({}), { runtimeResolver, discover, capture });
  const node = graph.sessions.find((s) => s.sessionId === 'err-login');
  assert.equal(node.status, 'needs-you');
  assert.equal(node.waitingFor, 'Login expired · Please run /login');
  assert.equal(node.waitingReason, 'api-error-blocking');
});

// `/clear` starts a fresh conversation (new id, new transcript) inside the same pane,
// so the pane's session file is the ONLY place that swap shows up. buildGraph already
// enriches from the live id it finds there; it must also hand it to the session manager
// or the entry keeps pointing at the abandoned conversation (stale label once dormant,
// and Resume brings the abandoned one back).
test('buildGraph writes back a live session id that changed under us (a /clear)', async () => {
  const entry = { sessionId: 'clr1', agent: 'claude', cwd: '/nonexistent/repo', intent: 'the original ask', liveSessionId: 'L1' };
  const mgr = makeDiscoveredManager(entry, 'cc_clr1');
  const noted = [];
  mgr.noteLiveSessionId = async (...args) => { noted.push(args); };
  const discover = async () => [{ tmuxName: 'cc_clr1', socket: '', claudePid: 7171, agent: 'claude', cwd: '/nonexistent/repo', command: 'claude --session-id L1', paneTitle: '' }];
  const runtimeResolver = () => ({ readLive: async () => ({ liveSid: 'L2', status: 'idle', rawStatus: 'idle', name: null, waitingFor: null }) });
  await buildGraph(mgr, async () => ({}), { runtimeResolver, discover, capture: async () => '' });
  assert.deepEqual(noted, [['clr1', 'L2']], 'the card id and the conversation actually running');
});

// Claude's 'shell' status means "a Bash tool is tracked as live" — it can't
// distinguish a still-blocking foreground command from a detached
// run_in_background job the turn has already ended on. A still-blocking
// command keeps "esc to interrupt" in the pane, so 'shell' + that pane text
// must stay 'working' (the mid-command guard the raw status exists to serve).
test('buildGraph: raw shell status + a pane still showing "esc to interrupt" stays working', async () => {
  const entry = { sessionId: 'sh1', agent: 'claude', cwd: '/nonexistent/repo', liveSessionId: 'L1' };
  const mgr = makeDiscoveredManager(entry, 'cc_sh1');
  const discover = async () => [{ tmuxName: 'cc_sh1', socket: '', claudePid: 6161, agent: 'claude', cwd: '/nonexistent/repo', command: 'claude --resume L1', paneTitle: '' }];
  const capture = async () => 'Running a long build...\nesc to interrupt';
  const runtimeResolver = () => ({ readLive: async () => ({ liveSid: 'L1', status: 'working', rawStatus: 'shell', name: null, waitingFor: null }) });
  const graph = await buildGraph(mgr, async () => ({}), { runtimeResolver, discover, capture });
  const node = graph.sessions.find((s) => s.sessionId === 'sh1');
  assert.ok(node, 'synthesized node present');
  assert.equal(node.status, 'working');
});

// The other half of the same guard: once the pane's own idle prompt shows (the
// turn has genuinely ended) with the background-shell footer still present, the
// stale 'shell' status must not pin the card at "busy" forever — it should read
// idle, with hasBackgroundShell true so displayStatus() (public/util.js) folds
// it into the 'job' state.
test('buildGraph: raw shell status + an idle pane with the shell footer reads idle, with hasBackgroundShell true', async () => {
  const entry = { sessionId: 'sh2', agent: 'claude', cwd: '/nonexistent/repo', liveSessionId: 'L2' };
  const mgr = makeDiscoveredManager(entry, 'cc_sh2');
  const discover = async () => [{ tmuxName: 'cc_sh2', socket: '', claudePid: 6262, agent: 'claude', cwd: '/nonexistent/repo', command: 'claude --resume L2', paneTitle: '' }];
  const capture = async () => 'Started — sleep 1800 is running in the background.\n❯ \n⏵⏵ auto mode on · 1 shell · ← 2 agents';
  const runtimeResolver = () => ({ readLive: async () => ({ liveSid: 'L2', status: 'working', rawStatus: 'shell', name: null, waitingFor: null }) });
  const graph = await buildGraph(mgr, async () => ({}), { runtimeResolver, discover, capture });
  const node = graph.sessions.find((s) => s.sessionId === 'sh2');
  assert.ok(node, 'synthesized node present');
  assert.equal(node.status, 'idle');
  assert.equal(node.hasBackgroundShell, true);
});

// C3: a COLD devcontainer dispatch spends 1-2min in `devcontainer up` +
// postCreateCommand before `claude` starts. During that window the pane has no
// `claude` token for discoverClaudeSessions to match, so `discover` legitimately
// returns [] even though the owned tmux is alive. Without synthesis this entry
// would fall through to the dormant loop below (a "Resume" card) despite a live,
// building container. buildGraph must detect this by tmux LIVENESS
// (sessionManager.tmuxNameFor) and synthesize a discovered record so it's picked
// up by the same discovered-loop path as a resume-fork/bring-up node above.
// agy under a custom status line draws no busy footer, so between spinner
// frames the pane shows only the prompt box: the turn its hooks recorded
// (agy-hook.js) decides, and a permission dialog still reads off the pane.
test('buildGraph: an agy card takes working/idle from its recorded turn and needs-you from the pane', async () => {
  const conversation = '0c0cd5a7-f7aa-4713-9aca-ff89cba0cfb5';
  const card = `ag-${process.pid}`;
  const entry = { sessionId: card, agent: 'agy', cwd: '/nonexistent/repo', liveSessionId: conversation, tmux: 'ag_graph1' };
  const mgr = {
    activeEntries: () => [entry],
    archivedEntries: () => [],
    entryFor: (id) => (id === card ? entry : undefined),
    entryByTmux: (t) => (t === 'ag_graph1' ? entry : null),
    tmuxNameFor: (id) => (id === card ? 'ag_graph1' : null),
    tmuxOwner: () => null, deadTmuxNameFor: () => null,
    isArchived: () => false, scanSockets: () => [''], socketOf: () => '',
  };
  const fixture = (name) => fs.readFileSync(new URL(`./fixtures/agy-pane/${name}.txt`, import.meta.url), 'utf8');
  const discover = async () => [{ tmuxName: 'ag_graph1', claudePid: process.pid, agent: 'agy' }];
  const statusOf = async (paneName) => {
    const graph = await buildGraph(mgr, async () => ({}), { runtimeResolver: () => ({}), discover, capture: async () => fixture(paneName) });
    return graph.sessions.find((s) => s.sessionId === card);
  };
  const turn = (state, at = Date.now()) => {
    fs.mkdirSync(path.join(AGY_IDS_DIR, 'turns'), { recursive: true });
    fs.writeFileSync(path.join(AGY_IDS_DIR, 'turns', `${card}.json`), JSON.stringify({ conversationId: conversation, state, at }));
  };
  fs.mkdirSync(AGY_IDS_DIR, { recursive: true });
  fs.writeFileSync(path.join(AGY_IDS_DIR, `${card}.json`), JSON.stringify({ conversationId: conversation, at: Date.now() }));
  assert.equal((await statusOf('statusline-idle')).status, 'idle', 'nothing recorded yet: the pane alone');
  assert.equal((await statusOf('statusline-idle')).rawStatus, null, 'a scraped status the board debounces');
  turn('working');
  const working = await statusOf('statusline-idle');
  assert.equal(working.status, 'working');
  assert.equal(working.rawStatus, 'working', 'a recorded turn is taken as it comes, so working → idle reads as finished at once');
  const asking = await statusOf('statusline-permission');
  assert.equal(asking.status, 'needs-you');
  assert.equal(asking.waitingFor, 'Requesting permission');
  // A minute into a tool phase with no hook since, the turn still runs.
  turn('working', Date.now() - 60_000);
  assert.equal((await statusOf('statusline-idle')).status, 'working');
  // What ends a running turn without a Stop reads idle as the pane's word
  // alone, which the board debounces: an Esc's mark on the pane, a last step the
  // conversation's database wrote since that was cut short, and a turn nothing
  // has moved for TURN_STALE_MS.
  const ended = async (paneName) => {
    const s = await statusOf(paneName);
    assert.deepEqual([s.status, s.rawStatus], ['idle', null], paneName);
  };
  await ended('statusline-esc-command');
  const dbFile = path.join(AGY_DIR, 'conversations', `${conversation}.db`);
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  const db = new DatabaseSync(dbFile);
  db.exec('create table steps (idx integer primary key, step_type integer, status integer, step_payload blob)');
  db.prepare('insert into steps (idx, step_type, status) values (0, 132, 6)').run();
  db.close();
  await ended('statusline-idle');
  fs.rmSync(dbFile);
  turn('working', Date.now() - TURN_STALE_MS);
  await ended('statusline-idle');
  turn('idle');
  const idle = await statusOf('statusline-idle');
  assert.equal(idle.status, 'idle');
  assert.equal(idle.rawStatus, 'idle');
});

test('buildGraph: a live-but-UNdiscovered devcontainer tmux is synthesized into a working bring-up node', async () => {
  const entry = { sessionId: 'bu1', agent: 'claude', runtime: 'devcontainer', cwd: '/nonexistent/repo', liveSessionId: 'L1', tmux: 'cc_bu1' };
  const mgr = {
    activeEntries: () => [entry],
    archivedEntries: () => [],
    entryFor: (id) => (id === 'bu1' ? entry : undefined),
    entryByTmux: (t) => (t === 'cc_bu1' ? entry : null),
    tmuxNameFor: (id) => (id === 'bu1' ? 'cc_bu1' : null),   // alive owned tmux
    tmuxOwner: () => null, deadTmuxNameFor: () => null,
    isArchived: () => false, scanSockets: () => [''], socketOf: () => '',
  };
  const discover = async () => [];                            // NOT discovered as an agent
  const capture = async () => 'Resolving Feature dependencies...\nRunning the postCreateCommand from devcontainer.json...\nnpm install';
  const runtimeResolver = (rt) => (rt === 'devcontainer' ? { readLive: async () => null, analyze: async () => null } : {});
  const graph = await buildGraph(mgr, async () => ({}), { runtimeResolver, discover, capture });
  const node = graph.sessions.find((s) => s.sessionId === 'bu1');
  assert.ok(node, 'synthesized bring-up node present');
  assert.equal(node.managed, true);
  assert.equal(node.status, 'working');
  assert.equal(node.waitingFor, 'starting container');
  assert.equal(node.tmux, 'cc_bu1');
});

// An extension `buildLaunch` runtime's pane never runs a discoverable `claude`
// (the cloud runtime's pane holds on a sleep after the create client exits), so
// it takes the same liveness fallback — a live card, not a refused Resume.
test('buildGraph: a live-but-UNdiscovered buildLaunch-runtime tmux is synthesized into a live node', async () => {
  const entry = { sessionId: 'cl1', agent: 'claude', runtime: 'cloud', cwd: '/nonexistent/repo', tmux: 'cc_cl1' };
  const mgr = {
    activeEntries: () => [entry],
    archivedEntries: () => [],
    entryFor: (id) => (id === 'cl1' ? entry : undefined),
    entryByTmux: (t) => (t === 'cc_cl1' ? entry : null),
    tmuxNameFor: (id) => (id === 'cl1' ? 'cc_cl1' : null),
    tmuxOwner: () => null, deadTmuxNameFor: () => null,
    isArchived: () => false, scanSockets: () => [''], socketOf: () => '',
  };
  const discover = async () => [];
  const capture = async () => 'Cloud session handed off. This pane only holds the card; archive the card to close it.';
  const cloud = { id: 'cloud', resumable: false, buildLaunch: async () => 'x', analyze: async () => ({ usd: null, subAgentUsd: 0, advisorUsd: 0, tokens: null, subAgents: [] }) };
  const runtimeResolver = (rt) => (rt === 'cloud' ? cloud : {});
  const graph = await buildGraph(mgr, async () => ({}), { runtimeResolver, discover, capture });
  const node = graph.sessions.find((s) => s.sessionId === 'cl1');
  assert.ok(node, 'synthesized node present');
  assert.equal(node.managed, true);
  assert.equal(node.tmux, 'cc_cl1');
});

// A `wrapLaunch` runtime whose pane runs a wrapper (`sbx exec … sh -lc '<agent>'`)
// hides the agent from discovery too. `liveByTmux: true` opts it into the same
// fallback; without the flag the same card stays dormant.
const sandboxGraph = async (rt) => {
  const entry = { sessionId: 'sb1', agent: 'claude', runtime: 'sbx', cwd: '/nonexistent/repo', liveSessionId: 'L9', tmux: 'cc_sb1' };
  const mgr = {
    activeEntries: () => [entry],
    archivedEntries: () => [],
    entryFor: (id) => (id === 'sb1' ? entry : undefined),
    entryByTmux: (t) => (t === 'cc_sb1' ? entry : null),
    tmuxNameFor: (id) => (id === 'sb1' ? 'cc_sb1' : null),
    tmuxOwner: () => null, deadTmuxNameFor: () => null,
    isArchived: () => false, scanSockets: () => [''], socketOf: () => '',
  };
  const runtimeResolver = (id) => (id === 'sbx' ? rt : {});
  const graph = await buildGraph(mgr, async () => ({}), { runtimeResolver, discover: async () => [], capture: async () => '' });
  return graph.sessions.find((s) => s.sessionId === 'sb1');
};

test('buildGraph: a live-but-UNdiscovered wrapLaunch runtime with liveByTmux reads live', async () => {
  const node = await sandboxGraph({ id: 'sbx', wrapLaunch: async ({ inner }) => inner, liveByTmux: true });
  assert.ok(node, 'node present');
  assert.equal(node.managed, true);
  assert.equal(node.tmux, 'cc_sb1');
});

test('buildGraph: the same wrapLaunch runtime WITHOUT liveByTmux reads dormant', async () => {
  const node = await sandboxGraph({ id: 'sbx', wrapLaunch: async ({ inner }) => inner });
  assert.ok(node, 'node present');
  assert.equal(node.managed, false);
});

// Negative: the fallback is scoped to a devcontainer entry with a genuinely
// alive tmux. A devcontainer entry whose `tmuxNameFor` returns null (no tmux, or
// a dead one) must NOT be synthesized — it stays on the ordinary dormant path
// (managed: false, offering Resume), same as before this fix existed.
test('buildGraph: a devcontainer entry with no alive tmux is NOT synthesized (stays dormant)', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'bu2', agent: 'claude', runtime: 'devcontainer', cwd: '/nonexistent/repo', liveSessionId: 'L2' },
  ]);
  const discover = async () => [];
  const graph = await buildGraph(mgr, async () => ({}), { discover });
  const node = graph.sessions.find((s) => s.sessionId === 'bu2');
  assert.ok(node, 'dormant node present');
  assert.equal(node.managed, false);
});

// Scope guard (the binding constraint): the synthesis MUST fire only for a
// devcontainer runtime — a LOCAL/host session's pane IS `claude`, so it's always
// discovered normally and must never be synthesized off tmux liveness alone.
// Mirrors the positive bring-up test verbatim but with a local entry (no
// `runtime` field) that has a live tmux + empty discover(): without the
// `if (entry.runtime !== 'devcontainer') continue;` guard this WOULD be
// synthesized into a managed working "starting container" node, so this test is
// non-vacuous — it asserts the local entry instead falls to the dormant loop.
test('buildGraph: a live-but-UNdiscovered LOCAL tmux is NOT synthesized (runtime scope guard)', async () => {
  const entry = { sessionId: 'loc1', agent: 'claude', cwd: '/nonexistent/repo', liveSessionId: 'L3', tmux: 'cc_loc1' };
  const mgr = {
    activeEntries: () => [entry],
    archivedEntries: () => [],
    entryFor: (id) => (id === 'loc1' ? entry : undefined),
    entryByTmux: (t) => (t === 'cc_loc1' ? entry : null),
    tmuxNameFor: (id) => (id === 'loc1' ? 'cc_loc1' : null),   // alive owned tmux
    tmuxOwner: () => null, deadTmuxNameFor: () => null,
    isArchived: () => false, scanSockets: () => [''], socketOf: () => '',
  };
  const discover = async () => [];                             // NOT discovered as an agent
  const capture = async () => 'Resolving Feature dependencies...\nRunning the postCreateCommand from devcontainer.json...\nnpm install';
  const runtimeResolver = () => ({});
  const graph = await buildGraph(mgr, async () => ({}), { runtimeResolver, discover, capture });
  const node = graph.sessions.find((s) => s.sessionId === 'loc1');
  assert.ok(node, 'dormant node present');
  assert.equal(node.managed, false);
  assert.notEqual(node.waitingFor, 'starting container');
});

// The synthesized-tmux branch (a Resume fork with no live per-pid session file
// of its own) has its OWN copy of the autoCompactTokens/modelContextWindow
// wiring, separate from both the primary live branch and the dormant branch
// above — this exercises it directly rather than trusting the three copies
// stay in sync by inspection alone.
test('buildGraph (synthesized/discovered branch): carries autoCompactTokens and infers modelContextWindow, same as the dormant branch', async () => {
  const entry = { sessionId: 'ctxdisc', agent: 'claude', cwd: '/nonexistent/repo', liveSessionId: 'L1', model: 'sonnet[1m]', effort: 'low', autoCompactTokens: 500000 };
  const mgr = makeDiscoveredManager(entry, 'cc_ctxdisc');
  const discover = async () => [{ tmuxName: 'cc_ctxdisc', socket: '', claudePid: 8181, agent: 'claude', cwd: '/nonexistent/repo', command: 'claude --resume L1', paneTitle: '' }];
  const capture = async () => '';
  const runtimeResolver = () => ({ readLive: async () => null });
  const enrich = async () => ({ currentModel: 'claude-sonnet-4-5-20250929' });
  const graph = await buildGraph(mgr, enrich, { runtimeResolver, discover, capture });
  const node = graph.sessions.find((s) => s.sessionId === 'ctxdisc');
  assert.ok(node, 'synthesized node present');
  assert.equal(node.autoCompactTokens, 500000);
  assert.equal(node.effort, 'low');
  // Also doubles as an integration check for the launch-model-disambiguates-
  // the-transcript-prefix fix: sonnet and sonnet[1m] share "claude-sonnet-".
  assert.equal(node.modelContextWindow, 1_000_000);
});

// A session-manager stub whose only owned tmux is `cc_lead`, mapped to the lead
// card `lead-card` (live id `lead-live`). Real ~/.claude/sessions files are read
// by buildGraph but never match this stub's ids, so they don't create nodes.
function makeTeamManager() {
  const lead = { sessionId: 'lead-card', agent: 'claude', liveSessionId: 'lead-live', cwd: '/nonexistent/c', name: 'Lead task' };
  return {
    scanSockets: () => [''],
    isArchived: () => false,
    entryFor: () => undefined,
    tmuxOwner: () => null,
    tmuxNameFor: () => null,
    deadTmuxNameFor: () => null,
    socketOf: () => '',
    isResuming: () => false,
    entryByTmux: (name) => (name === 'cc_lead' ? { ...lead } : null),
    activeEntries: () => [],
    archivedEntries: () => [],
  };
}

const leadPane = {
  tmuxName: 'cc_lead', socket: '', claudePid: 990001, agent: 'claude', cwd: '/nonexistent/c',
  command: 'claude --resume lead-live --permission-mode auto', paneId: '%990', windowIndex: '0', paneTitle: '✳ Lead task',
};
const teammatePane = {
  tmuxName: 'cc_lead', socket: '', claudePid: 990002, agent: 'claude', cwd: '/nonexistent/c',
  command: 'claude --agent-name worker-arm --team-name T --parent-session-id lead-live --agent-type general-purpose --agent-color blue',
  paneId: '%991', windowIndex: '0', paneTitle: '⠂ general-purpose',
};

test('buildGraph folds an agent-team member pane into the lead node (no phantom duplicate card)', async () => {
  const mgr = makeTeamManager();
  const graph = await buildGraph(mgr, async () => ({}), { discover: async () => [leadPane, teammatePane] });
  const leadNodes = graph.sessions.filter((s) => s.sessionId === 'lead-card');
  assert.equal(leadNodes.length, 1, 'exactly one node for the lead card');
  assert.equal(graph.sessions.some((s) => s.label === 'general-purpose'), false, 'no phantom teammate card');
  const teammates = leadNodes[0].teammates;
  assert.equal(teammates.length, 1);
  assert.equal(teammates[0].name, 'worker-arm');
  assert.equal(teammates[0].agentType, 'general-purpose');
  assert.equal(teammates[0].color, 'blue');
  assert.equal(teammates[0].paneId, '%991');
});

test('buildGraph dedupes two primary panes of one owned tmux to a single node', async () => {
  const mgr = makeTeamManager();
  const second = { ...leadPane, claudePid: 990003, paneId: '%992', paneTitle: '✳ Lead task' };
  const graph = await buildGraph(mgr, async () => ({}), { discover: async () => [leadPane, second] });
  const leadNodes = graph.sessions.filter((s) => s.sessionId === 'lead-card');
  assert.equal(leadNodes.length, 1, 'the same realSid never yields two synthesized nodes');
  assert.equal(leadNodes[0].teammates.length, 0);
});

test('buildGraph bounds a dormant fork\'s enrichment at its createdAt, and leaves a plain session unbounded', async () => {
  const mgr = makeDormantManager([
    { sessionId: 'fork-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'x', forkedFrom: 'PARENT1', createdAt: 4242, liveSessionId: 'fork-live' },
    { sessionId: 'plain-sid', agent: 'claude', cwd: '/nonexistent/c', intent: 'y', createdAt: 4242, liveSessionId: 'plain-live' },
  ]);
  const seen = new Map();
  await buildGraph(mgr, async (sid, opts) => { seen.set(sid, opts); return {}; });
  assert.deepEqual(seen.get('fork-live'), { since: 4242 }, 'a fork must not be billed for the parent history replayed into its transcript');
  assert.deepEqual(seen.get('plain-live'), { since: 0 });
});

// ── runtime `cost` hook: replaces only usd ──
const TRANSCRIPT = () => ({ usd: 9.99, tokens: { input: 5, output: 6, cacheWrite: 0, cacheRead: 0 }, subAgents: [{ id: 'a' }] });

test('applyRuntimeCost: a valid usd overrides; null, throw, NaN, negative and off-shape keep the transcript figure', async () => {
  const run = (cost) => applyRuntimeCost({ cost }, { entry: {}, liveSid: 'L' }, TRANSCRIPT());
  const ok = await run(async () => ({ usd: 1.23 }));
  assert.equal(ok.usd, 1.23);
  assert.deepEqual(ok.tokens, TRANSCRIPT().tokens);
  assert.deepEqual(ok.subAgents, TRANSCRIPT().subAgents);
  assert.equal((await run(async () => ({ usd: 0 }))).usd, 0);
  for (const bad of [async () => null, async () => { throw new Error('x'); }, async () => ({ usd: NaN }), async () => ({ usd: -1 }), async () => ({ usd: '2' }), async () => ({ usd: Infinity })]) {
    assert.equal((await run(bad)).usd, 9.99);
  }
  assert.deepEqual(await applyRuntimeCost({}, {}, TRANSCRIPT()), TRANSCRIPT(), 'no hook: unchanged');
  assert.deepEqual(await applyRuntimeCost({ cost: async () => ({ usd: 2 }) }, {}, null), { usd: 2 }, 'no enrichment still gets a usd');
});

test('buildGraph: a runtime cost hook overrides usd on a dormant card and keeps transcript tokens', async () => {
  const seen = [];
  const runtimeResolver = (id) => (id === 'gw' ? { cost: async (args) => { seen.push(args); return { usd: 1.23 }; } } : {});
  const mgr = makeDormantManager([{ sessionId: 'gw-sid', agent: 'claude', runtime: 'gw', cwd: '/nonexistent/c', intent: 'x', liveSessionId: 'L1' }]);
  const graph = await buildGraph(mgr, async () => TRANSCRIPT(), { runtimeResolver });
  const node = graph.sessions.find((s) => s.sessionId === 'gw-sid');
  assert.equal(node.usd, 1.23);
  assert.equal(seen[0].liveSid, 'L1');
  assert.equal(seen[0].entry.sessionId, 'gw-sid');
});

test('buildGraph: a runtime cost hook overrides usd on a live card', async () => {
  const entry = { sessionId: 'gw-live', agent: 'claude', runtime: 'gw', cwd: '/nonexistent/repo', liveSessionId: 'L1' };
  const mgr = makeDiscoveredManager(entry, 'cc_gwlive');
  const discover = async () => [{ tmuxName: 'cc_gwlive', socket: '', claudePid: 9998, agent: 'claude', cwd: '/nonexistent/repo', command: 'claude', paneTitle: '' }];
  const runtimeResolver = () => ({ readLive: async () => null, analyze: async () => TRANSCRIPT(), cost: async () => ({ usd: 1.23 }) });
  const graph = await buildGraph(mgr, async () => ({}), { runtimeResolver, discover, capture: async () => '' });
  const node = graph.sessions.find((s) => s.sessionId === 'gw-live');
  assert.equal(node.usd, 1.23);
});

test('buildGraph: a managed codex session takes its status from codexStatus', async (t) => {
  const entry = { sessionId: 'cx-managed', agent: 'codex', liveSessionId: 'thr' };
  const mgr = makeDormantManager([entry]);
  mgr.tmuxNameFor = (id) => (id === entry.sessionId ? 'cx_thr' : null);
  mockHookSession(t, { sessionId: entry.sessionId, pid: process.pid });
  const calls = [];
  const codexStatus = async ({ liveSid, paneText }) => { calls.push([liveSid, paneText]); return { status: 'working', waitingFor: 'a hint' }; };
  const graph = await buildGraph(mgr, async () => ({}), {
    discover: async () => [{ tmuxName: 'cx_thr', claudePid: process.pid, agent: 'codex' }],
    runtimeResolver: () => ({ analyze: async () => ({}) }),
    capture: async () => 'quiet prompt',
    codexStatus,
  });
  const node = graph.sessions.find((s) => s.sessionId === entry.sessionId);
  assert.equal(node.status, 'working');
  assert.equal(node.waitingFor, 'a hint');
  assert.deepEqual(calls, [['thr', 'quiet prompt']]);
});

test('buildGraph: a discovered codex session takes its status from codexStatus', async () => {
  const entry = { sessionId: 'cx-disc', agent: 'codex', liveSessionId: 'thr2' };
  const mgr = makeDiscoveredManager(entry, 'cx_disc');
  const discover = async () => [{ tmuxName: 'cx_disc', socket: '', claudePid: 4242, agent: 'codex', command: 'codex' }];
  const runtimeResolver = () => ({ readLive: async () => null, analyze: async () => ({}) });
  const calls = [];
  const codexStatus = async ({ liveSid, paneText }) => { calls.push([liveSid, paneText]); return { status: 'working', waitingFor: null }; };
  const graph = await buildGraph(mgr, async () => ({}), { discover, runtimeResolver, capture: async () => 'quiet prompt', codexStatus });
  assert.equal(graph.sessions.find((s) => s.sessionId === entry.sessionId).status, 'working');
  assert.deepEqual(calls, [['thr2', 'quiet prompt']]);
});

test('buildGraph: an empty capture for a claude session on the scrape branch is unknown', async () => {
  const entry = { sessionId: 'cc-empty', agent: 'claude', cwd: '/nonexistent/repo', liveSessionId: 'L1' };
  const mgr = makeDiscoveredManager(entry, 'cc_empty');
  const discover = async () => [{ tmuxName: 'cc_empty', socket: '', claudePid: 4243, agent: 'claude', cwd: '/nonexistent/repo', command: 'claude', paneTitle: '' }];
  const runtimeResolver = () => ({ readLive: async () => null, analyze: async () => ({}) });
  const graph = await buildGraph(mgr, async () => ({}), { discover, runtimeResolver, capture: async () => '' });
  assert.equal(graph.sessions.find((s) => s.sessionId === entry.sessionId).status, 'unknown');
});

test('buildGraph captures by the pane target when the session manager provides one', async (t) => {
  const entry = { sessionId: 'cx-pane', agent: 'codex', liveSessionId: 'thr' };
  const mgr = makeDormantManager([entry]);
  mgr.tmuxNameFor = (id) => (id === entry.sessionId ? 'cx_pane' : null);
  mgr.paneTargetFor = () => '%7';
  mockHookSession(t, { sessionId: entry.sessionId, pid: process.pid });
  const targets = [];
  await buildGraph(mgr, async () => ({}), {
    discover: async () => [{ tmuxName: 'cx_pane', claudePid: process.pid, agent: 'codex' }],
    runtimeResolver: () => ({ analyze: async () => ({}) }),
    capture: async (target) => { targets.push(target); return ''; },
    codexStatus: async () => ({ status: 'idle', waitingFor: null }),
  });
  assert.ok(targets.includes('%7'));
  assert.ok(!targets.includes('cx_pane'));
});

test('buildGraph: a discovered session captures by its pane id, else its tmux name', async () => {
  for (const [paneId, want] of [['%12', '%12'], [undefined, 'cx_disc2']]) {
    const entry = { sessionId: 'cx-disc2', agent: 'codex', liveSessionId: 'thr' };
    const mgr = makeDiscoveredManager(entry, 'cx_disc2');
    const targets = [];
    await buildGraph(mgr, async () => ({}), {
      discover: async () => [{ tmuxName: 'cx_disc2', paneId, socket: '', claudePid: 4242, agent: 'codex', command: 'codex' }],
      runtimeResolver: () => ({ readLive: async () => null, analyze: async () => ({}) }),
      capture: async (target) => { targets.push(target); return ''; },
      codexStatus: async () => ({ status: 'idle', waitingFor: null }),
    });
    assert.deepEqual(targets, [want]);
  }
});


for (const managed of [false, true]) {
  test(`buildGraph: modern Codex approval reaches host status for a ${managed ? 'managed' : 'discovered'} session`, async (t) => {
    const entry = { sessionId: 'modern-codex-approval', agent: 'codex', liveSessionId: 'missing-modern-approval' };
    const mgr = managed ? makeDormantManager([entry]) : makeDiscoveredManager(entry, 'cx_modern');
    if (managed) {
      mgr.tmuxNameFor = (id) => id === entry.sessionId ? 'cx_modern' : null;
      mockHookSession(t, { sessionId: entry.sessionId, pid: process.pid });
    }
    const pane = fs.readFileSync(new URL('./fixtures/codex-approval/mcp-modern.txt', import.meta.url), 'utf8');
    const graph = await buildGraph(mgr, async () => ({}), {
      discover: async () => [{ tmuxName: 'cx_modern', claudePid: managed ? process.pid : 4243, agent: 'codex', command: 'codex' }],
      runtimeResolver: () => ({ analyze: async () => ({}) }),
      capture: async () => pane,
    });
    const node = graph.sessions.find((s) => s.sessionId === entry.sessionId);
    assert.equal(node.status, 'needs-you');
    assert.equal(node.waitingFor, 'Codex is asking for approval');
    assert.equal(node.waitingReason, 'permission');
    const row = projectSession(entry, entry.sessionId, { node });
    assert.equal(row.status, 'needs-you');
    assert.equal(row.waitingReason, 'permission');
    assert.equal(row.dormant, false);
  });
}


test('buildGraph carries lastTurn to host projections for discovered and dormant Claude and Codex cards', async (t) => {
  const stamp = '2026-11-15T10:00:00.000Z';
  const lastTurn = { outcome: 'aborted', at: Date.parse(stamp) };
  const liveSid = '22222222-2222-4222-8222-222222222222';
  const dir = path.join(os.homedir(), '.codex', 'sessions');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `rollout-2026-11-15T10-00-00-${liveSid}.jsonl`);
  fs.writeFileSync(file, JSON.stringify({ type: 'event_msg', timestamp: stamp, payload: { type: 'turn_aborted' } }) + '\n');
  t.after(() => fs.rmSync(file, { force: true }));
  for (const agent of ['claude', 'codex']) {
    for (const dormant of [true, false]) {
      const entry = { sessionId: 'outcome-card', agent, liveSessionId: liveSid };
      const mgr = makeDiscoveredManager(entry, 'outcome-tmux');
      mgr.activeEntries = () => dormant ? [entry] : [];
      const discover = async () => dormant ? [] : [{ tmuxName: 'outcome-tmux', claudePid: 4242, agent, command: agent }];
      const runtimeResolver = () => ({ analyze: async () => ({ lastTurn }) });
      const graph = await buildGraph(mgr, async () => ({}), { runtimeResolver, discover, capture: async () => '' });
      const node = graph.sessions.find((s) => s.sessionId === entry.sessionId);
      assert.deepEqual(projectSession(entry, entry.sessionId, { node }).lastTurn, lastTurn, `${agent} dormant=${dormant}`);
    }
  }
});
