import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { deliverPrNudge } from './pr-nudge-runner.js';
import { createPaneDeferral } from './pane-deferral.js';

// A real cwd so the runner's resolveResumeDir existence check operates on a path
// that's actually present — the dormant entry's cwd points here.
function realDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'aw-prn-'));
}

// Deps double: `live` is the set of managed (attachable) card ids; `entries` maps
// card id → mapping entry. `resuming` makes isResuming() report an in-flight resume
// (a concurrent manual Resume / sibling PR wake) so we JOIN rather than OWN; `resume`
// resolves to the joined pane (`resumeTmux`, or none to exercise the onError fallback).
function deps({
  message = 'nudge', live = {}, entries = {}, resumeThrows = false,
  resuming = false, resumeTmux = 'cc_joined', resumeReturnsPane = true,
} = {}) {
  const sent = [];
  const resumed = [];
  const errors = [];
  return {
    message, sent, resumed, errors,
    sessionManager: {
      entryFor: (id) => entries[id] || null,
      isResuming: () => resuming,
      resume: async (id, dir, opts) => {
        if (resumeThrows) throw new Error('transcript gone');
        resumed.push({ id, dir, opts });
        return resumeReturnsPane ? { tmux: resumeTmux } : {};
      },
    },
    tmuxFor: (id) => live[id]?.tmux ?? null,
    socketFor: (id) => live[id]?.socket ?? '',
    sendText: async (name, text, socket) => { sent.push({ name, text, socket }); },
    // The live paste now goes through paneDeferral. This double records the same
    // shape the old direct sendText did, so every delivery assertion below still
    // reads the pane text it always did; pane-deferral.test.js owns the gating
    // behaviour itself, and the wiring test at the bottom pins that the runner
    // really does route through it.
    paneDeferral: {
      deliverOrDefer: async ({ text, tmux, socket }) => { sent.push({ name: tmux, text, socket }); return 'sent'; },
    },
    onError: (ev, err) => { errors.push({ ev, err }); },
  };
}

const EV = { scope: 'session', ownerId: 'CARD1', url: 'https://github.com/o/r/pull/7', number: 7, checkStatus: 'failing' };

test('live owner: sendText into the pane on its socket, no resume', async () => {
  const d = deps({ message: 'PR #7 failing', live: { CARD1: { tmux: 'cc_one', socket: '/s/a' } }, entries: { CARD1: { cwd: '/x' } } });
  const mode = await deliverPrNudge(EV, { cwd: '/x' }, d);
  assert.equal(mode, 'live');
  assert.deepEqual(d.sent, [{ name: 'cc_one', text: 'PR #7 failing', socket: '/s/a' }]);
  assert.equal(d.resumed.length, 0);
});

test('dormant Claude owner (we OWN the resume): resume with the nudge as the intent, no sendText (no double delivery)', async () => {
  const dir = realDir();
  const entry = { cwd: dir, agent: 'claude' }; // Claude's buildResume threads the intent
  const d = deps({ message: 'PR #7 failing', entries: { CARD1: entry } }); // has an entry, not live, not resuming
  const mode = await deliverPrNudge(EV, entry, d);
  assert.equal(mode, 'dormant');
  assert.equal(d.resumed.length, 1);
  assert.equal(d.resumed[0].id, 'CARD1');
  assert.deepEqual(d.resumed[0].opts, { intent: 'PR #7 failing', reason: 'pr-nudge' }); // the SAME nudge drives the resume
  assert.equal(d.sent.length, 0); // Claude + owned ⇒ intent carried the nudge ⇒ NO fallback sendText
});

test('dormant Codex owner (we OWN the resume): `codex resume` ignores the intent, so the nudge is delivered via sendText into the resumed pane', async () => {
  const dir = realDir();
  // agent: 'codex' ⇒ resumeCarriesIntent false, so even though we OWN the relaunch the
  // intent is a silent no-op and the nudge must be pasted into the now-live pane.
  const entry = { cwd: dir, agent: 'codex', socket: '/s/cx' };
  const d = deps({ message: 'PR #7 failing', entries: { CARD1: entry }, resumeTmux: 'cx_woken' });
  const mode = await deliverPrNudge(EV, entry, d);
  assert.equal(mode, 'dormant');
  assert.equal(d.resumed.length, 1); // resume WAS called (intent still passed, harmlessly ignored by codex)
  assert.deepEqual(d.resumed[0].opts, { intent: 'PR #7 failing', reason: 'pr-nudge' });
  assert.deepEqual(d.sent, [{ name: 'cx_woken', text: 'PR #7 failing', socket: '/s/cx' }]); // delivered by pane paste, NOT intent
  assert.equal(d.errors.length, 0);
});

test('archived owner (snapshot): never woken (board toast only) — no resume, no sendText', async () => {
  const dir = realDir();
  const entry = { cwd: dir, archivedAt: Date.now() };
  const d = deps({ entries: { CARD1: entry } });
  const mode = await deliverPrNudge(EV, entry, d);
  assert.equal(mode, 'skip');
  assert.equal(d.resumed.length, 0);
  assert.equal(d.sent.length, 0);
});

test('FIX 1 — archive lands DURING the resume await: fresh re-check aborts, NO resurrection (board-toast-only)', async () => {
  // Models the TOCTOU: the snapshot the poll captured is NOT archived (so the initial
  // guard passes), but by the time resolveResumeDir's await yields and we re-read the
  // entry the user's archive WS message has set archivedAt. The fresh entryFor() must
  // catch it and abort — never resume() (which would drop archivedAt and resurrect a
  // session that has left the board).
  const dir = realDir();
  const snapshot = { cwd: dir };                          // not archived at poll time
  const archivedNow = { cwd: dir, archivedAt: Date.now() }; // archived by re-check time
  const d = deps({ entries: { CARD1: archivedNow } });
  const mode = await deliverPrNudge(EV, snapshot, d);
  assert.equal(mode, 'skip');
  assert.equal(d.resumed.length, 0); // never resurrected
  assert.equal(d.sent.length, 0);
  assert.equal(d.errors.length, 0); // an archive race is a deliberate skip, not an error
});

test('gone owner (no entry): never woken — no resume, no sendText', async () => {
  const d = deps({});
  const mode = await deliverPrNudge(EV, null, d);
  assert.equal(mode, 'skip');
  assert.equal(d.resumed.length, 0);
  assert.equal(d.sent.length, 0);
});

test('snoozed owner: never woken by a PR transition (board-toast-only, like archived) — early guard fires BEFORE resolveResumeDir', async () => {
  const dir = realDir();
  // A getter on cwd flags when the runner reaches resolveResumeDir's call site
  // (`resolveResumeDir(..., { entryCwd: entry.cwd })`) — the FIRST thing after the
  // early guard. It stays 0 iff the early snooze guard short-circuited before it.
  let cwdReads = 0;
  const entry = {
    snooze: { until: Date.now() + 3_600_000, createdAt: Date.now() },
    get cwd() { cwdReads++; return dir; },
  };
  const d = deps({ entries: { CARD1: entry } });
  const mode = await deliverPrNudge(EV, entry, d);
  assert.equal(mode, 'skip');
  assert.equal(d.resumed.length, 0); // a snooze suppresses the wake entirely
  assert.equal(d.sent.length, 0);
  assert.equal(d.errors.length, 0); // a deliberate skip, not an error
  // The early guard must fire BEFORE any dir work (consistent with archived).
  assert.equal(cwdReads, 0);         // resolveResumeDir call site never reached
});

test('snooze lands DURING the resume await: fresh re-check catches it and aborts the wake (board-toast-only)', async () => {
  // Mirror of the FIX-1 archive race: the poll snapshot is NOT snoozed (initial guard
  // passes), but by the time resolveResumeDir's await yields the user has snoozed the
  // card. The fresh entryFor() must catch it and abort — never resume().
  const dir = realDir();
  const snapshot = { cwd: dir };                                                     // not snoozed at poll time
  const snoozedNow = { cwd: dir, snooze: { until: Date.now() + 3_600_000, createdAt: Date.now() } }; // snoozed by re-check time
  const d = deps({ entries: { CARD1: snoozedNow } });
  const mode = await deliverPrNudge(EV, snapshot, d);
  assert.equal(mode, 'skip');
  assert.equal(d.resumed.length, 0); // never woken
  assert.equal(d.sent.length, 0);
  assert.equal(d.errors.length, 0);
});

test('FIX 2 — coalescing JOIN: a resume already in flight ⇒ nudge delivered via post-resume sendText, not silently dropped', async () => {
  // A concurrent manual Resume (no intent) already owns _resuming for this card, so
  // our resume() JOINS it and our intent is ignored by the coalescing. We must detect
  // the join (isResuming true) and deliver the nudge into the now-live pane instead —
  // otherwise diffCheckStatus already consumed the transition and the nudge is lost.
  const dir = realDir();
  const entry = { cwd: dir, socket: '/s/z' };
  const d = deps({ message: 'PR #7 failing', entries: { CARD1: entry }, resuming: true, resumeTmux: 'cc_joined' });
  const mode = await deliverPrNudge(EV, entry, d);
  assert.equal(mode, 'dormant');
  assert.equal(d.resumed.length, 1); // we still called resume() (joined the in-flight one)
  assert.deepEqual(d.sent, [{ name: 'cc_joined', text: 'PR #7 failing', socket: '/s/z' }]); // fallback delivery
  assert.equal(d.errors.length, 0);
});

test('FIX 2 — coalescing JOIN with no resulting pane: nudge failure is surfaced via onError, not dropped', async () => {
  const dir = realDir();
  const entry = { cwd: dir, socket: '/s/z' };
  const d = deps({ message: 'PR #7 failing', entries: { CARD1: entry }, resuming: true, resumeReturnsPane: false });
  const mode = await deliverPrNudge(EV, entry, d);
  assert.equal(mode, 'error');
  assert.equal(d.sent.length, 0);      // no pane to deliver into
  assert.equal(d.errors.length, 1);    // so the loss is surfaced, never silent
  assert.match(String(d.errors[0].err.message), /no live pane/);
});

test('FIX 4 — resume failure: surfaced via onError and returns "error" (so the caller does NOT rebuild)', async () => {
  const dir = realDir();
  const entry = { cwd: dir };
  const d = deps({ entries: { CARD1: entry }, resumeThrows: true });
  const mode = await deliverPrNudge(EV, entry, d); // must not throw
  assert.equal(mode, 'error'); // NOT 'dormant' — a failed wake must not trigger rebuild()
  assert.equal(d.errors.length, 1);
  assert.equal(d.errors[0].ev, EV);
  assert.match(String(d.errors[0].err.message), /transcript gone/);
});

// Wiring, not gating logic: proves the LIVE branch really goes through
// paneDeferral rather than pasting directly, so a human mid-prompt can't have a
// nudge spliced into their draft. The gate's own behaviour lives in
// pane-deferral.test.js.
test('a live session whose composer holds a draft has its nudge held, not pasted', async () => {
  const sent = [];
  const d = deps({ live: { c1: { tmux: 'cc_one', socket: '' } } });
  const pd = createPaneDeferral({
    tmuxFor: d.tmuxFor,
    socketFor: d.socketFor,
    capture: async () => `${'\x1b'}[39m❯ half a question`,
    sendText: async (name, text, socket) => { sent.push({ name, text, socket }); },
  });
  d.paneDeferral = pd;
  let lateSent = false;
  d.onSent = () => { lateSent = true; };

  assert.equal(await deliverPrNudge({ ownerId: 'c1' }, { sessionId: 'c1' }, d), 'held');
  assert.equal(lateSent, false);
  assert.deepEqual(sent, [], 'nothing pasted on top of the draft');
  assert.deepEqual(d.sent, [], 'and not smuggled past the gate by a direct paste either');
  assert.deepEqual(pd.pending('c1'), ['nudge'], 'held for the next drain');
});

// Same wiring guarantee, for a live Codex owner. paneComposerIsEmpty's PROMPT_MARK
// is Claude's `❯` — a Codex pane never contains it, so composerIsClear was always
// false and a GitHub PR nudge to a live Codex session sat in the deferred queue
// forever (until the in-memory queue was dropped on the next restart). Fixed by
// making createPaneDeferral agent-aware (agentFor); this proves the fix at the
// same boundary deliverPrNudge itself is wired through, not just in
// pane-deferral.test.js's generic gate coverage.
test('a live working Codex owner with a confirmed-empty composer receives the PR nudge', async () => {
  const sent = [];
  const d = deps({ message: 'PR #7 failing', live: { c1: { tmux: 'cx_one', socket: '' } } });
  const pd = createPaneDeferral({
    tmuxFor: d.tmuxFor,
    socketFor: d.socketFor,
    agentFor: () => 'codex',
    statusFor: () => 'working',
    capture: async () => `${'\x1b'}[1m•${'\x1b'}[0m Working (12s · esc to interrupt)\n${'\x1b'}[1m›${'\x1b'}[0m ${'\x1b'}[2mAsk Codex to do anything${'\x1b'}[0m`,
    sendText: async (name, text, socket) => { sent.push({ name, text, socket }); },
  });
  d.paneDeferral = pd;

  assert.equal(await deliverPrNudge({ ownerId: 'c1' }, { sessionId: 'c1', agent: 'codex' }, d), 'live');
  assert.deepEqual(sent, [{ name: 'cx_one', text: 'PR #7 failing', socket: '' }], 'delivered immediately, not deferred forever');
  assert.deepEqual(pd.pending('c1'), []);
});

test('a live Codex owner mid-prompt has its PR nudge held, not pasted into the draft', async () => {
  const sent = [];
  const d = deps({ message: 'PR #7 failing', live: { c1: { tmux: 'cx_one', socket: '' } } });
  const pd = createPaneDeferral({
    tmuxFor: d.tmuxFor,
    socketFor: d.socketFor,
    agentFor: () => 'codex',
    capture: async () => `${'\x1b'}[1m›${'\x1b'}[0m explain this failure`,
    sendText: async (name, text, socket) => { sent.push({ name, text, socket }); },
  });
  d.paneDeferral = pd;

  assert.equal(await deliverPrNudge({ ownerId: 'c1' }, { sessionId: 'c1', agent: 'codex' }, d), 'held');
  assert.deepEqual(sent, [], 'nothing pasted on top of the Codex draft');
  assert.deepEqual(pd.pending('c1'), ['PR #7 failing'], 'held for the next drain');
});

test('dormant Codex owner whose pasted nudge is held reports dormant-held', async () => {
  const dir = realDir();
  const entry = { cwd: dir, agent: 'codex', socket: '/s/cx' };
  const d = deps({ message: 'PR #7 failing', entries: { CARD1: entry }, resumeTmux: 'cx_woken' });
  let passed;
  d.onSent = () => {};
  d.paneDeferral = { deliverOrDefer: async (opts) => { passed = opts.onSent; return 'deferred'; } };
  assert.equal(await deliverPrNudge(EV, entry, d), 'dormant-held');
  assert.equal(passed, d.onSent);
});

const busyRefusal = () => Object.assign(new Error('Hive is still catching up'), { retryable: true });
const noSleep = { delays: [1, 2, 4], sleep: async () => {} };

test('a retryable wake refusal is retried, then the nudge rides the resume', async () => {
  const dir = realDir();
  const entry = { cwd: dir, agent: 'claude' };
  const d = deps({ entries: { CARD1: entry } });
  let refusals = 2;
  const resume = d.sessionManager.resume;
  d.sessionManager.resume = async (...args) => { if (refusals-- > 0) throw busyRefusal(); return resume(...args); };
  d.retry = noSleep;
  assert.equal(await deliverPrNudge(EV, entry, d), 'dormant');
  assert.equal(d.resumed.length, 1);
  assert.deepEqual(d.errors, []);
});

test('a wake still refused after every retry is surfaced once', async () => {
  const dir = realDir();
  const entry = { cwd: dir, agent: 'claude' };
  const d = deps({ entries: { CARD1: entry } });
  let attempts = 0;
  d.sessionManager.resume = async () => { attempts += 1; throw busyRefusal(); };
  d.retry = noSleep;
  assert.equal(await deliverPrNudge(EV, entry, d), 'error');
  assert.equal(attempts, 4);
  assert.equal(d.errors.length, 1);
  assert.match(d.errors[0].err.message, /catching up/);
});

test('a non-retryable wake failure is surfaced without a retry', async () => {
  const dir = realDir();
  const entry = { cwd: dir, agent: 'claude' };
  const d = deps({ entries: { CARD1: entry }, resumeThrows: true });
  const slept = [];
  d.retry = { delays: [1, 2, 4], sleep: async (ms) => { slept.push(ms); } };
  assert.equal(await deliverPrNudge(EV, entry, d), 'error');
  assert.deepEqual(slept, []);
  assert.equal(d.errors.length, 1);
});

test('a session archived during the backoff cancels the retry', async () => {
  const dir = realDir();
  const entries = { CARD1: { cwd: dir, agent: 'claude' } };
  const d = deps({ entries });
  let attempts = 0;
  d.sessionManager.resume = async () => { attempts += 1; throw busyRefusal(); };
  d.retry = { delays: [1, 2, 4], sleep: async () => { entries.CARD1 = { ...entries.CARD1, archivedAt: 1 }; } };
  assert.equal(await deliverPrNudge(EV, entries.CARD1, d), 'skip');
  assert.equal(attempts, 1);
  assert.deepEqual(d.errors, []);
});

test('a session woken during the backoff gets the nudge in its pane, not a second wake', async () => {
  const dir = realDir();
  const entry = { cwd: dir, agent: 'claude' };
  const live = {};
  const d = deps({ entries: { CARD1: entry }, live });
  let attempts = 0;
  d.sessionManager.resume = async () => { attempts += 1; throw busyRefusal(); };
  d.retry = { delays: [1, 2, 4], sleep: async () => { live.CARD1 = { tmux: 'cc_woken', socket: '/s' }; } };
  assert.equal(await deliverPrNudge(EV, entry, d), 'live');
  assert.equal(attempts, 1);
  assert.deepEqual(d.sent, [{ name: 'cc_woken', text: 'nudge', socket: '/s' }]);
});

test('a live paste failure still rejects instead of reporting a failed wake', async () => {
  const d = deps({ live: { CARD1: { tmux: 'cc_one', socket: '' } }, entries: { CARD1: { cwd: '/x' } } });
  d.paneDeferral.deliverOrDefer = async () => { throw new Error('tmux gone'); };
  await assert.rejects(deliverPrNudge(EV, { cwd: '/x' }, d), /tmux gone/);
  assert.deepEqual(d.errors, []);
});
