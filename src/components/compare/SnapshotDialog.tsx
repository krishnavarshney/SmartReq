import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ScanSearch } from 'lucide-react';
import { Button } from '../ui/Button';
import { ConfirmDialog, Modal } from '../ui/Modal';
import { Spinner } from '../ui/Spinner';
import { Trash2 } from '../ui/icons';
import { useCompareApi } from '../../context/CompareContext';
import { useFolderSync } from '../../context/FolderSyncContext';
import { useToast } from '../../context/ToastContext';
import { useWorkspace } from '../../context/WorkspaceContext';
import { cleanBody, isBreaking, noisyRules, readBody, suggestMatchBy, type Body, type CompareRules } from '../../engine/compare';
import { buildSnapshot, checkSnapshot, findSnapshot, putSnapshot, savedAsShape, SnapshotError, snapshotRules, withRules } from '../../engine/snapshot';
import { workspaceToFiles } from '../../storage/fileFormat';
import { makeRedactor } from '../../utils/redact';
import type { SingleRequestLog, Snapshot } from '../../types';
import { ChangesView } from './ChangesView';
import { RulesEditor } from './RulesEditor';
import { useEnvironmentNames } from './useEnvironmentNames';

const BROWSER_ONLY = "Saved in this browser only. The snapshot file in your folder can't be read, so it was left alone. Fix or delete that file, then save again.";
const same = (a: CompareRules, b: CompareRules) => JSON.stringify([a.mode, [...a.ignore].sort(), a.matchBy ?? {}]) === JSON.stringify([b.mode, [...b.ignore].sort(), b.matchBy ?? {}]);

/** Save a response as the approved one, or see what changed since and accept it. */
export const SnapshotDialog: React.FC<{
  log: SingleRequestLog;
  requestId: string;
  name: string;
  onClose: () => void;
}> = ({ log, requestId, name, onClose }) => {
  const { workspace, setWorkspace } = useWorkspace();
  const { sendTo, contextFor } = useCompareApi();
  const { canWriteSnapshot } = useFolderSync();
  const { addToast } = useToast();
  const { nameOf } = useEnvironmentNames();
  const { response, originalRequest } = log;
  const environmentId = response.environmentId;
  const saved = findSnapshot(workspace.snapshots, requestId, environmentId);
  const [rules, setRules] = useState<CompareRules>(() => (saved ? snapshotRules(saved) : { mode: 'shape', ignore: [] }));
  const [finding, setFinding] = useState(false);
  const [note, setNote] = useState<{ text: string; isError?: boolean } | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);

  const redact = useMemo(
    () => makeRedactor(environmentId === undefined ? [] : contextFor(originalRequest, environmentId, requestId).secrets),
    [contextFor, originalRequest, environmentId, requestId]
  );

  const { next, problem } = useMemo((): { next?: Snapshot; problem?: string } => {
    if (environmentId === undefined) return {};
    try {
      return { next: buildSnapshot({ environmentId, request: requestId, name, response, redact, previous: saved, rules }) };
    } catch (e) {
      if (e instanceof SnapshotError) return { problem: e.message };
      throw e;
    }
  }, [environmentId, requestId, name, response, redact, saved, rules]);

  // The file as it will be written, so nothing ends up in Git unseen.
  const file = useMemo(() => {
    const found = next && Object.entries(workspaceToFiles({ ...workspace, collections: [], globals: [], flows: [], snapshots: [next] })).find(([path]) => path.startsWith('snapshots/'));
    return found && { path: found[0], text: found[1] };
  }, [next, workspace]);

  // Switching between types and values needs a new approval, so changes are always against what was saved.
  const approved = saved && withRules(saved, rules);
  const changes = approved ? checkSnapshot(approved, response, redact) : [];
  const rulesChanged = !!saved && !same(snapshotRules(saved), rules);
  const modeChanged = !!saved && saved.mode !== rules.mode;
  const suggested = saved?.body !== undefined ? suggestMatchBy({ kind: 'json', value: saved.body }, cleanBody(readBody(response), redact), rules) : {};

  const store = (snapshot: Snapshot, message: string) => {
    const reachesFolder = canWriteSnapshot(snapshot);
    setWorkspace((ws) => ({ ...ws, snapshots: putSnapshot(ws.snapshots, snapshot) }));
    addToast(reachesFolder ? message : BROWSER_ONLY, reachesFolder ? 'success' : 'error');
    onClose();
  };

  const remove = () => {
    setWorkspace((ws) => ({ ...ws, snapshots: (ws.snapshots ?? []).filter((s) => s.request !== requestId || s.environmentId !== environmentId) }));
    addToast('Snapshot deleted', 'info');
    onClose();
  };

  const canRepeat = ['GET', 'HEAD'].includes(originalRequest.method.toUpperCase());
  const findNoisy = async () => {
    if (environmentId === undefined) return;
    controller.current?.abort();
    const mine = (controller.current = new AbortController());
    setFinding(true);
    setNote(null);
    try {
      const bodies: Body[] = [cleanBody(readBody(response), redact)];
      for (let i = 0; i < 2; i++) {
        const side = await sendTo(originalRequest, environmentId, { requestId, signal: mine.signal });
        if (mine.signal.aborted) return;
        if (!side.response.status) throw new Error(`The server didn't answer. ${side.response.statusText}`.trim());
        if (side.response.status !== response.status) throw new Error(`The server answered ${side.response.status} this time instead of ${response.status}, so the answers can't be compared.`);
        bodies.push(cleanBody(readBody(side.response), redact));
      }
      const found = noisyRules(bodies, rules);
      if (found.length) setRules((r) => ({ ...r, ignore: [...new Set([...r.ignore, ...found])] }));
      setNote({
        text: found.length
          ? `Sent twice. Added ${found.length === 1 ? '1 field' : `${found.length} fields`} that changed to the ignored ones. Remove any you want to check.`
          : rules.mode === 'shape'
            ? 'Sent twice. No field or type changed.'
            : 'Sent twice. Nothing changed. Fields that change slowly, such as a daily count, can still show up later.',
      });
    } catch (e) {
      if (!mine.signal.aborted) setNote({ text: e instanceof Error ? e.message : 'The request could not be sent.', isError: true });
    } finally {
      if (!mine.signal.aborted) setFinding(false);
    }
  };

  const env = environmentId === undefined ? '' : nameOf(environmentId);
  if (environmentId === undefined) {
    return (
      <Modal show onClose={onClose} title="Save snapshot" size="md" footer={<Button size="sm" onClick={onClose}>Close</Button>}>
        <p className="text-body text-muted-foreground">This response is from before snapshots, so it isn't known which environment it came from. Send the request again, then save the snapshot.</p>
      </Modal>
    );
  }

  const failures = changes.filter(isBreaking).length;
  return (
    <>
      <Modal
        show
        onClose={onClose}
        size="3xl"
        flush
        title={saved ? 'Snapshot' : 'Save snapshot'}
        description={saved ? `What changed since the approved ${env} response.` : `Later ${env} responses are checked against this one, here and with smartreq run --snapshots.`}
        footer={
          <>
            {saved && (
              <Button size="sm" variant="ghost" className="mr-auto" onClick={() => setIsDeleting(true)}>
                <Trash2 className="size-3.5" /> Delete
              </Button>
            )}
            {saved && rulesChanged && !modeChanged && (
              <Button size="sm" variant="secondary" onClick={() => store(withRules(saved, rules), 'Snapshot rules saved')}>
                Save rules only
              </Button>
            )}
            {!saved && (
              <Button size="sm" variant="secondary" onClick={onClose}>
                Cancel
              </Button>
            )}
            <Button
              size="sm"
              disabled={!next || (!!saved && !changes.length && !rulesChanged)}
              onClick={() => next && store(next, savedAsShape(next, rules.mode) ? 'Snapshot saved with fields and types only, since the response is over 256 KB' : saved ? 'Response accepted as the new snapshot' : 'Snapshot saved')}
            >
              {saved ? 'Accept' : 'Save snapshot'}
            </Button>
          </>
        }
      >
        <div className="flex flex-col gap-2 border-b border-border px-5 py-2.5">
          <RulesEditor
            rules={rules}
            onChange={setRules}
            suggestedMatchBy={suggested}
            actions={
              canRepeat && (
                <Button size="xs" variant="ghost" disabled={finding} onClick={() => void findNoisy()} title="Sends the request twice and ignores what differs">
                  {finding ? <Spinner className="size-3.5" /> : <ScanSearch className="size-3.5" />} Find changing fields
                </Button>
              )
            }
          />
          <p role="status" className={`text-xs empty:hidden ${note?.isError ? 'text-destructive-text' : 'text-muted-foreground'}`}>
            {note?.text}
          </p>
          {modeChanged && <p className="text-xs text-muted-foreground">Accept this response to save it with {rules.mode === 'values' ? 'values' : 'fields and types only'}.</p>}
          {problem && (
            <p role="alert" className="text-xs text-destructive-text">
              {problem}
            </p>
          )}
          {next && savedAsShape(next, rules.mode) && <p className="text-xs text-warning-text">This response is over 256 KB, so only its fields and types are saved.</p>}
        </div>
        {saved && (
          <ChangesView
            mode={saved.mode}
            changes={changes}
            onIgnore={(rule) => setRules((r) => ({ ...r, ignore: [...new Set([...r.ignore, rule])] }))}
            empty={{ title: 'Matches the snapshot', message: rulesChanged ? 'With these rules, nothing has changed. Save the rules to keep them.' : 'Nothing has changed since it was saved.' }}
          />
        )}
        {file && (
          <details open={!saved} className={saved ? 'border-t border-border/60' : undefined}>
            <summary className="cursor-pointer px-5 py-2.5 text-xs font-medium text-muted-foreground hover:text-foreground focus-ring">{saved ? `The file if you accept${failures ? ' these changes' : ''}` : 'What is saved'}</summary>
            <p className="px-5 pb-2 text-xs text-muted-foreground">
              Goes to <code className="font-mono text-foreground [overflow-wrap:anywhere]">{file.path}</code> when a folder is connected. Secrets are replaced with [redacted].
            </p>
            <pre tabIndex={0} aria-label="Snapshot file" className="mx-5 mb-4 max-h-72 overflow-auto rounded-md border border-border bg-muted/40 p-3 font-mono text-xs leading-5 focus-ring">
              {file.text.length > 100_000 ? `${file.text.slice(0, 100_000)}\n…` : file.text}
            </pre>
          </details>
        )}
      </Modal>
      <ConfirmDialog
        show={isDeleting}
        title="Delete this snapshot?"
        description={`${env} responses to this request won't be checked any more.`}
        confirmLabel="Delete"
        destructive
        onConfirm={remove}
        onCancel={() => setIsDeleting(false)}
      />
    </>
  );
};
