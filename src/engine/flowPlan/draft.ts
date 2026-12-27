/** From a description to a checked draft, and between flows and plans. Nothing here sends a request to an API. */
import type { Flow, FlowNode } from '../../types';
import { REDACTED } from '../../utils/redact';
import { inputsOf, isCheck } from '../flowStep';
import { buildCatalogue, type Catalogue, type CatalogueInput, type Selection } from './catalogue';
import { checkPlan, dropUnsafeSaves, indexEntries, parsePlan, variableOf, wirePlan, type Plan, type PlanStep, type Problem } from './plan';
import { correctionPrompt, planPrompt, type Prompt } from './prompt';

/** The answer never became a usable plan. The message is for the user. */
export class PlanError extends Error {
  constructor(
    message: string,
    /** The start of what the model said, when it said something readable instead. */
    public said?: string
  ) {
    super(message);
    this.name = 'PlanError';
  }
}

export type Ask = (prompt: Prompt) => Promise<{ text: string; truncated?: boolean }>;

/** Times a plan goes back to the model with a list of what's wrong. */
export const MAX_CORRECTIONS = 2;

export interface CheckedPlan {
  plan: Plan;
  /** Things in the answer that couldn't be used and were left out. */
  leftOut: string[];
  /** Mistakes still in the plan after the corrections ran out. */
  errors: number;
  corrections: number;
}

const excerpt = (text: string) => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > 300 ? `${t.slice(0, 299)}…` : t;
};

/**
 * Ask, check, and send the answer back with a precise list of problems at most twice. Returns the
 * best plan seen, with what's still wrong in it, or throws a PlanError when there's nothing to show.
 */
export const askForPlan = async (
  first: Prompt,
  catalogue: Catalogue,
  ask: Ask,
  options: { onCorrection?: (round: number) => void; adopt?: (plan: Plan) => Plan } = {}
): Promise<CheckedPlan> => {
  let prompt = first;
  let best: CheckedPlan | undefined;
  let said: string | undefined;
  let reason = '';
  for (let round = 0; round <= MAX_CORRECTIONS; round++) {
    if (round) options.onCorrection?.(round);
    let answer: Awaited<ReturnType<Ask>>;
    try {
      answer = await ask(prompt);
    } catch (e) {
      // A failed correction shouldn't cost the user the plan they already have.
      if (best && !(e instanceof Error && e.name === 'AbortError')) return best;
      throw e;
    }
    if (answer.truncated) {
      if (best) return best;
      throw new PlanError('The model stopped before it finished the plan. Try again, or describe a shorter flow.');
    }
    const parsed = parsePlan(answer.text);
    if (!parsed.ok) {
      reason = parsed.reason;
      if (!/^\s*[[{`]/.test(answer.text)) said = excerpt(answer.text);
      prompt = correctionPrompt(first, best?.plan, parsed.problems);
      continue;
    }
    const known = indexEntries(catalogue);
    const usable = parsed.plan.steps.filter((s) => known.has(s.request) || known.has(s.request.toLowerCase()));
    if (!usable.length && !parsed.problems.length && parsed.plan.missing.length && !parsed.plan.steps.length)
      return { plan: parsed.plan, leftOut: [], errors: 0, corrections: round };

    const wired = wirePlan(options.adopt ? options.adopt(parsed.plan) : parsed.plan, catalogue);
    const problems = [...parsed.problems, ...checkPlan(wired, catalogue)];
    const errors = problems.filter((p) => p.severity === 'error').length;
    if (!parsed.plan.steps.length) {
      reason = 'The plan had no steps.';
      prompt = correctionPrompt(first, undefined, [{ severity: 'error', message: 'The plan has no steps. Add steps, or explain in "missing" what can\'t be done.' }]);
      continue;
    }
    if (usable.length && (!best || errors < best.errors)) {
      best = { ...settle(wired, catalogue, parsed.problems), errors, corrections: round };
    } else if (!usable.length) reason = 'The plan only used requests that don\'t exist in this workspace.';
    if (!errors) break;
    prompt = correctionPrompt(first, wired, problems);
  }
  if (best) return best;
  throw new PlanError(`The model didn't return a plan SmartReq can use. ${reason} Try again, or pick another model in Settings › AI.`, said);
};

/** The plan as the user will see it: no steps for requests that don't exist, and no unsafe saves. */
const settle = (plan: Plan, catalogue: Catalogue, parseProblems: Problem[]): Pick<CheckedPlan, 'plan' | 'leftOut'> => {
  const byKey = indexEntries(catalogue);
  const leftOut = parseProblems.map((p) => (p.step ? `Step ${p.step}: ${p.message}` : p.message));
  plan.steps.forEach((s, i) => {
    if (s.request && !byKey.has(s.request)) leftOut.push(`Step ${i + 1}: there is no request called "${s.request.slice(0, 60)}".`);
    s.save.forEach((x) => catalogue.hostVariables.has(x.name.toLowerCase()) && leftOut.push(`Step ${i + 1}: "${x.name}" decides which server requests go to, so a response can't set it.`));
  });
  return { plan: dropUnsafeSaves({ ...plan, steps: plan.steps.filter((s) => byKey.has(s.request)) }, catalogue), leftOut };
};

export const proposePlan = (description: string, catalogue: Catalogue, selection: Selection, ask: Ask, onCorrection?: (round: number) => void): Promise<CheckedPlan> =>
  askForPlan(planPrompt(description, selection), catalogue, ask, { onCorrection });

/* ------------------------------------------------------------------ */
/* Plans and flows                                                     */
/* ------------------------------------------------------------------ */

/** Turn a checked plan into flow steps. Every step stays linked to its saved request. */
export const planToNodes = (plan: Plan, catalogue: Catalogue, newId: () => string): { nodes: FlowNode[]; why: Record<string, string> } => {
  const byKey = indexEntries(catalogue);
  const why: Record<string, string> = {};
  const nodes = plan.steps.flatMap((step): FlowNode[] => {
    const entry = byKey.get(step.request);
    const { keep } = step;
    if (!entry && !keep) return [];
    const old = keep?.extractions ?? [];
    const extractions = [
      ...old.filter((e) => e.source === 'HEADER' || !e.name.trim() || step.save.some((s) => s.name === e.name.trim() && s.path === e.path)),
      ...step.save
        .filter((s) => !old.some((e) => e.source === 'BODY_JSON' && s.name === e.name.trim() && s.path === e.path))
        .map((s) => ({ id: newId(), name: s.name, source: 'BODY_JSON' as const, path: s.path })),
    ];
    const planned = new Set(Object.keys(step.inputs).map((n) => n.toLowerCase()));
    const inputs: Record<string, string> = {
      ...Object.fromEntries((keep ? inputsOf(keep) : []).filter(([name, template]) => !variableOf(template) && !planned.has(name.toLowerCase()))),
      ...Object.fromEntries(Object.entries(step.inputs).map(([name, variable]) => [name, `{{${variable}}}`])),
    };
    const { inputs: _inputs, checks: _checks, cleanup: _cleanup, ...rest } = keep ?? { id: newId(), requestId: entry!.requestId, name: entry!.name, extractions: [] };
    if (step.why) why[rest.id] = step.why;
    return [
      {
        ...rest,
        extractions,
        ...(Object.keys(inputs).length ? { inputs } : {}),
        ...(step.checks.length ? { checks: step.checks } : {}),
        ...(step.cleanup ? { cleanup: true } : {}),
      },
    ];
  });
  return { nodes, why };
};

const INLINE = 'flow-step:';

/** The catalogue plus this flow's own requests, so steps that aren't linked to a saved one can be checked and kept. */
export const catalogueForFlow = (input: CatalogueInput, flow: Flow): Catalogue => {
  const inline = flow.nodes.filter((n) => !n.requestId && n.request);
  if (!inline.length) return buildCatalogue(input);
  return buildCatalogue({
    ...input,
    collections: [
      ...input.collections,
      { id: INLINE, type: 'collection', name: 'Only in this flow', children: inline.map((n) => ({ id: `${INLINE}${n.id}`, type: 'request', name: n.name, request: n.request!, responses: [] })) },
    ],
  });
};

/** A flow in plan form, with each step tied to the node it came from. */
export const flowToPlan = (flow: Flow, catalogue: Catalogue): Plan => {
  const byKey = indexEntries(catalogue);
  return {
    name: flow.name,
    missing: [],
    steps: flow.nodes.map(
      (node): PlanStep => ({
        request: byKey.get(node.requestId || `${INLINE}${node.id}`)?.key ?? '',
        why: '',
        inputs: Object.fromEntries(inputsOf(node).flatMap(([name, template]) => (variableOf(template) ? [[name, variableOf(template)!]] : []))),
        save: node.extractions.filter((e) => e.source === 'BODY_JSON' && e.name.trim()).map((e) => ({ name: e.name.trim(), path: e.path })),
        checks: Array.isArray(node.checks) ? node.checks.filter(isCheck) : [],
        cleanup: node.cleanup === true,
        keep: node,
      })
    ),
  };
};

/** Tie the steps of a changed plan to the flow's own steps: the nth use of a request is still the nth use. */
export const adoptNodes = (current: Plan) => (next: Plan): Plan => {
  const left = current.steps.filter((s) => s.request);
  return {
    ...next,
    steps: next.steps.map((step) => {
      const at = left.findIndex((s) => s.request === step.request.toLowerCase() || s.request === step.request);
      if (at === -1) return step;
      const [found] = left.splice(at, 1);
      // A value that was hidden from the model comes back as the placeholder: put the real one back.
      const checks = step.checks.map((c) => (c.type === 'equals' && typeof c.value === 'string' && c.value.includes(REDACTED) ? found.checks.find((o) => o.type === 'equals' && o.path === c.path) ?? c : c));
      return { ...step, checks, keep: found.keep };
    }),
  };
};
