import type { Page } from '@playwright/test';
import { fuzzSpec, TOKEN } from './fuzz-routes.mjs';
import { test, expect, seed, request, MOCK, openApp } from './fixtures';

const item = (id: string, name: string, patch: Record<string, unknown>) => ({ id, type: 'request', name, request: { ...request(''), auth: { type: 'inherit' }, ...patch }, responses: [] });
const variables = [
  { id: 1, key: 'base', value: `${MOCK}/fuzz`, enabled: true },
  { id: 2, key: 'token', value: TOKEN, enabled: true },
];

const workspace = (env: 'local' | 'prod' = 'local') => ({
  globals: [],
  flows: [],
  environments: [
    { id: 'local', name: 'Local', variables },
    { id: 'prod', name: 'Production', protected: true, variables },
  ],
  activeEnvironmentId: env,
  collections: [
    {
      id: 'shop',
      type: 'collection',
      name: 'Shop',
      openapi: { spec: fuzzSpec },
      auth: { type: 'bearer', token: '{{token}}' },
      children: [
        item('create', 'Create user', { method: 'POST', url: '{{base}}/users', body: { type: 'json', jsonBody: '{"name":"Ada","email":"ada@example.com","age":36}' } }),
        item('list', 'List users', { url: '{{base}}/users?limit=5' }),
        item('invoices', 'List invoices', { url: '{{base}}/invoices?year=2026' }),
        item('clean', 'Get item', { url: '{{base}}/clean/items/1' }),
        item('broken', 'Missing', { url: '{{base}}/nowhere?a=1' }),
      ],
    },
  ],
});

const start = async (page: Page, env?: 'local' | 'prod') => {
  await seed(page, { storage: { apiWorkspace_v2: workspace(env) } });
  await openApp(page);
  const sent: { method: string; url: string }[] = [];
  page.on('request', (r) => {
    if (r.url().includes('/fuzz/') && r.method() !== 'OPTIONS') sent.push({ method: r.method(), url: r.url() });
  });
  return sent;
};

const openFuzz = async (page: Page, name: string) => {
  await page.getByRole('treeitem', { name: new RegExp(`${name}$`) }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Fuzz…' }).click();
  const sheet = page.getByRole('dialog', { name: `Fuzz ${name}` });
  await expect(sheet).toBeVisible();
  return sheet;
};

test.describe('Fuzzing', () => {
  test('finds a crash, opens it in a tab with inherited auth, and saves it as a test', async ({ page, errors }) => {
    void errors;
    const sent = await start(page);
    const sheet = await openFuzz(page, 'Create user');
    await expect(sheet).toContainText(new URL(MOCK).host);
    await expect(sheet).toContainText('This will create junk data');
    const go = sheet.getByRole('button', { name: 'Start fuzzing' });
    await expect(go).toBeDisabled();
    await sheet.getByRole('switch', { name: 'Allow POST requests' }).click();
    await sheet.getByRole('textbox', { name: 'Seed' }).fill('42');
    await go.click();

    await expect(sheet.getByRole('status')).toContainText('1 problem');
    await expect(sheet.getByRole('status')).toContainText('seed 42');
    const crash = sheet.getByRole('button', { name: /Crashes when "age" is null/ });
    await expect(crash).toHaveAttribute('aria-expanded', 'true');
    await expect(sheet).toContainText('"age": null');
    expect(sent.length).toBeGreaterThan(90);

    await sheet.getByRole('button', { name: /^Save as test/ }).click();
    await expect(sheet.getByRole('button', { name: /^Saved as test/ })).toBeDisabled();
    await sheet.getByRole('button', { name: /^Open in a tab/ }).click();
    await expect(sheet).toBeHidden();

    await expect(page.getByRole('combobox', { name: 'Request URL' })).toHaveValue('{{base}}/users');
    const reply = page.waitForRequest((r) => r.url().endsWith('/fuzz/users') && r.method() === 'POST');
    await page.keyboard.press('Control+Enter');
    const replay = await reply;
    expect(JSON.parse(replay.postData()!)).toEqual({ name: 'Ada', email: 'ada@example.com', age: null });
    expect(await replay.headerValue('authorization')).toBe(`Bearer ${TOKEN}`);
    await expect(page.getByText(/^500/).first()).toBeVisible();

    // The saved copy fails until the bug is fixed.
    await expect(page.getByRole('treeitem', { name: /Fuzz findings/ })).toBeVisible();
    await page.getByRole('treeitem', { name: /Create user crashes/ }).click();
    await page.keyboard.press('Control+Enter');
    await page.getByRole('tab', { name: /^Tests/ }).last().click();
    await expect(page.getByRole('textbox', { name: 'Test script' })).toHaveValue(/Doesn't crash[^]*below\(500\)/);

    // The results are still there.
    const again = await openFuzz(page, 'Create user');
    await expect(again.getByRole('status')).toContainText('1 problem');
  });

  test('calls a crash without CORS headers blocked, and suggests the agent', async ({ page }) => {
    await start(page);
    const sheet = await openFuzz(page, 'List invoices');
    await sheet.getByRole('button', { name: 'Start fuzzing' }).click();
    await expect(sheet.getByRole('status')).toContainText('warning');
    await expect(sheet.getByRole('status')).not.toContainText('problem');
    await expect(sheet.getByRole('button', { name: /Was blocked or failed when year=0/ })).toBeVisible();
    await sheet.getByRole('button', { name: 'Set up the agent' }).click();
    await expect(sheet).toBeHidden();
    await expect(page.getByRole('dialog', { name: 'Settings' })).toContainText('agent');
  });

  test('never writes to a protected environment, and reads only when allowed', async ({ page }) => {
    const sent = await start(page, 'prod');
    const create = await openFuzz(page, 'Create user');
    await expect(create).toContainText('never fuzzed on a protected environment');
    await expect(create.getByRole('switch')).toHaveCount(0);
    await expect(create.getByRole('button', { name: 'Start fuzzing' })).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(create).toBeHidden();

    const list = await openFuzz(page, 'List users');
    await expect(list.getByRole('button', { name: 'Start fuzzing' })).toBeDisabled();
    expect(sent).toEqual([]);
    await list.getByRole('switch', { name: 'Allow reading from Production' }).click();
    await list.getByRole('button', { name: 'Start fuzzing' }).click();
    await expect(list.getByRole('status')).toContainText('2 warnings');
    expect(new Set(sent.map((s) => s.method))).toEqual(new Set(['GET']));
  });

  test('stops after one request when the saved one fails', async ({ page }) => {
    const sent = await start(page);
    const sheet = await openFuzz(page, 'Missing');
    await sheet.getByRole('button', { name: 'Start fuzzing' }).click();
    await expect(sheet.getByRole('status')).toContainText("The saved request doesn't pass, so nothing else was sent. Responded 404");
    expect(sent).toHaveLength(1);
  });

  test('says when nothing was found, and can be stopped and repeated', async ({ page }) => {
    await start(page);
    const sheet = await openFuzz(page, 'Get item');
    await sheet.getByRole('button', { name: 'Start fuzzing' }).click();
    await expect(sheet.getByRole('status')).toContainText('Nothing found');

    let hold = true;
    await page.route(/\/fuzz\/clean\/items\//, async (route) => {
      if (hold && !/items\/1$/.test(route.request().url())) return;
      await route.continue();
    });
    await sheet.getByRole('button', { name: 'Run again…' }).click();
    await expect(sheet.getByRole('textbox', { name: 'Seed' })).not.toHaveValue('');
    await sheet.getByRole('button', { name: 'Start fuzzing' }).click();
    await expect(sheet.getByRole('progressbar')).toBeVisible();
    await sheet.getByRole('button', { name: 'Stop' }).click();
    await expect(sheet.getByRole('status')).toContainText('Stopped');
    hold = false;
  });

  test('works on a phone, with only the keyboard for the last step', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await start(page);
    await page.getByRole('button', { name: /sidebar|menu/i }).first().click();
    await page.getByRole('treeitem', { name: /List users/ }).hover();
    await page.getByRole('button', { name: 'Actions for List users' }).click();
    await page.getByRole('menuitem', { name: 'Fuzz…' }).click();
    const sheet = page.getByRole('dialog', { name: 'Fuzz List users' });
    await sheet.getByRole('button', { name: 'Start fuzzing' }).click();
    await expect(sheet.getByRole('status')).toContainText('2 warnings');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await sheet.getByRole('button', { name: /Accepts limit=/ }).first().press('Enter');
    await sheet.getByRole('button', { name: /^Open in a tab/ }).first().press('Enter');
    await expect(sheet).toBeHidden();
    await expect(page.getByRole('combobox', { name: 'Request URL' })).toHaveValue(/limit=/);
  });
});
