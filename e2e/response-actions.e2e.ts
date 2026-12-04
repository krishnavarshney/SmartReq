import { test, expect, seed, newRequest, MOCK, openApp } from './fixtures';

test.describe('Response value actions', () => {
  test.beforeEach(async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await seed(page);
    await openApp(page);
  });

  const body = (page: import('@playwright/test').Page) => page.getByRole('region', { name: /^Response body/ });

  test('adds an equals test from a value and the test passes on the next send', async ({ page, errors }) => {
    await newRequest(page, `${MOCK}/users/1`);
    await page.keyboard.press('Control+Enter');
    const value = body(page).getByText('"Leanne Graham"');
    await expect(value).toBeVisible();

    await value.click({ button: 'right' });
    const menu = page.getByRole('menu', { name: 'Value actions' });
    await expect(menu).toBeVisible();
    await expect(menu.getByText('name', { exact: true })).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Equals "Leanne Graham"' }).click();
    await expect(menu).toBeHidden();

    const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'Added test: name equals "Leanne Graham"' });
    await expect(toast).toBeVisible();
    await toast.getByRole('button', { name: 'Open Tests' }).click();
    await expect(page.getByRole('tab', { name: /^Tests/ }).first()).toHaveAttribute('aria-selected', 'true');
    await expect(page.getByRole('textbox', { name: 'Test script' })).toHaveValue(
      `pm.test('name equals "Leanne Graham"', () => pm.expect(pm.response.json().name).to.equal("Leanne Graham"));`
    );

    await page.getByRole('combobox', { name: 'Request URL' }).click();
    await page.keyboard.press('Control+Enter');
    await page.getByRole('tablist', { name: 'Response sections' }).getByRole('tab', { name: /^Tests/ }).click();
    await expect(page.getByText('All tests passed')).toBeVisible();
    await expect(page.getByText('name equals "Leanne Graham"', { exact: true })).toBeVisible();
    expect(errors).toEqual([]);
  });

  test('saves a value as a variable and uses it in another request', async ({ page }) => {
    await newRequest(page, `${MOCK}/users/1`);
    await page.keyboard.press('Control+Enter');
    await body(page).getByText('"Leanne Graham"').click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Save as variable…' }).click();

    const name = page.getByRole('textbox', { name: 'Save as variable' });
    await expect(name).toBeFocused();
    await expect(name).toHaveValue('name');
    await page.keyboard.press('Enter');
    await expect(page.getByText(/^Saved \{\{name\}\} to /)).toBeVisible();

    // A new request in another tab resolves {{name}} when sent.
    await page.getByRole('button', { name: 'New request', exact: true }).click();
    const url = page.getByRole('combobox', { name: 'Request URL' });
    await url.click();
    await page.keyboard.type(`${MOCK}/echo?who={{name}}`);
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+Enter');
    await expect(body(page).getByText('who=Leanne%20Graham', { exact: false })).toBeVisible();
  });

  test('works from the keyboard and from the line actions button', async ({ page, context }) => {
    await newRequest(page, `${MOCK}/users/1`);
    await page.keyboard.press('Control+Enter');
    await expect(body(page).getByText('"Leanne Graham"')).toBeVisible();

    // Keyboard: focus the body, move the line cursor, open actions with Enter.
    await body(page).focus();
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu', { name: 'Value actions' });
    await expect(menu).toBeVisible();
    await expect(menu.getByText('id', { exact: true })).toBeVisible();
    await expect(menu.getByRole('menuitem').first()).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    await expect(body(page)).toBeFocused();
    await page.keyboard.press('Shift+F10');
    await expect(menu).toBeVisible();
    await page.keyboard.press('Escape');

    // Pointer: click a line, then its actions button.
    await body(page).getByText('"Leanne Graham"').click();
    await page.getByRole('button', { name: 'Actions for this line' }).click();
    await expect(menu).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Copy path' }).click();
    await expect(page.getByText('Copied path')).toBeVisible();
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('name');

    // Table view: a cell inside a drilled-down array maps back to its full path.
    await page.getByRole('radio', { name: 'Table' }).or(page.getByRole('button', { name: 'Table', exact: true })).first().click();
    await page.getByRole('button', { name: /^Open posts/ }).click();
    await page.getByRole('cell', { name: 'second' }).click({ button: 'right' });
    await expect(menu.getByText('posts[1].title', { exact: true })).toBeVisible();
    await menu.getByRole('menuitem', { name: 'Copy path' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('posts[1].title');
  });
});
