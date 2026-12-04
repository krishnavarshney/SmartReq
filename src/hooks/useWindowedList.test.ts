import { describe, it, expect } from 'vitest';
import { buildOffsets, indexAt, visibleRange } from './useWindowedList';

describe('windowing math', () => {
  const heights = [32, 50, 50, 32, 50, 50, 50];
  const offsets = buildOffsets(heights);

  it('builds prefix offsets', () => {
    expect(offsets).toEqual([0, 32, 82, 132, 164, 214, 264, 314]);
  });

  it('finds the item at a y position', () => {
    expect(indexAt(offsets, 0)).toBe(0);
    expect(indexAt(offsets, 31)).toBe(0);
    expect(indexAt(offsets, 32)).toBe(1);
    expect(indexAt(offsets, 163)).toBe(3);
    expect(indexAt(offsets, 10_000)).toBe(6);
  });

  it('returns the visible range with overscan, clamped', () => {
    expect(visibleRange(offsets, 82, 82, 0)).toEqual({ start: 2, end: 4 });
    expect(visibleRange(offsets, 82, 82, 1)).toEqual({ start: 1, end: 5 });
    expect(visibleRange(offsets, -50, 100, 2)).toEqual({ start: 0, end: 4 });
    expect(visibleRange([0], 0, 100, 2)).toEqual({ start: 0, end: 0 });
  });
});
