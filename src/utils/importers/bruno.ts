/**
 * Bruno collections: the JSON from "Export collection", or the collection folder
 * itself (bruno.json, collection.bru, folder.bru, *.bru requests and
 * environments/*.bru). Both are normalized into the export's shape first.
 *
 * Bruno scripts and tests use Bruno's own `bru`/`res` API, which SmartReq's
 * pm-style scripting can't run, so they are left out (and counted in warnings).
 * Collection and folder headers have no equivalent level here; they are copied
 * into each request below them.
 */
import type { AuthDetails, BodyDetails, Collection, Environment, KeyValueItem, RequestNode } from '../../types';
import { id, kv, method, request, requestItem, splitQuery, type ImportResult } from './common';

/* eslint-disable @typescript-eslint/no-explicit-any */

interface Pair {
  name: string;
  value: string;
  enabled: boolean;
  type?: string;
}
interface BrunoAuth {
  mode?: string;
  bearer?: { token?: string };
  basic?: { username?: string; password?: string };
  apikey?: { key?: string; value?: string; placement?: string };
}
interface BrunoRequest {
  url?: string;
  method?: string;
  headers?: Pair[];
  params?: Pair[];
  auth?: BrunoAuth;
  body?: { mode?: string; json?: string; text?: string; xml?: string; formUrlEncoded?: Pair[]; multipartForm?: Pair[]; graphql?: { query?: string; variables?: string } };
  script?: { req?: string; res?: string };
  tests?: string;
  vars?: { req?: Pair[] };
}
interface BrunoItem {
  type: string;
  name: string;
  seq?: number;
  items?: BrunoItem[];
  request?: BrunoRequest;
  root?: { request?: BrunoRequest };
}
interface BrunoCollection {
  name: string;
  items: BrunoItem[];
  environments?: { name: string; variables: (Pair & { secret?: boolean })[] }[];
  root?: { request?: BrunoRequest };
}

/* ------------------------------------------------------------------ */
/* .bru text format                                                    */
/* ------------------------------------------------------------------ */

/** Split a .bru file into `name { ... }` blocks (bodies dedented by two spaces). */
export const parseBruBlocks = (text: string): Record<string, string> => {
  const blocks: Record<string, string> = {};
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  for (let i = 0; i < lines.length; i++) {
    const open = lines[i].match(/^([\w:.-]+)\s*([{[])\s*$/);
    if (!open) continue;
    const close = open[2] === '{' ? '}' : ']';
    const body: string[] = [];
    for (i++; i < lines.length && lines[i] !== close; i++) body.push(lines[i].startsWith('  ') ? lines[i].slice(2) : lines[i]);
    blocks[open[1]] = body.join('\n');
  }
  return blocks;
};

/** `key: value` lines; `~key` means disabled. */
const dict = (block: string | undefined): Pair[] =>
  (block ?? '')
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l && l.includes(':'))
    .map((l) => {
      const i = l.indexOf(':');
      const raw = l.slice(0, i).trim();
      return { name: raw.replace(/^~/, ''), value: l.slice(i + 1).trim(), enabled: !raw.startsWith('~') };
    });

const one = (block: string | undefined, key: string) => dict(block).find((p) => p.name === key)?.value;

const bruAuth = (b: Record<string, string>, mode: string | undefined): BrunoAuth | undefined =>
  mode
    ? {
        mode,
        bearer: { token: one(b['auth:bearer'], 'token') },
        basic: { username: one(b['auth:basic'], 'username'), password: one(b['auth:basic'], 'password') },
        apikey: { key: one(b['auth:apikey'], 'key'), value: one(b['auth:apikey'], 'value'), placement: one(b['auth:apikey'], 'placement') },
      }
    : undefined;

const VERBS = ['get', 'post', 'put', 'patch', 'delete', 'head', 'options'];

/** One request .bru file. Returns null for files that aren't requests. */
export const bruToItem = (text: string, fallbackName: string): BrunoItem | null => {
  const b = parseBruBlocks(text);
  const verb = VERBS.find((v) => v in b);
  if (!verb) return null;
  const http = b[verb];
  const meta = b.meta;
  const bodyMode = one(http, 'body') ?? 'none';
  return {
    type: one(meta, 'type') === 'graphql' ? 'graphql-request' : 'http-request',
    name: one(meta, 'name') ?? fallbackName,
    seq: Number(one(meta, 'seq')) || undefined,
    request: {
      url: one(http, 'url') ?? '',
      method: verb,
      headers: dict(b.headers),
      params: [...dict(b['params:query']).map((p) => ({ ...p, type: 'query' })), ...dict(b['params:path']).map((p) => ({ ...p, type: 'path' }))],
      auth: bruAuth(b, one(http, 'auth') ?? 'none'),
      body: {
        mode: bodyMode === 'form-urlencoded' ? 'formUrlEncoded' : bodyMode === 'multipart-form' ? 'multipartForm' : bodyMode,
        json: b['body:json'],
        text: b['body:text'],
        xml: b['body:xml'],
        formUrlEncoded: dict(b['body:form-urlencoded']),
        multipartForm: dict(b['body:multipart-form']),
        graphql: { query: b['body:graphql'], variables: b['body:graphql:vars'] },
      },
      script: { req: b['script:pre-request'], res: b['script:post-response'] },
      tests: b.tests,
    },
  };
};

/** Folder/collection settings (folder.bru, collection.bru). */
const bruRoot = (text: string | undefined) => {
  if (!text) return undefined;
  const b = parseBruBlocks(text);
  return { name: one(b.meta, 'name'), request: { headers: dict(b.headers), auth: bruAuth(b, one(b.auth, 'mode')), vars: { req: dict(b['vars:pre-request']) } } };
};

/** A collection folder as `relative path -> text` (paths may start with the folder's own name). */
export const bruFilesToCollection = (files: Record<string, string>): BrunoCollection => {
  const paths = Object.keys(files).map((p) => p.replace(/\\/g, '/'));
  // Drop a shared top directory (picking a folder gives "my-api/users/get.bru").
  const firsts = new Set(paths.map((p) => p.split('/')[0]));
  const strip = firsts.size === 1 && paths.every((p) => p.includes('/')) ? `${[...firsts][0]}/` : '';
  const rel: Record<string, string> = {};
  Object.entries(files).forEach(([p, t]) => (rel[p.replace(/\\/g, '/').slice(strip.length)] = t));

  let config: any = {};
  try {
    config = rel['bruno.json'] ? JSON.parse(rel['bruno.json']) : {};
  } catch {
    config = {};
  }
  const root = bruRoot(rel['collection.bru']);

  const folderItems = (dir: string): BrunoItem[] => {
    const prefix = dir ? `${dir}/` : '';
    const items: BrunoItem[] = [];
    const subdirs = new Set<string>();
    for (const p of Object.keys(rel)) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      if (rest.includes('/')) {
        const sub = rest.split('/')[0];
        if (!(dir === '' && sub === 'environments') && sub !== 'node_modules' && !sub.startsWith('.')) subdirs.add(sub);
      } else if (rest.endsWith('.bru') && rest !== 'folder.bru' && rest !== 'collection.bru') {
        const item = bruToItem(rel[p], rest.replace(/\.bru$/, ''));
        if (item) items.push(item);
      }
    }
    for (const sub of subdirs) {
      const path = `${prefix}${sub}`;
      const settings = bruRoot(rel[`${path}/folder.bru`]);
      const children = folderItems(path);
      if (children.length || settings) items.push({ type: 'folder', name: settings?.name ?? sub, items: children, root: settings && { request: settings.request } });
    }
    return items.sort((a, b) => (a.type === 'folder' ? 1 : 0) - (b.type === 'folder' ? 1 : 0) || (a.seq ?? 0) - (b.seq ?? 0));
  };

  const environments = Object.keys(rel)
    .filter((p) => /^environments\/[^/]+\.bru$/.test(p))
    .map((p) => {
      const b = parseBruBlocks(rel[p]);
      const secret = (b['vars:secret'] ?? '')
        .split(/[\n,]/)
        .map((s) => s.trim().replace(/^~/, ''))
        .filter(Boolean)
        .map((name) => ({ name, value: '', enabled: true, secret: true }));
      return { name: p.slice('environments/'.length, -'.bru'.length), variables: [...dict(b.vars), ...secret] };
    });

  return { name: config.name || strip.replace(/\/$/, '') || 'Bruno collection', items: folderItems(''), environments, root: root && { request: root.request } };
};

/* ------------------------------------------------------------------ */
/* Conversion                                                          */
/* ------------------------------------------------------------------ */

const pairsToKv = (list: Pair[] | undefined): KeyValueItem[] => (list ?? []).filter((p) => p?.name).map((p) => kv(p.name, p.value, p.enabled !== false));

const toAuth = (a: BrunoAuth | undefined): AuthDetails | undefined => {
  switch (a?.mode) {
    case 'inherit':
      return { type: 'inherit' };
    case 'none':
      return { type: 'none' };
    case 'bearer':
      return { type: 'bearer', token: a.bearer?.token ?? '' };
    case 'basic':
      return { type: 'basic', basicUser: a.basic?.username ?? '', basicPass: a.basic?.password ?? '' };
    case 'apikey':
      return { type: 'apiKey', apiKeyKey: a.apikey?.key ?? '', apiKeyValue: a.apikey?.value ?? '', apiKeyAddTo: a.apikey?.placement === 'queryparams' ? 'query' : 'header' };
    default:
      return undefined;
  }
};

const toBody = (b: BrunoRequest['body']): BodyDetails => {
  switch (b?.mode) {
    case 'json':
      return b.json ? { type: 'json', jsonBody: b.json } : { type: 'none' };
    case 'text':
      return { type: 'raw', rawBody: b.text ?? '', rawContentType: 'text/plain' };
    case 'xml':
      return { type: 'raw', rawBody: b.xml ?? '', rawContentType: 'application/xml' };
    case 'formUrlEncoded':
      return { type: 'x-www-form-urlencoded', urlEncoded: pairsToKv(b.formUrlEncoded) };
    case 'multipartForm':
      return { type: 'form-data', formData: pairsToKv((b.multipartForm ?? []).filter((p) => p.type !== 'file')) };
    case 'graphql':
      return { type: 'graphql', graphqlQuery: b.graphql?.query ?? '', graphqlVariables: b.graphql?.variables ?? '' };
    default:
      return { type: 'none' };
  }
};

const convert = (c: BrunoCollection): ImportResult => {
  let scripts = 0;
  let copiedHeaders = false;
  const walk = (items: BrunoItem[], inheritedHeaders: KeyValueItem[]): RequestNode[] =>
    (items ?? []).flatMap((it): RequestNode[] => {
      if (it.type === 'folder') {
        const r = it.root?.request;
        const headers = [...inheritedHeaders, ...pairsToKv(r?.headers)];
        const variables = pairsToKv(r?.vars?.req);
        const auth = toAuth(r?.auth);
        return [
          {
            id: id(),
            type: 'folder',
            name: it.name || 'Folder',
            children: walk(it.items ?? [], headers),
            ...(variables.length ? { variables } : {}),
            ...(auth && auth.type !== 'inherit' ? { auth } : {}),
          },
        ];
      }
      if (it.type !== 'http-request' && it.type !== 'graphql-request') return [];
      const r = it.request ?? {};
      if (r.script?.req?.trim() || r.script?.res?.trim() || r.tests?.trim()) scripts++;
      if (inheritedHeaders.length) copiedHeaders = true;
      const { url, query } = splitQuery(r.url ?? '');
      const params = r.params ?? [];
      const queryParams = params.some((p) => p.type === 'query' || !p.type) ? pairsToKv(params.filter((p) => p.type !== 'path')) : query;
      const pathVariables = pairsToKv(params.filter((p) => p.type === 'path'));
      const body = it.type === 'graphql-request' ? { ...toBody({ ...r.body, mode: 'graphql' }) } : toBody(r.body);
      const req = request({
        method: method(r.method),
        url,
        queryParams,
        headers: [...inheritedHeaders.map((h) => ({ ...h })), ...pairsToKv(r.headers)],
        auth: toAuth(r.auth) ?? { type: 'inherit' },
        body,
        ...(pathVariables.length ? { pathVariables } : {}),
      });
      return [requestItem(it.name, req)];
    });

  const rootReq = c.root?.request;
  const rootAuth = toAuth(rootReq?.auth);
  const variables = pairsToKv(rootReq?.vars?.req);
  const collection: Collection = {
    id: id(),
    type: 'collection',
    name: c.name || 'Bruno collection',
    children: walk(c.items ?? [], pairsToKv(rootReq?.headers)),
    ...(rootAuth && rootAuth.type !== 'inherit' && rootAuth.type !== 'none' ? { auth: rootAuth } : {}),
    ...(variables.length ? { variables } : {}),
  };
  const environments: Environment[] = (c.environments ?? []).map((e) => ({ id: id(), name: e.name || 'Environment', variables: pairsToKv(e.variables) }));
  const warnings: string[] = [];
  if (scripts) warnings.push(`scripts and tests in ${scripts} request${scripts === 1 ? '' : 's'} use Bruno's API and were left out`);
  if (copiedHeaders) warnings.push('collection and folder headers were copied into each request');
  const secrets = (c.environments ?? []).flatMap((e) => e.variables.filter((v) => v.secret)).length;
  if (secrets) warnings.push(`${secrets} secret environment value${secrets === 1 ? ' is' : 's are'} empty (Bruno keeps them out of the files)`);
  return { collection, environments, warnings };
};

export const isBrunoExport = (doc: any) => !!doc && typeof doc === 'object' && Array.isArray(doc.items) && typeof doc.version === 'string' && ('brunoConfig' in doc || 'environments' in doc || 'root' in doc);

export const parseBrunoExport = (doc: any): ImportResult => {
  if (!isBrunoExport(doc)) throw new Error('This is not a Bruno collection export.');
  return convert(doc as BrunoCollection);
};

export const parseBrunoFiles = (files: Record<string, string>): ImportResult => {
  const collection = bruFilesToCollection(files);
  if (!collection.items.length) throw new Error('No Bruno requests (.bru files) found.');
  return convert(collection);
};
