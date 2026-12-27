// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fuzzSpec, handleFuzz, received, TOKEN } from '../../../e2e/fuzz-routes.mjs';
import type { ApiRequest, ApiResponse } from '../../types';
import { createDefaultRequest } from '../../utils/collection';
import { parseId } from './id';
import { fuzzRequest, passed, type FuzzOptions } from './run';
import type { FuzzTarget } from './types';

let server: Server;
let other: Server;
let base = '';
const hits: { method?: string; url?: string; body: string }[] = [];
const otherHits: string[] = [];
const extra: Record<string, (body: string, req: import('node:http').IncomingMessage, res: import('node:http').ServerResponse) => void> = {};

const listen = (s: Server) => new Promise<string>((done) => s.listen(0, '127.0.0.1', () => done(`http://127.0.0.1:${(s.address() as AddressInfo).port}`)));

beforeAll(async () => {
  other = createServer((q, s) => {
    otherHits.push(`${q.method} ${q.url}`);
    s.writeHead(200).end('{}');
  });
  const elsewhere = await listen(other);
  extra['/away'] = (_b, _q, s) => s.writeHead(302, { location: `${elsewhere}/stolen` }).end();
  server = createServer((q, s) => {
    if (handleFuzz(q, s)) return;
    let body = '';
    q.on('data', (d) => (body += d));
    q.on('end', () => {
      hits.push({ method: q.method, url: q.url, body });
      const route = extra[q.url!.split('?')[0]];
      if (route) route(body, q, s);
      else s.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
    });
  });
  base = await listen(server);
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
  other.close();
});
beforeEach(() => {
  hits.length = 0;
  otherHits.length = 0;
  received.length = 0;
});

const bearer = { type: 'bearer' as const, token: TOKEN };
const json = (v: unknown) => ({ type: 'json' as const, jsonBody: JSON.stringify(v) });
const target = (key: string, patch: Partial<ApiRequest>, specs: Record<string, unknown>[] = [fuzzSpec]): FuzzTarget => ({
  key,
  path: ['Shop', key],
  request: { ...createDefaultRequest(), auth: { type: 'none' }, ...patch },
  variables: [{ id: 1, key: 'base', value: base, enabled: true }],
  specs,
});
const opts = (patch: Partial<FuzzOptions> = {}): FuzzOptions => ({ seed: 1, timeoutMs: 250, concurrency: 8, includeWrites: true, ...patch });

const shop = {
  createUser: () => target('users-create', { method: 'POST', url: '{{base}}/fuzz/users', body: json({ name: 'Ada', email: 'ada@example.com', age: 36 }) }),
  listUsers: () => target('users-list', { url: '{{base}}/fuzz/users?limit=10' }),
  stats: () => target('stats', { url: '{{base}}/fuzz/stats', auth: bearer }),
  products: () => target('products', { url: '{{base}}/fuzz/products?category=books' }),
  orders: () => target('orders', { method: 'POST', url: '{{base}}/fuzz/orders', body: json({ product: 'Puzzle', quantity: 1, express: false, address: '1 Main Street' }) }),
  search: () => target('search', { url: '{{base}}/fuzz/search?q=puzzle' }),
  reports: () => target('reports', { url: '{{base}}/fuzz/reports?days=7' }),
};
const clean = {
  items: () => target('items', { url: '{{base}}/fuzz/clean/items?limit=5' }),
  item: () => target('item', { url: '{{base}}/fuzz/clean/items/1', auth: bearer }),
  createItem: () => target('create-item', { method: 'POST', url: '{{base}}/fuzz/clean/items', auth: bearer, body: json({ name: 'Lamp', price: 20, tags: ['new'] }) }),
};

const SEEDS = Array.from({ length: 20 }, (_, i) => i + 1);

describe('planted bugs', () => {
  const planted: [keyof typeof shop, string, RegExp][] = [
    ['createUser', 'server-error', /^crashes when "age" is null$/],
    ['listUsers', 'accepts-invalid', /^accepts limit=(0|101)$/],
    ['stats', 'no-auth', /^works without auth$/],
    ['products', 'contract', /when category=toys$/],
    ['orders', 'server-error', /^crashes when ("express" is true and "address" is missing|"address" is missing and "express" is true)$/],
    ['search', 'connection', /^drops the connection when q=a "quoted"/],
    ['reports', 'timeout', /when days=0$/],
  ];
  it.each(planted)('finds the one in %s for every seed, within 100 cases', async (name, type, title) => {
    let latest = 0;
    for (const seed of SEEDS) {
      const report = await fuzzRequest(shop[name](), opts({ seed }));
      expect(report.cases).toBeLessThanOrEqual(100);
      const finding = report.findings.find((f) => f.type === type && title.test(f.title));
      expect(finding, `seed ${seed}: ${report.outcome} ${report.message ?? ''} ${report.findings.map((f) => f.title).join(', ')}`).toBeDefined();
      latest = Math.max(latest, finding!.firstCase);
      // Nothing else fails: one bug, one finding.
      expect(report.findings.filter((f) => f.level === 'fail' && f !== finding).map((f) => f.title)).toEqual([]);
    }
    console.log(`${name}: 20/20 seeds, first seen by case ${latest} at the latest`);
  }, 120_000);

  it('reports nothing at all on the clean routes', async () => {
    let cases = 0;
    for (const seed of SEEDS) {
      for (const make of Object.values(clean)) {
        const report = await fuzzRequest(make(), opts({ seed, strict: true }));
        expect(report.outcome).toBe('fuzzed');
        expect(report.findings.map((f) => `${f.title} ${f.detail ?? ''}`)).toEqual([]);
        cases += report.cases;
      }
    }
    console.log(`clean routes: ${cases} cases, 0 findings`);
  }, 120_000);
});

/** What reached /fuzz/, as method and path. */
const got = () => received.map((r: { method: string }) => r.method);
const protectedEnv = { name: 'Production', protected: true };

describe('safety, counted on the server', () => {
  it('sends no writes unless asked', async () => {
    const report = await fuzzRequest(shop.createUser(), opts({ includeWrites: false }));
    expect(report.outcome).toBe('skipped');
    expect(report.sent).toBe(0);
    expect(received).toHaveLength(0);
  });

  it('never writes to a protected environment, whatever is allowed', async () => {
    const report = await fuzzRequest(shop.createUser(), opts({ environment: protectedEnv, includeWrites: true, allowProtected: true }));
    expect(report).toMatchObject({ outcome: 'skipped', sent: 0 });
    expect(report.message).toMatch(/never fuzzed on a protected environment/);
    expect(received).toHaveLength(0);
  });

  it('reads from a protected environment only when allowed', async () => {
    expect((await fuzzRequest(shop.listUsers(), opts({ environment: protectedEnv }))).outcome).toBe('skipped');
    expect(received).toHaveLength(0);
    expect((await fuzzRequest(shop.listUsers(), opts({ environment: protectedEnv, allowProtected: true }))).outcome).toBe('fuzzed');
    expect(received.length).toBeGreaterThan(5);
    expect(new Set(got())).toEqual(new Set(['GET']));
  });

  it('checks the method the script leaves, not the saved one', async () => {
    const t = target('flip', { url: '{{base}}/writes', preRequestScript: "pm.request.method = 'DELETE';" });
    expect(await fuzzRequest(t, opts({ includeWrites: false }))).toMatchObject({ outcome: 'skipped', sent: 0 });
    expect(await fuzzRequest(t, opts({ environment: protectedEnv, allowProtected: true }))).toMatchObject({ outcome: 'skipped', sent: 0 });
    expect(hits).toHaveLength(0);
  });

  it('checks every send, so a script that changes its mind is stopped', async () => {
    const g = globalThis as { __n?: number };
    g.__n = 0;
    const t = target('later', { url: '{{base}}/writes?a=1&b=2', preRequestScript: "if (++globalThis.__n > 3) pm.request.method = 'DELETE';" });
    const report = await fuzzRequest(t, opts({ includeWrites: false, concurrency: 1 }));
    expect(report.outcome).toBe('stopped');
    expect(hits.map((h) => h.method)).toEqual(['GET', 'GET', 'GET']);
  });

  it('stays on the saved request\'s origin, scripts and redirects included', async () => {
    const elsewhere = `http://127.0.0.1:${(other.address() as AddressInfo).port}`;
    const g = globalThis as { __n?: number };
    g.__n = 0;
    const script = await fuzzRequest(target('moves', { url: '{{base}}/writes?a=1', preRequestScript: `if (++globalThis.__n > 1) pm.request.url = '${elsewhere}/stolen?a=1';` }), opts({ concurrency: 1 }));
    expect(script.outcome).toBe('stopped');
    expect(script.message).toMatch(/would go to/);
    const redirect = await fuzzRequest(target('away', { url: '{{base}}/away?a=1' }), opts());
    expect(redirect.outcome).toBe('stopped');
    expect(otherHits).toEqual([]);
  });

  it('applies the same rules to replay', async () => {
    const id = parseId('1:users-create:3')!;
    await fuzzRequest(shop.createUser(), opts({ includeWrites: false }), id);
    await fuzzRequest(shop.createUser(), opts({ environment: protectedEnv, allowProtected: true }), id);
    expect(received).toHaveLength(0);
  });

  it('shrinks through the same checks', async () => {
    const g = globalThis as { __armed?: boolean; __extra?: number };
    g.__armed = false;
    g.__extra = 0;
    // The script turns into a DELETE once the server has crashed, which is when shrinking starts.
    extra['/combo'] = (_b, q, s) => {
      const p = new URL(q.url!, 'http://x').searchParams;
      const crash = p.get('a') === '' && p.get('b') === '';
      if (crash) g.__armed = true;
      s.writeHead(crash ? 500 : 200).end('{}');
    };
    const t = target('combo', { url: '{{base}}/combo?a=1&b=2', preRequestScript: "if (globalThis.__armed) pm.request.method = 'DELETE';" });
    const report = await fuzzRequest(t, opts({ includeWrites: false, concurrency: 1 }));
    expect(g.__armed).toBe(true);
    expect(report.outcome).toBe('stopped');
    expect(new Set(hits.map((h) => h.method))).toEqual(new Set(['GET']));
  });
});

describe('starting from the saved request', () => {
  it('stops when it doesn\'t pass, and sends nothing else', async () => {
    const report = await fuzzRequest(target('item', { url: '{{base}}/fuzz/clean/items/1', auth: { type: 'bearer', token: 'old' } }), opts());
    expect(report).toMatchObject({ outcome: 'stopped', sent: 1, cases: 0 });
    expect(report.message).toMatch(/The saved request doesn't pass, so nothing else was sent\. Responded 401/);
    expect(received).toHaveLength(1);
    expect(passed([report])).toBe(false);
  });
  it('skips a request that is meant to fail', async () => {
    const report = await fuzzRequest(target('no', { url: '{{base}}/fuzz/clean/items/1', testScript: "pm.test('refused', () => pm.response.to.have.status(401));" }), opts());
    expect(report.outcome).toBe('skipped');
    expect(received).toHaveLength(1);
    expect(passed([report])).toBe(true);
  });
  it('says when an unknown host is the problem', async () => {
    const report = await fuzzRequest(target('gone', { url: 'http://127.0.0.1:1/x?a=1' }), opts());
    expect(report).toMatchObject({ outcome: 'stopped', cases: 0 });
    expect(report.message).toMatch(/ECONNREFUSED|bad port/i);
  });
});

describe('repeating a run', () => {
  const wire = () => received.map((r: { method: string; url: string; body: string }) => `${r.method} ${r.url} ${r.body}`);
  it('sends the same requests whatever the concurrency', async () => {
    await fuzzRequest(clean.createItem(), opts({ seed: 9, concurrency: 1 }));
    const one = wire();
    received.length = 0;
    await fuzzRequest(clean.createItem(), opts({ seed: 9, concurrency: 16 }));
    expect(wire().sort()).toEqual(one.sort());
    expect(one.length).toBeGreaterThan(90);
  });

  it('replays a shrunk case from its id alone', async () => {
    const report = await fuzzRequest(shop.orders(), opts({ seed: 3 }));
    const crash = report.findings.find((f) => f.type === 'server-error')!;
    expect(crash.changes).toHaveLength(2);
    received.length = 0;
    const again = await fuzzRequest(shop.orders(), opts({ seed: parseId(crash.id)!.seed }), parseId(crash.id)!);
    // The saved request, then the case.
    expect(received).toHaveLength(2);
    expect(received[1].body).toBe(crash.request.body);
    expect(again.findings.map((f) => [f.type, f.id])).toEqual([['server-error', crash.id]]);
  });

  it('says so when an id no longer fits', async () => {
    const report = await fuzzRequest(shop.listUsers(), opts(), parseId('1:users-list:99999')!);
    expect(report.outcome).toBe('stopped');
    expect(report.message).toMatch(/doesn't match a case any more/);
  });
});

describe('works without auth', () => {
  const secured = (security: unknown, root?: unknown, schemes: Record<string, unknown> = { key: { type: 'apiKey', in: 'query', name: 'k' }, head: { type: 'apiKey', in: 'header', name: 'X-Pass' }, bearer: { type: 'http', scheme: 'bearer' }, tls: { type: 'mutualTLS' } }) => ({
    openapi: '3.1.0',
    ...(root ? { security: root } : {}),
    paths: { '/open': { get: { ...(security ? { security } : {}), parameters: [{ name: 'page', in: 'query', schema: { type: 'integer' } }], responses: { default: { description: 'any' } } } } },
    components: { securitySchemes: schemes },
  });
  const check = async (spec: Record<string, unknown>, patch: Partial<ApiRequest> = {}) => {
    const seen: { url?: string; headers: Record<string, unknown> }[] = [];
    extra['/open'] = (_b, q, s) => {
      seen.push({ url: q.url, headers: q.headers });
      s.writeHead(200).end('{}');
    };
    const report = await fuzzRequest(target('open', { url: '{{base}}/open?page=1', auth: bearer, ...patch }, [spec]), opts({ maxCases: 1, concurrency: 1 }));
    return { report, claimed: report.findings.some((f) => f.type === 'no-auth'), last: seen.at(-1)! };
  };

  it('uses the operation\'s security over the root one, and knows what public means', async () => {
    expect((await check(secured([{ bearer: [] }]))).claimed).toBe(true);
    expect((await check(secured(undefined, [{ bearer: [] }]))).claimed).toBe(true);
    expect((await check(secured([], [{ bearer: [] }]))).claimed).toBe(false);
    expect((await check(secured([{}, { bearer: [] }]))).claimed).toBe(false);
    expect((await check(secured(undefined))).claimed).toBe(false);
  });

  it('removes keys in the query and headers typed by hand', async () => {
    const { claimed, last } = await check(secured([{ key: [], head: [] }]), {
      url: '{{base}}/open?page=1&k=abc',
      auth: { type: 'none' },
      headers: [{ id: 1, key: 'X-Pass', value: 'p', enabled: true }, { id: 2, key: 'authorization', value: 'Basic x', enabled: true }, { id: 3, key: 'X-Session-Id', value: 's', enabled: true }, { id: 4, key: 'Accept', value: 'application/json', enabled: true }],
    });
    expect(claimed).toBe(true);
    expect(last.url).toBe('/open?page=1');
    expect(last.headers).toMatchObject({ accept: 'application/json' });
    for (const h of ['x-pass', 'authorization', 'x-session-id']) expect(last.headers).not.toHaveProperty(h);
  });

  it('claims nothing when it can\'t tell which header is the credential', async () => {
    const odd = await check(secured([{ bearer: [] }]), { auth: { type: 'none' }, headers: [{ id: 1, key: 'X-Magic', value: 'abc', enabled: true }] });
    expect(odd.claimed).toBe(false);
    expect(odd.report.notes.join()).toMatch(/isn't clear which header/);
    const tls = await check(secured([{ tls: [] }]));
    expect(tls.claimed).toBe(false);
    expect(tls.report.notes.join()).toMatch(/can't be read here/);
  });

  it('doesn\'t count a redirect to a sign-in page', async () => {
    extra['/signin'] = (_b, _q, s) => s.writeHead(200).end('sign in');
    const spec = secured([{ bearer: [] }]);
    extra['/open'] = (_b, q, s) => (q.headers.authorization ? s.writeHead(200).end('{}') : s.writeHead(302, { location: '/signin' }).end());
    const report = await fuzzRequest(target('open', { url: '{{base}}/open?page=1', auth: bearer }, [spec]), opts({ maxCases: 1 }));
    expect(report.findings).toEqual([]);
  });
});

describe('judging', () => {
  it('in a browser, calls a hidden failure blocked and never a crash', async () => {
    const report = await fuzzRequest(shop.listUsers(), {
      ...opts({ hidesFailures: true }),
      call: async (final): Promise<ApiResponse> => {
        const value = new URL(final.url).searchParams.get('limit');
        return value === '10'
          ? { status: 200, statusText: 'OK', headers: { 'content-type': 'application/json' }, body: [], duration: 1 }
          : { status: 0, statusText: 'Network Error', headers: {}, body: { message: 'Could not reach the server, or the request was blocked by CORS.' }, duration: 1 };
      },
    });
    expect(new Set(report.findings.map((f) => f.type))).toEqual(new Set(['blocked']));
    expect(report.findings.every((f) => f.level === 'warn')).toBe(true);
  });

  it('groups cases with the same cause, and fails on warnings only with strict', async () => {
    const loose = await fuzzRequest(shop.listUsers(), opts());
    expect(passed([loose])).toBe(true);
    expect(passed([await fuzzRequest(shop.listUsers(), opts({ strict: true }))])).toBe(false);
    const users = await fuzzRequest(shop.createUser(), opts());
    const crashes = users.findings.filter((f) => f.type === 'server-error');
    expect(crashes).toHaveLength(1);
    expect(crashes[0].cases).toBeGreaterThan(1);
  });

  it('stops when the server goes away', async () => {
    const s = createServer((q, r) => {
      if (/a=text/.test(q.url!)) {
        s.closeAllConnections();
        s.close();
      } else r.writeHead(200).end('{}');
    });
    const url = await listen(s);
    const report = await fuzzRequest(target('dies', { url: `${url}/x?a=1&b=1&c=1` }), opts({ concurrency: 1 }));
    expect(report.outcome).toBe('stopped');
    expect(report.message).toMatch(/server stopped answering/);
    expect(report.cases).toBeLessThan(40);
  });

  it('can be stopped', async () => {
    const stop = new AbortController();
    const report = await fuzzRequest(shop.listUsers(), opts({ concurrency: 1, signal: stop.signal, onProgress: (p) => p.done === 3 && stop.abort() }));
    expect(report).toMatchObject({ outcome: 'stopped', cases: 3 });
    expect(received).toHaveLength(4);
  });
});
