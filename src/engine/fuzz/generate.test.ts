import { describe, expect, it } from 'vitest';
import { buildFinalRequest } from '../../api';
import type { ApiRequest } from '../../types';
import { createDefaultRequest } from '../../utils/collection';
import { findOperation, validateSchema } from '../../utils/contract';
import { parseQueryString, splitUrl } from '../../utils/http-data';
import { applyToBody, buildCase, toRequest } from './apply';
import { planCases } from './generate';
import { formatId, parseId, requestKeys } from './id';
import { stringFromPattern } from './pattern';
import { flatten, requestSpec, type Schema } from './schema';
import { github, petstore2, petstore3, spotify } from './specs.fixture';
import type { FuzzCase } from './types';

const json = (v: unknown) => ({ type: 'json' as const, jsonBody: JSON.stringify(v) });
const make = (patch: Partial<ApiRequest>): ApiRequest => ({ ...createDefaultRequest(), auth: { type: 'none' }, ...patch });
const plan = (request: ApiRequest, spec: Schema | undefined, patch: { seed?: number; maxCases?: number } = {}) =>
  planCases({ key: 'k', request, final: buildFinalRequest(request), specs: spec ? [spec] : [], seed: 7, maxCases: 200, ...patch });
/** A POST to /x whose body has one schema. */
const bodySpec = (schema: Schema, components: Schema = {}): Schema => ({
  openapi: '3.1.0',
  paths: { '/x': { post: { requestBody: { content: { 'application/json': { schema } } }, responses: {} } } },
  components: { schemas: components },
});
const post = (body: unknown) => make({ method: 'POST', url: 'http://api.test/x', body: json(body) });
const bodies = (cases: FuzzCase[], saved: unknown, kind: FuzzCase['kind']) => cases.filter((c) => c.kind === kind).map((c) => applyToBody(saved, c.changes));

describe('one broken rule per case, on real specs', () => {
  const requests: [string, Schema, ApiRequest][] = [
    ['Petstore 2: add pet', petstore2, make({ method: 'POST', url: 'https://petstore.swagger.io/v2/pet', auth: { type: 'bearer', token: 't' }, body: json({ name: 'Rex', photoUrls: ['a'], status: 'available', tags: [{ id: 1, name: 'x' }] }) })],
    ['Petstore 2: find by status', petstore2, make({ url: 'https://petstore.swagger.io/v2/pet/findByStatus?status=available' })],
    ['Petstore 2: get order', petstore2, make({ url: 'https://petstore.swagger.io/v2/store/order/3' })],
    ['Petstore 3: create user', petstore3, make({ method: 'POST', url: 'https://petstore3.swagger.io/api/v3/user', body: json({ id: 1, username: 'a' }) })],
    ['Petstore 3: customer', petstore3, make({ method: 'POST', url: 'https://petstore3.swagger.io/api/v3/customer', body: json({ username: 'a' }) })],
    ['GitHub: list issues', github, make({ url: 'https://api.github.com/repos/acme/app/issues?state=open' })],
    ['GitHub: create issue', github, make({ method: 'POST', url: 'https://api.github.com/repos/acme/app/issues', body: json({ title: 'Bug', labels: ['a', { name: 'b' }] }) })],
    ['GitHub: check run', github, make({ method: 'POST', url: 'https://api.github.com/repos/acme/app/check-runs', body: json({ name: 'lint', head_sha: 'abc' }) })],
    ['Spotify: search', spotify, make({ url: 'https://api.spotify.com/v1/search?q=x&type=album', auth: { type: 'bearer', token: 't' } })],
    ['Spotify: playlist', spotify, make({ method: 'PUT', url: 'https://api.spotify.com/v1/playlists/abc/tracks', auth: { type: 'bearer', token: 't' }, body: json({ uris: ['a'] }) })],
  ];

  it.each(requests)('%s', (_name, spec, request) => {
    const root = requestSpec(spec);
    const saved = request.body.type === 'json' ? JSON.parse(request.body.jsonBody!) : undefined;
    const op = findOperation(root, request.method, request.url)!.operation;
    const schema = op.requestBody?.content['application/json'].schema ?? op.parameters?.find((p: Schema) => p.in === 'body')?.schema;
    let invalid = 0;
    for (const seed of [1, 2, 3]) {
      const { cases, notes } = plan(request, spec, { seed, maxCases: 150 });
      expect(notes).toEqual([]);
      for (const c of cases) {
        if (c.kind !== 'valid' && c.kind !== 'invalid') continue;
        // Independently of the generator: count what the body breaks, and what the parameters say they break.
        const inBody = schema ? new Set(validateSchema(root, schema, applyToBody(saved, c.changes)).map((i) => `${i.path} ${i.message}`)).size : 0;
        const brokenParam = c.kind === 'invalid' && c.changes[c.broken!].in !== 'body' ? 1 : 0;
        expect(inBody + brokenParam, `${c.kind}: ${c.changes.map((x) => x.label).join(' and ')}`).toBe(c.kind === 'valid' ? 0 : 1);
        if (c.kind === 'invalid') invalid++;
      }
    }
    if (!/find by status|list issues/.test(_name)) expect(invalid).toBeGreaterThan(0);
  });

  it('keeps the saved ID in the path of valid cases, and breaks it in invalid ones', () => {
    const { cases } = plan(make({ url: 'https://petstore.swagger.io/v2/store/order/3' }), petstore2);
    expect(cases.map((c) => [c.kind, c.changes[0].label]).sort()).toEqual([
      ['invalid', 'orderId=0'],
      ['invalid', 'orderId=1.5'],
      ['invalid', 'orderId=11'],
      ['invalid', 'orderId=text'],
    ]);
  });
});

describe('repeatable', () => {
  const request = make({ method: 'POST', url: 'https://api.github.com/repos/acme/app/check-runs', body: json({ name: 'lint', head_sha: 'abc' }) });
  it('gives byte-identical cases for the same seed, and others for another', () => {
    const a = JSON.stringify(plan(request, github, { seed: 42 }).cases);
    expect(JSON.stringify(plan(structuredClone(request), structuredClone(github), { seed: 42 }).cases)).toBe(a);
    expect(JSON.stringify(plan(request, github, { seed: 43 }).cases)).not.toBe(a);
  });
  it('case N is the same however many cases are asked for', () => {
    const many = plan(request, github, { seed: 42, maxCases: 180 }).cases;
    for (const n of [1, 17, 60, 143]) expect(plan(request, github, { seed: 42, maxCases: n }).cases.at(-1)).toEqual(many[n - 1]);
  });
});

describe('schemas', () => {
  it('treats nullable, type lists and oneOf null as allowing null', () => {
    const saved = { a: 'x', b: 'x', c: 'x', d: 'x', e: 'x' };
    const { cases } = plan(
      post(saved),
      bodySpec(
        { type: 'object', properties: { a: { type: 'string', nullable: true }, b: { type: ['string', 'null'] }, c: { oneOf: [{ type: 'string' }, { type: 'null' }] }, d: { type: 'string' }, e: { $ref: '#/components/schemas/T', nullable: true } } },
        { T: { type: 'string' } }
      )
    );
    const nulls = (kind: 'valid' | 'invalid') => cases.filter((c) => c.kind === kind && c.changes.length === 1 && c.changes[0].rule.endsWith(':null')).map((c) => c.changes[0].rule.split(':')[1]).sort();
    expect(nulls('valid')).toEqual(['a', 'b', 'c']);
    // `nullable` beside a $ref isn't formally valid, so neither claim is made about "e".
    expect(nulls('invalid')).toEqual(['(body)', 'd']);
  });

  it('merges allOf, and follows the oneOf branch the saved body uses', () => {
    const spec = bodySpec({
      allOf: [
        { type: 'object', required: ['kind'], properties: { kind: { type: 'string' }, size: { type: 'integer', maximum: 10 } } },
        { oneOf: [{ type: 'object', required: ['radius'], properties: { kind: { enum: ['circle'] }, radius: { type: 'number', minimum: 1 } } }, { type: 'object', required: ['side'], properties: { kind: { enum: ['square'] }, side: { type: 'number', minimum: 2 } } }] },
      ],
    });
    const rules = plan(post({ kind: 'square', side: 3, size: 1 }), spec).cases.map((c) => c.changes[0].rule);
    expect(rules).toContain('body:side:too-small');
    expect(rules).toContain('body:size:too-large');
    expect(rules.some((r) => r.includes('radius'))).toBe(false);
  });

  it('never sends readOnly fields or misses them, and does miss writeOnly ones', () => {
    const spec = bodySpec({ type: 'object', required: ['id', 'password'], properties: { id: { type: 'integer', readOnly: true }, password: { type: 'string', writeOnly: true } } });
    const { cases, notes } = plan(post({ password: 'hunter22' }), spec);
    expect(notes).toEqual([]);
    const rules = cases.flatMap((c) => c.changes.map((x) => x.rule));
    expect(rules.some((r) => r.startsWith('body:id'))).toBe(false);
    expect(rules).toContain('body:password:missing');
  });

  it('copes with recursive schemas', () => {
    const spec = bodySpec(
      { $ref: '#/components/schemas/Node' },
      { Node: { type: 'object', required: ['name'], properties: { name: { type: 'string' }, children: { type: 'array', items: { $ref: '#/components/schemas/Node' } }, next: { $ref: '#/components/schemas/Node' }, a: { $ref: '#/components/schemas/Loop' } } }, Loop: { type: 'object', required: ['self'], properties: { self: { $ref: '#/components/schemas/Loop' } } } }
    );
    const started = Date.now();
    const { cases, notGenerated } = plan(post({ name: 'root', children: [{ name: 'leaf' }] }), spec);
    expect(cases.length).toBeGreaterThan(50);
    // Nothing finite can satisfy Loop, so it's counted instead.
    expect(notGenerated["an optional field whose value can't be made up"]).toBeGreaterThan(0);
    expect(Date.now() - started).toBeLessThan(5000);
  });

  it('skips and counts limits too big to send', () => {
    const spec = bodySpec({ type: 'object', properties: { text: { type: 'string', maxLength: 2 ** 31 }, long: { type: 'string', minLength: 1e9 }, list: { type: 'array', maxItems: 1e9, items: { type: 'string' } } } });
    const { cases, notGenerated } = plan(post({ text: 'a', list: ['a'] }), spec);
    expect(JSON.stringify(cases).length).toBeLessThan(500_000);
    expect(notGenerated).toMatchObject({ 'a maximum length too long to send': 1, 'a list too long to send': 2 });
    expect(cases.some((c) => c.changes.some((x) => x.rule === 'body:text:too-long'))).toBe(false);
  });

  it('skips and counts patterns it can\'t satisfy', () => {
    const spec = bodySpec({ type: 'object', properties: { a: { type: 'string', pattern: '^(?=.*[0-9])[a-z0-9]+$' }, b: { type: 'string', pattern: '^[A-Z]{2}-\\d{3}$' }, c: { type: 'string', pattern: '^a$', minLength: 5 } } });
    const saved = { a: 'a1', b: 'AB-123' };
    const { cases, notGenerated } = plan(post(saved), spec);
    expect(notGenerated['a pattern that is too complex to write text for']).toBeGreaterThan(0);
    expect(bodies(cases, saved, 'valid').some((b) => /^[A-Z]{2}-\d{3}$/.test((b as { b: string }).b) && (b as { b: string }).b !== 'AB-123')).toBe(true);
  });

  it('respects rules the contract checker leaves out', () => {
    const spec = bodySpec({ type: 'object', properties: { step: { type: 'integer', multipleOf: 5, minimum: 5, maximum: 100 }, tags: { type: 'array', uniqueItems: true, maxItems: 4, items: { type: 'string' } }, odd: { type: 'string', not: { enum: ['x'] } } } });
    const saved = { step: 10, tags: ['a'], odd: 'y' };
    const { cases } = plan(post(saved), spec);
    for (const b of bodies(cases, saved, 'valid') as { step?: number; tags?: string[] }[]) {
      if (b.step !== undefined) expect(b.step % 5).toBe(0);
      if (b.tags) expect(new Set(b.tags).size).toBe(b.tags.length);
    }
    expect(cases.some((c) => c.kind === 'valid' && c.changes.some((x) => x.in === 'body' && x.path[0] === 'odd' && x.op === 'set'))).toBe(false);
  });

  it('only looks for crashes when the saved request doesn\'t match its spec, or there is none', () => {
    const spec = bodySpec({ type: 'object', properties: { n: { type: 'integer' } } });
    const off = plan(post({ n: 'one' }), spec);
    expect(off.notes[0]).toMatch(/doesn't match its spec \(\$\.n should be integer/);
    expect(new Set(off.cases.map((c) => c.kind))).toEqual(new Set(['probe']));
    const none = plan(post({ n: 1, s: 'x' }), undefined);
    expect(none.cases.length).toBeGreaterThan(10);
    expect(new Set(none.cases.map((c) => c.kind))).toEqual(new Set(['probe']));
  });

  it('drops null from a list of types, and knows the rest', () => {
    expect(flatten({}, { type: ['integer', 'null'] })).toMatchObject({ types: ['integer'], nullable: true });
  });
});

describe('text from patterns', () => {
  it.each(['^[A-Z]{2}-\\d{3}$', '^\\+?[1-9]\\d{1,14}$', '^(foo|bar)(_[a-z]+)*$', '^[^@\\s]+@example\\.com$', '^#(?:[0-9a-fA-F]{3}){1,2}$', '^\\w+(?:-\\w+)?$', '^[\\w.-]{3,20}$'])('%s', (pattern) => {
    for (const extra of [0, 1, 5]) expect(stringFromPattern(pattern, extra)).toMatch(new RegExp(pattern));
  });
  it('gives up on what it can\'t do', () => {
    for (const pattern of ['^(?!x)y$', '(a)\\1', '^[a-z', '(', '^a{99999}$']) expect(stringFromPattern(pattern)).toBeNull();
  });
});

describe('putting values in', () => {
  const nasty = 'a","admin":true,"b":"{{secret}}&x=1#../?';
  const secret = [{ id: 1, key: 'secret', value: 'LEAKED', enabled: true }];

  it('keeps a generated string as data in the URL and body', () => {
    const request = make({ method: 'POST', url: 'http://api.test/users/1?q=a&keep=2', body: json({ n: 'x' }) });
    const sent = buildCase(request, secret, [
      { in: 'body', path: ['n'], op: 'set', value: nasty, rule: '', label: '' },
      { in: 'query', name: 'q', value: nasty, rule: '', label: '' },
      { in: 'path', name: 'id', value: nasty, fromEnd: 0, template: '{id}', rule: '', label: '' },
    ]);
    expect(JSON.parse(sent.body as string)).toEqual({ n: nasty });
    const { base, query } = splitUrl(sent.url);
    expect(parseQueryString(query)).toEqual([{ key: 'q', value: nasty }, { key: 'keep', value: '2' }]);
    expect(new URL(base).pathname.split('/')).toHaveLength(3);
    expect(decodeURIComponent(new URL(base).pathname.split('/')[2])).toBe(nasty);
    expect(JSON.stringify(sent)).not.toContain('LEAKED');
  });

  it('runs a script that signs the body on the changed body', () => {
    const request = make({ method: 'POST', url: 'http://api.test/x', body: json({ n: 'x' }), preRequestScript: "pm.request.headers.upsert({ key: 'X-Sign', value: encodeURIComponent(pm.request.body.raw) });" });
    const sent = buildCase(request, secret, [{ in: 'body', path: ['n'], op: 'set', value: 'é {{secret}}', rule: '', label: '' }]);
    expect(sent.body).toBe('{"n":"é {{secret}}"}');
    expect(sent.headers.find((h) => h.key === 'X-Sign')!.value).toBe(encodeURIComponent(sent.body as string));
    expect(sent.headers.filter((h) => h.key === 'Content-Type')).toHaveLength(1);
  });

  it('opens as a request that sends the same thing, with variables left in', () => {
    const vars = [{ id: 1, key: 'base', value: 'http://api.test/v1', enabled: true }, { id: 2, key: 'name', value: 'Ada', enabled: true }];
    const request = make({ method: 'POST', url: '{{base}}/users/{{name}}/posts?q=a', queryParams: [{ id: 1, key: 'q', value: 'a', enabled: true }], auth: { type: 'bearer', token: '{{t}}' }, body: json({ who: '{{name}}', n: 1 }) });
    const changes = [
      { in: 'body' as const, path: ['n'], op: 'set' as const, value: null, rule: '', label: '' },
      { in: 'query' as const, name: 'q', value: 'a "b" {{zzz}}&', rule: '', label: '' },
      { in: 'path' as const, name: 'id', value: 'a/b', fromEnd: 1, template: '{id}', rule: '', label: '' },
    ];
    const sent = buildCase(request, vars, changes);
    const opened = toRequest(request, sent, changes);
    expect(opened.url).toContain('{{base}}/users/a%2Fb/posts?');
    expect(JSON.parse(opened.body.jsonBody!)).toEqual({ who: '{{name}}', n: null });
    const again = buildFinalRequest(opened, {}, vars);
    expect(again.url).toBe(sent.url);
    expect(JSON.parse(again.body as string)).toEqual(JSON.parse(sent.body as string));
    expect(parseQueryString(splitUrl(opened.url).query)).toEqual([{ key: 'q', value: 'a "b" {{zzz}}&' }]);
  });
});

describe('ids', () => {
  it('reads what it writes', () => {
    for (const id of ['42:users-create:17', '42:users-create:17.1.3', '0:a:0']) expect(formatId(parseId(id)!)).toBe(id);
    for (const bad of ['', '42', '42:x', 'x:y:1', '42:x:1.0', '99999999999:x:1']) expect(parseId(bad)).toBeNull();
  });
  it('gives requests with the same name different keys', () => {
    const r = (id: string) => ({ id, type: 'request' as const, name: 'Create', request: createDefaultRequest(), responses: [] });
    expect([...requestKeys([{ id: 'c', type: 'collection', name: 'Users', children: [r('1'), r('2')] }]).entries()]).toEqual([['1', 'users-create'], ['2', 'users-create-2']]);
  });
});
