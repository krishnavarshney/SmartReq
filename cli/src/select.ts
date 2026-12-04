/**
 * Pick what to run. A selector is a path of names (or slugs) separated by "/":
 * "Users" runs a collection, "Users/Admin" a folder in it, "Users/Admin/Delete user"
 * one request. Matching ignores case.
 */
import { slugify } from '../../src/storage/fileFormat';
import type { Collection, Flow, KeyValueItem, RequestItem, RequestNode, Workspace } from '../../src/types';
import { UsageError } from './errors';

export interface SelectedRequest {
  /** Collection, folders and request name, for reports. */
  path: string[];
  item: RequestItem;
  collectionId: string;
  /** Variables for this request when its collection or folders define some (else the run's own). */
  variables?: KeyValueItem[];
}

const same = (name: string, want: string) => name.toLowerCase() === want.toLowerCase() || slugify(name) === slugify(want);

const flatten = (nodes: RequestNode[], prefix: string[], collectionId: string, out: SelectedRequest[]) => {
  for (const n of nodes) {
    if (n.type === 'request') out.push({ path: [...prefix, n.name], item: n, collectionId });
    else flatten(n.children, [...prefix, n.name], collectionId, out);
  }
  return out;
};

const describe = (c: Collection) => `"${c.name}"`;

export const selectRequests = (ws: Workspace, selectors: string[]): SelectedRequest[] => {
  if (ws.collections.length === 0) throw new UsageError('This workspace has no collections.');
  if (selectors.length === 0) return ws.collections.flatMap((c) => flatten(c.children, [c.name], c.id, []));

  const picked: SelectedRequest[] = [];
  const seen = new Set<string>();
  for (const selector of selectors) {
    const parts = selector.split('/').map((p) => p.trim()).filter(Boolean);
    if (!parts.length) continue;
    const collection = ws.collections.find((c) => same(c.name, parts[0]));
    if (!collection) {
      throw new UsageError(`No collection named "${parts[0]}". Collections: ${ws.collections.map(describe).join(', ')}.`);
    }
    let nodes: RequestNode[] = collection.children;
    const trail = [collection.name];
    let found: SelectedRequest[] | null = null;
    for (let i = 1; i < parts.length; i++) {
      const node = nodes.find((n) => same(n.name, parts[i]));
      if (!node) {
        const here = nodes.map((n) => `"${n.name}"`).join(', ') || 'nothing';
        throw new UsageError(`"${parts[i]}" not found in ${trail.join(' / ')}. It contains: ${here}.`);
      }
      if (node.type === 'request') {
        if (i !== parts.length - 1) throw new UsageError(`"${node.name}" is a request, not a folder (in "${selector}").`);
        found = [{ path: [...trail, node.name], item: node, collectionId: collection.id }];
        break;
      }
      trail.push(node.name);
      nodes = node.children;
    }
    for (const r of found ?? flatten(nodes, trail, collection.id, [])) {
      if (seen.has(r.item.id)) continue;
      seen.add(r.item.id);
      picked.push(r);
    }
  }
  if (!picked.length) throw new UsageError(`Nothing to run: ${selectors.join(', ')} has no requests.`);
  return picked;
};

export const selectFlows = (ws: Workspace, names: string[]): Flow[] => {
  const flows = ws.flows ?? [];
  if (!flows.length) throw new UsageError('This workspace has no flows.');
  if (!names.length) return flows;
  return names.map((name) => {
    const flow = flows.find((f) => same(f.name, name));
    if (!flow) throw new UsageError(`No flow named "${name}". Flows: ${flows.map((f) => `"${f.name}"`).join(', ')}.`);
    return flow;
  });
};

/** Every request in the workspace by id, for flow steps that point at saved requests. */
export const indexRequests = (ws: Workspace) => {
  const map = new Map<string, RequestItem>();
  const walk = (nodes: RequestNode[]) => nodes.forEach((n) => (n.type === 'request' ? map.set(n.id, n) : walk(n.children)));
  ws.collections.forEach((c) => walk(c.children));
  return map;
};
