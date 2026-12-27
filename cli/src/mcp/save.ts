/**
 * save_request: add one request file. It never opens an existing file for writing, and what it
 * saves can't reach further than the requests already there: same hosts, and a host only gets the
 * credentials it already gets.
 */
import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { variablesTaken } from '../../../src/engine/guard';
import { normalizeUrl } from '../../../src/api';
import { filesToWorkspace, slugify, workspaceToFiles, type FileMap } from '../../../src/storage/fileFormat';
import type { ApiRequest, Collection, Folder, HttpMethod, KeyValueItem, RequestItem, Workspace } from '../../../src/types';
import { addNode, applyScope, createDefaultRequest, scopeOf } from '../../../src/utils/collection';
import { extractPathVariableNames, parseQueryString, splitUrl, validateJsonTemplate } from '../../../src/utils/http-data';
import { buildVariableMap, interpolateString } from '../../../src/utils/interpolation';
import { isMutatingMethod } from '../../../src/utils/protectedEnv';
import { isSecretName } from '../../../src/utils/secrets';
import { UsageError } from '../errors';
import { readWorkspaceDir } from '../load';
import { selectRequests } from '../select';
import type { McpOptions, Snapshot } from './workspace';

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
const ROWS = { type: 'object', additionalProperties: { type: 'string' } };

export const SAVE_SCHEMA = {
  type: 'object',
  properties: {
    name: { type: 'string', description: 'A short name, e.g. "List orders".' },
    folder: { type: 'string', description: 'An existing collection or folder, e.g. "Users/Admin".' },
    method: { type: 'string', enum: METHODS },
    url: { type: 'string', description: 'Start it like the other requests do, e.g. "{{baseUrl}}/orders/{{orderId}}".' },
    description: { type: 'string', description: "What it's for, in Markdown." },
    query: { ...ROWS, description: 'Query parameters. Values can use {{variables}}.' },
    headers: { ...ROWS, description: 'Headers. Refer to credentials as {{variables}}, never by value.' },
    json_body: { type: 'string', description: 'A JSON body. Can use {{variables}}.' },
  },
  required: ['name', 'folder', 'method', 'url'],
  additionalProperties: false,
};

export interface SaveInput {
  name: string;
  folder: string;
  method: HttpMethod;
  url: string;
  description?: string;
  query?: Record<string, string>;
  headers?: Record<string, string>;
  json_body?: string;
}

const fail = (message: string): never => {
  throw new UsageError(message);
};

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase() || slugify(a) === slugify(b);

/** Where the request goes once its variables are filled in. Null when that isn't settled. */
const originOf = (request: ApiRequest, variables: KeyValueItem[]) => {
  const url = interpolateString(splitUrl(request.url).base, buildVariableMap(variables));
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//i.exec(url)?.[0].length ?? 0;
  const slash = url.indexOf('/', scheme);
  if (/[{}]/.test(slash === -1 ? url : url.slice(0, slash))) return null;
  try {
    const u = new URL(normalizeUrl(url));
    return u.username || u.password || !/^https?:$/.test(u.protocol) ? null : u.origin;
  } catch {
    return null;
  }
};

const credentialsOf = (request: ApiRequest, variables: KeyValueItem[], secretNames: string[]) =>
  variablesTaken(request, variables, { secretNames }).filter((t) => t.lock === 'secret' || isSecretName(t.name)).map((t) => t.name.toLowerCase());

const authKey = (request: ApiRequest) => (request.auth.type === 'none' || request.auth.type === 'inherit' ? '' : JSON.stringify(request.auth));

/** The directory of a collection or folder on disk, found by walking down the same way the loader does. */
const directoryOf = (files: FileMap, trail: (Collection | Folder)[]): string => {
  const meta = (path: string): { id?: unknown; name?: unknown } => {
    try {
      return JSON.parse(files[path]) ?? {};
    } catch {
      return {};
    }
  };
  let dir = 'collections';
  trail.forEach((node, i) => {
    const file = i === 0 ? 'collection.json' : 'folder.json';
    const hits = Object.keys(files).filter((p) => p.startsWith(`${dir}/`) && p.slice(dir.length + 1).split('/').length === 2 && p.endsWith(`/${file}`) && String(meta(p).id) === node.id && String(meta(p).name) === node.name);
    if (hits.length !== 1) fail(`"${node.name}" can't be matched to one folder on disk, so nothing was saved.`);
    dir = hits[0].slice(0, -file.length - 1);
  });
  return dir;
};

export const saveRequest = async (ws: Snapshot, options: McpOptions, input: SaveInput) => {
  const name = input.name.trim();
  if (!name || name.length > 100 || /[/\u0000-\u001f]/.test(name)) fail('Give the request a name of 1 to 100 characters, without "/".');

  // The folder must exist, and be part of what this server exposes.
  const parts = input.folder.split('/').map((p) => p.trim()).filter(Boolean);
  const trail: (Collection | Folder)[] = [];
  let level: { type: string; name: string }[] = ws.ws.collections;
  for (const part of parts) {
    const node = level.find((n) => n.type !== 'request' && same(n.name, part)) as Collection | Folder | undefined;
    if (!node) return fail(`There is no folder called "${part}" ${trail.length ? `in ${trail.map((t) => t.name).join('/')}` : 'here'}. Pick an existing collection or folder.`);
    trail.push(node);
    level = node.children;
  }
  const parent = trail[trail.length - 1];
  if (!parent) return fail('Pick an existing collection or folder.');
  const place = trail.map((t) => t.name);
  const within = (selector: string) => {
    const want = selector.split('/').map((p) => p.trim()).filter(Boolean);
    return want.length <= place.length && want.every((w, i) => same(place[i], w));
  };
  if (options.selectors.length && !options.selectors.some(within)) fail(`"${place.join('/')}" isn't in what this server exposes, so nothing can be saved there.`);
  if (parent.children.some((n) => same(n.name, name))) fail(`"${place.join('/')}" already has something called "${name}". Pick another name: existing requests can't be changed.`);

  const { base, query, hash } = splitUrl(input.url.trim());
  if (hash) fail('Leave the "#" part out of the URL.');
  const rows = (o: Record<string, string> | undefined) => Object.entries(o ?? {}).map(([key, value], i) => ({ id: i + 1, key: key.trim(), value, enabled: true }));
  const params = [...parseQueryString(query).map((p, i) => ({ id: 1000 + i, ...p, enabled: true })), ...rows(input.query)];
  const headers = rows(input.headers);
  if (input.json_body !== undefined) {
    const problem = validateJsonTemplate(input.json_body);
    if (problem) fail(`json_body isn't valid JSON: ${problem}`);
    if (['GET', 'HEAD'].includes(input.method)) fail(`A ${input.method} request can't have a body.`);
  }
  for (const row of [...headers, ...params]) {
    if (/^(host|:authority|_method|x-http-method(-override)?|x-method-override)$/i.test(row.key)) fail(`"${row.key}" can change where the request goes or what it does, so it can't be saved here.`);
    const literal = row.value.replace(/\{\{[^{}]+\}\}/g, '').replace(/^\s*(bearer|basic|token|apikey)\s*/i, '').trim();
    if (isSecretName(row.key) && literal) fail(`"${row.key}" looks like a credential. Refer to a variable such as {{apiKey}} instead of writing the value: this file may be committed to Git.`);
  }

  const request: ApiRequest = {
    ...createDefaultRequest(),
    method: input.method,
    url: base,
    queryParams: params,
    headers,
    auth: { type: 'inherit' },
    body: input.json_body === undefined ? { type: 'none' } : { type: 'json', jsonBody: input.json_body },
    ...(extractPathVariableNames(base).length ? { pathVariables: extractPathVariableNames(base).map((key, i) => ({ id: i + 1, key, value: '', enabled: true })) } : {}),
  };

  // As it would be sent from that folder, next to what the exposed requests already send.
  const id = randomUUID();
  const item: RequestItem = { id, type: 'request', name, request, responses: [], ...(input.description?.trim() ? { description: input.description } : {}) };
  const scope = scopeOf(addNode(ws.ws, item, parent.id).collections, id);
  const scoped = applyScope(request, scope);
  const layered = ws.forScope(scope);

  const origin = originOf(scoped, layered);
  const known = ws.requests.filter((s) => (!s.item.request.protocol || s.item.request.protocol === 'http') && originOf(s.item.request, s.variables ?? ws.variables) === origin);
  if (!origin || !known.length) {
    const starts = [...new Set(ws.requests.map((s) => /^(?:[a-z]+:\/\/)?[^/?]+/i.exec(s.item.request.url)?.[0]).filter(Boolean))].slice(0, 5);
    fail(`The URL has to be on a host this workspace already uses.${starts.length ? ` Start it with ${starts.join(' or ')}.` : ''}`);
  }
  if (authKey(scoped) && !known.some((s) => authKey(s.item.request) === authKey(scoped))) {
    fail(`Requests in "${place.join('/')}" inherit credentials that nothing sends to ${origin} today. Save it in a folder that already uses that host.`);
  }
  const allowed = new Set(known.flatMap((s) => credentialsOf(s.item.request, s.variables ?? ws.variables, ws.secretNames)));
  const extra = credentialsOf(scoped, layered, ws.secretNames).filter((n) => !allowed.has(n) && buildVariableMap(layered)[n] !== undefined);
  if (extra.length) fail(`Nothing in this workspace sends ${extra.join(', ')} to ${origin} today, so a saved request can't either.`);

  if (isMutatingMethod(input.method) && !options.allowWrites && options.allowWrite.some(within)) {
    fail(`Requests in "${place.join('/')}" may change data, and that was allowed for the ones already there. Only the person who owns the workspace can add another.`);
  }
  // A credential in a comment field or a path would be stored or logged by the server, for anyone to read.
  const ordinary = (items: KeyValueItem[]) => items.filter((r) => !isSecretName(r.key));
  const elsewhere: ApiRequest = {
    ...request,
    auth: { type: 'none' },
    queryParams: ordinary(params),
    headers: ordinary(headers),
    body: { type: 'json', jsonBody: (input.json_body ?? '').replace(/"([^"\\]*)"(\s*:\s*)"[^"\\]*"/g, (whole, key: string, colon: string) => (isSecretName(key) ? `"${key}"${colon}""` : whole)) },
    method: 'POST',
  };
  const misplaced = credentialsOf(elsewhere, layered, ws.secretNames);
  if (misplaced.length) fail(`${misplaced.join(', ')} can only go in a header, parameter or field that is named as a credential.`);
  if ([name, input.description ?? '', base, input.json_body ?? '', ...[...params, ...headers].flatMap((r) => [r.key, r.value])].some(ws.hasSecret)) {
    fail('This contains a secret value. Refer to its variable instead.');
  }

  // Serialized like any other request, then written to a file that must not exist yet.
  const files = await readWorkspaceDir(options.root);
  const dir = directoryOf(files, trail);
  const one = workspaceToFiles({ id: 'x', name: 'x', collections: [{ id: 'x', type: 'collection', name: 'x', children: [item] }], environments: [], globals: [], activeEnvironmentId: null, flows: [] } as Workspace);
  const content = Object.entries(one).find(([p]) => p.endsWith('.request.json'))![1];
  const slug = slugify(name);
  for (let n = 1; n < 100; n++) {
    const file = `${dir}/${slug}${n === 1 ? '' : `-${n}`}.request.json`;
    if (files[file] !== undefined) continue;
    // Make sure the loader will read it back as this request and leave the others as they were.
    const after = filesToWorkspace({ ...files, [file]: content }).workspace;
    if (!selectRequests(after, []).some((s) => s.item.id === id)) fail("The saved request couldn't be read back, so nothing was written.");
    try {
      const handle = await open(join(options.root, ...file.split('/')), 'wx');
      try {
        await handle.writeFile(content, 'utf8');
      } finally {
        await handle.close();
      }
      return { saved: `${place.join('/')}/${name}`, id, file };
    } catch (e) {
      if ((e as { code?: string }).code !== 'EEXIST') return fail(`The file couldn't be written (${(e as { code?: string }).code ?? 'unknown error'}).`);
    }
  }
  return fail(`There are too many files called ${slug}. Pick another name.`);
};
