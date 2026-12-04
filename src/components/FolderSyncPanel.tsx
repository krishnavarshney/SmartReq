import React, { useEffect, useState } from 'react';
import { FolderGit2, FolderSync, Loader2 } from 'lucide-react';
import { RefreshCw, Unplug, AlertTriangle, CheckCircle2 } from './ui/icons';
import { Button, IconButton } from './ui/Button';
import { Tooltip } from './ui/Tooltip';
import { Popover, PopoverContent, PopoverTrigger } from './shadcn/popover';
import { useFolderSync, type FolderSyncStatus } from '../context/FolderSyncContext';
import { cn } from '../lib/utils';

const relative = (ts: number | null, now: number) => {
  if (!ts) return '';
  const s = Math.round((now - ts) / 1000);
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  return new Date(ts).toLocaleTimeString();
};

const STATUS_DOT: Record<FolderSyncStatus, string> = {
  unsupported: 'bg-muted-foreground/40',
  disconnected: 'bg-muted-foreground/40',
  'needs-permission': 'bg-warning',
  syncing: 'bg-info',
  synced: 'bg-success',
  conflict: 'bg-warning',
  error: 'bg-destructive',
};

/** Connect, reconnect, resolve and inspect the local-folder (Git) sync. */
export const FolderSyncPanel: React.FC<{ compact?: boolean }> = ({ compact }) => {
  const { status, folderName, lastSyncedAt, error, warnings, connect, reconnect, disconnect, refresh, resolveConflict } = useFolderSync();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  if (status === 'unsupported') {
    return (
      <p className="text-xs leading-relaxed text-muted-foreground">
        Saving to a local folder needs a Chromium browser (Chrome, Edge, Brave, Arc). In this browser your workspace stays in browser storage; use
        Export JSON below to move it.
      </p>
    );
  }

  if (status === 'disconnected') {
    return (
      <div className="space-y-2">
        {!compact && (
          <p className="text-xs leading-relaxed text-muted-foreground">
            Save collections, environments and flows as readable JSON files in a folder, such as your project&apos;s repository, and commit
            them with Git. Secret variable values go to <code className="font-mono text-foreground">*.secret.json</code> files, which are kept
            out of Git. Response history stays in the browser.
          </p>
        )}
        <Button variant="secondary" onClick={() => void connect()}>
          <FolderGit2 className="size-4" /> Choose folder…
        </Button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      <div className="flex items-start gap-2.5 rounded-md border border-border bg-muted/40 p-2.5">
        <span className={cn('mt-1.5 size-2 shrink-0 rounded-full', STATUS_DOT[status])} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="truncate font-mono text-body text-foreground" title={folderName ?? ''}>
            {folderName}
          </p>
          <p className="text-xs text-muted-foreground" role="status" aria-live="polite">
            {status === 'synced' && (
              <span className="inline-flex items-center gap-1">
                <CheckCircle2 className="size-3 text-success-text" /> Saved {relative(lastSyncedAt, now)}
              </span>
            )}
            {status === 'syncing' && (
              <span className="inline-flex items-center gap-1">
                <Loader2 className="size-3 animate-spin" /> Syncing…
              </span>
            )}
            {status === 'needs-permission' && 'The browser needs your permission again to edit this folder.'}
            {status === 'conflict' && 'Both this browser and the folder changed since the last sync.'}
            {status === 'error' && <span className="text-destructive-text">{error}</span>}
          </p>
        </div>
        <Tooltip content="Disconnect folder (files stay on disk)">
          <IconButton size="sm" aria-label="Disconnect folder" onClick={() => void disconnect()}>
            <Unplug className="size-4" />
          </IconButton>
        </Tooltip>
      </div>

      {status === 'needs-permission' && (
        <Button onClick={() => void reconnect()}>
          <FolderSync className="size-4" /> Allow access
        </Button>
      )}

      {status === 'conflict' && (
        <div className="space-y-2">
          <p className="text-xs leading-relaxed text-muted-foreground">
            Keep the folder version (for example after <code className="font-mono text-foreground">git pull</code>) or overwrite the folder with
            what&apos;s in this browser. The other side&apos;s changes are discarded; Git still has the folder&apos;s history.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void resolveConflict('folder')}>Keep folder version</Button>
            <Button variant="secondary" onClick={() => void resolveConflict('browser')}>
              Overwrite folder
            </Button>
          </div>
        </div>
      )}

      {(status === 'synced' || status === 'error') && (
        <Button variant="secondary" size="sm" onClick={() => void refresh()}>
          <RefreshCw className="size-3.5" /> Reload from folder
        </Button>
      )}

      {warnings.length > 0 && (
        <div className="rounded-md border border-warning/40 bg-warning-bg p-2.5 text-xs text-warning-text">
          <p className="flex items-center gap-1.5 font-medium">
            <AlertTriangle className="size-3.5" /> {warnings.length} file{warnings.length === 1 ? '' : 's'} could not be read and were skipped
          </p>
          <ul className="mt-1 space-y-0.5 font-mono">
            {warnings.slice(0, 5).map((w) => (
              <li key={w} className="truncate" title={w}>
                {w}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

/** Header button in the Collections panel: shows sync state, opens the panel. */
export const FolderSyncButton: React.FC = () => {
  const { status, folderName } = useFolderSync();
  if (status === 'unsupported') return null;
  const label =
    status === 'disconnected'
      ? 'Save to a folder (Git)'
      : status === 'needs-permission'
        ? `Folder ${folderName}: access needed`
        : status === 'conflict'
          ? `Folder ${folderName}: changes on both sides`
          : `Synced with folder ${folderName}`;
  return (
    <Popover>
      <Tooltip content={label} side="bottom">
        <PopoverTrigger asChild>
          <IconButton size="sm" aria-label={label} className="relative">
            <FolderGit2 className="size-4" />
            {status !== 'disconnected' && (
              <span aria-hidden="true" className={cn('absolute right-1 top-1 size-1.5 rounded-full ring-2 ring-card', STATUS_DOT[status])} />
            )}
          </IconButton>
        </PopoverTrigger>
      </Tooltip>
      <PopoverContent align="end" className="w-80 p-3">
        <p className="mb-2 text-body font-semibold text-foreground">Folder sync</p>
        <FolderSyncPanel compact />
      </PopoverContent>
    </Popover>
  );
};
