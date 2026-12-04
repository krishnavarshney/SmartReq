import { describe, expect, it } from 'vitest';
import { createSseParser } from './sse';

const all = (chunks: string[]) => {
  const p = createSseParser();
  return [...chunks.flatMap((c) => p.push(c)), ...p.end()];
};

describe('createSseParser', () => {
  it('parses events, names, ids and multi-line data', () => {
    expect(all(['data: hello\n\nevent: tick\nid: 7\ndata: a\ndata:b\n\n'])).toEqual([
      { event: 'message', data: 'hello', id: '' },
      { event: 'tick', data: 'a\nb', id: '7' },
    ]);
  });

  it('handles any chunking, CRLF and CR line endings, a BOM and comments', () => {
    const text = '﻿: keep-alive\r\ndata: one\r\n\r\ndata: two\r\rretry: 3000\ndata: three\n\n';
    const whole = all([text]);
    expect(whole).toEqual([
      { event: 'message', data: 'one', id: '' },
      { event: 'message', data: 'two', id: '' },
      { event: 'message', data: 'three', id: '', retry: 3000 },
    ]);
    expect(all(text.split(''))).toEqual(whole);
  });

  it('keeps the last id across events and ignores empty events and unknown fields', () => {
    expect(all(['id: 1\n\nfoo: bar\ndata\n\ndata: x\n\n'])).toEqual([
      { event: 'message', data: '', id: '1' },
      { event: 'message', data: 'x', id: '1' },
    ]);
  });

  it('drops an unterminated final event', () => {
    expect(all(['data: done\n\ndata: partial'])).toEqual([{ event: 'message', data: 'done', id: '' }]);
  });
});
