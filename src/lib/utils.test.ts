import { describe, it, expect } from 'vitest';
import { cn } from './utils';

describe('cn', () => {
  it('treats the custom type scale as font sizes, not colors', () => {
    expect(cn('text-primary-foreground text-sm', 'text-body')).toBe('text-primary-foreground text-body');
    expect(cn('text-xs', 'text-meta')).toBe('text-meta');
  });

  it('lets later conflicting classes win', () => {
    expect(cn('inline-flex', 'hidden md:inline-flex')).toBe('hidden md:inline-flex');
  });
});
