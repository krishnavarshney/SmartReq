import { aiSetupIssue, AUTO_MODEL, getAiConfig, type AiConfig, type AiProvider } from './config';
import { AiError, fromStatus, isAbort, readError } from './errors';
import { createSseParser } from '../utils/sse';
import { cachedModels, clearModelCache, resolveModel } from './models';

export interface GenerateOptions {
  prompt: string;
  system?: string;
  /** Ask for a JSON answer. The text is still returned; parse it with parseJsonLoose. */
  json?: boolean;
  signal?: AbortSignal;
  /**
   * Stream the answer. Called with the whole answer so far (not just the new piece), with any
   * thinking already removed. Not called while the model is still thinking.
   */
  onText?: (text: string) => void;
  /** Override the saved settings (Settings › AI uses this to test a draft). */
  config?: AiConfig;
}

export interface GenerateResult {
  text: string;
  model: string;
  provider: AiProvider;
  /** The answer stopped early: output limit, safety filter or a dropped connection. */
  truncated?: boolean;
}

interface Answer {
  text: string;
  truncated: boolean;
}

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';
const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';

const networkError = (e: unknown, provider: AiProvider) => (isAbort(e) ? e : new AiError('network', provider, e instanceof Error ? e.message : 'Network error'));

async function post(url: string, headers: Record<string, string>, body: unknown, provider: AiProvider, signal?: AbortSignal): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body), signal });
  } catch (e) {
    throw networkError(e, provider);
  }
  if (!res.ok) throw await readError(res, provider);
  return res;
}

/**
 * Hand each JSON message of the answer to `onMessage`: one for a plain answer, many for a stream.
 * `flush` runs once per network read, so a burst of tiny pieces is one screen update, not fifty.
 */
async function readMessages(res: Response, provider: AiProvider, onMessage: (data: any) => void, flush: () => void): Promise<void> {
  if (!res.body || !/text\/event-stream/i.test(res.headers.get('content-type') ?? '')) {
    // Not every upstream can stream; those answer with ordinary JSON.
    let data: unknown;
    try {
      data = await res.json();
    } catch (e) {
      throw isAbort(e) ? e : new AiError('other', provider, 'The answer could not be read. Try again.');
    }
    onMessage(data);
    flush();
    return;
  }
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  const sse = createSseParser();
  const handle = (text: string) => {
    for (const { data } of sse.push(text)) {
      if (data.trim() === '[DONE]') continue;
      let message: unknown;
      try {
        message = JSON.parse(data);
      } catch {
        continue;
      }
      onMessage(message);
    }
  };
  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (e) {
        throw networkError(e, provider);
      }
      if (chunk.done) break;
      handle(decoder.decode(chunk.value, { stream: true }));
      flush();
    }
    // The last event counts even when the server leaves out the closing blank line.
    handle(`${decoder.decode()}\n\n`);
    flush();
  } finally {
    // Also stops the provider from generating (and billing) when an error ends the read early.
    reader.cancel().catch(() => {});
  }
}

/** Reports the visible answer as it grows, skipping reads that added nothing to it. */
const reporter = (o: GenerateOptions) => {
  let last = '';
  return (raw: string) => {
    if (!o.onText) return;
    const visible = visibleAnswer(raw);
    if (!visible || visible === last) return;
    last = visible;
    o.onText(visible);
  };
};

async function callGemini(apiKey: string, model: string, o: GenerateOptions): Promise<Answer> {
  const res = await post(
    `${GEMINI_BASE}/models/${encodeURIComponent(model)}:${o.onText ? 'streamGenerateContent?alt=sse' : 'generateContent'}`,
    { 'x-goog-api-key': apiKey },
    {
      ...(o.system ? { systemInstruction: { parts: [{ text: o.system }] } } : {}),
      contents: [{ role: 'user', parts: [{ text: o.prompt }] }],
      ...(o.json ? { generationConfig: { responseMimeType: 'application/json' } } : {}),
    },
    'gemini',
    o.signal
  );
  let text = '';
  let finish = '';
  const report = reporter(o);
  await readMessages(
    res,
    'gemini',
    (data) => {
      if (data?.error) throw fromStatus('gemini', Number(data.error.code) || 500, String(data.error.message ?? 'Unknown error'), data.error.status);
      const block = data?.promptFeedback?.blockReason;
      if (block) throw new AiError('blocked', 'gemini', String(block));
      const cand = data?.candidates?.[0];
      // Thinking models can return thought parts; only the answer parts are wanted.
      for (const p of (cand?.content?.parts ?? []) as { thought?: boolean; text?: string }[]) if (!p.thought && typeof p.text === 'string') text += p.text;
      if (cand?.finishReason) finish = String(cand.finishReason);
    },
    () => report(text)
  );
  if (!text && finish === 'MAX_TOKENS') throw thinkingExhausted('gemini', model);
  if (!text && finish && finish !== 'STOP') throw new AiError('blocked', 'gemini', finish);
  return { text, truncated: finish !== 'STOP' };
}

async function callOpenRouter(apiKey: string, model: string, o: GenerateOptions): Promise<Answer> {
  const jsonMode = o.json && cachedModels('openrouter').find((m) => m.id === model)?.jsonMode;
  const res = await post(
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
      ...(o.onText ? { stream: true } : {}),
    },
    'openrouter',
    o.signal
  );
  let text = '';
  let finish = '';
  const report = reporter(o);
  await readMessages(
    res,
    'openrouter',
    (data) => {
      // Errors can arrive with a 200, or in the middle of a stream, when the upstream provider fails.
      const choice = data?.choices?.[0];
      const error = data?.error ?? choice?.error;
      if (error) throw fromStatus('openrouter', Number(error.code) || 500, String(error.message ?? 'Upstream error'));
      const content = choice?.delta?.content ?? choice?.message?.content;
      if (Array.isArray(content)) text += content.map((c: { text?: string }) => c.text ?? '').join('');
      else if (typeof content === 'string') text += content;
      if (choice?.finish_reason) finish = String(choice.finish_reason);
    },
    () => report(text)
  );
  if (!stripThinking(text) && finish === 'length') throw thinkingExhausted('openrouter', model);
  return { text, truncated: finish !== 'stop' };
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

/** The part of an unfinished answer worth showing: no thinking, and no half-arrived `<thi` tag. */
export const visibleAnswer = (partial: string): string => {
  const start = partial.trimStart().toLowerCase();
  if (['<think>', '<thinking>', '<reasoning>'].some((tag) => tag.startsWith(start))) return '';
  return stripThinking(partial);
};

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
  let answer: Answer;
  try {
    answer = await call(apiKey, model, o);
  } catch (e) {
    if (!(e instanceof AiError && e.kind === 'model' && config.model === AUTO_MODEL)) {
      if (e instanceof AiError && e.kind === 'model') throw new AiError('model', provider, `The model "${model}" is not available (${e.detail}).`, e.status);
      throw e;
    }
    clearModelCache(provider);
    const fresh = await resolveModel(provider, apiKey, AUTO_MODEL, { force: true, signal: o.signal });
    if (fresh === model) throw e;
    model = fresh;
    answer = await call(apiKey, model, o);
  }
  const text = stripThinking(answer.text);
  if (!text) throw new AiError('empty', provider, 'Empty answer');
  return { text, model, provider, ...(answer.truncated ? { truncated: true } : {}) };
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

/** Code from an answer that is still arriving: like stripFences, but the closing fence may be missing. */
export const partialCode = (text: string): string => {
  const open = /(?:^|\n)\s*```([\w-]*)(\n|$)/.exec(text);
  if (!open) return text;
  const code = open[2] ? text.slice(open.index + open[0].length) : '';
  return code.replace(/\n?`{1,3}\s*$/, '').replace(/\n```[\s\S]*$/, '');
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
