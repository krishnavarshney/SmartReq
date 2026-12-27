/**
 * Write a string that matches a simple `pattern`. Handles what specs use in practice
 * (literals, classes, groups, alternation, quantifiers) and gives up on the rest.
 * Callers must check the result against the real pattern.
 */

class Unsupported extends Error {}

const MAX_OUTPUT = 5000;
const PRINTABLE = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i));
const SETS: Record<string, string> = { d: '0', w: 'a', s: ' ', D: 'a', W: '-', S: 'a' };
const TEST: Record<string, RegExp> = { d: /\d/, w: /\w/, s: /\s/, D: /\D/, W: /\W/, S: /\S/ };

/** @param extra How many more times than its minimum each open-ended part repeats. */
export const stringFromPattern = (pattern: string, extra = 0): string | null => {
  let pos = 0;
  const fail = (): never => {
    throw new Unsupported();
  };

  const escaped = (): string => {
    const ch = pattern[pos++];
    if (ch === undefined) return fail();
    if (SETS[ch]) return SETS[ch];
    if (ch === 'b' || ch === 'B' || ch === 'k' || /[1-9]/.test(ch)) return fail();
    if (ch === 'p' && pattern[pos] === '{') {
      const end = pattern.indexOf('}', pos);
      const name = pattern.slice(pos + 1, end);
      pos = end + 1;
      return /^N|Number/.test(name) ? '1' : /^Lu/.test(name) ? 'A' : /^L/.test(name) ? 'a' : fail();
    }
    if (ch === 'u' || ch === 'x') {
      const hex = pattern.slice(pos).match(ch === 'u' ? /^[0-9a-f]{4}/i : /^[0-9a-f]{2}/i)?.[0] ?? fail();
      pos += hex.length;
      return String.fromCharCode(parseInt(hex, 16));
    }
    return { n: '\n', t: '\t', r: '\r', f: '\f', v: '\v', '0': '\0' }[ch] ?? ch;
  };

  const charClass = (): string => {
    const negated = pattern[pos] === '^';
    if (negated) pos++;
    const tests: ((c: string) => boolean)[] = [];
    const singles: string[] = [];
    const one = (): string | RegExp => {
      if (pattern[pos] !== '\\') return pattern[pos++];
      const next = pattern[pos + 1];
      if (TEST[next]) {
        pos += 2;
        return TEST[next];
      }
      pos++;
      return escaped();
    };
    while (pattern[pos] !== ']') {
      if (pos >= pattern.length) return fail();
      const from = one();
      if (typeof from !== 'string') {
        tests.push((c) => from.test(c));
        continue;
      }
      if (pattern[pos] === '-' && pattern[pos + 1] !== ']') {
        pos++;
        const to = one();
        if (typeof to !== 'string') return fail();
        singles.push(from);
        tests.push((c) => c >= from && c <= to);
      } else {
        singles.push(from);
        tests.push((c) => c === from);
      }
    }
    pos++;
    const hit = (c: string) => tests.some((t) => t(c));
    // Letters and digits read better than punctuation when both are allowed.
    const ordered = ['a', 'A', '0', '1', ...PRINTABLE.slice(1), ' '];
    const found = negated ? ordered.find((c) => !hit(c)) : ordered.find(hit) ?? singles[0];
    return found ?? fail();
  };

  const repeats = (): number => {
    const rest = pattern.slice(pos);
    const m = /^(\*|\+|\?|\{(\d+)(,(\d*))?\})\??/.exec(rest);
    if (!m) return 1;
    pos += m[0].length;
    if (m[1] === '*') return extra;
    if (m[1] === '+') return 1 + extra;
    if (m[1] === '?') return Math.min(1, extra);
    const min = Number(m[2]);
    return m[3] === undefined ? min : Math.min(min + extra, m[4] ? Number(m[4]) : Infinity);
  };

  const alternatives = (): string => {
    let first: string | undefined;
    for (;;) {
      const s = sequence();
      first ??= s;
      if (pattern[pos] !== '|') return first;
      pos++;
    }
  };

  const sequence = (): string => {
    let out = '';
    while (pos < pattern.length && pattern[pos] !== '|' && pattern[pos] !== ')') {
      const ch = pattern[pos++];
      let atom: string;
      if (ch === '^' || ch === '$') continue;
      if (ch === '\\') atom = escaped();
      else if (ch === '[') atom = charClass();
      else if (ch === '.') atom = 'a';
      else if (ch === '(') {
        const prefix = /^\?(:|<[A-Za-z_]\w*>)/.exec(pattern.slice(pos));
        if (prefix) pos += prefix[0].length;
        else if (pattern[pos] === '?') return fail();
        atom = alternatives();
        if (pattern[pos++] !== ')') return fail();
      } else atom = ch;
      const n = repeats();
      if (atom.length * n + out.length > MAX_OUTPUT) return fail();
      out += atom.repeat(n);
    }
    return out;
  };

  try {
    const out = alternatives();
    return pos === pattern.length ? out : null;
  } catch (e) {
    if (e instanceof Unsupported) return null;
    throw e;
  }
};
