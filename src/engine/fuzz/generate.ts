/**
 * Turns an operation and a working request into cases: values the spec allows, values that break
 * exactly one of its rules, and one with the credentials taken out. Pure, and the same for the
 * same seed: case N doesn't depend on how many cases are asked for.
 */
import type { ApiRequest, FinalApiRequest } from '../../types';
import { deref, findOperation, validateSchema, type ContractIssue } from '../../utils/contract';
import { isForbiddenHeader, parseQueryString, safeDecode, splitUrl } from '../../utils/http-data';
import { isSecretName } from '../../utils/secrets';
import { applyToBody, jsonBodyOf, readSegment } from './apply';
import { createRandom, type Random } from './random';
import {
  allowedScalars,
  brokenScalars,
  flatten,
  isObject,
  isReadOnly,
  items,
  MAX_ITEMS,
  MAX_PARAM_TEXT,
  NONE,
  passesExtraRules,
  requestSpec,
  sample,
  SPECIAL_TEXT,
  UNICODE_TEXT,
  type Schema,
  type Skip,
  type Value,
} from './schema';
import { planWithoutAuth, securityOf } from './security';
import type { BodyPath, CaseKind, Change, FuzzCase } from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */

const MAX_FIELD_DEPTH = 6;
const MAX_CANDIDATES = 3000;

export interface Plan {
  /** `POST /users`, when a spec describes the request. */
  operation?: string;
  hasSpec: boolean;
  /** The document that describes the request. */
  spec?: Schema;
  cases: FuzzCase[];
  notes: string[];
  notGenerated: Record<string, number>;
}

interface Candidate {
  kind: Exclude<CaseKind, 'auth'>;
  /** Values for the same field compete for a turn. */
  field: string;
  changes: Change[];
}

interface Param {
  in: 'query' | 'path' | 'header';
  name: string;
  schema: any;
  required: boolean;
  /** How an array is written: repeated, or joined with this. */
  join?: string;
  current?: string | string[];
  fromEnd: number;
  template: string;
}

/* ------------------------------------------------------------------ */
/* Words                                                               */
/* ------------------------------------------------------------------ */

const fieldName = (path: BodyPath) => path.reduce<string>((acc, p) => (typeof p === 'number' ? `${acc}[${p}]` : acc ? `${acc}.${p}` : p), '');
const ruleField = (path: BodyPath) => fieldName(path).replace(/\[\d+\]/g, '[]') || '(body)';
const quote = (path: BodyPath) => (path.length ? `"${fieldName(path)}"` : 'the body');
const show = (value: unknown) => {
  const text = JSON.stringify(value);
  return text.length > 60 ? `${text.slice(0, 57)}…` : text;
};
const TYPE_WORDS: Record<string, string> = { string: 'text', integer: 'a whole number', number: 'a number', boolean: 'true or false', array: 'a list', object: 'an object' };
const typeWords = (types: string[]) => types.map((t) => TYPE_WORDS[t] ?? t).join(' or ');

/* ------------------------------------------------------------------ */
/* Bodies                                                              */
/* ------------------------------------------------------------------ */

/** Values of another type, for a field that has these types. */
const wrongTypes = (types: string[]): Value[] => {
  if (!types.length) return [];
  const has = (t: string) => types.includes(t);
  const out: Value[] = [];
  if (!has('string')) out.push({ value: 'text', rule: 'type-text', words: `text instead of ${typeWords(types)}` });
  if (!has('number') && !has('integer')) out.push({ value: 12345, rule: 'type-number', words: `a number instead of ${typeWords(types)}` });
  if (has('integer') && !has('number')) out.push({ value: 1.5, rule: 'type-fraction', words: '1.5 instead of a whole number' });
  if (!has('object') && !has('array')) out.push({ value: {}, rule: 'type-object', words: `an object instead of ${typeWords(types)}` });
  if (has('object') && !has('array')) out.push({ value: [], rule: 'type-list', words: 'a list instead of an object' });
  return out;
};

const bodyCandidates = (root: Schema, schema: any, body: unknown, rng: Random, skip: Skip): Candidate[] => {
  const out: Candidate[] = [];

  /**
   * @param value What's there now, or a generated stand-in for a field the saved body leaves out.
   * @param holder For a stand-in: the change that adds it, so nested values are set inside it.
   */
  const visit = (raw: any, value: unknown, path: BodyPath, required: boolean, depth: number, holder?: { path: BodyPath; value: unknown }) => {
    if (out.length > MAX_CANDIDATES) return;
    const flat = flatten(root, raw, value);
    const field = `body:${ruleField(path)}`;
    const add = (kind: Candidate['kind'], v: Value) => {
      const label = v.words ? `${quote(path)} is ${v.words}` : `${quote(path)} is ${show(v.value)}`;
      const at = holder ? holder.path : path;
      const whole = holder ? applyToBody(holder.value, [{ in: 'body', path: path.slice(holder.path.length), op: 'set', value: v.value, rule: '', label: '' }]) : v.value;
      out.push({ kind, field, changes: [{ in: 'body', path: at, op: 'set', value: whole, rule: `${field}:${v.rule}`, label }] });
    };
    const addRemoval = (kind: Candidate['kind']) => {
      const base = { rule: `${field}:missing`, label: `${quote(path)} is missing` };
      if (!holder) out.push({ kind, field, changes: [{ in: 'body', path, op: 'remove', ...base }] });
      else out.push({ kind, field, changes: [{ in: 'body', path: holder.path, op: 'set', value: applyToBody(holder.value, [{ in: 'body', path: path.slice(holder.path.length), op: 'remove', ...base }]), ...base }] });
    };

    if (path.length && typeof path[path.length - 1] === 'string') {
      // A stand-in's optional fields are only there while they're being looked at.
      if (required) addRemoval('invalid');
      else if (!holder) addRemoval('valid');
    }
    if (flat.nullable) add('valid', { value: null, rule: 'null' });
    else if (flat.types.length) add('invalid', { value: null, rule: 'null' });
    wrongTypes(flat.types).forEach((v) => add('invalid', v));
    if (flat.opaque) skip('a field with rules that can\'t be checked here');
    if (!flat.opaque) allowedScalars(flat, rng, skip).forEach((v) => add('valid', v));
    brokenScalars(flat, skip).forEach((v) => add('invalid', v));

    const s = flat.schema;
    if (Array.isArray(value)) {
      const counts: [number | undefined, CaseKind, string, string][] = [
        [s.minItems || 0, 'valid', s.minItems ? 'fewest' : 'empty', ''],
        [s.maxItems, 'valid', 'most', ''],
        [s.minItems > 0 ? s.minItems - 1 : undefined, 'invalid', 'too-few', ` (minimum ${s.minItems})`],
        [typeof s.maxItems === 'number' ? s.maxItems + 1 : undefined, 'invalid', 'too-many', ` (maximum ${s.maxItems})`],
      ];
      for (const [count, kind, rule, more] of counts) {
        if (count === undefined || (kind === 'valid' && flat.opaque)) continue;
        if (count > MAX_ITEMS) {
          skip('a list too long to send');
          continue;
        }
        const list = items(root, s, count);
        if (list === NONE) skip('a list whose items can\'t be made up');
        else add(kind as 'valid' | 'invalid', { value: list, rule, words: count ? `a list of ${count} item${count === 1 ? '' : 's'}${more}` : `an empty list${more}` });
      }
      if (s.items && !Array.isArray(s.items) && depth < MAX_FIELD_DEPTH && s.maxItems !== 0) {
        const item = value.length ? value[0] : sample(root, s.items);
        if (item === NONE) skip('a list whose items can\'t be made up');
        else if (value.length) visit(s.items, item, [...path, 0], true, depth + 1, holder);
        else visit(s.items, item, [...path, 0], true, depth + 1, { path: holder?.path ?? path, value: holder ? applyToBody(holder.value, [{ in: 'body', path: path.slice(holder.path.length), op: 'set', value: [item], rule: '', label: '' }]) : [item] });
      }
    }
    if (isObject(value)) {
      if (s.additionalProperties === false && !flat.opaque) {
        const name = 'unexpected_field';
        const at: BodyPath = [...path, name];
        const change = { path: at, rule: `${field}:extra`, label: `${path.length ? `${quote(path)} has` : 'there is'} a field the spec doesn't allow` };
        if (!holder) out.push({ kind: 'invalid', field, changes: [{ in: 'body', op: 'set', value: 'text', ...change }] });
      }
      if (depth >= MAX_FIELD_DEPTH) return;
      for (const [name, prop] of Object.entries<any>(s.properties ?? {})) {
        if (isReadOnly(root, prop)) continue;
        const at: BodyPath = [...path, name];
        const needed = (s.required ?? []).includes(name);
        if (Object.prototype.hasOwnProperty.call(value, name)) {
          visit(prop, value[name], at, needed, depth + 1, holder);
          continue;
        }
        const stand = sample(root, prop);
        if (stand === NONE) {
          skip('an optional field whose value can\'t be made up');
          continue;
        }
        const inner = holder ? { path: holder.path, value: applyToBody(holder.value, [{ in: 'body', path: at.slice(holder.path.length), op: 'set', value: stand, rule: '', label: '' }]) } : { path: at, value: stand };
        visit(prop, stand, at, needed, depth + 1, inner);
      }
    }
  };
  visit(schema, body, [], true, 0);
  return out;
};

/** Without a schema: the usual awkward values for whatever is in the saved body. */
const probeBody = (body: unknown): Candidate[] => {
  const out: Candidate[] = [];
  const visit = (value: unknown, path: BodyPath, depth: number) => {
    const field = `body:${ruleField(path)}`;
    const add = (v: unknown, rule: string, words?: string) =>
      out.push({ kind: 'probe', field, changes: [{ in: 'body', path, op: 'set', value: v, rule: `${field}:${rule}`, label: `${quote(path)} is ${words ?? show(v)}` }] });
    if (path.length && typeof path[path.length - 1] === 'string') out.push({ kind: 'probe', field, changes: [{ in: 'body', path, op: 'remove', rule: `${field}:missing`, label: `${quote(path)} is missing` }] });
    if (value !== null) add(null, 'null');
    if (typeof value === 'string') {
      add('', 'empty', 'empty');
      add('x'.repeat(1000), 'long', '1,000 characters long');
      add(UNICODE_TEXT, 'unicode');
      add(SPECIAL_TEXT, 'quotes');
      add(12345, 'type-number', 'a number instead of text');
    } else if (typeof value === 'number') {
      [[0, 'zero'], [-1, 'negative'], [2147483647, 'large'], [1.5, 'fraction']].forEach(([v, r]) => add(v, r as string));
      add('text', 'type-text', 'text instead of a number');
    } else if (typeof value === 'boolean') {
      add(!value, String(!value));
      add('text', 'type-text', 'text instead of true or false');
    } else if (Array.isArray(value)) {
      add([], 'empty', 'an empty list');
      add('text', 'type-text', 'text instead of a list');
      if (value.length && depth < MAX_FIELD_DEPTH) visit(value[0], [...path, 0], depth + 1);
    } else if (isObject(value)) {
      add({}, 'empty', 'an empty object');
      add([], 'type-list', 'a list instead of an object');
      if (depth < MAX_FIELD_DEPTH) Object.entries(value).forEach(([k, v]) => out.length < MAX_CANDIDATES && visit(v, [...path, k], depth + 1));
    }
  };
  visit(body, [], 0);
  return out;
};

/* ------------------------------------------------------------------ */
/* Parameters                                                          */
/* ------------------------------------------------------------------ */

const bodySchemaOf = (spec: Schema, operation: any, pathItem: any): any => {
  const media = deref(spec, operation.requestBody)?.content;
  if (isObject(media)) {
    const type = Object.keys(media).find((t) => /[/+]json\b/i.test(t)) ?? (media['*/*'] ? '*/*' : undefined);
    return type ? (media[type] as Schema)?.schema : undefined;
  }
  return parametersOf(spec, operation, pathItem).find((p) => p.in === 'body')?.schema;
};

const parametersOf = (spec: Schema, operation: any, pathItem: any): any[] => {
  const byKey = new Map<string, any>();
  // The operation's own definition replaces the path's.
  for (const raw of [...(pathItem?.parameters ?? []), ...(operation?.parameters ?? [])]) {
    const p = deref(spec, raw);
    if (isObject(p) && typeof p.name === 'string') byKey.set(`${p.in}:${p.name}`, p);
  }
  return [...byKey.values()];
};

/** A parameter's text as the type its schema asks for. Text that isn't one stays text, and fails the check. */
const typed = (root: Schema, schema: any, text: string): unknown => {
  const { types } = flatten(root, schema);
  if (types.includes('string')) return text;
  if (types.some((t) => t === 'integer' || t === 'number') && /^-?\d+(\.\d+)?$/.test(text)) return Number(text);
  if (types.includes('boolean') && /^(true|false)$/.test(text)) return text === 'true';
  return text;
};

const typedParam = (root: Schema, p: Param, value: string | string[]): unknown => {
  if (!flatten(root, p.schema).types.includes('array')) return typed(root, p.schema, Array.isArray(value) ? value[0] : value);
  const list = Array.isArray(value) ? value : p.join ? value.split(p.join) : [value];
  const itemSchema = flatten(root, p.schema).schema.items;
  return list.map((v) => typed(root, itemSchema, v));
};

const CASE_FREE = new Set(['accept', 'content-type', 'authorization']);

const readParams = (root: Schema, found: NonNullable<ReturnType<typeof findOperation>>, final: FinalApiRequest, isCredential: (where: string, name: string) => boolean, skip: Skip): Param[] => {
  const { base, query } = splitUrl(final.url);
  const pairs = parseQueryString(query);
  const templates = found.template.replace(/\/+$/, '').split('/').slice(1).reverse();
  const segments = new URL(base).pathname.replace(/\/+$/, '').split('/').reverse();
  return parametersOf(root, found.operation, found.pathItem).flatMap((p): Param[] => {
    if (!['query', 'path', 'header'].includes(p.in)) {
      if (p.in === 'cookie' || p.in === 'formData') skip(p.in === 'cookie' ? 'a cookie parameter' : 'a form field');
      return [];
    }
    if (isCredential(p.in, p.name) || (p.in === 'header' && (CASE_FREE.has(p.name.toLowerCase()) || isForbiddenHeader(p.name)))) return [];
    // Swagger 2 puts the rules on the parameter itself.
    const { name: _n, in: _i, required: _r, description: _d, ...inline } = p;
    const schema = p.schema ?? (p.content ? undefined : inline);
    const flat = flatten(root, schema);
    if (!schema || flat.types.includes('object')) {
      skip('a parameter written as an object');
      return [];
    }
    const isArray = flat.types.includes('array');
    const joined = p.explode === false || (p.type === 'array' && p.collectionFormat !== 'multi') || p.in !== 'query';
    const join = isArray && joined ? ({ pipeDelimited: '|', pipes: '|', spaceDelimited: ' ', ssv: ' ', tsv: '\t' }[(p.style ?? p.collectionFormat) as string] ?? ',') : undefined;
    const param: Param = { in: p.in, name: p.name, schema, required: p.required === true || p.in === 'path', join, fromEnd: 0, template: '' };
    if (p.in === 'query') {
      const values = pairs.filter((q) => q.key === p.name).map((q) => q.value);
      if (values.length) param.current = values.length > 1 ? values : values[0];
    } else if (p.in === 'header') param.current = final.headers.find((h) => h.enabled && h.key.trim().toLowerCase() === p.name.toLowerCase())?.value;
    else {
      const at = templates.findIndex((t) => t.includes(`{${p.name}}`));
      const value = at < 0 || segments[at] === undefined ? undefined : readSegment(templates[at], segments[at])?.[p.name];
      if (value === undefined) return [];
      Object.assign(param, { current: safeDecode(value), fromEnd: at, template: templates[at] });
    }
    return [param];
  });
};

const paramChange = (p: Param, value: string | string[] | undefined, rule: string, label: string): Change => {
  const info = { name: p.name, rule: `${p.in}:${p.name}:${rule}`, label };
  if (p.in === 'path') return { in: 'path', value: value as string, fromEnd: p.fromEnd, template: p.template, ...info };
  if (p.in === 'header') return { in: 'header', value: value as string | undefined, ...info };
  return { in: 'query', value, ...info };
};

const paramCandidates = (root: Schema, p: Param, rng: Random, skip: Skip): Candidate[] => {
  const out: Candidate[] = [];
  const field = `${p.in}:${p.name}`;
  const add = (kind: Candidate['kind'], value: string | string[] | undefined, rule: string, words?: string) => {
    const text = Array.isArray(value) ? value.join(', ') : value;
    if (text !== undefined) {
      if (p.in === 'path' && (!text || text === '.' || text === '..')) return;
      // Header values: visible ASCII, and nothing at the ends that would be trimmed.
      if (p.in === 'header' && !/^[!-~]([ -~]*[!-~])?$/.test(text)) return;
      if (text.length > MAX_PARAM_TEXT) return skip('a parameter too long for a URL or header');
    }
    // Written as it appears in a URL, so it can be recognised in a log.
    const short = text !== undefined && text.length <= 60;
    const label = value === undefined ? `"${p.name}" is missing` : words || !short ? `"${p.name}" is ${words ?? `${text!.length} characters long`}` : p.in === 'header' ? `${p.name}: ${text}` : `${p.name}=${text}`;
    out.push({ kind, field, changes: [paramChange(p, value, rule, label)] });
  };

  const flat = flatten(root, p.schema);
  if (p.in !== 'path') add(p.required ? 'invalid' : 'valid', undefined, 'missing');
  if (flat.opaque) {
    skip('a parameter with rules that can\'t be checked here');
    return out;
  }
  if (flat.types.includes('array')) {
    const itemSchema = flat.schema.items;
    const one = flatten(root, itemSchema);
    const wrap = (v: unknown): string | string[] => (p.join ? String(v) : [String(v)]);
    const safe = (v: unknown) => !p.join || !String(v).includes(p.join);
    allowedScalars(one, rng, skip, MAX_PARAM_TEXT).forEach((v) => p.in !== 'path' && safe(v.value) && add('valid', wrap(v.value), v.rule));
    brokenScalars(one, skip, MAX_PARAM_TEXT).forEach((v) => safe(v.value) && add('invalid', wrap(v.value), v.rule));
    const { minItems, maxItems } = flat.schema;
    for (const [count, kind, rule] of [[maxItems, 'valid', 'most'], [typeof maxItems === 'number' ? maxItems + 1 : undefined, 'invalid', 'too-many'], [minItems > 1 ? minItems - 1 : undefined, 'invalid', 'too-few']] as const) {
      if (typeof count !== 'number' || (p.in === 'path' && kind === 'valid')) continue;
      const list = items(root, flat.schema, count);
      if (list === NONE || !list.every(safe)) skip('a list whose items can\'t be made up');
      else add(kind, p.join ? list.map(String).join(p.join) : list.map(String), rule, `a list of ${count} items`);
    }
    return out;
  }
  const broken = brokenScalars(flat, skip, MAX_PARAM_TEXT);
  // Everything in a URL is text, so only text that can't be read as the right type is wrong.
  if (flat.types.length && !flat.types.includes('string') && !flat.schema.enum) {
    broken.push({ value: 'text', rule: 'type-text' });
    if (flat.types.includes('integer') && !flat.types.includes('number')) broken.push({ value: '1.5', rule: 'type-fraction' });
  }
  broken.forEach((v) => add('invalid', String(v.value), v.rule, v.words));
  // A made-up ID only gives a 404, so a path keeps its saved value unless a rule is being broken.
  if (p.in !== 'path') allowedScalars(flat, rng, skip, MAX_PARAM_TEXT).forEach((v) => v.value !== null && add('valid', String(v.value), v.rule, v.words));
  return out;
};

const probeParams = (final: FinalApiRequest, skipName: (name: string) => boolean): Candidate[] =>
  parseQueryString(splitUrl(final.url).query)
    .filter((q, i, all) => !skipName(q.key) && all.findIndex((o) => o.key === q.key) === i)
    .flatMap(({ key }) => {
      const p: Param = { in: 'query', name: key, schema: {}, required: false, fromEnd: 0, template: '' };
      const values: [string | undefined, string, string?][] = [[undefined, 'missing'], ['', 'empty', 'empty'], ['-1', 'negative'], ['0', 'zero'], ['text', 'text'], ['99999999999', 'large'], [UNICODE_TEXT, 'unicode'], [SPECIAL_TEXT, 'quotes'], ['x'.repeat(500), 'long', '500 characters long']];
      return values.map(([value, rule, words]): Candidate => ({
        kind: 'probe',
        field: `query:${key}`,
        changes: [paramChange(p, value, rule, value === undefined ? `"${key}" is missing` : words ? `"${key}" is ${words}` : `${key}=${value}`)],
      }));
    });

/* ------------------------------------------------------------------ */
/* Putting cases together                                              */
/* ------------------------------------------------------------------ */

const overlaps = (a: Change, b: Change): boolean => {
  if (a.in !== b.in) return a.in === 'auth' || b.in === 'auth';
  if (a.in === 'body' && b.in === 'body') {
    const n = Math.min(a.path.length, b.path.length);
    return a.path.slice(0, n).every((p, i) => p === b.path[i]);
  }
  return a.in === 'auth' || (a as { name: string }).name === (b as { name: string }).name;
};

const distinct = (issues: ContractIssue[]) => new Set(issues.filter((i) => i.severity !== 'warning').map((i) => `${i.path}\u0000${i.message}`)).size;

/**
 * @param final The saved request as built: cases are chosen from what's in it.
 */
export const planCases = (input: { key: string; request: ApiRequest; final: FinalApiRequest; specs: Schema[]; seed: number; maxCases: number }): Plan => {
  const { request, final, maxCases } = input;
  const rng = createRandom(input.seed, input.key);
  const notes: string[] = [];
  const notGenerated: Record<string, number> = {};
  const skip: Skip = (reason) => {
    notGenerated[reason] = (notGenerated[reason] ?? 0) + 1;
  };
  let found: ReturnType<typeof findOperation> = null;
  let source: Schema | undefined;
  for (const spec of input.specs) {
    found = findOperation(spec, final.method, final.url);
    if (found) {
      source = spec;
      break;
    }
  }
  const root = source ? requestSpec(source) : {};
  if (source) found = findOperation(root, final.method, final.url);

  const body = jsonBodyOf(request, final);
  if (final.body !== undefined && final.body !== '' && body === undefined) notes.push('Only JSON bodies are changed, so this request\'s body was sent as saved.');

  const security = found ? securityOf(root, found.operation) : undefined;
  const isCredential = (where: string, name: string) =>
    isSecretName(name) || (where === 'header' && !!security?.headers.has(name.toLowerCase())) || (where === 'query' && !!security?.query.has(name)) || (request.auth.type === 'apiKey' && request.auth.apiKeyKey === name);

  const params = found ? readParams(root, found, final, isCredential, skip) : [];
  const bodySchema = found && body !== undefined ? bodySchemaOf(root, found.operation, found.pathItem) : undefined;

  /** Every rule the request breaks with these changes in. */
  const issuesWith = (changes: Change[]): { count: number; extra: boolean; first?: string } => {
    let count = 0;
    let extra = true;
    let first: string | undefined;
    const note = (issues: ContractIssue[], prefix = '') => {
      const n = distinct(issues);
      if (n) first ??= `${prefix}${issues.find((i) => i.severity !== 'warning')!.path} ${issues.find((i) => i.severity !== 'warning')!.message}`.trim();
      count += n;
    };
    for (const p of params) {
      const change = changes.find((c) => c.in === p.in && c.name === p.name) as { value?: string | string[] } | undefined;
      const value = change ? change.value : p.current;
      if (value === undefined) {
        if (p.required) note([{ path: '', message: `"${p.name}" is missing` }]);
        continue;
      }
      const real = typedParam(root, p, value);
      note(validateSchema(root, p.schema, real), `"${p.name}" `);
      extra &&= passesExtraRules(root, p.schema, real);
    }
    if (bodySchema) {
      const next = applyToBody(body, changes);
      note(validateSchema(root, bodySchema, next));
      extra &&= passesExtraRules(root, bodySchema, next);
    }
    return { count, extra, first };
  };

  const candidates: Candidate[] = [];
  const base = issuesWith([]);
  if (base.count) notes.push(`The saved request doesn't match its spec (${base.first}), so only crashes, timeouts and broken responses are looked for.`);
  for (const p of params) candidates.push(...paramCandidates(root, p, rng, skip));
  if (bodySchema) candidates.push(...bodyCandidates(root, bodySchema, body, rng, skip));
  else if (body !== undefined) candidates.push(...probeBody(body));
  const described = new Set(params.map((p) => p.name));
  candidates.push(...probeParams(final, (name) => described.has(name) || isCredential('query', name)));

  const allowed = (kind: CaseKind, changes: Change[]): boolean => {
    if (kind === 'probe' || base.count) return true;
    const { count, extra } = issuesWith(changes);
    // Extra rules only matter when the saved request follows them itself.
    if (base.extra && !extra) return false;
    return kind === 'valid' ? count === 0 : count === 1;
  };
  const seen = new Set<string>();
  /** Two changes with the same effect are one case, whatever they're called. */
  const isNew = (changes: Change[]) => {
    const key = JSON.stringify(changes.map(({ rule: _r, label: _l, ...effect }) => effect));
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  };

  const byField = new Map<string, Candidate[]>();
  const usable: Candidate[] = [];
  for (const c of candidates) {
    if (!allowed(c.kind, c.changes) || !isNew(c.changes)) continue;
    const kept = base.count ? { ...c, kind: 'probe' as const } : c;
    usable.push(kept);
    (byField.get(kept.field) ?? byField.set(kept.field, []).get(kept.field)!).push(kept);
  }
  // Fields take turns, so a field with many values can't crowd out the others.
  const queues = rng.shuffle([...byField.values()]).map((list) => rng.shuffle(list));
  const singles: Candidate[] = [];
  for (let i = 0; singles.length < usable.length; i++) for (const q of queues) if (q[i]) singles.push(q[i]);

  const cases: FuzzCase[] = [];
  const push = (kind: CaseKind, changes: Change[], broken = 0) => cases.push({ n: cases.length + 1, kind, changes, ...(kind === 'invalid' ? { broken } : {}) });

  if (security?.required) {
    const plan = planWithoutAuth(security, request, final, body, {
      headers: params.filter((p) => p.in === 'header').map((p) => p.name),
      query: params.filter((p) => p.in === 'query').map((p) => p.name),
    });
    if ('reason' in plan) notes.push(plan.reason);
    else push('auth', [{ in: 'auth', ...plan, rule: 'auth:removed', label: 'the credentials are removed' }]);
  }

  const harmless = usable.filter((c) => c.kind !== 'invalid');
  // Bugs that need two values usually need an unusual state of each: a flag, a choice, something
  // left out or empty. There are few of those, so every pair gets its turn before the random mixes.
  const states = harmless.filter((c) => /:(missing|true|false|null|empty|zero|enum-.*)$/.test(c.changes[0].rule)).slice(0, 60);
  const pairs = rng.shuffle(states.flatMap((a, i) => states.slice(i + 1).flatMap((b) => (overlaps(a.changes[0], b.changes[0]) ? [] : [[a, b]]))));
  const pair = (): boolean => {
    for (let p = pairs.pop(); p; p = pairs.pop()) {
      const kind = p.some((c) => c.kind === 'probe') ? 'probe' : 'valid';
      const changes = p.flatMap((c) => c.changes);
      if (!allowed(kind, changes) || !isNew(changes)) continue;
      push(kind, changes);
      return true;
    }
    return false;
  };
  /** Several values at once, at most one of them breaking a rule. */
  const combination = (): boolean => {
    for (let attempt = 0; attempt < 10; attempt++) {
      const picked: Candidate[] = [];
      if (rng.next() < 0.35 && usable.length) picked.push(rng.pick(usable));
      const want = rng.int(2, 4);
      for (let i = 0; i < want * 3 && picked.length < want && harmless.length; i++) {
        const next = rng.pick(harmless);
        if (!picked.some((p) => p.changes.some((a) => next.changes.some((b) => overlaps(a, b))))) picked.push(next);
      }
      if (picked.length < 2) continue;
      const kind = picked.some((p) => p.kind === 'invalid') ? 'invalid' : picked.some((p) => p.kind === 'probe') ? 'probe' : 'valid';
      const changes = picked.flatMap((p) => p.changes);
      // An invalid value next to one there's no spec for can't be judged, but can still crash.
      if (!allowed(kind, changes) || !isNew(changes)) continue;
      // The invalid value, if there is one, was picked first.
      push(kind, changes);
      return true;
    }
    return false;
  };

  const fields = byField.size;
  let next = 0;
  let misses = 0;
  let mixed = 0;
  const mix = () => (mixed++ % 2 ? combination() || pair() : pair() || combination());
  while (cases.length < maxCases && misses < 20) {
    // Three single values, then a combination: single ones say more about what went wrong.
    if (next < singles.length && (cases.length % 4 !== 3 || fields < 2)) {
      const c = singles[next++];
      push(c.kind, c.changes);
    } else if (fields > 1 && mix()) misses = 0;
    else if (next < singles.length) {
      const c = singles[next++];
      push(c.kind, c.changes);
    } else if (fields > 1) misses++;
    else break;
  }
  return { ...(found ? { operation: `${final.method} ${found.template}` } : {}), hasSpec: !!found, spec: source, cases, notes, notGenerated };
};
