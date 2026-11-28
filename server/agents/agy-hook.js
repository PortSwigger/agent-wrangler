#!/usr/bin/env node
// agy's hooks in the board's plugin (agy-config.js). Each reads agy's JSON payload
// on stdin and answers on stdout; any failure prints nothing and exits 0, so a
// hook can never stop a session.
//   SessionStart: records the conversation id agy is on for this card
//     ($AW_AGY_IDS_DIR/<card>.json) and the folder it was launched in
//     ($AW_AGY_IDS_DIR/conversations/<id>.json), and on a conversation's first start hands
//     agy the launch's instructions ($AW_AGY_CONTEXT) as a system message.
//   PreInvocation / PostInvocation / Stop: record whether the card's
//     conversation is mid-turn, and at a Stop whether it still waits on
//     background work ($AW_AGY_IDS_DIR/turns/<card>.json), which the board reads
//     for its status (agy.js agyClassify) since a custom status line hides
//     agy's own busy footer.
// A subagent runs these hooks too, under a conversation id of its own (agy
// 1.5.15 and 1.5.19): its SessionStart arrives mid-turn with no user input, and
// its Stop while the parent still works, so neither is taken for the card's.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };
const write = (f, body) => {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(body));
  fs.renameSync(tmp, f);
};
const cardFile = (dir, card) => path.join(dir, `${path.basename(card)}.json`);
export const turnFile = (dir, card) => path.join(dir, 'turns', `${path.basename(card)}.json`);
export const subagentStopFile = (dir, card) => path.join(dir, 'turns', 'subagents', `${path.basename(card)}.json`);
export const TURN_EVENTS = ['PreInvocation', 'PostInvocation', 'Stop'];

export function sessionStart(payload, env = process.env, now = Date.now()) {
  const id = payload?.conversationId;
  const card = env.AW_SESSION_ID;
  const dir = env.AW_AGY_IDS_DIR;
  if (!card || typeof id !== 'string' || !id) return null;
  let previous = null;
  if (dir) {
    const file = cardFile(dir, card);
    previous = readJson(file);
    const turn = readJson(turnFile(dir, card));
    const subagent = !payload.lastUserInput && previous?.conversationId && previous.conversationId !== id
      && turn?.conversationId === previous.conversationId && turn.state === 'working';
    const cwd = env.AW_AGY_CWD || null;
    try {
      if (!subagent) write(file, { conversationId: id, at: now, cwd });
      if (cwd && /^[\w-]+$/.test(id)) write(path.join(dir, 'conversations', `${id}.json`), { cwd });
    } catch { /* the board falls back to finding it by folder */ }
  }
  // A resume of the same conversation already holds the instructions.
  const context = env.AW_AGY_CONTEXT;
  if (!context || previous?.conversationId === id) return null;
  return { injectSteps: [{ systemMessage: { systemMessage: context } }] };
}

// PreInvocation runs before each model call of a turn, PostInvocation once that
// call and the tools it asked for are done (agy 1.5.19: a command still running
// after 10 s goes to the background), and Stop when the turn ends, though not
// when an Esc or a declined permission prompt ends it. Stop's `fullyIdle` is
// false while the conversation still has a background task or a subagent it
// will wake up for when that ends; a daemon (a dev server) leaves it true.
// A subagent's own Stop with nothing left of its own is kept apart
// (subagentStopFile): a parent woken by the subagent's report can end its last
// turn while the subagent is still winding down, and that Stop says false.
export function turnEvent(event, payload, env = process.env, now = Date.now()) {
  const id = payload?.conversationId;
  const card = env.AW_SESSION_ID;
  const dir = env.AW_AGY_IDS_DIR;
  if (!card || !dir || typeof id !== 'string' || !id) return;
  const own = readJson(cardFile(dir, card))?.conversationId;
  if (own && own !== id && event === 'Stop' && payload.fullyIdle === true) {
    try { write(subagentStopFile(dir, card), { conversationId: id, at: now }); } catch { /* the board waits to see the idle twice */ }
  }
  if (own !== id) return;
  const turn = { conversationId: id, state: event === 'Stop' ? 'idle' : 'working', at: now };
  if (event === 'Stop' && typeof payload.terminationReason === 'string') turn.reason = payload.terminationReason;
  if (event === 'Stop' && typeof payload.fullyIdle === 'boolean') turn.fullyIdle = payload.fullyIdle;
  try { write(turnFile(dir, card), turn); } catch { /* the board reads the pane alone */ }
}

async function main() {
  let input = '';
  for await (const chunk of process.stdin) { input += chunk; if (input.length > 1024 * 1024) break; }
  const payload = JSON.parse(input || '{}');
  const event = process.argv[2];
  if (TURN_EVENTS.includes(event)) { turnEvent(event, payload); return; }
  const out = event === 'SessionStart' ? sessionStart(payload) : null;
  if (out) process.stdout.write(JSON.stringify(out));
}

if (process.argv[1] && import.meta.url === pathToFileURL(fs.realpathSync(process.argv[1])).href) main().catch(() => {}).finally(() => process.exit(0));
