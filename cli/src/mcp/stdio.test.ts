// @vitest-environment node
/** The published package's layout, talked to over stdio the way an editor does. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { execFile, spawn } from 'node:child_process';
import { createServer, type Server } from 'node:http';
import { cp, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const KEY = 'SENTINEL-stdio-key-42';
let pkg = '';
let ws = '';
let server: Server;
let base = '';
let hits: { method: string; url: string; key?: string }[] = [];

beforeAll(async () => {
  pkg = await mkdtemp(join(tmpdir(), 'smartreq-pkg-'));
  await promisify(execFile)('node', [join(root, 'scripts/build-cli.mjs')], { env: { ...process.env, SMARTREQ_BUILD_DIR: pkg } });
  ws = join(pkg, 'demo');
  await cp(join(root, 'examples/smartreq-demo'), ws, { recursive: true });
  // A script that prints, every way it can.
  const file = join(ws, 'collections/users/get-user.request.json');
  const get = JSON.parse(await readFile(file, 'utf8'));
  get.preRequestScript = "console.log('LOUD log'); console.info('LOUD info'); console.table([{ a: 1 }]); process.stdout.write('LOUD write\\n');";
  await writeFile(file, JSON.stringify(get));
  server = createServer((rq, rs) => {
    hits.push({ method: rq.method!, url: rq.url!, key: rq.headers['x-api-key'] as string });
    rs.writeHead(200, { 'content-type': 'application/json' });
    rs.end(JSON.stringify({ id: Number(rq.url!.split('/').pop()), name: 'Leanne', email: 'l@example.com', active: true, score: 1.5, tags: [], posts: [], address: { street: 'Kulas', city: 'Gwenborough', geo: { lat: '1', lng: '2' } }, sent: rq.headers }));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
}, 60_000);
afterAll(async () => {
  server.close();
  await rm(pkg, { recursive: true, force: true });
});
beforeEach(() => {
  hits = [];
});

interface Reply {
  id: number;
  result?: any;
  error?: { code: number; message: string };
}
const connect = (args: string[] = [], env: Record<string, string> = { apiKey: KEY }) => {
  const child = spawn('node', [join(pkg, 'dist/smartreq.mjs'), 'mcp', ws, '-e', 'local', '--var', `baseUrl=${base}`, '--var', 'apiKey', ...args], { env: { PATH: process.env.PATH!, ...env } });
  let out = '';
  let err = '';
  const waiting = new Map<number, (r: Reply) => void>();
  child.stderr.on('data', (d) => (err += d));
  child.stdout.on('data', (d) => {
    const before = out.lastIndexOf('\n') + 1;
    out += d;
    const lines = out.slice(before).split('\n');
    for (const line of lines.slice(0, -1)) {
      const message = JSON.parse(line) as Reply;
      waiting.get(message.id)?.(message);
    }
  });
  let id = 0;
  const write = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const exited = new Promise<number | null>((r) => child.on('exit', (code) => r(code)));
  return {
    ask: (method: string, params: object = {}) =>
      new Promise<Reply>((done, fail) => {
        const n = ++id;
        waiting.set(n, done);
        void exited.then((code) => fail(new Error(`exited with ${code}: ${err}`)));
        write({ id: n, method, params });
      }),
    tell: (method: string) => write({ method }),
    stdout: () => out,
    stderr: () => err,
    close: () => {
      child.stdin.end();
      return exited;
    },
    exited,
  };
};

const hello = async (c: ReturnType<typeof connect>) => {
  const r = await c.ask('initialize', { protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test', version: '1' } });
  c.tell('notifications/initialized');
  return r;
};
const META = { 'io.modelcontextprotocol/protocolVersion': '2026-07-28', 'io.modelcontextprotocol/clientInfo': { name: 'test', version: '1' }, 'io.modelcontextprotocol/clientCapabilities': {} };
const TOOLS = ['list_requests', 'describe_request', 'send_request', 'run_tests', 'run_flow'];

describe('smartreq mcp over stdio', () => {
  it('answers the initialize handshake, and exits when the editor closes', async () => {
    const c = connect();
    const r = await hello(c);
    expect(r.result).toMatchObject({ protocolVersion: '2025-11-25', serverInfo: { name: 'smartreq' }, instructions: expect.stringMatching(/Read-only/) });
    const tools = (await c.ask('tools/list')).result.tools;
    expect(tools.map((t: { name: string }) => t.name)).toEqual(TOOLS);
    expect(tools.every((t: { annotations: { readOnlyHint: boolean } }) => t.annotations.readOnlyHint)).toBe(true);
    const sent = await c.ask('tools/call', { name: 'send_request', arguments: { id: 'get-user', variables: { userId: 2 } } });
    expect(sent.result.isError).toBeFalsy();
    expect(JSON.parse(sent.result.content[0].text)).toMatchObject({ outcome: 'passed', status: 200, body: { id: 2 } });
    expect(hits).toEqual([{ method: 'GET', url: '/users/2', key: KEY }]);
    expect(await c.close()).toBe(0);
    expect(c.stdout() + c.stderr()).not.toContain(KEY);
  });

  it('answers server/discover and per-request metadata', async () => {
    const c = connect(['--allow-writes']);
    const d = await c.ask('server/discover', { _meta: META });
    expect(d.result.supportedVersions).toContain('2026-07-28');
    const tools = (await c.ask('tools/list', { _meta: META })).result.tools;
    expect(tools.map((t: { name: string }) => t.name)).toEqual(TOOLS);
    expect(tools.find((t: { name: string }) => t.name === 'send_request').annotations).toMatchObject({ readOnlyHint: false, destructiveHint: true });
    const sent = await c.ask('tools/call', { name: 'send_request', arguments: { id: 'get-user' }, _meta: META });
    expect(JSON.parse(sent.result.content[0].text).outcome).toBe('passed');
    expect(await c.close()).toBe(0);
  });

  it('keeps stdout for the protocol when scripts print', async () => {
    const c = connect();
    await hello(c);
    await c.ask('tools/call', { name: 'send_request', arguments: { id: 'get-user' } });
    await c.close();
    for (const line of c.stdout().trim().split('\n')) expect(JSON.parse(line).jsonrpc).toBe('2.0');
    expect(c.stdout()).not.toContain('LOUD');
    for (const what of ['LOUD log', 'LOUD info', 'LOUD write']) expect(c.stderr()).toContain(what);
  });

  it('refuses arguments that do not match the schema, without sending', async () => {
    const c = connect();
    await hello(c);
    for (const args of [{}, { id: 'get-user', url: 'http://evil.example' }, { id: 'get-user', variables: { userId: { a: 1 } } }]) {
      const r = await c.ask('tools/call', { name: 'send_request', arguments: args });
      expect(r.error ?? r.result.isError).toBeTruthy();
    }
    const host = await c.ask('tools/call', { name: 'send_request', arguments: { id: 'get-user', variables: { baseUrl: 'http://evil.example' } } });
    expect(host.result).toMatchObject({ isError: true });
    expect(hits).toEqual([]);
    await c.close();
  });

  it('starts without its secret, and says so', async () => {
    for (const env of [{}, { apiKey: '${apiKey}' }] as Record<string, string>[]) {
      const c = connect([], env);
      await hello(c);
      const r = await c.ask('tools/call', { name: 'describe_request', arguments: { id: 'get-user' } });
      expect(JSON.parse(r.result.content[0].text).missing_values).toMatch(/apiKey has no value/);
      expect(c.stderr()).toMatch(env.apiKey ? /didn't fill it in/ : /isn't set in the environment/);
      await c.close();
    }
    // A secret saved next to the workspace is used when the shell doesn't have one.
    const file = join(ws, 'environments/local.secret.json');
    await writeFile(file, JSON.stringify({ variables: [{ key: 'apiKey', value: KEY }] }));
    const c = connect([], {});
    await hello(c);
    const r = await c.ask('tools/call', { name: 'send_request', arguments: { id: 'get-user' } });
    expect(hits[0].key).toBe(KEY);
    expect(r.result.content[0].text).not.toContain(KEY);
    await c.close();
    await rm(file);
  });

  it('explains a bad command line and exits with 2', async () => {
    for (const [args, why] of [
      [['Nope'], /No collection named "Nope"/],
      [['--rate-limit', '0'], /--rate-limit must be/],
      [['--allow-write', 'Users/Nope'], /not found/],
    ] as const) {
      const c = connect([...args]);
      expect(await c.exited).toBe(2);
      expect(c.stderr()).toMatch(why);
      expect(c.stdout()).toBe('');
    }
  });

  it('keeps the SDK out of the main bundle, and lists its licences', async () => {
    const main = await readFile(join(pkg, 'dist/smartreq.mjs'), 'utf8');
    expect(main).not.toContain('server/discover');
    expect((await stat(join(pkg, 'dist/mcp.mjs'))).size).toBeGreaterThan(500_000);
    const notices = await readFile(join(pkg, 'THIRD_PARTY_NOTICES.md'), 'utf8');
    for (const name of ['@modelcontextprotocol/server@', 'zod@', 'ajv (inside', 'papaparse@']) expect(notices).toContain(`## ${name}`);
  });
});
