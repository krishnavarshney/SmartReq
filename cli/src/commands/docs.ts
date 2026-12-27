/** `smartreq docs`: write a workspace's API docs as a static site. */
import { mkdir, readdir, readFile, rm, rmdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { siteAssets } from '../../../src/engine/docs/assets';
import { compareDocs, hasChanges, readEarlierDocs } from '../../../src/engine/docs/changes';
import { readReport } from '../../../src/engine/docs/checks';
import { buildDocs, type DocsBuild } from '../../../src/engine/docs/model';
import { buildSite, MANIFEST, planOutput, type SiteFiles } from '../../../src/engine/docs/site';
import type { DocsModel } from '../../../src/engine/docs/types';
import { flag, list, text, type Command, type CommandContext } from '../command';
import { UsageError } from '../errors';
import { findEnvironment, loadWorkspace, parseVarOverrides } from '../load';
import { selectRequests } from '../select';

const MAX_DOWNLOAD = 50 * 1024 * 1024;
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e));

const readJson = async (path: string, option: string): Promise<unknown> => {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch {
    throw new UsageError(`${option}: can't read ${path}. Check the path.`);
  }
  try {
    return JSON.parse(raw);
  } catch {
    throw new UsageError(`${option}: ${path} isn't valid JSON.`);
  }
};

/** An earlier build: its folder, its docs.json (or a file next to that), or where it's published. */
const loadEarlier = async (source: string, signal?: AbortSignal): Promise<DocsModel> => {
  let raw: unknown;
  if (/^https?:\/\//i.test(source)) {
    const url = new URL(source);
    url.hash = '';
    url.search = '';
    if (!url.pathname.endsWith('/docs.json')) url.pathname = `${/\.(json|html)$/.test(url.pathname) ? url.pathname.replace(/[^/]*$/, '') : url.pathname.replace(/\/?$/, '/')}docs.json`;
    const shown = `${url.origin}${url.pathname}`;
    try {
      const res = await fetch(url, { signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(signal ? [signal] : [])]) });
      if (!res.ok) throw new Error(`it answered ${res.status}`);
      const body = await res.text();
      if (body.length > MAX_DOWNLOAD) throw new Error('the file is over 50 MB');
      raw = JSON.parse(body);
    } catch (e) {
      throw new UsageError(`--changes-from: can't read ${shown} (${e instanceof SyntaxError ? "it isn't JSON" : reason(e)}).`);
    }
  } else {
    const info = await stat(source).catch(() => undefined);
    if (!info) throw new UsageError(`--changes-from: ${source} doesn't exist. Point it at the folder of an earlier build.`);
    raw = await readJson(info.isDirectory() ? join(source, 'docs.json') : /(^|[\\/])docs[^\\/]*\.json$/.test(source) ? source : join(dirname(source), 'docs.json'), '--changes-from');
  }
  try {
    return readEarlierDocs(raw);
  } catch (e) {
    throw new UsageError(`--changes-from: ${source} can't be used. ${reason(e)}`);
  }
};

/** Every file below a folder, with "/" separators. Links are listed, never followed. */
const listFiles = async (root: string): Promise<string[]> => {
  const out: string[] = [];
  const walk = async (dir: string) => {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (dir !== root || entry.name !== '.git') await walk(full);
      } else out.push(relative(root, full).split(sep).join('/'));
    }
  };
  try {
    await walk(root);
  } catch (e) {
    if ((e as { code?: string }).code !== 'ENOENT') throw e;
  }
  return out;
};

const writeSite = async (root: string, files: SiteFiles, remove: string[]) => {
  for (const path of remove) {
    await rm(join(root, path), { force: true });
    // Tidy folders this leaves empty; rmdir refuses the ones that aren't.
    for (let dir = dirname(path); dir !== '.'; dir = dirname(dir)) if (!(await rmdir(join(root, dir)).then(() => true, () => false))) break;
  }
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    await mkdir(dirname(full), { recursive: true });
    // Unchanged files keep their date, so only real changes upload.
    const next = typeof content === 'string' ? Buffer.from(content) : Buffer.from(content);
    const now = await readFile(full).catch(() => undefined);
    if (!now?.equals(next)) await writeFile(full, next);
  }
};

const printSummary = ({ summary }: DocsBuild, { io, c, o }: CommandContext) => {
  const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
  if (!flag(o, 'quiet')) {
    const block = (title: string, rows: string[]) => {
      if (!rows.length) return;
      io.out(`\n${c.bold(title)}`);
      rows.slice(0, 20).forEach((r) => io.out(`  ${r}`));
      if (rows.length > 20) io.out(c.dim(`  and ${rows.length - 20} more`));
    };
    io.out(`${c.bold('Will be public')}  ${plural(summary.requests, 'request')} at ${summary.bases.join(', ') || 'no address'}`);
    block('Values', summary.values.map((v) => `${v.name}: ${v.value} ${c.dim(`(${v.where})`)}`));
    block('Examples', summary.examples.map((e) => `${e.where}: ${e.name}${e.redacted ? c.dim(' (secrets removed)') : ''}`));
    block('Left out', summary.hidden);
  }
  if (summary.warnings.length) io.err('');
  summary.warnings.forEach((w) => io.err(c.yellow(`! ${w}`)));
};

export const docsCommand: Command = {
  name: 'docs',
  usage: [['smartreq docs  <folder> [selector...] -o <dir>', 'Write API docs as a static website']],
  help: `  -o, --output <dir>        Folder to write the site to: empty, or an earlier build of these docs
      --dry-run             Show what would be public, and write nothing
      --title <text>        Site title (default: the workspace or collection name)
  -e, --env <name>          Publish this environment's address. Without it the docs show the
                            variable's name, such as {{baseUrl}}. No other value is ever published
      --results <file>      Show when each request was last checked, from "smartreq run --json"
      --changes-from <src>  Add a "What changed" page. Takes the folder or address of an earlier build
      --include-examples    Publish saved responses, with secrets removed (off by default)
      --try-it              Let readers send requests from the page (needs an address)
      --allow-protected     Offer --try-it for POST, PUT, PATCH and DELETE on a protected environment
  Turn off "Publish in docs" on a request or folder in the app to leave it out.`,
  options: {
    output: { type: 'string', short: 'o' },
    'dry-run': { type: 'boolean' },
    title: { type: 'string' },
    results: { type: 'string' },
    'changes-from': { type: 'string' },
    'include-examples': { type: 'boolean' },
    'try-it': { type: 'boolean' },
  },
  run: async (ctx) => {
    const { args, o, io, c } = ctx;
    const [folder, ...selectors] = args;
    if (!folder) throw new UsageError('Say which workspace folder to document: smartreq docs <folder> -o <dir>.');
    const dry = flag(o, 'dry-run');
    const output = text(o, 'output');
    if (!output && !dry) throw new UsageError('Add -o <dir> to say where the site goes, or --dry-run to see what would be public.');

    const { workspace, warnings, root } = await loadWorkspace(folder);
    warnings.forEach((w) => io.err(c.yellow(`! Skipped ${w}`)));
    const target = output ? resolve(output) : undefined;
    if (target && (target === root || root.startsWith(target + sep))) throw new UsageError(`-o ${output} holds the workspace itself. Choose another folder.`);

    const only = selectors.length ? new Set(selectRequests(workspace, selectors).map((s) => s.item.id)) : undefined;
    const envName = text(o, 'env');
    const environment = envName ? findEnvironment(workspace, envName) : null;
    const results = text(o, 'results');
    let report;
    if (results) {
      const raw = await readJson(results, '--results');
      try {
        report = readReport(raw);
      } catch (e) {
        throw new UsageError(`--results: ${results} can't be used. ${reason(e)}`);
      }
    }
    const from = text(o, 'changes-from');
    const earlier = from ? await loadEarlier(from, io.signal) : undefined;

    const build = await buildDocs(workspace, {
      only,
      title: text(o, 'title'),
      environment,
      overrides: parseVarOverrides(list(o, 'var'), io.env),
      includeExamples: flag(o, 'include-examples'),
      tryIt: flag(o, 'try-it'),
      allowProtected: flag(o, 'allow-protected'),
      report,
    });
    if (!build.model.requests.length) throw new UsageError('There is nothing to publish: every selected request is left out of the docs, or there are none.');
    const changes = earlier ? compareDocs(earlier, build.model) : undefined;
    const files = buildSite({ model: build.model, specs: build.specs, changes }, siteAssets());

    const existing = target ? await listFiles(target) : [];
    const plan = target ? planOutput(existing, await readFile(join(target, MANIFEST), 'utf8').catch(() => undefined), files) : { remove: [] };
    if (plan.refuse) throw new UsageError(`${output} ${plan.refuse}.`);

    printSummary(build, ctx);
    if (changes && hasChanges(changes)) io.out(`\n${c.bold('Changes')}  ${changes.added.length} added, ${changes.changed.length} changed, ${changes.removed.length} no longer documented`);
    if (io.signal?.aborted) throw new UsageError('Stopped before anything was written.');
    if (dry || !target) {
      io.out(`\nNothing was written. ${Object.keys(files).length} files would be${output ? ` in ${output}` : ''}.`);
      return 0;
    }
    try {
      await writeSite(target, files, plan.remove);
    } catch (e) {
      throw new UsageError(`Couldn't write to ${output}: ${reason(e)}.`);
    }
    io.out(`\n${c.green('✓')} Wrote ${Object.keys(files).length} files. Open ${join(output!, 'index.html')}`);
    return 0;
  },
};
