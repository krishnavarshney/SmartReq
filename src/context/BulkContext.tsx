import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { reportCorrupt, usePersistentState } from '../hooks/usePersistentState';
import { hasKey, loadDeferredKey, read, write } from '../storage/db';
import { isValidStored } from '../storage/validate';
import { ApiRequest, BulkResult, BulkRunState, BulkSettings } from '../types';
import { createDefaultRequest } from '../utils/collection';

interface BulkContextType {
  bulkData: Record<string, string>[];
  setBulkData: React.Dispatch<React.SetStateAction<Record<string, string>[]>>;
  bulkResults: BulkResult[];
  setBulkResults: React.Dispatch<React.SetStateAction<BulkResult[]>>;
  bulkRunState: BulkRunState;
  setBulkRunState: React.Dispatch<React.SetStateAction<BulkRunState>>;
  bulkSettings: BulkSettings;
  setBulkSettings: React.Dispatch<React.SetStateAction<BulkSettings>>;
  bulkRequest: ApiRequest;
  setBulkRequest: React.Dispatch<React.SetStateAction<ApiRequest>>;
  ensureBulkLoaded: () => void;
}

const BulkContext = createContext<BulkContextType | undefined>(undefined);

const loadInitialBulk = <T,>(key: 'bulkData_v1' | 'bulkRequest_v1', fallback: T): T => {
  if (!hasKey(key)) return fallback;
  const raw = read<unknown>(key);
  if (!isValidStored(key, raw)) {
    reportCorrupt(key, raw);
    return fallback;
  }
  return raw as T;
};

export const BulkProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [bulkData, setBulkDataState] = useState<Record<string, string>[]>(() => loadInitialBulk('bulkData_v1', []));
    const [bulkResults, setBulkResults] = useState<BulkResult[]>([]);
    const [bulkRunState, setBulkRunState] = useState<BulkRunState>('idle');
    const [bulkSettings, setBulkSettings] = usePersistentState<BulkSettings>('bulkSettings_v1', { concurrency: 5, delay: 0 });
    const [bulkRequest, setBulkRequestState] = useState<ApiRequest>(() => loadInitialBulk('bulkRequest_v1', createDefaultRequest()));

    const dataDirtyRef = useRef(false);
    const reqDirtyRef = useRef(false);
    const loadedRef = useRef(hasKey('bulkData_v1') && hasKey('bulkRequest_v1'));
    const loadingRef = useRef(false);

    const setBulkData: React.Dispatch<React.SetStateAction<Record<string, string>[]>> = useCallback((action) => {
        dataDirtyRef.current = true;
        setBulkDataState((prev) => {
            const next = typeof action === 'function' ? action(prev) : action;
            write('bulkData_v1', next);
            return next;
        });
    }, []);

    const setBulkRequest: React.Dispatch<React.SetStateAction<ApiRequest>> = useCallback((action) => {
        reqDirtyRef.current = true;
        setBulkRequestState((prev) => {
            const next = typeof action === 'function' ? action(prev) : action;
            write('bulkRequest_v1', next);
            return next;
        });
    }, []);

    const ensureBulkLoaded = useCallback(() => {
        if (loadedRef.current || loadingRef.current) return;
        loadingRef.current = true;
        void Promise.all([
            loadDeferredKey<Record<string, string>[]>('bulkData_v1'),
            loadDeferredKey<ApiRequest>('bulkRequest_v1'),
        ]).then(([diskData, diskReq]) => {
            loadingRef.current = false;
            loadedRef.current = true;
            if (!dataDirtyRef.current && diskData !== undefined) {
                if (isValidStored('bulkData_v1', diskData)) setBulkDataState(diskData);
                else reportCorrupt('bulkData_v1', diskData);
            }
            if (!reqDirtyRef.current && diskReq !== undefined) {
                if (isValidStored('bulkRequest_v1', diskReq)) setBulkRequestState(diskReq);
                else reportCorrupt('bulkRequest_v1', diskReq);
            }
        });
    }, []);

    // Hydrate bulk state asynchronously after first paint so startup render is never blocked.
    useEffect(() => {
        if (loadedRef.current) return;
        const w = globalThis as typeof globalThis & {
            requestIdleCallback?: (cb: () => void) => number;
            cancelIdleCallback?: (id: number) => void;
        };
        if (typeof w.requestIdleCallback === 'function') {
            const id = w.requestIdleCallback(() => ensureBulkLoaded());
            return () => w.cancelIdleCallback?.(id);
        }
        const timer = setTimeout(() => ensureBulkLoaded(), 0);
        return () => clearTimeout(timer);
    }, [ensureBulkLoaded]);

    return (
        <BulkContext.Provider value={{
            bulkData, setBulkData,
            bulkResults, setBulkResults,
            bulkRunState, setBulkRunState,
            bulkSettings, setBulkSettings,
            bulkRequest, setBulkRequest,
            ensureBulkLoaded,
        }}>
            {children}
        </BulkContext.Provider>
    );
};

export const useBulk = (): BulkContextType => {
    const context = useContext(BulkContext);
    if (!context) throw new Error('useBulk must be used within a BulkProvider');
    return context;
};
