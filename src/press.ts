interface State {
  held: boolean;
  later: Map<unknown, () => void>;
}
const states = new WeakMap<Document, State>();

function stateOf(doc: Document): State {
  let state = states.get(doc);
  if (state) return state;
  const made: State = { held: false, later: new Map() };
  states.set(doc, made);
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
export const watchPress = (doc: Document): void => void stateOf(doc);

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
