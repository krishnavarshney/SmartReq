import { describe, it, expect } from 'vitest';
import { detectImportFormat, openApiToCollection, parseOpenApiSpec } from './openapi';
import { mergeVariables, parsePostmanCollection, parsePostmanEnvironment, parsePostmanGlobals } from './postman';
import { runPreRequestScript, runTestScript } from './scripting';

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

  it('returns ImportResult with environments and warnings arrays', () => {
    const result = parsePostmanCollection({
      info: { name: 'Simple' },
      item: [{ name: 'Get', request: { method: 'GET', url: 'https://x.com', auth: { type: 'noauth' } } }],
    });
    expect(result.environments).toEqual([]);
    expect(result.warnings).toEqual([]);
  });

  it('maps OAuth2 auth for both v2.1 array and v2.0 object formats', () => {
    const v21 = parsePostmanCollection({
      info: { name: 'OAuth v2.1', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
      item: [
        {
          name: 'Auth Code',
          request: {
            method: 'GET',
            url: 'https://x.com/a',
            auth: {
              type: 'oauth2',
              oauth2: [
                { key: 'grant_type', value: 'authorization_code_with_pkce' },
                { key: 'accessToken', value: 'tok-1' },
                { key: 'accessTokenUrl', value: 'https://auth.x.com/token' },
                { key: 'authUrl', value: 'https://auth.x.com/authorize' },
                { key: 'clientId', value: 'cid-1' },
                { key: 'clientSecret', value: 'sec-1' },
                { key: 'scope', value: 'read write' },
                { key: 'redirect_uri', value: 'https://app.x.com/cb' },
              ],
            },
          },
        },
        {
          name: 'Password',
          request: {
            method: 'GET',
            url: 'https://x.com/b',
            auth: {
              type: 'oauth2',
              oauth2: {
                grant_type: 'password_credentials',
                accessTokenUrl: 'https://auth.x.com/token',
                clientId: 'cid-2',
                username: 'alice',
                password: 'pw',
              },
            },
          },
        },
      ],
    });
    expect(v21.warnings).toEqual([]);
    const r1 = v21.collection.children[0];
    const r2 = v21.collection.children[1];
    if (r1.type !== 'request' || r2.type !== 'request') throw new Error('expected requests');
    expect(r1.request.auth).toEqual({
      type: 'oauth2',
      oauth2: {
        grantType: 'authorization_code',
        accessToken: 'tok-1',
        accessTokenUrl: 'https://auth.x.com/token',
        authUrl: 'https://auth.x.com/authorize',
        clientId: 'cid-1',
        clientSecret: 'sec-1',
        scope: 'read write',
        callbackUrl: 'https://app.x.com/cb',
      },
    });
    expect(r2.request.auth).toEqual({
      type: 'oauth2',
      oauth2: {
        grantType: 'password_credentials',
        accessTokenUrl: 'https://auth.x.com/token',
        clientId: 'cid-2',
        username: 'alice',
        password: 'pw',
      },
    });
  });

  it('maps JWT auth when token is present and warns when signing params require manual setup', () => {
    const withToken = parsePostmanCollection({
      info: { name: 'JWT Token' },
      item: [
        {
          name: 'Pre-signed',
          request: { method: 'GET', url: 'https://x.com', auth: { type: 'jwt', jwt: [{ key: 'token', value: 'eyJ.abc.def' }] } },
        },
      ],
    });
    const req1 = withToken.collection.children[0];
    if (req1.type !== 'request') throw new Error('expected request');
    expect(req1.request.auth).toEqual({ type: 'jwt', token: 'eyJ.abc.def' });
    expect(withToken.warnings).toEqual([]);

    const signingOnly = parsePostmanCollection({
      info: { name: 'JWT Signing' },
      item: [
        {
          name: 'Dynamic',
          request: {
            method: 'GET',
            url: 'https://x.com',
            auth: { type: 'jwt', jwt: { secret: 'shh', payload: '{"sub":"1"}', algorithm: 'HS256' } },
          },
        },
      ],
    });
    const req2 = signingOnly.collection.children[0];
    if (req2.type !== 'request') throw new Error('expected request');
    expect(req2.request.auth).toEqual({ type: 'none' });
    expect(signingOnly.warnings.some((w) => /JWT/i.test(w))).toBe(true);
  });

  it('warns on unsupported auth types and skipped file form-data fields', () => {
    const result = parsePostmanCollection({
      info: { name: 'Legacy' },
      item: [
        {
          name: 'Upload',
          request: {
            method: 'POST',
            url: 'https://x.com/upload',
            auth: { type: 'awsv4', awsv4: [{ key: 'accessKey', value: 'AKIA' }] },
            body: {
              mode: 'formdata',
              formdata: [
                { key: 'title', value: 'doc', type: 'text' },
                { key: 'file1', src: '/a.txt', type: 'file' },
                { key: 'file2', src: '/b.txt', type: 'file' },
              ],
            },
          },
        },
        {
          name: 'Digest',
          request: { method: 'GET', url: 'https://x.com/d', auth: { type: 'digest', digest: [] } },
        },
      ],
    });
    const upload = result.collection.children[0];
    if (upload.type !== 'request') throw new Error('expected request');
    expect(upload.request.auth).toEqual({ type: 'none' });
    expect(upload.request.body.type).toBe('form-data');
    expect(upload.request.body.formData?.map((f) => f.key)).toEqual(['title']);
    expect(result.warnings.some((w) => w.includes('awsv4') && w.includes('digest'))).toBe(true);
    expect(result.warnings.some((w) => w.includes('2 file form-data fields skipped'))).toBe(true);
  });

  it('inherits collection and folder scripts in execution order and warns on copied and unsupported script APIs', () => {
    const result = parsePostmanCollection({
      info: { name: 'Scripts' },
      event: [
        { listen: 'prerequest', script: { exec: ['pm.variables.set("order", "c");'] } },
        { listen: 'test', script: { exec: ['pm.variables.set("tOrder", "c");'] } },
      ],
      item: [
        {
          name: 'Folder',
          event: [
            { listen: 'prerequest', script: { exec: ['pm.variables.set("order", pm.variables.get("order") + "f");'] } },
            { listen: 'test', script: { exec: ['pm.variables.set("tOrder", pm.variables.get("tOrder") + "f");'] } },
          ],
          item: [
            {
              name: 'Req',
              event: [
                { listen: 'prerequest', script: { exec: ['pm.variables.set("order", pm.variables.get("order") + "r");'] } },
                {
                  listen: 'test',
                  script: {
                    exec: [
                      'pm.variables.set("tOrder", pm.variables.get("tOrder") + "r");',
                      'pm.test("ok", () => pm.response.to.have.status(200));',
                      'if (false) { pm.sendRequest("https://x.com"); require("lodash"); }',
                    ],
                  },
                },
              ],
              request: { method: 'GET', url: 'https://x.com/items' },
            },
          ],
        },
      ],
    });

    const folder = result.collection.children[0];
    if (folder.type !== 'folder') throw new Error('expected folder');
    const req = folder.children[0];
    if (req.type !== 'request') throw new Error('expected request');

    expect(req.request.preRequestScript).toBeTruthy();
    expect(req.request.testScript).toBeTruthy();

    // Verify execution order via SmartReq's real script engine: collection -> folder -> request.
    const preOut = runPreRequestScript(req.request.preRequestScript!, {
      method: 'GET',
      url: 'https://x.com/items',
      headers: [],
      variables: {},
    });
    expect(preOut.error).toBeUndefined();
    expect(preOut.variables.order).toBe('cfr');

    const testVars = { variables: {} as Record<string, string> };
    const testResults = runTestScript(
      req.request.testScript!,
      { status: 200, statusText: 'OK', headers: {}, body: '{}', duration: 5, size: { headers: 0, body: 2, total: 2 }, cookies: [], timing: {} },
      {},
      testVars
    );
    expect(testResults.every((r) => r.passed)).toBe(true);
    expect(testVars.variables.torder).toBe('cfr');

    expect(result.warnings.some((w) => /collection and folder scripts/i.test(w))).toBe(true);
    expect(result.warnings.some((w) => w.includes('pm.sendRequest') && w.includes('require()'))).toBe(true);
  });

  it('converts saved item.response entries into ResponseExample[]', () => {
    const result = parsePostmanCollection({
      info: { name: 'Examples' },
      item: [
        {
          name: 'Get User',
          request: { method: 'GET', url: 'https://x.com/users/1' },
          response: [
            {
              name: 'Success',
              status: 'OK',
              code: 200,
              header: [
                { key: 'Content-Type', value: 'application/json' },
                { key: 'X-Ignored', value: '1', disabled: true },
              ],
              body: '{"id":1}',
            },
            {
              status: 'Not Found',
              code: 404,
              header: { 'Content-Type': 'text/plain' },
              body: 'missing',
            },
          ],
        },
      ],
    });
    const req = result.collection.children[0];
    if (req.type !== 'request') throw new Error('expected request');
    expect(req.examples).toHaveLength(2);
    expect(req.examples?.[0]).toMatchObject({
      name: 'Success',
      status: 200,
      headers: { 'Content-Type': 'application/json' },
      body: '{"id":1}',
    });
    expect(req.examples?.[1]).toMatchObject({
      name: '404 Not Found',
      status: 404,
      headers: { 'Content-Type': 'text/plain' },
      body: 'missing',
    });
  });
});

describe('parsePostmanEnvironment and parsePostmanGlobals', () => {
  it('parses Postman Environment JSON with enabled flags', () => {
    const env = parsePostmanEnvironment({
      name: 'Staging',
      _postman_variable_scope: 'environment',
      values: [
        { key: 'baseUrl', value: 'https://staging.dev', enabled: true },
        { key: 'debug', value: '1', enabled: false },
        { key: '', value: 'ignored', enabled: true },
      ],
    });
    expect(env.name).toBe('Staging');
    expect(env.variables.map(({ key, value, enabled }) => ({ key, value, enabled }))).toEqual([
      { key: 'baseUrl', value: 'https://staging.dev', enabled: true },
      { key: 'debug', value: '1', enabled: false },
    ]);
    expect(() => parsePostmanEnvironment({ _postman_variable_scope: 'globals', values: [] })).toThrow(/not a Postman environment/);
  });

  it('parses Postman Globals JSON and merges into existing globals without losing keys', () => {
    const incoming = parsePostmanGlobals({
      name: 'Globals',
      _postman_variable_scope: 'globals',
      values: [
        { key: 'apiVersion', value: 'v2', enabled: true },
        { key: 'orgId', value: 'acme', enabled: false },
      ],
    });
    expect(incoming.map(({ key, value, enabled }) => ({ key, value, enabled }))).toEqual([
      { key: 'apiVersion', value: 'v2', enabled: true },
      { key: 'orgId', value: 'acme', enabled: false },
    ]);

    const merged = mergeVariables(
      [
        { id: 1, key: 'existingOnly', value: 'keep-me', enabled: true },
        { id: 2, key: 'APIVERSION', value: 'v1', enabled: true },
      ],
      incoming
    );
    expect(merged.map(({ key, value, enabled }) => ({ key, value, enabled }))).toEqual([
      { key: 'existingOnly', value: 'keep-me', enabled: true },
      { key: 'apiVersion', value: 'v2', enabled: true },
      { key: 'orgId', value: 'acme', enabled: false },
    ]);
    expect(() => parsePostmanGlobals({ _postman_variable_scope: 'environment', values: [] })).toThrow(/not a Postman globals/);
  });
});
