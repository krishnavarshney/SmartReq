/** Code samples for a request page: curl, JavaScript and Python. Built from the docs model only. */
import type { DocsAuth, DocsRequest } from './types';

export type SampleLanguage = 'curl' | 'javascript' | 'python';
export const SAMPLE_LANGUAGES: { id: SampleLanguage; label: string }[] = [
  { id: 'curl', label: 'curl' },
  { id: 'javascript', label: 'JavaScript' },
  { id: 'python', label: 'Python' },
];

/** `X-Api-Key` -> `YOUR_API_KEY`. */
export const placeholderFor = (name: string) =>
  `YOUR_${name
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/^x[-_]/i, '')
    .replace(/[^A-Za-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .toUpperCase() || 'VALUE'}`;

const authHeader = (auth: DocsAuth | undefined): [string, string] | undefined => {
  if (!auth || auth.type === 'basic') return undefined;
  if (auth.type === 'apiKey') return auth.in === 'query' ? undefined : [auth.name ?? 'X-Api-Key', placeholderFor(auth.name ?? 'Api-Key')];
  return ['Authorization', 'Bearer YOUR_TOKEN'];
};

/** Encoded for a URL, but `{{name}}` placeholders stay readable. */
const encode = (v: string) => (/^\{\{.*\}\}$/.test(v) ? v : encodeURIComponent(v));

export const sampleUrl = (r: DocsRequest): string => {
  const path = r.params.filter((p) => p.in === 'path').reduce((url, p) => url.split(`{${p.name}}`).join(encode(p.sample)), r.path);
  const query = r.params.filter((p) => p.in === 'query' && (p.required || p.value !== undefined)).map((p) => `${encode(p.name)}=${encode(p.sample)}`);
  if (r.auth?.type === 'apiKey' && r.auth.in === 'query') query.push(`${encode(r.auth.name ?? 'api_key')}=${placeholderFor(r.auth.name ?? 'api_key')}`);
  return `${r.base}${path}${query.length ? `?${query.join('&')}` : ''}`;
};

const headersOf = (r: DocsRequest): [string, string][] => {
  const auth = authHeader(r.auth);
  const typed = r.body && !r.body.form && r.body.contentType ? ([['Content-Type', r.body.contentType]] as [string, string][]) : [];
  return [...(auth ? [auth] : []), ...typed, ...r.params.filter((p) => p.in === 'header' && (p.required || p.value !== undefined)).map((p): [string, string] => [p.name, p.sample])];
};

const isMultipart = (r: DocsRequest) => /multipart/i.test(r.body?.contentType ?? '');
const isJson = (r: DocsRequest) => /json/i.test(r.body?.contentType ?? '') && !!r.body?.example;

const sh = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;
const js = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, "\\'").replace(/\n/g, '\\n').replace(/\r/g, '\\r')}'`;
const indent = (s: string, by: string) => s.split('\n').join(`\n${by}`);

const curl = (r: DocsRequest): string => {
  const multipart = isMultipart(r);
  // curl sends POST by itself once there's a body.
  const implied = r.body && r.method === 'POST' && (r.body.example || r.body.form?.length);
  const lines = [`curl${r.protocol === 'sse' ? ' --no-buffer' : ''}${r.method === 'GET' || implied ? '' : r.method === 'HEAD' ? ' --head' : ` --request ${r.method}`} ${sh(sampleUrl(r))}`];
  if (r.auth?.type === 'basic') lines.push(`--user 'YOUR_USERNAME:YOUR_PASSWORD'`);
  for (const [k, v] of headersOf(r)) lines.push(`--header ${sh(`${k}: ${v}`)}`);
  if (r.body?.form) for (const f of r.body.form) lines.push(multipart ? `--form ${sh(`${f.name}=${f.file ? '@' : ''}${f.value}`)}` : `--data-urlencode ${sh(`${f.name}=${f.value}`)}`);
  else if (r.body?.example) lines.push(`--data ${sh(r.body.example)}`);
  return lines.join(' \\\n  ');
};

const jsKey = (k: string) => (/^[A-Za-z_$][\w$]*$/.test(k) ? k : js(k));

const javascript = (r: DocsRequest): string => {
  if (r.protocol === 'ws') return [`const socket = new WebSocket(${js(sampleUrl(r))});`, '', "socket.addEventListener('message', (event) => {", '  console.log(event.data);', '});'].join('\n');
  const before: string[] = [];
  const options: string[] = [];
  if (r.method !== 'GET') options.push(`  method: ${js(r.method)},`);
  const headers = headersOf(r).map(([k, v]) => `    ${jsKey(k)}: ${js(v)},`);
  if (r.auth?.type === 'basic') headers.unshift("    Authorization: `Basic ${btoa('YOUR_USERNAME:YOUR_PASSWORD')}`,");
  if (headers.length) options.push('  headers: {', ...headers, '  },');
  if (r.body?.form) {
    const cls = isMultipart(r) ? 'FormData' : 'URLSearchParams';
    before.push(`const form = new ${cls}();`, ...r.body.form.map((f) => `form.append(${js(f.name)}, ${f.file ? 'fileInput.files[0]' : js(f.value)});`), '');
    options.push('  body: form,');
  } else if (isJson(r)) options.push(`  body: JSON.stringify(${indent(r.body!.example!, '  ')}),`);
  else if (r.body?.example) options.push(`  body: ${js(r.body.example)},`);
  const call = `fetch(${js(sampleUrl(r))}${options.length ? `, {\n${options.join('\n')}\n}` : ''})`;
  const json = r.responses.some((x) => /json/i.test(x.contentType ?? ''));
  const read = r.method === 'HEAD' ? 'response.status' : json ? 'await response.json()' : 'await response.text()';
  return [...before, `const response = await ${call};`, `console.log(${read});`].join('\n');
};

const py = (s: string) => JSON.stringify(s);
const pyValue = (v: unknown, pad = ''): string => {
  if (v === null || v === undefined) return 'None';
  if (typeof v === 'boolean') return v ? 'True' : 'False';
  if (typeof v === 'number') return String(v);
  if (typeof v === 'string') return py(v);
  const inner = `${pad}    `;
  if (Array.isArray(v)) return v.length ? `[\n${v.map((x) => `${inner}${pyValue(x, inner)},`).join('\n')}\n${pad}]` : '[]';
  const entries = Object.entries(v as Record<string, unknown>);
  return entries.length ? `{\n${entries.map(([k, x]) => `${inner}${py(k)}: ${pyValue(x, inner)},`).join('\n')}\n${pad}}` : '{}';
};

const python = (r: DocsRequest): string => {
  const args = [`    ${py(sampleUrl(r))},`];
  let headers = headersOf(r);
  if (r.auth?.type === 'basic') args.push('    auth=("YOUR_USERNAME", "YOUR_PASSWORD"),');
  let body: string | undefined;
  if (r.body?.form) {
    const files = r.body.form.filter((f) => f.file);
    const fields = r.body.form.filter((f) => !f.file);
    if (fields.length) body = `    data=${pyValue(Object.fromEntries(fields.map((f) => [f.name, f.value])), '    ')},`;
    if (files.length) body = `${body ? `${body}\n` : ''}    files={${files.map((f) => `${py(f.name)}: open(${py(f.value)}, "rb")`).join(', ')}},`;
  } else if (isJson(r)) {
    try {
      body = `    json=${pyValue(JSON.parse(r.body!.example!), '    ')},`;
      headers = headers.filter(([k, v]) => !(k === 'Content-Type' && v === 'application/json'));
    } catch {
      body = `    data=${py(r.body!.example!)},`;
    }
  } else if (r.body?.example) body = `    data=${py(r.body.example)},`;
  if (headers.length) args.push(`    headers=${pyValue(Object.fromEntries(headers), '    ')},`);
  if (body) args.push(body);
  if (r.protocol === 'sse') args.push('    stream=True,');
  const json = r.responses.some((x) => /json/i.test(x.contentType ?? ''));
  const read = r.protocol === 'sse' ? 'for line in response.iter_lines():\n    print(line.decode())' : r.method === 'HEAD' ? 'print(response.status_code)' : json ? 'print(response.json())' : 'print(response.text)';
  return `import requests\n\nresponse = requests.${r.method.toLowerCase()}(\n${args.join('\n')}\n)\n${read}`;
};

/** Samples in tab order. WebSockets only have a JavaScript one. */
export const samplesFor = (r: DocsRequest): { id: SampleLanguage; label: string; code: string }[] => {
  const make = { curl, javascript, python };
  return SAMPLE_LANGUAGES.filter((l) => r.protocol !== 'ws' || l.id === 'javascript').map((l) => ({ ...l, code: make[l.id](r) }));
};
