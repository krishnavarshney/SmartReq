// Bundle the CLI (and the app's request engine it imports) into one dependency-free file,
// plus the files the npm package needs next to it: LICENSE and THIRD_PARTY_NOTICES.md.
import { build } from 'esbuild';
import { chmod, copyFile, readFile, readdir, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cliDir = join(root, 'cli');
const pkg = JSON.parse(await readFile(join(cliDir, 'package.json'), 'utf8'));
const outfile = join(cliDir, 'dist', 'smartreq.mjs');

// "smartreq docs" writes a stylesheet, scripts and fonts into the sites it makes. They're imported
// with Vite's ?raw (text) and ?inline (data URL) suffixes, which esbuild doesn't know.
const docsAssets = {
  name: 'docs-assets',
  setup(b) {
    b.onResolve({ filter: /\?(raw|inline)$/ }, ({ path, resolveDir }) => ({ 
      // Relative, because the path ends up in a comment in the bundle.
      path: relative(root, join(resolveDir, path.replace(/\?.*$/, ''))).split(sep).join('/'),
      namespace: path.endsWith('?raw') ? 'docs-raw' : 'docs-inline',
    }));
    b.onLoad({ filter: /.*/, namespace: 'docs-raw' }, async ({ path }) => ({ contents: await readFile(join(root, path), 'utf8'), loader: 'text' }));
    b.onLoad({ filter: /.*/, namespace: 'docs-inline' }, async ({ path }) => ({ contents: await readFile(join(root, path)), loader: 'dataurl' }));
  },
};

const result = await build({
  absWorkingDir: root,
  entryPoints: [join(cliDir, 'src', 'bin.ts')],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  metafile: true,
  // CommonJS dependencies (swagger-parser) call require() for Node built-ins; give the ESM bundle one.
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __smartreqCreateRequire } from 'node:module';\nconst require = __smartreqCreateRequire(import.meta.url);" },
  define: { __SMARTREQ_VERSION__: JSON.stringify(pkg.version) },
  // Licence texts of bundled packages go in THIRD_PARTY_NOTICES.md instead (see below).
  legalComments: 'none',
  logLevel: 'warning',
  plugins: [docsAssets],
});
await chmod(outfile, 0o755);

// npm only ships a licence file from the package's own folder, not the repo root.
await copyFile(join(root, 'LICENSE'), join(cliDir, 'LICENSE'));

// Every npm package that ended up in the bundle, with its licence text. MIT, BSD and ISC
// require the notice to travel with copies of the code, and the bundle is a copy.
const packageDirs = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
  const parts = input.replace(/^docs-\w+:/, '').split(/[\\/]/);
  const at = parts.lastIndexOf('node_modules');
  if (at === -1) continue;
  const nameParts = parts[at + 1].startsWith('@') ? 2 : 1;
  packageDirs.add(join(root, ...parts.slice(0, at + 1 + nameParts)));
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.(md|txt|markdown))?$/i;
const entries = [];
const missing = [];
for (const dir of [...packageDirs].sort()) {
  const meta = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  const files = (await readdir(dir)).filter((f) => LICENSE_FILE.test(f)).sort();
  const texts = await Promise.all(files.map((f) => readFile(join(dir, f), 'utf8')));
  const license = typeof meta.license === 'string' ? meta.license : meta.license?.type ?? 'UNKNOWN';
  if (!texts.length) missing.push(`${meta.name} (${license})`);
  entries.push(
    `## ${meta.name}@${meta.version}\n\nLicense: ${license}${meta.repository ? `\nRepository: ${typeof meta.repository === 'string' ? meta.repository : meta.repository.url}` : ''}\n\n` +
      (texts.length ? texts.map((t) => '```text\n' + t.trim().replace(/```/g, "'''") + '\n```').join('\n\n') : `No licence file is included in this package; its declared licence is ${license}.`)
  );
}
await writeFile(
  join(cliDir, 'THIRD_PARTY_NOTICES.md'),
  `# Third-party notices\n\n\`dist/smartreq.mjs\` bundles the following ${entries.length} packages. Their licences are reproduced below.\n\n${entries.join('\n\n')}\n`
);

console.log(`Built ${relative(root, outfile).split(sep).join('/')} with ${entries.length} bundled packages${missing.length ? ` (no licence file in: ${missing.join(', ')})` : ''}`);
