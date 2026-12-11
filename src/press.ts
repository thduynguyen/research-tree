interface State {
  held: boolean;
  later: Map<unknown, () => void>;
}
const states = new WeakMap<Document, State>();

let spot = { x: 0, y: 0, at: 0 };
/** Records where the pointer is, in the window's own measures. */
export const notePointer = (x: number, y: number): void => void (spot = { x, y, at: Date.now() });
/** Where the pointer was last pressed, let go or moved, if that was a moment ago at most: a menu it called for is put there. */
export const pointerSpot = (within = 1000): { x: number; y: number } | null => (Date.now() - spot.at <= within ? spot : null);

function stateOf(doc: Document, shift?: () => { x: number; y: number }): State {
  let state = states.get(doc);
  if (state) return state;
  const made: State = { held: false, later: new Map() };
  states.set(doc, made);
  // A document shown in a frame says where the frame is, so that its pointer is placed in the window.
  const note = (e: Event) => {
    const by = shift?.() ?? { x: 0, y: 0 };
    notePointer((e as PointerEvent).clientX + by.x, (e as PointerEvent).clientY + by.y);
  };
  for (const moved of ['pointerdown', 'pointermove', 'pointerup']) doc.addEventListener(moved, note, true);
  const release = () => {
    made.held = false;
    const runs = [...made.later.values()];
    made.later.clear();
    for (const run of runs) run();
  };
  doc.addEventListener('pointerdown', (e) => void (e.button === 0 && (made.held = true)), true);
  // A press that turns into dragging the text away ends as cancelled, and one let go outside the window as a blur.
  for (const over of ['pointerup', 'pointercancel']) doc.addEventListener(over, release, true);
  doc.defaultView?.addEventListener('blur', release);
  return made;
}

/** Starts watching a document's presses, so that the first selection in it is already known to be held. */
export const watchPress = (doc: Document, shift?: () => { x: number; y: number }): void => void stateOf(doc, shift);

/**
 * Runs what a selection calls for once the selection is finished: at once when the button is up,
 * and otherwise when it is let go, so that nothing is offered while the text is still being
 * dragged over. Answers whether it ran now. Only the newest call under a key is kept.
 */
export function whenReleased(doc: Document, key: unknown, run: () => void): boolean {
  const state = stateOf(doc);
  if (!state.held) {
    run();
    return true;
  }
  state.later.set(key, run);
  return false;
}
