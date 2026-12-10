// How two columns side by side share the width. Kept apart from the drawing
// code, as plain arithmetic, so that every case can be tested.
//
// The rule, in one place:
//
//   1. Something to READ (a PDF, a web page, a file of code) with something
//      beside it that is ABOUT it (a conversation, a note, a web agent, a
//      terminal): the reading keeps the size the reader gave it. Asking about
//      a passage, or pressing in either panel, never resizes it. Only dragging
//      the divider does. A conversation with a conversation about it beside
//      it (a passage of a reply asked about) is the same: the one asked about
//      is what is being read, and keeps the larger share.
//
//   2. Any other pair (a page and the page a link in it led to, a conversation
//      and a paper opened from it): the one being used is the larger. A branch just opened
//      counts as the one being used.
//
//   3. Dragging the divider always puts it where it is dragged, between 15%
//      and 85%, and that is remembered: for the first kind of pair as the
//      reading's share, for the second as the smaller panel's share.

import type { TreeNode } from './types';

/** The web agents' sites: a page on one of them is a conversation, not something being read. */
export const AGENT_SITE = /^https:\/\/(claude\.ai|chatgpt\.com|chat\.openai\.com|gemini\.google\.com|copilot\.microsoft\.com|copilot\.com|copilot\.cloud\.microsoft|m365\.cloud\.microsoft)\//;

/** 'read' for a panel holding what is being read; 'side' for one that is about it. */
export type Role = 'read' | 'side';

export function roleOf(node: Pick<TreeNode, 'doc' | 'web' | 'code'> | undefined): Role {
  if (!node) return 'side';
  if (node.doc || node.code) return 'read';
  if (node.web) return AGENT_SITE.test(node.web.url) ? 'side' : 'read';
  return 'side';
}

/** The narrowest and widest the left column of a pair may be, as shares of the width. */
export const MIN_SHARE = 0.15;
export const MAX_SHARE = 0.85;
/** The share a reading panel has beside a conversation about it, until the reader drags it. */
export const DEFAULT_READING = 0.6;
/** The share of the smaller panel in any other pair, until the reader drags it. */
export const DEFAULT_SMALL = 1 / 3;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

export interface Sizes {
  /** The smaller panel's share in a pair where the panel in use is the larger (at most a half). */
  small: number;
  /** The reading panel's share when a conversation about it sits beside it. */
  reading: number;
}

/** Stored sizes made safe: anything missing, out of range or not a number falls back to its default. */
export function sane(sizes: Partial<Sizes>): Sizes {
  const ok = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
  return {
    small: ok(sizes.small) ? clamp(sizes.small, MIN_SHARE, 0.5) : DEFAULT_SMALL,
    reading: ok(sizes.reading) ? clamp(sizes.reading, MIN_SHARE, MAX_SHARE) : DEFAULT_READING,
  };
}

/** Whether a pair is a reading with something about it beside it: the kind whose sizes stay put. */
// The left role does not matter: whatever has a conversation about it beside it is what is being read.
export const steady = (_left: Role, right: Role) => right === 'side';

/**
 * The left column's share of the width for a pair at rest. `inUse` is the
 * column the reader last pressed in, or null when neither has been since the
 * pair came into view (a branch just opened: the right one counts).
 */
export function leftShare(left: Role, right: Role, sizes: Sizes, inUse: 'left' | 'right' | null): number {
  const { small, reading } = sane(sizes);
  if (steady(left, right)) return reading;
  return inUse === 'left' ? 1 - small : small;
}

/**
 * What dragging the divider to `at` (a share of the width from the left)
 * changes: the sizes to remember, and for a pair that follows use, which
 * column the drag has made the one in use.
 */
export function dragTo(at: number, left: Role, right: Role, sizes: Sizes): { sizes: Sizes; inUse: 'left' | 'right' | null } {
  const share = clamp(at, MIN_SHARE, MAX_SHARE);
  const now = sane(sizes);
  if (steady(left, right)) return { sizes: { ...now, reading: share }, inUse: null };
  return { sizes: { ...now, small: Math.min(share, 1 - share) }, inUse: share > 0.5 ? 'left' : 'right' };
}
