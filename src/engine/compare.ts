/**
 * What changed between two responses. Used to compare environments and to check snapshots,
 * so both report the same change in the same words.
 *
 * Paths are written as `$.items[2].price`. Rules may use `[*]` for any list item and `.*` for
 * any field. A rule covers everything under it.
 */
import type { ApiResponse, KeyValueItem } from '../types';
import type { Redactor } from '../utils/redact';
import { isSecretName } from '../utils/secrets';

export type CompareMode = 'shape' | 'values';

export interface CompareRules {
  /** `shape` compares fields and their types. `values` compares what's in them too. */
  mode: CompareMode;
  /** Paths to leave out: `$.meta.requestId`, `$.items[*].updatedAt`. */
  ignore: string[];
  /** Lists without a fixed order, and the field that identifies an item: `{ "$.items": "id" }`. */
  matchBy?: Record<string, string>;
}

export interface Change {
  /** `$.items[2].price`, or `status` and `content type` for the response itself. */
  path: string;
  /** `empty`: one side has nothing here, so what's inside couldn't be compared. */
  kind: 'removed' | 'type' | 'added' | 'value' | 'empty';
  /** Values, or type names when `kind` is `type`. */
  before?: unknown;
  after?: unknown;
}

/** New fields and empty lists are worth knowing. Everything else is a failure. */
export const isBreaking = (c: Change) => c.kind !== 'added' && c.kind !== 'empty';

/* ------------------------------------------------------------------ */
/* Paths                                                               */
/* ------------------------------------------------------------------ */

type Segment = { t: 'key'; name: string } | { t: 'item'; at?: string } | { t: 'any' };

const ANY_ITEM: Segment = { t: 'item' };

export const formatPath = (path: Segment[]) =>
  path.reduce((out, s) => {
    if (s.t === 'any') return `${out}.*`;
    if (s.t === 'item') return `${out}[${s.at ?? '*'}]`;
    return /^[\p{L}_$][\p{L}\p{N}_$-]*$/u.test(s.name) ? `${out}.${s.name}` : `${out}[${JSON.stringify(s.name)}]`;
  }, '$');

/** Undefined when it isn't a path. `items[].id` and `$.items[*].id` are the same rule. */
export const parsePath = (text: string): Segment[] | undefined => {
  let rest = text.trim();
  if (rest.startsWith('$')) rest = rest.slice(1);
  else if (rest && !/^[.[]/.test(rest)) rest = `.${rest}`;
  const path: Segment[] = [];
  while (rest) {
    const m =
      /^\.\*(?=$|[.[])/.exec(rest) ?? /^\.([^.[\]]+)/.exec(rest) ?? /^\[("(?:[^"\\]|\\.)*")\]/.exec(rest) ?? /^\['([^']*)'\]/.exec(rest) ?? /^\[(\*?|\d+|[^\]"'=]+=(?:"(?:[^"\\]|\\.)*"|[^\]]*))\]/.exec(rest);
    if (!m) return undefined;
    if (m[0] === '.*') path.push({ t: 'any' });
    else if (m[0].startsWith('.') || m[0].startsWith("['")) path.push({ t: 'key', name: m[1] });
    else if (m[0].startsWith('["')) {
      try {
        path.push({ t: 'key', name: JSON.parse(m[1]) as string });
      } catch {
        return undefined;
      }
    } else path.push(m[1] === '' || m[1] === '*' ? ANY_ITEM : { t: 'item', at: m[1] });
    rest = rest.slice(m[0].length);
  }
  return path;
};

/** A rule in its usual spelling, or undefined when it isn't one. `$` alone would ignore the whole body. */
export const normalizeRule = (text: string): string | undefined => {
  const path = parsePath(text);
  return path?.length ? formatPath(path) : undefined;
};

/** The rule that ignores this change, for every item of a list. Undefined for the status and content type. */
export const ruleFor = (change: Pick<Change, 'path'>): string | undefined => {
  if (!change.path.startsWith('$')) return undefined;
  const path = parsePath(change.path);
  return path?.length ? formatPath(path.map((s) => (s.t === 'item' ? ANY_ITEM : s))) : undefined;
};

const segmentMatches = (rule: Segment, s: Segment) =>
  rule.t === 'any' || (rule.t === 'key' ? s.t === 'key' && s.name === rule.name : s.t === 'item' && (rule.at === undefined || rule.at === s.at));

const compileRules = (rules: string[]) => {
  const parsed = rules.map(parsePath).filter((p): p is Segment[] => !!p?.length);
  return (path: Segment[]) => parsed.some((rule) => rule.length <= path.length && rule.every((r, i) => segmentMatches(r, path[i])));
};

/* ------------------------------------------------------------------ */
/* Bodies                                                              */
/* ------------------------------------------------------------------ */

export type Body = { kind: 'json'; value: unknown } | { kind: 'text'; text: string } | { kind: 'empty' };

/** `application/json; charset=utf-8` as `application/json`. */
export const mediaType = (response: Pick<ApiResponse, 'headers'>) =>
  (Object.entries(response.headers ?? {}).find(([k]) => k.toLowerCase() === 'content-type')?.[1] ?? '').split(';')[0].trim().toLowerCase();

export const readBody = (response: Pick<ApiResponse, 'headers' | 'body'>): Body => {
  const { body } = response;
  const isJson = /[/+]json$/.test(mediaType(response));
  if (body === undefined || body === '' || (body === null && !isJson)) return { kind: 'empty' };
  if (typeof body !== 'string') return { kind: 'json', value: body };
  if (isJson || /^\s*[[{]/.test(body)) {
    try {
      return { kind: 'json', value: JSON.parse(body) };
    } catch {
      /* not JSON after all */
    }
  }
  return { kind: 'text', text: body };
};

const mapBody = (body: Body, fn: (value: unknown) => unknown): Body =>
  body.kind === 'json' ? { kind: 'json', value: fn(body.value) } : body.kind === 'text' ? { kind: 'text', text: String(fn(body.text)) } : body;

/** Rebuild a JSON value. `Object.fromEntries` keeps a field called `__proto__` as data. */
const mapJson = (value: unknown, text: (s: string) => string, key: (s: string) => string): unknown => {
  if (typeof value === 'string') return text(value);
  if (Array.isArray(value)) return value.map((v) => mapJson(v, text, key));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [key(k), mapJson(v, text, key)]));
  return value;
};

/** Everything inside a field with a secret name: strings blanked, numbers zeroed, so types still compare. */
const blank = (value: unknown): unknown => {
  if (typeof value === 'string') return value ? '[redacted]' : value;
  if (typeof value === 'number') return 0;
  if (Array.isArray(value)) return value.map(blank);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, blank(v)]));
  return value;
};
const blankSecretFields = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(blankSecretFields);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, isSecretName(k) ? blank(v) : blankSecretFields(v)]));
  return value;
};

/**
 * A body without secrets, for anything that's saved or printed. Stricter than a report: numbers in
 * secret-named fields go too, and so do secrets used as field names.
 */
export const cleanBody = (body: Body, redact: Redactor): Body =>
  mapBody(body, (v) => (body.kind === 'json' ? blankSecretFields(mapJson(redact(v), (s) => s, (k) => redact(k))) : redact(v)));

/* ------------------------------------------------------------------ */
/* Shape                                                               */
/* ------------------------------------------------------------------ */

/** Path → types, e.g. `{ "$.items[*].price": "number|null" }`. List items are merged. Sorted by path. */
export type Shape = Record<string, string>;

const typeOf = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);
const MAX_DEPTH = 100;

export const sortKeys = <T,>(o: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(o).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

export const shapeOfBody = (body: Body, ignore: string[] = []): Shape => {
  if (body.kind !== 'json') return { $: body.kind };
  const ignored = compileRules(ignore);
  const types = new Map<string, Set<string>>();
  const walk = (value: unknown, path: Segment[], label: string) => {
    if (path.length && ignored(path)) return;
    (types.get(label) ?? types.set(label, new Set()).get(label)!).add(typeOf(value));
    if (path.length >= MAX_DEPTH || !value || typeof value !== 'object') return;
    if (Array.isArray(value)) value.forEach((v, i) => walk(v, [...path, { t: 'item', at: String(i) }], `${label}[*]`));
    else for (const [k, v] of Object.entries(value)) walk(v, [...path, { t: 'key', name: k }], label + formatPath([{ t: 'key', name: k }]).slice(1));
  };
  walk(body.value, [], '$');
  return sortKeys(Object.fromEntries([...types].map(([p, t]) => [p, [...t].sort((a, b) => (a === 'null' ? 1 : b === 'null' ? -1 : a < b ? -1 : 1)).join('|')])));
};

/** A JSON value without what the rules ignore, so noise doesn't end up in a saved file. Other items keep their position. */
export const dropIgnored = (value: unknown, ignore: string[]): unknown => {
  const ignored = compileRules(ignore);
  const walk = (v: unknown, path: Segment[]): unknown => {
    if (Array.isArray(v)) {
      if (ignored([...path, ANY_ITEM])) return [];
      return v.map((x, i) => {
        const at: Segment[] = [...path, { t: 'item', at: String(i) }];
        return ignored(at) ? null : walk(x, at);
      });
    }
    if (!v || typeof v !== 'object') return v;
    return Object.fromEntries(Object.entries(v).flatMap(([k, x]) => (ignored([...path, { t: 'key', name: k }]) ? [] : [[k, walk(x, [...path, { t: 'key', name: k }])]])));
  };
  return ignore.length ? walk(value, []) : value;
};

/** Drop ignored paths from a shape that was saved before the rule existed. */
export const withoutIgnored = (shape: Shape, ignore: string[]): Shape => {
  const ignored = compileRules(ignore);
  return Object.fromEntries(
    Object.entries(shape).filter(([p]) => {
      const path = parsePath(p);
      return !path?.length || !ignored(path);
    })
  );
};

const parentsOf = (path: string): string[] => {
  const segments = parsePath(path) ?? [];
  return segments.map((_, i) => formatPath(segments.slice(0, i))).reverse();
};

/** Removed fields, changed types, new fields, and what couldn't be compared because a side was empty. */
export const compareShape = (before: Shape, after: Shape): Change[] => {
  const changes: Change[] = [];
  // Sorted, so a container is always looked at before what's in it.
  const a = new Map(Object.entries(sortKeys(before)));
  const b = new Map(Object.entries(sortKeys(after)));
  const types = (s: string) => s.split('|');
  const known = (s: string) => types(s).filter((t) => t !== 'null');
  /** Containers already reported as gone, new, empty or something else: nothing below them is news. */
  const settled = new Set<string>();
  const missing = (path: string, here: Map<string, string>, there: Map<string, string>, kind: 'removed' | 'added') => {
    const parents = parentsOf(path);
    if (parents.some((p) => settled.has(p))) return;
    const parent = parents[0];
    const inOther = parent === undefined ? undefined : there.get(parent);
    if (inOther !== undefined && path.endsWith('[*]')) {
      // The list is there, with nothing in it.
      settled.add(parent);
      changes.push({ path: parent, kind: 'empty', ...(kind === 'removed' ? { after: 'an empty list' } : { before: 'an empty list' }) });
    } else if (inOther !== undefined && !known(inOther).length) {
      settled.add(parent);
      changes.push({ path: parent, kind: 'empty', ...(kind === 'removed' ? { after: 'null' } : { before: 'null' }) });
    } else {
      settled.add(path);
      changes.push({ path, kind, ...(kind === 'removed' ? { before: here.get(path) } : { after: here.get(path) }) });
    }
  };
  for (const [path, was] of a) {
    const is = b.get(path);
    if (is === undefined || parentsOf(path).some((p) => settled.has(p))) continue;
    const old = known(was);
    const now = known(is);
    // null alongside a type usually means "optional".
    if (old.length && now.length && old.some((t) => !now.includes(t))) {
      settled.add(path);
      changes.push({ path, kind: 'type', before: old.join('|'), after: now.join('|') });
    }
  }
  for (const path of a.keys()) if (!b.has(path)) missing(path, a, b, 'removed');
  for (const path of b.keys()) if (!a.has(path)) missing(path, b, a, 'added');
  return changes;
};

/* ------------------------------------------------------------------ */
/* Values                                                              */
/* ------------------------------------------------------------------ */

const isScalar = (v: unknown) => v === null || ['string', 'number', 'boolean'].includes(typeof v);

/** Pairs of items to compare: matched by a field when there's a rule for it, by position otherwise. */
const pairItems = (a: unknown[], b: unknown[], key: string | undefined) => {
  const byPosition = (x: { v: unknown; i: number }[], y: { v: unknown; i: number }[]) =>
    Array.from({ length: Math.max(x.length, y.length) }, (_, i) => ({ at: String((y[i] ?? x[i]).i), before: x[i], after: y[i] }));
  const all = (list: unknown[]) => list.map((v, i) => ({ v, i }));
  if (!key) return byPosition(all(a), all(b));
  const index = (list: unknown[]) => {
    const byKey = new Map<string, { v: unknown; i: number }>();
    const rest: { v: unknown; i: number }[] = [];
    list.forEach((v, i) => {
      const id = v && typeof v === 'object' && !Array.isArray(v) && Object.hasOwn(v, key) ? (v as Record<string, unknown>)[key] : undefined;
      const label = id !== undefined && id !== null && isScalar(id) ? JSON.stringify(id) : undefined;
      if (label === undefined || byKey.has(label)) rest.push({ v, i });
      else byKey.set(label, { v, i });
    });
    return { byKey, rest };
  };
  const x = index(a);
  const y = index(b);
  const ids = [...new Set([...x.byKey.keys(), ...y.byKey.keys()])];
  return [...ids.map((id) => ({ at: `${key}=${id}`, before: x.byKey.get(id), after: y.byKey.get(id) })), ...byPosition(x.rest, y.rest)];
};

const compareValues = (before: unknown, after: unknown, rules: CompareRules): Change[] => {
  const changes: Change[] = [];
  const ignored = compileRules(rules.ignore);
  const matchers = Object.entries(rules.matchBy ?? {}).flatMap(([p, key]) => {
    const path = parsePath(p);
    return path ? [{ path, key }] : [];
  });
  const keyFor = (path: Segment[]) => matchers.find((m) => m.path.length === path.length && m.path.every((r, i) => segmentMatches(r, path[i])))?.key;
  const walk = (a: { v: unknown } | undefined, b: { v: unknown } | undefined, path: Segment[]) => {
    if (path.length && ignored(path)) return;
    const at = formatPath(path);
    if (!a || !b) {
      changes.push(a ? { path: at, kind: 'removed', before: a.v } : { path: at, kind: 'added', after: b!.v });
      return;
    }
    const was = typeOf(a.v);
    const is = typeOf(b.v);
    if (was !== is) changes.push(was === 'null' || is === 'null' ? { path: at, kind: 'value', before: a.v, after: b.v } : { path: at, kind: 'type', before: was, after: is });
    else if (path.length >= MAX_DEPTH || isScalar(a.v)) {
      if (JSON.stringify(a.v) !== JSON.stringify(b.v)) changes.push({ path: at, kind: 'value', before: a.v, after: b.v });
    } else if (Array.isArray(a.v)) {
      for (const pair of pairItems(a.v, b.v as unknown[], keyFor(path))) walk(pair.before, pair.after, [...path, { t: 'item', at: pair.at }]);
    } else {
      const x = a.v as Record<string, unknown>;
      const y = b.v as Record<string, unknown>;
      const field = (o: Record<string, unknown>, k: string) => (Object.hasOwn(o, k) ? { v: o[k] } : undefined);
      for (const k of new Set([...Object.keys(x), ...Object.keys(y)])) walk(field(x, k), field(y, k), [...path, { t: 'key', name: k }]);
    }
  };
  walk({ v: before }, { v: after }, []);
  return changes;
};

/** Failures first, otherwise in the order they were found. */
const failuresFirst = (changes: Change[]) => [...changes.filter(isBreaking), ...changes.filter((c) => !isBreaking(c))];

export const compareBodies = (before: Body, after: Body, rules: CompareRules): Change[] => {
  if (rules.mode === 'shape' || before.kind !== after.kind) return failuresFirst(compareShape(shapeOfBody(before, rules.ignore), shapeOfBody(after, rules.ignore)));
  if (before.kind === 'json') return failuresFirst(compareValues(before.value, (after as { value: unknown }).value, rules));
  if (before.kind === 'text' && before.text !== (after as { text: string }).text) return [{ path: '$', kind: 'value', before: before.text, after: (after as { text: string }).text }];
  return [];
};

/** Status and content type, which no ignore rule covers. */
export const compareHead = (before: { status: number; contentType: string }, after: { status: number; contentType: string }): Change[] => [
  ...(before.status !== after.status ? [{ path: 'status', kind: 'value' as const, before: before.status, after: after.status }] : []),
  ...(before.contentType !== after.contentType ? [{ path: 'content type', kind: 'value' as const, before: before.contentType || 'none', after: after.contentType || 'none' }] : []),
];

const short = (v: unknown) => {
  const s = JSON.stringify(v) ?? 'nothing';
  return s.length > 60 ? `${s.slice(0, 57)}…` : s;
};

/** One change in words: `$.id changed type: number → string`. */
export const describeChange = (c: Change): string => {
  if (!c.path.startsWith('$')) return `${c.path} changed: ${String(c.before)} → ${String(c.after)}`;
  switch (c.kind) {
    case 'removed':
      return `${c.path} was removed`;
    case 'added':
      return `${c.path} is new`;
    case 'type':
      return `${c.path} changed type: ${String(c.before)} → ${String(c.after)}`;
    case 'value':
      return `${c.path} changed: ${short(c.before)} → ${short(c.after)}`;
    case 'empty':
      return c.after !== undefined ? `${c.path} is ${String(c.after)} now, so what was in it wasn't compared` : `${c.path} was ${String(c.before)}, so what's in it now wasn't compared`;
  }
};

/* ------------------------------------------------------------------ */
/* Two environments                                                    */
/* ------------------------------------------------------------------ */

/** Only these are ever sent twice: anything else could change data in both places. */
const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
export const isSafeMethod = (method: string) => SAFE_METHODS.includes(method.toUpperCase());

export class UnsafeMethodError extends Error {}

/** For `SendHooks.beforeSend`: a pre-request script can turn a GET into something else. */
export const requireSafeMethod = (final: { method: string }) => {
  if (!isSafeMethod(final.method)) throw new UnsafeMethodError(`Its pre-request script changes the method to ${final.method}. Only GET, HEAD and OPTIONS requests are compared.`);
};

/** What each address in this environment is called, longest first: `https://api.test/v1` → `{{baseUrl}}`. */
const addressNames = (variables: Pick<KeyValueItem, 'key' | 'value' | 'enabled'>[], url: string) => {
  const names = new Map<string, string>();
  for (const v of variables) {
    const value = v.value?.trim().replace(/\/+$/, '');
    if (v.enabled === false || !/^https?:\/\/[^/{}\s]+[^{}\s?#]*$/i.test(value ?? '')) continue;
    // Two names for one address: the one people use for the API itself wins.
    if (!names.has(value) || /^base/i.test(v.key)) names.set(value, `{{${v.key.trim()}}}`);
  }
  try {
    const { origin } = new URL(url);
    if (origin !== 'null' && !names.has(origin)) names.set(origin, '{{origin}}');
  } catch {
    /* no usable address */
  }
  return [...names].sort(([a], [b]) => b.length - a.length);
};

const nameAddresses = (names: [string, string][]) => {
  const patterns = names.map(([address, name]) => ({ name, re: new RegExp(`${address.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w:-]|\\.\\w)`, 'gi') }));
  return (text: string) => (/https?:/i.test(text) ? patterns.reduce((out, { re, name }) => out.replace(re, () => name), text) : text);
};

export interface Side {
  response: ApiResponse;
  /** The address the request went to. */
  url: string;
  /** Every variable this side was sent with. */
  variables: KeyValueItem[];
}

/** This side's body without secrets, and with its own addresses replaced by the variable they came from. */
export const comparableBody = (side: Side, redact: Redactor): Body => {
  const named = nameAddresses(addressNames(side.variables, side.url));
  return mapBody(cleanBody(readBody(side.response), redact), (v) => mapJson(v, named, (k) => k));
};

export interface Comparison {
  result: 'same' | 'different' | 'error';
  /** Why there's nothing to compare, when `result` is `error`. */
  message?: string;
  changes: Change[];
}

const problem = (r: ApiResponse) => {
  const detail = typeof r.body === 'object' && r.body && 'message' in r.body ? String((r.body as { message: unknown }).message) : '';
  return `${r.statusText || 'Network error'}${detail ? `: ${detail}` : ''}`;
};

/**
 * Compare what two environments answered. `redact` must know both environments' secrets.
 * @param names The environments, for the message when one didn't answer.
 */
export const compareSides = (a: Side, b: Side, rules: CompareRules, redact: Redactor, names: [string, string]): Comparison => {
  const down = [a, b].flatMap((s, i) => (s.response.status ? [] : [`${names[i]} didn't answer. ${redact(problem(s.response))}`]));
  if (down.length) return { result: 'error', message: down.join(' '), changes: [] };
  const head = (s: Side) => ({ status: s.response.status, contentType: mediaType(s.response) });
  const changes = [...compareHead(head(a), head(b)), ...compareBodies(comparableBody(a, redact), comparableBody(b, redact), rules)];
  return { result: changes.some(isBreaking) ? 'different' : 'same', changes };
};

/* ------------------------------------------------------------------ */
/* Suggestions                                                         */
/* ------------------------------------------------------------------ */

/** Rules for whatever differs between answers that should have been the same. */
export const noisyRules = (bodies: Body[], rules: CompareRules): string[] => {
  const found = new Set<string>();
  for (const body of bodies.slice(1)) for (const c of compareBodies(bodies[0], body, rules)) if (c.kind !== 'empty') found.add(ruleFor(c) ?? '');
  found.delete('');
  // A rule covers everything under it, so drop the narrower ones.
  return [...found].filter((r) => !parentsOf(r).some((p) => found.has(p))).sort();
};

const ID_FIELDS = ['id', '_id', 'uuid', 'key', 'slug', 'code', 'name'];

/** Lists holding the same items in another order, with a field that tells the items apart. */
export const suggestMatchBy = (before: Body, after: Body, rules: CompareRules): Record<string, string> => {
  const found: Record<string, string> = {};
  if (rules.mode !== 'values' || before.kind !== 'json' || after.kind !== 'json') return found;
  const ids = (list: unknown[], key: string) => {
    const values = list.map((v) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[key] : undefined));
    return values.every((v) => typeof v === 'string' || typeof v === 'number') && new Set(values).size === values.length ? values.map(String) : undefined;
  };
  const walk = (a: unknown, b: unknown, path: Segment[]) => {
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || path.length >= MAX_DEPTH) return;
    if (Array.isArray(a) && Array.isArray(b)) {
      const at = formatPath(path);
      if (rules.matchBy?.[at] || found[at] || !a.length || !b.length) return;
      for (const key of ID_FIELDS) {
        const x = ids(a, key);
        const y = ids(b, key);
        const shared = x && y?.filter((v) => x.includes(v));
        if (!x || !y || !shared?.length) continue;
        if (x.filter((v) => y.includes(v)).join('\u0000') !== shared.join('\u0000')) found[at] = key;
        return;
      }
      a.forEach((v, i) => walk(v, b[i], [...path, ANY_ITEM]));
    } else if (!Array.isArray(a) && !Array.isArray(b)) {
      for (const [k, v] of Object.entries(a)) if (Object.hasOwn(b, k)) walk(v, (b as Record<string, unknown>)[k], [...path, { t: 'key', name: k }]);
    }
  };
  walk(before.value, after.value, []);
  return found;
};
