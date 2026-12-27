/**
 * Take secrets out of anything that leaves the machine: reports, notifications, snapshots, prompts.
 *
 * Two passes, because neither is enough alone:
 *  - by name: headers, variables, query parameters and JSON fields called token, password, cookie...
 *  - by value: the known secret values, wherever they turn up (a URL, an error message, a response).
 *
 * A token the server creates during a run is only caught by its field name.
 */
import type { AuthDetails, KeyValueItem } from '../types';
import { base64Utf8 } from './base64';
import { isSecretName } from './secrets';

export const REDACTED = '[redacted]';
/** Shorter values are only matched by name: a secret of "1" would blank half a report. */
const MIN_VALUE_LENGTH = 6;
const MAX_DEPTH = 60;

const isReference = (v: string) => /^\s*\{\{[^{}]+\}\}\s*$/.test(v);

/** The secret values in use: secret-named variables or data columns, and literal credentials in auth blocks. */
export const collectSecrets = (
  variables: Pick<KeyValueItem, 'key' | 'value'>[],
  auths: (AuthDetails | undefined)[] = [],
  rows: Record<string, string>[] = []
): string[] => {
  const found = new Set<string>();
  const add = (v: string | undefined) => {
    if (v && !isReference(v)) found.add(v);
  };
  const lookup = new Map(variables.map((v) => [v.key.trim().toLowerCase(), v.value]));
  const resolve = (v: string | undefined) => (v ?? '').replace(/\{\{(.+?)\}\}/g, (m, k: string) => lookup.get(k.trim().toLowerCase()) ?? m);

  // Vault entries are secret whatever they're called; CI passes them in as --var vault.name=...
  variables.forEach((v) => (isSecretName(v.key) || /^vault\./i.test(v.key.trim())) && add(v.value));
  rows.forEach((row) => Object.entries(row).forEach(([k, v]) => isSecretName(k) && add(v)));
  for (const auth of auths) {
    if (!auth) continue;
    // Resolved, so a credential kept in a variable with an ordinary name is covered too.
    [auth.token, auth.basicPass, auth.apiKeyValue, auth.oauth2?.accessToken, auth.oauth2?.clientSecret, auth.oauth2?.password].forEach((v) => add(resolve(v)));
    if (auth.basicPass) add(base64Utf8(`${resolve(auth.basicUser)}:${resolve(auth.basicPass)}`));
  }
  return [...found];
};

export interface Redactor {
  /** A copy of `value` (string, JSON-like object or array) without secrets. Other objects pass through. */
  <T>(value: T): T;
}

const tryDecode = (s: string) => {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
};

/** `name=value` pairs in URLs and form bodies. */
const redactPairs = (text: string) =>
  text.replace(/(^|[?&])([^=&?#\s]{1,200})=([^&#\s]*)/g, (whole, lead: string, name: string, value: string) =>
    value && !value.includes(REDACTED) && !/^(\{\{|%7B%7B)/i.test(value) && isSecretName(tryDecode(name)) ? `${lead}${name}=${REDACTED}` : whole
  );

export const makeRedactor = (secrets: string[]): Redactor => {
  const needles = new Set<string>();
  for (const s of secrets) {
    if (s.length < MIN_VALUE_LENGTH) continue;
    [s, encodeURIComponent(s), encodeURIComponent(s).replace(/%20/g, '+'), JSON.stringify(s).slice(1, -1), base64Utf8(s)].forEach((n) => needles.add(n));
  }
  // Longest first, so a secret that contains another one is replaced whole.
  const ordered = [...needles].sort((a, b) => b.length - a.length);

  const text = (value: string): string => {
    let out = value;
    for (const n of ordered) if (out.includes(n)) out = out.split(n).join(REDACTED);
    if (/^\s*[[{]/.test(out)) {
      try {
        const parsed: unknown = JSON.parse(out);
        const clean = walk(parsed, 0);
        // Re-serialize only when something changed, so untouched bodies keep their formatting.
        return JSON.stringify(clean) === JSON.stringify(parsed) ? out : JSON.stringify(clean, null, out.includes('\n') ? 2 : undefined);
      } catch {
        /* not JSON */
      }
    }
    return /=/.test(out) ? redactPairs(out) : out;
  };

  /** Strings only: numbers and booleans keep their type, so a report still works as a baseline. */
  const byName = (name: string, value: unknown): value is string => typeof value === 'string' && value !== '' && !isReference(value) && isSecretName(name);

  const walk = (value: unknown, depth: number): unknown => {
    if (typeof value === 'string') return text(value);
    if (!value || typeof value !== 'object' || depth > MAX_DEPTH) return value;
    if (Array.isArray(value)) return value.map((v) => walk(v, depth + 1));
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) return value;
    const row = value as Record<string, unknown>;
    // { key | name, value } rows: headers, parameters, variables, cookies.
    const rowName = typeof row.key === 'string' ? row.key : typeof row.name === 'string' ? row.name : undefined;
    const secretRow = rowName !== undefined && 'value' in row && byName(rowName, row.value);
    return Object.fromEntries(
      Object.entries(row).map(([k, v]) => {
        if ((k === 'value' && secretRow) || byName(k, v)) return [k, REDACTED];
        if (k === 'cookies' && Array.isArray(v)) return [k, v.map((c) => (c && typeof c === 'object' && 'value' in c ? { ...c, value: REDACTED } : walk(c, depth + 1)))];
        return [k, walk(v, depth + 1)];
      })
    );
  };
  return <T,>(value: T): T => walk(value, 0) as T;
};
