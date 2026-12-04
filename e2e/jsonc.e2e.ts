import { test, expect, seed, request, openApp, MOCK } from './fixtures';

const body = '{\n  "name": "Ada",\n  "site": "https://ada.dev",\n  "role": "admin"\n}';
const workspace = {
  id: 'ws',
  name: 'JSONC',
  globals: [],
  environments: [],
  activeEnvironmentId: null,
  flows: [],
  collections: [
    {
      id: 'c',
      type: 'collection',
      name: 'API',
      children: [{ id: 'r', type: 'request', name: 'Create', request: { ...request(`${MOCK}/echo`, 'POST'), body: { type: 'json', jsonBody: body } }, responses: [] }],
    },
  ],
};

test('JSON bodies take // comments: toggled with Ctrl+/, kept by Beautify, removed before sending', async ({ page, errors }) => {
  await seed(page, { storage: { apiWorkspace_v2: workspace } });
  await openApp(page);
  await page.getByRole('treeitem', { name: /Create/ }).click();
  await page.getByRole('tab', { name: 'Body', exact: true }).click();
  const editor = page.getByRole('textbox', { name: 'JSON body' });

  // Comment out the last property with the keyboard: the comma it leaves behind is fine.
  await editor.click();
  const text = await editor.inputValue();
  const caret = text.indexOf('"role"') + 2;
  await editor.evaluate((el: HTMLTextAreaElement, at) => el.setSelectionRange(at, at), caret);
  await page.keyboard.press('Control+/');
  await expect(editor).toHaveValue('{\n  "name": "Ada",\n  "site": "https://ada.dev",\n  // "role": "admin"\n}');
  await expect(page.getByText('1 commented line not sent')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveCount(0);

  // Beautify keeps the comment where it is.
  await page.getByRole('button', { name: 'Beautify' }).click();
  await expect(editor).toHaveValue('{\n  "name": "Ada",\n  "site": "https://ada.dev",\n  // "role": "admin"\n}');

  const sent = page.waitForRequest((r) => r.url().endsWith('/echo') && r.method() === 'POST');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  expect((await sent).postData()).toBe('{\n  "name": "Ada",\n  "site": "https://ada.dev"\n}');

  // Toggling again brings the property back.
  await editor.focus();
  await editor.evaluate((el: HTMLTextAreaElement, at) => el.setSelectionRange(at, at), caret + 3);
  await page.keyboard.press('Control+/');
  await expect(editor).toHaveValue('{\n  "name": "Ada",\n  "site": "https://ada.dev",\n  "role": "admin"\n}');
  await expect(page.getByText(/commented line/)).toHaveCount(0);
  void errors;
});
