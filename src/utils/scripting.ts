import { ApiResponse, HttpMethod, KeyValueItem, TestResult } from '../types';
import { DEFAULT_SCRIPT_TIMEOUT_MS, executeInSandbox, type SandboxExecutionOptions } from './scriptSandbox';

/* ------------------------------------------------------------------------- */
/* Assertions: a small, dependency-free subset of chai's BDD `expect` API.    */
/* ------------------------------------------------------------------------- */

const typeOf = (value: unknown): string => {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
};

export const deepEqual = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, i) => deepEqual(item, b[i]));
  }
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => Object.prototype.hasOwnProperty.call(b, k) && deepEqual((a as any)[k], (b as any)[k]));
};

const show = (value: unknown): string => {
  if (typeof value === 'string') return JSON.stringify(value);
  if (value === undefined) return 'undefined';
  try {
    const text = JSON.stringify(value);
    return text.length > 120 ? `${text.slice(0, 117)}...` : text;
  } catch {
    return String(value);
  }
};

class AssertionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AssertionError';
  }
}

class Assertion {
  private negated = false;
  private deepFlag = false;

  constructor(private readonly actual: any) {}

  // Language chains (no-ops, for readability).
  get to() { return this; }
  get be() { return this; }
  get been() { return this; }
  get is() { return this; }
  get that() { return this; }
  get which() { return this; }
  get and() { return this; }
  get has() { return this; }
  get have() { return this; }
  get with() { return this; }
  get at() { return this; }
  get of() { return this; }
  get same() { return this; }
  get does() { return this; }
  get not() { this.negated = !this.negated; return this; }
  get deep() { this.deepFlag = true; return this; }

  private check(pass: boolean, message: string, negatedMessage: string): this {
    if (this.negated ? pass : !pass) throw new AssertionError(this.negated ? negatedMessage : message);
    return this;
  }

  equal(expected: unknown) {
    const pass = this.deepFlag ? deepEqual(this.actual, expected) : this.actual === expected;
    return this.check(pass, `expected ${show(this.actual)} to equal ${show(expected)}`, `expected ${show(this.actual)} to not equal ${show(expected)}`);
  }
  equals(expected: unknown) { return this.equal(expected); }
  eq(expected: unknown) { return this.equal(expected); }

  eql(expected: unknown) {
    return this.check(
      deepEqual(this.actual, expected),
      `expected ${show(this.actual)} to deeply equal ${show(expected)}`,
      `expected ${show(this.actual)} to not deeply equal ${show(expected)}`
    );
  }

  a(type: string) {
    const actualType = typeOf(this.actual);
    const wanted = type.toLowerCase();
    return this.check(actualType === wanted, `expected ${show(this.actual)} to be a ${wanted}`, `expected ${show(this.actual)} not to be a ${wanted}`);
  }
  an(type: string) { return this.a(type); }

  include(subset: unknown) {
    const value = this.actual;
    let pass: boolean;
    if (Array.isArray(value)) pass = value.some((item) => deepEqual(item, subset));
    else if (typeof value === 'string') pass = value.includes(String(subset));
    else if (value && typeof value === 'object')
      pass = typeof subset === 'object' && subset !== null
        ? Object.entries(subset).every(([k, v]) => deepEqual((value as any)[k], v))
        : Object.prototype.hasOwnProperty.call(value, String(subset));
    else pass = false;
    return this.check(pass, `expected ${show(value)} to include ${show(subset)}`, `expected ${show(value)} to not include ${show(subset)}`);
  }
  includes(subset: unknown) { return this.include(subset); }
  contain(subset: unknown) { return this.include(subset); }
  contains(subset: unknown) { return this.include(subset); }

  /** Asserts the property exists (and optionally equals `value`), then continues on the property's value. */
  property(name: string, ...rest: unknown[]): Assertion {
    const value = this.actual;
    const has = value !== null && value !== undefined && typeof value === 'object' && name in value;
    if (rest.length === 0) {
      this.check(has, `expected ${show(value)} to have property '${name}'`, `expected ${show(value)} to not have property '${name}'`);
    } else {
      const propValue = has ? (value as any)[name] : undefined;
      const pass = has && (this.deepFlag ? deepEqual(propValue, rest[0]) : propValue === rest[0]);
      this.check(
        pass,
        `expected ${show(value)} to have property '${name}' of ${show(rest[0])}${has ? `, but got ${show(propValue)}` : ''}`,
        `expected ${show(value)} to not have property '${name}' of ${show(rest[0])}`
      );
    }
    return this.negated ? this : new Assertion(has ? (value as any)[name] : undefined);
  }

  lengthOf(n: number) {
    const len = this.actual?.length ?? (this.actual instanceof Map || this.actual instanceof Set ? this.actual.size : undefined);
    return this.check(len === n, `expected ${show(this.actual)} to have a length of ${n} but got ${len}`, `expected ${show(this.actual)} to not have a length of ${n}`);
  }

  above(n: number) {
    return this.check(this.actual > n, `expected ${show(this.actual)} to be above ${n}`, `expected ${show(this.actual)} to be at most ${n}`);
  }
  gt(n: number) { return this.above(n); }
  greaterThan(n: number) { return this.above(n); }

  below(n: number) {
    return this.check(this.actual < n, `expected ${show(this.actual)} to be below ${n}`, `expected ${show(this.actual)} to be at least ${n}`);
  }
  lt(n: number) { return this.below(n); }
  lessThan(n: number) { return this.below(n); }

  least(n: number) {
    return this.check(this.actual >= n, `expected ${show(this.actual)} to be at least ${n}`, `expected ${show(this.actual)} to be below ${n}`);
  }
  gte(n: number) { return this.least(n); }

  most(n: number) {
    return this.check(this.actual <= n, `expected ${show(this.actual)} to be at most ${n}`, `expected ${show(this.actual)} to be above ${n}`);
  }
  lte(n: number) { return this.most(n); }

  within(min: number, max: number) {
    const pass = this.actual >= min && this.actual <= max;
    return this.check(pass, `expected ${show(this.actual)} to be within ${min}..${max}`, `expected ${show(this.actual)} to not be within ${min}..${max}`);
  }

  oneOf(list: unknown[]) {
    const pass = list.some((item) => deepEqual(item, this.actual));
    return this.check(pass, `expected ${show(this.actual)} to be one of ${show(list)}`, `expected ${show(this.actual)} to not be one of ${show(list)}`);
  }

  match(re: RegExp) {
    return this.check(re.test(String(this.actual)), `expected ${show(this.actual)} to match ${re}`, `expected ${show(this.actual)} not to match ${re}`);
  }

  get ok() { return this.check(!!this.actual, `expected ${show(this.actual)} to be truthy`, `expected ${show(this.actual)} to be falsy`); }
  get true() { return this.check(this.actual === true, `expected ${show(this.actual)} to be true`, `expected ${show(this.actual)} to not be true`); }
  get false() { return this.check(this.actual === false, `expected ${show(this.actual)} to be false`, `expected ${show(this.actual)} to not be false`); }
  get null() { return this.check(this.actual === null, `expected ${show(this.actual)} to be null`, `expected ${show(this.actual)} to not be null`); }
  get undefined() { return this.check(this.actual === undefined, `expected ${show(this.actual)} to be undefined`, `expected value to not be undefined`); }
  get exist() {
    return this.check(this.actual !== null && this.actual !== undefined, `expected ${show(this.actual)} to exist`, `expected ${show(this.actual)} to not exist`);
  }
  get empty() {
    const v = this.actual;
    const isEmpty = v == null ? true : typeof v === 'string' || Array.isArray(v) ? v.length === 0 : typeof v === 'object' ? Object.keys(v).length === 0 : false;
    return this.check(isEmpty, `expected ${show(v)} to be empty`, `expected ${show(v)} to not be empty`);
  }
}

export const expect = (value: unknown) => new Assertion(value);

/* ------------------------------------------------------------------------- */
/* Serialization & sanitization helpers                                      */
/* ------------------------------------------------------------------------- */

const normalizeVariables = (env: Record<string, unknown>): Record<string, string> => {
  const out: Record<string, string> = {};
  Object.entries(env || {}).forEach(([k, v]) => {
    out[String(k).toLowerCase()] = typeof v === 'string' ? v : String(v);
  });
  return out;
};

const snapshotResponse = (response: ApiResponse) => ({
  status: response.status,
  statusText: response.statusText ?? '',
  headers: { ...(response.headers || {}) },
  body: response.body,
  duration: response.duration,
  ...(response.size ? { size: { ...response.size } } : {}),
  ...(response.cookies ? { cookies: response.cookies.map((c) => ({ ...c })) } : {}),
});

const sanitizeVariables = (raw: unknown, fallback: Record<string, string>): Record<string, string> => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...fallback };
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (typeof v === 'string') out[k] = v;
  }
  return out;
};

const sanitizeHeaders = (raw: unknown, fallback: KeyValueItem[]): KeyValueItem[] => {
  if (!Array.isArray(raw)) return fallback.map((h) => ({ ...h }));
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((h, i) => ({
      id: typeof h.id === 'number' && Number.isFinite(h.id) ? h.id : Date.now() + i,
      key: String(h.key ?? ''),
      value: String(h.value ?? ''),
      enabled: Boolean(h.enabled),
    }));
};

const sanitizeTestResults = (raw: unknown): TestResult[] => {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object')
    .map((r) => {
      const passed = Boolean(r.passed);
      const result: TestResult = { name: String(r.name ?? 'Test'), passed };
      if (!passed && r.error !== undefined) result.error = String(r.error);
      return result;
    });
};

export type ScriptExecutionOptions = SandboxExecutionOptions;

/* ------------------------------------------------------------------------- */
/* Test scripts                                                              */
/* ------------------------------------------------------------------------- */

/**
 * Run a test script against a response in an isolated sandbox. Pass `out` to receive
 * the variables the script set (`pm.environment.set` etc.), so a collection run can
 * hand them to the next request.
 */
export const runTestScript = async (
  script: string,
  response: ApiResponse,
  env: Record<string, any>,
  out?: { variables?: Record<string, string> },
  options: ScriptExecutionOptions = {}
): Promise<TestResult[]> => {
  const initialVars = normalizeVariables(env);
  if (!script?.trim()) {
    if (out) out.variables = { ...initialVars };
    return [];
  }

  const sandboxed = await executeInSandbox(
    {
      kind: 'test',
      script,
      response: snapshotResponse(response),
      env: initialVars,
    },
    { timeoutMs: options.timeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS }
  );

  if (!sandboxed.ok) {
    if (out) out.variables = { ...initialVars };
    return [{ name: 'Script error', passed: false, error: sandboxed.error }];
  }

  if (out) out.variables = sanitizeVariables(sandboxed.data.variables, initialVars);
  return sanitizeTestResults(sandboxed.data.results);
};

/* ------------------------------------------------------------------------- */
/* Pre-request scripts                                                       */
/* ------------------------------------------------------------------------- */

export interface PreRequestInput {
  method: HttpMethod;
  url: string;
  headers: KeyValueItem[];
  body?: string;
  /** Lower-cased variable map used for interpolation. */
  variables: Record<string, string>;
}

export interface PreRequestResult {
  method: HttpMethod;
  url: string;
  headers: KeyValueItem[];
  variables: Record<string, string>;
  error?: string;
}

/**
 * Run a pre-request script in an isolated sandbox. The script can read and set variables
 * (`pm.variables`, `pm.environment`, `pm.globals`; changes apply to this send only)
 * and edit the outgoing request (`pm.request.url`, `.method`, `.headers`).
 */
export const runPreRequestScript = async (
  script: string,
  input: PreRequestInput,
  options: ScriptExecutionOptions = {}
): Promise<PreRequestResult> => {
  const initialVars = normalizeVariables(input.variables);
  const initialHeaders = input.headers.map((h) => ({ id: h.id, key: h.key, value: h.value, enabled: h.enabled }));

  if (!script?.trim()) {
    return { method: input.method, url: input.url, headers: initialHeaders, variables: { ...initialVars } };
  }

  const sandboxed = await executeInSandbox(
    {
      kind: 'preRequest',
      script,
      input: {
        method: input.method,
        url: input.url,
        headers: initialHeaders,
        body: input.body ?? '',
        variables: initialVars,
      },
    },
    { timeoutMs: options.timeoutMs ?? DEFAULT_SCRIPT_TIMEOUT_MS }
  );

  if (!sandboxed.ok) {
    return {
      method: input.method,
      url: input.url,
      headers: initialHeaders,
      variables: { ...initialVars },
      error: sandboxed.error,
    };
  }

  const data = sandboxed.data;
  return {
    method: (typeof data.method === 'string' ? data.method : input.method) as HttpMethod,
    url: typeof data.url === 'string' ? data.url : input.url,
    headers: sanitizeHeaders(data.headers, initialHeaders),
    variables: sanitizeVariables(data.variables, initialVars),
    error: typeof data.error === 'string' ? data.error : undefined,
  };
};
