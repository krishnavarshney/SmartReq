import { test, expect, seed, request, openApp, MOCK } from './fixtures';
import { chromium, type Page, type PlaywrightTestOptions } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const pickContextOptions = (use: Partial<PlaywrightTestOptions> & { baseURL?: string; viewport?: { width: number; height: number } | null }) => ({
  baseURL: use.baseURL,
  viewport: use.viewport ?? undefined,
  headless: true,
});

/**
 * Automated browsers can't drive the native folder picker, so the picker is swapped
 * for an OPFS directory (same FileSystemDirectoryHandle API). Everything after the
 * picker (reads, writes, deletes, permission checks, change detection) is real.
 */
const useFakeFolder = (page: Page) =>
  page.addInitScript(() => {
    (window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker = async () => {
      const root = await navigator.storage.getDirectory();
      return root.getDirectoryHandle('repo', { create: true });
    };
  });

const readFake = (page: Page) =>
  page.evaluate(async () => {
    const out: Record<string, string> = {};
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      // @ts-expect-error values() is not in the DOM lib yet
      for await (const e of dir.values()) {
        const p = prefix ? `${prefix}/${e.name}` : e.name;
        if (e.kind === 'directory') await walk(e, p);
        else out[p] = await (await e.getFile()).text();
      }
    };
    const root = await navigator.storage.getDirectory();
    await walk(await root.getDirectoryHandle('repo', { create: true }), '');
    return out;
  });

const writeFake = (page: Page, path: string, content: string) =>
  page.evaluate(
    async ([path, content]) => {
      let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('repo', { create: true });
      const parts = path.split('/');
      for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part, { create: true });
      const w = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
      await w.write(content);
      await w.close();
    },
    [path, content] as const
  );

const workspace = {
  id: 'ws',
  name: 'Team',
  collections: [{ id: 'c1', type: 'collection', name: 'Users API', children: [{ id: 'r1', type: 'request', name: 'Get user', request: request(`${MOCK}/users/1`), responses: [] }] }],
  environments: [{ id: 'e1', name: 'Staging', variables: [{ id: 1, key: 'apiToken', value: 's3cr3t', enabled: true }] }],
  globals: [],
  activeEnvironmentId: null,
  flows: [],
};

test.beforeEach(async ({ page }) => {
  await useFakeFolder(page);
  await seed(page, { storage: { apiWorkspace_v2: workspace } });
  await openApp(page);
  await page.evaluate(async () => (await navigator.storage.getDirectory()).removeEntry('repo', { recursive: true }).catch(() => {}));
});

const connect = async (page: Page) => {
  await page.getByRole('button', { name: /Save to a folder/ }).click();
  await page.getByRole('button', { name: /Choose folder/ }).click();
};

test('writes the workspace as Git-friendly files, secrets kept separate', async ({ page }) => {
  await connect(page);
  await expect(page.getByText(/Saved your workspace to repo/)).toBeVisible();
  const files = await readFake(page);
  expect(Object.keys(files).sort()).toEqual(
    ['.gitignore', 'collections/users-api/collection.json', 'collections/users-api/get-user.request.json', 'environments/staging.json', 'environments/staging.secret.json', 'globals.json', 'smartreq.json'].sort()
  );
  expect(files['environments/staging.json']).not.toContain('s3cr3t');
  expect(files['.gitignore']).toContain('*.secret.json');
});

test('edits in the app are saved to the folder; renames move files', async ({ page }) => {
  await connect(page);
  await expect(page.getByText(/Saved your workspace/)).toBeVisible();
  await page.keyboard.press('Escape'); // close the sync popover
  await page.getByRole('treeitem', { name: /Get user/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Rename/ }).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('Fetch user');
  await page.keyboard.press('Enter');
  await expect.poll(async () => Object.keys(await readFake(page)), { timeout: 5000 }).toContain('collections/users-api/fetch-user.request.json');
  expect(Object.keys(await readFake(page))).not.toContain('collections/users-api/get-user.request.json');
});

test('changes made outside SmartReq (git pull) load when the tab regains focus', async ({ page }) => {
  await connect(page);
  await expect(page.getByText(/Saved your workspace/)).toBeVisible();
  await writeFake(
    page,
    'collections/users-api/added-by-teammate.request.json',
    JSON.stringify({ id: 'r2', name: 'Added by teammate', method: 'GET', url: `${MOCK}/users/2` })
  );
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('treeitem', { name: /Added by teammate/ })).toBeVisible();
});

test('reconnects to the same folder after a reload', async ({ browser }, testInfo) => {
  // Playwright's default contexts are off-the-record, where Chromium keeps the origin-private
  // file system in memory. Restoring a saved handle to it after a reload crashed the whole
  // browser in GitHub Actions. A normal on-disk profile matches what users run.
  void browser;
  const profile = await mkdtemp(join(tmpdir(), 'smartreq-folder-'));
  const context = await chromium.launchPersistentContext(profile, { ...pickContextOptions(testInfo.project.use) });
  const page = context.pages()[0] ?? (await context.newPage());
  await useFakeFolder(page);
  await seed(page, { storage: { apiWorkspace_v2: workspace } });
  await openApp(page);
  try {
  // This has crashed the tab in GitHub Actions only; record what the browser did so a failure explains itself.
  const events: string[] = [];
  page.on('console', (m) => m.type() !== 'debug' && events.push(`console.${m.type()}: ${m.text()}`));
  page.on('pageerror', (e) => events.push(`pageerror: ${e.stack ?? e.message}`));
  page.on('crash', () => events.push('the tab crashed'));
  page.on('framenavigated', (f) => f === page.mainFrame() && events.push(`navigated: ${f.url()}`));
  context.on('close', () => events.push('the browser context closed'));
  // Log around the native calls the app makes with the restored folder handle on startup.
  await page.addInitScript(() => {
    const log = (msg: string) => console.log(`[probe] ${Math.round(performance.timeOrigin + performance.now()) % 100000} ${msg}`);
    log('page start');
    addEventListener('pagehide', () => log('pagehide'));
    const fileProto = (globalThis as unknown as { FileSystemFileHandle?: { prototype: Record<string, unknown> } }).FileSystemFileHandle?.prototype;
    const createWritable = fileProto?.createWritable as ((...a: unknown[]) => Promise<{ close: () => Promise<void> }>) | undefined;
    if (fileProto && createWritable) {
      fileProto.createWritable = async function (this: { name: string }, ...args: unknown[]) {
        log(`write open ${this.name}`);
        const stream = await createWritable.apply(this, args);
        const close = stream.close.bind(stream);
        stream.close = async () => {
          await close();
          log(`write closed ${this.name}`);
        };
        return stream;
      };
    }
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (this: IDBObjectStore, key: IDBValidKey | IDBKeyRange) {
      const label = String(key);
      log(`idb get ${label}`);
      const request = get.call(this, key);
      request.addEventListener('success', () => log(`idb got ${label}`));
      request.addEventListener('error', () => log(`idb error ${label}`));
      return request;
    };
    const proto = (globalThis as unknown as { FileSystemHandle?: { prototype: Record<string, unknown> } }).FileSystemHandle?.prototype;
    for (const name of ['queryPermission', 'requestPermission']) {
      const original = proto?.[name] as ((...a: unknown[]) => Promise<unknown>) | undefined;
      if (!proto || !original) continue;
      proto[name] = async function (this: unknown, ...args: unknown[]) {
        log(`${name} start`);
        const result = await original.apply(this, args);
        log(`${name} -> ${String(result)}`);
        return result;
      };
    }
  });
  // Load once more so the probes above are active on the page that connects the folder.
  await page.reload();
  await connect(page);
  await expect(page.getByText(/Saved your workspace/)).toBeVisible();
  events.push('reloading');
  await page.evaluate(() => console.log('[probe] reload requested'));
  await page.reload();
  try {
    await expect(page.getByRole('button', { name: /Synced with folder repo/ })).toBeVisible();
  } catch (error) {
    throw new Error(`${(error as Error).message}\n\nBrowser events:\n${events.join('\n')}`);
  }
  } finally {
    await context.close();
    await rm(profile, { recursive: true, force: true });
  }
});

test('connecting to a folder that already has a workspace asks which side to keep', async ({ page }) => {
  await writeFake(page, 'smartreq.json', JSON.stringify({ format: 'smartreq/1', name: 'Repo', collections: ['repo-api'], environments: [], flows: [] }));
  await writeFake(page, 'collections/repo-api/collection.json', JSON.stringify({ id: 'rc', name: 'Repo API', order: [] }));
  await connect(page);
  await expect(page.getByText(/Both this browser and the folder changed/)).toBeVisible();
  await page.getByRole('button', { name: 'Keep folder version' }).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('treeitem', { name: /Repo API/ })).toBeVisible();
  await expect(page.getByRole('treeitem', { name: /Users API/ })).toHaveCount(0);
});
