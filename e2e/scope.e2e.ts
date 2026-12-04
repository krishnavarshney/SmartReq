import { test, expect, seed, request, openApp, MOCK } from './fixtures';

// A request that sets nothing itself: its URL and auth come from the collection.
const workspace = {
  id: 'ws',
  name: 'Scope',
  globals: [],
  environments: [],
  activeEnvironmentId: null,
  flows: [],
  collections: [
    {
      id: 'shop',
      type: 'collection',
      name: 'Shop',
      children: [{ id: 'echo', type: 'request', name: 'Echo', request: { ...request('{{base}}/echo'), auth: { type: 'inherit' } }, responses: [] }],
    },
  ],
};

test('a request picks up variables and auth from its collection settings', async ({ page, errors }) => {
  await seed(page, { storage: { apiWorkspace_v2: workspace } });
  await openApp(page);

  await page.getByRole('treeitem', { name: /^Shop/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Settings…' }).click();
  const dialog = page.getByRole('dialog', { name: 'Shop settings' });
  await dialog.getByPlaceholder('Variable').first().fill('base');
  await dialog.getByPlaceholder('Value').first().fill(MOCK);
  await dialog.getByRole('tab', { name: 'Auth' }).click();
  await dialog.getByRole('combobox', { name: 'Authorization type' }).click();
  await page.getByRole('option', { name: 'Bearer token' }).click();
  await dialog.getByLabel('Token', { exact: true }).fill('team-token');
  await dialog.getByRole('button', { name: 'Done' }).click();

  await page.getByRole('treeitem', { name: /Echo/ }).click();
  await page.getByRole('tab', { name: /Auth/ }).click();
  await expect(page.getByText(/Uses\s*Bearer token\s*from\s*Shop/)).toBeVisible();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('"Bearer team-token"').first()).toBeVisible();
  void errors;
});
