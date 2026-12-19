/**
 * Share a request as a link with no server: the request is encoded into the URL
 * fragment (`#share=...`), which browsers never send to a server.
 *
 * Payload: `{ v: 1, n: name, r: request }` as JSON, deflated with
 * CompressionStream('deflate-raw') and base64url-encoded behind a `z.` prefix, or
 * plain base64url JSON behind a `j.` prefix where CompressionStream is missing.
 *
 * Secrets never go into a link: auth secret values and secret-looking headers,
 * query params and form fields are emptied unless they are `{{variable}}` references.
 *
 * Decoding treats the link as untrusted input: the encoded and decoded sizes are
 * capped (decompression stops at the cap), the payload is schema-checked field by
 * field into fresh objects, unknown fields are dropped and `__proto__` style keys
 * never survive parsing.
 */
import type { ApiRequest, AuthDetails, AuthType, BodyDetails, BodyType, GrantType, HttpMethod, KeyValueItem, RequestProtocol, RequestSettings } from '../types';
import { parseQueryString, serializeQuery, splitUrl } from './http-data';
import { isDynamicVariable } from './interpolation';

export const SHARE_VERSION = 1;
export const SHARE_PREFIX = '#share=';
/** Largest decoded (JSON) payload a link may carry. */
export const MAX_SHARE_BYTES = 64 * 1024;
/** Largest encoded fragment accepted. Base64 of incompressible data is ~4/3 of the bytes. */
export const MAX_SHARE_ENCODED = Math.ceil((MAX_SHARE_BYTES * 4) / 3) + 16;
const MAX_ROWS = 500;

export class ShareLinkError extends Error {}

export interface SharedRequest {
  name: string;
  request: ApiRequest;
}

export interface EncodeResult {
  /** The fragment payload, without `#share=`. */
  payload: string;
  /** Human labels of all values and scripts removed, e.g. "Bearer token", "Pre-request script". */
  removed: string[];
  /** Human labels of secret values removed, e.g. "Bearer token", "Header Cookie". */
  removedSecrets: string[];
  /** Human labels of scripts removed, e.g. "Pre-request script", "Test script". */
  removedScripts: string[];
  /** Non-dynamic `{{variable}}` names referenced by the shared request. */
  variables: string[];
}

// ---------------------------------------------------------------------------
// Secret stripping

const SECRET_NAME_EXACT = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|api[-_]?key|apikey|x-auth|x-auth-key)$/i;
const SECRET_NAME_PART = /token|secret|passw|pwd|api[-_]?key|credential|session/i;

/** True for header, query or form field names whose values are usually secret. */
export const isSecretName = (name: string): boolean => SECRET_NAME_EXACT.test(name.trim()) || SECRET_NAME_PART.test(name);

const VAR_RE = /\{\{[^{}]*\}\}/g;

/**
 * True when a value only points at variables, e.g. `{{token}}`, `{{vault.github}}` or
 * `Bearer {{token}}`: the recipient's own variables fill it in, so nothing leaks.
 */
export const isVariableReference = (value: string): boolean => {
  if (!/\{\{[^{}]*\}\}/.test(value)) return false;
  const rest = value.replace(VAR_RE, '').trim();
  return rest === '' || /^(bearer|basic|token|digest|apikey)$/i.test(rest);
};

/** Keep `value` if it is empty or a variable reference; otherwise count it as removed and blank it. */
const scrub = (value: string | undefined, label: string, removed: string[]): string | undefined => {
  if (value === undefined || value === '' || isVariableReference(value)) return value;
  removed.push(label);
  return '';
};

const scrubRows = (rows: KeyValueItem[] | undefined, kind: string, removed: string[]): KeyValueItem[] | undefined =>
  rows?.map((row) => (isSecretName(row.key) ? { ...row, value: scrub(row.value, `${kind} ${row.key}`, removed) ?? '' } : row));

/** Remove secret query values and a password in `user:pass@host` from a URL template. */
const scrubUrl = (url: string): { url: string; password: boolean; query: boolean } => {
  let out = url;
  let password = false;
  const userinfo = /^([a-z][a-z0-9+.-]*:\/\/)([^/?#@]*)@/i.exec(out);
  if (userinfo && userinfo[2].includes(':')) {
    const [user, ...rest] = userinfo[2].split(':');
    const pass = rest.join(':');
    if (pass && !isVariableReference(pass)) {
      password = true;
      out = `${userinfo[1]}${user}@${out.slice(userinfo[0].length)}`;
    }
  }
  const { base, query, hash } = splitUrl(out);
  const params = parseQueryString(query);
  if (!params.some((p) => isSecretName(p.key) && p.value && !isVariableReference(p.value))) return { url: out, password, query: false };
  const cleaned = params.map((p) => (isSecretName(p.key) ? { ...p, value: scrub(p.value, '', []) ?? '' } : p));
  return { url: `${base}?${serializeQuery(cleaned)}${hash}`, password, query: true };
};

/**
 * A copy of `request` that is safe to put in a link, plus a list of what was removed.
 * Scripts are left out: they may hold secrets, and a link should never carry code.
 */
export const stripSecrets = (
  request: ApiRequest
): { request: ApiRequest; removed: string[]; removedSecrets: string[]; removedScripts: string[] } => {
  const removedSecrets: string[] = [];
  const removedScripts: string[] = [];
  const auth = request.auth ?? { type: 'none' };
  const safeAuth: AuthDetails = { type: auth.type };
  if (auth.type === 'bearer' || auth.type === 'jwt') {
    safeAuth.token = scrub(auth.token, auth.type === 'jwt' ? 'JWT' : 'Bearer token', removedSecrets);
  } else if (auth.type === 'basic') {
    safeAuth.basicUser = auth.basicUser;
    safeAuth.basicPass = scrub(auth.basicPass, 'Basic auth password', removedSecrets);
  } else if (auth.type === 'apiKey') {
    safeAuth.apiKeyKey = auth.apiKeyKey;
    safeAuth.apiKeyValue = scrub(auth.apiKeyValue, 'API key', removedSecrets);
    safeAuth.apiKeyAddTo = auth.apiKeyAddTo;
  } else if (auth.type === 'oauth2' && auth.oauth2) {
    const o = auth.oauth2;
    safeAuth.oauth2 = {
      grantType: o.grantType,
      accessTokenUrl: o.accessTokenUrl,
      authUrl: o.authUrl,
      callbackUrl: o.callbackUrl,
      clientId: o.clientId,
      scope: o.scope,
      username: o.username,
      accessToken: scrub(o.accessToken, 'OAuth 2.0 access token', removedSecrets),
      clientSecret: scrub(o.clientSecret, 'OAuth 2.0 client secret', removedSecrets),
      password: scrub(o.password, 'OAuth 2.0 password', removedSecrets),
    };
  }

  // The URL first, so its query and the params list (kept in sync by the editor) stay aligned.
  const cleanUrl = scrubUrl(request.url ?? '');
  const url = cleanUrl.url;
  if (cleanUrl.password) removedSecrets.push('Password in URL');
  const before = removedSecrets.length;
  const queryParams = scrubRows(request.queryParams, 'Query', removedSecrets) ?? [];
  // A secret in the URL's query is normally also a params row; count it once.
  if (cleanUrl.query && removedSecrets.length === before) removedSecrets.push('Query value');

  const body = request.body ?? { type: 'none' };
  const safeBody: BodyDetails = {
    ...body,
    formData: scrubRows(body.formData, 'Form field', removedSecrets),
    urlEncoded: scrubRows(body.urlEncoded, 'Form field', removedSecrets),
  };

  const safe: ApiRequest = {
    ...request,
    url,
    queryParams,
    headers: scrubRows(request.headers, 'Header', removedSecrets) ?? [],
    auth: safeAuth,
    body: safeBody,
  };
  if (request.preRequestScript?.trim()) removedScripts.push('Pre-request script');
  if (request.testScript?.trim()) removedScripts.push('Test script');
  delete safe.preRequestScript;
  delete safe.testScript;
  const removed = [...removedSecrets, ...removedScripts];
  return { request: safe, removed, removedSecrets, removedScripts };
};

/**
 * Collect unique non-dynamic `{{variable}}` names referenced by `request`
 * (URL, enabled params/headers/path vars, auth fields, and body).
 */
export const extractRequestVariables = (request: ApiRequest): string[] => {
  const seen = new Set<string>();
  const vars: string[] = [];

  const scan = (text: string | undefined) => {
    if (!text || !text.includes('{{')) return;
    for (const match of text.matchAll(/\{\{([^{}]+)\}\}/g)) {
      const name = match[1].trim();
      if (!name || isDynamicVariable(name)) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      vars.push(name);
    }
  };

  const scanRows = (rows: KeyValueItem[] | undefined) => {
    for (const row of rows ?? []) {
      if (!row.enabled) continue;
      scan(row.key);
      scan(row.value);
    }
  };

  scan(request.url);
  scanRows(request.queryParams);
  scanRows(request.headers);
  scanRows(request.pathVariables);

  const auth = request.auth;
  if (auth) {
    if (auth.type === 'bearer' || auth.type === 'jwt') scan(auth.token);
    else if (auth.type === 'basic') {
      scan(auth.basicUser);
      scan(auth.basicPass);
    } else if (auth.type === 'apiKey') {
      scan(auth.apiKeyKey);
      scan(auth.apiKeyValue);
    } else if (auth.type === 'oauth2' && auth.oauth2) {
      const o = auth.oauth2;
      scan(o.accessTokenUrl);
      scan(o.authUrl);
      scan(o.callbackUrl);
      scan(o.clientId);
      scan(o.clientSecret);
      scan(o.scope);
      scan(o.username);
      scan(o.password);
      scan(o.accessToken);
    }
  }

  const body = request.body;
  if (body) {
    if (body.type === 'json') scan(body.jsonBody);
    else if (body.type === 'raw') scan(body.rawBody);
    else if (body.type === 'graphql') {
      scan(body.graphqlQuery);
      scan(body.graphqlVariables);
    } else if (body.type === 'form-data') scanRows(body.formData);
    else if (body.type === 'x-www-form-urlencoded') scanRows(body.urlEncoded);
  }

  return vars;
};

// ---------------------------------------------------------------------------
// Bytes <-> base64url

const toBase64Url = (bytes: Uint8Array): string => {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
};

const fromBase64Url = (text: string): Uint8Array => {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new ShareLinkError('This share link is damaged.');
  const b64 = text.replace(/-/g, '+').replace(/_/g, '/');
  let bin: string;
  try {
    bin = atob(b64 + '='.repeat((4 - (b64.length % 4)) % 4));
  } catch {
    throw new ShareLinkError('This share link is damaged.');
  }
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
};

const hasCompression = () => typeof CompressionStream === 'function' && typeof DecompressionStream === 'function';

/** Run bytes through a (de)compression stream, stopping once more than `limit` bytes come out. */
const pipe = async (bytes: Uint8Array, stream: CompressionStream | DecompressionStream, limit: number): Promise<Uint8Array> => {
  const writer = stream.writable.getWriter();
  // Errors surface through the reader; swallow them here so they are not unhandled.
  writer.write(bytes as Uint8Array<ArrayBuffer>).catch(() => {});
  writer.close().catch(() => {});
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > limit) {
      reader.cancel().catch(() => {});
      throw new ShareLinkError('This shared request is too large to open.');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
};

// ---------------------------------------------------------------------------
// Encode

/** The fields of a request that go into a link (after `stripSecrets`). */
const toWire = (request: ApiRequest) => {
  const rows = (items: KeyValueItem[] | undefined) =>
    (items ?? [])
      .filter((r) => r.key || r.value)
      .map((r) => ({ key: r.key, value: r.value, ...(r.enabled ? {} : { enabled: false }), ...(r.encode === false ? { encode: false } : {}) }));
  const b = request.body;
  const body: Record<string, unknown> = { type: b.type };
  if (b.jsonBody) body.jsonBody = b.jsonBody;
  if (b.formData?.length) body.formData = rows(b.formData);
  if (b.urlEncoded?.length) body.urlEncoded = rows(b.urlEncoded);
  if (b.graphqlQuery) body.graphqlQuery = b.graphqlQuery;
  if (b.graphqlVariables) body.graphqlVariables = b.graphqlVariables;
  if (b.rawBody) body.rawBody = b.rawBody;
  if (b.rawContentType) body.rawContentType = b.rawContentType;
  return {
    ...(request.protocol ? { protocol: request.protocol } : {}),
    method: request.method,
    url: request.url,
    queryParams: rows(request.queryParams),
    headers: rows(request.headers),
    ...(request.pathVariables?.length ? { pathVariables: rows(request.pathVariables) } : {}),
    auth: JSON.parse(JSON.stringify(request.auth)) as AuthDetails,
    body,
    settings: request.settings,
  };
};

/** Encode a request for a share link. Secrets and scripts are removed first; `removed` says which. */
export const encodeShareLink = async (request: ApiRequest, name: string): Promise<EncodeResult> => {
  const { request: safe, removed, removedSecrets, removedScripts } = stripSecrets(request);
  const variables = extractRequestVariables(safe);
  const json = JSON.stringify({ v: SHARE_VERSION, n: name, r: toWire(safe) });
  const bytes = new TextEncoder().encode(json);
  if (bytes.length > MAX_SHARE_BYTES) throw new ShareLinkError('This request is too large to share as a link.');
  if (hasCompression()) {
    try {
      const packed = await pipe(bytes, new CompressionStream('deflate-raw'), MAX_SHARE_BYTES * 2);
      return { payload: `z.${toBase64Url(packed)}`, removed, removedSecrets, removedScripts, variables };
    } catch (e) {
      if (e instanceof ShareLinkError) throw e;
      // 'deflate-raw' unsupported in this browser: fall through to plain JSON.
    }
  }
  return { payload: `j.${toBase64Url(bytes)}`, removed, removedSecrets, removedScripts, variables };
};

/** Full link for the current page, e.g. `https://app.example/#share=z.abc`. */
export const buildShareUrl = (payload: string, base: string): string => `${base.split('#')[0]}${SHARE_PREFIX}${payload}`;

// ---------------------------------------------------------------------------
// Decode and validate

const METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];
const AUTH_TYPES: readonly AuthType[] = ['inherit', 'none', 'bearer', 'basic', 'apiKey', 'jwt', 'oauth2'];
const BODY_TYPES: readonly BodyType[] = ['none', 'json', 'form-data', 'x-www-form-urlencoded', 'graphql', 'raw'];
const GRANT_TYPES: readonly GrantType[] = ['authorization_code', 'password_credentials', 'client_credentials', 'implicit'];
const PROTOCOLS: readonly RequestProtocol[] = ['ws', 'sse'];
const BANNED_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

type Obj = Record<string, unknown>;
const bad = (what: string): never => {
  throw new ShareLinkError(`This share link is not valid (${what}).`);
};
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneOf = <T extends string>(v: unknown, list: readonly T[]): T | undefined => (list as readonly unknown[]).includes(v) ? (v as T) : undefined;
const str = (v: unknown, field: string): string | undefined => {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== 'string') bad(field);
  return v as string;
};

let rowId = 0;
const readRows = (v: unknown, field: string): KeyValueItem[] => {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > MAX_ROWS) return bad(field);
  const base = Date.now() * 1000;
  return v.map((row) => {
    if (!isObj(row)) bad(field);
    const r = row as Obj;
    const item: KeyValueItem = { id: base + rowId++, key: str(r.key, field) ?? '', value: str(r.value, field) ?? '', enabled: r.enabled !== false };
    if (r.encode === false) item.encode = false;
    return item;
  });
};

const readAuth = (v: unknown): AuthDetails => {
  if (v === undefined) return { type: 'none' };
  if (!isObj(v)) return bad('auth');
  const type = oneOf(v.type, AUTH_TYPES) ?? bad('auth type');
  const auth: AuthDetails = { type };
  if (type === 'bearer' || type === 'jwt') auth.token = str(v.token, 'auth') ?? '';
  if (type === 'basic') {
    auth.basicUser = str(v.basicUser, 'auth') ?? '';
    auth.basicPass = str(v.basicPass, 'auth') ?? '';
  }
  if (type === 'apiKey') {
    auth.apiKeyKey = str(v.apiKeyKey, 'auth') ?? '';
    auth.apiKeyValue = str(v.apiKeyValue, 'auth') ?? '';
    auth.apiKeyAddTo = oneOf(v.apiKeyAddTo, ['header', 'query'] as const) ?? 'header';
  }
  if (type === 'oauth2' && v.oauth2 !== undefined) {
    if (!isObj(v.oauth2)) return bad('auth');
    const o = v.oauth2;
    auth.oauth2 = { grantType: oneOf(o.grantType, GRANT_TYPES) ?? 'client_credentials' };
    for (const k of ['accessToken', 'accessTokenUrl', 'clientId', 'clientSecret', 'scope', 'username', 'password', 'callbackUrl', 'authUrl'] as const) {
      const s = str(o[k], 'auth');
      if (s !== undefined) auth.oauth2[k] = s;
    }
  }
  return auth;
};

const readBody = (v: unknown): BodyDetails => {
  if (v === undefined) return { type: 'none' };
  if (!isObj(v)) return bad('body');
  const body: BodyDetails = { type: oneOf(v.type, BODY_TYPES) ?? bad('body type') };
  for (const k of ['jsonBody', 'graphqlQuery', 'graphqlVariables', 'rawBody', 'rawContentType'] as const) {
    const s = str(v[k], 'body');
    if (s !== undefined) body[k] = s;
  }
  if (v.formData !== undefined) body.formData = readRows(v.formData, 'form data');
  if (v.urlEncoded !== undefined) body.urlEncoded = readRows(v.urlEncoded, 'form data');
  return body;
};

const readSettings = (v: unknown): RequestSettings => {
  const settings: RequestSettings = { sslVerification: true, followRedirects: true };
  if (!isObj(v)) return settings;
  if (typeof v.sslVerification === 'boolean') settings.sslVerification = v.sslVerification;
  if (typeof v.followRedirects === 'boolean') settings.followRedirects = v.followRedirects;
  if (typeof v.timeoutMs === 'number' && Number.isFinite(v.timeoutMs) && v.timeoutMs >= 0 && v.timeoutMs <= 3_600_000) {
    settings.timeoutMs = Math.round(v.timeoutMs);
  }
  return settings;
};

/** Validate a parsed payload into a fresh request. Throws ShareLinkError on anything unexpected. */
export const validateSharePayload = (data: unknown): SharedRequest => {
  if (!isObj(data)) return bad('payload');
  if (data.v !== SHARE_VERSION) {
    if (typeof data.v === 'number' && data.v > SHARE_VERSION) throw new ShareLinkError('This share link was made by a newer version of SmartReq.');
    return bad('version');
  }
  const r = data.r;
  if (!isObj(r)) return bad('request');
  const method = oneOf(r.method, METHODS) ?? bad('method');
  const url = str(r.url, 'url') ?? '';
  // eslint-disable-next-line no-control-regex
  const name = (str(data.n, 'name') ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 200);
  const request: ApiRequest = {
    method,
    url,
    queryParams: readRows(r.queryParams, 'query params'),
    headers: readRows(r.headers, 'headers'),
    auth: readAuth(r.auth),
    body: readBody(r.body),
    settings: readSettings(r.settings),
  };
  const protocol = oneOf(r.protocol, PROTOCOLS);
  if (protocol) request.protocol = protocol;
  if (r.pathVariables !== undefined) request.pathVariables = readRows(r.pathVariables, 'path variables');
  // The editor expects a trailing empty row to type into.
  if (request.queryParams.length === 0) request.queryParams.push({ id: Date.now() * 1000 + rowId++, key: '', value: '', enabled: true, encode: true });
  if (request.headers.length === 0) request.headers.push({ id: Date.now() * 1000 + rowId++, key: '', value: '', enabled: true });
  return { name: name || url || 'Shared request', request };
};

/** JSON.parse that drops `__proto__` / `constructor` / `prototype` keys at every depth. */
export const safeJsonParse = (text: string): unknown =>
  JSON.parse(text, (key, value) => (BANNED_KEYS.has(key) ? undefined : value));

/** Decode a `#share=` payload (with or without the `#share=` prefix). */
export const decodeShareLink = async (input: string): Promise<SharedRequest> => {
  const payload = input.startsWith(SHARE_PREFIX) ? input.slice(SHARE_PREFIX.length) : input;
  if (payload.length > MAX_SHARE_ENCODED) throw new ShareLinkError('This shared request is too large to open.');
  const kind = payload.slice(0, 2);
  if (kind !== 'z.' && kind !== 'j.') throw new ShareLinkError('This share link is damaged.');
  let bytes = fromBase64Url(payload.slice(2));
  if (kind === 'z.') {
    if (!hasCompression()) throw new ShareLinkError('This browser cannot open compressed share links.');
    try {
      bytes = await pipe(bytes, new DecompressionStream('deflate-raw'), MAX_SHARE_BYTES);
    } catch (e) {
      if (e instanceof ShareLinkError) throw e;
      throw new ShareLinkError('This share link is damaged.');
    }
  }
  if (bytes.length > MAX_SHARE_BYTES) throw new ShareLinkError('This shared request is too large to open.');
  let data: unknown;
  try {
    data = safeJsonParse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new ShareLinkError('This share link is damaged.');
  }
  return validateSharePayload(data);
};

/** The share payload in a location hash, or null when the hash is not a share link. */
export const sharePayloadFromHash = (hash: string): string | null => (hash.startsWith(SHARE_PREFIX) ? hash.slice(SHARE_PREFIX.length) : null);
