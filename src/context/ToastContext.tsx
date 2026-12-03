import React, { createContext, useCallback, useContext, useEffect, useMemo } from 'react';
import { toast } from 'sonner';
import { ToastMessage } from '../types';
import { STORAGE_ERROR_EVENT } from '../hooks/usePersistentState';

interface ToastContextType {
  /** duration in ms (0 keeps it until dismissed). Errors default to a longer duration. */
  addToast: (message: string, type: ToastMessage['type'], duration?: number, dismissible?: boolean) => void;
  dismissToast: (id: string | number) => void;
}

const ToastContext = createContext<ToastContextType | undefined>(undefined);

/**
 * App toast API on top of Sonner (rendered by <ToastContainer />). Sonner gives
 * stacking, swipe-to-dismiss, pause on hover/focus, interruptible motion and an
 * aria-live region. Same message + type reuses one toast instead of stacking.
 */
export const ToastProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const addToast = useCallback((message: string, type: ToastMessage['type'], duration?: number, dismissible: boolean = true) => {
    const ms = duration ?? (type === 'error' ? 6000 : 3500);
    toast[type](message, {
      id: `${type}:${message}`,
      duration: ms === 0 ? Infinity : ms,
      dismissible,
      closeButton: dismissible,
    });
  }, []);

  const dismissToast = useCallback((id: string | number) => {
    toast.dismiss(id);
  }, []);

  useEffect(() => {
    const onStorageError = () =>
      addToast('Browser storage is full. Recent changes are kept in memory but will be lost on reload. Export your workspace from Settings.', 'error', 0);
    window.addEventListener(STORAGE_ERROR_EVENT, onStorageError);
    return () => window.removeEventListener(STORAGE_ERROR_EVENT, onStorageError);
  }, [addToast]);

  const value = useMemo(() => ({ addToast, dismissToast }), [addToast, dismissToast]);
  return <ToastContext.Provider value={value}>{children}</ToastContext.Provider>;
};

export const useToast = (): ToastContextType => {
  const context = useContext(ToastContext);
  if (context === undefined) throw new Error('useToast must be used within a ToastProvider');
  return context;
};
