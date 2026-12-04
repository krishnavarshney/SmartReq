import React from 'react';
import { Button as ShadButton } from '../shadcn/button';
import { Spinner } from '../shadcn/spinner';
import { AnimateIcon } from '@animate-ui/react/icons';
import { cn } from '../../lib/utils';

export type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'destructive' | 'outline' | 'subtle';
export type ButtonSize = 'xs' | 'sm' | 'md' | 'lg';

interface ButtonProps extends React.ButtonHTMLAttributes<HTMLButtonElement> {
  isLoading?: boolean;
  variant?: ButtonVariant;
  size?: ButtonSize;
  /** Render the child element (e.g. a link) with button styling, via Radix Slot. */
  asChild?: boolean;
}

/**
 * App button on top of shadcn's Button. Keeps the app's variant names and its
 * denser size scale (28/32px controls, 13px text), adds press feedback and
 * larger targets on touch screens. Classes merge with `cn`, so a caller's
 * `hidden md:inline-flex` reliably overrides the base `inline-flex`.
 *
 * Animated icons (`ui/icons`) inside a button play when the button is hovered
 * (`AnimateIcon animateOnHover`). Plain lucide icons stay still; reduced motion
 * keeps every icon at rest.
 */
const VARIANT: Record<ButtonVariant, { shad: 'default' | 'secondary' | 'outline' | 'ghost' | 'destructive'; extra?: string }> = {
  primary: { shad: 'default' },
  secondary: { shad: 'secondary', extra: 'border border-border hover:bg-accent hover:border-input' },
  outline: { shad: 'outline', extra: 'dark:bg-transparent dark:hover:bg-accent' },
  ghost: { shad: 'ghost', extra: 'text-muted-foreground' },
  subtle: { shad: 'ghost', extra: 'bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary' },
  destructive: { shad: 'destructive', extra: 'text-destructive-foreground dark:bg-destructive dark:hover:bg-destructive/90' },
};

const SIZE: Record<ButtonSize, { shad: 'xs' | 'sm' | 'lg'; extra: string }> = {
  xs: { shad: 'xs', extra: 'text-xs touch:h-9' },
  sm: { shad: 'sm', extra: 'h-7 gap-1.5 px-2.5 text-xs touch:h-10' },
  md: { shad: 'sm', extra: 'h-8 px-3 text-body touch:h-10' },
  lg: { shad: 'lg', extra: 'h-10 px-4 text-body touch:h-11' },
};

const ICON_SIZE: Record<ButtonSize, { shad: 'icon-xs' | 'icon-sm' | 'icon-lg'; extra: string }> = {
  xs: { shad: 'icon-xs', extra: 'touch:size-9' },
  sm: { shad: 'icon-sm', extra: 'size-7 touch:size-10' },
  md: { shad: 'icon-sm', extra: 'touch:size-10' },
  lg: { shad: 'icon-lg', extra: 'touch:size-11' },
};

const PRESS =
  'active:scale-[0.97] motion-reduce:active:scale-100 transition-[background-color,border-color,color,box-shadow,opacity,transform] duration-150 ease-out';

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ children, isLoading = false, variant = 'primary', size = 'md', className, type = 'button', disabled, asChild, ...props }, ref) => {
    const v = VARIANT[variant];
    const s = SIZE[size];
    return (
      <AnimateIcon animateOnHover asChild>
      <ShadButton
        ref={ref}
        type={asChild ? undefined : type}
        asChild={asChild}
        variant={v.shad}
        size={s.shad}
        disabled={isLoading || disabled}
        aria-busy={isLoading || undefined}
        className={cn('font-medium', PRESS, v.extra, s.extra, className)}
        {...props}
      >
        {asChild ? (
          children
        ) : (
          <>
            {isLoading && <Spinner className="size-3.5" />}
            {children}
          </>
        )}
      </ShadButton>
      </AnimateIcon>
    );
  }
);
Button.displayName = 'Button';

/** Square icon-only button. Always pass an `aria-label`. */
export const IconButton = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ children, className, variant = 'ghost', size = 'md', isLoading, type = 'button', disabled, ...props }, ref) => {
    const v = VARIANT[variant];
    const s = ICON_SIZE[size];
    return (
      <AnimateIcon animateOnHover asChild>
      <ShadButton
        ref={ref}
        type={type}
        variant={v.shad}
        size={s.shad}
        disabled={isLoading || disabled}
        aria-busy={isLoading || undefined}
        className={cn(PRESS, v.extra, s.extra, className)}
        {...props}
      >
        {isLoading ? <Spinner className="size-3.5" /> : children}
      </ShadButton>
      </AnimateIcon>
    );
  }
);
IconButton.displayName = 'IconButton';
