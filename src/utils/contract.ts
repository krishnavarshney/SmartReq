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
  /**
   * 'warning' marks something that couldn't be checked (e.g. a `pattern` too complex to
   * run safely). Warnings are reported but never fail the contract.
   */
  severity?: 'warning';
}

const isError = (i: ContractIssue) => i.severity !== 'warning';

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

export const MAX_PATTERN_LENGTH = 512;
export const MAX_PATTERN_INPUT_LENGTH = 10_000;
const MAX_PATTERN_CACHE_SIZE = 256;
const MAX_QUANTIFIER_BOUND = 1000;
const MAX_CONSECUTIVE_VARIABLE_QUANTIFIERS = 3;
const MAX_TOTAL_VARIABLE_QUANTIFIERS = 25;

interface GroupSummary {
  safe: boolean;
  hasVariableQuantifier: boolean;
  hasUnboundedQuantifier: boolean;
  hasRepeatingQuantifier: boolean;
  hasAlternation: boolean;
  hasLookaround: boolean;
}

/**
 * Static linear-time ReDoS safety check for untrusted OpenAPI `pattern` strings.
 * Rejects patterns with nested/catastrophic quantifiers, quantified alternations or
 * lookarounds, backreferences, adjacent unbounded quantifiers, or excessive bounds.
 */
export const isSafePattern = (pattern: string): boolean => {
  if (pattern.length > MAX_PATTERN_LENGTH) return false;
  let pos = 0;
  let totalVariableQuantifiers = 0;

  const parseQuantifier = (): { min: number; max: number } | null => {
    const ch = pattern[pos];
    let q: { min: number; max: number } | null = null;
    if (ch === '*') {
      pos++;
      q = { min: 0, max: Infinity };
    } else if (ch === '+') {
      pos++;
      q = { min: 1, max: Infinity };
    } else if (ch === '?') {
      pos++;
      q = { min: 0, max: 1 };
    } else if (ch === '{') {
      const m = pattern.slice(pos).match(/^\{(\d+)(?:,(\d*))?\}/);
      if (!m) return null;
      const min = Number(m[1]);
      const max = m[2] === undefined ? min : m[2] === '' ? Infinity : Number(m[2]);
      if (min > MAX_QUANTIFIER_BOUND || (Number.isFinite(max) && max > MAX_QUANTIFIER_BOUND) || max < min) {
        return { min: -1, max: -1 }; // signal invalid/excessive bound
      }
      pos += m[0].length;
      q = { min, max };
    }
    if (q && pattern[pos] === '?') pos++; // lazy modifier
    return q;
  };

  const skipEscape = (): boolean => {
    // `pos` points right after `\`
    if (pos >= pattern.length) return false;
    const ch = pattern[pos++];
    // Backreferences (\1..\9, \k<name>) can trigger exponential backtracking.
    if ((ch >= '1' && ch <= '9') || ch === 'k') return false;
    if ((ch === 'p' || ch === 'P' || ch === 'u') && pattern[pos] === '{') {
      const end = pattern.indexOf('}', pos + 1);
      if (end === -1) return false;
      pos = end + 1;
    }
    return true;
  };

  const skipCharClass = (): boolean => {
    // `pos` points right after `[`
    while (pos < pattern.length) {
      const ch = pattern[pos++];
      if (ch === '\\') {
        if (pos >= pattern.length) return false;
        pos++;
      } else if (ch === ']') {
        return true;
      }
    }
    return false;
  };

  const parseSequence = (inGroup: boolean): GroupSummary => {
    const summary: GroupSummary = {
      safe: true,
      hasVariableQuantifier: false,
      hasUnboundedQuantifier: false,
      hasRepeatingQuantifier: false,
      hasAlternation: false,
      hasLookaround: false,
    };
    let prevUnbounded = false;
    let consecutiveVariable = 0;

    while (pos < pattern.length) {
      const ch = pattern[pos];
      if (ch === ')') {
        if (!inGroup) summary.safe = false;
        return summary;
      }
      if (ch === '|') {
        summary.hasAlternation = true;
        prevUnbounded = false;
        consecutiveVariable = 0;
        pos++;
        continue;
      }
      // Standalone quantifier without an atom is invalid.
      if (ch === '*' || ch === '+' || ch === '?') {
        summary.safe = false;
        return summary;
      }

      let atomGroup: GroupSummary | null = null;
      if (ch === '\\') {
        pos++;
        if (!skipEscape()) {
          summary.safe = false;
          return summary;
        }
      } else if (ch === '[') {
        pos++;
        if (!skipCharClass()) {
          summary.safe = false;
          return summary;
        }
      } else if (ch === '(') {
        pos++;
        let isLookaround = false;
        if (pattern[pos] === '?') {
          pos++;
          if (pattern[pos] === '=' || pattern[pos] === '!') {
            isLookaround = true;
            pos++;
          } else if (pattern[pos] === '<' && (pattern[pos + 1] === '=' || pattern[pos + 1] === '!')) {
            isLookaround = true;
            pos += 2;
          } else if (pattern[pos] === '<') {
            const end = pattern.indexOf('>', pos + 1);
            if (end === -1) {
              summary.safe = false;
              return summary;
            }
            pos = end + 1;
          } else if (pattern[pos] === ':') {
            pos++;
          } else {
            // Modifier group e.g. (?i:...)
            const colon = pattern.indexOf(':', pos);
            if (colon === -1) {
              summary.safe = false;
              return summary;
            }
            pos = colon + 1;
          }
        }
        atomGroup = parseSequence(true);
        if (!atomGroup.safe || pattern[pos] !== ')') {
          summary.safe = false;
          return summary;
        }
        pos++;
        if (isLookaround) atomGroup.hasLookaround = true;
      } else if (ch === '^' || ch === '$') {
        prevUnbounded = false;
        consecutiveVariable = 0;
        pos++;
        continue;
      } else {
        pos++;
      }

      const q = parseQuantifier();
      if (q && q.min === -1) {
        summary.safe = false;
        return summary;
      }

      if (q) {
        const isVariable = q.min !== q.max;
        const isUnbounded = !Number.isFinite(q.max);
        const isRepeating = q.max > 1;

        if (isVariable) {
          totalVariableQuantifiers++;
          consecutiveVariable++;
          if (totalVariableQuantifiers > MAX_TOTAL_VARIABLE_QUANTIFIERS || consecutiveVariable > MAX_CONSECUTIVE_VARIABLE_QUANTIFIERS) {
            summary.safe = false;
            return summary;
          }
        } else {
          consecutiveVariable = 0;
        }

        if (isUnbounded) {
          if (prevUnbounded) {
            summary.safe = false;
            return summary;
          }
          prevUnbounded = true;
        } else {
          prevUnbounded = false;
        }

        if (atomGroup) {
          // Reject nested quantifiers, quantified alternations, and quantified lookarounds.
          if (isUnbounded && (atomGroup.hasVariableQuantifier || atomGroup.hasRepeatingQuantifier || atomGroup.hasAlternation || atomGroup.hasLookaround)) {
            summary.safe = false;
            return summary;
          }
          if (isRepeating && (atomGroup.hasUnboundedQuantifier || atomGroup.hasLookaround)) {
            summary.safe = false;
            return summary;
          }
          if (q.max > 4 && (atomGroup.hasVariableQuantifier || atomGroup.hasAlternation)) {
            summary.safe = false;
            return summary;
          }
        }

        if (isVariable) summary.hasVariableQuantifier = true;
        if (isUnbounded) summary.hasUnboundedQuantifier = true;
        if (isRepeating) summary.hasRepeatingQuantifier = true;
      } else {
        prevUnbounded = false;
        consecutiveVariable = 0;
      }

      if (atomGroup) {
        if (atomGroup.hasVariableQuantifier) summary.hasVariableQuantifier = true;
        if (atomGroup.hasUnboundedQuantifier) summary.hasUnboundedQuantifier = true;
        if (atomGroup.hasRepeatingQuantifier) summary.hasRepeatingQuantifier = true;
        if (atomGroup.hasAlternation) summary.hasAlternation = true;
        if (atomGroup.hasLookaround) summary.hasLookaround = true;
      }
    }

    if (inGroup) summary.safe = false; // unclosed group
    return summary;
  };

  return parseSequence(false).safe;
};

const patternCache = new Map<string, RegExp | null>();

const compileSafePattern = (pattern: string): RegExp | null => {
  if (patternCache.has(pattern)) return patternCache.get(pattern) ?? null;
  let compiled: RegExp | null = null;
  if (isSafePattern(pattern)) {
    try {
      compiled = new RegExp(pattern, 'u');
    } catch {
      compiled = null;
    }
  }
  if (patternCache.size >= MAX_PATTERN_CACHE_SIZE) {
    const oldest = patternCache.keys().next().value;
    if (oldest !== undefined) patternCache.delete(oldest);
  }
  patternCache.set(pattern, compiled);
  return compiled;
};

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
  // One warning per distinct message: an array of 500 items sharing a skipped pattern is one note, not 500.
  const warn = (message: string, at = path) => {
    if (issues.length < MAX_ISSUES && !issues.some((i) => i.severity === 'warning' && i.message === message)) {
      issues.push({ path: at, message, severity: 'warning' });
    }
  };

  if (Array.isArray(schema.allOf)) schema.allOf.forEach((s: any) => validateSchema(root, s, value, path, issues, depth + 1));
  const alternatives = schema.oneOf ?? schema.anyOf;
  if (Array.isArray(alternatives) && alternatives.length) {
    const results: ContractIssue[][] = alternatives.map((s: any) => validateSchema(root, s, value, path, [], depth + 1));
    const errorCount = (r: ContractIssue[]) => r.filter(isError).length;
    const passing = results.find((r) => errorCount(r) === 0);
    if (passing) {
      passing.forEach((i) => warn(i.message, i.path));
    } else {
      // Report the branch that came closest, which is usually the intended one.
      const best = results.reduce((a, b) => (errorCount(b) < errorCount(a) ? b : a));
      const bestErrors = best.filter(isError);
      if (bestErrors.length) bestErrors.forEach((i) => add(i.message, i.path));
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
  // `type: null` alone leaves nothing in `expected`, and still rules every other value out.
  if (types.length && !expected.some((t) => t === actual || (t === 'number' && actual === 'integer'))) {
    add(`should be ${expected.join(' or ') || 'null'}, got ${actual} ${describeValue(value)}`);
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
      if (value.length > MAX_PATTERN_INPUT_LENGTH) {
        warn(`pattern ${schema.pattern} not checked (value is over ${MAX_PATTERN_INPUT_LENGTH} characters)`);
      } else {
        const re = compileSafePattern(schema.pattern);
        if (!re) warn(`pattern ${schema.pattern} not checked (too complex to run safely)`);
        else if (!re.test(value)) add(`should match ${schema.pattern}`);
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
  const errors = result.issues.filter(isError);
  const warnings = result.issues.length - errors.length;
  if (!errors.length) {
    // Say so when part of the contract was skipped, so a green check doesn't overclaim.
    const note = warnings ? ` (${warnings} ${warnings === 1 ? 'pattern' : 'patterns'} not checked)` : '';
    return { name: `${name}${note}`, passed: true };
  }
  const shown = errors.slice(0, 5).map((i) => (i.path ? `${i.path} ${i.message}` : i.message));
  const more = errors.length > 5 ? ` (+${errors.length - 5} more)` : '';
  return { name, passed: false, error: `${shown.join('; ')}${more}` };
};
