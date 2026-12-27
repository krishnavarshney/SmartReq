import React, { createContext, useContext, useCallback, useRef, useState } from 'react';
import { v4 as uuidv4 } from 'uuid';
import { reportCorrupt, usePersistentState } from '../hooks/usePersistentState';
import { deleteTab, deleteTabs, gcResponses, getTabOrder, readTabs, writeTab } from '../storage/db';
import { isValidStored } from '../storage/validate';
import { Tab, RequestItem, ApiRequest, BodyDetails } from '../types';
import { createDefaultRequest } from '../utils/collection';
import { validateJsonTemplate } from '../utils/http-data';

/** Message describing why a body cannot be sent, or null. `{{variables}}` are allowed anywhere. */
export const getBodyError = (body: BodyDetails | undefined): string | null => {
  if (!body) return null;
  if (body.type === 'json') return validateJsonTemplate(body.jsonBody || '');
  if (body.type === 'graphql') {
    const err = validateJsonTemplate(body.graphqlVariables || '');
    return err ? `GraphQL variables: ${err}` : null;
  }
  return null;
};

interface SaveRequestState {
  isOpen: boolean;
  tabId: string | null;
}

interface TabsContextType {
  tabs: Tab[];
  setTabs: React.Dispatch<React.SetStateAction<Tab[]>>;
  activeTabId: string | null;
  setActiveTabId: React.Dispatch<React.SetStateAction<string | null>>;
  activeTab?: Tab;
  activeRequest?: ApiRequest;
  openTab: (requestItem: RequestItem | 'new', name?: string) => void;
  /** Open `request` in a new unsaved tab. `name` defaults to the URL. See Tab.scopeId. */
  addTab: (request: ApiRequest, name?: string, scopeId?: string) => void;
  closeTab: (tabId: string) => void;
  /** Close every tab except `tabId`. */
  closeOtherTabs: (tabId: string) => void;
  /** Open a copy of a tab (unsaved, not linked to the collection item). */
  duplicateTab: (tabId: string) => void;
  updateTab: (tabId: string, updates: Partial<Tab>) => void;
  saveRequestState: SaveRequestState;
  setSaveRequestState: React.Dispatch<React.SetStateAction<SaveRequestState>>;
  /** Derived from the active request's body, so switching tabs never leaves a stale value. */
  isBodyInvalid: boolean;
  /** @deprecated Validity is derived from the active request; kept for compatibility (no-op). */
  setIsBodyInvalid: (isInvalid: boolean) => void;
}

const noop = () => {};

const TabsContext = createContext<TabsContextType | undefined>(undefined);

const loadInitialTabs = (): Tab[] => {
  const raw = readTabs();
  if (raw === undefined) return [];
  if (!isValidStored('apiTabs_v1', raw)) {
    reportCorrupt('apiTabs_v1', raw);
    return [];
  }
  return raw;
};

export const TabsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [tabs, setTabsState] = useState<Tab[]>(loadInitialTabs);
    const tabsRef = useRef(tabs);
    tabsRef.current = tabs;

    const [activeTabId, setActiveTabId] = usePersistentState<string | null>('activeApiTabId_v1', null);
    const [saveRequestState, setSaveRequestState] = useState<SaveRequestState>({ isOpen: false, tabId: null });
    const activeTab = React.useMemo(() => tabs.find(t => t.id === activeTabId), [tabs, activeTabId]);
    const activeRequest = activeTab?.request;
    const isBodyInvalid = React.useMemo(() => getBodyError(activeRequest?.body) !== null, [activeRequest?.body]);

    const nextOrder = useCallback((list: Tab[]) => {
        let max = -1;
        for (const t of list) {
            const o = getTabOrder(t.id);
            if (o !== undefined && o > max) max = o;
        }
        return max + 1;
    }, []);

    /** Diff-aware setTabs: writes/deletes only tabs that actually changed or were removed. */
    const setTabs: React.Dispatch<React.SetStateAction<Tab[]>> = useCallback((action) => {
        setTabsState((prev) => {
            const next = typeof action === 'function' ? action(prev) : action;
            if (next === prev) return prev;

            const prevById = new Map(prev.map((t) => [t.id, t]));
            const nextById = new Map(next.map((t) => [t.id, t]));
            const removedIds: string[] = [];
            const droppedResponseIds: string[] = [];

            for (const oldTab of prev) {
                if (!nextById.has(oldTab.id)) {
                    removedIds.push(oldTab.id);
                }
            }
            if (removedIds.length === 1) deleteTab(removedIds[0]);
            else if (removedIds.length > 1) deleteTabs(removedIds);

            let fallbackOrder = nextOrder(prev);
            for (let i = 0; i < next.length; i++) {
                const tab = next[i];
                const prevTab = prevById.get(tab.id);
                if (prevTab !== tab) {
                    const order = getTabOrder(tab.id) ?? fallbackOrder++;
                    writeTab(tab, order);
                    const oldRespId = prevTab?.latestResponse?.responseId;
                    const newRespId = tab.latestResponse?.responseId;
                    if (oldRespId && oldRespId !== newRespId) droppedResponseIds.push(oldRespId);
                }
            }
            if (droppedResponseIds.length > 0) void gcResponses(droppedResponseIds);
            return next;
        });
    }, [nextOrder]);

    const openTab = useCallback((requestItem: RequestItem | 'new', name?: string) => {
        const current = tabsRef.current;
        if (requestItem !== 'new') {
            const existingTab = current.find(t => t.originalRequestId === requestItem.id);
            if (existingTab) {
                setActiveTabId(existingTab.id);
                return;
            }
        }

        const newTab: Tab = requestItem === 'new'
            ? { id: uuidv4(), name: 'New Request', request: createDefaultRequest(), isDirty: false }
            : {
                id: uuidv4(),
                name: name || requestItem.name,
                request: JSON.parse(JSON.stringify(requestItem.request)),
                isDirty: false,
                originalRequestId: requestItem.id,
              };

        const order = nextOrder(current);
        writeTab(newTab, order);
        setTabsState(prev => [...prev, newTab]);
        setActiveTabId(newTab.id);
    }, [nextOrder, setActiveTabId]);

    const addTab = useCallback((request: ApiRequest, name?: string, scopeId?: string) => {
        const newTab: Tab = {
            id: uuidv4(),
            name: name || request.url || 'cURL Import',
            request: request,
            isDirty: true,
            ...(scopeId ? { scopeId } : {}),
        };
        const order = nextOrder(tabsRef.current);
        writeTab(newTab, order);
        setTabsState(prev => [...prev, newTab]);
        setActiveTabId(newTab.id);
    }, [nextOrder, setActiveTabId]);

    const closeTab = useCallback((tabId: string) => {
        const current = tabsRef.current;
        const tabIndex = current.findIndex(t => t.id === tabId);
        if (tabIndex < 0) return;
        const remaining = current.filter(t => t.id !== tabId);
        deleteTab(tabId);
        setTabsState(remaining);
        if (activeTabId === tabId) {
            // Prefer the tab to the right (like browsers), then the one to the left.
            const next = remaining[tabIndex] ?? remaining[tabIndex - 1];
            setActiveTabId(next ? next.id : null);
        }
    }, [activeTabId, setActiveTabId]);

    const closeOtherTabs = useCallback((tabId: string) => {
        const removedIds = tabsRef.current.filter(t => t.id !== tabId).map(t => t.id);
        deleteTabs(removedIds);
        setTabsState(prev => prev.filter(t => t.id === tabId));
        setActiveTabId(tabId);
    }, [setActiveTabId]);

    const duplicateTab = useCallback((tabId: string) => {
        const current = tabsRef.current;
        const idx = current.findIndex(t => t.id === tabId);
        if (idx < 0) return;
        const source = current[idx];
        const copy: Tab = {
            id: uuidv4(),
            name: `${source.name} copy`,
            request: JSON.parse(JSON.stringify(source.request)),
            isDirty: true,
            ...(source.scopeId ? { scopeId: source.scopeId } : {}),
        };
        const leftOrder = getTabOrder(source.id) ?? idx;
        const rightTab = current[idx + 1];
        const rightOrder = rightTab ? (getTabOrder(rightTab.id) ?? idx + 1) : leftOrder + 2;
        const order = rightOrder > leftOrder ? (leftOrder + rightOrder) / 2 : nextOrder(current);
        writeTab(copy, order);
        setTabsState(prev => {
            const at = prev.findIndex(t => t.id === tabId);
            const next = [...prev];
            next.splice(at + 1, 0, copy);
            return next;
        });
        setActiveTabId(copy.id);
    }, [nextOrder, setActiveTabId]);

    const updateTab = useCallback((tabId: string, updates: Partial<Tab>) => {
        setTabsState(prev =>
            prev.map(tab => {
                if (tab.id !== tabId) return tab;
                const updated = { ...tab, ...updates };
                writeTab(updated, getTabOrder(tabId));
                const oldRespId = tab.latestResponse?.responseId;
                const newRespId = updated.latestResponse?.responseId;
                if (oldRespId && oldRespId !== newRespId) void gcResponses([oldRespId]);
                return updated;
            })
        );
    }, []);
    
  return (
    <TabsContext.Provider value={{
      tabs, setTabs,
      activeTabId, setActiveTabId,
      activeTab, activeRequest,
      openTab, closeTab, closeOtherTabs, duplicateTab, updateTab, addTab,
      saveRequestState, setSaveRequestState,
      isBodyInvalid, setIsBodyInvalid: noop
    }}>
      {children}
    </TabsContext.Provider>
  );
};

export const useTabs = (): TabsContextType => {
  const context = useContext(TabsContext);
  if (!context) throw new Error('useTabs must be used within a TabsProvider');
  return context;
};
