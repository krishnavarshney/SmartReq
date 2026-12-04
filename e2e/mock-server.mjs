// Deterministic CORS-enabled API for end-to-end tests.
//   GET /users/:id -> JSON user with nested address and posts
//   GET /html      -> HTML page
//   GET /fail      -> 500 JSON error
//   GET /slow      -> JSON after 1.5s
import http from 'node:http';

const port = Number(process.env.MOCK_PORT || 4010);

http
  .createServer((req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', '*');
    res.setHeader('Access-Control-Allow-Methods', '*');
    res.setHeader('Access-Control-Expose-Headers', '*');
    res.setHeader('Timing-Allow-Origin', '*');
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      return res.end();
    }
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname.startsWith('/html')) {
      res.setHeader('Content-Type', 'text/html');
      return res.end('<h1>Hello</h1><p>preview</p>');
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
  .listen(port, () => console.log(`mock API on http://localhost:${port}`));
