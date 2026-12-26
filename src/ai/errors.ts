import { providerLabel, type AiProvider } from './config';

export type AiErrorKind = 'auth' | 'quota' | 'credits' | 'model' | 'network' | 'blocked' | 'empty' | 'setup' | 'other';

/** An AI failure with a message a person can act on. `detail` keeps the provider's own words. */
export class AiError extends Error {
  constructor(
    public kind: AiErrorKind,
    public provider: AiProvider,
    public detail: string,
    public status?: number
  ) {
    super(friendly(kind, provider, detail));
    this.name = 'AiError';
  }
}

function friendly(kind: AiErrorKind, provider: AiProvider, detail: string): string {
  const name = providerLabel(provider);
  switch (kind) {
    case 'auth':
      return `${name} rejected the API key. Check it in Settings › AI.`;
    case 'quota':
      return `${name} rate limit or quota reached. Wait a minute and try again, or pick another model in Settings › AI.`;
    case 'credits':
      return `Your OpenRouter account is out of credits for this model. Add credits or pick a free model in Settings › AI.`;
    case 'model':
      return `${detail} Pick another model in Settings › AI.`;
    case 'network':
      return `Could not reach ${name}. Check your connection and try again.`;
    case 'blocked':
      return `${name} declined to answer (${detail}).`;
    case 'empty':
      return `${name} returned an empty answer. Try again.`;
    case 'setup':
      return detail;
    default:
      return detail.length > 240 ? `${detail.slice(0, 240)}…` : detail;
  }
}

/** Classify an HTTP error from Gemini or OpenRouter. */
export function classify(provider: AiProvider, status: number, message: string, code?: string): AiErrorKind {
  const m = `${code ?? ''} ${message}`;
  if (status === 402 || /insufficient credits|requires more credits/i.test(m)) return 'credits';
  if (status === 401 || status === 403 || /API_KEY_INVALID|api key not valid|invalid api key|UNAUTHENTICATED|PERMISSION_DENIED|no auth credentials/i.test(m))
    return 'auth';
  if (status === 429 || /RESOURCE_EXHAUSTED|quota|rate limit/i.test(m)) return 'quota';
  if (status === 404 || /not found|no longer available|is not supported|no endpoints found|not a valid model/i.test(m)) return 'model';
  return 'other';
}

/** Build an AiError from a failed fetch Response. */
export async function readError(res: Response, provider: AiProvider): Promise<AiError> {
  let message = res.statusText || `HTTP ${res.status}`;
  let code: string | undefined;
  try {
    const body = await res.json();
    const err = body?.error ?? body;
    if (typeof err?.message === 'string') message = err.message;
    code = typeof err?.status === 'string' ? err.status : typeof err?.code === 'string' ? err.code : undefined;
    // OpenRouter puts the upstream provider's message in metadata.raw.
    const raw = err?.metadata?.raw;
    if (typeof raw === 'string' && raw.length < 400) message = `${message} (${raw})`;
  } catch {
    /* not JSON */
  }
  return fromStatus(provider, res.status, message, code);
}

export function fromStatus(provider: AiProvider, status: number, message: string, code?: string): AiError {
  return new AiError(classify(provider, status, message, code), provider, message, status);
}

/** Errors that will fail every following call too, so a loop should stop. */
export const isFatal = (e: unknown): boolean => e instanceof AiError && ['auth', 'quota', 'credits', 'model', 'setup'].includes(e.kind);

export const isAbort = (e: unknown): boolean => e instanceof DOMException && e.name === 'AbortError';

/** A readable message for any thrown value. */
export const aiErrorMessage = (e: unknown): string => {
  if (e instanceof AiError) return e.message;
  if (e instanceof Error) return e.message;
  return String(e);
};
