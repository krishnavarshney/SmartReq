import React, { useState } from 'react';
import { Plus, Trash2 } from '../ui/icons';
import { Check, CheckType, FlowNode } from '../../types';
import { CHECK_TYPES, isCheck, runChecks } from '../../engine/flowStep';
import { Badge } from '../ui/Badge';
import { Button, IconButton } from '../ui/Button';
import { Input } from '../ui/Input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { Switch } from '../ui/Switch';
import { StepRun } from './flowRunner';
import { sectionLabel } from './flowUi';

const KINDS: { value: Check['type']; label: string }[] = [
  { value: 'status', label: 'Status is' },
  { value: 'exists', label: 'Field exists' },
  { value: 'type', label: 'Field type' },
  { value: 'equals', label: 'Field equals' },
];

const NEW: Record<Check['type'], (path: string) => Check> = {
  status: () => ({ type: 'status', equals: 200 }),
  exists: (path) => ({ type: 'exists', path }),
  type: (path) => ({ type: 'type', path, is: 'string' }),
  equals: (path) => ({ type: 'equals', path, value: '' }),
};

type Value = Extract<Check, { type: 'equals' }>['value'];

/** `7`, `true` and `null` are JSON values; anything else is text. Quotes force text: `"7"`. */
const parseValue = (text: string): Value => {
  const t = text.trim();
  if (/^(true|false|null|-?\d+(\.\d+)?([eE][+-]?\d+)?|".*")$/.test(t)) {
    try {
      return JSON.parse(t) as Value;
    } catch {
      /* not JSON after all: text */
    }
  }
  return text;
};
const formatValue = (value: Value): string => (typeof value !== 'string' ? String(value) : parseValue(value) === value ? value : JSON.stringify(value));

const ValueInput: React.FC<{ value: Value; onChange: (value: Value) => void }> = ({ value, onChange }) => {
  // The text as typed: "1." is on its way to 1.5 and must not be rewritten to 1.
  const [text, setText] = useState(() => formatValue(value));
  return (
    <Input
      size="sm"
      aria-label="Expected value"
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(parseValue(e.target.value));
      }}
      placeholder="active"
      className="font-mono"
      spellCheck={false}
      title='Numbers, true, false and null are compared as such. Put text in quotes to force it, e.g. "7".'
    />
  );
};

interface StepChecksProps {
  node: FlowNode;
  stepRun?: StepRun;
  onChange: (updates: Partial<FlowNode>) => void;
}

/** What this step expects of its response, and whether it's a cleanup step. */
export const StepChecks: React.FC<StepChecksProps> = ({ node, stepRun, onChange }) => {
  const checks: Check[] = Array.isArray(node.checks) ? node.checks : [];
  const results = stepRun?.response ? runChecks(node, stepRun.response) : [];
  const setChecks = (next: Check[]) => onChange({ checks: next.length ? next : undefined });
  const replace = (index: number, check: Check) => setChecks(checks.map((c, i) => (i === index ? check : c)));

  return (
    <div className="space-y-5 p-3">
      <section>
        <h4 className={sectionLabel}>Checks</h4>
        <p className="mt-1 text-xs text-muted-foreground">
          What to expect from the response in this flow. They run after the request's own tests, and the step fails if one does.
        </p>
        <ul className="mt-3 space-y-2">
          {checks.map((check, i) => {
            const readable = isCheck(check);
            const result = results[i];
            const path = 'path' in check && typeof check.path === 'string' ? check.path : '';
            return (
              <li key={`${i}-${checks.length}`} className="rounded-md border border-border bg-background p-2">
                <div className="flex items-start gap-2">
                  <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                    <Select value={KINDS.some((k) => k.value === check?.type) ? check.type : ''} onValueChange={(v) => replace(i, NEW[v as Check['type']](path))}>
                      <SelectTrigger aria-label={`Check ${i + 1}`} className="!h-7 w-[112px] text-xs">
                        <SelectValue placeholder="Choose" />
                      </SelectTrigger>
                      <SelectContent>
                        {KINDS.map((k) => (
                          <SelectItem key={k.value} value={k.value}>
                            {k.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    {check.type === 'status' ? (
                      <Input
                        size="sm"
                        aria-label="Expected status"
                        inputMode="numeric"
                        maxLength={3}
                        value={check.equals ? String(check.equals) : ''}
                        invalid={!readable}
                        onChange={(e) => replace(i, { type: 'status', equals: Number(e.target.value.replace(/\D/g, '')) })}
                        className="!w-16 font-mono"
                      />
                    ) : (
                      <div className="min-w-[7rem] flex-1">
                        <Input
                          size="sm"
                          aria-label="JSON path"
                          value={path}
                          onChange={(e) => replace(i, { ...check, path: e.target.value } as Check)}
                          placeholder="data.id"
                          className="font-mono"
                          spellCheck={false}
                        />
                      </div>
                    )}
                    {check.type === 'type' && (
                      <Select value={check.is} onValueChange={(v) => replace(i, { ...check, is: v as CheckType })}>
                        <SelectTrigger aria-label="Expected type" className="!h-7 w-[92px] text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {CHECK_TYPES.map((t) => (
                            <SelectItem key={t} value={t}>
                              {t}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    )}
                    {check.type === 'equals' && (
                      <div className="min-w-[6rem] flex-1">
                        <ValueInput value={check.value} onChange={(value) => replace(i, { ...check, value })} />
                      </div>
                    )}
                  </div>
                  <IconButton size="sm" aria-label={`Remove check ${i + 1}`} onClick={() => setChecks(checks.filter((_, j) => j !== i))}>
                    <Trash2 className="h-3.5 w-3.5" />
                  </IconButton>
                </div>
                {!readable ? (
                  <p className="mt-1.5 px-0.5 text-meta text-destructive-text">
                    {(checks[i] as { type?: string } | null)?.type === 'status' ? 'Use a status from 100 to 599.' : 'This check could not be read. Choose what to check again.'}
                  </p>
                ) : (
                  result && (
                    <p className="mt-1.5 flex min-w-0 items-center gap-1.5 px-0.5 text-meta text-muted-foreground">
                      <Badge tone={result.passed ? 'success' : 'error'}>{result.passed ? 'PASS' : 'FAIL'}</Badge>
                      <span className="truncate">{result.error ?? 'With the last response'}</span>
                    </p>
                  )
                )}
              </li>
            );
          })}
        </ul>
        <Button size="sm" variant="secondary" className="mt-2" onClick={() => setChecks([...checks, checks.some((c) => c?.type === 'status') ? NEW.exists('') : NEW.status('')])}>
          <Plus className="h-3.5 w-3.5" /> Add check
        </Button>
      </section>

      <section>
        <h4 className={sectionLabel}>When it runs</h4>
        <label className="mt-2 flex cursor-pointer items-start gap-3">
          <Switch size="sm" checked={node.cleanup === true} onCheckedChange={(on) => onChange({ cleanup: on || undefined })} aria-label="Cleanup step" />
          <span className="min-w-0 text-xs">
            <span className="block text-foreground">Cleanup step</span>
            <span className="mt-0.5 block text-muted-foreground">
              Runs even if an earlier step failed, to remove what the flow created. It's skipped if an earlier step never set the value it needs, or if you stop the run.
            </span>
          </span>
        </label>
      </section>
    </div>
  );
};
