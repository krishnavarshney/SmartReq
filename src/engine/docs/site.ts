/** All files of a docs site. Pure: the same model and assets always give the same bytes. */
import type { DocsChanges } from './changes';
import { htmlPages, iconSvg } from './html';
import { changesMarkdown, llmsText, requestMarkdown } from './markdown';
import { searchScript } from './search';
import type { DocsModel, DocsSpec } from './types';

export interface SiteAssets {
  css: string;
  script: string;
  themeScript: string;
  /** By file name. */
  fonts: Record<string, Uint8Array>;
  fontLicense: string;
}

export type SiteFiles = Record<string, string | Uint8Array>;

/** Lists the files of a build, so the next one knows which are its own to replace or remove. */
export const MANIFEST = '.smartreq-docs.json';

export const buildSite = (input: { model: DocsModel; specs: DocsSpec[]; changes?: DocsChanges }, assets: SiteAssets): SiteFiles => {
  const { model, specs, changes } = input;
  const json = (v: unknown) => `${JSON.stringify(v, null, 2)}\n`;
  const files: SiteFiles = {
    ...htmlPages(input),
    ...Object.fromEntries(model.requests.map((r) => [`${r.slug}.md`, requestMarkdown(r)])),
    ...(changes ? { 'changes.md': changesMarkdown(changes) } : {}),
    'llms.txt': llmsText(model, specs, changes),
    'docs.json': `${JSON.stringify(model)}\n`,
    ...Object.fromEntries(specs.map((s) => [s.path, json(s.document)])),
    'assets/site.css': assets.css,
    'assets/site.js': assets.script,
    'assets/theme.js': assets.themeScript,
    'assets/search.js': searchScript(model),
    'assets/icon.svg': iconSvg(model.title),
    ...Object.fromEntries(Object.entries(assets.fonts).map(([name, bytes]) => [`assets/${name}`, bytes])),
    'assets/fonts-license.txt': assets.fontLicense,
    // GitHub Pages would otherwise turn the Markdown files into HTML ones.
    '.nojekyll': '',
  };
  files[MANIFEST] = json({ generator: 'smartreq docs', files: Object.keys(files).sort() });
  return files;
};

/* ------------------------------------------------------------------ */
/* Writing over an earlier build                                       */
/* ------------------------------------------------------------------ */

export interface OutputPlan {
  /** Files of the last build that this one doesn't have. */
  remove: string[];
  /** Why the folder can't be used. */
  refuse?: string;
}

const safePath = (p: unknown): p is string => typeof p === 'string' && !!p && !/^[/\\]|\\|^[a-z]:/i.test(p) && !p.split('/').some((s) => s === '..' || s === '.' || s === '');

/**
 * Decide what may happen in the output folder. Only files the last build listed are replaced or
 * removed; a CNAME, a README or anything else someone added stays.
 * @param existing Every file in the folder.
 * @param manifest Text of its MANIFEST, if there is one.
 */
export const planOutput = (existing: string[], manifest: string | undefined, next: SiteFiles): OutputPlan => {
  // Things that are there without anyone putting them there.
  const present = existing.filter((p) => !/(^|\/)(\.DS_Store|Thumbs\.db)$/.test(p) && !/^\.git(\/|$)/.test(p));
  if (!present.length) return { remove: [] };
  let own: string[] | undefined;
  try {
    const m = JSON.parse(manifest ?? '') as { generator?: unknown; files?: unknown };
    if (m.generator === 'smartreq docs' && Array.isArray(m.files)) own = m.files.filter(safePath);
  } catch {
    own = undefined;
  }
  if (!own) return { remove: [], refuse: "isn't empty, and SmartReq didn't make what's in it. Choose an empty folder, or one with an earlier build of these docs" };
  const mine = new Set([...own, MANIFEST]);
  const here = new Set(present);
  // A file, or a link to another folder, where this build needs a folder also counts.
  const blocked = (p: string) => p.split('/').slice(0, -1).map((_, i, parts) => parts.slice(0, i + 1).join('/')).find((d) => here.has(d));
  const taken = [...new Set(Object.keys(next).flatMap((p) => (here.has(p) && !mine.has(p) ? [p] : blocked(p) ?? [])))];
  if (taken.length) return { remove: [], refuse: `has ${taken.slice(0, 3).join(', ')}${taken.length > 3 ? ` and ${taken.length - 3} more` : ''}, which the last build didn't make and this one would replace. Move ${taken.length === 1 ? 'it' : 'them'} first` };
  return { remove: own.filter((p) => !(p in next) && here.has(p)).sort() };
};
