import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { RealtimeMessage, RealtimeSession } from '../../api/realtime';
import { MAX_MESSAGES } from '../../api/realtime';
import { Button, IconButton } from '../ui/Button';
import { Input } from '../ui/Input';
import { Textarea } from '../ui/Textarea';
import { Tooltip } from '../ui/Tooltip';
import { EmptyState } from '../ui/EmptyState';
import { AlertTriangle, ArrowDown, ArrowUp, Copy, Info, Search, Send, Trash2, Wand2, Zap } from '../icons';
import { formatBytes } from '../../utils/formatters';
import { MOD_KEY } from '../Header';

interface RealtimePanelProps {
  protocol: 'ws' | 'sse';
  session?: RealtimeSession;
  onSend: (text: string) => void;
  onClear: () => void;
  onCopy: (text: string) => void;
}

const time = (at: number) => {
  const d = new Date(at);
  return `${d.toLocaleTimeString(undefined, { hour12: false })}.${String(d.getMilliseconds()).padStart(3, '0')}`;
};

const elapsed = (ms: number) => {
  const s = Math.floor(ms / 1000);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(s % 60).padStart(2, '0')}`;
};

export const prettyJson = (text: string): string | null => {
  const t = text.trim();
  if (!t.startsWith('{') && !t.startsWith('[')) return null;
  try {
    return JSON.stringify(JSON.parse(t), null, 2);
  } catch {
    return null;
  }
};

/** Re-render every second while connected, for the elapsed time. */
const useTicker = (active: boolean) => {
  const [, set] = useState(0);
  useEffect(() => {
    if (!active) return;
    const id = setInterval(() => set((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [active]);
};

const DIR_ICON = {
  in: <ArrowDown className="h-3.5 w-3.5 text-success" aria-label="Received" />,
  out: <ArrowUp className="h-3.5 w-3.5 text-info" aria-label="Sent" />,
  system: <Info className="h-3.5 w-3.5 text-muted-foreground" aria-label="Connection event" />,
};

export const MessageRow = React.memo<{ m: RealtimeMessage; onCopy: (t: string) => void }>(({ m, onCopy }) => {
  const [open, setOpen] = useState(false);
  const { expandable, prettyIfShort } = useMemo(() => {
    if (m.dir === 'system') return { expandable: false, prettyIfShort: null };
    if (m.text.length > 160 || m.text.includes('\n')) return { expandable: true, prettyIfShort: null };
    const formatted = prettyJson(m.text);
    return { expandable: !!formatted, prettyIfShort: formatted };
  }, [m.text, m.dir]);
  const pretty = useMemo(
    () => (open && m.dir !== 'system' ? (prettyIfShort ?? prettyJson(m.text)) : null),
    [open, m.text, m.dir, prettyIfShort]
  );
  const icon = m.level === 'error' ? <AlertTriangle className="h-3.5 w-3.5 text-destructive" aria-label="Error" /> : m.level === 'warning' ? <AlertTriangle className="h-3.5 w-3.5 text-warning" aria-label="Warning" /> : DIR_ICON[m.dir];
  return (
    <li
      className={`group grid grid-cols-[auto_1rem_1fr_auto] items-start gap-x-2.5 border-b border-border/60 px-3 py-1.5 text-xs ${m.dir === 'system' ? 'bg-muted/30' : ''}`}
    >
      <span className="pt-px font-mono tabular-nums text-muted-foreground">{time(m.at)}</span>
      <span className="pt-px">{icon}</span>
      <div className="min-w-0">
        {(m.event || m.eventId) && (
          <div className="mb-0.5 flex gap-1.5 font-mono text-meta">
            {m.event && <span className="rounded bg-muted px-1 text-foreground">{m.event}</span>}
            {m.eventId && <span className="text-muted-foreground">id {m.eventId}</span>}
          </div>
        )}
        {expandable ? (
          <button type="button" onClick={() => setOpen((v) => !v)} className="block w-full text-left" aria-expanded={open}>
            {open ? (
              <pre className="whitespace-pre-wrap break-all font-mono text-foreground">{pretty ?? m.text}</pre>
            ) : (
              <span className="line-clamp-2 break-all font-mono text-foreground">{m.text}</span>
            )}
          </button>
        ) : (
          <span className={`whitespace-pre-wrap break-all ${m.dir === 'system' ? 'text-muted-foreground' : 'font-mono text-foreground'}`}>{m.text || <i className="text-muted-foreground">(empty)</i>}</span>
        )}
      </div>
      <span className="flex items-center gap-1">
        {m.dir !== 'system' && <span className="font-mono tabular-nums text-muted-foreground">{formatBytes(m.bytes)}</span>}
        <IconButton variant="ghost" className="size-6 opacity-0 focus-visible:opacity-100 group-hover:opacity-100" onClick={() => onCopy(m.text)} aria-label="Copy message">
          <Copy className="h-3 w-3" />
        </IconButton>
      </span>
    </li>
  );
});
MessageRow.displayName = 'MessageRow';

/** Live message log for WebSocket and SSE requests, with a composer for WebSocket. */
export const RealtimePanel: React.FC<RealtimePanelProps> = ({ protocol, session, onSend, onClear, onCopy }) => {
  const [filter, setFilter] = useState('');
  const [draft, setDraft] = useState('');
  const listRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const open = session?.status === 'open';
  useTicker(open);

  const messages = useMemo(() => {
    const all = session?.messages ?? [];
    const q = filter.trim().toLowerCase();
    return q ? all.filter((m) => m.text.toLowerCase().includes(q) || m.event?.toLowerCase().includes(q)) : all;
  }, [session?.messages, filter]);

  // Follow new messages unless the user scrolled up to read.
  useLayoutEffect(() => {
    const el = listRef.current;
    if (el && stickRef.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  const send = () => {
    if (!open || !draft.trim()) return;
    onSend(draft);
  };
  const draftJson = prettyJson(draft);

  if (!session) {
    return (
      <EmptyState
        icon={<Zap />}
        title={protocol === 'ws' ? 'WebSocket' : 'Server-Sent Events'}
        message={
          protocol === 'ws'
            ? 'Connect to open the socket. Messages you send and receive appear here, newest at the bottom.'
            : 'Connect to start streaming. Each event appears here as it arrives, with its event name and id.'
        }
      />
    );
  }

  const status =
    session.status === 'connecting'
      ? { label: 'Connecting', dot: 'bg-warning animate-pulse' }
      : open
        ? { label: 'Connected', dot: 'bg-success' }
        : { label: 'Disconnected', dot: 'bg-muted-foreground' };
  const since = session.openedAt ? (open ? Date.now() : (session.closedAt ?? Date.now())) - session.openedAt : 0;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-border px-3 py-2">
        <span className="flex items-center gap-2 text-xs font-medium" role="status">
          <span className={`h-2 w-2 rounded-full ${status.dot}`} aria-hidden="true" />
          {status.label}
          {session.openedAt && <span className="font-mono tabular-nums text-muted-foreground">{elapsed(since)}</span>}
        </span>
        <span className="flex items-center gap-3 font-mono text-xs tabular-nums text-muted-foreground">
          <span className="flex items-center gap-1" title="Received">
            <ArrowDown className="h-3 w-3 text-success" aria-hidden="true" /> {session.received}
          </span>
          {protocol === 'ws' && (
            <span className="flex items-center gap-1" title="Sent">
              <ArrowUp className="h-3 w-3 text-info" aria-hidden="true" /> {session.sent}
            </span>
          )}
        </span>
        <div className="ml-auto flex items-center gap-1.5">
          <Input size="sm" icon={<Search className="h-3.5 w-3.5" />} value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter messages" aria-label="Filter messages" className="w-40 sm:w-52" />
          <Tooltip content="Clear the log">
            <IconButton variant="ghost" className="size-8" onClick={onClear} aria-label="Clear the log" disabled={!session.messages.length}>
              <Trash2 className="h-3.5 w-3.5" />
            </IconButton>
          </Tooltip>
        </div>
      </div>

      <div
        ref={listRef}
        className="min-h-0 flex-1 overflow-auto"
        onScroll={(e) => {
          const el = e.currentTarget;
          stickRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        }}
      >
        {session.dropped > 0 && (
          <p className="border-b border-border/60 px-3 py-1.5 text-center text-meta text-muted-foreground">
            {session.dropped.toLocaleString()} older messages removed. The log keeps the latest {MAX_MESSAGES.toLocaleString()}.
          </p>
        )}
        {messages.length ? (
          <ul aria-label="Messages" aria-live="polite" aria-relevant="additions">
            {messages.map((m) => (
              <MessageRow key={m.id} m={m} onCopy={onCopy} />
            ))}
          </ul>
        ) : (
          <p className="px-3 py-8 text-center text-xs text-muted-foreground">{filter ? 'No messages match the filter.' : session.status === 'connecting' ? 'Connecting…' : 'No messages yet.'}</p>
        )}
      </div>

      {protocol === 'ws' && (
        <div className="shrink-0 border-t border-border p-2">
          <Textarea
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                e.stopPropagation();
                send();
              }
            }}
            placeholder={open ? 'Message to send. Text or JSON.' : 'Connect to send messages.'}
            aria-label="Message to send"
            spellCheck={false}
            className="min-h-[64px] resize-y font-mono text-xs"
          />
          <div className="mt-2 flex items-center justify-between gap-2">
            <Button variant="ghost" size="sm" onClick={() => draftJson && setDraft(draftJson)} disabled={!draftJson || draftJson === draft}>
              <Wand2 className="h-3.5 w-3.5" /> Format JSON
            </Button>
            <Tooltip content="Send message" shortcut={`${MOD_KEY} Enter`}>
              <Button size="sm" onClick={send} disabled={!open || !draft.trim()}>
                <Send className="h-3.5 w-3.5" /> Send
              </Button>
            </Tooltip>
          </div>
        </div>
      )}
    </div>
  );
};
