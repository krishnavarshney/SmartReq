import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';

/** Prefix offsets: offsets[i] is the top of item i, offsets[n] the total height. */
export const buildOffsets = (heights: number[]): number[] => {
  const offsets = new Array(heights.length + 1);
  offsets[0] = 0;
  for (let i = 0; i < heights.length; i++) offsets[i + 1] = offsets[i] + heights[i];
  return offsets;
};

/** First index whose bottom edge is below `y` (binary search over offsets). */
export const indexAt = (offsets: number[], y: number): number => {
  let lo = 0;
  let hi = offsets.length - 2;
  if (hi < 0) return 0;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (offsets[mid + 1] <= y) lo = mid + 1;
    else hi = mid;
  }
  return lo;
};

/** Visible [start, end) for a viewport [top, top + height) in list coordinates, plus overscan. */
export const visibleRange = (offsets: number[], top: number, height: number, overscan: number) => {
  const count = offsets.length - 1;
  if (count <= 0) return { start: 0, end: 0 };
  const start = Math.max(0, indexAt(offsets, Math.max(0, top)) - overscan);
  // The viewport bottom is exclusive: an item starting exactly there is not visible yet.
  const end = Math.min(count, indexAt(offsets, Math.max(0, top + height - 1)) + 1 + overscan);
  return { start, end };
};

const scrollParentOf = (el: HTMLElement | null): HTMLElement | null => {
  let node = el?.parentElement ?? null;
  while (node) {
    const { overflowY } = getComputedStyle(node);
    if (overflowY === 'auto' || overflowY === 'scroll') return node;
    node = node.parentElement;
  }
  return null;
};

/**
 * Windowing for long lists whose scrolling happens in an ancestor (sidebar panels).
 * Items have known heights (fixed-height rows keep this exact). Below `threshold`
 * items everything renders, so small lists behave exactly as before.
 *
 * Render items [start, end) between spacers of padTop / padBottom, and call
 * `scrollToIndex` before focusing an item that may be outside the window.
 */
export const useWindowedList = (heights: number[], { threshold = 150, overscan = 10 } = {}) => {
  const listRef = useRef<HTMLDivElement>(null);
  const enabled = heights.length > threshold;
  const offsets = useMemo(() => buildOffsets(heights), [heights]);
  const [view, setView] = useState({ top: 0, height: 800 });

  const measure = useCallback(() => {
    const list = listRef.current;
    const scroller = scrollParentOf(list);
    if (!list || !scroller) return;
    const listTop = list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
    const next = { top: scroller.scrollTop - listTop, height: scroller.clientHeight };
    setView((prev) => (prev.top === next.top && prev.height === next.height ? prev : next));
  }, []);

  useLayoutEffect(() => {
    if (!enabled) return;
    const scroller = scrollParentOf(listRef.current);
    if (!scroller) return;
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(scroller);
    scroller.addEventListener('scroll', measure, { passive: true });
    return () => {
      ro.disconnect();
      scroller.removeEventListener('scroll', measure);
    };
  }, [enabled, measure]);

  useEffect(() => {
    if (enabled) measure();
  }, [enabled, measure, heights.length]);

  const scrollToIndex = useCallback(
    (index: number, align: 'nearest' | 'center' = 'nearest') => {
      const list = listRef.current;
      const scroller = scrollParentOf(list);
      if (!list || !scroller || index < 0 || index >= heights.length) return;
      const listTop = list.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
      const itemTop = listTop + offsets[index];
      const itemBottom = itemTop + heights[index];
      if (align === 'center') {
        const target = itemTop - (scroller.clientHeight - heights[index]) / 2;
        scroller.scrollTop = Math.max(0, target);
      } else if (itemTop < scroller.scrollTop) {
        scroller.scrollTop = itemTop;
      } else if (itemBottom > scroller.scrollTop + scroller.clientHeight) {
        scroller.scrollTop = itemBottom - scroller.clientHeight;
      }
      measure();
    },
    [heights, offsets, measure]
  );

  if (!enabled) {
    return { listRef, enabled, start: 0, end: heights.length, padTop: 0, padBottom: 0, scrollToIndex };
  }
  const { start, end } = visibleRange(offsets, view.top, view.height, overscan);
  return {
    listRef,
    enabled,
    start,
    end,
    padTop: offsets[start],
    padBottom: offsets[heights.length] - offsets[end],
    scrollToIndex,
  };
};
