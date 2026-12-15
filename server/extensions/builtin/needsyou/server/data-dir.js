import path from 'node:path';
import { DATA_DIR } from '../../../../data-dir.js';

export { DATA_DIR };

export function inboxFile(_bag) {
  return path.join(DATA_DIR, 'needsyou', 'inbox.json');
}
