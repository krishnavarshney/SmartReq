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

test('request and response are full-height panes; sending switches to the response', async ({ page, errors }) => {
  await newRequest(page, `${MOCK}/users/1`);
  const responseTab = page.getByRole('tab', { name: /^Response/ });
  await expect(page.getByRole('tab', { name: /^Request$/ })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: /^send/i }).first().click();
  await expect(responseTab).toHaveAttribute('aria-selected', 'true');
  await expect(responseTab).toContainText('200');
  await expect(page.getByText('"Leanne Graham"')).toBeVisible();
  // The request is still there, with its state, one tap away.
  await page.getByRole('tab', { name: /^Request$/ }).click();
  await expect(page.getByRole('combobox', { name: 'Request URL' })).toHaveValue(`${MOCK}/users/1`);
  expect(errors).toEqual([]);
});

test('no text field is under 16px, so iOS never zooms on focus', async ({ page }) => {
  await newRequest(page, `${MOCK}/users/1?amount=5`);
  await page.getByRole('tab', { name: /^Headers/ }).first().click();
  const small = await page.evaluate(() =>
    [...document.querySelectorAll('input, textarea, select')]
      .filter((e) => e.getBoundingClientRect().width > 0 && !['checkbox', 'radio', 'range', 'file'].includes((e as HTMLInputElement).type))
      .filter((e) => parseFloat(getComputedStyle(e).fontSize) < 16)
      .map((e) => e.getAttribute('aria-label') || e.getAttribute('placeholder'))
  );
  expect(small).toEqual([]);
});

test('the page is set up for phones: notch-safe viewport, no zoom lock, per-theme status bar', async ({ page }) => {
  const viewport = await page.locator('meta[name=viewport]').getAttribute('content');
  expect(viewport).toContain('viewport-fit=cover');
  expect(viewport).not.toMatch(/user-scalable=no|maximum-scale/);
  const header = await page.getByRole('banner').evaluate((e) => getComputedStyle(e).backgroundColor);
  const metas = await page.locator('meta[name=theme-color]').evaluateAll((ms) => ms.map((m) => (m as HTMLMetaElement).content));
  expect(new Set(metas)).toEqual(new Set([header]));
});

test('the sidebar drawer closes with a swipe to the left', async ({ page }) => {
  await page.getByRole('button', { name: /toggle sidebar/i }).click();
  const drawer = page.getByRole('dialog');
  await expect(drawer).toBeVisible();
  const box = (await drawer.boundingBox())!;
  const y = box.y + box.height / 2;
  await page.mouse.move(box.x + box.width - 20, y);
  await page.mouse.down();
  for (let i = 1; i <= 10; i++) await page.mouse.move(box.x + box.width - 20 - i * 25, y);
  await page.mouse.up();
  await expect(drawer).toBeHidden();
});
