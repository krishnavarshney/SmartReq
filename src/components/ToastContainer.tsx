import React from 'react';
import { Toaster } from './shadcn/sonner';

/** shadcn's Sonner toaster, styled to the app's popover surface and type scale. */
export const ToastContainer: React.FC = () => (
  <Toaster
    position="bottom-right"
    visibleToasts={4}
    toastOptions={{
      classNames: {
        toast: 'font-sans text-body shadow-popover',
        title: 'text-body font-normal leading-5',
        closeButton: 'border-border bg-popover text-muted-foreground hover:text-foreground',
        success: '[&_[data-icon]]:text-success-text',
        error: '[&_[data-icon]]:text-destructive-text',
        info: '[&_[data-icon]]:text-info-text',
      },
    }}
  />
);
