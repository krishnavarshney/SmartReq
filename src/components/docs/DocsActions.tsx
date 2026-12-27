import React, { Suspense, lazy, useId, useState } from 'react';
import { Sparkles } from '../ui/icons';
import { Button } from '../ui/Button';
import { Switch } from '../ui/Switch';
import { useWorkspace } from '../../context/WorkspaceContext';
import type { Collection, RequestNode, Workspace } from '../../types';

const DraftDescriptionModal = lazy(() => import('./DraftDescriptionModal').then((m) => ({ default: m.DraftDescriptionModal })));

/** The nearest folder or collection above that is left out of the docs, and takes this along. */
const hiddenBy = (ws: Workspace, id: string): string | undefined => {
  const search = (nodes: (Collection | RequestNode)[], above: string | undefined): string | undefined | null => {
    for (const n of nodes) {
      if (n.id === id) return above;
      if (n.type === 'request') continue;
      const found = search(n.children, n.docs === false ? n.name : above);
      if (found !== null) return found;
    }
    return null;
  };
  return search(ws.collections, undefined) ?? undefined;
};

/** Beside a description: draft it with AI, and keep the item in or out of published docs. */
export const DocsActions: React.FC<{ nodeId: string }> = ({ nodeId }) => {
  const { workspace, findNode, updateNode } = useWorkspace();
  const id = useId();
  const [drafting, setDrafting] = useState(false);
  const node = findNode(nodeId);
  if (!node) return null;
  const above = hiddenBy(workspace, nodeId);

  return (
    <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-1">
      {above === undefined ? (
        <span className="flex min-h-8 items-center gap-2 touch:min-h-10">
          <label id={id} htmlFor={`${id}-switch`} className="text-xs text-muted-foreground">
            Publish in docs
          </label>
          <Switch
            id={`${id}-switch`}
            size="sm"
            aria-labelledby={id}
            checked={node.docs !== false}
            onCheckedChange={(on) =>
              updateNode(nodeId, (n) => {
                const { docs: _docs, ...rest } = n;
                return (on ? rest : { ...rest, docs: false }) as typeof n;
              })
            }
          />
        </span>
      ) : (
        <span className="text-xs text-muted-foreground">Not in the docs, because “{above}” is left out</span>
      )}
      <Button size="sm" variant="secondary" onClick={() => setDrafting(true)}>
        <Sparkles className="size-3.5" /> Draft with AI
      </Button>
      {drafting && (
        <Suspense fallback={null}>
          <DraftDescriptionModal node={node} onClose={() => setDrafting(false)} />
        </Suspense>
      )}
    </div>
  );
};
