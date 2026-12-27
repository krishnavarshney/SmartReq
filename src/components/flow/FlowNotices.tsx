import React from 'react';
import type { Problem } from '../../engine/flowPlan/plan';
import { Sparkles } from '../icons';
import { Button } from '../ui/Button';
import type { FlowDraft } from './flowDraft';

/** Applied fixes in a row before SmartReq stops offering more. */
export const MAX_FIXES = 3;

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Above a draft: that it isn't saved, what's wrong with it, and the way out. */
export const DraftBar: React.FC<{ ref?: React.Ref<HTMLElement>; draft: FlowDraft; writes: number; problems: Problem[]; onSave: () => void; onDiscard: () => void }> = ({ ref, draft, writes, problems, onSave, onDiscard }) => {
  const errors = problems.filter((p) => p.severity === 'error').length;
  const general = problems.filter((p) => !p.step && p.severity === 'error').map((p) => p.message);
  const lines = [...draft.leftOut.map((t) => `Left out. ${t}`), ...draft.missing.map((t) => `Not covered: ${t}`), ...general];
  return (
    <section ref={ref} tabIndex={-1} aria-label="Draft" className="shrink-0 outline-hidden border-b border-border bg-info-bg px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <p className="min-w-0 flex-1 basis-52 text-foreground">
          <span className="font-medium text-info-text">Draft, not saved.</span> {writes ? `${plural(writes, 'step changes', 'steps change')} data when you run it.` : 'It only reads data.'}
          {errors > 0 && <span className="text-destructive-text"> {plural(errors, 'problem')} to fix first.</span>}
        </p>
        <div className="flex shrink-0 gap-1.5">
          <Button size="sm" variant="secondary" onClick={onDiscard}>
            Discard
          </Button>
          <Button size="sm" onClick={onSave}>
            Save flow
          </Button>
        </div>
      </div>
      {lines.length > 0 && (
        <ul className="mt-1.5 max-h-28 list-disc space-y-0.5 overflow-auto pl-4 text-foreground">
          {lines.map((l) => (
            <li key={l}>{l}</li>
          ))}
        </ul>
      )}
    </section>
  );
};

/** After a failed run. */
export const FixBar: React.FC<{ step: number; fixes: number; applied: boolean; onSuggest: () => void }> = ({ step, fixes, applied, onSuggest }) => (
  <div role="status" className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border bg-card px-3 py-1.5 text-xs text-muted-foreground">
    {applied ? (
      <p>Changes applied. Press Run to see if they help.</p>
    ) : fixes >= MAX_FIXES ? (
      <p>{MAX_FIXES} suggested changes in a row didn't help. Look at the result of step {step} and change the flow yourself.</p>
    ) : (
      <>
        <p className="min-w-0 flex-1">Step {step} failed.</p>
        <Button size="sm" variant="secondary" onClick={onSuggest}>
          <Sparkles className="h-3.5 w-3.5" /> Suggest a fix
        </Button>
      </>
    )}
  </div>
);
