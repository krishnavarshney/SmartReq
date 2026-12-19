import { useEffect, useState } from 'react';
import type { ApiResponse } from '../types';
import { getCachedResponseBody, loadResponseBody } from '../storage/db';

/**
 * Transparently hydrates an `ApiResponse` whose body was offloaded to IndexedDB's
 * `responses` store under `responseId`. Synchronous when the body is inline or
 * already in memory; fetches asynchronously from IndexedDB otherwise.
 */
export const useHydratedResponse = (response: ApiResponse | undefined): ApiResponse | undefined => {
  const responseId = response?.responseId;
  const needsHydration = !!response && response.body === undefined && !!responseId;

  const [loaded, setLoaded] = useState<{ id: string; body: unknown } | null>(() => {
    if (!needsHydration || !responseId) return null;
    const cached = getCachedResponseBody(responseId);
    return cached.found ? { id: responseId, body: cached.body } : null;
  });

  useEffect(() => {
    if (!needsHydration || !responseId) return;
    const cached = getCachedResponseBody(responseId);
    if (cached.found) {
      setLoaded((prev) => (prev?.id === responseId && prev.body === cached.body ? prev : { id: responseId, body: cached.body }));
      return;
    }
    let cancelled = false;
    void loadResponseBody(responseId).then((body) => {
      if (!cancelled) setLoaded({ id: responseId, body });
    });
    return () => {
      cancelled = true;
    };
  }, [needsHydration, responseId]);

  if (!response) return undefined;
  if (!needsHydration) return response;
  if (responseId) {
    const cached = getCachedResponseBody(responseId);
    if (cached.found) return { ...response, body: cached.body };
    if (loaded?.id === responseId) return { ...response, body: loaded.body };
  }
  return response;
};
