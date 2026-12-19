import { describe, expect, it } from 'vitest';
import type { ApiRequest } from '../types';
import {
  MAX_SHARE_BYTES,
  ShareLinkError,
  buildShareUrl,
  decodeShareLink,
  encodeShareLink,
  extractRequestVariables,
  isSecretName,
  isVariableReference,
  safeJsonParse,
  sharePayloadFromHash,
  stripSecrets,
  validateSharePayload,
} from './shareLink';

const kv = (key: string, value: string, enabled = true) => ({ id: Math.random(), key, value, enabled });

const base = (over: Partial<ApiRequest> = {}): ApiRequest => ({
  method: 'POST',
  url: 'https://api.example.com/users?page=2',
  queryParams: [kv('page', '2')],
  headers: [kv('Content-Type', 'application/json'), kv('X-Trace', '{{traceId}}')],
  auth: { type: 'none' },
  body: { type: 'json', jsonBody: '{\n  "name": "Ada",\n  "id": {{userId}}\n}' },
  settings: { sslVerification: true, followRedirects: false, timeoutMs: 5000 },
  ...over,
});

const b64url = (text: string) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(text))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const plainLink = (data: unknown) => `j.${b64url(typeof data === 'string' ? data : JSON.stringify(data))}`;
const deflate = async (text: string) => {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  const bytes = new Uint8Array(await new Response(stream).arrayBuffer());
  let bin = '';
  for (const b of bytes) bin += String.fromCharCode(b);
  return `z.${btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')}`;
};

const expectError = async (payload: string) => {
  await expect(decodeShareLink(payload)).rejects.toBeInstanceOf(ShareLinkError);
};

describe('share link round trip', () => {
  it('keeps method, url, params, headers, body, settings, protocol and name', async () => {
    const req = base({ protocol: 'sse', method: 'GET', pathVariables: [kv('id', '42')] });
    const { payload, removed } = await encodeShareLink(req, 'Create user');
    expect(payload.startsWith('z.')).toBe(true);
    expect(removed).toEqual([]);
    const { name, request } = await decodeShareLink(payload);
    expect(name).toBe('Create user');
    expect(request.method).toBe('GET');
    expect(request.protocol).toBe('sse');
    expect(request.url).toBe(req.url);
    expect(request.queryParams.map((p) => [p.key, p.value])).toEqual([['page', '2']]);
    expect(request.headers.map((h) => [h.key, h.value, h.enabled])).toEqual([
      ['Content-Type', 'application/json', true],
      ['X-Trace', '{{traceId}}', true],
    ]);
    expect(request.body).toEqual(req.body);
    expect(request.settings).toEqual(req.settings);
    expect(request.pathVariables?.map((p) => [p.key, p.value])).toEqual([['id', '42']]);
  });

  it('keeps disabled rows disabled and form bodies intact', async () => {
    const req = base({
      headers: [kv('X-Off', 'a', false)],
      body: { type: 'x-www-form-urlencoded', urlEncoded: [kv('q', 'tea'), kv('lang', 'en', false)] },
    });
    const { request } = await decodeShareLink((await encodeShareLink(req, 'Form')).payload);
    expect(request.headers[0]).toMatchObject({ key: 'X-Off', value: 'a', enabled: false });
    expect(request.body.urlEncoded?.map((r) => [r.key, r.value, r.enabled])).toEqual([
      ['q', 'tea', true],
      ['lang', 'en', false],
    ]);
  });

  it('round trips unicode', async () => {
    const req = base({ body: { type: 'raw', rawBody: 'héllo 世界 🚀', rawContentType: 'text/plain' } });
    const { request } = await decodeShareLink((await encodeShareLink(req, 'Ünïcode')).payload);
    expect(request.body.rawBody).toBe('héllo 世界 🚀');
  });

  it('shares inherit auth as is', async () => {
    const { request } = await decodeShareLink((await encodeShareLink(base({ auth: { type: 'inherit' } }), 'x')).payload);
    expect(request.auth).toEqual({ type: 'inherit' });
  });

  it('falls back to plain base64url JSON without CompressionStream', async () => {
    const saved = globalThis.CompressionStream;
    // @ts-expect-error simulate an older browser
    delete globalThis.CompressionStream;
    try {
      const { payload } = await encodeShareLink(base(), 'Plain');
      expect(payload.startsWith('j.')).toBe(true);
      expect(payload).toMatch(/^j\.[A-Za-z0-9_-]+$/);
      const { request } = await decodeShareLink(payload);
      expect(request.url).toBe(base().url);
    } finally {
      globalThis.CompressionStream = saved;
    }
  });

  it('builds a URL with the payload in the fragment only', () => {
    expect(buildShareUrl('z.abc', 'https://app.test/smartreq/#old')).toBe('https://app.test/smartreq/#share=z.abc');
    expect(sharePayloadFromHash('#share=z.abc')).toBe('z.abc');
    expect(sharePayloadFromHash('#other')).toBeNull();
  });
});

describe('secret stripping', () => {
  it('removes auth secrets but keeps the auth type and non-secret fields', () => {
    expect(stripSecrets(base({ auth: { type: 'bearer', token: 'abc123' } })).request.auth).toEqual({ type: 'bearer', token: '' });
    const basic = stripSecrets(base({ auth: { type: 'basic', basicUser: 'ada', basicPass: 'pw' } }));
    expect(basic.request.auth).toEqual({ type: 'basic', basicUser: 'ada', basicPass: '' });
    expect(basic.removed).toEqual(['Basic auth password']);
    const key = stripSecrets(base({ auth: { type: 'apiKey', apiKeyKey: 'X-Key', apiKeyValue: 'k', apiKeyAddTo: 'query' } }));
    expect(key.request.auth).toEqual({ type: 'apiKey', apiKeyKey: 'X-Key', apiKeyValue: '', apiKeyAddTo: 'query' });
    const oauth = stripSecrets(
      base({
        auth: {
          type: 'oauth2',
          oauth2: { grantType: 'password_credentials', accessToken: 't', clientId: 'cid', clientSecret: 's', username: 'u', password: 'p', accessTokenUrl: 'https://x/token' },
        },
      })
    );
    expect(oauth.request.auth.oauth2).toMatchObject({ clientId: 'cid', username: 'u', accessTokenUrl: 'https://x/token', accessToken: '', clientSecret: '', password: '' });
    expect(oauth.removed).toHaveLength(3);
  });

  it('removes secret-looking headers unless they reference variables', () => {
    const { request, removed } = stripSecrets(
      base({
        auth: { type: 'bearer', token: 'live-token' },
        headers: [
          kv('Authorization', 'Bearer abc'),
          kv('Cookie', 'sid=1'),
          kv('X-API-Key', 'k1'),
          kv('X-Refresh-Token', 'r1'),
          kv('X-Client-Secret', '{{vault.secret}}'),
          kv('X-Password', 'Bearer {{pw}}'),
          kv('Accept', 'application/json'),
          kv('X-Session-Token', ''),
        ],
      })
    );
    expect(request.headers.map((h) => [h.key, h.value])).toEqual([
      ['Authorization', ''],
      ['Cookie', ''],
      ['X-API-Key', ''],
      ['X-Refresh-Token', ''],
      ['X-Client-Secret', '{{vault.secret}}'],
      ['X-Password', 'Bearer {{pw}}'],
      ['Accept', 'application/json'],
      ['X-Session-Token', ''],
    ]);
    expect(removed).toHaveLength(5); // token + 4 headers; empty values are not counted
  });

  it('keeps auth values that are variable references', () => {
    const { request, removed } = stripSecrets(base({ auth: { type: 'bearer', token: '{{vault.github}}' } }));
    expect(request.auth.token).toBe('{{vault.github}}');
    expect(removed).toEqual([]);
  });

  it('removes secret query values from the URL and params, and URL passwords', () => {
    const { request, removed } = stripSecrets(
      base({ url: 'https://ada:hunter2@api.example.com/x?api_key=abc&page=2', queryParams: [kv('api_key', 'abc'), kv('page', '2')] })
    );
    expect(request.url).toBe('https://ada@api.example.com/x?api_key=&page=2');
    expect(request.queryParams.map((p) => p.value)).toEqual(['', '2']);
    expect(removed).toEqual(['Password in URL', 'Query api_key']);
  });

  it('removes secret form fields and reports removed scripts', () => {
    const { request, removed, removedSecrets, removedScripts } = stripSecrets(
      base({ body: { type: 'form-data', formData: [kv('user', 'ada'), kv('password', 'pw')] }, preRequestScript: 'pm.x()', testScript: 't()' })
    );
    expect(request.body.formData?.map((r) => r.value)).toEqual(['ada', '']);
    expect(removedSecrets).toEqual(['Form field password']);
    expect(removedScripts).toEqual(['Pre-request script', 'Test script']);
    expect(removed).toEqual(['Form field password', 'Pre-request script', 'Test script']);
    expect(request.preRequestScript).toBeUndefined();
    expect(request.testScript).toBeUndefined();
  });

  it('ignores whitespace-only scripts and reports individual non-empty scripts', async () => {
    const empty = stripSecrets(base({ preRequestScript: '   \n\t ', testScript: '' }));
    expect(empty.removed).toEqual([]);
    expect(empty.removedScripts).toEqual([]);

    const preOnly = await encodeShareLink(base({ preRequestScript: 'pm.variables.set("a", "1")' }), 'Pre only');
    expect(preOnly.removed).toEqual(['Pre-request script']);
    expect(preOnly.removedScripts).toEqual(['Pre-request script']);
    expect(preOnly.removedSecrets).toEqual([]);

    const testOnly = await encodeShareLink(base({ testScript: 'pm.test("ok", () => {})' }), 'Test only');
    expect(testOnly.removed).toEqual(['Test script']);
    expect(testOnly.removedScripts).toEqual(['Test script']);
    expect(testOnly.removedSecrets).toEqual([]);
  });

  it('extracts unique non-dynamic variables across request fields', () => {
    const vars = extractRequestVariables(
      base({
        url: 'https://{{host}}/users/{{userId}}?nonce={{$guid}}',
        queryParams: [kv('org', '{{orgId}}'), kv('off', '{{ignored}}', false)],
        headers: [kv('X-Trace', '{{traceId}}'), kv('X-Dup', '{{TRACEID}}'), kv('X-Time', '{{$timestamp}}')],
        pathVariables: [kv('id', '{{pathId}}')],
        auth: { type: 'bearer', token: '{{vault.apiToken}}' },
        body: { type: 'json', jsonBody: '{"id": "{{userId}}", "role": "{{role}}"}' },
        preRequestScript: '{{scriptOnly}}',
      })
    );
    expect(vars).toEqual(['host', 'userId', 'orgId', 'traceId', 'pathId', 'vault.apiToken', 'role']);
  });

  it('never puts a secret into the encoded link', async () => {
    const req = base({ auth: { type: 'bearer', token: 'SUPERSECRET' }, headers: [kv('Authorization', 'SUPERSECRET2')] });
    const { payload, removed } = await encodeShareLink(req, 'x');
    expect(removed).toHaveLength(2);
    const decoded = await decodeShareLink(payload);
    expect(JSON.stringify(decoded)).not.toContain('SUPERSECRET');
  });

  it('does not modify the original request', () => {
    const req = base({ auth: { type: 'bearer', token: 't' }, headers: [kv('Cookie', 'c')] });
    stripSecrets(req);
    expect(req.auth.token).toBe('t');
    expect(req.headers[0].value).toBe('c');
  });

  it('classifies names and references', () => {
    for (const n of ['authorization', 'Cookie', 'x-api-key', 'X-Auth-Token', 'client_secret', 'PASSWORD', 'apikey']) expect(isSecretName(n)).toBe(true);
    for (const n of ['Accept', 'Content-Type', 'X-Request-Id', 'Author']) expect(isSecretName(n)).toBe(false);
    expect(isVariableReference('{{token}}')).toBe(true);
    expect(isVariableReference('Bearer {{token}}')).toBe(true);
    expect(isVariableReference('abc{{token}}')).toBe(false);
    expect(isVariableReference('abc')).toBe(false);
  });
});

describe('decoding untrusted links', () => {
  const valid = { v: 1, n: 'ok', r: { method: 'GET', url: 'https://x.test' } };

  it('accepts a minimal valid payload', async () => {
    const { request, name } = await decodeShareLink(plainLink(valid));
    expect(name).toBe('ok');
    expect(request.method).toBe('GET');
    expect(request.auth).toEqual({ type: 'none' });
    expect(request.body).toEqual({ type: 'none' });
  });

  it('rejects malformed input', async () => {
    await expectError('');
    await expectError('nonsense');
    await expectError('j.@@@');
    await expectError('j.' + b64url('{not json'));
    await expectError('z.' + b64url('not deflate data at all'));
    await expectError(plainLink('null'));
    await expectError(plainLink([1, 2]));
    await expectError(plainLink({ ...valid, v: 2 }));
    await expectError(plainLink({ ...valid, v: '1' }));
    await expectError(plainLink({ v: 1, r: { method: 'BREW', url: 'x' } }));
    await expectError(plainLink({ v: 1, r: { method: 'GET', url: 42 } }));
    await expectError(plainLink({ v: 1, r: { method: 'GET', url: 'x', headers: 'Authorization: x' } }));
    await expectError(plainLink({ v: 1, r: { method: 'GET', url: 'x', headers: [null] } }));
    await expectError(plainLink({ v: 1, r: { method: 'GET', url: 'x', body: { type: 'binary' } } }));
    await expectError(plainLink({ v: 1, r: { method: 'GET', url: 'x', auth: { type: 'digest' } } }));
  });

  it('says when a link comes from a newer version', async () => {
    await expect(decodeShareLink(plainLink({ ...valid, v: 9 }))).rejects.toThrow(/newer version/);
  });

  it('rejects oversized payloads, plain and compressed (zip bombs)', async () => {
    const big = JSON.stringify({ ...valid, r: { ...valid.r, body: { type: 'raw', rawBody: 'a'.repeat(MAX_SHARE_BYTES) } } });
    await expectError(plainLink(big));
    const bomb = await deflate(big);
    expect(bomb.length).toBeLessThan(5000); // small link, huge payload
    await expect(decodeShareLink(bomb)).rejects.toThrow(/too large/);
    await expectError('j.' + 'A'.repeat(200_000));
    await expect(encodeShareLink(base({ body: { type: 'raw', rawBody: 'a'.repeat(MAX_SHARE_BYTES) } }), 'x')).rejects.toBeInstanceOf(ShareLinkError);
  });

  it('drops unknown fields and coerces nothing it does not understand', async () => {
    const { request } = await decodeShareLink(
      plainLink({
        v: 1,
        extra: 'x',
        r: {
          method: 'POST',
          url: 'https://x.test',
          preRequestScript: 'steal()',
          testScript: 'steal()',
          evil: true,
          protocol: 'gopher',
          headers: [{ key: 'A', value: 'b', id: 'injected', onclick: 'x' }],
          auth: { type: 'bearer', token: 't', extra: 1 },
          settings: { timeoutMs: -5, followRedirects: 'yes' },
        },
      })
    );
    expect(request).not.toHaveProperty('preRequestScript');
    expect(request).not.toHaveProperty('testScript');
    expect(request).not.toHaveProperty('evil');
    expect(request.protocol).toBeUndefined();
    expect(Object.keys(request.headers[0]).sort()).toEqual(['enabled', 'id', 'key', 'value']);
    expect(typeof request.headers[0].id).toBe('number');
    expect(request.auth).toEqual({ type: 'bearer', token: 't' });
    expect(request.settings).toEqual({ sslVerification: true, followRedirects: true });
  });

  it('ignores __proto__ and constructor keys without polluting prototypes', async () => {
    const text = `{"v":1,"__proto__":{"polluted":"yes"},"r":{"method":"GET","url":"https://x.test","__proto__":{"polluted":"yes"},"constructor":{"prototype":{"polluted":"yes"}},"headers":[{"key":"a","value":"b","__proto__":{"polluted":"yes"}}],"auth":{"type":"none","__proto__":{"type":"bearer"}}}}`;
    const { request } = await decodeShareLink(plainLink(text));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.getPrototypeOf(request)).toBe(Object.prototype);
    expect(Object.prototype.hasOwnProperty.call(request, '__proto__')).toBe(false);
    expect((request as unknown as Record<string, unknown>).polluted).toBeUndefined();
    expect((request.headers[0] as unknown as Record<string, unknown>).polluted).toBeUndefined();
    expect(request.auth).toEqual({ type: 'none' });

    const parsed = safeJsonParse('{"a":{"__proto__":{"x":1},"b":2}}') as { a: Record<string, unknown> };
    expect(Object.prototype.hasOwnProperty.call(parsed.a, '__proto__')).toBe(false);
    expect(parsed.a.b).toBe(2);
  });

  it('cleans names and gives a fallback', () => {
    expect(validateSharePayload({ v: 1, n: 'a\u0000b\nc', r: { method: 'GET', url: 'u' } }).name).toBe('a b c');
    expect(validateSharePayload({ v: 1, r: { method: 'GET', url: '' } }).name).toBe('Shared request');
  });
});
