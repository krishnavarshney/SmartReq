import React, { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Ellipsis } from 'lucide-react';
import { ChevronRight } from '../icons';
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '../ui/ContextMenu';
import { useWindowedList } from '../../hooks/useWindowedList';
import { CodeDocument, CodeLine, CodeToken, documentFromLines } from './utils';

export interface SearchResults {
  count: number;
  error: string | null;
  /** True when matching stopped at MAX_MATCHES. */
  capped?: boolean;
}

export interface FoldCommand {
  type: 'expand' | 'collapse';
  nonce: number;
}

interface CodeViewProps {
  /** Indexed lazy document (preferred for large payloads). */
  document?: CodeDocument;
  /** Pre-built lines (legacy API, wrapped in a CodeDocument automatically). */
  lines?: CodeLine[];
  wrap: boolean;
  /** Show fold toggles for lines that have a foldEnd. */
  foldable?: boolean;
  searchTerm?: string;
  isRegex?: boolean;
  activeMatchIndex?: number;
  onSearchResults?: (results: SearchResults) => void;
  foldCommand?: FoldCommand;
  /** @deprecated Virtualization renders only visible rows; kept for API compatibility. */
  initialLimit?: number;
  className?: string;
  ariaLabel?: string;
  /**
   * Per-line actions. Gives the view a line cursor (click, or arrow keys while focused) with an
   * actions button, and one shared menu that opens on right click, long-press, Enter, Shift+F10 or
   * the context-menu key. Returns the menu's items for line `index`; `anchor` is where it opened.
   */
  lineMenu?: (index: number, anchor: MenuAnchor) => React.ReactNode;
  /** Accessible name of the line menu. */
  lineMenuLabel?: string;
}

export interface MenuAnchor {
  x: number;
  y: number;
}

interface Match {
  line: number;
  start: number;
  end: number;
  idx: number;
}

const MAX_MATCHES = 10000;
const ROW_HEIGHT = 20;
const CHAR_WIDTH_PX = 7.22;
const WINDOW_THRESHOLD = 150;
const WINDOW_OVERSCAN = 20;
const LONG_PRESS_MS = 500;
/** Width of the line menu (Tailwind w-64), to keep it on screen. */
const MENU_WIDTH = 256;

const escapeRegExp = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const renderPlain = (tokens: CodeToken[]) =>
  tokens.map((t, i) =>
    t.cls ? (
      <span key={i} className={t.cls}>
        {t.text}
      </span>
    ) : (
      <React.Fragment key={i}>{t.text}</React.Fragment>
    )
  );

const renderHighlighted = (tokens: CodeToken[], ranges: Match[] | undefined, active: number) => {
  if (!ranges || ranges.length === 0) return renderPlain(tokens);
  const out: React.ReactNode[] = [];
  let pos = 0;
  let r = 0;
  tokens.forEach((t, ti) => {
    const tStart = pos;
    const tEnd = pos + t.text.length;
    let cur = tStart;
    const parts: React.ReactNode[] = [];
    while (r < ranges.length && ranges[r].start < tEnd) {
      const rg = ranges[r];
      const s = Math.max(rg.start, cur);
      const e = Math.min(rg.end, tEnd);
      if (s > cur) parts.push(t.text.slice(cur - tStart, s - tStart));
      if (e > s) {
        parts.push(
          <mark key={`${ti}-${rg.idx}-${s}`} className={rg.idx === active ? 'active-match' : undefined} data-match={rg.idx}>
            {t.text.slice(s - tStart, e - tStart)}
          </mark>
        );
      }
      cur = Math.max(cur, e);
      if (rg.end <= tEnd) r++;
      else break;
    }
    if (cur < tEnd) parts.push(t.text.slice(cur - tStart));
    out.push(
      <span key={ti} className={t.cls}>
        {parts}
      </span>
    );
    pos = tEnd;
  });
  return out;
};

interface RowProps {
  tokens: CodeToken[];
  depth: number;
  canFold: boolean;
  foldLabel?: string;
  foldClose?: CodeToken[];
  index: number;
  isCollapsed: boolean;
  matches?: Match[];
  active: number;
  wrap: boolean;
  foldable: boolean;
  gutterCh: number;
  onToggle: (index: number) => void;
  /** This line holds the line cursor: highlight it and show its actions button. */
  isCursor?: boolean;
  onActions?: (index: number, button: HTMLElement) => void;
}

const Row = memo(
  ({
    tokens,
    depth,
    canFold,
    foldLabel,
    foldClose,
    index,
    isCollapsed,
    matches,
    active,
    wrap,
    foldable,
    gutterCh,
    onToggle,
    isCursor,
    onActions,
  }: RowProps) => {
    return (
      <div data-line={index} className={`group/row flex ${isCursor ? 'bg-accent/60' : 'hover:bg-accent/40'}`}>
        <span
          aria-hidden="true"
          className="sticky left-0 z-[1] shrink-0 select-none bg-card pl-3 pr-2 text-right tabular-nums text-muted-foreground/50 group-hover/row:text-muted-foreground"
          style={{ width: `calc(${gutterCh}ch + 1.25rem)` }}
        >
          {index + 1}
        </span>
        {foldable && (
          <span className="flex w-4 shrink-0 select-none items-start justify-center pt-[3px]">
            {canFold && (
              <button
                type="button"
                tabIndex={-1}
                aria-label={isCollapsed ? 'Expand' : 'Collapse'}
                aria-expanded={!isCollapsed}
                onClick={() => onToggle(index)}
                className="relative flex h-3.5 w-3.5 items-center justify-center rounded-sm text-muted-foreground/70 before:absolute before:-inset-[3px] touch:before:-inset-x-3 touch:before:-inset-y-[5px] hover:bg-accent hover:text-foreground"
              >
                <ChevronRight className={`h-3 w-3 transition-transform duration-100 ${isCollapsed ? '' : 'rotate-90'}`} />
              </button>
            )}
          </span>
        )}
        <span
          className={`min-w-0 flex-1 pr-4 ${wrap ? 'whitespace-pre-wrap [overflow-wrap:anywhere]' : 'whitespace-pre'}`}
          style={depth ? { paddingLeft: `${depth * 2}ch` } : undefined}
        >
          {renderHighlighted(tokens, matches, active)}
          {canFold && isCollapsed && (
            <>
              <button
                type="button"
                tabIndex={-1}
                onClick={() => onToggle(index)}
                className="mx-1 select-none rounded bg-muted px-1.5 align-baseline font-sans text-meta text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                {foldLabel}
              </button>
              {renderPlain(foldClose ?? [])}
            </>
          )}
          {tokens.length === 0 && !isCollapsed && '​'}
        </span>
        {isCursor && onActions && (
          // Sticky so it stays in view on long lines; tap target grows on touch screens.
          <span className="sticky right-0 z-[1] flex shrink-0 items-start pr-2 pl-1">
            <button
              type="button"
              tabIndex={-1}
              aria-label="Actions for this line"
              aria-haspopup="menu"
              data-line-actions=""
              onClick={(e) => {
                e.stopPropagation();
                onActions(index, e.currentTarget);
              }}
              className="relative flex h-5 items-center rounded-sm border border-border bg-card px-1 font-sans text-muted-foreground shadow-xs before:absolute before:-inset-1 hover:bg-accent hover:text-foreground touch:before:-inset-x-2 touch:before:-inset-y-2.5"
            >
              <Ellipsis className="h-3.5 w-3.5" />
            </button>
          </span>
        )}
      </div>
    );
  }
);
Row.displayName = 'CodeRow';

const EMPTY_LINES: CodeLine[] = [];

/**
 * Virtualized line-based code viewer: line numbers stay aligned when wrapping,
 * JSON nodes fold, search highlights inline, and only visible rows plus
 * overscan are tokenized and mounted in the DOM.
 */
export const CodeView: React.FC<CodeViewProps> = ({
  document: documentProp,
  lines,
  wrap,
  foldable = false,
  searchTerm = '',
  isRegex = false,
  activeMatchIndex = -1,
  onSearchResults,
  foldCommand,
  className = '',
  ariaLabel = 'Response body',
  lineMenu,
  lineMenuLabel = 'Line actions',
}) => {
  const fallbackDoc = useMemo(() => documentFromLines(lines ?? EMPTY_LINES), [lines]);
  const doc = documentProp ?? fallbackDoc;

  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const scrollRef = useRef<HTMLDivElement>(null);
  const pendingReveal = useRef<number | null>(null);
  const [revealTick, setRevealTick] = useState(0);

  // Dynamic height tracking for wrapped rows.
  const [containerWidth, setContainerWidth] = useState(0);
  const measuredHeightsRef = useRef<Map<number, number>>(new Map());
  const [heightsVersion, setHeightsVersion] = useState(0);

  // Line cursor and the shared line menu (only with `lineMenu`).
  const [cursor, setCursor] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ index: number; anchor: MenuAnchor } | null>(null);
  /** A touch press that may become a long-press. */
  const pressRef = useRef<{ index: number; x: number; y: number; timer: number } | null>(null);
  const revealCursor = useRef(false);
  const longPressOpened = useRef(false);
  const hintId = useId();

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const update = () => {
      const next = el.clientWidth;
      setContainerWidth((prev) => (prev === next ? prev : next));
    };
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // New content: reset folds, cursor, measured heights, and scroll position.
  useEffect(() => {
    setCollapsed(new Set());
    setCursor(null);
    measuredHeightsRef.current.clear();
    setHeightsVersion((v) => v + 1);
    scrollRef.current?.scrollTo({ top: 0, left: 0 });
  }, [doc]);

  // Clear measured heights when wrapping mode or container width changes.
  useEffect(() => {
    measuredHeightsRef.current.clear();
    setHeightsVersion((v) => v + 1);
  }, [wrap, containerWidth]);

  useEffect(() => {
    if (!foldCommand) return;
    if (foldCommand.type === 'expand') setCollapsed(new Set());
    else {
      const next = new Set<number>();
      for (let i = 0; i < doc.lineCount; i++) {
        if (doc.getFoldEnd(i) !== undefined && doc.getDepth(i) >= 1) next.add(i);
      }
      setCollapsed(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [foldCommand?.nonce]);

  const visible = useMemo(() => {
    if (collapsed.size === 0) return null;
    const out: number[] = [];
    for (let i = 0; i < doc.lineCount; ) {
      out.push(i);
      const end = doc.getFoldEnd(i);
      i = end !== undefined && collapsed.has(i) ? end + 1 : i + 1;
    }
    return out;
  }, [doc, collapsed]);

  const visibleCount = visible ? visible.length : doc.lineCount;

  const lineAt = useCallback((pos: number) => (visible ? visible[pos] : pos), [visible]);

  const posOfLine = useCallback(
    (line: number): number => {
      if (!visible) return line >= 0 && line < doc.lineCount ? line : -1;
      let lo = 0;
      let hi = visible.length - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1;
        const v = visible[mid];
        if (v === line) return mid;
        if (v < line) lo = mid + 1;
        else hi = mid - 1;
      }
      return -1;
    },
    [visible, doc.lineCount]
  );

  const gutterCh = String(Math.max(1, doc.lineCount)).length;

  const heights = useMemo(() => {
    const arr = new Array<number>(visibleCount);
    if (!wrap || containerWidth <= 0) {
      arr.fill(ROW_HEIGHT);
      return arr;
    }
    const measured = measuredHeightsRef.current;
    const gutterPx = gutterCh * CHAR_WIDTH_PX + 20;
    const foldPx = foldable ? 16 : 0;
    const padRightPx = 16;
    const baseAvail = containerWidth - gutterPx - foldPx - padRightPx;
    for (let pos = 0; pos < visibleCount; pos++) {
      const lineIdx = visible ? visible[pos] : pos;
      const m = measured.get(lineIdx);
      if (m !== undefined) {
        arr[pos] = m;
        continue;
      }
      const indentPx = doc.getDepth(lineIdx) * 2 * CHAR_WIDTH_PX;
      const availPx = Math.max(80, baseAvail - indentPx);
      const charsPerLine = Math.max(10, Math.floor(availPx / CHAR_WIDTH_PX));
      const estLen = doc.estimateLineLength(lineIdx);
      const wrappedLines = estLen <= charsPerLine ? 1 : Math.ceil(estLen / charsPerLine);
      arr[pos] = wrappedLines * ROW_HEIGHT;
    }
    return arr;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [visible, visibleCount, wrap, containerWidth, gutterCh, foldable, doc, heightsVersion]);

  const win = useWindowedList(heights, { threshold: WINDOW_THRESHOLD, overscan: WINDOW_OVERSCAN });

  // Measure actual wrapped heights of mounted rows and compensate scrollTop to avoid jitter.
  useLayoutEffect(() => {
    if (!wrap || !win.enabled) return;
    const list = win.listRef.current;
    const scroller = scrollRef.current;
    if (!list || !scroller) return;
    const rows = list.querySelectorAll<HTMLElement>('[data-line]');
    const measured = measuredHeightsRef.current;
    let changed = false;
    let scrollDelta = 0;
    const scrollerRect = scroller.getBoundingClientRect();
    for (let i = 0; i < rows.length; i++) {
      const el = rows[i];
      const lineIdx = Number(el.dataset.line);
      const pos = posOfLine(lineIdx);
      if (pos === -1) continue;
      const actual = el.offsetHeight;
      if (actual <= 0) continue;
      const prev = heights[pos];
      if (Math.abs(actual - prev) >= 1) {
        measured.set(lineIdx, actual);
        changed = true;
        if (el.getBoundingClientRect().bottom <= scrollerRect.top) {
          scrollDelta += actual - prev;
        }
      }
    }
    if (changed) {
      if (scrollDelta !== 0) scroller.scrollTop += scrollDelta;
      setHeightsVersion((v) => v + 1);
    }
  }, [wrap, win.enabled, win.start, win.end, win.listRef, heights, posOfLine]);

  const search = useMemo(() => {
    const empty = { list: [] as Match[], byLine: new Map<number, Match[]>(), error: null as string | null, capped: false };
    if (!searchTerm) return empty;
    let re: RegExp;
    try {
      re = new RegExp(isRegex ? searchTerm : escapeRegExp(searchTerm), 'gi');
    } catch (e: any) {
      return { ...empty, error: `Invalid regular expression: ${e.message}` };
    }
    const list: Match[] = [];
    const byLine = new Map<number, Match[]>();
    let capped = false;
    outer: for (let i = 0; i < doc.lineCount; i++) {
      const text = doc.getLineText(i);
      if (!text) continue;
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(text))) {
        if (m[0].length === 0) {
          re.lastIndex++;
          continue;
        }
        const match = { line: i, start: m.index, end: m.index + m[0].length, idx: list.length };
        list.push(match);
        const arr = byLine.get(i);
        if (arr) arr.push(match);
        else byLine.set(i, [match]);
        if (list.length >= MAX_MATCHES) {
          capped = true;
          break outer;
        }
      }
    }
    return { list, byLine, error: null, capped };
  }, [doc, searchTerm, isRegex]);

  useEffect(() => {
    onSearchResults?.({ count: search.list.length, error: search.error, capped: search.capped });
  }, [search, onSearchResults]);

  // Bring the active match into view: unfold its ancestors, scroll virtualized window, refine scroll.
  useEffect(() => {
    const m = search.list[activeMatchIndex];
    if (!m) return;
    setCollapsed((prev) => {
      let changed = false;
      const next = new Set(prev);
      prev.forEach((o) => {
        const end = doc.getFoldEnd(o);
        if (end !== undefined && o < m.line && m.line <= end) {
          next.delete(o);
          changed = true;
        }
      });
      return changed ? next : prev;
    });
    pendingReveal.current = m.line;
    // Force a render so the layout effect below can scroll even when nothing else changed.
    setRevealTick((t) => t + 1);
  }, [activeMatchIndex, search, doc]);

  useLayoutEffect(() => {
    const line = pendingReveal.current;
    if (line === null) return;
    const pos = posOfLine(line);
    if (pos === -1) return;
    if (win.enabled && (pos < win.start || pos >= win.end)) {
      win.scrollToIndex(pos, 'center');
      return;
    }
    pendingReveal.current = null;
    const container = scrollRef.current;
    const el = container?.querySelector<HTMLElement>('mark.active-match');
    if (!container || !el) return;
    const c = container.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (r.top < c.top + 24 || r.bottom > c.bottom - 24) container.scrollTop += r.top - c.top - c.height / 2;
    if (!wrap && (r.left < c.left + 60 || r.right > c.right - 20)) container.scrollLeft += r.left - c.left - c.width / 2;
  }, [revealTick, posOfLine, win.enabled, win.start, win.end, win.scrollToIndex, wrap]);

  const onToggle = useCallback((index: number) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
  }, []);

  /* ---- Line cursor and line menu --------------------------------------- */

  const actionable = !!lineMenu;
  const rowEl = (index: number) => scrollRef.current?.querySelector<HTMLElement>(`[data-line="${index}"]`) ?? null;
  const lineOf = (target: EventTarget | null): number | null => {
    const row = target instanceof Element ? target.closest<HTMLElement>('[data-line]') : null;
    return row && scrollRef.current?.contains(row) ? Number(row.dataset.line) : null;
  };
  /** The cursor line if it is on screen (not folded away), else the nearest visible line above it. */
  const cursorPos = (): number => {
    if (cursor === null || visibleCount === 0) return -1;
    if (!visible) return Math.min(visibleCount - 1, Math.max(0, cursor));
    let lo = 0;
    let hi = visible.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (visible[mid] <= cursor) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };

  // Keep the cursor line rendered and in view after keyboard moves.
  useLayoutEffect(() => {
    if (!revealCursor.current || cursor === null) return;
    const pos = posOfLine(cursor);
    if (pos === -1) return;
    if (win.enabled && (pos < win.start || pos >= win.end)) {
      win.scrollToIndex(pos, 'nearest');
      return;
    }
    revealCursor.current = false;
    rowEl(cursor)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursor, posOfLine, win.enabled, win.start, win.end, win.scrollToIndex]);

  /**
   * Open the menu for a line by sending its row a contextmenu event, the same path a right click
   * takes. The point is kept far enough from the right edge for the menu to fit (Radix flips a
   * menu that doesn't fit but never slides it sideways, which matters on phones).
   */
  const openMenuAt = useCallback((index: number, x: number, y: number) => {
    const el = rowEl(index);
    if (!el) return;
    const fitX = Math.max(8, Math.min(x, window.innerWidth - MENU_WIDTH - 8));
    el.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: fitX, clientY: y }));
  }, []);

  const openMenuFor = useCallback(
    (index: number, from?: HTMLElement) => {
      const el = from ?? rowEl(index);
      if (!el) {
        const pos = posOfLine(index);
        if (pos !== -1) {
          win.scrollToIndex(pos, 'nearest');
          requestAnimationFrame(() => {
            const mounted = rowEl(index);
            if (!mounted) return;
            const r = mounted.getBoundingClientRect();
            const c = scrollRef.current?.getBoundingClientRect();
            openMenuAt(index, Math.max(r.left, c?.left ?? r.left) + 48, r.bottom);
          });
        }
        return;
      }
      const r = el.getBoundingClientRect();
      const c = scrollRef.current?.getBoundingClientRect();
      // Rows span the whole view; anchor near the start of the text instead of the far left.
      openMenuAt(index, from ? r.left : Math.max(r.left, c?.left ?? r.left) + 48, r.bottom);
    },
    [openMenuAt, posOfLine, win.scrollToIndex]
  );

  const onActions = useCallback((index: number, button: HTMLElement) => openMenuFor(index, button), [openMenuFor]);

  /* Touch: our own long-press (instead of Radix's) so the menu opens where it fits. */
  const cancelPress = () => {
    if (pressRef.current) window.clearTimeout(pressRef.current.timer);
    pressRef.current = null;
  };

  const firePress = () => {
    const press = pressRef.current;
    if (!press) return;
    cancelPress();
    longPressOpened.current = true;
    setCursor(press.index);
    openMenuAt(press.index, press.x, press.y);
  };

  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse') return;
    cancelPress();
    longPressOpened.current = false;
    // Keeps Radix's own long-press (and its unclamped position) out. Taps still click; scrolling is unaffected.
    e.preventDefault();
    const index = lineOf(e.target);
    if (index === null) return;
    pressRef.current = { index, x: e.clientX, y: e.clientY, timer: window.setTimeout(firePress, LONG_PRESS_MS) };
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const press = pressRef.current;
    if (press && Math.hypot(e.clientX - press.x, e.clientY - press.y) > 10) cancelPress();
  };

  const onContextMenu = (e: React.MouseEvent) => {
    const index = lineOf(e.target);
    if (index === null) {
      // Keyboard context-menu key on the view itself: open for the cursor line. Elsewhere, no menu.
      e.preventDefault();
      if (e.target === scrollRef.current && visibleCount) openMenuFor(lineAt(Math.max(0, cursorPos())));
      return;
    }
    if (e.nativeEvent.isTrusted && pressRef.current) {
      // The browser's own long-press menu event (Android): open now, at a point that fits.
      e.preventDefault();
      firePress();
      return;
    }
    setCursor(index);
    setMenu({ index, anchor: { x: e.clientX, y: e.clientY } });
  };

  // Lifting the finger after a long-press would click (and focus) the view, which closes the menu.
  const onTouchEnd = (e: React.TouchEvent) => {
    if (!longPressOpened.current) return;
    longPressOpened.current = false;
    if (e.cancelable) e.preventDefault();
  };

  const onClick = (e: React.MouseEvent) => {
    const index = lineOf(e.target);
    if (index === null) return;
    // Selecting text is not picking a line.
    const sel = window.getSelection();
    if (sel && !sel.isCollapsed && scrollRef.current?.contains(sel.anchorNode)) return;
    setCursor(index);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.target !== scrollRef.current || e.altKey || e.ctrlKey || e.metaKey || visibleCount === 0) return;
    const pos = cursorPos();
    const move = (to: number) => {
      e.preventDefault();
      revealCursor.current = true;
      setCursor(lineAt(Math.min(visibleCount - 1, Math.max(0, to))));
    };
    if (e.key === 'ArrowDown' && !e.shiftKey) return move(pos + 1);
    if (e.key === 'ArrowUp' && !e.shiftKey) return move(pos === -1 ? 0 : pos - 1);
    if (e.key === 'Escape' && cursor !== null) {
      setCursor(null);
      return;
    }
    if (e.key === 'Enter' || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      const index = lineAt(Math.max(0, pos));
      setCursor(index);
      openMenuFor(index);
      return;
    }
    // Left/right fold the cursor line when it can fold; otherwise they scroll as usual.
    const lineIdx = pos === -1 ? -1 : lineAt(pos);
    if (foldable && lineIdx >= 0 && doc.getFoldEnd(lineIdx) !== undefined && !e.shiftKey) {
      const isCollapsed = collapsed.has(lineIdx);
      if ((e.key === 'ArrowLeft' && !isCollapsed) || (e.key === 'ArrowRight' && isCollapsed)) {
        e.preventDefault();
        onToggle(lineIdx);
      }
    }
  };

  const activeLine = search.list[activeMatchIndex]?.line;
  const currentCursorPos = cursorPos();
  const cursorLine = actionable && cursor !== null && currentCursorPos >= 0 && lineAt(currentCursorPos) === cursor ? cursor : null;

  const renderedRows: React.ReactNode[] = [];
  for (let pos = win.start; pos < win.end; pos++) {
    const i = lineAt(pos);
    const isCollapsed = collapsed.has(i);
    const canFold = foldable && doc.getFoldEnd(i) !== undefined;
    renderedRows.push(
      <Row
        key={i}
        tokens={doc.getTokens(i)}
        depth={doc.getDepth(i)}
        canFold={canFold}
        foldLabel={canFold && isCollapsed ? doc.getFoldLabel(i) : undefined}
        foldClose={canFold && isCollapsed ? doc.getFoldClose(i) : undefined}
        index={i}
        isCollapsed={isCollapsed}
        matches={search.byLine.get(i)}
        active={activeLine === i ? activeMatchIndex : -1}
        wrap={wrap}
        foldable={foldable}
        gutterCh={gutterCh}
        onToggle={onToggle}
        isCursor={cursorLine === i}
        onActions={actionable ? onActions : undefined}
      />
    );
  }

  const view = (
    <div
      ref={scrollRef}
      tabIndex={0}
      role="region"
      aria-label={ariaLabel}
      aria-describedby={actionable ? hintId : undefined}
      onContextMenu={actionable ? onContextMenu : undefined}
      onPointerDown={actionable ? onPointerDown : undefined}
      onPointerMove={actionable ? onPointerMove : undefined}
      onTouchEnd={actionable ? onTouchEnd : undefined}
      onPointerUp={actionable ? cancelPress : undefined}
      onPointerCancel={actionable ? cancelPress : undefined}
      onClick={actionable ? onClick : undefined}
      onKeyDown={actionable ? onKeyDown : undefined}
      className={`relative h-full min-h-0 overflow-auto py-2 font-mono text-xs leading-5 text-foreground focus-visible:outline-hidden focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/50 ${actionable ? 'touch:select-none' : ''} ${className}`}
    >
      {actionable && (
        <span id={hintId} className="sr-only">
          Up and down arrows move between lines. Enter opens actions for the line.
        </span>
      )}
      {actionable && (
        <span className="sr-only" aria-live="polite">
          {cursorLine !== null ? doc.getLineText(cursorLine).trim().slice(0, 200) : ''}
        </span>
      )}
      <div ref={win.listRef} className={wrap ? 'w-full' : 'w-max min-w-full'}>
        {win.padTop > 0 && <div style={{ height: win.padTop }} aria-hidden="true" />}
        {renderedRows}
        {win.padBottom > 0 && <div style={{ height: win.padBottom }} aria-hidden="true" />}
      </div>
    </div>
  );

  if (!lineMenu) return view;
  return (
    <ContextMenu>
      <ContextMenuTrigger>{view}</ContextMenuTrigger>
      <ContextMenuContent
        aria-label={lineMenuLabel}
        className="w-64 max-w-[calc(100vw-16px)]"
        onCloseAutoFocus={(e) => {
          // Back to the view unless something else (a prompt the menu opened, a click elsewhere) took focus.
          // Checked after the current commit, so a prompt mounting alongside gets to focus first.
          e.preventDefault();
          window.setTimeout(() => {
            const active = document.activeElement;
            if (!active || active === document.body) scrollRef.current?.focus({ preventScroll: true });
          }, 0);
        }}
      >
        {menu && menu.index < doc.lineCount ? lineMenu(menu.index, menu.anchor) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
};
