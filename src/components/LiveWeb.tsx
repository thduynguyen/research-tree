import { TUCK_RAIL } from '../rail';
import { PAGE_ICON, noteSiteIcon } from '../tabIcon';
import { tabbed } from '../tabs';
import katex from 'katex';
import { createElement, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { db, putNode, putSession } from '../db';
import { AGENT_SITE } from '../layout';
import { WEB_KEY, type TreeNode } from '../types';
import type { Mark } from './MessageBody';
import { FRAME_SELECTION } from './SelectionPopover';
import { notePointer } from '../press';
import { addressOf } from './WebView';
import { READ_CONVERSATION, keepConversation, type Turn } from '../transcript';

import { VIEW_TAG, isExtension } from './FrameView';
/** Whether the interface runs in the desktop app, a window of its own with a browser built in. */
export const isShell = typeof window !== 'undefined' && 'researchTreeDesktop' in window;
/**
 * Whether a web panel is a real browser: in the desktop app, and in the browser itself when the
 * app is a page of its extension (FrameView).
 */
export const isDesktop = isShell || isExtension;
// The desktop app looks like the system it runs on; the styles pick that up from this mark.
if (isShell) document.documentElement.classList.add('desktop');

/** The part of an embedded browser this panel uses. */
interface Browser extends HTMLElement {
  loadURL(url: string): Promise<void>;
  getURL(): string;
  getTitle(): string;
  canGoBack(): boolean;
  canGoForward(): boolean;
  goBack(): void;
  goForward(): void;
  reload(): void;
  executeJavaScript<T = unknown>(code: string): Promise<T>;
  getWebContentsId(): number;
  /** Types text at the cursor, as the keyboard would. */
  insertText(text: string): Promise<void>;
  insertCSS(css: string): Promise<string>;
  setZoomFactor(factor: number): void;
  sendInputEvent(event: { type: 'keyDown' | 'keyUp' | 'char'; keyCode: string }): void;
}

/**
 * Put into each page shown: it reports the reader's selection and clicks on marks, and draws the
 * marks. Marks are painted over the text without changing the page itself, which a site that
 * redraws itself (a chat, say) would not survive; they are found again by their words whenever the
 * page changes. What it has to say goes out through the page's console, which the panel listens to.
 */
const IN_PAGE = `(() => {
  if (window.__rt) return;
  const rt = (window.__rt = { marks: [], ranges: [], changed: Date.now() });
  const say = (kind, data) => console.debug('__rt__' + JSON.stringify({ kind, ...data }));
  let selecting;
  // While the text is still being dragged over, nothing is offered: the selection is told when the button is let go.
  let held = false;
  let waiting = false;
  // Where the pointer last was and when, so that the app can put its menu there.
  let pointed = { x: 0, y: 0, at: 0 };
  const point = (e) => { pointed = { x: e.clientX, y: e.clientY, at: Date.now() }; };
  // A page being read or typed in is in use, as one still changing is: it is not put to sleep.
  for (const used of ['pointerdown', 'keydown', 'wheel', 'scroll']) window.addEventListener(used, () => { rt.changed = Date.now(); }, { capture: true, passive: true });
  for (const moved of ['pointerdown', 'pointerup']) window.addEventListener(moved, point, true);
  const pointer = () => (Date.now() - pointed.at < 1000 ? { px: pointed.x, py: pointed.y } : {});
  window.addEventListener('pointerdown', (e) => { if (e.button === 0) held = true; }, true);
  const tellSelection = (delay) => {
    clearTimeout(selecting);
    selecting = setTimeout(() => {
      if (held) {
        waiting = true;
        return say('selection', { none: true });
      }
      const sel = getSelection();
      const range = sel && !sel.isCollapsed && sel.rangeCount ? sel.getRangeAt(0) : null;
      const raw = range ? range.toString() : '';
      if (!range || !raw.trim()) return say('selection', { none: true });
      const before = document.createRange();
      before.selectNodeContents(document.body);
      before.setEnd(range.startContainer, range.startOffset);
      const start = before.toString().length + (raw.length - raw.trimStart().length);
      const box = range.getBoundingClientRect();
      say('selection', { start, end: start + raw.trim().length, quote: raw.trim(), x: box.left + box.width / 2, y: box.bottom, ...pointer() });
    }, delay);
  };
  document.addEventListener('selectionchange', () => tellSelection(200));
  const letGo = () => {
    held = false;
    if (waiting) tellSelection(0);
    waiting = false;
  };
  for (const over of ['pointerup', 'pointercancel']) window.addEventListener(over, letGo, true);
  window.addEventListener('blur', letGo);
  const style = document.createElement('style');
  document.documentElement.appendChild(style);
  // Where each branch's passage ends on screen, for the line the app draws from it to its panel.
  let told = '';
  const where = () => {
    const list = rt.ranges.filter((m) => m.branch).map((m) => {
      const boxes = m.range.getClientRects();
      const box = boxes[boxes.length - 1] || m.range.getBoundingClientRect();
      return { id: m.id, x: Math.round(box.left), y: Math.round(box.top), w: Math.round(box.width), h: Math.round(box.height) };
    });
    const now = JSON.stringify(list);
    if (now === told) return;
    told = now;
    say('places', { list });
  };
  let moving;
  const moved = () => {
    cancelAnimationFrame(moving);
    moving = requestAnimationFrame(where);
  };
  window.addEventListener('scroll', moved, true);
  window.addEventListener('resize', moved);
  const paint = () => {
    if (!window.CSS || !CSS.highlights) return;
    for (const name of [...CSS.highlights.keys()]) if (name.startsWith('rt-')) CSS.highlights.delete(name);
    rt.ranges = [];
    if (!rt.marks.length) {
      style.textContent = '';
      return where();
    }
    const nodes = [];
    let all = '';
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      nodes.push({ n, at: all.length });
      all += n.data;
    }
    const place = (offset) => {
      let lo = 0;
      let hi = nodes.length - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (nodes[mid].at <= offset) lo = mid;
        else hi = mid - 1;
      }
      return [nodes[lo].n, Math.min(offset - nodes[lo].at, nodes[lo].n.data.length)];
    };
    let css = '';
    for (const mark of rt.marks) {
      // Near where it was first; failing that, anywhere its words are.
      let at = all.indexOf(mark.quote, Math.max(0, mark.start - 300));
      if (at < 0 || at > mark.start + 300) {
        const first = all.indexOf(mark.quote);
        if (first >= 0) at = first;
      }
      if (at < 0) continue;
      const range = document.createRange();
      range.setStart(...place(at));
      range.setEnd(...place(at + mark.quote.length));
      const name = 'rt-' + mark.id.replace(/[^a-zA-Z0-9]/g, '');
      CSS.highlights.set(name, new Highlight(range));
      css += '::highlight(' + name + '){background-color:' + mark.color + ';color:inherit;' + (mark.branch ? 'text-decoration:underline;text-decoration-color:#2f4ac6;text-decoration-thickness:2px;' : '') + '}';
      rt.ranges.push({ id: mark.id, branch: mark.branch, range });
    }
    style.textContent = css;
    where();
  };
  rt.draw = (marks) => {
    rt.marks = marks;
    paint();
  };
  let repaint;
  // Said once the page has stopped changing for a while: an answer has finished being written.
  let settle = setTimeout(() => say('settled', {}), 3000);
  // An agent's page puts a button of its own over selected text ("Ask Copilot"), on top of the
  // app's menu, which already offers that. It is told by its words, and taken out with the small
  // box around it.
  const theirs = /^ask (copilot|chatgpt|gemini|claude)$/i;
  const agentPage = /copilot|m365\.cloud\.microsoft|chatgpt|openai|gemini\.google|claude\.ai/.test(location.hostname);
  const wordsOf = (el) => (el.innerText || el.getAttribute('aria-label') || '').trim();
  const hideTheirs = () => {
    if (!agentPage || getSelection().isCollapsed) return;
    for (const button of document.querySelectorAll('button, [role="button"]')) {
      if (!theirs.test(wordsOf(button))) continue;
      let box = button;
      for (let up = button.parentElement; up && up !== document.body; up = up.parentElement) {
        const size = up.getBoundingClientRect();
        if (size.width > 320 || size.height > 100 || !theirs.test(wordsOf(up))) break;
        box = up;
      }
      box.style.setProperty('display', 'none', 'important');
    }
  };
  // An agent's page can leave formulas as their source in a box of code (Copilot does, for a
  // conversation loaded again). The app is asked to set them, and each is shown in place of its
  // source, which stays in the page, out of sight, for the page's own use.
  const mathSet = new Map();
  const mathAsked = new Set();
  const setMath = () => {
    if (!agentPage) return;
    for (const out of document.querySelectorAll('[data-rt-math-out]')) {
      const src = out.previousElementSibling;
      if (!src || src !== out.__src || out.__tex !== src.textContent) out.remove();
    }
    const ask = [];
    for (const code of document.querySelectorAll('code.language-math')) {
      const block = code.closest('pre');
      const src = block || code;
      const tex = src.textContent;
      const key = (block ? 'D' : 'I') + tex;
      const html = mathSet.get(key);
      const next = src.nextElementSibling;
      const shown = next && next.hasAttribute('data-rt-math-out') ? next : null;
      if (html === undefined) {
        if (!mathAsked.has(key) && tex.trim()) {
          mathAsked.add(key);
          ask.push({ key, tex: tex.trim(), display: !!block });
        }
        continue;
      }
      // A formula that could not be set is left as the page shows it.
      if (!html) continue;
      if (!shown) {
        const out = document.createElement(block ? 'div' : 'span');
        out.setAttribute('data-rt-math-out', '');
        out.__src = src;
        out.__tex = tex;
        out.innerHTML = html;
        if (block) out.style.cssText = 'margin: 12px 0; overflow-x: auto; font-size: 1.15em;';
        src.after(out);
      }
      src.style.setProperty('display', 'none', 'important');
    }
    if (ask.length) say('math', { list: ask });
  };
  rt.math = (set) => {
    for (const key in set) mathSet.set(key, set[key]);
    setMath();
  };
  let hiding;
  new MutationObserver(() => {
    cancelAnimationFrame(hiding);
    hiding = requestAnimationFrame(() => { hideTheirs(); setMath(); });
    // When the page last changed, so that one still at work (an agent answering) is not put to sleep.
    rt.changed = Date.now();
    clearTimeout(settle);
    settle = setTimeout(() => say('settled', {}), 2500);
    clearTimeout(repaint);
    repaint = setTimeout(paint, 400);
  }).observe(document.body, { childList: true, subtree: true, characterData: true });
  setMath();
  document.addEventListener(
    'click',
    (e) => {
      if (!rt.ranges.length || !getSelection().isCollapsed) return;
      const spot = document.caretRangeFromPoint(e.clientX, e.clientY);
      if (!spot) return;
      for (const mark of rt.ranges) {
        if (!mark.range.isPointInRange(spot.startContainer, spot.startOffset)) continue;
        const box = mark.range.getBoundingClientRect();
        say('mark', { id: mark.id, branch: mark.branch, x: box.left, y: box.top, w: box.width, h: box.height, px: e.clientX, py: e.clientY });
        break;
      }
    },
    true,
  );
})()`;

/**
 * On the web agents' sites, folds away the list of past conversations when a page is first shown,
 * so the panel holds the conversation itself. It presses the site's own control, once the list has
 * appeared; the user can open the list again and it stays open.
 */
const FOLD_LIST = `(() => {
  let tries = 0;
  const go = () => {
    const open = [...document.querySelectorAll('[data-testid="sidebar"], aside, mat-sidenav, nav')].find((el) => {
      const box = el.getBoundingClientRect();
      return box.width > 150 && box.width < 500 && box.x > -2 && box.x < 5 && box.height > 300;
    });
    const control =
      document.querySelector('button[aria-label="Hide sidebar"], button[aria-label="Close sidebar"], [data-testid="close-sidebar-button"]') ||
      (open && open.tagName === 'MAT-SIDENAV' ? document.querySelector('button[aria-label="Main menu"]') : null);
    if (open && control) return control.click();
    if (++tries < 14) setTimeout(go, 500);
  };
  go();
})()`;

/** The web agents a passage can be taken to. The passage is typed into the agent's box once its page is up. */
export const WEB_AGENTS: Record<string, { name: string; url: string }> = {
  claude: { name: 'Claude', url: 'https://claude.ai/new' },
  chatgpt: { name: 'ChatGPT', url: 'https://chatgpt.com/' },
  gemini: { name: 'Gemini', url: 'https://gemini.google.com/app' },
  copilot: { name: 'Copilot', url: 'https://copilot.microsoft.com/' },
};
const ZOOM_KEY = 'rt.webZoom';
/** How large pages in web panels are shown, as a share of their natural size. */
export const webZoom = () => {
  const saved = Number(localStorage.getItem(ZOOM_KEY));
  return saved >= 0.5 && saved <= 1.5 ? saved : 0.75;
};
/** Announced when the size is changed, so that pages already open take it at once. */
const ZOOM_CHANGED = 'rt-web-zoom';
export const setWebZoom = (value: number) => {
  localStorage.setItem(ZOOM_KEY, String(value));
  window.dispatchEvent(new Event(ZOOM_CHANGED));
};
const SLEEP_KEY = 'rt.webSleep';
/** After how many minutes out of view a web panel's page is unloaded to free memory; 0 for never. */
export const webSleep = () => {
  const saved = localStorage.getItem(SLEEP_KEY);
  const minutes = saved === null ? NaN : Number(saved);
  return Number.isFinite(minutes) && minutes >= 0 ? minutes : 15;
};
export const setWebSleep = (minutes: number) => localStorage.setItem(SLEEP_KEY, String(minutes));
/** A page that changed this recently is taken to be busy, and left awake a while longer. */
const BUSY_FOR = 2 * 60 * 1000;
const AGENT_KEY = 'rt.webAgent';
/** The agent a selection is taken to: one of the web agents, or 'chat' for the app's own chat panel. */
export const webAgent = () => {
  const saved = localStorage.getItem(AGENT_KEY) ?? 'copilot';
  return saved in WEB_AGENTS || saved === 'chat' ? saved : 'copilot';
};
/** Which agent a page is, by its address: a question asked from an agent's page goes to the same agent. */
export const agentOf = (url: string | undefined): string | undefined => {
  let host = '';
  try {
    host = new URL(url ?? '').host;
  } catch {
    return undefined;
  }
  if (/(^|\.)claude\.ai$/.test(host)) return 'claude';
  if (/(^|\.)(chatgpt\.com|openai\.com)$/.test(host)) return 'chatgpt';
  if (/(^|\.)gemini\.google\.com$/.test(host)) return 'gemini';
  if (/copilot\.|(^|\.)m365\.cloud\.microsoft$/.test(host)) return 'copilot';
  return undefined;
};
export const setWebAgent = (id: string) => localStorage.setItem(AGENT_KEY, id);

/** What an agent is given along with the question: the paper or page the passage is from, as a file. */
export interface Attachment {
  name: string;
  type: string;
  data: ArrayBuffer;
  /** Where the same thing is on the web, to give in the file's place to a page that will not take it. */
  link?: string;
}

// What a new agent panel starts with, waiting for its page to be up, by panel.
const opening = new Map<string, { text: string; files: Attachment[]; send: boolean }>();
/**
 * Notes the message, and the file to go with it, that a new agent panel should start with. Sent at
 * once unless `send` is false: then it is left in the box, with the file, for the reader to add to.
 */
export function startWith(nodeId: string, text: string, files: Attachment[] = [], send = true) {
  opening.set(nodeId, { text, files, send });
}

const base64 = (data: ArrayBuffer) => {
  const bytes = new Uint8Array(data);
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
};
/**
 * Hands the page's message box files, and waits to see them taken: the page shows a file's name
 * once it has it. Pasting is tried first. A page that acts on the paste is given no second copy
 * another way: if it then shows no name, the answer is 'unsure'. Otherwise the page's own file
 * chooser is given them (one that accepts that kind of file), then they are dropped on the box.
 * Resolves to how they were taken, or 'none' when the page shows none of them.
 */
const attachFiles = (files: Attachment[]) => `(async () => {
  const made = [];
  for (const [name, type, data] of ${JSON.stringify(files.map((f) => [f.name, f.type, base64(f.data)]))}) {
    const raw = atob(data);
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
    made.push(new File([bytes], name, { type }));
  }
  const carry = () => {
    const carried = new DataTransfer();
    for (const file of made) carried.items.add(file);
    return carried;
  };
  // A page shows the name of a file it has taken, often cut short: the start of the name is looked for.
  const stems = made.map((f) => f.name.replace(/\.[a-z]+$/, '').slice(0, 14).toLowerCase());
  const shown = () => {
    const said = (document.body.innerText + ' ' + [...document.querySelectorAll('[title], [aria-label], img[alt]')].map((el) => (el.getAttribute('title') || '') + ' ' + (el.getAttribute('aria-label') || '') + ' ' + (el.getAttribute('alt') || '')).join(' ')).toLowerCase();
    return stems.some((stem) => said.includes(stem));
  };
  const wait = async (ms) => {
    for (let waited = 0; waited < ms; waited += 250) {
      if (shown()) return true;
      await new Promise((done) => setTimeout(done, 250));
    }
    return shown();
  };
  let box = document.activeElement || document.body;
  while (box.shadowRoot && box.shadowRoot.activeElement) box = box.shadowRoot.activeElement;
  const acted = !box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: carry(), bubbles: true, cancelable: true }));
  if (await wait(acted ? 9000 : 2500)) return 'pasted';
  if (acted) return 'unsure';
  // A chooser for pictures only would refuse a paper, and say so to the reader.
  const takes = (input) => {
    const kinds = (input.getAttribute('accept') || '').split(',').map((kind) => kind.trim().toLowerCase()).filter(Boolean);
    return !kinds.length || made.every((file) => kinds.some((kind) => (kind.startsWith('.') ? file.name.toLowerCase().endsWith(kind) : kind.endsWith('/*') ? file.type.startsWith(kind.slice(0, -1)) : file.type === kind)));
  };
  for (const input of [...document.querySelectorAll('input[type="file"]')].filter(takes).slice(0, 2)) {
    try {
      input.files = carry().files;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
    } catch {
      continue;
    }
    if (await wait(4000)) return 'chosen';
  }
  for (const type of ['dragenter', 'dragover', 'drop']) box.dispatchEvent(new DragEvent(type, { dataTransfer: carry(), bubbles: true, cancelable: true }));
  if (await wait(4000)) return 'dropped';
  return 'none';
})()`;

/**
 * Finds the page's message box: an editor (of whatever element: a div, a span, one marked as a
 * text box), else a plain text area. Looked for inside the page's own components too (their
 * shadow trees), where some agents keep theirs. The one seen, and lowest on the page, is taken.
 */
const FIND_BOX = `(() => {
  const all = (root, found = []) => {
    for (const el of root.querySelectorAll('*')) {
      if (el.matches('[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], textarea')) found.push(el);
      if (el.shadowRoot) all(el.shadowRoot, found);
    }
    return found;
  };
  const seen = (el) => el.getBoundingClientRect().width > 20 && el.getBoundingClientRect().height > 10 && !el.readOnly && !el.disabled;
  const boxes = all(document).filter(seen);
  const lowest = (list) => list.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top)[0];
  return lowest(boxes.filter((el) => el.tagName !== 'TEXTAREA')) || lowest(boxes.filter((el) => el.tagName === 'TEXTAREA'));
})()`;
/** How much is written in the page's message box. */
const BOX_LENGTH = `(() => {
  const box = ${FIND_BOX};
  return box ? (box.value ?? box.innerText).trim().length : -1;
})()`;

/** Puts the cursor in the page's message box, with anything already there selected so that typing replaces it, and says whether it did. */
const FOCUS_BOX = `(() => {
  const box = ${FIND_BOX};
  if (!box) return false;
  box.focus();
  if (box.tagName === 'TEXTAREA') box.select();
  else {
    const all = document.createRange();
    all.selectNodeContents(box);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(all);
  }
  return true;
})()`;

/** Puts the cursor at the end of what is written in the page's message box, and says whether there is a box. */
const FOCUS_END = `(() => {
  const box = ${FIND_BOX};
  if (!box) return false;
  box.focus();
  if (box.tagName === 'TEXTAREA') box.setSelectionRange(box.value.length, box.value.length);
  else {
    const end = document.createRange();
    end.selectNodeContents(box);
    end.collapse(false);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(end);
  }
  return true;
})()`;

// The agent panels now showing a page, by panel: each can be handed text for its message box.
const boxes = new Map<string, (text: string) => Promise<boolean>>();
// The agent panels now showing a page, by panel: each can describe how its page is laid out.
const layouts = new Map<string, () => Promise<unknown>>();
/**
 * How an agent's page is built down its left side and around its message box: element names,
 * sizes and counts only, never what is written in the page. For putting right what the app does
 * to a page that only its reader can see signed in.
 */
const LAYOUT = `(() => {
  const name = (el) => el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + (typeof el.className === 'string' && el.className ? '.' + el.className.trim().split(/\\s+/).slice(0, 4).join('.') : '').slice(0, 90);
  const shape = (el, depth) => {
    const box = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    return { el: name(el), depth, role: el.getAttribute('role'), test: el.getAttribute('data-testid'), x: Math.round(box.left), y: Math.round(box.top), w: Math.round(box.width), h: Math.round(box.height), position: style.position, display: style.display, buttons: el.querySelectorAll('button, a[href], [role="button"]').length, shadow: !!el.shadowRoot };
  };
  const left = [];
  const walk = (root, depth) => {
    for (const el of root.children) {
      if (left.length >= 60 || ['SCRIPT', 'STYLE', 'LINK'].includes(el.tagName)) continue;
      const box = el.getBoundingClientRect();
      if (box.width && box.left <= 8 && box.height >= innerHeight * 0.4) left.push(shape(el, depth));
      if ((box.width && box.left <= 120) || getComputedStyle(el).display === 'contents') walk(el, depth + 1);
      if (el.shadowRoot) walk(el.shadowRoot, depth + 1);
    }
  };
  if (document.body) walk(document.body, 0);
  const editors = [...document.querySelectorAll('[contenteditable], textarea')].slice(0, 6).map((el) => shape(el, -1));
  return { host: location.host, path: location.pathname.split('/').slice(0, 2).join('/'), view: [innerWidth, innerHeight], frames: document.querySelectorAll('iframe').length, tucked: !!document.querySelector('[data-rt-rail]'), left, editors };
})()`;
/** A report of how each agent's page now open is laid out, as text to hand on. */
export async function layoutReport(): Promise<string> {
  const said: unknown[] = [];
  for (const describe of layouts.values()) said.push(await describe().catch((e) => ({ failed: String(e) })));
  return JSON.stringify(said);
}
/** Why the last passage could not be typed into a panel's page, in a few words, with the page's address: said to the reader. */
export let typeFailure = '';
/**
 * Types text into the message box of an agent's page already open in a panel, after what is there,
 * without sending it. 'absent' when the panel has no page up (asleep, or still loading), 'nobox'
 * when the page has no message box to be found.
 */
export async function typeInto(nodeId: string, text: string): Promise<'typed' | 'absent' | 'nobox'> {
  const type = boxes.get(nodeId);
  if (!type) return 'absent';
  try {
    return (await type(text)) ? 'typed' : 'nobox';
  } catch (e) {
    typeFailure = `the page would not run the app's step (${String(e instanceof Error ? e.message : e).slice(0, 120)})`;
    return 'absent';
  }
}

/** Makes an agent's page sit in the app as one of its panels: on white, like the rest. */
const AGENT_LOOK = `
  html, body, #root, main { background: #ffffff !important; }
  :root, [data-theme] { --bg-000: 0 0% 100% !important; --bg-100: 0 0% 100% !important; --bg-200: 0 0% 100% !important; }
`;

/** Raindrop, where the reader keeps what there is to read: its list, and its form for saving a page. */
export const RAINDROP = 'https://app.raindrop.io/';
/**
 * Asks for Raindrop's form for saving a page. The app shows it in a small window of its own (App),
 * signed in as the Raindrop panel is: they are the same browser inside the app.
 */
export const saveToRaindrop = (url: string, title: string) =>
  // In the browser itself the form is a small window of the browser's, signed in as the reader is there.
  isExtension
    ? void window.open(`${RAINDROP}add?link=${encodeURIComponent(url)}&title=${encodeURIComponent(title)}`, '_blank', 'width=460,height=640')
    : window.dispatchEvent(new CustomEvent('rt-raindrop-save', { detail: `${RAINDROP}add?link=${encodeURIComponent(url)}&title=${encodeURIComponent(title)}` }));

const STARTS = [
  ['Claude', 'https://claude.ai/'],
  ['ChatGPT', 'https://chatgpt.com/'],
  ['Gemini', 'https://gemini.google.com/'],
  ['Copilot', 'https://copilot.microsoft.com/'],
  ['Google', 'https://www.google.com/'],
];

/** Words typed where an address goes are searched for. */
const destination = (typed: string) => {
  const text = typed.trim();
  return /^https?:\/\//i.test(text) || /^[^\s/]+\.[a-z]{2,}(\/\S*)?$/i.test(text) || /^localhost(:\d+)?/i.test(text) ? addressOf(text) : `https://www.google.com/search?q=${encodeURIComponent(text)}`;
};

/**
 * A real browser in a panel, in the desktop app: any site, signed in, with its scripts running.
 * The panel remembers the page it is on, and takes the page's title as its own.
 */
interface Props {
  node: TreeNode;
  marks: Mark[];
  onOpen: (childId: string, at: DOMRect) => void;
  onHighlight: (id: string, at: DOMRect) => void;
  /** A link in the page asked for a new tab: it is opened beside the page instead. */
  onLink: (url: string) => void;
  /**
   * The page turned out to be a PDF: it belongs in the app's own reader, where it can be marked.
   * `here` says that this panel has no page to go back to, so the paper takes the panel itself.
   */
  onPdf: (url: string, here: boolean) => void;
  /** Where in the panel's header the address bar goes, so that it does not take a row of its own. */
  barSlot: HTMLElement | null;
}

export function LiveWeb({ node, marks, onOpen, onHighlight, onLink, onPdf, barSlot }: Props) {
  const view = useRef<Browser | null>(null);
  // The address the browser starts at. Later moves happen inside it and are only recorded.
  const [start] = useState(node.web?.url ?? '');
  const [begun, setBegun] = useState(!!start);
  // Where the browser is first pointed. It must not follow the page's address afterwards: the
  // browser moves by itself, and being pointed again at where it already is would reload it.
  const [first, setFirst] = useState(start);
  const [typed, setTyped] = useState(start);
  const [, redraw] = useState(0);
  const latest = useRef(node);
  latest.current = node;
  // The marks belong to the page they were made on. With marks, the panel stays that page's even
  // when the browser moves on, and says so.
  // A panel out of view for a while is put to sleep: its page is unloaded, freeing the memory and
  // the process it held, and loaded again at the same address when the panel is next in view.
  const [asleep, setAsleep] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = holder.current;
    if (!el || !begun) return;
    let timer = 0;
    let inView = true;
    // Whether the panel really is on screen, measured there and then: what the watcher last said is not trusted alone.
    const onScreen = () => {
      const box = el.getBoundingClientRect();
      return box.width > 0 && box.height > 0 && box.bottom > 0 && box.right > 0 && box.top < window.innerHeight && box.left < window.innerWidth;
    };
    const later = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => void sleep(), BUSY_FOR);
    };
    const sleep = async () => {
      if (inView) return;
      // A panel being read is never put to sleep, whatever was last heard of it.
      if (onScreen()) return later();
      // Not while the page is still changing (an agent answering), or about to be given a message.
      let quiet = Infinity;
      try {
        quiet = (await view.current?.executeJavaScript<number>('window.__rt ? Date.now() - window.__rt.changed : 1e12')) ?? Infinity;
      } catch {
        // No page to ask: nothing is lost by sleeping.
      }
      if (inView) return;
      if (quiet < BUSY_FOR || opening.has(latest.current.id) || onScreen()) return later();
      setAsleep(true);
    };
    const watcher = new IntersectionObserver((entries) => {
      // Several reports can come at once, oldest first: the newest is how things stand.
      inView = entries[entries.length - 1].isIntersecting;
      clearTimeout(timer);
      if (inView) return setAsleep(false);
      const after = webSleep();
      if (after > 0) timer = window.setTimeout(() => void sleep(), after * 60 * 1000);
    });
    watcher.observe(el);
    return () => {
      watcher.disconnect();
      clearTimeout(timer);
    };
  }, [begun]);
  // Waking loads the page the panel was on when it went to sleep.
  useEffect(() => {
    if (asleep) pageReady.current = false;
    else setFirst((was) => latest.current.web?.url || was);
  }, [asleep]);
  const [away, setAway] = useState(false);
  // Files that could not be handed to an agent's page, by name: said above the page until dismissed.
  const [unattached, setUnattached] = useState<{ files: string; unsure: boolean } | null>(null);
  // Where the passages of this page's branches are, so that the lines to their panels have somewhere to start.
  const [places, setPlaces] = useState<{ id: string; x: number; y: number; w: number; h: number }[]>([]);
  const zoom = useRef(1);
  const gone = useRef(false);
  const pageReady = useRef(false);
  const kept = marks.filter((m) => !m.hidden);
  const talk = useRef({ kept, onOpen, onHighlight, onLink, onPdf });
  talk.current = { kept, onOpen, onHighlight, onLink, onPdf };
  const drawn = kept.map((m) => `${m.id}:${m.start}:${m.color ?? m.tint ?? ''}`).join('|');
  const draw = () => {
    const list = talk.current.kept.map((m) => ({ id: m.id, start: m.start, quote: m.quote ?? '', color: m.color ?? m.tint ?? '#ffe58a', branch: !m.color })).filter((m) => m.quote);
    // The browser refuses outright until its first page is ready; the marks are drawn then.
    if (!pageReady.current) return;
    try {
      void view.current?.executeJavaScript(`window.__rt && window.__rt.draw(${JSON.stringify(list)})`).catch(() => undefined);
    } catch {
      // Not ready after all.
    }
  };
  useEffect(draw, [drawn]);

  useEffect(() => {
    const el = view.current;
    if (!el) return;
    const same = (a: string, b: string) => a.split('#')[0] === b.split('#')[0];
    const moved = () => {
      const url = el.getURL();
      // Once the panel has moved on, the same paper may be asked for again.
      if (url !== handed) handed = '';
      setTyped(url);
      redraw((n) => n + 1);
      const home = latest.current.web?.url ?? '';
      // A panel with marks keeps the page they are on as its own.
      const left = talk.current.kept.length > 0 && !!home && !same(home, url);
      gone.current = left;
      setAway(left);
      if (!left) void record(url, undefined);
    };
    // A PDF shown by the browser's own viewer cannot be marked. It is handed to the app's reader:
    // beside the page the link was on, which the panel goes back to, or in this panel's place when
    // the PDF is all the panel has shown.
    let handed = '';
    let over = false;
    const paper = async () => {
      const url = el.getURL();
      if (url === handed || !/^https?:/.test(url)) return;
      let pdf = false;
      try {
        pdf = (await el.executeJavaScript<string>('document.contentType')) === 'application/pdf';
      } catch {
        // No page to ask.
      }
      if (!pdf || el.getURL() !== url) return;
      handed = url;
      const back = el.canGoBack();
      if (back) el.goBack();
      // When the panel itself becomes the reader, nothing more is recorded of the browser, and
      // what was being recorded is let finish first.
      else over = true;
      window.setTimeout(() => talk.current.onPdf(url, !back), back ? 0 : 200);
    };
    // Each page is given the script that reports selections and draws marks, then its marks.
    const ready = () => {
      pageReady.current = true;
      void paper();
      void el
        .executeJavaScript(IN_PAGE)
        .then(draw)
        .catch(() => undefined);
      // Sites are laid out for a full window; in a panel they read better smaller. The size is the user's to set.
      zoom.current = webZoom();
      el.setZoomFactor(zoom.current);
      // The icon the page names for itself: the tab of a session that reads this site carries it.
      if (tabbed)
        void el
          .executeJavaScript(PAGE_ICON)
          .then((icon) => noteSiteIcon(el.getURL(), icon))
          .catch(() => undefined);
      if (AGENT_SITE.test(el.getURL())) {
        void el.executeJavaScript(FOLD_LIST).catch(() => undefined);
        void el.insertCSS(AGENT_LOOK).catch(() => undefined);
        // Copilot keeps a strip of buttons down its left side: tucked away until the pointer is at that edge.
        if (agentOf(el.getURL()) === 'copilot') void el.executeJavaScript(TUCK_RAIL).catch(() => undefined);
      }
      // A panel opened to ask about a passage starts with the passage in the agent's box, ready for the question.
      const begin = opening.get(latest.current.id);
      if (begin && AGENT_SITE.test(el.getURL())) {
        opening.delete(latest.current.id);
        const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));
        // The box appears a moment after the page: it is looked for until found. Then the file is
        // handed over, the message typed, and Enter pressed. A site does not send while a file is
        // still going up, so Enter is pressed again until the box has emptied.
        void (async () => {
          try {
            for (let tries = 0; tries < 24; tries++) {
              await pause(500);
              if (await el.executeJavaScript<boolean>(FOCUS_BOX)) break;
              if (tries === 23) return;
            }
            el.focus();
            // The message is typed first, so that something is seen at once; the file follows.
            // A box that has only just appeared may not take typing yet: it is typed until it is seen there.
            for (let tries = 0; tries < 10; tries++) {
              await el.insertText(begin.text).catch(() => undefined);
              await pause(300);
              if ((await el.executeJavaScript<number>(BOX_LENGTH).catch(() => 0)) > 0) break;
              await el.executeJavaScript(FOCUS_BOX).catch(() => false);
              el.focus();
            }
            let attached = 'pasted';
            if (begin.files.length) {
              await el.executeJavaScript(FOCUS_END).catch(() => false);
              // A page that does not answer in time has not taken the file either.
              attached = await el.executeJavaScript<string>(attachFiles(begin.files)).catch(() => 'none');
              // A page that takes no file is told where the same thing is on the web, when it is there.
              const links = begin.files.flatMap((f) => (f.link ? [f.link] : []));
              if (attached === 'none' && links.length) {
                await el.executeJavaScript(FOCUS_BOX).catch(() => false);
                el.focus();
                await el.insertText(`I am reading ${links.join(' and ')} . ${begin.text.replace(/^The attached files? (is|are) what I am reading[^.]*\.\s*/, '')}`).catch(() => undefined);
                attached = 'linked';
              }
              await el.executeJavaScript(FOCUS_END).catch(() => false);
              el.focus();
            }
            // Without what is being read the question would be asked about nothing: it is left in
            // the box, unsent, and the reader is told.
            if (attached === 'none' || attached === 'unsure') return setUnattached({ files: begin.files.map((f) => f.name).join(', '), unsure: attached === 'unsure' });
            if (!begin.send) return;
            for (let tries = 0; tries < 12; tries++) {
              await pause(tries ? 2000 : 700);
              if ((await el.executeJavaScript<number>(BOX_LENGTH)) <= 0) return;
              for (const type of ['keyDown', 'char', 'keyUp'] as const) el.sendInputEvent({ type, keyCode: 'Enter' });
            }
          } catch {
            // The page went away.
          }
        })();
      }
    };
    // The page's text is kept for the model: a conversation about this page is given it.
    const keepText = async () => {
      const url = latest.current.web?.url;
      if (!url || !same(url, el.getURL())) return;
      try {
        const text = await el.executeJavaScript<string>('document.body ? document.body.innerText.slice(0, 400000) : ""');
        if (text) await db.files.put({ fingerprint: `web:${url}`, data: new ArrayBuffer(0), text: [text] });
      } catch {
        // The page was gone before it could be read.
      }
    };
    const heard = (e: Event) => {
      const message = (e as Event & { message?: string }).message ?? '';
      if (!message.startsWith('__rt__')) return;
      const said = JSON.parse(message.slice(6));
      const at = el.getBoundingClientRect();
      // The pointer's place in the page, as a place in the window.
      if (typeof said.px === 'number') notePointer(at.x + said.px * zoom.current, at.y + said.py * zoom.current);
      if (said.kind === 'selection') {
        if (said.none) return void window.dispatchEvent(new CustomEvent(FRAME_SELECTION, { detail: null }));
        void keepText();
        window.dispatchEvent(
          new CustomEvent(FRAME_SELECTION, {
            detail: {
              nodeId: latest.current.id,
              messageId: WEB_KEY,
              start: said.start,
              end: said.end,
              quote: said.quote,
              x: Math.min(Math.max(at.x + said.x * zoom.current, 200), window.innerWidth - 200),
              y: Math.min(Math.max(at.y + said.y * zoom.current + 8, 60), window.innerHeight - 60),
              clear: () => void el.executeJavaScript('getSelection().removeAllRanges()').catch(() => undefined),
            },
          }),
        );
      }
      // An agent's page has gone quiet: its conversation is read and kept in the session, so that
      // its words are in the workspace and not on the agent's site alone. Only the panel's own
      // conversation is kept, not one wandered to from it.
      if (said.kind === 'settled' && AGENT_SITE.test(el.getURL()) && !gone.current) {
        const id = latest.current.id;
        const url = el.getURL();
        void el
          .executeJavaScript<Turn[] | null>(READ_CONVERSATION)
          .then((turns) => {
            if (!turns || el.getURL() !== url) return;
            const agent = Object.values(WEB_AGENTS).find((a) => new URL(a.url).hostname === new URL(url).hostname)?.name ?? (/copilot|m365/.test(new URL(url).hostname) ? 'Copilot' : 'Agent');
            return keepConversation(id, turns, agent);
          })
          .catch(() => undefined);
      }
      // Formulas the page left as their source: set here, and handed back to be shown.
      if (said.kind === 'math') {
        const set: Record<string, string> = {};
        for (const { key, tex, display } of said.list as { key: string; tex: string; display: boolean }[]) {
          try {
            set[key] = katex.renderToString(tex, { output: 'mathml', displayMode: display, throwOnError: true });
          } catch {
            set[key] = '';
          }
        }
        void el.executeJavaScript(`window.__rt && window.__rt.math(${JSON.stringify(set)})`).catch(() => undefined);
      }
      if (said.kind === 'places') {
        const scale = zoom.current;
        setPlaces(said.list.map((p: { id: string; x: number; y: number; w: number; h: number }) => ({ id: p.id, x: p.x * scale, y: p.y * scale, w: p.w * scale, h: p.h * scale })));
        // The lines are redrawn when something scrolls; this counts as that.
        requestAnimationFrame(() => el.dispatchEvent(new Event('scroll', { bubbles: true })));
      }
      if (said.kind === 'mark') {
        const box = new DOMRect(at.x + said.x * zoom.current, at.y + said.y * zoom.current, said.w * zoom.current, said.h * zoom.current);
        if (said.branch) talk.current.onOpen(said.id, box);
        else talk.current.onHighlight(said.id, box);
      }
    };
    // A title belongs to the page shown, which is this panel's own page only while it has not been left.
    const named = (e: Event) => {
      if (!gone.current) void record(el.getURL(), (e as Event & { title?: string }).title);
    };
    // The node follows the browser: its address, and its title while it is still named after its page.
    const record = async (url: string, title?: string) => {
      const now = await db.nodes.get(latest.current.id);
      if (over || !now?.web || !/^https?:/.test(url)) return;
      const wasNamed = !now.title || now.title === 'Web page' || now.title === now.web.title || now.title === now.web.url;
      const nextTitle = title ?? (now.web.url === url ? now.web.title : undefined);
      if (now.web.url === url && now.web.title === nextTitle) return;
      const shown = wasNamed ? nextTitle ?? url : now.title;
      await putNode({ ...now, web: { url, title: nextTitle }, title: shown });
      if (wasNamed && !now.parentId) {
        const session = await db.sessions.filter((s) => s.rootNodeId === now.id && !s.deleted).first();
        if (session && session.title !== shown) await putSession({ ...session, title: shown });
      }
    };
    // Whether there is a page to go back or forward to is known once the page has settled.
    const settled = () => {
      void paper();
      redraw((n) => n + 1);
      void keepText();
    };
    // A press inside the page tells the columns that this panel is the one in use.
    const used = () => el.dispatchEvent(new CustomEvent('rt-activate', { bubbles: true }));
    // The size is given again whenever the page moves on, since a site can come with a size of its
    // own remembered, and whenever the setting changes.
    const resize = () => {
      if (!pageReady.current) return;
      zoom.current = webZoom();
      try {
        el.setZoomFactor(zoom.current);
      } catch {
        // Not ready.
      }
    };
    boxes.set(latest.current.id, async (text) => {
      const where = (() => {
        try {
          return new URL(el.getURL()).host;
        } catch {
          return 'no page';
        }
      })();
      typeFailure = `the page was not ready (${where})`;
      if (!pageReady.current) return false;
      typeFailure = `no message box was found (${where})`;
      if (!(await el.executeJavaScript<boolean>(FOCUS_END))) return false;
      typeFailure = `the message box did not take the text (${where})`;
      el.focus();
      // A box that took focus a moment late is tried once more. Only text that is seen in the box counts as typed.
      for (let tries = 0; tries < 2; tries++) {
        const before = await el.executeJavaScript<number>(BOX_LENGTH);
        await el.insertText(text);
        await new Promise((done) => setTimeout(done, 250));
        if ((await el.executeJavaScript<number>(BOX_LENGTH)) > before) return true;
        await el.executeJavaScript(FOCUS_END);
        el.focus();
      }
      return false;
    });
    const mine = latest.current.id;
    // The app says when a page asked for a new tab, and which page: this panel answers for its own.
    const linked = (e: Event) => {
      const { from, url } = (e as CustomEvent<{ from: number; url: string }>).detail;
      try {
        if (el.getWebContentsId() === from) talk.current.onLink(url);
      } catch {
        // Not ready: the link was not from this page.
      }
    };
    window.addEventListener('rt-open-link', linked);
    el.addEventListener('did-navigate', resize);
    window.addEventListener(ZOOM_CHANGED, resize);
    el.addEventListener('focus', used);
    el.addEventListener('dom-ready', ready);
    el.addEventListener('console-message', heard);
    el.addEventListener('did-stop-loading', settled);
    el.addEventListener('did-navigate', moved);
    el.addEventListener('did-navigate-in-page', moved);
    el.addEventListener('page-title-updated', named);
    layouts.set(mine, () => (AGENT_SITE.test(el.getURL()) ? el.executeJavaScript(LAYOUT) : Promise.resolve({ page: 'not an agent' })));
    return () => {
      boxes.delete(mine);
      layouts.delete(mine);
      window.removeEventListener('rt-open-link', linked);
      el.removeEventListener('did-stop-loading', settled);
      el.removeEventListener('did-navigate', resize);
      window.removeEventListener(ZOOM_CHANGED, resize);
      el.removeEventListener('focus', used);
      el.removeEventListener('dom-ready', ready);
      el.removeEventListener('console-message', heard);
      el.removeEventListener('did-navigate', moved);
      el.removeEventListener('did-navigate-in-page', moved);
      el.removeEventListener('page-title-updated', named);
    };
  }, [begun, asleep]);

  const go = (url: string) => {
    if (!url) return;
    setTyped(url);
    if (!begun) {
      void putNode({ ...latest.current, web: { url } });
      setFirst(url);
      setBegun(true);
    } else void view.current?.loadURL(url);
  };
  const can = (what: 'canGoBack' | 'canGoForward') => {
    try {
      return !!view.current?.[what]();
    } catch {
      return false; // the browser is not ready yet
    }
  };

  // An agent's page is a conversation, not somewhere to browse from: it keeps its name, and of the
  // bar only the way back, forward and to load again (its settings and other pages lead away from the chat).
  const agentPage = begun && AGENT_SITE.test(typed || start);
  const BAR = (
    <form
      className={agentPage ? 'web-bar agent' : 'web-bar'}
      onSubmit={(e) => {
        e.preventDefault();
        go(destination(typed));
      }}
    >
      <button type="button" className="btn" disabled={!can('canGoBack')} title="Back" aria-label="Back" onClick={() => view.current?.goBack()}>‹</button>
      <button type="button" className="btn" disabled={!can('canGoForward')} title="Forward" aria-label="Forward" onClick={() => view.current?.goForward()}>›</button>
      <button type="button" className="btn" disabled={!begun} title="Reload" aria-label="Reload" onClick={() => view.current?.reload()}>⟳</button>
      <input hidden={agentPage} aria-label="Address or search" value={typed} placeholder="Search, or type an address" spellCheck={false} autoCapitalize="off" autoFocus={!begun} onFocus={(e) => e.target.select()} onChange={(e) => setTyped(e.target.value)} />
      <button
        type="button"
        className="btn"
        hidden={agentPage}
        disabled={!begun || !/^https?:/.test(typed)}
        title="Save this page to Raindrop"
        aria-label="Save this page to Raindrop"
        onClick={() => saveToRaindrop(view.current?.getURL() || typed, view.current?.getTitle() || latest.current.title)}
      >
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round"><path d="M4.7 12.5a2.9 2.9 0 01-.5-5.76 3.9 3.9 0 017.5-.5 3.15 3.15 0 01-.4 6.26z" /></svg>
      </button>
    </form>
  );
  return (
    <div className="live-web" ref={holder}>
      {barSlot && createPortal(BAR, barSlot)}
      {away && (
        <div className="live-web-away" role="status">
          This panel's highlights are on another page.
          <button type="button" className="btn" onClick={() => void view.current?.loadURL(latest.current.web?.url ?? '')}>Back to that page</button>
        </div>
      )}
      {unattached && (
        <div className="live-web-away" role="status">
          {unattached.unsure
            ? `Nothing was sent yet: check that the file (${unattached.files}) is attached, then press Enter.`
            : `This page did not take the file (${unattached.files}), so nothing was sent. Attach it yourself, then send your question.`}
          <button type="button" className="btn" onClick={() => setUnattached(null)}>Dismiss</button>
        </div>
      )}
      {begun && asleep ? (
        <div className="live-web-asleep" role="status">
          <strong>{latest.current.web?.title ?? latest.current.title}</strong>
          <span>Asleep to save memory. It loads again when this panel is in view.</span>
        </div>
      ) : begun ? (
        <div className="live-web-stage">
          {createElement(VIEW_TAG, { ref: view, className: 'live-web-view', src: first, partition: 'persist:web', allowpopups: 'true' })}
          {/* Stand-ins for the passages inside the page, which the app cannot reach into: the lines to branch panels start from these. */}
          {places.map((p) => (
            <mark key={p.id} data-child={p.id} className="ghost" style={{ left: p.x, top: p.y, width: p.w, height: p.h }} />
          ))}
        </div>
      ) : (
        <div className="live-web-start">
          <p className="hint">Type an address or a search above, or start from one of these.</p>
          <div className="field-row">
            {STARTS.map(([name, url]) => (
              <button key={url} type="button" className="btn" onClick={() => go(url)}>{name}</button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
