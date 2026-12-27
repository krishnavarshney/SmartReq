/** Reads a `--json` run report into "last checked" facts. Only counts, codes and the day leave here. */
import type { TestResult } from '../../types';
import type { DocsCheck } from './types';

interface ReportCase {
  suite: string;
  name: string;
  method: string;
  url: string;
  status: number;
  outcome: string;
  tests: TestResult[];
}

export interface RunReport {
  date: string;
  cases: Map<string, ReportCase[]>;
}

const CONTRACT_TEST = /^Matches the OpenAPI contract\b/;
const caseKey = (suite: string, name: string) => `${suite}\u0000${name}`;

/** Throws an Error with a plain message when the file isn't a report this can use. */
export const readReport = (raw: unknown): RunReport => {
  const r = raw as { results?: unknown; startedAt?: unknown; command?: unknown } | null;
  if (!r || typeof r !== 'object' || !Array.isArray(r.results)) throw new Error('It isn\'t a SmartReq report. Create one with "smartreq run --json <file>".');
  if (r.command === 'flow') throw new Error('It\'s a report of flows. Docs need one from "smartreq run".');
  const started = typeof r.startedAt === 'string' ? new Date(r.startedAt) : undefined;
  if (!started || Number.isNaN(started.getTime())) throw new Error("It doesn't say when the run started, so docs can't show a date.");
  const cases = new Map<string, ReportCase[]>();
  for (const c of r.results as Partial<ReportCase>[]) {
    if (!c || typeof c.suite !== 'string' || typeof c.name !== 'string' || c.outcome === 'skipped') continue;
    const key = caseKey(c.suite.replace(/ \[row \d+\]$/, ''), c.name);
    const list = cases.get(key) ?? [];
    list.push({ suite: c.suite, name: c.name, method: String(c.method ?? ''), url: String(c.url ?? ''), status: Number(c.status) || 0, outcome: String(c.outcome ?? ''), tests: Array.isArray(c.tests) ? c.tests.filter((t) => t && typeof t.name === 'string') : [] });
    cases.set(key, list);
  }
  return { date: started.toISOString().slice(0, 10), cases };
};

/** Does the report's URL fit this path? A check made before the request changed proves nothing about it now. */
const sameEndpoint = (c: ReportCase, method: string, path: string) => {
  if (c.method.toUpperCase() !== method.toUpperCase()) return false;
  const source = path
    .split(/(\{[^}]+\})/)
    .map((part) => (/^\{[^}]+\}$/.test(part) ? '.+?' : part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
    .join('');
  return new RegExp(`${source}/?(?:[?#].*)?$`).test(c.url);
};

export type CheckLookup = { check: DocsCheck } | { stale: true } | undefined;

/** @param path Collection, folders and request name. */
export const checkFor = (report: RunReport, path: string[], method: string, urlPath: string): CheckLookup => {
  const cases = report.cases.get(caseKey(path[0], path.slice(1).join(' / ')));
  if (!cases?.length) return undefined;
  if (!cases.every((c) => sameEndpoint(c, method, urlPath))) return { stale: true };
  // With several data rows, the worst one counts.
  const worst = cases.find((c) => c.outcome !== 'passed') ?? cases[0];
  const contractTests = cases.flatMap((c) => c.tests.filter((t) => CONTRACT_TEST.test(t.name)));
  const contract = !contractTests.length ? undefined : contractTests.every((t) => t.passed) ? ('matched' as const) : ('failed' as const);
  const tests = worst.tests.filter((t) => !CONTRACT_TEST.test(t.name));
  const failed = tests.filter((t) => !t.passed).length;
  const passed = cases.every((c) => c.outcome === 'passed');
  const returned = worst.status ? `Returned ${worst.status}` : 'Got no response';
  let detail: string;
  if (passed) detail = `${returned}${tests.length ? ` and passed ${tests.length === 1 ? 'its check' : `${tests.length} checks`}` : ''}.`;
  else if (!worst.status) detail = `${returned}.`;
  else if (worst.tests.some((t) => CONTRACT_TEST.test(t.name) && !t.passed)) detail = `${returned}, but the response didn't match the contract.`;
  else if (failed) detail = `${returned}. ${failed} of ${tests.length} ${tests.length === 1 ? 'check' : 'checks'} failed.`;
  else detail = `${returned}.`;
  return { check: { passed, date: report.date, ...(contract ? { contract } : {}), detail } };
};
