import React from 'react';
import {
  DropdownMenu as ShadDropdownMenu,
  DropdownMenuContent as ShadDropdownMenuContent,
  DropdownMenuItem as ShadDropdownMenuItem,
  DropdownMenuLabel as ShadDropdownMenuLabel,
  DropdownMenuSeparator as ShadDropdownMenuSeparator,
  DropdownMenuTrigger as ShadDropdownMenuTrigger,
} from '../shadcn/dropdown-menu';
import { cn } from '../../lib/utils';

/**
 * shadcn (Radix) dropdown menu: focus management, typeahead, arrow keys,
 * collision handling and the trigger-anchored transform origin come from Radix.
 */
export const DropdownMenu: React.FC<{ children: React.ReactNode; open?: boolean; onOpenChange?: (open: boolean) => void }> = (props) => (
  <ShadDropdownMenu modal={false} {...props} />
);

export const DropdownMenuTrigger = ShadDropdownMenuTrigger;

export const DropdownMenuContent: React.FC<{ children: React.ReactNode; className?: string; align?: 'start' | 'center' | 'end' }> = ({
  children,
  className,
  align = 'end',
}) => (
  <ShadDropdownMenuContent align={align} sideOffset={4} className={cn('min-w-40', className)}>
    {children}
  </ShadDropdownMenuContent>
);

interface ItemProps extends Omit<React.HTMLAttributes<HTMLDivElement>, 'onSelect'> {
  destructive?: boolean;
  disabled?: boolean;
  onSelect?: (event: Event) => void;
}

export const DropdownMenuItem = React.forwardRef<HTMLDivElement, ItemProps>(({ destructive, className, ...props }, ref) => (
  <ShadDropdownMenuItem
    ref={ref}
    variant={destructive ? 'destructive' : 'default'}
    className={cn('h-8 text-body touch:h-10', className)}
    {...props}
  />
));
DropdownMenuItem.displayName = 'DropdownMenuItem';

export const DropdownMenuSeparator: React.FC = () => <ShadDropdownMenuSeparator />;

export const DropdownMenuLabel: React.FC<{ children: React.ReactNode }> = ({ children }) => (
  <ShadDropdownMenuLabel className="text-meta font-medium tracking-wide text-muted-foreground uppercase">{children}</ShadDropdownMenuLabel>
);
