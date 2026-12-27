import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Collection, RequestNode, Snapshot, Workspace } from '../types';
import { useWorkspace } from './WorkspaceContext';
import { useToast } from './ToastContext';
import { readMeta, writeMeta } from '../storage/db';
import { canWriteSnapshot as canWrite, diffFiles, keptFiles, ownFiles, planLoad, workspaceToFiles, type FileMap } from '../storage/fileFormat';
import { applyToFolder, fingerprint, hasPermission, isFolderSyncSupported, pickFolder, readFolder, type DirHandle } from '../storage/folderSync';

export type FolderSyncStatus = 'unsupported' | 'disconnected' | 'needs-permission' | 'syncing' | 'synced' | 'conflict' | 'error';

interface FolderSyncContextType {
  status: FolderSyncStatus;
  folderName: string | null;
  lastSyncedAt: number | null;
  error: string | null;
  /** Problems found reading files (unreadable JSON etc.); loading continued without them. */
  warnings: string[];
  connect: () => Promise<void>;
  /** Re-grant access after a reload (needs a click: browsers require a user gesture). */
  reconnect: () => Promise<void>;
  disconnect: () => Promise<void>;
  /** Re-read the folder now (e.g. after `git pull`). */
  refresh: () => Promise<void>;
  /** False when the folder's file for this snapshot can't be read: it's left alone, so saving stays in the browser. */
  canWriteSnapshot: (snapshot: Snapshot) => boolean;
  /** Both sides changed: keep one. */
  resolveConflict: (keep: 'folder' | 'browser') => Promise<void>;
}

const FolderSyncContext = createContext<FolderSyncContextType | undefined>(undefined);

const META_HANDLE = 'folderHandle';
const META_SNAPSHOT = 'folderSnapshot';
const SAVE_DELAY_MS = 800;

/** Response history lives only in the browser: carry it over onto requests loaded from files. */
const carryHistory = (incoming: Workspace, current: Workspace): Workspace => {
  const history = new Map<string, RequestNode>();
  const index = (nodes: RequestNode[]) =>
    nodes.forEach((n) => (n.type === 'request' ? history.set(n.id, n) : index(n.children)));
  current.collections.forEach((c) => index(c.children));
  const apply = (nodes: RequestNode[]): RequestNode[] =>
    nodes.map((n) => {
      if (n.type === 'folder') return { ...n, children: apply(n.children) };
      const prev = history.get(n.id);
      return prev && prev.type === 'request' ? { ...n, responses: prev.responses } : n;
    });
  const envIds = new Set(incoming.environments.map((e) => e.id));
  return {
    ...incoming,
    collections: incoming.collections.map((c): Collection => ({ ...c, children: apply(c.children) })),
    activeEnvironmentId: current.activeEnvironmentId && envIds.has(current.activeEnvironmentId) ? current.activeEnvironmentId : null,
  };
};

export const FolderSyncProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { workspace, setWorkspace } = useWorkspace();
  const { addToast } = useToast();
  const [status, setStatus] = useState<FolderSyncStatus>(isFolderSyncSupported() ? 'disconnected' : 'unsupported');
  const [folderName, setFolderName] = useState<string | null>(null);
  const [lastSyncedAt, setLastSyncedAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);

  const handleRef = useRef<DirHandle | null>(null);
  /** Files as last written to / read from the folder (normalized). */
  const snapshotRef = useRef<FileMap>({});
  /** Files in the folder that aren't ours to change: unreadable (a merge conflict, say) or unknown. */
  const keptRef = useRef<string[] | null>(null);
  const conflictRef = useRef<FileMap | null>(null);
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;
  /** Set while we apply folder content, so the save effect doesn't echo it back. */
  const loadingRef = useRef(false);
  const busyRef = useRef(false);

  const fail = useCallback((e: unknown) => {
    const message = e instanceof Error ? e.message : String(e);
    // Revoked permission or a moved/deleted folder.
    if (/NotAllowed|permission/i.test(message)) setStatus('needs-permission');
    else setStatus('error');
    setError(message);
  }, []);

  const setSnapshot = useCallback(async (files: FileMap) => {
    snapshotRef.current = files;
    setLastSyncedAt(Date.now());
    await writeMeta(META_SNAPSHOT, files);
  }, []);

  /** Write the workspace to the folder (only changed files). */
  const writeLocal = useCallback(async () => {
    const handle = handleRef.current;
    if (!handle) return;
    const next = workspaceToFiles(workspaceRef.current, { kept: keptRef.current ?? [], gitignore: snapshotRef.current['.gitignore'] });
    const { write, remove } = diffFiles(snapshotRef.current, next);
    if (write.length || remove.length) await applyToFolder(handle, next, write, remove);
    await setSnapshot(next);
    setStatus('synced');
  }, [setSnapshot]);

  /** Replace the browser workspace with the folder's, then normalize the files. */
  const loadFolder = useCallback(
    async (files: FileMap) => {
      const handle = handleRef.current;
      if (!handle) return;
      // Files are normalized (hand-edited or merged ones too) so later diffs stay clean.
      const { workspace: parsed, warnings: w, kept, files: normalized, write, remove } = planLoad(files);
      keptRef.current = kept;
      setWarnings(w);
      const merged = carryHistory(parsed, workspaceRef.current);
      // Saved here while the folder's own file couldn't be read: the browser has the only copy.
      const browserOnly = (workspaceRef.current.snapshots ?? []).filter((s) => !canWrite(merged, s, kept) && (s.environmentId === null || merged.environments.some((e) => e.id === s.environmentId)));
      if (browserOnly.length) merged.snapshots = [...(merged.snapshots ?? []), ...browserOnly];
      loadingRef.current = true;
      workspaceRef.current = merged;
      setWorkspace(merged);
      if (write.length || remove.length) await applyToFolder(handle, normalized, write, remove);
      await setSnapshot(normalized);
      setStatus('synced');
      if (w.length) addToast(`Loaded from folder with ${w.length} unreadable file${w.length === 1 ? '' : 's'} skipped and left as ${w.length === 1 ? 'it is' : 'they are'}. See Settings › Data.`, 'error');
    },
    [setWorkspace, setSnapshot, addToast]
  );

  /** Compare folder, browser and last snapshot; load, save or flag a conflict. */
  const sync = useCallback(
    async (reason: 'startup' | 'focus' | 'manual' | 'save') => {
      const handle = handleRef.current;
      if (!handle || busyRef.current) return;
      busyRef.current = true;
      try {
        if (reason !== 'save') setStatus('syncing');
        const folderFiles = await readFolder(handle);
        const snapshot = snapshotRef.current;
        const kept = keptFiles(folderFiles);
        const folderChanged = fingerprint(ownFiles(folderFiles, kept)) !== fingerprint(snapshot);
        // Serialized as it was last time, so a file that has just become readable isn't a local change.
        const local = workspaceToFiles(workspaceRef.current, { kept: keptRef.current ?? kept, gitignore: snapshot['.gitignore'] });
        const localChanged = fingerprint(local) !== fingerprint(snapshot);
        if (folderChanged && localChanged) {
          conflictRef.current = folderFiles;
          setStatus('conflict');
          return;
        }
        if (folderChanged) {
          await loadFolder(folderFiles);
          if (reason === 'focus') addToast(`Reloaded collections from ${handle.name} (changed outside SmartReq).`, 'info');
          return;
        }
        keptRef.current = kept;
        if (localChanged) await writeLocal();
        else setStatus('synced');
        setError(null);
      } catch (e) {
        fail(e);
      } finally {
        busyRef.current = false;
      }
    },
    [loadFolder, writeLocal, fail, addToast]
  );

  // Startup: restore the previously connected folder.
  useEffect(() => {
    if (!isFolderSyncSupported()) return;
    let cancelled = false;
    void (async () => {
      const handle = await readMeta<DirHandle>(META_HANDLE);
      if (!handle || cancelled) return;
      handleRef.current = handle;
      setFolderName(handle.name);
      snapshotRef.current = (await readMeta<FileMap>(META_SNAPSHOT)) ?? {};
      try {
        if (await hasPermission(handle)) await sync('startup');
        else setStatus('needs-permission');
      } catch (e) {
        fail(e);
      }
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Pick up changes made outside SmartReq (git pull, editor) when the user comes back.
  useEffect(() => {
    if (status !== 'synced') return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void sync('focus');
    };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [status, sync]);

  // Save edits to the folder, debounced.
  useEffect(() => {
    if (loadingRef.current) {
      loadingRef.current = false;
      return;
    }
    if (status !== 'synced') return;
    const t = setTimeout(() => void sync('save'), SAVE_DELAY_MS);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace]);

  const connect = useCallback(async () => {
    let handle: DirHandle;
    try {
      handle = await pickFolder();
    } catch (e) {
      if (e instanceof DOMException && e.name === 'AbortError') return; // picker dismissed
      fail(e);
      return;
    }
    try {
      if (!(await hasPermission(handle, true))) throw new Error('Permission to edit the folder was not granted.');
      handleRef.current = handle;
      setFolderName(handle.name);
      await writeMeta(META_HANDLE, handle);
      const files = await readFolder(handle);
      const hasWorkspace = 'smartreq.json' in files;
      const browserEmpty = workspaceRef.current.collections.length === 0 && (workspaceRef.current.flows ?? []).length === 0;
      snapshotRef.current = {};
      if (!hasWorkspace) {
        // Not a workspace yet: nothing already in the folder is ours to replace.
        keptRef.current = Object.keys(files).filter((p) => p !== '.gitignore');
        if (files['.gitignore'] !== undefined) snapshotRef.current = { '.gitignore': files['.gitignore'] };
        await writeLocal();
        addToast(`Saved your workspace to ${handle.name}. Commit it with Git to share it.`, 'success');
      } else if (browserEmpty) {
        await loadFolder(files);
        addToast(`Opened the workspace in ${handle.name}.`, 'success');
      } else {
        conflictRef.current = files;
        setStatus('conflict');
      }
      setError(null);
    } catch (e) {
      fail(e);
    }
  }, [writeLocal, loadFolder, fail, addToast]);

  const reconnect = useCallback(async () => {
    const handle = handleRef.current;
    if (!handle) return;
    try {
      if (!(await hasPermission(handle, true))) throw new Error('Permission to edit the folder was not granted.');
      await sync('manual');
    } catch (e) {
      fail(e);
    }
  }, [sync, fail]);

  const disconnect = useCallback(async () => {
    handleRef.current = null;
    snapshotRef.current = {};
    keptRef.current = null;
    conflictRef.current = null;
    setFolderName(null);
    setLastSyncedAt(null);
    setWarnings([]);
    setError(null);
    setStatus(isFolderSyncSupported() ? 'disconnected' : 'unsupported');
    await writeMeta(META_HANDLE, undefined);
    await writeMeta(META_SNAPSHOT, undefined);
  }, []);

  const refresh = useCallback(() => sync('manual'), [sync]);

  const resolveConflict = useCallback(
    async (keep: 'folder' | 'browser') => {
      const files = conflictRef.current;
      conflictRef.current = null;
      try {
        if (keep === 'folder' && files) await loadFolder(files);
        else {
          // Overwrite: diff against what's actually in the folder now.
          const current = files ?? (handleRef.current ? await readFolder(handleRef.current) : {});
          keptRef.current = keptFiles(current);
          snapshotRef.current = ownFiles(current, keptRef.current);
          await writeLocal();
        }
      } catch (e) {
        fail(e);
      }
    },
    [loadFolder, writeLocal, fail]
  );

  const canWriteSnapshot = useCallback((snapshot: Snapshot) => !handleRef.current || canWrite(workspaceRef.current, snapshot, keptRef.current ?? []), []);

  const value = useMemo(
    () => ({ canWriteSnapshot, status, folderName, lastSyncedAt, error, warnings, connect, reconnect, disconnect, refresh, resolveConflict }),
    [canWriteSnapshot, status, folderName, lastSyncedAt, error, warnings, connect, reconnect, disconnect, refresh, resolveConflict]
  );
  return <FolderSyncContext.Provider value={value}>{children}</FolderSyncContext.Provider>;
};

export const useFolderSync = (): FolderSyncContextType => {
  const ctx = useContext(FolderSyncContext);
  if (!ctx) throw new Error('useFolderSync must be used within a FolderSyncProvider');
  return ctx;
};
