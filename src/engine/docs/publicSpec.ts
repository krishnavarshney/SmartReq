/**
 * Builds the OpenAPI document that goes public, from the one attached to a collection.
 *
 * It is written from scratch, field by field, rather than by deleting things from a copy, so
 * anything not named here stays private: servers, contacts, external links, callbacks, token
 * URLs, `x-` extensions, comments, unused schemas and operations nobody published. Swagger 2
 * documents come out as OpenAPI 3.
 */
import { deref } from '../../utils/contract';
import type { Redactor } from '../../utils/redact';
import { isSecretName } from '../../utils/secrets';
import { publicLiteral } from './rules';
import { DOCS_GENERATOR } from './types';

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface PublicSpecOptions {
  /** Operations with a published request, as `get /users/{id}`. */
  keep: Set<string>;
  title: string;
  /** Published address the paths hang off, when there is one. */
  server?: string;
  includeExamples: boolean;
  /** Removes known secret values from text. */
  scrub: (text: string) => string;
  /** Removes secrets from example bodies, by value and by field name. */
  redact: Redactor;
  onExample?: (where: string, name: string, redacted: boolean) => void;
}

export const operationKey = (method: string, template: string) => `${method.toLowerCase()} ${template}`;

/** Marked as not for the public by its author. */
export const isInternal = (node: any): boolean => node?.['x-internal'] === true;

const NUMBERS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf', 'minLength', 'maxLength', 'minItems', 'maxItems', 'minProperties', 'maxProperties'];
const FLAGS = ['nullable', 'readOnly', 'writeOnly', 'deprecated', 'uniqueItems', 'exclusiveMinimum', 'exclusiveMaximum'];
const LISTS = ['allOf', 'oneOf', 'anyOf', 'prefixItems'];
const TYPES = ['string', 'number', 'integer', 'boolean', 'object', 'array', 'null'];

const pointer = (name: string) => `#/components/schemas/${name.replace(/~/g, '~0').replace(/\//g, '~1')}`;
const isObject = (v: unknown): v is Record<string, any> => !!v && typeof v === 'object' && !Array.isArray(v);
/** Plain assignment would let a `__proto__` key change the object's prototype. */
const entriesOf = (v: unknown): [string, any][] => (isObject(v) ? Object.entries(v).filter(([k]) => k !== '__proto__') : []);

/** Names of `x-internal` properties, wherever they are: `required` can list them from another part of an allOf. */
const internalProperties = (root: unknown) => {
  const names = new Set<string>();
  const seen = new Set<unknown>();
  const walk = (node: unknown) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    for (const [k, v] of Object.entries((node as any).properties ?? {})) if (isInternal(deref(root, v))) names.add(k);
    Object.values(node).forEach(walk);
  };
  walk(root);
  return names;
};

export const publicSpec = (source: any, o: PublicSpecOptions): Record<string, unknown> => {
  const swagger = !!source.swagger;
  const needed: string[] = [];
  const hiddenProperties = internalProperties(source);
  const text = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? o.scrub(v) : undefined);
  const withText = (from: any, keys: string[]) => Object.fromEntries(keys.flatMap((k) => (text(from?.[k]) === undefined ? [] : [[k, text(from[k])!]])));

  const literal = (name: string, v: unknown): boolean => {
    if (isSecretName(name)) return false;
    if (typeof v === 'string') return v === '' || publicLiteral(name, v, o.scrub) !== undefined;
    if (Array.isArray(v)) return v.every((x) => literal(name, x));
    if (isObject(v)) return Object.entries(v).every(([k, x]) => literal(k, x));
    return true;
  };

  const example = (where: string, name: string, v: unknown): unknown => {
    const clean = typeof v === 'string' && isSecretName(name) ? '[redacted]' : typeof v === 'string' ? o.scrub(o.redact(v)) : JSON.parse(o.scrub(JSON.stringify(o.redact(v)) ?? 'null'));
    o.onExample?.(where, name || 'example', JSON.stringify(clean) !== JSON.stringify(v));
    return clean;
  };

  const schema = (node: any, name: string, where: string, seen: string[] = []): any => {
    if (typeof node === 'boolean') return node;
    if (!isObject(node) || isInternal(node) || seen.length > 60) return undefined;
    if (typeof node.$ref === 'string') {
      const target = deref(source, node);
      if (!isObject(target) || isInternal(target)) return undefined;
      const named = /^#\/(?:components\/schemas|definitions)\/([^/]+)$/.exec(node.$ref);
      if (named) {
        const key = decodeURIComponent(named[1]).replace(/~1/g, '/').replace(/~0/g, '~');
        if (!needed.includes(key)) needed.push(key);
        return { $ref: pointer(key) };
      }
      // A pointer into another operation (bundlers write these) may lead somewhere private: copy the shape instead.
      return seen.includes(node.$ref) ? {} : schema(target, name, where, [...seen, node.$ref]);
    }
    const out: Record<string, any> = {};
    const types = (Array.isArray(node.type) ? node.type : [node.type]).filter((t: unknown) => TYPES.includes(t as string));
    if (types.length) out.type = Array.isArray(node.type) ? types : types[0];
    Object.assign(out, withText(node, ['title', 'description', 'pattern', 'format']));
    for (const k of NUMBERS) if (typeof node[k] === 'number') out[k] = node[k];
    for (const k of FLAGS) if (typeof node[k] === 'boolean') out[k] = node[k];
    if (swagger && node['x-nullable'] === true) out.nullable = true;
    if (Array.isArray(node.enum) && literal(name, node.enum)) out.enum = node.enum;
    for (const k of ['const', 'default']) if (node[k] !== undefined && literal(name, node[k])) out[k] = node[k];
    if (o.includeExamples) {
      const given = node.example ?? (Array.isArray(node.examples) ? node.examples[0] : undefined);
      if (given !== undefined) out.example = example(where, name, given);
    }
    if (isObject(node.properties)) {
      out.properties = Object.fromEntries(entriesOf(node.properties).flatMap(([k, v]) => {
        const s = schema(v, k, where, [...seen, k]);
        return s === undefined ? [] : [[k, s]];
      }));
    }
    if (Array.isArray(node.required)) {
      // A hidden property's name mustn't show up in the list of required ones.
      const required = node.required.filter((r: unknown) => typeof r === 'string' && !hiddenProperties.has(r));
      if (required.length) out.required = required;
    }
    if (node.items !== undefined && !Array.isArray(node.items)) out.items = schema(node.items, name, where, [...seen, '[]']) ?? {};
    if (node.additionalProperties !== undefined) out.additionalProperties = schema(node.additionalProperties, name, where, [...seen, '{}']) ?? {};
    if (node.not !== undefined) out.not = schema(node.not, name, where, [...seen, 'not']) ?? {};
    for (const k of LISTS) {
      if (!Array.isArray(node[k])) continue;
      const list = node[k].map((s: any) => schema(s, name, where, [...seen, k])).filter((s: any) => s !== undefined);
      if (list.length) out[k] = list;
    }
    const by = isObject(node.discriminator) ? node.discriminator.propertyName : node.discriminator;
    if (typeof by === 'string') out.discriminator = { propertyName: by };
    return out;
  };

  /** Swagger 2 and header objects keep the type beside the name instead of in `schema`. */
  const schemaIn = (p: any, name: string, where: string) =>
    schema(p.schema ?? (isObject(p.content) ? (Object.values<any>(p.content)[0]?.schema ?? {}) : swagger ? Object.fromEntries(Object.entries(p).filter(([k]) => !['name', 'in', 'required', 'description'].includes(k))) : {}), name, where) ?? {};

  const media = (content: any, where: string) =>
    Object.fromEntries(entriesOf(content).flatMap(([type, m]) => {
      const node = deref(source, m);
      if (!isObject(node) || isInternal(node)) return [];
      const out: Record<string, any> = {};
      if (node.schema !== undefined) out.schema = schema(node.schema, '', where) ?? {};
      if (o.includeExamples) {
        const named = entriesOf(node.examples).map(([k, e]) => [k, deref(source, e)] as const).find(([, e]) => e?.value !== undefined && !isInternal(e));
        if (node.example !== undefined) out.example = example(where, '', node.example);
        else if (named) out.example = example(where, named[0], named[1].value);
      }
      return [[type, out]];
    }));

  const parameters = (op: any, item: any) => {
    const own = (op.parameters ?? []).map((p: any) => deref(source, p)).filter(isObject);
    const shared = (item.parameters ?? []).map((p: any) => deref(source, p)).filter((s: any) => isObject(s) && !own.some((p: any) => p.name === s.name && p.in === s.in));
    return [...shared, ...own].filter((p) => !isInternal(p) && typeof p.name === 'string');
  };

  const responses = (op: any, where: string) =>
    Object.fromEntries(entriesOf(op.responses).flatMap(([status, r]) => {
      const res = deref(source, r);
      if (!/^([1-5](\d\d|XX)|default)$/i.test(status) || !isObject(res) || isInternal(res)) return [];
      const at = `${where} ${status}`;
      const types: string[] = swagger ? (op.produces ?? source.produces ?? ['application/json']) : [];
      const content = swagger
        ? res.schema
          ? Object.fromEntries(types.slice(0, 1).map((t) => [t, { schema: res.schema, ...(res.examples?.[t] !== undefined ? { example: res.examples[t] } : {}) }]))
          : undefined
        : res.content;
      const headers = entriesOf(res.headers).flatMap(([k, h]) => {
        const node = deref(source, h);
        return isObject(node) && !isInternal(node) ? [[k, { ...withText(node, ['description']), schema: schemaIn(node, k, at) }]] : [];
      });
      return [[status, { description: text(res.description) ?? '', ...(headers.length ? { headers: Object.fromEntries(headers) } : {}), ...(content ? { content: media(content, at) } : {}) }]];
    }));

  /** Kind of sign-in only. Token and discovery addresses are often internal. */
  const scheme = (s: any): any => {
    const at = withText(s, ['description']);
    if (s.type === 'apiKey' && typeof s.name === 'string') return { type: 'apiKey', name: s.name, in: s.in === 'query' || s.in === 'cookie' ? s.in : 'header', ...at };
    if (s.type === 'basic') return { type: 'http', scheme: 'basic', ...at };
    if (s.type === 'http') return { type: 'http', scheme: String(s.scheme ?? 'bearer'), ...(typeof s.bearerFormat === 'string' ? { bearerFormat: s.bearerFormat } : {}), ...at };
    if (s.type === 'oauth2') return { type: 'oauth2', flows: {}, ...at };
    if (s.type === 'openIdConnect') return { type: 'http', scheme: 'bearer', ...at };
    return undefined;
  };
  const allSchemes = source.components?.securitySchemes ?? source.securityDefinitions ?? {};
  const schemes: Record<string, any> = {};
  const security = (list: any) =>
    (Array.isArray(list) ? list : []).filter(isObject).map((req) =>
      Object.fromEntries(Object.keys(req).flatMap((name) => {
        const node = deref(source, allSchemes[name]);
        const clean = isObject(node) && !isInternal(node) ? scheme(node) : undefined;
        if (clean) schemes[name] = clean;
        return clean ? [[name, []]] : [];
      }))
    );

  const paths: Record<string, any> = {};
  const tags = new Set<string>();
  for (const [template, raw] of entriesOf(source.paths)) {
    const item = deref(source, raw);
    if (!isObject(item) || isInternal(item)) continue;
    for (const method of ['get', 'put', 'post', 'delete', 'options', 'head', 'patch']) {
      const op = item[method];
      if (!isObject(op) || isInternal(op) || !o.keep.has(operationKey(method, template))) continue;
      const where = `${method.toUpperCase()} ${template}`;
      const all = parameters(op, item);
      const out: Record<string, any> = { ...withText(op, ['summary', 'description', 'operationId']) };
      const opTags = (Array.isArray(op.tags) ? op.tags : []).filter((t: unknown): t is string => typeof t === 'string');
      if (opTags.length) out.tags = opTags;
      opTags.forEach((t: string) => tags.add(t));
      if (op.deprecated === true) out.deprecated = true;
      const listed = all.filter((p) => ['path', 'query', 'header', 'cookie'].includes(p.in));
      if (listed.length) {
        out.parameters = listed.map((p) => {
          const given = o.includeExamples ? (p.example ?? deref(source, Object.values<any>(p.examples ?? {})[0])?.value) : undefined;
          return {
            name: p.name,
            in: p.in,
            ...(p.in === 'path' || p.required === true ? { required: true } : {}),
            ...(p.deprecated === true ? { deprecated: true } : {}),
            ...withText(p, ['description']),
            schema: schemaIn(p, p.name, where),
            ...(given !== undefined ? { example: example(where, p.name, given) } : {}),
          };
        });
      }
      const requestBody = deref(source, op.requestBody);
      const bodyParam = all.find((p) => p.in === 'body');
      const formParams = all.filter((p) => p.in === 'formData');
      const consumes: string[] = op.consumes ?? source.consumes ?? [];
      if (isObject(requestBody) && !isInternal(requestBody)) {
        out.requestBody = { ...withText(requestBody, ['description']), ...(requestBody.required === true ? { required: true } : {}), content: media(requestBody.content, where) };
      } else if (bodyParam) {
        out.requestBody = { ...withText(bodyParam, ['description']), ...(bodyParam.required === true ? { required: true } : {}), content: media({ [consumes[0] ?? 'application/json']: { schema: bodyParam.schema } }, where) };
      } else if (formParams.length) {
        const file = formParams.some((p) => p.type === 'file');
        const properties = Object.fromEntries(formParams.map((p) => [p.name, { ...withText(p, ['description']), ...(p.type === 'file' ? { type: 'string', format: 'binary' } : schemaIn(p, p.name, where)) }]));
        const required = formParams.filter((p) => p.required === true).map((p) => p.name);
        out.requestBody = { content: { [file ? 'multipart/form-data' : (consumes[0] ?? 'application/x-www-form-urlencoded')]: { schema: { type: 'object', properties, ...(required.length ? { required } : {}) } } } };
      }
      out.responses = responses(op, where);
      const sec = security(op.security ?? source.security);
      if (sec.length) out.security = sec;
      (paths[template] ??= {})[method] = out;
    }
  }

  // Schemas last: only those something above points at, and those they point at in turn.
  const schemas: Record<string, any> = {};
  const all = source.components?.schemas ?? source.definitions ?? {};
  for (let i = 0; i < needed.length; i++) schemas[needed[i]] = schema(all[needed[i]], needed[i], needed[i]) ?? {};
  const ordered = Object.fromEntries(Object.keys(all).filter((k) => k in schemas).map((k) => [k, schemas[k]]));

  const tagList = (Array.isArray(source.tags) ? source.tags : []).filter((t: any) => tags.has(t?.name) && !isInternal(t)).map((t: any) => ({ name: t.name, ...withText(t, ['description']) }));
  const components = { ...(Object.keys(ordered).length ? { schemas: ordered } : {}), ...(Object.keys(schemes).length ? { securitySchemes: schemes } : {}) };
  return {
    openapi: swagger || typeof source.openapi !== 'string' ? '3.0.3' : source.openapi,
    'x-generator': DOCS_GENERATOR,
    info: { title: text(source.info?.title) ?? o.title, version: text(String(source.info?.version ?? '')) ?? '1.0.0', ...withText(source.info, ['summary', 'description']) },
    ...(o.server ? { servers: [{ url: o.server }] } : {}),
    ...(tagList.length ? { tags: tagList } : {}),
    paths,
    ...(Object.keys(components).length ? { components } : {}),
  };
};
