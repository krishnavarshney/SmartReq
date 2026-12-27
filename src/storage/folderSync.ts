/**
 * Read and write a SmartReq workspace in a local folder through the File System
 * Access API (Chromium browsers). Only the workspace's own files are touched:
 * smartreq.json, .gitignore, globals*.json and the collections/, environments/,
 * flows/ and snapshots/ trees. Everything else in the folder (.git, node_modules, docs) is ignored.
 */
import type { FileMap } from './fileFormat';

// File System Access API pieces that TypeScript's DOM lib doesn't ship yet.
type PermissionMode = { mode: 'read' | 'readwrite' };
export interface DirHandle extends FileSystemDirectoryHandle {
  queryPermission(opts: PermissionMode): Promise<PermissionState>;
  requestPermission(opts: PermissionMode): Promise<PermissionState>;
  values(): AsyncIterableIterator<FileSystemDirectoryHandle | FileSystemFileHandle>;
}
declare global {
  interface Window {
    showDirectoryPicker?: (opts?: { id?: string; mode?: 'read' | 'readwrite'; startIn?: string }) => Promise<DirHandle>;
  }
}

export const isFolderSyncSupported = () => typeof window !== 'undefined' && typeof window.showDirectoryPicker === 'function';

const TOP_FILES = new Set(['smartreq.json', '.gitignore', 'globals.json', 'globals.secret.json']);
const TOP_DIRS = new Set(['collections', 'environments', 'flows', 'snapshots']);
const MAX_FILE_BYTES = 5 * 1024 * 1024;

export const pickFolder = async (): Promise<DirHandle> => {
  if (!window.showDirectoryPicker) throw new Error('This browser cannot open local folders.');
  return window.showDirectoryPicker({ id: 'smartreq-workspace', mode: 'readwrite' });
};

/** Check (and optionally request, which needs a user gesture) read/write permission. */
export const hasPermission = async (handle: DirHandle, request = false) => {
  const opts: PermissionMode = { mode: 'readwrite' };
  if ((await handle.queryPermission(opts)) === 'granted') return true;
  if (!request) return false;
  return (await handle.requestPermission(opts)) === 'granted';
};

/** Read the workspace files in `root` (ignores anything that isn't part of the format). */
export const readFolder = async (root: DirHandle): Promise<FileMap> => {
  const files: FileMap = {};
  const walk = async (dir: DirHandle, prefix: string, depth: number) => {
    if (depth > 12) return;
    for await (const entry of dir.values()) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.kind === 'directory') {
        if (!prefix && !TOP_DIRS.has(entry.name)) continue;
        if (entry.name.startsWith('.')) continue;
        await walk(entry as unknown as DirHandle, path, depth + 1);
      } else {
        if (!prefix ? !TOP_FILES.has(entry.name) : !entry.name.endsWith('.json')) continue;
        const file = await (entry as FileSystemFileHandle).getFile();
        if (file.size > MAX_FILE_BYTES) continue;
        files[path] = await file.text();
      }
    }
  };
  await walk(root, '', 0);
  return files;
};

const dirFor = async (root: DirHandle, path: string, create: boolean) => {
  const parts = path.split('/').slice(0, -1);
  let dir: FileSystemDirectoryHandle = root;
  for (const part of parts) dir = await dir.getDirectoryHandle(part, { create });
  return dir;
};

/** Apply writes and deletes; then remove directories left empty by the deletes. */
export const applyToFolder = async (root: DirHandle, files: FileMap, write: string[], remove: string[]) => {
  for (const path of write) {
    const dir = await dirFor(root, path, true);
    const handle = await dir.getFileHandle(path.split('/').pop()!, { create: true });
    const stream = await handle.createWritable();
    await stream.write(files[path]);
    await stream.close();
  }
  const touchedDirs = new Set<string>();
  for (const path of remove) {
    try {
      const dir = await dirFor(root, path, false);
      await dir.removeEntry(path.split('/').pop()!);
      const parts = path.split('/');
      for (let i = parts.length - 1; i > 1; i--) touchedDirs.add(parts.slice(0, i).join('/'));
    } catch {
      /* already gone */
    }
  }
  // Deepest first, so a removed folder's parent can be removed too if it ended up empty.
  for (const dirPath of [...touchedDirs].sort((a, b) => b.split('/').length - a.split('/').length)) {
    try {
      const parent = await dirFor(root, dirPath, false);
      const name = dirPath.split('/').pop()!;
      const dir = (await parent.getDirectoryHandle(name)) as unknown as DirHandle;
      let empty = true;
      for await (const _ of dir.values()) {
        empty = false;
        break;
      }
      if (empty) await parent.removeEntry(name);
    } catch {
      /* not empty or already gone */
    }
  }
};

/** Cheap content fingerprint for change detection. */
export const fingerprint = (files: FileMap) => {
  let h = 2166136261;
  for (const path of Object.keys(files).sort()) {
    const s = `${path}\u0000${files[path]}\u0000`;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
  }
  return (h >>> 0).toString(16);
};
