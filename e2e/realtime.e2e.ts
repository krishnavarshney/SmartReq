import { test, expect, seed, newRequest, openApp, MOCK, MOCK_PORT } from './fixtures';

test.describe('Realtime requests', () => {
  test.beforeEach(async ({ page }) => {
    await seed(page);
    await openApp(page);
  });

  test('a ws:// URL switches to WebSocket, connects, sends and echoes', async ({ page, errors }) => {
    await newRequest(page, `ws://localhost:${MOCK_PORT}/ws?room=1`);
    await expect(page.getByRole('combobox', { name: 'Method or protocol' })).toHaveText('WS');
    await page.getByRole('button', { name: 'Connect' }).click();
    const log = page.getByRole('list', { name: 'Messages' });
    await expect(page.getByRole('status').filter({ hasText: 'Connected' })).toBeVisible();
    await expect(log).toContainText('"hello":"mock"');

    const box = page.getByRole('textbox', { name: 'Message to send' });
    await box.fill('{"type":"ping"}');
    await box.press('Control+Enter');
    await expect(log).toContainText('echo: {"type":"ping"}');

    await page.getByRole('textbox', { name: 'Filter messages' }).fill('echo');
    await expect(log.getByRole('listitem')).toHaveCount(1);
    await page.getByRole('textbox', { name: 'Filter messages' }).fill('');

    await page.getByRole('button', { name: 'Disconnect' }).click();
    await expect(log).toContainText('Disconnected: 1000 normal closure');
    await expect(page.getByRole('button', { name: 'Connect' })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('SSE streams named events over GET and POST', async ({ page }) => {
    await newRequest(page, `${MOCK}/events`);
    await page.getByRole('combobox', { name: 'Method or protocol' }).click();
    await page.getByRole('option', { name: /SSE/ }).click();
    await page.getByRole('button', { name: 'Connect' }).click();
    const log = page.getByRole('list', { name: 'Messages' });
    await expect(log).toContainText('Stream ended by the server.');
    await expect(log.getByText('tick')).toHaveCount(3);
    await expect(log).toContainText('"method":"GET"');

    await page.getByRole('radio', { name: 'POST' }).click();
    await page.getByRole('button', { name: 'Connect' }).click();
    await expect(log).toContainText('"method":"POST"');
  });

  test('a WebSocket that cannot connect says so', async ({ page }) => {
    await newRequest(page, `ws://localhost:${MOCK_PORT}/nope`);
    await page.getByRole('button', { name: 'Connect' }).click();
    await expect(page.getByRole('list', { name: 'Messages' })).toContainText('Could not connect');
  });
});
