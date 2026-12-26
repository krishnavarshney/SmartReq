import { useEffect, useState } from 'react';
import { AI_CONFIG_CHANGE_EVENT, aiSetupIssue, getAiConfig, type AiConfig } from './config';

/** The saved AI settings, kept in sync across components and tabs. `ready` is false until a key and model are set. */
export const useAiConfig = (): AiConfig & { ready: boolean; issue: string | null } => {
  const [config, setConfig] = useState(getAiConfig);

  useEffect(() => {
    const onChange = () => setConfig(getAiConfig());
    window.addEventListener(AI_CONFIG_CHANGE_EVENT, onChange);
    window.addEventListener('storage', onChange);
    return () => {
      window.removeEventListener(AI_CONFIG_CHANGE_EVENT, onChange);
      window.removeEventListener('storage', onChange);
    };
  }, []);

  const issue = aiSetupIssue(config);
  return { ...config, ready: !issue, issue };
};
