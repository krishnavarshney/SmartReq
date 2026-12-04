import { describe, it, expect } from 'vitest';
import { moveNode, duplicateNode, deleteNode, canMoveNode, findAncestorIds, scopeOf, applyScope, layerVariables, createDefaultRequest } from './collection';
import type { ApiRequest, Collection, Workspace } from '../types';

const req = (id: string) => ({ id, type: 'request' as const, name: id, request: { method: 'GET' as const, url: '', queryParams: [], headers: [], auth: { type: 'none' as const }, body: { type: 'none' as const }, settings: { sslVerification: true, followRedirects: true } }, responses: [] });
const ws = (): Workspace => ({
  id: 'w', name: 'w', globals: [], environments: [], activeEnvironmentId: null, flows: [],
  collections: [
    { id: 'c1', type: 'collection', name: 'C1', children: [req('r1'), { id: 'f1', type: 'folder', name: 'F1', children: [req('r2')] }] },
    { id: 'c2', type: 'collection', name: 'C2', children: [] },
  ],
});

describe('collection tree utils', () => {
  it('moves a request into another collection and before a sibling', () => {
    let w = moveNode(ws(), 'r1', 'c2', 'inside');
    expect(w.collections[1].children.map((n) => n.id)).toEqual(['r1']);
    w = moveNode(w, 'r2', 'r1', 'before');
    expect(w.collections[1].children.map((n) => n.id)).toEqual(['r2', 'r1']);
  });
  it('refuses moving a folder into itself and collections into folders', () => {
    expect(canMoveNode(ws(), 'f1', 'r2', 'before')).toBe(false);
    expect(canMoveNode(ws(), 'c1', 'f1', 'inside')).toBe(false);
    expect(canMoveNode(ws(), 'c2', 'c1', 'before')).toBe(true);
  });
  it('duplicates with fresh ids right after the original', () => {
    const { workspace, newId } = duplicateNode(ws(), 'f1');
    const kids = workspace.collections[0].children;
    expect(kids.map((n) => n.name)).toEqual(['r1', 'F1', 'F1 copy']);
    expect(kids[2].id).toBe(newId);
    expect(kids[2].type === 'folder' && kids[2].children[0].id).not.toBe('r2');
  });
  it('deletes without mutating the input', () => {
    const before = ws();
    const after = deleteNode(before, 'r2');
    expect(before.collections[0].children[1].type === 'folder' && before.collections[0].children[1].children.length).toBe(1);
    expect(after.collections[0].children[1].type === 'folder' && after.collections[0].children[1].children.length).toBe(0);
  });
  it('finds ancestors', () => {
    expect(findAncestorIds(ws().collections, 'r2')).toEqual(['c1', 'f1']);
  });
});

describe('collection and folder scope', () => {
  const v = (key: string, value: string) => ({ id: Math.random(), key, value, enabled: true });
  const request = (_id: string, auth: ApiRequest['auth']): ApiRequest => ({ ...createDefaultRequest(), auth });
  const tree = (): Collection[] => [
    {
      id: 'c',
      type: 'collection',
      name: 'Shop',
      variables: [v('base', 'https://api.shop'), v('page', '1')],
      auth: { type: 'bearer', token: '{{token}}' },
      children: [
        {
          id: 'f1',
          type: 'folder',
          name: 'Orders',
          variables: [v('page', '2')],
          auth: { type: 'inherit' },
          children: [
            { id: 'r1', type: 'request', name: 'List', request: request('r1', { type: 'inherit' }), responses: [] } as never,
            { id: 'f2', type: 'folder', name: 'Public', auth: { type: 'none' }, children: [{ id: 'r2', type: 'request', name: 'Ping', request: request('r2', { type: 'inherit' }), responses: [] } as never] },
          ],
        },
      ],
    },
  ];

  it('collects variables from the collection down, nearest last', () => {
    const scope = scopeOf(tree(), 'r1');
    expect(scope.variables.map((x) => `${x.key}=${x.value}`)).toEqual(['base=https://api.shop', 'page=1', 'page=2']);
    expect(layerVariables([v('page', 'g')], scope, [v('page', 'env')]).at(-1)?.value).toBe('env');
  });

  it('inherits auth from the nearest level that sets one', () => {
    const scope = scopeOf(tree(), 'r1');
    expect(scope.auth).toEqual({ type: 'bearer', token: '{{token}}' });
    expect(scope.authFrom).toBe('Shop');
    expect(applyScope(createDefaultRequest(), scope).auth.type).toBe('bearer');
  });

  it('stops at a folder set to No auth', () => {
    const scope = scopeOf(tree(), 'r2');
    expect(scope.auth).toBeUndefined();
    expect(scope.authFrom).toBe('Public');
    expect(applyScope(createDefaultRequest(), scope).auth).toEqual({ type: 'none' });
  });

  it('leaves a request with its own auth alone', () => {
    const own = { ...createDefaultRequest(), auth: { type: 'basic' as const, basicUser: 'a' } };
    expect(applyScope(own, scopeOf(tree(), 'r1'))).toBe(own);
  });

  it('gives a request outside any collection nothing to inherit', () => {
    expect(scopeOf(tree(), 'nope')).toEqual({ variables: [] });
  });
});
