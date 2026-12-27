/** Shared types for fuzzing: what a case changes, and what a run reports. */
import type { ApiRequest, ApiResponse, FinalApiRequest, KeyValueItem } from '../../types';

export type BodyPath = (string | number)[];

interface ChangeInfo {
  /** Which rule this value exercises, e.g. `body:age:null`. Array positions are dropped, so items group together. */
  rule: string;
  /** What's different, in words: `"age" is null`, `limit=-1`. */
  label: string;
}

/**
 * One edit to the request that's about to be sent. Values are typed and never go through
 * `{{variable}}` text, so a generated `{{x}}` or quote stays data.
 */
export type Change = ChangeInfo &
  (
    | { in: 'query'; name: string; /** Undefined leaves the parameter out. */ value?: string | string[] }
    | { in: 'header'; name: string; value?: string }
    /** `fromEnd` counts path segments from the last one; `template` is that segment in the spec. */
    | { in: 'path'; name: string; value: string; fromEnd: number; template: string }
    | { in: 'body'; path: BodyPath; op: 'set'; value: unknown }
    | { in: 'body'; path: BodyPath; op: 'remove' }
    /** Take out every credential: only these headers and query parameters stay. */
    | { in: 'auth'; keepHeaders: string[]; keepQuery: string[] }
  );

/**
 * valid: the spec allows it. invalid: it breaks exactly one rule. auth: credentials removed.
 * probe: no spec to judge by, so only crashes and timeouts count.
 */
export type CaseKind = 'valid' | 'invalid' | 'auth' | 'probe';

export interface FuzzCase {
  /** 1-based position. The same seed and workspace give the same case at the same position. */
  n: number;
  kind: CaseKind;
  changes: Change[];
  /** Which change breaks the rule, in an invalid case. */
  broken?: number;
}

export type FindingType =
  | 'server-error'
  | 'contract'
  | 'no-auth'
  | 'timeout'
  | 'connection'
  | 'accepts-invalid'
  | 'rejects-valid'
  | 'undocumented'
  | 'blocked';

export type FindingLevel = 'fail' | 'warn';

export interface Finding {
  type: FindingType;
  level: FindingLevel;
  /** After the operation name: `crashes when "age" is null`. */
  title: string;
  /** More about it, such as the contract problem. */
  detail?: string;
  /** Works alone with --replay. */
  id: string;
  status: number;
  statusText: string;
  /** Cases that showed the same thing. */
  cases: number;
  /** The first case number that showed it. */
  firstCase: number;
  changes: Change[];
  request: FinalApiRequest;
  response: ApiResponse;
}

export interface FuzzTarget {
  /** Stable name used in replay ids, e.g. `users-create`. */
  key: string;
  /** Collection, folders and request name. */
  path: string[];
  /** With inherited auth applied. */
  request: ApiRequest;
  variables: KeyValueItem[];
  /** OpenAPI documents to look the request up in, best match first. */
  specs: Record<string, unknown>[];
}

export interface RequestReport {
  key: string;
  path: string[];
  method: string;
  /** `POST /users` from the spec, else the method and path that were sent. */
  operation: string;
  /**
   * fuzzed: cases were sent. stopped: the saved request doesn't pass, or the run couldn't go on.
   * skipped: nothing was sent, on purpose.
   */
  outcome: 'fuzzed' | 'stopped' | 'skipped';
  /** Why it was stopped or skipped. */
  message?: string;
  /** Whether a spec describes this request. */
  hasSpec: boolean;
  cases: number;
  /** Requests sent, including the first check, retries and shrinking. */
  sent: number;
  /** Reason to number of values that couldn't be generated. */
  notGenerated: Record<string, number>;
  notes: string[];
  findings: Finding[];
}
