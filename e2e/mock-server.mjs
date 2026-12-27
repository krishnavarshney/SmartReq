// Deterministic CORS-enabled API for end-to-end tests.
//   GET /users/:id -> JSON user with nested address and posts
//   GET /html      -> HTML page
//   GET /fail      -> 500 JSON error
//   GET /slow      -> JSON after 1.5s
//   GET|POST /events -> Server-Sent Events: three `tick` events, then the stream ends
//   ws://…/ws      -> WebSocket echo ("echo: <message>"), with a greeting on connect
//   POST /graphql  -> a small GraphQL API (users and posts), introspection allowed
//   GET /echo      -> the request's method, path and headers as JSON
//   GET /no-cors   -> JSON with NO Access-Control-* headers (browsers block it; the agent doesn't),
//                     echoing the Cookie header and setting two cookies
//   /fuzz/…        -> routes with planted bugs for the fuzzer, see fuzz-routes.mjs
import http from 'node:http';
import { buildSchema, graphql } from 'graphql';
import { createHash } from 'node:crypto';
import { handleFuzz } from './fuzz-routes.mjs';

const port = Number(process.env.MOCK_PORT || 4010);

const gqlSchema = buildSchema(`
  "A registered user"
  type User { id: ID!, name: String!, email: String, posts(first: Int): [Post!]! }
  type Post { id: ID!, title: String!, likes: Int }
  type Query { "Look up one user" user(id: ID!): User, users: [User!]! }
  type Mutation { rename(id: ID!, name: String!): User }
`);
const people = [
  { id: '1', name: 'Leanne Graham', email: 'Sincere@april.biz' },
  { id: '2', name: 'Ervin Howell', email: 'Shanna@melissa.tv' },
];
const withPosts = (u) => u && { ...u, posts: ({ first }) => [{ id: `${u.id}-1`, title: 'first post', likes: 4 }, { id: `${u.id}-2`, title: 'second', likes: null }].slice(0, first ?? 10) };
const gqlRoot = {
  user: ({ id }) => withPosts(people.find((p) => p.id === String(id))),
  users: () => people.map(withPosts),
  rename: ({ id, name }) => withPosts({ ...people.find((p) => p.id === String(id)), name }),
};

http
  .createServer((req, res) => {
    if (req.url.startsWith('/no-cors')) {
      // Deliberately before the CORS headers below.
      res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': ['session=abc123; Path=/; HttpOnly', 'theme=dark; Path=/'] });
      return res.end(JSON.stringify({ cors: false, method: req.method, cookie: req.headers.cookie ?? null }));
    }
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Allow-Methods', '*');
    res.setHeader('Access-Control-Expose-Headers', '*');
    res.setHeader('Timing-Allow-Origin', '*');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }
    if (handleFuzz(req, res)) return;
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/echo') {
      res.setHeader('Content-Type', 'application/json');
      return res.end(JSON.stringify({ method: req.method, path: req.url, headers: req.headers }));
    }
    if (url.pathname.startsWith('/html')) {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<h1>Hello</h1><p>preview</p>');
    }
    if (url.pathname === '/graphql' && req.method === 'POST') {
      let raw = '';
      req.on('data', (d) => (raw += d));
      req.on('end', async () => {
        let payload = {};
        try {
          payload = JSON.parse(raw || '{}');
        } catch {
          /* answered below */
        }
        const result = await graphql({ schema: gqlSchema, source: payload.query ?? '', rootValue: gqlRoot, variableValues: payload.variables });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      });
      return;
    }
    if (url.pathname.startsWith('/events')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
      res.write(': stream start\n\n');
      let n = 0;
      const timer = setInterval(() => {
        n += 1;
        res.write(`event: tick\nid: ${n}\ndata: {"n":${n},"method":"${req.method}"}\n\n`);
        if (n === 3) {
          clearInterval(timer);
          res.end();
        }
      }, 150);
      req.on('close', () => clearInterval(timer));
      return;
    }
    if (url.pathname.startsWith('/fail')) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ error: 'boom' }));
    }
    const send = () => {
      res.setHeader('Content-Type', 'application/json');
      const id = Number(url.pathname.split('/').pop()) || 1;
      res.end(
        JSON.stringify({
          id,
          name: 'Leanne Graham',
          email: 'Sincere@april.biz',
          active: true,
          score: 12.5,
          tags: ['a', 'b'],
          address: { street: 'Kulas Light', city: 'Gwenborough', geo: { lat: '-37.3159', lng: '81.1496' } },
          posts: [
            { id: 1, title: 'first post', likes: 4 },
            { id: 2, title: 'second', likes: null },
          ],
        })
      );
    };
    if (url.pathname.startsWith('/slow')) return setTimeout(send, 1500);
    send();
  })
  .on('upgrade', (req, socket) => {
    // Minimal RFC 6455 server: handshake, then echo unfragmented text frames.
    const key = req.headers['sec-websocket-key'];
    if (!key || !req.url?.startsWith('/ws')) return socket.destroy();
    const accept = createHash('sha1').update(`${key}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest('base64');
    const proto = String(req.headers['sec-websocket-protocol'] ?? '').split(',')[0].trim();
    socket.write(
      `HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n${proto ? `Sec-WebSocket-Protocol: ${proto}\r\n` : ''}\r\n`
    );
    const frame = (opcode, payload) => {
      const len = payload.length;
      const head = len < 126 ? Buffer.from([0x80 | opcode, len]) : Buffer.from([0x80 | opcode, 126, len >> 8, len & 255]);
      socket.write(Buffer.concat([head, payload]));
    };
    frame(1, Buffer.from(JSON.stringify({ hello: 'mock', path: req.url })));
    let buf = Buffer.alloc(0);
    socket.on('data', (chunk) => {
      buf = Buffer.concat([buf, chunk]);
      while (buf.length >= 6) {
        const opcode = buf[0] & 15;
        let len = buf[1] & 127;
        let offset = 2;
        if (len === 126) {
          len = buf.readUInt16BE(2);
          offset = 4;
        }
        if (buf.length < offset + 4 + len) return;
        const mask = buf.subarray(offset, offset + 4);
        const data = Buffer.from(buf.subarray(offset + 4, offset + 4 + len).map((b, i) => b ^ mask[i % 4]));
        buf = buf.subarray(offset + 4 + len);
        if (opcode === 8) {
          frame(8, data.subarray(0, 2));
          return socket.end();
        }
        if (opcode === 9) frame(10, data);
        if (opcode === 1) frame(1, Buffer.from(`echo: ${data.toString('utf8')}`));
      }
    });
    socket.on('error', () => {});
  })
  .listen(port, () => console.log(`mock API on http://localhost:${port}`));
