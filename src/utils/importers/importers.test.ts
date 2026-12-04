import { describe, expect, it } from 'vitest';
import yaml from 'js-yaml';
import { parseInsomnia } from './insomnia';
import { parseHar } from './har';
import { parseBrunoExport, parseBrunoFiles, parseBruBlocks } from './bruno';
import type { Folder, RequestItem, RequestNode } from '../../types';

const req = (n: RequestNode | undefined): RequestItem => {
  if (n?.type !== 'request') throw new Error(`expected a request, got ${n?.type}`);
  return n;
};
const folder = (n: RequestNode | undefined): Folder => {
  if (n?.type !== 'folder') throw new Error(`expected a folder, got ${n?.type}`);
  return n;
};

describe('Insomnia v4', () => {
  const doc = {
    _type: 'export',
    __export_format: 4,
    resources: [
      { _id: 'wrk', _type: 'workspace', name: 'Shop API' },
      { _id: 'env_base', _type: 'environment', parentId: 'wrk', name: 'Base', data: { baseUrl: 'https://api.shop.dev' } },
      { _id: 'env_prod', _type: 'environment', parentId: 'env_base', name: 'Production', data: { baseUrl: 'https://api.shop.com', auth: { token: 'x' } } },
      { _id: 'fld', _type: 'request_group', parentId: 'wrk', name: 'Orders', environment: { page: 2 }, authentication: { type: 'bearer', token: '{{ _.auth.token }}' } },
      {
        _id: 'r1',
        _type: 'request',
        parentId: 'fld',
        name: 'Create order',
        method: 'POST',
        url: '{{ _.baseUrl }}/orders?draft=true',
        headers: [{ name: 'X-Trace', value: '1' }, { name: 'X-Off', value: '2', disabled: true }],
        body: { mimeType: 'application/json', text: '{"sku":"A1"}' },
        authentication: {},
        metaSortKey: 2,
      },
      { _id: 'r2', _type: 'request', parentId: 'fld', name: 'Public ping', method: 'GET', url: '{{baseUrl}}/ping', authentication: { type: 'none' }, metaSortKey: 1 },
      { _id: 'ws1', _type: 'websocket_request', parentId: 'wrk', name: 'Live', url: 'wss://api.shop.dev/live' },
      { _id: 'g1', _type: 'grpc_request', parentId: 'wrk', name: 'gRPC' },
    ],
  };

  it('keeps folders, folder auth and variables, environments, and inherit', () => {
    const { collection, environments, warnings } = parseInsomnia(doc);
    expect(collection.name).toBe('Shop API');
    expect(collection.variables?.map((v) => [v.key, v.value])).toEqual([['baseUrl', 'https://api.shop.dev']]);
    expect(environments.map((e) => e.name)).toEqual(['Production']);
    expect(environments[0].variables.map((v) => v.key)).toEqual(['baseUrl', 'auth.token']);

    const orders = folder(collection.children[0]);
    expect(orders.auth).toEqual({ type: 'bearer', token: '{{auth.token}}' });
    expect(orders.variables?.[0]).toMatchObject({ key: 'page', value: '2' });
    // Sorted by metaSortKey.
    const [ping, create] = orders.children.map(req);
    expect(ping.request.auth).toEqual({ type: 'none' });
    expect(create.request).toMatchObject({ method: 'POST', url: '{{baseUrl}}/orders', auth: { type: 'inherit' }, body: { type: 'json', jsonBody: '{"sku":"A1"}' } });
    expect(create.request.queryParams.map((q) => [q.key, q.value])).toEqual([['draft', 'true']]);
    expect(create.request.headers.find((h) => h.key === 'X-Off')?.enabled).toBe(false);

    expect(req(collection.children[1]).request.protocol).toBe('ws');
    expect(warnings).toEqual(['1 gRPC request skipped']);
  });
});

describe('Insomnia v5 YAML', () => {
  const text = `type: collection.insomnia.rest/5.0
name: Billing
collection:
  - name: Invoices
    authentication:
      type: basic
      username: "{{ _.user }}"
      password: secret
    children:
      - url: "{{ _.base }}/invoices"
        name: List invoices
        method: GET
        parameters:
          - name: limit
            value: "10"
environments:
  name: Base
  data:
    base: https://billing.dev
  subEnvironments:
    - name: Staging
      data:
        base: https://staging.billing.dev
`;
  it('reads nested collections and environments', () => {
    const { collection, environments } = parseInsomnia(yaml.load(text));
    expect(collection.name).toBe('Billing');
    const invoices = folder(collection.children[0]);
    expect(invoices.auth).toEqual({ type: 'basic', basicUser: '{{user}}', basicPass: 'secret' });
    const list = req(invoices.children[0]);
    expect(list.request.url).toBe('{{base}}/invoices');
    expect(list.request.queryParams[0]).toMatchObject({ key: 'limit', value: '10' });
    expect(environments[0]).toMatchObject({ name: 'Staging' });
  });
});

describe('HAR', () => {
  const entry = (url: string, extra: Record<string, unknown> = {}, mime = 'application/json') => ({
    request: { method: 'GET', url, headers: [{ name: ':authority', value: 'x' }, { name: 'Authorization', value: 'Bearer t' }, { name: 'Cookie', value: 'sid=1' }, { name: 'Accept', value: '*/*' }] },
    response: { status: 200, statusText: 'OK', content: { mimeType: mime, text: '{"ok":true}' } },
    ...extra,
  });
  const har = {
    log: {
      entries: [
        entry('https://api.a.com/users?page=2', { _resourceType: 'fetch' }),
        entry('https://api.a.com/users?page=2', { _resourceType: 'fetch' }),
        entry('https://cdn.a.com/app.js', { _resourceType: 'script' }, 'text/javascript'),
        {
          request: { method: 'POST', url: 'https://auth.b.com/token', headers: [], postData: { mimeType: 'application/x-www-form-urlencoded', params: [{ name: 'grant_type', value: 'client_credentials' }] } },
          response: { status: 401, statusText: 'Unauthorized', content: { mimeType: 'application/json', text: '{"error":"no"}' } },
        },
      ],
    },
  };

  it('keeps API calls only, grouped by host, with examples and without browser headers', () => {
    const { collection, warnings } = parseHar(har, 'session.har');
    expect(collection.name).toBe('session.har');
    expect(collection.children.map((f) => f.name)).toEqual(['api.a.com', 'auth.b.com']);
    const users = req(folder(collection.children[0]).children[0]);
    expect(users.name).toBe('GET /users');
    expect(users.request.headers.map((h) => h.key)).toEqual(['Authorization', 'Accept']);
    expect(users.request.queryParams[0]).toMatchObject({ key: 'page', value: '2' });
    expect(users.examples?.[0]).toMatchObject({ status: 200, body: '{"ok":true}', headers: { 'content-type': 'application/json' } });
    const token = req(folder(collection.children[1]).children[0]);
    expect(token.request.body).toMatchObject({ type: 'x-www-form-urlencoded' });
    expect(token.request.body.urlEncoded?.[0]).toMatchObject({ key: 'grant_type', value: 'client_credentials' });
    expect(warnings).toEqual(['1 page assets (scripts, styles, images) left out', '1 repeated call merged']);
  });
});

const BRU_REQUEST = `meta {
  name: Get user
  type: http
  seq: 2
}

get {
  url: {{baseUrl}}/users/:id?verbose=1
  body: none
  auth: inherit
}

params:query {
  verbose: 1
  ~debug: true
}

params:path {
  id: 42
}

headers {
  Accept: application/json
}

tests {
  test("ok", () => expect(res.status).to.equal(200));
}
`;

const BRU_POST = `meta {
  name: Create user
  type: http
  seq: 1
}

post {
  url: {{baseUrl}}/users
  body: json
  auth: bearer
}

auth:bearer {
  token: {{token}}
}

body:json {
  {
    "name": "Ada"
  }
}
`;

describe('Bruno .bru files', () => {
  it('parses blocks with dedented bodies', () => {
    const b = parseBruBlocks(BRU_POST);
    expect(b['body:json']).toBe('{\n  "name": "Ada"\n}');
    expect(b['auth:bearer']).toBe('token: {{token}}');
  });

  it('imports a collection folder with folder settings and environments', () => {
    const { collection, environments, warnings } = parseBrunoFiles({
      'my-api/bruno.json': JSON.stringify({ version: '1', name: 'My API', type: 'collection' }),
      'my-api/collection.bru': 'auth {\n  mode: bearer\n}\n\nauth:bearer {\n  token: {{token}}\n}\n\nvars:pre-request {\n  baseUrl: https://my.api\n}\n',
      'my-api/users/folder.bru': 'meta {\n  name: Users\n}\n\nheaders {\n  X-Team: core\n}\n',
      'my-api/users/get-user.bru': BRU_REQUEST,
      'my-api/users/create-user.bru': BRU_POST,
      'my-api/environments/Local.bru': 'vars {\n  baseUrl: http://localhost:3000\n}\nvars:secret [\n  token\n]\n',
    });
    expect(collection.name).toBe('My API');
    expect(collection.auth).toEqual({ type: 'bearer', token: '{{token}}' });
    expect(collection.variables?.[0]).toMatchObject({ key: 'baseUrl', value: 'https://my.api' });
    const users = folder(collection.children[0]);
    expect(users.name).toBe('Users');
    const [create, get] = users.children.map(req); // ordered by seq
    expect(create.request).toMatchObject({ method: 'POST', body: { type: 'json', jsonBody: '{\n  "name": "Ada"\n}' }, auth: { type: 'bearer', token: '{{token}}' } });
    expect(get.request.url).toBe('{{baseUrl}}/users/:id');
    expect(get.request.auth).toEqual({ type: 'inherit' });
    expect(get.request.queryParams.map((q) => [q.key, q.enabled])).toEqual([['verbose', true], ['debug', false]]);
    expect(get.request.pathVariables?.[0]).toMatchObject({ key: 'id', value: '42' });
    expect(get.request.headers.map((h) => h.key)).toEqual(['X-Team', 'Accept']);
    expect(environments[0].name).toBe('Local');
    expect(environments[0].variables.map((v) => v.key)).toEqual(['baseUrl', 'token']);
    expect(warnings).toEqual([
      "scripts and tests in 1 request use Bruno's API and were left out",
      'collection and folder headers were copied into each request',
      '1 secret environment value is empty (Bruno keeps them out of the files)',
    ]);
  });
});

describe('Bruno JSON export', () => {
  it('converts items, auth modes and environments', () => {
    const { collection, environments } = parseBrunoExport({
      name: 'Exported',
      version: '1',
      items: [
        {
          type: 'graphql-request',
          name: 'Query',
          request: { url: 'https://g.dev/graphql', method: 'POST', headers: [], params: [], auth: { mode: 'apikey', apikey: { key: 'X-Key', value: 'k', placement: 'header' } }, body: { mode: 'graphql', graphql: { query: '{ me { id } }', variables: '' } } },
        },
      ],
      environments: [{ name: 'Dev', variables: [{ name: 'a', value: '1', enabled: true }] }],
      brunoConfig: {},
    });
    const q = req(collection.children[0]);
    expect(q.request.auth).toEqual({ type: 'apiKey', apiKeyKey: 'X-Key', apiKeyValue: 'k', apiKeyAddTo: 'header' });
    expect(q.request.body).toMatchObject({ type: 'graphql', graphqlQuery: '{ me { id } }' });
    expect(environments[0].variables[0]).toMatchObject({ key: 'a', value: '1' });
  });
});
