import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../../../../data-dir.js';

export { DATA_DIR };

export const LEGACY_INBOX_FILE = path.join(DATA_DIR, 'inbox.json');

export function inboxFile(_bag) {
  return path.join(DATA_DIR, 'needsyou', 'inbox.json');
}

// Which file the store loads. Read-only, because it runs at boot activation,
// before this instance owns the data dir: a duplicate that is about to be
// refused must not move a file the running instance is still writing.
export function pickInboxFile({ from = LEGACY_INBOX_FILE, to = inboxFile() } = {}) {
  return !fs.existsSync(to) && fs.existsSync(from) ? from : to;
}

// Runs from a sweep, so only after the instance lock, when this process is the
// file's only writer and its store holds everything the old file does. The
// store writes itself to the new file atomically and switches to it; only then
// is the old file renamed aside, never deleted. A failed write leaves the store
// on the old file and is retried on the next tick. Returns true once settled.
export function settleInbox(store, { from = LEGACY_INBOX_FILE, to = inboxFile(), log = () => {} } = {}) {
  if (store.file === from) {
    try {
      store.relocate(to);
    } catch (err) {
      log(`could not move ${from} to ${to} (${err.message}); still using it, will retry`);
      return false;
    }
    log(`moved ${from} to ${to}`);
  } else {
    store.flush();
  }
  if (!fs.existsSync(from)) return true;
  const backup = fs.existsSync(`${from}.migrated`) ? `${from}.migrated-${Date.now()}` : `${from}.migrated`;
  try {
    fs.renameSync(from, backup);
    log(`kept the old ${from} as ${backup}; it is no longer read`);
  } catch (err) {
    log(`could not rename ${from} (${err.message}); it is no longer read`);
  }
  return true;
}
