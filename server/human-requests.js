import crypto from 'node:crypto';
import { readJsonOrLoud, writeJsonAtomic } from './atomic-json.js';

export const HUMAN_REQUEST_KINDS = ['decision', 'approval', 'question', 'action'];
export const HUMAN_REQUEST_STATES = ['open', 'answered', 'dismissed'];
export const HUMAN_REQUEST_URGENCIES = ['normal', 'high'];
export const HUMAN_REQUEST_LIMITS = Object.freeze({
  key: 120,
  title: 120,
  body: 8000,
  options: 6,
  optionLabel: 80,
  optionDescription: 300,
  answerText: 4000,
  viewParams: 8,
  viewParam: 200,
  perExtension: 100,
});

const KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]*$/;
const OPTION_ID_RE = /^[a-z0-9][a-z0-9-]{0,31}$/;
const VIEW_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const PARAM_RE = /^[A-Za-z][A-Za-z0-9_-]{0,31}$/;
const L = HUMAN_REQUEST_LIMITS;

const has = (v) => v !== undefined && v !== null;
const isStr = (v) => typeof v === 'string';
const singleLine = (s) => s.replace(/\s+/g, ' ').trim();

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.values(value).forEach(deepFreeze);
    Object.freeze(value);
  }
  return value;
}

function checkKey(key, where) {
  if (!isStr(key) || !key || key.length > L.key || !KEY_RE.test(key)) {
    throw new TypeError(`${where}: key must be 1-${L.key} characters of letters, digits, '.', '_', ':' or '-', starting with a letter or digit`);
  }
  return key;
}

function checkOptions(raw, where) {
  if (!Array.isArray(raw)) throw new TypeError(`${where}: options must be an array`);
  if (raw.length > L.options) throw new TypeError(`${where}: at most ${L.options} options`);
  const ids = new Set();
  return raw.map((o, i) => {
    if (!o || typeof o !== 'object') throw new TypeError(`${where}: options[${i}] must be an object`);
    if (!isStr(o.id) || !OPTION_ID_RE.test(o.id)) throw new TypeError(`${where}: options[${i}].id must match ${OPTION_ID_RE}`);
    if (ids.has(o.id)) throw new TypeError(`${where}: options[${i}].id "${o.id}" is used twice`);
    ids.add(o.id);
    const label = isStr(o.label) ? singleLine(o.label) : '';
    if (!label || label.length > L.optionLabel) throw new TypeError(`${where}: options[${i}].label must be 1-${L.optionLabel} characters`);
    const option = { id: o.id, label };
    if (has(o.description)) {
      if (!isStr(o.description) || o.description.trim().length > L.optionDescription) {
        throw new TypeError(`${where}: options[${i}].description must be a string of at most ${L.optionDescription} characters`);
      }
      if (o.description.trim()) option.description = o.description.trim();
    }
    return option;
  });
}

function checkOpen(raw, where) {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new TypeError(`${where}: open must be { view, params? } or null`);
  if (!isStr(raw.view) || !VIEW_RE.test(raw.view)) throw new TypeError(`${where}: open.view must match ${VIEW_RE}`);
  const params = {};
  if (has(raw.params)) {
    if (typeof raw.params !== 'object' || Array.isArray(raw.params)) throw new TypeError(`${where}: open.params must be an object of strings`);
    const entries = Object.entries(raw.params);
    if (entries.length > L.viewParams) throw new TypeError(`${where}: open.params takes at most ${L.viewParams} keys`);
    for (const [k, v] of entries) {
      if (!PARAM_RE.test(k) || k === 'view') throw new TypeError(`${where}: open.params key "${k}" must match ${PARAM_RE} and not be "view"`);
      if (!isStr(v) || v.length > L.viewParam) throw new TypeError(`${where}: open.params.${k} must be a string of at most ${L.viewParam} characters`);
      params[k] = v;
    }
  }
  return { view: raw.view, params };
}

function checkContent(input, where, { partial }) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new TypeError(`${where}: expected an object`);
  const out = {};
  if (has(input.kind) || !partial) {
    if (!HUMAN_REQUEST_KINDS.includes(input.kind)) throw new TypeError(`${where}: kind must be one of ${HUMAN_REQUEST_KINDS.join(', ')}`);
    out.kind = input.kind;
  }
  if (has(input.title) || !partial) {
    const title = isStr(input.title) ? singleLine(input.title) : '';
    if (!title || title.length > L.title) throw new TypeError(`${where}: title must be 1-${L.title} characters`);
    out.title = title;
  }
  if (has(input.body)) {
    if (!isStr(input.body) || input.body.trim().length > L.body) throw new TypeError(`${where}: body must be a string of at most ${L.body} characters`);
    out.body = input.body.trim();
  } else if (!partial) out.body = '';
  if (has(input.options)) out.options = checkOptions(input.options, where);
  else if (!partial) out.options = [];
  if (has(input.urgency)) {
    if (!HUMAN_REQUEST_URGENCIES.includes(input.urgency)) throw new TypeError(`${where}: urgency must be one of ${HUMAN_REQUEST_URGENCIES.join(', ')}`);
    out.urgency = input.urgency;
  } else if (!partial) out.urgency = 'normal';
  if (input.open !== undefined) out.open = checkOpen(input.open, where);
  else if (!partial) out.open = null;
  return out;
}

export function hrefFor(extId, open) {
  if (!open) return null;
  const params = new URLSearchParams(open.params).toString();
  return `#view=ext:${extId}:${open.view}${params ? `&${params}` : ''}`;
}

function sameContent(a, b) {
  return JSON.stringify([a.kind, a.title, a.body, a.options, a.urgency, a.open])
    === JSON.stringify([b.kind, b.title, b.body, b.options, b.urgency, b.open]);
}

function checkAnswer(options, { optionId = null, text = null } = {}, where) {
  if (has(optionId) && !isStr(optionId)) throw new TypeError(`${where}: optionId must be a string`);
  if (has(text) && !isStr(text)) throw new TypeError(`${where}: text must be a string`);
  const choice = optionId || null;
  const note = text?.trim() || null;
  if (choice && !options.some((o) => o.id === choice)) throw new TypeError(`${where}: "${choice}" is not one of this request's options`);
  if (note && note.length > L.answerText) throw new TypeError(`${where}: text must be at most ${L.answerText} characters`);
  if (!choice && !note) throw new TypeError(`${where}: ${options.length ? 'choose an option or give text' : 'the answer needs text'}`);
  return { optionId: choice, text: note };
}

function restore(raw) {
  try {
    if (!raw || !isStr(raw.id) || !/^hrq_[a-f0-9]{12}$/.test(raw.id) || !isStr(raw.extId) || !raw.extId) return null;
    if (!HUMAN_REQUEST_STATES.includes(raw.state)) return null;
    checkKey(raw.key, 'restore');
    const content = checkContent(raw, 'restore', { partial: false });
    let answer = null;
    if (raw.state === 'answered') {
      if (!raw.answer || typeof raw.answer !== 'object') return null;
      const checked = checkAnswer(content.options, raw.answer, 'restore');
      answer = { ...checked, at: Number(raw.answer.at) || 0, by: isStr(raw.answer.by) ? raw.answer.by : null };
    }
    const dismissed = raw.state === 'dismissed' && raw.dismissed && typeof raw.dismissed === 'object'
      ? { at: Number(raw.dismissed.at) || 0, by: isStr(raw.dismissed.by) ? raw.dismissed.by : null }
      : null;
    if (raw.state === 'dismissed' && !dismissed) return null;
    return {
      id: raw.id, extId: raw.extId, key: raw.key, ...content, state: raw.state, answer, dismissed,
      createdAt: Number(raw.createdAt) || 0, updatedAt: Number(raw.updatedAt) || 0,
    };
  } catch {
    return null;
  }
}

// `bus` is a private event bus (server/events.js), never the extension-facing
// one: an answer goes to the extension that raised the request alone, on
// `owner:<extId>`, and every change goes to queue holders on `queue`.
export function createHumanRequestStore({ file = null, bus = null, onError = () => {}, now = () => Date.now() } = {}) {
  const byKey = new Map();
  const slot = (extId, key) => `${extId}\u0000${key}`;
  if (file) {
    const saved = readJsonOrLoud(file, 'extension human requests');
    const ids = new Set();
    for (const raw of Array.isArray(saved?.requests) ? saved.requests : []) {
      const r = restore(raw);
      if (!r) onError('[human-requests] dropped an unreadable saved request', raw?.id ?? null);
      else if (ids.has(r.id) || byKey.has(slot(r.extId, r.key))) onError('[human-requests] dropped a duplicate saved request', r.id);
      else {
        ids.add(r.id);
        byKey.set(slot(r.extId, r.key), r);
      }
    }
  }

  const project = (r) => deepFreeze({ ...structuredClone(r), href: hrefFor(r.extId, r.open) });

  function commit(mutate) {
    const next = new Map(byKey);
    mutate(next);
    if (file) writeJsonAtomic(file, { version: 1, requests: [...next.values()] });
    byKey.clear();
    for (const [k, v] of next) byKey.set(k, v);
  }

  function announce(type, r) {
    if (!bus) return;
    const request = project(r);
    bus.emit('queue', deepFreeze({ type, request }));
    if (type === 'answered' || type === 'dismissed') bus.emit(`owner:${r.extId}`, deepFreeze({ type, request }));
  }

  function findById(id) {
    if (!isStr(id)) return null;
    for (const r of byKey.values()) if (r.id === id) return r;
    return null;
  }

  return {
    raise(extId, input) {
      const where = 'humanRequests.raise';
      const key = checkKey(input?.key, where);
      const content = checkContent(input, where, { partial: false });
      const existing = byKey.get(slot(extId, key));
      if (existing) {
        if (existing.state !== 'open' || sameContent(existing, content)) return project(existing);
        const updated = { ...existing, ...content, updatedAt: now() };
        commit((m) => m.set(slot(extId, key), updated));
        announce('updated', updated);
        return project(updated);
      }
      const own = [...byKey.values()].filter((r) => r.extId === extId).length;
      if (own >= L.perExtension) throw new RangeError(`${where}: at most ${L.perExtension} requests per extension; withdraw some first`);
      const at = now();
      const created = { id: `hrq_${crypto.randomBytes(6).toString('hex')}`, extId, key, ...content, state: 'open', answer: null, dismissed: null, createdAt: at, updatedAt: at };
      commit((m) => m.set(slot(extId, key), created));
      announce('raised', created);
      return project(created);
    },

    update(extId, key, patch) {
      const where = 'humanRequests.update';
      checkKey(key, where);
      const content = checkContent(patch, where, { partial: true });
      const existing = byKey.get(slot(extId, key));
      if (!existing) return null;
      if (existing.state !== 'open') return project(existing);
      const merged = { ...existing, ...content };
      if (sameContent(existing, merged)) return project(existing);
      const updated = { ...merged, updatedAt: now() };
      commit((m) => m.set(slot(extId, key), updated));
      announce('updated', updated);
      return project(updated);
    },

    withdraw(extId, key) {
      checkKey(key, 'humanRequests.withdraw');
      const existing = byKey.get(slot(extId, key));
      if (!existing) return false;
      commit((m) => m.delete(slot(extId, key)));
      announce('withdrawn', existing);
      return true;
    },

    get(extId, key) {
      const r = isStr(key) ? byKey.get(slot(extId, key)) : null;
      return r ? project(r) : null;
    },

    list(extId) {
      return [...byKey.values()].filter((r) => r.extId === extId).map(project);
    },

    all() {
      return [...byKey.values()].map(project);
    },

    byId(id) {
      const r = findById(id);
      return r ? project(r) : null;
    },

    answer(id, { optionId = null, text = null } = {}, by = null) {
      const where = 'humanQueue.answer';
      const r = findById(id);
      if (!r) throw new Error(`${where}: unknown request ${id}`);
      if (r.state !== 'open') throw new Error(`${where}: request ${id} is ${r.state}`);
      const checked = checkAnswer(r.options, { optionId, text }, where);
      const at = now();
      const answered = { ...r, state: 'answered', answer: { ...checked, at, by }, updatedAt: at };
      commit((m) => m.set(slot(r.extId, r.key), answered));
      announce('answered', answered);
      return project(answered);
    },

    dismiss(id, by = null) {
      const where = 'humanQueue.dismiss';
      const r = findById(id);
      if (!r) throw new Error(`${where}: unknown request ${id}`);
      if (r.state !== 'open') throw new Error(`${where}: request ${id} is ${r.state}`);
      const at = now();
      const dismissed = { ...r, state: 'dismissed', dismissed: { at, by }, updatedAt: at };
      commit((m) => m.set(slot(r.extId, r.key), dismissed));
      announce('dismissed', dismissed);
      return project(dismissed);
    },
  };
}
