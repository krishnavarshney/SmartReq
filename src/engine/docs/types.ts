/**
 * The docs model: everything a published page may show, and nothing else.
 * Renderers only ever receive this, so there is no secret within reach of them to leak.
 * Its JSON form is published as docs.json, which a later build compares with.
 */

export const DOCS_GENERATOR = 'smartreq docs';
export const DOCS_FORMAT = 1;

export interface DocsAuth {
  type: 'bearer' | 'basic' | 'apiKey' | 'jwt' | 'oauth2';
  /** "Bearer token", "API key". */
  label: string;
  /** API keys only: where the key goes. */
  in?: 'header' | 'query';
  name?: string;
}

/** One field of a body, or one parameter. */
export interface DocsField {
  name: string;
  /** Position in the body: `address.city`, `posts[].id`. Links a row to its line in the example. */
  path: string;
  /** "string", "array of objects", "integer or null". */
  type: string;
  required?: boolean;
  deprecated?: boolean;
  description?: string;
  /** Short constraints: "1 to 100", "email", "read only". */
  facts?: string[];
  enum?: string[];
  default?: string;
  children?: DocsField[];
  /** The shapes a oneOf or anyOf allows. */
  variants?: { label: string; children: DocsField[] }[];
}

export interface DocsParam extends DocsField {
  in: 'path' | 'query' | 'header';
  /** A literal saved in the request, published because it isn't secret. */
  value?: string;
  /** What code samples use. Never a value from a variable. */
  sample: string;
}

export interface DocsBody {
  contentType: string;
  required?: boolean;
  /** The body as a whole, when it isn't a plain object: "array of objects". */
  type?: string;
  fields: DocsField[];
  /** JSON or text for the example panel and the code samples. */
  example?: string;
  /** Form bodies: name and placeholder. */
  form?: { name: string; value: string; file?: boolean }[];
  /** Worked out from the saved request, not a spec. */
  inferred?: boolean;
}

export interface DocsResponse {
  /** "200", "4XX" or "default". */
  status: string;
  description?: string;
  contentType?: string;
  type?: string;
  fields: DocsField[];
  headers?: { name: string; type?: string; description?: string }[];
  example?: string;
  /** Where the example came from: made from the schema, or saved by a person. */
  exampleFrom?: 'schema' | 'saved';
  inferred?: boolean;
}

export interface DocsCheck {
  passed: boolean;
  /** Day of the run, YYYY-MM-DD in UTC. */
  date: string;
  /** Whether the response was compared with the OpenAPI contract, and matched. */
  contract?: 'matched' | 'failed';
  /** One plain sentence made from counts and codes, never text from a response. */
  detail: string;
}

export interface DocsRequest {
  /** Page folder: `users/get-user`. */
  slug: string;
  name: string;
  /** Slug of the folder or collection it sits in. */
  group: string;
  method: string;
  protocol?: 'ws' | 'sse';
  /** The published address, or a `{{variable}}` name when no environment gives one. */
  base: string;
  /** `/users/{id}` */
  path: string;
  description?: string;
  deprecated?: boolean;
  auth?: DocsAuth;
  params: DocsParam[];
  body?: DocsBody;
  responses: DocsResponse[];
  /** Nothing describes this request but the request itself. */
  inferred: boolean;
  check?: DocsCheck;
  /** Link that opens the request in SmartReq. */
  open?: string;
  tryIt?: boolean;
}

export interface DocsGroup {
  slug: string;
  name: string;
  description?: string;
  /** 0 for a collection. */
  depth: number;
  parent?: string;
}

export interface DocsModel {
  generator: typeof DOCS_GENERATOR;
  format: typeof DOCS_FORMAT;
  title: string;
  description?: string;
  version?: string;
  /** Distinct addresses, in the order they appear. */
  bases: string[];
  auth: DocsAuth[];
  groups: DocsGroup[];
  requests: DocsRequest[];
}

/** A cleaned OpenAPI document, published next to the pages. */
export interface DocsSpec {
  path: string;
  title: string;
  document: Record<string, unknown>;
}

/** What the person should look at before publishing. */
export interface PublishSummary {
  requests: number;
  bases: string[];
  /** Literal header and parameter values that will be public. */
  values: { where: string; name: string; value: string }[];
  /** Saved and spec examples that will be public. */
  examples: { where: string; name: string; redacted: boolean }[];
  /** Left out by `docs: false` or `x-internal`. */
  hidden: string[];
  warnings: string[];
}
