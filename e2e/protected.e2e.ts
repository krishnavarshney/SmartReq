import type { Page } from '@playwright/test';
import { test, expect, seed, newRequest, request, MOCK, openApp } from './fixtures';

const workspace = (extra: Record<string, unknown> = {}) => ({
  collections: [],
  globals: [],
  flows: [],
  environments: [{ id: 'prod', name: 'Production', protected: true, variables: [{ id: 1, key: 'base', value: MOCK, enabled: true }] }],
  activeEnvironmentId: 'prod',
  ...extra,
});

/** Requests that reach the mock API (CORS preflights aside). */
const track = (page: Page, path: string) => {
  const sent: string[] = [];
  page.on('request', (r) => {
    if (r.url().includes(path) && r.method() !== 'OPTIONS') sent.push(r.method());
  });
  return sent;
};

test.describe('Protected environments', () => {
  test('a POST asks first and is only sent after confirming', async ({ page }) => {
    await seed(page, { storage: { apiWorkspace_v2: workspace() } });
    await openApp(page);
    const sent = track(page, '/echo');

    await expect(page.getByRole('combobox', { name: 'Active environment' })).toContainText('Protected: Production');
    await newRequest(page, `${MOCK}/echo`);
    await page.getByRole('combobox', { name: 'Method or protocol' }).click();
    await page.getByRole('option', { name: 'POST' }).click();
    await expect(page.locator('section[aria-label="Request"] [data-protected]')).toBeVisible();

    await page.getByRole('button', { name: 'Send', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: /Send POST to a protected environment/ });
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText(new URL(MOCK).host);
    await expect(dialog).toContainText('Production');

    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await page.waitForTimeout(300);
    expect(sent).toEqual([]);
    await expect(page.getByText('200 OK')).toHaveCount(0);

    await page.keyboard.press('Control+Enter');
    await expect(dialog).toBeVisible();
    expect(sent).toEqual([]);
    await dialog.getByRole('button', { name: 'Send POST' }).click();
    await expect(page.getByText('200 OK').first()).toBeVisible();
    await expect(page.getByText('"POST"').first()).toBeVisible();
    expect(sent).toEqual(['POST']);
  });

  test('a GET sends without asking', async ({ page }) => {
    await seed(page, { storage: { apiWorkspace_v2: workspace() } });
    await openApp(page);
    const sent = track(page, '/echo');
    await newRequest(page, `${MOCK}/echo`);
    await page.keyboard.press('Control+Enter');
    await expect(page.getByText('200 OK').first()).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    expect(sent).toEqual(['GET']);
  });

  test('a bulk run is blocked until "anyway"', async ({ page }) => {
    await seed(page, {
      storage: {
        appMode_v1: 'bulk',
        apiWorkspace_v2: workspace(),
        bulkRequest_v1: request(`${MOCK}/echo?id={{id}}`),
        bulkData_v1: [{ id: '1' }, { id: '2' }],
      },
    });
    await openApp(page);
    const sent = track(page, '/echo');

    await page.getByRole('button', { name: /^Run/ }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Bulk run blocked' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await page.waitForTimeout(300);
    expect(sent).toEqual([]);

    await page.getByRole('button', { name: /^Run/ }).first().click();
    await dialog.getByRole('button', { name: 'Run against Production anyway' }).click();
    await expect(page.getByText(/Finished/).first()).toBeVisible({ timeout: 15_000 });
    expect(sent).toEqual(['GET', 'GET']);
  });

  test('a flow run is blocked until "anyway"', async ({ page }) => {
    const flow = { id: 'f1', name: 'Journey', stopOnFailure: true, nodes: [{ id: 'n1', requestId: '', name: 'Echo', extractions: [], request: request(`${MOCK}/echo`) }] };
    await seed(page, { storage: { appMode_v1: 'flow', apiWorkspace_v2: workspace({ flows: [flow] }) } });
    await openApp(page);
    const sent = track(page, '/echo');
    await page.getByText('Journey').first().click();
    await page.getByRole('button', { name: /^Run/ }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Flow run blocked' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    expect(sent).toEqual([]);

    await page.getByRole('button', { name: /^Run/ }).first().click();
    await dialog.getByRole('button', { name: 'Run against Production anyway' }).click();
    await expect(page.getByText(/1\/1 passed/i).first()).toBeVisible({ timeout: 15_000 });
    expect(sent).toEqual(['GET']);
  });
});
