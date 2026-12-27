import { v4 as uuidv4 } from 'uuid';
import {
  ApiRequest,
  AuthDetails,
  BodyDetails,
  Collection,
  Environment,
  GrantType,
  HttpMethod,
  KeyValueItem,
  RequestItem,
  RequestNode,
  ResponseExample,
} from '../types';
import { createDefaultRequest } from './collection';
import { safeDecode } from './http-data';
import { isDynamicVariable } from './interpolation';

/* eslint-disable @typescript-eslint/no-explicit-any */

let seq = 0;
const kvId = () => Date.now() * 1000 + (seq++ % 1000);

const METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'HEAD'];

export type PostmanWarningCategory =
  | 'auth'
  | 'script-api'
  | 'script-inheritance'
  | 'form-file'
  | 'unresolved-variable'
  | 'general';

export interface PostmanImportWarning {
  category: PostmanWarningCategory;
  /** Collection, folder, request, or file path where the warning occurred. */
  scope: string;
  message: string;
}

export type PostmanFileKind = 'collection' | 'environment' | 'globals';

export interface PostmanBundleFile {
  name: string;
  json: any;
  kind?: PostmanFileKind;
}

export interface PostmanClassifiedFile {
  name: string;
  kind: PostmanFileKind;
  label: string;
}

export interface PostmanBundleStats {
  collections: number;
  requests: number;
  scripts: number;
  examples: number;
  environments: number;
  globals: number;
  unresolvedVariables: number;
}

export interface PostmanBundleResult {
  files: PostmanClassifiedFile[];
  collections: Collection[];
  environments: Environment[];
  globals: KeyValueItem[];
  warnings: PostmanImportWarning[];
  unresolvedVariables: string[];
  stats: PostmanBundleStats;
}

export type GlobalConflictPolicy = 'keep' | 'overwrite';

interface ScriptEntry {
  source: string;
  code: string;
}

interface InheritedScripts {
  prerequest: ScriptEntry[];
  test: ScriptEntry[];
}

const toKv = (list: any[] | undefined): KeyValueItem[] =>
  (Array.isArray(list) ? list : [])
    .filter((x) => x && typeof x.key === 'string')
    .map((x) => ({ id: kvId(), key: x.key, value: x.value == null ? '' : String(x.value), enabled: !x.disabled, encode: true }));

/** Postman Environment and Globals files use `enabled: boolean` (default true) instead of `disabled`. */
const toEnvKv = (list: any[] | undefined): KeyValueItem[] =>
  (Array.isArray(list) ? list : [])
    .filter((x) => x && typeof x.key === 'string' && x.key.trim() !== '')
    .map((x) => ({
      id: kvId(),
      key: x.key,
      value: x.value == null ? '' : String(x.value),
      enabled: x.enabled !== false,
    }));

/** v2.1 stores auth params as [{key, value}]; v2.0 as a plain object ({ token: '...' }). */
const authParam = (list: any, key: string): string => {
  if (!list) return '';
  const value = Array.isArray(list) ? list.find((x) => x?.key === key)?.value : typeof list === 'object' ? list[key] : undefined;
  return value == null ? '' : String(value);
};

const hasAuthParam = (list: any, key: string): boolean => {
  if (!list) return false;
  const value = Array.isArray(list) ? list.find((x) => x?.key === key)?.value : typeof list === 'object' ? list[key] : undefined;
  if (value == null) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (typeof value === 'boolean') return value;
  return true;
};

const mapOAuth2GrantType = (rawGrant: string, hasAuthUrl: boolean): GrantType => {
  const normalized = rawGrant.trim().toLowerCase();
  if (normalized === 'authorization_code' || normalized === 'authorization_code_with_pkce') return 'authorization_code';
  if (normalized === 'password_credentials' || normalized === 'password') return 'password_credentials';
  if (normalized === 'client_credentials') return 'client_credentials';
  if (normalized === 'implicit') return 'implicit';
  return hasAuthUrl ? 'authorization_code' : 'client_credentials';
};

const JWT_SIGNING_KEYS = ['secret', 'privateKey', 'algorithm', 'payload', 'header', 'isSecretBase64Encoded', 'headerPrefix', 'queryParamKey'];

/** Postman leaves `auth` out to inherit from the parent; `noauth` turns it off. */
const convertAuth = (auth: any, scope: string, warnings: PostmanImportWarning[]): AuthDetails => {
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
      const params = auth.oauth2;
      const rawGrant = authParam(params, 'grant_type');
      const authUrl = authParam(params, 'authUrl');
      const grantType = mapOAuth2GrantType(rawGrant, Boolean(authUrl));
      const accessToken = authParam(params, 'accessToken');
      const accessTokenUrl = authParam(params, 'accessTokenUrl');
      const clientId = authParam(params, 'clientId');
      const clientSecret = authParam(params, 'clientSecret');
      const scopeVal = authParam(params, 'scope');
      const username = authParam(params, 'username');
      const password = authParam(params, 'password');
      const callbackUrl = authParam(params, 'redirect_uri') || authParam(params, 'callbackUrl');
      return {
        type: 'oauth2',
        oauth2: {
          grantType,
          ...(accessToken ? { accessToken } : {}),
          ...(accessTokenUrl ? { accessTokenUrl } : {}),
          ...(clientId ? { clientId } : {}),
          ...(clientSecret ? { clientSecret } : {}),
          ...(scopeVal ? { scope: scopeVal } : {}),
          ...(username ? { username } : {}),
          ...(password ? { password } : {}),
          ...(callbackUrl ? { callbackUrl } : {}),
          ...(authUrl ? { authUrl } : {}),
        },
      };
    }
    case 'jwt': {
      const params = auth.jwt;
      const token = authParam(params, 'token');
      const signingFields = JWT_SIGNING_KEYS.filter((k) => hasAuthParam(params, k));
      const addTokenTo = authParam(params, 'addTokenTo');
      if (addTokenTo && addTokenTo !== 'header') signingFields.push(`addTokenTo=${addTokenTo}`);
      if (signingFields.length > 0) {
        warnings.push({
          category: 'auth',
          scope,
          message: `JWT auth mapped with token only; SmartReq does not auto-sign Postman JWT fields (${signingFields.join(', ')}).`,
        });
      }
      return { type: 'jwt', token };
    }
    default: {
      if (auth.type) {
        warnings.push({
          category: 'auth',
          scope,
          message: `Unsupported auth type "${String(auth.type)}" was reset to No auth.`,
        });
      }
      return { type: 'none' };
    }
  }
};

const convertBody = (body: any, scope: string, warnings: PostmanImportWarning[]): BodyDetails => {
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
      const skippedFiles = entries.filter((f: any) => f?.type === 'file');
      if (skippedFiles.length > 0) {
        const names = skippedFiles.map((f: any) => (typeof f?.key === 'string' && f.key.trim() ? f.key.trim() : '(unnamed)')).join(', ');
        warnings.push({
          category: 'form-file',
          scope,
          message: `Skipped ${skippedFiles.length} file upload field${skippedFiles.length === 1 ? '' : 's'} in form-data: ${names}.`,
        });
      }
      return { type: 'form-data', formData: toKv(entries.filter((f: any) => f?.type !== 'file')) };
    }
    case 'file':
      warnings.push({
        category: 'form-file',
        scope,
        message: 'Skipped binary file body (local file paths cannot be imported from Postman JSON).',
      });
      return { type: 'none' };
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

/** Extract non-empty prerequest and test script text from a Postman `event` array. */
const extractEvents = (events: any): { prerequest: string; test: string } => {
  if (!Array.isArray(events)) return { prerequest: '', test: '' };
  const preParts: string[] = [];
  const testParts: string[] = [];
  for (const ev of events) {
    if (!ev || typeof ev !== 'object' || ev.disabled) continue;
    const exec = ev.script?.exec;
    const raw = Array.isArray(exec) ? exec.join('\n') : typeof exec === 'string' ? exec : '';
    const trimmed = raw.trim();
    if (!trimmed) continue;
    if (ev.listen === 'prerequest') preParts.push(trimmed);
    else if (ev.listen === 'test') testParts.push(trimmed);
  }
  return { prerequest: preParts.join('\n\n'), test: testParts.join('\n\n') };
};

/** Combine inherited scripts (Collection -> outer Folder -> inner Folder) with the request's own script. */
const mergeScripts = (inherited: ScriptEntry[], own: string): { script: string; inheritedSources: string[] } => {
  if (inherited.length === 0) return { script: own, inheritedSources: [] };
  const blocks = inherited.map((entry) => `// Inherited from ${entry.source}\n${entry.code}`);
  if (own) blocks.push(`// Request script\n${own}`);
  return {
    script: blocks.join('\n\n'),
    inheritedSources: inherited.map((e) => e.source),
  };
};

const UNSUPPORTED_SCRIPT_APIS: { label: string; pattern: RegExp }[] = [
  { label: 'pm.sendRequest', pattern: /\bpm\.sendRequest\b/ },
  { label: 'pm.collectionVariables', pattern: /\bpm\.collectionVariables\b/ },
  { label: 'pm.iterationData', pattern: /\bpm\.iterationData\b/ },
  { label: 'pm.cookies', pattern: /\bpm\.cookies\b/ },
  { label: 'pm.execution', pattern: /\bpm\.execution\b/ },
  { label: 'pm.info', pattern: /\bpm\.info\b/ },
  { label: 'pm.visualizer', pattern: /\bpm\.visualizer\b/ },
  { label: 'pm.vault', pattern: /\bpm\.vault\b/ },
  { label: 'postman.setNextRequest', pattern: /\bpostman\.setNextRequest\b/ },
  { label: 'require(...)', pattern: /\brequire\s*\(/ },
];

const stripJsComments = (code: string): string =>
  code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/.*$/gm, '$1');

const detectUnsupportedScriptApis = (code: string): string[] => {
  if (!code.trim()) return [];
  const cleaned = stripJsComments(code);
  return UNSUPPORTED_SCRIPT_APIS.filter((api) => api.pattern.test(cleaned)).map((api) => api.label);
};

const convertResponses = (responses: any): ResponseExample[] => {
  if (!Array.isArray(responses)) return [];
  const result: ResponseExample[] = [];
  for (const r of responses) {
    if (!r || typeof r !== 'object') continue;
    const rawCode = typeof r.code === 'number' ? r.code : Number(r.code);
    const status = Number.isFinite(rawCode) && rawCode > 0 ? rawCode : 200;
    const headers: Record<string, string> = {};
    if (Array.isArray(r.header)) {
      for (const h of r.header) {
        if (h && typeof h.key === 'string' && h.key.trim() && !h.disabled) {
          headers[h.key.trim().toLowerCase()] = h.value == null ? '' : String(h.value);
        }
      }
    } else if (r.header && typeof r.header === 'object') {
      for (const [k, v] of Object.entries(r.header)) {
        if (k.trim()) headers[k.trim().toLowerCase()] = v == null ? '' : String(v);
      }
    }
    const body = typeof r.body === 'string' ? r.body : r.body == null ? '' : JSON.stringify(r.body, null, 2);
    const fallbackName = `${status} ${typeof r.status === 'string' ? r.status : ''}`.trim();
    result.push({
      id: uuidv4(),
      name: typeof r.name === 'string' && r.name.trim() ? r.name.trim() : fallbackName,
      status,
      headers,
      body,
    });
  }
  return result;
};

/** Postman descriptions are a string or `{ content, type }`. */
const descriptionOf = (raw: any): { description?: string } => {
  const text = typeof raw === 'string' ? raw : typeof raw?.content === 'string' ? raw.content : '';
  return text.trim() ? { description: text.trim() } : {};
};

interface ConvertStats {
  requests: number;
  scripts: number;
  examples: number;
}

const convertItems = (
  items: any[],
  parentPath: string,
  inherited: InheritedScripts,
  warnings: PostmanImportWarning[],
  stats: ConvertStats
): RequestNode[] =>
  (items || []).map((item: any): RequestNode => {
    const itemName = item?.name || (Array.isArray(item?.item) ? 'Folder' : 'Request');
    const currentPath = parentPath ? `${parentPath} / ${itemName}` : itemName;

    if (Array.isArray(item?.item)) {
      const variables = toKv(item.variable);
      const events = extractEvents(item.event);
      const nextInherited: InheritedScripts = {
        prerequest: events.prerequest ? [...inherited.prerequest, { source: `folder "${itemName}"`, code: events.prerequest }] : inherited.prerequest,
        test: events.test ? [...inherited.test, { source: `folder "${itemName}"`, code: events.test }] : inherited.test,
      };
      const auth = item.auth ? convertAuth(item.auth, currentPath, warnings) : undefined;
      return {
        id: uuidv4(),
        type: 'folder',
        name: itemName,
        ...descriptionOf(item.description),
        children: convertItems(item.item, currentPath, nextInherited, warnings, stats),
        ...(auth ? { auth } : {}),
        ...(variables.length ? { variables } : {}),
      };
    }

    const req = typeof item?.request === 'string' ? { url: item.request, method: 'GET' } : item?.request || {};
    const { url, query } = convertUrl(req.url);
    const method = String(req.method || 'GET').toUpperCase() as HttpMethod;
    const resolvedMethod = METHODS.includes(method) ? method : 'GET';
    const requestName = item?.name || `${resolvedMethod} ${url}`;
    const requestScope = parentPath ? `${parentPath} / ${requestName}` : requestName;
    const body = convertBody(req.body, requestScope, warnings);
    const auth = convertAuth(req.auth, requestScope, warnings);
    const events = extractEvents(item?.event);

    const mergedPre = mergeScripts(inherited.prerequest, events.prerequest);
    const mergedTest = mergeScripts(inherited.test, events.test);

    if (mergedPre.inheritedSources.length > 0 || mergedTest.inheritedSources.length > 0) {
      const parts: string[] = [];
      if (mergedPre.inheritedSources.length > 0) parts.push(`pre-request from ${mergedPre.inheritedSources.join(', ')}`);
      if (mergedTest.inheritedSources.length > 0) parts.push(`test from ${mergedTest.inheritedSources.join(', ')}`);
      warnings.push({
        category: 'script-inheritance',
        scope: requestScope,
        message: `Prepended inherited scripts (${parts.join('; ')}).`,
      });
    }

    const unsupportedApis = Array.from(
      new Set([...detectUnsupportedScriptApis(mergedPre.script), ...detectUnsupportedScriptApis(mergedTest.script)])
    );
    if (unsupportedApis.length > 0) {
      warnings.push({
        category: 'script-api',
        scope: requestScope,
        message: `Uses unsupported script API${unsupportedApis.length === 1 ? '' : 's'}: ${unsupportedApis.join(', ')}.`,
      });
    }

    const examples = convertResponses(item?.response);
    stats.requests += 1;
    if (mergedPre.script || mergedTest.script) stats.scripts += 1;
    stats.examples += examples.length;

    const request: ApiRequest = {
      ...createDefaultRequest(),
      method: resolvedMethod,
      url,
      queryParams: query,
      headers: toKv(req.header),
      auth,
      body,
      ...(mergedPre.script ? { preRequestScript: mergedPre.script } : {}),
      ...(mergedTest.script ? { testScript: mergedTest.script } : {}),
    };

    const node: RequestItem = {
      id: uuidv4(),
      type: 'request',
      name: requestName,
      ...descriptionOf(req.description ?? item?.description),
      request,
      responses: [],
      ...(examples.length ? { examples } : {}),
    };
    return node;
  });

export interface PostmanImport {
  /** Collection and folder auth and variables are kept on those levels; requests without auth inherit. */
  collection: Collection;
  warnings: PostmanImportWarning[];
  stats: ConvertStats;
}

/** Convert a Postman Collection (v2.0 / v2.1) JSON object. */
export const parsePostmanCollection = (json: any): PostmanImport => {
  if (!json || typeof json !== 'object' || !json.info || !Array.isArray(json.item)) {
    throw new Error('This is not a Postman collection (v2.0 or v2.1).');
  }
  if (typeof json.info.schema === 'string' && /v1\.0\.0/.test(json.info.schema)) {
    throw new Error('Postman v1 collections are not supported. Re-export it from Postman as Collection v2.1.');
  }
  const collectionName = json.info.name || 'Postman collection';
  const warnings: PostmanImportWarning[] = [];
  const stats: ConvertStats = { requests: 0, scripts: 0, examples: 0 };
  const collectionEvents = extractEvents(json.event);
  const inherited: InheritedScripts = {
    prerequest: collectionEvents.prerequest ? [{ source: `collection "${collectionName}"`, code: collectionEvents.prerequest }] : [],
    test: collectionEvents.test ? [{ source: `collection "${collectionName}"`, code: collectionEvents.test }] : [],
  };

  const auth = json.auth ? convertAuth(json.auth, collectionName, warnings) : undefined;
  const children = convertItems(json.item, collectionName, inherited, warnings, stats);
  const variables = toKv(json.variable);
  return {
    collection: {
      id: uuidv4(),
      type: 'collection',
      name: collectionName,
      ...descriptionOf(json.info?.description),
      children,
      ...(auth && auth.type !== 'inherit' && auth.type !== 'none' ? { auth } : {}),
      ...(variables.length ? { variables } : {}),
    },
    warnings,
    stats,
  };
};

/** Parse a Postman Environment JSON export (`_postman_variable_scope: 'environment'`). */
export const parsePostmanEnvironment = (json: any, fallbackName?: string): Environment => {
  if (!json || typeof json !== 'object' || (json._postman_variable_scope !== 'environment' && !Array.isArray(json.values))) {
    throw new Error('This is not a Postman environment file.');
  }
  const cleanedFallback = fallbackName?.replace(/\.postman_environment\.json$|\.json$/i, '').trim();
  return {
    id: uuidv4(),
    name: (typeof json.name === 'string' && json.name.trim()) || cleanedFallback || 'Postman environment',
    variables: toEnvKv(json.values),
  };
};

/** Parse a Postman Globals JSON export (`_postman_variable_scope: 'globals'`). */
export const parsePostmanGlobals = (json: any): KeyValueItem[] => {
  if (!json || typeof json !== 'object' || (json._postman_variable_scope !== 'globals' && !Array.isArray(json.values))) {
    throw new Error('This is not a Postman globals file.');
  }
  return toEnvKv(json.values);
};

export const classifyPostmanJson = (json: any): PostmanFileKind | null => {
  if (!json || typeof json !== 'object') return null;
  if (json.info && Array.isArray(json.item)) return 'collection';
  if (json._postman_variable_scope === 'environment' && (json.values === undefined || Array.isArray(json.values))) return 'environment';
  if (json._postman_variable_scope === 'globals' && (json.values === undefined || Array.isArray(json.values))) return 'globals';
  return null;
};

const PLACEHOLDER_RE = /\{\{\s*([^{}]+?)\s*\}\}/g;

const collectPlaceholdersFromString = (value: string | undefined, out: Set<string>) => {
  if (!value) return;
  let match: RegExpExecArray | null;
  PLACEHOLDER_RE.lastIndex = 0;
  while ((match = PLACEHOLDER_RE.exec(value)) !== null) {
    const name = match[1].trim();
    if (name) out.add(name);
  }
};

const collectPlaceholdersFromAuth = (auth: AuthDetails | undefined, out: Set<string>) => {
  if (!auth) return;
  collectPlaceholdersFromString(auth.token, out);
  collectPlaceholdersFromString(auth.basicUser, out);
  collectPlaceholdersFromString(auth.basicPass, out);
  collectPlaceholdersFromString(auth.apiKeyKey, out);
  collectPlaceholdersFromString(auth.apiKeyValue, out);
  if (auth.oauth2) {
    collectPlaceholdersFromString(auth.oauth2.accessToken, out);
    collectPlaceholdersFromString(auth.oauth2.accessTokenUrl, out);
    collectPlaceholdersFromString(auth.oauth2.clientId, out);
    collectPlaceholdersFromString(auth.oauth2.clientSecret, out);
    collectPlaceholdersFromString(auth.oauth2.scope, out);
    collectPlaceholdersFromString(auth.oauth2.username, out);
    collectPlaceholdersFromString(auth.oauth2.password, out);
    collectPlaceholdersFromString(auth.oauth2.callbackUrl, out);
    collectPlaceholdersFromString(auth.oauth2.authUrl, out);
  }
};

const collectPlaceholdersFromKv = (items: KeyValueItem[] | undefined, out: Set<string>) => {
  if (!items) return;
  for (const item of items) {
    if (!item.enabled) continue;
    collectPlaceholdersFromString(item.key, out);
    collectPlaceholdersFromString(item.value, out);
  }
};

const collectPlaceholdersFromRequest = (req: ApiRequest, out: Set<string>) => {
  collectPlaceholdersFromString(req.url, out);
  collectPlaceholdersFromKv(req.queryParams, out);
  collectPlaceholdersFromKv(req.headers, out);
  collectPlaceholdersFromKv(req.pathVariables, out);
  collectPlaceholdersFromAuth(req.auth, out);
  switch (req.body.type) {
    case 'json':
      collectPlaceholdersFromString(req.body.jsonBody, out);
      break;
    case 'raw':
      collectPlaceholdersFromString(req.body.rawBody, out);
      break;
    case 'graphql':
      collectPlaceholdersFromString(req.body.graphqlQuery, out);
      collectPlaceholdersFromString(req.body.graphqlVariables, out);
      break;
    case 'form-data':
      collectPlaceholdersFromKv(req.body.formData, out);
      break;
    case 'x-www-form-urlencoded':
      collectPlaceholdersFromKv(req.body.urlEncoded, out);
      break;
  }
};

const enabledKeys = (vars: KeyValueItem[] | undefined): string[] =>
  (vars || []).filter((v) => v.enabled && v.key.trim()).map((v) => v.key.trim().toLowerCase());

/**
 * Parse one or more Postman JSON files (collections, environments, globals) together,
 * cross-check `{{variable}}` placeholders, and return a structured bundle for pre-import review.
 */
export const parsePostmanBundle = (files: PostmanBundleFile[]): PostmanBundleResult => {
  if (!files.length) throw new Error('Select at least one Postman JSON file.');

  const classified: PostmanClassifiedFile[] = [];
  const collections: Collection[] = [];
  const environments: Environment[] = [];
  const globals: KeyValueItem[] = [];
  const warnings: PostmanImportWarning[] = [];
  const stats: PostmanBundleStats = {
    collections: 0,
    requests: 0,
    scripts: 0,
    examples: 0,
    environments: 0,
    globals: 0,
    unresolvedVariables: 0,
  };

  for (const file of files) {
    const kind = file.kind ?? classifyPostmanJson(file.json);
    if (!kind) {
      throw new Error(`"${file.name}" is not a recognized Postman collection, environment, or globals file.`);
    }
    if (kind === 'collection') {
      const parsed = parsePostmanCollection(file.json);
      collections.push(parsed.collection);
      warnings.push(...parsed.warnings);
      stats.collections += 1;
      stats.requests += parsed.stats.requests;
      stats.scripts += parsed.stats.scripts;
      stats.examples += parsed.stats.examples;
      classified.push({ name: file.name, kind, label: parsed.collection.name });
    } else if (kind === 'environment') {
      const env = parsePostmanEnvironment(file.json, file.name);
      environments.push(env);
      stats.environments += 1;
      classified.push({ name: file.name, kind, label: env.name });
    } else {
      const parsedGlobals = parsePostmanGlobals(file.json);
      globals.push(...parsedGlobals);
      stats.globals += parsedGlobals.length;
      classified.push({ name: file.name, kind, label: file.json?.name || 'Globals' });
    }
  }

  // Build shared variable set from bundled environments and globals.
  const sharedDefined = new Set<string>([
    ...enabledKeys(globals),
    ...environments.flatMap((env) => enabledKeys(env.variables)),
  ]);

  // Track unresolved variable names (deduplicated case-insensitively) and where they appear.
  const unresolvedMap = new Map<string, { displayName: string; scopes: Set<string> }>();

  const recordPlaceholders = (placeholders: Set<string>, defined: Set<string>, scope: string) => {
    for (const rawName of placeholders) {
      const key = rawName.toLowerCase();
      if (defined.has(key) || isDynamicVariable(key)) continue;
      const existing = unresolvedMap.get(key);
      if (existing) {
        existing.scopes.add(scope);
      } else {
        unresolvedMap.set(key, { displayName: rawName, scopes: new Set([scope]) });
      }
    }
  };

  const walkNodes = (nodes: RequestNode[], parentPath: string, inheritedDefined: Set<string>) => {
    for (const node of nodes) {
      const nodePath = parentPath ? `${parentPath} / ${node.name}` : node.name;
      if (node.type === 'folder') {
        const folderDefined = new Set(inheritedDefined);
        enabledKeys(node.variables).forEach((k) => folderDefined.add(k));
        if (node.auth) {
          const authPlaceholders = new Set<string>();
          collectPlaceholdersFromAuth(node.auth, authPlaceholders);
          recordPlaceholders(authPlaceholders, folderDefined, nodePath);
        }
        walkNodes(node.children, nodePath, folderDefined);
      } else {
        const placeholders = new Set<string>();
        collectPlaceholdersFromRequest(node.request, placeholders);
        recordPlaceholders(placeholders, inheritedDefined, nodePath);
      }
    }
  };

  for (const col of collections) {
    const colDefined = new Set(sharedDefined);
    enabledKeys(col.variables).forEach((k) => colDefined.add(k));
    if (col.auth) {
      const authPlaceholders = new Set<string>();
      collectPlaceholdersFromAuth(col.auth, authPlaceholders);
      recordPlaceholders(authPlaceholders, colDefined, col.name);
    }
    walkNodes(col.children, col.name, colDefined);
  }

  const unresolvedVariables = Array.from(unresolvedMap.values())
    .map((entry) => entry.displayName)
    .sort((a, b) => a.localeCompare(b));

  for (const { displayName, scopes } of unresolvedMap.values()) {
    const scopeList = Array.from(scopes);
    const preview = scopeList.slice(0, 3).join(', ');
    const more = scopeList.length > 3 ? ` (+${scopeList.length - 3} more)` : '';
    warnings.push({
      category: 'unresolved-variable',
      scope: `${preview}${more}`,
      message: `Unresolved variable {{${displayName}}} is not defined in bundled collection variables, environments, or globals.`,
    });
  }

  stats.unresolvedVariables = unresolvedVariables.length;

  return {
    files: classified,
    collections,
    environments,
    globals,
    warnings,
    unresolvedVariables,
    stats,
  };
};

/** Count how many incoming global keys match an existing global key (case-insensitive). */
export const countDuplicateGlobalKeys = (existing: KeyValueItem[], incoming: KeyValueItem[]): number => {
  const existingKeys = new Set(existing.filter((g) => g.key.trim()).map((g) => g.key.trim().toLowerCase()));
  const seen = new Set<string>();
  let count = 0;
  for (const item of incoming) {
    const key = item.key.trim().toLowerCase();
    if (key && existingKeys.has(key) && !seen.has(key)) {
      seen.add(key);
      count += 1;
    }
  }
  return count;
};

/** Merge incoming Postman globals with existing workspace globals according to the selected conflict policy. */
export const mergeGlobalVariables = (
  existing: KeyValueItem[],
  incoming: KeyValueItem[],
  policy: GlobalConflictPolicy
): KeyValueItem[] => {
  if (!incoming.length) return existing;
  const result = existing.map((item) => ({ ...item }));
  const indexByKey = new Map<string, number>();
  result.forEach((item, idx) => {
    const key = item.key.trim().toLowerCase();
    if (key) indexByKey.set(key, idx);
  });

  for (const item of incoming) {
    const key = item.key.trim().toLowerCase();
    if (!key) continue;
    const existingIdx = indexByKey.get(key);
    if (existingIdx !== undefined) {
      if (policy === 'overwrite') {
        result[existingIdx] = { ...result[existingIdx], key: item.key, value: item.value, enabled: item.enabled };
      }
    } else {
      indexByKey.set(key, result.length);
      result.push({ ...item, id: kvId() });
    }
  }
  return result;
};

export const WARNING_CATEGORY_LABEL: Record<PostmanWarningCategory, string> = {
  'unresolved-variable': 'Unresolved variables',
  auth: 'Auth & JWT compatibility',
  'script-api': 'Unsupported script APIs',
  'script-inheritance': 'Inherited script copies',
  'form-file': 'Skipped file uploads',
  general: 'Other notes',
};

/** Format a plain-text / Markdown compatibility report suitable for copying to the clipboard. */
export const formatPostmanReviewReport = (bundle: PostmanBundleResult): string => {
  const lines: string[] = [
    '# Postman Migration Review',
    '',
    `- Files: ${bundle.files.map((f) => `${f.name} (${f.kind})`).join(', ')}`,
    `- Requests: ${bundle.stats.requests}`,
    `- Scripts: ${bundle.stats.scripts}`,
    `- Examples: ${bundle.stats.examples}`,
    `- Environments: ${bundle.stats.environments}`,
    `- Globals: ${bundle.stats.globals}`,
    `- Unresolved variables: ${bundle.stats.unresolvedVariables}`,
  ];

  if (bundle.unresolvedVariables.length > 0) {
    lines.push('', '## Unresolved variables', bundle.unresolvedVariables.map((v) => `- {{${v}}}`).join('\n'));
  }

  if (bundle.warnings.length > 0) {
    const grouped = new Map<PostmanWarningCategory, PostmanImportWarning[]>();
    for (const w of bundle.warnings) {
      const list = grouped.get(w.category) ?? [];
      list.push(w);
      grouped.set(w.category, list);
    }
    lines.push('', '## Compatibility warnings');
    for (const [category, items] of grouped.entries()) {
      lines.push('', `### ${WARNING_CATEGORY_LABEL[category]} (${items.length})`);
      for (const item of items) {
        lines.push(`- [${item.scope}] ${item.message}`);
      }
    }
  } else {
    lines.push('', 'No compatibility warnings found.');
  }

  return lines.join('\n');
};
