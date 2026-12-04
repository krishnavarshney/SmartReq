import React, { useEffect, useRef, useState } from 'react';
import { Input } from '../ui/Input';
import { Button } from '../ui/Button';
import { LockKeyholeOpen } from 'lucide-react';
import { unlockVault } from '../../storage/vault';

/** Passphrase field + Unlock. Used in the sidebar panel and the send-time prompt. */
export const UnlockForm: React.FC<{ onUnlocked?: () => void; autoFocus?: boolean; id: string }> = ({ onUnlocked, autoFocus, id }) => {
  const [passphrase, setPassphrase] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!passphrase || busy) return;
    setBusy(true);
    setError(null);
    try {
      await unlockVault(passphrase);
      setPassphrase('');
      onUnlocked?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      ref.current?.select();
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className="flex flex-col gap-2">
      <label htmlFor={id} className="text-xs font-medium text-foreground">
        Passphrase
      </label>
      <div className="flex gap-2">
        <Input
          ref={ref}
          id={id}
          type="password"
          autoComplete="current-password"
          value={passphrase}
          onChange={(e) => setPassphrase(e.target.value)}
          invalid={!!error}
          aria-describedby={error ? `${id}-error` : undefined}
          className="flex-1"
        />
        <Button type="submit" isLoading={busy} disabled={!passphrase}>
          {!busy && <LockKeyholeOpen className="size-4" />} Unlock
        </Button>
      </div>
      {error && (
        <p id={`${id}-error`} role="alert" className="text-xs text-destructive-text">
          {error}
        </p>
      )}
    </form>
  );
};
