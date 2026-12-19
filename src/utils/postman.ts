import { v4 as uuidv4 } from 'uuid';
import { ApiRequest, AuthDetails, BodyDetails, Environment, GrantType, HttpMethod, KeyValueItem, RequestNode, ResponseExample } from '../types';
import { createDefaultRequest } from './collection';
import { safeDecode } from './http-data';
import type { ImportResult } from './importers/common';

/* eslint-disable @typescript-eslint/no-explicit-any */

let seq = 0;
const kvId = () => Date.now() * 1000 + (seq++ % 1000);

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];

const UNSUPPORTED_SCRIPT_APIS: Array<{ label: string; pattern: RegExp }> = [
  { label: 'pm.sendRequest', pattern: /\bpm\.sendRequest\b/ },
  { label: 'require()', pattern: /\brequire\s*\(/ },
  { label: 'pm.collectionVariables', pattern: /\bpm\.collectionVariables\b/ },
  { label: 'pm.cookies', pattern: /\bpm\.cookies\b/ },
  { label: 'pm.iterationData', pattern: /\bpm\.iterationData\b/ },
  { label: 'pm.execution', pattern: /\bpm\.execution\b/ },
  { label: 'postman.setNextRequest', pattern: /\bpostman\.setNextRequest\b/ },
  { label: 'pm.visualizer', pattern: /\bpm\.visualizer\b/ },
];

interface ParseContext {
  unsupportedAuthTypes: Set<string>;
  jwtSigningWarning: boolean;
  skippedFileFields: number;
  copiedInheritedScripts: boolean;
  unsupportedScriptApis: Set<string>;
}

interface InheritedScripts {
  pre: string[];
  test: string[];
}

const toKv = (list: any[] | undefined): KeyValueItem[] =>
  (list || [])
    .filter((x) => x && typeof x.key === 'string')
    .map((x) => ({ id: kvId(), key: x.key, value: x.value == null ? '' : String(x.value), enabled: !x.disabled, encode: true }));

const toEnvKv = (list: any[] | undefined): KeyValueItem[] =>
  (Array.isArray(list) ? list : [])
    .filter((x) => x && typeof x.key === 'string' && x.key.trim() !== '')
    .map((x) => ({ id: kvId(), key: x.key, value: x.value == null ? '' : String(x.value), enabled: x.enabled !== false }));

/** Merge incoming variables into existing ones by key (case-insensitive) without losing existing keys. */
export const mergeVariables = (existing: KeyValueItem[], incoming: KeyValueItem[]): KeyValueItem[] => {
  const result = existing.map((item) => ({ ...item }));
  const indexByKey = new Map<string, number>();
  result.forEach((item, idx) => {
    const normalized = item.key.trim().toLowerCase();
    if (normalized) indexByKey.set(normalized, idx);
  });
  for (const item of incoming) {
    const normalized = item.key.trim().toLowerCase();
    if (!normalized) continue;
    const existingIdx = indexByKey.get(normalized);
    if (existingIdx !== undefined) {
      result[existingIdx] = { ...result[existingIdx], key: item.key, value: item.value, enabled: item.enabled };
    } else {
      indexByKey.set(normalized, result.length);
      result.push({ ...item });
    }
  }
  return result;
};

/** v2.1 stores auth params as [{key, value}]; v2.0 as a plain object ({ token: '...' }). */
const authParam = (list: any, key: string): string => {
  if (!list) return '';
  const value = Array.isArray(list) ? list.find((x) => x?.key === key)?.value : typeof list === 'object' ? list[key] : undefined;
  return value == null ? '' : String(value);
};

const mapOAuth2GrantType = (raw: string): GrantType => {
  switch (raw) {
    case 'authorization_code':
    case 'authorization_code_with_pkce':
      return 'authorization_code';
    case 'password_credentials':
    case 'password':
      return 'password_credentials';
    case 'implicit':
      return 'implicit';
    case 'client_credentials':
    default:
      return 'client_credentials';
  }
};

/** Postman leaves `auth` out to inherit from the parent; `noauth` turns it off. */
const convertAuth = (auth: any, ctx: ParseContext): AuthDetails => {
  if (!auth || typeof auth !== 'object') return { type: 'inherit' };
  switch (auth.type) {
    case 'noauth':
      return { type: 'none' };
    case 'bearer':
      return { type: 'bearer', token: authParam(auth.bearer, 'token') };
    case 'basic':
      return { type: 'basic', basicUser: authParam(auth.basic, 'username'), basicPass: authParam(auth.basic, 'password') };
    case 'apikey':
      return {
        type: 'apiKey',
        apiKeyKey: authParam(auth.apikey, 'key'),
        apiKeyValue: authParam(auth.apikey, 'value'),
        apiKeyAddTo: authParam(auth.apikey, 'in') === 'query' ? 'query' : 'header',
      };
    case 'oauth2': {
      const oauth2: NonNullable<AuthDetails['oauth2']> = {
        grantType: mapOAuth2GrantType(authParam(auth.oauth2, 'grant_type') || authParam(auth.oauth2, 'grantType')),
      };
      const accessToken = authParam(auth.oauth2, 'accessToken');
      const accessTokenUrl = authParam(auth.oauth2, 'accessTokenUrl');
      const authUrl = authParam(auth.oauth2, 'authUrl');
      const clientId = authParam(auth.oauth2, 'clientId');
      const clientSecret = authParam(auth.oauth2, 'clientSecret');
      const scope = authParam(auth.oauth2, 'scope');
      const username = authParam(auth.oauth2, 'username');
      const password = authParam(auth.oauth2, 'password');
      const callbackUrl = authParam(auth.oauth2, 'redirect_uri') || authParam(auth.oauth2, 'callbackUrl');
      if (accessToken) oauth2.accessToken = accessToken;
      if (accessTokenUrl) oauth2.accessTokenUrl = accessTokenUrl;
      if (authUrl) oauth2.authUrl = authUrl;
      if (clientId) oauth2.clientId = clientId;
      if (clientSecret) oauth2.clientSecret = clientSecret;
      if (scope) oauth2.scope = scope;
      if (username) oauth2.username = username;
      if (password) oauth2.password = password;
      if (callbackUrl) oauth2.callbackUrl = callbackUrl;
      return { type: 'oauth2', oauth2 };
    }
    case 'jwt': {
      const token = authParam(auth.jwt, 'token');
      const hasSigningParams = Boolean(authParam(auth.jwt, 'secret') || authParam(auth.jwt, 'payload') || authParam(auth.jwt, 'privateKey'));
      if (hasSigningParams || !token) ctx.jwtSigningWarning = true;
      if (token) return { type: 'jwt', token };
      return { type: 'none' };
    }
    default:
      if (auth.type) ctx.unsupportedAuthTypes.add(String(auth.type));
      return { type: 'none' };
  }
};

const convertBody = (body: any, ctx: ParseContext): BodyDetails => {
  if (!body || typeof body !== 'object') return { type: 'none' };
  switch (body.mode) {
    case 'raw': {
      if (!body.raw) return { type: 'none' };
      const raw = String(body.raw);
      const language = body.options?.raw?.language;
      if (language === 'json' || (!language && /^\s*[[{]/.test(raw))) return { type: 'json', jsonBody: raw };
      const contentTypes: Record<string, string> = {
        xml: 'application/xml',
        html: 'text/html',
        javascript: 'application/javascript',
        text: 'text/plain',
      };
      return { type: 'raw', rawBody: raw, rawContentType: contentTypes[language] ?? 'text/plain' };
    }
    case 'urlencoded':
      return { type: 'x-www-form-urlencoded', urlEncoded: toKv(body.urlencoded) };
    case 'formdata': {
      const entries = Array.isArray(body.formdata) ? body.formdata : [];
      const nonFile = entries.filter((f: any) => f?.type !== 'file');
      const skipped = entries.length - nonFile.length;
      if (skipped > 0) ctx.skippedFileFields += skipped;
      return { type: 'form-data', formData: toKv(nonFile) };
    }
    case 'graphql':
      return {
        type: 'graphql',
        graphqlQuery: body.graphql?.query || '',
        graphqlVariables: typeof body.graphql?.variables === 'string' ? body.graphql.variables : JSON.stringify(body.graphql?.variables ?? {}, null, 2),
      };
    default:
      return { type: 'none' };
  }
};

const convertUrl = (url: any): { url: string; query: KeyValueItem[] } => {
  if (!url) return { url: '', query: [] };
  if (typeof url === 'string') {
    const [base] = url.split('?');
    return { url: base, query: queryFromString(url) };
  }
  let raw: string = url.raw || '';
  if (!raw) {
    const host = Array.isArray(url.host) ? url.host.join('.') : url.host || '';
    const path = Array.isArray(url.path) ? url.path.join('/') : url.path || '';
    raw = `${url.protocol ? `${url.protocol}://` : ''}${host}${path ? `/${path}` : ''}`;
  }
  const query = Array.isArray(url.query) ? toKv(url.query) : queryFromString(raw);
  return { url: raw.split('?')[0], query };
};

const queryFromString = (raw: string): KeyValueItem[] => {
  const q = raw.split('?')[1];
  if (!q) return [];
  return q
    .split('&')
    .filter(Boolean)
    .map((pair) => {
      const [k, ...v] = pair.split('=');
      return { id: kvId(), key: safeDecode(k), value: safeDecode(v.join('=')), enabled: true, encode: true };
    });
};

const extractEventScripts = (events: any): { pre: string; test: string } => {
  if (!Array.isArray(events)) return { pre: '', test: '' };
  const preParts: string[] = [];
  const testParts: string[] = [];
  for (const ev of events) {
    if (!ev || ev.disabled === true) continue;
    const exec = ev.script?.exec;
    const code = Array.isArray(exec) ? exec.join('\n') : typeof exec === 'string' ? exec : '';
    if (!code.trim()) continue;
    if (ev.listen === 'prerequest') preParts.push(code);
    else if (ev.listen === 'test') testParts.push(code);
  }
  return { pre: preParts.join('\n'), test: testParts.join('\n') };
};

const scanUnsupportedScriptApis = (script: string, ctx: ParseContext) => {
  if (!script) return;
  for (const { label, pattern } of UNSUPPORTED_SCRIPT_APIS) {
    if (pattern.test(script)) ctx.unsupportedScriptApis.add(label);
  }
};

const convertResponseHeaders = (header: any): Record<string, string> => {
  const headers: Record<string, string> = {};
  if (Array.isArray(header)) {
    for (const h of header) {
      if (h && typeof h.key === 'string' && h.key.trim() && !h.disabled) {
        headers[h.key] = h.value == null ? '' : String(h.value);
      }
    }
  } else if (header && typeof header === 'object') {
    for (const [k, v] of Object.entries(header)) {
      if (k.trim()) headers[k] = v == null ? '' : String(v);
    }
  }
  return headers;
};

const convertExamples = (responses: any): ResponseExample[] => {
  if (!Array.isArray(responses)) return [];
  const examples: ResponseExample[] = [];
  for (const r of responses) {
    if (!r || typeof r !== 'object') continue;
    const status = typeof r.code === 'number' && r.code > 0 ? r.code : typeof r.status === 'number' && r.status > 0 ? r.status : 0;
    if (status <= 0) continue;
    const statusText = typeof r.status === 'string' ? r.status : '';
    const name = (typeof r.name === 'string' && r.name.trim()) || `${status} ${statusText}`.trim();
    const body = typeof r.body === 'string' ? r.body : r.body == null ? '' : JSON.stringify(r.body);
    examples.push({
      id: uuidv4(),
      name,
      status,
      headers: convertResponseHeaders(r.header),
      body,
    });
  }
  return examples;
};

const convertItems = (items: any[], inherited: InheritedScripts, ctx: ParseContext): RequestNode[] =>
  (items || []).map((item: any): RequestNode => {
    const ownScripts = extractEventScripts(item.event);
    scanUnsupportedScriptApis(ownScripts.pre, ctx);
    scanUnsupportedScriptApis(ownScripts.test, ctx);

    if (Array.isArray(item.item)) {
      const variables = toKv(item.variable);
      const nextInherited: InheritedScripts = {
        pre: ownScripts.pre ? [...inherited.pre, ownScripts.pre] : inherited.pre,
        test: ownScripts.test ? [...inherited.test, ownScripts.test] : inherited.test,
      };
      return {
        id: uuidv4(),
        type: 'folder',
        name: item.name || 'Folder',
        children: convertItems(item.item, nextInherited, ctx),
        ...(item.auth ? { auth: convertAuth(item.auth, ctx) } : {}),
        ...(variables.length ? { variables } : {}),
      };
    }

    const req = typeof item.request === 'string' ? { url: item.request, method: 'GET' } : item.request || {};
    const { url, query } = convertUrl(req.url);
    const method = String(req.method || 'GET').toUpperCase() as HttpMethod;
    const body = convertBody(req.body, ctx);
    const preParts = [...inherited.pre, ...(ownScripts.pre ? [ownScripts.pre] : [])];
    const testParts = [...inherited.test, ...(ownScripts.test ? [ownScripts.test] : [])];
    if (inherited.pre.length || inherited.test.length) ctx.copiedInheritedScripts = true;
    const preRequestScript = preParts.join('\n\n');
    const testScript = testParts.join('\n\n');
    const request: ApiRequest = {
      ...createDefaultRequest(),
      method: METHODS.includes(method) ? method : 'GET',
      url,
      queryParams: query,
      headers: toKv(req.header),
      auth: convertAuth(req.auth, ctx),
      body,
      ...(preRequestScript ? { preRequestScript } : {}),
      ...(testScript ? { testScript } : {}),
    };
    const examples = convertExamples(item.response);
    return {
      id: uuidv4(),
      type: 'request',
      name: item.name || `${request.method} ${url}`,
      request,
      responses: [],
      ...(examples.length ? { examples } : {}),
    };
  });

export type PostmanImport = ImportResult;

/** Convert a Postman Collection (v2.0 / v2.1) JSON object. */
export const parsePostmanCollection = (json: any): ImportResult => {
  if (!json || typeof json !== 'object' || !json.info || !Array.isArray(json.item)) {
    throw new Error('This is not a Postman collection (v2.0 or v2.1).');
  }
  if (typeof json.info.schema === 'string' && /v1\.0\.0/.test(json.info.schema)) {
    throw new Error('Postman v1 collections are not supported. Re-export it from Postman as Collection v2.1.');
  }
  const ctx: ParseContext = {
    unsupportedAuthTypes: new Set(),
    jwtSigningWarning: false,
    skippedFileFields: 0,
    copiedInheritedScripts: false,
    unsupportedScriptApis: new Set(),
  };
  const rootScripts = extractEventScripts(json.event);
  scanUnsupportedScriptApis(rootScripts.pre, ctx);
  scanUnsupportedScriptApis(rootScripts.test, ctx);
  const inherited: InheritedScripts = {
    pre: rootScripts.pre ? [rootScripts.pre] : [],
    test: rootScripts.test ? [rootScripts.test] : [],
  };
  const children = convertItems(json.item, inherited, ctx);
  const variables = toKv(json.variable);
  const auth = json.auth ? convertAuth(json.auth, ctx) : undefined;

  const warnings: string[] = [];
  if (ctx.copiedInheritedScripts) warnings.push('collection and folder scripts were copied into each request');
  if (ctx.unsupportedScriptApis.size) warnings.push(`unsupported script APIs (${[...ctx.unsupportedScriptApis].join(', ')})`);
  if (ctx.jwtSigningWarning) warnings.push('JWT signing parameters require manual token configuration');
  if (ctx.unsupportedAuthTypes.size) warnings.push(`unsupported auth (${[...ctx.unsupportedAuthTypes].join(', ')}) reset to none`);
  if (ctx.skippedFileFields) warnings.push(`${ctx.skippedFileFields} file form-data field${ctx.skippedFileFields === 1 ? '' : 's'} skipped`);

  return {
    collection: {
      id: uuidv4(),
      type: 'collection',
      name: json.info.name || 'Postman collection',
      children,
      ...(auth && auth.type !== 'inherit' && auth.type !== 'none' ? { auth } : {}),
      ...(variables.length ? { variables } : {}),
    },
    environments: [],
    warnings,
  };
};

/** Convert a Postman Environment JSON object. */
export const parsePostmanEnvironment = (json: any): Environment => {
  if (!json || typeof json !== 'object' || json._postman_variable_scope !== 'environment' || (json.values !== undefined && !Array.isArray(json.values))) {
    throw new Error('This is not a Postman environment file.');
  }
  return {
    id: uuidv4(),
    name: (typeof json.name === 'string' && json.name.trim()) || 'Postman environment',
    variables: toEnvKv(json.values),
  };
};

/** Convert a Postman Globals JSON object into workspace global variables. */
export const parsePostmanGlobals = (json: any): KeyValueItem[] => {
  if (!json || typeof json !== 'object' || json._postman_variable_scope !== 'globals' || (json.values !== undefined && !Array.isArray(json.values))) {
    throw new Error('This is not a Postman globals file.');
  }
  return toEnvKv(json.values);
};
