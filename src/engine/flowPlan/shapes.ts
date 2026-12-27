/** The fields a request's successful response has, from its spec, saved examples or history. Types only, never values. */
import { deref, findOperation } from '../../utils/contract';
import type { CheckType, RequestItem } from '../../types';
import { parseBody, parsePath } from '../../components/flow/flowRunner';
import { isPlainKey } from './names';

/* eslint-disable @typescript-eslint/no-explicit-any */

export type ShapeSource = 'spec' | 'example' | 'history';

export interface ResponseShape {
  /** Undefined when nothing is known about the response. */
  source?: ShapeSource;
  /** Path (`data.items[0].id`, '' for the body) to types. */
  fields: Map<string, Set<CheckType>>;
  /** The response can have fields that aren't listed. */
  open: boolean;
  /** Success statuses seen or documented. */
  statuses: number[];
}

const MAX_FIELDS = 400;
const MAX_DEPTH = 7;

const join = (path: string, key: string) => (path ? `${path}.${key}` : key);

const addType = (shape: ResponseShape, path: string, type: CheckType) => {
  const types = shape.fields.get(path);
  if (types) types.add(type);
  else if (shape.fields.size < MAX_FIELDS) shape.fields.set(path, new Set([type]));
  else shape.open = true;
};

/** Many entries of the same shape, such as `{ "ada": {…}, "grace": {…} }`: the keys are data, not field names. */
const isMap = (value: object) => {
  const inner = Object.values(value);
  if (inner.length < 5 || inner.some((v) => !v || typeof v !== 'object' || Array.isArray(v))) return false;
  const keys = (v: object) => Object.keys(v).sort().join();
  return inner.every((v) => keys(v as object) === keys(inner[0] as object));
};

const fromValue = (value: unknown, shape: ResponseShape, path = '', depth = 0): void => {
  const type: CheckType =
    value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'number' ? (Number.isInteger(value) ? 'integer' : 'number') : (typeof value as CheckType);
  addType(shape, path, type);
  if (depth > MAX_DEPTH) shape.open = true;
  else if (Array.isArray(value)) value.slice(0, 20).forEach((item) => fromValue(item, shape, `${path}[0]`, depth + 1));
  else if (value && typeof value === 'object') {
    if (isMap(value)) {
      shape.open = true;
      return;
    }
    for (const [key, inner] of Object.entries(value)) {
      if (isPlainKey(key)) fromValue(inner, shape, join(path, key), depth + 1);
      else shape.open = true;
    }
  }
};

/** `budget` bounds schemas that refer to themselves many times over. */
const fromSchema = (root: any, raw: any, shape: ResponseShape, budget: { left: number }, path = '', depth = 0): void => {
  const schema = deref(root, raw);
  if (!schema || typeof schema !== 'object' || depth > MAX_DEPTH || budget.left-- <= 0) {
    shape.open = true;
    return;
  }
  for (const list of [schema.allOf, schema.oneOf, schema.anyOf]) if (Array.isArray(list)) list.forEach((s) => fromSchema(root, s, shape, budget, path, depth + 1));
  const declared: unknown[] = Array.isArray(schema.type) ? schema.type : [schema.type ?? (schema.properties ? 'object' : schema.items ? 'array' : undefined)];
  for (const type of declared) if (typeof type === 'string' && ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'].includes(type)) addType(shape, path, type as CheckType);
  if (schema.nullable === true) addType(shape, path, 'null');
  if (schema.properties && typeof schema.properties === 'object') {
    for (const [key, inner] of Object.entries(schema.properties)) {
      if (isPlainKey(key)) fromSchema(root, inner, shape, budget, join(path, key), depth + 1);
      else shape.open = true;
    }
  } else if (declared.includes('object') && !schema.allOf && !schema.oneOf && !schema.anyOf) shape.open = true;
  if (schema.additionalProperties && typeof schema.additionalProperties === 'object') shape.open = true;
  if (schema.items) fromSchema(root, schema.items, shape, budget, `${path}[0]`, depth + 1);
};

const isSuccess = (status: number) => status >= 200 && status < 300;

/**
 * @param path The request's path with variables, e.g. `/users/{{id}}`.
 * @param bodies Response bodies from history that aren't stored on the request itself.
 */
export const shapeOfResponse = (item: RequestItem, path: string, spec?: Record<string, unknown>, bodies: { status: number; body: unknown }[] = []): ResponseShape => {
  const shape: ResponseShape = { fields: new Map(), open: false, statuses: [] };
  const statuses = new Set<number>();
  const found = (source: ShapeSource) => (shape.source ??= shape.fields.size ? source : undefined);

  if (spec) {
    const literal = path.replace(/\{\{[^{}]*\}\}|:[A-Za-z_][\w-]*/g, 'x');
    const operation = findOperation(spec, item.request.method, `http://placeholder${literal.startsWith('/') ? '' : '/'}${literal}`)?.operation;
    for (const [key, raw] of Object.entries<any>(operation?.responses ?? {})) {
      const numeric = Number(key);
      if (!isSuccess(numeric) && !/^2xx$/i.test(key)) continue;
      if (isSuccess(numeric)) statuses.add(numeric);
      const response = deref(spec, raw);
      const json = Object.entries<any>(response?.content ?? {}).find(([type]) => /json|\*\/\*/i.test(type))?.[1];
      const schema = json?.schema ?? response?.schema;
      if (schema) fromSchema(spec, schema, shape, { left: 3000 });
    }
    found('spec');
  }
  const read = (body: unknown, status: number, source: ShapeSource) => {
    if (!isSuccess(status)) return;
    statuses.add(status);
    const parsed = parseBody(body);
    if (parsed && typeof parsed === 'object') fromValue(parsed, shape);
    found(source);
  };
  for (const example of item.examples ?? []) read(example.body, example.status, 'example');
  for (const log of item.responses ?? []) if (log.response) read(log.response.body, log.response.status, 'history');
  for (const log of bodies) read(log.body, log.status, 'history');
  shape.statuses = [...statuses].sort((a, b) => a - b);
  return shape;
};

/** `$.items[2]['id']` → `items[0].id`, the way shapes write it. */
export const normalizePath = (path: string): string =>
  parsePath(path.replace(/\[\s*\*?\s*\]/g, '[0]')).reduce((out, segment) => (/^-?\d+$/.test(segment) ? `${out}[0]` : join(out, segment)), '');

export type PathState = 'confirmed' | 'unconfirmed' | 'missing';

/** Whether a response is known to have a path. */
export const pathState = (shape: ResponseShape, path: string): PathState => {
  if (!shape.source) return 'unconfirmed';
  const wanted = normalizePath(path);
  if (shape.fields.has(wanted)) return 'confirmed';
  if (shape.open) return 'unconfirmed';
  // An empty list, or an object without details, says nothing about what's inside.
  for (let at = wanted; at; ) {
    at = at.endsWith('[0]') ? at.slice(0, -3) : at.includes('.') || at.includes('[') ? at.slice(0, Math.max(at.lastIndexOf('.'), at.lastIndexOf('['))) : '';
    const types = shape.fields.get(at);
    if (!types) continue;
    const inside = [...shape.fields.keys()].some((f) => f !== at && f.startsWith(at) && (at === '' || /[.[]/.test(f[at.length] ?? '')));
    return (types.has('array') || types.has('object')) && !inside ? 'unconfirmed' : 'missing';
  }
  return 'missing';
};
