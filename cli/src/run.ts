/**
 * Headless execution with the same engine as the app: buildFinalRequest (variables,
 * pre-request scripts, auth, body), realApiCall (fetch) and runTestScript.
 */
import { readFile } from 'node:fs/promises';
import Papa from 'papaparse';
import { buildFinalRequest, realApiCall } from '../../src/api';
import { runTestScript } from '../../src/utils/scripting';
import { buildStepData, extractVariables, findUnresolved } from '../../src/components/flow/flowRunner';
import type { ApiRequest, ApiResponse, FinalApiRequest, Flow, KeyValueItem, RequestItem, TestResult } from '../../src/types';
import { UsageError } from './errors';
import type { SelectedRequest } from './select';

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
  /** Run pre-request and test scripts (default true). Pass false for --no-scripts. */
  runScripts?: boolean;
  /** Contract check for a response; adds a test result when a spec describes the request. */
  contract?: ContractCheck;
  onResult?: (result: CaseResult) => void;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Network failures always fail. A 4xx/5xx fails only when the request has no tests:
 * with tests, the tests decide, so negative cases ("returns 404") can pass.
 */
export const judge = (request: ApiRequest, response: ApiResponse, tests: TestResult[]): Pick<CaseResult, 'outcome' | 'message'> => {
  if (!response.status) {
    const detail = typeof response.body === 'object' && response.body && 'message' in response.body ? String((response.body as { message: unknown }).message) : '';
    return { outcome: 'error', message: `${response.statusText || 'Network error'}${detail ? `: ${detail}` : ''}` };
  }
  const failed = tests.filter((t) => !t.passed);
  if (failed.length) return { outcome: 'failed', message: `${failed.length} of ${tests.length} tests failed: ${failed.map((t) => `${t.name}${t.error ? ` (${t.error})` : ''}`).join('; ')}` };
  if (!request.testScript?.trim() && response.status >= 400) return { outcome: 'failed', message: `Responded ${response.status} ${response.statusText}`.trim() };
  return { outcome: 'passed' };
};

/** Send one request and run its tests. `data` holds row values and variables set by earlier scripts. */
export const sendOne = async (
  request: ApiRequest,
  data: Record<string, string>,
  variables: KeyValueItem[],
  timeoutMs?: number,
  contract?: (method: string, url: string, response: ApiResponse) => TestResult | null,
  runScripts = true
): Promise<{ final: FinalApiRequest; response: ApiResponse; tests: TestResult[]; setVariables: Record<string, string> }> => {
  const final = await buildFinalRequest(request, data, variables, { runScripts });
  const response = await realApiCall(final, timeoutMs !== undefined ? { timeoutMs } : {});
  let tests: TestResult[] = [];
  const out: { variables?: Record<string, string> } = {};
  // Without a response, tests would only add noise to the real failure.
  if (runScripts && request.testScript?.trim() && !final.preRequestError && response.status) {
    const scriptEnv: Record<string, string> = {};
    variables.forEach((v) => {
      if (v.enabled !== false && v.key) scriptEnv[v.key] = v.value;
    });
    tests = await runTestScript(request.testScript, response, { ...scriptEnv, ...data }, out);
  }
  const contractResult = response.status && contract ? contract(final.method, final.url, response) : null;
  if (contractResult) tests = [...tests, contractResult];
  return { final, response, tests, setVariables: out.variables ?? {} };
};

/** Variables a test script changed, compared with what it started from (lower-cased keys). */
const changedVariables = (before: Record<string, string>, after: Record<string, string>) => {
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
  const reqForJudge = opts.runScripts === false ? { ...sel.item.request, testScript: undefined } : sel.item.request;
  const verdict = final.preRequestError
    ? { outcome: 'error' as const, message: `Pre-request script failed: ${final.preRequestError}` }
    : judge(reqForJudge, response, tests);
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
      const { final, response, tests, setVariables } = await sendOne(
        sel.item.request,
        data,
        sel.variables ?? opts.variables,
        opts.timeoutMs,
        opts.contract && ((m, u, r) => opts.contract!(m, u, r, sel.collectionId)),
        opts.runScripts !== false
      );
      const startVars: Record<string, string> = {};
      (sel.variables ?? opts.variables).forEach((v) => v.enabled !== false && v.key && (startVars[v.key] = v.value));
      Object.assign(runtime, changedVariables({ ...startVars, ...data }, setVariables));
      const warnings = findUnresolved(final).map((u) => `{{${u}}} is not defined, so it was sent literally`);
      const result = toCase(suite, sel, final, response, tests, warnings, opts, row);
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

/** Run a flow: steps in order, with variable extraction and {{steps.N...}} references. */
export const runFlow = async (
  flow: Flow,
  resolve: (requestId: string) => RequestItem | undefined,
  opts: Omit<RunOptions, 'rows' | 'concurrency'> & {
    /** Variables for a step linked to a saved request whose collection or folders define some. */
    variablesFor?: (requestId: string) => KeyValueItem[] | undefined;
  }
): Promise<CaseResult[]> => {
  const results: CaseResult[] = [];
  const done: Parameters<typeof buildStepData>[1] = [];
  let variables: Record<string, string> = {};
  let halted = false;
  const stopOnFailure = flow.stopOnFailure !== false || !!opts.bail;

  for (let i = 0; i < flow.nodes.length; i++) {
    const node = flow.nodes[i];
    const label = `${i + 1}. ${node.name || 'Step'}`;
    const base = { suite: flow.name, name: label, tests: [] as TestResult[], warnings: [] as string[], status: 0, statusText: '', durationMs: 0 };
    const request = node.request ?? (node.requestId ? resolve(node.requestId)?.request : undefined);
    const fail = (message: string): CaseResult => ({ ...base, method: request?.method ?? 'GET', url: request?.url ?? '', outcome: 'error', message });

    if (halted) {
      const r: CaseResult = { ...base, method: request?.method ?? 'GET', url: request?.url ?? '', outcome: 'skipped', message: 'Skipped after an earlier step failed' };
      results.push(r);
      opts.onResult?.(r);
      continue;
    }
    let result: CaseResult;
    if (!request) result = fail('The saved request this step points to no longer exists.');
    else if (!request.url.trim()) result = fail('This step has no URL.');
    else {
      const { data, warnings } = buildStepData(request, done, variables);
      const stepVariables = (!node.request && node.requestId && opts.variablesFor?.(node.requestId)) || opts.variables;
      const { final, response, tests } = await sendOne(request, data, stepVariables, opts.timeoutMs, opts.contract, opts.runScripts !== false);
      const extraction = extractVariables(node.extractions, response);
      variables = { ...variables, ...extraction.values };
      const stepWarnings = [...warnings, ...findUnresolved(final).map((u) => `{{${u}}} is not defined, so it was sent literally`), ...extraction.warnings];
      done.push({
        nodeId: node.id,
        status: response.status && response.status < 400 ? 'passed' : 'failed',
        request: final,
        response: { ...response, testResults: tests },
        extracted: extraction.values,
        warnings: stepWarnings,
      });
      const reqForJudge = opts.runScripts === false ? { ...request, testScript: undefined } : request;
      const verdict = final.preRequestError ? { outcome: 'error' as const, message: `Pre-request script failed: ${final.preRequestError}` } : judge(reqForJudge, response, tests);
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
    }
    results.push(result);
    opts.onResult?.(result);
    if (result.outcome !== 'passed' && stopOnFailure) halted = true;
    if (opts.delayMs && i < flow.nodes.length - 1) await sleep(opts.delayMs);
  }
  return results;
};

/** Read data rows from a CSV (header row required) or a JSON array of objects. */
export const loadRows = async (path: string): Promise<Record<string, string>[]> => {
  let text: string;
  try {
    text = await readFile(path, 'utf8');
  } catch {
    throw new UsageError(`Can't read the data file ${path}.`);
  }
  const asString = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v));
  if (/\.json$/i.test(path) || /^\s*\[/.test(text)) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      throw new UsageError(`${path} is not valid JSON: ${(e as Error).message}`);
    }
    if (!Array.isArray(parsed) || parsed.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) {
      throw new UsageError(`${path} must be a JSON array of objects, one per row.`);
    }
    return parsed.map((r) => Object.fromEntries(Object.entries(r as object).map(([k, v]) => [k, asString(v)])));
  }
  const parsed = Papa.parse<Record<string, string>>(text.replace(/^﻿/, ''), { header: true, skipEmptyLines: 'greedy' });
  if (parsed.errors.length && !parsed.data.length) throw new UsageError(`${path} could not be read as CSV: ${parsed.errors[0].message}`);
  return parsed.data.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k.trim(), asString(v)])));
};
