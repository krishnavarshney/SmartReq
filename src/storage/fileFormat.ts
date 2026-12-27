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
 *   snapshots/<environment slug>/<request>.json   approved responses, without secrets
 *
 * Response history is never written: it stays in the browser.
 */
import type { ApiRequest, AuthDetails, Collection, Environment, Flow, Folder, KeyValueItem, RequestItem, RequestNode, Snapshot, Workspace } from '../types';
import { isSecretName } from '../utils/secrets';

export const FORMAT = 'smartreq/1';
export type FileMap = Record<string, string>;

/** Values of variables with these names go to *.secret.json, not Git. */
export { isSecretName };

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

/**
 * Fields each file is known to have. Anything else came from a newer version and is carried
 * through in `extra`. A new field must be added here as well as to the reader and writer.
 */
const REQUEST_FIELDS = ['id', 'name', 'description', 'docs', 'protocol', 'method', 'url', 'params', 'pathVariables', 'headers', 'auth', 'body', 'preRequestScript', 'testScript', 'settings', 'bodyBuilderVariables', 'dependencyRules', 'examples'];
const NODE_FIELDS = ['id', 'name', 'description', 'docs', 'order', 'variables', 'auth'];
const ENVIRONMENT_FIELDS = ['id', 'name', 'protected', 'variables'];

const extraIn = (raw: Record<string, unknown>, known: string[]): { extra?: Record<string, unknown> } => {
  const extra = Object.fromEntries(Object.entries(raw).filter(([k]) => !known.includes(k)));
  return Object.keys(extra).length ? { extra } : {};
};
const descriptionIn = (raw: Record<string, unknown>) => (typeof raw.description === 'string' && raw.description.trim() ? { description: raw.description } : {});
const docsIn = (raw: Record<string, unknown>) => (raw.docs === false ? { docs: false as const } : {});
const docsOut = (item: { docs?: false }) => (item.docs === false ? { docs: false as const } : {});
const descriptionOut = (item: { description?: string }) => (item.description?.trim() ? { description: item.description } : {});

/** Collection/folder metadata plus the matching secret file's content (undefined when nothing is secret). */
const nodeMetaOut = (node: Collection | Folder, order: string[]) => {
  const vars = node.variables?.length ? splitSecrets(node.variables) : undefined;
  const auth = node.auth && node.auth.type !== 'inherit' ? splitAuth(node.auth) : undefined;
  const meta = { id: node.id, name: node.name, ...descriptionOut(node), ...docsOut(node), order, ...(vars ? { variables: vars.pub } : {}), ...(auth ? { auth: auth.pub } : {}), ...node.extra };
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
  return { ...descriptionIn(meta), ...docsIn(meta), ...(variables.length ? { variables } : {}), ...(auth ? { auth } : {}), ...extraIn(meta, NODE_FIELDS) };
};

/** Request fields in a fixed order (stable diffs); key/value lists without runtime ids. */
const requestOut = (item: RequestItem) => {
  const r = item.request;
  return {
    id: item.id,
    name: item.name,
    ...descriptionOut(item),
    ...docsOut(item),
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
    ...item.extra,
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
  return { id: String(raw.id ?? cryptoId()), type: 'request', name: String(raw.name ?? 'Untitled request'), request, responses: [], ...descriptionIn(raw), ...docsIn(raw), ...(examples.length ? { examples } : {}), ...extraIn(raw, REQUEST_FIELDS) };
};

const cryptoId = () => (globalThis.crypto?.randomUUID ? globalThis.crypto.randomUUID() : `id-${Date.now()}-${Math.random().toString(36).slice(2)}`);

/** Folder for snapshots taken without an environment. A slug never starts with `_`. */
export const NO_ENVIRONMENT_DIR = '_no-environment';
const SNAPSHOT_FIELDS = ['request', 'name', 'status', 'contentType', 'mode', 'ignore', 'matchBy', 'shape', 'body', 'text'];

/** Request ids can be anything (they come from files), so the name is a slug plus a hash of the id. */
export const snapshotPath = (dir: string, request: string) => {
  let h = 2166136261;
  for (let i = 0; i < request.length; i++) h = Math.imul(h ^ request.charCodeAt(i), 16777619);
  return `snapshots/${dir}/${slugify(request)}-${(h >>> 0).toString(16).padStart(8, '0')}.json`;
};

/** A snapshot's file. The app and the CLI both write it from here, so they write the same bytes. */
export const snapshotFile = (s: Snapshot, dir: string): { path: string; text: string } => ({
  path: snapshotPath(dir, s.request),
  text: json({
    request: s.request,
    name: s.name,
    status: s.status,
    contentType: s.contentType,
    mode: s.mode,
    ignore: s.ignore,
    ...(s.matchBy ? { matchBy: s.matchBy } : {}),
    ...(s.shape ? { shape: s.shape } : {}),
    ...(s.body !== undefined ? { body: s.body } : {}),
    ...(s.text !== undefined ? { text: s.text } : {}),
    ...s.extra,
  }),
});

const stringsIn = (raw: unknown): Record<string, string> | undefined =>
  raw && typeof raw === 'object' && !Array.isArray(raw) && Object.values(raw).every((v) => typeof v === 'string') ? (raw as Record<string, string>) : undefined;

/** Undefined when it isn't a snapshot, or is one this version can't check. */
const snapshotIn = (raw: Record<string, unknown>, environmentId: string | null): Snapshot | undefined => {
  const shape = stringsIn(raw.shape);
  if (typeof raw.request !== 'string' || typeof raw.status !== 'number' || (raw.mode !== 'values' && !(raw.mode === 'shape' && shape))) return undefined;
  const matchBy = stringsIn(raw.matchBy);
  return {
    environmentId,
    request: raw.request,
    name: String(raw.name ?? ''),
    status: raw.status,
    contentType: String(raw.contentType ?? ''),
    mode: raw.mode,
    ignore: Array.isArray(raw.ignore) ? raw.ignore.filter((r): r is string => typeof r === 'string') : [],
    ...(matchBy ? { matchBy } : {}),
    ...(shape ? { shape } : {}),
    ...(raw.body !== undefined ? { body: raw.body } : {}),
    ...(typeof raw.text === 'string' ? { text: raw.text } : {}),
    ...extraIn(raw, SNAPSHOT_FIELDS),
  };
};

const GITIGNORE = '# Secret variable values stay on this machine.\n*.secret.json\n';

/** Keep the rules someone already has in .gitignore; add ours only when it's missing. */
const mergeGitignore = (existing: string | undefined): string => {
  if (!existing?.trim()) return GITIGNORE;
  if (existing.split(/\r?\n/).some((l) => l.trim() === '*.secret.json')) return existing;
  return `${existing.replace(/\n*$/, '\n')}\n${GITIGNORE}`;
};

export interface SerializeOptions {
  /**
   * Files in the folder that SmartReq couldn't read or doesn't know (see ParseResult.kept).
   * They're never part of the output, and no new file takes one of their names.
   */
  kept?: string[];
  /** The folder's current .gitignore. */
  gitignore?: string;
}

/** Serialize a workspace into files. Paths use forward slashes, relative to the workspace root. */
export const workspaceToFiles = (ws: Workspace, { kept = [], gitignore }: SerializeOptions = {}): FileMap => {
  const files: FileMap = {};
  /** Entry names in `dir` that belong to kept files. A folder SmartReq did load isn't reserved: its files are. */
  const reserved = (dir: string) => {
    const names = new Set<string>();
    for (const path of kept) {
      if (!path.startsWith(`${dir}/`)) continue;
      const rest = path.slice(dir.length + 1).split('/');
      const nested = rest.length > 1;
      const metaKept = kept.includes(`${dir}/${rest[0]}/folder.json`) || kept.includes(`${dir}/${rest[0]}/collection.json`);
      if (!nested || metaKept) names.add(rest[0].toLowerCase());
    }
    return names;
  };
  const collectionDirs = reserved('collections');
  const collectionOrder: string[] = [];

  const writeChildren = (dir: string, children: RequestNode[]): string[] => {
    const taken = new Set<string>(['collection.json', 'folder.json', ...reserved(dir)]);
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

  // An environment is `<slug>.json` plus `<slug>.secret.json`: a kept file reserves the slug.
  const envSlugs = new Set([...reserved('environments')].filter((n) => !n.endsWith('.secret.json')).map((n) => n.replace(/\.json$/, '')));
  const envOrder: string[] = [];
  const snapshotDirs = new Map<string | null, string>([[null, NO_ENVIRONMENT_DIR]]);
  for (const env of ws.environments) {
    const slug = uniqueSlug(env.name, envSlugs);
    envOrder.push(slug);
    if (!snapshotDirs.has(env.id)) snapshotDirs.set(env.id, slug);
    const { pub, secret } = splitSecrets(env.variables);
    files[`environments/${slug}.json`] = json({ id: env.id, name: env.name, ...(env.protected ? { protected: true } : {}), variables: pub, ...env.extra });
    if (secret.length) files[`environments/${slug}.secret.json`] = json({ variables: secret });
  }

  const globals = splitSecrets(ws.globals);
  files['globals.json'] = json({ variables: globals.pub });
  if (globals.secret.length) files['globals.secret.json'] = json({ variables: globals.secret });

  const flowSlugs = reserved('flows');
  const flowOrder: string[] = [];
  for (const flow of ws.flows ?? []) {
    const file = uniqueSlug(flow.name, flowSlugs, '.flow.json');
    flowOrder.push(file);
    files[`flows/${file}`] = json(flow);
  }

  // Snapshots of a deleted environment aren't written.
  for (const snapshot of ws.snapshots ?? []) {
    const dir = snapshotDirs.get(snapshot.environmentId);
    if (dir === undefined) continue;
    const { path, text } = snapshotFile(snapshot, dir);
    files[path] = text;
  }

  files['smartreq.json'] = json({ format: FORMAT, id: ws.id, name: ws.name, collections: collectionOrder, environments: envOrder, flows: flowOrder });
  files['.gitignore'] = mergeGitignore(gitignore);
  for (const path of kept) delete files[path];
  return files;
};

export interface ParseResult {
  workspace: Workspace;
  /** Problems that didn't stop loading (unreadable file, unknown entry). */
  warnings: string[];
  /**
   * Files that aren't in `workspace`: they couldn't be parsed (a merge conflict, say), sit inside
   * a folder that couldn't be, or aren't ours. Whoever writes the folder must leave them alone.
   */
  kept: string[];
  /** Environment id → its folder under snapshots/, for writing a snapshot without the whole workspace. */
  snapshotDirs: Map<string | null, string>;
}

/** Load a workspace from files. Ordered entries first, then any unlisted files (e.g. added by a merge) alphabetically. */
export const filesToWorkspace = (files: FileMap): ParseResult => {
  const warnings: string[] = [];
  /** Files whose content made it into the workspace. */
  const used = new Set<string>();
  const parse = (path: string): Record<string, unknown> | null => {
    const text = files[path];
    if (text === undefined) return null;
    try {
      const value = JSON.parse(text);
      if (value && typeof value === 'object' && !Array.isArray(value)) {
        used.add(path);
        return value as Record<string, unknown>;
      }
      warnings.push(`${path}: expected a JSON object`);
    } catch (e) {
      warnings.push(`${path}: ${e instanceof Error ? e.message : 'invalid JSON'}`);
    }
    return null;
  };

  /** A secret file's text, or undefined (with a warning) when it can't be parsed, so it's kept. */
  const secretText = (path: string) => (files[path] === undefined || !parse(path) ? undefined : files[path]);

  if (files['smartreq.json'] === undefined) throw new Error('This folder has no smartreq.json, so it is not a SmartReq workspace.');
  const manifest = parse('smartreq.json');
  if (!manifest) throw new Error(`Can't read ${warnings[0]}. Fix the file, then sync again.`);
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
        ...nodeMetaIn(meta, secretText(`${dir}/${entry}/folder.secret.json`)),
      };
      return [folder];
    });

  const collectionDirs = new Set(paths.filter((p) => /^collections\/[^/]+\/collection\.json$/.test(p)).map((p) => p.split('/')[1]));
  const collections: Collection[] = ordered(manifest.collections, collectionDirs).flatMap((slug) => {
    const meta = parse(`collections/${slug}/collection.json`);
    if (!meta) return [];
    const contract = parse(`collections/${slug}/openapi.json`);
    const spec = contract?.spec;
    if (contract && (!spec || typeof spec !== 'object' || Array.isArray(spec))) used.delete(`collections/${slug}/openapi.json`);
    return [
      {
        id: String(meta.id ?? cryptoId()),
        type: 'collection' as const,
        name: String(meta.name ?? slug),
        children: readChildren(`collections/${slug}`, meta.order),
        ...nodeMetaIn(meta, secretText(`collections/${slug}/collection.secret.json`)),
        ...(spec && typeof spec === 'object' && !Array.isArray(spec)
          ? { openapi: { spec: spec as Record<string, unknown>, ...(typeof contract.source === 'string' ? { source: contract.source } : {}) } }
          : {}),
      },
    ];
  });

  const envFiles = new Set(paths.filter((p) => /^environments\/[^/]+\.json$/.test(p) && !p.endsWith('.secret.json')).map((p) => p.slice('environments/'.length, -'.json'.length)));
  const snapshotDirs = new Map<string | null, string>([[null, NO_ENVIRONMENT_DIR]]);
  const environments: Environment[] = ordered(manifest.environments, envFiles).flatMap((slug) => {
    const raw = parse(`environments/${slug}.json`);
    if (!raw) return [];
    const id = String(raw.id ?? cryptoId());
    if (!snapshotDirs.has(id)) snapshotDirs.set(id, slug);
    return [
      {
        id,
        name: String(raw.name ?? slug),
        ...(raw.protected === true ? { protected: true } : {}),
        variables: mergeSecrets(kvIn(raw.variables), secretText(`environments/${slug}.secret.json`)),
        ...extraIn(raw, ENVIRONMENT_FIELDS),
      },
    ];
  });

  const globalsRaw = parse('globals.json');
  const globals = mergeSecrets(kvIn(globalsRaw?.variables), secretText('globals.secret.json'));

  const flowFiles = new Set(paths.filter((p) => /^flows\/[^/]+\.flow\.json$/.test(p)).map((p) => p.slice('flows/'.length)));
  const flows: Flow[] = ordered(manifest.flows, flowFiles).flatMap((file) => {
    const raw = parse(`flows/${file}`);
    if (raw && Array.isArray(raw.nodes)) return [raw as unknown as Flow];
    if (raw) {
      used.delete(`flows/${file}`);
      warnings.push(`flows/${file}: has no steps list`);
    }
    return [];
  });

  // Anything else under snapshots/ (another tool's, or for an environment that isn't here) is kept as it is.
  const snapshots: Snapshot[] = [...snapshotDirs].flatMap(([environmentId, dir]) => {
    const seen = new Set<string>();
    return paths
      .filter((p) => p.startsWith(`snapshots/${dir}/`) && !p.slice(`snapshots/${dir}/`.length).includes('/'))
      .sort()
      .flatMap((path) => {
        const raw = parse(path);
        if (!raw) return [];
        const snapshot = snapshotIn(raw, environmentId);
        // Saving moves a renamed file back to its own name, so that name has to be free.
        const own = snapshot && snapshotPath(dir, snapshot.request);
        if (snapshot && !seen.has(snapshot.request) && (path === own || files[own!] === undefined)) {
          seen.add(snapshot.request);
          return [snapshot];
        }
        used.delete(path);
        warnings.push(snapshot ? `${path}: there is another snapshot of the same request` : `${path}: isn't a snapshot this version can read`);
        return [];
      });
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
      ...(snapshots.length ? { snapshots } : {}),
    },
    warnings,
    kept: paths.filter((p) => !used.has(p) && p !== '.gitignore').sort(),
    snapshotDirs,
  };
};

/** False when the folder has a file for this snapshot that can't be read, which is left alone. */
export const canWriteSnapshot = (ws: Workspace, snapshot: Snapshot, kept: string[]): boolean => {
  if (!kept.length) return true;
  const files = workspaceToFiles({ ...ws, collections: [], globals: [], flows: [], snapshots: [snapshot] }, { kept });
  return Object.keys(files).some((p) => p.startsWith('snapshots/'));
};

/** Files whose content differs between two serializations, plus files to delete. */
export const diffFiles = (previous: FileMap, next: FileMap) => ({
  write: Object.keys(next).filter((p) => previous[p] !== next[p]),
  remove: Object.keys(previous).filter((p) => !(p in next)),
});

const without = (files: FileMap, paths: string[]): FileMap => {
  const skip = new Set(paths);
  return Object.fromEntries(Object.entries(files).filter(([p]) => !skip.has(p)));
};

/** The folder's files minus the kept ones: what a serialized workspace can be compared with. */
export const ownFiles = without;

/**
 * Load a folder and work out how to bring its files to canonical form.
 * Only files that made it into the workspace are ever rewritten or removed.
 */
export const planLoad = (files: FileMap) => {
  const { workspace, warnings, kept } = filesToWorkspace(files);
  const normalized = workspaceToFiles(workspace, { kept, gitignore: files['.gitignore'] });
  return { workspace, warnings, kept, files: normalized, ...diffFiles(without(files, kept), normalized) };
};

/** Files in a folder that must survive a save, even when its manifest can't be read. */
export const keptFiles = (files: FileMap): string[] => {
  try {
    return filesToWorkspace(files).kept;
  } catch {
    try {
      // Read the rest without the manifest's ordering. The manifest itself is ours to rewrite.
      return filesToWorkspace({ ...files, 'smartreq.json': `{"format":"${FORMAT}"}` }).kept;
    } catch {
      return [];
    }
  }
};
