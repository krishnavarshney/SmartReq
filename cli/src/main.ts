import { appendFile, mkdir, stat, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import type { AuthDetails, KeyValueItem, RequestNode } from '../../src/types';
import { UsageError } from './errors';
import { findEnvironment, loadWorkspace, parseVarOverrides, resolveVariables } from './load';
import { indexRequests, selectFlows, selectRequests, type SelectedRequest } from './select';
import { applyScope, scopeOf } from '../../src/utils/collection';
import { collectSecrets, makeRedactor, type Redactor } from '../../src/utils/redact';
import { loadRows, runFlow, runRequests, type CaseResult } from './run';
import { loadContract, makeContractCheck } from './contract';
import { makeColors, prettyStream, prettySummary, summarize, succeeded, toJUnit, toJson, type Colors, type Summary } from './report';
import { applyBaseline, compareWithBaseline, loadBaseline, type BaselineReport } from './baseline';
import { snapshotRun, type SnapshotRun } from './snapshots';
import { evaluateThreshold, parseDuration, parseThreshold, runLoad, type LoadStats, type Threshold } from './loadtest';
import { COMMENT_LIMIT, updateComment } from './comment';
import { SUMMARY_LIMIT, toMarkdown } from './summary';
import { ciRunUrl, sendNotification, type Notification } from './notify';
import { routesFromExamples, routesFromSpec, startMock, type Route } from './mock';
import { DEFAULT_ALLOWED_ORIGINS, generateToken, normalizeOrigin, startAgent } from './agent';
import { AGENT_DEFAULT_MAX_BODY, AGENT_DEFAULT_PORT } from '../../src/agent/protocol';

import { createGuard, named } from './context';
import type { Command, OptionValues } from './command';
import { ciCommand } from './commands/ci';
import { compareCommand } from './commands/compare';
import { docsCommand } from './commands/docs';
import { fuzzCommand } from './commands/fuzz';
import { mcpCommand } from './commands/mcp';

/** Commands with their own file. The rest are handled in main() below. */
const COMMANDS: Command[] = [compareCommand, fuzzCommand, docsCommand, ciCommand, mcpCommand];

declare const __SMARTREQ_VERSION__: string;
const VERSION = typeof __SMARTREQ_VERSION__ === 'string' ? __SMARTREQ_VERSION__ : 'dev';

export interface Io {
  out: (line: string) => void;
  err: (line: string) => void;
  color: boolean;
  env: NodeJS.ProcessEnv;
  /** Stops long-running commands (mock) in tests. */
  signal?: AbortSignal;
}

const HELP = `SmartReq CLI ${VERSION}: run SmartReq collections, flows and data-driven tests from a terminal or CI.

Usage
  smartreq run   <folder> [selector...] [options]   Run collections, folders or single requests in order
  smartreq bulk  <folder> <selector> --data <file>   Run a request (or folder) once per data row, in parallel
  smartreq flow  <folder> [flow name...] [options]   Run flows, passing values from step to step
  smartreq load  <folder> <selector> --rate <n/s> --duration <time>
                                                     Load test at a sustained arrival rate
  smartreq mock  <folder|spec> [--port 4010]         Serve saved examples and OpenAPI responses as a local API
  smartreq list  <folder>                            Show the collections, flows and environments in a folder
  smartreq agent [--port 9119]                       Local helper the app sends requests through (no CORS limits)${COMMANDS.flatMap((x) => x.usage)
    .map(([form, description]) => `\n  ${form.padEnd(50)} ${description}`)
    .join('')}

<folder> is a workspace saved with "Save to a folder (Git)" in the app (it has a smartreq.json).
A selector is a path of names: "Users", "Users/Admin" or "Users/Admin/Delete user". Matching ignores case.

Options
  -e, --env <name>          Environment to use (globals always apply)
      --allow-protected     Allow POST, PUT, PATCH and DELETE against a protected environment
  -v, --var <NAME=value>    Set a variable; repeatable. "--var NAME" reads $NAME from the shell,
                            which is how CI secrets get in (secret values aren't committed)
  -d, --data <file>         CSV (with a header row) or JSON array: run once per row
  -c, --concurrency <n>     Data rows in flight at once (bulk default 5, run default 1)
      --delay <ms>          Pause between requests
      --timeout <ms>        Per-request timeout (default: each request's own setting, 30s)
      --bail                Stop at the first failure
      --junit <file>        Write a JUnit XML report
      --json <file>         Write a JSON report with full responses
      --summary <file>      Write a Markdown summary, e.g. "$GITHUB_STEP_SUMMARY" in GitHub Actions
      --comment             Keep one pull request comment with the summary up to date (GitHub Actions,
                            needs GITHUB_TOKEN and "pull-requests: write")
      --no-redact           Leave secret values in the output, reports and notifications (they're
                            replaced with [redacted] by default)
      --contract <spec>     Check responses against an OpenAPI/Swagger file or URL. Collections
                            with a spec attached in the app are checked automatically
      --no-contract         Skip contract checks
      --baseline <file>     Compare with an earlier --json report: fail on requests that used to
                            pass, status class changes, newly failing tests and JSON fields
                            that were removed or changed type
      --fail-if-slower <%>  With --baseline, also fail when a request got this much slower
                            (and at least 50ms slower), e.g. --fail-if-slower 50
      --snapshots           With run: check each response against its approved one in snapshots/.
                            Never writes. A request without a snapshot passes
      --require-snapshots   With --snapshots, fail requests that have no snapshot
      --update-snapshots    With run: save each response that passed as the approved one
      --notify <url>        POST a summary to a webhook (Slack, Teams, Discord, Google Chat...)
      --notify-on <when>    failure (default) or always
  -q, --quiet               Only print the summary
      --no-color            Plain output (also honours NO_COLOR)
  -h, --help                Show this help
      --version             Print the version

Load testing (smartreq load)
  -r, --rate <n>            Requests started per second, whether or not earlier ones finished
      --duration <time>     How long to run, e.g. 30s, 5m (default 30s)
      --ramp <time>         Ramp the rate up linearly from 0 over this long first (default 0)
      --max-inflight <n>    Open requests allowed at once; arrivals beyond it are dropped and
                            counted (default 500)
  -t, --threshold <rule>    Fail unless it holds; repeatable. p50 p90 p95 p99 max avg (ms or s),
                            errors and dropped (count or %), rps. e.g. -t "p95<300" -t "errors<1%"
      --tests               Run test scripts and count failed tests as errors (off by default)
  With --data, rows are used in turn; several selected requests are sent round-robin.

Mock server (smartreq mock)
  -p, --port <n>            Port (default 4010)
      --host <addr>         Interface to listen on (default 127.0.0.1; 0.0.0.0 to expose it)
      --spec <file|url>     Also serve this OpenAPI document (a folder's attached specs are served too)
      --delay <ms>          Delay every response
  Pick a response per request with "Prefer: code=404", "Prefer: example=<name>" or ?__example=<name>.

Agent (smartreq agent)
  -p, --port <n>            Port on 127.0.0.1 (default 9119). It never listens on other interfaces
      --allow-origin <url>  Also accept calls from this app origin; repeatable
      --insecure            Skip TLS certificate checks for upstream requests (off by default)
      --max-body <MB>       Largest request or response body (default 50)
      --allow-no-origin     Accept calls without an Origin header (curl, scripts); they still need the token
  Prints a pairing token to paste into SmartReq › Settings › Agent. Set SMARTREQ_AGENT_TOKEN to choose it.
${COMMANDS.filter((x) => x.help).map((x) => `\n${x.name[0].toUpperCase()}${x.name.slice(1)} (smartreq ${x.name})\n${x.help.replace(/^\n+|\s+$/g, '')}\n`).join('')}
Exit codes: 0 all passed, 1 something failed, 2 bad arguments or an unreadable workspace.
A request fails on a network error or pre-request script error. Without tests it also fails on a
4xx/5xx status; with tests, the tests decide (so "expect 404" cases can pass).`;

const OPTIONS = {
  env: { type: 'string', short: 'e' },
  'allow-protected': { type: 'boolean' },
  var: { type: 'string', short: 'v', multiple: true },
  data: { type: 'string', short: 'd' },
  concurrency: { type: 'string', short: 'c' },
  delay: { type: 'string' },
  timeout: { type: 'string' },
  bail: { type: 'boolean' },
  junit: { type: 'string' },
  json: { type: 'string' },
  summary: { type: 'string' },
  comment: { type: 'boolean' },
  'no-redact': { type: 'boolean' },
  contract: { type: 'string' },
  'no-contract': { type: 'boolean' },
  baseline: { type: 'string' },
  'fail-if-slower': { type: 'string' },
  snapshots: { type: 'boolean' },
  'update-snapshots': { type: 'boolean' },
  'require-snapshots': { type: 'boolean' },
  notify: { type: 'string' },
  'notify-on': { type: 'string' },
  rate: { type: 'string', short: 'r' },
  duration: { type: 'string' },
  ramp: { type: 'string' },
  'max-inflight': { type: 'string' },
  threshold: { type: 'string', short: 't', multiple: true },
  tests: { type: 'boolean' },
  port: { type: 'string', short: 'p' },
  host: { type: 'string' },
  spec: { type: 'string' },
  quiet: { type: 'boolean', short: 'q' },
  'allow-origin': { type: 'string', multiple: true },
  insecure: { type: 'boolean' },
  'max-body': { type: 'string' },
  'allow-no-origin': { type: 'boolean' },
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

/** GitHub's own summary file is shared by everything in the step, so it's added to rather than replaced. */
const writeSummary = async (path: string, results: CaseResult[], summary: Summary, meta: Parameters<typeof toMarkdown>[2], env: NodeJS.ProcessEnv) => {
  if (path !== env.GITHUB_STEP_SUMMARY) return writeReport(path, toMarkdown(results, summary, meta));
  const used = await stat(path).then((s) => s.size, () => 0);
  await appendFile(path, `${used ? '\n' : ''}${toMarkdown(results, summary, meta, Math.max(0, SUMMARY_LIMIT - used))}`, 'utf8');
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

const ms = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`);

const printBaseline = (report: BaselineReport, io: Io, c: Colors) => {
  const regressed = report.cases.filter((x) => x.regressions.length);
  io.out(`\n${c.bold('Compared with baseline')} ${c.dim(`(${report.compared} requests matched)`)}`);
  if (!regressed.length) io.out(`  ${c.green('✓')} No regressions`);
  for (const x of regressed) {
    io.out(`  ${c.red('✗')} ${x.label}`);
    x.regressions.forEach((r) => io.out(`      ${c.red(r)}`));
  }
  for (const x of report.cases.filter((y) => !y.regressions.length && y.notes.length)) {
    io.out(`  ${c.dim('·')} ${x.label}: ${c.dim(x.notes.join('; '))}`);
  }
  const few = (list: string[]) => `${list.slice(0, 5).join(', ')}${list.length > 5 ? ` (+${list.length - 5})` : ''}`;
  if (report.added.length) io.out(`  ${c.dim(`New since the baseline: ${few(report.added)}`)}`);
  if (report.missing.length) io.out(`  ${c.yellow('!')} ${c.dim(`In the baseline but not run: ${few(report.missing)}`)}`);
};

type Check = { t: Threshold; passed: boolean; actual: string };

const printLoad = (s: LoadStats, checks: Check[], io: Io, c: Colors) => {
  const l = s.latency;
  const errPct = s.requests ? (s.errors / s.requests) * 100 : 0;
  io.out(`\n${c.bold('Requests')}  ${s.requests} done in ${ms(s.durationMs)} (${s.rps.toFixed(1)}/s)${s.dropped ? c.yellow(`, ${s.dropped} dropped at --max-inflight`) : ''}`);
  io.out(`${c.bold('Errors')}    ${s.errors ? c.red(`${s.errors} (${errPct.toFixed(2)}%)`) : c.green('0')}`);
  io.out(`${c.bold('Latency')}   p50 ${l.p50}ms  p90 ${l.p90}ms  p95 ${l.p95}ms  p99 ${l.p99}ms  ${c.dim(`min ${l.min}ms  avg ${l.avg}ms  max ${l.max}ms`)}`);
  io.out(`${c.bold('Status')}    ${Object.entries(s.statuses).sort().map(([k, v]) => `${k}: ${v}`).join('  ') || c.dim('none')}`);
  for (const [reason, n] of Object.entries(s.errorReasons).slice(0, 5)) io.out(`          ${c.red(`${n}×`)} ${c.dim(reason)}`);
  if (checks.length) {
    io.out(`\n${c.bold('Thresholds')}`);
    for (const x of checks) io.out(`  ${x.passed ? c.green('✓') : c.red('✗')} ${x.t.raw} ${c.dim(`(actual ${x.actual})`)}`);
  }
};

/** JUnit for a load test: one test case per threshold (or one for the error count without thresholds). */
const loadJUnit = (title: string, s: LoadStats, checks: Check[]) => {
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const cases = checks.length ? checks : [{ t: { raw: 'errors=0' } as Threshold, passed: s.errors === 0, actual: String(s.errors) }];
  const failures = cases.filter((x) => !x.passed).length;
  const time = (s.durationMs / 1000).toFixed(3);
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="${esc(title)}" tests="${cases.length}" failures="${failures}" errors="0" time="${time}">`,
    `  <testsuite name="${esc(title)}" tests="${cases.length}" failures="${failures}" errors="0" time="${time}">`,
  ];
  for (const x of cases) {
    lines.push(`    <testcase classname="${esc(title)}" name="${esc(x.t.raw)}" time="0">`);
    if (!x.passed) lines.push(`      <failure message="${esc(`${x.t.raw}: actual ${x.actual}`)}" type="ThresholdFailed"/>`);
    lines.push('    </testcase>');
  }
  lines.push(`    <system-out>${esc(JSON.stringify({ ...s, timeline: undefined }))}</system-out>`, '  </testsuite>', '</testsuites>', '');
  return lines.join('\n');
};

const notify = async (url: string, when: string, n: Notification, io: Io, c: Colors) => {
  if (when !== 'always' && n.ok) return;
  const problem = await sendNotification(url, n);
  if (problem) io.err(c.yellow(`! Notification not sent: ${problem}.`));
};

/** Start the mock server and keep it running until SIGINT/SIGTERM (or `io.signal` aborts, in tests). */
const runMock = async (target: string, o: { port?: string; host?: string; spec?: string; delay?: string }, io: Io, c: Colors): Promise<number> => {
  const routes: Route[] = [];
  let label = target;
  const isDir = await stat(target).then((s) => s.isDirectory(), () => false);
  if (isDir) {
    const { workspace, warnings } = await loadWorkspace(target);
    warnings.forEach((w) => io.err(c.yellow(`! Skipped ${w}`)));
    routes.push(...routesFromExamples(workspace));
    for (const col of workspace.collections) if (col.openapi) routes.push(...routesFromSpec(col.openapi.spec, col.name));
    label = workspace.name;
  } else {
    routes.push(...routesFromSpec(await loadContract(target), 'spec'));
  }
  if (o.spec) routes.push(...routesFromSpec(await loadContract(o.spec), 'spec'));
  if (!routes.length) {
    throw new UsageError(
      isDir
        ? `${target} has nothing to mock. Save a response as an example (the bookmark button in the response bar), or attach an OpenAPI spec to a collection.`
        : `${target} has no operations to mock.`
    );
  }
  const port = int(o.port, 'port', 0) ?? 4010;
  const host = o.host ?? '127.0.0.1';
  let server;
  try {
    server = await startMock(routes, { port, host, delayMs: int(o.delay, 'delay', 0), log: (l) => io.out(c.dim(`${new Date().toISOString().slice(11, 19)} `) + l) });
  } catch (e) {
    const code = (e as { code?: string }).code;
    throw new UsageError(code === 'EADDRINUSE' ? `Port ${port} is in use. Pick another with --port.` : `Couldn't start the mock server: ${(e as Error).message}`);
  }
  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : port;
  io.out(`${c.bold('Mocking')} ${label} on ${c.cyan(`http://${host === '0.0.0.0' ? 'localhost' : host}:${actualPort}`)} ${c.dim('(Ctrl+C to stop)')}`);
  for (const r of routes) io.out(`  ${c.dim(r.method.padEnd(7))}${r.path} ${c.dim(`→ ${r.responses.map((x) => x.status).join(', ')}  ${r.origin}`)}`);
  await new Promise<void>((done) => {
    const stop = () => server.close(() => done());
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    io.signal?.addEventListener('abort', stop, { once: true });
  });
  return 0;
};

/** Start the agent and keep it running until SIGINT/SIGTERM (or `io.signal` aborts, in tests). */
const runAgent = async (
  o: { port?: string; host?: string; 'allow-origin'?: string[]; insecure?: boolean; 'max-body'?: string; 'allow-no-origin'?: boolean },
  io: Io,
  c: Colors
): Promise<number> => {
  if (o.host) throw new UsageError('The agent only listens on 127.0.0.1, so --host is not available.');
  const extra = (o['allow-origin'] ?? []).map((v) => {
    const origin = normalizeOrigin(v);
    if (!origin) throw new UsageError(`--allow-origin needs an origin such as https://smartreq.example.com (got "${v}").`);
    return origin;
  });
  const allowedOrigins = [...new Set([...DEFAULT_ALLOWED_ORIGINS, ...extra])];
  const fromEnv = io.env.SMARTREQ_AGENT_TOKEN?.trim();
  if (fromEnv !== undefined && fromEnv.length < 32) throw new UsageError('SMARTREQ_AGENT_TOKEN must be at least 32 characters.');
  const token = fromEnv || generateToken();
  const maxMb = o['max-body'] === undefined ? undefined : Number(o['max-body']);
  if (maxMb !== undefined && !(maxMb > 0 && maxMb <= 2048)) throw new UsageError('--max-body must be between 1 and 2048 (MB).');
  const port = int(o.port, 'port', 0) ?? AGENT_DEFAULT_PORT;
  let agent;
  try {
    agent = await startAgent({
      port,
      token,
      allowedOrigins,
      insecure: !!o.insecure,
      allowNoOrigin: !!o['allow-no-origin'],
      maxBodyBytes: maxMb ? Math.round(maxMb * 1024 * 1024) : AGENT_DEFAULT_MAX_BODY,
      version: VERSION,
      log: (l) => io.out(c.dim(`${new Date().toISOString().slice(11, 19)} `) + l),
    });
  } catch (e) {
    const code = (e as { code?: string }).code;
    throw new UsageError(code === 'EADDRINUSE' ? `Port ${port} is in use. Is an agent already running? Pick another port with --port.` : `Couldn't start the agent: ${(e as Error).message}`);
  }
  io.out(`${c.bold('SmartReq agent')} ${VERSION} listening on ${c.cyan(agent.url)} ${c.dim('(Ctrl+C to stop)')}`);
  io.out('');
  io.out(`Pairing token ${c.dim('(paste it in SmartReq › Settings › Agent)')}:`);
  io.out(`  ${c.bold(token)}`);
  io.out('');
  io.out(c.dim(`Accepting calls from: ${allowedOrigins.join(', ')}`));
  if (o['allow-no-origin']) io.out(c.yellow('! Calls without an Origin header are accepted (--allow-no-origin). They still need the token.'));
  if (o.insecure) {
    io.err(c.red(c.bold('! TLS CERTIFICATE VERIFICATION IS OFF (--insecure).')));
    io.err(c.red('  Every HTTPS request sent through this agent accepts any certificate, including forged ones.'));
  }
  io.out(c.dim('Anyone with the token can send requests from this machine. Keep it private; restart the agent for a new one.'));
  await new Promise<void>((done) => {
    const stop = () => void agent.close().then(done);
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    io.signal?.addEventListener('abort', stop, { once: true });
  });
  return 0;
};

export const main = async (argv: string[], io: Io): Promise<number> => {
  const plugged = COMMANDS.find((x) => x.name === argv[0]);
  let parsed;
  try {
    parsed = parseArgs({ args: argv, options: { ...plugged?.options, ...OPTIONS }, allowPositionals: true, strict: true });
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
    if (plugged) return await plugged.run({ args: positionals.slice(1), o: o as OptionValues, io: { ...io, color }, c, version: VERSION });
    if (command === 'agent') return await runAgent(o, io, c);
    if (!['run', 'bulk', 'flow', 'load', 'mock', 'list'].includes(command)) throw new UsageError(`Unknown command "${command}". Use run, bulk, flow, load, mock, list, agent, ${COMMANDS.map((x) => x.name).join(', ')}.`);
    const notifyOn = o['notify-on'] ?? 'failure';
    if (!['failure', 'always'].includes(notifyOn)) throw new UsageError('--notify-on must be failure or always.');
    if (o.notify && !/^https?:\/\//i.test(o.notify)) throw new UsageError('--notify must be an http(s) webhook URL.');
    if (command === 'load' && (o.baseline || o.bail)) throw new UsageError('--baseline and --bail are for run, bulk and flow.');
    if (!['run', 'bulk', 'flow'].includes(command) && (o.summary !== undefined || o.comment)) throw new UsageError('--summary and --comment are for run, bulk and flow.');
    if (o.snapshots || o['update-snapshots'] || o['require-snapshots']) {
      if (command !== 'run') throw new UsageError('Snapshots are for "smartreq run".');
      if (o.data) throw new UsageError('A request has one snapshot, so --data can\'t be used with snapshots. Use --baseline for data rows.');
      if (o.snapshots && o['update-snapshots']) throw new UsageError('Use --snapshots to check or --update-snapshots to save, not both.');
      if (o['require-snapshots'] && !o.snapshots) throw new UsageError('--require-snapshots needs --snapshots.');
    }
    if (!folder) throw new UsageError(`"smartreq ${command}" needs the workspace folder, e.g. smartreq ${command} ./api-tests`);

    if (command === 'mock') return await runMock(folder, o, io, c);
    const loaded = await loadWorkspace(folder);
    const ws = loaded.workspace;
    for (const w of loaded.warnings) io.err(c.yellow(`! Skipped ${w}`));
    if (command === 'list') {
      listWorkspace(ws, { ...io, color });
      return 0;
    }

    const env = o.env ? findEnvironment(ws, o.env) : null;
    const { variables, forScope, missingSecrets } = resolveVariables(ws, env, parseVarOverrides(o.var ?? [], io.env));
    if (missingSecrets.length) {
      io.err(c.yellow(`! ${missingSecrets.join(', ')} ${missingSecrets.length === 1 ? 'has' : 'have'} no value (secret values aren't committed). Pass --var NAME=value, or --var NAME to read it from the shell.`));
    }
    // Collection and folder settings: inherited auth, and their variables layered between globals and the environment.
    const scoped = (selected: SelectedRequest[]) =>
      selected.map((sel) => {
        const scope = scopeOf(ws.collections, sel.item.id);
        const item = { ...sel.item, request: applyScope(sel.item.request, scope) };
        return scope.variables.length ? { ...sel, item, variables: forScope(scope) } : { ...sel, item };
      });
    const timeoutMs = int(o.timeout, 'timeout', 0);
    const delayMs = int(o.delay, 'delay', 0);
    const concurrency = int(o.concurrency, 'concurrency', 1);
    if (command === 'bulk' && !o.data) throw new UsageError('"smartreq bulk" needs --data <file.csv|file.json>.');
    if (command === 'bulk' && !rest.length) throw new UsageError('"smartreq bulk" needs a selector: the request or folder to run per row.');
    if (command === 'flow' && o.data) throw new UsageError('--data is for run and bulk; flows run once.');
    const rows = o.data ? await loadRows(o.data) : undefined;
    if (rows && !rows.length) throw new UsageError(`${o.data} has no data rows.`);

    // A protected environment (marked in the app) refuses mutating requests unless --allow-protected.
    const guardProtected = createGuard(env, !!o['allow-protected']);

    const runUrl = ciRunUrl(io.env);
    const meta = { version: VERSION, command, workspace: ws.name, environment: env?.name ?? null };

    if (command === 'load') {
      if (!rest.length) throw new UsageError('"smartreq load" needs a selector: the request (or folder) to load test.');
      if (!o.rate) throw new UsageError('"smartreq load" needs --rate <requests per second>.');
      const rate = Number(o.rate);
      if (!(rate > 0) || rate > 10_000) throw new UsageError('--rate must be between 0 and 10000 requests per second.');
      const durationMs = parseDuration(o.duration ?? '30s', 'duration');
      const rampMs = o.ramp ? parseDuration(o.ramp, 'ramp') : 0;
      if (rampMs > durationMs) throw new UsageError('--ramp is longer than --duration.');
      const thresholds = (o.threshold ?? []).map(parseThreshold);
      const selected = scoped(selectRequests(ws, rest));
      guardProtected(named(selected));
      const target = selected.length === 1 ? selected[0].path.join(' / ') : `${selected.length} requests`;
      io.out(`${c.bold('Load test')} ${target}: ${rate}/s for ${ms(durationMs)}${rampMs ? ` (ramp ${ms(rampMs)})` : ''}`);
      const stats = await runLoad(selected, {
        rate,
        durationMs,
        rampMs,
        maxInflight: int(o['max-inflight'], 'max-inflight', 1) ?? 500,
        variables,
        rows,
        timeoutMs,
        runTests: !!o.tests,
        onTick: o.quiet
          ? undefined
          : (t, totals) =>
              io.out(c.dim(`  ${String(t.second).padStart(4)}s  sent ${String(t.sent).padStart(5)}/s  p95 ${(t.done ? `${t.p95}ms` : '-').padStart(7)}  in flight ${String(t.inflight).padStart(4)}  errors ${totals.errors}`)),
      });
      const checks: Check[] = thresholds.map((t) => ({ t, ...evaluateThreshold(t, stats) }));
      printLoad(stats, checks, io, c);
      const ok = checks.length ? checks.every((x) => x.passed) : stats.errors === 0;
      if (o.junit) await writeReport(o.junit, loadJUnit(`Load ${target}`, stats, checks));
      if (o.json) {
        const thresholdsOut = checks.map((x) => ({ rule: x.t.raw, passed: x.passed, actual: x.actual }));
        await writeReport(o.json, JSON.stringify({ tool: 'smartreq', ...meta, target, rate, durationMs, rampMs, thresholds: thresholdsOut, stats }, null, 2) + '\n');
      }
      if (o.notify) {
        const l = stats.latency;
        await notify(
          o.notify,
          notifyOn,
          {
            ok,
            title: `SmartReq load test ${ok ? 'passed' : 'failed'}: ${target} (${ws.name})`,
            lines: [`${stats.requests} requests at ${stats.rps.toFixed(1)}/s, ${stats.errors} errors`, `p95 ${l.p95}ms, p99 ${l.p99}ms`, ...checks.filter((x) => !x.passed).map((x) => `${x.t.raw}: actual ${x.actual}`)],
            summary: { ...meta, stats: { ...stats, timeline: undefined } },
            url: runUrl,
          },
          io,
          c
        );
      }
      return ok ? 0 : 1;
    }

    // The terminal is a CI log, and a failed check quotes the value it got. Set once the requests are known.
    let redact: Redactor = (v) => v;
    const print = prettyStream(io.out, c);
    const stream = o.quiet ? undefined : (r: CaseResult) => print({ ...r, message: redact(r.message), tests: redact(r.tests), warnings: redact(r.warnings) });
    const started = Date.now();
    let results: CaseResult[];
    let snapshots: SnapshotRun | undefined;
    /** Know the secrets behind these requests before anything is printed. */
    const redactFor = (sent: { auth?: AuthDetails; variables?: KeyValueItem[] }[]) => {
      const secrets = collectSecrets([...variables, ...sent.flatMap((s) => s.variables ?? [])], sent.map((s) => s.auth), rows);
      if (!o['no-redact']) redact = makeRedactor(secrets);
      return makeRedactor(secrets);
    };
    const contract = o['no-contract'] ? undefined : makeContractCheck(ws, o.contract ? await loadContract(o.contract) : undefined);
    const baseline = o.baseline ? await loadBaseline(o.baseline) : undefined;
    const slowerPct = o['fail-if-slower'] === undefined ? undefined : Number(String(o['fail-if-slower']).replace(/%$/, ''));
    if (slowerPct !== undefined && !(slowerPct >= 0)) throw new UsageError('--fail-if-slower must be a percentage such as 50.');
    if (slowerPct !== undefined && !baseline) throw new UsageError('--fail-if-slower needs --baseline.');
    const common = { variables, timeoutMs, delayMs, bail: !!o.bail, keepResponses: !!o.json || !!baseline, onResult: stream, contract };
    if (command === 'flow') {
      const flows = selectFlows(ws, rest);
      const byId = indexRequests(ws);
      guardProtected(
        flows.flatMap((f) => f.nodes.map((n) => ({ name: `${f.name} / ${n.name}`, method: (n.requestId ? byId.get(n.requestId)?.request : n.request)?.method })))
      );
      const resolveStep = (id: string) => {
        const item = byId.get(id);
        return item && { ...item, request: applyScope(item.request, scopeOf(ws.collections, id)) };
      };
      const variablesFor = (id: string) => {
        const scope = scopeOf(ws.collections, id);
        return scope.variables.length ? forScope(scope) : undefined;
      };
      redactFor(
        flows.flatMap((f) =>
          f.nodes.map((n) => ({ auth: (n.request ?? resolveStep(n.requestId)?.request)?.auth, variables: n.requestId ? variablesFor(n.requestId) : undefined }))
        )
      );
      results = [];
      for (const flow of flows) results.push(...(await runFlow(flow, resolveStep, { ...common, variablesFor })));
    } else {
      const selected = scoped(selectRequests(ws, rest));
      guardProtected(named(selected));
      const always = redactFor(selected.map((s) => ({ auth: s.item.request.auth, variables: s.variables })));
      if (o.snapshots || o['update-snapshots']) {
        // Snapshots are committed, so they're redacted whatever --no-redact says.
        snapshots = snapshotRun(loaded, env, { update: !!o['update-snapshots'], required: !!o['require-snapshots'], redact: always }, c);
      }
      results = await runRequests(selected, { ...common, review: snapshots?.review, rows, concurrency: concurrency ?? (command === 'bulk' ? 5 : 1) });
    }
    // Reports get committed as baselines and uploaded as CI artifacts, so secrets stay out of them.
    if (baseline) {
      // Both sides redacted, so rows match whether or not the baseline was.
      const redactRow = <T extends { data?: Record<string, string> }>(r: T): T => (r.data ? { ...r, data: redact(r.data) } : r);
      results = results.map(redactRow);
      const report = compareWithBaseline(baseline.map(redactRow), results, { slowerBy: slowerPct === undefined ? undefined : slowerPct / 100 });
      printBaseline(redact(report), io, c);
      results = applyBaseline(results, report);
    }
    const summary: Summary = redact(summarize(results, Date.now() - started));
    io.out(prettySummary(summary, c));
    if (snapshots) io.out(await snapshots.finish());

    results = results.map(redact);
    const runMeta = { ...meta, startedAt: new Date(started).toISOString() };
    if (o.junit) await writeReport(o.junit, toJUnit(results, ws.name, new Date(started)));
    if (o.json) await writeReport(o.json, toJson(results, summary, runMeta));
    if (o.summary) await writeSummary(o.summary, results, summary, meta, io.env);
    if (o.comment) {
      const problem = await updateComment(toMarkdown(results, summary, meta, COMMENT_LIMIT), command, io.env);
      if (problem) io.err(c.yellow(`! No pull request comment: ${problem}.`));
    }
    const ok = succeeded(summary);
    if (o.notify) {
      const failed = results.filter((r) => r.outcome === 'failed' || r.outcome === 'error');
      await notify(
        o.notify,
        notifyOn,
        {
          ok,
          title: `SmartReq ${command} ${ok ? 'passed' : 'failed'}: ${ws.name}${env ? ` (${env.name})` : ''}, ${summary.passed}/${summary.total} passed`,
          lines: failed.map((r) => `${r.suite} / ${r.name}: ${r.message ?? r.outcome}`),
          summary: { ...runMeta, summary, failed: failed.map((r) => ({ suite: r.suite, name: r.name, status: r.status, message: r.message })) },
          url: runUrl,
        },
        io,
        c
      );
    }
    return ok ? 0 : 1;
  } catch (e) {
    if (e instanceof UsageError) {
      io.err(c.red(e.message));
      return 2;
    }
    io.err(c.red(`Unexpected error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`));
    return 2;
  }
};
