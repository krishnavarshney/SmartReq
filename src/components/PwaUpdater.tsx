import { useEffect } from 'react';
import { toast } from 'sonner';

/**
 * Registers the service worker (production builds only) and offers updates
 * instead of forcing them: a new version waits until the user chooses to reload,
 * so an in-flight request or bulk run is never interrupted.
 */
export const PwaUpdater: React.FC = () => {
  useEffect(() => {
    if (!import.meta.env.PROD || !('serviceWorker' in navigator)) return;
    let cancelled = false;
    void import('virtual:pwa-register').then(({ registerSW }) => {
      if (cancelled) return;
      const updateSW = registerSW({
        onNeedRefresh() {
          toast.info('A new version of SmartReq is available.', {
            id: 'pwa-update',
            duration: Infinity,
            action: { label: 'Reload', onClick: () => void updateSW(true) },
          });
        },
        onOfflineReady() {
          toast.success('SmartReq is ready to work offline.', { id: 'pwa-offline' });
        },
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);
  return null;
};
