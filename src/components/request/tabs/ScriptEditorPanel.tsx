import React, { Suspense, lazy, useState } from 'react';
import { CodeEditor } from '../../ui/CodeEditor';
import { Button } from '../../ui/Button';
import { Sparkles, ChevronDown } from '../../icons';
const AiScriptGeneratorModal = lazy(() => import('../../modals/AiScriptGeneratorModal').then((m) => ({ default: m.AiScriptGeneratorModal })));
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '../../ui/DropdownMenu';
import { TestResult } from '../../../types';
import { StreamingCode } from '../../ui/StreamingCode';
import type { AiDraft } from '../../../ai/useAiDraft';

interface ScriptEditorPanelProps {
  script: string;
  onScriptChange: (script: string) => void;
  type: 'pre-request' | 'test';
  /** Results of the last run, shown under the test editor. */
  testResults?: TestResult[];
  /** Tests the AI model is writing, shown under the script until they're complete. */
  draft?: ScriptDraft;
}

export interface ScriptDraft extends AiDraft {
  onStop: () => void;
  onAdd: () => void;
  onDiscard: () => void;
}

const PRE_REQUEST_SNIPPETS: { label: string; code: string }[] = [
  { label: 'Set a variable', code: `pm.variables.set("requestId", crypto.randomUUID());` },
  { label: 'Add a header', code: `pm.request.headers.upsert({ key: "X-Request-Id", value: pm.variables.get("requestId") || crypto.randomUUID() });` },
  { label: 'Timestamp variable', code: `pm.variables.set("now", new Date().toISOString());` },
  { label: 'Basic auth header from variables', code: `const user = pm.variables.get("username");\nconst pass = pm.variables.get("password");\npm.request.headers.upsert({ key: "Authorization", value: "Basic " + btoa(user + ":" + pass) });` },
  { label: 'Log the request', code: `console.log(pm.request.method, pm.request.url, pm.request.headers.toObject());` },
];

const TEST_SNIPPETS: { label: string; code: string }[] = [
  { label: 'Status code is 200', code: `pm.test("Status code is 200", () => {\n  pm.response.to.have.status(200);\n});` },
  { label: 'Response time below 500ms', code: `pm.test("Response time is below 500ms", () => {\n  pm.expect(pm.response.responseTime).to.be.below(500);\n});` },
  { label: 'Content-Type is JSON', code: `pm.test("Content-Type is JSON", () => {\n  pm.expect(pm.response.headers.get("Content-Type")).to.include("application/json");\n});` },
  { label: 'Body has property', code: `pm.test("Body has an id", () => {\n  const body = pm.response.json();\n  pm.expect(body).to.have.property("id");\n});` },
  { label: 'Property equals value', code: `pm.test("Name is correct", () => {\n  pm.expect(pm.response.json().name).to.eql("Leanne Graham");\n});` },
  { label: 'Body contains text', code: `pm.test("Body contains text", () => {\n  pm.expect(pm.response.text()).to.include("success");\n});` },
  { label: 'Array is not empty', code: `pm.test("Items are returned", () => {\n  pm.expect(pm.response.json().items).to.be.an("array").that.is.not.empty;\n});` },
];

const DOCS: Record<ScriptEditorPanelProps['type'], React.ReactNode> = {
  'pre-request': (
    <>
      Runs before every send. Use <code className="font-mono text-foreground">pm.variables.set()</code> and{' '}
      <code className="font-mono text-foreground">pm.request.headers.upsert()</code>; changes apply to that send only.
    </>
  ),
  test: (
    <>
      Runs after the response arrives. Write checks with <code className="font-mono text-foreground">pm.test()</code> and{' '}
      <code className="font-mono text-foreground">pm.expect()</code>.
    </>
  ),
};

export const ScriptEditorPanel: React.FC<ScriptEditorPanelProps> = ({ script, onScriptChange, type, testResults, draft }) => {
  const [isAiModalOpen, setIsAiModalOpen] = useState(false);
  const snippets = type === 'test' ? TEST_SNIPPETS : PRE_REQUEST_SNIPPETS;

  const append = (code: string) => onScriptChange(script.trim() ? `${script.replace(/\s+$/, '')}\n\n${code}\n` : `${code}\n`);

  const passed = testResults?.filter((r) => r.passed).length ?? 0;
  const failed = (testResults?.length ?? 0) - passed;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-10 shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3 py-1.5">
        <p className="min-w-0 flex-1 text-xs text-muted-foreground">{DOCS[type]}</p>
        <div className="flex items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="xs">
                Snippets <ChevronDown />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="w-60">
              <DropdownMenuLabel>Insert snippet</DropdownMenuLabel>
              {snippets.map((s) => (
                <DropdownMenuItem key={s.label} onClick={() => append(s.code)}>
                  {s.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
          <Button variant="ghost" size="xs" onClick={() => setIsAiModalOpen(true)}>
            <Sparkles /> Generate
          </Button>
        </div>
      </div>
      <div className="min-h-0 flex-1">
        <CodeEditor
          value={script}
          onChange={onScriptChange}
          language="javascript"
          aria-label={type === 'test' ? 'Test script' : 'Pre-request script'}
          placeholder={type === 'test' ? '// e.g. pm.test("Status is 200", () => pm.response.to.have.status(200));' : '// e.g. pm.variables.set("timestamp", Date.now());'}
        />
      </div>
      {draft && (
        <section aria-label="AI draft" className="flex max-h-[60%] min-h-0 shrink-0 flex-col border-t border-border bg-muted/30">
          <div className="flex shrink-0 flex-wrap items-center gap-2 px-3 py-1.5">
            <p role="status" className="flex min-w-0 flex-1 items-center gap-1.5 text-xs text-muted-foreground">
              <Sparkles className={`h-3.5 w-3.5 shrink-0 text-primary ${draft.status === 'writing' ? 'animate-pulse motion-reduce:animate-none' : ''}`} />
              {draft.status === 'stopped' ? draft.note : draft.code ? 'Writing tests…' : 'Waiting for the model…'}
            </p>
            {draft.status === 'writing' ? (
              <Button variant="secondary" size="xs" onClick={draft.onStop}>
                Stop
              </Button>
            ) : (
              <>
                <Button variant="ghost" size="xs" onClick={draft.onDiscard}>
                  Discard
                </Button>
                <Button variant="secondary" size="xs" onClick={draft.onAdd}>
                  Add anyway
                </Button>
              </>
            )}
          </div>
          {draft.code && <StreamingCode code={draft.code} writing={draft.status === 'writing'} language="javascript" aria-label="Tests being written" className="min-h-0 flex-1 pt-1" />}
        </section>
      )}
      {type === 'test' && testResults && testResults.length > 0 && (
        <div className="shrink-0 border-t border-border px-3 py-1.5 text-xs">
          <span className="text-muted-foreground">Last run: </span>
          <span className="text-success-text">{passed} passed</span>
          {failed > 0 && <span className="text-destructive-text"> · {failed} failed</span>}
          <span className="text-muted-foreground"> · details in the response's Tests tab</span>
        </div>
      )}
      {isAiModalOpen && (
        <Suspense fallback={null}>
          <AiScriptGeneratorModal show onClose={() => setIsAiModalOpen(false)} onGenerate={append} type={type} />
        </Suspense>
      )}
    </div>
  );
};
