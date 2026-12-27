/**
 * Compare a run with an earlier `--json` report: catches requests that used to pass and
 * now fail, status changes, newly failing tests, breaking changes in a JSON response's
 * shape (a field removed or its type changed) and, optionally, slower responses.
 */
import { readFile } from 'node:fs/promises';
import type { TestResult } from '../../src/types';
import { compareShapes, parseBody } from '../../src/engine/shape';
import { makeRedactor } from '../../src/utils/redact';
import { UsageError } from './errors';
import type { CaseResult } from './run';

export { compareShapes, shapeOf } from '../../src/engine/shape';

export interface BaselineCase {
  suite: string;
  name: string;
  data?: Record<string, string>;
  status: number;
  outcome: CaseResult['outcome'];
  durationMs: number;
  tests: TestResult[];
  response?: { body?: unknown };
}

export interface CaseComparison {
  key: string;
  label: string;
  /** Problems that fail the run. */
  regressions: string[];
  /** Worth knowing, not failing: new fields, faster/slower within tolerance, fixed tests. */
  notes: string[];
}

export interface BaselineReport {
  compared: number;
  /** In this run but not in the baseline (new requests or renamed). */
  added: string[];
  /** In the baseline but not run now (removed, renamed, or not selected). */
  missing: string[];
  cases: CaseComparison[];
}

export const caseKey = (c: { suite: string; name: string; data?: Record<string, string> }) =>
  `${c.suite.replace(/ \[row \d+\]$/, '')}\u0000${c.name}\u0000${c.data ? JSON.stringify(byName(c.data)) : ''}`;

/**
 * Keys for a whole run, in order. Rows are matched by their values with secret columns blanked,
 * since reports don't store those; rows that then look the same are matched in order.
 */
const byName = makeRedactor([]);
const caseKeys = (cases: { suite: string; name: string; data?: Record<string, string> }[]) => {
  const seen = new Map<string, number>();
  return cases.map((c) => {
    const key = caseKey(c);
    const n = (seen.get(key) ?? 0) + 1;
    seen.set(key, n);
    return n > 1 ? `${key}\u0000#${n}` : key;
  });
};

const label = (c: { suite: string; name: string }) => `${c.suite} / ${c.name}`;

export const loadBaseline = async (path: string): Promise<BaselineCase[]> => {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, 'utf8'));
  } catch (e) {
    throw new UsageError(`Can't read the baseline ${path}: ${(e as Error).message}. Create one with --json <file>.`);
  }
  const results = (raw as { results?: unknown })?.results;
  if (!Array.isArray(results)) throw new UsageError(`${path} isn't a SmartReq --json report (no "results").`);
  return results as BaselineCase[];
};

/* ------------------------------------------------------------------ */
/* Comparison                                                          */
/* ------------------------------------------------------------------ */

export interface CompareOptions {
  /** Fail when a request is this much slower (0.5 = 50%) and at least `minSlowerMs` slower. Off when undefined. */
  slowerBy?: number;
  minSlowerMs?: number;
}

export const compareWithBaseline = (baseline: BaselineCase[], current: CaseResult[], opts: CompareOptions = {}): BaselineReport => {
  const baselineKeys = caseKeys(baseline);
  const before = new Map(baseline.map((c, i) => [baselineKeys[i], c]));
  const currentKeys = caseKeys(current);
  const seen = new Set<string>();
  const cases: CaseComparison[] = [];
  const added: string[] = [];
  const minSlower = opts.minSlowerMs ?? 50;

  for (const [i, now] of current.entries()) {
    if (now.outcome === 'skipped') continue;
    const key = currentKeys[i];
    const was = before.get(key);
    if (!was) {
      added.push(label(now));
      continue;
    }
    seen.add(key);
    const regressions: string[] = [];
    const notes: string[] = [];

    if (was.outcome === 'passed' && now.outcome !== 'passed') regressions.push(`passed before, ${now.outcome} now${now.message ? ` (${now.message})` : ''}`);
    if (was.outcome !== 'passed' && now.outcome === 'passed') notes.push(`fixed: ${was.outcome} before, passes now`);
    if (was.status && now.status && was.status !== now.status) {
      (Math.floor(was.status / 100) !== Math.floor(now.status / 100) ? regressions : notes).push(`status ${was.status} → ${now.status}`);
    }
    const passedBefore = new Set((was.tests ?? []).filter((t) => t.passed).map((t) => t.name));
    for (const t of now.tests) if (!t.passed && passedBefore.has(t.name)) regressions.push(`test "${t.name}" now fails${t.error ? `: ${t.error}` : ''}`);

    const prevBody = parseBody(was.response?.body);
    const body = parseBody(now.response?.body);
    if (prevBody !== undefined && body !== undefined && typeof prevBody === 'object' && prevBody !== null && typeof body === 'object' && body !== null) {
      const { breaking, added: newFields } = compareShapes(prevBody, body);
      regressions.push(...breaking.slice(0, 10));
      if (breaking.length > 10) regressions.push(`…and ${breaking.length - 10} more shape changes`);
      if (newFields.length) notes.push(`${newFields.slice(0, 5).join(', ')}${newFields.length > 5 ? ` (+${newFields.length - 5} more)` : ''}`);
    }

    if (was.durationMs > 0 && now.durationMs > 0) {
      const ratio = now.durationMs / was.durationMs;
      const slower = now.durationMs - was.durationMs;
      const text = `${was.durationMs}ms → ${now.durationMs}ms`;
      if (opts.slowerBy !== undefined && ratio > 1 + opts.slowerBy && slower >= minSlower) regressions.push(`slower: ${text} (+${Math.round((ratio - 1) * 100)}%)`);
      else if (ratio > 1.5 && slower >= minSlower) notes.push(`slower: ${text}`);
    }
    if (regressions.length || notes.length) cases.push({ key, label: label(now), regressions, notes });
  }
  const missing = baseline.filter((c, i) => !seen.has(baselineKeys[i]) && c.outcome !== 'skipped').map(label);
  return { compared: seen.size, added, missing, cases };
};

/** Attach the comparison to the results as a "Matches the baseline" test, so JUnit and the exit code see it. */
export const applyBaseline = (results: CaseResult[], report: BaselineReport): CaseResult[] => {
  const byKey = new Map(report.cases.map((c) => [c.key, c]));
  const keys = caseKeys(results);
  return results.map((r, i) => {
    const cmp = byKey.get(keys[i]);
    if (!cmp?.regressions.length) return r;
    const test: TestResult = { name: 'Matches the baseline', passed: false, error: cmp.regressions.join('; ') };
    return {
      ...r,
      tests: [...r.tests, test],
      outcome: r.outcome === 'passed' ? 'failed' : r.outcome,
      message: r.outcome === 'passed' ? `Regressed from the baseline: ${cmp.regressions.join('; ')}` : r.message,
    };
  });
};
