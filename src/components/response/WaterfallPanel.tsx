import React from 'react';
import { EmptyState } from '../ui/EmptyState';
import { Timer } from '../icons';
import { formatDuration, formatMs } from '../../utils/formatters';
import { PHASE_HINTS, hasTiming, layoutPhases, type TimingPhase } from './utils';

export interface TimelineRun {
  id: number;
  timestamp: string;
  duration: number;
  status: number;
}

interface WaterfallPanelProps {
  /** Browser resource timing (needs Timing-Allow-Origin for cross-origin requests). */
  timing?: Record<string, number>;
  /** Phases SmartReq measured around fetch(); present for every response that arrived. */
  clientTiming?: Record<string, number>;
  /** Sent through the SmartReq agent: `timing` was measured in Node, not by the browser. */
  viaAgent?: boolean;
  total: number;
  /** Earlier sends of the same request, oldest first, including the current one. */
  history?: TimelineRun[];
  currentId?: number;
}

const niceStep = (span: number) => {
  const raw = span / 4;
  const pow = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 0.001))));
  const n = raw / pow;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 5 ? 5 : 10) * pow;
};

const SectionTitle: React.FC<{ children: React.ReactNode; aside?: React.ReactNode }> = ({ children, aside }) => (
  <div className="mb-2 flex items-baseline justify-between gap-3">
    <h3 className="text-meta font-medium uppercase tracking-wide text-muted-foreground">{children}</h3>
    {aside && <span className="text-meta text-muted-foreground">{aside}</span>}
  </div>
);

/** Waterfall rows on one shared time axis. */
const PhaseTable: React.FC<{ phases: TimingPhase[] }> = ({ phases }) => {
  const measured = phases.reduce((end, p) => Math.max(end, p.start + p.duration), 0);
  const span = Math.max(measured, 0.001);
  const step = niceStep(span);
  const ticks: number[] = [];
  for (let t = 0; t <= span + 1e-9; t += step) ticks.push(t);

  return (
    <div className="rounded-lg border border-border">
      <div className="grid grid-cols-[minmax(7rem,10rem)_1fr_4.5rem] items-center gap-3 border-b border-border px-3 py-1.5 text-meta text-muted-foreground">
        <span className="font-medium uppercase tracking-wide">Phase</span>
        <div className="relative h-4">
          {ticks.map((t) => (
            <span key={t} className="absolute -translate-x-1/2 font-mono tabular-nums first:translate-x-0" style={{ left: `${(t / span) * 100}%` }}>
              {t === 0 ? '0' : formatMs(t).replace(' ms', '')}
            </span>
          ))}
        </div>
        <span className="text-right font-medium uppercase tracking-wide">ms</span>
      </div>
      <ul>
        {phases.map((p) => (
          <li
            key={p.name}
            className="grid grid-cols-[minmax(7rem,10rem)_1fr_4.5rem] items-center gap-3 border-b border-border/60 px-3 py-2 last:border-b-0"
            title={PHASE_HINTS[p.name]}
          >
            <span className="flex items-center gap-2 text-xs text-foreground">
              <span className={`h-2 w-2 shrink-0 rounded-sm ${p.color}`} aria-hidden="true" />
              <span className="truncate">{p.name}</span>
            </span>
            <div className="relative h-5">
              {ticks.map((t) => (
                <span key={t} className="absolute inset-y-0 w-px bg-border/60" style={{ left: `${(t / span) * 100}%` }} aria-hidden="true" />
              ))}
              {p.duration > 0 && (
                <span
                  className={`absolute top-1/2 h-2.5 -translate-y-1/2 rounded-sm ${p.color}`}
                  style={{ left: `${(p.start / span) * 100}%`, width: `max(2px, ${(p.duration / span) * 100}%)` }}
                />
              )}
            </div>
            <span className={`text-right font-mono text-xs tabular-nums ${p.duration > 0 ? 'text-foreground' : 'text-muted-foreground'}`}>
              {formatMs(p.duration)}
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
};

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
};

/** Response time of each recent send, so a slow outlier or a trend is visible at a glance. */
const RecentRuns: React.FC<{ runs: TimelineRun[]; currentId?: number }> = ({ runs, currentId }) => {
  const durations = runs.map((r) => r.duration);
  const max = Math.max(...durations, 1);
  const med = median(durations);
  const current = runs.find((r) => r.id === currentId);
  const vsMedian = current && med > 0 ? (current.duration - med) / med : 0;

  return (
    <section className="mt-6">
      <SectionTitle aside={`last ${runs.length} sends`}>Response time history</SectionTitle>
      <div className="rounded-lg border border-border p-3">
        <div className="mb-3 flex flex-wrap gap-x-6 gap-y-1 text-xs">
          <span className="text-muted-foreground">
            Fastest <span className="font-mono tabular-nums text-foreground">{formatDuration(Math.min(...durations))}</span>
          </span>
          <span className="text-muted-foreground">
            Median <span className="font-mono tabular-nums text-foreground">{formatDuration(med)}</span>
          </span>
          <span className="text-muted-foreground">
            Slowest <span className="font-mono tabular-nums text-foreground">{formatDuration(max)}</span>
          </span>
          {current && Math.abs(vsMedian) >= 0.2 && (
            <span className={vsMedian > 0 ? 'text-warning-text' : 'text-success-text'}>
              This send was {Math.round(Math.abs(vsMedian) * 100)}% {vsMedian > 0 ? 'slower' : 'faster'} than the median
            </span>
          )}
        </div>
        <div className="relative flex h-24 items-end gap-1" role="img" aria-label={`Response times of the last ${runs.length} sends, median ${formatDuration(med)}`}>
          <span className="pointer-events-none absolute inset-x-0 border-t border-dashed border-muted-foreground/40" style={{ bottom: `${(med / max) * 100}%` }} aria-hidden="true" />
          {runs.map((r) => {
            const failed = r.status >= 400;
            const isCurrent = r.id === currentId;
            return (
              <div
                key={r.id}
                className="group relative flex h-full min-w-[3px] max-w-8 flex-1 items-end"
                title={`${new Date(r.timestamp).toLocaleString()} · ${r.status} · ${formatDuration(r.duration)}`}
              >
                <div
                  className={`w-full rounded-t-sm transition-opacity group-hover:opacity-100 ${failed ? 'bg-destructive' : 'bg-info'} ${isCurrent ? 'opacity-100 ring-2 ring-foreground/70 ring-offset-1 ring-offset-background' : 'opacity-60'}`}
                  style={{ height: `${Math.max((r.duration / max) * 100, 2)}%` }}
                />
              </div>
            );
          })}
        </div>
        <div className="mt-2 flex justify-between text-meta text-muted-foreground">
          <span>Older</span>
          <span className="flex items-center gap-3">
            <span className="flex items-center gap-1.5">
              <span className="h-2 w-2 rounded-sm bg-destructive" aria-hidden="true" /> 4xx/5xx
            </span>
            <span className="flex items-center gap-1.5">
              <span className="h-px w-3 border-t border-dashed border-muted-foreground" aria-hidden="true" /> median
            </span>
            <span>Latest</span>
          </span>
        </div>
      </div>
    </section>
  );
};

/**
 * Where the time went for this response. Uses the browser's resource timing
 * (DNS, TCP, TLS, TTFB) when the server allows it, and otherwise the phases
 * SmartReq measures itself around fetch(). Neither is invented.
 */
export const WaterfallPanel: React.FC<WaterfallPanelProps> = ({ timing, clientTiming, viaAgent, total, history = [], currentId }) => {
  const detailed = hasTiming(timing);
  const source = detailed ? timing : hasTiming(clientTiming) ? clientTiming : undefined;
  const runs = history.length >= 2 ? <RecentRuns runs={history} currentId={currentId} /> : null;

  if (!source) {
    return (
      <div className="h-full min-h-0 overflow-auto p-3 sm:p-4">
        <EmptyState
          icon={<Timer />}
          title={`Total time ${formatDuration(total)}`}
          message="This response was recorded before SmartReq measured phases. Send the request again to see where the time goes."
        />
        {runs}
      </div>
    );
  }

  const phases = layoutPhases(source);
  const measured = phases.reduce((end, p) => Math.max(end, p.start + p.duration), 0);
  const overhead = Math.max(0, total - measured);
  const slowest = phases.reduce((a, b) => (b.duration > a.duration ? b : a), phases[0]);

  return (
    <div className="h-full min-h-0 overflow-auto p-3 sm:p-4">
      <div className="mb-4 flex flex-wrap items-baseline gap-x-6 gap-y-2">
        <div>
          <div className="text-meta font-medium uppercase tracking-wide text-muted-foreground">Total</div>
          <div className="font-mono text-title font-semibold tabular-nums">{formatDuration(total)}</div>
        </div>
        {slowest && slowest.duration > 0 && (
          <div>
            <div className="text-meta font-medium uppercase tracking-wide text-muted-foreground">Most time in</div>
            <div className="text-body font-medium">
              {slowest.name} <span className="font-mono tabular-nums text-muted-foreground">{Math.round((slowest.duration / Math.max(measured, 0.001)) * 100)}%</span>
            </div>
          </div>
        )}
        <p className="min-w-[14rem] flex-1 text-xs text-muted-foreground">
          {detailed && viaAgent
            ? 'Measured by the SmartReq agent on a fresh connection.'
            : detailed
            ? "From the browser's resource timing entry."
            : 'Measured by SmartReq around the request. Connection and server time are both inside "Waiting for headers".'}
          {overhead >= 1
            ? ` ${formatMs(overhead)} of the total is outside these phases (${viaAgent ? 'the hop to the agent, scripts, redirects' : 'scripts, queueing, redirects'}).`
            : ''}
        </p>
      </div>

      <SectionTitle>{detailed ? 'Network phases' : 'Request phases'}</SectionTitle>
      <PhaseTable phases={phases} />

      <dl className="mt-3 grid gap-x-6 gap-y-1.5 text-xs sm:grid-cols-2">
        {phases.map((p) =>
          PHASE_HINTS[p.name] ? (
            <div key={p.name} className="flex gap-2">
              <dt className="shrink-0 text-foreground">{p.name}</dt>
              <dd className="text-muted-foreground">{PHASE_HINTS[p.name]}</dd>
            </div>
          ) : null
        )}
      </dl>

      {!detailed && (
        <p className="mt-3 rounded-md bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
          For DNS, TCP, TLS and time-to-first-byte, the server needs to send{' '}
          <code className="rounded bg-muted px-1 font-mono text-foreground">Timing-Allow-Origin: *</code>. Browsers hide those phases from cross-origin pages otherwise.
        </p>
      )}

      {runs}
    </div>
  );
};
