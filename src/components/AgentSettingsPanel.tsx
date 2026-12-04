import React, { useEffect, useId, useState } from 'react';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { Field, FieldDescription, FieldLabel } from './shadcn/field';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from './shadcn/input-group';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';
import { Input } from './ui/Input';
import { Switch } from './ui/Switch';
import { useToast } from '../context/ToastContext';
import { useAgentSettings } from '../hooks/useAgentSettings';
import { pingAgent, setAgentSettings, type AgentStatus } from '../agent/client';
import { AGENT_COMMAND, AGENT_DEFAULT_URL } from '../agent/protocol';

type SectionComponent = React.FC<{ title: string; description?: React.ReactNode; children: React.ReactNode; aside?: React.ReactNode }>;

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

  useEffect(() => {
    if (!active) return;
    setUrl(saved.url);
    setToken(saved.token);
    setShowToken(false);
    setStatus(null);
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

  const save = () => {
    setAgentSettings({ url, token });
    addToast('Agent settings saved', 'success');
    void test();
  };

  const toggle = (enabled: boolean) => {
    setAgentSettings({ enabled, ...(dirty ? { url, token } : {}) });
    setStatus(null);
    if (enabled && (token.trim() || saved.token)) void test();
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
        <div className="rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs leading-relaxed text-muted-foreground">
          Start it in a terminal: <code className="rounded bg-muted px-1 font-mono text-foreground">{AGENT_COMMAND}</code>. It listens on 127.0.0.1 only and
          prints a pairing token. Paste the token below. Only this app's origin and that token are accepted.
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

        {status && (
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
