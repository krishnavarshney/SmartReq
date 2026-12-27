import React from 'react';
import { TriangleAlert } from '../ui/icons';
import { FlowNode } from '../../types';
import { describeSource, StepInput } from '../../engine/flowStep';
import { Input } from '../ui/Input';
import { sectionLabel } from './flowUi';

interface StepInputsProps {
  node: FlowNode;
  inputs: StepInput[];
  onChange: (inputs: FlowNode['inputs']) => void;
}

/** Each variable the request uses, where its value comes from, and a way to change it for this step only. */
export const StepInputs: React.FC<StepInputsProps> = ({ node, inputs, onChange }) => {
  const set = (name: string, value: string) => {
    const rest = Object.fromEntries(Object.entries(node.inputs ?? {}).filter(([k]) => k.trim().toLowerCase() !== name.toLowerCase()));
    const next = value ? { ...rest, [name]: value } : rest;
    onChange(Object.keys(next).length ? next : undefined);
  };
  if (!inputs.length) return null;
  return (
    <section>
      <h4 className={sectionLabel}>Inputs</h4>
      <p className="mt-1 text-xs text-muted-foreground">What this request needs. Fill one in to use another value in this step only.</p>
      <ul className="mt-3 space-y-2">
        {inputs.map((input) => {
          const label = input.pathVariable ? `:${input.name}` : `{{${input.name}}}`;
          const missing = input.sources.some((s) => s.from === 'nowhere');
          const source = input.template !== undefined && !input.sources.length ? 'fixed value' : [...new Set(input.sources.map(describeSource))].join(', ');
          return (
            <li key={label} className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] items-center gap-x-2 gap-y-0.5">
              <span className="truncate font-mono text-xs text-foreground" title={label}>
                {label}
              </span>
              <Input
                size="sm"
                aria-label={`Value for ${label}`}
                value={input.template ?? ''}
                onChange={(e) => set(input.name, e.target.value)}
                placeholder={input.pathVariable ? '{{userId}}' : label}
                className="font-mono"
                spellCheck={false}
              />
              <span className={`col-start-2 flex items-center gap-1 text-meta ${missing ? 'text-warning-text' : 'text-muted-foreground'}`}>
                {missing && <TriangleAlert className="h-3 w-3 shrink-0" />}
                {source}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
};
