import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Check, Copy } from './icons';
import { Field, FieldDescription, FieldLabel } from './shadcn/field';
import { Button } from './ui/Button';
import { Input } from './ui/Input';
import { SegmentedControl } from './ui/SegmentedControl';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from './ui/Select';
import { Switch } from './ui/Switch';
import { useFolderSync } from '../context/FolderSyncContext';
import { useToast } from '../context/ToastContext';
import { useWorkspace } from '../context/WorkspaceContext';
import { MCP_EDITORS, mcpConfig, secretVariableNames, shellName, type McpEditor } from '../utils/mcpConfig';

type SectionComponent = React.FC<{ title: string; description?: React.ReactNode; children: React.ReactNode }>;

const NONE = 'none';

/** Settings › Agent: config that lets an AI editor use this workspace through `smartreq mcp`. */
export const McpSettingsPanel: React.FC<{ Section: SectionComponent }> = ({ Section }) => {
  const id = useId();
  const { globals, collections, environments, activeEnvironmentId } = useWorkspace();
  const { folderName } = useFolderSync();
  const { addToast } = useToast();
  const [editor, setEditor] = useState<McpEditor>('claude');
  const [environmentId, setEnvironmentId] = useState(activeEnvironmentId ?? '');
  const [folder, setFolder] = useState(folderName ? `./${folderName}` : './api');
  const [allowWrites, setAllowWrites] = useState(false);
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);

  const environment = environments.find((e) => e.id === environmentId);
  const secretNames = useMemo(() => secretVariableNames(globals, collections, environment), [globals, collections, environment]);
  const config = mcpConfig({ editor, folder, environment: environment?.name, secretNames, allowWrites });
  const { file, next } = MCP_EDITORS[editor];

  const copy = () =>
    navigator.clipboard.writeText(config).then(
      () => {
        setCopied(true);
        clearTimeout(timer.current);
        timer.current = setTimeout(() => setCopied(false), 1500);
        addToast('Editor config copied', 'success');
      },
      () => addToast('Could not copy to the clipboard', 'error')
    );

  return (
    <Section
      title="Connect to an AI editor"
      description="Let Claude Code, Cursor or VS Code find, send and test the requests in this workspace. It runs on your computer, and secret values are removed from what the assistant sees."
    >
      <div className="flex flex-col gap-4">
        <SegmentedControl aria-label="Editor" value={editor} onChange={(v) => setEditor(v as McpEditor)} options={Object.entries(MCP_EDITORS).map(([value, { label }]) => ({ value, label }))} className="self-start" />

        <div className="grid gap-3 sm:grid-cols-2">
          <Field className="gap-1">
            <FieldLabel htmlFor={`${id}-folder`} className="text-xs">
              Workspace folder
            </FieldLabel>
            <Input id={`${id}-folder`} value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="./api" spellCheck={false} autoComplete="off" className="font-mono" />
          </Field>
          <Field className="gap-1">
            <FieldLabel htmlFor={`${id}-environment`} className="text-xs">
              Environment
            </FieldLabel>
            <Select value={environment?.id ?? NONE} onValueChange={(v) => setEnvironmentId(v === NONE ? '' : v)}>
              <SelectTrigger id={`${id}-environment`} className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>No environment</SelectItem>
                {environments.map((e) => (
                  <SelectItem key={e.id} value={e.id}>
                    {e.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
        </div>
        {!folderName && <p className="text-xs leading-relaxed text-muted-foreground">The editor reads the workspace from a folder. To make one, open Collections and choose Save to a folder (Git).</p>}

        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <label htmlFor={`${id}-writes`} className="text-body text-foreground">
              Allow requests that change data
            </label>
            <p id={`${id}-writes-about`} className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
              Off means GET, HEAD and OPTIONS only. On adds POST, PUT, PATCH and DELETE.
            </p>
          </div>
          <Switch id={`${id}-writes`} checked={allowWrites} onCheckedChange={setAllowWrites} aria-describedby={`${id}-writes-about`} />
        </div>
        {allowWrites && (
          <div role="status" className="flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning-bg px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning-text" aria-hidden="true" />
            <span>
              {environment?.protected
                ? `${environment.name} is protected, so changes are still refused there. Add --allow-protected to the config yourself if you want them.`
                : 'A response can contain text that misleads an assistant. Use an environment where a wrong change does no harm.'}
            </span>
          </div>
        )}

        <div className="overflow-hidden rounded-lg border border-border">
          <div className="flex items-center justify-between gap-2 border-b border-border bg-muted/40 py-1.5 pl-3 pr-1.5">
            <code className="min-w-0 truncate font-mono text-xs text-foreground">{file}</code>
            <Button size="xs" variant="secondary" className="shrink-0" onClick={copy}>
              {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
          <pre tabIndex={0} role="region" aria-label={`${file} for ${MCP_EDITORS[editor].label}`} data-testid="mcp-config" className="focus-ring whitespace-pre-wrap break-words bg-background p-3 font-mono text-xs leading-relaxed text-foreground">
            {config}
          </pre>
        </div>
        <p className="text-xs leading-relaxed text-muted-foreground">{next}</p>

        {secretNames.length > 0 && (
          <div className="flex flex-col gap-1.5" data-testid="mcp-secrets">
            <p className="text-xs leading-relaxed text-muted-foreground">
              Set {secretNames.length === 1 ? 'this' : 'these'} where the editor starts, for example in your shell profile. The config never holds the values. Skip any that are saved in the folder's .secret.json files.
            </p>
            <ul className="flex flex-wrap gap-1.5" aria-label="Secrets to set">
              {secretNames.map((n) => (
                <li key={n} className="max-w-full truncate rounded-md border border-border bg-muted/40 px-2 py-0.5 font-mono text-xs text-foreground" title={shellName(n)}>
                  {shellName(n)}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </Section>
  );
};
