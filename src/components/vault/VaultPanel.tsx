import React, { useState } from 'react';
import { Copy, Eye, EyeOff, KeyRound, LockKeyhole, MoreHorizontal, Pencil, Plus, ShieldCheck, Trash2 } from 'lucide-react';
import { Button, IconButton } from '../ui/Button';
import { Input } from '../ui/Input';
import { Tooltip } from '../ui/Tooltip';
import { ConfirmDialog, Modal } from '../ui/Modal';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '../ui/DropdownMenu';
import { useToast } from '../../context/ToastContext';
import { useVault } from './useVault';
import { UnlockForm } from './PassphraseForm';
import { changePassphrase, createVault, deleteSecret, destroyVault, lockVault, MASK, setSecret, type VaultSecret } from '../../storage/vault';

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

const Ref: React.FC<{ name: string }> = ({ name }) => <code className="rounded bg-muted px-1 font-mono text-meta text-foreground">{`{{vault.${name}}}`}</code>;

/** Name + value fields for adding or editing a secret. */
const SecretForm: React.FC<{ initial?: VaultSecret; onDone: () => void }> = ({ initial, onDone }) => {
  const [name, setName] = useState(initial?.name ?? '');
  const [value, setValue] = useState(initial?.value ?? '');
  const [show, setShow] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim() || busy) return;
    setBusy(true);
    try {
      await setSecret(name, value, initial?.name);
      onDone();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-2 rounded-lg border border-border bg-muted/30 p-2.5" onKeyDown={(e) => e.key === 'Escape' && initial && onDone()}>
      <Input size="sm" value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. stripeKey" aria-label="Secret name" autoFocus spellCheck={false} className="font-mono" />
      <div className="flex gap-1.5">
        <Input
          size="sm"
          type={show ? 'text' : 'password'}
          autoComplete="off"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          placeholder="Value"
          aria-label="Secret value"
          spellCheck={false}
          className="flex-1 font-mono"
        />
        <IconButton type="button" variant="ghost" className="size-7" onClick={() => setShow((s) => !s)} aria-label={show ? 'Hide value' : 'Show value'}>
          {show ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
        </IconButton>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive-text">
          {error}
        </p>
      )}
      <div className="flex justify-end gap-1.5">
        <Button type="button" size="xs" variant="ghost" onClick={onDone}>
          Cancel
        </Button>
        <Button type="submit" size="xs" isLoading={busy} disabled={!name.trim()}>
          {initial ? 'Save' : 'Add secret'}
        </Button>
      </div>
    </form>
  );
};

const SecretRow: React.FC<{ secret: VaultSecret; onEdit: () => void; onDelete: () => void }> = ({ secret, onEdit, onDelete }) => {
  const [shown, setShown] = useState(false);
  const { addToast } = useToast();
  const copyRef = async () => {
    await navigator.clipboard?.writeText(`{{vault.${secret.name}}}`).catch(() => undefined);
    addToast(`Copied {{vault.${secret.name}}}`, 'success');
  };
  return (
    <li className="group flex items-center gap-2 rounded-md px-2 py-1.5 hover:bg-accent/60">
      <KeyRound className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-mono text-xs text-foreground" title={secret.name}>
          {secret.name}
        </p>
        <p className="truncate font-mono text-meta text-muted-foreground">{shown ? secret.value || '(empty)' : MASK}</p>
      </div>
      <span className="flex items-center opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 touch:opacity-100">
        <Tooltip content={shown ? 'Hide value' : 'Show value'}>
          <IconButton variant="ghost" className="size-7" onClick={() => setShown((s) => !s)} aria-label={`${shown ? 'Hide' : 'Show'} ${secret.name}`}>
            {shown ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
          </IconButton>
        </Tooltip>
        <Tooltip content="Copy reference">
          <IconButton variant="ghost" className="size-7" onClick={copyRef} aria-label={`Copy reference to ${secret.name}`}>
            <Copy className="size-3.5" />
          </IconButton>
        </Tooltip>
        <DropdownMenu>
          <DropdownMenuTrigger aria-label={`Actions for ${secret.name}`} className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-background/60 hover:text-foreground focus-ring">
            <MoreHorizontal className="size-3.5" />
          </DropdownMenuTrigger>
          <DropdownMenuContent className="w-40">
            <DropdownMenuItem onClick={onEdit}>
              <Pencil /> Edit
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem destructive onClick={onDelete}>
              <Trash2 /> Delete
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </span>
    </li>
  );
};

const CreateVault: React.FC = () => {
  const [pass, setPass] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mismatch = !!confirm && pass !== confirm;
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy || mismatch || !pass) return;
    setBusy(true);
    try {
      await createVault(pass);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} className="flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="vault-new-pass" className="text-xs font-medium text-foreground">
          Choose a passphrase
        </label>
        <Input id="vault-new-pass" type="password" autoComplete="new-password" value={pass} onChange={(e) => setPass(e.target.value)} />
      </div>
      <div className="flex flex-col gap-1.5">
        <label htmlFor="vault-new-pass2" className="text-xs font-medium text-foreground">
          Type it again
        </label>
        <Input id="vault-new-pass2" type="password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} invalid={mismatch} />
      </div>
      {(error || mismatch) && (
        <p role="alert" className="text-xs text-destructive-text">
          {mismatch ? "The passphrases don't match." : error}
        </p>
      )}
      <p className="text-xs leading-relaxed text-muted-foreground">There is no recovery. If you forget the passphrase, the secrets in this vault are gone.</p>
      <Button type="submit" isLoading={busy} disabled={!pass || pass.length < 8 || pass !== confirm}>
        <ShieldCheck className="size-4" /> Create vault
      </Button>
      {pass && pass.length < 8 && <p className="text-meta text-muted-foreground">At least 8 characters.</p>}
    </form>
  );
};

const ChangePassphraseModal: React.FC<{ show: boolean; onClose: () => void }> = ({ show, onClose }) => {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const { addToast } = useToast();
  const close = () => {
    setCurrent('');
    setNext('');
    setError(null);
    onClose();
  };
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await changePassphrase(current, next);
      addToast('Passphrase changed', 'success');
      close();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal show={show} onClose={close} size="sm" icon={<LockKeyhole />} title="Change passphrase" description="The vault is re-encrypted with a key from the new passphrase.">
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Input type="password" autoComplete="current-password" placeholder="Current passphrase" aria-label="Current passphrase" value={current} onChange={(e) => setCurrent(e.target.value)} autoFocus />
        <Input type="password" autoComplete="new-password" placeholder="New passphrase (8+ characters)" aria-label="New passphrase" value={next} onChange={(e) => setNext(e.target.value)} />
        {error && (
          <p role="alert" className="text-xs text-destructive-text">
            {error}
          </p>
        )}
        <Button type="submit" isLoading={busy} disabled={!current || next.length < 8}>
          Change passphrase
        </Button>
      </form>
    </Modal>
  );
};

/** Sidebar panel: create, unlock, and manage the encrypted secrets vault. */
export const VaultPanel: React.FC = () => {
  const vault = useVault();
  const { addToast } = useToast();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [destroying, setDestroying] = useState(false);
  const [changing, setChanging] = useState(false);
  const unlocked = vault.status === 'unlocked';

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border pl-3 pr-1.5">
        <h2 className="flex items-center gap-2 truncate text-body font-semibold text-foreground">
          Vault
          {vault.status !== 'none' && vault.status !== 'loading' && (
            <span className={`text-meta font-normal ${unlocked ? 'text-success-text' : 'text-muted-foreground'}`}>{unlocked ? 'Unlocked' : 'Locked'}</span>
          )}
        </h2>
        {unlocked && (
          <span className="flex items-center gap-0.5">
            <Tooltip content="New secret" side="bottom">
              <IconButton size="sm" aria-label="New secret" onClick={() => setAdding(true)}>
                <Plus className="h-4 w-4" />
              </IconButton>
            </Tooltip>
            <Tooltip content="Lock now" side="bottom">
              <IconButton size="sm" aria-label="Lock the vault" onClick={lockVault}>
                <LockKeyhole className="h-4 w-4" />
              </IconButton>
            </Tooltip>
            <DropdownMenu>
              <DropdownMenuTrigger aria-label="Vault actions" className="flex size-7 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground focus-ring">
                <MoreHorizontal className="size-4" />
              </DropdownMenuTrigger>
              <DropdownMenuContent className="w-48" align="end">
                <DropdownMenuItem onClick={() => setChanging(true)}>
                  <KeyRound /> Change passphrase
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem destructive onClick={() => setDestroying(true)}>
                  <Trash2 /> Delete vault
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        )}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <p className="mb-4 text-xs leading-relaxed text-muted-foreground">
          Secrets are encrypted on this device with your passphrase and never synced, exported or written to the workspace folder. Use one as <Ref name="name" /> in
          any field. History masks their values.
        </p>

        {vault.status === 'none' && <CreateVault />}

        {vault.status === 'locked' && (
          <div className="flex flex-col gap-4">
            <UnlockForm id="vault-unlock-panel" />
            {vault.names.length > 0 && (
              <div>
                <h3 className="mb-1.5 text-meta font-medium uppercase tracking-wide text-muted-foreground">{vault.names.length} secrets</h3>
                <ul className="flex flex-col gap-0.5">
                  {vault.names.map((n) => (
                    <li key={n} className="flex items-center gap-2 px-2 py-1 font-mono text-xs text-muted-foreground">
                      <LockKeyhole className="size-3 shrink-0" aria-hidden="true" /> {n}
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </div>
        )}

        {unlocked && (
          <div className="flex flex-col gap-2">
            {adding && <SecretForm onDone={() => setAdding(false)} />}
            {vault.secrets.length === 0 && !adding ? (
              <div className="rounded-lg border border-dashed border-border px-3 py-5 text-center">
                <p className="text-xs text-muted-foreground">No secrets yet.</p>
                <Button size="sm" variant="secondary" className="mt-2" onClick={() => setAdding(true)}>
                  <Plus className="size-3.5" /> Add a secret
                </Button>
              </div>
            ) : (
              <ul className="flex flex-col gap-0.5" aria-label="Secrets">
                {vault.secrets.map((s) =>
                  editing === s.name ? (
                    <li key={s.name}>
                      <SecretForm initial={s} onDone={() => setEditing(null)} />
                    </li>
                  ) : (
                    <SecretRow key={s.name} secret={s} onEdit={() => setEditing(s.name)} onDelete={() => setPendingDelete(s.name)} />
                  )
                )}
              </ul>
            )}
            <p className="mt-3 text-meta leading-relaxed text-muted-foreground">
              Locks after 15 idle minutes and when you close the tab. The CLI can&apos;t read the vault: pass values there with{' '}
              <code className="font-mono text-foreground">--var vault.name=…</code>
            </p>
          </div>
        )}
      </div>

      <ConfirmDialog
        show={!!pendingDelete}
        title={`Delete ${pendingDelete ?? ''}?`}
        description="Requests that use it will send the reference literally."
        confirmLabel="Delete"
        destructive
        onCancel={() => setPendingDelete(null)}
        onConfirm={() => {
          const name = pendingDelete;
          setPendingDelete(null);
          if (name) void deleteSecret(name).catch((e) => addToast(errorText(e), 'error'));
        }}
      />
      <ConfirmDialog
        show={destroying}
        title="Delete the vault?"
        description="Every secret in it is deleted from this device. This can't be undone."
        confirmLabel="Delete vault"
        destructive
        onCancel={() => setDestroying(false)}
        onConfirm={() => {
          setDestroying(false);
          void destroyVault();
        }}
      />
      <ChangePassphraseModal show={changing} onClose={() => setChanging(false)} />
    </div>
  );
};
