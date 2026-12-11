import { useEffect, useState } from 'react';
import { WORKSPACE } from '../folder';
import { AGENT_SITE } from '../layout';
import { pageOf, type TreeNode } from '../types';
import { useWorkspace } from '../workspace';
import { readingFiles } from '../reading';
import { WEB_AGENTS, isDesktop, typeInto, webAgent, typeFailure, agentOf } from './LiveWeb';
import { addToDraft } from './Composer';
import { HIGHLIGHT_COLORS } from './PdfView';
import { pointerSpot, watchPress, whenReleased } from '../press';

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

  // Where the selected text itself is. The selection's own outline is not used: on a PDF page a
  // selection that ends in the gap after a word can take in the empty block at the foot of the
  // page (or a far-off piece of text at its very start), and the menu would be put down there.
  let left = Infinity, right = -Infinity, bottom = -Infinity;
  const walk = doc.createTreeWalker(range.commonAncestorContainer.nodeType === Node.TEXT_NODE ? range.commonAncestorContainer.parentNode! : range.commonAncestorContainer, NodeFilter.SHOW_TEXT);
  const piece = doc.createRange();
  for (let text = walk.nextNode(); text; text = walk.nextNode()) {
    if (!range.intersectsNode(text)) continue;
    const from = text === range.startContainer ? range.startOffset : 0;
    const to = text === range.endContainer ? range.endOffset : (text.nodeValue ?? '').length;
    if (to <= from || !(text.nodeValue ?? '').slice(from, to).trim()) continue;
    piece.setStart(text, from);
    piece.setEnd(text, to);
    for (const r of piece.getClientRects()) {
      if (r.width < 0.5 || r.height < 0.5) continue;
      left = Math.min(left, r.left);
      right = Math.max(right, r.right);
      bottom = Math.max(bottom, r.bottom);
    }
  }
  const whole = range.getBoundingClientRect();
  const rect = bottom > -Infinity ? { left, width: right - left, bottom } : whole;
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

/** The menu goes where the pointer finished the selection; a selection made from the keyboard keeps it under the text. */
function placed(target: Target | null): Target | null {
  const at = pointerSpot();
  if (!target || !at) return target;
  return { ...target, x: Math.min(Math.max(at.x, 110), window.innerWidth - 110), y: Math.min(Math.max(at.y + 12, 40), window.innerHeight - 44) };
}

const COLOR_KEY = 'rt.color';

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
  // Said in the popover's place when a passage could not be written into a conversation.
  const [said, setSaid] = useState<{ text: string; x: number; y: number } | null>(null);
  // The less used ways to send a passage, behind the three dots; folded again for each new selection.
  const [more, setMore] = useState(false);
  const picked = target ? `${target.nodeId}:${target.messageId}:${target.start}:${target.end}` : '';
  useEffect(() => setMore(false), [picked]);
  useEffect(() => {
    if (!said) return;
    const timer = window.setTimeout(() => setSaid(null), 12000);
    return () => clearTimeout(timer);
  }, [said]);

  useEffect(() => {
    let timer = 0;
    const update = () => {
      clearTimeout(timer);
      // Text in the code editor reports its own selection; this document's view of it is left out.
      const node = document.getSelection()?.anchorNode;
      if ((node?.nodeType === 1 ? (node as Element) : node?.parentElement)?.closest('.cm-editor')) return;
      // While the text is still being dragged over, nothing is offered: the menu comes when the button is let go.
      timer = window.setTimeout(() => whenReleased(document, 'popover', () => setTarget(placed(readSelection()))) || setTarget(null), 150);
    };
    watchPress(document);
    const fromFrame = (e: Event) => setTarget(placed((e as CustomEvent<Target | null>).detail));
    document.addEventListener('selectionchange', update);
    window.addEventListener(FRAME_SELECTION, fromFrame);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('selectionchange', update);
      window.removeEventListener(FRAME_SELECTION, fromFrame);
    };
  }, []);

  if (!target) return said ? <div className="popover select said" style={{ left: said.x, top: said.y }} role="status">{said.text}</div> : null;
  const newest = (list: TreeNode[]) => [...list].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  // The conversation a passage can be added to, in place of opening a new one: the one open in the
  // next column, as a branch of the panel the passage is in; else the newest one opened from that
  // panel. A conversation is an agent's page or the app's own chat.
  const talks = (n: TreeNode) => (n.web ? AGENT_SITE.test(n.web.url) : !n.doc && !n.code && n.terminal === undefined && n.note === undefined && !n.deleted);
  const at = ws.trail.findIndex((n) => n.id === target.nodeId);
  // Always a branch of the panel the passage is in, never that panel itself: a passage of a reply
  // is asked about in the conversation beside it, not in the one it came from.
  const next = at >= 0 ? ws.trail[at + 1] : undefined;
  const chat = (next && talks(next) ? next : undefined) ?? newest((ws.idx.childrenOf.get(target.nodeId) ?? []).filter(talks));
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
      setSaid({ text: `That conversation could not be written in${web && typeFailure ? `: ${typeFailure}` : ''}. The passage is copied: paste it there.`, x: from.x, y: from.y });
    }
  };
  // A new panel asked about the passage at once: the chosen agent's own page in the desktop app, else the app's own chat.
  const askNew = async () => {
    // In the desktop app the passage goes to the chosen agent's own page, which is asked about it at once.
    // A passage in an agent's own page is asked about by that same agent, whichever is the chosen one.
    const from = ws.idx.byId.get(nodeId);
    const same = isDesktop ? agentOf(from?.web?.url) : undefined;
    if (!toWeb && !same) return ws.branch(nodeId, messageId, start, end, quote, { color });
    const agent = same ?? webAgent();
    // The agent is given what the passage sits under, whole: see readingFiles.
    const { files, attached } = await readingFiles(ws.idx.byId, nodeId);
    const here = from?.doc?.title ?? from?.web?.title ?? from?.title ?? '';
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
      {chat && (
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
    </div>
  );
}
