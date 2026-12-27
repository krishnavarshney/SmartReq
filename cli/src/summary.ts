/**
 * Markdown report for a CI job summary or a pull request comment. Names come from the workspace and
 * errors quote responses, so all of it is text from elsewhere that ends up on a page: every value
 * goes through code() or pre(), and nothing else is interpolated.
 */
import { SNAPSHOT_TEST_NAME } from '../../src/engine/ci/snapshotName';
import type { CaseResult } from './run';
import type { Summary } from './report';

/** GitHub drops a step summary over 1 MiB. */
export const SUMMARY_LIMIT = 900 * 1024;

const bytes = (s: string) => Buffer.byteLength(s, 'utf8');
/** Never ends on half of a surrogate pair. */
const clip = (s: string, max: number) => (s.length > max ? `${s.slice(0, max).replace(/[\ud800-\udbff]$/, '')}...` : s);
/** Characters that hide or reorder text, and control characters other than line breaks. */
// eslint-disable-next-line no-control-regex
const clean = (s: string) => s.replace(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g, ' ');
/** Every ASCII symbol as an entity: Markdown, HTML and automatic links all need one spelled out. */
const entities = (s: string) => s.replace(/[!-+\-./:-@[-`{-~]/g, (c) => `&#${c.charCodeAt(0)};`).replace(/&#64;/g, '&#64;\u200b');

/** One line of literal text. GitHub doesn't link mentions or issue numbers inside <code>. */
const code = (value: string, max = 200) => {
  const text = clip(clean(value).replace(/\s+/g, ' ').trim(), max);
  return text ? `<code>${entities(text)}</code>` : '';
};
const pre = (value: string, max = 4000) => `<pre>${entities(clip(clean(value).trim(), max)).replace(/\n/g, '&#10;')}</pre>`;

const ms = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(2)} s` : `${Math.round(n)} ms`);

export interface SummaryMeta {
  command: string;
  workspace: string;
  environment: string | null;
}

/** `results` must already be redacted. The output is at most `limit` bytes. */
export const toMarkdown = (results: CaseResult[], summary: Summary, meta: SummaryMeta, limit = SUMMARY_LIMIT): string => {
  const failed = results.filter((r) => r.outcome === 'failed' || r.outcome === 'error');
  const counts = [`${summary.passed} passed`, ...(summary.failed ? [`${summary.failed} failed`] : []), ...(summary.errors ? [`${summary.errors} errored`] : []), ...(summary.skipped ? [`${summary.skipped} skipped`] : [])];
  const head = [
    `## API ${meta.command === 'flow' ? 'flows' : 'tests'} ${failed.length ? 'failed' : 'passed'}`,
    '',
    `${code(meta.workspace)}${meta.environment ? ` on ${code(meta.environment)}` : ''}`,
    '',
    '| Requests | Tests | Time |',
    '| --- | --- | --- |',
    `| ${counts.join(', ')} | ${summary.tests.total ? `${summary.tests.total - summary.tests.failed} of ${summary.tests.total} passed` : 'none'} | ${ms(summary.durationMs)} |`,
    '',
  ].join('\n');

  // Built one at a time: only what fits is worth escaping.
  const rows = failed.map((r) => () => {
    const test = r.tests.find((t) => !t.passed);
    const reason = test ? `${code(test.name)}${test.error ? `<br>${code(test.error, 300)}` : ''}` : code(r.message ?? r.outcome, 300);
    return `| ${code(`${r.method} ${r.suite} / ${r.name}`)} | ${r.status || 'no response'} | ${reason} |\n`;
  });
  const changes = failed.flatMap((r) => {
    const test = r.tests.find((t) => !t.passed && t.name === SNAPSHOT_TEST_NAME);
    return test ? [() => `${code(`${r.method} ${r.suite} / ${r.name}`)}\n\n${pre(test.error ?? 'The response changed.')}\n\n`] : [];
  });

  // Room for the "not shown" lines, so the cap holds whatever is cut.
  let left = limit - bytes(head) - 400;
  let out = head;
  const section = (title: string, items: (() => string)[], share: number) => {
    if (!items.length) return;
    let room = Math.min(left - bytes(title), share);
    let shown = 0;
    let body = '';
    for (const build of items) {
      const item = build();
      if (bytes(item) > room) break;
      room -= bytes(item);
      body += item;
      shown++;
    }
    const rest = items.length - shown;
    const text = `${title}${body}${rest ? `\n${rest} more not shown. The JUnit report has all of them.\n` : ''}`;
    left -= bytes(text);
    out += text;
  };
  section('\n### Failures\n\n| Request | Status | First failing test |\n| --- | --- | --- |\n', rows, changes.length ? left * 0.6 : left);
  section('\n### Changed responses\n\n', changes, left);
  return out;
};
