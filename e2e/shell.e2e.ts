import { test, expect, seed, openApp, MOCK } from './fixtures';

test.beforeEach(async ({ page }) => {
  await seed(page);
  await openApp(page);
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

test('SegmentedControl updates active contrast on live theme switch and supports arrow-key navigation', async ({ page }) => {
  await page.getByRole('button', { name: /new request/i }).first().click();
  const url = page.getByRole('combobox', { name: 'Request URL' });
  await url.click();
  await page.keyboard.type(`${MOCK}/echo`);
  await page.getByRole('button', { name: /^Send$/i }).click();

  const pretty = page.getByRole('radio', { name: 'Pretty' });
  const raw = page.getByRole('radio', { name: 'Raw' });
  await expect(pretty).toBeVisible();
  await expect(pretty).toHaveAttribute('data-state', 'on');

  // Arrow-key navigation with roving tabindex
  await pretty.focus();
  await page.keyboard.press('ArrowRight');
  await expect(raw).toBeFocused();
  await page.keyboard.press('Space');
  await expect(raw).toHaveAttribute('data-state', 'on');
  await page.keyboard.press('ArrowLeft');
  await expect(pretty).toBeFocused();
  await page.keyboard.press('Space');
  await expect(pretty).toHaveAttribute('data-state', 'on');

  // Live Dark -> Light switch immediately updates active pill background without reload
  const darkBg = await pretty.evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.getByRole('button', { name: 'Change theme' }).click();
  await page.getByRole('menuitem', { name: /Light/ }).click();
  await expect(page.locator('html')).toHaveClass(/light/);
  const lightStyles = await pretty.evaluate((el) => ({
    bg: getComputedStyle(el).backgroundColor,
    color: getComputedStyle(el).color,
    hasShadowRoot: !!el.shadowRoot,
  }));
  expect(lightStyles.hasShadowRoot).toBe(false);
  expect(lightStyles.bg).not.toBe(darkBg);
  expect(lightStyles.bg).toBe('rgb(255, 255, 255)');
});

test.describe('large collections', () => {
  test.beforeEach(async ({ page }) => {
    const children = Array.from({ length: 1000 }, (_, i) => ({
      id: `r${i}`,
      type: 'request',
      name: `Request ${i}`,
      request: { method: 'GET', url: `http://x/${i}`, queryParams: [], headers: [], auth: { type: 'none' }, body: { type: 'none' }, settings: { followRedirects: true } },
      responses: [],
    }));
    // A fresh context: the suite-level seed already ran for this page, so open a new one.
    await page.context().clearCookies();
    await page.evaluate(() => indexedDB.deleteDatabase('smartreq'));
    await page.evaluate((ws) => {
      localStorage.setItem('apiWorkspace_v2', JSON.stringify(ws));
    }, { collections: [{ id: 'c', type: 'collection', name: 'Big', children }], environments: [], activeEnvironmentId: null, globals: [], flows: [] });
    await page.reload();
    await expect(page.getByRole('banner')).toBeVisible();
  });

  test('render only visible rows and stay keyboard navigable', async ({ page }) => {
    const items = page.getByRole('treeitem');
    await expect(items.first()).toBeVisible();
    expect(await items.count()).toBeLessThan(120);
    await items.first().focus();
    await page.keyboard.press('End');
    await expect(page.locator(':focus')).toContainText('Request 999');
  });
});

test.describe('first-run welcome screen', () => {
  test('never opens the onboarding modal on fresh load and surfaces all migration paths', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
    const page = await context.newPage();
    await seed(page, { onboarded: false });
    await openApp(page);

    await expect(page.getByRole('heading', { name: 'Welcome to SmartReq' })).toBeVisible();
    await expect(page.getByRole('button', { name: /Import.*OpenAPI \/ Swagger, Postman, Insomnia, Bruno, HAR or cURL/i })).toBeVisible();
    await expect(
      page.getByText(/Group related requests into collections, sync a Git folder, or import from OpenAPI \/ Swagger, Postman, Insomnia, Bruno, HAR or cURL\./)
    ).toBeVisible();
    await expect(page.getByRole('button', { name: /Sync a Git folder/i })).toBeVisible();

    // Wait past the old 600ms onboarding timer and verify no dialog interrupts the user.
    await page.waitForTimeout(800);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await context.close();
  });

  test('Try an example opens the tab and auto-sends the request immediately', async ({ page }) => {
    await page.route('https://jsonplaceholder.typicode.com/users/1', async (route) => {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ id: 1, name: 'Leanne Graham', username: 'Bret' }),
      });
    });

    await page.getByRole('button', { name: /Try an example/i }).click();
    await expect(page.getByRole('combobox', { name: 'Request URL' })).toHaveValue('https://jsonplaceholder.typicode.com/users/1');
    await expect(page.getByText('Leanne Graham')).toBeVisible();
  });
});
