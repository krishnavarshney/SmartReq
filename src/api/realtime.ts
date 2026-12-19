/**
 * Live connections for WebSocket and Server-Sent Events requests, one per tab.
 *
 * Sessions live in a small external store (not React state) so a connection
 * keeps running while you look at another tab, and React subscribes with
 * useSyncExternalStore.
 *
 * SSE uses fetch() streaming instead of EventSource, so it can send headers,
 * auth and a POST body (common for streaming AI APIs), and shows HTTP errors.
 */
import type { FinalApiRequest, RequestProtocol } from '../types';
import { createSseParser } from '../utils/sse';
import { normalizeUrl } from './index';

export type RealtimeStatus = 'connecting' | 'open' | 'closed';

export interface RealtimeMessage {
  id: number;
  /** in: from the server, out: sent by you, system: connection events. */
  dir: 'in' | 'out' | 'system';
  text: string;
  /** SSE event name (when not `message`), or `binary` for binary WebSocket frames. */
  event?: string;
  /** SSE `id:` field. */
  eventId?: string;
  at: number;
  bytes: number;
  level?: 'info' | 'warning' | 'error';
}

export interface RealtimeSession {
  protocol: Exclude<RequestProtocol, 'http'>;
  url: string;
  status: RealtimeStatus;
  openedAt?: number;
  closedAt?: number;
  messages: RealtimeMessage[];
  /** Messages dropped from the start of the log to keep memory bounded. */
  dropped: number;
  received: number;
  sent: number;
}

interface Entry {
  session: RealtimeSession;
  pending: RealtimeMessage[];
  close: () => void;
  send?: (text: string) => void;
}

type PendingMessage = Omit<RealtimeMessage, 'id' | 'at' | 'bytes'> & { bytes?: number };

export const MAX_MESSAGES = 2000;
const FLUSH_FALLBACK_MS = 16;

const entries = new Map<string, Entry>();
const dirty = new Map<string, Entry>();
const listeners = new Set<() => void>();
let nextId = 1;
let rafId: ReturnType<typeof requestAnimationFrame> | null = null;
let timerId: ReturnType<typeof setTimeout> | null = null;

const emit = () => listeners.forEach((l) => l());

export const subscribeRealtime = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};

export const getRealtimeSession = (tabId: string | undefined): RealtimeSession | undefined => (tabId ? entries.get(tabId)?.session : undefined);

const textEncoder = new TextEncoder();
const byteSize = (s: string) => textEncoder.encode(s).length;

const cancelScheduledFlush = () => {
  if (rafId !== null) {
    if (typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
    rafId = null;
  }
  if (timerId !== null) {
    clearTimeout(timerId);
    timerId = null;
  }
};

const flushEntry = (tabId: string, entry: Entry): boolean => {
  if (dirty.get(tabId) === entry) {
    dirty.delete(tabId);
    if (dirty.size === 0) cancelScheduledFlush();
  }
  const pending = entry.pending;
  if (pending.length === 0) return false;
  entry.pending = [];
  if (entries.get(tabId) !== entry) return false; // a newer connection replaced this one

  const s = entry.session;
  let { received, sent, dropped } = s;
  for (let i = 0; i < pending.length; i++) {
    const dir = pending[i].dir;
    if (dir === 'in') received++;
    else if (dir === 'out') sent++;
  }
  const total = s.messages.length + pending.length;
  let messages: RealtimeMessage[];
  if (total > MAX_MESSAGES) {
    const excess = total - MAX_MESSAGES;
    dropped += excess;
    messages = pending.length >= MAX_MESSAGES ? pending.slice(-MAX_MESSAGES) : s.messages.slice(excess).concat(pending);
  } else {
    messages = s.messages.concat(pending);
  }
  entry.session = { ...s, messages, dropped, received, sent };
  return true;
};

const flushDirty = () => {
  cancelScheduledFlush();
  if (dirty.size === 0) return;
  const batch = Array.from(dirty.entries());
  dirty.clear();
  let changed = false;
  for (const [tabId, entry] of batch) {
    if (flushEntry(tabId, entry)) changed = true;
  }
  if (changed) emit();
};

const scheduleFlush = () => {
  if (rafId !== null || timerId !== null) return;
  if (typeof requestAnimationFrame === 'function') {
    rafId = requestAnimationFrame(flushDirty);
  }
  timerId = setTimeout(flushDirty, FLUSH_FALLBACK_MS);
};

const enqueueMessage = (tabId: string, entry: Entry, message: PendingMessage) => {
  if (entries.get(tabId) !== entry) return; // a newer connection replaced this one
  entry.pending.push({ ...message, id: nextId++, at: Date.now(), bytes: message.bytes ?? byteSize(message.text) });
};

const scheduleEntryFlush = (tabId: string, entry: Entry) => {
  if (entries.get(tabId) !== entry || entry.pending.length === 0) return;
  dirty.set(tabId, entry);
  scheduleFlush();
};

const update = (tabId: string, entry: Entry, patch: Partial<RealtimeSession>, message?: PendingMessage) => {
  if (entries.get(tabId) !== entry) return; // a newer connection replaced this one
  if (message) enqueueMessage(tabId, entry, message);
  flushEntry(tabId, entry);
  if (Object.keys(patch).length > 0) {
    entry.session = { ...entry.session, ...patch };
  }
  emit();
};

/** ws(s):// for a WebSocket, keeping whatever the user typed when it's already a ws URL. */
export const toWebSocketUrl = (url: string) => normalizeUrl(url).replace(/^http(s?):\/\//i, (_, s) => `ws${s}://`);
export const toHttpUrl = (url: string) => normalizeUrl(url).replace(/^ws(s?):\/\//i, (_, s) => `http${s}://`);

const CLOSE_CODES: Record<number, string> = {
  1000: 'normal closure',
  1001: 'going away',
  1002: 'protocol error',
  1003: 'unsupported data',
  1005: 'no status code',
  1006: 'connection lost without a close frame',
  1007: 'invalid payload',
  1008: 'policy violation',
  1009: 'message too big',
  1011: 'server error',
  1012: 'service restart',
  1013: 'try again later',
  1015: 'TLS handshake failed',
};

/** Headers the user set that a browser can't put on a WebSocket handshake. */
const ignoredWsHeaders = (headers: FinalApiRequest['headers']) =>
  headers.filter((h) => h.enabled && h.key.trim() && !/^(sec-websocket-protocol|content-type|accept|content-length)$/i.test(h.key.trim())).map((h) => h.key.trim());

const hexPreview = (buf: ArrayBuffer) =>
  Array.from(new Uint8Array(buf.slice(0, 48)))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join(' ') + (buf.byteLength > 48 ? ' …' : '');

const connectWebSocket = (tabId: string, entry: Entry, req: FinalApiRequest) => {
  const url = toWebSocketUrl(req.url);
  const subprotocols = req.headers
    .filter((h) => h.enabled && /^sec-websocket-protocol$/i.test(h.key.trim()))
    .flatMap((h) => h.value.split(','))
    .map((p) => p.trim())
    .filter(Boolean);
  let ws: WebSocket;
  try {
    ws = new WebSocket(url, subprotocols);
  } catch (e) {
    update(tabId, entry, { status: 'closed', closedAt: Date.now() }, { dir: 'system', level: 'error', text: `Could not connect: ${e instanceof Error ? e.message : String(e)}` });
    return;
  }
  ws.binaryType = 'arraybuffer';
  const ignored = ignoredWsHeaders(req.headers);
  if (ignored.length) {
    update(tabId, entry, {}, {
      dir: 'system',
      level: 'warning',
      text: `Not sent: ${ignored.join(', ')}. Browsers don't let pages set headers on a WebSocket handshake. Pass credentials as a query parameter or in the first message, or list subprotocols in a Sec-WebSocket-Protocol header.`,
    });
  }
  let opened = false;
  ws.onopen = () => {
    opened = true;
    update(tabId, entry, { status: 'open', openedAt: Date.now(), url }, { dir: 'system', text: `Connected to ${url}${ws.protocol ? ` (subprotocol ${ws.protocol})` : ''}` });
  };
  ws.onmessage = (e) => {
    if (typeof e.data === 'string') {
      enqueueMessage(tabId, entry, { dir: 'in', text: e.data });
      scheduleEntryFlush(tabId, entry);
    } else if (e.data instanceof ArrayBuffer) {
      enqueueMessage(tabId, entry, { dir: 'in', event: 'binary', text: hexPreview(e.data), bytes: e.data.byteLength });
      scheduleEntryFlush(tabId, entry);
    }
  };
  ws.onclose = (e) => {
    const why = CLOSE_CODES[e.code] ?? 'closed';
    const text = opened
      ? `Disconnected: ${e.code} ${why}${e.reason ? `, “${e.reason}”` : ''}`
      : 'Could not connect. Browsers hide the reason; check the URL and that the server accepts WebSocket upgrades from this origin.';
    update(tabId, entry, { status: 'closed', closedAt: Date.now() }, { dir: 'system', level: opened && e.code === 1000 ? 'info' : opened ? 'warning' : 'error', text });
  };
  entry.close = () => {
    if (ws.readyState === WebSocket.CONNECTING || ws.readyState === WebSocket.OPEN) ws.close(1000, 'Closed by SmartReq');
  };
  entry.send = (text: string) => {
    if (ws.readyState !== WebSocket.OPEN) return;
    ws.send(text);
    update(tabId, entry, {}, { dir: 'out', text });
  };
};

const connectSse = (tabId: string, entry: Entry, req: FinalApiRequest) => {
  const controller = new AbortController();
  let closedByUser = false;
  entry.close = () => {
    closedByUser = true;
    controller.abort();
  };
  const url = toHttpUrl(req.url);
  const headers: Record<string, string> = {};
  for (const h of req.headers) if (h.enabled && h.key.trim()) headers[h.key.trim()] = h.value;
  if (!Object.keys(headers).some((k) => k.toLowerCase() === 'accept')) headers.Accept = 'text/event-stream';
  if (req.body instanceof FormData) Object.keys(headers).forEach((k) => k.toLowerCase() === 'content-type' && delete headers[k]);

  (async () => {
    try {
      const res = await fetch(url, {
        method: req.method,
        headers,
        body: ['GET', 'HEAD'].includes(req.method) ? undefined : req.body,
        signal: controller.signal,
        cache: 'no-store',
      });
      const type = res.headers.get('content-type') ?? '';
      if (!res.ok) {
        const body = (await res.text().catch(() => '')).slice(0, 2000);
        update(tabId, entry, { status: 'closed', closedAt: Date.now() }, { dir: 'system', level: 'error', text: `Server answered ${res.status} ${res.statusText}${body ? `:\n${body}` : ''}` });
        return;
      }
      const isEventStream = /text\/event-stream/i.test(type);
      update(tabId, entry, { status: 'open', openedAt: Date.now(), url }, {
        dir: 'system',
        level: isEventStream ? 'info' : 'warning',
        text: isEventStream ? `Connected: ${res.status} ${res.statusText || 'OK'}, text/event-stream` : `Connected, but the content type is ${type || 'missing'}, not text/event-stream. Showing raw chunks as they arrive.`,
      });
      if (!res.body) throw new Error('The response has no body to stream.');
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      const parser = createSseParser();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const text = decoder.decode(value, { stream: true });
        if (!isEventStream) {
          if (text) {
            enqueueMessage(tabId, entry, { dir: 'in', text, bytes: value.byteLength });
            scheduleEntryFlush(tabId, entry);
          }
          continue;
        }
        const events = parser.push(text);
        if (events.length) {
          for (const ev of events) {
            enqueueMessage(tabId, entry, { dir: 'in', text: ev.data, event: ev.event !== 'message' ? ev.event : undefined, eventId: ev.id || undefined });
          }
          scheduleEntryFlush(tabId, entry);
        }
      }
      parser.end();
      update(tabId, entry, { status: 'closed', closedAt: Date.now() }, { dir: 'system', text: 'Stream ended by the server.' });
    } catch (e) {
      if (closedByUser) update(tabId, entry, { status: 'closed', closedAt: Date.now() }, { dir: 'system', text: 'Disconnected.' });
      else {
        const msg = e instanceof Error ? e.message : String(e);
        update(tabId, entry, { status: 'closed', closedAt: Date.now() }, {
          dir: 'system',
          level: 'error',
          text: `Connection failed: ${msg}. If the server is up, check that it allows this origin with CORS.`,
        });
      }
    }
  })();
};

/** Open a connection for a tab, replacing (and closing) any earlier one. Keeps the old log. */
export const connectRealtime = (tabId: string, protocol: Exclude<RequestProtocol, 'http'>, req: FinalApiRequest) => {
  const previous = entries.get(tabId);
  if (previous) {
    flushEntry(tabId, previous);
    previous.close();
  }
  const entry: Entry = {
    session: {
      protocol,
      url: req.url,
      status: 'connecting',
      messages: previous?.session.protocol === protocol ? previous.session.messages : [],
      dropped: 0,
      received: 0,
      sent: 0,
    },
    pending: [],
    close: () => {},
  };
  entries.set(tabId, entry);
  emit();
  if (req.preRequestError) {
    update(tabId, entry, { status: 'closed', closedAt: Date.now() }, { dir: 'system', level: 'error', text: `Pre-request script failed: ${req.preRequestError}` });
    return;
  }
  const unresolved = req.url.match(/\{\{\s*[^{}]+?\s*\}\}/g);
  if (unresolved) {
    update(tabId, entry, { status: 'closed', closedAt: Date.now() }, { dir: 'system', level: 'error', text: `The URL still contains ${[...new Set(unresolved)].join(', ')}. Define it in the environment or globals.` });
    return;
  }
  if (protocol === 'ws') connectWebSocket(tabId, entry, req);
  else connectSse(tabId, entry, req);
};

export const disconnectRealtime = (tabId: string) => entries.get(tabId)?.close();

export const sendRealtime = (tabId: string, text: string) => entries.get(tabId)?.send?.(text);

export const clearRealtimeLog = (tabId: string) => {
  const entry = entries.get(tabId);
  if (!entry) return;
  flushEntry(tabId, entry);
  entry.session = { ...entry.session, messages: [], dropped: 0, received: 0, sent: 0 };
  emit();
};

/** Close and forget sessions whose tabs no longer exist. */
export const pruneRealtime = (liveTabIds: Set<string>) => {
  for (const [id, entry] of entries) {
    if (!liveTabIds.has(id)) {
      flushEntry(id, entry);
      entries.delete(id);
      entry.close();
    }
  }
};
