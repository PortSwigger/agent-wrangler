import path from 'node:path';
import crypto from 'node:crypto';
import { DATA_DIR } from './data-dir.js';
import { writeJsonAtomic, readJsonOrLoud } from './atomic-json.js';

const MAILBOX_FILE = path.join(DATA_DIR, 'mailbox.json');

// Settle window: fixed, not a debounce — it does NOT extend on each new
// message, so a steady trickle from many senders can't starve the recipient.
export const SETTLE_MS = 10_000;
// Mail pill goes amber once unread mail has sat this long since the last
// notification — the point Phase 2's nudge cycle (1+5+20min) would have given up.
export const AMBER_MS = 30 * 60 * 1000;

export const MAIL_TYPES = ['action', 'info'];

// Per type: info mail can sit unread for a long time, waiting for its
// recipient's next turn, and must never use up the room action mail needs.
export const UNREAD_CAP_MESSAGES = 20;
export const UNREAD_CAP_BYTES = 256 * 1024;
// Read retention exists for ONE thing: read_mail() returns an oversized message
// as an excerpt and read_mail({id}) fetches the full body seconds later (measured
// over 480 real read_mail calls: 43 targeted reads, median 4s after the drain
// that delivered them, 91% within a minute). So it only has to outlive a single
// drain — but it must outlive the WHOLE of one, and a drain can hand back the
// unread caps of every type at once. Derived from the unread caps rather than
// restated as literals so the two can never drift apart and evict the earliest
// message of the very batch that just delivered it.
export const READ_RETENTION_MESSAGES = UNREAD_CAP_MESSAGES * MAIL_TYPES.length;
export const READ_RETENTION_BYTES = UNREAD_CAP_BYTES * MAIL_TYPES.length;
export const TOTAL_STORE_CAP_BYTES = 4 * 1024 * 1024;
// How long unread mail on an ARCHIVED card is worth keeping. Unread mail is the
// one class the caps deliberately can't touch (a sender was told `queued: true`,
// so `_isEvictable` excludes it) — which left it immortal until purge. The bound
// is the conversation's own: Claude Code deletes a transcript after ~30 days
// (`cleanupPeriodDays`), and `resolveResumeDir` REFUSES to resume a card whose
// transcript is gone rather than start a blank one, so mail that outlives the
// conversation can never be read by the agent it was addressed to.
//
// Deliberately a clock rather than the sharper "is this card still resumable?"
// test: measured on a real store, a card was already unresumable 2 days after
// archiving, so 30 days is generous — but a resumability probe fails in the
// dangerous direction, where one transient lookup miss silently destroys mail a
// sender was promised. Too generous is the correct way to be wrong here.
export const UNREAD_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// How long a just-read message is protected from WHOLE-STORE eviction. The
// per-box floor above is enough for the per-box cap, but the global cap is a
// second, independent budget with no such floor — and it bites hardest exactly
// when it must not: a store pinned over the cap by unread mail (which is never
// evictable) has NOTHING it may evict until a drain makes the message it just
// handed out the only candidate, so the excerpt the caller is holding is
// deleted before it can follow up. Reproduced: 17 recipients each holding one
// 256KB unread message, one drain, and `read_mail({id})` returned null. Covers
// the measured follow-up window (95% of targeted reads land within 5 minutes).
// A protected message simply isn't a candidate, so the store can sit briefly
// over the cap — already an accepted state whenever nothing is evictable.
export const READ_GRACE_MS = 5 * 60 * 1000;
// Send-time hard reject — 4.4x the largest message ever observed (see the
// spec's size-threshold table). Lives here alongside the other caps even
// though send-message.js is the only caller: it's the same size-policy
// surface, and the tool's own description promises this exact number.
export const SEND_MAX_BYTES = 32 * 1024;

const byteSize = (s) => Buffer.byteLength(s, 'utf8');
const isInfo = (m) => m.type === 'info';

// Durable per-recipient mailbox. Mirrors the schedule-store/task-store mould:
// state held in memory, mutation methods are SYNCHRONOUS, persistence is a side
// effect of mutation. `atomic-json.js` gives crash-safe writes, not transactional
// read-modify-write, and four independent writers touch a mailbox (send_message
// appends, read_mail drains, the settle runner marks notified/undeliverable,
// eviction prunes) — a load-mutate-save-per-call-site design would let any two of
// them interleave and clobber each other across an await. Every method here runs
// to completion with no await, so two calls can never interleave within one process.
//
// On disk: { "<cardId>": { messages: [{id,from,fromLabel,at,body,size,type,state,readAt}],
//   settleDeadline, deliveryStartedAt, lastNotifiedAt } }. `state` is the ONE source of truth for a
// message's lifecycle ('unread' | 'undeliverable' | 'read') — no separate `read`
// boolean, so there is nothing to drift out of sync with it.
export class MailboxStore {
  constructor(file = MAILBOX_FILE) {
    this.file = file;
    this.boxes = new Map(); // cardId -> { messages: [...], settleDeadline, deliveryStartedAt, lastNotifiedAt }
    this._load();
  }

  _load() {
    const raw = readJsonOrLoud(this.file, 'mailbox.json');
    if (!raw || typeof raw !== 'object') return; // missing/empty = first run
    for (const [to, box] of Object.entries(raw)) {
      if (!box || !Array.isArray(box.messages)) continue;
      this.boxes.set(to, {
        // `size` re-derived when absent: a store written by a version that
        // didn't record it would make _totalBytes() NaN, and `NaN > cap` is
        // false — byte trimming would silently become a no-op rather than
        // failing loudly.
        messages: box.messages.map((m) => ({
          ...m,
          size: typeof m.size === 'number' ? m.size : byteSize(m.body ?? ''),
          type: m.type === 'info' ? 'info' : 'action',
        })),
        settleDeadline: box.settleDeadline ?? null,
        deliveryStartedAt: box.deliveryStartedAt ?? null,
        lastNotifiedAt: box.lastNotifiedAt ?? null,
      });
    }
    this._sweepAtLoad();
  }

  // Retention is otherwise enforced lazily — _enforceRetentionCaps runs only on
  // a mutation of the box being mutated — so lowering a cap trims nothing on a
  // box that never receives mail again, and a dormant oversized box would stay
  // oversized forever. One sweep at load makes a cap change take effect
  // everywhere immediately. Writes only if it actually changed something, so an
  // already-compliant store isn't rewritten on every boot.
  _sweepAtLoad() {
    const before = this.boxes.size + [...this.boxes.values()].reduce((n, b) => n + b.messages.length, 0);
    // _enforceRetentionCaps prunes empty boxes globally, so this loop deletes
    // from the Map it iterates — safe: a Map skips an entry deleted before it's
    // reached, and the only entries it can delete are empty ones, which have
    // nothing left to enforce anyway.
    let recoveredDelivery = false;
    for (const box of this.boxes.values()) {
      if (box.deliveryStartedAt != null) {
        const startedAt = box.deliveryStartedAt;
        box.deliveryStartedAt = null;
        if (box.messages.some((m) => m.state === 'unread')) box.settleDeadline = startedAt;
        recoveredDelivery = true;
      }
      this._enforceRetentionCaps(box);
    }
    this._pruneEmptyBoxes();
    const after = this.boxes.size + [...this.boxes.values()].reduce((n, b) => n + b.messages.length, 0);
    if (after !== before || recoveredDelivery) this._save();
  }

  _save() {
    const out = {};
    for (const [to, box] of this.boxes) out[to] = box;
    writeJsonAtomic(this.file, out);
  }

  _box(to) {
    let box = this.boxes.get(to);
    if (!box) {
      box = { messages: [], settleDeadline: null, deliveryStartedAt: null, lastNotifiedAt: null };
      this.boxes.set(to, box);
    }
    return box;
  }

  // Total bytes retained across every box (unread + undeliverable + read) — what
  // TOTAL_STORE_CAP_BYTES binds. Not really a disk cap: the whole store is held
  // in memory and re-serialised on every message, so this governs footprint and
  // write cost.
  _totalBytes() {
    let total = 0;
    for (const box of this.boxes.values()) for (const m of box.messages) total += m.size;
    return total;
  }

  // Eviction candidates: read AND undeliverable — never unread (a sender was
  // told its message was queued, so it must never be silently dropped).
  // Undeliverable mail is retained forever otherwise (a card archived mid-
  // window that never gets purged accumulates it without bound), so it must
  // count toward the SAME caps as read mail, not sit outside every cap.
  _isEvictable(m) { return m.state === 'read' || m.state === 'undeliverable'; }

  // Evict the oldest evictable message in `box`. Returns true if something
  // was evicted.
  _evictOldestEvictable(box) {
    const i = box.messages.findIndex((m) => this._isEvictable(m));
    if (i < 0) return false;
    box.messages.splice(i, 1);
    return true;
  }

  // Whether `m` is inside its post-read grace window and so must not be taken by
  // whole-store eviction (see READ_GRACE_MS). Undeliverable mail has no readAt
  // and is never protected — nothing is waiting to follow up on it.
  _inReadGrace(m, now) {
    return m.readAt != null && now - m.readAt < READ_GRACE_MS;
  }

  // Evict the oldest evictable message across ALL boxes (the whole-store cap
  // has no single owning box), skipping anything still inside its read grace.
  // Returns true if something was evicted.
  _evictOldestEvictableAnywhere(now = Date.now()) {
    let oldest = null;
    for (const box of this.boxes.values()) {
      for (const m of box.messages) {
        if (this._isEvictable(m) && !this._inReadGrace(m, now) && (!oldest || m.at < oldest.m.at)) oldest = { box, m };
      }
    }
    if (!oldest) return false;
    const i = oldest.box.messages.indexOf(oldest.m);
    oldest.box.messages.splice(i, 1);
    return true;
  }

  // Append one message to `to`'s box. Throws a plain Error with an agent-facing
  // message on cap breach (the sender-facing error `send_message` returns
  // verbatim) — checked BEFORE the append, so a refused send never partially
  // lands. First arrival for a recipient with no pending window opens a fresh
  // SETTLE_MS deadline; further mail (from any sender) joins the same batch
  // without extending it — a fixed window, not a debounce. The exception is
  // action mail joining a window that is only being held for info mail (see
  // takeDueSettles): it gets a fresh window of its own, so it is batched the
  // same way as action mail sent to an empty box.
  append(to, { from, fromLabel = null, body, type = 'action' }, now = Date.now()) {
    if (!MAIL_TYPES.includes(type)) throw new Error(`Unknown mail type ${type}: use one of ${MAIL_TYPES.join(', ')}.`);
    const box = this._box(to);
    const size = byteSize(body);
    const unread = box.messages.filter((m) => m.state === 'unread' && (m.type === 'info') === (type === 'info'));
    const unreadBytes = unread.reduce((n, m) => n + m.size, 0);
    if (unread.length >= UNREAD_CAP_MESSAGES || unreadBytes + size > UNREAD_CAP_BYTES) {
      throw new Error(
        `Recipient ${to} has too much unread ${type} mail (max ${UNREAD_CAP_MESSAGES} messages / `
        + `${Math.round(UNREAD_CAP_BYTES / 1024)}KB) — it is backed up and not reading its mail.`,
      );
    }
    const message = {
      id: `mail_${crypto.randomBytes(6).toString('hex')}`,
      from, fromLabel, at: now, body, size, type, state: 'unread', readAt: null,
    };
    const heldForInfo = type === 'action' && box.settleDeadline != null && box.settleDeadline <= now
      && box.deliveryStartedAt == null && box.messages.some((m) => m.state === 'unread') && !this._promptPending(box);
    box.messages.push(message);
    if (box.settleDeadline == null || heldForInfo) box.settleDeadline = now + SETTLE_MS;
    this._enforceRetentionCaps(box, now);
    this._save();
    return { id: message.id };
  }

  // Retention caps — read/undeliverable mail only, oldest first. Per-box cap,
  // then the whole-store cap; both operate strictly on evictable messages so
  // this can never evict unread mail. Called after ANY mutation that can grow
  // the evictable set (append — a fresh undeliverable mark, drain, getOne) —
  // the breach happens the moment a message stops being 'unread', not only on
  // append.
  _enforceRetentionCaps(box, now = Date.now()) {
    while (this._evictableCount(box) > READ_RETENTION_MESSAGES || this._evictableBytes(box) > READ_RETENTION_BYTES) {
      if (!this._evictOldestEvictable(box)) break;
    }
    while (this._totalBytes() > TOTAL_STORE_CAP_BYTES) {
      if (!this._evictOldestEvictableAnywhere(now)) break;
    }
    this._pruneEmptyBoxes();
  }

  // A box with no messages and no open settle window holds nothing: `_box()`
  // recreates one lazily on demand, and `lastNotifiedAt` is only ever read
  // while unread mail exists (a later append opens a fresh window, so
  // unreadInfo reports notifiedAt: null regardless). Dropping them is a pure
  // size win — the long tail of one-message boxes, not the busy ones, is most
  // of the store. Global rather than per-box because whole-store eviction can
  // empty a box other than the one being mutated.
  _pruneEmptyBoxes() {
    let dropped = 0;
    for (const [to, box] of this.boxes) {
      if (!box.messages.length && box.settleDeadline == null) {
        this.boxes.delete(to);
        dropped++;
      }
    }
    return dropped;
  }

  _evictableCount(box) { return box.messages.filter((m) => this._isEvictable(m)).length; }
  _evictableBytes(box) { return box.messages.filter((m) => this._isEvictable(m)).reduce((n, m) => n + m.size, 0); }

  // Whether the box holds unread action mail its recipient has not been told
  // about. Info mail never prompts, and action mail already announced does not
  // need announcing again just because info mail arrived after it.
  _promptPending(box) {
    const since = box.lastNotifiedAt ?? -Infinity;
    return box.messages.some((m) => m.state === 'unread' && !isInfo(m) && m.at >= since);
  }

  promptPending(to) {
    const box = this.boxes.get(to);
    return !!box && this._promptPending(box);
  }

  // Durably mark due recipients in progress before delivery. A restart clears
  // this marker and reopens an immediate settle window for any unread mail.
  // `infoGate(to)` is asked about a window holding only info mail: 'hold' leaves
  // it untouched, so it is offered again on every sweep without a store write;
  // 'now' takes it at once, before its deadline, so info mail reaches a
  // recipient on the first sweep that sees it mid-turn.
  takeDueSettles(now = Date.now(), infoGate = () => undefined) {
    const due = [];
    let changed = false;
    for (const [to, box] of this.boxes) {
      if (box.settleDeadline == null || box.deliveryStartedAt != null) continue;
      const hasUnread = box.messages.some((m) => m.state === 'unread');
      const gate = hasUnread && !this._promptPending(box) ? infoGate(to) : undefined;
      if (gate === 'hold') continue;
      if (gate !== 'now' && box.settleDeadline > now) continue;
      box.settleDeadline = null;
      if (hasUnread) {
        box.deliveryStartedAt = now;
        due.push(to);
      }
      changed = true;
    }
    if (changed) this._save();
    return due;
  }

  markNotified(to, at = Date.now()) {
    const box = this._box(to);
    box.lastNotifiedAt = at;
    box.deliveryStartedAt = null;
    this._save();
  }

  // Recipient was archived during its settle window: the mail that was pending
  // (still 'unread') can never be delivered — mark it rather than leaving it
  // looking pending forever, and it is excluded from the unread cap/pill by its
  // state alone. Never re-marked as fresh if the card is later un-archived.
  markUndeliverable(to) {
    const box = this._box(to);
    let changed = box.deliveryStartedAt != null;
    box.deliveryStartedAt = null;
    for (const m of box.messages) {
      if (m.state === 'unread') { m.state = 'undeliverable'; changed = true; }
    }
    if (changed) {
      this._enforceRetentionCaps(box);
      this._save();
    }
  }

  // Hand a taken recipient back to later sweeps without delivering, keeping
  // the settle window that mail arriving meanwhile opened.
  releaseDelivery(to, now = Date.now()) {
    const box = this.boxes.get(to);
    if (!box || box.deliveryStartedAt == null) return;
    box.deliveryStartedAt = null;
    if (box.settleDeadline == null && box.messages.some((m) => m.state === 'unread')) box.settleDeadline = now + SETTLE_MS;
    this._save();
  }

  clearSettle(to) {
    const box = this.boxes.get(to);
    if (!box || (box.settleDeadline == null && box.deliveryStartedAt == null)) return;
    box.settleDeadline = null;
    box.deliveryStartedAt = null;
    this._save();
  }

  // Re-open a fresh settle window for recipients whose delivery was deferred or
  // failed. A durably marked in-progress attempt is recovered on restart.
  reopenSettle(to, now = Date.now()) {
    this.reopenSettles([to], now);
  }

  reopenSettles(recipients, now = Date.now()) {
    let changed = false;
    for (const to of recipients) {
      const box = this.boxes.get(to);
      if (!box) continue;
      const hasUnread = box.messages.some((m) => m.state === 'unread');
      if (!hasUnread) {
        if (box.deliveryStartedAt != null) {
          box.deliveryStartedAt = null;
          changed = true;
        }
        continue;
      }
      const deadline = now + SETTLE_MS;
      if (box.settleDeadline !== deadline || box.deliveryStartedAt != null) {
        box.settleDeadline = deadline;
        box.deliveryStartedAt = null;
        changed = true;
      }
    }
    if (changed) this._save();
  }

  // Read-only peek at the currently unread messages, oldest-first, WITHOUT
  // marking them read — the settle runner composes the notification from this
  // (count + distinct sender ids) before the recipient has called read_mail.
  unreadMessages(to) {
    const box = this.boxes.get(to);
    if (!box) return [];
    return box.messages.filter((m) => m.state === 'unread').sort((a, b) => a.at - b.at).map((m) => ({ ...m }));
  }

  // Drain every unread message, oldest-first, marking each read. Returns full
  // copies (with body) — this is the ONLY drain path; undeliverable mail is
  // deliberately excluded so it is never delivered "as if it just arrived".
  drain(to, now = Date.now()) {
    const box = this._box(to);
    const out = [];
    for (const m of box.messages) {
      if (m.state !== 'unread') continue;
      m.state = 'read';
      m.readAt = now;
      out.push({ ...m });
    }
    if (out.length) {
      this._enforceRetentionCaps(box, now);
      this._save();
    }
    return out.sort((a, b) => a.at - b.at);
  }

  // Fetch one message by id regardless of current state, marking it read if it
  // wasn't already (a follow-up read of a truncated excerpt). Returns null if
  // absent. undeliverable mail IS retrievable by id (see the 3-state table) —
  // only the bulk drain() excludes it.
  getOne(to, id, now = Date.now()) {
    const box = this._box(to);
    const m = box.messages.find((x) => x.id === id);
    if (!m) return null;
    if (m.state === 'unread') {
      m.state = 'read'; m.readAt = now;
      this._enforceRetentionCaps(box, now);
      this._save();
    }
    return { ...m };
  }

  // Metadata only (no bodies or excerpts), oldest-first.
  list(to) {
    const box = this._box(to);
    return [...box.messages].sort((a, b) => a.at - b.at).map(({ body, ...metadata }) => metadata);
  }

  // Core list_mail previews only: bounded to 200 characters plus an ellipsis.
  // Never exposed through the extension mail:read capability; never marks read.
  listWithExcerpts(to) {
    const box = this._box(to);
    return [...box.messages].sort((a, b) => a.at - b.at).map(({ body, ...metadata }) => ({
      ...metadata, excerpt: body.length > 200 ? `${body.slice(0, 200)}…` : body,
    }));
  }

  sentSince(from, to, sinceMs) {
    return this.boxes.get(to)?.messages.some((m) => m.from === from && m.at >= sinceMs) ?? false;
  }

  // { unread, notifiedAt, amber, senders } for the board's mail pill: the count
  // and amber boolean drive the pill itself, `senders` (deduped, in message
  // order, identity-less senders dropped — see composeMailNotification for why)
  // rides along for the tooltip.
  //
  // `lastNotifiedAt` is a SINGLE scalar per box, not per-message — it means
  // "when we last pasted a notification covering the box's unread set", which
  // is only trustworthy while no settle window is currently pending. A pending
  // window (`box.settleDeadline != null`) means fresh mail has arrived (or a
  // prior delivery failed and reopenSettle re-armed it) that this box's
  // lastNotifiedAt predates — using it here would report brand-new mail as
  // stale for however old the PREVIOUS notification happens to be, permanently
  // so if delivery keeps failing. So: ignore lastNotifiedAt while a window is
  // pending and fall back to the oldest unread message's own timestamp — the
  // same fallback already used for "never notified at all" (a dormant wake
  // whose resume failed — no Phase-1 deliveryFailed tracking, see the spec).
  // Amber counts action mail only: info mail waiting for the recipient's next
  // turn is not a sign that it has stopped reading its mail.
  unreadInfo(to, now = Date.now()) {
    const box = this.boxes.get(to);
    const unread = box ? box.messages.filter((m) => m.state === 'unread') : [];
    if (!unread.length) return { unread: 0, notifiedAt: null, amber: false, senders: [] };
    const notifiedAt = box.settleDeadline == null ? (box.lastNotifiedAt ?? null) : null;
    const actions = unread.filter((m) => !isInfo(m));
    const oldestAt = actions.length ? Math.min(...actions.map((m) => m.at)) : null;
    const age = now - (notifiedAt ?? oldestAt);
    return {
      unread: unread.length,
      notifiedAt,
      amber: actions.length > 0 && age >= AMBER_MS,
      senders: [...new Set(unread.map((m) => m.from).filter(Boolean))],
    };
  }

  // Drop a box's read/undeliverable mail on archive, keeping the box and any
  // unread mail — archive is "set aside", not end-of-life (resume clears
  // archivedAt), and a sender told queued:true must still get its mail read
  // whenever the card comes back. The read history is what goes: nothing
  // re-reads it more than seconds after delivery (see READ_RETENTION_MESSAGES),
  // and 57 of 66 boxes on a real store were archived cards holding 1.05MB of
  // it. Idempotent, so the archive→resume→archive cycle prunes each span's own
  // read mail rather than accumulating them. Undeliverable mail goes too, which
  // IS a real loss of signal — a later `list_mail` no longer shows that a peer
  // tried to reach the card while it was away. Deliberate: undeliverable is
  // already a terminal state `drain()` excludes, so that mail was never going
  // to be delivered anyway, and it has always been evictable under the
  // retention caps rather than protected the way unread mail is.
  pruneOnArchive(to) {
    const dropped = this._dropFromBox(to, { evictable: true });
    const emptied = this._pruneEmptyBoxes();
    if (dropped || emptied) this._save();
    return dropped;
  }

  // Drop unread mail that arrived before `before` — the UNREAD_TTL_MS expiry.
  // ONLY safe on an archived card, which is why the cutoff is a parameter and
  // the caller (server/index.js, walking `archivedEntries()`) is what supplies
  // the session state this store deliberately doesn't have: a live card's unread
  // mail must never expire, however old, because it can still be read at any
  // moment. Keyed on the message's own arrival time, not the archive time — the
  // question is whether the mail is still worth delivering, which is about its
  // age, not the card's.
  expireStaleUnread(to, before) {
    const dropped = this._dropFromBox(to, { staleBefore: before });
    const emptied = this._pruneEmptyBoxes();
    if (dropped || emptied) this._save();
    return dropped;
  }

  // The shared filter behind pruneOnArchive/expireStaleUnread/reconcileArchived,
  // so the one-card and batch paths can never drift on what they drop. Does NOT
  // prune empty boxes and does NOT save — its callers own both, which is what
  // lets the batch path do each once for the whole run instead of once per card.
  _dropFromBox(to, { evictable = false, staleBefore = null } = {}) {
    const box = this.boxes.get(to);
    if (!box) return 0;
    const n = box.messages.length;
    box.messages = box.messages.filter((m) => !(
      (evictable && this._isEvictable(m))
      || (staleBefore != null && m.state === 'unread' && m.at < staleBefore)
    ));
    return n - box.messages.length;
  }

  // Batch form of pruneOnArchive + expireStaleUnread over many recipients, for
  // the startup/daily reconciliation of cards archived before the archive-time
  // hook existed (server/index.js). ONE empty-box pass and at most ONE write for
  // the whole run — the per-card methods each do both, so looping them rewrites
  // the entire store up to twice per card (~114 whole-file writes against a real
  // 57-archived-card backlog) and rescans every box each time. Callers must pass
  // ARCHIVED ids only: `staleBefore` expires unread mail, which is never safe on
  // a live card (see expireStaleUnread).
  reconcileArchived(ids, { staleBefore = null } = {}) {
    let dropped = 0;
    for (const to of ids) dropped += this._dropFromBox(to, { evictable: true, staleBefore });
    const emptied = this._pruneEmptyBoxes();
    if (dropped || emptied) this._save();
    return dropped;
  }

  // Permanently drop a recipient's whole box — only ever called when the card
  // itself is purged from mappings.json. Archive takes the softer
  // pruneOnArchive path above, which keeps unread mail.
  forget(to) {
    if (this.boxes.delete(to)) this._save();
  }
}
