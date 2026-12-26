/** The shape of a JSON value (path to types), and what changed between two of them. */

const kind = (v: unknown) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v === 'number' ? (Number.isInteger(v) ? 'integer' : 'number') : typeof v);

/** Path → type for every field. Arrays are described by their elements merged together. */
export const shapeOf = (value: unknown, path = '$', out = new Map<string, Set<string>>(), depth = 0): Map<string, Set<string>> => {
  const add = (p: string, t: string) => (out.get(p) ?? out.set(p, new Set()).get(p)!).add(t);
  add(path, kind(value));
  if (depth > 12) return out;
  if (Array.isArray(value)) value.slice(0, 50).forEach((item) => shapeOf(item, `${path}[]`, out, depth + 1));
  else if (value && typeof value === 'object') for (const [k, v] of Object.entries(value)) shapeOf(v, `${path}.${k}`, out, depth + 1);
  return out;
};

export const parseBody = (body: unknown) => {
  if (typeof body !== 'string') return body;
  try {
    return JSON.parse(body);
  } catch {
    return undefined;
  }
};

/** Breaking (removed / type changed) and additive (new field) differences between two JSON bodies. */
export const compareShapes = (before: unknown, after: unknown) => {
  const a = shapeOf(before);
  const b = shapeOf(after);
  const breaking: string[] = [];
  const added: string[] = [];
  // integer → number is widening, and null alongside a type usually means "optional".
  const norm = (types: Set<string>) => new Set([...types].map((t) => (t === 'integer' ? 'number' : t)).filter((t) => t !== 'null'));
  for (const [path, types] of a) {
    const now = b.get(path);
    if (!now) {
      // Only report the top-most missing path, not every field under it.
      const parent = [...a.keys()].find((p) => p !== path && path.startsWith(p) && /^[.[]/.test(path.slice(p.length)) && !b.has(p));
      if (!parent) breaking.push(`${path} was removed`);
      continue;
    }
    const was = norm(types);
    const is = norm(now);
    if (!was.size || !is.size) continue;
    const lost = [...was].filter((t) => !is.has(t));
    if (lost.length) breaking.push(`${path} changed type: ${[...was].join('|')} → ${[...is].join('|')}`);
  }
  for (const path of b.keys()) {
    if (a.has(path)) continue;
    const parent = [...b.keys()].find((p) => p !== path && path.startsWith(p) && /^[.[]/.test(path.slice(p.length)) && !a.has(p));
    if (!parent) added.push(`${path} is new`);
  }
  return { breaking, added };
};
