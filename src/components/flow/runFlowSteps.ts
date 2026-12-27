import { ApiRequest, Flow, FlowNode, KeyValueItem } from '../../types';
import { checkCleanup, checksStatus, cleanupBlocked, CleanupSkipped, newFlowValues, notRun, prepareStep, runChecks, saveValues } from '../../engine/flowStep';
import { executeStep, findUnresolved, getFailureReason, StepRun } from './flowRunner';

export interface FlowStepsOptions {
  resolve: (node: FlowNode) => ApiRequest | null;
  variablesFor: (node: FlowNode) => KeyValueItem[];
  /** Aborted when the user presses Stop. Nothing more is sent after that, cleanup steps included. */
  signal: AbortSignal;
  onStep: (index: number, patch: Partial<StepRun>) => void;
  onVariables?: (variables: Record<string, string>) => void;
}

/** Run a flow's steps for the app. Steps that weren't reached are left as they were. */
export const runFlowSteps = async (flow: Flow, o: FlowStepsOptions): Promise<{ status: 'passed' | 'failed' | 'stopped'; variables: Record<string, string> }> => {
  const { nodes } = flow;
  const stopOnFailure = flow.stopOnFailure !== false;
  /** One entry per step so far, sent or not, so `{{steps.2}}` is always the second step. */
  const done: StepRun[] = [];
  const values = newFlowValues();
  let failed = false;

  const finish = (index: number, step: StepRun) => {
    done.push(step);
    o.onStep(index, step);
    if (step.status === 'failed') failed = true;
  };

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (o.signal.aborted) return { status: 'stopped', variables: values.variables };
    // Cleanup steps still run after a failure: they remove what the earlier steps created.
    if (failed && stopOnFailure && node.cleanup !== true) {
      finish(i, notRun(node.id));
      continue;
    }
    const request = o.resolve(node);
    const fail = (error: string, extra: Partial<StepRun> = {}): StepRun => ({ nodeId: node.id, status: 'failed', extracted: {}, warnings: [], error, ...extra });
    const skipCleanup = (reason: string): StepRun => ({ ...notRun(node.id), skipReason: `Cleanup skipped: ${reason}.` });
    if (!request) {
      finish(i, fail('The saved request this step points to no longer exists.'));
      continue;
    }
    if (!request.url.trim()) {
      finish(i, fail('This step has no URL.'));
      continue;
    }

    const env = o.variablesFor(node);
    const blocked = node.cleanup === true ? cleanupBlocked(flow, i, request, values, done, env) : null;
    if (blocked) {
      finish(i, skipCleanup(blocked));
      continue;
    }
    const { request: prepared, data, warnings } = prepareStep(node, request, done, values.variables, env);
    const startedAt = Date.now();
    o.onStep(i, { status: 'running', startedAt });
    try {
      const result = await executeStep(prepared, data, env, o.signal, node.cleanup === true ? checkCleanup : undefined);
      const checks = runChecks(node, result.response);
      const response = checks.length ? { ...result.response, testResults: [...(result.response.testResults ?? []), ...checks] } : result.response;
      const saved = saveValues(node, response, values);
      const failure = result.request.preRequestError
        ? `Pre-request script failed: ${result.request.preRequestError}`
        : getFailureReason(response, checksStatus(node));
      finish(i, {
        nodeId: node.id,
        status: failure ? 'failed' : 'passed',
        startedAt,
        duration: response.duration,
        request: result.request,
        response,
        extracted: saved.extracted,
        warnings: [...warnings, ...findUnresolved(result.request).map((u) => `{{${u}}} is not defined, so it was sent literally`), ...saved.warnings],
        error: failure ?? undefined,
      });
      o.onVariables?.(values.variables);
    } catch (e) {
      if (o.signal.aborted) {
        o.onStep(i, { status: 'cancelled', duration: Date.now() - startedAt, warnings });
        return { status: 'stopped', variables: values.variables };
      }
      if (e instanceof CleanupSkipped) finish(i, skipCleanup(e.message));
      else finish(i, fail(e instanceof Error ? e.message : 'Unexpected error while running this step', { startedAt, duration: Date.now() - startedAt, warnings }));
    }
  }
  return { status: failed ? 'failed' : 'passed', variables: values.variables };
};
