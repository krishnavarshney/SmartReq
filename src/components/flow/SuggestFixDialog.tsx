import React, { useEffect, useMemo, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { aiErrorMessage, isAbort } from '../../ai/errors';
import { useAiConfig } from '../../ai/useAiConfig';
import { useWorkspace } from '../../context/WorkspaceContext';
import { selectEntries, type CatalogueInput } from '../../engine/flowPlan/catalogue';
import { adoptNodes, askForPlan, catalogueForFlow, flowToPlan, MAX_CORRECTIONS, PlanError, planToNodes } from '../../engine/flowPlan/draft';
import { describeFailure, diffNodes, failedStep, redactPlan, type StepChange } from '../../engine/flowPlan/fix';
import { checkPlan } from '../../engine/flowPlan/plan';
import { estimateTokens, fixPrompt } from '../../engine/flowPlan/prompt';
import { vaultVariables } from '../../storage/vault';
import type { ApiRequest, Flow, FlowNode, KeyValueItem } from '../../types';
import { Sparkles } from '../icons';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Modal } from '../ui/Modal';
import { Spinner } from '../ui/Spinner';
import { Switch } from '../ui/Switch';
import { AiSetup, modelLabel, SentPrompt } from './DescribeFlowDialog';
import { askModel, loadCatalogueInput } from './flowDraft';
import type { FlowRun } from './flowRunner';

interface Props {
  flow: Flow;
  run: FlowRun;
  resolveRequest: (node: FlowNode) => ApiRequest | null;
  variablesFor: (node: FlowNode) => KeyValueItem[];
  onApply: (nodes: FlowNode[]) => void;
  onClose: () => void;
}

interface Suggestion {
  nodes: FlowNode[];
  changes: StepChange[];
  /** The model's words: what it changed, or why it can't be fixed in the flow. */
  notes: string[];
  /** What's still wrong with the suggestion. */
  problems: string[];
}

const KIND: Record<StepChange['kind'], { label: string; tone: 'success' | 'error' | 'info' | 'neutral' }> = {
  added: { label: 'Added', tone: 'success' },
  removed: { label: 'Removed', tone: 'error' },
  changed: { label: 'Changed', tone: 'info' },
  moved: { label: 'Moved', tone: 'neutral' },
};

export const SuggestFixDialog: React.FC<Props> = ({ flow, run, resolveRequest, variablesFor, onApply, onClose }) => {
  const { workspace, globals, activeEnvironmentId } = useWorkspace();
  const ai = useAiConfig();
  const [input, setInput] = useState<CatalogueInput | null>(null);
  const [withBody, setWithBody] = useState(true);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; said?: string } | null>(null);
  const [suggestion, setSuggestion] = useState<Suggestion | null>(null);
  const controller = useRef<AbortController | null>(null);

  useEffect(() => {
    let live = true;
    void loadCatalogueInput(workspace.collections, globals, workspace.environments.find((e) => e.id === activeEnvironmentId)).then((i) => live && setInput(i));
    return () => {
      live = false;
    };
  }, [workspace.collections, workspace.environments, globals, activeEnvironmentId]);
  useEffect(() => () => controller.current?.abort(), []);

  // Later steps than the failed one can be in the flow twice; go by the run's own order.
  const index = failedStep(flow, run.steps);
  const failure = useMemo(() => {
    const failed = flow.nodes[index];
    if (!failed) return null;
    const about = {
      flow,
      index,
      run: run.steps[index],
      variables: [...flow.nodes.flatMap(variablesFor), ...vaultVariables(true)],
      auths: flow.nodes.map((n) => resolveRequest(n)?.auth),
      saved: run.variables,
    };
    return { about, facts: describeFailure(about) };
  }, [flow, run, index, resolveRequest, variablesFor]);

  const ready = useMemo(() => {
    if (!input || !failure) return null;
    const catalogue = catalogueForFlow(input, flow);
    const current = flowToPlan(flow, catalogue);
    const selection = selectEntries(catalogue, flow.name, 60, current.steps.map((s) => s.request));
    const { errorBody, ...rest } = failure.facts;
    return { catalogue, current, prompt: fixPrompt(redactPlan(current, failure.about), withBody ? { ...rest, errorBody } : rest, selection), requests: selection.entries.length };
  }, [input, failure, flow, withBody]);

  if (!failure) return null;
  const { facts } = failure;

  const suggest = async () => {
    if (!ready || controller.current) return;
    const controllerNow = new AbortController();
    controller.current = controllerNow;
    setError(null);
    setStatus('Looking at the failure…');
    try {
      const result = await askForPlan(ready.prompt, ready.catalogue, askModel(controllerNow.signal), {
        adopt: adoptNodes(ready.current),
        onCorrection: (round) => setStatus(`Fixing mistakes in the suggestion, round ${round} of ${MAX_CORRECTIONS}…`),
      });
      if (controllerNow.signal.aborted) return;
      // An answer without steps means "nothing to change here", never "empty the flow".
      const nodes = result.plan.steps.length ? planToNodes(result.plan, ready.catalogue, uuidv4).nodes : flow.nodes;
      const problems = [
        ...result.leftOut,
        ...checkPlan(result.plan, ready.catalogue)
          .filter((p) => p.severity === 'error')
          .map((p) => (p.step ? `Step ${p.step}: ${p.message}` : p.message)),
      ];
      setSuggestion({ nodes, changes: diffNodes(flow.nodes, nodes), notes: result.plan.missing, problems: result.plan.steps.length ? problems : [] });
    } catch (e) {
      if (isAbort(e) || controllerNow.signal.aborted) return;
      setError(e instanceof PlanError ? { message: e.message, said: e.said } : { message: aiErrorMessage(e) });
    } finally {
      if (controller.current === controllerNow) {
        controller.current = null;
        setStatus(null);
      }
    }
  };

  const cancel = () => {
    controller.current?.abort();
    controller.current = null;
    setStatus(null);
  };

  if (!ai.ready) {
    return (
      <Modal show onClose={onClose} size="md" icon={<Sparkles />} title="Suggest a fix">
        <AiSetup onClose={onClose} issue={ai.issue} />
      </Modal>
    );
  }

  const failedName = flow.nodes[index].name;
  const weakens = suggestion?.changes.some((c) => c.weakens);

  return (
    <Modal
      show
      onClose={onClose}
      size="xl"
      icon={<Sparkles />}
      title="Suggest a fix"
      description={suggestion ? 'Check the changes before you apply them. The flow only runs again when you press Run.' : `Step ${facts.step}, ${failedName}, failed. Check what is sent to the model first.`}
      dismissible={!status}
      footer={
        status ? (
          <Button variant="secondary" onClick={cancel}>
            Cancel
          </Button>
        ) : suggestion ? (
          <>
            <Button variant="secondary" onClick={onClose}>
              {suggestion.changes.length ? 'Leave as it is' : 'Close'}
            </Button>
            {suggestion.changes.length > 0 && <Button onClick={() => onApply(suggestion.nodes)}>Apply changes</Button>}
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
            <Button onClick={() => void suggest()} disabled={!ready}>
              <Sparkles className="h-3.5 w-3.5" /> {error ? 'Try again' : 'Send and suggest'}
            </Button>
          </>
        )
      }
    >
      {suggestion ? (
        <div className="space-y-3">
          {!suggestion.changes.length && <p className="text-body text-foreground">The model found nothing to change in the flow. The server may be at fault.</p>}
          {weakens && (
            <p role="alert" className="rounded-md bg-warning-bg px-3 py-2 text-xs text-warning-text">
              This removes or changes a check. Make sure the check was wrong, and not the server.
            </p>
          )}
          {suggestion.notes.map((n) => (
            <p key={n} className="text-xs text-muted-foreground">
              Note from the model: {n}
            </p>
          ))}
          <ol aria-label="Changes" className="space-y-2">
            {suggestion.changes.map((c, i) => (
              <li key={i} className="overflow-hidden rounded-md border border-border">
                <div className="flex items-center gap-2 bg-muted/40 px-3 py-1.5 text-xs">
                  <Badge tone={KIND[c.kind].tone}>{KIND[c.kind].label}</Badge>
                  <span className="min-w-0 truncate font-medium text-foreground">{c.name}</span>
                  <span className="ml-auto shrink-0 text-muted-foreground">
                    {c.kind === 'removed' ? 'was step' : 'step'} {c.step}
                  </span>
                </div>
                {c.lines.map((line) => (
                  <div
                    key={line.sign + line.text}
                    className={`flex gap-2 px-3 py-1 font-mono text-xs ${line.sign === '+' ? 'bg-success-bg text-success-text' : 'bg-destructive-bg text-destructive-text'}`}
                  >
                    <span aria-hidden>{line.sign}</span>
                    <span className="min-w-0 break-words">
                      <span className="sr-only">{line.sign === '+' ? 'Added: ' : 'Removed: '}</span>
                      {line.text}
                    </span>
                  </div>
                ))}
              </li>
            ))}
          </ol>
          {suggestion.problems.length > 0 && (
            <div className="rounded-md bg-warning-bg px-3 py-2 text-xs text-warning-text">
              <p>Still wrong in this suggestion:</p>
              <ul className="mt-1 list-disc pl-4 text-foreground">
                {suggestion.problems.map((p) => (
                  <li key={p}>{p}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-xs">
            <dt className="text-muted-foreground">Status</dt>
            <dd className="text-foreground">{facts.status || 'No response'}</dd>
            {facts.reason && (
              <>
                <dt className="text-muted-foreground">Reason</dt>
                <dd className="break-words text-foreground">{facts.reason}</dd>
              </>
            )}
            {facts.failedChecks.length > 0 && (
              <>
                <dt className="text-muted-foreground">Failed checks</dt>
                <dd className="break-words text-foreground">{facts.failedChecks.join(', ')}</dd>
              </>
            )}
          </dl>
          {facts.errorBody && (
            <div className="overflow-hidden rounded-md border border-border">
              <label className="flex cursor-pointer items-center gap-2 bg-muted/40 px-3 py-2 text-xs text-foreground">
                <Switch size="sm" checked={withBody} onCheckedChange={setWithBody} disabled={!!status} aria-label="Send the response body" />
                Send the response body
                <span className="ml-auto hidden text-muted-foreground sm:inline">Known secrets are replaced</span>
              </label>
              <pre
                tabIndex={0}
                aria-label="Response body"
                className={`max-h-52 overflow-auto whitespace-pre-wrap break-words border-t border-border px-3 py-2 font-mono text-xs text-foreground focus-ring ${withBody ? '' : 'line-through opacity-50'}`}
              >
                {facts.errorBody}
              </pre>
            </div>
          )}
          {facts.errorBody && withBody && <p className="text-xs text-muted-foreground">Read it before you send it. Personal data isn't recognized as a secret.</p>}
          {status && (
            <p role="status" className="flex items-center gap-2 rounded-md bg-muted px-3 py-2 text-xs text-foreground">
              <span aria-hidden="true" className="flex"><Spinner className="h-3.5 w-3.5" /></span> {status}
            </p>
          )}
          {error && (
            <div role="alert" className="rounded-md bg-destructive-bg px-3 py-2 text-xs text-destructive-text">
              <p>{error.message}</p>
              {error.said && <p className="mt-1 break-words text-foreground">It said: {error.said}</p>}
            </div>
          )}
          {ready && (
            <>
              <p className="text-xs text-muted-foreground">
                Sends about {estimateTokens(ready.prompt).toLocaleString('en-US')} tokens to {modelLabel(ai.model)}: the above, this flow's steps, and the names, URL paths and field names of {ready.requests} requests.
              </p>
              <SentPrompt prompt={ready.prompt} />
            </>
          )}
        </div>
      )}
    </Modal>
  );
};

export default SuggestFixDialog;
