import SwaggerParser from '@apidevtools/swagger-parser';
import yaml from 'js-yaml';
import { v4 as uuidv4 } from 'uuid';
import { Collection, Folder, RequestItem, RequestNode, HttpMethod, KeyValueItem, ApiRequest } from '../types';
import { createDefaultRequest } from './collection';

/* eslint-disable @typescript-eslint/no-explicit-any */

export type ImportFormat =
  | 'curl'
  | 'openapi'
  | 'postman'
  | 'postman-environment'
  | 'postman-globals'
  | 'insomnia'
  | 'bruno'
  | 'har'
  | 'unknown';

const HTTP_METHODS = ['get', 'post', 'put', 'patch', 'delete', 'options', 'head'];

let idSeq = 0;
const kvId = () => Date.now() * 1000 + (idSeq++ % 1000);

/** Guess what a pasted / uploaded text is. */
export const detectImportFormat = (text: string): ImportFormat => {
  const t = text.trim();
  if (!t) return 'unknown';
  if (/^curl\s/i.test(t)) return 'curl';
  if (t.startsWith('{')) {
    try {
      const obj = JSON.parse(t);
      if (obj?.openapi || obj?.swagger) return 'openapi';
      if (obj?.info && Array.isArray(obj?.item)) return 'postman';
      if (obj?._postman_variable_scope === 'environment' && (obj.values === undefined || Array.isArray(obj.values))) return 'postman-environment';
      if (obj?._postman_variable_scope === 'globals' && (obj.values === undefined || Array.isArray(obj.values))) return 'postman-globals';
      if ((obj?._type === 'export' && Array.isArray(obj?.resources)) || String(obj?.type ?? '').startsWith('collection.insomnia.rest/')) return 'insomnia';
      if (obj?.log && Array.isArray(obj.log.entries)) return 'har';
      if (Array.isArray(obj?.items) && typeof obj?.version === 'string' && ('brunoConfig' in obj || 'environments' in obj || 'root' in obj)) return 'bruno';
    } catch {
      return 'unknown';
    }
    return 'unknown';
  }
  if (/^\s*["']?(openapi|swagger)["']?\s*:/m.test(t)) return 'openapi';
  if (/^type:\s*["']?collection\.insomnia\.rest\//m.test(t) || /^_type:\s*["']?export["']?\s*$/m.test(t)) return 'insomnia';
  return 'unknown';
};

export const MAX_EXAMPLE_STRING_LENGTH = 1024;
export const MAX_EXAMPLE_ARRAY_ITEMS = 50;
export const MAX_EXAMPLE_NODES = 250;

const sanitizeBound = (value: unknown, fallback: number, cap: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.max(0, Math.min(Math.floor(value), cap));
};

const emptyForType = (schema: any): any => {
  if (schema?.type === 'array') return [];
  if (schema?.type === 'object' || schema?.properties) return {};
  if (schema?.type === 'number' || schema?.type === 'integer') return 0;
  if (schema?.type === 'boolean') return false;
  return '';
};

// Helper to generate a placeholder value from a JSON schema.
const generateValueFromSchema = (schema: any, depth = 0, budget = { remaining: MAX_EXAMPLE_NODES }): any => {
  if (!schema || depth > 6) return '';
  if (budget.remaining <= 0) return emptyForType(schema);
  if (schema.example !== undefined) {
    budget.remaining -= 1;
    return schema.example;
  }
  if (schema.default !== undefined) {
    budget.remaining -= 1;
    return schema.default;
  }
  if (Array.isArray(schema.enum) && schema.enum.length) {
    budget.remaining -= 1;
    return schema.enum[0];
  }
  if (Array.isArray(schema.allOf)) {
    budget.remaining -= 1;
    const merged: Record<string, any> = {};
    for (const s of schema.allOf) {
      if (budget.remaining <= 0) break;
      const part = generateValueFromSchema(s, depth + 1, budget);
      if (part && typeof part === 'object' && !Array.isArray(part)) Object.assign(merged, part);
    }
    return merged;
  }
  const alt = schema.oneOf || schema.anyOf;
  if (Array.isArray(alt) && alt.length) return generateValueFromSchema(alt[0], depth + 1, budget);
  switch (schema.type) {
    case 'string':
      budget.remaining -= 1;
      if (schema.format === 'date-time') return new Date().toISOString();
      if (schema.format === 'date') return new Date().toISOString().slice(0, 10);
      if (schema.format === 'email') return 'user@example.com';
      if (schema.format === 'uuid') return '00000000-0000-0000-0000-000000000000';
      if (schema.format === 'uri' || schema.format === 'url') return 'https://example.com';
      {
        // Respect length limits so generated examples pass the schema they came from.
        const min = sanitizeBound(schema.minLength, 0, MAX_EXAMPLE_STRING_LENGTH);
        const max = sanitizeBound(schema.maxLength, MAX_EXAMPLE_STRING_LENGTH, MAX_EXAMPLE_STRING_LENGTH);
        return 'string'.padEnd(min, 'x').slice(0, Math.max(min, Math.min(max, 6)));
      }
    case 'number':
    case 'integer': {
      budget.remaining -= 1;
      const step = schema.type === 'integer' ? 1 : 0.5;
      const lo = typeof schema.exclusiveMinimum === 'number' ? schema.exclusiveMinimum + step : typeof schema.minimum === 'number' ? schema.minimum + (schema.exclusiveMinimum === true ? step : 0) : undefined;
      const hi = typeof schema.exclusiveMaximum === 'number' ? schema.exclusiveMaximum - step : typeof schema.maximum === 'number' ? schema.maximum - (schema.exclusiveMaximum === true ? step : 0) : undefined;
      if (lo !== undefined) return lo;
      if (hi !== undefined && hi < 0) return hi;
      return 0;
    }
    case 'boolean':
      budget.remaining -= 1;
      return false;
    case 'array': {
      budget.remaining -= 1;
      const minItems = sanitizeBound(schema.minItems, 0, MAX_EXAMPLE_ARRAY_ITEMS);
      const maxItems = sanitizeBound(schema.maxItems, MAX_EXAMPLE_ARRAY_ITEMS, MAX_EXAMPLE_ARRAY_ITEMS);
      const targetCount = Math.min(Math.max(schema.items ? 1 : 0, minItems), maxItems, MAX_EXAMPLE_ARRAY_ITEMS);
      if (targetCount === 0 || budget.remaining <= 0) return [];
      if (!schema.items) {
        const count = Math.min(targetCount, budget.remaining);
        budget.remaining -= count;
        return Array.from({ length: count }, () => undefined);
      }
      const beforeItem = budget.remaining;
      const item = generateValueFromSchema(schema.items, depth + 1, budget);
      const itemWeight = Math.max(1, beforeItem - budget.remaining);
      const extraCopies = Math.min(targetCount - 1, Math.floor(budget.remaining / itemWeight));
      const finalCount = 1 + Math.max(0, extraCopies);
      budget.remaining -= Math.max(0, extraCopies) * itemWeight;
      return Array.from({ length: finalCount }, () => item);
    }
    case 'object':
    default: {
      budget.remaining -= 1;
      if (!schema.properties || typeof schema.properties !== 'object') return schema.type === 'object' ? {} : '';
      const obj: Record<string, any> = {};
      for (const prop of Object.keys(schema.properties)) {
        if (budget.remaining <= 0) break;
        obj[prop] = generateValueFromSchema(schema.properties[prop], depth + 1, budget);
      }
      return obj;
    }
  }
};

/** Resolve a local `#/...` $ref inside the document (bundle() keeps internal refs). */
const deref = (api: any, value: any, depth = 0): any => {
  if (!value || typeof value !== 'object' || depth > 20) return value;
  if (typeof value.$ref === 'string' && value.$ref.startsWith('#/')) {
    const target = value.$ref
      .slice(2)
      .split('/')
      .reduce((acc: any, key: string) => acc?.[key.replace(/~1/g, '/').replace(/~0/g, '~')], api);
    return deref(api, target, depth + 1);
  }
  return value;
};

const derefSchema = (api: any, schema: any, depth = 0): any => {
  const s = deref(api, schema);
  if (!s || typeof s !== 'object' || depth > 8) return s;
  const out: any = { ...s };
  if (s.properties) {
    out.properties = {};
    for (const k in s.properties) out.properties[k] = derefSchema(api, s.properties[k], depth + 1);
  }
  if (s.items) out.items = derefSchema(api, s.items, depth + 1);
  for (const k of ['allOf', 'oneOf', 'anyOf']) if (Array.isArray(s[k])) out[k] = s[k].map((x: any) => derefSchema(api, x, depth + 1));
  return out;
};

/** A plausible value for a schema in `api` (its example, default, enum or a placeholder), $refs resolved. */
export const exampleFromSchema = (api: any, schema: any): any => generateValueFromSchema(derefSchema(api, schema));

const resolveBaseUrl = (api: any, sourceUrl?: string): string => {
  let base = '';
  if (Array.isArray(api.servers) && api.servers.length > 0) {
    const server = api.servers[0];
    base = String(server.url || '');
    for (const [name, v] of Object.entries<any>(server.variables || {})) base = base.split(`{${name}}`).join(String(v?.default ?? ''));
  } else if (api.host) {
    const scheme = api.schemes?.[0] || 'https';
    base = `${scheme}://${api.host}${api.basePath || ''}`;
  }
  if (base && !/^[a-z]+:\/\//i.test(base) && sourceUrl) {
    try {
      base = new URL(base, sourceUrl).toString();
    } catch {
      /* keep relative */
    }
  }
  return base.replace(/\/+$/, '');
};

const descriptionOf = (text: unknown): { description?: string } => (typeof text === 'string' && text.trim() ? { description: text.trim() } : {});

/** Convert a parsed OpenAPI 3 / Swagger 2 document to a collection. Operations are grouped by their first tag. */
export const openApiToCollection = (api: any, sourceUrl?: string): Collection => {
  if (!api || typeof api !== 'object' || !(api.openapi || api.swagger)) throw new Error('This is not an OpenAPI or Swagger document.');
  if (!api.paths || typeof api.paths !== 'object') throw new Error('The document has no paths.');

  const baseUrl = resolveBaseUrl(api, sourceUrl);
  const folders = new Map<string, Folder>();
  const root: RequestNode[] = [];

  for (const path of Object.keys(api.paths)) {
    const pathItem = deref(api, api.paths[path]);
    if (!pathItem) continue;
    const sharedParams: any[] = (pathItem.parameters || []).map((p: any) => deref(api, p));

    for (const method of Object.keys(pathItem)) {
      if (!HTTP_METHODS.includes(method.toLowerCase())) continue;
      const operation = pathItem[method];
      if (!operation || typeof operation !== 'object') continue;

      const opParams: any[] = (operation.parameters || []).map((p: any) => deref(api, p));
      const params = [...sharedParams.filter((sp) => !opParams.some((op) => op.name === sp.name && op.in === sp.in)), ...opParams];
      const valueOf = (p: any) => {
        const v = p.example ?? p.schema?.example ?? p.schema?.default ?? p.default;
        return v === undefined ? '' : String(v);
      };

      const request: ApiRequest = {
        ...createDefaultRequest(),
        method: method.toUpperCase() as HttpMethod,
        // `/pets/{petId}` -> `/pets/{{petId}}` so path params become variables.
        url: `${baseUrl}${path.replace(/\{([^}]+)\}/g, '{{$1}}')}`,
        queryParams: params
          .filter((p) => p.in === 'query')
          .map((p): KeyValueItem => ({ id: kvId(), key: p.name, value: valueOf(p), enabled: !!p.required || valueOf(p) !== '', encode: true })),
        headers: params.filter((p) => p.in === 'header').map((p): KeyValueItem => ({ id: kvId(), key: p.name, value: valueOf(p), enabled: true })),
      };

      // Request body: OpenAPI 3 requestBody, or Swagger 2 `in: body` parameter.
      const requestBody = deref(api, operation.requestBody);
      const content = requestBody?.content || {};
      const jsonType = Object.keys(content).find((t) => t.includes('json'));
      const bodyParam = params.find((p) => p.in === 'body');
      if (jsonType || bodyParam) {
        const media = jsonType ? content[jsonType] : null;
        const example =
          media?.example ??
          (media?.examples && deref(api, Object.values<any>(media.examples)[0])?.value) ??
          generateValueFromSchema(derefSchema(api, media?.schema ?? bodyParam?.schema));
        request.body = { type: 'json', jsonBody: JSON.stringify(example, null, 2) };
        request.headers = [...request.headers, { id: kvId(), key: 'Content-Type', value: 'application/json', enabled: true }];
      } else if (content['application/x-www-form-urlencoded']) {
        const schema = derefSchema(api, content['application/x-www-form-urlencoded'].schema);
        request.body = {
          type: 'x-www-form-urlencoded',
          urlEncoded: Object.keys(schema?.properties || {}).map((k) => ({ id: kvId(), key: k, value: '', enabled: true })),
        };
      }

      const item: RequestItem = {
        id: uuidv4(),
        type: 'request',
        name: operation.summary || operation.operationId || `${method.toUpperCase()} ${path}`,
        ...descriptionOf(operation.description),
        request,
        responses: [],
      };

      const tag = Array.isArray(operation.tags) && operation.tags[0];
      if (tag) {
        let folder = folders.get(tag);
        if (!folder) {
          folder = { id: uuidv4(), type: 'folder', name: tag, ...descriptionOf((api.tags || []).find((t: any) => t?.name === tag)?.description), children: [] };
          folders.set(tag, folder);
          root.push(folder);
        }
        folder.children.push(item);
      } else {
        root.push(item);
      }
    }
  }

  if (root.length === 0) throw new Error('The document does not define any operations.');
  return { id: uuidv4(), type: 'collection', name: api.info?.title || 'Imported API', ...descriptionOf(api.info?.description), children: root };
};

/**
 * Parse OpenAPI text (JSON or YAML) without touching the network. Internal $refs are kept
 * as-is (consumers resolve them); external $refs are not followed.
 *
 * This deliberately avoids swagger-parser's in-memory resolver: under the browser's URL
 * polyfill it mis-resolves refs inside keys such as "application/json"
 * (`Token "application/json#" does not exist`).
 */
const bundleText = async (text: string): Promise<any> => {
  const trimmed = text.trim();
  try {
    return trimmed.startsWith('{') ? JSON.parse(trimmed) : yaml.load(trimmed);
  } catch (e: any) {
    throw new Error(`Could not read the document: ${String(e?.reason || e?.message || e).split('\n')[0]}`);
  }
};

/**
 * Parse an OpenAPI / Swagger spec into a collection.
 * `source` may be a URL (fetched by the browser, so it must allow CORS), raw JSON / YAML text, or a File.
 */
export const parseOpenApiSpec = async (source: string | File): Promise<Collection> => {
  const { spec, source: from } = await loadOpenApiDocument(source);
  // Keep the document so responses can be checked against it (contract testing).
  return { ...openApiToCollection(spec, /^https?:/i.test(from ?? '') ? from : undefined), openapi: { spec, ...(from ? { source: from } : {}) } };
};

/** Parse a spec from a URL, JSON/YAML text or a File into a bundled document (internal $refs kept). */
export const loadOpenApiDocument = async (source: string | File): Promise<{ spec: Record<string, unknown>; source?: string }> => {
  try {
    let spec: any;
    let from: string | undefined;
    if (source instanceof File) {
      spec = await bundleText(await source.text());
      from = source.name;
    } else {
      const trimmed = source.trim();
      if (/^https?:\/\//i.test(trimmed) && !/\s/.test(trimmed)) {
        from = trimmed;
        // swagger-parser also pulls in relative external $refs; if it trips, read the document as-is.
        spec = await SwaggerParser.bundle(trimmed).catch(async (e) => {
          const res = await fetch(trimmed).catch(() => {
            throw e;
          });
          if (!res.ok) throw new Error(`The server responded with ${res.status} ${res.statusText}.`);
          return bundleText(await res.text());
        });
      } else spec = await bundleText(trimmed);
    }
    if (!spec || typeof spec !== 'object' || !(spec.openapi || spec.swagger)) throw new Error('This is not an OpenAPI or Swagger document.');
    if (!spec.paths || typeof spec.paths !== 'object') throw new Error('The document has no paths.');
    return { spec, source: from };
  } catch (err: any) {
    const msg: string = err?.message || '';
    if (/failed to fetch|networkerror|load failed/i.test(msg)) {
      throw new Error('Could not download the spec. The server may block cross-origin requests (CORS); download the file and upload it instead.');
    }
    throw new Error(
      msg.replace(/^Error (parsing|resolving) .*?:\s*/i, '').replace(/memory:\/\/spec\.(json|yaml) is not/i, 'This is not') ||
        'Failed to parse the OpenAPI/Swagger specification.'
    );
  }
};
