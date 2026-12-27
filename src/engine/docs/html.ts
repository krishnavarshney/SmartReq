/**
 * The pages. Everything here reads the docs model and escapes what it prints; descriptions go
 * through richText. No inline scripts or styles, so the content policy can forbid them, and
 * every link is relative and names its file, so a site works from a subpath and from a disk.
 */
import type { DocsChanges, RequestChange } from './changes';
import { hasChanges } from './changes';
import { escapeHtml as esc, highlight, highlightJson } from './highlight';
import { checkText, DATE } from './markdown';
import { plainText, richText } from './richText';
import { samplesFor } from './samples';
import type { DocsField, DocsGroup, DocsModel, DocsParam, DocsRequest, DocsResponse, DocsSpec } from './types';

/** Past this many requests, a page's menu lists only its own folder and links to the rest. */
const FULL_MENU = 150;

const icon = (paths: string, cls = '') => `<svg${cls ? ` class="${cls}"` : ''} viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
const ICONS = {
  check: icon('<path d="M20 6 9 17l-5-5"/>'),
  cross: icon('<path d="M18 6 6 18M6 6l12 12"/>'),
  copy: icon('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"/>', 'i-copy') + icon('<path d="M20 6 9 17l-5-5"/>', 'i-done'),
  search: icon('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
  menu: icon('<path d="M4 7h16M4 12h16M4 17h16"/>'),
  sun: icon('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>', 'i-sun') + icon('<path d="M20.5 14.5A8.5 8.5 0 0 1 9.5 3.5a8.5 8.5 0 1 0 11 11Z"/>', 'i-moon'),
  chevron: icon('<path d="m9 6 6 6-6 6"/>', 'i-chevron'),
};

const up = (slug: string) => '../'.repeat(slug ? slug.split('/').length : 0);
const METHODS = new Set(['get', 'post', 'put', 'patch', 'delete']);
const method = (m: string, short = false) => {
  const cls = METHODS.has(m.toLowerCase()) ? m.toLowerCase() : 'other';
  return `<span class="method m-${cls}">${esc(short && m === 'DELETE' ? 'DEL' : short && m === 'OPTIONS' ? 'OPT' : m)}</span>`;
};
/** Path with its parameters marked, and a chance to wrap after each slash. */
const pathHtml = (path: string) =>
  path
    .split(/(\{[^}]+\})/)
    .map((p) => (/^\{[^}]+\}$/.test(p) ? `<span class="var">${esc(p)}</span>` : esc(p).replace(/\//g, '/<wbr>')))
    .join('');
const copyButton = (label: string, text?: string) => `<button type="button" class="icon copy" aria-label="${esc(label)}"${text === undefined ? '' : ` data-copy="${esc(text)}"`}>${ICONS.copy}</button>`;
const codeText = (text: string) => text.split('`').map((p, i) => (i % 2 ? `<code>${esc(p)}</code>` : esc(p))).join('');

/* ------------------------------------------------------------------ */
/* Page shell                                                          */
/* ------------------------------------------------------------------ */

export interface SiteContext {
  model: DocsModel;
  specs: DocsSpec[];
  changes?: DocsChanges;
}

/**
 * Only the site's own files load. A page with Try it may also call its published address, and
 * the browser enforces that: a key typed into the page can't be sent anywhere else.
 */
const contentPolicy = (connect?: string) =>
  `default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self' data:; connect-src ${connect ? `${connect.replace(/[;,\s'"]/g, encodeURIComponent)}/` : "'none'"}; base-uri 'none'; form-action 'none'`;

const requestItem = (r: DocsRequest, root: string, current: string) =>
  `<li><a href="${root}${r.slug}/index.html"${r.slug === current ? ' aria-current="page"' : ''}>${method(r.method, true)}<span class="label${r.deprecated ? ' old' : ''}">${esc(r.name)}</span></a></li>`;

const menu = ({ model, changes }: SiteContext, current: string, root: string) => {
  const full = model.requests.length <= FULL_MENU;
  const collections = model.groups.filter((g) => g.depth === 0);
  const group = (g: DocsGroup): string => {
    const own = model.requests.filter((r) => r.group === g.slug);
    const nested = model.groups.filter((c) => c.parent === g.slug);
    const inside = current.startsWith(`${g.slug}/`);
    const list = (full || inside) && own.length ? `<ul>${own.map((r) => requestItem(r, root, current)).join('')}</ul>` : '';
    const children = full || inside || g.depth === 0 ? nested.map(group).join('') : '';
    if (g.depth === 0 && collections.length === 1) return `${list}${children}`;
    if (!list && !children) return `<p class="closed"><a href="${root}index.html#${g.slug}">${esc(g.name)}</a></p>`;
    return `<details class="d${Math.min(g.depth, 2)}"${inside || model.requests.length <= 60 || g.depth === 0 ? ' open' : ''}><summary>${ICONS.chevron}${esc(g.name)}</summary>${list}${children}</details>`;
  };
  const top = (href: string, label: string, here: boolean) => `<li><a href="${root}${href}"${here ? ' aria-current="page"' : ''}><span class="label">${label}</span></a></li>`;
  return `<ul class="top-links">${top('index.html', 'Overview', current === '')}${changes ? top('changes/index.html', 'What changed', current === 'changes') : ''}</ul>${model.groups.filter((g) => g.depth === 0).map(group).join('')}`;
};

interface PageOptions {
  slug: string;
  title: string;
  description: string;
  body: string;
  /** Address Try it may call. */
  connect?: string;
}

const page = (ctx: SiteContext, { slug, title, description, body, connect }: PageOptions) => {
  const root = up(slug);
  return `<!doctype html>
<html lang="en" data-root="${root}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${esc(contentPolicy(connect))}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<meta name="generator" content="SmartReq">
<link rel="icon" type="image/svg+xml" href="${root}assets/icon.svg">
<link rel="stylesheet" href="${root}assets/site.css">
<script src="${root}assets/theme.js"></script>
<script src="${root}assets/site.js" defer></script>
</head>
<body>
<a class="skip" href="#main">Skip to content</a>
<header class="bar">
<button type="button" class="icon menu-button" popovertarget="menu" aria-label="Menu">${ICONS.menu}</button>
<a class="brand" href="${root}index.html"><img src="${root}assets/icon.svg" alt="" width="24" height="24"><span>${esc(ctx.model.title)}</span></a>
<button type="button" class="search-button needs-js">${ICONS.search}<span>Search</span><kbd>/</kbd></button>
<button type="button" class="icon theme-button needs-js" aria-label="Switch between light and dark">${ICONS.sun}</button>
</header>
<div class="frame">
<nav id="menu" class="menu" popover aria-label="Pages">${menu(ctx, slug, root)}</nav>
<main id="main" tabindex="-1">
${body}
</main>
</div>
</body>
</html>
`;
};

/* ------------------------------------------------------------------ */
/* Fields                                                              */
/* ------------------------------------------------------------------ */

const factList = (f: DocsField & { value?: string }) => {
  const parts = [...(f.facts ?? []).map(esc)];
  if (f.default !== undefined) parts.push(`default <code>${esc(f.default || '(empty)')}</code>`);
  if (f.value !== undefined) parts.push(`sent as <code>${esc(f.value)}</code>`);
  const values = f.enum?.length ? `<p class="values"><span class="sr">Allowed values:</span>${f.enum.slice(0, 40).map((v) => `<code>${esc(v)}</code>`).join(' ')}${f.enum.length > 40 ? ` and ${f.enum.length - 40} more` : ''}</p>` : '';
  return `${parts.length ? `<p class="facts">${parts.join('<span class="dot" aria-hidden="true"> · </span>')}</p>` : ''}${values}`;
};

const fieldRow = (f: DocsField & { value?: string }, target: string, depth: number): string => {
  const inner = [
    ...(f.children?.length ? [childList(f.children, `${f.children.length} ${f.children.length === 1 ? 'field' : 'fields'}`, f.name, target, depth)] : []),
    ...(f.variants ?? []).map((v) => childList(v.children, v.label, f.name, target, depth)),
  ].join('');
  return `<li${f.path && target ? ` data-for="${target}" data-path="${esc(f.path)}"` : ''}><div class="field"><p class="name"><code>${esc(f.name)}</code> <span class="type">${esc(f.type)}</span>${f.required ? ' <span class="must">required</span>' : ''}${f.deprecated ? ' <span class="tag">deprecated</span>' : ''}</p>${f.description ? `<div class="text">${richText(f.description, 5)}</div>` : ''}${factList(f)}</div>${inner}</li>`;
};
const childList = (fields: DocsField[], label: string, parent: string, target: string, depth: number) =>
  `<details class="children"${depth < 1 && fields.length <= 12 ? ' open' : ''}><summary>${ICONS.chevron}<span>${esc(label)}</span><span class="sr"> in ${esc(parent)}</span></summary>${fieldList(fields, target, depth + 1)}</details>`;
const fieldList = (fields: DocsField[], target = '', depth = 0): string => `<ul class="fields">${fields.map((f) => fieldRow(f, target, depth)).join('')}</ul>`;

/* ------------------------------------------------------------------ */
/* Request page                                                        */
/* ------------------------------------------------------------------ */

const section = (id: string, title: string, body: string, note = '') => `<section aria-labelledby="${id}"><h2 id="${id}">${title}${note}</h2>${body}</section>`;

/** Tabs that work without JavaScript: radio buttons that show the panel with the same number. */
const tabs = (name: string, legend: string, items: { label: string; value: string; html: string; tone?: string }[]) => {
  const single = items.length === 1;
  return `<div class="tabs"><fieldset><legend class="sr">${legend}</legend>${items
    .map((t, i) => `<label class="tab${t.tone ? ` ${t.tone}` : ''}"><input type="radio" name="${name}" value="${esc(t.value)}"${i === 0 ? ' checked' : ''}${single ? ' class="only"' : ''}><span>${esc(t.label)}</span></label>`)
    .join('')}</fieldset>${items.map((t) => t.html).join('')}</div>`;
};

const statusTone = (status: string) => (/^[23]/.test(status) ? 'ok' : /^[45]/.test(status) ? 'bad' : '');

const samplePanel = (r: DocsRequest) =>
  `<div class="panel request-panel"><h2 class="sr">Code samples</h2>${tabs(
    'sample',
    'Language',
    samplesFor(r).map((s) => ({ label: s.label, value: s.id, html: `<div class="pane"><pre tabindex="0" aria-label="${esc(s.label)} sample"><code>${highlight(s.code, s.id)}</code></pre>${copyButton(`Copy ${s.label} sample`)}</div>` }))
  )}${r.base.includes('{{') ? `<p class="caption">Replace <code>${esc(r.base)}</code> with the address of the API.</p>` : ''}</div>`;

const examplePanel = (r: DocsRequest) => {
  const shown = r.responses.filter((x) => x.example !== undefined);
  if (!shown.length) return '';
  return `<div class="panel example-panel"><h2 class="sr">Example responses</h2>${tabs(
    'example',
    'Response status',
    shown.map((x) => ({
      label: x.status,
      value: x.status,
      tone: statusTone(x.status),
      html: `<div class="pane"><pre tabindex="0" aria-label="Example ${esc(x.status)} response" data-example="r-${esc(x.status)}"><code>${/json/i.test(x.contentType ?? 'json') ? highlightJson(x.example!) : esc(x.example!)}</code></pre>${copyButton(`Copy the ${x.status} example`)}<p class="caption">${x.exampleFrom === 'saved' ? 'A saved response.' : 'Made from the schema.'}</p></div>`,
    }))
  )}</div>`;
};

const responseSection = (x: DocsResponse, open: boolean) => {
  const about = [x.contentType ? `<code>${esc(x.contentType)}</code>` : '', x.type ? esc(x.type) : ''].filter(Boolean).join(' <span class="dot" aria-hidden="true">·</span> ');
  const headers = x.headers?.length ? `<h3>Response headers</h3>${fieldList(x.headers.map((h) => ({ name: h.name, path: '', type: h.type ?? 'string', ...(h.description ? { description: h.description } : {}) })))}` : '';
  const inner = `${about ? `<p class="media">${about}</p>` : ''}${x.fields.length ? fieldList(x.fields, `r-${esc(x.status)}`) : ''}${headers}`;
  const head = `<span class="status ${statusTone(x.status)}">${esc(x.status)}</span><span class="what">${x.description ? esc(plainText(x.description, 200)) : 'Response'}</span>`;
  return inner ? `<details class="response" data-status="${esc(x.status)}"${open ? ' open' : ''}><summary>${ICONS.chevron}${head}</summary><div class="inner">${inner}</div></details>` : `<p class="response bare">${head}</p>`;
};

export const authSentence = (r: DocsRequest) => {
  const a = r.auth!;
  if (a.type === 'apiKey') return `Send your API key in the <code>${esc(a.name ?? 'X-Api-Key')}</code> ${a.in === 'query' ? 'query parameter' : 'header'}.`;
  if (a.type === 'basic') return 'Send a username and password with HTTP basic authentication.';
  return `Send ${a.type === 'oauth2' ? 'an OAuth 2.0 access token' : a.type === 'jwt' ? 'a JWT' : 'a bearer token'} in the <code>Authorization</code> header.`;
};

const checkLine = (r: DocsRequest) => {
  const c = r.check;
  return c ? `<p class="check ${c.passed ? 'ok' : 'bad'}">${c.passed ? ICONS.check : ICONS.cross}<span><strong>${checkText(c)}</strong> <span class="detail">${esc(c.detail)}</span></span></p>` : '';
};

/** What the Try it form needs. Names, types and published literals only. */
const tryData = (r: DocsRequest) => ({
  base: r.base,
  method: r.method,
  path: r.path,
  params: r.params.map((p) => ({ name: p.name, in: p.in, required: !!p.required, ...(p.enum && p.in !== 'header' ? { enum: p.enum } : {}), ...(p.value !== undefined ? { value: p.value } : {}), hint: p.sample.startsWith('YOUR_') ? p.type : p.sample })),
  ...(r.auth ? { auth: { type: r.auth.type, label: r.auth.label, ...(r.auth.name ? { in: r.auth.in, name: r.auth.name } : {}) } } : {}),
  ...(r.body ? { body: { type: r.body.contentType, ...(r.body.example !== undefined ? { example: r.body.example } : {}), ...(r.body.form ? { form: r.body.form.map((f) => f.name) } : {}) } } : {}),
});

const requestPage = (ctx: SiteContext, r: DocsRequest, index: number): string => {
  const { model } = ctx;
  const root = up(r.slug);
  const trail: DocsGroup[] = [];
  for (let g = model.groups.find((x) => x.slug === r.group); g; g = model.groups.find((x) => x.slug === g!.parent)) trail.unshift(g);
  const at = (where: DocsParam['in']) => r.params.filter((p) => p.in === where);
  const params = (id: string, title: string, rows: DocsParam[]) => (rows.length ? section(id, title, fieldList(rows)) : '');
  const inferred = '<span class="tag">inferred from a saved request</span>';
  const firstGood = r.responses.findIndex((x) => /^2/.test(x.status));
  const neighbour = (n: DocsRequest | undefined, rel: 'prev' | 'next') => (n ? `<a rel="${rel}" class="${rel}" href="${root}${n.slug}/index.html"><span>${rel === 'prev' ? 'Previous' : 'Next'}</span>${esc(n.name)}</a>` : '<span></span>');

  const body = `<article class="request">
<div class="lead">
<p class="trail">${trail.map((g) => `<a href="${root}index.html#${g.slug}">${esc(g.name)}</a>`).join('<span aria-hidden="true">/</span>')}</p>
<h1>${esc(r.name)}${r.deprecated ? ' <span class="tag warn">deprecated</span>' : ''}</h1>
<div class="endpoint">${method(r.method)}<code>${r.base.includes('{{') ? `<span class="base blank">${esc(r.base)}</span>` : `<span class="base">${esc(r.base).replace(/\//g, '/<wbr>')}</span>`}${pathHtml(r.path)}</code>${copyButton('Copy the address', `${r.base}${r.path}`)}</div>
${checkLine(r)}
${r.description ? `<div class="text">${richText(r.description)}</div>` : ''}
</div>
<aside class="side" aria-label="Samples"${r.tryIt ? ` data-try="${esc(JSON.stringify(tryData(r)))}"` : ''}>
${samplePanel(r)}
${examplePanel(r)}
</aside>
<div class="details">
${r.auth ? section('authorization', 'Authorization', `<p>${authSentence(r)}</p>`) : ''}
${params('path', 'Path parameters', at('path'))}
${params('query', 'Query parameters', at('query'))}
${params('headers', 'Headers', at('header'))}
${r.body ? section('body', 'Body', `<p class="media"><code>${esc(r.body.contentType)}</code>${r.body.type ? ` <span class="dot" aria-hidden="true">·</span> ${esc(r.body.type)}` : ''}${r.body.required ? ' <span class="must">required</span>' : ''}</p>${r.body.fields.length ? fieldList(r.body.fields, 'b') : ''}`, r.body.inferred ? ` ${inferred}` : '') : ''}
${r.responses.length ? section('responses', 'Responses', r.responses.map((x, i) => responseSection(x, i === (firstGood < 0 ? 0 : firstGood))).join('')) : ''}
<footer class="end">
<nav class="turn" aria-label="Previous and next">${neighbour(model.requests[index - 1], 'prev')}${neighbour(model.requests[index + 1], 'next')}</nav>
<p class="links">${r.open ? `<a href="${esc(r.open)}" rel="noopener noreferrer">Open in SmartReq</a>` : ''}<a href="../${esc(r.slug.split('/').pop()!)}.md">View as Markdown</a></p>
</footer>
</div>
</article>`;
  return page(ctx, { slug: r.slug, title: `${r.name} · ${model.title}`, description: plainText(r.description) || `${r.method} ${r.path}`, body, ...(r.tryIt ? { connect: r.base } : {}) });
};

/* ------------------------------------------------------------------ */
/* Overview and changes                                                */
/* ------------------------------------------------------------------ */

const checkSummary = (model: DocsModel) => {
  const checked = model.requests.filter((r) => r.check);
  if (!checked.length) return '';
  const passed = checked.filter((r) => r.check!.passed).length;
  const dates = checked.map((r) => r.check!.date).sort();
  const all = passed === checked.length;
  return `<p class="check ${all ? 'ok' : 'bad'}">${all ? ICONS.check : ICONS.cross}<span><strong>${all ? (checked.length === 1 ? 'The one checked request passed' : `All ${checked.length} checked requests passed`) : `${passed} of ${checked.length} checked requests passed`}</strong> <span class="detail">Last run ${DATE(dates[dates.length - 1])}.</span></span></p>`;
};

const overviewPage = (ctx: SiteContext): string => {
  const { model, specs, changes } = ctx;
  const single = model.groups.filter((g) => g.depth === 0).length === 1;
  const mark = (r: DocsRequest) => (r.check ? `<span class="mark ${r.check.passed ? 'ok' : 'bad'}">${r.check.passed ? ICONS.check : ICONS.cross}<span class="sr">${esc(checkText(r.check))}</span></span>` : '');
  const groups = model.groups
    .map((g) => {
      const own = model.requests.filter((r) => r.group === g.slug);
      const rows = own.length
        ? `<ul class="index">${own.map((r) => `<li><a href="${r.slug}/index.html">${method(r.method)}<span class="label${r.deprecated ? ' old' : ''}">${esc(r.name)}</span><code>${pathHtml(r.path)}</code>${mark(r)}</a></li>`).join('')}</ul>`
        : '';
      // With one collection, its name and introduction already head the page.
      if (single && g.depth === 0) return rows ? `<section id="${g.slug}" aria-label="${esc(g.name)}">${rows}</section>` : `<span id="${g.slug}"></span>`;
      const h = Math.min(4, (single ? 1 : 2) + g.depth);
      return `<section id="${g.slug}" class="group g${h}"><h${h}>${esc(g.name)}</h${h}>${g.description ? `<div class="text">${richText(g.description, h + 1)}</div>` : ''}${rows}</section>`;
    })
    .join('\n');
  const first = model.requests.find((r) => r.method === 'GET' && !r.path.includes('{')) ?? model.requests.find((r) => r.method === 'GET') ?? model.requests[0];
  const facts: [string, string][] = [
    [model.bases.length > 1 ? 'Base URLs' : 'Base URL', model.bases.map((b) => `<span class="base-url"><code${b.includes('{{') ? ' class="blank"' : ''}>${esc(b)}</code>${copyButton('Copy the base URL', b)}</span>`).join('')],
    ...(model.auth.length ? ([['Authorization', model.auth.map((a) => `${a.label}${a.name ? ` in <code>${esc(a.name)}</code>` : ''}`).join('<br>')]] as [string, string][]) : []),
    ['For tools', [...specs.map((s) => `<a href="${s.path}">${specs.length > 1 ? `${esc(s.title)} OpenAPI` : 'OpenAPI'}</a>`), '<a href="llms.txt">llms.txt</a>'].join(' ')],
    ...(changes && hasChanges(changes) ? ([['Latest changes', `<a href="changes/index.html">${esc(changeCount(changes))}</a>`]] as [string, string][]) : []),
  ];
  // The opening paragraph, then the address and the rest: a long introduction shouldn't bury it.
  const intro = model.description ? richText(model.description) : '';
  const opening = intro.startsWith('<p>') ? intro.slice(0, intro.indexOf('</p>') + 5) : '';
  const body = `<article class="overview">
<div class="lead">
<h1>${esc(model.title)}${model.version ? ` <span class="version">${esc(model.version)}</span>` : ''}</h1>
${checkSummary(model)}
${opening ? `<div class="text">${opening}</div>` : ''}
<dl class="glance">${facts.map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>
${intro.length > opening.length ? `<div class="text rest">${intro.slice(opening.length)}</div>` : ''}
</div>
${first ? `<aside class="side" aria-label="Sample"><div class="panel-title"><h2>Start here</h2><a href="${first.slug}/index.html">${esc(first.name)}</a></div>${samplePanel(first).replace('<h2 class="sr">Code samples</h2>', '')}</aside>` : ''}
<div class="details">${single ? '<h2 class="sr">Requests</h2>' : ''}
${groups}
</div>
</article>`;
  return page(ctx, { slug: '', title: model.title, description: plainText(model.description) || `API reference for ${model.title}`, body });
};

const changeCount = (c: DocsChanges) => {
  const breaking = c.removed.length + c.changed.filter((r) => r.notes.some((n) => n.breaking)).length;
  const total = c.added.length + c.removed.length + c.changed.length;
  return `${total} ${total === 1 ? 'request' : 'requests'}${breaking ? `, ${breaking} breaking` : ''}`;
};

const changesPage = (ctx: SiteContext): string => {
  const c = ctx.changes!;
  const root = '../';
  const head = (r: RequestChange) => `<p class="change-head">${method(r.method)}${r.slug ? `<a href="${root}${r.slug}/index.html">${esc(r.name)}</a>` : `<span>${esc(r.name)}</span>`}<code>${pathHtml(r.path)}</code></p>`;
  const block = (id: string, title: string, list: RequestChange[], about = '') =>
    list.length
      ? section(id, `${title} <span class="count">${list.length}</span>`, `${about ? `<p>${about}</p>` : ''}<ul class="changes">${list.map((r) => `<li>${head(r)}${r.notes.length ? `<ul>${r.notes.map((n) => `<li>${n.breaking ? '<span class="tag bad">breaking</span> ' : ''}<span>${codeText(n.text)}</span></li>`).join('')}</ul>` : ''}</li>`).join('')}</ul>`)
      : '';
  const versions = c.from && c.to && c.from !== c.to ? `From <code>${esc(c.from)}</code> to <code>${esc(c.to)}</code>.` : 'Compared with the docs published before these.';
  const body = `<article class="plain">
<div class="lead"><h1>What changed</h1><p>${versions}${hasChanges(c) ? ` ${changeCount(c)}.` : ''}</p></div>
<div class="details">${hasChanges(c) ? '' : '<p>Nothing changed.</p>'}
${block('changed', 'Changed', c.changed)}
${block('added', 'Added', c.added)}
${block('removed', 'No longer documented', c.removed, 'These may still work, but they aren&#39;t part of the published API.')}
</div></article>`;
  return page(ctx, { slug: 'changes', title: `What changed · ${ctx.model.title}`, description: `What changed in ${ctx.model.title}`, body });
};

/** Every HTML page by its path. */
export const htmlPages = (ctx: SiteContext): Record<string, string> => ({
  'index.html': overviewPage(ctx),
  ...Object.fromEntries(ctx.model.requests.map((r, i) => [`${r.slug}/index.html`, requestPage(ctx, r, i)])),
  ...(ctx.changes ? { 'changes/index.html': changesPage(ctx) } : {}),
});

/** A letter mark, since the workspace has no logo to offer. */
export const iconSvg = (title: string) => {
  const letter = [...title.trim()].find((c) => /[\p{L}\p{N}]/u.test(c))?.toUpperCase() ?? '#';
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32"><rect width="32" height="32" rx="7" fill="#17171c"/><text x="16" y="22.5" text-anchor="middle" font-family="'IBM Plex Sans', system-ui, sans-serif" font-size="18" font-weight="600" fill="#eeeef0">${esc(letter)}</text></svg>\n`;
};
