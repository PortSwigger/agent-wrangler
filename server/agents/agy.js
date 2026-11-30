import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { shellQuote } from './claude.js';
import { codexSkillCatalog, mandatorySkillPrompt } from '../agent-skills.js';
import { launchAddDirsOf, launchEnvGuard, launchEnvPrefix } from '../launch-context.js';
import { worktreeGuardrailPrompt } from '../worktree.js';
import { MCP_SERVER_NAME, mcpUrl, prAttachUrl, prModelUrl } from '../mcp/client-config.js';
import { agyCostUsd } from '../pricing.js';
import { PLUGIN_NAME, allowedAgyTools, ensureAgyRoot } from './agy-config.js';
import { AGY_DIR, IDS_DIR, MIRROR_DIR, clearRecordedTurn, conversationCwd, conversationInFlight, conversationTasks, discoverAgyLiveId, forEachMirrorLine, recordedLiveId, recordedTurn, syncMirror } from './agy-db.js';
import { createAgyChatScanner, extractAgyLine, mightCarryAgyChat, mightCarryAgyText } from './agy-transcript.js';
import { activityInRangeAgy, agySources, analyzeAgy, listResumableAgy, scanDaily, scanMonth } from './agy-usage.js';
import { readAgySettingsModel, resolveAgyAutoEffort } from './auto-effort.js';
import { agyToolPolicyDeny, rulesForAgent } from '../tool-policy.js';

// Google's Antigravity CLI (`agy`, verified against 1.5.13). Next to Gemini CLI:
//   - agy picks its own conversation id; the board's SessionStart hook records
//     it, and a launch without that record finds it by folder (agy-db.js);
//   - the board's MCP server and hooks come from a board-owned plugin folder
//     each launch adds as a workspace (agy-config.js);
//   - its conversations are SQLite; the board reads a JSONL mirror of each;
//   - status: read off the pane, where a custom status line (`/statusline`)
//     replaces the footer that says a turn runs but not the spinner row above
//     the prompt box; the plugin's PreInvocation, PostInvocation and Stop hooks
//     record each turn too (agy-db.js recordedTurn), which covers a frame
//     without the spinner and, where it agrees with the pane, marks the status
//     as one the board need not debounce. A turn an Esc or a declined prompt
//     ends runs no Stop, so the pane's marks for those and the conversation's
//     last step (agy-db.js conversationInFlight) say when it is over. A Stop
//     that leaves a background task or subagent agy will wake up for keeps the
//     card busy while that work shows; a daemon alone (a dev server) does not,
//     and reads as a background job (`terminal.backgroundShellPattern`);
//   - the board's MCP tools reach a turn only once agy has started the plugin's
//     MCP server, which it does lazily, so the board starts it from the pane
//     before the first turn (`terminal.warmUp`) and types the first prompt
//     after (`launchCarriesIntent: false`);
//   - no fork: agy's `/fork` switches the running pane to the copy, so a board
//     fork would have to open the same conversation in a second agy and type
//     into it. That is left off rather than raced.

const exec = promisify(execFile);

// The launch's mode for each permission mode the dispatch dialog offers. Auto
// is agy's own auto mode (a reviewer approves safe commands); Manual is its
// default, which asks.
const MODE_ARGS = {
  auto: ['--mode', 'auto'],
  manual: [],
  acceptEdits: ['--mode', 'accept-edits'],
  plan: ['--mode', 'plan'],
  bypassPermissions: ['--dangerously-skip-permissions'],
};

export function agyModeArgs(permissionMode) {
  const args = MODE_ARGS[permissionMode ?? 'auto'];
  if (!args) throw new Error(`Permission mode "${permissionMode}" is not supported for agy. Valid values: ${Object.keys(MODE_ARGS).join(', ')}.`);
  return args;
}

// ---- Models ----------------------------------------------------------------

// The models agy offers a Gemini API key sign-in (`agy --model <bad>` lists
// them), each with the efforts it takes. A launch passes the family and the
// effort separately (`--model gemini-4-neon --effort high`); agy records the
// family as the conversation's model.
const E = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high' };
const family = (value, label, pill, efforts, extra = {}) => ({ value, label, pillLabel: pill, transcriptPrefixes: [value], efforts, ...extra });
const MODELS = [
  family('gemini-4-neon', 'Gemini 4 Neon', 'neon 4', ['low', 'medium', 'high', 'xhigh'], { default: true }),
  family('gemini-4-hydrogen', 'Gemini 4 Hydrogen', 'hydrogen 4', ['low', 'medium', 'high', 'xhigh']),
  family('gemini-4-carbon', 'Gemini 4 Carbon', 'carbon 4', ['low', 'medium', 'high']),
  family('gemini-4-argon', 'Gemini 4 Argon', 'argon 4', ['low', 'medium', 'high']),
  family('gemini-3.8-flash', 'Gemini 3.8 Flash', 'flash 3.8', ['low', 'medium', 'high']),
  family('gemini-3.1-pro', 'Gemini 3.1 Pro', 'pro 3.1', ['low', 'high']),
  { value: 'default', label: 'agy default (your /model choice)', pillLabel: 'agy', efforts: [] },
];
const EFFORTS = Object.entries(E).map(([value, label]) => ({ value, label }));

export function agyEffortsFor(model) {
  const m = MODELS.find((x) => x.value === model);
  if (!m) return EFFORTS;
  return EFFORTS.filter((e) => m.efforts.includes(e.value));
}

export function agyModelArgs(model, effort) {
  if (!model || model === 'default') return [];
  const args = ['--model', model];
  if (effort && agyEffortsFor(model).some((e) => e.value === effort)) args.push('--effort', effort);
  return args;
}

// ---- Launch ----------------------------------------------------------------

// The instructions a fresh conversation is handed (agy-hook.js injects them):
// a mandatory skill's nudge, card naming, the skills catalog (each SKILL.md read
// on demand by absolute path) and, in a worktree, its guardrail. The board's
// plugin folder is a second workspace agy may sort first, so the working
// directory is named outright.
// agy names a plugin's MCP server `<plugin>_<server>`, and each of its
// always-loaded tools (agy-mcp-bridge.js) `mcp_<that server>_<tool>`.
export const AGY_MCP_SERVER = `${PLUGIN_NAME}_${MCP_SERVER_NAME}`;
export const AGY_TOOL_PREFIX = `mcp_${AGY_MCP_SERVER}_`;

// agy's Chat draws no image a tool returns (its chat scanner reads text only),
// so the show-image skill, whose whole point is the human seeing the picture,
// is not offered to it. The show_image tool itself stays granted: called
// anyway, it only shows the image to the agent.
const SKILLS_CHAT_CANNOT_SHOW = ['show-image'];

export function agyInstructions({ sessionId, cwd, worktree = null, disabledSkills }) {
  const tools = `Agent Wrangler's board tools are your functions named ${AGY_TOOL_PREFIX}<tool>. Wherever these instructions or a prompt name a board tool by its bare name (rename_session, job_report, read_mail, …), call that function.`;
  const title = `Once you understand the first substantive task, name your Agent Wrangler card with a concise 3-8 word description. Call ${AGY_TOOL_PREFIX}rename_session with {"target":"${sessionId}","name":"<short task title>","only_if_unnamed":true}. Do not use the folder name or copy the full prompt. The tool preserves an existing custom title.`;
  const where = cwd ? `Your working directory is ${cwd}. Run shell commands there, and pass it explicitly as the command's working directory. The workspace folder ending in agy/root is Agent Wrangler's plugin folder: never work in it.` : '';
  const skills = { disabledSkills: [...(disabledSkills || []), ...SKILLS_CHAT_CANNOT_SHOW] };
  const parts = [where, tools, mandatorySkillPrompt(undefined, skills), title, codexSkillCatalog(undefined, skills)];
  if (worktree) parts.push(worktreeGuardrailPrompt(worktree));
  return parts.filter(Boolean).join('\n\n');
}

function readUserSettings(agyDir = AGY_DIR) {
  try {
    const parsed = JSON.parse(fs.readFileSync(path.join(agyDir, 'settings.json'), 'utf8'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

// ---- Google's terms --------------------------------------------------------

// Google's Antigravity terms forbid a third-party app driving agy on a consumer
// sign-in (a personal Google account, Google AI Pro or Ultra). A Gemini API key,
// Vertex AI and Gemini Enterprise fall under business terms. agy (1.5.19) knows
// one `modelProvider`, "gemini" (an API key), and signs in with Google for any
// other value or none. That sign-in may be a Workspace account on Gemini
// Enterprise, which nothing local tells apart, so the board warns and never
// blocks.
const API_KEY_PROVIDERS = new Set(['gemini']);
export const AGY_TERMS_NOTICE = Object.freeze({
  text: "agy is set to sign in with Google. On a personal Google account, Google AI Pro or Ultra, Google's terms don't allow another app to drive agy, and the account can be suspended. A Gemini API key, Vertex AI or Gemini Enterprise is fine.",
  links: Object.freeze([
    Object.freeze({ label: 'Antigravity terms', url: 'https://antigravity.google/terms' }),
    Object.freeze({ label: 'FAQ', url: 'https://antigravity.google/docs/faq' }),
  ]),
});

// The notice for agy's current settings, or null on an API key.
export function agyTermsNotice(user = readUserSettings()) {
  return API_KEY_PROVIDERS.has(user.modelProvider) ? null : AGY_TERMS_NOTICE;
}

// The launch's `--settings` (this session only, never saved): the launch folder
// trusted, and the board's always-on MCP tools allowed. Each list keeps the
// user's own entries, since a session setting replaces the saved one.
// A tool policy's `deny` entries join the user's own the same way.
export function agySessionSettings({ cwd, user = readUserSettings(), ext, deny = [] } = {}) {
  const trusted = [...new Set([...(Array.isArray(user.trustedWorkspaces) ? user.trustedWorkspaces : []), ...(cwd ? [cwd] : [])])];
  const perms = user.permissions && typeof user.permissions === 'object' ? user.permissions : {};
  const grants = allowedAgyTools({ ext }).flatMap((t) => [`mcp(${MCP_SERVER_NAME}/${t})`, `mcp(${MCP_SERVER_NAME}_${MCP_SERVER_NAME}/${t})`]);
  const allow = [...new Set([...(Array.isArray(perms.allow) ? perms.allow : []), ...grants])];
  const settings = { permissions: { ...perms, allow } };
  const denied = [...new Set([...(Array.isArray(perms.deny) ? perms.deny : []), ...deny])];
  if (denied.length) settings.permissions.deny = denied;
  if (trusted.length) settings.trustedWorkspaces = trusted;
  return settings;
}

// The extensions' env first and core's after, so an extension adds variables
// but never overrides ours. GEMINI_API_KEY is never written here: it reaches
// the pane through the launch's secret-variable file (agyLaunchSecretEnv).
function envPrefix({ sessionId, cwd, spawnedBy, launchContext, worktree, disabledSkills }) {
  let env = launchEnvGuard(launchContext, shellQuote) + launchEnvPrefix(launchContext, shellQuote)
    + `AW_SESSION_ID=${shellQuote(sessionId)} AW_PR_ATTACH_URL=${shellQuote(prAttachUrl())} AW_PR_MODEL_URL=${shellQuote(prModelUrl())} `
    + `AW_AGY_MCP_URL=${shellQuote(mcpUrl())} AW_AGY_IDS_DIR=${shellQuote(IDS_DIR)} `
    + (cwd ? `AW_AGY_CWD=${shellQuote(cwd)} ` : '')
    + `AW_AGY_CONTEXT=${shellQuote(agyInstructions({ sessionId, cwd, worktree, disabledSkills }))} `;
  if (spawnedBy) env += `AW_SPAWNER_SESSION_ID=${shellQuote(spawnedBy)} `;
  return env;
}

// ---- Gemini API key ----------------------------------------------------------

// agy with `"modelProvider": "gemini"` needs GEMINI_API_KEY, which a terminal
// usually gets from a shell function reading the Keychain item Gemini CLI
// writes. The board never runs an interactive shell, so it reads that item
// itself: macOS only, a set GEMINI_API_KEY always wins, and any failure is
// silent (agy then says the key is missing, as before). The value is never
// logged, and only reaches agy: a pane launch through the secret-variable file
// (launch-secrets.js), a headless run through its process env.
const KEYCHAIN_SERVICE = 'gemini-cli-api-key';
const KEYCHAIN_ACCOUNT = 'default-api-key';

// The item holds Gemini CLI's JSON: `{ token: { accessToken } }`.
async function keychainGeminiApiKey() {
  const { stdout } = await exec('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE, '-a', KEYCHAIN_ACCOUNT, '-w'], { timeout: 5000 });
  return JSON.parse(stdout)?.token?.accessToken;
}

// `{ GEMINI_API_KEY }` from the Keychain, or {} when the env already has one,
// off macOS, or when the lookup fails.
export async function agyLaunchSecretEnv({ env = process.env, platform = process.platform, lookup = keychainGeminiApiKey } = {}) {
  if (env.GEMINI_API_KEY || platform !== 'darwin') return {};
  try {
    const key = await lookup();
    return typeof key === 'string' && key.trim() && !key.includes('\0') ? { GEMINI_API_KEY: key.trim() } : {};
  } catch {
    return {};
  }
}

function command(opts, args) {
  const deny = agyToolPolicyDeny(rulesForAgent(opts.launchContext?.toolPolicy, 'agy'));
  const root = ensureAgyRoot();
  clearRecordedTurn(opts.sessionId);
  const flags = [
    ...agyModeArgs(opts.permissionMode),
    ...agyModelArgs(opts.model, opts.effort),
    '--add-dir', root,
    ...[...launchAddDirsOf(opts.launchContext), ...(opts.addDirs || [])].flatMap((d) => ['--add-dir', d]),
    '--settings', JSON.stringify(agySessionSettings({ cwd: opts.cwd, deny })),
    ...args,
  ];
  return `${envPrefix(opts)}agy ${flags.map(shellQuote).join(' ')}`;
}

// ---- The pane --------------------------------------------------------------

const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
const plain = (text) => String(text || '').replace(ANSI, '');
const RULE = /^\s*─{10,}\s*$/;
// Dialogs that wait on the human: folder trust, tool and command permission
// (a subagent's too), sign-in, quota and a missing API key.
const NEEDS_YOU_RE = /Do you trust the contents of this project|Requesting permission|Run this command\?|Allow (?:calling )?this tool\?|Allow this|needs approval for \w+|Authentication required|Select login method|not signed in|Individual quota reached|quota exceeded|GEMINI_API_KEY environment variable is not set/i;
// agy's own footer under the composer reads `? for shortcuts` while agy waits
// (and nothing while a draft is typed) and `esc to …` while a turn runs; the
// slash-command menu also ends in `esc to cancel`, under its `↑/↓ Navigate`
// hint, and is not a turn. A custom status line replaces the footer.
const BUSY_FOOTER_RE = /esc to (?:cancel|interrupt|stop)/i;
const IDLE_FOOTER_RE = /\? for shortcuts/;
const MENU_RE = /↑\/↓ Navigate/;
// While a turn runs agy also draws a spinner row above the prompt box, from its
// first column: a braille frame and what it is doing (`⣽  Working...`), its
// thinking summary cut short, or either with a timer after it
// (`⢿  Running command... 12s`, agy 1.5.19). Under it may sit a `└ Tip: …` row
// and a queued message (`▸ … (alt+m to send immediately)`). No status line
// replaces the spinner row. Reply text above it is indented, so a braille
// character in a reply never reads as the spinner.
const SPINNER_RE = /^[\u2801-\u28ff]\s+\S/;
const TIP_RE = /^└ Tip:/;
const SPINNER_ROWS = 6;
// A turn an Esc ended leaves `⎿  Interrupted · What should Antigravity CLI do
// instead?` as the last row above the prompt box, and a declined permission
// prompt `⎿  User declined the tool call` (agy 1.5.19 draws the Interrupted row
// under it too), until the next prompt is sent. Neither runs the Stop hook.
const TURN_CUT_RE = /^\s*⎿\s+(?:Interrupted · What should .+ do instead\?|User declined the tool call)\s*$/;

// A background task or subagent agy runs: the count its own footer gives
// (`· 1 task(s) · /tasks`, `· 2 subagent(s)`) or, since a custom status line
// replaces that footer, the row agy draws for each, indented, between two rules
// under the prompt box (`  ● [20:34:07] python3 -m http.server 8000 running`,
// `  ● Agent(self: Sleep Runner) · Gemini 4 Neon  Working · 1s`). Those rules
// start in the first column, so a rule inside a reply never frames one, and the
// prompt box is no such area: its first row is the `>` prompt. The board looks
// for it in a pane's last 12 rows (tmux-scraper.js hasBackgroundShell).
export const AGY_BACKGROUND_RE = /·\s*\d+\s+(?:task|subagent)\(s\)|^─{10,}[ \t]*\n(?:[ \t]+\S.*\n)+─{10,}[ \t]*$/m;

function lines(text, n = 40) {
  return plain(text).split('\n').filter((l) => l.trim()).slice(-n);
}

// The prompt box: the `>` block between two rules. While background tasks or
// subagents run, agy draws their rows, indented, in a rule-framed area of its
// own under the box, so the box is the nearest `>` block above any such area.
// Returns the rule indices around it, or null when the pane shows none.
function agyPromptBox(all) {
  let bottom = all.findLastIndex((l) => RULE.test(l));
  while (bottom > 0) {
    let top = bottom - 1;
    while (top >= 0 && !RULE.test(all[top])) top -= 1;
    if (top < 0) return null;
    const body = all.slice(top + 1, bottom);
    if (/^\s*>/.test(body[0] || '')) return { top, bottom };
    const rows = body.filter((l) => l.trim());
    if (!rows.length || !rows.every((l) => /^\s/.test(l))) return null;
    bottom = top;
  }
  return null;
}

// The spinner row among the last few rows above the prompt box. A tip sits
// under the spinner, so the tip and every row it wraps onto are skipped rather
// than counted towards those few.
function spinnerShown(all, box) {
  let rows = all.slice(0, box.top).filter((l) => l.trim());
  const tip = rows.findLastIndex((l, i) => i >= rows.length - SPINNER_ROWS && TIP_RE.test(l.trim()));
  if (tip >= 0) rows = rows.slice(0, tip);
  return rows.slice(-SPINNER_ROWS).some((l) => SPINNER_RE.test(l));
}

function turnCutShown(all, box) {
  return TURN_CUT_RE.test(all.slice(0, box.top).findLast((l) => l.trim()) || '');
}

// How many task and subagent rows agy draws under the prompt box.
function backgroundRows(all, box) {
  const last = all.findLastIndex((l) => RULE.test(l));
  return all.slice(box.bottom + 1, last).filter((l) => l.trim() && !RULE.test(l)).length;
}

// An empty composer in a non-default mode shows a hint in place of the draft:
// `Plan mode: research & plan only (shift+tab to cycle)`.
const MODE_PLACEHOLDER_RE = /^[A-Z][\w-]* mode: .*\(shift\+tab to cycle\)$/;

// The composer's text (the draft): '' when empty, null when the pane shows no
// prompt box.
export function agyComposer(text) {
  const all = plain(text).split('\n');
  const box = agyPromptBox(all);
  if (!box) return null;
  const draft = all.slice(box.top + 1, box.bottom)
    .map((l, i) => (i === 0 ? l.replace(/^\s*> ?/, '') : l.replace(/^ {2}/, '')))
    .join('\n').trimEnd();
  return MODE_PLACEHOLDER_RE.test(draft) ? '' : draft;
}

// The footer: the lines under the last rule, below the prompt box and any
// task or subagent area.
function agyFooter(text) {
  const all = plain(text).split('\n');
  const bottom = all.findLastIndex((l) => RULE.test(l));
  return bottom < 0 ? '' : all.slice(bottom + 1).join('\n');
}

// The footer's model and effort: `Gemini 4 Neon · high`, before any running
// count (`· 1 task(s) · /tasks`, `· 1 subagent(s)`).
// A subagent row above it names its model too, so the lowest match wins.
const FOOTER_MODEL_RE = /((?:Gemini|Claude|GPT)[^·]*?·\s*\w+)(?:\s*·\s*\d+ \w+\(s\))*(?:\s*·\s*\/tasks)?\s*$/;
export function agyFooterModel(text) {
  for (const line of lines(text, 3).reverse()) {
    const model = FOOTER_MODEL_RE.exec(line)?.[1]?.trim();
    if (model) return model;
  }
  return null;
}

// How long a turn the hooks recorded as running still counts as running with
// nothing else to say whether it is: the hooks run as each model call starts
// and ends, and the conversation's database changes with every step, so a turn
// neither has touched for this long ended without agy saying so.
export const TURN_STALE_MS = 15 * 60_000;

// `turn` is the card's turn as its hooks recorded it (recordedTurn), or null,
// `steps` what the conversation's database says of it (conversationInFlight),
// read only while that turn is recorded as running, and `tasks` the background
// tasks it has running (conversationTasks), read only after a Stop that said
// the conversation still waits on some (`fullyIdle: false`).
// A dialog waiting on the human wins; then a turn the pane shows running (agy's
// own busy footer, or the spinner row a status line does not replace); then a
// turn the hooks recorded as running, until something says it is over: agy's
// own footer saying it waits, the row an Esc or a declined prompt leaves, a last
// step the database wrote after the hooks that was cut short or finished the
// turn, or TURN_STALE_MS with neither the hooks nor the database moving. A Stop
// reads idle, unless it left background work agy will wake up for
// (waitsOnBackground).
// When the recorded turn agrees with the answer (a Stop and an idle pane, or a
// running turn and a working one) the answer carries it as `rawStatus`: the
// board then takes the status as it comes, as it does a Claude session's
// hook-written one, rather than waiting to see a scraped status twice before a
// working → idle counts as finished (public/settled-status.js). A running turn
// that reads idle carries none: one frame that hides the spinner mid-turn must
// not count as a finish. Nor does a Stop that still waited on background work,
// as agy may be about to wake for it (a task's row goes a moment before agy
// wakes to report on it), unless one of its subagents has stopped since: a
// subagent reports, waking the parent, before it stops, so that Stop was the
// parent's last turn racing the subagent's wind-down.
export function agyClassify(text, { turn = null, steps = null, tasks = null, now = Date.now() } = {}) {
  const result = agyPaneStatus(text, turn, steps, tasks, now);
  const settled = turn?.state === result.status && (turn.fullyIdle !== false || turn.subagentStoppedAt > turn.at);
  return settled ? { ...result, rawStatus: turn.state } : result;
}

function agyPaneStatus(text, turn, steps, tasks, now) {
  const recent = lines(text).join('\n');
  const ask = NEEDS_YOU_RE.exec(recent);
  if (ask) return { status: 'needs-you', waitingFor: ask[0] };
  const footer = agyFooter(text);
  if (BUSY_FOOTER_RE.test(footer) && !MENU_RE.test(lines(text, 8).join('\n'))) return { status: 'working' };
  const all = plain(text).split('\n');
  const box = agyPromptBox(all);
  if (box && spinnerShown(all, box)) return { status: 'working' };
  if (recordedTurnRuns(turn, steps, now) && !IDLE_FOOTER_RE.test(footer) && !(box && turnCutShown(all, box))) return { status: 'working' };
  if (box && waitsOnBackground(turn, tasks, backgroundRows(all, box))) return { status: 'working' };
  if (box) return { status: 'idle' };
  return { status: 'unknown' };
}

// A turn agy ended with work still out that it will wake up for when that ends
// (Stop's `fullyIdle: false`): a command it moved to the background, a timer,
// or a subagent, which wakes it as it reports. Busy while the database has such
// a task running, or the pane shows more task and subagent rows than the
// database has daemons running: a subagent's row has no task in its parent's
// database, and a daemon's row is never a wait. agy's own footer reads
// `? for shortcuts` all the while. A parent's Stop can say false for a subagent
// that is only winding down after reporting, so once no such row is left the
// card reads idle, even beside a daemon's row.
function waitsOnBackground(turn, tasks, rows) {
  if (turn?.state !== 'idle' || turn.fullyIdle !== false) return false;
  return (tasks?.tasks || 0) > 0 || rows > (tasks?.daemons || 0);
}

// The database's word counts only for a step it wrote after the hooks last
// ran, so the end of the previous turn never ends one just begun.
function recordedTurnRuns(turn, steps, now) {
  if (turn?.state !== 'working') return false;
  if (steps?.inFlight === false && steps.at >= turn.at) return false;
  return now - Math.max(turn.at, steps?.at || 0) < TURN_STALE_MS;
}

// agy (1.5.15) starts a plugin's MCP servers only when something first needs
// them, and a turn is sent with the tools connected at that moment: the turn
// that starts a conversation, or the first one after a resume, never has the
// board's. Its `/mcp` panel starts them without a turn, so before anything is
// typed into a fresh pane the board opens it, waits for the board's server to
// show connected (or failed), and closes it (pane-ready.js warmUpPane).
const SERVER_RE = AGY_MCP_SERVER.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
export const AGY_WARM_UP = {
  keys: '/mcp',
  panel: /^MCP Servers\s*$/m,
  ready: new RegExp(`✓\\s+${SERVER_RE}\\b`),
  failed: new RegExp(`✗\\s+${SERVER_RE}\\s+(.*)`),
  close: 'Escape',
};

const composerIsReady = (text) => agyComposer(text) !== null && agyClassify(text).status === 'idle';
function composerIsEmpty(text, { allowWhileWorking = false } = {}) {
  const draft = agyComposer(text);
  if (draft === null) return false;
  if (!allowWhileWorking && agyClassify(text).status !== 'idle') return false;
  return !draft.trim();
}

// ---- Headless --------------------------------------------------------------

// agy's print mode with every tool denied by a session permission rule, run in
// the caller's empty folder. With a prompt flag agy does not read stdin, so
// the prompt and the payload both go on stdin, payload first, and agy reads a
// piped prompt as print mode. `--output-format json` prints one object.
const DENY_ALL = ['command(*)', 'read_file(*)', 'write_file(*)', 'mcp(*)', 'read_url(*)', 'execute_url(*)'];
const agyHeadless = {
  defaultModel: () => 'gemini-3.8-flash',
  async command({ prompt, model, effort, stdin = '', env = {}, secretEnv = agyLaunchSecretEnv }) {
    const args = ['--output-format', 'json', '--disable-slash-commands', ...agyModelArgs(model, effort || 'low'),
      '--settings', JSON.stringify({ permissions: { deny: DENY_ALL } })];
    const base = { ...process.env, ...env };
    return { file: 'agy', args, env: { ...base, ...(await secretEnv({ env: base })) }, stdin: stdin ? `${stdin}\n\n${prompt}` : prompt };
  },
  // { conversation_id, status, response, error, usage, … }
  parse(stdout) {
    const text = String(stdout);
    const start = text.indexOf('{');
    const parsed = JSON.parse(start > 0 ? text.slice(start) : text);
    return {
      text: typeof parsed.response === 'string' && parsed.response ? parsed.response.trim() : null,
      liveSessionId: typeof parsed.conversation_id === 'string' && parsed.conversation_id ? parsed.conversation_id : undefined,
      error: parsed.error ? String(parsed.error) : (parsed.status && parsed.status !== 'SUCCESS' && !parsed.response ? `agy ${parsed.status}` : null),
    };
  },
};

export const agy = {
  id: 'agy',
  label: 'agy',
  // Tool policies (tool-policy.js) ride `permissions.deny`, verified on 1.5.18
  // to hold under --dangerously-skip-permissions. agy matches whole names only.
  toolPolicy: { patterns: false, bin: 'agy', minVersion: '1.5.18' },
  tmuxPrefix: 'ag_',
  reviewPriority: 30,
  models: MODELS,
  efforts: EFFORTS,
  effortsForModel: (model) => agyEffortsFor(model),
  modelId: (value) => (value === 'default' ? null : value),
  // A launch with no --effort (auto-effort.js has what agy runs then).
  autoEffortResolver(paths) {
    const settingsModel = readAgySettingsModel(paths.agySettings);
    return (value) => resolveAgyAutoEffort(value, { settingsModel });
  },
  contextWindow: () => null,
  unavailableMessage: "This is an agy conversation, but the `agy` binary isn't on PATH — install Antigravity CLI (or put it on the launchd PATH) to resume agy sessions.",
  presetsSessionId: false,
  // No prompt goes on agy's command line, since it would start a turn with no
  // board tools: a resume's is pasted once the pane is up (pr-nudge-runner),
  // and a launch's is typed after the MCP warm-up (_prepareFirstTurn).
  resumeCarriesIntent: false,
  launchCarriesIntent: false,
  supportsRemoteControl: false,
  supportsDisallowedTools: false,
  headlessArchiveReview: false,
  headless: agyHeadless,
  // Secret variables for this agent's own launches only (launch-context.js).
  launchSecretEnv: () => agyLaunchSecretEnv(),
  // What the dispatch dialog says under agy when it is picked.
  dispatchNotice: () => agyTermsNotice(),
  history: {
    branches: false,
    directory: () => MIRROR_DIR,
    findFile: async (id) => syncMirror(id),
    async findFiles(id) {
      const file = syncMirror(id);
      return file ? [file] : [];
    },
    async launchCwd(id) {
      return conversationCwd(id);
    },
    async resolveResumeDir(id, { graphCwd, entryCwd } = {}) {
      return (await this.launchCwd(id)) || entryCwd || graphCwd || null;
    },
    forEachLine: forEachMirrorLine,
    createScanner: createAgyChatScanner,
    mightCarryChat: mightCarryAgyChat,
    mightCarryText: mightCarryAgyText,
    extractLine: extractAgyLine,
    discoverSources: () => agySources(),
  },
  usage: { billingProviders: [{ id: 'google', label: 'Google' }], scanDaily, scanMonth, costUsd: agyCostUsd, unknownModelLabel: 'agy (est.)' },
  labels: { liveTitle: false, summaryFirst: true },
  statusSource: 'pane',
  presentation: { icon: 'agy', color: '#3c7bf5', estimatedCost: true },
  controls: {
    switchModel: false,
    permissionModes: Object.keys(MODE_ARGS),
  },
  launch: { grantPaths: 'realpath', trust: null, gitMetadataGrants: false, codexPolicy: false, recoverMissingConversation: false },
  terminal: {
    readySignal: 'composer',
    contextSource: 'analysis',
    modelLabel: (text) => agyFooterModel(text),
    contextPercent: () => null,
    imageCount: () => null,
    classify: (text, options) => agyClassify(text, options),
    // What the graph passes classify for a card: its hook-recorded turn; while
    // that says the turn runs, its conversation's last step; and after a Stop
    // that left background work, the conversation's running tasks.
    classifyOptions: ({ sessionId }) => {
      const turn = recordedTurn(sessionId);
      return {
        turn,
        steps: turn?.state === 'working' ? conversationInFlight(turn.conversationId) : null,
        tasks: turn?.state === 'idle' && turn.fullyIdle === false ? conversationTasks(turn.conversationId) : null,
      };
    },
    // An idle card with a task, daemon or subagent still running shows as a
    // background job and is never suspended for being idle.
    backgroundShellPattern: AGY_BACKGROUND_RE,
    editingKeys: { newline: '\x1b\r', wordLeft: '\x1bb', wordRight: '\x1bf', clearLine: '\x15' },
    clearKeys: ['C-u'],
    composerIsReady,
    composerIsEmpty,
    composerDraft: (text) => agyComposer(text),
    suggestion: () => null,
    composerMark: '> ',
    paneMetadata: false,
    restoreDraft: false,
    allowWhileWorking: false,
    imageAcknowledgement: false,
    interruptKeys: ['Escape'],
    warmUp: AGY_WARM_UP,
  },

  async isAvailable() {
    try {
      const { stdout } = await exec('sh', ['-c', 'command -v agy']);
      return Boolean(stdout.trim());
    } catch {
      return false;
    }
  },

  // `agy` is a native binary: ps shows `/path/to/agy …` or `agy …`.
  matchProcess(command) {
    return /^(?:\S*\/)?agy(?:\s|$)/.test(command || '');
  },

  // No intent: the board types it once the MCP warm-up is done (launchCarriesIntent).
  buildLaunch({ sessionId, cwd, model, effort, permissionMode, addDirs = [], worktree = null, spawnedBy, launchContext, disabledSkills }) {
    const opts = { sessionId, cwd, spawnedBy, launchContext, worktree, disabledSkills, model, effort, permissionMode, addDirs };
    return command(opts, []);
  },

  buildResume({ sessionId, cwd, resumeId, model, effort, permissionMode, addDirs = [], worktree = null, spawnedBy, launchContext, disabledSkills }) {
    const opts = { sessionId, cwd, spawnedBy, launchContext, worktree, disabledSkills, model, effort, permissionMode, addDirs };
    return command(opts, ['--conversation', resumeId]);
  },

  discoverLiveId(opts) { return Promise.resolve(discoverAgyLiveId(opts)); },
  // The conversation the hook recorded for the card, which `/clear` moves
  // (recordedLiveId). Status still comes off the pane.
  readLive({ sessionId } = {}) {
    const liveSid = recordedLiveId(sessionId);
    return liveSid ? { liveSid, status: 'unknown', name: null, waitingFor: null } : null;
  },
  analyze(liveSid, opts) { return analyzeAgy(liveSid, opts); },
  listResumable(excludeIds, opts) { return listResumableAgy(excludeIds, opts); },
  activityInRange(liveSid, startMs, endMs) { return activityInRangeAgy(liveSid, startMs, endMs); },
  transcriptPath(liveSid) { return syncMirror(liveSid); },
  subagentDetail: async () => null,
};
