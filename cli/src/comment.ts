/** Keeps one comment on the pull request up to date, using only the GitHub Actions job's own token. */
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

/** GitHub refuses comments over 65,536 characters. */
export const COMMENT_LIMIT = 60_000;
const BOT = 'github-actions[bot]';
const MAX_PAGES = 30;

interface Target {
  api: string;
  repo: string;
  pull: number;
  token: string;
  marker: string;
}

/** Where to comment, or why there's nowhere to. */
const findTarget = async (env: NodeJS.ProcessEnv, command: string): Promise<Target | string> => {
  const repo = env.GITHUB_REPOSITORY ?? '';
  if (!env.GITHUB_EVENT_PATH || !/^[\w.-]+\/[\w.-]+$/.test(repo)) return '--comment only works in a GitHub Actions job';
  let event: { pull_request?: { number?: unknown; head?: { repo?: { full_name?: unknown } | null } } };
  try {
    event = JSON.parse(await readFile(env.GITHUB_EVENT_PATH, 'utf8'));
  } catch {
    return "the event file GitHub wrote couldn't be read";
  }
  const pull = event.pull_request?.number;
  if (typeof pull !== 'number' || !Number.isInteger(pull)) return "this run isn't for a pull request";
  if (event.pull_request?.head?.repo?.full_name !== repo) return 'the pull request is from a fork, where the job token is read-only';
  if (!env.GITHUB_TOKEN) return 'GITHUB_TOKEN is not set. Pass it with "GITHUB_TOKEN: ${{ github.token }}" under env';
  const api = env.GITHUB_API_URL || 'https://api.github.com';
  if (!/^https:\/\//.test(api) && !/^http:\/\/(127\.0\.0\.1|localhost)(:|\/|$)/.test(api)) return 'GITHUB_API_URL is not an https address';
  // One comment per workflow, job and command, so two jobs don't overwrite each other.
  const id = createHash('sha256').update([env.GITHUB_WORKFLOW, env.GITHUB_JOB, command].join('\n')).digest('hex').slice(0, 12);
  return { api: api.replace(/\/+$/, ''), repo, pull, token: env.GITHUB_TOKEN, marker: `<!-- smartreq:${id} -->` };
};

/** Returns null when the comment is up to date, or the reason it isn't. Never throws. */
export const updateComment = async (markdown: string, command: string, env: NodeJS.ProcessEnv): Promise<string | null> => {
  const target = await findTarget(env, command);
  if (typeof target === 'string') return target;
  const { api, repo, pull, token, marker } = target;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await fetch(`${api}/repos/${repo}/issues/${path}`, {
      method,
      headers: { accept: 'application/vnd.github+json', 'content-type': 'application/json', authorization: `Bearer ${token}`, 'user-agent': 'smartreq', 'x-github-api-version': '2022-11-28' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`GitHub answered ${res.status}${res.status === 403 ? '. The job needs "pull-requests: write" under permissions' : ''}`);
    return res.json() as Promise<unknown>;
  };
  try {
    let existing: number | undefined;
    for (let page = 1; page <= MAX_PAGES && existing === undefined; page++) {
      const comments = (await call('GET', `${pull}/comments?per_page=100&page=${page}`)) as { id: number; body?: string; user?: { login?: string } }[];
      // Anyone can paste the marker, so only a comment this token's own account wrote counts.
      existing = comments.find((c) => c.user?.login === BOT && c.body?.startsWith(marker))?.id;
      if (comments.length < 100) break;
    }
    const body = { body: `${marker}\n${markdown}` };
    if (existing !== undefined) await call('PATCH', `comments/${existing}`, body);
    else await call('POST', `${pull}/comments`, body);
    return null;
  } catch (e) {
    return (e as Error).name === 'TimeoutError' ? 'GitHub took too long to answer' : (e as Error).message;
  }
};
