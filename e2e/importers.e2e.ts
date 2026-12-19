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

test('a Postman collection preserves scripts, OAuth2 auth, saved examples, and reports warnings', async ({ page, errors }) => {
  await seed(page);
  await openApp(page);
  const dialog = await openImport(page);
  await dialog.getByRole('textbox', { name: 'Content to import' }).fill(
    JSON.stringify({
      info: { name: 'Billing API', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
      event: [
        { listen: 'prerequest', script: { type: 'text/javascript', exec: ['pm.variables.set("fromCollection", "1");'] } },
      ],
      item: [
        {
          name: 'Invoices',
          event: [
            { listen: 'prerequest', script: { type: 'text/javascript', exec: ['pm.variables.set("fromFolder", "2");'] } },
          ],
          item: [
            {
              name: 'Create invoice',
              event: [
                {
                  listen: 'test',
                  script: {
                    type: 'text/javascript',
                    exec: ['pm.test("ok", () => pm.response.to.have.status(201));', 'pm.sendRequest("https://example.com");'],
                  },
                },
              ],
              request: {
                method: 'POST',
                url: 'https://billing.dev/invoices',
                auth: {
                  type: 'oauth2',
                  oauth2: [
                    { key: 'grant_type', value: 'client_credentials' },
                    { key: 'accessToken', value: 'tok-123' },
                    { key: 'accessTokenUrl', value: 'https://billing.dev/oauth/token' },
                    { key: 'clientId', value: 'cid' },
                  ],
                },
                body: {
                  mode: 'formdata',
                  formdata: [
                    { key: 'note', value: 'April', type: 'text' },
                    { key: 'attachment', src: '/tmp/a.pdf', type: 'file' },
                  ],
                },
              },
              response: [
                {
                  name: '201 Created',
                  status: 'Created',
                  code: 201,
                  header: [{ key: 'Content-Type', value: 'application/json' }],
                  body: '{"id":"inv_1"}',
                },
              ],
            },
          ],
        },
        {
          name: 'Legacy AWS',
          request: {
            method: 'GET',
            url: 'https://billing.dev/s3',
            auth: { type: 'awsv4', awsv4: [{ key: 'accessKey', value: 'AKIA' }] },
          },
        },
      ],
    })
  );
  await expect(dialog.getByText('Postman collection')).toBeVisible();
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByText(/Imported 2 requests into “Billing API”/)).toBeVisible();
  await expect(page.getByText(/collection and folder scripts were copied/i)).toBeVisible();
  await expect(page.getByText(/pm\.sendRequest/)).toBeVisible();
  await expect(page.getByText(/awsv4/)).toBeVisible();
  await expect(page.getByText(/1 file form-data field skipped/)).toBeVisible();

  await page.getByRole('treeitem', { name: /Invoices/ }).click();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('treeitem', { name: /Create invoice/ }).click();
  await page.getByRole('tab', { name: /Auth/ }).click();
  await expect(page.getByLabel('Client ID')).toHaveValue('cid');
  void errors;
});

test('Postman Environment and Globals JSON files import into workspace environments and globals', async ({ page, errors }) => {
  await seed(page);
  await openApp(page);

  // Import Postman Environment
  let dialog = await openImport(page);
  await dialog.getByRole('textbox', { name: 'Content to import' }).fill(
    JSON.stringify({
      name: 'Staging',
      _postman_variable_scope: 'environment',
      values: [
        { key: 'baseUrl', value: 'https://staging.example.com', enabled: true },
        { key: 'debug', value: 'false', enabled: false },
      ],
    })
  );
  await expect(dialog.getByText('Postman environment')).toBeVisible();
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByText('Imported environment “Staging” with 2 variables')).toBeVisible();

  // Import Postman Globals
  dialog = await openImport(page);
  await dialog.getByRole('textbox', { name: 'Content to import' }).fill(
    JSON.stringify({
      name: 'Globals',
      _postman_variable_scope: 'globals',
      values: [{ key: 'orgId', value: 'acme', enabled: true }],
    })
  );
  await expect(dialog.getByText('Postman globals')).toBeVisible();
  await dialog.getByRole('button', { name: 'Import', exact: true }).click();
  await expect(page.getByText('Merged 1 global variable into workspace globals')).toBeVisible();
  void errors;
});
