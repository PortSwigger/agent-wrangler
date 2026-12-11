// What an extension asked the board to show — `api.openSession` / `api.openDiff`
// (slots.js apiFor, app.js openSessionInBoard) — split out of app.js so the
// bookkeeping can be tested without the board.
//
// Two pieces of state, because the request outlives the call twice over:
//   - `pending`: a card that was NOT on the board when it was asked for. app.js
//     sends `resume` and pendingSelect waits for the graph to bring it back;
//     tryFulfillPending then claims this to finish the job (tile out of the
//     tray, card scrolled into view, the diff opened if one was asked for).
//     `open` is the `{ mode, prUrl }` the diff panel should open on (2.6.0).
//   - `watch`: the diff panel openDiff opened, and the onClose to call when THAT
//     panel closes. diff-view.js reports every close, whatever caused it.
//
// Cards are named by card key (card-key.js).
//
// The latest request always wins: asking for another card drops a pending one
// (and its onClose, which never fires — its panel never opened), and a new
// openDiff replaces the watch BEFORE it touches the panel, so the old onClose
// does not fire for a close the new request itself caused.
export function createBoardOpen() {
  let pending = null; // { card, diff, onClose, open }
  let watch = null;   // { card, onClose }
  return {
    request(card, { diff = false, onClose = null, open = null } = {}) {
      pending = { card, diff, onClose, open };
    },
    // Called with whatever pendingSelect has just selected. Anything else
    // selected first means the user (or a deep link) moved on, so a stale
    // request is dropped rather than left to fire on a later restore.
    claim(card) {
      const p = pending;
      pending = null;
      return p && p.card === card ? p : null;
    },
    // A later request that needed no restore: forget the pending one, and say
    // which card it was so app.js can disarm the pendingSelect it armed.
    drop() {
      const card = pending?.card ?? null;
      pending = null;
      return card;
    },
    watchDiff(card, onClose) {
      watch = typeof onClose === 'function' ? { card, onClose } : null;
    },
    diffClosed(card) {
      if (!watch || watch.card !== card) return;
      const { onClose } = watch;
      watch = null;
      onClose();
    },
  };
}
