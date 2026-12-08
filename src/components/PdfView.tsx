import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { db } from '../db';
import { docRefOf, fetchPdf, openPdf, pdfjs, storeFile, type PdfDocument } from '../pdf';
import { findAll, locate } from '../text';
import { pageKey, type TreeNode } from '../types';
import { useWorkspace } from '../workspace';
import { hoverProps, wrapRange, type Mark } from './MessageBody';
import { leap } from '../pdfJumps';

/** A link drawn into a page: where it is, as shares of the page, and where it leads. */
export interface PageLink {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** Another place in the same PDF: a named place, or the place itself as the PDF records it. */
  dest?: string | unknown[];
  url?: string;
}

/** The page (counted from 1) a link inside the PDF leads to, and the point on it, in the page's own units from its top left. */
async function placeOf(pdf: PdfDocument, dest: string | unknown[]): Promise<{ page: number; x: number; y: number } | null> {
  const found = typeof dest === 'string' ? await pdf.getDestination(dest) : dest;
  if (!Array.isArray(found) || !found.length) return null;
  const ref = found[0];
  const index = typeof ref === 'number' ? ref : await pdf.getPageIndex(ref as never).catch(() => -1);
  if (index < 0 || index >= pdf.numPages) return null;
  const kind = (found[1] as { name?: string } | undefined)?.name;
  const num = (v: unknown) => (typeof v === 'number' ? v : null);
  const [px, py] = kind === 'XYZ' ? [num(found[2]), num(found[3])] : kind === 'FitH' || kind === 'FitBH' ? [null, num(found[2])] : kind === 'FitR' ? [num(found[2]), num(found[5])] : [null, null];
  const view = (await pdf.getPage(index + 1)).getViewport({ scale: 1 });
  if (py === null) return { page: index + 1, x: 0, y: 0 };
  const [x, y] = view.convertToViewportPoint(px ?? 0, py);
  return { page: index + 1, x: px === null ? 0 : x, y };
}

const PREVIEW = { w: 460, h: 230 };
/**
 * A small look at where a link inside the PDF leads (a reference, a figure, an equation), shown
 * by the link while the pointer rests on it.
 */
function LinkPreview({ pdf, dest, at, scale }: { pdf: PdfDocument; dest: string | unknown[]; at: DOMRect; scale: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [shown, setShown] = useState<{ page: number; left: number; top: number; w: number; h: number } | null>(null);
  useEffect(() => {
    let cancelled = false;
    let task: { cancel(): void; promise: Promise<unknown> } | undefined;
    void (async () => {
      const place = await placeOf(pdf, dest).catch(() => null);
      if (!place || cancelled) return;
      const page = await pdf.getPage(place.page);
      const natural = page.getViewport({ scale: 1 });
      const s = Math.min(2.2, Math.max(1.15, scale));
      const w = natural.width * s;
      const h = natural.height * s;
      const viewport = page.getViewport({ scale: s * (window.devicePixelRatio || 1) });
      const sheet = canvas.current;
      if (!sheet || cancelled) return;
      sheet.width = Math.floor(viewport.width);
      sheet.height = Math.floor(viewport.height);
      task = page.render({ canvas: sheet, canvasContext: sheet.getContext('2d')!, viewport });
      const drawn = await task.promise.then(() => true, () => false);
      if (cancelled || !drawn) return;
      const clamp = (v: number, max: number) => Math.min(Math.max(0, v), Math.max(0, max));
      setShown({ page: place.page, left: -clamp(place.x * s - 14, w - PREVIEW.w), top: -clamp(place.y * s - 22, h - PREVIEW.h), w, h });
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, dest, scale]);
  const below = at.bottom + 10 + PREVIEW.h < window.innerHeight;
  return createPortal(
    <div
      className="pdf-preview"
      aria-hidden="true"
      style={{
        left: Math.min(Math.max(8, at.left - 20), window.innerWidth - PREVIEW.w - 8),
        top: below ? at.bottom + 8 : Math.max(8, at.top - PREVIEW.h - 8),
        width: PREVIEW.w,
        height: PREVIEW.h,
        visibility: shown ? 'visible' : 'hidden',
      }}
    >
      <canvas ref={canvas} style={shown ? { left: shown.left, top: shown.top, width: shown.w, height: shown.h } : undefined} />
      {shown && <span className="pdf-page-no">page {shown.page}</span>}
    </div>,
    document.body,
  );
}

export const HIGHLIGHT_COLORS = [
  { name: 'Yellow', value: '#ffd84d' },
  { name: 'Green', value: '#8fe3a0' },
  { name: 'Blue', value: '#9cc8ff' },
  { name: 'Pink', value: '#ffa8c8' },
];

interface PageMark extends Mark {
  quote: string;
}

interface PageProps {
  pdf: PdfDocument;
  number: number;
  nodeId: string;
  /** Page size at scale 1, used until this page's own size is known. */
  base: { w: number; h: number };
  /** Width in CSS pixels to render the bitmap for. Changes only after resizing settles. */
  renderWidth: number;
  marks: PageMark[];
  onMark: (mark: HTMLElement) => void;
  onHover: (id: string | null, at?: DOMRect) => void;
  /** The pointer came to rest over a link, or left it. */
  onLinkHover: (link: PageLink | null, at?: DOMRect) => void;
  onLinkFollow: (link: PageLink) => void;
}

/**
 * One page: a bitmap with an invisible, selectable copy of its text on top.
 * The text layer scales with a CSS variable, so the page follows the column's
 * width at once and the bitmap is redrawn only when the width settles.
 */
function Page({ pdf, number, nodeId, base, renderWidth, marks, onMark, onHover, onLinkHover, onLinkFollow }: PageProps) {
  // The page's links. They are not drawn as things of their own, which would get in the way of
  // selecting the text under them: the pointer's place is checked against them instead.
  const links = useRef<PageLink[] | null>(null);
  const over = useRef<PageLink | null>(null);
  const linkAt = (e: React.MouseEvent) => {
    const box = host.current!.getBoundingClientRect();
    const x = (e.clientX - box.left) / box.width;
    const y = (e.clientY - box.top) / box.height;
    return links.current?.find((l) => x >= l.x0 && x <= l.x1 && y >= l.y0 && y <= l.y1) ?? null;
  };
  const leave = () => {
    if (!over.current) return;
    over.current = null;
    host.current?.classList.remove('over-link');
    onLinkHover(null);
  };
  const host = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [near, setNear] = useState(false);
  const [size, setSize] = useState(base);
  const [text, setText] = useState<{ content: unknown; viewport: unknown } | null>(null);

  useEffect(() => {
    const el = host.current!;
    const observer = new IntersectionObserver(([entry]) => setNear(entry.isIntersecting), { rootMargin: '120% 0px' });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Draw the page while it is near the viewport; free the bitmap when it is far.
  useEffect(() => {
    const target = canvas.current!;
    if (!near) {
      target.width = 0;
      target.height = 0;
      return;
    }
    let cancelled = false;
    let task: { cancel(): void; promise: Promise<unknown> } | undefined;
    void (async () => {
      const page = await pdf.getPage(number);
      if (cancelled) return;
      const natural = page.getViewport({ scale: 1 });
      setSize({ w: natural.width, h: natural.height });
      const scale = Math.min(4, (renderWidth / natural.width) * (window.devicePixelRatio || 1));
      const viewport = page.getViewport({ scale });
      // Draw on a canvas of its own and copy the finished page across. Two
      // drawings of one page can overlap in time (while zooming, say), and on a
      // shared canvas they would be painted over each other.
      const sheet = document.createElement('canvas');
      sheet.width = Math.floor(viewport.width);
      sheet.height = Math.floor(viewport.height);
      task = page.render({ canvas: sheet, canvasContext: sheet.getContext('2d')!, viewport });
      const drawn = await task.promise.then(() => true, () => false);
      if (cancelled) return;
      if (drawn) {
        target.width = sheet.width;
        target.height = sheet.height;
        target.getContext('2d')!.drawImage(sheet, 0, 0);
      }
      if (!links.current) {
        const found = await page.getAnnotations().catch(() => []);
        links.current = found.flatMap((a: { subtype?: string; rect?: number[]; url?: string; dest?: string | unknown[] }) => {
          if (a.subtype !== 'Link' || !a.rect || (!a.url && !a.dest)) return [];
          const [ax, ay] = natural.convertToViewportPoint(a.rect[0], a.rect[1]);
          const [bx, by] = natural.convertToViewportPoint(a.rect[2], a.rect[3]);
          return [{ x0: Math.min(ax, bx) / natural.width, x1: Math.max(ax, bx) / natural.width, y0: Math.min(ay, by) / natural.height, y1: Math.max(ay, by) / natural.height, url: a.url, dest: a.dest }];
        });
      }
      if (!text) {
        const content = await page.getTextContent();
        if (!cancelled) setText({ content, viewport: natural });
      }
    })();
    return () => {
      cancelled = true;
      task?.cancel();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [near, renderWidth, pdf, number]);

  // The text layer is built once per page. It is slow to build and is empty
  // while that happens, so it is not rebuilt when the marks change.
  const [built, setBuilt] = useState(0);
  useEffect(() => {
    const el = layer.current;
    if (!el || !text) return;
    let cancelled = false;
    el.replaceChildren();
    const textLayer = new pdfjs.TextLayer({
      textContentSource: text.content as never,
      container: el,
      viewport: text.viewport as never,
    });
    void textLayer.render().then(() => {
      if (cancelled) return;
      const end = document.createElement('div');
      end.className = 'endOfContent';
      el.append(end);
      setBuilt((n) => n + 1);
    });
    return () => {
      cancelled = true;
      textLayer.cancel();
    };
  }, [text]);

  // Marks are redrawn in place, in one step: the old ones are unwrapped and
  // the current ones wrapped again, so the page never shows without them and a
  // panel looking for a passage always finds it.
  const marksKey = marks.map((m) => `${m.id}:${m.start}:${m.end}:${m.active}:${!!m.hidden}:${m.color ?? ''}:${m.tint ?? ''}:${m.kind ?? ''}:${m.hint ?? ''}:${m.found ?? ''}`).join('|');
  useLayoutEffect(() => {
    const el = layer.current;
    if (!el || !built) return;
    el.querySelectorAll('i.badge').forEach((badge) => badge.remove());
    el.querySelectorAll('mark').forEach((mark) => mark.replaceWith(...mark.childNodes));
    el.normalize();
    const all = el.textContent ?? '';
    for (const mark of marks) {
      const found = locate(all, mark.start, mark.end, mark.quote);
      if (found) wrapRange(el, { ...mark, start: found[0], end: found[1] });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [built, marksKey]);

  return (
    <div
      className="pdf-page"
      ref={host}
      style={{ width: `calc(var(--total-scale-factor) * ${size.w}px)`, height: `calc(var(--total-scale-factor) * ${size.h}px)` }}
      onMouseMove={(e) => {
        // Not while a selection is being dragged across a link.
        const link = e.buttons ? null : linkAt(e);
        if (link === over.current) return;
        if (!link) return leave();
        over.current = link;
        host.current!.classList.add('over-link');
        host.current!.title = link.url ?? '';
        const box = host.current!.getBoundingClientRect();
        onLinkHover(link, new DOMRect(box.left + link.x0 * box.width, box.top + link.y0 * box.height, (link.x1 - link.x0) * box.width, (link.y1 - link.y0) * box.height));
      }}
      onMouseLeave={leave}
      onClick={(e) => {
        // A press on a link follows it, unless it ended a selection or was on a highlight, which has its own menu.
        const link = linkAt(e);
        if (!link || !getSelection()?.isCollapsed || (e.target as HTMLElement).closest('mark[data-child], mark[data-hl]')) return;
        leave();
        onLinkFollow(link);
      }}
    >
      <canvas ref={canvas} aria-hidden="true" />
      <div
        className="textLayer"
        ref={layer}
        data-node-id={nodeId}
        data-msg-id={pageKey(number)}
        onClick={(e) => {
          // A search hit can sit inside a highlight; the click belongs to the highlight.
          const mark = (e.target as HTMLElement).closest<HTMLElement>('mark[data-child], mark[data-hl]');
          if (mark) onMark(mark);
        }}
        {...hoverProps(onHover)}
      />
      <span className="pdf-page-no">{number}</span>
    </div>
  );
}

/**
 * Keeps a text selection steady while it is being dragged. A page's text is
 * many separately placed pieces, and when the pointer passes over the gaps
 * between them the browser would otherwise extend the selection to pieces far
 * away, so that unrelated lines light up. As the PDF library's own viewer
 * does, each text layer ends in an empty block that is moved next to the
 * selection's moving end while the button is down, giving the browser
 * something nearby to hit instead.
 */
function steadySelection() {
  let previous: Range | null = null;
  const endOf = (layer: Element | null | undefined) => layer?.querySelector<HTMLElement>(':scope > .endOfContent, .endOfContent');
  const settle = () => {
    document.querySelectorAll<HTMLElement>('.textLayer.selecting').forEach((layer) => {
      layer.classList.remove('selecting');
      const end = endOf(layer);
      if (end) {
        layer.append(end);
        end.style.width = '';
        end.style.height = '';
        end.style.userSelect = '';
      }
    });
    previous = null;
  };
  const onDown = (e: PointerEvent) => (e.target as Element).closest?.('.textLayer')?.classList.add('selecting');
  const onChange = () => {
    const selection = document.getSelection();
    if (!selection || selection.rangeCount === 0 || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    // Which end is moving: the start, if the other end has not changed since last time.
    const movingStart =
      !!previous &&
      (range.compareBoundaryPoints(Range.END_TO_END, previous) === 0 || range.compareBoundaryPoints(Range.START_TO_END, previous) === 0);
    let anchor: Node | null = movingStart ? range.startContainer : range.endContainer;
    if (anchor.nodeType === Node.TEXT_NODE) anchor = anchor.parentNode;
    if (!movingStart && range.endOffset === 0) {
      do {
        while (anchor && !anchor.previousSibling) anchor = anchor.parentNode;
        anchor = anchor?.previousSibling ?? null;
      } while (anchor && !anchor.childNodes.length);
    }
    const layer = (anchor as Element | null)?.parentElement?.closest<HTMLElement>('.textLayer');
    const end = endOf(layer);
    if (layer?.classList.contains('selecting') && end && anchor?.parentElement) {
      end.style.width = layer.style.width;
      end.style.height = layer.style.height;
      end.style.userSelect = 'text';
      anchor.parentElement.insertBefore(end, movingStart ? anchor : anchor.nextSibling);
    }
    previous = range.cloneRange();
  };
  document.addEventListener('pointerdown', onDown);
  document.addEventListener('pointerup', settle);
  window.addEventListener('blur', settle);
  document.addEventListener('selectionchange', onChange);
}
let steadied = false;

type Status =
  | { kind: 'loading' }
  | { kind: 'ready'; pdf: PdfDocument; base: { w: number; h: number } }
  | { kind: 'missing'; reason: string };

interface Props {
  node: TreeNode;
  /** Magnification on top of fitting the column's width. */
  zoom: number;
  onZoom: (zoom: number) => void;
  /** A click on a branch's highlight (shared with chat panes, which handle hidden branches too). */
  onOpen: (childId: string, at: DOMRect) => void;
  /** A click on a plain highlight. */
  onHighlight: (id: string, at: DOMRect) => void;
  onHover: (id: string | null, at?: DOMRect) => void;
  /** The marks to draw on one page, worked out by the panel so that all kinds of text share the rules. */
  marksIn: (key: string) => (Mark & { quote: string })[];
  /** A link to somewhere outside the PDF was pressed. */
  onLink: (url: string) => void;
  /** Whether the search bar is open, and the place in the panel where it is drawn. */
  finding: boolean;
  findSlot: HTMLElement | null;
  onFinding: (open: boolean) => void;
}

/** A PDF node: the pages, its highlights and the anchors of its branches. */
export const MIN_ZOOM = 0.5;
export const MAX_ZOOM = 4;

const STEADY_KEY = 'rt.pdfSteady';
const STEADY_CHANGED = 'rt-pdf-steady';
/** Whether a zoomed-in PDF is kept from moving sideways under the trackpad. On unless turned off. */
export const steadyPdf = () => localStorage.getItem(STEADY_KEY) !== 'off';
export const setSteadyPdf = (on: boolean) => {
  localStorage.setItem(STEADY_KEY, on ? 'on' : 'off');
  window.dispatchEvent(new Event(STEADY_CHANGED));
};

export function PdfView({ node, zoom, onZoom, onOpen, onHighlight, onHover, marksIn, onLink, finding, findSlot, onFinding }: Props) {
  // The link the pointer is resting on, once it has rested a moment: its destination is previewed.
  const [peek, setPeek] = useState<{ link: PageLink; at: DOMRect } | null>(null);
  const peekTimer = useRef(0);
  useEffect(() => () => clearTimeout(peekTimer.current), []);
  const linkHover = (link: PageLink | null, at?: DOMRect) => {
    clearTimeout(peekTimer.current);
    if (!link || !at || !link.dest) return setPeek(null);
    peekTimer.current = window.setTimeout(() => setPeek({ link, at }), 350);
  };
  const ws = useWorkspace();
  const doc = node.doc!;
  const frame = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState<Status>({ kind: 'loading' });
  const [width, setWidth] = useState(0);
  const [renderWidth, setRenderWidth] = useState(0);

  const load = async (given?: ArrayBuffer) => {
    setStatus({ kind: 'loading' });
    try {
      let data = given ?? (doc.fingerprint ? (await db.files.get(doc.fingerprint))?.data : undefined);
      if (!data && doc.url) {
        try {
          data = await fetchPdf(doc.url);
        } catch {
          return setStatus({
            kind: 'missing',
            reason: 'This site does not let other pages load its PDFs. Download the PDF, then choose the file here.',
          });
        }
      }
      if (!data) return setStatus({ kind: 'missing', reason: 'This PDF is not on this device yet. Choose the file to read it here.' });
      const opened = await openPdf(data, doc.url);
      if (given && doc.fingerprint && opened.fingerprint !== doc.fingerprint) {
        return setStatus({ kind: 'missing', reason: 'That is a different PDF from the one these notes belong to. Choose the original file.' });
      }
      const first = (await opened.pdf.getPage(1)).getViewport({ scale: 1 });
      setStatus({ kind: 'ready', pdf: opened.pdf, base: { w: first.width, h: first.height } });
      void storeFile(opened, data);
      if (doc.fingerprint !== opened.fingerprint || doc.pages !== opened.pages) {
        await ws.setDoc(node.id, docRefOf(opened, doc.title, doc.url));
      }
    } catch (e) {
      setStatus({ kind: 'missing', reason: `This file could not be read as a PDF (${e instanceof Error ? e.message : String(e)}).` });
    }
  };
  useEffect(() => {
    if (!steadied) {
      steadied = true;
      steadySelection();
    }
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [node.id]);

  // Fit the pages to the column. The bitmap resolution follows a moment later.
  useEffect(() => {
    const el = frame.current;
    if (!el) return;
    const observer = new ResizeObserver(() => setWidth(el.clientWidth));
    observer.observe(el);
    return () => observer.disconnect();
  }, [status.kind]);
  useEffect(() => {
    const wanted = width * zoom;
    const timer = window.setTimeout(() => setRenderWidth((cur) => (Math.abs(cur - wanted) > 24 ? wanted : cur)), 250);
    return () => clearTimeout(timer);
  }, [width, zoom]);

  // Pinch to zoom. A trackpad pinch reaches the page as a wheel event with the
  // Ctrl flag set (Chrome, Firefox, Edge) or as gesture events (Safari); on a
  // touch screen it is two fingers moving apart. The point under the fingers
  // stays where it is: `keep` records it so the scroll position can be
  // corrected once the pages have been laid out at the new size.
  const live = useRef({ zoom, onZoom });
  live.current = { zoom, onZoom };
  const keep = useRef<{ x: number; y: number; ratio: number } | null>(null);
  const ready = status.kind === 'ready';
  useEffect(() => {
    const scroller = frame.current?.closest<HTMLElement>('.pane-scroll');
    if (!scroller || !ready) return;
    const zoomTo = (next: number, clientX: number, clientY: number) => {
      const from = live.current.zoom;
      const to = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
      if (Math.abs(to - from) < 0.001) return;
      const box = scroller.getBoundingClientRect();
      keep.current = { x: clientX - box.left, y: clientY - box.top, ratio: to / from };
      live.current.zoom = to;
      live.current.onZoom(to);
    };

    scroller.classList.toggle('steady-x', steadyPdf());
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey) {
        // A page zoomed wider than its panel drifts sideways under two fingers that meant to go
        // down. Held steady, it moves only up and down; sideways it is moved by its scrollbar, or
        // with Shift held. A page that fits is left alone, so that sideways still moves the columns.
        // Every movement of the scroll is taken over, not only those with a sideways part: the
        // browser lets a scroll be stopped only at its first movement, so one that began straight
        // down and then drifted could not be stopped any more.
        if (steadyPdf() && !e.shiftKey && scroller.scrollWidth > scroller.clientWidth + 1) {
          if (e.cancelable) {
            e.preventDefault();
            const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? scroller.clientHeight : 1;
            scroller.scrollTop += e.deltaY * unit;
          } else {
            // Already under way and out of reach (begun before the page was zoomed, say): the page
            // is put back where it was sideways.
            const left = scroller.scrollLeft;
            requestAnimationFrame(() => {
              scroller.scrollLeft = left;
            });
          }
        }
        return;
      }
      e.preventDefault();
      zoomTo(live.current.zoom * Math.exp(-e.deltaY * 0.01), e.clientX, e.clientY);
    };

    let gestureStart = 1;
    type GestureEvent = Event & { scale: number; clientX: number; clientY: number };
    const onGestureStart = (e: Event) => {
      e.preventDefault();
      gestureStart = live.current.zoom;
    };
    const onGestureChange = (e: Event) => {
      e.preventDefault();
      const g = e as GestureEvent;
      zoomTo(gestureStart * g.scale, g.clientX, g.clientY);
    };

    let pinch: { distance: number; zoom: number } | null = null;
    const spread = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const onTouchStart = (e: TouchEvent) => {
      pinch = e.touches.length === 2 ? { distance: spread(e.touches), zoom: live.current.zoom } : null;
    };
    const onTouchMove = (e: TouchEvent) => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const [a, b] = [e.touches[0], e.touches[1]];
      zoomTo((pinch.zoom * spread(e.touches)) / pinch.distance, (a.clientX + b.clientX) / 2, (a.clientY + b.clientY) / 2);
    };

    // These must be able to cancel the browser's own page zoom, so they cannot be passive listeners.
    const active = { passive: false } as const;
    const steadied = () => scroller.classList.toggle('steady-x', steadyPdf());
    window.addEventListener(STEADY_CHANGED, steadied);
    scroller.addEventListener('wheel', onWheel, active);
    scroller.addEventListener('gesturestart', onGestureStart, active);
    scroller.addEventListener('gesturechange', onGestureChange, active);
    scroller.addEventListener('touchstart', onTouchStart, { passive: true });
    scroller.addEventListener('touchmove', onTouchMove, active);
    return () => {
      window.removeEventListener(STEADY_CHANGED, steadied);
      scroller.removeEventListener('wheel', onWheel);
      scroller.removeEventListener('gesturestart', onGestureStart);
      scroller.removeEventListener('gesturechange', onGestureChange);
      scroller.removeEventListener('touchstart', onTouchStart);
      scroller.removeEventListener('touchmove', onTouchMove);
    };
  }, [ready]);

  useLayoutEffect(() => {
    const scroller = frame.current?.closest<HTMLElement>('.pane-scroll');
    const k = keep.current;
    keep.current = null;
    if (!scroller || !k) return;
    scroller.scrollLeft = (scroller.scrollLeft + k.x) * k.ratio - k.x;
    scroller.scrollTop = (scroller.scrollTop + k.y) * k.ratio - k.y;
  }, [zoom]);

  // Search within the document. The whole PDF is searched, not only the pages
  // drawn so far, using each page's text as its text layer will have it.
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<{ page: number; start: number; end: number; quote: string }[]>([]);
  const [hitAt, setHitAt] = useState(0);
  // True until the search for the current words has finished (the first one reads every page).
  const [searching, setSearching] = useState(false);
  // Every page's text, read once (starting when the search bar opens) and shared by all searches.
  const pageTexts = useRef<Promise<string[]> | null>(null);
  const findInput = useRef<HTMLInputElement>(null);
  const pdfReady = status.kind === 'ready' ? status.pdf : null;
  const readPages = () => {
    pageTexts.current ??= (async () => {
      const texts: string[] = [];
      for (let n = 1; n <= pdfReady!.numPages; n++) {
        const content = await (await pdfReady!.getPage(n)).getTextContent();
        texts.push(content.items.map((item) => ('str' in item ? item.str : '')).join(''));
      }
      return texts;
    })();
    return pageTexts.current;
  };
  useEffect(() => {
    if (!finding) return;
    findInput.current?.focus();
    findInput.current?.select();
    if (pdfReady) void readPages();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finding, findSlot, pdfReady]);
  useEffect(() => {
    if (!finding || !pdfReady || !query.trim()) {
      setHits([]);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    // Wait for a pause in typing before searching.
    const timer = window.setTimeout(async () => {
      const texts = await readPages();
      if (cancelled) return;
      const found = texts.flatMap((text, i) =>
        findAll(text, query).map(([start, end]) => ({ page: i + 1, start, end, quote: text.slice(start, end) })),
      );
      // Start from the first hit on or after the page being read.
      const scroller = frame.current?.closest<HTMLElement>('.pane-scroll');
      const top = scroller?.getBoundingClientRect().top ?? 0;
      const reading = [...(scroller?.querySelectorAll('.pdf-page') ?? [])].findIndex((p) => p.getBoundingClientRect().bottom > top + 40) + 1;
      const from = found.findIndex((h) => h.page >= reading);
      setHits(found);
      setHitAt(from < 0 ? 0 : from);
      setSearching(false);
    }, 150);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finding, query, pdfReady]);

  // Bring the current hit into view: to its page if that has not been drawn yet, then to the hit.
  useEffect(() => {
    const hit = hits[hitAt];
    const scroller = frame.current?.closest<HTMLElement>('.pane-scroll');
    if (!hit || !scroller) return;
    let timer = 0;
    let tries = 0;
    const go = () => {
      const box = scroller.getBoundingClientRect();
      const mark = scroller.querySelector<HTMLElement>('mark[data-find="current"]');
      if (mark) {
        const at = mark.getBoundingClientRect();
        if (at.top < box.top + 8 || at.bottom > box.bottom - 8) scroller.scrollTop += at.top - box.top - scroller.clientHeight / 3;
        if (at.left < box.left + 8 || at.right > box.right - 8) scroller.scrollLeft += at.left - box.left - scroller.clientWidth / 3;
        return;
      }
      const sheet = scroller.querySelectorAll<HTMLElement>('.pdf-page')[hit.page - 1];
      const place = sheet?.getBoundingClientRect();
      if (place && tries === 0 && (place.bottom < box.top || place.top > box.bottom)) scroller.scrollTop += place.top - box.top;
      if (tries++ < 30) timer = window.setTimeout(go, 150);
    };
    go();
    return () => clearTimeout(timer);
  }, [hits, hitAt]);

  const step = (by: number) => hits.length && setHitAt((i) => (i + by + hits.length) % hits.length);
  const closeFind = () => {
    setHits([]);
    onFinding(false);
  };
  const findBar =
    finding && findSlot
      ? createPortal(
          <div className="find-bar" role="search">
            <input
              ref={findInput}
              type="search"
              aria-label="Find in this PDF"
              placeholder="Find in this PDF"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') step(e.shiftKey ? -1 : 1);
                if (e.key === 'Escape') closeFind();
              }}
            />
            <span className="find-count" role="status">
              {!query.trim() ? '' : hits.length ? `${hitAt + 1} of ${hits.length}` : searching ? 'Searching…' : 'No matches'}
            </span>
            <button className="btn" disabled={!hits.length} onClick={() => step(-1)} title="Previous match (Shift+Enter)">Previous</button>
            <button className="btn" disabled={!hits.length} onClick={() => step(1)} title="Next match (Enter)">Next</button>
            <button className="btn" onClick={closeFind} title="Close search (Escape)">Close</button>
          </div>,
          findSlot,
        )
      : null;

  if (status.kind === 'loading') return <p className="hint">Loading the PDF…</p>;
  if (status.kind === 'missing') {
    return (
      <div className="pdf-missing">
        <p>{status.reason}</p>
        {doc.url && /^https?:/.test(doc.url) && (
          <p>
            <a href={doc.url} target="_blank" rel="noopener noreferrer">Open the PDF in a new tab</a>
          </p>
        )}
        <label className="btn primary">
          Choose the PDF file
          <input
            type="file"
            accept="application/pdf,.pdf"
            hidden
            onChange={async (e) => {
              const file = e.target.files?.[0];
              if (file) void load(await file.arrayBuffer());
            }}
          />
        </label>
      </div>
    );
  }

  // Zoomed in, the pages are wider than the column and the panel scrolls sideways.
  const pageWidth = Math.max(0, width) * zoom;

  return (
    <div className="pdf" ref={frame} style={{ '--total-scale-factor': pageWidth ? pageWidth / status.base.w : 1 } as React.CSSProperties}>
      {findBar}
      {pageWidth > 0 &&
        Array.from({ length: status.pdf.numPages }, (_, i) => (
          <Page
            key={i}
            pdf={status.pdf}
            number={i + 1}
            nodeId={node.id}
            base={status.base}
            renderWidth={renderWidth || pageWidth}
            marks={[
              ...marksIn(pageKey(i + 1)),
              ...hits.flatMap((h, n) =>
                h.page === i + 1
                  ? [{ id: `find${n}`, start: h.start, end: h.end, quote: h.quote, active: false, found: n === hitAt ? ('current' as const) : ('hit' as const) }]
                  : [],
              ),
            ]}
            onHover={onHover}
            onLinkHover={linkHover}
            onLinkFollow={(link) => {
              clearTimeout(peekTimer.current);
              setPeek(null);
              if (link.url) return onLink(link.url);
              const pdf = status.pdf;
              void placeOf(pdf, link.dest!).then((place) => {
                const scroller = frame.current?.closest<HTMLElement>('.pane-scroll');
                const to = frame.current?.querySelectorAll('.pdf-page')[place ? place.page - 1 : -1];
                if (!place || !scroller || !to) return;
                void pdf.getPage(place.page).then((page) => {
                  const box = to.getBoundingClientRect();
                  const down = (place.y / page.getViewport({ scale: 1 }).height) * box.height;
                  // Where the panel was is kept, for the back button in its header.
                  leap(scroller, () => {
                    scroller.scrollTop += box.top - scroller.getBoundingClientRect().top + down - 48;
                  });
                });
              });
            }}
            onMark={(mark) => {
              const at = mark.getBoundingClientRect();
              if (mark.dataset.child) onOpen(mark.dataset.child, at);
              else if (mark.dataset.hl) onHighlight(mark.dataset.hl, at);
            }}
          />
        ))}
      {peek?.link.dest && <LinkPreview pdf={status.pdf} dest={peek.link.dest} at={peek.at} scale={pageWidth / status.base.w} />}
    </div>
  );
}
