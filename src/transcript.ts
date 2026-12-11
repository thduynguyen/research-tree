// The text of a conversation held on a web agent's own site (Claude, ChatGPT, Gemini, Copilot), read from
// its page and kept in the session as messages. Without this the session would hold only the
// conversation's address, and its words would live on the agent's site alone: not in the
// workspace's git history, not readable as Markdown, not there to search.

import { db, putMessage } from './db';

export interface Turn {
  role: 'user' | 'assistant';
  text: string;
}

/**
 * Run inside the agent's page. Gives the conversation as turns of Markdown, or null while an
 * answer is still being written. Each site marks its turns differently; when a site's marks are
 * not found on what is plainly a conversation, the page's text is given whole, as one turn, so
 * that a change to a site loses the neat division and not the words.
 */
export const READ_CONVERSATION = `(() => {
  const skip = /^(SCRIPT|STYLE|NOSCRIPT|BUTTON|SVG|TEXTAREA|INPUT|SELECT)$/i;
  const walk = (n, depth) => {
    if (n.nodeType === 3) return n.data.replace(/\\s+/g, ' ');
    if (n.nodeType !== 1 || skip.test(n.tagName)) return '';
    // A formula the app set in the page's place: its source, beside it, is what is read.
    if (n.hasAttribute('data-rt-math-out')) return '';
    // A formula the page left as its source (Copilot does, for a conversation loaded again).
    if (n.tagName === 'PRE' && n.querySelector('code.language-math')) return '\n\n$$' + n.textContent.trim() + '$$\n\n';
    if (n.tagName === 'CODE' && n.classList.contains('language-math')) return '$' + n.textContent.trim() + '$';
    // Mathematics, as it was written.
    if (n.classList.contains('katex')) {
      const tex = n.querySelector('annotation');
      if (tex) return n.closest('.katex-display') ? '\\n\\n$$' + tex.textContent.trim() + '$$\\n\\n' : '$' + tex.textContent.trim() + '$';
    }
    if (n.classList.contains('katex-html')) return '';
    const tag = n.tagName.toUpperCase();
    const inside = (d) => [...n.childNodes].map((c) => walk(c, d === undefined ? depth : d)).join('');
    if (tag === 'PRE') {
      const code = n.querySelector('code') || n;
      const lang = (code.className.match(/language-([\\w+-]+)/) || [])[1] || '';
      return '\\n\\n\`\`\`' + lang + '\\n' + code.textContent.replace(/\\n+$/, '') + '\\n\`\`\`\\n\\n';
    }
    if (/^H[1-6]$/.test(tag)) return '\\n\\n' + '#'.repeat(Number(tag[1])) + ' ' + inside().trim() + '\\n\\n';
    if (tag === 'P') return '\\n\\n' + inside().trim() + '\\n\\n';
    if (tag === 'BR') return '\\n';
    if (tag === 'HR') return '\\n\\n---\\n\\n';
    if (tag === 'STRONG' || tag === 'B') { const t = inside().trim(); return t ? '**' + t + '**' : ''; }
    if (tag === 'EM' || tag === 'I') { const t = inside().trim(); return t ? '*' + t + '*' : ''; }
    if (tag === 'CODE') return '\`' + n.textContent + '\`';
    if (tag === 'A') { const t = inside().trim(); const to = n.getAttribute('href') || ''; return /^https?:/.test(to) && t ? '[' + t + '](' + to + ')' : t; }
    if (tag === 'UL' || tag === 'OL') {
      let at = Number(n.getAttribute('start')) || 1;
      const items = [...n.children].filter((c) => c.tagName === 'LI').map((li) => {
        const mark = tag === 'OL' ? at++ + '. ' : '- ';
        const text = [...li.childNodes].map((c) => walk(c, depth + 1)).join('').trim().replace(/\\n{2,}/g, '\\n').replace(/\\n/g, '\\n' + '  '.repeat(depth + 1));
        return '  '.repeat(depth) + mark + text;
      });
      return '\\n\\n' + items.join('\\n') + '\\n\\n';
    }
    if (tag === 'BLOCKQUOTE') return '\\n\\n' + inside().trim().split('\\n').map((l) => '> ' + l).join('\\n') + '\\n\\n';
    if (tag === 'TABLE') {
      const rows = [...n.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => walk(c, depth).trim().replace(/\\s*\\n\\s*/g, ' ').replace(/\\|/g, '\\\\|')));
      if (!rows.length) return '';
      const line = (cells) => '| ' + cells.join(' | ') + ' |';
      return '\\n\\n' + [line(rows[0]), line(rows[0].map(() => '---')), ...rows.slice(1).map(line)].join('\\n') + '\\n\\n';
    }
    if (/^(DIV|SECTION|ARTICLE|LI|TR|DETAILS|SUMMARY|FIGURE)$/.test(tag)) return '\\n' + inside() + '\\n';
    return inside();
  };
  const markdown = (el) => walk(el, 0).replace(/[ \\t]+\\n/g, '\\n').replace(/\\n{3,}/g, '\\n\\n').trim();
  const host = location.hostname;
  let marked = [];
  if (/chatgpt\\.com|openai\\.com/.test(host)) {
    if (document.querySelector('.result-streaming')) return null;
    marked = [...document.querySelectorAll('[data-message-author-role="user"], [data-message-author-role="assistant"]')].map((el) => [el.getAttribute('data-message-author-role'), el]);
  } else if (/claude\\.ai/.test(host)) {
    if (document.querySelector('[data-is-streaming="true"]')) return null;
    marked = [...document.querySelectorAll('[data-testid="user-message"], [data-is-streaming], .font-claude-response, .font-claude-message')].map((el) => [el.matches('[data-testid="user-message"]') ? 'user' : 'assistant', el]);
  } else if (/gemini\\.google\\.com/.test(host)) {
    marked = [...document.querySelectorAll('user-query, model-response')].map((el) => [el.tagName === 'USER-QUERY' ? 'user' : 'assistant', el.querySelector('.query-text, message-content') || el]);
  } else if (/copilot\\.|m365\\.cloud\\.microsoft/.test(host)) {
    marked = [...document.querySelectorAll('[data-content="user-message"], [data-content="ai-message"]')].map((el) => [el.getAttribute('data-content') === 'user-message' ? 'user' : 'assistant', el]);
  }
  // One turn can match twice, once inside itself: only the outermost counts.
  marked = marked.filter(([, el]) => !marked.some(([, other]) => other !== el && other.contains(el)));
  const turns = marked.map(([role, el]) => ({ role, text: markdown(el) })).filter((t) => t.text);
  if (turns.length) return turns;
  const main = document.querySelector('main');
  const whole = main && /\\/(chat|chats|c|app)\\/[\\w-]{6,}/.test(location.pathname) ? markdown(main) : '';
  return whole.length > 200 ? [{ role: 'assistant', text: whole }] : [];
})()`;

/** A turn's place in the conversation is what names its message, so that the same turn is kept once. */
const idOf = (nodeId: string, at: number) => `${nodeId}:web:${at}`;

/**
 * Keeps the conversation as the panel's messages: each turn that is new or changed is written, and
 * turns no longer there (a question edited, an answer asked for again) are emptied. An empty
 * reading changes nothing: a page that has not shown its conversation yet must not wipe what is kept.
 */
export async function keepConversation(nodeId: string, turns: Turn[], agent: string): Promise<number> {
  if (!turns.length) return 0;
  const node = await db.nodes.get(nodeId);
  if (!node || node.deleted) return 0;
  const kept = new Map((await db.messages.where('nodeId').equals(nodeId).toArray()).map((m) => [m.id, m]));
  let written = 0;
  for (let at = 0; at < turns.length; at++) {
    const id = idOf(nodeId, at);
    const was = kept.get(id);
    kept.delete(id);
    const { role, text } = turns[at];
    if (was && !was.deleted && was.role === role && was.content === text) continue;
    // In the order they were said: the times only have to rise.
    const createdAt = node.createdAt + at;
    await putMessage({ id, nodeId, role, content: text, model: role === 'assistant' ? { provider: 'custom', model: `${agent}, on the web` } : undefined, createdAt, updatedAt: createdAt });
    written++;
  }
  for (const [id, was] of kept) {
    if (!id.startsWith(`${nodeId}:web:`) || was.deleted) continue;
    await putMessage({ ...was, content: '', deleted: true });
    written++;
  }
  return written;
}
