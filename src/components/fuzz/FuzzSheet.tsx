import React, { useEffect, useMemo, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { ChevronDown, FlaskConical, ShieldAlert, Square } from 'lucide-react';
import { buildFinalRequest } from '../../api';
import { getAgentSettings, sendRequest } from '../../agent/client';
import { fuzzRequest, DEFAULT_MAX_CASES } from '../../engine/fuzz/run';
import { toRequest } from '../../engine/fuzz/apply';
import { MAX_SEED, requestKeys } from '../../engine/fuzz/id';
import { isRead } from '../../engine/fuzz/safety';
import { nameOf, saveFinding } from '../../engine/fuzz/save';
import type { Finding, RequestReport } from '../../engine/fuzz/types';
import type { ApiRequest, RequestItem } from '../../types';
import { ensureVaultFor, redactVault, vaultVariables } from '../../storage/vault';
import { ancestorsOf, applyScope, layerVariables, scopeOf } from '../../utils/collection';
import { findOperation } from '../../utils/contract';
import { hostOf } from '../../utils/protectedEnv';
import { useApp } from '../../context/AppContext';
import { useTabs } from '../../context/TabsContext';
import { useToast } from '../../context/ToastContext';
import { useWorkspace } from '../../context/WorkspaceContext';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '../shadcn/sheet';
import { Progress } from '../shadcn/progress';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Switch } from '../ui/Switch';
import { FindingList } from './FindingList';

const MAX_CASES = 1000;

interface Row {
  finding: Finding;
  /** Built from the saved request, so variables and vault names stay in place. */
  request: ApiRequest;
}
interface Result {
  report: RequestReport;
  rows: Row[];
  seed: number;
}

/** The last run of each request, so opening a finding doesn't lose the rest. Kept until the page reloads. */
const lastResults = new Map<string, Result>();

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const Setting: React.FC<{ label: string; hint?: React.ReactNode; htmlFor?: string; children: React.ReactNode }> = ({ label, hint, htmlFor, children }) => (
  <div className="flex items-start justify-between gap-4 py-3">
    <div className="min-w-0">
      <label htmlFor={htmlFor} className="text-body font-medium text-foreground">
        {label}
      </label>
      {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
    </div>
    <div className="shrink-0">{children}</div>
  </div>
);

export interface FuzzSheetProps {
  item: RequestItem;
  onClose: () => void;
  /** Called after a finding was opened in a tab. */
  onOpened: () => void;
}

export const FuzzSheet: React.FC<FuzzSheetProps> = ({ item, onClose, onOpened }) => {
  const { workspace, setWorkspace, globals, environments, activeEnvironmentId, collections } = useWorkspace();
  const { setMode, openSettings } = useApp();
  const { addTab } = useTabs();
  const { addToast } = useToast();

  const [cases, setCases] = useState(String(DEFAULT_MAX_CASES));
  const [seed, setSeed] = useState('');
  const [includeWrites, setIncludeWrites] = useState(false);
  const [allowProtected, setAllowProtected] = useState(false);
  const [result, setResult] = useState<Result | undefined>(() => lastResults.get(item.id));
  const [progress, setProgress] = useState<{ done: number; total: number; findings: number } | null>(null);
  const [saved, setSaved] = useState<ReadonlySet<string>>(new Set());
  const controller = useRef<AbortController | null>(null);
  // Closing the panel stops the run: nothing should keep sending with no way to see it.
  useEffect(() => () => controller.current?.abort(), []);

  const environment = environments.find((e) => e.id === activeEnvironmentId) ?? null;
  const scope = useMemo(() => scopeOf(collections, item.id), [collections, item.id]);
  const scoped = (real: boolean) => ({
    request: applyScope(item.request, scope),
    variables: [...layerVariables(globals, scope, environment?.variables ?? []), ...vaultVariables(real)],
  });
  const specs = useMemo(() => {
    const own = ancestorsOf(collections, item.id)[0];
    return [own, ...collections.filter((c) => c !== own)].flatMap((c) => (c?.type === 'collection' && c.openapi ? [c.openapi.spec] : []));
  }, [collections, item.id]);
  const preview = (() => {
    const { request, variables } = scoped(false);
    return buildFinalRequest(request, {}, variables, { runScripts: false });
  })();
  const host = hostOf(preview.url);
  const described = specs.some((s) => findOperation(s, preview.method, preview.url));

  const writes = !isRead(item.request.method);
  const protectedEnv = !!environment?.protected;
  const casesNumber = Number(cases);
  const seedNumber = seed.trim() === '' ? undefined : Number(seed);
  const casesError = Number.isInteger(casesNumber) && casesNumber >= 1 && casesNumber <= MAX_CASES ? null : `Enter a whole number from 1 to ${MAX_CASES}.`;
  const seedError = seedNumber === undefined || (/^\d+$/.test(seed.trim()) && seedNumber <= MAX_SEED) ? null : `Enter a whole number up to ${MAX_SEED}, or leave it empty.`;
  const never = writes && protectedEnv;
  const blocked = never || (writes && !includeWrites) || (protectedEnv && !allowProtected) || !!casesError || !!seedError;

  const run = async () => {
    const { request, variables } = scoped(true);
    if (!ensureVaultFor(scoped(false))) return;
    const chosen = seedNumber ?? 1 + Math.floor(Math.random() * 999_999);
    const abort = new AbortController();
    controller.current = abort;
    setResult(undefined);
    setSaved(new Set());
    setProgress({ done: 0, total: casesNumber, findings: 0 });
    try {
      const path = ancestorsOf(collections, item.id).map((n) => n.name);
      const report = await fuzzRequest(
        { key: requestKeys(collections).get(item.id) ?? 'request', path: [...path, item.name], request, variables, specs },
        {
          seed: chosen,
          maxCases: casesNumber,
          environment,
          includeWrites,
          allowProtected,
          signal: abort.signal,
          // The same way out as the Send button: through the local agent when it's on.
          call: async (final, options) => (await sendRequest(final, options)).response,
          hidesFailures: true,
          onProgress: ({ done, total, findings }) => setProgress({ done, total, findings }),
        }
      );
      // Editable requests are made from the saved one, before anything is masked.
      const rows = report.findings.map((finding): Row => ({ finding: redactVault(finding), request: toRequest(item.request, finding.request, finding.changes) }));
      const next: Result = { report: redactVault({ ...report, findings: [] }), rows, seed: chosen };
      lastResults.set(item.id, next);
      setResult(next);
    } catch (e) {
      addToast(`The run stopped unexpectedly: ${redactVault(e instanceof Error ? e.message : String(e))}`, 'error');
    } finally {
      controller.current = null;
      setProgress(null);
    }
  };

  const open = ({ finding, request }: Row) => {
    addTab(structuredClone(request), nameOf(finding, item.name), item.id);
    setMode('single');
    onOpened();
  };

  const save = ({ finding, request }: Row) => {
    const done = saveFinding(workspace, item.id, finding, structuredClone(request), uuidv4);
    if (!done) {
      addToast(`“${item.name}” is no longer in a collection, so there's nowhere to save this. Open it in a tab instead.`, 'error');
      return;
    }
    setWorkspace(done.workspace);
    setSaved((s) => new Set(s).add(finding.id + finding.type));
    addToast('Saved to “Fuzz findings”', 'success');
  };

  const openAgentSettings = () => {
    onClose();
    openSettings('agent');
  };

  const running = progress !== null;
  const report = result?.report;
  const fails = result?.rows.filter((r) => r.finding.level === 'fail') ?? [];
  const warns = result?.rows.filter((r) => r.finding.level === 'warn') ?? [];
  const agentHint = !getAgentSettings().enabled && (result?.rows.some((r) => r.finding.type === 'blocked') || (report?.outcome === 'stopped' && /blocked|CORS|browser/i.test(report.message ?? '')));
  const notes = report ? [...report.notes, ...Object.entries(report.notGenerated).map(([why, n]) => `Not tried: ${plural(n, 'value')} (${why}).`)] : [];

  return (
    <Sheet open onOpenChange={(o) => !o && onClose()}>
      <SheetContent
        className="w-full gap-0 bg-popover pt-[env(safe-area-inset-top,0px)] text-popover-foreground sm:max-w-xl [&>button:last-child]:touch:p-2"
        aria-busy={running}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement | null)?.focus();
        }}
      >
        <header className="border-b border-border px-5 pt-4 pb-3 pr-12">
          <SheetTitle className="flex items-center gap-2 text-title leading-6">
            <FlaskConical className="size-4 shrink-0" aria-hidden />
            <span className="truncate">Fuzz {item.name}</span>
          </SheetTitle>
          <SheetDescription className="mt-0.5 text-body">Sends variations of this request and looks for crashes, broken contracts and bad input that gets accepted.</SheetDescription>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4">
          {running ? (
            <div className="space-y-3 py-2">
              <Progress value={progress.total ? (progress.done / progress.total) * 100 : 0} aria-label="Fuzzing" />
              <p className="text-body text-muted-foreground tabular-nums">
                {progress.done === 0 ? 'Checking that the saved request works…' : `${progress.done} of ${plural(progress.total, 'case')}, ${progress.findings} with something to report`}
              </p>
            </div>
          ) : report && result ? (
            <div className="space-y-5">
              <div role="status">
                <p className="text-title font-semibold text-foreground">
                  {report.outcome !== 'fuzzed'
                    ? report.outcome === 'skipped'
                      ? 'Not fuzzed'
                      : 'Stopped early'
                    : fails.length || warns.length
                      ? [fails.length && plural(fails.length, 'problem'), warns.length && plural(warns.length, 'warning')].filter(Boolean).join(' and ')
                      : 'Nothing found'}
                </p>
                {report.message && <p className="mt-1 text-body text-foreground break-words">{report.message}</p>}
                <p className="mt-1 text-xs text-muted-foreground tabular-nums">
                  {plural(report.cases, 'case')}, {plural(report.sent, 'request')} sent, seed {result.seed}
                </p>
              </div>
              {agentHint && (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-muted px-3 py-2.5">
                  <p className="min-w-0 flex-1 basis-56 text-body text-foreground">
                    The browser hides why a request failed when the response has no CORS headers. A crash often looks like this. Run the local agent to see the real answers.
                  </p>
                  <Button size="sm" variant="secondary" onClick={openAgentSettings}>
                    Set up the agent
                  </Button>
                </div>
              )}
              {fails.length > 0 && <FindingList title="Problems" rows={fails} saved={saved} operation={report.operation} onOpen={open} onSave={save} />}
              {warns.length > 0 && <FindingList title="Warnings" rows={warns} saved={saved} operation={report.operation} onOpen={open} onSave={save} />}
              {notes.length > 0 && (
                <details className="group border-t border-border pt-3">
                  <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded text-body font-medium text-foreground focus-ring touch:min-h-10 [&::-webkit-details-marker]:hidden">
                    <ChevronDown className="size-4 -rotate-90 text-muted-foreground transition-transform group-open:rotate-0" aria-hidden />
                    What wasn't checked
                  </summary>
                  <ul className="mt-2 space-y-1.5 pl-5.5 text-body text-muted-foreground">
                    {notes.map((n) => (
                      <li key={n}>{n}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          ) : (
            <div className="divide-y divide-border">
              <Setting label="Sends to">
                <span className="flex max-w-[min(20rem,56vw)] flex-wrap items-center justify-end gap-1.5">
                  <span className="truncate font-mono text-xs text-foreground" title={host}>
                    {host || 'No address yet'}
                  </span>
                  {environment && <Badge tone={protectedEnv ? 'error' : 'neutral'}>{protectedEnv ? `Protected: ${environment.name}` : environment.name}</Badge>}
                </span>
              </Setting>
              <Setting
                label="Spec"
                hint={described ? 'Input that the spec allows should work, and input that breaks it should be refused.' : 'No spec describes this request, so only crashes and timeouts are looked for. Add one in the collection’s settings.'}
              >
                <Badge tone={described ? 'success' : 'neutral'}>{described ? 'Found' : 'None'}</Badge>
              </Setting>
              <Setting label="Cases" htmlFor="fuzz-cases" hint={<span className={casesError ? 'text-destructive-text' : ''}>{casesError ?? 'At most this many variations, plus a few to narrow down what it finds.'}</span>}>
                <Input id="fuzz-cases" className="w-28 text-right tabular-nums" inputMode="numeric" value={cases} onChange={(e) => setCases(e.target.value)} invalid={!!casesError} />
              </Setting>
              <Setting label="Seed" htmlFor="fuzz-seed" hint={<span className={seedError ? 'text-destructive-text' : ''}>{seedError ?? 'The same seed sends the same cases again.'}</span>}>
                <Input id="fuzz-seed" className="w-28 text-right tabular-nums" inputMode="numeric" placeholder="Random" value={seed} onChange={(e) => setSeed(e.target.value)} invalid={!!seedError} />
              </Setting>
              {writes && !protectedEnv && (
                <Setting label={`Allow ${item.request.method} requests`} htmlFor="fuzz-writes" hint={`This will create junk data on ${host || 'the server'}.`}>
                  <Switch id="fuzz-writes" checked={includeWrites} onCheckedChange={setIncludeWrites} />
                </Setting>
              )}
              {!writes && protectedEnv && (
                <Setting label={`Allow reading from ${environment?.name}`} htmlFor="fuzz-protected" hint="This environment is protected. Only GET, HEAD and OPTIONS requests are sent.">
                  <Switch id="fuzz-protected" checked={allowProtected} onCheckedChange={setAllowProtected} />
                </Setting>
              )}
              {never && (
                <div className="flex gap-2.5 py-3 text-body text-foreground">
                  <ShieldAlert className="mt-0.5 size-4 shrink-0 text-destructive-text" aria-hidden />
                  <p>
                    {item.request.method} requests are never fuzzed on a protected environment. Switch to another environment first.
                  </p>
                </div>
              )}
            </div>
          )}
        </div>

        <footer className="flex justify-end gap-2 border-t border-border px-5 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom,0px))]">
          {running ? (
            <Button variant="secondary" onClick={() => controller.current?.abort()}>
              <Square className="size-3.5" /> Stop
            </Button>
          ) : result ? (
            <Button
              variant="secondary"
              onClick={() => {
                setSeed(String(result.seed));
                setResult(undefined);
              }}
            >
              Run again…
            </Button>
          ) : (
            <Button onClick={() => void run()} disabled={blocked || !host}>
              Start fuzzing
            </Button>
          )}
        </footer>
      </SheetContent>
    </Sheet>
  );
};

export default FuzzSheet;
