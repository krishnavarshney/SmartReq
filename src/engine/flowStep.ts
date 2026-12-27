/**
 * What a flow step adds to its request: inputs, checks and cleanup. The app's runner and the
 * CLI's both decide these here, so a flow behaves the same in either.
 */
import {
  buildStepData,
  extractVariables,
  findUnresolved,
  getValueAtPath,
  parseBody,
  resolveStepRef,
  stringifyValue,
  type StepRun,
} from '../components/flow/flowRunner';
import { extractPathVariableNames, extractVariableNames, splitUrl } from '../utils/http-data';
import { buildVariableMap, interpolateString, isDynamicVariable } from '../utils/interpolation';
import { jsoncToJson } from '../utils/jsonc';
import type { ApiRequest, ApiResponse, Check, CheckType, FinalApiRequest, Flow, FlowNode, KeyValueItem, TestResult } from '../types';

const lower = (s: string) => s.trim().toLowerCase();

/* ------------------------------------------------------------------ */
/* Inputs                                                              */
/* ------------------------------------------------------------------ */

/** The step's inputs as [variable, template]. Flow files are edited by hand, so anything odd is left out. */
export const inputsOf = (node: FlowNode): [string, string][] => {
  const raw: unknown = node.inputs;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
  return Object.entries(raw).flatMap(([name, value]): [string, string][] => {
    if (!name.trim() || !['string', 'number', 'boolean'].includes(typeof value) || value === '') return [];
    return [[name.trim(), String(value)]];
  });
};

export interface PreparedStep {
  request: ApiRequest;
  data: Record<string, string>;
  /** `data` before the step's inputs replaced anything. The input templates are filled from it. */
  before: Record<string, string>;
  warnings: string[];
}

/** The request and the values to send it with: flow variables, step references, then this step's inputs. */
export const prepareStep = (node: FlowNode, request: ApiRequest, done: StepRun[], flowVariables: Record<string, string>, env: KeyValueItem[]): PreparedStep => {
  const inputs = inputsOf(node);
  const { data, warnings } = buildStepData([request, inputs.map(([, template]) => template)], done, flowVariables);
  if (!inputs.length) return { request, data, before: data, warnings };

  const lookup = buildVariableMap(env, data);
  const own = new Map(inputs.map(([name, template]) => [lower(name), interpolateString(template, lookup)]));
  // Names are case-insensitive, so an input must replace `{{ID}}` as well as `{{id}}`.
  const merged = Object.fromEntries(Object.entries(data).filter(([name]) => !own.has(lower(name))));
  inputs.forEach(([name]) => (merged[name] = own.get(lower(name))!));

  const inPath = extractPathVariableNames(request.url).filter((name) => own.has(lower(name)));
  if (!inPath.length) return { request, data: merged, before: data, warnings };
  const rows = (request.pathVariables ?? []).filter((p) => !inPath.includes(p.key));
  return {
    request: { ...request, pathVariables: [...rows, ...inPath.map((key, i) => ({ id: -1 - i, key, value: `{{${key}}}`, enabled: true }))] },
    data: merged,
    before: data,
    warnings,
  };
};

/* ------------------------------------------------------------------ */
/* Which variables a request uses                                      */
/* ------------------------------------------------------------------ */

export type VariablePlace = 'host' | 'path' | 'query' | 'header' | 'auth' | 'body';

export interface VariableUse {
  name: string;
  place: VariablePlace;
  /** A `:name` in the path with no value of its own. */
  pathVariable?: boolean;
}

/** Where the URL template's path starts: after `https://host` or a leading `{{baseUrl}}`. */
export const pathStart = (url: string): number => {
  const scheme = /^\s*[a-z][a-z0-9+.-]*:\/\//i.exec(url)?.[0].length ?? 0;
  const slash = url.indexOf('/', scheme);
  const query = url.search(/[?#]/);
  const end = slash === -1 ? url.length : slash;
  return query !== -1 && query < end ? query : end;
};

/** Every variable the request sends, and where. Scripts aren't read, and disabled rows don't count. */
export const variableUses = (request: ApiRequest): VariableUse[] => {
  const out: VariableUse[] = [];
  const add = (text: string | undefined, place: VariablePlace) =>
    extractVariableNames(text ?? '').forEach((name) => {
      if (!out.some((u) => u.place === place && lower(u.name) === lower(name))) out.push({ name, place });
    });
  const rows = (items: KeyValueItem[] | undefined, place: VariablePlace) =>
    (items ?? []).filter((i) => i.enabled !== false && i.key?.trim()).forEach((i) => add(`${i.key}\n${i.value}`, place));

  const { base, query } = splitUrl(request.url);
  const start = pathStart(base);
  add(base.slice(0, start), 'host');
  add(base.slice(start), 'path');
  for (const name of extractPathVariableNames(request.url)) {
    const row = (request.pathVariables ?? []).find((p) => p.key === name && p.enabled !== false);
    if (row?.value) add(row.value, 'path');
    else out.push({ name, place: 'path', pathVariable: true });
  }
  const params = request.queryParams.filter((p) => p.enabled && p.key);
  if (params.length) rows(params, 'query');
  else add(query, 'query');
  rows(request.headers, 'header');

  const auth = request.auth;
  if (auth.type === 'bearer' || auth.type === 'jwt') add(auth.token, 'auth');
  else if (auth.type === 'oauth2') add(auth.oauth2?.accessToken, 'auth');
  else if (auth.type === 'basic') add(`${auth.basicUser ?? ''}\n${auth.basicPass ?? ''}`, 'auth');
  else if (auth.type === 'apiKey') add(`${auth.apiKeyKey ?? ''}\n${auth.apiKeyValue ?? ''}`, 'auth');

  if (!['GET', 'HEAD'].includes(request.method)) {
    const body = request.body;
    if (body.type === 'json') add(jsoncToJson(body.jsonBody), 'body');
    else if (body.type === 'raw') add(body.rawBody, 'body');
    else if (body.type === 'graphql') add(`${body.graphqlQuery ?? ''}\n${jsoncToJson(body.graphqlVariables)}`, 'body');
    else if (body.type === 'form-data') rows(body.formData, 'body');
    else if (body.type === 'x-www-form-urlencoded') rows(body.urlEncoded, 'body');
  }
  return out;
};

/* ------------------------------------------------------------------ */
/* Checks                                                              */
/* ------------------------------------------------------------------ */

export const CHECK_TYPES: CheckType[] = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'];

/** Whether `value` is one of the four checks, with the right types. */
export const isCheck = (value: unknown): value is Check => {
  if (!value || typeof value !== 'object') return false;
  const c = value as Record<string, unknown>;
  switch (c.type) {
    case 'status':
      return Number.isInteger(c.equals) && (c.equals as number) >= 100 && (c.equals as number) <= 599;
    case 'exists':
      return typeof c.path === 'string';
    case 'type':
      return typeof c.path === 'string' && CHECK_TYPES.includes(c.is as CheckType);
    case 'equals':
      return typeof c.path === 'string' && (c.value === null || ['string', 'number', 'boolean'].includes(typeof c.value));
    default:
      return false;
  }
};

const field = (path: string) => path.trim() || 'The body';
const show = (value: unknown) => {
  const text = JSON.stringify(value) ?? 'nothing';
  return text.length > 80 ? `${text.slice(0, 80)}…` : text;
};

export const describeCheck = (check: Check): string => {
  switch (check.type) {
    case 'status':
      return `Status is ${check.equals}`;
    case 'exists':
      return `${field(check.path)} exists`;
    case 'type':
      return `${field(check.path)} is ${check.is === 'null' ? 'null' : `${/^[aeiou]/.test(check.is) ? 'an' : 'a'} ${check.is}`}`;
    case 'equals':
      return `${field(check.path)} equals ${show(check.value)}`;
  }
};

const typeName = (value: unknown): CheckType =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'number' && Number.isInteger(value) ? 'integer' : (typeof value as CheckType);

const evaluate = (check: Check, response: ApiResponse): string | null => {
  if (check.type === 'status') return response.status === check.equals ? null : `The status was ${response.status}`;
  const { found, value } = getValueAtPath(parseBody(response.body), check.path);
  if (!found) return `Nothing found at ${check.path.trim() || 'the top level'}`;
  if (check.type === 'exists') return null;
  const actual = typeName(value);
  if (check.type === 'type') return actual === check.is || (check.is === 'number' && actual === 'integer') ? null : `It was ${actual === 'null' ? 'null' : `${/^[aeiou]/.test(actual) ? 'an' : 'a'} ${actual}`}`;
  return value === check.value ? null : `It was ${show(value)}${typeof value === typeof check.value ? '' : ` (${actual}, not ${typeName(check.value)})`}`;
};

/** Run a step's checks. One this version doesn't know fails, so it can't pass by being ignored. */
export const runChecks = (node: FlowNode, response: ApiResponse): TestResult[] => {
  // Without a response, checks would only add noise to the real failure.
  if (node.checks === undefined || !response.status) return [];
  if (!Array.isArray(node.checks)) return [{ name: 'Checks', passed: false, error: 'The checks of this step could not be read. Set them again in the flow.' }];
  return (node.checks as unknown[]).map((check, i) => {
    if (!isCheck(check)) return { name: `Check ${i + 1}`, passed: false, error: 'This check could not be read. Set it again in the flow, or update SmartReq if a newer version wrote it.' };
    const error = evaluate(check, response);
    return { name: describeCheck(check), passed: !error, ...(error ? { error } : {}) };
  });
};

/** The step says which status it expects, so a 4xx isn't a failure by itself. */
export const checksStatus = (node: FlowNode): boolean => Array.isArray(node.checks) && node.checks.some((c) => isCheck(c) && c.type === 'status');

/* ------------------------------------------------------------------ */
/* Saved values and cleanup                                            */
/* ------------------------------------------------------------------ */

/** Variables saved during one run, and whether each came from a successful response. */
export interface FlowValues {
  variables: Record<string, string>;
  /** Lower-cased names. An id read out of an error response must not reach a cleanup step. */
  usable: Set<string>;
}

export const newFlowValues = (): FlowValues => ({ variables: {}, usable: new Set() });

/** Save what the step extracts. */
export const saveValues = (node: FlowNode, response: ApiResponse, values: FlowValues): { extracted: Record<string, string>; warnings: string[] } => {
  const extraction = extractVariables(node.extractions, response);
  values.variables = { ...values.variables, ...extraction.values };
  const ok = response.status >= 200 && response.status < 400;
  for (const [name, value] of Object.entries(extraction.values)) {
    // "null" is how an extracted JSON null reads; DELETE /users/null is not a cleanup.
    if (ok && value.trim() && value !== 'null') values.usable.add(lower(name));
    else values.usable.delete(lower(name));
  }
  return { extracted: extraction.values, warnings: extraction.warnings };
};

/** Thrown from beforeSend when a cleanup request still has gaps after its pre-request script ran. */
export class CleanupSkipped extends Error {}

/** The last look at a cleanup request before it goes out. */
export const checkCleanup = (final: FinalApiRequest): void => {
  const [name] = findUnresolved(final);
  if (name) throw new CleanupSkipped(`{{${name}}} has no value`);
  const [segment] = extractPathVariableNames(final.url);
  if (segment) throw new CleanupSkipped(`:${segment} has no value`);
};

/**
 * Why a cleanup step can't be sent, or null when it can. Deleting the wrong record is worse than
 * leaving one behind, so a value an earlier step should have set must really come from this run:
 * an environment's `userId` doesn't stand in for it.
 */
export const cleanupBlocked = (flow: Flow, index: number, request: ApiRequest, values: FlowValues, done: StepRun[], env: KeyValueItem[]): string | null => {
  const node = flow.nodes[index];
  const inputs = new Map(inputsOf(node).map(([name, template]) => [lower(name), template]));
  const savedBefore = new Set(flow.nodes.slice(0, index).flatMap((n) => n.extractions.map((e) => lower(e.name))));
  const lookup = buildVariableMap(env);

  const problem = (name: string, place: VariablePlace): string | null => {
    const ref = /^steps\.(\d+)/i.exec(name);
    if (ref) {
      const status = done[Number(ref[1]) - 1]?.response?.status ?? 0;
      if (status < 200 || status >= 400) return `step ${ref[1]} didn't succeed, so there is nothing to clean up`;
      const value = resolveStepRef(name, done);
      return value.ok && value.value.trim() && value.value !== 'null' ? null : `{{${name}}} has no value`;
    }
    if (savedBefore.has(lower(name))) return values.usable.has(lower(name)) ? null : `{{${name}}} was never set by an earlier step`;
    if (isDynamicVariable(name)) return null;
    const value = lookup[lower(name)];
    // A pre-request script may still set it: checkCleanup looks again once the script has run.
    if (value === undefined) return request.preRequestScript?.trim() ? null : `{{${name}}} has no value`;
    return place === 'path' && !stringifyValue(value).trim() ? `{{${name}}} is empty` : null;
  };

  // An input replaces the value a `:name` has in the saved request.
  const pathVariables = (request.pathVariables ?? []).filter((p) => !inputs.has(lower(p.key)));
  for (const use of variableUses({ ...request, pathVariables })) {
    const template = inputs.get(lower(use.name));
    if (template === undefined) {
      const found = use.pathVariable ? `:${use.name} has no value` : problem(use.name, use.place);
      if (found) return found;
      continue;
    }
    for (const name of extractVariableNames(template)) {
      const found = problem(name, use.place);
      if (found) return found;
    }
  }
  return null;
};

/** A step that didn't run, kept so `{{steps.N}}` still counts steps by their place in the flow. */
export const notRun = (nodeId: string): StepRun => ({ nodeId, status: 'skipped', extracted: {}, warnings: [] });

/* ------------------------------------------------------------------ */
/* Where a step's values come from                                     */
/* ------------------------------------------------------------------ */

export type InputSource =
  /** Saved by (or read from) an earlier step, counted from 1. */
  | { from: 'step'; step: number }
  | { from: 'environment'; empty: boolean }
  | { from: 'dynamic' }
  | { from: 'vault' }
  /** Nothing sets it before this step. `laterStep` does, but too late. */
  | { from: 'nowhere'; laterStep?: number };

export const sourceOfVariable = (nodes: FlowNode[], index: number, name: string, env: KeyValueItem[]): InputSource => {
  const key = lower(name);
  const ref = /^steps\.(\d+)/i.exec(key);
  if (ref) return Number(ref[1]) <= index && Number(ref[1]) > 0 ? { from: 'step', step: Number(ref[1]) } : { from: 'nowhere' };
  const saves = (n: FlowNode) => n.extractions.some((e) => lower(e.name) === key);
  for (let i = index - 1; i >= 0; i--) if (saves(nodes[i])) return { from: 'step', step: i + 1 };
  if (isDynamicVariable(name)) return { from: 'dynamic' };
  if (key.startsWith('vault.')) return { from: 'vault' };
  const value = buildVariableMap(env)[key];
  const later = nodes.findIndex((n, i) => i > index && saves(n));
  if (value !== undefined && (value !== '' || later === -1)) return { from: 'environment', empty: value === '' };
  return { from: 'nowhere', ...(later === -1 ? {} : { laterStep: later + 1 }) };
};

export interface StepInput {
  name: string;
  /** `:name` in the path, rather than `{{name}}`. */
  pathVariable: boolean;
  /** The step's own value for it, when it has one. */
  template?: string;
  /** One per variable that ends up in it. Empty when the value is fixed text. */
  sources: InputSource[];
}

/** What a step's request needs, and where each value will come from. The host is left out: it isn't the step's to choose. */
export const stepInputs = (nodes: FlowNode[], index: number, request: ApiRequest, env: KeyValueItem[]): StepInput[] => {
  const templates = new Map(inputsOf(nodes[index]).map(([name, template]) => [lower(name), template]));
  const pathVariables = (request.pathVariables ?? []).filter((p) => !templates.has(lower(p.key)));
  const seen = new Set<string>();
  return variableUses({ ...request, pathVariables }).flatMap((use): StepInput[] => {
    if (use.place === 'host' || seen.has(lower(use.name))) return [];
    seen.add(lower(use.name));
    const template = templates.get(lower(use.name));
    const names = template === undefined ? (use.pathVariable ? [] : [use.name]) : extractVariableNames(template);
    const sources: InputSource[] = names.map((n) => sourceOfVariable(nodes, index, n, env));
    if (template === undefined && use.pathVariable) sources.push({ from: 'nowhere' });
    return [{ name: use.name, pathVariable: !!use.pathVariable, ...(template === undefined ? {} : { template }), sources }];
  });
};

/** Plain words for a source, e.g. "from step 1". */
export const describeSource = (source: InputSource): string => {
  switch (source.from) {
    case 'step':
      return `from step ${source.step}`;
    case 'environment':
      return source.empty ? 'empty in your variables' : 'from your variables';
    case 'dynamic':
      return 'new on every send';
    case 'vault':
      return 'from the vault';
    case 'nowhere':
      return source.laterStep ? `set by step ${source.laterStep}, which runs later` : 'not set';
  }
};
