import type { Page } from '@playwright/test';
import { test, expect, seed, newRequest, openApp, MOCK, APP_ORIGIN } from './fixtures';
import { startAgent, type RunningAgent } from '../cli/src/agent';

// The agent runs in-process on a free port with a known token, as `smartreq agent` would.
const TOKEN = 'e2e-agent-token-abcdefghijklmnopqrstuvwxyz0123';
let agent: RunningAgent;

test.beforeAll(async () => {
  agent = await startAgent({
    port: 0,
    token: TOKEN,
    allowedOrigins: [APP_ORIGIN, APP_ORIGIN.replace('localhost', '127.0.0.1')],
    version: 'e2e',
  });
});

test.afterAll(async () => {
  await agent?.close();
});

const pairAgent = async (page: Page, { url = agent.url, token = TOKEN, enable = true } = {}) => {
  await page.getByRole('button', { name: 'Open settings' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'Agent' }).click();
  await dialog.getByLabel('Agent URL').fill(url);
  await dialog.getByLabel('Pairing token').fill(token);
  await dialog.getByRole('button', { name: 'Save', exact: true }).click();
  const toggle = dialog.getByRole('switch', { name: 'Send through the SmartReq agent' });
  if (token.trim()) {
    await expect(toggle).toBeChecked();
  }
  if (!enable && (await toggle.isChecked())) {
    await toggle.click();
  }
  return dialog;
};

const closeSettings = async (page: Page) => {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
};

test.describe('SmartReq agent', () => {
  test.beforeEach(async ({ page }) => {
    await seed(page);
    await openApp(page);
  });

  test('an API without CORS fails directly, and the error suggests the agent', async ({ page }) => {
    // No `errors` fixture here: the browser logs the CORS failure to the console, which is the point.
    await newRequest(page, `${MOCK}/no-cors`);
    await page.keyboard.press('Control+Enter');
    await expect(page.getByText(/Could not get a response/i)).toBeVisible();
    const tip = page.getByTestId('agent-tip');
    await expect(tip).toBeVisible();
    await expect(tip).toContainText('smartreq agent');
    await expect(tip.getByRole('button', { name: 'Copy agent command' })).toBeVisible();
  });

  test('the same request succeeds through the agent after saving token without toggling manually', async ({ page, errors }) => {
    const dialog = await pairAgent(page);
    await expect(dialog.getByRole('status')).toHaveText(/Connected to agent e2e/);
    await expect(dialog.getByText('Connected', { exact: true })).toBeVisible();
    await closeSettings(page);

    await newRequest(page, `${MOCK}/no-cors`);
    await page.keyboard.press('Control+Enter');
    await expect(page.getByText('200 OK').first()).toBeVisible();
    await expect(page.getByText('"cors"')).toBeVisible();

    // Set-Cookie is hidden from pages, but the agent passes it on.
    await page.getByRole('tab', { name: /^Cookies/ }).click();
    await expect(page.getByText('session', { exact: true })).toBeVisible();
    await expect(page.getByText('theme', { exact: true })).toBeVisible();

    await page.getByRole('tab', { name: /^Timeline/ }).click();
    await expect(page.getByText('Measured by the SmartReq agent', { exact: false })).toBeVisible();
    await expect(page.getByText('Waiting (TTFB)').first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('testing a valid token while routing is off prompts to save and enable', async ({ page, errors }) => {
    await page.getByRole('button', { name: 'Open settings' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('tab', { name: 'Agent' }).click();
    await expect(dialog.getByTestId('agent-command')).toContainText('npx smartreq agent');
    await expect(dialog.getByRole('button', { name: 'Copy agent command' })).toBeVisible();
    await dialog.getByLabel('Agent URL').fill(agent.url);
    await dialog.getByLabel('Pairing token').fill(TOKEN);
    await dialog.getByRole('button', { name: 'Test connection' }).click();

    await expect(dialog.getByText('Off', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('status')).toContainText(/routing is still off/i);
    await dialog.getByRole('button', { name: 'Save and enable' }).click();

    await expect(dialog.getByRole('switch', { name: 'Send through the SmartReq agent' })).toBeChecked();
    await expect(dialog.getByText('Connected', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('status')).toHaveText(/Connected to agent e2e/);
    expect(errors).toEqual([]);
  });

  test('a wrong token is rejected', async ({ page }) => {
    const dialog = await pairAgent(page, { token: 'not-the-right-token-0123456789-abcdefghij' });
    await expect(dialog.getByRole('status')).toHaveText(/token is wrong/);
    await expect(dialog.getByText('Wrong token')).toBeVisible();
    await closeSettings(page);

    await newRequest(page, `${MOCK}/no-cors`);
    await page.keyboard.press('Control+Enter');
    await expect(page.getByText('The agent rejected the pairing token')).toBeVisible();
  });

  test('when the agent is not running, requests go directly with one notice', async ({ page }) => {
    await pairAgent(page, { url: 'http://127.0.0.1:9' });
    await closeSettings(page);
    await newRequest(page, `${MOCK}/users/1`);
    await page.keyboard.press('Control+Enter');
    await expect(page.getByText('200 OK').first()).toBeVisible();
    await expect(page.getByText(/Couldn't reach the SmartReq agent/)).toBeVisible();
  });
});
