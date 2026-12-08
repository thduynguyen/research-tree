import { createElement, useEffect, useRef } from 'react';
import { IconButton } from './Icon';
import { RAINDROP, webZoom } from './LiveWeb';

interface Browser extends HTMLElement {
  getURL(): string;
  getWebContentsId(): number;
  goBack(): void;
  setZoomFactor(factor: number): void;
}

interface Props {
  /** A bookmark was chosen: its page is opened as a session of its own. */
  onOpen: (url: string) => void;
  onClose: () => void;
}

/**
 * The reader's Raindrop collection in a narrow panel at the side of the window, as its browser
 * extension shows it: somewhere to look through what was saved and pick something to read. It is
 * Raindrop's own site, signed in as the web panels are; a bookmark pressed in it opens as a session.
 */
export function RaindropPanel({ onOpen, onClose }: Props) {
  const view = useRef<Browser | null>(null);
  const open = useRef(onOpen);
  open.current = onOpen;
  useEffect(() => {
    const el = view.current;
    if (!el) return;
    // Where the panel last was inside Raindrop, to tell a bookmark being followed from a sign-in.
    let last = '';
    const ready = () => el.setZoomFactor(Math.min(webZoom(), 0.8));
    // A bookmark asks for a new tab: the app says so, and which page asked.
    const linked = (e: Event) => {
      const { from, url } = (e as CustomEvent<{ from: number; url: string }>).detail;
      try {
        if (el.getWebContentsId() === from) open.current(url);
      } catch {
        // Not ready: the link was not from this panel.
      }
    };
    // A bookmark set to open in place takes the panel off Raindrop: it is opened as a session
    // instead, and the panel goes back to the collection. Signing in also leaves the site, but
    // from the sign-in page, not from the collection.
    const moved = () => {
      const url = el.getURL();
      const inside = /^https:\/\/([^/]+\.)?raindrop\.io\//.test(url);
      if (!inside && /^https?:/.test(url) && last.startsWith(`${RAINDROP}my`)) {
        open.current(url);
        el.goBack();
      }
      if (inside) last = url;
    };
    window.addEventListener('rt-open-link', linked);
    el.addEventListener('dom-ready', ready);
    el.addEventListener('did-navigate', moved);
    el.addEventListener('did-navigate-in-page', moved);
    return () => {
      window.removeEventListener('rt-open-link', linked);
      el.removeEventListener('dom-ready', ready);
      el.removeEventListener('did-navigate', moved);
      el.removeEventListener('did-navigate-in-page', moved);
    };
  }, []);
  return (
    <aside className="drawer pane" aria-label="Raindrop">
      <header className="pane-head">
        <div className="pane-name"><span className="text">Raindrop</span></div>
        <div className="pane-actions">
          <IconButton icon="close" label="Close the Raindrop panel" onClick={onClose} />
        </div>
      </header>
      {createElement('webview', { ref: view, className: 'live-web-view', src: RAINDROP, partition: 'persist:web', allowpopups: 'true' })}
    </aside>
  );
}
