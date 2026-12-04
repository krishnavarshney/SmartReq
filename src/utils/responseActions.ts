/**
 * Pure helpers behind the response viewer's value menu: turn a JSON path into
 * readable script accessors, build test assertions for the scripting sandbox
 * (`pm.test` / `pm.expect` in utils/scripting.ts), and label values for menus.
 */
import type { KeyValueItem } from '../types';

/** Object keys are strings, array indexes are numbers. */
export type JsonPath = readonly (string | number)[];

export type JsonType = 'string' | 'number' | 'boolean' | 'array' | 'object' | 'null';

export type AssertionKind = 'equals' | 'exists' | 'type' | 'length';

/** The accessor the sandbox exposes for the parsed response body. */
export const BODY_ACCESSOR = 'pm.response.json()';

/** Containers bigger than this (as compact JSON) get no "equals" test: the script would be unreadable. */
export const EQUALS_MAX_CHARS = 2000;

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

export const jsonTypeOf = (value: unknown): JsonType => {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  const t = typeof value;
  if (t === 'string' || t === 'number' || t === 'boolean') return t;
  return 'object';
};

/** Can this key be written as `.key`? (Reserved words are fine as property names.) */
export const isIdentifier = (key: string): boolean => IDENTIFIER.test(key);

const segment = (part: string | number, first: boolean): string => {
  if (typeof part === 'number') return `[${part}]`;
  if (isIdentifier(part)) return first ? part : `.${part}`;
  return `[${JSON.stringify(part)}]`;
};

/** Human-readable JS path, e.g. `data.items[0].id` or `["first name"]`. Empty for the root. */
export const formatPath = (path: JsonPath): string => path.map((p, i) => segment(p, i === 0)).join('');

/** JS expression for the value at `path`, rooted at `base` (default: the parsed response body). */
export const accessorFor = (path: JsonPath, base: string = BODY_ACCESSOR): string =>
  base + path.map((p) => segment(p, false)).join('');

/** The value at `path`, or undefined when the path does not resolve. */
export const getAtPath = (root: unknown, path: JsonPath): unknown => {
  let cur: unknown = root;
  for (const p of path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    if (Array.isArray(cur) ? typeof p !== 'number' : !Object.prototype.hasOwnProperty.call(cur, p)) return undefined;
    cur = (cur as Record<string | number, unknown>)[p];
  }
  return cur;
};

/** Shorten for display, keeping the start. Never used on code that runs. */
export const truncate = (text: string, max: number): string => (text.length > max ? `${text.slice(0, Math.max(1, max - 1))}…` : text);

/** Shorten a path for display, keeping the end (the part people recognise). */
export const truncatePath = (text: string, max: number): string => (text.length > max ? `…${text.slice(text.length - (max - 1))}` : text);

const plural = (n: number, word: string) => `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;

/** Short label for a value: strings quoted and truncated, containers summarised. */
export const valueLabel = (value: unknown, max = 32): string => {
  switch (jsonTypeOf(value)) {
    case 'string': {
      const s = value as string;
      // Keep the closing quote visible so a truncated string still reads as a string.
      return s.length + 2 > max ? `"${truncate(s, Math.max(2, max - 2))}"` : JSON.stringify(s);
    }
    case 'array':
      return `[${plural((value as unknown[]).length, 'item')}]`;
    case 'object':
      return `{${plural(Object.keys(value as object).length, 'key')}}`;
    default:
      return String(value);
  }
};

/** A JS literal for a JSON value. Exact: never truncated. */
export const literal = (value: unknown): string => {
  if (value === undefined) return 'undefined';
  if (typeof value === 'number') return Object.is(value, -0) ? '0' : String(value);
  return JSON.stringify(value);
};

/** A JS string literal, single-quoted when that avoids escaping double quotes. */
export const jsString = (text: string): string => {
  const json = JSON.stringify(text);
  if (!text.includes('"') || text.includes("'")) return json;
  // Every `"` inside JSON is escaped as `\"`; unescape it and wrap in single quotes instead.
  return `'${json.slice(1, -1).replace(/\\"/g, '"')}'`;
};

/** Is an "equals" test sensible for this value? Primitives always; containers only when small. */
export const canAssertEquals = (value: unknown): boolean => {
  if (value === null || typeof value !== 'object') return value !== undefined;
  try {
    return JSON.stringify(value).length <= EQUALS_MAX_CHARS;
  } catch {
    return false;
  }
};

export interface AssertionOption {
  kind: AssertionKind;
  /** Menu label, e.g. `Equals 42`, `Is a string`, `Has length 3`. */
  label: string;
  /** Test name used in the script and the toast, e.g. `id equals 42`. */
  name: string;
  /** One line of test script. */
  code: string;
}

const pathName = (path: JsonPath): string => (path.length ? truncatePath(formatPath(path), 48) : 'body');

const testLine = (name: string, expectation: string): string => `pm.test(${jsString(name)}, () => ${expectation});`;

/** Build one assertion for the value at `path`. */
export const buildAssertion = (path: JsonPath, value: unknown, kind: AssertionKind): AssertionOption => {
  const subject = pathName(path);
  const target = accessorFor(path);
  const type = jsonTypeOf(value);
  switch (kind) {
    case 'equals': {
      const shown = valueLabel(value, 40);
      const name = `${subject} equals ${shown}`;
      let check: string;
      if (value === null) check = 'to.be.null';
      else if (type === 'array' || type === 'object') check = `to.eql(${literal(value)})`;
      else check = `to.equal(${literal(value)})`;
      return { kind, label: `Equals ${valueLabel(value, 28)}`, name, code: testLine(name, `pm.expect(${target}).${check}`) };
    }
    case 'exists': {
      const name = `${subject} exists`;
      if (!path.length) return { kind, label: 'Exists', name, code: testLine(name, `pm.expect(${target}).to.exist`) };
      // Check the key on its parent, so a key whose value is null still counts as present.
      const parent = accessorFor(path.slice(0, -1));
      const key = String(path[path.length - 1]);
      return { kind, label: 'Exists', name, code: testLine(name, `pm.expect(${parent}).to.have.property(${jsString(key)})`) };
    }
    case 'type': {
      const article = type === 'array' || type === 'object' ? 'an' : 'a';
      const label = type === 'null' ? 'Is null' : `Is ${article} ${type}`;
      const name = `${subject} ${label.toLowerCase()}`;
      return { kind, label, name, code: testLine(name, `pm.expect(${target}).to.be.${article}(${jsString(type)})`) };
    }
    case 'length': {
      const n = Array.isArray(value) ? value.length : typeof value === 'string' ? value.length : 0;
      const name = `${subject} has length ${n}`;
      return { kind, label: `Has length ${n.toLocaleString('en-US')}`, name, code: testLine(name, `pm.expect(${target}).to.have.lengthOf(${n})`) };
    }
  }
};

/** The tests worth offering for a value, in menu order. */
export const assertionOptions = (path: JsonPath, value: unknown): AssertionOption[] => {
  const kinds: AssertionKind[] = [];
  if (canAssertEquals(value)) kinds.push('equals');
  kinds.push('exists');
  // "Is null" would repeat "Equals null".
  if (value !== null && value !== undefined) kinds.push('type');
  if (Array.isArray(value)) kinds.push('length');
  return kinds.map((k) => buildAssertion(path, value, k));
};

/** Append a line to a script, keeping one newline between. */
export const appendToScript = (script: string | undefined, line: string): string => {
  const current = (script ?? '').replace(/\s+$/, '');
  return current ? `${current}\n${line}` : line;
};

/** What a variable stores: strings as-is, everything else as JSON. */
export const variableValue = (value: unknown): string => (typeof value === 'string' ? value : value === undefined ? '' : JSON.stringify(value));

/** A `{{name}}`-friendly name suggested from the path: the key, or `items_0` for an array item. */
export const suggestVariableName = (path: JsonPath): string => {
  const clean = (s: string) => s.trim().replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '');
  const last = path[path.length - 1];
  if (last === undefined) return 'body';
  if (typeof last === 'string') return clean(last) || 'value';
  // Array item: use the nearest key above it.
  for (let i = path.length - 2; i >= 0; i--) {
    const p = path[i];
    if (typeof p === 'string' && clean(p)) return `${clean(p)}_${last}`;
  }
  return `item_${last}`;
};

/** Variable names can't contain braces or line breaks (they end `{{name}}`). */
export const isValidVariableName = (name: string): boolean => name.trim().length > 0 && !/[{}\r\n]/.test(name);

/** Set `name` (case-insensitively, as `{{name}}` resolves) or add it before any trailing blank rows. */
export const upsertVariable = (list: KeyValueItem[], name: string, value: string, newId: number = Date.now()): KeyValueItem[] => {
  const key = name.trim();
  const lower = key.toLowerCase();
  const index = list.findIndex((v) => v.key.trim().toLowerCase() === lower);
  if (index >= 0) return list.map((v, i) => (i === index ? { ...v, value, enabled: true } : v));
  let insertAt = list.length;
  while (insertAt > 0 && !list[insertAt - 1].key.trim() && !list[insertAt - 1].value) insertAt--;
  const item: KeyValueItem = { id: newId, key, value, enabled: true };
  return [...list.slice(0, insertAt), item, ...list.slice(insertAt)];
};
