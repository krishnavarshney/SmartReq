import React, { useEffect, useId, useRef, useState } from 'react';
import { Textarea } from '../../ui/Textarea';

interface DescriptionPanelProps {
  /** Changes when a different request, folder or collection is shown. */
  itemId: string;
  value: string;
  onChange: (value: string) => void;
  subject: 'request' | 'folder' | 'collection';
  /** Extra controls beside the label. */
  actions?: React.ReactNode;
}

const SAVE_DELAY_MS = 400;

/** Markdown description of a request, folder or collection. Saved to the workspace as you type. */
export const DescriptionPanel: React.FC<DescriptionPanelProps> = ({ itemId, value, onChange, subject, actions }) => {
  const id = useId();
  const [draft, setDraft] = useState(value);
  const pending = useRef<{ text: string; save: (v: string) => void } | null>(null);
  const flush = () => {
    const p = pending.current;
    pending.current = null;
    p?.save(p.text);
  };

  // Follow outside changes (another request, folder sync), unless there's typing still to save.
  useEffect(() => {
    if (!pending.current) setDraft(value);
  }, [value]);
  useEffect(() => {
    setDraft(value);
    return flush;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [itemId]);
  useEffect(() => {
    if (!pending.current) return;
    const t = setTimeout(flush, SAVE_DELAY_MS);
    return () => clearTimeout(t);
  }, [draft]);

  return (
    <div className="flex flex-col gap-2 p-4">
      <div className="flex min-h-8 items-center justify-between gap-2">
        <label htmlFor={id} className="text-body font-medium text-foreground">
          Description
        </label>
        {actions}
      </div>
      <Textarea
        id={id}
        value={draft}
        rows={8}
        placeholder={`What this ${subject} is for. Markdown works.`}
        onChange={(e) => {
          pending.current = { text: e.target.value, save: onChange };
          setDraft(e.target.value);
        }}
        onBlur={flush}
        className="min-h-40 max-w-3xl resize-y"
      />
      <p className="text-xs text-muted-foreground">Saved with the {subject}. Published docs and AI editors connected through the CLI read it, so don&apos;t put secrets here.</p>
    </div>
  );
};
