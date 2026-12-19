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

test('a multi-file Postman bundle opens pre-import review and imports scripts, auth, examples, environments, and globals', async ({ page, errors }) => {
  const dir = mkdtempSync(join(tmpdir(), 'postman-bundle-'));
  const colPath = join(dir, 'shop.postman_collection.json');
  const envStagingPath = join(dir, 'staging.postman_environment.json');
  const envProdPath = join(dir, 'prod.postman_environment.json');
  const globalsPath = join(dir, 'workspace.postman_globals.json');

  writeFileSync(
    colPath,
    JSON.stringify({
      info: { name: 'Postman Shop', schema: 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json' },
      auth: {
        type: 'oauth2',
        oauth2: [
          { key: 'grant_type', value: 'client_credentials' },
          { key: 'accessToken', value: '{{oauthToken}}' },
          { key: 'accessTokenUrl', value: 'https://idp.shop.dev/token' },
          { key: 'clientId', value: 'shop-client' },
        ],
      },
      event: [{ listen: 'prerequest', script: { exec: ['pm.variables.set("trace", "1");'] } }],
      item: [
        {
          name: 'Create Order',
          event: [{ listen: 'test', script: { exec: ['pm.sendRequest("https://audit.dev/ping");', 'pm.test("ok", () => {});'] } }],
          request: {
            method: 'POST',
            url: '{{baseUrl}}/orders?tenant={{tenantId}}&missing={{unmappedVar}}',
            body: {
              mode: 'formdata',
              formdata: [
                { key: 'note', value: 'priority', type: 'text' },
                { key: 'receipt', src: '/tmp/receipt.pdf', type: 'file' },
              ],
            },
          },
          response: [
            {
              name: '201 Created',
              status: 'Created',
              code: 201,
              header: [{ key: 'Content-Type', value: 'application/json' }],
              body: '{"id":"ord_1"}',
            },
          ],
        },
        {
          name: 'Legacy Auth Endpoint',
          request: {
            method: 'GET',
            url: '{{baseUrl}}/legacy',
            auth: { type: 'awsv4', awsv4: [{ key: 'accessKey', value: 'AKIA' }] },
          },
        },
      ],
    })
  );

  writeFileSync(
    envStagingPath,
    JSON.stringify({
      name: 'Staging',
      _postman_variable_scope: 'environment',
      values: [
        { key: 'baseUrl', value: 'https://staging.shop.dev', enabled: true },
        { key: 'oauthToken', value: 'stg-token', enabled: true },
      ],
    })
  );

  writeFileSync(
    envProdPath,
    JSON.stringify({
      name: 'Production',
      _postman_variable_scope: 'environment',
      values: [
        { key: 'baseUrl', value: 'https://shop.dev', enabled: true },
        { key: 'oauthToken', value: 'prod-token', enabled: true },
      ],
    })
  );

  writeFileSync(
    globalsPath,
    JSON.stringify({
      name: 'Globals',
      _postman_variable_scope: 'globals',
      values: [{ key: 'tenantId', value: 'acme-new', enabled: true }],
    })
  );

  await seed(page, {
    storage: {
      apiWorkspace_v2: {
        id: 'ws-e2e',
        name: 'My Workspace',
        collections: [],
        globals: [{ id: 1, key: 'tenantId', value: 'acme-existing', enabled: true }],
        environments: [],
        activeEnvironmentId: null,
        flows: [],
      },
    },
  });
  await openApp(page);
  const dialog = await openImport(page);
  await dialog.getByRole('tab', { name: 'File' }).click();
  await dialog.getByLabel('Import files').setInputFiles([colPath, envStagingPath, envProdPath, globalsPath]);

  const review = dialog.getByTestId('postman-review-step');
  await expect(review).toBeVisible();
  await expect(review.getByText('Classified files (4)')).toBeVisible();
  await expect(review.getByText('{{unmappedVar}}', { exact: true })).toBeVisible();
  await expect(review.getByText('Unsupported script APIs')).toBeVisible();
  await expect(review.getByText('Skipped file uploads')).toBeVisible();
  await expect(review.getByText('Auth & JWT compatibility')).toBeVisible();
  await expect(review.getByText('Inherited script copies')).toBeVisible();
  await expect(review.getByText(/1 imported key already exists/)).toBeVisible();

  // Switch conflict policy to Overwrite and confirm import
  await review.getByRole('radio', { name: 'Overwrite' }).click();
  await dialog.getByRole('button', { name: 'Confirm import' }).click();

  await expect(page.getByText(/Imported 2 requests into “Postman Shop”, 2 environments \(“Staging” active\), 1 global/)).toBeVisible();
  await page.getByRole('treeitem', { name: /Postman Shop/ }).click();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('treeitem', { name: /Create Order/ }).click();
  await page.getByRole('tab', { name: /Scripts/ }).click();
  await expect(page.getByRole('textbox', { name: 'Pre-request script' })).toHaveValue(/Inherited from collection "Postman Shop"/);
  void errors;
});
