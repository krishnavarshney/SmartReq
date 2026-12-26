import { aiSetupIssue, AUTO_MODEL, getAiConfig, type AiConfig, type AiProvider } from './config';
import { AiError, fromStatus, isAbort, readError } from './errors';
import { cachedModels, clearModelCache, resolveModel } from './models';

export interface GenerateOptions {
  prompt: string;
  system?: string;
  /** Ask for a JSON answer. The text is still returned; parse it with parseJsonLoose. */
  json?: boolean;
  signal?: AbortSignal;
  /** Override the saved settings (Settings › AI uses this to test a draft). */
  config?: AiConfig;
}

export interface GenerateResult {
  text: string;
  model: string;
  provider: AiProvider;
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

async function post(url: string, headers: Record<string, string>, body: unknown, provider: AiProvider, signal?: AbortSignal): Promise<any> {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  } catch (e) {
    if (isAbort(e)) throw e;
    throw new AiError('network', provider, e instanceof Error ? e.message : 'Network error');
  }
  if (!res.ok) throw await readError(res, provider);
  return res.json();
}

async function callGemini(apiKey: string, model: string, o: GenerateOptions): Promise<string> {
  const data = await post(
    `${GEMINI_BASE}/models/${encodeURIComponent(model)}:generateContent`,
    { 'x-goog-api-key': apiKey },
    {
      ...(o.system ? { systemInstruction: { parts: [{ text: o.system }] } } : {}),
      contents: [{ role: 'user', parts: [{ text: o.prompt }] }],
      ...(o.json ? { generationConfig: { responseMimeType: 'application/json' } } : {}),
    },
    'gemini',
    o.signal
  );
  const block = data?.promptFeedback?.blockReason;
  if (block) throw new AiError('blocked', 'gemini', String(block));
  const cand = data?.candidates?.[0];
  // Thinking models can return thought parts; only the answer parts are wanted.
  const text = (cand?.content?.parts ?? [])
    .filter((p: { thought?: boolean; text?: string }) => !p.thought && typeof p.text === 'string')
    .map((p: { text: string }) => p.text)
    .join('');
  if (!text && cand?.finishReason === 'MAX_TOKENS') throw thinkingExhausted('gemini', model);
  if (!text && cand?.finishReason && cand.finishReason !== 'STOP') throw new AiError('blocked', 'gemini', String(cand.finishReason));
  return text;
}

async function callOpenRouter(apiKey: string, model: string, o: GenerateOptions): Promise<string> {
  const jsonMode = o.json && cachedModels('openrouter').find((m) => m.id === model)?.jsonMode;
  const data = await post(
    `${OPENROUTER_BASE}/chat/completions`,
    {
      Authorization: `Bearer ${apiKey}`,
      // Optional attribution headers OpenRouter uses for its app rankings.
      'HTTP-Referer': typeof location !== 'undefined' ? location.origin : 'https://smart-req.vercel.app',
      'X-Title': 'SmartReq',
    },
    {
      model,
      messages: [...(o.system ? [{ role: 'system', content: o.system }] : []), { role: 'user', content: o.prompt }],
      ...(jsonMode ? { response_format: { type: 'json_object' } } : {}),
      // Reasoning models still think, but the reasoning isn't sent back: only the answer is wanted.
      reasoning: { exclude: true },
    },
    'openrouter',
    o.signal
  );
  // OpenRouter can answer 200 with an error object when the upstream provider fails.
  if (data?.error) throw fromStatus('openrouter', Number(data.error.code) || 500, String(data.error.message ?? 'Upstream error'));
  const choice = data?.choices?.[0];
  const content = choice?.message?.content;
  const text = Array.isArray(content) ? content.map((c: { text?: string }) => c.text ?? '').join('') : typeof content === 'string' ? content : '';
  if (!stripThinking(text) && choice?.finish_reason === 'length') throw thinkingExhausted('openrouter', model);
  return text;
}

const thinkingExhausted = (provider: AiProvider, model: string) =>
  new AiError('other', provider, `${model} used its whole output budget (likely on thinking) before answering. Try again or pick a non-reasoning model in Settings › AI.`);

/**
 * Remove reasoning a model wrote into its answer. Some open models (DeepSeek R1 style, Qwen,
 * some OpenRouter providers) inline it as <think>…</think> instead of a separate field.
 * An unclosed block (cut off mid-thought) is dropped to the end.
 */
export const stripThinking = (text: string): string =>
  text
    .replace(/<(think|thinking|reasoning)>[\s\S]*?<\/\1>/gi, '')
    .replace(/^\s*<(think|thinking|reasoning)>[\s\S]*$/i, '')
    // A bare closing tag means the opening one was swallowed upstream: keep what follows it.
    .replace(/^[\s\S]*?<\/(think|thinking|reasoning)>/i, '')
    .trim();

/**
 * Send one prompt to the configured provider and model and return the answer text.
 * Gemini "auto" resolves to the newest stable Flash model from Google's live list; if Google
 * retires that model, the list is refreshed and the call retried once on the new pick.
 */
export async function generate(o: GenerateOptions): Promise<GenerateResult> {
  const config = o.config ?? getAiConfig();
  const issue = aiSetupIssue(config);
  if (issue) throw new AiError('setup', config.provider, issue);
  const { provider, apiKey } = config;
  const call = provider === 'gemini' ? callGemini : callOpenRouter;

  let model = await resolveModel(provider, apiKey, config.model, { signal: o.signal });
  let text: string;
  try {
    text = await call(apiKey, model, o);
  } catch (e) {
    if (!(e instanceof AiError && e.kind === 'model' && config.model === AUTO_MODEL)) {
      if (e instanceof AiError && e.kind === 'model') throw new AiError('model', provider, `The model "${model}" is not available (${e.detail}).`, e.status);
      throw e;
    }
    clearModelCache(provider);
    const fresh = await resolveModel(provider, apiKey, AUTO_MODEL, { force: true, signal: o.signal });
    if (fresh === model) throw e;
    model = fresh;
    text = await call(apiKey, model, o);
  }
  text = stripThinking(text);
  if (!text) throw new AiError('empty', provider, 'Empty answer');
  return { text, model, provider };
}

/** Strip a surrounding markdown code fence, if the model added one anyway. */
export const stripFences = (text: string): string => {
  const t = text.trim();
  const m = /^```[\w-]*\s*\n?([\s\S]*?)\n?```\s*$/.exec(t);
  if (m) return m[1].trim();
  // A fenced block somewhere inside chatter: take the first one.
  const inner = /```[\w-]*\s*\n([\s\S]*?)\n```/.exec(t);
  return inner ? inner[1].trim() : t;
};

/** Parse JSON from a model answer, tolerating fences and text around it. */
export const parseJsonLoose = (text: string): unknown => {
  const t = stripFences(text);
  try {
    return JSON.parse(t);
  } catch {
    const start = t.search(/[[{]/);
    const end = Math.max(t.lastIndexOf(']'), t.lastIndexOf('}'));
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(t.slice(start, end + 1));
      } catch {
        /* fall through */
      }
    }
    return undefined;
  }
};
