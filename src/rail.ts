/**
 * Tucks away the narrow strip of buttons an agent's page keeps down its left side (Copilot's has
 * its menu, search and history there), so that a narrow panel is all conversation. The strip
 * comes back while the pointer is at the panel's left edge, and goes again when the pointer
 * leaves it. Which element the strip is, is told by its shape: at the left edge, narrow, nearly
 * as tall as the page, and holding several buttons. A page without one is left as it is.
 * Run in the page; safe to run again.
 */
export const TUCK_RAIL = `(() => {
  if (window.__rtRail) return window.__rtRail();
  const STYLE = 'rt-rail-style';
  if (!document.getElementById(STYLE)) {
    const style = document.createElement('style');
    style.id = STYLE;
    style.textContent =
      '[data-rt-rail] { position: fixed !important; left: 0 !important; top: 0 !important; bottom: 0 !important; height: auto !important; z-index: 2147483000 !important;' +
      ' background: #ffffff !important; box-shadow: 2px 0 12px rgba(0,0,0,.14); transform: translateX(-102%); transition: transform .14s ease; }' +
      '[data-rt-rail][data-rt-rail="shown"] { transform: none; }';
    document.documentElement.append(style);
  }
  const fits = (el) => {
    if (el.hasAttribute('data-rt-rail')) return false;
    const box = el.getBoundingClientRect();
    if (box.left > 2 || box.left < -2 || box.width < 32 || box.width > 96 || box.height < innerHeight * 0.7) return false;
    return el.querySelectorAll('button, a[href], [role="button"]').length >= 3;
  };
  const find = () => {
    const current = document.querySelector('[data-rt-rail]');
    if (current && current.isConnected) return current;
    // The outermost such element: what is inside it goes with it.
    const walk = (el) => {
      for (const child of el.children) {
        if (child.tagName === 'SCRIPT' || child.tagName === 'STYLE') continue;
        if (fits(child)) return child;
        const box = child.getBoundingClientRect();
        // A wrapper that takes no room of its own (its children are laid out in its place) is looked through.
        if (getComputedStyle(child).display !== 'contents' && (box.left > 2 || box.height < innerHeight * 0.7)) continue;
        const inside = walk(child);
        if (inside) return inside;
      }
      return null;
    };
    const rail = document.body ? walk(document.body) : null;
    if (rail) rail.setAttribute('data-rt-rail', 'hidden');
    return rail;
  };
  let shown = false;
  const show = (on) => {
    const rail = find();
    if (!rail || on === shown) return;
    shown = on;
    rail.setAttribute('data-rt-rail', on ? 'shown' : 'hidden');
  };
  addEventListener('mousemove', (e) => {
    const rail = document.querySelector('[data-rt-rail]');
    if (!rail) return;
    if (!shown && e.clientX <= 6) show(true);
    else if (shown && e.clientX > rail.getBoundingClientRect().right + 24) show(false);
  }, true);
  document.addEventListener('mouseleave', () => show(false));
  // The page draws itself again as conversations are opened: the strip is looked for again.
  let due = 0;
  new MutationObserver(() => {
    if (due) return;
    due = setTimeout(() => { due = 0; find(); }, 400);
  }).observe(document.documentElement, { childList: true, subtree: true });
  window.__rtRail = () => !!find();
  return !!find();
})()`;
