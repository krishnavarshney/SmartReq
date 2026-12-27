import React, { useEffect, useMemo, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { aiErrorMessage, isAbort } from '../../ai/errors';
import { AUTO_MODEL } from '../../ai/config';
import { useAiConfig } from '../../ai/useAiConfig';
import { useApp } from '../../context/AppContext';
import { useWorkspace } from '../../context/WorkspaceContext';
import { buildCatalogue, selectEntries, type CatalogueInput } from '../../engine/flowPlan/catalogue';
import { MAX_CORRECTIONS, PlanError, planToNodes, proposePlan } from '../../engine/flowPlan/draft';
import { estimateTokens, planPrompt, type Prompt } from '../../engine/flowPlan/prompt';
import { MOD_KEY } from '../Header';
import { Import, Settings, Sparkles } from '../icons';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { Modal } from '../ui/Modal';
import { Spinner } from '../ui/Spinner';
import { Textarea } from '../ui/Textarea';
import { askModel, loadCatalogueInput, usableRequests, type FlowDraft } from './flowDraft';

const EXAMPLES = ['Create a user, log in and fetch the profile', 'Create an item, change it, check the change and delete it', 'Place an order, cancel it and check its status'];

/** What goes to the model, word for word, for anyone who wants to look. */
export const SentPrompt: React.FC<{ prompt: Prompt }> = ({ prompt }) => (
  <details className="rounded-md border border-border text-xs">
    <summary className="cursor-pointer rounded-md px-3 py-2 text-muted-foreground hover:text-foreground focus-ring">Show everything that is sent</summary>
    <pre tabIndex={0} aria-label="Everything that is sent" className="max-h-56 overflow-auto whitespace-pre-wrap break-words border-t border-border px-3 py-2 font-mono text-meta text-muted-foreground focus-ring">
      {`${prompt.system}\n\n${prompt.prompt}`}
    </pre>
  </details>
);

export const AiSetup: React.FC<{ onClose: () => void; issue: string | null }> = ({ onClose, issue }) => {
  const { openSettings } = useApp();
  return (
    <EmptyState compact icon={<Settings />} title="Set up AI" message={`${issue ?? ''} SmartReq uses your own Google Gemini or OpenRouter key, stored only in this browser.`}>
      <Button
        onClick={() => {
          onClose();
          openSettings('ai');
        }}
      >
        Open AI settings
      </Button>
    </EmptyState>
  );
};

export const modelLabel = (model: string) => (model === AUTO_MODEL ? 'the newest Gemini Flash model' : model);

interface Props {
  onClose: () => void;
  onDraft: (draft: FlowDraft) => void;
  replacesDraft: boolean;
}

export const DescribeFlowDialog: React.FC<Props> = ({ onClose, onDraft, replacesDraft }) => {
  const { workspace, globals, activeEnvironmentId, flows } = useWorkspace();
  const { setIsImportModalOpen } = useApp();
  const ai = useAiConfig();
  const [description, setDescription] = useState('');
  const [input, setInput] = useState<CatalogueInput | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<{ message: string; said?: string } | null>(null);
  const [cannot, setCannot] = useState<string[] | null>(null);
  const controller = useRef<AbortController | null>(null);
  const enough = usableRequests(workspace.collections) >= 2;

  useEffect(() => {
    let live = true;
    void loadCatalogueInput(workspace.collections, globals, workspace.environments.find((e) => e.id === activeEnvironmentId)).then((i) => live && setInput(i));
    return () => {
      live = false;
    };
  }, [workspace.collections, workspace.environments, globals, activeEnvironmentId]);
  useEffect(() => () => controller.current?.abort(), []);

  const catalogue = useMemo(() => (input && enough ? buildCatalogue(input) : null), [input, enough]);
  const selection = useMemo(() => (catalogue ? selectEntries(catalogue, description) : null), [catalogue, description]);
  const prompt = useMemo(() => (selection ? planPrompt(description, selection) : null), [selection, description]);

  const plan = async () => {
    if (!ai.ready || !catalogue || !selection || !input || !description.trim() || controller.current) return;
    const current = new AbortController();
    controller.current = current;
    setError(null);
    setCannot(null);
    setStatus('Planning the steps…');
    try {
      const result = await proposePlan(description, catalogue, selection, askModel(current.signal), (round) => setStatus(`Fixing mistakes in the plan, round ${round} of ${MAX_CORRECTIONS}…`));
      if (current.signal.aborted) return;
      if (!result.plan.steps.length) {
        setCannot(result.plan.missing);
        return;
      }
      const taken = flows.map((f) => f.name);
      let name = result.plan.name || 'New flow';
      for (let i = 2; taken.includes(name); i++) name = `${result.plan.name || 'New flow'} ${i}`;
      const { nodes, why } = planToNodes(result.plan, catalogue, uuidv4);
      onDraft({ flow: { id: uuidv4(), name, nodes, stopOnFailure: true }, why, missing: result.plan.missing, leftOut: result.leftOut, input });
    } catch (e) {
      if (isAbort(e) || current.signal.aborted) return;
      setError(e instanceof PlanError ? { message: e.message, said: e.said } : { message: aiErrorMessage(e) });
    } finally {
      if (controller.current === current) {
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

  if (!ai.ready || !enough) {
    return (
      <Modal show onClose={onClose} size="md" icon={<Sparkles />} title="Describe a flow">
        {!enough ? (
          <EmptyState compact icon={<Import />} title="Add some requests first" message="A flow is planned from the requests in your collections. Import an API description or save at least two requests, then try again.">
            <Button
              onClick={() => {
                onClose();
                setIsImportModalOpen(true);
              }}
            >
              Import requests
            </Button>
          </EmptyState>
        ) : (
          <AiSetup onClose={onClose} issue={ai.issue} />
        )}
      </Modal>
    );
  }

  return (
    <Modal
      show
      onClose={onClose}
      size="lg"
      icon={<Sparkles />}
      title="Describe a flow"
      description="Say what should happen. You get a draft made of your saved requests, and nothing runs until you press Run."
      dismissible={!status}
      footer={
        status ? (
          <Button variant="secondary" onClick={cancel}>
            Cancel
          </Button>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              Close
            </Button>
            <Button onClick={() => void plan()} disabled={!description.trim() || !catalogue}>
              <Sparkles className="h-3.5 w-3.5" /> {error || cannot ? 'Try again' : 'Make a draft'}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-3">
        <Textarea
          autoFocus
          value={description}
          readOnly={!!status}
          maxLength={4000}
          onChange={(e) => setDescription(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              void plan();
            }
          }}
          placeholder={EXAMPLES[0]}
          aria-label="Describe the flow"
          className="min-h-[96px]"
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">Try:</span>
          {EXAMPLES.map((example) => (
            <button
              key={example}
              type="button"
              disabled={!!status}
              onClick={() => setDescription(example)}
              className="rounded-md border border-border px-2 py-0.5 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-ring disabled:pointer-events-none disabled:opacity-50"
            >
              {example}
            </button>
          ))}
        </div>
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
        {cannot && (
          <div role="alert" className="rounded-md bg-warning-bg px-3 py-2 text-xs text-warning-text">
            <p>Your saved requests can't do this:</p>
            <ul className="mt-1 list-disc pl-4 text-foreground">
              {cannot.map((m) => (
                <li key={m}>{m}</li>
              ))}
            </ul>
          </div>
        )}
        {prompt && selection && (
          <>
            <div className="space-y-1 text-xs text-muted-foreground">
              <p>
                Sends about {estimateTokens(prompt).toLocaleString('en-US')} tokens to {modelLabel(ai.model)}: your description, and the names, URL paths and field names of {selection.entries.length} requests. Variable values, hosts,
                headers, scripts and response contents stay here.
              </p>
              {selection.omitted > 0 && (
                <p className="text-warning-text">
                  {selection.omitted} other requests don't fit and are left out. If the draft misses one, name it in the description.
                </p>
              )}
              {replacesDraft && <p className="text-warning-text">A new draft replaces the one you haven't saved.</p>}
              <p className="hidden sm:block">{MOD_KEY} Enter to make a draft</p>
            </div>
            <SentPrompt prompt={prompt} />
          </>
        )}
      </div>
    </Modal>
  );
};

export default DescribeFlowDialog;
