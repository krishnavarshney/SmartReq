import { clsx, type ClassValue } from 'clsx';
import { extendTailwindMerge } from 'tailwind-merge';

/**
 * tailwind-merge must know the app's custom type scale: without this it reads
 * `text-body` / `text-meta` as text *colors* and drops real color classes such as
 * `text-primary-foreground` (which blanked the Send button's label).
 */
const twMerge = extendTailwindMerge({
  extend: {
    classGroups: {
      'font-size': [{ text: ['meta', 'body', 'title', 'display'] }],
    },
  },
});

/** shadcn's class helper: joins classes and lets later Tailwind classes override earlier conflicting ones. */
export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}
