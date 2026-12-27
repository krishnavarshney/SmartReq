// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { fuzzSpec, handleFuzz, received, TOKEN } from '../../../e2e/fuzz-routes.mjs';
import type { ApiRequest } from '../../types';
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
