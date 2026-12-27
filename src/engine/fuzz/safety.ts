/** What fuzzing is allowed to send. Every request goes through here: cases, retries, shrinking and replay. */
import type { Environment, FinalApiRequest } from '../../types';

export interface FuzzPermissions {
  environment?: Pick<Environment, 'name' | 'protected'> | null;
  /** Send POST, PUT, PATCH, DELETE and anything else that isn't known to be read-only. */
  includeWrites?: boolean;
  /** Read from a protected environment. Writes there are never allowed. */
  allowProtected?: boolean;
}

export type Refusal = 'write' | 'protected-write' | 'protected-read';

const READ_ONLY = new Set(['GET', 'HEAD', 'OPTIONS']);

export const isRead = (method: string) => READ_ONLY.has(method.toUpperCase());

/** Why `method` can't be sent, or null when it can. */
export const refusalFor = (method: string, p: FuzzPermissions): Refusal | null => {
  if (!isRead(method)) {
    if (p.environment?.protected) return 'protected-write';
    return p.includeWrites ? null : 'write';
  }
  return p.environment?.protected && !p.allowProtected ? 'protected-read' : null;
};

export class RefusedError extends Error {
  constructor(
    message: string,
    readonly refusal: Refusal | 'origin'
  ) {
    super(message);
  }
}

/** Throws unless `request` is allowed and stays on `origin`. */
export const assertAllowed = (request: FinalApiRequest, origin: string, p: FuzzPermissions): void => {
  const refusal = refusalFor(request.method, p);
  if (refusal) throw new RefusedError(`${request.method} can't be sent here.`, refusal);
  let actual = '';
  try {
    actual = new URL(request.url).origin;
  } catch {
    /* compared below */
  }
  if (actual !== origin) throw new RefusedError(`The request would go to ${actual || 'an unreadable address'} instead of ${origin}.`, 'origin');
};
