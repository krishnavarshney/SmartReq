/**
 * Descriptions to HTML. They can come from someone else's imported spec, so raw HTML is shown as
 * text (`html: false`), script links are refused (markdown-it's own check), and pictures on other
 * servers become links: loading them would tell that server about every reader, and the site's
 * content policy blocks it anyway. Pictures embedded as `data:` are shown.
 */
import MarkdownIt from 'markdown-it';
import { escapeHtml, highlight } from './highlight';

const LANGUAGES: Record<string, 'json' | 'javascript' | 'python' | 'curl'> = { json: 'json', js: 'javascript', javascript: 'javascript', ts: 'javascript', python: 'python', py: 'python', sh: 'curl', bash: 'curl', shell: 'curl', curl: 'curl' };

const md = new MarkdownIt({
  html: false,
  linkify: true,
  highlight: (code, lang) => (LANGUAGES[lang.toLowerCase()] ? highlight(code, LANGUAGES[lang.toLowerCase()]) : ''),
});
// "users.id" and "config.py" aren't web addresses.
md.linkify.set({ fuzzyLink: false, fuzzyEmail: false });

md.renderer.rules.link_open = (tokens, i, options, _env, self) => {
  if (/^https?:/i.test(String(tokens[i].attrGet('href') ?? ''))) tokens[i].attrSet('rel', 'noopener noreferrer');
  return self.renderToken(tokens, i, options);
};
md.renderer.rules.image = (tokens, i) => {
  const src = String(tokens[i].attrGet('src') ?? '');
  const alt = tokens[i].content;
  if (/^data:image\//i.test(src)) return `<img src="${escapeHtml(src)}" alt="${escapeHtml(alt)}">`;
  const label = escapeHtml(alt || 'Picture');
  return /^https?:\/\//i.test(src) ? `<a href="${escapeHtml(src)}" rel="noopener noreferrer">${label} (picture)</a>` : label;
};
md.renderer.rules.table_open = () => '<div class="scroll" tabindex="0" role="region" aria-label="Table"><table>\n';
md.renderer.rules.table_close = () => '</table></div>\n';
md.renderer.rules.fence = (tokens, i, options) => {
  const { content, info } = tokens[i];
  const html = options.highlight?.(content, info.trim().split(/\s+/)[0], '') || escapeHtml(content);
  return `<pre tabindex="0"><code>${html}</code></pre>\n`;
};

/** @param level Heading level the description's own top heading should get, so the page outline stays in order. */
export const richText = (source: string, level = 2): string => {
  const tokens = md.parse(source, {});
  const used = tokens.filter((t) => t.type === 'heading_open').map((t) => Number(t.tag[1]));
  const levels = [...new Set(used)].sort();
  for (const t of tokens) if (/^heading_(open|close)$/.test(t.type)) t.tag = `h${Math.min(6, level + levels.indexOf(Number(t.tag[1])))}`;
  return md.renderer.render(tokens, md.options, {});
};

/** The first paragraph without markup, or everything with `all`. */
export const plainText = (source: string | undefined, max = 160, all = false): string => {
  if (!source) return '';
  const tokens = md.parse(source, {});
  const first = tokens.findIndex((t) => t.type === 'paragraph_open');
  const text = tokens
    .filter((t, i) => t.type === 'inline' && (all || first < 0 || i === first + 1))
    .map((t) => (t.children ?? []).map((c) => (c.type === 'text' || c.type === 'code_inline' ? c.content : c.type.endsWith('break') ? ' ' : '')).join(''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length <= max ? text : `${text.slice(0, max).replace(/\s+\S*$/, '')}…`;
};
