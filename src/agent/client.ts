/**
 * App side of `smartreq agent`: settings, and sending a built request through the
 * agent with the result mapped to the same ApiResponse a direct fetch produces.
 */
import type { ApiResponse, FinalApiRequest } from '../types';
import { DEFAULT_TIMEOUT_MS, base64Utf8, errorResponse, normalizeUrl, parseSetCookie, precheckRequest, realApiCall, toHeaderRecord, type ApiCallOptions } from '../api';
import {
  AGENT_COMMAND,
  AGENT_DEFAULT_URL,
  AGENT_INFO_PATH,
  AGENT_MAX_TIMEOUT_MS,
  AGENT_REQUEST_PATH,
  AGENT_TOKEN_HEADER,
  agentCommandForOrigin,
  agentTimingPhases,
  isDefaultAllowedOrigin,
  type AgentBody,
  type AgentInfo,
  type AgentRequestEnvelope,
  type AgentResponseEnvelope,
  type AgentResponseError,
  type AgentResponseOk,
} from './protocol';

/** Current browser origin, or undefined when running outside a browser (e.g. Node tests). */
export const getCurrentOrigin = (): string | undefined =>
  typeof window !== 'undefined' && typeof window.location?.origin === 'string' ? window.location.origin : undefined;

/** Build the unreachable status message, including `--allow-origin <origin>` for non-default origins. */
export const formatUnreachableMessage = (url: string, origin: string | null | undefined = getCurrentOrigin()): string => {
  const command = agentCommandForOrigin(origin);
  const trimmed = origin?.trim();
  if (trimmed && !isDefaultAllowedOrigin(trimmed) && command !== AGENT_COMMAND) {
    return `Nothing answered at ${url}, or the agent refused ${trimmed}. Start it with: ${command}`;
  }
  return `Nothing answered at ${url}, or the agent refused this page. Check that ${AGENT_COMMAND} is running${trimmed ? ` and allows ${trimmed}` : ''}.`;
};

// ---------------------------------------------------------------------------
// Settings. The token is stored like the Gemini key: only in this browser's localStorage.

const SETTINGS_KEY = 'smartreq_agent';
const TOKEN_KEY = 'smartreq_agent_token';
export const AGENT_CHANGE_EVENT = 'smartreq:agent-change';

export interface AgentSettings {
  enabled: boolean;
  url: string;
  token: string;
}

export const getAgentSettings = (): AgentSettings => {
  try {
    const raw = JSON.parse(window.localStorage.getItem(SETTINGS_KEY) ?? '{}') as Partial<AgentSettings>;
    return {
      enabled: raw.enabled === true,
      url: typeof raw.url === 'string' && raw.url.trim() ? raw.url.trim() : AGENT_DEFAULT_URL,
      token: window.localStorage.getItem(TOKEN_KEY) ?? '',
    };
  } catch {
    return { enabled: false, url: AGENT_DEFAULT_URL, token: '' };
  }
};

export const setAgentSettings = (patch: Partial<AgentSettings>): void => {
  const next = { ...getAgentSettings(), ...patch };
  try {
    window.localStorage.setItem(SETTINGS_KEY, JSON.stringify({ enabled: next.enabled, url: next.url.trim() || AGENT_DEFAULT_URL }));
    if (next.token.trim()) window.localStorage.setItem(TOKEN_KEY, next.token.trim());
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    // Storage blocked: the settings stay as they were.
  }
  fallbackWarned = false;
  window.dispatchEvent(new Event(AGENT_CHANGE_EVENT));
};

// ---------------------------------------------------------------------------
// Envelope mapping

const bytesToBase64 = (bytes: Uint8Array): string => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
};

const base64ToBytes = (b64: string): Uint8Array => {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
};

/** The request as the agent expects it. Form data is serialised here, boundary included. */
export const toAgentRequest = async (req: FinalApiRequest, timeoutMs?: number): Promise<AgentRequestEnvelope> => {
  let headers = Object.entries(toHeaderRecord(req.headers));
  let body: AgentBody | undefined;
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.body !== undefined) {
    if (typeof req.body === 'string') body = { encoding: 'utf8', data: req.body };
    else {
      const encoded = new Response(req.body);
      const type = encoded.headers.get('content-type');
      headers = headers.filter(([k]) => k.toLowerCase() !== 'content-type');
      if (type) headers.push(['Content-Type', type]);
      body = { encoding: 'base64', data: bytesToBase64(new Uint8Array(await encoded.arrayBuffer())) };
    }
  }
  return {
    method: req.method,
    url: normalizeUrl(req.url),
    headers,
    ...(body ? { body } : {}),
    timeoutMs: timeoutMs === 0 ? AGENT_MAX_TIMEOUT_MS : timeoutMs,
    followRedirects: req.settings?.followRedirects !== false,
  };
};

const encoder = new TextEncoder();

/** Map a successful agent envelope to the response every panel already understands. */
export const fromAgentResponse = (env: AgentResponseOk, startTime: number): ApiResponse => {
  const headers: Record<string, string> = { ...env.headers };
  if (env.setCookie.length) headers['set-cookie'] = env.setCookie.join('\n');
  const contentType = (headers['content-type'] ?? '').toLowerCase();
  let body: unknown;
  if (contentType.startsWith('image/')) {
    const b64 = env.body.encoding === 'base64' ? env.body.data : base64Utf8(env.body.data);
    body = env.body.data ? `data:${contentType.split(';')[0]};base64,${b64}` : '';
  } else {
    const text = env.body.encoding === 'utf8' ? env.body.data : new TextDecoder().decode(base64ToBytes(env.body.data));
    body = text;
    if (text && (contentType.includes('/json') || contentType.includes('+json'))) {
      try {
        body = JSON.parse(text);
      } catch {
        /* malformed JSON stays as text */
      }
    }
  }
  const headerBytes = encoder.encode(Object.entries(headers).map(([k, v]) => `${k}: ${v}`).join('\r\n')).length;
  return {
    status: env.status,
    statusText: env.statusText,
    headers,
    body,
    duration: Date.now() - startTime,
    size: { headers: headerBytes, body: env.bodyBytes, total: headerBytes + env.bodyBytes },
    cookies: env.setCookie.flatMap(parseSetCookie),
    timing: agentTimingPhases(env.timings),
    via: 'agent',
  };
};

/** An agent-reported failure (upstream unreachable, timeout, refused call) as a status-0 response. */
export const fromAgentError = (env: Pick<AgentResponseError, 'error'>, startTime: number, timeoutMs?: number): ApiResponse => {
  const { code, message } = env.error;
  const r = (statusText: string, title: string, hint?: string) => ({ ...errorResponse(statusText, title, message, startTime, hint), via: 'agent' as const });
  switch (code) {
    case 'timeout':
      return r('Timeout', 'Request timed out', `The agent waited ${timeoutMs ? `${timeoutMs / 1000}s` : 'its time limit'}. Raise the timeout in the request Settings tab if the endpoint is slow.`);
    case 'unauthorized':
      return r('Agent Error', 'The agent rejected the pairing token', 'Copy the token the agent printed into Settings › Agent. A restarted agent prints a new token.');
    case 'forbidden_origin':
    case 'forbidden_host': {
      const origin = getCurrentOrigin();
      const command = agentCommandForOrigin(origin);
      return r(
        'Agent Error',
        'The agent refused this app',
        command !== AGENT_COMMAND ? `Start it with: ${command}` : `Start it with ${AGENT_COMMAND}${origin ? ` --allow-origin ${origin}` : ''}`
      );
    }
    case 'response_too_large':
      return r('Agent Error', 'Response too large', 'Start the agent with a larger --max-body if you need it.');
    case 'request_too_large':
      return r('Agent Error', 'Request too large', 'Start the agent with a larger --max-body if you need it.');
    case 'bad_request':
      return r('Agent Error', 'The agent could not send this request');
    default:
      return r('Network Error', 'Could not send request', 'The agent could not reach the server. Check the URL and that the server is running.');
  }
};

// ---------------------------------------------------------------------------
// Sending

let fallbackWarned = false;

/** True once per stretch of agent failures, so the fallback toast isn't shown on every send. */
export const shouldWarnFallback = (): boolean => {
  if (fallbackWarned) return false;
  fallbackWarned = true;
  return true;
};

const agentEndpoint = (base: string, path: string) => `${base.trim().replace(/\/+$/, '')}${path}`;

export interface AgentSendResult {
  response: ApiResponse;
  /** The agent couldn't be reached, so the request was sent directly. */
  fellBack?: boolean;
}

/**
 * Send through the agent when it's enabled, else (or when it can't be reached) with fetch().
 * Never throws, like realApiCall.
 */
export const sendRequest = async (req: FinalApiRequest, options: ApiCallOptions = {}, settings: AgentSettings = getAgentSettings()): Promise<AgentSendResult> => {
  if (!settings.enabled) return { response: await realApiCall(req, options) };
  const startTime = Date.now();
  const problem = precheckRequest(req, startTime);
  if (problem) return { response: problem };
  if (!/^https?:/i.test(normalizeUrl(req.url))) return { response: await realApiCall(req, options) };

  const timeoutMs = options.timeoutMs ?? req.settings?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let abortReason: 'timeout' | 'cancelled' | null = null;
  // The agent enforces the timeout; this is a backstop in case the agent itself stalls.
  const backstop = timeoutMs > 0 ? setTimeout(() => ((abortReason = 'timeout'), controller.abort()), timeoutMs + 5000) : undefined;
  const onAbort = () => {
    abortReason = 'cancelled';
    controller.abort();
  };
  if (options.signal?.aborted) onAbort();
  else options.signal?.addEventListener('abort', onAbort, { once: true });

  try {
    let res: Response;
    try {
      const envelope = await toAgentRequest(req, timeoutMs);
      res = await fetch(agentEndpoint(settings.url, AGENT_REQUEST_PATH), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [AGENT_TOKEN_HEADER]: settings.token },
        body: JSON.stringify(envelope),
        signal: controller.signal,
      });
    } catch {
      if (abortReason === 'cancelled') return { response: errorResponse('Cancelled', 'Request cancelled', 'The request was cancelled before a response arrived.', startTime) };
      if (abortReason === 'timeout') return { response: fromAgentError({ error: { code: 'timeout', message: `No response within ${timeoutMs / 1000}s.` } }, startTime, timeoutMs) };
      // Not running, wrong URL, or it refused this origin (refusals carry no CORS headers, so they look the same).
      return { response: await realApiCall(req, options), fellBack: true };
    }
    let json: AgentResponseEnvelope;
    try {
      json = (await res.json()) as AgentResponseEnvelope;
    } catch {
      if (abortReason === 'cancelled') return { response: errorResponse('Cancelled', 'Request cancelled', 'The request was cancelled before a response arrived.', startTime) };
      return { response: fromAgentError({ error: { code: 'network', message: `The agent answered ${res.status} without a readable result. Is ${settings.url} the SmartReq agent?` } }, startTime) };
    }
    fallbackWarned = false;
    if (json && json.ok === true) return { response: fromAgentResponse(json, startTime) };
    if (json && json.ok === false && json.error) return { response: fromAgentError(json, startTime, timeoutMs) };
    return { response: fromAgentError({ error: { code: 'network', message: `Unexpected answer from ${settings.url}.` } }, startTime) };
  } finally {
    if (backstop) clearTimeout(backstop);
    options.signal?.removeEventListener('abort', onAbort);
  }
};

export type AgentStatus =
  | { state: 'connected'; info: AgentInfo }
  | { state: 'unauthorized' }
  | { state: 'unreachable'; message: string };

/** Check the agent is there and the token is right. */
export const pingAgent = async (url: string, token: string, timeoutMs = 3000, origin: string | null | undefined = getCurrentOrigin()): Promise<AgentStatus> => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(agentEndpoint(url, AGENT_INFO_PATH), { headers: { [AGENT_TOKEN_HEADER]: token }, signal: controller.signal });
    if (res.status === 401) return { state: 'unauthorized' };
    const info = (await res.json().catch(() => null)) as AgentInfo | null;
    if (!res.ok || !info || info.name !== 'smartreq-agent') return { state: 'unreachable', message: `${url} answered, but it isn't the SmartReq agent.` };
    fallbackWarned = false;
    return { state: 'connected', info };
  } catch {
    return {
      state: 'unreachable',
      message: formatUnreachableMessage(url, origin),
    };
  } finally {
    clearTimeout(timer);
  }
};
