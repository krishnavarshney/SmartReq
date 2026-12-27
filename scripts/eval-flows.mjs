// Score "Describe a flow" with a real model: 15 descriptions over two workspaces. A plan counts
// when it passes every check, does what was asked and then runs against a small local API.
//
//   SMARTREQ_EVAL_KEY=... node scripts/eval-flows.mjs --provider openrouter --model <id>
//   SMARTREQ_EVAL_KEY=... node scripts/eval-flows.mjs                 (Gemini, newest Flash model)
//   node scripts/eval-flows.mjs --self-test                           (no key, no model, no network)
//
// It costs money and answers vary, so it isn't part of CI. --self-test answers with the bare list
// of expected requests, which checks the scenarios and how far the automatic wiring gets alone.
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const args = process.argv.slice(2);
const option = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
const selfTest = args.includes('--self-test');
const provider = option('--provider') ?? 'gemini';
const key = process.env.SMARTREQ_EVAL_KEY ?? '';
const model = option('--model') ?? (provider === 'gemini' ? 'auto' : '');
if (!selfTest && (!key || !model || !['gemini', 'openrouter'].includes(provider))) {
  console.error('Set SMARTREQ_EVAL_KEY to an API key, and pass --provider gemini or openrouter. OpenRouter also needs --model.');
  process.exit(2);
}

/** `steps` must appear in this order; `cleanup` must be marked as such; `impossible` must be refused. */
const SCENARIOS = [
  { on: 'shop', say: 'Register a user, log in and fetch the profile', steps: ['register-user', 'log-in', 'get-user'] },
  { on: 'shop', say: 'Sign up, sign in, order the first product and check the order is confirmed', steps: ['register-user', 'log-in', 'list-products', 'place-order'] },
  { on: 'shop', say: 'Place an order for a new user, then cancel it and check that it says cancelled', steps: ['register-user', 'log-in', 'list-products', 'place-order', 'cancel-order'] },
  { on: 'shop', say: 'Create a user, change the email and read it back', steps: ['register-user', 'log-in', 'update-user', 'get-user'] },
  { on: 'shop', say: 'Create a user and make sure they are deleted at the end, whatever happens', steps: ['register-user', 'log-in'], cleanup: ['delete-user'] },
  { on: 'shop', say: 'New customer orders something, look the order up, then clean up the order and the customer', steps: ['register-user', 'log-in', 'list-products', 'place-order', 'get-order'], cleanup: ['delete-order', 'delete-user'] },
  { on: 'shop', say: 'login and list products', steps: ['log-in', 'list-products'], sparse: true },
  { on: 'shop', say: 'Refund an order by bank transfer', impossible: true },
  { on: 'tracker', say: 'Create a project and get it by id', steps: ['create-project', 'get-project'] },
  { on: 'tracker', say: 'Create a project, add a task to it and complete the task', steps: ['create-project', 'create-task', 'complete-task'] },
  { on: 'tracker', say: 'Rename a new project and check the new name', steps: ['create-project', 'rename-project'] },
  { on: 'tracker', say: 'Make a project with a task, comment on the task, then remove both again as cleanup', steps: ['create-project', 'create-task', 'add-comment'], cleanup: ['delete-task', 'delete-project'] },
  { on: 'tracker', say: 'Check that creating a task returns an id and that the task can be read back', steps: ['create-project', 'create-task', 'get-task'] },
  { on: 'tracker', say: 'smoke test for projects: create, list, get, delete', steps: ['create-project', 'list-projects', 'get-project', 'delete-project'] },
  { on: 'tracker', say: 'Export all projects to a spreadsheet', impossible: true },
];

/** Both APIs, in memory. Unknown ids are 404 and missing credentials 401, so wrong wiring fails. */
const startApi = async () => {
  const things = new Map();
  let next = 100;
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const send = (status, body) => res.writeHead(status, { 'content-type': 'application/json' }).end(body === undefined ? undefined : JSON.stringify(body));
      let body = {};
      try {
        body = raw ? JSON.parse(raw) : {};
      } catch {
        return send(400, { error: 'Body is not valid JSON' });
      }
      const path = req.url.split('?')[0];
      const at = `${req.method} ${path}`;
      const make = (kind, fields) => {
        const id = kind === 'order' ? `ord_${next++}` : kind === 'project' ? `prj-${next++}` : next++;
        const thing = { id, ...fields };
        things.set(`${kind}:${id}`, thing);
        return thing;
      };
      const item = (kind, id, answer) => {
        const thing = things.get(`${kind}:${id}`);
        return thing ? answer(thing) : send(404, { error: `No ${kind} ${id}` });
      };
      const read = (kind, wrap) => (id) =>
        item(kind, id, (t) => {
          if (req.method === 'DELETE') {
            things.delete(`${kind}:${id}`);
            return send(204);
          }
          if (req.method !== 'GET') Object.assign(t, body);
          send(200, wrap(t));
        });

      if (path.startsWith('/api/v1/')) {
        if (req.headers['x-api-key'] !== 'demo-api-key') return send(401, { error: 'Wrong API key' });
        const wrap = (data) => ({ data });
        if (at === 'POST /api/v1/projects') return send(201, wrap(make('project', { name: body.name })));
        if (at === 'GET /api/v1/projects') return send(200, { data: [...things].filter(([k]) => k.startsWith('project:')).map(([, t]) => t), next_page_token: null });
        let m;
        if ((m = /^\/api\/v1\/projects\/([^/]+)$/.exec(path))) return read('project', wrap)(m[1]);
        if ((m = /^POST \/api\/v1\/projects\/([^/]+)\/tasks$/.exec(at))) return item('project', m[1], (p) => send(201, wrap(make('task', { title: body.title, done: false, projectId: p.id }))));
        if ((m = /^\/api\/v1\/tasks\/([^/]+)$/.exec(path))) return read('task', wrap)(m[1]);
        if ((m = /^POST \/api\/v1\/tasks\/([^/]+)\/comments$/.exec(at))) return item('task', m[1], () => send(201, wrap(make('comment', { text: body.text }))));
        return send(404, { error: 'Not found' });
      }
      if (at === 'POST /users') return send(201, make('user', { email: body.email, createdAt: new Date(0).toISOString() }));
      if (at === 'POST /auth/login') {
        const user = [...things].find(([k, t]) => k.startsWith('user:') && t.email === body.email)?.[1];
        return user && body.password === 'correct-horse-battery' ? send(200, { access_token: 'eval-access-token', refresh_token: 'eval-refresh-token', expires_in: 3600, user }) : send(401, { error: 'Wrong email or password' });
      }
      if (req.headers.authorization !== 'Bearer eval-access-token') return send(401, { error: 'Sign in first' });
      if (at === 'GET /products') return send(200, { items: [{ id: 31, name: 'Desk lamp', price: 39.5 }], total: 1 });
      if (at === 'POST /orders') return item('user', body.userId, (u) => (body.productId === 31 ? send(201, make('order', { status: 'confirmed', total: 39.5, customer: { id: u.id } })) : send(422, { error: 'Unknown product' })));
      let m;
      if ((m = /^\/users\/([^/]+)$/.exec(path))) return read('user', (t) => t)(m[1]);
      if ((m = /^\/orders\/([^/]+)$/.exec(path))) return read('order', (t) => t)(m[1]);
      if ((m = /^POST \/orders\/([^/]+)\/cancel$/.exec(at))) return item('order', m[1], (o) => send(200, Object.assign(o, { status: 'cancelled' })));
      send(404, { error: 'Not found' });
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return { url: `http://127.0.0.1:${server.address().port}`, reset: () => things.clear(), close: () => new Promise((r) => server.close(r)) };
};

const inOrder = (wanted, got) => {
  let i = 0;
  for (const g of got) if (g === wanted[i]) i++;
  return i === wanted.length;
};

const temp = await mkdtemp(join(tmpdir(), 'smartreq-eval-'));
let api;
let failed = 0;
try {
  const outfile = join(temp, 'engine.mjs');
  await build({
    stdin: {
      resolveDir: root,
      loader: 'ts',
      contents: `
        export { buildCatalogue, selectEntries } from './src/engine/flowPlan/catalogue';
        export { proposePlan, planToNodes } from './src/engine/flowPlan/draft';
        export { fixtureWorkspace, shopCollection, trackerCollection } from './src/engine/flowPlan/fixtures';
        export { applyScope, layerVariables, scopeOf } from './src/utils/collection';
        export { runFlow } from './src/engine/run';
        export { generate } from './src/ai/client';`,
    },
    outfile,
    bundle: true,
    platform: 'node',
    format: 'esm',
    logLevel: 'warning',
    banner: { js: "import { createRequire } from 'node:module';\nconst require = createRequire(import.meta.url);" },
  });
  const engine = await import(pathToFileURL(outfile).href);
  api = await startApi();

  console.log(selfTest ? 'Self-test: the bare list of requests, wired by SmartReq. No model is asked.\n' : `Asking ${provider} (${model}). Each scenario takes one to three calls.\n`);
  for (const [i, scenario] of SCENARIOS.entries()) {
    const collection = scenario.on === 'shop' ? engine.shopCollection() : engine.trackerCollection();
    const { globals, environments } = engine.fixtureWorkspace([collection], api.url);
    const environment = [...environments[0].variables, ...(scenario.sparse ? [{ id: 9001, key: 'email', value: 'saved@example.com', enabled: true }] : [])];
    const catalogue = engine.buildCatalogue({ collections: [collection], globals, environment });
    const oracle = async () => ({
      text: JSON.stringify({
        name: 'x',
        steps: [...(scenario.steps ?? []).map((requestId) => ({ requestId })), ...(scenario.cleanup ?? []).map((requestId) => ({ requestId, cleanup: true }))],
        missing: scenario.impossible ? ['No such request'] : [],
      }),
    });
    const ask = selfTest ? oracle : async (p) => engine.generate({ ...p, json: true, config: { provider, apiKey: key, model } });

    api.reset();
    let problem = '';
    let note = '';
    try {
      const { plan, errors, corrections } = await engine.proposePlan(scenario.say, catalogue, engine.selectEntries(catalogue, scenario.say), ask);
      const got = plan.steps.map((s) => s.request);
      note = `${got.join(', ') || 'no steps'}${corrections ? ` (${corrections} corrections)` : ''}`;
      if (scenario.impossible) {
        if (!plan.missing.length) problem = "didn't say that it can't be done";
      } else if (errors) problem = `${errors} mistakes left`;
      else if (!inOrder(scenario.steps, got)) problem = `expected ${scenario.steps.join(', ')}`;
      else if (!(scenario.cleanup ?? []).every((c) => plan.steps.some((s) => s.request === c && s.cleanup))) problem = `expected cleanup by ${scenario.cleanup.join(', ')}`;
      else {
        if (scenario.sparse) await fetch(`${api.url}/users`, { method: 'POST', body: JSON.stringify({ email: 'saved@example.com' }) });
        let id = 0;
        const { nodes } = engine.planToNodes(plan, catalogue, () => `n${id++}`);
        const items = new Map();
        const walk = (list) => list.forEach((n) => (n.type === 'request' ? items.set(n.id, n) : walk(n.children)));
        walk(collection.children);
        const resolve = (rid) => {
          const item = items.get(rid);
          return item && { ...item, request: engine.applyScope(item.request, engine.scopeOf([collection], rid)) };
        };
        const results = await engine.runFlow({ id: 'f', name: 'x', nodes }, resolve, {
          variables: environment,
          variablesFor: (rid) => engine.layerVariables(globals, engine.scopeOf([collection], rid), environment),
        });
        const bad = results.find((r) => r.outcome !== 'passed');
        if (bad) problem = `run: ${bad.name}: ${bad.message ?? bad.outcome}`;
      }
    } catch (e) {
      problem = e instanceof Error ? e.message : String(e);
    }
    if (problem) failed++;
    console.log(`${problem ? 'FAIL' : 'ok  '} ${String(i + 1).padStart(2)}. ${scenario.say}\n         ${note}${problem ? `\n         ${problem}` : ''}`);
  }
  console.log(`\n${SCENARIOS.length - failed} of ${SCENARIOS.length}. The goal is 12 with a paid model; under 8, recommend a stronger one.`);
} finally {
  await api?.close();
  await rm(temp, { recursive: true, force: true });
}
process.exitCode = failed > (selfTest ? 0 : SCENARIOS.length - 12) ? 1 : 0;
