/** Decides what a response to one case means. */
import type { ApiResponse, FinalApiRequest } from '../../types';
import { checkContract } from '../../utils/contract';
import type { Schema } from './schema';
import type { CaseKind, Change, FindingLevel, FindingType } from './types';

export interface Verdict {
  type: FindingType;
  /** Findings with the same key are the same problem. Built from the rules of the changes when empty. */
  key?: string;
  detail?: string;
}

/** Problems with the send itself rather than the API. */
export type SendProblem = 'cancelled' | 'unreachable' | 'agent' | 'unsent';

/** The error code or reason, without the host name in front of it. */
const reasonOf = (response: ApiResponse) => {
  const message = response.body && typeof response.body === 'object' && 'message' in response.body ? String((response.body as { message: unknown }).message) : '';
  return /^Could not reach \S+ \((.*?)\)/.exec(message)?.[1] ?? message.replace(/^Could not reach \S+/, '');
};

/**
 * @param hidesFailures True in a browser: a 500 without CORS headers looks the same as a server that's down.
 */
export const readFailure = (response: ApiResponse, hidesFailures: boolean): FindingType | SendProblem | null => {
  if (response.status) return null;
  if (response.statusText === 'Timeout') return 'timeout';
  if (response.statusText === 'Cancelled') return 'cancelled';
  if (response.statusText === 'Agent Error') return 'agent';
  if (response.statusText !== 'Network Error') return 'unsent';
  if (hidesFailures && response.via !== 'agent') return 'blocked';
  const reason = reasonOf(response);
  if (/ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|CONNECT_TIMEOUT|ETIMEDOUT/i.test(reason)) return 'unreachable';
  return /ECONNRESET|EPIPE|UND_ERR_SOCKET|HPE_|reset|closed|hang up|terminated|aborted|socket/i.test(reason) ? 'connection' : 'unsent';
};

/** Answers a proxy or web server gives before the API sees the request. */
const NOT_THE_API = new Set([413, 414, 429, 431]);

/** Problems with a response, given the kind of case that caused it. `saved` is the request as saved. */
export const judgeCase = (kind: CaseKind | 'saved', request: FinalApiRequest, response: ApiResponse, spec: Schema | undefined): Verdict[] => {
  const { status } = response;
  if (status >= 500) return [{ type: 'server-error' }];
  if (kind === 'auth') return status >= 200 && status < 300 ? [{ type: 'no-auth', key: 'auth' }] : [];
  const out: Verdict[] = [];
  if (kind === 'invalid' && status >= 200 && status < 300) out.push({ type: 'accepts-invalid' });
  if (kind === 'valid' && (status === 400 || status === 422)) out.push({ type: 'rejects-valid' });

  if (spec) {
    const check = checkContract(spec, request.method, request.url, response);
    const errors = check.issues.filter((i) => i.severity !== 'warning');
    if (check.matched && !check.responseKey && errors.length) {
      if (status < 300) out.push({ type: 'contract', key: `status:${status}`, detail: errors[0].message });
      else if (!NOT_THE_API.has(status)) out.push({ type: 'undocumented', key: `status:${status}`, detail: errors[0].message });
    } else if (errors.length && request.method !== 'HEAD' && status !== 204 && status !== 304 && !NOT_THE_API.has(status)) {
      const [first] = errors;
      const text = `${first.path} ${first.message}`.trim();
      // Without the value, so the same broken field is one finding whatever it contained.
      const key = `${status}:${text.replace(/\[\d+\]/g, '[]').replace(/, got .*$/s, '')}`;
      out.push({ type: 'contract', key, detail: `${text}${errors.length > 1 ? ` (and ${errors.length - 1} more)` : ''}` });
    }
  }
  return out;
};

export const levelOf = (type: FindingType, strict: boolean): FindingLevel => {
  if (type === 'accepts-invalid' || type === 'rejects-valid') return strict ? 'fail' : 'warn';
  return type === 'undocumented' || type === 'blocked' ? 'warn' : 'fail';
};

const list = (changes: Change[]) => changes.map((c) => c.label).join(' and ');

export const titleOf = (type: FindingType, status: number, changes: Change[]): string => {
  const when = changes.length && changes[0].in !== 'auth' ? `when ${list(changes)}` : changes.length ? 'without credentials' : 'as saved';
  /** `accepts limit=-1` reads better than `accepts input when limit=-1`. */
  const terse = changes.length === 1 && /^[^"\s]+(=|: )/.test(changes[0].label) ? changes[0].label : `a request where ${list(changes)}`;
  switch (type) {
    case 'server-error':
      return `crashes ${when}`;
    case 'contract':
      return `answers something the spec doesn't allow ${when}`;
    case 'no-auth':
      return 'works without auth';
    case 'timeout':
      return `doesn't answer in time ${when}`;
    case 'connection':
      return `drops the connection ${when}`;
    case 'accepts-invalid':
      return `accepts ${terse}`;
    case 'rejects-valid':
      return `rejects ${terse}`;
    case 'undocumented':
      return `answers ${status}, which the spec doesn't list, ${when}`;
    case 'blocked':
      return `was blocked or failed ${when}`;
  }
};
