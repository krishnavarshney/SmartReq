import { test, expect, seed, newRequest, MOCK, openApp } from './fixtures';

test.describe('Request mode', () => {
  test.beforeEach(async ({ page }) => {
    await seed(page);
    await openApp(page);
  });

  test('types a URL correctly, sends it and shows the JSON response', async ({ page, errors }) => {
    const field = await newRequest(page, `${MOCK}/users/1`);
    // Regression: the URL field once typed text in reverse.
    await expect(field).toHaveValue(`${MOCK}/users/1`);
    await page.keyboard.press('Control+Enter');
    await expect(page.getByText('200 OK').first()).toBeVisible();
    await expect(page.getByText('"Leanne Graham"')).toBeVisible();
    await page.getByRole('tab', { name: /^Headers/ }).last().click();
    await expect(page.getByText('content-type', { exact: false }).first()).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('typing in the middle of the URL keeps the caret in place', async ({ page }) => {
    const field = await newRequest(page, `${MOCK}/users/1`);
    for (let i = 0; i < 'users/1'.length; i++) await page.keyboard.press('ArrowLeft');
    await page.keyboard.type('v2/');
    await expect(field).toHaveValue(`${MOCK}/v2/users/1`);
  });

  test('server errors and unreachable hosts are reported clearly', async ({ page }) => {
    await newRequest(page, `${MOCK}/fail`);
    await page.keyboard.press('Control+Enter');
    await expect(page.getByText(/500/).first()).toBeVisible();

    const field = page.getByRole('combobox', { name: 'Request URL' });
    await field.fill('http://localhost:4999/nothing');
    await page.keyboard.press('Control+Enter');
    await expect(page.getByText(/Could not get a response/i)).toBeVisible();
  });

  test('a slow request can be cancelled', async ({ page }) => {
    await newRequest(page, `${MOCK}/slow`);
    await page.keyboard.press('Control+Enter');
    await page.getByRole('button', { name: /cancel request/i }).click();
    await expect(page.getByText(/cancel/i).first()).toBeVisible();
  });

  test('query params stay in sync with the URL', async ({ page }) => {
    await newRequest(page, `${MOCK}/users/1?amount=5`);
    await expect(page.getByRole('combobox', { name: /amount value/i })).toHaveValue('5');
  });
});
