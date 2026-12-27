// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { planLoad, workspaceToFiles } from '../../src/storage/fileFormat';
import { createDefaultRequest } from '../../src/utils/collection';
import type { ApiRequest, RequestItem, Workspace } from '../../src/types';
import { readWorkspaceDir } from './load';
import { main } from './main';

type Answer = { status?: number; type?: string; body: unknown };
type Handler = (url: string, headers: Record<string, unknown>, base: string) => Answer;

const hits: { server: string; method: string; url: string; key?: unknown }[] = [];
/** What each server answers. Tests replace it. */
const answers: Record<string, Handler> = {};
const servers: Server[] = [];
const base: Record<string, string> = {};
let root = '';
let n = 0;

const start = async (name: string) => {
  const server = createServer((rq, rs) => {
    hits.push({ server: name, method: rq.method!, url: rq.url!, key: rq.headers['x-api-key'] });
    const a = answers[name](rq.url!, rq.headers, base[name]);
    rs.writeHead(a.status ?? 200, { 'content-type': a.type ?? 'application/json' });
    rs.end(typeof a.body === 'string' ? a.body : JSON.stringify(a.body));
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  base[name] = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  servers.push(server);
};

const req = (id: string, name: string, patch: Partial<ApiRequest>): RequestItem => ({ id, type: 'request', name, request: { ...createDefaultRequest(), ...patch }, responses: [] });
const workspace = (): Workspace => ({
  id: 'ws',
  name: 'Shop',
  globals: [],
  activeEnvironmentId: null,
  flows: [],
  environments: ['Staging', 'Production'].map((name, i) => ({
    id: `e${i}`,
    name,
    protected: i === 1,
    variables: [
      { id: 1, key: 'baseUrl', value: base[name], enabled: true },
      { id: 2, key: 'apiKey', value: '', enabled: true },
    ],
  })),
  collections: [
    {
      id: 'c',
      type: 'collection',
      name: 'Shop',
      children: [
        req('user', 'Get user', { url: '{{baseUrl}}/users/1', headers: [{ id: 1, key: 'X-Api-Key', value: '{{apiKey}}', enabled: true }] }),
        req('create', 'Create user', { url: '{{baseUrl}}/users', method: 'POST' }),
        req('sneaky', 'Sneaky', { url: '{{baseUrl}}/sneaky', preRequestScript: "pm.request.method = 'POST';" }),
        req('broken', 'Broken', { url: '{{baseUrl}}/broken' }),
      ],
    },
  ],
});

/** A fresh copy of the workspace on disk. */
const folder = async (edit: (ws: Workspace) => void = () => {}) => {
  const ws = workspace();
  edit(ws);
  const dir = join(root, String(n++));
  await writeFiles(dir, workspaceToFiles(ws));
  return dir;
};
const writeFiles = async (dir: string, files: Record<string, string>) => {
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
};

const run = async (...argv: string[]) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { out: (l) => out.push(l), err: (l) => err.push(l), color: false, env: { PROD_KEY: 'production-key-2' } });
  return { code, out: out.join('\n'), err: err.join('\n') };
};

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'smartreq-compare-'));
  await start('Staging');
  await start('Production');
});
beforeEach(() => {
  hits.length = 0;
  for (const name of Object.keys(base)) answers[name] = (url, _h, b) => (url === '/broken' ? { status: 500, body: { error: 'boom' } } : { body: { id: 1, self: `${b}/users/1`, items: [{ price: 100 }] } });
});
afterAll(async () => {
  servers.forEach((s) => s.close());
  await rm(root, { recursive: true, force: true });
});

const compare = (dir: string, ...rest: string[]) => run('compare', dir, ...rest, '-e', 'staging', '--with', 'production');

describe('smartreq compare', () => {
  it('finds exactly the one difference between two servers', async () => {
    const dir = await folder();
    expect(await compare(dir, 'Shop/Get user', '--values')).toMatchObject({ code: 0 });
    answers.Production = (_u, _h, b) => ({ body: { id: '1', self: `${b}/users/1`, items: [{ price: 0 }], extra: true } });
    const shape = await compare(dir, 'Shop/Get user');
    expect(shape.code).toBe(1);
    expect(shape.out).toContain('$.id changed type: number → string');
    expect(shape.out).toContain('· $.extra is new');
    expect(shape.out).not.toContain('price');
    expect(shape.out).not.toContain('self');
    const values = await compare(dir, 'Shop/Get user', '--values', '--ignore', '$.id', '--ignore', 'extra');
    expect(values.out.match(/\$\.\S+/g)).toEqual(['$.items[0].price']);
    expect((await compare(dir, 'Shop/Get user', '--values', '--ignore', '$.id', '--ignore', '$.items[*].price')).code).toBe(0);
  });

  it('never sends anything but GET, HEAD and OPTIONS, even when a script changes the method', async () => {
    const r = await compare(await folder(), '--allow-protected');
    expect(r.out).toMatch(/- Create user POST could change data/);
    expect(r.out).toMatch(/- Sneaky Its pre-request script changes the method to POST/);
    expect(r.out).toMatch(/2 the same, 2 skipped of 4/);
    expect(new Set(hits.map((h) => h.method))).toEqual(new Set(['GET']));
    expect(hits.some((h) => /sneaky/.test(h.url))).toBe(false);
    const none = await compare(await folder(), 'Shop/Create user');
    expect(none.code).toBe(2);
    expect(none.err).toContain('Nothing to compare');
  });

  it('sends each side its own variables, and hides both secrets everywhere', async () => {
    const dir = await folder();
    for (const name of Object.keys(base)) answers[name] = (_u, h) => ({ body: { seen: `your key is ${String(h['x-api-key'])}`, plain: name } });
    const json = join(dir, 'out/report.json');
    const junit = join(dir, 'out/report.xml');
    const r = await compare(dir, 'Shop/Get user', '--values', '--var', 'apiKey=staging-key-1', '--with-var', 'apiKey=production-key-2', '--json', json, '--junit', junit);
    expect(hits.map((h) => h.key)).toEqual(['staging-key-1', 'production-key-2']);
    const files = (await readFile(json, 'utf8')) + (await readFile(junit, 'utf8'));
    expect(r.out + r.err + files).not.toMatch(/key-1|key-2/);
    expect(r.out.match(/\$\.\S+/g)).toEqual(['$.plain']);
    expect(JSON.parse(await readFile(json, 'utf8')).results[0].changes).toEqual([{ path: '$.plain', kind: 'value', before: 'Staging', after: 'Production' }]);
    expect(files).toContain('Same as Production');
    hits.length = 0;
    await compare(dir, 'Shop/Get user', '--with-var', 'apiKey=x');
    expect(hits.map((h) => h.key)).toEqual(['', 'x']);
  });

  it('reads --with-var from the shell, and pairs list items with --match-by', async () => {
    const dir = await folder();
    const items = [{ id: 1, n: 'a' }, { id: 2, n: 'b' }];
    answers.Staging = () => ({ body: { items } });
    answers.Production = () => ({ body: { items: [...items].reverse() } });
    expect((await compare(dir, 'Shop/Get user', '--values', '--with-var', 'apiKey=x')).code).toBe(1);
    const env = await run('compare', dir, 'Shop/Get user', '--values', '--match-by', '$.items=id', '--with-var', 'PROD_KEY', '-e', 'staging', '--with', 'production');
    expect(env.code).toBe(0);
  });

  it('reports a side that does not answer as an error', async () => {
    const dir = await folder((ws) => (ws.environments[1].variables[0].value = 'http://127.0.0.1:1'));
    const r = await compare(dir, 'Shop/Get user');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/Production didn't answer/);
  });

  it('explains wrong arguments', async () => {
    const dir = await folder();
    expect(await run('compare', dir, '-e', 'staging')).toMatchObject({ code: 2 });
    expect((await run('compare', dir, '-e', 'staging', '--with', 'staging')).err).toMatch(/can't be compared with itself/);
    expect((await compare(dir, '--ignore', '$..x')).err).toMatch(/isn't a path/);
    expect((await compare(dir, '--match-by', '$.items=id')).err).toMatch(/needs --values/);
    expect((await compare(dir, '--data', 'x.csv')).code).toBe(2);
  });
});

const snapshotFiles = async (dir: string) => readdir(join(dir, 'snapshots'), { recursive: true }).then((l) => l.filter((f) => f.endsWith('.json')), () => [] as string[]);

describe('smartreq run with snapshots', () => {
  const only = ['Shop/Get user'];

  it('saves, passes 20 runs in a row, then fails naming the field that changed type', async () => {
    const dir = await folder();
    const saved = await run('run', dir, ...only, '-e', 'staging', '--update-snapshots');
    expect(saved).toMatchObject({ code: 0 });
    expect(saved.out).toContain('Snapshots 1 saved (snapshots/staging)');
    for (let i = 0; i < 20; i++) expect((await run('run', dir, ...only, '-e', 'staging', '--snapshots', '--require-snapshots', '-q')).code).toBe(0);
    answers.Staging = () => ({ body: { id: '1', self: 'x', items: [] } });
    const junit = join(dir, 'out.xml');
    const r = await run('run', dir, ...only, '-e', 'staging', '--snapshots', '--junit', junit);
    expect(r.code).toBe(1);
    expect(r.out).toContain('✗ Matches the snapshot: $.id changed type: number → string');
    expect(r.out).toContain('$.items is an empty list now');
    expect(await readFile(junit, 'utf8')).toContain('failures="1"');
  });

  it('writes exactly what the app would write', async () => {
    const dir = await folder();
    await run('run', dir, ...only, '-e', 'staging', '--update-snapshots');
    await run('run', dir, ...only, '--var', `baseUrl=${base.Staging}`, '--update-snapshots');
    expect((await snapshotFiles(dir)).map((f) => dirname(f)).sort()).toEqual(['_no-environment', 'staging']);
    expect(planLoad(await readWorkspaceDir(dir))).toMatchObject({ write: [], remove: [], kept: [], warnings: [] });
  });

  it('passes a request without a snapshot unless they are required, and never writes', async () => {
    const dir = await folder();
    const r = await run('run', dir, ...only, '-e', 'staging', '--snapshots');
    expect(r.code).toBe(0);
    expect(r.out).toContain('No snapshot yet');
    const required = await run('run', dir, ...only, '-e', 'staging', '--snapshots', '--require-snapshots');
    expect(required.code).toBe(1);
    expect(required.out).toContain('there is no snapshot yet');
    expect(await snapshotFiles(dir)).toEqual([]);
  });

  it('never records a failing request, or replaces a good snapshot with one', async () => {
    const dir = await folder();
    const r = await run('run', dir, ...only, 'Shop/Broken', '-e', 'staging', '--update-snapshots');
    expect(r.code).toBe(1);
    expect(r.out).toContain('1 saved, 1 request failed');
    const [file] = await snapshotFiles(dir);
    const before = await readFile(join(dir, 'snapshots', file), 'utf8');
    answers.Staging = () => ({ status: 500, body: { error: 'boom' } });
    await run('run', dir, ...only, '-e', 'staging', '--update-snapshots');
    expect(await snapshotFiles(dir)).toEqual([file]);
    expect(await readFile(join(dir, 'snapshots', file), 'utf8')).toBe(before);
  });

  it('updates a changed snapshot, keeping its rules, and never saves a secret', async () => {
    const dir = await folder();
    answers.Staging = (_u, h) => ({ body: { id: 1, at: 'now', echo: `key ${String(h['x-api-key'])}`, token: 'tok-abcdef' } });
    const args = ['run', dir, ...only, '-e', 'staging', '--var', 'apiKey=staging-key-1'];
    await run(...args, '--update-snapshots');
    const path = join(dir, 'snapshots', (await snapshotFiles(dir))[0]);
    await writeFile(path, (await readFile(path, 'utf8')).replace('"mode": "shape"', '"mode": "values"').replace('"ignore": []', '"ignore": ["$.at"]'));
    const r = await run(...args, '--update-snapshots', '--no-redact');
    expect(r.out).toContain('1 updated');
    const text = await readFile(path, 'utf8');
    expect(JSON.parse(text)).toMatchObject({ mode: 'values', ignore: ['$.at'], body: { id: 1, echo: 'key [redacted]', token: '[redacted]' } });
    expect(text).not.toMatch(/staging-key-1|tok-abcdef/);
    expect((await run(...args, '--snapshots')).code).toBe(0);
    expect((await run(...args, '--update-snapshots')).out).toContain('1 unchanged');
  });

  it('fails on a snapshot it cannot read, and leaves the file alone', async () => {
    const dir = await folder();
    await run('run', dir, ...only, '-e', 'staging', '--update-snapshots');
    const path = join(dir, 'snapshots', (await snapshotFiles(dir))[0]);
    const conflicted = `<<<<<<< HEAD\n${await readFile(path, 'utf8')}`;
    await writeFile(path, conflicted);
    for (const flag of ['--snapshots', '--update-snapshots']) {
      const r = await run('run', dir, ...only, '-e', 'staging', flag);
      expect(r.code).toBe(1);
      expect(r.out).toMatch(/can't be read\. Fix or delete it/);
      expect(await readFile(path, 'utf8')).toBe(conflicted);
    }
  });

  it('explains flags that do not go together', async () => {
    const dir = await folder();
    for (const args of [['run', dir, '--require-snapshots'], ['run', dir, '--snapshots', '--update-snapshots'], ['run', dir, '--snapshots', '-d', 'x.csv'], ['bulk', dir, 'Shop', '--snapshots']]) expect((await run(...args)).code).toBe(2);
  });
});
