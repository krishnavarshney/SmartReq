import { PanelRightOpen, Ellipsis, Pencil, Play, Plus, Sparkles, Trash2 } from '../ui/icons';
import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { applyScope, layerVariables, scopeOf } from '../../utils/collection';
import { v4 as uuidv4 } from 'uuid';
import { usePersistentState } from '../../hooks/usePersistentState';
import { CopyPlus, Eraser, ListOrdered, Square, Workflow, Variable } from 'lucide-react';
import { useWorkspace } from '../../context/WorkspaceContext';
import { useTabs } from '../../context/TabsContext';
import { useApp } from '../../context/AppContext';
import { ApiRequest, Flow, FlowNode, RequestItem } from '../../types';
import { createDefaultRequest } from '../../utils/collection';
import { Button, IconButton } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { ConfirmDialog } from '../ui/Modal';
import { Switch } from '../ui/Switch';
import { Tooltip } from '../ui/Tooltip';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../ui/DropdownMenu';
import { SplitHandle } from '../ui/SplitHandle';
import { SelectRequestModal } from '../modals/SelectRequestModal';
import { FlowBuilder, StepView } from './FlowBuilder';
import { AvailableVariable, FlowNodePanel, InspectorTab } from './FlowNodePanel';
import { SequenceDiagram } from './SequenceDiagram';
import { useFlowRunner } from './useFlowRunner';
import { askProtected } from '../../utils/protectedEnv';
import { stepInputs } from '../../engine/flowStep';
import { FlowRun } from './flowRunner';
import { formatMs, summarizeRun } from './flowUi';
import { draftProblems, stepNotes, type FlowDraft } from './flowDraft';
import { DraftBar, FixBar, MAX_FIXES } from './FlowNotices';
import { failedStep } from '../../engine/flowPlan/fix';

const DescribeFlowDialog = lazy(() => import('./DescribeFlowDialog'));
const SuggestFixDialog = lazy(() => import('./SuggestFixDialog'));

const useMatchMedia = (query: string) => {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const onChange = () => setMatches(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, [query]);
  return matches;
};

const uniqueName = (base: string, taken: string[]) => {
  if (!taken.includes(base)) return base;
  let i = 2;
  while (taken.includes(`${base} ${i}`)) i++;
  return `${base} ${i}`;
};

const cloneNode = (node: FlowNode): FlowNode => ({
  ...node,
  id: uuidv4(),
  extractions: node.extractions.map((e) => ({ ...e, id: uuidv4() })),
  request: node.request ? structuredClone(node.request) : undefined,
});

/* ------------------------------------------------------------------ */
/* Flow list                                                           */
/* ------------------------------------------------------------------ */

const RunDot: React.FC<{ run?: FlowRun }> = ({ run }) => {
  if (!run) return null;
  const cls = run.status === 'running' ? 'bg-info animate-pulse' : run.status === 'passed' ? 'bg-success' : run.status === 'failed' ? 'bg-destructive' : 'bg-muted-foreground';
  const label = run.status === 'running' ? 'Running' : run.status === 'passed' ? 'Last run passed' : run.status === 'failed' ? 'Last run failed' : 'Last run stopped';
  return <span role="img" aria-label={label} title={label} className={`h-1.5 w-1.5 shrink-0 rounded-full ${cls}`} />;
};

interface FlowActionsProps {
  flow: Flow;
  onRename: () => void;
  onDuplicate: () => void;
  onDelete: () => void;
  onClearResults?: () => void;
  isDraft?: boolean;
  triggerClassName?: string;
}

const FlowActions: React.FC<FlowActionsProps> = ({ flow, onRename, onDuplicate, onDelete, onClearResults, isDraft, triggerClassName = '' }) => (
  <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <IconButton size="sm" aria-label={`Actions for ${flow.name}`} className={triggerClassName}>
        <Ellipsis className="h-4 w-4" />
      </IconButton>
    </DropdownMenuTrigger>
    <DropdownMenuContent>
      <DropdownMenuItem onClick={onRename}>
        <Pencil /> Rename
      </DropdownMenuItem>
      {!isDraft && (
        <DropdownMenuItem onClick={onDuplicate}>
          <CopyPlus /> Duplicate
        </DropdownMenuItem>
      )}
      {onClearResults && (
        <DropdownMenuItem onClick={onClearResults}>
          <Eraser /> Clear results
        </DropdownMenuItem>
      )}
      <DropdownMenuSeparator />
      <DropdownMenuItem destructive onClick={onDelete}>
        <Trash2 /> {isDraft ? 'Discard draft' : 'Delete flow'}
      </DropdownMenuItem>
    </DropdownMenuContent>
  </DropdownMenu>
);

const DEFAULT_INSPECTOR_WIDTH = 480;
const MIN_INSPECTOR_WIDTH = 380;
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(max, n));

const RenameInput: React.FC<{ initial: string; onCommit: (name: string) => void; onCancel: () => void; className?: string }> = ({
  initial,
  onCommit,
  onCancel,
  className = '',
}) => {
  const [value, setValue] = useState(initial);
  const done = useRef(false);
  const commit = () => {
    if (done.current) return;
    done.current = true;
    if (value.trim()) onCommit(value.trim());
    else onCancel();
  };
  return (
    <input
      autoFocus
      aria-label="Flow name"
      value={value}
      onFocus={(e) => e.target.select()}
      onChange={(e) => setValue(e.target.value)}
      onBlur={commit}
      onKeyDown={(e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commit();
        }
        if (e.key === 'Escape') {
          e.stopPropagation();
          done.current = true;
          onCancel();
        }
      }}
      className={`h-7 min-w-0 rounded-md border border-ring bg-background px-1.5 text-body text-foreground outline-hidden ring-2 ring-ring/25 ${className}`}
    />
  );
};

/* ------------------------------------------------------------------ */
/* Workspace                                                           */
/* ------------------------------------------------------------------ */

/** @param describeSignal Counts up each time "Describe a flow" is asked for from outside, such as the command palette. */
export const FlowWorkspace: React.FC<{ describeSignal?: number }> = ({ describeSignal = 0 }) => {
  const { flows: savedFlows, workspace, setWorkspace, handleUpdateFlow: updateSavedFlow, findNode, updateNode, globals, activeEnvironmentId } = useWorkspace();
  const { openTab } = useTabs();
  const { setMode, isMobile } = useApp();
  const wide = useMatchMedia('(min-width: 1280px)');

  // A described flow lives here until it's saved. Reloading or discarding loses it.
  const [draft, setDraft] = useState<FlowDraft | null>(null);
  const draftBarRef = useRef<HTMLElement>(null);
  const [describing, setDescribing] = useState(false);
  const [fixing, setFixing] = useState(false);
  /** Suggested changes applied in a row, by flow, and the run the last one was for. */
  const [fixes, setFixes] = useState<Record<string, { count: number; runId: string }>>({});
  const flows = useMemo(() => (draft ? [draft.flow, ...savedFlows] : savedFlows), [draft, savedFlows]);

  const [activeFlowId, setActiveFlowId] = useState<string | null>(flows[0]?.id ?? null);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(true);
  const [inspectorWidth, setInspectorWidth] = usePersistentState('flowInspectorWidth_v1', DEFAULT_INSPECTOR_WIDTH);
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('request');
  const [view, setView] = useState<'steps' | 'sequence'>('steps');
  const [isPickerOpen, setIsPickerOpen] = useState(false);
  const [renaming, setRenaming] = useState<{ id: string; source: 'list' | 'header' } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<Flow | null>(null);
  const workspaceRef = useRef<HTMLDivElement>(null);
  const headerTitleButtonRef = useRef<HTMLButtonElement>(null);
  const [workspaceWidth, setWorkspaceWidth] = useState(0);

  useEffect(() => {
    const el = workspaceRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setWorkspaceWidth(el.clientWidth));
    ro.observe(el);
    setWorkspaceWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  const maxInspectorWidth = workspaceWidth ? Math.max(MIN_INSPECTOR_WIDTH, Math.floor(workspaceWidth * 0.6)) : 720;
  const clampedInspectorWidth = clamp(inspectorWidth, MIN_INSPECTOR_WIDTH, maxInspectorWidth);

  const activeFlow = flows.find((f) => f.id === activeFlowId) ?? flows[0];

  useEffect(() => {
    if (activeFlow && activeFlow.id !== activeFlowId) setActiveFlowId(activeFlow.id);
  }, [activeFlow, activeFlowId]);

  useEffect(() => {
    if (describeSignal) setDescribing(true);
  }, [describeSignal]);

  const envVariables = useMemo(() => workspace.environments.find((e) => e.id === activeEnvironmentId)?.variables ?? [], [workspace.environments, activeEnvironmentId]);
  const env = useMemo(() => [...globals, ...envVariables], [globals, envVariables]);

  const resolveSaved = useCallback(
    (node: FlowNode): RequestItem | null => {
      if (!node.requestId) return null;
      const found = findNode(node.requestId);
      return found && found.type === 'request' ? found : null;
    },
    [findNode]
  );

  // Linked steps run like the saved request would: with its folder's and collection's auth and variables.
  const resolveRequest = useCallback(
    (node: FlowNode): ApiRequest | null => {
      if (!node.requestId) return node.request ?? null;
      const saved = resolveSaved(node)?.request;
      return saved ? applyScope(saved, scopeOf(workspace.collections, node.requestId)) : null;
    },
    [resolveSaved, workspace.collections]
  );
  const variablesFor = useCallback(
    (node: FlowNode) => (node.requestId ? layerVariables(globals, scopeOf(workspace.collections, node.requestId), envVariables) : undefined),
    [globals, envVariables, workspace.collections]
  );

  const { runs, run, stop, clear } = useFlowRunner(env, resolveRequest, variablesFor);

  const steps: StepView[] = useMemo(
    () =>
      (activeFlow?.nodes ?? []).map((node) => {
        const saved = resolveSaved(node);
        return { node, request: node.requestId ? saved?.request ?? null : node.request ?? null, name: saved?.name ?? node.name, linked: !!node.requestId };
      }),
    [activeFlow, resolveSaved]
  );

  const activeRun = activeFlow ? runs[activeFlow.id] : undefined;
  const isRunning = activeRun?.status === 'running';
  const summary = summarizeRun(activeRun);
  const selectedIndex = steps.findIndex((s) => s.node.id === selectedNodeId);
  const selectedStep = selectedIndex >= 0 ? steps[selectedIndex] : undefined;

  /* ---------------- flow mutations ---------------- */

  const draftId = draft?.flow.id;
  const patchFlow = useCallback(
    (flowId: string, fn: (flow: Flow) => Flow) => {
      if (flowId === draftId) setDraft((d) => (d ? { ...d, flow: fn(d.flow) } : d));
      else setWorkspace((ws) => ({ ...ws, flows: (ws.flows || []).map((f) => (f.id === flowId ? fn(f) : f)) }));
    },
    [setWorkspace, draftId]
  );
  const resetFixes = useCallback((flowId: string) => setFixes((all) => (all[flowId] ? Object.fromEntries(Object.entries(all).filter(([id]) => id !== flowId)) : all)), []);
  /** A change made by hand, after which suggested fixes start counting again. */
  const mutateFlow = useCallback(
    (flowId: string, fn: (flow: Flow) => Flow) => {
      patchFlow(flowId, fn);
      resetFixes(flowId);
    },
    [patchFlow, resetFixes]
  );
  const handleUpdateFlow = (flowId: string, updates: Partial<Flow>) => (flowId === draftId ? patchFlow(flowId, (f) => ({ ...f, ...updates })) : updateSavedFlow(flowId, updates));

  const showDraft = (next: FlowDraft) => {
    if (draft) clear(draft.flow.id);
    setDraft(next);
    setActiveFlowId(next.flow.id);
    setSelectedNodeId(null);
    setRenaming(null);
    setView('steps');
    setDescribing(false);
    // After the dialog has handed focus back to its button.
    setTimeout(() => draftBarRef.current?.focus(), 50);
  };
  const saveDraft = () => {
    if (!draft) return;
    // Same id, so results of a run made as a draft stay with it.
    setWorkspace((ws) => ({ ...ws, flows: [...(ws.flows || []), draft.flow] }));
    setDraft(null);
  };
  const discardDraft = () => {
    if (!draft) return;
    clear(draft.flow.id);
    setDraft(null);
    setActiveFlowId(savedFlows[0]?.id ?? null);
    setSelectedNodeId(null);
  };
  const applyFix = (nodes: FlowNode[]) => {
    if (!activeFlow || !activeRun) return;
    patchFlow(activeFlow.id, (f) => ({ ...f, nodes }));
    setFixes((all) => ({ ...all, [activeFlow.id]: { count: (all[activeFlow.id]?.count ?? 0) + 1, runId: activeRun.id } }));
    setFixing(false);
    if (selectedNodeId && !nodes.some((n) => n.id === selectedNodeId)) setSelectedNodeId(null);
  };

  const createFlow = () => {
    const flow: Flow = { id: uuidv4(), name: uniqueName('Untitled flow', flows.map((f) => f.name)), nodes: [], stopOnFailure: true };
    setWorkspace((ws) => ({ ...ws, flows: [...(ws.flows || []), flow] }));
    setActiveFlowId(flow.id);
    setSelectedNodeId(null);
    setRenaming({ id: flow.id, source: isMobile ? 'header' : 'list' });
  };

  const duplicateFlow = (flow: Flow) => {
    const copy: Flow = { ...flow, id: uuidv4(), name: uniqueName(`${flow.name} copy`, flows.map((f) => f.name)), nodes: flow.nodes.map(cloneNode) };
    setWorkspace((ws) => {
      const list = ws.flows || [];
      const idx = list.findIndex((f) => f.id === flow.id);
      return { ...ws, flows: [...list.slice(0, idx + 1), copy, ...list.slice(idx + 1)] };
    });
    setActiveFlowId(copy.id);
    setSelectedNodeId(null);
  };

  const deleteFlow = (flow: Flow) => {
    clear(flow.id);
    const idx = flows.findIndex((f) => f.id === flow.id);
    const next = flows[idx + 1] ?? flows[idx - 1];
    setWorkspace((ws) => ({ ...ws, flows: (ws.flows || []).filter((f) => f.id !== flow.id) }));
    setActiveFlowId(next?.id ?? null);
    setSelectedNodeId(null);
  };

  const renameFlow = (flowId: string, name: string, restoreHeaderFocus = false) => {
    handleUpdateFlow(flowId, { name });
    setRenaming(null);
    if (restoreHeaderFocus) requestAnimationFrame(() => headerTitleButtonRef.current?.focus());
  };

  const cancelRename = (restoreHeaderFocus = false) => {
    setRenaming(null);
    if (restoreHeaderFocus) requestAnimationFrame(() => headerTitleButtonRef.current?.focus());
  };

  const selectStep = (nodeId: string, tab?: InspectorTab) => {
    setSelectedNodeId(nodeId);
    setInspectorOpen(true);
    if (tab) setInspectorTab(tab);
  };

  const addSavedSteps = (items: { id: string; name: string }[]) => {
    if (!activeFlow) return;
    const nodes: FlowNode[] = items.map((i) => ({ id: uuidv4(), requestId: i.id, name: i.name, extractions: [] }));
    mutateFlow(activeFlow.id, (f) => ({ ...f, nodes: [...f.nodes, ...nodes] }));
    if (nodes.length) selectStep(nodes[0].id, 'request');
  };

  const addBlankStep = () => {
    if (!activeFlow) return;
    const node: FlowNode = { id: uuidv4(), requestId: '', name: `Step ${activeFlow.nodes.length + 1}`, extractions: [], request: createDefaultRequest() };
    mutateFlow(activeFlow.id, (f) => ({ ...f, nodes: [...f.nodes, node] }));
    selectStep(node.id, 'request');
  };

  const moveStep = (from: number, to: number) => {
    if (!activeFlow) return;
    mutateFlow(activeFlow.id, (f) => {
      if (to < 0 || to >= f.nodes.length) return f;
      const nodes = [...f.nodes];
      const [moved] = nodes.splice(from, 1);
      nodes.splice(to, 0, moved);
      return { ...f, nodes };
    });
  };

  const duplicateStep = (nodeId: string) => {
    if (!activeFlow) return;
    mutateFlow(activeFlow.id, (f) => {
      const idx = f.nodes.findIndex((n) => n.id === nodeId);
      if (idx < 0) return f;
      const nodes = [...f.nodes];
      nodes.splice(idx + 1, 0, cloneNode(f.nodes[idx]));
      return { ...f, nodes };
    });
  };

  const removeStep = (nodeId: string) => {
    if (!activeFlow) return;
    mutateFlow(activeFlow.id, (f) => ({ ...f, nodes: f.nodes.filter((n) => n.id !== nodeId) }));
    if (selectedNodeId === nodeId) setSelectedNodeId(null);
  };

  const changeNode = (nodeId: string, updates: Partial<FlowNode>) => {
    if (!activeFlow) return;
    mutateFlow(activeFlow.id, (f) => ({ ...f, nodes: f.nodes.map((n) => (n.id === nodeId ? { ...n, ...updates } : n)) }));
  };

  const changeStepRequest = (step: StepView, request: ApiRequest) => {
    if (step.linked) {
      updateNode(step.node.requestId, (n) => (n.type === 'request' ? { ...n, request } : n));
    } else {
      changeNode(step.node.id, { request });
    }
  };

  const detachStep = (step: StepView) => {
    if (!step.request) return;
    changeNode(step.node.id, { requestId: '', name: step.name, request: structuredClone(step.request) });
  };

  const openInRequestTab = (step: StepView) => {
    const saved = resolveSaved(step.node);
    if (!saved) return;
    openTab(saved, saved.name);
    setMode('single');
  };

  const runFlow = async () => {
    if (!activeFlow || activeFlow.nodes.length === 0) return;
    // Flows against a protected environment need an explicit override, every time.
    const activeEnv = workspace.environments.find((e) => e.id === activeEnvironmentId);
    if (activeEnv?.protected && !(await askProtected({ kind: 'run', envName: activeEnv.name, what: 'flow' }))) return;
    void run(activeFlow);
  };

  // A pass ends the run of suggested fixes.
  useEffect(() => {
    if (activeRun?.status === 'passed') resetFixes(activeRun.flowId);
  }, [activeRun?.status, activeRun?.flowId, resetFixes]);

  // Keep the inspector focused on something useful after a failing run.
  useEffect(() => {
    if (!activeRun || activeRun.status !== 'failed') return;
    const failed = activeRun.steps.find((s) => s.status === 'failed');
    if (failed && !selectedNodeId) {
      setSelectedNodeId(failed.nodeId);
      setInspectorTab('result');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeRun?.status]);

  const availableVariables: AvailableVariable[] = useMemo(() => {
    if (selectedIndex < 0) return [];
    const out: AvailableVariable[] = [];
    steps.slice(0, selectedIndex).forEach((s, i) => {
      const stepRun = activeRun?.steps.find((r) => r.nodeId === s.node.id);
      s.node.extractions.forEach((e) => {
        const name = e.name.trim();
        if (!name) return;
        const existing = out.findIndex((v) => v.name === name);
        const entry = { name, stepIndex: i, value: stepRun?.extracted[name] };
        if (existing >= 0) out[existing] = entry;
        else out.push(entry);
      });
    });
    return out;
  }, [steps, selectedIndex, activeRun]);

  const selectedInputs = useMemo(() => {
    const request = selectedStep && resolveRequest(selectedStep.node);
    if (!activeFlow || !selectedStep || !request) return [];
    return stepInputs(activeFlow.nodes, selectedIndex, request, variablesFor(selectedStep.node) ?? env);
  }, [activeFlow, selectedStep, selectedIndex, resolveRequest, variablesFor, env]);

  const isDraft = !!draft && activeFlow?.id === draftId;
  const problems = useMemo(() => (draft ? draftProblems(draft) : []), [draft]);
  const notes = useMemo(
    () =>
      draft && isDraft
        ? stepNotes(draft, steps, problems, (i) => {
            const request = resolveRequest(steps[i].node);
            return request ? stepInputs(draft.flow.nodes, i, request, variablesFor(steps[i].node) ?? env) : [];
          })
        : undefined,
    [draft, isDraft, steps, problems, resolveRequest, variablesFor, env]
  );

  const failedIndex = activeFlow && activeRun?.status === 'failed' ? failedStep(activeFlow, activeRun.steps) : -1;
  // After steps were added or moved by hand, the run no longer describes this flow.
  const runMatches = !!activeRun && activeRun.steps.length === activeFlow?.nodes.length && activeRun.steps.every((s, i) => s.nodeId === activeFlow.nodes[i].id);
  const flowFixes = activeFlow ? fixes[activeFlow.id] : undefined;
  const fixApplied = !!flowFixes && flowFixes.runId === activeRun?.id;
  const variablesOrEnv = useCallback((node: FlowNode) => variablesFor(node) ?? env, [variablesFor, env]);

  /* ---------------- render ---------------- */

  const flowList = (
    <aside aria-label="Flows" className="flex w-60 shrink-0 flex-col border-r border-border bg-card">
      <div className="flex h-10 shrink-0 items-center justify-between border-b border-border pl-3 pr-1.5">
        <h2 className="text-meta font-medium uppercase tracking-wide text-muted-foreground">Flows</h2>
        <div className="flex items-center">
          <Tooltip content="Describe a flow" side="bottom">
            <IconButton size="sm" aria-label="Describe a flow" onClick={() => setDescribing(true)}>
              <Sparkles className="h-4 w-4" />
            </IconButton>
          </Tooltip>
          <Tooltip content="New flow" side="bottom">
            <IconButton size="sm" aria-label="New flow" onClick={createFlow}>
              <Plus className="h-4 w-4" />
            </IconButton>
          </Tooltip>
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {flows.length === 0 ? (
          <p className="px-2 py-3 text-xs text-muted-foreground">No flows yet.</p>
        ) : (
          <ul className="space-y-0.5">
            {flows.map((flow) => {
              const active = flow.id === activeFlow?.id;
              return (
                <li key={flow.id} className="group relative">
                  {renaming?.id === flow.id && renaming.source === 'list' ? (
                    <div className="flex h-8 items-center px-1">
                      <RenameInput initial={flow.name} onCommit={(n) => renameFlow(flow.id, n)} onCancel={() => cancelRename()} className="w-full" />
                    </div>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => {
                          setActiveFlowId(flow.id);
                          setSelectedNodeId(null);
                        }}
                        onDoubleClick={() => setRenaming({ id: flow.id, source: 'list' })}
                        aria-current={active ? 'true' : undefined}
                        className={`flex h-8 w-full items-center gap-2 rounded-md pl-2 pr-9 text-left text-body focus-ring ${
                          active ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
                        }`}
                      >
                        <Workflow className={`h-3.5 w-3.5 shrink-0 ${active ? 'text-primary' : ''}`} />
                        <span className="min-w-0 flex-1 truncate">{flow.name}</span>
                        <RunDot run={runs[flow.id]} />
                        {flow.id === draftId && <span className="rounded bg-info-bg px-1 py-0.5 text-meta text-info-text">Draft</span>}
                        <span className="text-meta tabular-nums text-muted-foreground group-hover:hidden group-focus-within:hidden">{flow.nodes.length}</span>
                      </button>
                      <div className="absolute right-0.5 top-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100">
                        <FlowActions
                          flow={flow}
                          isDraft={flow.id === draftId}
                          onRename={() => setRenaming({ id: flow.id, source: 'list' })}
                          onDuplicate={() => duplicateFlow(flow)}
                          onDelete={() => (flow.id === draftId ? discardDraft() : setConfirmDelete(flow))}
                          triggerClassName="!h-7 !w-7"
                        />
                      </div>
                    </>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </aside>
  );

  const inspector =
    activeFlow && selectedStep ? (
      <FlowNodePanel
        key={selectedStep.node.id}
        flowId={activeFlow.id}
        node={selectedStep.node}
        index={selectedIndex}
        step={selectedStep}
        stepRun={activeRun?.steps.find((s) => s.nodeId === selectedStep.node.id)}
        availableVariables={availableVariables}
        inputs={selectedInputs}
        globals={env}
        tab={inspectorTab}
        onTabChange={setInspectorTab}
        onNodeChange={changeNode}
        onRequestChange={(req) => changeStepRequest(selectedStep, req)}
        onDetach={() => detachStep(selectedStep)}
        onOpenInRequestTab={() => openInRequestTab(selectedStep)}
        onRemove={() => removeStep(selectedStep.node.id)}
        onClose={() => (wide ? setInspectorOpen(false) : setSelectedNodeId(null))}
        closeStyle={isMobile ? 'back' : 'panel'}
      />
    ) : null;

  let center: React.ReactNode;
  if (!activeFlow) {
    center = (
      <div className="flex h-full flex-col items-center justify-center overflow-auto py-8">
        <EmptyState
          className="!h-auto"
          icon={<Workflow />}
          title="Chain requests into a flow"
          message="A flow runs requests in order and passes data between them, like logging in and then using the token to fetch a profile."
        >
          <Button onClick={createFlow}>
            <Plus className="h-4 w-4" /> New flow
          </Button>
          <Button variant="secondary" onClick={() => setDescribing(true)}>
            <Sparkles className="h-4 w-4" /> Describe a flow
          </Button>
        </EmptyState>
        <ol className="grid w-full max-w-2xl gap-2 px-4 sm:grid-cols-3">
          {[
            { icon: <ListOrdered />, title: 'Add steps', text: 'Use requests saved in your collections, or blank ones.' },
            { icon: <Variable />, title: 'Pass values', text: 'Extract fields as {{variables}} or reference {{steps.1.body.id}}.' },
            { icon: <Play />, title: 'Run and inspect', text: "See each step's status, timing, request and response." },
          ].map((s, i) => (
            <li key={s.title} className="rounded-lg border border-border bg-card p-3">
              <div className="flex items-center gap-2 text-body font-medium text-foreground">
                <span className="flex h-5 w-5 items-center justify-center rounded-full bg-muted text-meta tabular-nums text-muted-foreground">{i + 1}</span>
                {s.title}
              </div>
              <p className="mt-1.5 text-xs text-muted-foreground">{s.text}</p>
            </li>
          ))}
        </ol>
      </div>
    );
  } else {
    center = (
      <div className="flex h-full min-h-0 flex-col">
        {/* Title row */}
        <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border bg-card px-2 sm:px-3">
          {isMobile && renaming?.id === activeFlow.id ? (
            <RenameInput initial={activeFlow.name} onCommit={(n) => renameFlow(activeFlow.id, n)} onCancel={() => cancelRename()} className="w-full max-w-[220px]" />
          ) : isMobile ? (
            <>
              <div className="min-w-0 flex-1">
                <Select
                  value={activeFlow.id}
                  onValueChange={(id) => {
                    setActiveFlowId(id);
                    setSelectedNodeId(null);
                  }}
                >
                  <SelectTrigger aria-label="Choose flow" className="w-full max-w-[220px] border-transparent font-medium">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {flows.map((f) => (
                      <SelectItem key={f.id} value={f.id}>
                        {f.name}
                        {f.id === draftId && ' (draft)'}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <IconButton size="sm" aria-label="Describe a flow" onClick={() => setDescribing(true)}>
                <Sparkles className="h-4 w-4" />
              </IconButton>
              <IconButton size="sm" aria-label="New flow" onClick={createFlow}>
                <Plus className="h-4 w-4" />
              </IconButton>
            </>
          ) : renaming?.id === activeFlow.id && renaming.source === 'header' ? (
            <RenameInput
              initial={activeFlow.name}
              onCommit={(n) => renameFlow(activeFlow.id, n, true)}
              onCancel={() => cancelRename(true)}
              className="w-full max-w-[260px]"
            />
          ) : (
            <h2 className="min-w-0 truncate text-body font-semibold text-foreground">
              <button
                ref={headerTitleButtonRef}
                type="button"
                onClick={() => setRenaming({ id: activeFlow.id, source: 'header' })}
                className="max-w-full truncate rounded px-1 hover:bg-accent focus-ring"
                title="Click to rename"
              >
                {activeFlow.name}
              </button>
            </h2>
          )}
          {!isMobile && (
            <span className="shrink-0 text-xs text-muted-foreground">
              {activeFlow.nodes.length} {activeFlow.nodes.length === 1 ? 'step' : 'steps'}
            </span>
          )}
          <div className="ml-auto flex shrink-0 items-center gap-1.5">
            <FlowActions
              flow={activeFlow}
              isDraft={isDraft}
              onRename={() => setRenaming({ id: activeFlow.id, source: 'header' })}
              onDuplicate={() => duplicateFlow(activeFlow)}
              onDelete={() => (isDraft ? discardDraft() : setConfirmDelete(activeFlow))}
              onClearResults={activeRun && !isRunning ? () => clear(activeFlow.id) : undefined}
            />
            {wide && !inspectorOpen && selectedStep && (
              <Tooltip content="Open inspector" side="bottom">
                <IconButton size="sm" aria-label="Open inspector" onClick={() => setInspectorOpen(true)}>
                  <PanelRightOpen className="h-4 w-4" />
                </IconButton>
              </Tooltip>
            )}
            {isRunning ? (
              <Button size="sm" variant="secondary" onClick={() => stop(activeFlow.id)}>
                <Square className="h-3.5 w-3.5" /> Stop
              </Button>
            ) : (
              <Button size="sm" onClick={runFlow} disabled={activeFlow.nodes.length === 0}>
                <Play className="h-3.5 w-3.5" /> Run
              </Button>
            )}
          </div>
        </div>

        {/* Toolbar */}
        <div className="flex min-h-10 shrink-0 flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border bg-card px-2 py-1.5 sm:px-3">
          <SegmentedControl
            size="sm"
            aria-label="View"
            value={view}
            onChange={(v) => setView(v as 'steps' | 'sequence')}
            options={[
              { value: 'steps', label: 'Steps' },
              { value: 'sequence', label: 'Sequence' },
            ]}
          />
          <div className="min-w-0 flex-1 truncate text-xs" aria-live="polite">
            {summary && activeRun && (
              <span className="flex h-4 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 overflow-hidden whitespace-nowrap leading-4 text-muted-foreground">
                {isRunning ? (
                  <span className="text-foreground">
                    Running {Math.min(summary.done + 1, summary.count)}/{summary.count}
                  </span>
                ) : (
                  <span
                    className={`font-medium ${
                      activeRun.status === 'passed' ? 'text-success-text' : activeRun.status === 'failed' ? 'text-destructive-text' : 'text-foreground'
                    }`}
                  >
                    {activeRun.status === 'passed' ? 'Passed' : activeRun.status === 'failed' ? 'Failed' : 'Stopped'}
                  </span>
                )}
                <span className="tabular-nums" title={`${summary.passed} passed, ${summary.failed} failed, ${summary.skipped} skipped`}>
                  {summary.passed}/{summary.count}<span className="hidden sm:inline"> passed</span>
                </span>
                {summary.total > 0 && <span className="font-mono tabular-nums">{formatMs(summary.total)}</span>}
              </span>
            )}
          </div>
          <label className="flex shrink-0 cursor-pointer items-center gap-2 text-xs text-muted-foreground">
            <Switch
              size="sm"
              checked={activeFlow.stopOnFailure !== false}
              onCheckedChange={(checked) => handleUpdateFlow(activeFlow.id, { stopOnFailure: checked })}
              aria-label="Stop on first failure"
            />
            Stop on failure
          </label>
        </div>

        {isDraft && draft && <DraftBar ref={draftBarRef} draft={draft} writes={[...(notes?.values() ?? [])].filter((n) => n.writes).length} problems={problems} onSave={saveDraft} onDiscard={discardDraft} />}
        {failedIndex >= 0 && (runMatches || fixApplied) && <FixBar step={failedIndex + 1} fixes={flowFixes?.count ?? 0} applied={fixApplied} onSuggest={() => setFixing(true)} />}

        <div className="min-h-0 flex-1 bg-background">
          {view === 'steps' ? (
            <FlowBuilder
              flow={activeFlow}
              steps={steps}
              run={activeRun}
              selectedNodeId={selectedNodeId}
              onNodeSelect={(id) => selectStep(id)}
              onAddSaved={() => setIsPickerOpen(true)}
              onAddBlank={addBlankStep}
              onMove={moveStep}
              onDuplicate={duplicateStep}
              onRemove={removeStep}
              notes={notes}
              onToggleCleanup={(id) => changeNode(id, { cleanup: activeFlow.nodes.find((n) => n.id === id)?.cleanup ? undefined : true })}
            />
          ) : (
            <SequenceDiagram
              steps={steps}
              run={activeRun}
              selectedNodeId={selectedNodeId}
              onSelectStep={(id) => selectStep(id, 'result')}
              onRun={runFlow}
              canRun={activeFlow.nodes.length > 0 && !isRunning}
            />
          )}
        </div>
      </div>
    );
  }

  const showDockedInspector = wide && inspectorOpen && !!inspector;
  const showOverlayInspector = !wide && !!inspector;

  return (
    <div ref={workspaceRef} className="flex h-full min-h-0">
      {!isMobile && flowList}
      <div className="relative flex min-w-0 flex-1 flex-col">
        {center}
        {showOverlayInspector && (
          <>
            {!isMobile && <div aria-hidden className="absolute inset-0 z-10 bg-black/20 animate-fade-in" onClick={() => setSelectedNodeId(null)} />}
            <div
              role="dialog"
              aria-label="Step inspector"
              className={`absolute inset-y-0 right-0 z-20 flex flex-col border-l border-border shadow-popover animate-fade-in ${isMobile ? 'left-0 border-l-0' : 'w-[min(460px,100%)]'}`}
              onKeyDown={(e) => {
                if (e.key === 'Escape' && !e.defaultPrevented) setSelectedNodeId(null);
              }}
            >
              {inspector}
            </div>
          </>
        )}
      </div>
      {showDockedInspector && (
        <>
          <SplitHandle
            orientation="vertical"
            container={workspaceRef}
            value={clampedInspectorWidth}
            min={MIN_INSPECTOR_WIDTH}
            max={maxInspectorWidth}
            defaultValue={DEFAULT_INSPECTOR_WIDTH}
            step={40}
            unit="px"
            reverse
            onChange={setInspectorWidth}
            label="Resize step inspector"
          />
          <aside aria-label="Step inspector" style={{ width: clampedInspectorWidth }} className="flex shrink-0 flex-col border-l border-border">
            {inspector}
          </aside>
        </>
      )}

      {isPickerOpen && <SelectRequestModal onClose={() => setIsPickerOpen(false)} onSelect={(i) => addSavedSteps([i])} onSelectMany={addSavedSteps} />}
      {describing && (
        <Suspense fallback={null}>
          <DescribeFlowDialog onClose={() => setDescribing(false)} onDraft={showDraft} replacesDraft={!!draft} />
        </Suspense>
      )}
      {fixing && activeFlow && activeRun && failedIndex >= 0 && runMatches && (flowFixes?.count ?? 0) < MAX_FIXES && (
        <Suspense fallback={null}>
          <SuggestFixDialog flow={activeFlow} run={activeRun} resolveRequest={resolveRequest} variablesFor={variablesOrEnv} onApply={applyFix} onClose={() => setFixing(false)} />
        </Suspense>
      )}
      <ConfirmDialog
        show={!!confirmDelete}
        title={`Delete "${confirmDelete?.name ?? ''}"?`}
        description="The flow and its steps will be removed. Saved requests it uses are not affected."
        confirmLabel="Delete flow"
        destructive
        onCancel={() => setConfirmDelete(null)}
        onConfirm={() => {
          if (confirmDelete) deleteFlow(confirmDelete);
          setConfirmDelete(null);
        }}
      />
    </div>
  );
};

