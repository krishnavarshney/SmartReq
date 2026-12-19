import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { RealtimeMessage } from '../../api/realtime';
import { MessageRow, prettyJson } from './RealtimePanel';

const makeMessage = (overrides: Partial<RealtimeMessage> = {}): RealtimeMessage => ({
  id: 1,
  dir: 'in',
  text: '{"ok":true,"count":42}',
  at: 1700000000000,
  bytes: 22,
  ...overrides,
});

describe('RealtimePanel MessageRow memoization', () => {
  it('wraps MessageRow in React.memo so unchanged rows skip re-renders when messages append or ticker ticks', () => {
    const memoSymbol = Symbol.for('react.memo');
    expect((MessageRow as unknown as { $$typeof?: symbol }).$$typeof).toBe(memoSymbol);
  });

  it('runs prettyJson (JSON.parse) at most once for short JSON messages and skips it for system and long messages', () => {
    const parseSpy = vi.spyOn(JSON, 'parse');
    try {
      const onCopy = vi.fn();

      // Short JSON message: JSON.parse runs once for the memoized expandable check.
      parseSpy.mockClear();
      const shortJsonHtml = renderToStaticMarkup(React.createElement(MessageRow, { m: makeMessage(), onCopy }));
      expect(parseSpy).toHaveBeenCalledTimes(1);
      expect(shortJsonHtml).toContain('aria-expanded="false"');

      // System message: never calls JSON.parse even if text looks like JSON.
      parseSpy.mockClear();
      renderToStaticMarkup(React.createElement(MessageRow, { m: makeMessage({ id: 2, dir: 'system', text: '{"sys":1}' }), onCopy }));
      expect(parseSpy).toHaveBeenCalledTimes(0);

      // Long JSON message (>160 chars): short-circuits expandable check without calling JSON.parse while collapsed.
      parseSpy.mockClear();
      const longJson = JSON.stringify({ payload: 'x'.repeat(200) });
      const longJsonHtml = renderToStaticMarkup(React.createElement(MessageRow, { m: makeMessage({ id: 3, text: longJson }), onCopy }));
      expect(parseSpy).toHaveBeenCalledTimes(0);
      expect(longJsonHtml).toContain('aria-expanded="false"');

      // Plain text message: returns null before JSON.parse.
      parseSpy.mockClear();
      renderToStaticMarkup(React.createElement(MessageRow, { m: makeMessage({ id: 4, text: 'hello world' }), onCopy }));
      expect(parseSpy).toHaveBeenCalledTimes(0);
    } finally {
      parseSpy.mockRestore();
    }
  });

  it('prettyJson formats valid JSON objects and arrays and returns null otherwise', () => {
    expect(prettyJson('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyJson('[1,2]')).toBe('[\n  1,\n  2\n]');
    expect(prettyJson('plain text')).toBeNull();
    expect(prettyJson('{invalid')).toBeNull();
  });
});
