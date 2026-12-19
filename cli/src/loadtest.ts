/**
 * Load testing with an open (arrival-rate) model: requests start on schedule whether or
 * not earlier ones have finished, so a slow server shows up as latency and dropped
 * arrivals instead of quietly lowering the rate (the "coordinated omission" trap of
 * closed-loop tools that wait for each response before sending the next request).
 */
import type { ApiResponse, KeyValueItem } from '../../src/types';
import { warmupScriptSandbox } from '../../src/utils/scriptSandbox';
import { UsageError } from './errors';
import { sendOne, judge } from './run';
import type { SelectedRequest } from './select';

/* ------------------------------------------------------------------ */
/* Parsing                                                             */
/* ------------------------------------------------------------------ */

/** "30s", "2m", "1500ms", "1h", or a bare number of seconds. */
export const parseDuration = (raw: string, flag: string): number => {
  const m = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(ms|s|m|h)?$/i);
  if (!m) throw new UsageError(`--${flag} must be a duration such as 30s, 2m or 500ms (got "${raw}").`);
  const n = Number(m[1]);
  const unit = (m[2] || 's').toLowerCase();
  return Math.round(n * (unit === 'ms' ? 1 : unit === 's' ? 1000 : unit === 'm' ? 60_000 : 3_600_000));
};

export type Metric = 'p50' | 'p90' | 'p95' | 'p99' | 'max' | 'avg' | 'errors' | 'rps' | 'dropped';
export interface Threshold {
  raw: string;
  metric: Metric;
  op: '<' | '<=' | '>' | '>=';
  value: number;
  /** errors/dropped as a percentage of requests rather than a count. */
  percent: boolean;
}

const METRICS: Metric[] = ['p50', 'p90', 'p95', 'p99', 'max', 'avg', 'errors', 'rps', 'dropped'];

/** "p95<300", "p99<=1s", "errors<1%", "rps>=45". Latencies are in ms unless a unit is given. */
export const parseThreshold = (raw: string): Threshold => {
  const m = raw.replace(/\s+/g, '').match(/^([a-z0-9]+)(<=|>=|<|>)(\d+(?:\.\d+)?)(ms|s|%)?$/i);
  if (!m || !METRICS.includes(m[1].toLowerCase() as Metric)) {
    throw new UsageError(`--threshold "${raw}" isn't understood. Use e.g. p95<300, p99<1s, avg<200, errors<1%, rps>=50 (metrics: ${METRICS.join(', ')}).`);
  }
  const metric = m[1].toLowerCase() as Metric;
  const unit = (m[4] || '').toLowerCase();
  const percent = unit === '%';
  if (percent && metric !== 'errors' && metric !== 'dropped') throw new UsageError(`--threshold "${raw}": % only applies to errors and dropped.`);
  return { raw, metric, op: m[2] as Threshold['op'], value: Number(m[3]) * (unit === 's' ? 1000 : 1), percent };
};

/* ------------------------------------------------------------------ */
/* Schedule and statistics                                             */
/* ------------------------------------------------------------------ */

/** How many arrivals should have started `t` ms in: linear ramp to `rate`/s over `rampMs`, then steady. */
export const arrivalsBy = (t: number, rate: number, rampMs: number): number => {
  const s = t / 1000;
  const ramp = rampMs / 1000;
  if (ramp > 0 && s < ramp) return (rate * s * s) / (2 * ramp);
  return (rate * ramp) / 2 + rate * (s - ramp);
};

/** Nearest-rank percentile of an ascending array. */
export const percentile = (sorted: number[], p: number): number => {
  if (!sorted.length) return 0;
  const rank = Math.ceil((p / 100) * sorted.length);
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank - 1))];
};

export interface LoadStats {
  requests: number;
  ok: number;
  errors: number;
  /** Arrivals not sent because --max-inflight requests were already open. */
  dropped: number;
  durationMs: number;
  rps: number;
  latency: { min: number; avg: number; p50: number; p90: number; p95: number; p99: number; max: number };
  statuses: Record<string, number>;
  /** First few distinct error reasons with counts. */
  errorReasons: Record<string, number>;
  /** One entry per elapsed second. */
  timeline: { second: number; sent: number; done: number; errors: number; p95: number; inflight: number }[];
}

export const summarizeLatencies = (durations: number[]) => {
  const sorted = [...durations].sort((a, b) => a - b);
  const sum = sorted.reduce((a, b) => a + b, 0);
  return {
    min: sorted[0] ?? 0,
    avg: sorted.length ? Math.round((sum / sorted.length) * 10) / 10 : 0,
    p50: percentile(sorted, 50),
    p90: percentile(sorted, 90),
    p95: percentile(sorted, 95),
    p99: percentile(sorted, 99),
    max: sorted[sorted.length - 1] ?? 0,
  };
};

export const evaluateThreshold = (t: Threshold, s: LoadStats): { passed: boolean; actual: string } => {
  const attempted = s.requests + s.dropped;
  let actual: number;
  let shown: string;
  if (t.metric === 'errors' || t.metric === 'dropped') {
    const count = t.metric === 'errors' ? s.errors : s.dropped;
    const base = t.metric === 'errors' ? s.requests : attempted;
    actual = t.percent ? (base ? (count / base) * 100 : 0) : count;
    shown = t.percent ? `${actual.toFixed(2)}%` : String(count);
  } else if (t.metric === 'rps') {
    actual = s.rps;
    shown = `${s.rps.toFixed(1)}/s`;
  } else {
    actual = s.latency[t.metric];
    shown = `${actual}ms`;
  }
  const passed = t.op === '<' ? actual < t.value : t.op === '<=' ? actual <= t.value : t.op === '>' ? actual > t.value : actual >= t.value;
  return { passed, actual: shown };
};

/* ------------------------------------------------------------------ */
/* Runner                                                              */
/* ------------------------------------------------------------------ */

export interface LoadOptions {
  rate: number;
  durationMs: number;
  rampMs: number;
  maxInflight: number;
  variables: KeyValueItem[];
  rows?: Record<string, string>[];
  timeoutMs?: number;
  /** Run each request's test script and count failed tests as errors. */
  runTests: boolean;
  /** Run pre-request and test scripts (default true). Pass false for --no-scripts. */
  runScripts?: boolean;
  onTick?: (t: LoadStats['timeline'][number], totals: { sent: number; done: number; errors: number; dropped: number }) => void;
  /** For tests: replace the clock. */
  now?: () => number;
  signal?: AbortSignal;
}

export const runLoad = async (selected: SelectedRequest[], opts: LoadOptions): Promise<LoadStats> => {
  if (!selected.length) throw new UsageError('Nothing to load test.');
  if (!(opts.rate > 0)) throw new UsageError('--rate must be more than 0 requests per second.');
  const runScripts = opts.runScripts !== false;
  if (runScripts && selected.some((s) => s.item.request.preRequestScript?.trim() || (opts.runTests && s.item.request.testScript?.trim()))) {
    await warmupScriptSandbox();
  }
  const now = opts.now ?? (() => performance.now());
  const started = now();
  const total = Math.floor(arrivalsBy(opts.durationMs, opts.rate, Math.min(opts.rampMs, opts.durationMs)));

  const durations: number[] = [];
  const statuses: Record<string, number> = {};
  const errorReasons: Record<string, number> = {};
  const timeline: LoadStats['timeline'] = [];
  let launched = 0;
  let sent = 0;
  let done = 0;
  let errors = 0;
  let dropped = 0;
  let inflight = 0;
  const pending = new Set<Promise<void>>();
  let second = { sent: 0, done: 0, errors: 0, durations: [] as number[] };
  let nextTick = 1000;

  const record = (ms: number, response: ApiResponse, failed: string | null) => {
    done++;
    second.done++;
    durations.push(ms);
    second.durations.push(ms);
    const key = response.status ? String(response.status) : 'no response';
    statuses[key] = (statuses[key] ?? 0) + 1;
    if (failed) {
      errors++;
      second.errors++;
      if (Object.keys(errorReasons).length < 10 || errorReasons[failed]) errorReasons[failed] = (errorReasons[failed] ?? 0) + 1;
    }
  };

  const fire = (index: number) => {
    const sel = selected[index % selected.length];
    const row = opts.rows?.length ? opts.rows[index % opts.rows.length] : {};
    const runScripts = opts.runScripts !== false;
    const request = opts.runTests && runScripts ? sel.item.request : { ...sel.item.request, testScript: undefined };
    inflight++;
    sent++;
    second.sent++;
    const t0 = now();
    const p = sendOne(request, row, sel.variables ?? opts.variables, opts.timeoutMs, undefined, runScripts)
      .then(({ final, response, tests }) => {
        const verdict = final.preRequestError ? { outcome: 'error', message: 'Pre-request script failed' } : judge(request, response, tests);
        record(Math.round(now() - t0), response, verdict.outcome === 'passed' ? null : (verdict.message ?? 'failed').slice(0, 120));
      })
      .catch((e) => {
        record(Math.round(now() - t0), { status: 0, statusText: '', headers: {}, body: null, duration: 0 }, String(e?.message ?? e).slice(0, 120));
      })
      .finally(() => {
        inflight--;
        pending.delete(p);
      });
    pending.add(p);
  };

  const flushSecond = () => {
    const sorted = [...second.durations].sort((a, b) => a - b);
    const entry = { second: timeline.length + 1, sent: second.sent, done: second.done, errors: second.errors, p95: percentile(sorted, 95), inflight };
    timeline.push(entry);
    opts.onTick?.(entry, { sent, done, errors, dropped });
    second = { sent: 0, done: 0, errors: 0, durations: [] };
  };

  // Scheduler: every few ms, start whatever arrivals are due.
  while (launched < total && !opts.signal?.aborted) {
    const elapsed = now() - started;
    const due = Math.min(total, Math.floor(arrivalsBy(elapsed, opts.rate, opts.rampMs)));
    while (launched < due) {
      if (inflight >= opts.maxInflight) dropped++;
      else fire(launched);
      launched++;
    }
    if (elapsed >= nextTick) {
      flushSecond();
      nextTick += 1000;
    }
    await new Promise((r) => setTimeout(r, 2));
  }
  // Drain: keep ticking while the last requests finish.
  while (pending.size) {
    await Promise.race([...pending, new Promise((r) => setTimeout(r, 250))]);
    const elapsed = now() - started;
    if (elapsed >= nextTick) {
      flushSecond();
      nextTick += 1000;
    }
  }
  const durationMs = now() - started;
  if (second.sent || second.done) flushSecond();

  return {
    requests: done,
    ok: done - errors,
    errors,
    dropped,
    durationMs: Math.round(durationMs),
    rps: durationMs > 0 ? done / (durationMs / 1000) : 0,
    latency: summarizeLatencies(durations),
    statuses,
    errorReasons,
    timeline,
  };
};
