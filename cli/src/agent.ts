/**
 * `smartreq agent`: a local HTTP helper the SmartReq app sends requests through,
 * so the browser's CORS, forbidden-header, Set-Cookie, TLS and timing limits
 * don't apply.
 *
 * A local server that makes arbitrary requests is a confused deputy: any web page
 * the user visits could try to use it. Every call must pass all of these:
 *  - it listens on 127.0.0.1 only;
 *  - the Host header is 127.0.0.1:<port> or localhost:<port> (DNS rebinding);
 *  - the Origin is on the allow list (no Origin: rejected unless --allow-no-origin);
 *  - it carries the pairing token in X-SmartReq-Agent-Token (constant-time compare).
 * Only allowed origins get CORS headers on POST /v1/request (and its preflight),
 * including the Private Network Access header.
 *
 * Exception for pairing diagnostics: GET /v1/info (and its OPTIONS preflight)
 * echoes CORS headers on HTTP 403 `forbidden_origin` responses with only the
 * static error code and message (never the token, agent version, or upstream
 * configuration). Accepted tradeoff: an untrusted web page can detect whether a
 * local agent is listening on port 9119, but it cannot read agent metadata or
 * send requests through POST /v1/request.
 */
import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import type { Readable } from 'node:stream';
import {
  AGENT_DEFAULT_ALLOWED_ORIGINS,
  AGENT_DEFAULT_MAX_BODY,
  AGENT_DEFAULT_TIMEOUT_MS,
  AGENT_INFO_PATH,
  AGENT_MAX_REDIRECTS,
  AGENT_MAX_TIMEOUT_MS,
  AGENT_PROTOCOL_VERSION,
  AGENT_REQUEST_PATH,
  AGENT_TOKEN_HEADER,
  type AgentBody,
  type AgentErrorCode,
  type AgentInfo,
  type AgentRequestEnvelope,
  type AgentResponseEnvelope,
  type AgentResponseError,
  type AgentResponseOk,
  type AgentTimings,
} from '../../src/agent/protocol';

/** The app's dev server, `vite preview` and the e2e preview port. */
export const DEFAULT_ALLOWED_ORIGINS = [...AGENT_DEFAULT_ALLOWED_ORIGINS];

export interface AgentOptions {
  /** 0 picks a free port. */
  port: number;
  token: string;
  allowedOrigins: string[];
  /** Skip TLS certificate verification for upstream requests. */
  insecure?: boolean;
  /** Accept calls without an Origin header (curl, scripts). They still need the token. */
  allowNoOrigin?: boolean;
  maxBodyBytes?: number;
  version: string;
  log?: (line: string) => void;
}

/** 32 random bytes, base64url: 43 characters. */
export const generateToken = (): string => randomBytes(32).toString('base64url');

const digest = (s: string) => createHash('sha256').update(s, 'utf8').digest();

/** Constant-time comparison (hashing first makes the lengths equal, so length doesn't leak either). */
export const tokenMatches = (expected: string, given: string | string[] | undefined): boolean => {
  if (typeof given !== 'string' || !given || !expected) return false;
  return timingSafeEqual(digest(expected), digest(given));
};

/** DNS-rebinding defence: a rebound name would arrive with its own Host. */
export const hostAllowed = (host: string | undefined, port: number): boolean =>
  !!host && (host.toLowerCase() === `127.0.0.1:${port}` || host.toLowerCase() === `localhost:${port}`);

/** Canonical form of an origin given on the command line, or null when it isn't an http(s) origin. */
export const normalizeOrigin = (value: string): string | null => {
  try {
    const u = new URL(value.trim());
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    if (u.pathname !== '/' || u.search || u.hash || u.username || u.password) return null;
    return u.origin;
  } catch {
    return null;
  }
};

export const originAllowed = (origin: string | undefined, allowed: readonly string[]): boolean => !!origin && origin !== 'null' && allowed.includes(origin);

export type Verdict = { ok: true; corsOrigin?: string } | { ok: false; status: number; code: AgentErrorCode; message: string; corsOrigin?: string };

/**
 * Who may talk to the agent. Host and Origin are checked before anything else;
 * the token is checked after preflights, since browsers can't add headers to those.
 */
export const checkCaller = (
  headers: http.IncomingHttpHeaders,
  method: string,
  o: Pick<AgentOptions, 'token' | 'allowedOrigins' | 'allowNoOrigin'> & { port: number }
): Verdict => {
  if (!hostAllowed(headers.host, o.port)) {
    return { ok: false, status: 403, code: 'forbidden_host', message: `Host must be 127.0.0.1:${o.port} or localhost:${o.port}.` };
  }
  const origin = headers.origin;
  let corsOrigin: string | undefined;
  if (origin === undefined) {
    if (!o.allowNoOrigin) return { ok: false, status: 403, code: 'forbidden_origin', message: 'Requests without an Origin header are not accepted. Start the agent with --allow-no-origin to allow scripts.' };
  } else if (!originAllowed(origin, o.allowedOrigins)) {
    return { ok: false, status: 403, code: 'forbidden_origin', message: `Origin ${origin} is not allowed. Start the agent with --allow-origin ${origin} if you trust it.` };
  } else corsOrigin = origin;
  if (method === 'OPTIONS') return { ok: true, corsOrigin };
  if (!tokenMatches(o.token, headers[AGENT_TOKEN_HEADER.toLowerCase()])) {
    return { ok: false, status: 401, code: 'unauthorized', message: 'Missing or wrong pairing token.', corsOrigin };
  }
  return { ok: true, corsOrigin };
};

/** Headers for a preflight from an allowed origin (or /v1/info diagnostics), including Private Network Access. */
export const preflightHeaders = (
  origin: string,
  requestHeaders: http.IncomingHttpHeaders,
  methods = 'GET, POST, OPTIONS'
): Record<string, string> => {
  const h: Record<string, string> = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': methods,
    'Access-Control-Allow-Headers': `Content-Type, ${AGENT_TOKEN_HEADER}`,
    'Access-Control-Max-Age': '600',
    Vary: 'Origin, Access-Control-Request-Private-Network',
  };
  if (String(requestHeaders['access-control-request-private-network']).toLowerCase() === 'true') h['Access-Control-Allow-Private-Network'] = 'true';
  return h;
};

// ---------------------------------------------------------------------------
// Upstream requests

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const BINARY_TYPE = /^(image|audio|video|font)\/|application\/(octet-stream|pdf|zip|gzip|x-tar|wasm|x-protobuf|protobuf|vnd\.)/i;

class AgentFailure extends Error {
  constructor(
    readonly code: AgentErrorCode,
    message: string
  ) {
    super(message);
  }
}

/** Text when the bytes are valid UTF-8 and the type isn't binary, else base64. */
export const encodeBody = (bytes: Buffer, contentType = ''): AgentBody => {
  if (!bytes.length) return { encoding: 'utf8', data: '' };
  if (!BINARY_TYPE.test(contentType)) {
    try {
      return { encoding: 'utf8', data: new TextDecoder('utf-8', { fatal: true }).decode(bytes) };
    } catch {
      /* binary after all */
    }
  }
  return { encoding: 'base64', data: bytes.toString('base64') };
};

export const decodeBody = (body: AgentBody | undefined): Buffer | undefined => {
  if (!body) return undefined;
  return body.encoding === 'base64' ? Buffer.from(body.data, 'base64') : Buffer.from(body.data, 'utf8');
};

/** Validate an envelope from the app. Throws AgentFailure('bad_request'). */
export const parseEnvelope = (raw: unknown): AgentRequestEnvelope => {
  const bad = (m: string) => new AgentFailure('bad_request', m);
  if (!raw || typeof raw !== 'object') throw bad('The request must be a JSON object.');
  const e = raw as Record<string, unknown>;
  if (typeof e.method !== 'string' || !/^[A-Za-z]+$/.test(e.method)) throw bad('method must be an HTTP method.');
  if (typeof e.url !== 'string') throw bad('url is required.');
  let u: URL;
  try {
    u = new URL(e.url);
  } catch {
    throw bad(`"${e.url}" is not a valid URL.`);
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw bad(`Only http and https URLs can be sent (got ${u.protocol}).`);
  const headers = e.headers ?? [];
  if (!Array.isArray(headers) || !headers.every((h) => Array.isArray(h) && h.length === 2 && typeof h[0] === 'string' && typeof h[1] === 'string')) {
    throw bad('headers must be a list of [name, value] pairs.');
  }
  const body = e.body as AgentBody | undefined;
  if (body !== undefined && (typeof body !== 'object' || !body || !['utf8', 'base64'].includes(body.encoding) || typeof body.data !== 'string')) {
    throw bad('body must be { encoding: "utf8" | "base64", data }.');
  }
  if (e.timeoutMs !== undefined && (typeof e.timeoutMs !== 'number' || !(e.timeoutMs >= 0))) throw bad('timeoutMs must be a positive number.');
  return {
    method: e.method.toUpperCase(),
    url: u.href,
    headers: headers as [string, string][],
    body,
    timeoutMs: e.timeoutMs as number | undefined,
    followRedirects: e.followRedirects !== false,
  };
};

interface Hop {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  setCookie: string[];
  location?: string;
  bytes?: Buffer;
  httpVersion: string;
  timings: AgentTimings;
}

interface HopOptions {
  insecure: boolean;
  maxBodyBytes: number;
  signal: AbortSignal;
}

const decompress = (res: http.IncomingMessage): Readable => {
  const enc = String(res.headers['content-encoding'] ?? '').trim().toLowerCase();
  if (enc === 'gzip' || enc === 'x-gzip') return res.pipe(zlib.createGunzip());
  if (enc === 'deflate') return res.pipe(zlib.createInflate());
  if (enc === 'br') return res.pipe(zlib.createBrotliDecompress());
  return res;
};

const sendOnce = (url: URL, method: string, headers: [string, string][], body: Buffer | undefined, o: HopOptions): Promise<Hop> =>
  new Promise((resolve, reject) => {
    const outgoing: Record<string, string | string[]> = {};
    for (const [k, v] of headers) {
      const key = k.trim();
      if (!key) continue;
      const prev = outgoing[key];
      outgoing[key] = prev === undefined ? v : Array.isArray(prev) ? [...prev, v] : [prev, v];
    }
    const has = (name: string) => Object.keys(outgoing).some((k) => k.toLowerCase() === name);
    // Like a browser: ask for compression unless the caller chose, and decode it below.
    if (!has('accept-encoding')) outgoing['Accept-Encoding'] = 'gzip, deflate, br';
    if (!has('user-agent')) outgoing['User-Agent'] = 'SmartReq-Agent';
    if (!has('accept')) outgoing.Accept = '*/*';
    if (body && !has('content-length') && !has('transfer-encoding')) outgoing['Content-Length'] = String(body.length);

    const t0 = performance.now();
    let tLookup: number | undefined;
    let tConnect: number | undefined;
    let tTls: number | undefined;
    let tResponse = 0;
    let settled = false;
    const fail = (e: unknown) => {
      if (settled) return;
      settled = true;
      reject(e);
    };

    let req: http.ClientRequest;
    try {
      const mod = url.protocol === 'https:' ? https : http;
      // A fresh connection per request: no pooling, so DNS, connect and TLS are always measured.
      req = mod.request(url, { method, headers: outgoing, agent: false, rejectUnauthorized: !o.insecure, signal: o.signal });
    } catch (e) {
      // Invalid header names or values.
      return fail(new AgentFailure('bad_request', (e as Error).message));
    }
    req.once('socket', (socket) => {
      socket.once('lookup', () => (tLookup = performance.now()));
      socket.once('connect', () => (tConnect = performance.now()));
      socket.once('secureConnect', () => (tTls = performance.now()));
    });
    req.once('error', fail);
    o.signal.addEventListener('abort', () => fail(new Error('aborted')), { once: true });
    req.once('response', (res) => {
      tResponse = performance.now();
      const resHeaders: Record<string, string> = {};
      const setCookie: string[] = [];
      for (let i = 0; i < res.rawHeaders.length; i += 2) {
        const name = res.rawHeaders[i].toLowerCase();
        const value = res.rawHeaders[i + 1];
        if (name === 'set-cookie') setCookie.push(value);
        else resHeaders[name] = name in resHeaders ? `${resHeaders[name]}, ${value}` : value;
      }
      const timings = (): AgentTimings => {
        const tEnd = performance.now();
        const ready = tTls ?? tConnect ?? t0;
        return {
          ...(tLookup !== undefined ? { dns: tLookup - t0 } : {}),
          ...(tConnect !== undefined ? { connect: tConnect - (tLookup ?? t0) } : {}),
          ...(tTls !== undefined && tConnect !== undefined ? { tls: tTls - tConnect } : {}),
          ttfb: tResponse - ready,
          download: tEnd - tResponse,
          total: tEnd - t0,
        };
      };
      const hop = (bytes?: Buffer): Hop => ({
        status: res.statusCode ?? 0,
        statusText: res.statusMessage ?? '',
        headers: resHeaders,
        setCookie,
        location: typeof res.headers.location === 'string' ? res.headers.location : undefined,
        bytes,
        httpVersion: res.httpVersion,
        timings: timings(),
      });
      const stream = decompress(res);
      const chunks: Buffer[] = [];
      let size = 0;
      stream.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > o.maxBodyBytes) {
          fail(new AgentFailure('response_too_large', `The response body is larger than ${Math.round(o.maxBodyBytes / 1024 / 1024)} MB, the agent's limit (--max-body).`));
          res.destroy();
          stream.destroy();
          return;
        }
        chunks.push(chunk);
      });
      stream.once('error', (e) => fail(new AgentFailure('network', `Could not read the response: ${e.message}`)));
      res.once('error', fail);
      stream.once('end', () => {
        if (settled) return;
        settled = true;
        resolve(hop(Buffer.concat(chunks)));
      });
    });
    req.end(body && method !== 'GET' && method !== 'HEAD' ? body : undefined);
  });

const networkMessage = (e: unknown, url: URL): string => {
  const err = e as { code?: string; message?: string; cause?: { code?: string } };
  const code = err.code ?? err.cause?.code;
  const tls = code && /CERT|SSL|TLS|SELF_SIGNED/i.test(code);
  return `Could not reach ${url.host} (${code ?? err.message ?? 'unknown error'}).${tls ? ' The certificate was rejected. Start the agent with --insecure to skip verification for a server you trust.' : ''}`;
};

/** Send an envelope upstream, following http(s) redirects. Never throws. */
export const executeEnvelope = async (
  env: AgentRequestEnvelope,
  o: { insecure: boolean; maxBodyBytes: number; signal?: AbortSignal }
): Promise<{ httpStatus: number; envelope: AgentResponseEnvelope }> => {
  const start = performance.now();
  const timeoutMs = Math.min(env.timeoutMs || AGENT_DEFAULT_TIMEOUT_MS, AGENT_MAX_TIMEOUT_MS);
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onAbort = () => controller.abort();
  o.signal?.addEventListener('abort', onAbort, { once: true });
  const failure = (httpStatus: number, code: AgentErrorCode, message: string) => ({
    httpStatus,
    envelope: { ok: false, error: { code, message }, timings: { total: performance.now() - start } } as AgentResponseError,
  });

  let url = new URL(env.url);
  let method = env.method;
  let headers = env.headers;
  let body = decodeBody(env.body);
  let redirects = 0;
  try {
    if (body && body.length > o.maxBodyBytes) return failure(413, 'request_too_large', 'The request body is larger than the agent allows (--max-body).');
    for (;;) {
      const follow = env.followRedirects !== false && redirects < AGENT_MAX_REDIRECTS;
      const hop = await sendOnce(url, method, headers, body, { insecure: o.insecure, maxBodyBytes: o.maxBodyBytes, signal: controller.signal });
      const next = follow && REDIRECTS.has(hop.status) && hop.location ? safeRedirect(hop.location, url) : null;
      if (!next) {
        const contentType = hop.headers['content-type'] ?? '';
        const bytes = hop.bytes ?? Buffer.alloc(0);
        const envelope: AgentResponseOk = {
          ok: true,
          status: hop.status,
          statusText: hop.statusText,
          headers: hop.headers,
          setCookie: hop.setCookie,
          body: encodeBody(bytes, contentType),
          bodyBytes: bytes.length,
          timings: { ...hop.timings, total: performance.now() - start },
          url: url.href,
          redirects,
          httpVersion: hop.httpVersion,
        };
        return { httpStatus: 200, envelope };
      }
      redirects += 1;
      // Same rules as fetch: 303 (and 301/302 after POST) become GET without a body,
      // and credentials don't follow a redirect to another origin.
      if (hop.status === 303 || ((hop.status === 301 || hop.status === 302) && method === 'POST')) {
        method = method === 'HEAD' ? 'HEAD' : 'GET';
        body = undefined;
        headers = headers.filter(([k]) => !/^(content-type|content-length|transfer-encoding)$/i.test(k.trim()));
      }
      if (next.origin !== url.origin) headers = headers.filter(([k]) => !/^(authorization|cookie|host)$/i.test(k.trim()));
      url = next;
    }
  } catch (e) {
    if (timedOut) return failure(504, 'timeout', `No response within ${timeoutMs / 1000}s.`);
    if (e instanceof AgentFailure) return failure(e.code === 'bad_request' ? 400 : 502, e.code, e.message);
    if (o.signal?.aborted) return failure(499, 'network', 'The app cancelled the request.');
    return failure(502, 'network', networkMessage(e, url));
  } finally {
    clearTimeout(timer);
    o.signal?.removeEventListener('abort', onAbort);
  }
};

/** Only http(s) redirects are followed; anything else (file:, data:, ...) is returned as the 3xx response. */
export const safeRedirect = (location: string, base: URL): URL | null => {
  try {
    const next = new URL(location, base);
    return next.protocol === 'http:' || next.protocol === 'https:' ? next : null;
  } catch {
    return null;
  }
};

// ---------------------------------------------------------------------------
// Server

const readBody = (req: http.IncomingMessage, limit: number): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (declared > limit) return reject(new AgentFailure('request_too_large', 'The request is larger than the agent allows (--max-body).'));
    const chunks: Buffer[] = [];
    let size = 0;
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > limit) {
        reject(new AgentFailure('request_too_large', 'The request is larger than the agent allows (--max-body).'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.once('end', () => resolve(Buffer.concat(chunks)));
    req.once('error', reject);
  });

const sendJson = (res: http.ServerResponse, status: number, payload: unknown, extra: Record<string, string> = {}) => {
  if (res.headersSent || res.destroyed) return;
  const text = JSON.stringify(payload);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', ...extra });
  res.end(text);
};

/** The request handler, separate from listen() so tests can drive it on any port. */
export const createAgentHandler = (o: AgentOptions, getPort: () => number) => {
  const maxBodyBytes = o.maxBodyBytes ?? AGENT_DEFAULT_MAX_BODY;
  // base64 grows data by a third; leave room for headers and JSON.
  const envelopeLimit = Math.ceil((maxBodyBytes * 4) / 3) + 1024 * 1024;
  const info: AgentInfo = { name: 'smartreq-agent', version: o.version, protocol: AGENT_PROTOCOL_VERSION, insecure: !!o.insecure, maxBodyBytes };

  return async (req: http.IncomingMessage, res: http.ServerResponse) => {
    const method = req.method ?? 'GET';
    const path = (req.url ?? '/').split('?')[0];
    const verdict = checkCaller(req.headers, method, { ...o, port: getPort() });
    const cors: Record<string, string> = verdict.corsOrigin ? { 'Access-Control-Allow-Origin': verdict.corsOrigin, Vary: 'Origin' } : {};
    if (!verdict.ok) {
      // Allow GET /v1/info (and its OPTIONS preflight) to surface a CORS-readable
      // HTTP 403 `forbidden_origin` payload so hosted origins can show exact
      // `--allow-origin` pairing instructions. Never emit CORS headers on
      // POST /v1/request, DNS-rebinding (`forbidden_host`), or invalid origins.
      // Accepted tradeoff: an untrusted page can detect that an agent is listening
      // on port 9119, but receives only the static error code and message.
      const rawOrigin = req.headers.origin;
      const diagnosticOrigin = typeof rawOrigin === 'string' && rawOrigin !== 'null' ? normalizeOrigin(rawOrigin) : null;
      const canExposeOriginDiagnostic = verdict.code === 'forbidden_origin' && path === AGENT_INFO_PATH && diagnosticOrigin !== null && rawOrigin === diagnosticOrigin;
      if (canExposeOriginDiagnostic && method === 'OPTIONS') {
        res.writeHead(204, preflightHeaders(diagnosticOrigin, req.headers, 'GET, OPTIONS'));
        return res.end();
      }
      const errorCors = canExposeOriginDiagnostic && method === 'GET' ? { 'Access-Control-Allow-Origin': diagnosticOrigin, Vary: 'Origin' } : cors;
      o.log?.(`refused ${method} ${req.url}: ${verdict.message}`);
      return sendJson(res, verdict.status, { ok: false, error: { code: verdict.code, message: verdict.message } }, errorCors);
    }
    if (method === 'OPTIONS') {
      if (!verdict.corsOrigin) {
        res.writeHead(204);
        return res.end();
      }
      res.writeHead(204, preflightHeaders(verdict.corsOrigin, req.headers));
      return res.end();
    }
    if (path === AGENT_INFO_PATH && method === 'GET') return sendJson(res, 200, info, cors);
    if (path !== AGENT_REQUEST_PATH || method !== 'POST') {
      return sendJson(res, 404, { ok: false, error: { code: 'not_found', message: `Use GET ${AGENT_INFO_PATH} or POST ${AGENT_REQUEST_PATH}.` } }, cors);
    }
    if (!/^application\/json\b/i.test(String(req.headers['content-type'] ?? ''))) {
      return sendJson(res, 415, { ok: false, error: { code: 'bad_request', message: 'Send the request envelope as application/json.' } }, cors);
    }
    let env: AgentRequestEnvelope;
    try {
      const raw = await readBody(req, envelopeLimit);
      let json: unknown;
      try {
        json = JSON.parse(raw.toString('utf8'));
      } catch {
        throw new AgentFailure('bad_request', 'The request envelope is not valid JSON.');
      }
      env = parseEnvelope(json);
    } catch (e) {
      const f = e instanceof AgentFailure ? e : new AgentFailure('bad_request', (e as Error).message);
      return sendJson(res, f.code === 'request_too_large' ? 413 : 400, { ok: false, error: { code: f.code, message: f.message } }, { ...cors, Connection: 'close' });
    }
    // The app gave up (Cancel, timeout): stop the upstream request too.
    const gone = new AbortController();
    res.once('close', () => {
      if (!res.writableEnded) gone.abort();
    });
    const { httpStatus, envelope } = await executeEnvelope(env, { insecure: !!o.insecure, maxBodyBytes, signal: gone.signal });
    const target = (() => {
      const u = new URL(env.url);
      return `${u.origin}${u.pathname}`;
    })();
    o.log?.(`${env.method} ${target} → ${envelope.ok ? envelope.status : envelope.error.code} ${Math.round(envelope.timings?.total ?? 0)}ms`);
    sendJson(res, httpStatus, envelope, cors);
  };
};

export interface RunningAgent {
  server: http.Server;
  port: number;
  url: string;
  close: () => Promise<void>;
}

/** Start the agent on 127.0.0.1. Nothing else is ever bound. */
export const startAgent = (o: AgentOptions): Promise<RunningAgent> =>
  new Promise((resolve, reject) => {
    if (!o.token || o.token.length < 32) return reject(new Error('The pairing token must be at least 32 characters.'));
    let port = o.port;
    const handler = createAgentHandler(o, () => port);
    const server = http.createServer((req, res) => {
      handler(req, res).catch((e) => sendJson(res, 500, { ok: false, error: { code: 'network', message: (e as Error).message } }));
    });
    server.headersTimeout = 30_000;
    server.requestTimeout = AGENT_MAX_TIMEOUT_MS + 60_000;
    server.once('error', reject);
    server.listen(o.port, '127.0.0.1', () => {
      const addr = server.address();
      port = typeof addr === 'object' && addr ? addr.port : o.port;
      resolve({
        server,
        port,
        url: `http://127.0.0.1:${port}`,
        close: () =>
          new Promise<void>((done) => {
            server.closeAllConnections?.();
            server.close(() => done());
          }),
      });
    });
  });

export { AGENT_TOKEN_HEADER };
