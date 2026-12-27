/**
 * What the workspace can do, as plain facts: each request, what it needs, what it returns, and
 * which request can supply what. The wiring is found here, so the model mostly picks and orders.
 *
 * An entry holds names, methods, URL templates and field types. No values, hosts, auth details,
 * scripts or headers get in, because entries are what prompts are made of.
 */
import type { Collection, KeyValueItem, RequestItem, RequestNode } from '../../types';
import { applyScope, layerVariables, scopeOf } from '../../utils/collection';
import { splitUrl, extractVariableNames, parseQueryString } from '../../utils/http-data';
import { isDynamicVariable } from '../../utils/interpolation';
import { isMutatingMethod } from '../../utils/protectedEnv';
import { pathStart, variableUses, type VariablePlace } from '../flowStep';
import { entityName, isPlainKey, isVariableSegment, looksLikeData, meaningOf, ownerOf, pathSegments, resourceOf, singular, words, type Meaning } from './names';
import { shapeOfResponse, type ResponseShape } from './shapes';

/** A field of one request that can fill a need of another. */
export interface Supplier {
  /** Catalogue key of the request. */
  key: string;
  path: string;
  /** False when the response isn't known, so the path is a guess from the usual conventions. */
  confirmed: boolean;
  /** The request makes the thing: a new user, a new session. */
  creates: boolean;
  score: number;
}

export interface Need {
  name: string;
  place: VariablePlace;
  /** `:name` in the path. */
  pathVariable: boolean;
  /** `script`: the request's own pre-request script sets it. */
  value: 'set' | 'empty' | 'none' | 'script';
  meaning: Meaning;
  /** Best first. */
  suppliers: Supplier[];
}

export interface CatalogueEntry {
  /** Short, readable id used in prompts and plans. */
  key: string;
  requestId: string;
  name: string;
  /** Collection and folders. */
  folder: string;
  collectionId: string;
  method: string;
  /** URL template without its host. */
  url: string;
  writes: boolean;
  /** Variables in the host that have no value. They aren't a plan's to fill, so they're only pointed out. */
  unsetHost: string[];
  needs: Need[];
  shape: ResponseShape;
}

export interface Catalogue {
  entries: CatalogueEntry[];
  /** Lower-cased variables that decide a host somewhere. A response must never set one. */
  hostVariables: Set<string>;
  /** Lower-cased names with a value in the environment, globals or vault. */
  variables: Set<string>;
}

export interface CatalogueInput {
  collections: Collection[];
  globals: KeyValueItem[];
  /** The active environment's variables. */
  environment: KeyValueItem[];
  /** Variables from elsewhere, such as the vault. Only the names are used. */
  extra?: string[];
  /** Successful responses by request id, for bodies that aren't on the request itself. */
  history?: Map<string, { status: number; body: unknown }[]>;
  /** Takes known secret values out of names and URLs. */
  redact?: (text: string) => string;
}

const MAX_SUPPLIERS = 5;
const lower = (s: string) => s.trim().toLowerCase();

/** One line of plain text. Names come from imported files, so nothing in them may look like prompt structure. */
export const plainText = (text: string, max = 80): string => {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/[<>`|]/g, ' ').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** The URL template without its host. Fixed ids and query values are replaced: they're data. */
export const publicUrl = (url: string, params: KeyValueItem[] = []): string => {
  const { base, query } = splitUrl(url.trim());
  const path = base
    .slice(pathStart(base))
    .split('/')
    .map((s) => (s.includes('{{') || s.startsWith(':') || !looksLikeData(s) ? s : '[fixed]'))
    .join('/');
  const enabled = params.filter((p) => p.enabled && p.key);
  const pairs = (enabled.length ? enabled : parseQueryString(query)).filter((p) => isPlainKey(p.key));
  const shown = pairs.map((p) => {
    const [variable] = extractVariableNames(p.value);
    return variable ? `${p.key}={{${variable}}}` : p.key;
  });
  return plainText(`${path || '/'}${shown.length ? `?${shown.join('&')}` : ''}`, 200);
};

const isSetByScript = (script: string | undefined, name: string) =>
  !!script && [...script.matchAll(/\.set\(\s*(['"`])([^'"`]+)\1/g)].some((m) => lower(m[2]) === lower(name));

const slug = (name: string) => words(name).join('-').slice(0, 40).replace(/-+$/, '');

/* ------------------------------------------------------------------ */
/* Suppliers                                                           */
/* ------------------------------------------------------------------ */

/** Containers that say nothing about what's inside them. */
const WRAPPERS = new Set(['data', 'item', 'result', 'response', 'payload', 'record', 'list', 'content', 'edge', 'node', 'value', 'object', 'body', 'attribute', 'entry', 'row', 'hit', 'doc', 'document', 'output', 'success']);
/** Names every API uses for something else, so a match would mean nothing. */
const COMMON = new Set(['page', 'limit', 'offset', 'size', 'per page', 'page size', 'sort', 'order', 'order by', 'q', 'query', 'search', 'filter', 'status', 'state', 'type', 'password', 'lang', 'locale', 'message', 'error', 'count', 'total', 'success', 'created at', 'updated at', 'version']);
const LOGIN = new Set(['login', 'signin', 'auth', 'authenticate', 'token', 'session', 'oauth', 'authorize', 'logon']);

interface Field {
  path: string;
  meaning: Meaning;
  entity: string;
  inList: boolean;
  depth: number;
}

const fieldsOf = (entry: CatalogueEntry, resource: string): Field[] =>
  [...entry.shape.fields].flatMap(([path, types]): Field[] => {
    if (!path || (types.size && [...types].every((t) => t === 'object' || t === 'array' || t === 'null'))) return [];
    const parts = path.split('.').map((p) => p.replace(/(\[0\])+$/, ''));
    const last = parts[parts.length - 1];
    if (!last) return [];
    const container = parts.slice(0, -1).reverse().find((p) => p && !WRAPPERS.has(entityName(p)));
    let meaning = meaningOf(last);
    // `tokens.access`, `token.value`
    if (meaning.kind === 'other' && container && meaningOf(container).kind === 'token' && /^(access|value|bearer|access.?token|refresh)$/i.test(last)) meaning = meaningOf(`${last}_${container}`);
    return [{ path, meaning, entity: meaning.entity || (container ? entityName(container) : resource), inList: path.includes('[0]'), depth: parts.length }];
  });

/** 2 for the same thing, 1 when one is a more specific name for it (`primary user`, `user`), else 0. */
const sameEntity = (a: string, b: string): number => {
  if (!a || !b) return 0;
  if (a === b || a.replace(/ /g, '') === b.replace(/ /g, '')) return 2;
  return a.endsWith(` ${b}`) || b.endsWith(` ${a}`) ? 1 : 0;
};

interface Facts {
  resource: string;
  fields: Field[];
  /** POST to a collection: it makes a new one. */
  creates: boolean;
  /** Its name or URL is about signing in. */
  login: boolean;
}

const factsOf = (entry: CatalogueEntry): Facts => {
  const path = entry.url.split('?')[0];
  const resource = resourceOf(path);
  const segments = pathSegments(path);
  const last = segments[segments.length - 1] ?? '';
  const spoken = [...words(entry.name), ...segments.filter((s) => !isVariableSegment(s)).flatMap(words)];
  const login = spoken.some((w) => LOGIN.has(singular(w))) || /\b(log|sign)\s?in\b/i.test(entry.name);
  return {
    resource,
    fields: fieldsOf(entry, resource),
    creates: entry.method === 'POST' && !!last && !isVariableSegment(last) && !login && (entityName(last) === resource || /^(create|register|sign-?up|add|new)$/i.test(last)),
    login: login && entry.method === 'POST',
  };
};

const suppliersFor = (need: Need, consumer: CatalogueEntry, all: { entry: CatalogueEntry; facts: Facts }[]): Supplier[] => {
  const { meaning } = need;
  if (COMMON.has(meaning.text)) return [];
  const owner = need.place === 'path' ? ownerOf(consumer.url, need.name) : '';
  // `{{id}}` means whatever stands before it in the path; `{{user}}` in `/users/{{user}}` is the user's id.
  const names = meaning.kind === 'other' && owner && sameEntity(meaning.text, owner) === 2;
  const wantsId = meaning.kind === 'id' || names;
  const entity = names ? meaning.text : meaning.entity || owner || resourceOf(consumer.url.split('?')[0]);

  const out: Supplier[] = [];
  for (const { entry, facts } of all) {
    if (entry === consumer || entry.method === 'DELETE' || entry.method === 'HEAD' || entry.method === 'OPTIONS') continue;
    // GET /users/{{userId}} returns an id too, but you'd need the id to call it.
    const circular = entry.needs.some((n) => {
      if (n.place !== 'path') return false;
      if (lower(n.name) === lower(need.name) && meaning.kind !== 'id') return true;
      const theirs = n.meaning.entity || ownerOf(entry.url, n.name);
      return wantsId && (n.meaning.kind === 'id' || n.meaning.text === theirs) && sameEntity(theirs, entity) === 2;
    });
    if (circular) continue;
    const sameCollection = entry.collectionId === consumer.collectionId ? 2 : 0;
    const base = (entry.method === 'POST' ? 1 : entry.method === 'GET' ? 0 : -3) + sameCollection;
    let best: Supplier | undefined;
    const offer = (path: string, score: number, confirmed: boolean, creates: boolean) => {
      if (!best || score > best.score) best = { key: entry.key, path, confirmed, creates, score };
    };

    for (const f of facts.fields) {
      const place = base - f.depth * 0.5 - (f.inList ? 0.5 : 0);
      if (meaning.kind === 'token') {
        if (f.meaning.kind !== 'token' || f.meaning.special !== meaning.special) continue;
        const access = /\baccess\b/.test(f.meaning.text) ? 2 : /\b(id|session)\b/.test(f.meaning.text) ? 0 : 1;
        offer(f.path, place + 5 + access + (facts.login ? 4 : 0) + (f.meaning.text === meaning.text ? 1 : 0), true, facts.login);
      } else if (wantsId) {
        if (f.meaning.kind !== 'id') continue;
        const match = sameEntity(f.entity, entity);
        if (!match) continue;
        const makes = facts.creates && sameEntity(facts.resource, entity) === 2 && !f.meaning.entity.replace(entity, '').trim();
        offer(f.path, place + match * 3 + (makes ? 4 : 0) + (facts.resource === entity ? 1 : 0), true, makes);
      } else if (f.meaning.text === meaning.text || `${f.entity} ${f.meaning.text}` === meaning.text) {
        // `email` in a login body, from the user that was just created.
        offer(f.path, place + 3, true, facts.creates);
      }
    }
    if (!best && !entry.shape.source) {
      if (wantsId && facts.creates && sameEntity(facts.resource, entity) === 2) offer('id', base + 3, false, true);
      else if (meaning.kind === 'token' && !meaning.special && facts.login) offer(/access/.test(meaning.text) ? 'access_token' : 'token', base + 3, false, true);
    }
    if (best) out.push(best);
  }
  return out.sort((a, b) => b.score - a.score).slice(0, MAX_SUPPLIERS);
};

/* ------------------------------------------------------------------ */
/* Building it                                                         */
/* ------------------------------------------------------------------ */

const collectItems = (nodes: RequestNode[], trail: string[], out: { item: RequestItem; trail: string[] }[] = []) => {
  for (const node of nodes) {
    if (node.type === 'request') out.push({ item: node, trail });
    else collectItems(node.children, [...trail, node.name], out);
  }
  return out;
};

export const buildCatalogue = (input: CatalogueInput): Catalogue => {
  const redact = input.redact ?? ((s: string) => s);
  const hostVariables = new Set<string>();
  const entries: CatalogueEntry[] = [];
  const keys = new Set<string>();

  for (const collection of input.collections) {
    for (const { item, trail } of collectItems(collection.children, [collection.name])) {
      const { request } = item;
      // Flows run plain HTTP only.
      if ((request.protocol && request.protocol !== 'http') || !request.url.trim()) continue;
      const scope = scopeOf(input.collections, item.id);
      const known = new Map<string, boolean>();
      for (const v of layerVariables(input.globals, scope, input.environment)) if (v.enabled !== false && v.key) known.set(lower(v.key), v.value !== '');
      input.extra?.forEach((name) => known.set(lower(name), true));

      const uses = variableUses(applyScope(request, scope));
      uses.filter((u) => u.place === 'host').forEach((u) => hostVariables.add(lower(u.name)));
      // A name that also picks the host is off limits, even where it's used in the path as well.
      const host = new Set(uses.filter((u) => u.place === 'host').map((u) => lower(u.name)));
      const seen = new Set<string>();
      const needs = uses.flatMap((u): Need[] => {
        // `{{steps.1.body.id}}` only means something inside a flow someone wrote by hand.
        if (host.has(lower(u.name)) || seen.has(lower(u.name)) || isDynamicVariable(u.name) || !/^[\w.-]{1,60}$/.test(u.name) || /^(steps|vault)\./i.test(u.name)) return [];
        seen.add(lower(u.name));
        const has = u.pathVariable ? undefined : known.get(lower(u.name));
        return [
          {
            name: u.name,
            place: u.place,
            pathVariable: !!u.pathVariable,
            value: !u.pathVariable && isSetByScript(request.preRequestScript, u.name) ? 'script' : has === undefined ? 'none' : has ? 'set' : 'empty',
            meaning: meaningOf(u.name),
            suppliers: [],
          },
        ];
      });

      const url = redact(publicUrl(request.url, request.queryParams));
      const shape = shapeOfResponse(item, publicUrl(request.url).split('?')[0].replace(/\[fixed\]/g, 'x'), collection.openapi?.spec, input.history?.get(item.id));
      for (const path of shape.fields.keys()) if (redact(path) !== path && shape.fields.delete(path)) shape.open = true;
      const name = plainText(redact(item.name)) || `${request.method} ${url}`;
      let key = slug(name) || 'request';
      for (let n = 2; keys.has(key); n++) key = `${slug(name) || 'request'}-${n}`;
      keys.add(key);
      entries.push({
        key,
        requestId: item.id,
        name,
        folder: plainText(redact(trail.join(' / ')), 100),
        collectionId: collection.id,
        method: request.method,
        url,
        writes: isMutatingMethod(request.method),
        unsetHost: [...new Set(uses.filter((u) => u.place === 'host' && !/^vault\./i.test(u.name) && !known.get(lower(u.name)) && !isSetByScript(request.preRequestScript, u.name)).map((u) => u.name))],
        needs,
        shape,
      });
    }
  }
  const all = entries.map((entry) => ({ entry, facts: factsOf(entry) }));
  for (const entry of entries) for (const need of entry.needs) need.suppliers = suppliersFor(need, entry, all);

  const variables = new Set<string>();
  for (const v of [...input.globals, ...input.environment]) if (v.enabled !== false && v.key && v.value !== '') variables.add(lower(v.key));
  input.extra?.forEach((name) => variables.add(lower(name)));
  return { entries, hostVariables, variables };
};

/* ------------------------------------------------------------------ */
/* Fitting a prompt                                                    */
/* ------------------------------------------------------------------ */

/** Words people use for a method, so "clean up" finds the DELETE requests. */
const VERBS: Record<string, string[]> = {
  POST: ['create', 'add', 'new', 'register', 'signup', 'place', 'make', 'submit', 'send', 'login', 'post'],
  GET: ['get', 'fetch', 'read', 'view', 'list', 'check', 'look', 'show', 'find', 'verify'],
  PUT: ['update', 'change', 'edit', 'replace', 'set'],
  PATCH: ['update', 'change', 'edit', 'rename', 'set'],
  DELETE: ['delete', 'remove', 'clean', 'cleanup', 'cancel', 'destroy'],
};
const FILLER = new Set(['a', 'an', 'the', 'and', 'then', 'as', 'to', 'of', 'in', 'it', 'them', 'that', 'with', 'for', 'up', 'on', 'is', 'my', 'all', 'by', 'its', 'after', 'before', 'from']);

export interface Selection {
  entries: CatalogueEntry[];
  /** Requests left out because the workspace is too big for one prompt. */
  omitted: number;
}

/** The requests that best match the description, plus the ones that supply what those need. */
export const selectEntries = (catalogue: Catalogue, description: string, limit = 60, always: string[] = []): Selection => {
  const { entries } = catalogue;
  if (entries.length <= limit) return { entries, omitted: 0 };
  const asked = new Set(words(description.replace(/\b(log|sign)\s+(in|up)\b/gi, '$1$2')).filter((w) => !FILLER.has(w)).map(singular));
  const score = (e: CatalogueEntry) => {
    const own = new Set([...words(e.name.replace(/\b(log|sign)\s+(in|up)\b/gi, '$1$2')), ...words(e.url.split('?')[0])].map(singular));
    const folder = new Set(words(e.folder).map(singular));
    let total = always.includes(e.key) ? 1000 : 0;
    for (const w of asked) total += own.has(w) ? 3 : folder.has(w) ? 1 : 0;
    // A verb alone would bring in every POST; it only orders requests that already match.
    if (total && (VERBS[e.method] ?? []).some((v) => asked.has(v))) total += 2;
    return total;
  };
  const ranked = entries.map((entry, i) => ({ entry, i, score: score(entry) })).sort((a, b) => b.score - a.score || a.i - b.i);
  const byKey = new Map(entries.map((e) => [e.key, e]));
  const chosen = new Set<CatalogueEntry>();
  for (const { entry } of ranked) {
    if (chosen.size >= limit) break;
    chosen.add(entry);
    for (const need of entry.needs) {
      const supplier = need.value === 'set' || need.value === 'script' ? undefined : byKey.get(need.suppliers[0]?.key);
      if (supplier && chosen.size < limit) chosen.add(supplier);
    }
  }
  return { entries: entries.filter((e) => chosen.has(e)), omitted: entries.length - chosen.size };
};
