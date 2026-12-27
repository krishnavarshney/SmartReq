/**
 * Put a case's changes into a request that's already built, after variables and scripts.
 * URL parts are percent-encoded and the body is edited as parsed JSON, so a value can only
 * ever be a value.
 */
import { buildFinalRequest, normalizeUrl } from '../../api';
import type { ApiRequest, FinalApiRequest, KeyValueItem } from '../../types';
import { jsoncToJson } from '../../utils/jsonc';
import { safeDecode, splitUrl } from '../../utils/http-data';
import type { BodyPath, Change } from './types';

type BodyChange = Extract<Change, { in: 'body' }>;
type PathChange = Extract<Change, { in: 'path' }>;

const setOwn = (target: Record<string, unknown>, key: string, value: unknown) =>
  // A plain assignment to `__proto__` would change the prototype and send nothing.
  Object.defineProperty(target, key, { value, enumerable: true, configurable: true, writable: true });

export const setAt = (root: unknown, path: BodyPath, op: 'set' | 'remove', value?: unknown): unknown => {
  if (!path.length) return op === 'set' ? value : undefined;
  const [head, ...rest] = path;
  if (Array.isArray(root)) {
    const copy = [...root];
    if (op === 'remove' && !rest.length) copy.splice(Number(head), 1);
    else copy[Number(head)] = setAt(root[Number(head)], rest, op, value);
    return copy;
  }
  const copy: Record<string, unknown> = {};
  let found = false;
  const source = root && typeof root === 'object' ? (root as Record<string, unknown>) : {};
  for (const [k, v] of Object.entries(source)) {
    if (k !== head) setOwn(copy, k, v);
    else {
      found = true;
      if (op === 'remove' && !rest.length) continue;
      setOwn(copy, k, setAt(v, rest, op, value));
    }
  }
  if (!found && op === 'set') setOwn(copy, String(head), setAt(undefined, rest, op, value));
  return copy;
};

export const applyToBody = (body: unknown, changes: Change[]): unknown =>
  changes
    .filter((c): c is BodyChange => c.in === 'body')
    .reduce((acc, c) => setAt(acc, c.path, c.op, c.op === 'set' ? c.value : undefined), body);

const encodePath = (value: string) => encodeURIComponent(value);

const segmentPattern = (template: string) => {
  const names: string[] = [];
  const source = template
    .split(/(\{[^}]+\})/)
    .map((part) => {
      if (!/^\{[^}]+\}$/.test(part)) return part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      names.push(part.slice(1, -1));
      return '(.+?)';
    })
    .join('');
  return { regex: new RegExp(`^${source}$`), names };
};

/** The values of a path segment such as `{id}.json`, by parameter name. */
export const readSegment = (template: string, segment: string): Record<string, string> | null => {
  const { regex, names } = segmentPattern(template);
  const m = regex.exec(segment);
  return m && Object.fromEntries(names.map((n, i) => [n, m[i + 1]]));
};

/** Where the path of `url` starts, or -1 when there isn't one. */
const pathStart = (url: string) => {
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(url)?.[0].length ?? 0;
  return url.indexOf('/', scheme);
};

/** Path segments from the last one. `null` when the URL has no such segment. */
export const replaceSegment = (base: string, change: PathChange, read = true): string | null => {
  const start = pathStart(base);
  if (start < 0) return null;
  const trailing = base.endsWith('/') ? '/' : '';
  const segments = base.slice(start + 1, base.length - trailing.length).split('/');
  const at = segments.length - 1 - change.fromEnd;
  if (at < 0) return null;
  if (change.template === `{${change.name}}`) segments[at] = encodePath(change.value);
  else {
    const values = read ? readSegment(change.template, segments[at]) : null;
    if (!values) return null;
    segments[at] = change.template.replace(/\{([^}]+)\}/g, (_, name: string) => (name === change.name ? encodePath(change.value) : values[name]));
  }
  return `${base.slice(0, start + 1)}${segments.join('/')}${trailing}`;
};

const replaceQuery = (query: string, name: string, value: string | string[] | undefined): string => {
  const values = value === undefined ? [] : Array.isArray(value) ? value : [value];
  const parts = values.map((v) => `${encodeURIComponent(name)}=${encodeURIComponent(v)}`);
  const out: string[] = [];
  let placed = false;
  for (const part of query.split('&').filter(Boolean)) {
    if (safeDecode(part.split('=')[0]) !== name) out.push(part);
    else if (!placed) {
      out.push(...parts);
      placed = true;
    }
  }
  return (placed ? out : [...out, ...parts]).join('&');
};

export const applyChanges = (final: FinalApiRequest, changes: Change[]): FinalApiRequest => {
  const url = normalizeUrl(final.url);
  let { base, query } = splitUrl(url);
  let headers: KeyValueItem[] = final.headers;
  for (const c of changes) {
    if (c.in === 'path') base = replaceSegment(base, c) ?? base;
    else if (c.in === 'query') query = replaceQuery(query, c.name, c.value);
    else if (c.in === 'header') {
      headers = headers.filter((h) => h.key.trim().toLowerCase() !== c.name.toLowerCase());
      if (c.value !== undefined) headers = [...headers, { id: -3, key: c.name, value: c.value, enabled: true }];
    } else if (c.in === 'auth') {
      headers = headers.filter((h) => c.keepHeaders.includes(h.key.trim().toLowerCase()));
      query = query.split('&').filter((p) => p && c.keepQuery.includes(safeDecode(p.split('=')[0]))).join('&');
    }
  }
  const withoutAuth = changes.some((c) => c.in === 'auth');
  return {
    ...final,
    url: query ? `${base}?${query}` : base,
    headers,
    // A redirect to a sign-in page would answer 200 and look like the endpoint let us in.
    ...(withoutAuth ? { settings: { ...final.settings, followRedirects: false } } : {}),
    ...(changes.some((c) => c.in === 'body') ? { body: JSON.stringify(applyToBody(JSON.parse(final.body as string), changes)) } : {}),
  };
};

/** The JSON a built request carries, or undefined when its body isn't JSON. */
export const jsonBodyOf = (request: ApiRequest, final: FinalApiRequest): unknown => {
  if (typeof final.body !== 'string' || !final.body.trim()) return undefined;
  if (request.body.type !== 'json' && !(request.body.type === 'raw' && /json/i.test(request.body.rawContentType ?? ''))) return undefined;
  try {
    return JSON.parse(final.body);
  } catch {
    return undefined;
  }
};

/** Does the script look at the body, for example to sign it? */
const readsBody = (script: string | undefined) => /\bbody\b/.test(script ?? '');

/**
 * The request a case sends. Built fresh each time, so timestamps and signatures are current.
 *
 * Changes go in after the pre-request script, so a script that signs the body would sign the
 * saved one. When a script mentions the body it's run again with the changed body as text. A
 * script that signs the URL still sees the saved URL.
 */
export const buildCase = (request: ApiRequest, variables: KeyValueItem[], changes: Change[]): FinalApiRequest => {
  const final = buildFinalRequest(request, {}, variables);
  if (final.preRequestError || !changes.length) return { ...final, url: normalizeUrl(final.url) };
  const changed = applyChanges(final, changes);
  if (!changes.some((c) => c.in === 'body') || !readsBody(request.preRequestScript)) return changed;
  const text = changed.body as string;
  const signed = buildFinalRequest({ ...request, body: { ...request.body, type: 'raw', rawBody: text, rawContentType: 'application/json' } }, {}, variables);
  if (signed.preRequestError) return signed;
  // The body itself is taken as it was: building it again would fill in a generated `{{name}}`.
  return { ...applyChanges(signed, changes.filter((c) => c.in !== 'body')), body: text };
};

/**
 * The same case as an editable request. Variables stay in place where they can, so credentials
 * aren't copied out of the environment.
 */
export const toRequest = (request: ApiRequest, sent: FinalApiRequest, changes: Change[]): ApiRequest => {
  const out = structuredClone(request);
  const id = Date.now();
  const { base, query } = splitUrl(out.url);
  let url = base;
  let rows = out.queryParams.filter((p) => p.key);
  if (!rows.some((p) => p.enabled) && query) {
    rows = [...rows, ...query.split('&').filter(Boolean).map((p, i) => ({ id: id + i, key: safeDecode(p.split('=')[0]), value: safeDecode(p.split('=').slice(1).join('=')), enabled: true }))];
  }
  changes.forEach((c, i) => {
    if (c.in === 'query') {
      const values = c.value === undefined ? [] : Array.isArray(c.value) ? c.value : [c.value];
      const at = rows.findIndex((r) => r.enabled && r.key === c.name);
      const next = values.map((value, j) => ({ id: id + 1000 + i * 100 + j, key: c.name, value, enabled: true, encode: true }));
      const kept = rows.filter((r) => !(r.enabled && r.key === c.name));
      rows = at < 0 ? [...kept, ...next] : [...kept.slice(0, at), ...next, ...kept.slice(at)];
    } else if (c.in === 'path') {
      url = replaceSegment(url, c, false) ?? splitUrl(sent.url).base;
    } else if (c.in === 'header') {
      out.headers = out.headers.filter((h) => h.key.trim().toLowerCase() !== c.name.toLowerCase());
      if (c.value !== undefined) out.headers.push({ id: id + 2000 + i, key: c.name, value: c.value, enabled: true });
    } else if (c.in === 'auth') {
      out.auth = { type: 'none' };
      out.headers = out.headers.filter((h) => c.keepHeaders.includes(h.key.trim().toLowerCase()));
      rows = rows.filter((r) => c.keepQuery.includes(r.key));
      out.settings = { ...out.settings, followRedirects: false };
    }
  });
  if (changes.some((c) => c.in === 'body')) {
    let template: unknown;
    try {
      template = JSON.parse(jsoncToJson((request.body.type === 'json' ? request.body.jsonBody : request.body.rawBody) ?? ''));
    } catch {
      template = undefined;
    }
    const value = template === undefined ? JSON.parse(sent.body as string) : applyToBody(template, changes);
    out.body = { ...out.body, type: 'json', jsonBody: JSON.stringify(value, null, 2) };
  }
  out.queryParams = rows;
  const enabled = rows.filter((r) => r.enabled);
  // The URL bar shows the parameters too. Braces are escaped there so a generated `{{x}}` isn't read as a variable.
  const changedNames = new Set(changes.flatMap((c) => (c.in === 'query' ? [c.name] : [])));
  out.url = enabled.length
    ? `${url}?${enabled.map((r) => (changedNames.has(r.key) ? `${encodeURIComponent(r.key)}=${encodeURIComponent(r.value)}` : `${r.key.replace(/[&#=]/g, encodeURIComponent)}=${r.value.replace(/[&#]/g, encodeURIComponent)}`)).join('&')}`
    : url;
  return out;
};
