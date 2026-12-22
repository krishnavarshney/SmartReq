// Regenerates the README screenshots in docs/images/.
//
//   npm run build && npx vite preview --port 4173   (in another terminal)
//   npm run build:cli
//   node scripts/readme-screenshots.mjs [--app http://localhost:4173] [--only name,name]
//
// It starts a small "Store API" on 127.0.0.1:4012 and a SmartReq agent on 9119, seeds a
// demo workspace into a fresh browser profile, and drives the real app. Nothing is mocked
// inside the app: every response in the images came over the network.
import http from 'node:http';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chromium } from '@playwright/test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'docs/images');
const arg = (name, fallback) => {
  const i = process.argv.indexOf(`--${name}`);
  return i > -1 ? process.argv[i + 1] : fallback;
};
const APP = arg('app', 'http://localhost:4173');
const ONLY = arg('only', '')
  .split(',')
  .filter(Boolean);
const API_PORT = 4012;
const API = `http://localhost:${API_PORT}`;
const AGENT_TOKEN = 'readme-screenshots-token-0123456789abcdef';

/* ------------------------------------------------------------------ */
/* Demo API                                                            */
/* ------------------------------------------------------------------ */

const customers = ['Ada Lovelace', 'Grace Hopper', 'Alan Turing', 'Katherine Johnson', 'Linus Torvalds', 'Margaret Hamilton', 'Dennis Ritchie', 'Barbara Liskov', 'Ken Thompson', 'Frances Allen', 'Edsger Dijkstra', 'Radia Perlman'];
const statuses = ['paid', 'paid', 'shipped', 'paid', 'pending', 'shipped', 'refunded', 'paid', 'shipped', 'pending', 'paid', 'shipped'];
const orders = customers.map((customer, i) => ({
  id: 1040 + i,
  customer,
  status: statuses[i],
  items: ((i * 7) % 5) + 1,
  total: Math.round((((i * 37) % 180) + 24) * 100 + ((i * 13) % 100)) / 100,
  currency: 'USD',
  createdAt: new Date(Date.UTC(2026, 10, 20 + (i % 9), 9 + i, 15)).toISOString(),
}));

const startApi = () =>
  new Promise((resolve) => {
    // Deterministic latency so the Timeline history has some shape.
    let n = 0;
    const server = http.createServer((req, res) => {
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.setHeader('Access-Control-Allow-Headers', '*');
      res.setHeader('Access-Control-Allow-Methods', '*');
      res.setHeader('Access-Control-Expose-Headers', '*');
      res.setHeader('Timing-Allow-Origin', '*');
      if (req.method === 'OPTIONS') {
        res.writeHead(204);
        return res.end();
      }
      const url = new URL(req.url, 'http://x');
      const delay = [42, 61, 38, 74, 55, 47, 88, 51][n++ % 8];
      setTimeout(() => {
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Request-Id', (n * 2654435761).toString(16).slice(0, 8));
        const one = url.pathname.match(/^\/v1\/orders\/(\d+)$/);
        if (url.pathname === '/v1/orders' && req.method === 'GET') return res.end(JSON.stringify({ data: orders, page: 1, pageSize: 12, total: 12 }));
        if (url.pathname === '/v1/orders' && req.method === 'POST') {
          res.statusCode = 201;
          return res.end(JSON.stringify({ ...orders[0], id: 1052, status: 'pending' }));
        }
        if (one) {
          const o = orders.find((x) => x.id === Number(one[1]));
          if (!o) {
            res.statusCode = 404;
            return res.end(JSON.stringify({ error: 'Order not found', id: Number(one[1]) }));
          }
          return res.end(JSON.stringify(o));
        }
        if (url.pathname === '/v1/auth/token') return res.end(JSON.stringify({ access_token: 'eyJhbGciOiJIUzI1NiJ9.demo.sig', expires_in: 3600 }));
        if (url.pathname === '/v1/me') return res.end(JSON.stringify({ id: 7, name: 'Ada Lovelace', email: 'ada@example.com', plan: 'team' }));
        res.statusCode = 404;
        res.end(JSON.stringify({ error: 'Not found' }));
      }, delay);
    });
    server.listen(API_PORT, '127.0.0.1', () => resolve(server));
  });

const startAgent = () =>
  new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(root, 'cli/dist/smartreq.mjs'), 'agent', '--allow-origin', new URL(APP).origin], {
      env: { ...process.env, SMARTREQ_AGENT_TOKEN: AGENT_TOKEN },
      stdio: ['ignore', 'pipe', 'inherit'],
    });
    child.stdout.on('data', (d) => d.toString().includes('listening') && resolve(child));
    child.on('error', reject);
    child.on('exit', (code) => reject(new Error(`agent exited with ${code}; run npm run build:cli first`)));
  });

/* ------------------------------------------------------------------ */
/* Demo workspace                                                      */
/* ------------------------------------------------------------------ */

let kvId = 1;
const kv = (key, value) => ({ id: kvId++, key, value, enabled: true });
const req = (method, url, extra = {}) => ({
  method,
  url,
  queryParams: [],
  headers: [kv('Accept', 'application/json')],
  auth: { type: 'inherit' },
  body: { type: 'none' },
  settings: { followRedirects: true },
  ...extra,
});
const item = (id, name, request) => ({ id, type: 'request', name, request, responses: [] });

const createOrderBody = `{
  "customer": "Ada Lovelace",
  "items": [
    { "sku": "KB-01", "qty": 1 },
    // { "sku": "MS-02", "qty": 2 },
  ],
  "currency": "USD",
  // "coupon": "WELCOME10",
  "notes": "Leave at the front desk"
}`;

const workspace = {
  id: 'ws-demo',
  name: 'Demo',
  globals: [],
  environments: [
    { id: 'env-local', name: 'Local', variables: [kv('baseUrl', API), kv('orderId', '1043')] },
    { id: 'env-prod', name: 'Production', protected: true, variables: [kv('baseUrl', 'https://api.store.example'), kv('orderId', '1043')] },
  ],
  activeEnvironmentId: 'env-local',
  flows: [
    {
      id: 'flow-checkout',
      name: 'Checkout journey',
      stopOnFailure: true,
      nodes: [
        { id: 's1', requestId: 'r-token', name: 'Get token', extractions: [{ id: 'x1', name: 'token', source: 'BODY_JSON', path: 'access_token' }] },
        { id: 's2', requestId: 'r-me', name: 'Current user', extractions: [] },
        { id: 's3', requestId: 'r-list', name: 'List orders', extractions: [{ id: 'x2', name: 'orderId', source: 'BODY_JSON', path: 'data[3].id' }] },
        { id: 's4', requestId: 'r-get', name: 'Get order', extractions: [] },
      ],
    },
  ],
  collections: [
    {
      id: 'c-store',
      type: 'collection',
      name: 'Store API',
      auth: { type: 'bearer', token: '{{token}}' },
      children: [
        {
          id: 'f-auth',
          type: 'folder',
          name: 'Auth',
          children: [
            item('r-token', 'Get token', req('POST', '{{baseUrl}}/v1/auth/token', { auth: { type: 'none' } })),
            item('r-me', 'Current user', req('GET', '{{baseUrl}}/v1/me')),
          ],
        },
        item('r-list', 'List orders', req('GET', '{{baseUrl}}/v1/orders')),
        item('r-get', 'Get order', req('GET', '{{baseUrl}}/v1/orders/{{orderId}}')),
        item('r-create', 'Create order', req('POST', '{{baseUrl}}/v1/orders', { body: { type: 'json', jsonBody: createOrderBody } })),
        item('r-refund', 'Refund order', req('POST', '{{baseUrl}}/v1/orders/{{orderId}}/refund')),
      ],
    },
  ],
};

/* ------------------------------------------------------------------ */
/* Browser helpers                                                     */
/* ------------------------------------------------------------------ */

const DESKTOP = { viewport: { width: 1600, height: 956 }, deviceScaleFactor: 1 };

const seed = (page, { onboarded = true, storage = {} } = {}) =>
  page.addInitScript(
    ([onboarded, storage]) => {
      if (sessionStorage.getItem('__seeded')) return;
      sessionStorage.setItem('__seeded', '1');
      localStorage.clear();
      localStorage.setItem('api-client-theme', 'dark');
      if (onboarded) localStorage.setItem('hasOnboarded_v1', 'true');
      for (const [k, v] of Object.entries(storage)) localStorage.setItem(k, JSON.stringify(v));
    },
    [onboarded, storage]
  );

const open = async (browser, { context: ctx = DESKTOP, ...seedOptions } = {}) => {
  // Blocking the service worker keeps its "ready to work offline" toast out of the shots.
  const context = await browser.newContext({ ...ctx, reducedMotion: 'reduce', serviceWorkers: 'block' });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(APP).origin });
  const page = await context.newPage();
  page.on('pageerror', (e) => console.warn(`  page error: ${e.message}`));
  await seed(page, { storage: { apiWorkspace_v2: workspace }, ...seedOptions });
  await page.goto(APP);
  await page.getByRole('banner').waitFor();
  return page;
};

const openRequest = async (page, name) => {
  await page.getByRole('treeitem', { name: new RegExp(name) }).first().click();
};

const send = async (page) => {
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText(/^\d{3} /).first().waitFor();
};

// Long enough for entrance transitions (select values blur in for ~150ms) to finish.
const settle = (page) => page.waitForTimeout(900);
const shot = async (page, name, options = {}) => {
  await settle(page);
  await page.screenshot({ path: path.join(out, `${name}.png`), ...options });
  console.log(`  ✓ ${name}.png`);
};

/* ------------------------------------------------------------------ */
/* Shots                                                               */
/* ------------------------------------------------------------------ */

const shots = {
  async request(browser) {
    const page = await open(browser);
    await openRequest(page, 'List orders');
    await send(page);
    await page.mouse.move(0, 0);
    await shot(page, 'request');
  },

  async 'value-actions'(browser) {
    const page = await open(browser);
    await openRequest(page, 'List orders');
    await send(page);
    const body = page.getByRole('region', { name: /^Response body/ });
    await body.getByText('"Grace Hopper"').first().click({ button: 'right' });
    await page.getByRole('menu', { name: 'Value actions' }).waitFor();
    await shot(page, 'value-actions');
  },

  async 'timeline-visualize'(browser) {
    const page = await open(browser);
    await openRequest(page, 'List orders');
    for (let i = 0; i < 8; i++) await send(page);
    const sections = page.getByRole('tablist', { name: 'Response sections' });
    await sections.getByRole('tab', { name: /^Timeline/ }).click();
    await shot(page, 'timeline');
    await sections.getByRole('tab', { name: /^Visualize/ }).click();
    await shot(page, 'visualize');
  },

  async 'jsonc-body'(browser) {
    const page = await open(browser);
    await openRequest(page, 'Create order');
    await page.getByRole('tab', { name: 'Body', exact: true }).click();
    await send(page);
    await shot(page, 'jsonc-body');
  },

  async protected(browser) {
    const page = await open(browser, { storage: { apiWorkspace_v2: { ...workspace, activeEnvironmentId: 'env-prod' } } });
    await openRequest(page, 'Refund order');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByRole('dialog', { name: /protected environment/ }).waitFor();
    await shot(page, 'protected');
  },

  async agent(browser) {
    const page = await open(browser);
    await page.getByRole('button', { name: 'Open settings' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('tab', { name: 'Agent' }).click();
    await dialog.getByLabel('Agent URL').fill('http://127.0.0.1:9119');
    await dialog.getByLabel('Pairing token').fill(AGENT_TOKEN);
    await dialog.getByRole('button', { name: 'Save', exact: true }).click();
    await dialog.getByRole('switch', { name: 'Send through the SmartReq agent' }).click();
    await dialog.getByRole('button', { name: 'Test connection' }).click();
    await dialog.getByRole('status').filter({ hasText: /Connected/ }).waitFor();
    await page.locator('[data-sonner-toast]').first().waitFor({ state: 'detached' }).catch(() => {});
    await shot(page, 'agent');
  },

  async bulk(browser) {
    const ids = [1040, 1041, 1042, 1043, 1099, 1044, 1045, 1046, 1047, 1100, 1048, 1049, 1050, 1051];
    const page = await open(browser, {
      storage: {
        apiWorkspace_v2: workspace,
        appMode_v1: 'bulk',
        bulkRequest_v1: req('GET', `${API}/v1/orders/{{orderId}}`, { auth: { type: 'none' } }),
        bulkData_v1: ids.map((orderId) => ({ orderId: String(orderId) })),
      },
    });
    await page.getByRole('button', { name: /^Run/ }).first().click();
    await page.getByText(/Finished/).first().waitFor({ timeout: 30_000 });
    await shot(page, 'bulk');
  },

  async flow(browser) {
    const page = await open(browser, { storage: { apiWorkspace_v2: workspace, appMode_v1: 'flow' } });
    await page.getByText('Checkout journey').first().click();
    await page.getByRole('button', { name: /^Run/ }).first().click();
    await page.getByText(/4\/4 passed/).first().waitFor({ timeout: 30_000 });
    await shot(page, 'flow');
  },

  async welcome(browser) {
    const page = await open(browser, { onboarded: false, storage: {} });
    await page.getByRole('heading', { name: 'Welcome to SmartReq' }).waitFor();
    await shot(page, 'welcome');
  },

  async mobile(browser) {
    const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
    const page = await open(browser, { context: phone });
    await page.getByRole('button', { name: /open sidebar|toggle sidebar|menu/i }).first().click();
    await openRequest(page, 'List orders');
    await page.getByRole('combobox', { name: 'Request URL' }).waitFor();
    await shot(page, 'mobile-request');
    await send(page);
    await shot(page, 'mobile-response');
  },
};

/* ------------------------------------------------------------------ */

const api = await startApi();
const agent = await startAgent();
const browser = await chromium.launch();
let failed = 0;
try {
  for (const [name, run] of Object.entries(shots)) {
    if (ONLY.length && !ONLY.includes(name)) continue;
    console.log(name);
    try {
      await run(browser);
    } catch (e) {
      failed++;
      console.error(`  ✗ ${name}: ${e.message.split('\n')[0]}`);
    }
  }
} finally {
  await browser.close();
  agent.kill();
  api.close();
}
process.exit(failed ? 1 : 0);
