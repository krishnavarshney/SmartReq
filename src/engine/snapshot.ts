/**
 * Approved responses. `buildSnapshot` turns a response into one, `checkSnapshot` says what has
 * changed since. The app and the CLI both use these, so they agree on every result and every file.
 */
import type { ApiResponse, Snapshot, TestResult } from '../types';
import type { Redactor } from '../utils/redact';
import { cleanBody, compareBodies, compareHead, compareShape, describeChange, dropIgnored, isBreaking, mediaType, parsePath, readBody, shapeOfBody, sortKeys, withoutIgnored, type Body, type Change, type CompareRules } from './compare';

/** Name of the test result a snapshot check adds to a request. */
export const SNAPSHOT_TEST = 'Matches the snapshot';

/** Larger bodies are saved as fields and types only. */
export const MAX_VALUES_BYTES = 256 * 1024;
const MAX_SHAPE_PATHS = 5000;

/** The response can't be saved as a snapshot. The message says what to do. */
export class SnapshotError extends Error {}

const sortDeep = (value: unknown): unknown =>
  Array.isArray(value) ? value.map(sortDeep) : value && typeof value === 'object' ? sortKeys(Object.fromEntries(Object.entries(value).map(([k, v]) => [k, sortDeep(v)]))) : value;

export const snapshotRules = (s: Pick<Snapshot, 'mode' | 'ignore' | 'matchBy'>): CompareRules => ({ mode: s.mode, ignore: s.ignore, ...(s.matchBy ? { matchBy: s.matchBy } : {}) });

const savedBody = (s: Snapshot): Body | undefined =>
  s.mode !== 'values' ? undefined : s.text !== undefined ? { kind: 'text', text: s.text } : s.body !== undefined ? { kind: 'json', value: s.body } : { kind: 'empty' };

const bodyChanges = (s: Snapshot, body: Body): Change[] => {
  const saved = savedBody(s);
  if (saved) return compareBodies(saved, body, snapshotRules(s));
  const changes = compareShape(withoutIgnored(s.shape ?? {}, s.ignore), shapeOfBody(body, s.ignore));
  return [...changes.filter(isBreaking), ...changes.filter((c) => !isBreaking(c))];
};

/** What changed since the snapshot was saved. `redact` must know the secrets the request was sent with. */
export const checkSnapshot = (s: Snapshot, response: ApiResponse, redact: Redactor): Change[] => [
  ...compareHead(s, { status: response.status, contentType: mediaType(response) }),
  ...bodyChanges(s, cleanBody(readBody(response), redact)),
];

/** The check as a test result, so reports and exit codes need no special case. */
export const snapshotTest = (changes: Change[]): TestResult => {
  const failures = changes.filter(isBreaking).map(describeChange);
  if (!failures.length) return { name: SNAPSHOT_TEST, passed: true };
  return { name: SNAPSHOT_TEST, passed: false, error: `${failures.slice(0, 10).join('; ')}${failures.length > 10 ? `; and ${failures.length - 10} more` : ''}` };
};

export interface SnapshotInput {
  environmentId: string | null;
  request: string;
  name: string;
  response: ApiResponse;
  redact: Redactor;
  /** Its rules carry over, and so does what it knows about lists that are empty this time. */
  previous?: Snapshot;
  /** Replaces the previous snapshot's rules. */
  rules?: Partial<CompareRules>;
}

/** Throws SnapshotError when the response has too many different fields to be worth saving. */
export const buildSnapshot = ({ environmentId, request, name, response, redact, previous, rules }: SnapshotInput): Snapshot => {
  const body = cleanBody(readBody(response), redact);
  const ignore = [...new Set(rules?.ignore ?? previous?.ignore ?? [])].sort();
  const matchBy = rules?.matchBy ?? previous?.matchBy;
  const wanted = rules?.mode ?? previous?.mode ?? 'shape';
  const values =
    wanted !== 'values' || body.kind === 'empty' ? {} : body.kind === 'text' ? { text: body.text } : { body: sortDeep(dropIgnored(body.value, ignore)) };
  const fits = new TextEncoder().encode(JSON.stringify(values, null, 2)).length <= MAX_VALUES_BYTES;
  const mode = wanted === 'values' && fits ? 'values' : 'shape';
  let shape: Record<string, string> | undefined;
  if (mode === 'shape') {
    shape = shapeOfBody(body, ignore);
    const old = previous?.shape && withoutIgnored(previous.shape, ignore);
    if (old) {
      // An empty list says nothing about its items, so what was approved about them still stands.
      const empty = compareShape(old, shape).flatMap((c) => (c.kind === 'empty' && c.after !== undefined ? [parsePath(c.path)!] : []));
      const inside = (path: string) => {
        const p = parsePath(path) ?? [];
        return empty.some((e) => p.length > e.length && JSON.stringify(p.slice(0, e.length)) === JSON.stringify(e));
      };
      for (const [path, types] of Object.entries(old)) if (!(path in shape) && inside(path)) shape[path] = types;
      shape = sortKeys(shape);
    }
    const count = Object.keys(shape).length;
    if (count > MAX_SHAPE_PATHS) throw new SnapshotError(`This response has ${count} different fields, too many for a snapshot. Ignore the part where names are data (such as $.usersById.*), then save again.`);
  }
  return {
    environmentId,
    request,
    name,
    status: response.status,
    contentType: mediaType(response),
    mode,
    ignore,
    ...(matchBy && Object.keys(matchBy).length ? { matchBy: sortKeys(matchBy) } : {}),
    ...(shape ? { shape } : values),
    ...(previous?.extra ? { extra: previous.extra } : {}),
  };
};

/** The same approved response with other rules. Returns a copy; what was approved doesn't change. */
export const withRules = (s: Snapshot, rules: Pick<CompareRules, 'ignore' | 'matchBy'>): Snapshot => {
  const { matchBy: _, ...rest } = s;
  const ignore = [...new Set(rules.ignore)].sort();
  return {
    ...rest,
    ignore,
    ...(rules.matchBy && Object.keys(rules.matchBy).length ? { matchBy: sortKeys(rules.matchBy) } : {}),
    ...(s.shape ? { shape: withoutIgnored(s.shape, ignore) } : {}),
    ...(s.body !== undefined ? { body: dropIgnored(s.body, ignore) } : {}),
  };
};

/** Every value was asked for but the response is too big to keep them. */
export const savedAsShape = (s: Snapshot, wanted: CompareRules['mode'] | undefined) => wanted === 'values' && s.mode === 'shape';

export const findSnapshot = (snapshots: Snapshot[] | undefined, request: string | undefined, environmentId: string | null | undefined) =>
  request === undefined || environmentId === undefined ? undefined : snapshots?.find((s) => s.request === request && s.environmentId === environmentId);

/** The list with `next` in place of the one it updates. */
export const putSnapshot = (snapshots: Snapshot[] | undefined, next: Snapshot): Snapshot[] => [
  ...(snapshots ?? []).filter((s) => s.request !== next.request || s.environmentId !== next.environmentId),
  next,
];
