import { useCallback, useEffect, useRef } from 'react';
import type { ApiRequest, KeyValueItem } from '../types';
import { useToast } from '../context/ToastContext';
import { useTabs } from '../context/TabsContext';
import { useApp } from '../context/AppContext';
import { useWorkspace } from '../context/WorkspaceContext';
import { vaultVariables } from '../storage/vault';
import { resolveVariable } from '../utils/interpolation';
import {
  ShareLinkError,
  buildShareUrl,
  decodeShareLink,
  encodeShareLink,
  extractRequestVariables,
  sharePayloadFromHash,
} from '../utils/shareLink';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

const formatList = (items: string[], max = 4): string => {
  if (items.length <= max) return items.join(', ');
  return `${items.slice(0, max).join(', ')} and ${items.length - max} more`;
};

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
      let removedSecrets: string[];
      let removedScripts: string[];
      let variables: string[];
      try {
        const encoded = await encodeShareLink(request, name);
        link = buildShareUrl(encoded.payload, window.location.href);
        removedSecrets = encoded.removedSecrets;
        removedScripts = encoded.removedScripts;
        variables = encoded.variables;
      } catch (e) {
        addToast(e instanceof ShareLinkError ? e.message : 'Could not create a share link.', 'error');
        return;
      }
      const notes = [
        removedSecrets.length > 0
          ? `Removed ${plural(removedSecrets.length, 'secret value')} from the link. Stripped: ${formatList(removedSecrets)}.`
          : '',
        removedScripts.length > 0
          ? `Removed ${removedScripts.map((s) => s.toLowerCase()).join(' and ')} from the link.`
          : '',
        variables.length > 0 ? `Recipient must define ${formatList(variables.map((v) => `{{${v}}}`))}.` : '',
        request.auth?.type === 'inherit' ? 'Auth is set to inherit, so it comes from where the request is saved.' : '',
      ].filter(Boolean);

      if (canUseShareSheet()) {
        try {
          await navigator.share({ title: name, url: link });
          if (notes.length) addToast(notes.join(' '), 'info', 8000);
          return;
        } catch (e) {
          if (e instanceof DOMException && e.name === 'AbortError') return;
          // Share sheet refused (permissions, unsupported data): fall back to the clipboard.
        }
      }

      try {
        if (!navigator.clipboard?.writeText) throw new Error('no clipboard');
        await navigator.clipboard.writeText(link);
        addToast(['Share link copied.', ...notes].join(' '), 'success', notes.length ? 8000 : undefined);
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
  const { workspace, globals, activeEnvironmentId } = useWorkspace();
  const deps = useRef({ addToast, addTab, setMode, workspace, globals, activeEnvironmentId });
  deps.current = { addToast, addTab, setMode, workspace, globals, activeEnvironmentId };

  useEffect(() => {
    const handle = () => {
      const payload = sharePayloadFromHash(window.location.hash);
      if (payload === null) return;
      window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
      decodeShareLink(payload).then(
        ({ name, request }) => {
          const { addTab, setMode, addToast, workspace, globals, activeEnvironmentId } = deps.current;
          addTab(request, name);
          setMode('single');

          const activeEnv = workspace.environments.find((e) => e.id === activeEnvironmentId);
          const localVars: KeyValueItem[] = [...globals, ...(activeEnv?.variables ?? []), ...vaultVariables(false)];
          const unresolved = extractRequestVariables(request).filter((v) => resolveVariable(v, localVars).source === 'unresolved');

          const notes = [
            request.auth.type === 'inherit' ? 'Its auth is set to inherit; save it in a collection to use that auth.' : '',
            unresolved.length > 0 ? `Unresolved variables: ${formatList(unresolved.map((v) => `{{${v}}}`))}.` : '',
          ].filter(Boolean);

          addToast(
            notes.length > 0 ? `Opened a shared request. ${notes.join(' ')}` : 'Opened a shared request',
            'success',
            notes.length > 0 ? 8000 : undefined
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
