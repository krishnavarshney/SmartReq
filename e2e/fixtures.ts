import { test as base, expect, type Page } from '@playwright/test';

export const MOCK_PORT = Number(process.env.E2E_MOCK_PORT || 4010);
export const MOCK = `http://localhost:${MOCK_PORT}`;
export const APP_ORIGIN = `http://localhost:${process.env.E2E_APP_PORT || 5175}`;

export interface SeedOptions {
  theme?: 'dark' | 'light';
  onboarded?: boolean;
  /** Extra localStorage entries (values are JSON-encoded). */
  storage?: Record<string, unknown>;
}

/** Start from a clean browser profile with optional seeded state. Runs once per page load sequence. */
export const seed = async (page: Page, { theme = 'dark', onboarded = true, storage = {} }: SeedOptions = {}) => {
  await page.addInitScript(
    ([theme, onboarded, storage]) => {
      // Only seed the top-level app window; sandboxed child iframes (e.g. the opaque-origin
      // script sandbox) intentionally lack `allow-same-origin` and disallow storage access.
      if (window !== window.top) return;
      if (sessionStorage.getItem('__seeded')) return;
      sessionStorage.setItem('__seeded', '1');
      localStorage.clear();
      localStorage.setItem('api-client-theme', theme as string);
      if (onboarded) localStorage.setItem('hasOnboarded_v1', 'true');
      for (const [k, v] of Object.entries(storage as Record<string, unknown>)) localStorage.setItem(k, JSON.stringify(v));
    },
    [theme, onboarded, storage] as const
  );
};

export const request = (url: string, method = 'GET') => ({
  method,
  url,
  queryParams: [],
  headers: [],
  auth: { type: 'none' },
  body: { type: 'none' },
  settings: { followRedirects: true },
});

/** Fails the test on uncaught page errors and console errors (except expected HTTP failures). */
export const test = base.extend<{ errors: string[] }>({
  errors: async ({ page }, use) => {
    const errors: string[] = [];
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
    page.on('console', (m) => {
      if (m.type() !== 'error') return;
      const text = m.text();
      // Deliberate failures from the mock API / unreachable hosts are not app errors.
      if (/Failed to load resource|ERR_CONNECTION_REFUSED|status of 500/.test(text)) return;
      errors.push(`console: ${text}`);
    });
    await use(errors);
    expect(errors, 'unexpected page/console errors').toEqual([]);
  },
});

export { expect };

export const newRequest = async (page: Page, url: string) => {
  await page.getByRole('button', { name: /new request/i }).first().click();
  const field = page.getByRole('combobox', { name: 'Request URL' });
  await field.click();
  await page.keyboard.type(url);
  return field;
};

/** Navigate and wait until the app has rendered (storage loads from IndexedDB before first render). */
export const openApp = async (page: Page, path = '/') => {
  await page.goto(path);
  await expect(page.getByRole('banner')).toBeVisible();
};
