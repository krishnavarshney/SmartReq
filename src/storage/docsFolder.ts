/** Saves a docs site to a folder the person picks (File System Access API). Same rules as the CLI. */
import { MANIFEST, planOutput, type SiteFiles } from '../engine/docs/site';
import type { DirHandle } from './folderSync';

const listFiles = async (root: DirHandle): Promise<string[]> => {
  const out: string[] = [];
  const walk = async (dir: DirHandle, prefix: string) => {
    for await (const entry of dir.values()) {
      const path = `${prefix}${entry.name}`;
      if (entry.kind === 'file') out.push(path);
      else if (path !== '.git') await walk(entry as unknown as DirHandle, `${path}/`);
    }
  };
  await walk(root, '');
  return out;
};

const folderOf = async (root: DirHandle, path: string, create: boolean) => {
  let dir: FileSystemDirectoryHandle = root;
  for (const part of path.split('/').slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create });
  return dir;
};
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1);

const isEmpty = async (dir: DirHandle) => {
  for await (const _ of dir.values()) return false;
  return true;
};

/** Returns the reason when the folder can't be used; nothing is written then. */
export const saveDocsTo = async (root: DirHandle, files: SiteFiles): Promise<{ refused?: string }> => {
  const existing = await listFiles(root);
  const manifest = existing.includes(MANIFEST) ? await (await (await root.getFileHandle(MANIFEST)).getFile()).text() : undefined;
  const plan = planOutput(existing, manifest, files);
  if (plan.refuse) return { refused: `“${root.name}” ${plan.refuse}.` };
  for (const path of plan.remove) {
    await (await folderOf(root, path, false)).removeEntry(nameOf(path));
    for (let at = path.lastIndexOf('/'); at > 0; at = path.lastIndexOf('/', at - 1)) {
      const parent = await folderOf(root, path.slice(0, at), false);
      const name = nameOf(path.slice(0, at));
      if (!(await isEmpty((await parent.getDirectoryHandle(name)) as unknown as DirHandle))) break;
      await parent.removeEntry(name);
    }
  }
  for (const [path, content] of Object.entries(files)) {
    const stream = await (await (await folderOf(root, path, true)).getFileHandle(nameOf(path), { create: true })).createWritable();
    await stream.write(content as FileSystemWriteChunkType);
    await stream.close();
  }
  return {};
};
