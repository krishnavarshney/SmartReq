import { test, expect, seed, request, openApp, MOCK } from './fixtures';
import { readFileSync } from 'node:fs';

// The example workspace's spec describes the mock API's /users/{id} and /fail.
const { spec } = JSON.parse(readFileSync(new URL('../examples/smartreq-demo/collections/users/openapi.json', import.meta.url), 'utf8'));

const workspace = (userSpec: unknown) => ({
  id: 'ws',
  name: 'Contract',
  globals: [],
  environments: [],
  activeEnvironmentId: null,
  flows: [],
  collections: [
    {
      id: 'users',
      type: 'collection',
      name: 'Users',
      openapi: { spec: userSpec, source: 'openapi.yaml' },
      children: [{ id: 'get-user', type: 'request', name: 'Get user', request: request(`${MOCK}/users/1`), responses: [] }],
    },
  ],
});

const openAndSend = async (page: import('@playwright/test').Page) => {
  await page.getByRole('treeitem', { name: /Get user/ }).click();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('tablist', { name: 'Response sections' }).getByRole('tab', { name: /Tests/ }).click();
};

test('responses are checked against the collection spec', async ({ page, errors }) => {
  await seed(page, { storage: { apiWorkspace_v2: workspace(spec) } });
  await openApp(page);
  await openAndSend(page);
  await expect(page.getByText('Matches the OpenAPI contract (GET /users/{id} → 200)')).toBeVisible();
  void errors;
});

test('contract violations are listed with their JSON path', async ({ page, errors }) => {
  const strict = structuredClone(spec);
  strict.components.schemas.User.properties.posts.items.properties.likes = { type: 'integer' };
  await seed(page, { storage: { apiWorkspace_v2: workspace(strict) } });
  await openApp(page);
  await openAndSend(page);
  await expect(page.getByText('$.posts[1].likes is null, but the schema does not allow null')).toBeVisible();
  void errors;
});

test('a spec can be attached and removed from collection settings', async ({ page, errors }) => {
  await seed(page, { storage: { apiWorkspace_v2: workspace(spec) } });
  await openApp(page);
  await page.getByRole('treeitem', { name: /^Users/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Settings…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Users settings' });
  await dialog.getByRole('tab', { name: 'Contract' }).click();
  await expect(dialog.getByText('Demo users API')).toBeVisible();
  await expect(dialog.getByText('2 operations')).toBeVisible();
  await dialog.getByRole('button', { name: 'Remove contract' }).click();
  await expect(dialog.getByText('No spec attached.')).toBeVisible();

  // Attach from a file.
  await dialog.locator('input[type=file]').setInputFiles({
    name: 'users.json',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(spec)),
  });
  await expect(dialog.getByText('users.json')).toBeVisible();
  await dialog.getByRole('button', { name: 'Done' }).click();

  await openAndSend(page);
  await expect(page.getByText('Matches the OpenAPI contract (GET /users/{id} → 200)')).toBeVisible();
  void errors;
});

test('importing a spec with $refs creates the collection and keeps the spec as its contract', async ({ page, errors }) => {
  await seed(page);
  await openApp(page);
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder(/search|type a command/i).fill('import');
  await page.keyboard.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Import' });
  await dialog.getByRole('textbox', { name: 'Content to import' }).fill(JSON.stringify(spec));
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByText(/Imported 2 requests into “Demo users API”. Responses will be checked against its spec/)).toBeVisible();
  void errors;
});
