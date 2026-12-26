import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Eye, EyeOff, Loader2 } from 'lucide-react';
import { Check, ExternalLink, RefreshCw } from './ui/icons';
import { AlertTriangle } from './icons';
import { Field, FieldDescription, FieldLabel } from './shadcn/field';
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupInput } from './shadcn/input-group';
import { Command, CommandGroup, CommandInput, CommandItem, CommandList } from './shadcn/command';
import { Button } from './ui/Button';
import { Badge } from './ui/Badge';
import { SegmentedControl } from './ui/SegmentedControl';
import { useToast } from '../context/ToastContext';
import { useAiConfig } from '../ai/useAiConfig';
import { AUTO_MODEL, PROVIDERS, setProvider, setProviderKey, setProviderModel, type AiProvider } from '../ai/config';
import { cachedModels, formatContext, formatPrice, listModels, pickAutoModel, type AiModel } from '../ai/models';
import { generate } from '../ai/client';
import { aiErrorMessage } from '../ai/errors';
import { cn } from '../lib/utils';

type SectionComponent = React.FC<{ title: string; description?: React.ReactNode; children: React.ReactNode; aside?: React.ReactNode }>;
type PriceFilter = 'all' | 'free' | 'paid';
type TestState = { kind: 'idle' } | { kind: 'running' } | { kind: 'ok'; model: string; ms: number } | { kind: 'error'; message: string };

const ModelMeta: React.FC<{ model: AiModel }> = ({ model }) => {
  const price = formatPrice(model);
  const ctx = formatContext(model.contextLength);
  return (
    <span className="flex shrink-0 items-center gap-1.5 text-meta text-muted-foreground tabular-nums">
      {model.free ? <Badge tone="success">Free</Badge> : price && <span title="USD per million input / output tokens">{price}</span>}
      {ctx && <span>{ctx}</span>}
    </span>
  );
};

/** Settings › AI: provider, API key and model, with the model list fetched live from the provider. */
export const AiSettingsPanel: React.FC<{ Section: SectionComponent; active: boolean }> = ({ Section, active }) => {
  const saved = useAiConfig();
  const { addToast } = useToast();
  const provider = saved.provider;
  const meta = PROVIDERS[provider];

  const [keyDraft, setKeyDraft] = useState(saved.apiKey);
  const [showKey, setShowKey] = useState(false);
  const [models, setModels] = useState<AiModel[]>(() => cachedModels(provider));
  const [loading, setLoading] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [filter, setFilter] = useState<PriceFilter>('all');
  const [test, setTest] = useState<TestState>({ kind: 'idle' });
  const [query, setQuery] = useState('');
  const loadId = useRef(0);

  // Reset drafts when the section opens or the provider changes.
  useEffect(() => {
    if (!active) return;
    setKeyDraft(saved.apiKey);
    setShowKey(false);
    setTest({ kind: 'idle' });
    setListError(null);
    setModels(cachedModels(provider));
    setPicking(false);
    setQuery('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, provider]);

  const load = useCallback(
    async (force = false) => {
      // Gemini's list depends on the key; OpenRouter's is public.
      if (provider === 'gemini' && !saved.apiKey) return;
      const id = ++loadId.current;
      setLoading(true);
      setListError(null);
      try {
        const list = await listModels(provider, saved.apiKey, { force });
        if (id === loadId.current) setModels(list);
      } catch (e) {
        if (id === loadId.current) setListError(aiErrorMessage(e));
      } finally {
        if (id === loadId.current) setLoading(false);
      }
    },
    [provider, saved.apiKey]
  );

  useEffect(() => {
    if (active) void load();
  }, [active, load]);

  const keyDirty = keyDraft.trim() !== saved.apiKey;

  const saveKey = async () => {
    setProviderKey(provider, keyDraft);
    setTest({ kind: 'idle' });
    addToast(keyDraft.trim() ? `${meta.label} key saved` : `${meta.label} key removed`, 'success');
  };

  const choose = (id: string) => {
    setProviderModel(provider, id);
    setPicking(false);
    setQuery('');
    setTest({ kind: 'idle' });
  };

  const runTest = async () => {
    setTest({ kind: 'running' });
    const t0 = performance.now();
    try {
      const r = await generate({ prompt: 'Reply with the single word OK.', config: { provider, apiKey: saved.apiKey, model: saved.model } });
      setTest({ kind: 'ok', model: r.model, ms: Math.round(performance.now() - t0) });
    } catch (e) {
      setTest({ kind: 'error', message: aiErrorMessage(e) });
    }
  };

  const autoPick = provider === 'gemini' ? pickAutoModel(models) : null;
  const current = models.find((m) => m.id === saved.model);
  const byPrice = useMemo(
    () => (provider === 'openrouter' && filter !== 'all' ? models.filter((m) => (filter === 'free' ? m.free : !m.free)) : models),
    [models, filter, provider]
  );
  // Every typed word must appear in the name or id. cmdk's fuzzy scoring matches "llama" to "gemma".
  const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
  const visible = useMemo(
    () => (terms.length ? byPrice.filter((m) => terms.every((t) => `${m.label} ${m.id}`.toLowerCase().includes(t))) : byPrice),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [byPrice, query]
  );
  const showAuto = provider === 'gemini' && terms.every((t) => 'auto newest stable flash'.includes(t));
  const freeCount = useMemo(() => models.filter((m) => m.free).length, [models]);

  const statusBadge = !saved.apiKey ? (
    <Badge tone="neutral">Not set</Badge>
  ) : !saved.model ? (
    <Badge tone="warning" dot>
      Pick a model
    </Badge>
  ) : test.kind === 'error' ? (
    <Badge tone="error" dot>
      Failing
    </Badge>
  ) : (
    <Badge tone="success" dot>
      Ready
    </Badge>
  );

  const modelSummary =
    saved.model === AUTO_MODEL ? (
      <>
        <span className="font-medium text-foreground">Auto</span>
        <span className="text-muted-foreground"> · newest stable Flash{autoPick ? ` (now ${autoPick})` : ''}</span>
      </>
    ) : saved.model ? (
      <>
        <span className="font-medium text-foreground">{current?.label ?? saved.model}</span>
        {current && current.label !== saved.model && <span className="hidden font-mono text-meta text-muted-foreground sm:inline"> {saved.model}</span>}
      </>
    ) : (
      <span className="text-muted-foreground">No model chosen</span>
    );

  return (
    <>
      <Section title="Provider" description="Response insights, script and test generation, and Discovery all use the provider and model chosen here.">
        <SegmentedControl
          aria-label="AI provider"
          value={provider}
          onChange={(v) => setProvider(v as AiProvider)}
          options={[
            { value: 'gemini', label: 'Google Gemini' },
            { value: 'openrouter', label: 'OpenRouter' },
          ]}
        />
        <FieldDescription className="mt-2 text-xs">
          {provider === 'gemini'
            ? 'Free tier with rate limits. Requests go straight from this browser to Google.'
            : 'One key for hundreds of models from OpenAI, Anthropic, Google, Meta, DeepSeek and others, including free ones. Requests go straight from this browser to OpenRouter.'}
        </FieldDescription>
      </Section>

      <Section title={`${meta.label} API key`} description={`Stored only in this browser and sent only to ${meta.keyHost}.`} aside={statusBadge}>
        <form
          className="flex flex-col gap-2 sm:flex-row"
          onSubmit={(e) => {
            e.preventDefault();
            if (keyDirty) void saveKey();
          }}
        >
          <Field className="min-w-0 flex-1 gap-1">
            <FieldLabel htmlFor="settings-ai-key" className="sr-only">
              {meta.label} API key
            </FieldLabel>
            <InputGroup className="h-8 shadow-none touch:h-10">
              <InputGroupInput
                id="settings-ai-key"
                type={showKey ? 'text' : 'password'}
                value={keyDraft}
                onChange={(e) => setKeyDraft(e.target.value)}
                placeholder={meta.keyPlaceholder}
                autoComplete="off"
                spellCheck={false}
                className="font-mono text-body md:text-body"
              />
              <InputGroupAddon align="inline-end">
                <InputGroupButton size="icon-xs" aria-label={showKey ? 'Hide key' : 'Show key'} aria-pressed={showKey} onClick={() => setShowKey((s) => !s)}>
                  {showKey ? <EyeOff /> : <Eye />}
                </InputGroupButton>
              </InputGroupAddon>
            </InputGroup>
          </Field>
          <div className="flex gap-2">
            <Button type="submit" disabled={!keyDirty || !keyDraft.trim()} className="flex-1 sm:flex-none">
              Save key
            </Button>
            {saved.apiKey && (
              <Button
                variant="secondary"
                onClick={() => {
                  setProviderKey(provider, '');
                  setKeyDraft('');
                  addToast(`${meta.label} key removed`, 'info');
                }}
                className="flex-1 sm:flex-none"
              >
                Remove
              </Button>
            )}
          </div>
        </form>
        <a href={meta.keyUrl} target="_blank" rel="noreferrer" className="mt-2 inline-flex items-center gap-1 text-xs text-muted-foreground underline-offset-2 hover:text-foreground hover:underline">
          Get a key from {meta.keyHost} <ExternalLink className="h-3 w-3" />
        </a>
      </Section>

      <Section
        title="Model"
        description={
          provider === 'gemini'
            ? 'Listed live from Google for your key. Auto follows the newest stable Flash model, so a retired model never breaks AI features.'
            : `Listed live from OpenRouter${models.length ? `: ${models.length} models, ${freeCount} free` : ''}. Prices are USD per million input / output tokens.`
        }
        aside={
          <Button variant="ghost" size="sm" onClick={() => void load(true)} disabled={loading || (provider === 'gemini' && !saved.apiKey)} aria-label="Refresh model list">
            {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="h-3.5 w-3.5" />}
            Refresh
          </Button>
        }
      >
        {provider === 'gemini' && !saved.apiKey ? (
          <p className="text-body text-muted-foreground">Save a Gemini key to load the models it can use.</p>
        ) : (
          <div className="flex flex-col gap-2">
            <div className="flex min-w-0 items-center gap-2 rounded-md border border-border px-3 py-2">
              <span className="min-w-0 flex-1 truncate text-body">{modelSummary}</span>
              {current && (
                <span className="hidden sm:flex">
                  <ModelMeta model={current} />
                </span>
              )}
              <Button variant="secondary" size="sm" onClick={() => setPicking((p) => !p)} aria-expanded={picking}>
                {picking ? 'Done' : saved.model ? 'Change' : 'Choose'}
              </Button>
            </div>

            {listError && (
              <p className="flex items-start gap-1.5 text-xs text-destructive-text">
                <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                {listError}
              </p>
            )}

            {picking && (
              <div className="flex flex-col gap-2">
                {provider === 'openrouter' && (
                  <SegmentedControl
                    size="sm"
                    aria-label="Price filter"
                    value={filter}
                    onChange={(v) => setFilter(v as PriceFilter)}
                    options={[
                      { value: 'all', label: `All ${models.length || ''}`.trim() },
                      { value: 'free', label: `Free ${freeCount || ''}`.trim() },
                      { value: 'paid', label: 'Paid' },
                    ]}
                    className="self-start"
                  />
                )}
                {/* Inline (not a popover) so the list scrolls normally inside the dialog, on touch too. */}
                <Command className="rounded-md border border-border" loop shouldFilter={false}>
                  <CommandInput placeholder={`Search ${byPrice.length} models…`} value={query} onValueChange={setQuery} autoFocus />
                  <CommandList className="max-h-64">
                    {!visible.length && !showAuto && <div className="py-6 text-center text-body text-muted-foreground">{loading ? 'Loading models…' : 'No models match.'}</div>}
                    {showAuto && (
                      <CommandGroup heading="Recommended">
                        <CommandItem value="auto newest flash" onSelect={() => choose(AUTO_MODEL)}>
                          <Check className={cn('h-3.5 w-3.5', saved.model === AUTO_MODEL ? 'opacity-100' : 'opacity-0')} />
                          <span className="min-w-0 flex-1 truncate">
                            Auto <span className="text-muted-foreground">· newest stable Flash{autoPick ? ` (${autoPick})` : ''}</span>
                          </span>
                        </CommandItem>
                      </CommandGroup>
                    )}
                    <CommandGroup heading={provider === 'gemini' && visible.length ? 'All models' : undefined}>
                      {visible.map((m) => (
                        <CommandItem key={m.id} value={`${m.label} ${m.id}`} onSelect={() => choose(m.id)} title={m.description}>
                          <Check className={cn('h-3.5 w-3.5 shrink-0', saved.model === m.id ? 'opacity-100' : 'opacity-0')} />
                          <span className="flex min-w-0 flex-1 flex-col">
                            <span className="truncate">{m.label}</span>
                            <span className="truncate font-mono text-meta text-muted-foreground">{m.id}</span>
                          </span>
                          <ModelMeta model={m} />
                        </CommandItem>
                      ))}
                    </CommandGroup>
                  </CommandList>
                </Command>
                {provider === 'openrouter' && filter === 'free' && (
                  <p className="text-xs text-muted-foreground">Free models have low rate limits and can be slow or busy. A paid model is more reliable.</p>
                )}
              </div>
            )}

            <div className="flex flex-wrap items-center gap-2">
              <Button variant="secondary" size="sm" onClick={() => void runTest()} disabled={!saved.ready || test.kind === 'running'}>
                {test.kind === 'running' && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Test
              </Button>
              <span role="status" className="min-w-0 text-xs">
                {test.kind === 'ok' && (
                  <span className="text-success-text">
                    Works · {test.model} answered in {test.ms} ms
                  </span>
                )}
                {test.kind === 'error' && <span className="text-destructive-text">{test.message}</span>}
              </span>
            </div>
          </div>
        )}
      </Section>
    </>
  );
};
