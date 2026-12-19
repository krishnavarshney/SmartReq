import React, { useState, useEffect, useRef } from 'react';
import { isLargeKey, read as readLarge, write as writeLarge, hasKey as hasLarge, setWriteListener, stashCorrupt } from '../storage/db';
import { isValidStored } from '../storage/validate';

export const STORAGE_ERROR_EVENT = 'smartreq:storage-error';
export const STORAGE_CORRUPT_EVENT = 'smartreq:storage-corrupt';

/**
 * Keys whose last write failed. The error event fires only when this set goes
 * from empty to non-empty, so a full quota produces one notice instead of one
 * per keystroke. A key leaves the set once it saves successfully again.
 */
const failingKeys = new Set<string>();

const reportWrite = (key: string, ok: boolean, error?: unknown) => {
  if (ok) {
    failingKeys.delete(key);
    return;
  }
  if (failingKeys.has(key)) return;
  console.error(`Could not save "${key}":`, error);
  const wasHealthy = failingKeys.size === 0;
  failingKeys.add(key);
  if (wasHealthy) window.dispatchEvent(new CustomEvent(STORAGE_ERROR_EVENT, { detail: { key } }));
};
setWriteListener(reportWrite);

/** Stash unreadable persisted data and notify listeners via STORAGE_CORRUPT_EVENT. */
export const reportCorrupt = (key: string, raw: unknown) => {
  void stashCorrupt(key, raw).then((stashedAs) => {
    console.warn(`Saved "${key}" was unreadable and has been reset. The original is kept as "${stashedAs}".`);
    window.dispatchEvent(new CustomEvent(STORAGE_CORRUPT_EVENT, { detail: { key, stashedAs } }));
  });
};

/** Read a stored value, rejecting data that fails its shape check (the bad copy is stashed, not lost). */
const loadInitial = <T,>(key: string, initialValue: T): { value: T; fromStorage: boolean } => {
  let raw: unknown;
  let found = false;
  try {
    if (isLargeKey(key)) {
      found = hasLarge(key);
      raw = readLarge(key);
    } else {
      const item = window.localStorage.getItem(key);
      found = item !== null;
      raw = found ? JSON.parse(item!) : undefined;
    }
  } catch (error) {
    console.error(`Error reading saved "${key}":`, error);
    return { value: initialValue, fromStorage: false };
  }
  if (!found) return { value: initialValue, fromStorage: false };
  if (!isValidStored(key, raw)) {
    reportCorrupt(key, raw);
    return { value: initialValue, fromStorage: false };
  }
  return { value: raw as T, fromStorage: true };
};

export const usePersistentState = <T,>(key: string, initialValue: T): [T, React.Dispatch<React.SetStateAction<T>>] => {
  const initial = useRef<{ value: T; fromStorage: boolean } | null>(null);
  if (initial.current === null) initial.current = loadInitial(key, initialValue);
  const [storedValue, setStoredValue] = useState<T>(initial.current.value);
  const isFirstRun = useRef(true);

  useEffect(() => {
    // The initial value came from storage, so there is nothing new to save yet.
    if (isFirstRun.current) {
      isFirstRun.current = false;
      if (initial.current?.fromStorage) return;
    }
    if (isLargeKey(key)) {
      writeLarge(key, storedValue);
      return;
    }
    try {
      window.localStorage.setItem(key, JSON.stringify(storedValue));
      reportWrite(key, true);
    } catch (error) {
      // Writing can fail on quota; the change stays in memory only. Tell the user
      // (once) rather than letting saved data disappear silently on reload.
      reportWrite(key, false, error);
    }
  }, [key, storedValue]);

  return [storedValue, setStoredValue];
};
