// Bundle the CLI (and the app's request engine it imports) into dependency-free files: smartreq.mjs,
// and mcp.mjs, which only `smartreq mcp` loads because the MCP SDK would double the first one. Plus the files the npm package needs next to it: LICENSE and THIRD_PARTY_NOTICES.md.
import { build } from 'esbuild';
import { chmod, copyFile, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
const cliDir = join(root, 'cli');
const pkg = JSON.parse(await readFile(join(cliDir, 'package.json'), 'utf8'));
// Tests build a copy of the package somewhere else, so they never race with a real build.
const packageDir = process.env.SMARTREQ_BUILD_DIR || cliDir;
const outdir = join(packageDir, 'dist');

/** The command imports ../mcp/server, which is the source file in tests and ./mcp.mjs once built. */
const mcpBundle = {
  name: 'mcp-bundle',
  setup(b) {
    b.onResolve({ filter: /\/mcp\/server$/ }, (args) => (args.kind === 'dynamic-import' ? { path: './mcp.mjs', external: true } : undefined));
  },
};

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
  entryPoints: { smartreq: join(cliDir, 'src', 'bin.ts'), mcp: join(cliDir, 'src', 'mcp', 'server.ts') },
  outdir,
  outExtension: { '.js': '.mjs' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  metafile: true,
  // CommonJS dependencies (swagger-parser) call require() for Node built-ins; give the ESM bundle one.
  banner: { js: "import { createRequire as __smartreqCreateRequire } from 'node:module';\nconst require = __smartreqCreateRequire(import.meta.url);" },
  define: { __SMARTREQ_VERSION__: JSON.stringify(pkg.version) },
  // Licence texts of bundled packages go in THIRD_PARTY_NOTICES.md instead (see below).
  legalComments: 'none',
  logLevel: 'warning',
  plugins: [mcpBundle, docsAssets],
});
const outfile = join(outdir, 'smartreq.mjs');
await writeFile(outfile, `#!/usr/bin/env node\n${await readFile(outfile, 'utf8')}`);
await chmod(outfile, 0o755);

// npm only ships a licence file from the package's own folder, not the repo root.
await copyFile(join(root, 'LICENSE'), join(packageDir, 'LICENSE'));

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

// The MCP SDK ships other packages inside its own files, marked with "#region" comments. They're
// copied into our bundle too, so they need their notices.
const inlined = new Set();
for (const input of Object.keys(result.metafile.inputs)) {
  if (!input.includes('node_modules/@modelcontextprotocol/')) continue;
  for (const m of (await readFile(join(root, input), 'utf8')).matchAll(/^\/\/#region .*node_modules\/((?:@[^/\s]+\/)?[^/\s]+)\//gm)) inlined.add(m[1]);
}

const LICENSE_FILE = /^(licen[cs]e|copying|notice)(\.(md|txt|markdown))?$/i;
const entries = [];
const missing = [];
const readPackage = async (dir) => {
  const meta = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  const files = (await readdir(dir)).filter((f) => LICENSE_FILE.test(f)).sort();
  const texts = await Promise.all(files.map((f) => readFile(join(dir, f), 'utf8')));
  return { meta, texts, license: typeof meta.license === 'string' ? meta.license : meta.license?.type ?? 'UNKNOWN' };
};
const licenceText = (texts, license) =>
  texts.length ? texts.map((t) => '```text\n' + t.trim().replace(/```/g, "'''") + '\n```').join('\n\n') : `No licence file is included in this package; its declared licence is ${license}.`;
for (const dir of [...packageDirs].sort()) {
  const { meta, texts, license } = await readPackage(dir);
  if (!texts.length) missing.push(`${meta.name} (${license})`);
  entries.push(
    `## ${meta.name}@${meta.version}\n\nLicense: ${license}${meta.repository ? `\nRepository: ${typeof meta.repository === 'string' ? meta.repository : meta.repository.url}` : ''}\n\n${licenceText(texts, license)}`
  );
}
for (const name of [...inlined].sort()) {
  const dir = join(root, 'node_modules', ...name.split('/'));
  const found = await readPackage(dir).catch(() => null);
  if (!found?.texts.length) missing.push(`${name} (inside the MCP SDK)`);
  entries.push(
    `## ${name} (inside @modelcontextprotocol/server)\n\n` +
      (found ? `License: ${found.license}\n\n${licenceText(found.texts, found.license)}` : `This package isn't installed separately, so its licence text isn't here. See https://www.npmjs.com/package/${name}.`)
  );
}
await writeFile(
  join(packageDir, 'THIRD_PARTY_NOTICES.md'),
  `# Third-party notices\n\n\`dist/smartreq.mjs\` and \`dist/mcp.mjs\` bundle the following ${entries.length} packages. Their licences are reproduced below.\n\n${entries.join('\n\n')}\n`
);

const size = async (file) => `${relative(root, file).split(sep).join('/')} (${(await stat(file)).size.toLocaleString('en-US')} bytes)`;
console.log(`Built ${await size(outfile)} and ${await size(join(outdir, 'mcp.mjs'))} with ${entries.length} bundled packages${missing.length ? ` (no licence file in: ${missing.join(', ')})` : ''}`);
