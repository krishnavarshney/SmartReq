import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, extname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { Page } from '@playwright/test';
import { workspaceToFiles } from '../src/storage/fileFormat';
import type { Workspace } from '../src/types';
import { test, expect, seed, openApp, request } from './fixtures';

const XSS = '<script>window.pwned=1</script><img src=x onerror="window.pwned=2"><a href="javascript:window.pwned=3">go</a> [link](javascript:window.pwned=4) </title></style></main><svg onload=window.pwned=5>';
const kv = (key: string, value: string) => ({ id: key, key, value, enabled: true }) as never;

/** Something hostile in every text a spec or a workspace can bring in. */
const spec = {
  openapi: '3.0.3',
  info: { title: XSS, version: '1.2.0', description: `Orders and customers.\n\n${XSS}\n\n![track](https://tracker.example/pixel.png)` },
  paths: {
    '/orders/{id}': {
      get: {
        summary: 'Get',
        description: `One order.\n\n## Rules\n\n${XSS}\n\n\`\`\`json\n{"a": "</code></pre><script>window.pwned=6</script>"}\n\`\`\``,
        parameters: [{ name: 'id', in: 'path', required: true, description: XSS, schema: { type: 'string', enum: undefined } }, { name: 'expand', in: 'query', description: 'What to include.', schema: { type: 'string', enum: ['lines', '"><script>window.pwned=7</script>'] } }],
        responses: {
          200: { description: XSS, content: { 'application/json': { schema: { type: 'object', required: ['id'], properties: { id: { type: 'string', description: 'Order number.' }, status: { type: 'string', enum: ['paid', 'sent'] }, customer: { type: 'object', properties: { email: { type: 'string' }, '</span><script>window.pwned=8</script>': { type: 'integer' }, a_field_with_a_very_long_name_that_has_no_place_to_break_anywhere: { type: 'string', maxLength: 10 } } } } } } } },
          404: { description: 'No order has this ID', content: { 'application/json': { schema: { type: 'object', properties: { message: { type: 'string' } } } } } },
        },
      },
    },
    '/orders': { post: { summary: 'Create', deprecated: true, requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['sku'], properties: { sku: { type: 'string' }, quantity: { type: 'integer', default: 1 } } } } } }, responses: { 201: { description: 'Created' } } } },
  },
};

const workspace = (base: string): Workspace =>
  ({
    id: 'w',
    name: 'Shop',
    globals: [],
    activeEnvironmentId: null,
    flows: [],
    environments: [{ id: 'e', name: 'Live', variables: [kv('baseUrl', base), kv('token', 'never-published-1')] }],
    collections: [
      {
        id: 'c',
        type: 'collection',
        name: 'Shop API',
        openapi: { spec },
        auth: { type: 'bearer', token: '{{token}}' },
        children: [
          { id: 'f', type: 'folder', name: `Orders ${XSS}`, description: XSS, children: [
            { id: 'r1', type: 'request', name: 'Get an order', request: { ...request('{{baseUrl}}/orders/{{id}}'), auth: { type: 'inherit' } }, responses: [] },
            { id: 'r2', type: 'request', name: `Create ${XSS}`, request: { ...request('{{baseUrl}}/orders', 'POST'), auth: { type: 'inherit' }, body: { type: 'json', jsonBody: '{"sku":"private-sku"}' } }, responses: [] },
          ] },
          { id: 'r3', type: 'request', name: 'Closed', request: { ...request('{{baseUrl}}/closed'), headers: [kv('X-<b>', '"><img src=x onerror=window.pwned=9>')] }, responses: [] },
        ],
      },
    ],
  }) as unknown as Workspace;

test.describe('the published site', () => {
  // One worker, so the site is built once.
  test.describe.configure({ mode: 'default' });

  let dir = '';
  let host: Server;
  let api: Server;
  let site = '';
  let apiUrl = '';
  const calls: { method?: string; url?: string; headers: IncomingMessage['headers']; body: string }[] = [];
  const listen = (s: Server) => new Promise<number>((done) => s.listen(0, '127.0.0.1', () => done((s.address() as AddressInfo).port)));

  test.beforeAll(async () => {
    api = createServer((req, res) => {
      let body = '';
      req.on('data', (d) => (body += d));
      req.on('end', () => {
        calls.push({ method: req.method, url: req.url, headers: req.headers, body });
        // Everything but /v1/closed allows other origins.
        if (!req.url!.includes('closed')) res.setHeader('Access-Control-Allow-Origin', '*').setHeader('Access-Control-Allow-Headers', '*, authorization').setHeader('Access-Control-Allow-Methods', '*');
        if (req.method === 'OPTIONS') return res.writeHead(204).end();
        res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ id: '7', note: '<img src=x onerror=window.pwned=10>' }));
      });
    });
    apiUrl = `http://127.0.0.1:${await listen(api)}/v1`;

    dir = mkdtempSync(join(tmpdir(), 'smartreq-docs-e2e-'));
    for (const [path, content] of Object.entries(workspaceToFiles(workspace(apiUrl)))) {
      mkdirSync(dirname(join(dir, 'ws', path)), { recursive: true });
      writeFileSync(join(dir, 'ws', path), content);
    }
    execFileSync('node', ['scripts/build-cli.mjs'], { stdio: 'pipe' });
    writeFileSync(join(dir, 'run.json'), JSON.stringify({ command: 'run', startedAt: '2026-12-26T09:00:00Z', results: [{ suite: 'Shop API', name: `Orders ${XSS} / Get an order`, method: 'GET', url: `${apiUrl}/orders/1`, status: 200, outcome: 'passed', tests: [] }] }));
    execFileSync('node', ['cli/dist/smartreq.mjs', 'docs', join(dir, 'ws'), '-o', join(dir, 'site'), '-e', 'Live', '--try-it', '--results', join(dir, 'run.json')], { stdio: 'pipe' });

    const types: Record<string, string> = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.woff2': 'font/woff2' };
    // Below a path, as on GitHub Pages.
    host = createServer((req, res) => {
      const path = decodeURIComponent(new URL(req.url!, 'http://x').pathname).replace(/^\/team\/docs\//, '').replace(/(^|\/)$/, '$1index.html');
      try {
        const file = readFileSync(join(dir, 'site', path));
        res.writeHead(200, { 'Content-Type': types[extname(path)] ?? 'text/plain' }).end(file);
      } catch {
        res.writeHead(404).end();
      }
    });
    site = `http://127.0.0.1:${await listen(host)}/team/docs/`;
  });
  test.afterAll(() => {
    host?.close();
    api?.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });

  const pages = async (page: Page) => {
    await page.goto(site);
    return page.$$eval('.menu a, .index a', (links) => [...new Set(links.map((a) => (a as HTMLAnchorElement).href.split('#')[0]))]);
  };
  const orderPage = async (page: Page) => {
    await page.goto(site);
    await page.locator('.index').getByRole('link', { name: /Get an order/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Get an order' })).toBeVisible();
  };

  test('hostile text from a spec or workspace never runs, and nothing loads from elsewhere', async ({ page }) => {
    const outside: string[] = [];
    page.on('request', (r) => !r.url().startsWith(site) && !r.url().startsWith('data:') && outside.push(r.url()));
    for (const url of await pages(page)) {
      await page.goto(url);
      await page.waitForTimeout(100);
      expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned), url).toBeUndefined();
      expect(await page.locator('[onerror], [onload], a[href^="javascript:" i], main script, img[src="x"]').count(), url).toBe(0);
      await expect(page.locator('footer, .index').first()).toBeVisible();
    }
    // Search and highlighting build their rows from the same text.
    await page.keyboard.press('/');
    await page.getByRole('combobox', { name: /Search/ }).fill('script');
    await expect(page.getByRole('option').first()).toBeVisible();
    expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
    expect(outside).toEqual([]);
  });

  test('reads without JavaScript, from the web and from a disk', async ({ browser }) => {
    const context = await browser.newContext({ javaScriptEnabled: false });
    const page = await context.newPage();
    await orderPage(page);
    await expect(page.getByText('Checked 26 Dec 2026')).toBeVisible();
    await expect(page.getByLabel('curl sample', { exact: true })).toContainText('curl');
    // Tabs are radio buttons.
    await page.getByRole('radio', { name: 'Python' }).check({ force: true });
    await expect(page.getByLabel('Python sample', { exact: true })).toBeVisible();
    await expect(page.getByLabel('curl sample', { exact: true })).toBeHidden();
    await page.getByRole('radio', { name: '404' }).check({ force: true });
    await expect(page.getByLabel('Example 404 response')).toBeVisible();
    // Controls that need scripts aren't there.
    await expect(page.getByRole('button', { name: /Search|Copy|Try it|Switch/ })).toHaveCount(0);

    await page.goto(pathToFileURL(join(dir, 'site', 'index.html')).href);
    await page.locator('.index').getByRole('link', { name: /Closed/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Closed' })).toBeVisible();
    expect(await page.locator('body').evaluate((b) => getComputedStyle(b).fontFamily)).toContain('IBM Plex Sans');
    await context.close();
  });

  test('works from a disk with JavaScript', async ({ page }) => {
    await page.goto(pathToFileURL(join(dir, 'site', 'index.html')).href);
    await page.keyboard.press('/');
    // A field name finds the request that has it.
    await page.getByRole('combobox', { name: /Search/ }).fill('quantity');
    await expect(page.getByRole('option')).toHaveCount(1);
    await expect(page.getByRole('option')).toContainText('field quantity');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Create');
  });

  for (const scheme of ['light', 'dark'] as const) {
    test(`is accessible in ${scheme}`, async ({ page }) => {
      await page.emulateMedia({ colorScheme: scheme });
      for (const url of await pages(page)) {
        await page.goto(url);
        // Open everything, so hidden text is checked too.
        await page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)));
        const problems = await page.evaluate(checkPage);
        expect(problems, url).toEqual([]);
      }
    });
  }

  test('fits a 360px phone, with a menu that opens and closes', async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 740 });
    for (const url of await pages(page)) {
      await page.goto(url);
      await page.evaluate(() => document.querySelectorAll('details').forEach((d) => (d.open = true)));
      const wide = await page.evaluate(() => [...document.querySelectorAll('main *')].filter((e) => e.getBoundingClientRect().right > 361 && !e.closest('pre, .scroll, .sr, fieldset')).map((e) => e.outerHTML.slice(0, 120)));
      expect(wide, url).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth), url).toBeLessThanOrEqual(360);
    }
    await page.goto(site);
    await expect(page.getByRole('navigation', { name: 'Pages' })).toBeHidden();
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.getByRole('navigation', { name: 'Pages' }).getByRole('link', { name: /Closed/ }).click();
    await expect(page.getByRole('heading', { level: 1, name: 'Closed' })).toBeVisible();
    await expect(page.getByRole('navigation', { name: 'Pages' })).toBeHidden();
  });

  test('Try it sends to the published address and forgets the key', async ({ page }) => {
    await orderPage(page);
    await page.getByRole('button', { name: 'Try it' }).click();
    const form = page.getByRole('region', { name: 'Try it' });
    await form.getByLabel('Bearer token').fill('my-key-123');
    await form.getByLabel(/^id/).fill('a/b?c');
    await form.getByLabel(/^expand/).selectOption('lines');
    calls.length = 0;
    await form.getByRole('button', { name: 'Send' }).click();
    await expect(form.getByLabel('Response body')).toContainText('"id": "7"');
    const sent = calls.find((c) => c.method === 'GET')!;
    expect(sent).toMatchObject({ url: '/v1/orders/a%2Fb%3Fc?expand=lines', headers: { authorization: 'Bearer my-key-123' } });
    expect(sent.headers.referer).toBeUndefined();
    // The answer is shown as text.
    expect(await page.evaluate(() => (window as unknown as { pwned?: number }).pwned)).toBeUndefined();
    expect(await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }, document.cookie]))).not.toContain('my-key');

    // ".." would leave the published path.
    await form.getByLabel(/^id/).fill('..');
    calls.length = 0;
    await form.getByRole('button', { name: 'Send' }).click();
    await expect(form.getByText('Check id')).toBeVisible();
    expect(calls).toEqual([]);

    await page.reload();
    await page.getByRole('button', { name: 'Try it' }).click();
    await expect(form.getByLabel('Bearer token')).toHaveValue('');
    // Even a script in the page couldn't send it elsewhere.
    expect(await page.evaluate((u) => fetch(u).then(() => 'sent', () => 'blocked'), new URL(apiUrl).origin.replace('127.0.0.1', 'localhost'))).toBe('blocked');
  });

  test('Try it explains a call the browser blocks', async ({ page }) => {
    await page.goto(site);
    await page.locator('.index').getByRole('link', { name: /Closed/ }).click();
    await page.getByRole('button', { name: 'Try it' }).click();
    const form = page.getByRole('region', { name: 'Try it' });
    // This header's name can't be sent at all, and the form says which one it is.
    await form.getByRole('button', { name: 'Send' }).click();
    await expect(form.getByText('Check X-<b>')).toBeVisible();
    await form.getByLabel(/^X-/).fill('');
    await form.getByRole('button', { name: 'Send' }).click();
    await expect(page.getByText(/does not allow calls from .*\(CORS\)/)).toBeVisible();
  });
});

/** Runs in the page. Names, headings, landmarks, ids and text contrast. */
function checkPage(): string[] {
  const out: string[] = [];
  const say = (e: Element) => `${e.tagName.toLowerCase()}.${e.className && typeof e.className === 'string' ? e.className : ''} "${(e.textContent ?? '').trim().slice(0, 30)}"`;
  const shown = (e: Element) => e.checkVisibility({ visibilityProperty: true, opacityProperty: true });
  const name = (e: Element) =>
    e.getAttribute('aria-label') ||
    (e.getAttribute('aria-labelledby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent ?? '').join('') ||
    [...((e as HTMLInputElement).labels ?? [])].map((l) => l.textContent).join('') ||
    e.textContent?.trim();
  if (!document.documentElement.lang) out.push('no lang');
  if (!document.title) out.push('no title');
  for (const [sel, n] of [['main', 1], ['h1', 1], ['header.bar', 1]] as const) if (document.querySelectorAll(sel).length !== n) out.push(`${sel}: ${document.querySelectorAll(sel).length}`);
  document.querySelectorAll('a[href], button, input, select, textarea, summary, nav, aside, [role="region"], pre[tabindex]').forEach((e) => {
    if (shown(e) && !name(e)) out.push(`no name: ${say(e)}`);
  });
  document.querySelectorAll('img').forEach((i) => !i.hasAttribute('alt') && out.push('img without alt'));
  let last = 0;
  document.querySelectorAll('h1,h2,h3,h4,h5,h6').forEach((h) => {
    const level = Number(h.tagName[1]);
    if (level > last + 1) out.push(`heading jumps from ${last} to ${level}: ${say(h)}`);
    last = level;
  });
  const ids = [...document.querySelectorAll('[id]')].map((e) => e.id);
  ids.forEach((id, i) => ids.indexOf(id) !== i && out.push(`id twice: ${id}`));

  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!;
  const over = (colors: string[]) => {
    canvas.clearRect(0, 0, 1, 1);
    for (const c of colors) {
      canvas.fillStyle = c;
      canvas.fillRect(0, 0, 1, 1);
    }
    return [...canvas.getImageData(0, 0, 1, 1).data].slice(0, 3);
  };
  const lum = (rgb: number[]) => {
    const [r, g, b] = rgb.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const seen = new Set<string>();
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const e = walker.currentNode.parentElement!;
    if (!walker.currentNode.textContent!.trim() || !shown(e) || e.closest('.sr, .skip, script')) continue;
    const backs: string[] = [];
    for (let p: Element | null = e; p; p = p.parentElement) backs.unshift(getComputedStyle(p).backgroundColor);
    const style = getComputedStyle(e);
    const [a, b] = [lum(over([...backs, style.color])), lum(over(backs))];
    const ratio = (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
    const size = parseFloat(style.fontSize);
    const need = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5;
    const key = `${say(e)} ${ratio.toFixed(2)}`;
    if (ratio < need && !seen.has(key)) out.push(`contrast ${key}`);
    seen.add(key);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* In the app                                                          */
/* ------------------------------------------------------------------ */

const appWorkspace = {
  id: 'ws',
  name: 'Team',
  globals: [],
  activeEnvironmentId: null,
  flows: [],
  environments: [{ id: 'e1', name: 'Production', variables: [{ id: 1, key: 'baseUrl', value: 'https://api.shop.example/v1', enabled: true }, { id: 2, key: 'token', value: 'tok-secret-99', enabled: true }] }],
  collections: [
    {
      id: 'c1',
      type: 'collection',
      name: 'Shop API',
      description: 'Orders and customers.',
      children: [
        { id: 'r1', type: 'request', name: 'List orders', description: 'Old words here.', request: { ...request('{{baseUrl}}/orders'), queryParams: [{ id: 3, key: 'limit', value: '20', enabled: true }], auth: { type: 'bearer', token: '{{token}}' } }, responses: [] },
        { id: 'r2', type: 'request', name: 'Internal report', request: request('{{baseUrl}}/report'), responses: [] },
      ],
    },
  ],
};

/** The native folder picker can't be driven, so it hands out a private browser folder with the same API. */
const fakeFolder = (page: Page) =>
  page.addInitScript(() => {
    (window as unknown as { showDirectoryPicker: () => Promise<FileSystemDirectoryHandle> }).showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('site', { create: true });
  });
const folderFiles = (page: Page) =>
  page.evaluate(async () => {
    const out: string[] = [];
    const walk = async (dir: FileSystemDirectoryHandle, prefix: string) => {
      // @ts-expect-error values() is not in the DOM lib yet
      for await (const e of dir.values()) {
        if (e.kind === 'directory') await walk(e, `${prefix}${e.name}/`);
        else out.push(prefix + e.name);
      }
    };
    await walk(await (await navigator.storage.getDirectory()).getDirectoryHandle('site', { create: true }), '');
    return out;
  });

const openPublish = async (page: Page) => {
  await page.getByRole('treeitem', { name: /Shop API/ }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Publish docs…' }).click();
  const dialog = page.getByRole('dialog', { name: /Publish docs/ });
  await expect(dialog.getByRole('heading', { name: 'What goes public' })).toBeVisible();
  await expect(dialog.getByTitle('Preview of the docs')).toBeVisible();
  return dialog;
};

test('publishing shows what goes public, previews it, and saves only over its own files', async ({ page, errors }) => {
  await seed(page, { storage: { apiWorkspace_v2: appWorkspace } });
  await fakeFolder(page);
  await openApp(page);
  let dialog = await openPublish(page);
  await expect(dialog.getByText('2 requests, with')).toBeVisible();
  await expect(dialog.getByText('{{baseUrl}}', { exact: true })).toBeVisible();
  await expect(dialog.getByText('limit: 20')).toBeVisible();

  await dialog.getByRole('combobox', { name: 'Address from' }).click();
  await page.getByRole('option', { name: 'Production' }).click();
  await expect(dialog.getByText('https://api.shop.example/v1', { exact: true })).toBeVisible();
  await expect(dialog.getByText("npx smartreq docs ./api 'Shop API' -o site -e Production")).toBeVisible();

  // The preview follows links between pages.
  const frame = dialog.frameLocator('iframe');
  await expect(frame.getByRole('heading', { level: 1, name: 'Shop API' })).toBeVisible();
  await frame.locator('.index').getByRole('link', { name: /List orders/ }).click();
  await expect(frame.getByRole('heading', { level: 1, name: 'List orders' })).toBeVisible();
  await expect(frame.getByLabel('curl sample', { exact: true })).toContainText('YOUR_TOKEN');

  await dialog.getByRole('button', { name: 'Save to a folder…' }).click();
  await expect(dialog).toBeHidden();
  const first = await folderFiles(page);
  expect(first).toEqual(expect.arrayContaining(['index.html', 'shop-api/list-orders/index.html', 'shop-api/internal-report/index.html', '.smartreq-docs.json', 'assets/site.css']));
  const text = await page.evaluate(async () => (await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('site')).getFileHandle('docs.json')).getFile()).text());
  expect(text).not.toContain('tok-secret-99');

  // Left out from beside its description: gone from the folder next time.
  await page.getByRole('treeitem', { name: /Internal report/ }).click();
  await page.getByRole('tab', { name: /Docs/ }).click();
  await page.getByRole('switch', { name: 'Publish in docs' }).click();
  await expect(page.getByRole('switch', { name: 'Publish in docs' })).not.toBeChecked();
  dialog = await openPublish(page);
  await expect(dialog.getByText('Shop API / Internal report')).toBeVisible();
  await dialog.getByRole('button', { name: 'Save to a folder…' }).click();
  await expect(dialog).toBeHidden();
  expect((await folderFiles(page)).filter((f) => f.includes('internal-report'))).toEqual([]);

  // A folder with something else in it is refused, and left alone.
  await page.evaluate(async () => {
    const root = await navigator.storage.getDirectory();
    await root.removeEntry('site', { recursive: true });
    const file = await (await root.getDirectoryHandle('site', { create: true })).getFileHandle('thesis.txt', { create: true });
    const w = await file.createWritable();
    await w.write('x');
    await w.close();
  });
  dialog = await openPublish(page);
  await dialog.getByRole('button', { name: 'Save to a folder…' }).click();
  await expect(dialog.getByRole('alert')).toContainText("SmartReq didn't make");
  expect(await folderFiles(page)).toEqual(['thesis.txt']);
});

test('an AI draft is shown as changes, and saved only when accepted', async ({ page, errors }) => {
  await seed(page, { storage: { apiWorkspace_v2: appWorkspace } });
  await page.addInitScript(() => {
    localStorage.setItem('smartreq_ai_provider', 'openrouter');
    localStorage.setItem('smartreq_openrouter_api_key', 'test-key');
    localStorage.setItem('smartreq_ai_model_openrouter', 'test/model');
  });
  let sent = '';
  let finish = 'length';
  await page.route('https://openrouter.ai/**', (route) => {
    if (!route.request().url().endsWith('/chat/completions')) return route.fulfill({ json: { data: [] } });
    sent = route.request().postData() ?? '';
    return route.fulfill({ contentType: 'text/event-stream', body: `data: ${JSON.stringify({ choices: [{ delta: { content: 'Returns orders, newest first.' }, finish_reason: finish }] })}\n\n` });
  });
  await openApp(page);
  await page.getByRole('treeitem', { name: /List orders/ }).click();
  await page.getByRole('tab', { name: /Docs/ }).click();
  const field = page.getByRole('textbox', { name: 'Description' });
  await page.getByRole('button', { name: 'Draft with AI' }).click();
  const dialog = page.getByRole('dialog');
  // Cut short: never offered as finished.
  await expect(dialog.getByText('The model stopped before it finished')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Use it anyway' })).toBeVisible();
  finish = 'stop';
  await dialog.getByRole('button', { name: 'Draft again' }).click();
  await expect(dialog.getByRole('button', { name: 'Use this' })).toBeVisible();
  await expect(dialog.locator('del').first()).toContainText('Old');
  await expect(dialog.locator('ins').first()).toBeVisible();
  expect(sent).toContain('GET /orders');
  expect(sent).not.toMatch(/tok-secret-99|api\.shop\.example|\b20\b|Old words/);

  await dialog.getByRole('button', { name: 'Keep the current one' }).click();
  await expect(field).toHaveValue('Old words here.');
  await page.getByRole('button', { name: 'Draft with AI' }).click();
  await dialog.getByRole('button', { name: 'Use this' }).click();
  await expect(field).toHaveValue('Returns orders, newest first.');
});

test('drafting without an AI key points to the settings', async ({ page, errors }) => {
  await seed(page, { storage: { apiWorkspace_v2: appWorkspace } });
  await openApp(page);
  await page.getByRole('treeitem', { name: /List orders/ }).click();
  await page.getByRole('tab', { name: /Docs/ }).click();
  await page.getByRole('button', { name: 'Draft with AI' }).click();
  await expect(page.getByRole('dialog').getByText('Set up AI')).toBeVisible();
  await page.getByRole('button', { name: 'Open settings', exact: true }).last().click();
  await expect(page.getByRole('dialog').getByRole('tab', { name: 'AI', selected: true })).toBeVisible();
});
