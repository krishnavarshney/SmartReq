// Bundle the CLI (and the app's request engine it imports) into one dependency-free file.
import { build } from 'esbuild';
import { chmod, readFile } from 'node:fs/promises';

const pkg = JSON.parse(await readFile(new URL('../cli/package.json', import.meta.url), 'utf8'));
const outfile = new URL('../cli/dist/smartreq.mjs', import.meta.url).pathname;

await build({
  entryPoints: [new URL('../cli/src/bin.ts', import.meta.url).pathname],
  outfile,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  // CommonJS dependencies (swagger-parser) call require() for Node built-ins; give the ESM bundle one.
  banner: { js: "#!/usr/bin/env node\nimport { createRequire as __smartreqCreateRequire } from 'node:module';\nconst require = __smartreqCreateRequire(import.meta.url);" },
  define: { __SMARTREQ_VERSION__: JSON.stringify(pkg.version) },
  legalComments: 'none',
  logLevel: 'warning',
});
await chmod(outfile, 0o755);
console.log(`Built ${outfile}`);
