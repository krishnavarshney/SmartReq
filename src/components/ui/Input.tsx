import React from 'react';
import { Input as ShadInput } from '../shadcn/input';
import { InputGroup, InputGroupAddon, InputGroupInput } from '../shadcn/input-group';
import { cn } from '../../lib/utils';

export type InputSize = 'sm' | 'md' | 'lg';

interface InputProps extends Omit<React.InputHTMLAttributes<HTMLInputElement>, 'size'> {
  size?: InputSize;
  /** Render a leading icon inside the field (shadcn Input Group). */
  icon?: React.ReactNode;
  invalid?: boolean;
}

const SIZES: Record<InputSize, string> = {
  sm: 'h-7 px-2 text-xs md:text-xs touch:h-10',
  md: 'h-8 px-2.5 text-body md:text-body touch:h-10',
  lg: 'h-10 px-3 text-body md:text-body touch:h-11',
};

/** Shared field look for non-shadcn inputs (textareas, custom editors). */
export const inputBaseClass =
  'w-full rounded-md border bg-transparent dark:bg-input/30 text-foreground placeholder:text-muted-foreground ' +
  'transition-[border-color,box-shadow] duration-150 outline-hidden focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 ' +
  'disabled:cursor-not-allowed disabled:opacity-50';

/** shadcn Input at the app's density; with `icon`, a shadcn Input Group. */
export const Input = React.forwardRef<HTMLInputElement, InputProps>(({ className, size = 'md', icon, invalid, ...props }, ref) => {
  if (!icon) {
    return <ShadInput ref={ref} aria-invalid={invalid || undefined} className={cn('shadow-none', SIZES[size], className)} {...props} />;
  }
  const height = size === 'sm' ? 'h-7 touch:h-10' : size === 'lg' ? 'h-10 touch:h-11' : 'h-8 touch:h-10';
  return (
    <InputGroup className={cn('shadow-none', height)}>
      <InputGroupAddon className="pl-2.5 text-muted-foreground [&>svg]:size-4">{icon}</InputGroupAddon>
      <InputGroupInput
        ref={ref}
        aria-invalid={invalid || undefined}
        className={cn('h-full pl-1.5', size === 'sm' ? 'text-xs md:text-xs' : 'text-body md:text-body', className)}
        {...props}
      />
    </InputGroup>
  );
});
Input.displayName = 'Input';
