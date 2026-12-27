/** Escaping and a small syntax highlighter for the four languages the docs show. */

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
export const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c]);

const span = (cls: string, text: string) => `<span class="t-${cls}">${text}</span>`;
/** Marks the parts a reader has to replace. */
const withBlanks = (escaped: string) => escaped.replace(/YOUR_[A-Z0-9_]+|\{\{[^{}]+\}\}/g, (m) => `<b class="blank">${m}</b>`);

const KEYWORDS = {
  javascript: /^(const|let|await|async|new|return|if|else|function|import|from)$/,
  python: /^(import|from|for|in|print|open|with|as|def|return|if|else)$/,
};
const LITERALS = /^(true|false|null|None|True|False|undefined)$/;

export type CodeLanguage = 'curl' | 'javascript' | 'python' | 'json';
const MAX_HIGHLIGHT = 60_000;

export const highlight = (code: string, language: CodeLanguage): string => {
  if (code.length > MAX_HIGHLIGHT) return escapeHtml(code);
  const token =
    language === 'curl'
      ? /('(?:[^']|'\\'')*')|(\s--?[a-z][\w-]*)|(\bcurl\b)/g
      : /("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)/g;
  let out = '';
  let at = 0;
  for (const m of code.matchAll(token)) {
    out += escapeHtml(code.slice(at, m.index));
    at = m.index + m[0].length;
    const text = escapeHtml(m[0]);
    if (language === 'curl') out += m[1] ? span('string', withBlanks(text)) : m[2] ? span('key', text) : span('keyword', text);
    else if (m[1]) out += span(/^\s*:/.test(code.slice(at)) && language !== 'javascript' ? 'key' : 'string', withBlanks(text));
    else if (m[2]) out += span('number', text);
    else if (LITERALS.test(m[0])) out += span('boolean', text);
    else out += language !== 'json' && KEYWORDS[language].test(m[0]) ? span('keyword', text) : text;
  }
  return out + escapeHtml(code.slice(at));
};

/** JSON with each field marked by its path, so a row in the field list can point at its line. */
export const highlightJson = (text: string): string => {
  if (text.length > MAX_HIGHLIGHT) return escapeHtml(text);
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return escapeHtml(text);
  }
  const print = (v: unknown, path: string, pad: string): string => {
    if (v === null) return span('null', 'null');
    if (typeof v === 'string') return span('string', withBlanks(escapeHtml(JSON.stringify(v))));
    if (typeof v !== 'object') return span(typeof v === 'number' ? 'number' : 'boolean', String(v));
    const inner = `${pad}  `;
    if (Array.isArray(v)) return v.length ? `[\n${v.map((x) => `${inner}${print(x, `${path}[]`, inner)}`).join(',\n')}\n${pad}]` : '[]';
    const entries = Object.entries(v);
    if (!entries.length) return '{}';
    return `{\n${entries
      .map(([k, x]) => {
        const at = path ? `${path}.${k}` : k;
        const name = span('key', escapeHtml(JSON.stringify(k)));
        const body = print(x, at, inner);
        const leaf = x === null || typeof x !== 'object';
        return leaf ? `${inner}<span data-p="${escapeHtml(at)}">${name}: ${body}</span>` : `${inner}<span data-p="${escapeHtml(at)}">${name}</span>: ${body}`;
      })
      .join(',\n')}\n${pad}}`;
  };
  return print(value, '', '');
};
