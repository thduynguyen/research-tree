import { describe, expect, it } from 'vitest';
import { placed, projectsInOrder, sessionsInOrder } from './order';

const s = (id: string, updatedAt: number, order?: number) => ({ id, title: id, rootNodeId: id, createdAt: 0, updatedAt, order });
const p = (id: string, name: string, order?: number) => ({ id, name, createdAt: 0, updatedAt: 0, order });

describe('order', () => {
  it('lists sessions never placed by the latest first', () => {
    expect(sessionsInOrder([s('a', 1), s('b', 3), s('c', 2)]).map((x) => x.id)).toEqual(['b', 'c', 'a']);
  });
  it('keeps the arranged order, with new sessions above it', () => {
    expect(sessionsInOrder([s('a', 9, 1), s('b', 1, 0), s('new', 5)]).map((x) => x.id)).toEqual(['new', 'b', 'a']);
  });
  it('lists projects by name until arranged, and the unplaced after the placed', () => {
    expect(projectsInOrder([p('1', 'b'), p('2', 'a')]).map((x) => x.id)).toEqual(['2', '1']);
    expect(projectsInOrder([p('1', 'a'), p('2', 'z', 0)]).map((x) => x.id)).toEqual(['2', '1']);
  });
  it('places an item before or after another, or first', () => {
    expect(placed(['a', 'b', 'c'], 'c', 'a')).toEqual(['c', 'a', 'b']);
    expect(placed(['a', 'b', 'c'], 'a', 'b', true)).toEqual(['b', 'a', 'c']);
    expect(placed(['a', 'b'], 'x')).toEqual(['x', 'a', 'b']);
    expect(placed(['a', 'b'], 'x', 'b', true)).toEqual(['a', 'b', 'x']);
  });
});
