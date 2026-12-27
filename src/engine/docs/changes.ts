/** What changed between two published versions of the docs. Works on docs models only. */
import type { DocsField, DocsModel, DocsRequest } from './types';
import { DOCS_GENERATOR } from './types';

export interface ChangeNote {
  /** Could break a client written against the earlier version. */
  breaking: boolean;
  text: string;
}
export interface RequestChange {
  method: string;
  path: string;
  name: string;
  /** Page of the request, when it still has one. */
  slug?: string;
  notes: ChangeNote[];
}
export interface DocsChanges {
  from?: string;
  to?: string;
  added: RequestChange[];
  removed: RequestChange[];
  changed: RequestChange[];
}

const keyOf = (r: DocsRequest) => `${r.method} ${r.path.replace(/\{[^}]+\}/g, '{}').replace(/\/+$/, '')}`;

const flatten = (fields: DocsField[], out = new Map<string, DocsField>()) => {
  for (const f of fields) {
    if (f.path) out.set(f.path, f);
    flatten(f.children ?? [], out);
    f.variants?.forEach((v) => flatten(v.children, out));
  }
  return out;
};

/** "integer" to "number" is only wider; so is adding or dropping null. */
const sameType = (a: string, b: string) => {
  const norm = (t: string) => t.replace(/\binteger/g, 'number').split(' or ').filter((x) => x !== 'null').sort().join(' or ');
  return norm(a) === norm(b) || norm(a) === 'any' || norm(b) === 'any';
};

/** Only the outermost of a removed or added branch: its children are implied. */
const outermost = (paths: string[]) => paths.filter((p) => !paths.some((q) => q !== p && p.startsWith(q) && /^[.[]/.test(p.slice(q.length))));

const compareFields = (was: DocsField[], now: DocsField[], where: 'body' | 'response', label: string): ChangeNote[] => {
  const a = flatten(was);
  const b = flatten(now);
  const notes: ChangeNote[] = [];
  const response = where === 'response';
  for (const p of outermost([...a.keys()].filter((k) => !b.has(k)))) notes.push({ breaking: true, text: `${label} no longer ${response ? 'has' : 'takes'} \`${p}\`` });
  for (const p of outermost([...b.keys()].filter((k) => !a.has(k)))) {
    const required = !response && !!b.get(p)!.required;
    notes.push({ breaking: required, text: `${label} has a new ${required ? 'required ' : ''}field \`${p}\`` });
  }
  for (const [p, f] of a) {
    const g = b.get(p);
    if (!g) continue;
    if (!sameType(f.type, g.type)) notes.push({ breaking: true, text: `${label}: \`${p}\` changed from ${f.type} to ${g.type}` });
    if (!response && !f.required && g.required) notes.push({ breaking: true, text: `${label}: \`${p}\` is now required` });
    if (!response && f.required && !g.required) notes.push({ breaking: false, text: `${label}: \`${p}\` is now optional` });
    if (response && f.required && !g.required) notes.push({ breaking: true, text: `${label}: \`${p}\` may now be missing` });
    const lost = (f.enum ?? []).filter((v) => g.enum && !g.enum.includes(v));
    const won = (g.enum ?? []).filter((v) => f.enum && !f.enum.includes(v));
    if (lost.length) notes.push({ breaking: !response, text: `${label}: \`${p}\` no longer allows ${lost.map((v) => `\`${v}\``).join(', ')}` });
    if (won.length) notes.push({ breaking: false, text: `${label}: \`${p}\` can now be ${won.map((v) => `\`${v}\``).join(', ')}` });
    if (!f.deprecated && g.deprecated) notes.push({ breaking: false, text: `${label}: \`${p}\` is deprecated` });
  }
  return notes;
};

const PLACE = { path: 'path parameter', query: 'query parameter', header: 'header' };

const compareRequest = (a: DocsRequest, b: DocsRequest): ChangeNote[] => {
  const notes: ChangeNote[] = [];
  if (!a.deprecated && b.deprecated) notes.push({ breaking: false, text: 'Marked as deprecated' });
  const auth = (r: DocsRequest) => (r.auth ? `${r.auth.label}${r.auth.name ? ` in \`${r.auth.name}\`` : ''}` : 'none');
  if (auth(a) !== auth(b)) notes.push({ breaking: !!b.auth, text: `Authorization changed from ${auth(a)} to ${auth(b)}` });
  // Path parameters are matched by position: a new name for one changes nothing for callers.
  const params = (r: DocsRequest) => new Map(r.params.filter((p) => p.in !== 'path').map((p) => [`${p.in} ${p.in === 'header' ? p.name.toLowerCase() : p.name}`, p]));
  const [pa, pb] = [params(a), params(b)];
  for (const [k, p] of pa) {
    const q = pb.get(k);
    if (!q) notes.push({ breaking: true, text: `Removed the ${PLACE[p.in]} \`${p.name}\`` });
    else {
      if (!sameType(p.type, q.type)) notes.push({ breaking: true, text: `The ${PLACE[p.in]} \`${p.name}\` changed from ${p.type} to ${q.type}` });
      if (!p.required && q.required) notes.push({ breaking: true, text: `The ${PLACE[p.in]} \`${p.name}\` is now required` });
      if (p.required && !q.required) notes.push({ breaking: false, text: `The ${PLACE[p.in]} \`${p.name}\` is now optional` });
    }
  }
  for (const [k, p] of pb) if (!pa.has(k)) notes.push({ breaking: !!p.required, text: `New ${p.required ? 'required ' : ''}${PLACE[p.in]} \`${p.name}\`` });
  if (!a.body && b.body) notes.push({ breaking: !!b.body.required, text: 'Now takes a body' });
  else if (a.body && !b.body) notes.push({ breaking: true, text: 'No longer takes a body' });
  else if (a.body && b.body) notes.push(...compareFields(a.body.fields, b.body.fields, 'body', 'Body'));
  const now = new Map(b.responses.map((r) => [r.status, r]));
  const was = new Map(a.responses.map((r) => [r.status, r]));
  for (const [status, r] of was) {
    const next = now.get(status);
    if (!next) notes.push({ breaking: /^2/.test(status), text: `Response ${status} is no longer documented` });
    else notes.push(...compareFields(r.fields, next.fields, 'response', `Response ${status}`));
  }
  for (const status of now.keys()) if (!was.has(status)) notes.push({ breaking: false, text: `New response ${status}` });
  return notes.sort((x, y) => Number(y.breaking) - Number(x.breaking));
};

export const compareDocs = (before: DocsModel, after: DocsModel): DocsChanges => {
  const was = new Map(before.requests.map((r) => [keyOf(r), r]));
  const now = new Map(after.requests.map((r) => [keyOf(r), r]));
  const line = (r: DocsRequest, notes: ChangeNote[] = [], slug?: string): RequestChange => ({ method: r.method, path: r.path, name: r.name, ...(slug ? { slug } : {}), notes });
  return {
    ...(before.version ? { from: before.version } : {}),
    ...(after.version ? { to: after.version } : {}),
    added: [...now].filter(([k]) => !was.has(k)).map(([, r]) => line(r, [], r.slug)),
    removed: [...was].filter(([k]) => !now.has(k)).map(([, r]) => line(r)),
    changed: [...now].flatMap(([k, r]) => {
      const old = was.get(k);
      const notes = old ? compareRequest(old, r) : [];
      return notes.length ? [line(r, notes, r.slug)] : [];
    }),
  };
};

export const hasChanges = (c: DocsChanges) => c.added.length + c.removed.length + c.changed.length > 0;

/* ------------------------------------------------------------------ */
/* Reading an earlier build                                            */
/* ------------------------------------------------------------------ */

const str = (v: unknown): string => (typeof v === 'string' ? v : '');
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object') : []);

/**
 * Reads the docs.json of an earlier build, keeping only what the comparison uses.
 * Anything SmartReq didn't publish is refused: comparing with a private spec would print
 * the names of its private endpoints under "Removed".
 */
export const readEarlierDocs = (raw: unknown): DocsModel => {
  const m = raw as Record<string, unknown> | null;
  if (!m || typeof m !== 'object' || m.generator !== DOCS_GENERATOR || !Array.isArray(m.requests)) {
    throw new Error('It isn\'t the docs.json of an earlier "smartreq docs" build. Only those are accepted, so nothing unpublished can end up on the page.');
  }
  const fields = (v: unknown, depth = 0): DocsField[] =>
    depth > 20
      ? []
      : list(v).map((f) => ({
          name: str(f.name),
          path: str(f.path),
          type: str(f.type) || 'any',
          ...(f.required === true ? { required: true } : {}),
          ...(f.deprecated === true ? { deprecated: true } : {}),
          ...(Array.isArray(f.enum) ? { enum: f.enum.map(String) } : {}),
          ...(f.children ? { children: fields(f.children, depth + 1) } : {}),
          ...(f.variants ? { variants: list(f.variants).map((x) => ({ label: str(x.label), children: fields(x.children, depth + 1) })) } : {}),
        }));
  const requests = list(m.requests).map((r): DocsRequest => {
    const auth = r.auth as Record<string, unknown> | undefined;
    const body = r.body as Record<string, unknown> | undefined;
    return {
      slug: str(r.slug),
      name: str(r.name),
      group: str(r.group),
      method: str(r.method),
      base: '',
      path: str(r.path),
      ...(r.deprecated === true ? { deprecated: true } : {}),
      ...(auth ? { auth: { type: 'bearer', label: str(auth.label), ...(auth.name ? { name: str(auth.name) } : {}) } } : {}),
      params: list(r.params).filter((p) => ['path', 'query', 'header'].includes(str(p.in))).map((p) => ({ ...fields([p])[0], in: p.in as 'path', sample: '' })),
      ...(body ? { body: { contentType: str(body.contentType), fields: fields(body.fields), ...(body.required === true ? { required: true } : {}) } } : {}),
      responses: list(r.responses).map((x) => ({ status: str(x.status), fields: fields(x.fields) })),
      inferred: r.inferred === true,
    };
  });
  return { generator: DOCS_GENERATOR, format: 1, title: str(m.title), ...(m.version ? { version: str(m.version) } : {}), bases: [], auth: [], groups: [], requests };
};
