import fs from 'node:fs';
import path from 'node:path';
import { DATA_DIR } from '../../../../data-dir.js';

export { DATA_DIR };

export const LEGACY_INBOX_FILE = path.join(DATA_DIR, 'inbox.json');

export function inboxFile(_bag) {
  return path.join(DATA_DIR, 'needsyou', 'inbox.json');
}

// Moves the inbox the installed extension kept at <DATA_DIR>/inbox.json into
// place, once. It is copied beside the target and renamed, so the target is
// absent or whole, and only then is the old file renamed to `.migrated`. Nothing
// is ever merged: once the target exists it wins, so a crash between the two
// renames cannot duplicate an item. If the move fails, the old file stays in use
// for this run and the move is tried again at the next start.
export function resolveInboxFile({ from = LEGACY_INBOX_FILE, to = inboxFile(), log = () => {} } = {}) {
  if (fs.existsSync(to) || !fs.existsSync(from)) return to;
  const tmp = `${to}.${process.pid}.migrating`;
  try {
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, tmp);
    fs.renameSync(tmp, to);
  } catch (err) {
    try { fs.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    log(`could not move ${from} to ${to} (${err.message}); using it where it is until the next start`);
    return from;
  }
  try {
    fs.renameSync(from, `${from}.migrated`);
    log(`moved ${from} to ${to}; the old file is kept as ${from}.migrated`);
  } catch (err) {
    log(`moved ${from} to ${to}, but could not rename the old file (${err.message}); it is no longer read`);
  }
  return to;
}
