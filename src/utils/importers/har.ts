/**
 * HAR (HTTP Archive) files, as saved from browser dev tools or proxies. Only API
 * calls are kept (fetch/XHR, or JSON/text/XML responses), grouped into a folder
 * per host, with headers the browser controls removed. Each recorded response
 * is kept as a saved example.
 */
import type { Folder, RequestItem, ResponseExample } from '../../types';
import { bodyFrom, id, kv, method, request, requestItem, splitQuery, type ImportResult } from './common';

/* eslint-disable @typescript-eslint/no-explicit-any */

/** Headers a page can't set, or that only describe this one recording. */
const DROP_HEADER = /^(:|host$|connection$|content-length$|accept-encoding$|cookie$|origin$|referer$|user-agent$|sec-|priority$|pragma$|cache-control$|if-none-match$|if-modified-since$|te$|upgrade-insecure-requests$|dnt$)/i;
const API_MIME = /json|xml|text\/plain|graphql|event-stream|x-www-form-urlencoded/i;
const STATIC = /\.(js|mjs|css|png|jpe?g|gif|svg|webp|ico|woff2?|ttf|map)(\?|$)/i;

const isApiCall = (e: any) => {
  const type = e._resourceType ?? e._resourcetype;
  if (type) return type === 'xhr' || type === 'fetch' || type === 'eventsource' || type === 'websocket';
  if (STATIC.test(e.request?.url ?? '')) return false;
  const mime = e.response?.content?.mimeType ?? '';
  return method(e.request?.method) !== 'GET' || API_MIME.test(mime);
};

export const isHar = (doc: any) => !!doc && typeof doc === 'object' && !!doc.log && Array.isArray(doc.log.entries);

export const parseHar = (doc: any, name = 'HAR import'): ImportResult => {
  if (!isHar(doc)) throw new Error('This is not a HAR file.');
  const entries: any[] = doc.log.entries;
  const api = entries.filter(isApiCall);
  const warnings: string[] = [];
  if (api.length < entries.length) warnings.push(`${entries.length - api.length} page assets (scripts, styles, images) left out`);

  const byHost = new Map<string, RequestItem[]>();
  const seen = new Set<string>();
  let duplicates = 0;
  for (const e of api) {
    const r = e.request ?? {};
    let parsed: URL;
    try {
      parsed = new URL(r.url);
    } catch {
      continue;
    }
    const postData = r.postData ?? {};
    const body = bodyFrom(postData.mimeType, postData.text, Array.isArray(postData.params) ? postData.params.filter((p: any) => !p.fileName).map((p: any) => kv(p.name, p.value)) : undefined);
    const key = `${method(r.method)} ${r.url} ${postData.text ?? ''}`;
    if (seen.has(key)) {
      duplicates++;
      continue;
    }
    seen.add(key);
    const { url, query } = splitQuery(r.url);
    const headers = (r.headers ?? []).filter((h: any) => h?.name && !DROP_HEADER.test(h.name)).map((h: any) => kv(h.name, h.value));
    const req = request({ method: method(r.method), url, queryParams: query, headers, auth: { type: 'none' }, body, ...(parsed.protocol.startsWith('ws') ? { protocol: 'ws' as const } : {}) });
    const res = e.response;
    const text = res?.content?.encoding === 'base64' ? '' : (res?.content?.text ?? '');
    const example: ResponseExample[] | undefined =
      res && res.status > 0
        ? [
            {
              id: id(),
              name: `${res.status} ${res.statusText || ''}`.trim(),
              status: res.status,
              headers: (res.content?.mimeType ? { 'content-type': String(res.content.mimeType) } : {}) as Record<string, string>,
              body: text,
            },
          ]
        : undefined;
    const item = requestItem(`${req.method} ${parsed.pathname}`, req, example ? { examples: example } : {});
    const list = byHost.get(parsed.host) ?? [];
    list.push(item);
    byHost.set(parsed.host, list);
  }
  if (duplicates) warnings.push(`${duplicates} repeated call${duplicates === 1 ? '' : 's'} merged`);

  const hosts = [...byHost.entries()];
  const children =
    hosts.length === 1 ? hosts[0][1] : hosts.map(([host, items]): Folder => ({ id: id(), type: 'folder', name: host, children: items }));
  return { collection: { id: id(), type: 'collection', name, children }, environments: [], warnings };
};
