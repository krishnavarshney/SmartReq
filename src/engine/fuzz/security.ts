/** What a spec says about credentials, and which parts of a request carry them. */
import type { ApiRequest, FinalApiRequest } from '../../types';
import { deref } from '../../utils/contract';
import { parseQueryString, splitUrl } from '../../utils/http-data';
import { isSecretName } from '../../utils/secrets';
import { isObject, type Schema } from './schema';

export interface Security {
  /** 'unknown' when the spec asks for something this can't read. */
  required: boolean | 'unknown';
  /** Lower-cased header names that carry a credential. */
  headers: Set<string>;
  query: Set<string>;
}

/** The operation's `security` replaces the root one. `[]` or an empty `{}` alternative means public. */
export const securityOf = (spec: Schema, operation: Schema): Security => {
  const out: Security = { required: false, headers: new Set(['authorization']), query: new Set() };
  const schemes: Schema = { ...spec.securityDefinitions, ...spec.components?.securitySchemes };
  for (const raw of Object.values(schemes)) {
    const s = deref(spec, raw);
    if (s?.type !== 'apiKey' || typeof s.name !== 'string') continue;
    if (s.in === 'header') out.headers.add(s.name.toLowerCase());
    if (s.in === 'query') out.query.add(s.name);
    if (s.in === 'cookie') out.headers.add('cookie');
  }
  const security = operation.security ?? spec.security;
  if (!Array.isArray(security) || !security.length) return out;
  if (security.some((alternative) => !isObject(alternative) || !Object.keys(alternative).length)) return out;
  const readable = security.some((alternative) =>
    Object.keys(alternative).every((name) => ['apiKey', 'http', 'basic', 'oauth2', 'openIdConnect'].includes(deref(spec, schemes[name])?.type))
  );
  out.required = readable ? true : 'unknown';
  return out;
};

/** Headers every client sends, which can't be what lets a request in. */
const PLAIN_HEADERS = ['accept', 'accept-language', 'accept-encoding', 'accept-charset', 'content-type', 'content-length', 'user-agent', 'cache-control', 'pragma', 'origin', 'referer', 'host'];

const hasSecretField = (value: unknown, depth = 0): boolean =>
  depth < 20 &&
  !!value &&
  typeof value === 'object' &&
  Object.entries(value).some(([k, v]) => (typeof v === 'string' && v !== '' && isSecretName(k)) || hasSecretField(v, depth + 1));

export type AuthPlan = { keepHeaders: string[]; keepQuery: string[] } | { reason: string };

/**
 * How to send `final` without credentials. Everything that isn't plainly harmless goes, so a 2xx
 * really was answered without them. Gives a reason instead when a claim wouldn't be safe.
 */
export const planWithoutAuth = (security: Security, request: ApiRequest, final: FinalApiRequest, body: unknown, declared: { headers: string[]; query: string[] }): AuthPlan => {
  if (security.required === 'unknown') return { reason: 'The spec uses a kind of authentication that can\'t be read here, so the check without credentials was left out.' };
  const isHeaderCredential = (name: string) => security.headers.has(name.toLowerCase()) || isSecretName(name);
  const isQueryCredential = (name: string) => security.query.has(name) || isSecretName(name) || (request.auth.type === 'apiKey' && request.auth.apiKeyAddTo === 'query' && request.auth.apiKeyKey === name);
  const authHeader = request.auth.type === 'apiKey' && request.auth.apiKeyAddTo !== 'query' ? request.auth.apiKeyKey?.toLowerCase() : undefined;
  const headers = final.headers.filter((h) => h.enabled && h.key.trim() && h.value).map((h) => h.key.trim());
  const query = parseQueryString(splitUrl(final.url).query).map((p) => p.key);

  if (hasSecretField(body)) return { reason: 'The body has a field that looks like a credential, so the check without credentials was left out.' };
  const known = headers.some((h) => security.headers.has(h.toLowerCase())) || query.some((q) => security.query.has(q));
  const custom = headers.filter((h) => !PLAIN_HEADERS.includes(h.toLowerCase()));
  if (!known && (custom.length || query.some(isQueryCredential))) {
    return { reason: 'The spec asks for authentication, but it isn\'t clear which header or parameter carries it, so the check without credentials was left out.' };
  }
  const keepHeaders = [...PLAIN_HEADERS, ...declared.headers.map((h) => h.toLowerCase())].filter((h) => !isHeaderCredential(h) && h !== authHeader);
  return { keepHeaders, keepQuery: declared.query.filter((q) => !isQueryCredential(q)) };
};
