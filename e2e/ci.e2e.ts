import { readFile } from 'node:fs/promises';
import type { Page } from '@playwright/test';
import { test, expect, seed, openApp } from './fixtures';

const kv = (id: number, key: string, value = '') => ({ id, key, value, enabled: true });
const call = (id: string, name: string, method: string, path: string, headers: unknown[] = []) => ({
  id,
  type: 'request',
  name,
  responses: [],
  request: { method, url: `{{baseUrl}}${path}`, queryParams: [], headers, auth: { type: 'inherit' }, body: { type: 'none' }, settings: { followRedirects: true } },
});
const workspace = {
  collections: [
    { id: 'orders', type: 'collection', name: 'Orders', auth: { type: 'bearer', token: '{{apiToken}}' }, children: [call('o1', 'List orders', 'GET', '/orders'), call('o2', 'Create order', 'POST', '/orders'), call('o3', 'Get order', 'GET', '/orders/1')] },
    { id: 'hooks', type: 'collection', name: 'Webhooks', children: [call('w1', 'Send test event', 'POST', '/hooks/test', [kv(1, 'X-Signature', '{{webhookSecret}}')])] },
  ],
  globals: [],
  flows: [{ id: 'f1', name: 'Checkout', stopOnFailure: true, nodes: [{ id: 'n1', requestId: 'o1', name: 'List orders', extractions: [] }] }],
  environments: [
    { id: 'staging', name: 'Staging', variables: [kv(1, 'baseUrl', 'https://staging.acme.test'), kv(2, 'apiToken', 'local-only-value'), kv(3, 'webhookSecret')] },
    { id: 'prod', name: 'Production', protected: true, variables: [kv(1, 'baseUrl', 'https://api.acme.test'), kv(2, 'apiToken')] },
  ],
  activeEnvironmentId: 'staging',
};

const open = async (page: Page, options: Parameters<typeof seed>[1] = {}) => {
  await seed(page, { ...options, storage: { apiWorkspace_v2: workspace } });
  await openApp(page);
  if (await page.evaluate(() => innerWidth < 768)) await page.getByRole('button', { name: /toggle sidebar/i }).click();
  await page.getByRole('button', { name: 'Add to CI' }).click();
  const dialog = page.getByRole('dialog', { name: 'Add to CI' });
  await expect(dialog).toBeVisible();
  return { dialog, file: dialog.getByLabel('Pipeline file'), secrets: dialog.getByRole('region', { name: 'Secrets' }) };
};

test('shows the file and exactly the secrets the choice needs', async ({ page, errors }) => {
  const { dialog, file, secrets } = await open(page);
  await expect(file).toContainText('apiToken: ${{ secrets.API_TOKEN }}');
  await expect(secrets.getByRole('listitem')).toHaveCount(2);
  await expect(dialog).not.toContainText('local-only-value');
  await dialog.getByRole('checkbox', { name: /Webhooks/ }).click();
  await expect(secrets.getByRole('listitem')).toHaveCount(1);
  await expect(file).toContainText('SMARTREQ_SELECT_1: "Orders"');
  await dialog.getByRole('checkbox', { name: /Checkout/ }).click();
  await expect(file).toContainText('SMARTREQ_FLOW_1: "Checkout"');
  await expect(file).not.toContainText('pull-requests: write');
  await dialog.getByRole('checkbox', { name: 'Comment on pull requests' }).click();
  await expect(file).toContainText('pull-requests: write');
  expect(errors).toEqual([]);
});

test('switches to GitLab and to a monitor of a protected environment', async ({ page }) => {
  const { dialog, file } = await open(page);
  await dialog.getByRole('radio', { name: 'GitLab CI' }).click();
  await expect(dialog.getByText('Save as .gitlab-ci.yml')).toBeVisible();
  await dialog.getByRole('radio', { name: 'On a schedule' }).click();
  await dialog.getByRole('combobox', { name: 'Environment' }).click();
  await page.getByRole('option', { name: /Production/ }).click();
  await expect(dialog.getByRole('list', { name: 'Notes' })).toContainText('Pipeline schedules');
  await expect(dialog.getByRole('list', { name: 'Notes' })).toContainText('POST Orders / Create order');
  await expect(file).toContainText('"Orders/List orders"');
  await expect(file).not.toContainText('Create order');
});

test('copies and downloads the file', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const { dialog, file } = await open(page);
  const text = await file.textContent();
  await dialog.getByRole('button', { name: 'Copy file' }).click();
  await expect(dialog.getByRole('button', { name: 'Copied' })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(text);
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Download' }).click();
  expect((await download).suggestedFilename()).toBe('api-tests.yml');
  expect(await readFile(await (await download).path(), 'utf8')).toBe(text);
});

test('explains what is wrong instead of showing a file', async ({ page }) => {
  const { dialog, file } = await open(page);
  await dialog.getByRole('textbox', { name: 'Workspace folder' }).fill('../elsewhere');
  await expect(dialog.getByRole('alert')).toContainText("isn't a folder inside the repository");
  await expect(file).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: 'Copy file' })).toBeDisabled();
});

test('opens from the command palette', async ({ page }) => {
  await seed(page, { storage: { apiWorkspace_v2: workspace } });
  await openApp(page);
  await page.keyboard.press('Control+k');
  await page.keyboard.type('gitlab');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog', { name: 'Add to CI' })).toBeVisible();
});

test('fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const { dialog, file } = await open(page);
  await file.scrollIntoViewIfNeeded();
  await expect(file).toBeVisible();
  expect(await dialog.locator('[data-modal-body]').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
});

/** SHOTS=<folder> npx playwright test e2e/ci.e2e.ts -g screenshots */
test.describe('screenshots', () => {
  test.skip(!process.env.SHOTS, 'only for taking screenshots');
  test.use({ deviceScaleFactor: 2 });
  for (const theme of ['light', 'dark'] as const)
    for (const [size, width, height] of [['desktop', 1440, 900], ['phone', 390, 844]] as const)
      test(`${size} ${theme}`, async ({ page }) => {
        await page.setViewportSize({ width, height });
        const { dialog, secrets } = await open(page, { theme });
        await page.waitForTimeout(500);
        await page.screenshot({ path: `${process.env.SHOTS}/ci-${size}-${theme}.png` });
        if (size === 'phone') {
          await secrets.evaluate((el) => el.scrollIntoView({ block: 'start' }));
          await page.waitForTimeout(200);
          await page.screenshot({ path: `${process.env.SHOTS}/ci-${size}-file-${theme}.png` });
        } else {
          await dialog.getByRole('radio', { name: 'GitLab CI' }).click();
          await dialog.getByRole('radio', { name: 'On a schedule' }).click();
          await dialog.getByRole('combobox', { name: 'Environment' }).click();
          await page.getByRole('option', { name: /Production/ }).click();
          await page.waitForTimeout(500);
          await page.screenshot({ path: `${process.env.SHOTS}/ci-monitor-${theme}.png` });
        }
      });
});
