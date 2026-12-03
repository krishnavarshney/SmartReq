import React from 'react';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from '../shadcn/empty';
import { cn } from '../../lib/utils';

interface EmptyStateProps {
  icon?: React.ReactNode;
  title?: string;
  message: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  /** compact: for small panels and table bodies. */
  compact?: boolean;
}

/**
 * Empty, error and "nothing yet" states on shadcn's Empty. Deliberately not using
 * EmptyMedia's icon tile: the icon sits inline with the title so the action, not
 * decoration, carries the weight (the stacked tile is the stock generated-UI card).
 */
export const EmptyState: React.FC<EmptyStateProps> = ({ icon, title, message, children, className, compact = false }) => (
  <Empty className={cn('h-full gap-3 border-0', compact ? 'p-4 md:p-4' : 'p-8 md:p-8', className)}>
    <EmptyHeader className={compact ? 'gap-1' : 'gap-1.5'}>
      {title ? (
        <EmptyTitle className={cn('flex items-center gap-2 font-medium tracking-normal', compact ? 'text-xs' : 'text-body')}>
          {icon && <span className="flex text-muted-foreground [&_svg]:size-4">{icon}</span>}
          {title}
        </EmptyTitle>
      ) : (
        icon && <span className="flex text-muted-foreground [&_svg]:size-4">{icon}</span>
      )}
      <EmptyDescription className={compact ? 'text-xs' : 'text-body'}>{message}</EmptyDescription>
    </EmptyHeader>
    {children && <EmptyContent className="w-auto max-w-none flex-row flex-wrap justify-center gap-2">{children}</EmptyContent>}
  </Empty>
);
