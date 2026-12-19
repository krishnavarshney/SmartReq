import React, { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import type { ApiRequest, KeyValueItem } from '../../types';
import type { GraphQLSchema } from '../../utils/graphql';
import { buildFinalRequest, realApiCall } from '../../api';
import { readMeta, writeMeta } from '../../storage/db';
import { CodeEditor } from '../ui/CodeEditor';
import { Button } from '../ui/Button';
import { Spinner } from '../ui/Spinner';
import { Tooltip } from '../ui/Tooltip';
import { AlertTriangle, CheckCircle2, Download, UploadCloud, X } from '../icons';

type GraphqlModule = typeof import('../../utils/graphql');

interface SchemaEntry {
  status: 'loading' | 'ready' | 'error';
  schema?: GraphQLSchema;
  /** Where it came from: introspection, a file name, or the saved copy. */
  source?: string;
  at?: number;
  error?: string;
}

// Schemas are shared by every request to the same endpoint and kept in IndexedDB between visits.
const schemas = new Map<string, SchemaEntry>();
const listeners = new Set<() => void>();
const setEntry = (key: string, entry: SchemaEntry | undefined) => {
  if (entry) schemas.set(key, entry);
  else schemas.delete(key);
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const metaKey = (url: string) => `graphqlSchema:${url}`;

let modulePromise: Promise<GraphqlModule> | null = null;
const loadModule = () => (modulePromise ??= import('../../utils/graphql'));

interface GraphqlQueryEditorProps {
  value: string;
  onChange: (value: string) => void;
  request: ApiRequest;
  variables: KeyValueItem[];
}

/** GraphQL query editor with schema-aware autocomplete and validation. */
export const GraphqlQueryEditor: React.FC<GraphqlQueryEditorProps> = ({ value, onChange, request, variables }) => {
  const [gql, setGql] = useState<GraphqlModule | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let live = true;
    loadModule().then((m) => live && setGql(m));
    return () => {
      live = false;
    };
  }, []);

  const endpoint = useMemo(() => {
    try {
      return buildFinalRequest(request, {}, variables, { runScripts: false }).url;
    } catch {
      return '';
    }
  }, [request, variables]);
  const entry = useSyncExternalStore(subscribe, () => (endpoint ? schemas.get(endpoint) : undefined));

  // Restore a schema saved on an earlier visit.
  useEffect(() => {
    if (!gql || !endpoint || schemas.has(endpoint)) return;
    readMeta<{ text: string; source: string; at: number }>(metaKey(endpoint)).then((saved) => {
      if (!saved || schemas.has(endpoint)) return;
      try {
        setEntry(endpoint, { status: 'ready', schema: gql.loadSchema(saved.text), source: saved.source, at: saved.at });
      } catch {
        void writeMeta(metaKey(endpoint), undefined);
      }
    });
  }, [gql, endpoint]);

  const store = useCallback(
    (text: string, source: string) => {
      if (!gql) return;
      const schema = gql.loadSchema(text);
      const at = Date.now();
      setEntry(endpoint, { status: 'ready', schema, source, at });
      void writeMeta(metaKey(endpoint), { text, source, at });
    },
    [gql, endpoint]
  );

  const fetchSchema = useCallback(async () => {
    if (!gql || !endpoint) return;
    setEntry(endpoint, { ...schemas.get(endpoint), status: 'loading', error: undefined });
    const introspection: ApiRequest = {
      ...request,
      method: 'POST',
      body: { ...request.body, type: 'graphql', graphqlQuery: gql.INTROSPECTION_QUERY, graphqlVariables: '' },
      testScript: undefined,
    };
    const res = await realApiCall(buildFinalRequest(introspection, {}, variables));
    try {
      if (!res.status) throw new Error(typeof res.body === 'object' && res.body && 'message' in res.body ? String(res.body.message) : res.statusText);
      if (res.status >= 400 && !(typeof res.body === 'object' && res.body && '__schema' in ((res.body as { data?: object }).data ?? {})))
        throw new Error(`The server answered ${res.status} ${res.statusText}. If it needs auth, set it up on this request first.`);
      store(typeof res.body === 'string' ? res.body : JSON.stringify(res.body), 'introspection');
    } catch (e) {
      setEntry(endpoint, { ...schemas.get(endpoint), status: 'error', error: e instanceof Error ? e.message : String(e) });
    }
  }, [gql, endpoint, request, variables, store]);

  const loadFile = async (file: File) => {
    try {
      store(await file.text(), file.name);
    } catch (e) {
      setEntry(endpoint, { ...schemas.get(endpoint), status: 'error', error: `${file.name}: ${e instanceof Error ? e.message : String(e)}` });
    }
  };

  const schema = entry?.schema;
  const deferred = useDeferredValue(value);
  const problems = useMemo(() => (gql ? gql.checkQuery(deferred, schema) : []), [gql, deferred, schema]);
  const summary = useMemo(() => (gql && schema ? gql.describeSchema(schema) : null), [gql, schema]);
  const completions = useMemo(() => (gql && schema ? (text: string, cursor: number) => gql.graphqlCompletions(schema, text, cursor) : undefined), [gql, schema]);

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex min-h-8 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1">
        <span className="text-meta font-medium uppercase tracking-wide text-muted-foreground">Query</span>
        <span className="flex min-w-0 flex-1 items-center gap-1.5 text-meta text-muted-foreground" role="status">
          {entry?.status === 'loading' ? (
            <>
              <Spinner className="size-3" /> Fetching schema…
            </>
          ) : entry?.status === 'error' ? (
            <>
              <AlertTriangle className="h-3 w-3 shrink-0 text-destructive-text" aria-hidden="true" />
              <span className="truncate text-destructive-text" title={entry.error}>
                {entry.error}
              </span>
            </>
          ) : summary ? (
            <>
              <CheckCircle2 className="h-3 w-3 shrink-0 text-success-text" aria-hidden="true" />
              <span className="truncate" title={`${entry?.source ? `From ${entry.source}${entry.at ? `, ${new Date(entry.at).toLocaleString()}` : ''}. ` : ''}Suggestions appear as you type, or press Ctrl+Space.`}>
                Schema: {summary.types} types, {summary.queries} queries
                {summary.mutations ? `, ${summary.mutations} mutations` : ''}
                {summary.subscriptions ? `, ${summary.subscriptions} subscriptions` : ''}
              </span>
            </>
          ) : (
            <span className="truncate">No schema yet. Fetch it for autocomplete and checks.</span>
          )}
        </span>
        <span className="flex items-center gap-1">
          <Tooltip content="Send an introspection query to this URL, with this request's headers and auth">
            <Button variant="ghost" size="xs" onClick={fetchSchema} disabled={!gql || !endpoint || entry?.status === 'loading'}>
              <Download /> {schema ? 'Refresh schema' : 'Fetch schema'}
            </Button>
          </Tooltip>
          <Tooltip content="Load an introspection JSON or SDL (.graphql) file">
            <Button variant="ghost" size="xs" onClick={() => fileRef.current?.click()} disabled={!gql || !endpoint}>
              <UploadCloud /> <span className="sr-only sm:not-sr-only">Load file</span>
            </Button>
          </Tooltip>
          {schema && (
            <Tooltip content="Forget this schema">
              <Button
                variant="ghost"
                size="xs"
                aria-label="Forget schema"
                onClick={() => {
                  setEntry(endpoint, undefined);
                  void writeMeta(metaKey(endpoint), undefined);
                }}
              >
                <X />
              </Button>
            </Tooltip>
          )}
          <input
            ref={fileRef}
            type="file"
            accept=".json,.graphql,.gql,.graphqls,.sdl"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void loadFile(f);
              e.target.value = '';
            }}
          />
        </span>
      </div>
      <div className="min-h-0 flex-1">
        <CodeEditor
          value={value}
          onChange={onChange}
          language="graphql"
          aria-label="GraphQL query"
          placeholder={'query User($id: ID!) {\n  user(id: $id) {\n    id\n    name\n  }\n}'}
          minHeight={140}
          completions={completions}
          problems={problems}
        />
      </div>
      {problems.length > 0 && (
        <div className="shrink-0 border-t border-destructive/30 bg-destructive/5 px-3 py-1.5 text-xs text-destructive-text" role="alert">
          {problems[0].line ? <span className="mr-1.5 font-mono">{`${problems[0].line}:${problems[0].column}`}</span> : null}
          {problems[0].message}
          {problems.length > 1 && <span className="text-muted-foreground"> (+{problems.length - 1} more)</span>}
        </div>
      )}
    </div>
  );
};
