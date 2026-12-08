import { createElement, useEffect, useRef } from 'react';

const VAULT_KEY = 'rt.vaultUrl';
/** Where the reader's Bitwarden vault is: Bitwarden's own site unless another (the EU one, a server of one's own) is set. */
export const vaultUrl = () => {
  const saved = localStorage.getItem(VAULT_KEY) ?? '';
  return /^https:\/\/\S+$/.test(saved) ? saved : 'https://vault.bitwarden.com/';
};
export const setVaultUrl = (url: string) => localStorage.setItem(VAULT_KEY, url.trim());

interface Props {
  url: string;
  label: string;
  shown: boolean;
  /** The button that shows and hides it: a press there is the button's to handle. */
  toggle: string;
  onHide: () => void;
}

/**
 * A site in a small window that drops from the top strip, as a browser extension's does: here, the
 * password vault, to look a password up and copy it. Pressing anywhere else puts it away. It is put
 * away, not closed, so that the vault does not have to be unlocked again each time. Nothing is read
 * from the page or kept by the app.
 */
export function SitePopup({ url, label, shown, toggle, onHide }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const view = useRef<(HTMLElement & { setZoomFactor(factor: number): void }) | null>(null);
  const hide = useRef(onHide);
  hide.current = onHide;
  useEffect(() => {
    const el = view.current;
    const ready = () => el?.setZoomFactor(0.8);
    el?.addEventListener('dom-ready', ready);
    return () => el?.removeEventListener('dom-ready', ready);
  }, []);
  useEffect(() => {
    if (!shown) return;
    view.current?.focus();
    // A press elsewhere in the app, or the cursor going into another panel's page, puts it away.
    const away = (e: Event) => {
      const at = e.target as Element | null;
      if (e instanceof KeyboardEvent ? e.key !== 'Escape' : !at?.closest || box.current?.contains(at) || at.closest(toggle)) return;
      hide.current();
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('focus', away, true);
    document.addEventListener('keydown', away);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('focus', away, true);
      document.removeEventListener('keydown', away);
    };
  }, [shown, toggle]);
  return (
    <div className={shown ? 'site-popup' : 'site-popup away'} role="dialog" aria-label={label} aria-hidden={!shown} ref={box}>
      {createElement('webview', { ref: view, className: 'live-web-view', src: url, partition: 'persist:web', allowpopups: 'true' })}
    </div>
  );
}
