// Delivering the human's answer back into the asking session's prompt
// (docs/specs/01-contracts.md §6). Through host.deliver, not mail: extension
// mail is framed as an untrusted peer inviting a reply to a non-session address.

// The exact text the agent receives. The skill teaches agents to recognise the
// `[Needs you]` prefix, so this format is a contract: change it in §6 first.
export function answerText(item) {
  const lines = [`[Needs you] The human answered your request "${item.title}" (${item.id}).`];
  const { optionId, text, answers } = item.answer ?? {};
  if (item.questions?.length && answers) {
    lines.push(...questionAnswerLines(item, answers));
    if (item.questions.some((q) => !answered(answers.find((a) => a.questionId === q.id)))) {
      lines.push('Skipped questions were not answered; ask again later only if you still need them.');
    }
    return lines.join('\n');
  }
  if (optionId) {
    const option = item.options.find((o) => o.id === optionId);
    lines.push(`Choice: ${option ? option.label : optionId} (${optionId})`);
  }
  if (text) lines.push(`Note: ${text}`);
  return lines.join('\n');
}

const answered = (a) => Boolean(a?.optionId || a?.text);

// One numbered block per question, in the request's order, as Hive words it.
function questionAnswerLines(item, answers) {
  return item.questions.flatMap((q, i) => {
    const a = answers.find((x) => x.questionId === q.id) ?? {};
    const option = a.optionId ? q.options.find((o) => o.id === a.optionId) : null;
    let said;
    if (a.optionId) said = [`Choice: ${option ? option.label : a.optionId} (${a.optionId})`, ...(a.text ? [`Note: ${a.text}`] : [])];
    else if (a.text) said = [`Answer: ${a.text}`];
    else said = ['Skipped: not answered.'];
    return [`${i + 1}. ${q.title} [${q.id}]`, ...said.map((l) => `   ${l}`)];
  });
}

// Why a request closed, as the closure notice says it (contracts §6).
const CLOSED_BECAUSE = { expired: 'it expired', dismissed: 'the human dismissed it' };

export function closeNoticeText(item) {
  return [
    `[Needs you] Your request "${item.title}" (${item.id}) closed without an answer: ${CLOSED_BECAUSE[item.resolvedReason] ?? item.resolvedReason}.`,
    'No choice or approval was given. If you still need it, ask again with request_human_input; otherwise carry on without it.',
  ].join('\n');
}

export const MAX_AUTO_RETRIES = 5;
const RETRY_BASE_MS = 30_000;
const RETRY_MAX_MS = 10 * 60_000;
export const retryDelay = (retries) => Math.min(RETRY_BASE_MS * 2 ** retries, RETRY_MAX_MS);

// host.deliver's result -> the outcome to record. `outcome: 'rejected'` means
// nothing was sent (the agent was compacting or starting), so it is retried;
// `outcome: 'unknown'` means it may or may not have landed, so it is not.
export function classifyDelivery(result) {
  const error = typeof result?.error === 'string' && result.error ? result.error : null;
  if (result?.mode === 'live' || result?.mode === 'dormant') {
    if (result.outcome === 'unknown') return { delivery: 'uncertain', deliveryError: error ?? 'Sent, but the session did not confirm it.' };
    return { delivery: 'delivered', deliveryMode: result.mode };
  }
  if (result?.mode === 'error') {
    if (result.outcome === 'rejected') return { delivery: 'retry', deliveryError: error ?? 'The session was not ready.' };
    if (result.outcome === 'unknown') return { delivery: 'uncertain', deliveryError: error ?? 'It may not have reached the session.' };
    return { delivery: 'failed', deliveryError: error ?? 'delivery failed' };
  }
  return { delivery: 'failed', deliveryError: 'host.deliver returned an unexpected result' };
}

// One queue per asking session, shared by every path that sends to it (an
// answer, a retry, the sweep, a closure notice): two pastes into one terminal
// at once can fuse into one prompt. Each job re-reads the item before sending.
const queues = new WeakMap();
function enqueue(store, sessionId, job) {
  let tails = queues.get(store);
  if (!tails) queues.set(store, (tails = new Map()));
  const run = (tails.get(sessionId) ?? Promise.resolve()).then(job);
  const tail = run.catch(() => {});
  tails.set(sessionId, tail);
  tail.then(() => { if (tails.get(sessionId) === tail) tails.delete(sessionId); });
  return run;
}

function attempt(host, store, id, channel, text, ready) {
  const queued = store.get(id);
  if (!queued) throw new Error('unknown inbox item');
  return enqueue(store, queued.sessionId, async () => {
    const item = store.get(id);
    if (!item || !ready(item)) return item;
    const attemptId = store.beginDelivery(id, channel);
    if (!attemptId) return store.get(id);
    let result;
    try {
      result = await host.deliver(item.sessionId, text);
    } catch (err) {
      // It may have thrown after pasting, so the text may already be there.
      result = { mode: 'error', outcome: 'unknown', error: String(err?.message ?? err) };
    }
    const outcome = classifyDelivery(result);
    if (outcome.delivery === 'retry') {
      const { retries } = store.get(id)[channel];
      // A closure notice is never retried by the sweep: that could wake a card
      // that stopped meanwhile. It waits for the agent's next tool call.
      if (channel === 'closeNotice') Object.assign(outcome, { delivery: 'failed' });
      else Object.assign(outcome, retries < MAX_AUTO_RETRIES
        ? { delivery: 'pending', retryAt: store.now() + retryDelay(retries) }
        : { delivery: 'failed' });
    }
    return store.finishDelivery(id, channel, attemptId, outcome) ?? store.get(id);
  });
}

export const isDue = (r, t) => r?.delivery === 'pending' && (r.retryAt ?? 0) <= t;

// One delivery attempt for an `answered` item -> the item afterwards. A
// failure is recorded on the answer, never thrown: a refusal waits for the
// human's Retry, a session that was not ready is retried automatically, and a
// send that may or may not have landed waits for the human to check.
// `ready(item)` is checked again when the item's turn in its session's queue
// comes; by default the answer must still be waiting to be sent.
export async function deliverAnswer(host, store, id, { ready } = {}) {
  const item = store.get(id);
  if (!item) throw new Error('unknown inbox item');
  if (item.state !== 'answered') throw new Error(`this request is ${item.state}, not answered`);
  const check = ready ?? ((i) => isDue(i.answer, store.now()));
  return attempt(host, store, id, 'answer', answerText(item), (i) => i.state === 'answered' && check(i));
}

// Tells the asking session at once that the human dismissed its request. Only
// the human's own act sends one this way, as only it may wake a dormant card
// (like an answer). Every other closure notice, and one this could not
// deliver, reaches the agent with its next Needs you tool call
// (`takeCloseNotices`): Agent Wrangler has no way to send without waking.
export async function deliverCloseNotice(host, store, id) {
  const item = store.get(id);
  if (!item?.closeNotice) return item;
  return attempt(host, store, id, 'closeNotice', closeNoticeText(item), (i) => i.state === 'resolved' && i.closeNotice.delivery === 'pending' && i.closeNotice.attempts === 0);
}
