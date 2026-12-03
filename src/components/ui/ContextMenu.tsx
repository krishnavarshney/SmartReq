import React from 'react';
import {
  ContextMenu as ShadContextMenu,
  ContextMenuContent as ShadContextMenuContent,
  ContextMenuItem as ShadContextMenuItem,
  ContextMenuSeparator as ShadContextMenuSeparator,
  ContextMenuTrigger as ShadContextMenuTrigger,
} from '../shadcn/context-menu';
import { cn } from '../../lib/utils';

/**
 * shadcn (Radix) right-click menu. Opens on right click, long-press and the
 * keyboard context-menu key; grows from the pointer and stays inside the viewport.
 */
export const ContextMenu: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <ShadContextMenu modal={false}>{children}</ShadContextMenu>
);

export const ContextMenuTrigger: React.FC<{ children: React.ReactElement }> = ({ children }) => (
  <ShadContextMenuTrigger asChild>{children}</ShadContextMenuTrigger>
);

export const ContextMenuContent: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className }) => (
  <ShadContextMenuContent className={cn('min-w-44', className)}>{children}</ShadContextMenuContent>
);

interface ItemProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onSelect'> {
  destructive?: boolean;
  disabled?: boolean;
}

export const ContextMenuItem = React.forwardRef<HTMLDivElement, ItemProps>(({ destructive, className, ...props }, ref) => (
  <ShadContextMenuItem
    ref={ref}
    variant={destructive ? 'destructive' : 'default'}
    className={cn('h-8 text-body touch:h-10', className)}
    {...props}
  />
));
ContextMenuItem.displayName = 'ContextMenuItem';

export const ContextMenuSeparator: React.FC = () => <ShadContextMenuSeparator />;
