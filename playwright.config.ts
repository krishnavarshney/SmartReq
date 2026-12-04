import { defineConfig, devices } from '@playwright/test';

// Overridable so several checkouts (worktrees) can run the suite at once without sharing servers.
const APP_PORT = Number(process.env.E2E_APP_PORT || 5175);
const MOCK_PORT = Number(process.env.E2E_MOCK_PORT || 4010);
process.env.E2E_MOCK_PORT = String(MOCK_PORT);

/**
 * End-to-end suite: runs the real app (production build via `vite preview`) against
 * a local mock API. Traces are off by default (they cost ~1/3 of CPU); re-run a
 * failing test with `--trace on` to debug it.
 */
export default defineConfig({
  testDir: 'e2e',
  testMatch: '**/*.e2e.ts',
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: `http://localhost:${APP_PORT}`,
    trace: 'off',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } }, testIgnore: '**/mobile.e2e.ts' },
    { name: 'mobile', use: { ...devices['Pixel 7'] }, testMatch: '**/mobile.e2e.ts' },
  ],
  webServer: [
    {
      command: `npm run build && npx vite preview --port ${APP_PORT} --strictPort`,
      port: APP_PORT,
      reuseExistingServer: !process.env.CI,
      timeout: 180_000,
    },
    {
      command: `node e2e/mock-server.mjs`,
      port: MOCK_PORT,
      env: { MOCK_PORT: String(MOCK_PORT) },
      reuseExistingServer: !process.env.CI,
    },
  ],
});
