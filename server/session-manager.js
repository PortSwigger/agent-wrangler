import { permissionModeError, runtimePermissionModeError } from './agents/permission-mode.js';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { discoverClaudeSessions, tmuxesForSession, codexUpdateState, capturePane, classifyPane, claudeBackgroundShellCount } from './tmux-scraper.js';
import { liveState as claudeLiveState } from './claude-paths.js';
import { buildInnerCommand, withCleanClaudeEnv, shellQuote } from './agents/claude.js';
import { adapterFor, adapterForTmux, agentError, isOwnedTmux, discoveryFloor, supportsRemoteControl, supportsDisallowedTools } from './agents/index.js';
import { runtimeFor, findRuntime, relaunchRefusal, runtimeAgentError, takesStatusEvents, DEFAULT_RUNTIME } from './runtimes/index.js';
import { launchRefusal } from './runtimes/offer.js';
import { hasLocation, atLocation, sameLocation, checkRef, openLocation, withLocationReads, locationIdleMs, locationCodexId } from './locations/index.js';
import { checkLocationBranch, renameLocationBranchText } from './locations/repos.js';
import { containerIdFor, launchDirDest } from './runtimes/devcontainer.js';
import { createWorktree, slugFromIntent, renameBranch, WorktreeError, gitDirs, repoRootOf, isValidBranchName, sanitizeBranch } from './worktree.js';
import { launchCwd, findTranscript, backgroundShellActivity } from './transcript-reader.js';
import { DATA_DIR } from './data-dir.js';
import { MEMORY_DIR } from './extensions/builtin/task-memory/memory-store.js';
import { paneCommand } from './launch-script.js';
import { PaneSizeMemory } from './pane-size.js';
import { configureInstanceSocket, tmuxSocketArgs, socketsToScan, socketForEntry } from './tmux-socket.js';
import { resolveInstanceSocket, trustCodexLaunchCwd, trustClaudeLaunchCwd, codexPolicyDefaults } from './config-store.js';
import { TOOL_REFRESH_NOTE } from './extensions/tool-fingerprint.js';
import { cleanCodexPolicy, codexApprovalPolicyError } from './extensions/codex-policy.js';
import { ensureCodexTrust } from './codex-trust.js';
import { ensureClaudeTrust, mirrorWorktreeTrust, ensureLoginClaudeTrust, ownedAddDirs } from './claude-trust.js';
import { launchEnvOf, launchSecretEnvOf, withoutSecretEnv } from './launch-context.js';
import { writeSecretEnvFile } from './launch-secrets.js';
import { SESSION_TOKEN_ENV } from './mcp/client-config.js';
import { STATUS_HOOK_PATH } from './status-hooks.js';
import { writeJsonAtomic, readJsonOrLoud } from './atomic-json.js';
import { applyPrLinkStatus, fetchedAtKey, removePrLinkFrom, withFetchedAt, withoutFetchedAt } from './pr-link-status.js';
import { isLegacyWorkerWorkflow } from './workflow.js';
import { resolveTmuxBin } from './tmux-resolve.js';
import { log, logWarn, logError, humanDuration } from './log.js';
import { notePrompt, promptSourceForReason } from './prompt-ledger.js';
import { INSTALL_ENV, INSTALL_SCOPED_ENV } from './install-env.js';
import { checkGuiSession } from './gui-session.js';
import { gentleKill } from './tmux-gentle-kill.js';
import { holdPane, warmUpPane, deliverFirstPrompt, waitForComposerReady } from './pane-ready.js';
import { ToolPolicyError, rulesForAgent, toolPolicyRefusal, toolPolicyVersionRefusal } from './tool-policy.js';
import { cliVersion } from './cli-version.js';


const exec = promisify(execFile);
const MAP_FILE = path.join(DATA_DIR, 'mappings.json');

// Scratch dirs for sessions dispatched without a folder live under DATA_DIR,
// NOT inside the Agent Wrangler checkout. A scratch dir has no .git of its own, and
// readBranch walks up to the nearest enclosing repo — so keeping these inside
// the source tree made every blank-cwd session report Agent Wrangler's own branch
// (the "branch bleeding between sessions" bug). DATA_DIR isn't a git repo.
export const SESSIONS_DIR = path.join(DATA_DIR, 'sessions');

export function autoCompactTokensError(value, agent = 'claude') {
  if (value == null || value === '') return null;
  if (!Number.isInteger(value)) return 'Auto-compaction threshold must be a whole number of tokens.';
  const min = adapterFor(agent).controls.autoCompact?.min;
  if (min == null) return `Automatic compaction is not supported for ${agent}.`;
  if (value < min || value > 1000000) return `Auto-compaction threshold must be between ${min} and 1000000 tokens.`;
  return null;
}

// Env for a `tmux attach` child. Strips TMUX/TMUX_PANE so the client is never
// seen as nested — if the server itself was launched from inside a tmux those
// are inherited, and tmux then refuses with "sessions should be nested with
// care, unset $TMUX to force". Also prepends the tmux dir so node-pty finds it.
export function attachEnv(env, tmuxDir) {
  const { TMUX, TMUX_PANE, ...rest } = env;
  return { ...rest, PATH: `${tmuxDir}:${env.PATH || ''}` };
}

// Expand a leading `~` to the home dir. tmux's `-c` start-directory does NOT
// expand tilde, and silently falls back to $HOME when the path doesn't exist —
// so a user-typed `~/vcs/foo` would launch in the home dir instead. Other
// shells expand tilde before we ever see the path, but our UI input doesn't.
export function expandTilde(p) {
  if (p === '~') return os.homedir();
  if (p.startsWith('~/')) return path.join(os.homedir(), p.slice(2));
  return p;
}

// YYYYMMDDHHMMSS — human-sortable scratch-folder name.
function timestampName(d) {
  const p = (n) => String(n).padStart(2, '0');
  return d.getFullYear() + p(d.getMonth() + 1) + p(d.getDate()) + p(d.getHours()) + p(d.getMinutes()) + p(d.getSeconds());
}

function isInsideSessions(dir) {
  const rel = path.relative(SESSIONS_DIR, dir);
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

// Pure decision: which dead tmuxes are clean agent exits to auto-archive. A
// candidate qualifies iff it's an owned (`cc_`) tmux mapped to a session that
// isn't already archived and whose pane exited with status 0 (a deliberate
// /exit or a self-stopped agent). A non-zero or unknown (null) status is left
// for the existing dead-pane path so a crash/failed-resume keeps surfacing its
// output with Resume. Foreign (non-`cc_`) tmuxes are never swept. So is a clean
// exit within EARLY_EXIT_GRACE_MS of a RESUME: that is usually the agent bailing
// at startup (Codex's self-update prompt and its "conversation is open in another
// app" screen both exit 0), and archiving it hides the only explanation before
// anyone can read it. A fresh dispatch quit straight away (Ctrl+D) is still
// archived — `launchedAt` is only the resume stamp, never createdAt.
export const EARLY_EXIT_GRACE_MS = 2 * 60 * 1000;

export function archivableExits(deadEntries) {
  return deadEntries.filter(
    (d) => typeof d.tmux === 'string' && isOwnedTmux(d.tmux)
      && d.sessionId && !d.archived && d.status === 0
      && !exitedEarly(d),
  );
}

// pane_dead_time has whole-second resolution, so an instant exit can read up to
// a second before the (pre-launch) resume stamp. Anything further negative is a
// wall-clock correction, not an early exit, and falls back to archiving.
function exitedEarly({ launchedAt, diedAt }) {
  if (typeof launchedAt !== 'number' || typeof diedAt !== 'number') return false;
  const elapsed = diedAt - launchedAt;
  return elapsed > -1000 && elapsed < EARLY_EXIT_GRACE_MS;
}

// A pane that exited non-zero within LAUNCH_FAILURE_MS of its launch never got
// going: the agent CLI is missing, or bailed at startup. pane_dead_time has
// whole-second resolution, hence the second of slack before the launch stamp.
export const LAUNCH_FAILURE_MS = 30 * 1000;
export function failedLaunch({ status, launchedAt, diedAt }) {
  if (typeof status !== 'number' || status === 0) return false;
  if (typeof launchedAt !== 'number' || typeof diedAt !== 'number') return false;
  const elapsed = diedAt - launchedAt;
  return elapsed > -1000 && elapsed < LAUNCH_FAILURE_MS;
}

// The last few non-blank lines of a pane's output, on one line for the log.
export function paneTail(text, lines = 3, max = 400) {
  const tail = String(text ?? '').split('\n').map((l) => l.trim()).filter(Boolean).slice(-lines).join(' | ');
  return tail.length > max ? `…${tail.slice(-max)}` : tail;
}

// Pure decision: which dead tmuxes haven't been logged yet, for the
// one-line-per-death log. Keyed on what has already been REPORTED rather than on
// an observed alive→dead edge, which was the first attempt and is subtly wrong:
// refreshAlive abandons a whole socket when its tmux server blips (the catch that
// continues), which empties that socket's names out of `alive` — so a pane dying
// during a blind poll has no edge left to detect and would be missed not once but
// FOREVER, silently, which is precisely the case this line exists to catch. A
// reported-set has no such hole: the death is logged on the first scan that sees
// the corpse, whenever that is. Repeats are prevented by the set, not by the edge
// (see refreshAlive for the seeding and pruning that make that hold).
export function unreportedDeaths(dead, reported) {
  return [...dead].filter((name) => !reported.has(name));
}

// Pure: how a resume found the session it's about to relaunch. 'dead' is a corpse
// remain-on-exit kept (it crashed or /exit'd), 'alive' is a running pane a human
// forced a relaunch of, 'absent' is no tmux at all (suspended, reboot, never
// launched). Unmapped names read as absent, which is what they are.
export function paneStateOf(tmux, alive, dead) {
  if (!tmux) return 'absent';
  if (dead.has(tmux)) return 'dead';
  if (alive.has(tmux)) return 'alive';
  return 'absent';
}

// A long snooze (>= 1h) also reclaims a session's RAM by suspending it. A shorter
// snooze is a pure visibility hide (no resume cost on a quick re-open).
export const SUSPEND_MIN_SNOOZE_MS = 60 * 60 * 1000;

// The idle-timer threshold in ms from config. Absent => 8h (on by default — long
// enough that a session untouched this long is genuinely abandoned, so the rare
// casualty, e.g. a background dev server, is one you'd have returned to by now if
// it mattered); an explicit 0 disables the timer (null); any positive number is
// that many hours. The explicit-suspend path (suspendPending) still works when null.
export function suspendIdleMs(config = {}) {
  const h = config.suspendIdleHours;
  if (h === 0) return null;
  const hours = (typeof h === 'number' && h > 0) ? h : 8;
  return hours * 60 * 60 * 1000;
}

// The global kill switch for ALL automatic suspending — distinct from
// `suspendIdleHours: 0`, which only silences the idle timer (an explicit
// suspendPending or a long snooze still tear a session down). `suspendEnabled:
// false` disables every automatic path: the reconcile loop bails and the
// snooze handler skips its teardown, so a session is only ever suspended by a
// future deliberate user action. On by default. Keyed on the install config.
export function suspendEnabled(config = {}) {
  return config.suspendEnabled !== false;
}

// When the idle TIMER should start counting from. `lastActivity` alone is wrong
// and it cost us every freshly-resumed session: it is transcript/rollout-sourced,
// and neither agent writes anything until a turn actually runs, so a session
// resumed but not yet prompted reports the age of the CONVERSATION it reopened —
// measured 17h against a pane 46 seconds old. A booting pane classifies idle, so
// the 60s sweep tore the pane down within a minute of every single resume,
// logging "idle 16h59m" one minute after the relaunch (that nonsense number in
// the log is itself the tell). Agent-agnostic: a manually resumed Claude card was
// observed killed 13s after its relaunch. Worse than a wasted relaunch — it also
// destroyed a message the chat view had just pasted into the pane.
//
// A relaunch IS activity, so it restarts the timer: `relaunchedAt` (stamped by
// resumeEntry) and `createdAt` join `lastActivity`, newest wins. createdAt is what
// covers dispatch and — the one that matters — a FORK, whose transcript replays the
// parent's history with the parent's own timestamps, so a seconds-old fork
// otherwise inherits an ancient lastActivity. Deliberately the full idleMs rather
// than a short grace period: the relaunch is real activity, and a session someone
// resumed and has not typed into yet must not evaporate while they read it.
// Deliberately NOT folded into the graph's own `lastActivity` — that field is the
// conversation's age, which is what the board means by "idle 3h"; suspend and
// quiet-notice timers also count relaunches.
export function lastActiveAt(c) {
  const stamps = [c?.lastActivity, c?.relaunchedAt, c?.createdAt].filter((t) => typeof t === 'number');
  return stamps.length ? Math.max(...stamps) : null;
}

// The timer can also suspend a session with background shells once the adapter
// confirms there are no foreground tools and all observed activity is stale.
export function suspendableSessions(candidates, { idleMs, now }) {
  return candidates.filter((c) => {
    if (!c.managed || c.attached || c.blocked) return false;
    if (c.status !== 'idle' && !(c.status === 'working' && c.hasBackgroundShell)) return false;
    if (c.suspendPending && !c.hasBackgroundShell) return true;
    if (c.hasBackgroundShell && !Number.isFinite(c.backgroundActivityAt)) return false;
    if (c.hasTranscript && c.lastActivity == null) return false;
    const since = suspendActivityAt(c);
    const limit = c.idleMs === undefined ? idleMs : c.idleMs;
    if (limit == null || since == null) return false;
    return (now - since) >= limit;
  });
}

function suspendActivityAt(c) {
  return lastActiveAt(c.hasBackgroundShell
    ? { ...c, lastActivity: Math.max(c.lastActivity ?? 0, c.backgroundActivityAt) }
    : c);
}

// Pure: the mapping entry for a forked session. Inherits the parent's intent,
// model, and name; an explicit title (from the fork dialog) overrides the
// inherited name. The board shows a fork as `[FORK] <name>` (see withForkMark).
// `forkedFrom` records the parent board id — provenance, and the fork marker.
export function forkEntry({ short, tmux, cwd, parentEntry, parentId, name = '', createdAt }) {
  const explicit = name && name.trim();
  const entry = {
    short,
    tmux,
    cwd,
    agent: parentEntry?.agent ?? 'claude',
    intent: parentEntry?.intent || '(forked)',
    name: explicit ? name.trim() : (parentEntry?.name || undefined),
    model: parentEntry?.model ?? null,
    permissionMode: parentEntry?.permissionMode ?? 'auto',
    ...(parentEntry?.autoCompactTokens === undefined ? {} : { autoCompactTokens: parentEntry.autoCompactTokens }),
    // The Codex sandbox/approval choice is the conversation's, like its model:
    // a fork launches under the parent's and keeps it for its own resumes.
    ...(parentEntry?.codexPolicy ? { codexPolicy: { ...parentEntry.codexPolicy } } : {}),
    createdAt,
    forkedFrom: parentId,
    liveSessionId: undefined,
    runtime: parentEntry?.runtime,
    runtimeExt: parentEntry?.runtimeExt,
    ...(parentEntry?.addDirs ? { addDirs: [...parentEntry.addDirs] } : {}),
    ...(parentEntry?.location === undefined ? {} : { location: parentEntry.location }),
    ...(parentEntry?.branch ? { branch: parentEntry.branch } : {}),
    ...(parentEntry?.branchBase ? { branchBase: parentEntry.branchBase } : {}),
    // Unlike remoteControl (one phone name, one session), a removed tool is a
    // property of the conversation: a fork of an unwatched session is no more
    // watched than its parent, so it keeps the same --disallowed-tools.
    ...(parentEntry?.disallowedTools?.length ? { disallowedTools: [...parentEntry.disallowedTools] } : {}),
    // Same argv-is-current-code reasoning as resumeEntry — a fork's launch also
    // runs buildInnerCommand/allowedToolsArg fresh, so it always carries
    // read_mail/list_mail. NOT inherited from parentEntry: a fork gets a fresh
    // card id and its own empty mailbox (unread mail is dropped on fork), so its
    // capability is its own, not the parent's history. The one exception is a
    // runtime with its own `deliver`, whose cards stay off the mailbox path so
    // send_message keeps routing to it (see dispatch).
    mailCapable: !findRuntime(parentEntry?.runtime)?.deliver,
  };
  // A name inherited from the parent is marked so the board shows "[FORK] <name>"
  // until the user renames it; an explicit title (or a later rename) is user-chosen
  // and shows as-is. See withForkMark.
  if (!explicit && parentEntry?.name) entry.nameInherited = true;
  return entry;
}

// Pure: how to relaunch a session on resume. Normally a plain resume of its live
// id. But a fork whose own transcript was never written (created then archived
// without a single message — Claude writes a fork's transcript only on its first
// message) has no conversation of its own, and its branch point was never saved
// anywhere: re-sourcing from the parent would silently diverge if the parent has
// moved on since. So refuse with guidance rather than reproduce the wrong thing.
export function resumePlan({ entry, resumeId, forkLiveExists }) {
  if (entry?.forkedFrom && !forkLiveExists) {
    return { mode: 'refuse', message: NEVER_MESSAGED_FORK_MSG };
  }
  return { mode: 'resume', resumeId };
}

// Shared refusal text for resume and fork of a never-messaged fork.
export const NEVER_MESSAGED_FORK_MSG =
  'This fork has no conversation of its own yet (it was never messaged). Fork its parent instead, or send this fork a message first.';

// Refusal text when a Claude resume can't locate the conversation's transcript.
export const RESUME_NO_TRANSCRIPT_MSG =
  "Can't resume — this conversation's transcript isn't on disk (it may have been deleted, or a nested-looking launch dropped it). Refusing to start a blank session in its place so the card isn't silently replaced by an empty one.";

// Pure: where to relaunch a preset-id (Claude) resume — guarding the silent-empty
// footgun. `claude --resume <id>` is scoped to the launch cwd's project bucket and
// FAILS OPEN: handed an id that isn't bucketed under that cwd it starts a fresh,
// EMPTY conversation instead of erroring, so the user sees a "cleared" session and
// thinks it's lost (the transcript is fine on disk, just orphaned). So: no transcript
// found anywhere → refuse (don't replace a lost session with a blank one); transcript
// found with a known, still-existing launch dir → relaunch THERE (its bucket),
// overriding a drifted/blank entry.cwd that would otherwise strand the resume. When
// the launch dir is unknown or gone, fall back to the caller's resolved dir (the
// resume-needs-dir prompt has already had its say on a missing dir).
export function resumeLaunchPlan({ transcriptFound, launchDir, launchDirExists, fallbackDir }) {
  if (!transcriptFound) return { mode: 'refuse', message: RESUME_NO_TRANSCRIPT_MSG };
  return { mode: 'resume', dir: (launchDir && launchDirExists) ? launchDir : fallbackDir };
}

// Pure: whether a resumed entry's workflow marker should reload the issue-to-pr
// skill plugin — true only for a genuine orchestrator marker, never a worker
// (a modern worker carries `parentSession` instead of `workflow`; a legacy
// pre-migration worker still carries the old `{parent}` shape and must be
// excluded here too). Shares its classification with state-reader.js's
// `deriveParentSession` read-side fallback via `isLegacyWorkerWorkflow`, so the
// two can't drift apart.
export function shouldReloadWorkflowSkill(workflow) {
  return Boolean(workflow) && !isLegacyWorkerWorkflow(workflow);
}

// The launch context a runtime's wrapLaunch is shown: without `secretEnv` unless
// the runtime takes secrets (`secretEnv: true`), so an extension's runtime never
// sees the values.
export function runtimeLaunchContext(rt, launchContext) {
  return rt?.secretEnv && !rt.buildLaunch ? launchContext : withoutSecretEnv(launchContext);
}

// A runtime that builds its own launch has no pane-side `refuseIfSet` check, so
// a dispatch, resume or fork that asks for one is refused. Resume and fork are
// already refused upstream for such a runtime (it must be `resumable: false`);
// this holds if that ever changes.
export function ownLaunchRefusal(rt, launchContext) {
  if (!rt?.buildLaunch || !launchContext?.refuseIfSet?.length) return null;
  return `Runtime ${rt.id} builds its own launch, so it cannot check ${launchContext.refuseIfSet.join(', ')} in the pane; launch refused.`;
}

// An agent's title set before the card knew its conversation (`nameAuto: true`)
// belongs to the first conversation the card learns.
function pinAutoName(entry) {
  if (entry.nameAuto === true && entry.liveSessionId) entry.nameAuto = entry.liveSessionId;
}

// Pure: the fresh mapping entry resume() rebuilds (without archivedAt, so the card
// returns to the board) while preserving the durable bits of the prior entry. Split
// out so the carry-forward set is unit-testable — provenance (forkedFrom, spawnedBy,
// nameInherited — the [FORK] marker must survive an idle-suspend on a still-unnamed
// fork), the worktree it lives in, the extra `--add-dir` grants it launched with (a
// sandboxed agent that loses them mid-run can no longer reach the paths its work
// depends on), the autopilot `workflow` marker (a multi-hour run
// that hits the idle-suspend would otherwise lose its phase chip on resume), any
// attached links (a PR/Jira link attached before an idle-suspend must survive the
// resume that follows it), the per-session PR-automation toggles (autoFixPrChecks,
// autoMergeOnPass — an explicit true/false on either must not silently revert to its
// default across the very idle-suspend cycle a long workflow run is most likely to hit),
// the per-child full/compact display override (childFullView — same reasoning),
// the extension hosting an off-board card (offBoard — a resume must not drop it
// onto the board), and the Remote Control name (remoteControl — every relaunch
// passes it again, or the phone loses the session after an idle-suspend), and
// the tools it launched without (disallowedTools — a mail or snooze wake must not
// hand an unwatched pane back the tool its host removed);
// note `entry.snooze` is deliberately NOT here — it's dropped unconditionally by this
// function's own field list, not because callers reliably clearSnooze() before resume
// — some resume() call sites don't) all survive.
export function resumeEntry(prev, { short, tmux, cwd, agent, resumeId, socket, now }) {
  return {
    short, tmux, cwd,
    agent,
    intent: prev?.intent || '(resumed)',
    name: prev?.name,
    nameInherited: prev?.nameInherited,
    nameAuto: prev?.nameAuto,
    model: prev?.model ?? null,
    effort: prev?.effort ?? null,
    permissionMode: prev?.permissionMode ?? 'auto',
    ...(prev?.autoCompactTokens === undefined ? {} : { autoCompactTokens: prev.autoCompactTokens }),
    ...(prev?.codexPolicy ? { codexPolicy: prev.codexPolicy } : {}),
    createdAt: prev?.createdAt ?? now,
    // When THIS relaunch happened, as distinct from createdAt (the card's birth,
    // preserved across every resume). Read only by the suspend timer — see
    // lastActiveAt for why a relaunch has to restart it.
    relaunchedAt: now,
    liveSessionId: resumeId,
    // Conversations this card owned before the agent abandoned them with `/clear`
    // (see noteLiveSessionId). Durable: their transcripts still hold real spend, and
    // dropping them here would take that spend off the card's cost AND out of the
    // usage scan cache that outlives the transcript itself.
    priorLiveSessionIds: prev?.priorLiveSessionIds,
    // Headless runs billed here by ANOTHER agent (recordPriorLiveSessionId),
    // durable for the same reason.
    billedRuns: prev?.billedRuns,
    socket,
    forkedFrom: prev?.forkedFrom,
    spawnedBy: prev?.spawnedBy,
    statusNotify: prev?.statusNotify,
    worktree: prev?.worktree,
    addDirs: prev?.addDirs,
    ...(prev?.location === undefined ? {} : { location: prev.location }),
    branch: prev?.branch,
    branchBase: prev?.branchBase,
    workflow: prev?.workflow,
    parentSession: prev?.parentSession,
    runtime: prev?.runtime,
    runtimeExt: prev?.runtimeExt,
    links: prev?.links,
    autoFixPrChecks: prev?.autoFixPrChecks,
    autoMergeOnPass: prev?.autoMergeOnPass,
    childFullView: prev?.childFullView,
    offBoard: prev?.offBoard,
    remoteControl: prev?.remoteControl,
    disallowedTools: prev?.disallowedTools,
    // The relaunch below always runs buildInnerCommand/allowedToolsArg from the
    // CURRENT code, so a resumed session's argv always carries read_mail/list_mail
    // regardless of what it was launched with originally — stamp it true
    // unconditionally (never carried over from `prev`; this is deliberately about
    // the argv this resume just built, not the entry's history). send_message reads
    // this to decide mailbox vs. direct-push fallback for the recipient. A runtime
    // with its own `deliver` stays false, as at dispatch.
    mailCapable: !findRuntime(prev?.runtime)?.deliver,
  };
}

// Resolve worktree creation for a dispatch: derive the branch (default = intent
// slug), create the worktree, and return the cwd to launch in plus the entry
// field to persist. Throws WorktreeError on refusal (caller aborts dispatch).
export async function resolveWorktree({ cwd, intent = '', branch = '', folderName = '', auto = false, short = '', base = '' }) {
  // A scratch/blank cwd is a throwaway dir under SESSIONS_DIR (freshened per
  // dispatch) — not a real repo to branch from. Refuse rather than silently
  // skip, so the toggle never appears to do nothing.
  if (!cwd || isInsideSessions(cwd)) {
    throw new WorktreeError('Worktree mode needs a real git repository — choose a project folder, not a blank or scratch directory.');
  }
  // A branch that is already a valid git ref (`claude/foo`, `fix/ABC-12-x`) goes
  // to createWorktree unchanged: it may name an existing worktree to adopt (a
  // step relaunched into its own worktree), and reshaping it there would never
  // match and refuse the folder. Anything else (an intent slug, or a typed name
  // git would refuse) is slugged to [A-Za-z0-9-], falling back to the intent
  // slug if a typed branch sanitizes away.
  const typed = branch.trim();
  const b = isValidBranchName(typed) ? typed
    : ((typed || slugFromIntent(intent, { short })).replace(/[^A-Za-z0-9-]/g, '-').replace(/^-+|-+$/g, '')) || slugFromIntent('', { short });
  const folder = folderName.trim();
  // The base is a REF NAME, never a revision expression: `git worktree add -b`
  // takes the commit-ish as its last argv element, so a mistyped one is not a
  // clean failure — it is a branch cut from the wrong commit, or from HEAD.
  // isValidBranchName is git's own ref-name grammar, which accepts `main`,
  // `origin/main`, `refs/remotes/origin/main` and a raw sha alike and refuses
  // `HEAD~1`. Refused, never sanitised: a caller that named a base must get
  // that base or an error. Only consulted when the branch is NEW — an existing
  // branch is checked out where it already is, and there is nothing to base.
  const baseRef = String(base).trim();
  if (baseRef && !isValidBranchName(baseRef)) throw new WorktreeError(`"${baseRef}" is not a valid base ref.`);
  const res = await createWorktree({ cwd, branch: b, folderName: folder ? expandTilde(folder) : '', auto, baseRef });
  // Record repoRoot so cleanup-on-archive can find the branch even after the
  // worktree dir is gone (repoRootForWorktree falls back to suffix-stripping for
  // legacy entries that predate this).
  return { cwd: res.path, branch: res.branch, worktree: { path: res.path, branch: res.branch, repoRoot: res.repoRoot } };
}

// Codex-only: fold the launch cwd's private and common git metadata dirs into
// addDirs so its sandbox can write index.lock, objects and refs. Codex marks
// git metadata read-only inside workspace-write roots, including the linked
// worktree's private git-dir where index.lock is created. Keyed off cwd, not
// off a worktree entry made by Agent Wrangler: a pre-existing worktree handed over as
// plain `cwd` has the same problem. No-op for any other agent (no OS sandbox)
// or a cwd outside a repository.
async function withGitDirAddDirs(agent, cwd, addDirs) {
  if (!adapterFor(agent).launch.gitMetadataGrants || !cwd) return addDirs;
  const gitDirsToGrant = await gitDirs(cwd);
  return gitDirsToGrant.reduce((dirs, gitDir) => dirs.includes(gitDir) ? dirs : [...dirs, gitDir], addDirs);
}

// Whether a clean exit may be the agent's own self-update rather than a /exit,
// so its pane is read before auto-archiving: the entry's agent, or for an entry
// with no agent recorded, the one its tmux prefix names.
export function mayExitForUpdate(entry, tmux, { adapterFor: resolve = adapterFor, adapterForTmux: byTmux = adapterForTmux } = {}) {
  let adapter = null;
  try { adapter = entry?.agent ? resolve(entry.agent) : null; } catch { /* unknown id: fall back to the prefix */ }
  return Boolean(adapter?.terminal?.updatesOnExit || byTmux(tmux)?.terminal?.updatesOnExit);
}

// Writers for the trust stores an adapter's `launch.trust` names, each run at the
// stage it needs: 'codex-config' before the launch context is collected,
// 'claude-config' after it (a login's CLAUDE_CONFIG_DIR comes from the context).
// A provider with no trust prompt sets no `trust`.
const LAUNCH_TRUST = {
  'codex-config': { stage: 'before-context', enabled: trustCodexLaunchCwd, run: (sm, { dir, repoRoot }) => sm._ensureCodexTrust(repoRoot || dir) },
  'claude-config': { stage: 'after-context', enabled: trustClaudeLaunchCwd, run: (sm, { dir, launchContext, addDirs }) => sm._trustClaudeLaunch(dir, launchContext, addDirs) },
};

export class SessionManager {
  constructor({ runWork = (fn) => fn() } = {}) {
    this._runWork = runWork;
    this.map = new Map(); // sessionId -> { short, tmux, cwd, intent, model, createdAt, worktree?, archivedAt? }
    this._snoozeGen = new Map(); // sessionId -> setSnooze count (see snoozeGeneration)
    this._prFetchedAt = new Map();
    this._linkStatusPending = false;
    this.alive = new Set(); // tmux session names with a live (non-dead) pane
    this.dead = new Set(); // tmux sessions kept by remain-on-exit after their command exited
    this.deadStatus = new Map(); // dead tmux name -> pane exit code (absent if tmux didn't report one)
    this.deadTime = new Map(); // dead tmux name -> epoch ms the pane died (absent if tmux didn't report one)
    this.tmuxBin = 'tmux'; // resolved to an absolute path in init()
    this.socket = ''; // this install's generated tmux socket, resolved in init()
    this.paneSize = new PaneSizeMemory(); // the size a board terminal last reported (pane-size.js)
    // The socket pre-migration (legacy) sessions live on: the default socket ('')
    // in production, overridable for isolated migration testing.
    this.legacySocket = process.env.AW_LEGACY_TMUX_SOCKET || '';
    this.socketByName = new Map(); // tmux name -> socket it was last discovered on
    this._deathsReported = new Set(); // dead tmux names already logged (see refreshAlive)
    this._deathsSeeded = false; // the first scan seeds without logging: those panes predate us
    this._resuming = new Map(); // card id -> in-flight resume promise (coalesces concurrent resumes)
    this._launchesInFlight = 0; // dispatches/forks between their first side effect and map.set
    this._launchGate = null; // pending while launches are held (holdLaunchesUntil)
    this.codeVersion = null;
    this._extensionToolFingerprint = () => undefined;
    // Seam (like _newSession/_save) so a test can observe/stub the one call in
    // dispatch/resume/fork that touches a real machine-global dotfile
    // (~/.codex/config.toml) instead of this class's own owned state.
    this._ensureCodexTrust = ensureCodexTrust;
    this._ensureClaudeTrust = ensureClaudeTrust; // same seam, for ~/.claude.json
    this._mirrorWorktreeTrust = mirrorWorktreeTrust; // a worktree inherits its repo's Claude trust
    this._ensureLoginClaudeTrust = ensureLoginClaudeTrust; // the same trust, in a launch's own CLAUDE_CONFIG_DIR
    // Seam (like _ensureCodexTrust) for archive()'s fire-and-forget "review this
    // transcript into task memory" side effect — a no-op by default so every
    // existing archive-path test stays inert; server/index.js binds the real
    // runArchiveReview (server/archive-review-runner.js) with the event bus
    // injected, keeping this class free of that dependency.
    this._archiveReview = async () => 'skipped';
    // Seam (same mould as _archiveReview) for archive()'s mailbox pruning —
    // a no-op by default so this class never learns about the mailbox store;
    // server/index.js binds mailStore.pruneOnArchive.
    this._pruneMailOnArchive = () => {};
    // Extension session hooks (server/extensions/index.js `sessionHooks`), bound
    // by server/index.js. Empty by default — same property as the seams above:
    // every existing test stays inert. Fired sequentially and never abort the
    // core operation: a hook throw is logged (event-only — these run on
    // archive/fork/purge/dispatch/resume, never per tick) and the next hook runs.
    this._extHooks = { onBeforeDispatch: [], onArchive: [], onFork: [], onPurge: [], onDispatch: [], onResume: [] };
    // Seam for core telemetry (server/core-telemetry.js), bound by
    // server/index.js: told of each new card with how it was launched
    // (`launchSource`: board, workflow, schedule, extension, agent or fork).
    // A no-op by default, never awaited, and its throw is the seam's own.
    this._onLaunched = () => {};
    // Seam (same mould) for the `session.launchContext` hook
    // (server/launch-context.js): asked by dispatch/resume/fork BEFORE the launch
    // command is built, answering the `{ env, addDirs }` the enabled extensions
    // add to the agent process. server/index.js binds collectLaunchContext with
    // the loader and façades closed over; the default answers nothing, so every
    // existing launch is byte-identical and every test stays inert.
    this._launchContext = async () => ({ env: {}, addDirs: [] });
    // Seam for the required tool policy (tool-policy.js): asked by
    // dispatch/resume/fork before anything is created or killed. A throw, or a
    // policy this agent, runtime or installed CLI cannot enforce, refuses the
    // launch. server/index.js binds collectToolPolicy; the default answers none.
    this._toolPolicy = async () => null;
    this._toolPolicyVersion = (agent) => cliVersion(adapterFor(agent).toolPolicy?.bin || agent);
    this._beforeSpawn = async () => new Map();
    this._spawned = async () => {};
    // Seam for writing a launch's secretEnv file (launch-secrets.js), so a test
    // can point it at its own directory or observe it.
    this._writeSecretEnv = writeSecretEnvFile;
    // Seams for the session API's per-card token (server/session-api/tokens.js),
    // bound by server/index.js: issued at every dispatch, resume and fork,
    // revoked when the card is purged. Unbound, a launch carries no token.
    this._issueSessionToken = () => null;
    this._revokeSessionToken = () => {};
    // Seam for the `session.prepare` hook (server/session-prepare.js): asked by
    // a NEW dispatch before any worktree or pane exists, answering
    // `{ abort, warnings }`. server/index.js binds collectPrepare and toasts the
    // warnings; the default answers nothing, so every test stays inert.
    this._prepare = async () => ({ abort: null, warnings: [] });
    // Seam for "which task is this session on" — session-manager does not know
    // the task store. Bound to taskStore.taskFor by server/index.js.
    this._taskFor = () => null;
    // Seam (same mould) for per-launch skill gating: server/index.js binds
    // createSkillGate (server/extensions/index.js) with the extension stores
    // closed over, and dispatch/resume/fork consult it BEFORE building the
    // launch command. Returns the skill names to suppress for that one launch;
    // the default answers none, so every existing launch is byte-identical.
    this._extLaunchSkills = () => [];
    // Seam (same mould) for per-launch Codex autonomy: server/index.js binds
    // createCodexPolicyResolver, and dispatch/resume/fork consult it for a Codex
    // launch only. Returns a normalised policy or undefined; the default answers
    // nothing, so every existing launch keeps the core sandbox/approval flags.
    this._extCodexPolicy = () => undefined;
    // Settings › Sessions' Codex defaults, a seam so tests never read config.json.
    this._codexPolicyDefaults = () => codexPolicyDefaults();
    this._load();
  }

  // The policy a Codex launch runs under. An extension's codexPolicy answer
  // wins outright; otherwise the session's own stored choice (the dispatch
  // dialog's, or the Settings defaults it was dispatched with), and for a card
  // with none — launched before core stored one — Settings as they are now.
  // Undefined only when that leaves nothing, i.e. core's default flags.
  _codexPolicyFor(context, stored) {
    return this._extCodexPolicy(context) ?? cleanCodexPolicy(stored ?? this._codexPolicyDefaults());
  }

  // The tool policy a launch must carry, or null. Throws when it cannot be
  // collected or enforced, so callers ask BEFORE their first side effect.
  async _collectToolPolicy({ sid, parentId, task, agent, runtime, reason }) {
    const policy = await this._toolPolicy({ sid, ...(parentId ? { parentId } : {}), task, agent, runtime: runtime || 'local', reason });
    const adapter = adapterFor(agent);
    const refusal = toolPolicyRefusal(policy, { agent, adapter, runtime: runtimeFor(runtime) });
    if (refusal) throw new ToolPolicyError(refusal);
    if (rulesForAgent(policy, agent).length) {
      const old = toolPolicyVersionRefusal(adapter, await this._toolPolicyVersion(agent));
      if (old) throw new ToolPolicyError(old);
    }
    return policy;
  }

  // The launch cwd's trust, in the store the agent's adapter names (LAUNCH_TRUST).
  async _trustLaunchCwd(agent, stage, target) {
    const trust = LAUNCH_TRUST[adapterFor(agent).launch?.trust];
    if (trust?.stage === stage && trust.enabled()) await trust.run(this, target);
  }

  // Called after the launch context is collected, so a launch whose context
  // points CLAUDE_CONFIG_DIR at a login's own config gets the same trust there.
  // Each wrangler-owned --add-dir (strictly inside DATA_DIR, e.g. a Wrangler²
  // step's evidence inbox) is trusted exactly, so Claude does not ask about it;
  // DATA_DIR itself and a user's own folders are never trusted here.
  async _trustClaudeLaunch(dir, launchContext, addDirs = []) {
    this._ensureClaudeTrust(SESSIONS_DIR);
    this._ensureClaudeTrust(MEMORY_DIR);
    const owned = ownedAddDirs(addDirs, DATA_DIR);
    for (const d of owned) this._ensureClaudeTrust(d);
    await this._mirrorWorktreeTrust(dir);
    const loginDir = launchEnvOf(launchContext).CLAUDE_CONFIG_DIR;
    if (loginDir) await this._ensureLoginClaudeTrust(loginDir, { cwd: dir, sessionsDir: SESSIONS_DIR, memoryDir: MEMORY_DIR, dataDir: DATA_DIR, addDirs: owned });
  }

  // The secret-variable file for one pane launch (launch-secrets.js), or null.
  // Only a runtime declaring `secretEnv: true` is handed one: any other (an
  // extension's wrapLaunch, or a buildLaunch runtime) would leave the file
  // unread, so its variables are skipped and logged by NAME only.
  _secretEnvFileFor(rt, tmux, launchContext) {
    const names = Object.keys(launchSecretEnvOf(launchContext));
    if (!names.length) return null;
    if (!rt?.secretEnv || rt.buildLaunch) {
      logWarn(`[launch-context] runtime ${rt?.id || 'unknown'} cannot take secret variables; skipped ${names.join(', ')}`);
      return null;
    }
    return this._writeSecretEnv(tmux, launchSecretEnvOf(launchContext));
  }

  // The launch context plus this launch's session API token: a secret where the
  // runtime takes secrets, plain env otherwise (that runtime's command line
  // carries it, as it would any variable). An extension's variable of the same
  // name is dropped, so it can never override the token. A runtime that builds
  // its own launch runs none of our agent commands and gets no token.
  // With `agent`, a launch on a runtime that takes status events
  // (takesStatusEvents) is also marked `statusEvents: true`, which is what makes
  // the agent's command carry the status hooks; they post with this token.
  _withSessionToken(rt, sessionId, launchContext, agent) {
    if (rt?.buildLaunch) return launchContext;
    const token = this._issueSessionToken(sessionId);
    if (!token) return launchContext;
    const { statusEvents: _claimed, ...ctx } = launchContext || {};
    if (agent && takesStatusEvents(rt, agent)) ctx.statusEvents = true;
    const { [SESSION_TOKEN_ENV]: _ext, ...env } = launchEnvOf(ctx);
    if (rt?.secretEnv) {
      return { ...ctx, env, secretEnv: { ...launchSecretEnvOf(ctx), [SESSION_TOKEN_ENV]: token } };
    }
    return { ...ctx, env: { ...env, [SESSION_TOKEN_ENV]: token } };
  }

  // The launch context carrying the tool policy the adapter compiles. Set
  // here, after the extensions answered, so no launchContext hook can claim it.
  _withToolPolicy(launchContext, toolPolicy) {
    const { toolPolicy: _claimed, ...ctx } = launchContext || {};
    return toolPolicy ? { ...ctx, toolPolicy } : ctx;
  }

  // What wrapLaunch is handed for a launch whose status hooks post events: the
  // hook script's host path, for a runtime whose agent runs elsewhere to install.
  _statusHookFor(launchContext) {
    return launchContext?.statusEvents ? { statusHook: { script: STATUS_HOOK_PATH } } : {};
  }

  _launched(payload) {
    try {
      Promise.resolve(this._onLaunched(payload)).catch((err) => logError('[telemetry] launch', err));
    } catch (err) { logError('[telemetry] launch', err); }
  }

  async _fireExtHooks(name, payload) {
    for (const fn of this._extHooks[name] || []) {
      try { await fn(payload); } catch (err) { logError(`[ext-hook:${name}]`, err); }
    }
  }

  // The launch context for a session that is NOT being launched through this
  // class right now — a running session re-pointed at another task (`assign`),
  // or one the server adopts at boot (`adopt`). The extensions' hooks still run
  // (task-memory repoints its symlink); the caller discards the result unless it
  // wants the granted dirs. Agent, runtime and task default to what the mapping
  // and the task store say.
  async launchContext(sessionId, reason, { task } = {}) {
    const entry = this.map.get(sessionId);
    return this._launchContext({
      sid: sessionId,
      task: task !== undefined ? task : (this._taskFor(sessionId) || null),
      agent: entry?.agent ?? 'claude',
      runtime: entry?.runtime || 'local',
      reason,
    });
  }

  entryFor(sessionId) {
    return this.map.get(sessionId);
  }

  // [sessionId, entry] pairs for every mapped session carrying a snooze — feeds the
  // snooze auto-wake tick (which fires only elapsed, commented ones).
  snoozedEntries() {
    return [...this.map].filter(([, e]) => e.snooze);
  }

  entryByTmux(name) {
    for (const [sessionId, v] of this.map) {
      if (v.tmux === name) return { sessionId, ...v };
    }
    return null;
  }

  // Which mapped sessionId owns this tmux session (null if not ours).
  tmuxOwner(name) {
    for (const [sessionId, v] of this.map) {
      if (v.tmux === name) return sessionId;
    }
    return null;
  }

  forget(sessionId) {
    const entry = this.map.get(sessionId);
    if (!this.map.delete(sessionId)) return;
    this._save();
    this._revokeSessionToken(sessionId);
    if (!entry?.locationDeleted) this._locationHook(sessionId, entry, 'delete');
    // Fire-and-forget after the delete; forget() stays synchronous for its
    // callers. This is the ONE "card purged from mappings.json" moment an
    // extension's per-session state (the checklist) is tied to.
    this._fireExtHooks('onPurge', { sessionId }).catch(() => {});
  }

  // Tear down every owned tmux currently hosting this session: the recorded
  // mapping name *plus* any original/fork tmux found by scanning what's actually
  // running. The recorded name drifts (a resume re-points it to the new fork
  // while the original lingers), so killing only the record leaks the original —
  // this scans by session id instead. Verifies each is gone and warns rather
  // than swallowing failures. Returns the names it targeted.
  //
  // `reason` opts into the "killed" log line, and only the CONFIRMED kills reach
  // it. The returned array can't stand in for that: `recorded` is added to the
  // targets unconditionally, so archiving a dormant card whose tmux died in a
  // reboot returns a name nothing killed — logging off that would assert a
  // teardown that never happened, right beside the "left … alive" warning when a
  // kill genuinely failed. Internal callers (suspend, resume, the clean-exit
  // sweep) pass no reason: they log their own line, and a second one here would
  // double-report one moment.
  async killForSession(sessionId, { reason = null } = {}) {
    const entry = this.map.get(sessionId);
    const recorded = entry?.tmux;
    let discovered = [];
    try {
      discovered = await discoverClaudeSessions(this.scanSockets());
    } catch { /* tmux unavailable */ }
    // A deliberate fork's command resumes this id, so a command-line scan can't tell
    // it apart from a resume-fork of this session. Exclude any tmux that is the
    // recorded home of a *different* board id (a fork's own identity) so archiving a
    // parent never reaps its forks — they survive as independent sessions.
    const claimedByOthers = new Set(
      [...this.map].filter(([sid]) => sid !== sessionId).map(([, v]) => v.tmux).filter(Boolean),
    );
    const socketOf = new Map(discovered.map((d) => [d.tmuxName, d.socket]));
    const targets = new Set(tmuxesForSession(discovered, sessionId, { claimedByOthers }));
    if (recorded) targets.add(recorded);
    const confirmed = [];
    for (const name of targets) {
      // Kill on the socket the tmux actually lives on: discovered socket, else the
      // owning entry's recorded socket (legacy → default).
      const socket = socketOf.has(name) ? socketOf.get(name) : this.socketOf(name);
      // kill-session fails when the session isn't there, which is exactly the
      // "nothing to kill" signal — so pairing its result with the has-session
      // check below separates a real teardown from a stale name at no extra cost
      // in tmux calls.
      const killOk = await gentleKill((a) => this._tmux(socket, a), { session: name }).then(() => true).catch(() => false);
      const survived = await this._tmux(socket, ['has-session', '-t', name]).then(() => true).catch(() => false);
      if (survived) logWarn(`[wrangler] kill-session left ${name} alive (session ${sessionId})`);
      else if (killOk) confirmed.push(name);
    }
    if (reason && confirmed.length) log(`[session] killed ${sessionId} (tmux ${confirmed.join(', ')}) — reason=${reason}`);
    await this.refreshAlive();
    return [...targets];
  }

  // Set a session aside into the archive: keep its mapping (so it stays resumable)
  // but stamp when it was archived. A session discovered externally has no
  // mapping yet — adopt it (using the caller's snapshot) so it too can be
  // archived and later resumed.
  archive(sessionId, snapshot = {}) {
    // Captured BEFORE archivedAt is (re)stamped below: archive() is "set aside",
    // not end-of-life (resume clears archivedAt), so a re-archive of a session
    // already archived once must not trigger a second review of the same span.
    const wasArchived = this.isArchived(sessionId);
    let entry = this.map.get(sessionId);
    if (!entry) {
      entry = {
        short: crypto.randomBytes(4).toString('hex'),
        tmux: null,
        cwd: snapshot.cwd || null,
        intent: snapshot.intent || '',
        model: null,
        createdAt: Date.now(),
      };
      this.map.set(sessionId, entry);
    }
    entry.archivedAt = Date.now();
    if (snapshot.reason) entry.archiveReason = snapshot.reason;
    else delete entry.archiveReason;
    // Drop a deferred-suspend intent: an archived session leaves the board, so a
    // pending teardown is moot (and would otherwise linger in the JSON).
    delete entry.suspendPending;
    // Snapshot the task it was archived from ({id, name}) so the archived listing
    // (Search) can still show "was: <name>" after the task is later deleted (which
    // drops the live assignment). Mirrors how cwd/intent are snapshotted above.
    if (snapshot.task) entry.task = { id: snapshot.task.id, name: snapshot.task.name };
    // Set only when this session was swept up by a task-archive cascade (never by
    // a solo archive or a session-descendant cascade) — the link the archived
    // listing/restore use to know which sessions to nest under and bulk-restore
    // with their task.
    if (snapshot.viaTaskArchive) entry.viaTaskArchive = snapshot.viaTaskArchive;
    // Freeze the last known display label so the archived row (Search) shows the
    // name the user saw on the board (typically the terminal title Claude set),
    // not just the intent/cwd fallback. Only stored here — not copied back to
    // live sessions on resume, so
    // a resumed session re-derives its label from the running agent.
    if (snapshot.label) entry.lastLabel = snapshot.label;
    this._save();
    // Drop this session's read/undeliverable peer mail, keeping the box and any
    // unread mail (mailbox-store.js pruneOnArchive). Deliberately NOT gated on
    // wasArchived, unlike the review below: the review re-bills the same span if
    // it runs twice, while the prune is idempotent and must run on every archive
    // of an archive→resume→archive cycle so each live span's read mail goes too.
    this._pruneMailOnArchive(sessionId);
    // A clean exit skipped the unpushed check a human archive makes, so its
    // location is only suspended, kept for a restore.
    if (snapshot.reason === 'clean-exit') this._locationHook(sessionId, entry, 'suspend');
    else {
      this._locationHook(sessionId, entry, 'delete')?.then((ok) => {
        if (!ok) return;
        for (const e of [entry, ...[...this.map.values()].filter((x) => x !== entry && sameLocation(x, entry))]) e.locationDeleted = true;
        this._save();
      });
    }
    // Unawaited like _archiveReview below (archive() is sync); `wasArchived` lets
    // a hook skip a re-archive of an archive→resume→archive cycle if it needs to.
    this._fireExtHooks('onArchive', { sessionId, entry, wasArchived }).catch(() => {});
    // Fire-and-forget: archive never waits on this. Skipped for a re-archive of
    // an already-archived session (see wasArchived above) — otherwise archive→
    // resume→archive would review the same growing transcript every time.
    if (!wasArchived) {
      this._archiveReview(sessionId, entry, snapshot.task, {
        onStamp: ({ reviewLiveSessionId, reviewAgent, advanceReviewedAt }) => {
          this._addBill(entry, reviewLiveSessionId, reviewAgent);
          if (advanceReviewedAt) entry.archiveReviewedAt = Date.now();
          this._save();
        },
      }).catch(() => {});
    }
    return true;
  }

  // Run a card's location `suspend` or `delete`, unless another card still
  // holds the same ref (a fork shares its parent's): for suspend, one whose pane
  // is alive; for delete, any not archived (on forget or a failed dispatch, any
  // at all). Never throws; resolves true when the hook ran and succeeded, and
  // is null when it was not run.
  _locationHook(sessionId, entry, hook) {
    if (!atLocation(entry)) return null;
    const rt = findRuntime(entry.runtime);
    if (typeof rt?.location?.[hook] !== 'function') return null;
    const forgetting = !this.map.has(sessionId) || this.map.get(sessionId) !== entry;
    const shared = [...this.map].some(([sid, e]) => sid !== sessionId && sameLocation(e, entry)
      && (hook === 'suspend' ? this.alive.has(e.tmux) : forgetting || !e.archivedAt));
    if (shared) return null;
    return Promise.resolve()
      .then(() => rt.location[hook]({ ref: entry.location, entry }))
      .then(() => true)
      .catch((err) => { logWarn(`[location] ${hook} of ${sessionId} on ${entry.runtime} failed: ${err?.message || err}`); return false; });
  }

  // Starts a card's location before a relaunch there; throws, refusing the
  // relaunch, when it was deleted or will not start.
  async _resumeLocation(rt, entry) {
    if (!atLocation(entry)) return;
    if (entry.locationDeleted) throw new Error(`This session's "${rt.label || rt.id}" location was deleted when it was archived, so it can't be resumed.`);
    if (typeof rt.location?.resume !== 'function') return;
    try {
      await rt.location.resume({ ref: entry.location, entry });
    } catch (err) {
      throw new Error(`The "${rt.label || rt.id}" runtime could not start this session's location: ${err?.message || err}`);
    }
  }

  // Null when session `callerId` may start or wake a session on runtime `id`,
  // else why not: a session at a location only reaches sessions at a location.
  callerRefusal(callerId, id) {
    const caller = callerId ? this.map.get(callerId) : null;
    if (!atLocation(caller)) return null;
    const rt = findRuntime(id);
    if (hasLocation(rt)) return null;
    const name = rt ? rt.label || rt.id : id;
    return `A session at a location starts and wakes sessions only at a location, and "${name}" runs on this deck's machine. Leave runtime out to use this session's own ("${caller.runtime}").`;
  }

  isArchived(sessionId) {
    return Boolean(this.map.get(sessionId)?.archivedAt);
  }

  // Bill a headless conversation (a one-shot Agent Wrangler or an extension ran on
  // this card's behalf, server/headless.js) to the card: `priorLiveSessionIds`
  // is what the cost scanners walk, and is deliberately excluded from
  // `cardForLive`, so nothing will ever try to resume it. `agent` names the
  // agent that ran it when that is not the card's own (a Codex review of a
  // Claude card): a card's own ids are priced by its own agent's scanner, so
  // such a run goes in `billedRuns` with its agent and the time it was billed,
  // and the usage scan prices it with that agent's (usage-report.js). Never
  // touches `liveSessionId` — that is noteLiveSessionId's job, with its
  // transcript and ownership guards; this only adds a bill.
  recordPriorLiveSessionId(sessionId, liveSessionId, agent) {
    if (!this._addBill(this.map.get(sessionId), liveSessionId, agent)) return false;
    this._save();
    return true;
  }

  // The bookkeeping half of recordPriorLiveSessionId, unsaved, shared with the
  // archive review's onStamp. False for nothing to bill or an unknown agent.
  _addBill(entry, liveSessionId, agent) {
    if (!entry || typeof liveSessionId !== 'string' || !liveSessionId || entry.liveSessionId === liveSessionId) return false;
    let own;
    try { own = adapterFor(entry.agent).id; } catch { return false; }
    if (agent == null || agent === own) {
      const prior = new Set(entry.priorLiveSessionIds || []);
      prior.add(liveSessionId);
      entry.priorLiveSessionIds = [...prior];
      return true;
    }
    if (agentError(agent)) return false;
    const runs = entry.billedRuns || [];
    if (!runs.some((r) => r.agent === agent && r.liveSessionId === liveSessionId)) {
      entry.billedRuns = [...runs, { agent, liveSessionId, at: Date.now() }];
    }
    return true;
  }

  // Give a session a custom display name. Adopts an externally-discovered
  // session into the registry (like archive) so the name persists. An empty
  // name clears the custom name, reverting to the derived label.
  //
  // `auto` marks a title the agent suggested for itself (rename_session's
  // only_if_unnamed) with the conversation it was set for, or true before the
  // card knows one. A conversation swap clears it (noteLiveSessionId) so the
  // next conversation can title the card again; any other rename is the
  // human's, which drops the mark and is never cleared.
  rename(sessionId, name, snapshot = {}, { auto } = {}) {
    let entry = this.map.get(sessionId);
    if (!entry) {
      entry = {
        short: crypto.randomBytes(4).toString('hex'),
        tmux: null,
        cwd: snapshot.cwd || null,
        intent: snapshot.intent || '',
        model: null,
        createdAt: Date.now(),
      };
      this.map.set(sessionId, entry);
    }
    const trimmed = (name || '').trim();
    if (trimmed) entry.name = trimmed;
    else delete entry.name;
    // A rename is a user-chosen name, so it's no longer the inherited parent name —
    // drop the fork marker (a cleared name reverts to a marked, derived label).
    delete entry.nameInherited;
    if (trimmed && auto) entry.nameAuto = auto;
    else delete entry.nameAuto;
    this._save();
    return true;
  }

  // The conversation a card's agent is on now: the agent's own record when its
  // adapter reads one by card id (agy's hook moves it on `/clear`, before any
  // graph rebuild has noticed), else the entry's.
  liveConversation(sessionId) {
    const entry = this.map.get(sessionId);
    if (!entry) return null;
    let live = null;
    if (!hasLocation(findRuntime(entry.runtime))) {
      try { live = adapterFor(entry.agent).readLive({ sessionId })?.liveSid || null; } catch { /* unknown agent */ }
    }
    return live || entry.liveSessionId || null;
  }

  // Put a session to sleep until `until` (absolute epoch ms). Adopts an
  // externally-discovered session into the registry first (like archive/rename)
  // so the timer persists. The phase (asleep/awake) is derived client-side from
  // `until` vs now — there is no server timer.
  setSnooze(sessionId, until, snapshot = {}) {
    let entry = this.map.get(sessionId);
    if (!entry) {
      entry = {
        short: crypto.randomBytes(4).toString('hex'),
        tmux: null,
        cwd: snapshot.cwd || null,
        intent: snapshot.intent || '',
        model: null,
        createdAt: Date.now(),
      };
      this.map.set(sessionId, entry);
    }
    this._snoozeGen.set(sessionId, this.snoozeGeneration(sessionId) + 1);
    entry.snooze = { until, createdAt: Date.now() };
    // An optional note the user attached in the Custom snooze modal; delivered to
    // the agent on wake. Store it only when it's a real non-empty string so a
    // snooze never carries an empty comment (dropped with the snooze on clear).
    const comment = typeof snapshot.comment === 'string' ? snapshot.comment.trim() : '';
    if (comment) entry.snooze.comment = comment;
    this._save();
    return true;
  }

  // Wake a session for good (on open, or "Wake now"): drop the snooze, keep the
  // entry. No-op if the session isn't mapped or wasn't snoozed.
  clearSnooze(sessionId) {
    const entry = this.map.get(sessionId);
    if (!entry || !entry.snooze) return false;
    delete entry.snooze;
    delete entry.suspendPending;
    this._save();
    return true;
  }

  // Wake `descendantIds` together with their already-claimed parent: one
  // synchronous pass, so no subtree is ever half-awake. The parent's own
  // clearSnooze return stays the single delivery claim; descendants never
  // deliver a note here.
  clearSnoozeDescendants(descendantIds) {
    let cleared = 0;
    for (const id of descendantIds) if (this.clearSnooze(id)) cleared += 1;
    return cleared;
  }

  // Bumped by every setSnooze, so a claim taken before it can tell its snooze was
  // superseded. In-memory only: a restart drops any in-flight claim anyway.
  snoozeGeneration(sessionId) {
    return this._snoozeGen.get(sessionId) || 0;
  }

  // Undo a clearSnooze claim whose launch never happened. `claim` is the
  // { snooze, suspendPending, generation } snapshot taken just before the clear;
  // a no-op if the session is gone, carries a snooze again, or a newer snooze was
  // set (even if since cleared) — the claimed note is then obsolete.
  restoreSnooze(sessionId, claim) {
    const entry = this.map.get(sessionId);
    if (!entry || entry.snooze || !claim?.snooze) return false;
    if (claim.generation !== this.snoozeGeneration(sessionId)) return false;
    entry.snooze = claim.snooze;
    if (claim.suspendPending) entry.suspendPending = claim.suspendPending;
    this._save();
    return true;
  }

  // Promote a nested child to a full top-level session by clearing its parent
  // link. Its own children (if any) are untouched — they keep pointing at it,
  // so the whole subtree moves to top-level together. Callers (control
  // handler / MCP tool) are responsible for the workflow-worker guard — this
  // trusts it already ran. No-op (false) if unmapped.
  detachSession(sessionId) {
    const entry = this.map.get(sessionId);
    if (!entry) return false;
    delete entry.parentSession;
    this._save();
    return true;
  }

  // Nest a session under another. Callers are responsible for the cycle and
  // same-task guards — this trusts they already ran. No-op (false) if either
  // side isn't a mapped entry.
  attachSession(sessionId, parentSessionId) {
    const entry = this.map.get(sessionId);
    if (!entry || !this.map.has(parentSessionId)) return false;
    entry.parentSession = parentSessionId;
    this._save();
    return true;
  }

  // Per-session override for the PR check-failure nudge (the auto-fix prompt the
  // poller sends into a live pane). Tri-state: absent ⇒ inherit the default
  // (on); an explicit boolean wins. Adopts an externally-discovered session
  // first (like setSnooze) so the override persists. Keyed on the card id.
  setAutoFixPrChecks(sessionId, enabled, snapshot = {}) {
    let entry = this.map.get(sessionId);
    if (!entry) {
      entry = {
        short: crypto.randomBytes(4).toString('hex'),
        tmux: null,
        cwd: snapshot.cwd || null,
        intent: snapshot.intent || '',
        model: null,
        createdAt: Date.now(),
      };
      this.map.set(sessionId, entry);
    }
    entry.autoFixPrChecks = Boolean(enabled);
    this._save();
    return true;
  }

  // Per-session opt-in for auto-merging the PR once its checks pass (the poller
  // runs `gh pr merge` on the passing transition). Unlike autoFixPrChecks this
  // defaults OFF when absent — merging is consequential, so it's an explicit
  // choice. Adopts an externally-discovered session first (like setSnooze) so
  // the override persists. Keyed on the card id.
  setAutoMergeOnPass(sessionId, enabled, snapshot = {}) {
    let entry = this.map.get(sessionId);
    if (!entry) {
      entry = {
        short: crypto.randomBytes(4).toString('hex'),
        tmux: null,
        cwd: snapshot.cwd || null,
        intent: snapshot.intent || '',
        model: null,
        createdAt: Date.now(),
      };
      this.map.set(sessionId, entry);
    }
    entry.autoMergeOnPass = Boolean(enabled);
    this._save();
    return true;
  }

  // Per-CHILD (parentSession set) override for whether it renders as a full card
  // instead of the default compact `.worker-row` — the card menu's "Full view"
  // toggle. Unset follows the board's own default. Adopts an externally-discovered
  // session first (like setAutoFixPrChecks) so the override persists. Keyed on
  // the card id.
  setChildFullView(sessionId, enabled, snapshot = {}) {
    let entry = this.map.get(sessionId);
    if (!entry) {
      entry = {
        short: crypto.randomBytes(4).toString('hex'),
        tmux: null,
        cwd: snapshot.cwd || null,
        intent: snapshot.intent || '',
        model: null,
        createdAt: Date.now(),
      };
      this.map.set(sessionId, entry);
    }
    entry.childFullView = Boolean(enabled);
    this._save();
    return true;
  }

  // Record the current phase of an autopilot (issue→PR) run, so the board chip
  // tracks progress. Called by the `issue-to-pr` skill via the workflow_phase MCP
  // tool. Adopts an unmapped session first (like setSnooze) — the tmux process is
  // alive before dispatch() does its map.set, so an early phase report must create
  // the entry rather than no-op; dispatch() then merges onto it. Preserves
  // issue/startedAt across a phase change. Keyed on the card id.
  setWorkflowPhase(sessionId, { label, kind } = {}, snapshot = {}) {
    let entry = this.map.get(sessionId);
    if (!entry) {
      entry = {
        short: crypto.randomBytes(4).toString('hex'),
        tmux: null,
        cwd: snapshot.cwd || null,
        intent: snapshot.intent || '',
        model: null,
        createdAt: Date.now(),
      };
      this.map.set(sessionId, entry);
    }
    entry.workflow = { ...(entry.workflow || {}), phase: { label, kind, at: Date.now() } };
    this._save();
    return true;
  }

  // Rename this session's worktree branch to a descriptive name. Called by an
  // autopilot run via the name_branch MCP tool once it knows the work (the
  // dispatch-time slug is just a placeholder). Does the git rename in the worktree
  // and syncs `entry.worktree.branch` (+ repoRoot) so cleanup/status target the
  // right ref; the card's branch badge already follows HEAD on its own. Throws on
  // a session with no worktree created by Agent Wrangler (the only place a rename is safe).
  // Keyed on the card id.
  async renameWorktreeBranch(sessionId, desired) {
    const entry = this.map.get(sessionId);
    if (!entry) throw new Error('Unknown session.');
    if (!entry.worktree?.path) {
      throw new Error('This session has no worktree created by Agent Wrangler, so there is no branch to rename.');
    }
    const { branch, repoRoot } = await renameBranch({
      worktreePath: entry.worktree.path,
      repoRoot: entry.worktree.repoRoot,
      desired,
      currentBranch: entry.worktree.branch,
    });
    entry.worktree = { ...entry.worktree, branch, repoRoot };
    this._save();
    return branch;
  }

  // name_branch for a location card that was given a branch: records the new
  // name; the agent renames the branch in its own clones.
  renameLocationBranch(sessionId, desired) {
    const entry = this.map.get(sessionId);
    if (!entry) throw new Error('Unknown session.');
    const from = entry.branch;
    if (!from) throw new Error('This session was not given a branch, so there is none to rename.');
    const branch = sanitizeBranch(desired);
    if (!branch || !isValidBranchName(branch)) throw new Error(`"${desired}" is not a usable git branch name.`);
    entry.branch = branch;
    this._save();
    return { branch, from, text: branch === from ? null : renameLocationBranchText(from, branch) };
  }

  // Read a session's links (by card id). Empty for an unmapped session.
  getLinks(sessionId) {
    const entry = this.map.get(sessionId);
    return entry && Array.isArray(entry.links)
      ? withFetchedAt(entry.links, (url) => this._prFetchedAt.get(fetchedAtKey(sessionId, url)))
      : [];
  }

  // Replace a session's whole link list (the MCP set_links session scope).
  // Adopts an externally-discovered session into the registry first (like
  // setSnooze) so the links persist. Caller has already validated each link.
  setLinks(sessionId, links, snapshot = {}) {
    let entry = this.map.get(sessionId);
    if (!entry) {
      entry = {
        short: crypto.randomBytes(4).toString('hex'),
        tmux: null,
        cwd: snapshot.cwd || null,
        intent: snapshot.intent || '',
        model: null,
        createdAt: Date.now(),
      };
      this.map.set(sessionId, entry);
    }
    entry.links = Array.isArray(links) ? withoutFetchedAt(links) : [];
    this._save();
    return true;
  }

  // Every pr link across all mapped sessions, as
  // { ownerId, url, number, checkStatus, headSha, dirty, unresolvedCount } —
  // number/checkStatus/headSha/dirty/unresolvedCount drive the transition
  // notifiers; the poll loop's update path only reads url. An archived owner's
  // links carry `archived: true`: the sweep keeps them stored but neither polls
  // nor notifies them.
  prLinks() {
    const out = [];
    for (const [sessionId, entry] of this.map)
      for (const l of entry.links || [])
        if (l.type === 'pr' && l.url)
          out.push({ ownerId: sessionId, url: l.url, number: l.number, checkStatus: l.checkStatus, headSha: l.headSha, dirty: l.dirty, unresolvedCount: l.unresolvedCount, ...(entry.archivedAt ? { archived: true } : {}) });
    return out;
  }

  // Write the poller's status onto the matching session PR link in place.
  // Returns true only when checkStatus or dirty changed: that drives the
  // poller's rebuild. Nothing is saved here; a persisted-field change is
  // written by flushLinkStatus at the end of the pass.
  updateLinkStatus(sessionId, url, checkStatus, dirty, fetchedAt, unresolvedCount, headSha) {
    const entry = this.map.get(sessionId);
    if (!entry) return false;
    const link = (entry.links || []).find((l) => l.type === 'pr' && l.url === url);
    if (!link) return false;
    this._prFetchedAt.set(fetchedAtKey(sessionId, url), fetchedAt);
    const { changed, persist } = applyPrLinkStatus(link, { checkStatus, dirty, unresolvedCount, headSha });
    if (persist) this._linkStatusPending = true;
    return changed;
  }

  // The poller's removal of a merged or closed PR: saved with the pass's flush.
  removePolledPrLink(sessionId, url) {
    const entry = this.map.get(sessionId);
    if (!entry) return false;
    const next = removePrLinkFrom(entry.links || [], url);
    if (!next) return false;
    entry.links = next;
    this._prFetchedAt.delete(fetchedAtKey(sessionId, url));
    this._linkStatusPending = true;
    return true;
  }

  flushLinkStatus() {
    if (!this._linkStatusPending) return false;
    this._save();
    this._linkStatusPending = false;
    return true;
  }

  // Tear down the session's live tmux but KEEP its mapping entry, so the card
  // stays on the board as dormant and one-click Resume brings it back. Stamps
  // suspendedAt (advisory: lets the UI show "suspended" vs a crash) and clears any
  // deferred-suspend flag. Reuses killForSession, so it's orphan-proof in the
  // resume-fork case. resume() rebuilds the entry fresh, so it naturally drops
  // suspendedAt/suspendPending on wake.
  async suspend(sessionId, { label, idleMs, stalled = false } = {}) {
    const entry = this.map.get(sessionId);
    if (!entry) return false;
    const tmux = entry.tmux;
    const recorded = await this._recordCardValues(entry, sessionId);
    await this.killForSession(sessionId);
    // How long it had been idle is the whole justification for the teardown, so it
    // belongs on the line — reading "suspended" with no idle span leaves you unable
    // to tell an 8h timer from a deliberate one. Taken as a parameter rather than
    // recomputed here: lastActivity lives on the graph, which the manager doesn't own.
    log(`[session] suspended ${sessionId} (tmux ${tmux || 'none'}) — ${stalled ? 'stalled turn' : 'idle'} ${idleMs == null ? 'unknown' : humanDuration(idleMs)}`);
    entry.suspendedAt = Date.now();
    delete entry.suspendPending;
    // Snapshot the board label so the dormant card keeps the name the user saw
    // (typically the terminal title Claude set).
    if (label) entry.lastLabel = label;
    if (recorded) entry.suspendedCard = recorded;
    this._save();
    await this._locationHook(sessionId, entry, 'suspend');
    return true;
  }

  // What a location card shows while suspended, read before its compute stops:
  // cost, last activity, title and summary. Null for a card on this machine.
  async _recordCardValues(entry, sessionId) {
    if (!atLocation(entry)) return null;
    const rt = findRuntime(entry.runtime);
    if (!hasLocation(rt)) return null;
    let enr;
    try {
      enr = await withLocationReads(rt).analyze({ entry: { ...entry, suspendedAt: undefined }, liveSid: entry.liveSessionId || sessionId });
    } catch { return null; }
    if (!enr || typeof enr !== 'object') return null;
    const keep = ['usd', 'subAgentUsd', 'advisorUsd', 'tokens', 'lastActivity', 'summary', 'aiTitle', 'currentModel', 'currentEffort', 'contextPercent', 'hasTranscript'];
    return Object.fromEntries(keep.filter((k) => enr[k] !== undefined).map((k) => [k, enr[k]]));
  }

  // Defer a suspend: the user asked to suspend/snooze a session that's currently
  // working, so we don't kill it now — the reconcile loop completes the teardown
  // once it next goes idle. Cleared by suspend(), resume(), archive(), and
  // clearSnooze() (when a snooze is also present).
  markSuspendPending(sessionId) {
    const entry = this.map.get(sessionId);
    if (!entry) return false;
    entry.suspendPending = true;
    this._save();
    return true;
  }

  // Which tmux session names currently have at least one attached client (a
  // browser /pty `tmux attach` or an iTerm2 window). Used to skip suspending a
  // terminal someone is actively viewing. Scans the same sockets as discovery.
  async attachedSessions() {
    const attached = new Set();
    for (const socket of this.scanSockets()) {
      try {
        const { stdout } = await this._tmux(socket, ['list-clients', '-F', '#{client_session}']);
        for (const line of stdout.split('\n')) {
          const n = line.trim();
          if (n) attached.add(n);
        }
      } catch {
        /* no tmux server on that socket */
      }
    }
    return attached;
  }

  // Every worktree folder a mapped session, archived or not, was started in:
  // the folders whose devcontainers the reaper (devcontainer-reaper.js) may
  // remove once the folder itself is gone.
  worktreePaths() {
    return [...new Set([...this.map.values()].map((v) => v.worktree?.path).filter(Boolean))];
  }

  // Mapped sessions still on the board (not archived).
  activeEntries() {
    return [...this.map].filter(([, v]) => !v.archivedAt).map(([sessionId, v]) => ({ sessionId, ...v }));
  }

  // Archived mapped sessions (they feed graph.history), newest first.
  archivedEntries() {
    return [...this.map]
      .filter(([, v]) => v.archivedAt)
      .map(([sessionId, v]) => ({ sessionId, ...v }))
      .sort((a, b) => b.archivedAt - a.archivedAt);
  }

  // Coalesce concurrent resumes of the SAME session. resume() has several
  // near-simultaneous callers (the manual WS handler, the schedule runner, the
  // snooze auto-wake sweep) that all key on the card id — the same id
  // killForSession/relaunch operate on. Two overlapping calls would each
  // killForSession + relaunch, and the second's kill reaps the first's
  // freshly-spawned tmux mid-boot (losing its auto-submitted note and
  // double-relaunching). While a resume for a card id is in flight, a second
  // call for that SAME id joins its promise instead of starting its own
  // kill+relaunch; both callers see the identical result (or the same rejection
  // — the manual toast / sweep onWakeError paths still fire). The finally clears
  // the entry whether the resume settled or threw, so a later (sequential)
  // resume can retry. Sequential resumes are unaffected.
  resume(sessionId, cwd, opts = {}) {
    const existing = this._resuming.get(sessionId);
    if (existing) return existing;
    const run = () => this._runWork(() => this._doResume(sessionId, cwd, opts), `session:resume:${sessionId}`);
    const p = Promise.resolve(this._launchGate ? this._launchGate.then(run) : run())
      .finally(() => this._resuming.delete(sessionId));
    this._resuming.set(sessionId, p);
    return p;
  }

  // Is a resume for this card id in flight? Lets a would-be caller decide
  // SYNCHRONOUSLY (no await before its own resume()) whether it will OWN the
  // relaunch or merely JOIN an existing one — the coalescing above hands a joiner
  // the in-flight promise and silently ignores its opts.intent, so a joiner that
  // needs its intent delivered must detect the join and fall back (see
  // deliverPrNudge). Reading it right before resume() is race-free: resume()
  // registers the _resuming slot synchronously before its first await.
  isResuming(sessionId) {
    return this._resuming.has(sessionId);
  }

  hasLaunchInFlight() {
    return this._resuming.size > 0 || this._launchesInFlight > 0;
  }

  // A launch bakes the session API's port into the agent's MCP config, so until
  // that API is listening (server/index.js) every dispatch, fork and resume
  // waits here; one launched sooner would fail to connect and stay failed. The
  // wait sits outside runWork, so a restart drain is not held by it. A `ready`
  // that rejects refuses the held launches rather than letting them run early.
  holdLaunchesUntil(ready) {
    const gate = Promise.resolve(ready).then(() => {
      if (this._launchGate === gate) this._launchGate = null;
    });
    gate.catch(() => {});
    this._launchGate = gate;
    return gate;
  }

  async _whileLaunching(launch, label = 'session:launch') {
    this._launchesInFlight += 1;
    try {
      if (this._launchGate) await this._launchGate;
      return await this._runWork(launch, label);
    } finally {
      this._launchesInFlight -= 1;
    }
  }

  // Resume an existing session's conversation in a fresh, attachable tmux
  // session (used for sessions not already running in tmux).
  async _doResume(sessionId, cwd, { intent = '', reason = 'unspecified', automatic = false, caller = null, fresh = false } = {}) {
    // A prompt riding the relaunch, for telemetry's source: a caller that knows
    // better (deliverMessage) noted it already, and this only fills the gap.
    if (intent) notePrompt(intent, promptSourceForReason(reason), { fallback: true });
    const prev = this.map.get(sessionId);
    // A runtime that can't be resumed (or one whose extension is gone) refuses
    // HERE, before the kill below: a held pane may be the only thing keeping a
    // non-resumable card's work visible, and a refused resume must not take it.
    const refusal = relaunchRefusal(prev) || this.callerRefusal(caller, prev?.runtime) || launchRefusal(prev?.runtime);
    if (refusal) throw new Error(refusal);
    const agent = prev?.agent ?? 'claude';
    if (prev?.remoteControl && !supportsRemoteControl(agent)) throw new Error(`Agent "${agent}" does not support Remote Control.`);
    if (prev?.disallowedTools?.length && !supportsDisallowedTools(agent)) throw new Error(`Agent "${agent}" does not support disallowedTools.`);
    const adapter = adapterFor(agent);
    // An agent kept only to read its old conversations (Gemini CLI) can't relaunch one.
    if (adapter.dispatchable === false) throw new Error(adapter.unavailableMessage);
    const runtime = runtimeFor(prev?.runtime);
    // At a location the stored cwd is the dir: a caller's was resolved on this
    // machine and names nothing there, and nothing here is created for it.
    const remote = hasLocation(runtime);
    if (remote && !atLocation(prev)) throw new Error(`This session's "${runtime.label || runtime.id}" location was never provisioned, so it can't be resumed.`);
    const launchReason = ['restore', 'message', 'snooze-wake'].includes(reason) ? reason : 'resume';
    // Before the kill below: a refused policy must leave a running pane alone.
    const toolPolicy = await this._collectToolPolicy({ sid: sessionId, task: this._taskFor(sessionId) || null, agent, runtime: prev?.runtime, reason: launchReason });
    let opened = {};
    if (remote) {
      await this._resumeLocation(runtime, prev);
      opened = await openLocation(runtime, prev, 'resume');
    }
    // Read what we're waking BEFORE the kill destroys the evidence: a resume off a
    // dead pane means something crashed, off an absent one means it was suspended
    // or the machine rebooted, and off a live one means a human forced it. The
    // three are indistinguishable afterwards.
    const pane = paneStateOf(prev?.tmux, this.alive, this.dead);
    const short = crypto.randomBytes(4).toString('hex');
    const tmux = this._tmuxName(agent, short);
    let dir = remote ? opened.cwd || prev?.cwd || '' : cwd && fs.existsSync(cwd) ? cwd : os.homedir();
    let freshAfterUpdate = false;
    if (fresh) {
      if (!this.dead.has(prev?.tmux)) throw new Error('Only a launch that has exited can be relaunched fresh.');
      const started = adapter.presetsSessionId
        ? !remote && Boolean(await adapter.history.findFile(prev?.liveSessionId || sessionId))
        : Boolean(prev?.liveSessionId) || Boolean(await this._lateLiveId(adapter, runtime, prev, sessionId, remote));
      if (started) throw new Error('This session already started a conversation, so it is not relaunched fresh.');
      freshAfterUpdate = true;
    } else if (adapterFor(agent).launch.recoverMissingConversation && !prev?.liveSessionId && !prev?.forkedFrom && this.dead.has(prev?.tmux)) {
      const exitedTmux = prev.tmux;
      const capture = await this._tmux(this.socketOf(exitedTmux), ['capture-pane', '-t', exitedTmux, '-p', '-S', '-60'], {
        maxBuffer: 4 * 1024 * 1024,
      }).catch(() => null);
      if (!capture) throw new Error('Could not read Codex exit output; retry Resume.');
      if (this.map.get(sessionId) !== prev || prev.tmux !== exitedTmux || prev.liveSessionId || !this.dead.has(exitedTmux)) {
        throw new Error('Codex pane changed during exit capture; retry Resume.');
      }
      freshAfterUpdate = Boolean(codexUpdateState(capture.stdout));
    }
    // Memory binds to the owner/mapped id (this `sessionId`, stable across the
    // fork), not the new id --fork-session gives the process — per the resume-fork
    // invariant, so the memory follows the durable identity.
    // Resolve which agent-native id to resume. Claude's lives under the board id,
    // so the cached value (== sessionId) or the board id itself both work. Codex
    // mints its own rollout id: trust a cached id only if it's a real one (not the
    // board id a prior race/fallback may have stored), else re-discover it from the
    // launch dir — by resume time the rollout definitely exists. Never resume the
    // board id for codex; that's what produced "Run `codex resume` without an ID".
    let resumeId;
    if (freshAfterUpdate) {
      resumeId = undefined;
    } else if (adapter.presetsSessionId) {
      resumeId = prev?.liveSessionId || sessionId;
    } else if (prev?.liveSessionId && prev.liveSessionId !== sessionId) {
      resumeId = prev.liveSessionId;
    } else if (remote) {
      resumeId = await locationCodexId(runtime, prev, { since: discoveryFloor(prev), excludeIds: this._ownedLiveIds() });
    } else {
      resumeId = await adapter.discoverLiveId({ sessionId, cwd: dir, launchedAt: 0, mintedAfter: discoveryFloor(prev) });
    }
    if (!freshAfterUpdate && !resumeId) {
      throw new Error(remote
        ? `Could not locate a ${agent} session to resume: the "${runtime.label || runtime.id}" runtime did not name its conversation.`
        : `Could not locate a ${agent} session to resume (no rollout found under ${dir}).`);
    }
    // A never-messaged Claude fork has no transcript under its own id (Claude writes
    // it only on the first message) and its branch point was never saved — refuse
    // rather than resume a missing conversation. (Codex discovers its id, so this
    // only applies to preset-id agents.)
    let plan = { mode: 'resume', resumeId };
    if (!freshAfterUpdate && adapter.history.requiresResumeFile && !runtime.skipsHostResumeGuard && !remote && prev?.forkedFrom) {
      plan = resumePlan({ entry: prev, resumeId, forkLiveExists: Boolean(await adapter.history.launchCwd(resumeId)) });
    }
    if (plan.mode === 'refuse') throw new Error(plan.message);
    // Guard the silent-empty-session footgun for preset-id agents (Claude): verify
    // the conversation's transcript actually exists and relaunch in its own bucket
    // dir, so a missing transcript or a drifted/blank cwd can't make `claude
    // --resume` fail open into a fresh, empty session (see resumeLaunchPlan). Codex
    // discovers its own rollout and isn't cwd-bucketed the same way, so skip it.
    if (!freshAfterUpdate && adapter.history.requiresResumeFile && !runtime.skipsHostResumeGuard && !remote) {
      const transcript = await adapter.history.findFile(plan.resumeId);
      const launchDir = transcript ? await adapter.history.launchCwd(plan.resumeId) : null;
      const lp = resumeLaunchPlan({
        transcriptFound: Boolean(transcript),
        launchDir,
        launchDirExists: Boolean(launchDir) && fs.existsSync(launchDir),
        fallbackDir: dir,
      });
      if (lp.mode === 'refuse') throw new Error(lp.message);
      dir = lp.dir;
    }
    // Tear down every tmux currently hosting this session before forking a fresh
    // one — not just the recorded name. A prior resume may have left the original
    // (or an earlier fork) running under a drifted record; killing only prev.tmux
    // leaked it. Scanning by session id reaps them all so re-resume starts clean.
    // It comes after every refusal above, so a resume that can't relaunch leaves
    // a live session running.
    await this.killForSession(sessionId);
    if (!remote) await this._trustLaunchCwd(agent, 'before-context', { dir, repoRoot: prev?.worktree?.repoRoot });
    // Awaited before the command is built: the hook may bind state (task-memory
    // repoints the session's symlink) that the launch reads. A resume's reason is
    // passed through when it is one a hook distinguishes, else plain 'resume'.
    const launchContext = this._withToolPolicy(this._withSessionToken(runtime, sessionId, await this._launchContext({
      sid: sessionId, task: this._taskFor(sessionId) || null, agent, runtime: prev?.runtime || 'local',
      reason: launchReason,
    }), agent), toolPolicy);
    const ownLaunch = ownLaunchRefusal(runtime, launchContext);
    if (ownLaunch) throw new Error(ownLaunch);
    if (!remote) await this._trustLaunchCwd(agent, 'after-context', { dir, launchContext, addDirs: prev?.addDirs });
    const addDirs = remote ? [] : await withGitDirAddDirs(agent, dir, prev?.addDirs || []);
    const disabledSkills = this._extLaunchSkills({ sessionId, entry: prev, agent, phase: 'resume' });
    const codexPolicy = adapterFor(agent).launch.codexPolicy ? this._codexPolicyFor({ phase: 'resume', sessionId, entry: prev }, prev?.codexPolicy) : undefined;
    const toolFingerprint = this._extensionToolFingerprint();
    const toolRefreshNote = !freshAfterUpdate && prev?.launchedToolFingerprint && toolFingerprint
      && prev.launchedToolFingerprint !== toolFingerprint ? TOOL_REFRESH_NOTE : '';
    const inner = adapter[freshAfterUpdate ? 'buildLaunch' : 'buildResume']({
      toolRefreshNote,
      remote,
      sessionId, liveSessionId: freshAfterUpdate ? prev?.liveSessionId : undefined, resumeId: plan.resumeId, cwd: dir, model: prev?.model || undefined, effort: prev?.effort || undefined, permissionMode: prev?.permissionMode, autoCompactTokens: prev?.autoCompactTokens,
      worktree: prev?.worktree || null,
      addDirs,
      launchContext,
      // A resumed orchestrator entry (resumeEntry preserves the marker) reloads the
      // issue-to-pr skill plugin so a suspended/rebooted autopilot run keeps it —
      // see shouldReloadWorkflowSkill for what disqualifies a worker (modern or
      // legacy-shaped) from reloading it.
      workflow: shouldReloadWorkflowSkill(prev?.workflow),
      // A scheduled resume can carry a message to deliver as the relaunch prompt
      // (claude --resume … -- <intent>), avoiding a paste race against a booting
      // agent. Empty for an interactive resume. (Codex resume ignores it.)
      intent: freshAfterUpdate ? (adapter.launchCarriesIntent === false ? '' : prev?.intent || '') : intent,
      spawnedBy: prev?.spawnedBy,
      remoteControl: prev?.remoteControl,
      disallowedTools: prev?.disallowedTools,
      disabledSkills,
      codexPolicy,
    });
    const secretEnvFile = this._secretEnvFileFor(runtime, tmux, launchContext);
    const launchCmd = await runtime.wrapLaunch({ inner, cwd: dir, sessionId, worktree: prev?.worktree, workflow: shouldReloadWorkflowSkill(prev?.workflow), launchContext: runtimeLaunchContext(runtime, launchContext), secretEnvFile, ...this._statusHookFor(launchContext), ...(remote ? { location: prev.location } : {}) });
    const launchedAt = Date.now();
    const paneId = await this._newSession(tmux, remote ? os.homedir() : dir, launchCmd, this.socket, this._paneSizeFor(runtime));
    if (!remote) this._prepareFirstTurn({ agent, tmux, socket: this.socket, text: freshAfterUpdate && adapter.launchCarriesIntent === false ? prev?.intent || '' : '' });
    if (freshAfterUpdate) resumeId = adapter.presetsSessionId ? prev?.liveSessionId || sessionId : await this._resolveLiveId(adapter, { sessionId, cwd: dir, launchedAt, at: remote ? { rt: runtime, entry: { ...prev, cwd: dir } } : null }) || undefined;
    // An automatic caller (mail wake) must not resurrect a card archived or snoozed while the
    // launch was in flight. Nothing awaits between this check and the map.set below.
    if (automatic && (this.map.get(sessionId)?.archivedAt || this.map.get(sessionId)?.snooze)) {
      await gentleKill((a) => this._tmux(this.socket, a), { session: tmux }).catch(() => {});
      throw new Error(`Session ${sessionId} was archived or snoozed during resume; relaunch discarded.`);
    }
    // Rebuild the entry without `archivedAt` (so it returns to the board) while
    // preserving the original description, creation time, provenance/worktree, and
    // the autopilot workflow marker (see resumeEntry). Resume relaunches on this
    // install's socket — so a legacy default-socket session migrates here.
    this.map.set(sessionId, {
      ...resumeEntry(prev, { short, tmux, cwd: dir, agent, resumeId, socket: this.socket, now: launchedAt }),
      ...(freshAfterUpdate ? { intent: prev?.intent || '' } : {}),
      paneId: paneId || undefined,
      launchedCodeVersion: this.codeVersion || undefined,
      launchedToolFingerprint: toolFingerprint,
      toolPolicyFingerprint: toolPolicy?.fingerprint,
    });
    this._save();
    // Here, not in resume(): that wrapper coalesces concurrent callers onto one
    // in-flight promise, so a hook there would fire twice for one relaunch (the
    // same reason the log line below lives here).
    await this._fireExtHooks('onResume', { sessionId, entry: this.map.get(sessionId), reason });
    await this.refreshAlive();
    // Logged here rather than in resume(): that wrapper hands a second concurrent
    // caller the in-flight promise, so a line there would report one relaunch twice
    // under two different reasons. _doResume runs once per actual relaunch.
    log(`[session] resumed ${sessionId} (tmux ${tmux}) — reason=${reason}, pane was ${pane}`);
    return { tmux };
  }

  // Fork an existing conversation into a *new* board identity. Unlike resume()
  // — which revives the same id in place and first kills every owned tmux —
  // fork leaves the parent entirely untouched and registers the branch under a
  // fresh id, so parent and fork coexist as two diverging cards. `sourceId` is
  // the LIVE conversation id to branch from; the caller resolves it as
  // liveSessionId||sessionId so a previously-resumed session forks from its
  // current state, not a frozen owner-id transcript.
  fork(opts) {
    return this._whileLaunching(() => this._doFork(opts), 'session:fork');
  }

  async _doFork({ sourceId, parentId, parentEntry, cwd, prompt = '', name = '' } = {}) {
    // Same gate as _doResume: a fork relaunches the parent's runtime.
    const refusal = relaunchRefusal(parentEntry) || launchRefusal(parentEntry?.runtime);
    if (refusal) throw new Error(refusal);
    const agent = parentEntry?.agent ?? 'claude';
    if (typeof adapterFor(agent).buildFork !== 'function') throw new Error(`${adapterFor(agent).label} sessions can't be forked.`);
    if (parentEntry?.disallowedTools?.length && !supportsDisallowedTools(agent)) throw new Error(`Agent "${agent}" does not support disallowedTools.`);
    const spawnPayload = {
      spawnedBy: null, parentSession: parentId || null, spawner: null, agent,
      model: parentEntry?.model || null, effort: parentEntry?.effort || null, cwd: cwd || null,
      intent: prompt == null ? null : String(prompt).slice(0, 8_000), source: 'fork', taskId: this._taskFor(parentId)?.id || null,
    };
    // A fork runs where its parent does, sharing the parent's location ref.
    const forkRuntime = runtimeFor(parentEntry?.runtime);
    const remote = hasLocation(forkRuntime);
    if (remote && !atLocation(parentEntry)) throw new Error(`This session's "${forkRuntime.label || forkRuntime.id}" location was never provisioned, so it can't be forked.`);
    let opened = {};
    if (remote) {
      await this._resumeLocation(forkRuntime, parentEntry);
      opened = await openLocation(forkRuntime, parentEntry, 'fork');
    }
    const sessionId = crypto.randomUUID(); // fresh CARD id (mapping key), NOT the source id
    const toolPolicy = await this._collectToolPolicy({ sid: sessionId, parentId, task: this._taskFor(parentId) || null, agent, runtime: parentEntry?.runtime, reason: 'fork' });
    const spawnData = await this._beforeSpawn(spawnPayload);
    const adapter = adapterFor(agent);
    const short = crypto.randomBytes(4).toString('hex');
    const tmux = this._tmuxName(agent, short);
    const dir = remote ? opened.cwd || parentEntry?.cwd || '' : cwd && fs.existsSync(cwd) ? cwd : os.homedir();
    // The fork's live conversation gets its own id, distinct from the card id. A
    // preset agent (Claude) is handed it via --session-id so the conversation lives
    // under a known id (no phantom → the fork is resumable); a discover agent (Codex)
    // mints its own, resolved post-launch. Identity + scoped memory inject on the CARD id.
    const presetLiveId = adapter.presetsSessionId ? crypto.randomUUID() : undefined;
    if (!remote) await this._trustLaunchCwd(agent, 'before-context', { dir, repoRoot: parentEntry?.worktree?.repoRoot });
    // The fork lands in its parent's task, so the launch context is asked with
    // that task before the command is built (an extension that binds per-task
    // state, like task-memory, must see it first).
    const launchContext = this._withToolPolicy(this._withSessionToken(runtimeFor(parentEntry?.runtime), sessionId, await this._launchContext({
      sid: sessionId, task: this._taskFor(parentId) || null, agent, runtime: parentEntry?.runtime || 'local', reason: 'fork', parentId,
    }), agent), toolPolicy);
    const ownLaunch = ownLaunchRefusal(runtimeFor(parentEntry?.runtime), launchContext);
    if (ownLaunch) throw new Error(ownLaunch);
    if (!remote) await this._trustLaunchCwd(agent, 'after-context', { dir, launchContext, addDirs: parentEntry?.addDirs });
    const addDirs = remote ? [] : await withGitDirAddDirs(agent, dir, parentEntry?.addDirs || []);
    // A fork has no entry of its own yet (forkEntry runs after launch), so the
    // gate is shown the PARENT's — which is what it would inherit anyway, and
    // the only thing that exists to gate on at this point.
    const disabledSkills = this._extLaunchSkills({ sessionId, entry: parentEntry, parentId, agent, phase: 'fork' });
    // `parentId` too: onFork (which could copy the parent's stored policy) only
    // fires after this launch, so the parent's card id is how an extension finds it.
    const codexPolicy = adapterFor(agent).launch.codexPolicy ? this._codexPolicyFor({ phase: 'fork', sessionId, entry: parentEntry, parentId }, parentEntry?.codexPolicy) : undefined;
    const toolFingerprint = this._extensionToolFingerprint();
    const inner = adapter.buildFork({
      sessionId, liveSessionId: presetLiveId, sourceId, cwd: dir, model: parentEntry?.model || undefined, effort: parentEntry?.effort || undefined, permissionMode: parentEntry?.permissionMode, autoCompactTokens: parentEntry?.autoCompactTokens, intent: prompt ?? '',
      addDirs,
      launchContext,
      disabledSkills,
      codexPolicy,
      disallowedTools: parentEntry?.disallowedTools,
    });
    const launchCmd = await forkRuntime.wrapLaunch({
      inner, cwd: dir, sessionId, parentId, worktree: parentEntry?.worktree, launchContext: runtimeLaunchContext(forkRuntime, launchContext),
      secretEnvFile: this._secretEnvFileFor(forkRuntime, tmux, launchContext),
      ...this._statusHookFor(launchContext),
      ...(remote ? { location: parentEntry.location } : {}),
    });
    const launchedAt = Date.now();
    const paneId = await this._newSession(tmux, remote ? os.homedir() : dir, launchCmd, this.socket, this._paneSizeFor(forkRuntime));
    const liveSessionId = presetLiveId || await this._resolveLiveId(adapter, { sessionId, cwd: dir, launchedAt, at: remote ? { rt: forkRuntime, entry: { ...parentEntry, cwd: dir } } : null });
    // No killForSession — the parent's mapping and tmux are deliberately left alone.
    const early = this.map.get(sessionId);
    const entry = { ...early, ...forkEntry({ short, tmux, cwd: dir, parentEntry, parentId, name, createdAt: launchedAt }) };
    if (!name.trim() && early?.name) {
      entry.name = early.name;
      delete entry.nameInherited;
    } else {
      delete entry.nameAuto;
    }
    entry.liveSessionId = liveSessionId || undefined;
    pinAutoName(entry);
    entry.socket = this.socket;
    entry.paneId = paneId || undefined;
    entry.launchedCodeVersion = this.codeVersion || undefined;
    entry.launchedToolFingerprint = toolFingerprint;
    entry.toolPolicyFingerprint = toolPolicy?.fingerprint;
    this.map.set(sessionId, entry);
    this._save();
    await this._spawned({ ...spawnPayload, sessionId, cwd: dir }, spawnData);
    await this._fireExtHooks('onFork', { sessionId, parentId, entry });
    this._launched({ sessionId, entry, source: 'fork' });
    await this.refreshAlive();
    return { sessionId, tmux };
  }

  // The card id whose conversation is `liveSessionId`, or null if no card owns it.
  // Covers the legacy pre-split shape too, where the card id IS the conversation id
  // (those entries carry no liveSessionId) — miss that and adopt would happily mint
  // a SECOND card for a conversation that already has one.
  cardForLive(liveSessionId) {
    if (!liveSessionId) return null;
    if (this.map.has(liveSessionId)) return liveSessionId;
    for (const [cardId, e] of this.map) {
      if (e.liveSessionId === liveSessionId) return cardId;
    }
    return null;
  }

  // Record that the agent swapped conversations on us. Claude's live id can change
  // with nothing on our side doing it: `/clear` abandons the running conversation
  // and starts a fresh one — new id, new transcript — in the same process and pane.
  // Only launch/fork/resume ever wrote `liveSessionId`, so the entry went on
  // pointing at the abandoned conversation: the card reverted to its pre-clear label
  // the moment the pane went away (while attached it looks fine — the live label
  // tracks the pane title), and Resume then relaunched the ABANDONED conversation,
  // orphaning everything done since the clear. buildGraph reads the true live id
  // from the pane process's session file on every rebuild, so it's the only place
  // that sees the swap — this is its write-back.
  //
  // The outgoing id is kept in `priorLiveSessionIds` because it still holds real
  // spend: usage-report.js costs every transcript a card has owned, and a file left
  // out doesn't just under-report — it misses `seenClaudeFiles` and gets its scan-
  // cache entry evicted, which for a transcript Claude Code has since deleted is the
  // permanent record. Deliberately NOT folded into `cardForLive`: an abandoned
  // conversation stays unowned so Search can Adopt it onto its own card, which is
  // the only way back to pre-clear work.
  async noteLiveSessionId(sessionId, liveSessionId, { transcriptFor = findTranscript } = {}) {
    const entry = this.map.get(sessionId);
    if (!entry || !liveSessionId || entry.liveSessionId === liveSessionId) return false;
    // Never take over a conversation another card already owns (or that IS another
    // card id): two entries on one transcript double-count its cost and fight over
    // whose resume wins.
    const owner = this.cardForLive(liveSessionId);
    if (owner && owner !== sessionId) return false;
    // Wait for the new conversation's transcript to exist. _doResume refuses outright
    // when it can't find one, so repointing early would trade a stale-but-resumable
    // card for an unresumable one; the next rebuild retries, and findTranscript
    // caches the hit, so this costs one directory scan per clear. Gated exactly like
    // that resume guard — a discover-id agent (Codex) isn't bucketed this way, and a
    // devcontainer session's transcript lives inside the container, not on the host.
    //
    // A non-resumable runtime has no conversation of its own to track: whatever
    // runs in its pane (a local client handing off to a remote service, say) is
    // not the card's conversation, and adopting its id would cost and resume the
    // wrong thing. A runtime that is missing altogether (its extension disabled)
    // keeps the guard, which is the safe reading.
    const rt = findRuntime(entry.runtime);
    if (rt?.resumable === false) return false;
    const needsTranscript = adapterFor(entry.agent).history.requiresResumeFile
      && !rt?.skipsHostResumeGuard;
    if (needsTranscript && !(await transcriptFor(liveSessionId))) return false;
    const prior = new Set(entry.priorLiveSessionIds || []);
    if (entry.liveSessionId) prior.add(entry.liveSessionId);
    prior.delete(liveSessionId); // re-swapping back to a conversation makes it current, not prior
    // The agent's own title belongs to the conversation it was set for, so a swap
    // clears it and the new conversation titles the card again. One already set
    // for the incoming conversation (rename_session ran before this rebuild) stays.
    if (entry.liveSessionId && entry.nameAuto && entry.nameAuto !== liveSessionId) {
      delete entry.name;
      delete entry.nameAuto;
    }
    entry.liveSessionId = liveSessionId;
    pinAutoName(entry);
    if (prior.size) entry.priorLiveSessionIds = [...prior];
    this._save();
    return true;
  }

  // Register a conversation that exists on disk but was never launched by us as a
  // NEW card — the third and last way a card id is minted (dispatch, fork, adopt).
  // Launches nothing: the entry lands dormant (tmux null) and the caller decides
  // whether to resume() it, so a failed launch is a card the user can retry or
  // remove rather than a half-created session.
  //
  // The conversation id goes in `liveSessionId`, never the map key: the card id is
  // never a conversation id (see CLAUDE.md), and it's this split that makes a Codex
  // rollout adoptable at all — _doResume reads `prev.liveSessionId` for a discover
  // agent, and keying the card on the rollout id would look like the "no cached id"
  // case and re-discover the wrong (most recent) rollout.
  adopt({ liveSessionId, agent = 'claude', cwd = '', intent = '' } = {}) {
    adapterFor(agent);
    const existing = this.cardForLive(liveSessionId);
    if (existing) return { sessionId: existing, adopted: false };
    const sessionId = crypto.randomUUID();
    this.map.set(sessionId, {
      short: crypto.randomBytes(4).toString('hex'),
      tmux: null,
      cwd: cwd || null,
      agent,
      intent,
      model: null,
      effort: null,
      createdAt: Date.now(),
      liveSessionId,
    });
    this._save();
    return { sessionId, adopted: true };
  }

  // Re-copy the extension-granted directories (`launchContext.addDirs`, e.g.
  // task-memory's notes) into a live devcontainer session's container. Host
  // sessions follow a reassignment for free (the agent reads through the
  // repointed symlink); a devcontainer session's dirs were COPIED in at launch,
  // so a reassignment must re-copy them to keep the in-container copy current.
  // No-op unless the entry is a devcontainer runtime with a running container (a
  // stopped/dormant container yields no cid → skip; best-effort). `run` is
  // injectable for tests (default: the module's promisified execFile).
  async syncNotesToContainer(sessionId, { run = exec, addDirs = [] } = {}) {
    const entry = this.map.get(sessionId);
    if (!entry || entry.runtime !== 'devcontainer' || !entry.cwd || !addDirs.length) return;
    const cid = await containerIdFor(entry.cwd, run);
    if (!cid) return;
    for (const [i, src] of addDirs.entries()) {
      await run('docker', ['cp', '-L', src, `${cid}:${launchDirDest(sessionId, i)}`]);
    }
  }

  _load() {
    const raw = readJsonOrLoud(MAP_FILE, 'mappings.json');
    if (!raw) return; // missing/empty = first run; corrupt already logged + backed up
    for (const [sid, v] of Object.entries(raw)) {
      if (v && Array.isArray(v.links)) v.links = withoutFetchedAt(v.links);
      this.map.set(sid, v);
    }
  }

  _save() {
    writeJsonAtomic(MAP_FILE, Object.fromEntries(this.map));
    this._linkStatusPending = false;
  }

  // Size each tmux window to the most recently active client so the browser
  // sidebar and an iTerm2 window can attach at once without clamping.
  async init() {
    // main() already validated tmux is present (before acquireInstanceLock) —
    // resolve again here rather than thread the value through, so this class
    // has no dependency on being constructed after that check.
    this.tmuxBin = await resolveTmuxBin();
    // This install's own tmux socket (generated + persisted on first run). New
    // sessions launch here; legacy default-socket sessions drain over time.
    this.socket = resolveInstanceSocket();
    await configureInstanceSocket(this.socket, DATA_DIR, async () => {
      try {
        const { stdout } = await this._tmux(this.socket, ['display-message', '-p', '#{socket_path}']);
        if (!stdout.trim()) throw new Error('tmux did not report its socket path');
        return stdout.trimEnd();
      } catch (err) {
        // Only a missing server is a clean first start. A failed probe must
        // never divert a running board to an empty socket.
        if (/no server running on |No such file or directory/.test(err.stderr)) return null;
        throw err;
      }
    });
    try {
      await this._tmux(this.socket, ['set-option', '-g', 'window-size', 'latest']);
    } catch {
      /* tmux server may not be up yet; harmless */
    }
    await this.refreshAlive();
  }

  // A tmux server outlives Agent Wrangler and keeps the PATH it started with, so
  // panes created after a restart or source update would inherit a stale one.
  // Bring this install's own server into line with the PATH the launcher built
  // (bin/agent-wrangler exports it before exec). Call after init(), which has
  // resolved this.socket, and after the instance lock, so only the owner writes.
  //
  // Only a supervised, non-dev server does this. AW_SUPERVISED no longer reaches
  // new panes (install-env.js), but a pane created before that rule still has
  // it, so a dev instance started from one is also excluded by AW_DEV; it would
  // otherwise rewrite the PATH of the board it was started from. Only this.socket is
  // touched, never the legacy default socket: that server is shared with
  // whatever else uses the user's default tmux, and a legacy session picks up
  // the refreshed PATH when it is resumed onto this install's socket.
  //
  // Best effort: set-environment on a socket with no server fails ("no server
  // running") without starting one, and that is the normal first-boot state.
  async refreshTmuxPath({ supervised = INSTALL_ENV.supervised, env = process.env } = {}) {
    if (!supervised || env.AW_DEV || !this.socket || !env.PATH) return false;
    try {
      await this._tmux(this.socket, ['set-environment', '-g', 'PATH', env.PATH]);
      return true;
    } catch {
      return false;
    }
  }

  // The second half of the env-inheritance rule (install-env.js): a tmux server
  // started before this process, by an older Agent Wrangler or before the rule
  // existed, still holds the install-scoped signals in its global environment
  // and would hand them to every new pane. Remove them from this install's own
  // server, in one tmux call (unsetting an absent variable is not an error).
  // Same constraints as refreshTmuxPath: after init() and the instance lock, own
  // socket only, and harmless when no server is running. Unlike the PATH
  // refresh this runs for every instance, dev ones included: it only ever
  // removes signals from the socket this instance owns. Panes that already
  // exist keep their environment until they are relaunched.
  async clearInstallEnv(names = INSTALL_SCOPED_ENV) {
    if (!this.socket || !names.length) return false;
    const args = names.flatMap((name, i) => [...(i ? [';'] : []), 'set-environment', '-g', '-u', name]);
    try {
      await this._tmux(this.socket, args);
      return true;
    } catch {
      return false;
    }
  }

  // Whether this install's tmux server is stuck in an old macOS login session
  // (see gui-session.js). After init(), which resolves this.socket. Never throws.
  async checkGuiSession() {
    return checkGuiSession({ socket: this.socket, exec, tmux: (args) => this._tmux(this.socket, args) }).catch(() => null);
  }

  // Stop this install's tmux server and every pane on it, so the next launch
  // starts a fresh server from this process, in this process's login session.
  // Sessions go dormant, as after a reboot: their cards stay and Resume relaunches
  // them. Only this.socket, never the legacy default one, which other tools share.
  // "No server running" is not an error.
  async killTmuxServer() {
    if (!this.socket) return;
    await gentleKill((a) => this._tmux(this.socket, a), { all: true }).catch(() => {});
    await this.refreshAlive();
  }

  _tmuxName(agentId, short) {
    return `${adapterFor(agentId).tmuxPrefix}${short}`;
  }

  // Resolve the durable live-session id to cache on the entry. Claude is given
  // its id at launch (presetsSessionId), so it returns immediately. Codex mints
  // its own rollout id *asynchronously* after launch, so a single probe races
  // the rollout file's creation and usually finds nothing — poll briefly until it
  // appears. Returns null only if no rollout shows up (e.g. the agent died before
  // writing one), in which case the entry stores no live id rather than a wrong one.
  //
  // `mintedAfter` guards the same footgun `discoveryFloor` guards for resume: two
  // Codex sessions sharing a cwd (a nested child spawned alongside its still-live
  // parent) both match on cwd, and the parent's rollout — actively being written
  // to — keeps winning the newest-mtime race, handing the CHILD's card the
  // PARENT's conversation id. A rollout minted before this launch cannot be this
  // launch's rollout, no matter how recently it was touched. The 2s slop mirrors
  // discoverCodexLiveId's own mtime floor, absorbing the filename's whole-second
  // truncation against a rollout minted in the same second as `launchedAt` — never
  // clamped to 0, which is discoverCodexLiveId's own "guard off" sentinel for this
  // param (`launchedAt` is always a real Date.now(), so the raw subtraction never
  // needs it).
  //
  // `excludeIds` is `mintedAfter`'s complement: a time floor alone still lets two
  // dispatches into the same cwd within the discovery window collide if neither
  // rollout is older than the other's floor. Recomputed every poll (not once up
  // front) so a sibling dispatch that registers its own liveSessionId mid-loop is
  // excluded from the very next attempt — same ownership check noteLiveSessionId
  // already enforces on repoint via cardForLive, applied here at first discovery.
  // `at` ({ rt, entry }) asks a location runtime's codexId hook instead of
  // looking on this machine.
  async _resolveLiveId(adapter, { sessionId, cwd, launchedAt, at = null }) {
    if (adapter.presetsSessionId) return sessionId;
    const mintedAfter = launchedAt - 2000;
    for (let i = 0; i < 20; i++) {
      const excludeIds = this._ownedLiveIds();
      const id = at
        ? await locationCodexId(at.rt, at.entry, { since: mintedAfter, excludeIds })
        : await adapter.discoverLiveId({ sessionId, cwd, launchedAt, mintedAfter, excludeIds });
      if (id) return id;
      await new Promise((r) => setTimeout(r, 150));
    }
    return null;
  }

  // A conversation the launch minted after _resolveLiveId gave up looking.
  _lateLiveId(adapter, runtime, prev, sessionId, remote) {
    const mintedAfter = Math.max(0, discoveryFloor(prev) - 2000);
    const excludeIds = this._ownedLiveIds();
    return remote
      ? locationCodexId(runtime, prev, { since: mintedAfter, excludeIds })
      : adapter.discoverLiveId({ sessionId, cwd: prev?.cwd, launchedAt: 0, mintedAfter, excludeIds });
  }

  _ownedLiveIds() {
    return new Set([...this.map.values()].map((e) => e.liveSessionId).filter(Boolean));
  }

  // Empty names still use the default socket for legacy sessions.
  _tmux(socket, args, opts) {
    return exec(this.tmuxBin, [...tmuxSocketArgs(socket), ...args], opts);
  }

  // Before anything is typed into a freshly launched pane: an agent whose MCP
  // tools reach only a turn started after a warm-up (agy, its terminal.warmUp)
  // gets that warm-up, then a first prompt it could not take at launch is
  // typed. The pane is held meanwhile (pane-ready.js holdPane), so the board's
  // other pastes wait for both. Not awaited: a launch returns as soon as its
  // pane exists. A seam, like _newSession.
  _prepareFirstTurn({ agent, tmux, socket, text = '' }) {
    const warms = Boolean(adapterFor(agent).terminal?.warmUp);
    if (!warms && !text) return null;
    return holdPane(tmux, (async () => {
      if (warms) await warmUpPane(tmux, socket, agent);
      if (text) await deliverFirstPrompt({ tmux, socket, agent, text }, { waitReady: (n, s, a) => waitForComposerReady(n, s, a, { afterHold: false }) });
    })());
  }

  // Create a detached tmux session for `inner` on `socket`, keeping the pane
  // visible if the command exits immediately so its error message is readable.
  // The redundant-looking `cd` is load-bearing: `-c dir` alone is NOT enough. A tmux
  // SERVER whose own cwd has been deleted (Agent Wrangler's install dir renamed after
  // the server started, say) stops honouring `-c` and hands every new pane that dead
  // directory instead — `pwd` prints literally ".". Claude limps along there; the
  // devcontainer CLI calls process.cwd() at module load and dies before doing anything
  // (`uv_cwd` ENOENT → instantly dead pane, no session), which is how this surfaced.
  // cd'ing inside the pane command makes a launch independent of the tmux server's cwd,
  // and a genuinely missing dir then fails loudly in the pane rather than silently
  // launching the agent somewhere else. Every `inner` we build is an `&&`-chain or a
  // single command, so prefixing with `&&` can't change its precedence.
  // paneCommand is what keeps a long first prompt launchable: the intent rides inline
  // in `inner`, and tmux rejects any single command over ~16 KB, so an oversized one is
  // moved into a file the pane sources instead (see launch-script.js).
  // `size` ({ cols, rows }, see _paneSizeFor) starts the pane at the board terminal's
  // size instead of tmux's 80x24; without it tmux picks.
  async _newSession(tmux, dir, inner, socket, size = null) {
    const cmd = paneCommand(tmux, `cd ${shellQuote(dir)} && ${inner}`);
    const sizeArgs = size ? ['-x', String(size.cols), '-y', String(size.rows)] : [];
    // remain-on-exit rides in the same tmux invocation as new-session: tmux runs
    // the whole command list before it reaps the pane, so a command that exits at
    // once (an agent CLI that isn't installed) still leaves its output behind. Set
    // by a second call, the pane was already gone, and on an otherwise empty server
    // the server itself had exited with it.
    const created = await this._tmux(socket, ['new-session', '-d', '-P', '-F', '#{pane_id}', '-s', tmux, '-c', dir, ...sizeArgs, cmd, ';', 'set-option', '-t', tmux, 'remain-on-exit', 'on']);
    const paneId = String(created?.stdout ?? '').trim();
    // Hide tmux's status bar: it's purely cosmetic here (nothing reads it) and
    // its row is better spent on Claude's TUI. Scoped per-session so it can't
    // blank the bar on the user's own sessions sharing this tmux server.
    await this._tmux(socket, ['set-option', '-t', tmux, 'status', 'off']).catch(() => {});
    // Mouse on so the wheel enters tmux copy-mode scrollback instead of being
    // translated to arrow keys for the alt-screen Claude TUI (which only sees
    // them as input-history navigation and prints "use PgUp/PgDn to scroll").
    // Trade-off: in a pane whose app doesn't grab the mouse (Codex renders inline;
    // Claude grabs it), tmux owns click-drag → copy-mode. That copy still reaches
    // the browser clipboard via OSC 52 (see set-clipboard below + xterm.js's
    // ClipboardAddon, public/app.js `attachClipboard`); OPTION-drag — not Shift —
    // does a native xterm.js selection, and only because app.js sets
    // macOptionClickForcesSelection (xterm's shouldForceSelection ignores shiftKey
    // entirely on macOS).
    await this._tmux(socket, ['set-option', '-t', tmux, 'mouse', 'on']).catch(() => {});
    // Force set-clipboard on for THIS session so copy-mode emits the OSC 52 the
    // browser addon needs — the default is usually `external` (which also works),
    // but a user's global `set-clipboard off` would silently break browser copy.
    await this._tmux(socket, ['set-option', '-t', tmux, 'set-clipboard', 'on']).catch(() => {});
    return /^%\d+$/.test(paneId) ? paneId : null;
  }

  // The size a new pane on `runtime` starts at: the board terminal's last reported
  // size for a session on this machine, so an agent that writes before anyone opens
  // its Terminal already wraps at the width it will be read at. Other runtimes keep
  // tmux's own default.
  _paneSizeFor(runtime) {
    return runtime?.id === 'local' ? this.paneSize.get() : null;
  }

  // A tmux session is only attachable if it still has a live pane. `remain-on-exit`
  // keeps exited panes around (so resume errors stay readable), but those dead
  // sessions are still listed by `list-sessions` — counting them as alive would
  // trap a session on a corpse and never re-offer Resume. So we classify per pane:
  // a session is alive if any of its panes is not dead, otherwise it's dead.
  async refreshAlive() {
    // Readers keep the last complete snapshot while tmux is being queried.
    // Publishing empty/partial sets here meant a concurrent liveness reader
    // during the tmux query saw every pane as dead.
    const alive = new Set(), dead = new Set();
    const deadStatusByName = new Map(), deadTimeByName = new Map(), socketByName = new Map();
    // Scan this install's socket plus the default socket while legacy sessions
    // remain there. Each socket is a separate tmux server, so we query each and
    // remember which socket every session was found on (for attach/kill/capture).
    let scanFailed = false;
    for (const socket of this.scanSockets()) {
      let stdout = '';
      try {
        ({ stdout } = await this._tmux(socket, ['list-panes', '-a', '-F', '#{session_name}\x1f#{pane_dead}\x1f#{pane_dead_status}\x1f#{pane_dead_time}']));
      } catch {
        scanFailed = true;
        continue; // that socket's server isn't running → nothing there
      }
      const seen = new Set();
      for (const line of stdout.split('\n')) {
        if (!line) continue;
        const [name, dead, deadStatus, deadTime] = line.split('\x1f');
        if (!name) continue;
        seen.add(name);
        socketByName.set(name, socket);
        if ((dead || '').trim() !== '1') { alive.add(name); continue; }
        if (deadStatus !== undefined && deadStatus.trim() !== '') deadStatusByName.set(name, Number(deadStatus));
        if (deadTime !== undefined && deadTime.trim() !== '') deadTimeByName.set(name, Number(deadTime) * 1000);
      }
      for (const name of seen) if (!alive.has(name)) dead.add(name);
    }
    this.alive = alive;
    this.dead = dead;
    this.deadStatus = deadStatusByName;
    this.deadTime = deadTimeByName;
    this.socketByName = socketByName;
    // An agent exiting on its own is the event nothing recorded before this: a
    // claude that launched and died 19s later left no trace of either end. A
    // deliberate kill removes the tmux outright rather than leaving a dead pane,
    // so suspend/archive/resume never reach here and log their own line instead.
    // The FIRST scan only seeds: those panes died before this process started, so
    // it has nothing truthful to say about when or why.
    // A launch registers its card only after its pane exists, so a pane that died
    // mid-launch waits for the card rather than being logged as unmapped.
    const unreported = unreportedDeaths(this.dead, this._deathsReported);
    const held = new Set(unreported.filter((name) => !this.tmuxOwner(name) && this.hasLaunchInFlight()));
    const seeded = this._deathsSeeded;
    this._deathsSeeded = true;
    for (const name of this.dead) if (!held.has(name)) this._deathsReported.add(name);
    if (seeded) for (const name of unreported) if (!held.has(name)) await this._logDeath(name);
    // Forget reaped corpses so the set stays bounded and a REUSED tmux name can
    // report its own death later — but only after a scan that reached every
    // socket. A socket we couldn't read says nothing about whether its corpses are
    // gone, and dropping one there would re-log it the moment the socket came back.
    if (!scanFailed) for (const name of [...this._deathsReported]) if (!this.dead.has(name)) this._deathsReported.delete(name);
    return this.alive;
  }

  async _logDeath(name) {
    const owner = this.tmuxOwner(name);
    const status = this.deadStatus.has(name) ? this.deadStatus.get(name) : null;
    const entry = owner ? this.map.get(owner) : null;
    if (!failedLaunch({ status, launchedAt: entry?.relaunchedAt ?? entry?.createdAt, diedAt: this.deadTime.get(name) })) {
      logWarn(`[session] pane died ${owner || '<unmapped>'} (tmux ${name}) — exit ${status ?? 'unknown'}`);
      return;
    }
    logWarn(`[session] launch failed ${owner} (tmux ${name}) — exit ${status}: ${await this._deadPaneTail(name) || '(no output)'}`);
  }

  async _deadPaneTail(name) {
    const capture = await this._tmux(this.socketOf(name), ['capture-pane', '-t', name, '-p', '-J', '-S', '-40']).catch(() => null);
    return paneTail(String(capture?.stdout ?? '').replace(/^Pane is dead \(.*$/m, ''));
  }

  // How a just-launched session is doing: 'running', 'failed' (it exited
  // non-zero inside LAUNCH_FAILURE_MS, see failedLaunch), 'exited' (any other
  // exit) or 'gone' (no card, an archived one, or no tmux at all).
  async launchOutcome(sessionId) {
    await this.refreshAlive();
    const entry = this.map.get(sessionId);
    if (!entry || entry.archivedAt) return { state: 'gone' };
    if (this.alive.has(entry.tmux)) return { state: 'running' };
    if (!this.dead.has(entry.tmux)) return { state: 'gone' };
    const status = this.deadStatus.has(entry.tmux) ? this.deadStatus.get(entry.tmux) : null;
    if (!failedLaunch({ status, launchedAt: entry.relaunchedAt ?? entry.createdAt, diedAt: this.deadTime.get(entry.tmux) })) return { state: 'exited' };
    return { state: 'failed', status, output: await this._deadPaneTail(entry.tmux) };
  }

  // The socket a tmux name lives on: the last socket discovery saw it on, else the
  // owning entry's recorded socket (legacy entries → default socket '').
  socketOf(name) {
    if (this.socketByName.has(name)) return this.socketByName.get(name);
    return socketForEntry(this.entryByTmux(name), this.legacySocket);
  }

  // The tmux sockets to scan: this install's socket, plus the legacy socket while
  // any non-archived legacy session is still there.
  scanSockets() {
    return socketsToScan([...this.map.values()], this.socket, this.legacySocket);
  }

  // Auto-archive sessions whose Claude agent exited cleanly inside an owned tmux:
  // a clean exit (pane_dead_status 0) is a deliberate /exit or self-stop, so set
  // it aside as archived (recoverable via Resume) and reap the corpse — orphan-
  // proof even in the resume-fork case via killForSession. Codex updates requiring
  // a restart, non-zero/unknown exits,
  // and clean exits just after a resume (see archivableExits), are
  // left for the dead-pane path to surface on the board. `snapshotFor` lets
  // the caller inject per-session archive snapshot fields (e.g. the task), since
  // the manager doesn't know the task store. Returns the archived sessionIds.
  async reconcileExitedSessions(snapshotFor = () => ({})) {
    const deadEntries = [...this.dead].map((tmux) => {
      const sessionId = this.tmuxOwner(tmux);
      const entry = sessionId ? this.map.get(sessionId) : null;
      return {
        tmux,
        sessionId,
        status: this.deadStatus.has(tmux) ? this.deadStatus.get(tmux) : null,
        archived: sessionId ? this.isArchived(sessionId) : false,
        launchedAt: entry?.relaunchedAt,
        diedAt: this.deadTime.get(tmux),
      };
    });
    const toArchive = archivableExits(deadEntries);
    const archived = [];
    for (const { sessionId, tmux } of toArchive) {
      const entry = this.map.get(sessionId);
      if (mayExitForUpdate(entry, tmux)) {
        const capture = await this._tmux(this.socketOf(tmux), ['capture-pane', '-t', tmux, '-p', '-S', '-60'], {
          maxBuffer: 4 * 1024 * 1024,
        }).catch(() => null);
        if (!capture || codexUpdateState(capture.stdout)) continue;
      }
      if (this.map.get(sessionId)?.tmux !== tmux || this.isArchived(sessionId) || this.isResuming(sessionId) || !this.dead.has(tmux)) continue;
      this.archive(sessionId, { ...(snapshotFor(sessionId) || {}), reason: 'clean-exit' });
      archived.push(sessionId);
      log(`[session] auto-archived ${sessionId} (tmux ${tmux}) — clean exit (status 0)`);
      await this.killForSession(sessionId, { reason: 'auto-archive-exit' });
    }
    return archived;
  }

  async reconcileSuspend(graphSessions = [], config = {}, { isBlocked = () => false } = {}) {
    if (!suspendEnabled(config)) return [];
    const idleMs = suspendIdleMs(config);
    const attached = await this.attachedSessions();
    const suspended = [];
    for (const s of graphSessions) {
      const entry = this.map.get(s.sessionId);
      if (!entry || !s.tmux || this.isResuming(s.sessionId)) continue;
      const candidate = {
        ...s,
        managed: true,
        attached: attached.has(s.tmux),
        blocked: Boolean(s.waitingFor),
        suspendPending: Boolean(entry.suspendPending),
        relaunchedAt: entry.relaunchedAt,
        createdAt: entry.createdAt,
        ...this._locationIdle(s.sessionId, idleMs),
        // Screen out fresh or otherwise ineligible sessions before probing files.
        backgroundActivityAt: s.lastActivity,
      };
      if (!suspendableSessions([candidate], { idleMs, now: Date.now() }).length || isBlocked(s.sessionId)) continue;
      if (s.hasBackgroundShell) {
        if (entry.tmux !== s.tmux) continue;
        candidate.backgroundActivityAt = await this._stalledShellActivity(s, entry);
        if (!Number.isFinite(candidate.backgroundActivityAt)) continue;
        candidate.attached = (await this.attachedSessions()).has(s.tmux);
        candidate.blocked = isBlocked(s.sessionId) || entry.tmux !== s.tmux;
      }
      const now = Date.now();
      if (!suspendableSessions([candidate], { idleMs, now }).length
        || this.map.get(s.sessionId) !== entry || this.isResuming(s.sessionId)) continue;
      const since = suspendActivityAt(candidate);
      if (await this.suspend(s.sessionId, {
        label: s.label,
        idleMs: since == null ? undefined : now - since,
        stalled: Boolean(s.hasBackgroundShell),
      })) suspended.push(s.sessionId);
    }
    return suspended;
  }

  async _stalledShellActivity(session, entry) {
    if (session.agent !== 'claude' || (entry.runtime ?? DEFAULT_RUNTIME) !== DEFAULT_RUNTIME
      || !Number.isInteger(session.pid) || session.subAgents?.some((s) => s.status === 'running')
      || session.teammates?.length) return null;
    const liveId = session.liveSessionId || session.sessionId;
    const paneText = await capturePane(entry.paneId || session.tmux, 60, this.socketOf(session.tmux));
    const count = claudeBackgroundShellCount(paneText);
    if (!count || classifyPane(paneText, 'claude').status === 'needs-you') return null;
    const activity = await backgroundShellActivity(liveId, count, entry.relaunchedAt ?? entry.createdAt ?? 0);
    const live = claudeLiveState(session.pid);
    if (live?.liveSid !== liveId || live.waitingFor || !['idle', 'working'].includes(live.status)) return null;
    return activity;
  }

  // { idleMs } for a location card whose runtime sets its own idle threshold.
  _locationIdle(sessionId, idleMs) {
    const entry = this.map.get(sessionId);
    if (!atLocation(entry)) return {};
    const rt = findRuntime(entry.runtime);
    if (rt?.location?.suspendIdleHours == null) return {};
    return { idleMs: locationIdleMs(rt, entry, idleMs) };
  }

  // The tmux session mapped to this id, but only if it has exited (dead pane kept
  // by remain-on-exit). Lets the UI surface the failure output and re-offer Resume.
  deadTmuxNameFor(sessionId) {
    const entry = this.map.get(sessionId);
    if (!entry) return null;
    return this.dead.has(entry.tmux) ? entry.tmux : null;
  }

  tmuxNameFor(sessionId) {
    const entry = this.map.get(sessionId);
    if (!entry) return null;
    return this.alive.has(entry.tmux) ? entry.tmux : null;
  }

  paneTargetFor(sessionId) {
    const entry = this.map.get(sessionId);
    if (!entry || !this.alive.has(entry.tmux)) return null;
    return entry.paneId || entry.tmux;
  }

  attachTargetFor(sessionId) {
    return this.tmuxNameFor(sessionId);
  }

  // Launch a new Claude session inside a named, detached tmux session.
  // Create (and return) a fresh scratch dir, never reusing an existing one.
  // `preferred` is the path the client already displayed; we honour it unless it
  // collides, in which case we append a short suffix rather than share a folder.
  _freshScratchDir(preferred) {
    let dir = preferred || path.join(SESSIONS_DIR, timestampName(new Date()));
    while (fs.existsSync(dir)) dir = `${preferred || path.join(SESSIONS_DIR, timestampName(new Date()))}-${crypto.randomBytes(1).toString('hex')}`;
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  // A real user-typed cwd may not exist yet; create it (mkdir -p) before launch so
  // `tmux new-session -c` doesn't silently fall back to $HOME. Mirrors
  // _freshScratchDir's create; a failure (e.g. path is a file, or no permission)
  // propagates so dispatch surfaces an error rather than launching in the wrong dir.
  _ensureCwd(dir) {
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }

  clearStatusNotify(childId) {
    const entry = this.map.get(childId);
    if (!entry?.statusNotify) return;
    delete entry.statusNotify;
    this._save();
  }

  // A location provisioned for a dispatch that then fails belongs to no card,
  // so nothing else would ever delete it.
  dispatch(opts) {
    return this._whileLaunching(async () => {
      const pending = {};
      try {
        return await this._doDispatch(opts, pending);
      } catch (err) {
        if (pending.entry) this._locationHook(pending.sessionId, pending.entry, 'delete');
        throw err;
      }
    }, 'session:dispatch');
  }

  async _doDispatch({ cwd, intent = '', model, effort, permissionMode, autoCompactTokens, agent = 'claude', runtime, addDirs = [], taskId, launchReason = 'dispatch',
                   worktree = false, worktreeBranch = '', worktreeFolderName = '', worktreeAuto = false, worktreeBase = '',
                   autoMergeOnPass, workflow: workflowOpt, spawnedBy, parentSession, statusNotify, ext, deferIntent = false, offBoard, remoteControl, disallowedTools, approvalPolicy, codexPolicy: pickedCodexPolicy,
                   launchSource, spawner, scheduledBy, branch: branchOpt, base: baseOpt } = {}, pending = {}) {
    const approvalError = codexApprovalPolicyError(approvalPolicy, agent);
    if (approvalError) throw new Error(approvalError);
    const modeError = permissionModeError(permissionMode, agent);
    if (modeError) throw new Error(modeError);
    if (remoteControl && !supportsRemoteControl(agent)) throw new Error(`Agent "${agent}" does not support Remote Control.`);
    if (disallowedTools?.length && !supportsDisallowedTools(agent)) throw new Error(`Agent "${agent}" does not support disallowedTools.`);
    if (!disallowedTools?.length) disallowedTools = undefined;
    permissionMode ??= 'auto';
    const autoCompactError = autoCompactTokensError(autoCompactTokens, agent);
    if (autoCompactError) throw new Error(autoCompactError);
    const normalizedAutoCompactTokens = autoCompactTokens == null || autoCompactTokens === '' ? undefined : autoCompactTokens;
    if (!Array.isArray(addDirs)) throw new Error('Additional folders must be an array of paths');
    // A session at a location starts its children at a location: its own
    // runtime when none is named, and never one on this machine.
    const callerEntry = this.map.get(spawnedBy || scheduledBy || '') || null;
    runtime ||= atLocation(callerEntry) ? callerEntry.runtime : DEFAULT_RUNTIME;
    const placeRefusal = this.callerRefusal(spawnedBy || scheduledBy, runtime) || launchRefusal(runtime);
    if (placeRefusal) throw new Error(placeRefusal);
    // A session at a location works on GitHub repos it clones there; this
    // machine's folders, worktrees and grants name nothing where it runs.
    const remoteRt = runtimeFor(runtime);
    const remote = hasLocation(remoteRt);
    if (remote && addDirs.length) throw new Error(`The "${remoteRt.label || remoteRt.id}" runtime runs sessions elsewhere, where this machine's folders can't be granted.`);
    if (remote && worktree) throw new Error(`The "${remoteRt.label || remoteRt.id}" runtime runs sessions elsewhere and cannot create a worktree on this machine.`);
    const locationBranch = checkLocationBranch({ branch: branchOpt, base: baseOpt });
    const remoteCwd = remote && cwd != null && String(cwd).trim() ? String(cwd).trim() : null;
    if (remoteCwd && (!remoteCwd.startsWith('/') || /[\0\n\r]/.test(remoteCwd))) throw new Error('A folder at a location must be an absolute path there.');
    addDirs = [...new Set(addDirs.map((raw) => {
      if (typeof raw !== 'string' || !raw.trim()) throw new Error('Additional folder paths must be non-empty strings');
      const dir = expandTilde(raw.trim());
      if (!path.isAbsolute(dir)) throw new Error(`Additional folder must be an absolute path: ${raw}`);
      const normalized = path.normalize(dir).replace(/(?!^)\/+$/, '');
      let isDirectory = false;
      try { isDirectory = fs.statSync(normalized).isDirectory(); } catch {}
      if (!isDirectory) throw new Error(`Additional folder does not exist or is not a directory: ${normalized}`);
      return normalized;
    }))];
    if (runtime !== 'local' && addDirs.length) {
      throw new Error('Additional folders currently require a local launch; other runtimes do not support these host folder grants.');
    }
    const trimmed = cwd && expandTilde(String(cwd).trim());
    // Runtime preflight, BEFORE any dir/worktree side effect so a refusal is a clean
    // board error (thrown → the dispatch handler relays it as a toast), never a stray
    // scratch dir plus an opaque dead pane. e.g. the devcontainer runtime refuses a
    // repo with no .devcontainer config instead of letting `devcontainer up` try to
    // synthesize one and die in the pane. The bag carries what a runtime may need
    // to refuse on — the agent, workflow and worktree choices and the dialog's
    // extension data (an extension runtime's binding narrows `ext` to its own
    // slice) — and a runtime that doesn't care ignores the extra keys.
    const rt = runtimeFor(runtime);
    const runtimeModeError = runtimePermissionModeError(permissionMode, rt);
    if (runtimeModeError) throw new Error(runtimeModeError);
    const agentErr = runtimeAgentError(rt, agent);
    if (agentErr) throw new Error(agentErr);
    const preflightErr = rt.preflight
      ? await rt.preflight({ cwd: remote ? remoteCwd : trimmed, agent, workflow: Boolean(workflowOpt), worktree: Boolean(worktree), ext: ext || null })
      : null;
    if (preflightErr) throw new Error(preflightErr);
    const spawnPayload = {
      spawnedBy: spawnedBy || (launchSource === 'schedule' ? scheduledBy : null) || null, parentSession: parentSession || null, spawner: spawner || null, agent,
      model: model || null, effort: effort || null, cwd: trimmed || null,
      intent: intent == null ? null : String(intent).slice(0, 8_000), source: launchSource || (spawnedBy ? 'agent' : 'board'), taskId: taskId || null,
    };
    const sessionId = crypto.randomUUID();
    const toolPolicy = await this._collectToolPolicy({ sid: sessionId, task: taskId ? { id: taskId } : null, agent, runtime, reason: launchReason });
    const spawnData = await this._beforeSpawn(spawnPayload);
    const short = crypto.randomBytes(4).toString('hex');
    // A location is provisioned after the last refusal and before anything is
    // created; its cwd is a path there, never made on this machine.
    let locationRef;
    let opened = {};
    if (remote) {
      locationRef = checkRef(await rt.location.provision({ sessionId, cwd: remoteCwd, agent, ext: ext || null, branch: locationBranch.branch || null, base: locationBranch.branchBase || null }), rt);
      Object.assign(pending, { sessionId, entry: { runtime, location: locationRef } });
      opened = await openLocation(rt, { runtime, location: locationRef, cwd: remoteCwd, agent, ...locationBranch }, 'dispatch');
      if (!opened.cwd && !remoteCwd) throw new Error(`The "${rt.label || rt.id}" runtime named no folder for this session at its location.`);
    }
    // Blank → a fresh timestamped scratch dir; a scratch path the client proposed
    // is ensured-fresh and created here; a real user-typed path is created too
    // (mkdir -p) so it exists before tmux launches in it — but NOT in worktree
    // mode, where the path must already be a git repo (resolveWorktree rejects a
    // non-repo below), so a nonexistent path stays a clean failure rather than
    // leaving a stray empty dir behind.
    const dir = remote ? opened.cwd || remoteCwd
      : !trimmed ? this._freshScratchDir()
      : isInsideSessions(trimmed) ? this._freshScratchDir(trimmed)
      : worktree ? trimmed
      : this._ensureCwd(trimmed);
    cwd = dir;
    const adapter = adapterFor(agent);
    const tmux = this._tmuxName(agent, short);

    // Extensions' `session.prepare`, after cwd is settled and before the
    // worktree: an abort fails the dispatch with nothing created.
    const builds = Boolean(rt.buildLaunch);
    const prepared = await this._prepare({
      sessionId, taskId: taskId || null, cwd, repoRoot: remote ? null : await repoRootOf(cwd), willCreateWorktree: Boolean(worktree), agent,
      spawnedBy: spawnedBy || null, ext: ext || null, runtime: rt.id, ownLaunch: builds,
    });
    if (prepared?.abort) throw new Error(prepared.abort);

    // Worktree mode: create the worktree BEFORE launch and start the session in
    // it. Throws WorktreeError on refusal — abort the whole dispatch (no tmux, no
    // mapping entry). Only attempted for a real (non-scratch) git cwd.
    // Worktree mode: create the worktree BEFORE launch and start the session in
    // it. resolveWorktree refuses a blank/scratch cwd (throws WorktreeError), so a
    // bad target aborts the whole dispatch (no tmux, no entry) with a clear error
    // rather than silently launching without a worktree.
    let worktreeEntry;
    if (worktree) {
      const wt = await resolveWorktree({
        cwd, intent, branch: worktreeBranch, folderName: worktreeFolderName, auto: worktreeAuto, short, base: worktreeBase,
      });
      cwd = wt.cwd;
      worktreeEntry = wt.worktree;
    }

    // The conversation runs under its own live id, distinct from the card id, so
    // the card id is never also a conversation id. Preset for Claude; Codex mints
    // and we discover it post-launch. A `buildLaunch` runtime replaces the
    // agent's command outright, so there is no local conversation to preset an
    // id for (or to discover one of after launch).
    const presetLiveId = !builds && adapter.presetsSessionId ? crypto.randomUUID() : undefined;
    // Only an ORCHESTRATOR run loads the issue-to-pr skill plugin; a worker (tagged
    // via `parentSession`, never `workflow`) is briefed via its intent and never
    // runs the procedure.
    const loadWorkflowSkill = Boolean(workflowOpt);
    if (!remote) await this._trustLaunchCwd(agent, 'before-context', { dir: cwd, repoRoot: worktreeEntry?.repoRoot });
    // Keep the grants the dispatch ASKED for, before the codex git-dir is folded
    // in: that one is derived from the cwd on every launch, so storing it would
    // only let resume grant the same path twice.
    const grantedDirs = addDirs;
    if (!remote) addDirs = await withGitDirAddDirs(agent, cwd, addDirs);
    // Awaited, and deliberately ahead of both the skill gate and the launch: the
    // card id, cwd and worktree are settled but nothing has started, so this is
    // the only window in which an extension can persist state the agent's very
    // first tool call may already depend on (a receipt needing an owner). There
    // is no entry to hand it — this is what "before the entry exists" means — so
    // it gets the dispatch's own shape, and the gate below can then read back
    // whatever it just wrote. A throwing hook never aborts the dispatch.
    await this._fireExtHooks('onBeforeDispatch', {
      sessionId, cwd, agent, intent, model: model || null, effort: effort || null, autoCompactTokens: normalizedAutoCompactTokens || null,
      worktree: worktreeEntry || null, workflow: workflowOpt, spawnedBy, parentSession,
      ext: ext || null,
    });
    // The launch context (env + directory grants from the enabled extensions),
    // collected before the command is built. dispatch mints sessionId, so the
    // caller names the task by `taskId` (before its own assign lands) rather than
    // handing in anything pre-built.
    const launchContext = this._withToolPolicy(this._withSessionToken(rt, sessionId, await this._launchContext({
      sid: sessionId, task: taskId ? { id: taskId } : null, agent, runtime, reason: launchReason,
    }), agent), toolPolicy);
    const ownLaunch = ownLaunchRefusal(rt, launchContext);
    if (ownLaunch) throw new Error(ownLaunch);
    if (!remote) await this._trustLaunchCwd(agent, 'after-context', { dir: cwd, launchContext, addDirs: grantedDirs });
    // On the `buildLaunch` path the skill gate, the codex policy and the launch
    // context above still run (an extension may persist state from them, and
    // the hooks fire either way) — their output just goes unused, since the
    // runtime's own command takes no adapter flags. Not branched around, so the
    // two paths can't drift in what they announce.
    const disabledSkills = this._extLaunchSkills({ sessionId, entry: null, agent, phase: 'dispatch', intent, cwd });
    // The dialog's pick is the whole policy (it prefills from Settings and sends
    // every field); a dispatch without one is stored with the Settings defaults
    // as they are now, so a later Settings change never moves a running card.
    let storedCodexPolicy = adapterFor(agent).launch.codexPolicy ? (cleanCodexPolicy(pickedCodexPolicy ?? this._codexPolicyDefaults()) ?? {}) : undefined;
    if (approvalPolicy !== undefined) {
      storedCodexPolicy = {
        sandbox: storedCodexPolicy?.bypass ? 'danger-full-access' : (storedCodexPolicy?.sandbox ?? 'workspace-write'),
        approval: approvalPolicy,
      };
    }
    const codexPolicy = adapterFor(agent).launch.codexPolicy ? this._codexPolicyFor({ phase: 'dispatch', sessionId, entry: null }, storedCodexPolicy) : undefined;
    // `deferIntent` launches with no first prompt while still recording the intent
    // as the card's: the caller pastes it into the booted composer itself, which is
    // the only way a first prompt can carry images (dispatch-runner.js). A launch
    // argument has no composer for an image path to be absorbed into.
    const branchBrief = remote && locationBranch.branch
      ? `Work on branch \`${locationBranch.branch}\`${locationBranch.branchBase ? ` starting from origin/${locationBranch.branchBase}` : ''}.`
      : '';
    // An agent that cannot take its first prompt on the command line
    // (launchCarriesIntent: false) has it typed once its pane is ready
    // (_prepareFirstTurn).
    const firstText = [branchBrief, deferIntent ? '' : intent].filter(Boolean).join('\n\n');
    const typesIntent = !builds && !remote && adapter.launchCarriesIntent === false;
    const launchIntent = typesIntent ? '' : firstText;
    // Asked on both paths so a buildLaunch runtime logs the secrets it skips.
    const secretEnvFile = this._secretEnvFileFor(rt, tmux, launchContext);
    const toolFingerprint = this._extensionToolFingerprint();
    const inner = builds
      ? await rt.buildLaunch({ phase: 'dispatch', intent: launchIntent, cwd, sessionId, model, ext: ext || null })
      : await rt.wrapLaunch({
        inner: adapter.buildLaunch({ sessionId, liveSessionId: presetLiveId, cwd, intent: launchIntent, model, effort, permissionMode, autoCompactTokens: normalizedAutoCompactTokens, addDirs, worktree: worktreeEntry || null, workflow: loadWorkflowSkill, spawnedBy, launchContext, disabledSkills, codexPolicy, remoteControl, disallowedTools }),
        cwd, sessionId, worktree: worktreeEntry || null, workflow: loadWorkflowSkill, launchContext: runtimeLaunchContext(rt, launchContext), secretEnvFile,
        ...this._statusHookFor(launchContext),
        ...(remote ? { location: locationRef } : {}),
      });
    const launchedAt = Date.now();
    const paneId = await this._newSession(tmux, remote ? os.homedir() : cwd, inner, this.socket, this._paneSizeFor(rt));
    if (!builds && !remote) this._prepareFirstTurn({ agent, tmux, socket: this.socket, text: typesIntent ? firstText : '' });

    const liveSessionId = builds ? undefined : presetLiveId || await this._resolveLiveId(adapter, { sessionId, cwd, launchedAt, at: remote ? { rt, entry: { runtime, location: locationRef, cwd, agent } } : null });

    // Merge onto any entry an early setWorkflowPhase already adopted (the process is
    // alive before this map.set, so the skill can report a phase first). The launch
    // workflowOpt is authoritative for the initial marker; fall back to the adopted
    // one so a pre-launch phase report isn't clobbered for a non-workflow dispatch.
    const existing = this.map.get(sessionId);
    const nestedParent = parentSession || existing?.parentSession;
    // `runtimeExt` names the extension a runtime came from, so a resume after it
    // is uninstalled can still say which one to re-enable (relaunchRefusal).
    // `mailCapable: false` for a buildLaunch runtime (its command has no
    // --mcp-config, so no read_mail) and for one with `deliver`, which is how
    // send_message routes a peer message to that `deliver` instead.
    // `offBoard` is the id of the extension hosting this card in its own view
    // (sessions.spawn({ offBoard: true })); the board's grid leaves it out.
    const entry = { ...existing, short, tmux, cwd, agent, runtime: runtime === 'local' ? undefined : runtime, runtimeExt: rt.extId || undefined, ...(remote ? { location: locationRef } : {}), ...locationBranch, intent, model: model || null, effort: effort || null, permissionMode, ...(normalizedAutoCompactTokens === undefined ? {} : { autoCompactTokens: normalizedAutoCompactTokens }), ...(storedCodexPolicy ? { codexPolicy: storedCodexPolicy } : {}), createdAt: launchedAt, liveSessionId: liveSessionId || undefined, worktree: worktreeEntry, addDirs: grantedDirs.length ? grantedDirs : undefined, socket: this.socket, paneId: paneId || undefined, workflow: workflowOpt ?? existing?.workflow, autoMergeOnPass: autoMergeOnPass ? true : (existing?.autoMergeOnPass || undefined), spawnedBy: spawnedBy || undefined, statusNotify: statusNotify ? { to: statusNotify.to, since: launchedAt } : undefined, parentSession: nestedParent, offBoard: offBoard || existing?.offBoard || undefined, remoteControl: remoteControl || undefined, disallowedTools, mailCapable: !(rt.buildLaunch || rt.deliver), launchedCodeVersion: this.codeVersion || undefined, launchedToolFingerprint: toolFingerprint, toolPolicyFingerprint: toolPolicy?.fingerprint };
    pinAutoName(entry);
    this.map.set(sessionId, entry);
    delete pending.entry;
    this._save();
    await this._spawned({ ...spawnPayload, sessionId, cwd }, spawnData);
    await this._fireExtHooks('onDispatch', { sessionId, entry });
    this._launched({ sessionId, entry, source: launchSource || (spawnedBy ? 'agent' : 'board'), spawner: spawner || null });
    await this.refreshAlive();
    return { sessionId, tmux, cwd };
  }
}

export { buildInnerCommand, withCleanClaudeEnv };
