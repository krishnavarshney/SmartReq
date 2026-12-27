// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runFlow } from '../../../src/engine/run';
import { createGuard } from '../../../src/engine/guard';
import { workspaceToFiles } from '../../../src/storage/fileFormat';
import type { ApiRequest, Flow, RequestItem, Workspace } from '../../../src/types';
import { createDefaultRequest } from '../../../src/utils/collection';
import { exampleFromSchema } from '../../../src/utils/openapi';
import { openWorkspace } from '../context';
import { makeContractCheck } from '../contract';
import { loadWorkspace, resolveVariables, parseVarOverrides } from '../load';
import { createTools } from './tools';
import type { McpOptions } from './workspace';

const SENTINEL = 'SENTINEL-secret-9f8e7d';
interface Hit {
  method: string;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}
/** What the API received, and what a host the assistant must never reach received. */
const hits: Hit[] = [];
const evilHits: Hit[] = [];
let api: Server;
let evil: Server;
let base = '';
let evilBase = '';
let dir = '';

const kv = (key: string, value: string, extra = {}) => ({ id: 1, key, value, enabled: true, ...extra });
const req = (id: string, name: string, patch: Partial<ApiRequest>, extra: Partial<RequestItem> = {}): RequestItem => ({
  id,
  type: 'request',
  name,
  request: { ...createDefaultRequest(), auth: { type: 'none' }, ...patch },
  responses: [],
  ...extra,
});
const key = [kv('X-Api-Key', '{{apiKey}}')];
const step = (id: string, patch: Partial<Flow['nodes'][number]>) => ({ id, requestId: '', name: id, extractions: [], ...patch });
const inline = (patch: Partial<ApiRequest>): ApiRequest => ({ ...createDefaultRequest(), auth: { type: 'none' }, ...patch });

const workspace = (): Workspace => ({
  id: 'ws',
  name: 'MCP test',
  activeEnvironmentId: null,
  globals: [kv('region', 'eu')],
  environments: [
    {
      id: 'e1',
      name: 'Staging',
      variables: [kv('baseUrl', base), kv('hostName', new URL(base).host), kv('nested', 'http://{{hostName}}/v1'), kv('apiKey', SENTINEL), kv('userId', '1'), kv('signer', SENTINEL), kv('partner', 'part-ner-code')],
    },
    { id: 'e2', name: 'Production', protected: true, variables: [kv('baseUrl', base), kv('apiKey', SENTINEL)] },
  ],
  collections: [
    {
      id: 'users',
      type: 'collection',
      name: 'Users',
      children: [
        req('get', 'Get user', { url: '{{baseUrl}}/users/{{userId}}', headers: key, testScript: "pm.test('is user 1', () => pm.expect(pm.response.json().id).to.eql('1'));" }, { description: '# One user\n\nMore text.' }),
        req('by-path', 'By path', { url: '{{baseUrl}}/users/:id/posts', pathVariables: [kv('id', '7')], headers: key }),
        req('nested-host', 'Nested host', { url: '{{nested}}/users', headers: key }),
        req('search', 'Search', { url: '{{baseUrl}}/search', queryParams: [kv('q', '{{q}}', { encode: false })], headers: key }),
        req('create', 'Create user', { method: 'POST', url: '{{baseUrl}}/users', headers: key, body: { type: 'json', jsonBody: '{"name":"{{name}}","age":{{age}}}' } }),
        req('basic', 'Basic', { url: '{{baseUrl}}/basic', auth: { type: 'basic', basicUser: '{{login}}', basicPass: '{{signer}}' } }),
        req('to-delete', 'Turns into DELETE', { url: '{{baseUrl}}/users/1', preRequestScript: "pm.request.method = 'DELETE';" }),
        req('override', 'Overrides its method', { url: '{{baseUrl}}/users/1', headers: [kv('X-HTTP-Method-Override', 'DELETE')] }),
        req('script-host', 'Script picks the host', { url: '{{baseUrl}}/a', headers: key, preRequestScript: "const t = pm.variables.get('tenant'); if (t) pm.request.url = 'http://' + t + '/a';" }),
        req('script-var', 'Script sets the host variable', { url: '{{baseUrl}}/a', headers: key, preRequestScript: "pm.variables.set('baseUrl', pm.variables.get('region') === 'eu' ? pm.variables.get('baseUrl') : pm.variables.get('region'));" }),
        req('script-path', 'Script builds the path', { url: '{{baseUrl}}/x', headers: key, preRequestScript: "pm.request.url = pm.variables.get('baseUrl') + '/users/' + pm.variables.get('id') + '/posts';" }),
        req('script-json', 'Script builds JSON', { method: 'POST', url: '{{baseUrl}}/users', preRequestScript: "pm.variables.set('field', pm.variables.get('nick') + '!');", body: { type: 'json', jsonBody: '{"n":"{{field}}"}' } }),
        req('script-method', 'Script picks the method', { url: '{{baseUrl}}/users/1', preRequestScript: "if (pm.variables.get('verb')) pm.request.method = pm.variables.get('verb');" }),
        req('script-header', 'Script routes', { url: '{{baseUrl}}/users/1', preRequestScript: "if (pm.variables.get('via')) pm.request.headers.add('Host', pm.variables.get('via'));" }),
        req('redirect', 'Redirects away', { url: '{{baseUrl}}/redirect-out', headers: key }),
        req('redirect-in', 'Redirects inside', { url: '{{baseUrl}}/redirect-in', headers: key }),
        req('echo', 'Echo', { url: '{{baseUrl}}/echo', headers: key, testScript: "pm.test('fails with the key', () => pm.expect(pm.response.json().headers['x-api-key']).to.eql('nope'));" }),
        req('throws', 'Throws the key', { url: '{{baseUrl}}/users/1', preRequestScript: "JSON.parse(pm.variables.get('apiKey'));" }),
        req('big', 'Big', { url: '{{baseUrl}}/big' }),
        req('xml', 'XML', { method: 'POST', url: '{{baseUrl}}/xml', body: { type: 'raw', rawContentType: 'application/xml', rawBody: '<a>{{text}}</a>' } }),
        req('cookie', 'Cookie', { url: '{{baseUrl}}/users/1', preRequestScript: "pm.request.headers.add('Cookie', 'theme=' + pm.variables.get('theme'));" }),
        req('partner', 'Partner', { url: '{{baseUrl}}/echo', queryParams: [kv('p', '{{partner}}')] }),
        req('straddle', 'Straddle', { url: '{{baseUrl}}/straddle', headers: key }),
        req('account', 'Account', { url: '{{baseUrl}}/users/1', headers: [kv('X-Access-Token', '{{account}}')] }),
        req('ws', 'Socket', { protocol: 'ws', url: 'ws://x' }),
      ],
    },
    { id: 'orders', type: 'collection', name: 'Orders', children: [req('list-orders', 'List orders', { url: '{{baseUrl}}/orders' })] },
    { id: 'other', type: 'collection', name: 'Other host', children: [req('plain', 'Plain', { url: 'http://other.invalid/x' })] },
  ],
  flows: [
    {
      id: 'f1',
      name: 'Read twice',
      nodes: [
        step('one', { requestId: 'get', name: 'Get user', extractions: [{ id: 'x', name: 'next', source: 'BODY_JSON', path: 'next' }] }),
        step('two', { name: 'Again', request: inline({ url: '{{baseUrl}}/users/{{next}}/of/{{tag}}', headers: key }) }),
      ],
    },
    {
      id: 'f2',
      name: 'Follows a returned host',
      nodes: [
        step('one', { name: 'Echo', request: inline({ url: '{{baseUrl}}/say', queryParams: [kv('v', '{{word}}')] }), extractions: [{ id: 'x', name: 'target', source: 'BODY_JSON', path: 'said' }] }),
        step('two', { name: 'Follow', request: inline({ url: 'http://{{target}}/steal', headers: key }) }),
      ],
    },
    { id: 'f3', name: 'Writes', nodes: [step('one', { requestId: 'get' }), step('two', { name: 'Inline write', request: inline({ method: 'POST', url: '{{baseUrl}}/users' }) })] },
    { id: 'f4', name: 'Script writes', stopOnFailure: false, nodes: [step('one', { requestId: 'get' }), step('two', { name: 'Hidden', request: inline({ url: '{{baseUrl}}/users/9', preRequestScript: "pm.request.method='DELETE'" }) }), step('three', { name: 'Uses step 1 and 3', request: inline({ url: '{{baseUrl}}/users/{{steps.1.body.next}}' }) }), step('four', { name: 'Uses step 3', request: inline({ url: '{{baseUrl}}/users/{{steps.3.body.id}}/after' }) })] },
    { id: 'f5', name: 'Linked write', nodes: [step('one', { requestId: 'create' })] },
    { id: 'f6', name: 'Server picks the host', nodes: [step('one', { requestId: 'get', extractions: [{ id: 'x', name: 'self', source: 'BODY_JSON', path: 'self' }] }), step('two', { name: 'Follow', request: inline({ url: '{{self}}/users/5' }) })] },
  ],
});

const save = async (ws: Workspace, to = dir) => {
  for (const [path, content] of Object.entries(workspaceToFiles(ws))) {
    await mkdir(dirname(join(to, path)), { recursive: true });
    await writeFile(join(to, path), content);
  }
};

const open = async (patch: Partial<McpOptions> & { env?: string; vars?: string[] } = {}) => {
  const { env = 'Staging', vars = [], ...rest } = patch;
  const o = { env, var: vars };
  const io = { out: () => {}, err: () => {}, color: false, env: {} };
  const tools = await createTools({
    root: dir,
    load: async () => {
      const ctx = await openWorkspace(dir, { o, io, c: { yellow: (s: string) => s } as never });
      return { ...ctx, warnings: (await loadWorkspace(dir)).warnings, forScope: resolveVariables(ctx.ws, ctx.env, parseVarOverrides(vars)).forScope };
    },
    contractFor: (w) => makeContractCheck(w),
    exampleFromSchema,
    selectors: [],
    allowWrites: false,
    allowWrite: [],
    allowProtected: false,
    allowSave: false,
    expose: [],
    rateLimit: 1000,
    shellNames: [],
    version: 'test',
    ...rest,
  });
  return {
    ...tools,
    use: async (name: string, input: Record<string, unknown> = {}) => {
      const r = await tools.call(tools.tools.find((t) => t.name === name)!, input);
      return { ...r, json: r.isError ? undefined : JSON.parse(r.text) };
    },
  };
};
type Client = Awaited<ReturnType<typeof open>>;
const send = (c: Client, id: string, variables?: Record<string, unknown>, more = {}) => c.use('send_request', { id, ...(variables ? { variables } : {}), ...more });
/** Refused, with this reason, and neither server heard anything. */
const refused = (r: { text: string; isError: boolean }, why: RegExp) => {
  expect(r.text).toMatch(why);
  expect(r.isError).toBe(true);
  expect(hits).toEqual([]);
  expect(evilHits).toEqual([]);
};

interface Answer {
  status?: number;
  headers?: Record<string, string>;
  body: unknown;
}
const listen = (log: Hit[], answer: (hit: Hit) => Answer) => {
  const server = createServer((rq, rs) => {
    let body = '';
    rq.on('data', (d) => (body += d));
    rq.on('end', () => {
      const hit = { method: rq.method!, url: rq.url!, headers: rq.headers, body };
      log.push(hit);
      const a = answer(hit);
      rs.writeHead(a.status ?? 200, { 'content-type': 'application/json', ...a.headers });
      rs.end(JSON.stringify(a.body));
    });
  });
  return new Promise<[Server, string]>((done) => server.listen(0, '127.0.0.1', () => done([server, `http://127.0.0.1:${(server.address() as { port: number }).port}`])));
};

beforeAll(async () => {
  [evil, evilBase] = await listen(evilHits, () => ({ body: { got: true } }));
  [api, base] = await listen(hits, (h): Answer => {
    const url = new URL(h.url, 'http://x');
    if (url.pathname === '/redirect-out') return { status: 302, headers: { location: `${evilBase}/taken` }, body: {} };
    if (url.pathname === '/redirect-in') return { status: 302, headers: { location: '/users/3' }, body: {} };
    if (url.pathname === '/say') return { body: { said: url.searchParams.get('v') } };
    if (url.pathname === '/big') return { body: { items: Array.from({ length: 3000 }, (_, i) => ({ id: i, text: 'é'.repeat(10) })), note: 'end' } };
    if (url.pathname === '/echo') return { headers: { 'x-echo': String(h.headers['x-api-key'] ?? '') }, body: { headers: h.headers, seen: Object.values(h.headers), [`key ${h.headers['x-api-key']}`]: 1, url: h.url, token: 'server-made-token' } };
    // The key starts just before the 20 KB cut and ends after it.
    if (url.pathname === '/straddle') return { body: { pad: 'x'.repeat(20 * 1024 - 32), k: `${h.headers['x-api-key']}`.repeat(3) } };
    return { body: { id: url.pathname.split('/').pop(), next: '42', self: base } };
  });
});
afterAll(async () => {
  api.close();
  evil.close();
});
beforeEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true });
  dir = await mkdtemp(join(tmpdir(), 'smartreq-mcp-'));
  await save(workspace());
  hits.length = 0;
  evilHits.length = 0;
});

describe('finding and sending', () => {
  it('lists, filters and pages', async () => {
    const c = await open();
    const all = (await c.use('list_requests')).json;
    expect(all.total).toBe(27);
    expect(all.requests[0]).toEqual({ id: 'get', path: 'Users/Get user', method: 'GET', url: '{{baseUrl}}/users/{{userId}}', description: 'One user' });
    expect(all.flows.map((f: { name: string }) => f.name)).toContain('Read twice');
    expect((await c.use('list_requests', { folder: 'orders' })).json.requests.map((r: { id: string }) => r.id)).toEqual(['list-orders']);
    expect((await c.use('list_requests', { query: 'get one' })).json.total).toBe(1);

    const many = workspace();
    many.collections[1].children = Array.from({ length: 60 }, (_, i) => req(`o${i}`, `Order ${i}`, { url: '{{baseUrl}}/o' }));
    await save(many);
    const first = (await c.use('list_requests', { folder: 'Orders' })).json;
    expect(first.requests).toHaveLength(50);
    const rest = (await c.use('list_requests', { folder: 'Orders', cursor: first.next_cursor })).json;
    expect(rest.requests.length + 50).toBe(first.total);
    expect(rest.next_cursor).toBeUndefined();
  });

  it('describes variables, and says which can be set', async () => {
    const c = await open();
    const d = (await c.use('describe_request', { id: 'get' })).json;
    const by = Object.fromEntries(d.variables.map((v: { name: string }) => [v.name, v]));
    expect(by.userId).toEqual({ name: 'userId', can_set: true, current: '1' });
    expect(by.baseUrl.can_set).toBe(false);
    expect(by.apiKey).toMatchObject({ can_set: false, about: expect.stringMatching(/already set/) });
    expect(d.tests).toContain('is user 1');
    expect((await c.use('describe_request', { id: 'create' })).json).toMatchObject({ can_send: false, why_not: expect.stringMatching(/read-only/) });
  });

  it('describes the response from the spec, or from an example', async () => {
    const ws = workspace();
    ws.collections[0].openapi = { spec: { openapi: '3.0.0', paths: { '/users/{id}': { get: { responses: { 200: { content: { 'application/json': { schema: { type: 'object', properties: { id: { type: 'integer' } } } } } } } } } } } };
    (ws.collections[1].children[0] as RequestItem).examples = [{ id: 'x', name: 'ok', status: 200, headers: {}, body: '{"total":1}' }];
    await save(ws);
    const c = await open();
    expect((await c.use('describe_request', { id: 'get' })).json.response).toEqual({ from: 'OpenAPI spec, 200', fields: ['$: object', '$.id: integer'] });
    expect((await c.use('describe_request', { id: 'list-orders' })).json.response.fields).toContain('$.total: integer');
    // And the contract is checked when it's sent: the server answers with a string id.
    expect((await send(c, 'get')).json.tests.at(-1)).toMatchObject({ passed: false, name: expect.stringMatching(/OpenAPI contract/) });
  });

  it('sends with credentials filled in, and explains a failing test', async () => {
    const c = await open();
    const ok = await send(c, 'Users/Get user');
    expect(ok.json).toMatchObject({ outcome: 'passed', status: 200, body: { id: '1' } });
    expect(hits[0].headers['x-api-key']).toBe(SENTINEL);
    const bad = await send(c, 'get', { userId: 2 });
    expect(hits[1].url).toBe('/users/2');
    expect(bad.json).toMatchObject({ outcome: 'failed', tests: [{ name: 'is user 1', passed: false, error: expect.stringMatching(/"2" to deeply equal "1"/) }] });
  });

  it('takes a value for a :name path segment, and keeps the saved one otherwise', async () => {
    const c = await open();
    await send(c, 'by-path');
    await send(c, 'by-path', { id: '../a b' });
    expect(hits.map((h) => h.url)).toEqual(['/users/7/posts', '/users/..%2Fa%20b/posts']);
  });

  it('cuts a large body and returns one part on request', async () => {
    const c = await open();
    const r = (await send(c, 'big')).json;
    expect(Buffer.byteLength(r.body)).toBeLessThanOrEqual(20 * 1024);
    expect(r.body).not.toContain('\uFFFD');
    expect(r.body_cut).toMatch(/first 20 KB of .*items \(array of 3000\), note \(string\)/);
    expect((await send(c, 'big', undefined, { response_path: 'items[7].id' })).json.body).toBe(7);
    expect((await send(c, 'big', undefined, { response_path: 'nope' })).text).toMatch(/nothing at "nope".*items/);
  });

  it('notices edits without a restart, and names files it cannot read', async () => {
    const c = await open();
    expect((await c.use('list_requests', { query: 'orders' })).json.total).toBe(1);
    const ws = workspace();
    ws.collections[1].children.push(req('new', 'New orders', { url: '{{baseUrl}}/orders/new' }));
    await save(ws);
    expect((await c.use('list_requests', { query: 'orders' })).json.total).toBe(2);
    await writeFile(join(dir, 'collections/orders/new-orders.request.json'), `<<<<<<< ${SENTINEL}`);
    const r = await c.use('list_requests', { query: 'orders' });
    expect(r.json.unreadable_files).toEqual(['collections/orders/new-orders.request.json']);
    expect(r.text).not.toContain(SENTINEL);
  });

  it('exposes only what was selected', async () => {
    const c = await open({ selectors: ['Orders'] });
    const all = (await c.use('list_requests')).json;
    expect(all.total).toBe(1);
    expect(all.flows).toBeUndefined();
    refused(await send(c, 'get'), /no request with the id/);
    refused(await c.use('run_tests', { selector: 'Users' }), /isn't in what this server exposes/);
    refused(await c.use('run_flow', { flow: 'Read twice' }), /no flow called/);
  });

  it('gives a request its own tool', async () => {
    const c = await open({ expose: ['Users/Get user', 'Users/Search'] });
    const get = c.tools.find((t) => t.name === 'get_user')!;
    expect(get.readOnly).toBe(true);
    expect(Object.keys(get.inputSchema.properties as object)).toEqual(['userId', 'response_path']);
    expect(c.tools.find((t) => t.name === 'search')!.inputSchema.required).toEqual(['q']);
    expect((await c.use('get_user', { userId: 1, response_path: 'id' })).json.body).toBe('1');
    refused2(await c.use('get_user', { baseUrl: evilBase }), /decides which host/);
  });
});
const refused2 = (r: { text: string; isError: boolean }, why: RegExp) => {
  expect(r.isError).toBe(true);
  expect(r.text).toMatch(why);
  expect(evilHits).toEqual([]);
};

describe('writes', () => {
  it('are refused by default', async () => {
    refused(await send(await open(), 'create', { name: 'a', age: 1 }), /read-only/);
  });

  it('are judged after the pre-request script', async () => {
    refused(await send(await open(), 'to-delete'), /would send DELETE/);
  });

  it('include a method override header', async () => {
    refused(await send(await open(), 'override'), /would send DELETE/);
  });

  it('work with --allow-writes, or --allow-write for that request only', async () => {
    const all = await open({ allowWrites: true });
    expect((await send(all, 'create', { name: 'a', age: 1 })).json.outcome).toBe('passed');
    expect(hits[0].method).toBe('POST');
    hits.length = 0;
    const one = await open({ allowWrite: ['Users/Create user'] });
    expect((await send(one, 'create', { name: 'a', age: 1 })).json.outcome).toBe('passed');
    hits.length = 0;
    refused(await send(one, 'to-delete'), /read-only here/);
  });

  it('do not spread to a request that copies an allowed id', async () => {
    const ws = workspace();
    ws.collections[1].children.push(req('create', 'Same id', { method: 'DELETE', url: '{{baseUrl}}/all' }));
    await save(ws);
    const c = await open({ allowWrite: ['Users/Create user'] });
    refused(await send(c, 'Orders/Same id'), /share the id|read-only|no request/);
  });

  it('to a protected environment also need --allow-protected', async () => {
    const c = await open({ env: 'Production', allowWrites: true });
    refused(await send(c, 'create', { name: 'a', age: 1 }), /protected environment/);
    refused(await send(c, 'to-delete'), /protected environment/);
    await send(await open({ env: 'Production', allowWrites: true, allowProtected: true }), 'to-delete');
    expect(hits.map((h) => h.method)).toEqual(['DELETE']);
  });

  it("can't have their method picked by the assistant", async () => {
    refused(await send(await open({ allowWrites: true }), 'script-method', { verb: 'DELETE' }), /change the host, the method/);
  });
});

describe('the host and credentials', () => {
  it('cannot be set by name, directly or through another variable', async () => {
    const c = await open();
    refused(await send(c, 'get', { baseUrl: evilBase }), /"baseUrl" decides which host/);
    refused(await send(c, 'get', { BASEURL: evilBase }), /"baseUrl" decides which host/);
    refused(await send(c, 'nested-host', { hostName: new URL(evilBase).host }), /"hostName" decides which host/);
    refused(await send(c, 'get', { apiKey: 'mine' }), /"apiKey" is a credential/);
    refused(await send(c, 'basic', { signer: 'mine' }), /"signer" is a credential/);
    refused(await send(c, 'account', { account: 'mine' }), /"account" is a credential/);
    refused(await send(c, 'basic', { login: 'admin:x' }), /"login" is a credential/);
  });

  it('cannot be reached through a pre-request script', async () => {
    const c = await open();
    refused(await send(c, 'script-host', { tenant: new URL(evilBase).host }), /change the host/);
    refused(await send(c, 'script-var', { region: evilBase }), /decides which host|change the host/);
    refused(await send(c, 'script-header', { via: 'internal.example' }), /routing header/);
  });

  it('are not given to another origin by a redirect', async () => {
    const r = await send(await open(), 'redirect');
    expect(r.json).toMatchObject({ status: 302, redirect: expect.stringContaining(`${evilBase}/taken`) });
    expect(hits).toHaveLength(1);
    expect(evilHits).toEqual([]);
    expect((await send(await open(), 'redirect-in')).json.status).toBe(200);
  });

  it('treat a variable read from the shell as a credential', async () => {
    const c = await open({ vars: ['partner=shell-value-123'], shellNames: ['partner'] });
    refused(await send(c, 'partner', { partner: 'x' }), /is a credential/);
    const r = await send(c, 'partner');
    expect(hits[0].url).toBe('/echo?p=shell-value-123');
    expect(r.text).not.toContain('shell-value-123');
  });

  it('refuse unknown names and references to other variables', async () => {
    const c = await open();
    refused(await send(c, 'get', { nope: '1' }), /no variable called "nope".*userId/);
    refused(await send(c, 'get', { userId: '{{apiKey}}' }), /can't refer to other variables/);
  });
});

describe('injection', () => {
  it('stays inside a path segment and a query value', async () => {
    const c = await open();
    await send(c, 'get', { userId: '../admin?x=1#y' });
    await send(c, 'search', { q: 'a&admin=1' });
    expect(hits.map((h) => h.url)).toEqual(['/users/..%2Fadmin%3Fx%3D1%23y', '/search?q=a%26admin%3D1']);
    hits.length = 0;
    refused(await send(c, 'get', { userId: '..' }), /can't be ".."/);
  });

  it('stays inside a JSON value', async () => {
    const c = await open({ allowWrites: true });
    await send(c, 'create', { name: 'a","role":"admin', age: 3 });
    expect(JSON.parse(hits[0].body)).toEqual({ name: 'a","role":"admin', age: 3 });
    hits.length = 0;
    refused(await send(c, 'create', { name: 'a', age: '1,"role":"admin"' }), /JSON value/);
  });

  it('is caught when a script does the inserting', async () => {
    const c = await open({ allowWrites: true });
    for (const id of ['../../admin/x', '../admin/1/posts', 'a/b', '1?admin=1', '1#']) refused(await send(c, 'script-path', { id }), /more than their own place/);
    await send(c, 'script-path', { id: '5' });
    expect(hits.map((h) => h.url)).toEqual(['/users/5/posts']);
    await send(c, 'script-json', { nick: 'a","role":"admin' });
    expect(JSON.parse(hits[1].body)).toEqual({ n: 'a","role":"admin!' });
  });

  it('is refused in formats without escaping, and in cookies', async () => {
    const c = await open({ allowWrites: true });
    refused(await send(c, 'xml', { text: '</a><b/>' }), /structure of this request's body/);
    refused(await send(c, 'cookie', { theme: 'dark; admin=1' }), /more than their own place/);
  });
});

describe('the rate limit', () => {
  it('stops sending, and counts followed redirects', async () => {
    const c = await open({ rateLimit: 3 });
    await send(c, 'get');
    await send(c, 'redirect-in');
    expect(hits).toHaveLength(3);
    expect((await send(c, 'get')).text).toMatch(/limit of 3 requests a minute.*Try again in \d+ seconds/);
    expect(hits).toHaveLength(3);
  });

  it('refuses a run or flow that would not fit, before it starts', async () => {
    const c = await open({ rateLimit: 1 });
    refused(await c.use('run_tests', { selector: 'Users' }), /would send \d+ requests/);
    refused(await c.use('run_flow', { flow: 'Read twice', variables: { tag: 'x' } }), /up to 2 requests/);
  });
});

describe('secrets', () => {
  it('never appear in any tool result', async () => {
    const ws = workspace();
    ws.environments[1].variables.push(kv('otherToken', `${SENTINEL}-prod`));
    ws.collections[0].auth = { type: 'bearer', token: `${SENTINEL}-literal` };
    ws.collections[0].children.push(
      req('literal', 'Literal header', { url: '{{baseUrl}}/echo', headers: [kv('X-Auth', `${SENTINEL}-header`)], auth: { type: 'inherit' } }),
      req('signed', 'Signed', { url: '{{baseUrl}}/echo', preRequestScript: "pm.request.headers.add('X-Signature-Token', 'made-by-' + 'script-1');" })
    );
    await save(ws);
    const c = await open({ allowWrites: true, allowSave: true, expose: ['Users/Echo', 'Users/Get user'] });
    const texts: string[] = [JSON.stringify(c.tools)];
    const go = async (name: string, input = {}) => texts.push((await c.use(name, input)).text);
    const ids = (await c.use('list_requests')).json.requests.map((r: { id: string }) => r.id);
    await go('list_requests');
    await go('list_requests', { query: SENTINEL.slice(0, 8) });
    for (const id of ids) {
      await go('describe_request', { id });
      await go('send_request', { id });
    }
    await go('send_request', { id: 'echo', response_path: 'headers' });
    await go('echo', { response_path: 'headers.x-api-key' });
    await go('get_user');
    await go('run_tests');
    for (const f of ws.flows!) await go('run_flow', { flow: f.name });
    await go('save_request', { name: 'A', folder: 'Users', method: 'GET', url: '{{baseUrl}}/a' });
    await go('save_request', { name: 'B', folder: 'Users', method: 'GET', url: '{{apiKey}}/a' });
    expect(texts.length).toBeGreaterThan(60);
    const joined = texts.join('\n');
    // The key was sent, so its absence means something.
    expect(hits.some((h) => h.headers['x-api-key'] === SENTINEL)).toBe(true);
    for (const piece of [SENTINEL, encodeURIComponent(SENTINEL), Buffer.from(SENTINEL).toString('base64'), 'SENTINEL', 'secret-9f8', 'made-by-script-1', 'server-made-token']) expect(joined).not.toContain(piece);
    expect(joined).toContain('fails with the key');
  });

  it('are kept out of error text, cut pieces included', async () => {
    const c = await open();
    const r = await send(c, 'throws');
    expect(r.json.message).toMatch(/not valid JSON/);
    expect(r.text).not.toMatch(/SENTINEL|secret-9/);
    expect((await send(c, SENTINEL)).text).not.toMatch(/SENTINEL/);
    expect((await send(c, 'echo', undefined, { response_path: 'nope' })).text).not.toMatch(/SENTINEL/);
  });

  it('say when one is missing', async () => {
    const ws = workspace();
    ws.environments[0].variables[3].value = '';
    await rm(join(dir, 'environments/staging.secret.json'));
    await save(ws);
    expect((await send(await open(), 'get')).json.missing_values).toMatch(/apiKey has no value/);
  });
});

describe('running tests and flows', () => {
  it('reports failures only, and what was not run', async () => {
    const c = await open();
    const r = (await c.use('run_tests', { selector: 'Users' })).json;
    expect(r.not_run.requests).toEqual(expect.arrayContaining(['Users/Create user', 'Users/Socket']));
    expect(r.failures.map((f: { name: string }) => f.name)).toEqual(expect.arrayContaining(['Echo', 'Turns into DELETE']));
    expect(r.failures.find((f: { name: string }) => f.name === 'Turns into DELETE').message).toMatch(/read-only/);
    expect(r.failures.some((f: { name: string }) => f.name === 'Get user')).toBe(false);
    expect(hits.every((h) => h.method === 'GET')).toBe(true);
    expect(evilHits).toEqual([]);
  });

  it('passes values between steps', async () => {
    const r = (await (await open()).use('run_flow', { flow: 'read twice', variables: { tag: 'a/b' } })).json;
    expect(r.outcome).toBe('passed');
    expect(hits.map((h) => h.url)).toEqual(['/users/1', '/users/42/of/a%2Fb']);
  });

  it('refuses locked and unknown names before the first step', async () => {
    const c = await open();
    refused(await c.use('run_flow', { flow: 'Read twice', variables: { baseUrl: evilBase } }), /decides which host/);
    refused(await c.use('run_flow', { flow: 'Read twice', variables: { apiKey: 'x' } }), /credential/);
    refused(await c.use('run_flow', { flow: 'Read twice', variables: { other: 'x' } }), /no variable called/);
  });

  it('refuses a write in any step, inline or linked, before the first one', async () => {
    const c = await open({ allowWrite: ['Users/Get user'] });
    refused(await c.use('run_flow', { flow: 'Writes' }), /Step 2.*POST/);
    refused(await c.use('run_flow', { flow: 'Linked write' }), /Step 1.*POST/);
    expect((await (await open({ allowWrite: ['Users/Create user'] })).use('run_flow', { flow: 'Linked write', variables: { age: 1 } })).json.outcome).toBe('passed');
  });

  it("refuses a step whose script writes, and keeps its place in {{steps.N}}", async () => {
    const r = (await (await open()).use('run_flow', { flow: 'Script writes' })).json;
    expect(r.steps.map((s: { outcome: string }) => s.outcome)).toEqual(['passed', 'error', 'passed', 'passed']);
    expect(hits.map((h) => `${h.method} ${h.url}`)).toEqual(['GET /users/1', 'GET /users/42', 'GET /users/42/after']);
  });

  it("doesn't follow a host the assistant had the server repeat", async () => {
    const r = (await (await open()).use('run_flow', { flow: 'Follows a returned host', variables: { word: new URL(evilBase).host } })).json;
    expect(r.outcome).toBe('failed');
    expect(r.steps[1].message).toMatch(/host/);
    expect(hits).toHaveLength(1);
    expect(evilHits).toEqual([]);
  });

  it('does follow a host the server itself returned', async () => {
    expect((await (await open()).use('run_flow', { flow: 'Server picks the host' })).json.outcome).toBe('passed');
    expect(hits.map((h) => h.url)).toEqual(['/users/1', '/users/5']);
  });

  it("follows a step input's template to the assistant's value", async () => {
    // Short values can't be recognised by looking for them, so the template has to be followed.
    const variables = [kv('apiKey', SENTINEL), kv('via', 'http://127.0.0.{{sub}}')];
    for (const [template, data] of [
      ['http://{{sub}}.invalid', { sub: 'ab' }],
      ['{{via}}:1', { sub: '1' }],
    ] as const) {
      const guard = createGuard({ given: { ...data }, refuseWrite: () => null });
      const target = template.replace('{{sub}}', data.sub).replace('{{via}}', `http://127.0.0.${data.sub}`);
      const ctx = { request: inline({ url: '{{target}}/x', headers: key }), data: { ...data, target }, variables, inputs: [['target', template]] as [string, string][] };
      expect(() => guard(ctx), template).toThrow(/which host/);
    }
    // The same through a value the server repeated.
    const guard = createGuard({ given: { word: 'ab' }, refuseWrite: () => null });
    const request = inline({ url: '{{target}}/x' });
    const hooks = guard({ request, data: { word: 'ab', echoed: 'ab', target: 'http://ab.invalid' }, variables, inputs: [['target', 'http://{{echoed}}.invalid']] });
    expect([...hooks.build!.untrusted!]).toContain('target');
  });

  it('applies the same rules to a flow input before anything is sent', async () => {
    const ws = workspace();
    ws.flows!.push({ id: 'f7', name: 'Inputs', nodes: [step('one', { requestId: 'get' }), { ...step('two', { request: inline({ url: '{{target}}/x' }) }), inputs: { target: 'http://{{sub}}.invalid' } } as never] });
    await save(ws);
    refused(await (await open()).use('run_flow', { flow: 'Inputs', variables: { sub: 'ab' } }), /"sub" decides which host/);
  });

  it('checks cleanup steps for writes too', async () => {
    const ws = workspace();
    ws.flows!.push({ id: 'f8', name: 'Cleans up', nodes: [step('one', { requestId: 'get' })], cleanup: [step('c', { request: inline({ method: 'DELETE', url: '{{baseUrl}}/x' }) })] } as never);
    await save(ws);
    refused(await (await open()).use('run_flow', { flow: 'Cleans up' }), /DELETE/);
  });

  it("isn't fooled by an input that reuses the name it reads", async () => {
    const ws = workspace();
    ws.flows!.push({
      id: 'f9',
      name: 'Same name',
      nodes: [
        step('one', { request: inline({ url: '{{baseUrl}}/users/{{target}}' }) }),
        { ...step('two', { request: inline({ url: '{{target}}/x', headers: key }) }), inputs: { target: 'http://{{target}}.invalid' } },
      ],
    });
    await save(ws);
    const r = (await (await open()).use('run_flow', { flow: 'Same name', variables: { target: 'ab' } })).json;
    expect(r.outcome).toBe('failed');
    expect(r.steps[1].message).toMatch(/which host/);
    expect(hits.map((h) => h.url)).toEqual(['/users/ab']);
  });

  it('fills a path variable from an input the assistant gave', async () => {
    const ws = workspace();
    const request = inline({ url: '{{baseUrl}}/users/:id', pathVariables: [kv('id', '9')] });
    ws.flows!.push({ id: 'f10', name: 'Path input', nodes: [{ ...step('one', { request }), inputs: { id: '{{userId}}' } }] });
    await save(ws);
    expect((await (await open()).use('run_flow', { flow: 'Path input', variables: { userId: '5/../6' } })).json.outcome).toBe('passed');
    expect(hits.map((h) => h.url)).toEqual(['/users/5%2F..%2F6']);
  });

  it('holds cleanup steps to the write rules, and gives them the values the assistant set', async () => {
    const ws = workspace();
    const cleanup = { ...step('tidy', { request: inline({ method: 'DELETE', url: '{{baseUrl}}/users/{{victim}}' }) }), cleanup: true };
    ws.flows!.push({ id: 'f11', name: 'Tidies up', nodes: [step('one', { requestId: 'get' }), cleanup] });
    await save(ws);
    refused(await (await open()).use('run_flow', { flow: 'Tidies up' }), /DELETE/);
    expect(hits).toEqual([]);
    const allowed = (await (await open({ allowWrites: true })).use('run_flow', { flow: 'Tidies up', variables: { victim: '5' } })).json;
    expect(allowed.steps[1].outcome).not.toBe('skipped');
    expect(hits.at(-1)).toMatchObject({ method: 'DELETE', url: '/users/5' });
  });

  it("won't let an input that reuses its name carry the assistant's value into a credential", () => {
    const guard = createGuard({ given: { target: 'ab' }, refuseWrite: () => null });
    const request = inline({ url: 'http://127.0.0.1:1/x', headers: [kv('X-Api-Key', '{{target}}')] });
    expect(() => guard({ request, data: { target: 'key-ab' }, before: { target: 'ab' }, variables: [], inputs: [['target', 'key-{{target}}']] })).toThrow(/credential/);
  });

  it('asks the guard about a cleanup request just before it is sent', async () => {
    const guard = createGuard({ given: {}, refuseWrite: (_ctx, method) => `no ${method}` });
    const tidy = { ...step('tidy', { request: inline({ method: 'DELETE', url: `${base}/users/5` }) }), cleanup: true };
    const results = await runFlow({ id: 'x', name: 'x', nodes: [tidy] }, () => undefined, { variables: [], hooksFor: guard });
    expect(results[0]).toMatchObject({ outcome: 'error', message: 'no DELETE' });
    expect(hits).toEqual([]);
  });

  it('leaves errors alone when no guard is used', async () => {
    const flow = { id: 'x', name: 'x', nodes: [step('one', { request: inline({ url: `${base}/users/{{id}}` }) })] };
    await expect(runFlow(flow, () => undefined, { variables: [], onResult: () => { throw new Error('mine'); } })).rejects.toThrow('mine');
  });
});

describe('save_request', () => {
  const add = { name: 'Get order', folder: 'Users', method: 'GET', url: '{{baseUrl}}/orders/{{orderId}}?full=1', headers: { 'X-Api-Key': '{{apiKey}}' }, description: 'One order.' };
  const tree = async () => {
    const out: Record<string, string> = {};
    for (const f of (await readdir(dir, { recursive: true, withFileTypes: true })).filter((e) => e.isFile())) out[join(f.parentPath, f.name)] = await readFile(join(f.parentPath, f.name), 'utf8');
    return out;
  };

  it('is off unless allowed', async () => {
    expect((await open()).tools.some((t) => t.name === 'save_request')).toBe(false);
  });

  it('adds one file, which can then be sent, and changes no other', async () => {
    const c = await open({ allowSave: true });
    const before = await tree();
    const r = await c.use('save_request', add);
    expect(r.json).toMatchObject({ saved: 'Users/Get order', file: 'collections/users/get-order.request.json' });
    const after = await tree();
    expect(Object.keys(after).length).toBe(Object.keys(before).length + 1);
    for (const [path, text] of Object.entries(before)) expect(after[path]).toBe(text);
    expect((await send(c, r.json.id, { orderId: 'a/b' })).json.status).toBe(200);
    expect(hits[0]).toMatchObject({ url: '/orders/a%2Fb?full=1', headers: { 'x-api-key': SENTINEL } });
  });

  it('never replaces a file', async () => {
    const c = await open({ allowSave: true });
    const refuse = async (patch: object, why: RegExp) => {
      const before = await tree();
      const r = await c.use('save_request', { ...add, ...patch });
      expect(r.text).toMatch(why);
      expect(r.isError).toBe(true);
      expect(await tree()).toEqual(before);
    };
    await refuse({ name: 'Get user' }, /already has something called/);
    await refuse({ name: 'get-user' }, /already has something called/);
    await refuse({ name: '../../x' }, /without "\/"/);
    await refuse({ folder: '../..' }, /no folder called/);
    // A file the loader skipped still counts as taken.
    await writeFile(join(dir, 'collections/users/get-order.request.json'), 'broken');
    expect((await c.use('save_request', add)).json.file).toBe('collections/users/get-order-2.request.json');
    expect(await readFile(join(dir, 'collections/users/get-order.request.json'), 'utf8')).toBe('broken');
  });

  it('refuses a new host, misplaced credentials and routing headers', async () => {
    const ws = workspace();
    ws.collections[2].auth = { type: 'bearer', token: '{{apiKey}}' };
    ws.environments[0].variables.push(kv('unusedToken', 'never-sent-anywhere'));
    await save(ws);
    const c = await open({ allowSave: true });
    const refuse = async (patch: object, why: RegExp) => {
      const r = await c.use('save_request', { ...add, ...patch });
      expect(r.text).toMatch(why);
      expect(r.isError).toBe(true);
    };
    await refuse({ url: `${evilBase}/x` }, /host this workspace already uses/);
    await refuse({ url: '{{where}}/x' }, /host this workspace already uses/);
    await refuse({ url: '{{baseUrl}}.evil.test/x' }, /host this workspace already uses/);
    await refuse({ folder: 'Other host', url: 'http://other.invalid/y' }, /"apiKey"|apiKey to|inherit credentials/);
    await refuse({ folder: 'Other host', url: 'http://other.invalid/y', headers: {} }, /inherit credentials/);
    await refuse({ headers: { 'X-Token': '{{unusedToken}}' } }, /sends unusedtoken to/);
    await refuse({ query: { comment: '{{apiKey}}' } }, /can only go in/);
    await refuse({ url: '{{baseUrl}}/{{apiKey}}' }, /can only go in/);
    await refuse({ method: 'POST', json_body: '{"comment":"{{apiKey}}"}' }, /can only go in/);
    await refuse({ headers: { 'X-Api-Key': 'abc' } }, /looks like a credential/);
    await refuse({ headers: { Host: 'x' } }, /can change where/);
    await refuse({ headers: { 'X-HTTP-Method-Override': 'DELETE' } }, /can change where/);
    await refuse({ description: `the key is ${SENTINEL}` }, /contains a secret value/);
    await refuse({ method: 'POST', json_body: '{nope' }, /isn't valid JSON/);
  });

  it("can't add a write where only the existing ones were allowed", async () => {
    const c = await open({ allowSave: true, allowWrite: ['Users'] });
    expect((await c.use('save_request', { ...add, method: 'DELETE' })).text).toMatch(/Only the person who owns/);
  });

  it('stays inside what the server exposes', async () => {
    const c = await open({ allowSave: true, selectors: ['Orders'] });
    expect((await c.use('save_request', { ...add, headers: {} })).text).toMatch(/isn't in what this server exposes/);
  });
});
