import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FinalApiRequest } from '../types';
import {
  MAX_MESSAGES,
  clearRealtimeLog,
  connectRealtime,
  disconnectRealtime,
  getRealtimeSession,
  pruneRealtime,
  sendRealtime,
  subscribeRealtime,
} from './realtime';

class MockWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: MockWebSocket[] = [];

  url: string;
  protocols: string[];
  readyState = MockWebSocket.CONNECTING;
  binaryType = 'blob';
  protocol = '';
  sent: string[] = [];
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: string | ArrayBuffer }) => void) | null = null;
  onclose: ((e: { code: number; reason: string }) => void) | null = null;

  constructor(url: string, protocols: string[] = []) {
    this.url = url;
    this.protocols = protocols;
    MockWebSocket.instances.push(this);
  }

  open() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.();
  }

  receive(data: string | ArrayBuffer) {
    this.onmessage?.({ data });
  }

  send(text: string) {
    this.sent.push(text);
  }

  close(code = 1000, reason = '') {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason });
  }
}

const makeReq = (url: string, overrides: Partial<FinalApiRequest> = {}): FinalApiRequest => ({
  url,
  method: 'GET',
  headers: [],
  body: undefined,
  settings: {} as FinalApiRequest['settings'],
  ...overrides,
});

const originalWebSocket = globalThis.WebSocket;
const originalFetch = globalThis.fetch;
const originalRaf = globalThis.requestAnimationFrame;
const originalCancelRaf = globalThis.cancelAnimationFrame;

const flushMicrotasks = async (turns = 6) => {
  for (let i = 0; i < turns; i++) await Promise.resolve();
};

beforeEach(() => {
  vi.useFakeTimers();
  MockWebSocket.instances = [];
  globalThis.WebSocket = MockWebSocket as unknown as typeof WebSocket;
  // Ensure headless fallback path by default unless a test explicitly installs rAF.
  // @ts-expect-error test override
  globalThis.requestAnimationFrame = undefined;
  // @ts-expect-error test override
  globalThis.cancelAnimationFrame = undefined;
});

afterEach(() => {
  pruneRealtime(new Set());
  vi.useRealTimers();
  globalThis.WebSocket = originalWebSocket;
  globalThis.fetch = originalFetch;
  globalThis.requestAnimationFrame = originalRaf;
  globalThis.cancelAnimationFrame = originalCancelRaf;
});

describe('realtime store batching and ordering', () => {
  it('coalesces a WebSocket burst into a single emission per frame (regression)', () => {
    const tabId = 'ws-burst';
    let emissions = 0;
    const unsub = subscribeRealtime(() => {
      emissions++;
    });

    connectRealtime(tabId, 'ws', makeReq('ws://localhost/stream'));
    const ws = MockWebSocket.instances.at(-1)!;
    ws.open();

    // Reset counter after connecting + open lifecycle emissions.
    emissions = 0;
    for (let i = 0; i < 200; i++) {
      ws.receive(`frame-${i}`);
    }

    // Regression guard: must not emit synchronously per WebSocket message.
    expect(emissions).toBe(0);
    expect(getRealtimeSession(tabId)?.received).toBe(0);

    // After the 16ms fallback frame window, all 200 frames flush in 1 emission.
    vi.advanceTimersByTime(16);
    expect(emissions).toBe(1);

    const session = getRealtimeSession(tabId)!;
    expect(session.received).toBe(200);
    expect(session.dropped).toBe(0);
    // 1 system "Connected" message + 200 inbound frames
    expect(session.messages).toHaveLength(201);
    expect(session.messages[1].text).toBe('frame-0');
    expect(session.messages[200].text).toBe('frame-199');

    unsub();
  });

  it('uses requestAnimationFrame when available and cancels the 16ms fallback', () => {
    const rafQueue: Array<{ id: number; cb: FrameRequestCallback }> = [];
    const cancelled: number[] = [];
    let nextRafId = 1;
    globalThis.requestAnimationFrame = (cb) => {
      const id = nextRafId++;
      rafQueue.push({ id, cb });
      return id;
    };
    globalThis.cancelAnimationFrame = (id) => {
      cancelled.push(id);
    };

    const tabId = 'ws-raf';
    let emissions = 0;
    const unsub = subscribeRealtime(() => {
      emissions++;
    });

    connectRealtime(tabId, 'ws', makeReq('ws://localhost/raf'));
    const ws = MockWebSocket.instances.at(-1)!;
    ws.open();
    emissions = 0;

    ws.receive('one');
    ws.receive('two');
    expect(rafQueue).toHaveLength(1);
    expect(emissions).toBe(0);

    // Fire rAF before the 16ms timer elapses.
    rafQueue.shift()!.cb(8);
    expect(emissions).toBe(1);
    expect(getRealtimeSession(tabId)?.received).toBe(2);

    // Advancing past 16ms must not trigger a duplicate emission.
    vi.advanceTimersByTime(32);
    expect(emissions).toBe(1);

    // Background tab scenario: rAF never fires, 16ms fallback flushes and cancels rAF.
    ws.receive('three');
    expect(rafQueue).toHaveLength(1);
    const pendingRafId = rafQueue[0].id;
    vi.advanceTimersByTime(16);
    expect(emissions).toBe(2);
    expect(cancelled).toContain(pendingRafId);
    expect(getRealtimeSession(tabId)?.received).toBe(3);

    unsub();
  });

  it('coalesces a 500-event SSE chunk into at most 1 batched data emission (regression)', async () => {
    const tabId = 'sse-500';
    let chunk = '';
    for (let i = 0; i < 500; i++) {
      chunk += `event: token\nid: ${i}\ndata: tok-${i}\n\n`;
    }
    const bytes = new TextEncoder().encode(chunk);
    let sent = false;
    let resolveEnd!: () => void;
    const endGate = new Promise<void>((r) => {
      resolveEnd = r;
    });

    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: {
        getReader: () => ({
          read: async () => {
            if (!sent) {
              sent = true;
              return { done: false, value: bytes };
            }
            await endGate;
            return { done: true, value: undefined };
          },
        }),
      },
    })) as unknown as typeof fetch;

    let totalEmissions = 0;
    let dataEmissions = 0;
    const unsub = subscribeRealtime(() => {
      totalEmissions++;
      const s = getRealtimeSession(tabId);
      if (s && s.received > 0 && s.status === 'open') dataEmissions++;
    });

    connectRealtime(tabId, 'sse', makeReq('http://localhost/events'));
    await flushMicrotasks();

    // Connecting + open emitted synchronously; 500 SSE events are queued, not emitted per event.
    expect(totalEmissions).toBe(2);
    expect(dataEmissions).toBe(0);
    expect(getRealtimeSession(tabId)?.received).toBe(0);

    // Flush frame emits all 500 events in 1 batched emission.
    vi.advanceTimersByTime(16);
    expect(dataEmissions).toBe(1);
    expect(totalEmissions).toBe(3);
    const mid = getRealtimeSession(tabId)!;
    expect(mid.received).toBe(500);
    expect(mid.messages[1]).toMatchObject({ dir: 'in', text: 'tok-0', event: 'token', eventId: '0' });
    expect(mid.messages[500]).toMatchObject({ dir: 'in', text: 'tok-499', event: 'token', eventId: '499' });

    // End the stream: closes synchronously in 1 more emission.
    resolveEnd();
    await flushMicrotasks();
    expect(totalEmissions).toBe(4);
    const ended = getRealtimeSession(tabId)!;
    expect(ended.status).toBe('closed');
    expect(ended.messages.at(-1)?.text).toBe('Stream ended by the server.');

    unsub();
  });

  it('enforces MAX_MESSAGES trimming and exact dropped/received/sent counts', () => {
    const tabId = 'ws-trim';
    connectRealtime(tabId, 'ws', makeReq('ws://localhost/trim'));
    const ws = MockWebSocket.instances.at(-1)!;
    ws.open(); // 1 system message

    // Prefill to full MAX_MESSAGES (2,000): 1 system + 2,000 in => 1 dropped, 2,000 kept.
    for (let i = 0; i < MAX_MESSAGES; i++) {
      ws.receive(`pre-${i}`);
    }
    vi.advanceTimersByTime(16);
    let session = getRealtimeSession(tabId)!;
    expect(session.messages).toHaveLength(MAX_MESSAGES);
    expect(session.received).toBe(MAX_MESSAGES);
    expect(session.dropped).toBe(1);
    expect(session.messages[0].text).toBe('pre-0');
    expect(session.messages.at(-1)?.text).toBe(`pre-${MAX_MESSAGES - 1}`);

    // Now deliver a burst of 2,500 frames (> MAX_MESSAGES) into an already-full buffer.
    for (let i = 0; i < 2500; i++) {
      ws.receive(`burst-${i}`);
    }
    vi.advanceTimersByTime(16);
    session = getRealtimeSession(tabId)!;
    expect(session.messages).toHaveLength(MAX_MESSAGES);
    expect(session.received).toBe(MAX_MESSAGES + 2500);
    expect(session.dropped).toBe(1 + 2500);
    expect(session.messages[0].text).toBe('burst-500');
    expect(session.messages.at(-1)?.text).toBe('burst-2499');

    // Outbound send trims 1 more and increments sent.
    sendRealtime(tabId, 'outbound-msg');
    session = getRealtimeSession(tabId)!;
    expect(session.messages).toHaveLength(MAX_MESSAGES);
    expect(session.sent).toBe(1);
    expect(session.dropped).toBe(1 + 2500 + 1);
    expect(session.messages.at(-1)).toMatchObject({ dir: 'out', text: 'outbound-msg' });
  });

  it('flushes queued frames synchronously in FIFO order before send, close, clear, reconnect, and prune', () => {
    const tabId = 'ws-fifo';
    let emissions = 0;
    const unsub = subscribeRealtime(() => {
      emissions++;
    });

    connectRealtime(tabId, 'ws', makeReq('ws://localhost/fifo'));
    const ws = MockWebSocket.instances.at(-1)!;
    ws.open();
    emissions = 0;

    // Queue inbound frames, then send outbound immediately before flush timer fires.
    ws.receive('in-1');
    ws.receive('in-2');
    sendRealtime(tabId, 'out-1');
    expect(emissions).toBe(1);
    let texts = getRealtimeSession(tabId)!.messages.slice(1).map((m) => `${m.dir}:${m.text}`);
    expect(texts).toEqual(['in:in-1', 'in:in-2', 'out:out-1']);

    // Queue another inbound frame, then close immediately before flush timer fires.
    ws.receive('in-3');
    disconnectRealtime(tabId);
    expect(emissions).toBe(2);
    const closedSession = getRealtimeSession(tabId)!;
    expect(closedSession.status).toBe('closed');
    texts = closedSession.messages.slice(1).map((m) => `${m.dir}:${m.text}`);
    expect(texts).toEqual(['in:in-1', 'in:in-2', 'out:out-1', 'in:in-3', 'system:Disconnected: 1000 normal closure, “Closed by SmartReq”']);

    // Reconnecting on the same protocol preserves prior messages including queued ones.
    connectRealtime(tabId, 'ws', makeReq('ws://localhost/fifo'));
    const ws2 = MockWebSocket.instances.at(-1)!;
    ws2.open();
    ws2.receive('queued-before-reconnect');
    connectRealtime(tabId, 'ws', makeReq('ws://localhost/fifo'));
    const ws3 = MockWebSocket.instances.at(-1)!;
    expect(getRealtimeSession(tabId)!.messages.some((m) => m.text === 'queued-before-reconnect')).toBe(true);

    // Clearing the log cancels pending queued frames so they never appear later.
    ws3.open();
    ws3.receive('should-be-cleared');
    emissions = 0;
    clearRealtimeLog(tabId);
    expect(emissions).toBe(1);
    expect(getRealtimeSession(tabId)!.messages).toEqual([]);
    expect(getRealtimeSession(tabId)!.received).toBe(0);
    vi.advanceTimersByTime(32);
    expect(emissions).toBe(1);
    expect(getRealtimeSession(tabId)!.messages).toEqual([]);

    // Pruning cancels pending timers so pruned entries never emit later.
    ws3.receive('should-not-emit-after-prune');
    emissions = 0;
    pruneRealtime(new Set());
    expect(getRealtimeSession(tabId)).toBeUndefined();
    vi.advanceTimersByTime(32);
    expect(emissions).toBe(0);

    unsub();
  });

  it('flushes queued SSE events synchronously before stream end and stream error', async () => {
    const tabId = 'sse-immediate-end';
    const bytes = new TextEncoder().encode('data: alpha\n\ndata: beta\n\n');
    let step = 0;

    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: new Headers({ 'content-type': 'text/event-stream' }),
      body: {
        getReader: () => ({
          read: async () => {
            if (step === 0) {
              step++;
              return { done: false, value: bytes };
            }
            return { done: true, value: undefined };
          },
        }),
      },
    })) as unknown as typeof fetch;

    connectRealtime(tabId, 'sse', makeReq('http://localhost/short'));
    await flushMicrotasks();

    // Even without advancing timers, stream end synchronously flushed alpha & beta before closing.
    const session = getRealtimeSession(tabId)!;
    expect(session.status).toBe('closed');
    expect(session.received).toBe(2);
    expect(session.messages.map((m) => m.text)).toEqual([
      'Connected: 200 OK, text/event-stream',
      'alpha',
      'beta',
      'Stream ended by the server.',
    ]);
  });
});
