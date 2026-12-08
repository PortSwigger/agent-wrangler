import test from 'node:test';
import assert from 'node:assert/strict';
import { finishStep } from './finish-tracking.js';

// Feeds a run of polls through finishStep the way app.js trackJustFinished does
// and returns, per poll, whether it finished.
function run(polls) {
  let prev; let last;
  return polls.map((p) => {
    const step = finishStep({ sessionId: 's1', rawStatus: 'idle', ...p }, prev, last);
    prev = step.settled; last = step.raw;
    return step.finished;
  });
}
const working = { status: 'working', rawStatus: 'working' };
const idle = { status: 'idle' };
const job = { status: 'idle', hasBackgroundShell: true };

test('an ordinary finish fires done once', () => {
  assert.deepEqual(run([working, idle, idle]), [false, true, false]);
});

test('a turn that ends with background work running does not fire done', () => {
  assert.deepEqual(run([working, job, job, job]), [false, false, false, false]);
});

test('it fires done once when the background work ends and the session is still idle', () => {
  assert.deepEqual(run([working, job, job, idle, idle, idle]), [false, false, false, true, false, false]);
});

test('going back to working first drops the hold, and only the real finish fires', () => {
  assert.deepEqual(run([working, job, working, idle, idle]), [false, false, false, true, false]);
  assert.deepEqual(run([working, job, working, job, idle, idle]), [false, false, false, false, true, false]);
});

test('background work started mid-turn and gone before the turn ends is an ordinary finish', () => {
  assert.deepEqual(run([{ ...working, hasBackgroundShell: true }, working, working, idle]), [false, false, false, true]);
});

test('background work ending on a session that never worked here fires nothing', () => {
  assert.deepEqual(run([job, job, idle, idle]), [false, false, false, false]);
});

test('needs-you while held drops the hold', () => {
  assert.deepEqual(run([working, job, { status: 'needs-you', rawStatus: 'waiting' }, idle, idle]), [false, false, false, false, false]);
});

test('a scraped finish still waits two polls to settle', () => {
  const scrapedWorking = { status: 'working', rawStatus: null };
  const scrapedIdle = { status: 'idle', rawStatus: null };
  assert.deepEqual(run([scrapedWorking, scrapedIdle, scrapedIdle]), [false, false, true]);
  assert.deepEqual(run([scrapedWorking, { ...scrapedIdle, hasBackgroundShell: true }, { ...scrapedIdle, hasBackgroundShell: true }, scrapedIdle]),
    [false, false, false, true]);
});

test('a held session that reads working for one unsettled poll waits for that turn to end', () => {
  const evWorking = { status: 'working', rawStatus: null };
  const evIdle = { status: 'idle', rawStatus: null };
  const evJob = { ...evIdle, hasBackgroundShell: true };
  assert.deepEqual(run([evWorking, evWorking, evJob, evJob, evWorking, evIdle, evIdle]), [false, false, false, false, false, true, false]);
  assert.deepEqual(run([evWorking, evWorking, evJob, evJob, evWorking, evWorking, evIdle, evIdle]), [false, false, false, false, false, false, false, true]);
});
