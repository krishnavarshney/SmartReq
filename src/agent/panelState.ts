import type { StatusTone } from '../utils/http-ui';
import type { AgentSettings, AgentStatus } from './client';
import { AGENT_DEFAULT_URL } from './protocol';

export interface AgentBadgeState {
  label: 'Checking' | 'Off' | 'On' | 'Connected' | 'Origin blocked' | 'Wrong token' | 'Not reachable';
  tone: StatusTone;
  dot: boolean;
}

/** Map the agent's enabled flag, last ping status, and in-flight state to a StatusBadge descriptor. */
export const resolveAgentBadge = (enabled: boolean, status: AgentStatus | null, checking: boolean): AgentBadgeState => {
  if (checking) return { label: 'Checking', tone: 'neutral', dot: false };
  if (status) {
    switch (status.state) {
      case 'connected':
        return enabled ? { label: 'Connected', tone: 'success', dot: true } : { label: 'Off', tone: 'neutral', dot: false };
      case 'origin_blocked':
        return { label: 'Origin blocked', tone: 'warning', dot: true };
      case 'unauthorized':
        return { label: 'Wrong token', tone: 'error', dot: true };
      case 'unreachable':
        return { label: 'Not reachable', tone: 'warning', dot: true };
    }
  }
  if (!enabled) return { label: 'Off', tone: 'neutral', dot: false };
  return { label: 'On', tone: 'info', dot: true };
};

export interface ConnectAgentDeps {
  ping: (url: string, token: string) => Promise<AgentStatus>;
  save: (patch: Partial<AgentSettings>) => void;
}

export interface ConnectAgentResult {
  status: AgentStatus;
  url: string;
  token: string;
  connected: boolean;
}

/**
 * Atomic Connect transition: verify the agent via `ping`, persist `url`, `token`,
 * and `enabled: true` only when the ping succeeds, and leave `enabled` unchanged on failure.
 */
export const connectAgent = async (input: { url: string; token: string }, deps: ConnectAgentDeps): Promise<ConnectAgentResult> => {
  const url = input.url.trim() || AGENT_DEFAULT_URL;
  const token = input.token.trim();
  const status = await deps.ping(url, token);
  if (status.state === 'connected') {
    deps.save({ url, token, enabled: true });
    return { status, url, token, connected: true };
  }
  return { status, url, token, connected: false };
};
