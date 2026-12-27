import { test, expect, seed, openApp, request } from './fixtures';

const kv = (id: number, key: string, value: string) => ({ id, key, value, enabled: true });
const workspace = {
  id: 'ws',
  name: 'Store',
  globals: [],
  activeEnvironmentId: 'staging',
  environments: [
    { id: 'staging', name: 'Staging', variables: [kv(1, 'baseUrl', 'https://staging.store.example'), kv(2, 'apiKey', 'SENTINEL-staging-value')] },
    { id: 'production', name: 'Production', protected: true, variables: [kv(3, 'baseUrl', 'https://store.example'), kv(4, 'apiKey', 'SENTINEL-prod-value'), kv(5, 'signing-secret', 'SENTINEL-signing')] },
  ],
  collections: [{ id: 'c', type: 'collection', name: 'Orders', children: [{ id: 'r', type: 'request', name: 'List orders', request: request('{{baseUrl}}/orders'), responses: [] }] }],
  flows: [],
};

test('copies a config for each editor, with secret names and no values', async ({ page, context, errors }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await seed(page, { storage: { apiWorkspace_v2: workspace } });
  await openApp(page);
  await page.getByRole('button', { name: 'Open settings' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'Agent' }).click();
  const section = dialog.locator('fieldset', { hasText: 'Connect to an AI editor' });
  const config = section.getByTestId('mcp-config');
  const server = async () => JSON.parse((await config.textContent())!).mcpServers.smartreq;

  expect(await server()).toEqual({ command: 'npx', args: ['-y', 'smartreq', 'mcp', './api', '-e', 'Staging', '--var', 'apiKey'], env: { apiKey: '${apiKey}' } });
  await section.getByLabel('Workspace folder').fill('./store-api');
  await section.getByRole('radio', { name: 'Cursor' }).click();
  await expect(section.getByText('.cursor/mcp.json')).toBeVisible();
  expect(await server()).toMatchObject({ args: expect.arrayContaining(['${workspaceFolder}/store-api']), env: { apiKey: '${env:apiKey}' } });
  await section.getByRole('radio', { name: 'VS Code' }).click();
  expect(await server()).toMatchObject({ type: 'stdio', tools: ['*'] });

  await section.getByRole('combobox', { name: 'Environment' }).click();
  await page.getByRole('option', { name: 'Production' }).click();
  await expect(section.getByRole('list', { name: 'Secrets to set' }).getByRole('listitem')).toHaveText(['apiKey', 'signing_secret']);
  await section.getByRole('switch', { name: 'Allow requests that change data' }).click();
  await expect(section.getByRole('status')).toContainText('Production is protected');

  await section.getByRole('button', { name: 'Copy' }).click();
  await expect(section.getByRole('button', { name: 'Copied' })).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(JSON.parse(copied).mcpServers.smartreq.args).toEqual(['-y', 'smartreq', 'mcp', './store-api', '-e', 'Production', '--allow-writes', '--var', 'apiKey', '--var', 'signing-secret']);
  expect(await dialog.textContent()).not.toContain('SENTINEL');
  expect(copied).not.toContain('SENTINEL');
  expect(errors).toEqual([]);
});

test('fits a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await seed(page, { storage: { apiWorkspace_v2: workspace } });
  await openApp(page);
  await page.getByRole('button', { name: 'Open settings' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'Agent' }).click();
  const config = dialog.getByTestId('mcp-config');
  await config.scrollIntoViewIfNeeded();
  expect(await config.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});
