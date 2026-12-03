/* eslint-disable @typescript-eslint/no-explicit-any */
/** Pure data detection for the Visualize tab; kept apart so chart.js loads only when a chart renders. */

export interface Candidate {
  path: string;
  array: Record<string, any>[];
  labelKeys: string[];
  valueKeys: string[];
}


const analyze = (path: string, array: any[]): Candidate | null => {
  const rows = array.filter((r) => typeof r === 'object' && r !== null && !Array.isArray(r));
  if (rows.length < 1 || rows.length < array.length * 0.8) return null;
  const sample = rows.slice(0, 200);
  const keys = Array.from(new Set(sample.flatMap((r) => Object.keys(r))));
  const valueKeys = keys.filter((k) => sample.some((r) => typeof r[k] === 'number') && sample.every((r) => r[k] == null || typeof r[k] === 'number'));
  const labelKeys = keys.filter((k) => sample.every((r) => r[k] == null || typeof r[k] === 'string' || typeof r[k] === 'number'));
  if (valueKeys.length === 0) return null;
  return { path, array: rows, labelKeys, valueKeys };
};

/** Arrays of objects with at least one numeric field, at the root or one level down. */
export const findVisualizableData = (data: any): Candidate[] => {
  const out: Candidate[] = [];
  if (Array.isArray(data)) {
    const c = analyze('root', data);
    if (c) out.push(c);
  } else if (typeof data === 'object' && data !== null) {
    for (const key of Object.keys(data)) {
      if (Array.isArray(data[key])) {
        const c = analyze(key, data[key]);
        if (c) out.push(c);
      }
    }
  }
  return out;
};
