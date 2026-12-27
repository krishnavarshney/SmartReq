// @vitest-environment node
import { createServer, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, expect, it } from 'vitest';
import { fuzzSpec, handleFuzz, received, TOKEN } from '../../e2e/fuzz-routes.mjs';
import { workspaceToFiles } from '../../src/storage/fileFormat';
import { createDefaultRequest } from '../../src/utils/collection';
import type { ApiRequest, RequestItem, Workspace } from '../../src/types';
import { main } from './main';

let server: Server;
let dir = '';
const req = (id: string, name: string, patch: Partial<ApiRequest>): RequestItem => ({ id, type: 'request', name, request: { ...createDefaultRequest(), ...patch }, responses: [] });

beforeAll(async () => {
  server = createServer((q, s) => void (handleFuzz(q, s) || s.writeHead(404).end()));
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const variables = [{ id: 1, key: 'base', value: base, enabled: true }, { id: 2, key: 'apiToken', value: TOKEN, enabled: true }];
  const ws: Workspace = {
    id: 'ws',
    name: 'Shop',
    globals: [],
    activeEnvironmentId: null,
    flows: [],
    environments: [{ id: 'l', name: 'Local', variables }, { id: 'p', name: 'Prod', protected: true, variables }],
    collections: [
      {
        id: 'c',
        type: 'collection',
        name: 'Shop',
        openapi: { spec: fuzzSpec },
        auth: { type: 'bearer', token: '{{apiToken}}' },
        children: [
          req('1', 'List users', { url: '{{base}}/fuzz/users?limit=5' }),
          req('2', 'Create user', { method: 'POST', url: '{{base}}/fuzz/users', body: { type: 'json', jsonBody: '{"name":"Ada","email":"ada@example.com","age":36}' } }),
          req('3', 'Stats', { url: '{{base}}/fuzz/stats' }),
        ],
      },
    ],
  };
  dir = await mkdtemp(join(tmpdir(), 'fuzz-'));
  for (const [path, content] of Object.entries(workspaceToFiles(ws))) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
});
afterAll(async () => {
  server.closeAllConnections();
  server.close();
  await rm(dir, { recursive: true, force: true });
});
beforeEach(() => void (received.length = 0));

const run = async (...argv: string[]) => {
  const out: string[] = [];
  const code = await main(['fuzz', dir, ...argv], { out: (l) => out.push(l), err: (l) => out.push(l), color: false, env: { FUZZ_TOKEN: TOKEN } });
  return { code, text: out.join('\n') };
};
const local = ['-e', 'Local', '--var', `apiToken=${TOKEN}`];

it('finds, prints and replays a crash', async () => {
  const { code, text } = await run('Shop/Create user', ...local, '--seed', '42', '--include-writes');
  expect(code).toBe(1);
  expect(text).toMatch(/seed 42/);
  expect(text).toMatch(/This will create junk data/);
  expect(text).toMatch(/✗ POST \/users crashes when "age" is null +500, \d+ cases?/);
  const [, id, flags] = /crashes when "age" is null.*\n +replay: --replay (\S+)( --include-writes)/.exec(text)!;
  received.length = 0;
  const again = await run(...local, '--replay', id, flags.trim());
  expect(again.code).toBe(1);
  expect(again.text).toMatch(/crashes when "age" is null/);
  expect(received).toHaveLength(2);
});

it('leaves writes out by default, and refuses when there is nothing else', async () => {
  const all = await run(...local, '--seed', '1');
  expect(all.text).toMatch(/Create user: skipped\. It changes data/);
  expect(new Set(received.map((r) => r.method))).toEqual(new Set(['GET']));
  received.length = 0;
  const one = await run('Shop/Create user', ...local);
  expect(one).toMatchObject({ code: 2 });
  expect(one.text).toMatch(/Pass --include-writes/);
  expect(received).toHaveLength(0);
});

it('keeps writes away from a protected environment, and reads too unless allowed', async () => {
  const prod = ['-e', 'Prod', '--var', `apiToken=${TOKEN}`];
  expect(await run(...prod)).toMatchObject({ code: 2, text: expect.stringMatching(/Pass --allow-protected to fuzz GET/) });
  expect(await run('Shop/Create user', ...prod, '--allow-protected', '--include-writes')).toMatchObject({ code: 2, text: expect.stringMatching(/never fuzzed there/) });
  expect(await run(...prod, '--allow-protected', '--include-writes', '--replay', '42:shop-create-user:3')).toMatchObject({ code: 2 });
  expect(received).toHaveLength(0);
  await run(...prod, '--allow-protected', '--include-writes');
  expect(received.length).toBeGreaterThan(5);
  expect(new Set(received.map((r) => r.method))).toEqual(new Set(['GET']));
});

it('writes reports without secrets', async () => {
  const [json, junit] = [join(dir, 'out/fuzz.json'), join(dir, 'out/fuzz.xml')];
  const { code } = await run(...local, '--seed', '1', '--json', json, '--junit', junit);
  expect(code).toBe(1);
  const report = JSON.parse(await readFile(json, 'utf8'));
  expect(report).toMatchObject({ command: 'fuzz', seed: 1, summary: { failures: 1, skipped: 1 } });
  expect(JSON.stringify(report)).not.toContain(TOKEN);
  expect(report.requests.flatMap((r: { findings: { type: string }[] }) => r.findings.map((f) => f.type))).toContain('no-auth');
  const xml = await readFile(junit, 'utf8');
  expect(xml).toContain('works without auth');
  expect(xml).toContain('<skipped');
  expect(xml).not.toContain(TOKEN);
});

it('explains wrong arguments', async () => {
  for (const [args, message] of [
    [['--seed', 'x'], /--seed must be a whole number/],
    [['--max-cases', '0'], /--max-cases must be/],
    [['--replay', 'nope'], /needs an id from a fuzz report/],
    [['--replay', '1:gone:2'], /No request called "gone"/],
    [['--replay', '1:shop-stats:1', '--seed', '3'], /Leave out/],
    [['--bail'], /--bail doesn't work with fuzz/],
  ] as const) {
    const r = await run(...local, ...args);
    expect(r.code).toBe(2);
    expect(r.text).toMatch(message);
  }
  expect(received).toHaveLength(0);
});
