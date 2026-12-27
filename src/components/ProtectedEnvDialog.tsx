import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { ShieldAlert } from 'lucide-react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { answerProtected, getProtectedPrompt, subscribeProtected } from '../utils/protectedEnv';

/** Answers `askProtected`: confirm a mutating send, or override a blocked bulk/flow run. */
export const ProtectedEnvDialog: React.FC = () => {
  const prompt = useSyncExternalStore(subscribeProtected, getProtectedPrompt);
  const [dontAsk, setDontAsk] = useState(false);
  // Keep the last prompt around while the dialog animates out.
  const [shown, setShown] = useState(prompt);
  useEffect(() => {
    if (prompt) {
      setShown(prompt);
      setDontAsk(false);
    }
  }, [prompt]);

  const p = prompt ?? shown;
  const env = p ? <strong className="font-semibold text-foreground">{p.envName}</strong> : null;

  return (
    <Modal
      show={!!prompt}
      onClose={() => answerProtected(false)}
      size="md"
      icon={<ShieldAlert className="text-destructive" />}
      title={p?.kind === 'run' ? `${p.what === 'bulk' ? 'Bulk run' : p.what === 'flow' ? 'Flow run' : 'Comparison'} blocked` : `Send ${p?.method ?? ''} to a protected environment?`}
      description={p?.kind === 'run' ? <>{env} is protected.</> : <>{env} is protected. Check before changing data there.</>}
      footer={
        p?.kind === 'run' ? (
          <>
            <Button variant="secondary" onClick={() => answerProtected(false)} autoFocus>
              Cancel
            </Button>
            <Button variant="destructive" onClick={() => answerProtected(true)}>
              Run against {p.envName} anyway
            </Button>
          </>
        ) : (
          <>
            <Button variant="secondary" onClick={() => answerProtected(false)} autoFocus>
              Cancel
            </Button>
            <Button variant="destructive" onClick={() => answerProtected(true, dontAsk)}>
              Send {p?.kind === 'send' ? p.method : ''}
            </Button>
          </>
        )
      }
    >
      {p?.kind === 'run' ? (
        <p className="text-body text-muted-foreground">
          {p.what === 'compare' ? (
            'Comparing sends every GET, HEAD and OPTIONS request in the folder. Nothing that changes data is sent, but it can be many requests at once. Pick another environment, or run it this once.'
          ) : (
            <>
              {p.what === 'bulk' ? 'A bulk run sends many requests' : 'A flow sends several requests in a row'}, and some may change data. Runs against
              protected environments are blocked so this does not happen by accident. Switch environments, or run it this once.
            </>
          )}
        </p>
      ) : p?.kind === 'send' ? (
        <>
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1.5 text-body">
            <dt className="text-muted-foreground">Method</dt>
            <dd className="font-mono font-semibold">{p.method}</dd>
            <dt className="text-muted-foreground">Host</dt>
            <dd className="truncate font-mono" title={p.host}>
              {p.host}
            </dd>
            <dt className="text-muted-foreground">Environment</dt>
            <dd className="truncate">{p.envName}</dd>
          </dl>
          {p.skipKey && (
            <label className="mt-4 flex cursor-pointer items-center gap-2 text-body text-muted-foreground select-none">
              <Checkbox checked={dontAsk} onCheckedChange={setDontAsk} aria-label="Don't ask again for this tab" />
              Don't ask again for this tab
            </label>
          )}
        </>
      ) : null}
    </Modal>
  );
};
