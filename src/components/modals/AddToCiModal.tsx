import React, { useId, useMemo, useState } from 'react';
import { GitBranch } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Checkbox } from '../ui/Checkbox';
import { Input } from '../ui/Input';
import { SegmentedControl } from '../ui/SegmentedControl';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { AlertTriangle, Check, Copy, Download } from '../icons';
import { useFolderSync } from '../../context/FolderSyncContext';
import { useToast } from '../../context/ToastContext';
import { useWorkspace } from '../../context/WorkspaceContext';
import { selectorFor } from '../../engine/ci/names';
import { CiError, parseEvery, planCi, type CiPlan, type CiProvider } from '../../engine/ci/pipeline';
import type { SelectedRequest } from '../../engine/run';
import type { RequestNode } from '../../types';
import { countRequests } from '../../utils/collection';
import { triggerDownload } from '../../utils/export';
// The app and the CLI are released together, so the file pins the CLI that matches this app.
import { version } from '../../../cli/package.json';

const NO_ENVIRONMENT = '-';
const INTERVALS = [
  ['5m', 'Every 5 minutes'],
  ['15m', 'Every 15 minutes'],
  ['30m', 'Every 30 minutes'],
  ['1h', 'Every hour'],
  ['6h', 'Every 6 hours'],
  ['1d', 'Every day'],
];

const requestsIn = (nodes: RequestNode[], path: string[], collectionId: string): SelectedRequest[] =>
  nodes.flatMap((n) => (n.type === 'request' ? [{ path: [...path, n.name], item: n, collectionId }] : requestsIn(n.children, [...path, n.name], collectionId)));

const Field: React.FC<{ label: string; htmlFor?: string; children: React.ReactNode; hint?: string }> = ({ label, htmlFor, children, hint }) => (
  <div className="space-y-1.5">
    {htmlFor ? (
      <label htmlFor={htmlFor} className="block text-xs font-medium text-foreground">
        {label}
      </label>
    ) : (
      <p className="text-xs font-medium text-foreground">{label}</p>
    )}
    {children}
    {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
  </div>
);

const CheckRow: React.FC<{ checked: boolean; onChange: (checked: boolean) => void; label: string; detail?: string }> = ({ checked, onChange, label, detail }) => {
  const id = useId();
  return (
    <div className="flex min-h-7 items-center gap-2 touch:min-h-10">
      <Checkbox id={id} checked={checked} onCheckedChange={onChange} />
      <label htmlFor={id} className="flex min-w-0 flex-1 cursor-pointer items-baseline gap-2 text-body text-foreground">
        <span className="truncate" title={label}>{label}</span>
        {detail && <span className="shrink-0 text-xs text-muted-foreground">{detail}</span>}
      </label>
    </div>
  );
};

/** Shows a GitHub Actions or GitLab CI file for this workspace. It never writes to the repository. */
export const AddToCiModal: React.FC<{ onClose: () => void }> = ({ onClose }) => {
  const { workspace, activeEnvironmentId } = useWorkspace();
  const { folderName } = useFolderSync();
  const { addToast } = useToast();
  const ids = { env: useId(), folder: useId(), every: useId() };
  const [provider, setProvider] = useState<CiProvider>('github');
  const [monitor, setMonitor] = useState(false);
  const [every, setEvery] = useState('30m');
  const [comment, setComment] = useState(false);
  const [envId, setEnvId] = useState(activeEnvironmentId ?? workspace.environments[0]?.id ?? NO_ENVIRONMENT);
  const [folder, setFolder] = useState(folderName ? `./${folderName}` : './api');
  // Everything saved runs unless it's unticked, so a new collection isn't missed.
  const [skipped, setSkipped] = useState<Set<string>>(new Set());
  const [chosenFlows, setChosenFlows] = useState<Set<string>>(new Set());
  const [copied, setCopied] = useState(false);

  const collections = useMemo(() => workspace.collections.filter((c) => countRequests(c) > 0), [workspace.collections]);
  const flows = useMemo(() => (workspace.flows ?? []).filter((f) => f.nodes.length > 0), [workspace.flows]);

  const { plan, error } = useMemo<{ plan?: CiPlan; error?: string }>(() => {
    try {
      const picked = collections.filter((c) => !skipped.has(c.id));
      return {
        plan: planCi(workspace, {
          provider,
          version,
          dir: folder.replace(/\\/g, '/'),
          env: workspace.environments.find((e) => e.id === envId) ?? null,
          selected: picked.flatMap((c) => requestsIn(c.children, [c.name], c.id)),
          selectors: picked.length === collections.length ? [] : picked.map((c) => selectorFor(workspace, [c.id])),
          flows: flows.filter((f) => chosenFlows.has(f.id)),
          monitor,
          everyMinutes: parseEvery(every),
          comment: comment && provider === 'github' && !monitor,
        }),
      };
    } catch (e) {
      if (e instanceof CiError) return { error: e.message };
      throw e;
    }
  }, [workspace, collections, flows, provider, monitor, every, comment, envId, folder, skipped, chosenFlows]);

  const toggle = (set: Set<string>, id: string, on: boolean) => {
    const next = new Set(set);
    if (on) next.add(id);
    else next.delete(id);
    return next;
  };

  const handleCopy = async () => {
    if (!plan) return;
    try {
      await navigator.clipboard.writeText(plan.content);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      addToast('Could not copy to the clipboard.', 'error');
    }
  };
  const handleDownload = () => plan && triggerDownload(new Blob([plan.content], { type: 'text/yaml' }), plan.path.split('/').pop()!);

  return (
    <Modal
      show
      onClose={onClose}
      size="5xl"
      icon={<GitBranch />}
      title="Add to CI"
      description="A pipeline file that runs this workspace with the SmartReq CLI. Save it in your repository and commit it."
      footer={
        <>
          <Button variant="secondary" onClick={handleDownload} disabled={!plan}>
            <Download className="h-3.5 w-3.5" /> Download
          </Button>
          <Button onClick={() => void handleCopy()} disabled={!plan}>
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied' : 'Copy file'}
          </Button>
        </>
      }
    >
      <div className="grid gap-5 md:grid-cols-[18rem_minmax(0,1fr)]">
        <div className="min-w-0 space-y-4">
          <Field label="CI system">
            <SegmentedControl
              aria-label="CI system"
              className="w-full [&>*]:flex-1"
              value={provider}
              onChange={(v) => setProvider(v as CiProvider)}
              options={[
                { value: 'github', label: 'GitHub Actions' },
                { value: 'gitlab', label: 'GitLab CI' },
              ]}
            />
          </Field>
          <Field label="When">
            <SegmentedControl
              aria-label="When"
              className="w-full [&>*]:flex-1"
              value={monitor ? 'monitor' : 'tests'}
              onChange={(v) => setMonitor(v === 'monitor')}
              options={[
                { value: 'tests', label: 'On every push' },
                { value: 'monitor', label: 'On a schedule' },
              ]}
            />
          </Field>
          {monitor && (
            <Field label="How often" htmlFor={ids.every} hint="Failures are sent to a chat webhook.">
              <Select value={every} onValueChange={setEvery}>
                <SelectTrigger id={ids.every} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {INTERVALS.map(([value, label]) => (
                    <SelectItem key={value} value={value}>
                      {label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
          )}
          <Field label="Environment" htmlFor={ids.env}>
            <Select value={envId} onValueChange={setEnvId}>
              <SelectTrigger id={ids.env} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_ENVIRONMENT}>No environment</SelectItem>
                {workspace.environments.map((e) => (
                  <SelectItem key={e.id} value={e.id}>
                    {e.name}
                    {e.protected ? ' (protected)' : ''}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field label="What to run">
            <div role="group" aria-label="What to run" className="max-h-44 overflow-y-auto rounded-md border border-border px-2.5 py-1">
              {collections.map((c) => (
                <CheckRow key={c.id} label={c.name} detail={`${countRequests(c)} request${countRequests(c) === 1 ? '' : 's'}`} checked={!skipped.has(c.id)} onChange={(on) => setSkipped((s) => toggle(s, c.id, !on))} />
              ))}
              {flows.map((f) => (
                <CheckRow key={f.id} label={f.name} detail="flow" checked={chosenFlows.has(f.id)} onChange={(on) => setChosenFlows((s) => toggle(s, f.id, on))} />
              ))}
              {!collections.length && !flows.length && <p className="py-1 text-xs text-muted-foreground">Save a request to a collection first.</p>}
            </div>
          </Field>
          <Field label="Workspace folder" htmlFor={ids.folder} hint="Where the SmartReq folder is in your repository.">
            <Input id={ids.folder} value={folder} onChange={(e) => setFolder(e.target.value)} spellCheck={false} className="font-mono" />
          </Field>
          {provider === 'github' && !monitor && <CheckRow label="Comment on pull requests" checked={comment} onChange={setComment} />}
        </div>

        <div className="min-w-0 space-y-4">
          {error !== undefined && (
            <p role="alert" className="whitespace-pre-line rounded-md bg-destructive-bg px-3 py-2 text-xs text-destructive-text [overflow-wrap:anywhere]">
              {error}
            </p>
          )}
          {plan && (
            <>
              <section aria-label="Secrets" className="space-y-1.5">
                <h3 className="text-xs font-medium text-foreground">
                  {plan.secrets.length ? `Add ${plan.secrets.length === 1 ? 'this' : 'these'} in ${provider === 'github' ? 'Settings › Secrets and variables › Actions' : 'Settings › CI/CD › Variables'}` : 'No secrets needed'}
                </h3>
                {plan.secrets.length > 0 && (
                  <ul className="max-h-40 divide-y divide-border overflow-y-auto rounded-md border border-border">
                    {plan.secrets.map((s) => (
                      <li key={s.name} className="flex flex-col gap-0.5 px-3 py-1.5 sm:flex-row sm:items-baseline sm:gap-3">
                        <code className="font-mono text-xs font-medium text-foreground [overflow-wrap:anywhere] sm:w-52 sm:shrink-0">{s.name}</code>
                        <span className="min-w-0 text-xs text-muted-foreground [overflow-wrap:anywhere]">
                          {s.variable ? `{{${s.variable}}} in ` : 'For '}
                          {s.usedBy.slice(0, 3).join(', ')}
                          {s.usedBy.length > 3 ? ` and ${s.usedBy.length - 3} more` : ''}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
              {(plan.notes.length > 0 || (provider === 'gitlab' && plan.cron)) && (
                <ul aria-label="Notes" className="space-y-1.5 rounded-md bg-warning-bg px-3 py-2 text-xs text-warning-text">
                  {[...(provider === 'gitlab' && plan.cron ? [`Add a schedule in GitLab under Build › Pipeline schedules with the cron "${plan.cron}".`] : []), ...plan.notes].map((note) => (
                    <li key={note} className="flex gap-2 [overflow-wrap:anywhere]">
                      <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden="true" />
                      <span className="min-w-0">{note}</span>
                    </li>
                  ))}
                </ul>
              )}
              <section aria-label="File" className="space-y-1.5">
                <h3 className="text-xs font-medium text-foreground">
                  Save as <code className="font-mono [overflow-wrap:anywhere]">{plan.path}</code>
                </h3>
                <pre tabIndex={0} aria-label="Pipeline file" className="max-h-[48vh] overflow-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-xs leading-5 text-foreground focus-ring">
                  {plan.content.split(/(?<=\n)/).map((line, i) => (
                    <span key={i} className={/^\s*#/.test(line) ? 'text-muted-foreground' : undefined}>
                      {line}
                    </span>
                  ))}
                </pre>
                <p className="text-xs text-muted-foreground">
                  {provider === 'gitlab' && `If you already have a .gitlab-ci.yml, save this as ${plan.includePath} and include it from there. `}
                  Saved snapshots and baselines aren&apos;t included here. To use them, run <code className="font-mono text-foreground">npx smartreq ci</code> in the repository.
                </p>
              </section>
            </>
          )}
        </div>
      </div>
    </Modal>
  );
};
