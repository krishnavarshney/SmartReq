// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { createDefaultRequest } from '../../src/utils/collection';
import { checkContract } from '../../src/utils/contract';
import type { Workspace } from '../../src/types';
import { matchRoute, pathOfUrl, pickResponse, routesFromExamples, routesFromSpec, startMock } from './mock';

const demoSpec = JSON.parse(readFileSync(new URL('../../examples/smartreq-demo/collections/users/openapi.json', import.meta.url), 'utf8')).spec;

const ws = (): Workspace => ({
  id: 'w',
  name: 'Mock',
  globals: [],
  environments: [],
  activeEnvironmentId: null,
  flows: [],
  collections: [
    {
      id: 'c',
      type: 'collection',
      name: 'Users',
      children: [
        {
          id: 'me',
          type: 'request',
          name: 'Me',
          request: { ...createDefaultRequest(), url: '{{baseUrl}}/users/me' },
          responses: [],
          examples: [{ id: 'e0', name: 'Me', status: 200, headers: { 'content-type': 'application/json' }, body: '{"me":true}' }],
        },
        {
          id: 'get',
          type: 'request',
          name: 'Get user',
          request: { ...createDefaultRequest(), url: 'https://api.example.com/users/:id?verbose=1' },
          responses: [],
          examples: [
            { id: 'e1', name: 'Not found', status: 404, headers: { 'content-type': 'application/json' }, body: '{"error":"nf"}' },
            { id: 'e2', name: 'OK', status: 200, headers: { 'content-type': 'application/json' }, body: '{"id":1}' },
          ],
        },
        { id: 'nox', type: 'request', name: 'No examples', request: { ...createDefaultRequest(), url: '{{b}}/x' }, responses: [] },
        {
          id: 'ws',
          type: 'request',
          name: 'Socket',
          request: { ...createDefaultRequest(), protocol: 'ws', url: 'ws://x/live' },
          responses: [],
          examples: [{ id: 'e3', name: 'x', status: 200, headers: {}, body: '' }],
        },
      ],
    },
  ],
});

describe('mock routes', () => {
  it('extracts paths from saved URLs', () => {
    expect(pathOfUrl('{{baseUrl}}/users/:id?x=1')).toBe('/users/:id');
    expect(pathOfUrl('https://{{host}}/v1/users/{{id}}/')).toBe('/v1/users/{{id}}');
    expect(pathOfUrl('localhost:3000/a')).toBe('/a');
    expect(pathOfUrl('{{baseUrl}}')).toBe('/');
    expect(pathOfUrl('')).toBeNull();
  });

  it('builds routes from examples, 2xx first, skipping requests without examples and realtime ones', () => {
    const routes = routesFromExamples(ws());
    expect(routes.map((r) => `${r.method} ${r.path} ${r.responses.map((x) => x.status)}`)).toEqual(['GET /users/me 200', 'GET /users/{id} 200,404']);
  });

  it('prefers literal segments and the right method', () => {
    const routes = routesFromExamples(ws());
    expect(matchRoute(routes, 'GET', '/users/me')?.origin).toBe('Users / Me');
    expect(matchRoute(routes, 'GET', '/users/42')?.origin).toBe('Users / Get user');
    expect(matchRoute(routes, 'HEAD', '/users/42')?.origin).toBe('Users / Get user');
    expect(matchRoute(routes, 'POST', '/users/42')).toBeNull();
    expect(matchRoute(routes, 'GET', '/users/42/posts')).toBeNull();
  });

  it('picks responses by Prefer code/example or ?__example', () => {
    const route = matchRoute(routesFromExamples(ws()), 'GET', '/users/1')!;
    expect(pickResponse(route, undefined, null).name).toBe('OK');
    expect(pickResponse(route, 'code=404', null).name).toBe('Not found');
    expect(pickResponse(route, 'example="Not found"', null).status).toBe(404);
    expect(pickResponse(route, undefined, 'Not found').status).toBe(404);
    expect(pickResponse(route, 'code=418', null).name).toBe('OK');
  });

  it('generates spec responses that satisfy the spec they came from', () => {
    const routes = routesFromSpec(demoSpec, 'demo');
    expect(routes.map((r) => `${r.method} ${r.path}`)).toEqual(['GET /users/{id}', 'GET /fail']);
    for (const route of routes) {
      for (const res of route.responses) {
        const result = checkContract(demoSpec, route.method, `http://localhost:4010${route.path.replace('{id}', '1')}`, { status: res.status, headers: res.headers, body: res.body });
        expect(result.issues, `${route.path} ${res.status}`).toEqual([]);
      }
    }
  });

  it('serves over HTTP with CORS and a helpful 404', async () => {
    const server = await startMock([...routesFromExamples(ws()), ...routesFromSpec(demoSpec, 'demo')], { port: 0 });
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      const ok = await fetch(`${base}/users/5`);
      expect(ok.status).toBe(200);
      expect(await ok.json()).toEqual({ id: 1 });
      expect(ok.headers.get('access-control-allow-origin')).toBe('*');
      expect(ok.headers.get('x-smartreq-mock')).toBe('Users / Get user');
      expect((await fetch(`${base}/users/5`, { headers: { Prefer: 'code=404' } })).status).toBe(404);
      expect((await fetch(`${base}/fail`)).status).toBe(500);
      expect((await fetch(`${base}/users/5`, { method: 'OPTIONS' })).status).toBe(204);
      const missing = await fetch(`${base}/nope`);
      expect(missing.status).toBe(404);
      expect((await missing.json()).routes).toContain('GET /users/{id}');
    } finally {
      server.close();
    }
  });
});
