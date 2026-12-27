import { v4 as uuidv4 } from 'uuid';
import { ApiRequest, AuthDetails, Collection, Folder, KeyValueItem, RequestNode, Workspace } from '../types';

type AnyNode = RequestNode | Collection;
export type DropPosition = 'before' | 'after' | 'inside';

export const createDefaultRequest = (): ApiRequest => ({
  method: 'GET',
  url: '',
  queryParams: [{ id: Date.now(), key: '', value: '', enabled: true, encode: true }],
  headers: [{ id: Date.now(), key: '', value: '', enabled: true }],
  // New requests take their folder's or collection's auth until told otherwise.
  auth: { type: 'inherit' },
  body: { type: 'none' },
  settings: { sslVerification: true, followRedirects: true },
});

export const getUniqueNodeName = (nodes: { name: string }[], baseName: string): string => {
  const existingNames = new Set(nodes.map((n) => n.name));
  if (!existingNames.has(baseName)) return baseName;
  let i = 2;
  while (existingNames.has(`${baseName} (${i})`)) i++;
  return `${baseName} (${i})`;
};

export const findNode = (workspace: Workspace, nodeId: string): AnyNode | undefined => {
  const search = (nodes: AnyNode[]): AnyNode | undefined => {
    for (const node of nodes) {
      if (node.id === nodeId) return node;
      if (node.type !== 'request') {
        const found = search(node.children);
        if (found) return found;
      }
    }
    return undefined;
  };
  return search(workspace.collections);
};

/** Ids of every container above `nodeId`, outermost first. Empty if not found or top level. */
/** The collection that contains `nodeId` (or is it). */
export const findCollectionOf = (workspace: Workspace, nodeId: string): Collection | undefined => {
  const contains = (nodes: RequestNode[]): boolean => nodes.some((n) => n.id === nodeId || (n.type === 'folder' && contains(n.children)));
  return workspace.collections.find((c) => c.id === nodeId || contains(c.children));
};

/** What a request (or folder) gets from the folders and collection above it. */
export interface RequestScope {
  /** Collection variables first, then each folder's, nearest last (later wins). */
  variables: KeyValueItem[];
  /** The auth `inherit` resolves to; undefined means nothing is sent. */
  auth?: AuthDetails;
  /** Name of the folder or collection the auth comes from. */
  authFrom?: string;
}

export const EMPTY_SCOPE: RequestScope = { variables: [] };

/** Ancestors of a node, collection first; the node itself is not included. */
export const ancestorsOf = (collections: Collection[], nodeId: string): (Collection | Folder)[] => {
  const walk = (list: RequestNode[], trail: (Collection | Folder)[]): (Collection | Folder)[] | null => {
    for (const node of list) {
      if (node.id === nodeId) return trail;
      if (node.type === 'folder') {
        const found = walk(node.children, [...trail, node]);
        if (found) return found;
      }
    }
    return null;
  };
  for (const c of collections) {
    if (c.id === nodeId) return [];
    const found = walk(c.children, [c]);
    if (found) return found;
  }
  return [];
};

export const scopeOf = (collections: Collection[], nodeId: string | undefined): RequestScope => {
  if (!nodeId) return EMPTY_SCOPE;
  const chain = ancestorsOf(collections, nodeId);
  if (!chain.length) return EMPTY_SCOPE;
  const variables = chain.flatMap((n) => n.variables ?? []);
  for (let i = chain.length - 1; i >= 0; i--) {
    const auth = chain[i].auth;
    if (auth && auth.type !== 'inherit') return { variables, ...(auth.type === 'none' ? {} : { auth }), authFrom: chain[i].name };
  }
  return { variables };
};

/** The request with `inherit` auth replaced by what it inherits. */
export const applyScope = (request: ApiRequest, scope: RequestScope): ApiRequest =>
  request.auth.type === 'inherit' ? { ...request, auth: scope.auth ?? { type: 'none' } } : request;

/** Variables in precedence order: globals < collection < folders < environment (later wins). */
export const layerVariables = (globals: KeyValueItem[], scope: RequestScope, environment: KeyValueItem[]): KeyValueItem[] =>
  scope.variables.length ? [...globals, ...scope.variables, ...environment] : [...globals, ...environment];

export const findAncestorIds = (nodes: AnyNode[], nodeId: string): string[] => {
  const walk = (list: AnyNode[], trail: string[]): string[] | null => {
    for (const node of list) {
      if (node.id === nodeId) return trail;
      if (node.type !== 'request') {
        const found = walk(node.children, [...trail, node.id]);
        if (found) return found;
      }
    }
    return null;
  };
  return walk(nodes, []) ?? [];
};

/** Number of requests inside a node (recursively). A request counts as one. */
export const countRequests = (node: AnyNode): number =>
  node.type === 'request' ? 1 : node.children.reduce((sum, child) => sum + countRequests(child), 0);

export const updateNode = (workspace: Workspace, nodeId: string, updater: (node: AnyNode) => AnyNode): Workspace => {
  const update = (nodes: AnyNode[]): AnyNode[] =>
    nodes.map((node) => {
      if (node.id === nodeId) return updater(node);
      if (node.type !== 'request') return { ...node, children: update(node.children) as RequestNode[] };
      return node;
    });
  return { ...workspace, collections: update(workspace.collections) as Collection[] };
};

const removeFromTree = (nodes: AnyNode[], nodeId: string): AnyNode[] =>
  nodes
    .filter((node) => node.id !== nodeId)
    .map((node) => (node.type !== 'request' ? { ...node, children: removeFromTree(node.children, nodeId) as RequestNode[] } : node));

const requestIdsIn = (node: AnyNode): string[] => (node.type === 'request' ? [node.id] : node.children.flatMap(requestIdsIn));

export const deleteNode = (workspace: Workspace, nodeId: string): Workspace => {
  const next = { ...workspace, collections: removeFromTree(workspace.collections, nodeId) as Collection[] };
  if (!workspace.snapshots) return next;
  // Snapshots go with their request.
  const node = findNode(workspace, nodeId);
  const gone = new Set(node ? requestIdsIn(node) : []);
  return { ...next, snapshots: workspace.snapshots.filter((s) => !gone.has(s.request)) };
};

export const addNode = (workspace: Workspace, newNode: RequestNode | Collection, parentId?: string): Workspace => {
  if (!parentId) {
    if (newNode.type !== 'collection') throw new Error('Cannot add request or folder at root');
    return { ...workspace, collections: [...workspace.collections, newNode] };
  }
  const add = (nodes: AnyNode[]): AnyNode[] =>
    nodes.map((node) => {
      if (node.id === parentId && node.type !== 'request') return { ...node, children: [...node.children, newNode as RequestNode] };
      if (node.type !== 'request') return { ...node, children: add(node.children) as RequestNode[] };
      return node;
    });
  return { ...workspace, collections: add(workspace.collections) as Collection[] };
};

/** Deep copy with fresh ids (responses are history, so they are not copied). */
export const cloneWithNewIds = <T extends AnyNode>(node: T): T => {
  if (node.type === 'request') {
    return { ...structuredClone(node), id: uuidv4(), responses: [] } as T;
  }
  return { ...node, id: uuidv4(), children: node.children.map((c) => cloneWithNewIds(c)) } as T;
};

/** Insert a copy of `nodeId` right after it, named "<name> copy". Returns the new workspace and id. */
export const duplicateNode = (workspace: Workspace, nodeId: string): { workspace: Workspace; newId: string | null } => {
  let newId: string | null = null;
  const dup = (nodes: AnyNode[]): AnyNode[] => {
    const idx = nodes.findIndex((n) => n.id === nodeId);
    if (idx >= 0) {
      const copy = cloneWithNewIds(nodes[idx]);
      copy.name = getUniqueNodeName(nodes, `${nodes[idx].name} copy`);
      newId = copy.id;
      return [...nodes.slice(0, idx + 1), copy, ...nodes.slice(idx + 1)];
    }
    return nodes.map((n) => (n.type !== 'request' ? { ...n, children: dup(n.children) as RequestNode[] } : n));
  };
  const collections = dup(workspace.collections) as Collection[];
  return { workspace: { ...workspace, collections }, newId };
};

const containsId = (node: AnyNode, id: string): boolean =>
  node.id === id || (node.type !== 'request' && node.children.some((c) => containsId(c, id)));

/** Can `dragId` be dropped relative to `targetId` at `position`? */
export const canMoveNode = (workspace: Workspace, dragId: string, targetId: string, position: DropPosition): boolean => {
  if (dragId === targetId) return false;
  const drag = findNode(workspace, dragId);
  const target = findNode(workspace, targetId);
  if (!drag || !target) return false;
  if (containsId(drag, targetId)) return false; // never into own subtree
  if (drag.type === 'collection') return target.type === 'collection' && position !== 'inside';
  if (target.type === 'collection') return position === 'inside';
  if (position === 'inside') return target.type === 'folder';
  return true;
};

/** Move a node relative to another one. No-op when the move is invalid. */
export const moveNode = (workspace: Workspace, dragId: string, targetId: string, position: DropPosition): Workspace => {
  if (!canMoveNode(workspace, dragId, targetId, position)) return workspace;
  const drag = findNode(workspace, dragId)!;
  const without = removeFromTree(workspace.collections, dragId);

  const insert = (nodes: AnyNode[]): AnyNode[] => {
    const idx = nodes.findIndex((n) => n.id === targetId);
    if (idx >= 0) {
      const target = nodes[idx];
      if (position === 'inside' && target.type !== 'request') {
        const updated = { ...target, children: [...target.children, drag as RequestNode] };
        return [...nodes.slice(0, idx), updated, ...nodes.slice(idx + 1)];
      }
      const at = position === 'before' ? idx : idx + 1;
      return [...nodes.slice(0, at), drag, ...nodes.slice(at)];
    }
    return nodes.map((n) => (n.type !== 'request' ? { ...n, children: insert(n.children) as RequestNode[] } : n));
  };
  return { ...workspace, collections: insert(without) as Collection[] };
};
