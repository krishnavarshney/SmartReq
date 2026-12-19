import React, { useMemo, useState } from 'react';
import { Check, CheckCircle2, Copy, FileJson, Layers, ShieldAlert } from 'lucide-react';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { SegmentedControl } from '../ui/SegmentedControl';
import { AlertTriangle } from '../icons';
import {
  formatPostmanReviewReport,
  GlobalConflictPolicy,
  PostmanBundleResult,
  PostmanFileKind,
  PostmanImportWarning,
  PostmanWarningCategory,
  WARNING_CATEGORY_LABEL,
} from '../../utils/postman';

export const KEEP_ACTIVE_ENV = '__keep_current__';

const FILE_KIND_LABEL: Record<PostmanFileKind, string> = {
  collection: 'Collection',
  environment: 'Environment',
  globals: 'Globals',
};

const WARNING_ORDER: PostmanWarningCategory[] = [
  'unresolved-variable',
  'auth',
  'script-api',
  'script-inheritance',
  'form-file',
  'general',
];

const WARNING_TONE: Record<PostmanWarningCategory, 'warning' | 'info' | 'neutral'> = {
  'unresolved-variable': 'warning',
  auth: 'warning',
  'script-api': 'warning',
  'script-inheritance': 'info',
  'form-file': 'warning',
  general: 'neutral',
};

interface PostmanReviewStepProps {
  bundle: PostmanBundleResult;
  activeEnvironmentChoice: string;
  onActiveEnvironmentChoiceChange: (value: string) => void;
  globalConflictPolicy: GlobalConflictPolicy;
  onGlobalConflictPolicyChange: (policy: GlobalConflictPolicy) => void;
  duplicateGlobalCount: number;
}

export const PostmanReviewStep: React.FC<PostmanReviewStepProps> = ({
  bundle,
  activeEnvironmentChoice,
  onActiveEnvironmentChoiceChange,
  globalConflictPolicy,
  onGlobalConflictPolicyChange,
  duplicateGlobalCount,
}) => {
  const [copied, setCopied] = useState(false);

  const groupedWarnings = useMemo(() => {
    const map = new Map<PostmanWarningCategory, PostmanImportWarning[]>();
    for (const warning of bundle.warnings) {
      const list = map.get(warning.category) ?? [];
      list.push(warning);
      map.set(warning.category, list);
    }
    return WARNING_ORDER.filter((cat) => (map.get(cat)?.length ?? 0) > 0).map((cat) => ({
      category: cat,
      label: WARNING_CATEGORY_LABEL[cat],
      items: map.get(cat)!,
    }));
  }, [bundle.warnings]);

  const handleCopyReport = async () => {
    const report = formatPostmanReviewReport(bundle);
    try {
      await navigator.clipboard.writeText(report);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      /* clipboard may be blocked in insecure contexts */
    }
  };

  const statItems = [
    { label: 'Requests', value: bundle.stats.requests },
    { label: 'Scripts', value: bundle.stats.scripts },
    { label: 'Examples', value: bundle.stats.examples },
    { label: 'Environments', value: bundle.stats.environments },
    { label: 'Globals', value: bundle.stats.globals },
  ];

  return (
    <div className="flex flex-col gap-4" data-testid="postman-review-step">
      {/* Classified bundle files */}
      <div className="flex flex-col gap-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-muted-foreground">
            Classified files ({bundle.files.length})
          </span>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {bundle.files.map((file, idx) => (
            <div
              key={`${file.name}-${idx}`}
              className="inline-flex max-w-full items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-1 text-xs"
            >
              <FileJson className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              <span className="max-w-[200px] truncate font-medium text-foreground" title={file.name}>
                {file.name}
              </span>
              <Badge tone="primary">{FILE_KIND_LABEL[file.kind]}</Badge>
            </div>
          ))}
        </div>
      </div>

      {/* Summary counts */}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {statItems.map((item) => (
          <div
            key={item.label}
            className="flex flex-col rounded-lg border border-border bg-card px-3 py-2"
          >
            <span className="text-xs text-muted-foreground">{item.label}</span>
            <span className="mt-0.5 text-lg font-semibold tabular-nums text-foreground">
              {item.value}
            </span>
          </div>
        ))}
      </div>

      {/* Workspace options: active environment & global conflict policy */}
      {(bundle.environments.length > 0 || bundle.globals.length > 0) && (
        <div className="flex flex-col gap-3 rounded-lg border border-border bg-muted/30 p-3">
          {bundle.environments.length > 0 && (
            <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <label htmlFor="postman-active-env" className="text-xs font-medium text-foreground">
                  Active environment after import
                </label>
                <p className="text-xs text-muted-foreground">
                  Activate one of the imported environments immediately or keep your current selection.
                </p>
              </div>
              <div className="w-full shrink-0 sm:w-56">
                <Select value={activeEnvironmentChoice} onValueChange={onActiveEnvironmentChoiceChange}>
                  <SelectTrigger id="postman-active-env" aria-label="Active environment after import" className="w-full">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={KEEP_ACTIVE_ENV}>Keep current active</SelectItem>
                    {bundle.environments.map((env) => (
                      <SelectItem key={env.id} value={env.id}>
                        {env.name} ({env.variables.length} var{env.variables.length === 1 ? '' : 's'})
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </div>
          )}

          {bundle.globals.length > 0 && (
            <div className="flex flex-col gap-1.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="min-w-0">
                <span className="text-xs font-medium text-foreground">Duplicate global keys</span>
                <p className="text-xs text-muted-foreground">
                  {duplicateGlobalCount > 0
                    ? `${duplicateGlobalCount} imported key${duplicateGlobalCount === 1 ? ' already exists' : 's already exist'} in workspace globals.`
                    : 'Choose how to handle any global keys that already exist in this workspace.'}
                </p>
              </div>
              <SegmentedControl
                size="sm"
                aria-label="Global variable conflict policy"
                value={globalConflictPolicy}
                onChange={(v) => onGlobalConflictPolicyChange(v as GlobalConflictPolicy)}
                options={[
                  { value: 'keep', label: 'Keep existing' },
                  { value: 'overwrite', label: 'Overwrite' },
                ]}
              />
            </div>
          )}
        </div>
      )}

      {/* Unresolved variables quick summary */}
      {bundle.unresolvedVariables.length > 0 && (
        <div className="flex flex-col gap-2 rounded-lg border border-warning/30 bg-warning-bg/50 px-3 py-2.5">
          <div className="flex items-center gap-2 text-xs font-medium text-warning-text">
            <Layers className="h-3.5 w-3.5 shrink-0" />
            <span>
              Unresolved placeholders ({bundle.unresolvedVariables.length}) — not defined in bundled variables
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {bundle.unresolvedVariables.map((name) => (
              <code
                key={name}
                className="rounded border border-warning/30 bg-card px-1.5 py-0.5 font-mono text-[11px] text-foreground"
              >
                {`{{${name}}}`}
              </code>
            ))}
          </div>
        </div>
      )}

      {/* Compatibility report / grouped warnings */}
      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-xs font-medium text-foreground">Compatibility report</span>
            <Badge tone={bundle.warnings.length > 0 ? 'warning' : 'success'}>
              {bundle.warnings.length} warning{bundle.warnings.length === 1 ? '' : 's'}
            </Badge>
          </div>
          <Button size="sm" variant="ghost" onClick={handleCopyReport} className="h-7 gap-1.5 px-2 text-xs">
            {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
            {copied ? 'Copied' : 'Copy report'}
          </Button>
        </div>

        {groupedWarnings.length === 0 ? (
          <div className="flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-3 text-xs text-muted-foreground">
            <CheckCircle2 className="h-4 w-4 shrink-0 text-success" />
            <span>No compatibility issues detected. All auth, scripts, variables, and examples mapped cleanly.</span>
          </div>
        ) : (
          <div className="flex max-h-60 flex-col gap-2 overflow-y-auto rounded-lg border border-border bg-muted/20 p-2.5">
            {groupedWarnings.map((group) => (
              <div key={group.category} className="rounded-md border border-border bg-card p-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                    {group.category === 'auth' ? (
                      <ShieldAlert className="h-3.5 w-3.5 shrink-0 text-warning-text" />
                    ) : (
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning-text" />
                    )}
                    <span>{group.label}</span>
                  </div>
                  <Badge tone={WARNING_TONE[group.category]}>{group.items.length}</Badge>
                </div>
                <ul className="mt-2 flex flex-col gap-1.5 text-xs text-muted-foreground">
                  {group.items.map((item, idx) => (
                    <li key={`${group.category}-${idx}`} className="flex flex-col gap-0.5 border-l-2 border-border pl-2">
                      <span className="font-mono text-[11px] text-foreground/80">{item.scope}</span>
                      <span className="leading-snug">{item.message}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
