// @vitest-environment node
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { workspaceToFiles } from '../../src/storage/fileFormat';
import { createDefaultRequest } from '../../src/utils/collection';
import type { ApiRequest, RequestItem, Workspace } from '../../src/types';
import { main } from './main';

let server: Server;
let base = '';
let dir = '';
const hits: { method: string; url: string; auth?: string }[] = [];

const req = (id: string, name: string, patch: Partial<ApiRequest>): RequestItem => ({
  id,
  type: 'request',
  name,
  request: { ...createDefaultRequest(), ...patch },
  responses: [],
});

const workspace = (): Workspace => ({
  id: 'ws',
  name: 'CLI test',
  globals: [{ id: 1, key: 'base', value: 'http://will-be-replaced', enabled: true }],
  activeEnvironmentId: null,
  environments: [
    {
      id: 'env-local',
      name: 'Local',
      variables: [
        { id: 2, key: 'base', value: base, enabled: true },
        { id: 3, key: 'apiToken', value: 's3cret', enabled: true },
      ],
    },
  ],
  collections: [
    {
      id: 'c1',
      type: 'collection',
      name: 'Users',
      children: [
        req('r1', 'Login', {
          method: 'POST',
          url: '{{base}}/login',
          testScript: "pm.test('has token', () => pm.expect(pm.response.json().token).to.be.ok); pm.environment.set('session', pm.response.json().token);",
        }),
        {
          id: 'f1',
          type: 'folder',
          name: 'Admin',
          children: [
            req('r2', 'Get user', {
              url: '{{base}}/users/{{id}}',
              auth: { type: 'bearer', token: '{{session}}' },
              testScript: "pm.test('status 200', () => pm.response.to.have.status(200));",
            }),
            req('r3', 'Missing', { url: '{{base}}/nope' }),
            req('r4', 'Expect 404', { url: '{{base}}/nope', testScript: "pm.test('is 404', () => pm.response.to.have.status(404));" }),
          ],
        },
      ],
    },
  ],
  flows: [
    {
      id: 'fl1',
      name: 'Login then fetch',
      nodes: [
        { id: 'n1', requestId: 'r1', name: 'Login', extractions: [{ id: 'x', name: 'tok', source: 'BODY_JSON', path: 'token' }] },
        { id: 'n2', requestId: '', name: 'Me', extractions: [], request: { ...createDefaultRequest(), url: '{{base}}/me', auth: { type: 'bearer', token: '{{tok}}' } } },
      ],
    },
  ],
});

const run = async (...argv: string[]) => {
  const out: string[] = [];
  const err: string[] = [];
  const code = await main(argv, { out: (l) => out.push(l), err: (l) => err.push(l), color: false, env: { MY_TOKEN: 'from-shell' } });
  return { code, out: out.join('\n'), err: err.join('\n') };
};

beforeAll(async () => {
  server = createServer((rq, rs) => {
    hits.push({ method: rq.method!, url: rq.url!, auth: rq.headers.authorization });
    const send = (status: number, body: unknown) => {
      rs.writeHead(status, { 'content-type': 'application/json' });
      rs.end(JSON.stringify(body));
    };
    if (rq.url === '/login') return send(200, { token: 'tok-123' });
    if (rq.url === '/me') return send(rq.headers.authorization === 'Bearer tok-123' ? 200 : 401, {});
    const m = rq.url!.match(/^\/users\/(\w+)$/);
    if (m) return send(m[1] === 'bad' ? 500 : 200, { id: m[1] });
    send(404, { error: 'not found' });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;

  dir = await mkdtemp(join(tmpdir(), 'smartreq-cli-'));
  const files = workspaceToFiles(workspace());
  for (const [path, content] of Object.entries(files)) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
});

afterAll(async () => {
  server.close();
  await rm(dir, { recursive: true, force: true });
});

describe('smartreq CLI', () => {
  it('runs a folder: chains test-script variables, applies auth, and judges with tests', async () => {
    hits.length = 0;
    const r = await run('run', dir, 'users/admin/get user', 'Users/Login', '--env', 'local', '--var', 'id=42');
    expect(r.out).toContain('✓ Admin / Get user GET 200');
    // Selectors run in the order given; Login's token isn't set yet when Get user runs.
    expect(hits[0]).toMatchObject({ url: '/users/42', auth: 'Bearer {{session}}' });

    hits.length = 0;
    const all = await run('run', dir, '--env', 'Local', '--var', 'id=7', '--junit', join(dir, 'out/junit.xml'));
    expect(hits.find((h) => h.url === '/users/7')?.auth).toBe('Bearer tok-123');
    expect(all.out).toContain('✗ Admin / Missing GET 404');
    expect(all.out).toContain('✓ Admin / Expect 404');
    expect(all.out).toMatch(/3 passed, 1 failed of 4/);
    expect(all.code).toBe(1);

    const xml = await readFile(join(dir, 'out/junit.xml'), 'utf8');
    expect(xml).toContain('<testsuites name="CLI test" tests="4" failures="1" errors="0"');
    expect(xml).toContain('<testcase classname="Users" name="Admin / Missing"');
    expect(xml).toContain('<failure message="Responded 404 Not Found"');
  });

  it('exits 0 when everything passes and writes JSON', async () => {
    const r = await run('run', dir, 'Users/Login', '-e', 'local', '--json', join(dir, 'out/r.json'));
    expect(r.code).toBe(0);
    const json = JSON.parse(await readFile(join(dir, 'out/r.json'), 'utf8'));
    expect(json.summary).toMatchObject({ total: 1, passed: 1 });
    expect(json.results[0].response.body).toEqual({ token: '[redacted]' });
  });

  it('keeps secrets out of every report and notification unless --no-redact is passed', async () => {
    const secret = 'SENTINEL/secret+1';
    let posted = '';
    const hook = createServer((q, s) => {
      q.on('data', (d) => (posted += d));
      q.on('end', () => s.end('ok'));
    });
    await new Promise<void>((r) => hook.listen(0, '127.0.0.1', r));
    const args = (n: string) => [
      'bulk', dir, 'Users/Admin/Get user', '-e', 'local', '--data', join(dir, 'secret-rows.csv'),
      '--var', `session=${secret}`, '--junit', join(dir, `out/${n}.xml`), '--json', join(dir, `out/${n}.json`),
    ];
    // The id column puts the secret in the URL as well as in the Authorization header.
    await writeFile(join(dir, 'secret-rows.csv'), `id,password\n${encodeURIComponent(secret)},hunter22\nbad,hunter33\n`);
    await run(...args('clean'), '--notify', `http://127.0.0.1:${(hook.address() as { port: number }).port}`, '--notify-on', 'always');
    hook.close();
    const outputs = [await readFile(join(dir, 'out/clean.json'), 'utf8'), await readFile(join(dir, 'out/clean.xml'), 'utf8'), posted];
    expect(posted).toContain('SmartReq bulk');
    for (const text of outputs) for (const leak of [secret, encodeURIComponent(secret), 'hunter22', 'hunter33']) expect(text).not.toContain(leak);

    // A redacted report still works as a baseline, row by row.
    const again = await run(...args('again'), '--baseline', join(dir, 'out/clean.json'));
    expect(again.out).toContain('2 requests matched');
    expect(again.out).toContain('No regressions');

    await run(...args('raw'), '--no-redact');
    expect(await readFile(join(dir, 'out/raw.json'), 'utf8')).toContain(secret);
  });

  it("keeps secrets out of the terminal, where a failed check quotes the value it got", async () => {
    const secret = 'SENTINEL-in-the-log';
    const reflect = createServer((q, s) => {
      s.setHeader('content-type', 'application/json');
      s.end(JSON.stringify({ got: q.headers['x-api-key'] }));
    });
    await new Promise<void>((r) => reflect.listen(0, '127.0.0.1', r));
    const other = await mkdtemp(join(tmpdir(), 'smartreq-log-'));
    await cp(dir, other, { recursive: true });
    const url = `http://127.0.0.1:${(reflect.address() as { port: number }).port}/`;
    const request = {
      id: 'reflect', name: 'Reflect', method: 'GET', url, params: [], headers: [{ key: 'X-Api-Key', value: '{{apiKey}}' }], auth: { type: 'none' }, body: { type: 'none' },
      testScript: "pm.test('got', () => pm.expect(pm.response.json().got).to.eql('other'));",
    };
    await writeFile(join(other, 'collections/users/reflect.request.json'), JSON.stringify(request));
    const node = { id: 's1', requestId: 'reflect', name: 'Reflect', extractions: [], checks: [{ type: 'equals', path: 'got', value: 'other' }] };
    await writeFile(join(other, 'flows/reflect.flow.json'), JSON.stringify({ id: 'reflect', name: 'Reflect flow', nodes: [node] }));
    for (const args of [['run', other, 'Users/Reflect'], ['flow', other, 'Reflect flow']]) {
      const clean = await run(...args, '--var', `apiKey=${secret}`);
      expect(clean.code, clean.out + clean.err).toBe(1);
      expect(clean.out + clean.err).toContain('[redacted]');
      expect(clean.out + clean.err).not.toContain('SENTINEL');
      expect((await run(...args, '--var', `apiKey=${secret}`, '--no-redact')).out).toContain(secret);
    }
    reflect.close();
    await rm(other, { recursive: true });
  });

  it('bulk runs a request once per CSV row, in parallel, and reports rows separately', async () => {
    await writeFile(join(dir, 'rows.csv'), 'id\n1\nbad\n3\n');
    const r = await run('bulk', dir, 'Users/Admin/Get user', '-e', 'local', '--data', join(dir, 'rows.csv'), '-c', '3', '--junit', join(dir, 'out/bulk.xml'));
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/2 passed, 1 failed of 3/);
    const xml = await readFile(join(dir, 'out/bulk.xml'), 'utf8');
    expect(xml).toContain('testsuite name="Users [row 2]"');
    expect(xml).toContain('DATA {&quot;id&quot;:&quot;bad&quot;}');
  });

  it('runs flows with extraction between steps', async () => {
    const r = await run('flow', dir, 'login then fetch', '-e', 'local');
    expect(r.code).toBe(0);
    expect(r.out).toContain('✓ 2. Me GET 200');
  });

  it('stops at the first failure with --bail', async () => {
    const r = await run('run', dir, 'Users/Admin/Missing', 'Users/Login', '-e', 'local', '--bail');
    expect(r.out).toMatch(/0 passed, 1 failed, 1 skipped of 2/);
  });

  it('reports network errors as errors', async () => {
    const r = await run('run', dir, 'Users/Login', '--var', 'base=http://127.0.0.1:1');
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/1 errored/);
  });

  it('warns about secrets with no value and reads --var NAME from the shell', async () => {
    await rm(join(dir, 'environments/local.secret.json'));
    const missing = await run('run', dir, 'Users/Login', '-e', 'local');
    expect(missing.err).toContain('apiToken has no value');
    const fromShell = await run('run', dir, 'Users/Login', '-e', 'local', '--var', 'apiToken=x', '--var', 'MY_TOKEN');
    expect(fromShell.err).toBe('');
  });

  it('explains usage mistakes with exit code 2', async () => {
    expect((await run('run', dir, 'Nope')).err).toContain('No collection named "Nope". Collections: "Users".');
    expect((await run('run', dir, 'Users/Admin/Get user/x')).err).toContain('is a request, not a folder');
    expect((await run('run', dir, '-e', 'prod')).err).toContain('No environment named "prod". Available: Local.');
    expect((await run('run', join(dir, 'collections'))).err).toContain('has no smartreq.json');
    expect((await run('bulk', dir, 'Users')).err).toContain('needs --data');
    expect((await run('run', dir, '--var', 'UNSET_THING')).err).toContain("isn't set");
    expect((await run('frobnicate', dir)).code).toBe(2);
    expect((await run('run', dir, '--wat')).code).toBe(2);
  });

  it('checks responses against --contract and reports schema problems as a failed test', async () => {
    const spec = {
      openapi: '3.0.0',
      info: { title: 't', version: '1' },
      paths: {
        '/users/{id}': {
          get: { responses: { 200: { description: 'ok', content: { 'application/json': { schema: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'integer' } } } } } } } },
        },
      },
    };
    await writeFile(join(dir, 'spec.json'), JSON.stringify(spec));
    const r = await run('run', dir, 'Users/Admin/Get user', '-e', 'local', '--var', 'id=5', '--contract', join(dir, 'spec.json'));
    expect(r.err).not.toContain('usable');
    expect(r.out).toContain('✗ Matches the OpenAPI contract (GET /users/{id} → 200): $ is missing required property "name"; $.id should be integer, got string "5"');
    expect(r.code).toBe(1);
    // Requests the spec doesn't describe aren't checked.
    expect((await run('run', dir, 'Users/Login', '-e', 'local', '--contract', join(dir, 'spec.json'))).out).not.toContain('OpenAPI');
    // --no-contract turns it off.
    expect((await run('run', dir, 'Users/Admin/Get user', '-e', 'local', '--var', 'id=5', '--contract', join(dir, 'spec.json'), '--no-contract')).code).toBe(0);
  });

  it('lists the workspace', async () => {
    const r = await run('list', dir);
    expect(r.out).toContain('Users');
    expect(r.out).toContain('POST   Login');
    expect(r.out).toContain('Login then fetch (2 steps)');
  });
});

describe('collection and folder settings in the CLI', () => {
  it('sends inherited auth and layers folder variables between globals and the environment', async () => {
    const scopedDir = await mkdtemp(join(tmpdir(), 'smartreq-scope-'));
    const ws: Workspace = {
      ...workspace(),
      flows: [{ id: 'fl', name: 'Scoped flow', nodes: [{ id: 'n', requestId: 's1', name: 'Inherits', extractions: [] }] }],
      collections: [
        {
          id: 'sc',
          type: 'collection',
          name: 'Scoped',
          auth: { type: 'bearer', token: 'collection-{{who}}' },
          variables: [{ id: 10, key: 'who', value: 'collection', enabled: true }],
          children: [
            {
              id: 'sf',
              type: 'folder',
              name: 'Inner',
              variables: [
                { id: 11, key: 'who', value: 'folder', enabled: true },
                // The environment's value must win over this one.
                { id: 12, key: 'base', value: 'http://folder-should-lose', enabled: true },
              ],
              children: [req('s1', 'Inherits', { url: '{{base}}/users/1' }), req('s2', 'Own auth', { url: '{{base}}/users/2', auth: { type: 'none' } })],
            },
          ],
        },
      ],
    };
    for (const [path, content] of Object.entries(workspaceToFiles(ws))) {
      await mkdir(dirname(join(scopedDir, path)), { recursive: true });
      await writeFile(join(scopedDir, path), content);
    }
    try {
      hits.length = 0;
      const r = await run('run', scopedDir, 'scoped', '-e', 'local');
      expect(r.code).toBe(0);
      expect(hits.find((h) => h.url === '/users/1')?.auth).toBe('Bearer collection-folder');
      expect(hits.find((h) => h.url === '/users/2')?.auth).toBeUndefined();

      hits.length = 0;
      expect((await run('flow', scopedDir, 'scoped flow', '-e', 'local')).code).toBe(0);
      expect(hits[0]).toMatchObject({ url: '/users/1', auth: 'Bearer collection-folder' });
    } finally {
      await rm(scopedDir, { recursive: true, force: true });
    }
  });
});

describe('protected environments in the CLI', () => {
  it('refuses mutating requests unless --allow-protected', async () => {
    const ws = workspace();
    ws.environments = ws.environments.map((e) => ({ ...e, name: 'Prod', protected: true }));
    const protDir = await mkdtemp(join(tmpdir(), 'smartreq-prot-'));
    try {
      for (const [path, content] of Object.entries(workspaceToFiles(ws))) {
        await mkdir(dirname(join(protDir, path)), { recursive: true });
        await writeFile(join(protDir, path), content);
      }
      hits.length = 0;
      const refused = await run('run', protDir, 'Users/Login', '-e', 'prod');
      expect(refused.code).toBe(2);
      expect(refused.err).toContain('"Prod" is a protected environment');
      expect(refused.err).toContain('POST Users / Login');
      expect(hits).toEqual([]);

      const flow = await run('flow', protDir, 'login then fetch', '-e', 'prod');
      expect(flow.code).toBe(2);
      expect(hits).toEqual([]);

      // Reads are fine.
      const get = await run('run', protDir, 'Users/Admin/Get user', '-e', 'prod', '--var', 'id=1');
      expect(get.code).toBe(0);

      const allowed = await run('run', protDir, 'Users/Login', '-e', 'prod', '--allow-protected');
      expect(allowed.code).toBe(0);
      expect(hits.some((h) => h.method === 'POST' && h.url === '/login')).toBe(true);
    } finally {
      await rm(protDir, { recursive: true, force: true });
    }
  });
});
