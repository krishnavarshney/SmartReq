import React, { useEffect, useId, useState } from 'react';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { Check, Copy } from './icons';
import { Field, FieldDescription, FieldLabel } from './shadcn/field';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from './shadcn/input-group';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';
import { Input } from './ui/Input';
import { Switch } from './ui/Switch';
import { useToast } from '../context/ToastContext';
import { useAgentSettings } from '../hooks/useAgentSettings';
import { pingAgent, setAgentSettings, type AgentStatus } from '../agent/client';
import { connectAgent, resolveAgentBadge } from '../agent/panelState';
import { AGENT_DEFAULT_URL, formatAgentCommand } from '../agent/protocol';

type SectionComponent = React.FC<{ title: string; description?: React.ReactNode; children: React.ReactNode; aside?: React.ReactNode }>;

const StatusBadge: React.FC<{ enabled: boolean; status: AgentStatus | null; checking: boolean }> = ({ enabled, status, checking }) => {
  const badge = resolveAgentBadge(enabled, status, checking);
  return (
    <Badge tone={badge.tone} dot={badge.dot}>
      {badge.label}
    </Badge>
  );
};

const CommandBox: React.FC<{
  command: string;
  onCopy: () => void;
  copied: boolean;
  label?: string;
  testId?: string;
}> = ({ command, onCopy, copied, label = 'Copy command', testId }) => (
  <div
    className="flex items-center justify-between gap-2 rounded-md border border-border bg-background/80 px-2.5 py-1.5"
    data-testid={testId}
  >
    <code className="min-w-0 overflow-x-auto whitespace-nowrap font-mono text-xs text-foreground">{command}</code>
    <Button type="button" size="xs" variant="ghost" onClick={onCopy} aria-label={label} className="shrink-0">
      {copied ? <Check className="h-3.5 w-3.5 text-success" /> : <Copy className="h-3.5 w-3.5" />}
      {copied ? 'Copied' : 'Copy'}
    </Button>
  </div>
);

/** Settings › Agent: route requests through `smartreq agent` on this computer. */
export const AgentSettingsPanel: React.FC<{ Section: SectionComponent; active: boolean }> = ({ Section, active }) => {
  const id = useId();
  const saved = useAgentSettings();
  const { addToast } = useToast();
  const [url, setUrl] = useState(saved.url);
  const [token, setToken] = useState(saved.token);
  const [showToken, setShowToken] = useState(false);
  const [status, setStatus] = useState<AgentStatus | null>(null);
  const [checking, setChecking] = useState(false);
  const [copiedKey, setCopiedKey] = useState<'setup' | 'restart' | null>(null);

  const origin = window.location.origin;
  const setupCommand = formatAgentCommand(origin);
  const restartCommand = formatAgentCommand(origin, { forceAllowOrigin: true });

  useEffect(() => {
    if (!active) return;
    setUrl(saved.url);
    setToken(saved.token);
    setShowToken(false);
    setStatus(null);
    setCopiedKey(null);
    // Show where things stand when the section opens without changing `enabled`.
    if (saved.enabled && saved.token) void check(saved.url, saved.token);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  async function check(u: string, t: string) {
    setChecking(true);
    try {
      setStatus(await pingAgent(u.trim() || AGENT_DEFAULT_URL, t.trim()));
    } finally {
      setChecking(false);
    }
  }

  async function handleConnect(u = url, t = token) {
    setChecking(true);
    try {
      const result = await connectAgent({ url: u, token: t }, { ping: pingAgent, save: setAgentSettings });
      setStatus(result.status);
      if (result.connected) {
        setUrl(result.url);
        setToken(result.token);
        addToast('Connected to SmartReq agent', 'success');
      }
    } finally {
      setChecking(false);
    }
  }

  const handleToggleRouting = (nextEnabled: boolean) => {
    if (!nextEnabled) {
      setAgentSettings({ enabled: false });
      setStatus(null);
      return;
    }
    void handleConnect(url, token);
  };

  const handleDisconnect = () => {
    setAgentSettings({ enabled: false, token: '' });
    setToken('');
    setStatus(null);
    addToast('Disconnected from SmartReq agent', 'info');
  };

  const copyCommand = (command: string, key: 'setup' | 'restart') => {
    navigator.clipboard.writeText(command).then(
      () => {
        setCopiedKey(key);
        addToast('Command copied.', 'success');
        window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
      },
      () => addToast('Could not copy to the clipboard.', 'error')
    );
  };

  const isPaired = saved.enabled || Boolean(saved.token);
  const dirty = (url.trim() || AGENT_DEFAULT_URL) !== saved.url || token.trim() !== saved.token;
  const isConnectedClean = saved.enabled && status?.state === 'connected' && !dirty;

  return (
    <Section
      title="SmartReq agent"
      description={
        <>
          A small helper on your computer that sends requests for the app. No CORS limits, any header (Cookie, Host, Origin, User-Agent), readable
          Set-Cookie, real DNS, connect and TLS timings, and self-signed certificates if you start it with <code className="font-mono">--insecure</code>.
        </>
      }
      aside={<StatusBadge enabled={saved.enabled} status={status} checking={checking} />}
    >
      <div className="flex flex-col gap-4">
        <div className="flex flex-col gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-xs leading-relaxed text-muted-foreground">
          <p>
            Start the agent in a terminal, then paste the pairing token below and click <span className="font-medium text-foreground">Connect</span>.
            It listens on 127.0.0.1 only and accepts calls only from allowed origins with that token.
          </p>
          <CommandBox
            command={setupCommand}
            onCopy={() => copyCommand(setupCommand, 'setup')}
            copied={copiedKey === 'setup'}
            label="Copy agent command"
            testId="agent-setup-command"
          />
        </div>

        {isPaired && (
          <div className="flex items-center justify-between gap-3 rounded-lg border border-border bg-muted/20 px-3 py-2">
            <div className="min-w-0">
              <label htmlFor={`${id}-enabled`} className="block text-body font-medium text-foreground">
                Send through the SmartReq agent
              </label>
              <p className="text-xs text-muted-foreground">Pause routing without clearing your saved pairing token.</p>
            </div>
            <Switch id={`${id}-enabled`} checked={saved.enabled} disabled={checking} onCheckedChange={handleToggleRouting} />
          </div>
        )}

        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void handleConnect();
          }}
        >
          <Field className="gap-1">
            <FieldLabel htmlFor={`${id}-url`} className="text-xs">
              Agent URL
            </FieldLabel>
            <Input
              id={`${id}-url`}
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder={AGENT_DEFAULT_URL}
              spellCheck={false}
              autoComplete="off"
              className="font-mono"
            />
          </Field>
          <Field className="gap-1">
            <FieldLabel htmlFor={`${id}-token`} className="text-xs">
              Pairing token
            </FieldLabel>
            <InputGroup className="h-8 shadow-none touch:h-10">
              <InputGroupInput
                id={`${id}-token`}
                type={showToken ? 'text' : 'password'}
                value={token}
                onChange={(e) => setToken(e.target.value)}
                placeholder="From the agent's output"
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-body md:text-body"
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton size="icon-xs" aria-label={showToken ? 'Hide token' : 'Show token'} aria-pressed={showToken} onClick={() => setShowToken((s) => !s)}>
                  {showToken ? <EyeOff /> : <Eye />}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
            <FieldDescription className="text-xs">Stored only in this browser, like the Gemini key. A restarted agent prints a new token.</FieldDescription>
          </Field>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" disabled={checking}>
              {checking && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              {isConnectedClean ? 'Reconnect' : 'Connect'}
            </Button>
            {isPaired && (
              <Button type="button" variant="secondary" onClick={handleDisconnect} disabled={checking}>
                Disconnect
              </Button>
            )}
          </div>
        </form>

        {status?.state === 'origin_blocked' && (
          <div
            role="status"
            data-testid="agent-origin-blocked"
            className="flex flex-col gap-2 rounded-lg border border-warning/40 bg-warning-bg px-3 py-2.5 text-xs leading-relaxed text-warning-text"
          >
            <p className="font-medium">
              The running agent blocked <code className="rounded bg-background/60 px-1 font-mono text-foreground">{origin}</code>. Restart it with this command, then paste the new token and click Connect:
            </p>
            <CommandBox
              command={restartCommand}
              onCopy={() => copyCommand(restartCommand, 'restart')}
              copied={copiedKey === 'restart'}
              label="Copy restart command"
              testId="agent-restart-command"
            />
          </div>
        )}

        {status && status.state !== 'origin_blocked' && (
          <p role="status" className={`text-xs ${status.state === 'connected' ? 'text-success' : 'text-destructive-text'}`}>
            {status.state === 'connected'
              ? `Connected to agent ${status.info.version}.${status.info.insecure ? ' TLS verification is off on this agent.' : ''}`
              : status.state === 'unauthorized'
                ? 'The agent is running, but the token is wrong. Copy it again from the agent output.'
                : status.message}
          </p>
        )}

        <p className="text-xs leading-relaxed text-muted-foreground">
          If the agent can't be reached, requests go directly from the browser and you'll see a notice. WebSocket and SSE connections always go directly for now.
        </p>
      </div>
    </Section>
  );
};
