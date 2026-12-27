import { useCallback, useEffect, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { ApiRequest, Flow, FlowNode, KeyValueItem } from '../../types';
import { FlowRun, StepRun } from './flowRunner';
import { runFlowSteps } from './runFlowSteps';
import { ensureVaultFor, vaultVariables } from '../../storage/vault';

export type RequestResolver = (node: FlowNode) => ApiRequest | null;

/**
 * Runs flows step by step. Results are kept in memory per flow (responses can be
 * large, so they are not persisted) and survive mode switches because the Flow
 * workspace stays mounted.
 */
/**
 * @param variablesFor Variables for one step, when they differ from `env` (a linked request's
 *   folder and collection variables). Falls back to `env`.
 */
export const useFlowRunner = (env: KeyValueItem[], resolveRequest: RequestResolver, variablesFor?: (node: FlowNode) => KeyValueItem[] | undefined) => {
  const variablesForRef = useRef(variablesFor);
  variablesForRef.current = variablesFor;
  const [runs, setRuns] = useState<Record<string, FlowRun>>({});
  const controllers = useRef<Record<string, AbortController>>({});
  const envRef = useRef(env);
  envRef.current = env;
  const resolveRef = useRef(resolveRequest);
  resolveRef.current = resolveRequest;

  useEffect(() => {
    const all = controllers.current;
    return () => Object.values(all).forEach((c) => c.abort());
  }, []);

  const patchStep = useCallback((flowId: string, runId: string, index: number, patch: Partial<StepRun>) => {
    setRuns((prev) => {
      const run = prev[flowId];
      if (!run || run.id !== runId) return prev;
      const steps = run.steps.map((s, i) => (i === index ? { ...s, ...patch } : s));
      return { ...prev, [flowId]: { ...run, steps } };
    });
  }, []);

  const patchRun = useCallback((flowId: string, runId: string, patch: Partial<FlowRun>) => {
    setRuns((prev) => {
      const run = prev[flowId];
      if (!run || run.id !== runId) return prev;
      return { ...prev, [flowId]: { ...run, ...patch } };
    });
  }, []);

  const run = useCallback(
    async (flow: Flow) => {
      if (flow.nodes.length === 0) return;
      const vaultCheck = flow.nodes.map((n) => [resolveRef.current(n), n.inputs, variablesForRef.current?.(n) ?? envRef.current]);
      if (!ensureVaultFor(vaultCheck)) return;
      controllers.current[flow.id]?.abort();
      const controller = new AbortController();
      controllers.current[flow.id] = controller;
      const runId = uuidv4();
      const nodes = flow.nodes;

      const initial: FlowRun = {
        id: runId,
        flowId: flow.id,
        status: 'running',
        startedAt: Date.now(),
        steps: nodes.map((n) => ({ nodeId: n.id, status: 'pending', extracted: {}, warnings: [] })),
        variables: {},
      };
      setRuns((prev) => ({ ...prev, [flow.id]: initial }));

      const { status, variables } = await runFlowSteps(flow, {
        resolve: (n) => resolveRef.current(n),
        variablesFor: (n) => [...(variablesForRef.current?.(n) ?? envRef.current), ...vaultVariables(true)],
        signal: controller.signal,
        onStep: (index, patch) => patchStep(flow.id, runId, index, patch),
        onVariables: (v) => patchRun(flow.id, runId, { variables: v }),
      });

      // Everything not reached is marked skipped.
      setRuns((prev) => {
        const current = prev[flow.id];
        if (!current || current.id !== runId) return prev;
        const steps = current.steps.map((s) => (s.status === 'pending' || s.status === 'running' ? { ...s, status: 'skipped' as const } : s));
        return { ...prev, [flow.id]: { ...current, steps, status, finishedAt: Date.now(), variables } };
      });
      if (controllers.current[flow.id] === controller) delete controllers.current[flow.id];
    },
    [patchStep, patchRun]
  );

  const stop = useCallback((flowId: string) => {
    controllers.current[flowId]?.abort();
  }, []);

  const clear = useCallback((flowId: string) => {
    controllers.current[flowId]?.abort();
    setRuns((prev) => {
      const next = { ...prev };
      delete next[flowId];
      return next;
    });
  }, []);

  return { runs, run, stop, clear };
};
