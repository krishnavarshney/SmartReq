/** What a failed step tells the model, and what the model's answer would change. */
import type { StepRun } from '../../components/flow/flowRunner';
import type { AuthDetails, Flow, FlowNode, KeyValueItem } from '../../types';
import { collectSecrets, makeRedactor, REDACTED, type Redactor } from '../../utils/redact';
import { isSecretName } from '../../utils/secrets';
import { describeCheck, inputsOf, isCheck, runChecks } from '../flowStep';
import { plainText } from './catalogue';
import type { Plan } from './plan';
import type { FailureForModel } from './prompt';

const MAX_BODY = 2000;

export interface FailureInput {
  flow: Flow;
  /** The failed step's position, from 0. */
  index: number;
  run: StepRun;
  /** Everything the run could read, vault included. */
  variables: Pick<KeyValueItem, 'key' | 'value'>[];
  auths: (AuthDetails | undefined)[];
  /** Values saved by the steps so far: a token from the login step is a secret too. */
  saved: Record<string, string>;
}

/** Credentials as they were sent, whatever they were called in the workspace. */
const sentSecrets = (run: StepRun): string[] =>
  (run.request?.headers ?? [])
    .filter((h) => h.enabled && h.value && isSecretName(h.key))
    .flatMap((h) => [h.value, h.value.replace(/^(bearer|basic|token|apikey)\s+/i, '')]);

const redactorFor = ({ run, variables, auths, saved }: FailureInput): Redactor => makeRedactor([...collectSecrets(variables, auths, [saved]), ...sentSecrets(run)]);

/** The flow as the model may see it: values in its checks go through the same redaction. */
export const redactPlan = (plan: Plan, input: FailureInput): Plan => {
  const redact = redactorFor(input);
  return { ...plan, steps: plan.steps.map((s) => ({ ...s, checks: s.checks.map((c) => (c.type === 'equals' && typeof c.value === 'string' ? { ...c, value: isSecretName(c.path) ? REDACTED : redact(c.value) } : c)) })) };
};

/** The failure as it could be sent, already redacted. The user sees exactly this first. */
export const describeFailure = (input: FailureInput): FailureForModel => {
  const { flow, index, run } = input;
  const redact = redactorFor(input);
  const { response } = run;
  // Names only. What a check found is a response value, and belongs with the body.
  const own = response ? runChecks(flow.nodes[index], response) : [];
  const ownNames = new Set(own.map((t) => t.name));
  const failedChecks = [
    ...own.filter((t) => !t.passed),
    ...(response?.testResults ?? []).filter((t) => !t.passed && !ownNames.has(t.name)),
  ].map((t) => plainText(redact(t.name), 120));
  let errorBody: string | undefined;
  if (response?.status && response.body !== undefined && response.body !== null && response.body !== '') {
    const clean = redact(response.body);
    const text = typeof clean === 'string' ? clean : JSON.stringify(clean, null, 2) ?? '';
    errorBody = text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}\n… (shortened)` : text;
  }
  const reason = !response?.status && run.error ? plainText(redact(run.error), 300) : '';
  return { step: index + 1, status: response?.status ?? 0, failedChecks: [...new Set(failedChecks)], ...(reason ? { reason } : {}), ...(errorBody ? { errorBody } : {}) };
};

/** The first failure that isn't a cleanup step: later failures often follow from it. */
export const failedStep = (flow: Flow, steps: StepRun[]): number => {
  const failed = steps.map((s, i) => (s.status === 'failed' ? i : -1)).filter((i) => i >= 0);
  return failed.find((i) => !flow.nodes[i]?.cleanup) ?? failed[0] ?? -1;
};

/* ------------------------------------------------------------------ */
/* What would change                                                   */
/* ------------------------------------------------------------------ */

export interface StepChange {
  kind: 'added' | 'removed' | 'changed' | 'moved';
  name: string;
  /** Place in the flow it's in: the old one for a removed step, else the new one. From 1. */
  step: number;
  lines: { sign: '+' | '-'; text: string }[];
  /** A check goes away, which can turn a failure into a pass without fixing anything. */
  weakens: boolean;
}

/** A step's settings, one per line, in words. */
const settings = (node: FlowNode): string[] => [
  ...inputsOf(node).map(([name, template]) => `Input ${name} = ${template}`),
  ...node.extractions.filter((e) => e.name.trim()).map((e) => `Save ${e.name} from ${e.source === 'HEADER' ? `the ${e.path} header` : e.path || 'the whole body'}`),
  ...(Array.isArray(node.checks) ? node.checks : []).map((c) => `Check: ${isCheck(c) ? describeCheck(c) : 'one that can\'t be read'}`),
  ...(node.cleanup ? ['Cleanup step'] : []),
];

/** Every difference between two versions of a flow, step by step. Empty when they're the same. */
export const diffNodes = (before: FlowNode[], after: FlowNode[]): StepChange[] => {
  const changes: StepChange[] = [];
  const oldById = new Map(before.map((n) => [n.id, n]));
  const newIds = new Set(after.map((n) => n.id));
  const kept = before.filter((n) => newIds.has(n.id)).map((n) => n.id);
  const order = after.filter((n) => oldById.has(n.id)).map((n) => n.id);
  before.forEach((n, i) => {
    if (!newIds.has(n.id)) changes.push({ kind: 'removed', name: n.name, step: i + 1, lines: settings(n).map((text) => ({ sign: '-', text })), weakens: !!n.checks?.length });
  });
  after.forEach((n, i) => {
    const old = oldById.get(n.id);
    if (!old) {
      changes.push({ kind: 'added', name: n.name, step: i + 1, lines: settings(n).map((text) => ({ sign: '+', text })), weakens: false });
      return;
    }
    const was = settings(old);
    const is = settings(n);
    const lines = [...was.filter((s) => !is.includes(s)).map((text) => ({ sign: '-' as const, text })), ...is.filter((s) => !was.includes(s)).map((text) => ({ sign: '+' as const, text }))];
    const moved = kept.indexOf(n.id) !== order.indexOf(n.id);
    if (lines.length || moved) changes.push({ kind: lines.length ? 'changed' : 'moved', name: n.name, step: i + 1, lines, weakens: lines.some((l) => l.sign === '-' && l.text.startsWith('Check:')) });
  });
  return changes;
};
