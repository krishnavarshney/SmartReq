import { describe, expect, it } from 'vitest';
import { commentedLineCount, formatJsonc, jsoncToJson, maskJsonc, toggleLineComments } from './jsonc';
import { formatJsonTemplate, validateJsonTemplate } from './http-data';

const BODY = `{
  "name": "Ada",
  "site": "https://ada.dev", // a URL is not a comment
  "id": {{userId}},
  /* "role": "admin", */
  "team": "core",
  // "age": 36
}`;

describe('jsoncToJson', () => {
  it('removes comments, the trailing comma they leave, and comment-only lines', () => {
    expect(jsoncToJson(BODY)).toBe(`{
  "name": "Ada",
  "site": "https://ada.dev",
  "id": {{userId}},
  "team": "core"
}`);
  });

  it('leaves plain JSON untouched, byte for byte', () => {
    const plain = '{ "a" : 1 ,\n\n  "b": "//not a comment" }';
    expect(jsoncToJson(plain)).toBe(plain);
  });

  it('handles escaped quotes, slashes in strings and a fully commented body', () => {
    expect(jsoncToJson('{"q": "say \\"hi\\" // still a string"} // end')).toBe('{"q": "say \\"hi\\" // still a string"}');
    expect(jsoncToJson('// {"a": 1}')).toBe('');
  });

  it('drops trailing commas in nested arrays', () => {
    expect(JSON.parse(jsoncToJson('{"a": [1, 2, // 3\n], "b": {"c": 1,},}'))).toEqual({ a: [1, 2], b: { c: 1 } });
  });
});

describe('validation with comments', () => {
  it('accepts commented bodies and keeps error positions right', () => {
    expect(validateJsonTemplate(BODY)).toBeNull();
    expect(maskJsonc(BODY)).toHaveLength(BODY.length);
    const err = validateJsonTemplate('{\n  // fine\n  "a": 1\n  "b": 2\n}');
    expect(err).toMatch(/line 4|position 26/);
  });

  it('counts commented-out lines', () => {
    expect(commentedLineCount(BODY)).toBe(2);
    expect(commentedLineCount('{"a": 1}')).toBe(0);
  });
});

describe('formatJsonc', () => {
  it('re-indents and keeps own-line and end-of-line comments in place', () => {
    const messy = '{"name":"Ada", // who\n// "age": 36,\n"tags":[ "a","b",],"id":{{id}},"empty":{}}';
    expect(formatJsonc(messy)).toBe(`{
  "name": "Ada", // who
  // "age": 36,
  "tags": [
    "a",
    "b"
  ],
  "id": {{id}},
  "empty": {}
}`);
  });

  it('keeps the comma before a commented-out last property, so uncommenting it stays valid', () => {
    expect(formatJsonc('{"a": 1,\n// "b": 2\n}')).toBe('{\n  "a": 1,\n  // "b": 2\n}');
  });

  it('keeps a blank line before a commented group and block comments', () => {
    expect(formatJsonc('{\n  "a": 1,\n\n  /* later */\n  "b": 2\n}')).toBe('{\n  "a": 1,\n\n  /* later */\n  "b": 2\n}');
  });

  it('is what Beautify uses when the body has comments, and refuses invalid JSON', () => {
    expect(formatJsonTemplate('{"a":1 // x\n}')).toBe('{\n  "a": 1 // x\n}');
    expect(formatJsonTemplate('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(() => formatJsonc('{"a": 1 "b": 2} // x')).toThrow();
  });
});

describe('toggleLineComments', () => {
  const text = '{\n  "a": 1,\n    "b": {\n      "c": 2\n    }\n}';
  const apply = (v: string, r: ReturnType<typeof toggleLineComments>) => v.slice(0, r.from) + r.text + v.slice(r.to);

  it('comments the caret line and keeps the caret on the same character', () => {
    const caret = text.indexOf('"a"') + 1;
    const r = toggleLineComments(text, caret, caret);
    const next = apply(text, r);
    expect(next.split('\n')[1]).toBe('  // "a": 1,');
    expect(next[r.selectionStart]).toBe('a');
  });

  it('comments a block at its shallowest indent, then uncomments it', () => {
    const start = text.indexOf('"b"');
    const end = text.indexOf('    }') + 5;
    const r = toggleLineComments(text, start, end);
    const next = apply(text, r);
    expect(next.split('\n').slice(2, 5)).toEqual(['    // "b": {', '    //   "c": 2', '    // }']);
    const back = toggleLineComments(next, r.selectionStart, r.selectionEnd);
    expect(apply(next, back)).toBe(text);
  });

  it('comments the rest when only some selected lines are commented', () => {
    const mixed = '// "a": 1,\n"b": 2';
    const r = toggleLineComments(mixed, 0, mixed.length);
    expect(apply(mixed, r)).toBe('// // "a": 1,\n// "b": 2');
  });

  it('uses # for GraphQL', () => {
    const r = toggleLineComments('query { a }', 0, 0, '#');
    expect(r.text).toBe('# query { a }');
  });
});
