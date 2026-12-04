/**
 * Durable storage for SmartReq's large data (workspace, history, tabs, bulk data).
 *
 * IndexedDB lifts localStorage's ~5 MB cap. Because IndexedDB is async, everything
 * is read into an in-memory cache once at startup (`initStorage`, awaited before the
 * first render); reads are then synchronous and writes are debounced to IndexedDB
 * and flushed when the page is hidden. Small UI preferences stay in localStorage
 * (the theme must be readable before first paint).
 */

export const LARGE_KEYS = ['apiWorkspace_v2', 'apiLogs_v5', 'apiTabs_v1', 'bulkData_v1', 'bulkRequest_v1'] as const;
export type LargeKey = (typeof LARGE_KEYS)[number];
export const isLargeKey = (key: string): key is LargeKey => (LARGE_KEYS as readonly string[]).includes(key);

const DB_NAME = 'smartreq';
const STORE = 'kv';
const WRITE_DELAY_MS = 300;

type Backend = 'indexeddb' | 'localstorage';

const cache = new Map<string, unknown>();
const pending = new Map<string, ReturnType<typeof setTimeout>>();
let db: IDBDatabase | null = null;
let backend: Backend = 'localstorage';
let onWriteResult: (key: string, ok: boolean, error?: unknown) => void = () => {};

const req = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const openDb = (factory: IDBFactory) =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const open = factory.open(DB_NAME, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onsuccess = () => resolve(open.result);
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error('IndexedDB open blocked by another tab'));
  });

/** Register a callback for write success/failure (quota errors surface as one toast). */
export const setWriteListener = (fn: typeof onWriteResult) => {
  onWriteResult = fn;
};

export const storageBackend = () => backend;

/**
 * Load all large keys into memory. On first run, data saved by older versions in
 * localStorage is moved into IndexedDB (and removed from localStorage once stored).
 */
export const initStorage = async (factory: IDBFactory | undefined = globalThis.indexedDB, local: Storage | undefined = globalThis.localStorage) => {
  cache.clear();
  try {
    if (!factory) throw new Error('IndexedDB unavailable');
    db = await openDb(factory);
    backend = 'indexeddb';
    const tx = db.transaction(STORE, 'readonly');
    const store = tx.objectStore(STORE);
    for (const key of LARGE_KEYS) {
      const value = await req(store.get(key));
      if (value !== undefined) cache.set(key, value);
    }
    // Migrate legacy localStorage values that IndexedDB doesn't have yet.
    for (const key of LARGE_KEYS) {
      if (cache.has(key) || !local) continue;
      const raw = local.getItem(key);
      if (raw === null) continue;
      try {
        const value = JSON.parse(raw);
        await req(db.transaction(STORE, 'readwrite').objectStore(STORE).put(value, key));
        cache.set(key, value);
        local.removeItem(key);
      } catch {
        /* unparsable legacy value: leave it for read() to report */
      }
    }
  } catch {
    // Private modes and some embedded browsers block IndexedDB: fall back to localStorage.
    db = null;
    backend = 'localstorage';
    for (const key of LARGE_KEYS) {
      const raw = local?.getItem(key);
      if (raw == null) continue;
      try {
        cache.set(key, JSON.parse(raw));
      } catch {
        cache.set(key, raw);
      }
    }
  }
};

export const hasKey = (key: LargeKey) => cache.has(key);

/** Synchronous read from the startup cache. */
export const read = <T>(key: LargeKey): T | undefined => cache.get(key) as T | undefined;

const persist = async (key: LargeKey) => {
  pending.delete(key);
  const value = cache.get(key);
  try {
    if (backend === 'indexeddb' && db) {
      const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
      if (value === undefined) await req(store.delete(key));
      else await req(store.put(value, key));
    } else if (value === undefined) {
      globalThis.localStorage?.removeItem(key);
    } else {
      globalThis.localStorage?.setItem(key, JSON.stringify(value));
    }
    onWriteResult(key, true);
  } catch (error) {
    onWriteResult(key, false, error);
  }
};

/** Update the cache now; write to disk shortly after (coalescing rapid edits). */
export const write = (key: LargeKey, value: unknown) => {
  cache.set(key, value);
  clearTimeout(pending.get(key));
  pending.set(
    key,
    setTimeout(() => void persist(key), WRITE_DELAY_MS)
  );
};

/** Write everything pending immediately (page hide, tests). */
export const flush = async () => {
  const keys = [...pending.keys()] as LargeKey[];
  keys.forEach((k) => clearTimeout(pending.get(k)));
  await Promise.all(keys.map((k) => persist(k)));
};

/**
 * Direct (uncached) IndexedDB entries for things that aren't app state: the synced
 * folder handle (structured-cloneable) and the last-synced file snapshot.
 */
export const readMeta = async <T>(key: string): Promise<T | undefined> => {
  if (!db) return undefined;
  try {
    return (await req(db.transaction(STORE, 'readonly').objectStore(STORE).get(`meta:${key}`))) as T | undefined;
  } catch {
    return undefined;
  }
};

export const writeMeta = async (key: string, value: unknown) => {
  if (!db) return;
  const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
  if (value === undefined) await req(store.delete(`meta:${key}`));
  else await req(store.put(value, `meta:${key}`));
};

/** Keep an unreadable value aside (never silently destroy user data). */
export const stashCorrupt = async (key: string, value: unknown) => {
  const name = `corrupt:${key}:${new Date().toISOString()}`;
  try {
    if (backend === 'indexeddb' && db) await req(db.transaction(STORE, 'readwrite').objectStore(STORE).put(value, name));
    else globalThis.localStorage?.setItem(name, typeof value === 'string' ? value : JSON.stringify(value));
  } catch {
    /* best effort */
  }
  return name;
};

/** Remove all SmartReq data: IndexedDB, localStorage and the in-memory cache. */
export const clearAll = async () => {
  pending.forEach((t) => clearTimeout(t));
  pending.clear();
  cache.clear();
  if (db) await req(db.transaction(STORE, 'readwrite').objectStore(STORE).clear());
  globalThis.localStorage?.clear();
};

/** Approximate bytes used by this origin (IndexedDB + localStorage), when the browser reports it. */
export const estimateUsage = async (): Promise<number | null> => {
  try {
    const est = await navigator.storage?.estimate?.();
    return est?.usage ?? null;
  } catch {
    return null;
  }
};

if (typeof window !== 'undefined') {
  // Don't lose debounced writes when the tab is closed or backgrounded.
  window.addEventListener('pagehide', () => void flush());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') void flush();
  });
}
