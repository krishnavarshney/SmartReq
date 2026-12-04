import { test, expect, seed, newRequest, MOCK, openApp } from './fixtures';

test('GraphQL: fetch the schema, autocomplete fields and flag unknown ones', async ({ page, errors }) => {
  await seed(page);
  await openApp(page);
  await newRequest(page, `${MOCK}/graphql`);
  await page.getByRole('tab', { name: 'Body', exact: true }).click();
  await page.getByRole('radio', { name: 'GraphQL' }).click();
  // Picking a GraphQL body on a GET request switches it to POST.
  await expect(page.getByRole('combobox', { name: 'Method or protocol' })).toHaveText('POST');

  await page.getByRole('button', { name: 'Fetch schema' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Schema:' })).toContainText('2 queries, 1 mutations');

  const editor = page.getByRole('combobox', { name: 'GraphQL query' });
  await editor.click();
  await page.keyboard.type('{ us');
  const list = page.getByRole('listbox', { name: 'Suggestions' });
  await expect(list.getByRole('option')).toHaveText([/^f\s*user/, /^f\s*users/]);
  await expect(page.getByText('Look up one user')).toBeVisible();
  await page.keyboard.press('Enter');
  await page.keyboard.type('(id: 1) { nme }');
  await page.keyboard.press('Escape');
  await expect(editor).toHaveValue('{ user(id: 1) { nme }');
  await expect(page.getByRole('alert')).toContainText('Syntax Error');
  await page.keyboard.type(' }');
  await expect(page.getByRole('alert')).toContainText('Cannot query field "nme" on type "User". Did you mean "name"?');

  await editor.fill('{ user(id: 1) { name posts(first: 1) { title } } }');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await expect(page.getByText('"Leanne Graham"')).toBeVisible();
  expect(errors).toEqual([]);
});
