import { useMemo } from 'react';
import { useWorkspace } from '../../context/WorkspaceContext';

/** `Select` can't hold null, so "no environment" gets a value of its own. */
export const NO_ENVIRONMENT = 'none:';
export const toValue = (id: string | null) => id ?? NO_ENVIRONMENT;
export const fromValue = (value: string) => (value === NO_ENVIRONMENT ? null : value);

export const useEnvironmentNames = () => {
  const { environments } = useWorkspace();
  return useMemo(() => {
    const options: { id: string | null; name: string; isProtected: boolean }[] = [
      ...environments.map((e) => ({ id: e.id, name: e.name, isProtected: !!e.protected })),
      { id: null, name: 'No environment', isProtected: false },
    ];
    return { options, nameOf: (id: string | null) => options.find((o) => o.id === id)?.name ?? 'Deleted environment' };
  }, [environments]);
};
