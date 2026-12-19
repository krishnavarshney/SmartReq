// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { agentRestartCommand, fromAgentError, fromAgentResponse, pingAgent, toAgentRequest } from './client';
import {
  AGENT_COMMAND,
  AGENT_DEFAULT_ALLOWED_ORIGINS,
  AGENT_MAX_TIMEOUT_MS,
  agentCommandForOrigin,
  agentTimingPhases,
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

describe('agent command generation', () => {
  it('omits --allow-origin for default allowed origins including the hosted app', () => {
    expect(AGENT_DEFAULT_ALLOWED_ORIGINS).toContain('https://smart-req.vercel.app');
    expect(agentCommandForOrigin('http://localhost:5173')).toBe(AGENT_COMMAND);
    expect(agentCommandForOrigin('http://127.0.0.1:4173')).toBe(AGENT_COMMAND);
    expect(agentCommandForOrigin('https://smart-req.vercel.app')).toBe(AGENT_COMMAND);
    expect(agentCommandForOrigin('https://smart-req.vercel.app/')).toBe(AGENT_COMMAND);
  });

  it('appends --allow-origin for non-default http(s) origins', () => {
    expect(agentCommandForOrigin('https://custom.smartreq.app')).toBe('npx smartreq agent --allow-origin https://custom.smartreq.app');
    expect(agentCommandForOrigin('http://localhost:8080/')).toBe('npx smartreq agent --allow-origin http://localhost:8080');
  });

  it('falls back to the base command for missing, opaque, or non-http origins', () => {
    expect(agentCommandForOrigin()).toBe(AGENT_COMMAND);
    expect(agentCommandForOrigin('')).toBe(AGENT_COMMAND);
    expect(agentCommandForOrigin('null')).toBe(AGENT_COMMAND);
    expect(agentCommandForOrigin('file://')).toBe(AGENT_COMMAND);
    expect(agentCommandForOrigin('not-a-url')).toBe(AGENT_COMMAND);
  });

  it('includes --allow-origin in pingAgent unreachable messages when window origin is available', async () => {
    expect(agentRestartCommand('https://custom.smartreq.app')).toBe('npx smartreq agent --allow-origin https://custom.smartreq.app');
    expect(agentRestartCommand(undefined)).toBe(AGENT_COMMAND);

    const prevWindow = (globalThis as { window?: unknown }).window;
    const prevFetch = globalThis.fetch;
    (globalThis as { window?: unknown }).window = { location: { origin: 'https://custom.smartreq.app' } };
    globalThis.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as typeof fetch;
    try {
      const status = await pingAgent('http://127.0.0.1:9119', 'tok');
      expect(status.state).toBe('unreachable');
      if (status.state === 'unreachable') {
        expect(status.message).toContain('npx smartreq agent --allow-origin https://custom.smartreq.app');
      }
    } finally {
      (globalThis as { window?: unknown }).window = prevWindow;
      globalThis.fetch = prevFetch;
    }
  });
});
