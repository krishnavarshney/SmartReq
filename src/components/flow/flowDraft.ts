/** What "Describe a flow" and "Suggest a fix" need to know about the workspace, and what the builder shows about a draft. */
import type { Collection, Environment, Flow, KeyValueItem, RequestItem, RequestNode, SingleRequestLog } from '../../types';
import { generate } from '../../ai/client';
import type { CatalogueInput } from '../../engine/flowPlan/catalogue';
import { catalogueForFlow, flowToPlan, type Ask } from '../../engine/flowPlan/draft';
import { checkPlan, type Problem } from '../../engine/flowPlan/plan';
import { describeSource, type StepInput } from '../../engine/flowStep';
import { hydrateResponse } from '../../storage/db';
import { getVault, vaultVariables } from '../../storage/vault';
import { isMutatingMethod } from '../../utils/protectedEnv';
import { collectSecrets, makeRedactor } from '../../utils/redact';
import type { StepView } from './FlowBuilder';

export interface FlowDraft {
  flow: Flow;
  /** The model's reason for each step, by node id. */
  why: Record<string, string>;
  /** What the model said these requests can't do. */
  missing: string[];
  /** Parts of the answer that couldn't be used. */
  leftOut: string[];
  /** What was known about the workspace when the draft was made. */
  input: CatalogueInput;
}

/** What the builder shows on a step, on top of its settings. */
export interface StepNote {
  writes: boolean;
  why?: string;
  /** Where its values come from, in words. */
  sources: string[];
  problems: Problem[];
}

export const requestItems = (nodes: RequestNode[]): RequestItem[] => nodes.flatMap((n) => (n.type === 'request' ? [n] : requestItems(n.children)));

/** Requests a flow can use. WebSocket and event stream requests aren't. */
export const usableRequests = (collections: Collection[]): number => collections.reduce((n, c) => n + requestItems(c.children).filter((r) => !r.request.protocol || r.request.protocol === 'http').length, 0);

const succeeded = (log: SingleRequestLog) => !!log.response && log.response.status >= 200 && log.response.status < 300;

/** Everything the planner reads. Loads the newest successful response of each request, whose body may be stored separately. */
export const loadCatalogueInput = async (collections: Collection[], globals: KeyValueItem[], environment: Environment | undefined): Promise<CatalogueInput> => {
  const items = collections.flatMap((c) => requestItems(c.children));
  const history: NonNullable<CatalogueInput['history']> = new Map();
  await Promise.all(
    items.map(async (item) => {
      const log = (item.responses ?? []).find(succeeded);
      if (!log?.response || log.response.body !== undefined) return;
      const response = await hydrateResponse(log.response);
      if (response.body !== undefined) history.set(item.id, [{ status: response.status, body: response.body }]);
    })
  );
  const variables = environment?.variables ?? [];
  const everywhere = [...globals, ...variables, ...collections.flatMap((c) => c.variables ?? []), ...vaultVariables(true)];
  return {
    collections,
    globals,
    environment: variables,
    extra: getVault().names.map((n) => `vault.${n}`),
    history,
    redact: makeRedactor(collectSecrets(everywhere, [...collections.map((c) => c.auth), ...items.map((i) => i.request.auth)])),
  };
};

export const askModel =
  (signal: AbortSignal, onModel?: (model: string) => void): Ask =>
  async ({ system, prompt }) => {
    const answer = await generate({ system, prompt, json: true, signal });
    onModel?.(answer.model);
    return { text: answer.text, truncated: answer.truncated };
  };

/** Check a draft as it is now, so an edit that breaks or repairs it shows at once. */
export const draftProblems = (draft: FlowDraft): Problem[] => {
  const catalogue = catalogueForFlow(draft.input, draft.flow);
  return checkPlan(flowToPlan(draft.flow, catalogue), catalogue);
};

export const stepNotes = (draft: FlowDraft, steps: StepView[], problems: Problem[], inputs: (index: number) => StepInput[]): Map<string, StepNote> =>
  new Map(
    steps.map((step, index) => [
      step.node.id,
      {
        writes: !!step.request && isMutatingMethod(step.request.method),
        why: draft.why[step.node.id],
        sources: inputs(index)
          .filter((i) => i.sources.some((s) => s.from === 'step'))
          .map((i) => `${i.name} ${i.sources.map(describeSource).join(', ')}`),
        problems: problems.filter((p) => p.step === index + 1),
      },
    ])
  );
