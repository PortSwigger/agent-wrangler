import '../test-environment.js';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { codexCostUsd, codexCostUsdByType, LONG_CONTEXT_TOKENS } from '../pricing.js';
import { priceCatalogVersion } from '../price-catalog.js';
import { codexCatalogVersion, liveCodexContextWindow } from './codex-catalog.js';

const CODEX_SESSIONS = path.join(os.homedir(), '.codex', 'sessions');
const MODELS_CACHE_PATH = path.join(os.homedir(), '.codex', 'models_cache.json');

export async function forEachRolloutLine(file, visit) {
  let stream;
  try {
    stream = fs.createReadStream(file, { encoding: 'utf8' });
    let parts = [];
    for await (const chunk of stream) {
      let start = 0;
      let nl;
      while ((nl = chunk.indexOf('\n', start)) !== -1) {
        const line = parts.length ? parts.join('') + chunk.slice(start, nl) : chunk.slice(start, nl);
        parts = [];
        if (await visit(line) === false) return;
        start = nl + 1;
      }
      if (start < chunk.length) parts.push(chunk.slice(start));
    }
    if (parts.length) await visit(parts.join(''));
  } finally {
    stream?.destroy();
  }
}

export function uuidFromName(name) {
  const m = name.match(/^rollout-.*-([0-9a-fA-F-]{36})(?:_[0-9a-fA-F-]{36})?\.jsonl$/);
  return m ? m[1] : null;
}

// Paths only, in readdir order. Split out from allRollouts because resolving ONE
// id needs nothing but the filenames — the uuid is in the name — and a stat per
// file is the expensive half of the walk.
async function rolloutPaths(sessionsDir) {
  const out = [];
  async function walk(dir) {
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) out.push(full);
    }
  }
  await walk(sessionsDir);
  return out;
}

async function allRollouts(sessionsDir) {
  const out = [];
  for (const full of await rolloutPaths(sessionsDir)) {
    const st = await fsp.stat(full).catch(() => null);
    if (st) out.push({ full, name: path.basename(full), mtimeMs: st.mtimeMs });
  }
  return out;
}

// `${sessionsDir}\0${sessionId}` -> resolved rollout path and lookup time.
// Re-walk after five seconds: a resumed Codex conversation can create a newer
// rollout with the same session id while the earlier file still exists.
//
//  - Only POSITIVE results are cached. A miss stays a miss and is re-walked, so
//    a rollout that appears after the first lookup is picked up on the next one
//    rather than being remembered as absent forever. There is no negative-TTL
//    variant: it would buy one directory walk while introducing a chat view that
//    renders empty and does not self-heal for the length of the TTL, and the
//    client has no retry of its own.
//  - A cached hit is re-checked with a cheap existsSync and evicted the moment
//    it stops resolving (the fix #96 had to make for Claude transcripts). A
//    rollout deleted or pruned under a cached path would otherwise freeze that
//    session's chat view and cost forever.
//
// This keeps most chat-view polls to one existsSync while allowing a new
// same-conversation rollout to replace an older cached path.
const pathCache = new Map();
const PATH_CACHE_TTL_MS = 5000;

export async function findRollout(sessionId, sessionsDir = CODEX_SESSIONS) {
  const key = `${sessionsDir}\0${sessionId}`;
  const hit = pathCache.get(key);
  if (hit) {
    if (Date.now() - hit.at < PATH_CACHE_TTL_MS && fs.existsSync(hit.file)) return hit.file;
    pathCache.delete(key);
  }
  let found = null;
  for (const full of await rolloutPaths(sessionsDir)) {
    if (uuidFromName(path.basename(full)) === sessionId) {
      if (!found || path.basename(full) > path.basename(found)) found = full;
    }
  }
  if (found) pathCache.set(key, { file: found, at: Date.now() });
  return found;
}

// A resumed Codex conversation keeps its original session id but writes each
// continuation to a new rollout. Cache the ordered paths with the same five-
// second discovery window as findRollout: chat polls must not walk the sessions
// tree or reread metadata every two seconds, yet a later resume must appear.
const chainCache = new Map();
const MAX_CACHED_CHAINS = 50;
// Usage scans resolve many ids from one sessions tree. Share the filename walk
// for five seconds, while an id absent from the map still re-walks immediately
// so a just-created rollout is never held behind a negative cache entry.
const candidateCache = new Map();
const MAX_CACHED_CANDIDATE_DIRS = 4;

async function rolloutCandidates(sessionsDir, sessionId, forceWalk) {
  const hit = candidateCache.get(sessionsDir);
  if (!forceWalk && hit && Date.now() - hit.at < PATH_CACHE_TTL_MS && hit.byId.has(sessionId)) return hit.byId.get(sessionId);
  const byId = new Map();
  for (const file of await rolloutPaths(sessionsDir)) {
    const id = uuidFromName(path.basename(file));
    if (!id) continue;
    const files = byId.get(id) || [];
    files.push(file);
    byId.set(id, files);
  }
  candidateCache.delete(sessionsDir);
  candidateCache.set(sessionsDir, { at: Date.now(), byId });
  if (candidateCache.size > MAX_CACHED_CANDIDATE_DIRS) candidateCache.delete(candidateCache.keys().next().value);
  return byId.get(sessionId) || [];
}

export async function firstSessionId(file) {
  let handle;
  try {
    handle = await fsp.open(file, 'r');
    const chunks = [];
    let total = 0;
    while (total < 1024 * 1024) {
      const buf = Buffer.alloc(Math.min(4096, 1024 * 1024 - total));
      const { bytesRead } = await handle.read(buf, 0, buf.length, total);
      if (!bytesRead) return null;
      const nl = buf.subarray(0, bytesRead).indexOf(0x0a);
      chunks.push(buf.subarray(0, nl < 0 ? bytesRead : nl));
      if (nl >= 0) {
        const entry = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (entry.type !== 'session_meta') return null;
        const meta = entry.payload;
        return meta?.thread_source === 'subagent' ? meta.id ?? null : meta?.session_id ?? meta?.id ?? null;
      }
      total += bytesRead;
    }
  } catch {
    return null;
  } finally {
    await handle?.close();
  }
  return null;
}

export async function findRolloutChain(sessionId, sessionsDir = CODEX_SESSIONS) {
  const key = `${sessionsDir}\0${sessionId}`;
  const hit = chainCache.get(key);
  let forceWalk = false;
  if (hit) {
    if (Date.now() - hit.at < PATH_CACHE_TTL_MS && hit.files.every((file) => fs.existsSync(file))) {
      chainCache.delete(key);
      chainCache.set(key, hit);
      return hit.files;
    }
    chainCache.delete(key);
    forceWalk = true;
  }
  const candidates = (await rolloutCandidates(sessionsDir, sessionId, forceWalk))
    .sort((a, b) => path.basename(a) < path.basename(b) ? -1 : path.basename(a) > path.basename(b) ? 1 : 0);
  const files = [];
  for (const file of candidates) {
    if (await firstSessionId(file) === sessionId) files.push(file);
  }
  if (files.length) {
    chainCache.set(key, { files, at: Date.now() });
    if (chainCache.size > MAX_CACHED_CHAINS) chainCache.delete(chainCache.keys().next().value);
  }
  return files;
}

// One sessionId -> rollout-file map for the whole tree, so a caller resolving many
// ids (the usage scan) walks the sessions dir ONCE instead of re-walking per id
// (O(sessions²)). Pick the latest filename for a duplicate uuid, as findRollout
// does for a conversation resumed into a new file.
export async function buildRolloutIndex(sessionsDir = CODEX_SESSIONS) {
  const byUuid = new Map();
  for (const r of await allRollouts(sessionsDir)) {
    const id = uuidFromName(r.name);
    if (id && (!byUuid.has(id) || r.name > path.basename(byUuid.get(id)))) byUuid.set(id, r.full);
  }
  return byUuid;
}

async function rolloutMeta(file, id) {
  let stream;
  try {
    stream = fs.createReadStream(file, { encoding: 'utf8' });
    let buf = '';
    for await (const chunk of stream) {
      buf += chunk;
      let nl;
      while ((nl = buf.indexOf('\n')) !== -1) {
        const line = buf.slice(0, nl);
        buf = buf.slice(nl + 1);
        let entry;
        try { entry = JSON.parse(line); } catch { continue; }
        const p = entry.payload;
        if (entry.type !== 'session_meta' || !p || typeof p !== 'object') continue;
        return {
          id: p.id || id,
          parentId: p.thread_source === 'subagent' ? p.parent_thread_id || null : null,
          agentPath: p.agent_path || null,
          agentRole: p.agent_role || null,
          startedAt: typeof entry.timestamp === 'string' ? Date.parse(entry.timestamp) || null : null,
        };
      }
    }
  } catch {
    return null;
  } finally {
    stream?.destroy();
  }
  return null;
}

// The normal rollout index answers "where is this one conversation?". Codex
// sub-agents are separate conversations, so this companion index also records
// their parent thread relationship from each rollout's session metadata.
export async function buildRolloutFamilyIndex(sessionsDir = CODEX_SESSIONS) {
  const files = await buildRolloutIndex(sessionsDir);
  const metaById = new Map();
  const childrenByParent = new Map();
  for (const [id, file] of files) {
    const meta = await rolloutMeta(file, id);
    if (!meta) continue;
    metaById.set(id, meta);
    if (meta.parentId) {
      const children = childrenByParent.get(meta.parentId) || [];
      children.push(id);
      childrenByParent.set(meta.parentId, children);
    }
  }
  return { files, metaById, childrenByParent };
}

const familyIndexCache = new Map();
const FAMILY_INDEX_TTL_MS = 5000;

async function cachedFamilyIndex(sessionsDir) {
  const cached = familyIndexCache.get(sessionsDir);
  if (cached && Date.now() - cached.at < FAMILY_INDEX_TTL_MS) return cached.index;
  const index = await buildRolloutFamilyIndex(sessionsDir);
  familyIndexCache.set(sessionsDir, { at: Date.now(), index });
  return index;
}

function descendantsOf(sessionId, childrenByParent) {
  const out = [];
  const seen = new Set([sessionId]);
  const pending = [...(childrenByParent.get(sessionId) || [])];
  while (pending.length) {
    const id = pending.shift();
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
    pending.push(...(childrenByParent.get(id) || []));
  }
  return out;
}

function familySignature(sessionId, family) {
  return [sessionId, ...descendantsOf(sessionId, family.childrenByParent || new Map())]
    .sort()
    .map((id) => {
      try {
        const stat = fs.statSync(family.files.get(id));
        return id + ':' + stat.size + ':' + stat.mtimeMs;
      } catch {
        return id + ':?';
      }
    })
    .join(',');
}

// Every build of the Codex CLI up to ~2026-08-19 wrote EventMsg-shaped
// `user_message`/`agent_message` lines (`payload.type`) alongside the raw
// conversation, and this file's summary/activity logic was written against
// that shape. Every build since drops those mirror lines entirely — verified
// against real rollouts on disk: every one from before that date has at least
// one `user_message`, every one from on/after it has zero — so a Codex session
// dispatched today never gets a `summary`, silently falling back to a bare cwd
// basename for its board title (and, separately, `activityInRangeCodex` always
// reporting zero messages). The only shape left is `response_item` entries
// with `payload.type === 'message'` and a `role` — the same shape
// chat-events.js already had to switch the chat view to. Both shapes are
// checked below (never just the new one) so a still-unarchived pre-8/19
// rollout keeps working.
//
// Mirrors, rather than imports, chat-events.js's combined filter for a Codex
// role:'user' response_item — `isSynthetic(text) || isSyntheticCodex(text)`,
// i.e. the UNION of its generic SYNTHETIC_PREFIXES list (also used for
// Claude's own injected context) and its Codex-specific CODEX_SYNTHETIC_
// PREFIXES one. Take the union, not just the Codex-specific half: chat-
// events.js checks both for a Codex message too, and `<environment_context>`
// in particular — from the generic list — is exactly the tag Codex was
// already known to inject under this same role:'user' shape (the reason the
// pre-response_item version of this file excluded response_item from
// activity counting entirely). Missing it here isn't hypothetical: an earlier
// draft of this fix used only the Codex-specific half and broke this file's
// own test for that exact tag. Most of the generic list's entries (Claude's
// slash-command output wrappers) will never match a Codex rollout — kept
// anyway so this stays a true mirror of the chat view's check rather than a
// second, independently-curated guess at which tags matter. This file is an
// agents/* leaf (must not gain a hard dependency on a UI-facing module), and
// chat-events.js's own header says it deliberately duplicates rather than
// imports for the same reason.
const CODEX_MESSAGE_SYNTHETIC_PREFIXES = [
  '<environment_context>', '<user_instructions>', '<environment_details>',
  '<command-name>', '<command-message>', '<command-args>',
  '<local-command-stdout>', '<local-command-stderr>', '<local-command-caveat>',
  '<task-notification>',
  '# AGENTS.md instructions', '<recommended_plugins>', '<in-app-browser-context',
  '<user_shell_command>',
];
// A blanket "starts with '<'" check was here originally (matching the legacy
// event_msg path's own `!text.startsWith('<')` below) and was wrong: caught in
// review, it makes a real human message that happens to start with '<'
// (pasted XML/HTML/markdown) look synthetic, undercounting activity and — via
// scanLine/headMetaCodex sharing this same predicate — reproducing the exact
// "falls back to a bare cwd basename" title bug this file exists to fix.
// chat-events.js's isSyntheticCodex has no such blanket rule, only the prefix
// list; match only the list here too.
function isSyntheticCodexMessage(text) {
  const head = text.slice(0, 40).trimStart();
  return CODEX_MESSAGE_SYNTHETIC_PREFIXES.some((prefix) => head.startsWith(prefix));
}
function codexMessageText(content) {
  if (typeof content === 'string') return content.trim();
  if (!Array.isArray(content)) return '';
  return content
    .filter((b) => b && ['input_text', 'output_text', 'text'].includes(b.type) && typeof b.text === 'string')
    .map((b) => b.text)
    .join('\n')
    .trim();
}

// Shared by scanLine and headMetaCodex, which otherwise each carried a
// near-identical block: pull the human-readable text out of a `response_item`
// line iff it's a real (non-synthetic) role:'user' message, else null.
function responseItemUserText(entry, p) {
  if (entry.type !== 'response_item' || p.type !== 'message' || p.role !== 'user') return null;
  const text = codexMessageText(p.content);
  return text && !isSyntheticCodexMessage(text) ? text : null;
}

function validUsage(usage) {
  return usage && USAGE_KEYS.every((key) => Number.isFinite(usage[key]) && usage[key] >= 0);
}

function sameUsage(a, b) {
  return USAGE_KEYS.every((key) => a[key] === b[key]);
}

function charge(state, model, usage, last = usage) {
  const bucket = (state.byModel[model ?? ''] ||= { usage: blankUsage(), long: null });
  for (const key of USAGE_KEYS) bucket.usage[key] += usage[key];
  if (last.input_tokens > LONG_CONTEXT_TOKENS) {
    const long = (bucket.long ||= blankUsage());
    for (const key of USAGE_KEYS) long[key] += Math.min(last[key], usage[key]);
  }
}

// A response can appear on its own, in a compaction and again on resume.
// Only its own thread pays for it. The session id can be shared by a parent
// and its sub-agents, and a continuation can have a new thread id.
function recordResponse(state, record) {
  const { response_id: id, thread_id: thread, usage, model } = record;
  if (typeof id !== 'string' || !id.trim() || state.responses.seen.has(id)) return;
  if (thread && state.threadId && thread !== state.threadId) return;
  if (!thread && record.session_id && state.sessionId && record.session_id !== state.sessionId) return;
  if (!validUsage(usage) || usage.cached_input_tokens > usage.input_tokens) return;
  state.responses.seen.add(id);
  charge(state, typeof model === 'string' && model ? model : state.model, usage);
  state.responses.pending.push(usage);
}

// Match whole requests across all three counters. A single update may
// cover several records, or arrive late for an earlier response.
function consumeRecorded(pending, usage) {
  const sum = blankUsage();
  for (let i = pending.length - 1; i >= 0; i--) {
    for (const key of USAGE_KEYS) sum[key] += pending[i][key];
    if (sameUsage(sum, usage)) {
      pending.length = i;
      return true;
    }
    if (USAGE_KEYS.some((key) => sum[key] > usage[key])) break;
  }
  const index = pending.findLastIndex((record) => sameUsage(record, usage));
  if (index < 0) return false;
  pending.splice(index, 1);
  return true;
}

// Counters normally follow a response, but can skip compactions or stop
// before the final update. Price records immediately and charge only the
// unexplained part of a counter increase. Never advance the raw counter
// baseline for a record: the counter might never catch up.
function chargeCounter(state, delta, last) {
  const { pending } = state.responses;
  if (pending.length && consumeRecorded(pending, delta)) return;
  if (!pending.length || !last || !USAGE_KEYS.every((key) => last[key] <= delta[key])) {
    charge(state, state.model, delta, last);
    return;
  }
  // The last call and the rest of a batch can independently have records.
  // Keep any counter-only history at the original rate for that segment.
  const rest = blankUsage();
  for (const key of USAGE_KEYS) rest[key] = delta[key] - last[key];
  if (!consumeRecorded(pending, last)) charge(state, state.model, last);
  if (USAGE_KEYS.some((key) => rest[key]) && !consumeRecorded(pending, rest)) {
    charge(state, state.model, rest, blankUsage());
  }
}

function scanLine(line, state) {
  if (!line.trim()) return;
  let entry;
  try { entry = JSON.parse(line); } catch { return; }
  const p = entry.payload || entry;
  const kind = p.type || entry.type;
  if (kind === 'session_meta') {
    state.threadId = p.id || p.session_id;
    state.sessionId = p.session_id || p.id;
  }
  if (kind === 'turn_context' && typeof p.model === 'string') {
    state.model = p.model;
    state.firstModel ||= p.model;
    state.pendingModel = p.model;
  }
  if ((kind === 'agent_message' || (entry.type === 'response_item' && p.role === 'assistant')) && state.pendingModel) {
    state.currentModel = state.pendingModel;
  }
  if (entry.type === 'response_item' && (p.role === 'assistant' || p.type === 'reasoning' || (typeof p.type === 'string' && p.type.endsWith('_call')))) state.sawModelResponse = true;
  if (kind === 'token_usage_record' && p.usage) {
    state.lastCallUsage = p.usage; // Context uses only the latest standalone call.
    recordResponse(state, p);
  }
  // A restored window also carries an earlier response. Only a matching
  // compaction_response_id identifies a new compaction request.
  if (kind === 'compacted' && p.compaction_response_id
      && p.compaction_response_id === p.latest_token_usage_record?.response_id) {
    recordResponse(state, p.latest_token_usage_record);
  }
  if (kind === 'token_count' && p.info && p.info.total_token_usage) {
    const last = p.info.last_token_usage;
    const usage = p.info.total_token_usage;
    const baseline = state.usage || state.priorUsage;
    const validLast = validUsage(last);
    const firstResumedCall = state.needsResumeBaseline && state.sawModelResponse
      && validLast && USAGE_KEYS.some((key) => last[key] > 0);
    const changed = !baseline || USAGE_KEYS.some((key) => usage[key] !== baseline[key]) || firstResumedCall;
    if (changed) {
      const delta = blankUsage();
      const firstContinuationCall = state.needsResumeBaseline;
      for (const key of USAGE_KEYS) {
        if (firstContinuationCall) {
          delta[key] = validLast ? last[key] : Math.max(0, (usage[key] || 0) - (baseline?.[key] || 0));
        } else {
          delta[key] = Math.max(0, (usage[key] || 0) - state.peak[key]);
          state.peak[key] += delta[key];
        }
      }
      if (firstContinuationCall) {
        for (const key of USAGE_KEYS) state.peak[key] = usage[key] || 0;
        state.needsResumeBaseline = false;
      }
      chargeCounter(state, delta, validLast ? last : undefined);
    }
    state.usage = usage;
    state.sawModelResponse = false;
  }
  if (kind === 'task_started' && typeof entry.timestamp === 'string') {
    const timestamp = Date.parse(entry.timestamp) || null;
    if (state.startedAt == null) state.startedAt = timestamp;
    state.lastTaskStartedAt = timestamp;
  }
  if (kind === 'task_complete' && typeof entry.timestamp === 'string') state.endedAt = Date.parse(entry.timestamp) || null;
  if (!state.summary) {
    if (kind === 'user_message') {
      const text = (typeof p.message === 'string' ? p.message : p.text || '').trim();
      if (text && !text.startsWith('<')) state.summary = text.replace(/\s+/g, ' ').slice(0, 80);
    } else {
      const text = responseItemUserText(entry, p);
      if (text) state.summary = text.replace(/\s+/g, ' ').slice(0, 80);
    }
  }
}

function splitUsage(usage) {
  const cacheRead = usage.cached_input_tokens || 0;
  return {
    input: Math.max(0, (usage.input_tokens || 0) - cacheRead),
    output: usage.output_tokens || 0,
    cacheRead,
  };
}

const USAGE_KEYS = ['input_tokens', 'cached_input_tokens', 'output_tokens'];

function blankUsage() {
  return { input_tokens: 0, cached_input_tokens: 0, output_tokens: 0 };
}

// Usage seen before the first turn_context (keyed '') goes to the first model
// the rollout names, else the fallback.
function totalsFor(byModel, fallbackModel) {
  const totals = {};
  for (const [model, b] of Object.entries(byModel)) {
    const t = splitUsage(b.usage);
    if (b.long) {
      // Pricing treats long as a subset of t; anomalous counters mustn't break that.
      const l = splitUsage(b.long);
      t.long = { input: Math.min(l.input, t.input), output: Math.min(l.output, t.output), cacheRead: Math.min(l.cacheRead, t.cacheRead) };
    }
    mergeTotals(totals, { [model || fallbackModel]: t });
  }
  if (!Object.keys(totals).length) totals[fallbackModel] = splitUsage({});
  return totals;
}

function mergeTotals(dest, src) {
  for (const [model, t] of Object.entries(src)) {
    const d = (dest[model] ||= { input: 0, output: 0, cacheRead: 0 });
    d.input += t.input || 0;
    d.output += t.output || 0;
    d.cacheRead += t.cacheRead || 0;
    if (t.long) {
      const l = (d.long ||= { input: 0, output: 0, cacheRead: 0 });
      l.input += t.long.input || 0;
      l.output += t.long.output || 0;
      l.cacheRead += t.long.cacheRead || 0;
    }
  }
}

function tokensFor(totals) {
  const tokens = { input: 0, output: 0, cacheWrite: 0, cacheRead: 0 };
  for (const t of Object.values(totals)) {
    tokens.input += t.input || 0;
    tokens.output += t.output || 0;
    tokens.cacheRead += t.cacheRead || 0;
  }
  return tokens;
}

// Codex's OWN locally-cached model metadata (fetched from OpenAI, refreshed by
// the CLI itself — never hand-copied here). The fallback behind the live catalog
// (codex-catalog.js), which the CLI can be newer than. Read is cheap and self-invalidating on the
// file's mtime, so a Codex CLI update that changes a model's window is picked
// up on the very next call with no restart.
let modelsCacheState = null; // { path, mtimeMs, byModel }

function loadCodexModelsCache(cachePath) {
  let mtimeMs;
  try { mtimeMs = fs.statSync(cachePath).mtimeMs; } catch { return null; }
  if (modelsCacheState && modelsCacheState.path === cachePath && modelsCacheState.mtimeMs === mtimeMs) {
    return modelsCacheState.byModel;
  }
  let parsed;
  try { parsed = JSON.parse(fs.readFileSync(cachePath, 'utf8')); } catch { return null; }
  const byModel = new Map();
  for (const m of Array.isArray(parsed?.models) ? parsed.models : []) {
    if (m && typeof m.slug === 'string' && Number.isFinite(m.context_window)) byModel.set(m.slug, m.context_window);
  }
  modelsCacheState = { path: cachePath, mtimeMs, byModel };
  return byModel;
}

// Read fresh (bypassing the mtime cache above) purely to fold into
// analyzeCodex's own cache signature below — see the comment there for why.
function modelsCacheMtime(cachePath) {
  try { return fs.statSync(cachePath).mtimeMs; } catch { return 0; }
}

// The model's actual, CURRENTLY-enforced context window — deliberately
// `context_window`, never the cache's separate (and much larger) `max_context_window`.
// The latter only applies once the `context_management`/`token_budget` CLI
// features are on, which this build ships disabled; verified empirically too —
// every real auto-compaction on this machine fired at ~85-95% of `context_window`,
// nowhere near `max_context_window`. A model absent from the cache (never
// fetched) returns null rather than a guess.
export function codexContextWindow(modelSlug, cachePath = MODELS_CACHE_PATH) {
  if (!modelSlug) return null;
  return liveCodexContextWindow(modelSlug) ?? loadCodexModelsCache(cachePath)?.get(modelSlug) ?? null;
}

async function analyzeRollout(file, meta, modelsCachePath, priorUsage, priorModel, responses) {
  const state = {
    responses, usage: null, priorUsage, needsResumeBaseline: Boolean(priorUsage), peak: blankUsage(), byModel: {},
    model: priorModel, firstModel: priorModel, currentModel: null, pendingModel: null,
    summary: null, startedAt: meta?.startedAt || null, endedAt: null, lastTaskStartedAt: null, lastCallUsage: null,
  };
  let lastActivity = null;
  try {
    const st = await fsp.stat(file);
    lastActivity = Math.round(st.mtimeMs);
    await forEachRolloutLine(file, (line) => scanLine(line, state));
  } catch {
    return null;
  }
  const model = state.model || 'gpt-5.5-codex';
  const totals = totalsFor(state.byModel, state.firstModel || model);
  // Context occupancy — how full the window is RIGHT NOW — is deliberately NOT
  // derived from the cumulative `usage`/`totals` above (that only ever grows and
  // would read as ~100% almost immediately). `lastCallUsage.input_tokens` is the
  // size of the single most recent call, the same quantity Claude's own
  // statusline bar computes for the same purpose. This is THIS rollout's own
  // occupancy — never merged across a sub-agent family (see analyzeCodexUncached):
  // a sub-agent's context window is a wholly separate conversation.
  const contextModel = state.currentModel || state.model;
  const windowSize = codexContextWindow(contextModel, modelsCachePath);
  const lastInput = state.lastCallUsage?.input_tokens;
  const contextPercent = (windowSize && Number.isFinite(lastInput))
    ? Math.min(100, Math.max(0, Math.round((lastInput / windowSize) * 100)))
    : null;
  return {
    usd: codexCostUsd(totals),
    costByType: codexCostUsdByType(totals),
    model,
    recordedModel: state.model,
    currentModel: state.currentModel || null,
    totals,
    rawUsage: state.usage,
    tokens: tokensFor(totals),
    summary: state.summary,
    lastActivity,
    startedAt: state.startedAt,
    endedAt: state.endedAt && state.endedAt >= state.lastTaskStartedAt ? state.endedAt : null,
    contextPercent,
  };
}

async function analyzeRolloutChain(files, meta, modelsCachePath) {
  // The oldest available cumulative total is the baseline. Later files may
  // carry that counter forward or reset it at a rewind, so add only their own
  // per-call usage. The latest file still supplies live model/context state.
  const totals = {};
  let first = null;
  let latest = null;
  const responses = { seen: new Set(), pending: [] };
  let previousUsage = null;
  let previousModel = null;
  for (const [index, file] of files.entries()) {
    const part = await analyzeRollout(file, index === files.length - 1 ? meta : null, modelsCachePath, previousUsage, previousModel, responses);
    if (!part) continue;
    mergeTotals(totals, part.totals);
    if (!first) first = part;
    latest = part;
    previousUsage = part.rawUsage || previousUsage;
    previousModel = part.recordedModel;
  }
  if (!latest) return null;
  return {
    ...latest,
    totals,
    usd: codexCostUsd(totals),
    costByType: codexCostUsdByType(totals),
    tokens: tokensFor(totals),
    summary: first.summary || latest.summary,
    startedAt: first.startedAt || latest.startedAt,
  };
}

async function analyzeCodexUncached(sessionId, { sessionsDir = CODEX_SESSIONS, index = null, modelsCachePath = MODELS_CACHE_PATH, chains = null } = {}) {
  const family = index?.files ? index : index
    ? { files: index, metaById: new Map(), childrenByParent: new Map() }
    : await cachedFamilyIndex(sessionsDir);
  const files = family.files;
  const file = files?.get(sessionId) || null;
  if (!file) return { usd: null, tokens: null, subAgents: [], summary: null, lastActivity: null, contextPercent: null, hasTranscript: false };
  const ownFiles = chains?.get(sessionId) || await findRolloutChain(sessionId, sessionsDir);
  const own = await analyzeRolloutChain(ownFiles.length ? ownFiles : [file], family.metaById?.get(sessionId), modelsCachePath);
  if (!own) return { usd: null, tokens: null, subAgents: [], summary: null, lastActivity: null, contextPercent: null, hasTranscript: true };
  const totals = {};
  mergeTotals(totals, own.totals);
  const subTotals = {};
  const subAgents = [];
  for (const id of descendantsOf(sessionId, family.childrenByParent || new Map())) {
    const childChain = chains?.get(id) || await findRolloutChain(id, sessionsDir);
    const child = await analyzeRolloutChain(childChain.length ? childChain : [files.get(id)], family.metaById.get(id), modelsCachePath);
    if (!child) continue;
    mergeTotals(totals, child.totals);
    mergeTotals(subTotals, child.totals);
    const meta = family.metaById.get(id) || {};
    subAgents.push({
      id,
      agentType: meta.agentRole || 'subagent',
      label: meta.agentPath?.split('/').filter(Boolean).at(-1) || id,
      kind: 'background',
      status: child.endedAt == null ? 'running' : 'completed',
      startedAt: child.startedAt,
      endedAt: child.endedAt,
      usd: child.usd,
    });
  }
  return {
    usd: codexCostUsd(totals),
    subAgentUsd: codexCostUsd(subTotals),
    costByType: codexCostUsdByType(totals),
    model: own.model,
    currentModel: own.currentModel,
    totals,
    tokens: tokensFor(totals),
    subAgents,
    summary: own.summary,
    lastActivity: own.lastActivity,
    // THIS session's own occupancy only — never merged across the sub-agent
    // family above (a sub-agent's context window is a separate conversation).
    contextPercent: own.contextPercent,
    hasTranscript: true,
  };
}

const analysisCache = new Map();

export async function analyzeCodex(sessionId, opts = {}) {
  if (opts.index) return analyzeCodexUncached(sessionId, opts);
  const sessionsDir = opts.sessionsDir || CODEX_SESSIONS;
  const modelsCachePath = opts.modelsCachePath || MODELS_CACHE_PATH;
  const family = await cachedFamilyIndex(sessionsDir);
  const ids = [sessionId, ...descendantsOf(sessionId, family.childrenByParent || new Map())];
  const chains = new Map();
  for (const id of ids) chains.set(id, await findRolloutChain(id, sessionsDir));
  // Folds in the models-cache file's own mtime, not just the rollout family's —
  // contextPercent's denominator lives there, and nothing about the rollout
  // family changes when Codex refreshes a model's cached context_window. Without
  // this, a stale contextPercent would sit in the cache indefinitely (until some
  // unrelated rollout activity happened to bump the signature for other reasons).
  const chainSignature = ids.flatMap((id) => (chains.get(id) || []).map((file) => {
    try {
      const stat = fs.statSync(file);
      return `${file}:${stat.size}:${stat.mtimeMs}`;
    } catch { return `${file}:?`; }
  })).join(',');
  // The live model and price catalogs fold in for the same reason: a refresh
  // changes the window or the $ without touching any rollout.
  const signature = [familySignature(sessionId, family), chainSignature, modelsCacheMtime(modelsCachePath),
    codexCatalogVersion(), priceCatalogVersion()].join('\0');
  const key = sessionsDir + '\0' + sessionId;
  const cached = analysisCache.get(key);
  if (cached?.signature === signature) return cached.result;
  const result = await analyzeCodexUncached(sessionId, { ...opts, sessionsDir, modelsCachePath, index: family, chains });
  if (result.usd != null) analysisCache.set(key, { signature, result });
  return result;
}

function detailToolInput(p) {
  if (p.type === 'custom_tool_call') return p.input && typeof p.input === 'object' ? p.input : { input: p.input };
  if (typeof p.arguments !== 'string') return p.arguments || {};
  try { return JSON.parse(p.arguments); } catch { return { input: p.arguments }; }
}

function agentMessageTaskName(p) {
  if (p.type !== 'agent_message') return null;
  const text = codexMessageText(p.content);
  const match = text.match(/^Task name:\s*(.+)$/m);
  return match ? match[1].trim().split('/').filter(Boolean).at(-1) || null : null;
}

function detailToolTarget(input) {
  if (!input || typeof input !== 'object') return '';
  for (const key of ['file_path', 'path', 'notebook_path', 'pattern', 'command', 'cmd', 'url', 'query', 'prompt', 'description']) {
    if (typeof input[key] === 'string' && input[key].trim()) return input[key].replace(/\s+/g, ' ').trim();
  }
  const first = Object.values(input).find((value) => typeof value === 'string' && value.trim());
  return first ? first.replace(/\s+/g, ' ').trim() : '';
}

export async function codexSubagentDetail(sessionId, subagentId, { sessionsDir = CODEX_SESSIONS, index = null } = {}) {
  const family = index?.files ? index : await cachedFamilyIndex(sessionsDir);
  if (!descendantsOf(sessionId, family.childrenByParent || new Map()).includes(subagentId)) {
    return { prompt: null, toolCalls: null, result: null };
  }
  let prompt = null;
  let result = null;
  const toolCalls = [];
  try {
    await forEachRolloutLine(family.files.get(subagentId), (line) => {
      let entry;
      try { entry = JSON.parse(line); } catch { return; }
      if (entry.type !== 'response_item') return;
      const p = entry.payload || {};
      if (p.type === 'message') {
        const message = codexMessageText(p.content);
        if (p.role === 'user' && prompt == null && message && !isSyntheticCodexMessage(message)) prompt = message;
        if (p.role === 'assistant' && message) result = message;
      } else if (p.type === 'agent_message' && prompt == null) {
        prompt = agentMessageTaskName(p);
      } else if (p.type === 'function_call' || p.type === 'tool_search_call' || p.type === 'custom_tool_call') {
        const input = detailToolInput(p);
        toolCalls.push({ name: p.name || p.type, target: detailToolTarget(input) });
      }
    });
  } catch { return { prompt: null, toolCalls: null, result: null }; }
  return { prompt, toolCalls, result };
}

// Scan a rollout for real conversation turns whose top-level `timestamp` falls
// in [startMs, endMs). Every rollout line carries a top-level ISO timestamp
// (unlike Claude transcripts, no line-by-line presence check needed). Mirrors
// transcript-reader.js's activityInRange for Claude.
//
// Two shapes exist across the corpus, for the reason scanLine's header
// documents at length: legacy event_msg `user_message`/`agent_message` lines
// (rollouts from before the Codex CLI dropped that shape, ~2026-08-19), and —
// the only shape current rollouts carry — `response_item` entries with
// `payload.type === 'message'`. They are NOT alternatives to OR together: on a
// pre-8/19 rollout BOTH shapes are present for the same turn (chat-events.js's
// own comment: "event_msg/agent_message and user_message repeat
// response_item/message verbatim"), so counting whichever line matched would
// double the true turn count on every legacy rollout. Two independent tallies
// are kept instead and the response_item one wins whenever it saw anything —
// it's what every rollout since 8/19 has, and is never partial on an older
// one, since a legacy rollout carries both shapes in full. The legacy tally is
// the fallback for exactly the files where response_item genuinely has
// nothing (very old Codex CLI builds, if any still exist on disk).
//
// A `role: 'developer'` message (injected instructions) is never conversation
// and is excluded outright. A `role: 'user'` message CAN still be Codex's own
// injected context rather than something the human typed — the original
// comment here warned that a synthetic <environment_context> block arrives
// under this exact shape with no corresponding event_msg turn, which would
// double-count/miscount a turn nobody typed — so it only counts once
// `isSyntheticCodexMessage` says it looks like real prose, the same rule the
// chat view uses to decide what a human actually sees. A `role: 'assistant'`
// message always counts, matching the old unconditional `agent_message` count.
export async function activityInRangeCodex(sessionId, startMs, endMs, sessionsDir = CODEX_SESSIONS) {
  const file = await findRollout(sessionId, sessionsDir);
  if (!file) return null;
  const legacy = { messageCount: 0, firstActivity: null, lastActivity: null };
  const current = { messageCount: 0, firstActivity: null, lastActivity: null };
  const bump = (tally, t) => {
    tally.messageCount += 1;
    if (tally.firstActivity == null || t < tally.firstActivity) tally.firstActivity = t;
    if (tally.lastActivity == null || t > tally.lastActivity) tally.lastActivity = t;
  };
  try {
    await forEachRolloutLine(file, (line) => {
      if (!line.trim()) return;
      let entry;
      try { entry = JSON.parse(line); } catch { return; }
      if (typeof entry.timestamp !== 'string') return;
      const p = entry.payload || entry;
      const kind = p.type || entry.type;
      let tally = null;
      if (kind === 'user_message' || kind === 'agent_message') {
        tally = legacy;
      } else if (entry.type === 'response_item' && p.type === 'message' && p.role === 'assistant') {
        tally = current;
      } else if (responseItemUserText(entry, p)) {
        tally = current;
      }
      if (!tally) return;
      const t = Date.parse(entry.timestamp);
      if (!t || t < startMs || t >= endMs) return;
      bump(tally, t);
    });
  } catch {
    /* rollout unreadable */
  }
  return current.messageCount > 0 ? current : legacy;
}

async function headMetaCodex(file) {
  let cwd = null; let summary = null;
  try {
    await forEachRolloutLine(file, (line) => {
      if (!line.trim()) return;
      let entry; try { entry = JSON.parse(line); } catch { return; }
      const p = entry.payload || entry;
      if (!cwd && p.cwd) cwd = p.cwd;
      const kind = p.type || entry.type;
      if (!summary) {
        if (kind === 'user_message' || kind === 'UserMessage') {
          const text2 = (typeof p.message === 'string' ? p.message : p.text || '').trim();
          if (text2 && !text2.startsWith('<')) summary = text2.replace(/\s+/g, ' ').slice(0, 80);
        } else {
          const text2 = responseItemUserText(entry, p);
          if (text2) summary = text2.replace(/\s+/g, ' ').slice(0, 80);
        }
      }
      if (cwd && summary) return false;
    });
  } catch { /* unreadable */ }
  return { cwd, summary };
}

export async function listResumableCodex(excludeIds = new Set(), opts = {}) {
  const { windowDays = 7, now = Date.now(), sessionsDir = CODEX_SESSIONS } = opts;
  const cutoff = now - windowDays * 86_400_000;
  const family = await cachedFamilyIndex(sessionsDir);
  const candidates = [];
  const seenIds = new Set();
  for (const r of (await allRollouts(sessionsDir)).sort((a, b) => a.name < b.name ? 1 : a.name > b.name ? -1 : 0)) {
    const sessionId = uuidFromName(r.name);
    if (!sessionId || seenIds.has(sessionId)) continue;
    seenIds.add(sessionId);
    if (family.metaById.get(sessionId)?.parentId || excludeIds.has(sessionId) || r.mtimeMs < cutoff) continue;
    const { cwd, summary } = await headMetaCodex(r.full);
    candidates.push({ sessionId, cwd, summary, lastActivity: Math.round(r.mtimeMs), agent: 'codex' });
  }
  candidates.sort((a, b) => b.lastActivity - a.lastActivity);
  return { candidates, total: candidates.length, windowDays };
}
