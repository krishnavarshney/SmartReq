/**
 * Decides whether a piece of text may be public. Used while the docs model is built;
 * nothing after that sees the workspace.
 */
import { base64Utf8 } from '../../utils/base64';
import { REDACTED } from '../../utils/redact';
import { isSecretName } from '../../utils/secrets';

const MIN_SECRET_LENGTH = 6;

/** Replaces known secret values wherever they turn up in a text, in the forms they could take there. */
export const makeScrubber = (secrets: string[]) => {
  const needles = new Set<string>();
  for (const s of secrets) {
    if (s.trim().length < MIN_SECRET_LENGTH) continue;
    [s, encodeURIComponent(s), encodeURIComponent(s).replace(/%20/g, '+'), JSON.stringify(s).slice(1, -1), base64Utf8(s)].forEach((n) => needles.add(n));
  }
  const ordered = [...needles].sort((a, b) => b.length - a.length);
  return (text: string): string => {
    let out = text;
    for (const n of ordered) if (out.includes(n)) out = out.split(n).join(REDACTED);
    return dropUserinfo(out);
  };
};

/** `https://user:pass@host` becomes `https://host`, anywhere in a text. */
export const dropUserinfo = (text: string) => text.replace(/([a-z][a-z0-9+.-]*:\/\/)[^\s/?#@"'<>]*@/gi, '$1');

const INTERNAL_SUFFIX = /\.(internal|local|localdomain|lan|corp|intranet|private|home|test|svc|cluster)$/i;

/** Hosts only reachable from inside someone's network. */
export const isInternalHost = (host: string): boolean => {
  const h = host.toLowerCase().replace(/:\d+$/, '').replace(/^\[|\]$/g, '').replace(/\.$/, '');
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1' || /^f[cd][0-9a-f]{2}:/.test(h) || h.startsWith('fe80:')) return true;
  if (/^(127|10|0)\.\d+\.\d+\.\d+$/.test(h) || /^192\.168\.\d+\.\d+$/.test(h) || /^169\.254\.\d+\.\d+$/.test(h) || /^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(h)) return true;
  return INTERNAL_SUFFIX.test(h) || !/[.:]/.test(h);
};

/** Hosts of the web addresses in a text. */
export const hostsIn = (text: string): string[] => [...text.matchAll(/\b(?:https?|wss?):\/\/(?:[^\s/?#@"'<>]*@)?(\[[^\]]+\]|[^\s/?#"'<>)\]:]+)/gi)].map((m) => m[1]).filter((h) => !h.includes('{'));

const SECRET_VALUE = [
  /^(bearer|basic|token|digest|apikey)\s+\S/i,
  /\beyJ[\w-]{6,}\./,
  /\b(sk|pk|rk|whsec|key)[-_][A-Za-z0-9_-]{8,}/,
  /\b(gh[pousr]_|github_pat_|glpat-|xox[a-z]-|npm_|shpat_)[A-Za-z0-9_-]{6,}/,
  /\b(AKIA|ASIA)[0-9A-Z]{12,}/,
  /\bAIza[\w-]{20,}/,
  /-----BEGIN/,
];

/** Looks like a credential, an id or a person, whatever its field is called. */
export const looksPrivate = (value: string): boolean => {
  const v = value.trim();
  if (SECRET_VALUE.some((re) => re.test(v))) return true;
  if (/[^\s@]+@[^\s@]+\.[^\s@]+/.test(v)) return true;
  // Long runs mixing letters and digits: tokens, hashes, UUIDs.
  return v.split(/[\s,;=/]+/).some((part) => part.length >= 20 && /\d/.test(part) && /[a-z]/i.test(part) && /^[\w+~.-]+$/.test(part));
};

/** The value of a header, parameter or schema default, if it may be public. */
export const publicLiteral = (name: string, value: string, scrub: (text: string) => string): string | undefined => {
  const v = value.trim();
  if (!v || v.length > 200 || v.includes('{{') || isSecretName(name)) return undefined;
  if (/^(host|origin|referer|from)$/i.test(name.trim())) return undefined;
  if (looksPrivate(v) || v.includes('://') || scrub(v) !== v) return undefined;
  // `db.internal`, `10.0.0.4:5432`
  if (v.split(/[\s,;=/]+/).some((p) => /[.:]/.test(p) && isInternalHost(p))) return undefined;
  return v;
};

/** A JSON key that is really data: an email or id used as a map key. */
export const isDataKey = (key: string) => looksPrivate(key) || /^\d+$/.test(key) || key.length > 80;
