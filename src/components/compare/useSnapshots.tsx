import React, { Suspense, lazy, useMemo, useState } from 'react';
import { useCompareApi } from '../../context/CompareContext';
import { useWorkspace } from '../../context/WorkspaceContext';
import { isBreaking, isSafeMethod } from '../../engine/compare';
import { checkSnapshot, findSnapshot } from '../../engine/snapshot';
import { makeRedactor } from '../../utils/redact';
import type { SingleRequestLog } from '../../types';

const SnapshotDialog = lazy(() => import('./SnapshotDialog').then((m) => ({ default: m.SnapshotDialog })));
const EnvironmentCompareModal = lazy(() => import('./EnvironmentCompareModal').then((m) => ({ default: m.EnvironmentCompareModal })));

/** What the response panel needs to show for snapshots and comparing environments. */
export interface ResponseCompare {
  /** Compare with another environment. Undefined when there is none, or the request could change data. */
  onCompareEnvironment?: () => void;
  /** Undefined when the request isn't saved in a collection. */
  snapshot?: {
    /** How the shown response relates to its snapshot. Undefined when there is none yet. */
    changes?: number;
    onOpen: () => void;
  };
}

/** Compare and snapshot actions for the shown response, and their dialogs. */
export const useResponseCompare = (log: SingleRequestLog | null, savedRequestId: string | undefined, name: string): { compare: ResponseCompare; dialogs: React.ReactNode } => {
  const { workspace, environments } = useWorkspace();
  const { contextFor } = useCompareApi();
  /** The response the dialog was opened for: a new one arriving behind it must not be approved unseen. */
  const [snapshotOf, setSnapshotOf] = useState<SingleRequestLog | null>(null);
  const [compareOf, setCompareOf] = useState<SingleRequestLog | null>(null);

  const environmentId = log?.response.environmentId;
  const snapshot = findSnapshot(workspace.snapshots, savedRequestId, environmentId);
  const changes = useMemo(() => {
    if (!log || !snapshot || !log.response.status || environmentId === undefined) return undefined;
    const { secrets } = contextFor(log.originalRequest, environmentId, savedRequestId);
    return checkSnapshot(snapshot, log.response, makeRedactor(secrets)).filter(isBreaking).length;
  }, [log, snapshot, environmentId, savedRequestId, contextFor]);

  const others = environments.filter((e) => e.id !== environmentId);
  const canCompare = !!log?.response.status && isSafeMethod(log.originalRequest.method) && (others.length > 0 || (environments.length > 0 && environmentId != null));

  return {
    compare: {
      onCompareEnvironment: log && canCompare ? () => setCompareOf(log) : undefined,
      snapshot: log?.response.status && savedRequestId ? { changes, onOpen: () => setSnapshotOf(log) } : undefined,
    },
    dialogs: (
      <Suspense fallback={null}>
        {snapshotOf && savedRequestId && <SnapshotDialog log={snapshotOf} requestId={savedRequestId} name={name} onClose={() => setSnapshotOf(null)} />}
        {compareOf && <EnvironmentCompareModal log={compareOf} requestId={savedRequestId} initial={others[0]?.id ?? null} onClose={() => setCompareOf(null)} />}
      </Suspense>
    ),
  };
};
