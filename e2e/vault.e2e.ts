import { test, expect, seed, request, openApp, MOCK } from './fixtures';

const workspace = {
  id: 'ws',
  name: 'Vault',
  globals: [],
  environments: [],
  activeEnvironmentId: null,
  flows: [],
  collections: [
    {
      id: 'c',
      type: 'collection',
      name: 'API',
      children: [
        {
          id: 'echo',
          type: 'request',
          name: 'Echo',
          request: { ...request(`${MOCK}/echo`), auth: { type: 'bearer', token: '{{vault.apiToken}}' } },
          responses: [],
        },
      ],
    },
  ],
};

test('vault secrets are sent, masked in the response, and need unlocking after a reload', async ({ page, errors }) => {
  await seed(page, { storage: { apiWorkspace_v2: workspace } });
  await openApp(page);

  // Create the vault and add a secret.
  await page.getByRole('button', { name: 'Vault' }).click();
  await page.getByLabel('Choose a passphrase').fill('correct horse');
  await page.getByLabel('Type it again').fill('correct horse');
  await page.getByRole('button', { name: 'Create vault' }).click();
  await page.getByRole('button', { name: 'Add a secret' }).click();
  await page.getByLabel('Secret name').fill('apiToken');
  await page.getByLabel('Secret value').fill('sk-live-0123456789');
  await page.getByRole('button', { name: 'Add secret' }).click();
  await expect(page.getByRole('list', { name: 'Secrets' }).getByText('apiToken')).toBeVisible();

  // The real value goes over the wire; what's shown and kept is masked.
  await page.getByRole('button', { name: 'Collections' }).click();
  await page.getByRole('treeitem', { name: /Echo/ }).click();
  const sent = page.waitForRequest((r) => r.url().endsWith('/echo') && r.method() === 'GET');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  expect((await sent).headers()['authorization']).toBe('Bearer sk-live-0123456789');
  await expect(page.getByText('"Bearer ••••••"').first()).toBeVisible();
  await expect(page.getByText('sk-live-0123456789')).toHaveCount(0);

  // After a reload the vault is locked: sending asks for the passphrase first.
  await page.reload();
  await page.getByRole('treeitem', { name: /Echo/ }).click();
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Unlock the vault' });
  await dialog.getByLabel('Passphrase').fill('wrong passphrase');
  await dialog.getByRole('button', { name: 'Unlock' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Wrong passphrase.');
  await dialog.getByLabel('Passphrase').fill('correct horse');
  await dialog.getByRole('button', { name: 'Unlock' }).click();
  await expect(dialog).toBeHidden();
  const again = page.waitForRequest((r) => r.url().endsWith('/echo') && r.method() === 'GET');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  expect((await again).headers()['authorization']).toBe('Bearer sk-live-0123456789');
  void errors;
});
