import { describe, it, expect } from 'vitest';
import { workspaceToFiles, filesToWorkspace, diffFiles, keptFiles, planLoad, slugify } from './fileFormat';
import type { RequestItem, Workspace } from '../types';

const kv = (key: string, value: string, extra: Record<string, unknown> = {}) => ({ id: Math.random(), key, value, enabled: true, ...extra });
const req = (id: string, name: string, url: string, extra: Partial<RequestItem['request']> = {}): RequestItem => ({
  id,
  type: 'request',
  name,
  responses: [{ id: 1 } as never],
  request: {
    method: 'POST',
    url,
    queryParams: [kv('page', '2'), kv('off', 'x', { enabled: false })],
    headers: [kv('X-Trace', '{{trace}}')],
    auth: { type: 'bearer', token: '{{token}}' },
    body: { type: 'json', jsonBody: '{\n  "a": 1\n}' },
    settings: { followRedirects: true, sslVerification: true, timeoutMs: 5000 } as never,
    testScript: 'pm.test("ok", () => {})',
    ...extra,
  },
});

const workspace: Workspace = {
  id: 'ws1',
  name: 'Team API',
  activeEnvironmentId: 'e1',
  collections: [
    {
      id: 'c1',
      type: 'collection',
      name: 'Users API',
      children: [
        req('r1', 'Get user', 'https://api.test/users/{{id}}'),
        req('r2', 'Get user', 'https://api.test/users/me'), // duplicate name
        { id: 'f1', type: 'folder', name: 'Admin / Ops', children: [req('r3', 'Delete user', 'https://api.test/users/1', { method: 'DELETE' })] },
      ],
    },
    { id: 'c2', type: 'collection', name: 'Ünïcode Collection', children: [] },
  ],
  environments: [{ id: 'e1', name: 'Staging', variables: [kv('baseUrl', 'https://staging.test'), kv('apiToken', 's3cr3t')] }],
  globals: [kv('trace', 'abc'), kv('password', 'hunter2')],
  flows: [{ id: 'fl1', name: 'Journey', nodes: [{ id: 'n1', requestId: 'r1', name: 'Get user', extractions: [] }], stopOnFailure: true }],
};

const stripRuntime = (ws: Workspace) =>
  JSON.parse(
    JSON.stringify({ ...ws, activeEnvironmentId: null }, (k, v) => (k === 'id' && typeof v === 'number' ? undefined : k === 'responses' ? [] : v))
  );

describe('workspace files', () => {
  const files = workspaceToFiles(workspace);

  it('lays out readable, Git-friendly files', () => {
    expect(Object.keys(files).sort()).toEqual(
      [
        '.gitignore',
        'collections/unicode-collection/collection.json',
        'collections/users-api/admin-ops/delete-user.request.json',
        'collections/users-api/admin-ops/folder.json',
        'collections/users-api/collection.json',
        'collections/users-api/get-user-2.request.json',
        'collections/users-api/get-user.request.json',
        'environments/staging.json',
        'environments/staging.secret.json',
        'flows/journey.flow.json',
        'globals.json',
        'globals.secret.json',
        'smartreq.json',
      ].sort()
    );
    expect(files['.gitignore']).toContain('*.secret.json');
    // Runtime ids and history are not written.
    expect(files['collections/users-api/get-user.request.json']).not.toMatch(/"responses"|"id": 0\.\d/);
    expect(files['collections/users-api/get-user.request.json'].endsWith('\n')).toBe(true);
  });

  it('keeps secret values out of committed files', () => {
    expect(files['environments/staging.json']).not.toContain('s3cr3t');
    expect(files['environments/staging.secret.json']).toContain('s3cr3t');
    expect(files['globals.json']).not.toContain('hunter2');
    expect(files['globals.json']).toContain('abc');
  });

  it('round-trips the workspace (order, nesting, flows, secrets)', () => {
    const { workspace: back, warnings } = filesToWorkspace(files);
    expect(warnings).toEqual([]);
    expect(stripRuntime(back)).toEqual(stripRuntime(workspace));
  });

  it('serializes deterministically', () => {
    expect(workspaceToFiles(filesToWorkspace(files).workspace)).toEqual(files);
  });

  it('picks up files added outside SmartReq and reports unreadable ones', () => {
    const extra = {
      ...files,
      'collections/users-api/added-by-teammate.request.json': JSON.stringify({ id: 'r9', name: 'Added', method: 'GET', url: 'https://api.test/x' }),
      'collections/users-api/broken.request.json': '{ not json',
    };
    const { workspace: back, warnings } = filesToWorkspace(extra);
    const names = back.collections[0].children.map((c) => c.name);
    expect(names).toContain('Added');
    expect(warnings.some((w) => w.startsWith('collections/users-api/broken.request.json'))).toBe(true);
  });

  it('refuses a folder that is not a workspace', () => {
    expect(() => filesToWorkspace({ 'README.md': '# hi' })).toThrow(/smartreq\.json/);
  });

  it('computes minimal writes and deletes', () => {
    const renamed: Workspace = { ...workspace, flows: [] };
    const d = diffFiles(files, workspaceToFiles(renamed));
    expect(d.remove).toEqual(['flows/journey.flow.json']);
    expect(d.write).toEqual(['smartreq.json']);
  });

  it('round-trips the protected flag and omits it when false', () => {
    const ws: Workspace = {
      ...workspace,
      environments: [
        { id: 'e1', name: 'Staging', variables: [kv('baseUrl', 'https://staging.test')] },
        { id: 'e2', name: 'Production', protected: true, variables: [kv('baseUrl', 'https://api.test')] },
      ],
    };
    const out = workspaceToFiles(ws);
    expect(out['environments/staging.json']).not.toContain('protected');
    expect(Object.keys(JSON.parse(out['environments/production.json']))).toEqual(['id', 'name', 'protected', 'variables']);
    const back = filesToWorkspace(out).workspace;
    expect(back.environments.map((e) => e.protected)).toEqual([undefined, true]);
    expect(workspaceToFiles(back)).toEqual(out);
  });

  it('slugifies names safely', () => {
    expect(slugify('  Héllo / Wörld!! ')).toBe('hello-world');
    expect(slugify('***')).toBe('untitled');
  });
});

describe('collection and folder settings on disk', () => {
  const ws: Workspace = {
    id: 'w',
    name: 'w',
    globals: [],
    environments: [],
    activeEnvironmentId: null,
    flows: [],
    collections: [
      {
        id: 'c',
        type: 'collection',
        name: 'Shop',
        variables: [kv('base', 'https://api.shop'), kv('apiToken', 's3cret')],
        auth: { type: 'bearer', token: 'literal-token' },
        children: [{ id: 'f', type: 'folder', name: 'Admin', auth: { type: 'basic', basicUser: 'admin', basicPass: '{{adminPass}}' }, variables: [kv('page', '2')], children: [] }],
      },
    ],
  };

  it('keeps literal credentials and secret-named values out of the committed files', () => {
    const files = workspaceToFiles(ws);
    const meta = JSON.parse(files['collections/shop/collection.json']);
    expect(meta.auth).toEqual({ type: 'bearer' });
    expect(meta.variables.find((v: { key: string }) => v.key === 'apiToken').value).toBe('');
    expect(JSON.parse(files['collections/shop/collection.secret.json'])).toEqual({
      variables: [{ key: 'apiToken', value: 's3cret' }],
      auth: { token: 'literal-token' },
    });
    // A {{reference}} isn't a secret, so the folder has no secret file.
    expect(JSON.parse(files['collections/shop/admin/folder.json']).auth.basicPass).toBe('{{adminPass}}');
    expect(files['collections/shop/admin/folder.secret.json']).toBeUndefined();
  });

  it('reads them back', () => {
    const back = filesToWorkspace(workspaceToFiles(ws)).workspace.collections[0];
    expect(back.auth).toEqual({ type: 'bearer', token: 'literal-token' });
    expect(back.variables?.map((v) => [v.key, v.value])).toEqual([['base', 'https://api.shop'], ['apiToken', 's3cret']]);
    const folder = back.children[0];
    expect(folder.type === 'folder' && folder.auth).toEqual({ type: 'basic', basicUser: 'admin', basicPass: '{{adminPass}}' });
    expect(folder.type === 'folder' && folder.variables?.[0].value).toBe('2');
  });

  it('writes nothing extra for plain collections', () => {
    const files = workspaceToFiles({ ...ws, collections: [{ id: 'c', type: 'collection', name: 'Shop', children: [] }] });
    expect(Object.keys(JSON.parse(files['collections/shop/collection.json']))).toEqual(['id', 'name', 'order']);
  });
});

describe('files SmartReq cannot read or does not know', () => {
  const folder = () => workspaceToFiles(workspace);
  const conflict = (text: string) => `<<<<<<< HEAD\n${text}`;
  const touched = (files: Record<string, string>) => {
    const plan = planLoad(files);
    return { ...plan, all: [...plan.write, ...plan.remove] };
  };
  const find = (files: Record<string, string>, re: RegExp) => Object.keys(files).find((p) => re.test(p))!;

  it('leaves a request with conflict markers alone, and loads the rest', () => {
    const files = folder();
    const path = find(files, /^collections\/.*\.request\.json$/);
    files[path] = conflict(files[path]);
    const plan = touched(files);
    expect(plan.warnings[0]).toContain(path);
    expect(plan.kept).toEqual([path]);
    expect(plan.all).not.toContain(path);
    expect(plan.workspace.collections.length).toBe(workspace.collections.length);
  });

  it('leaves everything inside a collection or folder whose own file is broken', () => {
    for (const re of [/^collections\/[^/]+\/collection\.json$/, /\/folder\.json$/]) {
      const files = folder();
      const meta = find(files, re);
      const dir = meta.slice(0, meta.lastIndexOf('/') + 1);
      files[meta] = conflict(files[meta]);
      const plan = touched(files);
      expect(plan.all.filter((p) => p.startsWith(dir))).toEqual([]);
      expect(plan.kept).toEqual(Object.keys(files).filter((p) => p.startsWith(dir)).sort());
    }
  });

  it('leaves broken environments, flows, globals, specs and secret files', () => {
    for (const path of Object.keys(folder()).filter((p) => p !== 'smartreq.json' && p !== '.gitignore')) {
      const files = folder();
      files[path] = conflict(files[path]);
      expect(touched(files).all, path).not.toContain(path);
    }
  });

  it('leaves unknown JSON files', () => {
    const files = { ...folder(), 'collections/notes.json': '{}', 'environments/readme/x.json': '{}' };
    expect(touched(files).all).toEqual([]);
  });

  it("doesn't give a new request a kept file's name", () => {
    const files = folder();
    const path = find(files, /^collections\/[^/]+\/[^/]+\.request\.json$/);
    const name = JSON.parse(files[path]).name;
    files[path] = conflict(files[path]);
    const { workspace: ws, kept } = planLoad(files);
    const dir = path.split('/')[1];
    ws.collections.find((c) => slugify(c.name) === dir)!.children.push(req('new', name, 'https://x.test'));
    const next = workspaceToFiles(ws, { kept });
    expect(next[path]).toBeUndefined();
    expect(Object.values(next).filter((t) => t.includes('"id": "new"'))).toHaveLength(1);
  });

  it('still removes files of requests deleted in the app', () => {
    const files = folder();
    const { workspace: ws, kept, files: before } = planLoad(files);
    ws.collections = ws.collections.slice(1);
    expect(diffFiles(before, workspaceToFiles(ws, { kept })).remove.length).toBeGreaterThan(0);
  });

  it('names a broken manifest instead of saying it is missing, and still protects other files', () => {
    const files = folder();
    const path = find(files, /\.request\.json$/);
    files['smartreq.json'] = conflict('{}');
    files[path] = conflict(files[path]);
    expect(() => planLoad(files)).toThrow("Can't read smartreq.json");
    expect(keptFiles(files)).toContain(path);
  });

  it('adds its rule to an existing .gitignore and keeps the rest', () => {
    const files = { ...folder(), '.gitignore': 'node_modules\n.env\n' };
    const plan = planLoad(files);
    expect(plan.files['.gitignore']).toBe('node_modules\n.env\n\n# Secret variable values stay on this machine.\n*.secret.json\n');
    expect(planLoad(plan.files).write).toEqual([]);
  });
});

describe('descriptions and fields from newer versions', () => {
  it('survive a round trip at every level', () => {
    const ws = structuredClone(workspace);
    ws.collections[0].description = '# Shop';
    ws.collections[0].children[0].description = 'First\n\nchild';
    const files = workspaceToFiles(ws);
    const paths = ['collections/shop/collection.json', ...Object.keys(files).filter((p) => /\.request\.json$|folder\.json$|environments\/[^.]*\.json$/.test(p))];
    for (const p of paths) if (files[p]) files[p] = JSON.stringify({ ...JSON.parse(files[p]), future: { a: 1 } }, null, 2) + '\n';
    const again = filesToWorkspace(files).workspace;
    expect(again.collections[0].description).toBe('# Shop');
    expect(again.collections[0].children[0].description).toBe('First\n\nchild');
    const out = workspaceToFiles(again);
    for (const p of paths) if (files[p]) expect(JSON.parse(out[p]).future, p).toEqual({ a: 1 });
  });

  it('keeps "leave out of docs" at every level, and writes nothing when it is off', () => {
    const ws = structuredClone(workspace);
    const plain = workspaceToFiles(ws);
    expect(Object.values(plain).join('')).not.toContain('"docs"');
    ws.collections[0].docs = false;
    ws.collections[0].children[0].docs = false;
    const again = filesToWorkspace(workspaceToFiles(ws)).workspace;
    expect(again.collections[0].docs).toBe(false);
    expect(again.collections[0].children[0].docs).toBe(false);
  });
});
