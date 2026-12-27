import { describe, expect, it } from 'vitest';
import {
  checkContract,
  contractTestResult,
  findOperation,
  isSafePattern,
  MAX_PATTERN_INPUT_LENGTH,
  MAX_PATTERN_LENGTH,
  validateSchema,
} from './contract';

const spec = {
  openapi: '3.0.3',
  servers: [{ url: 'https://api.example.com/v1' }],
  paths: {
    '/users/{id}': {
      get: {
        responses: {
          200: { description: 'ok', content: { 'application/json': { schema: { $ref: '#/components/schemas/User' } } } },
          '4XX': { description: 'err', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } },
        },
      },
      delete: { responses: { 204: { description: 'gone' } } },
    },
    '/users/me': { get: { responses: { 200: { description: 'me', content: { 'application/json': { schema: { type: 'object', required: ['me'] } } } } } } },
    '/report': { get: { responses: { 200: { description: 'csv', content: { 'text/csv': { schema: { type: 'string' } } } } } } },
  },
  components: {
    schemas: {
      User: {
        type: 'object',
        required: ['id', 'name', 'email'],
        properties: {
          id: { type: 'integer', minimum: 1 },
          name: { type: 'string', minLength: 1 },
          email: { type: 'string', format: 'email' },
          role: { type: 'string', enum: ['admin', 'member'] },
          nickname: { type: 'string', nullable: true },
          password: { type: 'string', writeOnly: true },
          tags: { type: 'array', items: { type: 'string' }, maxItems: 3 },
          address: { $ref: '#/components/schemas/Address' },
          pet: { oneOf: [{ $ref: '#/components/schemas/Cat' }, { $ref: '#/components/schemas/Dog' }] },
        },
      },
      Address: { type: 'object', additionalProperties: false, properties: { city: { type: 'string' } } },
      Cat: { type: 'object', required: ['meows'], properties: { meows: { type: 'boolean' } } },
      Dog: { type: 'object', required: ['barks'], properties: { barks: { type: 'boolean' } } },
      Error: { type: 'object', required: ['error'], properties: { error: { type: 'string' } } },
    },
  },
};

const json = { 'content-type': 'application/json; charset=utf-8' };
const user = { id: 1, name: 'Ada', email: 'ada@example.com', role: 'admin', nickname: null, tags: ['a'], address: { city: 'London' }, pet: { meows: true } };

describe('findOperation', () => {
  it('matches through the server base path and prefers literal segments', () => {
    expect(findOperation(spec, 'GET', 'https://api.example.com/v1/users/42')?.template).toBe('/users/{id}');
    expect(findOperation(spec, 'GET', 'https://api.example.com/v1/users/me')?.template).toBe('/users/me');
    expect(findOperation(spec, 'DELETE', 'http://localhost:3000/v1/users/9')?.template).toBe('/users/{id}');
  });
  it('falls back to the path tail (gateways, other prefixes) and rejects unknown methods/paths', () => {
    expect(findOperation(spec, 'GET', 'https://gw.example.com/svc/users/5')?.template).toBe('/users/{id}');
    expect(findOperation(spec, 'POST', 'https://api.example.com/v1/users/5')).toBeNull();
    expect(findOperation(spec, 'GET', 'https://api.example.com/v1/orders')).toBeNull();
  });
  it('handles Swagger 2 basePath and server variables', () => {
    const s2 = { swagger: '2.0', basePath: '/api', paths: { '/pets': { get: { responses: { 200: { schema: { type: 'array' } } } } } } };
    expect(findOperation(s2, 'GET', 'http://x/api/pets')?.template).toBe('/pets');
    const vars = { openapi: '3.0.0', servers: [{ url: 'https://{env}.example.com/{version}' }], paths: { '/a': { get: { responses: {} } } } };
    expect(findOperation(vars, 'GET', 'https://prod.example.com/v2/a')?.template).toBe('/a');
  });
});

describe('checkContract', () => {
  it('passes a conforming response', () => {
    const r = checkContract(spec, 'GET', 'https://api.example.com/v1/users/1', { status: 200, headers: json, body: user });
    expect(r).toMatchObject({ operation: 'GET /users/{id}', responseKey: '200', matched: true, issues: [] });
    expect(contractTestResult(r)).toEqual({ name: 'Matches the OpenAPI contract (GET /users/{id} → 200)', passed: true });
  });

  it('reports every schema problem with its location', () => {
    const bad = { id: 0, name: '', email: 'nope', role: 'owner', nickname: 3, tags: ['a', 'b', 'c', 'd'], address: { city: 'x', zip: '1' }, pet: { quacks: true } };
    const r = checkContract(spec, 'GET', 'https://api.example.com/v1/users/1', { status: 200, headers: json, body: bad });
    const lines = r.issues.map((i) => `${i.path} ${i.message}`);
    expect(lines).toEqual(
      expect.arrayContaining([
        '$.id should be >= 1',
        '$.name should be at least 1 characters',
        '$.email should be a valid email, got "nope"',
        '$.role should be one of "admin", "member", got "owner"',
        '$.nickname should be string, got integer 3',
        '$.tags should have at most 3 items',
        '$.address.zip is not in the schema (additionalProperties: false)',
        '$.pet is missing required property "meows"',
      ])
    );
    const t = contractTestResult(r)!;
    expect(t.passed).toBe(false);
    expect(t.error).toMatch(/\(\+\d+ more\)$/);
  });

  it('does not require writeOnly properties and accepts JSON text bodies', () => {
    const r = checkContract(spec, 'GET', 'https://api.example.com/v1/users/1', { status: 200, headers: json, body: JSON.stringify({ id: 2, name: 'B', email: 'b@b.io' }) });
    expect(r.issues).toEqual([]);
  });

  it('uses status ranges, and flags undocumented statuses and content types', () => {
    expect(checkContract(spec, 'GET', 'https://api.example.com/v1/users/1', { status: 404, headers: json, body: { error: 'nf' } }).responseKey).toBe('4XX');
    expect(checkContract(spec, 'GET', 'https://api.example.com/v1/users/1', { status: 500, headers: json, body: {} }).issues[0].message).toBe(
      "Status 500 isn't documented (documented: 200, 4XX)"
    );
    expect(checkContract(spec, 'GET', 'https://api.example.com/v1/users/1', { status: 200, headers: { 'Content-Type': 'text/html' }, body: '<p>' }).issues[0].message).toMatch(
      /^Content-Type text\/html isn't documented for 200/
    );
    expect(checkContract(spec, 'GET', 'https://api.example.com/v1/users/1', { status: 200, headers: json, body: '{oops' }).issues[0].message).toBe('Body is not valid JSON');
  });

  it('passes responses with no body schema and skips requests the spec does not describe', () => {
    expect(checkContract(spec, 'DELETE', 'https://api.example.com/v1/users/1', { status: 204, headers: {}, body: '' }).issues).toEqual([]);
    expect(checkContract(spec, 'GET', 'https://api.example.com/v1/report', { status: 200, headers: { 'content-type': 'text/csv' }, body: 'a,b' }).issues).toEqual([]);
    const none = checkContract(spec, 'GET', 'https://other.example.com/nothing', { status: 200, headers: {}, body: {} });
    expect(none.matched).toBe(false);
    expect(contractTestResult(none)).toBeNull();
  });
});

describe('validateSchema', () => {
  it('supports OpenAPI 3.1 type arrays, const and exclusive bounds', () => {
    expect(validateSchema({}, { type: ['string', 'null'] }, null)).toEqual([]);
    expect(validateSchema({}, { const: 'x' }, 'y')[0].message).toBe('should be "x"');
    expect(validateSchema({}, { type: 'number', exclusiveMinimum: 0 }, 0)[0].message).toBe('should be > 0');
    expect(validateSchema({}, { type: 'number', minimum: 0, exclusiveMinimum: true }, 0)[0].message).toBe('should be > 0');
    expect(validateSchema({}, { type: 'integer' }, 1.5)[0].message).toBe('should be integer, got number 1.5');
    expect(validateSchema({}, { type: 'number' }, 2)).toEqual([]);
  });
  it('survives recursive schemas', () => {
    const root = { components: { schemas: { Node: { type: 'object', properties: { child: { $ref: '#/components/schemas/Node' } } } } } };
    const value = { child: { child: { child: { child: 'oops' } } } };
    expect(validateSchema(root, { $ref: '#/components/schemas/Node' }, value)[0].path).toBe('$.child.child.child.child');
  });

  it('enforces safe patterns and rejects unsafe ReDoS patterns without hanging', () => {
    expect(validateSchema({}, { type: 'string', pattern: '^[a-z]+$' }, 'abc')).toEqual([]);
    expect(validateSchema({}, { type: 'string', pattern: '^[a-z]+$' }, '123')[0].message).toBe('should match ^[a-z]+$');
    expect(validateSchema({}, { type: 'string', pattern: '^(\\d{1,3}\\.){3}\\d{1,3}$' }, '127.0.0.1')).toEqual([]);
    expect(validateSchema({}, { type: 'string', pattern: '^(active|inactive)$' }, 'pending')[0].message).toBe('should match ^(active|inactive)$');

    // Repeated array-item validation reuses the cached RegExp.
    const arrIssues = validateSchema({}, { type: 'array', items: { type: 'string', pattern: '^[a-z]+$' } }, ['ok', 'BAD', 'fine']);
    expect(arrIssues).toEqual([{ path: '$[1]', message: 'should match ^[a-z]+$' }]);

    const unsafePatterns = ['^(a+)+$', '^([a-z]+)*$', '^(a|aa)+$', '^(a+)\\1+$', '^a+a+$', 'a'.repeat(MAX_PATTERN_LENGTH + 1)];
    const adversarialInput = `${'a'.repeat(28)}!`;
    for (const pattern of unsafePatterns) {
      expect(isSafePattern(pattern)).toBe(false);
      const start = performance.now();
      // Not run, but reported as unchecked instead of silently passing.
      expect(validateSchema({}, { type: 'string', pattern }, adversarialInput)).toEqual([
        { path: '$', message: `pattern ${pattern} not checked (too complex to run safely)`, severity: 'warning' },
      ]);
      expect(performance.now() - start).toBeLessThan(50);
    }

    // Skips pattern evaluation on overly long input strings, and says so.
    const long = validateSchema({}, { type: 'string', pattern: '^[a-z]+$' }, `${'a'.repeat(MAX_PATTERN_INPUT_LENGTH)}!`);
    expect(long).toHaveLength(1);
    expect(long[0].severity).toBe('warning');
    expect(long[0].message).toMatch(/not checked \(value is over/);
  });

  it('reports a skipped pattern once per array and never fails the contract on it', () => {
    const issues = validateSchema({}, { type: 'array', items: { type: 'string', pattern: '^(a+)+$' } }, ['a', 'b', 'c']);
    expect(issues).toHaveLength(1);
    expect(issues[0].severity).toBe('warning');

    const result = contractTestResult({ operation: 'GET /x', responseKey: '200', matched: true, issues });
    expect(result?.passed).toBe(true);
    expect(result?.name).toMatch(/\(1 pattern not checked\)$/);

    // A real error still fails, and the warning doesn't count against the shown errors.
    const failing = contractTestResult({
      operation: 'GET /x',
      matched: true,
      issues: [...issues, { path: '$.id', message: 'should be integer' }],
    });
    expect(failing?.passed).toBe(false);
    expect(failing?.error).toBe('$.id should be integer');
  });

  it('treats a oneOf branch with only warnings as a match', () => {
    const schema = { oneOf: [{ type: 'integer' }, { type: 'string', pattern: '^(a+)+$' }] };
    const issues = validateSchema({}, schema, 'zzz');
    expect(issues.filter((i) => i.severity !== 'warning')).toEqual([]);
    expect(issues).toHaveLength(1);
  });

  it('completes checkContract quickly when a spec uses a nested-quantifier pattern', () => {
    const redosSpec = {
      openapi: '3.0.3',
      paths: {
        '/check': {
          get: {
            responses: {
              200: {
                description: 'ok',
                content: { 'application/json': { schema: { type: 'string', pattern: '^(a+)+$' } } },
              },
            },
          },
        },
      },
    };
    const start = performance.now();
    const result = checkContract(redosSpec, 'GET', 'http://127.0.0.1/check', {
      status: 200,
      headers: json,
      body: JSON.stringify(`${'a'.repeat(25)}!`),
    });
    expect(performance.now() - start).toBeLessThan(50);
    expect(result.matched).toBe(true);
    expect(result.issues.map((i) => i.severity)).toEqual(['warning']);
    expect(contractTestResult(result)?.passed).toBe(true);
  });
});

it('rejects other values where only null is allowed', () => {
  expect(validateSchema({}, { type: 'null' }, null)).toEqual([]);
  expect(validateSchema({}, { type: 'null' }, 'x').map((i) => i.message)).toEqual(['should be null, got string "x"']);
  expect(validateSchema({}, { oneOf: [{ type: 'integer' }, { type: ['null'] }] }, 'x')).toHaveLength(1);
});
