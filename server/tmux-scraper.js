import os from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { isOwnedTmux, adapterFor, adapterForProcess, adapterForContainerProcess } from './agents/index.js';
import { gentleKill } from './tmux-gentle-kill.js';
import { tmuxSocketArgs } from './tmux-socket.js';
import { boundedPs } from './bounded-ps.js';
import { logWarn } from './log.js';
import { paneComposerIsEmpty, paneHasWorkingStatus } from './ghost-suggestion.js';
import { notePrompt } from './prompt-ledger.js';

const exec = promisify(execFile);

let TMUX = 'tmux';
export function setTmuxBin(bin) {
  TMUX = bin || 'tmux';
}

// Empty names still use the default socket for legacy sessions.
function tmux(socket, args, opts) {
  return exec(TMUX, [...tmuxSocketArgs(socket), ...args], opts);
}

export function stripAnsi(s) {
  return s
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '') // OSC sequences
    .replace(/\x1b[@-Z\\-_]/g, '')
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '') // CSI sequences
    .replace(/[\x00-\x08\x0b-\x1f]/g, '');
}

// All panes across every tmux session, with the pane's leaf pid, whether it is
// dead, cwd, the tmux pane id + window index (so a specific pane can be
// captured/targeted — a session running an agent team has >1 pane), and the
// pane_title (Claude writes its live status+summary there via an OSC sequence).
// pane_title is the only field that can itself contain '|', so it goes last and
// the remainder is rejoined; pane_id (`%N`) and window_index are '|'-free, so
// they take fixed slots before it.
const PANE_FORMAT = '#{session_name}|#{pane_pid}|#{pane_dead}|#{pane_current_path}|#{pane_id}|#{window_index}|#{pane_title}';

// Parse one PANE_FORMAT line. pane_title is last and rejoined because it's the
// only field that can itself contain '|'; every earlier field (incl. pane_id
// `%N` and the window index) is '|'-free, so they take fixed leading slots.
// A dead pane (kept by remain-on-exit) has no process, so its pid is null: newer
// tmux prints its pane_pid empty, and older tmux keeps the dead pid, which the
// OS may since have given to an unrelated process.
export function parsePaneLine(line) {
  const [name, pid, dead, cwd, paneId, windowIndex, ...title] = line.split('|');
  return { name, panePid: dead === '1' ? null : livePid(pid), cwd, paneId, windowIndex, paneTitle: title.join('|') };
}

function livePid(value) {
  const pid = Number(value);
  return Number.isInteger(pid) && pid > 0 ? pid : null;
}

async function listClaudePanes(socket) {
  try {
    const { stdout } = await tmux(socket, ['list-panes', '-a', '-F', PANE_FORMAT]);
    return stdout.trim().split('\n').filter(Boolean).map(parsePaneLine);
  } catch {
    return [];
  }
}

// Claude sets its terminal title to "<status-glyph> <summary>" — the glyph is a
// live spinner (✳ when idle, rotating frames while working) and tmux records the
// whole thing as the pane_title. Return the bare summary, stripping the leading
// glyph run so the label is stable as the spinner cycles. Returns null when the
// title isn't Claude's: tmux's default pane_title is the hostname, which starts
// with a letter, so requiring a leading glyph keeps hostnames out of the label.
export function claudeTitle(paneTitle) {
  const raw = (paneTitle || '').trim();
  if (!/^[^\p{L}\p{N}\s]/u.test(raw)) return null;
  return raw.replace(/^[^\p{L}\p{N}]+/u, '').trim() || null;
}

// Build a pid -> {ppid, command} forest from a single `ps` call.
export async function processTree(opts) {
  const children = new Map();
  const cmd = new Map();
  const stdout = await boundedPs(['-axo', 'pid=,ppid=,command='], opts);
  if (stdout === null) {
    if (!treeSkipped) logWarn('process tree scan skipped');
    treeSkipped = true;
    return { children, cmd };
  }
  treeSkipped = false;
  for (const line of stdout.split('\n')) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(.*)$/);
    if (!m) continue;
    const pid = Number(m[1]);
    const ppid = Number(m[2]);
    cmd.set(pid, m[3]);
    if (!children.has(ppid)) children.set(ppid, []);
    children.get(ppid).push(pid);
  }
  return { children, cmd };
}
let treeSkipped = false;

// Walk a pane's process subtree to find an agent pid, if any → { pid, agent }.
// Checks the executable matcher first (a plain host agent process), then the
// container-exec matcher (a devcontainer/docker exec wrapping the agent as an
// argument) — a host command never has the wrapper, so this is additive, never
// a behaviour change for host sessions. Exported for unit testing.
// A start pid that isn't a live process (null, 0, negative) finds nothing: pid 0
// parents launchd/init, so walking from it would adopt any agent on the machine.
export function findAgentPid(startPid, tree) {
  if (livePid(startPid) === null) return null;
  const queue = [startPid];
  const seen = new Set();
  while (queue.length) {
    const pid = queue.shift();
    if (seen.has(pid)) continue;
    seen.add(pid);
    const cmd = tree.cmd.get(pid) || '';
    const adapter = adapterForProcess(cmd) || adapterForContainerProcess(cmd);
    if (adapter) return { pid, agent: adapter.id };
    for (const child of tree.children.get(pid) || []) queue.push(child);
  }
  return null;
}

// Every agent-running tmux pane across the given sockets, each tagged with the
// socket it was found on → { tmuxName, socket, claudePid, agent, cwd, command,
// paneId, windowIndex, paneTitle }. list-panes -a yields one entry PER PANE, so
// a session hosting an agent team surfaces once per member pane; paneId lets a
// caller capture/target an individual member. The process tree is socket-
// independent, so it's read once and shared.
export async function discoverClaudeSessions(sockets = [''], excludeNames = new Set()) {
  const tree = await processTree();
  const out = [];
  for (const socket of sockets) {
    const panes = await listClaudePanes(socket);
    for (const pane of panes) {
      if (excludeNames.has(pane.name)) continue;
      const hit = findAgentPid(pane.panePid, tree);
      if (hit) out.push({ tmuxName: pane.name, socket, claudePid: hit.pid, agent: hit.agent, cwd: pane.cwd, command: tree.cmd.get(hit.pid) || '', paneId: pane.paneId, windowIndex: pane.windowIndex, paneTitle: pane.paneTitle });
    }
  }
  return out;
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// Does this `claude` command line own the given session? Matches the id as a
// whole token after `--session-id` (the original) or `--resume` (a fork) — a
// fork's command keeps the *original* id, so this catches both, regardless of
// what mappings.json currently records.
function commandRefsSession(command, ownerId) {
  const id = escapeRegExp(ownerId);
  return new RegExp(`(?:--(?:session-id|resume)[=\\s]+|\\b(?:resume|fork)\\s+)${id}(?:\\s|$)`).test(command);
}

// Every tmux owned by Agent Wrangler (`cc_`) currently running this session — the
// original *and* any resume forks of it. The reliable kill target: the recorded
// mapping name can drift from the tmux actually hosting the process, so teardown
// scans by what's running rather than trusting the record. Foreign (non-`cc_`)
// tmuxes are never returned — we don't reap sessions we didn't launch.
//
// `claimedByOthers` excludes tmuxes that are the recorded home of a *different*
// board id: a deliberate fork runs `claude --resume <parent> --fork-session`, so
// its command is indistinguishable from a resume-fork of the parent — but it's a
// separate session that must survive the parent's teardown. The owning mapping is
// the only thing that tells them apart, so the caller passes those names here.
export function tmuxesForSession(discovered, ownerId, { claimedByOthers } = {}) {
  if (!ownerId) return [];
  return discovered
    .filter((d) => isOwnedTmux(d.tmuxName) && commandRefsSession(d.command || '', ownerId))
    .filter((d) => !claimedByOthers?.has(d.tmuxName))
    .map((d) => d.tmuxName);
}

export async function capturePane(name, lines = 60, socket = '') {
  try {
    const { stdout } = await tmux(socket, ['capture-pane', '-t', name, '-p', '-S', `-${lines}`], {
      maxBuffer: 4 * 1024 * 1024,
    });
    return stdout;
  } catch {
    return '';
  }
}

// capture-pane WITH escape sequences, and only the last few lines. Separate from
// capturePane above on purpose: every existing caller feeds plain text to
// stripAnsi/classify, and switching the shared helper to -e would push escapes
// into all of them. The escapes are the entire point here — parseGhostSuggestion
// (ghost-suggestion.js) tells a suggestion from typed text by the faint
// attribute, and cannot do its job without them. Defaults to 6 lines because the
// only thing it reads is the composer.
export async function capturePaneStyled(name, lines = 6, socket = '') {
  try {
    const { stdout } = await tmux(socket, ['capture-pane', '-t', name, '-p', '-e', '-S', `-${lines}`], {
      maxBuffer: 256 * 1024,
    });
    return stdout;
  } catch {
    return '';
  }
}

// Both agents summarise their context mid-turn ("Compacting conversation…" in
// Claude Code, "Compacting context" in Codex) while still showing the working
// footer. Requiring the working status as well keeps prose that merely mentions
// the phrase from reading as a compaction in progress.
export function isCompacting(paneText, { tailLines = 12 } = {}) {
  const plain = stripAnsi(paneText);
  const recent = plain.split('\n').filter((l) => l.trim()).slice(-tailLines).join('\n');
  return /compacting\s+(?:conversation|context)|compacting(?:\u2026|\.\.\.)/i.test(recent)
    && classify(plain).status === 'working';
}

export function codexUpdateState(paneText) {
  const text = stripAnsi(paneText);
  const starts = [...text.matchAll(/^(?:Updating\b|🎉)/gm)];
  for (const start of starts.reverse()) {
    const fences = text.slice(0, start.index).match(/^[ \t]*(?:```|~~~)/gm) || [];
    if (fences.length % 2) continue;
    const output = text.slice(start.index);
    const compact = output.replace(/\s/g, '');
    if (/^🎉Updateransuccessfully!PleaserestartCodex\.(?:Paneisdead(?:\([^)]*\))?)?$/.test(compact)) {
      return { status: 'needs-you', waitingFor: 'Codex update finished — restart Codex' };
    }
    if (/^UpdatingCodexvia`[^`]+`\.\.\./.test(compact)
      && !/^[ \t]*(?:[›❯>•]|```|~~~|╭)|\? for shortcuts/m.test(output)) {
      return { status: 'working' };
    }
  }
  return null;
}

// Codex's approval overlay under `--ask-for-approval on-request`: "Would you like
// to run the following command?" or "…make the following edits?" over a numbered
// menu of two or three options. Verified live against codex-cli 0.166.0
// (server/fixtures/codex-approval/). Anchored on the trailing menu and footer,
// not the question: a long or multi-line command can push the question out of
// the tail window, while nothing renders after the footer while Codex waits. The turn is blocked until the human answers,
// so this runs before the working check and carries waitingReason 'permission'
// like a Claude permission prompt.
export function codexApprovalState(recent) {
  const legacy = /^[\s›]*1\.\s*yes,\s*proceed\b/im.test(recent)
    && /^[\s›]*\d\.\s*no,\s*and\s+tell\s+codex\s+what\s+to\s+do\s+differently\b/im.test(recent)
    && /^\s*press\s+enter\s+to\s+confirm\s+or\s+esc\s+to\s+cancel\b/im.test(recent);
  const modern = /^[\s›]*1\.\s*Allow\s+Run the tool and continue\s*$/im.test(recent)
    && /^[\s›]*2\.\s*Allow for this session\b/im.test(recent)
    && /^[\s›]*3\.\s*Always allow\b/im.test(recent)
    && /^[\s›]*4\.\s*Cancel\s+Cancel this tool call\s*$/im.test(recent)
    && /(?:^|\n)\s*enter to submit\s*\|\s*esc to cancel\s*$/i.test(recent);
  if (legacy || modern) {
    return { status: 'needs-you', waitingFor: 'Codex is asking for approval', waitingReason: 'permission' };
  }
  return null;
}

// Derive live state from the pane: only the "esc to interrupt" working signal
// vs idle. The "needs you" (waiting) state comes from Claude's own session
// file (status: 'waiting'), not from scraping the pane — pane scraping produced
// false positives (e.g. a newline in the prompt looked like a selection menu).
export function classify(paneText, { tailLines = 12, strictWorking = false } = {}) {
  const plain = stripAnsi(paneText);
  const update = codexUpdateState(plain);
  if (update) return update;
  const recent = plain.split('\n').filter((l) => l.trim()).slice(-tailLines).join('\n');
  const approval = codexApprovalState(recent);
  if (approval) return approval;
  if (strictWorking ? paneHasWorkingStatus(recent) : /esc to interrupt/i.test(recent)) return { status: 'working' };
  // Verified against the real fresh-container login flow (Group G E2E capture):
  // the method-picker ("Select login method: 1. Claude account with
  // subscription…"), the OAuth URL screen (claude.com/cai/oauth/authorize,
  // "Browser didn't open? … to sign in"), and the code-paste prompt ("Paste
  // code here if prompted"). A fresh devcontainer has no credentials, so the
  // first launch parks on one of these awaiting the user — this must read as
  // non-idle or the idle-timer suspend gate reaps it.
  if (/oauth\/authorize|select login method|paste code here if prompted/i.test(recent)) return { status: 'needs-you' };
  // Codex's own "a new CLI version exists" banner: a numbered menu ("1. Update
  // now (runs `brew upgrade --cask codex`) / 2. Skip / 3. Skip until next
  // version") that DEFAULTS to option 1 on a bare Enter. This is TUI chrome,
  // never written to the rollout, so it must be caught here or a chat-view
  // Send (paste + Enter, same as any normal prompt) silently confirms "Update
  // now" and kills the session — this happened for real.
  //
  // Anchored on the TRAILING menu, not the leading "Update available!" line.
  // While the banner is live, Codex is blocked on stdin waiting for it, so
  // "press enter to continue" is always the LAST non-blank content on screen
  // — content measured from the end of the pane contains it regardless of how
  // much wraps ahead of it. A leading-phrase anchor doesn't have that
  // guarantee: on a narrow enough pane, `capture-pane -p` (no `-J`) can wrap
  // enough of the banner's earlier lines (the release-notes URL especially)
  // that "update available!" gets sliced out of `recent`'s 12-line window
  // before any regex sees it, however well-written. The three option lines
  // are `^`-anchored so wrapping can push a line's continuation onto the next
  // line but never move its "N." prefix off the start. Verified against a
  // real word-wrap simulation at column widths from 40 down to 12, and
  // against ordinary prose mentioning updates/skipping/versions (no match —
  // nothing in it starts a line with a bare "N.").
  //
  // Residual, accepted risk (same class as the OAuth-screen check above): a
  // numbered list an agent deliberately writes with this exact wording, each
  // option on its own line, would still match — that requires reproducing the
  // real menu's specific wording, not prose produced by chance.
  if (
    /^[\s›]*1\.\s*update\s+now\b/im.test(recent)
    && /^[\s›]*2\.\s*skip\b/im.test(recent)
    && /^[\s›]*3\.\s*skip\s+until\s+next\s+version/im.test(recent)
    && /press\s+enter\s+to\s+continue/i.test(recent)
  ) {
    return { status: 'needs-you', waitingFor: 'Codex has a CLI update available' };
  }
  // The first-launch "do you trust this folder" dialog. It replaces the whole screen
  // and has no "esc to interrupt", so it read as IDLE — a session parked on it was
  // invisible on the board and the idle-timer suspend gate could reap it. needs-you
  // keeps the gate off it, like the login screens above.
  if (trustDialogState(recent)) return { status: 'needs-you', waitingFor: 'trust dialog' };
  const mcpServer = recent.match(/^[ \t]*(New MCP server found in this project:[ \t]*\S[^\n]*)$/im);
  if (
    mcpServer
    && /^[ \t›❯]*(?:\d+\.[ \t]*)?(?:Use this MCP server|Use this and all future MCP servers in this project|Continue without using this MCP server)[ \t]*$/im.test(recent)
  ) {
    return { status: 'needs-you', waitingFor: mcpServer[1].trim() };
  }
  const mcpServers = recent.match(/^[ \t]*(\d+ new MCP servers found in this project)[ \t]*$/im);
  if (mcpServers && /^[ \t›❯]*Enable selected[ \t]*$/im.test(recent)) {
    return { status: 'needs-you', waitingFor: mcpServers[1] };
  }
  // trustDialogState() above is pinned to the ONE copy variant it was verified
  // against live ("Accessing workspace:" / "Yes, I trust this folder") — but
  // that title/CTA wording is A/B-tested (verified against the installed
  // binary's source: the same dialog also ships as "Do you trust the files in
  // this folder?" / "Yes, proceed", "Ready to code here?" / "Yes, continue",
  // and "Do you want to work in this folder?" / "Yes, continue"), and the
  // installed CLI has the identical Yes/No-exit-plus-footer shape for two
  // OTHER first-run dialogs: Bypass Permissions mode ("Yes, I accept") and an
  // org-managed-settings prompt ("Yes, I trust these settings"). None of
  // those match trustDialogState()'s exact string, so they fell through to
  // idle same as before #156. This is a deliberately GENERIC fallback for
  // all of them, anchored on what's shared instead of any one title: a
  // "Yes, …" option, a "No, exit…" option, and the "Enter to confirm" footer,
  // each pinned to a line start so ordinary prose mentioning one in isolation
  // can't false-positive. The leading index ("1." and similar) is OPTIONAL —
  // do not make it required. The installed binary's own SelectInput source
  // renders one by default, but the real captured trust dialog above
  // (`TRUST_DIALOG` in the test file, verified live on 2.1.263/2.1.266) has
  // NONE, so a version/experiment that hides indices for a plain two-option
  // Yes/No menu is real, not hypothetical, and requiring the digit would
  // silently never fire against the exact fixture right above this comment.
  // waitingFor is deliberately generic rather than trust-specific: it's
  // honest for all three dialogs sharing this shape, where a "workspace
  // trust" label would misdescribe the other two.
  if (
    /^[\s›❯]*(?:\d+\.\s*)?yes,/im.test(recent)
    && /^[\s›❯]*(?:\d+\.\s*)?no,\s*exit\b/im.test(recent)
    // Line-start anchored like the two option checks above — an unanchored
    // version matched "Press Enter to confirm the thing later." anywhere in
    // the pane, so ordinary prose mentioning it once plus two bare option-
    // shaped lines elsewhere (each individually easy to write without
    // meaning to render a menu) could false-positive. Caught in adversarial
    // review, not by the tests: the option anchors alone don't make the
    // footer safe.
    && /^[\s›❯]*enter to confirm\b/im.test(recent)
  ) {
    return { status: 'needs-you', waitingFor: 'confirm a startup prompt in the terminal' };
  }
  // Codex's OWN "do you trust this directory?" dialog — a different product's
  // wording, not a variant of the Claude-CLI fallback just above (that one is
  // pinned to Claude Code's own "no, exit"/"enter to confirm" phrasing and
  // deliberately doesn't recognize Codex's). Shown on a fresh dispatch/relaunch
  // whenever `ensureCodexTrust` hasn't (or couldn't) persist trust for this repo
  // ahead of time (see codex-trust.js). Same hazard class as the update banner
  // above: this is TUI chrome never written to the rollout, its menu defaults to
  // option 1 ("Yes, continue") on a bare Enter, and the chat view sends a prompt
  // by pasting text then pressing Enter — so an ordinary Send would silently
  // confirm trusting a folder the human never actually reviewed. Anchored on the
  // trailing menu + "press enter to continue", not the leading question, for the
  // same reason as the update banner: a narrow pane can wrap the long "Working
  // with untrusted contents…" description far enough to push the question line
  // out of the 12-line tail window, but nothing renders after "press enter to
  // continue" while Codex is blocked on stdin, so it's always present in the
  // tail regardless of wrap. Verified against the real dialog (`codex` in a
  // fresh untrusted dir).
  //
  // Weaker anchor than the update banner's three numbered lines: only two menu
  // lines plus the trailing phrase, and `\b` after "continue"/"quit" tolerates
  // trailing words ("continue with the plan"). Same accepted residual risk as
  // the OAuth/update-banner checks — deliberately writing this exact wording as
  // actual menu options is what it'd take to false-positive.
  //
  // Footer is line-anchored too, same discipline as the Claude fallback's
  // "enter to confirm" check just above (caught in adversarial review there,
  // and again here): an unanchored footer matches "…Codex can say: press enter
  // to continue." in ordinary prose, which combined with two short, generic
  // option-shaped lines elsewhere ("1. Yes, continue with the plan" / "2. No,
  // quit early" — plausible free text, unlike the update banner's far more
  // distinctive option wording) false-positived into needs-you.
  if (
    /^[\s›]*1\.\s*yes,\s*continue\b/im.test(recent)
    && /^[\s›]*2\.\s*no,\s*quit\b/im.test(recent)
    && /^[\s›]*press\s+enter\s+to\s+continue\b/im.test(recent)
  ) {
    return { status: 'needs-you', waitingFor: 'Codex is asking whether to trust this folder' };
  }
  // Codex's "Replace goal?" confirmation, raised when /goal is sent while a goal
  // already exists. Same hazard as the dialogs above: TUI chrome never written
  // to the rollout, defaulting to option 1 on a bare Enter, so without this the
  // chat view's Send sits queued with no hint that the terminal is blocked.
  if (
    /^[\s›]*1\.\s*replace\s+current\s+goal\b/im.test(recent)
    && /^[\s›]*2\.\s*cancel\b/im.test(recent)
    && /^[\s›]*enter\s+select\b/im.test(recent)
  ) {
    return { status: 'needs-you', waitingFor: 'Codex is asking whether to replace the current goal' };
  }
  // A COLD devcontainer dispatch runs `devcontainer up` + postCreateCommand (1-2 min)
  // in the pane before claude starts. That window shows CLI/build output, not claude,
  // so without this it reads as idle and the suspend gate could reap it; surface it as
  // working with a hint instead (the bring-up marker is Group-E-verified: the CLI prints
  // "Running the postCreateCommand from devcontainer.json..." during postCreate). A fatal
  // `up` failure usually aborts the && chain FAST → a dead pane, whose error the dormant
  // path already surfaces via exitOutput ("An error occurred setting up the container." /
  // "Command failed: docker pull ..." — Group-E-captured); this failure branch is the
  // best-effort catch for the narrower window where the pane is still alive when the
  // error text lands, keyed on the CLI's canonical failure line.
  if (/devcontainer up failed|an error occurred setting up the container|error:.*container|failed to (build|start|create).*container/i.test(recent)) {
    return { status: 'needs-you', waitingFor: 'container bring-up failed' };
  }
  if (/running the postcreatecommand|resolving feature dependencies|\[\+\]\s+(building|running)/i.test(recent)) {
    return { status: 'working', waitingFor: 'starting container' };
  }
  return { status: 'idle' };
}

// Claude's trust dialog, if the pane is showing it: null when it is not, else
// whether the `❯` cursor sits on "Yes, I trust this folder". The default selection
// is "No, exit" (verified live on 2.1.263 and 2.1.266), so a bare Enter EXITS the
// session — an auto-accept has to move the cursor and confirm it moved before it
// confirms. The "Yes" line alone is not enough evidence: an agent can quote it in
// conversation, so the dialog's own question or footer must be nearby too.
export function trustDialogState(paneText) {
  const lines = stripAnsi(paneText).split('\n');
  const idx = lines.findIndex((l) => /\bYes, I trust this folder\b/.test(l));
  if (idx === -1) return null;
  const near = lines.slice(Math.max(0, idx - 12), idx + 3).join('\n');
  if (!/Is this a project you created or one you trust|Enter to confirm/.test(near)) return null;
  return { yesSelected: /❯\s*Yes, I trust this folder/.test(lines[idx]) };
}

// Each CLI renders its own footer text for "a background/async job is still
// running", so detection is keyed by agent id. Claude's requires a LEADING
// middot (so it can't collide with an unrelated "Running N shell command…"
// tool-call line elsewhere in the scrollback, which has no middot at all) but
// deliberately does NOT require a trailing one: the footer is the last thing on
// its line, so a narrow pane truncates it — verified against a real capture,
// the trailing-middot form silently stopped matching once the pane was
// narrower than the full "· N shell(s) · …" segment, while requiring only the
// leading middot survives down to the word "shell(s)" itself being cut.
// A running Monitor tool shows in the same footer ("· 1 monitor", or
// "· 1 shell, 1 monitor" alongside a shell) and dies with the pane just the
// same, so it counts as a background job too; it gets the same leading-middot
// rule, which a monitor-only footer needs because no shell segment precedes it.
// A background MCP task shows there too ("· 1 MCP task", verified on 2.1.346),
// and once kinds mix the footer folds them into "· 3 background tasks"; both
// die with the pane, so both count. The turn's summary line repeats the count
// with the same leading middot ("· done 12:20 PM · 1 MCP task still running")
// and stays in the scrollback after the work ends, so a count followed by
// "still" is never the footer.
// Codex's "N background terminal(s) running · /ps to view · /stop to close" is
// distinctive enough on its own (verified against a real `codex` session).
// Killing the pane kills these jobs regardless of agent; only Claude's CLI
// surfaces an ambiguous message about it on the next resume ("No completion
// record was found") — Codex degrades gracefully instead — but both leave the
// job dead all the same, so both are worth the same suspend/archive caution.


// A user's custom statusline (see the `statusline-builder` plugin) renders
// independently SELECTABLE and REORDERABLE components joined by " | " — e.g.
// `◆ Sonnet 5.5 | ███░░ 7% | 📅 $96 | Σ $977 | 📁 dir`, but a user who only wants
// the context bar, or who puts it first, is equally valid. So a segment is
// never identified by its POSITION (not "before the first pipe", not "the
// second segment") — each is identified by its own leading marker, which is
// fixed by the template regardless of what else is on the line or where:
// the model badge always starts with one of `⚠ ✦ ◆ ⬦` (one per model family,
// including the "unknown model" fallback), and the context bar is always a
// run of `█`/`░` block characters immediately before the percentage. Neither
// marker is used by any other component (cost/git/dir/project/version/auth
// all lead with their own distinct emoji), so this is unambiguous.
//
// MODEL_SEGMENT requires the glyph AND the rest of the segment to look like an
// actual model label (letters/digits/spaces/×/-, tightly bounded) — not just a
// leading glyph. A leading-glyph-only check was tried and is unsafe: caught by
// adversarial review, a real "⚠ Warning: rate limited, retrying in 5s..." tool/
// assistant line matches a bare `/^[⚠✦◆⬦]/` and would be reported as the model.
// Every real label this matches against ("Sonnet 5.5", "Claude Fable 5 2×opus",
// …) is well within this shape; ordinary prose almost never is (colons,
// ellipses, and sentence punctuation are exactly what this excludes). Only the
// generator's own two block characters are accepted for the context bar too —
// ▓/▒ were previously included for extra generality no real installation
// produces, which only widened the same collision surface for no capability.
const MODEL_GLYPH = /^[⚠✦◆⬦]/;
const MODEL_SEGMENT = /^[⚠✦◆⬦]\s*[\p{L}\p{N}][\p{L}\p{N} ×-]{0,38}$/u;
const CONTEXT_BAR = /^[█░]+\s*(\d{1,3})%$/;

// Split the pane's last recognisable status-bar-shaped line into trimmed
// segments — shared by paneModelLabel and paneContextPercent so the two can
// never disagree about which line is the status bar. Scans from the BOTTOM
// (the bar is always the last thing rendered) and requires at least one
// segment matching a marker we actually consume, so ordinary conversation
// text (which has neither marker) is never mistaken for it. Splitting on `|`
// degrades gracefully to one segment when the user has only one component
// selected — a statusline with no other component has no pipe at all.
function statusBarSegments(paneText) {
  if (typeof paneText !== 'string') return null;
  const lines = stripAnsi(paneText).split('\n');
  for (let i = lines.length - 1; i >= 0; i--) {
    const segments = lines[i].split('|').map((s) => s.trim()).filter(Boolean);
    if (segments.some((s) => MODEL_SEGMENT.test(s) || CONTEXT_BAR.test(s))) return segments;
  }
  return null;
}

// The model named in the TUI's own status bar — the ONLY live source for it.
// A `/model` switch is not recorded in the transcript at all (verified: the line
// types written are the command's own plumbing, none carrying a model), so the
// board's `modelPill` — derived from the last assistant message's `message.model`
// — keeps reporting the OLD model until the next turn actually runs. That made
// the chat view's chip contradict the pane sitting next to it.
export function paneModelLabel(paneText) {
  const segments = statusBarSegments(paneText);
  const segment = segments?.find((s) => MODEL_SEGMENT.test(s));
  if (!segment) return null;
  const label = segment.replace(MODEL_GLYPH, '').trim();
  // Bounded, and rejected outright if it is not the shape of a model name — a
  // wrong label here would misreport live state, so no label beats a bad one.
  return label && label.length <= 40 ? label : null;
}

// The context-window percentage the same status bar shows, when the user has
// the context component enabled — there is no fallback source for this one
// anywhere else in the codebase (unlike the model, which the transcript-
// derived pill also names, just less freshly). Absent the statusline (no
// custom statusline at all, the context component deselected, a dormant
// session, or any Codex session — a different TUI with no such bar) this is
// simply null and the chip stays hidden, never a guess.
export function paneContextPercent(paneText) {
  const segments = statusBarSegments(paneText);
  const segment = segments?.find((s) => CONTEXT_BAR.test(s));
  const match = segment?.match(CONTEXT_BAR);
  if (!match) return null;
  const pct = Number(match[1]);
  return pct >= 0 && pct <= 100 ? pct : null;
}

export function classifyPane(paneText, agent, options, parse = classify) {
  return adapterFor(agent).terminal.classify?.(paneText, options, parse) || { status: 'unknown' };
}

export function hasBackgroundShell(paneText, agent = 'claude') {
  const pattern = adapterFor(agent).terminal.backgroundShellPattern;
  if (!pattern) return false;
  const recent = stripAnsi(paneText).split('\n').filter((l) => l.trim()).slice(-12).join('\n');
  return pattern.test(recent);
}

export function claudeBackgroundShellCount(paneText) {
  const lines = stripAnsi(paneText).trimEnd().split('\n');
  const prompt = lines.findLastIndex((line) => /^\s*❯(?:\s|$)/.test(line));
  if (prompt === -1 || lines[prompt].trim() !== '❯') return 0;
  const footer = lines.slice(prompt + 1).join('\n').trim();
  if (/·\s*\d+\s+(?:monitors?|MCP tasks?|background tasks?)\b/.test(footer)) return 0;
  const match = footer.match(/·\s*(\d+)\s+shells?\s*(?:·|$)/m);
  return match ? Number(match[1]) : 0;
}

// Claude Code's timed auto-mode safety check: a permission prompt that denies
// itself when the countdown runs out ("⚠ Claude Code will automatically block
// this request in 1:47, to avoid holding up an unattended session", or "in about
// 2 minutes" / "in about 40 seconds" under reduced motion). Its session file says
// 'waiting' like any other prompt, so only the pane tells it apart.
// Only the live dialog counts: the last line that starts with the ⚠ banner, with
// no transcript bullet (⏺) after it, so the same words quoted earlier in the
// conversation never mark a later ordinary prompt. The banner wraps on a narrow
// pane, so the next few lines are joined before matching.
// Returns the seconds left (rounded, for the "about" form), or null.
const AUTO_BLOCK_START_RE = /^\s*⚠\s+Claude Code will automatically block/;
const AUTO_BLOCK_RE = /^⚠ Claude Code will automatically block this request in (?:about (\d+) (minute|second)s?|(\d+):(\d{2})), to avoid holding up an unattended session/;
export function autoBlockCountdown(paneText) {
  const lines = stripAnsi(paneText || '').split('\n');
  const start = lines.findLastIndex((l) => AUTO_BLOCK_START_RE.test(l));
  if (start < 0 || lines.slice(start + 1).some((l) => /^\s*⏺/.test(l))) return null;
  const m = AUTO_BLOCK_RE.exec(lines.slice(start, start + 4).join(' ').replace(/\s+/g, ' ').trim());
  if (!m) return null;
  const secondsLeft = m[1] ? Number(m[1]) * (m[2] === 'minute' ? 60 : 1) : Number(m[3]) * 60 + Number(m[4]);
  return { secondsLeft };
}

// Send literal keys / named keys (e.g. "Enter", "Up", "2") to a session.
export async function sendKeys(name, keys, socket = '') {
  await tmux(socket, ['send-keys', '-t', name, ...keys]);
}

// Deliver a (possibly multi-line) block into a pane via tmux's paste buffer, WITHOUT
// submitting it (no Enter). Using the buffer — not `send-keys -l` — is what makes it
// safe for the review-first prefill: send-keys injects embedded newlines literally, so
// a TUI treats the first newline as Enter and submits early, and a leading `-` gets
// misparsed as a tmux flag.
//
// `-p` (BRACKETED paste) is load-bearing and must not be dropped — the buffer alone is
// NOT enough. Measured against tmux + a real Claude TUI: `paste-buffer` without `-p`
// puts a literal CR on the pty for every newline, so the TUI submits at the first one
// and treats each following line as a separate queued message. A three-line prompt
// landed in the transcript as two user messages; with `-p` the identical text landed as
// ONE user message with its newlines intact (31-line paste verified too — full text,
// never the TUI's `[Pasted text #N]` display placeholder). tmux only emits the
// ESC[200~/ESC[201~ wrapper when the pane's app has enabled bracketed paste, so `-p` is
// a no-op — byte-for-byte the old behaviour — against anything that hasn't (verified
// against a plain `cat`), which is why it is safe to apply unconditionally rather than
// per agent. Ordering keeps sendText's trailing Enter a submit and not a swallowed
// newline: the end marker precedes it on the same byte stream.
async function pasteBlock(name, text, socket = '', run = tmux) {
  // tmux's load-buffer of an empty file creates no buffer, so the paste-buffer
  // after it fails with "no buffer" — an image-only message has no prose to paste.
  if (!text) return;
  const tmpFile = path.join(os.tmpdir(), `cm-${crypto.randomBytes(5).toString('hex')}.txt`);
  const buf = `cm${crypto.randomBytes(3).toString('hex')}`;
  fs.writeFileSync(tmpFile, text, 'utf8');
  try {
    await run(socket, ['load-buffer', '-b', buf, tmpFile]);
    await run(socket, ['paste-buffer', '-p', '-b', buf, '-t', name]);
    await run(socket, ['delete-buffer', '-b', buf]).catch(() => {});
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
}

// Empty the pane's composer, and CONFIRM it rather than assuming.
//
// Why this is needed at all: interrupting a turn makes Claude Code restore the
// interrupted prompt into its OWN composer. Verified against a live pane — and it
// is length-dependent, which is what makes it so easy to miss: a 72-character
// prompt was not restored, a 281-character one was. Every paste from the chat view
// lands at the cursor, so a restored prompt silently fuses with whatever is pasted
// next and the agent receives ONE concatenated prompt (the exact reported bug:
// "…count from 1 to 40.OK, I am running the toolbox now…").
//
// Ctrl+U kills to the start of the line, so a multi-line draft needs one press per
// line — hence a bounded loop that re-reads the pane instead of a fixed number of
// presses. `capture-pane -e` is required: paneComposerIsEmpty has to tell faint
// ghost text (not content, and replaced by a paste anyway) from something typed,
// and it fails safe by reporting NOT empty when it cannot tell. Returns true only
// on a confirmed-empty composer, so a caller can decide what to do when the pane
// will not come clean rather than pasting into it blind.
export async function clearComposer(name, socket = '', { capture = capturePaneStyled, run = tmux, maxPresses = 12, agent } = {}) {
  for (let i = 0; i <= maxPresses; i += 1) {
    if (paneComposerIsEmpty(await capture(name, 6, socket), agent)) return true;
    await run(socket, ['send-keys', '-t', name, ...adapterFor(agent).terminal.clearKeys]);
    // The TUI redraws asynchronously, so re-reading immediately would judge the
    // previous frame and burn the whole budget in a few milliseconds.
    await new Promise((r) => setTimeout(r, 60));
  }
  return paneComposerIsEmpty(await capture(name, 6, socket), agent);
}

// Prefill a pane's input with text but DON'T submit it — no Enter, so a human reviews
// and hits Enter themselves. Contrast sendText, which pastes + Enter. Delivered as a
// single paste block (see pasteBlock) so a multi-line note is never auto-submitted at
// its first newline. Used to deliver a snooze note into a woken session for review.
export async function prefillPane(name, text, socket = '', run = tmux) {
  await pasteBlock(name, text, socket, run);
}

// The pane's current title. Claude writes "<status-glyph> <summary>" here via OSC
// once it has booted (claudeTitle rejects tmux's default hostname title), so this
// is the readiness signal a post-resume prefill waits on. Empty on failure.
export async function paneTitle(name, socket = '') {
  try {
    const { stdout } = await tmux(socket, ['display-message', '-p', '-t', name, '#{pane_title}']);
    return stdout.trim();
  } catch {
    return '';
  }
}

export async function killSession(name, socket = '') {
  await gentleKill((a) => tmux(socket, a), { session: name });
}

// Deliver a (possibly multi-line) follow-up message via the paste buffer (avoids the
// shell-escaping pitfalls of `send-keys -l`) AND submit it with a trailing Enter.
// Shares the paste-block mechanism with prefillPane, which omits the Enter. `run` is
// the low-level tmux runner (test seam).
// A trailing backslash is held back by Claude Code's composer: `\` + Enter is its
// line-continuation, so the Enter becomes a newline and the prompt is never
// submitted (verified against a live pane). A trailing space defuses it without
// altering the message.
export async function sendText(name, text, socket = '', run = tmux, { wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
  // Telemetry: whatever Agent Wrangler pastes is not a human typing in the pane.
  // A caller that knows the source (a chat send, a schedule) noted it already.
  notePrompt(text, 'mail', { fallback: true });
  await pasteBlock(name, text.endsWith('\\') ? `${text} ` : text, socket, run);
  await wait(120);
  await run(socket, ['send-keys', '-t', name, 'Enter']);
}
