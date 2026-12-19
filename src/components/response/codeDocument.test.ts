import { describe, expect, it } from 'vitest';
import {
  buildJsonDocument,
  buildJsonLines,
  buildTextDocument,
  buildTextLines,
  documentFromLines,
  lineText,
  tokenizeJsonLine,
  tokenizeMarkupLine,
} from './utils';
import { getAtPath } from '../../utils/responseActions';

const COMPLEX_JSON = {
  id: 42,
  name: 'Leanne "quoted" \\ Graham',
  active: true,
  deleted: null,
  score: -1.5,
  tiny: 1e-7,
  'first name': 'Ann',
  'a.b': { c: 1 },
  '': 'empty key',
  data: {
    items: [
      { id: 7, tags: ['x', 'y: z', 'a, b'] },
      { id: 8, tags: [] },
    ],
  },
  matrix: [
    [1, 2],
    [3, 4],
  ],
  emptyObj: {},
  emptyArr: [],
  unicode: 'café \u2028 line',
};

describe('buildJsonDocument (lazy JSON indexing & tokenization)', () => {
  it('matches buildJsonLines token-for-token, depth, fold metadata, and JsonPath for every line', () => {
    const eager = buildJsonLines(COMPLEX_JSON);
    const doc = buildJsonDocument(COMPLEX_JSON);

    expect(doc.lineCount).toBe(eager.length);

    for (let i = 0; i < eager.length; i++) {
      expect(doc.getDepth(i)).toBe(eager[i].depth);
      expect(doc.getFoldEnd(i)).toBe(eager[i].foldEnd);
      expect(doc.getFoldLabel(i)).toBe(eager[i].foldLabel);
      expect(doc.getFoldClose(i)).toEqual(eager[i].foldClose);
      expect(doc.getTokens(i)).toEqual(eager[i].tokens);
      expect(doc.getLineText(i)).toBe(lineText(eager[i]));
      expect(doc.getPath(i)).toEqual(eager[i].path);
      expect(getAtPath(COMPLEX_JSON, doc.getPath(i)!)).not.toBeUndefined();
    }
  });

  it('handles root primitives, root empty containers, and closing brackets', () => {
    for (const root of [null, true, false, 0, -42.5, 'hello', {}, []]) {
      const eager = buildJsonLines(root);
      const doc = buildJsonDocument(root);
      expect(doc.lineCount).toBe(eager.length);
      expect(doc.getTokens(0)).toEqual(eager[0].tokens);
      expect(doc.getPath(0)).toEqual([]);
      expect(doc.getLineText(0)).toBe(lineText(eager[0]));
    }
  });

  it('only tokenizes visible lines on demand and enforces the bounded token cache', () => {
    const payload = {
      items: Array.from({ length: 2000 }, (_, i) => ({
        id: i,
        name: `User ${i}`,
        active: i % 2 === 0,
      })),
    };
    const tokenized: number[] = [];
    const doc = buildJsonDocument(payload, {
      tokenCacheLimit: 16,
      onTokenize: (index) => tokenized.push(index),
    });

    // Regression guard: building the document must NOT eagerly tokenize any lines.
    expect(doc.lineCount).toBeGreaterThan(10000);
    expect(tokenized).toEqual([]);

    // Request a 10-line viewport: only those 10 lines should be tokenized.
    for (let i = 0; i < 10; i++) doc.getTokens(i);
    expect(tokenized).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);

    // Re-reading cached lines should not re-tokenize.
    for (let i = 0; i < 10; i++) doc.getTokens(i);
    expect(tokenized.length).toBe(10);

    // Reading 20 new lines beyond the cache limit (16) evicts line 0.
    for (let i = 5000; i < 5020; i++) doc.getTokens(i);
    expect(tokenized.length).toBe(30);

    // Line 0 was evicted from the bounded cache, so reading it again tokenizes it once more.
    doc.getTokens(0);
    expect(tokenized.length).toBe(31);
  });

  it('tokenizeJsonLine matches buildJsonLines for every line of COMPLEX_JSON', () => {
    const eager = buildJsonLines(COMPLEX_JSON);
    for (const line of eager) {
      expect(tokenizeJsonLine(lineText(line))).toEqual(line.tokens);
    }
  });
});

describe('buildTextDocument & tokenizeMarkupLine (lazy markup tokenization)', () => {
  const MULTILINE_HTML = [
    '<!DOCTYPE html>',
    '<html lang="en" data-test=\'single\'>',
    '  <!-- multi-line',
    '       comment with <div class="ignored">tags</div>',
    '       ending here -->',
    '  <body',
    '    class="main"',
    '    data-id="42"',
    '  >',
    '    <p>Hello &amp; <b>world</b> <!--> after short comment</p>',
    '    <img src="a.png" />',
    '    <?xml version="1.0"?>',
    '    <span>a < b</span>',
    '  </body>',
    '</html>',
  ].join('\n');

  it('matches buildTextLines output across multi-line comments, tags, and random access', () => {
    const eager = buildTextLines(MULTILINE_HTML, 'markup');
    const doc = buildTextDocument(MULTILINE_HTML, 'markup');

    expect(doc.lineCount).toBe(eager.length);

    // Jump straight to a line inside a multi-line comment and inside a multi-line tag
    // without requesting earlier lines first.
    expect(doc.getTokens(3)).toEqual(eager[3].tokens);
    expect(doc.getTokens(7)).toEqual(eager[7].tokens);
    expect(doc.getTokens(9)).toEqual(eager[9].tokens);

    for (let i = 0; i < eager.length; i++) {
      expect(doc.getTokens(i)).toEqual(eager[i].tokens);
      expect(doc.getLineText(i)).toBe(lineText(eager[i]));
    }
  });

  it('only tokenizes requested markup lines on demand', () => {
    const rows = Array.from({ length: 2000 }, (_, i) => `<div data-row="${i}">Row ${i}</div>`);
    const html = rows.join('\n');
    const tokenized: number[] = [];
    const doc = buildTextDocument(html, 'markup', {
      tokenCacheLimit: 32,
      onTokenize: (i) => tokenized.push(i),
    });

    // Building the document must not eagerly tokenize any lines.
    expect(doc.lineCount).toBe(2000);
    expect(tokenized).toEqual([]);

    // Requesting lines 1500..1504 only tokenizes those 5 lines (state scan does not allocate tokens).
    for (let i = 1500; i < 1505; i++) doc.getTokens(i);
    expect(tokenized).toEqual([1500, 1501, 1502, 1503, 1504]);
  });

  it('preserves state transitions in tokenizeMarkupLine', () => {
    const state = { inTag: false, inComment: false };
    const t1 = tokenizeMarkupLine('<div', state);
    expect(state).toEqual({ inTag: true, inComment: false });
    expect(t1).toEqual([
      { text: '<', cls: 'token punctuation' },
      { text: 'div', cls: 'token keyword' },
    ]);

    const t2 = tokenizeMarkupLine('  id="x">', state);
    expect(state).toEqual({ inTag: false, inComment: false });
    expect(t2).toEqual([
      { text: '  ', cls: undefined },
      { text: 'id', cls: 'token key' },
      { text: '=', cls: 'token punctuation' },
      { text: '"x"', cls: 'token string' },
      { text: '>', cls: 'token punctuation' },
    ]);
  });

  it('wraps legacy CodeLine[] via documentFromLines', () => {
    const eager = buildJsonLines({ a: 1 });
    const doc = documentFromLines(eager);
    expect(doc.lineCount).toBe(eager.length);
    for (let i = 0; i < eager.length; i++) {
      expect(doc.getTokens(i)).toEqual(eager[i].tokens);
      expect(doc.getLineText(i)).toBe(lineText(eager[i]));
      expect(doc.getPath(i)).toEqual(eager[i].path);
    }
  });
});
