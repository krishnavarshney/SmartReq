import React, { useEffect, useRef } from 'react';

/**
 * Our dialogs open from state rather than a Radix trigger, so Radix has nothing
 * to return focus to on close. Remember what had focus when the dialog opened
 * and put it back.
 */
const useRestoreFocus = (open: boolean) => {
  const previous = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (open) previous.current = document.activeElement as HTMLElement | null;
  }, [open]);
  return (e: Event) => {
    const el = previous.current;
    if (el && document.contains(el)) {
      e.preventDefault();
      el.focus({ preventScroll: true });
    }
  };
};
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../shadcn/dialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../shadcn/alert-dialog';
import { cn } from '../../lib/utils';

type ModalSize = 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | '5xl' | '6xl' | 'full';

interface ModalProps {
  show: boolean;
  onClose: () => void;
  children: React.ReactNode;
  size?: ModalSize;
  /** When provided, a standard header with title and close button is rendered. */
  title?: React.ReactNode;
  description?: React.ReactNode;
  /** Optional icon shown left of the title. */
  icon?: React.ReactNode;
  /** Right-aligned footer, typically action buttons. */
  footer?: React.ReactNode;
  /** Remove body padding (for content that manages its own, like editors). */
  flush?: boolean;
  className?: string;
  /** Prevent closing on backdrop click / Escape (e.g. while saving). */
  dismissible?: boolean;
}

const SIZE_CLASSES: Record<ModalSize, string> = {
  sm: 'sm:max-w-sm',
  md: 'sm:max-w-md',
  lg: 'sm:max-w-lg',
  xl: 'sm:max-w-xl',
  '2xl': 'sm:max-w-2xl',
  '3xl': 'sm:max-w-3xl',
  '4xl': 'sm:max-w-4xl',
  '5xl': 'sm:max-w-5xl',
  '6xl': 'sm:max-w-6xl',
  full: 'sm:max-w-[min(1400px,calc(100vw-2rem))]',
};

/**
 * shadcn (Radix) Dialog with the app's header/body/footer layout. Radix handles
 * focus trapping and restore, Escape, stacking, scroll lock and aria wiring.
 */
export const Modal: React.FC<ModalProps> = ({
  show,
  onClose,
  children,
  size = 'md',
  title,
  description,
  icon,
  footer,
  flush = false,
  className,
  dismissible = true,
}) => {
  const restoreFocus = useRestoreFocus(show);
  return (
  <Dialog open={show} onOpenChange={(open) => !open && dismissible && onClose()}>
    <DialogContent
      onCloseAutoFocus={restoreFocus}
      showCloseButton={dismissible && !!title}
      onInteractOutside={(e) => !dismissible && e.preventDefault()}
      onEscapeKeyDown={(e) => !dismissible && e.preventDefault()}
      className={cn(
        'flex max-h-[min(860px,calc(100dvh-2rem))] flex-col gap-0 overflow-hidden rounded-xl bg-popover p-0 text-popover-foreground [&>[data-slot=dialog-close]]:top-3.5 [&>[data-slot=dialog-close]]:right-3.5',
        SIZE_CLASSES[size],
        className
      )}
    >
      {title ? (
        <DialogHeader className="flex-row items-start gap-3 border-b border-border px-5 pt-4 pb-3 pr-12 text-left">
          {icon && (
            <div className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-muted text-foreground [&_svg]:size-4">{icon}</div>
          )}
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-title leading-6 font-semibold">{title}</DialogTitle>
            {description ? (
              <DialogDescription className="mt-0.5 text-body">{description}</DialogDescription>
            ) : (
              <DialogDescription className="sr-only">{typeof title === 'string' ? title : 'Dialog'}</DialogDescription>
            )}
          </div>
        </DialogHeader>
      ) : (
        <>
          <DialogTitle className="sr-only">Dialog</DialogTitle>
          <DialogDescription className="sr-only">Dialog</DialogDescription>
        </>
      )}
      <div data-modal-body className={cn('min-h-0 flex-1 overflow-auto', flush ? '' : title ? 'px-5 py-4' : 'p-5')}>
        {children}
      </div>
      {footer && <DialogFooter className="flex-row flex-wrap items-center justify-end gap-2 border-t border-border bg-card/50 px-5 py-3">{footer}</DialogFooter>}
    </DialogContent>
  </Dialog>
  );
};

interface ConfirmDialogProps {
  show: boolean;
  title: string;
  description?: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  destructive?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}

/** shadcn Alert Dialog: replacement for window.confirm. Focus starts on Cancel for destructive actions. */
export const ConfirmDialog: React.FC<ConfirmDialogProps> = ({
  show,
  title,
  description,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  destructive = false,
  onConfirm,
  onCancel,
}) => {
  const restoreFocus = useRestoreFocus(show);
  return (
  <AlertDialog open={show} onOpenChange={(open) => !open && onCancel()}>
    <AlertDialogContent onCloseAutoFocus={restoreFocus} className="gap-3 rounded-xl bg-popover p-5 sm:max-w-sm">
      <AlertDialogHeader className="text-left">
        <AlertDialogTitle className="text-title">{title}</AlertDialogTitle>
        {description ? (
          <AlertDialogDescription asChild>
            <div className="text-body">{description}</div>
          </AlertDialogDescription>
        ) : (
          <AlertDialogDescription className="sr-only">{title}</AlertDialogDescription>
        )}
      </AlertDialogHeader>
      <AlertDialogFooter className="mt-2 flex-row flex-wrap justify-center">
        <AlertDialogCancel size="sm" className="text-body">
          {cancelLabel}
        </AlertDialogCancel>
        <AlertDialogAction
          size="sm"
          variant={destructive ? 'destructive' : 'default'}
          className={cn('text-body', destructive && 'text-destructive-foreground dark:bg-destructive')}
          onClick={onConfirm}
        >
          {confirmLabel}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
  );
};
