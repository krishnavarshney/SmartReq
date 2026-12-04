import React, { memo, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Ellipsis } from 'lucide-react';
import { ChevronRight } from '../icons';
import { Button } from '../ui/Button';
import { ContextMenu, ContextMenuContent, ContextMenuTrigger } from '../ui/ContextMenu';
import { CodeLine, CodeToken, lineText } from './utils';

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
  lines: CodeLine[];
  wrap: boolean;
  /** Show fold toggles for lines that have a foldEnd. */
  foldable?: boolean;
  searchTerm?: string;
  isRegex?: boolean;
  activeMatchIndex?: number;
  onSearchResults?: (results: SearchResults) => void;
  foldCommand?: FoldCommand;
  /** Lines rendered before "Show more" kicks in. Keeps huge bodies from freezing the tab. */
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
const CHUNK = 100;
const DEFAULT_LIMIT = 2000;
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
  line: CodeLine;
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

const Row = memo(({ line, index, isCollapsed, matches, active, wrap, foldable, gutterCh, onToggle, isCursor, onActions }: RowProps) => {
  const canFold = foldable && line.foldEnd !== undefined;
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
        style={line.depth ? { paddingLeft: `${line.depth * 2}ch` } : undefined}
      >
        {renderHighlighted(line.tokens, matches, active)}
        {canFold && isCollapsed && (
          <>
            <button
              type="button"
              tabIndex={-1}
              onClick={() => onToggle(index)}
              className="mx-1 select-none rounded bg-muted px-1.5 align-baseline font-sans text-meta text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {line.foldLabel}
            </button>
            {renderPlain(line.foldClose ?? [])}
          </>
        )}
        {line.tokens.length === 0 && !isCollapsed && '​'}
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
});
Row.displayName = 'CodeRow';

/**
 * Line-based code viewer: line numbers stay aligned when wrapping, JSON nodes
 * fold, search highlights inline, and only `initialLimit` lines are rendered
 * until the user asks for more.
 */
export const CodeView: React.FC<CodeViewProps> = ({
  lines,
  wrap,
  foldable = false,
  searchTerm = '',
  isRegex = false,
  activeMatchIndex = -1,
  onSearchResults,
  foldCommand,
  initialLimit = DEFAULT_LIMIT,
  className = '',
  ariaLabel = 'Response body',
  lineMenu,
  lineMenuLabel = 'Line actions',
}) => {
  const [collapsed, setCollapsed] = useState<Set<number>>(() => new Set());
  const [limit, setLimit] = useState(initialLimit);
  const scrollRef = useRef<HTMLDivElement>(null);
  const pendingReveal = useRef<number | null>(null);
  const [revealTick, setRevealTick] = useState(0);

  // Line cursor and the shared line menu (only with `lineMenu`).
  const [cursor, setCursor] = useState<number | null>(null);
  const [menu, setMenu] = useState<{ index: number; anchor: MenuAnchor } | null>(null);
  /** A touch press that may become a long-press. */
  const pressRef = useRef<{ index: number; x: number; y: number; timer: number } | null>(null);
  const revealCursor = useRef(false);
  const longPressOpened = useRef(false);
  const hintId = useId();

  // New content: reset folds and render budget.
  useEffect(() => {
    setCollapsed(new Set());
    setCursor(null);
    setLimit(initialLimit);
    scrollRef.current?.scrollTo({ top: 0, left: 0 });
  }, [lines, initialLimit]);

  useEffect(() => {
    if (!foldCommand) return;
    if (foldCommand.type === 'expand') setCollapsed(new Set());
    else {
      const next = new Set<number>();
      lines.forEach((l, i) => {
        if (l.foldEnd !== undefined && l.depth >= 1) next.add(i);
      });
      setCollapsed(next);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [foldCommand?.nonce]);

  const visible = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i < lines.length; ) {
      out.push(i);
      const end = lines[i].foldEnd;
      i = end !== undefined && collapsed.has(i) ? end + 1 : i + 1;
    }
    return out;
  }, [lines, collapsed]);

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
    outer: for (let i = 0; i < lines.length; i++) {
      const text = lineText(lines[i]);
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
  }, [lines, searchTerm, isRegex]);

  useEffect(() => {
    onSearchResults?.({ count: search.list.length, error: search.error, capped: search.capped });
  }, [search, onSearchResults]);

  // Bring the active match into view: unfold its ancestors, extend the render budget, scroll.
  useEffect(() => {
    const m = search.list[activeMatchIndex];
    if (!m) return;
    setCollapsed((prev) => {
      let changed = false;
      const next = new Set(prev);
      prev.forEach((o) => {
        const end = lines[o]?.foldEnd;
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
  }, [activeMatchIndex, search, lines]);

  useLayoutEffect(() => {
    const line = pendingReveal.current;
    if (line === null) return;
    const pos = visible.indexOf(line);
    if (pos === -1) return;
    if (pos >= limit) {
      setLimit(pos + 200);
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
  }, [revealTick, visible, limit, wrap]);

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
    if (cursor === null || visible.length === 0) return -1;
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
    const pos = visible.indexOf(cursor);
    if (pos >= limit) {
      setLimit(pos + 200);
      return;
    }
    revealCursor.current = false;
    rowEl(cursor)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cursor, visible, limit]);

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
      if (!el) return;
      const r = el.getBoundingClientRect();
      const c = scrollRef.current?.getBoundingClientRect();
      // Rows span the whole view; anchor near the start of the text instead of the far left.
      openMenuAt(index, from ? r.left : Math.max(r.left, c?.left ?? r.left) + 48, r.bottom);
    },
    [openMenuAt]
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
      if (e.target === scrollRef.current && visible.length) openMenuFor(visible[Math.max(0, cursorPos())]);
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
    if (e.target !== scrollRef.current || e.altKey || e.ctrlKey || e.metaKey || visible.length === 0) return;
    const pos = cursorPos();
    const move = (to: number) => {
      e.preventDefault();
      revealCursor.current = true;
      setCursor(visible[Math.min(visible.length - 1, Math.max(0, to))]);
    };
    if (e.key === 'ArrowDown' && !e.shiftKey) return move(pos + 1);
    if (e.key === 'ArrowUp' && !e.shiftKey) return move(pos === -1 ? 0 : pos - 1);
    if (e.key === 'Escape' && cursor !== null) {
      setCursor(null);
      return;
    }
    if (e.key === 'Enter' || e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
      e.preventDefault();
      const index = visible[Math.max(0, pos)];
      setCursor(index);
      openMenuFor(index);
      return;
    }
    // Left/right fold the cursor line when it can fold; otherwise they scroll as usual.
    const line = pos === -1 ? undefined : lines[visible[pos]];
    if (foldable && line?.foldEnd !== undefined && !e.shiftKey) {
      const index = visible[pos];
      const isCollapsed = collapsed.has(index);
      if ((e.key === 'ArrowLeft' && !isCollapsed) || (e.key === 'ArrowRight' && isCollapsed)) {
        e.preventDefault();
        onToggle(index);
      }
    }
  };

  const gutterCh = String(lines.length).length;
  const shown = visible.length > limit ? visible.slice(0, limit) : visible;
  const activeLine = search.list[activeMatchIndex]?.line;
  const cursorLine = actionable && cursor !== null && visible[cursorPos()] === cursor ? cursor : null;

  const chunks: number[][] = [];
  for (let i = 0; i < shown.length; i += CHUNK) chunks.push(shown.slice(i, i + CHUNK));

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
          {cursorLine !== null ? lineText(lines[cursorLine]).trim().slice(0, 200) : ''}
        </span>
      )}
      <div className={wrap ? 'w-full' : 'w-max min-w-full'}>
        {chunks.map((chunk, ci) => (
          <div key={ci} style={ci > 0 ? { contentVisibility: 'auto', containIntrinsicSize: `auto ${CHUNK * 20}px` } : undefined}>
            {chunk.map((i) => (
              <Row
                key={i}
                line={lines[i]}
                index={i}
                isCollapsed={collapsed.has(i)}
                matches={search.byLine.get(i)}
                active={activeLine === i ? activeMatchIndex : -1}
                wrap={wrap}
                foldable={foldable}
                gutterCh={gutterCh}
                onToggle={onToggle}
                isCursor={cursorLine === i}
                onActions={actionable ? onActions : undefined}
              />
            ))}
          </div>
        ))}
      </div>
      {visible.length > limit && (
        <div className="sticky left-0 mx-3 mt-2 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border border-border bg-muted/50 px-3 py-2 font-sans text-xs text-muted-foreground">
          <span className="mr-auto">
            Showing {limit.toLocaleString()} of {visible.length.toLocaleString()} lines to keep the tab responsive.
          </span>
          <span className="flex items-center gap-1">
          <Button size="xs" variant="secondary" onClick={() => setLimit((l) => l + 10000)}>
            Show {Math.min(10000, visible.length - limit).toLocaleString()} more
          </Button>
          <Button size="xs" variant="ghost" onClick={() => setLimit(Number.MAX_SAFE_INTEGER)}>
            Show all
          </Button>
          </span>
        </div>
      )}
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
        {menu && menu.index < lines.length ? lineMenu(menu.index, menu.anchor) : null}
      </ContextMenuContent>
    </ContextMenu>
  );
};
