import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { RequestNode } from '../../src/types';
import { UsageError } from './errors';
import { findEnvironment, loadWorkspace, parseVarOverrides, resolveVariables } from './load';
import { indexRequests, selectFlows, selectRequests } from './select';
import { loadRows, runFlow, runRequests, type CaseResult } from './run';
import { loadContract, makeContractCheck } from './contract';
import { makeColors, prettyStream, prettySummary, summarize, succeeded, toJUnit, toJson } from './report';

declare const __SMARTREQ_VERSION__: string;
const VERSION = typeof __SMARTREQ_VERSION__ === 'string' ? __SMARTREQ_VERSION__ : 'dev';

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  color: boolean;
  env: NodeJS.ProcessEnv;
}

const HELP = `SmartReq CLI ${VERSION}: run SmartReq collections, flows and data-driven tests from a terminal or CI.

Usage
  smartreq run   <folder> [selector...] [options]   Run collections, folders or single requests in order
  smartreq bulk  <folder> <selector> --data <file>   Run a request (or folder) once per data row, in parallel
  smartreq flow  <folder> [flow name...] [options]   Run flows, passing values from step to step
  smartreq list  <folder>                            Show the collections, flows and environments in a folder

<folder> is a workspace saved with "Save to a folder (Git)" in the app (it has a smartreq.json).
A selector is a path of names: "Users", "Users/Admin" or "Users/Admin/Delete user". Matching ignores case.

Options
  -e, --env <name>          Environment to use (globals always apply)
  -v, --var <NAME=value>    Set a variable; repeatable. "--var NAME" reads $NAME from the shell,
                            which is how CI secrets get in (secret values aren't committed)
  -d, --data <file>         CSV (with a header row) or JSON array: run once per row
  -c, --concurrency <n>     Data rows in flight at once (bulk default 5, run default 1)
      --delay <ms>          Pause between requests
      --timeout <ms>        Per-request timeout (default: each request's own setting, 30s)
      --bail                Stop at the first failure
      --junit <file>        Write a JUnit XML report
      --json <file>         Write a JSON report with full responses
      --contract <spec>     Check responses against an OpenAPI/Swagger file or URL. Collections
                            with a spec attached in the app are checked automatically
      --no-contract         Skip contract checks
  -q, --quiet               Only print the summary
      --no-color            Plain output (also honours NO_COLOR)
  -h, --help                Show this help
      --version             Print the version

Exit codes: 0 all passed, 1 something failed, 2 bad arguments or an unreadable workspace.
A request fails on a network error or pre-request script error. Without tests it also fails on a
4xx/5xx status; with tests, the tests decide (so "expect 404" cases can pass).`;

const OPTIONS = {
  env: { type: 'string', short: 'e' },
  var: { type: 'string', short: 'v', multiple: true },
  data: { type: 'string', short: 'd' },
  concurrency: { type: 'string', short: 'c' },
  delay: { type: 'string' },
  timeout: { type: 'string' },
  bail: { type: 'boolean' },
  junit: { type: 'string' },
  json: { type: 'string' },
  contract: { type: 'string' },
  'no-contract': { type: 'boolean' },
  quiet: { type: 'boolean', short: 'q' },
  'no-color': { type: 'boolean' },
  help: { type: 'boolean', short: 'h' },
  version: { type: 'boolean' },
} as const;

const int = (value: string | undefined, flag: string, min: number): number | undefined => {
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!Number.isInteger(n) || n < min) throw new UsageError(`--${flag} must be a whole number of at least ${min} (got "${value}").`);
  return n;
};

const writeReport = async (path: string, content: string) => {
  const full = resolve(path);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content, 'utf8');
};

const listWorkspace = (ws: Awaited<ReturnType<typeof loadWorkspace>>['workspace'], io: Io) => {
  const c = makeColors(io.color);
  const tree = (nodes: RequestNode[], indent: string) => {
    for (const n of nodes) {
      if (n.type === 'folder') {
        io.out(`${indent}${c.bold(n.name)}/`);
        tree(n.children, `${indent}  `);
      } else io.out(`${indent}${c.dim(n.request.method.padEnd(6))} ${n.name}`);
    }
  };
  io.out(c.bold(`Collections (${ws.collections.length})`));
  ws.collections.forEach((col) => {
    io.out(`  ${c.cyan(col.name)}`);
    tree(col.children, '    ');
  });
  io.out(`\n${c.bold(`Flows (${(ws.flows ?? []).length})`)}`);
  (ws.flows ?? []).forEach((f) => io.out(`  ${f.name} ${c.dim(`(${f.nodes.length} step${f.nodes.length === 1 ? '' : 's'})`)}`));
  io.out(`\n${c.bold(`Environments (${ws.environments.length})`)}`);
  ws.environments.forEach((e) => io.out(`  ${e.name} ${c.dim(`(${e.variables.length} variables)`)}`));
};

export const main = async (argv: string[], io: Io): Promise<number> => {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: OPTIONS, allowPositionals: true, strict: true });
  } catch (e) {
    io.err(`${(e as Error).message}\nRun "smartreq --help" for usage.`);
    return 2;
  }
  const { values: o, positionals } = parsed;
  if (o.version) {
    io.out(VERSION);
    return 0;
  }
  const [command, folder, ...rest] = positionals;
  if (o.help || !command || command === 'help') {
    io.out(HELP);
    return 0;
  }
  const color = io.color && !o['no-color'] && !io.env.NO_COLOR;
  const c = makeColors(color);

  try {
    if (!['run', 'bulk', 'flow', 'list'].includes(command)) throw new UsageError(`Unknown command "${command}". Use run, bulk, flow or list.`);
    if (!folder) throw new UsageError(`"smartreq ${command}" needs the workspace folder, e.g. smartreq ${command} ./api-tests`);

    const loaded = await loadWorkspace(folder);
    const ws = loaded.workspace;
    for (const w of loaded.warnings) io.err(c.yellow(`! Skipped ${w}`));
    if (command === 'list') {
      listWorkspace(ws, { ...io, color });
      return 0;
    }

    const env = o.env ? findEnvironment(ws, o.env) : null;
    const { variables, missingSecrets } = resolveVariables(ws, env, parseVarOverrides(o.var ?? [], io.env));
    if (missingSecrets.length) {
      io.err(c.yellow(`! ${missingSecrets.join(', ')} ${missingSecrets.length === 1 ? 'has' : 'have'} no value (secret values aren't committed). Pass --var NAME=value, or --var NAME to read it from the shell.`));
    }
    const timeoutMs = int(o.timeout, 'timeout', 0);
    const delayMs = int(o.delay, 'delay', 0);
    const concurrency = int(o.concurrency, 'concurrency', 1);
    if (command === 'bulk' && !o.data) throw new UsageError('"smartreq bulk" needs --data <file.csv|file.json>.');
    if (command === 'bulk' && !rest.length) throw new UsageError('"smartreq bulk" needs a selector: the request or folder to run per row.');
    if (command === 'flow' && o.data) throw new UsageError('--data is for run and bulk; flows run once.');
    const rows = o.data ? await loadRows(o.data) : undefined;
    if (rows && !rows.length) throw new UsageError(`${o.data} has no data rows.`);

    const stream = o.quiet ? undefined : prettyStream(io.out, c);
    const started = Date.now();
    let results: CaseResult[];
    const contract = o['no-contract'] ? undefined : makeContractCheck(ws, o.contract ? await loadContract(o.contract) : undefined);
    const common = { variables, timeoutMs, delayMs, bail: !!o.bail, keepResponses: !!o.json, onResult: stream, contract };
    if (command === 'flow') {
      const flows = selectFlows(ws, rest);
      const byId = indexRequests(ws);
      results = [];
      for (const flow of flows) results.push(...(await runFlow(flow, (id) => byId.get(id), common)));
    } else {
      const selected = selectRequests(ws, rest);
      results = await runRequests(selected, { ...common, rows, concurrency: concurrency ?? (command === 'bulk' ? 5 : 1) });
    }
    const summary = summarize(results, Date.now() - started);
    io.out(prettySummary(summary, c));

    const meta = { version: VERSION, command, workspace: ws.name, environment: env?.name ?? null, startedAt: new Date(started).toISOString() };
    if (o.junit) await writeReport(o.junit, toJUnit(results, ws.name, new Date(started)));
    if (o.json) await writeReport(o.json, toJson(results, summary, meta));
    return succeeded(summary) ? 0 : 1;
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(c.red(e.message));
      return 2;
    }
    io.err(c.red(`Unexpected error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`));
    return 2;
  }
};
