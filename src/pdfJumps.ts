// Where a PDF panel was before each jump (a link followed, a page number typed), so that the
// reader can go back to it and forward again, as in a browser. Kept per scrolling panel, as a
// share of its height, which survives zooming.

interface Trail {
  back: number[];
  forward: number[];
}
const trails = new WeakMap<HTMLElement, Trail>();
const watchers = new Set<() => void>();
const trailOf = (el: HTMLElement) => trails.get(el) ?? (trails.set(el, { back: [], forward: [] }), trails.get(el)!);
const here = (el: HTMLElement) => el.scrollTop / Math.max(1, el.scrollHeight);
const told = () => watchers.forEach((fn) => fn());

/** Makes a jump, remembering where the panel was. */
export function leap(el: HTMLElement, move: () => void) {
  const trail = trailOf(el);
  trail.back.push(here(el));
  if (trail.back.length > 50) trail.back.shift();
  trail.forward = [];
  move();
  told();
}

export function step(el: HTMLElement, way: 'back' | 'forward') {
  const trail = trailOf(el);
  const to = (way === 'back' ? trail.back : trail.forward).pop();
  if (to === undefined) return;
  (way === 'back' ? trail.forward : trail.back).push(here(el));
  el.scrollTop = to * el.scrollHeight;
  told();
}

export const canStep = (el: HTMLElement | null, way: 'back' | 'forward') => !!el && (trails.get(el)?.[way].length ?? 0) > 0;

export function watchJumps(fn: () => void) {
  watchers.add(fn);
  return () => void watchers.delete(fn);
}
