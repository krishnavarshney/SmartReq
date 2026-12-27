import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { RefreshCw } from '../ui/icons';
import { AlertTriangle } from '../icons';
import { Button, IconButton } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { Spinner } from '../ui/Spinner';
import { Tooltip } from '../ui/Tooltip';
import { ResponseDiffModal } from '../modals/ResponseDiffModal';
import { useCompareApi, type ComparableSide } from '../../context/CompareContext';
import { comparableBody, compareSides, isBreaking, suggestMatchBy, type Body, type CompareRules } from '../../engine/compare';
import { makeRedactor, type Redactor } from '../../utils/redact';
import type { ApiResponse, SingleRequestLog } from '../../types';
import { ChangesView } from './ChangesView';
import { RulesEditor } from './RulesEditor';
import { fromValue, toValue, useEnvironmentNames } from './useEnvironmentNames';

/** For the text diff: the same cleaned-up body the changes were worked out from. */
const shown = (side: ComparableSide, redact: Redactor): ApiResponse => {
  const body: Body = comparableBody(side, redact);
  return { ...side.response, responseId: undefined, headers: redact(side.response.headers), body: body.kind === 'json' ? body.value : body.kind === 'text' ? body.text : '' };
};

/** Sends the request behind a response to another environment and shows both answers side by side. */
export const EnvironmentCompareModal: React.FC<{
  log: SingleRequestLog;
  requestId?: string;
  /** The environment to compare with first (null: none). */
  initial: string | null;
  onClose: () => void;
}> = ({ log, requestId, initial, onClose }) => {
  const { sendTo, contextFor } = useCompareApi();
  const { options, nameOf } = useEnvironmentNames();
  const from = log.response.environmentId;
  const [target, setTarget] = useState(initial);
  const [other, setOther] = useState<ComparableSide | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rules, setRules] = useState<CompareRules>({ mode: 'shape', ignore: [] });
  const controller = useRef<AbortController | null>(null);

  const send = useCallback(
    async (environmentId: string | null) => {
      controller.current?.abort();
      const mine = (controller.current = new AbortController());
      setOther(null);
      setError(null);
      try {
        const side = await sendTo(log.originalRequest, environmentId, { requestId, signal: mine.signal });
        if (!mine.signal.aborted) setOther(side);
      } catch (e) {
        if (!mine.signal.aborted) setError(e instanceof Error ? e.message : 'The request could not be sent.');
      }
    },
    [sendTo, log.originalRequest, requestId]
  );
  // One send per choice: the send path changes identity whenever the workspace does.
  const sendRef = useRef(send);
  sendRef.current = send;
  useEffect(() => {
    void sendRef.current(target);
    return () => controller.current?.abort();
  }, [target]);

  const compared = useMemo(() => {
    if (!other) return null;
    const mine: ComparableSide = { url: log.request.url, response: log.response, ...contextFor(log.originalRequest, from ?? null, requestId) };
    const redact = makeRedactor([...mine.secrets, ...other.secrets]);
    return {
      mine,
      redact,
      left: shown(mine, redact),
      right: shown(other, redact),
      suggested: suggestMatchBy(comparableBody(mine, redact), comparableBody(other, redact), rules),
      result: compareSides(mine, other, rules, redact, [from === undefined ? 'This response' : nameOf(from), nameOf(target)]),
    };
    // contextFor only matters for the moment of comparing.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [other, rules, log, requestId, target]);

  const failures = compared?.result.changes.filter(isBreaking).length ?? 0;
  const problem = error ?? (compared?.result.result === 'error' ? compared.result.message : undefined);

  return (
    <ResponseDiffModal
      currentResponse={compared?.right ?? log.response}
      history={[]}
      onClose={onClose}
      against={{
        response: compared && !problem ? compared.left : undefined,
        title: 'Compare environments',
        description: 'Sends the same request to another environment and shows what differs. Each one’s own address is ignored, and secrets are hidden.',
        names: [from === undefined ? 'This response' : nameOf(from), nameOf(target)],
        changeCount: failures,
        picker: (
          <div className="flex min-w-0 flex-1 items-end gap-2 sm:max-w-md">
            <label className="flex min-w-0 flex-1 flex-col gap-1">
              <span className="truncate text-meta font-medium text-muted-foreground">{from === undefined ? 'This response' : nameOf(from)} compared with</span>
              <Select value={toValue(target)} onValueChange={(v) => setTarget(fromValue(v))}>
                <SelectTrigger aria-label="Environment to compare with" className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {options
                    .filter((o) => o.id !== from)
                    .map((o) => (
                      <SelectItem key={toValue(o.id)} value={toValue(o.id)}>
                        {o.name}
                      </SelectItem>
                    ))}
                </SelectContent>
              </Select>
            </label>
            <Tooltip content="Send again">
              <IconButton variant="secondary" aria-label="Send again" onClick={() => void send(target)}>
                <RefreshCw className="size-3.5" />
              </IconButton>
            </Tooltip>
          </div>
        ),
        status: problem ? (
          <EmptyState compact icon={<AlertTriangle />} title="Not compared" message={problem}>
            <Button size="sm" variant="secondary" onClick={() => void send(target)}>
              Try again
            </Button>
          </EmptyState>
        ) : (
          <div role="status" className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
            <Spinner /> Sending to {nameOf(target)}…
          </div>
        ),
        changes: (
          <div className="flex min-h-full flex-col [&_[data-slot=empty]]:h-auto [&_[data-slot=empty]]:flex-1">
            <div className="border-b border-border px-5 py-2.5">
              <RulesEditor rules={rules} onChange={setRules} suggestedMatchBy={compared?.suggested} />
            </div>
            <ChangesView
              mode={rules.mode}
              changes={compared?.result.changes ?? []}
              onIgnore={(rule) => setRules((r) => ({ ...r, ignore: [...new Set([...r.ignore, rule])] }))}
              empty={{ title: 'No differences', message: rules.mode === 'shape' ? 'Both have the same status, fields and types. Choose “Values too” to compare what is in them.' : 'Both have the same status, fields and values.' }}
            />
          </div>
        ),
      }}
    />
  );
};
