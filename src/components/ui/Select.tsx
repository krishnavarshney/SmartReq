import React from 'react';
import {
  Select as ShadSelect,
  SelectContent as ShadSelectContent,
  SelectItem as ShadSelectItem,
  SelectSeparator,
  SelectTrigger as ShadSelectTrigger,
  SelectValue as ShadSelectValue,
} from '../shadcn/select';
import { cn } from '../../lib/utils';

/**
 * shadcn (Radix) Select with the app's API and density. Radix provides typeahead,
 * full keyboard support, collision-aware positioning and correct ARIA.
 */
interface SelectProps {
  children: React.ReactNode;
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  disabled?: boolean;
}

export const Select: React.FC<SelectProps> = ({ children, ...props }) => <ShadSelect {...props}>{children}</ShadSelect>;

export const SelectTrigger = React.forwardRef<HTMLButtonElement, React.ButtonHTMLAttributes<HTMLButtonElement>>(({ children, className, ...props }, ref) => (
  <ShadSelectTrigger
    ref={ref}
    size="sm"
    className={cn('h-8 min-w-0 gap-1.5 px-2.5 text-body shadow-none touch:h-10 [&>span]:flex [&>span]:items-center [&>span]:gap-2', className)}
    {...props}
  >
    {children}
  </ShadSelectTrigger>
));
SelectTrigger.displayName = 'SelectTrigger';

export const SelectValue: React.FC<{ placeholder?: string; className?: string }> = ({ placeholder, className }) => (
  <ShadSelectValue placeholder={placeholder} className={className} />
);

export const SelectContent: React.FC<{ children: React.ReactNode; className?: string }> = ({ children, className }) => (
  <ShadSelectContent position="popper" sideOffset={4} className={cn('max-h-72 min-w-(--radix-select-trigger-width)', className)}>
    {children}
  </ShadSelectContent>
);

export const SelectItem = React.forwardRef<HTMLDivElement, { value: string; disabled?: boolean; className?: string; children: React.ReactNode }>(
  ({ value, disabled, className, children }, ref) => (
    <ShadSelectItem ref={ref} value={value} disabled={disabled} className={cn('text-body touch:py-2.5', className)}>
      {children}
    </ShadSelectItem>
  )
);
SelectItem.displayName = 'SelectItem';

export { SelectSeparator };
