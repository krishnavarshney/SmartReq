import { describe, expect, it } from 'vitest';
import {
  accessorFor,
  appendToScript,
  assertionOptions,
  buildAssertion,
  canAssertEquals,
  EQUALS_MAX_CHARS,
  formatPath,
  getAtPath,
  isValidVariableName,
  jsString,
  jsonTypeOf,
  literal,
  suggestVariableName,
  truncatePath,
  upsertVariable,
  valueLabel,
  variableValue,
} from './responseActions';
import { runTestScript } from './scripting';
import { buildJsonLines } from '../components/response/utils';
import type { ApiResponse, KeyValueItem } from '../types';

const responseFor = (body: unknown): ApiResponse =>
  ({
    status: 200,
    statusText: 'OK',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    duration: 1,
  }) as unknown as ApiResponse;

/** Run every generated line against the body it came from; all must pass. */
const runAll = (body: unknown, codes: string[]) => runTestScript(codes.join('\n'), responseFor(body), {});

const BODY = {
  id: 42,
  name: 'Leanne Graham',
  active: true,
  deleted: null,
  score: -1.5,
  'first name': 'Ann',
  'a.b': { c: 1 },
  'it\'s "quoted"': 'q',
  '0': 'zero key',
  '': 'empty key',
  data: { items: [{ id: 7, tags: ['x', 'y'] }, { id: 8, tags: [] }] },
  matrix: [[1, 2], [3, 4]],
  empty: {},
  big: 12345678901234567890,
  tiny: 1e-7,
  unicode: 'café   line',
};

describe('formatPath / accessorFor', () => {
  it('uses dot notation for identifiers and brackets for indexes', () => {
    expect(formatPath(['data', 'items', 0, 'id'])).toBe('data.items[0].id');
    expect(accessorFor(['data', 'items', 0, 'id'])).toBe('pm.response.json().data.items[0].id');
  });

  it('handles the root and top-level arrays', () => {
    expect(formatPath([])).toBe('');
    expect(accessorFor([])).toBe('pm.response.json()');
    expect(formatPath([0, 'id'])).toBe('[0].id');
    expect(formatPath(['matrix', 1, 0])).toBe('matrix[1][0]');
  });

  it('quotes keys with dots, spaces, quotes, digits or nothing', () => {
    expect(formatPath(['a.b', 'c'])).toBe('["a.b"].c');
    expect(formatPath(['first name'])).toBe('["first name"]');
    expect(formatPath(['it\'s "quoted"'])).toBe('["it\'s \\"quoted\\""]');
    expect(formatPath(['0'])).toBe('["0"]');
    expect(formatPath(['1abc'])).toBe('["1abc"]');
    expect(formatPath([''])).toBe('[""]');
    expect(formatPath(['$ok', '_fine', 'class'])).toBe('$ok._fine.class');
    expect(accessorFor(['x-request-id'])).toBe('pm.response.json()["x-request-id"]');
  });

  it('produces accessors that evaluate to the value', () => {
    const paths: (string | number)[][] = [['a.b', 'c'], ['it\'s "quoted"'], ['0'], [''], ['data', 'items', 1, 'id'], ['matrix', 1, 0]];
    for (const p of paths) {
      // eslint-disable-next-line no-new-func
      const read = new Function('body', `return ${accessorFor(p, 'body')};`);
      expect(read(BODY)).toEqual(getAtPath(BODY, p));
    }
  });
});

describe('getAtPath', () => {
  it('walks objects and arrays', () => {
    expect(getAtPath(BODY, ['data', 'items', 0, 'tags', 1])).toBe('y');
    expect(getAtPath(BODY, [])).toBe(BODY);
  });
  it('returns undefined for paths that do not resolve', () => {
    expect(getAtPath(BODY, ['nope', 'x'])).toBeUndefined();
    expect(getAtPath(BODY, ['data', 'items', '0'])).toBeUndefined();
    expect(getAtPath(BODY, ['name', 'length'])).toBeUndefined();
    expect(getAtPath({ a: {} }, ['a', 'toString'])).toBeUndefined();
  });
});

describe('labels', () => {
  it('names JSON types', () => {
    expect([1, 's', true, null, [], {}].map(jsonTypeOf)).toEqual(['number', 'string', 'boolean', 'null', 'array', 'object']);
  });

  it('truncates long strings in labels, keeping the quotes', () => {
    const long = 'x'.repeat(500);
    const label = valueLabel(long, 20);
    expect(label.length).toBeLessThanOrEqual(20);
    expect(label.startsWith('"x')).toBe(true);
    expect(label.endsWith('…"')).toBe(true);
    expect(valueLabel('short')).toBe('"short"');
  });

  it('summarises containers', () => {
    expect(valueLabel([1, 2, 3])).toBe('[3 items]');
    expect(valueLabel([1])).toBe('[1 item]');
    expect(valueLabel({ a: 1, b: 2 })).toBe('{2 keys}');
    expect(valueLabel(new Array(12345).fill(0))).toBe('[12,345 items]');
  });

  it('keeps the end of long paths', () => {
    expect(truncatePath('a.very.long.path.to.id', 8)).toBe('…h.to.id');
    expect(truncatePath('short', 8)).toBe('short');
  });
});

describe('literals', () => {
  it('distinguishes numbers from numeric strings', () => {
    expect(literal(42)).toBe('42');
    expect(literal('42')).toBe('"42"');
    expect(literal(null)).toBe('null');
    expect(literal(false)).toBe('false');
    expect(literal(-0)).toBe('0');
    expect(literal(1e21)).toBe('1e+21');
  });

  it('prefers single quotes only when it saves escaping', () => {
    expect(jsString('plain')).toBe('"plain"');
    expect(jsString('name equals "Leanne"')).toBe('\'name equals "Leanne"\'');
    expect(jsString('it\'s "both"')).toBe('"it\'s \\"both\\""');
    expect(jsString('back\\slash "q"')).toBe('\'back\\\\slash "q"\'');
    for (const s of ['a"b', 'a\\"b', '"', '\\', 'it\'s', 'x\ny "z"', ' "']) {
      // eslint-disable-next-line no-eval
      expect(eval(jsString(s))).toBe(s);
    }
  });
});

describe('buildAssertion', () => {
  it('writes a readable equals line', () => {
    const a = buildAssertion(['id'], 42, 'equals');
    expect(a.name).toBe('id equals 42');
    expect(a.label).toBe('Equals 42');
    expect(a.code).toBe('pm.test("id equals 42", () => pm.expect(pm.response.json().id).to.equal(42));');
  });

  it('quotes string values and uses single quotes for the name', () => {
    const a = buildAssertion(['name'], 'Leanne Graham', 'equals');
    expect(a.name).toBe('name equals "Leanne Graham"');
    expect(a.code).toBe('pm.test(\'name equals "Leanne Graham"\', () => pm.expect(pm.response.json().name).to.equal("Leanne Graham"));');
  });

  it('never truncates the value in the assertion', async () => {
    const long = 'y'.repeat(5000);
    const a = buildAssertion(['text'], long, 'equals');
    expect(a.label.length).toBeLessThan(40);
    expect(a.name.length).toBeLessThan(60);
    expect(a.code).toContain(JSON.stringify(long));
    expect(await runAll({ text: long }, [a.code])).toEqual([{ name: a.name, passed: true }]);
  });

  it('uses deep equality for containers and be.null for null', () => {
    expect(buildAssertion(['tags'], ['x'], 'equals').code).toContain('.to.eql(["x"])');
    expect(buildAssertion(['deleted'], null, 'equals').code).toContain('.to.be.null');
  });

  it('checks existence on the parent so null values count', () => {
    const a = buildAssertion(['data', 'items', 0, 'id'], 7, 'exists');
    expect(a.code).toBe('pm.test("data.items[0].id exists", () => pm.expect(pm.response.json().data.items[0]).to.have.property("id"));');
    expect(buildAssertion(['deleted'], null, 'exists').code).toContain('pm.expect(pm.response.json()).to.have.property("deleted")');
    expect(buildAssertion([], {}, 'exists').code).toContain('pm.expect(pm.response.json()).to.exist');
  });

  it('names types with the right article', () => {
    expect(buildAssertion(['id'], 1, 'type').label).toBe('Is a number');
    expect(buildAssertion(['tags'], [], 'type').label).toBe('Is an array');
    expect(buildAssertion(['data'], {}, 'type').code).toContain('.to.be.an("object")');
    expect(buildAssertion(['name'], 's', 'type').name).toBe('name is a string');
    expect(buildAssertion(['active'], true, 'type').code).toContain('.to.be.a("boolean")');
  });

  it('checks array length', () => {
    const a = buildAssertion(['data', 'items'], [1, 2], 'length');
    expect(a.label).toBe('Has length 2');
    expect(a.code).toContain('.to.have.lengthOf(2)');
  });

  it('labels the root as body', () => {
    expect(buildAssertion([], [], 'type').name).toBe('body is an array');
  });
});

describe('assertionOptions', () => {
  it('offers length only for arrays and skips "is null" for null', () => {
    expect(assertionOptions(['a'], [1]).map((o) => o.kind)).toEqual(['equals', 'exists', 'type', 'length']);
    expect(assertionOptions(['a'], 'x').map((o) => o.kind)).toEqual(['equals', 'exists', 'type']);
    expect(assertionOptions(['a'], null).map((o) => o.kind)).toEqual(['equals', 'exists']);
  });

  it('skips equals for very large containers but keeps it for long strings', () => {
    const big = Array.from({ length: 1000 }, (_, i) => ({ id: i, name: `user ${i}` }));
    expect(canAssertEquals(big)).toBe(false);
    expect(assertionOptions(['users'], big).map((o) => o.kind)).toEqual(['exists', 'type', 'length']);
    expect(canAssertEquals('z'.repeat(EQUALS_MAX_CHARS * 10))).toBe(true);
    expect(canAssertEquals({ a: 1 })).toBe(true);
    expect(canAssertEquals(undefined)).toBe(false);
  });

  it('generates tests that pass against the response they came from', async () => {
    const codes: string[] = [];
    const visit = (value: unknown, path: (string | number)[]) => {
      assertionOptions(path, value).forEach((o) => codes.push(o.code));
      if (value && typeof value === 'object') {
        if (Array.isArray(value)) value.forEach((v, i) => visit(v, [...path, i]));
        else Object.entries(value).forEach(([k, v]) => visit(v, [...path, k]));
      }
    };
    visit(BODY, []);
    const results = await runAll(BODY, codes);
    expect(results.length).toBe(codes.length);
    expect(results.filter((r) => !r.passed)).toEqual([]);
  });

  it('generates tests that fail when the value changes', async () => {
    const codes = assertionOptions(['id'], 42).map((o) => o.code);
    const results = await runAll({ id: '42' }, codes);
    expect(results.map((r) => r.passed)).toEqual([false, true, false]);
    expect((await runAll({}, [buildAssertion(['id'], 42, 'exists').code]))[0].passed).toBe(false);
  });

  it('handles a large integer that JSON cannot hold exactly', async () => {
    const value = getAtPath(JSON.parse('{"n": 12345678901234567890}'), ['n']);
    const a = buildAssertion(['n'], value, 'equals');
    expect((await runAll(JSON.parse('{"n": 12345678901234567890}'), [a.code]))[0].passed).toBe(true);
  });
});

describe('JSON viewer lines', () => {
  it('carry the path of their value; closing brackets carry their container', () => {
    const lines = buildJsonLines({ a: [1, { 'b c': null }], d: {} });
    const byText = lines.map((l) => [l.tokens.map((t) => t.text).join(''), l.path]);
    expect(byText).toEqual([
      ['{', []],
      ['"a": [', ['a']],
      ['1,', ['a', 0]],
      ['{', ['a', 1]],
      ['"b c": null', ['a', 1, 'b c']],
      ['}', ['a', 1]],
      ['],', ['a']],
      ['"d": {}', ['d']],
      ['}', []],
    ]);
    for (const l of lines) expect(getAtPath({ a: [1, { 'b c': null }], d: {} }, l.path!)).not.toBeUndefined();
  });
});

describe('scripts and variables', () => {
  it('appends lines to the test script', () => {
    expect(appendToScript('', 'a();')).toBe('a();');
    expect(appendToScript(undefined, 'a();')).toBe('a();');
    expect(appendToScript('x();\n\n  ', 'a();')).toBe('x();\na();');
  });

  it('stores strings as-is and everything else as JSON', () => {
    expect(variableValue('Leanne')).toBe('Leanne');
    expect(variableValue(42)).toBe('42');
    expect(variableValue(null)).toBe('null');
    expect(variableValue({ a: [1] })).toBe('{"a":[1]}');
  });

  it('suggests names from the key', () => {
    expect(suggestVariableName(['name'])).toBe('name');
    expect(suggestVariableName(['first name'])).toBe('first_name');
    expect(suggestVariableName(['data', 'items', 0])).toBe('items_0');
    expect(suggestVariableName([0])).toBe('item_0');
    expect(suggestVariableName([])).toBe('body');
    expect(suggestVariableName(['{{}}'])).toBe('value');
  });

  it('validates names', () => {
    expect(isValidVariableName('token')).toBe(true);
    expect(isValidVariableName('  ')).toBe(false);
    expect(isValidVariableName('a}b')).toBe(false);
  });

  it('upserts case-insensitively and inserts before trailing blank rows', () => {
    const list: KeyValueItem[] = [
      { id: 1, key: 'Token', value: 'old', enabled: false },
      { id: 2, key: '', value: '', enabled: true },
    ];
    expect(upsertVariable(list, 'token', 'new', 9)).toEqual([{ id: 1, key: 'Token', value: 'new', enabled: true }, list[1]]);
    expect(upsertVariable(list, ' name ', 'Leanne', 9)).toEqual([list[0], { id: 9, key: 'name', value: 'Leanne', enabled: true }, list[1]]);
    expect(upsertVariable([], 'a', 'b', 3)).toEqual([{ id: 3, key: 'a', value: 'b', enabled: true }]);
  });
});
