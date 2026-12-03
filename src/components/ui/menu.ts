import type React from 'react';

/** What a menu body needs from an item, so one renderer can feed both the dropdown and the right-click menu. */
export type MenuItemComponent = React.ComponentType<{
  onClick?: () => void;
  destructive?: boolean;
  disabled?: boolean;
  className?: string;
  children?: React.ReactNode;
}>;
