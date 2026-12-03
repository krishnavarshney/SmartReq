import React from 'react';
import ReactDOM from 'react-dom/client';
import { MotionConfig } from 'framer-motion';
import App from './src/App';
import { ToastProvider } from './src/context/ToastContext';
import './src/styles/index.css';
import { ThemeProvider } from './src/context/ThemeContext';
import { AppContextProvider } from './src/context/AppContext';
import { WorkspaceProvider } from './src/context/WorkspaceContext';
import { TabsProvider } from './src/context/TabsContext';
import { LogProvider } from './src/context/LogContext';
import { BulkProvider } from './src/context/BulkContext';


const rootElement = document.getElementById('root');
if (!rootElement) {
  throw new Error("Could not find root element to mount to");
}

const root = ReactDOM.createRoot(rootElement);
root.render(
  <React.StrictMode>
    {/* Honor the OS reduced-motion setting for Framer Motion springs and layout animations. */}
    <MotionConfig reducedMotion="user">
    <ToastProvider>
      <ThemeProvider>
        <AppContextProvider>
          <WorkspaceProvider>
            <TabsProvider>
              <LogProvider>
                <BulkProvider>
                  <App />
                </BulkProvider>
              </LogProvider>
            </TabsProvider>
          </WorkspaceProvider>
        </AppContextProvider>
      </ThemeProvider>
    </ToastProvider>
    </MotionConfig>
  </React.StrictMode>
);