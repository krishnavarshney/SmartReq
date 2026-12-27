import { describe, expect, it } from 'vitest';
import type { ApiResponse, KeyValueItem } from '../types';
import { collectSecrets, makeRedactor } from '../utils/redact';
import { cleanBody, compareBodies, compareSides, describeChange, isBreaking, isSafeMethod, noisyRules, normalizeRule, requireSafeMethod, ruleFor, shapeOfBody, suggestMatchBy, UnsafeMethodError, type Body, type CompareRules, type Side } from './compare';

const json = (value: unknown): Body => ({ kind: 'json', value });
const none = makeRedactor([]);
const compare = (a: unknown, b: unknown, rules: Partial<CompareRules> = {}) => compareBodies(json(a), json(b), { mode: 'shape', ignore: [], ...rules });
const words = (...args: Parameters<typeof compare>) => compare(...args).map(describeChange);
const failures = (...args: Parameters<typeof compare>) => compare(...args).filter(isBreaking).map(describeChange);

describe('shape', () => {
  it('fails on removed fields and changed types, and only notes new ones', () => {
    const changes = compare({ id: 1, name: 'a', gone: { deep: 1 } }, { id: '1', name: 'b', extra: true });
    expect(changes.map(describeChange)).toEqual(['$.id changed type: number → string', '$.gone was removed', '$.extra is new']);
    expect(changes.map(isBreaking)).toEqual([true, true, false]);
  });

  it('ignores values, integers against decimals and null against a type', () => {
    expect(words({ a: 1, b: 'x', c: null }, { a: 1.5, b: null, c: 'y' })).toEqual([]);
  });

  it('tells null apart from missing', () => {
    expect(failures({ a: 'x' }, { a: null })).toEqual([]);
    expect(failures({ a: 'x' }, {})).toEqual(['$.a was removed']);
    expect(words({ a: { b: 1 } }, { a: null })).toEqual(["$.a is null now, so what was in it wasn't compared"]);
  });

  it('merges list items, and notes an empty list instead of failing it', () => {
    expect(failures({ items: [{ id: 1 }, { id: 2, note: 'x' }] }, { items: [{ id: 'a', note: 'x' }] })).toEqual(['$.items[*].id changed type: number → string']);
    expect(words({ items: [{ id: 1 }] }, { items: [] })).toEqual(["$.items is an empty list now, so what was in it wasn't compared"]);
    expect(words({ items: [] }, { items: [{ id: 1 }] })).toEqual(["$.items was an empty list, so what's in it now wasn't compared"]);
    expect(words([], [])).toEqual([]);
  });

  it('reports a replaced object once', () => {
    expect(failures({ a: { b: 1, c: 2 } }, { a: 'gone' })).toEqual(['$.a changed type: object → string']);
  });

  it('names fields that need quoting, and reads those names back as rules', () => {
    const before = { 'a.b': { 'c d': 1 }, __proto__x: 1, '*': 1 };
    const after = { 'a.b': { 'c d': '1' }, __proto__x: '1', '*': '1' };
    const changes = compare(before, after);
    expect(changes.map((c) => c.path)).toContain('$["a.b"]["c d"]');
    expect(compare(before, after, { ignore: changes.map((c) => ruleFor(c)!) })).toEqual([]);
  });

  it('compares text and empty bodies by kind', () => {
    expect(compareBodies({ kind: 'text', text: 'a' }, { kind: 'text', text: 'b' }, { mode: 'shape', ignore: [] })).toEqual([]);
    expect(compareBodies({ kind: 'text', text: 'a' }, { kind: 'text', text: 'b' }, { mode: 'values', ignore: [] }).map(describeChange)).toEqual(['$ changed: "a" → "b"']);
    expect(compareBodies(json({ a: 1 }), { kind: 'text', text: '<html>' }, { mode: 'values', ignore: [] }).map(describeChange)).toEqual(['$ changed type: object → text']);
    expect(compareBodies({ kind: 'empty' }, json({ a: 1 }), { mode: 'shape', ignore: [] }).map(describeChange)).toEqual(['$ changed type: empty → object']);
  });

  it('looks at every item, not a sample', () => {
    const items = Array.from({ length: 500 }, (_, i) => ({ id: i }));
    expect(failures({ items }, { items: items.map((x) => (x.id === 499 ? {} : x)) })).toEqual([]);
    expect(failures({ items }, { items: [...items.slice(0, 499), { id: { nested: 1 } }] }), 'still a number elsewhere').toEqual([]);
    expect(shapeOfBody(json({ items: [...items, { id: 'x' }] }))['$.items[*].id']).toBe('number|string');
  });
});

describe('values', () => {
  const values = (a: unknown, b: unknown, rules: Partial<CompareRules> = {}) => failures(a, b, { mode: 'values', ...rules });

  it('fails on changed values too, with the exact path', () => {
    expect(values({ items: [{ price: 1 }, { price: 100 }] }, { items: [{ price: 1 }, { price: 0 }] })).toEqual(['$.items[1].price changed: 100 → 0']);
    expect(values({ a: null }, { a: 'x' })).toEqual(['$.a changed: null → "x"']);
    expect(values({ a: null }, {})).toEqual(['$.a was removed']);
    expect(values({ list: [1] }, { list: [] })).toEqual(['$.list[0] was removed']);
  });

  it('compares a reordered list by position, or by a field with matchBy', () => {
    const a = { items: [{ id: 1, n: 'a' }, { id: 2, n: 'b' }] };
    const b = { items: [{ id: 2, n: 'b' }, { id: 1, n: 'changed' }] };
    expect(values(a, b)).toHaveLength(4);
    expect(values(a, b, { matchBy: { '$.items': 'id' } })).toEqual(['$.items[id=1].n changed: "a" → "changed"']);
    expect(values(a, { items: [{ id: 2, n: 'b' }] }, { matchBy: { '$.items': 'id' } })).toEqual(['$.items[id=1] was removed']);
  });

  it('still compares items that matchBy cannot tell apart', () => {
    const rules = { matchBy: { '$.items': 'id' } };
    expect(values({ items: [{ id: 1, n: 'a' }, { id: 1, n: 'b' }, { n: 'c' }] }, { items: [{ id: 1, n: 'a' }, { id: 1, n: 'x' }, { n: 'c' }] }, rules)).toEqual(['$.items[1].n changed: "b" → "x"']);
  });

  it('suggests matchBy only when a list was reordered', () => {
    const rules: CompareRules = { mode: 'values', ignore: [] };
    const list = [{ id: 1 }, { id: 2 }];
    expect(suggestMatchBy(json({ items: list }), json({ items: [...list].reverse() }), rules)).toEqual({ '$.items': 'id' });
    expect(suggestMatchBy(json({ items: list }), json({ items: list }), rules)).toEqual({});
  });
});

describe('ignore rules', () => {
  it('cover a field in every item, any field, and everything below', () => {
    const a = { meta: { requestId: 'a', at: 1 }, items: [{ at: 1, id: 1 }, { at: 2, id: 2 }] };
    const b = { meta: { requestId: 'b', at: 2 }, items: [{ at: 3, id: 1 }, { at: 4, id: 9 }] };
    const left = (...ignore: string[]) => failures(a, b, { mode: 'values', ignore });
    expect(left('$.meta.*', '$.items[*].at')).toEqual(['$.items[1].id changed: 2 → 9']);
    expect(left('$.meta', 'items[].at', '$.items[1]')).toEqual([]);
    expect(left('$.met', '$.items[*].at')).toHaveLength(3);
  });

  it('are written one way and refuse nonsense', () => {
    expect(normalizeRule('items[].updatedAt')).toBe('$.items[*].updatedAt');
    expect(normalizeRule("$['a.b'].c")).toBe('$["a.b"].c');
    for (const bad of ['$', '', '$.', '$..a', 'a[', '$.a]']) expect(normalizeRule(bad), bad).toBeUndefined();
    expect(ruleFor({ path: '$.items[2].price' })).toBe('$.items[*].price');
    expect(ruleFor({ path: '$.items[id="a.b"].price' })).toBe('$.items[*].price');
    expect(ruleFor({ path: 'status' })).toBeUndefined();
  });

  it('are suggested from answers that should have been the same', () => {
    const rules: CompareRules = { mode: 'values', ignore: [] };
    const body = (n: number) => json({ id: 1, at: n, items: [{ seen: n }, { seen: n }] });
    expect(noisyRules([body(1), body(2), body(3)], rules)).toEqual(['$.at', '$.items[*].seen']);
    expect(noisyRules([body(1), body(2)], { ...rules, mode: 'shape' })).toEqual([]);
  });
});

describe('two environments', () => {
  const variable = (key: string, value: string): KeyValueItem => ({ id: 1, key, value, enabled: true });
  const side = (body: unknown, base: string, extra: KeyValueItem[] = [], patch: Partial<ApiResponse> = {}): Side => ({
    url: `${base}/users`,
    variables: [variable('baseUrl', `${base}/v1/`), ...extra],
    response: { status: 200, statusText: 'OK', headers: { 'Content-Type': 'application/json' }, body, duration: 1, ...patch },
  });
  const rules: CompareRules = { mode: 'values', ignore: [] };
  const names: [string, string] = ['Staging', 'Production'];

  it("doesn't report each environment's own address", () => {
    const body = (base: string) => ({ next: `${base}/v1/users?page=2`, logo: `${base}/logo.png`, other: 'https://cdn.test/x' });
    const a = side(body('https://staging.test'), 'https://staging.test');
    expect(compareSides(a, side(body('https://api.test'), 'https://api.test'), rules, none, names)).toEqual({ result: 'same', changes: [] });
    // A lookalike host is a real difference.
    const other = side({ ...body('https://api.test'), next: 'https://api.test.evil/v1/users?page=2' }, 'https://api.test');
    expect(compareSides(a, other, rules, none, names).changes.map((c) => c.path)).toEqual(['$.next']);
  });

  it('hides the secrets of both sides, in values, field names and secret-named fields', () => {
    const redact = makeRedactor(collectSecrets([variable('apiKey', 'staging-key-1'), variable('apiKey', 'production-key-2')]));
    const a = side({ echo: 'sent staging-key-1', 'staging-key-1': 1, token: 1234, session: { id: 'abc' }, plain: 1 }, 'https://a.test');
    const b = side({ echo: 'got production-key-2', 'production-key-2': 1, token: 5678, session: { id: 'def' }, plain: 2 }, 'https://b.test');
    const { changes } = compareSides(a, b, rules, redact, names);
    expect(changes.map((c) => c.path)).toEqual(['$.echo', '$.plain']);
    expect(JSON.stringify(changes)).not.toMatch(/key-1|key-2|1234|5678|abc|def/);
  });

  it('compares the status and content type, and explains a side that did not answer', () => {
    const a = side({}, 'https://a.test');
    expect(compareSides(a, side('<h1>', 'https://b.test', [], { status: 502, headers: { 'content-type': 'text/html' } }), rules, none, names).changes.map(describeChange)).toEqual([
      'status changed: 200 → 502',
      'content type changed: application/json → text/html',
      '$ changed type: object → text',
    ]);
    const down = compareSides(a, side({ message: 'refused' }, 'https://b.test', [], { status: 0, statusText: 'Network Error' }), rules, none, names);
    expect(down).toEqual({ result: 'error', message: "Production didn't answer. Network Error: refused", changes: [] });
  });

  it('only lets GET, HEAD and OPTIONS through', () => {
    expect(['GET', 'head', 'OPTIONS', 'POST', 'PUT', 'PATCH', 'DELETE'].filter(isSafeMethod)).toEqual(['GET', 'head', 'OPTIONS']);
    expect(() => requireSafeMethod({ method: 'POST' })).toThrow(UnsafeMethodError);
  });

  it('keeps a field called __proto__ as data', () => {
    const body = cleanBody(json(JSON.parse('{"__proto__":{"a":1}}')), none);
    expect(shapeOfBody(body)).toHaveProperty(['$.__proto__.a'], 'number');
  });
});
