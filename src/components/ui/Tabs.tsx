import React, { createContext, useContext } from 'react';
import { Tabs as ShadTabs, TabsContent as ShadTabsContent, TabsList as ShadTabsList, TabsTrigger as ShadTabsTrigger } from '../shadcn/tabs';
import { cn } from '../../lib/utils';

/**
 * shadcn (Radix) Tabs with the app's two looks: `underline` (shadcn "line") for
 * section strips and `pills` (shadcn "default") for compact view switchers.
 * Radix provides roving focus, arrow keys, Home/End and the ARIA wiring.
 */
type TabsVariant = 'underline' | 'pills';

const TabsStyle = createContext<{ variant: TabsVariant; vertical: boolean }>({ variant: 'underline', vertical: false });

interface TabsProps {
  children: React.ReactNode;
  defaultValue?: string;
  value?: string;
  onValueChange?: (value: string) => void;
  className?: string;
  orientation?: 'horizontal' | 'vertical';
  variant?: TabsVariant;
}

export const Tabs: React.FC<TabsProps> = ({ children, className, orientation = 'horizontal', variant = 'underline', ...props }) => (
  <TabsStyle.Provider value={{ variant, vertical: orientation === 'vertical' }}>
    {/* Callers own the layout: drop shadcn's flex/gap on the root. */}
    <ShadTabs orientation={orientation} className={cn('block gap-0', className)} {...props}>
      {children}
    </ShadTabs>
  </TabsStyle.Provider>
);

export const TabsList = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(({ className, children, ...props }, ref) => {
  const { variant, vertical } = useContext(TabsStyle);
  const look = vertical
    ? 'h-auto w-full flex-col items-stretch gap-0.5 bg-transparent p-0'
    : variant === 'pills'
      ? // max-w-full + justify-start: the shadcn list is w-fit, so without a cap it widens its container instead of scrolling.
        'h-auto max-w-full justify-start gap-0.5 rounded-lg p-0.5'
      : 'h-auto w-full justify-start gap-1 rounded-none border-b border-border p-0';
  return (
    <ShadTabsList ref={ref} variant={variant === 'pills' && !vertical ? 'default' : 'line'} className={cn(look, className)} {...props}>
      {children}
    </ShadTabsList>
  );
});
TabsList.displayName = 'TabsList';

interface TabsTriggerProps {
  value: string;
  children: React.ReactNode;
  badge?: number | string | React.ReactNode;
  disabled?: boolean;
  icon?: React.ReactNode;
  className?: string;
  title?: string;
}

export const TabsTrigger: React.FC<TabsTriggerProps> = ({ value, children, badge, disabled, icon, className, title }) => {
  const { variant, vertical } = useContext(TabsStyle);
  const isNodeBadge = React.isValidElement(badge);
  const showBadge =
    isNodeBadge || (badge !== undefined && badge !== null && badge !== 0 && badge !== '' && String(badge).toLowerCase() !== 'none' && String(badge) !== '0');

  const shape = vertical
    ? // shadcn's line variant clears the active background; restore it so the gliding indicator has a look to carry.
      'h-8 w-full justify-start rounded-md px-2.5 touch:h-10 after:hidden group-data-[variant=line]/tabs-list:data-[state=active]:bg-accent dark:group-data-[variant=line]/tabs-list:data-[state=active]:bg-accent'
    : variant === 'pills'
      ? 'h-7 flex-none px-2.5 touch:h-9'
      : // Underline: indicator sits on the strip's bottom border.
        // Focus ring drawn inside the tab: the strip scrolls (overflow clips), so an outer ring showed only its sides.
        'h-9 flex-none rounded-none px-2.5 touch:h-10 group-data-[orientation=horizontal]/tabs:after:bottom-[-1px] after:bg-primary focus-visible:rounded-md focus-visible:outline-0 focus-visible:border-transparent focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/60';

  return (
    <ShadTabsTrigger
      value={value}
      disabled={disabled}
      title={title}
      className={cn('group gap-1.5 text-body text-muted-foreground data-[state=active]:text-foreground', shape, className)}
    >
      {icon && <span className="flex [&_svg]:size-3.5">{icon}</span>}
      <span className={vertical ? 'flex-1 truncate text-left' : undefined}>{children}</span>
      {showBadge &&
        (isNodeBadge ? (
          <span className="text-meta font-medium">{badge}</span>
        ) : (
          <span className="min-w-[18px] max-w-[80px] truncate rounded bg-muted px-1 py-px text-center text-meta font-semibold tabular-nums text-muted-foreground group-data-[state=active]:bg-primary/15 group-data-[state=active]:text-primary">
            {badge}
          </span>
        ))}
    </ShadTabsTrigger>
  );
};

interface TabContentProps {
  value: string;
  children: React.ReactNode;
  className?: string;
  /** Keep the panel mounted (hidden) when inactive, preserving internal state. */
  forceMount?: boolean;
}

export const TabsContent: React.FC<TabContentProps> = ({ value, children, className, forceMount }) => (
  <ShadTabsContent
    value={value}
    forceMount={forceMount || undefined}
    className={cn('flex-none outline-hidden data-[state=inactive]:hidden', className ?? 'h-full')}
  >
    {children}
  </ShadTabsContent>
);
