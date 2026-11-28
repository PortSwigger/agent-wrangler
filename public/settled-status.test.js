import test from 'node:test';
import assert from 'node:assert/strict';
import { settledStatus } from './settled-status.js';

const s = (status, rawStatus = null) => ({ sessionId: 's1', status, rawStatus });

test('a scraped status settles only once two polls in a row agree', () => {
  assert.equal(settledStatus(s('idle'), 'working', 'working'), 'working', 'one idle poll keeps the settled working');
  assert.equal(settledStatus(s('idle'), 'working', 'idle'), 'idle', 'the second idle poll settles it');
  assert.equal(settledStatus(s('working'), undefined, undefined), 'working', 'a first sighting settles as it is');
});

test('a hook-driven status settles at once', () => {
  assert.equal(settledStatus(s('idle', 'idle'), 'working', 'working'), 'idle', "agy's Stop, or Claude's idle");
  assert.equal(settledStatus(s('working', 'working'), 'idle', 'idle'), 'working');
  assert.equal(settledStatus(s('idle', 'shell'), 'working', 'working'), 'idle', "Claude's stale 'shell' the pane overrode");
  assert.equal(settledStatus(s('needs-you', 'waiting'), 'working', 'working'), 'needs-you');
});

test('an idle whose hooks still say the turn runs waits like a scrape', () => {
  assert.equal(settledStatus(s('idle', 'working'), 'working', 'working'), 'working', 'one such poll is no finish');
  assert.equal(settledStatus(s('idle', 'working'), 'working', 'idle'), 'idle', 'a second one is');
});
