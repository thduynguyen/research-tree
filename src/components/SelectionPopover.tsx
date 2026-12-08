import { useEffect, useState } from 'react';
import { workspacePath, WORKSPACE } from '../folder';
import { AGENT_SITE } from '../layout';
import { pageOf, type TreeNode } from '../types';
import { pasteToTerminal } from './LiveTerminal';
import { useWorkspace } from '../workspace';
import { db } from '../db';
import { WEB_AGENTS, isDesktop, typeInto, webAgent } from './LiveWeb';
import { addToDraft } from './Composer';
import { HIGHLIGHT_COLORS } from './PdfView';

interface Target {
  nodeId: string;
  messageId: string;
  start: number;
  end: number;
  quote: string;
  /** In a file of code: the first and last line of the passage. */
  lines?: [number, number];
  x: number;
  y: number;
  /** Drops the selection, when it is not in this document. */
  clear?: () => void;
}

// Not `instanceof Element`: a node from a frame belongs to that frame's own Element.
const bodyOf = (n: Node) => (n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest<HTMLElement>('[data-msg-id]') ?? null;

/** How text shown in a frame reports its selection (or null when it is dropped) to the popover. */
export const FRAME_SELECTION = 'rt-frame-selection';

/**
 * The selected passage, as a place in one message's text. `doc` and `shift` are for text shown in a frame:
 * its document, and where the frame sits in the window.
 */
export function readSelection(doc: Document = document, shift = { x: 0, y: 0 }): Target | null {
  const sel = doc.getSelection();
  if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
  const range = sel.getRangeAt(0);
  const body = bodyOf(range.startContainer);
  // One finished message only: a reply still streaming has no stable offsets.
  if (!body || body !== bodyOf(range.endContainer) || body.dataset.streaming) return null;

  const raw = range.toString();
  const page = pageOf(body.dataset.msgId!);
  // A PDF's text layer has no spaces where lines break, so there the quote is
  // taken as the reader sees it; the offsets still count the raw text.
  const quote = page ? sel.toString().replace(/\s+/g, ' ').trim() : raw.trim();
  if (!quote || !raw.trim()) return null;
  const before = doc.createRange();
  before.selectNodeContents(body);
  before.setEnd(range.startContainer, range.startOffset);
  const start = before.toString().length + (raw.length - raw.trimStart().length);

  const rect = range.getBoundingClientRect();
  return {
    nodeId: body.dataset.nodeId!,
    messageId: body.dataset.msgId!,
    start,
    end: start + raw.trim().length,
    quote,
    x: Math.min(Math.max(shift.x + rect.left + rect.width / 2, 200), window.innerWidth - 200),
    y: Math.min(Math.max(shift.y + rect.bottom + 8, 60), window.innerHeight - 60),
    clear: doc === document ? undefined : () => sel.removeAllRanges(),
  };
}

const COLOR_KEY = 'rt.color';

/**
 * A passage as it is handed to a program in a terminal: the passage, and where it is from, named
 * so that the program can open the file or the page itself. It ends without a request: the reader
 * types what they want done.
 */
async function forTerminal(byId: Map<string, TreeNode>, target: Target): Promise<string> {
  const root = await workspacePath();
  // "@" makes the command-line agents take the file in at once, but only a path without spaces can be written that way.
  const file = (path: string) => {
    const full = root ? `${root}/${path}` : path;
    return /\s/.test(full) ? `the file "${full}"` : `@${full}`;
  };
  const from = byId.get(target.nodeId);
  let where = '';
  let direct = false;
  // The passage itself may be in a conversation or a note; what is being read is then further up.
  for (let cur = from; cur && !where; cur = cur.parentId ? byId.get(cur.parentId) : undefined) {
    direct = cur === from;
    if (cur.code?.file) {
      const [first, last] = (direct && target.lines) || [0, 0];
      where = file(cur.code.file) + (first ? (first === last ? `, line ${first}` : `, lines ${first} to ${last}`) : '');
    } else if (cur.code?.root) where = `the folder "${root ? `${root}/` : ''}${cur.code.root}"`;
    else if (cur.web && !AGENT_SITE.test(cur.web.url)) where = `the web page "${cur.web.title || cur.web.url}" (${cur.web.url})`;
    else if (cur.doc) {
      const page = direct ? pageOf(target.messageId) : undefined;
      const kept = cur.doc.url?.startsWith(WORKSPACE) ? file(cur.doc.url.slice(WORKSPACE.length)) : `the paper "${cur.doc.title}"${cur.doc.url ? ` (${cur.doc.url})` : ''}`;
      where = kept + (page ? `, page ${page}` : '');
    }
  }
  const head = !where ? 'About this passage:' : direct ? `In ${where}:` : `From a discussion of ${where}:`;
  return `${head}\n"""\n${target.quote}\n"""\n`;
}

/**
 * Appears on a text selection. One click does each thing: a colour dot
 * highlights the passage in that colour, Note opens a written note on it, and
 * Ask AI opens a conversation about it. Note and Ask AI use the colour last
 * highlighted with (the ringed dot).
 */
export function SelectionPopover() {
  const ws = useWorkspace();
  const [target, setTarget] = useState<Target | null>(null);
  const [color, setColor] = useState(() => localStorage.getItem(COLOR_KEY) ?? HIGHLIGHT_COLORS[0].value);
  const agent = webAgent();
  const toWeb = isDesktop && agent in WEB_AGENTS;
  // Said in the popover's place when a passage could not be handed to a terminal.
  const [said, setSaid] = useState<{ text: string; x: number; y: number } | null>(null);
  // The less used ways to send a passage, behind the three dots; folded again for each new selection.
  const [more, setMore] = useState(false);
  const picked = target ? `${target.nodeId}:${target.messageId}:${target.start}:${target.end}` : '';
  useEffect(() => setMore(false), [picked]);
  useEffect(() => {
    if (!said) return;
    const timer = window.setTimeout(() => setSaid(null), 5000);
    return () => clearTimeout(timer);
  }, [said]);

  useEffect(() => {
    let timer = 0;
    const update = () => {
      clearTimeout(timer);
      // Text in the code editor reports its own selection; this document's view of it is left out.
      const node = document.getSelection()?.anchorNode;
      if ((node?.nodeType === 1 ? (node as Element) : node?.parentElement)?.closest('.cm-editor')) return;
      timer = window.setTimeout(() => setTarget(readSelection()), 150);
    };
    const fromFrame = (e: Event) => setTarget((e as CustomEvent<Target | null>).detail);
    document.addEventListener('selectionchange', update);
    window.addEventListener(FRAME_SELECTION, fromFrame);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('selectionchange', update);
      window.removeEventListener(FRAME_SELECTION, fromFrame);
    };
  }, []);

  if (!target) return said ? <div className="popover select said" style={{ left: said.x, top: said.y }} role="status">{said.text}</div> : null;
  // The terminal a passage goes to: one on the line being looked at if there is one (the deepest),
  // else one opened from this panel, else the one used last in the session.
  // Only terminals of the session on screen: one in another session is not somewhere to send this.
  const inSession = (n: TreeNode) => {
    let cur: TreeNode | undefined = n;
    for (let hops = 0; cur?.parentId && hops < 200; hops++) cur = ws.idx.byId.get(cur.parentId);
    return cur?.id === ws.session.rootNodeId;
  };
  const terminals = [...ws.idx.byId.values()].filter((n) => n.terminal !== undefined && !n.deleted && inSession(n));
  const onLine = ws.trail.filter((n) => n.terminal !== undefined);
  const newest = (list: TreeNode[]) => [...list].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  const terminal = onLine[onLine.length - 1] ?? newest(terminals.filter((n) => n.parentId === target.nodeId)) ?? newest(terminals);
  const toTerminal = async (id: string, at: Target) => {
    const text = await forTerminal(ws.idx.byId, at);
    ws.select(id, { focus: true });
    // A terminal that was out of view may take a moment to be there.
    let result = pasteToTerminal(id, text);
    for (let tries = 0; result === 'absent' && tries < 15; tries++) {
      await new Promise((done) => setTimeout(done, 200));
      result = pasteToTerminal(id, text);
    }
    if (result === 'refused') setSaid({ text: 'Not sent: the program in that terminal would run each line as a command. Start the agent there first.', x: at.x, y: at.y });
    if (result === 'absent') setSaid({ text: 'Not sent: that terminal is not running. Open its panel and try again.', x: at.x, y: at.y });
  };
  // The conversation a passage can be added to, in place of opening a new one: the one the passage
  // is in; else the one open beside what is being read, on the line being looked at; else the newest
  // one opened from this panel. A conversation is an agent's page or the app's own chat.
  const talks = (n: TreeNode) => (n.web ? AGENT_SITE.test(n.web.url) : !n.doc && !n.code && n.terminal === undefined && n.note === undefined && !n.deleted);
  const at = ws.trail.findIndex((n) => n.id === target.nodeId);
  const own = ws.idx.byId.get(target.nodeId);
  const chat =
    (own && talks(own) ? own : undefined) ??
    (at >= 0 ? ws.trail.slice(at + 1).find(talks) : undefined) ??
    newest((ws.idx.childrenOf.get(target.nodeId) ?? []).filter(talks));
  const toChat = async (to: TreeNode, from: Target) => {
    const source = ws.idx.byId.get(from.nodeId);
    const here = source && source.id !== to.id ? source.doc?.title ?? source.web?.title ?? source.title ?? '' : '';
    const page = source?.doc ? pageOf(from.messageId) : undefined;
    const text = `About this passage${here ? ` from "${here}"` : ''}${page ? `, page ${page}` : ''}: "${from.quote.replace(/\s+/g, ' ')}" `;
    // The passage is marked where it was read as one that led to this conversation, as a branch's is.
    if (source?.id !== to.id) void ws.highlight(from.nodeId, from.messageId, from.start, from.end, from.quote, color, to.id);
    ws.select(to.id, { focus: true });
    const web = !!to.web;
    // A panel that was out of view, or asleep, may take a moment to be there.
    let result: string = 'absent';
    for (let tries = 0; tries < 30 && result === 'absent'; tries++) {
      if (tries) await new Promise((done) => setTimeout(done, 300));
      result = web ? await typeInto(to.id, text) : addToDraft(to.id, text) ? 'typed' : 'absent';
    }
    if (result !== 'typed') {
      void navigator.clipboard?.writeText(text).catch(() => undefined);
      setSaid({ text: 'That conversation could not be written in. The passage is copied: paste it there.', x: from.x, y: from.y });
    }
  };
  // A new panel asked about the passage at once: the chosen agent's own page in the desktop app, else the app's own chat.
  const askNew = async () => {
    // In the desktop app the passage goes to the chosen agent's own page, which is asked about it at once.
    if (!toWeb) return ws.branch(nodeId, messageId, start, end, quote, { color });
    // The agent is given what the passage sits under, whole: the paper or page being read, and each
    // discussion on the way down to it. Nearest first in the list; at most three. Nothing above
    // what is being read is given.
    const files: { name: string; type: string; data: ArrayBuffer }[] = [];
    const from = ws.idx.byId.get(nodeId);
    let reading = '';
    for (let cur = from; cur && files.length < 3 && !reading; cur = cur.parentId ? ws.idx.byId.get(cur.parentId) : undefined) {
      if (!cur.doc && !cur.web) continue;
      const title = cur.doc?.title ?? cur.web?.title ?? cur.title ?? 'document';
      const link = cur.web?.url ?? cur.doc?.url ?? '';
      const kept = cur.doc?.fingerprint ? await db.files.get(cur.doc.fingerprint) : cur.web?.url ? await db.files.get(`web:${cur.web.url}`) : undefined;
      const safe = title.replace(/[^\p{L}\p{N} ._-]/gu, ' ').trim().slice(0, 60) || 'document';
      if (kept?.data?.byteLength) files.push({ name: `${safe}.pdf`, type: 'application/pdf', data: kept.data });
      else if (kept?.text?.length) files.push({ name: `${safe}.txt`, type: 'text/plain', data: new TextEncoder().encode(`${title}\n${link}\n\n${kept.text.join('\n\n')}`).buffer as ArrayBuffer });
      // What is being read ends the climb. The page a paper's link was on is not part of the paper, and is not sent.
      if (!(cur.web && AGENT_SITE.test(cur.web.url))) reading = title;
    }
    const here = from?.doc?.title ?? from?.web?.title ?? from?.title ?? '';
    const attached =
      files.length > 1
        ? `The attached files are what I am reading ("${reading}") and the discussion that led here. `
        : files.length
          ? `The attached file is what I am reading. `
          : '';
    const opening = `${attached}Explain this passage${here ? ` from "${here}"` : ''}: "${quote.replace(/\s+/g, ' ')}"`;
    return ws.branch(nodeId, messageId, start, end, quote, { color, web: { url: WEB_AGENTS[agent].url }, opening, files });
  };
  const run = (action: () => Promise<void>) => {
    document.getSelection()?.removeAllRanges();
    target.clear?.();
    setTarget(null);
    void action();
  };
  const { nodeId, messageId, start, end, quote } = target;
  // Keep the text selected while a button is pressed.
  const hold = (e: React.MouseEvent) => e.preventDefault();

  const remember = (value: string) => {
    setColor(value);
    try {
      localStorage.setItem(COLOR_KEY, value);
    } catch {
      // The colour then lasts for this tab only.
    }
  };

  return (
    <div className="popover select" style={{ left: target.x, top: target.y }}>
      <div className="swatches" role="group" aria-label="Highlight in">
        {HIGHLIGHT_COLORS.map((c) => (
          <button
            key={c.value}
            className={color === c.value ? 'swatch last' : 'swatch'}
            style={{ background: c.value }}
            aria-label={`Highlight in ${c.name.toLowerCase()}`}
            title={`Highlight in ${c.name.toLowerCase()}`}
            onMouseDown={hold}
            onClick={() => {
              remember(c.value);
              run(() => ws.highlight(nodeId, messageId, start, end, quote, c.value));
            }}
          />
        ))}
      </div>
      <button className="btn" onMouseDown={hold} onClick={() => run(() => ws.branch(nodeId, messageId, start, end, quote, { color, note: true }))}>
        Note
      </button>
      <button
        className="btn primary"
        title={
          chat
            ? `Write this passage into the conversation already open, “${chat.title || 'Conversation'}”, which knows what was sent to it before. Nothing is sent: add your question and press Enter.`
            : toWeb
              ? `Open ${WEB_AGENTS[agent].name} beside this and ask it about the passage. Choose the agent in Settings.`
              : undefined
        }
        onMouseDown={hold}
        onClick={() => run(() => (chat ? toChat(chat, target) : askNew()))}
      >
        Ask AI
      </button>
      {(chat || terminal) && (
        <button className="btn more" aria-expanded={more} aria-label="More ways to send this passage" title="More" onMouseDown={hold} onClick={() => setMore(!more)}>
          ⋯
        </button>
      )}
      {more && chat && (
        <button
          className="btn"
          title={toWeb ? `Open a new ${WEB_AGENTS[agent].name} panel beside this and ask it about the passage, apart from the conversation already open.` : 'Open a new conversation about the passage, apart from the one already open.'}
          onMouseDown={hold}
          onClick={() => run(askNew)}
        >
          New: Ask AI
        </button>
      )}
      {more && terminal && (
        <button
          className="btn"
          title={`Paste this passage, and where it is from, at the prompt in the terminal “${terminal.title || 'Terminal'}”, for the agent running there. Nothing is entered: add what you want done.`}
          onMouseDown={hold}
          onClick={() => run(() => toTerminal(terminal.id, target))}
        >
          To terminal
        </button>
      )}
    </div>
  );
}
