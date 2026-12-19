import React from 'react';
import { cn } from '../../lib/utils';

export interface ActionRowProps extends React.HTMLAttributes<HTMLElement> {
  /** Element tag to render. Use 'li' inside semantic lists. */
  as?: 'div' | 'li';
}

/**
 * Shared row wrapper that places primary row selection and trailing action
 * triggers as siblings inside a `group relative` container so actions can
 * reveal on hover, keyboard focus-within, or an expanded menu without nesting
 * interactive elements.
 */
export const ActionRow = React.forwardRef<HTMLElement, ActionRowProps>(({ as = 'div', className, children, ...props }, ref) => {
  const Component = as as React.ElementType;
  return (
    <Component ref={ref} className={cn('group relative', className)} {...props}>
      {children}
    </Component>
  );
});
ActionRow.displayName = 'ActionRow';

export interface ActionRowActionsProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Keep actions visible on coarse (touch) pointers where hover does not exist. */
  alwaysOnTouch?: boolean;
}

/**
 * Trailing sibling container for row action triggers. Reveals on row hover,
 * keyboard focus within the row, or when a contained menu trigger has
 * `aria-expanded="true"`. Keep triggers in the tab order (`tabIndex={0}`).
 */
export const ActionRowActions: React.FC<ActionRowActionsProps> = ({
  alwaysOnTouch = false,
  className,
  onClick,
  onDoubleClick,
  children,
  ...props
}) => (
  <div
    className={cn(
      'hidden shrink-0 items-center group-hover:flex group-focus-within:flex has-[[aria-expanded=true]]:flex',
      alwaysOnTouch && '[@media(pointer:coarse)]:flex',
      className
    )}
    onClick={(e) => {
      e.stopPropagation();
      onClick?.(e);
    }}
    onDoubleClick={(e) => {
      e.stopPropagation();
      onDoubleClick?.(e);
    }}
    {...props}
  >
    {children}
  </div>
);
