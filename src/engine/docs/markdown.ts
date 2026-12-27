/** The same pages as Markdown, and llms.txt, for people and tools that read text. */
import type { ChangeNote, DocsChanges, RequestChange } from './changes';
import { hasChanges } from './changes';
import { plainText } from './richText';
import { samplesFor } from './samples';
import type { DocsField, DocsModel, DocsParam, DocsRequest, DocsSpec } from './types';

/** One line, with nothing in it that Markdown or HTML would act on. */
const inline = (s: string) => s.replace(/\s+/g, ' ').trim().replace(/([\\`*_[\]<>|])/g, '\\$1');
const code = (s: string) => {
  const clean = s.replace(/\s+/g, ' ').trim();
  return clean.includes('`') ? `\`\` ${clean} \`\`` : `\`${clean}\``;
};
const fence = (text: string, lang = '') => {
  const ticks = '`'.repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
  return `${ticks}${lang}\n${text.replace(/\n+$/, '')}\n${ticks}`;
};

/** A description as written, with raw HTML outside code defused for viewers that would run it. */
const prose = (source: string) => {
  let open = '';
  return source
    .split('\n')
    .map((line) => {
      const mark = /^\s{0,3}(`{3,}|~{3,})/.exec(line)?.[1];
      if (mark) {
        if (!open) open = mark;
        else if (mark[0] === open[0] && mark.length >= open.length) open = '';
        return line;
      }
      return open ? line : line.replace(/<(?=[a-z/!?])(?!https?:\/\/)/gi, '&lt;');
    })
    .join('\n');
};

export const DATE = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][m - 1]} ${y}`;
};

/** "Checked 26 Dec 2026, matches the contract" */
export const checkText = (c: NonNullable<DocsRequest['check']>) =>
  c.passed ? `Checked ${DATE(c.date)}${c.contract === 'matched' ? ', matches the contract' : ''}` : `Failed its check on ${DATE(c.date)}`;

const facts = (f: DocsField & { value?: string }) =>
  [f.enum?.length ? `one of ${f.enum.map(code).join(', ')}` : '', ...(f.facts ?? []).map(inline), f.default !== undefined ? `default ${code(f.default)}` : '', f.value !== undefined ? `sent as ${code(f.value)}` : ''].filter(Boolean).join('; ');

const fieldList = (fields: DocsField[], pad = ''): string[] =>
  fields.flatMap((f) => {
    const extra = facts(f);
    const line = `${pad}- ${code(f.name)} (${inline(f.type)}${f.required ? ', required' : ''}${f.deprecated ? ', deprecated' : ''})${f.description ? `: ${inline(plainText(f.description, 600, true))}` : ''}${extra ? ` [${extra}]` : ''}`;
    return [line, ...fieldList(f.children ?? [], `${pad}  `), ...(f.variants ?? []).flatMap((v) => [`${pad}  - ${inline(v.label)}`, ...fieldList(v.children, `${pad}    `)])];
  });

const params = (title: string, rows: DocsParam[]) => (rows.length ? [`## ${title}`, fieldList(rows).join('\n')] : []);

export const requestMarkdown = (r: DocsRequest): string => {
  const at = (where: DocsParam['in']) => r.params.filter((p) => p.in === where);
  const out: string[] = [`# ${inline(r.name)}`, fence(`${r.method} ${r.base}${r.path}`)];
  if (r.deprecated) out.push('**Deprecated.**');
  if (r.check) out.push(`${checkText(r.check)}. ${r.check.detail}`);
  if (r.description) out.push(prose(r.description));
  if (r.inferred && (r.params.length || r.body)) out.push('Fields are worked out from a saved request, not from a specification.');
  if (r.auth) out.push('## Authorization', `${r.auth.label}${r.auth.name ? ` in the ${code(r.auth.name)} ${r.auth.in === 'query' ? 'query parameter' : 'header'}` : ''}.`);
  out.push(...params('Path parameters', at('path')), ...params('Query parameters', at('query')), ...params('Headers', at('header')));
  if (r.body) {
    out.push('## Body', `${code(r.body.contentType)}${r.body.type ? `, ${inline(r.body.type)}` : ''}${r.body.required ? ', required' : ''}`);
    if (r.body.fields.length) out.push(fieldList(r.body.fields).join('\n'));
  }
  if (r.responses.length) {
    out.push('## Responses');
    for (const x of r.responses) {
      out.push(`### ${inline(x.status)}`);
      const about = [x.description ? inline(plainText(x.description, 600, true)) : '', x.contentType ? code(x.contentType) : '', x.type ? inline(x.type) : ''].filter(Boolean).join(' · ');
      if (about) out.push(about);
      if (x.fields.length) out.push(fieldList(x.fields).join('\n'));
      if (x.example) out.push(x.exampleFrom === 'saved' ? 'Saved example:' : 'Example made from the schema:', fence(x.example, /json/i.test(x.contentType ?? '') ? 'json' : ''));
    }
  }
  const samples = samplesFor(r);
  out.push('## Code samples', ...samples.flatMap((s) => [`### ${s.label}`, fence(s.code, s.id === 'curl' ? 'sh' : s.id)]));
  return `${out.join('\n\n')}\n`;
};

/** Index for AI tools, in the llmstxt.org shape: a title, a summary, then links to the Markdown pages. */
export const llmsText = (model: DocsModel, specs: DocsSpec[], changes?: DocsChanges): string => {
  const out: string[] = [`# ${inline(model.title)}`, `> ${inline(plainText(model.description, 400) || `Reference for ${model.requests.length} API ${model.requests.length === 1 ? 'request' : 'requests'}.`)}`];
  const about = [`Base URL: ${model.bases.map(code).join(', ')}`];
  if (model.auth.length) about.push(`Authorization: ${model.auth.map((a) => `${a.label}${a.name ? ` (${code(a.name)})` : ''}`).join(', ')}`);
  out.push(about.map((l) => `- ${l}`).join('\n'));
  for (const g of model.groups) {
    const rows = model.requests.filter((r) => r.group === g.slug);
    if (!rows.length) continue;
    const parent = model.groups.find((p) => p.slug === g.parent);
    const title = parent && model.groups.filter((p) => p.depth === 0).length > 1 ? `${parent.name} / ${g.name}` : g.name;
    out.push(`## ${inline(title)}`, rows.map((r) => `- [${inline(r.name)}](${r.slug}.md): ${code(`${r.method} ${r.path}`)}${r.description ? ` ${inline(plainText(r.description, 140))}` : ''}`).join('\n'));
  }
  const more = [...specs.map((s) => `- [OpenAPI: ${inline(s.title)}](${s.path})`), ...(changes ? ['- [What changed](changes.md)'] : [])];
  if (more.length) out.push('## Optional', more.join('\n'));
  return `${out.join('\n\n')}\n`;
};

export const changesMarkdown = (c: DocsChanges): string => {
  const out = ['# What changed', c.from && c.to && c.from !== c.to ? `From ${inline(c.from)} to ${inline(c.to)}.` : 'Compared with the docs published before.'];
  const head = (r: RequestChange) => `${code(`${r.method} ${r.path}`)} ${inline(r.name)}`;
  const note = (n: ChangeNote) => `  - ${n.breaking ? '**Breaking.** ' : ''}${n.text}`;
  if (!hasChanges(c)) out.push('Nothing changed.');
  if (c.changed.length) out.push('## Changed', c.changed.map((r) => [`- ${head(r)}`, ...r.notes.map(note)].join('\n')).join('\n'));
  if (c.added.length) out.push('## Added', c.added.map((r) => `- ${head(r)}`).join('\n'));
  if (c.removed.length) out.push('## No longer documented', c.removed.map((r) => `- ${head(r)}`).join('\n'));
  return `${out.join('\n\n')}\n`;
};
