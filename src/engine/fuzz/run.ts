/**
 * Fuzzes saved requests: checks that each one works, sends its cases, groups what went wrong and
 * shrinks it. The CLI and the app both use this, and nothing in it touches a screen or a file.
 */
import { realApiCall } from '../../api';
import type { ApiResponse, FinalApiRequest } from '../../types';
import { runTestScript } from '../../utils/scripting';
import { splitUrl } from '../../utils/http-data';
import { callSameOrigin, judge } from '../run';
import { buildCase } from './apply';
import { planCases } from './generate';
import { formatId, type ReplayId } from './id';
import { judgeCase, levelOf, readFailure, titleOf, type SendProblem, type Verdict } from './judge';
import { assertAllowed, refusalFor, RefusedError, type FuzzPermissions, type Refusal } from './safety';
import type { CaseKind, Change, Finding, FindingType, FuzzCase, FuzzTarget, RequestReport } from './types';

export const DEFAULT_MAX_CASES = 100;
const MAX_SHRINK_SENDS = 20;
/** Each of these waits for the full timeout, twice. */
const MAX_SHRINK_SENDS_TIMEOUT = 4;

export interface FuzzOptions extends FuzzPermissions {
  seed: number;
  /** Cases per request. */
  maxCases?: number;
  concurrency?: number;
  delayMs?: number;
  timeoutMs?: number;
  /** Fail on accepted invalid input and rejected valid input too. */
  strict?: boolean;
  /** How one request is sent. The app passes its own, which can use the local agent. */
  call?: typeof realApiCall;
  /** Running in a browser, which hides the status of a response without CORS headers. */
  hidesFailures?: boolean;
  signal?: AbortSignal;
  onProgress?: (progress: { key: string; path: string[]; done: number; total: number; findings: number }) => void;
  onReport?: (report: RequestReport) => void;
}

const REFUSED: Record<Refusal, string> = {
  write: 'It changes data, so it needs writes to be allowed.',
  'protected-write': 'It changes data, and writes are never fuzzed on a protected environment.',
  'protected-read': 'The environment is protected, and reading from it hasn\'t been allowed.',
};
export const refusalText = (refusal: Refusal) => REFUSED[refusal];

interface Outcome {
  request: FinalApiRequest;
  response: ApiResponse;
  verdicts: Verdict[];
  problem?: SendProblem;
}

interface Group {
  type: FindingType;
  /** The case and changes shown for the group. */
  best: { c: FuzzCase; keep?: number[]; outcome: Outcome; detail?: string };
  cases: number;
  firstCase: number;
  rules: Set<string>;
  byRule: boolean;
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((done) => {
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', () => (clearTimeout(timer), done()), { once: true });
  });

const rulesOf = (changes: Change[]) => new Set(changes.map((c) => c.rule));
const subset = (c: FuzzCase, keep?: number[]): { changes: Change[]; kind: CaseKind } => {
  if (!keep) return { changes: c.changes, kind: c.kind };
  const changes = keep.map((i) => c.changes[i]);
  // Without its broken value, an invalid case is a valid one.
  return { changes, kind: c.kind === 'invalid' && !keep.includes(c.broken ?? 0) ? 'valid' : c.kind };
};

export const fuzzRequest = async (target: FuzzTarget, opts: FuzzOptions, replay?: ReplayId): Promise<RequestReport> => {
  const { request, variables } = target;
  const report: RequestReport = {
    key: target.key,
    path: target.path,
    method: request.method,
    operation: `${request.method} ${request.url}`,
    outcome: 'fuzzed',
    hasSpec: false,
    cases: 0,
    sent: 0,
    notGenerated: {},
    notes: [],
    findings: [],
  };
  const end = (outcome: RequestReport['outcome'], message?: string): RequestReport => {
    Object.assign(report, { outcome, ...(message ? { message } : {}) });
    opts.onReport?.(report);
    return report;
  };

  if (request.protocol && request.protocol !== 'http') return end('skipped', 'Only plain HTTP requests can be fuzzed.');
  if (request.body.type === 'graphql') return end('skipped', 'GraphQL requests can\'t be fuzzed yet.');
  // Checked again on what's really sent, because a pre-request script can change the method.
  const early = refusalFor(request.method, opts);
  if (early) return end('skipped', REFUSED[early]);

  let origin = '';
  const call = opts.call ?? realApiCall;

  /** The only place anything is sent from. */
  const send = async (changes: Change[]): Promise<{ request: FinalApiRequest; response: ApiResponse }> => {
    const final = buildCase(request, variables, changes);
    if (!origin) origin = originOf(final.url);
    assertAllowed(final, origin, opts);
    report.sent++;
    const response = await callSameOrigin(
      final,
      { ...(opts.timeoutMs !== undefined ? { timeoutMs: opts.timeoutMs } : {}), ...(opts.signal ? { signal: opts.signal } : {}), cache: 'no-store' },
      (next) => {
        assertAllowed(next, origin, opts);
        report.sent++;
      },
      call
    );
    return { request: final, response };
  };

  let spec: Record<string, unknown> | undefined;
  const attempt = async (kind: CaseKind | 'saved', changes: Change[]): Promise<Outcome> => {
    let { request: sent, response } = await send(changes);
    let failure = readFailure(response, !!opts.hidesFailures);
    // Once can be a slow moment or a connection the server had just closed.
    if (failure === 'timeout' || failure === 'connection' || failure === 'unreachable') {
      ({ request: sent, response } = await send(changes));
      failure = readFailure(response, !!opts.hidesFailures);
    }
    if (failure === 'timeout' || failure === 'connection' || failure === 'blocked') return { request: sent, response, verdicts: [{ type: failure }] };
    if (failure) return { request: sent, response, verdicts: [], problem: failure as SendProblem };
    return { request: sent, response, verdicts: judgeCase(kind, sent, response, spec) };
  };

  try {
    // 1. The saved request has to work, or every case would fail for the same dull reason.
    let first: Awaited<ReturnType<typeof send>>;
    try {
      first = await send([]);
    } catch (e) {
      if (!(e instanceof RefusedError)) throw e;
      return end('skipped', e.refusal === 'origin' ? e.message : `Its script changes the method. ${REFUSED[e.refusal]}`);
    }
    report.method = first.request.method;
    report.operation = `${first.request.method} ${pathOf(first.request.url)}`;
    if (first.response.statusText === 'Cancelled') return end('stopped', 'Stopped.');
    if (first.request.preRequestError) return end('stopped', `The saved request's script fails, so nothing else was sent: ${first.request.preRequestError}`);
    const env = Object.fromEntries(variables.filter((v) => v.enabled !== false && v.key).map((v) => [v.key, v.value]));
    const tests = request.testScript?.trim() && first.response.status ? runTestScript(request.testScript, first.response, env) : [];
    const verdict = judge(request, first.response, tests);
    if (verdict.outcome !== 'passed') return end('stopped', `The saved request doesn't pass, so nothing else was sent. ${verdict.message ?? ''}`.trim());
    if (first.response.status >= 400) return end('skipped', `The saved request is meant to answer ${first.response.status}, so there's nothing to vary.`);
    if (first.response.status >= 300) return end('stopped', `The saved request answers with a redirect (${first.response.status}), so nothing else was sent. Save it with the address it leads to.`);

    // 2. Cases.
    const plan = planCases({ key: target.key, request, final: first.request, specs: target.specs, seed: opts.seed, maxCases: replay ? replay.n : (opts.maxCases ?? DEFAULT_MAX_CASES) });
    spec = plan.spec;
    report.hasSpec = plan.hasSpec;
    report.notes = plan.notes;
    report.notGenerated = plan.notGenerated;
    if (plan.operation) report.operation = plan.operation;
    if (!plan.hasSpec) report.notes.unshift('No spec describes this request, so only crashes and timeouts are looked for.');

    let queue: { c: FuzzCase; keep?: number[] }[] = plan.cases.map((c) => ({ c }));
    const saved: FuzzCase = { n: 0, kind: 'probe', changes: [] };
    if (replay) {
      const c = replay.n === 0 ? saved : plan.cases.find((x) => x.n === replay.n);
      if (!c || replay.keep?.some((i) => i >= c.changes.length)) return end('stopped', 'This id doesn\'t match a case any more. The saved request or its spec has changed since.');
      queue = replay.n ? [{ c, keep: replay.keep }] : [];
    }
    if (!queue.length && !replay) report.notes.push('There is nothing in this request to vary.');

    const outcomes: (Outcome | undefined)[] = [];
    let next = 0;
    let done = 0;
    let found = 0;
    let halted: 'cancelled' | 'unreachable' | 'agent' | undefined;
    const progress = () => opts.onProgress?.({ key: target.key, path: target.path, done, total: queue.length, findings: found });
    progress();
    const worker = async () => {
      while (next < queue.length && !halted && !opts.signal?.aborted) {
        const at = next++;
        const { changes, kind } = subset(queue[at].c, queue[at].keep);
        const outcome = await attempt(kind, changes);
        if (outcome.problem === 'cancelled') return;
        outcomes[at] = outcome;
        done++;
        if (outcome.verdicts.length) found++;
        if (outcome.problem === 'unreachable' || outcome.problem === 'agent') halted ??= outcome.problem;
        progress();
        if (opts.delayMs && next < queue.length) await sleep(opts.delayMs, opts.signal);
      }
    };
    // Which cases are sent is already decided, so running them side by side changes nothing.
    await Promise.all(Array.from({ length: Math.max(1, Math.min(50, Math.floor(opts.concurrency ?? 4))) }, worker));
    report.cases = outcomes.filter(Boolean).length;

    // 3. Group: the same kind of problem from the same rule is one finding.
    const groups = new Map<string, Group>();
    const record = (c: FuzzCase, keep: number[] | undefined, outcome: Outcome, v: Verdict, count = 1): Group => {
      const { changes } = subset(c, keep);
      const key = `${v.type}|${v.key ?? [...rulesOf(changes)].sort().join('|')}`;
      const known = groups.get(key);
      if (known) {
        known.cases += count;
        known.firstCase = Math.min(known.firstCase, c.n);
        if (subset(known.best.c, known.best.keep).changes.length > changes.length) Object.assign(known, { best: { c, keep, outcome, detail: v.detail }, rules: rulesOf(changes) });
        return known;
      }
      const group: Group = { type: v.type, best: { c, keep, outcome, detail: v.detail }, cases: count, firstCase: c.n, rules: rulesOf(changes), byRule: v.key === undefined };
      groups.set(key, group);
      return group;
    };
    const savedOutcome: Outcome = { ...first, verdicts: judgeCase('saved', first.request, first.response, spec) };
    savedOutcome.verdicts.forEach((v) => record(saved, undefined, savedOutcome, v));

    const all = queue.flatMap(({ c, keep }, i) => (outcomes[i] ? outcomes[i]!.verdicts.map((v) => ({ c, keep, outcome: outcomes[i]!, v })) : []));
    const single = (x: (typeof all)[number]) => subset(x.c, x.keep).changes.length <= 1;
    all.filter((x) => x.v.key !== undefined || single(x)).forEach((x) => record(x.c, x.keep, x.outcome, x.v));

    // 4. Shrink combinations: put saved values back one at a time while the problem stays.
    const shrink = async (c: FuzzCase, outcome: Outcome, type: FindingType, wanted?: string) => {
      let keep = c.changes.map((_, i) => i);
      let best = outcome;
      let sends = type === 'timeout' ? MAX_SHRINK_SENDS_TIMEOUT : MAX_SHRINK_SENDS;
      for (let i = keep.length - 1; i >= 0 && keep.length > 1; i--) {
        const smaller = keep.filter((_, at) => at !== i);
        const { changes, kind } = subset(c, smaller);
        // Without its broken value there's no invalid input left to accept.
        if (type === 'accepts-invalid' && kind !== 'invalid') continue;
        if (sends-- <= 0 || halted || opts.signal?.aborted) break;
        const o = await attempt(kind, changes);
        if (o.problem === 'cancelled') break;
        if (!o.verdicts.some((v) => v.type === type && v.key === wanted)) continue;
        keep = smaller;
        best = o;
      }
      return { keep: keep.length === c.changes.length ? undefined : keep, outcome: best };
    };
    for (const x of all.filter((y) => y.v.key === undefined && !single(y))) {
      const rules = rulesOf(x.c.changes);
      const relevant = x.v.type === 'accepts-invalid' ? new Set([x.c.changes[x.c.broken ?? 0].rule]) : rules;
      const explained = [...groups.values()].find((g) => g.byRule && g.type === x.v.type && [...g.rules].every((r) => relevant.has(r)));
      if (explained) {
        explained.cases++;
        explained.firstCase = Math.min(explained.firstCase, x.c.n);
        continue;
      }
      if (replay) record(x.c, x.keep, x.outcome, x.v);
      else {
        const small = await shrink(x.c, x.outcome, x.v.type);
        record(x.c, small.keep, small.outcome, x.v);
      }
    }
    if (!replay) {
      for (const g of groups.values()) {
        if (g.byRule || g.best.keep || g.best.c.changes.length < 2) continue;
        const wanted = g.best.outcome.verdicts.find((v) => v.type === g.type)?.key;
        const small = await shrink(g.best.c, g.best.outcome, g.type, wanted);
        g.best = { ...g.best, ...small };
      }
    }

    // 5. Findings, worst first.
    const strict = !!opts.strict;
    report.findings = [...groups.values()]
      .map((g): Finding => {
        const { changes } = subset(g.best.c, g.best.keep);
        const { request: sent, response } = g.best.outcome;
        return {
          type: g.type,
          level: levelOf(g.type, strict),
          title: titleOf(g.type, response.status, changes),
          ...(g.best.detail ? { detail: g.best.detail } : {}),
          id: formatId({ seed: opts.seed, key: target.key, n: g.best.c.n, keep: g.best.keep }),
          status: response.status,
          statusText: response.statusText,
          cases: g.cases,
          firstCase: g.firstCase,
          changes,
          request: sent,
          response,
        };
      })
      .sort((a, b) => Number(b.level === 'fail') - Number(a.level === 'fail') || a.firstCase - b.firstCase || a.title.localeCompare(b.title));

    // 6. Things worth knowing that aren't findings.
    const seen = outcomes.filter((o): o is Outcome => !!o);
    const count = (test: (o: Outcome, i: number) => boolean) => outcomes.filter((o, i) => o && test(o, i)).length;
    const denied = count((o, i) => queue[i].c.kind === 'valid' && (o.response.status === 401 || o.response.status === 403));
    if (denied) {
      report.notes.push(
        `${denied} valid ${denied === 1 ? 'case' : 'cases'} got 401 or 403.${request.preRequestScript?.trim() ? ' If the script signs the URL or parameters, it signs the saved ones, so changed requests are refused.' : ' The credentials may have expired during the run.'}`
      );
    }
    const limited = count((o) => o.response.status === 429);
    if (limited) report.notes.push(`${limited} ${limited === 1 ? 'case' : 'cases'} got 429 (too many requests), so they tested nothing. Use fewer requests at once or a delay.`);
    const unsent = count((o) => o.problem === 'unsent');
    if (unsent) report.notes.push(`${unsent} ${unsent === 1 ? 'case' : 'cases'} couldn't be sent.`);
    if (opts.signal?.aborted) return end('stopped', `Stopped after ${report.cases} of ${queue.length} cases.`);
    if (halted) {
      const last = seen.find((o) => o.problem === halted)!;
      const why = halted === 'agent' ? 'The local agent refused the request.' : `The server stopped answering after ${report.cases} cases. If it went down, one of the last cases may be why: run again with one request at a time to find out.`;
      if (halted === 'agent' && last.response.body?.message) return end('stopped', `${why} ${last.response.body.message}`);
      return end('stopped', why);
    }
    return end('fuzzed');
  } catch (e) {
    if (!(e instanceof RefusedError)) throw e;
    return end('stopped', `Stopped: ${e.message}`);
  }
};

const originOf = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    // Not a usable address: the send reports that better than a safety check would.
    return '';
  }
};

const pathOf = (url: string) => {
  try {
    return new URL(splitUrl(url).base).pathname;
  } catch {
    return url;
  }
};

/** Fuzz each request in turn. */
export const fuzz = async (targets: FuzzTarget[], opts: FuzzOptions): Promise<RequestReport[]> => {
  const out: RequestReport[] = [];
  for (const t of targets) {
    if (opts.signal?.aborted) break;
    out.push(await fuzzRequest(t, opts));
  }
  return out;
};

/** A run fails on any failing finding, and on a request that couldn't be tested. */
export const passed = (reports: RequestReport[]) => !reports.some((r) => r.outcome === 'stopped' || r.findings.some((f) => f.level === 'fail'));
