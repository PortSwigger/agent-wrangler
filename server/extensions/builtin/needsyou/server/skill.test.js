import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { dir } from './manifest.js';

const read = (rel) => fs.readFileSync(path.join(dir, rel), 'utf8');

test('the launch nudge opens with the end-of-turn trigger (F12)', () => {
  assert.match(read('skills/needs-you/WRANGLER.md'), /^Before you end a turn with a question for the human, call `request_human_input`\./);
});

test('the nudge and the skill tell spawners their workers\' questions come to them (F11)', () => {
  const nudge = read('skills/needs-you/WRANGLER.md');
  assert.match(nudge, /their questions come to you by mail/);
  assert.match(nudge, /never tell the human a worker will ask them directly/);
  const skill = read('skills/needs-you/SKILL.md');
  assert.match(skill, /## If you launch sessions/);
  assert.match(skill, /Never tell the human that a worker will ask them directly/);
});

test('the nudge and the skill send questions about another session\'s request back to it', () => {
  assert.match(read('skills/needs-you/WRANGLER.md'), /another session asked it: don't research it yourself/);
  const skill = read('skills/needs-you/SKILL.md');
  assert.match(skill, /## When the human asks about a request/);
  assert.match(skill, /\*\*It is not yours:\*\*/);
});

test('the nudge and the skill say not to announce the queue', () => {
  assert.match(read('skills/needs-you/WRANGLER.md'), /don't tell them it is in their "Needs you" queue/);
  assert.match(read('skills/needs-you/SKILL.md'), /Don't say that you put it in their "Needs\nyou" queue/);
});

test('the nudge and the skill say when to bundle questions and when not to', () => {
  assert.match(read('skills/needs-you/WRANGLER.md'), /To ask 2-4 independent decisions at once, pass them as `questions`/);
  const skill = read('skills/needs-you/SKILL.md');
  assert.match(skill, /## Several questions at once/);
  assert.match(skill, /Bundle only questions whose answers don't affect each other/);
  assert.match(skill, /Skipped: not answered\./);
});
