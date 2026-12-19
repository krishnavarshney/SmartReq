import { describe, it, expect } from 'vitest';
import {
  detectImportFormat,
  exampleFromSchema,
  MAX_EXAMPLE_ARRAY_ITEMS,
  MAX_EXAMPLE_NODES,
  MAX_EXAMPLE_STRING_LENGTH,
  openApiToCollection,
  parseOpenApiSpec,
} from './openapi';
import { parsePostmanCollection } from './postman';

const spec = {
  openapi: '3.0.0',
  info: { title: 'Pets', version: '1' },
  servers: [{ url: 'https://api.example.com/{version}', variables: { version: { default: 'v1' } } }],
  paths: {
    '/pets/{petId}': {
      parameters: [{ name: 'petId', in: 'path', required: true, schema: { type: 'string' } }],
      get: { tags: ['pets'], summary: 'Get pet', parameters: [{ name: 'expand', in: 'query', schema: { type: 'string', default: 'owner' } }] },
    },
    '/pets': {
      post: {
        tags: ['pets'],
        operationId: 'createPet',
        requestBody: { content: { 'application/json': { schema: { $ref: '#/components/schemas/Pet' } } } },
      },
    },
    '/health': { get: { summary: 'Health' } },
  },
  components: { schemas: { Pet: { type: 'object', properties: { name: { type: 'string', example: 'Rex' }, age: { type: 'integer' } } } } },
};

describe('detectImportFormat', () => {
  it('recognizes each format', () => {
    expect(detectImportFormat('curl https://x.dev')).toBe('curl');
    expect(detectImportFormat(JSON.stringify(spec))).toBe('openapi');
    expect(detectImportFormat('openapi: 3.0.0\ninfo:\n  title: x')).toBe('openapi');
    expect(detectImportFormat(JSON.stringify({ info: { name: 'x' }, item: [] }))).toBe('postman');
    expect(detectImportFormat(JSON.stringify({ name: 'Prod', _postman_variable_scope: 'environment', values: [] }))).toBe('postman-environment');
    expect(detectImportFormat(JSON.stringify({ name: 'Globals', _postman_variable_scope: 'globals', values: [] }))).toBe('postman-globals');
    expect(detectImportFormat('hello')).toBe('unknown');
  });
});

describe('openApiToCollection', () => {
  it('groups by tag, resolves servers, path params and bodies', () => {
    const c = openApiToCollection(spec);
    expect(c.name).toBe('Pets');
    const folder = c.children[0];
    expect(folder.type === 'folder' && folder.name).toBe('pets');
    if (folder.type !== 'folder') throw new Error('expected folder');
    const get = folder.children[0];
    const post = folder.children[1];
    if (get.type !== 'request' || post.type !== 'request') throw new Error('expected requests');
    expect(get.request.url).toBe('https://api.example.com/v1/pets/{{petId}}');
    expect(get.request.queryParams.map((q) => [q.key, q.value])).toEqual([['expand', 'owner']]);
    expect(post.name).toBe('createPet');
    expect(JSON.parse(post.request.body.jsonBody ?? '')).toEqual({ name: 'Rex', age: 0 });
    expect(c.children[1].name).toBe('Health');
  });

  it('rejects non-OpenAPI documents', () => {
    expect(() => openApiToCollection({ hello: 1 })).toThrow(/not an OpenAPI/);
  });

  it('parses YAML text without network access', async () => {
    const yaml = `openapi: 3.0.0\ninfo:\n  title: Yaml API\n  version: '1'\nservers:\n  - url: https://y.dev\npaths:\n  /a:\n    get:\n      summary: A\n`;
    const c = await parseOpenApiSpec(yaml);
    expect(c.name).toBe('Yaml API');
    expect(c.children[0].type === 'request' && c.children[0].request.url).toBe('https://y.dev/a');
  });

  it('bounds generated request body examples for huge minLength and minItems', () => {
    const hugeSpec = {
      openapi: '3.0.0',
      info: { title: 'Huge', version: '1' },
      paths: {
        '/huge': {
          post: {
            requestBody: {
              content: {
                'application/json': {
                  schema: {
                    type: 'object',
                    properties: {
                      text: { type: 'string', minLength: 2_000_000 },
                      items: { type: 'array', minItems: 200_000, items: { type: 'string' } },
                    },
                  },
                },
              },
            },
          },
        },
      },
    };
    const c = openApiToCollection(hugeSpec);
    const req = c.children[0];
    if (req.type !== 'request') throw new Error('expected request');
    const body = JSON.parse(req.request.body.jsonBody ?? '');
    expect(body.text.length).toBe(MAX_EXAMPLE_STRING_LENGTH);
    expect(body.items.length).toBe(MAX_EXAMPLE_ARRAY_ITEMS);
  });
});

describe('exampleFromSchema bounds', () => {
  const countNodes = (v: unknown): number => {
    if (Array.isArray(v)) return 1 + v.reduce((sum, item) => sum + countNodes(item), 0);
    if (v && typeof v === 'object') return 1 + Object.values(v).reduce((sum, val) => sum + countNodes(val), 0);
    return 1;
  };

  it('clamps huge minLength and minItems while preserving normal bounds', () => {
    expect(exampleFromSchema({}, { type: 'string', minLength: 2_000_000 }).length).toBe(MAX_EXAMPLE_STRING_LENGTH);
    expect(exampleFromSchema({}, { type: 'array', minItems: 200_000, items: { type: 'string' } }).length).toBe(MAX_EXAMPLE_ARRAY_ITEMS);
    expect(exampleFromSchema({}, { type: 'string', minLength: 10 })).toBe('stringxxxx');
    expect(exampleFromSchema({}, { type: 'string', maxLength: 3 })).toBe('str');
    expect(exampleFromSchema({}, { type: 'array', minItems: 3, items: { type: 'integer' } })).toEqual([0, 0, 0]);
  });

  it('enforces total node budget across nested minItems arrays and wide objects', () => {
    const nested = {
      type: 'array',
      minItems: 50,
      items: {
        type: 'array',
        minItems: 50,
        items: {
          type: 'array',
          minItems: 50,
          items: { type: 'string' },
        },
      },
    };
    const value = exampleFromSchema({}, nested);
    expect(countNodes(value)).toBeLessThanOrEqual(MAX_EXAMPLE_NODES);
    expect(JSON.stringify(value).length).toBeLessThan(10_000);

    const wideProps: Record<string, { type: string }> = {};
    for (let i = 0; i < 500; i++) wideProps[`p${i}`] = { type: 'string' };
    const wideObj = exampleFromSchema({}, { type: 'object', properties: wideProps });
    expect(Object.keys(wideObj).length).toBeLessThanOrEqual(MAX_EXAMPLE_NODES);
  });

  it('handles non-finite and negative length/item bounds safely', () => {
    expect(exampleFromSchema({}, { type: 'string', minLength: Infinity })).toBe('string');
    expect(exampleFromSchema({}, { type: 'string', minLength: NaN })).toBe('string');
    expect(exampleFromSchema({}, { type: 'string', minLength: -10 })).toBe('string');
    expect(exampleFromSchema({}, { type: 'string', maxLength: -5 })).toBe('');
    expect(exampleFromSchema({}, { type: 'string', maxLength: Infinity })).toBe('string');
    expect(exampleFromSchema({}, { type: 'array', minItems: Infinity, items: { type: 'string' } })).toEqual(['string']);
    expect(exampleFromSchema({}, { type: 'array', minItems: NaN, items: { type: 'string' } })).toEqual(['string']);
    expect(exampleFromSchema({}, { type: 'array', minItems: -5, items: { type: 'string' } })).toEqual(['string']);
    expect(exampleFromSchema({}, { type: 'array', maxItems: -1, items: { type: 'string' } })).toEqual([]);
  });
});

describe('parsePostmanCollection', () => {
  it('converts folders, urls, headers, bodies, auth and variables', () => {
    const { collection } = parsePostmanCollection({
      info: { name: 'PM', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
      auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{token}}' }] },
      variable: [{ key: 'baseUrl', value: 'https://pm.dev' }],
      item: [
        {
          name: 'Users',
          item: [
            {
              name: 'Create',
              request: {
                method: 'POST',
                header: [{ key: 'X-A', value: '1' }, { key: 'X-Off', value: '2', disabled: true }],
                url: { raw: '{{baseUrl}}/users?x=1', query: [{ key: 'x', value: '1' }] },
                body: { mode: 'raw', raw: '{"a":1}' },
              },
            },
          ],
        },
        { name: 'Ping', request: 'https://pm.dev/ping?y=2' },
      ],
    });
    expect(collection.name).toBe('PM');
    expect(collection.variables?.map((v) => v.key)).toEqual(['baseUrl']);
    expect(collection.auth).toEqual({ type: 'bearer', token: '{{token}}' });
    const folder = collection.children[0];
    if (folder.type !== 'folder') throw new Error('expected folder');
    const create = folder.children[0];
    if (create.type !== 'request') throw new Error('expected request');
    expect(create.request.method).toBe('POST');
    expect(create.request.url).toBe('{{baseUrl}}/users');
    expect(create.request.queryParams[0].key).toBe('x');
    expect(create.request.headers.find((h) => h.key === 'X-Off')?.enabled).toBe(false);
    expect(create.request.body).toEqual({ type: 'json', jsonBody: '{"a":1}' });
    // No auth of its own: it inherits the collection's instead of getting a copy.
    expect(create.request.auth).toEqual({ type: 'inherit' });
    const ping = collection.children[1];
    expect(ping.type === 'request' && ping.request.url).toBe('https://pm.dev/ping');
  });

  it('rejects other JSON', () => {
    expect(() => parsePostmanCollection({ foo: 1 })).toThrow(/not a Postman/);
  });
});

describe('parsePostmanCollection edge cases', () => {
  it('keeps folder auth on the folder and maps noauth to No auth', () => {
    const { collection } = parsePostmanCollection({
      info: { name: 'f' },
      item: [{ name: 'Admin', auth: { type: 'basic', basic: [{ key: 'username', value: 'a' }] }, item: [{ name: 'open', request: { method: 'GET', url: 'https://x.com', auth: { type: 'noauth' } } }] }],
    });
    const folder = collection.children[0];
    if (folder.type !== 'folder') throw new Error('expected folder');
    expect(folder.auth).toMatchObject({ type: 'basic', basicUser: 'a' });
    expect(folder.children[0].type === 'request' && folder.children[0].request.auth).toEqual({ type: 'none' });
  });

  it('reads v2.0 object-shaped auth', () => {
    const { collection } = parsePostmanCollection({
      info: { name: 'v2', schema: 'https://schema.getpostman.com/json/collection/v2.0.0/collection.json' },
      auth: { type: 'bearer', bearer: { token: 'abc' } },
      item: [{ name: 'r', request: { method: 'GET', url: 'https://x.com/a' } }],
    });
    expect(collection.auth).toMatchObject({ type: 'bearer', token: 'abc' });
  });

  it('does not throw on a lone % in a query string', () => {
    const { collection } = parsePostmanCollection({
      info: { name: 'pct' },
      item: [{ name: 'r', request: { method: 'GET', url: 'https://x.com/a?pct=100%' } }],
    });
    const req = collection.children[0];
    expect(req.type === 'request' && req.request.queryParams[0].value).toBe('100%');
  });
});
