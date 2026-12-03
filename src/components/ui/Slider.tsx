import React from 'react';
import { Slider as ShadSlider } from '../shadcn/slider';
import { cn } from '../../lib/utils';

interface SliderProps {
  value: number[];
  onValueChange: (value: number[]) => void;
  min?: number;
  max?: number;
  step?: number;
  className?: string;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
}

/** shadcn (Radix) slider: keyboard, touch and screen-reader support built in. */
export const Slider: React.FC<SliderProps> = ({ className, ...props }) => <ShadSlider className={cn('touch:py-2', className)} {...props} />;
