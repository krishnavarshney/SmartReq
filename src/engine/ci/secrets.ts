/** Which secret variables a set of requests and flows needs, following what the engine reads. */
import type { ApiRequest, AuthDetails, Environment, Flow, KeyValueItem, RequestItem, Workspace } from '../../types';
import { ancestorsOf, applyScope, layerVariables, scopeOf } from '../../utils/collection';
import { splitUrl } from '../../utils/http-data';
import { isDynamicVariable } from '../../utils/interpolation';
import { jsoncToJson } from '../../utils/jsonc';
import { isSecretName } from '../../utils/secrets';
import type { SelectedRequest } from '../run';

export interface NeededVariable {
  /** As the workspace spells it. Lookups ignore case. */
  name: string;
  /** Requests and flow steps that use it, in run order. */
  usedBy: string[];
}

export interface VariableScan {
  secrets: NeededVariable[];
  /** Referenced, but defined nowhere and not secret by name. */
  undefinedNames: NeededVariable[];
  notes: string[];
}

const isVaultName = (name: string) => /^vault\./i.test(name);
const refsIn = (text: string | undefined) => [...(text ?? '').matchAll(/\{\{(.+?)\}\}/g)].map((m) => m[1].trim());

/** Comments out, strings kept (a URL in a string has "//" in it). */
const withoutComments = (script: string) =>
  script.replace(/("(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|`(?:\\[\s\S]|[^`\\])*`)|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, text?: string) => text ?? ' ');

const SCOPE = String.raw`\bpm\s*\.\s*(?:variables|environment|globals)\s*\.\s*`;
const scriptUse = (source: string | undefined) => {
  const script = withoutComments(source ?? '');
  const names = (method: string) => [...script.matchAll(new RegExp(`${SCOPE}(?:${method})\\s*\\(\\s*(["'\`])(.+?)\\1`, 'g'))].map((m) => m[2].trim());
  return {
    // {{name}} in a script only means something to replaceIn(), whose template is often a variable.
    reads: [...names('get|has'), ...(/\breplaceIn\b/.test(script) ? refsIn(script) : [])],
    sets: names('set'),
    computed: new RegExp(`${SCOPE}(?:get\\s*\\(\\s*[^"'\`\\s]|toObject\\b)`).test(script),
  };
};

const rows = (items: KeyValueItem[] | undefined) => (items ?? []).filter((i) => i.enabled !== false && i.key).flatMap((i) => [i.key, i.value]);

const authFields = (auth: AuthDetails): (string | undefined)[] => {
  switch (auth.type) {
    case 'bearer':
    case 'jwt':
      return [auth.token];
    case 'oauth2':
      return [auth.oauth2?.accessToken];
    case 'basic':
      return [auth.basicUser, auth.basicPass];
    case 'apiKey':
      return auth.apiKeyKey ? [auth.apiKeyKey, auth.apiKeyValue] : [];
    default:
      return [];
  }
};
const credential = (auth: AuthDetails) =>
  auth.type === 'basic' ? auth.basicPass : auth.type === 'apiKey' ? auth.apiKeyValue : auth.type === 'oauth2' ? auth.oauth2?.accessToken : auth.token;

/** Every template buildFinalRequest() fills for this request. Disabled rows and unused bodies aren't sent. */
const templatesOf = (r: ApiRequest): (string | undefined)[] => {
  const { base, query } = splitUrl(r.url);
  const params = rows(r.queryParams);
  const body: (string | undefined)[] = [];
  if (r.method !== 'GET' && r.method !== 'HEAD') {
    if (r.body.type === 'json') body.push(jsoncToJson(r.body.jsonBody));
    if (r.body.type === 'raw') body.push(r.body.rawBody);
    if (r.body.type === 'graphql') body.push(r.body.graphqlQuery, jsoncToJson(r.body.graphqlVariables));
    if (r.body.type === 'form-data') body.push(...rows(r.body.formData));
    if (r.body.type === 'x-www-form-urlencoded') body.push(...rows(r.body.urlEncoded));
  }
  return [base, ...(params.length ? params : [query]), ...rows(r.pathVariables), ...rows(r.headers), ...authFields(r.auth), ...body];
};

export const scanVariables = (ws: Workspace, env: Environment | null, selected: SelectedRequest[], flows: Flow[]): VariableScan => {
  const secrets = new Map<string, NeededVariable>();
  const unknown = new Map<string, NeededVariable>();
  const notes = new Set<string>();
  const items = new Map<string, RequestItem>();
  const index = (nodes: Workspace['collections'][number]['children']) => nodes.forEach((n) => (n.type === 'request' ? items.set(n.id, n) : index(n.children)));
  ws.collections.forEach((c) => index(c.children));

  const add = (map: Map<string, NeededVariable>, name: string, label: string) => {
    const entry = map.get(name.toLowerCase()) ?? { name, usedBy: [] };
    if (!entry.usedBy.includes(label)) entry.usedBy.push(label);
    map.set(name.toLowerCase(), entry);
  };

  /** Follow one reference: a secret is needed itself, any other variable may point at more. */
  const follow = (name: string, label: string, variables: Map<string, KeyValueItem>, provided: Map<string, string>, seen = new Set<string>()) => {
    const key = name.toLowerCase();
    if (!key || seen.has(key) || isDynamicVariable(key) || /^steps\.\d/i.test(key)) return;
    seen.add(key);
    const by = provided.get(key);
    if (by !== undefined) {
      if (by && isSecretName(name)) notes.add(`{{${name}}} is set by ${by} during the run, so it isn't in the secret list.`);
      return;
    }
    const defined = variables.get(key);
    if (isSecretName(name) || isVaultName(name)) add(secrets, defined?.key.trim() ?? name, label);
    else if (!defined) add(unknown, name, label);
    else refsIn(defined.value).forEach((r) => follow(r, label, variables, provided, seen));
  };

  const scan = (request: ApiRequest, label: string, variables: Map<string, KeyValueItem>, provided: Map<string, string>, extra: (string | undefined)[] = []) => {
    const pre = scriptUse(request.preRequestScript);
    const test = scriptUse(request.testScript);
    if (pre.computed || test.computed) notes.add(`A script in ${label} reads variables by a name worked out at run time. Check whether it needs a secret that isn't listed.`);
    pre.reads.filter((n) => !pre.sets.includes(n)).forEach((n) => follow(n, label, variables, provided));
    const own = new Map(provided);
    pre.sets.forEach((n) => own.set(n.toLowerCase(), ''));
    [...templatesOf(request), ...extra].flatMap(refsIn).forEach((n) => follow(n, label, variables, own));
    // Test scripts see the variables the request started with, not what the pre-request script set.
    test.reads.filter((n) => !test.sets.includes(n)).forEach((n) => follow(n, label, variables, provided));
    return test.sets;
  };

  const variablesFor = (id: string | undefined) => {
    const list = layerVariables(ws.globals, scopeOf(ws.collections, id), env?.variables ?? []);
    return new Map(list.filter((v) => v.enabled !== false && v.key.trim()).map((v) => [v.key.trim().toLowerCase(), v]));
  };
  /** Credentials typed straight into a folder's or collection's auth are never committed, and --var can't replace them. */
  const checkInherited = (item: RequestItem) => {
    const scope = scopeOf(ws.collections, item.id);
    if (item.request.auth.type !== 'inherit' || !scope.auth || refsIn(credential(scope.auth)).length) return;
    const from = [...ancestorsOf(ws.collections, item.id)].reverse().find((n) => n.auth && n.auth.type !== 'inherit');
    notes.add(`The credential in the auth settings of "${from?.name ?? scope.authFrom}" isn't committed, so CI won't have it. Put it in a variable, such as {{apiToken}}, and use that there.`);
  };

  // As runRequests() does: what a test script sets is there for the requests after it.
  const provided = new Map<string, string>();
  for (const sel of selected) {
    if (sel.item.request.protocol && sel.item.request.protocol !== 'http') continue; // the CLI skips these
    checkInherited(sel.item);
    const label = sel.path.join(' / ');
    scan(applyScope(sel.item.request, scopeOf(ws.collections, sel.item.id)), label, variablesFor(sel.item.id), provided).forEach((n) => provided.set(n.toLowerCase(), label));
  }

  for (const flow of flows) {
    const extracted = new Map<string, string>();
    flow.nodes.forEach((node, i) => {
      const saved = node.request ? undefined : items.get(node.requestId);
      const request = node.request ?? (saved && applyScope(saved.request, scopeOf(ws.collections, saved.id)));
      const label = `${flow.name} / ${i + 1}. ${node.name || 'Step'}`;
      if (request) {
        if (saved) checkInherited(saved);
        const variables = variablesFor(saved?.id);
        // A step can fill variables itself. The templates it fills them with are what's needed.
        const { inputs, checks } = node as { inputs?: unknown; checks?: unknown };
        const filled = new Map(extracted);
        for (const [name, template] of inputs && typeof inputs === 'object' ? Object.entries(inputs) : []) {
          refsIn(String(template)).forEach((n) => follow(n, label, variables, extracted));
          filled.set(name.trim().toLowerCase(), '');
        }
        scan(request, label, variables, filled, checks ? [JSON.stringify(checks)] : []);
      }
      node.extractions?.forEach((e) => e.name.trim() && extracted.set(e.name.trim().toLowerCase(), label));
    });
  }
  return { secrets: [...secrets.values()], undefinedNames: [...unknown.values()], notes: [...notes] };
};
