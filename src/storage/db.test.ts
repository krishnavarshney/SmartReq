import { describe, it, expect, beforeEach } from 'vitest';
import { IDBFactory } from 'fake-indexeddb';
import { initStorage, read, write, flush, clearAll, storageBackend } from './db';
import { isValidStored } from './validate';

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

describe('storage', () => {
  let idb: IDBFactory;
  let local: MemoryStorage;
  beforeEach(() => {
    idb = new IDBFactory();
    local = new MemoryStorage();
    (globalThis as { localStorage?: Storage }).localStorage = local;
  });

  it('migrates legacy localStorage data into IndexedDB and removes it from localStorage', async () => {
    const ws = { collections: [{ id: 'c', name: 'A', type: 'collection', children: [] }], environments: [] };
    local.setItem('apiWorkspace_v2', JSON.stringify(ws));
    local.setItem('layout_v1', JSON.stringify('horizontal')); // small prefs stay put
    await initStorage(idb, local);
    expect(storageBackend()).toBe('indexeddb');
    expect(read('apiWorkspace_v2')).toEqual(ws);
    expect(local.getItem('apiWorkspace_v2')).toBeNull();
    expect(local.getItem('layout_v1')).not.toBeNull();

    // A fresh load reads it back from IndexedDB.
    await initStorage(idb, local);
    expect(read('apiWorkspace_v2')).toEqual(ws);
  });

  it('persists writes and survives a reload', async () => {
    await initStorage(idb, local);
    const logs = Array.from({ length: 300 }, (_, i) => ({ id: i, mode: 'single', body: 'x'.repeat(10_000) }));
    write('apiLogs_v5', logs); // ~3 MB: beyond what localStorage would comfortably hold
    await flush();
    await initStorage(idb, local);
    expect((read('apiLogs_v5') as unknown[]).length).toBe(300);
  });

  it('falls back to localStorage when IndexedDB is unavailable', async () => {
    local.setItem('bulkData_v1', JSON.stringify([{ id: '1' }]));
    await initStorage(undefined, local);
    expect(storageBackend()).toBe('localstorage');
    expect(read('bulkData_v1')).toEqual([{ id: '1' }]);
  });

  it('clearAll wipes both stores', async () => {
    await initStorage(idb, local);
    write('apiTabs_v1', []);
    await flush();
    local.setItem('layout_v1', '"x"');
    await clearAll();
    await initStorage(idb, local);
    expect(read('apiTabs_v1')).toBeUndefined();
    expect(local.length).toBe(0);
  });
});

describe('validation', () => {
  it('rejects shapes that would crash a workspace', () => {
    expect(isValidStored('bulkData_v1', { corrupted: true })).toBe(false);
    expect(isValidStored('bulkData_v1', [{ id: 1 }])).toBe(false);
    expect(isValidStored('bulkData_v1', [{ id: '1' }])).toBe(true);
    expect(isValidStored('apiWorkspace_v2', { collections: 'nope' })).toBe(false);
    expect(isValidStored('apiTabs_v1', [{ id: 't', request: {} }])).toBe(true);
    expect(isValidStored('layout_v1', 'anything')).toBe(true);
  });
});
