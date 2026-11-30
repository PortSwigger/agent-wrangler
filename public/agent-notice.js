// The notice the new-session dialog shows while an agent is picked: the agents
// frame's `notice`, `{ text, links: [{ label, url }] }`, or null.
export function agentNoticeFor(agents, agentId) {
  const notice = (agents || []).find((a) => a.id === agentId)?.notice;
  if (!notice || typeof notice.text !== 'string' || !notice.text) return null;
  const links = (Array.isArray(notice.links) ? notice.links : [])
    .filter((l) => typeof l?.label === 'string' && typeof l?.url === 'string' && /^https:\/\//.test(l.url));
  return { text: notice.text, links };
}

// Fills `el` with the notice and its links, or empties and hides it.
export function renderAgentNotice(el, notice) {
  el.replaceChildren();
  el.classList.toggle('hidden', !notice);
  if (!notice) return;
  const doc = el.ownerDocument;
  el.append(notice.text);
  notice.links.forEach((l, i) => {
    el.append(i ? ' · ' : ' ');
    const a = doc.createElement('a');
    a.href = l.url;
    a.target = '_blank';
    a.rel = 'noopener noreferrer';
    a.textContent = l.label;
    el.append(a);
  });
}
