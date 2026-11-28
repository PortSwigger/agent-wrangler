import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { renameSessionTool } from './rename-session.js';
import { SessionManager } from '../../session-manager.js';
import { buildGraph } from '../../state-reader.js';
import { sessionStart } from '../../agents/agy-hook.js';
import { IDS_DIR, dbPath } from '../../agents/agy-db.js';

function deps(entries = {}, { conversation = null } = {}) {
  const calls = { rename: [], rebuild: 0 };
  return {
    calls,
    d: {
      sessionManager: {
        entryFor: (id) => entries[id] ?? null,
        liveConversation: () => conversation,
        rename: (target, name, snapshot, opts) => { calls.rename.push({ target, name, snapshot, ...(opts?.auto ? { auto: opts.auto } : {}) }); return true; },
      },
      rebuild: async () => { calls.rebuild += 1; },
    },
  };
}

test('rename_session requires a target', async () => {
  const { d } = deps();
  const out = await renameSessionTool.handler({ deps: d }, { name: 'Useful title' });
  assert.equal(out.isError, true);
  assert.match(out.content[0].text, /target is required/);
});

test('rename_session rejects an unknown target', async () => {
  const { d, calls } = deps();
  const out = await renameSessionTool.handler({ deps: d }, { target: 'missing', name: 'Useful title' });
  assert.equal(out.isError, true);
  assert.match(out.content[0].text, /Unknown session missing/);
  assert.equal(calls.rename.length, 0);
});

test('rename_session accepts an early guarded self-title before dispatch records the card', async () => {
  const { d, calls } = deps();
  const out = await renameSessionTool.handler({ deps: d, caller: 'S1' }, { target: 'S1', name: 'Fix Codex titles', only_if_unnamed: true });
  assert.equal(out.structuredContent.renamed, true);
  assert.deepEqual(calls.rename, [{ target: 'S1', name: 'Fix Codex titles', snapshot: { cwd: undefined, intent: undefined }, auto: true }], 'marked as the agent\'s, conversation not yet known');
});

test('rename_session renames a known target and rebuilds', async () => {
  const entry = { cwd: '/work/project', intent: 'Original task' };
  const { d, calls } = deps({ S1: entry });
  const out = await renameSessionTool.handler({ deps: d }, { target: 'S1', name: '  Useful title  ' });
  assert.deepEqual(out.structuredContent, { target: 'S1', name: 'Useful title', renamed: true });
  assert.deepEqual(calls.rename, [{ target: 'S1', name: '  Useful title  ', snapshot: entry }]);
  assert.equal(calls.rebuild, 1);
});

test('rename_session reports null when clearing a title', async () => {
  const { d } = deps({ S1: { cwd: '/work/project', intent: 'Original task' } });
  const out = await renameSessionTool.handler({ deps: d }, { target: 'S1', name: '' });
  assert.deepEqual(out.structuredContent, { target: 'S1', name: null, renamed: true });
});

test('rename_session only_if_unnamed preserves a human title', async () => {
  const { d, calls } = deps({ S1: { name: 'My chosen title', cwd: '/work/project', intent: 'Original task' } });
  const out = await renameSessionTool.handler({ deps: d, caller: 'S1' }, { target: 'S1', name: 'Agent suggestion', only_if_unnamed: true });
  assert.deepEqual(out.structuredContent, { target: 'S1', name: 'My chosen title', renamed: false });
  assert.equal(calls.rename.length, 0);
  assert.equal(calls.rebuild, 0);
});

test('rename_session only_if_unnamed sets an unnamed card', async () => {
  const { d, calls } = deps({ S1: { cwd: '/work/project', intent: 'Original task' } });
  const out = await renameSessionTool.handler({ deps: d, caller: 'S1' }, { target: 'S1', name: 'Agent suggestion', only_if_unnamed: true });
  assert.equal(out.structuredContent.renamed, true);
  assert.equal(calls.rename.length, 1);
});

test('rename_session only_if_unnamed can replace a fork title inherited from its parent', async () => {
  const { d, calls } = deps({ S1: { name: 'Parent title', nameInherited: true, cwd: '/work/project', intent: 'Fork task' } });
  const out = await renameSessionTool.handler({ deps: d, caller: 'S1' }, { target: 'S1', name: 'Fork task title', only_if_unnamed: true });
  assert.equal(out.structuredContent.renamed, true);
  assert.equal(calls.rename.length, 1);
});

test('rename_session rejects a guarded suggestion for another existing card', async () => {
  const { d, calls } = deps({ parent: { name: 'Parent task', nameInherited: true } });
  const out = await renameSessionTool.handler({ deps: d, caller: 'fork' }, {
    target: 'parent', name: 'Fork task', only_if_unnamed: true,
  });
  assert.equal(out.isError, true);
  assert.equal(calls.rename.length, 0);
});

test('rename_session rejects an empty guarded suggestion without clearing an inherited title', async () => {
  const { d, calls } = deps({ fork: { name: 'Parent task', nameInherited: true } });
  const out = await renameSessionTool.handler({ deps: d, caller: 'fork' }, {
    target: 'fork', name: '  ', only_if_unnamed: true,
  });
  assert.equal(out.isError, true);
  assert.equal(calls.rename.length, 0);
});

test('rename_session only_if_unnamed marks its title with the conversation it was set in', async () => {
  const { d, calls } = deps({ S1: { cwd: '/work/project' } }, { conversation: 'L1' });
  await renameSessionTool.handler({ deps: d, caller: 'S1' }, { target: 'S1', name: 'Agent suggestion', only_if_unnamed: true });
  assert.equal(calls.rename[0].auto, 'L1');
  await renameSessionTool.handler({ deps: d }, { target: 'S1', name: 'Human title' });
  assert.equal(calls.rename[1].auto, undefined, 'a plain rename is the human\'s');
});

test('rename_session only_if_unnamed replaces its own suggestion from an earlier conversation only', async () => {
  const earlier = deps({ S1: { name: 'Old task', nameAuto: 'L1' } }, { conversation: 'L2' });
  const out = await renameSessionTool.handler({ deps: earlier.d, caller: 'S1' }, { target: 'S1', name: 'New task', only_if_unnamed: true });
  assert.equal(out.structuredContent.renamed, true);
  assert.equal(earlier.calls.rename[0].auto, 'L2');
  const same = deps({ S1: { name: 'Old task', nameAuto: 'L1' } }, { conversation: 'L1' });
  const kept = await renameSessionTool.handler({ deps: same.d, caller: 'S1' }, { target: 'S1', name: 'New task', only_if_unnamed: true });
  assert.deepEqual(kept.structuredContent, { target: 'S1', name: 'Old task', renamed: false });
});

// The whole path on an agy card: the agent titles its card, the human types
// `/clear`, agy's SessionStart hook records the new conversation, and the agent
// titles the card again. rename_session can run before or after the graph tick
// that repoints the card; either way the new title lands and stays. A title the
// human chose survives every /clear.
test('after /clear the agent\'s new title replaces its old one, while a manual rename survives', async () => {
  const card = 'card-titles';
  const sm = new SessionManager();
  sm._save = () => {};
  sm.map.clear();
  sm.map.set(card, { agent: 'agy', tmux: `ag_${card}`, cwd: '/work/repo', intent: 'x', createdAt: 1 });
  sm.alive = new Set([`ag_${card}`]);
  const d = { sessionManager: sm, rebuild: async () => {} };
  const pane = { tmuxName: `ag_${card}`, socket: '', claudePid: null, agent: 'agy', cwd: '/work/repo', command: 'agy', paneTitle: '' };
  const tick = () => buildGraph(sm, async () => ({}), { runtimeResolver: () => ({}), discover: async () => [pane], capture: async () => '' });
  // agy starts (or `/clear`s onto) a conversation: the hook records it, agy writes its database.
  const conversation = (id) => {
    sessionStart({ conversationId: id }, { AW_SESSION_ID: card, AW_AGY_IDS_DIR: IDS_DIR });
    fs.mkdirSync(path.dirname(dbPath(id)), { recursive: true });
    fs.writeFileSync(dbPath(id), '');
  };
  const suggest = (name) => renameSessionTool.handler({ deps: d, caller: card }, { target: card, name, only_if_unnamed: true });
  const title = () => sm.entryFor(card).name;
  const [A, B, C, D] = ['1', '2', '3', '4'].map((n) => `${n.repeat(8)}-0000-4000-8000-${n.repeat(12)}`);

  conversation(A);
  await tick();
  assert.equal(sm.entryFor(card).liveSessionId, A);
  assert.equal((await suggest('Fix the login page')).structuredContent.renamed, true);
  assert.equal((await suggest('Something else')).structuredContent.renamed, false, 'one title per conversation');

  // /clear, and the agent titles the new conversation before the next tick.
  conversation(B);
  assert.equal((await suggest('Add a signup form')).structuredContent.renamed, true);
  await tick();
  assert.equal(sm.entryFor(card).liveSessionId, B);
  assert.equal(title(), 'Add a signup form', 'the tick keeps the new conversation\'s title');

  // /clear, and the tick lands first.
  conversation(C);
  await tick();
  assert.equal(title(), undefined, 'the old conversation\'s title is cleared on the swap');
  assert.equal((await suggest('Write the release notes')).structuredContent.renamed, true);
  assert.equal(title(), 'Write the release notes');

  // The human renames the card; no /clear or agent suggestion replaces that.
  sm.rename(card, 'My own title');
  conversation(D);
  await tick();
  assert.equal(sm.entryFor(card).liveSessionId, D);
  assert.equal(title(), 'My own title');
  assert.equal((await suggest('Agent suggestion')).structuredContent.renamed, false);
  assert.equal(title(), 'My own title');
});
