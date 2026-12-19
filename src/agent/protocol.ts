/**
 * Wire protocol between the app and `smartreq agent`, the local helper that sends
 * requests from Node so the browser's CORS, forbidden-header, cookie, TLS and
 * timing limits don't apply. Shared by the app (src/agent/client.ts) and the CLI
 * (cli/src/agent.ts); keep it free of DOM and Node APIs.
 */

/** Bumped when the envelope changes incompatibly. */
export const AGENT_PROTOCOL_VERSION = 1;
export const AGENT_DEFAULT_PORT = 9119;
export const AGENT_DEFAULT_URL = `http://127.0.0.1:${AGENT_DEFAULT_PORT}`;
/** Header carrying the pairing token on every call. */
export const AGENT_TOKEN_HEADER = 'X-SmartReq-Agent-Token';
export const AGENT_INFO_PATH = '/v1/info';
export const AGENT_REQUEST_PATH = '/v1/request';
/** Default cap for request and response bodies, in bytes. */
export const AGENT_DEFAULT_MAX_BODY = 50 * 1024 * 1024;
export const AGENT_DEFAULT_TIMEOUT_MS = 30_000;
/** Longest timeout the agent accepts from the app. */
export const AGENT_MAX_TIMEOUT_MS = 10 * 60_000;
export const AGENT_MAX_REDIRECTS = 10;

/** A request or response body on the wire. Binary data is base64. */
export interface AgentBody {
  encoding: 'utf8' | 'base64';
  data: string;
}

/** POST /v1/request */
export interface AgentRequestEnvelope {
  method: string;
  url: string;
  /** Header pairs in order. Any header may be set, including Cookie, Host, Origin and User-Agent. */
  headers: [string, string][];
  body?: AgentBody;
  /** 0 or missing: the agent's default. Capped at AGENT_MAX_TIMEOUT_MS. */
  timeoutMs?: number;
  /** Follow http(s) redirects (default true). Redirects to any other scheme are never followed. */
  followRedirects?: boolean;
}

/** Phase durations in ms. Phases that didn't happen (a reused connection, plain HTTP) are absent. */
export interface AgentTimings {
  dns?: number;
  connect?: number;
  tls?: number;
  /** Request sent until the first response byte. */
  ttfb: number;
  download: number;
  total: number;
}

export interface AgentResponseOk {
  ok: true;
  status: number;
  statusText: string;
  /** Lower-case names. Repeated headers are joined with ", ", except set-cookie (see setCookie). */
  headers: Record<string, string>;
  /** Every Set-Cookie header, one entry each. */
  setCookie: string[];
  body: AgentBody;
  /** Decoded body size in bytes. */
  bodyBytes: number;
  timings: AgentTimings;
  /** The URL that answered, after redirects. */
  url: string;
  redirects: number;
  httpVersion: string;
}

export type AgentErrorCode =
  | 'unauthorized'
  | 'forbidden_origin'
  | 'forbidden_host'
  | 'bad_request'
  | 'request_too_large'
  | 'response_too_large'
  | 'timeout'
  | 'network'
  | 'not_found';

export interface AgentResponseError {
  ok: false;
  error: { code: AgentErrorCode; message: string };
  /** Present for failures after the request started. */
  timings?: Partial<AgentTimings>;
}

export type AgentResponseEnvelope = AgentResponseOk | AgentResponseError;

/** GET /v1/info */
export interface AgentInfo {
  name: 'smartreq-agent';
  version: string;
  protocol: number;
  insecure: boolean;
  maxBodyBytes: number;
}

/** Timeline phase names used by the response panels, in display order. */
export const agentTimingPhases = (t: AgentTimings): Record<string, number> => {
  const phases: Record<string, number> = {};
  if (t.dns !== undefined) phases['DNS Lookup'] = t.dns;
  if (t.connect !== undefined) phases['TCP Handshake'] = t.connect + (t.tls ?? 0);
  if (t.tls !== undefined) phases['SSL Handshake'] = t.tls;
  phases['Waiting (TTFB)'] = t.ttfb;
  phases['Content Download'] = t.download;
  return phases;
};

/** Local development origins the CLI agent allows without --allow-origin. */
export const AGENT_DEFAULT_ALLOWED_ORIGINS: readonly string[] = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'http://localhost:5175',
  'http://127.0.0.1:5175',
];

/** The base one-line command the app suggests. */
export const AGENT_COMMAND = 'npx smartreq agent';

/**
 * Format the CLI command for the given app origin.
 * Appends `--allow-origin <origin>` whenever the origin is outside the CLI's
 * built-in local dev allowlist (or when `forceAllowOrigin` is set, e.g. for
 * restart instructions after an `origin_blocked` response).
 */
export const formatAgentCommand = (origin?: string | null, options?: { forceAllowOrigin?: boolean }): string => {
  const trimmed = origin?.trim();
  if (!trimmed || trimmed === 'null') return AGENT_COMMAND;
  let normalized: string;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return AGENT_COMMAND;
    normalized = parsed.origin;
  } catch {
    return AGENT_COMMAND;
  }
  if (!options?.forceAllowOrigin && AGENT_DEFAULT_ALLOWED_ORIGINS.includes(normalized)) {
    return AGENT_COMMAND;
  }
  return `${AGENT_COMMAND} --allow-origin ${normalized}`;
};
