/**
 * Turns a workspace into the docs model.
 *
 * This is the only file in the docs engine that sees the workspace, and it copies out an
 * allowlist: names, descriptions, methods, URL paths, field names and types, and plain literals
 * that aren't secret. Scripts, history, flows, variable values and every environment but the
 * chosen one are never read into the output. A last pass removes known secret values from
 * whatever text got through, such as a token someone pasted into a description.
 */
import type { ApiRequest, Collection, Environment, Folder, KeyValueItem, RequestItem, RequestNode, ResponseExample, Workspace } from '../../types';
import { slugify } from '../../storage/fileFormat';
import { applyScope, createDefaultRequest, scopeOf } from '../../utils/collection';
import { findOperation } from '../../utils/contract';
import { jsoncToJson } from '../../utils/jsonc';
import { collectSecrets, makeRedactor } from '../../utils/redact';
import { isSecretName } from '../../utils/secrets';
import { buildShareUrl, encodeShareLink } from '../../utils/shareLink';
import { checkFor, type RunReport } from './checks';
import { isInternal, operationKey, publicSpec } from './publicSpec';
import { hostsIn, isInternalHost, makeScrubber, publicLiteral } from './rules';
import { describeSchema, exampleOf, fieldsOf, inferSchema, typeLabel } from './schema';
import { placeholderFor } from './samples';
import type { DocsAuth, DocsBody, DocsGroup, DocsModel, DocsParam, DocsRequest, DocsResponse, DocsSpec, PublishSummary } from './types';
import { DOCS_FORMAT, DOCS_GENERATOR } from './types';
import { addressBook, alignPath, HIDDEN_HOST, probeUrl, splitRequestUrl } from './url';

/* eslint-disable @typescript-eslint/no-explicit-any */

export const SMARTREQ_APP_URL = 'https://smart-req.vercel.app/';

export interface DocsOptions {
  /** Only these requests (ids). Everything by default. */
  only?: Set<string>;
  title?: string;
  /** The one environment whose values may become a published address. */
  environment?: Environment | null;
  /** Values given on purpose for this build (--var). They can become an address too. */
  overrides?: KeyValueItem[];
  includeExamples?: boolean;
  tryIt?: boolean;
  /** Offer Try it for requests that change data, against a protected environment. */
  allowProtected?: boolean;
  report?: RunReport;
  /** "Open in SmartReq" links. On by default. */
  openLinks?: boolean;
}

export interface DocsBuild {
  model: DocsModel;
  specs: DocsSpec[];
  summary: PublishSummary;
}

const AUTH_LABEL: Record<DocsAuth['type'], string> = { bearer: 'Bearer token', basic: 'Username and password', apiKey: 'API key', jwt: 'JWT bearer token', oauth2: 'OAuth 2.0 access token' };
const authOf = (type: DocsAuth['type'], where?: { in: 'header' | 'query'; name: string }): DocsAuth => ({ type, label: AUTH_LABEL[type], ...where });
const plainName = (name: string) => !!name.trim() && !name.includes('{{');

/** Everything in the workspace that is, or holds, a secret. */
const allSecrets = (ws: Workspace, overrides: KeyValueItem[]): string[] => {
  const variables: KeyValueItem[] = [...ws.globals, ...overrides];
  const auths: ApiRequest['auth'][] = [];
  const rows: KeyValueItem[] = [];
  const visit = (n: Collection | RequestNode) => {
    if (n.type === 'request') {
      const r = n.request;
      auths.push(r.auth);
      rows.push(...(r.headers ?? []), ...(r.queryParams ?? []), ...(r.pathVariables ?? []), ...(r.body?.formData ?? []), ...(r.body?.urlEncoded ?? []));
      return;
    }
    variables.push(...(n.variables ?? []));
    if (n.auth) auths.push(n.auth);
    n.children.forEach(visit);
  };
  ws.collections.forEach(visit);
  // Once per environment: the same variable can hold a different credential in each.
  const environments = ws.environments.length ? ws.environments.map((e) => e.variables) : [[]];
  return [...new Set(environments.flatMap((e) => collectSecrets([...variables, ...rows, ...e], auths)))];
};

const deepMap = <T,>(value: T, f: (s: string) => string): T => {
  if (typeof value === 'string') return f(value) as T;
  if (Array.isArray(value)) return value.map((v) => deepMap(v, f)) as T;
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, deepMap(v, f)])) as T;
  return value;
};

const parseLoose = (text: string | undefined): unknown => {
  if (!text?.trim()) return undefined;
  const json = jsoncToJson(text);
  // Unquoted {{variables}} aren't JSON. Their type isn't known, so they read as null.
  for (const candidate of [json, json.replace(/"(?:[^"\\]|\\.)*"|\{\{[^{}]+\}\}/g, (m) => (m.startsWith('"') ? m : 'null'))]) {
    try {
      return JSON.parse(candidate);
    } catch {
      /* try the next one */
    }
  }
  return undefined;
};

/** A GraphQL document without its literal values or comments. */
const publicGraphql = (query: string) =>
  query
    .replace(/"""[\s\S]*?"""|"(?:[^"\\\n]|\\.)*"|#[^\n]*/g, (m) => (m.startsWith('#') ? '' : '"string"'))
    .replace(/([:[,(=]\s*)-?\d+(\.\d+)?\b/g, '$10')
    .replace(/[ \t]+$/gm, '')
    .trim();

const statusOrder = (s: string) => (s === 'default' ? 999 : Number(s.replace(/X/gi, '9')));

const uniqueSlug = (name: string, taken: Set<string>) => {
  const base = slugify(name);
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  taken.add(slug);
  return slug;
};

export const buildDocs = async (ws: Workspace, options: DocsOptions = {}): Promise<DocsBuild> => {
  const overrides = options.overrides ?? [];
  const secrets = allSecrets(ws, overrides);
  const scrub = makeScrubber(secrets);
  const redact = makeRedactor(secrets);
  const book = addressBook([...(options.environment?.variables ?? []), ...overrides]);
  const summary: PublishSummary = { requests: 0, bases: [], values: [], examples: [], hidden: [], warnings: [] };

  const groups: DocsGroup[] = [];
  const requests: DocsRequest[] = [];
  const specs: DocsSpec[] = [];
  const typed: string[] = [];
  const replacedIn: string[] = [];
  const unusable = new Set<string>();
  let stale = 0;
  let unchecked = 0;
  const topSlugs = new Set(['assets', 'changes', 'index', 'docs', 'openapi', 'llms']);

  const describe = (d: string | undefined) => (d?.trim() ? { description: scrub(d.trim()) } : {});

  /** Requests that will be published, with the spec operation each one matches. */
  interface Planned {
    item: RequestItem;
    path: string[];
    group: string;
    slug: string;
    template?: string;
  }

  for (const collection of ws.collections) {
    const source = collection.openapi?.spec as any;
    const planned: Planned[] = [];
    const matched = (item: RequestItem) => {
      if (!source) return null;
      const url = probeUrl(item.request.url);
      const found = findOperation(source, item.request.method, url);
      if (!found) return null;
      // `/{slug}` would match the end of any path: the parts written out must be there, or the lengths agree.
      const literal = found.template.split('/').some((s) => s && !/^\{[^}]+\}$/.test(s));
      return literal || found.template.split('/').length === new URL(url).pathname.split('/').length ? found : null;
    };

    const plan = (nodes: RequestNode[], path: string[], slug: string, taken: Set<string>, depth: number): boolean => {
      let any = false;
      for (const node of nodes) {
        const here = [...path, node.name];
        if (node.type === 'request') {
          if (options.only && !options.only.has(node.id)) continue;
          const found = matched(node);
          if (node.docs === false || (found && (isInternal(found.operation) || isInternal(found.pathItem)))) {
            summary.hidden.push(here.join(' / '));
            continue;
          }
          planned.push({ item: node, path: here, group: slug, slug: `${slug}/${uniqueSlug(scrub(node.name), taken)}`, template: found?.template });
          any = true;
          continue;
        }
        if (node.docs === false) {
          if (!options.only || containsAny(node, options.only)) summary.hidden.push(here.join(' / '));
          continue;
        }
        const at = groups.length;
        const childSlug = `${slug}/${uniqueSlug(scrub(node.name), taken)}`;
        groups.push({ slug: childSlug, name: scrub(node.name), ...describe(node.description), depth, parent: slug });
        // Folders with nothing to show don't get a heading.
        if (plan(node.children, here, childSlug, new Set(), depth + 1)) any = true;
        else groups.splice(at);
      }
      return any;
    };

    if (collection.docs === false) {
      if (!options.only || containsAny(collection, options.only)) summary.hidden.push(collection.name);
      continue;
    }
    const at = groups.length;
    const slug = uniqueSlug(scrub(collection.name), topSlugs);
    groups.push({ slug, name: scrub(collection.name), ...describe(collection.description), depth: 0 });
    if (!plan(collection.children, [collection.name], slug, new Set(), 1)) {
      groups.splice(at);
      continue;
    }

    const keep = new Set(planned.filter((p) => p.template).map((p) => operationKey(p.item.request.method, p.template!)));
    let clean: any;
    if (source && keep.size) {
      let server: string | undefined;
      for (const p of planned) {
        if (!p.template || server) continue;
        const u = splitRequestUrl(p.item.request.url, book);
        const full = alignPath(u.path, p.template);
        if (u.resolved && full.endsWith(p.template)) server = `${u.base}${full.slice(0, full.length - p.template.length)}`;
      }
      const seen = new Set<string>();
      clean = publicSpec(source, {
        keep,
        title: scrub(collection.name),
        server,
        includeExamples: !!options.includeExamples,
        scrub,
        redact,
        onExample: (where, name, redacted) => {
          const key = `${where}\u0000${name}`;
          if (!seen.has(key)) summary.examples.push({ where: `OpenAPI ${where}`, name, redacted });
          seen.add(key);
        },
      });
      specs.push({ path: slug, title: scrub(collection.name), document: clean });
    }

    for (const p of planned) {
      const request = applyScope(p.item.request, scopeOf(ws.collections, p.item.id));
      const label = p.path.join(' / ');
      const u = splitRequestUrl(request.url, book);
      if (u.hiddenHost) typed.push(label);
      if (u.unusable) unusable.add(u.base);
      if (u.replaced) replacedIn.push(label);
      const path = p.template ? alignPath(u.path, p.template) : u.path;
      const operation = p.template ? clean.paths[p.template]?.[request.method.toLowerCase()] : undefined;
      const publish = (name: string, value: string) => {
        const v = publicLiteral(name, value, scrub);
        if (v !== undefined && !summary.values.some((x) => x.where === label && x.name === name && x.value === v)) summary.values.push({ where: label, name, value: v });
        return v;
      };

      const headers = (request.headers ?? []).filter((h) => plainName(h.key));
      const auth = findAuth(request, headers, operation, clean);
      const body = bodyOf(request, operation, clean);
      const params = paramsOf({ request, headers, operation, clean, path, query: u.query, auth, body, publish });
      const saved = options.includeExamples ? (p.item.examples ?? []) : [];
      const responses = responsesOf(operation, clean, saved, label, summary, (s) => scrub(redact(s)));
      const looked = options.report && checkFor(options.report, p.path, request.method, path);
      if (looked && 'stale' in looked) stale++;
      if (options.report && !looked) unchecked++;
      const protocol = request.protocol === 'ws' || request.protocol === 'sse' ? request.protocol : undefined;
      const mutating = !['GET', 'HEAD', 'OPTIONS'].includes(request.method);

      requests.push({
        slug: p.slug,
        name: scrub(p.item.name),
        group: p.group,
        method: protocol === 'ws' ? 'WS' : request.method,
        ...(protocol ? { protocol } : {}),
        base: u.base,
        path,
        ...(describe(p.item.description).description ? describe(p.item.description) : describe(operation?.description)),
        ...(operation?.deprecated ? { deprecated: true } : {}),
        ...(auth ? { auth } : {}),
        params,
        ...(body ? { body } : {}),
        responses,
        inferred: !operation,
        ...(looked && 'check' in looked ? { check: looked.check } : {}),
        ...(options.tryIt && u.resolved && !protocol && !body?.form?.some((f) => f.file) && (!mutating || !options.environment?.protected || options.allowProtected) ? { tryIt: true } : {}),
      });
    }
  }

  // Name each document's file now that their number is known.
  specs.forEach((s) => (s.path = specs.length === 1 ? 'openapi.json' : `${s.path}/openapi.json`));

  const published = groups.filter((g) => g.depth === 0);
  const title = scrub(options.title?.trim() || (published.length === 1 ? published[0].name : ws.name) || 'API docs');
  const soleSpec = specs.length === 1 && published.length === 1 ? (specs[0].document.info as { version?: string; description?: string }) : undefined;
  const intro = published.length === 1 ? (published[0].description ?? soleSpec?.description) : undefined;
  const bases = [...new Set(requests.map((r) => r.base))];
  const model: DocsModel = deepMap(
    {
      generator: DOCS_GENERATOR,
      format: DOCS_FORMAT,
      title,
      ...(intro ? { description: intro } : {}),
      ...(soleSpec?.version ? { version: soleSpec.version } : {}),
      bases,
      auth: [...new Map(requests.flatMap((r) => (r.auth ? [[JSON.stringify(r.auth), r.auth] as const] : []))).values()],
      groups,
      requests,
    } satisfies DocsModel,
    scrub
  );

  if (options.openLinks !== false) {
    for (const r of model.requests) {
      const link = await openLink(r).catch(() => undefined);
      if (link) r.open = link;
    }
  }

  summary.requests = requests.length;
  summary.bases = bases;
  addWarnings();
  return { model, specs: specs.map((s) => ({ ...s, document: deepMap(s.document, scrub) })), summary };

  function addWarnings() {
    const w = summary.warnings;
    const some = (list: string[]) => `${list.slice(0, 3).join(', ')}${list.length > 3 ? ` and ${list.length - 3} more` : ''}`;
    if (typed.length) w.push(`${typed.length === 1 ? '1 request has' : `${typed.length} requests have`} an address typed into the URL (${some(typed)}). Docs show ${HIDDEN_HOST} instead. Choose an environment with a variable that holds the same address to publish it.`);
    if (unusable.size) w.push(`${[...unusable].join(', ')} isn't a plain http or https address in this environment, or holds a password, so docs show its name.`);
    for (const b of bases) {
      const host = hostsIn(b)[0];
      if (host && isInternalHost(host)) w.push(`${b} can only be reached from your own machine or network. Readers won't be able to call it.`);
    }
    if (replacedIn.length) w.push(`Something that looks like an id or a key was replaced with {id} in the URL of ${some(replacedIn)}.`);
    // Addresses of environments that aren't being published, and internal ones, in text people wrote.
    const own = new Set(bases.flatMap(hostsIn).map((h) => h.toLowerCase()));
    const known = new Set([...ws.globals, ...ws.environments.flatMap((e) => e.variables)].flatMap((v) => hostsIn(v.value ?? '')).map((h) => h.toLowerCase()).filter((h) => !own.has(h)));
    const mentioned = (value: unknown) => [...new Set(hostsIn(JSON.stringify(value)).map((h) => h.toLowerCase()).filter((h) => !own.has(h) && (isInternalHost(h) || known.has(h))))];
    const seen = new Set<string>();
    const report = (where: string, value: unknown) => {
      const hosts = mentioned(value).filter((h) => !seen.has(h));
      hosts.forEach((h) => seen.add(h));
      if (hosts.length) w.push(`${where} mentions ${some(hosts)}. It will be public unless you edit the text.`);
    };
    report('The introduction', [model.title, model.description]);
    model.groups.forEach((g) => report(`"${g.name}"`, g));
    model.requests.forEach((r) => report(`"${r.name}"`, { ...r, base: '', open: '' }));
    specs.forEach((s) => report('The OpenAPI document', s.document));
    if (stale) w.push(`${stale === 1 ? '1 request has' : `${stale} requests have`} changed since the report was made, so docs don't say ${stale === 1 ? 'it was' : 'they were'} checked.`);
    if (unchecked) w.push(`${unchecked === 1 ? "1 request isn't" : `${unchecked} requests aren't`} in the report, so docs don't say ${unchecked === 1 ? 'it was' : 'they were'} checked.`);
    const left = model.requests.filter((r) => !r.tryIt && !r.protocol && !r.base.includes('{{')).length;
    if (options.tryIt && options.environment?.protected && !options.allowProtected && left) w.push(`"${options.environment.name}" is protected, so Try it is only offered for requests that read data.`);
    if (options.tryIt && !model.requests.some((r) => r.tryIt)) w.push('Try it is off on every page, because no request has a published address.');
  }
};

const containsAny = (node: Collection | Folder, ids: Set<string>): boolean => node.children.some((c) => ids.has(c.id) || (c.type === 'folder' && containsAny(c, ids)));

/** How a request signs in. A key kept in an ordinary header counts too. */
const findAuth = (request: ApiRequest, headers: KeyValueItem[], operation: any, clean: any): DocsAuth | undefined => {
  const a = request.auth;
  if (a.type === 'bearer' || a.type === 'jwt' || a.type === 'basic' || a.type === 'oauth2') return authOf(a.type);
  if (a.type === 'apiKey') return authOf('apiKey', { in: a.apiKeyAddTo === 'query' ? 'query' : 'header', name: a.apiKeyKey && plainName(a.apiKeyKey) ? a.apiKeyKey : 'X-Api-Key' });
  const authorization = headers.find((h) => h.enabled !== false && h.key.trim().toLowerCase() === 'authorization');
  if (authorization) return authOf(/^\s*basic\b/i.test(authorization.value) ? 'basic' : 'bearer');
  for (const name of Object.keys(operation?.security?.[0] ?? {})) {
    const s = clean?.components?.securitySchemes?.[name];
    if (s?.type === 'apiKey' && s.in !== 'cookie') return authOf('apiKey', { in: s.in, name: s.name });
    if (s?.type === 'oauth2') return authOf('oauth2');
    if (s?.type === 'http') return authOf(/^basic$/i.test(s.scheme) ? 'basic' : 'bearer');
  }
  const key = headers.find((h) => h.enabled !== false && isSecretName(h.key) && !/^cookie$/i.test(h.key.trim()) && h.value.trim());
  return key && authOf('apiKey', { in: 'header', name: key.key.trim() });
};

const sampleText = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));

interface ParamInput {
  request: ApiRequest;
  headers: KeyValueItem[];
  operation: any;
  clean: any;
  path: string;
  query: { key: string; value: string }[];
  auth?: DocsAuth;
  body?: DocsBody;
  publish: (name: string, value: string) => string | undefined;
}

const paramsOf = ({ request, headers, operation, clean, path, query, auth, body, publish }: ParamInput): DocsParam[] => {
  const out: DocsParam[] = [];
  const has = (where: string, name: string) => out.some((p) => p.in === where && (where === 'header' ? p.name.toLowerCase() === name.toLowerCase() : p.name === name));
  const isAuth = (where: string, name: string) =>
    (where === 'header' && /^(proxy-)?authorization$/i.test(name)) || (auth?.type === 'apiKey' && auth.in === where && auth.name?.toLowerCase() === name.toLowerCase());
  const saved = (where: string, name: string) => {
    const rows = where === 'query' ? [...(request.queryParams ?? []).filter((q) => q.enabled !== false), ...query] : where === 'header' ? headers.filter((h) => h.enabled !== false) : [];
    return rows.find((r) => r.key.trim().toLowerCase() === name.toLowerCase())?.value;
  };

  for (const p of operation?.parameters ?? []) {
    if (p.in === 'cookie' || isAuth(p.in, p.name) || has(p.in, p.name)) continue;
    if (p.in === 'path' && !path.includes(`{${p.name}}`)) continue;
    const literal = p.in === 'path' ? undefined : saved(p.in, p.name);
    const value = literal === undefined ? undefined : publish(p.name, literal);
    const made = p.example ?? exampleOf(clean, p.schema, 'request', p.name);
    const known = p.example !== undefined || p.schema?.format || p.schema?.enum || p.schema?.default !== undefined || !/^string$/.test(typeLabel(clean, p.schema));
    out.push({
      name: p.name,
      path: p.name,
      in: p.in,
      ...describeSchema(clean, p.schema),
      ...(p.description ? { description: p.description } : {}),
      ...(p.required ? { required: true } : {}),
      ...(p.deprecated ? { deprecated: true } : {}),
      ...(value !== undefined ? { value } : {}),
      sample: value ?? (isSecretName(p.name) || !known ? placeholderFor(p.name) : Array.isArray(made) ? made.map(sampleText).join(',') : sampleText(made)),
    });
  }
  const bare = (where: DocsParam['in'], name: string, required: boolean, value?: string) => {
    if (!plainName(name) || isAuth(where, name) || has(where, name)) return;
    out.push({ name: name.trim(), path: name.trim(), in: where, type: 'string', ...(required ? { required: true } : {}), ...(value !== undefined ? { value } : {}), sample: value ?? placeholderFor(name) });
  };
  for (const m of path.matchAll(/\{([^}]+)\}/g)) bare('path', m[1], true);
  for (const q of request.queryParams ?? []) if (q.key.trim()) bare('query', q.key, false, q.enabled === false ? undefined : publish(q.key, q.value));
  for (const q of query) bare('query', q.key, false, publish(q.key, q.value));
  for (const h of headers) {
    if (/^content-type$/i.test(h.key.trim()) && body) continue;
    bare('header', h.key, false, h.enabled === false ? undefined : publish(h.key, h.value));
  }
  const order = { path: 0, query: 1, header: 2 };
  return out.map((p, i) => ({ p, i })).sort((a, b) => order[a.p.in] - order[b.p.in] || Number(!!b.p.required) - Number(!!a.p.required) || a.i - b.i).map(({ p }) => p);
};

const pickMedia = (content: any): [string, any] | undefined => {
  const entries = Object.entries<any>(content ?? {});
  return entries.find(([t]) => /json/i.test(t)) ?? entries[0];
};
const isObjectLabel = (label: string) => label === 'object';
const isFormType = (t: string) => /^(multipart\/form-data|application\/x-www-form-urlencoded)$/i.test(t);

/** Anything but a JSON type has no example here: a made-up object isn't XML. */
const exampleText = (type: string, value: unknown): string | undefined =>
  typeof value === 'string' && !/json/i.test(type) ? (value === 'string' ? undefined : value) : /json|\*\/\*/i.test(type) ? JSON.stringify(value, null, 2) : undefined;

const bodyFromSchema = (root: any, type: string, schema: any, given: unknown, extra: Partial<DocsBody>): DocsBody => {
  const fields = fieldsOf(root, schema, 'request');
  const label = typeLabel(root, schema);
  const value = given ?? exampleOf(root, schema, 'request');
  return {
    contentType: type,
    ...(isObjectLabel(label) || label === 'any' ? {} : { type: label }),
    fields,
    ...(isFormType(type)
      ? { form: fields.map((f) => ({ name: f.name, value: f.facts?.includes('binary') ? 'file.bin' : sampleText((value as any)?.[f.name] ?? 'string'), ...(f.facts?.includes('binary') ? { file: true } : {}) })) }
      : { example: exampleText(type, value) }),
    ...extra,
  };
};

const bodyOf = (request: ApiRequest, operation: any, clean: any): DocsBody | undefined => {
  const media = pickMedia(operation?.requestBody?.content);
  if (media) return bodyFromSchema(clean, media[0], media[1].schema ?? {}, media[1].example, operation.requestBody.required ? { required: true } : {});
  const b = request.body;
  const inferred = { inferred: true };
  if (b.type === 'json') {
    const value = parseLoose(b.jsonBody);
    return value === undefined ? (b.jsonBody?.trim() ? { contentType: 'application/json', fields: [], ...inferred } : undefined) : bodyFromSchema({}, 'application/json', inferSchema(value), undefined, inferred);
  }
  if (b.type === 'form-data' || b.type === 'x-www-form-urlencoded') {
    const rows = ((b.type === 'form-data' ? b.formData : b.urlEncoded) ?? []).filter((r) => plainName(r.key));
    if (!rows.length) return undefined;
    return {
      contentType: b.type === 'form-data' ? 'multipart/form-data' : 'application/x-www-form-urlencoded',
      fields: rows.map((r) => ({ name: r.key, path: r.key, type: 'string' })),
      form: rows.map((r) => ({ name: r.key, value: isSecretName(r.key) ? placeholderFor(r.key) : 'string' })),
      ...inferred,
    };
  }
  if (b.type === 'graphql') {
    const variables = parseLoose(b.graphqlVariables);
    const schema = variables && typeof variables === 'object' ? inferSchema(variables) : undefined;
    const query = publicGraphql(b.graphqlQuery ?? '');
    return {
      contentType: 'application/json',
      fields: [
        { name: 'query', path: 'query', type: 'string', required: true, description: 'The GraphQL document.' },
        ...(schema ? [{ name: 'variables', path: 'variables', type: 'object', children: fieldsOf({}, { type: 'object', properties: { variables: schema } }, 'request')[0]?.children }] : []),
      ],
      example: JSON.stringify({ query, ...(schema ? { variables: exampleOf({}, schema, 'request') } : {}) }, null, 2),
      ...inferred,
    };
  }
  if (b.type === 'raw' && b.rawBody?.trim()) return { contentType: b.rawContentType || 'text/plain', fields: [], ...inferred };
  return undefined;
};

const responsesOf = (operation: any, clean: any, saved: ResponseExample[], label: string, summary: PublishSummary, strip: (s: string) => string): DocsResponse[] => {
  const out: DocsResponse[] = Object.entries<any>(operation?.responses ?? {}).map(([status, r]) => {
    const media = pickMedia(r.content);
    const schema = media?.[1].schema;
    const type = schema && typeLabel(clean, schema);
    const headers = Object.entries<any>(r.headers ?? {}).map(([name, h]) => ({ name, type: typeLabel(clean, h.schema), ...(h.description ? { description: h.description } : {}) }));
    const made = schema || media?.[1].example !== undefined ? (media![1].example ?? exampleOf(clean, schema, 'response')) : undefined;
    const example = media && made !== undefined ? exampleText(media[0], made) : undefined;
    return {
      status: status.toUpperCase() === 'DEFAULT' ? 'default' : status.toUpperCase(),
      ...(r.description ? { description: r.description } : {}),
      ...(media ? { contentType: media[0] } : {}),
      ...(type && !isObjectLabel(type) && type !== 'any' ? { type } : {}),
      fields: schema ? fieldsOf(clean, schema, 'response') : [],
      ...(headers.length ? { headers } : {}),
      ...(example !== undefined ? { example, exampleFrom: 'schema' as const } : {}),
    };
  });
  const done = new Set<number>();
  for (const e of saved) {
    // One per status: the first is the one people keep at the top.
    if (done.has(e.status)) continue;
    done.add(e.status);
    const text = strip(e.body);
    const contentType = Object.entries(e.headers).find(([k]) => k.toLowerCase() === 'content-type')?.[1]?.split(';')[0].trim();
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      value = undefined;
    }
    summary.examples.push({ where: label, name: `${e.name} (${e.status})`, redacted: text !== e.body });
    const example = value === undefined ? text : JSON.stringify(value, null, 2);
    const existing = out.find((r) => r.status === String(e.status));
    if (existing) Object.assign(existing, { example, exampleFrom: 'saved' });
    else {
      const schema = value === undefined ? undefined : inferSchema(value);
      const type = schema && typeLabel({}, schema);
      out.push({ status: String(e.status), ...(contentType ? { contentType } : {}), ...(type && !isObjectLabel(type) ? { type } : {}), fields: schema ? fieldsOf({}, schema, 'response') : [], example, exampleFrom: 'saved', inferred: true });
    }
  }
  return out.sort((a, b) => statusOrder(a.status) - statusOrder(b.status));
};

/** A share link built from the published page, not from the saved request, so it can't carry more than the page shows. */
const openLink = async (r: DocsRequest): Promise<string> => {
  const row = (key: string, value: string, enabled = true): KeyValueItem => ({ id: 0, key, value, enabled });
  const v = (name: string) => `{{${name.replace(/[{}]/g, '')}}}`;
  const auth: ApiRequest['auth'] = !r.auth
    ? { type: 'none' }
    : r.auth.type === 'basic'
      ? { type: 'basic', basicUser: '{{username}}', basicPass: '{{password}}' }
      : r.auth.type === 'apiKey'
        ? { type: 'apiKey', apiKeyKey: r.auth.name, apiKeyValue: '{{apiKey}}', apiKeyAddTo: r.auth.in }
        : { type: 'bearer', token: '{{token}}' };
  const query = r.params.filter((p) => p.in === 'query');
  const request: ApiRequest = {
    ...createDefaultRequest(),
    ...(r.protocol ? { protocol: r.protocol } : {}),
    method: (r.method === 'WS' ? 'GET' : r.method) as ApiRequest['method'],
    url: `${r.base}${r.path.replace(/\{([^}]+)\}/g, '{{$1}}')}`,
    queryParams: query.map((p) => row(p.name, p.value ?? v(p.name), !!p.required || p.value !== undefined)),
    headers: r.params.filter((p) => p.in === 'header').map((p) => row(p.name, p.value ?? v(p.name), !!p.required || p.value !== undefined)),
    auth,
    body: r.body?.form
      ? /multipart/i.test(r.body.contentType)
        ? { type: 'form-data', formData: r.body.form.map((f) => row(f.name, f.file ? '' : f.value)) }
        : { type: 'x-www-form-urlencoded', urlEncoded: r.body.form.map((f) => row(f.name, f.value)) }
      : r.body?.example
        ? /json/i.test(r.body.contentType)
          ? { type: 'json', jsonBody: r.body.example }
          : { type: 'raw', rawBody: r.body.example, rawContentType: r.body.contentType }
        : { type: 'none' },
  };
  const { payload } = await encodeShareLink(request, r.name);
  return buildShareUrl(payload, SMARTREQ_APP_URL);
};

