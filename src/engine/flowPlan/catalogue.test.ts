import { describe, expect, it } from 'vitest';
import type { Collection, KeyValueItem, RequestItem } from '../../types';
import { buildCatalogue, publicUrl, selectEntries, type Catalogue } from './catalogue';
import { demoVariables, row, savedRequest, shopCollection, trackerCollection } from './fixtures';
import { entityName, meaningOf, ownerOf, resourceOf, words } from './names';
import { normalizePath, pathState, shapeOfResponse } from './shapes';

const collection = (children: RequestItem[], extra: Partial<Collection> = {}): Collection => ({ id: 'c', type: 'collection', name: 'API', children, ...extra });
const build = (collections: Collection[], environment: KeyValueItem[] = [row('baseUrl', 'http://x.test')]) => buildCatalogue({ collections, globals: [], environment });
const suppliers = (c: Catalogue, key: string, need: string) => c.entries.find((e) => e.key === key)!.needs.find((n) => n.name === need)!.suppliers.map((s) => `${s.key}:${s.path}${s.confirmed ? '' : '?'}`);
const returns = (body: unknown, status = 200): Partial<RequestItem> => ({ examples: [{ id: 'e', name: 'e', status, headers: {}, body: JSON.stringify(body) }] });

describe('names', () => {
  it('splits every common style', () => {
    expect(['userId', 'user_id', 'user-id', 'UserID', 'USER_ID'].map((n) => words(n).join(' '))).toEqual(Array(5).fill('user id'));
    expect(['categories', 'boxes', 'statuses', 'address', 'orderItems'].map(entityName)).toEqual(['category', 'box', 'status', 'address', 'order item']);
  });
  it('knows what a path is about', () => {
    expect(['/v1/users', '/users/{{id}}', '/users/{{id}}/orders', '/users/{{id}}/activate', '/auth/login', '/users/me'].map(resourceOf)).toEqual(['user', 'user', 'order', 'user', 'login', 'user']);
    expect(ownerOf('/users/{{id}}/orders/:order', 'id')).toBe('user');
    expect(ownerOf('/users/{{id}}/orders/:order', 'order')).toBe('order');
  });
  it('tells refresh tokens from access tokens', () => {
    expect(meaningOf('refresh_token').special).toBe('refresh');
    expect(meaningOf('accessToken')).toMatchObject({ kind: 'token', special: '' });
  });
});

describe('who can supply what', () => {
  it.each(['/users/{{userId}}', '/users/{{user_id}}', '/users/{{id}}', '/users/:id', '/users/:userId', '/users/{{user}}', '/api/v2/users/{{UserID}}/posts'])('POST /users fills %s', (path) => {
    const c = build([collection([savedRequest('a', 'Create user', 'POST', '{{baseUrl}}/users', {}, returns({ id: 1 }, 201)), savedRequest('b', 'Use it', 'GET', `{{baseUrl}}${path}`)])]);
    const need = c.entries[1].needs[0];
    expect(need.suppliers[0]).toMatchObject({ key: 'create-user', path: 'id', confirmed: true, creates: true });
  });

  it.each([
    [{ data: { id: 1 } }, 'data.id'],
    [{ data: { user: { id: 1 } } }, 'data.user.id'],
    [{ user: { uuid: 'x' } }, 'user.uuid'],
    [{ userId: 1 }, 'userId'],
    [{ user_id: 1, team_id: 2 }, 'user_id'],
    [{ team: { id: 3 }, id: 1 }, 'id'],
  ])('finds the id in %o', (body, path) => {
    const c = build([collection([savedRequest('a', 'Create user', 'POST', '{{baseUrl}}/users', {}, returns(body, 201)), savedRequest('b', 'Get user', 'GET', '{{baseUrl}}/users/{{id}}')])]);
    expect(suppliers(c, 'get-user', 'id')).toEqual([`create-user:${path}`]);
  });

  it.each([
    [[{ id: 1 }], '[0].id'],
    [{ items: [{ id: 1 }], total: 1 }, 'items[0].id'],
    [{ data: { users: [{ id: 1, team: { id: 2 } }] } }, 'data.users[0].id'],
  ])('reads lists: %o', (body, path) => {
    const c = build([collection([savedRequest('a', 'List users', 'GET', '{{baseUrl}}/users', {}, returns(body)), savedRequest('b', 'Get user', 'GET', '{{baseUrl}}/users/{{userId}}')])]);
    expect(suppliers(c, 'get-user', 'userId')).toEqual([`list-users:${path}`]);
  });

  it('prefers the request that creates the thing over one that lists or mentions it', () => {
    const c = build([shopCollection()], demoVariables());
    expect(suppliers(c, 'get-user', 'userId')).toEqual(['register-user:id', 'log-in:user.id']);
    expect(suppliers(c, 'place-order', 'productId')).toEqual(['list-products:items[0].id']);
    expect(suppliers(c, 'delete-order', 'orderId')).toEqual(['place-order:id']);
    expect(suppliers(c, 'log-in', 'email')[0]).toBe('register-user:email');
  });

  it('keeps ids of different things apart', () => {
    const c = build([trackerCollection()], demoVariables());
    expect(suppliers(c, 'get-task', 'id')).toEqual(['create-task:data.id']);
    expect(suppliers(c, 'delete-project', 'id')[0]).toBe('create-project:data.id');
    expect(suppliers(c, 'create-task', 'project_id')).not.toContain('create-task:data.projectId');
    expect(suppliers(c, 'add-comment', 'task_id')).toEqual(['create-task:data.id']);
  });

  it.each([
    ['access_token', { access_token: 'a', refresh_token: 'b' }, 'access_token'],
    ['token', { data: { token: 'a' } }, 'data.token'],
    ['authToken', { tokens: { access: 'a', refresh: 'b' } }, 'tokens.access'],
    ['refreshToken', { access_token: 'a', refresh_token: 'b' }, 'refresh_token'],
    ['jwt', { accessToken: 'a' }, 'accessToken'],
  ])('sends the login token into bearer auth inherited from the collection: {{%s}}', (name, body, path) => {
    const c = build([collection([savedRequest('a', 'Log in', 'POST', '{{baseUrl}}/login', { auth: { type: 'none' } }, returns(body)), savedRequest('b', 'Me', 'GET', '{{baseUrl}}/me')], { auth: { type: 'bearer', token: `{{${name}}}` } })]);
    const need = c.entries[1].needs.find((n) => n.name === name)!;
    expect(need.place).toBe('auth');
    expect(need.suppliers).toMatchObject([{ key: 'log-in', path, creates: true }]);
    expect(c.entries[0].needs).toEqual([]);
  });

  it('never offers a refresh or reset token as an access token, or a page cursor as either', () => {
    const c = build([collection([savedRequest('a', 'List', 'GET', '{{baseUrl}}/things', { auth: { type: 'none' } }, returns({ refresh_token: 'x', next_page_token: 'y', resetToken: 'z' })), savedRequest('b', 'Me', 'GET', '{{baseUrl}}/me', { auth: { type: 'bearer', token: '{{token}}' } })])]);
    expect(suppliers(c, 'me', 'token')).toEqual([]);
  });

  it('guesses from convention when a response was never seen, and says so', () => {
    const c = build([collection([savedRequest('a', 'Create user', 'POST', '{{baseUrl}}/users'), savedRequest('l', 'Login', 'POST', '{{baseUrl}}/login'), savedRequest('b', 'Get user', 'GET', '{{baseUrl}}/users/{{id}}', { auth: { type: 'bearer', token: '{{token}}' } })])]);
    expect(suppliers(c, 'get-user', 'id')).toEqual(['create-user:id?']);
    expect(suppliers(c, 'get-user', 'token')).toEqual(['login:token?']);
  });

  it('does not match on names every API uses', () => {
    const c = build([collection([savedRequest('a', 'List', 'GET', '{{baseUrl}}/orders', {}, returns({ page: 1, limit: 2, status: 'x' })), savedRequest('b', 'Search', 'GET', '{{baseUrl}}/users?page={{page}}&limit={{limit}}&status={{status}}')])]);
    expect(c.entries[1].needs.flatMap((n) => n.suppliers)).toEqual([]);
  });
});

describe('what is known already', () => {
  it('reads the environment, scope, scripts and vault by name', () => {
    const c = buildCatalogue({
      collections: [
        collection([savedRequest('a', 'A', 'GET', '{{baseUrl}}/a/{{fromEnv}}/{{fromScope}}/{{empty}}/{{none}}/{{scripted}}/{{vault.key}}/{{$guid}}', { preRequestScript: "pm.variables.set('scripted', 1)" })], { variables: [row('fromScope', '1')] }),
      ],
      globals: [row('empty', '')],
      environment: [row('fromEnv', '1')],
      extra: ['vault.key'],
    });
    expect(Object.fromEntries(c.entries[0].needs.map((n) => [n.name, n.value]))).toEqual({ fromEnv: 'set', fromScope: 'set', empty: 'empty', none: 'none', scripted: 'script' });
    expect(c.entries[0].unsetHost).toEqual(['baseUrl']);
    expect(c.hostVariables.has('baseurl')).toBe(true);
  });

  it('leaves out a variable that also picks the host', () => {
    expect(build([collection([savedRequest('a', 'A', 'GET', 'https://{{tenant}}.x.test/{{tenant}}/{{id}}')])]).entries[0].needs.map((n) => n.name)).toEqual(['id']);
  });

  it('skips WebSocket and event stream requests', () => {
    expect(build([collection([savedRequest('a', 'WS', 'GET', 'ws://x', { protocol: 'ws' })])]).entries).toEqual([]);
  });
});

describe('shapes', () => {
  const item = savedRequest('a', 'A', 'GET', 'x');
  it('follows refs, allOf, and schemas that contain themselves', () => {
    const node = { type: 'object', properties: { id: { type: 'string' }, parent: { $ref: '#/components/schemas/Node' }, children: { type: 'array', items: { $ref: '#/components/schemas/Node' } } } };
    const spec = {
      openapi: '3.1.0',
      paths: { '/nodes/{id}': { get: { responses: { '2XX': { content: { 'application/json': { schema: { allOf: [{ $ref: '#/components/schemas/Node' }, { type: 'object', properties: { extra: { type: ['string', 'null'] } } }] } } } } } } } },
      components: { schemas: { Node: node } },
    };
    const shape = shapeOfResponse(item, '/nodes/{{id}}', spec);
    expect(shape.source).toBe('spec');
    expect([...shape.fields.get('extra')!]).toEqual(['string', 'null']);
    expect(shape.fields.has('children[0].parent.id')).toBe(true);
  });

  it('uses history, successful responses only', () => {
    const shape = shapeOfResponse(item, '/a', undefined, [{ status: 500, body: { error: 'x' } }, { status: 200, body: '{"ok":true}' }]);
    expect(shape).toMatchObject({ source: 'history', statuses: [200] });
    expect([...shape.fields.keys()]).toEqual(['', 'ok']);
  });

  it('drops keys that are data', () => {
    const shape = shapeOfResponse(item, '/a', undefined, [{ status: 200, body: { byEmail: { 'ada@example.com': { n: 1 } }, 'b7d1f0a2-0000-4000-8000-000000000001': 1, '1024': 2, fine: 1 } }]);
    expect([...shape.fields.keys()]).toEqual(['', 'byEmail', 'fine']);
    expect(shape.open).toBe(true);
  });

  it('takes many entries of one shape for a map, and leaves its keys out', () => {
    const people = Object.fromEntries(['ada', 'grace', 'alan', 'linus', 'radia'].map((n) => [n, { role: 'admin' }]));
    expect([...shapeOfResponse(item, '/a', undefined, [{ status: 200, body: { people } }]).fields.keys()]).toEqual(['', 'people']);
  });

  it('says confirmed, unconfirmed or missing', () => {
    const shape = shapeOfResponse(item, '/a', undefined, [{ status: 200, body: { data: { items: [{ id: 1 }], empty: [] } } }]);
    expect(['data.items[3].id', '$.data.items[*].id', 'data.empty[0].id', 'data.nope', 'nope.id'].map((p) => pathState(shape, p))).toEqual(['confirmed', 'confirmed', 'unconfirmed', 'missing', 'missing']);
    expect(pathState(shapeOfResponse(item, '/a'), 'id')).toBe('unconfirmed');
    expect(normalizePath("$['data'].items[-1].id")).toBe('data.items[0].id');
  });
});

describe('fitting the prompt', () => {
  it('hides the host, fixed ids and query values', () => {
    expect(publicUrl('https://user:pw@internal.acme.test/v1/users/4711/x?api_key=SECRET&page={{page}}')).toBe('/v1/users/[fixed]/x?api_key&page={{page}}');
    expect(publicUrl('{{baseUrl}}/users/{{id}}')).toBe('/users/{{id}}');
    expect(publicUrl('{{baseUrl}}')).toBe('/');
  });

  it('keeps the best 60 and what they depend on', () => {
    const noise = Array.from({ length: 200 }, (_, i) => savedRequest(`n${i}`, `Get report ${i}`, 'GET', `{{baseUrl}}/reports-${i}`));
    const c = build([collection(noise), shopCollection()], demoVariables());
    const { entries, omitted } = selectEntries(c, 'Cancel an order and then clean up', 60);
    expect(entries).toHaveLength(60);
    expect(omitted).toBe(150);
    const keys = entries.map((e) => e.key);
    // Nobody said "register" or "log in", but orders need a user and a token.
    expect(keys).toEqual(expect.arrayContaining(['cancel-order', 'place-order', 'delete-order', 'register-user', 'log-in']));
  });

  it('gives every request its own key', () => {
    const c = build([collection([savedRequest('a', 'Get user', 'GET', 'x'), savedRequest('b', 'get-user', 'GET', 'x'), savedRequest('c', '取得', 'GET', 'x')])]);
    expect(c.entries.map((e) => e.key)).toEqual(['get-user', 'get-user-2', 'request']);
  });
});
