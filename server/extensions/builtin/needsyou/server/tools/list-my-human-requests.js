import { okWithNotices, errorResult, NO_IDENTITY } from './result.js';

export const RECENT_MS = 24 * 60 * 60_000;

// The caller's own requests: open and answered ones, plus those closed in the
// last 24 hours, so an agent that lost a delivered answer (a compaction, a
// restart) can recover it. Returning an answer is its receipt: the item is
// marked delivered, so the human is not asked to resend it.
export function makeListMyHumanRequestsTool({ now = Date.now } = {}) {
  return {
    name: 'list_my_human_requests',
    description:
      'List your own requests in the human\'s "Needs you" queue: the open and answered ones, plus '
      + 'any closed in the last 24 hours, as {id, kind, title, state, resolvedReason, resolvedNote, answer}. '
      + 'A request with questions also lists them as {id, title}, and its answer has answers: {questionId, optionId, text} '
      + 'per question, both null when the human skipped it. Call it '
      + 'after a restart or a compaction to recover an answer you may have missed, or to find an id '
      + 'to withdraw. An answer listed here counts as received, and a request that closed without an answer is listed with its reason. It reads only the session you are running in; there is no session parameter. '
      + 'Never for status updates, summaries, or "done" notices.',
    inputSchema: () => ({}),
    async handler({ host, caller }) {
      if (caller == null) return errorResult(NO_IDENTITY);
      const store = host.stores.inbox;
      const mine = (i) => i.source === 'agent' && i.sessionId === caller;
      const received = store.snapshot().filter((i) => mine(i) && i.state === 'answered').map((i) => store.markReceived(i.id));
      const notices = store.takeCloseNotices(caller);
      if (received.length || notices.length) await host.rebuild();
      const since = now() - RECENT_MS;
      const requests = store.snapshot()
        .filter((i) => mine(i) && (i.state !== 'resolved' || i.updatedAt >= since))
        .map((i) => ({
          id: i.id,
          kind: i.kind,
          title: i.title,
          state: i.state,
          resolvedReason: i.resolvedReason,
          resolvedNote: i.resolvedNote,
          ...(i.questions.length ? { questions: i.questions.map((q) => ({ id: q.id, title: q.title })) } : {}),
          answer: i.answer ? { optionId: i.answer.optionId, text: i.answer.text, ...(i.answer.answers ? { answers: i.answer.answers } : {}) } : null,
        }));
      return okWithNotices({ requests }, null, notices);
    },
  };
}
