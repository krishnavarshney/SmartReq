/** Reads JSON Schema from a cleaned document: rows for the field lists, and example values. */
import { deref } from '../../utils/contract';
import type { DocsField } from './types';
import { isDataKey } from './rules';

/* eslint-disable @typescript-eslint/no-explicit-any */

export type Direction = 'request' | 'response';

const MAX_DEPTH = 8;
const MAX_FIELDS = 600;

const refName = (node: any): string | undefined => (typeof node?.$ref === 'string' ? decodeURIComponent(node.$ref.split('/').pop() ?? '').replace(/~1/g, '/').replace(/~0/g, '~') : undefined);

/** allOf merged into one object schema, so its fields read as one list. */
const flatten = (root: any, node: any, depth = 0): any => {
  const s = deref(root, node);
  if (!s || typeof s !== 'object' || depth > MAX_DEPTH) return s ?? {};
  if (!Array.isArray(s.allOf)) return s;
  const { allOf, ...own } = s;
  const parts = [...allOf.map((p: any) => flatten(root, p, depth + 1)), own];
  const merged: any = {};
  for (const p of parts) {
    if (!p || typeof p !== 'object') continue;
    for (const [k, v] of Object.entries<any>(p)) {
      if (k === 'properties') merged.properties = { ...merged.properties, ...v };
      else if (k === 'required') merged.required = [...new Set([...(merged.required ?? []), ...v])];
      else merged[k] = v;
    }
  }
  return merged;
};

const typesOf = (s: any): string[] => {
  const list: string[] = Array.isArray(s?.type) ? s.type : s?.type ? [s.type] : [];
  if (list.length) return list;
  if (s?.properties || s?.additionalProperties) return ['object'];
  if (s?.items || s?.prefixItems) return ['array'];
  if (Array.isArray(s?.enum) && s.enum.length) return [...new Set<string>(s.enum.map((e: unknown) => (e === null ? 'null' : typeof e)))];
  if (s?.const !== undefined) return [s.const === null ? 'null' : typeof s.const];
  return [];
};

const plural = (t: string) => (t === 'any' ? 'any values' : t.startsWith('array') ? t.replace(/^array/, 'arrays') : `${t}s`);

const alternativesOf = (s: any): any[] => (Array.isArray(s?.oneOf) ? s.oneOf : Array.isArray(s?.anyOf) ? s.anyOf : []);

export const typeLabel = (root: any, node: any, depth = 0): string => {
  const s = flatten(root, node);
  if (depth > 4) return 'any';
  const alts = alternativesOf(s);
  if (alts.length) {
    const labels = [...new Set(alts.map((a) => typeLabel(root, a, depth + 1)))];
    return labels.length > 3 ? 'one of several types' : labels.join(' or ');
  }
  const types = typesOf(s).map((t) => (t === 'array' ? (s.items ? `array of ${plural(typeLabel(root, s.items, depth + 1))}` : 'array') : t));
  if (!types.length) return 'any';
  if (s.nullable === true && !types.includes('null')) types.push('null');
  return types.join(' or ');
};

const show = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

const range = (min: unknown, max: unknown, unit = '') => {
  if (typeof min === 'number' && typeof max === 'number') return min === max ? `exactly ${min}${unit}` : `${min} to ${max}${unit}`;
  if (typeof min === 'number') return `at least ${min}${unit}`;
  if (typeof max === 'number') return `at most ${max}${unit}`;
  return undefined;
};

const factsOf = (s: any): string[] => {
  const facts: (string | undefined)[] = [
    typeof s.format === 'string' ? s.format : undefined,
    typeof s.exclusiveMinimum === 'number' ? `more than ${s.exclusiveMinimum}` : undefined,
    typeof s.exclusiveMaximum === 'number' ? `less than ${s.exclusiveMaximum}` : undefined,
    range(s.minimum, s.maximum),
    range(s.minLength || undefined, s.maxLength, ' characters'),
    range(s.minItems || undefined, s.maxItems, ' items'),
    typeof s.multipleOf === 'number' ? `multiple of ${s.multipleOf}` : undefined,
    s.uniqueItems === true ? 'no duplicates' : undefined,
    typeof s.pattern === 'string' && s.pattern.length <= 80 ? `matches ${s.pattern}` : undefined,
    s.readOnly === true ? 'read only' : undefined,
    s.writeOnly === true ? 'write only' : undefined,
  ];
  return facts.filter((f): f is string => !!f);
};

export const describeSchema = (root: any, node: any) => {
  const s = flatten(root, node);
  const values = Array.isArray(s?.enum) ? s.enum : Array.isArray(s?.items?.enum) ? s.items.enum : s?.const !== undefined ? [s.const] : undefined;
  return {
    type: typeLabel(root, node),
    ...(typeof s?.description === 'string' && s.description.trim() ? { description: s.description.trim() } : {}),
    ...(s?.deprecated === true ? { deprecated: true } : {}),
    ...(values?.length ? { enum: values.map(show) } : {}),
    ...(s?.default !== undefined ? { default: show(s.default) } : {}),
    ...(factsOf(s ?? {}).length ? { facts: factsOf(s) } : {}),
  };
};

/** The rows under a schema: an object's properties, or those of an array's items. */
export const fieldsOf = (root: any, node: any, direction: Direction): DocsField[] => {
  let count = 0;
  const walk = (n: any, path: string, seen: string[], depth: number): Pick<DocsField, 'children' | 'variants'> => {
    const ref = refName(n);
    if (depth > MAX_DEPTH || (ref && seen.includes(ref))) return {};
    const trail = ref ? [...seen, ref] : seen;
    const s = flatten(root, n);
    if (!s || typeof s !== 'object') return {};
    const alts = alternativesOf(s).filter((a) => typeLabel(root, a) !== 'null');
    if (alts.length === 1) return walk(alts[0], path, trail, depth + 1);
    if (alts.length > 1) {
      const variants = alts
        .map((a, i) => {
          const inner = walk(a, path, trail, depth + 1);
          const title = flatten(root, a)?.title;
          return { label: refName(a) ?? (typeof title === 'string' && title ? title : `Option ${i + 1}: ${typeLabel(root, a)}`), children: inner.children ?? [] };
        })
        .filter((v) => v.children.length);
      return variants.length ? { variants } : {};
    }
    if (s.items && !Array.isArray(s.items)) return walk(s.items, `${path}[]`, trail, depth + 1);
    const children: DocsField[] = [];
    const required: string[] = Array.isArray(s.required) ? s.required : [];
    const add = (name: string, schema: any, isRequired: boolean) => {
      const own = flatten(root, schema);
      if (count >= MAX_FIELDS || (direction === 'request' ? own?.readOnly : own?.writeOnly) === true) return;
      count++;
      const at = path ? `${path}.${name}` : name;
      const inner = walk(schema, at, trail, depth + 1);
      children.push({ name, path: at, ...describeSchema(root, schema), ...(isRequired ? { required: true } : {}), ...(inner.children?.length ? { children: inner.children } : {}), ...(inner.variants ? { variants: inner.variants } : {}) });
    };
    for (const [name, schema] of Object.entries<any>(s.properties ?? {})) add(name, schema, required.includes(name));
    if (s.additionalProperties && typeof s.additionalProperties === 'object' && Object.keys(s.additionalProperties).length) add('{key}', s.additionalProperties, false);
    return children.length ? { children } : {};
  };
  const top = walk(node, '', [], 0);
  if (top.variants) return [{ name: 'One of', path: '', type: typeLabel(root, node), variants: top.variants }];
  return top.children ?? [];
};

/* ------------------------------------------------------------------ */
/* Example values                                                      */
/* ------------------------------------------------------------------ */

/** Fixed values, so two builds are identical. */
const BY_FORMAT: Record<string, string> = {
  'date-time': '2026-01-15T09:30:00Z',
  date: '2026-01-15',
  time: '09:30:00Z',
  email: 'jane@example.com',
  uuid: '3fa85f64-5717-4562-b3fc-2c963f66afa6',
  uri: 'https://example.com',
  url: 'https://example.com',
  hostname: 'example.com',
  ipv4: '192.0.2.1',
  ipv6: '2001:db8::1',
  binary: '(binary)',
  byte: 'ZXhhbXBsZQ==',
  password: 'string',
};
const BY_NAME: [RegExp, string][] = [
  [/^(first|given)_?name$/i, 'Jane'],
  [/^(last|family|sur)_?name$/i, 'Doe'],
  [/^(full|display|customer|user)_?name$/i, 'Jane Doe'],
  [/email$/i, 'jane@example.com'],
  [/^city$/i, 'Lisbon'],
  [/^(name|title)$/i, 'Example'],
  [/(^id|_id|[a-z]Id)$/, 'id_123'],
  [/^country(_?code)?$/i, 'PT'],
  [/^currency(_?code)?$/i, 'EUR'],
  [/^(postal|zip)_?code$/i, '1100-148'],
  [/^(street|address|line_?1)$/i, '12 Example Street'],
  [/(url|uri|href|link)$/i, 'https://example.com'],
  [/(_at|At)$/, '2026-01-15T09:30:00Z'],
];

const text = (s: any, name: string): string => {
  if (typeof s.format === 'string' && BY_FORMAT[s.format]) return BY_FORMAT[s.format];
  const min = typeof s.minLength === 'number' ? Math.min(s.minLength, 200) : 0;
  const max = typeof s.maxLength === 'number' ? s.maxLength : Infinity;
  const named = s.pattern ? undefined : BY_NAME.find(([re]) => re.test(name))?.[1];
  if (named && named.length >= min && named.length <= max) return named;
  return 'string'.padEnd(min, 'x').slice(0, Math.max(min, Math.min(max, 200)));
};

const number = (s: any, integer: boolean): number => {
  const step = integer ? 1 : 0.5;
  const lo = typeof s.exclusiveMinimum === 'number' ? s.exclusiveMinimum + step : typeof s.minimum === 'number' ? s.minimum : undefined;
  const hi = typeof s.exclusiveMaximum === 'number' ? s.exclusiveMaximum - step : typeof s.maximum === 'number' ? s.maximum : undefined;
  const base = lo !== undefined && lo > 1 ? lo : hi !== undefined && hi < 1 ? hi : lo !== undefined && lo > 0 ? lo : 1;
  return typeof s.multipleOf === 'number' && s.multipleOf > 0 ? Math.ceil(base / s.multipleOf) * s.multipleOf : base;
};

/** A plausible value for a schema. Uses the examples and defaults still in the cleaned document. */
export const exampleOf = (root: any, node: any, direction: Direction, name = ''): unknown => {
  let budget = 400;
  const make = (n: any, key: string, seen: string[], depth: number): unknown => {
    const ref = refName(n);
    const s = flatten(root, n);
    if (!s || typeof s !== 'object' || budget-- <= 0) return null;
    if (s.example !== undefined) return s.example;
    if (Array.isArray(s.examples) && s.examples.length) return s.examples[0];
    if (s.default !== undefined && s.default !== null) return s.default;
    if (s.const !== undefined) return s.const;
    if (Array.isArray(s.enum) && s.enum.length) return s.enum[0];
    if ((ref && seen.includes(ref)) || depth > MAX_DEPTH) return typesOf(s)[0] === 'array' ? [] : typesOf(s)[0] === 'object' ? {} : null;
    const trail = ref ? [...seen, ref] : seen;
    const alt = alternativesOf(s).find((a) => typeLabel(root, a) !== 'null');
    if (alt) return make(alt, key, trail, depth + 1);
    switch (typesOf(s).find((t) => t !== 'null')) {
      case 'string':
        return text(s, key);
      case 'integer':
        return number(s, true);
      case 'number':
        return number(s, false);
      case 'boolean':
        return true;
      case 'array': {
        const itemRef = refName(s.items);
        return !s.items || (itemRef && trail.includes(itemRef)) ? [] : [make(s.items, key.replace(/s$/, ''), trail, depth + 1)];
      }
      case 'object': {
        const out: Record<string, unknown> = {};
        for (const [k, v] of Object.entries<any>(s.properties ?? {})) {
          const own = flatten(root, v);
          if ((direction === 'request' ? own?.readOnly : own?.writeOnly) === true) continue;
          out[k] = make(v, k, trail, depth + 1);
        }
        if (!s.properties && s.additionalProperties && typeof s.additionalProperties === 'object') out.key = make(s.additionalProperties, 'key', trail, depth + 1);
        return out;
      }
      default:
        return null;
    }
  };
  return make(node, name, [], 0);
};

/* ------------------------------------------------------------------ */
/* Inferring                                                           */
/* ------------------------------------------------------------------ */

/** Names and types of a JSON value as a schema. No value from it is kept. */
export const inferSchema = (value: unknown, depth = 0): any => {
  if (value === null || depth > 20) return value === null ? { type: 'null' } : {};
  if (Array.isArray(value)) return value.length ? { type: 'array', items: mergeSchemas(value.slice(0, 50).map((v) => inferSchema(v, depth + 1))) } : { type: 'array' };
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>);
    // Ids or emails used as keys are data, not field names.
    if (entries.length && entries.some(([k]) => isDataKey(k))) return { type: 'object', additionalProperties: mergeSchemas(entries.map(([, v]) => inferSchema(v, depth + 1))) };
    return { type: 'object', properties: Object.fromEntries(entries.map(([k, v]) => [k, inferSchema(v, depth + 1)])) };
  }
  return { type: typeof value === 'number' ? (Number.isInteger(value) ? 'integer' : 'number') : typeof value };
};

const mergeSchemas = (list: any[]): any => {
  const objects = list.filter((s) => s.properties);
  if (objects.length && objects.length === list.length) {
    const names = [...new Set(objects.flatMap((o) => Object.keys(o.properties)))];
    return { type: 'object', properties: Object.fromEntries(names.map((n) => [n, mergeSchemas(objects.filter((o) => o.properties[n]).map((o) => o.properties[n]))])) };
  }
  const known = list.filter((s) => s.type !== 'null');
  if (!known.length) return list[0] ?? {};
  const types = [...new Set(list.map((s) => s.type).filter(Boolean))];
  const nullable = types.includes('null') ? ['null'] : [];
  const real = types.filter((t) => t !== 'null' && !(t === 'integer' && types.includes('number')));
  return { ...known[0], type: real.length + nullable.length === 1 ? real[0] : [...real, ...nullable] };
};
