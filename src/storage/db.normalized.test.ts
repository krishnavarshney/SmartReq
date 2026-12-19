import { describe, it, expect, beforeEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import {
  DB_NAME,
  DB_VERSION,
  STORE_KV,
  STORE_LOGS,
  STORE_RESPONSES,
  STORE_TABS,
  addLogRecord,
  clearLogRecords,
  deleteLogRecord,
  deleteTab,
  flush,
  hydrateLog,
  hydrateResponse,
  initStorage,
  isLogsLoaded,
  loadDeferredKey,
  loadLogs,
  read,
  readMeta,
  readTabs,
  registerResponseBody,
  write,
  writeMeta,
  writeTab,
} from './db';
import { createDefaultRequest } from '../utils/collection';
import type { ApiResponse, BulkRunLog, LogEntry, SingleRequestLog, Tab, Workspace } from '../types';

class MemoryStorage implements Storage {
  private m = new Map<string, string>();
  get length() {
    return this.m.size;
  }
  clear() {
    this.m.clear();
  }
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  key(i: number) {
    return [...this.m.keys()][i] ?? null;
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
  setItem(k: string, v: string) {
    this.m.set(k, String(v));
  }
}

const idbReq = <T>(r: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const makeResponse = (idx: number, bodySize = 2048): ApiResponse => ({
  status: 200,
  statusText: 'OK',
  headers: { 'content-type': 'application/json' },
  body: { index: idx, payload: 'x'.repeat(bodySize) },
  duration: 42 + (idx % 10),
  size: { headers: 32, body: bodySize, total: bodySize + 32 },
});

const makeSingleLog = (id: number, requestId?: string, bodySize = 2048): SingleRequestLog => ({
  id,
  mode: 'single',
  requestId,
  originalRequest: { ...createDefaultRequest(), url: `https://api.example.com/items/${id}` },
  request: {
    method: 'GET',
    url: `https://api.example.com/items/${id}`,
    headers: [],
    body: undefined,
    settings: { sslVerification: true, followRedirects: true },
  },
  response: makeResponse(id, bodySize),
  timestamp: new Date(1_700_000_000_000 + id * 1000).toISOString(),
});

const makeTab = (id: string, latestResponse?: ApiResponse, originalRequestId?: string): Tab => ({
  id,
  name: `Tab ${id}`,
  request: { ...createDefaultRequest(), url: `https://api.example.com/tabs/${id}` },
  isDirty: false,
  originalRequestId,
  latestResponse,
});

const makeWorkspace = (savedResponses: SingleRequestLog[]): Workspace => ({
  id: 'ws-1',
  name: 'Benchmark Workspace',
  collections: [
    {
      id: 'col-1',
      type: 'collection',
      name: 'API',
      children: [
        {
          id: 'req-1',
          type: 'request',
          name: 'Get Item',
          request: { ...createDefaultRequest(), url: 'https://api.example.com/items/1' },
          responses: savedResponses,
        },
      ],
    },
  ],
  globals: [],
  environments: [],
  activeEnvironmentId: null,
  flows: [],
});

const openRawDb = (factory: IDBFactory, version?: number) =>
  new Promise<IDBDatabase>((resolve, reject) => {
    const req = version !== undefined ? factory.open(DB_NAME, version) : factory.open(DB_NAME);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const byteSize = (value: unknown) => new TextEncoder().encode(JSON.stringify(value)).length;

/** Instrument an IDBFactory to count transactions, store puts/deletes/gets, and serialized bytes. */
const instrumentFactory = (factory: IDBFactory) => {
  const stats = {
    readTransactions: 0,
    writeTransactions: 0,
    readsByStore: {} as Record<string, number>,
    putsByStore: {} as Record<string, number>,
    deletesByStore: {} as Record<string, number>,
    writtenBytes: 0,
    storesTouchedInRead: new Set<string>(),
    reset() {
      this.readTransactions = 0;
      this.writeTransactions = 0;
      this.readsByStore = {};
      this.putsByStore = {};
      this.deletesByStore = {};
      this.writtenBytes = 0;
      this.storesTouchedInRead.clear();
    },
  };

  const wrapStore = (store: IDBObjectStore, storeName: string) => {
    const origGet = store.get.bind(store);
    const origGetAll = store.getAll.bind(store);
    const origPut = store.put.bind(store);
    const origDelete = store.delete.bind(store);

    store.get = ((key: IDBValidKey | IDBKeyRange) => {
      stats.readsByStore[storeName] = (stats.readsByStore[storeName] ?? 0) + 1;
      stats.storesTouchedInRead.add(storeName);
      return origGet(key);
    }) as typeof store.get;

    store.getAll = ((...args: Parameters<typeof store.getAll>) => {
      stats.readsByStore[storeName] = (stats.readsByStore[storeName] ?? 0) + 1;
      stats.storesTouchedInRead.add(storeName);
      return origGetAll(...args);
    }) as typeof store.getAll;

    store.put = ((value: unknown, key?: IDBValidKey) => {
      stats.putsByStore[storeName] = (stats.putsByStore[storeName] ?? 0) + 1;
      stats.writtenBytes += byteSize(value);
      return key !== undefined ? origPut(value, key) : origPut(value);
    }) as typeof store.put;

    store.delete = ((key: IDBValidKey | IDBKeyRange) => {
      stats.deletesByStore[storeName] = (stats.deletesByStore[storeName] ?? 0) + 1;
      return origDelete(key);
    }) as typeof store.delete;

    return store;
  };

  const wrappedFactory = Object.create(factory) as IDBFactory;
  wrappedFactory.open = ((name: string, version?: number) => {
    const openReq = version !== undefined ? factory.open(name, version) : factory.open(name);
    const wrapDb = (database: IDBDatabase) => {
      const origTx = database.transaction.bind(database);
      database.transaction = ((storeNames: string | Iterable<string>, mode?: IDBTransactionMode, options?: IDBTransactionOptions) => {
        const tx = origTx(storeNames, mode, options);
        if (mode === 'readwrite') stats.writeTransactions += 1;
        else stats.readTransactions += 1;
        const origObjectStore = tx.objectStore.bind(tx);
        tx.objectStore = ((storeName: string) => wrapStore(origObjectStore(storeName), storeName)) as typeof tx.objectStore;
        return tx;
      }) as typeof database.transaction;
    };

    openReq.addEventListener('success', () => {
      wrapDb(openReq.result);
    });
    return openReq;
  }) as IDBFactory['open'];

  return { factory: wrappedFactory, stats };
};

describe('normalized IndexedDB v2 storage', () => {
  let idb: IDBFactory;
  let local: MemoryStorage;

  beforeEach(() => {
    idb = new IDBFactory();
    local = new MemoryStorage();
    (globalThis as { localStorage?: Storage }).localStorage = local;
  });

  it('migrates pre-populated v1 IndexedDB blobs and legacy localStorage keys into v2 stores and survives reload', async () => {
    // Seed a real version 1 IndexedDB database with monolithic kv blobs.
    const log1 = makeSingleLog(1001, 'req-1', 1024);
    const log2 = makeSingleLog(1002, 'req-1', 1024);
    const v1Workspace = makeWorkspace([log2, log1]);
    const v1Tabs = [makeTab('tab-1', log2.response, 'req-1'), makeTab('tab-2', makeResponse(99, 512))];
    const v1Logs: LogEntry[] = [log2, log1];

    await new Promise<void>((resolve, reject) => {
      const open = idb.open(DB_NAME, 1);
      open.onupgradeneeded = () => {
        open.result.createObjectStore(STORE_KV);
      };
      open.onsuccess = async () => {
        const database = open.result;
        const tx = database.transaction(STORE_KV, 'readwrite');
        const kv = tx.objectStore(STORE_KV);
        kv.put(v1Workspace, 'apiWorkspace_v2');
        kv.put(v1Tabs, 'apiTabs_v1');
        kv.put(v1Logs, 'apiLogs_v5');
        kv.put({ v: 1, names: ['token'] }, 'meta:vault');
        tx.oncomplete = () => {
          database.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      open.onerror = () => reject(open.error);
    });

    // Also seed a legacy localStorage key that v1 IDB did not contain.
    local.setItem('bulkData_v1', JSON.stringify([{ user: 'alice' }, { user: 'bob' }]));

    // Open with v2 startup (deferred non-critical) -> triggers v1->v2 migration.
    await initStorage(idb, local, { deferNonCritical: true });

    // Verify critical stores loaded immediately and vault was prefetched.
    expect(read<Workspace>('apiWorkspace_v2')?.id).toBe('ws-1');
    expect(readTabs()?.map((t) => t.id)).toEqual(['tab-1', 'tab-2']);
    expect(await readMeta<{ names: string[] }>('vault')).toEqual({ v: 1, names: ['token'] });

    // Verify v2 schema and normalized records directly in IndexedDB.
    const rawDb = await openRawDb(idb, DB_VERSION);
    expect(rawDb.version).toBe(2);
    expect([...rawDb.objectStoreNames].sort()).toEqual([STORE_KV, STORE_LOGS, STORE_RESPONSES, STORE_TABS].sort());
    const logsStore = rawDb.transaction(STORE_LOGS, 'readonly').objectStore(STORE_LOGS);
    expect([...logsStore.indexNames].sort()).toEqual(['requestId', 'timestamp']);

    // Old monolithic keys removed from kv.
    const oldTabsBlob = await idbReq(rawDb.transaction(STORE_KV, 'readonly').objectStore(STORE_KV).get('apiTabs_v1'));
    const oldLogsBlob = await idbReq(rawDb.transaction(STORE_KV, 'readonly').objectStore(STORE_KV).get('apiLogs_v5'));
    expect(oldTabsBlob).toBeUndefined();
    expect(oldLogsBlob).toBeUndefined();

    // Responses were deduplicated: log1, log2 (shared by log2 + node.responses + tab-1), and tab-2's unique response = 3 records.
    const storedResponses = await idbReq(rawDb.transaction(STORE_RESPONSES, 'readonly').objectStore(STORE_RESPONSES).getAll());
    expect(storedResponses).toHaveLength(3);
    rawDb.close();

    // Simulate reload and verify all migrated data hydrates cleanly.
    await initStorage(idb, local, { deferNonCritical: true });
    const reloadedTabs = readTabs()!;
    expect(reloadedTabs).toHaveLength(2);
    expect(reloadedTabs[0].latestResponse?.responseId).toBeTruthy();
    expect(reloadedTabs[0].latestResponse?.body).toBeUndefined();
    const hydratedTabResp = await hydrateResponse(reloadedTabs[0].latestResponse!);
    expect(hydratedTabResp.body).toEqual(log2.response.body);

    const reloadedLogs = await loadLogs();
    expect(reloadedLogs).toHaveLength(2);
    const hydratedLog = await hydrateLog(reloadedLogs[0] as SingleRequestLog);
    expect(hydratedLog.response.body).toEqual(log2.response.body);

    // Deferred legacy localStorage key migrates cleanly when accessed.
    const bulkData = await loadDeferredKey<Record<string, string>[]>('bulkData_v1');
    expect(bulkData).toEqual([{ user: 'alice' }, { user: 'bob' }]);
    expect(local.getItem('bulkData_v1')).toBeNull();
  });

  it('finishes a v1->v2 migration that never committed, on the next startup', async () => {
    // A v2 database whose kv still holds v1 blobs: the version bump happened, but the
    // migration transaction aborted (tab closed, quota, crash). The upgrade event won't fire again.
    const log1 = makeSingleLog(2001, 'req-9', 256);
    const v1Tabs = [makeTab('tab-a', log1.response, 'req-9')];
    await new Promise<void>((resolve, reject) => {
      const open = idb.open(DB_NAME, DB_VERSION);
      open.onupgradeneeded = () => {
        const d = open.result;
        d.createObjectStore(STORE_KV);
        d.createObjectStore(STORE_TABS, { keyPath: 'id' });
        const logs = d.createObjectStore(STORE_LOGS, { keyPath: 'id' });
        logs.createIndex('timestamp', 'timestamp', { unique: false });
        logs.createIndex('requestId', 'requestId', { unique: false });
        d.createObjectStore(STORE_RESPONSES, { keyPath: 'id' });
      };
      open.onsuccess = () => {
        const database = open.result;
        const tx = database.transaction(STORE_KV, 'readwrite');
        tx.objectStore(STORE_KV).put(v1Tabs, 'apiTabs_v1');
        tx.objectStore(STORE_KV).put([log1], 'apiLogs_v5');
        tx.oncomplete = () => {
          database.close();
          resolve();
        };
        tx.onerror = () => reject(tx.error);
      };
      open.onerror = () => reject(open.error);
    });

    await initStorage(idb, local, { deferNonCritical: true });
    expect(readTabs()?.map((t) => t.id)).toEqual(['tab-a']);
    const logs = await loadLogs();
    expect(logs.map((l) => l.id)).toEqual([2001]);

    const rawDb = await openRawDb(idb, DB_VERSION);
    const kv = rawDb.transaction(STORE_KV, 'readonly').objectStore(STORE_KV);
    expect(await idbReq(kv.get('apiTabs_v1'))).toBeUndefined();
    expect(await idbReq(kv.get('apiLogs_v5'))).toBeUndefined();
    rawDb.close();

    // Idempotent: a second startup changes nothing.
    await initStorage(idb, local, { deferNonCritical: true });
    expect(readTabs()?.map((t) => t.id)).toEqual(['tab-a']);
    expect((await loadLogs()).map((l) => l.id)).toEqual([2001]);
  });

  it('closes cleanly on onversionchange during multi-tab upgrades', async () => {
    await initStorage(idb, local);
    // Open a higher version (v3) while v2 is open — should not hang or hit onblocked.
    let blocked = false;
    const upgraded = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = idb.open(DB_NAME, DB_VERSION + 1);
      open.onblocked = () => {
        blocked = true;
        reject(new Error('blocked'));
      };
      open.onupgradeneeded = () => {
        // upgrade succeeds cleanly
      };
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    expect(blocked).toBe(false);
    expect(upgraded.version).toBe(DB_VERSION + 1);
    upgraded.close();
  });

  it('does not clobber localStorage when pending writes flush after onversionchange / deleteDatabase', async () => {
    await initStorage(idb, local, { deferNonCritical: true });
    // Schedule a debounced write (mirrors first-load WorkspaceContext initialization).
    write('apiWorkspace_v2', { id: 'empty', name: 'Empty', collections: [], globals: [], environments: [], activeEnvironmentId: null, flows: [] });

    // Delete the database while the debounced write is pending (triggers onversionchange).
    await new Promise<void>((resolve, reject) => {
      const del = idb.deleteDatabase(DB_NAME);
      del.onsuccess = () => resolve();
      del.onerror = () => reject(del.error);
    });

    // Seed replacement workspace into localStorage and simulate pagehide flush before reload.
    const seededWs = makeWorkspace([makeSingleLog(501, 'req-1', 64)]);
    local.setItem('apiWorkspace_v2', JSON.stringify(seededWs));
    await flush();

    // Even a subsequent write/flush while db is closed must not overwrite localStorage.
    write('apiWorkspace_v2', { id: 'stale', name: 'Stale', collections: [], globals: [], environments: [], activeEnvironmentId: null, flows: [] });
    await flush();
    expect(JSON.parse(local.getItem('apiWorkspace_v2')!)).toEqual(seededWs);

    // Reloading migrates the seeded workspace from localStorage intact.
    await initStorage(idb, local, { deferNonCritical: true });
    const reloaded = read<Workspace>('apiWorkspace_v2');
    expect(reloaded?.collections[0]?.children[0]?.id).toBe('req-1');
  });

  it('deduplicates response bodies and garbage-collects unreferenced responses only after last reference drops', async () => {
    await initStorage(idb, local, { deferNonCritical: true });

    const sharedResp = registerResponseBody(makeResponse(1, 1024));
    expect(sharedResp.responseId).toBeTruthy();
    const respId = sharedResp.responseId!;

    const log: SingleRequestLog = { ...makeSingleLog(1, 'req-1', 1024), response: sharedResp };
    const ws = makeWorkspace([log]);
    const tab = makeTab('tab-1', sharedResp, 'req-1');

    write('apiWorkspace_v2', ws);
    writeTab(tab, 0);
    await addLogRecord(log);
    await flush();

    // Only 1 response record exists in IndexedDB despite 3 references (log, node.responses, tab).
    let rawDb = await openRawDb(idb, DB_VERSION);
    let respKeys = await idbReq(rawDb.transaction(STORE_RESPONSES, 'readonly').objectStore(STORE_RESPONSES).getAllKeys());
    expect(respKeys).toEqual([respId]);
    rawDb.close();

    // Delete log: response MUST stay because tab and node.responses still reference it.
    await deleteLogRecord(log.id);
    await flush();
    rawDb = await openRawDb(idb, DB_VERSION);
    respKeys = await idbReq(rawDb.transaction(STORE_RESPONSES, 'readonly').objectStore(STORE_RESPONSES).getAllKeys());
    expect(respKeys).toEqual([respId]);
    rawDb.close();

    // Close tab: response MUST stay because node.responses still references it.
    deleteTab('tab-1');
    await flush();
    rawDb = await openRawDb(idb, DB_VERSION);
    respKeys = await idbReq(rawDb.transaction(STORE_RESPONSES, 'readonly').objectStore(STORE_RESPONSES).getAllKeys());
    expect(respKeys).toEqual([respId]);
    rawDb.close();

    // Drop last reference from saved request node: GC deletes the response record!
    write('apiWorkspace_v2', makeWorkspace([]));
    await flush();
    rawDb = await openRawDb(idb, DB_VERSION);
    respKeys = await idbReq(rawDb.transaction(STORE_RESPONSES, 'readonly').objectStore(STORE_RESPONSES).getAllKeys());
    expect(respKeys).toEqual([]);
    rawDb.close();
  });

  it('prunes oldest logs beyond HISTORY_LIMIT and GCs their unreferenced responses, and hydrates BulkRunLog', async () => {
    await initStorage(idb, local, { deferNonCritical: true });
    await loadLogs();

    const limit = 5;
    for (let i = 1; i <= 7; i++) {
      const resp = registerResponseBody(makeResponse(i, 512));
      await addLogRecord({ ...makeSingleLog(i, undefined, 512), response: resp }, limit);
    }
    await flush();

    const rawDb = await openRawDb(idb, DB_VERSION);
    const logsOnDisk = (await idbReq(rawDb.transaction(STORE_LOGS, 'readonly').objectStore(STORE_LOGS).getAll())) as LogEntry[];
    const responsesOnDisk = await idbReq(rawDb.transaction(STORE_RESPONSES, 'readonly').objectStore(STORE_RESPONSES).getAllKeys());
    rawDb.close();

    expect(logsOnDisk).toHaveLength(limit);
    expect(logsOnDisk.map((l) => l.id).sort((a, b) => a - b)).toEqual([3, 4, 5, 6, 7]);
    expect(responsesOnDisk).toHaveLength(limit);

    // Test BulkRunLog storage, hydration, and clearLogRecords GC.
    const bulkLog: BulkRunLog = {
      id: 999,
      mode: 'bulk',
      requestTemplate: createDefaultRequest(),
      data: [{ id: '1' }, { id: '2' }],
      settings: { concurrency: 2, delay: 0 },
      results: [
        {
          id: 1,
          data: { id: '1' },
          request: makeSingleLog(1).request,
          response: registerResponseBody(makeResponse(101, 256)),
          status: 'success',
        },
      ],
      timestamp: new Date().toISOString(),
    };
    await addLogRecord(bulkLog, 50);
    await flush();

    await initStorage(idb, local, { deferNonCritical: true });
    const loaded = await loadLogs();
    const diskBulk = loaded.find((l) => l.id === 999) as BulkRunLog;
    expect(diskBulk.results[0].response.body).toBeUndefined();
    const hydratedBulk = await hydrateLog(diskBulk);
    expect(hydratedBulk.results[0].response.body).toEqual(bulkLog.results[0].response.body);

    await clearLogRecords();
    await flush();
    const checkDb = await openRawDb(idb, DB_VERSION);
    expect(await idbReq(checkDb.transaction(STORE_LOGS, 'readonly').objectStore(STORE_LOGS).count())).toBe(0);
    expect(await idbReq(checkDb.transaction(STORE_RESPONSES, 'readonly').objectStore(STORE_RESPONSES).count())).toBe(0);
    checkDb.close();
  });

  it('regression: startup reads run concurrently and do not block render on deserializing logs or bulk datasets', async () => {
    await initStorage(idb, local);
    write('apiWorkspace_v2', makeWorkspace([]));
    write('bulkData_v1', Array.from({ length: 200 }, (_, i) => ({ row: String(i) })));
    write('bulkRequest_v1', createDefaultRequest());
    await writeMeta('vault', { v: 1, names: ['apiKey'] });
    for (let i = 0; i < 5; i++) writeTab(makeTab(`t-${i}`), i);
    for (let i = 1; i <= 50; i++) await addLogRecord(makeSingleLog(i, undefined, 1024));
    await flush();

    const { factory, stats } = instrumentFactory(idb);
    await initStorage(factory, local, { deferNonCritical: true });
    const vault = await readMeta<{ names: string[] }>('vault');

    // Critical reads ran in 1 concurrent readonly transaction; loadVault hit cache with 0 extra transactions.
    expect(stats.readTransactions).toBe(1);
    expect(stats.storesTouchedInRead.has(STORE_KV)).toBe(true);
    expect(stats.storesTouchedInRead.has(STORE_TABS)).toBe(true);
    expect(stats.storesTouchedInRead.has(STORE_LOGS)).toBe(false);
    expect(stats.storesTouchedInRead.has(STORE_RESPONSES)).toBe(false);
    expect(isLogsLoaded()).toBe(false);
    expect(read('bulkData_v1')).toBeUndefined();
    expect(read('bulkRequest_v1')).toBeUndefined();
    expect(vault).toEqual({ v: 1, names: ['apiKey'] });
  });

  it('regression: editing 1 tab or deleting 1 log entry issues O(1) IndexedDB record writes/deletes', async () => {
    const { factory, stats } = instrumentFactory(idb);
    await initStorage(factory, local, { deferNonCritical: true });

    // Populate 10 tabs and 500 logs.
    const tabs = Array.from({ length: 10 }, (_, i) => makeTab(`tab-${i}`, registerResponseBody(makeResponse(1000 + i, 2048))));
    tabs.forEach((t, i) => writeTab(t, i));
    for (let i = 1; i <= 500; i++) {
      await addLogRecord({ ...makeSingleLog(i, undefined, 1024), response: registerResponseBody(makeResponse(i, 1024)) }, 500);
    }
    await flush();
    await loadLogs();

    // 1) Edit 1 tab: must issue exactly 1 put to `tabs` store and 0 puts to `logs` or `kv`.
    stats.reset();
    writeTab({ ...tabs[3], name: 'Updated Tab 3', isDirty: true }, 3);
    await flush();
    expect(stats.putsByStore[STORE_TABS] ?? 0).toBe(1);
    expect(stats.putsByStore[STORE_LOGS] ?? 0).toBe(0);
    expect(stats.putsByStore[STORE_KV] ?? 0).toBe(0);
    expect(stats.putsByStore[STORE_RESPONSES] ?? 0).toBe(0);

    // 2) Delete 1 log entry: must issue 1 delete to `logs`, 1 GC delete to `responses`, and 0 rewrites of remaining 499 logs.
    stats.reset();
    await deleteLogRecord(250);
    await flush();
    expect(stats.deletesByStore[STORE_LOGS] ?? 0).toBe(1);
    expect(stats.putsByStore[STORE_LOGS] ?? 0).toBe(0);
    expect(stats.deletesByStore[STORE_RESPONSES] ?? 0).toBe(1);
    expect(stats.putsByStore[STORE_KV] ?? 0).toBe(0);
  });

  it('benchmark: before-and-after metrics with 500 logs, 20 saved responses, and 10 open tabs', async () => {
    const RESPONSE_SIZE = 4096;
    const LOG_COUNT = 500;
    const SAVED_RESP_COUNT = 20;
    const TAB_COUNT = 10;

    // --- BASELINE (v1 monolithic kv blobs, sequential startup reads, full-blob rewrites) ---
    const baselineIdb = new IDBFactory();
    const baseLogs = Array.from({ length: LOG_COUNT }, (_, i) => makeSingleLog(i + 1, 'req-1', RESPONSE_SIZE));
    const baseWorkspace = makeWorkspace(baseLogs.slice(0, SAVED_RESP_COUNT));
    const baseTabs = Array.from({ length: TAB_COUNT }, (_, i) => makeTab(`tab-${i}`, baseLogs[i].response, 'req-1'));
    const baseBulkData = Array.from({ length: 100 }, (_, i) => ({ id: String(i), payload: 'b'.repeat(200) }));
    const baseBulkReq = createDefaultRequest();

    const baseDb = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = baselineIdb.open('smartreq-baseline', 1);
      open.onupgradeneeded = () => open.result.createObjectStore(STORE_KV);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    const seedTx = baseDb.transaction(STORE_KV, 'readwrite');
    seedTx.objectStore(STORE_KV).put(baseWorkspace, 'apiWorkspace_v2');
    seedTx.objectStore(STORE_KV).put(baseLogs, 'apiLogs_v5');
    seedTx.objectStore(STORE_KV).put(baseTabs, 'apiTabs_v1');
    seedTx.objectStore(STORE_KV).put(baseBulkData, 'bulkData_v1');
    seedTx.objectStore(STORE_KV).put(baseBulkReq, 'bulkRequest_v1');
    seedTx.objectStore(STORE_KV).put({ v: 1, names: [] }, 'meta:vault');
    await new Promise<void>((res) => (seedTx.oncomplete = () => res()));
    baseDb.close();

    const baseInst = instrumentFactory(baselineIdb);
    const baseOpen = await new Promise<IDBDatabase>((resolve, reject) => {
      const open = baseInst.factory.open('smartreq-baseline', 1);
      open.onsuccess = () => resolve(open.result);
      open.onerror = () => reject(open.error);
    });
    // Baseline startup: 5 sequential gets in kv + 1 separate vault readMeta transaction = 6 reads.
    const baseStartTx = baseOpen.transaction(STORE_KV, 'readonly');
    const baseKv = baseStartTx.objectStore(STORE_KV);
    for (const k of ['apiWorkspace_v2', 'apiLogs_v5', 'apiTabs_v1', 'bulkData_v1', 'bulkRequest_v1']) {
      await idbReq(baseKv.get(k));
    }
    await idbReq(baseOpen.transaction(STORE_KV, 'readonly').objectStore(STORE_KV).get('meta:vault'));
    const baselineStartupReads = baseInst.stats.readsByStore[STORE_KV] ?? 0;

    // Baseline tab edit: rewrites entire apiTabs_v1 array (all 10 tabs + their response bodies).
    baseInst.stats.reset();
    const editedBaseTabs = baseTabs.map((t, i) => (i === 0 ? { ...t, name: 'Edited' } : t));
    await idbReq(baseOpen.transaction(STORE_KV, 'readwrite').objectStore(STORE_KV).put(editedBaseTabs, 'apiTabs_v1'));
    const baselineTabEdit = { txCount: baseInst.stats.writeTransactions, bytes: baseInst.stats.writtenBytes };

    // Baseline single send: rewrites apiLogs_v5 (500 logs), apiWorkspace_v2 (20 saved responses), apiTabs_v1 (10 tabs).
    baseInst.stats.reset();
    const newBaseLog = makeSingleLog(LOG_COUNT + 1, 'req-1', RESPONSE_SIZE);
    const nextBaseLogs = [newBaseLog, ...baseLogs.slice(0, LOG_COUNT - 1)];
    const nextBaseWs = makeWorkspace([newBaseLog, ...baseLogs.slice(0, SAVED_RESP_COUNT - 1)]);
    const nextBaseTabs = baseTabs.map((t, i) => (i === 0 ? { ...t, latestResponse: newBaseLog.response } : t));
    await idbReq(baseOpen.transaction(STORE_KV, 'readwrite').objectStore(STORE_KV).put(nextBaseLogs, 'apiLogs_v5'));
    await idbReq(baseOpen.transaction(STORE_KV, 'readwrite').objectStore(STORE_KV).put(nextBaseWs, 'apiWorkspace_v2'));
    await idbReq(baseOpen.transaction(STORE_KV, 'readwrite').objectStore(STORE_KV).put(nextBaseTabs, 'apiTabs_v1'));
    const baselineSingleSend = { txCount: baseInst.stats.writeTransactions, bytes: baseInst.stats.writtenBytes };

    // Baseline log delete: rewrites remaining 499 logs.
    baseInst.stats.reset();
    const afterDeleteBaseLogs = nextBaseLogs.filter((l) => l.id !== 100);
    await idbReq(baseOpen.transaction(STORE_KV, 'readwrite').objectStore(STORE_KV).put(afterDeleteBaseLogs, 'apiLogs_v5'));
    const baselineLogDelete = { txCount: baseInst.stats.writeTransactions, bytes: baseInst.stats.writtenBytes };
    baseOpen.close();

    // --- POST-FIX (v2 normalized stores, parallel critical startup, deduplicated responses) ---
    await initStorage(idb, local, { deferNonCritical: true });
    const postLogs = Array.from({ length: LOG_COUNT }, (_, i) => {
      const l = makeSingleLog(i + 1, 'req-1', RESPONSE_SIZE);
      return { ...l, response: registerResponseBody(l.response) };
    });
    const postWs = makeWorkspace(postLogs.slice(0, SAVED_RESP_COUNT));
    const postTabs = Array.from({ length: TAB_COUNT }, (_, i) => makeTab(`tab-${i}`, postLogs[i].response, 'req-1'));
    write('apiWorkspace_v2', postWs);
    write('bulkData_v1', baseBulkData);
    write('bulkRequest_v1', baseBulkReq);
    await writeMeta('vault', { v: 1, names: [] });
    postTabs.forEach((t, i) => writeTab(t, i));
    write('apiLogs_v5', postLogs);
    await flush();

    const postInst = instrumentFactory(idb);
    await initStorage(postInst.factory, local, { deferNonCritical: true });
    await readMeta('vault');
    const postStartupReads = Object.values(postInst.stats.readsByStore).reduce((a, b) => a + b, 0);

    // Hydrate logs before testing mutations (as would happen after first paint).
    const reloadedTabs = readTabs()!;
    const reloadedWs = read<Workspace>('apiWorkspace_v2')!;
    const reloadedSavedResponses =
      reloadedWs.collections[0].children[0].type === 'request' ? reloadedWs.collections[0].children[0].responses : [];
    await loadLogs();

    // Post-fix tab edit: writes only 1 tab record (body is already deduplicated in responses store).
    postInst.stats.reset();
    writeTab({ ...reloadedTabs[0], name: 'Edited' }, 0);
    await flush();
    const postTabEdit = { txCount: postInst.stats.writeTransactions, bytes: postInst.stats.writtenBytes };

    // Post-fix single send: stores response body ONCE in responses, writes 1 log + 1 tab + dehydrated workspace.
    postInst.stats.reset();
    const sentResp = registerResponseBody(makeResponse(LOG_COUNT + 1, RESPONSE_SIZE));
    const newPostLog: SingleRequestLog = { ...makeSingleLog(LOG_COUNT + 1, 'req-1', RESPONSE_SIZE), response: sentResp };
    await addLogRecord(newPostLog, LOG_COUNT);
    write('apiWorkspace_v2', makeWorkspace([newPostLog, ...reloadedSavedResponses.slice(0, SAVED_RESP_COUNT - 1)]));
    writeTab({ ...reloadedTabs[0], latestResponse: sentResp }, 0);
    await flush();
    const postSingleSend = { txCount: postInst.stats.writeTransactions, bytes: postInst.stats.writtenBytes };

    // Post-fix log delete: deletes 1 log record + 1 response record (0 serialized bytes rewritten!).
    postInst.stats.reset();
    await deleteLogRecord(100);
    await flush();
    const postLogDelete = { txCount: postInst.stats.writeTransactions, bytes: postInst.stats.writtenBytes };

    console.info(
      JSON.stringify(
        {
          benchmark: {
            startupReads: { baseline: baselineStartupReads, postFix: postStartupReads },
            tabEdit: { baseline: baselineTabEdit, postFix: postTabEdit },
            singleSend: { baseline: baselineSingleSend, postFix: postSingleSend },
            logDelete: { baseline: baselineLogDelete, postFix: postLogDelete },
          },
        },
        null,
        2
      )
    );

    // Assert dramatic improvements across every metric.
    expect(postStartupReads).toBeLessThan(baselineStartupReads);
    expect(postTabEdit.bytes).toBeLessThan(baselineTabEdit.bytes / 5);
    expect(postSingleSend.bytes).toBeLessThan(baselineSingleSend.bytes / 10);
    expect(postLogDelete.bytes).toBe(0);
    expect(baselineLogDelete.bytes).toBeGreaterThan(2_000_000);
  });
});
