/**
 * AI settings: which provider, its key and the chosen model. Everything lives in this
 * browser's localStorage only; nothing is baked into the bundle.
 */

export type AiProvider = 'gemini' | 'openrouter';

/** Model value meaning "pick the newest suitable model for me" (Gemini only). */
export const AUTO_MODEL = 'auto';

export const AI_CONFIG_CHANGE_EVENT = 'smartreq:ai-config-change';

export const PROVIDERS: Record<AiProvider, { label: string; keyPlaceholder: string; keyUrl: string; keyHost: string }> = {
  gemini: { label: 'Google Gemini', keyPlaceholder: 'AIza…', keyUrl: 'https://aistudio.google.com/app/apikey', keyHost: 'Google' },
  openrouter: { label: 'OpenRouter', keyPlaceholder: 'sk-or-…', keyUrl: 'https://openrouter.ai/settings/keys', keyHost: 'OpenRouter' },
};

const K = {
  provider: 'smartreq_ai_provider',
  // The Gemini key keeps its original storage name so existing users keep working.
  key: { gemini: 'smartreq_gemini_api_key', openrouter: 'smartreq_openrouter_api_key' },
  model: { gemini: 'smartreq_ai_model_gemini', openrouter: 'smartreq_ai_model_openrouter' },
} as const;

const read = (k: string): string => {
  try {
    return window.localStorage.getItem(k) ?? '';
  } catch {
    return '';
  }
};

const write = (k: string, v: string): void => {
  try {
    if (v) window.localStorage.setItem(k, v);
    else window.localStorage.removeItem(k);
  } catch {
    // Storage blocked (private mode, quota): the value simply stays unset.
  }
};

const notify = () => window.dispatchEvent(new Event(AI_CONFIG_CHANGE_EVENT));

export const getProvider = (): AiProvider => (read(K.provider) === 'openrouter' ? 'openrouter' : 'gemini');
export const getProviderKey = (p: AiProvider): string => read(K.key[p]);
/** The stored model id. Gemini defaults to AUTO; OpenRouter has no default (the user picks). */
export const getProviderModel = (p: AiProvider): string => read(K.model[p]) || (p === 'gemini' ? AUTO_MODEL : '');

export const setProvider = (p: AiProvider): void => {
  write(K.provider, p);
  notify();
};
export const setProviderKey = (p: AiProvider, key: string): void => {
  write(K.key[p], key.trim());
  notify();
};
export const setProviderModel = (p: AiProvider, model: string): void => {
  write(K.model[p], model === AUTO_MODEL && p === 'gemini' ? '' : model.trim());
  notify();
};

export interface AiConfig {
  provider: AiProvider;
  apiKey: string;
  model: string;
}

export const getAiConfig = (): AiConfig => {
  const provider = getProvider();
  return { provider, apiKey: getProviderKey(provider), model: getProviderModel(provider) };
};

/** What is still missing before AI features can run, or null when ready. */
export const aiSetupIssue = (c: AiConfig = getAiConfig()): string | null => {
  if (!c.apiKey) return `Add ${c.provider === 'gemini' ? 'a Gemini' : 'an OpenRouter'} API key in Settings › AI.`;
  if (!c.model) return 'Choose a model in Settings › AI.';
  return null;
};

export const providerLabel = (p: AiProvider = getProvider()): string => PROVIDERS[p].label;
