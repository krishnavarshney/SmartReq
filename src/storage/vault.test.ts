import { beforeEach, describe, expect, it } from 'vitest';
import {
  __setVaultBackend,
  changePassphrase,
  createVault,
  deleteSecret,
  destroyVault,
  ensureVaultFor,
  getVault,
  loadVault,
  lockVault,
  MASK,
  redactVault,
  setSecret,
  unlockVault,
  vaultReferences,
  vaultVariables,
} from './vault';

let disk: unknown;
beforeEach(async () => {
  disk = undefined;
  __setVaultBackend({ load: async () => disk as never, save: async (v) => void (disk = v && structuredClone(v)) });
  await loadVault();
});

describe('vault', () => {
  it('starts empty, then encrypts what it stores', async () => {
    expect(getVault().status).toBe('none');
    await createVault('correct horse');
    await setSecret('apiToken', 'sk-live-123456');
    const text = JSON.stringify(disk);
    expect(text).not.toContain('sk-live-123456');
    expect(text).toContain('apiToken'); // names are readable by design
    expect((disk as { kdf: { name: string } }).kdf.name).toBe('PBKDF2');
  });

  it('unlocks with the right passphrase only', async () => {
    await createVault('correct horse');
    await setSecret('apiToken', 'sk-live-123456');
    lockVault();
    await loadVault();
    expect(getVault()).toMatchObject({ status: 'locked', names: ['apiToken'], secrets: [] });
    await expect(unlockVault('wrong horse')).rejects.toThrow('Wrong passphrase.');
    await unlockVault('correct horse');
    expect(getVault().secrets).toEqual([{ name: 'apiToken', value: 'sk-live-123456' }]);
  });

  it('gives masked variables to previews and real ones to the send path', async () => {
    await createVault('correct horse');
    await setSecret('apiToken', 'sk-live-123456');
    expect(vaultVariables()).toMatchObject([{ key: 'vault.apiToken', value: MASK }]);
    expect(vaultVariables(true)).toMatchObject([{ key: 'vault.apiToken', value: 'sk-live-123456' }]);
    lockVault();
    expect(vaultVariables(true)).toEqual([]);
  });

  it('asks to unlock before sending a request that needs it', async () => {
    await createVault('correct horse');
    await setSecret('t', 'value-1');
    const request = { headers: [{ key: 'Authorization', value: 'Bearer {{ vault.t }}' }] };
    expect(vaultReferences(request)).toEqual(['t']);
    expect(ensureVaultFor(request)).toBe(true);
    lockVault();
    expect(ensureVaultFor({ url: 'https://x' })).toBe(true);
    expect(ensureVaultFor(request)).toBe(false);
    expect(getVault().unlockRequested).toBe(true);
  });

  it('redacts secret values from history but leaves other objects alone', async () => {
    await createVault('correct horse');
    await setSecret('t', 'sk-live-123456');
    const form = new FormData();
    const log = { request: { headers: [{ value: 'Bearer sk-live-123456' }], body: form }, response: { body: { echoed: 'x sk-live-123456 y' } } };
    const out = redactVault(log);
    expect(out.request.headers[0].value).toBe(`Bearer ${MASK}`);
    expect(out.response.body.echoed).toBe(`x ${MASK} y`);
    expect(out.request.body).toBe(form);
  });

  it('renames, rejects duplicates and deletes', async () => {
    await createVault('correct horse');
    await setSecret('a', '1111');
    await setSecret('b', '2222');
    await expect(setSecret('A', 'x')).rejects.toThrow(/already/);
    await expect(setSecret('bad name', 'x')).rejects.toThrow(/Names start/);
    await setSecret('c', '3333', 'a');
    expect(getVault().names).toEqual(['c', 'b']);
    await deleteSecret('b');
    expect(getVault().names).toEqual(['c']);
  });

  it('changes the passphrase and can be destroyed', async () => {
    await createVault('correct horse');
    await setSecret('a', '1111');
    await expect(changePassphrase('nope nope', 'new passphrase')).rejects.toThrow('Wrong passphrase.');
    await changePassphrase('correct horse', 'new passphrase');
    lockVault();
    await expect(unlockVault('correct horse')).rejects.toThrow();
    await unlockVault('new passphrase');
    expect(getVault().secrets[0].value).toBe('1111');
    await destroyVault();
    expect(disk).toBeUndefined();
    expect(getVault().status).toBe('none');
  });
});
