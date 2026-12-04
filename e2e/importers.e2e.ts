import { test, expect, seed, openApp } from './fixtures';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const openImport = async (page: import('@playwright/test').Page) => {
  await page.keyboard.press('Control+k');
  await page.getByPlaceholder(/search|type a command/i).fill('import');
  await page.keyboard.press('Enter');
  return page.getByRole('dialog', { name: 'Import' });
};

test('an Insomnia export brings its folders, auth and environments', async ({ page, errors }) => {
  await seed(page);
  await openApp(page);
  const dialog = await openImport(page);
  await dialog.getByRole('textbox', { name: 'Content to import' }).fill(
    JSON.stringify({
      _type: 'export',
      __export_format: 4,
      resources: [
        { _id: 'w', _type: 'workspace', name: 'Shop' },
        { _id: 'b', _type: 'environment', parentId: 'w', data: { base: 'https://shop.dev' } },
        { _id: 'p', _type: 'environment', parentId: 'b', name: 'Prod', data: { base: 'https://shop.com' } },
        { _id: 'f', _type: 'request_group', parentId: 'w', name: 'Orders', authentication: { type: 'bearer', token: 'abc' } },
        { _id: 'r', _type: 'request', parentId: 'f', name: 'List orders', method: 'GET', url: '{{ _.base }}/orders', authentication: {} },
      ],
    })
  );
  await expect(dialog.getByText('Insomnia export')).toBeVisible();
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByText('Imported 1 request into “Shop”. 1 environment added.')).toBeVisible();
  await page.getByRole('treeitem', { name: /Orders/ }).click();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('treeitem', { name: /List orders/ }).click();
  await page.getByRole('tab', { name: /Auth/ }).click();
  await expect(page.getByText(/Uses\s*Bearer token\s*from\s*Orders/)).toBeVisible();
  void errors;
});

test('a Bruno collection folder can be picked', async ({ page, errors }) => {
  const dir = mkdtempSync(join(tmpdir(), 'bruno-'));
  const root = join(dir, 'payments');
  mkdirSync(join(root, 'refunds'), { recursive: true });
  writeFileSync(join(root, 'bruno.json'), JSON.stringify({ version: '1', name: 'Payments', type: 'collection' }));
  writeFileSync(join(root, 'refunds', 'create.bru'), 'meta {\n  name: Create refund\n  type: http\n  seq: 1\n}\n\npost {\n  url: https://pay.dev/refunds\n  body: json\n  auth: none\n}\n\nbody:json {\n  {"amount": 5}\n}\n');
  writeFileSync(join(root, 'notes.md'), 'ignored');

  await seed(page);
  await openApp(page);
  const dialog = await openImport(page);
  await dialog.getByRole('tab', { name: 'File' }).click();
  await dialog.getByLabel('Bruno collection folder').setInputFiles(root);
  await expect(dialog.getByText('1 request file')).toBeVisible();
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByText('Imported 1 request into “Payments”')).toBeVisible();
  await page.getByRole('treeitem', { name: /refunds/ }).click();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('treeitem', { name: /Create refund/ })).toBeVisible();
  void errors;
});
