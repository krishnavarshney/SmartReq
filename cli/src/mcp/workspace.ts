/** The workspace as the MCP server sees it: one selection, one environment, re-read when a file changes. */
import { readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import type { ContractCheck, SelectedRequest } from '../../../src/engine/run';
import type { Flow, KeyValueItem, RequestItem, Workspace } from '../../../src/types';
import { flowInputs } from '../../../src/engine/run';
import type { RequestScope } from '../../../src/utils/collection';
import { buildVariableMap, interpolateString } from '../../../src/utils/interpolation';
import { collectSecrets, makeRedactor, REDACTED, type Redactor } from '../../../src/utils/redact';
import { isSecretName } from '../../../src/utils/secrets';
import type { RunContext } from '../context';
import { UsageError } from '../errors';
import { indexRequests, selectRequests } from '../select';

export interface LoadedContext extends RunContext {
  warnings: string[];
  /** Variables for a request in this scope: globals, then the scope's, then the environment and --var. */
  forScope: (scope: RequestScope) => KeyValueItem[];
}

export interface McpOptions {
  /** Reads the workspace from disk. */
  load: () => Promise<LoadedContext>;
  contractFor: (ws: Workspace) => ContractCheck | undefined;
  /** An example value for an OpenAPI schema. Passed in so the server's bundle doesn't need the importer. */
  exampleFromSchema: (spec: unknown, schema: unknown) => unknown;
  root: string;
  /** Only these collections, folders or requests. Empty means all. */
  selectors: string[];
  allowWrites: boolean;
  /** Selectors that may write even when allowWrites is off. */
  allowWrite: string[];
  allowProtected: boolean;
  allowSave: boolean;
  /** Selectors that get a tool of their own. */
  expose: string[];
  rateLimit: number;
  timeoutMs?: number;
  /** Variables whose value came from the shell. Treated as credentials whatever they're called. */
  shellNames: string[];
  version: string;
}

export interface Snapshot extends LoadedContext {
  /** What the assistant can see, with inherited auth and variables applied. */
  requests: SelectedRequest[];
  flows: Flow[];
  contract?: ContractCheck;
  /** Files that couldn't be read. Names only: a parse error can quote a secret. */
  unreadable: string[];
  /** Secret variables without a value, lower-cased. */
  missing: Set<string>;
  mayWrite: (requestId: string | undefined) => boolean;
  /** The scoped request behind an id, selected or not. */
  saved: (requestId: string) => SelectedRequest | undefined;
  redact: Redactor;
  /** For short messages: also removes pieces of a secret, which is what a truncated error leaves. */
  redactMessage: (text: string) => string;
  hasSecret: (text: string) => boolean;
  secretNames: string[];
}

/** Paths, sizes and times of the workspace's files, to notice an edit without reading them all. */
const fingerprint = async (root: string): Promise<string> => {
  const seen: string[] = [];
  const walk = async (dir: string, depth: number) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth < 12 && !entry.name.startsWith('.') && (depth > 0 || ['collections', 'environments', 'flows'].includes(entry.name))) await walk(full, depth + 1);
      } else if (entry.name.endsWith('.json')) {
        const s = await stat(full);
        seen.push(`${full}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`);
      }
    }
  };
  await walk(root, 0);
  return seen.sort().join('\n');
};

/** `user:password@` in a URL. */
const urlPasswords = (text: string) => [...text.matchAll(/:\/\/[^/\s:@]*:([^/\s@]+)@/g)].map((m) => m[1]);

/** Every secret value anywhere in the workspace, whichever environment is active. */
const secretsOf = (ctx: RunContext, all: SelectedRequest[], shellNames: string[]) => {
  const found = new Set<string>();
  const add = (values: string[]) => values.forEach((v) => v && found.add(v));
  const everything = [...ctx.ws.globals, ...ctx.ws.environments.flatMap((e) => e.variables), ...ctx.variables, ...all.flatMap((s) => s.variables ?? [])];
  add(collectSecrets(everything));
  const shell = new Set(shellNames.map((n) => n.toLowerCase()));
  add(ctx.variables.filter((v) => shell.has(v.key.trim().toLowerCase()) && !/^https?:\/\/[^@]*$/i.test(v.value)).map((v) => v.value));
  everything.forEach((v) => add(urlPasswords(v.value)));
  for (const sel of all) {
    const { request } = sel.item;
    const map = buildVariableMap(sel.variables ?? ctx.variables);
    add(collectSecrets(sel.variables ?? ctx.variables, [request.auth]));
    add(urlPasswords(interpolateString(request.url, map)));
    const rows: KeyValueItem[] = [...request.headers, ...request.queryParams, ...(request.body.formData ?? []), ...(request.body.urlEncoded ?? [])];
    for (const row of rows) {
      if (!isSecretName(row.key)) continue;
      const value = interpolateString(row.value, map).trim();
      if (!/\{\{/.test(value)) add([value, value.replace(/^(bearer|basic|token|apikey)\s+/i, '')]);
    }
    for (const text of [request.body.jsonBody, request.body.rawBody, request.body.graphqlVariables]) {
      for (const m of (text ?? '').matchAll(/"([^"\\]{1,100})"\s*:\s*"((?:[^"\\]|\\.)*)"/g)) if (isSecretName(m[1]) && !/\{\{/.test(m[2])) add([m[2]]);
    }
  }
  return [...found];
};

const PIECE = 8;
/** Blank any run of 8 or more characters that also appears in a secret. */
const removePieces = (text: string, secrets: string[]) => {
  const pieces = new Set<string>();
  for (const s of secrets) for (let i = 0; i + PIECE <= s.length; i++) pieces.add(s.slice(i, i + PIECE));
  let out = '';
  for (let i = 0; i < text.length; ) {
    if (!pieces.has(text.slice(i, i + PIECE))) {
      out += text[i++];
      continue;
    }
    while (pieces.has(text.slice(i, i + PIECE))) i++;
    i += PIECE - 1;
    out += REDACTED;
  }
  return out;
};

const flowSteps = (flow: Flow) => {
  const cleanup = (flow as { cleanup?: unknown }).cleanup;
  return [...flow.nodes, ...(Array.isArray(cleanup) ? (cleanup as Flow['nodes']) : [])];
};
export { flowInputs, flowSteps };

export const createWorkspace = (options: McpOptions) => {
  let current: Snapshot | undefined;
  let seen = '';
  /** Every secret seen so far: a value rotated on disk is still a secret. */
  const secrets = new Set<string>();

  const read = async (): Promise<Snapshot> => {
    const ctx = await options.load();
    const every = ctx.scoped(selectRequests(ctx.ws, []));
    secretsOf(ctx, every, options.shellNames).forEach((s) => secrets.add(s));
    const known = [...secrets];
    const redact = makeRedactor(known);
    const chosen = options.selectors.length ? new Set(selectRequests(ctx.ws, options.selectors).map((s) => s.item.id)) : null;
    const requests = chosen ? every.filter((s) => chosen.has(s.item.id)) : every;
    const writable = options.allowWrite.length ? new Set(selectRequests(ctx.ws, options.allowWrite).map((s) => s.item)) : new Set<RequestItem>();
    // Copied files can share an id. Every request with it must be allowed, or none is.
    const items = selectRequests(ctx.ws, []).map((s) => s.item);
    const index = indexRequests(ctx.ws);
    const flows = (ctx.ws.flows ?? []).filter((f) => !chosen || flowSteps(f).every((n) => !n.request && chosen.has(n.requestId)));
    const own = [...ctx.variables, ...every.flatMap((s) => s.variables ?? [])];
    return {
      ...ctx,
      requests,
      flows,
      contract: options.contractFor(ctx.ws),
      unreadable: ctx.warnings.map((w) => w.split(': ')[0]),
      missing: new Set(own.filter((v) => isSecretName(v.key) && !v.value).map((v) => v.key.trim().toLowerCase())),
      mayWrite: (id) => options.allowWrites || (!!id && items.some((i) => i.id === id) && items.filter((i) => i.id === id).every((i) => writable.has(i))),
      saved: (id) => (index.has(id) ? every.find((s) => s.item.id === id) : undefined),
      redact,
      redactMessage: (text) => removePieces(redact(text), known),
      hasSecret: (text) => known.some((s) => s.length >= 6 && text.includes(s)),
      secretNames: options.shellNames,
    };
  };

  return {
    /** The workspace as it is on disk now. */
    get: async (): Promise<Snapshot> => {
      let now: string;
      try {
        now = await fingerprint(options.root);
      } catch {
        throw new UsageError("The workspace folder can't be read. Check that it still exists.");
      }
      if (!current || now !== seen) {
        current = await read();
        seen = now;
      }
      return current;
    },
    /** For error text: works even when the workspace can't be read. */
    redactMessage: (text: string) => removePieces(makeRedactor([...secrets])(text), [...secrets]),
  };
};
export type LiveWorkspace = ReturnType<typeof createWorkspace>;
