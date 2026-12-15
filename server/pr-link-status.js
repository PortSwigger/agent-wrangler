// The poller's per-link status write, shared by TaskStore and SessionManager.
// `changed` (checkStatus or dirty moved) drives the board rebuild; `persist` is
// true when any stored field moved. The fetch time is kept in memory only: it
// changes on every poll, and saving the whole state file for it alone is waste.
export function applyPrLinkStatus(link, { checkStatus, dirty, unresolvedCount, headSha }) {
  const changed = link.checkStatus !== checkStatus || Boolean(link.dirty) !== Boolean(dirty);
  const sha = typeof headSha === 'string' && headSha ? headSha : link.headSha;
  const persist = changed || link.dirty !== dirty || link.unresolvedCount !== unresolvedCount || link.headSha !== sha;
  if (persist) {
    link.checkStatus = checkStatus;
    link.dirty = dirty;
    link.unresolvedCount = unresolvedCount;
    if (sha !== undefined) link.headSha = sha;
  }
  return { changed, persist };
}

export function withoutFetchedAt(links) {
  return links.map((l) => {
    if (!l || typeof l !== 'object' || !('checkStatusFetchedAt' in l)) return l;
    const { checkStatusFetchedAt, ...rest } = l;
    return rest;
  });
}

export function withFetchedAt(links, fetchedAtFor) {
  return links.map((l) => {
    const at = l?.type === 'pr' ? fetchedAtFor(l.url) : undefined;
    return at === undefined ? l : { ...l, checkStatusFetchedAt: at };
  });
}

// Runs one poll pass and writes each store at most once, at the end, even if the
// pass throws.
export async function batchLinkStatusWrites(stores, pass) {
  try {
    return await pass();
  } finally {
    for (const store of stores) store.flushLinkStatus();
  }
}

export function removePrLinkFrom(links, url) {
  const next = links.filter((l) => !(l.type === 'pr' && l.url === url));
  return next.length === links.length ? null : next;
}

export const fetchedAtKey = (ownerId, url) => `${ownerId}\n${url}`;
