// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fromAgentError, fromAgentResponse, pingAgent, toAgentRequest, type AgentSettings } from './client';
import { connectAgent, resolveAgentBadge } from './panelState';
import {
  AGENT_COMMAND,
  AGENT_DEFAULT_ALLOWED_ORIGINS,
  AGENT_DEFAULT_URL,
  AGENT_MAX_TIMEOUT_MS,
  agentTimingPhases,
  formatAgentCommand,
  type AgentInfo,
  type AgentResponseOk,
} from './protocol';
import { layoutPhases } from '../components/response/utils';
import type { FinalApiRequest } from '../types';

const get: FinalApiRequest = { method: 'GET', url: 'http://x.test', headers: [], body: undefined, settings: { followRedirects: true, sslVerification: true } };

const ok = (patch: Partial<AgentResponseOk> = {}): AgentResponseOk => ({
  ok: true,
  status: 200,
  statusText: 'OK',
  headers: { 'content-type': 'application/json' },
  setCookie: [],
  body: { encoding: 'utf8', data: '{"a":1}' },
  bodyBytes: 7,
  timings: { dns: 1, connect: 2, tls: 3, ttfb: 10, download: 4, total: 20 },
  url: 'https://x.test/',
  redirects: 0,
  httpVersion: '1.1',
  ...patch,
});

describe('agent envelope mapping', () => {
  it('builds the request envelope from a final request', async () => {
    const env = await toAgentRequest(
      {
        method: 'POST',
        url: 'api.test/users',
        headers: [
          { id: 1, key: 'Cookie', value: 'a=b', enabled: true },
          { id: 2, key: 'X-Off', value: '1', enabled: false },
        ],
        body: '{"x":1}',
        settings: { followRedirects: false, sslVerification: true },
      },
      5000
    );
    expect(env).toEqual({ method: 'POST', url: 'http://api.test/users', headers: [['Cookie', 'a=b']], body: { encoding: 'utf8', data: '{"x":1}' }, timeoutMs: 5000, followRedirects: false });
    expect((await toAgentRequest({ ...get, body: 'ignored' }, 0)).body).toBeUndefined();
    expect((await toAgentRequest(get, 0)).timeoutMs).toBe(AGENT_MAX_TIMEOUT_MS);
  });

  it('serialises form data with its multipart boundary', async () => {
    const fd = new FormData();
    fd.append('name', 'Ada');
    const env = await toAgentRequest({ ...get, method: 'POST', headers: [{ id: 1, key: 'Content-Type', value: 'wrong', enabled: true }], body: fd });
    const type = env.headers.find(([k]) => k === 'Content-Type')?.[1] ?? '';
    expect(type).toMatch(/^multipart\/form-data; boundary=/);
    expect(env.headers.filter(([k]) => k.toLowerCase() === 'content-type')).toHaveLength(1);
    expect(env.body?.encoding).toBe('base64');
    expect(Buffer.from(env.body!.data, 'base64').toString()).toContain('Ada');
  });

  it('maps JSON, cookies, sizes and timings like a direct response', () => {
    const r = fromAgentResponse(ok({ setCookie: ['sid=1; HttpOnly; Path=/', 'theme=dark'] }), Date.now());
    expect(r.body).toEqual({ a: 1 });
    expect(r.headers['set-cookie']).toBe('sid=1; HttpOnly; Path=/\ntheme=dark');
    expect(r.cookies?.map((c) => c.name)).toEqual(['sid', 'theme']);
    expect(r.cookies?.[0]).toMatchObject({ httpOnly: true, path: '/' });
    expect(r.size?.body).toBe(7);
    expect(r.via).toBe('agent');
    expect(r.timing).toEqual({ 'DNS Lookup': 1, 'TCP Handshake': 5, 'SSL Handshake': 3, 'Waiting (TTFB)': 10, 'Content Download': 4 });
    // TLS sits at the end of the connect phase on the Timeline, as with browser timings.
    const tls = layoutPhases(r.timing!).find((p) => p.name === 'SSL Handshake');
    expect(tls).toMatchObject({ start: 3, duration: 3 });
  });

  it('omits phases that did not happen', () => {
    expect(agentTimingPhases({ ttfb: 5, download: 1, total: 6 })).toEqual({ 'Waiting (TTFB)': 5, 'Content Download': 1 });
  });

  it('turns images into data URLs and decodes binary text', () => {
    const img = fromAgentResponse(ok({ headers: { 'content-type': 'image/png' }, body: { encoding: 'base64', data: 'iVBORw0KGgo=' } }), Date.now());
    expect(img.body).toBe('data:image/png;base64,iVBORw0KGgo=');
    const text = fromAgentResponse(ok({ headers: { 'content-type': 'text/plain' }, body: { encoding: 'base64', data: Buffer.from('héllo').toString('base64') } }), Date.now());
    expect(text.body).toBe('héllo');
    const badJson = fromAgentResponse(ok({ body: { encoding: 'utf8', data: '{nope' } }), Date.now());
    expect(badJson.body).toBe('{nope');
  });

  it('explains agent errors', () => {
    expect(fromAgentError({ error: { code: 'timeout', message: 'No response within 1s.' } }, Date.now(), 1000)).toMatchObject({ status: 0, statusText: 'Timeout', via: 'agent' });
    expect(fromAgentError({ error: { code: 'network', message: 'Could not reach x (ENOTFOUND).' } }, Date.now()).body).toMatchObject({
      error: 'Could not send request',
      message: 'Could not reach x (ENOTFOUND).',
    });
    expect(fromAgentError({ error: { code: 'response_too_large', message: 'big' } }, Date.now()).body).toMatchObject({ error: 'Response too large' });
  });
});

describe('formatAgentCommand', () => {
  it('returns the bare command for built-in local dev origins', () => {
    for (const origin of AGENT_DEFAULT_ALLOWED_ORIGINS) {
      expect(formatAgentCommand(origin)).toBe(AGENT_COMMAND);
    }
  });

  it('appends --allow-origin for hosted, preview, and custom local origins', () => {
    expect(formatAgentCommand('https://smart-req.vercel.app')).toBe('npx smartreq agent --allow-origin https://smart-req.vercel.app');
    expect(formatAgentCommand('https://preview-123.example.com/')).toBe('npx smartreq agent --allow-origin https://preview-123.example.com');
    expect(formatAgentCommand('http://localhost:3000')).toBe('npx smartreq agent --allow-origin http://localhost:3000');
  });

  it('forces --allow-origin when requested for restart instructions', () => {
    expect(formatAgentCommand('http://localhost:5175', { forceAllowOrigin: true })).toBe('npx smartreq agent --allow-origin http://localhost:5175');
  });

  it('falls back to the bare command for missing or non-http(s) origins', () => {
    expect(formatAgentCommand(undefined)).toBe(AGENT_COMMAND);
    expect(formatAgentCommand('')).toBe(AGENT_COMMAND);
    expect(formatAgentCommand('null')).toBe(AGENT_COMMAND);
    expect(formatAgentCommand('file:///tmp')).toBe(AGENT_COMMAND);
  });
});

describe('pingAgent', () => {
  const sampleInfo: AgentInfo = { name: 'smartreq-agent', version: '1.2.3', protocol: 1, insecure: false, maxBodyBytes: 50_000_000 };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns connected when /v1/info responds 200 with AgentInfo', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify(sampleInfo), { status: 200, headers: { 'Content-Type': 'application/json' } }));
    expect(await pingAgent(AGENT_DEFAULT_URL, 'tok')).toEqual({ state: 'connected', info: sampleInfo });
  });

  it('returns origin_blocked when /v1/info responds 403 forbidden_origin', async () => {
    const message = 'Origin https://smart-req.vercel.app is not allowed. Start the agent with --allow-origin https://smart-req.vercel.app if you trust it.';
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: false, error: { code: 'forbidden_origin', message } }), { status: 403, headers: { 'Content-Type': 'application/json' } })
    );
    expect(await pingAgent(AGENT_DEFAULT_URL, 'tok')).toEqual({ state: 'origin_blocked', message });
  });

  it('returns unauthorized when /v1/info responds 401', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ ok: false, error: { code: 'unauthorized', message: 'bad' } }), { status: 401 }));
    expect(await pingAgent(AGENT_DEFAULT_URL, 'wrong')).toEqual({ state: 'unauthorized' });
  });

  it('returns unreachable on network errors or non-agent responses', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    expect(await pingAgent(AGENT_DEFAULT_URL, 'tok')).toMatchObject({ state: 'unreachable' });

    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(new Response(JSON.stringify({ hello: 'world' }), { status: 200 }));
    expect(await pingAgent(AGENT_DEFAULT_URL, 'tok')).toMatchObject({ state: 'unreachable' });
  });
});

describe('guided agent panel state machine', () => {
  const sampleInfo: AgentInfo = { name: 'smartreq-agent', version: '1.0.0', protocol: 1, insecure: false, maxBodyBytes: 1024 };

  it('maps every status to a distinct StatusBadge label', () => {
    expect(resolveAgentBadge(false, null, false)).toEqual({ label: 'Off', tone: 'neutral', dot: false });
    expect(resolveAgentBadge(false, null, true)).toEqual({ label: 'Checking', tone: 'neutral', dot: false });
    expect(resolveAgentBadge(true, null, false)).toEqual({ label: 'On', tone: 'info', dot: true });
    expect(resolveAgentBadge(true, { state: 'connected', info: sampleInfo }, false)).toEqual({ label: 'Connected', tone: 'success', dot: true });
    expect(resolveAgentBadge(false, { state: 'connected', info: sampleInfo }, false)).toEqual({ label: 'Off', tone: 'neutral', dot: false });
    expect(resolveAgentBadge(false, { state: 'origin_blocked', message: 'blocked' }, false)).toEqual({ label: 'Origin blocked', tone: 'warning', dot: true });
    expect(resolveAgentBadge(false, { state: 'unauthorized' }, false)).toEqual({ label: 'Wrong token', tone: 'error', dot: true });
    expect(resolveAgentBadge(false, { state: 'unreachable', message: 'down' }, false)).toEqual({ label: 'Not reachable', tone: 'warning', dot: true });
  });

  it('persists url, token, and enabled: true atomically on successful Connect', async () => {
    const saved: Partial<AgentSettings>[] = [];
    const result = await connectAgent(
      { url: '  http://127.0.0.1:9119  ', token: '  my-token  ' },
      {
        ping: async () => ({ state: 'connected', info: sampleInfo }),
        save: (patch) => saved.push(patch),
      }
    );
    expect(result).toEqual({ status: { state: 'connected', info: sampleInfo }, url: 'http://127.0.0.1:9119', token: 'my-token', connected: true });
    expect(saved).toEqual([{ url: 'http://127.0.0.1:9119', token: 'my-token', enabled: true }]);
  });

  it('leaves enabled unchanged when Connect fails with origin_blocked, unauthorized, or unreachable', async () => {
    for (const failure of [
      { state: 'origin_blocked' as const, message: 'Origin blocked' },
      { state: 'unauthorized' as const },
      { state: 'unreachable' as const, message: 'Not reachable' },
    ]) {
      const save = vi.fn();
      const result = await connectAgent(
        { url: '', token: 'tok' },
        {
          ping: async () => failure,
          save,
        }
      );
      expect(result.connected).toBe(false);
      expect(result.status).toEqual(failure);
      expect(result.url).toBe(AGENT_DEFAULT_URL);
      expect(save).not.toHaveBeenCalled();
    }
  });
});
