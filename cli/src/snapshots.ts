/** `smartreq run --snapshots` and `--update-snapshots`: check responses against approved ones, or save them. */
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { describeChange, isBreaking } from '../../src/engine/compare';
import type { CaseResult, RunOptions } from '../../src/engine/run';
import { buildSnapshot, checkSnapshot, findSnapshot, SNAPSHOT_TEST, SnapshotError, snapshotTest } from '../../src/engine/snapshot';
import { NO_ENVIRONMENT_DIR, snapshotFile, snapshotPath } from '../../src/storage/fileFormat';
import type { Environment, Snapshot } from '../../src/types';
import type { Redactor } from '../../src/utils/redact';
import type { LoadedWorkspace } from './load';
import type { Colors } from './report';

export interface SnapshotRun {
  review: NonNullable<RunOptions['review']>;
  /** Write what was collected and describe the outcome in one line. */
  finish: () => Promise<string>;
}

const withTest = (r: CaseResult, test: CaseResult['tests'][number]): CaseResult => ({
  ...r,
  tests: [...r.tests, test],
  ...(test.passed || r.outcome !== 'passed' ? {} : { outcome: 'failed' as const, message: `${SNAPSHOT_TEST}: ${test.error}` }),
});

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

export const snapshotRun = (loaded: LoadedWorkspace, env: Environment | null, opts: { update: boolean; required: boolean; redact: Redactor }, c: Colors): SnapshotRun => {
  const environmentId = env?.id ?? null;
  const dir = loaded.snapshotDirs.get(environmentId) ?? NO_ENVIRONMENT_DIR;
  const kept = new Set(loaded.kept);
  const writes = new Map<string, { text: string; isNew: boolean }>();
  const counts = { matched: 0, changed: 0, missing: 0, same: 0, failed: 0 };
  const failing = (error: string) => ({ name: SNAPSHOT_TEST, passed: false, error });

  const check = (r: CaseResult, snapshot: Snapshot | undefined, response: Parameters<SnapshotRun['review']>[2]): CaseResult => {
    if (!snapshot) {
      counts.missing++;
      if (opts.required) return withTest(r, failing('there is no snapshot yet. Run with --update-snapshots to save one.'));
      return { ...r, warnings: [...r.warnings, "No snapshot yet, so the response wasn't checked against one"] };
    }
    const changes = checkSnapshot(snapshot, response, opts.redact);
    const test = snapshotTest(changes);
    counts[test.passed ? 'matched' : 'changed']++;
    const notes = changes.filter((x) => !isBreaking(x)).map(describeChange);
    const note = notes.length ? [`Since the snapshot: ${notes.slice(0, 5).join('; ')}${notes.length > 5 ? `; and ${notes.length - 5} more` : ''}`] : [];
    return { ...withTest(r, test), warnings: [...r.warnings, ...note] };
  };

  const update = (r: CaseResult, previous: Snapshot | undefined, path: string, sel: Parameters<SnapshotRun['review']>[1], response: Parameters<SnapshotRun['review']>[2]): CaseResult => {
    // A response that failed its own tests must never become the approved one.
    if (r.outcome !== 'passed') {
      counts.failed++;
      return r;
    }
    if (writes.has(path)) return { ...r, warnings: [...r.warnings, `Another request has the same id (${sel.item.id}), so its snapshot was kept instead. Give one of them a new id.`] };
    let next: Snapshot;
    try {
      next = buildSnapshot({ environmentId, request: sel.item.id, name: sel.path.join(' / '), response, redact: opts.redact, previous });
    } catch (e) {
      if (!(e instanceof SnapshotError)) throw e;
      return withTest(r, failing(e.message));
    }
    const file = snapshotFile(next, dir);
    if (previous && snapshotFile(previous, dir).text === file.text) counts.same++;
    else writes.set(path, { text: file.text, isNew: !previous });
    return previous?.mode === 'values' && next.mode === 'shape' ? { ...r, warnings: [...r.warnings, 'The response is over 256 KB, so its snapshot now has fields and types only'] } : r;
  };

  return {
    review: (r, sel, response) => {
      if (r.outcome === 'skipped' || r.outcome === 'error' || !response.status) {
        if (opts.update && r.outcome !== 'skipped') counts.failed++;
        return r;
      }
      const path = snapshotPath(dir, sel.item.id);
      if (kept.has(path)) return withTest(r, failing(`${path} can't be read. Fix or delete it, then run again.`));
      const snapshot = findSnapshot(loaded.workspace.snapshots, sel.item.id, environmentId);
      return opts.update ? update(r, snapshot, path, sel, response) : check(r, snapshot, response);
    },
    finish: async () => {
      if (!opts.update) {
        const parts = [`${counts.matched} matched`, ...(counts.changed ? [c.red(`${counts.changed} changed`)] : []), ...(counts.missing ? [c.yellow(`${counts.missing} not saved yet`)] : [])];
        return `${c.bold('Snapshots')} ${parts.join(', ')} ${c.dim(`(snapshots/${dir})`)}`;
      }
      for (const [path, { text }] of writes) {
        const full = join(loaded.root, path);
        await mkdir(dirname(full), { recursive: true });
        await writeFile(full, text, 'utf8');
      }
      const added = [...writes.values()].filter((w) => w.isNew).length;
      const parts = [
        ...(added ? [`${added} saved`] : []),
        ...(writes.size - added ? [`${writes.size - added} updated`] : []),
        ...(counts.same || !writes.size ? [`${counts.same} unchanged`] : []),
        ...(counts.failed ? [c.yellow(`${plural(counts.failed, 'request')} failed, so ${counts.failed === 1 ? 'its snapshot was' : 'their snapshots were'} left as ${counts.failed === 1 ? 'it was' : 'they were'}`)] : []),
      ];
      return `${c.bold('Snapshots')} ${parts.join(', ')} ${c.dim(`(snapshots/${dir})`)}`;
    },
  };
};
