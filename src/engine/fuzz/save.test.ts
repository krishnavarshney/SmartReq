import { expect, it } from 'vitest';
import type { ApiResponse, Collection, Folder, RequestItem, Workspace } from '../../types';
import { createDefaultRequest, findNode, scopeOf } from '../../utils/collection';
import { runTestScript } from '../../utils/scripting';
import { saveFinding } from './save';
import type { Finding, FindingType } from './types';

const source: RequestItem = { id: 'r', type: 'request', name: 'Create user', request: { ...createDefaultRequest(), testScript: 'pm.test("is 201", () => {})', preRequestScript: 'sign()' }, responses: [] };
const ws = (): Workspace => ({
  id: 'w', name: 'W', globals: [], environments: [], activeEnvironmentId: null, flows: [],
  collections: [{ id: 'c', type: 'collection', name: 'API', children: [{ id: 'f', type: 'folder', name: 'Users', auth: { type: 'bearer', token: '{{t}}' }, children: [source] }] }],
});
const finding = (type: FindingType, status = 500) => ({ type, status, id: '1:users-create:3', title: 'crashes when "age" is null' }) as Finding;
const passes = (script: string, status: number) =>
  runTestScript(script, { status, statusText: '', headers: {}, body: {}, duration: 1 } as ApiResponse, {}).every((t) => t.passed);
let n = 0;
const id = () => `new${n++}`;

it('saves beside the original, so credentials are inherited, and reuses the folder', () => {
  const one = saveFinding(ws(), 'r', finding('server-error'), source.request, id)!;
  const users = findNode(one.workspace, 'f') as Folder;
  expect(users.children.map((c) => c.name)).toEqual(['Create user', 'Fuzz findings']);
  expect(one.item).toMatchObject({ name: 'Create user crashes when "age" is null', request: { preRequestScript: 'sign()' } });
  expect(one.item.request.testScript).not.toContain('is 201');
  expect(scopeOf(one.workspace.collections as Collection[], one.item.id).auth).toEqual({ type: 'bearer', token: '{{t}}' });
  const two = saveFinding(one.workspace, 'r', finding('server-error'), source.request, id)!;
  expect(two.folderId).toBe(one.folderId);
  expect((findNode(two.workspace, one.folderId) as Folder).children.map((c) => c.name)).toEqual(['Create user crashes when "age" is null', 'Create user crashes when "age" is null (2)']);
});

it('says so when the original is gone', () => {
  expect(saveFinding(ws(), 'nope', finding('server-error'), source.request, id)).toBeNull();
});

it.each<[FindingType, number, number]>([
  ['server-error', 500, 400],
  ['contract', 500, 200],
  ['accepts-invalid', 201, 422],
  ['rejects-valid', 400, 200],
  ['no-auth', 200, 401],
  ['undocumented', 418, 400],
])('%s: the test fails on %i and passes on %i', (type, bad, good) => {
  const { item } = saveFinding(ws(), 'r', finding(type, bad), source.request, id)!;
  expect(passes(item.request.testScript!, bad)).toBe(false);
  expect(passes(item.request.testScript!, good)).toBe(true);
});
