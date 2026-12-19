import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { LogEntry, SingleRequestLog } from '../types';
import { reportCorrupt } from '../hooks/usePersistentState';
import { addLogRecord, clearLogRecords, deleteLogRecord, hasKey, isLogsLoaded, loadLogs, read } from '../storage/db';
import { isValidStored } from '../storage/validate';

interface LogContextType {
  logs: LogEntry[];
  setLogs: React.Dispatch<React.SetStateAction<LogEntry[]>>;
  addLog: (log: LogEntry) => void;
  ensureLogsLoaded: () => void;
  logsLoaded: boolean;
  singleRequestLogs: SingleRequestLog[];
  urlHistory: string[];
  deleteLog: (logId: number) => void;
  clearLogs: () => void;
}

const LogContext = createContext<LogContextType | undefined>(undefined);

/** History entries kept (IndexedDB has room; responses are included). */
export const HISTORY_LIMIT = 500;

let lastGeneratedId = 0;
/** Monotonically increasing log ID so rapid/same-millisecond logs never collide in IndexedDB. */
export const nextLogId = (): number => {
  const now = Date.now();
  lastGeneratedId = now > lastGeneratedId ? now : lastGeneratedId + 1;
  return lastGeneratedId;
};

const loadInitialLogs = (): LogEntry[] => {
  if (!hasKey('apiLogs_v5')) return [];
  const raw = read<unknown>('apiLogs_v5');
  if (!isValidStored('apiLogs_v5', raw)) {
    reportCorrupt('apiLogs_v5', raw);
    return [];
  }
  return raw as LogEntry[];
};

export const LogProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [logs, setLogsState] = useState<LogEntry[]>(loadInitialLogs);
  const [loaded, setLoaded] = useState<boolean>(() => isLogsLoaded());
  const hydratingRef = useRef(false);
  const clearedRef = useRef(false);

  const ensureLogsLoaded = useCallback(() => {
    if (loaded || hydratingRef.current) return;
    hydratingRef.current = true;
    void loadLogs().then((diskLogs) => {
      hydratingRef.current = false;
      setLoaded(true);
      if (clearedRef.current) return;
      if (!isValidStored('apiLogs_v5', diskLogs)) {
        reportCorrupt('apiLogs_v5', diskLogs);
        return;
      }
      setLogsState((prev) => {
        if (prev.length === 0) return diskLogs.slice(0, HISTORY_LIMIT);
        const byId = new Map<number, LogEntry>();
        for (const l of diskLogs) byId.set(l.id, l);
        for (const l of prev) byId.set(l.id, l);
        return [...byId.values()]
          .sort((a, b) => (Date.parse(b.timestamp) - Date.parse(a.timestamp)) || (b.id - a.id))
          .slice(0, HISTORY_LIMIT);
      });
    });
  }, [loaded]);

  // Hydrate logs asynchronously after first paint so startup render is never blocked.
  useEffect(() => {
    if (loaded) return;
    const w = globalThis as typeof globalThis & {
      requestIdleCallback?: (cb: () => void) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof w.requestIdleCallback === 'function') {
      const id = w.requestIdleCallback(() => ensureLogsLoaded());
      return () => w.cancelIdleCallback?.(id);
    }
    const timer = setTimeout(() => ensureLogsLoaded(), 0);
    return () => clearTimeout(timer);
  }, [loaded, ensureLogsLoaded]);

  const addLog = useCallback((log: LogEntry) => {
    clearedRef.current = false;
    setLogsState((prev) => [log, ...prev.filter((l) => l.id !== log.id)].slice(0, HISTORY_LIMIT));
    void addLogRecord(log, HISTORY_LIMIT);
  }, []);

  /** Diff-aware setLogs for backwards compatibility with callers that pass a full updater. */
  const setLogs: React.Dispatch<React.SetStateAction<LogEntry[]>> = useCallback((action) => {
    setLogsState((prev) => {
      const next = typeof action === 'function' ? action(prev) : action;
      if (next === prev) return prev;
      if (next.length === 0 && prev.length > 0) {
        clearedRef.current = true;
        void clearLogRecords();
        return next;
      }
      const prevById = new Map(prev.map((l) => [l.id, l]));
      const nextById = new Map(next.map((l) => [l.id, l]));
      for (const oldLog of prev) {
        if (!nextById.has(oldLog.id)) void deleteLogRecord(oldLog.id);
      }
      for (const entry of next) {
        if (prevById.get(entry.id) !== entry) void addLogRecord(entry, HISTORY_LIMIT);
      }
      return next;
    });
  }, []);

  const singleRequestLogs = useMemo(() => logs.filter((l): l is SingleRequestLog => l.mode === 'single'), [logs]);

  const urlHistory = useMemo(() => {
    const urls = logs
      .filter((log): log is SingleRequestLog => log.mode === 'single')
      .map((log) => log.request.url);
    return [...new Set(urls)]; // logs are newest first, so this is most recent first
  }, [logs]);

  const deleteLog = useCallback((logId: number) => {
    setLogsState((currentLogs) => currentLogs.filter((l) => l.id !== logId));
    void deleteLogRecord(logId);
  }, []);

  const clearLogs = useCallback(() => {
    clearedRef.current = true;
    setLogsState([]);
    void clearLogRecords();
  }, []);

  return (
    <LogContext.Provider value={{ logs, setLogs, addLog, ensureLogsLoaded, logsLoaded: loaded, singleRequestLogs, urlHistory, deleteLog, clearLogs }}>
      {children}
    </LogContext.Provider>
  );
};

export const useLog = (): LogContextType => {
  const context = useContext(LogContext);
  if (!context) throw new Error('useLog must be used within a LogProvider');
  return context;
};
