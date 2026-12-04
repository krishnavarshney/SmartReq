/**
 * Incremental parser for `text/event-stream`, following the WHATWG HTML spec
 * ("Interpreting an event stream"). Feed it decoded text chunks in any sizes;
 * it emits an event at every blank line that has data.
 */

export interface SseEvent {
  /** `message` unless the stream named it with `event:`. */
  event: string;
  data: string;
  /** The last event ID seen so far (it persists across events, per spec). */
  id: string;
  /** Reconnection time requested by the server with `retry:`, if any. */
  retry?: number;
}

export interface SseParser {
  push(chunk: string): SseEvent[];
  /** Call at end of stream. Per spec an unterminated final event is discarded. */
  end(): SseEvent[];
}

export const createSseParser = (): SseParser => {
  let buffer = '';
  let first = true;
  let data: string[] = [];
  let hasData = false;
  let eventType = '';
  let lastId = '';
  let retry: number | undefined;

  const dispatch = (out: SseEvent[]) => {
    if (hasData) out.push({ event: eventType || 'message', data: data.join('\n'), id: lastId, ...(retry !== undefined ? { retry } : {}) });
    data = [];
    hasData = false;
    eventType = '';
    retry = undefined;
  };

  const line = (text: string, out: SseEvent[]) => {
    if (text === '') return dispatch(out);
    if (text.startsWith(':')) return; // comment / keep-alive
    const colon = text.indexOf(':');
    const field = colon === -1 ? text : text.slice(0, colon);
    let value = colon === -1 ? '' : text.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'data') {
      data.push(value);
      hasData = true;
    } else if (field === 'event') eventType = value;
    else if (field === 'id') {
      if (!value.includes('\0')) lastId = value;
    } else if (field === 'retry') {
      if (/^\d+$/.test(value)) retry = Number(value);
    }
  };

  return {
    push(chunk) {
      if (first && chunk) {
        if (chunk.charCodeAt(0) === 0xfeff) chunk = chunk.slice(1);
        first = false;
      }
      buffer += chunk;
      const out: SseEvent[] = [];
      for (;;) {
        const m = /\r\n|\r|\n/.exec(buffer);
        if (!m) break;
        // A trailing \r may be the first half of \r\n: wait for the next chunk.
        if (m[0] === '\r' && m.index === buffer.length - 1) break;
        line(buffer.slice(0, m.index), out);
        buffer = buffer.slice(m.index + m[0].length);
      }
      return out;
    },
    end() {
      const out: SseEvent[] = [];
      if (buffer.endsWith('\r')) {
        line(buffer.slice(0, -1), out);
        buffer = '';
      }
      return out;
    },
  };
};
