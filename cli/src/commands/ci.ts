import { mkdir, readdir, readFile, realpath, stat, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createTwoFilesPatch } from 'diff';
import { CI_HEADER, CiError, DEFAULT_EVERY, parseEvery, planCi, type CiPlan, type CiProvider } from '../../../src/engine/ci/pipeline';
import { flag, list, text, type Command, type CommandContext } from '../command';
import { UsageError } from '../errors';
import { findEnvironment, loadWorkspace } from '../load';
import { selectFlows, selectRequests } from '../select';

const exists = (path: string) => stat(path).then(() => true, () => false);
const read = (path: string) => readFile(path, 'utf8').catch(() => null);
const posix = (path: string) => path.split(sep).join('/');

/** The nearest folder at or above `from` with a .git (a folder, or a file in a worktree). */
const findRepo = async (from: string): Promise<string | null> => {
  for (let dir = from; ; dir = dirname(dir)) {
    if (await exists(join(dir, '.git'))) return dir;
    if (dirname(dir) === dir) return null;
  }
};

const detectProvider = async (repo: string): Promise<CiProvider> => {
  const [gitlab, github] = await Promise.all([exists(join(repo, '.gitlab-ci.yml')), exists(join(repo, '.github'))]);
  if (gitlab !== github) return gitlab ? 'gitlab' : 'github';
  const remotes = [...((await read(join(repo, '.git', 'config'))) ?? '').matchAll(/^\s*url\s*=\s*(.+)$/gm)].map((m) => m[1]);
  return remotes.some((url) => /gitlab/i.test(url)) && !remotes.some((url) => /github/i.test(url)) ? 'gitlab' : 'github';
};

/** Whether the pipeline should pass --snapshots: the folder has saved ones to compare with. */
const hasSnapshots = async (workspace: string): Promise<boolean> => {
  const entries = await readdir(join(workspace, 'snapshots'), { recursive: true }).catch(() => [] as string[]);
  return entries.some((name) => name.endsWith('.json'));
};

/** GitLab has one main file. When it's someone else's (or holds our other pipeline), ours is included from it. */
const targetFile = async (plan: CiPlan, repo: string, monitor: boolean) => {
  if (!plan.includePath) return { path: plan.path, included: false };
  const current = await read(join(repo, plan.path));
  const ours = current === null || (current.startsWith(CI_HEADER) && / --monitor /.test(current.split('\n', 2)[1] ?? '') === monitor);
  return ours ? { path: plan.path, included: false } : { path: plan.includePath, included: true };
};

const printNextSteps = (plan: CiPlan, provider: CiProvider, out: (line: string) => void, c: CommandContext['c']) => {
  if (plan.secrets.length) {
    out(`\nAdd ${plan.secrets.length === 1 ? 'this' : 'these'} ${provider === 'github' ? `repository secret${plan.secrets.length === 1 ? '' : 's'}` : `CI/CD variable${plan.secrets.length === 1 ? '' : 's'} (masked)`} before the first run:`);
    const width = Math.max(...plan.secrets.map((s) => s.name.length));
    for (const s of plan.secrets) {
      const used = s.usedBy.length > 5 ? `${s.usedBy.slice(0, 5).join(', ')} and ${s.usedBy.length - 5} more` : s.usedBy.join(', ');
      out(`  ${c.bold(s.name.padEnd(width))}  ${s.variable ? `used by {{${s.variable}}} in ` : 'for '}${used}`);
    }
  } else out('\nNo secrets needed.');
  if (provider === 'gitlab' && plan.cron) out(`\nThen add a schedule under Build > Pipeline schedules with the cron "${plan.cron}".`);
  for (const note of plan.notes) out(`\n${c.yellow('!')} ${note}`);
};

const run = async ({ args, o, io, c, version }: CommandContext): Promise<number> => {
  const [folder, ...selectors] = args;
  if (!folder) throw new UsageError('"smartreq ci" needs the workspace folder, e.g. smartreq ci ./api-tests');
  const wanted = text(o, 'provider');
  if (wanted !== undefined && wanted !== 'github' && wanted !== 'gitlab') throw new UsageError(`--provider must be github or gitlab (got "${wanted}").`);
  const monitor = flag(o, 'monitor');
  const every = text(o, 'every');
  if (every !== undefined && !monitor) throw new UsageError('--every sets how often a monitor runs. Add --monitor.');
  if (flag(o, 'allow-protected')) throw new UsageError('--allow-protected is never written to a pipeline. Add it to the file yourself if you need it.');

  const { root, workspace: ws, warnings } = await loadWorkspace(folder);
  warnings.forEach((w) => io.err(c.yellow(`! Skipped ${w}`)));
  const workspaceDir = await realpath(root);
  const found = await findRepo(workspaceDir);
  if (!found && !flag(o, 'print')) throw new UsageError(`${folder} isn't in a Git repository, so there's nowhere to put the file. Run "git init" first, or use --print.`);
  const repo = found ?? (await realpath('.'));
  const inRepo = relative(repo, workspaceDir);
  if (inRepo.startsWith('..') || isAbsolute(inRepo)) throw new UsageError(`${folder} is outside the current folder, so its path in the repository isn't known. Run this from the repository.`);

  const provider = wanted ?? (await detectProvider(repo));
  const flowNames = list(o, 'flow');
  const plan = planCi(ws, {
    provider,
    version,
    dir: posix(inRepo) || '.',
    env: text(o, 'env') ? findEnvironment(ws, text(o, 'env')!) : null,
    // Naming only flows runs only those.
    selected: flowNames.length && !selectors.length ? [] : selectRequests(ws, selectors),
    selectors,
    flows: flowNames.length ? selectFlows(ws, flowNames) : [],
    monitor,
    everyMinutes: every === undefined ? DEFAULT_EVERY : parseEvery(every),
    snapshots: await hasSnapshots(workspaceDir),
    baseline: await exists(join(workspaceDir, 'baseline.json')),
    comment: flag(o, 'comment'),
    secretPrefix: text(o, 'secret-prefix'),
  });

  if (flag(o, 'print')) {
    io.out(plan.content.trimEnd());
    printNextSteps(plan, provider, io.err, c);
    return 0;
  }
  const output = text(o, 'output');
  const target = output ? { path: posix(relative(repo, resolve(output))), included: false } : await targetFile(plan, repo, monitor);
  if (target.path.startsWith('..') || isAbsolute(target.path) || !target.path) throw new UsageError('--output must be a file inside the repository.');
  const file = join(repo, target.path);
  const current = await read(file);
  if (current === null && (await exists(file))) throw new UsageError(`${target.path} exists but can't be read as a file.`);
  if (current !== null && current !== plan.content && !flag(o, 'force')) {
    io.out(createTwoFilesPatch(target.path, target.path, current, plan.content, 'now', 'new').replace(/^=+\n/, '').trimEnd());
    io.err(c.red(`${target.path} already exists, so it wasn't changed. Pass --force to replace it, or --output to write another file.`));
    return 2;
  }
  if (current === plan.content) io.out(`${target.path} is already up to date.`);
  else {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, plan.content, 'utf8');
    io.out(`Wrote ${target.path}`);
  }
  if (target.included) io.out(`\nYou already have a .gitlab-ci.yml. Add this to it:\n  include:\n    - local: ${target.path}`);
  printNextSteps(plan, provider, io.out, c);
  return 0;
};

export const ciCommand: Command = {
  name: 'ci',
  usage: [['smartreq ci    <folder> [selector...] [options]', 'Write a GitHub Actions or GitLab CI file that runs this workspace']],
  help: `
      --provider <name>     github or gitlab (default: worked out from the repository)
      --monitor             Run on a schedule and alert a chat webhook, instead of on every push
      --every <time>        How often a monitor runs, e.g. 15m, 1h, 1d (default 30m)
      --flow <name>         Run this flow; repeatable
      --comment             Also keep one pull request comment up to date (GitHub)
      --secret-prefix <x>   Start every secret name with this, e.g. STAGING
      --output <file>       Write here instead of the usual place
      --print               Print the file and write nothing
      --force               Replace the file if it exists
  Prints the secrets to add before the first run. An existing file is only replaced with --force.
  Example: smartreq ci ./api -e staging "Users"`,
  options: {
    provider: { type: 'string' },
    monitor: { type: 'boolean' },
    every: { type: 'string' },
    flow: { type: 'string', multiple: true },
    'secret-prefix': { type: 'string' },
    output: { type: 'string' },
    print: { type: 'boolean' },
    force: { type: 'boolean' },
  },
  run: async (ctx) => {
    try {
      return await run(ctx);
    } catch (e) {
      if (e instanceof CiError) throw new UsageError(e.message);
      throw e;
    }
  },
};
