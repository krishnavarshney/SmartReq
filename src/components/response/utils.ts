/**
 * Pure helpers for the response viewer: content detection, line building for
 * the code view, markup tokenizing and timing layout.
 */

export type BodyKind = 'json' | 'html' | 'xml' | 'csv' | 'image' | 'text' | 'empty';

export interface CodeToken {
  text: string;
  cls?: string;
}

export interface CodeLine {
  tokens: CodeToken[];
  /** Indent level; rendered as padding so wrapped text keeps its indent. */
  depth: number;
  /** For foldable openers: index of the matching closing line. */
  foldEnd?: number;
  /** Summary shown when folded, e.g. "3 keys". */
  foldLabel?: string;
  /** Tokens shown after the summary when folded, e.g. "}," */
  foldClose?: CodeToken[];
  /** JSON lines: path of the value on this line (closing brackets carry their container's path). */
  path?: (string | number)[];
}

export const getContentType = (headers: Record<string, string> | undefined): string => {
  if (!headers) return '';
  const key = Object.keys(headers).find((k) => k.toLowerCase() === 'content-type');
  return key ? String(headers[key]) : '';
};

/** Short, human label for a content type ("application/json; charset=utf-8" -> "JSON"). */
export const describeContentType = (contentType: string, kind: BodyKind): string => {
  const mime = contentType.split(';')[0].trim().toLowerCase();
  if (kind === 'image') return mime.replace('image/', '').toUpperCase() || 'Image';
  if (kind === 'json') return 'JSON';
  if (kind === 'html') return 'HTML';
  if (kind === 'xml') return 'XML';
  if (kind === 'csv') return 'CSV';
  if (kind === 'empty') return 'Empty';
  if (!mime) return 'Text';
  if (mime === 'text/plain') return 'Text';
  return mime;
};

const looksLikeJson = (s: string) => {
  const t = s.trimStart();
  return t.startsWith('{') || t.startsWith('[');
};

export interface DetectedBody {
  kind: BodyKind;
  /** Parsed JSON value when kind === 'json'. */
  json?: unknown;
  /** Body as text (raw). For JSON objects this is compact JSON. */
  text: string;
}

/** Decide how to render a response body. `body` is what api/realApiCall produced. */
export const detectBody = (body: unknown, contentType: string): DetectedBody => {
  const ct = contentType.toLowerCase();
  if (body === undefined || body === null || body === '') return { kind: 'empty', text: '' };

  if (typeof body === 'object') {
    let text = '';
    try {
      text = JSON.stringify(body);
    } catch {
      text = String(body);
    }
    return { kind: 'json', json: body, text };
  }

  const text = String(body);
  if (ct.startsWith('image/') && text.startsWith('data:image')) return { kind: 'image', text };
  if (ct.includes('json') || (!ct.includes('html') && !ct.includes('xml') && looksLikeJson(text))) {
    try {
      return { kind: 'json', json: JSON.parse(text), text };
    } catch {
      /* fall through to text */
    }
  }
  if (ct.includes('html')) return { kind: 'html', text };
  if (ct.includes('xml')) return { kind: 'xml', text };
  if (ct.includes('csv')) return { kind: 'csv', text };
  if (!ct && /^\s*<(!doctype html|html)[\s>]/i.test(text)) return { kind: 'html', text };
  return { kind: 'text', text };
};

export type JsonPath = (string | number)[];

export interface CodeDocument {
  readonly lineCount: number;
  readonly kind: 'json' | 'markup' | 'plain' | 'static';
  getLineText(index: number): string;
  /** Fast O(1) character-length estimate for wrapped-row height estimation without forcing string allocation. */
  estimateLineLength(index: number): number;
  getDepth(index: number): number;
  getFoldEnd(index: number): number | undefined;
  getFoldLabel(index: number): string | undefined;
  getFoldClose(index: number): CodeToken[] | undefined;
  getTokens(index: number): CodeToken[];
  getPath(index: number): JsonPath | undefined;
}

export interface BuildDocumentOptions {
  /** Maximum number of tokenized lines retained in the per-document cache. */
  tokenCacheLimit?: number;
  /** Optional instrumentation callback invoked whenever a line is freshly tokenized. */
  onTokenize?: (index: number) => void;
}

const DEFAULT_TOKEN_CACHE_LIMIT = 512;

const P = (text: string): CodeToken => ({ text, cls: 'token punctuation' });

const TOKEN_COLON = P(': ');
const TOKEN_COMMA = P(',');
const TOKEN_OBJ_OPEN = P('{');
const TOKEN_OBJ_CLOSE = P('}');
const TOKEN_ARR_OPEN = P('[');
const TOKEN_ARR_CLOSE = P(']');
const TOKEN_OBJ_EMPTY = P('{}');
const TOKEN_ARR_EMPTY = P('[]');

const FOLD_CLOSE_OBJ: CodeToken[] = [TOKEN_OBJ_CLOSE];
const FOLD_CLOSE_OBJ_COMMA: CodeToken[] = [TOKEN_OBJ_CLOSE, TOKEN_COMMA];
const FOLD_CLOSE_ARR: CodeToken[] = [TOKEN_ARR_CLOSE];
const FOLD_CLOSE_ARR_COMMA: CodeToken[] = [TOKEN_ARR_CLOSE, TOKEN_COMMA];

const primitiveToken = (v: unknown): CodeToken => {
  if (v === null) return { text: 'null', cls: 'token null' };
  switch (typeof v) {
    case 'string':
      return { text: JSON.stringify(v), cls: 'token string' };
    case 'number':
      return { text: String(v), cls: 'token number' };
    case 'boolean':
      return { text: String(v), cls: 'token boolean' };
    default:
      return { text: String(v), cls: 'token null' };
  }
};

const plural = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

const setBoundedCache = (cache: Map<number, CodeToken[]>, key: number, value: CodeToken[], limit: number) => {
  if (limit <= 0) return;
  if (cache.has(key)) cache.delete(key);
  cache.set(key, value);
  while (cache.size > limit) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
};

const RE_JSON_NUMBER = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?$/;

const findJsonStringEnd = (line: string, start: number): number => {
  for (let i = start + 1; i < line.length; i++) {
    const ch = line.charCodeAt(i);
    if (ch === 92) {
      i++;
    } else if (ch === 34) {
      return i;
    }
  }
  return line.length - 1;
};

/** Lazily tokenize a single pretty-printed JSON line (without leading indentation). */
export const tokenizeJsonLine = (line: string): CodeToken[] => {
  if (!line) return [];
  const tokens: CodeToken[] = [];
  let pos = 0;

  if (line.charCodeAt(0) === 34) {
    const end = findJsonStringEnd(line, 0);
    if (line.charCodeAt(end + 1) === 58 && line.charCodeAt(end + 2) === 32) {
      tokens.push({ text: line.slice(0, end + 1), cls: 'token key' }, TOKEN_COLON);
      pos = end + 3;
    } else {
      tokens.push({ text: line.slice(0, end + 1), cls: 'token string' });
      if (line.charCodeAt(end + 1) === 44) tokens.push(TOKEN_COMMA);
      return tokens;
    }
  }

  if (line.charCodeAt(pos) === 34) {
    const end = findJsonStringEnd(line, pos);
    tokens.push({ text: line.slice(pos, end + 1), cls: 'token string' });
    if (line.charCodeAt(end + 1) === 44) tokens.push(TOKEN_COMMA);
    return tokens;
  }

  const hasComma = line.charCodeAt(line.length - 1) === 44;
  const val = hasComma ? line.slice(pos, line.length - 1) : pos === 0 ? line : line.slice(pos);

  if (val === '{') tokens.push(TOKEN_OBJ_OPEN);
  else if (val === '[') tokens.push(TOKEN_ARR_OPEN);
  else if (val === '}') tokens.push(TOKEN_OBJ_CLOSE);
  else if (val === ']') tokens.push(TOKEN_ARR_CLOSE);
  else if (val === '{}') tokens.push(TOKEN_OBJ_EMPTY);
  else if (val === '[]') tokens.push(TOKEN_ARR_EMPTY);
  else if (val === 'true' || val === 'false') tokens.push({ text: val, cls: 'token boolean' });
  else if (val === 'null') tokens.push({ text: 'null', cls: 'token null' });
  else if (val === 'NaN' || val === 'Infinity' || val === '-Infinity' || RE_JSON_NUMBER.test(val)) {
    tokens.push({ text: val, cls: 'token number' });
  } else {
    tokens.push({ text: val, cls: 'token null' });
  }

  if (hasComma) tokens.push(TOKEN_COMMA);
  return tokens;
};

const RE_NEEDS_ESCAPE = /["\\\x00-\x1f]/;
const quoteJsonString = (s: string): string => (RE_NEEDS_ESCAPE.test(s) ? JSON.stringify(s) : `"${s}"`);

const formatPrimitive = (v: unknown): string => {
  if (v === null) return 'null';
  if (typeof v === 'string') return quoteJsonString(v);
  return String(v);
};

// Bit flags packed into `meta[i] = (depth << 5) | flags`:
const FLAG_COMMA = 1;
const FLAG_CLOSE = 2;
const FLAG_HAS_KEY = 4;
const FLAG_IS_ARR = 8;
const FLAG_IS_EMPTY = 16;

/**
 * Build a lightweight indexed JSON document without eagerly allocating
 * CodeToken arrays, raw line strings, fold labels, or cloned JsonPath arrays.
 */
export const buildJsonDocument = (value: unknown, options: BuildDocumentOptions = {}): CodeDocument => {
  let cap = 256;
  let len = 0;
  let meta = new Int32Array(cap);
  let parentLines = new Int32Array(cap);
  let foldEnds = new Int32Array(cap);
  const pathKeys: (string | number | undefined)[] = [];

  const grow = () => {
    const nextCap = cap * 2;
    const nextMeta = new Int32Array(nextCap);
    nextMeta.set(meta);
    meta = nextMeta;
    const nextParent = new Int32Array(nextCap);
    nextParent.set(parentLines);
    parentLines = nextParent;
    const nextFold = new Int32Array(nextCap);
    nextFold.set(foldEnds);
    foldEnds = nextFold;
    cap = nextCap;
  };

  const walk = (v: unknown, depth: number, parentLine: number, key: string | number | undefined, hasKey: boolean): number => {
    if (len >= cap) grow();
    const base = (depth << 5) | (hasKey ? FLAG_HAS_KEY : 0);
    if (v !== null && typeof v === 'object') {
      if (Array.isArray(v)) {
        const alen = v.length;
        const openIdx = len++;
        parentLines[openIdx] = parentLine;
        foldEnds[openIdx] = -1;
        pathKeys.push(key);
        if (alen === 0) {
          meta[openIdx] = base | FLAG_IS_ARR | FLAG_IS_EMPTY;
          return openIdx;
        }
        meta[openIdx] = base | FLAG_IS_ARR;
        const cd = depth + 1;
        const cdShift = cd << 5;
        const last = alen - 1;
        for (let i = 0; i < alen; i++) {
          const item = v[i];
          if (item !== null && typeof item === 'object') {
            const endIdx = walk(item, cd, openIdx, i, false);
            if (i < last) meta[endIdx] |= FLAG_COMMA;
          } else {
            if (len >= cap) grow();
            const idx = len++;
            meta[idx] = cdShift | (i < last ? FLAG_COMMA : 0);
            parentLines[idx] = openIdx;
            foldEnds[idx] = -1;
            pathKeys.push(i);
          }
        }
        if (len >= cap) grow();
        const closeIdx = len++;
        meta[closeIdx] = (depth << 5) | FLAG_CLOSE | FLAG_IS_ARR;
        parentLines[closeIdx] = parentLine;
        foldEnds[closeIdx] = -1;
        pathKeys.push(key);
        foldEnds[openIdx] = closeIdx;
        return closeIdx;
      } else {
        const openIdx = len++;
        meta[openIdx] = base;
        parentLines[openIdx] = parentLine;
        foldEnds[openIdx] = -1;
        pathKeys.push(key);
        const cd = depth + 1;
        const cdKeyShift = (cd << 5) | FLAG_HAS_KEY;
        let prevEnd = -1;
        const obj = v as Record<string, unknown>;
        for (const k in obj) {
          if (!Object.prototype.hasOwnProperty.call(obj, k)) continue;
          if (prevEnd !== -1) meta[prevEnd] |= FLAG_COMMA;
          const child = obj[k];
          if (child !== null && typeof child === 'object') {
            prevEnd = walk(child, cd, openIdx, k, true);
          } else {
            if (len >= cap) grow();
            prevEnd = len++;
            meta[prevEnd] = cdKeyShift;
            parentLines[prevEnd] = openIdx;
            foldEnds[prevEnd] = -1;
            pathKeys.push(k);
          }
        }
        if (prevEnd === -1) {
          meta[openIdx] |= FLAG_IS_EMPTY;
          return openIdx;
        }
        if (len >= cap) grow();
        const closeIdx = len++;
        meta[closeIdx] = (depth << 5) | FLAG_CLOSE;
        parentLines[closeIdx] = parentLine;
        foldEnds[closeIdx] = -1;
        pathKeys.push(key);
        foldEnds[openIdx] = closeIdx;
        return closeIdx;
      }
    }

    const idx = len++;
    meta[idx] = base;
    parentLines[idx] = parentLine;
    foldEnds[idx] = -1;
    pathKeys.push(key);
    return idx;
  };

  walk(value, 0, -1, undefined, false);

  const cache = new Map<number, CodeToken[]>();
  const cacheLimit = options.tokenCacheLimit ?? DEFAULT_TOKEN_CACHE_LIMIT;
  const onTokenize = options.onTokenize;

  // Lazily populated raw line strings (created on first search / line-text access).
  let rawLines: (string | undefined)[] | null = null;
  // Single-slot parent container cache so sequential scans resolve child values in O(1).
  let cachedParentLine = -2;
  let cachedParentObj: unknown = undefined;

  const resolveContainer = (containerLine: number): unknown => {
    if (containerLine < 0) return value;
    if (containerLine === cachedParentLine) return cachedParentObj;
    const keys: (string | number)[] = [];
    let cur = containerLine;
    while (cur >= 0) {
      const k = pathKeys[cur];
      if (k !== undefined) keys.push(k);
      cur = parentLines[cur];
    }
    let obj: any = value;
    for (let i = keys.length - 1; i >= 0; i--) {
      if (obj === null || typeof obj !== 'object') return undefined;
      obj = obj[keys[i]];
    }
    cachedParentLine = containerLine;
    cachedParentObj = obj;
    return obj;
  };

  const resolveValue = (index: number): unknown => {
    const pLine = parentLines[index];
    if (pLine < 0) return value;
    const parent = resolveContainer(pLine) as Record<string | number, unknown> | undefined;
    const k = pathKeys[index];
    return parent !== undefined && k !== undefined ? parent[k] : undefined;
  };

  const formatLine = (index: number): string => {
    const m = meta[index];
    const hasComma = (m & FLAG_COMMA) !== 0;
    const tail = hasComma ? ',' : '';
    if ((m & FLAG_CLOSE) !== 0) {
      return ((m & FLAG_IS_ARR) !== 0 ? ']' : '}') + tail;
    }
    const prefix = (m & FLAG_HAS_KEY) !== 0 ? `${quoteJsonString(String(pathKeys[index]))}: ` : '';
    if ((m & FLAG_IS_EMPTY) !== 0) {
      return prefix + ((m & FLAG_IS_ARR) !== 0 ? '[]' : '{}') + tail;
    }
    if (foldEnds[index] >= 0) {
      return prefix + ((m & FLAG_IS_ARR) !== 0 ? '[' : '{');
    }
    return prefix + formatPrimitive(resolveValue(index)) + tail;
  };

  const buildTokensForLine = (index: number): CodeToken[] => {
    const m = meta[index];
    const hasComma = (m & FLAG_COMMA) !== 0;
    if ((m & FLAG_CLOSE) !== 0) {
      const closeTok = (m & FLAG_IS_ARR) !== 0 ? TOKEN_ARR_CLOSE : TOKEN_OBJ_CLOSE;
      return hasComma ? [closeTok, TOKEN_COMMA] : [closeTok];
    }
    const tokens: CodeToken[] = [];
    if ((m & FLAG_HAS_KEY) !== 0) {
      tokens.push({ text: quoteJsonString(String(pathKeys[index])), cls: 'token key' }, TOKEN_COLON);
    }
    if ((m & FLAG_IS_EMPTY) !== 0) {
      tokens.push((m & FLAG_IS_ARR) !== 0 ? TOKEN_ARR_EMPTY : TOKEN_OBJ_EMPTY);
    } else if (foldEnds[index] >= 0) {
      tokens.push((m & FLAG_IS_ARR) !== 0 ? TOKEN_ARR_OPEN : TOKEN_OBJ_OPEN);
    } else {
      tokens.push(primitiveToken(resolveValue(index)));
    }
    if (hasComma) tokens.push(TOKEN_COMMA);
    return tokens;
  };

  return {
    lineCount: len,
    kind: 'json',
    getLineText(index: number): string {
      if (index < 0 || index >= len) return '';
      if (!rawLines) rawLines = new Array<string | undefined>(len);
      let s = rawLines[index];
      if (s === undefined) {
        s = formatLine(index);
        rawLines[index] = s;
      }
      return s;
    },
    estimateLineLength(index: number): number {
      if (index < 0 || index >= len) return 0;
      const cached = rawLines?.[index];
      if (cached !== undefined) return cached.length;
      const m = meta[index];
      const commaLen = (m & FLAG_COMMA) !== 0 ? 1 : 0;
      if ((m & FLAG_CLOSE) !== 0) return 1 + commaLen;
      const key = pathKeys[index];
      const keyLen = (m & FLAG_HAS_KEY) !== 0 && typeof key === 'string' ? key.length + 4 : 0;
      if ((m & FLAG_IS_EMPTY) !== 0) return keyLen + 2 + commaLen;
      if (foldEnds[index] >= 0) return keyLen + 1;
      return keyLen + 20 + commaLen;
    },
    getDepth(index: number): number {
      return index >= 0 && index < len ? meta[index] >>> 5 : 0;
    },
    getFoldEnd(index: number): number | undefined {
      if (index < 0 || index >= len) return undefined;
      const end = foldEnds[index];
      return end >= 0 ? end : undefined;
    },
    getFoldLabel(index: number): string | undefined {
      if (index < 0 || index >= len || foldEnds[index] < 0) return undefined;
      const container = resolveContainer(index);
      const isArr = (meta[index] & FLAG_IS_ARR) !== 0;
      const count = isArr
        ? Array.isArray(container)
          ? container.length
          : 0
        : container && typeof container === 'object'
          ? Object.keys(container).length
          : 0;
      return plural(count, isArr ? 'item' : 'key');
    },
    getFoldClose(index: number): CodeToken[] | undefined {
      if (index < 0 || index >= len) return undefined;
      const end = foldEnds[index];
      if (end < 0) return undefined;
      const m = meta[end];
      const isArr = (m & FLAG_IS_ARR) !== 0;
      const hasComma = (m & FLAG_COMMA) !== 0;
      if (isArr) return hasComma ? FOLD_CLOSE_ARR_COMMA : FOLD_CLOSE_ARR;
      return hasComma ? FOLD_CLOSE_OBJ_COMMA : FOLD_CLOSE_OBJ;
    },
    getTokens(index: number): CodeToken[] {
      const cached = cache.get(index);
      if (cached) return cached;
      if (index < 0 || index >= len) return [];
      onTokenize?.(index);
      const tokens = buildTokensForLine(index);
      setBoundedCache(cache, index, tokens, cacheLimit);
      return tokens;
    },
    getPath(index: number): JsonPath | undefined {
      if (index < 0 || index >= len) return undefined;
      const path: JsonPath = [];
      let cur = index;
      while (cur >= 0) {
        const k = pathKeys[cur];
        if (k !== undefined) path.push(k);
        cur = parentLines[cur];
      }
      path.reverse();
      return path;
    },
  };
};

/** Pretty-print a JSON value into foldable, syntax-tokenized lines. */
export const buildJsonLines = (value: unknown): CodeLine[] => {
  const lines: CodeLine[] = [];
  const walk = (v: unknown, depth: number, prefix: CodeToken[], comma: boolean, path: (string | number)[]) => {
    const tail = comma ? [P(',')] : [];
    if (v !== null && typeof v === 'object') {
      const isArr = Array.isArray(v);
      const keys = isArr ? null : Object.keys(v as object);
      const count = isArr ? (v as unknown[]).length : keys!.length;
      const open = isArr ? '[' : '{';
      const close = isArr ? ']' : '}';
      if (count === 0) {
        lines.push({ tokens: [...prefix, P(open + close), ...tail], depth, path });
        return;
      }
      const opener: CodeLine = {
        tokens: [...prefix, P(open)],
        depth,
        foldLabel: isArr ? plural(count, 'item') : plural(count, 'key'),
        foldClose: [P(close), ...tail],
        path,
      };
      lines.push(opener);
      if (isArr) {
        const arr = v as unknown[];
        for (let i = 0; i < arr.length; i++) walk(arr[i], depth + 1, [], i < arr.length - 1, [...path, i]);
      } else {
        const obj = v as Record<string, unknown>;
        keys!.forEach((k, i) => {
          walk(obj[k], depth + 1, [{ text: JSON.stringify(k), cls: 'token key' }, P(': ')], i < keys!.length - 1, [...path, k]);
        });
      }
      lines.push({ tokens: [P(close), ...tail], depth, path });
      opener.foldEnd = lines.length - 1;
      return;
    }
    lines.push({ tokens: [...prefix, primitiveToken(v), ...tail], depth, path });
  };
  walk(value, 0, [], false, []);
  return lines;
};

export interface MarkupState {
  inTag: boolean;
  inComment: boolean;
}

const RE_TAG_OPEN = /<[/!?]?[\w:.-]+/y;
const RE_WS = /\s+/y;
const RE_TAG_END = /\/?>|\?>/y;
const RE_QUOTED = /"[^"]*"?|'[^']*'?/y;
const RE_ATTR = /[^\s=>/"']+/y;

const encodeMarkupState = (state: MarkupState): number => (state.inTag ? 1 : 0) | (state.inComment ? 2 : 0);

/** Advance markup state across a line without allocating any tokens. */
const advanceMarkupState = (line: string, state: MarkupState): void => {
  const len = line.length;
  let i = 0;
  while (i < len) {
    if (state.inComment) {
      const end = line.indexOf('-->', i);
      if (end === -1) return;
      i = end + 3;
      state.inComment = false;
      continue;
    }
    if (!state.inTag) {
      const lt = line.indexOf('<', i);
      if (lt === -1) return;
      if (line.startsWith('<!--', lt)) {
        state.inComment = true;
        i = lt;
        continue;
      }
      RE_TAG_OPEN.lastIndex = lt;
      const m = RE_TAG_OPEN.exec(line);
      if (m) {
        i = RE_TAG_OPEN.lastIndex;
        state.inTag = true;
        continue;
      }
      i = lt + 1;
      continue;
    }
    // inside a tag
    const ch = line.charCodeAt(i);
    if (ch <= 32) {
      RE_WS.lastIndex = i;
      if (RE_WS.test(line)) {
        i = RE_WS.lastIndex;
        continue;
      }
    }
    if (ch === 62 || ch === 47 || ch === 63) {
      RE_TAG_END.lastIndex = i;
      if (RE_TAG_END.test(line)) {
        i = RE_TAG_END.lastIndex;
        state.inTag = false;
        continue;
      }
    }
    if (ch === 34 || ch === 39) {
      RE_QUOTED.lastIndex = i;
      if (RE_QUOTED.test(line)) {
        i = RE_QUOTED.lastIndex;
        continue;
      }
    }
    if (ch === 61) {
      i += 1;
      continue;
    }
    RE_ATTR.lastIndex = i;
    if (RE_ATTR.test(line)) {
      i = RE_ATTR.lastIndex;
      continue;
    }
    i += 1;
  }
};

/** Minimal HTML/XML highlighter. Carries tag/comment state across lines using sticky regexes. */
export const tokenizeMarkupLine = (line: string, state: MarkupState): CodeToken[] => {
  const out: CodeToken[] = [];
  const len = line.length;
  let i = 0;
  const push = (text: string, cls?: string) => {
    if (!text) return;
    const last = out[out.length - 1];
    if (last && last.cls === cls) last.text += text;
    else out.push({ text, cls });
  };
  while (i < len) {
    if (state.inComment) {
      const end = line.indexOf('-->', i);
      const next = end === -1 ? len : end + 3;
      push(line.slice(i, next), 'token comment');
      i = next;
      if (end !== -1) state.inComment = false;
      continue;
    }
    if (!state.inTag) {
      const lt = line.indexOf('<', i);
      if (lt === -1) {
        push(i === 0 ? line : line.slice(i));
        break;
      }
      if (lt > i) {
        push(line.slice(i, lt));
        i = lt;
        continue;
      }
      if (line.startsWith('<!--', i)) {
        state.inComment = true;
        continue;
      }
      RE_TAG_OPEN.lastIndex = i;
      if (RE_TAG_OPEN.test(line)) {
        const end = RE_TAG_OPEN.lastIndex;
        const second = line.charCodeAt(i + 1);
        const sigilLen = second === 47 || second === 33 || second === 63 ? 2 : 1; // '/', '!', '?'
        push(line.slice(i, i + sigilLen), 'token punctuation');
        push(line.slice(i + sigilLen, end), 'token keyword');
        i = end;
        state.inTag = true;
        continue;
      }
      push('<');
      i += 1;
      continue;
    }
    // inside a tag
    const ch = line.charCodeAt(i);
    if (ch <= 32) {
      RE_WS.lastIndex = i;
      if (RE_WS.test(line)) {
        const end = RE_WS.lastIndex;
        push(end === i + 1 && ch === 32 ? ' ' : line.slice(i, end));
        i = end;
        continue;
      }
    }
    if (ch === 62 || ch === 47 || ch === 63) {
      RE_TAG_END.lastIndex = i;
      if (RE_TAG_END.test(line)) {
        const end = RE_TAG_END.lastIndex;
        push(end === i + 1 ? '>' : line.slice(i, end), 'token punctuation');
        i = end;
        state.inTag = false;
        continue;
      }
    }
    if (ch === 34 || ch === 39) {
      RE_QUOTED.lastIndex = i;
      if (RE_QUOTED.test(line)) {
        const end = RE_QUOTED.lastIndex;
        push(line.slice(i, end), 'token string');
        i = end;
        continue;
      }
    }
    if (ch === 61) {
      push('=', 'token punctuation');
      i += 1;
      continue;
    }
    RE_ATTR.lastIndex = i;
    if (RE_ATTR.test(line)) {
      const end = RE_ATTR.lastIndex;
      push(line.slice(i, end), 'token key');
      i = end;
      continue;
    }
    push(line[i]);
    i += 1;
  }
  return out;
};

/**
 * Build a lightweight text or markup document that lazily tokenizes visible lines
 * and tracks per-line markup state on demand.
 */
export const buildTextDocument = (
  text: string,
  highlight: 'markup' | 'none' = 'none',
  options: BuildDocumentOptions = {}
): CodeDocument => {
  const raw = text.split(/\r?\n/);
  const cache = new Map<number, CodeToken[]>();
  const cacheLimit = options.tokenCacheLimit ?? DEFAULT_TOKEN_CACHE_LIMIT;
  const onTokenize = options.onTokenize;

  if (highlight === 'none') {
    return {
      lineCount: raw.length,
      kind: 'plain',
      getLineText(index: number): string {
        return raw[index] ?? '';
      },
      estimateLineLength(index: number): number {
        return raw[index]?.length ?? 0;
      },
      getDepth(): number {
        return 0;
      },
      getFoldEnd(): undefined {
        return undefined;
      },
      getFoldLabel(): undefined {
        return undefined;
      },
      getFoldClose(): undefined {
        return undefined;
      },
      getTokens(index: number): CodeToken[] {
        const cached = cache.get(index);
        if (cached) return cached;
        onTokenize?.(index);
        const line = raw[index] ?? '';
        const tokens: CodeToken[] = line ? [{ text: line }] : [];
        setBoundedCache(cache, index, tokens, cacheLimit);
        return tokens;
      },
      getPath(): undefined {
        return undefined;
      },
    };
  }

  // Compact per-line entry state flags (bit 0 = inTag, bit 1 = inComment), populated lazily up to scannedUntil.
  const states = new Uint8Array(raw.length);
  let scannedUntil = raw.length > 0 ? 1 : 0;

  const ensureState = (index: number) => {
    if (index < scannedUntil) return;
    const state: MarkupState = {
      inTag: (states[scannedUntil - 1] & 1) !== 0,
      inComment: (states[scannedUntil - 1] & 2) !== 0,
    };
    for (let k = scannedUntil - 1; k < index; k++) {
      advanceMarkupState(raw[k], state);
      states[k + 1] = encodeMarkupState(state);
    }
    scannedUntil = index + 1;
  };

  return {
    lineCount: raw.length,
    kind: 'markup',
    getLineText(index: number): string {
      return raw[index] ?? '';
    },
    estimateLineLength(index: number): number {
      return raw[index]?.length ?? 0;
    },
    getDepth(): number {
      return 0;
    },
    getFoldEnd(): undefined {
      return undefined;
    },
    getFoldLabel(): undefined {
      return undefined;
    },
    getFoldClose(): undefined {
      return undefined;
    },
    getTokens(index: number): CodeToken[] {
      const cached = cache.get(index);
      if (cached) return cached;
      if (index < 0 || index >= raw.length) return [];
      ensureState(index);
      const flags = states[index];
      const state: MarkupState = { inTag: (flags & 1) !== 0, inComment: (flags & 2) !== 0 };
      onTokenize?.(index);
      const tokens = tokenizeMarkupLine(raw[index], state);
      if (index + 1 === scannedUntil && index + 1 < raw.length) {
        states[index + 1] = encodeMarkupState(state);
        scannedUntil = index + 2;
      }
      setBoundedCache(cache, index, tokens, cacheLimit);
      return tokens;
    },
    getPath(): undefined {
      return undefined;
    },
  };
};

/** Wrap a pre-built CodeLine[] array in the CodeDocument interface for legacy callers. */
export const documentFromLines = (lines: CodeLine[]): CodeDocument => {
  const rawCache = new Array<string | undefined>(lines.length);
  return {
    lineCount: lines.length,
    kind: 'static',
    getLineText(index: number): string {
      let s = rawCache[index];
      if (s === undefined) {
        const line = lines[index];
        s = line ? lineText(line) : '';
        rawCache[index] = s;
      }
      return s;
    },
    estimateLineLength(index: number): number {
      const cached = rawCache[index];
      if (cached !== undefined) return cached.length;
      const line = lines[index];
      if (!line) return 0;
      let n = 0;
      for (const t of line.tokens) n += t.text.length;
      return n;
    },
    getDepth(index: number): number {
      return lines[index]?.depth ?? 0;
    },
    getFoldEnd(index: number): number | undefined {
      return lines[index]?.foldEnd;
    },
    getFoldLabel(index: number): string | undefined {
      return lines[index]?.foldLabel;
    },
    getFoldClose(index: number): CodeToken[] | undefined {
      return lines[index]?.foldClose;
    },
    getTokens(index: number): CodeToken[] {
      return lines[index]?.tokens ?? [];
    },
    getPath(index: number): JsonPath | undefined {
      return lines[index]?.path;
    },
  };
};

export const buildTextLines = (text: string, highlight: 'markup' | 'none' = 'none'): CodeLine[] => {
  const raw = text.split(/\r?\n/);
  if (highlight === 'none') return raw.map((l) => ({ tokens: l ? [{ text: l }] : [], depth: 0 }));
  const state: MarkupState = { inTag: false, inComment: false };
  return raw.map((l) => ({ tokens: tokenizeMarkupLine(l, state), depth: 0 }));
};

export const lineText = (line: CodeLine): string => {
  if (line.tokens.length === 1) return line.tokens[0].text;
  let s = '';
  for (const t of line.tokens) s += t.text;
  return s;
};

const MIME_EXT: Record<string, string> = {
  json: 'json',
  html: 'html',
  xml: 'xml',
  csv: 'csv',
  text: 'txt',
  empty: 'txt',
};

/** Suggest a download filename from the request URL and body kind. */
export const suggestFilename = (url: string | undefined, kind: BodyKind, contentType: string): string => {
  let base = 'response';
  try {
    const u = new URL(url || '');
    const seg = u.pathname.split('/').filter(Boolean).slice(-2).join('-');
    if (seg) base = seg.replace(/[^\w.-]+/g, '_').slice(0, 60);
  } catch {
    /* keep default */
  }
  base = base.replace(/\.[a-z0-9]{1,5}$/i, '');
  let ext = MIME_EXT[kind] ?? 'txt';
  if (kind === 'image') {
    const sub = contentType.split(';')[0].split('/')[1] || 'png';
    ext = sub.replace('svg+xml', 'svg').replace('jpeg', 'jpg');
  }
  return `${base}.${ext}`;
};

export const downloadBlob = (blob: Blob, filename: string) => {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
};

export const dataUrlToBlob = (dataUrl: string): Blob => {
  const [head, data] = dataUrl.split(',');
  const mime = /data:([^;]+)/.exec(head)?.[1] || 'application/octet-stream';
  if (head.includes(';base64')) {
    const bin = atob(data);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: mime });
  }
  return new Blob([decodeURIComponent(data)], { type: mime });
};

// ---------------------------------------------------------------------------
// Timing

export interface TimingPhase {
  name: string;
  start: number;
  duration: number;
  /** Background class for the bar. */
  color: string;
}

const PHASE_COLORS: Record<string, string> = {
  'DNS Lookup': 'bg-info',
  'TCP Handshake': 'bg-warning',
  'SSL Handshake': 'bg-[color:var(--token-keyword)]',
  'Waiting (TTFB)': 'bg-method-patch',
  'Content Download': 'bg-success',
  'Waiting for headers': 'bg-method-patch',
  'Downloading body': 'bg-success',
  Processing: 'bg-info',
};
const FALLBACK_COLORS = ['bg-info', 'bg-warning', 'bg-method-patch', 'bg-method-delete', 'bg-success', 'bg-muted-foreground'];

export const PHASE_HINTS: Record<string, string> = {
  'DNS Lookup': 'Resolving the host name to an IP address.',
  'TCP Handshake': 'Opening the TCP connection (includes TLS when present).',
  'SSL Handshake': 'Negotiating TLS. Overlaps the end of the TCP connection.',
  'Waiting (TTFB)': 'From sending the request until the first response byte.',
  'Content Download': 'Receiving the response body.',
  'Waiting for headers': 'From handing the request to the browser until the status and headers arrived: connecting, TLS, upload and server time.',
  'Downloading body': 'Reading the response body off the network.',
  Processing: 'Parsing JSON or decoding the image in SmartReq.',
};

/** True when the timing record holds at least one measured phase. */
export const hasTiming = (timing?: Record<string, number>): timing is Record<string, number> =>
  !!timing && Object.values(timing).some((v) => typeof v === 'number' && isFinite(v)) && Object.keys(timing).length > 0;

/**
 * Lay out the phases reported by realApiCall on one time axis. TLS is part of
 * the TCP connect interval (connectEnd - secureConnectionStart), so it is
 * drawn ending where TCP ends rather than after it.
 */
export const layoutPhases = (timing: Record<string, number>): TimingPhase[] => {
  const phases: TimingPhase[] = [];
  let cursor = 0;
  let tcpEnd = 0;
  Object.entries(timing).forEach(([name, raw], i) => {
    const duration = Math.max(0, Number(raw) || 0);
    const color = PHASE_COLORS[name] ?? FALLBACK_COLORS[i % FALLBACK_COLORS.length];
    if (name === 'SSL Handshake') {
      // Plain HTTP has no TLS phase; omit the row rather than show a fake zero.
      if (duration > 0) phases.push({ name, start: Math.max(0, tcpEnd - duration), duration, color });
      return;
    }
    phases.push({ name, start: cursor, duration, color });
    cursor += duration;
    if (name === 'TCP Handshake') tcpEnd = cursor;
  });
  return phases;
};

// ---------------------------------------------------------------------------
// Status

const STATUS_TEXT: Record<number, string> = {
  100: 'Continue', 101: 'Switching Protocols', 200: 'OK', 201: 'Created', 202: 'Accepted', 203: 'Non-Authoritative Information',
  204: 'No Content', 205: 'Reset Content', 206: 'Partial Content', 301: 'Moved Permanently', 302: 'Found', 303: 'See Other',
  304: 'Not Modified', 307: 'Temporary Redirect', 308: 'Permanent Redirect', 400: 'Bad Request', 401: 'Unauthorized',
  402: 'Payment Required', 403: 'Forbidden', 404: 'Not Found', 405: 'Method Not Allowed', 406: 'Not Acceptable',
  408: 'Request Timeout', 409: 'Conflict', 410: 'Gone', 411: 'Length Required', 412: 'Precondition Failed',
  413: 'Payload Too Large', 414: 'URI Too Long', 415: 'Unsupported Media Type', 418: "I'm a teapot", 422: 'Unprocessable Content',
  425: 'Too Early', 426: 'Upgrade Required', 428: 'Precondition Required', 429: 'Too Many Requests',
  431: 'Request Header Fields Too Large', 451: 'Unavailable For Legal Reasons', 500: 'Internal Server Error',
  501: 'Not Implemented', 502: 'Bad Gateway', 503: 'Service Unavailable', 504: 'Gateway Timeout', 505: 'HTTP Version Not Supported',
};

/** Status text, falling back to the standard reason phrase (HTTP/2 responses have none). */
export const statusLabel = (status: number, statusText?: string): string => {
  if (!status) return statusText || 'Error';
  const text = statusText && statusText.trim() ? statusText : STATUS_TEXT[status] ?? '';
  return `${status}${text ? ` ${text}` : ''}`;
};
