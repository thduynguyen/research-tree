// Runs in every page, and does nothing unless the page is shown as a panel directly inside a page
// of a browser extension (Research Tree). There it is the app's hands and eyes in the page: it
// says where the page is and what it is called, passes on what the app's own in-page script says,
// and runs what the app asks (write a passage into a message box, read the conversation).
(() => {
  if (window === window.top || window.parent !== window.top) return;
  const host = location.ancestorOrigins && location.ancestorOrigins[0];
  if (!host || !host.startsWith('chrome-extension://')) return;
  const tell = (said) => {
    try {
      window.parent.postMessage({ rtPanel: said }, host);
    } catch {
      // Something that cannot be sent as it is.
    }
  };
  tell({ event: 'did-navigate', url: location.href });

  // The app's in-page script speaks through the console, as it does in the desktop app.
  const debug = console.debug;
  console.debug = function (...said) {
    if (typeof said[0] === 'string' && said[0].startsWith('__rt__')) return tell({ event: 'console-message', message: said[0] });
    return debug.apply(console, said);
  };

  const title = () => tell({ event: 'page-title-updated', title: document.title });
  const ready = () => {
    tell({ event: 'dom-ready', url: location.href });
    if (document.title) title();
    const head = document.querySelector('head');
    if (head) new MutationObserver(title).observe(head, { subtree: true, childList: true, characterData: true });
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true });
  else ready();
  const loaded = () => tell({ event: 'did-stop-loading', url: location.href });
  // A page the browser kept whole and brought back (Back, Forward) does not load again: it says so itself.
  window.addEventListener('pageshow', (e) => {
    if (!e.persisted) return;
    tell({ event: 'did-navigate', url: location.href });
    tell({ event: 'dom-ready', url: location.href });
    title();
    loaded();
  });
  if (document.readyState === 'complete') loaded();
  else window.addEventListener('load', loaded, { once: true });

  // A page that changes its address without loading anew.
  for (const how of ['pushState', 'replaceState']) {
    const was = history[how];
    history[how] = function (...args) {
      const out = was.apply(this, args);
      tell({ event: 'did-navigate-in-page', url: location.href, how: how === 'pushState' ? 'push' : 'replace' });
      return out;
    };
  }
  for (const what of ['popstate', 'hashchange']) window.addEventListener(what, () => tell({ event: 'did-navigate-in-page', url: location.href, how: 'pop' }));

  window.addEventListener('focus', () => tell({ event: 'focus' }));
  window.addEventListener('pointerdown', () => tell({ event: 'focus' }), true);

  // A link pressed with the right button: the app is told which, so that the menu's "Open in the
  // next column" opens it beside the panel it was pressed in.
  window.addEventListener(
    'contextmenu',
    (e) => {
      const link = e.target && e.target.closest && e.target.closest('a[href]');
      if (link && /^https?:/.test(link.href)) tell({ event: 'context-link', url: link.href });
    },
    true,
  );

  // A link that asks for a new tab opens beside its page, as a column.
  window.addEventListener(
    'click',
    (e) => {
      const link = e.target && e.target.closest && e.target.closest('a[href]');
      if (!link || e.defaultPrevented || e.button !== 0) return;
      const fresh = link.target === '_blank' || e.metaKey || e.ctrlKey;
      if (!fresh || !/^https?:/.test(link.href)) return;
      e.preventDefault();
      e.stopPropagation();
      tell({ event: 'open-link', url: link.href });
    },
    true,
  );

  window.addEventListener('message', async (e) => {
    if (e.source !== window.parent || e.origin !== host || !e.data || !e.data.rtAsk) return;
    const { id, code } = e.data.rtAsk;
    try {
      const value = await (0, eval)(code);
      try {
        window.parent.postMessage({ rtPanel: { reply: id, value } }, host);
      } catch {
        tell({ reply: id, value: undefined });
      }
    } catch (error) {
      tell({ reply: id, error: String(error) });
    }
  });
})();
