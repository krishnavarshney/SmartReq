import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';

// Tests run in Node: give the modules the bits of `window` they use.
const store = new Map<string, string>();
(globalThis as any).window = {
  localStorage: {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  },
  dispatchEvent: () => true,
};

const { setProvider, setProviderKey, setProviderModel, getAiConfig, aiSetupIssue, AUTO_MODEL } = await import('./config');
const { parseGeminiModels, parseOpenRouterModels, pickAutoModel, rankGemini, formatPrice } = await import('./models');
const { generate, stripFences, stripThinking, parseJsonLoose, partialCode } = await import('./client');
const { classify, AiError } = await import('./errors');

const geminiList = {
  models: [
    { name: 'models/gemini-2.5-flash', displayName: 'Gemini 2.5 Flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.5-flash', displayName: 'Gemini 3.5 Flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.5-flash-lite', displayName: 'Gemini 3.5 Flash-Lite', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-4.0-flash-preview-05-20', displayName: 'Gemini 4 Flash Preview', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.5-pro', displayName: 'Gemini 3.5 Pro', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
    { name: 'models/gemini-3.5-flash-image', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-3.5-flash-tts', supportedGenerationMethods: ['generateContent'] },
  ],
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => store.clear());
afterEach(() => vi.unstubAllGlobals());

describe('config', () => {
  it('defaults to Gemini on auto and keeps each provider separate', () => {
    expect(getAiConfig()).toEqual({ provider: 'gemini', apiKey: '', model: AUTO_MODEL });
    expect(aiSetupIssue()).toMatch(/Gemini API key/);
    setProviderKey('gemini', '  g-key ');
    setProvider('openrouter');
    expect(getAiConfig()).toEqual({ provider: 'openrouter', apiKey: '', model: '' });
    setProviderKey('openrouter', 'or-key');
    expect(aiSetupIssue()).toMatch(/Choose a model/);
    setProviderModel('openrouter', 'x/y:free');
    expect(aiSetupIssue()).toBeNull();
    setProvider('gemini');
    expect(getAiConfig().apiKey).toBe('g-key');
  });
  it('reads a Gemini key saved by older versions', () => {
    store.set('smartreq_gemini_api_key', 'old');
    expect(getAiConfig().apiKey).toBe('old');
  });
});

describe('model lists', () => {
  it('keeps only text models from Google and ranks stable Flash first', () => {
    const models = parseGeminiModels(geminiList.models);
    expect(models.map((m) => m.id)).not.toContain('text-embedding-004');
    expect(models.map((m) => m.id)).not.toContain('gemini-3.5-flash-image');
    expect(models.map((m) => m.id)).not.toContain('gemini-3.5-flash-tts');
    expect(models[0].id).toBe('gemini-3.5-flash');
    expect(pickAutoModel(models)).toBe('gemini-3.5-flash');
  });
  it('prefers newer stable versions, then Flash over Lite over Pro, and stable over preview', () => {
    expect(rankGemini('gemini-4.0-flash')).toBeGreaterThan(rankGemini('gemini-3.5-flash'));
    expect(rankGemini('gemini-3.5-flash')).toBeGreaterThan(rankGemini('gemini-3.5-flash-lite'));
    expect(rankGemini('gemini-3.5-flash-lite')).toBeGreaterThan(rankGemini('gemini-3.5-pro'));
    expect(rankGemini('gemini-2.0-flash')).toBeGreaterThan(rankGemini('gemini-4.0-flash-preview-05-20'));
  });
  it('marks OpenRouter free models and prices per million tokens', () => {
    const models = parseOpenRouterModels([
      { id: 'a/free-one:free', name: 'Free One', pricing: { prompt: '0', completion: '0' }, architecture: { input_modalities: ['text'], output_modalities: ['text'] } },
      { id: 'b/paid', name: 'Paid', pricing: { prompt: '0.0000003', completion: '0.0000012' }, supported_parameters: ['response_format'] },
      { id: 'c/image-gen', name: 'Image', architecture: { input_modalities: ['text'], output_modalities: ['image'] } },
      { id: 'openrouter/auto', name: 'Auto', pricing: { prompt: '-1', completion: '-1' } },
    ]);
    expect(models.map((m) => m.id)).toEqual(['openrouter/auto', 'a/free-one:free', 'b/paid']);
    const paid = models.find((m) => m.id === 'b/paid')!;
    expect(paid).toMatchObject({ free: false, inputPrice: 0.3, outputPrice: 1.2, jsonMode: true });
    expect(formatPrice(paid)).toBe('$0.30 / $1.20');
    expect(models.find((m) => m.id === 'a/free-one:free')!.free).toBe(true);
    expect(formatPrice(models.find((m) => m.id === 'openrouter/auto')!)).toBe('');
  });
});

describe('answer cleanup', () => {
  it('strips inline reasoning blocks', () => {
    expect(stripThinking('<think>let me see</think>\nOK')).toBe('OK');
    expect(stripThinking('<thinking>a\nb</thinking>Answer <think>x</think>here')).toBe('Answer here');
    expect(stripThinking('reasoning that lost its opening tag</think>\n\nfinal')).toBe('final');
    expect(stripThinking('<think>cut off mid-thought')).toBe('');
    expect(stripThinking('const a = "<think>";')).toBe('const a = "<think>";');
  });
  it('strips code fences and finds JSON in chatter', () => {
    expect(stripFences('```js\npm.test()\n```')).toBe('pm.test()');
    expect(stripFences('Here you go:\n```yaml\nopenapi: 3.0.0\n```\nEnjoy')).toBe('openapi: 3.0.0');
    expect(parseJsonLoose('```json\n["/a"]\n```')).toEqual(['/a']);
    expect(parseJsonLoose('Sure! ["/a", "/b"] are the paths.')).toEqual(['/a', '/b']);
    expect(parseJsonLoose('nothing')).toBeUndefined();
  });
});

describe('errors', () => {
  it('classifies provider errors', () => {
    expect(classify('gemini', 400, 'API key not valid. Please pass a valid API key.', 'INVALID_ARGUMENT')).toBe('auth');
    expect(classify('gemini', 404, 'This model models/gemini-2.5-flash is no longer available to new users.', 'NOT_FOUND')).toBe('model');
    expect(classify('gemini', 429, 'Resource has been exhausted', 'RESOURCE_EXHAUSTED')).toBe('quota');
    expect(classify('openrouter', 402, 'Insufficient credits')).toBe('credits');
    expect(classify('openrouter', 401, 'No auth credentials found')).toBe('auth');
  });
});

describe('generate', () => {
  it('resolves Gemini auto from the live list, drops thought parts, and sends the key in a header', async () => {
    setProviderKey('gemini', 'g-key');
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes('/models?')) return json(geminiList);
      expect(url).toContain('/models/gemini-3.5-flash:generateContent');
      expect((init!.headers as Record<string, string>)['x-goog-api-key']).toBe('g-key');
      expect(url).not.toContain('g-key');
      return json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'planning…', thought: true }, { text: 'OK' }] } }] });
    });
    vi.stubGlobal('fetch', fetchMock);
    const r = await generate({ prompt: 'hi' });
    expect(r).toEqual({ text: 'OK', model: 'gemini-3.5-flash', provider: 'gemini' });
  });

  it('on auto, recovers when Google retires the picked model', async () => {
    setProviderKey('gemini', 'g-key');
    // A stale cached list still points at the retired model.
    store.set('smartreq_ai_models_gemini', JSON.stringify({ at: Date.now(), models: parseGeminiModels([geminiList.models[0]]) }));
    const calls: string[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        calls.push(url);
        if (url.includes('/models?')) return json(geminiList);
        if (url.includes('gemini-2.5-flash:')) return json({ error: { code: 404, message: 'This model is no longer available.', status: 'NOT_FOUND' } }, 404);
        return json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'OK' }] } }] });
      })
    );
    const r = await generate({ prompt: 'hi' });
    expect(r.model).toBe('gemini-3.5-flash');
    expect(calls.filter((c) => c.includes(':generateContent'))).toHaveLength(2);
  });

  it('with a chosen model that is gone, says so instead of switching silently', async () => {
    setProviderKey('gemini', 'g-key');
    setProviderModel('gemini', 'gemini-2.5-flash');
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { code: 404, message: 'no longer available', status: 'NOT_FOUND' } }, 404)));
    await expect(generate({ prompt: 'hi' })).rejects.toThrow(/gemini-2.5-flash.*Pick another model/);
  });

  it('calls OpenRouter chat completions, excludes reasoning, strips inline thinking', async () => {
    setProvider('openrouter');
    setProviderKey('openrouter', 'or-key');
    setProviderModel('openrouter', 'deepseek/r1:free');
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init?: RequestInit) => {
        expect(url).toBe('https://openrouter.ai/api/v1/chat/completions');
        expect((init!.headers as Record<string, string>).Authorization).toBe('Bearer or-key');
        const body = JSON.parse(String(init!.body));
        expect(body).toMatchObject({ model: 'deepseek/r1:free', reasoning: { exclude: true } });
        expect(body.messages).toEqual([
          { role: 'system', content: 'sys' },
          { role: 'user', content: 'hi' },
        ]);
        return json({ choices: [{ finish_reason: 'stop', message: { content: '<think>hmm</think>\nOK' } }] });
      })
    );
    const r = await generate({ prompt: 'hi', system: 'sys' });
    expect(r.text).toBe('OK');
  });

  it('surfaces OpenRouter errors returned with a 200 status', async () => {
    setProvider('openrouter');
    setProviderKey('openrouter', 'or-key');
    setProviderModel('openrouter', 'x/y');
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { code: 429, message: 'Rate limit exceeded: free-models-per-min' } })));
    const err = await generate({ prompt: 'hi' }).catch((e) => e);
    expect(err).toBeInstanceOf(AiError);
    expect(err.kind).toBe('quota');
  });

  it('explains when a reasoning model spends its budget thinking', async () => {
    setProvider('openrouter');
    setProviderKey('openrouter', 'or-key');
    setProviderModel('openrouter', 'x/thinker');
    vi.stubGlobal('fetch', vi.fn(async () => json({ choices: [{ finish_reason: 'length', message: { content: '' } }] })));
    await expect(generate({ prompt: 'hi' })).rejects.toThrow(/output budget/);
  });

  it('refuses to call without setup', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(generate({ prompt: 'hi' })).rejects.toThrow(/Gemini API key/);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

/** A streamed answer cut at arbitrary byte positions, as a network does. */
const stream = (body: string, cut = 7, end?: Error) => {
  const bytes = new TextEncoder().encode(body);
  let at = 0;
  return new Response(
    new ReadableStream<Uint8Array>({
      pull(c) {
        if (at >= bytes.length) return end ? c.error(end) : c.close();
        c.enqueue(bytes.slice(at, (at += cut)));
      },
    }),
    { headers: { 'Content-Type': 'text/event-stream' } }
  );
};
const sse = (...messages: unknown[]) => messages.map((m) => `data: ${typeof m === 'string' ? m : JSON.stringify(m)}\n\n`).join('');
const delta = (content: string, finish_reason: string | null = null) => ({ choices: [{ delta: { content }, finish_reason }] });

describe('streaming', () => {
  const openRouter = () => {
    setProvider('openrouter');
    setProviderKey('openrouter', 'or-key');
    setProviderModel('openrouter', 'x/y');
  };
  const run = async (res: () => Response | Promise<Response>, signal?: AbortSignal) => {
    const seen: string[] = [];
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => res());
    vi.stubGlobal('fetch', fetchMock);
    const outcome = await generate({ prompt: 'hi', signal, onText: (t) => seen.push(t) }).then(
      (r) => ({ r, e: undefined as any }),
      (e) => ({ r: undefined, e })
    );
    return { ...outcome, seen, fetchMock };
  };

  it('grows the answer from OpenRouter, across split characters and keep-alive comments', async () => {
    openRouter();
    const { r, seen, fetchMock } = await run(() => stream(`: OPENROUTER PROCESSING\n\n${sse(delta('Héllo '), delta('wörld 🎉'), delta('', 'stop'), '[DONE]')}`, 3));
    expect(r).toEqual({ text: 'Héllo wörld 🎉', model: 'x/y', provider: 'openrouter' });
    expect(seen).toEqual(['Héllo', 'Héllo wörld 🎉']);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]!.body)).stream).toBe(true);
  });

  it('streams from Gemini without showing thought parts', async () => {
    setProviderKey('gemini', 'g-key');
    setProviderModel('gemini', 'gemini-3.5-flash');
    const part = (text: string, thought = false, finishReason?: string) => ({ candidates: [{ content: { parts: [{ text, thought }] }, finishReason }] });
    const body = sse(part('let me plan', true), part('One '), part('two', false, 'STOP')).replace(/\n/g, '\r\n');
    const { r, seen, fetchMock } = await run(() => stream(body, 11));
    expect(r!.text).toBe('One two');
    expect(r!.truncated).toBeUndefined();
    expect(seen).toEqual(['One', 'One two']);
    expect(fetchMock.mock.calls[0][0]).toMatch(/gemini-3\.5-flash:streamGenerateContent\?alt=sse$/);
  });

  it('never shows inline thinking, even while its tags are half arrived', async () => {
    openRouter();
    const { r, seen } = await run(() => stream(sse(...[...'<think>secret plan</think>Answer'].map((c) => delta(c)), delta('', 'stop')), 40));
    expect(r!.text).toBe('Answer');
    expect(seen.join('')).not.toMatch(/think|secret|</);
    expect(seen.at(-1)).toBe('Answer');
  });

  it('reports an error that arrives mid-stream, keeping its kind', async () => {
    openRouter();
    const { e, seen } = await run(() => stream(sse(delta('Partial'), { error: { code: 429, message: 'Rate limit exceeded' }, choices: [{ delta: { content: '' }, finish_reason: 'error' }] })));
    expect(e).toBeInstanceOf(AiError);
    expect(e.kind).toBe('quota');
    expect(seen).toEqual(['Partial']);
  });

  it('marks an answer that stops early', async () => {
    openRouter();
    expect((await run(() => stream(sse(delta('half a scr', 'length'))))).r!.truncated).toBe(true);
    // The connection closed without the provider saying it was finished.
    expect((await run(() => stream(sse(delta('half a scr'))))).r!.truncated).toBe(true);
  });

  it('turns a dropped connection into a network error', async () => {
    openRouter();
    const { e, seen } = await run(() => stream(sse(delta('Partial')), 500, new TypeError('network error')));
    expect(e.kind).toBe('network');
    expect(seen).toEqual(['Partial']);
  });

  it('accepts a plain JSON answer from an upstream that cannot stream', async () => {
    openRouter();
    const { r, seen } = await run(() => json({ choices: [{ finish_reason: 'stop', message: { content: 'OK' } }] }));
    expect(r!.text).toBe('OK');
    expect(seen).toEqual(['OK']);
  });

  it('shows code without its fences while it arrives', () => {
    expect(partialCode('```j')).toBe('');
    expect(partialCode('```js\npm.te')).toBe('pm.te');
    expect(partialCode('```js\npm.test()\n``')).toBe('pm.test()');
    expect(partialCode('```js\npm.test()\n```\nHope this helps')).toBe('pm.test()');
    expect(partialCode('Here you go:\n```js\npm')).toBe('pm');
    expect(partialCode('pm.test()')).toBe('pm.test()');
  });
});
