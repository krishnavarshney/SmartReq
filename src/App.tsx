import React, { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clearAll as clearAllStorage, hydrateLog, hydrateResponse, registerResponseBody } from './storage/db';
import { nextLogId } from './context/LogContext';
import { PwaUpdater } from './components/PwaUpdater';
import { ErrorBoundary } from './components/ErrorBoundary';
import { v4 as uuidv4 } from 'uuid';
import { FilePlus, FolderPlus, Import, LayoutHorizontal, LayoutVertical, Settings, FileText, History, Globe, Info, Sparkles } from './components/icons';
import { GitBranch, Monitor } from 'lucide-react';
import { Moon, Sun, PanelLeft } from './components/ui/icons';
import {
  LogEntry,
  ApiResponse,
  SingleRequestLog,
  RequestItem,
  Collection,
  ApiRequest,
  KeyValueItem,
  FinalApiRequest,
  RequestNode,
  Tab,
} from './types';
import { SettingsModal } from './components/modals/SettingsModal';
import { ToastContainer } from './components/ToastContainer';
import { useToast } from './context/ToastContext';
import { Header, MODES, MOD_KEY } from './components/Header';
import { BulkWorkspace } from './components/bulk/BulkWorkspace';
import { Sidebar } from './components/sidebar/Sidebar';
import { buildFinalRequest } from './api';
import { getAgentSettings, sendRequest, shouldWarnFallback } from './agent/client';
import { connectRealtime, disconnectRealtime, getRealtimeSession, pruneRealtime } from './api/realtime';
import { SaveRequestModal } from './components/modals/SaveRequestModal';
import { useUrlSync } from './hooks/useUrlSync';
import { useOpenSharedLink } from './hooks/useShareLink';
import { EXAMPLE_URL, WelcomeScreen } from './components/WelcomeScreen';
import { runTestScript } from './utils/scripting';
import { checkContract, contractTestResult } from './utils/contract';
import { SingleRequestView } from './components/request/SingleRequestView';
import { AppMode, useApp } from './context/AppContext';
import { useWorkspace } from './context/WorkspaceContext';
import { getBodyError, useTabs } from './context/TabsContext';
import { useLog } from './context/LogContext';
import { useBulk } from './context/BulkContext';
import { useTheme } from './context/ThemeContext';
import { createDefaultRequest, addNode as addNodeUtil, applyScope, findCollectionOf, layerVariables, scopeOf } from './utils/collection';
import { OnboardingModal } from './components/modals/OnboardingModal';
import { FlowWorkspace } from './components/flow/FlowWorkspace';
import { DiscoveryWorkspace } from './components/discovery/DiscoveryWorkspace';
import { aiSetupIssue } from './ai/config';
import { useAiDraft } from './ai/useAiDraft';
import { aiErrorMessage } from './ai/errors';
import { DiscoveryProvider } from './context/DiscoveryContext';
import type { CommandItem } from './components/ui/CommandPalette';
import { useBulkRunner } from './hooks/useBulkRunner';
import { ensureVaultFor, redactVault, VAULT_PREFIX, vaultVariables } from './storage/vault';
import { VaultUnlockDialog } from './components/vault/VaultUnlockDialog';
import { ProtectedEnvDialog } from './components/ProtectedEnvDialog';
import { CompareProvider, type CompareApi } from './context/CompareContext';
import { requireSafeMethod } from './engine/compare';
import { collectSecrets } from './utils/redact';
import { askProtected, hostOf, needsConfirmation, skipKeyFor } from './utils/protectedEnv';

// Heavy parsers (OpenAPI, curl/tree-sitter) only load when the import dialog opens.
// cmdk only loads once the palette is first opened.
const CommandPalette = lazy(() => import('./components/ui/CommandPalette').then((m) => ({ default: m.CommandPalette })));
const AddToCiModal = lazy(() => import('./components/modals/AddToCiModal').then((m) => ({ default: m.AddToCiModal })));
const ImportModal = lazy(() => import('./components/modals/ImportModal').then((m) => ({ default: m.ImportModal })));

const byteLength = (s: string) => new TextEncoder().encode(s).length;

const collectRequests = (nodes: RequestNode[], path: string[] = []): { item: RequestItem; path: string }[] =>
  nodes.flatMap((n) =>
    n.type === 'request' ? [{ item: n, path: path.join(' / ') }] : collectRequests(n.children, [...path, n.name])
  );

const AppContent: React.FC = () => {
  const {
    mode,
    setMode,
    layout,
    setLayout,
    isSettingsOpen,
    setIsSettingsOpen,
    setSettingsSection,
    isSidebarOpen,
    setIsSidebarOpen,
    revealSidebarPanel,
    isImportModalOpen,
    setIsImportModalOpen,
    isCiOpen,
    setIsCiOpen,
    setIsOnboardingOpen,
    isCommandPaletteOpen,
    setIsCommandPaletteOpen,
    isMobile,
  } = useApp();
  const { setTheme } = useTheme();
  const { workspace, setWorkspace, globals, handleCreateCollection, handleImportCollection, addNode, updateNode, findNode, activeEnvironmentId } =
    useWorkspace();
  const { tabs, setTabs, openTab, updateTab, activeTab, activeRequest, saveRequestState, setSaveRequestState, setActiveTabId } =
    useTabs();
  const { addLog } = useLog();
  const { bulkData, setBulkData, bulkResults, setBulkResults, bulkRunState, setBulkRunState, bulkSettings, setBulkSettings, bulkRequest, setBulkRequest, ensureBulkLoaded } =
    useBulk();
  const { addToast } = useToast();

  const [isLoading, setIsLoading] = useState(false);

  // Closing a tab closes its WebSocket / SSE connection.
  useEffect(() => pruneRealtime(new Set(tabs.map((t) => t.id))), [tabs]);
  // Ensure bulk dataset and request template are hydrated as soon as Bulk mode is opened.
  useEffect(() => {
    if (mode === 'bulk') ensureBulkLoaded();
  }, [mode, ensureBulkLoaded]);
  const [isTestSending, setIsTestSending] = useState(false);
  const [selectedNodeId, setSelectedNodeId] = useState<string | null>(null);
  const [describeFlowSignal, setDescribeFlowSignal] = useState(0);
  const { draft: aiTests, run: runAiTests, stop: stopAiTests, discard: discardAiTests } = useAiDraft();
  const [aiTestsTabId, setAiTestsTabId] = useState<string | null>(null);
  // Closing the tab the tests are for stops the model.
  useEffect(() => {
    if (aiTestsTabId && !tabs.some((t) => t.id === aiTestsTabId)) {
      discardAiTests();
      setAiTestsTabId(null);
    }
  }, [tabs, aiTestsTabId, discardAiTests]);
  const [composerActiveTab, setComposerActiveTab] = useState<string | null>(null);

  const handleRequestUpdate = useCallback(
    (updates: Partial<ApiRequest>, options?: { silent?: boolean }) => {
      if (activeTab && activeRequest) {
        updateTab(activeTab.id, { request: { ...activeRequest, ...updates }, isDirty: options?.silent ? activeTab.isDirty : true });
      }
    },
    [activeTab, activeRequest, updateTab]
  );

  useUrlSync(activeRequest, handleRequestUpdate);
  // `#share=` links open in a new tab (never sent automatically).
  useOpenSharedLink();

  // Read at send time (contract specs) without re-creating executeRequest on every edit.
  const workspaceRef = useRef(workspace);
  workspaceRef.current = workspace;

  const activeEnvironment = useMemo(() => workspace.environments.find((e) => e.id === activeEnvironmentId), [workspace.environments, activeEnvironmentId]);
  const envVariables: KeyValueItem[] = useMemo(() => activeEnvironment?.variables ?? [], [activeEnvironment]);
  const allVariables: KeyValueItem[] = useMemo(() => [...globals, ...envVariables], [globals, envVariables]);

  /** A saved request's inherited auth and folder/collection variables, applied at send time. */
  const scoped = useCallback(
    (request: ApiRequest, sourceRequestId?: string, /** Another environment than the active one (null: none). */ environmentId?: string | null) => {
      const scope = scopeOf(workspaceRef.current.collections, sourceRequestId);
      const environment = environmentId === undefined ? envVariables : (workspaceRef.current.environments.find((e) => e.id === environmentId)?.variables ?? []);
      // Vault values are added last (their `vault.` names can't clash) and only here, on the way out.
      return { request: applyScope(request, scope), variables: [...layerVariables(globals, scope, environment), ...vaultVariables(true)] };
    },
    [globals, envVariables]
  );

  /** Build, send and test one request. Pure: no logging or UI state. */
  const executeRequest = useCallback(
    async (
      requestToSend: ApiRequest,
      dataForRow: Record<string, string> = {},
      signal?: AbortSignal,
      /** The saved request this came from: its collection's OpenAPI spec is checked first. */
      sourceRequestId?: string,
      /** For comparing: another environment, and a last look at the request that can stop it by throwing. */
      other: { environmentId?: string | null; beforeSend?: (final: FinalApiRequest) => void } = {}
    ): Promise<{ request: FinalApiRequest; response: ApiResponse }> => {
      const { request: withScope, variables } = scoped(requestToSend, sourceRequestId, other.environmentId);
      const finalRequest = buildFinalRequest(withScope, dataForRow, variables);
      other.beforeSend?.(finalRequest);
      const sent = await sendRequest(finalRequest, { signal });
      let response = sent.response;
      if (sent.fellBack && shouldWarnFallback()) {
        addToast(`Couldn't reach the SmartReq agent at ${getAgentSettings().url}, so requests are going directly from the browser. Check that it is running.`, 'info', 8000);
      }

      if (requestToSend.testScript) {
        const scriptEnv = variables.reduce(
          (acc, v) => {
            if (v.enabled && v.key) acc[v.key] = v.value;
            return acc;
          },
          {} as Record<string, string>
        );
        const testResults = runTestScript(requestToSend.testScript, response, { ...scriptEnv, ...dataForRow });
        response = { ...response, testResults };
      }

      // Contract testing: the source collection's spec, else any collection spec that describes this URL.
      if (response.status) {
        const origin = sourceRequestId ? findCollectionOf(workspaceRef.current, sourceRequestId) : undefined;
        const specs = [origin, ...workspaceRef.current.collections.filter((c) => c !== origin)].flatMap((c) => (c?.openapi ? [c.openapi.spec] : []));
        for (const spec of specs) {
          const contract = contractTestResult(checkContract(spec, finalRequest.method, finalRequest.url, response));
          if (contract) {
            response = { ...response, testResults: [...(response.testResults ?? []), contract] };
            break;
          }
        }
      }

      const headerBytes = byteLength(
        finalRequest.headers
          .filter((h) => h.enabled)
          .map((h) => `${h.key}: ${h.value}`)
          .join('\n')
      );
      const bodyBytes = typeof finalRequest.body === 'string' ? byteLength(finalRequest.body) : 0;
      finalRequest.size = { headers: headerBytes, body: bodyBytes, total: headerBytes + bodyBytes };
      // Everything returned ends up in history, tabs or bulk results: mask vault values first.
      return redactVault({ request: finalRequest, response });
    },
    [scoped, addToast]
  );

  /** Protected environment + mutating method: ask before sending. Resolves true to go ahead. */
  const confirmProtectedSend = useCallback(
    (request: ApiRequest, sourceRequestId?: string, data: Record<string, string> = {}, tabId?: string) => {
      const env = activeEnvironment;
      if (!env || !needsConfirmation(request.method, env)) return Promise.resolve(true);
      const { request: withScope, variables } = scoped(request, sourceRequestId);
      const host = redactVault(hostOf(buildFinalRequest(withScope, data, variables).url));
      return askProtected({ kind: 'send', envName: env.name, method: request.method, host, skipKey: tabId ? skipKeyFor(tabId, env.id) : undefined });
    },
    [activeEnvironment, scoped]
  );

  const compareApi = useMemo<CompareApi>(() => {
    const contextFor: CompareApi['contextFor'] = (request, environmentId, requestId) => {
      const { request: withScope, variables } = scoped(request, requestId, environmentId);
      // Vault values are already masked in every response, so they don't leave this function.
      const visible = variables.filter((v) => !v.key.startsWith(VAULT_PREFIX));
      return { variables: visible, secrets: collectSecrets(visible, [withScope.auth]) };
    };
    return {
      contextFor,
      sendTo: async (request, environmentId, { requestId, signal } = {}) => {
        if (!ensureVaultFor(scoped(request, requestId, environmentId))) throw new Error('The vault is locked. Unlock it, then try again.');
        const sent = await executeRequest(request, {}, signal, requestId, { environmentId, beforeSend: requireSafeMethod });
        return { url: sent.request.url, response: { ...sent.response, environmentId }, ...contextFor(request, environmentId, requestId) };
      },
    };
  }, [scoped, executeRequest]);

  const sendControllerRef = useRef<AbortController | null>(null);
  const handleCancelRequest = useCallback(() => sendControllerRef.current?.abort(), []);

  const sendTabRequest = useCallback(
    async (tab: Tab) => {
      const requestToSend = tab.request;
      if (isLoading) return;
      if (!requestToSend.url.trim()) {
        addToast('Enter a URL before sending.', 'info');
        return;
      }
      // A request using {{vault.*}} while the vault is locked: ask for the passphrase instead of sending.
      const scopeId = tab.originalRequestId ?? tab.scopeId;
      if (!ensureVaultFor(scoped(requestToSend, scopeId))) return;
      const protocol = requestToSend.protocol;
      if (protocol === 'ws' || protocol === 'sse') {
        // Connect / Disconnect toggle for streaming requests.
        const live = getRealtimeSession(tab.id);
        if (live && live.protocol === protocol && live.status !== 'closed') disconnectRealtime(tab.id);
        else {
          const { request, variables } = scoped(requestToSend, scopeId);
          connectRealtime(tab.id, protocol, buildFinalRequest(request, {}, variables));
        }
        return;
      }
      if (getBodyError(requestToSend.body) !== null) {
        addToast('Request body is invalid JSON. Fix it before sending.', 'error');
        return;
      }
      const tabId = tab.id;
      const originalRequestId = tab.originalRequestId;
      if (!(await confirmProtectedSend(requestToSend, scopeId, {}, tabId))) return;
      setIsLoading(true);
      const controller = new AbortController();
      sendControllerRef.current = controller;
      try {
        const { request, response: rawResponse } = await executeRequest(requestToSend, {}, controller.signal, scopeId);
        const response = registerResponseBody({ ...rawResponse, environmentId: activeEnvironment?.id ?? null });
        const newLog: SingleRequestLog = {
          id: nextLogId(),
          mode: 'single',
          requestId: originalRequestId,
          originalRequest: requestToSend,
          request,
          response,
          timestamp: new Date().toISOString(),
        };
        addLog(newLog);
        if (originalRequestId) {
          updateNode(originalRequestId, (node) =>
            node.type === 'request' ? { ...node, responses: [newLog, ...(node.responses || []).slice(0, 19)] } : node
          );
        }
        // Name untitled tabs after the URL on first send, not on every keystroke
        // (typing "http://l" used to rename the tab "l" permanently).
        const updates: Partial<Tab> = { latestResponse: response };
        if (tab.name === 'New Request' && !originalRequestId) {
          try {
            const url = new URL(request.url);
            const name = url.pathname.split('/').filter(Boolean).pop() || url.hostname.replace(/^www\./, '');
            if (name) updates.name = name;
          } catch {
            /* leave the default name */
          }
        }
        updateTab(tabId, updates);
      } catch (e) {
        addToast(e instanceof Error && e.message ? e.message : 'Request failed to send.', 'error');
      } finally {
        if (sendControllerRef.current === controller) sendControllerRef.current = null;
        setIsLoading(false);
      }
    },
    [isLoading, executeRequest, addLog, updateNode, updateTab, addToast, scoped, confirmProtectedSend, activeEnvironment]
  );

  const handleSingleSend = useCallback(async () => {
    if (!activeTab) return;
    await sendTabRequest(activeTab);
  }, [activeTab, sendTabRequest]);

  const handleTryExample = useCallback(() => {
    const tab: Tab = {
      id: uuidv4(),
      name: 'Example: get a user',
      request: { ...createDefaultRequest(), method: 'GET', url: EXAMPLE_URL },
      isDirty: false,
    };
    setTabs((prev) => [...prev, tab]);
    setActiveTabId(tab.id);
    setMode('single');
    void sendTabRequest(tab);
  }, [setTabs, setActiveTabId, setMode, sendTabRequest]);

  const bulkRunner = useBulkRunner(executeRequest);
  const { start: startBulk } = bulkRunner;
  // Bulk runs against a protected environment need an explicit override, every time.
  const handleBulkRun = useCallback(
    async (options?: { rows?: number[] }) => {
      if (activeEnvironment?.protected && !(await askProtected({ kind: 'run', envName: activeEnvironment.name, what: 'bulk' }))) return;
      startBulk(options);
    },
    [activeEnvironment, startBulk]
  );

  const handleTestSend = useCallback(async () => {
    if (bulkData.length === 0) {
      addToast('Add data rows first, then send a test request with row 1.', 'info');
      return;
    }
    if (!(await confirmProtectedSend(bulkRequest, undefined, bulkData[0]))) return;
    setIsTestSending(true);
    try {
      const { response } = await executeRequest(bulkRequest, bulkData[0]);
      const ok = response.status >= 200 && response.status < 300;
      addToast(`Row 1 test: ${response.status || 'Failed'} ${response.statusText}`, ok ? 'success' : 'error');
    } finally {
      setIsTestSending(false);
    }
  }, [bulkData, bulkRequest, executeRequest, addToast, confirmProtectedSend]);

  const handleSaveRequest = useCallback(() => {
    if (!activeTab) return;
    if (activeTab.originalRequestId && findNode(activeTab.originalRequestId)) {
      if (!activeTab.isDirty) return;
      updateNode(activeTab.originalRequestId, (node) =>
        node.type === 'request' ? { ...node, request: activeTab.request, name: activeTab.name } : node
      );
      updateTab(activeTab.id, { isDirty: false });
      addToast('Request saved', 'success');
    } else {
      setSaveRequestState({ isOpen: true, tabId: activeTab.id });
    }
  }, [activeTab, findNode, updateNode, updateTab, addToast, setSaveRequestState]);

  const handleSaveAsRequest = useCallback(
    (name: string, parentId: string) => {
      if (!saveRequestState.tabId) return;
      const tabToSave = tabs.find((t) => t.id === saveRequestState.tabId);
      if (!tabToSave) return;
      const newRequestItem: RequestItem = { id: uuidv4(), type: 'request', name, request: tabToSave.request, responses: [] };
      addNode(newRequestItem, parentId);
      updateTab(saveRequestState.tabId, { isDirty: false, name, originalRequestId: newRequestItem.id });
      setSaveRequestState({ isOpen: false, tabId: null });
      addToast('Request saved', 'success');
    },
    [addNode, tabs, updateTab, saveRequestState.tabId, setSaveRequestState, addToast]
  );

  const handleNewRequest = useCallback(() => {
    let parentId: string | undefined;
    let currentWorkspace = workspace;
    const selectedNode = selectedNodeId ? findNode(selectedNodeId) : null;
    if (selectedNode && selectedNode.type !== 'request') {
      parentId = selectedNode.id;
    } else if (workspace.collections.length > 0) {
      parentId = workspace.collections[0].id;
    } else {
      const newCollection: Collection = { id: uuidv4(), type: 'collection', name: 'My Collection', children: [] };
      currentWorkspace = { ...workspace, collections: [newCollection] };
      parentId = newCollection.id;
    }
    const newRequestItem: RequestItem = { id: uuidv4(), type: 'request', name: 'New Request', request: createDefaultRequest(), responses: [] };
    setWorkspace(addNodeUtil(currentWorkspace, newRequestItem, parentId));
    openTab(newRequestItem, 'New Request');
    setMode('single');
  }, [workspace, selectedNodeId, findNode, setWorkspace, openTab, setMode]);

  const handleGenerateBulkData = useCallback(
    (data: Record<string, unknown>[]) => {
      const stringData = data.map((row) =>
        Object.entries(row).reduce(
          (acc, [key, value]) => {
            acc[key] = typeof value === 'object' && value !== null ? JSON.stringify(value) : String(value);
            return acc;
          },
          {} as Record<string, string>
        )
      );
      setBulkData(stringData);
      setMode('bulk');
      addToast(`Generated ${data.length} rows for Bulk mode`, 'success');
    },
    [setBulkData, setMode, addToast]
  );

  const handleLogClick = useCallback(
    (log: LogEntry) => {
      if (log.mode === 'single') {
        const { originalRequest, response, requestId } = log;
        void hydrateResponse(response).then((hydratedResponse) => {
          const newTab = {
            id: uuidv4(),
            name: originalRequest.url.split('?')[0].split('/').filter(Boolean).pop() || 'Request from history',
            request: structuredClone(originalRequest),
            isDirty: false,
            originalRequestId: requestId,
            latestResponse: hydratedResponse,
          };
          setTabs((prev) => [...prev, newTab]);
          setActiveTabId(newTab.id);
          setMode('single');
        });
      } else {
        bulkRunner.stop();
        void hydrateLog(log).then((hydratedLog) => {
          setBulkRequest(hydratedLog.requestTemplate);
          setBulkData(hydratedLog.data);
          setBulkSettings(hydratedLog.settings);
          bulkRunner.restore(hydratedLog.results);
          setBulkRunState('finished');
          setMode('bulk');
        });
      }
      if (isMobile) setIsSidebarOpen(false);
    },
    [setTabs, setActiveTabId, setMode, setBulkRequest, setBulkData, setBulkSettings, setBulkRunState, bulkRunner, isMobile, setIsSidebarOpen]
  );

  const handleClearCache = useCallback(async () => {
    try {
      await clearAllStorage();
      addToast('All local data cleared. Reloading…', 'success');
      setTimeout(() => window.location.reload(), 800);
    } catch {
      addToast('Could not clear local data.', 'error');
    }
  }, [addToast]);

  // Merge into the tab's latest state: the user may have edited the request while the model was answering.
  const addAiTests = useCallback(
    (tabId: string, code: string) => {
      setTabs((prev) =>
        prev.map((t) => {
          if (t.id !== tabId) return t;
          const current = t.request.testScript || '';
          const testScript = current ? `${current}\n\n// AI generated tests\n${code}` : code;
          return { ...t, request: { ...t.request, testScript }, isDirty: true };
        })
      );
      addToast('Tests generated', 'success');
    },
    [setTabs, addToast]
  );

  const handleGenerateTests = useCallback(async () => {
    if (!activeTab?.latestResponse) return;
    const issue = aiSetupIssue();
    if (issue) {
      addToast(issue, 'error');
      setSettingsSection('ai');
      setIsSettingsOpen(true);
      return;
    }
    const tabId = activeTab.id;
    setAiTestsTabId(tabId);
    setComposerActiveTab('Tests');
    const response = await hydrateResponse(activeTab.latestResponse);
    const bodyString = typeof response.body === 'string' ? response.body : JSON.stringify(response.body, null, 2);
    const prompt = `You are an expert JavaScript developer writing test scripts for an API client. The test environment provides a 'pm' object.
- 'const response = pm.response.json()' gets the JSON body.
- 'pm.test("Test Name", () => { pm.expect(value).to.eql(expected); })' defines a test.
- Common assertions: '.to.eql()', '.to.have.property()', '.to.be.a()', '.to.include()'.
- 'pm.response.to.have.status(200)' checks the status code.
- 'pm.response.to.have.header("Content-Type")' checks for a header.

Based on this API response:
- Status: ${response.status} ${response.statusText}
- Headers: ${JSON.stringify(response.headers, null, 2)}
- Body (first 1000 chars): ${bodyString.substring(0, 1000)}

Write a comprehensive test suite. Include tests for status code, important headers like Content-Type, and key properties in the body. Check for data types and non-null values where appropriate.
Respond ONLY with the raw JavaScript code. Do not include markdown fences or any explanatory text.`;
    await runAiTests({ prompt }, (code) => addAiTests(tabId, code), (message) => addToast(`Test generation failed: ${message}`, 'error'));
  }, [activeTab?.latestResponse, activeTab?.id, addAiTests, runAiTests, addToast, setIsSettingsOpen, setSettingsSection]);

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      const key = event.key.toLowerCase();
      if (key === 'k') {
        event.preventDefault();
        setIsCommandPaletteOpen((v) => !v);
      } else if (key === 'b') {
        event.preventDefault();
        setIsSidebarOpen((v) => !v);
      } else if (key === 's' && mode === 'single') {
        event.preventDefault();
        handleSaveRequest();
      } else if (key === 'enter' && mode === 'single') {
        event.preventDefault();
        void handleSingleSend();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mode, handleSaveRequest, handleSingleSend, setIsCommandPaletteOpen, setIsSidebarOpen]);

  const paletteItems = useMemo<CommandItem[]>(() => {
    const items: CommandItem[] = [
      { id: 'new-request', title: 'New request', group: 'Actions', icon: <FilePlus />, action: handleNewRequest },
      { id: 'new-collection', title: 'New collection', group: 'Actions', icon: <FolderPlus />, action: handleCreateCollection },
      {
        id: 'describe-flow',
        title: 'Describe a flow',
        group: 'Actions',
        icon: <Sparkles />,
        keywords: 'ai plan generate chain steps',
        action: () => {
          setMode('flow');
          setDescribeFlowSignal((n) => n + 1);
        },
      },
      { id: 'import', title: 'Import collection…', group: 'Actions', icon: <Import />, keywords: 'openapi swagger postman insomnia bruno har curl', action: () => setIsImportModalOpen(true) },
      { id: 'add-to-ci', title: 'Add to CI…', group: 'Actions', icon: <GitBranch />, keywords: 'github gitlab actions pipeline workflow monitor schedule', action: () => setIsCiOpen(true) },
      ...MODES.map((m) => ({
        id: `mode-${m.value}`,
        title: `Go to ${m.label}`,
        group: 'Navigate',
        icon: m.icon,
        action: () => setMode(m.value as AppMode),
      })),
      { id: 'history', title: 'Show history', group: 'Navigate', icon: <History />, action: () => revealSidebarPanel('history') },
      { id: 'environments', title: 'Manage environments', group: 'Navigate', icon: <Globe />, keywords: 'variables', action: () => revealSidebarPanel('environment') },
      { id: 'toggle-sidebar', title: isSidebarOpen ? 'Hide sidebar' : 'Show sidebar', group: 'View', icon: <PanelLeft />, shortcut: `${MOD_KEY} B`, action: () => setIsSidebarOpen((p) => !p) },
      {
        id: 'layout',
        title: layout === 'horizontal' ? 'Layout: stack response below' : 'Layout: response beside request',
        group: 'View',
        icon: layout === 'horizontal' ? <LayoutVertical /> : <LayoutHorizontal />,
        action: () => setLayout(layout === 'horizontal' ? 'vertical' : 'horizontal'),
      },
      { id: 'theme-light', title: 'Theme: Light', group: 'View', icon: <Sun />, action: () => setTheme('light') },
      { id: 'theme-dark', title: 'Theme: Dark', group: 'View', icon: <Moon />, action: () => setTheme('dark') },
      { id: 'theme-system', title: 'Theme: System', group: 'View', icon: <Monitor />, action: () => setTheme('system') },
      { id: 'settings', title: 'Open settings', group: 'App', icon: <Settings />, action: () => setIsSettingsOpen(true) },
      { id: 'tour', title: 'Open quick tour', group: 'App', icon: <Info />, keywords: 'onboarding walkthrough help', action: () => setIsOnboardingOpen(true) },
    ];
    workspace.collections.forEach((c) => {
      collectRequests(c.children, [c.name]).forEach(({ item, path }) => {
        items.push({
          id: `req-${item.id}`,
          title: item.name,
          group: 'Requests',
          icon: <FileText />,
          keywords: `${path} ${item.request.method} ${item.request.url}`,
          action: () => {
            openTab(item, item.name);
            setMode('single');
          },
        });
      });
    });
    return items;
  }, [
    handleNewRequest,
    handleCreateCollection,
    setIsImportModalOpen,
    setIsCiOpen,
    setMode,
    revealSidebarPanel,
    isSidebarOpen,
    setIsSidebarOpen,
    layout,
    setLayout,
    setTheme,
    setIsSettingsOpen,
    setIsOnboardingOpen,
    workspace.collections,
    openTab,
  ]);

  const showWelcomeScreen = workspace.collections.length === 0 && tabs.length === 0;

  return (
    <CompareProvider value={compareApi}>
    <div className="flex h-full flex-col overflow-hidden bg-background text-foreground antialiased">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:z-[100] focus:rounded-md focus:bg-primary focus:px-3 focus:py-2 focus:text-primary-foreground"
      >
        Skip to content
      </a>
      <Header />

      <div className="relative flex min-h-0 flex-1">
        <ErrorBoundary area="Sidebar">
          <Sidebar onLogClick={handleLogClick} openRequestInTab={openTab} selectedNodeId={selectedNodeId} setSelectedNodeId={setSelectedNodeId} />
        </ErrorBoundary>

        {/*
          Layout contract for workspaces: each mode renders into a box that exactly
          fills the remaining viewport. Workspace roots must be h-full and own their
          own scrolling. Modes stay mounted so in-progress state survives switching.
        */}
        <main id="main" className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
          <section aria-label="Request" hidden={mode !== 'single'} className="absolute inset-0">
            <ErrorBoundary area="Request mode" resetKey={activeTab?.id}>
              {showWelcomeScreen ? (
                <WelcomeScreen
                  onCreateRequest={handleNewRequest}
                  onCreateCollection={handleCreateCollection}
                  onImport={() => setIsImportModalOpen(true)}
                  onTryExample={handleTryExample}
                />
              ) : (
                <SingleRequestView
                  handleNewRequest={handleNewRequest}
                  handleRequestUpdate={handleRequestUpdate}
                  handleSingleSend={handleSingleSend}
                  handleCancelRequest={handleCancelRequest}
                  isLoading={isLoading}
                  handleGenerateBulkData={handleGenerateBulkData}
                  handleSaveRequest={handleSaveRequest}
                  onGenerateTests={handleGenerateTests}
                  isGeneratingTests={aiTests?.status === 'writing'}
                  testsDraft={
                    aiTests && aiTestsTabId === activeTab?.id
                      ? {
                          ...aiTests,
                          onStop: stopAiTests,
                          onDiscard: discardAiTests,
                          onAdd: () => {
                            addAiTests(aiTestsTabId, aiTests.code);
                            discardAiTests();
                          },
                        }
                      : undefined
                  }
                  composerActiveTab={composerActiveTab}
                  setComposerActiveTab={setComposerActiveTab}
                />
              )}
            </ErrorBoundary>
          </section>
          <section aria-label="Bulk" hidden={mode !== 'bulk'} className="absolute inset-0">
            <ErrorBoundary area="Bulk mode" resetKey={mode}>
              <BulkWorkspace
                request={bulkRequest}
                onRequestChange={setBulkRequest}
                data={bulkData}
                onDataChange={setBulkData}
                results={bulkResults}
                runState={bulkRunState}
                onRun={handleBulkRun}
                onPause={bulkRunner.pause}
                onResume={bulkRunner.resume}
                onStop={bulkRunner.stop}
                onTestSend={handleTestSend}
                isTestSending={isTestSending}
                settings={bulkSettings}
                onSettingsChange={setBulkSettings}
                onGenerateBulkData={handleGenerateBulkData}
                globals={allVariables}
              />
            </ErrorBoundary>
          </section>
          <section aria-label="Flow" hidden={mode !== 'flow'} className="absolute inset-0">
            <ErrorBoundary area="Flow mode" resetKey={mode}>
              <FlowWorkspace describeSignal={describeFlowSignal} />
            </ErrorBoundary>
          </section>
          <section aria-label="Discovery" hidden={mode !== 'discovery'} className="absolute inset-0">
            <ErrorBoundary area="Discovery mode" resetKey={mode}>
              <DiscoveryWorkspace />
            </ErrorBoundary>
          </section>
        </main>
      </div>

      <VaultUnlockDialog />
      <ProtectedEnvDialog />
      {saveRequestState.isOpen && (
        <SaveRequestModal onClose={() => setSaveRequestState({ isOpen: false, tabId: null })} onSave={handleSaveAsRequest} />
      )}
      {isImportModalOpen && (
        <Suspense fallback={null}>
          <ImportModal onImport={handleImportCollection} />
        </Suspense>
      )}
      {isCiOpen && (
        <Suspense fallback={null}>
          <AddToCiModal onClose={() => setIsCiOpen(false)} />
        </Suspense>
      )}
      <OnboardingModal />
      <SettingsModal show={isSettingsOpen} onClose={() => setIsSettingsOpen(false)} onClearCache={handleClearCache} />
      {isCommandPaletteOpen && (
        <Suspense fallback={null}>
          <CommandPalette open onClose={() => setIsCommandPaletteOpen(false)} items={paletteItems} />
        </Suspense>
      )}
      <ToastContainer />
      <PwaUpdater />
    </div>
    </CompareProvider>
  );
};

const App: React.FC = () => (
  <DiscoveryProvider>
    <AppContent />
  </DiscoveryProvider>
);

export default App;
