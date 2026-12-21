import { readCodexConfigEffort, resolveCodexAutoEffort } from './auto-effort.js';
import { paneComposerIsReady, paneComposerIsEmpty, paneComposerDraft, parseGhostSuggestion } from './composer-parsers.js';
import { scanDaily, scanMonth } from './codex-usage.js';
import { codexCostUsd } from '../pricing.js';
import { codexHistory } from './codex-history.js';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { parse as parseToml } from 'smol-toml';
import { launchAddDirsOf, launchCodexConfigArgs, launchEnvGuard, launchEnvPrefix } from '../launch-context.js';
import { codexHome } from '../codex-trust.js';
import { codexSkillCatalog, mandatorySkillPrompt } from '../agent-skills.js';
import { shellQuote } from './claude.js';
import { analyzeCodex, listResumableCodex, activityInRangeCodex, codexContextWindow, codexSubagentDetail, findRollout } from './codex-rollout.js';
import { discoverCodexLiveId } from './codex-discover.js';
import { worktreeGuardrailPrompt } from '../worktree.js';
import { codexMcpConfigArgs, prModelUrl } from '../mcp/client-config.js';
import { codexPolicyArgs, codexPolicyAllowsAddDirs } from '../extensions/codex-policy.js';
import { codexModels, codexEfforts, defaultCodexModel } from './codex-catalog.js';
import { tomlString, notifyOverride } from '../codex-notify-config.js';
import { codexHookOverrides, PR_FOOTER_MATCHER } from '../codex-hook-config.js';
import { codexToolPolicyHooks, rulesForAgent } from '../tool-policy.js';
import { codexStatusHooks } from '../status-hooks.js';
import { statusEventEnv } from './claude.js';
import { fileURLToPath } from 'node:url';
import { installPath } from '../install-root.js';

const exec = promisify(execFile);

const HOOK_PATH = installPath(fileURLToPath(new URL('../codex-notify-hook.js', import.meta.url)));
// The PR model footer's PostToolUse hook (scripts/codex-pr-footer-hook.mjs).
const PR_FOOTER_HOOK_PATH = installPath(fileURLToPath(new URL('../../scripts/codex-pr-footer-hook.mjs', import.meta.url)));

// The pane-side refuseIfSet guard, env assignments + the `codex` binary. `sessionId` is always the OWNER/board id,
// even for a fork (its own fresh board id). The extensions' env comes FIRST and
// core's after, so an extension adds variables but can never override ours (the
// last assignment of a name wins in a shell prefix). A path an extension hands
// Codex (task-memory's) is already the launch-time REAL path: its hook is told
// `agent: 'codex'`, because Codex 0.149+ rejects a symlinked writable root.
function envPrefix(sessionId, spawnedBy, launchContext) {
  let env = launchEnvGuard(launchContext, shellQuote) + launchEnvPrefix(launchContext, shellQuote)
    + `AW_SESSION_ID=${shellQuote(sessionId)} AW_PR_MODEL_URL=${shellQuote(prModelUrl())} ` + statusEventEnv(launchContext);
  if (spawnedBy) env += `AW_SPAWNER_SESSION_ID=${shellQuote(spawnedBy)} `;
  return env;
}

// A writable_roots override replaces the user's array. Keep their absolute
// paths alongside Wrangler's grants without modifying the config on disk.
function configuredWritableRoots(home) {
  try {
    const config = parseToml(fs.readFileSync(path.join(home, 'config.toml'), 'utf8'));
    const roots = config.sandbox_workspace_write?.writable_roots;
    return Array.isArray(roots) ? roots.filter((d) => typeof d === 'string' && path.isAbsolute(d)) : [];
  } catch {
    return []; // Missing config or a parse error that Codex itself will report.
  }
}

// Codex 0.178+ rejects --add-dir before resuming (openai/codex#69148).
// Supply the complete list once for workspace-write, including --approve-for-me.
// With no extra folders, leave the saved workspace alone.
function directoryArgs({ resume, remote, codexPolicy, launchContext, addDirs }) {
  if (!codexPolicyAllowsAddDirs(codexPolicy)) return [];
  const dirs = [...launchAddDirsOf(launchContext), ...addDirs];
  if (!resume) return dirs.flatMap((dir) => ['--add-dir', dir]);
  if (!dirs.length || codexPolicy?.bypass || codexPolicy?.sandbox === 'danger-full-access') return [];
  const configured = remote ? [] : configuredWritableRoots(launchContext?.env?.CODEX_HOME || codexHome());
  const roots = [...new Set([...configured, ...dirs])];
  return ['-c', `sandbox_workspace_write.writable_roots=${JSON.stringify(roots)}`];
}

// Flags shared by launch/resume/fork: autonomy, network, the extensions' config overrides and directory grants, and
// the additive developer-instructions channel. Autonomy (sandbox, approval, the
// network grant, --approve-for-me or bypass) comes from an extension's
// `codexPolicy` answer when one answers (codexPolicyArgs,
// extensions/codex-policy.js); otherwise the core defaults apply:
// --sandbox workspace-write --ask-for-approval on-request plus the workspace-write
// network grant (an approval prompt shows the card as needs-you). Everything else is unconditional, bypass included, the
// notify hook and the PR model footer's PostToolUse hook among it (pre-trusted
// in the same flags, codex-hook-config.js; it never attaches a PR to a card).
// Developer instructions are the verified equivalent of Claude's
// --append-system-prompt; injected as a `developer`-role message). Directory trust is NOT handled
// here: verified against the installed binary that Codex's interactive trust
// dialog ignores a `-c projects.<path>.trust_level` CLI override entirely — only
// an entry already persisted in `~/.codex/config.toml` at process start
// suppresses it. See `ensureCodexTrust` (codex-trust.js), which the caller runs
// before this launch command is ever spawned.
function commonFlags({ toolRefreshNote, sessionId, resume, remote, addDirs = [], worktree = null, launchContext, disabledSkills, codexPolicy }) {
  // memory/links are wrangler-meta skills now; Codex gets a read-only catalog of
  // them in developer_instructions and reads a SKILL.md on demand (workspace-write
  // allows reads outside cwd). A mandatory skill's nudge (task-memory) still rides
  // this always-on text too — the catalog alone doesn't guarantee it's read at
  // session start. The worktree guardrail still appends when present.
  const titlePrompt = `Once you understand the first substantive task, name your Agent Wrangler card with a concise 3-8 word description. Call the agent-wrangler rename_session MCP tool with {"target":"${sessionId}","name":"<short task title>","only_if_unnamed":true}. Do not use the folder name or copy the full prompt. The tool preserves an existing custom title.`;
  const base = [toolRefreshNote, mandatorySkillPrompt(undefined, { disabledSkills }), titlePrompt, codexSkillCatalog(undefined, { disabledSkills })].filter(Boolean).join('\n\n');
  const instructions = worktree ? `${base}\n\n${worktreeGuardrailPrompt(worktree)}` : base;
  const args = codexPolicyArgs(codexPolicy);
  args.push(...launchCodexConfigArgs(launchContext));
  args.push('-c', `developer_instructions=${tomlString(instructions)}`);
  args.push('-c', notifyOverride(process.execPath, HOOK_PATH));
  const policyHooks = codexToolPolicyHooks(rulesForAgent(launchContext?.toolPolicy, 'codex'));
  if (policyHooks.length) args.push('--enable', 'hooks');
  const hooks = [...policyHooks, { event: 'PostToolUse', matcher: PR_FOOTER_MATCHER, command: `${shellQuote(process.execPath)} ${shellQuote(PR_FOOTER_HOOK_PATH)}` }];
  if (launchContext?.statusEvents) hooks.push(...codexStatusHooks());
  for (const o of codexHookOverrides(hooks)) args.push('-c', o);
  args.push(...directoryArgs({ resume, remote, codexPolicy, launchContext, addDirs }));
  args.push(...codexMcpConfigArgs());
  return args;
}

// The features a headless one-shot switches off, on top of a read-only sandbox.
// With the catalog edits below and `tools.experimental_request_user_input`
// off, `codex debug prompt-input` lists no tools at all: it classifies or
// summarises what it is handed on stdin and must never act.
export const CODEX_HEADLESS_DISABLED_FEATURES = [
  'shell_tool', 'unified_exec', 'apps', 'plugins', 'multi_agent', 'multi_agent_v2', 'image_generation',
  'browser_use', 'computer_use', 'code_mode', 'code_mode_only', 'code_mode_host', 'sleep_tool', 'goals',
  'view_image',
];

// A model's catalog entry turns some tools on whatever the features say: its
// tool_mode adds a code-mode `exec` that reaches every built-in tool, its
// multi_agent_version the sub-agent tools, apply_patch_tool_type apply_patch
// and experimental_supported_tools the rest. The run gets a one-model catalog
// with those stripped.
export function toollessCodexCatalog(raw, model) {
  const entry = (Array.isArray(raw?.models) ? raw.models : []).find((m) => m?.slug === model);
  if (!entry) throw new Error(`Codex's model catalog has no "${model}"; refusing a headless run that could keep its tools.`);
  const { tool_mode: _t, multi_agent_version: _m, apply_patch_tool_type: _a, ...rest } = entry;
  return { models: [{ ...rest, experimental_supported_tools: [] }] };
}

function readCodexCatalog(execFileFn, env) {
  return new Promise((resolve, reject) => {
    execFileFn('codex', ['debug', 'models'], { env, timeout: 30_000, maxBuffer: 64 * 1024 * 1024 }, (err, stdout) => {
      if (err) reject(err);
      else try { resolve(JSON.parse(stdout)); } catch (parseErr) { reject(parseErr); }
    });
  });
}

// The adapter's `headless` capability (server/headless.js runs it): `codex exec`
// with the prompt in argv and the payload piped on stdin, which Codex appends as
// a `<stdin>` block. `--ignore-user-config` keeps the user's MCP servers and
// profile out, the counterpart of Claude's `--setting-sources ''`; auth still
// comes from CODEX_HOME. The rollout is kept (no `--ephemeral`) so the usage
// scan can bill it: its id is the `thread.started` event's `thread_id`.
const codexHeadless = {
  defaultModel: () => defaultCodexModel(),
  async command({ prompt, model, effort, env = {}, cwd, execFile: execFileFn = execFile }) {
    const childEnv = { ...process.env, ...env };
    const catalog = toollessCodexCatalog(await readCodexCatalog(execFileFn, childEnv), model);
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-wrangler-codex-headless-'));
    const catalogPath = path.join(dir, 'catalog.json');
    fs.writeFileSync(catalogPath, JSON.stringify(catalog));
    const args = [
      'exec', '--json', '--skip-git-repo-check', '--ignore-user-config', '--ignore-rules',
      '--sandbox', 'read-only', '-C', cwd, '-m', model,
    ];
    if (effort) args.push('-c', `model_reasoning_effort=${effort}`);
    for (const feature of CODEX_HEADLESS_DISABLED_FEATURES) args.push('--disable', feature);
    args.push(
      '-c', 'web_search="disabled"',
      '-c', 'tools.experimental_request_user_input.enabled=false',
      '-c', `model_catalog_json=${tomlString(catalogPath)}`,
      prompt,
    );
    return { file: 'codex', args, env: childEnv, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
  },
  // JSONL events. The answer is the last `agent_message` item; an `error` ITEM
  // is a warning Codex prints and carries on from (unknown config keys), while a
  // `turn.failed` or top-level `error` event is the run failing.
  parse(stdout) {
    let liveSessionId = null;
    let text = null;
    let error = null;
    for (const line of String(stdout).split('\n')) {
      if (!line.trim()) continue;
      let event;
      try { event = JSON.parse(line); } catch { continue; }
      if (event.type === 'thread.started' && typeof event.thread_id === 'string') liveSessionId = event.thread_id;
      else if (event.type === 'item.completed' && event.item?.type === 'agent_message' && typeof event.item.text === 'string') text = event.item.text.trim();
      else if (event.type === 'turn.failed') error = event.error?.message || 'Codex turn failed';
      else if (event.type === 'error') error = event.message || 'Codex failed';
    }
    return { text, liveSessionId, error };
  },
};

export const codex = {
  id: 'codex',
  history: codexHistory,
  autoEffortResolver(paths) {
    const configEffort = readCodexConfigEffort(paths.codexConfig);
    return (value) => resolveCodexAutoEffort(value, { configEffort });
  },
  subagentDetail: codexSubagentDetail,
  subagentDetailOverride: 'codexSubagentDetail',
  usage: { billingProviders: [{ id: 'openai', label: 'OpenAI' }], scanDaily, scanMonth, costUsd: codexCostUsd, unknownModelLabel: 'gpt (codex est.)' },
  labels: { liveTitle: false, summaryFirst: true },
  statusSource: 'codex-rollout',
  presentation: { icon: 'codex', color: '#10a37f', estimatedCost: true },
  controls: {
    switchModel: false,
    permissionModes: ['auto'],
    autoCompact: { min: 50000, presets: [50000, 100000, 250000] },
  },
  // Tool policies (tool-policy.js) ride synchronous PreToolUse hooks, verified
  // on 0.160.1 to block direct and code-mode MCP calls, bypass included.
  toolPolicy: { patterns: true, bin: 'codex', minVersion: '0.160.1' },
  launch: { grantPaths: 'realpath', availabilityOverride: 'codexAvailable', trust: 'codex-config', gitMetadataGrants: true, codexPolicy: true, recoverMissingConversation: true, statusEvents: true },
  terminal: {
    readySignal: 'composer',
    contextSource: 'analysis',
    modelLabel: () => null,
    contextPercent: () => null,
    imageCount: () => null,
    backgroundShellPattern: /\d+\s+background terminals?\s+running/i,
    classify: (text, options, parse) => parse(text, options),
    editingKeys: { newline: '\x1b\r', wordLeft: '\x1bb', wordRight: '\x1bf', clearLine: '\x15' },
    clearKeys: ['C-u'],
    composerIsReady: (text) => paneComposerIsReady(text, 'codex'),
    composerIsEmpty: (text, options) => paneComposerIsEmpty(text, 'codex', options),
    composerDraft: () => null,
    suggestion: () => null,
    composerMark: '›',
    paneMetadata: false,
    restoreDraft: false,
    allowWhileWorking: true,
    imageAcknowledgement: false,
    // A clean exit may be a self-update, not a /exit: read the pane before auto-archiving.
    updatesOnExit: true,
    interruptKeys: ['Escape'],
  },
  contextWindow: codexContextWindow,
  headless: codexHeadless,
  reviewPriority: 20,
  label: 'Codex',
  unavailableMessage: "This is a Codex conversation, but the `codex` binary isn't on PATH — install it (or put it on the launchd PATH) to resume Codex sessions.",
  tmuxPrefix: 'cx_',
  presetsSessionId: false,
  // `codex resume` takes no trailing prompt, so buildResume can't thread an `intent`
  // into the relaunch (it's a silent no-op). A dormant-wake nudge must instead be
  // pasted into the now-live pane after resume() resolves (see pr-nudge-runner).
  resumeCarriesIntent: false,
  // Codex's own catalog (codex-catalog.js): the models its /model picker lists,
  // and the union of their reasoning levels.
  get models() {
    return codexModels();
  },
  get efforts() {
    return codexEfforts();
  },

  async isAvailable() {
    // `command -v` (POSIX sh builtin) over `which` — the latter is a separate,
    // sometimes-absent package on slim Linux.
    try {
      const { stdout } = await exec('sh', ['-c', 'command -v codex']);
      return Boolean(stdout.trim());
    } catch {
      return false;
    }
  },

  matchProcess(command) {
    return /(?:^|\/)codex(?:\s|$)/.test(command || '');
  },

  // Symmetric with claude's matchContainerized (see there for the rationale);
  // codex-in-container isn't wired up yet but discovery must be ready when it is.
  matchContainerized(command) {
    const c = command || '';
    return /\b(?:devcontainer|docker)\s+exec\b/.test(c) && /(?:^|\s)codex(?:\s|$)/.test(c);
  },

  buildLaunch({ sessionId, intent = '', model, effort, autoCompactTokens, addDirs = [], worktree = null, spawnedBy, launchContext, disabledSkills, codexPolicy }) {
    const args = ['-m', model || defaultCodexModel()];
    if (effort) args.push('-c', `model_reasoning_effort=${effort}`);
    if (autoCompactTokens) args.push('-c', `model_auto_compact_token_limit=${autoCompactTokens}`);
    args.push(...commonFlags({ sessionId, addDirs, worktree, launchContext, disabledSkills, codexPolicy }));
    let inner = `${envPrefix(sessionId, spawnedBy, launchContext)}codex ${args.map(shellQuote).join(' ')}`;
    if (intent.trim()) inner += ` ${shellQuote(intent.trim())}`;
    return inner;
  },

  buildResume({ toolRefreshNote, sessionId, resumeId, remote, effort, autoCompactTokens, addDirs = [], spawnedBy, launchContext, disabledSkills, codexPolicy }) {
    const args = ['resume', resumeId];
    if (effort) args.push('-c', `model_reasoning_effort=${effort}`);
    if (autoCompactTokens) args.push('-c', `model_auto_compact_token_limit=${autoCompactTokens}`);
    args.push(...commonFlags({ resume: true, remote, toolRefreshNote, sessionId, addDirs, launchContext, disabledSkills, codexPolicy }));
    return `${envPrefix(sessionId, spawnedBy, launchContext)}codex ${args.map(shellQuote).join(' ')}`;
  },

  buildFork({ sessionId, sourceId, model, effort, autoCompactTokens, intent = '', addDirs = [], launchContext, disabledSkills, codexPolicy }) {
    // `codex fork <SESSION_ID> [PROMPT]` branches the transcript into a new thread
    // (verified against codex 0.139.0): the prompt trails as the last positional.
    const args = ['fork', sourceId, '-m', model || defaultCodexModel()];
    if (effort) args.push('-c', `model_reasoning_effort=${effort}`);
    if (autoCompactTokens) args.push('-c', `model_auto_compact_token_limit=${autoCompactTokens}`);
    args.push(...commonFlags({ sessionId, addDirs, launchContext, disabledSkills, codexPolicy }));
    let inner = `${envPrefix(sessionId, undefined, launchContext)}codex ${args.map(shellQuote).join(' ')}`;
    if (intent.trim()) inner += ` ${shellQuote(intent.trim())}`;
    return inner;
  },

  discoverLiveId(opts) { return discoverCodexLiveId(opts); },

  // No per-pid status file; status is derived from the pane by the shared
  // classify(). readLive only resolves the live rollout id for enrichment.
  readLive() { return null; },

  // A time bound alone can't split a fork's inherited cumulative counter.
  // Individual response records may cover only part of a rollout.
  analyze(liveSid) { return analyzeCodex(liveSid); },
  listResumable(excludeIds, opts) { return listResumableCodex(excludeIds, opts); },
  activityInRange(liveSid, startMs, endMs, dir) { return activityInRangeCodex(liveSid, startMs, endMs, dir); },
  transcriptPath(liveSid, dir) { return findRollout(liveSid, dir); },
};
