import React from 'react';
import { Badge as ShadBadge } from '../shadcn/badge';
import { StatusTone, toneBadgeClass } from '../../utils/http-ui';
import { cn } from '../../lib/utils';

interface BadgeProps {
  tone?: StatusTone | 'primary';
  children: React.ReactNode;
  className?: string;
  /** Show a leading status dot. */
  dot?: boolean;
  title?: string;
}

/**
 * shadcn Badge carrying the app's semantic status tones. Squarer and denser than
 * shadcn's default pill so it sits in table rows and tab strips.
 */
export const Badge: React.FC<BadgeProps> = ({ tone = 'neutral', children, className, dot, title }) => (
  <ShadBadge
    variant="secondary"
    title={title}
    className={cn(
      'h-5 rounded px-1.5 py-0 text-meta font-semibold tabular-nums',
      tone === 'primary' ? 'bg-primary/10 text-primary' : toneBadgeClass(tone),
      className
    )}
  >
    {dot && <span className="size-1.5 rounded-full bg-current" />}
    {children}
  </ShadBadge>
);
