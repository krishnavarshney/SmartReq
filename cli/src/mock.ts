/**
 * `smartreq mock`: serve a workspace's saved examples, and responses described by its
 * OpenAPI specs, as a local HTTP API. Useful for front-end work before the API exists,
 * for tests that need a stable backend, and for demos.
 *
 * Route order: literal path segments beat parameters, saved examples beat spec-generated
 * responses. A request picks a response with `Prefer: code=404` or `Prefer: example=<name>`
 * (the Prism convention), or `?__example=<name>`; otherwise the first 2xx response.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { RequestNode, Workspace } from '../../src/types';
import { exampleFromSchema } from '../../src/utils/openapi';
import { deref } from '../../src/utils/contract';

/* eslint-disable @typescript-eslint/no-explicit-any */

export interface MockResponse {
  name: string;
  status: number;
  headers: Record<string, string>;
  body: string;
}

export interface Route {
  method: string;
  /** Display form, e.g. /users/{id}. */
  path: string;
  /** null = parameter segment. */
  segments: (string | null)[];
  responses: MockResponse[];
  /** Where the route came from, for logs and the 404 listing. */
  origin: string;
}

const METHODS = ['get', 'put', 'post', 'delete', 'options', 'head', 'patch', 'trace'];

/** The path part of a saved request URL: `{{baseUrl}}/users/:id?x=1` -> segments ['users', null]. */
export const pathOfUrl = (url: string): string | null => {
  let rest = url.trim().replace(/[?#].*$/, '');
  if (!rest) return null;
  if (/^\{\{[^}]+\}\}/.test(rest)) rest = rest.replace(/^\{\{[^}]+\}\}/, '');
  else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(rest)) rest = rest.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '');
  else if (!rest.startsWith('/')) rest = rest.includes('/') ? rest.slice(rest.indexOf('/')) : '/';
  if (!rest.startsWith('/')) rest = `/${rest}`;
  return rest.replace(/\/+$/, '') || '/';
};

const toSegments = (path: string): (string | null)[] =>
  path
    .split('/')
    .filter(Boolean)
    .map((seg) => (/\{\{[^}]+\}\}|^:\w|^\{[^}]+\}$/.test(seg) ? null : decodeURIComponent(seg)));

const displayPath = (segments: (string | null)[], original: string) => {
  const names = original.split('/').filter(Boolean);
  return '/' + segments.map((s, i) => (s === null ? `{${(names[i] ?? '').replace(/^:|[{}]/g, '') || 'param'}}` : s)).join('/');
};

const firstOk = (rs: MockResponse[]) => [...rs].sort((a, b) => Number(!(a.status >= 200 && a.status < 300)) - Number(!(b.status >= 200 && b.status < 300)));

/** Routes from requests that have saved examples. */
export const routesFromExamples = (ws: Workspace): Route[] => {
  const routes: Route[] = [];
  const walk = (nodes: RequestNode[], trail: string[]) => {
    for (const n of nodes) {
      if (n.type === 'folder') walk(n.children, [...trail, n.name]);
      else if (n.examples?.length && (!n.request.protocol || n.request.protocol === 'http')) {
        const path = pathOfUrl(n.request.url);
        if (!path) continue;
        const segments = toSegments(path);
        routes.push({
          method: n.request.method,
          path: displayPath(segments, path),
          segments,
          responses: firstOk(n.examples.map((e) => ({ name: e.name, status: e.status, headers: e.headers, body: e.body }))),
          origin: [...trail, n.name].join(' / '),
        });
      }
    }
  };
  ws.collections.forEach((c) => walk(c.children, [c.name]));
  return routes;
};

/** Routes for every operation in an OpenAPI 3 / Swagger 2 document, with example or schema-generated bodies. */
export const routesFromSpec = (spec: any, label: string): Route[] => {
  const routes: Route[] = [];
  let base = '';
  if (Array.isArray(spec.servers) && typeof spec.servers[0]?.url === 'string') {
    try {
      base = new URL(spec.servers[0].url.replace(/\{[^}]+\}/g, 'x'), 'http://placeholder').pathname.replace(/\/+$/, '');
    } catch {
      /* ignore */
    }
  } else if (typeof spec.basePath === 'string') base = spec.basePath.replace(/\/+$/, '');

  for (const [template, rawItem] of Object.entries<any>(spec.paths ?? {})) {
    const item = deref(spec, rawItem) ?? {};
    for (const method of Object.keys(item).filter((m) => METHODS.includes(m))) {
      const op = item[method];
      const responses: MockResponse[] = [];
      for (const [code, rawRes] of Object.entries<any>(op?.responses ?? {})) {
        const res = deref(spec, rawRes) ?? {};
        const status = /^\d{3}$/.test(code) ? Number(code) : /^\dXX$/i.test(code) ? Number(code[0]) * 100 : 200;
        let contentType = 'application/json';
        let body: unknown;
        if (res.content) {
          const types = Object.keys(res.content);
          contentType = types.find((t) => /json/i.test(t)) ?? types[0] ?? contentType;
          const media = res.content[contentType] ?? {};
          const named = media.examples && Object.values<any>(media.examples)[0];
          body = media.example ?? (named ? deref(spec, named)?.value : undefined) ?? (media.schema ? exampleFromSchema(spec, media.schema) : undefined);
        } else if (res.schema) body = res.examples?.['application/json'] ?? exampleFromSchema(spec, res.schema);
        const text = body === undefined ? '' : typeof body === 'string' && !/json/i.test(contentType) ? body : JSON.stringify(body, null, 2);
        responses.push({ name: code === 'default' ? 'default' : code, status, headers: text ? { 'content-type': contentType } : {}, body: text });
      }
      if (!responses.length) responses.push({ name: '200', status: 200, headers: {}, body: '' });
      const segments = toSegments(`${base}${template}`);
      routes.push({ method: method.toUpperCase(), path: displayPath(segments, `${base}${template}`), segments, responses: firstOk(responses), origin: `${label} ${method.toUpperCase()} ${template}` });
    }
  }
  return routes;
};

/** Best route for a request: exact method, then the fewest parameter segments. */
export const matchRoute = (routes: Route[], method: string, pathname: string): Route | null => {
  const parts = pathname.split('/').filter(Boolean).map((p) => {
    try {
      return decodeURIComponent(p);
    } catch {
      return p;
    }
  });
  const candidates = routes.filter((r) => r.segments.length === parts.length && r.segments.every((s, i) => s === null || s === parts[i]));
  const m = method.toUpperCase();
  const byMethod = candidates.filter((r) => r.method === m || (m === 'HEAD' && r.method === 'GET'));
  // Earlier routes win ties, so examples (listed first) beat spec responses.
  return byMethod.sort((a, b) => a.segments.filter((s) => s === null).length - b.segments.filter((s) => s === null).length)[0] ?? null;
};

/** Which response to send: Prefer: code=… / example=…, ?__example=…, else the first (2xx) one. */
export const pickResponse = (route: Route, prefer: string | undefined, exampleParam: string | null): MockResponse => {
  const wanted = prefer?.match(/(?:^|[;,\s])(code|example)=("?)([^";,]+)\2/i);
  if (wanted) {
    const value = wanted[3].trim();
    const hit = wanted[1].toLowerCase() === 'code' ? route.responses.find((r) => String(r.status) === value) : route.responses.find((r) => r.name === value);
    if (hit) return hit;
  }
  if (exampleParam) {
    const hit = route.responses.find((r) => r.name === exampleParam || String(r.status) === exampleParam);
    if (hit) return hit;
  }
  return route.responses[0];
};

export interface MockOptions {
  port: number;
  host?: string;
  delayMs?: number;
  log?: (line: string) => void;
}

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-headers': '*',
  'access-control-allow-methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS,HEAD',
  'access-control-expose-headers': '*',
  'timing-allow-origin': '*',
};

export const startMock = (routes: Route[], opts: MockOptions): Promise<Server> => {
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? '/', 'http://mock');
    const started = Date.now();
    // Drain the body so keep-alive connections stay healthy.
    for await (const _ of req) void _;
    if (req.method === 'OPTIONS' && !matchRoute(routes, 'OPTIONS', url.pathname)) {
      res.writeHead(204, CORS);
      return res.end();
    }
    const route = matchRoute(routes, req.method ?? 'GET', url.pathname);
    if (!route) {
      const sameMethod = routes.filter((r) => r.method === req.method).map((r) => `${r.method} ${r.path}`);
      res.writeHead(404, { ...CORS, 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: `No mock for ${req.method} ${url.pathname}`, routes: (sameMethod.length ? sameMethod : routes.map((r) => `${r.method} ${r.path}`)).slice(0, 50) }, null, 2));
      opts.log?.(`${req.method} ${url.pathname} → 404 (no route)`);
      return;
    }
    const chosen = pickResponse(route, req.headers.prefer as string | undefined, url.searchParams.get('__example'));
    if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
    res.writeHead(chosen.status, { ...CORS, ...chosen.headers, 'x-smartreq-mock': route.origin });
    res.end(req.method === 'HEAD' ? undefined : chosen.body);
    opts.log?.(`${req.method} ${url.pathname} → ${chosen.status} ${chosen.name !== String(chosen.status) ? `“${chosen.name}” ` : ''}from ${route.origin} (${Date.now() - started}ms)`);
  };
  const server = createServer((req, res) => {
    handle(req, res).catch((e) => {
      res.writeHead(500, { 'content-type': 'text/plain' });
      res.end(String(e));
    });
  });
  return new Promise((resolveStart, reject) => {
    server.once('error', reject);
    server.listen(opts.port, opts.host ?? '127.0.0.1', () => resolveStart(server));
  });
};
