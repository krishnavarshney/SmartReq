import React from 'react';
import { CheckCircle2 } from '../icons';
import { EyeOff } from '../ui/icons';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { isBreaking, ruleFor, type Change, type CompareMode } from '../../engine/compare';
import type { StatusTone } from '../../utils/http-ui';

const KIND: Record<Change['kind'], { label: string; tone: StatusTone }> = {
  removed: { label: 'Removed', tone: 'error' },
  type: { label: 'Type', tone: 'error' },
  value: { label: 'Value', tone: 'warning' },
  added: { label: 'New', tone: 'neutral' },
  empty: { label: 'Empty', tone: 'neutral' },
};

const MAX_SHOWN = 300;

const show = (v: unknown) => {
  const s = JSON.stringify(v) ?? '';
  return s.length > 90 ? `${s.slice(0, 87)}…` : s;
};

const Detail: React.FC<{ change: Change; mode: CompareMode }> = ({ change: c, mode }) => {
  if (c.kind === 'empty') return <span className="font-sans">{c.after !== undefined ? `It is ${String(c.after)} now, so there was nothing inside to compare.` : `It was ${String(c.before)}, so there was nothing inside to compare.`}</span>;
  // Type names, statuses and content types read better without quotes.
  const plain = mode === 'shape' || c.kind === 'type' || !c.path.startsWith('$');
  const text = (v: unknown) => (plain ? String(v) : show(v));
  if (c.kind === 'removed') return <span>was {text(c.before)}</span>;
  if (c.kind === 'added') return <span>{text(c.after)}</span>;
  return (
    <>
      <span>{text(c.before)}</span> <span aria-label="changed to">→</span> <span className="text-foreground">{text(c.after)}</span>
    </>
  );
};

/** What changed, failures first, each with an action to ignore that field from now on. */
export const ChangesView: React.FC<{
  changes: Change[];
  mode: CompareMode;
  onIgnore?: (rule: string) => void;
  /** Shown when nothing changed. */
  empty: { title: string; message: string };
}> = ({ changes, mode, onIgnore, empty }) => {
  if (!changes.length) return <EmptyState compact icon={<CheckCircle2 />} title={empty.title} message={empty.message} />;
  return (
    <>
      <ul aria-label="Changes" className="divide-y divide-border/60 text-xs">
        {changes.slice(0, MAX_SHOWN).map((c, i) => {
          const rule = ruleFor(c);
          return (
            <li key={`${c.path}-${i}`} className={`flex items-start gap-3 px-5 py-2 ${isBreaking(c) ? '' : 'text-muted-foreground'}`}>
              <span className="w-16 shrink-0">
                <Badge tone={KIND[c.kind].tone} className="mt-px">
                  {KIND[c.kind].label}
                </Badge>
              </span>
              <div className="min-w-0 flex-1 font-mono leading-5 sm:flex sm:gap-4">
                <div className="text-foreground [overflow-wrap:anywhere] sm:w-1/2">{c.path.startsWith('$') ? c.path : c.path[0].toUpperCase() + c.path.slice(1)}</div>
                <div className="text-muted-foreground [overflow-wrap:anywhere] sm:w-1/2">
                  <Detail change={c} mode={mode} />
                </div>
              </div>
              {onIgnore && rule && c.kind !== 'empty' && (
                <Button size="xs" variant="ghost" className="-my-0.5 shrink-0" aria-label={`Ignore ${rule}`} title={`Ignore ${rule}`} onClick={() => onIgnore(rule)}>
                  <EyeOff className="size-3.5" />
                  <span className="hidden sm:inline">Ignore this field</span>
                </Button>
              )}
            </li>
          );
        })}
      </ul>
      {changes.length > MAX_SHOWN && <p className="px-5 py-2 text-xs text-muted-foreground">{changes.length - MAX_SHOWN} more changes aren't shown.</p>}
    </>
  );
};
