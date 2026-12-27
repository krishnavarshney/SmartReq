import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { test, expect, seed, request, openApp } from './fixtures';

type Hit = { env: string; method: string; path: string; key: string };

/** Two servers of the same API. Tests change what they answer. */
const servers: Record<string, { server: Server; url: string }> = {};
let hits: Hit[] = [];
let patch: Record<string, (order: Record<string, unknown>) => unknown> = {};
let count = 0;

const order = (base: string) => ({ id: 1042, status: 'paid', total: 129.5, currency: 'EUR', customer: { name: 'Mara Lind', email: 'mara@example.com' }, items: [{ sku: 'LAMP-01', price: 89.5 }], self: `${base}/orders/1042` });

const start = async (env: string) => {
  const server = createServer((rq, rs) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*' };
    if (rq.method === 'OPTIONS') return void rs.writeHead(204, cors).end();
    hits.push({ env, method: rq.method!, path: rq.url!, key: String(rq.headers['x-api-key'] ?? '') });
    const { total, ...rest } = order(servers[env].url);
    const body = { ...rest, echo: `key ${rq.headers['x-api-key']}`, total };
    rs.writeHead(200, { ...cors, 'content-type': 'application/json' });
    rs.end(JSON.stringify(patch[env]?.(body) ?? body));
  });
  await new Promise<void>((r) => server.listen(0, r));
  servers[env] = { server, url: `http://localhost:${(server.address() as AddressInfo).port}` };
};

const item = (id: string, name: string, path: string, extra = {}) => ({
  id,
  type: 'request',
  name,
  request: { ...request(`{{baseUrl}}${path}`), headers: [{ id: 1, key: 'X-Api-Key', value: '{{apiKey}}', enabled: true }], ...extra },
  responses: [],
});

const workspace = () => ({
  id: 'ws',
  name: 'Shop',
  globals: [],
  flows: [],
  activeEnvironmentId: 'staging',
  environments: ['Staging', 'Production'].map((name) => ({
    id: name.toLowerCase(),
    name,
    protected: name === 'Production',
    variables: [
      { id: 1, key: 'baseUrl', value: servers[name].url, enabled: true },
      { id: 2, key: 'apiKey', value: `${name.toLowerCase()}-key-0001`, enabled: true },
    ],
  })),
  collections: [
    {
      id: 'c1',
      type: 'collection',
      name: 'Orders',
      children: [
        item('get-order', 'Get order', '/orders/1042'),
        item('list', 'List orders', '/orders'),
        item('create', 'Create order', '/orders', { method: 'POST' }),
        item('sneaky', 'Sneaky order', '/sneaky', { preRequestScript: "pm.request.method = 'POST';" }),
      ],
    },
  ],
});

/** The native folder picker can't be driven, so an OPFS directory stands in (see folder-sync.e2e.ts). */
const useFakeFolder = (page: Page) =>
  page.addInitScript(() => {
    (window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker = async () =>
      (await navigator.storage.getDirectory()).getDirectoryHandle('repo', { create: true });
  });

const snapshotFiles = (page: Page) =>
  page.evaluate(async () => {
    const out: Record<string, string> = {};
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      // @ts-expect-error values() is not in the DOM lib yet
      for await (const e of dir.values()) {
        if (e.kind === 'directory') await walk(e, `${prefix}${e.name}/`);
        else if (prefix.startsWith('snapshots/')) out[prefix + e.name] = await (await e.getFile()).text();
      }
    };
    await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('repo', { create: true }), '');
    return out;
  });

const writeFile = (page: Page, path: string, content: string) =>
  page.evaluate(
    async ([path, content]) => {
      let dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('repo');
      const parts = path.split('/');
      for (const p of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(p, { create: true });
      const w = await (await dir.getFileHandle(parts.at(-1)!, { create: true })).createWritable();
      await w.write(content);
      await w.close();
    },
    [path, content] as const
  );

const send = async (page: Page) => {
  const before = hits.length;
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect.poll(() => hits.length).toBe(before + 1);
  await expect(page.getByText('200 OK').first()).toBeVisible();
};
const openRequest = (page: Page, name = 'Get order') => page.getByRole('treeitem', { name: new RegExp(name) }).click();
const saveSnapshot = async (page: Page) => {
  await page.getByRole('button', { name: 'Save snapshot' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Save snapshot' }).click();
  await expect(page.getByRole('dialog')).toBeHidden();
};

test.beforeAll(async () => {
  await start('Staging');
  await start('Production');
});
test.afterAll(() => Object.values(servers).forEach(({ server }) => server.close()));
test.beforeEach(async ({ page }) => {
  hits = [];
  patch = {};
  count = 0;
  await useFakeFolder(page);
  await seed(page, { storage: { apiWorkspace_v2: workspace() } });
  await openApp(page);
});

test('compares a response with another environment, without showing either secret', async ({ page, errors }) => {
  patch.Production = (o) => ({ ...o, total: '129.50' });
  await openRequest(page);
  await send(page);
  await page.getByRole('button', { name: 'Compare', exact: true }).click();
  await page.getByRole('menuitem', { name: 'With another environment…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Compare environments' });
  await expect(dialog.getByRole('list', { name: 'Changes' }).getByRole('listitem')).toHaveCount(1);
  await expect(dialog.getByRole('listitem')).toContainText('$.total');
  expect(hits.map((h) => [h.env, h.key])).toEqual([
    ['Staging', 'staging-key-0001'],
    ['Production', 'production-key-0001'],
  ]);

  await dialog.getByRole('button', { name: 'Ignore $.total' }).click();
  await expect(dialog.getByText('No differences', { exact: true })).toBeVisible();
  await dialog.getByText('Values too', { exact: true }).click();
  // The address and the echoed key differ, and neither is a change.
  await expect(dialog.getByText('No differences', { exact: true })).toBeVisible();
  await dialog.getByText(/^Body/).click();
  await expect(dialog).toContainText('[redacted]');
  await expect(dialog).not.toContainText('key-0001');
  expect(errors).toEqual([]);
});

test('compares a folder, asks about a protected environment and never sends a POST', async ({ page }) => {
  patch.Production = (o) => ({ ...o, status: 1 });
  await page.getByRole('treeitem', { name: /^Orders/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Compare environments…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Compare environments' });
  await dialog.getByRole('button', { name: 'Compare', exact: true }).click();
  const prompt = page.getByRole('dialog', { name: /Comparison blocked/ });
  await expect(prompt).toContainText('Production');
  await prompt.getByRole('button', { name: 'Cancel' }).click();
  await expect(prompt).toBeHidden();
  expect(hits).toEqual([]);

  await dialog.getByRole('button', { name: 'Compare', exact: true }).click();
  await prompt.getByRole('button', { name: /anyway|once/i }).click();
  await expect(dialog.getByRole('status')).toContainText('0 the same, 2 different, 2 not compared');
  await expect(dialog.getByText('POST could change data in both environments')).toBeVisible();
  await expect(dialog.getByText(/pre-request script changes the method to POST/)).toBeVisible();
  expect(new Set(hits.map((h) => h.method))).toEqual(new Set(['GET']));
  expect(hits.filter((h) => h.path === '/sneaky')).toEqual([]);
  await dialog.getByRole('button', { name: /Get order/ }).click();
  await expect(dialog.getByRole('list', { name: 'Changes' })).toContainText('$.status');
});

test('saves a snapshot, shows what changed, and accepts it', async ({ page, errors }) => {
  await openRequest(page);
  await send(page);
  await page.getByRole('button', { name: 'Save snapshot' }).click();
  const dialog = page.getByRole('dialog', { name: 'Save snapshot' });
  await expect(dialog.getByLabel('Snapshot file')).toContainText('"$.total": "number"');
  await dialog.getByText('Values too', { exact: true }).click();
  await expect(dialog.getByLabel('Snapshot file')).toContainText('key [redacted]');
  await expect(dialog).not.toContainText('key-0001');
  await dialog.getByText('Fields and types', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Save snapshot' }).click();
  await expect(page.getByRole('button', { name: 'Matches snapshot' })).toBeVisible();

  patch.Staging = (o) => ({ ...o, total: '129.50', currency: undefined });
  await send(page);
  await page.getByRole('button', { name: '2 changes' }).click();
  const changes = page.getByRole('dialog', { name: 'Snapshot' });
  await expect(changes.getByRole('list', { name: 'Changes' })).toContainText('$.currency');
  await changes.getByRole('button', { name: 'Ignore $.currency' }).click();
  await changes.getByRole('button', { name: 'Save rules only' }).click();
  await page.getByRole('button', { name: '1 change', exact: true }).click();
  await changes.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Matches snapshot' })).toBeVisible();
  // Survives a reload.
  await page.waitForTimeout(600);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Matches snapshot' })).toBeVisible();
  expect(errors).toEqual([]);
});

test('finds fields that change by sending the request twice', async ({ page }) => {
  patch.Staging = (o) => ({ ...o, requestId: `r-${count++}` });
  await openRequest(page);
  await send(page);
  await page.getByRole('button', { name: 'Save snapshot' }).click();
  const dialog = page.getByRole('dialog', { name: 'Save snapshot' });
  await dialog.getByText('Values too', { exact: true }).click();
  await dialog.getByRole('button', { name: 'Find changing fields' }).click();
  await expect(dialog.getByRole('status')).toContainText('Added 1 field');
  await expect(dialog.getByRole('list', { name: 'Rules' })).toContainText('$.requestId');
  await dialog.getByRole('button', { name: 'Save snapshot' }).click();
  await send(page);
  await expect(page.getByRole('button', { name: 'Matches snapshot' })).toBeVisible();
  expect(hits).toHaveLength(4);

  await openRequest(page, 'Create order');
  await send(page);
  await page.getByRole('button', { name: 'Save snapshot' }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Find changing fields' })).toHaveCount(0);
});

test('writes snapshots to the folder, picks up others, and leaves an unreadable one alone', async ({ page }) => {
  await page.getByRole('button', { name: /Save to a folder/ }).click();
  await page.getByRole('button', { name: /Choose folder/ }).click();
  await expect(page.getByText(/Saved your workspace to repo/)).toBeVisible();
  await page.keyboard.press('Escape');
  await openRequest(page);
  await send(page);
  await saveSnapshot(page);
  await expect.poll(async () => Object.keys(await snapshotFiles(page))).toHaveLength(1);
  const [[path, text]] = Object.entries(await snapshotFiles(page));
  expect(path).toMatch(/^snapshots\/staging\/get-order-[0-9a-f]{8}\.json$/);

  // As if the CLI or a teammate changed it.
  await writeFile(page, path, text.replace('"$.total": "number"', '"$.total": "string"'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByRole('button', { name: '1 change', exact: true })).toBeVisible();

  const conflicted = `<<<<<<< HEAD\n${text}`;
  await writeFile(page, path, conflicted);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  // The last version that could be read is still checked against.
  await page.getByRole('button', { name: '1 change', exact: true }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(page.getByText(/Saved in this browser only\. The snapshot file in your folder can't be read/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Matches snapshot' })).toBeVisible();
  await page.waitForTimeout(1500);
  expect(await snapshotFiles(page)).toEqual({ [path]: conflicted });
});

test.describe('on a phone', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });
  test('snapshots and compare fit the screen', async ({ page }) => {
    await page.getByRole('button', { name: /toggle sidebar/i }).click();
    await openRequest(page);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByRole('button', { name: /^Examples/ }).click();
    await page.getByRole('menuitem', { name: 'Save snapshot' }).click();
    const dialog = page.getByRole('dialog', { name: 'Save snapshot' });
    await expect(dialog.getByLabel('Snapshot file')).toBeVisible();
    const fits = () => page.evaluate(() => [...document.querySelectorAll('[role=dialog] button, [role=dialog] li')].every((e) => e.getBoundingClientRect().right <= innerWidth + 0.5) && document.documentElement.scrollWidth <= innerWidth);
    expect(await fits()).toBe(true);
    await dialog.getByRole('button', { name: 'Save snapshot' }).click();
    await expect(page.getByRole('button', { name: /^Matches/ })).toBeVisible();
    patch.Production = (o) => ({ ...o, total: '129.50' });
    await page.getByRole('button', { name: 'Compare', exact: true }).click();
    await page.getByRole('menuitem', { name: 'With another environment…' }).click();
    await expect(page.getByRole('list', { name: 'Changes' })).toContainText('$.total');
    expect(await fits()).toBe(true);
  });
});
