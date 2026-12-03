import React from 'react';
import { Checkbox as ShadCheckbox } from '../shadcn/checkbox';
import { cn } from '../../lib/utils';

interface CheckboxProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  className?: string;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
}

/** shadcn (Radix) checkbox with a larger invisible hit area, bigger again on touch screens. */
export const Checkbox: React.FC<CheckboxProps> = ({ checked, onCheckedChange, className, ...props }) => (
  <ShadCheckbox
    checked={checked}
    onCheckedChange={(state) => onCheckedChange(state === true)}
    className={cn('relative before:absolute before:-inset-1.5 touch:before:-inset-3', className)}
    {...props}
  />
);
