/**
 * Insomnia exports: the classic v4 format (`_type: export`, a flat `resources`
 * list linked by parentId, JSON or YAML) and the v5 YAML collection format
 * (`type: collection.insomnia.rest/5.0`, nested `collection` items).
 */
import type { AuthDetails, Collection, Environment, Folder, KeyValueItem, RequestNode } from '../../types';
import { authOf, bodyFrom, id, kv, method, request, requestItem, splitQuery, varsFromObject, type ImportResult } from './common';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Insomnia templates: `{{ _.baseUrl }}` and `{{ baseUrl }}` become `{{baseUrl}}`. */
const tpl = (s: unknown): string => (typeof s === 'string' ? s.replace(/\{\{\s*(?:_\.)?([\w.-]+)\s*\}\}/g, '{{$1}}') : s == null ? '' : String(s));

const pairs = (list: any[] | undefined): KeyValueItem[] =>
  (Array.isArray(list) ? list : []).filter((p) => p && typeof p.name === 'string' && p.name).map((p) => kv(tpl(p.name), tpl(p.value), !p.disabled));

const insomniaAuth = (a: any): AuthDetails | undefined => {
  if (!a || typeof a !== 'object' || !a.type) return undefined;
  if (a.disabled) return { type: 'none' };
  const base = authOf({
    type: a.type === 'apikey' ? 'apikey' : a.type,
    token: tpl(a.token),
    username: tpl(a.username),
    password: tpl(a.password),
    key: tpl(a.key),
    value: tpl(a.value),
    in: a.addTo === 'queryParams' ? 'query' : 'header',
  });
  if (base) return base;
  if (a.type === 'oauth2') return { type: 'oauth2', oauth2: { grantType: 'client_credentials', accessToken: tpl(a.accessToken), accessTokenUrl: tpl(a.accessTokenUrl), clientId: tpl(a.clientId), clientSecret: tpl(a.clientSecret), scope: tpl(a.scope) } };
  return undefined;
};

const toRequest = (r: any, warnings: string[]) => {
  const { url, query } = splitQuery(tpl(r.url));
  const params = pairs(r.parameters ?? r.parameters);
  const b = r.body ?? {};
  const formParams = Array.isArray(b.params) ? b.params.filter((p: any) => p?.type !== 'file') : undefined;
  if (Array.isArray(b.params) && formParams.length < b.params.length) warnings.push(`${r.name}: file fields were skipped`);
  const req = request({
    method: method(r.method),
    url,
    queryParams: [...query, ...params],
    headers: pairs(r.headers),
    auth: insomniaAuth(r.authentication) ?? { type: 'inherit' },
    body: bodyFrom(b.mimeType, tpl(b.text), formParams ? pairs(formParams) : undefined),
    ...(r._type === 'websocket_request' || r.type === 'websocket' ? { protocol: 'ws' as const } : {}),
  });
  return requestItem(r.name, req);
};

const fromV4 = (doc: any): ImportResult => {
  const resources: any[] = doc.resources ?? [];
  const warnings: string[] = [];
  const workspace = resources.find((r) => r._type === 'workspace');
  const byParent = new Map<string, any[]>();
  for (const r of resources) {
    const list = byParent.get(r.parentId) ?? [];
    list.push(r);
    byParent.set(r.parentId, list);
  }
  const sortKey = (r: any) => (typeof r.metaSortKey === 'number' ? r.metaSortKey : 0);
  let skipped = 0;
  const children = (parentId: string): RequestNode[] =>
    (byParent.get(parentId) ?? [])
      .filter((r) => {
        if (r._type === 'request' || r._type === 'request_group' || r._type === 'websocket_request') return true;
        if (r._type === 'grpc_request') skipped++;
        return false;
      })
      .sort((a, b) => sortKey(a) - sortKey(b))
      .map((r): RequestNode => {
        if (r._type !== 'request_group') return toRequest(r, warnings);
        const variables = varsFromObject(r.environment).map((v) => ({ ...v, value: tpl(v.value) }));
        const auth = insomniaAuth(r.authentication);
        const folder: Folder = { id: id(), type: 'folder', name: r.name || 'Folder', children: children(r._id), ...(variables.length ? { variables } : {}), ...(auth ? { auth } : {}) };
        return folder;
      });

  const rootId = workspace?._id ?? resources.find((r) => r._type === 'request_group' || r._type === 'request')?.parentId;
  const baseEnv = resources.find((r) => r._type === 'environment' && r.parentId === rootId);
  const subEnvs = baseEnv ? resources.filter((r) => r._type === 'environment' && r.parentId === baseEnv._id) : [];
  const environments: Environment[] = subEnvs.map((e) => ({ id: id(), name: e.name || 'Environment', variables: varsFromObject(e.data).map((v) => ({ ...v, value: tpl(v.value) })) }));
  const variables = baseEnv ? varsFromObject(baseEnv.data).map((v) => ({ ...v, value: tpl(v.value) })) : [];
  const tree = rootId ? children(rootId) : [];
  if (skipped) warnings.push(`${skipped} gRPC request${skipped === 1 ? '' : 's'} skipped`);
  const collection: Collection = {
    id: id(),
    type: 'collection',
    name: workspace?.name || 'Insomnia import',
    children: tree,
    ...(variables.length ? { variables } : {}),
  };
  return { collection, environments, warnings };
};

const fromV5 = (doc: any): ImportResult => {
  const warnings: string[] = [];
  let skipped = 0;
  const walk = (items: any[]): RequestNode[] =>
    (Array.isArray(items) ? items : []).flatMap((it): RequestNode[] => {
      if (Array.isArray(it.children)) {
        const variables = varsFromObject(it.environment).map((v) => ({ ...v, value: tpl(v.value) }));
        const auth = insomniaAuth(it.authentication);
        return [{ id: id(), type: 'folder', name: it.name || 'Folder', children: walk(it.children), ...(variables.length ? { variables } : {}), ...(auth ? { auth } : {}) }];
      }
      if (typeof it.url !== 'string') return [];
      if (it.protoMethodName || it.protoFileId) {
        skipped++;
        return [];
      }
      return [toRequest(it, warnings)];
    });
  const env = doc.environments ?? {};
  const variables = varsFromObject(env.data).map((v) => ({ ...v, value: tpl(v.value) }));
  const environments: Environment[] = (env.subEnvironments ?? []).map((e: any) => ({
    id: id(),
    name: e.name || 'Environment',
    variables: varsFromObject(e.data).map((v) => ({ ...v, value: tpl(v.value) })),
  }));
  const tree = walk(doc.collection);
  if (skipped) warnings.push(`${skipped} gRPC request${skipped === 1 ? '' : 's'} skipped`);
  return {
    collection: { id: id(), type: 'collection', name: doc.name || 'Insomnia import', children: tree, ...(variables.length ? { variables } : {}) },
    environments,
    warnings,
  };
};

export const isInsomnia = (doc: any) => !!doc && typeof doc === 'object' && ((doc._type === 'export' && Array.isArray(doc.resources)) || (typeof doc.type === 'string' && doc.type.startsWith('collection.insomnia.rest/')));

export const parseInsomnia = (doc: any): ImportResult => {
  if (!isInsomnia(doc)) throw new Error('This is not an Insomnia export.');
  return doc._type === 'export' ? fromV4(doc) : fromV5(doc);
};
