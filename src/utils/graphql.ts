/**
 * GraphQL schema loading, query validation and editor completions, on top of
 * the reference implementation (graphql-js). Imported lazily: only requests
 * with a GraphQL body pay for it.
 */
import {
  buildClientSchema,
  buildSchema,
  getIntrospectionQuery,
  getNamedType,
  isEnumType,
  isInputType,
  isInterfaceType,
  isObjectType,
  isUnionType,
  parse,
  validate,
  GraphQLError,
  type GraphQLField,
  type GraphQLNamedType,
  type GraphQLSchema,
} from 'graphql';

export type { GraphQLSchema };

export const INTROSPECTION_QUERY = getIntrospectionQuery({ descriptions: true, inputValueDeprecation: true });

/**
 * A schema from an introspection result (`{data: {__schema}}`, `{__schema}`) or SDL text.
 * Throws with a readable message when it's neither.
 */
export const loadSchema = (input: unknown): GraphQLSchema => {
  if (typeof input === 'string') {
    const text = input.trim();
    if (text.startsWith('{')) return loadSchema(JSON.parse(text));
    return buildSchema(text, { assumeValidSDL: false });
  }
  const obj = input as { data?: { __schema?: unknown }; __schema?: unknown; errors?: { message?: string }[] } | null;
  const schema = obj?.data?.__schema ?? obj?.__schema;
  if (!schema) {
    const reason = obj?.errors?.[0]?.message;
    throw new Error(reason ? `The server refused introspection: ${reason}` : 'That is not an introspection result or a GraphQL SDL file.');
  }
  return buildClientSchema({ __schema: schema } as Parameters<typeof buildClientSchema>[0]);
};

export interface QueryProblem {
  message: string;
  line?: number;
  column?: number;
}

/** `{{var}}` placeholders become same-length string literals so positions stay right. */
const maskPlaceholders = (query: string) => query.replace(/\{\{[^{}]*\}\}/g, (m) => `"${'_'.repeat(Math.max(0, m.length - 2))}"`);

/** Syntax errors always; schema errors (unknown fields, wrong arguments, bad types) when a schema is known. */
export const checkQuery = (query: string, schema?: GraphQLSchema | null): QueryProblem[] => {
  if (!query.trim()) return [];
  const toProblem = (e: GraphQLError): QueryProblem => ({ message: e.message, line: e.locations?.[0]?.line, column: e.locations?.[0]?.column });
  let doc;
  try {
    doc = parse(maskPlaceholders(query));
  } catch (e) {
    return e instanceof GraphQLError ? [toProblem(e)] : [{ message: String(e) }];
  }
  return schema ? validate(schema, doc).slice(0, 20).map(toProblem) : [];
};

/** Summary for the schema status line. */
export const describeSchema = (schema: GraphQLSchema) => {
  const types = Object.values(schema.getTypeMap()).filter((t) => !t.name.startsWith('__'));
  return {
    types: types.length,
    queries: Object.keys(schema.getQueryType()?.getFields() ?? {}).length,
    mutations: Object.keys(schema.getMutationType()?.getFields() ?? {}).length,
    subscriptions: Object.keys(schema.getSubscriptionType()?.getFields() ?? {}).length,
  };
};

// ---------------------------------------------------------------------------
// Completions

export interface Completion {
  label: string;
  kind: 'field' | 'argument' | 'type' | 'keyword' | 'variable' | 'enum' | 'fragment';
  /** Type signature, e.g. `[User!]!`. */
  detail?: string;
  documentation?: string;
  deprecated?: boolean;
}

export interface CompletionResult {
  /** Offset where the replaced word starts; the word ends at the cursor. */
  from: number;
  items: Completion[];
}

type Token = { kind: 'name' | 'punct' | 'string' | 'var'; value: string };

/** Tokens of the text before the cursor, skipping strings' contents and comments. */
const lex = (text: string): Token[] => {
  const out: Token[] = [];
  let i = 0;
  while (i < text.length) {
    const c = text[i];
    if (c === '#') {
      while (i < text.length && text[i] !== '\n') i++;
    } else if (/\s|,/.test(c)) i++;
    else if (text.startsWith('"""', i)) {
      const end = text.indexOf('"""', i + 3);
      i = end === -1 ? text.length : end + 3;
      out.push({ kind: 'string', value: '' });
    } else if (c === '"') {
      i++;
      while (i < text.length && text[i] !== '"' && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1;
      i++;
      out.push({ kind: 'string', value: '' });
    } else if (text.startsWith('...', i)) {
      out.push({ kind: 'punct', value: '...' });
      i += 3;
    } else if (c === '$') {
      const m = /^\$[_A-Za-z][_0-9A-Za-z]*/.exec(text.slice(i));
      out.push({ kind: 'var', value: m ? m[0].slice(1) : '' });
      i += m ? m[0].length : 1;
    } else if (/[_A-Za-z]/.test(c)) {
      const m = /^[_A-Za-z][_0-9A-Za-z]*/.exec(text.slice(i))!;
      out.push({ kind: 'name', value: m[0] });
      i += m[0].length;
    } else if (/[-0-9]/.test(c)) {
      const m = /^-?[0-9][0-9.eE+-]*/.exec(text.slice(i));
      i += m ? m[0].length : 1;
      out.push({ kind: 'string', value: '' });
    } else {
      out.push({ kind: 'punct', value: c });
      i++;
    }
  }
  return out;
};

type Frame =
  | { kind: 'selection'; type: GraphQLNamedType | null }
  | { kind: 'args'; field: GraphQLField<unknown, unknown> | null; used: string[] }
  | { kind: 'vardefs' }
  | { kind: 'value' };

const fieldsOf = (type: GraphQLNamedType | null) => (type && (isObjectType(type) || isInterfaceType(type)) ? type.getFields() : {});

const typeByName = (schema: GraphQLSchema, name: string | undefined) => (name ? (schema.getType(name) ?? null) : null);

/** What should be suggested at `cursor` in `text`. Returns null when there's nothing sensible. */
export const graphqlCompletions = (schema: GraphQLSchema, text: string, cursor: number): CompletionResult | null => {
  const before = text.slice(0, cursor);
  const word = /[_A-Za-z][_0-9A-Za-z]*$/.exec(before)?.[0] ?? '';
  const from = cursor - word.length;
  const isVar = before[from - 1] === '$';
  const tokens = lex(before.slice(0, isVar ? from - 1 : from));

  const stack: Frame[] = [];
  let opType: 'query' | 'mutation' | 'subscription' = 'query';
  let fragmentOn: string | undefined;
  let lastField: string | undefined;
  let typeCondition: string | undefined;
  let lastArg: string | undefined;
  const fragments: string[] = [];

  tokens.forEach((t, i) => {
    const prev = tokens[i - 1];
    const top = stack[stack.length - 1];
    if (!top) {
      if (t.kind === 'name' && (t.value === 'query' || t.value === 'mutation' || t.value === 'subscription')) {
        opType = t.value;
        fragmentOn = undefined;
      } else if (t.kind === 'name' && prev?.kind === 'name' && prev.value === 'on') fragmentOn = t.value;
      else if (t.kind === 'name' && prev?.value === 'fragment') fragments.push(t.value);
      else if (t.value === '(') stack.push({ kind: 'vardefs' });
      else if (t.value === '{') {
        const root = fragmentOn ? typeByName(schema, fragmentOn) : opType === 'mutation' ? schema.getMutationType() : opType === 'subscription' ? schema.getSubscriptionType() : schema.getQueryType();
        stack.push({ kind: 'selection', type: root ?? null });
        lastField = undefined;
      }
      return;
    }
    if (top.kind === 'vardefs') {
      if (t.value === ')') stack.pop();
      return;
    }
    if (top.kind === 'value') {
      if (t.value === '{' || t.value === '[') stack.push({ kind: 'value' });
      else if (t.value === '}' || t.value === ']') stack.pop();
      return;
    }
    if (top.kind === 'args') {
      if (t.value === ')') stack.pop();
      else if (t.value === '{' || t.value === '[') stack.push({ kind: 'value' });
      else if (t.kind === 'name' && tokens[i + 1]?.value === ':') {
        lastArg = t.value;
        top.used.push(t.value);
      }
      return;
    }
    // selection
    if (t.kind === 'name') {
      if (prev?.value === '...' && t.value !== 'on') typeCondition = undefined; // fragment spread
      else if (prev?.kind === 'name' && prev.value === 'on' && tokens[i - 2]?.value === '...') typeCondition = t.value;
      else if (t.value !== 'on') {
        lastField = t.value;
        typeCondition = undefined;
      }
    } else if (t.value === '(') {
      stack.push({ kind: 'args', field: (lastField && fieldsOf(top.type)[lastField]) || null, used: [] });
    } else if (t.value === '{') {
      const child = typeCondition ? typeByName(schema, typeCondition) : lastField === undefined ? null : (fieldsOf(top.type)[lastField] ? getNamedType(fieldsOf(top.type)[lastField].type) : null);
      stack.push({ kind: 'selection', type: child });
      lastField = undefined;
      typeCondition = undefined;
    } else if (t.value === '}') {
      stack.pop();
      lastField = undefined;
    }
  });

  const top = stack[stack.length - 1];
  const prev = tokens[tokens.length - 1];
  const lower = word.toLowerCase();
  // Prefix match, ignoring leading underscores; substring matches only once 3+ characters are typed.
  const score = (label: string) => {
    const l = label.toLowerCase().replace(/^_+/, '');
    return l.startsWith(lower) ? 0 : lower.length >= 3 && l.includes(lower) ? 1 : -1;
  };
  const finish = (items: Completion[]): CompletionResult | null => {
    const ranked = items
      .filter((c) => !word || score(c.label) >= 0)
      .sort((a, b) => score(a.label) - score(b.label) || Number(a.label.startsWith('__')) - Number(b.label.startsWith('__')) || Number(!!a.deprecated) - Number(!!b.deprecated));
    // Don't offer the exact word already typed as the only choice.
    if (ranked.length === 0 || (ranked.length === 1 && ranked[0].label === word)) return null;
    return { from, items: ranked.slice(0, 100) };
  };

  if (isVar) {
    const declared = [...new Set([...text.matchAll(/\$([_A-Za-z][_0-9A-Za-z]*)\s*:/g)].map((m) => m[1]))];
    return finish(declared.map((v) => ({ label: v, kind: 'variable' })));
  }

  const namedTypes = (pred: (t: GraphQLNamedType) => boolean) =>
    Object.values(schema.getTypeMap())
      .filter((t) => !t.name.startsWith('__') && pred(t))
      .map<Completion>((t) => ({ label: t.name, kind: 'type', documentation: t.description ?? undefined }));

  if (!top) {
    if (prev?.value === 'on') return finish(namedTypes((t) => isObjectType(t) || isInterfaceType(t) || isUnionType(t)));
    const kw = ['query', 'mutation', 'subscription', 'fragment'].filter((k) => k === 'query' || (k === 'mutation' ? !!schema.getMutationType() : k === 'subscription' ? !!schema.getSubscriptionType() : true));
    return prev && prev.kind === 'name' && ['query', 'mutation', 'subscription', 'fragment'].includes(prev.value) ? null : finish(kw.map((k) => ({ label: k, kind: 'keyword' })));
  }

  if (top.kind === 'vardefs') {
    return prev?.value === ':' || prev?.value === '[' ? finish(namedTypes((t) => isInputType(t))) : null;
  }

  if (top.kind === 'value') return null;

  if (top.kind === 'args') {
    const field = top.field;
    if (!field) return null;
    if (prev?.value === ':' && lastArg) {
      const arg = field.args.find((a) => a.name === lastArg);
      const named = arg ? getNamedType(arg.type) : null;
      if (named && isEnumType(named)) return finish(named.getValues().map((v) => ({ label: v.name, kind: 'enum', documentation: v.description ?? undefined, deprecated: !!v.deprecationReason })));
      if (named?.name === 'Boolean') return finish(['true', 'false'].map((v) => ({ label: v, kind: 'keyword' })));
      return null;
    }
    return finish(
      field.args
        .filter((a) => !top.used.includes(a.name) || a.name === word)
        .map((a) => ({ label: a.name, kind: 'argument', detail: String(a.type), documentation: a.description ?? undefined, deprecated: !!a.deprecationReason }))
    );
  }

  // Selection set
  if (prev?.value === 'on' && tokens[tokens.length - 2]?.value === '...') {
    const parent = top.type;
    const possible =
      parent && (isInterfaceType(parent) || isUnionType(parent))
        ? schema.getPossibleTypes(parent).map((t) => t.name)
        : parent
          ? [parent.name]
          : [];
    return finish(possible.map((n) => ({ label: n, kind: 'type', documentation: schema.getType(n)?.description ?? undefined })));
  }
  if (prev?.value === '...') return finish([{ label: 'on', kind: 'keyword' }, ...fragments.map((f) => ({ label: f, kind: 'fragment' as const }))]);
  const type = top.type;
  if (!type) return null;
  if (isUnionType(type)) return finish([{ label: '__typename', kind: 'field', detail: 'String!' }]);
  const fields = Object.values(fieldsOf(type)).map<Completion>((f) => ({
    label: f.name,
    kind: 'field',
    detail: `${f.args.length ? `(${f.args.map((a) => `${a.name}: ${a.type}`).join(', ')}) ` : ''}${String(f.type)}`,
    documentation: f.description ?? undefined,
    deprecated: !!f.deprecationReason,
  }));
  return finish([...fields, { label: '__typename', kind: 'field', detail: 'String!' }]);
};
