import React, { useEffect, useRef, useState } from 'react';
import { Braces, FileCheck2, FileText, Settings2 } from 'lucide-react';
import { KeyRound, Link, Trash2, UploadCloud } from '../ui/icons';
import { Modal } from '../ui/Modal';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Badge } from '../ui/Badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/Tabs';
import { useWorkspace } from '../../context/WorkspaceContext';
import { useToast } from '../../context/ToastContext';
import { loadOpenApiDocument } from '../../utils/openapi';
import { KeyValueEditor } from '../ui/KeyValueEditor';
import { AuthorizationPanel } from '../request/tabs/AuthorizationPanel';
import { DocsActions } from '../docs/DocsActions';
import { DescriptionPanel } from '../request/tabs/DescriptionPanel';
import { scopeOf } from '../../utils/collection';
import type { AuthDetails, Collection, Folder, KeyValueItem, OpenApiContract } from '../../types';

/* eslint-disable @typescript-eslint/no-explicit-any */

const operationCount = (spec: any) =>
  Object.values(spec?.paths ?? {}).reduce<number>(
    (n, item: any) => n + Object.keys(item ?? {}).filter((k) => ['get', 'put', 'post', 'delete', 'patch', 'options', 'head', 'trace'].includes(k)).length,
    0
  );

/** Attach, replace or remove the OpenAPI document a collection's responses are checked against. */
const ContractTab: React.FC<{ collection: Collection }> = ({ collection }) => {
  const { updateNode } = useWorkspace();
  const { addToast } = useToast();
  const [url, setUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const contract = collection.openapi;

  const attach = async (source: string | File) => {
    setLoading(true);
    setError(null);
    try {
      const doc = await loadOpenApiDocument(source);
      const next: OpenApiContract = { spec: doc.spec, ...(doc.source ? { source: doc.source } : {}) };
      updateNode(collection.id, (node) => (node.type === 'collection' ? { ...node, openapi: next } : node));
      setUrl('');
      addToast(`Responses in “${collection.name}” are now checked against ${doc.source ?? 'the spec'}.`, 'success');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const remove = () => {
    updateNode(collection.id, (node) => {
      if (node.type !== 'collection') return node;
      const { openapi: _removed, ...rest } = node;
      return rest;
    });
    addToast('Contract removed. Existing tests are unchanged.', 'info');
  };

  const info = (contract?.spec as any)?.info ?? {};
  return (
    <div className="flex flex-col gap-4">
      <p className="text-body leading-relaxed text-muted-foreground">
        Every response from a request in this collection is checked against an OpenAPI or Swagger document: documented status, content type and the
        body&apos;s schema. The result appears in the response&apos;s Tests tab as “Matches the OpenAPI contract”. Bulk runs and the CLI
        (<code className="font-mono text-foreground">--contract</code>) check it too.
      </p>

      {contract ? (
        <div className="flex items-start gap-3 rounded-lg border border-border bg-muted/40 p-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-md border border-border bg-card text-success-text">
            <FileCheck2 className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-body font-medium text-foreground">
              {info.title || 'Untitled spec'} {info.version && <span className="font-normal text-muted-foreground">v{info.version}</span>}
            </p>
            <p className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <Badge tone="primary">{(contract.spec as any).openapi ? `OpenAPI ${(contract.spec as any).openapi}` : `Swagger ${(contract.spec as any).swagger}`}</Badge>
              {operationCount(contract.spec)} operations
              {contract.source && (
                <span className="truncate font-mono" title={contract.source}>
                  {contract.source}
                </span>
              )}
            </p>
          </div>
          <Button size="sm" variant="ghost" onClick={remove} aria-label="Remove contract">
            <Trash2 className="size-4" /> Remove
          </Button>
        </div>
      ) : (
        <div className="rounded-lg border border-dashed border-border px-3 py-4 text-center text-body text-muted-foreground">No spec attached.</div>
      )}

      <div className="flex flex-col gap-2">
        <label htmlFor="contract-url" className="text-xs font-medium text-foreground">
          {contract ? 'Replace with' : 'Attach a spec'}
        </label>
        <div className="flex flex-col gap-2 sm:flex-row">
          <Input
            id="contract-url"
            type="url"
            value={url}
            placeholder="https://api.example.com/openapi.json"
            onChange={(e) => setUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && url.trim()) void attach(url.trim());
            }}
            icon={<Link className="size-4" />}
            className="flex-1"
          />
          <div className="flex gap-2">
            <Button variant="secondary" onClick={() => void attach(url.trim())} disabled={!url.trim()} isLoading={loading && !!url.trim()}>
              Load URL
            </Button>
            <Button variant="secondary" onClick={() => fileRef.current?.click()} disabled={loading}>
              <UploadCloud className="size-4" /> File…
            </Button>
          </div>
        </div>
        <input
          ref={fileRef}
          type="file"
          className="hidden"
          accept=".json,.yaml,.yml,application/json,application/yaml,text/yaml"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void attach(f);
          }}
        />
        {error && (
          <p role="alert" className="text-xs text-destructive-text">
            {error}
          </p>
        )}
      </div>
    </div>
  );
};

/** Settings for a collection or folder: variables and auth every request inside inherits, and the contract (collections). */
export const NodeSettingsModal: React.FC<{ nodeId: string | null; onClose: () => void }> = ({ nodeId, onClose }) => {
  const { findNode, updateNode, workspace } = useWorkspace();
  const node = nodeId ? (findNode(nodeId) as Collection | Folder | undefined) : undefined;
  const [tab, setTab] = useState('variables');
  useEffect(() => {
    if (nodeId) setTab('variables');
  }, [nodeId]);
  if (!node || node.type === ('request' as string)) return null;

  const isCollection = node.type === 'collection';
  const subject = isCollection ? 'collection' : 'folder';
  // What a folder would inherit: the scope of its parent chain (the folder itself excluded).
  const parentScope = isCollection ? undefined : scopeOf(workspace.collections, node.id);
  const ownVariables = node.variables ?? [];
  const setVariables = (variables: KeyValueItem[]) =>
    updateNode(node.id, (n) => (n.type === 'request' ? n : { ...n, variables: variables.length ? variables : undefined }));
  const setAuth = (auth: AuthDetails) =>
    updateNode(node.id, (n) => (n.type === 'request' ? n : { ...n, auth: auth.type === 'inherit' || (isCollection && auth.type === 'none') ? undefined : auth }));
  const auth: AuthDetails = node.auth ?? { type: isCollection ? 'none' : 'inherit' };
  const varCount = ownVariables.filter((v) => v.enabled && v.key.trim()).length;

  return (
    <Modal
      show={!!node}
      onClose={onClose}
      size="2xl"
      icon={<Settings2 />}
      title={`${node.name} settings`}
      description={isCollection ? 'Applies to every request in this collection.' : 'Applies to every request in this folder.'}
      footer={<Button onClick={onClose}>Done</Button>}
    >
      <Tabs value={tab} onValueChange={setTab} className="flex flex-col gap-4">
        <TabsList aria-label="Settings sections">
          <TabsTrigger value="variables" icon={<Braces />}>
            Variables{varCount ? <Badge className="ml-1.5">{varCount}</Badge> : null}
          </TabsTrigger>
          <TabsTrigger value="auth" icon={<KeyRound />}>
            Auth
          </TabsTrigger>
          {isCollection && (
            <TabsTrigger value="contract" icon={<FileCheck2 />}>
              Contract
            </TabsTrigger>
          )}
          <TabsTrigger value="docs" icon={<FileText />}>
            Docs
          </TabsTrigger>
        </TabsList>
        <TabsContent value="variables" className="flex flex-col gap-3">
          <p className="text-body leading-relaxed text-muted-foreground">
            Every request in this {subject} can use these as <code className="font-mono text-foreground">{'{{name}}'}</code>. They override globals
            {isCollection ? '' : ' and the collection\'s variables'}; the active environment and data rows override them.
          </p>
          <KeyValueEditor
            items={ownVariables}
            onItemsChange={setVariables}
            layout="table"
            keyPlaceholder="Variable"
            valuePlaceholder="Value"
            showBulkEdit
            variables={parentScope?.variables}
          />
        </TabsContent>
        <TabsContent value="auth">
          <AuthorizationPanel
            auth={auth}
            onAuthChange={setAuth}
            variables={[...(parentScope?.variables ?? []), ...ownVariables]}
            inherited={parentScope ? { auth: parentScope.auth, from: parentScope.authFrom } : undefined}
            subject={subject}
          />
        </TabsContent>
        {isCollection && (
          <TabsContent value="contract">
            <ContractTab collection={node} />
          </TabsContent>
        )}
        <TabsContent value="docs" className="-mx-4">
          <DescriptionPanel
            itemId={node.id}
            value={node.description ?? ''}
            subject={subject}
            actions={<DocsActions nodeId={node.id} />}
            onChange={(description) => updateNode(node.id, (n) => ({ ...n, description: description.trim() ? description : undefined }))}
          />
        </TabsContent>
      </Tabs>
    </Modal>
  );
};
