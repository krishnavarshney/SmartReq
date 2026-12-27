// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Workspace } from '../../types';
import { createDefaultRequest } from '../../utils/collection';

const store = new Map<string, string>([
  ['smartreq_ai_provider', 'openrouter'],
  ['smartreq_openrouter_api_key', 'k'],
  ['smartreq_ai_model_openrouter', 'test/model'],
]);
vi.stubGlobal('window', { localStorage: { getItem: (k: string) => store.get(k) ?? null, setItem: () => undefined, removeItem: () => undefined }, dispatchEvent: () => true });

const { generate } = await import('../../ai/client');
const { DRAFT_SYSTEM, draftPrompt, draftText } = await import('./draft');

const S = 'SENTINEL-value-81';
const kv = (key: string, value: string) => ({ id: Math.random(), key, value, enabled: true });
const workspace = (): Workspace => ({
  id: 'w',
  name: 'W',
  globals: [kv('region', S)],
  environments: [{ id: 'e', name: S, variables: [kv('baseUrl', `https://${S}.example`)] }],
  activeEnvironmentId: 'e',
  flows: [],
  collections: [
    {
      id: 'c',
      type: 'collection',
      name: 'Shop',
      description: S,
      openapi: {
        spec: {
          openapi: '3.0.0',
          info: { title: 'T', version: '1', description: S },
          paths: { '/orders/{id}': { get: { summary: S, description: S, parameters: [{ name: 'expand', in: 'query', description: S, schema: { type: 'string', enum: [S], default: S, example: S } }], responses: { 200: { description: S, content: { 'application/json': { example: { a: S }, schema: { type: 'object', required: ['total'], properties: { total: { type: 'integer', description: S, example: S } } } } } } } } } },
        },
      } as never,
      children: [
        {
          id: 'f',
          type: 'folder',
          name: 'Orders',
          docs: false,
          description: S,
          children: [
            { id: 'r', type: 'request', name: 'Get order', description: S, responses: [], examples: [{ id: 'x', name: S, status: 200, headers: {}, body: S }], request: { ...createDefaultRequest(), url: '{{baseUrl}}/orders/{{id}}', headers: [kv('X-Region', S), kv('Accept', 'application/json')], queryParams: [kv('expand', S)], auth: { type: 'bearer', token: S }, testScript: S } },
            { id: 'r2', type: 'request', name: 'Create order', responses: [], request: { ...createDefaultRequest(), method: 'POST', url: `https://${S}.example/orders`, queryParams: [], headers: [], body: { type: 'json', jsonBody: `{"sku":"${S}","quantity":2}` } } },
          ],
        },
      ],
    },
  ],
});

afterEach(() => vi.restoreAllMocks());

describe('Draft with AI', () => {
  it.each(['r', 'r2', 'f', 'c'])('sends names, templates and types but no value, for %s', async (id) => {
    const bodies: string[] = [];
    vi.stubGlobal('fetch', async (_: unknown, init: RequestInit) => {
      bodies.push(String(init.body));
      return Response.json({ choices: [{ message: { content: 'Returns one order.' }, finish_reason: 'stop' }] });
    });
    const answer = await generate({ prompt: await draftPrompt(workspace(), id), system: DRAFT_SYSTEM });
    expect(answer.text).toBe('Returns one order.');
    expect(bodies).toHaveLength(1);
    expect(bodies[0]).not.toContain('SENTINEL');
    // What's left out of the docs can still be described.
    const sent = JSON.parse(bodies[0]).messages[1].content as string;
    expect(sent).toContain({ r: 'GET /orders/{id}', r2: '- quantity: integer', f: '- Get order: GET /orders/{id}', c: '- Create order: POST /orders' }[id]);
    if (id === 'r') expect(sent).toContain('- total: integer, required');
  });

  it('keeps code blocks in an answer, and removes a fence around all of it', () => {
    expect(draftText('```markdown\nHello `x`\n```')).toBe('Hello `x`');
    expect(draftText('Hello\n\n```json\n{}\n```\n')).toBe('Hello\n\n```json\n{}\n```');
    expect(draftText('```md\nHalf an ans')).toBe('Half an ans');
  });
});
