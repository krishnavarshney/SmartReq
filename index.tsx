import React from 'react';
import ReactDOM from 'react-dom/client';
import { AnimateUIProvider } from '@animate-ui/react/provider';
import { AppTooltipProvider } from './src/components/ui/Tooltip';
import App from './src/App';
import { initStorage } from './src/storage/db';
import { loadVault } from './src/storage/vault';
import { ErrorBoundary } from './src/components/ErrorBoundary';
import { ToastProvider } from './src/context/ToastContext';
import './src/styles/index.css';
import { ThemeProvider } from './src/context/ThemeContext';
import { AppContextProvider } from './src/context/AppContext';
import { WorkspaceProvider } from './src/context/WorkspaceContext';
import { TabsProvider } from './src/context/TabsContext';
import { FolderSyncProvider } from './src/context/FolderSyncContext';
import { LogProvider } from './src/context/LogContext';
import { BulkProvider } from './src/context/BulkContext';


const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
// Load critical startup data (workspace, open tabs, vault metadata) concurrently before first render.
// History logs and bulk datasets hydrate lazily on demand or after first paint.
void initStorage(undefined, undefined, { deferNonCritical: true })
  .then(() => loadVault())
  .finally(() =>
root.render(
  <React.StrictMode>
    {/* Outermost net: anything not caught by an area boundary (providers, shell). */}
    <ErrorBoundary area="SmartReq" fullscreen>
    {/* Animate UI: one place to speed up or slow down every primitive's motion (tempo). */}
    <AnimateUIProvider>
    <AppTooltipProvider>
    <ToastProvider>
      <ThemeProvider>
        <AppContextProvider>
          <WorkspaceProvider>
            <FolderSyncProvider>
            <TabsProvider>
              <LogProvider>
                <BulkProvider>
                  <App />
                </BulkProvider>
              </LogProvider>
            </TabsProvider>
            </FolderSyncProvider>
          </WorkspaceProvider>
        </AppContextProvider>
      </ThemeProvider>
    </ToastProvider>
    </AppTooltipProvider>
    </AnimateUIProvider>
    </ErrorBoundary>
  </React.StrictMode>
)
);