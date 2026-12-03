import React from 'react';
import { Tooltip as ShadTooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '../shadcn/tooltip';
import { Kbd as ShadKbd } from '../shadcn/kbd';
import { cn } from '../../lib/utils';

interface TooltipProps {
  content: React.ReactNode;
  children: React.ReactElement;
  side?: 'top' | 'bottom' | 'right' | 'left';
  /** Keyboard hint rendered as a kbd chip after the content. */
  shortcut?: string;
  /** Override the app-wide open delay for this tooltip. */
  delay?: number;
}

/**
 * App-wide tooltip settings. Radix's skipDelayDuration gives the "warm" behavior:
 * once one tooltip has shown, neighbours open instantly for 500ms, so sweeping
 * across a toolbar doesn't re-pay the delay on every button.
 */
export const AppTooltipProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <TooltipProvider delayDuration={350} skipDelayDuration={500}>
    {children}
  </TooltipProvider>
);

/**
 * shadcn Tooltip with the app's simpler API. The trigger is wrapped in a span so
 * tooltips also work on disabled buttons and on children that don't forward refs.
 */
export const Tooltip: React.FC<TooltipProps> = ({ content, children, side = 'top', shortcut, delay }) => {
  if (!content) return children;
  return (
    <ShadTooltip delayDuration={delay}>
      <TooltipTrigger asChild>
        <span className="inline-flex">{children}</span>
      </TooltipTrigger>
      <TooltipContent side={side} sideOffset={6} className="flex max-w-xs items-center gap-2 px-2 py-1 font-medium">
        <span>{content}</span>
        {shortcut && <ShadKbd>{shortcut}</ShadKbd>}
      </TooltipContent>
    </ShadTooltip>
  );
};

/** shadcn Kbd at the app's compact size. */
export const Kbd: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className }) => (
  <ShadKbd className={cn('h-[18px] min-w-[18px] rounded border border-border text-meta', className)}>{children}</ShadKbd>
);
