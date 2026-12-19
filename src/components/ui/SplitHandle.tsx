import React, { useState } from 'react';
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp, RotateCcw } from './icons';
import { cn } from '../../lib/utils';

const clamp = (n: number, min: number, max: number) => (max <= min ? min : Math.max(min, Math.min(max, n)));

export interface SplitHandleProps {
  /** 'vertical' splits left/right panes; 'horizontal' splits top/bottom panes. */
  orientation: 'horizontal' | 'vertical';
  /** Container used to translate pointer coordinates into a value. */
  container: React.RefObject<HTMLElement | null>;
  /** Current value: 0..1 fraction when `unit="percent"`, pixels when `unit="px"`. */
  value: number;
  min: number;
  max: number;
  /** Default value restored by double-click or the Reset button. */
  defaultValue: number;
  /** Step size for arrow keys and step buttons (defaults to 0.03 for percent, 40 for px). */
  step?: number;
  /** Value unit. Defaults to 'percent'. */
  unit?: 'percent' | 'px';
  /** When true, moving toward the start (left/up) increases the value (e.g. a right-docked pane). */
  reverse?: boolean;
  onChange: (next: number) => void;
  /** Accessible name for the separator. */
  label: string;
  className?: string;
}

/**
 * Accessible pane resizer supporting pointer drag, keyboard arrow/Home/End
 * keys on `role="separator"`, and single-pointer step/reset buttons revealed
 * on hover and focus-within (WCAG 2.2 SC 2.1.1, SC 2.5.7, SC 4.1.2).
 */
export const SplitHandle: React.FC<SplitHandleProps> = ({
  orientation,
  container,
  value,
  min,
  max,
  defaultValue,
  step,
  unit = 'percent',
  reverse = false,
  onChange,
  label,
  className,
}) => {
  const [dragging, setDragging] = useState(false);
  const vertical = orientation === 'vertical'; // vertical line: splits left/right
  const resolvedStep = step ?? (unit === 'px' ? 40 : 0.03);
  const safeValue = clamp(value, min, max);
  const safeDefault = clamp(defaultValue, min, max);

  const commit = (next: number) => {
    const clamped = clamp(next, min, max);
    onChange(unit === 'px' ? Math.round(clamped) : clamped);
  };

  // Moving the divider toward start (left/up) or end (right/down).
  const moveStart = () => commit(safeValue + (reverse ? resolvedStep : -resolvedStep));
  const moveEnd = () => commit(safeValue + (reverse ? -resolvedStep : resolvedStep));
  const reset = () => commit(safeDefault);

  const atStartLimit = reverse ? safeValue >= max : safeValue <= min;
  const atEndLimit = reverse ? safeValue <= min : safeValue >= max;

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    const el = container.current;
    if (!el) return;
    e.preventDefault();
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    setDragging(true);
    const rect = el.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      if (unit === 'px') {
        const px = vertical
          ? reverse
            ? rect.right - ev.clientX
            : ev.clientX - rect.left
          : reverse
            ? rect.bottom - ev.clientY
            : ev.clientY - rect.top;
        commit(px);
      } else {
        const raw = vertical ? (ev.clientX - rect.left) / rect.width : (ev.clientY - rect.top) / rect.height;
        commit(reverse ? 1 - raw : raw);
      }
    };
    const up = () => {
      setDragging(false);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.body.style.cursor = vertical ? 'col-resize' : 'row-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    const startKey = vertical ? 'ArrowLeft' : 'ArrowUp';
    const endKey = vertical ? 'ArrowRight' : 'ArrowDown';
    if (e.key === startKey) {
      e.preventDefault();
      moveStart();
    } else if (e.key === endKey) {
      e.preventDefault();
      moveEnd();
    } else if (e.key === 'Home') {
      e.preventDefault();
      commit(min);
    } else if (e.key === 'End') {
      e.preventDefault();
      commit(max);
    }
  };

  const ariaNow = unit === 'px' ? Math.round(safeValue) : Math.round(safeValue * 100);
  const ariaMin = unit === 'px' ? Math.round(min) : Math.round(min * 100);
  const ariaMax = unit === 'px' ? Math.round(max) : Math.round(max * 100);
  const ariaText = unit === 'px' ? `${ariaNow} px` : `${ariaNow}%`;

  const startDirLabel = vertical ? 'left' : 'up';
  const endDirLabel = vertical ? 'right' : 'down';
  const btnClass =
    'flex h-5 w-5 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-accent hover:text-foreground disabled:pointer-events-none disabled:opacity-40 focus-ring';

  return (
    <div className={cn('group relative flex shrink-0 items-center justify-center', vertical ? 'w-3' : 'h-3', className)}>
      <div
        role="separator"
        aria-orientation={vertical ? 'vertical' : 'horizontal'}
        aria-label={label}
        aria-valuenow={ariaNow}
        aria-valuemin={ariaMin}
        aria-valuemax={ariaMax}
        aria-valuetext={ariaText}
        tabIndex={0}
        onPointerDown={onPointerDown}
        onKeyDown={onKeyDown}
        onDoubleClick={reset}
        className={cn(
          'flex h-full w-full touch-none items-center justify-center outline-hidden focus-visible:ring-2 focus-visible:ring-ring',
          vertical ? 'cursor-col-resize' : 'cursor-row-resize'
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'rounded-full transition-colors duration-150',
            vertical ? 'h-10 w-1' : 'h-1 w-10',
            dragging ? 'bg-primary' : 'bg-border group-hover:bg-muted-foreground/50 group-focus-within:bg-primary'
          )}
        />
      </div>
      <div
        role="group"
        aria-label={`${label} controls`}
        className={cn(
          'absolute z-20 hidden items-center gap-0.5 rounded-md border border-border bg-popover/95 p-0.5 shadow-sm group-hover:flex group-focus-within:flex',
          vertical ? 'flex-col' : 'flex-row'
        )}
      >
        <button
          type="button"
          aria-label={`${label}: move ${startDirLabel}`}
          title={`Move ${startDirLabel}`}
          disabled={atStartLimit}
          onClick={moveStart}
          className={btnClass}
        >
          {vertical ? <ChevronLeft className="h-3.5 w-3.5" /> : <ChevronUp className="h-3.5 w-3.5" />}
        </button>
        <button
          type="button"
          aria-label={`${label}: reset size`}
          title="Reset size"
          onClick={reset}
          className={btnClass}
        >
          <RotateCcw className="h-3 w-3" />
        </button>
        <button
          type="button"
          aria-label={`${label}: move ${endDirLabel}`}
          title={`Move ${endDirLabel}`}
          disabled={atEndLimit}
          onClick={moveEnd}
          className={btnClass}
        >
          {vertical ? <ChevronRight className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
        </button>
      </div>
    </div>
  );
};
