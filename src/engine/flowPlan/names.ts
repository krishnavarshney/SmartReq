/**
 * Reading names: `userId`, `user_id` and `/users/{{id}}` all mean a user's id. Matching these in
 * plain code does most of a flow's wiring before a model is asked anything.
 */

/** `userID`, `user_id`, `user-id` → ['user', 'id'] */
export const words = (name: string): string[] =>
  name
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z\d]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());

export const singular = (word: string): string => {
  if (word.length < 4 || /(ss|us|is)$/.test(word)) return word;
  if (/ies$/.test(word)) return `${word.slice(0, -3)}y`;
  if (/(ch|sh|x|z|ss)es$/.test(word)) return word.slice(0, -2);
  return word.endsWith('s') ? word.slice(0, -1) : word;
};

export const isPlural = (word: string) => singular(word) !== word;

/** `orderItems` → `order item` */
export const entityName = (name: string): string => {
  const w = words(name);
  return w.length ? [...w.slice(0, -1), singular(w[w.length - 1])].join(' ') : '';
};

/** Values, not names: ids, emails, hashes and tokens. They're kept out of prompts. */
export const looksLikeData = (text: string): boolean =>
  /^\d+$/.test(text) ||
  /[@\s]/.test(text) ||
  /^[0-9a-f]{8}-[0-9a-f]{4}-/i.test(text) ||
  /^[0-9a-f]{16,}$/i.test(text) ||
  (text.length >= 16 && /\d/.test(text) && /[a-z]/i.test(text) && !/[-_.]/.test(text)) ||
  (text.length >= 24 && (text.match(/\d/g)?.length ?? 0) >= 4);

/** A property name that can go in a prompt. Maps keyed by an email or an id would leak values. */
export const isPlainKey = (key: string): boolean => /^[A-Za-z_$][\w$-]{0,59}$/.test(key) && !looksLikeData(key);

/** What a name asks for. */
export interface Meaning {
  kind: 'id' | 'token' | 'other';
  /** Whose: `user` in `userId`. Empty when the name doesn't say. */
  entity: string;
  /** All words, for exact matches. */
  text: string;
  /** For tokens: `refresh`, `reset` and the like, which must match exactly. */
  special: string;
}

const ID_WORDS = new Set(['id', 'uuid', 'guid']);
const TOKEN_WORDS = new Set(['token', 'jwt', 'bearer']);
const SPECIAL_TOKENS = ['refresh', 'reset', 'csrf', 'xsrf', 'verification', 'verify', 'invite', 'invitation', 'device', 'push', 'page', 'next', 'continuation', 'confirmation', 'activation'];

export const meaningOf = (name: string): Meaning => {
  const w = words(name);
  const text = w.join(' ');
  const last = w[w.length - 1] ?? '';
  if (w.some((x) => TOKEN_WORDS.has(singular(x)))) return { kind: 'token', entity: '', text, special: w.find((x) => SPECIAL_TOKENS.includes(x)) ?? '' };
  if (ID_WORDS.has(last)) return { kind: 'id', entity: w.slice(0, -1).join(' '), text, special: '' };
  return { kind: 'other', entity: w.slice(0, -1).join(' '), text, special: '' };
};

/** Path segments of a URL template's path, without `api` and version prefixes. */
export const pathSegments = (path: string): string[] => path.split(/[?#]/)[0].split('/').filter((s) => s && !/^(api|rest|v\d+(\.\d+)*)$/i.test(s));

export const isVariableSegment = (segment: string) => segment.startsWith(':') || segment.includes('{{');

/** What a path is about: `/v1/users/{{id}}/activate` → `user`. */
export const resourceOf = (path: string): string => {
  const segments = pathSegments(path);
  const literals = segments.filter((s) => !isVariableSegment(s));
  if (!literals.length) return '';
  const last = literals[literals.length - 1];
  if (isPlural(words(last).at(-1) ?? '')) return entityName(last);
  // `/users/{{id}}/activate`, `/users/me`: the action isn't the resource.
  const collection = [...literals].reverse().find((s) => isPlural(words(s).at(-1) ?? ''));
  return entityName(collection ?? last);
};

/** The literal segment in front of a variable: `user` for `{{id}}` in `/users/{{id}}/orders`. */
export const ownerOf = (path: string, variable: string): string => {
  const segments = pathSegments(path);
  const target = variable.trim().toLowerCase();
  const at = segments.findIndex((s) => s.toLowerCase() === `:${target}` || [...s.matchAll(/\{\{\s*([^{}]+?)\s*\}\}/g)].some((m) => m[1].toLowerCase() === target));
  for (let i = at - 1; i >= 0; i--) if (!isVariableSegment(segments[i])) return entityName(segments[i]);
  return '';
};
