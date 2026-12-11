import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useLive } from '../chat';
import { kindLabel, pathFrom, preview, summarize } from '../tree';
import { MAX_PINNED, freshNotes, useWorkspace } from '../workspace';
import { Composer } from './Composer';
import { LiveTerminal } from './LiveTerminal';
import { LiveWeb, WEB_AGENTS, isDesktop, saveToRaindrop, startWith, webAgent } from './LiveWeb';
import { readingFiles } from '../reading';
import { canStep, leap, step, watchJumps } from '../pdfJumps';
import { AGENT_SITE } from '../layout';
import { hasFolder } from '../folder';
import { CodeFolder, CodeView } from './CodeView';
import { WebView } from './WebView';
import { IconButton } from './Icon';
import { MessageBody } from './MessageBody';
import { pointerSpot } from '../press';
import { HIGHLIGHT_COLORS, MAX_ZOOM, MIN_ZOOM, PdfView } from './PdfView';
import { NOTE_KEY, WEB_KEY, highlightKey, pageOf } from '../types';
import { putNode, putSession } from '../db';
import { pdfUrlOf } from '../pdf';

/**
 * One discussion thread. `root`: the thread the session starts from. `branch`:
 * a sibling in a level's scrolling column. `aside`: a pinned sibling, held in
 * view above that column.
 */
export type PaneVariant = 'root' | 'branch' | 'aside';

interface PaneProps {
  nodeId: string;
  variant: PaneVariant;
  style?: CSSProperties;
  /** Controls the column adds to the header, shown just after the title. */
  headExtra?: ReactNode;
}

export function Pane({ nodeId, variant, style, headExtra }: PaneProps) {
  const ws = useWorkspace();
  const live = useLive();
  const scroller = useRef<HTMLDivElement>(null);
  const node = ws.idx.byId.get(nodeId)!;
  const messages = ws.idx.messagesOf.get(nodeId) ?? [];
  const kids = ws.idx.childrenOf.get(nodeId) ?? [];
  const hiddenKids = ws.idx.hiddenOf.get(nodeId) ?? [];
  const depth = pathFrom(ws.idx, ws.session.rootNodeId, nodeId).length - 1;
  const isSessionRoot = nodeId === ws.session.rootNodeId;
  const isBranch = variant === 'branch' || variant === 'aside';
  const onTrail = ws.trail.some((n) => n.id === nodeId);
  // The branch of this pane that the next column continues with.
  const chosenChild = onTrail ? ws.levels.find((l) => l.parent.id === nodeId)?.selected?.id ?? null : null;
  const pinned = ws.view.pinned.includes(nodeId);
  const locked = ws.view.locked.includes(nodeId);
  const siblings = node.parentId ? ws.idx.childrenOf.get(node.parentId) ?? [] : [];
  const pinFull = !pinned && siblings.filter((n) => ws.view.pinned.includes(n.id)).length >= MAX_PINNED;
  const home = isSessionRoot && !ws.session.originDismissed ? ws.home : undefined;

  const [detached, setDetached] = useState<{ id: string; x: number; y: number } | null>(null);
  // The menu for a link to a paper: where it points, and the link's place in its message.
  const [paper, setPaper] = useState<{ url: string; pdfUrl: string; messageId: string; start: number; end: number; quote: string; x: number; y: number } | null>(null);
  // The menu of a plain highlight, and a branch's colour menu (opened from its header).
  const [marked, setMarked] = useState<{ id: string; x: number; y: number; hover?: boolean } | null>(null);
  const hoverTimer = useRef(0);
  // The menu follows the pointer onto a highlight after a moment, and leaves a moment after the pointer does.
  const hoverHighlight = (id: string | null, rect?: DOMRect) => {
    clearTimeout(hoverTimer.current);
    hoverTimer.current = window.setTimeout(() => {
      if (id && rect) setMarked((cur) => (cur && !cur.hover ? cur : { id, ...at(rect, 70), hover: true }));
      else setMarked((cur) => (cur?.hover ? null : cur));
    }, id ? 250 : 350);
  };
  useEffect(() => () => clearTimeout(hoverTimer.current), []);
  const highlights = ws.idx.highlightsOf.get(nodeId) ?? [];
  const markedHighlight = marked && highlights.find((h) => h.id === marked.id || marked.id.endsWith(`~${h.id}`));
  // The conversation a passage was sent to, while that conversation is still there.
  const sentTo = (h: { to?: string }) => {
    const there = h.to ? ws.idx.byId.get(h.to) : undefined;
    return there && !there.deleted && !there.hidden ? there : undefined;
  };
  // The same menu serves the passage of a note or conversation, where the X deletes the whole branch.
  const markedBranch = marked && kids.find((k) => k.id === marked.id);
  // Which branch is waiting for a yes or no before it is deleted: one under the pointer, or this panel's own.
  const [doomed, setDoomed] = useState<string | null>(null);
  /** What deleting a branch would take with it, to decide whether to ask first and what to say. */
  const weigh = (id: string) => {
    let branches = 0;
    let messages = 0;
    for (const stack = [id]; stack.length; ) {
      const cur = stack.pop()!;
      messages += (ws.idx.messagesOf.get(cur) ?? []).length;
      for (const k of [...(ws.idx.childrenOf.get(cur) ?? []), ...(ws.idx.hiddenOf.get(cur) ?? [])]) {
        branches++;
        stack.push(k.id);
      }
    }
    const written = !!ws.idx.byId.get(id)?.note?.trim();
    return { branches, messages, empty: branches === 0 && messages === 0 && !written };
  };
  const describe = (id: string) => {
    const { branches, messages } = weigh(id);
    const parts = [messages && `${messages} ${messages === 1 ? 'message' : 'messages'}`, branches && `${branches} ${branches === 1 ? 'branch' : 'branches'} under it`].filter(Boolean);
    return parts.length ? `Delete it with ${parts.join(' and ')}?` : 'Delete this note?';
  };
  /** Deletes at once when there is nothing to lose; otherwise asks first. */
  const askDelete = (id: string) => {
    if (weigh(id).empty) {
      setMarked(null);
      void ws.remove(id);
    } else setDoomed(id);
  };
  const isNote = node.note !== undefined;
  // A conversation can be shrunk to a few lines, like a note, and expanded again.
  const isChat = !isNote && !node.doc && !node.web && !node.code;
  // A terminal panel is a full terminal unless switched to the saved, one-command-at-a-time kind.
  const isTerminal = node.terminal !== undefined;
  const [logMode, setLogMode] = useState(false);
  const liveShell = isTerminal && !logMode;
  // In the desktop app a web page is shown in a real browser.
  const liveWeb = !!node.web && isDesktop;
  const mini = isChat && isBranch && ws.view.minimized.includes(nodeId);
  // A note opens ready to type in only where it was just created. Another tab
  // or device also sees the new, still empty note, and must not open an editor
  // of its own that could later save its blank text over the real one.
  const [editingNote, setEditingNote] = useState(() => freshNotes.has(nodeId));
  const [draft, setDraft] = useState(node.note ?? '');
  // The text the editor started from. Only a change made in this editor is saved.
  const opened = useRef(node.note ?? '');
  const startNote = () => {
    opened.current = node.note ?? '';
    setDraft(opened.current);
    setEditingNote(true);
  };
  const finishNote = () => {
    freshNotes.delete(nodeId);
    if (draft !== opened.current) void ws.setNote(nodeId, draft);
    setEditingNote(false);
  };
  // How far a PDF is magnified beyond fitting the panel's width, remembered per PDF.
  const zoomKey = `rt.zoom.${nodeId}`;
  const [zoom, setZoomState] = useState(() => Number(localStorage.getItem(zoomKey)) || 1);
  const setZoom = (z: number) => {
    const next = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, z));
    setZoomState(next);
    try {
      localStorage.setItem(zoomKey, String(next));
    } catch {
      // The zoom then lasts for this tab only.
    }
  };
  // Search within a PDF. The find shortcut opens it while the pointer or the
  // keyboard focus is in this panel; elsewhere the browser's own find is left alone.
  const [finding, setFinding] = useState(false);
  const [findSlot, setFindSlot] = useState<HTMLElement | null>(null);
  const hovering = useRef(false);
  const section = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!node.doc) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== 'f' || !(e.metaKey || e.ctrlKey) || e.altKey) return;
      if (!hovering.current && !section.current?.contains(document.activeElement)) return;
      e.preventDefault();
      setFinding(true);
      section.current?.querySelector<HTMLInputElement>('.find-bar input')?.select();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [node.doc]);

  // A menu called for with the pointer on the passage goes where the pointer is; otherwise under the passage.
  const at = (r: DOMRect, lift = 60) => {
    const p = pointerSpot();
    const on = p && p.x >= r.left - 4 && p.x <= r.right + 4 && p.y >= r.top - 4 && p.y <= r.bottom + 4 ? p : null;
    return {
      x: Math.min(Math.max(on ? on.x : r.left + r.width / 2, 170), window.innerWidth - 170),
      y: Math.min(on ? on.y + 12 : r.bottom + 8, window.innerHeight - lift),
    };
  };
  /** The marks to draw in one stretch of text: plain highlights, then the passages of branches. */
  const marksIn = (key: string) => [
    ...highlights
      .filter((h) => highlightKey(h) === key && !sentTo(h))
      .map((h) => ({ id: h.id, start: h.start, end: h.end, quote: h.quote, active: false, color: h.color })),
    // A passage sent to a conversation already open is shown as a branch's passage is, and leads
    // there. Its mark is named after the conversation and the passage both, since one conversation
    // can have many such passages: "conversation~passage".
    ...highlights
      .filter((h) => highlightKey(h) === key && sentTo(h))
      .map((h) => ({
        id: `${h.to}~${h.id}`,
        start: h.start,
        end: h.end,
        quote: h.quote,
        active: ws.trail.some((n) => n.id === h.to),
        tint: h.color,
        kind: 'ask' as const,
        hint: `Sent to “${sentTo(h)!.title || 'the conversation'}”: open it`,
      })),
    ...kids
      .filter((k) => k.anchor?.messageId === key)
      .map((k) => ({
        id: k.id,
        start: k.anchor!.start,
        end: k.anchor!.end,
        quote: k.anchor!.quote,
        active: k.id === chosenChild,
        tint: k.anchor!.color,
        kind: k.note !== undefined ? ('note' as const) : k.doc ? undefined : ('ask' as const),
        hint: k.note !== undefined ? `Note: ${k.note.trim() || '(empty)'}` : k.doc ? 'Open this paper' : 'Open this conversation',
      })),
    ...hiddenKids
      .filter((k) => k.anchor?.messageId === key)
      .map((k) => ({ id: k.id, start: k.anchor!.start, end: k.anchor!.end, quote: k.anchor!.quote, active: false, hidden: true })),
  ];
  const detachedSession = detached && ws.sessions.find((s) => !s.deleted && s.rootNodeId === detached.id);
  useEffect(() => {
    if (!detached && !paper && !marked) return;
    const close = () => {
      setDetached(null);
      setPaper(null);
      setMarked(null);
      setDoomed(null);
    };
    const dismiss = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !(e.target as Element).closest('.popover')) close();
    };
    document.addEventListener('pointerdown', dismiss);
    document.addEventListener('keydown', dismiss);
    // A press inside a web page never reaches this document: the page says so itself.
    document.addEventListener('rt-activate', close);
    return () => {
      document.removeEventListener('pointerdown', dismiss);
      document.removeEventListener('keydown', dismiss);
      document.removeEventListener('rt-activate', close);
    };
  }, [detached, paper, marked]);

  const openMark = (markId: string, rect: DOMRect) => {
    // A passage sent to a conversation is named "conversation~passage": it opens the conversation.
    const childId = markId.split('~')[0];
    if (!ws.idx.byId.get(childId)?.hidden) return ws.select(childId, markId === childId ? undefined : { focus: true });
    setDetached({ id: childId, ...at(rect) });
  };
  const openHighlight = (id: string, rect: DOMRect) => setMarked({ id, ...at(rect, 110) });

  const lastId = messages[messages.length - 1]?.id;
  const liveLength = lastId ? live.get(lastId)?.text.length : undefined;
  useEffect(() => {
    const el = scroller.current;
    // A chat follows its newest message; a PDF opens at its first page.
    if (el && !node.doc && !node.web) el.scrollTop = el.scrollHeight;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [messages.length, liveLength]);

  // When the reader picks one of this panel's branches, bring its passage
  // into view. Only a deliberate pick does this, and only a fresh one: a panel
  // that is drawn again later must not jump back to an old pick.
  // Declared after the scroll-to-bottom effect so that it wins when both run.
  // In a PDF the passage may be on a page whose text has not been drawn yet:
  // go to that page first, then to the passage once it exists.
  const pickedChild = ws.picked && Date.now() - ws.picked.at < 2000 && kids.some((k) => k.id === ws.picked!.id) ? ws.picked.id : null;
  useEffect(() => {
    const el = scroller.current;
    const chosenChild = pickedChild;
    if (!el || !chosenChild || locked) return;
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const page = pageOf(ws.idx.byId.get(chosenChild)?.anchor?.messageId ?? '');
    let timer = 0;
    let tries = 0;
    const go = () => {
      const mark = el.querySelector<HTMLElement>(`mark[data-child="${chosenChild}"]`);
      const box = el.getBoundingClientRect();
      if (mark) {
        const at = mark.getBoundingClientRect();
        // Already on screen: leave the reader where they are.
        if (at.top >= box.top + 8 && at.bottom <= box.bottom - 8) return;
        // One move. In a PDF it is an instant jump: gliding past whole pages is hard on the eyes.
        el.scrollTo({ top: el.scrollTop + at.top - box.top - el.clientHeight / 3, behavior: node.doc || calm ? 'auto' : 'smooth' });
        return;
      }
      const sheet = page ? el.querySelectorAll<HTMLElement>('.pdf-page')[page - 1] : undefined;
      // Go to the page only if none of it is on screen yet.
      const away = sheet && (sheet.getBoundingClientRect().bottom < box.top || sheet.getBoundingClientRect().top > box.bottom);
      if (sheet && away && tries === 0) el.scrollTo({ top: el.scrollTop + sheet.getBoundingClientRect().top - box.top, behavior: 'auto' });
      if (tries++ < 25) timer = window.setTimeout(go, 200);
    };
    go();
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ws.picked?.n]);

  // Put the cursor in a note that is being written. A new note's column can
  // still be sliding into view, and a field that is not yet shown cannot take
  // (or keep) the cursor, so wait until it is.
  const noteInput = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (!editingNote) return;
    let frame = 0;
    let tries = 0;
    const attempt = () => {
      const input = noteInput.current;
      if (!input) return;
      if (input.closest<HTMLElement>('.cell')?.style.visibility === 'hidden' && tries++ < 180) {
        frame = requestAnimationFrame(attempt);
        return;
      }
      input.focus({ preventScroll: true });
      input.setSelectionRange(input.value.length, input.value.length);
    };
    frame = requestAnimationFrame(attempt);
    return () => cancelAnimationFrame(frame);
  }, [editingNote]);

  // Menus that float over the text are drawn outside the panel. Inside it they
  // would be placed relative to the panel and cut off at its edges.
  const float = (menu: ReactNode) => createPortal(menu, document.body);
  // The menu of panels that can be opened as a branch of this one, and where on screen it is shown.
  const [adding, setAdding] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    if (!adding) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === 'Escape' : !(e.target as Element | null)?.closest?.('.add-menu, .pane-actions')) setAdding(null);
    };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', close);
    return () => {
      window.removeEventListener('mousedown', close);
      window.removeEventListener('keydown', close);
    };
  }, [adding]);
  const open = (fields: Parameters<typeof ws.attach>[1]) => {
    setAdding(null);
    void ws.attach(nodeId, fields);
  };
  const agent = webAgent();
  // An agent opened beside a panel is handed what the panel shows, or is about: the paper or page,
  // and the discussion on the way down to it. Nothing is sent: the files wait in its box, with a
  // line saying what they are, for the reader's question.
  // With a request (one of the ready ones in the menu), that is sent at once along with the files.
  const openAgent = async (a: { name: string; url: string }, request?: string) => {
    setAdding(null);
    const { files, attached } = await readingFiles(ws.idx.byId, nodeId);
    const id = await ws.attach(nodeId, { title: a.name, web: { url: a.url } });
    if (request) startWith(id, `${attached}${request}`, files);
    else if (files.length) startWith(id, attached, files, false);
  };
  // What this panel holds to read, in a word, for the ready requests: three depths of the same question.
  const readingAs = node.doc ? 'paper' : node.web && !AGENT_SITE.test(node.web.url) ? 'page' : '';
  const requests: [string, string][] = readingAs
    ? [
        ['Summarize', `Summarize this ${readingAs}.`],
        ['Explain in detail', `Explain this ${readingAs} in detail.`],
        ['Explain so I can reimplement it', `Explain this ${readingAs} in enough detail that I could reimplement it myself.`],
      ]
    : [];
  const [barSlot, setBarSlot] = useState<HTMLDivElement | null>(null);
  // A link that asked for a new tab: the page, or the paper, opens beside this panel as its branch.
  const openLink = (url: string, isPdf = false) => {
    const pdf = pdfUrlOf(url) ?? (isPdf || /\.pdf($|[?#])/i.test(url) ? url : null);
    // A paper already open beside this panel is shown again, not opened twice.
    const there = pdf ? kids.find((k) => k.doc?.url === pdf) : undefined;
    if (there) return ws.select(there.id, { focus: true });
    void ws.attach(nodeId, pdf ? { title: pdf, doc: { fingerprint: '', title: pdf, url: pdf, pages: 0 } } : { title: 'Web page', web: { url } });
  };
  // A web panel whose page is a PDF: the paper opens beside it in the reader, or, when the panel
  // has shown nothing else, the panel becomes the reader.
  const openPdf = (url: string, here: boolean) => {
    if (!here) return openLink(url, true);
    const { web: _web, ...rest } = node;
    // Named after its page until now, the panel is named after the paper once that has loaded; so is its session.
    const named = !node.title || node.title === 'Web page' || node.title === node.web?.title || node.title === node.web?.url;
    void putNode({ ...rest, title: named ? url : node.title, doc: { fingerprint: '', title: url, url, pages: 0 } });
    if (named && isSessionRoot && (ws.session.title === node.title || ws.session.title === 'Web page')) void putSession({ ...ws.session, title: url });
  };

  const confirmingHere = doomed === node.id && !marked;

  const label = isBranch ? `Branch, depth ${depth}` : 'Root';

  return (
    <section
      className={`pane ${variant}${onTrail ? ' selected' : ''}${isNote || mini ? ' note' : ''}`}
      aria-label={`${label}: ${node.title}`}
      data-pane-id={nodeId}
      style={style}
      ref={section}
      onMouseEnter={() => { hovering.current = true; }}
      onMouseLeave={() => { hovering.current = false; }}
    >
      <header
        className={confirmingHere ? 'pane-head confirming' : 'pane-head'}
        // A right-click on a panel's header offers what can be opened beside it; so does its + button.
        onContextMenu={(e) => {
          e.preventDefault();
          setAdding({ x: Math.min(e.clientX, window.innerWidth - 240), y: Math.min(e.clientY, window.innerHeight - 380) });
        }}
      >
        {isBranch ? (
          <div className="pane-name">
            <span className="depth">{depth}</span>
            <span className="text">“{node.title}”</span>
          </div>
        ) : (
          <div className="pane-name">
            <span className="text">{ws.session.title}</span>
          </div>
        )}
        {/* A web panel's address bar sits here, in place of the title, which the page shows itself. */}
        {liveWeb && <div className="head-slot" ref={setBarSlot} />}
        <div className="pane-actions">
          <IconButton
            icon="plus"
            pressed={!!adding}
            label="Open a new panel beside this one, as its branch (or right-click the header)"
            onClick={() => {
              // Shown under the button, which has just been given the focus by the press.
              const at = (document.activeElement as HTMLElement | null)?.getBoundingClientRect();
              setAdding(adding || !at ? null : { x: Math.min(at.left, window.innerWidth - 240), y: Math.min(at.bottom + 4, window.innerHeight - 380) });
            }}
          />
          {node.doc && (
            <IconButton icon="search" pressed={finding} label="Find in this PDF (Ctrl+F or ⌘F with the pointer over it)" onClick={() => setFinding(!finding)} />
          )}
          {node.doc && <PageJump scroller={scroller} pages={node.doc.pages} />}
          {isDesktop && node.doc?.url && /^https?:/.test(node.doc.url) && (
            <IconButton icon="drop" label="Save this paper to Raindrop" onClick={() => saveToRaindrop(node.doc!.url!, node.doc!.title || node.title)} />
          )}
          {node.doc && (
            <span className="zoom" role="group" aria-label="Zoom">
              <button className="icon-btn" aria-label="Zoom out" title="Zoom out" onClick={() => setZoom(zoom - 0.25)}>−</button>
              <button className="zoom-level" title="Back to fitting the panel's width" onClick={() => setZoom(1)}>
                {Math.round(zoom * 100)}%
              </button>
              <button className="icon-btn" aria-label="Zoom in" title="Zoom in" onClick={() => setZoom(zoom + 0.25)}>+</button>
            </span>
          )}
          {isNote && !editingNote && (
            <button className="btn small" onClick={startNote}>Edit</button>
          )}
          {headExtra}
          {isBranch && node.anchor && !node.doc && (
            <span className="swatches tiny" role="group" aria-label="Colour of this branch's passage">
              {HIGHLIGHT_COLORS.map((c) => (
                <button
                  key={c.value}
                  className="swatch"
                  style={{ background: c.value }}
                  aria-label={c.name}
                  aria-pressed={node.anchor!.color === c.value}
                  title={`${c.name} highlight`}
                  onClick={() => void ws.setColor(node.id, c.value)}
                />
              ))}
            </span>
          )}
          {isBranch && (
            <IconButton
              icon="pin"
              pressed={pinned}
              disabled={pinFull}
              label={
                pinned ? 'Unpin: return this branch to the ones you scroll through'
                : pinFull ? `${MAX_PINNED} branches are already pinned at this level`
                : 'Pin: keep this branch in view while you scroll through the others'
              }
              onClick={() => ws.togglePin(node.id)}
            />
          )}
          {!isSessionRoot && (
            <IconButton
              icon="popout"
              label="Move this branch out to its own session. It can be put back from there"
              onClick={() => void ws.makeRoot(node.id)}
            />
          )}
          {isBranch && kids.length > 0 && (
            <button
              className="btn subtree"
              aria-expanded={ws.view.expanded.includes(nodeId)}
              title={
                ws.view.expanded.includes(nodeId)
                  ? 'Close the column of its branches'
                  : `Open its ${kids.length === 1 ? 'branch' : `${kids.length} branches`} in the next column`
              }
              onClick={() => ws.toggleExpanded(node.id)}
            >
              {kids.length}
              <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d={ws.view.expanded.includes(nodeId) ? 'M7 2.5L3.5 6 7 9.5M10 2.5L6.5 6 10 9.5' : 'M2 2.5L5.5 6 2 9.5M5 2.5L8.5 6 5 9.5'} />
              </svg>
            </button>
          )}
          {isChat && isBranch && (
            <IconButton
              icon={mini ? 'maximize' : 'minimize'}
              label={mini ? 'Expand this conversation' : 'Minimize this conversation to a few lines'}
              onClick={() => ws.toggleMinimized(node.id)}
            />
          )}
          {isBranch && <IconButton icon="close" label="Delete this branch and everything under it" onClick={() => askDelete(node.id)} />}
        </div>
        {/* The question takes the whole header, so that both answers are always in reach in a narrow panel. */}
        {confirmingHere && (
          <div className="confirm-row" role="alertdialog" aria-label="Confirm deleting this branch">
            <span>{describe(node.id)}</span>
            <button className="btn danger" onClick={() => void ws.remove(node.id)}>Delete</button>
            <button className="btn" onClick={() => setDoomed(null)}>Keep</button>
          </div>
        )}
      </header>

      {adding &&
        float(
          <div className="add-menu" role="menu" aria-label="Open beside this panel" style={{ left: adding.x, top: adding.y }}>
            {isDesktop && agent in WEB_AGENTS && requests.length > 0 && (
              <>
                <div className="add-menu-title">Ask {WEB_AGENTS[agent].name} about this {readingAs}</div>
                {requests.map(([label, request], i) => (
                  <button key={label} role="menuitem" autoFocus={i === 0} title={`Opens ${WEB_AGENTS[agent].name} beside this, gives it the ${readingAs}, and asks: “${request}”`} onClick={() => void openAgent(WEB_AGENTS[agent], request)}>
                    {label}
                  </button>
                ))}
                <div className="add-menu-rule" />
              </>
            )}
            <div className="add-menu-title">Open beside this, as its branch</div>
            <button role="menuitem" autoFocus={!requests.length} onClick={() => open({ title: 'New conversation' })}>Conversation</button>
            {isDesktop &&
              Object.entries(WEB_AGENTS).map(([id, a]) => (
                <button key={id} role="menuitem" onClick={() => void openAgent(a)}>
                  {a.name}{id === agent ? ' (your Ask AI agent)' : ''}
                </button>
              ))}
            {(hasFolder() || isDesktop) && <button role="menuitem" onClick={() => open({ title: 'Web page', web: { url: '' } })}>Web page</button>}
          </div>,
        )}
      {node.doc && <div className="find-slot" ref={setFindSlot} />}
      <div className={`pane-body${liveShell || node.code || liveWeb ? ' with-shell' : ''}`}>
      {liveWeb && <LiveWeb key={node.id} node={node} marks={marksIn(WEB_KEY)} onOpen={openMark} onHighlight={openHighlight} barSlot={barSlot} onLink={openLink} onPdf={openPdf} />}
      {liveShell && <LiveTerminal node={node} />}
      {node.code && (node.parentId ? <CodeView node={node} marksIn={marksIn} onOpen={openMark} onHighlight={openHighlight} onHover={hoverHighlight} /> : <CodeFolder node={node} />)}
      <div className="pane-scroll" ref={scroller}>
        {home && node.parentId && (
          <div className="origin">
            <span>This branch was moved out of “{home.title}”.</span>
            <span className="origin-actions">
              <button className="btn primary" onClick={() => void ws.undoSplit()}>Put it back</button>
              <button className="btn" onClick={() => ws.openSession(home.id, node.parentId!)}>Go to that session</button>
              <IconButton icon="close" label="Remove this notice for good. The session stays as it is." onClick={() => void putSession({ ...ws.session, originDismissed: true })} />
            </span>
          </div>
        )}
        {node.anchor && !isNote && !mini && (
          <blockquote className="anchor" style={node.anchor.color ? { background: `${node.anchor.color}55` } : undefined}>
            “{node.anchor.quote}”
          </blockquote>
        )}

        {node.doc && <PdfView
            node={node}
            zoom={zoom}
            onZoom={setZoom}
            onOpen={openMark}
            onHighlight={openHighlight}
            onHover={hoverHighlight}
            marksIn={marksIn}
            onLink={openLink}
            finding={finding}
            findSlot={findSlot}
            onFinding={setFinding}
          />}

        {isNote &&
          (editingNote ? (
            <textarea
              className="note-edit"
              ref={noteInput}
              aria-label="Note"
              rows={Math.min(12, Math.max(2, draft.split('\n').length + 1))}
              placeholder="Write a note, then press Enter. Shift+Enter for a new line. Math goes between dollar signs."
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={finishNote}
              onKeyDown={(e) => {
                // Enter finishes the note; with Shift or Alt it is a line break.
                if (e.key === 'Enter' && e.altKey) {
                  e.preventDefault();
                  const el = e.currentTarget;
                  const next = `${draft.slice(0, el.selectionStart)}\n${draft.slice(el.selectionEnd)}`;
                  const caret = el.selectionStart + 1;
                  setDraft(next);
                  requestAnimationFrame(() => el.setSelectionRange(caret, caret));
                } else if ((e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) || e.key === 'Escape') {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
            />
          ) : node.note?.trim() ? (
            <div className="msg assistant note-text">
              <MessageBody
                nodeId={nodeId}
                messageId={NOTE_KEY}
                role="assistant"
                content={node.note}
                streaming={false}
                marks={marksIn(NOTE_KEY)}
                onOpen={openMark}
                onHighlight={openHighlight}
                onHover={hoverHighlight}
              />
            </div>
          ) : (
            <button className="note-empty" onClick={startNote}>Write a note</button>
          ))}

        {mini && (
          <button className="mini-chat" title="Expand this conversation" onClick={() => ws.toggleMinimized(node.id)}>
            <strong>{messages.find((m) => m.role === 'user')?.content ?? 'No question yet'}</strong>
            {messages.some((m) => m.role === 'assistant') && <span>{summarize(messages)}</span>}
          </button>
        )}

        {node.web && !liveWeb && <WebView node={node} marks={marksIn(WEB_KEY)} onOpen={openMark} onHighlight={openHighlight} onHover={hoverHighlight} />}

        {!node.doc && !node.web && !isNote && !mini && messages.length === 0 && (
          <p className="hint">
            {node.terminal !== undefined
              ? 'Type a command to run it in the project folder on this computer. Select any output to ask about it in a branch.'
              : node.parentId && !node.anchor
                ? 'Ask anything. This conversation is a branch of the panel it was opened from, and knows what is in it.'
                : node.parentId
                  ? 'Ask about the selected passage.'
                : 'Ask a question to start. Then select any text in a reply to open a branch on it.'}
          </p>
        )}

        {!mini && messages.map((m) => {
          const streaming = live.has(m.id);
          const content = live.get(m.id)?.text ?? m.content;
          const anchored = kids.filter((k) => k.anchor?.messageId === m.id);
          return (
            <div key={m.id} className={`msg ${m.role}`}>
              {m.role === 'assistant' && <div className="who">{m.model?.model ?? 'Assistant'}</div>}
              <MessageBody
                nodeId={nodeId}
                messageId={m.id}
                role={m.role}
                content={content}
                streaming={streaming}
                marks={marksIn(m.id)}
                onHighlight={openHighlight}
                onHover={hoverHighlight}
                onOpen={openMark}
                onLink={(url, link) => {
                  const pdfUrl = pdfUrlOf(url);
                  const body = link.closest('.body');
                  if (!pdfUrl || !body || streaming) return false;
                  const before = document.createRange();
                  before.selectNodeContents(body);
                  before.setEndBefore(link);
                  const start = before.toString().length;
                  const quote = link.textContent ?? '';
                  setPaper({ url, pdfUrl, messageId: m.id, start, end: start + quote.length, quote, ...at(link.getBoundingClientRect()) });
                  return true;
                }}
              />
              {streaming && (live.get(m.id)?.status || !content) && <div className="hint" role="status">{live.get(m.id)?.status ?? 'Waiting for the model…'}</div>}
              {m.error && <div className="error" role="alert">{m.error}</div>}
              {/* Off the chosen line, the next column is not this pane's, so list its branches here. */}
              {!onTrail &&
                anchored.map((k) => {
                  const km = ws.idx.messagesOf.get(k.id) ?? [];
                  return (
                    <button key={k.id} className="chip" onClick={() => ws.select(k.id)}>
                      <strong>“{k.title}”</strong> · {kindLabel(ws.idx, k)}
                      <span>{preview(ws.idx, k)}</span>
                    </button>
                  );
                })}
            </div>
          );
        })}
      </div>
      {/* Tucked in the corner and dimmed until the pointer reaches it; stronger while locked. */}
      {kids.length > 0 && (
        <span className={locked ? 'lock-corner on' : 'lock-corner'}>
          <IconButton
            icon="lock"
            pressed={locked}
            label={
              locked
                ? 'Scroll is locked here. Select to follow the highlight of the selected branch again'
                : 'Lock scroll: stop this panel jumping to the highlight when one of its branches is selected'
            }
            onClick={() => ws.toggleLock(node.id)}
          />
        </span>
      )}
      </div>

      {detached && float(
        <div className="popover" style={{ left: detached.x, top: detached.y }}>
          <button
            className="btn primary"
            onClick={() => {
              setDetached(null);
              void ws.restore(detached.id);
            }}
          >
            Highlight again and show its branches
          </button>
          {detachedSession && (
            <button
              className="btn"
              onClick={() => {
                setDetached(null);
                ws.openSession(detachedSession.id);
              }}
            >
              Open its session
            </button>
          )}
        </div>
      )}

      {marked && markedBranch && float(
        <div
          className="popover select"
          style={{ left: marked.x, top: marked.y }}
          onMouseEnter={() => clearTimeout(hoverTimer.current)}
          onMouseLeave={() => doomed !== markedBranch.id && hoverHighlight(null)}
        >
          {doomed === markedBranch.id ? (
            <span className="confirm">
              {describe(markedBranch.id)}
              <button
                className="link danger"
                onClick={() => {
                  setMarked(null);
                  setDoomed(null);
                  void ws.remove(markedBranch.id);
                }}
              >
                Delete
              </button>
              <button className="link" onClick={() => setDoomed(null)}>Keep</button>
            </span>
          ) : (
            <div className="swatches" role="group" aria-label="Colour">
              {HIGHLIGHT_COLORS.map((c) =>
                // A branch made before colours has none: its first dot stands in as the one to X out.
                (markedBranch.anchor?.color ?? HIGHLIGHT_COLORS[0].value) === c.value ? (
                  <button
                    key={c.value}
                    className="swatch remove"
                    style={{ background: c.value }}
                    aria-label={markedBranch.note !== undefined ? 'Delete this note' : 'Delete this conversation'}
                    title={markedBranch.note !== undefined ? 'Delete this note' : 'Delete this conversation'}
                    onClick={() => askDelete(markedBranch.id)}
                  >
                    <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                      <path d="M2 2l6 6M8 2l-6 6" />
                    </svg>
                  </button>
                ) : (
                  <button
                    key={c.value}
                    className="swatch"
                    style={{ background: c.value }}
                    aria-label={`Change to ${c.name.toLowerCase()}`}
                    title={`Change to ${c.name.toLowerCase()}`}
                    onClick={() => {
                      setMarked(null);
                      void ws.setColor(markedBranch.id, c.value);
                    }}
                  />
                ),
              )}
            </div>
          )}
        </div>
      )}

      {marked && markedHighlight && float(
        <div
          className="popover select"
          style={{ left: marked.x, top: marked.y }}
          onMouseEnter={() => clearTimeout(hoverTimer.current)}
          onMouseLeave={() => hoverHighlight(null)}
        >
          <div className="swatches" role="group" aria-label="Highlight colour">
            {HIGHLIGHT_COLORS.map((c) =>
              markedHighlight.color === c.value ? (
                <button
                  key={c.value}
                  className="swatch remove"
                  style={{ background: c.value }}
                  aria-label="Remove this highlight"
                  title="Remove this highlight"
                  onClick={() => {
                    setMarked(null);
                    void ws.updateHighlight(markedHighlight.id, { deleted: true });
                  }}
                >
                  <svg aria-hidden="true" width="10" height="10" viewBox="0 0 10 10" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                    <path d="M2 2l6 6M8 2l-6 6" />
                  </svg>
                </button>
              ) : (
                <button
                  key={c.value}
                  className="swatch"
                  style={{ background: c.value }}
                  aria-label={`Change to ${c.name.toLowerCase()}`}
                  title={`Change to ${c.name.toLowerCase()}`}
                  onClick={() => {
                    setMarked(null);
                    void ws.updateHighlight(markedHighlight.id, { color: c.value });
                  }}
                />
              ),
            )}
          </div>
          {/* A highlight can grow into a note or a question; the branch takes over its passage and colour. */}
          {(['Note', 'Ask AI'] as const).map((kind) => (
            <button
              key={kind}
              className={kind === 'Ask AI' ? 'btn primary' : 'btn'}
              onClick={() => {
                const h = markedHighlight;
                setMarked(null);
                void ws.updateHighlight(h.id, { deleted: true });
                void ws.branch(nodeId, highlightKey(h), h.start, h.end, h.quote, { color: h.color, note: kind === 'Note' });
              }}
            >
              {kind}
            </button>
          ))}
        </div>
      )}

      {paper && float(
        <div className="popover" style={{ left: paper.x, top: paper.y }}>
          <button
            className="btn primary"
            onClick={() => {
              setPaper(null);
              const doc = { fingerprint: '', title: paper.quote || paper.pdfUrl, url: paper.pdfUrl, pages: 0 };
              void ws.branch(nodeId, paper.messageId, paper.start, paper.end, paper.quote, { doc });
            }}
          >
            Open as a branch
          </button>
          <a className="btn" href={paper.url} target="_blank" rel="noopener noreferrer" onClick={() => setPaper(null)}>
            Open in a new tab
          </a>
        </div>
      )}

      {isTerminal && (
        <div className="shell-switch">
          <button className="link" onClick={() => setLogMode(!logMode)}>
            {logMode ? 'Switch to the full terminal' : 'Switch to saved commands (one at a time, output kept with the session)'}
          </button>
        </div>
      )}
      {isChat && !mini && !liveShell && <Composer node={node} autoFocus={ws.focus?.id === node.id && messages.length === 0} />}
    </section>
  );
}

/**
 * Which page of a PDF is being read, of how many, in the panel's header. Typing a number there and
 * pressing Enter goes to that page. The page being read is the one across the upper third of the panel.
 */
function PageJump({ scroller, pages }: { scroller: React.RefObject<HTMLDivElement | null>; pages: number }) {
  const [page, setPage] = useState(1);
  const [typed, setTyped] = useState<string | null>(null);
  const [count, setCount] = useState(pages);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    let frame = 0;
    const read = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const all = el.querySelectorAll('.pdf-page');
        if (!all.length) return;
        setCount(all.length);
        const box = el.getBoundingClientRect();
        const line = box.top + box.height / 3;
        let at = 1;
        for (let i = 0; i < all.length; i++) {
          if (all[i].getBoundingClientRect().top <= line) at = i + 1;
          else break;
        }
        setPage(at);
      });
    };
    read();
    el.addEventListener('scroll', read, { passive: true });
    // The pages arrive, and change size with the zoom, after the panel is there.
    const seen = new MutationObserver(read);
    seen.observe(el, { childList: true, subtree: true });
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener('scroll', read);
      seen.disconnect();
    };
  }, [scroller]);
  const go = (n: number) => {
    const el = scroller.current;
    const to = el?.querySelectorAll('.pdf-page')[Math.min(Math.max(1, n), count) - 1];
    if (el && to)
      leap(el, () => {
        el.scrollTop += to.getBoundingClientRect().top - el.getBoundingClientRect().top - 4;
      });
  };
  // Back to where the panel was before a link was followed or a page number typed, and forward again.
  const [, redraw] = useState(0);
  useEffect(() => watchJumps(() => redraw((n) => n + 1)), []);
  const el = scroller.current;
  return (
    <form
      className="page-jump"
      title="The page being read, of how many. Type a page number and press Enter to go to it."
      onSubmit={(e) => {
        e.preventDefault();
        const n = parseInt(typed ?? '', 10);
        if (n) go(n);
        setTyped(null);
        (document.activeElement as HTMLElement | null)?.blur();
      }}
    >
      <input
        aria-label={`Page, of ${count}: type a number and press Enter to go to it`}
        inputMode="numeric"
        value={typed ?? String(page)}
        style={{ width: `${Math.max(2, String(count).length) + 1}ch` }}
        onFocus={(e) => {
          setTyped(String(page));
          e.target.select();
        }}
        onChange={(e) => setTyped(e.target.value.replace(/\D/g, ''))}
        onBlur={() => setTyped(null)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') (e.target as HTMLElement).blur();
        }}
      />
      <span>/ {count}</span>
      {(canStep(el, 'back') || canStep(el, 'forward')) && (
        <>
          <button type="button" className="icon-btn" disabled={!canStep(el, 'back')} aria-label="Back to where you were in this PDF" title="Back to where you were in this PDF" onClick={() => el && step(el, 'back')}>‹</button>
          <button type="button" className="icon-btn" disabled={!canStep(el, 'forward')} aria-label="Forward again in this PDF" title="Forward again in this PDF" onClick={() => el && step(el, 'forward')}>›</button>
        </>
      )}
    </form>
  );
}
