import React, { useEffect, useRef, useState } from 'react';
import { Popover, PopoverContent, PopoverTrigger } from '../shadcn/popover';
import { cn } from '../../lib/utils';

interface MetricPopoverProps {
  /** Trigger content (rendered inside a button). */
  children: React.ReactNode;
  content: React.ReactNode;
  label: string;
  className?: string;
}

/**
 * Status-bar metric (time, size) with a breakdown card, on shadcn's Popover:
 * click or tap toggles it (works on touch), Escape and outside clicks close it,
 * and on mouse devices it also opens on hover.
 */
export const MetricPopover: React.FC<MetricPopoverProps> = ({ children, content, label, className }) => {
  const [open, setOpen] = useState(false);
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);

  const hoverOpen = (next: boolean) => (e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setOpen(next), 120);
  };

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={label}
          onPointerEnter={hoverOpen(true)}
          onPointerLeave={hoverOpen(false)}
          className={cn(
            'inline-flex h-7 items-center gap-1 rounded-md px-1.5 text-xs tabular-nums text-muted-foreground hover:bg-accent hover:text-foreground focus-ring touch:h-10',
            className
          )}
        >
          {children}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="center"
        sideOffset={6}
        onPointerEnter={hoverOpen(true)}
        onPointerLeave={hoverOpen(false)}
        onOpenAutoFocus={(e) => e.preventDefault()}
        className="w-80 max-w-[calc(100vw-16px)] p-3 text-xs"
      >
        {content}
      </PopoverContent>
    </Popover>
  );
};
