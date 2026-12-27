export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'OPTIONS' | 'HEAD';

export interface KeyValueItem {
  id: number;
  key: string;
  value: string;
  enabled: boolean;
  encode?: boolean;
}

/** `inherit` takes the auth of the nearest folder or collection that sets one. */
export type AuthType = 'inherit' | 'none' | 'bearer' | 'basic' | 'apiKey' | 'jwt' | 'oauth2';
export type BodyType = 'none' | 'json' | 'form-data' | 'x-www-form-urlencoded' | 'graphql' | 'raw';
export type GrantType = 'authorization_code' | 'password_credentials' | 'client_credentials' | 'implicit';


export interface AuthDetails {
  type: AuthType;
  // Bearer & JWT
  token?: string;
  // Basic
  basicUser?: string;
  basicPass?: string;
  // API Key
  apiKeyKey?: string;
  apiKeyValue?: string;
  apiKeyAddTo?: 'header' | 'query';
  // OAuth 2.0
  oauth2?: {
      grantType: GrantType;
      accessToken?: string;
      accessTokenUrl?: string;
      clientId?: string;
      clientSecret?: string;
      scope?: string;
      username?: string;
      password?: string;
      callbackUrl?: string;
      authUrl?: string;
  }
}

export interface BodyDetails {
  type: BodyType;
  jsonBody?: string;
  formData?: KeyValueItem[];
  urlEncoded?: KeyValueItem[];
  // GraphQL
  graphqlQuery?: string;
  graphqlVariables?: string; // JSON string
  // Raw text (XML, plain text, HTML...)
  rawBody?: string;
  rawContentType?: string;
}

export interface RequestSettings {
    sslVerification: boolean;
    followRedirects: boolean;
    /** Request timeout in milliseconds. 0 disables the timeout; undefined uses the default (30s). */
    timeoutMs?: number;
}

export interface DependencyRule {
  key: string;
  template: string;
}

/** http (default); ws = WebSocket; sse = Server-Sent Events (GET, streamed). */
export type RequestProtocol = 'http' | 'ws' | 'sse';

export interface ApiRequest {
  /** Omitted for plain HTTP. */
  protocol?: RequestProtocol;
  method: HttpMethod;
  url: string;
  queryParams: KeyValueItem[];
  headers: KeyValueItem[];
  auth: AuthDetails;
  body: BodyDetails;
  settings: RequestSettings;
  preRequestScript?: string;
  testScript?: string;
  bodyBuilderVariables?: Record<string, string[]>;
  dependencyRules?: DependencyRule[];
  /** Values for `:name` path segments in the URL. */
  pathVariables?: KeyValueItem[];
}

export interface FinalApiRequest {
    method: HttpMethod;
    url: string;
    headers: KeyValueItem[];
    body: string | FormData | undefined;
    bodyStructure?: KeyValueItem[];
    size?: {
        headers: number;
        body: number;
        total: number;
    };
    settings: RequestSettings;
    /** Set when the pre-request script threw; the request is not sent. */
    preRequestError?: string;
}

export interface TestResult {
    name: string;
    passed: boolean;
    error?: string;
}

export interface ResponseCookie {
  name: string;
  value: string;
  domain?: string;
  path?: string;
  expires?: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite?: 'Strict' | 'Lax' | 'None';
}

export interface ApiResponse {
  status: number;
  statusText: string;
  headers: Record<string, string>;
  body: any;
  duration: number;
  size?: {
      headers: number;
      body: number;
      total: number;
  };
  /** Per-phase browser timing (DNS, TCP, TLS, TTFB, download). Empty unless the server sends Timing-Allow-Origin. */
  timing?: Record<string, number>;
  /** Phases SmartReq measures itself: always present for responses that arrived. */
  clientTiming?: Record<string, number>;
  testResults?: TestResult[];
  cookies?: ResponseCookie[];
  /** Sent through the local SmartReq agent instead of the browser's fetch. */
  via?: 'agent';
  /** The environment it was sent with (null: none). Missing on responses the app didn't record it for. */
  environmentId?: string | null;
  /** Reference to the deduplicated response body in IndexedDB's `responses` store. */
  responseId?: string;
}

interface BaseLog {
  id: number;
  timestamp: string;
}

export interface SingleRequestLog extends BaseLog {
  mode: 'single';
  requestId?: string; // Link to a saved request in a collection
  originalRequest: ApiRequest;
  request: FinalApiRequest;
  response: ApiResponse;
}

export interface BulkRunLog extends BaseLog {
    mode: 'bulk';
    requestTemplate: ApiRequest;
    data: Record<string, string>[];
    settings: BulkSettings;
    results: BulkResult[];
}

export type LogEntry = SingleRequestLog | BulkRunLog;


export interface BulkProgress {
  total: number;
  completed: number;
  success: number;
  errors: number;
  rps?: number; // Requests per second
}

export type BulkRunState = 'idle' | 'running' | 'paused' | 'finished' | 'stopped';

export interface BulkResult {
  id: number;
  data: Record<string, string>;
  request: FinalApiRequest;
  response: ApiResponse;
  status: 'pending' | 'running' | 'success' | 'error' | 'cancelled';
}

export interface BulkSettings {
    concurrency: number;
    delay: number; // in ms
}

export interface ToastMessage {
  id: number;
  message: string;
  type: 'success' | 'error' | 'info';
  closing?: boolean;
  duration?: number; // Optional: duration in milliseconds before auto-dismissal
  dismissible?: boolean; // Optional: if true, a close button will be shown
}

// Flow Types
export interface VariableExtraction {
  id: string;
  name: string; // User-defined variable name (e.g., 'authToken')
  source: 'BODY_JSON' | 'HEADER';
  path: string; // JSONPath-like string (e.g., 'data.token') or header name
}

/** JSON types a flow check can ask for. `integer` is a whole `number`. */
export type CheckType = 'string' | 'number' | 'integer' | 'boolean' | 'object' | 'array' | 'null';

/**
 * What a flow step expects of its response. Checks are data and are evaluated by the engine, never
 * turned into script, so one written by a model can't do more than pass or fail.
 */
export type Check =
  | { type: 'status'; equals: number }
  | { type: 'exists'; path: string }
  | { type: 'type'; path: string; is: CheckType }
  | { type: 'equals'; path: string; value: string | number | boolean | null };

export interface FlowNode {
  id: string;
  requestId: string; // ID of the request in a collection ('' for a step with its own inline request)
  name: string; // name of the request, copied for convenience
  extractions: VariableExtraction[];
  /** Inline request owned by this step. Used when the step is not linked to a saved request. */
  request?: ApiRequest;
  /**
   * Values for the request's variables in this step only, e.g. `{ "id": "{{userId}}" }`. Two saved
   * requests that both use `{{id}}` can then get different ids. Also fills `:id` in the path.
   */
  inputs?: Record<string, string>;
  /** Run after the request's own tests. They belong to the step: one flow may expect 200, another 404. */
  checks?: Check[];
  /** Runs even after an earlier step failed, to remove what the flow created. */
  cleanup?: boolean;
}

export interface Flow {
  id: string;
  name: string;
  nodes: FlowNode[];
  /** Stop the run at the first failing step (default true). */
  stopOnFailure?: boolean;
}

export interface FlowRunResult {
    nodeId: string;
    request: FinalApiRequest;
    response: ApiResponse;
    extractedVariables: Record<string, string>;
    timestamp: number; // Execution start time
}


// Discovery Types
export interface DiscoveredEndpoint {
    id: string;
    method: HttpMethod;
    url: string;
    status: 'discovered' | 'tested' | 'error';
    response?: ApiResponse;
}

export interface DiscoverySession {
    id: string;
    baseUrl: string;
    status: 'idle' | 'running' | 'finished' | 'error';
    endpoints: DiscoveredEndpoint[];
    log: string[];
    generatedSpec?: string;
}

// New Types for Collections & Workspaces

/** A saved response, served by `smartreq mock` and kept in the request's file. */
export interface ResponseExample {
  id: string;
  name: string;
  status: number;
  /** Response headers worth replaying (content-type and the like). */
  headers: Record<string, string>;
  body: string;
}

export interface RequestItem {
  id: string;
  type: 'request';
  name: string;
  request: ApiRequest;
  responses: SingleRequestLog[];
  /** Saved example responses (Git-tracked; used by the mock server). */
  examples?: ResponseExample[];
  /** What it's for, in Markdown. */
  description?: string;
  /** `false` leaves it, and everything inside it, out of published docs. */
  docs?: false;
  /** Fields a newer version wrote to the workspace folder, kept so saving doesn't drop them. */
  extra?: Record<string, unknown>;
}

export interface Folder {
  id: string;
  type: 'folder';
  name: string;
  children: RequestNode[];
  /** Variables for requests inside; override the collection's, overridden by the environment's. */
  variables?: KeyValueItem[];
  /** Auth for requests inside that inherit it. Unset or `inherit` defers to the parent. */
  auth?: AuthDetails;
  /** What it's for, in Markdown. */
  description?: string;
  /** `false` leaves it, and everything inside it, out of published docs. */
  docs?: false;
  /** Fields a newer version wrote to the workspace folder, kept so saving doesn't drop them. */
  extra?: Record<string, unknown>;
}

export type RequestNode = RequestItem | Folder;

/** An OpenAPI / Swagger document responses in a collection are checked against. */
export interface OpenApiContract {
  /** Where it came from (URL or file name), for display. */
  source?: string;
  /** The bundled document (internal $refs kept). */
  spec: Record<string, unknown>;
}

export interface Collection {
  id: string;
  type: 'collection';
  name: string;
  children: RequestNode[];
  /** Responses are validated against this spec (contract testing). */
  openapi?: OpenApiContract;
  /** Variables for every request inside; override globals, overridden by the environment. */
  variables?: KeyValueItem[];
  /** Auth for requests that inherit it. */
  auth?: AuthDetails;
  /** What it's for, in Markdown. */
  description?: string;
  /** `false` leaves it, and everything inside it, out of published docs. */
  docs?: false;
  /** Fields a newer version wrote to the workspace folder, kept so saving doesn't drop them. */
  extra?: Record<string, unknown>;
}

export interface Environment {
  id: string;
  name: string;
  /** Production-like target: mutating sends ask first, bulk and flow runs are blocked. */
  protected?: boolean;
  variables: KeyValueItem[];
  /** Fields a newer version wrote to the workspace folder, kept so saving doesn't drop them. */
  extra?: Record<string, unknown>;
}

/** An approved response, kept in `snapshots/<environment>/` and compared with later ones. */
export interface Snapshot {
  /** Null for requests sent without an environment. */
  environmentId: string | null;
  /** Id of the request it belongs to. */
  request: string;
  /** Collection, folders and request name when it was saved. Only there to make the file readable. */
  name: string;
  status: number;
  contentType: string;
  mode: 'shape' | 'values';
  /** Paths that aren't compared. */
  ignore: string[];
  /** Lists without a fixed order, and the field that identifies an item. */
  matchBy?: Record<string, string>;
  /** Path to types. Always there in `shape` mode. */
  shape?: Record<string, string>;
  /** The JSON body, in `values` mode. */
  body?: unknown;
  /** The body in `values` mode when it isn't JSON. */
  text?: string;
  /** Fields a newer version wrote to the workspace folder, kept so saving doesn't drop them. */
  extra?: Record<string, unknown>;
}

export interface Workspace {
  id: string;
  name: string;
  collections: Collection[];
  globals: KeyValueItem[];
  environments: Environment[];
  activeEnvironmentId: string | null;
  flows: Flow[];
  /** Missing until the first snapshot is saved. */
  snapshots?: Snapshot[];
}

export interface Tab {
  id: string;
  name: string;
  request: ApiRequest;
  isDirty: boolean; // Has unsaved changes
  originalRequestId?: string; // if opened from a collection
  /** Unsaved, but uses the credentials and variables this saved request inherits (a fuzz finding). */
  scopeId?: string;
  latestResponse?: ApiResponse;
  isRenaming?: boolean;
}
