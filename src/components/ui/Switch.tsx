import React from 'react';
import { Switch as ShadSwitch } from '../shadcn/switch';

interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  id?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  'aria-label'?: string;
  'aria-labelledby'?: string;
}

/** shadcn (Radix) switch; `sm` for dense toolbars. */
export const Switch: React.FC<SwitchProps> = ({ size = 'md', ...props }) => (
  <ShadSwitch size={size === 'sm' ? 'sm' : 'default'} {...props} />
);
