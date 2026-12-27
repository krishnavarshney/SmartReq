import { describe, expect, it } from 'vitest';
import type { ApiResponse, Snapshot, Workspace } from '../types';
import { collectSecrets, makeRedactor } from '../utils/redact';
import { canWriteSnapshot, filesToWorkspace, planLoad, snapshotFile, workspaceToFiles } from '../storage/fileFormat';
import { describeChange, isBreaking } from './compare';
import { buildSnapshot, checkSnapshot, findSnapshot, MAX_VALUES_BYTES, putSnapshot, SNAPSHOT_TEST, SnapshotError, snapshotTest, withRules, type SnapshotInput } from './snapshot';

const none = makeRedactor([]);
const response = (body: unknown, patch: Partial<ApiResponse> = {}): ApiResponse => ({ status: 200, statusText: 'OK', headers: { 'content-type': 'application/json; charset=utf-8' }, body, duration: 1, ...patch });
const build = (body: unknown, patch: Partial<SnapshotInput> = {}) => buildSnapshot({ environmentId: 'e1', request: 'get-user', name: 'Users / Get user', response: response(body), redact: none, ...patch });
const check = (s: Snapshot, body: unknown, patch: Partial<ApiResponse> = {}) => checkSnapshot(s, response(body, patch), none).map(describeChange);

describe('snapshots', () => {
  it('saves fields and types, sorted, without values', () => {
    const s = build({ name: 'Ada', id: 7, tags: ['x'], meta: { requestId: 'r' } }, { rules: { ignore: ['$.meta.requestId'] } });
    expect(s).toMatchObject({ mode: 'shape', status: 200, contentType: 'application/json', ignore: ['$.meta.requestId'] });
    expect(Object.entries(s.shape!)).toEqual([['$', 'object'], ['$.id', 'number'], ['$.meta', 'object'], ['$.name', 'string'], ['$.tags', 'array'], ['$.tags[*]', 'string']]);
    expect(JSON.stringify(s)).not.toContain('Ada');
  });

  it('passes an unchanged response and names what changed', () => {
    const s = build({ id: 1, name: 'a' });
    expect(snapshotTest(checkSnapshot(s, response({ id: 2, name: 'b' }), none))).toEqual({ name: SNAPSHOT_TEST, passed: true });
    expect(snapshotTest(checkSnapshot(s, response({ id: '1' }), none))).toEqual({ name: SNAPSHOT_TEST, passed: false, error: '$.id changed type: number → string; $.name was removed' });
    expect(check(s, { id: 1, name: 'a' }, { status: 201 })).toEqual(['status changed: 200 → 201']);
  });

  it('applies an ignore rule added after the snapshot was saved', () => {
    expect(check({ ...build({ id: 1, at: 1 }), ignore: ['$.at'] }, { id: 1 })).toEqual([]);
  });

  it('compares values when asked, without keeping secrets', () => {
    const redact = makeRedactor(collectSecrets([{ key: 'apiKey', value: 'sk-very-secret' }]));
    const body = { price: 100, token: 'abc123', otpSecret: 123456, echo: 'key sk-very-secret' };
    const s = build(body, { rules: { mode: 'values' }, redact });
    expect(s.body).toEqual({ price: 100, token: '[redacted]', otpSecret: 0, echo: 'key [redacted]' });
    expect(checkSnapshot(s, response(body), redact)).toEqual([]);
    expect(checkSnapshot(s, response({ ...body, price: 0 }), redact).map(describeChange)).toEqual(['$.price changed: 100 → 0']);
  });

  it('leaves ignored values out of the file, and still matches', () => {
    const body = { at: 'now', items: [{ id: 1, seen: 1 }, { id: 2, seen: 2 }], log: ['a'] };
    const s = build(body, { rules: { mode: 'values', ignore: ['$.at', '$.items[*].seen', '$.log[*]', '$.items[0]'] } });
    expect(s.body).toEqual({ items: [null, { id: 2 }], log: [] });
    expect(check(s, { ...body, at: 'later', log: ['b', 'c'] })).toEqual([]);
    const full = build(body, { rules: { mode: 'values' } });
    expect(withRules(full, { ignore: ['$.at'] })).toEqual(build(body, { rules: { mode: 'values', ignore: ['$.at'] } }));
    expect(withRules(build(body), { ignore: ['$.at'] })).toEqual(build(body, { rules: { ignore: ['$.at'] } }));
  });

  it('saves a response over the size limit as fields and types', () => {
    expect(build({ text: 'x'.repeat(MAX_VALUES_BYTES) }, { rules: { mode: 'values' } })).toMatchObject({ mode: 'shape', shape: { '$.text': 'string' } });
    expect(() => build(Object.fromEntries(Array.from({ length: 6000 }, (_, i) => [`k${i}`, 1])))).toThrow(SnapshotError);
  });

  it('keeps the rules when accepting, and what it knew about a list that is empty now', () => {
    const first = build({ items: [{ id: 1 }], at: 1 }, { rules: { ignore: ['$.at'] } });
    const next = build({ items: [], added: true }, { previous: { ...first, extra: { later: 1 } } });
    expect(next).toMatchObject({ ignore: ['$.at'], extra: { later: 1 } });
    expect(next.shape).toMatchObject({ '$.items[*].id': 'number', '$.added': 'boolean' });
    expect(check(next, { items: [{ id: 'x' }], added: true })).toEqual(['$.items[*].id changed type: number → string']);
  });

  it('handles text, empty and JSON null bodies', () => {
    for (const mode of ['shape', 'values'] as const) {
      for (const [body, type] of [['hello', 'text/plain'], ['', 'text/plain'], [null, 'application/json']] as const) {
        const r = response(body, { headers: { 'content-type': type } });
        const s = buildSnapshot({ environmentId: null, request: 'r', name: 'r', response: r, redact: none, rules: { mode } });
        const read = filesToWorkspace(workspaceToFiles({ ...ws, snapshots: [s] })).workspace.snapshots![0];
        expect(checkSnapshot(read, r, none)).toEqual([]);
        // null alongside a type is never a failure when only types are compared.
        expect(checkSnapshot(read, response({ a: 1 }), none).some(isBreaking)).toBe(body !== null || mode === 'values');
      }
    }
  });
});

const item = (id: string, name: string) => ({ id, type: 'request' as const, name, responses: [], request: { method: 'GET' as const, url: 'https://x.test', queryParams: [], headers: [], auth: { type: 'none' as const }, body: { type: 'none' as const }, settings: { sslVerification: true, followRedirects: true } } });
const ws: Workspace = {
  id: 'w',
  name: 'W',
  activeEnvironmentId: null,
  globals: [],
  flows: [],
  environments: [{ id: 'e1', name: 'Staging', variables: [] }],
  collections: [{ id: 'c', type: 'collection', name: 'Users', children: [item('get-user', 'Get user')] }],
};
const snapshotPaths = (files: Record<string, string>) => Object.keys(files).filter((p) => p.startsWith('snapshots/'));

describe('snapshot files', () => {
  const withSnapshots: Workspace = { ...ws, snapshots: [build({ b: 1, a: 'x' }), build({ id: 1 }, { environmentId: null }), build({ id: 1 }, { request: '../../Évil/ID' })] };
  const files = workspaceToFiles(withSnapshots);

  it('changes nothing for a workspace without snapshots', () => {
    const plain = workspaceToFiles(ws);
    expect(workspaceToFiles({ ...ws, snapshots: [] })).toEqual(plain);
    expect('snapshots' in filesToWorkspace(plain).workspace).toBe(false);
  });

  it('live in a folder per environment, under a safe name', () => {
    const paths = snapshotPaths(files);
    expect(paths).toHaveLength(3);
    expect(paths.every((p) => /^snapshots\/(staging|_no-environment)\/[a-z0-9-]+-[0-9a-f]{8}\.json$/.test(p))).toBe(true);
  });

  it('survive loading and saving, unchanged', () => {
    const plan = planLoad(files);
    expect(plan).toMatchObject({ write: [], remove: [], kept: [], warnings: [] });
    expect(new Set(plan.workspace.snapshots)).toEqual(new Set(withSnapshots.snapshots));
  });

  it('follow a renamed request and a renamed environment', () => {
    const loaded = filesToWorkspace(files).workspace;
    const renamed = { ...loaded, environments: [{ ...loaded.environments[0], name: 'QA' }], collections: [{ ...loaded.collections[0], children: [item('get-user', 'Fetch a user')] }] };
    const again = filesToWorkspace(workspaceToFiles(renamed)).workspace;
    expect(findSnapshot(again.snapshots, 'get-user', 'e1')).toEqual(findSnapshot(withSnapshots.snapshots, 'get-user', 'e1'));
    expect(snapshotPaths(workspaceToFiles(renamed)).filter((p) => p.startsWith('snapshots/qa/'))).toHaveLength(2);
  });

  it('are written the same way by the CLI, which writes only that file', () => {
    const { snapshotDirs } = filesToWorkspace(files);
    const { path, text } = snapshotFile(withSnapshots.snapshots![0], snapshotDirs.get('e1')!);
    expect(files[path]).toBe(text);
  });

  it('stay when they cannot be read, and are not overwritten', () => {
    const [path] = snapshotPaths(files);
    const conflicted = { ...files, [path]: `<<<<<<< HEAD\n${files[path]}`, 'snapshots/staging/other.json': '{"tool":"jest"}', 'snapshots/elsewhere/x.json': '{}' };
    const plan = planLoad(conflicted);
    expect(plan.kept).toEqual([path, 'snapshots/elsewhere/x.json', 'snapshots/staging/other.json'].sort());
    expect(plan.remove).toEqual([]);
    expect(plan.warnings).toHaveLength(2);
    const saved = { ...plan.workspace, snapshots: putSnapshot(plan.workspace.snapshots, withSnapshots.snapshots![0]) };
    expect(workspaceToFiles(saved, { kept: plan.kept })[path]).toBeUndefined();
    expect(canWriteSnapshot(saved, withSnapshots.snapshots![0], plan.kept)).toBe(false);
    expect(canWriteSnapshot(saved, withSnapshots.snapshots![1], plan.kept)).toBe(true);
  });

  it('are never lost to a copy under another name', () => {
    const [path] = snapshotPaths(files);
    const copy = 'snapshots/staging/a-copy.json';
    const both = planLoad({ ...files, [copy]: files[path].replace('200', '201') });
    expect(both.remove).toEqual([]);
    expect(both.kept).toEqual([copy]);
    const { [path]: moved, ...rest } = files;
    expect(planLoad({ ...rest, [copy]: moved })).toMatchObject({ write: [path], remove: [copy] });
  });

  it('keep fields from a newer version', () => {
    const [path] = snapshotPaths(files);
    const newer = { ...files, [path]: files[path].replace('"status": 200', '"status": 200,\n  "reviewedBy": "ada"') };
    const out = workspaceToFiles(filesToWorkspace(newer).workspace);
    expect(out[path]).toContain('"reviewedBy": "ada"');
  });
});
