import { inboxOf, needsAction, sessionName, displayOptions, answerPayload, hasQuestions, questionCount } from './inbox-model.js';

function shortLine(value, max) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (text.length <= max) return text;
  const prefix = text.slice(0, max - 1);
  const boundary = text[max - 1] === ' ' ? prefix.length : prefix.lastIndexOf(' ');
  const end = boundary >= max / 2 ? boundary : prefix.length;
  const cut = /[\uD800-\uDBFF]/.test(text[end - 1]) ? end - 1 : end;
  return `${text.slice(0, cut).trimEnd()}…`;
}

function toastBody(graph, item) {
  const prefix = hasQuestions(item) ? `${questionCount(item)} · ` : '';
  const room = 80 - prefix.length;
  const name = sessionName(graph, item.sessionId);
  const task = shortLine(inboxOf(graph)?.sessions?.[item.sessionId]?.taskName, prefix ? 40 : 60);
  return prefix + (task ? `${shortLine(name, room - task.length - 3)} · ${task}` : shortLine(name, room));
}

// Core shows at most three toast actions, so option buttons go on a toast
// only when every option fits beside View request. A request with questions
// is answered step by step on its card, so its toast only opens it.
const MAX_TOAST_OPTIONS = 2;

function toastActions(item) {
  const options = hasQuestions(item) ? [] : displayOptions(item);
  if (!options.length || options.length > MAX_TOAST_OPTIONS) return [{ id: 'view', label: 'View request', primary: true }];
  const recommended = options.some((o) => o.recommended);
  return [
    ...options.map((o, i) => ({ id: `option:${o.id}`, label: o.label, primary: recommended ? o.recommended : i === 0 })),
    { id: 'view', label: 'View request' },
  ];
}

// Which version of a request a toast shows: its revision, with updatedAt for
// a graph from before revisions (two versions can share a millisecond).
const versionOf = (item) => `${item.revision ?? ''}:${item.updatedAt ?? ''}`;

export function createInboxToasts(api, openItem) {
  const seen = new Set();
  const active = new Map();
  let initialised = false;
  let latest = null;
  const enabled = () => api.settings()?.toastNotifications !== false;

  function withdraw(id) {
    active.delete(id);
    api.ui.withdraw(id);
  }

  api.settings.onChange?.(() => {
    if (!enabled()) for (const id of active.keys()) withdraw(id);
  });

  // An option click answers only the request the toast showed: still open,
  // unchanged, and still offering that option. Anything else opens it, so the
  // human sees why.
  function answer(shown, optionId) {
    const item = inboxOf(latest)?.items.find((i) => i.id === shown.id);
    const payload = item && item.state === 'open' && versionOf(item) === versionOf(shown)
      ? answerPayload(item, { optionId }) : null;
    if (payload && typeof api.send === 'function') api.send(payload);
    else openItem(shown.id);
  }

  function show(graph, item) {
    const token = { version: versionOf(item) };
    active.set(item.id, token);
    try {
      Promise.resolve(api.ui.notify({
        id: item.id,
        title: shortLine(item.title, 120),
        body: toastBody(graph, item),
        actions: toastActions(item),
      })).then((action) => {
        if (active.get(item.id) !== token) return;
        active.delete(item.id);
        if (!enabled()) return;
        if (action === 'view') openItem(item.id);
        else if (typeof action === 'string' && action.startsWith('option:')) answer(item, action.slice(7));
      }).catch(() => {
        if (active.get(item.id) === token) active.delete(item.id);
      });
    } catch {
      active.delete(item.id);
    }
  }

  return {
    update(graph) {
      const inbox = inboxOf(graph);
      if (!inbox) return;
      latest = graph;
      const actionable = new Set(inbox.items.filter(needsAction).map((item) => item.id));
      const on = enabled();
      for (const id of active.keys()) {
        if (!on || !actionable.has(id)) withdraw(id);
      }
      for (const item of inbox.items) {
        const token = active.get(item.id);
        if (token && item.state === 'open' && token.version !== versionOf(item)) {
          show(graph, item);
          continue;
        }
        if (seen.has(item.id)) continue;
        seen.add(item.id);
        if (!initialised || !on || item.state !== 'open') continue;
        show(graph, item);
      }
      initialised = true;
    },
  };
}
