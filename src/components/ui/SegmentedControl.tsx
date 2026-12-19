import React from 'react';
import { ToggleGroup, ToggleGroupItem } from '../shadcn/toggle-group';
import { cn } from '../../lib/utils';

interface SegmentedControlProps {
  options: { value: string; label: React.ReactNode; icon?: React.ReactNode }[];
  value: string;
  onChange: (value: string) => void;
  size?: 'sm' | 'md';
  className?: string;
  'aria-label'?: string;
}

/**
 * Single-choice segmented control on shadcn's Toggle Group (Radix roving focus,
 * arrow keys). Selecting the active segment again keeps it selected.
 */
export const SegmentedControl: React.FC<SegmentedControlProps> = ({ options, value, onChange, size = 'md', className, ...rest }) => (
  <ToggleGroup
    type="single"
    value={value}
    onValueChange={(v) => v && onChange(v)}
    aria-label={rest['aria-label']}
    spacing={2}
    className={cn('gap-0.5 rounded-lg bg-muted p-0.5', className)}
  >
    {options.map((option) => (
      <ToggleGroupItem
        key={option.value}
        value={option.value}
        className={cn(
          'gap-1.5 rounded-md font-medium text-muted-foreground hover:bg-transparent hover:text-foreground data-[state=on]:bg-card data-[state=on]:text-foreground data-[state=on]:shadow-[0_1px_2px_rgb(0_0_0/0.15)] data-[state=on]:ring-1 data-[state=on]:ring-muted-foreground/80 [&_svg]:size-3.5',
          size === 'sm' ? 'h-6 min-w-0 px-2 text-xs touch:h-9' : 'h-7 min-w-0 px-2.5 text-body touch:h-9'
        )}
      >
        {option.icon}
        {option.label}
      </ToggleGroupItem>
    ))}
  </ToggleGroup>
);
