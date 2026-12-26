import { AUTO_MODEL, type AiProvider } from './config';
import { AiError, readError } from './errors';

/** A model the user can pick. Prices are USD per million tokens (null when unknown). */
export interface AiModel {
  id: string;
  label: string;
  description?: string;
  contextLength?: number;
  free: boolean;
  inputPrice: number | null;
  outputPrice: number | null;
  /** OpenRouter: the model accepts response_format (JSON mode). */
  jsonMode?: boolean;
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';
const CACHE_TTL = 6 * 60 * 60 * 1000;
const cacheKey = (p: AiProvider) => `smartreq_ai_models_${p}`;

interface CacheEntry {
  at: number;
  models: AiModel[];
}

const readCache = (p: AiProvider): CacheEntry | null => {
  try {
    const raw = window.localStorage.getItem(cacheKey(p));
    if (!raw) return null;
    const entry = JSON.parse(raw) as CacheEntry;
    return Array.isArray(entry?.models) ? entry : null;
  } catch {
    return null;
  }
};

const writeCache = (p: AiProvider, models: AiModel[]) => {
  try {
    window.localStorage.setItem(cacheKey(p), JSON.stringify({ at: Date.now(), models } satisfies CacheEntry));
  } catch {
    // Quota: we just refetch next time.
  }
};

export const clearModelCache = (p: AiProvider) => {
  try {
    window.localStorage.removeItem(cacheKey(p));
  } catch {
    /* ignore */
  }
};

/** Models that only make images, audio, video or embeddings are useless for a text prompt. */
const GEMINI_NON_TEXT = /embedding|aqa|imagen|image|tts|audio|native-audio|live|veo|robotics|computer-use|learnlm|lyria/i;

interface GeminiApiModel {
  name: string;
  displayName?: string;
  description?: string;
  inputTokenLimit?: number;
  supportedGenerationMethods?: string[];
}

export function parseGeminiModels(list: GeminiApiModel[]): AiModel[] {
  return list
    .filter((m) => m.supportedGenerationMethods?.includes('generateContent') && !GEMINI_NON_TEXT.test(m.name))
    .map((m) => ({
      id: m.name.replace(/^models\//, ''),
      label: m.displayName || m.name.replace(/^models\//, ''),
      description: m.description,
      contextLength: m.inputTokenLimit,
      // Google doesn't publish prices in the API. Every text model has a free tier with rate limits.
      free: false,
      inputPrice: null,
      outputPrice: null,
    }))
    .sort((a, b) => rankGemini(b.id) - rankGemini(a.id) || a.id.localeCompare(b.id));
}

interface OpenRouterApiModel {
  id: string;
  name?: string;
  description?: string;
  context_length?: number;
  pricing?: { prompt?: string; completion?: string };
  architecture?: { input_modalities?: string[]; output_modalities?: string[] };
  supported_parameters?: string[];
}

const perMillion = (v: string | undefined): number | null => {
  const n = v === undefined ? NaN : Number(v);
  return Number.isFinite(n) && n >= 0 ? Math.round(n * 1e6 * 1000) / 1000 : null;
};

export function parseOpenRouterModels(list: OpenRouterApiModel[]): AiModel[] {
  return list
    .filter((m) => {
      const out = m.architecture?.output_modalities;
      const inp = m.architecture?.input_modalities;
      return (!out || out.includes('text')) && (!inp || inp.includes('text'));
    })
    .map((m) => {
      const inputPrice = perMillion(m.pricing?.prompt);
      const outputPrice = perMillion(m.pricing?.completion);
      return {
        id: m.id,
        label: m.name || m.id,
        description: m.description,
        contextLength: m.context_length,
        free: m.id.endsWith(':free') || (inputPrice === 0 && outputPrice === 0),
        inputPrice,
        outputPrice,
        jsonMode: m.supported_parameters?.includes('response_format'),
      };
    })
    .sort((a, b) => a.label.localeCompare(b.label));
}

async function fetchJson(url: string, init: RequestInit, provider: AiProvider): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch (e) {
    throw new AiError('network', provider, e instanceof Error ? e.message : 'Network error');
  }
  if (!res.ok) throw await readError(res, provider);
  return res.json();
}

async function fetchGemini(apiKey: string, signal?: AbortSignal): Promise<AiModel[]> {
  const all: GeminiApiModel[] = [];
  let pageToken = '';
  // Normally one page; follow nextPageToken just in case.
  for (let i = 0; i < 5; i++) {
    const url = `${GEMINI_BASE}/models?pageSize=1000${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`;
    const data = await fetchJson(url, { headers: { 'x-goog-api-key': apiKey }, signal }, 'gemini');
    all.push(...(data.models ?? []));
    pageToken = data.nextPageToken ?? '';
    if (!pageToken) break;
  }
  return parseGeminiModels(all);
}

async function fetchOpenRouter(signal?: AbortSignal): Promise<AiModel[]> {
  // The model list is public; no key needed.
  const data = await fetchJson(`${OPENROUTER_BASE}/models`, { signal }, 'openrouter');
  return parseOpenRouterModels(data.data ?? []);
}

/**
 * The provider's current model list, from a 6 hour cache unless `force`.
 * Gemini needs the key (the list depends on what the key can use); OpenRouter doesn't.
 */
export async function listModels(provider: AiProvider, apiKey: string, opts: { force?: boolean; signal?: AbortSignal } = {}): Promise<AiModel[]> {
  if (!opts.force) {
    const cached = readCache(provider);
    if (cached && Date.now() - cached.at < CACHE_TTL && cached.models.length) return cached.models;
  }
  if (provider === 'gemini' && !apiKey) throw new AiError('auth', provider, 'Add a Gemini API key first.');
  const models = provider === 'gemini' ? await fetchGemini(apiKey, opts.signal) : await fetchOpenRouter(opts.signal);
  if (models.length) writeCache(provider, models);
  return models;
}

export const cachedModels = (p: AiProvider): AiModel[] => readCache(p)?.models ?? [];

/**
 * Rank a Gemini model id for "auto": stable Flash first, newest version first.
 * Previews, experiments and dated snapshots rank below stable models; Lite and Pro below Flash
 * (Flash is the fast, cheap, generous-free-tier default; Pro is slower and has tight free limits).
 */
export function rankGemini(id: string): number {
  const m = /^gemini-(\d+(?:\.\d+)?)-(flash|pro)(-lite)?(.*)$/.exec(id);
  if (!m) return id.startsWith('gemini') ? 1 : 0;
  const version = parseFloat(m[1]);
  const tier = m[2] === 'flash' ? (m[3] ? 2 : 3) : 1;
  const stable = m[4] === '' || m[4] === '-latest' ? 1 : 0;
  return stable * 10000 + version * 100 + tier * 10;
}

/** The model "auto" resolves to, from a model list. */
export const pickAutoModel = (models: AiModel[]): string | null => {
  const best = models.filter((m) => m.id.startsWith('gemini')).sort((a, b) => rankGemini(b.id) - rankGemini(a.id))[0];
  return best?.id ?? models[0]?.id ?? null;
};

/** Turn a stored model value into a concrete model id (resolving Gemini's "auto"). */
export async function resolveModel(provider: AiProvider, apiKey: string, model: string, opts: { force?: boolean; signal?: AbortSignal } = {}): Promise<string> {
  if (provider !== 'gemini' || model !== AUTO_MODEL) return model;
  const picked = pickAutoModel(await listModels(provider, apiKey, opts));
  if (!picked) throw new AiError('model', provider, 'Google returned no text models for this key.');
  return picked;
}

export const formatPrice = (m: AiModel): string => {
  if (m.free) return 'Free';
  if (m.inputPrice === null || m.outputPrice === null) return '';
  const f = (n: number) => (n < 0.01 ? n.toFixed(3) : n < 10 ? n.toFixed(2) : n.toFixed(0));
  return `$${f(m.inputPrice)} / $${f(m.outputPrice)}`;
};

export const formatContext = (n?: number): string => {
  if (!n) return '';
  if (n >= 1_000_000) return `${Math.round(n / 100_000) / 10}M ctx`;
  return `${Math.round(n / 1000)}K ctx`;
};
