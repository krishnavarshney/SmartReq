import { createContext, useContext } from 'react';
import type { Side } from '../engine/compare';
import type { ApiRequest, KeyValueItem } from '../types';

/** A response with what's needed to compare it: where it came from and which values must stay hidden. */
export interface ComparableSide extends Side {
  secrets: string[];
}

/** Sending to an environment that isn't the active one. Provided by App, which owns the send path. */
export interface CompareApi {
  /**
   * Send a request to an environment (null: none) without touching tabs or history. Only GET, HEAD and
   * OPTIONS go out. Throws when the method isn't one of those or the vault is locked.
   */
  sendTo: (request: ApiRequest, environmentId: string | null, options?: { requestId?: string; signal?: AbortSignal }) => Promise<ComparableSide>;
  /** The variables and secrets a request has in an environment, without sending it. */
  contextFor: (request: ApiRequest, environmentId: string | null, requestId?: string) => { variables: KeyValueItem[]; secrets: string[] };
}

const CompareContext = createContext<CompareApi | null>(null);
export const CompareProvider = CompareContext.Provider;

export const useCompareApi = (): CompareApi => {
  const api = useContext(CompareContext);
  if (!api) throw new Error('useCompareApi must be used within a CompareProvider');
  return api;
};
