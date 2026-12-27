/** `smartreq compare`: send the same requests to two environments and show what differs. */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { compareSides, describeChange, isBreaking, isSafeMethod, normalizeRule, requireSafeMethod, UnsafeMethodError, type Change, type Comparison, type CompareRules, type Side } from '../../../src/engine/compare';
import { changedVariables, sendOne, type CaseResult, type SelectedRequest } from '../../../src/engine/run';
import type { KeyValueItem } from '../../../src/types';
import { flag, list, text, type Command, type CommandContext } from '../command';
import { named, openWorkspace } from '../context';
import { UsageError } from '../errors';
import { summarize, toJson, toJUnit } from '../report';
import { selectRequests } from '../select';

interface CompareResult extends CaseResult {
  changes: Change[];
  /** What the second environment answered. `status` and `durationMs` are the first one's. */
  with: { status: number; durationMs: number };
}

const parseRules = (o: CommandContext['o']): CompareRules => {
  const ignore = list(o, 'ignore').map((raw) => {
    const rule = normalizeRule(raw);
    if (!rule) throw new UsageError(`--ignore "${raw}" isn't a path. Write it like $.meta.requestId, $.items[*].updatedAt or $.meta.*`);
    return rule;
  });
  const matchBy = list(o, 'match-by').map((raw): [string, string] => {
    const eq = raw.lastIndexOf('=');
    const key = raw.slice(eq + 1).trim();
    const path = eq > 0 ? (raw.slice(0, eq).trim() === '$' ? '$' : normalizeRule(raw.slice(0, eq))) : undefined;
    if (!path || !key) throw new UsageError(`--match-by "${raw}" must be a list and a field in its items, such as '$.items=id'.`);
    return [path, key];
  });
  if (matchBy.length && !flag(o, 'values')) throw new UsageError('--match-by needs --values. Without it only fields and types are compared, and order never matters.');
  return { mode: flag(o, 'values') ? 'values' : 'shape', ignore, ...(matchBy.length ? { matchBy: Object.fromEntries(matchBy) } : {}) };
};

const wholeNumber = (o: CommandContext['o'], name: string) => {
  const raw = text(o, name);
  if (raw === undefined) return undefined;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 0) throw new UsageError(`--${name} must be a whole number of at least 0 (got "${raw}").`);
  return n;
};

const ms = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`);

export const compareCommand: Command = {
  name: 'compare',
  usage: [
    ['smartreq compare <folder> [selector...] -e <env> --with <env>', ''],
    ['', 'Send the same requests to two environments and show what differs'],
  ],
  help: `
      --with <name>         The environment to compare with. -e is the one to compare from
      --with-var <NAME=value>
                            Set a variable for the second environment only; repeatable. --var
                            sets it for both. "--with-var NAME" reads $NAME from the shell
      --values              Compare values too. By default only fields and their types are
                            compared, since ids and dates usually differ between environments
      --ignore <path>       Leave a field out; repeatable. [*] is any list item, .* any field,
                            e.g. --ignore '$.meta.*' --ignore '$.items[*].updatedAt'
      --match-by <list=field>
                            With --values, pair list items by a field instead of by position,
                            e.g. --match-by '$.items=id'
  Only GET, HEAD and OPTIONS requests are sent. Removed fields, changed types and a different
  status fail; new fields are only mentioned. Each environment's own address is ignored.`,
  options: {
    with: { type: 'string' },
    'with-var': { type: 'string', multiple: true },
    values: { type: 'boolean' },
    ignore: { type: 'string', multiple: true },
    'match-by': { type: 'string', multiple: true },
  },
  run: async ({ args, o, io, c, version }) => {
    const [folder, ...selectors] = args;
    if (!folder) throw new UsageError('"smartreq compare" needs the workspace folder, e.g. smartreq compare ./api-tests -e staging --with production');
    const [from, to] = [text(o, 'env'), text(o, 'with')];
    if (!from || !to) throw new UsageError('"smartreq compare" needs two environments, e.g. -e staging --with production.');
    for (const name of ['data', 'baseline', 'snapshots', 'update-snapshots', 'require-snapshots', 'no-redact']) if (o[name] !== undefined) throw new UsageError(`--${name} isn't available with compare.`);
    const rules = parseRules(o);
    const timeoutMs = wholeNumber(o, 'timeout');
    const delayMs = wholeNumber(o, 'delay') ?? 0;

    // Both environments share the workspace's own warnings: say each once.
    const said = new Set<string>();
    const once = { ...io, err: (line: string) => void (said.has(line) || (said.add(line), io.err(line))) };
    const a = await openWorkspace(folder, { o, io: once, c }, { envName: from });
    const b = await openWorkspace(folder, { o, io: once, c }, { envName: to, vars: [...list(o, 'var'), ...list(o, 'with-var')] });
    if (a.env!.id === b.env!.id && !list(o, 'with-var').length) throw new UsageError(`"${a.env!.name}" can't be compared with itself. Name another environment in --with, or change a value with --with-var.`);
    const names: [string, string] = a.env!.name === b.env!.name ? [a.env!.name, `${b.env!.name} (second)`] : [a.env!.name, b.env!.name];

    const selected = selectRequests(a.ws, selectors);
    const skipReason = ({ item }: SelectedRequest) =>
      item.request.protocol && item.request.protocol !== 'http'
        ? 'WebSocket and Server-Sent Events requests aren\'t compared'
        : isSafeMethod(item.request.method)
          ? undefined
          : `${item.request.method} could change data in both environments, so it isn't sent`;
    const sendable = selected.filter((s) => !skipReason(s));
    if (!sendable.length) throw new UsageError('Nothing to compare: only GET, HEAD and OPTIONS requests are sent, and there are none here.');
    a.guardProtected(named(sendable));
    b.guardProtected(named(sendable));
    const [onA, onB] = [a.scoped(selected), b.scoped(selected)];

    // Either side's secrets can turn up in either answer.
    const [redactA, redactB] = [a.redactorFor(onA), b.redactorFor(onB)];
    const redact = <T,>(v: T): T => redactB(redactA(v));

    io.out(`${c.bold('Comparing')} ${names[0]} → ${names[1]} ${c.dim(`(${rules.mode === 'values' ? 'values' : 'fields and types'})`)}`);
    const started = Date.now();
    const results: CompareResult[] = [];
    /** Variables set by test scripts, for each side on its own. */
    const runtime: [Record<string, string>, Record<string, string>] = [{}, {}];
    let suite = '';
    let bailed = false;

    const send = async (sel: SelectedRequest, side: 0 | 1): Promise<Side & { method: string }> => {
      const variables: KeyValueItem[] = sel.variables ?? [];
      const { final, response, setVariables } = await sendOne(sel.item.request, runtime[side], variables, timeoutMs, undefined, { beforeSend: requireSafeMethod, signal: io.signal });
      const start = Object.fromEntries(variables.filter((v) => v.enabled !== false && v.key).map((v) => [v.key, v.value]));
      Object.assign(runtime[side], changedVariables({ ...start, ...runtime[side] }, setVariables));
      return { method: final.method, url: final.url, response, variables };
    };

    for (const [i, sel] of selected.entries()) {
      if (io.signal?.aborted) break;
      const base = { suite: sel.path[0], name: sel.path.slice(1).join(' / '), method: sel.item.request.method, url: sel.item.request.url, status: 0, statusText: '', durationMs: 0, tests: [], warnings: [], changes: [], with: { status: 0, durationMs: 0 } };
      const skipped = (message: string): CompareResult => ({ ...base, outcome: 'skipped', message });
      const compare = async (): Promise<CompareResult> => {
        const reason = bailed ? 'Skipped after an earlier difference (--bail)' : skipReason(sel);
        if (reason) return skipped(reason);
        if (delayMs && i) await new Promise((r) => setTimeout(r, delayMs));
        // One at a time: if a script makes the first unsafe, the second is never sent.
        let sides: [Side & { method: string }, Side & { method: string }];
        try {
          sides = [await send(onA[i], 0), await send(onB[i], 1)];
        } catch (e) {
          if (e instanceof UnsafeMethodError) return skipped(e.message);
          throw e;
        }
        const found: Comparison = compareSides(sides[0], sides[1], rules, redact, names);
        const failures = found.changes.filter(isBreaking).map(describeChange);
        const test = { name: `Same as ${names[1]}`, passed: found.result === 'same', ...(failures.length ? { error: failures.join('; ') } : {}) };
        return {
          ...base,
          method: sides[0].method,
          url: sides[0].url,
          status: sides[0].response.status,
          statusText: sides[0].response.statusText,
          durationMs: sides[0].response.duration,
          outcome: found.result === 'same' ? 'passed' : found.result === 'error' ? 'error' : 'failed',
          ...(found.message ? { message: found.message } : failures.length ? { message: `Differs from ${names[1]}: ${failures.join('; ')}` } : {}),
          tests: found.result === 'error' ? [] : [test],
          changes: found.changes,
          with: { status: sides[1].response.status, durationMs: sides[1].response.duration },
        };
      };
      const r = redact(await compare());
      results.push(r);
      if (flag(o, 'bail') && (r.outcome === 'failed' || r.outcome === 'error')) bailed = true;
      if (flag(o, 'quiet')) continue;
      if (r.suite !== suite) io.out(`\n${c.bold((suite = r.suite))}`);
      if (r.outcome === 'skipped') {
        io.out(`  ${c.dim('-')} ${c.dim(r.name)} ${c.dim(r.message ?? '')}`);
        continue;
      }
      const statuses = r.status === r.with.status ? String(r.status || '---') : `${r.status || '---'} → ${r.with.status || '---'}`;
      io.out(`  ${r.outcome === 'passed' ? c.green('✓') : c.red('✗')} ${r.name} ${c.dim(`${r.method} ${statuses}  ${ms(r.durationMs)} → ${ms(r.with.durationMs)}`)}`);
      if (r.outcome === 'error') io.out(`      ${c.red(r.message ?? '')}`);
      for (const change of r.changes.slice(0, 50)) io.out(`      ${isBreaking(change) ? c.red(describeChange(change)) : c.dim(`· ${describeChange(change)}`)}`);
      if (r.changes.length > 50) io.out(c.dim(`      and ${r.changes.length - 50} more`));
    }

    const summary = summarize(results, Date.now() - started);
    const parts = [
      c.green(`${summary.passed} the same`),
      ...(summary.failed ? [c.red(`${summary.failed} different`)] : []),
      ...(summary.errors ? [c.red(`${summary.errors} not compared`)] : []),
      ...(summary.skipped ? [c.dim(`${summary.skipped} skipped`)] : []),
    ];
    io.out(`\n${c.bold('Requests')} ${parts.join(', ')} of ${summary.total} ${c.dim(`in ${ms(summary.durationMs)}`)}`);

    const save = async (path: string | undefined, content: () => string) => {
      if (!path) return;
      await mkdir(dirname(resolve(path)), { recursive: true });
      await writeFile(resolve(path), content(), 'utf8');
    };
    const meta = { version, command: 'compare', workspace: a.ws.name, environment: names[0], with: names[1], mode: rules.mode, startedAt: new Date(started).toISOString() };
    await save(text(o, 'junit'), () => toJUnit(results, a.ws.name, new Date(started)));
    await save(text(o, 'json'), () => toJson(results, summary, meta));
    return summary.failed || summary.errors || io.signal?.aborted ? 1 : 0;
  },
};
