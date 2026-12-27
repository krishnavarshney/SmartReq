import React, { useState } from 'react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Textarea } from '../ui/Textarea';
import { Sparkles, Settings } from '../icons';
import { useToast } from '../../context/ToastContext';
import { useAiConfig } from '../../ai/useAiConfig';
import { useAiDraft } from '../../ai/useAiDraft';
import { StreamingCode } from '../ui/StreamingCode';
import { useApp } from '../../context/AppContext';
import { EmptyState } from '../ui/EmptyState';
import { MOD_KEY } from '../Header';

interface AiScriptGeneratorModalProps {
  show: boolean;
  onClose: () => void;
  onGenerate: (script: string) => void;
  type: 'pre-request' | 'test';
}

const getSystemInstruction = (type: 'pre-request' | 'test') => {
  if (type === 'pre-request') {
    return `You write pre-request scripts for a browser-based API client. The script is plain synchronous JavaScript (no imports, no require, no await) with a 'pm' object:
- pm.variables.get(name) / pm.variables.set(name, value): variables used as {{name}} in the request (pm.environment and pm.globals are aliases). Changes apply to this send only.
- pm.request.url (read/write string), pm.request.method (read/write)
- pm.request.headers.upsert({ key, value }), .add({ key, value }), .remove(key), .get(key)
- pm.request.body.raw (read-only string)
- Standard browser globals are available: crypto.randomUUID(), crypto.getRandomValues, btoa, atob, Date, Math, JSON, console.
There is no CryptoJS and no network access.
Respond ONLY with raw JavaScript. No markdown fences, no explanations.`;
  }
  return `You write test scripts for a browser-based API client. The script is plain synchronous JavaScript with a 'pm' object:
- pm.response.json(), pm.response.text(), pm.response.code (number), pm.response.responseTime (ms), pm.response.headers.get(name)
- pm.test("name", () => { ... }) groups assertions.
- pm.expect(value) supports chai-style: .to.equal(), .to.eql(), .to.be.a('string'|'number'|'array'|'object'|'boolean'), .to.have.property(name[, value]), .to.include(), .to.have.lengthOf(n), .to.be.above(n)/.below(n), .to.be.oneOf([...]), .to.match(/re/), .to.exist, .to.be.true/.false/.null/.empty, and .not.
- pm.response.to.have.status(200), pm.response.to.have.header("Content-Type")
- pm.variables.get(name)
Respond ONLY with raw JavaScript. No markdown fences, no explanations.`;
};

const EXAMPLES: Record<'pre-request' | 'test', string[]> = {
  'pre-request': ['Add an X-Request-Id header with a random UUID', 'Set a "timestamp" variable to the current Unix time', 'Sign the body with an HMAC header from the "secret" variable'],
  test: ['Status is 200 and the body has an id', 'Response time is under 500ms', 'Every item in "posts" has a numeric id and a title'],
};

export const AiScriptGeneratorModal: React.FC<AiScriptGeneratorModalProps> = ({ show, onClose, onGenerate, type }) => {
  const [prompt, setPrompt] = useState('');
  const [error, setError] = useState<string | null>(null);
  const { draft, run, stop, discard } = useAiDraft();
  const writing = draft?.status === 'writing';
  const { addToast } = useToast();
  const ai = useAiConfig();
  const { setIsSettingsOpen, setSettingsSection } = useApp();

  const add = (script: string) => {
    onGenerate(script);
    addToast('Script added', 'success');
    onClose();
  };

  const handleGenerate = () => {
    if (!ai.ready || !prompt.trim() || writing) return;
    setError(null);
    void run({ prompt, system: getSystemInstruction(type) }, add, setError);
  };

  const close = () => {
    discard();
    onClose();
  };

  const title = type === 'test' ? 'Generate tests' : 'Generate pre-request script';

  if (!ai.ready) {
    return (
      <Modal show={show} onClose={onClose} size="md" icon={<Sparkles />} title={title}>
        <EmptyState
          compact
          icon={<Settings />}
          title="Set up AI"
          message={`${ai.issue} Generation uses your own Google Gemini or OpenRouter key, stored only in this browser.`}
        >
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

  return (
    <Modal
      show={show}
      onClose={close}
      size="lg"
      icon={<Sparkles />}
      title={title}
      description="Describe what the script should do. The result is appended to the editor so you can review it."
      dismissible={!writing}
      footer={
        <>
          <Button variant="secondary" onClick={close}>
            Cancel
          </Button>
          {writing ? (
            <Button variant="secondary" onClick={stop}>
              Stop
            </Button>
          ) : (
            <>
              {draft && (
                <Button variant="secondary" onClick={() => add(draft.code)}>
                  Add anyway
                </Button>
              )}
              <Button onClick={handleGenerate} disabled={!prompt.trim()}>
                <Sparkles className="h-3.5 w-3.5" />
                {draft ? 'Try again' : 'Generate'}
              </Button>
            </>
          )}
        </>
      }
    >
      <div className="space-y-3">
        <Textarea
          autoFocus
          value={prompt}
          readOnly={writing}
          onChange={(e) => setPrompt(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
              e.preventDefault();
              handleGenerate();
            }
          }}
          placeholder={EXAMPLES[type][0]}
          aria-label="Describe the script"
          className="min-h-[96px]"
        />
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-xs text-muted-foreground">Try:</span>
          {EXAMPLES[type].map((ex) => (
            <button
              key={ex}
              type="button"
              onClick={() => setPrompt(ex)}
              disabled={writing}
              className="rounded-md border border-border px-2 py-0.5 text-xs text-muted-foreground hover:bg-accent hover:text-foreground focus-ring disabled:pointer-events-none disabled:opacity-50"
            >
              {ex}
            </button>
          ))}
        </div>
        <p className="text-meta text-muted-foreground">{MOD_KEY} Enter to generate</p>
        {draft && (
          <div className="overflow-hidden rounded-md border border-border">
            <p role="status" className="border-b border-border bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
              {writing ? (draft.code ? 'Writing the script…' : 'Waiting for the model…') : draft.note}
            </p>
            {draft.code && <StreamingCode code={draft.code} writing={writing} language="javascript" aria-label="Script being written" className="max-h-64" />}
          </div>
        )}
        {error && (
          <p role="alert" className="rounded-md bg-destructive-bg px-3 py-2 text-xs text-destructive-text">
            {error}
          </p>
        )}
      </div>
    </Modal>
  );
};
