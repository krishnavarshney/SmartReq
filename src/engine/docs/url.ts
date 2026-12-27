/** Splits a request's URL into the published address and a path template. */
import type { KeyValueItem } from '../../types';
import { parseQueryString, splitUrl } from '../../utils/http-data';
import { isSecretName } from '../../utils/secrets';
import { looksPrivate } from './rules';

const VAR = /\{\{([^{}]+)\}\}/g;
const nameOf = (raw: string) => raw.trim().replace(/^\$/, '');
export const HIDDEN_HOST = '{{host}}';

export interface AddressBook {
  /** Values from the chosen environment and --var, by lower-cased name. The only values that can become an address. */
  values: Map<string, string>;
}

export const addressBook = (items: KeyValueItem[]): AddressBook => ({
  values: new Map(items.filter((v) => v.enabled !== false && v.key.trim() && !isSecretName(v.key)).map((v) => [v.key.trim().toLowerCase(), v.value.trim()])),
});

/** An http(s) or ws(s) address without credentials, query or trailing slash. */
const asAddress = (value: string): string | undefined => {
  if (value.includes('{{')) return undefined;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(value) ? value : `https://${value}`);
    if (!/^(https?|wss?):$/.test(u.protocol) || u.username || u.password || u.search || u.hash) return undefined;
    return `${u.origin === 'null' ? `${u.protocol}//${u.host}` : u.origin}${u.pathname}`.replace(/\/+$/, '');
  } catch {
    return undefined;
  }
};

export interface SplitUrl {
  base: string;
  resolved: boolean;
  /** An address typed into the URL that no environment holds, so it isn't shown. */
  hiddenHost?: string;
  /** The chosen environment has a value for the address, but it can't be published. */
  unusable?: boolean;
  /** `/users/{id}` */
  path: string;
  pathNames: string[];
  query: { key: string; value: string }[];
  /** A path segment that looked like a credential or id was replaced. */
  replaced: boolean;
}

export const splitRequestUrl = (raw: string, book: AddressBook): SplitUrl => {
  let url = raw.trim();
  // A bare `api.example.com/users` is sent over https.
  if (!/^([a-z][a-z0-9+.-]*:\/\/|\{\{|\/)/i.test(url) && /^[^/?#]*(\.|localhost|:\d)/i.test(url)) url = `https://${url}`;
  const m = /^((?:[a-z][a-z0-9+.-]*|\{\{[^{}]+\}\}):\/\/(?:\{\{[^{}]+\}\}|[^/?#])*|\{\{[^{}]+\}\}(?::(?:\d+|\{\{[^{}]+\}\}))?(?=[/?#]|$))/i.exec(url);
  const address = m?.[1] ?? '';
  const { base: rest, query } = splitUrl(url.slice(address.length));

  let base = HIDDEN_HOST;
  let resolved = false;
  let hiddenHost: string | undefined;
  let unusable: boolean | undefined;
  let prefix = '';
  if (address.includes('{{')) {
    let missing = false;
    const filled = address.replace(VAR, (whole, k: string) => {
      const v = book.values.get(k.trim().toLowerCase());
      if (!v) missing = true;
      return v || whole;
    });
    const found = missing ? undefined : asAddress(filled);
    unusable = !missing && !found ? true : undefined;
    // Only names and punctuation may stay: `https://{{tenant}}.corp.example` has a host written into it.
    const literal = address.replace(VAR, '').replace(/^(https?|wss?):\/\//i, '').replace(/^:\/\//, '');
    if (found) [base, resolved] = [found, true];
    else if (/^(:\d*)?$/.test(literal)) base = address.replace(VAR, (_, k: string) => `{{${k.trim()}}}`);
    else hiddenHost = literal;
  } else if (address) {
    const full = asAddress(address);
    const known = [...book.values.values()].map(asAddress).filter((v): v is string => !!v);
    const target = `${full ?? ''}${rest}`;
    const match = known.filter((k) => target === k || target.startsWith(`${k}/`)).sort((a, b) => b.length - a.length)[0];
    if (full && match) {
      base = match;
      resolved = true;
      prefix = match.slice(full.length);
    } else hiddenHost = address;
  }

  let replaced = false;
  const pathNames: string[] = [];
  const named = (n: string) => {
    if (!pathNames.includes(n)) pathNames.push(n);
    return `{${n}}`;
  };
  const path = rest
    .slice(prefix.length)
    .split('/')
    .map((segment) => {
      const colon = /^:([A-Za-z_][\w-]*)$/.exec(segment);
      if (colon) return named(colon[1]);
      const text = segment.replace(VAR, (_, k: string) => named(nameOf(k)));
      if (text === segment && looksPrivate(segment)) {
        replaced = true;
        return named('id');
      }
      return text;
    })
    .join('/')
    .replace(/^(?=[^/])/, '/');

  return { base, resolved, hiddenHost, unusable, path: path || '/', pathNames, query: parseQueryString(query), replaced };
};

/** A URL that finds the same operation as the request would. */
export const probeUrl = (raw: string): string => {
  const { path } = splitRequestUrl(raw, { values: new Map() });
  return `http://docs.invalid${path.replace(/\{[^}]+\}/g, 'x')}`;
};

/** `/v2/users/{userId}` with the template `/users/{id}` is `/v2/users/{id}`. */
export const alignPath = (path: string, template: string): string => {
  const p = path.replace(/\/+$/, '').split('/');
  const t = template.replace(/\/+$/, '').split('/').filter((s, i) => i > 0 || s);
  if (p.length < t.length) return path;
  return [...p.slice(0, p.length - t.length), ...t].join('/') || '/';
};

