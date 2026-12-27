/** Two small workspaces for tests and `scripts/eval-flows.mjs`: one described by a spec, one only by saved examples. */
import type { ApiRequest, Collection, HttpMethod, KeyValueItem, RequestItem, Workspace } from '../../types';

let rowId = 1;
export const row = (key: string, value: string): KeyValueItem => ({ id: rowId++, key, value, enabled: true });

export const savedRequest = (id: string, name: string, method: HttpMethod, url: string, extra: Partial<ApiRequest> = {}, item: Partial<RequestItem> = {}): RequestItem => ({
  id,
  type: 'request',
  name,
  request: { method, url, queryParams: [], headers: [], auth: { type: 'inherit' }, body: { type: 'none' }, settings: { sslVerification: true, followRedirects: true }, ...extra },
  responses: [],
  ...item,
});

const json = (value: string): Partial<ApiRequest> => ({ body: { type: 'json', jsonBody: value } });
const schema = (properties: Record<string, unknown>) => ({ type: 'object', properties });
const answers = (status: number, body?: unknown) => ({ responses: { [status]: { description: '', ...(body ? { content: { 'application/json': { schema: body } } } : {}) } } });

const user = schema({ id: { type: 'integer' }, email: { type: 'string' }, createdAt: { type: 'string' } });
const order = schema({ id: { type: 'string' }, status: { type: 'string' }, total: { type: 'number' }, customer: schema({ id: { type: 'integer' } }) });
const product = schema({ id: { type: 'integer' }, name: { type: 'string' }, price: { type: 'number' } });

export const shopCollection = (): Collection => ({
  id: 'c-shop',
  type: 'collection',
  name: 'Shop API',
  auth: { type: 'bearer', token: '{{token}}' },
  openapi: {
    spec: {
      openapi: '3.0.0',
      paths: {
        '/users': { post: answers(201, { $ref: '#/components/schemas/User' }) },
        '/users/{id}': { get: answers(200, { $ref: '#/components/schemas/User' }), patch: answers(200, { $ref: '#/components/schemas/User' }), delete: answers(204) },
        '/auth/login': { post: answers(200, schema({ access_token: { type: 'string' }, refresh_token: { type: 'string' }, expires_in: { type: 'integer' }, user })) },
        '/products': { get: answers(200, schema({ items: { type: 'array', items: product }, total: { type: 'integer' } })) },
        '/orders': { post: answers(201, order) },
        '/orders/{id}': { get: answers(200, order), delete: answers(204) },
        '/orders/{id}/cancel': { post: answers(200, order) },
      },
      components: { schemas: { User: user } },
    },
  },
  children: [
    {
      id: 'f-users',
      type: 'folder',
      name: 'Users',
      children: [
        savedRequest('r-register', 'Register user', 'POST', '{{baseUrl}}/users', { auth: { type: 'none' }, ...json('{ "email": "flow-{{$guid}}@example.com", "password": "{{password}}" }') }),
        savedRequest('r-login', 'Log in', 'POST', '{{baseUrl}}/auth/login', { auth: { type: 'none' }, ...json('{ "email": "{{email}}", "password": "{{password}}" }') }),
        savedRequest('r-get-user', 'Get user', 'GET', '{{baseUrl}}/users/{{userId}}'),
        savedRequest('r-update-user', 'Update user', 'PATCH', '{{baseUrl}}/users/{{userId}}', json('{ "email": "changed-{{$guid}}@example.com" }')),
        savedRequest('r-delete-user', 'Delete user', 'DELETE', '{{baseUrl}}/users/{{userId}}'),
      ],
    },
    {
      id: 'f-orders',
      type: 'folder',
      name: 'Orders',
      children: [
        savedRequest('r-products', 'List products', 'GET', '{{baseUrl}}/products'),
        savedRequest('r-place-order', 'Place order', 'POST', '{{baseUrl}}/orders', json('{ "userId": {{userId}}, "productId": {{productId}} }')),
        savedRequest('r-get-order', 'Get order', 'GET', '{{baseUrl}}/orders/{{orderId}}'),
        savedRequest('r-cancel-order', 'Cancel order', 'POST', '{{baseUrl}}/orders/{{orderId}}/cancel'),
        savedRequest('r-delete-order', 'Delete order', 'DELETE', '{{baseUrl}}/orders/{{orderId}}'),
      ],
    },
  ],
});

const example = (status: number, body: unknown): Partial<RequestItem> => ({ examples: [{ id: 'e', name: 'Example', status, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }] });
const project = { data: { id: 'b7d1f0a2-0000-4000-8000-000000000001', name: 'Website' } };
const task = { data: { id: 41, title: 'Write copy', done: false, projectId: 'b7d1f0a2-0000-4000-8000-000000000001' } };

/** Uses `:id`, `{{id}}` and snake case, wraps everything in `data`, and has no spec. */
export const trackerCollection = (): Collection => ({
  id: 'c-tracker',
  type: 'collection',
  name: 'Tracker',
  children: [
    savedRequest('t-create-project', 'Create project', 'POST', '{{trackerUrl}}/api/v1/projects', { headers: [row('X-Api-Key', '{{apiKey}}')], ...json('{ "name": "Flow test" }') }, example(201, project)),
    savedRequest('t-list-projects', 'List projects', 'GET', '{{trackerUrl}}/api/v1/projects', { headers: [row('X-Api-Key', '{{apiKey}}')] }, example(200, { data: [project.data], next_page_token: null })),
    savedRequest('t-get-project', 'Get project', 'GET', '{{trackerUrl}}/api/v1/projects/:id', { headers: [row('X-Api-Key', '{{apiKey}}')] }, example(200, project)),
    savedRequest('t-rename-project', 'Rename project', 'PUT', '{{trackerUrl}}/api/v1/projects/:id', { headers: [row('X-Api-Key', '{{apiKey}}')], ...json('{ "name": "Renamed" }') }, example(200, project)),
    savedRequest('t-delete-project', 'Delete project', 'DELETE', '{{trackerUrl}}/api/v1/projects/:id', { headers: [row('X-Api-Key', '{{apiKey}}')] }),
    savedRequest('t-create-task', 'Create task', 'POST', '{{trackerUrl}}/api/v1/projects/{{project_id}}/tasks', { headers: [row('X-Api-Key', '{{apiKey}}')], ...json('{ "title": "Write copy" }') }, example(201, task)),
    savedRequest('t-get-task', 'Get task', 'GET', '{{trackerUrl}}/api/v1/tasks/{{id}}', { headers: [row('X-Api-Key', '{{apiKey}}')] }, example(200, task)),
    savedRequest('t-complete-task', 'Complete task', 'PATCH', '{{trackerUrl}}/api/v1/tasks/{{id}}', { headers: [row('X-Api-Key', '{{apiKey}}')], ...json('{ "done": true }') }, example(200, { data: { ...task.data, done: true } })),
    savedRequest('t-delete-task', 'Delete task', 'DELETE', '{{trackerUrl}}/api/v1/tasks/{{id}}', { headers: [row('X-Api-Key', '{{apiKey}}')] }),
    savedRequest('t-add-comment', 'Add comment', 'POST', '{{trackerUrl}}/api/v1/tasks/{{task_id}}/comments', { headers: [row('X-Api-Key', '{{apiKey}}')], ...json('{ "text": "Looks good" }') }, example(201, { data: { id: 9, text: 'Looks good' } })),
  ],
});

export const demoVariables = (url = 'http://localhost:4000'): KeyValueItem[] => [row('baseUrl', url), row('trackerUrl', url), row('password', 'correct-horse-battery'), row('apiKey', 'demo-api-key'), row('token', '')];

export const fixtureWorkspace = (collections = [shopCollection(), trackerCollection()], url?: string): Workspace => ({
  id: 'w',
  name: 'Fixtures',
  collections,
  globals: [],
  environments: [{ id: 'e-local', name: 'Local', variables: demoVariables(url) }],
  activeEnvironmentId: 'e-local',
  flows: [],
});
