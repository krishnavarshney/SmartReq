// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { workspaceToFiles } from '../../src/storage/fileFormat';
import { createDefaultRequest } from '../../src/utils/collection';
import type { Workspace } from '../../src/types';
import { arrivalsBy, evaluateThreshold, parseDuration, parseThreshold, percentile, summarizeLatencies, type LoadStats } from './loadtest';
import { compareShapes, compareWithBaseline } from './baseline';
import { notificationText } from './notify';
import type { CaseResult } from './run';
import { main } from './main';

describe('load test math', () => {
  it('parses durations and thresholds', () => {
    expect(parseDuration('30s', 'd')).toBe(30_000);
    expect(parseDuration('2m', 'd')).toBe(120_000);
    expect(parseDuration('250ms', 'd')).toBe(250);
    expect(parseDuration('1.5', 'd')).toBe(1500);
    expect(() => parseDuration('soon', 'duration')).toThrow('--duration must be a duration');
    expect(parseThreshold('p95 < 1s')).toMatchObject({ metric: 'p95', op: '<', value: 1000, percent: false });
    expect(parseThreshold('errors<=0.5%')).toMatchObject({ metric: 'errors', op: '<=', value: 0.5, percent: true });
    expect(() => parseThreshold('p95%<3')).toThrow("isn't understood");
    expect(() => parseThreshold('p95<3%')).toThrow('% only applies');
  });

  it('schedules a linear ramp then a steady rate', () => {
    expect(arrivalsBy(0, 100, 2000)).toBe(0);
    expect(arrivalsBy(1000, 100, 2000)).toBe(25); // half the ramp: a quarter of the ramp's area
    expect(arrivalsBy(2000, 100, 2000)).toBe(100);
    expect(arrivalsBy(5000, 100, 2000)).toBe(400);
    expect(arrivalsBy(3000, 10, 0)).toBe(30);
  });

  it('computes nearest-rank percentiles and evaluates thresholds', () => {
    const d = Array.from({ length: 100 }, (_, i) => i + 1);
    expect(percentile(d, 50)).toBe(50);
    expect(percentile(d, 95)).toBe(95);
    expect(percentile(d, 99)).toBe(99);
    expect(percentile([], 95)).toBe(0);
    const latency = summarizeLatencies([5, 1, 3]);
    expect(latency).toMatchObject({ min: 1, max: 5, avg: 3, p50: 3 });
    const stats = { requests: 200, errors: 3, dropped: 0, rps: 40, latency } as LoadStats;
    expect(evaluateThreshold(parseThreshold('errors<1%'), stats)).toEqual({ passed: false, actual: '1.50%' });
    expect(evaluateThreshold(parseThreshold('errors<5'), stats)).toEqual({ passed: true, actual: '3' });
    expect(evaluateThreshold(parseThreshold('rps>=40'), stats).passed).toBe(true);
    expect(evaluateThreshold(parseThreshold('max<5'), stats)).toEqual({ passed: false, actual: '5ms' });
  });
});

describe('baseline comparison', () => {
  it('finds breaking and additive shape changes', () => {
    const before = { id: 1, name: 'a', address: { city: 'x', zip: '1' }, tags: ['a'], score: 1, nick: null };
    const after = { id: '1', name: 'a', tags: [1], score: 1.5, nick: 'n', email: 'e' };
    const { breaking, added } = compareShapes(before, after);
    expect(breaking).toEqual(['$.id changed type: number → string', '$.address was removed', '$.tags[] changed type: string → number']);
    expect(added).toEqual(['$.email is new']);
  });

  const c = (p: Partial<CaseResult>): CaseResult => ({
    suite: 'S',
    name: 'R',
    method: 'GET',
    url: 'u',
    status: 200,
    statusText: 'OK',
    durationMs: 100,
    outcome: 'passed',
    tests: [],
    warnings: [],
    ...p,
  });

  it('flags regressions, keeps improvements and latency as notes unless asked', () => {
    const baseline = [
      c({ name: 'stable', response: { body: { a: 1 } } as CaseResult['response'] }),
      c({ name: 'broken', tests: [{ name: 't', passed: true }] }),
      c({ name: 'status', status: 200 }),
      c({ name: 'fixed', outcome: 'failed' }),
      c({ name: 'slow', durationMs: 100 }),
      c({ name: 'gone' }),
    ];
    const now = [
      c({ name: 'stable', response: { body: '{"a":"1"}' } as CaseResult['response'] }),
      c({ name: 'broken', outcome: 'failed', message: '1 of 1 tests failed', tests: [{ name: 't', passed: false, error: 'boom' }] }),
      c({ name: 'status', status: 500, outcome: 'failed' }),
      c({ name: 'fixed' }),
      c({ name: 'slow', durationMs: 400 }),
      c({ name: 'new' }),
    ];
    const report = compareWithBaseline(baseline, now);
    const by = Object.fromEntries(report.cases.map((x) => [x.label.split(' / ')[1], x]));
    expect(by.stable.regressions).toEqual(['$.a changed type: number → string']);
    expect(by.broken.regressions).toEqual(['passed before, failed now (1 of 1 tests failed)', 'test "t" now fails: boom']);
    expect(by.status.regressions).toContain('status 200 → 500');
    expect(by.fixed).toMatchObject({ regressions: [], notes: ['fixed: failed before, passes now'] });
    expect(by.slow).toMatchObject({ regressions: [], notes: ['slower: 100ms → 400ms'] });
    expect(report.added).toEqual(['S / new']);
    expect(report.missing).toEqual(['S / gone']);
    expect(compareWithBaseline(baseline, now, { slowerBy: 0.5 }).cases.find((x) => x.label === 'S / slow')?.regressions).toEqual(['slower: 100ms → 400ms (+300%)']);
  });

  it('matches data rows across runs regardless of row numbering', () => {
    const report = compareWithBaseline([c({ suite: 'S [row 1]', data: { id: '1' } })], [c({ suite: 'S [row 3]', data: { id: '1' }, outcome: 'failed' })]);
    expect(report.compared).toBe(1);
    expect(report.cases[0].regressions[0]).toMatch(/^passed before, failed now/);
  });
});

describe('notifications', () => {
  it('formats a short chat message', () => {
    const text = notificationText({ ok: false, title: 'Run failed', lines: Array.from({ length: 17 }, (_, i) => `r${i}`), summary: {}, url: 'https://ci/run/1' });
    expect(text.split('\n')[0]).toBe('❌ Run failed');
    expect(text).toContain('• …and 2 more');
    expect(text.endsWith('https://ci/run/1')).toBe(true);
  });
});

describe('CLI: baseline, load and notify end to end', () => {
  let server: Server;
  let base = '';
  let dir = '';
  let shape: Record<string, unknown> = { id: 1, name: 'a' };
  const webhooks: unknown[] = [];

  beforeAll(async () => {
    server = createServer((req, res) => {
      if (req.url === '/hook') {
        let body = '';
        req.on('data', (d) => (body += d));
        req.on('end', () => {
          webhooks.push(JSON.parse(body));
          res.end('ok');
        });
        return;
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(shape));
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const addr = server.address();
    base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
    dir = await mkdtemp(join(tmpdir(), 'smartreq-extras-'));
    const ws: Workspace = {
      id: 'w',
      name: 'Extras',
      globals: [{ id: 1, key: 'base', value: base, enabled: true }],
      environments: [],
      activeEnvironmentId: null,
      flows: [],
      collections: [
        { id: 'c', type: 'collection', name: 'API', children: [{ id: 'r', type: 'request', name: 'Thing', request: { ...createDefaultRequest(), url: '{{base}}/thing' }, responses: [] }] },
      ],
    };
    for (const [p, content] of Object.entries(workspaceToFiles(ws))) {
      await mkdir(dirname(join(dir, p)), { recursive: true });
      await writeFile(join(dir, p), content);
    }
  });
  afterAll(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });

  const run = async (...argv: string[]) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await main(argv, { out: (l) => out.push(l), err: (l) => err.push(l), color: false, env: { GITHUB_SERVER_URL: 'https://github.com', GITHUB_REPOSITORY: 'o/r', GITHUB_RUN_ID: '9' } });
    return { code, out: out.join('\n'), err: err.join('\n') };
  };

  it('fails when the response shape breaks against the baseline', async () => {
    const baseline = join(dir, 'baseline.json');
    expect((await run('run', dir, '--json', baseline)).code).toBe(0);
    expect((await run('run', dir, '--baseline', baseline)).out).toContain('✓ No regressions');
    shape = { id: '1', extra: true };
    const r = await run('run', dir, '--baseline', baseline, '--junit', join(dir, 'b.xml'));
    expect(r.code).toBe(1);
    expect(r.out).toContain('$.id changed type: number → string');
    expect(r.out).toContain('$.name was removed');
    expect(await readFile(join(dir, 'b.xml'), 'utf8')).toContain('Regressed from the baseline');
    shape = { id: 1, name: 'a' };
  });

  it('posts to a webhook on failure only (by default) with a link to the CI run', async () => {
    webhooks.length = 0;
    await run('run', dir, '--notify', `${base}/hook`);
    expect(webhooks).toHaveLength(0);
    await run('run', dir, '--notify', `${base}/hook`, '--notify-on', 'always');
    expect(webhooks).toHaveLength(1);
    expect(webhooks[0]).toMatchObject({ ok: true, url: 'https://github.com/o/r/actions/runs/9' });
    expect((webhooks[0] as { text: string }).text).toMatch(/^✅ SmartReq run passed: Extras, 1\/1 passed/);
    const bad = await run('run', dir, '--notify', 'http://127.0.0.1:1/hook', '--notify-on', 'always');
    expect(bad.err).toContain('Notification not sent');
  });

  it('load tests a request and enforces thresholds', async () => {
    const r = await run('load', dir, 'API/Thing', '--rate', '50', '--duration', '1s', '-q', '-t', 'errors<1%', '-t', 'max<0', '--json', join(dir, 'load.json'));
    expect(r.out).toMatch(/Requests {2}50 done/);
    expect(r.out).toContain('✓ errors<1%');
    expect(r.code).toBe(1); // max<0 can never hold
    const json = JSON.parse(await readFile(join(dir, 'load.json'), 'utf8'));
    expect(json.stats.requests).toBe(50);
    expect(json.thresholds).toHaveLength(2);
    expect((await run('load', dir, 'API/Thing')).err).toContain('needs --rate');
    expect((await run('load', dir, 'API/Thing', '-r', '5', '--ramp', '5s', '--duration', '1s')).err).toContain('--ramp is longer');
  });
});
