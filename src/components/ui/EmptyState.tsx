import React from 'react';

interface EmptyStateProps {
  icon?: React.ReactNode;
  title?: string;
  message: React.ReactNode;
  children?: React.ReactNode;
  className?: string;
  /** compact: for small panels and table bodies. */
  compact?: boolean;
}

/**
 * Empty, error and "nothing yet" states. The icon sits inline with the title
 * rather than in a tile above it: the stacked icon-tile card is the stock
 * template of generated UIs and spends vertical space on decoration. The
 * action, when present, gets the visual weight instead.
 */
export const EmptyState: React.FC<EmptyStateProps> = ({ icon, title, message, children, className = '', compact = false }) => (
  <div className={`flex h-full items-center justify-center ${compact ? 'p-4' : 'p-8'} ${className}`}>
    <div className={`flex max-w-sm flex-col items-center text-center ${compact ? 'gap-1' : 'gap-1.5'}`}>
      {title ? (
        <h3 className={`flex items-center gap-2 font-medium text-foreground ${compact ? 'text-xs' : 'text-body'}`}>
          {icon && <span className="flex text-muted-foreground [&_svg]:h-4 [&_svg]:w-4">{icon}</span>}
          {title}
        </h3>
      ) : (
        icon && <span className="flex text-muted-foreground [&_svg]:h-4 [&_svg]:w-4">{icon}</span>
      )}
      <p className={`text-muted-foreground ${compact ? 'text-xs' : 'text-body'}`}>{message}</p>
      {children && <div className={`flex flex-wrap items-center justify-center gap-2 ${compact ? 'mt-2' : 'mt-3'}`}>{children}</div>}
    </div>
  </div>
);
