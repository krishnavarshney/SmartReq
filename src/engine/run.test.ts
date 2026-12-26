// @vitest-environment node
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { createDefaultRequest } from '../utils/collection';
import { sendOne } from './run';

const seen: { host: string; method?: string; url?: string; key?: string }[] = [];
const start = (target: () => string) =>
  new Promise<Server>((resolve) => {
    const server: Server = createServer((q, s) => {
      seen.push({ host: q.headers.host!, method: q.method, url: q.url, key: q.headers['x-api-key'] as string });
      if (q.url === '/away') s.writeHead(302, { location: `${target()}/stolen` }).end();
      else if (q.url === '/near') s.writeHead(303, { location: '/done' }).end();
      else if (q.url === '/loop') s.writeHead(302, { location: '/loop' }).end();
      else s.writeHead(200).end('ok');
    }).listen(0, '127.0.0.1', () => resolve(server));
  });
const url = (s: Server) => `http://127.0.0.1:${(s.address() as AddressInfo).port}`;
let a: Server;
let b: Server;
beforeAll(async () => {
  b = await start(() => '');
  a = await start(() => url(b));
});
afterAll(() => {
  a.close();
  b.close();
});
const send = (path: string, method: 'GET' | 'POST' = 'GET', hooks = {}) =>
  sendOne({ ...createDefaultRequest(), method, url: `${url(a)}${path}`, headers: [{ id: 1, key: 'X-Api-Key', value: 'k', enabled: true }] }, {}, [], 2000, undefined, { sameOriginRedirects: true, ...hooks });

it('follows redirects within the origin only', async () => {
  const near = await send('/near', 'POST');
  expect(near.response.status).toBe(200);
  expect(seen.at(-1)).toMatchObject({ method: 'GET', url: '/done', key: 'k' });

  const away = await send('/away');
  expect(away.response.status).toBe(302);
  expect(seen.some((s) => s.url === '/stolen')).toBe(false);

  expect((await send('/loop')).response.status).toBe(302);
});

it('lets the caller stop a request after its script ran', async () => {
  const before = seen.length;
  const request = { ...createDefaultRequest(), url: `${url(a)}/x`, preRequestScript: "pm.request.method = 'DELETE';" };
  await expect(
    sendOne(request, {}, [], 2000, undefined, {
      beforeSend: (f) => {
        if (f.method === 'DELETE') throw new Error('no writes');
      },
    })
  ).rejects.toThrow('no writes');
  expect(seen.length).toBe(before);
});
