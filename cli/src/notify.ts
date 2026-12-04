/**
 * Post a run summary to a webhook, which turns a scheduled CI job into a monitor.
 * The payload carries `text` (Slack, Mattermost, Google Chat, Teams workflows) and
 * `content` (Discord) alongside the structured summary, so most chat webhooks accept it
 * as-is and anything else can read the JSON.
 */
export interface Notification {
  ok: boolean;
  title: string;
  lines: string[];
  summary: unknown;
  /** Link back to the CI run, when known. */
  url?: string;
}

/** The current CI run's URL on GitHub Actions, GitLab CI or CircleCI, if any. */
export const ciRunUrl = (env: NodeJS.ProcessEnv): string | undefined => {
  if (env.GITHUB_SERVER_URL && env.GITHUB_REPOSITORY && env.GITHUB_RUN_ID) return `${env.GITHUB_SERVER_URL}/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`;
  return env.CI_JOB_URL || env.CIRCLE_BUILD_URL || undefined;
};

export const notificationText = (n: Notification) => {
  const head = `${n.ok ? '✅' : '❌'} ${n.title}`;
  const body = n.lines.slice(0, 15).map((l) => `• ${l}`);
  if (n.lines.length > 15) body.push(`• …and ${n.lines.length - 15} more`);
  return [head, ...body, ...(n.url ? [n.url] : [])].join('\n');
};

export const sendNotification = async (webhook: string, n: Notification): Promise<string | null> => {
  const text = notificationText(n);
  try {
    const res = await fetch(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ text, content: text.slice(0, 2000), ok: n.ok, title: n.title, url: n.url, summary: n.summary }),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok ? null : `the webhook answered ${res.status} ${res.statusText}`;
  } catch (e) {
    const cause = (e as { cause?: { code?: string } }).cause?.code;
    return `couldn't reach the webhook${cause ? ` (${cause})` : ''}`;
  }
};
