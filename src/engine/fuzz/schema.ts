/**
 * Reading schemas for generation: one flat view of a schema (`$ref`, `allOf` and the matching
 * `oneOf` branch merged), values that satisfy it, and a check stricter than `validateSchema`.
 */
import { deref, validateSchema } from '../../utils/contract';
import { stringFromPattern } from './pattern';
import type { Random } from './random';

/* eslint-disable @typescript-eslint/no-explicit-any */

export type Schema = Record<string, any>;

/** Longest string generated for a body. */
export const MAX_TEXT = 5000;
/** Longest text put in a URL or header: servers answer 414 or 431 well before their own rules apply. */
export const MAX_PARAM_TEXT = 1500;
export const MAX_ITEMS = 100;
const MAX_DEPTH = 10;

export const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const requestSpecs = new WeakMap<object, Schema>();

/**
 * The document as it applies to requests: `readOnly` fields aren't required, and `writeOnly`
 * ones are (`validateSchema` is written for responses, where it's the other way round).
 */
export const requestSpec = (spec: Schema): Schema => {
  const known = requestSpecs.get(spec);
  if (known) return known;
  const copy = structuredClone(spec);
  const seen = new Set<unknown>();
  const nodes: Schema[] = [];
  const stack: unknown[] = [copy];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    if (isObject(node)) nodes.push(node);
    stack.push(...Object.values(node));
  }
  for (const node of nodes) {
    if (Array.isArray(node.required) && isObject(node.properties)) {
      const props = node.properties as Schema;
      node.required = node.required.filter((name) => !isReadOnly(copy, props[name]));
    }
  }
  for (const node of nodes) if (node.writeOnly === true) delete node.writeOnly;
  requestSpecs.set(spec, copy);
  return copy;
};

export const isReadOnly = (root: Schema, raw: any): boolean => raw?.readOnly === true || deref(root, raw)?.readOnly === true;

/** Rules `validateSchema` doesn't know, so it can't confirm a value that depends on them. */
const UNCHECKED = ['not', 'if', 'patternProperties', 'propertyNames', 'dependentRequired', 'dependentSchemas', 'dependencies', 'contains', 'prefixItems', 'unevaluatedProperties'];

export interface Flat {
  /** Types without `null`. Empty when the schema doesn't say. */
  types: string[];
  /** Null is allowed, or might be: `nullable` next to a `$ref` or `allOf` is common but not formally valid. */
  nullable: boolean;
  /** Has rules we can't check, so nothing is claimed about values in here. */
  opaque: boolean;
  schema: Schema;
}

const inferType = (s: Schema): string[] => {
  if (s.type) return Array.isArray(s.type) ? s.type : [s.type];
  if (s.properties || s.additionalProperties !== undefined || s.required) return ['object'];
  if (s.items || s.minItems !== undefined || s.maxItems !== undefined) return ['array'];
  if (s.minLength !== undefined || s.maxLength !== undefined || s.pattern || s.format) return ['string'];
  if (s.minimum !== undefined || s.maximum !== undefined) return ['number'];
  if (Array.isArray(s.enum)) return [...new Set(s.enum.map((v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)))];
  return [];
};

const bothTypes = (a: string[], b: string[]): string[] => {
  if (!a.length) return b;
  if (!b.length) return a;
  const out = a.filter((t) => b.includes(t) || (t === 'integer' && b.includes('number')));
  if (b.includes('integer') && a.includes('number') && !out.includes('integer')) out.push('integer');
  return out;
};

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

/** Draft 4 style `exclusiveMinimum: true` rewritten as a number. */
const normalize = (s: Schema): Schema => {
  const out = { ...s };
  if (out.exclusiveMinimum === true && isNumber(out.minimum)) {
    out.exclusiveMinimum = out.minimum;
    delete out.minimum;
  }
  if (out.exclusiveMaximum === true && isNumber(out.maximum)) {
    out.exclusiveMaximum = out.maximum;
    delete out.maximum;
  }
  if (typeof out.exclusiveMinimum === 'boolean') delete out.exclusiveMinimum;
  if (typeof out.exclusiveMaximum === 'boolean') delete out.exclusiveMaximum;
  return out;
};

const merge = (a: Flat, b: Flat): Flat => {
  const s: Schema = { ...a.schema };
  let opaque = a.opaque || b.opaque;
  for (const [k, v] of Object.entries(b.schema)) {
    const was = s[k];
    if (was === undefined) s[k] = v;
    else if (/^(minimum|exclusiveMinimum|minLength|minItems|minProperties)$/.test(k)) s[k] = Math.max(was, v);
    else if (/^(maximum|exclusiveMaximum|maxLength|maxItems|maxProperties)$/.test(k)) s[k] = Math.min(was, v);
    else if (k === 'enum') s[k] = was.filter((x: unknown) => v.some((y: unknown) => JSON.stringify(x) === JSON.stringify(y)));
    else if (k === 'required') s[k] = [...new Set([...was, ...v])];
    else if (k === 'properties') {
      s[k] = { ...was };
      for (const [name, p] of Object.entries(v)) s[k][name] = name in was ? { allOf: [was[name], p] } : p;
    } else if (k === 'items') s[k] = { allOf: [was, v] };
    else if (k === 'additionalProperties') s[k] = was === false || v === false ? false : was;
    else if ((k === 'pattern' || k === 'format' || k === 'multipleOf') && was !== v) opaque = true;
  }
  return { types: bothTypes(a.types, b.types), nullable: a.nullable || b.nullable, opaque, schema: s };
};

/** Merge everything that applies to `value` into one schema. */
export const flatten = (root: Schema, raw: any, value?: unknown, depth = 0): Flat => {
  const empty: Flat = { types: [], nullable: false, opaque: true, schema: {} };
  const node = deref(root, raw);
  if (!isObject(node) || depth > MAX_DEPTH) return empty;
  const { allOf, oneOf, anyOf, type: _type, ...own } = normalize(node);
  const types = inferType(node);
  let flat: Flat = {
    types: types.filter((t) => t !== 'null'),
    nullable: types.includes('null') || node.nullable === true || raw?.nullable === true,
    opaque: UNCHECKED.some((k) => k in node),
    schema: own,
  };
  if (Array.isArray(allOf)) for (const part of allOf) flat = merge(flat, flatten(root, part, value, depth + 1));
  const options: unknown[] | undefined = Array.isArray(oneOf) ? oneOf : Array.isArray(anyOf) ? anyOf : undefined;
  if (options?.length) {
    const isNull = (o: unknown) => deref(root, o)?.type === 'null';
    const real = options.filter((o) => !isNull(o));
    const chosen = (value !== undefined && real.find((o) => !validateSchema(root, o, value).length)) || real[0];
    if (options.some(isNull)) flat.nullable = true;
    if (chosen) flat = merge(flat, flatten(root, chosen, value, depth + 1));
  }
  return flat;
};

/** Rules `validateSchema` leaves out. False means the value certainly breaks one of them. */
export const passesExtraRules = (root: Schema, raw: any, value: unknown, depth = 0): boolean => {
  if (depth > 40 || value === null || value === undefined) return true;
  const s = flatten(root, raw, value).schema;
  if (typeof value === 'number') {
    if (isNumber(s.multipleOf) && s.multipleOf > 0) {
      const ratio = value / s.multipleOf;
      if (Math.abs(ratio - Math.round(ratio)) > 1e-9) return false;
    }
    return s.format !== 'int32' || Math.abs(value) <= 2147483647;
  }
  if (Array.isArray(value)) {
    if (s.uniqueItems === true && new Set(value.map((v) => JSON.stringify(v))).size < value.length) return false;
    return !s.items || value.every((v) => passesExtraRules(root, s.items, v, depth + 1));
  }
  if (isObject(value)) {
    const size = Object.keys(value).length;
    if (size < (s.minProperties ?? 0) || size > (s.maxProperties ?? Infinity)) return false;
    return Object.entries(value).every(([k, v]) => !s.properties?.[k] || passesExtraRules(root, s.properties[k], v, depth + 1));
  }
  return true;
};

export const satisfies = (root: Schema, raw: any, value: unknown): boolean => !validateSchema(root, raw, value).length && passesExtraRules(root, raw, value);

/** Known-good text per format. Formats not listed here aren't guessed at. */
const FORMAT_TEXT: Record<string, string[]> = {
  date: ['2024-02-29', '1970-01-01'],
  'date-time': ['2024-02-29T23:59:59Z', '1970-01-01T00:00:00Z'],
  email: ['ada@example.com', 'a.b+c@mail.example.com'],
  uuid: ['3f2504e0-4f89-41d3-9a0c-0305e82c3301', '00000000-0000-4000-8000-000000000000'],
  uri: ['https://example.com', 'https://example.com/a/b?c=1&d=2#e'],
  url: ['https://example.com', 'https://example.com/a/b?c=1&d=2#e'],
  hostname: ['example.com'],
  ipv4: ['192.0.2.1'],
  ipv6: ['2001:db8::1'],
  time: ['23:59:59Z'],
  byte: ['aGVsbG8='],
};
const FREE_FORMATS = new Set([undefined, 'password', 'string', 'text']);
/** Formats `validateSchema` checks, so breaking them can be confirmed. */
export const CHECKED_FORMATS = new Set(['date', 'date-time', 'email', 'uuid', 'uri', 'ipv4']);

export interface Value {
  value: unknown;
  /** Short name for the rule id. */
  rule: string;
  /** Shown after the field name when the value itself would be unreadable. */
  words?: string;
}

/** Counts values that couldn't be made, by reason. */
export type Skip = (reason: string) => void;

const LETTERS = 'abcdefghijklmnopqrstuvwxyz';
export const SPECIAL_TEXT = 'a "quoted" \\ {{not_a_variable}} text';
export const UNICODE_TEXT = 'Zoë 日本語 Ωmega';

const lengthWords = (n: number) => (n === 0 ? 'empty' : `${n.toLocaleString('en-US')} character${n === 1 ? '' : 's'} long`);

const textValues = (s: Schema, rng: Random, skip: Skip, longest: number): Value[] => {
  const out: Value[] = [];
  const min = s.minLength ?? 0;
  if (s.pattern) {
    let found = 0;
    const tried = new Set<string>();
    for (const extra of [0, 1, 2, 4, 8, 16, 32, min]) {
      const text = stringFromPattern(s.pattern, Math.min(extra, longest));
      if (text === null || tried.has(text) || text.length < min || text.length > Math.min(s.maxLength ?? longest, longest)) continue;
      tried.add(text);
      if (validateSchema({}, { ...s, type: 'string' }, text).length) continue;
      out.push({ value: text, rule: found++ ? 'pattern-longer' : 'pattern' });
      if (found === 2) break;
    }
    if (!found) skip('a pattern that is too complex to write text for');
    return out;
  }
  if (!FREE_FORMATS.has(s.format)) {
    const known = FORMAT_TEXT[s.format];
    if (!known) skip(`text in the "${s.format}" format`);
    return (known ?? []).map((value, i) => ({ value, rule: `format-${i + 1}` }));
  }
  if (min > longest) {
    skip('a minimum length too long to send');
    return out;
  }
  out.push({ value: 'x'.repeat(min), rule: min ? 'shortest' : 'empty', words: lengthWords(min) });
  if (isNumber(s.maxLength)) {
    if (s.maxLength <= longest) out.push({ value: 'x'.repeat(s.maxLength), rule: 'longest', words: lengthWords(s.maxLength) });
    else skip('a maximum length too long to send');
  } else if (min < 1000 && longest >= 1000) out.push({ value: 'x'.repeat(1000), rule: 'long', words: lengthWords(1000) });
  const fits = (t: string) => t.length >= min && t.length <= Math.min(s.maxLength ?? longest, longest);
  for (const [text, rule] of [[UNICODE_TEXT, 'unicode'], ['é', 'unicode'], [SPECIAL_TEXT, 'quotes'], ['"{{', 'quotes']] as const) {
    if (fits(text) && !out.some((v) => v.rule === rule)) out.push({ value: text, rule });
  }
  const length = rng.int(Math.max(min, 1), Math.max(min, 1, Math.min(s.maxLength ?? 20, 40, longest)));
  out.push({ value: Array.from({ length }, () => rng.pick([...LETTERS])).join(''), rule: 'text' });
  return out;
};

const numberBounds = (s: Schema, integer: boolean) => {
  const step = isNumber(s.multipleOf) && s.multipleOf > 0 ? s.multipleOf : integer ? 1 : 0.5;
  const up = (v: number) => Math.ceil(v / step) * step;
  const down = (v: number) => Math.floor(v / step) * step;
  const exact = (v: number) => (s.multipleOf || integer ? v : undefined);
  const lo = isNumber(s.exclusiveMinimum) ? up(s.exclusiveMinimum + step / 2) : isNumber(s.minimum) ? (exact(up(s.minimum)) ?? s.minimum) : undefined;
  const hi = isNumber(s.exclusiveMaximum) ? down(s.exclusiveMaximum - step / 2) : isNumber(s.maximum) ? (exact(down(s.maximum)) ?? s.maximum) : undefined;
  return { step, lo, hi };
};

const numberValues = (s: Schema, integer: boolean, rng: Random): Value[] => {
  const { step, lo, hi } = numberBounds(s, integer);
  const out: Value[] = [];
  if (lo !== undefined) out.push({ value: lo, rule: 'smallest' });
  if (hi !== undefined) out.push({ value: hi, rule: 'largest' });
  out.push({ value: 0, rule: 'zero' }, { value: -step, rule: 'negative' });
  if (hi === undefined) out.push({ value: Math.floor((s.format === 'int64' ? Number.MAX_SAFE_INTEGER : 2147483647) / step) * step, rule: 'large' });
  if (!integer && !s.multipleOf) out.push({ value: (lo ?? 0) + 0.25, rule: 'fraction' });
  const from = Math.ceil((lo ?? 1) / step);
  const to = Math.floor((hi ?? (lo ?? 1) + 1000 * step) / step);
  if (to >= from) out.push({ value: rng.int(from, Math.min(to, from + 1_000_000)) * step, rule: 'number' });
  return out;
};

/** Values the schema allows for a field that isn't an object or array. Not yet checked. */
export const allowedScalars = (flat: Flat, rng: Random, skip: Skip, longest = MAX_TEXT): Value[] => {
  const s = flat.schema;
  if ('const' in s) return [{ value: s.const, rule: 'const' }];
  if (Array.isArray(s.enum)) return s.enum.map((value: unknown) => ({ value, rule: `enum-${JSON.stringify(value)}` }));
  return flat.types.flatMap((type) => {
    if (type === 'string') return textValues(s, rng, skip, longest);
    if (type === 'integer' || type === 'number') return numberValues(s, type === 'integer', rng);
    if (type === 'boolean') return [{ value: true, rule: 'true' }, { value: false, rule: 'false' }];
    return [];
  });
};

/** Values that should break one rule of a scalar field, wrong types aside. Not yet checked. */
export const brokenScalars = (flat: Flat, skip: Skip, longest = MAX_TEXT): Value[] => {
  const s = flat.schema;
  const out: Value[] = [];
  if (Array.isArray(s.enum) || 'const' in s) {
    const allowed: unknown[] = Array.isArray(s.enum) ? s.enum : [s.const];
    if (allowed.every((v) => typeof v === 'string')) out.push({ value: 'not_in_the_list', rule: 'enum' });
    else if (allowed.every(isNumber)) out.push({ value: Math.max(...(allowed as number[])) + 1, rule: 'enum' });
    return out;
  }
  if (flat.types.includes('string')) {
    const good = () => textValues({ ...s, minLength: undefined, maxLength: undefined }, { pick: (l) => l[0], int: (a) => a, next: () => 0, shuffle: (l) => [...l] }, () => {}, longest);
    if (s.minLength > 0 && s.minLength <= longest) {
      const n = s.minLength - 1;
      const text = s.pattern ? (good().map((v) => v.value as string).find((t) => t.length < s.minLength) ?? null) : 'x'.repeat(n);
      if (text !== null && FREE_FORMATS.has(s.format)) out.push({ value: text, rule: 'too-short', words: `${lengthWords(text.length)} (minimum ${s.minLength})` });
    }
    if (isNumber(s.maxLength)) {
      if (s.maxLength + 1 > longest) skip('a maximum length too long to go over');
      else {
        const n = s.maxLength + 1;
        const text = s.pattern
          ? [1, 2, 4, 8, 16, 32, 64, n].map((extra) => stringFromPattern(s.pattern, extra)).find((t) => t && t.length > s.maxLength && t.length <= longest)
          : s.format === 'email'
            ? `${'x'.repeat(Math.max(1, n - 12))}@example.com`
            : FREE_FORMATS.has(s.format)
              ? 'x'.repeat(n)
              : undefined;
        if (text) out.push({ value: text, rule: 'too-long', words: `${lengthWords(text.length)} (maximum ${s.maxLength})` });
      }
    }
    if (s.pattern) {
      const n = Math.max(s.minLength ?? 1, 1);
      if (n <= longest) for (const c of ['!', ' ', 'z', '0']) out.push({ value: c.repeat(n), rule: 'pattern', words: `${JSON.stringify(c.repeat(n).slice(0, 20))}, which doesn't match its pattern` });
    }
    if (CHECKED_FORMATS.has(s.format)) out.push({ value: 'not-valid', rule: 'format', words: `"not-valid" instead of a valid ${s.format}` });
  }
  if (flat.types.some((t) => t === 'number' || t === 'integer')) {
    const { step } = numberBounds(s, flat.types.includes('integer'));
    if (isNumber(s.minimum)) out.push({ value: Math.ceil(s.minimum / step) * step - step, rule: 'too-small', words: undefined });
    if (isNumber(s.exclusiveMinimum)) out.push({ value: Math.floor(s.exclusiveMinimum / step) * step, rule: 'too-small' });
    if (isNumber(s.maximum)) out.push({ value: Math.floor(s.maximum / step) * step + step, rule: 'too-large' });
    if (isNumber(s.exclusiveMaximum)) out.push({ value: Math.ceil(s.exclusiveMaximum / step) * step, rule: 'too-large' });
  }
  return out;
};

const quiet: Random = { next: () => 0.5, int: (min, max) => Math.floor((min + max) / 2), pick: (l) => l[0], shuffle: (l) => [...l] };

export const NONE = Symbol('no value');

/** A small value the schema allows: required fields only. `NONE` when there isn't one we can make. */
export const sample = (root: Schema, raw: any, depth = 0, variant = 0): unknown => {
  if (depth > MAX_DEPTH) return NONE;
  const flat = flatten(root, raw);
  const s = flat.schema;
  const ok = (v: unknown) => satisfies(root, raw, v);
  if (variant === 0) {
    const given = [s.example, s.default, Array.isArray(s.examples) ? s.examples[0] : undefined].find((v) => v !== undefined && v !== null && JSON.stringify(v).length < 5000 && ok(v));
    // Examples of objects often include readOnly fields, so those are always built.
    if (given !== undefined && !isObject(given)) return given;
  }
  if (flat.types.includes('object')) {
    const out: Record<string, unknown> = {};
    for (const name of s.required ?? []) {
      if (!s.properties?.[name]) {
        out[name] = 'text';
        continue;
      }
      const v = sample(root, s.properties[name], depth + 1, variant);
      if (v === NONE) return NONE;
      out[name] = v;
    }
    return ok(out) ? out : NONE;
  }
  if (flat.types.includes('array')) {
    const out = items(root, s, s.minItems ?? 0, depth);
    return out !== NONE && ok(out) ? out : NONE;
  }
  // The empty string is allowed more often than it's welcome, so it goes last.
  const values = allowedScalars(flat, quiet, () => {}).filter((v) => ok(v.value) && v.value !== null);
  const plain = [...values.filter((v) => ['text', 'number', 'pattern', 'format-1'].includes(v.rule)), ...values];
  if (!plain.length) return flat.types.length || flat.opaque ? NONE : 'text';
  if (!variant) return plain[0].value;
  if (typeof plain[0].value === 'number') {
    const { step, lo, hi } = numberBounds(s, flat.types.includes('integer'));
    const v = (lo ?? (hi !== undefined ? hi - 200 * step : 0)) + variant * step;
    return ok(v) ? v : NONE;
  }
  if (typeof plain[0].value === 'string' && FREE_FORMATS.has(s.format) && !s.pattern && !s.enum) {
    const v = `item${variant}`.padEnd(s.minLength ?? 0, 'x');
    return ok(v) ? v : NONE;
  }
  return plain[variant]?.value ?? NONE;
};

/** `count` items for an array schema, all different when it asks for that. */
export const items = (root: Schema, s: Schema, count: number, depth = 0): unknown[] | typeof NONE => {
  if (count > MAX_ITEMS) return NONE;
  if (!count) return [];
  const unique = s.uniqueItems === true;
  const first = s.items ? sample(root, s.items, depth + 1, unique ? 1 : 0) : unique ? 1 : 'text';
  if (first === NONE) return NONE;
  const out: unknown[] = [first];
  for (let i = 1; i < count; i++) {
    const next = !unique ? first : s.items ? sample(root, s.items, depth + 1, i + 1) : i + 1;
    if (next === NONE) return NONE;
    out.push(next);
  }
  // Many copies of a large item would make a request nobody would send.
  return JSON.stringify(out).length > 200_000 ? NONE : out;
};
