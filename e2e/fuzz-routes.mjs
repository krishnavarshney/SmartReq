// Routes for the fuzzing tests, under /fuzz/, with the OpenAPI document that describes them.
// Each /fuzz/ route outside /fuzz/clean/ has one planted bug. The clean ones follow the document.
//   GET  /fuzz/openapi.json   the document
//   POST /fuzz/users          crashes when age is null
//   GET  /fuzz/users          doesn't check that limit is in range
//   GET  /fuzz/stats          needs a token according to the document, but answers without one
//   GET  /fuzz/products       price is text for one category
//   POST /fuzz/orders         crashes on express orders without an address (needs two values at once)
//   GET  /fuzz/search         drops the connection when the text has a quote in it
//   GET  /fuzz/reports        never answers for 0 days
//   GET  /fuzz/invoices       crashes on year 0, without CORS headers, so a browser can't see the 500
//   GET  /fuzz/clean/items, GET /fuzz/clean/items/{id}, POST /fuzz/clean/items

export const TOKEN = 'fuzz-demo-token';

const json = (schema) => ({ content: { 'application/json': { schema } } });
const ref = (name) => ({ $ref: `#/components/schemas/${name}` });
const ok = (schema, description = 'OK') => ({ description, ...json(schema) });
const problem = { 400: ok(ref('Problem'), 'Bad request') };
const list = (schema) => ({ type: 'array', items: schema });

export const fuzzSpec = {
  openapi: '3.0.3',
  info: { title: 'Shop API', version: '1.0.0' },
  servers: [{ url: '/fuzz' }],
  paths: {
    '/users': {
      get: {
        parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } }],
        responses: { 200: ok(list(ref('User'))), ...problem },
      },
      post: { requestBody: { required: true, ...json(ref('NewUser')) }, responses: { 201: ok(ref('User'), 'Created'), ...problem } },
    },
    '/stats': { get: { security: [{ token: [] }], responses: { 200: ok({ type: 'object', required: ['orders'], properties: { orders: { type: 'integer' } } }), 401: ok(ref('Problem')) } } },
    '/products': {
      get: {
        parameters: [{ name: 'category', in: 'query', schema: { type: 'string', enum: ['books', 'games', 'toys'] } }],
        responses: { 200: ok(list(ref('Product'))), ...problem },
      },
    },
    '/orders': { post: { requestBody: { required: true, ...json(ref('NewOrder')) }, responses: { 201: ok({ type: 'object', required: ['id'], properties: { id: { type: 'integer' } } }), ...problem } } },
    '/search': { get: { parameters: [{ name: 'q', in: 'query', required: true, schema: { type: 'string', maxLength: 80 } }], responses: { 200: ok(list(ref('Product'))), ...problem } } },
    '/reports': {
      get: { parameters: [{ name: 'days', in: 'query', required: true, schema: { type: 'integer', minimum: 0, maximum: 365 } }], responses: { 200: ok({ type: 'object', properties: { days: { type: 'integer' } } }), ...problem } },
    },
    '/invoices': { get: { parameters: [{ name: 'year', in: 'query', schema: { type: 'integer', minimum: 0, maximum: 9999 } }], responses: { 200: ok(list({ type: 'object' })), ...problem } } },
    '/clean/items': {
      get: {
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 50 } },
          { name: 'sort', in: 'query', schema: { type: 'string', enum: ['name', '-name', 'price'] } },
          { name: 'tag', in: 'query', schema: { type: 'array', items: { type: 'string', minLength: 1, maxLength: 20 }, maxItems: 3 } },
        ],
        responses: { 200: ok(list(ref('Item'))), ...problem },
      },
      post: { security: [{ token: [] }], requestBody: { required: true, ...json(ref('Item')) }, responses: { 201: ok(ref('Item')), ...problem, 401: ok(ref('Problem')) } },
    },
    '/clean/items/{id}': {
      get: {
        security: [{ token: [] }],
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } }],
        responses: { 200: ok(ref('Item')), ...problem, 401: ok(ref('Problem')), 404: ok(ref('Problem')) },
      },
    },
  },
  components: {
    securitySchemes: { token: { type: 'http', scheme: 'bearer' } },
    schemas: {
      Problem: { type: 'object', required: ['error'], properties: { error: { type: 'string' } } },
      User: { type: 'object', required: ['id', 'name'], properties: { id: { type: 'integer' }, name: { type: 'string' }, age: { type: 'integer' } } },
      NewUser: {
        type: 'object',
        required: ['name', 'email', 'age'],
        properties: { name: { type: 'string', minLength: 1, maxLength: 100 }, email: { type: 'string', format: 'email' }, age: { type: 'integer', minimum: 0, maximum: 150 } },
      },
      Product: { type: 'object', required: ['name', 'price'], properties: { name: { type: 'string' }, price: { type: 'number' } } },
      NewOrder: {
        type: 'object',
        required: ['product', 'quantity'],
        properties: { product: { type: 'string', minLength: 1, maxLength: 60 }, quantity: { type: 'integer', minimum: 1, maximum: 20 }, express: { type: 'boolean' }, address: { type: 'string', minLength: 1, maxLength: 200 } },
      },
      Item: {
        type: 'object',
        required: ['id', 'name', 'price'],
        additionalProperties: false,
        properties: {
          id: { type: 'integer', readOnly: true },
          name: { type: 'string', minLength: 1, maxLength: 40 },
          price: { type: 'number', minimum: 0, maximum: 10000 },
          code: { type: 'string', pattern: '^[A-Z]{2}-\\d{3}$' },
          note: { type: 'string', nullable: true, maxLength: 200 },
          tags: { type: 'array', maxItems: 5, uniqueItems: true, items: { type: 'string', minLength: 1, maxLength: 20 } },
          size: { type: 'object', required: ['width'], properties: { width: { type: 'integer', minimum: 1 }, unit: { type: 'string', enum: ['cm', 'in'] } } },
          parent: ref('Item'),
        },
      },
    },
  },
};

/** What the last requests were, so a test can count what the server received. */
export const received = [];

const isText = (v, min, max) => typeof v === 'string' && v.length >= min && v.length <= max;
const isInt = (v, min, max = Infinity) => Number.isInteger(v) && v >= min && v <= max;
const isPlain = (v) => !!v && typeof v === 'object' && !Array.isArray(v);
const opt = (v, test) => v === undefined || test(v);

const itemProblem = (b) => {
  if (!isPlain(b)) return 'body must be an object';
  if (Object.keys(b).some((k) => !['id', 'name', 'price', 'code', 'note', 'tags', 'size', 'parent'].includes(k))) return 'unknown field';
  if (!isText(b.name, 1, 40)) return 'name';
  if (typeof b.price !== 'number' || b.price < 0 || b.price > 10000) return 'price';
  if (!opt(b.code, (v) => typeof v === 'string' && /^[A-Z]{2}-\d{3}$/.test(v))) return 'code';
  if (!opt(b.note, (v) => v === null || isText(v, 0, 200))) return 'note';
  if (!opt(b.tags, (v) => Array.isArray(v) && v.length <= 5 && v.every((t) => isText(t, 1, 20)) && new Set(v).size === v.length)) return 'tags';
  if (!opt(b.size, (v) => isPlain(v) && isInt(v.width, 1) && opt(v.unit, (u) => u === 'cm' || u === 'in'))) return 'size';
  if (b.parent !== undefined) return itemProblem(b.parent);
  return null;
};

/** Answers /fuzz/ requests. Returns false for anything else. */
export const handleFuzz = (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (!url.pathname.startsWith('/fuzz/')) return false;
  const chunks = [];
  req.on('data', (d) => chunks.push(d));
  req.on('end', () => {
    const raw = Buffer.concat(chunks).toString('utf8');
    received.push({ method: req.method, url: req.url, headers: req.headers, body: raw });
    if (received.length > 5000) received.shift();
    const send = (status, body) => {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const bad = (error) => send(400, { error });
    const q = url.searchParams;
    const number = (name, min, max) => {
      const text = q.get(name);
      return text === null || (/^-?\d+$/.test(text) && Number(text) >= min && Number(text) <= max);
    };
    const signedIn = req.headers.authorization === `Bearer ${TOKEN}`;
    let body;
    if (raw) {
      try {
        body = JSON.parse(raw);
      } catch {
        return bad('body is not JSON');
      }
    }
    const route = `${req.method} ${url.pathname.slice('/fuzz'.length)}`;
    switch (route) {
      case 'GET /openapi.json':
        return send(200, fuzzSpec);
      case 'GET /users':
        // Planted: any whole number will do.
        if (!number('limit', -Infinity, Infinity)) return bad('limit');
        return send(200, [{ id: 1, name: 'Ada Lovelace', age: 36 }]);
      case 'POST /users':
        if (!isPlain(body)) return bad('body');
        if (!isText(body.name, 1, 100)) return bad('name');
        if (!(typeof body.email === 'string' && /^[^\s@]+@[^\s@]+$/.test(body.email))) return bad('email');
        // Planted: null gets past the check and into code that expects a number.
        if (body.age === null) return send(500, { error: "Cannot read properties of null (reading 'toFixed')" });
        if (!isInt(body.age, 0, 150)) return bad('age');
        return send(201, { id: 2, name: body.name, age: body.age });
      case 'GET /stats':
        // Planted: nothing looks at the token.
        return send(200, { orders: 12 });
      case 'GET /products': {
        const category = q.get('category');
        if (category !== null && !['books', 'games', 'toys'].includes(category)) return bad('category');
        // Planted: one category has text prices.
        return send(200, [{ name: 'Puzzle', price: category === 'toys' ? '9.99' : 9.99 }]);
      }
      case 'POST /orders':
        if (!isPlain(body)) return bad('body');
        if (!isText(body.product, 1, 60)) return bad('product');
        if (!isInt(body.quantity, 1, 20)) return bad('quantity');
        if (!opt(body.express, (v) => typeof v === 'boolean')) return bad('express');
        if (!opt(body.address, (v) => isText(v, 1, 200))) return bad('address');
        // Planted: neither value is a problem alone.
        if (body.express === true && body.address === undefined) return send(500, { error: 'No address to deliver to' });
        return send(201, { id: 3 });
      case 'GET /search': {
        const text = q.get('q');
        if (text === null || text.length > 80) return bad('q');
        // Planted.
        if (text.includes('"')) return req.socket.destroy();
        return send(200, []);
      }
      case 'GET /reports':
        if (!q.has('days') || !number('days', 0, 365)) return bad('days');
        // Planted: no answer at all.
        if (Number(q.get('days')) === 0) return;
        return send(200, { days: Number(q.get('days')) });
      case 'GET /invoices':
        if (!number('year', 0, 9999)) return bad('year');
        if (Number(q.get('year')) === 0) {
          // Planted, and like many servers this one leaves CORS headers off its crashes.
          res.removeHeader('Access-Control-Allow-Origin');
          return send(500, { error: 'year out of range' });
        }
        return send(200, []);
      case 'GET /clean/items': {
        const tags = q.getAll('tag');
        if (!number('limit', 1, 50)) return bad('limit');
        if (q.has('sort') && !['name', '-name', 'price'].includes(q.get('sort'))) return bad('sort');
        if (tags.length > 3 || !tags.every((t) => isText(t, 1, 20))) return bad('tag');
        return send(200, [{ id: 1, name: 'Lamp', price: 20 }]);
      }
      case 'POST /clean/items': {
        if (!signedIn) return send(401, { error: 'sign in first' });
        const error = itemProblem(body);
        const saved = (item) => ({ ...item, id: 9, ...(item.parent ? { parent: saved(item.parent) } : {}) });
        return error ? bad(error) : send(201, saved(body));
      }
      default: {
        const item = /^GET \/clean\/items\/([^/]+)$/.exec(route);
        if (!item) return send(404, { error: 'not found' });
        if (!signedIn) return send(401, { error: 'sign in first' });
        if (!/^\d+$/.test(item[1]) || Number(item[1]) < 1) return bad('id');
        return Number(item[1]) > 100 ? send(404, { error: 'no such item' }) : send(200, { id: Number(item[1]), name: 'Lamp', price: 20 });
      }
    }
  });
  return true;
};
