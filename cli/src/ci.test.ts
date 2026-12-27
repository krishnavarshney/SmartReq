// @vitest-environment node
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { spawnSync } from 'node:child_process';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import yaml from 'js-yaml';
import MarkdownIt from 'markdown-it';
import { workspaceToFiles } from '../../src/storage/fileFormat';
import { createDefaultRequest } from '../../src/utils/collection';
import { CI_HEADER, parseEvery, planCi, type CiOptions } from '../../src/engine/ci/pipeline';
import { secretNameFor, selectorFor } from '../../src/engine/ci/names';
import { scanVariables } from '../../src/engine/ci/secrets';
import type { ApiRequest, Collection, Environment, Flow, KeyValueItem, RequestItem, RequestNode, Workspace } from '../../src/types';
import cliPackage from '../package.json';
import { COMMENT_LIMIT } from './comment';
import { main, type Io } from './main';
import type { CaseResult } from './run';
import { summarize } from './report';
import { selectFlows, selectRequests } from './select';
import { SUMMARY_LIMIT, toMarkdown } from './summary';

/* Builders ------------------------------------------------------------ */

let id = 0;
const kv = (key: string, value = '', enabled = true): KeyValueItem => ({ id: ++id, key, value, enabled });
const req = (name: string, request: Partial<ApiRequest> = {}): RequestItem => ({ id: `r${++id}`, type: 'request', name, responses: [], request: { ...createDefaultRequest(), headers: [], queryParams: [], url: 'https://api.test/x', ...request } });
const col = (name: string, children: RequestNode[], extra: Partial<Collection> = {}): Collection => ({ id: `c${++id}`, type: 'collection', name, children, ...extra });
const environment = (name: string, variables: KeyValueItem[] = [], extra: Partial<Environment> = {}): Environment => ({ id: `e${++id}`, name, variables, ...extra });
const workspace = (collections: Collection[], extra: Partial<Workspace> = {}): Workspace => ({ id: 'ws', name: 'Demo', collections, globals: [], environments: [], activeEnvironmentId: null, flows: [], ...extra });
const step = (name: string, request: Partial<ApiRequest>, extra: Record<string, unknown> = {}) => ({ id: `n${++id}`, requestId: '', name, extractions: [], request: { ...createDefaultRequest(), headers: [], url: 'https://api.test/x', ...request }, ...extra });

const secretsOf = (ws: Workspace, env: Environment | null = null, flows: Flow[] = []) => scanVariables(ws, env, flows.length ? [] : selectRequests(ws, []), flows).secrets.map((s) => s.name).sort();
const plan = (ws: Workspace, o: Partial<CiOptions> = {}) => planCi(ws, { provider: 'github', version: '9.9.9', dir: 'api', env: ws.environments[0] ?? null, selectors: [], selected: o.selected ?? selectRequests(ws, o.selectors ?? []), flows: [], ...o });

interface GithubFile {
  on: Record<string, unknown>;
  permissions: Record<string, string>;
  jobs: { api: { if?: string; steps: { name?: string; uses?: string; run?: string; env?: Record<string, string> }[] } };
}
type GitlabFile = Record<string, { rules: { if: string; when?: string }[]; variables: Record<string, { value: string; expand: boolean }>; script: string[]; artifacts: { reports: { junit: string } } }>;
const github = (text: string) => yaml.load(text) as GithubFile;
const gitlab = (text: string) => yaml.load(text) as GitlabFile;

const temp: string[] = [];
const tempDir = async () => {
  const dir = await mkdtemp(join(tmpdir(), 'smartreq-ci-'));
  temp.push(dir);
  return dir;
};
const closers: (() => void)[] = [];
const serve = async (handler: RequestListener) => {
  const server = createServer(handler);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  closers.push(() => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
};
afterEach(async () => {
  closers.splice(0).forEach((c) => c());
  await Promise.all(temp.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

const save = async (ws: Workspace, dir: string) => {
  for (const [path, content] of Object.entries(workspaceToFiles(ws))) {
    await mkdir(dirname(join(dir, path)), { recursive: true });
    await writeFile(join(dir, path), content);
  }
};
const cli = async (args: string[], env: NodeJS.ProcessEnv = {}) => {
  const out: string[] = [];
  const err: string[] = [];
  const io: Io = { out: (l) => out.push(l), err: (l) => err.push(l), color: false, env };
  return { code: await main(args, io), out: out.join('\n'), err: err.join('\n') };
};

/* Secrets ------------------------------------------------------------- */

describe('secret scan', () => {
  it('finds a secret wherever a request can use it', () => {
    const places: Partial<ApiRequest>[] = [
      { url: 'https://api.test/{{token}}' },
      { url: 'https://api.test/x?k={{token}}' },
      { queryParams: [kv('k', '{{token}}')] },
      { headers: [kv('{{ token }}', 'x')] },
      { pathVariables: [kv('id', '{{TOKEN}}')] },
      { method: 'POST', body: { type: 'json', jsonBody: '{"a":"{{token}}"}' } },
      { method: 'POST', body: { type: 'raw', rawBody: '{{token}}' } },
      { method: 'POST', body: { type: 'graphql', graphqlQuery: '{ a }', graphqlVariables: '{"a":"{{token}}"}' } },
      { method: 'POST', body: { type: 'form-data', formData: [kv('a', '{{token}}')] } },
      { method: 'POST', body: { type: 'x-www-form-urlencoded', urlEncoded: [kv('a', '{{token}}')] } },
      { auth: { type: 'bearer', token: '{{token}}' } },
      { auth: { type: 'basic', basicUser: 'me', basicPass: '{{token}}' } },
      { auth: { type: 'apiKey', apiKeyKey: 'X-Key', apiKeyValue: '{{token}}' } },
      { auth: { type: 'oauth2', oauth2: { grantType: 'client_credentials', accessToken: '{{token}}' } } },
      { preRequestScript: "pm.request.headers.add({key:'a', value: pm.environment.get('token')})" },
      { testScript: 'pm.variables.get("token")' },
      { preRequestScript: "const url = 'https://x.test'; pm.variables.replaceIn('{{token}}')" },
    ];
    for (const place of places) expect(secretsOf(workspace([col('A', [req('r', place)])], { globals: [kv('token')] })), JSON.stringify(place)).toEqual(['token']);
  });

  it('leaves out what is not sent', () => {
    const unused: Partial<ApiRequest>[] = [
      { headers: [kv('a', '{{token}}', false)] },
      { method: 'GET', body: { type: 'json', jsonBody: '{{token}}' } },
      { method: 'POST', body: { type: 'json', jsonBody: '{"a":1} // {{token}}', rawBody: '{{token}}' } },
      { auth: { type: 'none', token: '{{token}}' } },
      { protocol: 'ws', url: 'wss://api.test/{{token}}' },
      { testScript: "// pm.environment.get('token')" },
      { preRequestScript: "pm.variables.set('token', 'x')", headers: [kv('a', '{{token}}')] },
      { url: 'https://api.test/{{$guid}}' },
    ];
    for (const place of unused) expect(secretsOf(workspace([col('A', [req('r', place)])], { globals: [kv('token')] })), JSON.stringify(place)).toEqual([]);
  });

  it('follows inherited auth, folder variables and variables that point at variables', () => {
    const inFolder = req('Inside', { auth: { type: 'inherit' }, headers: [kv('X-Sig', '{{signature}}')] });
    const ws = workspace(
      [
        col('A', [{ id: 'f', type: 'folder', name: 'F', children: [inFolder], variables: [kv('signature', 'v1-{{signingSecret}}')] }], { auth: { type: 'bearer', token: '{{adminToken}}' } }),
        col('B', [req('Other', { headers: [kv('a', '{{otherSecret}}')] })]),
      ],
      { globals: [kv('unusedSecret')] }
    );
    const scan = (selectors: string[]) => scanVariables(ws, null, selectRequests(ws, selectors), []).secrets.map((s) => s.name).sort();
    expect(scan(['A'])).toEqual(['adminToken', 'signingSecret']);
    expect(scan(['B'])).toEqual(['otherSecret']);
  });

  it('does not ask for a value an earlier request sets, and does for one set later', () => {
    const login = req('Login', { testScript: "pm.environment.set('sessionToken', pm.response.json().t)" });
    const use = req('Use', { headers: [kv('a', '{{sessionToken}}')] });
    expect(secretsOf(workspace([col('A', [login, use])]))).toEqual([]);
    expect(secretsOf(workspace([col('A', [use, login])]))).toEqual(['sessionToken']);
  });

  it('follows flow steps: extracted values, step references and inputs', () => {
    const flow = {
      id: 'f',
      name: 'F',
      nodes: [
        step('Login', { headers: [kv('a', '{{clientSecret}}')] }, { extractions: [{ id: 'x', name: 'authToken', source: 'BODY_JSON', path: 't' }] }),
        // The input fills {{password}}, so what it's filled from is needed and {{password}} isn't.
        step('Use', { headers: [kv('a', '{{authToken}} {{password}} {{steps.1.body.token}}')] }, { inputs: { password: '{{adminPassword}}' } }),
      ],
    } as Flow;
    expect(secretsOf(workspace([], { flows: [flow] }), null, [flow])).toEqual(['adminPassword', 'clientSecret']);
  });

  it('explains credentials CI cannot get by itself', () => {
    const ws = workspace([col('A', [req('r', { auth: { type: 'inherit' }, headers: [kv('a', '{{vault.stripe}} {{nope}}')] })], { auth: { type: 'bearer', token: 'typed-in' } })]);
    const p = plan(ws);
    expect(p.secrets).toEqual([{ name: 'VAULT_STRIPE', variable: 'vault.stripe', usedBy: ['A / r'] }]);
    expect(p.content).toContain('--var="vault.stripe=$SMARTREQ_VAR_1"');
    expect(p.notes.join('\n')).toMatch(/can't open the vault/);
    expect(p.notes.join('\n')).toMatch(/auth settings of "A" isn't committed/);
    expect(p.notes.join('\n')).toMatch(/\{\{nope\}\} isn't defined/);
    expect(p.content).not.toContain('typed-in');
  });
});

describe('secret names', () => {
  it('maps variable names, and stops when two map to one', () => {
    expect(['apiKey', 'api-key', 'webhook secret', 'OAuthToken', 'x.y', '1token', 'githubToken', 'clé'].map((n) => secretNameFor(n))).toEqual(['API_KEY', 'API_KEY', 'WEBHOOK_SECRET', 'O_AUTH_TOKEN', 'X_Y', 'API_1TOKEN', 'API_GITHUB_TOKEN', 'CLE']);
    const ws = workspace([col('A', [req('r', { headers: [kv('a', '{{apiKey}} {{api-key}}')] })])]);
    expect(() => plan(ws)).toThrow('API_KEY: apiKey, api-key');
  });

  it('never sets a variable the shell or Node acts on', () => {
    const ws = workspace([col('A', [req('r', { headers: [kv('a', '{{NODE_AUTH_TOKEN}} {{GITHUB_TOKEN}} {{BASH_ENV_SECRET}}')] })])]);
    const env = github(plan(ws).content).jobs.api.steps[2].env!;
    expect(Object.keys(env)).toEqual(['SMARTREQ_DIR', 'SMARTREQ_VAR_1', 'SMARTREQ_VAR_2', 'SMARTREQ_VAR_3']);
  });
});

/* Files --------------------------------------------------------------- */

const demo = () => {
  const ws = workspace([col('Users', [req('Get', { headers: [kv('a', '{{apiKey}}')] }), req('Create', { method: 'POST' })]), col('Open', [req('Ping')])], {
    environments: [environment('Staging', [kv('apiKey')]), environment('Production', [kv('apiKey')], { protected: true })],
  });
  ws.flows = [{ id: 'f1', name: 'Journey', nodes: [step('One', {})] }, { id: 'f2', name: 'Signup', nodes: [step('Two', { method: 'POST' })] }];
  return ws;
};

describe('generated files', () => {
  it('writes a GitHub test pipeline', () => {
    const file = github(plan(demo(), { selectors: ['Users'], snapshots: true }).content);
    expect(file.on).toEqual({ push: null, pull_request: null });
    expect(file.permissions).toEqual({ contents: 'read' });
    expect(file.jobs.api.if).toContain('github.event.pull_request.head.repo.full_name == github.repository');
    const run = file.jobs.api.steps[2];
    expect(run.env).toEqual({ SMARTREQ_DIR: './api', SMARTREQ_ENV: 'Staging', SMARTREQ_SELECT_1: 'Users', apiKey: '${{ secrets.API_KEY }}' });
    expect(run.run).toContain('npx --yes smartreq@9.9.9 run "$SMARTREQ_DIR"');
    expect(run.run).toContain('--snapshots');
    expect(run.run).toContain('--summary="$GITHUB_STEP_SUMMARY"');
    expect(file.jobs.api.steps.map((s) => s.uses).filter(Boolean)).toEqual(['actions/checkout@v4', 'actions/setup-node@v4', 'actions/upload-artifact@v4']);
  });

  it('runs for forks when nothing secret is needed', () => {
    expect(github(plan(demo(), { selectors: ['Open'] }).content).jobs.api.if).toBeUndefined();
    expect(gitlab(plan(demo(), { selectors: ['Open'], provider: 'gitlab' }).content)['api-tests'].rules[0]).toEqual({ if: '$CI_PIPELINE_SOURCE == "merge_request_event"' });
  });

  it('writes a GitLab test pipeline', () => {
    const job = gitlab(plan(demo(), { provider: 'gitlab', selectors: ['Users'] }).content)['api-tests'];
    expect(job.rules[0]).toEqual({ if: '$CI_PIPELINE_SOURCE == "merge_request_event" && $CI_MERGE_REQUEST_SOURCE_PROJECT_ID != $CI_MERGE_REQUEST_PROJECT_ID', when: 'never' });
    expect(job.variables.SMARTREQ_ENV).toEqual({ value: 'Staging', expand: false });
    expect(job.script[0]).toContain('export apiKey="$API_KEY"');
    expect(job.artifacts.reports).toEqual({ junit: 'reports/*.xml' });
  });

  it('writes monitors that start off the hour and come out the same every time', () => {
    const p = plan(demo(), { monitor: true, everyMinutes: 15, selectors: ['Open'] });
    expect(p.cron).toMatch(/^([1-9]|1[0-4])-59\/15 \* \* \* \*$/);
    expect(plan(demo(), { monitor: true, everyMinutes: 15, selectors: ['Open'] }).cron).toBe(p.cron);
    const file = github(p.content);
    expect(file.on).toEqual({ schedule: [{ cron: p.cron }], workflow_dispatch: null });
    expect(file.jobs.api.steps[2].run).toContain('--notify="$ALERT_WEBHOOK_URL"');
    expect(p.secrets.map((s) => s.name)).toEqual(['ALERT_WEBHOOK_URL']);
    expect(plan(demo(), { monitor: true, everyMinutes: 360 }).cron).toMatch(/^\d+ \*\/6 \* \* \*$/);
  });

  it('accepts only intervals cron keeps evenly', () => {
    expect(['5m', '30m', '1h', '90m', '6h', '1d'].filter((t) => { try { return parseEvery(t); } catch { return false; } })).toEqual(['5m', '30m', '1h', '6h', '1d']);
    for (const bad of ['0m', '1m', '7m', '5h', '2d', 'soon', '-5m']) expect(() => parseEvery(bad), bad).toThrow('interval');
  });

  it('leaves out requests and flows that change data on a protected environment', () => {
    const ws = demo();
    const env = ws.environments[1];
    const p = plan(ws, { env, flows: ws.flows });
    const { env: values } = github(p.content).jobs.api.steps[2];
    expect(values).toMatchObject({ SMARTREQ_SELECT_1: 'Users/Get', SMARTREQ_SELECT_2: 'Open/Ping' });
    expect(p.content).not.toMatch(/SMARTREQ_FLOW_2/);
    expect(p.notes[0]).toContain('POST Users / Create, flow Signup');
    expect(() => plan(ws, { env, selectors: ['Users/Create'] })).toThrow('protected');
  });

  it('never writes the unsafe options', () => {
    for (const provider of ['github', 'gitlab'] as const)
      for (const monitor of [false, true])
        for (const comment of [false, true]) {
          if (comment && (monitor || provider === 'gitlab')) continue;
          const ws = demo();
          for (const env of ws.environments) {
            const { content } = plan(ws, { provider, monitor, comment, env, flows: ws.flows });
            expect(content).not.toMatch(/pull_request_target|--allow-protected/);
            if (provider === 'github') expect(github(content).permissions).toEqual({ contents: 'read', ...(comment ? { 'pull-requests': 'write' } : {}) });
          }
        }
  });

  it('matches the files in examples/github-actions', async () => {
    // After a version bump: npx vitest run cli/src/ci.test.ts -u
    const examples = join(__dirname, '../../examples/github-actions');
    const api = (secretPrefix: string, protectedEnv: boolean) => {
      const env = environment(secretPrefix === 'PROD' ? 'production' : 'staging', [kv('apiToken')], { protected: protectedEnv });
      const get = req('Health', { auth: { type: 'inherit' } });
      return { ...workspace([col('Smoke', [get], { auth: { type: 'bearer', token: '{{apiToken}}' } })], { environments: [env] }), id: 'example' };
    };
    const file = (o: Partial<CiOptions>, ws: Workspace) => {
      const p = plan(ws, { version: cliPackage.version, ...o });
      return `# Copy to ${p.path} in the repository that holds your SmartReq folder,\n# or make one for your own workspace with the command below.\n#\n${p.content}`;
    };
    await expect(file({ baseline: true, secretPrefix: 'STAGING' }, api('STAGING', false))).toMatchFileSnapshot(join(examples, 'api-tests.yml'));
    await expect(file({ monitor: true, everyMinutes: 15, selectors: ['Smoke'], secretPrefix: 'PROD' }, api('PROD', true))).toMatchFileSnapshot(join(examples, 'api-monitor.yml'));
  });
});

/* Injection ----------------------------------------------------------- */

describe('hostile names', () => {
  const canary = 'PWNED';
  const HOSTILE = [
    `$(touch ${canary})`,
    `\`touch ${canary}\``,
    `"; touch ${canary}; "`,
    `'; touch ${canary}; '`,
    `a\n      - run: touch ${canary}\n#`,
    `x" \\\n touch ${canary}`,
    `--allow-protected`,
    `-- -x`,
    `$HOME \${PATH} $SMARTREQ_DIR`,
    `# not a comment: {a: [b`,
    `a\u2028- b\u0085- c`,
    `!!js/function x & *y %z @w`,
  ];

  /** Run a script with a fake npx that records its arguments, one JSON array per call. */
  const record = async (shell: string, script: string, env: Record<string, string>) => {
    const dir = await tempDir();
    const log = join(dir, 'calls');
    await mkdir(join(dir, 'bin'));
    await writeFile(join(dir, 'bin/npx'), `#!${process.execPath}\nrequire('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify({ args: process.argv.slice(2), env: process.env }) + '\\n');\n`);
    await chmod(join(dir, 'bin/npx'), 0o755);
    const r = spawnSync(shell, ['-e', '-c', script], { cwd: dir, env: { PATH: `${dir}/bin:/usr/bin:/bin`, GITHUB_STEP_SUMMARY: `${dir}/summary`, ...env }, encoding: 'utf8' });
    const calls = (await readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map((l) => JSON.parse(l) as { args: string[]; env: Record<string, string> });
    const ran = await readFile(join(dir, canary)).then(() => true, () => false);
    return { status: r.status, stderr: r.stderr, calls, ran };
  };

  const hostile = (name: string) => {
    const ws = workspace([col(name, [req(name, { headers: [kv('a', '{{apiKey}} {{it\'s a "secret" $(touch PWNED)}}')] })])], { environments: [environment(name, [kv('apiKey')])] });
    ws.flows = [{ id: 'f', name, nodes: [step(name, {})] }];
    return ws;
  };

  it.each(HOSTILE)('stays a name in the shell: %j', async (name) => {
    const ws = hostile(name);
    // As the CLI would pick them, from the folder's own names.
    const selectors = [selectorFor(ws, [ws.collections[0].id])];
    for (const monitor of [false, true]) {
      const base = { dir: `my ${name.replace(/[\n/]/g, '')}`, selectors, selected: selectRequests(ws, []), flows: ws.flows, monitor };
      const steps = github(plan(ws, base).content).jobs.api.steps;
      expect(steps.filter((s) => s.run)).toHaveLength(2);
      const job = gitlab(plan(ws, { ...base, provider: 'gitlab' }).content)[monitor ? 'api-monitor' : 'api-tests'];
      const fill = (env: Record<string, string>) => Object.fromEntries(Object.entries(env).map(([k, v]) => [k, v.startsWith('${{ secrets.') ? `$(touch ${canary})` : v]));
      const runs = [
        ...(await Promise.all(steps.filter((s) => s.run).map((s) => record('bash', s.run!, fill(s.env!))))),
        await record('sh', job.script.join('\n'), { ...Object.fromEntries(Object.entries(job.variables).map(([k, v]) => [k, v.value])), API_KEY: `$(touch ${canary})`, IT_S_A_SECRET_TOUCH_PWNED: `$(touch ${canary})` }),
      ];
      for (const r of runs) {
        expect(r.status, r.stderr).toBe(0);
        expect(r.ran).toBe(false);
        for (const call of r.calls) {
          const kind = call.args[2];
          expect(call.args.slice(0, 2)).toEqual(['--yes', 'smartreq@9.9.9']);
          expect(call.args[3]).toBe(`./${base.dir}`);
          expect(call.args[4]).toBe(`--env=${name}`);
          expect(call.args.slice(call.args.indexOf('--') + 1)).toEqual([kind === 'run' ? selectors[0] : name]);
          expect(call.args).toContain('--var=apiKey');
          expect(call.env.apiKey).toBe(`$(touch ${canary})`);
          expect(call.args).toContain(`--var=it's a "secret" $(touch PWNED)=$(touch ${canary})`);
        }
      }
      expect(runs.flatMap((r) => r.calls)).toHaveLength(4);
    }
  });

  it('refuses CI expressions, which quoting cannot make safe', () => {
    const name = '${{ secrets.OTHER }}';
    expect(() => plan(workspace([col('A', [req('r')])], { environments: [environment(name)] }))).toThrow('Rename it');
    expect(() => plan(workspace([col(name, [req('r')])]), { selectors: [name] })).toThrow('Rename it');
    expect(() => plan(workspace([col('A', [req('r')])]), { dir: name })).toThrow('Rename it');
    const flow = { id: 'f', name, nodes: [step('s', {})] };
    expect(() => plan(workspace([], { flows: [flow] }), { selected: [], flows: [flow] })).toThrow('Rename it');
    // A request name only ever appears in a comment.
    expect(() => github(plan(workspace([col('A', [req(name, { headers: [kv('a', '{{apiKey}}')] })])])).content)).not.toThrow();
  });

  it('refuses folders outside the repository', () => {
    for (const dir of ['../x', '/etc', 'a/../../b', 'C:\\x']) expect(() => plan(demo(), { dir }), dir).toThrow("isn't a folder inside");
  });

  it('writes selectors that pick exactly what was meant, or stops', () => {
    const ws = workspace([col('a/b', [req('x')]), col('Users', [req('One'), req('one')])]);
    expect(selectorFor(ws, [ws.collections[0].id])).toBe('a-b');
    expect(() => selectorFor(ws, [ws.collections[1].id, ws.collections[1].children[1].id])).toThrow('tell "one" apart');
    const other = workspace([col('注文', []), col('ユーザー', [])]);
    expect(() => selectorFor(other, [other.collections[1].id])).toThrow('Latin');
  });

  it('runs for real: the recorded arguments pass through the CLI against a server', async () => {
    const seen: string[] = [];
    const url = await serve((q, res) => {
      seen.push(`${q.url} ${q.headers['x-api-key']}`);
      res.end('{}');
    });
    const ws = workspace([col('Users & "co"', [req('Get', { url: '{{baseUrl}}/users', headers: [kv('X-Api-Key', '{{apiKey}}')] })])], { environments: [environment("Bob's", [kv('baseUrl', url), kv('apiKey')])] });
    ws.flows = [{ id: 'f', name: 'Go $HOME', nodes: [step('One', { url: '{{baseUrl}}/flow' })] }];
    const steps = github(plan(ws, { selectors: ['Users & "co"'], flows: ws.flows }).content).jobs.api.steps.filter((s) => s.run);
    const dir = await tempDir();
    await save(ws, join(dir, 'api'));
    for (const s of steps) {
      const { calls } = await record('bash', s.run!, { ...s.env!, apiKey: 'k-123456' });
      // Same arguments, with the paths moved into the temporary folder.
      const args = calls[0].args.slice(2).map((a) => (a === './api' ? join(dir, 'api') : a.replace('=reports/', `=${dir}/reports/`)));
      const r = await cli(args, calls[0].env);
      expect(r.err).toBe('');
      expect(r.code).toBe(0);
      expect(await readFile(calls[0].env.GITHUB_STEP_SUMMARY, 'utf8')).toContain('1 passed');
    }
    expect(seen).toEqual(['/users k-123456', '/flow undefined']);
    expect(await readFile(join(dir, 'reports/api.xml'), 'utf8')).toContain('<testsuites');
  });
});

/* The command --------------------------------------------------------- */

describe('smartreq ci', () => {
  let repo: string;
  const setup = async (dir = 'services/api') => {
    repo = await tempDir();
    await mkdir(join(repo, '.git'));
    await save(demo(), join(repo, dir));
    return join(repo, dir);
  };
  const file = (path: string) => readFile(join(repo, path), 'utf8');

  it('writes into the repository around the workspace and lists the secrets', async () => {
    const dir = await setup();
    const r = await cli(['ci', dir, '-e', 'staging', 'Users']);
    expect(r).toMatchObject({ code: 0, err: '' });
    expect(r.out).toContain('Wrote .github/workflows/api-tests.yml');
    expect(r.out).toMatch(/API_KEY {2}used by \{\{apiKey\}\} in Users \/ Get/);
    expect(github(await file('.github/workflows/api-tests.yml')).jobs.api.steps[2].env!.SMARTREQ_DIR).toBe('./services/api');
    expect((await cli(['ci', dir, '-e', 'staging', 'Users'])).out).toContain('already up to date');
  });

  it('never overwrites a file without --force', async () => {
    const dir = await setup();
    await mkdir(join(repo, '.github/workflows'), { recursive: true });
    await writeFile(join(repo, '.github/workflows/api-tests.yml'), 'mine: true\n');
    const r = await cli(['ci', dir]);
    expect(r.code).toBe(2);
    expect(r.out).toContain('-mine: true');
    expect(r.err).toContain('--force');
    expect(await file('.github/workflows/api-tests.yml')).toBe('mine: true\n');
    expect((await cli(['ci', dir, '--force'])).code).toBe(0);
    expect(await file('.github/workflows/api-tests.yml')).toContain(CI_HEADER);
  });

  it('prints without writing', async () => {
    const dir = await setup();
    const r = await cli(['ci', dir, '--print', '--provider', 'gitlab']);
    expect(gitlab(r.out)).toHaveProperty('api-tests');
    await expect(file('.gitlab-ci.yml')).rejects.toThrow();
  });

  it('leaves an existing GitLab pipeline alone and says what to include', async () => {
    const dir = await setup();
    await writeFile(join(repo, '.gitlab-ci.yml'), 'build: {}\n');
    const r = await cli(['ci', dir]);
    expect(r.out).toContain('Wrote .gitlab/smartreq-tests.yml');
    expect(r.out).toContain('- local: .gitlab/smartreq-tests.yml');
    expect(await file('.gitlab-ci.yml')).toBe('build: {}\n');
  });

  it('keeps a GitLab test pipeline when a monitor is added', async () => {
    const dir = await setup();
    await cli(['ci', dir, '--provider', 'gitlab']);
    expect((await cli(['ci', dir, '--provider', 'gitlab', '--monitor'])).out).toContain('Wrote .gitlab/smartreq-monitor.yml');
    expect(await file('.gitlab-ci.yml')).toContain('api-tests:');
  });

  it('passes --snapshots only when the workspace has some', async () => {
    const dir = await setup();
    expect((await cli(['ci', dir, '--print'])).out).not.toContain('--snapshots');
    await mkdir(join(dir, 'snapshots/staging'), { recursive: true });
    await writeFile(join(dir, 'snapshots/staging/a.json'), '{}');
    expect((await cli(['ci', dir, '--print'])).out).toContain('--snapshots');
  });

  it('explains bad options', async () => {
    const dir = await setup();
    const cases: [string[], string][] = [
      [['--provider', 'jenkins'], 'github or gitlab'],
      [['--every', '15m'], 'Add --monitor'],
      [['--monitor', '--every', '7m'], 'interval'],
      [['--comment', '--provider', 'gitlab'], 'only available for GitHub'],
      [['--allow-protected'], 'never written'],
      [['--output', '/tmp/x.yml'], 'inside the repository'],
      [['-e', 'nope'], 'No environment named'],
    ];
    for (const [args, message] of cases) {
      const r = await cli(['ci', dir, ...args]);
      expect(r.code, args.join(' ')).toBe(2);
      expect(r.err).toContain(message);
    }
    await rm(join(repo, '.git'), { recursive: true });
    expect((await cli(['ci', dir])).err).toContain('git init');
  });
});

/* Summary and comment -------------------------------------------------- */

const result = (extra: Partial<CaseResult> = {}): CaseResult => ({ suite: 'Users', name: 'Get', method: 'GET', url: 'u', status: 200, statusText: 'OK', durationMs: 5, outcome: 'failed', tests: [], warnings: [], ...extra });
const markdown = (results: CaseResult[], limit?: number) => toMarkdown(results, summarize(results, 1234), { command: 'run', workspace: 'Demo', environment: 'Staging' }, limit);
const render = (text: string) => new MarkdownIt({ html: true, linkify: true }).render(text);

describe('--summary', () => {
  it('shows totals, failures and changed responses', () => {
    const text = markdown([
      result({ outcome: 'passed', name: 'Ok', tests: [{ name: 't', passed: true }] }),
      result({ status: 500, tests: [{ name: 'fine', passed: true }, { name: 'has an id', passed: false, error: 'no id' }, { name: 'later', passed: false }] }),
      result({ name: 'Shape', tests: [{ name: 'Matches the snapshot', passed: false, error: '$.id was removed\n$.name changed type' }] }),
      result({ name: 'Down', status: 0, outcome: 'error', message: 'Could not reach host' }),
    ]);
    const html = render(text);
    expect(text).toContain('| 1 passed, 2 failed, 1 errored | 2 of 5 passed | 1.23 s |');
    expect(html.match(/<tr>/g)).toHaveLength(6);
    expect(html).toContain('has an id');
    expect(html).not.toContain('later');
    expect(html).toContain('<h3>Changed responses</h3>');
    expect(html).toContain('no response');
    expect(markdown([result({ outcome: 'passed' })])).not.toContain('###');
  });

  it('renders text from a response as text', () => {
    const attack = '<img src=x onerror=alert(1)> [x](https://evil.test) ![i](https://evil.test/i) **b** `c` | d |\n\n# h\n</code></pre><script>1</script> https://evil.test www.evil.test @admin org/repo#12 &lt;b&gt; \u202e';
    const results = [result({ suite: attack, name: attack, message: attack, tests: [{ name: attack, passed: false, error: attack }, { name: 'Matches the snapshot', passed: false, error: attack }] })];
    const html = render(toMarkdown(results, summarize(results, 1), { command: 'run', workspace: attack, environment: attack }));
    const tags = new Set([...html.matchAll(/<\/?([a-z][a-z0-9]*)/gi)].map((m) => m[1].toLowerCase()));
    expect([...tags].sort()).toEqual(['br', 'code', 'h2', 'h3', 'p', 'pre', 'table', 'tbody', 'td', 'th', 'thead', 'tr']);
    expect(html.match(/<tr>/g)).toHaveLength(4);
    expect(html).not.toMatch(/@admin|&#64;admin|\u202e/);
  });

  it('stays under the size limit however much fails', () => {
    const big = Array.from({ length: 6000 }, (_, i) => result({ name: `é${i}`.repeat(50), tests: [{ name: 'Matches the snapshot', passed: false, error: '<'.repeat(9000) }] }));
    const text = markdown(big);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(SUMMARY_LIMIT);
    expect(text).toMatch(/\d+ more not shown/);
    expect(text).toContain('### Changed responses');
    expect(markdown(big, COMMENT_LIMIT).length).toBeLessThanOrEqual(COMMENT_LIMIT);
  });

  it('is redacted, and adds to the file GitHub gives the step', async () => {
    const url = await serve((_, res) => {
      res.statusCode = 401;
      res.end('{}');
    });
    const dir = await tempDir();
    const ws = workspace([col('A', [req('Get', { url, headers: [kv('k', '{{vault.stripe}}')], testScript: "pm.test('sent ' + pm.variables.get('apiKey') + pm.variables.get('vault.stripe'), () => { throw new Error('no') })" })])]);
    await save(ws, dir);
    const file = join(dir, 'summary.md');
    await writeFile(file, 'earlier\n');
    const r = await cli(['run', dir, '--var', 'apiKey=SENTINEL-1', '--var', 'vault.stripe=SENTINEL-2', '--summary', file], { GITHUB_STEP_SUMMARY: file });
    expect(r.code).toBe(1);
    const text = await readFile(file, 'utf8');
    expect(text.startsWith('earlier\n')).toBe(true);
    expect(render(text)).toContain('redacted');
    expect(render(text).replace(/&#\d+;/g, '')).not.toContain('SENTINEL');
    expect((await cli(['load', dir, 'A', '--rate', '1', '--summary', file])).code).toBe(2);
  });
});

describe('--comment', () => {
  interface Comment { id: number; body: string; user: { login: string } }
  const setup = async (comments: Comment[], event: unknown = { pull_request: { number: 7, head: { repo: { full_name: 'o/r' } } } }) => {
    const calls: string[] = [];
    const tokens = new Set<unknown>();
    const api = await serve((q, res) => {
      let raw = '';
      q.on('data', (d) => (raw += d));
      q.on('end', () => {
        if (q.url === '/target') return res.end('{}');
        calls.push(`${q.method} ${q.url}`);
        tokens.add(q.headers.authorization);
        const page = Number(new URL(q.url!, 'http://x').searchParams.get('page') ?? 1);
        if (q.method === 'POST') comments.push({ id: 1000 + comments.length, body: JSON.parse(raw).body, user: { login: 'github-actions[bot]' } });
        if (q.method === 'PATCH') comments.find((c) => q.url!.endsWith(`/${c.id}`))!.body = JSON.parse(raw).body;
        res.end(JSON.stringify(q.method === 'GET' ? comments.slice((page - 1) * 100, page * 100) : {}));
      });
    });
    const dir = await tempDir();
    await save(workspace([col('A', [req('Get', { url: `${api}/target` })])]), dir);
    await writeFile(join(dir, 'event.json'), JSON.stringify(event));
    const env = { GITHUB_API_URL: api, GITHUB_REPOSITORY: 'o/r', GITHUB_EVENT_PATH: join(dir, 'event.json'), GITHUB_TOKEN: 'job-token', GITHUB_WORKFLOW: 'w', GITHUB_JOB: 'j' };
    return { calls, tokens, comments, run: (extra: NodeJS.ProcessEnv = {}) => cli(['run', dir, '--comment'], { ...env, ...extra }) };
  };

  it('posts once, then updates that comment', async () => {
    const t = await setup(Array.from({ length: 120 }, (_, i) => ({ id: i + 1, body: 'hi', user: { login: 'someone' } })));
    expect(await t.run()).toMatchObject({ code: 0, err: '' });
    expect(await t.run()).toMatchObject({ code: 0, err: '' });
    expect(t.comments).toHaveLength(121);
    expect(t.calls.filter((c) => !c.startsWith('GET'))).toEqual(['POST /repos/o/r/issues/7/comments', 'PATCH /repos/o/r/issues/comments/1120']);
    expect([...t.tokens]).toEqual(['Bearer job-token']);
  });

  it("does not edit someone else's comment that copies the marker", async () => {
    const t = await setup([]);
    await t.run();
    t.comments[0].user.login = 'mallory';
    const copied = t.comments[0].body;
    await t.run();
    expect(t.comments).toHaveLength(2);
    expect(t.comments[0].body).toBe(copied);
  });

  it('explains when it cannot comment, without failing the run', async () => {
    const fork = await setup([], { pull_request: { number: 7, head: { repo: { full_name: 'x/r' } } } });
    expect(await fork.run()).toMatchObject({ code: 0, err: expect.stringContaining('from a fork') });
    const push = await setup([], {});
    expect((await push.run()).err).toContain("isn't for a pull request");
    const ok = await setup([]);
    expect((await ok.run({ GITHUB_TOKEN: '' })).err).toContain('GITHUB_TOKEN is not set');
    expect((await ok.run({ GITHUB_API_URL: 'http://evil.test' })).err).toContain('https');
    expect([...fork.calls, ...push.calls, ...ok.calls]).toEqual([]);
  });
});

beforeAll(() => {
  expect(spawnSync('bash', ['-c', 'true']).status, 'these tests need bash').toBe(0);
});
// selectFlows is what the CLI resolves --flow with; keep it matching names the way the generator checks them.
it('resolves generated flow names', () => {
  const ws = demo();
  expect(selectFlows(ws, ['Journey'])[0]).toBe(ws.flows[0]);
});
