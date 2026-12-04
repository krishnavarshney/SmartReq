/* eslint-disable @typescript-eslint/no-explicit-any */
/** Pure data detection for the Visualize tab; kept apart so chart.js loads only when a chart renders. */

/** Value key that means "count the rows in each label group" instead of plotting a field. */
export const COUNT_KEY = '__count';

export interface Candidate {
  /** Where the data lives, e.g. `root`, `data.items`, `address`. */
  path: string;
  /**
   * rows:    an array of objects (plot a field, or count rows per group)
   * numbers: an array of numbers (plot by index)
   * values:  an array of strings or booleans (count each value)
   * fields:  one object's numeric fields side by side
   */
  kind: 'rows' | 'numbers' | 'values' | 'fields';
  array: Record<string, any>[];
  /** Fields usable as the x axis when plotting values. */
  labelKeys: string[];
  /** Numeric fields. Empty when only counting makes sense. */
  valueKeys: string[];
  /** Low-cardinality fields worth counting by (status, type, active…). */
  groupKeys: string[];
}

const MAX_DEPTH = 4;
const MAX_CANDIDATES = 24;
const isPlainObject = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v);

const groupable = (values: unknown[]) => {
  const present = values.filter((v) => v != null && v !== '');
  if (present.length === 0 || !present.every((v) => typeof v === 'string' || typeof v === 'boolean')) return false;
  const distinct = new Set(present.map(String)).size;
  // Counting is only interesting when values repeat and there aren't too many groups.
  return distinct <= 30 && distinct < present.length;
};

const analyzeArray = (path: string, array: any[]): Candidate | null => {
  if (array.length === 0) return null;
  if (array.every((v) => typeof v === 'number' && isFinite(v))) {
    return { path, kind: 'numbers', array: array.map((value, index) => ({ index, value })), labelKeys: ['index'], valueKeys: ['value'], groupKeys: [] };
  }
  if (array.every((v) => typeof v === 'string' || typeof v === 'boolean')) {
    if (!groupable(array)) return null;
    return { path, kind: 'values', array: array.map((value) => ({ value: String(value) })), labelKeys: ['value'], valueKeys: [], groupKeys: ['value'] };
  }
  const rows = array.filter(isPlainObject);
  if (rows.length < 1 || rows.length < array.length * 0.8) return null;
  const sample = rows.slice(0, 500);
  const keys = Array.from(new Set(sample.flatMap((r) => Object.keys(r))));
  const valueKeys = keys.filter((k) => sample.some((r) => typeof r[k] === 'number') && sample.every((r) => r[k] == null || typeof r[k] === 'number'));
  const labelKeys = keys.filter((k) => sample.every((r) => r[k] == null || typeof r[k] === 'string' || typeof r[k] === 'number' || typeof r[k] === 'boolean'));
  const groupKeys = keys.filter((k) => groupable(sample.map((r) => r[k])));
  if (valueKeys.length === 0 && groupKeys.length === 0) return null;
  return { path, kind: 'rows', array: rows, labelKeys, valueKeys, groupKeys };
};

const analyzeObject = (path: string, obj: Record<string, any>): Candidate | null => {
  const numeric = Object.entries(obj).filter(([k, v]) => typeof v === 'number' && isFinite(v) && !/^(id|.*_id|.*Id)$/.test(k));
  if (numeric.length < 2) return null;
  return { path, kind: 'fields', array: numeric.map(([field, value]) => ({ field, value })), labelKeys: ['field'], valueKeys: ['value'], groupKeys: [] };
};

const RANK: Record<Candidate['kind'], number> = { rows: 0, numbers: 1, fields: 2, values: 3 };

/**
 * Everything in a JSON body that can be charted, best first: arrays of objects
 * (plotted or counted), arrays of numbers, objects with several numeric fields,
 * and lists of repeating strings. Searches a few levels deep (`data.items`).
 */
export const findVisualizableData = (data: any): Candidate[] => {
  const out: Candidate[] = [];
  const visit = (value: any, path: string, depth: number) => {
    if (out.length >= MAX_CANDIDATES || depth > MAX_DEPTH) return;
    if (Array.isArray(value)) {
      const c = analyzeArray(path, value);
      if (c) out.push(c);
      // Look inside the first element for nested collections (e.g. orders[0].items) only when the array itself wasn't usable.
      if (!c && isPlainObject(value[0])) visit(value[0], `${path}[0]`, depth + 1);
      return;
    }
    if (!isPlainObject(value)) return;
    const c = analyzeObject(path, value);
    if (c) out.push(c);
    for (const [key, child] of Object.entries(value)) {
      if (typeof child === 'object' && child !== null) visit(child, path === 'root' ? key : `${path}.${key}`, depth + 1);
    }
  };
  visit(data, 'root', 0);
  // Stable sort keeps document order within each kind.
  return out.map((c, i) => ({ c, i })).sort((a, b) => RANK[a.c.kind] - RANK[b.c.kind] || (b.c.valueKeys.length > 0 ? 1 : 0) - (a.c.valueKeys.length > 0 ? 1 : 0) || a.i - b.i).map((x) => x.c);
};

/** Count rows per value of `key`, most frequent first. */
export const countBy = (rows: Record<string, any>[], key: string): { label: string; count: number }[] => {
  const counts = new Map<string, number>();
  for (const r of rows) {
    const label = r[key] == null || r[key] === '' ? '(empty)' : String(r[key]);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts.entries()].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
};
