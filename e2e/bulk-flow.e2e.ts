import { test, expect, seed, request, MOCK, openApp } from './fixtures';

test('Bulk runs every row and reports failures', async ({ page }) => {
  await seed(page, {
    storage: {
      appMode_v1: 'bulk',
      bulkRequest_v1: request(`${MOCK}/{{path}}/{{id}}`),
      bulkData_v1: [
        { path: 'users', id: '1' },
        { path: 'fail', id: '2' },
        { path: 'users', id: '3' },
      ],
    },
  });
  await openApp(page);
  await page.getByRole('button', { name: /^Run/ }).first().click();
  await expect(page.getByText(/Finished/).first()).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('row', { name: /, OK, status 200/ })).toHaveCount(2);
  await expect(page.getByRole('row', { name: /Row 2, Failed, status 500/ })).toHaveCount(1);
});

test('Flow runs steps in order and passes values between them', async ({ page }) => {
  const flow = {
    id: 'f1',
    name: 'Journey',
    stopOnFailure: true,
    nodes: [
      { id: 'n1', requestId: '', name: 'Get user', extractions: [{ id: 'x1', name: 'uid', source: 'BODY_JSON', path: 'posts[1].id' }], request: request(`${MOCK}/users/1`) },
      { id: 'n2', requestId: '', name: 'Get extracted', extractions: [], request: request(`${MOCK}/users/{{uid}}`) },
    ],
  };
  await seed(page, {
    storage: {
      appMode_v1: 'flow',
      apiWorkspace_v2: { collections: [], environments: [], activeEnvironmentId: null, globals: [], flows: [flow] },
    },
  });
  await openApp(page);
  await page.getByText('Journey').first().click();
  await page.getByRole('button', { name: /^Run/ }).first().click();
  await expect(page.getByText(/2\/2 passed/i).first()).toBeVisible({ timeout: 15_000 });
});
