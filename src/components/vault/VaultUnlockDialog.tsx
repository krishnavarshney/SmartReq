import React from 'react';
import { LockKeyhole } from 'lucide-react';
import { Modal } from '../ui/Modal';
import { useVault } from './useVault';
import { dismissUnlock } from '../../storage/vault';
import { UnlockForm } from './PassphraseForm';
import { useToast } from '../../context/ToastContext';

/** Shown when a send needs `{{vault.*}}` values while the vault is locked. */
export const VaultUnlockDialog: React.FC = () => {
  const { unlockRequested, status } = useVault();
  const { addToast } = useToast();
  return (
    <Modal
      show={unlockRequested && status === 'locked'}
      onClose={dismissUnlock}
      size="sm"
      icon={<LockKeyhole />}
      title="Unlock the vault"
      description="This request uses secrets from the vault. Unlock it, then send again."
    >
      <UnlockForm id="vault-unlock-dialog" autoFocus onUnlocked={() => addToast('Vault unlocked. Send the request again.', 'success')} />
    </Modal>
  );
};
