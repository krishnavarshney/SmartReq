import { test as base, expect } from '@playwright/test';
import { seed } from './fixtures';

// Uses the base test: a crash is the point here, so console errors are expected.
base('a crash in one mode is contained and the rest of the app keeps working', async ({ page }) => {
  // Corrupted saved data (not an array) is what realistically crashes a workspace.
  await seed(page, { storage: { appMode_v1: 'bulk', bulkData_v1: { corrupted: true } } });
  await page.goto('/');
  const alert = page.getByRole('alert').filter({ hasText: /Bulk mode hit an error/ });
  await expect(alert).toBeVisible();
  await expect(alert.getByRole('button', { name: 'Reload SmartReq' })).toBeVisible();

  // Header, sidebar and other modes are unaffected.
  await page.getByRole('button', { name: /^Request$/ }).first().click();
  await expect(page.getByText('Welcome to SmartReq')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Collections' })).toBeVisible();
});
