import { test } from 'node:test';
import assert from 'node:assert/strict';
import { storedPrompt, copyPromptText, createLaunchDraft } from './copy-prompt.js';

test('storedPrompt returns the real first prompt', () => {
  assert.equal(storedPrompt({ intent: 'Fix the login page\nand add a test' }), 'Fix the login page\nand add a test');
});

test('storedPrompt hides the fork and resume placeholders and empty prompts', () => {
  for (const intent of ['(forked)', '(resumed)', '', '   ', undefined, null]) assert.equal(storedPrompt({ intent }), '');
  assert.equal(storedPrompt(null), '');
});

test('copyPromptText writes the text and toasts success', async () => {
  const written = []; const toasts = [];
  const ok = await copyPromptText('hello', { clipboard: { writeText: async (t) => { written.push(t); } }, toast: (...a) => toasts.push(a) });
  assert.equal(ok, true);
  assert.deepEqual(written, ['hello']);
  assert.equal(toasts[0][0], 'Copied prompt');
});

test('copyPromptText reports a missing or failing clipboard and an empty prompt', async () => {
  const toasts = [];
  const toast = (t) => toasts.push(t);
  assert.equal(await copyPromptText('x', { clipboard: undefined, toast }), false);
  assert.equal(await copyPromptText('x', { clipboard: { writeText: () => Promise.reject(new Error('denied')) }, toast }), false);
  assert.equal(await copyPromptText('  ', { clipboard: { writeText: async () => {} }, toast }), false);
  assert.deepEqual(toasts, ['Clipboard unavailable', 'Could not copy to clipboard', 'No prompt to copy']);
});

test('a refused launch hands its draft back once; an acked one forgets it', () => {
  const d = createLaunchDraft();
  d.hold('my long prompt');
  assert.equal(d.refused(), 'my long prompt');
  assert.equal(d.refused(), null);
  d.hold('another');
  d.ack();
  assert.equal(d.refused(), null);
  d.hold('   ');
  assert.equal(d.peek(), null);
});
