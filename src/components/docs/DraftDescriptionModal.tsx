import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { diffSentences } from 'diff';
import { Settings, Sparkles } from '../ui/icons';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { StreamingCode } from '../ui/StreamingCode';
import { useApp } from '../../context/AppContext';
import { useWorkspace } from '../../context/WorkspaceContext';
import { generate } from '../../ai/client';
import { aiErrorMessage, isAbort } from '../../ai/errors';
import { useAiConfig } from '../../ai/useAiConfig';
import { DRAFT_SYSTEM, draftPrompt, draftText } from '../../engine/docs/draft';
import type { Collection, RequestNode } from '../../types';

type State = { status: 'writing' | 'done' | 'stopped' | 'failed'; text: string; note?: string };

/** Drafts a description and shows it next to the current one. Nothing is saved until the person says so. */
export const DraftDescriptionModal: React.FC<{ node: Collection | RequestNode; onClose: () => void }> = ({ node, onClose }) => {
  const { workspace, updateNode } = useWorkspace();
  const { setIsSettingsOpen, setSettingsSection } = useApp();
  const ai = useAiConfig();
  const [prompt, setPrompt] = useState('');
  const [state, setState] = useState<State>({ status: 'writing', text: '' });
  const controller = useRef<AbortController | null>(null);
  const before = node.description ?? '';

  const run = useCallback(async () => {
    controller.current?.abort();
    const own = new AbortController();
    controller.current = own;
    const current = () => controller.current === own;
    let text = '';
    setState({ status: 'writing', text: '' });
    try {
      const sent = await draftPrompt(workspace, node.id);
      if (!current()) return;
      setPrompt(sent);
      const result = await generate({
        prompt: sent,
        system: DRAFT_SYSTEM,
        signal: own.signal,
        onText: (t) => {
          if (!current()) return;
          text = draftText(t);
          setState({ status: 'writing', text });
        },
      });
      if (!current()) return;
      text = draftText(result.text);
      setState(result.truncated ? { status: 'stopped', text, note: 'The model stopped before it finished, so this may be incomplete.' } : { status: 'done', text });
    } catch (e) {
      if (!current()) return;
      const stopped = isAbort(e) || own.signal.aborted;
      const why = stopped ? 'Stopped.' : aiErrorMessage(e);
      setState(text ? { status: 'stopped', text, note: `${why} This may be incomplete.` } : { status: 'failed', text: '', note: why });
    }
  }, [workspace, node.id]);

  // Once, when it opens. The workspace can change underneath (folder sync) without starting again.
  const ready = ai.ready;
  useEffect(() => {
    if (ready) void run();
    return () => {
      controller.current?.abort();
      controller.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready]);

  const parts = useMemo(() => (state.status === 'writing' ? [] : diffSentences(before, state.text)), [before, state]);
  const title = `Draft a description of “${node.name}”`;

  if (!ai.ready) {
    return (
      <Modal show onClose={onClose} size="md" icon={<Sparkles />} title={title}>
        <EmptyState compact icon={<Settings />} title="Set up AI" message={`${ai.issue} Drafts use your own Google Gemini or OpenRouter key, stored only in this browser.`}>
          <Button
            onClick={() => {
              onClose();
              setSettingsSection('ai');
              setIsSettingsOpen(true);
            }}
          >
            Open settings
          </Button>
        </EmptyState>
      </Modal>
    );
  }

  const writing = state.status === 'writing';
  const use = () => {
    updateNode(node.id, (n) => ({ ...n, description: state.text }));
    onClose();
  };

  return (
    <Modal
      show
      onClose={onClose}
      size="2xl"
      icon={<Sparkles />}
      title={title}
      description="Written from names, URL templates and field types. Values aren't sent."
      dismissible={!writing}
      footer={
        writing ? (
          <>
            <Button variant="secondary" onClick={onClose}>
              Cancel
            </Button>
            <Button variant="secondary" onClick={() => controller.current?.abort()}>
              Stop
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={onClose}>
              {before ? 'Keep current' : 'Discard'}
            </Button>
            <Button variant="secondary" onClick={() => void run()}>
              Draft again
            </Button>
            {state.text && (
              <Button onClick={use}>
                {state.status === 'stopped' ? 'Use it anyway' : 'Use this'}
              </Button>
            )}
          </>
        )
      }
    >
      <div className="flex flex-col gap-3">
        <p role="status" className={state.note ? 'text-body text-warning-text' : 'sr-only'}>
          {state.note ?? (writing ? 'Writing the draft' : 'The draft is ready')}
        </p>
        {writing &&
          (state.text ? (
            <StreamingCode code={state.text} writing aria-label="Draft" className="max-h-80 min-h-32 rounded-lg border border-border bg-background whitespace-pre-wrap" />
          ) : (
            <p className="flex min-h-32 items-center justify-center rounded-lg border border-border text-body text-muted-foreground">Waiting for the model…</p>
          ))}
        {!writing && state.text && (
          <div role="region" aria-label={before ? 'Changes to the description' : 'Draft'} tabIndex={0} className="focus-ring max-h-96 overflow-auto rounded-lg border border-border bg-background p-3 font-mono text-xs leading-5 whitespace-pre-wrap wrap-anywhere text-foreground">
            {parts.map((p, i) =>
              p.added && before ? (
                <ins key={i} className="rounded-xs bg-success/15 text-success-text no-underline">
                  {p.value}
                </ins>
              ) : p.removed ? (
                <del key={i} className="rounded-xs bg-destructive/15 text-destructive-text">
                  {p.value}
                </del>
              ) : (
                <span key={i}>{p.value}</span>
              )
            )}
          </div>
        )}
        {prompt && (
          <details className="text-xs text-muted-foreground">
            <summary className="focus-ring w-fit cursor-pointer rounded-sm py-1 hover:text-foreground">What the model was given</summary>
            <pre className="mt-2 max-h-52 overflow-auto rounded-lg border border-border bg-muted/40 p-3 font-mono leading-5 whitespace-pre-wrap text-foreground">{prompt}</pre>
          </details>
        )}
      </div>
    </Modal>
  );
};
