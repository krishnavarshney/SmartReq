import { test, expect, seed, newRequest, MOCK, openApp } from './fixtures';

test.beforeEach(async ({ page }) => {
  await seed(page);
  await openApp(page);
});

test('no horizontal overflow and the sidebar drawer opens and closes', async ({ page }) => {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
  await page.getByRole('button', { name: /toggle sidebar/i }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
});

test('param value caret stays aligned with the drawn text', async ({ page }) => {
  await newRequest(page, `${MOCK}/users/1?amount=5`);
  const value = page.getByRole('combobox', { name: /amount value/i });
  await value.click();
  // The highlight mirror and the input must share font size and padding.
  const drift = await value.evaluate((input) => {
    const mirror = input.parentElement!.querySelector('[data-vpi-mirror]') as HTMLElement;
    const cs = getComputedStyle(input);
    const ctx = document.createElement('canvas').getContext('2d')!;
    ctx.font = `${cs.fontSize} ${cs.fontFamily}`;
    const caretX = input.getBoundingClientRect().left + parseFloat(cs.paddingLeft) + ctx.measureText((input as HTMLInputElement).value).width;
    return Math.abs(caretX - mirror.querySelector('span')!.getBoundingClientRect().right);
  });
  expect(drift).toBeLessThan(0.5);
});
