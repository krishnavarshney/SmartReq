/**
 * Contract testing: check a response against the OpenAPI 3.0/3.1 or Swagger 2 document
 * that describes it. Finds the operation by method and path template, picks the response
 * by status (exact, then 2XX-style range, then default), checks the content type and
 * validates the body against the schema. Internal $refs are resolved as they're met.
 *
 * Deliberately lenient where real-world specs are sloppy: oneOf passes when any branch
 * matches, unknown formats are ignored, and properties are open unless the schema sets
 * additionalProperties: false.
 */
import type { TestResult } from '../types';

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface ContractIssue {
  /** JSONPath-style location in the body, e.g. `$.items[2].price`. Empty for non-body issues. */
  path: string;
  message: string;
}

export interface ContractResult {
  /** e.g. `GET /users/{id}`, or null when the spec has no matching operation. */
  operation: string | null;
  /** The response key that was used: "200", "2XX" or "default". */
  responseKey?: string;
  /** False when the request isn't described by the spec (nothing to check). */
  matched: boolean;
  issues: ContractIssue[];
}

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];
const MAX_ISSUES = 25;

/* ------------------------------------------------------------------ */
/* $ref                                                                */
/* ------------------------------------------------------------------ */

const resolvePointer = (root: any, ref: string): any => {
  if (!ref.startsWith('#')) return undefined; // external refs aren't followed
  const parts = ref
    .slice(1)
    .split('/')
    .filter(Boolean)
    .map((p) => decodeURIComponent(p.replace(/~1/g, '/').replace(/~0/g, '~')));
  let node = root;
  for (const p of parts) {
    if (node == null) return undefined;
    node = node[p];
  }
  return node;
};

export const deref = (root: any, node: any, depth = 0): any => {
  let current = node;
  let hops = 0;
  while (current && typeof current === 'object' && typeof current.$ref === 'string' && hops++ < 20) {
    const target = resolvePointer(root, current.$ref);
    if (target === undefined) return undefined;
    current = target;
  }
  return depth > 50 ? undefined : current;
};

/* ------------------------------------------------------------------ */
/* Operation lookup                                                    */
/* ------------------------------------------------------------------ */

const templateSource = (template: string) =>
  template
    .split(/(\{[^}]+\})/)
    .map((part) => (/^\{[^}]+\}$/.test(part) ? '[^/]+' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('');

/** `/users/{id}` -> /^\/users\/[^/]+\/?$/ */
const templateRegex = (template: string) => new RegExp(`^${templateSource(template)}/?$`);

const basePaths = (spec: any): string[] => {
  const bases = new Set<string>();
  if (spec.swagger && typeof spec.basePath === 'string') bases.add(spec.basePath.replace(/\/+$/, ''));
  for (const server of Array.isArray(spec.servers) ? spec.servers : []) {
    if (typeof server?.url !== 'string') continue;
    // Server variables ({version}) stay as templates, which match one path segment.
    try {
      const url = server.url.replace(/\{([^}]+)\}/g, 'SRVVAR$1SRVVAR');
      bases.add(new URL(url, 'http://placeholder').pathname.replace(/SRVVAR(.+?)SRVVAR/g, '{$1}').replace(/\/+$/, ''));
    } catch {
      /* ignore */
    }
  }
  bases.add('');
  return [...bases];
};

/** The path after the server's base path, or null when it doesn't start with it. */
const stripBase = (pathname: string, base: string): string | null => {
  if (!base) return pathname;
  const m = pathname.match(new RegExp(`^${templateSource(base)}(/.*)?$`));
  return m ? m[1] || '/' : null;
};

/** Find the spec operation for a request. More literal templates win over parameterized ones. */
export const findOperation = (spec: any, method: string, url: string): { template: string; pathItem: any; operation: any } | null => {
  if (!spec?.paths || typeof spec.paths !== 'object') return null;
  let pathname: string;
  try {
    pathname = decodeURI(new URL(url).pathname);
  } catch {
    return null;
  }
  const m = method.toLowerCase();
  const candidates: { template: string; pathItem: any; operation: any; params: number }[] = [];
  const bases = basePaths(spec);
  for (const template of Object.keys(spec.paths)) {
    const pathItem = deref(spec, spec.paths[template]);
    const operation = pathItem?.[m];
    if (!operation || !METHODS.includes(m)) continue;
    const re = templateRegex(template);
    const hit = bases.some((b) => {
      const rest = stripBase(pathname, b);
      return rest !== null && re.test(rest);
    });
    // Behind a gateway the prefix often differs from `servers`: accept a match on the path's tail.
    const tail = !hit && template !== '/' && new RegExp(`(?:^|/)${templateSource(template).replace(/^\//, '')}/?$`).test(pathname);
    if (hit || tail) candidates.push({ template, pathItem, operation, params: (template.match(/\{/g) || []).length + (hit ? 0 : 100) });
  }
  candidates.sort((a, b) => a.params - b.params || b.template.length - a.template.length);
  return candidates[0] ?? null;
};

/* ------------------------------------------------------------------ */
/* Schema validation                                                   */
/* ------------------------------------------------------------------ */

const FORMATS: Record<string, RegExp> = {
  'date-time': /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(:\d{2}(\.\d+)?)?([Zz]|[+-]\d{2}:?\d{2})?$/,
  date: /^\d{4}-\d{2}-\d{2}$/,
  email: /^[^\s@]+@[^\s@]+$/,
  uuid: /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
  uri: /^[a-z][a-z0-9+.-]*:/i,
  ipv4: /^(\d{1,3}\.){3}\d{1,3}$/,
};

const typeOf = (v: unknown): string => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v);

const describeValue = (v: unknown) => {
  const s = typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v) ?? String(v);
  return s.length > 40 ? `${s.slice(0, 37)}…` : s;
};

const key = (path: string, prop: string) => (/^[A-Za-z_$][\w$]*$/.test(prop) ? `${path}.${prop}` : `${path}[${JSON.stringify(prop)}]`);

/** Validate `value` against `schema`, appending problems to `issues`. */
export const validateSchema = (root: any, schemaIn: any, value: unknown, path = '$', issues: ContractIssue[] = [], depth = 0): ContractIssue[] => {
  if (issues.length >= MAX_ISSUES || depth > 40) return issues;
  const schema = deref(root, schemaIn);
  if (schema === false) {
    issues.push({ path, message: 'is not allowed here' });
    return issues;
  }
  if (!schema || typeof schema !== 'object') return issues;
  const add = (message: string, at = path) => issues.length < MAX_ISSUES && issues.push({ path: at, message });

  if (Array.isArray(schema.allOf)) schema.allOf.forEach((s: any) => validateSchema(root, s, value, path, issues, depth + 1));
  const alternatives = schema.oneOf ?? schema.anyOf;
  if (Array.isArray(alternatives) && alternatives.length) {
    const results = alternatives.map((s: any) => validateSchema(root, s, value, path, [], depth + 1));
    if (!results.some((r: ContractIssue[]) => r.length === 0)) {
      // Report the branch that came closest, which is usually the intended one.
      const best = results.reduce((a: ContractIssue[], b: ContractIssue[]) => (b.length < a.length ? b : a));
      if (best.length) best.forEach((i: ContractIssue) => add(i.message, i.path));
      else add(`doesn't match any of the ${alternatives.length} allowed shapes`);
    }
  }

  const types: string[] = Array.isArray(schema.type) ? schema.type : schema.type ? [schema.type] : [];
  const actual = typeOf(value);
  if (value === null) {
    if (schema.nullable === true || types.includes('null') || (schema.enum && schema.enum.includes(null))) return issues;
    if (types.length || schema.properties || schema.items) add('is null, but the schema does not allow null');
    return issues;
  }
  const expected = types.filter((t) => t !== 'null');
  if (expected.length && !expected.some((t) => t === actual || (t === 'number' && actual === 'integer'))) {
    add(`should be ${expected.join(' or ')}, got ${actual} ${describeValue(value)}`);
    return issues;
  }

  if (Array.isArray(schema.enum) && !schema.enum.some((e: unknown) => JSON.stringify(e) === JSON.stringify(value))) {
    add(`should be one of ${schema.enum.map(describeValue).join(', ')}, got ${describeValue(value)}`);
  }
  if ('const' in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) add(`should be ${describeValue(schema.const)}`);

  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) add(`should be at least ${schema.minLength} characters`);
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) add(`should be at most ${schema.maxLength} characters`);
    if (typeof schema.pattern === 'string') {
      try {
        if (!new RegExp(schema.pattern, 'u').test(value)) add(`should match ${schema.pattern}`);
      } catch {
        /* pattern this engine can't compile: skip */
      }
    }
    const fmt = FORMATS[schema.format];
    if (fmt && !fmt.test(value)) add(`should be a valid ${schema.format}, got ${describeValue(value)}`);
  }

  if (typeof value === 'number') {
    const exMin = schema.exclusiveMinimum;
    const exMax = schema.exclusiveMaximum;
    if (typeof schema.minimum === 'number' && (exMin === true ? value <= schema.minimum : value < schema.minimum)) add(`should be ${exMin === true ? '>' : '>='} ${schema.minimum}`);
    if (typeof schema.maximum === 'number' && (exMax === true ? value >= schema.maximum : value > schema.maximum)) add(`should be ${exMax === true ? '<' : '<='} ${schema.maximum}`);
    if (typeof exMin === 'number' && value <= exMin) add(`should be > ${exMin}`);
    if (typeof exMax === 'number' && value >= exMax) add(`should be < ${exMax}`);
  }

  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) add(`should have at least ${schema.minItems} items`);
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) add(`should have at most ${schema.maxItems} items`);
    if (schema.items && !Array.isArray(schema.items)) value.forEach((item, i) => validateSchema(root, schema.items, item, `${path}[${i}]`, issues, depth + 1));
  }

  if (actual === 'object') {
    const obj = value as Record<string, unknown>;
    const props: Record<string, any> = schema.properties ?? {};
    for (const name of Array.isArray(schema.required) ? schema.required : []) {
      const propSchema = deref(root, props[name]);
      if (!(name in obj) && !propSchema?.writeOnly) add(`is missing required property "${name}"`);
    }
    for (const [name, v] of Object.entries(obj)) {
      if (name in props) validateSchema(root, props[name], v, key(path, name), issues, depth + 1);
      else if (schema.additionalProperties === false) add('is not in the schema (additionalProperties: false)', key(path, name));
      else if (schema.additionalProperties && typeof schema.additionalProperties === 'object')
        validateSchema(root, schema.additionalProperties, v, key(path, name), issues, depth + 1);
    }
  }
  return issues;
};

/* ------------------------------------------------------------------ */
/* Response check                                                      */
/* ------------------------------------------------------------------ */

const pickResponse = (responses: Record<string, any>, status: number): [string, any] | null => {
  const keys = Object.keys(responses || {});
  const exact = keys.find((k) => k === String(status));
  if (exact) return [exact, responses[exact]];
  const range = keys.find((k) => k.toUpperCase() === `${String(status)[0]}XX`);
  if (range) return [range, responses[range]];
  if (responses?.default) return ['default', responses.default];
  return null;
};

const isJsonType = (t: string) => /[/+]json\b/i.test(t) || t === '*/*';

export interface ResponseLike {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

/** Check one response. `url` is the URL that was actually requested. */
export const checkContract = (spec: any, method: string, url: string, response: ResponseLike): ContractResult => {
  const found = findOperation(spec, method, url);
  if (!found) return { operation: null, matched: false, issues: [] };
  const operation = `${method.toUpperCase()} ${found.template}`;
  const issues: ContractIssue[] = [];
  const picked = pickResponse(found.operation.responses, response.status);
  if (!picked) {
    const documented = Object.keys(found.operation.responses || {}).join(', ') || 'none';
    return { operation, matched: true, issues: [{ path: '', message: `Status ${response.status} isn't documented (documented: ${documented})` }] };
  }
  const [responseKey, rawResponse] = picked;
  const res = deref(spec, rawResponse) ?? {};

  // Body schema: OpenAPI 3 `content`, Swagger 2 `schema`.
  const contentType = (Object.entries(response.headers || {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] || '').split(';')[0].trim().toLowerCase();
  let schema: any;
  if (res.content && typeof res.content === 'object') {
    const types = Object.keys(res.content);
    if (!types.length) return { operation, responseKey, matched: true, issues };
    const media =
      res.content[contentType] ??
      res.content[Object.keys(res.content).find((t) => t.toLowerCase() === contentType) ?? ''] ??
      res.content[types.find((t) => t.endsWith('/*') && contentType.startsWith(t.slice(0, -1))) ?? ''] ??
      res.content['*/*'];
    if (!media) {
      issues.push({ path: '', message: `Content-Type ${contentType || '(none)'} isn't documented for ${responseKey} (documented: ${types.join(', ')})` });
      return { operation, responseKey, matched: true, issues };
    }
    schema = media.schema;
  } else schema = res.schema;
  if (!schema) return { operation, responseKey, matched: true, issues };

  let body = response.body;
  if (typeof body === 'string' && (isJsonType(contentType) || !contentType)) {
    try {
      body = body.trim() ? JSON.parse(body) : body;
    } catch {
      issues.push({ path: '', message: 'Body is not valid JSON' });
      return { operation, responseKey, matched: true, issues };
    }
  }
  validateSchema(spec, schema, body, '$', issues);
  return { operation, responseKey, matched: true, issues };
};

/** As a test result for the Tests tab / CLI reports. Null when the spec doesn't cover the request. */
export const contractTestResult = (result: ContractResult): TestResult | null => {
  if (!result.matched) return null;
  const name = `Matches the OpenAPI contract (${result.operation}${result.responseKey ? ` → ${result.responseKey}` : ''})`;
  if (!result.issues.length) return { name, passed: true };
  const shown = result.issues.slice(0, 5).map((i) => (i.path ? `${i.path} ${i.message}` : i.message));
  const more = result.issues.length > 5 ? ` (+${result.issues.length - 5} more)` : '';
  return { name, passed: false, error: `${shown.join('; ')}${more}` };
};
