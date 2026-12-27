/** The search index: one row per request, loaded by the page the first time someone searches. */
import { plainText } from './richText';
import type { DocsField, DocsModel } from './types';

/** [page, name, method, path, folder, field names, description] */
export type SearchRow = [string, string, string, string, string, string, string];

const names = (fields: DocsField[], out: Set<string>) => {
  for (const f of fields) {
    out.add(f.name);
    names(f.children ?? [], out);
    f.variants?.forEach((v) => names(v.children, out));
  }
  return out;
};

export const searchRows = (model: DocsModel): SearchRow[] => {
  const groups = new Map(model.groups.map((g) => [g.slug, g.name]));
  return model.requests.map((r) => {
    const found = names([...r.params, ...(r.body?.fields ?? []), ...r.responses.flatMap((x) => x.fields)], new Set());
    return [r.slug, r.name, r.method, r.path, groups.get(r.group) ?? '', [...found].join(' '), plainText(r.description, 200, true)];
  });
};

/** A script, not JSON: pages opened from a disk can't fetch files, but they can load scripts. */
export const searchScript = (model: DocsModel): string =>
  `window.docsSearch=${JSON.stringify(searchRows(model)).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')};\n`;
