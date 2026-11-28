// A session's *settled* status, which drives the done flash (app.js
// trackJustFinished). A status read off the pane settles only once two polls in
// a row agree, since one noisy scrape would otherwise flash done and take it
// back a tick later. A hook-driven status (rawStatus set) settles at once,
// except an idle whose hooks still say the turn is running ('working', agy's
// recorded turn): that idle is the pane's word alone, so it waits like a scrape.
export function settledStatus(s, prevSettled, lastRaw) {
  if (s.rawStatus != null && !(s.rawStatus === 'working' && s.status === 'idle')) return s.status;
  return s.status === lastRaw ? s.status : (prevSettled ?? s.status);
}
