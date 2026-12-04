import { useEffect, useState } from 'react';
import { AGENT_CHANGE_EVENT, getAgentSettings, type AgentSettings } from '../agent/client';

export const useAgentSettings = (): AgentSettings => {
  const [settings, setSettings] = useState(getAgentSettings);

  useEffect(() => {
    const onChange = () => setSettings(getAgentSettings());
    window.addEventListener(AGENT_CHANGE_EVENT, onChange);
    window.addEventListener('storage', onChange);
    return () => {
      window.removeEventListener(AGENT_CHANGE_EVENT, onChange);
      window.removeEventListener('storage', onChange);
    };
  }, []);

  return settings;
};
