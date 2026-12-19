import { test, expect, seed, request, MOCK, openApp } from './fixtures';

test.describe('Accessibility: row actions, tree moves, flow rename, and split handles', () => {
  test('EnvironmentsPanel uses semantic list with focusable sibling actions and no nested interactives', async ({ page }) => {
    await seed(page, {
      storage: {
        apiWorkspace_v2: {
          collections: [],
          environments: [
            { id: 'env-1', name: 'Staging', variables: [{ id: 1, key: 'host', value: 'staging.example.com', enabled: true }] },
            { id: 'env-2', name: 'Production', protected: true, variables: [] },
          ],
          activeEnvironmentId: 'env-1',
          globals: [],
          flows: [],
        },
      },
    });
    await openApp(page);

    // Switch sidebar to Environments
    await page.getByRole('button', { name: /environments/i }).first().click();

    const envList = page.getByRole('list', { name: 'Environments' });
    await expect(envList).toBeVisible();
    // No listbox / option roles in EnvironmentsPanel
    await expect(envList.locator('[role="option"]')).toHaveCount(0);

    // Verify no nested interactive elements inside buttons
    const nestedCount = await envList.evaluate((el) =>
      el.querySelectorAll('button button, button [tabindex], [role="option"] button').length
    );
    expect(nestedCount).toBe(0);

    // Focus the Staging row selector button -> action menu button appears and is next in tab order
    const stagingRow = envList.locator('li', { hasText: 'Staging' });
    const stagingBtn = stagingRow.getByRole('button', { name: /Staging 1/ });
    await stagingBtn.focus();
    const actionsBtn = stagingRow.getByRole('button', { name: 'Actions for Staging' });
    await expect(actionsBtn).toBeVisible();
    expect(await actionsBtn.getAttribute('tabindex')).not.toBe('-1');

    await page.keyboard.press('Tab');
    await expect(actionsBtn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: /Duplicate/i })).toBeVisible();
    await page.getByRole('menuitem', { name: /Duplicate/i }).click();
    await page.keyboard.press('Enter');

    await expect(envList.getByText('Staging copy')).toBeVisible();
  });

  test('LogPanel reveals focusable history row actions on keyboard focus and hides status badge', async ({ page }) => {
    await seed(page);
    await openApp(page);

    // Send a real request so History is populated
    await page.getByRole('button', { name: /new request/i }).first().click();
    const urlField = page.getByRole('combobox', { name: 'Request URL' });
    await urlField.click();
    await page.keyboard.type(`${MOCK}/users/1`);
    await page.getByRole('button', { name: /^Send$/ }).first().click();
    await expect(page.getByText('200').first()).toBeVisible({ timeout: 10_000 });

    await page.getByRole('button', { name: /history/i }).first().click();
    const historyList = page.getByRole('list', { name: 'History entries' });
    await expect(historyList).toBeVisible();

    const rowButton = historyList.getByRole('button', { name: /\/users\/1/ }).first();
    await rowButton.focus();

    const actionsBtn = historyList.getByRole('button', { name: 'History item actions' });
    await expect(actionsBtn).toBeVisible();
    expect(await actionsBtn.getAttribute('tabindex')).not.toBe('-1');

    // Status badge should be hidden (visibility: hidden) when row has focus-within
    const badgeVisibility = await rowButton.getByText('200').evaluate((el) => getComputedStyle(el.parentElement!).visibility);
    expect(badgeVisibility).toBe('hidden');

    await page.keyboard.press('Tab');
    await expect(actionsBtn).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('menuitem', { name: /Copy URL/i })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /Remove from history/i })).toBeVisible();
  });

  test('TreeView has sibling row actions, Shift+F10 menu, Alt+Arrow reordering, and Move to dialog', async ({ page }) => {
    await seed(page, {
      storage: {
        apiWorkspace_v2: {
          collections: [
            {
              id: 'col-1',
              type: 'collection',
              name: 'Users API',
              children: [
                { id: 'req-1', type: 'request', name: 'List users', request: request(`${MOCK}/users`), responses: [] },
                { id: 'req-2', type: 'request', name: 'Get user', request: request(`${MOCK}/users/1`), responses: [] },
                { id: 'fld-1', type: 'folder', name: 'Admin', children: [] },
              ],
            },
          ],
          environments: [],
          activeEnvironmentId: null,
          globals: [],
          flows: [],
        },
      },
    });
    await openApp(page);

    const tree = page.getByRole('tree', { name: 'Collections' });
    await expect(tree).toBeVisible();

    // Zero nested interactive controls inside role="treeitem"
    const nestedInTreeItem = await tree.evaluate((el) =>
      el.querySelectorAll('[role="treeitem"] button, [role="treeitem"] [role="button"], [role="treeitem"] a').length
    );
    expect(nestedInTreeItem).toBe(0);

    // Focus Get user treeitem -> sibling actions button becomes visible and reachable by Tab
    const getUserItem = tree.getByRole('treeitem', { name: /Get user/ });
    await getUserItem.focus();
    const actionsBtn = tree.getByRole('button', { name: 'Actions for Get user' });
    await expect(actionsBtn).toBeVisible();
    expect(await actionsBtn.getAttribute('tabindex')).not.toBe('-1');

    await page.keyboard.press('Tab');
    await expect(actionsBtn).toBeFocused();

    // Return to Get user and reorder up with Alt+ArrowUp
    await getUserItem.focus();
    await page.keyboard.press('Alt+ArrowUp');
    await expect(tree.getByRole('treeitem').nth(1)).toContainText('Get user');
    await expect(tree.getByRole('treeitem').nth(2)).toContainText('List users');
    // Focus stays on moved row
    await expect(tree.getByRole('treeitem', { name: /Get user/ })).toBeFocused();

    // Reorder back down with Alt+ArrowDown
    await page.keyboard.press('Alt+ArrowDown');
    await expect(tree.getByRole('treeitem').nth(1)).toContainText('List users');
    await expect(tree.getByRole('treeitem').nth(2)).toContainText('Get user');
    await expect(tree.getByRole('treeitem', { name: /Get user/ })).toBeFocused();

    // Open row menu with Shift+F10 and choose Move to…
    await page.keyboard.press('Shift+F10');
    await expect(page.getByRole('menuitem', { name: /Move up/i })).toBeVisible();
    await expect(page.getByRole('menuitem', { name: /Move down/i })).toBeVisible();
    const moveToItem = page.getByRole('menuitem', { name: /Move to/i });
    await expect(moveToItem).toBeVisible();
    await moveToItem.click();

    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Admin' }).click();
    await dialog.getByRole('button', { name: /Move to Admin/i }).click();
    await expect(dialog).toBeHidden();

    // Get user is now nested inside Admin (level 3) and focused
    const movedItem = tree.getByRole('treeitem', { name: /Get user/ });
    await expect(movedItem).toHaveAttribute('aria-level', '3');
    await expect(movedItem).toBeFocused();
  });

  test('FlowWorkspace supports single-click/keyboard title rename and accessible Step Inspector SplitHandle', async ({ page }) => {
    const flow = {
      id: 'f1',
      name: 'Checkout flow',
      stopOnFailure: true,
      nodes: [
        { id: 'n1', requestId: '', name: 'Create cart', extractions: [], request: request(`${MOCK}/users/1`) },
      ],
    };
    await seed(page, {
      storage: {
        appMode_v1: 'flow',
        apiWorkspace_v2: { collections: [], environments: [], activeEnvironmentId: null, globals: [], flows: [flow] },
      },
    });
    await openApp(page);

    // Desktop header title button activates inline RenameInput on single click and restores focus
    const titleBtn = page.locator('h2').getByRole('button', { name: 'Checkout flow' });
    await expect(titleBtn).toBeVisible();
    await titleBtn.click();
    const renameInput = page.getByRole('textbox', { name: 'Flow name' });
    await expect(renameInput).toBeFocused();
    await renameInput.fill('Order flow');
    await page.keyboard.press('Enter');

    const renamedBtn = page.locator('h2').getByRole('button', { name: 'Order flow' });
    await expect(renamedBtn).toBeVisible();
    await expect(renamedBtn).toBeFocused();

    // Pressing Space opens inline rename, Escape cancels and restores focus
    await page.keyboard.press('Space');
    await expect(page.getByRole('textbox', { name: 'Flow name' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(renamedBtn).toBeFocused();

    // Select step to open docked Step Inspector
    await page.getByText('Create cart').first().click();
    const separator = page.getByRole('separator', { name: 'Resize step inspector' });
    await expect(separator).toBeVisible();
    await expect(separator).toHaveAttribute('aria-orientation', 'vertical');
    await expect(separator).toHaveAttribute('aria-valuemin', '380');

    // No nested interactive elements inside role="separator"
    const nestedInSep = await separator.evaluate((el) => el.querySelectorAll('button, [tabindex], a').length);
    expect(nestedInSep).toBe(0);

    // ArrowLeft widens the right-docked inspector
    const before = Number(await separator.getAttribute('aria-valuenow'));
    await separator.focus();
    await page.keyboard.press('ArrowLeft');
    const afterArrow = Number(await separator.getAttribute('aria-valuenow'));
    expect(afterArrow).toBeGreaterThan(before);

    // Single-pointer step & reset controls appear on focus-within and work without dragging
    const resetBtn = page.getByRole('button', { name: 'Resize step inspector: reset size' });
    await expect(resetBtn).toBeVisible();
    await resetBtn.click();
    expect(Number(await separator.getAttribute('aria-valuenow'))).toBe(480);

    const widenBtn = page.getByRole('button', { name: 'Resize step inspector: move left' });
    await widenBtn.click();
    expect(Number(await separator.getAttribute('aria-valuenow'))).toBe(520);
  });

  test('BulkWorkspace SplitHandles expose valid separator semantics and single-pointer resize buttons', async ({ page }) => {
    await seed(page, {
      storage: {
        appMode_v1: 'bulk',
        bulkRequest_v1: request(`${MOCK}/users/{{id}}`),
        bulkData_v1: [{ id: '1' }],
      },
    });
    await openApp(page);

    const vSep = page.getByRole('separator', { name: 'Resize data and request panels' });
    const hSep = page.getByRole('separator', { name: 'Resize setup and results panels' });
    await expect(vSep).toBeVisible();
    await expect(hSep).toBeVisible();
    await expect(vSep).toHaveAttribute('aria-orientation', 'vertical');
    await expect(hSep).toHaveAttribute('aria-orientation', 'horizontal');

    // Zero nested interactive elements inside separators
    expect(await vSep.evaluate((el) => el.querySelectorAll('button, [tabindex], a').length)).toBe(0);
    expect(await hSep.evaluate((el) => el.querySelectorAll('button, [tabindex], a').length)).toBe(0);

    // Resize vertical handle with single-pointer button and reset
    const vBefore = Number(await vSep.getAttribute('aria-valuenow'));
    await vSep.focus();
    const moveRight = page.getByRole('button', { name: 'Resize data and request panels: move right' });
    await expect(moveRight).toBeVisible();
    await moveRight.click();
    expect(Number(await vSep.getAttribute('aria-valuenow'))).toBeGreaterThan(vBefore);

    const vReset = page.getByRole('button', { name: 'Resize data and request panels: reset size' });
    await vReset.click();
    expect(Number(await vSep.getAttribute('aria-valuenow'))).toBe(40);
  });
});
