import React, { Suspense, lazy, useEffect, useMemo, useCallback, useState, useSyncExternalStore } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { ButtonGroup } from '../ui/ButtonGroup';
import { ApiRequest, Collection, HttpMethod, RequestNode, RequestProtocol, SingleRequestLog } from '../../types';
import { RealtimePanel } from '../response/RealtimePanel';
import { clearRealtimeLog, disconnectRealtime, getRealtimeSession, sendRealtime, subscribeRealtime } from '../../api/realtime';
import { RequestTabs } from './RequestTabs';
import { RequestPanel } from './RequestPanel';
import { RequestComposer } from './RequestComposer';
import { SplitPane } from './SplitPane';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/Tabs';
import { ResponsePanel } from '../response/ResponsePanel';
import { useResponseCompare } from '../compare/useSnapshots';
import { useApp } from '../../context/AppContext';
import { useTabs } from '../../context/TabsContext';
import { useWorkspace } from '../../context/WorkspaceContext';
import { useLog } from '../../context/LogContext';
import { useToast } from '../../context/ToastContext';
import { buildFinalRequest } from '../../api';
import { applyScope, findCollectionOf, layerVariables, scopeOf } from '../../utils/collection';
import { appendToScript, truncate, upsertVariable } from '../../utils/responseActions';
import { toast } from 'sonner';
import { Button, IconButton } from '../ui/Button';
import { Tooltip } from '../ui/Tooltip';
import { EmptyState } from '../ui/EmptyState';
import type { ScriptDraft } from './tabs/ScriptEditorPanel';
import { Code2, Save, FilePlus, Link } from '../icons';
import { DocsActions } from '../docs/DocsActions';
import { useShareRequest } from '../../hooks/useShareLink';
// httpsnippet (~330 kB) loads only when the Code dialog opens.
const CodeSnippetModal = lazy(() => import('../modals/CodeSnippetModal').then((m) => ({ default: m.CodeSnippetModal })));
import { MOD_KEY } from '../Header';
import { vaultVariables } from '../../storage/vault';
import { useVault } from '../vault/useVault';
import { useHydratedResponse } from '../../hooks/useHydratedResponse';
import { hydrateResponse } from '../../storage/db';

/** Names from the collection down to a request, as in `smartreq` selectors. */
const pathOf = (nodes: (RequestNode | Collection)[], id: string): string[] | undefined => {
  for (const node of nodes) {
    if (node.id === id) return [node.name];
    const inside = node.type === 'request' ? undefined : pathOf(node.children, id);
    if (inside) return [node.name, ...inside];
  }
  return undefined;
};

interface SingleRequestViewProps {
  handleNewRequest: () => void;
  handleRequestUpdate: (updates: Partial<ApiRequest>) => void;
  handleSingleSend: () => void;
  isLoading: boolean;
  handleGenerateBulkData: (data: Record<string, any>[]) => void;
  handleSaveRequest: () => void;
  onGenerateTests: () => Promise<void>;
  isGeneratingTests: boolean;
  /** Tests the AI model is writing for the open request. */
  testsDraft?: ScriptDraft;
  composerActiveTab: string | null;
  setComposerActiveTab: (tab: string | null) => void;
  /** Optional: abort the in-flight request. When given, Send turns into Cancel while loading. */
  handleCancelRequest?: () => void;
}

export const SingleRequestView: React.FC<SingleRequestViewProps> = ({
  handleNewRequest,
  handleRequestUpdate,
  handleSingleSend,
  isLoading,
  handleGenerateBulkData,
  handleSaveRequest,
  onGenerateTests,
  isGeneratingTests,
  testsDraft,
  composerActiveTab,
  setComposerActiveTab,
  handleCancelRequest,
}) => {
  const { layout, isMobile } = useApp();
  const { activeTab, activeRequest, updateTab, isBodyInvalid } = useTabs();
  const { globals, findNode, updateNode, activeEnvironmentId, environments, workspace, setWorkspace } = useWorkspace();
  const { logs } = useLog();
  const { addToast } = useToast();
  const [isCodeOpen, setIsCodeOpen] = useState(false);
  const shareRequest = useShareRequest();
  const handleShare = useCallback(() => {
    if (activeTab) void shareRequest(activeTab.request, activeTab.name);
  }, [activeTab, shareRequest]);

  // A saved request also sees its folder's and collection's variables, and may inherit their auth.
  const vault = useVault();
  const scope = useMemo(() => scopeOf(workspace.collections, activeTab?.originalRequestId ?? activeTab?.scopeId), [workspace.collections, activeTab?.originalRequestId, activeTab?.scopeId]);
  const allVariables = useMemo(() => {
    const activeEnv = environments.find((e) => e.id === activeEnvironmentId);
    // Vault secrets appear masked: enough for autocomplete and "resolves" hints, never the value.
    return [...layerVariables(globals, scope, activeEnv ? activeEnv.variables : []), ...vaultVariables()];
  }, [globals, environments, activeEnvironmentId, scope, vault]);

  const hydratedLatestResponse = useHydratedResponse(activeTab?.latestResponse);

  const activeLogForResponsePanel = useMemo<SingleRequestLog | null>(() => {
    if (!hydratedLatestResponse || !activeRequest) return null;
    const log = logs.find(
      (l) =>
        l.mode === 'single' &&
        (l.response === activeTab?.latestResponse ||
          (!!hydratedLatestResponse.responseId && l.response.responseId === hydratedLatestResponse.responseId))
    ) as SingleRequestLog | undefined;
    if (log) return { ...log, response: hydratedLatestResponse };
    return {
      id: 0,
      mode: 'single',
      request: buildFinalRequest(applyScope(activeRequest, scope), {}, allVariables, { runScripts: false }),
      originalRequest: activeRequest,
      response: hydratedLatestResponse,
      timestamp: new Date().toISOString(),
    };
  }, [activeTab?.latestResponse, hydratedLatestResponse, activeRequest, logs, allVariables, scope]);

  const responseHistory = useMemo(() => {
    if (!activeTab?.originalRequestId) return activeLogForResponsePanel ? [activeLogForResponsePanel] : [];
    const node = findNode(activeTab.originalRequestId);
    return node?.type === 'request' ? node.responses || [] : [];
  }, [findNode, activeTab?.originalRequestId, activeLogForResponsePanel]);

  // Examples belong to the saved request (not the tab's copy), so a later save of the tab can't drop them.
  const savedNode = activeTab?.originalRequestId ? findNode(activeTab.originalRequestId) : undefined;
  const savedId = savedNode?.type === 'request' ? savedNode.id : undefined;
  const savedDescription = savedNode?.type === 'request' ? (savedNode.description ?? '') : '';
  // Like examples, the description belongs to the saved request and is saved right away.
  const docs = useMemo(
    () =>
      savedId === undefined
        ? undefined
        : {
            itemId: savedId,
            value: savedDescription,
            onChange: (description: string) => updateNode(savedId, (node) => ({ ...node, description: description.trim() ? description : undefined })),
            actions: <DocsActions nodeId={savedId} />,
          },
    [savedId, savedDescription, updateNode]
  );
  const examples = savedNode?.type === 'request' ? (savedNode.examples ?? []) : [];

  const savedPath = useMemo(() => (savedId ? pathOf(workspace.collections, savedId) : undefined) ?? [], [workspace.collections, savedId]);
  const { compare, dialogs: compareDialogs } = useResponseCompare(activeLogForResponsePanel, savedId, savedPath.join(' / '));

  const handleSaveExample = useCallback(() => {
    const rawResponse = hydratedLatestResponse ?? activeTab?.latestResponse;
    const id = activeTab?.originalRequestId;
    if (!rawResponse || !id) return;
    void hydrateResponse(rawResponse).then((response) => {
      const headers: Record<string, string> = {};
      for (const [k, v] of Object.entries(response.headers || {})) {
        if (/^(content-type|location|cache-control|etag|link|x-total-count|retry-after)$/i.test(k)) headers[k.toLowerCase()] = v;
      }
      const body = typeof response.body === 'string' ? response.body : response.body == null ? '' : JSON.stringify(response.body, null, 2);
      const base = `${response.status} ${response.statusText || ''}`.trim();
      const taken = new Set(examples.map((e) => e.name));
      let name = base;
      for (let n = 2; taken.has(name); n++) name = `${base} (${n})`;
      const example = { id: uuidv4(), name, status: response.status, headers, body };
      updateNode(id, (node) => (node.type === 'request' ? { ...node, examples: [...(node.examples ?? []), example] } : node));
      addToast(`Saved example “${name}”. smartreq mock serves it for this request.`, 'success');
    });
  }, [hydratedLatestResponse, activeTab?.latestResponse, activeTab?.originalRequestId, examples, updateNode, addToast]);

  const handleDeleteExample = useCallback(
    (exampleId: string) => {
      const id = activeTab?.originalRequestId;
      if (!id) return;
      updateNode(id, (node) => (node.type === 'request' ? { ...node, examples: (node.examples ?? []).filter((e) => e.id !== exampleId) } : node));
      addToast('Example deleted', 'info');
    },
    [activeTab, updateNode, addToast]
  );

  const handlePasteCurl = useCallback(
    async (command: string) => {
      try {
        const { parseCurl } = await import('../../utils/curl');
        const parsed = parseCurl(command);
        handleRequestUpdate(parsed);
        addToast('Imported cURL command', 'success');
        return true;
      } catch (e) {
        addToast(e instanceof Error ? e.message : 'Could not parse that cURL command', 'error');
        return false;
      }
    },
    [handleRequestUpdate, addToast]
  );

  const onComposerChange = useCallback(
    (req: ApiRequest) => {
      if (activeTab) updateTab(activeTab.id, { request: req, isDirty: true });
    },
    [activeTab, updateTab]
  );
  const noop = useCallback(() => {}, []);

  const stacked = isMobile || layout === 'vertical';

  const tabId = activeTab?.id;
  const session = useSyncExternalStore(subscribeRealtime, () => getRealtimeSession(tabId));
  const protocol: RequestProtocol = activeRequest?.protocol ?? 'http';
  const realtime = protocol === 'ws' || protocol === 'sse';

  // Phones show one pane at a time, full height. Sending (or connecting) jumps to the result.
  const [mobilePane, setMobilePane] = useState<'request' | 'response'>('request');
  const connecting = session?.status === 'connecting';
  useEffect(() => {
    if (isMobile && (isLoading || connecting)) setMobilePane('response');
  }, [isMobile, isLoading, connecting]);
  // Generated tests are written in the Tests tab, so show it.
  useEffect(() => {
    if (isGeneratingTests) setMobilePane('request');
  }, [isGeneratingTests]);
  const status = activeTab?.latestResponse?.status;

  const handleProtocolChange = useCallback(
    (next: RequestProtocol, method?: HttpMethod) => {
      if (!activeRequest) return;
      if (tabId && next !== protocol) disconnectRealtime(tabId);
      let url = activeRequest.url;
      if (next === 'ws') url = url.replace(/^http(s?):\/\//i, (_, sec) => `ws${sec}://`);
      else url = url.replace(/^ws(s?):\/\//i, (_, sec) => `http${sec}://`);
      handleRequestUpdate({ protocol: next === 'http' ? undefined : next, method: method ?? (next === 'ws' ? 'GET' : activeRequest.method), url });
    },
    [activeRequest, handleRequestUpdate, protocol, tabId]
  );

  const handleUrlChange = useCallback(
    (url: string) => {
      // Typing or pasting a ws:// URL switches the request to WebSocket.
      if (/^wss?:\/\//i.test(url) && protocol !== 'ws') handleRequestUpdate({ url, protocol: 'ws', method: 'GET' });
      else handleRequestUpdate({ url });
    },
    [handleRequestUpdate, protocol]
  );

  // Acting on a value in the response body: tests go into this request's test script, variables
  // into the active environment, else the request's collection, else globals.
  const activeEnv = environments.find((e) => e.id === activeEnvironmentId);
  const ownerCollection = activeTab?.originalRequestId ? findCollectionOf(workspace, activeTab.originalRequestId) : undefined;
  const variableTarget = activeEnv ? `environment “${activeEnv.name}”` : ownerCollection ? `collection “${ownerCollection.name}”` : 'globals';

  const openTests = useCallback(() => {
    setComposerActiveTab('Tests');
    setMobilePane('request');
  }, [setComposerActiveTab]);

  const openScriptTab = useCallback(() => {
    setComposerActiveTab('Pre-request Script');
    setMobilePane('request');
  }, [setComposerActiveTab]);

  const handleAddTest = useCallback(
    (code: string, name: string) => {
      if (!activeTab || !activeRequest) return;
      updateTab(activeTab.id, { request: { ...activeRequest, testScript: appendToScript(activeRequest.testScript, code) }, isDirty: true });
      toast.success(`Added test: ${truncate(name, 80)}`, { id: 'response-action-test', action: { label: 'Open Tests', onClick: openTests } });
    },
    [activeTab, activeRequest, updateTab, openTests]
  );

  const handleSaveVariable = useCallback(
    (name: string, value: string) => {
      if (activeEnv) {
        const envId = activeEnv.id;
        setWorkspace((ws) => ({
          ...ws,
          environments: (ws.environments ?? []).map((e) => (e.id === envId ? { ...e, variables: upsertVariable(e.variables, name, value) } : e)),
        }));
      } else if (ownerCollection) {
        updateNode(ownerCollection.id, (node) => (node.type === 'collection' ? { ...node, variables: upsertVariable(node.variables ?? [], name, value) } : node));
      } else {
        setWorkspace((ws) => ({ ...ws, globals: upsertVariable(ws.globals ?? [], name, value) }));
      }
      addToast(`Saved {{${name}}} to ${variableTarget}`, 'success');
    },
    [activeEnv, ownerCollection, setWorkspace, updateNode, addToast, variableTarget]
  );

  const valueActions = useMemo(
    () => ({ onAddTest: handleAddTest, onSaveVariable: handleSaveVariable, variableTarget }),
    [handleAddTest, handleSaveVariable, variableTarget]
  );

  const copyText = useCallback(
    (text: string) => {
      navigator.clipboard?.writeText(text).then(
        () => addToast('Copied', 'success'),
        () => addToast('Could not copy to the clipboard', 'error')
      );
    },
    [addToast]
  );

  const handleRealtimeSend = useCallback(
    (text: string) => {
      if (tabId) sendRealtime(tabId, text);
    },
    [tabId]
  );

  const handleRealtimeClear = useCallback(() => {
    if (tabId) clearRealtimeLog(tabId);
  }, [tabId]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-background">
      <RequestTabs onNewTab={handleNewRequest} />
      {activeTab && activeRequest ? (
        <>
          <div className="shrink-0 border-b border-border bg-card px-3 py-2">
            <RequestPanel
              method={activeRequest.method}
              onMethodChange={(method) => handleRequestUpdate({ method })}
              url={activeRequest.url}
              onUrlChange={handleUrlChange}
              protocol={protocol}
              onProtocolChange={handleProtocolChange}
              realtimeStatus={session?.status}
              onSend={handleSingleSend}
              onCancel={handleCancelRequest}
              isLoading={isLoading}
              isBodyInvalid={isBodyInvalid}
              globals={allVariables}
              onPasteCurl={handlePasteCurl}
              actions={
                <ButtonGroup aria-label="Request actions">
                  <Tooltip content="Save" shortcut={`${MOD_KEY} S`} side="bottom">
                    <Button variant="secondary" onClick={handleSaveRequest} className="h-9 px-2.5 max-md:rounded-r-md!" aria-label="Save request">
                      <Save className="h-3.5 w-3.5" />
                      <span className="hidden lg:inline">Save</span>
                    </Button>
                  </Tooltip>
                  <Tooltip content="Generate code snippet" side="bottom">
                    <IconButton variant="secondary" className="hidden size-9 md:inline-flex" onClick={() => setIsCodeOpen(true)} disabled={!activeRequest.url.trim() || realtime} aria-label="Generate code snippet">
                      <Code2 className="h-4 w-4" />
                    </IconButton>
                  </Tooltip>
                  <Tooltip content="Copy share link" side="bottom">
                    <IconButton variant="secondary" className="hidden size-9 md:inline-flex" onClick={handleShare} disabled={!activeRequest.url.trim()} aria-label="Copy share link">
                      <Link className="h-4 w-4" />
                    </IconButton>
                  </Tooltip>
                </ButtonGroup>
              }
            />
          </div>
          {(() => {
            const requestPane = (
              <section aria-label="Request details" className="flex h-full min-h-0 flex-col bg-card">
                <RequestComposer
                  request={activeRequest}
                  onRequestChange={onComposerChange}
                  onBodyValidationChange={noop}
                  onGenerateBulkData={handleGenerateBulkData}
                  testResults={activeTab.latestResponse?.testResults}
                  globals={allVariables}
                  activeTab={composerActiveTab}
                  onTabChange={setComposerActiveTab}
                  showCodeAction={isMobile}
                  onShare={isMobile ? handleShare : undefined}
                  scope={scope}
                  docs={docs}
                  testsDraft={testsDraft}
                />
              </section>
            );
            const responsePane = (
              <section aria-label={realtime ? 'Messages' : 'Response'} className="flex h-full min-h-0 flex-col bg-card">
                {realtime && tabId ? (
                  <RealtimePanel
                    protocol={protocol}
                    session={session?.protocol === protocol ? session : undefined}
                    onSend={handleRealtimeSend}
                    onClear={handleRealtimeClear}
                    onCopy={copyText}
                  />
                ) : (
                <ResponsePanel
                  currentLog={activeLogForResponsePanel}
                  isLoading={isLoading}
                  responseHistory={responseHistory}
                  onGenerateTests={onGenerateTests}
                  isGeneratingTests={isGeneratingTests}
                  examples={examples}
                  onSaveExample={activeTab.originalRequestId ? handleSaveExample : undefined}
                  onDeleteExample={handleDeleteExample}
                  valueActions={valueActions}
                  onOpenScriptTab={openScriptTab}
                  compare={compare}
                />
                )}
              </section>
            );
            if (isMobile) {
              return (
                <Tabs value={mobilePane} onValueChange={(v) => setMobilePane(v as 'request' | 'response')} variant="pills" className="flex min-h-0 flex-1 flex-col">
                  <div className="shrink-0 border-b border-border bg-card px-3 py-1.5">
                    <TabsList aria-label="Show request or response" className="w-full">
                      <TabsTrigger value="request" className="flex-1 justify-center">Request</TabsTrigger>
                      <TabsTrigger
                        value="response"
                        className="flex-1 justify-center"
                        badge={realtime ? (session?.status === 'open' ? 'live' : undefined) : isLoading ? '…' : status}
                      >
                        {realtime ? 'Messages' : 'Response'}
                      </TabsTrigger>
                    </TabsList>
                  </div>
                  <TabsContent value="request" forceMount className="min-h-0 flex-1">{requestPane}</TabsContent>
                  <TabsContent value="response" forceMount className="min-h-0 flex-1">{responsePane}</TabsContent>
                </Tabs>
              );
            }
            return (
              <SplitPane
                key={stacked ? 'v' : 'h'}
                direction={stacked ? 'vertical' : 'horizontal'}
                storageKey="singleRequestSplit_v1"
                minSize={stacked ? 160 : 300}
                aria-label="Resize request and response panes"
                first={requestPane}
                second={responsePane}
              />
            );
          })()}
          {compareDialogs}
          {isCodeOpen && (
        <Suspense fallback={null}>
          <CodeSnippetModal request={applyScope(activeRequest, scope)} globals={allVariables} onClose={() => setIsCodeOpen(false)} />
        </Suspense>
      )}
        </>
      ) : (
        <EmptyState
          icon={<FilePlus />}
          title="No request open"
          message="Open a request from the sidebar, or start a new one."
          className="bg-card"
        >
          <Button onClick={handleNewRequest}>
            <FilePlus className="h-3.5 w-3.5" /> New request
          </Button>
        </EmptyState>
      )}
    </div>
  );
};
