import { adapterFor } from './agents/index.js';
import { notePrompt } from './prompt-ledger.js';
import { mcpSeenAt as defaultMcpSeenAt } from './mcp-activity.js';
import crypto from 'node:crypto';
import { wakeDir } from './wake-dir.js';
import { retryRetryable } from './wake-retry.js';
import { findClaudeSocket as defaultFindSocket, sendToClaudeSocket as defaultSendSocket } from './claude-socket.js';

// Deliver mail to a live session. A dormant recipient keeps its mail unread
// until it is resumed by a human or another workflow, unless `wakesDormant()`
// is true: then it is resumed bare and the notification follows through the
// gated live path on the next sweep, so it never pastes into a booting pane or
// over a draft. With `deps.infoOnly` the batch holds only info mail: it is
// delivered to a session that is mid-turn and otherwise deferred, never waking
// a dormant session or starting a turn on an idle one. It never waits for a
// relaunched session's MCP, and a Claude socket send needs the live process's
// own status file, read just before sending, to agree it is mid-turn.
export async function deliverMailNotification(to, text, deps) {
  notePrompt(text, 'mail');
  const { tmuxFor, socketFor, sessionManager, paneDeferral } = deps;
  const mcpSeenAt = deps.mcpSeenAt ?? defaultMcpSeenAt;
  const mcpReadyTimeoutMs = deps.mcpReadyTimeoutMs ?? MCP_READY_TIMEOUT_MS;
  const mcpReadyPollMs = deps.mcpReadyPollMs ?? MCP_READY_POLL_MS;
  const entry = sessionManager.entryFor(to);
  if (!entry || entry.archivedAt) return { mode: 'skip' };

  const target = tmuxFor(to);
  if (deps.infoOnly && (!target || deps.statusFor?.(to) !== 'working')) {
    return { mode: 'deferred', reason: 'info mail waits for a turn' };
  }
  const mcpPending = () => {
    const relaunchedAt = entry.relaunchedAt;
    const relaunchAge = Date.now() - relaunchedAt;
    return typeof relaunchedAt === 'number' && relaunchAge >= 0 && relaunchAge <= mcpReadyTimeoutMs
      && mcpSeenAt(to) <= relaunchedAt;
  };
  if (deps.infoOnly && mcpPending()) return { mode: 'deferred', reason: 'info mail waits for MCP' };
  if (!target) {
    if (!deps.wakesDormant?.()) return { mode: 'deferred', reason: 'no tmux target' };
    if (entry.snooze) return { mode: 'deferred', reason: 'snoozed, not waking' };
    return wakeDormant(to, entry, deps);
  }

  let declined = false;
  const wanted = deps.infoOnly || !deps.actionPending ? undefined
    : () => { if (deps.actionPending()) return true; declined = true; return false; };
  const beforeSend = async () => {
    if (mcpPending()) await waitForMcpReady(to, entry.relaunchedAt, mcpSeenAt, mcpReadyTimeoutMs, mcpReadyPollMs);
    return wanted?.();
  };
  let reason = null;
  const onDefer = (r) => { reason = r; };
  const delivery = await liveTransport(to, entry, target, text, socketFor(to), paneDeferral, beforeSend, onDefer, deps, false, wanted);
  if (declined) return { mode: 'deferred', reason: 'action mail already read' };
  return delivery === 'deferred' ? { mode: 'deferred', reason } : { mode: 'live' };
}

export async function deliverNotice(to, text, deps) {
  notePrompt(text, 'mail');
  return retryRetryable(() => attemptNotice(to, text, deps), deps.retry);
}

async function attemptNotice(to, text, deps) {
  const entry = deps.sessionManager.entryFor(to);
  if (!entry || entry.archivedAt || entry.snooze) return { mode: 'skip' };
  const target = deps.tmuxFor(to);
  if (!target) {
    if (!deps.wakesDormant?.()) return { mode: 'skip' };
    return wakeDormant(to, entry, deps, text);
  }
  return sendNotice(to, entry, target, text, deps.socketFor(to), deps);
}

async function sendNotice(to, entry, target, text, socket, deps) {
  let reason = null;
  const canDeliver = () => {
    const current = deps.sessionManager.entryFor(to);
    return Boolean(current && !current.archivedAt && !current.snooze);
  };
  const beforeSend = async () => {
    const since = entry.relaunchedAt;
    const timeout = deps.mcpReadyTimeoutMs ?? MCP_READY_TIMEOUT_MS;
    const seen = deps.mcpSeenAt ?? defaultMcpSeenAt;
    if (typeof since === 'number' && Date.now() - since >= 0 && Date.now() - since <= timeout && seen(to) <= since) {
      await waitForMcpReady(to, since, seen, timeout, deps.mcpReadyPollMs ?? MCP_READY_POLL_MS);
    }
    return canDeliver();
  };
  const result = await liveTransport(to, entry, target, text, socket, deps.paneDeferral, beforeSend,
    (r) => { reason = r; }, deps, true, canDeliver);
  const current = deps.sessionManager.entryFor(to);
  if (result === 'skip' || !current || current.archivedAt || current.snooze) return { mode: 'skip' };
  return result === 'deferred' ? { mode: 'deferred', reason } : { mode: 'live' };
}

async function wakeDormant(to, entry, deps, notice = null) {
  const { sessionManager, tmuxFor } = deps;
  const dir = await wakeDir(entry, to);
  const fresh = sessionManager.entryFor(to);
  if (!fresh || fresh.archivedAt) return { mode: 'skip' };
  if (fresh.snooze) return notice === null ? { mode: 'deferred', reason: 'snoozed, not waking' } : { mode: 'skip' };
  if (tmuxFor(to)) return notice === null ? { mode: 'deferred', reason: 'woken by another resume, delivering next sweep' } : sendNotice(to, fresh, tmuxFor(to), notice, deps.socketFor(to), deps);
  try {
    const carriesIntent = notice !== null && !sessionManager.isResuming?.(to) && adapterFor(fresh.agent).resumeCarriesIntent;
    const result = await sessionManager.resume(to, dir, notice === null
      ? { reason: 'mail', automatic: true }
      : { intent: notice, reason: 'status-notice', automatic: true });
    if (notice !== null) {
      const current = sessionManager.entryFor(to);
      if (!current || current.archivedAt || current.snooze) return { mode: 'skip' };
      if (!carriesIntent) await sendNotice(to, current, result?.tmux ?? tmuxFor(to), notice, current.socket ?? deps.socketFor(to), deps);
      return { mode: 'dormant' };
    }
  } catch (err) {
    const now = sessionManager.entryFor(to);
    if (now?.archivedAt) return { mode: 'skip' };
    if (now?.snooze) return notice === null ? { mode: 'deferred', reason: 'snoozed, not waking' } : { mode: 'skip' };
    throw err;
  }
  return { mode: 'deferred', reason: 'woken dormant session, delivering next sweep' };
}

// A live Claude session gets the notification over its cross-session socket: the
// session reads it between tool calls or starts a turn when idle, and it never
// touches the composer, so a half-typed draft is safe. Codex, a session with no
// socket, or a failed send falls back to the pane paste, gated by paneDeferral so
// it can never land in the middle of a prompt. beforeSend (the MCP-ready wait
// after a relaunch) runs before either.
async function liveTransport(id, entry, tmux, text, socket, paneDeferral, beforeSend, onDefer, deps, queueOnDefer = false, canDeliver) {
  if (adapterFor(entry.agent).terminal.socketMail) {
    const target = (deps.findSocket ?? defaultFindSocket)(entry.liveSessionId || id);
    if (target) {
      try {
        if (await beforeSend() === false) return 'skip';
        if (deps.infoOnly && (deps.statusFor?.(id) !== 'working'
          || (deps.findSocket ?? defaultFindSocket)(entry.liveSessionId || id)?.status !== 'working')) {
          onDefer?.('info mail waits for a turn');
          return 'deferred';
        }
        // Claude suppresses identical peer content even after a successful
        // socket write. Give each notification fresh content, including when
        // successive batches have the same unread count. Keep pane text intact.
        await (deps.sendSocket ?? defaultSendSocket)(target, `${text}\n[Notification: ${crypto.randomUUID()}]`);
        return 'sent';
      } catch { /* fall back to the paste below */ }
    }
  }
  // Codex accepts guidance during a turn, but the paste still needs clear input
  // and no dialog. Claude's paste fallback continues to wait until idle, so it
  // has no moment to deliver info mail, which must not start a turn.
  return paneDeferral.deliverOrDefer({
    id, text, tmux, socket, deferWhileWorking: true, allowWhileWorking: adapterFor(entry.agent).terminal.allowWhileWorking,
    requireWorking: !!deps.infoOnly, queueOnDefer, beforeSend, onDefer, canDeliver,
  });
}

const MCP_READY_TIMEOUT_MS = 15000;
const MCP_READY_POLL_MS = 250;

// Wait for a recently resumed live process to report its MCP connection rather
// than accepting a stale timestamp from the previous process.
async function waitForMcpReady(cardId, since, mcpSeenAt, timeoutMs, pollMs) {
  const deadline = Date.now() + timeoutMs;
  do {
    if (mcpSeenAt(cardId) > since) return true;
    await new Promise((r) => setTimeout(r, pollMs));
  } while (Date.now() < deadline);
  return false;
}
