/** `smartreq fuzz`: arguments and output. The work is in src/engine/fuzz/. */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { DEFAULT_MAX_CASES, fuzz, fuzzRequest, passed, type FuzzOptions } from '../../../src/engine/fuzz/run';
import { MAX_SEED, parseId, requestKeys } from '../../../src/engine/fuzz/id';
import { isRead, refusalFor } from '../../../src/engine/fuzz/safety';
import type { FuzzTarget, RequestReport } from '../../../src/engine/fuzz/types';
import { flag, text, type Command, type CommandContext, type OptionValues } from '../command';
import { openWorkspace } from '../context';
import { loadContract } from '../contract';
import { UsageError } from '../errors';
import { toJUnit, type Colors } from '../report';
import type { CaseResult } from '../run';
import { selectRequests } from '../select';

const whole = (o: OptionValues, name: string, min: number, max = Number.MAX_SAFE_INTEGER): number | undefined => {
  const value = text(o, name);
  if (value === undefined) return undefined;
  const n = Number(value);
  if (!value.trim() || !Number.isInteger(n) || n < min || n > max) throw new UsageError(`--${name} must be a whole number from ${min}${max === Number.MAX_SAFE_INTEGER ? ' up' : ` to ${max}`} (got "${value}").`);
  return n;
};

const save = async (path: string, content: string) => {
  const full = resolve(path);
  await mkdir(dirname(full), { recursive: true });
  await writeFile(full, content, 'utf8');
};

const count = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;

const printReport = (r: RequestReport, write: (line: string) => void, c: Colors, quiet: boolean) => {
  const name = r.path.join(' / ');
  if (r.outcome === 'skipped') {
    if (!quiet) write(`\n${c.dim(`- ${name}: skipped. ${r.message ?? ''}`)}`);
    return;
  }
  if (quiet && !r.findings.some((f) => f.level === 'fail') && r.outcome === 'fuzzed') return;
  write(`\n${c.bold(name)} ${c.dim(`${r.operation}, ${count(r.cases, 'case')}, ${count(r.sent, 'request')}`)}`);
  if (r.message) write(`  ${c.red('✗')} ${r.message}`);
  for (const f of r.findings) {
    const mark = f.level === 'fail' ? c.red('✗') : c.yellow('!');
    write(`  ${mark} ${r.operation} ${f.title}  ${c.dim(`${f.status || f.response.statusText}, ${count(f.cases, 'case')}`)}`);
    if (f.detail) write(`      ${c.dim(f.detail)}`);
    write(`      ${c.dim(`replay: --replay ${f.id}${isRead(r.method) ? '' : ' --include-writes'}`)}`);
  }
  if (r.outcome === 'fuzzed' && !r.findings.length) write(`  ${c.green('✓')} No problems found`);
  if (quiet) return;
  r.notes.forEach((n) => write(`  ${c.yellow('·')} ${c.dim(n)}`));
  const left = Object.entries(r.notGenerated);
  if (left.length) write(`  ${c.dim(`· Not tried: ${left.map(([why, n]) => `${why}${n > 1 ? ` (${n})` : ''}`).join(', ')}`)}`);
};

/** One test case per failing finding, or one passing case for a request without any. */
const toCases = (reports: RequestReport[]): CaseResult[] =>
  reports.flatMap((r): CaseResult[] => {
    const base = { suite: `Fuzz ${r.path[0]}`, name: r.path.slice(1).join(' / '), method: r.method, url: r.operation, status: 0, statusText: '', durationMs: 0, tests: [], warnings: [...r.findings.filter((f) => f.level === 'warn').map((f) => `${r.operation} ${f.title} (${f.id})`), ...r.notes] };
    if (r.outcome === 'skipped') return [{ ...base, outcome: 'skipped', message: r.message }];
    const failed = r.findings.filter((f) => f.level === 'fail').map((f): CaseResult => ({
      ...base,
      name: `${base.name}: ${f.title}`,
      url: f.request.url,
      status: f.status,
      statusText: f.statusText,
      durationMs: f.response.duration,
      outcome: 'failed',
      message: `${r.operation} ${f.title}${f.detail ? `: ${f.detail}` : ''}. Replay: --replay ${f.id}`,
    }));
    if (r.outcome === 'stopped') return [...failed, { ...base, outcome: 'error', message: r.message }];
    return failed.length ? failed : [{ ...base, outcome: 'passed' }];
  });

const run = async (ctx: CommandContext): Promise<number> => {
  const { args, o, io, c, version } = ctx;
  const [folder, ...selectors] = args;
  if (!folder) throw new UsageError('"smartreq fuzz" needs the workspace folder, e.g. smartreq fuzz ./api "Users" -e local');
  for (const name of ['data', 'bail', 'baseline', 'notify']) if (o[name] !== undefined) throw new UsageError(`--${name} doesn't work with fuzz.`);

  const replay = text(o, 'replay') === undefined ? undefined : parseId(text(o, 'replay')!);
  if (replay === null) throw new UsageError('--replay needs an id from a fuzz report, such as 42:users-create:17.');
  if (replay && (selectors.length || o.seed !== undefined || o['max-cases'] !== undefined)) throw new UsageError('--replay takes its request, seed and case from the id. Leave out the selector, --seed and --max-cases.');
  const seed = replay ? replay.seed : (whole(o, 'seed', 0, MAX_SEED) ?? 1 + Math.floor(Math.random() * 999_999));
  const maxCases = whole(o, 'max-cases', 1, 100_000) ?? DEFAULT_MAX_CASES;
  const concurrency = whole(o, 'concurrency', 1, 50);
  const delayMs = whole(o, 'delay', 0);
  const timeoutMs = whole(o, 'timeout', 1);

  const ws = await openWorkspace(folder, ctx);
  const explicit = text(o, 'contract') ? await loadContract(text(o, 'contract')!) : undefined;
  const keys = requestKeys(ws.ws.collections);
  let picked = selectRequests(ws.ws, selectors);
  if (replay) {
    picked = picked.filter((s) => keys.get(s.item.id) === replay.key);
    if (!picked.length) throw new UsageError(`No request called "${replay.key}" in this workspace. It may have been renamed or moved since the id was printed.`);
  }
  const selected = ws.scoped(picked);

  const permissions = { environment: ws.env, includeWrites: flag(o, 'include-writes'), allowProtected: flag(o, 'allow-protected') };
  const refused = selected.map((s) => refusalFor(s.item.request.method, permissions));
  if (refused.every(Boolean)) {
    const env = ws.env?.name;
    if (refused.includes('protected-read')) throw new UsageError(`"${env}" is a protected environment. Pass --allow-protected to fuzz GET, HEAD and OPTIONS requests on it.`);
    if (refused.includes('protected-write')) throw new UsageError(`"${env}" is a protected environment, and requests that change data are never fuzzed there. Use another environment.`);
    throw new UsageError(`${selected.length === 1 ? 'This request changes' : 'These requests change'} data, and fuzzing sends many copies. Pass --include-writes if junk data in ${env ? `"${env}"` : 'that API'} is fine.`);
  }

  const targets = selected.map((s): FuzzTarget => {
    const specs = ws.ws.collections.flatMap((col) => (col.openapi ? [{ id: col.id, spec: col.openapi.spec }] : []));
    const own = specs.filter((x) => x.id === s.collectionId);
    const others = specs.filter((x) => x.id !== s.collectionId);
    return { key: keys.get(s.item.id)!, path: s.path, request: s.item.request, variables: s.variables ?? ws.variables, specs: o['no-contract'] ? [] : [...(explicit ? [explicit] : []), ...[...own, ...others].map((x) => x.spec)] };
  });

  // Reports and terminals both end up in CI logs. An id is made of names, and has to stay usable.
  const redactor = o['no-redact'] ? <T,>(v: T): T => v : ws.redactorFor(selected);
  const redact = (r: RequestReport): RequestReport => {
    const clean = redactor(r);
    return { ...clean, key: r.key, findings: clean.findings.map((f, i) => ({ ...f, id: r.findings[i].id })) };
  };

  const quiet = flag(o, 'quiet');
  const started = Date.now();
  io.out(`${c.bold('Fuzzing')} ${count(targets.length, 'request')}${ws.env ? ` on ${ws.env.name}` : ''}, seed ${seed}`);
  if (permissions.includeWrites && targets.some((t) => !isRead(t.request.method))) io.out(c.yellow('! Requests that change data are included. This will create junk data.'));

  const options: FuzzOptions = {
    ...permissions,
    seed,
    maxCases,
    concurrency,
    delayMs,
    timeoutMs,
    strict: flag(o, 'strict'),
    signal: io.signal,
    onReport: (r) => printReport(redact(r), io.out, c, quiet),
  };
  const raw = replay ? [await fuzzRequest(targets[0], options, replay)] : await fuzz(targets, options);
  const reports = raw.map(redact);

  const findings = reports.flatMap((r) => r.findings);
  const failures = findings.filter((f) => f.level === 'fail').length;
  const stopped = reports.filter((r) => r.outcome === 'stopped').length;
  const skipped = reports.filter((r) => r.outcome === 'skipped').length;
  const parts = [failures ? c.red(count(failures, 'failure')) : c.green('0 failures'), findings.length - failures ? c.yellow(count(findings.length - failures, 'warning')) : '0 warnings'];
  if (stopped) parts.push(c.red(`${stopped} not finished`));
  if (skipped) parts.push(c.dim(`${skipped} skipped`));
  io.out(`\n${c.bold('Fuzz')} ${parts.join(', ')} ${c.dim(`in ${((Date.now() - started) / 1000).toFixed(1)}s, ${count(reports.reduce((n, r) => n + r.cases, 0), 'case')}, seed ${seed}`)}`);

  if (text(o, 'json')) {
    const meta = { tool: 'smartreq', version, command: 'fuzz', workspace: ws.ws.name, environment: ws.env?.name ?? null, startedAt: new Date(started).toISOString(), seed, maxCases };
    await save(text(o, 'json')!, `${JSON.stringify({ ...meta, summary: { failures, warnings: findings.length - failures, stopped, skipped }, requests: reports }, null, 2)}\n`);
  }
  if (text(o, 'junit')) await save(text(o, 'junit')!, toJUnit(toCases(reports), `Fuzz ${ws.ws.name}`, new Date(started)));
  return passed(raw) ? 0 : 1;
};

export const fuzzCommand: Command = {
  name: 'fuzz',
  usage: [['smartreq fuzz  <folder> [selector...] [options]', 'Send valid and broken variations of saved requests, and report crashes']],
  help: `
      --max-cases <n>       Variations per request (default ${DEFAULT_MAX_CASES})
      --seed <n>            Repeat a run: the same seed and workspace give the same variations
      --include-writes      Also fuzz POST, PUT, PATCH and DELETE. This creates junk data, and is
                            never done on a protected environment
      --strict              Also fail when invalid input is accepted or valid input is rejected
      --replay <id>         Send one variation again, using the id from a report
  Only GET, HEAD and OPTIONS are fuzzed by default, and on a protected environment only with
  --allow-protected. Rules come from the collection's OpenAPI document (or --contract). Without
  one, only crashes and timeouts are found. --concurrency defaults to 4.`,
  options: {
    'max-cases': { type: 'string' },
    seed: { type: 'string' },
    'include-writes': { type: 'boolean' },
    strict: { type: 'boolean' },
    replay: { type: 'string' },
  },
  run,
};
