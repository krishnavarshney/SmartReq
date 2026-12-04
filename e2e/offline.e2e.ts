import { test, expect, seed, openApp } from './fixtures';

test('installed app works offline after the first visit', async ({ page, context }) => {
  await seed(page);
  await openApp(page);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  const manifest = await page.evaluate(async () => {
    const link = document.querySelector('link[rel=manifest]') as HTMLLinkElement;
    return (await fetch(link.href)).json();
  });
  expect(manifest.display).toBe('standalone');

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByText('Welcome to SmartReq')).toBeVisible();
  await page.getByRole('button', { name: /^Bulk$/ }).click();
  await expect(page.getByText(/Request template/).first()).toBeVisible();
});
