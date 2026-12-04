/**
 * Shape checks for persisted data. Corrupted or foreign data (manual edits, old
 * versions, extensions) must not crash a workspace on every load.
 */
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

export const VALIDATORS: Record<string, (value: unknown) => boolean> = {
  apiWorkspace_v2: (v) => isObject(v) && Array.isArray(v.collections) && (v.environments === undefined || Array.isArray(v.environments)),
  apiLogs_v5: (v) => Array.isArray(v) && v.every((l) => isObject(l) && (l.mode === 'single' || l.mode === 'bulk')),
  apiTabs_v1: (v) => Array.isArray(v) && v.every((t) => isObject(t) && typeof t.id === 'string' && isObject(t.request)),
  bulkData_v1: (v) => Array.isArray(v) && v.every((row) => isObject(row) && Object.values(row).every((cell) => typeof cell === 'string')),
  bulkRequest_v1: (v) => isObject(v) && typeof v.url === 'string' && typeof v.method === 'string',
};

export const isValidStored = (key: string, value: unknown) => (VALIDATORS[key] ? VALIDATORS[key](value) : true);
