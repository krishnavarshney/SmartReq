// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { runFlowSteps } from '../components/flow/runFlowSteps';
import type { ApiRequest, ApiResponse, Check, Flow, FlowNode, KeyValueItem } from '../types';
import { createDefaultRequest } from '../utils/collection';
import { describeCheck, inputsOf, isCheck, runChecks, variableUses } from './flowStep';
import { runFlow } from './run';

const seen: string[] = [];
let server: Server;
let base = '';
beforeAll(async () => {
  server = createServer((q, s) => {
    seen.push(`${q.method} ${q.url}`);
    const send = (status: number, body: unknown) => s.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (q.method === 'POST' && q.url === '/users') return send(201, { id: 7, name: 'Ada', nothing: null, tags: [] });
    if (q.method === 'POST' && q.url === '/orders') return send(201, { id: 'o-1' });
    if (q.url === '/broken') return send(500, { id: 99 });
    if (q.url === '/missing') return send(404, { error: 'not found' });
    if (q.method === 'DELETE') return s.writeHead(204).end();
    if (q.url === '/slow') return void setTimeout(() => send(200, {}), 400);
    return send(200, { id: 1, path: q.url });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => server.close());
beforeEach(() => void (seen.length = 0));

const kv = (key: string, value: string): KeyValueItem => ({ id: 1, key, value, enabled: true });
const req = (method: ApiRequest['method'], path: string, extra: Partial<ApiRequest> = {}): ApiRequest => ({ ...createDefaultRequest(), method, url: `{{baseUrl}}${path}`, queryParams: [], headers: [], ...extra });
let n = 0;
const step = (request: ApiRequest, extra: Partial<FlowNode> = {}): FlowNode => ({ id: `n${n++}`, requestId: '', name: `${request.method} ${request.url}`, extractions: [], request, ...extra });
const save = (name: string, path: string) => ({ extractions: [{ id: name, name, source: 'BODY_JSON' as const, path }] });

interface Outcome {
  outcomes: string[];
  reasons: (string | undefined)[];
}
type Runner = (flow: Flow, env?: KeyValueItem[], signal?: AbortSignal) => Promise<Outcome>;
const runners: [string, Runner][] = [
  [
    'CLI',
    async (flow, env = []) => {
      const results = await runFlow(flow, () => undefined, { variables: [kv('baseUrl', base), ...env] });
      return { outcomes: results.map((r) => (r.outcome === 'error' ? 'failed' : r.outcome)), reasons: results.map((r) => r.message) };
    },
  ],
  [
    'app',
    async (flow, env = [], signal = new AbortController().signal) => {
      const out: Outcome = { outcomes: [], reasons: [] };
      await runFlowSteps(flow, {
        resolve: (node) => node.request ?? null,
        variablesFor: () => [kv('baseUrl', base), ...env],
        signal,
        onStep: (i, patch) => {
          if (patch.status) out.outcomes[i] = patch.status;
          out.reasons[i] = patch.error ?? patch.skipReason;
        },
      });
      return out;
    },
  ],
];
const flow = (nodes: FlowNode[], extra: Partial<Flow> = {}): Flow => ({ id: 'f', name: 'Flow', nodes, ...extra });

describe.each(runners)('flow steps in the %s', (_name, run) => {
  it('runs cleanup after a failure, but not the other steps', async () => {
    const r = await run(
      flow([step(req('POST', '/users'), save('userId', 'id')), step(req('GET', '/broken')), step(req('GET', '/after')), step(req('DELETE', '/users/{{userId}}'), { cleanup: true })])
    );
    expect(r.outcomes).toEqual(['passed', 'failed', 'skipped', 'passed']);
    expect(seen).toEqual(['POST /users', 'GET /broken', 'DELETE /users/7']);
  });

  it('runs every cleanup step even when one of them fails', async () => {
    const r = await run(flow([step(req('POST', '/users'), save('userId', 'id')), step(req('GET', '/missing'), { cleanup: true }), step(req('DELETE', '/users/{{userId}}'), { cleanup: true })]));
    expect(r.outcomes).toEqual(['passed', 'failed', 'passed']);
  });

  it.each([
    ['its variable was never set', [step(req('GET', '/broken')), step(req('POST', '/users'), save('userId', 'id'))], [], /\{\{userId\}\} was never set/],
    // The environment's userId belongs to someone else.
    ['only the environment has the variable', [step(req('GET', '/broken')), step(req('POST', '/users'), save('userId', 'id'))], [kv('userId', '1')], /was never set/],
    ['the id came from an error response', [step(req('GET', '/broken'), save('userId', 'id'))], [], /was never set/],
    ['the saved value is null', [step(req('POST', '/users'), save('userId', 'nothing'))], [], /was never set/],
    ['nothing defines the variable', [step(req('GET', '/broken'))], [], /\{\{userId\}\} has no value/],
    ['the variable is empty', [step(req('GET', '/broken'))], [kv('userId', '')], /\{\{userId\}\} is empty/],
  ] as [string, FlowNode[], KeyValueItem[], RegExp][])('skips cleanup when %s', async (_why, before, env, reason) => {
    const r = await run(flow([...before, step(req('DELETE', '/users/{{userId}}'), { cleanup: true })]), env);
    expect(r.outcomes.at(-1)).toBe('skipped');
    expect(r.reasons.at(-1)).toMatch(reason);
    expect(seen.some((s) => s.startsWith('DELETE'))).toBe(false);
  });

  it('skips cleanup that refers to a step which failed, or has an unfilled :id', async () => {
    const r = await run(
      flow([
        step(req('GET', '/broken')),
        step(req('DELETE', '/users/{{steps.1.body.id}}'), { cleanup: true }),
        step(req('DELETE', '/users/:id'), { cleanup: true }),
        step(req('DELETE', '/users/:id'), { cleanup: true, inputs: { id: '{{gone}}' } }),
        // The script could have set the value, so this one is only caught just before sending.
        step(req('DELETE', '/users/{{gone}}', { preRequestScript: 'var a = 1;' }), { cleanup: true }),
        step(req('DELETE', '/x', { body: { type: 'form-data', formData: [kv('id', '{{gone}}')] }, preRequestScript: 'var a = 1;' }), { cleanup: true }),
      ])
    );
    expect(r.outcomes).toEqual(['failed', 'skipped', 'skipped', 'skipped', 'skipped', 'skipped']);
    expect(seen).toEqual(['GET /broken']);
  });

  it('gives each step its own inputs, in variables and in :name path segments', async () => {
    const byVariable = req('GET', '/users/{{id}}');
    const byPath = req('GET', '/orders/:id', { pathVariables: [kv('id', 'saved')] });
    const r = await run(
      flow([
        step(req('POST', '/users'), save('userId', 'id')),
        step(req('POST', '/orders'), save('orderId', 'id')),
        step(byVariable, { inputs: { ID: '{{userId}}' } }),
        step(byPath, { inputs: { id: '{{orderId}}' } }),
        step(byVariable, { inputs: { id: '{{steps.2.body.id}}' } }),
        step(byVariable),
      ]),
      [kv('id', 'env')]
    );
    expect(r.outcomes).toEqual(Array(6).fill('passed'));
    expect(seen.slice(2)).toEqual(['GET /users/7', 'GET /orders/o-1', 'GET /users/o-1', 'GET /users/env']);
  });

  it('fails a step on its checks, and lets a status check expect a 404', async () => {
    const r = await run(
      flow(
        [
          step(req('GET', '/missing'), { checks: [{ type: 'status', equals: 404 }] }),
          step(req('GET', '/missing'), { checks: [{ type: 'exists', path: 'error' }] }),
          step(req('POST', '/users'), { checks: [{ type: 'status', equals: 200 }] }),
          step(req('POST', '/users'), { checks: [{ type: 'later' } as unknown as Check] }),
        ],
        { stopOnFailure: false }
      )
    );
    expect(r.outcomes).toEqual(['passed', 'failed', 'failed', 'failed']);
  });

  it('counts steps by their place in the flow, including ones that were skipped', async () => {
    const r = await run(
      flow([step(req('GET', '')), step(req('POST', '/users')), step(req('GET', '/users/{{steps.2.body.id}}'))].map((s, i) => (i ? s : { ...s, request: { ...s.request!, url: '' } })), { stopOnFailure: false })
    );
    expect(r.outcomes).toEqual(['failed', 'passed', 'passed']);
    expect(seen.at(-1)).toBe('GET /users/7');
  });
});

it('sends nothing more after the user presses Stop, cleanup included', async () => {
  const stop = new AbortController();
  const run = runners[1][1](flow([step(req('POST', '/users'), save('userId', 'id')), step(req('GET', '/slow')), step(req('DELETE', '/users/{{userId}}'), { cleanup: true })]), [], stop.signal);
  while (seen.at(-1) !== 'GET /slow') await new Promise((r) => setTimeout(r, 5));
  stop.abort();
  expect((await run).outcomes).toEqual(['passed', 'cancelled']);
  expect(seen).toEqual(['POST /users', 'GET /slow']);
});

describe('checks', () => {
  const response = { status: 200, statusText: '', headers: {}, duration: 1, body: { id: 7, name: 'Ada', ratio: 1.5, none: null, list: [1] } } as ApiResponse;
  const result = (check: Check) => runChecks({ checks: [check] } as FlowNode, response)[0];
  it.each([
    [{ type: 'status', equals: 200 }, true],
    [{ type: 'exists', path: 'list[0]' }, true],
    [{ type: 'exists', path: 'nope' }, false],
    [{ type: 'type', path: 'id', is: 'number' }, true],
    [{ type: 'type', path: 'ratio', is: 'integer' }, false],
    [{ type: 'type', path: 'none', is: 'null' }, true],
    [{ type: 'equals', path: 'name', value: 'Ada' }, true],
    [{ type: 'equals', path: 'id', value: '7' }, false],
  ] as [Check, boolean][])('%o', (check, passed) => expect(result(check).passed).toBe(passed));

  it('explains a type mismatch', () => expect(result({ type: 'equals', path: 'id', value: '7' }).error).toBe('It was 7 (integer, not string)'));

  it('keeps quotes and code in a value as data', () => {
    const value = `"); fetch('https://evil.test'); ("`;
    const check: Check = { type: 'equals', path: 'name', value };
    expect(result(check).passed).toBe(false);
    expect(describeCheck(check)).toContain(JSON.stringify(value));
    expect(runChecks({ checks: [check] } as FlowNode, { ...response, body: { name: value } })[0].passed).toBe(true);
  });

  it('rejects the wrong types instead of converting them', () => {
    expect([{ type: 'status', equals: '200' }, { type: 'status', equals: 0 }, { type: 'type', path: 'a', is: 'date' }, { type: 'equals', path: 'a', value: {} }, { type: 'script', code: '1' }, null].some(isCheck)).toBe(false);
  });
});

it('ignores inputs that are not name and value pairs', () => {
  expect(inputsOf({ inputs: { id: '{{a}}', n: 5, empty: '', bad: {} } } as unknown as FlowNode)).toEqual([['id', '{{a}}'], ['n', '5']]);
  expect(inputsOf({ inputs: ['x'] } as unknown as FlowNode)).toEqual([]);
});

it('finds where a request uses its variables', () => {
  const uses = variableUses(
    req('POST', '/users/{{userId}}/:order?x={{q}}', {
      auth: { type: 'bearer', token: '{{token}}', basicPass: '{{unused}}' },
      headers: [kv('X-Key', '{{key}}'), { ...kv('X-Off', '{{off}}'), enabled: false }],
      body: { type: 'json', jsonBody: '{"a": "{{a}}" // {{comment}}\n}' },
    })
  );
  expect(uses.map((u) => `${u.place}:${u.name}`)).toEqual(['host:baseUrl', 'path:userId', 'path:order', 'query:q', 'header:key', 'auth:token', 'body:a']);
});
