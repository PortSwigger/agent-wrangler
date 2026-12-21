import { test } from 'node:test';
import assert from 'node:assert/strict';
import { codex } from './codex.js';
import { fileURLToPath } from 'node:url';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { adapterForContainerProcess } from './index.js';
import { shellQuote } from './claude.js';
import { postToolHookOverrides } from '../codex-hook-config.js';

// What the task-memory extension's session.launchContext hook answers for Codex
// (the resolved real path — Codex 0.149+ rejects a symlinked writable root).
const memory = { launchContext: { env: { AW_TASK_MEMORY: '/memory/tasks/T1/memory.md' }, addDirs: ['/memory/tasks/T1'] } };
const base = { sessionId: 'BID', model: 'gpt-5.5-codex', ...memory };

// NOTE: every arg is shell-quoted via shellQuote(), so flags AND the
// resume/fork subcommands appear quoted, e.g. `'-m' 'gpt-5.5-codex'` and
// `codex 'resume' 'ROLL-UUID'`. Env assignments quote only the value
// (`AW_SESSION_ID='BID'`) and the `codex` binary name is unquoted. Extension env
// comes first and core's after, so core always wins a name collision.

test('codex buildLaunch: sandbox, network, memory, env, prompt', () => {
  const cmd = codex.buildLaunch({ ...base, intent: 'fix the bug', addDirs: [] });
  assert.match(cmd, /^AW_TASK_MEMORY='\/memory\/tasks\/T1\/memory.md' .*AW_SESSION_ID='BID'/);
  assert.match(cmd, /AW_TASK_MEMORY='\/memory\/tasks\/T1\/memory.md'/);
  assert.match(cmd, /(^|\s)codex /);
  assert.match(cmd, /'-m' 'gpt-5\.5-codex'/);
  assert.match(cmd, /'--sandbox' 'workspace-write'/);
  assert.match(cmd, /'--ask-for-approval' 'on-request'/);
  assert.match(cmd, /'sandbox_workspace_write\.network_access=true'/);
  assert.match(cmd, /Before your first action this session, read the file at AW_TASK_MEMORY/);
  assert.match(cmd, /You have wrangler-meta skills available/);
  assert.match(cmd, /- task-memory — /);
  assert.match(cmd, /- links — /);
  assert.match(cmd, /- spawn-session — /);
  assert.doesNotMatch(cmd, /This session has shared task memory/);
  assert.match(cmd, /'--add-dir' '\/memory\/tasks\/T1'/);
  assert.doesNotMatch(cmd, /by-session\/BID/);
  assert.match(cmd, /'fix the bug'$/);
});

// Directory trust is no longer a `-c` override here: verified against the real
// binary that Codex's interactive trust dialog ignores that override entirely,
// whichever path it's keyed on. Trust is instead persisted to config.toml
// before launch by ensureCodexTrust (codex-trust.js), called by the session
// manager — this adapter must never re-introduce the dead `-c` flag.
test('codex never emits a trust_level override (that mechanism does not work; see codex-trust.js)', () => {
  const launch = codex.buildLaunch({ ...base, intent: '' });
  const resume = codex.buildResume({ sessionId: 'BID', resumeId: 'ROLL-UUID', ...memory });
  const fork = codex.buildFork({ sessionId: 'BID', sourceId: 'ROLL-UUID', ...memory });
  for (const cmd of [launch, resume, fork]) {
    assert.doesNotMatch(cmd, /trust_level/);
  }
});

test('codex buildLaunch: no env-strip wrapper, no empty trailing prompt', () => {
  const cmd = codex.buildLaunch({ ...base, intent: '', addDirs: [] });
  assert.doesNotMatch(cmd, /env -u CLAUDECODE/);
  assert.doesNotMatch(cmd, /'' *$/);
});

test('codex buildLaunch: extra addDirs each get --add-dir', () => {
  const cmd = codex.buildLaunch({ ...base, intent: '', addDirs: ['/a', '/b'] });
  assert.match(cmd, /'--add-dir' '\/a'/);
  assert.match(cmd, /'--add-dir' '\/b'/);
});

test('codex buildResume: resume id, flags re-applied, no prompt', () => {
  const cmd = codex.buildResume({ sessionId: 'BID', resumeId: 'ROLL-UUID', ...memory });
  assert.match(cmd, /codex 'resume' 'ROLL-UUID'/);
  assert.match(cmd, /'--sandbox' 'workspace-write'/);
  assert.doesNotMatch(cmd, /--add-dir/);
  assert.ok(cmd.includes(`'-c' 'sandbox_workspace_write.writable_roots=["/memory/tasks/T1"]'`));
  assert.match(cmd, /AW_SESSION_ID='BID'/);
});

test('resume merges configured, extension and session folders into one quoted override', () => {
  const home = mkdtempSync(`${process.env.CODEX_HOME}/custom-`);
  writeFileSync(`${home}/config.toml`, `
    [sandbox_workspace_write]
    writable_roots = [
      "/cache", # user setting
      '/shared',
    ]
    [other]
    writable_roots = ["/unrelated"]
  `);
  const addDirs = ['/shared', '/repo/.git', '/repo with "quotes"', "/user's folder", '/back\\slash'];
  const launchContext = { ...memory.launchContext, env: { CODEX_HOME: home } };
  const opts = { launchContext, sessionId: 'BID', resumeId: 'R', addDirs, codexPolicy: { approveForMe: true } };
  const cmd = codex.buildResume(opts);
  const roots = ['/cache', '/shared', '/memory/tasks/T1', ...addDirs.slice(1)];
  assert.ok(cmd.includes(shellQuote(`sandbox_workspace_write.writable_roots=${JSON.stringify(roots)}`)));
  assert.equal(cmd.match(/sandbox_workspace_write\.writable_roots=/g).length, 1);
  assert.match(cmd, /--approve-for-me/);
  assert.doesNotMatch(cmd, /--add-dir/);
  assert.doesNotMatch(codex.buildResume({ ...opts, remote: true }), /\/cache/);
});

test('resume leaves roots alone without grants or outside workspace-write', () => {
  const opts = { sessionId: 'BID', resumeId: 'R' };
  assert.doesNotMatch(codex.buildResume(opts), /--add-dir|writable_roots/);
  for (const codexPolicy of [{ sandbox: 'read-only' }, { sandbox: 'danger-full-access' }, { bypass: true }]) {
    assert.doesNotMatch(codex.buildResume({ ...opts, ...memory, addDirs: ['/a'], codexPolicy }), /--add-dir|writable_roots/);
  }
});

test('codex buildFork: forks source into new board identity, prompt trails', () => {
  const cmd = codex.buildFork({ sessionId: 'NEWBID', sourceId: 'SRC', model: 'gpt-5.5-codex', intent: 'branch', ...memory });
  assert.match(cmd, /codex 'fork' 'SRC'/);
  assert.match(cmd, /AW_SESSION_ID='NEWBID'/);
  assert.match(cmd, /'branch'$/);
});

test('worktree guardrail is folded into developer_instructions only when launched in a worktree', () => {
  const plain = codex.buildLaunch({ ...base, intent: '', addDirs: [] });
  const wt = codex.buildLaunch({ ...base, intent: '', addDirs: [], worktree: { path: '/v/proj-worktree-x', branch: 'x' } });
  assert.doesNotMatch(plain, /already running inside a dedicated git worktree/);
  assert.match(wt, /already running inside a dedicated git worktree/);
});

test('developer_instructions carries the mandatory-skill nudge and the skills catalog as a TOML string', () => {
  const cmd = codex.buildLaunch({ ...base, intent: '', addDirs: [] });
  assert.match(cmd, /Before your first action this session, read the file at AW_TASK_MEMORY/);
  assert.match(cmd, /You have wrangler-meta skills available/);
});

test('codex resume and fork also carry the nudge + skills catalog in developer_instructions', () => {
  const resume = codex.buildResume({ sessionId: 'BID', resumeId: 'ROLL-UUID', ...memory });
  const fork = codex.buildFork({ sessionId: 'BID', sourceId: 'ROLL-UUID', model: 'gpt-5.5', ...memory });
  for (const cmd of [resume, fork]) {
    assert.match(cmd, /Before your first action this session, read the file at AW_TASK_MEMORY/);
    assert.match(cmd, /You have wrangler-meta skills available/);
  }
});

test('Codex launch, resume and fork carry the show_image nudge in developer_instructions', () => {
  const cmds = [
    codex.buildLaunch({ ...base, intent: '', addDirs: [] }),
    codex.buildResume({ sessionId: 'BID', resumeId: 'ROLL-UUID', ...memory }),
    codex.buildFork({ sessionId: 'BID', sourceId: 'ROLL-UUID', model: 'gpt-5.5', ...memory }),
  ];
  for (const cmd of cmds) assert.match(cmd, /developer_instructions=[\s\S]*`show_image` tool with its absolute path/);
});

test('Codex launch, resume, and fork instruct the agent to set a concise guarded card title', () => {
  const launch = codex.buildLaunch({ ...base, intent: 'Fix session names' });
  const resume = codex.buildResume({ sessionId: 'BID', resumeId: 'ROLL-UUID', ...memory });
  const fork = codex.buildFork({ sessionId: 'BID', sourceId: 'ROLL-UUID', ...memory });
  for (const cmd of [launch, resume, fork]) {
    assert.match(cmd, /rename_session/);
    assert.match(cmd, /only_if_unnamed/);
    assert.match(cmd, /AW_SESSION_ID/);
  }
});

test('codex does not grant a writable --add-dir for the skills dir', () => {
  const cmd = codex.buildLaunch({ ...base, intent: '', addDirs: [] });
  assert.doesNotMatch(cmd, /--add-dir' '[^']*agent-skills/);
});

test('codex launch injects Agent Wrangler MCP server, its bearer read from the token env', () => {
  const cmd = codex.buildLaunch({ sessionId: 'BID', intent: '' });
  assert.doesNotMatch(cmd, /AW_SESSION_TOKEN=/);
  assert.match(cmd, /bearer_token_env_var="AW_SESSION_TOKEN"/);
  assert.match(cmd, /mcp_servers\.agent-wrangler\.url=/);
  assert.match(cmd, /mcp_servers\.agent-wrangler\.bearer_token_env_var=/);
  assert.match(cmd, /mcp_servers\.agent-wrangler\.default_tools_approval_mode="approve"/);
});

test('matchContainerized: a devcontainer/docker exec wrapping codex matches; a plain host codex does not', () => {
  const dc = "node /x/node_modules/.bin/devcontainer exec --workspace-folder /r sh -lc env codex '-m' 'gpt-5.5'";
  const dk = "docker exec -i -t -u node CID sh -lc env codex 'resume' 'ROLL-UUID'";
  assert.equal(adapterForContainerProcess(dc)?.id, 'codex');
  assert.equal(adapterForContainerProcess(dk)?.id, 'codex');
  assert.equal(adapterForContainerProcess('/usr/bin/codex resume x'), null); // plain host = not containerized
  assert.equal(adapterForContainerProcess('docker exec CID /bin/sh'), null); // wrapper but no agent
});

test('codex exposes every listed catalog model\'s efforts once, in rising order, and no default', () => {
  const values = codex.efforts.map((e) => e.value);
  const { models } = JSON.parse(readFileSync(new URL('./codex-models.snapshot.json', import.meta.url), 'utf8'));
  assert.deepEqual(new Set(values), new Set(models.filter((m) => m.visibility === 'list').flatMap((m) => m.efforts)));
  assert.equal(new Set(values).size, values.length);
  assert.deepEqual(values.filter((v) => ['low', 'medium', 'high', 'xhigh', 'max'].includes(v)), ['low', 'medium', 'high', 'xhigh', 'max']);
  assert.ok(!codex.efforts.some((e) => e.default));
});

test('codex threads model_reasoning_effort into launch/resume/fork only when set', () => {
  const launch = codex.buildLaunch({ ...base, effort: 'high' });
  const resume = codex.buildResume({ sessionId: 'BID', resumeId: 'ROLL', effort: 'medium' });
  const fork = codex.buildFork({ sessionId: 'BID', sourceId: 'ROLL', effort: 'low' });
  assert.match(launch, /'model_reasoning_effort=high'/);
  assert.match(resume, /'model_reasoning_effort=medium'/);
  assert.match(fork, /'model_reasoning_effort=low'/);
});

test('codex omits model_reasoning_effort when no effort is given', () => {
  assert.doesNotMatch(codex.buildLaunch({ ...base }), /model_reasoning_effort/);
  assert.doesNotMatch(codex.buildResume({ sessionId: 'BID', resumeId: 'ROLL' }), /model_reasoning_effort/);
  assert.doesNotMatch(codex.buildFork({ sessionId: 'BID', sourceId: 'ROLL' }), /model_reasoning_effort/);
});

test('codex maps an auto-compaction threshold on launch, resume, and fork', () => {
  const launch = codex.buildLaunch({ ...base, autoCompactTokens: 200000 });
  const resume = codex.buildResume({ sessionId: 'BID', resumeId: 'ROLL', autoCompactTokens: 300000, ...memory });
  const fork = codex.buildFork({ sessionId: 'BID', sourceId: 'ROLL', autoCompactTokens: 400000, ...memory });
  assert.match(launch, /'model_auto_compact_token_limit=200000'/);
  assert.match(resume, /'model_auto_compact_token_limit=300000'/);
  assert.match(fork, /'model_auto_compact_token_limit=400000'/);
});

test('codex leaves auto-compaction unset when a session has no threshold', () => {
  assert.doesNotMatch(codex.buildLaunch(base), /model_auto_compact_token_limit/);
  assert.doesNotMatch(codex.buildResume({ sessionId: 'BID', resumeId: 'ROLL', ...memory }), /model_auto_compact_token_limit/);
  assert.doesNotMatch(codex.buildFork({ sessionId: 'BID', sourceId: 'ROLL', ...memory }), /model_auto_compact_token_limit/);
});

// ── Extension-supplied autonomy (codexPolicy) ──────────────────────────────
test('codexPolicy reaches the argv on launch, resume and fork', () => {
  const codexPolicy = { sandbox: 'read-only', approval: 'on-request' };
  const cmds = [
    codex.buildLaunch({ ...base, intent: '', codexPolicy }),
    codex.buildResume({ sessionId: 'BID', resumeId: 'ROLL-UUID', ...memory, codexPolicy }),
    codex.buildFork({ sessionId: 'BID', sourceId: 'SRC', ...memory, codexPolicy }),
  ];
  for (const cmd of cmds) {
    assert.match(cmd, /'--sandbox' 'read-only' '--ask-for-approval' 'on-request'/);
    assert.doesNotMatch(cmd, /workspace-write|network_access/);
    // Codex refuses to start with any --add-dir under read-only.
    assert.doesNotMatch(cmd, /--add-dir/);
  }
});

test('add-dir grants ride every sandbox but read-only', () => {
  for (const sandbox of ['workspace-write', 'danger-full-access']) {
    const cmd = codex.buildLaunch({ ...base, intent: '', addDirs: ['/a'], codexPolicy: { sandbox, approval: 'on-request' } });
    assert.match(cmd, /'--add-dir' '\/memory\/tasks\/T1'/);
    assert.match(cmd, /'--add-dir' '\/a'/);
  }
  const ro = codex.buildLaunch({ ...base, intent: '', addDirs: ['/a'], codexPolicy: { sandbox: 'read-only' } });
  assert.doesNotMatch(ro, /--add-dir/);
});

test('codexPolicy bypass drops sandbox, approval and network grant but keeps MCP', () => {
  const codexPolicy = { bypass: true };
  const cmds = [
    codex.buildLaunch({ ...base, intent: '', addDirs: ['/a'], codexPolicy }),
    codex.buildResume({ sessionId: 'BID', resumeId: 'ROLL-UUID', addDirs: ['/a'], ...memory, codexPolicy }),
    codex.buildFork({ sessionId: 'BID', sourceId: 'SRC', addDirs: ['/a'], ...memory, codexPolicy }),
  ];
  for (const cmd of cmds) {
    assert.match(cmd, /'--dangerously-bypass-approvals-and-sandbox'/);
    assert.doesNotMatch(cmd, /--sandbox|--ask-for-approval|network_access/);
    if (!cmd.includes("codex 'resume'")) {
      assert.match(cmd, /'--add-dir' '\/memory\/tasks\/T1'/);
      assert.match(cmd, /'--add-dir' '\/a'/);
    }
    assert.match(cmd, /mcp_servers\.agent-wrangler\.url=/);
    assert.match(cmd, /developer_instructions=/);
  }
});

test('codexPolicy approve-for-me emits the flag without -s/-a', () => {
  const cmd = codex.buildLaunch({ ...base, intent: '', codexPolicy: { approveForMe: true } });
  assert.match(cmd, /'--approve-for-me'/);
  assert.match(cmd, /'sandbox_workspace_write\.network_access=true'/);
  assert.doesNotMatch(cmd, /--sandbox|--ask-for-approval/);
});

test('launch, resume and fork all pass the pre-trusted PR model footer hook and its lookup url', () => {
  const hook = fileURLToPath(new URL('../../scripts/codex-pr-footer-hook.mjs', import.meta.url));
  const [hookOverride, trustOverride] = postToolHookOverrides(`${shellQuote(process.execPath)} ${shellQuote(hook)}`);
  for (const cmd of [codex.buildLaunch({ sessionId: 's' }), codex.buildResume({ sessionId: 's', resumeId: 'r' }), codex.buildFork({ sessionId: 's', sourceId: 'r' })]) {
    assert.ok(cmd.includes(`'-c' ${shellQuote(hookOverride)} '-c' ${shellQuote(trustOverride)}`), cmd);
    assert.match(cmd, /AW_PR_MODEL_URL='http:\/\/127\.0\.0\.1:\d+\/pr-model'/);
    assert.doesNotMatch(cmd, /pr-attach/);
  }
});

test('launch, resume and fork all pass the notify hook override', () => {
  const hook = fileURLToPath(new URL('../codex-notify-hook.js', import.meta.url));
  const expected = shellQuote(`notify=["${process.execPath}","${hook}"]`);
  for (const cmd of [codex.buildLaunch({ sessionId: 's' }), codex.buildResume({ sessionId: 's', resumeId: 'r' }), codex.buildFork({ sessionId: 's', sourceId: 'r' })]) {
    assert.ok(cmd.includes(`'-c' ${expected}`), cmd);
  }
});

test('a tool policy adds a synchronous trusted PreToolUse hook per rule and forces hooks on, on launch, resume and fork', () => {
  const toolPolicy = { sources: ['slack'], fingerprint: 'f', rules: [
    { extId: 'slack', kind: 'tool', value: 'mcp__codex_apps__slack_send', agents: null, reason: 'Blocked.' },
    { extId: 'slack', kind: 'tool', value: 'mcp(slack/send)', agents: ['agy'], reason: 'agy only.' },
  ] };
  const launchContext = { env: {}, addDirs: [], toolPolicy };
  for (const cmd of [
    codex.buildLaunch({ sessionId: 's', launchContext }),
    codex.buildResume({ sessionId: 's', resumeId: 'r', launchContext }),
    codex.buildFork({ sessionId: 's', sourceId: 'src', launchContext }),
  ]) {
    assert.match(cmd, /'--enable' 'hooks'/);
    const pre = cmd.match(/'hooks\.PreToolUse=([^']*(?:'\\''[^']*)*)'/);
    assert.ok(pre, 'a PreToolUse declaration');
    assert.match(pre[1], /matcher="\^\(\?:mcp__codex_apps__slack_send\)\$",hooks=\[\{type="command",command="echo '\\''Blocked\.'\\'' >&2; exit 2",timeout=10,async=false\}\]/);
    assert.doesNotMatch(pre[1], /mcp\(slack\/send\)/);
    assert.equal((cmd.match(/'hooks\.state=/g) || []).length, 1, 'one hooks.state, or the second would replace the first');
    assert.equal((cmd.match(/'hooks\.PostToolUse=/g) || []).length, 1);
  }
  assert.deepEqual(codex.toolPolicy, { patterns: true, bin: 'codex', minVersion: '0.160.1' });
});

test('without a tool policy Codex hooks stay as they were', () => {
  const cmd = codex.buildLaunch({ sessionId: 's', launchContext: { env: {}, addDirs: [] } });
  assert.doesNotMatch(cmd, /hooks\.PreToolUse=/);
  assert.doesNotMatch(cmd, /'--enable' 'hooks'/);
});
