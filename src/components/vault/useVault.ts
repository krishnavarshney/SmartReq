import { useSyncExternalStore } from 'react';
import { getVault, subscribeVault } from '../../storage/vault';

export const useVault = () => useSyncExternalStore(subscribeVault, getVault);
