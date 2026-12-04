import { useCallback, useEffect, useRef } from 'react';
import type { ApiRequest } from '../types';
import { useToast } from '../context/ToastContext';
import { useTabs } from '../context/TabsContext';
import { useApp } from '../context/AppContext';
import { ShareLinkError, buildShareUrl, decodeShareLink, encodeShareLink, sharePayloadFromHash } from '../utils/shareLink';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** Phones get the system share sheet; everything else copies to the clipboard. */
const canUseShareSheet = () =>
  typeof navigator !== 'undefined' &&
  typeof navigator.share === 'function' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(pointer: coarse)').matches;

/** Returns `share(request, name)`: builds a secret-free link and shares or copies it. */
export const useShareRequest = () => {
  const { addToast } = useToast();

  return useCallback(
    async (request: ApiRequest, name: string) => {
      let link: string;
      let removed: string[];
      try {
        const encoded = await encodeShareLink(request, name);
        link = buildShareUrl(encoded.payload, window.location.href);
        removed = encoded.removed;
      } catch (e) {
        addToast(e instanceof ShareLinkError ? e.message : 'Could not create a share link.', 'error');
        return;
      }
      const notes = [
        removed.length > 0 ? `Removed ${plural(removed.length, 'secret value')} from the link.` : '',
        request.auth?.type === 'inherit' ? 'Auth is set to inherit, so it comes from where the request is saved.' : '',
      ].filter(Boolean);

      if (canUseShareSheet()) {
        try {
          await navigator.share({ title: name, url: link });
          if (notes.length) addToast(notes.join(' '), 'info', 6000);
          return;
        } catch (e) {
          if (e instanceof DOMException && e.name === 'AbortError') return;
          // Share sheet refused (permissions, unsupported data): fall back to the clipboard.
        }
      }

      try {
        if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
        await navigator.clipboard.writeText(link);
        addToast(['Share link copied.', ...notes].join(' '), 'success', notes.length ? 6000 : undefined);
      } catch {
        addToast('Could not copy the share link to the clipboard.', 'error');
      }
    },
    [addToast]
  );
};

/**
 * Opens `#share=` links: on load and when the fragment changes (a link pasted into a
 * tab that already runs the app). The fragment is cleared right away so a reload never
 * reopens it. A shared request opens in a new tab and is never sent automatically.
 */
export const useOpenSharedLink = () => {
  const { addToast } = useToast();
  const { addTab } = useTabs();
  const { setMode } = useApp();
  const deps = useRef({ addToast, addTab, setMode });
  deps.current = { addToast, addTab, setMode };

  useEffect(() => {
    const handle = () => {
      const payload = sharePayloadFromHash(window.location.hash);
      if (payload === null) return;
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      decodeShareLink(payload).then(
        ({ name, request }) => {
          const { addTab, setMode, addToast } = deps.current;
          addTab(request, name);
          setMode('single');
          addToast(
            request.auth.type === 'inherit'
              ? 'Opened a shared request. Its auth is set to inherit; save it in a collection to use that auth.'
              : 'Opened a shared request',
            'success'
          );
        },
        (e) => deps.current.addToast(e instanceof ShareLinkError ? e.message : 'Could not open this share link.', 'error')
      );
    };
    handle();
    window.addEventListener('hashchange', handle);
    return () => window.removeEventListener('hashchange', handle);
  }, []);
};
