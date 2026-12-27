/**
 * Runs requests and flows without any UI: buildFinalRequest (variables, pre-request scripts,
 * auth, body), realApiCall (fetch) and runTestScript. The CLI and the app's checks share it.
 */
import { buildFinalRequest, normalizeUrl, realApiCall, type BuildOptions } from '../api';
import { runTestScript } from '../utils/scripting';
import { findUnresolved, type StepRun } from '../components/flow/flowRunner';
import { checkCleanup, checksStatus, cleanupBlocked, CleanupSkipped, inputsOf, newFlowValues, notRun, prepareStep, runChecks, saveValues } from './flowStep';
import type { ApiRequest, ApiResponse, FinalApiRequest, Flow, KeyValueItem, RequestItem, TestResult } from '../types';

export interface SelectedRequest {
  /** Collection, folders and request name, for reports. */
  path: string[];
  item: RequestItem;
  collectionId: string;
  /** Variables for this request when its collection or folders define some (else the run's own). */
  variables?: KeyValueItem[];
}

export interface CaseResult {
  /** Report group: the collection (plus iteration) or the flow. */
  suite: string;
  /** Folder path and request (or step) name. */
  name: string;
  method: string;
  url: string;
  status: number;
  statusText: string;
  durationMs: number;
  outcome: 'passed' | 'failed' | 'error' | 'skipped';
  /** Why it failed, errored or was skipped. */
  message?: string;
  tests: TestResult[];
  warnings: string[];
  /** Data-row values, for bulk runs. */
  data?: Record<string, string>;
  /** Kept for JSON output and contract/baseline checks; dropped from JUnit. */
  response?: ApiResponse;
  request?: FinalApiRequest;
}

export type ContractCheck = (method: string, url: string, response: ApiResponse, collectionId?: string) => TestResult | null;

export interface RunOptions {
  variables: KeyValueItem[];
  /** Data rows: the selection runs once per row (Postman's iteration data). */
  rows?: Record<string, string>[];
  /** Rows run in parallel up to this many at once; requests within a row stay in order. */
  concurrency?: number;
  /** Pause between requests in one row, in ms. */
  delayMs?: number;
  timeoutMs?: number;
  /** Stop at the first failure. */
  bail?: boolean;
  /** Keep full responses on results (JSON reporter). */
  keepResponses?: boolean;
  /** Contract check for a response; adds a test result when a spec describes the request. */
  contract?: ContractCheck;
  /** Judge a finished request further (snapshots). Its answer is what's reported. */
  review?: (result: CaseResult, selected: SelectedRequest, response: ApiResponse) => CaseResult;
  onResult?: (result: CaseResult) => void;
  /** Hooks for each send, for callers that act on someone else's input. A hook that throws refuses that request: it fails and nothing is sent. */
  hooksFor?: (ctx: HookContext) => SendHooks | undefined;
}

/** What a hook needs to know about the request it's about to guard. */
export interface HookContext {
  request: ApiRequest;
  /** Row values, values from earlier requests or steps, and step references. */
  data: Record<string, string>;
  variables: KeyValueItem[];
  /** The saved request. Undefined for a flow step with its own inline request. */
  requestId?: string;
  /** A flow step's own inputs, as [variable, template]. */
  inputs?: [string, string][];
  /** With `inputs`: the values before they were filled in. Their templates read from these. */
  before?: Record<string, string>;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Network failures always fail. A 4xx/5xx fails only when the request has no tests:
 * with tests, the tests decide, so negative cases ("returns 404") can pass. The same goes for
 * a flow step with its own status check (`statusChecked`).
 */
export const judge = (request: ApiRequest, response: ApiResponse, tests: TestResult[], statusChecked = false): Pick<CaseResult, 'outcome' | 'message'> => {
  if (!response.status) {
    const detail = typeof response.body === 'object' && response.body && 'message' in response.body ? String((response.body as { message: unknown }).message) : '';
    return { outcome: 'error', message: `${response.statusText || 'Network error'}${detail ? `: ${detail}` : ''}` };
  }
  const failed = tests.filter((t) => !t.passed);
  if (failed.length) return { outcome: 'failed', message: `${failed.length} of ${tests.length} tests failed: ${failed.map((t) => `${t.name}${t.error ? ` (${t.error})` : ''}`).join('; ')}` };
  if (!request.testScript?.trim() && !statusChecked && response.status >= 400) return { outcome: 'failed', message: `Responded ${response.status} ${response.statusText}`.trim() };
  return { outcome: 'passed' };
};

/** Extra control over a send, for callers that act on someone else's input. */
export interface SendHooks {
  build?: BuildOptions;
  /** Called with the request as it will be sent, after its pre-request script. Throw to stop it. */
  beforeSend?: (final: FinalApiRequest) => void;
  /**
   * Follow redirects only within the request's own origin. fetch() drops Authorization when a
   * redirect changes origin, but not custom headers such as X-Api-Key. The 3xx itself is returned
   * when it points elsewhere. Only works outside browsers, which hide unfollowed redirects.
   */
  sameOriginRedirects?: boolean;
  /** Called before each redirect that is followed (with sameOriginRedirects). Throw to stop there. */
  beforeRedirect?: (next: FinalApiRequest) => void;
  signal?: AbortSignal;
}

const MAX_REDIRECTS = 10;

/**
 * Send a built request, following redirects only within its own origin.
 * @param beforeRedirect Called with each follow-up request. Throw to stop it.
 * @param call What sends one request, e.g. the app's agent-aware sender.
 */
export const callSameOrigin = async (
  final: FinalApiRequest,
  options: Parameters<typeof realApiCall>[1],
  beforeRedirect?: (next: FinalApiRequest) => void,
  call: typeof realApiCall = realApiCall
): Promise<ApiResponse> => {
  const follow = final.settings?.followRedirects !== false;
  let request: FinalApiRequest = { ...final, settings: { ...final.settings, followRedirects: false } };
  for (let hops = 0; ; hops++) {
    const response = await call(request, options);
    const location = response.headers.location;
    if (!follow || hops >= MAX_REDIRECTS || ![301, 302, 303, 307, 308].includes(response.status) || !location) return response;
    const from = new URL(normalizeUrl(request.url));
    const to = new URL(location, from);
    if (to.origin !== from.origin) return response;
    // As fetch does: 303, and 301/302 after a POST, continue as a GET without the body.
    const toGet = (response.status === 303 && !['GET', 'HEAD'].includes(request.method)) || ([301, 302].includes(response.status) && request.method === 'POST');
    request = {
      ...request,
      url: to.href,
      ...(toGet ? { method: 'GET' as const, body: undefined, headers: request.headers.filter((h) => !/^content-/i.test(h.key)) } : {}),
    };
    beforeRedirect?.(request);
  }
};

/** Send one request and run its tests. `data` holds row values and variables set by earlier scripts. */
export const sendOne = async (
  request: ApiRequest,
  data: Record<string, string>,
  variables: KeyValueItem[],
  timeoutMs?: number,
  contract?: (method: string, url: string, response: ApiResponse) => TestResult | null,
  hooks: SendHooks = {}
): Promise<{ final: FinalApiRequest; response: ApiResponse; tests: TestResult[]; setVariables: Record<string, string> }> => {
  const final = buildFinalRequest(request, data, variables, hooks.build);
  hooks.beforeSend?.(final);
  const callOptions = { ...(timeoutMs !== undefined ? { timeoutMs } : {}), ...(hooks.signal ? { signal: hooks.signal } : {}) };
  const response = await (hooks.sameOriginRedirects ? callSameOrigin(final, callOptions, hooks.beforeRedirect) : realApiCall(final, callOptions));
  let tests: TestResult[] = [];
  const out: { variables?: Record<string, string> } = {};
  // Without a response, tests would only add noise to the real failure.
  if (request.testScript?.trim() && !final.preRequestError && response.status) {
    const scriptEnv: Record<string, string> = {};
    variables.forEach((v) => {
      if (v.enabled !== false && v.key) scriptEnv[v.key] = v.value;
    });
    tests = runTestScript(request.testScript, response, { ...scriptEnv, ...data }, out);
  }
  const contractResult = response.status && contract ? contract(final.method, final.url, response) : null;
  if (contractResult) tests = [...tests, contractResult];
  return { final, response, tests, setVariables: out.variables ?? {} };
};

/** Why a guarded send was refused. Without hooks nothing is expected to throw, so the error goes on. */
const refusal = (e: unknown, opts: Pick<RunOptions, 'hooksFor'>): string => {
  if (!opts.hooksFor) throw e;
  return e instanceof Error ? e.message : String(e);
};

/** Variables a test script changed, compared with what it started from (lower-cased keys). */
export const changedVariables = (before: Record<string, string>, after: Record<string, string>) => {
  const lower: Record<string, string> = {};
  Object.entries(before).forEach(([k, v]) => (lower[k.toLowerCase()] = v));
  const changed: Record<string, string> = {};
  Object.entries(after).forEach(([k, v]) => {
    if (lower[k] !== v) changed[k] = v;
  });
  return changed;
};

const toCase = (
  suite: string,
  sel: { path: string[]; item: RequestItem },
  final: FinalApiRequest,
  response: ApiResponse,
  tests: TestResult[],
  warnings: string[],
  opts: RunOptions,
  row?: Record<string, string>
): CaseResult => {
  const verdict = final.preRequestError
    ? { outcome: 'error' as const, message: `Pre-request script failed: ${final.preRequestError}` }
    : judge(sel.item.request, response, tests);
  return {
    suite,
    name: sel.path.slice(1).join(' / '),
    method: final.method,
    url: final.url,
    status: response.status,
    statusText: response.statusText,
    durationMs: response.duration,
    ...verdict,
    tests,
    warnings,
    ...(row ? { data: row } : {}),
    ...(opts.keepResponses ? { response, request: final } : {}),
  };
};

/** Run the selected requests, once, or once per data row. */
export const runRequests = async (selected: SelectedRequest[], opts: RunOptions): Promise<CaseResult[]> => {
  const rows = opts.rows?.length ? opts.rows : [undefined];
  const results: CaseResult[][] = rows.map(() => []);
  let bailed = false;
  const iterations = rows.length;

  const runRow = async (rowIndex: number) => {
    const row = rows[rowIndex];
    const runtime: Record<string, string> = {};
    for (let i = 0; i < selected.length; i++) {
      const sel = selected[i];
      const suite = iterations > 1 ? `${sel.path[0]} [row ${rowIndex + 1}]` : sel.path[0];
      if (bailed) {
        const skipped: CaseResult = {
          suite,
          name: sel.path.slice(1).join(' / '),
          method: sel.item.request.method,
          url: sel.item.request.url,
          status: 0,
          statusText: '',
          durationMs: 0,
          outcome: 'skipped',
          message: 'Skipped after an earlier failure (--bail)',
          tests: [],
          warnings: [],
          ...(row ? { data: row } : {}),
        };
        results[rowIndex].push(skipped);
        opts.onResult?.(skipped);
        continue;
      }
      if (sel.item.request.protocol && sel.item.request.protocol !== 'http') {
        const skipped: CaseResult = {
          suite,
          name: sel.path.slice(1).join(' / '),
          method: sel.item.request.protocol.toUpperCase(),
          url: sel.item.request.url,
          status: 0,
          statusText: '',
          durationMs: 0,
          outcome: 'skipped',
          message: `${sel.item.request.protocol === 'ws' ? 'WebSocket' : 'Server-Sent Events'} requests aren't run by the CLI`,
          tests: [],
          warnings: [],
        };
        results[rowIndex].push(skipped);
        opts.onResult?.(skipped);
        continue;
      }
      if (i > 0 && opts.delayMs) await sleep(opts.delayMs);
      const data = { ...(row ?? {}), ...runtime };
      let sent: Awaited<ReturnType<typeof sendOne>>;
      try {
        sent = await sendOne(
          sel.item.request,
          data,
          sel.variables ?? opts.variables,
          opts.timeoutMs,
          opts.contract && ((m, u, r) => opts.contract!(m, u, r, sel.collectionId)),
          opts.hooksFor?.({ request: sel.item.request, data, variables: sel.variables ?? opts.variables, requestId: sel.item.id })
        );
      } catch (e) {
        const refused: CaseResult = {
          suite,
          name: sel.path.slice(1).join(' / '),
          method: sel.item.request.method,
          url: sel.item.request.url,
          status: 0,
          statusText: '',
          durationMs: 0,
          outcome: 'error',
          message: refusal(e, opts),
          tests: [],
          warnings: [],
          ...(row ? { data: row } : {}),
        };
        results[rowIndex].push(refused);
        opts.onResult?.(refused);
        if (opts.bail) bailed = true;
        continue;
      }
      const { final, response, tests, setVariables } = sent;
      const startVars: Record<string, string> = {};
      (sel.variables ?? opts.variables).forEach((v) => v.enabled !== false && v.key && (startVars[v.key] = v.value));
      Object.assign(runtime, changedVariables({ ...startVars, ...data }, setVariables));
      const warnings = findUnresolved(final).map((u) => `{{${u}}} is not defined, so it was sent literally`);
      const judged = toCase(suite, sel, final, response, tests, warnings, opts, row);
      const result = opts.review ? opts.review(judged, sel, response) : judged;
      results[rowIndex].push(result);
      opts.onResult?.(result);
      if (opts.bail && result.outcome !== 'passed') bailed = true;
    }
  };

  const limit = Math.max(1, Math.min(100, Math.floor(opts.concurrency ?? 1)));
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, rows.length) }, async () => {
      while (next < rows.length) await runRow(next++);
    })
  );
  return results.flat();
};

/**
 * Run a flow: steps in order, with variable extraction and {{steps.N...}} references. Cleanup
 * steps run even after a failure, including with --bail.
 */
export const runFlow = async (
  flow: Flow,
  resolve: (requestId: string) => RequestItem | undefined,
  opts: Omit<RunOptions, 'rows' | 'concurrency'> & {
    /** Variables for a step linked to a saved request whose collection or folders define some. */
    variablesFor?: (requestId: string) => KeyValueItem[] | undefined;
    /** Values the flow starts with. Steps can replace them by extracting the same name. */
    initial?: Record<string, string>;
  }
): Promise<CaseResult[]> => {
  const results: CaseResult[] = [];
  /** One entry per step so far, sent or not, so `{{steps.2}}` is always the second step. */
  const done: StepRun[] = [];
  const values = newFlowValues();
  values.variables = { ...opts.initial };
  const initialRows: KeyValueItem[] = Object.entries(opts.initial ?? {}).map(([key, value], i) => ({ id: -1 - i, key, value, enabled: true }));
  let halted = false;
  const stopOnFailure = flow.stopOnFailure !== false || !!opts.bail;

  for (let i = 0; i < flow.nodes.length; i++) {
    const node = flow.nodes[i];
    const label = `${i + 1}. ${node.name || 'Step'}`;
    const base = { suite: flow.name, name: label, tests: [] as TestResult[], warnings: [] as string[], status: 0, statusText: '', durationMs: 0 };
    const request = node.request ?? (node.requestId ? resolve(node.requestId)?.request : undefined);
    const fail = (message: string): CaseResult => ({ ...base, method: request?.method ?? 'GET', url: request?.url ?? '', outcome: 'error', message });
    const skip = (message: string): CaseResult => ({ ...base, method: request?.method ?? 'GET', url: request?.url ?? '', outcome: 'skipped', message });
    const cleanup = node.cleanup === true;
    const stepVariables = (!node.request && node.requestId && opts.variablesFor?.(node.requestId)) || opts.variables;

    if (halted && !cleanup) {
      const r = skip('Skipped after an earlier step failed');
      done.push(notRun(node.id));
      results.push(r);
      opts.onResult?.(r);
      continue;
    }
    let result: CaseResult;
    let step = notRun(node.id);
    const blocked = cleanup && request ? cleanupBlocked(flow, i, request, values, done, [...stepVariables, ...initialRows]) : null;
    if (!request) result = fail('The saved request this step points to no longer exists.');
    else if (!request.url.trim()) result = fail('This step has no URL.');
    else if (blocked) result = skip(`Cleanup skipped: ${blocked}`);
    else {
      const { request: prepared, data, before, warnings } = prepareStep(node, request, done, values.variables, stepVariables);
      try {
        const inputs = inputsOf(node);
        const guard = opts.hooksFor?.({
          request: prepared,
          data,
          variables: stepVariables,
          ...(node.request ? {} : { requestId: node.requestId }),
          ...(inputs.length ? { inputs, before } : {}),
        });
        const hooks: SendHooks = cleanup
          ? {
              ...guard,
              beforeSend: (final) => {
                checkCleanup(final);
                guard?.beforeSend?.(final);
              },
            }
          : (guard ?? {});
        const { final, response, tests: scriptTests } = await sendOne(prepared, data, stepVariables, opts.timeoutMs, opts.contract, hooks);
        const tests = [...scriptTests, ...runChecks(node, response)];
        const saved = saveValues(node, response, values);
        const stepWarnings = [...warnings, ...findUnresolved(final).map((u) => `{{${u}}} is not defined, so it was sent literally`), ...saved.warnings];
        step = {
          nodeId: node.id,
          status: response.status && response.status < 400 ? 'passed' : 'failed',
          request: final,
          response: { ...response, testResults: tests },
          extracted: saved.extracted,
          warnings: stepWarnings,
        };
        const verdict = final.preRequestError
          ? { outcome: 'error' as const, message: `Pre-request script failed: ${final.preRequestError}` }
          : judge(request, response, tests, checksStatus(node));
        result = {
          ...base,
          method: final.method,
          url: final.url,
          status: response.status,
          statusText: response.statusText,
          durationMs: response.duration,
          ...verdict,
          tests,
          warnings: stepWarnings,
          ...(opts.keepResponses ? { response, request: final } : {}),
        };
      } catch (e) {
        result = e instanceof CleanupSkipped ? skip(`Cleanup skipped: ${e.message}`) : fail(refusal(e, opts));
      }
    }
    done.push(step);
    results.push(result);
    opts.onResult?.(result);
    if (result.outcome !== 'passed' && result.outcome !== 'skipped' && stopOnFailure) halted = true;
    if (opts.delayMs && i < flow.nodes.length - 1) await sleep(opts.delayMs);
  }
  return results;
};
