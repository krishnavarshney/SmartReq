import React, { useLayoutEffect, useMemo, useRef } from 'react';
import { cn } from '../../lib/utils';
import { highlightJs } from './CodeEditor';

interface StreamingCodeProps {
  code: string;
  /** More text is coming: shows a caret and follows the end. */
  writing: boolean;
  language?: 'javascript' | 'text';
  'aria-label': string;
  className?: string;
}

/** Read-only code that is still being written. Follows the end until the reader scrolls up. */
export const StreamingCode: React.FC<StreamingCodeProps> = ({ code, writing, language = 'text', 'aria-label': ariaLabel, className }) => {
  const ref = useRef<HTMLPreElement>(null);
  const following = useRef(true);
  // highlightJs escapes everything it doesn't wrap, so the model's text can't become markup.
  const html = useMemo(() => (language === 'javascript' ? highlightJs(code) : null), [code, language]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && writing && following.current) el.scrollTop = el.scrollHeight;
  }, [code, writing]);

  return (
    <pre
      ref={ref}
      role="region"
      tabIndex={0}
      aria-label={ariaLabel}
      aria-busy={writing}
      onScroll={(e) => {
        const el = e.currentTarget;
        following.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
      className={cn('overflow-auto p-3 font-mono text-xs leading-5 text-foreground focus-ring', className)}
    >
      {html === null ? <code>{code}</code> : <code dangerouslySetInnerHTML={{ __html: html }} />}
      {writing && <StreamCaret />}
    </pre>
  );
};

/** Marks where the next words will appear. Decorative: the state is also given in text nearby. */
export const StreamCaret: React.FC = () => (
  <span aria-hidden="true" className="ml-0.5 inline-block h-[1.1em] w-[2px] translate-y-[0.2em] animate-pulse rounded-full bg-primary motion-reduce:animate-none" />
);
