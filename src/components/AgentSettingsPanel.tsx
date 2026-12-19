import React, { useEffect, useId, useState } from 'react';
import { Check, Copy, Eye, EyeOff, Loader2 } from 'lucide-react';
import { Field, FieldDescription, FieldLabel } from './shadcn/field';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from './shadcn/input-group';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';
import { Input } from './ui/Input';
import { Switch } from './ui/Switch';
import { useToast } from '../context/ToastContext';
import { useAgentSettings } from '../hooks/useAgentSettings';
import { getCurrentOrigin, pingAgent, setAgentSettings, type AgentSettings, type AgentStatus } from '../agent/client';
import { AGENT_DEFAULT_URL, agentCommandForOrigin } from '../agent/protocol';

type SectionComponent = React.FC<{ title: string; description?: React.ReactNode; children: React.ReactNode; aside?: React.ReactNode }>;

/** Decide what settings patch `save()` should persist so saving a non-empty token auto-enables routing. */
export const resolveAgentSave = (
  saved: Pick<AgentSettings, 'enabled'>,
  draft: { url: string; token: string },
  forceEnable = false
): { patch: Partial<AgentSettings>; autoEnabled: boolean } => {
  const hasToken = draft.token.trim().length > 0;
  const shouldEnable = forceEnable || (!saved.enabled && hasToken);
  return {
    patch: { url: draft.url, token: draft.token, ...(shouldEnable ? { enabled: true } : {}) },
    autoEnabled: shouldEnable && !saved.enabled,
  };
};

const StatusBadge: React.FC<{ enabled: boolean; status: AgentStatus | null; checking: boolean }> = ({ enabled, status, checking }) => {
  if (checking) return <Badge tone="neutral">Checking</Badge>;
  if (!enabled) return <Badge tone="neutral">Off</Badge>;
  if (!status) return <Badge tone="info" dot>On</Badge>;
  if (status.state === 'connected') return <Badge tone="success" dot>Connected</Badge>;
  if (status.state === 'unauthorized') return <Badge tone="error" dot>Wrong token</Badge>;
  return <Badge tone="warning" dot>Not reachable</Badge>;
};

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
  const [copied, setCopied] = useState(false);
  const agentCommand = agentCommandForOrigin(getCurrentOrigin());

  useEffect(() => {
    if (!active) return;
    setUrl(saved.url);
    setToken(saved.token);
    setShowToken(false);
    setStatus(null);
    setCopied(false);
    // Show where things stand when the section opens.
    if (saved.enabled && saved.token) void test(saved.url, saved.token);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active]);

  const dirty = url.trim() !== saved.url || token.trim() !== saved.token;

  async function test(u = url, t = token) {
    setChecking(true);
    try {
      setStatus(await pingAgent(u.trim() || AGENT_DEFAULT_URL, t.trim()));
    } finally {
      setChecking(false);
    }
  }

  const save = (forceEnable = false) => {
    const { patch, autoEnabled } = resolveAgentSave(saved, { url, token }, forceEnable);
    setAgentSettings(patch);
    addToast(autoEnabled ? 'Agent settings saved and enabled' : 'Agent settings saved', 'success');
    if (token.trim()) void test(url, token);
    else setStatus(null);
  };

  const toggle = (enabled: boolean) => {
    setAgentSettings({ enabled, ...(dirty ? { url, token } : {}) });
    setStatus(null);
    if (enabled && (token.trim() || saved.token)) void test();
  };

  const copyCommand = () => {
    navigator.clipboard.writeText(agentCommand).then(
      () => {
        setCopied(true);
        addToast('Agent command copied', 'success');
        window.setTimeout(() => setCopied(false), 1800);
      },
      () => addToast('Could not copy to the clipboard.', 'error')
    );
  };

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
            Start it in a terminal. It listens on 127.0.0.1 only and prints a pairing token. Paste the token below. Only this app's origin and that token are accepted.
          </p>
          <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-background/80 px-2.5 py-1.5">
            <code className="min-w-0 break-all font-mono text-xs text-foreground select-all" data-testid="agent-command">
              {agentCommand}
            </code>
            <Button
              type="button"
              size="xs"
              variant="secondary"
              className="shrink-0"
              onClick={copyCommand}
              aria-label="Copy agent command"
            >
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>

        <div className="flex items-center justify-between gap-3">
          <label htmlFor={`${id}-enabled`} className="text-body text-foreground">
            Send through the SmartReq agent
          </label>
          <Switch id={`${id}-enabled`} checked={saved.enabled} onCheckedChange={toggle} />
        </div>

        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <Field className="gap-1">
            <FieldLabel htmlFor={`${id}-url`} className="text-xs">
              Agent URL
            </FieldLabel>
            <Input id={`${id}-url`} value={url} onChange={(e) => setUrl(e.target.value)} placeholder={AGENT_DEFAULT_URL} spellCheck={false} autoComplete="off" className="font-mono" />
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
            <Button type="submit" disabled={!dirty}>
              Save
            </Button>
            <Button type="button" variant="secondary" onClick={() => void test()} disabled={checking}>
              {checking && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
              Test connection
            </Button>
          </div>
        </form>

        {status &&
          (status.state === 'connected' && !saved.enabled ? (
            <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-foreground">
              <span>
                Agent {status.info.version} is reachable, but routing is still off.{status.info.insecure ? ' TLS verification is off on this agent.' : ''}
              </span>
              <Button type="button" size="xs" variant="primary" onClick={() => save(true)}>
                Save and enable
              </Button>
            </div>
          ) : (
            <p role="status" className={`text-xs ${status.state === 'connected' ? 'text-success' : 'text-destructive-text'}`}>
              {status.state === 'connected'
                ? `Connected to agent ${status.info.version}.${status.info.insecure ? ' TLS verification is off on this agent.' : ''}`
                : status.state === 'unauthorized'
                  ? 'The agent is running, but the token is wrong. Copy it again from the agent output.'
                  : status.message}
            </p>
          ))}

        <p className="text-xs leading-relaxed text-muted-foreground">
          If the agent can't be reached, requests go directly from the browser and you'll see a notice. WebSocket and SSE connections always go directly for now.
        </p>
      </div>
    </Section>
  );
};
