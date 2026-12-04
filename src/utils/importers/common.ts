/** Shared pieces for the Insomnia, Bruno and HAR importers. */
import { v4 as uuidv4 } from 'uuid';
import type { ApiRequest, AuthDetails, BodyDetails, Collection, Environment, HttpMethod, KeyValueItem, RequestItem } from '../../types';
import { createDefaultRequest } from '../collection';

export interface ImportResult {
  collection: Collection;
  /** Environments that came with the collection (Insomnia sub-environments, Bruno environments). */
  environments: Environment[];
  /** Things that were skipped or couldn't be converted, for the summary toast. */
  warnings: string[];
}

let seq = 0;
export const kv = (key: string, value: unknown, enabled = true): KeyValueItem => ({
  id: Date.now() * 1000 + (seq++ % 1000),
  key,
  value: value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value),
  enabled,
});

export const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
export const method = (m: unknown): HttpMethod => {
  const up = String(m ?? 'GET').toUpperCase() as HttpMethod;
  return METHODS.includes(up) ? up : 'GET';
};

/** Split `?a=1&b=2` off a URL into query params (so they show in the Params tab). */
export const splitQuery = (url: string): { url: string; query: KeyValueItem[] } => {
  const i = url.indexOf('?');
  if (i < 0) return { url, query: [] };
  const query = url
    .slice(i + 1)
    .split('&')
    .filter(Boolean)
    .map((pair) => {
      const [k, ...v] = pair.split('=');
      const dec = (s: string) => {
        try {
          return decodeURIComponent(s.replace(/\+/g, ' '));
        } catch {
          return s;
        }
      };
      return kv(dec(k), dec(v.join('=')));
    });
  return { url: url.slice(0, i), query };
};

/** A request body from a MIME type and text (or form params). */
export const bodyFrom = (mime: string | undefined, text: string | undefined, params?: KeyValueItem[]): BodyDetails => {
  const m = (mime ?? '').toLowerCase();
  if (m.includes('x-www-form-urlencoded')) return { type: 'x-www-form-urlencoded', urlEncoded: params?.length ? params : splitQuery(`?${text ?? ''}`).query };
  if (m.includes('multipart/form-data')) return { type: 'form-data', formData: params ?? [] };
  if (!text) return { type: 'none' };
  if (m.includes('graphql')) {
    try {
      const parsed = JSON.parse(text) as { query?: string; variables?: unknown };
      if (parsed.query) return { type: 'graphql', graphqlQuery: parsed.query, graphqlVariables: parsed.variables ? JSON.stringify(parsed.variables, null, 2) : '' };
    } catch {
      /* fall through to raw */
    }
  }
  if (m.includes('json') || (!m && /^\s*[[{]/.test(text))) return { type: 'json', jsonBody: text };
  return { type: 'raw', rawBody: text, rawContentType: mime || 'text/plain' };
};

export const request = (patch: Partial<ApiRequest>): ApiRequest => ({ ...createDefaultRequest(), queryParams: [], headers: [], ...patch });

export const requestItem = (name: string, req: ApiRequest, extra: Partial<RequestItem> = {}): RequestItem => ({
  id: uuidv4(),
  type: 'request',
  name: name || `${req.method} ${req.url}`,
  request: req,
  responses: [],
  ...extra,
});

export const id = () => uuidv4();

/** Bearer / basic / API key from loosely shaped input. `undefined` = inherit from the parent. */
export const authOf = (a: { type?: string; token?: string; username?: string; password?: string; key?: string; value?: string; in?: string } | undefined): AuthDetails | undefined => {
  if (!a?.type) return undefined;
  switch (a.type) {
    case 'none':
      return { type: 'none' };
    case 'bearer':
      return { type: 'bearer', token: a.token ?? '' };
    case 'basic':
      return { type: 'basic', basicUser: a.username ?? '', basicPass: a.password ?? '' };
    case 'apikey':
      return { type: 'apiKey', apiKeyKey: a.key ?? '', apiKeyValue: a.value ?? '', apiKeyAddTo: a.in === 'query' ? 'query' : 'header' };
    default:
      return undefined;
  }
};

/** Variables from a plain `{ name: value }` object (nested objects are flattened to `a.b`). */
export const varsFromObject = (data: unknown, prefix = ''): KeyValueItem[] =>
  data && typeof data === 'object' && !Array.isArray(data)
    ? Object.entries(data as Record<string, unknown>).flatMap(([k, v]) =>
        v && typeof v === 'object' && !Array.isArray(v) ? varsFromObject(v, `${prefix}${k}.`) : [kv(`${prefix}${k}`, v)]
      )
    : [];
