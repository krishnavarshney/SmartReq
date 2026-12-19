/**
 * Durable storage for SmartReq's large data (workspace, history, tabs, bulk data).
 *
 * IndexedDB lifts localStorage's ~5 MB cap. Version 2 normalizes storage into
 * four object stores (`kv`, `tabs`, `logs`, `responses`):
 * - Critical startup reads (`apiWorkspace_v2`, `tabs`, `meta:vault`) execute in
 *   parallel before first render.
 * - Non-critical data (`logs`, `bulkData_v1`, `bulkRequest_v1`) can be deferred
 *   until accessed or hydrated after first paint.
 * - Tabs and logs persist as individual records (O(1) per edit, open, close,
 *   send, or delete) rather than rewriting monolithic arrays.
 * - Response bodies are stored once in `responses` keyed by `responseId` and
 *   garbage-collected when no tab, log, or saved request node references them.
 */

import { v4 as uuidv4 } from 'uuid';
import type { ApiResponse, LogEntry, RequestNode, SingleRequestLog, Tab, Workspace } from '../types';

export const LARGE_KEYS = ['apiWorkspace_v2', 'apiLogs_v5', 'apiTabs_v1', 'bulkData_v1', 'bulkRequest_v1'] as const;
export type LargeKey = (typeof LARGE_KEYS)[number];
export const isLargeKey = (key: string): key is LargeKey => (LARGE_KEYS as readonly string[]).includes(key);

export const DB_NAME = 'smartreq';
export const DB_VERSION = 2;
export const STORE_KV = 'kv';
export const STORE_TABS = 'tabs';
export const STORE_LOGS = 'logs';
export const STORE_RESPONSES = 'responses';

const WRITE_DELAY_MS = 300;
const DEFAULT_HISTORY_LIMIT = 500;

type Backend = 'indexeddb' | 'localstorage';

interface StoredTab extends Tab {
  _order?: number;
}

interface ResponseRecord {
  id: string;
  body: unknown;
}

export interface InitStorageOptions {
  /** Skip reading logs, bulkData_v1, and bulkRequest_v1 during startup; load lazily instead. */
  deferNonCritical?: boolean;
}

const cache = new Map<string, unknown>();
const metaCache = new Map<string, unknown>();
const pending = new Map<string, ReturnType<typeof setTimeout>>();
const pendingTabs = new Map<string, { timer: ReturnType<typeof setTimeout>; tab: Tab; order: number }>();
const inFlight = new Set<Promise<unknown>>();

const responseCache = new Map<string, unknown>();
const persistedResponseIds = new Set<string>();
const tabOrderMap = new Map<string, number>();

let tabsCache: Tab[] = [];
let logsCache: LogEntry[] = [];
let logsLoaded = false;
let logsLoadPromise: Promise<LogEntry[]> | null = null;
let workspaceResponseIds = new Set<string>();
let localRef: Storage | undefined = globalThis.localStorage;

let db: IDBDatabase | null = null;
let backend: Backend = 'localstorage';
let onWriteResult: (key: string, ok: boolean, error?: unknown) => void = () => {};

const track = <T>(p: Promise<T>): Promise<T> => {
  inFlight.add(p);
  void p.finally(() => inFlight.delete(p));
  return p;
};

const req = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const txDone = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction aborted'));
  });

const openDb = (factory: IDBFactory): Promise<{ database: IDBDatabase; upgradedFromV1: boolean }> =>
  new Promise((resolve, reject) => {
    let upgradedFromV1 = false;
    const open = factory.open(DB_NAME, DB_VERSION);
    open.onupgradeneeded = (event) => {
      const database = open.result;
      if (event.oldVersion === 1) upgradedFromV1 = true;
      if (!database.objectStoreNames.contains(STORE_KV)) {
        database.createObjectStore(STORE_KV);
      }
      if (!database.objectStoreNames.contains(STORE_TABS)) {
        database.createObjectStore(STORE_TABS, { keyPath: 'id' });
      }
      if (!database.objectStoreNames.contains(STORE_LOGS)) {
        const logsStore = database.createObjectStore(STORE_LOGS, { keyPath: 'id' });
        logsStore.createIndex('timestamp', 'timestamp', { unique: false });
        logsStore.createIndex('requestId', 'requestId', { unique: false });
      }
      if (!database.objectStoreNames.contains(STORE_RESPONSES)) {
        database.createObjectStore(STORE_RESPONSES, { keyPath: 'id' });
      }
    };
    open.onsuccess = () => {
      const database = open.result;
      database.onversionchange = () => {
        database.close();
        if (db === database) {
          db = null;
          pending.forEach((t) => clearTimeout(t));
          pending.clear();
          pendingTabs.forEach((entry) => clearTimeout(entry.timer));
          pendingTabs.clear();
        }
      };
      resolve({ database, upgradedFromV1 });
    };
    open.onerror = () => reject(open.error);
    open.onblocked = () => reject(new Error('IndexedDB open blocked by another tab'));
  });

/* ------------------------------------------------------------------ */
/* Response deduplication, dehydration, hydration & garbage collection */
/* ------------------------------------------------------------------ */

const stripBody = (response: ApiResponse, responseId?: string): ApiResponse => {
  const { body: _body, ...rest } = response;
  return (responseId ? { ...rest, responseId } : rest) as ApiResponse;
};

const dehydrateResponse = (response: ApiResponse, extracted: ResponseRecord[], knownId?: string): ApiResponse => {
  if (!response || typeof response !== 'object') return response;
  const id = response.responseId ?? knownId;
  if (id) {
    if (response.body !== undefined) {
      responseCache.set(id, response.body);
      if (!persistedResponseIds.has(id)) {
        extracted.push({ id, body: response.body });
        persistedResponseIds.add(id);
      }
    }
    return stripBody(response, id);
  }
  if (response.body === undefined) return response;
  const newId = uuidv4();
  responseCache.set(newId, response.body);
  extracted.push({ id: newId, body: response.body });
  persistedResponseIds.add(newId);
  return stripBody(response, newId);
};

const dehydrateLog = (log: LogEntry, extracted: ResponseRecord[], idMap?: Map<number, string>): LogEntry => {
  if (!log || typeof log !== 'object') return log;
  if (log.mode === 'single' && log.response) {
    const existingId = idMap?.get(log.id);
    const response = dehydrateResponse(log.response, extracted, existingId);
    if (idMap && response.responseId) idMap.set(log.id, response.responseId);
    return { ...log, response };
  }
  if (log.mode === 'bulk' && Array.isArray(log.results)) {
    return {
      ...log,
      results: log.results.map((r) => (r?.response ? { ...r, response: dehydrateResponse(r.response, extracted) } : r)),
    };
  }
  return log;
};

const dehydrateTab = (tab: Tab, order: number, extracted: ResponseRecord[]): StoredTab => {
  const base: StoredTab = { ...tab, _order: order };
  if (tab.latestResponse) {
    base.latestResponse = dehydrateResponse(tab.latestResponse, extracted);
  }
  return base;
};

const stripTabOrder = (tab: StoredTab): Tab => {
  const { _order: _o, ...rest } = tab;
  return rest;
};

const dehydrateNodes = (nodes: RequestNode[], extracted: ResponseRecord[], idMap?: Map<number, string>): RequestNode[] =>
  nodes.map((node) => {
    if (node.type === 'folder') {
      return { ...node, children: dehydrateNodes(node.children, extracted, idMap) };
    }
    if (!Array.isArray(node.responses) || node.responses.length === 0) return node;
    return {
      ...node,
      responses: node.responses.map((entry) => dehydrateLog(entry, extracted, idMap) as SingleRequestLog),
    };
  });

const dehydrateWorkspace = (ws: Workspace, extracted: ResponseRecord[], idMap?: Map<number, string>): Workspace => {
  if (!ws || typeof ws !== 'object' || !Array.isArray(ws.collections)) return ws;
  return {
    ...ws,
    collections: ws.collections.map((col) => ({
      ...col,
      children: Array.isArray(col.children) ? dehydrateNodes(col.children, extracted, idMap) : [],
    })),
  };
};

const collectLogResponseIds = (log: LogEntry | undefined, out: Set<string>) => {
  if (!log || typeof log !== 'object') return;
  if (log.mode === 'single' && log.response?.responseId) {
    out.add(log.response.responseId);
  } else if (log.mode === 'bulk' && Array.isArray(log.results)) {
    for (const r of log.results) {
      if (r?.response?.responseId) out.add(r.response.responseId);
    }
  }
};

const collectNodesResponseIds = (nodes: RequestNode[] | undefined, out: Set<string>) => {
  if (!Array.isArray(nodes)) return;
  for (const node of nodes) {
    if (node.type === 'folder') {
      collectNodesResponseIds(node.children, out);
    } else if (Array.isArray(node.responses)) {
      for (const entry of node.responses) collectLogResponseIds(entry, out);
    }
  }
};

const collectWorkspaceResponseIds = (ws: unknown, out: Set<string>) => {
  if (!ws || typeof ws !== 'object' || !Array.isArray((ws as Workspace).collections)) return;
  for (const col of (ws as Workspace).collections) {
    collectNodesResponseIds(col.children, out);
  }
};

const sortLogsNewestFirst = (logs: LogEntry[]): LogEntry[] =>
  [...logs].sort((a, b) => {
    const ta = typeof a?.timestamp === 'string' ? Date.parse(a.timestamp) : 0;
    const tb = typeof b?.timestamp === 'string' ? Date.parse(b.timestamp) : 0;
    if (tb !== ta && !Number.isNaN(tb) && !Number.isNaN(ta)) return tb - ta;
    return (b?.id ?? 0) - (a?.id ?? 0);
  });

/**
 * Register a response body once in the deduplicated `responses` store and attach
 * its `responseId` to the returned `ApiResponse`. The body stays on the returned
 * object in memory so immediate UI rendering is synchronous.
 */
export const registerResponseBody = (response: ApiResponse): ApiResponse => {
  if (!response || typeof response !== 'object') return response;
  const id = response.responseId ?? (response.body !== undefined ? uuidv4() : undefined);
  if (!id) return response;
  if (response.body !== undefined) {
    responseCache.set(id, response.body);
    if (backend === 'indexeddb' && db && !persistedResponseIds.has(id)) {
      persistedResponseIds.add(id);
      const database = db;
      const body = response.body;
      void track(
        (async () => {
          try {
            const tx = database.transaction(STORE_RESPONSES, 'readwrite');
            await req(tx.objectStore(STORE_RESPONSES).put({ id, body }));
            await txDone(tx);
          } catch (error) {
            persistedResponseIds.delete(id);
            onWriteResult('responses', false, error);
          }
        })()
      );
    }
  }
  return response.responseId === id ? response : { ...response, responseId: id };
};

/** Synchronously check the in-memory response body cache. */
export const getCachedResponseBody = (responseId: string): { found: boolean; body: unknown } => {
  if (responseCache.has(responseId)) return { found: true, body: responseCache.get(responseId) };
  return { found: false, body: undefined };
};

/** Load a response body by `responseId` from memory or IndexedDB's `responses` store. */
export const loadResponseBody = async (responseId: string): Promise<unknown> => {
  if (responseCache.has(responseId)) return responseCache.get(responseId);
  if (backend !== 'indexeddb' || !db) return undefined;
  try {
    const rec = (await req(db.transaction(STORE_RESPONSES, 'readonly').objectStore(STORE_RESPONSES).get(responseId))) as ResponseRecord | undefined;
    if (rec !== undefined) {
      responseCache.set(responseId, rec.body);
      persistedResponseIds.add(responseId);
      return rec.body;
    }
  } catch {
    /* fall through */
  }
  return undefined;
};

/** Ensure `response.body` is populated (synchronously if inline/cached, otherwise from IDB). */
export const hydrateResponse = async (response: ApiResponse): Promise<ApiResponse> => {
  if (!response || response.body !== undefined || !response.responseId) return response;
  const body = await loadResponseBody(response.responseId);
  return { ...response, body };
};

/** Ensure all response bodies inside a SingleRequestLog or BulkRunLog are populated. */
export const hydrateLog = async <T extends LogEntry>(log: T): Promise<T> => {
  if (!log) return log;
  if (log.mode === 'single') {
    if (!log.response || log.response.body !== undefined || !log.response.responseId) return log;
    return { ...log, response: await hydrateResponse(log.response) };
  }
  if (log.mode === 'bulk' && Array.isArray(log.results)) {
    const missingIds = new Set<string>();
    for (const r of log.results) {
      if (r?.response && r.response.body === undefined && r.response.responseId && !responseCache.has(r.response.responseId)) {
        missingIds.add(r.response.responseId);
      }
    }
    if (missingIds.size > 0 && backend === 'indexeddb' && db) {
      try {
        const tx = db.transaction(STORE_RESPONSES, 'readonly');
        const store = tx.objectStore(STORE_RESPONSES);
        const ids = [...missingIds];
        const records = (await Promise.all(ids.map((id) => req(store.get(id))))) as (ResponseRecord | undefined)[];
        for (let i = 0; i < ids.length; i++) {
          if (records[i] !== undefined) {
            responseCache.set(ids[i], records[i]!.body);
            persistedResponseIds.add(ids[i]);
          }
        }
      } catch {
        /* best effort */
      }
    }
    return {
      ...log,
      results: log.results.map((r) => {
        if (!r?.response || r.response.body !== undefined || !r.response.responseId) return r;
        const body = responseCache.get(r.response.responseId);
        return { ...r, response: { ...r.response, body } };
      }),
    };
  }
  return log;
};

/**
 * Garbage-collect unreferenced `responses` records.
 * Pass `candidateIds` for targeted O(1) GC, or omit to sweep all unreferenced keys.
 */
export const gcResponses = (candidateIds?: Iterable<string>): Promise<number> => {
  if (backend !== 'indexeddb' || !db) return Promise.resolve(0);
  const candidates = candidateIds ? new Set(candidateIds) : null;
  if (candidates && candidates.size === 0) return Promise.resolve(0);
  const database = db;

  return track(
    (async () => {
      try {
        const referenced = new Set<string>();
        for (const tab of tabsCache) {
          if (tab.latestResponse?.responseId) referenced.add(tab.latestResponse.responseId);
        }
        collectWorkspaceResponseIds(cache.get('apiWorkspace_v2'), referenced);

        if (logsLoaded) {
          for (const log of logsCache) collectLogResponseIds(log, referenced);
        } else {
          const allLogs = (await req(database.transaction(STORE_LOGS, 'readonly').objectStore(STORE_LOGS).getAll())) as LogEntry[];
          for (const log of allLogs) collectLogResponseIds(log, referenced);
        }

        let toDelete: string[];
        if (candidates) {
          toDelete = [...candidates].filter((id) => !referenced.has(id));
        } else {
          const allKeys = (await req(database.transaction(STORE_RESPONSES, 'readonly').objectStore(STORE_RESPONSES).getAllKeys())) as string[];
          toDelete = allKeys.filter((id) => !referenced.has(id));
        }

        if (toDelete.length === 0) return 0;
        const tx = database.transaction(STORE_RESPONSES, 'readwrite');
        const store = tx.objectStore(STORE_RESPONSES);
        await Promise.all(toDelete.map((id) => req(store.delete(id))));
        await txDone(tx);
        for (const id of toDelete) {
          responseCache.delete(id);
          persistedResponseIds.delete(id);
        }
        return toDelete.length;
      } catch {
        return 0;
      }
    })()
  );
};

/* ------------------------------------------------------------------ */
/* V1 -> V2 Migration                                                  */
/* ------------------------------------------------------------------ */

const migrateV1ToV2 = async (database: IDBDatabase) => {
  const readTx = database.transaction(STORE_KV, 'readonly');
  const kvRead = readTx.objectStore(STORE_KV);
  const [rawWs, rawTabs, rawLogs] = await Promise.all([
    req(kvRead.get('apiWorkspace_v2')) as Promise<Workspace | undefined>,
    req(kvRead.get('apiTabs_v1')) as Promise<Tab[] | undefined>,
    req(kvRead.get('apiLogs_v5')) as Promise<LogEntry[] | undefined>,
  ]);

  const extracted: ResponseRecord[] = [];
  const logIdToResponseId = new Map<number, string>();

  const migratedLogs = Array.isArray(rawLogs) ? rawLogs.map((l) => dehydrateLog(l, extracted, logIdToResponseId)) : [];
  const migratedWs = rawWs ? dehydrateWorkspace(rawWs, extracted, logIdToResponseId) : undefined;

  // Match tab latestResponse to already-extracted responses where possible to avoid duplicating on migration.
  const latestByRequestId = new Map<string, ApiResponse>();
  for (const l of migratedLogs) {
    if (l.mode === 'single' && l.requestId && l.response?.responseId && !latestByRequestId.has(l.requestId)) {
      latestByRequestId.set(l.requestId, l.response);
    }
  }
  const migratedTabs = Array.isArray(rawTabs)
    ? rawTabs.map((tab, index) => {
        if (tab.latestResponse && !tab.latestResponse.responseId && tab.originalRequestId) {
          const match = latestByRequestId.get(tab.originalRequestId);
          if (
            match?.responseId &&
            match.status === tab.latestResponse.status &&
            match.duration === tab.latestResponse.duration &&
            match.statusText === tab.latestResponse.statusText
          ) {
            return dehydrateTab({ ...tab, latestResponse: { ...tab.latestResponse, responseId: match.responseId } }, index, extracted);
          }
        }
        return dehydrateTab(tab, index, extracted);
      })
    : [];

  const writeTx = database.transaction([STORE_KV, STORE_TABS, STORE_LOGS, STORE_RESPONSES], 'readwrite');
  const kvStore = writeTx.objectStore(STORE_KV);
  const tabsStore = writeTx.objectStore(STORE_TABS);
  const logsStore = writeTx.objectStore(STORE_LOGS);
  const respStore = writeTx.objectStore(STORE_RESPONSES);

  const ops: Promise<unknown>[] = [];
  for (const rec of extracted) ops.push(req(respStore.put(rec)));
  for (const tab of migratedTabs) {
    if (tab && typeof tab.id === 'string') ops.push(req(tabsStore.put(tab)));
  }
  for (const log of migratedLogs) {
    if (log && typeof log.id === 'number') ops.push(req(logsStore.put(log)));
  }
  if (migratedWs !== undefined) ops.push(req(kvStore.put(migratedWs, 'apiWorkspace_v2')));
  if (rawTabs !== undefined) ops.push(req(kvStore.delete('apiTabs_v1')));
  if (rawLogs !== undefined) ops.push(req(kvStore.delete('apiLogs_v5')));

  await Promise.all(ops);
  await txDone(writeTx);
};

/* ------------------------------------------------------------------ */
/* Public lifecycle & startup                                          */
/* ------------------------------------------------------------------ */

/** Register a callback for write success/failure (quota errors surface as one toast). */
export const setWriteListener = (fn: typeof onWriteResult) => {
  onWriteResult = fn;
};

export const storageBackend = () => backend;

const migrateLocalKey = async (database: IDBDatabase, local: Storage | undefined, key: LargeKey): Promise<boolean> => {
  if (!local) return false;
  const raw = local.getItem(key);
  if (raw === null) return false;
  try {
    const parsed = JSON.parse(raw);
    const extracted: ResponseRecord[] = [];
    if (key === 'apiTabs_v1' && Array.isArray(parsed)) {
      const migrated = (parsed as Tab[]).map((t, i) => dehydrateTab(t, i, extracted));
      const tx = database.transaction([STORE_TABS, STORE_RESPONSES], 'readwrite');
      const tabsStore = tx.objectStore(STORE_TABS);
      const respStore = tx.objectStore(STORE_RESPONSES);
      await Promise.all([
        ...extracted.map((r) => req(respStore.put(r))),
        ...migrated.filter((t) => t && typeof t.id === 'string').map((t) => req(tabsStore.put(t))),
      ]);
      await txDone(tx);
      tabsCache = migrated.map(stripTabOrder);
      tabOrderMap.clear();
      migrated.forEach((t, i) => tabOrderMap.set(t.id, t._order ?? i));
      if (tabsCache.length > 0) cache.set('apiTabs_v1', tabsCache);
      local.removeItem(key);
      return true;
    }
    if (key === 'apiLogs_v5' && Array.isArray(parsed)) {
      const migrated = sortLogsNewestFirst((parsed as LogEntry[]).map((l) => dehydrateLog(l, extracted)));
      const tx = database.transaction([STORE_LOGS, STORE_RESPONSES], 'readwrite');
      const logsStore = tx.objectStore(STORE_LOGS);
      const respStore = tx.objectStore(STORE_RESPONSES);
      await Promise.all([
        ...extracted.map((r) => req(respStore.put(r))),
        ...migrated.filter((l) => l && typeof l.id === 'number').map((l) => req(logsStore.put(l))),
      ]);
      await txDone(tx);
      logsCache = migrated;
      logsLoaded = true;
      if (logsCache.length > 0) cache.set('apiLogs_v5', logsCache);
      local.removeItem(key);
      return true;
    }
    if (key === 'apiWorkspace_v2') {
      const migrated = dehydrateWorkspace(parsed as Workspace, extracted);
      const tx = database.transaction(extracted.length ? [STORE_KV, STORE_RESPONSES] : STORE_KV, 'readwrite');
      const ops: Promise<unknown>[] = [req(tx.objectStore(STORE_KV).put(migrated, key))];
      if (extracted.length) {
        const respStore = tx.objectStore(STORE_RESPONSES);
        for (const r of extracted) ops.push(req(respStore.put(r)));
      }
      await Promise.all(ops);
      await txDone(tx);
      cache.set(key, migrated);
      workspaceResponseIds = new Set<string>();
      collectWorkspaceResponseIds(migrated, workspaceResponseIds);
      local.removeItem(key);
      return true;
    }
    const tx = database.transaction(STORE_KV, 'readwrite');
    await req(tx.objectStore(STORE_KV).put(parsed, key));
    await txDone(tx);
    cache.set(key, parsed);
    local.removeItem(key);
    return true;
  } catch {
    /* unparsable legacy value: leave it for read() to report */
    return false;
  }
};

/**
 * Initialize storage and load startup state into memory in parallel.
 * Pass `{ deferNonCritical: true }` on app startup to read only `apiWorkspace_v2`,
 * `tabs`, and `meta:vault` before first render and defer `logs`, `bulkData_v1`,
 * and `bulkRequest_v1` until accessed or hydrated after first paint.
 */
/**
 * v1's monolithic tab/log blobs still in kv mean the v1->v2 migration never committed:
 * v2 never writes those keys there, and the migration deletes them in the same
 * transaction that writes the new records. The upgrade event that normally triggers it
 * fires only once, so without this a failed migration would strand the user's tabs and
 * history forever. Run it now and start over; once it commits the keys are gone, so this
 * can't loop. If it throws, initStorage's localStorage fallback applies as before.
 */
const finishV1Migration = async (
  database: IDBDatabase,
  factory: IDBFactory,
  local: Storage | undefined,
  options: InitStorageOptions
): Promise<void> => {
  await migrateV1ToV2(database);
  return initStorage(factory, local, options);
};

export const initStorage = async (
  factory: IDBFactory | undefined = globalThis.indexedDB,
  local: Storage | undefined = globalThis.localStorage,
  options: InitStorageOptions = {}
) => {
  const { deferNonCritical = false } = options;

  pending.forEach((t) => clearTimeout(t));
  pending.clear();
  pendingTabs.forEach((entry) => clearTimeout(entry.timer));
  pendingTabs.clear();
  cache.clear();
  metaCache.clear();
  responseCache.clear();
  persistedResponseIds.clear();
  tabOrderMap.clear();
  tabsCache = [];
  logsCache = [];
  logsLoaded = false;
  logsLoadPromise = null;
  workspaceResponseIds = new Set<string>();
  localRef = local;

  if (db) {
    try {
      db.close();
    } catch {
      /* ignore */
    }
    db = null;
  }

  try {
    if (!factory) throw new Error('IndexedDB unavailable');
    const { database, upgradedFromV1 } = await openDb(factory);
    db = database;
    backend = 'indexeddb';

    if (upgradedFromV1) {
      await migrateV1ToV2(database);
    }

    if (deferNonCritical) {
      // Single concurrent readonly phase: only critical startup stores.
      const tx = database.transaction([STORE_KV, STORE_TABS], 'readonly');
      const kvStore = tx.objectStore(STORE_KV);
      const tabsStore = tx.objectStore(STORE_TABS);
      const [wsValue, rawTabs, vaultValue, v1TabsKey, v1LogsKey] = await Promise.all([
        req(kvStore.get('apiWorkspace_v2')),
        req(tabsStore.getAll()) as Promise<StoredTab[]>,
        req(kvStore.get('meta:vault')),
        req(kvStore.getKey('apiTabs_v1')),
        req(kvStore.getKey('apiLogs_v5')),
      ]);
      if (v1TabsKey !== undefined || v1LogsKey !== undefined) return finishV1Migration(database, factory, local, options);
      metaCache.set('vault', vaultValue);
      if (wsValue !== undefined) {
        cache.set('apiWorkspace_v2', wsValue);
        collectWorkspaceResponseIds(wsValue, workspaceResponseIds);
      }
      if (rawTabs.length > 0) {
        const sorted = [...rawTabs].sort((a, b) => (a._order ?? Number.MAX_SAFE_INTEGER) - (b._order ?? Number.MAX_SAFE_INTEGER));
        tabsCache = sorted.map(stripTabOrder);
        sorted.forEach((t, i) => tabOrderMap.set(t.id, t._order ?? i));
        cache.set('apiTabs_v1', tabsCache);
      }
      // Migrate critical legacy localStorage keys if IndexedDB doesn't have them yet.
      if (!cache.has('apiWorkspace_v2')) await migrateLocalKey(database, local, 'apiWorkspace_v2');
      if (tabsCache.length === 0) await migrateLocalKey(database, local, 'apiTabs_v1');
    } else {
      // Full parallel load (used by tests and callers expecting synchronous reads of all keys).
      const tx = database.transaction([STORE_KV, STORE_TABS, STORE_LOGS], 'readonly');
      const kvStore = tx.objectStore(STORE_KV);
      const tabsStore = tx.objectStore(STORE_TABS);
      const logsStore = tx.objectStore(STORE_LOGS);
      const [wsValue, rawTabs, rawLogs, bulkDataValue, bulkRequestValue, vaultValue, v1TabsKey, v1LogsKey] = await Promise.all([
        req(kvStore.get('apiWorkspace_v2')),
        req(tabsStore.getAll()) as Promise<StoredTab[]>,
        req(logsStore.getAll()) as Promise<LogEntry[]>,
        req(kvStore.get('bulkData_v1')),
        req(kvStore.get('bulkRequest_v1')),
        req(kvStore.get('meta:vault')),
        req(kvStore.getKey('apiTabs_v1')),
        req(kvStore.getKey('apiLogs_v5')),
      ]);
      if (v1TabsKey !== undefined || v1LogsKey !== undefined) return finishV1Migration(database, factory, local, options);
      metaCache.set('vault', vaultValue);
      if (wsValue !== undefined) {
        cache.set('apiWorkspace_v2', wsValue);
        collectWorkspaceResponseIds(wsValue, workspaceResponseIds);
      }
      if (rawTabs.length > 0) {
        const sorted = [...rawTabs].sort((a, b) => (a._order ?? Number.MAX_SAFE_INTEGER) - (b._order ?? Number.MAX_SAFE_INTEGER));
        tabsCache = sorted.map(stripTabOrder);
        sorted.forEach((t, i) => tabOrderMap.set(t.id, t._order ?? i));
        cache.set('apiTabs_v1', tabsCache);
      }
      logsCache = sortLogsNewestFirst(rawLogs);
      logsLoaded = true;
      if (logsCache.length > 0) cache.set('apiLogs_v5', logsCache);
      if (bulkDataValue !== undefined) cache.set('bulkData_v1', bulkDataValue);
      if (bulkRequestValue !== undefined) cache.set('bulkRequest_v1', bulkRequestValue);

      for (const key of LARGE_KEYS) {
        if (cache.has(key)) continue;
        await migrateLocalKey(database, local, key);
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
    const storedTabs = cache.get('apiTabs_v1');
    if (Array.isArray(storedTabs)) {
      tabsCache = storedTabs as Tab[];
      tabsCache.forEach((t, i) => tabOrderMap.set(t.id, i));
    }
    const storedLogs = cache.get('apiLogs_v5');
    if (Array.isArray(storedLogs)) {
      logsCache = storedLogs as LogEntry[];
    }
    logsLoaded = true;
  }
};

export const hasKey = (key: LargeKey) => cache.has(key);

/** Synchronous read from the in-memory cache. */
export const read = <T>(key: LargeKey): T | undefined => cache.get(key) as T | undefined;

/** Read a deferred KV key (`bulkData_v1` or `bulkRequest_v1`) on demand. */
export const loadDeferredKey = async <T>(key: 'bulkData_v1' | 'bulkRequest_v1'): Promise<T | undefined> => {
  if (cache.has(key)) return cache.get(key) as T | undefined;
  if (backend !== 'indexeddb' || !db) return undefined;
  try {
    const val = await req(db.transaction(STORE_KV, 'readonly').objectStore(STORE_KV).get(key));
    if (val !== undefined) {
      cache.set(key, val);
      return val as T;
    }
    if (await migrateLocalKey(db, localRef, key)) {
      return cache.get(key) as T | undefined;
    }
  } catch {
    /* ignore */
  }
  return undefined;
};

/* ------------------------------------------------------------------ */
/* Normalized per-record tab operations                                */
/* ------------------------------------------------------------------ */

export const readTabs = (): Tab[] | undefined => (cache.has('apiTabs_v1') ? (cache.get('apiTabs_v1') as Tab[]) : undefined);

export const getTabOrder = (tabId: string): number | undefined => tabOrderMap.get(tabId);

const persistTabRecord = async (tab: Tab, order: number) => {
  pendingTabs.delete(tab.id);
  try {
    if (backend === 'indexeddb') {
      if (!db) return;
      const extracted: ResponseRecord[] = [];
      const stored = dehydrateTab(tab, order, extracted);
      const stores = extracted.length ? [STORE_TABS, STORE_RESPONSES] : [STORE_TABS];
      const tx = db.transaction(stores, 'readwrite');
      const ops: Promise<unknown>[] = [req(tx.objectStore(STORE_TABS).put(stored))];
      if (extracted.length) {
        const respStore = tx.objectStore(STORE_RESPONSES);
        for (const r of extracted) ops.push(req(respStore.put(r)));
      }
      await Promise.all(ops);
      await txDone(tx);
    } else {
      globalThis.localStorage?.setItem('apiTabs_v1', JSON.stringify(tabsCache));
    }
    onWriteResult('apiTabs_v1', true);
  } catch (error) {
    onWriteResult('apiTabs_v1', false, error);
  }
};

/** Persist a single tab record (debounced O(1) write). */
export const writeTab = (tab: Tab, order?: number) => {
  const resolvedOrder = order ?? tabOrderMap.get(tab.id) ?? (tabOrderMap.size ? Math.max(...tabOrderMap.values()) + 1 : 0);
  tabOrderMap.set(tab.id, resolvedOrder);
  const idx = tabsCache.findIndex((t) => t.id === tab.id);
  if (idx >= 0) tabsCache = tabsCache.map((t, i) => (i === idx ? tab : t));
  else tabsCache = [...tabsCache, tab];
  cache.set('apiTabs_v1', tabsCache);

  const existing = pendingTabs.get(tab.id);
  if (existing) clearTimeout(existing.timer);
  const timer = setTimeout(() => void track(persistTabRecord(tab, resolvedOrder)), WRITE_DELAY_MS);
  pendingTabs.set(tab.id, { timer, tab, order: resolvedOrder });
};

/** Delete a single tab record (O(1) delete) and GC its response if unreferenced. */
export const deleteTab = (tabId: string) => {
  const existing = pendingTabs.get(tabId);
  if (existing) {
    clearTimeout(existing.timer);
    pendingTabs.delete(tabId);
  }
  const removed = tabsCache.find((t) => t.id === tabId);
  tabsCache = tabsCache.filter((t) => t.id !== tabId);
  tabOrderMap.delete(tabId);
  if (tabsCache.length > 0) cache.set('apiTabs_v1', tabsCache);
  else cache.delete('apiTabs_v1');

  const droppedResponseId = removed?.latestResponse?.responseId;
  if (backend === 'indexeddb') {
    if (!db) return;
    const database = db;
    void track(
      (async () => {
        try {
          const tx = database.transaction(STORE_TABS, 'readwrite');
          await req(tx.objectStore(STORE_TABS).delete(tabId));
          await txDone(tx);
          onWriteResult('apiTabs_v1', true);
          if (droppedResponseId) await gcResponses([droppedResponseId]);
        } catch (error) {
          onWriteResult('apiTabs_v1', false, error);
        }
      })()
    );
  } else {
    try {
      globalThis.localStorage?.setItem('apiTabs_v1', JSON.stringify(tabsCache));
      onWriteResult('apiTabs_v1', true);
    } catch (error) {
      onWriteResult('apiTabs_v1', false, error);
    }
  }
};

/** Delete multiple tab records in a single transaction and GC dropped responses. */
export const deleteTabs = (tabIds: string[]) => {
  if (tabIds.length === 0) return;
  const idSet = new Set(tabIds);
  const droppedResponseIds: string[] = [];
  for (const id of tabIds) {
    const existing = pendingTabs.get(id);
    if (existing) {
      clearTimeout(existing.timer);
      pendingTabs.delete(id);
    }
    tabOrderMap.delete(id);
  }
  for (const t of tabsCache) {
    if (idSet.has(t.id) && t.latestResponse?.responseId) droppedResponseIds.push(t.latestResponse.responseId);
  }
  tabsCache = tabsCache.filter((t) => !idSet.has(t.id));
  if (tabsCache.length > 0) cache.set('apiTabs_v1', tabsCache);
  else cache.delete('apiTabs_v1');

  if (backend === 'indexeddb') {
    if (!db) return;
    const database = db;
    void track(
      (async () => {
        try {
          const tx = database.transaction(STORE_TABS, 'readwrite');
          const store = tx.objectStore(STORE_TABS);
          await Promise.all(tabIds.map((id) => req(store.delete(id))));
          await txDone(tx);
          onWriteResult('apiTabs_v1', true);
          if (droppedResponseIds.length) await gcResponses(droppedResponseIds);
        } catch (error) {
          onWriteResult('apiTabs_v1', false, error);
        }
      })()
    );
  } else {
    try {
      globalThis.localStorage?.setItem('apiTabs_v1', JSON.stringify(tabsCache));
      onWriteResult('apiTabs_v1', true);
    } catch (error) {
      onWriteResult('apiTabs_v1', false, error);
    }
  }
};

/* ------------------------------------------------------------------ */
/* Normalized per-record log operations & lazy loading                 */
/* ------------------------------------------------------------------ */

export const isLogsLoaded = () => logsLoaded;

/** Lazily load all logs from the `logs` store (newest first). */
export const loadLogs = (): Promise<LogEntry[]> => {
  if (logsLoaded) return Promise.resolve([...logsCache]);
  if (logsLoadPromise) return logsLoadPromise;
  if (backend !== 'indexeddb' || !db) {
    logsLoaded = true;
    return Promise.resolve([...logsCache]);
  }
  const database = db;
  logsLoadPromise = track(
    (async () => {
      try {
        const raw = (await req(database.transaction(STORE_LOGS, 'readonly').objectStore(STORE_LOGS).getAll())) as LogEntry[];
        if (raw.length === 0 && logsCache.length === 0) {
          await migrateLocalKey(database, localRef, 'apiLogs_v5');
        }
        // Merge any logs added while lazy load was in flight.
        const byId = new Map<number, LogEntry>();
        for (const l of raw) if (l && typeof l.id === 'number') byId.set(l.id, l);
        for (const l of logsCache) if (l && typeof l.id === 'number') byId.set(l.id, l);
        logsCache = sortLogsNewestFirst([...byId.values()]);
        logsLoaded = true;
        if (logsCache.length > 0) cache.set('apiLogs_v5', logsCache);
        return [...logsCache];
      } finally {
        logsLoadPromise = null;
      }
    })()
  );
  return logsLoadPromise;
};

/** Add a single log entry (O(1) write), pruning oldest entries beyond `limit` and GCing responses. */
export const addLogRecord = (log: LogEntry, limit = DEFAULT_HISTORY_LIMIT): Promise<void> => {
  const combined = [log, ...logsCache.filter((l) => l.id !== log.id)];
  const kept = combined.slice(0, limit);
  const pruned = combined.slice(limit);
  logsCache = kept;
  cache.set('apiLogs_v5', logsCache);

  if (backend !== 'indexeddb') {
    try {
      globalThis.localStorage?.setItem('apiLogs_v5', JSON.stringify(logsCache));
      onWriteResult('apiLogs_v5', true);
    } catch (error) {
      onWriteResult('apiLogs_v5', false, error);
    }
    return Promise.resolve();
  }
  if (!db) return Promise.resolve();

  const database = db;
  return track(
    (async () => {
      try {
        const extracted: ResponseRecord[] = [];
        const dehydrated = dehydrateLog(log, extracted);
        const stores = extracted.length ? [STORE_LOGS, STORE_RESPONSES] : [STORE_LOGS];
        const tx = database.transaction(stores, 'readwrite');
        const logsStore = tx.objectStore(STORE_LOGS);
        const ops: Promise<unknown>[] = [req(logsStore.put(dehydrated))];
        if (extracted.length) {
          const respStore = tx.objectStore(STORE_RESPONSES);
          for (const r of extracted) ops.push(req(respStore.put(r)));
        }

        const droppedResponseIds = new Set<string>();
        if (logsLoaded) {
          for (const old of pruned) {
            ops.push(req(logsStore.delete(old.id)));
            collectLogResponseIds(old, droppedResponseIds);
          }
        } else {
          // If logs aren't loaded yet, check total count via index and prune only oldest keys beyond limit.
          const count = await req(logsStore.count());
          if (count > limit) {
            const excess = count - limit;
            const tsIndex = logsStore.index('timestamp');
            await new Promise<void>((resolve, reject) => {
              let removed = 0;
              const cursorReq = tsIndex.openCursor(null, 'next');
              cursorReq.onsuccess = () => {
                const cursor = cursorReq.result;
                if (!cursor || removed >= excess) {
                  resolve();
                  return;
                }
                const oldLog = cursor.value as LogEntry;
                if (oldLog.id !== log.id) {
                  collectLogResponseIds(oldLog, droppedResponseIds);
                  cursor.delete();
                  removed += 1;
                }
                cursor.continue();
              };
              cursorReq.onerror = () => reject(cursorReq.error);
            });
          }
        }

        await Promise.all(ops);
        await txDone(tx);
        onWriteResult('apiLogs_v5', true);
        if (droppedResponseIds.size > 0) await gcResponses(droppedResponseIds);
      } catch (error) {
        onWriteResult('apiLogs_v5', false, error);
      }
    })()
  );
};

/** Delete a single log entry (O(1) delete) and GC its unreferenced response(s). */
export const deleteLogRecord = (logId: number): Promise<void> => {
  const existing = logsCache.find((l) => l.id === logId);
  logsCache = logsCache.filter((l) => l.id !== logId);
  if (logsCache.length > 0) cache.set('apiLogs_v5', logsCache);
  else cache.delete('apiLogs_v5');

  if (backend !== 'indexeddb') {
    try {
      globalThis.localStorage?.setItem('apiLogs_v5', JSON.stringify(logsCache));
      onWriteResult('apiLogs_v5', true);
    } catch (error) {
      onWriteResult('apiLogs_v5', false, error);
    }
    return Promise.resolve();
  }
  if (!db) return Promise.resolve();

  const database = db;
  return track(
    (async () => {
      try {
        const droppedIds = new Set<string>();
        if (existing) {
          collectLogResponseIds(existing, droppedIds);
        } else {
          const onDisk = (await req(database.transaction(STORE_LOGS, 'readonly').objectStore(STORE_LOGS).get(logId))) as LogEntry | undefined;
          collectLogResponseIds(onDisk, droppedIds);
        }
        const tx = database.transaction(STORE_LOGS, 'readwrite');
        await req(tx.objectStore(STORE_LOGS).delete(logId));
        await txDone(tx);
        onWriteResult('apiLogs_v5', true);
        if (droppedIds.size > 0) await gcResponses(droppedIds);
      } catch (error) {
        onWriteResult('apiLogs_v5', false, error);
      }
    })()
  );
};

/** Clear all log entries and GC unreferenced responses. */
export const clearLogRecords = (): Promise<void> => {
  logsCache = [];
  logsLoaded = true;
  cache.delete('apiLogs_v5');

  if (backend !== 'indexeddb') {
    try {
      globalThis.localStorage?.setItem('apiLogs_v5', '[]');
      onWriteResult('apiLogs_v5', true);
    } catch (error) {
      onWriteResult('apiLogs_v5', false, error);
    }
    return Promise.resolve();
  }
  if (!db) return Promise.resolve();

  const database = db;
  return track(
    (async () => {
      try {
        const tx = database.transaction(STORE_LOGS, 'readwrite');
        await req(tx.objectStore(STORE_LOGS).clear());
        await txDone(tx);
        onWriteResult('apiLogs_v5', true);
        await gcResponses();
      } catch (error) {
        onWriteResult('apiLogs_v5', false, error);
      }
    })()
  );
};

/* ------------------------------------------------------------------ */
/* Key-value persistence (`apiWorkspace_v2`, `bulkData_v1`, etc.)      */
/* ------------------------------------------------------------------ */

const persist = async (key: LargeKey) => {
  pending.delete(key);
  const value = cache.get(key);
  try {
    if (backend === 'indexeddb') {
      if (!db) return;
      if (key === 'apiTabs_v1') {
        const tabs = Array.isArray(value) ? (value as Tab[]) : [];
        const extracted: ResponseRecord[] = [];
        const storedTabs = tabs.map((t, i) => dehydrateTab(t, i, extracted));
        tabsCache = tabs;
        tabOrderMap.clear();
        storedTabs.forEach((t, i) => tabOrderMap.set(t.id, t._order ?? i));
        const stores = extracted.length ? [STORE_TABS, STORE_RESPONSES] : [STORE_TABS];
        const tx = db.transaction(stores, 'readwrite');
        const tabsStore = tx.objectStore(STORE_TABS);
        const ops: Promise<unknown>[] = [req(tabsStore.clear())];
        if (extracted.length) {
          const respStore = tx.objectStore(STORE_RESPONSES);
          for (const r of extracted) ops.push(req(respStore.put(r)));
        }
        for (const t of storedTabs) {
          if (t && typeof t.id === 'string') ops.push(req(tabsStore.put(t)));
        }
        await Promise.all(ops);
        await txDone(tx);
      } else if (key === 'apiLogs_v5') {
        const logs = Array.isArray(value) ? (value as LogEntry[]) : [];
        const extracted: ResponseRecord[] = [];
        const storedLogs = logs.map((l) => dehydrateLog(l, extracted));
        logsCache = logs;
        logsLoaded = true;
        const stores = extracted.length ? [STORE_LOGS, STORE_RESPONSES] : [STORE_LOGS];
        const tx = db.transaction(stores, 'readwrite');
        const logsStore = tx.objectStore(STORE_LOGS);
        const ops: Promise<unknown>[] = [req(logsStore.clear())];
        if (extracted.length) {
          const respStore = tx.objectStore(STORE_RESPONSES);
          for (const r of extracted) ops.push(req(respStore.put(r)));
        }
        for (const l of storedLogs) {
          if (l && typeof l.id === 'number') ops.push(req(logsStore.put(l)));
        }
        await Promise.all(ops);
        await txDone(tx);
      } else if (key === 'apiWorkspace_v2') {
        if (value === undefined) {
          const dropped = [...workspaceResponseIds];
          workspaceResponseIds = new Set<string>();
          const tx = db.transaction(STORE_KV, 'readwrite');
          await req(tx.objectStore(STORE_KV).delete(key));
          await txDone(tx);
          if (dropped.length) await gcResponses(dropped);
        } else {
          const extracted: ResponseRecord[] = [];
          const dehydrated = dehydrateWorkspace(value as Workspace, extracted);
          const nextIds = new Set<string>();
          collectWorkspaceResponseIds(dehydrated, nextIds);
          const dropped = [...workspaceResponseIds].filter((id) => !nextIds.has(id));
          workspaceResponseIds = nextIds;

          const stores = extracted.length ? [STORE_KV, STORE_RESPONSES] : [STORE_KV];
          const tx = db.transaction(stores, 'readwrite');
          const ops: Promise<unknown>[] = [req(tx.objectStore(STORE_KV).put(dehydrated, key))];
          if (extracted.length) {
            const respStore = tx.objectStore(STORE_RESPONSES);
            for (const r of extracted) ops.push(req(respStore.put(r)));
          }
          await Promise.all(ops);
          await txDone(tx);
          if (dropped.length) await gcResponses(dropped);
        }
      } else {
        const tx = db.transaction(STORE_KV, 'readwrite');
        const store = tx.objectStore(STORE_KV);
        if (value === undefined) await req(store.delete(key));
        else await req(store.put(value, key));
        await txDone(tx);
      }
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
    setTimeout(() => void track(persist(key)), WRITE_DELAY_MS)
  );
};

/** Write everything pending immediately (page hide, tests). */
export const flush = async () => {
  const keys = [...pending.keys()] as LargeKey[];
  keys.forEach((k) => clearTimeout(pending.get(k)));
  const tabEntries = [...pendingTabs.values()];
  tabEntries.forEach((entry) => clearTimeout(entry.timer));
  pendingTabs.clear();

  await Promise.all([
    ...keys.map((k) => persist(k)),
    ...tabEntries.map((entry) => persistTabRecord(entry.tab, entry.order)),
  ]);
  if (inFlight.size > 0) {
    await Promise.all([...inFlight]);
  }
};

/**
 * Direct IndexedDB entries for things that aren't app state: the secrets vault,
 * synced folder handle (structured-cloneable), and last-synced file snapshot.
 */
export const readMeta = async <T>(key: string): Promise<T | undefined> => {
  if (metaCache.has(key)) return metaCache.get(key) as T | undefined;
  if (!db) return undefined;
  try {
    const val = (await req(db.transaction(STORE_KV, 'readonly').objectStore(STORE_KV).get(`meta:${key}`))) as T | undefined;
    metaCache.set(key, val);
    return val;
  } catch {
    return undefined;
  }
};

export const writeMeta = async (key: string, value: unknown) => {
  metaCache.set(key, value);
  if (!db) return;
  const tx = db.transaction(STORE_KV, 'readwrite');
  const store = tx.objectStore(STORE_KV);
  if (value === undefined) await req(store.delete(`meta:${key}`));
  else await req(store.put(value, `meta:${key}`));
  await txDone(tx);
};

/** Keep an unreadable value aside (never silently destroy user data). */
export const stashCorrupt = async (key: string, value: unknown) => {
  const name = `corrupt:${key}:${new Date().toISOString()}`;
  try {
    if (backend === 'indexeddb') {
      if (!db) return name;
      const tx = db.transaction(STORE_KV, 'readwrite');
      await req(tx.objectStore(STORE_KV).put(value, name));
      await txDone(tx);
    } else {
      globalThis.localStorage?.setItem(name, typeof value === 'string' ? value : JSON.stringify(value));
    }
  } catch {
    /* best effort */
  }
  return name;
};

/** Remove all SmartReq data: IndexedDB (all stores), localStorage, and in-memory caches. */
export const clearAll = async () => {
  pending.forEach((t) => clearTimeout(t));
  pending.clear();
  pendingTabs.forEach((entry) => clearTimeout(entry.timer));
  pendingTabs.clear();
  cache.clear();
  metaCache.clear();
  responseCache.clear();
  persistedResponseIds.clear();
  tabOrderMap.clear();
  tabsCache = [];
  logsCache = [];
  logsLoaded = true;
  workspaceResponseIds = new Set<string>();
  if (db) {
    const tx = db.transaction([STORE_KV, STORE_TABS, STORE_LOGS, STORE_RESPONSES], 'readwrite');
    await Promise.all([
      req(tx.objectStore(STORE_KV).clear()),
      req(tx.objectStore(STORE_TABS).clear()),
      req(tx.objectStore(STORE_LOGS).clear()),
      req(tx.objectStore(STORE_RESPONSES).clear()),
    ]);
    await txDone(tx);
  }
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
