// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { ApiRequest, Collection, KeyValueItem, RequestItem, Workspace } from '../../types';
import { createDefaultRequest } from '../../utils/collection';
import { siteAssets } from './assets';
import { compareDocs, readEarlierDocs } from './changes';
import { checkFor, readReport } from './checks';
import { buildDocs, type DocsOptions } from './model';
import { richText } from './richText';
import { publicLiteral, isInternalHost, looksPrivate } from './rules';
import { buildSite, MANIFEST, planOutput, type SiteFiles } from './site';

let n = 0;
const kv = (key: string, value: string, enabled = true): KeyValueItem => ({ id: ++n, key, value, enabled });
const req = (name: string, patch: Partial<ApiRequest>, extra: Partial<RequestItem> = {}): RequestItem => ({
  id: name,
  type: 'request',
  name,
  request: { ...createDefaultRequest(), queryParams: [], headers: [], ...patch },
  responses: [],
  ...extra,
});
const collection = (name: string, children: Collection['children'], extra: Partial<Collection> = {}): Collection => ({ id: name, type: 'collection', name, children, ...extra });
const workspace = (collections: Collection[], extra: Partial<Workspace> = {}): Workspace => ({ id: 'w', name: 'Shop API', collections, globals: [], environments: [], activeEnvironmentId: null, flows: [], ...extra });

const site = async (ws: Workspace, options: DocsOptions = {}) => {
  const built = await buildDocs(ws, options);
  return { ...built, files: buildSite(built, siteAssets()) };
};
const isText = (path: string) => !/^assets\/.*\.woff2$/.test(path);
const allText = (files: SiteFiles) => Object.entries(files).filter(([p]) => isText(p)).map(([p, c]) => `${p}\n${c}`).join('\n');

/** Every marker gets its own text, so a failure says which one got out. */
const secret = (where: string) => `LEAK${where}x7Qm2Zp9Kd4Vw8Tn3`;

const leakyWorkspace = (): Workspace => {
  const s = secret;
  const spec = {
    openapi: '3.0.3',
    info: { title: 'Orders API', version: '1.0', description: 'Orders.', contact: { email: `${s('Contact')}@corp.internal` }, 'x-owner': s('InfoExt') },
    servers: [{ url: `https://${s('Server')}.corp.internal/v1`, description: s('ServerText') }],
    paths: {
      '/orders/{id}': {
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string', example: s('ParamExample'), default: s('ParamDefault') } }],
        get: {
          operationId: 'getOrder',
          summary: 'Get an order',
          description: 'One order.',
          'x-gateway': { backend: s('OpExt') },
          security: [{ oauth: [s('Scope')] }],
          responses: {
            200: {
              description: 'OK',
              content: { 'application/json': { example: { id: s('MediaExample') }, examples: { a: { value: { id: s('MediaExamples') } } }, schema: { $ref: '#/components/schemas/Order' } } },
            },
          },
        },
        delete: { summary: s('Unpublished'), responses: { 204: { description: s('UnpublishedText') } } },
      },
      '/admin/purge': { post: { 'x-internal': true, summary: s('Internal'), responses: { 200: { description: 'x' } } } },
    },
    components: {
      securitySchemes: { oauth: { type: 'oauth2', flows: { clientCredentials: { tokenUrl: `https://${s('TokenUrl')}.corp.internal`, scopes: {} } } } },
      schemas: {
        Order: { type: 'object', required: ['id', 'markup_rate'], properties: { id: { type: 'string', example: s('SchemaExample') }, markup_rate: { type: 'number', 'x-internal': true, description: s('InternalField') } }, 'x-table': s('SchemaExt'), example: { id: s('ObjectExample') } },
        Unused: { type: 'object', properties: { [s('UnusedSchema')]: { type: 'string' } } },
      },
    },
  };
  return workspace(
    [
      collection(
        'Orders',
        [
          req(
            'Get order',
            {
              url: '{{baseUrl}}/orders/{{order_id}}',
              headers: [kv('X-Trace', '{{trace}}'), kv('X-Upstream', `https://${s('HeaderUrl')}.corp.internal`), kv('X-Api-Secret', s('HeaderSecret')), kv('X-Session', s('HeaderToken')), kv('X-Off', s('HeaderOff'), false)],
              queryParams: [kv('expand', 'lines'), kv('signature', s('Query'))],
              auth: { type: 'inherit' },
              preRequestScript: `// ${s('PreScript')}`,
              testScript: `pm.test('${s('TestScript')}', () => {})`,
            },
            {
              description: `One order. Someone pasted ${s('AuthToken')} here.`,
              responses: [{ id: 'h', timestamp: 1, request: { url: s('HistoryUrl') }, response: { data: s('History') } } as never],
              examples: [{ id: 'e', name: 'OK', status: 200, headers: { 'x-req': s('ExampleHeader') }, body: JSON.stringify({ id: 'ord_1', access_token: s('ExampleToken'), note: s('EnvSecret') }) }],
            }
          ),
          req('Create order', {
            method: 'POST',
            url: `https://user:${s('UrlPassword')}@${s('Host')}.corp.internal/orders?key=${s('UrlQuery')}`,
            auth: { type: 'bearer', token: s('BearerLiteral') },
            body: { type: 'json', jsonBody: JSON.stringify({ sku: s('BodyValue'), quantity: 2 }) },
          }),
          req('Form', { method: 'POST', url: '{{baseUrl}}/forms', body: { type: 'x-www-form-urlencoded', urlEncoded: [kv('comment', s('FormValue'))] } }),
          req('Query', { method: 'POST', url: '{{baseUrl}}/graphql', body: { type: 'graphql', graphqlQuery: `query { user(name: "${s('Graphql')}") { id } } # ${s('GraphqlComment')}`, graphqlVariables: `{"q":"${s('GraphqlVar')}"}` } }),
          req('Hidden', { url: `{{baseUrl}}/${s('HiddenUrl')}` }, { name: s('HiddenName'), docs: false }),
          { id: 'f', type: 'folder', name: s('HiddenFolder'), docs: false, children: [req('In hidden', { url: `{{baseUrl}}/${s('HiddenChild')}` })] },
        ],
        { openapi: { spec, source: `https://${s('SpecSource')}.corp.internal/openapi.json` } as never, auth: { type: 'bearer', token: s('AuthToken') }, variables: [kv('trace', s('CollectionVar'))] }
      ),
    ],
    {
      globals: [kv('apiToken', s('GlobalSecret')), kv('region', s('GlobalPlain'))],
      environments: [
        { id: 'p', name: 'Production', variables: [kv('baseUrl', 'https://api.shop.example/v1'), kv('order_id', s('EnvValue')), kv('password', s('EnvSecret'))] },
        { id: 's', name: s('OtherEnv'), variables: [kv('baseUrl', `https://${s('OtherEnvUrl')}.corp.internal`), kv('apiToken', s('OtherEnvSecret'))] },
      ],
      flows: [{ id: 'fl', name: s('Flow'), nodes: [], edges: [] } as never],
    }
  );
};

describe('What becomes public', () => {
  it.each([
    ['without an environment', {}],
    ['with everything turned on', { includeExamples: true, tryIt: true, allowProtected: true }],
  ])('no file holds a secret, value, script, history entry or internal name, %s', async (label, options) => {
    const ws = leakyWorkspace();
    const { files, model, specs } = await site(ws, { ...options, ...(label.startsWith('with e') ? { environment: ws.environments[0] } : {}) });
    const text = allText(files);
    // Examples in the spec are published only on request, and are the owner's own words then.
    const allowed = 'includeExamples' in options ? /LEAK(ParamExample|SchemaExample|ObjectExample|MediaExamples?)x7/g : /(?!)/g;
    expect([...new Set([...text.replace(allowed, '').matchAll(/LEAK([A-Za-z]+)x7/g)].map((m) => m[1]))]).toEqual([]);
    expect(text).not.toContain('corp.internal');
    expect(text).not.toMatch(/x-internal|x-gateway|x-table/);
    expect(model.requests.map((r) => r.name)).toEqual(['Get order', 'Create order', 'Form', 'Query']);
    expect(Object.keys((specs[0].document as { paths: Record<string, object> }).paths)).toEqual(['/orders/{id}']);
    // A share link is compressed, so the search above can't see into it.
    for (const r of model.requests) {
      const { decodeShareLink } = await import('../../utils/shareLink');
      const shared = JSON.stringify(await decodeShareLink(new URL(r.open!).hash.replace(/^#share=/, '')).catch((e) => e)) ?? '';
      expect(shared).not.toMatch(/LEAK/);
      expect(shared).toContain(r.name);
    }
  });

  it('shows variable names when no environment is chosen, and its address when one is', async () => {
    const ws = leakyWorkspace();
    expect((await site(ws)).model.requests[0].base).toBe('{{baseUrl}}');
    const chosen = await site(ws, { environment: ws.environments[0] });
    expect(chosen.model.requests[0]).toMatchObject({ base: 'https://api.shop.example/v1', path: '/orders/{id}' });
    // Its own host is typed into the URL, so it isn't shown.
    expect(chosen.model.requests[1].base).toBe('{{host}}');
    expect(chosen.summary.warnings.join('\n')).toContain('Create order');
  });

  it('never shows a host typed into a request, or an address with a password in it', async () => {
    const ws = workspace([collection('C', [req('Typed', { url: 'https://partner.example/a' }), req('Password', { url: '{{baseUrl}}/b' })])]);
    const environment = { id: 'e', name: 'E', variables: [kv('baseUrl', 'https://admin:hunter2x@api.example')] };
    const { model, files, summary } = await site(ws, { environment });
    expect(model.requests.map((r) => r.base)).toEqual(['{{host}}', '{{baseUrl}}']);
    expect(allText(files)).not.toMatch(/partner\.example|hunter2x|api\.example/);
    expect(summary.warnings).toHaveLength(2);
  });

  it('leaves x-internal fields out of the document and the pages', async () => {
    const ws = leakyWorkspace();
    const { files } = await site(ws);
    expect(allText(files)).not.toContain('markup_rate');
    expect(JSON.parse(String(files['openapi.json'])).components.schemas.Order.required).toEqual(['id']);
  });

  it('lists literal values and hidden requests before publishing', async () => {
    const ws = workspace([collection('C', [req('A', { url: '{{b}}/a', headers: [kv('Accept-Language', 'pt-PT')] }), req('B', { url: '{{b}}/b' }, { docs: false })])]);
    const { summary } = await site(ws);
    expect(summary.values).toEqual([{ where: 'C / A', name: 'Accept-Language', value: 'pt-PT' }]);
    expect(summary.hidden).toEqual(['C / B']);
    expect(summary.requests).toBe(1);
  });

  it('publishes saved examples only when asked, with secrets removed', async () => {
    const ws = leakyWorkspace();
    expect(allText((await site(ws)).files)).not.toContain('ord_1');
    const on = await site(ws, { includeExamples: true });
    expect(on.model.requests[0].responses[0]).toMatchObject({ status: '200', exampleFrom: 'saved' });
    expect(on.model.requests[0].responses[0].example).toContain('[redacted]');
    expect(on.summary.examples.some((e) => e.redacted)).toBe(true);
  });

  it('refuses values that look private, whatever the field is called', () => {
    const same = (t: string) => t;
    for (const v of ['Bearer abc', 'sk_live_51Habcdefgh', 'jane@corp.example', '10.0.0.4:5432', 'db.internal', 'https://x.example', '{{v}}', '3f2b8c1e-aaaa-4bbb-8ccc-123456789012']) expect(publicLiteral('X-Thing', v, same), v).toBeUndefined();
    expect(publicLiteral('password', 'x', same)).toBeUndefined();
    expect(publicLiteral('Accept', 'application/json', same)).toBe('application/json');
    expect(publicLiteral('X-Version', '2024-01-01', same)).toBe('2024-01-01');
    for (const h of ['localhost:3000', '192.168.1.4', 'billing.svc.cluster.local', 'jenkins', '[::1]']) expect(isInternalHost(h), h).toBe(true);
    for (const h of ['api.example.com', '8.8.8.8']) expect(isInternalHost(h), h).toBe(false);
    expect(looksPrivate('application/vnd.github+json')).toBe(false);
  });
});

describe('Descriptions', () => {
  it('escape HTML, refuse script links and turn remote pictures into links', () => {
    const html = richText('<script>alert(1)</script> <img src=x onerror=alert(1)>\n\n[a](javascript:alert(1)) [b](data:text/html,x) ![pic](https://track.example/p.png) ![dot](data:image/png;base64,AAAA)');
    expect(html).not.toMatch(/<script|<img src=x|href="(javascript|data)|src="https/);
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('<a href="https://track.example/p.png" rel="noopener noreferrer">pic (picture)</a>');
    expect(html).toContain('<img src="data:image/png;base64,AAAA" alt="dot">');
  });

  it('keep the page outline in order', () => {
    expect(richText('# A\n\n### B\n\n# C').match(/<h\d/g)).toEqual(['<h2', '<h3', '<h2']);
  });

  it('cannot break out of the Markdown pages or llms.txt either', async () => {
    const { files } = await site(workspace([collection('C', [req('A](javascript:x) <b>', { url: '{{b}}/a' }, { description: '<script>x</script>\n\n```html\n<b>\n```' })])]));
    const md = String(Object.entries(files).find(([p]) => /^c\/.*\.md$/.test(p))![1]);
    expect(md).toContain('&lt;script>');
    expect(md).toContain('```html\n<b>\n```');
    expect(String(files['llms.txt'])).toContain('A\\](javascript:x) \\<b\\>');
  });
});

describe('Output', () => {
  it('is the same byte for byte every time', async () => {
    const report = readReport({ startedAt: '2026-12-26T10:00:00Z', command: 'run', results: [{ suite: 'Orders', name: 'Form', method: 'POST', url: 'http://localhost/forms', status: 200, outcome: 'passed', tests: [] }] });
    const once = async () => {
      const ws = leakyWorkspace();
      return site(ws, { environment: ws.environments[0], includeExamples: true, report });
    };
    const [a, b] = [await once(), await once()];
    expect(Object.keys(a.files)).toEqual(Object.keys(b.files));
    for (const p of Object.keys(a.files)) expect(Buffer.from(a.files[p] as string).equals(Buffer.from(b.files[p] as string)), p).toBe(true);
  });

  it('builds 500 requests in well under 10 seconds, with under 100 KB of scripts', async () => {
    const paths = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`/things${i}/{id}`, { get: { summary: `Get ${i}`, responses: { 200: { description: 'OK', content: { 'application/json': { schema: { $ref: '#/components/schemas/T' } } } } } } }]));
    const spec = { openapi: '3.0.0', info: { title: 'Big', version: '1' }, paths, components: { schemas: { T: { type: 'object', properties: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`field_${i}`, { type: 'string', description: 'A field.' }])) } } } };
    const folders = Array.from({ length: 20 }, (_, f) => ({ id: `f${f}`, type: 'folder' as const, name: `Folder ${f}`, children: Array.from({ length: 25 }, (_, i) => req(`Get ${f * 25 + i}`, { url: `{{b}}/things${f * 25 + i}/{{id}}` })) }));
    const start = performance.now();
    const { files, model } = await site(workspace([collection('Big', folders, { openapi: { spec } as never })]));
    expect(performance.now() - start).toBeLessThan(10_000);
    expect(model.requests).toHaveLength(500);
    // The menu lists only the open folder, so pages stay small.
    expect(String(files['big/folder-3/get-80/index.html']).match(/aria-current|<li><a href/g)!.length).toBeLessThan(80);
    expect(String(files['assets/site.js']).length + String(files['assets/theme.js']).length).toBeLessThan(100_000);
  }, 20_000);

  it('keeps scripts and styles out of the pages, and lets only Try it pages call the API', async () => {
    const ws = leakyWorkspace();
    const { files } = await site(ws, { environment: ws.environments[0], tryIt: true });
    const pages = Object.entries(files).filter(([p]) => p.endsWith('.html')).map(([p, c]) => [p, String(c)] as const);
    for (const [p, html] of pages) {
      expect(html, p).not.toMatch(/<script(?![^>]*\ssrc=)|<style|\sstyle=|\son\w+=/);
      expect(html, p).toContain('default-src &#39;none&#39;; script-src &#39;self&#39;');
      for (const [, href] of html.matchAll(/(?:href|src)="([^"]+)"/g)) if (!/^(https?:|#|data:)/.test(href)) expect(files[new URL(href, `http://x/${p}`).pathname.slice(1)], `${p} → ${href}`).toBeDefined();
    }
    expect(String(files['index.html'])).toContain('connect-src &#39;none&#39;');
    expect(String(files['orders/get-order/index.html'])).toContain('connect-src https://api.shop.example/v1/;');
    // No address to call.
    expect(String(files['orders/create-order/index.html'])).not.toContain('data-try');
  });

  it('offers Try it for changes on a protected environment only when allowed', async () => {
    const ws = leakyWorkspace();
    const environment = { ...ws.environments[0], protected: true };
    const form = async (allowProtected: boolean) => (await site(ws, { environment, tryIt: true, allowProtected })).model.requests.filter((r) => r.tryIt).map((r) => r.name);
    expect(await form(false)).toEqual(['Get order']);
    expect(await form(true)).toEqual(['Get order', 'Form', 'Query']);
  });
});

describe('Writing over a folder', () => {
  const next: SiteFiles = { 'index.html': 'x', 'a/index.html': 'x', [MANIFEST]: '' };
  const manifest = (files: string[]) => JSON.stringify({ generator: 'smartreq docs', files });

  it('refuses a folder with something else in it', () => {
    expect(planOutput([], undefined, next)).toEqual({ remove: [] });
    expect(planOutput(['.git/HEAD', '.DS_Store'], undefined, next)).toEqual({ remove: [] });
    expect(planOutput(['notes.txt'], undefined, next).refuse).toContain("isn't empty");
    expect(planOutput(['notes.txt', MANIFEST], '{"generator":"other","files":["notes.txt"]}', next).refuse).toBeDefined();
  });

  it('removes only files the last build wrote, and never follows its list out of the folder', () => {
    const plan = planOutput(['index.html', 'old/index.html', 'CNAME', MANIFEST], manifest(['index.html', 'old/index.html', '../secret', '/etc/passwd', 'x/../../y', 'gone.md']), next);
    expect(plan).toEqual({ remove: ['old/index.html'] });
  });

  it("refuses to replace a file it didn't write, or to write through a link", () => {
    expect(planOutput(['index.html', 'a/index.html', MANIFEST], manifest(['index.html']), next).refuse).toContain('a/index.html');
    expect(planOutput(['index.html', 'a', MANIFEST], manifest(['index.html', 'a/index.html']), next).refuse).toContain('has a,');
  });
});

describe('Checked badges', () => {
  const report = (over: object = {}) => readReport({ startedAt: '2026-12-26T23:30:00Z', command: 'run', results: [{ suite: 'C', name: 'F / A', method: 'GET', url: 'http://localhost:1/users/7?x=1', status: 200, outcome: 'passed', tests: [{ name: 'Matches the OpenAPI contract (GET /users/{id})', passed: true }], ...over }] });

  it('say when a request passed and whether it matched the contract', () => {
    expect(checkFor(report(), ['C', 'F', 'A'], 'GET', '/users/{id}')).toMatchObject({ check: { passed: true, date: '2026-12-26', contract: 'matched' } });
    expect(checkFor(report({ outcome: 'failed', status: 500 }), ['C', 'F', 'A'], 'GET', '/users/{id}')).toMatchObject({ check: { passed: false } });
  });

  it('are left off when the request has changed since, or never ran', () => {
    expect(checkFor(report(), ['C', 'F', 'A'], 'GET', '/accounts/{id}')).toEqual({ stale: true });
    expect(checkFor(report(), ['C', 'F', 'A'], 'POST', '/users/{id}')).toEqual({ stale: true });
    expect(checkFor(report(), ['C', 'B'], 'GET', '/users/{id}')).toBeUndefined();
    expect(checkFor(report({ outcome: 'skipped' }), ['C', 'F', 'A'], 'GET', '/users/{id}')).toBeUndefined();
  });

  it('refuse files that are not run reports', () => {
    expect(() => readReport({ a: 1 })).toThrow("isn't a SmartReq report");
    expect(() => readReport({ command: 'flow', results: [], startedAt: '2026-01-01' })).toThrow('report of flows');
  });
});

describe('What changed', () => {
  const spec = (patch: (s: any) => void = () => undefined) => { // eslint-disable-line @typescript-eslint/no-explicit-any
    const s = {
      openapi: '3.0.0', info: { title: 'T', version: '1' },
      paths: { '/u/{id}': { put: { parameters: [{ name: 'dry', in: 'query', schema: { type: 'boolean' } }], requestBody: { content: { 'application/json': { schema: { type: 'object', properties: { name: { type: 'string' }, age: { type: 'integer' } } } } } }, responses: { 200: { description: 'OK', content: { 'application/json': { schema: { type: 'object', required: ['id'], properties: { id: { type: 'string' }, state: { type: 'string', enum: ['on', 'off'] } } } } } } } } } },
    };
    patch(s);
    return s;
  };
  const docs = async (s: object, extra: RequestItem[] = [], idName = 'id') => JSON.parse(String((await site(workspace([collection('C', [req('Save', { method: 'PUT', url: `{{b}}/u/{{${idName}}}` }), ...extra], { openapi: { spec: s } as never })]))).files['docs.json']));

  it('tells breaking changes from safe ones', async () => {
    const before = readEarlierDocs(await docs(spec(), [req('Old', { url: '{{b}}/old' })]));
    const after = await docs(
      spec((s) => {
        const op = s.paths['/u/{id}'].put;
        op.parameters = [{ name: 'dry', in: 'query', required: true, schema: { type: 'boolean' } }];
        const body = op.requestBody.content['application/json'].schema;
        body.required = ['name'];
        delete body.properties.age;
        body.properties.nick = { type: 'string' };
        const out = op.responses[200].content['application/json'].schema;
        out.properties.id.type = 'integer';
        out.properties.state.enum = ['on', 'off', 'paused'];
      }),
      [req('New', { url: '{{b}}/new' })]
    );
    const c = compareDocs(before, after);
    expect(c.added.map((r) => r.path)).toEqual(['/new']);
    expect(c.removed.map((r) => r.path)).toEqual(['/old']);
    expect(c.changed[0].notes).toEqual([
      { breaking: true, text: 'The query parameter `dry` is now required' },
      { breaking: true, text: 'Body no longer takes `age`' },
      { breaking: true, text: 'Body: `name` is now required' },
      { breaking: true, text: 'Response 200: `id` changed from string to integer' },
      { breaking: false, text: 'Body has a new field `nick`' },
      { breaking: false, text: 'Response 200: `state` can now be `paused`' },
    ]);
  });

  it('finds nothing between two builds of the same workspace', async () => {
    const c = compareDocs(readEarlierDocs(await docs(spec())), await docs(spec()));
    expect([c.added, c.removed, c.changed]).toEqual([[], [], []]);
  });

  it('accepts only what SmartReq published before', () => {
    expect(() => readEarlierDocs({ openapi: '3.0.0', paths: { '/internal': {} } })).toThrow('Only those are accepted');
    expect(() => readEarlierDocs({ requests: [{ method: 'GET', path: '/internal' }] })).toThrow('Only those are accepted');
    expect(() => readEarlierDocs(null)).toThrow();
    expect(readEarlierDocs({ generator: 'smartreq docs', requests: [{ method: 'GET', path: '<b>', responses: 'x', params: [{ in: 'cookie' }] }] }).requests[0]).toMatchObject({ params: [], responses: [] });
  });
});
