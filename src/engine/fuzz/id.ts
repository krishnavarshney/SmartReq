/** Replay ids: `42:users-create:17` is seed, request and case. `17.1.3` keeps only changes 1 and 3 of case 17. */
import { slugify } from '../../storage/fileFormat';
import type { Collection, RequestNode } from '../../types';

export interface ReplayId {
  seed: number;
  key: string;
  n: number;
  /** 0-based positions of the changes to keep. Undefined keeps them all. */
  keep?: number[];
}

export const MAX_SEED = 2 ** 31 - 1;

export const formatId = ({ seed, key, n, keep }: ReplayId) => `${seed}:${key}:${n}${keep ? keep.map((i) => `.${i + 1}`).join('') : ''}`;

export const parseId = (text: string): ReplayId | null => {
  const m = /^(\d{1,10}):([^:\s]+):(\d{1,6})((?:\.\d{1,3})*)$/.exec(text.trim());
  if (!m || Number(m[1]) > MAX_SEED) return null;
  const keep = m[4] ? m[4].slice(1).split('.').map((i) => Number(i) - 1) : undefined;
  return keep?.some((i) => i < 0) ? null : { seed: Number(m[1]), key: m[2], n: Number(m[3]), ...(keep ? { keep } : {}) };
};

/** Every request's stable name, by request id: collection, folders and request, `-2` when two are the same. */
export const requestKeys = (collections: Collection[]): Map<string, string> => {
  const keys = new Map<string, string>();
  const used = new Set<string>();
  const walk = (nodes: RequestNode[], trail: string[]) =>
    nodes.forEach((n) => {
      const path = [...trail, n.name];
      if (n.type === 'folder') return walk(n.children, path);
      const base = path.map((p) => slugify(p)).filter(Boolean).join('-') || 'request';
      let key = base;
      for (let i = 2; used.has(key); i++) key = `${base}-${i}`;
      used.add(key);
      keys.set(n.id, key);
    });
  collections.forEach((c) => walk(c.children, [c.name]));
  return keys;
};
