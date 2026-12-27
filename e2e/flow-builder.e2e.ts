import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Page } from '@playwright/test';
import { test, expect, seed, openApp } from './fixtures';
import { fixtureWorkspace, shopCollection } from '../src/engine/flowPlan/fixtures';

// Its "ready to work offline" message would cover the screenshots.
test.use({ serviceWorkers: 'block' });

/** A small shop API. */
let server: Server;
let base = '';
let calls: string[] = [];

test.beforeAll(async () => {
  server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': '*', 'Access-Control-Allow-Methods': '*' };
      if (req.method === 'OPTIONS') return res.writeHead(204, cors).end();
      const send = (status: number, body?: unknown) => res.writeHead(status, { ...cors, 'Content-Type': 'application/json' }).end(status === 204 ? undefined : JSON.stringify(body));
      const call = `${req.method} ${req.url}`;
      calls.push(call);
      const signedIn = req.headers.authorization === 'Bearer live-token-3f9a2c';
      if (call === 'POST /users') return send(201, { id: 7012, email: JSON.parse(raw).email, createdAt: '2026-03-02T09:14:00Z' });
      if (call === 'POST /auth/login') return send(200, { access_token: 'live-token-3f9a2c', refresh_token: 'r-1', expires_in: 3600, user: { id: 7012 } });
      if (!signedIn) return send(401, { error: 'Sign in first' });
      if (call === 'GET /products') return send(200, { items: [{ id: 31, name: 'Desk lamp', price: 39.5 }], total: 1 });
      if (call === 'POST /orders') return send(201, { id: 'ord_5120', status: 'confirmed', total: 39.5, customer: { id: 7012 } });
      if (call === 'GET /users/7012') return send(200, { id: 7012, email: 'ada@example.com', createdAt: '2026-03-02T09:14:00Z' });
      if (call === 'DELETE /orders/ord_5120' || call === 'DELETE /users/7012') return send(204);
      send(404, { error: 'Not found' });
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  base = `http://localhost:${(server.address() as AddressInfo).port}`;
});
test.afterAll(() => new Promise<void>((r) => void server.close(() => r())));
test.beforeEach(() => {
  calls = [];
});

type Reply = string | { status: number; error: string } | 'hang';
/** Answers for the model, in order. The prompts it was sent are kept. */
const mockAi = async (page: Page, replies: Reply[]) => {
  const prompts: string[] = [];
  await page.route('https://openrouter.ai/**', async (route) => {
    if (!route.request().url().endsWith('/chat/completions')) return route.fulfill({ json: { data: [] } });
    const reply = replies[Math.min(prompts.length, replies.length - 1)];
    prompts.push(route.request().postData() ?? '');
    if (reply === 'hang') return;
    if (typeof reply !== 'string') return route.fulfill({ status: reply.status, json: { error: { message: reply.error } } });
    return route.fulfill({ json: { choices: [{ message: { content: reply }, finish_reason: 'stop' }] } });
  });
  return prompts;
};

/** Call after seed, which clears storage. */
const setKey = (page: Page) =>
  page.addInitScript(() => {
    localStorage.setItem('smartreq_ai_provider', 'openrouter');
    localStorage.setItem('smartreq_openrouter_api_key', 'test-key');
    localStorage.setItem('smartreq_ai_model_openrouter', 'test/model');
  });

const plan = (steps: unknown[], extra = {}) => JSON.stringify({ name: 'Order a product', steps, missing: [], ...extra });
const status = (equals: number) => [{ type: 'status', equals }];
const USER = { requestId: 'register-user', why: 'A new customer to order with', checks: status(201) };
const LOGIN = { requestId: 'log-in', why: 'Orders need a token', checks: status(200) };
const PRODUCTS = { requestId: 'list-products', why: 'Something to order' };
const ORDER = { requestId: 'place-order', why: 'The order itself', checks: [...status(201), { type: 'equals', path: 'status', value: 'confirmed' }] };
const CLEANUP = [{ requestId: 'delete-order', cleanup: true, why: 'Remove the order' }, { requestId: 'delete-user', cleanup: true, why: 'Remove the customer' }];
const GOOD = plan([USER, LOGIN, PRODUCTS, ORDER, ...CLEANUP]);
const WRONG_CHECK = plan([USER, LOGIN, PRODUCTS, { ...ORDER, checks: [...status(201), { type: 'equals', path: 'status', value: 'pending' }] }, ...CLEANUP]);

interface Options {
  theme?: 'light' | 'dark';
  isProtected?: boolean;
  key?: boolean;
}
const open = async (page: Page, { theme, isProtected, key = true }: Options = {}) => {
  const workspace = fixtureWorkspace([shopCollection()], base);
  if (isProtected) workspace.environments[0].protected = true;
  await seed(page, { theme, storage: { apiWorkspace_v2: workspace, appMode_v1: 'flow' } });
  if (key) await setKey(page);
  await openApp(page);
};
const flowArea = (page: Page) => page.getByRole('region', { name: 'Flow', exact: true });
const describe = async (page: Page, text = 'Sign up a customer, order a product, check that it is confirmed and clean up') => {
  await flowArea(page).getByRole('button', { name: 'Describe a flow' }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Describe the flow' }).fill(text);
  await dialog.getByRole('button', { name: 'Make a draft' }).click();
  return dialog;
};
const steps = (page: Page) => page.getByRole('list', { name: /^Steps in/ });
const run = (page: Page) => flowArea(page).getByRole('button', { name: 'Run', exact: true }).click();
const summary = (page: Page, text: string) => expect(flowArea(page).getByText(text, { exact: true })).toBeVisible();

const SHOTS = process.env.SHOTS;
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return;
  await page.mouse.move(0, 0);
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
};

test('a description becomes a draft, which runs and is saved', async ({ page, errors }) => {
  const prompts = await mockAi(page, [GOOD]);
  await open(page);
  await describe(page);
  const list = steps(page);
  await expect(list.getByRole('button', { name: /Register user/ })).toBeVisible();
  await expect(page.getByText('Draft, not saved.')).toBeVisible();
  await expect(page.getByText('5 steps change data when you run it.')).toBeVisible();
  await expect(list.getByText('Changes data')).toHaveCount(5);
  await expect(list.getByText('productId from step 3')).toBeVisible();
  await expect(list.getByText('token from step 2').first()).toBeVisible();
  await expect(list.getByText('Cleanup', { exact: true })).toHaveCount(2);
  // Planning sends nothing to the API, and none of the values to the model.
  expect(calls).toEqual([]);
  expect(prompts).toHaveLength(1);
  expect(prompts[0]).not.toContain('correct-horse-battery');
  expect(prompts[0]).not.toContain(base);

  await run(page);
  await summary(page, 'Passed');
  expect(calls).toEqual(['POST /users', 'POST /auth/login', 'GET /products', 'POST /orders', 'DELETE /orders/ord_5120', 'DELETE /users/7012']);

  await page.getByRole('button', { name: 'Save flow' }).click();
  await expect(page.getByText('Draft, not saved.')).toHaveCount(0);
  await page.waitForTimeout(600);
  await page.reload();
  await expect(page.getByRole('button', { name: 'Order a product', exact: true })).toBeVisible();
  await expect(steps(page).getByText('2 checks')).toBeVisible();
});

test('discarding or reloading a draft leaves nothing behind', async ({ page, errors }) => {
  await mockAi(page, [GOOD]);
  await open(page);
  await describe(page);
  await page.getByRole('button', { name: 'Discard' }).click();
  await expect(page.getByText('Chain requests into a flow')).toBeVisible();
  await describe(page);
  await expect(page.getByText('Draft, not saved.')).toBeVisible();
  await page.waitForTimeout(600);
  await page.reload();
  await expect(page.getByText('Chain requests into a flow')).toBeVisible();
  expect(calls).toEqual([]);
});

test('bad answers end in a message, and trying again works', async ({ page, errors }) => {
  await mockAi(page, ["Sorry, I can't help with that.", "Sorry, I can't help with that.", "Sorry, I can't help with that.", { status: 429, error: 'Rate limit exceeded' }, plan([], { missing: ['There is no request for refunds'] }), 'hang', GOOD]);
  await open(page);
  const dialog = await describe(page);
  await expect(dialog.getByRole('alert')).toContainText("The model didn't return a plan");
  await expect(dialog.getByRole('alert')).toContainText("Sorry, I can't help with that.");
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog.getByRole('alert')).not.toContainText('Sorry');
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog.getByText('There is no request for refunds')).toBeVisible();
  await dialog.getByRole('button', { name: 'Try again' }).click();
  await expect(dialog.locator('p[role=status]')).toContainText('Planning the steps');
  await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(dialog.getByRole('textbox', { name: 'Describe the flow' })).toHaveValue(/Sign up a customer/);
  await dialog.getByRole('button', { name: 'Make a draft' }).click();
  await expect(page.getByText('Draft, not saved.')).toBeVisible();
});

test('an invented request is left out and named', async ({ page, errors }) => {
  await mockAi(page, [plan([USER, { requestId: 'refund-order' }])]);
  await open(page);
  await describe(page);
  await expect(page.getByRole('region', { name: 'Draft' })).toContainText('there is no request called "refund-order"');
  await expect(steps(page).getByRole('button', { name: /Register user/ })).toBeVisible();
});

test('a failed run gets a fix that is shown before it is applied, and never reruns by itself', async ({ page, errors }) => {
  const prompts = await mockAi(page, [WRONG_CHECK, GOOD]);
  await open(page);
  await describe(page);
  await page.getByRole('button', { name: 'Save flow' }).click();
  await run(page);
  await summary(page, 'Failed');
  // The check failed, and cleanup still ran.
  expect(calls.slice(-2)).toEqual(['DELETE /orders/ord_5120', 'DELETE /users/7012']);
  const before = calls.length;

  await page.getByRole('button', { name: 'Suggest a fix' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Response body', { exact: true })).toContainText('"status": "confirmed"');
  expect(prompts).toHaveLength(1);
  await dialog.getByRole('switch', { name: 'Send the response body' }).click();
  await dialog.getByRole('button', { name: 'Send and suggest' }).click();
  await expect(dialog.getByText('Check: status equals "pending"')).toBeVisible();
  await expect(dialog.getByRole('alert')).toContainText('removes or changes a check');
  expect(prompts[1]).not.toContain('ord_5120');
  expect(prompts[1]).not.toContain('live-token-3f9a2c');
  await dialog.getByRole('button', { name: 'Apply changes' }).click();
  await expect(page.getByText('Changes applied. Press Run to see if they help.')).toBeVisible();
  await page.waitForTimeout(400);
  expect(calls).toHaveLength(before);

  await run(page);
  await summary(page, 'Passed');
});

test('suggestions stop after three in a row', async ({ page, errors }) => {
  const wrong = (value: string) => plan([USER, LOGIN, PRODUCTS, { ...ORDER, checks: [{ type: 'equals', path: 'status', value }] }]);
  await mockAi(page, [wrong('a'), wrong('b'), wrong('c'), wrong('d')]);
  await open(page);
  await describe(page);
  for (let i = 0; i < 3; i++) {
    await run(page);
    await page.getByRole('button', { name: 'Suggest a fix' }).click();
    await page.getByRole('button', { name: 'Send and suggest' }).click();
    await page.getByRole('button', { name: 'Apply changes' }).click();
    await expect(page.getByText(/Changes applied/)).toBeVisible();
  }
  await run(page);
  await expect(page.getByText(/3 suggested changes in a row didn't help/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Suggest a fix' })).toHaveCount(0);
});

test('an empty answer to a fix never empties the flow', async ({ page, errors }) => {
  await mockAi(page, [WRONG_CHECK, plan([], { missing: ['The server returns the wrong status'] })]);
  await open(page);
  await describe(page);
  await run(page);
  await page.getByRole('button', { name: 'Suggest a fix' }).click();
  await page.getByRole('button', { name: 'Send and suggest' }).click();
  await expect(page.getByText('The model found nothing to change in the flow.', { exact: false })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Apply changes' })).toHaveCount(0);
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).last().click();
  await expect(steps(page).getByRole('button', { name: /Place order/ })).toBeVisible();
});

test('a protected environment still asks before a draft runs', async ({ page, errors }) => {
  await mockAi(page, [GOOD]);
  await open(page, { isProtected: true });
  await describe(page);
  await run(page);
  const ask = page.getByRole('alertdialog').or(page.getByRole('dialog'));
  await expect(ask).toContainText('Local');
  expect(calls).toEqual([]);
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await page.waitForTimeout(300);
  expect(calls).toEqual([]);
});

test('without a key or requests it says what to do', async ({ page, errors }) => {
  await open(page, { key: false });
  await flowArea(page).getByRole('button', { name: 'Describe a flow' }).first().click();
  await page.getByRole('button', { name: 'Open AI settings' }).click();
  await expect(page.getByRole('dialog').getByText('Provider', { exact: false }).first()).toBeVisible();
});

test('with too few requests it offers to import, from the command palette', async ({ page, errors }) => {
  await mockAi(page, [GOOD]);
  await seed(page);
  await setKey(page);
  await openApp(page);
  await page.keyboard.press('ControlOrMeta+k');
  await page.getByRole('dialog').getByRole('combobox').fill('describe a flow');
  await page.keyboard.press('Enter');
  await expect(page.getByText('Add some requests first')).toBeVisible();
  await page.getByRole('button', { name: 'Import requests' }).click();
  await expect(page.getByRole('dialog', { name: /Import/ })).toBeVisible();
});

test('checks and inputs can be edited by hand', async ({ page, errors }) => {
  await mockAi(page, [GOOD]);
  await open(page);
  await describe(page);
  await steps(page).getByRole('button', { name: /Register user/ }).click();
  await page.getByRole('tab', { name: /Checks/ }).click();
  await page.getByRole('button', { name: 'Add check' }).click();
  await expect(steps(page).getByText('2 checks')).toHaveCount(2);
});

for (const theme of ['light', 'dark'] as const)
  for (const size of ['desktop', 'phone'] as const) {
    test.describe(`${size} ${theme}`, () => {
      test.use({ viewport: size === 'desktop' ? { width: 1440, height: 900 } : { width: 390, height: 844 }, deviceScaleFactor: SHOTS ? 2 : 1 });
      test('the draft, its run and a fix fit the screen', async ({ page, errors }) => {
        await mockAi(page, [WRONG_CHECK, GOOD]);
        await open(page, { theme });
        await flowArea(page).getByRole('button', { name: 'Describe a flow' }).first().click();
        const dialog = page.getByRole('dialog');
        await dialog.getByRole('textbox', { name: 'Describe the flow' }).fill('Sign up a customer, log in, order the first product and check that the order is confirmed. Remove the order and the customer afterwards.');
        await shot(page, `describe-${size}-${theme}`);
        await dialog.getByRole('button', { name: 'Make a draft' }).click();
        await expect(page.getByText('Draft, not saved.')).toBeVisible();
        await shot(page, `draft-${size}-${theme}`);
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
        expect(overflow).toBeLessThanOrEqual(0);
        await run(page);
        await summary(page, 'Failed');
        await shot(page, `failed-${size}-${theme}`);
        // On a phone the failed step opens over the list.
        const back = page.getByRole('dialog', { name: 'Step inspector' });
        if (await back.isVisible()) await page.keyboard.press('Escape').then(() => back.getByRole('button').first().click({ timeout: 1000 }).catch(() => {}));
        await page.getByRole('button', { name: 'Suggest a fix' }).click();
        await expect(dialog.getByText('Send the response body')).toBeVisible();
        await shot(page, `fix-review-${size}-${theme}`);
        await dialog.getByRole('button', { name: 'Send and suggest' }).click();
        await expect(dialog.getByRole('list', { name: 'Changes' })).toBeVisible();
        await shot(page, `fix-diff-${size}-${theme}`);
      });
    });
  }
