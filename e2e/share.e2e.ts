import { test, expect, seed, request, openApp, MOCK, MOCK_PORT } from './fixtures';
import type { Page } from '@playwright/test';

const body = '{\n  "name": "Ada",\n  "id": {{userId}}\n}';
const workspace = {
  id: 'ws',
  name: 'Share',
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
          id: 'r',
          type: 'request',
          name: 'Create user',
          request: {
            ...request(`${MOCK}/echo?page=2`, 'POST'),
            queryParams: [{ id: 1, key: 'page', value: '2', enabled: true }],
            headers: [
              { id: 2, key: 'X-Trace', value: '{{traceId}}', enabled: true },
              { id: 3, key: 'Cookie', value: 'sid=abc123', enabled: true },
            ],
            body: { type: 'json', jsonBody: body },
          },
          responses: [],
        },
      ],
    },
  ],
};

const existingTab = { id: 't0', name: 'Already open', request: request(`${MOCK}/users/1`), isDirty: false };

/** Collect every request the page makes to the mock API. */
const trackMockRequests = (page: Page) => {
  const sent: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes(`localhost:${MOCK_PORT}`)) sent.push(r.url());
  });
  return sent;
};

test('a shared link carries the request without its secrets and opens in a new tab', async ({ browser, page, context, errors }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await seed(page, { storage: { apiWorkspace_v2: workspace } });
  await openApp(page);
  await page.getByRole('treeitem', { name: /Create user/ }).click();

  // Add a bearer token in the UI.
  await page.getByRole('tab', { name: /^Auth/ }).click();
  await page.getByRole('combobox', { name: 'Authorization type' }).click();
  await page.getByRole('option', { name: 'Bearer token' }).click();
  await page.getByLabel('Token', { exact: true }).fill('tok-SECRET-123');

  await page.getByRole('button', { name: 'Copy share link' }).click();
  await expect(page.getByText('Share link copied. Removed 2 secret values from the link.')).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  expect(link).toMatch(/^http:\/\/localhost:\d+\/#share=z\.[A-Za-z0-9_-]+$/);
  expect(link).not.toContain('SECRET');
  expect(link).not.toContain('abc123');

  // A different person: fresh browser profile with a tab of their own already open.
  const other = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  const recipient = await other.newPage();
  const recipientErrors: string[] = [];
  recipient.on('pageerror', (e) => recipientErrors.push(e.message));
  await seed(recipient, { storage: { apiTabs_v1: [existingTab], activeApiTabId_v1: 't0' } });
  const sent = trackMockRequests(recipient);
  await recipient.goto(new URL(link).pathname + new URL(link).hash);
  await expect(recipient.getByRole('banner')).toBeVisible();

  await expect(recipient.getByText('Opened a shared request')).toBeVisible();
  const tabs = recipient.getByRole('tablist', { name: 'Open requests' }).getByRole('tab');
  await expect(tabs).toHaveCount(2);
  await expect(tabs.nth(1)).toHaveAttribute('aria-selected', 'true');
  await expect(tabs.nth(1)).toContainText('Create user');
  expect(await recipient.evaluate(() => window.location.hash)).toBe('');

  await expect(recipient.getByRole('combobox', { name: 'Method or protocol' })).toHaveText('POST');
  await expect(recipient.getByRole('combobox', { name: 'Request URL' })).toHaveValue(`${MOCK}/echo?page=2`);

  await recipient.getByRole('tab', { name: 'Body', exact: true }).click();
  await expect(recipient.getByRole('textbox', { name: 'JSON body' })).toHaveValue(body);

  await recipient.getByRole('tab', { name: /^Headers/ }).first().click();
  await expect(recipient.getByRole('combobox', { name: /X-Trace value/i })).toHaveValue('{{traceId}}');
  await expect(recipient.getByRole('combobox', { name: /Cookie value/i })).toHaveValue('');

  await recipient.getByRole('tab', { name: /^Auth/ }).click();
  await expect(recipient.getByRole('combobox', { name: 'Authorization type' })).toHaveText(/Bearer token/);
  await expect(recipient.getByLabel('Token', { exact: true })).toHaveValue('');

  // Opening a link never sends it.
  await recipient.waitForTimeout(300);
  expect(sent).toEqual([]);
  expect(recipientErrors).toEqual([]);

  // Reloading does not open it again.
  await recipient.reload();
  await expect(recipient.getByRole('banner')).toBeVisible();
  await expect(recipient.getByRole('tablist', { name: 'Open requests' }).getByRole('tab')).toHaveCount(2);
  await other.close();
  void errors;
});

test('a malformed share link shows an error and changes nothing', async ({ page }) => {
  await seed(page, { storage: { apiTabs_v1: [existingTab], activeApiTabId_v1: 't0' } });
  const sent = trackMockRequests(page);
  await openApp(page, '/#share=z.not-a-real-link');
  await expect(page.getByText('This share link is damaged.')).toBeVisible();
  await expect(page.getByRole('tablist', { name: 'Open requests' }).getByRole('tab')).toHaveCount(1);
  expect(await page.evaluate(() => window.location.hash)).toBe('');
  expect(sent).toEqual([]);
});

test('pasting a share link into a running app opens it', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await seed(page, { storage: { apiWorkspace_v2: workspace } });
  await openApp(page);
  await page.getByRole('treeitem', { name: /Create user/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy share link' }).click();
  await expect(page.getByText('Share link copied. Removed 1 secret value from the link.')).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());
  await page.evaluate((hash) => (window.location.hash = hash), new URL(link).hash);
  await expect(page.getByText('Opened a shared request')).toBeVisible();
  const last = page.getByRole('tablist', { name: 'Open requests' }).getByRole('tab').last();
  await expect(last).toContainText('Create user');
  await expect(last).toHaveAttribute('aria-selected', 'true');
});

test('sharing a request with scripts warns the sender and first-visit recipient sees no onboarding modal', async ({ browser, page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const wsWithScripts = {
    ...workspace,
    collections: [
      {
        ...workspace.collections[0],
        children: [
          {
            ...workspace.collections[0].children[0],
            request: {
              ...workspace.collections[0].children[0].request,
              preRequestScript: 'pm.variables.set("x", "1")',
              testScript: 'pm.test("ok", () => {})',
            },
          },
        ],
      },
    ],
  };
  await seed(page, { storage: { apiWorkspace_v2: wsWithScripts } });
  await openApp(page);
  await page.getByRole('treeitem', { name: /Create user/ }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Copy share link' }).click();

  await expect(page.getByText(/Removed pre-request script and test script from the link\./)).toBeVisible();
  await expect(page.getByText(/Recipient must define \{\{traceId\}\}, \{\{userId\}\}\./)).toBeVisible();
  const link = await page.evaluate(() => navigator.clipboard.readText());

  // First-time recipient (fresh storage, onboarded: false) opens the share link.
  const freshContext = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const recipient = await freshContext.newPage();
  await seed(recipient, { onboarded: false });
  await recipient.goto(new URL(link).pathname + new URL(link).hash);
  await expect(recipient.getByRole('banner')).toBeVisible();
  await expect(recipient.getByText(/Opened a shared request\..*Unresolved variables: \{\{traceId\}\}, \{\{userId\}\}\./)).toBeVisible();
  await expect(recipient.getByRole('combobox', { name: 'Request URL' })).toHaveValue(`${MOCK}/echo?page=2`);

  // Wait past the old 600ms onboarding timer and verify no modal interrupts the recipient.
  await recipient.waitForTimeout(800);
  await expect(recipient.getByRole('dialog')).toHaveCount(0);
  await freshContext.close();
});
