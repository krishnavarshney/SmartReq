/**
 * SmartReq's on-disk workspace format ("smartreq/1"): readable, diff-friendly JSON
 * files meant to live in a Git repository, shared by the app (folder sync) and the
 * CLI. Pure functions only: no browser or Node APIs.
 *
 *   smartreq.json                          workspace manifest (name, collection and flow order)
 *   .gitignore                             ignores *.secret.json
 *   globals.json                           global variables (non-secret values)
 *   collections/<slug>/openapi.json        OpenAPI document responses are checked against (optional)
 *   environments/<slug>.json               environment variables (non-secret values)
 *   environments/<slug>.secret.json        secret values, kept out of Git
 *   collections/<slug>/collection.json     collection id, name and child order
 *   collections/<slug>/<folder>/folder.json
 *   .../collection.secret.json, folder.secret.json   secret variable values and auth credentials of that level
 *   collections/<slug>/.../<slug>.request.json
 *   flows/<slug>.flow.json
 *
 * Response history is never written: it stays in the browser.
 */
import type { ApiRequest, AuthDetails, Collection, Environment, Flow, Folder, KeyValueItem, RequestItem, RequestNode, Workspace } from '../types';

export const FORMAT = 'smartreq/1';
export type FileMap = Record<string, string>;

/** Variable names treated as secrets: their values go to *.secret.json, not Git. */
export const isSecretName = (key: string) => /token|secret|password|passwd|api[-_]?key|auth|credential|private/i.test(key);

const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

export const slugify = (name: string) =>
  name
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'untitled';

/** Slug unique within `taken` (case-insensitive file systems: compare lowercased). */
const uniqueSlug = (name: string, taken: Set<string>, suffix = '') => {
  const base = slugify(name);
  let candidate = `${base}${suffix}`;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = `${base}-${n}${suffix}`;
  taken.add(candidate.toLowerCase());
  return candidate;
};

// Key/value rows: ids are runtime-only (regenerated on load) to keep diffs clean.
interface KvFile {
  key: string;
  value: string;
  enabled?: false;
  encode?: false;
}
const kvOut = (items: KeyValueItem[] = []): KvFile[] =>
  items
    .filter((i) => i.key || i.value)
    .map((i) => ({ key: i.key, value: i.value, ...(i.enabled === false ? { enabled: false as const } : {}), ...(i.encode === false ? { encode: false as const } : {}) }));

let kvSeq = 0;
const kvIn = (items: unknown): KeyValueItem[] =>
  Array.isArray(items)
    ? items
        .filter((i): i is KvFile => !!i && typeof i === 'object' && typeof (i as KvFile).key === 'string')
        .map((i) => ({ id: Date.now() * 1000 + (kvSeq++ % 1000), key: i.key, value: typeof i.value === 'string' ? i.value : String(i.value ?? ''), enabled: i.enabled !== false, ...(i.encode === false ? { encode: false } : {}) }))
    : [];

/** Split variables into the committed part and the secret part. */
const splitSecrets = (items: KeyValueItem[] = []) => {
  const pub: KvFile[] = [];
  const secret: KvFile[] = [];
  for (const kv of kvOut(items)) {
    if (isSecretName(kv.key) && kv.value) {
      pub.push({ ...kv, value: '' });
      secret.push({ key: kv.key, value: kv.value });
    } else pub.push(kv);
  }
  return { pub, secret };
};

const mergeSecrets = (vars: KeyValueItem[], secretFile: string | undefined) => {
  if (!secretFile) return vars;
  try {
    const secrets = kvIn(JSON.parse(secretFile).variables);
    return vars.map((v) => {
      const s = secrets.find((x) => x.key === v.key);
      return s ? { ...v, value: s.value } : v;
    });
  } catch {
    return vars;
  }
};

const isReference = (v: string) => /^\s*\{\{[^{}]+\}\}\s*$/.test(v);
const AUTH_SECRET_FIELDS = ['token', 'basicPass', 'apiKeyValue'] as const;
const OAUTH_SECRET_FIELDS = ['accessToken', 'clientSecret', 'password'] as const;

/** Move literal credentials out of an auth block. `{{variable}}` references stay where they are. */
const splitAuth = (auth: AuthDetails) => {
  const pub: AuthDetails = { ...auth, ...(auth.oauth2 ? { oauth2: { ...auth.oauth2 } } : {}) };
  const secret: Record<string, unknown> = {};
  for (const f of AUTH_SECRET_FIELDS) {
    const v = pub[f];
    if (v && !isReference(v)) {
      secret[f] = v;
      delete pub[f];
    }
  }
  if (pub.oauth2) {
    const o: Record<string, string> = {};
    for (const f of OAUTH_SECRET_FIELDS) {
      const v = pub.oauth2[f];
      if (v && !isReference(v)) {
        o[f] = v;
        delete pub.oauth2[f];
      }
    }
    if (Object.keys(o).length) secret.oauth2 = o;
  }
  return { pub, secret: Object.keys(secret).length ? secret : undefined };
};

const authIn = (raw: unknown, secret: unknown): AuthDetails | undefined => {
  if (!raw || typeof raw !== 'object' || typeof (raw as AuthDetails).type !== 'string') return undefined;
  const auth = raw as AuthDetails;
  if (!secret || typeof secret !== 'object') return auth;
  const s = secret as Partial<AuthDetails>;
  return { ...auth, ...s, ...(auth.oauth2 || s.oauth2 ? { oauth2: { ...auth.oauth2, ...s.oauth2 } as AuthDetails['oauth2'] } : {}) };
};

/** Collection/folder metadata plus the matching secret file's content (undefined when nothing is secret). */
const nodeMetaOut = (node: Collection | Folder, order: string[]) => {
  const vars = node.variables?.length ? splitSecrets(node.variables) : undefined;
  const auth = node.auth && node.auth.type !== 'inherit' ? splitAuth(node.auth) : undefined;
  const meta = { id: node.id, name: node.name, order, ...(vars ? { variables: vars.pub } : {}), ...(auth ? { auth: auth.pub } : {}) };
  const secret = vars?.secret.length || auth?.secret ? { ...(vars?.secret.length ? { variables: vars.secret } : {}), ...(auth?.secret ? { auth: auth.secret } : {}) } : undefined;
  return { meta, secret };
};

const nodeMetaIn = (meta: Record<string, unknown>, secretText: string | undefined) => {
  let secret: Record<string, unknown> = {};
  try {
    if (secretText) secret = JSON.parse(secretText) ?? {};
  } catch {
    secret = {};
  }
  const variables = mergeSecrets(kvIn(meta.variables), secretText);
  const auth = authIn(meta.auth, secret.auth);
  return { ...(variables.length ? { variables } : {}), ...(auth ? { auth } : {}) };
};

/** Request fields in a fixed order (stable diffs); key/value lists without runtime ids. */
const requestOut = (item: RequestItem) => {
  const r = item.request;
  return {
    id: item.id,
    name: item.name,
    ...(r.protocol && r.protocol !== 'http' ? { protocol: r.protocol } : {}),
    method: r.method,
    url: r.url,
    params: kvOut(r.queryParams),
    ...(r.pathVariables?.length ? { pathVariables: kvOut(r.pathVariables) } : {}),
    headers: kvOut(r.headers),
    auth: r.auth,
    body: {
      ...r.body,
      ...(r.body.formData ? { formData: kvOut(r.body.formData) } : {}),
      ...(r.body.urlEncoded ? { urlEncoded: kvOut(r.body.urlEncoded) } : {}),
    },
    ...(r.preRequestScript ? { preRequestScript: r.preRequestScript } : {}),
    ...(r.testScript ? { testScript: r.testScript } : {}),
    settings: r.settings,
    ...(r.bodyBuilderVariables && Object.keys(r.bodyBuilderVariables).length ? { bodyBuilderVariables: r.bodyBuilderVariables } : {}),
    ...(r.dependencyRules?.length ? { dependencyRules: r.dependencyRules } : {}),
    ...(item.examples?.length ? { examples: item.examples.map((e) => ({ id: e.id, name: e.name, status: e.status, headers: e.headers, body: e.body })) } : {}),
  };
};

const examplesIn = (raw: unknown) =>
  Array.isArray(raw)
    ? raw
        .filter((e): e is Record<string, unknown> => !!e && typeof e === 'object')
        .map((e) => ({
          id: String(e.id ?? cryptoId()),
          name: String(e.name ?? 'Example'),
          status: Number(e.status) || 200,
          headers: e.headers && typeof e.headers === 'object' ? (Object.fromEntries(Object.entries(e.headers).map(([k, v]) => [k, String(v)])) as Record<string, string>) : {},
          body: typeof e.body === 'string' ? e.body : e.body === undefined ? '' : JSON.stringify(e.body, null, 2),
        }))
    : [];

const requestIn = (raw: Record<string, unknown>): RequestItem => {
  const body = (raw.body as ApiRequest['body']) ?? { type: 'none' };
  const request: ApiRequest = {
    ...(raw.protocol === 'ws' || raw.protocol === 'sse' ? { protocol: raw.protocol } : {}),
    method: (raw.method as ApiRequest['method']) ?? 'GET',
    url: typeof raw.url === 'string' ? raw.url : '',
    queryParams: kvIn(raw.params),
    headers: kvIn(raw.headers),
    auth: (raw.auth as ApiRequest['auth']) ?? { type: 'none' },
    body: { ...body, ...(body.formData ? { formData: kvIn(body.formData) } : {}), ...(body.urlEncoded ? { urlEncoded: kvIn(body.urlEncoded) } : {}) },
    settings: (raw.settings as ApiRequest['settings']) ?? { followRedirects: true },
    ...(raw.pathVariables ? { pathVariables: kvIn(raw.pathVariables) } : {}),
    ...(typeof raw.preRequestScript === 'string' ? { preRequestScript: raw.preRequestScript } : {}),
    ...(typeof raw.testScript === 'string' ? { testScript: raw.testScript } : {}),
    ...(raw.bodyBuilderVariables ? { bodyBuilderVariables: raw.bodyBuilderVariables as Record<string, string[]> } : {}),
    ...(raw.dependencyRules ? { dependencyRules: raw.dependencyRules as ApiRequest['dependencyRules'] } : {}),
  } as ApiRequest;
  const examples = examplesIn(raw.examples);
  return { id: String(raw.id ?? cryptoId()), type: 'request', name: String(raw.name ?? 'Untitled request'), request, responses: [], ...(examples.length ? { examples } : {}) };
};

const cryptoId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Serialize a workspace into files. Paths use forward slashes, relative to the workspace root. */
export const workspaceToFiles = (ws: Workspace): FileMap => {
  const files: FileMap = {};
  const collectionDirs = new Set<string>();
  const collectionOrder: string[] = [];

  const writeChildren = (dir: string, children: RequestNode[]): string[] => {
    const taken = new Set<string>(['collection.json', 'folder.json']);
    return children.map((node) => {
      if (node.type === 'folder') {
        const slug = uniqueSlug(node.name, taken);
        const order = writeChildren(`${dir}/${slug}`, node.children);
        const { meta, secret } = nodeMetaOut(node, order);
        files[`${dir}/${slug}/folder.json`] = json(meta);
        if (secret) files[`${dir}/${slug}/folder.secret.json`] = json(secret);
        return slug;
      }
      const file = uniqueSlug(node.name, taken, '.request.json');
      files[`${dir}/${file}`] = json(requestOut(node));
      return file;
    });
  };

  for (const c of ws.collections) {
    const slug = uniqueSlug(c.name, collectionDirs);
    collectionOrder.push(slug);
    const order = writeChildren(`collections/${slug}`, c.children);
    const { meta, secret } = nodeMetaOut(c, order);
    files[`collections/${slug}/collection.json`] = json(meta);
    if (secret) files[`collections/${slug}/collection.secret.json`] = json(secret);
    if (c.openapi?.spec) files[`collections/${slug}/openapi.json`] = json({ source: c.openapi.source ?? null, spec: c.openapi.spec });
  }

  const envSlugs = new Set<string>();
  const envOrder: string[] = [];
  for (const env of ws.environments) {
    const slug = uniqueSlug(env.name, envSlugs);
    envOrder.push(slug);
    const { pub, secret } = splitSecrets(env.variables);
    files[`environments/${slug}.json`] = json({ id: env.id, name: env.name, ...(env.protected ? { protected: true } : {}), variables: pub });
    if (secret.length) files[`environments/${slug}.secret.json`] = json({ variables: secret });
  }

  const globals = splitSecrets(ws.globals);
  files['globals.json'] = json({ variables: globals.pub });
  if (globals.secret.length) files['globals.secret.json'] = json({ variables: globals.secret });

  const flowSlugs = new Set<string>();
  const flowOrder: string[] = [];
  for (const flow of ws.flows ?? []) {
    const file = uniqueSlug(flow.name, flowSlugs, '.flow.json');
    flowOrder.push(file);
    files[`flows/${file}`] = json(flow);
  }

  files['smartreq.json'] = json({ format: FORMAT, id: ws.id, name: ws.name, collections: collectionOrder, environments: envOrder, flows: flowOrder });
  files['.gitignore'] = '# Secret variable values stay on this machine.\n*.secret.json\n';
  return files;
};

export interface ParseResult {
  workspace: Workspace;
  /** Problems that didn't stop loading (unreadable file, unknown entry). */
  warnings: string[];
}

/** Load a workspace from files. Ordered entries first, then any unlisted files (e.g. added by a merge) alphabetically. */
export const filesToWorkspace = (files: FileMap): ParseResult => {
  const warnings: string[] = [];
  const parse = (path: string): Record<string, unknown> | null => {
    const text = files[path];
    if (text === undefined) return null;
    try {
      const value = JSON.parse(text);
      if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
      warnings.push(`${path}: expected a JSON object`);
    } catch (e) {
      warnings.push(`${path}: ${e instanceof Error ? e.message : 'invalid JSON'}`);
    }
    return null;
  };

  const manifest = parse('smartreq.json');
  if (!manifest) throw new Error('This folder has no smartreq.json, so it is not a SmartReq workspace.');
  if (manifest.format !== FORMAT) warnings.push(`smartreq.json: unknown format "${String(manifest.format)}", reading as ${FORMAT}`);

  const paths = Object.keys(files);
  /** Direct children of `dir`: sub-directories and *.request.json files. */
  const childrenOf = (dir: string) => {
    const prefix = `${dir}/`;
    const entries = new Set<string>();
    for (const p of paths) {
      if (!p.startsWith(prefix)) continue;
      const rest = p.slice(prefix.length);
      const first = rest.split('/')[0];
      if (rest.includes('/')) {
        if (files[`${prefix}${first}/folder.json`] !== undefined) entries.add(first);
      } else if (first.endsWith('.request.json')) entries.add(first);
    }
    return entries;
  };
  const ordered = (listed: unknown, available: Set<string>) => {
    const order = Array.isArray(listed) ? listed.filter((x): x is string => typeof x === 'string' && available.has(x)) : [];
    const extra = [...available].filter((x) => !order.includes(x)).sort();
    return [...order, ...extra];
  };

  const readChildren = (dir: string, listed: unknown): RequestNode[] =>
    ordered(listed, childrenOf(dir)).flatMap((entry): RequestNode[] => {
      if (entry.endsWith('.request.json')) {
        const raw = parse(`${dir}/${entry}`);
        return raw ? [requestIn(raw)] : [];
      }
      const meta = parse(`${dir}/${entry}/folder.json`);
      if (!meta) return [];
      const folder: Folder = {
        id: String(meta.id ?? cryptoId()),
        type: 'folder',
        name: String(meta.name ?? entry),
        children: readChildren(`${dir}/${entry}`, meta.order),
        ...nodeMetaIn(meta, files[`${dir}/${entry}/folder.secret.json`]),
      };
      return [folder];
    });

  const collectionDirs = new Set(paths.filter((p) => /^collections\/[^/]+\/collection\.json$/.test(p)).map((p) => p.split('/')[1]));
  const collections: Collection[] = ordered(manifest.collections, collectionDirs).flatMap((slug) => {
    const meta = parse(`collections/${slug}/collection.json`);
    if (!meta) return [];
    const contract = parse(`collections/${slug}/openapi.json`);
    const spec = contract?.spec;
    return [
      {
        id: String(meta.id ?? cryptoId()),
        type: 'collection' as const,
        name: String(meta.name ?? slug),
        children: readChildren(`collections/${slug}`, meta.order),
        ...nodeMetaIn(meta, files[`collections/${slug}/collection.secret.json`]),
        ...(spec && typeof spec === 'object' && !Array.isArray(spec)
          ? { openapi: { spec: spec as Record<string, unknown>, ...(typeof contract.source === 'string' ? { source: contract.source } : {}) } }
          : {}),
      },
    ];
  });

  const envFiles = new Set(paths.filter((p) => /^environments\/[^/]+\.json$/.test(p) && !p.endsWith('.secret.json')).map((p) => p.slice('environments/'.length, -'.json'.length)));
  const environments: Environment[] = ordered(manifest.environments, envFiles).flatMap((slug) => {
    const raw = parse(`environments/${slug}.json`);
    if (!raw) return [];
    return [
      {
        id: String(raw.id ?? cryptoId()),
        name: String(raw.name ?? slug),
        ...(raw.protected === true ? { protected: true } : {}),
        variables: mergeSecrets(kvIn(raw.variables), files[`environments/${slug}.secret.json`]),
      },
    ];
  });

  const globalsRaw = parse('globals.json');
  const globals = mergeSecrets(kvIn(globalsRaw?.variables), files['globals.secret.json']);

  const flowFiles = new Set(paths.filter((p) => /^flows\/[^/]+\.flow\.json$/.test(p)).map((p) => p.slice('flows/'.length)));
  const flows: Flow[] = ordered(manifest.flows, flowFiles).flatMap((file) => {
    const raw = parse(`flows/${file}`);
    return raw && Array.isArray(raw.nodes) ? [raw as unknown as Flow] : [];
  });

  return {
    workspace: {
      id: String(manifest.id ?? cryptoId()),
      name: String(manifest.name ?? 'Workspace'),
      collections,
      environments,
      globals,
      activeEnvironmentId: null,
      flows,
    },
    warnings,
  };
};

/** Files whose content differs between two serializations, plus files to delete. */
export const diffFiles = (previous: FileMap, next: FileMap) => ({
  write: Object.keys(next).filter((p) => previous[p] !== next[p]),
  remove: Object.keys(previous).filter((p) => !(p in next)),
});
