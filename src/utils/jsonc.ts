/**
 * JSON with comments (JSONC) for request bodies.
 *
 * You can write `// line` and `/* block *\/` comments anywhere a JSON body is
 * edited. They are removed before sending, along with the trailing comma that
 * commenting out the last property leaves behind:
 *
 *   {
 *     "name": "Ada",
 *     "role": "admin",      <- this comma would be invalid JSON...
 *     // "team": "core"
 *   }                       <- ...so it is dropped too
 *
 * Strings are respected (`"https://x.dev"` is not a comment) and so are
 * unquoted `{{variables}}`.
 */

export interface JsoncScan {
  /** Same length as the input: comments and trailing commas replaced by spaces (newlines kept). */
  masked: string;
  hasComments: boolean;
  hasTrailingCommas: boolean;
}

/** One pass over the text. Positions are preserved so JSON.parse errors point at the right line. */
export const scanJsonc = (text: string): JsoncScan => {
  const out = text.split('');
  let hasComments = false;
  let hasTrailingCommas = false;
  const blank = (from: number, to: number) => {
    for (let k = from; k < to; k++) if (out[k] !== '\n' && out[k] !== '\r') out[k] = ' ';
  };
  const commas: number[] = [];
  let i = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '"') {
      // String: skip to the closing quote (a newline ends a broken string, so one typo doesn't swallow the rest).
      i++;
      while (i < n && text[i] !== '"' && text[i] !== '\n') i += text[i] === '\\' ? 2 : 1;
      i++;
      continue;
    }
    if (c === '{' && text[i + 1] === '{') {
      const end = text.indexOf('}}', i + 2);
      if (end !== -1 && !text.slice(i + 2, end).includes('\n')) {
        i = end + 2;
        continue;
      }
    }
    if (c === '/' && text[i + 1] === '/') {
      const end = text.indexOf('\n', i);
      const stop = end === -1 ? n : end;
      blank(i, stop);
      hasComments = true;
      i = stop;
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end === -1 ? n : end + 2;
      blank(i, stop);
      hasComments = true;
      i = stop;
      continue;
    }
    if (c === ',') commas.push(i);
    i++;
  }
  // A comma whose next real character closes an object/array is a trailing comma.
  for (const at of commas) {
    let k = at + 1;
    while (k < n && /\s/.test(out[k])) k++;
    if (out[k] === '}' || out[k] === ']') {
      out[at] = ' ';
      hasTrailingCommas = true;
    }
  }
  return { masked: out.join(''), hasComments, hasTrailingCommas };
};

/** Comments and trailing commas blanked out, same length as the input (for validation). */
export const maskJsonc = (text: string) => scanJsonc(text).masked;

export const hasJsonComments = (text: string | undefined) => !!text && scanJsonc(text).hasComments;

/**
 * The JSON to send: comments and trailing commas removed, lines that only held a
 * comment dropped, and whitespace left at line ends trimmed. Text without
 * comments or trailing commas is returned unchanged.
 */
export const jsoncToJson = (text: string | undefined): string => {
  if (!text) return text ?? '';
  const { masked, hasComments, hasTrailingCommas } = scanJsonc(text);
  if (!hasComments && !hasTrailingCommas) return text;
  const before = text.split('\n');
  return masked
    .split('\n')
    .flatMap((line, i) => {
      if (line === before[i]) return [line];
      const trimmed = line.replace(/\s+$/, '');
      // The line was only a comment (or only a trailing comma): drop it entirely.
      return trimmed.trim() || !before[i].trim() ? [trimmed] : [];
    })
    .join('\n')
    .trim();
};

/** How many lines are commented out (for the "not sent" hint). */
export const commentedLineCount = (text: string | undefined): number => {
  if (!text) return 0;
  const { masked, hasComments } = scanJsonc(text);
  if (!hasComments) return 0;
  const after = masked.split('\n');
  return text.split('\n').filter((line, i) => line.trim() && !after[i].trim()).length;
};

/* ------------------------------------------------------------------ */
/* Beautify, keeping comments                                          */
/* ------------------------------------------------------------------ */

type Tok =
  | { t: 'punct'; v: string }
  | { t: 'atom'; v: string }
  | { t: 'comment'; v: string; line: boolean; ownLine: boolean; blankBefore: boolean };

const tokenize = (text: string): Tok[] => {
  const toks: Tok[] = [];
  let i = 0;
  let newlines = 0;
  const n = text.length;
  while (i < n) {
    const c = text[i];
    if (c === '\n') {
      newlines++;
      i++;
      continue;
    }
    if (/\s/.test(c)) {
      i++;
      continue;
    }
    const start = i;
    if (c === '/' && (text[i + 1] === '/' || text[i + 1] === '*')) {
      const line = text[i + 1] === '/';
      const end = line ? text.indexOf('\n', i) : text.indexOf('*/', i + 2);
      i = end === -1 ? n : line ? end : end + 2;
      toks.push({ t: 'comment', v: text.slice(start, i).replace(/\s+$/, ''), line, ownLine: newlines > 0 || toks.length === 0, blankBefore: newlines > 1 });
    } else if (c === '{' && text[i + 1] === '{' && text.indexOf('}}', i) !== -1 && !text.slice(i, text.indexOf('}}', i)).includes('\n')) {
      // Unquoted {{variable}}: a value, not an object.
      i = text.indexOf('}}', i) + 2;
      toks.push({ t: 'atom', v: text.slice(start, i) });
    } else if ('{}[]:,'.includes(c)) {
      toks.push({ t: 'punct', v: c });
      i++;
    } else if (c === '"') {
      i++;
      while (i < n && text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
      i++;
      toks.push({ t: 'atom', v: text.slice(start, i) });
    } else {
      // Number or literal: up to the next delimiter.
      while (i < n && !/[\s{}[\]:,/"]/.test(text[i])) i++;
      toks.push({ t: 'atom', v: text.slice(start, i) });
    }
    newlines = 0;
  }
  return toks;
};

/**
 * Pretty-print JSONC: re-indents, keeps every comment where it was (own line or
 * end of line), keeps `{{variables}}` and drops trailing commas.
 * Throws when the text isn't valid JSON once comments are removed.
 */
export const formatJsonc = (text: string, indent = 2): string => {
  JSON.parse(maskJsonc(text).replace(/\{\{[^{}\n]*\}\}/g, (v) => '0'.padEnd(v.length)));

  const toks = tokenize(text).filter((tok, k, all) => {
    if (tok.t !== 'punct' || tok.v !== ',') return true;
    // Keep a comma that only comments follow (a commented-out property): uncommenting it
    // later then gives valid JSON. It's dropped at send time anyway.
    if (all[k + 1]?.t === 'comment') return true;
    const next = all[k + 1];
    return !(next?.t === 'punct' && (next.v === '}' || next.v === ']'));
  });
  const pad = ' '.repeat(indent);
  let out = '';
  let depth = 0;
  let pending = false; // a line break is due before the next token
  const newline = (blank = false) => {
    if (!out) return;
    out = out.replace(/[ \t]+$/, '') + (blank ? '\n\n' : '\n') + pad.repeat(depth);
  };
  for (let k = 0; k < toks.length; k++) {
    const tok = toks[k];
    if (tok.t === 'comment') {
      if (!tok.ownLine && out) out += ` ${tok.v}`;
      else {
        newline(tok.blankBefore);
        out += tok.v;
      }
      if (tok.line) pending = true;
      continue;
    }
    if (tok.t === 'punct' && (tok.v === '}' || tok.v === ']')) {
      depth--;
      newline();
      out += tok.v;
      pending = false;
      continue;
    }
    if (pending) {
      newline();
      pending = false;
    }
    if (tok.t === 'punct' && (tok.v === '{' || tok.v === '[')) {
      const next = toks[k + 1];
      if (next?.t === 'punct' && (next.v === '}' || next.v === ']')) {
        out += tok.v + next.v;
        k++;
        continue;
      }
      out += tok.v;
      depth++;
      pending = true;
    } else if (tok.t === 'punct' && tok.v === ',') {
      out += ',';
      pending = true;
    } else if (tok.t === 'punct' && tok.v === ':') {
      out += ': ';
    } else {
      out += tok.v;
    }
  }
  return out.replace(/[ \t]+$/gm, '');
};

/* ------------------------------------------------------------------ */
/* Toggle line comments (Ctrl+/)                                       */
/* ------------------------------------------------------------------ */

export interface ToggleResult {
  /** Replace text[from, to) with `text`. */
  from: number;
  to: number;
  text: string;
  selectionStart: number;
  selectionEnd: number;
}

/**
 * Comment or uncomment the lines a selection touches, like VS Code: if every
 * non-blank line is already commented, uncomment them; otherwise add `prefix `
 * at the shallowest indentation so the block stays aligned.
 */
export const toggleLineComments = (value: string, selStart: number, selEnd: number, prefix = '//'): ToggleResult => {
  const from = value.lastIndexOf('\n', selStart - 1) + 1;
  // A selection ending at the very start of a line doesn't include that line.
  const endAt = selEnd > selStart && value[selEnd - 1] === '\n' ? selEnd - 1 : selEnd;
  const nl = value.indexOf('\n', endAt);
  const to = nl === -1 ? value.length : nl;
  const lines = value.slice(from, to).split('\n');
  const filled = lines.filter((l) => l.trim());
  const esc = prefix.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&');
  const commented = new RegExp(`^(\\s*)${esc} ?`);
  const uncomment = filled.length > 0 && filled.every((l) => commented.test(l));
  const minIndent = Math.min(...filled.map((l) => l.match(/^\s*/)![0].length), Infinity);

  const deltas: number[] = [];
  const next = lines.map((l) => {
    if (!l.trim()) {
      deltas.push(0);
      return l;
    }
    if (uncomment) {
      const out = l.replace(commented, '$1');
      deltas.push(out.length - l.length);
      return out;
    }
    const at = Number.isFinite(minIndent) ? minIndent : 0;
    deltas.push(prefix.length + 1);
    return `${l.slice(0, at)}${prefix} ${l.slice(at)}`;
  });
  const text = next.join('\n');

  if (selStart === selEnd) {
    // Keep the caret on the same character of its line.
    const caretLine = value.slice(from, selStart).split('\n').length - 1;
    const col = selStart - (value.lastIndexOf('\n', selStart - 1) + 1);
    const lineStartInNew = from + next.slice(0, caretLine).reduce((s, l) => s + l.length + 1, 0);
    const caret = lineStartInNew + Math.max(0, Math.min(next[caretLine].length, col + deltas[caretLine]));
    return { from, to, text, selectionStart: caret, selectionEnd: caret };
  }
  return { from, to, text, selectionStart: from, selectionEnd: from + text.length };
};
