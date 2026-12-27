/**
 * Rules for sending a saved request with values that came from a model. The model may be steered
 * by text it read in a response, so its values are treated as hostile: they can fill in data, but
 * not choose the host, a credential, the method, or anything else about the request.
 *
 * Two layers. Names are checked first, so the refusal can say what's wrong. Then the finished
 * request is compared with the one that would have been sent without the model's values, which
 * catches what a pre-request script does with them.
 */
import { buildFinalRequest, normalizeUrl } from '../api';
import type { ApiRequest, FinalApiRequest, KeyValueItem } from '../types';
import { isDynamicVariable } from '../utils/interpolation';
import { extractVariableNames, splitUrl } from '../utils/http-data';
import { isSecretName } from '../utils/secrets';
import type { HookContext, SendHooks } from './run';

/** The request was refused by a safety rule. Nothing was sent. */
export class GuardError extends Error {}

export type Lock = 'host' | 'secret';

const lower = (s: string) => s.trim().toLowerCase();
const isStepRef = (name: string) => /^steps\.\d/i.test(name);
const namesIn = (text: string | undefined) => extractVariableNames(text ?? '').filter((n) => !isStepRef(n) && !isDynamicVariable(n));

/** What a name stands for: a step input's template, else the workspace variable's value. */
type Lookup = (name: string) => string | undefined;
const lookupIn = (variables: KeyValueItem[], inputs: [string, string][] = []): Lookup => {
  const values = new Map(variables.filter((v) => v.enabled !== false && v.key).map((v) => [lower(v.key), v.value]));
  inputs.forEach(([name, template]) => values.set(lower(name), template));
  return (name) => values.get(lower(name));
};

/** Every variable `text` uses, including the ones other variables expand into. Lower-cased name to name as written. */
const reach = (text: string | undefined, lookup: Lookup, found = new Map<string, string>()) => {
  for (const name of namesIn(text)) {
    const key = lower(name);
    if (found.has(key)) continue;
    found.set(key, name);
    reach(lookup(name), lookup, found);
  }
  return found;
};

/** The part of a URL that decides where it goes: everything before the path. */
const hostPart = (url: string) => {
  const { base } = splitUrl(url);
  const scheme = /^\s*(?:[a-z][a-z0-9+.-]*:)?\/\//i.exec(base)?.[0].length ?? 0;
  const slash = base.indexOf('/', scheme);
  return slash === -1 ? base : base.slice(0, slash);
};

const reachHost = (url: string, lookup: Lookup, found = new Set<string>()) => {
  for (const name of namesIn(hostPart(url))) {
    if (found.has(lower(name))) continue;
    found.add(lower(name));
    const value = lookup(name);
    if (value) reachHost(value, lookup, found);
  }
  return found;
};

const on = <T extends { key: string; enabled?: boolean }>(rows: T[] | undefined) => (rows ?? []).filter((r) => r.enabled !== false && r.key?.trim());

/** Every template string in the parts of the request that are sent. */
const templatesOf = (r: ApiRequest): string[] => {
  const rows = (items: KeyValueItem[] | undefined) => on(items).flatMap((i) => [i.key, i.value]);
  const b = r.body;
  const body =
    r.method === 'GET' || r.method === 'HEAD'
      ? []
      : b.type === 'json'
        ? [b.jsonBody]
        : b.type === 'raw'
          ? [b.rawBody]
          : b.type === 'graphql'
            ? [b.graphqlQuery, b.graphqlVariables]
            : b.type === 'form-data'
              ? rows(b.formData)
              : b.type === 'x-www-form-urlencoded'
                ? rows(b.urlEncoded)
                : [];
  return [r.url, ...rows(r.queryParams), ...on(r.pathVariables).map((p) => p.value), ...rows(r.headers), ...authTemplates(r), ...body].filter((s): s is string => !!s);
};

const authTemplates = ({ auth: a }: ApiRequest): string[] => {
  const used =
    a.type === 'bearer' || a.type === 'jwt'
      ? [a.token]
      : a.type === 'basic'
        ? [a.basicUser, a.basicPass]
        : a.type === 'apiKey'
          ? [a.apiKeyKey, a.apiKeyValue]
          : a.type === 'oauth2'
            ? [a.oauth2?.accessToken]
            : [];
  return used.filter((s): s is string => !!s);
};

/** Variables a pre-request script reads by name. */
const scriptReads = (script: string | undefined) =>
  [...(script ?? '').matchAll(/pm\s*\.\s*(?:variables|environment|globals)\s*\.\s*(?:get|has)\s*\(\s*(['"`])([^'"`\n]+)\1\s*\)/g)].map((m) => m[2].trim());

export interface TakenVariable {
  name: string;
  /** Set when it can't be given: it decides the host, or it's a credential. */
  lock?: Lock;
}

/**
 * Turn literal `:name` path segments into variables of that name, so they can be given like any
 * other. A segment already filled from a variable is left alone. Without `names`, opens them all.
 */
export const openPathVariables = (request: ApiRequest, names?: string[]): ApiRequest => {
  if (!request.pathVariables?.length) return request;
  const wanted = names && new Set(names.map(lower));
  return {
    ...request,
    pathVariables: request.pathVariables.map((p) => (p.key && !namesIn(p.value).length && (!wanted || wanted.has(lower(p.key))) ? { ...p, value: `{{${p.key}}}`, enabled: true } : p)),
  };
};

/** Every variable the request uses, and which of them a model may not set. */
export const variablesTaken = (
  request: ApiRequest,
  variables: KeyValueItem[],
  { inputs = [], secretNames = [] }: { inputs?: [string, string][]; secretNames?: Iterable<string> } = {}
): TakenVariable[] => {
  const lookup = lookupIn(variables, inputs);
  const all = new Map<string, string>();
  templatesOf(request).forEach((t) => reach(t, lookup, all));
  scriptReads(request.preRequestScript).forEach((n) => {
    if (!all.has(lower(n))) all.set(lower(n), n);
    reach(lookup(n), lookup, all);
  });

  const host = reachHost(request.url, lookup);
  const credentials = new Map<string, string>();
  authTemplates(request).forEach((t) => reach(t, lookup, credentials));
  const rows = [...on(request.headers), ...on(request.queryParams), ...on(request.body.formData), ...on(request.body.urlEncoded)];
  rows.filter((r) => isSecretName(r.key)).forEach((r) => reach(r.value, lookup, credentials));
  const named = new Set([...secretNames].map(lower));
  for (const [key, name] of [...all]) if (named.has(key) || isSecretName(name)) reach(`{{${name}}}`, lookup, credentials);

  return [...all].map(([key, name]) => ({ name, ...(host.has(key) ? { lock: 'host' as const } : credentials.has(key) ? { lock: 'secret' as const } : {}) }));
};

export const lockReason = (name: string, lock: Lock) =>
  lock === 'host' ? `"${name}" decides which host the request goes to, so it can't be set here.` : `"${name}" is a credential or is used to build one, so it can't be set here.`;

/* ------------------------------------------------------------------ */
/* Comparing the finished request                                      */
/* ------------------------------------------------------------------ */

const OVERRIDE_HEADERS = ['x-http-method-override', 'x-http-method', 'x-method-override'];
const sentHeaders = (r: FinalApiRequest) => r.headers.filter((h) => h.enabled !== false && h.key.trim()).map((h) => [lower(h.key), h.value] as const);

const parsed = (r: FinalApiRequest): URL | null => {
  try {
    return new URL(normalizeUrl(r.url));
  } catch {
    return null;
  }
};

/** Method overrides that some servers honour, wherever they're sent. */
const overrides = (r: FinalApiRequest) => [
  ...sentHeaders(r).filter(([k]) => OVERRIDE_HEADERS.includes(k)).map(([, v]) => v),
  ...(parsed(r)?.searchParams.getAll('_method') ?? []),
  ...(r.bodyStructure ?? []).filter((f) => lower(f.key) === '_method').map((f) => f.value),
];

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS'];
/** The method to judge the request by. Anything that isn't known to be read-only counts as a write. */
export const writeMethod = (r: FinalApiRequest): string | null => {
  if (!SAFE_METHODS.includes(r.method.toUpperCase())) return r.method.toUpperCase();
  const other = overrides(r).find((m) => !SAFE_METHODS.includes(m.trim().toUpperCase()));
  return other === undefined ? null : other.trim().toUpperCase();
};

/** What must stay exactly as it is without the model's values. */
const route = (r: FinalApiRequest) => {
  const u = parsed(r);
  return JSON.stringify([
    u ? [u.origin, u.username, u.password] : normalizeUrl(r.url).split('/').slice(0, 3),
    r.method,
    sentHeaders(r).filter(([k]) => k === 'host' || k === ':authority').map(([, v]) => v),
    overrides(r),
  ]);
};

/** The request's layout: fixed path segments, and the names of everything that's sent. */
interface Layout {
  segments: string[];
  names: string;
}
const layout = (r: FinalApiRequest): Layout => {
  const u = parsed(r);
  return {
    segments: u ? u.pathname.split('/') : [r.url],
    names: JSON.stringify([
      u ? [...u.searchParams.keys()] : [],
      sentHeaders(r).map(([k, v]) => (k === 'cookie' ? `${k}:${v.split(';').length}` : k)).sort(),
      (r.bodyStructure ?? []).map((f) => f.key),
    ]),
  };
};
/** Built with two different stand-ins, `a` and `b` differ only where a given value belongs. */
const fits = (final: Layout, a: Layout, b: Layout) =>
  a.names === b.names && final.names === a.names && final.segments.length === a.segments.length && a.segments.length === b.segments.length && final.segments.every((s, i) => s === a.segments[i] || a.segments[i] !== b.segments[i]);

/* ------------------------------------------------------------------ */
/* The guard                                                           */
/* ------------------------------------------------------------------ */

const decoded = (s: string) => {
  try {
    return decodeURIComponent(s).toLowerCase();
  } catch {
    return s.toLowerCase();
  }
};

/** Does `value` repeat something the model sent? Short values must match exactly. */
const echoes = (value: string, given: string[]) => {
  const v = decoded(value);
  return v !== '' && given.some((g) => v === g || (g.length >= 4 && v.includes(g)) || (v.length >= 4 && g.includes(v)));
};

/** Raw bodies have no escaping of their own, so refuse what would break out of the format. */
const checkRawBody = (request: ApiRequest, final: FinalApiRequest, untrusted: Set<string>, values: Record<string, string>, lookup: Lookup) => {
  if (request.body.type !== 'raw' || final.body === undefined || /json/i.test(request.body.rawContentType ?? '')) return;
  const text = request.body.rawBody ?? '';
  const type = `${request.body.rawContentType ?? ''} ${sentHeaders(final).find(([k]) => k === 'content-type')?.[1] ?? ''}`;
  const looksJson = /json/i.test(type) || /^\s*[[{](?!\{)/.test(text);
  const looksMarkup = /xml|html/i.test(type) || /^\s*</.test(text);
  const looksForm = /x-www-form-urlencoded/i.test(type);
  // eslint-disable-next-line no-control-regex
  const bad = looksJson ? /["\\\u0000-\u001f]/ : looksMarkup ? /[<>&"']/ : looksForm ? /[&=+%#]/ : /[\u0000-\u0008\u000a-\u001f]/;
  for (const [key, name] of reach(text, lookup)) {
    if (untrusted.has(key) && bad.test(values[key] ?? '')) throw new GuardError(`"${name}" has a character that could change the structure of this request's body.`);
  }
};

export interface GuardOptions {
  /** Values from the model, by variable name. */
  given: Record<string, string>;
  /** Why this request may not write, or null when it may. Asked only for writes. */
  refuseWrite: (ctx: HookContext, method: string) => string | null;
  /** Called last, just before each request or followed redirect goes out. Throw to stop it. */
  beforeSend?: () => void;
  /** Variables to treat as credentials whatever they're called. */
  secretNames?: Iterable<string>;
  signal?: AbortSignal;
}

/** Hooks for runRequests, runFlow and sendOne that enforce the rules on every request. */
export const createGuard = (options: GuardOptions) => {
  const given = new Map(Object.entries(options.given).map(([k, v]) => [lower(k), v]));
  const sentValues = [...given.values()].map(decoded).filter(Boolean);
  for (const [name, value] of given) {
    // A script can put a value back into a template, where this would pull in another variable.
    if (value.includes('{{')) throw new GuardError(`"${name}" contains "{{". Values can't refer to other variables.`);
  }

  return (ctx: HookContext): SendHooks => {
    const { request, variables, inputs = [] } = ctx;
    if (options.signal?.aborted) throw new GuardError('Cancelled before this request was sent.');
    const data = Object.fromEntries(Object.entries(ctx.data).map(([k, v]) => [lower(k), v]));
    const lookup = lookupIn(variables, inputs);
    const templates = new Map(inputs.map(([name, template]) => [lower(name), template]));

    // Set by the model, directly or through a step input. The locks apply to these.
    const direct = new Set(Object.keys(data).filter((k) => given.has(k) && given.get(k) === data[k] && !templates.has(k)));
    // Also values the server sent back that repeat the model's: they need escaping just the same.
    const untrusted = new Set(direct);
    for (const [k, v] of Object.entries(data)) if (echoes(v, sentValues)) untrusted.add(k);
    // A template reads the values from before any input was filled in, so follow the names there.
    // An input can reuse the name it reads ("id" from "{{id}}"), which hides the original in `data`.
    if (templates.size) {
      const before = Object.entries(ctx.before ?? ctx.data).map(([k, v]) => [lower(k), v] as const);
      const directBefore = new Set(before.filter(([k, v]) => given.has(k) && given.get(k) === v).map(([k]) => k));
      const untrustedBefore = new Set([...directBefore, ...before.filter(([, v]) => echoes(v, sentValues)).map(([k]) => k)]);
      const workspaceLookup = lookupIn(variables);
      for (const [name, template] of templates) {
        const uses = [...reach(template, workspaceLookup).keys(), ...[...template.matchAll(/\{\{\s*(steps\.[^{}]+?)\s*\}\}/gi)].map((m) => lower(m[1]))];
        if (uses.some((u) => directBefore.has(u))) direct.add(name);
        if (uses.some((u) => untrustedBefore.has(u))) untrusted.add(name);
      }
    }

    for (const { name, lock } of direct.size ? variablesTaken(request, variables, { inputs, secretNames: options.secretNames }) : []) {
      if (lock && direct.has(lower(name))) throw new GuardError(lockReason(name, lock));
    }

    const derived = new Set<string>();
    let values = data;
    let check: ((final: FinalApiRequest) => void) | undefined;
    let onScript: NonNullable<SendHooks['build']>['onScript'];

    if (untrusted.size) {
      const kept = Object.fromEntries(Object.entries(data).filter(([k]) => !untrusted.has(k)));
      const workspace = lookupIn(variables);
      /** The request without the model's values. Ones the workspace doesn't have get a stand-in. */
      const without = (standIn: string, always: boolean) => {
        let scriptVariables: Record<string, string> = {};
        const filled = Object.fromEntries([...untrusted].filter((k) => always || !workspace(k)).map((k) => [k, standIn]));
        const final = buildFinalRequest(request, { ...kept, ...filled }, variables, { onScript: (r) => void (scriptVariables = r.variables) });
        return { final, scriptVariables };
      };
      const plain = without('1', false);
      onScript = (result) => {
        values = result.variables;
        for (const [k, v] of Object.entries(result.variables)) if (!untrusted.has(k) && plain.scriptVariables[k] !== v) derived.add(k);
        return derived;
      };
      check = (final) => {
        if (route(final) !== route(plain.final)) throw new GuardError('The values given change the host, the method or a routing header of this request.');
        if (final.preRequestError) return;
        // Templates escape most of what they insert. A script doesn't, so check every value kept to its place.
        const mine = layout(final);
        const [one, two] = [without('1', true).final, without('2', true).final];
        const same = layout(plain.final);
        const ok = fits(mine, same, same) || (!one.preRequestError && !two.preRequestError && fits(mine, layout(one), layout(two)));
        if (!ok) throw new GuardError("The values given change more than their own place in the request.");
      };
    }

    return {
      build: { untrusted, ...(onScript ? { onScript } : {}) },
      sameOriginRedirects: true,
      signal: options.signal,
      beforeRedirect: () => options.beforeSend?.(),
      beforeSend: (final) => {
        check?.(final);
        if (untrusted.size) checkRawBody(request, final, new Set([...untrusted, ...derived]), values, lookup);
        const method = writeMethod(final);
        const refused = method && options.refuseWrite(ctx, method);
        if (refused) throw new GuardError(refused);
        if (!final.preRequestError) options.beforeSend?.();
      },
    };
  };
};

