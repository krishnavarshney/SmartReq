import React, { useId, useState } from 'react';
import { Plus, X } from '../ui/icons';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { SegmentedControl } from '../ui/SegmentedControl';
import { normalizeRule, type CompareRules } from '../../engine/compare';

/** What to compare: types or values too, which fields to leave out, and how to pair list items. */
export const RulesEditor: React.FC<{
  rules: CompareRules;
  onChange: (rules: CompareRules) => void;
  /** Lists that came back in another order, and the field to pair their items by. */
  suggestedMatchBy?: Record<string, string>;
  /** Extra buttons next to "Ignore a field". */
  actions?: React.ReactNode;
}> = ({ rules, onChange, suggestedMatchBy = {}, actions }) => {
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState(false);
  const errorId = useId();

  const add = () => {
    if (!text.trim()) return setAdding(false);
    const rule = normalizeRule(text);
    if (!rule) return setInvalid(true);
    onChange({ ...rules, ignore: [...new Set([...rules.ignore, rule])] });
    setText('');
    setInvalid(false);
    setAdding(false);
  };
  const removeMatch = (path: string) => {
    const { [path]: _, ...rest } = rules.matchBy ?? {};
    onChange({ ...rules, matchBy: rest });
  };
  const chip = (key: string, label: string, removeLabel: string, onRemove: () => void) => (
    <li key={key} className="flex max-w-full items-center gap-0.5 rounded border border-border bg-muted/50 pl-1.5 text-meta">
      <code className="truncate font-mono text-foreground">{label}</code>
      <button type="button" aria-label={removeLabel} onClick={onRemove} className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground hover:text-foreground focus-ring touch:size-9">
        <X className="size-3" />
      </button>
    </li>
  );

  return (
    <div className="flex flex-col gap-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <SegmentedControl
          size="sm"
          aria-label="What to compare"
          value={rules.mode}
          onChange={(mode) => onChange({ ...rules, mode: mode as CompareRules['mode'] })}
          options={[
            { value: 'shape', label: 'Fields and types' },
            { value: 'values', label: 'Values too' },
          ]}
        />
        <span className="flex-1" />
        {!adding && (
          <Button size="xs" variant="ghost" onClick={() => setAdding(true)}>
            <Plus className="size-3.5" /> Ignore a field
          </Button>
        )}
        {actions}
      </div>
      {adding && (
        <form
          className="flex items-start gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            add();
          }}
        >
          <div className="min-w-0 flex-1">
            <Input
              size="sm"
              autoFocus
              value={text}
              invalid={invalid}
              aria-label="Field to ignore"
              aria-describedby={errorId}
              placeholder="$.items[*].updatedAt"
              className="font-mono"
              onChange={(e) => {
                setText(e.target.value);
                setInvalid(false);
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Escape') return;
                e.stopPropagation();
                setAdding(false);
              }}
            />
            <p id={errorId} className={`mt-1 text-meta ${invalid ? 'text-destructive-text' : 'text-muted-foreground'}`} aria-live="polite">
              {invalid ? "That isn't a path. Write it like $.meta.requestId or $.items[*].updatedAt." : '[*] is any list item and .* is any field. Everything inside is ignored too.'}
            </p>
          </div>
          <Button size="sm" type="submit" variant="secondary">
            Add
          </Button>
        </form>
      )}
      {(rules.ignore.length > 0 || Object.keys(rules.matchBy ?? {}).length > 0) && (
        <ul aria-label="Rules" className="flex flex-wrap items-center gap-1.5">
          {rules.ignore.length > 0 && <li className="text-meta text-muted-foreground">Ignoring</li>}
          {rules.ignore.map((r) => chip(r, r, `Stop ignoring ${r}`, () => onChange({ ...rules, ignore: rules.ignore.filter((x) => x !== r) })))}
          {Object.entries(rules.matchBy ?? {}).map(([path, key]) => chip(`match ${path}`, `${path} paired by ${key}`, `Stop pairing ${path} by ${key}`, () => removeMatch(path)))}
        </ul>
      )}
      {Object.entries(suggestedMatchBy).map(([path, key]) => (
        <p key={path} className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-md bg-info-bg px-2.5 py-1.5 text-info-text">
          <span className="min-w-0 [overflow-wrap:anywhere]">
            <code className="font-mono">{path}</code> has the same items in another order.
          </span>
          <Button size="xs" variant="outline" className="text-foreground" onClick={() => onChange({ ...rules, matchBy: { ...rules.matchBy, [path]: key } })}>
            Pair them by {key}
          </Button>
        </p>
      ))}
    </div>
  );
};
