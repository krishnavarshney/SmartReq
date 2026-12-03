import React from 'react';
import { Textarea as ShadTextarea } from '../shadcn/textarea';
import { cn } from '../../lib/utils';

interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  invalid?: boolean;
}

/** shadcn Textarea at the app's type size. */
export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(({ className, invalid, ...props }, ref) => (
  <ShadTextarea
    ref={ref}
    aria-invalid={invalid || undefined}
    className={cn('min-h-[80px] px-2.5 py-2 text-body shadow-none md:text-body', className)}
    {...props}
  />
));
Textarea.displayName = 'Textarea';
