import { deliverAnswer } from '../answer.js';

// The human answering an agent request, retrying a failed delivery, and
// deciding who may ask. Only the human's browser sends these frames; a bad
// payload throws, which the router toasts.
export const MAX_DELIVERY_ATTEMPTS = 5;

const RESOLVED_WORDS = { delivered: 'already answered', withdrawn: 'withdrawn by the agent', expired: 'expired', dismissed: 'dismissed', 'session-archived': 'closed because its session was archived' };

function needId(msg, type) {
  const { id } = msg ?? {};
  if (typeof id !== 'string' || !id) throw new Error(`${type} needs an item id`);
  return id;
}

export const answerHandler = {
  type: 'inbox-answer',
  async handler(msg, host) {
    const id = needId(msg, 'inbox-answer');
    const store = host.stores.inbox;
    const item = store.get(id);
    if (!item) throw new Error('unknown inbox item');
    if (item.source !== 'agent') throw new Error('only an agent request can be answered');
    if (item.state === 'resolved') throw new Error(`This request is resolved, not open: it was ${RESOLVED_WORDS[item.resolvedReason] ?? 'closed'} before your answer arrived.`);
    if (item.state !== 'open') throw new Error(`this request is ${item.state}, not open`);
    const { revision } = msg;
    if (revision !== undefined && revision !== null && !Number.isInteger(revision)) throw new Error('revision must be a whole number');
    if (msg.answers !== undefined && msg.answers !== null && !Array.isArray(msg.answers)) throw new Error('answers must be a list');
    // store.answer checks the revision, the options, a nonempty answer and text length.
    store.answer(id, { optionId: msg.optionId, text: msg.text, answers: msg.answers ?? undefined, revision });
    try {
      await deliverAnswer(host, store, id, { ready: (i) => i.answer.delivery === 'pending' && i.answer.attempts === 0 });
    } finally {
      await host.rebuild();
    }
  },
};

export const retryHandler = {
  type: 'inbox-retry',
  async handler(msg, host) {
    const id = needId(msg, 'inbox-retry');
    const store = host.stores.inbox;
    const item = store.get(id);
    if (!item) throw new Error('unknown inbox item');
    const delivery = item.state === 'answered' ? item.answer?.delivery : null;
    if (!['failed', 'uncertain', 'pending'].includes(delivery)) throw new Error('only a failed delivery can be retried');
    // It may already be in the session: sending again needs the human's say-so.
    if (delivery === 'uncertain' && msg.confirm !== true) throw new Error('this answer may already have reached the session — check its terminal, then confirm to send it again');
    if (item.answer.attempts - item.answer.retries >= MAX_DELIVERY_ATTEMPTS) throw new Error('delivery keeps failing — open the session');
    const { attempts } = item.answer;
    try {
      // Unless another send got there first while this one waited its turn.
      await deliverAnswer(host, store, id, { ready: (i) => i.answer.attempts === attempts && i.answer.delivery !== 'sending' });
    } finally {
      await host.rebuild();
    }
  },
};

export const setCanAskHandler = {
  type: 'inbox-set-can-ask',
  async handler(msg, host) {
    const { sessionId, allowed } = msg ?? {};
    if (typeof sessionId !== 'string' || !sessionId) throw new Error('inbox-set-can-ask needs a sessionId');
    if (allowed !== true && allowed !== false && allowed !== null) throw new Error('allowed must be true, false or null');
    if (!host.sessions.get(sessionId)) throw new Error('unknown session');
    host.stores.inbox.setCanAskOverride(sessionId, allowed);
    await host.rebuild();
  },
};

export const answerHandlers = [answerHandler, retryHandler, setCanAskHandler];
