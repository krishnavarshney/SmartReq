import React from 'react';
import { ButtonGroup as ShadButtonGroup } from '../shadcn/button-group';
import { cn } from '../../lib/utils';

/**
 * shadcn Button Group that also joins buttons wrapped in the app's Tooltip
 * (which puts each trigger in a <span>): the joined borders and radii are
 * applied to the button inside the span as well as to direct children.
 */
export const ButtonGroup: React.FC<{ children: React.ReactNode; className?: string; 'aria-label'?: string }> = ({ children, className, ...props }) => (
  <ShadButtonGroup
    className={cn(
      '[&>span:not(:first-child)>button]:rounded-l-none [&>span:not(:first-child)>button]:border-l-0 [&>span:not(:last-child)>button]:rounded-r-none [&>span>button:focus-visible]:relative [&>span>button:focus-visible]:z-10',
      className
    )}
    {...props}
  >
    {children}
  </ShadButtonGroup>
);
