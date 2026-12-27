import type { CaseResult } from './run';

/* ------------------------------------------------------------------ */
/* Summary                                                             */
/* ------------------------------------------------------------------ */

export interface Summary {
  total: number;
  passed: number;
  failed: number;
  errors: number;
  skipped: number;
  tests: { total: number; failed: number };
  durationMs: number;
}

export const summarize = (results: CaseResult[], durationMs: number): Summary => ({
  total: results.length,
  passed: results.filter((r) => r.outcome === 'passed').length,
  failed: results.filter((r) => r.outcome === 'failed').length,
  errors: results.filter((r) => r.outcome === 'error').length,
  skipped: results.filter((r) => r.outcome === 'skipped').length,
  tests: {
    total: results.reduce((n, r) => n + r.tests.length, 0),
    failed: results.reduce((n, r) => n + r.tests.filter((t) => !t.passed).length, 0),
  },
  durationMs,
});

export const succeeded = (s: Summary) => s.failed === 0 && s.errors === 0;

/* ------------------------------------------------------------------ */
/* Pretty (terminal)                                                   */
/* ------------------------------------------------------------------ */

export const makeColors = (enabled: boolean) => {
  const wrap = (code: string) => (s: string) => (enabled ? `\x1b[${code}m${s}\x1b[0m` : s);
  return { green: wrap('32'), red: wrap('31'), yellow: wrap('33'), dim: wrap('2'), bold: wrap('1'), cyan: wrap('36') };
};
export type Colors = ReturnType<typeof makeColors>;

const ms = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(2)}s` : `${Math.round(n)}ms`);

/** Prints results as they arrive, grouped under a suite heading. */
export const prettyStream = (write: (line: string) => void, c: Colors) => {
  let suite: string | null = null;
  return (r: CaseResult) => {
    if (r.suite !== suite) {
      suite = r.suite;
      write(`\n${c.bold(r.suite)}`);
    }
    const mark = r.outcome === 'passed' ? c.green('✓') : r.outcome === 'skipped' ? c.dim('-') : c.red('✗');
    const status = r.status ? (r.status >= 400 ? c.red(String(r.status)) : String(r.status)) : c.dim('---');
    const name = r.outcome === 'skipped' ? c.dim(r.name) : r.name;
    write(`  ${mark} ${name} ${c.dim(`${r.method} ${status}`)} ${c.dim(ms(r.durationMs))}`);
    for (const t of r.tests) {
      if (t.passed) write(`      ${c.green('✓')} ${c.dim(t.name)}`);
      else write(`      ${c.red('✗')} ${t.name}${t.error ? c.dim(`: ${t.error}`) : ''}`);
    }
    if (r.outcome !== 'passed' && r.outcome !== 'skipped' && r.message && !r.tests.some((t) => !t.passed)) write(`      ${c.red(r.message)}`);
    // Something may have been left behind on the server, so say why.
    if (r.outcome === 'skipped' && r.message?.startsWith('Cleanup skipped')) write(`      ${c.yellow(r.message)}`);
    for (const w of r.warnings) write(`      ${c.yellow('!')} ${c.dim(w)}`);
  };
};

export const prettySummary = (s: Summary, c: Colors) => {
  const parts = [c.green(`${s.passed} passed`)];
  if (s.failed) parts.push(c.red(`${s.failed} failed`));
  if (s.errors) parts.push(c.red(`${s.errors} errored`));
  if (s.skipped) parts.push(c.dim(`${s.skipped} skipped`));
  const tests = s.tests.total ? `, ${s.tests.total - s.tests.failed}/${s.tests.total} tests passed` : '';
  return `\n${c.bold('Requests')} ${parts.join(', ')} of ${s.total}${tests} ${c.dim(`in ${ms(s.durationMs)}`)}`;
};

/* ------------------------------------------------------------------ */
/* JUnit XML                                                           */
/* ------------------------------------------------------------------ */

const xml = (s: string) =>
  s
    // Characters XML 1.0 doesn't allow at all.
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

const secs = (n: number) => (n / 1000).toFixed(3);

/**
 * One <testsuite> per collection (or flow, or data row), one <testcase> per request.
 * Failed assertions and 4xx/5xx are <failure>; requests that never got a response are <error>.
 */
export const toJUnit = (results: CaseResult[], name = 'SmartReq', timestamp = new Date()): string => {
  const suites = new Map<string, CaseResult[]>();
  results.forEach((r) => suites.set(r.suite, [...(suites.get(r.suite) ?? []), r]));
  const total = summarize(results, 0);
  const totalTime = results.reduce((n, r) => n + r.durationMs, 0);
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites name="${xml(name)}" tests="${total.total}" failures="${total.failed}" errors="${total.errors}" skipped="${total.skipped}" time="${secs(totalTime)}">`,
  ];
  for (const [suite, cases] of suites) {
    const s = summarize(cases, 0);
    const time = cases.reduce((n, r) => n + r.durationMs, 0);
    lines.push(
      `  <testsuite name="${xml(suite)}" tests="${s.total}" failures="${s.failed}" errors="${s.errors}" skipped="${s.skipped}" time="${secs(time)}" timestamp="${timestamp.toISOString().slice(0, 19)}">`
    );
    for (const r of cases) {
      const open = `    <testcase classname="${xml(suite)}" name="${xml(r.name)}" time="${secs(r.durationMs)}"`;
      const out = [`${r.method} ${r.url} -> ${r.status || 'no response'} ${r.statusText}`.trim(), ...r.tests.map((t) => `${t.passed ? 'PASS' : 'FAIL'} ${t.name}${t.error ? `: ${t.error}` : ''}`), ...r.warnings.map((w) => `WARN ${w}`)];
      if (r.data) out.push(`DATA ${JSON.stringify(r.data)}`);
      const body: string[] = [];
      if (r.outcome === 'failed') body.push(`      <failure message="${xml(r.message ?? 'Failed')}" type="AssertionError">${xml(out.join('\n'))}</failure>`);
      if (r.outcome === 'error') body.push(`      <error message="${xml(r.message ?? 'Error')}" type="RequestError">${xml(out.join('\n'))}</error>`);
      if (r.outcome === 'skipped') body.push(`      <skipped message="${xml(r.message ?? 'Skipped')}"/>`);
      body.push(`      <system-out>${xml(out.join('\n'))}</system-out>`);
      lines.push(`${open}>`, ...body, '    </testcase>');
    }
    lines.push('  </testsuite>');
  }
  lines.push('</testsuites>', '');
  return lines.join('\n');
};

/* ------------------------------------------------------------------ */
/* JSON                                                                */
/* ------------------------------------------------------------------ */

export const toJson = (results: CaseResult[], summary: Summary, meta: Record<string, unknown>) =>
  JSON.stringify(
    {
      tool: 'smartreq',
      ...meta,
      summary,
      results: results.map((r) => ({
        ...r,
        // FormData bodies don't serialize; everything else stays as sent.
        ...(r.request ? { request: { ...r.request, body: typeof r.request.body === 'string' ? r.request.body : r.request.body ? '[multipart]' : undefined } } : {}),
      })),
    },
    null,
    2
  ) + '\n';
