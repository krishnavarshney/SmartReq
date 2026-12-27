/**
 * Writes a GitHub Actions or GitLab CI file that runs a workspace with the CLI. Pure: the CLI
 * command and the app's dialog both call planCi() and decide what to do with the text.
 *
 * Rules that hold for every file:
 *  - Workspace names only appear as quoted YAML values in `env:`/`variables:`, as comments, or on
 *    screen. The script reads them as quoted shell variables.
 *  - Nothing here writes --allow-protected or pull_request_target.
 */
import type { Environment, Flow, Workspace } from '../../types';
import { ancestorsOf } from '../../utils/collection';
import { isMutatingMethod } from '../../utils/protectedEnv';
import type { SelectedRequest } from '../run';
import { checkUnambiguous, CiError, commentText, isShellName, refuseExpressions, repoPath, secretNameFor, selectorFor, shellWord, yamlString } from './names';
import { scanVariables } from './secrets';

export { CiError };
export type CiProvider = 'github' | 'gitlab';

export interface CiOptions {
  provider: CiProvider;
  /** The CLI version to pin, normally the one writing the file. */
  version: string;
  /** The workspace folder, relative to the repository. */
  dir: string;
  env: Environment | null;
  /** Requests to run, and the selectors that pick them. No selectors means the whole workspace. */
  selected: SelectedRequest[];
  selectors: string[];
  flows: Flow[];
  /** Run on a schedule and send alerts, instead of on every push. */
  monitor?: boolean;
  /** Minutes between monitor runs (see parseEvery). */
  everyMinutes?: number;
  /** The workspace has saved snapshots to compare with. */
  snapshots?: boolean;
  /** The workspace folder has a baseline.json to compare with. */
  baseline?: boolean;
  /** GitHub: also keep one comment on the pull request up to date. */
  comment?: boolean;
  /** Put in front of every secret name, so two environments can have different values. */
  secretPrefix?: string;
}

export interface CiSecret {
  /** What to call it in the CI system's settings. */
  name: string;
  /** The variable it fills. Unset for the alert webhook. */
  variable?: string;
  usedBy: string[];
}

export interface CiPlan {
  content: string;
  /** Where the file goes, relative to the repository. */
  path: string;
  /** The same, when `path` is taken by a pipeline SmartReq didn't write. */
  includePath?: string;
  secrets: CiSecret[];
  /** Things the user should know or check. */
  notes: string[];
  /** Monitors: when it runs. GitLab keeps this in its settings rather than the file. */
  cron?: string;
  command: string;
}

export const DEFAULT_EVERY = 30;
export const CI_HEADER = '# Made by SmartReq';

/** "15m", "2h" or "1d" in minutes. Only intervals cron can keep evenly are accepted. */
export const parseEvery = (text: string): number => {
  const m = /^(\d+)\s*(m|h|d)$/i.exec(text.trim());
  const minutes = m ? Number(m[1]) * { m: 1, h: 60, d: 1440 }[m[2].toLowerCase() as 'm' | 'h' | 'd'] : 0;
  const even = minutes < 60 ? 60 % minutes === 0 : minutes % 60 === 0 && 1440 % minutes === 0;
  if (!(minutes >= 5) || !even) throw new CiError(`"${text}" can't be used as an interval. Use one that divides an hour or a day evenly, such as 5m, 15m, 30m, 1h, 6h or 1d. The shortest is 5m.`);
  return minutes;
};

/** Spread by workspace, because the start of the hour is when schedulers run late. Same input, same file. */
const cronFor = (every: number, seed: string) => {
  let hash = 0x811c9dc5;
  for (let i = 0; i < seed.length; i++) hash = Math.imul(hash ^ seed.charCodeAt(i), 0x01000193) >>> 0;
  const first = 1 + (hash % (Math.min(every, 60) - 1));
  if (every < 60) return `${first}-59/${every} * * * *`;
  if (every === 60) return `${first} * * * *`;
  return `${first} ${every === 1440 ? (hash >>> 8) % 24 : `*/${every / 60}`} * * *`;
};

const few = (list: string[], n = 3) => `${list.slice(0, n).join(', ')}${list.length > n ? ` and ${list.length - n} more` : ''}`;
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Requests and flows a protected environment lets through. The CLI refuses a run that has any others. */
const onlySafe = (ws: Workspace, o: CiOptions, notes: string[]): Pick<CiOptions, 'selected' | 'selectors' | 'flows'> => {
  if (!o.env?.protected) return o;
  const requests = new Map<string, string>();
  const index = (nodes: Workspace['collections'][number]['children']) => nodes.forEach((n) => (n.type === 'request' ? requests.set(n.id, n.request.method) : index(n.children)));
  ws.collections.forEach((c) => index(c.children));

  const safe = o.selected.filter((s) => !isMutatingMethod(s.item.request.method));
  const flows = o.flows.filter((f) => !f.nodes.some((n) => isMutatingMethod(n.request?.method ?? requests.get(n.requestId) ?? 'GET')));
  const left = [
    ...o.selected.filter((s) => !safe.includes(s)).map((s) => `${s.item.request.method} ${s.path.join(' / ')}`),
    ...o.flows.filter((f) => !flows.includes(f)).map((f) => `flow ${f.name}`),
  ];
  if (!left.length) return o;
  if (!safe.length && !flows.length) throw new CiError(`"${o.env.name}" is a protected environment, and everything selected can change data. Pick requests that only read, or another environment.`);
  notes.push(`"${o.env.name}" is protected, so these were left out because they can change data: ${few(left, 5)}. To run them, add them and --allow-protected to the file yourself.`);
  return {
    selected: safe,
    flows,
    selectors: safe.length === o.selected.length ? o.selectors : safe.map((s) => selectorFor(ws, [...ancestorsOf(ws.collections, s.item.id).map((n) => n.id), s.item.id])),
  };
};

export const planCi = (ws: Workspace, options: CiOptions): CiPlan => {
  const notes: string[] = [];
  const o = { ...options, ...onlySafe(ws, options, notes) };
  const github = o.provider === 'github';
  const monitor = !!o.monitor;
  if (!o.selected.length && !o.flows.length) throw new CiError('Nothing to run. Pick at least one request or flow.');
  if (o.comment && !github) throw new CiError("Pull request comments are only available for GitHub Actions. GitLab's job token can't post comments.");
  if (o.comment && monitor) throw new CiError("A monitor doesn't run on pull requests, so it can't comment on them.");
  if (o.secretPrefix && !/^[A-Za-z][A-Za-z0-9_]*$/.test(o.secretPrefix)) throw new CiError(`"${o.secretPrefix}" can't start a secret name. Use letters, digits and underscores.`);

  const dir = refuseExpressions(repoPath(o.dir), 'folder');
  const envName = o.env && refuseExpressions(checkUnambiguous(ws.environments, o.env, 'environment'), 'environment name');
  options.selectors.forEach((s) => refuseExpressions(s, 'selector'));
  const selectors = o.selectors.map((s) => refuseExpressions(s, 'selector'));
  const flowNames = o.flows.map((f) => refuseExpressions(checkUnambiguous(ws.flows, f, 'flow'), 'flow name'));

  /* What it needs ---------------------------------------------------- */
  const scan = scanVariables(ws, o.env, o.selected, o.flows);
  notes.push(...scan.notes);
  const secrets: (CiSecret & { variable: string })[] = scan.secrets.map((s) => {
    refuseExpressions(s.name, 'variable name');
    if (s.name.includes('=')) throw new CiError(`The variable "${s.name}" has "=" in its name, which --var can't pass. Rename it.`);
    const name = secretNameFor(s.name, o.secretPrefix);
    if (!name) throw new CiError(`The variable "${s.name}" has no Latin letters or digits to make a secret name from. Rename it.`);
    return { name, variable: s.name, usedBy: s.usedBy };
  });
  const byName = new Map<string, string[]>();
  secrets.forEach((s) => byName.set(s.name, [...(byName.get(s.name) ?? []), s.variable]));
  const clashes = [...byName].filter(([, names]) => names.length > 1);
  if (clashes.length) throw new CiError(`These variables would share one secret name. Rename one of each:\n${clashes.map(([name, names]) => `  ${name}: ${names.join(', ')}`).join('\n')}`);

  const vault = secrets.filter((s) => /^vault\./i.test(s.variable));
  if (vault.length) notes.push(`CI can't open the vault on your computer. Copy the ${vault.length === 1 ? 'value' : 'values'} of ${few(vault.map((s) => `{{${s.variable}}}`), 5)} into the CI secrets by hand.`);
  if (scan.undefinedNames.length) notes.push(`${few(scan.undefinedNames.map((v) => `{{${v.name}}}`), 5)} ${scan.undefinedNames.length === 1 ? "isn't" : "aren't"} defined ${envName ? `in "${envName}" or anywhere else` : 'without an environment'}, so ${scan.undefinedNames.length === 1 ? 'it' : 'they'} will be sent as written.`);
  if (!o.env && ws.environments.length) notes.push('No environment is set, so only global, collection and folder variables apply.');
  if (monitor && !o.env?.protected) {
    const writes = o.selected.filter((s) => isMutatingMethod(s.item.request.method));
    if (writes.length) notes.push(`This monitor sends ${plural(writes.length, 'request')} that can change data on every run: ${few(writes.map((s) => `${s.item.request.method} ${s.path.join(' / ')}`))}.`);
  }

  /* Values the script reads as "$NAME" ------------------------------- */
  const values: [string, string][] = [['SMARTREQ_DIR', dir]];
  if (envName) values.push(['SMARTREQ_ENV', envName]);
  selectors.forEach((s, i) => values.push([`SMARTREQ_SELECT_${i + 1}`, s]));
  flowNames.forEach((s, i) => values.push([`SMARTREQ_FLOW_${i + 1}`, s]));

  const secretEnv: [name: string, secret: string][] = [];
  const exports: string[] = [];
  const taken = new Set(secrets.map((s) => s.name));
  const varArgs = secrets.map((s, i) => {
    if (isShellName(s.variable) && (s.variable === s.name || !taken.has(s.variable))) {
      // Read from the environment by the CLI, so the value isn't on a command line.
      secretEnv.push([s.variable, s.name]);
      if (s.variable !== s.name) exports.push(`export ${s.variable}="$${s.name}"`);
      return `--var=${s.variable}`;
    }
    const alias = github ? `SMARTREQ_VAR_${i + 1}` : s.name;
    secretEnv.push([alias, s.name]);
    if (/^[A-Za-z_][\w.-]*$/.test(s.variable)) return `--var="${s.variable}=$${alias}"`;
    values.push([`SMARTREQ_VAR_NAME_${i + 1}`, s.variable]);
    return `--var="$SMARTREQ_VAR_NAME_${i + 1}=$${alias}"`;
  });

  /* The commands ----------------------------------------------------- */
  const pinned = `smartreq@${/^\d+\.\d+\.\d+[\w.+-]*$/.test(o.version) ? o.version : 'latest'}`;
  const commandFor = (kind: 'run' | 'flow') => {
    const count = kind === 'run' ? selectors.length : flowNames.length;
    const prefix = kind === 'run' ? 'SMARTREQ_SELECT' : 'SMARTREQ_FLOW';
    const report = kind === 'run' ? 'api' : 'flows';
    return [
      `npx --yes ${pinned} ${kind} "$SMARTREQ_DIR"`,
      ...(envName ? ['--env="$SMARTREQ_ENV"'] : []),
      ...varArgs,
      ...(monitor ? ['--timeout=10000', '--notify="$ALERT_WEBHOOK_URL"'] : []),
      ...(kind === 'run' && o.baseline && !monitor ? ['--baseline="$SMARTREQ_DIR/baseline.json"', '--json=reports/api.json'] : []),
      ...(kind === 'run' && o.snapshots ? ['--snapshots'] : []),
      ...(monitor && github ? [] : [`--junit=reports/${report}.xml`]),
      ...(github ? ['--summary="$GITHUB_STEP_SUMMARY"'] : []),
      ...(o.comment ? ['--comment'] : []),
      // After "--", so a name that starts with a dash is still a name.
      ...(count ? [`-- ${Array.from({ length: count }, (_, i) => `"$${prefix}_${i + 1}"`).join(' ')}`] : []),
    ];
  };
  const kinds = [...(o.selected.length ? (['run'] as const) : []), ...(o.flows.length ? (['flow'] as const) : [])];

  const listed: CiSecret[] = [...secrets, ...(monitor ? [{ name: 'ALERT_WEBHOOK_URL', usedBy: ['alerts (a Slack, Teams, Discord or Google Chat webhook)'] }] : [])];
  if (monitor && taken.has('ALERT_WEBHOOK_URL')) throw new CiError('A variable maps to ALERT_WEBHOOK_URL, which the monitor uses for alerts. Rename the variable or use a secret prefix.');
  const cron = monitor ? cronFor(o.everyMinutes ?? DEFAULT_EVERY, `${ws.id}\n${envName ?? ''}`) : undefined;
  const command = [
    `npx ${pinned} ci ${shellWord(dir)}`,
    ...(envName ? [`--env=${shellWord(envName)}`] : []),
    `--provider=${o.provider}`,
    ...(monitor ? ['--monitor', `--every=${everyText(o.everyMinutes ?? DEFAULT_EVERY)}`] : []),
    ...(o.comment ? ['--comment'] : []),
    ...(o.secretPrefix ? [`--secret-prefix=${o.secretPrefix}`] : []),
    ...options.flows.map((f) => `--flow=${shellWord(f.name)}`),
    ...(options.selectors.length ? ['--', ...options.selectors.map(shellWord)] : []),
  ].join(' ');

  const settings = github ? 'repository secrets (Settings > Secrets and variables > Actions)' : 'CI/CD variables (Settings > CI/CD > Variables, masked, with "Expand variable reference" off)';
  const head = [
    `${CI_HEADER}. To update it, run this again with --force:`,
    `#   ${commentText(command)}`,
    ...(listed.length ? ['#', `# Needs these ${settings}:`, ...listed.map((s) => `#   ${s.name}: ${commentText(`${s.variable ? `{{${s.variable}}} in ` : 'for '}${few(s.usedBy)}`)}`)] : []),
  ];
  const refresh = [
    `npx ${pinned} run ${shellWord(dir)}`,
    ...(envName ? [`--env=${shellWord(envName)}`] : []),
    ...secrets.map((s) => `--var=${shellWord(s.variable)}`),
    `--json=${shellWord(`${dir}/baseline.json`)}`,
    ...(selectors.length ? ['--', ...selectors.map(shellWord)] : []),
  ].join(' ');
  const render = { head, monitor, cron, values, secretEnv, exports, commands: kinds.map((k) => ({ kind: k, lines: commandFor(k) })), hasSecrets: secrets.length > 0, comment: !!o.comment, refresh: o.baseline && !monitor && o.selected.length ? commentText(refresh) : undefined };
  return {
    content: (github ? githubFile : gitlabFile)(render),
    path: github ? `.github/workflows/${monitor ? 'api-monitor' : 'api-tests'}.yml` : '.gitlab-ci.yml',
    ...(github ? {} : { includePath: `.gitlab/smartreq-${monitor ? 'monitor' : 'tests'}.yml` }),
    secrets: listed,
    notes,
    cron,
    command,
  };
};

const everyText = (minutes: number) => (minutes === 1440 ? '1d' : minutes >= 60 ? `${minutes / 60}h` : `${minutes}m`);

interface Render {
  head: string[];
  monitor: boolean;
  cron?: string;
  values: [string, string][];
  secretEnv: [name: string, secret: string][];
  exports: string[];
  commands: { kind: 'run' | 'flow'; lines: string[] }[];
  hasSecrets: boolean;
  comment: boolean;
  /** The command that updates the baseline, when there is one. */
  refresh?: string;
}

const baselineHelp = (r: Render) => (r.refresh ? ['', '# After an intended API change, update the baseline on your computer and commit it:', `#   ${r.refresh}`] : []);

const indent = (lines: string[], by: number) => lines.map((l) => (l ? ' '.repeat(by) + l : l));
const continued = (lines: string[]) => lines.map((l, i) => `${i ? '  ' : ''}${l}${i < lines.length - 1 ? ' \\' : ''}`);
/** Which of the values a command mentions. */
const usedIn = (lines: string[], values: [string, string][]) => values.filter(([name]) => lines.some((l) => new RegExp(`\\$${name}\\b`).test(l)));

const githubFile = (r: Render): string => {
  const step = ({ kind, lines }: Render['commands'][number], i: number) => [
    `- name: ${r.monitor ? 'Check' : 'Run'} API ${kind === 'run' ? 'requests' : 'flows'}`,
    ...(i > 0 ? ['  if: ${{ !cancelled() }}'] : []),
    '  env:',
    ...usedIn(lines, r.values).map(([name, value]) => `    ${name}: ${yamlString(value)}`),
    ...r.secretEnv.map(([name, secret]) => `    ${name}: \${{ secrets.${secret} }}`),
    ...(r.monitor ? ['    ALERT_WEBHOOK_URL: ${{ secrets.ALERT_WEBHOOK_URL }}'] : []),
    ...(r.comment ? ['    GITHUB_TOKEN: ${{ github.token }}'] : []),
    '  run: |',
    ...indent(continued(lines), 4),
    '',
  ];
  return `${[
    ...r.head,
    `name: API ${r.monitor ? 'monitor' : 'tests'}`,
    '',
    'on:',
    ...(r.monitor
      ? [
          '  # GitHub can start scheduled runs several minutes late, and turns them off in public',
          '  # repositories after 60 days without activity.',
          '  schedule:',
          `    - cron: '${r.cron}'`,
          '  workflow_dispatch:',
        ]
      : ['  push:', '  pull_request:']),
    '',
    'permissions:',
    '  contents: read',
    ...(r.comment ? ['  pull-requests: write # for the pull request comment'] : []),
    '',
    'jobs:',
    '  api:',
    ...(r.hasSecrets && !r.monitor
      ? [
          "    # GitHub doesn't give secrets to pull requests from forks or to Dependabot, so every request",
          '    # that signs in would fail. The job is skipped for them. Run it on a branch in this',
          '    # repository after reviewing the change.',
          '    if: >-',
          "      github.actor != 'dependabot[bot]' &&",
          "      (github.event_name != 'pull_request' || github.event.pull_request.head.repo.full_name == github.repository)",
        ]
      : []),
    '    runs-on: ubuntu-latest',
    `    timeout-minutes: ${r.monitor ? 10 : 15}`,
    '    steps:',
    '      - uses: actions/checkout@v4',
    '      - uses: actions/setup-node@v4',
    '        with:',
    '          node-version: 22',
    '',
    ...indent(r.commands.flatMap(step), 6),
    ...(r.monitor ? [] : ['      - uses: actions/upload-artifact@v4', '        if: always()', '        with:', '          name: api-reports', '          path: reports/']),
    ...baselineHelp(r),
  ]
    .join('\n')
    .trimEnd()}\n`;
};

const gitlabFile = (r: Render): string => {
  const many = r.commands.length > 1;
  const script = [
    ...r.exports,
    ...(many ? ['status=0'] : []),
    ...r.commands.flatMap(({ lines }) => {
      const out = continued(lines);
      return many ? [...out.slice(0, -1), `${out[out.length - 1]} || status=1`] : out;
    }),
    ...(many ? ['exit $status'] : []),
  ];
  return `${[
    ...r.head,
    ...(r.monitor ? ['#', `# GitLab keeps schedules in its settings: add one under Build > Pipeline schedules with "${r.cron}".`] : []),
    `api-${r.monitor ? 'monitor' : 'tests'}:`,
    '  image: node:22',
    '  rules:',
    ...(r.monitor
      ? ["    - if: '$CI_PIPELINE_SOURCE == \"schedule\"'"]
      : [
          ...(r.hasSecrets
            ? [
                "    # Merge requests from forks don't get this project's variables, so every request that signs",
                '    # in would fail. The job is skipped for them.',
                "    - if: '$CI_PIPELINE_SOURCE == \"merge_request_event\" && $CI_MERGE_REQUEST_SOURCE_PROJECT_ID != $CI_MERGE_REQUEST_PROJECT_ID'",
                '      when: never',
              ]
            : []),
          "    - if: '$CI_PIPELINE_SOURCE == \"merge_request_event\"'",
          '    # A branch with an open merge request already runs there.',
          "    - if: '$CI_PIPELINE_SOURCE == \"push\" && $CI_OPEN_MERGE_REQUESTS'",
          '      when: never',
          "    - if: '$CI_PIPELINE_SOURCE == \"push\"'",
        ]),
    '  variables:',
    ...r.values.flatMap(([name, value]) => [`    ${name}:`, `      value: ${yamlString(value)}`, '      expand: false']),
    '  script:',
    '    - |',
    ...indent(script, 6),
    '  artifacts:',
    '    when: always',
    '    paths:',
    '      - reports/',
    '    reports:',
    '      junit: reports/*.xml',
    ...baselineHelp(r),
  ].join('\n')}\n`;
};
