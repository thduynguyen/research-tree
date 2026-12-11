import type { Project, Session } from './types';

/** Projects as the reader arranged them; those never placed come after, by name. */
export const projectsInOrder = (all: Project[]): Project[] =>
  [...all].sort((a, b) => {
    if (a.order !== undefined && b.order !== undefined) return a.order - b.order;
    if (a.order !== undefined) return -1;
    if (b.order !== undefined) return 1;
    return a.name.localeCompare(b.name);
  });

/** A project's sessions as the reader arranged them; those never placed (new ones) come first, the latest at the top. */
export const sessionsInOrder = (all: Session[]): Session[] =>
  [...all].sort((a, b) => {
    if (a.order !== undefined && b.order !== undefined) return a.order - b.order;
    if (a.order !== undefined) return 1;
    if (b.order !== undefined) return -1;
    return b.updatedAt - a.updatedAt;
  });

/** `list` with `id` taken out and put back before (or after) `target`; at the start when there is no target. */
export function placed(list: string[], id: string, target?: string, after = false): string[] {
  const rest = list.filter((x) => x !== id);
  const at = target === undefined ? -1 : rest.indexOf(target);
  rest.splice(at < 0 ? 0 : at + (after ? 1 : 0), 0, id);
  return rest;
}
