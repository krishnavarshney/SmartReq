/**
 * Protected environments (typically production): sending a mutating request asks
 * first, and bulk or flow runs are blocked unless the user explicitly overrides.
 *
 * The prompt is a tiny external store with one pending question at a time. Callers
 * `await askProtected(...)`; `ProtectedEnvDialog` (mounted once in App) answers it.
 */
import type { Environment, HttpMethod } from '../types';

const MUTATING = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export const isMutatingMethod = (method: string) => MUTATING.has(method.toUpperCase());

/** Whether sending `method` while `env` is active needs a confirmation. */
export const needsConfirmation = (method: HttpMethod | string, env: Pick<Environment, 'protected'> | null | undefined) =>
  !!env?.protected && isMutatingMethod(method);

/** Host of a resolved URL for the prompt, falling back to the raw text when it does not parse. */
export const hostOf = (url: string) => {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
};

export type ProtectedPrompt =
  | { kind: 'send'; envName: string; method: string; host: string; /** Lets the dialog offer "don't ask again" for this tab. */ skipKey?: string }
  | { kind: 'run'; envName: string; what: 'bulk' | 'flow' | 'compare' };

interface Pending {
  prompt: ProtectedPrompt;
  resolve: (ok: boolean) => void;
}

let pending: Pending | null = null;
const skipped = new Set<string>();
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export const subscribeProtected = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};
export const getProtectedPrompt = () => pending?.prompt ?? null;

/** Ask the user. Resolves true to proceed, false to cancel. A new question cancels any open one. */
export const askProtected = (prompt: ProtectedPrompt): Promise<boolean> => {
  if (prompt.kind === 'send' && prompt.skipKey && skipped.has(prompt.skipKey)) return Promise.resolve(true);
  pending?.resolve(false);
  return new Promise((resolve) => {
    pending = { prompt, resolve };
    emit();
  });
};

export const answerProtected = (ok: boolean, dontAskAgain = false) => {
  const p = pending;
  if (!p) return;
  if (ok && dontAskAgain && p.prompt.kind === 'send' && p.prompt.skipKey) skipped.add(p.prompt.skipKey);
  pending = null;
  emit();
  p.resolve(ok);
};

/** Key for "don't ask again": one tab with one environment, for this page session only. */
export const skipKeyFor = (tabId: string, envId: string) => `${tabId}\u0000${envId}`;

/** Test helper. */
export const __resetProtected = () => {
  pending = null;
  skipped.clear();
  emit();
};
