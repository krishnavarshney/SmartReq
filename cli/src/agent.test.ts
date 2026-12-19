// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import {
  DEFAULT_ALLOWED_ORIGINS,
  checkCaller,
  encodeBody,
  generateToken,
  hostAllowed,
  normalizeOrigin,
  parseEnvelope,
  preflightHeaders,
  safeRedirect,
  startAgent,
  tokenMatches,
  type RunningAgent,
} from './agent';
import { main } from './main';
import { AGENT_TOKEN_HEADER, type AgentResponseEnvelope, type AgentResponseOk } from '../../src/agent/protocol';
import { sendRequest } from '../../src/agent/client';
import type { FinalApiRequest } from '../../src/types';

const base: FinalApiRequest = { method: 'GET', url: '', headers: [], body: undefined, settings: { followRedirects: true, sslVerification: true } };
const TOKEN = 'test-token-0123456789-0123456789-abcdef';
const ORIGIN = 'http://localhost:5173';

describe('pairing token', () => {
  it('generates 32 random bytes as base64url', () => {
    const a = generateToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(generateToken()).not.toBe(a);
  });

  it('compares tokens exactly, whatever their length', () => {
    expect(tokenMatches(TOKEN, TOKEN)).toBe(true);
    expect(tokenMatches(TOKEN, `${TOKEN}x`)).toBe(false);
    expect(tokenMatches(TOKEN, TOKEN.slice(0, -1))).toBe(false);
    expect(tokenMatches(TOKEN, 'short')).toBe(false);
    expect(tokenMatches(TOKEN, '')).toBe(false);
    expect(tokenMatches(TOKEN, undefined)).toBe(false);
    expect(tokenMatches(TOKEN, [TOKEN])).toBe(false);
    expect(tokenMatches('', '')).toBe(false);
  });
});

describe('caller checks', () => {
  const o = { token: TOKEN, allowedOrigins: DEFAULT_ALLOWED_ORIGINS, port: 9119 };
  const ok = { host: '127.0.0.1:9119', origin: ORIGIN, [AGENT_TOKEN_HEADER.toLowerCase()]: TOKEN };

  it('accepts only 127.0.0.1 and localhost on its own port as Host', () => {
    expect(hostAllowed('127.0.0.1:9119', 9119)).toBe(true);
    expect(hostAllowed('localhost:9119', 9119)).toBe(true);
    expect(hostAllowed('LOCALHOST:9119', 9119)).toBe(true);
    expect(hostAllowed('evil.example:9119', 9119)).toBe(false);
    expect(hostAllowed('127.0.0.1:9120', 9119)).toBe(false);
    expect(hostAllowed('127.0.0.1', 9119)).toBe(false);
    expect(hostAllowed(undefined, 9119)).toBe(false);
  });

  it('normalises origins from the command line', () => {
    expect(normalizeOrigin('https://app.example.com')).toBe('https://app.example.com');
    expect(normalizeOrigin('https://app.example.com/')).toBe('https://app.example.com');
    expect(normalizeOrigin('HTTP://LOCALHOST:5341')).toBe('http://localhost:5341');
    expect(normalizeOrigin('https://app.example.com/path')).toBeNull();
    expect(normalizeOrigin('file:///tmp')).toBeNull();
    expect(normalizeOrigin('*')).toBeNull();
  });

  it('passes a well-formed call and echoes its origin for CORS', () => {
    expect(checkCaller(ok, 'POST', o)).toEqual({ ok: true, corsOrigin: ORIGIN });
  });

  it('rejects a rebinding Host before anything else', () => {
    const v = checkCaller({ ...ok, host: 'attacker.example:9119' }, 'POST', o);
    expect(v).toMatchObject({ ok: false, status: 403, code: 'forbidden_host' });
  });

  it('rejects other origins, null and missing origins', () => {
    expect(checkCaller({ ...ok, origin: 'https://evil.example' }, 'POST', o)).toMatchObject({ ok: false, status: 403, code: 'forbidden_origin' });
    expect(checkCaller({ ...ok, origin: 'null' }, 'POST', o)).toMatchObject({ ok: false, status: 403 });
    const { origin: _omit, ...noOrigin } = ok;
    void _omit;
    expect(checkCaller(noOrigin, 'POST', o)).toMatchObject({ ok: false, status: 403, code: 'forbidden_origin' });
    // Opted in: still needs the token.
    expect(checkCaller(noOrigin, 'POST', { ...o, allowNoOrigin: true })).toEqual({ ok: true, corsOrigin: undefined });
    expect(checkCaller({ host: ok.host }, 'POST', { ...o, allowNoOrigin: true })).toMatchObject({ ok: false, status: 401 });
  });

  it('needs the token on everything but preflights', () => {
    const { [AGENT_TOKEN_HEADER.toLowerCase()]: _t, ...noToken } = ok;
    void _t;
    expect(checkCaller(noToken, 'GET', o)).toMatchObject({ ok: false, status: 401, code: 'unauthorized', corsOrigin: ORIGIN });
    expect(checkCaller({ ...ok, [AGENT_TOKEN_HEADER.toLowerCase()]: 'nope' }, 'POST', o)).toMatchObject({ ok: false, status: 401 });
    expect(checkCaller(noToken, 'OPTIONS', o)).toEqual({ ok: true, corsOrigin: ORIGIN });
  });

  it('answers Private Network Access preflights', () => {
    const plain = preflightHeaders(ORIGIN, {});
    expect(plain['Access-Control-Allow-Origin']).toBe(ORIGIN);
    expect(plain['Access-Control-Allow-Headers']).toContain(AGENT_TOKEN_HEADER);
    expect(plain['Access-Control-Allow-Private-Network']).toBeUndefined();
    expect(preflightHeaders(ORIGIN, { 'access-control-request-private-network': 'true' })['Access-Control-Allow-Private-Network']).toBe('true');
  });
});

describe('envelope', () => {
  it('accepts only http(s) URLs and well-formed headers', () => {
    expect(parseEnvelope({ method: 'get', url: 'http://x.test/a', headers: [['A', 'b']] })).toMatchObject({ method: 'GET', followRedirects: true });
    expect(() => parseEnvelope({ method: 'GET', url: 'file:///etc/passwd', headers: [] })).toThrow(/http and https/);
    expect(() => parseEnvelope({ method: 'GET', url: 'not a url' })).toThrow(/valid URL/);
    expect(() => parseEnvelope({ method: 'GET', url: 'http://x.test', headers: { a: 'b' } })).toThrow(/pairs/);
    expect(() => parseEnvelope({ method: 'G T', url: 'http://x.test' })).toThrow(/method/);
    expect(() => parseEnvelope({ method: 'POST', url: 'http://x.test', body: { encoding: 'hex', data: '' } })).toThrow(/body/);
  });

  it('never follows a redirect off http(s)', () => {
    const base = new URL('http://x.test/a');
    expect(safeRedirect('/b', base)?.href).toBe('http://x.test/b');
    expect(safeRedirect('https://y.test/', base)?.href).toBe('https://y.test/');
    expect(safeRedirect('file:///etc/passwd', base)).toBeNull();
    expect(safeRedirect('javascript:alert(1)', base)).toBeNull();
  });

  it('sends text as text and binary as base64', () => {
    expect(encodeBody(Buffer.from('{"a":1}'), 'application/json')).toEqual({ encoding: 'utf8', data: '{"a":1}' });
    expect(encodeBody(Buffer.from([0xff, 0xfe, 0x00]), 'text/plain').encoding).toBe('base64');
    expect(encodeBody(Buffer.from('GIF89a'), 'image/gif')).toEqual({ encoding: 'base64', data: Buffer.from('GIF89a').toString('base64') });
  });
});

describe('agent server', () => {
  let agent: RunningAgent;
  let upstream: http.Server;
  let up = '';

  beforeAll(async () => {
    // An API with no CORS headers at all.
    upstream = http.createServer((req, res) => {
      const url = new URL(req.url ?? '/', 'http://x');
      if (url.pathname === '/echo') {
        let raw = '';
        req.on('data', (c) => (raw += c));
        req.on('end', () => {
          res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': ['a=1; Path=/; HttpOnly', 'b=2; Secure'] });
          res.end(JSON.stringify({ method: req.method, headers: req.headers, body: raw }));
        });
        return;
      }
      if (url.pathname === '/gzip') {
        res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Encoding': 'gzip' });
        return res.end(zlib.gzipSync('hello compressed'));
      }
      if (url.pathname === '/big') {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        return res.end('x'.repeat(4096));
      }
      if (url.pathname === '/slow') return setTimeout(() => res.end('late'), 2000);
      if (url.pathname === '/to-file') {
        res.writeHead(302, { Location: 'file:///etc/passwd' });
        return res.end();
      }
      if (url.pathname === '/to-echo') {
        res.writeHead(303, { Location: '/echo' });
        return res.end();
      }
      res.writeHead(404);
      res.end();
    });
    await new Promise<void>((r) => upstream.listen(0, '127.0.0.1', () => r()));
    up = `http://127.0.0.1:${(upstream.address() as AddressInfo).port}`;
    agent = await startAgent({ port: 0, token: TOKEN, allowedOrigins: DEFAULT_ALLOWED_ORIGINS, maxBodyBytes: 1024, version: 'test', allowNoOrigin: true });
  });

  afterAll(async () => {
    await agent.close();
    await new Promise<void>((r) => upstream.close(() => r()));
  });

  /** Raw HTTP so Host and Origin can be set freely. */
  const call = (path: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
    new Promise<{ status: number; headers: http.IncomingHttpHeaders; json: unknown }>((resolve, reject) => {
      const req = http.request(
        { host: '127.0.0.1', port: agent.port, path, method: init.method ?? 'GET', headers: { origin: ORIGIN, [AGENT_TOKEN_HEADER]: TOKEN, ...init.headers } },
        (res) => {
          let raw = '';
          res.on('data', (c) => (raw += c));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, json: raw ? JSON.parse(raw) : null }));
        }
      );
      req.on('error', reject);
      req.end(init.body);
    });
  const send = (envelope: unknown, headers: Record<string, string> = {}) =>
    call('/v1/request', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(envelope) });

  it('listens on 127.0.0.1 only', () => {
    expect((agent.server.address() as AddressInfo).address).toBe('127.0.0.1');
  });

  it('reports its version to a paired caller', async () => {
    const r = await call('/v1/info');
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ name: 'smartreq-agent', version: 'test', protocol: 1, insecure: false });
    expect(r.headers['access-control-allow-origin']).toBe(ORIGIN);
  });

  it('rejects a wrong token with 401, readable by the allowed origin', async () => {
    const r = await call('/v1/info', { headers: { [AGENT_TOKEN_HEADER]: 'wrong' } });
    expect(r.status).toBe(401);
    expect(r.headers['access-control-allow-origin']).toBe(ORIGIN);
  });

  it('returns CORS-readable 403 diagnostics on GET and OPTIONS /v1/info for disallowed origins, without leaking metadata', async () => {
    const hosted = 'https://smart-req.vercel.app';
    const pre = {
      origin: hosted,
      'access-control-request-method': 'GET',
      'access-control-request-headers': 'x-smartreq-agent-token',
      'access-control-request-private-network': 'true',
    };
    const opt = await call('/v1/info', { method: 'OPTIONS', headers: { [AGENT_TOKEN_HEADER]: '', ...pre } });
    expect(opt.status).toBe(204);
    expect(opt.headers['access-control-allow-origin']).toBe(hosted);
    expect(opt.headers['access-control-allow-methods']).toBe('GET, OPTIONS');
    expect(opt.headers['access-control-allow-private-network']).toBe('true');

    const info = await call('/v1/info', { headers: { origin: hosted } });
    expect(info.status).toBe(403);
    expect(info.headers['access-control-allow-origin']).toBe(hosted);
    expect(info.headers.vary).toBe('Origin');
    expect(info.json).toEqual({
      ok: false,
      error: {
        code: 'forbidden_origin',
        message: `Origin ${hosted} is not allowed. Start the agent with --allow-origin ${hosted} if you trust it.`,
      },
    });
    const bodyText = JSON.stringify(info.json);
    expect(bodyText).not.toContain(TOKEN);
    expect(bodyText).not.toContain('"version"');
  });

  it('rejects disallowed origins on POST /v1/request, rebinding hosts, and null origins without CORS headers', async () => {
    const evilReq = await send({ method: 'GET', url: `${up}/echo`, headers: [] }, { origin: 'https://evil.example' });
    expect(evilReq.status).toBe(403);
    expect(evilReq.headers['access-control-allow-origin']).toBeUndefined();
    expect(evilReq.json).toMatchObject({ ok: false, error: { code: 'forbidden_origin' } });

    const nullOrigin = await call('/v1/info', { headers: { origin: 'null' } });
    expect(nullOrigin.status).toBe(403);
    expect(nullOrigin.headers['access-control-allow-origin']).toBeUndefined();

    const rebound = await call('/v1/info', { headers: { host: `attacker.example:${agent.port}`, origin: 'https://evil.example' } });
    expect(rebound.status).toBe(403);
    expect(rebound.headers['access-control-allow-origin']).toBeUndefined();
    const reboundOpt = await call('/v1/info', { method: 'OPTIONS', headers: { host: `attacker.example:${agent.port}`, origin: 'https://evil.example' } });
    expect(reboundOpt.status).toBe(403);
    expect(reboundOpt.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('answers /v1/request preflights, including Private Network Access, for allowed origins only', async () => {
    const pre = { 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type,x-smartreq-agent-token', 'access-control-request-private-network': 'true' };
    const ok = await call('/v1/request', { method: 'OPTIONS', headers: { [AGENT_TOKEN_HEADER]: '', ...pre } });
    expect(ok.status).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe(ORIGIN);
    expect(ok.headers['access-control-allow-private-network']).toBe('true');
    const bad = await call('/v1/request', { method: 'OPTIONS', headers: { origin: 'https://evil.example', ...pre } });
    expect(bad.status).toBe(403);
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
    expect(bad.headers['access-control-allow-private-network']).toBeUndefined();
  });

  it('sends forbidden headers and returns every Set-Cookie and timings', async () => {
    const r = await send({ method: 'POST', url: `${up}/echo`, headers: [['Cookie', 'sid=abc'], ['Origin', 'https://spoofed.example'], ['User-Agent', 'custom-ua']], body: { encoding: 'utf8', data: 'hi' } });
    expect(r.status).toBe(200);
    const env = r.json as AgentResponseOk;
    expect(env.ok).toBe(true);
    expect(env.setCookie).toEqual(['a=1; Path=/; HttpOnly', 'b=2; Secure']);
    const echoed = JSON.parse(env.body.data);
    expect(echoed.headers).toMatchObject({ cookie: 'sid=abc', origin: 'https://spoofed.example', 'user-agent': 'custom-ua' });
    expect(echoed.body).toBe('hi');
    expect(env.timings.ttfb).toBeGreaterThanOrEqual(0);
    expect(env.timings.total).toBeGreaterThanOrEqual(env.timings.ttfb);
    expect(env.timings.connect).toBeGreaterThanOrEqual(0);
  });

  it('decompresses gzip', async () => {
    const env = (await send({ method: 'GET', url: `${up}/gzip`, headers: [] })).json as AgentResponseOk;
    expect(env.body).toEqual({ encoding: 'utf8', data: 'hello compressed' });
  });

  it('follows http redirects, but not to file:', async () => {
    const followed = (await send({ method: 'POST', url: `${up}/to-echo`, headers: [], body: { encoding: 'utf8', data: 'x' } })).json as AgentResponseOk;
    expect(followed.status).toBe(200);
    expect(followed.redirects).toBe(1);
    expect(JSON.parse(followed.body.data).method).toBe('GET');
    const stopped = (await send({ method: 'GET', url: `${up}/to-file`, headers: [] })).json as AgentResponseOk;
    expect(stopped.status).toBe(302);
    expect(stopped.headers.location).toBe('file:///etc/passwd');
    const manual = (await send({ method: 'GET', url: `${up}/to-echo`, headers: [], followRedirects: false })).json as AgentResponseOk;
    expect(manual.status).toBe(303);
  });

  it('refuses non-http targets', async () => {
    const r = await send({ method: 'GET', url: 'file:///etc/passwd', headers: [] });
    expect(r.status).toBe(400);
    expect((r.json as AgentResponseEnvelope).ok).toBe(false);
  });

  it('caps response and request bodies', async () => {
    const big = await send({ method: 'GET', url: `${up}/big`, headers: [] });
    expect(big.json).toMatchObject({ ok: false, error: { code: 'response_too_large' } });
    const upload = await send({ method: 'POST', url: `${up}/echo`, headers: [], body: { encoding: 'utf8', data: 'y'.repeat(2048) } });
    expect(upload.status).toBe(413);
    // Larger than the envelope limit: refused before parsing.
    const huge = await call('/v1/request', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ pad: 'z'.repeat(1_100_000) }) });
    expect(huge.status).toBe(413);
  });

  it('times out slow upstreams', async () => {
    const r = await send({ method: 'GET', url: `${up}/slow`, headers: [], timeoutMs: 200 });
    expect(r.status).toBe(504);
    expect(r.json).toMatchObject({ ok: false, error: { code: 'timeout' } });
  });

  it('reports unreachable hosts', async () => {
    const r = await send({ method: 'GET', url: 'http://127.0.0.1:1/', headers: [] });
    expect(r.json).toMatchObject({ ok: false, error: { code: 'network' } });
    expect((r.json as { error: { message: string } }).error.message).toMatch(/ECONNREFUSED/);
  });

  it('maps into the app response through sendRequest', async () => {
    const req: FinalApiRequest = { ...base, url: `${up}/echo`, headers: [{ id: 1, key: 'Cookie', value: 'k=v', enabled: true }] };
    const { response, fellBack } = await sendRequest(req, {}, { enabled: true, url: agent.url, token: TOKEN });
    expect(fellBack).toBeUndefined();
    expect(response.via).toBe('agent');
    expect(response.status).toBe(200);
    expect((response.body as { headers: Record<string, string> }).headers.cookie).toBe('k=v');
    expect(response.cookies?.map((c) => [c.name, c.httpOnly, c.secure])).toEqual([
      ['a', true, false],
      ['b', false, true],
    ]);
    expect(response.timing?.['Waiting (TTFB)']).toBeGreaterThanOrEqual(0);
  });

  it('turns a wrong token into an explained error response', async () => {
    const { response } = await sendRequest({ ...base, url: `${up}/echo` }, {}, { enabled: true, url: agent.url, token: 'wrong' });
    expect(response.status).toBe(0);
    expect(response.via).toBe('agent');
    expect(response.body).toMatchObject({ error: 'The agent rejected the pairing token' });
  });

  it('falls back to a direct request when the agent is unreachable', async () => {
    const { response, fellBack } = await sendRequest({ ...base, url: `${up}/big` }, {}, { enabled: true, url: 'http://127.0.0.1:1', token: TOKEN });
    expect(fellBack).toBe(true);
    expect(response.status).toBe(200);
    expect(response.via).toBeUndefined();
  });
});

describe('smartreq agent command', () => {
  it('starts on 127.0.0.1, prints the token and stops on abort', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const controller = new AbortController();
    const done = main(['agent', '--port', '0', '--insecure', '--allow-origin', 'https://app.example.com'], {
      out: (l) => out.push(l),
      err: (l) => err.push(l),
      color: false,
      env: { SMARTREQ_AGENT_TOKEN: TOKEN },
      signal: controller.signal,
    });
    await expect.poll(() => out.join('\n')).toContain(TOKEN);
    expect(out.join('\n')).toMatch(/listening on http:\/\/127\.0\.0\.1:\d+/);
    expect(out.join('\n')).toContain('https://app.example.com');
    expect(err.join('\n')).toMatch(/TLS CERTIFICATE VERIFICATION IS OFF/);
    controller.abort();
    expect(await done).toBe(0);
  });

  it('refuses --host and short tokens', async () => {
    const err: string[] = [];
    const io = { out: () => {}, err: (l: string) => err.push(l), color: false, env: {} };
    expect(await main(['agent', '--host', '0.0.0.0'], io)).toBe(2);
    expect(await main(['agent', '--allow-origin', 'https://x.test/path'], io)).toBe(2);
    expect(await main(['agent'], { ...io, env: { SMARTREQ_AGENT_TOKEN: 'short' } })).toBe(2);
    expect(err.join('\n')).toMatch(/127\.0\.0\.1/);
  });
});
