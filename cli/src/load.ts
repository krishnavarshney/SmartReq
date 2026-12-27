/**
 * Load a smartreq/1 workspace folder from disk. Mirrors the app's folder reader:
 * only the format's own files are read, everything else in the folder is ignored.
 */
import { readdir, readFile, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { filesToWorkspace, isSecretName, slugify, type FileMap } from '../../src/storage/fileFormat';
import type { Collection, Environment, Folder, KeyValueItem, RequestNode, Workspace } from '../../src/types';
import type { RequestScope } from '../../src/utils/collection';
import { UsageError } from './errors';

const TOP_FILES = new Set(['smartreq.json', '.gitignore', 'globals.json', 'globals.secret.json']);
const TOP_DIRS = new Set(['collections', 'environments', 'flows', 'snapshots']);
const MAX_FILE_BYTES = 5 * 1024 * 1024;

export const readWorkspaceDir = async (root: string): Promise<FileMap> => {
  const files: FileMap = {};
  const walk = async (dir: string, prefix: string, depth: number) => {
    if (depth > 12) return;
    const entries = await readdir(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if ((!prefix && !TOP_DIRS.has(entry.name)) || entry.name.startsWith('.')) continue;
        await walk(full, path, depth + 1);
      } else if (entry.isFile()) {
        if (!prefix ? !TOP_FILES.has(entry.name) : !entry.name.endsWith('.json')) continue;
        if ((await stat(full)).size > MAX_FILE_BYTES) continue;
        files[path] = await readFile(full, 'utf8');
      }
    }
  };
  await walk(root, '', 0);
  return files;
};

export interface LoadedWorkspace {
  root: string;
  workspace: Workspace;
  /** Files that could not be parsed and were skipped. */
  warnings: string[];
  /** Files that were left out and mustn't be overwritten. */
  kept: string[];
  /** Environment id → its folder under snapshots/. */
  snapshotDirs: Map<string | null, string>;
}

export const loadWorkspace = async (dir: string): Promise<LoadedWorkspace> => {
  const root = resolve(dir);
  let info;
  try {
    info = await stat(root);
  } catch {
    throw new UsageError(`${dir} does not exist.`);
  }
  if (!info.isDirectory()) throw new UsageError(`${dir} is not a folder. Point the CLI at a folder saved with SmartReq's folder sync.`);
  const files = await readWorkspaceDir(root);
  if (!files['smartreq.json']) {
    throw new UsageError(`${dir} has no smartreq.json, so it isn't a SmartReq workspace. In the app, open Collections › Save to a folder (Git) to create one.`);
  }
  const { workspace, warnings, kept, snapshotDirs } = filesToWorkspace(files);
  return { root, workspace, warnings, kept, snapshotDirs };
};

export const findEnvironment = (ws: Workspace, name: string): Environment => {
  const want = name.trim().toLowerCase();
  const env = ws.environments.find((e) => e.name.toLowerCase() === want || slugify(e.name) === slugify(name));
  if (!env) {
    const names = ws.environments.map((e) => e.name);
    throw new UsageError(`No environment named "${name}". ${names.length ? `Available: ${names.join(', ')}.` : 'This workspace has no environments.'}`);
  }
  return env;
};

/**
 * Parse `--var KEY=value` overrides. A bare `--var KEY` reads the value from the process
 * environment, which is how CI secrets get in without being written on the command line.
 */
export const parseVarOverrides = (vars: string[], processEnv: NodeJS.ProcessEnv = process.env): KeyValueItem[] =>
  vars.map((raw, i) => {
    const eq = raw.indexOf('=');
    const key = (eq === -1 ? raw : raw.slice(0, eq)).trim();
    if (!key) throw new UsageError(`--var "${raw}" has no name. Use --var NAME=value or --var NAME.`);
    let value: string;
    if (eq === -1) {
      const fromEnv = processEnv[key];
      if (fromEnv === undefined) throw new UsageError(`--var ${key} reads $${key} from the environment, but it isn't set.`);
      value = fromEnv;
    } else value = raw.slice(eq + 1);
    return { id: -1000 - i, key, value, enabled: true };
  });

const dedupe = (items: KeyValueItem[]) => {
  const merged = new Map<string, KeyValueItem>();
  for (const kv of items) if (kv.key && kv.enabled !== false) merged.set(kv.key.toLowerCase(), kv);
  return [...merged.values()];
};

/** Every collection's and folder's own variables, for the missing-secret check. */
const nodeVariables = (nodes: (Collection | RequestNode)[]): KeyValueItem[] =>
  nodes.flatMap((n) => (n.type === 'request' ? [] : [...((n as Collection | Folder).variables ?? []), ...nodeVariables(n.children)]));

/**
 * Globals, then collection and folder variables, then the environment, then --var overrides
 * (later entries win). `variables` is the list without a scope; `forScope` layers one in.
 */
export const resolveVariables = (ws: Workspace, env: Environment | null, overrides: KeyValueItem[]) => {
  const upper = [...(env?.variables ?? []), ...overrides];
  const forScope = (scope: RequestScope) => dedupe([...ws.globals, ...scope.variables, ...upper]);
  const variables = forScope({ variables: [] });
  // Secret values live in *.secret.json, which isn't in Git: on CI they are usually missing.
  const overridden = new Set(dedupe(upper).filter((v) => v.value).map((v) => v.key.toLowerCase()));
  const missingSecrets = [...new Set([...variables, ...dedupe(nodeVariables(ws.collections))].filter((v) => isSecretName(v.key) && !v.value && !overridden.has(v.key.toLowerCase())).map((v) => v.key))];
  return { variables, forScope, missingSecrets };
};
