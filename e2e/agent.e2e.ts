import type { Page } from '@playwright/test';
import { test, expect, seed, newRequest, openApp, MOCK, APP_ORIGIN } from './fixtures';
import { startAgent, type RunningAgent } from '../cli/src/agent';

// The agent runs in-process on a free port with a known token, as `smartreq agent` would.
const TOKEN = 'e2e-agent-token-abcdefghijklmnopqrstuvwxyz0123';
let agent: RunningAgent;
let blockedAgent: RunningAgent;

test.beforeAll(async () => {
  agent = await startAgent({
    port: 0,
    token: TOKEN,
    allowedOrigins: [APP_ORIGIN, APP_ORIGIN.replace('localhost', '127.0.0.1')],
    version: 'e2e',
  });
  blockedAgent = await startAgent({
    port: 0,
    token: TOKEN,
    allowedOrigins: ['https://other.example'],
    version: 'e2e-blocked',
  });
});

test.afterAll(async () => {
  await agent?.close();
  await blockedAgent?.close();
});

const openAgentSettings = async (page: Page) => {
  await page.getByRole('button', { name: 'Open settings' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('tab', { name: 'Agent' }).click();
  return dialog;
};

const connectInSettings = async (page: Page, { url = agent.url, token = TOKEN } = {}) => {
  const dialog = await openAgentSettings(page);
  await dialog.getByLabel('Agent URL').fill(url);
  await dialog.getByLabel('Pairing token').fill(token);
  await dialog.getByRole('button', { name: 'Connect', exact: true }).click();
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

  test('an API without CORS fails directly, and the error suggests the agent with a copy button', async ({ page }) => {
    // No `errors` fixture here: the browser logs the CORS failure to the console, which is the point.
    await newRequest(page, `${MOCK}/no-cors`);
    await page.keyboard.press('Control+Enter');
    await expect(page.getByText(/Could not get a response/i)).toBeVisible();
    const tip = page.getByTestId('agent-tip');
    await expect(tip).toBeVisible();
    await expect(tip).toContainText('npx smartreq agent');
    await expect(tip.getByRole('button', { name: 'Copy agent command' })).toBeVisible();
  });

  test('Connect verifies, saves, and activates routing in one step, with cookies and timings', async ({ page, errors }) => {
    const dialog = await connectInSettings(page);
    await expect(dialog.getByRole('status')).toHaveText(/Connected to agent e2e/);
    await expect(dialog.getByText('Connected', { exact: true })).toBeVisible();
    await expect(dialog.getByRole('switch', { name: 'Send through the SmartReq agent' })).toBeChecked();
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

  test('shows Origin blocked with a copyable --allow-origin restart command when the agent rejects this origin', async ({ page }) => {
    const dialog = await connectInSettings(page, { url: blockedAgent.url, token: TOKEN });
    await expect(dialog.getByText('Origin blocked', { exact: true })).toBeVisible();
    const restart = dialog.getByTestId('agent-restart-command');
    await expect(restart).toBeVisible();
    await expect(restart).toContainText(`npx smartreq agent --allow-origin ${APP_ORIGIN}`);
    await expect(restart.getByRole('button', { name: 'Copy restart command' })).toBeVisible();
    // Must not enable broken routing.
    const enabled = await page.evaluate(() => JSON.parse(localStorage.getItem('smartreq_agent') ?? '{}').enabled === true);
    expect(enabled).toBe(false);
  });

  test('allows pausing and resuming routing without re-entering the token', async ({ page }) => {
    const dialog = await connectInSettings(page);
    await expect(dialog.getByText('Connected', { exact: true })).toBeVisible();

    const toggle = dialog.getByRole('switch', { name: 'Send through the SmartReq agent' });
    await toggle.click();
    await expect(toggle).not.toBeChecked();
    await expect(dialog.getByText('Off', { exact: true })).toBeVisible();

    await toggle.click();
    await expect(toggle).toBeChecked();
    await expect(dialog.getByText('Connected', { exact: true })).toBeVisible();
  });

  test('a wrong token shows Wrong token without enabling routing, and a stale token fails on send', async ({ page }) => {
    const dialog = await connectInSettings(page, { token: 'not-the-right-token-0123456789-abcdefghij' });
    await expect(dialog.getByRole('status')).toHaveText(/token is wrong/);
    await expect(dialog.getByText('Wrong token')).toBeVisible();
    const enabledAfterFail = await page.evaluate(() => JSON.parse(localStorage.getItem('smartreq_agent') ?? '{}').enabled === true);
    expect(enabledAfterFail).toBe(false);
    await closeSettings(page);

    // Simulate a previously paired agent that was restarted (stale token).
    await page.evaluate(
      ({ url }) => {
        localStorage.setItem('smartreq_agent', JSON.stringify({ enabled: true, url }));
        localStorage.setItem('smartreq_agent_token', 'stale-token-0123456789-abcdefghijklmnop');
        window.dispatchEvent(new Event('smartreq:agent-change'));
      },
      { url: agent.url }
    );

    await newRequest(page, `${MOCK}/no-cors`);
    await page.keyboard.press('Control+Enter');
    await expect(page.getByText('The agent rejected the pairing token')).toBeVisible();
  });

  test('when the agent is not running, Connect shows Not reachable and previously enabled requests fall back with one notice', async ({ page }) => {
    const dialog = await connectInSettings(page, { url: 'http://127.0.0.1:9' });
    await expect(dialog.getByText('Not reachable')).toBeVisible();
    const enabledAfterFail = await page.evaluate(() => JSON.parse(localStorage.getItem('smartreq_agent') ?? '{}').enabled === true);
    expect(enabledAfterFail).toBe(false);
    await closeSettings(page);

    // Simulate a previously paired agent that was later stopped.
    await page.evaluate(() => {
      localStorage.setItem('smartreq_agent', JSON.stringify({ enabled: true, url: 'http://127.0.0.1:9' }));
      localStorage.setItem('smartreq_agent_token', 'previously-valid-token-0123456789abcdef');
      window.dispatchEvent(new Event('smartreq:agent-change'));
    });

    await newRequest(page, `${MOCK}/users/1`);
    await page.keyboard.press('Control+Enter');
    await expect(page.getByText('200 OK').first()).toBeVisible();
    await expect(page.getByText(/Couldn't reach the SmartReq agent/)).toBeVisible();
  });
});
