import React from 'react';
import {
  ContextMenu as ShadContextMenu,
  ContextMenuContent as ShadContextMenuContent,
  ContextMenuItem as ShadContextMenuItem,
  ContextMenuLabel as ShadContextMenuLabel,
  ContextMenuSeparator as ShadContextMenuSeparator,
  ContextMenuTrigger as ShadContextMenuTrigger,
} from '../shadcn/context-menu';
import { cn } from '../../lib/utils';

/**
 * shadcn (Radix) right-click menu. Opens on right click, long-press and the
 * keyboard context-menu key; grows from the pointer and stays inside the viewport.
 */
export const ContextMenu: React.FC<{ children: React.ReactNode; onOpenChange?: (open: boolean) => void }> = ({ children, onOpenChange }) => (
  <ShadContextMenu modal={false} onOpenChange={onOpenChange}>
    {children}
  </ShadContextMenu>
);

export const ContextMenuTrigger: React.FC<{ children: React.ReactElement }> = ({ children }) => (
  <ShadContextMenuTrigger asChild>{children}</ShadContextMenuTrigger>
);

interface ContentProps {
  children: React.ReactNode;
  className?: string;
  'aria-label'?: string;
  /** Where focus goes when the menu closes (call `preventDefault` to place it yourself). */
  onCloseAutoFocus?: (event: Event) => void;
}

export const ContextMenuContent: React.FC<ContentProps> = ({ children, className, ...props }) => (
  <ShadContextMenuContent className={cn('min-w-44', className)} {...props}>
    {children}
  </ShadContextMenuContent>
);

interface ItemProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onSelect'> {
  destructive?: boolean;
  disabled?: boolean;
  onSelect?: (event: Event) => void;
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

export const ContextMenuLabel: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className }) => (
  <ShadContextMenuLabel className={cn('text-meta font-medium text-muted-foreground', className)}>{children}</ShadContextMenuLabel>
);
