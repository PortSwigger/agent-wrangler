import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { InboxStore } from './store.js';
import { inboxFile, resolveInboxFile } from './data-dir.js';
import { inboxGraph } from './graph.js';
import { inboxHandlers } from './handlers/index.js';
import { inboxTools } from './tools/index.js';
import { lifecycleHooks } from './lifecycle.js';
import { inboxSweeps } from './sweeps.js';

// The extension manifest (docs/specs/01-contracts.md §1). The root index.js
// only re-exports it, so tests import THIS module. `dir` is the extension's
// root, where `client`/`styles` resolve under public/.
export const dir = path.resolve(fileURLToPath(new URL('..', import.meta.url)));

// No `default` on a def (the loader refuses one): an unset value reads as
// undefined and each consumer applies the fallback in the table in §7.
export const SETTINGS = [
  { key: 'includeTransientApiErrors', type: 'toggle', label: 'Include API errors', help: 'Also raise an item when a session waits on a retryable API error. Off unless turned on.' },
  { key: 'maxOpenPerSession', type: 'number', label: 'Open requests per session', help: 'How many unanswered requests one session may have at once (1–20, default 5).', min: 1, max: 20, step: 1 },
  { key: 'retentionDays', type: 'number', label: 'Keep resolved items (days)', help: 'Resolved items are removed after this many days (1–90, default 7).', min: 1, max: 90, step: 1 },
  { key: 'toastNotifications', type: 'toggle', label: 'Toast notifications', help: 'Show a toast for each new Needs you item, with a shortcut to view the request. Off unless turned on.' },
];

export const REQUIRES = ['sessions:read', 'tasks:read', 'deliver', 'board:rebuild', 'schema:zod'];

export default {
  id: 'needsyou',
  label: 'Needs you',
  description: 'A triage queue of the decisions and actions your sessions need from you.',
  help: 'Adds the Needs you view: one item for each session blocked on you (a permission prompt, a sign-in, a trust dialog) and for each decision an agent raises with the request_human_input tool. Answers go straight back to the session. Items close themselves once the need goes away. Status items appear only while a board tab is open.',
  author: 'Agent Wrangler',
  defaultEnabled: true,
  engines: { wranglerApi: '^2.1.0' },
  dir,
  requires: REQUIRES,
  // The bag's `settings` is a read-through { get, all } view (host API 1.3.0),
  // so `all()` per call sees a Settings change without a restart.
  stores: { inbox: (bag) => new InboxStore({ file: resolveInboxFile({ to: inboxFile(bag), log: bag.log }), getSettings: () => bag.settings?.all?.() ?? {}, log: bag.log }) },
  tools: inboxTools,
  handlers: inboxHandlers,
  graph: inboxGraph,
  session: lifecycleHooks,
  sweeps: inboxSweeps,
  settings: SETTINGS,
  skills: ['needs-you'],
  boardApi: '^2.1.0',
  board: { client: 'public/index.js', styles: 'public/styles.css' },
};
