// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { main } from './main';

let dir = '';
let ws = '';
let out = '';
const run = async (...argv: string[]) => {
  const lines: string[] = [];
  const errors: string[] = [];
  const code = await main(['docs', ...argv], { out: (l) => lines.push(l), err: (l) => errors.push(l), color: false, env: {} });
  return { code, out: lines.join('\n'), err: errors.join('\n') };
};
const read = (path: string) => readFile(join(out, path), 'utf8');

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'smartreq-docs-'));
  ws = join(dir, 'ws');
  out = join(dir, 'site');
  await cp('examples/smartreq-demo', ws, { recursive: true });
});
afterEach(() => rm(dir, { recursive: true, force: true }));

describe('smartreq docs', () => {
  it('writes a site, says what is public, and rebuilds over its own files', async () => {
    const first = await run(ws, '-o', out, '-e', 'local');
    expect(first).toMatchObject({ code: 0 });
    expect(first.out).toContain('Will be public  2 requests at http://localhost:4010');
    expect(first.err).toContain('can only be reached from your own machine');
    expect(await read('users/get-user/index.html')).toContain('<h1>Get user</h1>');
    expect((await readFile(join(out, 'assets/ibm-plex-sans.woff2'))).subarray(0, 4).toString()).toBe('wOF2');
    await writeFile(join(out, 'CNAME'), 'docs.example\n');
    const before = (await stat(join(out, 'index.html'))).mtimeMs;

    // One collection folder less: its pages go, and nothing else does.
    expect((await run(ws, 'Users/Get user', '-o', out, '-e', 'local')).code).toBe(0);
    expect(await readdir(join(out, 'users'))).toEqual(['get-user', 'get-user.md']);
    expect(await read('CNAME')).toBe('docs.example\n');
    expect(await read('assets/site.css')).toContain('@font-face');
    expect(before).toBeGreaterThan(0);
  });

  it('shows the plan and writes nothing with --dry-run', async () => {
    const r = await run(ws, '--dry-run', '-o', out);
    expect(r).toMatchObject({ code: 0 });
    expect(r.out).toContain('Nothing was written');
    await expect(stat(out)).rejects.toThrow();
  });

  it("refuses folders it didn't make, and the workspace itself", async () => {
    await mkdir(out);
    await writeFile(join(out, 'thesis.txt'), 'x');
    expect(await run(ws, '-o', out)).toMatchObject({ code: 2, err: expect.stringContaining("SmartReq didn't make") });
    expect(await readdir(out)).toEqual(['thesis.txt']);
    expect(await run(ws, '-o', ws)).toMatchObject({ code: 2, err: expect.stringContaining('holds the workspace itself') });
    expect(await run(ws, '-o', dir)).toMatchObject({ code: 2 });
    expect(await run(ws)).toMatchObject({ code: 2, err: expect.stringContaining('Add -o') });
  });

  it('does not write through a link someone put in the folder', async () => {
    expect((await run(ws, '-o', out)).code).toBe(0);
    const elsewhere = join(dir, 'elsewhere');
    await rm(join(out, 'assets'), { recursive: true });
    await mkdir(elsewhere);
    await symlink(elsewhere, join(out, 'assets'));
    expect((await run(ws, '-o', out)).code).toBe(2);
    expect(await readdir(elsewhere)).toEqual([]);
  });

  it('adds checks from a run report', async () => {
    const report = join(dir, 'run.json');
    await writeFile(report, JSON.stringify({ command: 'run', startedAt: '2026-12-26T09:00:00Z', results: [{ suite: 'Users', name: 'Get user', method: 'GET', url: 'http://localhost:9/users/1', status: 200, outcome: 'passed', tests: [] }] }));
    expect((await run(ws, '-o', out, '--results', report)).code).toBe(0);
    expect(await read('users/get-user/index.html')).toContain('Checked 26 Dec 2026');
    await writeFile(report, '{}');
    expect(await run(ws, '-o', out, '--results', report)).toMatchObject({ code: 2, err: expect.stringContaining("isn't a SmartReq report") });
  });

  it('adds a What changed page from an earlier folder or address, and refuses a plain spec', async () => {
    const old = join(dir, 'old');
    expect((await run(ws, 'Users/Get user', '-o', old)).code).toBe(0);
    const r = await run(ws, '-o', out, '--changes-from', old);
    expect(r.out).toContain('1 added, 0 changed, 0 no longer documented');
    expect(await read('changes/index.html')).toContain('Server error is reported');

    const docs = await readFile(join(old, 'docs.json'));
    const server = createServer((req, res) => (req.url === '/api/docs.json' ? res.end(docs) : res.writeHead(404).end()));
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect((await run(ws, '-o', out, '--changes-from', `${base}/api/index.html`)).out).toContain('1 added');
      expect(await run(ws, '-o', out, '--changes-from', `${base}/nope/`)).toMatchObject({ code: 2, err: expect.stringContaining('answered 404') });
    } finally {
      server.close();
    }
    const spec = join(dir, 'spec', 'docs.json');
    await mkdir(join(dir, 'spec'));
    await writeFile(spec, JSON.stringify({ openapi: '3.0.0', paths: {} }));
    expect(await run(ws, '-o', out, '--changes-from', spec)).toMatchObject({ code: 2, err: expect.stringContaining('Only those are accepted') });
    expect(await run(ws, '-o', out, '--changes-from', join(dir, 'missing'))).toMatchObject({ code: 2 });
  });
});
