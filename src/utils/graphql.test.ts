import { describe, expect, it } from 'vitest';
import { checkQuery, describeSchema, graphqlCompletions, loadSchema } from './graphql';

const SDL = `
  """A person"""
  type User { id: ID!, name: String, email: String @deprecated(reason: "use contact"), posts(first: Int, order: Order): [Post!]! }
  type Post { id: ID!, title: String! }
  enum Order { NEWEST, OLDEST }
  interface Node { id: ID! }
  union SearchResult = User | Post
  type Query { user(id: ID!, active: Boolean): User, search(term: String!): [SearchResult!]!, node(id: ID!): Node }
  type Mutation { rename(id: ID!, name: String!): User }
`;
const schema = loadSchema(SDL);

/** Completion labels at the `|` marker. */
const at = (marked: string) => {
  const cursor = marked.indexOf('|');
  const r = graphqlCompletions(schema, marked.replace('|', ''), cursor);
  return r?.items.map((i) => i.label) ?? [];
};

describe('GraphQL schema and validation', () => {
  it('loads SDL and introspection results, and explains bad input', () => {
    expect(describeSchema(schema)).toMatchObject({ queries: 3, mutations: 1, subscriptions: 0 });
    expect(() => loadSchema({ errors: [{ message: 'introspection disabled' }] })).toThrow('refused introspection: introspection disabled');
    expect(() => loadSchema({ hello: 1 })).toThrow('not an introspection result');
  });

  it('reports syntax and schema errors with positions and suggestions', () => {
    expect(checkQuery('{ user(id: 1) { nme } }', schema)[0]).toMatchObject({ message: expect.stringContaining('Did you mean "name"'), line: 1, column: 17 });
    expect(checkQuery('{ user(id: 1) { id }', schema)[0].message).toMatch(/Syntax Error/);
    expect(checkQuery('{ user { id } }', schema)[0].message).toMatch(/argument "id" of type "ID!" is required/);
    expect(checkQuery('query($id: ID!) { user(id: $id) { name } }', schema)).toEqual([]);
    // {{placeholders}} don't count as syntax errors, and without a schema only syntax is checked.
    expect(checkQuery('{ user(id: {{userId}}) { name } }', schema)).toEqual([]);
    expect(checkQuery('{ anything }', null)).toEqual([]);
  });
});

describe('graphqlCompletions', () => {
  it('suggests root fields, nested fields and filters by the typed prefix', () => {
    expect(at('{ |')).toEqual(['user', 'search', 'node', '__typename']);
    expect(at('query Q { user(id: 1) { na| } }')).toEqual(['name']);
    expect(at('{ user(id: 1) { posts { t| } } }')).toEqual(['title', '__typename']);
    expect(at('mutation { r| }')).toEqual(['rename']);
  });

  it('puts deprecated fields last', () => {
    expect(at('{ user(id: 1) { | } }').slice(-2)).toEqual(['email', '__typename']);
  });

  it('suggests unused arguments and enum or boolean values', () => {
    expect(at('{ user(id: 1, |) }')).toEqual(['active']);
    expect(at('{ user(id: 1) { posts(order: |) } }')).toEqual(['NEWEST', 'OLDEST']);
    expect(at('{ user(id: 1, active: |) }')).toEqual(['true', 'false']);
  });

  it('handles fragments, inline fragments and union members', () => {
    expect(at('{ search(term: "x") { ... on | } }')).toEqual(['User', 'Post']);
    expect(at('{ search(term: "x") { ... on Post { ti| } } }')).toEqual(['title']);
    expect(at('fragment F on User { em| }')).toEqual(['email']);
    expect(at('{ search(term: "}") { | } }')).toEqual(['__typename']);
  });

  it('suggests keywords at the top level, input types in variables and declared variables', () => {
    expect(at('|')).toEqual(['query', 'mutation', 'fragment']);
    expect(at('query ($o: Or|')).toEqual(['Order']);
    expect(at('query ($id: ID!, $order: Order) { user(id: $|) }')).toEqual(['id', 'order']);
  });
});
