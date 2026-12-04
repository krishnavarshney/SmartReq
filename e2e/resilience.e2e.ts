import { test, expect, seed, openApp } from './fixtures';

test('corrupted saved data is reset with a notice instead of crashing the workspace', async ({ page }) => {
  // Not an array: before validation this crashed Bulk mode on every load.
  await seed(page, { storage: { appMode_v1: 'bulk', bulkData_v1: { corrupted: true } } });
  await openApp(page);
  await expect(page.getByText(/Bulk data couldn't be read and was reset/)).toBeVisible();
  await expect(page.getByText(/Request template/).first()).toBeVisible();
  await expect(page.getByRole('alert').filter({ hasText: /hit an error/ })).toHaveCount(0);
});

test('saved data moves from localStorage into IndexedDB and survives reloads', async ({ page }) => {
  const ws = { collections: [{ id: 'c1', type: 'collection', name: 'Migrated collection', children: [] }], environments: [], activeEnvironmentId: null, globals: [], flows: [] };
  await seed(page, { storage: { apiWorkspace_v2: ws } });
  await openApp(page);
  await expect(page.getByText('Migrated collection')).toBeVisible();
  // Gone from localStorage, now in IndexedDB.
  expect(await page.evaluate(() => localStorage.getItem('apiWorkspace_v2'))).toBeNull();
  await page.reload();
  await expect(page.getByText('Migrated collection')).toBeVisible();
});
