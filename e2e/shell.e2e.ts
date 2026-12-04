import { test, expect, seed } from './fixtures';

test.beforeEach(async ({ page }) => {
  await seed(page);
  await page.goto('/');
});

test('command palette switches modes from the keyboard', async ({ page }) => {
  await page.keyboard.press('Control+k');
  // The palette is lazy-loaded: wait for its input before typing.
  await expect(page.getByPlaceholder(/Search requests and commands/)).toBeFocused();
  await page.keyboard.type('bulk');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('navigation', { name: 'Workspace mode' }).first().locator('[aria-current="page"]')).toHaveText(/Bulk/);
});

test('settings dialog traps focus and returns it on close', async ({ page }) => {
  const trigger = page.getByRole('button', { name: /open settings/i });
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  for (let i = 0; i < 25; i++) await page.keyboard.press('Tab');
  expect(await page.evaluate(() => !!document.activeElement?.closest('[role=dialog]'))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
});

test('theme switches and persists across reloads', async ({ page }) => {
  await page.getByRole('button', { name: 'Change theme' }).click();
  await page.getByRole('menuitem', { name: /Light/ }).click();
  await expect(page.locator('html')).toHaveClass(/light/);
  await page.reload();
  await expect(page.locator('html')).toHaveClass(/light/);
});

test('large collections render only visible rows and stay keyboard navigable', async ({ page }) => {
  const children = Array.from({ length: 1000 }, (_, i) => ({
    id: `r${i}`,
    type: 'request',
    name: `Request ${i}`,
    request: { method: 'GET', url: `http://x/${i}`, queryParams: [], headers: [], auth: { type: 'none' }, body: { type: 'none' }, settings: { followRedirects: true } },
    responses: [],
  }));
  await page.evaluate((ws) => {
    localStorage.setItem('apiWorkspace_v2', JSON.stringify(ws));
  }, { collections: [{ id: 'c', type: 'collection', name: 'Big', children }], environments: [], activeEnvironmentId: null, globals: [], flows: [] });
  await page.reload();
  const items = page.getByRole('treeitem');
  await expect(items.first()).toBeVisible();
  expect(await items.count()).toBeLessThan(120);
  await items.first().focus();
  await page.keyboard.press('End');
  await expect(page.locator(':focus')).toContainText('Request 999');
});
