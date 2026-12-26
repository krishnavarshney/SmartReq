import { test, expect, seed, request, openApp, MOCK } from './fixtures';
import { chromium, type Page, type PlaywrightTestOptions } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const contextOptions = (use: Partial<PlaywrightTestOptions>) => ({ baseURL: use.baseURL, viewport: use.viewport ?? undefined, headless: true });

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

test('reconnects to the same folder after a reload', async ({}, testInfo) => {
  // Playwright's default contexts are off the record, so Chromium keeps the origin-private
  // file system (our stand-in for a real folder) in memory. Restoring a saved handle to it
  // after a reload crashed the whole browser on GitHub's runners. A normal on-disk profile
  // avoids that and is what users run anyway.
  const profile = await mkdtemp(join(tmpdir(), 'smartreq-folder-'));
  const context = await chromium.launchPersistentContext(profile, contextOptions(testInfo.project.use));
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await useFakeFolder(page);
    await seed(page, { storage: { apiWorkspace_v2: workspace } });
    await openApp(page);
    await connect(page);
    await expect(page.getByText(/Saved your workspace/)).toBeVisible();
    await page.reload();
    await expect(page.getByRole('button', { name: /Synced with folder repo/ })).toBeVisible();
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

test('a request with merge conflict markers survives loading, editing and saving', async ({ page }) => {
  await connect(page);
  await expect(page.getByText(/Saved your workspace/)).toBeVisible();
  const path = 'collections/users-api/get-user.request.json';
  const conflicted = `<<<<<<< HEAD\n${(await readFake(page))[path]}`;
  await writeFake(page, path, conflicted);
  await writeFake(page, 'collections/users-api/list-users.request.json', JSON.stringify({ id: 'r2', name: 'List users', method: 'GET', url: `${MOCK}/users` }));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('treeitem', { name: /List users/ })).toBeVisible();
  await expect(page.getByText(/1 unreadable file skipped and left as it is/)).toBeVisible();

  await page.keyboard.press('Escape');
  await page.getByRole('treeitem', { name: /List users/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Rename/ }).click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('All users');
  await page.keyboard.press('Enter');
  await expect.poll(async () => Object.keys(await readFake(page)), { timeout: 5000 }).toContain('collections/users-api/all-users.request.json');
  expect((await readFake(page))[path]).toBe(conflicted);

  // Fixing the file brings the request back.
  await writeFake(page, path, conflicted.replace('<<<<<<< HEAD\n', ''));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('treeitem', { name: /Get user/ })).toBeVisible();
});

test("connecting a repository keeps the project's own .gitignore rules", async ({ page }) => {
  await writeFake(page, '.gitignore', 'node_modules\n');
  await connect(page);
  await expect(page.getByText(/Saved your workspace/)).toBeVisible();
  const text = (await readFake(page))['.gitignore'];
  expect(text).toContain('node_modules');
  expect(text).toContain('*.secret.json');
});
