// Copy prompt: getting back the first prompt a person wrote for a session, from
// the dispatch dialog, a launch the server refused, or the card of a session
// whose agent lost it (a CLI update menu ate it, say).

// The server stores these in place of a prompt for a fork or resume that had none.
const PLACEHOLDERS = new Set(['(forked)', '(resumed)']);

// The session's stored first prompt, or '' when it has no real one.
export function storedPrompt(s) {
  const text = typeof s?.intent === 'string' ? s.intent : '';
  return text.trim() && !PLACEHOLDERS.has(text.trim()) ? text : '';
}

// Copies `text` and reports the outcome through `toast(text, isErr, opts)`.
export function copyPromptText(text, { clipboard = globalThis.navigator?.clipboard, toast } = {}) {
  if (!String(text || '').trim()) { toast('No prompt to copy', false, { duration: 1500, snooze: false }); return Promise.resolve(false); }
  const p = clipboard?.writeText?.(text);
  if (!p) { toast('Clipboard unavailable', true, { snooze: false }); return Promise.resolve(false); }
  return p.then(
    () => { toast('Copied prompt', 'success', { duration: 1500, snooze: false }); return true; },
    () => { toast('Could not copy to clipboard', true, { snooze: false }); return false; },
  );
}

// A plain launch closes the dialog and clears its prompt as soon as the frame
// is sent, so the draft is held here until the server answers. A refusal hands
// it back once, for the error toast's Copy prompt action.
export function createLaunchDraft() {
  let held = null;
  return {
    hold(text) { held = String(text || '').trim() ? String(text) : null; },
    // The server acked the launch: the session has the prompt now.
    ack() { held = null; },
    // The server refused it: returns the draft (or null) and forgets it.
    refused() { const t = held; held = null; return t; },
    peek: () => held,
  };
}
