import React from 'react';
import { Spinner as ShadSpinner } from '../shadcn/spinner';
import { cn } from '../../lib/utils';

interface SpinnerProps {
  className?: string;
}

/** shadcn Spinner; inherits the current text color. */
export const Spinner: React.FC<SpinnerProps> = ({ className }) => <ShadSpinner className={cn('size-4', className)} />;
