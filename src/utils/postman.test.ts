import { describe, it, expect } from 'vitest';
import {
  countDuplicateGlobalKeys,
  formatPostmanReviewReport,
  mergeGlobalVariables,
  parsePostmanBundle,
  parsePostmanCollection,
  parsePostmanEnvironment,
  parsePostmanGlobals,
} from './postman';
import type { KeyValueItem } from '../types';

describe('Postman environment & globals parsers', () => {
  it('parses Postman Environment JSON preserving enabled flags', () => {
    const env = parsePostmanEnvironment({
      id: 'env-1',
      name: 'Staging',
      _postman_variable_scope: 'environment',
      values: [
        { key: 'baseUrl', value: 'https://staging.example.com', enabled: true },
        { key: 'debug', value: '1', enabled: false },
        { key: 'apiVersion', value: 'v2' },
      ],
    });
    expect(env.name).toBe('Staging');
    expect(env.variables.map((v) => [v.key, v.value, v.enabled])).toEqual([
      ['baseUrl', 'https://staging.example.com', true],
      ['debug', '1', false],
      ['apiVersion', 'v2', true],
    ]);
  });

  it('parses Postman Globals JSON', () => {
    const globals = parsePostmanGlobals({
      name: 'My Workspace Globals',
      _postman_variable_scope: 'globals',
      values: [
        { key: 'tenant', value: 'acme', enabled: true },
        { key: 'disabledVar', value: 'nope', enabled: false },
      ],
    });
    expect(globals.map((v) => [v.key, v.value, v.enabled])).toEqual([
      ['tenant', 'acme', true],
      ['disabledVar', 'nope', false],
    ]);
  });
});

describe('Postman scripts, auth, form-data files, and examples', () => {
  it('prepends inherited collection and folder scripts in execution order and flags unsupported pm.* APIs', () => {
    const result = parsePostmanCollection({
      info: { name: 'Orders API', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
      event: [
        { listen: 'prerequest', script: { exec: ['pm.variables.set("step", "1");'] } },
        { listen: 'test', script: { exec: ['pm.test("col test", () => {});'] } },
      ],
      item: [
        {
          name: 'Admin',
          event: [{ listen: 'prerequest', script: { exec: ['pm.environment.set("role", "admin");'] } }],
          item: [
            {
              name: 'Sync Orders',
              event: [
                {
                  listen: 'prerequest',
                  script: { exec: ['// pm.sendRequest in comment should be ignored', 'pm.sendRequest("https://auth.dev/token");'] },
                },
                {
                  listen: 'test',
                  script: { exec: ['pm.collectionVariables.set("lastId", "42");', 'pm.expect(pm.response.code).to.eql(200);'] },
                },
              ],
              request: { method: 'GET', url: 'https://api.dev/orders' },
            },
          ],
        },
      ],
    });

    const folder = result.collection.children[0];
    if (folder.type !== 'folder') throw new Error('expected folder');
    const req = folder.children[0];
    if (req.type !== 'request') throw new Error('expected request');

    const pre = req.request.preRequestScript ?? '';
    expect(pre.indexOf('Inherited from collection "Orders API"')).toBeGreaterThanOrEqual(0);
    expect(pre.indexOf('Inherited from folder "Admin"')).toBeGreaterThan(pre.indexOf('Inherited from collection "Orders API"'));
    expect(pre.indexOf('Request script')).toBeGreaterThan(pre.indexOf('Inherited from folder "Admin"'));

    const test = req.request.testScript ?? '';
    expect(test).toContain('pm.test("col test"');
    expect(test).toContain('pm.collectionVariables.set');

    expect(result.warnings.some((w) => w.category === 'script-inheritance' && w.scope === 'Orders API / Admin / Sync Orders')).toBe(true);
    const apiWarning = result.warnings.find((w) => w.category === 'script-api');
    expect(apiWarning).toBeDefined();
    expect(apiWarning?.message).toContain('pm.sendRequest');
    expect(apiWarning?.message).toContain('pm.collectionVariables');
    expect(result.stats.scripts).toBe(1);
  });

  it('maps OAuth2 (v2.1 & v2.0), JWT auth with signing warnings, unsupported auth warnings, and skipped form-data files', () => {
    const result = parsePostmanCollection({
      info: { name: 'Auth Suite', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
      auth: {
        type: 'oauth2',
        oauth2: [
          { key: 'grant_type', value: 'authorization_code_with_pkce' },
          { key: 'accessToken', value: '{{oauthToken}}' },
          { key: 'accessTokenUrl', value: 'https://idp.dev/token' },
          { key: 'authUrl', value: 'https://idp.dev/authorize' },
          { key: 'clientId', value: 'client-123' },
          { key: 'clientSecret', value: '{{clientSecret}}' },
          { key: 'scope', value: 'read write' },
          { key: 'redirect_uri', value: 'https://app.dev/cb' },
        ],
      },
      item: [
        {
          name: 'JWT Signed',
          request: {
            method: 'GET',
            url: 'https://api.dev/jwt',
            auth: {
              type: 'jwt',
              jwt: [
                { key: 'token', value: 'eyJ.pre.signed' },
                { key: 'algorithm', value: 'HS256' },
                { key: 'secret', value: 'super-secret' },
              ],
            },
          },
        },
        {
          name: 'AWS Signed',
          request: {
            method: 'POST',
            url: 'https://api.dev/upload',
            auth: { type: 'awsv4', awsv4: [{ key: 'accessKey', value: 'AKIA...' }] },
            body: {
              mode: 'formdata',
              formdata: [
                { key: 'title', value: 'Report', type: 'text' },
                { key: 'attachment', src: '/tmp/file.pdf', type: 'file' },
              ],
            },
          },
        },
      ],
    });

    expect(result.collection.auth).toEqual({
      type: 'oauth2',
      oauth2: {
        grantType: 'authorization_code',
        accessToken: '{{oauthToken}}',
        accessTokenUrl: 'https://idp.dev/token',
        authUrl: 'https://idp.dev/authorize',
        clientId: 'client-123',
        clientSecret: '{{clientSecret}}',
        scope: 'read write',
        callbackUrl: 'https://app.dev/cb',
      },
    });

    const jwtItem = result.collection.children[0];
    if (jwtItem.type !== 'request') throw new Error('expected request');
    expect(jwtItem.request.auth).toEqual({ type: 'jwt', token: 'eyJ.pre.signed' });

    const awsItem = result.collection.children[1];
    if (awsItem.type !== 'request') throw new Error('expected request');
    expect(awsItem.request.auth).toEqual({ type: 'none' });
    expect(awsItem.request.body.type).toBe('form-data');
    expect(awsItem.request.body.formData?.map((f) => f.key)).toEqual(['title']);

    const authWarnings = result.warnings.filter((w) => w.category === 'auth');
    expect(authWarnings).toHaveLength(2);
    expect(authWarnings[0].message).toContain('algorithm');
    expect(authWarnings[0].message).toContain('secret');
    expect(authWarnings[1].message).toContain('awsv4');

    const fileWarnings = result.warnings.filter((w) => w.category === 'form-file');
    expect(fileWarnings).toHaveLength(1);
    expect(fileWarnings[0].message).toContain('attachment');
  });

  it('converts Postman v2.0 object-shaped oauth2 and item.response into ResponseExample[]', () => {
    const result = parsePostmanCollection({
      info: { name: 'V2 Examples', schema: 'https://schema.getpostman.com/json/collection/v2.0.0/collection.json' },
      item: [
        {
          name: 'Get User',
          request: {
            method: 'GET',
            url: 'https://api.dev/users/1',
            auth: {
              type: 'oauth2',
              oauth2: {
                grant_type: 'client_credentials',
                accessTokenUrl: 'https://idp.dev/token',
                clientId: 'cid',
              },
            },
          },
          response: [
            {
              name: '200 Found',
              status: 'OK',
              code: 200,
              header: [{ key: 'Content-Type', value: 'application/json' }],
              body: '{"id":1,"name":"Ada"}',
            },
            {
              status: 'Not Found',
              code: 404,
              header: [{ key: 'X-Trace', value: 'abc' }],
              body: '{"error":"missing"}',
            },
          ],
        },
      ],
    });

    const item = result.collection.children[0];
    if (item.type !== 'request') throw new Error('expected request');
    expect(item.request.auth).toEqual({
      type: 'oauth2',
      oauth2: {
        grantType: 'client_credentials',
        accessTokenUrl: 'https://idp.dev/token',
        clientId: 'cid',
      },
    });
    expect(item.examples).toHaveLength(2);
    expect(item.examples?.[0]).toMatchObject({
      name: '200 Found',
      status: 200,
      headers: { 'content-type': 'application/json' },
      body: '{"id":1,"name":"Ada"}',
    });
    expect(item.examples?.[1]).toMatchObject({
      name: '404 Not Found',
      status: 404,
      headers: { 'x-trace': 'abc' },
      body: '{"error":"missing"}',
    });
    expect(result.stats.examples).toBe(2);
  });
});

describe('parsePostmanBundle & variable cross-checking', () => {
  it('parses collection, environments, and globals together and flags only unresolved variables', () => {
    const bundle = parsePostmanBundle([
      {
        name: 'shop.postman_collection.json',
        json: {
          info: { name: 'Shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
          variable: [{ key: 'colVar', value: 'from-collection' }],
          item: [
            {
              name: 'Create Order',
              request: {
                method: 'POST',
                url: '{{baseUrl}}/orders/{{$guid}}?col={{colVar}}&tenant={{tenantId}}&missing={{missingParam}}',
                header: [{ key: 'Authorization', value: 'Bearer {{apiToken}}' }],
                body: { mode: 'raw', raw: '{"secret":"{{missingBody}}"}' },
              },
            },
          ],
        },
      },
      {
        name: 'staging.postman_environment.json',
        json: {
          name: 'Staging',
          _postman_variable_scope: 'environment',
          values: [
            { key: 'baseUrl', value: 'https://staging.shop.dev', enabled: true },
            { key: 'apiToken', value: 'tok_123', enabled: true },
            { key: 'missingParam', value: 'disabled-should-not-resolve', enabled: false },
          ],
        },
      },
      {
        name: 'workspace.postman_globals.json',
        json: {
          name: 'Globals',
          _postman_variable_scope: 'globals',
          values: [{ key: 'tenantId', value: 'acme', enabled: true }],
        },
      },
    ]);

    expect(bundle.files.map((f) => f.kind)).toEqual(['collection', 'environment', 'globals']);
    expect(bundle.collections).toHaveLength(1);
    expect(bundle.environments).toHaveLength(1);
    expect(bundle.globals).toHaveLength(1);
    expect(bundle.unresolvedVariables).toEqual(['missingBody', 'missingParam']);
    expect(bundle.stats).toEqual({
      collections: 1,
      requests: 1,
      scripts: 0,
      examples: 0,
      environments: 1,
      globals: 1,
      unresolvedVariables: 2,
    });

    const unresolvedWarnings = bundle.warnings.filter((w) => w.category === 'unresolved-variable');
    expect(unresolvedWarnings).toHaveLength(2);
    const report = formatPostmanReviewReport(bundle);
    expect(report).toContain('{{missingBody}}');
    expect(report).toContain('{{missingParam}}');
  });
});

describe('mergeGlobalVariables', () => {
  const existing: KeyValueItem[] = [
    { id: 1, key: 'baseUrl', value: 'https://old.dev', enabled: true },
    { id: 2, key: 'keepOnly', value: '1', enabled: true },
  ];
  const incoming: KeyValueItem[] = [
    { id: 10, key: 'BASEURL', value: 'https://new.dev', enabled: true },
    { id: 11, key: 'tenant', value: 'acme', enabled: true },
  ];

  it('counts duplicate global keys case-insensitively', () => {
    expect(countDuplicateGlobalKeys(existing, incoming)).toBe(1);
  });

  it('keeps existing values when policy is keep', () => {
    const merged = mergeGlobalVariables(existing, incoming, 'keep');
    expect(merged.map((v) => [v.key, v.value])).toEqual([
      ['baseUrl', 'https://old.dev'],
      ['keepOnly', '1'],
      ['tenant', 'acme'],
    ]);
  });

  it('overwrites existing values when policy is overwrite', () => {
    const merged = mergeGlobalVariables(existing, incoming, 'overwrite');
    expect(merged.map((v) => [v.key, v.value])).toEqual([
      ['BASEURL', 'https://new.dev'],
      ['keepOnly', '1'],
      ['tenant', 'acme'],
    ]);
  });
});
