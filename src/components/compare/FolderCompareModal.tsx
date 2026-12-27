import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronRight, GitCompareArrows } from 'lucide-react';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { Modal } from '../ui/Modal';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { Spinner } from '../ui/Spinner';
import { useCompareApi, type ComparableSide } from '../../context/CompareContext';
import { useWorkspace } from '../../context/WorkspaceContext';
import { compareSides, isBreaking, isSafeMethod, UnsafeMethodError, type CompareRules } from '../../engine/compare';
import type { Collection, RequestItem, RequestNode } from '../../types';
import { formatDuration } from '../../utils/formatters';
import type { StatusTone } from '../../utils/http-ui';
import { askProtected } from '../../utils/protectedEnv';
import { makeRedactor } from '../../utils/redact';
import { ChangesView } from './ChangesView';
import { RulesEditor } from './RulesEditor';
import { fromValue, toValue, useEnvironmentNames } from './useEnvironmentNames';

type Row = { state: 'waiting' | 'sending' } | { state: 'skipped'; message: string } | { state: 'done'; sides: [ComparableSide, ComparableSide] };

const requestsIn = (node: RequestNode | Collection, path: string[] = []): { item: RequestItem; path: string[] }[] =>
  node.type === 'request' ? [{ item: node, path: [...path, node.name] }] : node.children.flatMap((c) => requestsIn(c, node.type === 'collection' ? path : [...path, node.name]));

const skipReason = ({ request }: RequestItem) =>
  request.protocol && request.protocol !== 'http'
    ? "WebSocket and Server-Sent Events requests aren't compared."
    : isSafeMethod(request.method)
      ? undefined
      : `${request.method} could change data in both environments, so it isn't sent.`;

/** Sends every GET, HEAD and OPTIONS request in a folder to two environments and lists what differs. */
export const FolderCompareModal: React.FC<{ node: RequestNode | Collection; onClose: () => void }> = ({ node, onClose }) => {
  const { environments, activeEnvironmentId } = useWorkspace();
  const { sendTo } = useCompareApi();
  const { options, nameOf } = useEnvironmentNames();
  const [from, setFrom] = useState<string | null>(activeEnvironmentId ?? environments[0]?.id ?? null);
  const [to, setTo] = useState<string | null>(() => environments.find((e) => e.id !== (activeEnvironmentId ?? environments[0]?.id))?.id ?? null);
  const [rules, setRules] = useState<CompareRules>({ mode: 'shape', ignore: [] });
  const [rows, setRows] = useState<Record<string, Row> | null>(null);
  const [running, setRunning] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const requests = useMemo(() => requestsIn(node), [node]);
  const sendable = requests.filter((r) => !skipReason(r.item));

  const run = async () => {
    // Each protected environment is asked about on its own, as for any other run against it.
    for (const id of [from, to]) {
      const env = environments.find((e) => e.id === id);
      if (env?.protected && !(await askProtected({ kind: 'run', envName: env.name, what: 'compare' }))) return;
    }
    const mine = (controller.current = new AbortController());
    const set = (id: string, row: Row) => setRows((r) => ({ ...r, [id]: row }));
    setOpenId(null);
    setRunning(true);
    setRows(Object.fromEntries(requests.map((r): [string, Row] => {
      const message = skipReason(r.item);
      return [r.item.id, message ? { state: 'skipped', message } : { state: 'waiting' }];
    })));
    for (const { item } of sendable) {
      set(item.id, { state: 'sending' });
      try {
        // One at a time: if a script makes the first unsafe, the second is never sent.
        const a = await sendTo(item.request, from, { requestId: item.id, signal: mine.signal });
        if (mine.signal.aborted) break;
        const b = await sendTo(item.request, to, { requestId: item.id, signal: mine.signal });
        if (mine.signal.aborted) break;
        set(item.id, { state: 'done', sides: [a, b] });
      } catch (e) {
        if (mine.signal.aborted) break;
        set(item.id, { state: 'skipped', message: e instanceof Error ? e.message : 'The request could not be sent.' });
        // A locked vault stops the rest too, instead of asking once per request.
        if (!(e instanceof UnsafeMethodError)) break;
      }
    }
    if (controller.current !== mine) return;
    setRows((r) => r && Object.fromEntries(Object.entries(r).map(([id, row]): [string, Row] => [id, row.state === 'waiting' || row.state === 'sending' ? { state: 'skipped', message: 'Not sent, the comparison stopped before it.' } : row])));
    setRunning(false);
  };

  // Compared again when the rules change, without sending anything.
  const results = useMemo(
    () =>
      requests.map(({ item, path }) => {
        const row = rows?.[item.id];
        const comparison = row?.state === 'done' ? compareSides(row.sides[0], row.sides[1], rules, makeRedactor([...row.sides[0].secrets, ...row.sides[1].secrets]), [nameOf(from), nameOf(to)]) : undefined;
        return { item, path, row, comparison };
      }),
    [requests, rows, rules, nameOf, from, to]
  );
  const count = (result: string) => results.filter((r) => r.comparison?.result === result).length;
  const skipped = results.filter((r) => r.row?.state === 'skipped').length;
  const finished = results.filter((r) => r.comparison).length;

  const picker = (label: string, value: string | null, onChange: (v: string | null) => void, other: string | null) => (
    <label className="flex min-w-0 flex-1 flex-col gap-1">
      <span className="text-meta font-medium text-muted-foreground">{label}</span>
      <Select
        value={toValue(value)}
        disabled={running}
        onValueChange={(v) => {
          onChange(fromValue(v));
          setRows(null);
        }}
      >
        <SelectTrigger aria-label={label} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((o) => (
            <SelectItem key={toValue(o.id)} value={toValue(o.id)} disabled={o.id === other}>
              {o.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </label>
  );

  return (
    <Modal
      show
      onClose={onClose}
      size="4xl"
      flush
      title="Compare environments"
      description={`Sends the ${sendable.length === 1 ? 'one GET, HEAD or OPTIONS request' : `${sendable.length} GET, HEAD and OPTIONS requests`} in “${node.name}” to two environments and shows what differs.`}
      footer={
        <>
          <span role="status" className="mr-auto text-xs text-muted-foreground tabular-nums">
            {running
              ? `Comparing ${Math.min(finished + 1, sendable.length)} of ${sendable.length}`
              : rows && [`${count('same')} the same`, count('different') && `${count('different')} different`, count('error') && `${count('error')} failed`, skipped && `${skipped} not compared`].filter(Boolean).join(', ')}
          </span>
          {running ? (
            <Button size="sm" variant="secondary" onClick={() => controller.current?.abort()}>
              Stop
            </Button>
          ) : (
            <Button size="sm" disabled={!sendable.length || from === to} onClick={() => void run()}>
              {rows ? 'Compare again' : 'Compare'}
            </Button>
          )}
        </>
      }
    >
      <div className="flex flex-col gap-3 border-b border-border px-5 py-3">
        <div className="flex items-end gap-2">
          {picker('Compare', from, setFrom, to)}
          {picker('With', to, setTo, from)}
        </div>
        <RulesEditor rules={rules} onChange={setRules} />
      </div>
      {!sendable.length ? (
        <EmptyState compact icon={<GitCompareArrows />} title="Nothing to compare" message="Only GET, HEAD and OPTIONS requests are sent, and there are none here." />
      ) : (
        <ul aria-label="Requests" className="divide-y divide-border/60">
          {results.map(({ item, path, row, comparison }) => {
            const breaking = comparison?.changes.filter(isBreaking).length ?? 0;
            const status: { label: string; tone: StatusTone } | undefined = !comparison
              ? row?.state === 'skipped'
                ? { label: 'Not compared', tone: 'neutral' }
                : undefined
              : comparison.result === 'same'
                ? { label: 'Same', tone: 'success' }
                : comparison.result === 'error'
                  ? { label: 'Failed', tone: 'error' }
                  : { label: `${breaking} change${breaking === 1 ? '' : 's'}`, tone: 'error' };
            const message = row?.state === 'skipped' ? row.message : (comparison?.message ?? (rows ? undefined : skipReason(item)));
            const canOpen = !!comparison && comparison.changes.length > 0;
            const isOpen = canOpen && openId === item.id;
            const summary = (
              <>
                <ChevronRight aria-hidden="true" className={`mt-0.5 size-4 shrink-0 text-muted-foreground transition-transform ${isOpen ? 'rotate-90' : ''} ${canOpen ? '' : 'invisible'}`} />
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-body text-foreground">{path.join(' / ')}</span>
                  <span className="block text-xs text-muted-foreground [overflow-wrap:anywhere]">
                    {message ??
                      (row?.state === 'done'
                        ? `${row.sides.map((s) => s.response.status).join(' → ')} · ${row.sides.map((s) => formatDuration(s.response.duration)).join(' → ')}`
                        : item.request.method)}
                  </span>
                </span>
                {row?.state === 'sending' && <Spinner className="mt-0.5 size-4 text-muted-foreground" />}
                {status && (
                  <Badge tone={status.tone} className="mt-0.5 shrink-0">
                    {status.label}
                  </Badge>
                )}
              </>
            );
            return (
              <li key={item.id}>
                {canOpen ? (
                  <button type="button" aria-expanded={isOpen} onClick={() => setOpenId(isOpen ? null : item.id)} className="flex w-full items-start gap-2 px-4 py-2 text-left hover:bg-accent/50 focus-ring">
                    {summary}
                  </button>
                ) : (
                  <div className="flex items-start gap-2 px-4 py-2">{summary}</div>
                )}
                {isOpen && (
                  <div className="border-t border-border/60 bg-muted/20">
                    <ChangesView
                      mode={rules.mode}
                      changes={comparison.changes}
                      onIgnore={(rule) => setRules((r) => ({ ...r, ignore: [...new Set([...r.ignore, rule])] }))}
                      empty={{ title: 'No differences', message: '' }}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Modal>
  );
};
