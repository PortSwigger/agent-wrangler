import { readClaudeSources, resolveClaudeAutoEffort } from './auto-effort.js';
import { paneComposerIsReady, paneComposerIsEmpty, paneComposerDraft, parseGhostSuggestion } from './composer-parsers.js';
import { scanDaily, scanMonth } from './claude-usage.js';
import { costUsd } from '../pricing.js';
import { claudeHistory } from './claude-history.js';
import { claudePermissionArgs } from './permission-mode.js';
import path from 'node:path';
import crypto from 'node:crypto';
import { INSTALL_ROOT } from '../install-root.js';
import { launchAddDirArgs, launchClaudeHooksOf, launchEnvGuard, launchEnvPrefix } from '../launch-context.js';
import { analyze, listResumable, activityInRange, findTranscript, subagentDetail } from '../transcript-reader.js';
import { liveState } from '../claude-paths.js';
import { worktreeGuardrailPrompt } from '../worktree.js';
import { claudeMcpConfigArg, allowedToolsArg, prAttachUrl, prModelUrl, statusEventUrl, STATUS_EVENT_URL_ENV } from '../mcp/client-config.js';
import { claudeStatusHookGroups } from '../status-hooks.js';
import { AGENT_SKILLS_PLUGIN_DIR, extensionSkillPluginDirs, mandatorySkillPrompt } from '../agent-skills.js';
import { modelFamilies, priceCatalogVersion } from '../price-catalog.js';
import { claudeToolPolicySettings, rulesForAgent } from '../tool-policy.js';

// The autopilot issue-to-pr skill ships in-repo (skills/issue-to-pr) and is loaded
// as a plugin only on workflow launches (below), so it's available no matter which
// repo the workflow's worktree belongs to — without a user-level ~/.claude/skills
// symlink. Resolved from the install root (server/install-root.js), so the running
// install (worktree or merged main checkout) always points at its own bundled copy.
export const ISSUE_TO_PR_SKILL_DIR = path.join(INSTALL_ROOT, 'skills', 'issue-to-pr');

export function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

// Absolute path to the PostToolUse PR-attach hook.
export const PR_HOOK_PATH = path.join(INSTALL_ROOT, 'scripts', 'pr-attach-hook.mjs');
// The .mjs imports `../server/pr-hook.js` at runtime; the devcontainer runtime copies
// this file to the sibling container location so that relative import resolves.
export const PR_HOOK_DEP_PATH = path.join(INSTALL_ROOT, 'server', 'pr-hook.js');
// The hook starts the model footer script, which imports `../server/pr-footer.js`;
// both are copied into a devcontainer the same way.
export const PR_FOOTER_PATH = path.join(INSTALL_ROOT, 'scripts', 'pr-model-footer.mjs');
export const PR_FOOTER_DEP_PATH = path.join(INSTALL_ROOT, 'server', 'pr-footer.js');

// Inline --settings value for every Claude launch. Claude merges --settings with
// the user's own settings.json (additive) and an explicit --settings key wins over
// the file, so this forces behaviour regardless of the user's global config:
//   - tui: 'fullscreen' pins the alternate-screen renderer on (CLI 2.1.89+) so a
//     spawned pane never falls back to the inline renderer, whatever the user set.
//   - the PR-attach hook on Bash (which also starts the PR model footer); a user's
//     own hooks still run alongside it. Passive: the hook exits 0 with no stdout,
//     never blocking a tool.
//   - crossSessionInbound: 'accept' lets the board's socket messages (mail
//     notifications) through. These sessions bypass permissions, so without it
//     Claude holds every inbound message for approval, then drops it. Set here,
//     per session, never in the user's own settings.
//   - the enabled extensions' `claudeHooks` (launch-context.js), appended AFTER
//     core's groups per event, so they add to core's hooks and never replace them.
//   - on a runtime with `statusEvents: true` (launchContext.statusEvents), the
//     status hooks (status-hooks.js) that post each state change to the session API.
//   - a tool policy's denies and blocking PreToolUse hooks (tool-policy.js),
//     with `disableAllHooks: false` so the user's settings cannot switch them off.
export function launchSettings(launchContext) {
  const policy = claudeToolPolicySettings(rulesForAgent(launchContext?.toolPolicy, 'claude'));
  const hooks = { ...(policy ? policy.hooks : {}), PostToolUse: [{ matcher: 'Bash', hooks: [{ type: 'command', command: PR_HOOK_PATH }] }] };
  if (launchContext?.statusEvents) {
    for (const [event, groups] of Object.entries(claudeStatusHookGroups())) hooks[event] = [...(hooks[event] || []), ...groups];
  }
  for (const [event, groups] of Object.entries(launchClaudeHooksOf(launchContext))) hooks[event] = [...(hooks[event] || []), ...groups];
  return JSON.stringify({
    tui: 'fullscreen',
    crossSessionInbound: 'accept',
    ...(policy ? { disableAllHooks: false, ...(policy.permissions.deny.length ? { permissions: policy.permissions } : {}) } : {}),
    hooks,
  });
}

// `AW_STATUS_EVENT_URL='…' ` for a launch whose status hooks post events, else ''.
export function statusEventEnv(launchContext) {
  return launchContext?.statusEvents ? `${STATUS_EVENT_URL_ENV}=${shellQuote(statusEventUrl())} ` : '';
}

// Defined here (not imported from tmux-scraper) to keep agents a leaf layer.
function isClaudeCommand(c) {
  return /(?:^|\/)claude(?:\s|$)/.test(c) || /claude\/versions\//.test(c);
}

// Pull a single-token flag value out of a process command line, accepting either
// `--flag value` or `--flag=value`.
function flagValue(command, flag) {
  const m = String(command || '').match(new RegExp(`${flag}(?:[=\\s]+)(\\S+)`));
  return m ? m[1] : null;
}

// An "agent team" member is a full `claude` launched by the team lead with a
// distinct pane in the lead's tmux session; its command carries team flags
// (`--agent-name`, `--agent-type`, `--team-name`, `--parent-session-id`,
// `--agent-color`) that an ordinary launch never has. Returns the member's
// identity when those markers are present, else null (a normal session). The
// lead is linked by `parentLiveId` (the lead's LIVE session id) — but grouping
// is primarily by shared tmux session, since a member pane lives in the lead's.
// A team member writes NO ~/.claude/sessions/<pid>.json, so this command-line
// parse is the only signal Agent Wrangler has for it.
function parseTeamMember(command) {
  const teamName = flagValue(command, '--team-name');
  const parentLiveId = flagValue(command, '--parent-session-id');
  if (!teamName && !parentLiveId) return null;
  return {
    name: flagValue(command, '--agent-name'),
    agentType: flagValue(command, '--agent-type'),
    color: flagValue(command, '--agent-color'),
    teamName,
    parentLiveId,
  };
}

const NESTED_CLAUDE_ENV = [
  'CLAUDECODE', 'CLAUDE_CODE_ENTRYPOINT', 'CLAUDE_CODE_SESSION_ID',
  'CLAUDE_CODE_EXECPATH', 'CLAUDE_CODE_TMPDIR', 'CLAUDE_JOB_DIR',
];

// An Agent Wrangler first started from inside a Claude session keeps CLAUDECODE /
// CLAUDE_CODE_* in its env; spawned panes inherit them and the launched claude
// looks nested, so (CLI 2.1.169+) it drops its transcript and can't be resumed or
// forked. Strip the non-prefixed markers (static list) PLUS every inherited
// CLAUDE_CODE_* — the latter dynamically, so newer vars like
// CLAUDE_CODE_CHILD_SESSION are covered without the list going stale.
export function withCleanClaudeEnv(cmd) {
  const dynamic = Object.keys(process.env).filter((k) => k.startsWith('CLAUDE_CODE_'));
  const vars = [...new Set([...NESTED_CLAUDE_ENV, ...dynamic])];
  return `env ${vars.map((v) => `-u ${v}`).join(' ')} ${cmd}`;
}

// Same strip, as an env OBJECT rather than a shell-wrapped command — for a
// direct execFile() call (the headless one-shot below),
// which has no shell to prefix with `env -u`. Single source of truth for the
// var list, shared with withCleanClaudeEnv above.
export function cleanClaudeEnv(env = process.env) {
  const dynamic = Object.keys(env).filter((k) => k.startsWith('CLAUDE_CODE_'));
  const strip = new Set([...NESTED_CLAUDE_ENV, ...dynamic]);
  return Object.fromEntries(Object.entries(env).filter(([k]) => !strip.has(k)));
}

// The adapter's `headless` capability (server/headless.js runs it): a tool-less
// `claude -p` (`--tools ''` turns off every built-in tool, `--strict-mcp-config`
// with no config loads no MCP server) with the payload on stdin: it classifies
// or summarises what it is handed and must never act on the machine. The
// conversation id is a fresh uuid passed as `--session-id`, not
// `--no-session-persistence`, so the transcript survives and the usage scan bills it to whichever card it is recorded on.
// `--bare` is NOT an option: verified against the real binary, it reads only
// ANTHROPIC_API_KEY and fails with api_error under OAuth/keychain auth.
const claudeHeadless = {
  defaultModel: () => 'haiku',
  command({ prompt, model, effort, env = {} }) {
    const liveSessionId = crypto.randomUUID();
    const childEnv = cleanClaudeEnv({ ...process.env, ...env });
    if (Object.hasOwn(env, 'CLAUDE_CODE_OAUTH_TOKEN')) childEnv.CLAUDE_CODE_OAUTH_TOKEN = env.CLAUDE_CODE_OAUTH_TOKEN;
    const args = ['-p', '--model', model];
    if (effort) args.push('--effort', effort);
    args.push(
      '--strict-mcp-config',
      '--setting-sources', '',
      '--tools', '',
      '--session-id', liveSessionId,
      '--output-format', 'json',
      prompt,
    );
    return { file: 'claude', args, env: childEnv, liveSessionId };
  },
  parse(stdout) {
    const parsed = JSON.parse(stdout);
    return { text: typeof parsed.result === 'string' ? parsed.result.trim() : null };
  },
};

export function buildInnerCommand({ toolRefreshNote, args, intent = '', sessionId, worktree = null, workflow = false, spawnedBy, launchContext, disabledSkills }) {
  // memory/links are wrangler-meta skills now (loaded via --plugin-dir below), but
  // skill discovery alone isn't reliable for one that must be followed at every
  // session start regardless of task relevance — so a mandatory skill's nudge
  // still rides the always-on appended prompt, alongside the conditional
  // worktree guardrail. An extension-shipped nudge (task-memory's) rides here
  // too, gated by that extension being enabled (agent-skills.js).
  const appendPrompt = [toolRefreshNote, mandatorySkillPrompt(undefined, { disabledSkills }), worktree ? worktreeGuardrailPrompt(worktree) : '']
    .filter(Boolean).join('\n\n');
  // The directories the enabled extensions granted this launch (task-memory's
  // per-session notes dir) — see launch-context.js.
  const full = [
    ...args,
    ...launchAddDirArgs(launchContext),
  ];
  if (appendPrompt) full.push('--append-system-prompt', appendPrompt);
  full.push(
    '--mcp-config', claudeMcpConfigArg(),
    '--allowedTools', allowedToolsArg(),
    '--settings', launchSettings(launchContext),
    // The wrangler-meta skills (task-memory, links, spawn-session) load on every
    // launch, fork, and resume — cwd-independent, surviving a mid-session cd.
    '--plugin-dir', AGENT_SKILLS_PLUGIN_DIR,
  );
  // An EXTENSION's skill lives in its own install dir, outside that root, so
  // each one active for this launch rides as a plugin of its own (a directory
  // holding a SKILL.md loads as a one-skill plugin, the same shape
  // ISSUE_TO_PR_SKILL_DIR uses below). This list is GATED where the root above
  // is not: most extension skills carry no nudge, so the command line is the
  // only thing `skillsFor` could decide for Claude.
  for (const skillDir of extensionSkillPluginDirs(undefined, { disabledSkills })) full.push('--plugin-dir', skillDir);
  // Workflow runs additionally name the issue-to-pr skill in their launch prompt;
  // load it as a second plugin so it resolves without a user-level symlink.
  // --plugin-dir merges with the user's own plugins and stacks. Scoped to workflow
  // launches so it doesn't appear in every session's skill list.
  if (workflow) full.push('--plugin-dir', ISSUE_TO_PR_SKILL_DIR);
  // Extension env first, core's after: in a shell prefix the LAST assignment of
  // a name wins, so an extension can add variables but never override ours.
  let inner = launchEnvPrefix(launchContext, shellQuote)
    + `AW_SESSION_ID=${shellQuote(sessionId)} AW_PR_ATTACH_URL=${shellQuote(prAttachUrl())} AW_PR_MODEL_URL=${shellQuote(prModelUrl())} `
    + statusEventEnv(launchContext);
  if (spawnedBy) inner += `AW_SPAWNER_SESSION_ID=${shellQuote(spawnedBy)} `;
  inner += `claude ${full.map(shellQuote).join(' ')}`;
  // `--` terminates option parsing: the trailing flags (--mcp-config,
  // --allowedTools) are variadic, so without it the bare positional prompt is
  // greedily swallowed as another value and the session starts empty.
  if (intent.trim()) inner += ` -- ${shellQuote(intent.trim())}`;
  return inner;
}

// `--remote-control <name>` for a session spawned with `remoteControl: { name }`.
// Stored on the entry, so launch and every resume pass it; a fork never inherits it, since two sessions under one
// name would leave the phone driving whichever registered last.
function remoteControlArgs(remoteControl) {
  return remoteControl?.name ? ['--remote-control', remoteControl.name] : [];
}

// `--disallowed-tools <entry>...` for a session spawned with `disallowedTools`.
// Stored on the entry, so launch, fork and every resume pass it: a host that
// removes a tool (e.g. AskUserQuestion in an unwatched pane) must not get it
// back after an idle-suspend or a mail wake. Each entry is its own argument, so
// a rule like `Bash(gh pr merge:*)` reaches Claude with its spaces intact; the
// variadic flag cannot swallow anything, since buildInnerCommand always follows
// it with more flags and puts the prompt after `--`.
function disallowedToolsArgs(disallowedTools) {
  return disallowedTools?.length ? ['--disallowed-tools', ...disallowedTools] : [];
}

const MODELS = [
  { value: 'fable', family: 'fable', pillLabel: 'fable', transcriptPrefixes: ['claude-fable-'], contextWindow: 1_000_000 },
  { value: 'opus', family: 'opus', pillLabel: 'opus', transcriptPrefixes: ['claude-opus-'], default: true, contextWindow: 1_000_000 },
  { value: 'opusplan', label: 'Opus plan · Sonnet execution', pillLabel: 'opus plan' },
  { value: 'sonnet', family: 'sonnet', pillLabel: 'sonnet', transcriptPrefixes: ['claude-sonnet-'], contextWindow: 200_000 },
  { value: 'sonnet[1m]', family: 'sonnet', pillLabel: 'sonnet 1m', transcriptPrefixes: ['claude-sonnet-'], contextWindow: 1_000_000 },
  { value: 'haiku', family: 'haiku', pillLabel: 'haiku', transcriptPrefixes: ['claude-haiku-'], contextWindow: 200_000 },
];

// Families LiteLLM prices but Claude Code does not offer as a selectable model.
const EXCLUDED_FAMILIES = new Set(['mythos']);

// How the price catalog's first-party Claude ids read as (family, major, minor?).
export const CATALOG_FAMILIES = { provider: 'anthropic', pattern: /^claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?$/ };

const familyName = (family, [major, minor]) => `${family[0].toUpperCase()}${family.slice(1)} ${major}${minor >= 0 ? `.${minor}` : ''}`;

// The catalog's newest model of a family, or null.
function newestOfFamily(family) {
  return modelFamilies(CATALOG_FAMILIES).find((f) => f.family === family) || null;
}

// The newest model of a family as a display name: newestClaudeName('opus') →
// "Opus 5.5". Null when the catalog has none.
export function newestClaudeName(family) {
  const newest = newestOfFamily(family);
  return newest ? familyName(family, newest.version) : null;
}

// The families in the bundled snapshot, each with its newest model:
// [{ family: 'opus', id: 'claude-opus-5-5', name: 'Opus 5.5' }].
function snapshotClaudeFamilies() {
  return modelFamilies(CATALOG_FAMILIES, { snapshotOnly: true })
    .map(({ family, id, version }) => ({ family, id, name: familyName(family, version) }));
}

// A family in the price snapshot that MODELS has no alias for is offered by its
// newest full model id, which `--model` accepts; the next snapshot refresh moves it.
export function derivedModels(families = snapshotClaudeFamilies()) {
  const known = new Set(MODELS.map((m) => m.family).filter(Boolean));
  return families
    .filter(({ family }) => !known.has(family) && !EXCLUDED_FAMILIES.has(family))
    .map(({ family, id, name }) => ({
      value: id,
      label: name,
      pillLabel: `${family} ${id.slice(`claude-${family}-`.length).replace('-', '.')}`,
      transcriptPrefixes: [`claude-${family}-`],
    }));
}

// The full model id a launch value runs today (opus → claude-opus-5-5): an alias
// resolves to the price catalog's newest model of its family, the same one its
// label names; a derived entry already is one. Null for opusplan, which runs two.
export function claudeModelId(value) {
  const family = MODELS.find((m) => m.value === value)?.family;
  if (family) return newestOfFamily(family)?.id ?? null;
  return /^claude-/.test(value || '') ? value : null;
}

let modelsMemo = null; // { version, models }

function claudeModels() {
  const version = priceCatalogVersion();
  if (modelsMemo?.version !== version) {
    const models = MODELS.map(({ family, ...m }) => {
      if (!family) return m;
      const name = newestClaudeName(family) || family[0].toUpperCase() + family.slice(1);
      const ctx = m.contextWindow >= 1_000_000 ? `${m.contextWindow / 1_000_000}M` : `${m.contextWindow / 1000}K`;
      return { ...m, label: `${name} · ${ctx} context` };
    });
    modelsMemo = { version, models: [...models, ...derivedModels()] };
  }
  return modelsMemo.models;
}

export const claude = {
  id: 'claude',
  modelId: claudeModelId,
  history: claudeHistory,
  autoEffortResolver(paths) {
    const sources = readClaudeSources(paths);
    return (value) => resolveClaudeAutoEffort(value, sources);
  },
  subagentDetail,
  subagentDetailOverride: 'subagentDetail',
  usage: { billingProviders: [{ id: 'anthropic', label: 'Anthropic' }], scanDaily, scanMonth, costUsd: costUsd, unknownModelLabel: 'unknown', catalogFamilies: CATALOG_FAMILIES },
  labels: { liveTitle: true, summaryFirst: false },
  statusSource: 'live-file',
  presentation: {
    icon: 'claude', color: '#d97757', estimatedCost: false,
    autoCompactDefault: { label: 'auto', title: 'Auto-compaction threshold: Claude Code decides (about 400k on most 1M-context models since v2.1.334)' },
  },
  modelCommand: (model) => `/model ${model}`,
  controls: {
    modelSwitchNote: 'Also becomes your default for new sessions',
    switchModel: true,
    permissionModes: ['auto', 'manual', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions'],
    autoCompact: { min: 100000, presets: [100000, 250000, 500000, 1000000] },
  },
  // Tool policies (tool-policy.js): verified on 2.1.332 that both the denies
  // and the hooks hold under --dangerously-skip-permissions.
  toolPolicy: { patterns: true, bin: 'claude', minVersion: '2.1.332' },
  launch: { grantPaths: 'symlink', trust: 'claude-config', gitMetadataGrants: false, codexPolicy: false, recoverMissingConversation: false, statusEvents: true },
  terminal: {
    readySignal: 'title',
    contextSource: 'pane',
    modelLabel: (pane, parse) => parse(pane),
    contextPercent: (pane, parse) => parse(pane),
    imageCount: (pane, parse) => parse(pane),
    backgroundShellPattern: /·\s*\d+\s+(?:shells?|monitors?|MCP tasks?|background tasks?)\b(?!\s+still\b)/,
    classify: (text, options, parse) => parse(text, options),
    editingKeys: { newline: '\x1b\r', wordLeft: '\x1bb', wordRight: '\x1bf', clearLine: '\x15' },
    clearKeys: ['C-u'],
    composerIsReady: (text) => paneComposerIsReady(text, 'claude'),
    composerIsEmpty: (text, options) => paneComposerIsEmpty(text, 'claude', options),
    composerDraft: paneComposerDraft,
    suggestion: parseGhostSuggestion,
    composerMark: '❯',
    paneMetadata: true,
    restoreDraft: true,
    socketMail: true,
    allowWhileWorking: false,
    imageAcknowledgement: true,
    // A 'waiting' live status may be the timed auto-mode safety check (state-reader waitingReasonFor).
    autoBlock: true,
    interruptKeys: ['Escape'],
  },
  reviewPriority: 10,
  supportsRemoteControl: true,
  supportsDisallowedTools: true,
  // The tool that asks the human a question in the pane, which a host launching
  // into a pane nobody watches blocks through disallowedTools.
  askUserTool: 'AskUserQuestion',
  // Its transcripts are what archive review reads (archive-review-runner.js);
  // the review itself runs on the Background model, whichever agent that is.
  headlessArchiveReview: true,
  headless: claudeHeadless,
  label: 'Claude',
  tmuxPrefix: 'cc_',
  presetsSessionId: true,
  // buildResume threads `intent` into the relaunch command (`claude --resume … --
  // <intent>`), so a dormant-wake nudge handed as the resume intent is delivered by
  // the relaunch itself — no post-resume pane paste needed (see pr-nudge-runner).
  resumeCarriesIntent: true,
  // The aliases are Claude Code's own, stable across releases; the version in each
  // label ("Opus 5.5") comes from the price catalog's newest model of that family,
  // so a release needs no edit here. contextWindow is Claude Code's ceiling for
  // the alias (label's "200K"/"1M"), used only to INFER a max-context pill when a
  // session has no explicit auto-compaction threshold — see agents/index.js
  // maxContextWindowFor. Left off opusplan: its plan/execution split has no single
  // window to report.
  get models() {
    return claudeModels();
  },
  efforts: [
    { value: 'low', label: 'Low' },
    { value: 'medium', label: 'Medium' },
    { value: 'high', label: 'High' },
    { value: 'xhigh', label: 'Extra high' },
    { value: 'max', label: 'Max' },
  ],

  async isAvailable() { return true; },
  matchProcess(command) { return isClaudeCommand(command || ''); },
  parseTeamMember(command) { return parseTeamMember(command || ''); },

  // A `devcontainer exec`/`docker exec` wrapping the claude CLI: the binary is an
  // ARGUMENT (e.g. `docker exec … sh -lc 'env … claude --session-id …'`), so the
  // executable-anchored matchProcess misses it. Recognizing the wrapper + the claude
  // token lets discovery surface a devcontainer session so its runtime hook can drive
  // status/cost (the host pid found is the wrapper's — used only for cpu/tty).
  matchContainerized(command) {
    const c = command || '';
    return /\b(?:devcontainer|docker)\s+exec\b/.test(c) && /(?:^|\s)claude(?:\s|$)/.test(c);
  },

  buildLaunch({ sessionId, liveSessionId, intent = '', model, effort, permissionMode, autoCompactTokens, addDirs = [], worktree = null, workflow = false, spawnedBy, launchContext, disabledSkills, remoteControl, disallowedTools }) {
    // The conversation runs under its own live id (distinct from the card id) so the
    // card id is never also a conversation id. Memory/identity stays on the card id.
    // Falls back to the card id when no live id is supplied (legacy callers).
    const args = ['--session-id', liveSessionId || sessionId, ...claudePermissionArgs(permissionMode)];
    if (model) args.push('--model', model);
    if (effort) args.push('--effort', effort);
    if (autoCompactTokens) args.push('--autocompact', autoCompactTokens);
    for (const d of addDirs) args.push('--add-dir', d);
    args.push(...remoteControlArgs(remoteControl));
    args.push(...disallowedToolsArgs(disallowedTools));
    return launchEnvGuard(launchContext, shellQuote) + withCleanClaudeEnv(buildInnerCommand({ args, intent, sessionId, worktree, workflow, spawnedBy, launchContext, disabledSkills }));
  },

  buildResume({ toolRefreshNote, sessionId, resumeId, addDirs = [], effort, permissionMode, autoCompactTokens, workflow = false, intent = '', spawnedBy, launchContext, disabledSkills, remoteControl, disallowedTools }) {
    // Plain --resume continues the conversation in place under its own id (no
    // --fork-session), so the live id stays equal to resumeId and the transcript
    // grows rather than duplicating. Safe because resume() kills the old tmux first.
    // A scheduled resume may carry an `intent` to queue as the first prompt
    // (buildInnerCommand appends it after `--`); empty for an interactive resume.
    // effort is re-threaded here because it is NOT transcript-restored on resume.
    const args = ['--resume', resumeId, ...claudePermissionArgs(permissionMode)];
    for (const d of addDirs) args.push('--add-dir', d);
    if (effort) args.push('--effort', effort);
    if (autoCompactTokens) args.push('--autocompact', autoCompactTokens);
    args.push(...remoteControlArgs(remoteControl));
    args.push(...disallowedToolsArgs(disallowedTools));
    const resumeIntent = toolRefreshNote && intent.trim() ? `${toolRefreshNote}\n\n${intent}` : intent;
    return launchEnvGuard(launchContext, shellQuote) + withCleanClaudeEnv(buildInnerCommand({ toolRefreshNote: intent.trim() ? undefined : toolRefreshNote, args, intent: resumeIntent, sessionId, workflow, spawnedBy, launchContext, disabledSkills }));
  },

  buildFork({ sessionId, liveSessionId, sourceId, addDirs = [], model, effort, permissionMode, autoCompactTokens, intent = '', launchContext, disabledSkills, disallowedTools }) {
    // Branch the source conversation into a *new* id we choose (liveSessionId), so
    // the fork's conversation is known at launch and lives under its board id — no
    // phantom, so the fork is resumable. Memory/identity stays on the card id.
    const args = ['--resume', sourceId, '--fork-session'];
    if (liveSessionId) args.push('--session-id', liveSessionId);
    args.push(...claudePermissionArgs(permissionMode));
    for (const d of addDirs) args.push('--add-dir', d);
    if (model) args.push('--model', model);
    if (effort) args.push('--effort', effort);
    if (autoCompactTokens) args.push('--autocompact', autoCompactTokens);
    args.push(...disallowedToolsArgs(disallowedTools));
    return launchEnvGuard(launchContext, shellQuote) + withCleanClaudeEnv(buildInnerCommand({ args, intent, sessionId, launchContext, disabledSkills }));
  },

  // Claude is given its id at launch, so the live id is the board id.
  async discoverLiveId({ sessionId }) { return sessionId; },

  readLive({ pid } = {}) { return pid ? liveState(pid) : null; },
  analyze(liveSid, opts) { return analyze(liveSid, undefined, opts); },
  graphAnalysis(liveSid, opts, enrich) { return enrich ? enrich(liveSid, opts) : null; },
  listResumable(excludeIds, opts) { return listResumable(excludeIds, opts); },
  activityInRange(liveSid, startMs, endMs, dir) { return activityInRange(liveSid, startMs, endMs, dir); },
  transcriptPath(liveSid, dir) { return findTranscript(liveSid, dir); },
};
