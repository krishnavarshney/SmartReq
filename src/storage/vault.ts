/**
 * The secrets vault: named values encrypted with a passphrase, kept apart from
 * environments and never written to the workspace folder or exports.
 *
 * Crypto: PBKDF2-SHA-256 (600,000 iterations, random 16-byte salt) derives an
 * AES-GCM-256 key; the secret values are one AES-GCM ciphertext with a fresh
 * 12-byte IV on every save. Only the ciphertext reaches IndexedDB. The derived
 * key stays in memory as a non-extractable CryptoKey and is dropped on lock,
 * after 15 idle minutes, or when the page closes.
 *
 * Secret names are stored unencrypted, so a locked vault can still say which
 * `{{vault.name}}` reference needs unlocking. Don't put secrets in names.
 *
 * Requests reference a secret as `{{vault.name}}`. Previews show it masked;
 * only the send path gets real values, and history is redacted before saving.
 */
import { readMeta, writeMeta } from './db';
import type { KeyValueItem } from '../types';

export const VAULT_PREFIX = 'vault.';
export const MASK = '••••••';
const META_KEY = 'vault';
const ITERATIONS = 600_000;
const IDLE_LOCK_MS = 15 * 60 * 1000;

interface StoredVault {
  v: 1;
  kdf: { name: 'PBKDF2'; hash: 'SHA-256'; iterations: number; salt: string };
  iv: string;
  data: string;
  names: string[];
  updatedAt: number;
}

export interface VaultSecret {
  name: string;
  value: string;
}

export type VaultStatus = 'loading' | 'none' | 'locked' | 'unlocked';

export interface VaultState {
  status: VaultStatus;
  /** Names of all secrets (known even while locked). */
  names: string[];
  /** Values, only while unlocked. */
  secrets: VaultSecret[];
  /** Set when something tried to use a locked vault; the app shows the unlock prompt. */
  unlockRequested: boolean;
}

/* ------------------------------------------------------------------ */
/* Storage (swappable for tests)                                       */
/* ------------------------------------------------------------------ */

let storage = {
  load: () => readMeta<StoredVault>(META_KEY),
  save: (v: StoredVault | undefined) => writeMeta(META_KEY, v),
};
let iterations = ITERATIONS;

/** Tests only: in-memory storage and fewer KDF iterations. */
export const __setVaultBackend = (s: typeof storage, kdfIterations = 1000) => {
  storage = s;
  iterations = kdfIterations;
  key = null;
  stored = undefined;
  state = { status: 'loading', names: [], secrets: [], unlockRequested: false };
};

/* ------------------------------------------------------------------ */
/* Crypto                                                              */
/* ------------------------------------------------------------------ */

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n));

const deriveKey = async (passphrase: string, salt: Uint8Array, iters: number) => {
  const material = await crypto.subtle.importKey('raw', enc.encode(passphrase), 'PBKDF2', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt: salt as BufferSource, iterations: iters }, material, { name: 'AES-GCM', length: 256 }, false, [
    'encrypt',
    'decrypt',
  ]);
};

const seal = async (k: CryptoKey, secrets: VaultSecret[]) => {
  const iv = random(12);
  const data = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv: iv as BufferSource }, k, enc.encode(JSON.stringify({ secrets }))));
  return { iv: b64(iv), data: b64(data) };
};

const open = async (k: CryptoKey, v: StoredVault): Promise<VaultSecret[]> => {
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(v.iv) as BufferSource }, k, unb64(v.data) as BufferSource);
  const parsed = JSON.parse(dec.decode(plain)) as { secrets?: VaultSecret[] };
  return Array.isArray(parsed.secrets) ? parsed.secrets.filter((s) => s && typeof s.name === 'string' && typeof s.value === 'string') : [];
};

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

let state: VaultState = { status: 'loading', names: [], secrets: [], unlockRequested: false };
let stored: StoredVault | undefined;
let key: CryptoKey | null = null;
let idleTimer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();

const set = (patch: Partial<VaultState>) => {
  state = { ...state, ...patch };
  listeners.forEach((l) => l());
};

export const subscribeVault = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const getVault = () => state;

const touch = () => {
  if (idleTimer) clearTimeout(idleTimer);
  if (key) idleTimer = setTimeout(lockVault, IDLE_LOCK_MS);
};

/** Read the stored vault (once at startup). */
export const loadVault = async () => {
  stored = await storage.load();
  set({ status: stored ? 'locked' : 'none', names: stored?.names ?? [], secrets: [] });
};

export const validSecretName = (name: string) => /^[A-Za-z_][\w.-]*$/.test(name);

/** Create an empty vault protected by `passphrase`, unlocked. */
export const createVault = async (passphrase: string) => {
  if (passphrase.length < 8) throw new Error('Use a passphrase of at least 8 characters.');
  const salt = random(16);
  key = await deriveKey(passphrase, salt, iterations);
  stored = { v: 1, kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: b64(salt) }, ...(await seal(key, [])), names: [], updatedAt: Date.now() };
  await storage.save(stored);
  set({ status: 'unlocked', names: [], secrets: [], unlockRequested: false });
  touch();
};

/** Unlock with the passphrase. Throws on a wrong passphrase (AES-GCM authentication fails). */
export const unlockVault = async (passphrase: string) => {
  if (!stored) throw new Error('There is no vault yet.');
  const k = await deriveKey(passphrase, unb64(stored.kdf.salt), stored.kdf.iterations);
  let secrets: VaultSecret[];
  try {
    secrets = await open(k, stored);
  } catch {
    throw new Error('Wrong passphrase.');
  }
  key = k;
  set({ status: 'unlocked', secrets, names: secrets.map((s) => s.name), unlockRequested: false });
  touch();
};

export function lockVault() {
  key = null;
  if (idleTimer) clearTimeout(idleTimer);
  if (state.status === 'unlocked') set({ status: 'locked', secrets: [] });
}

const persist = async (secrets: VaultSecret[]) => {
  if (!key || !stored) throw new Error('Unlock the vault first.');
  stored = { ...stored, ...(await seal(key, secrets)), names: secrets.map((s) => s.name), updatedAt: Date.now() };
  await storage.save(stored);
  set({ secrets, names: stored.names });
  touch();
};

/** Add or replace a secret. */
export const setSecret = async (name: string, value: string, previousName?: string) => {
  const n = name.trim();
  if (!validSecretName(n)) throw new Error('Names start with a letter or _ and use letters, digits, _, - and . only.');
  const others = state.secrets.filter((s) => s.name !== (previousName ?? n));
  if (others.some((s) => s.name.toLowerCase() === n.toLowerCase())) throw new Error(`There is already a secret called ${n}.`);
  const at = state.secrets.findIndex((s) => s.name === (previousName ?? n));
  const next = [...state.secrets];
  if (at >= 0) next[at] = { name: n, value };
  else next.push({ name: n, value });
  await persist(next);
};

export const deleteSecret = (name: string) => persist(state.secrets.filter((s) => s.name !== name));

export const changePassphrase = async (current: string, next: string) => {
  if (next.length < 8) throw new Error('Use a passphrase of at least 8 characters.');
  await unlockVault(current);
  const secrets = state.secrets;
  const salt = random(16);
  key = await deriveKey(next, salt, iterations);
  stored = { ...stored!, kdf: { name: 'PBKDF2', hash: 'SHA-256', iterations, salt: b64(salt) } };
  await persist(secrets);
};

/** Delete the vault and every secret in it. */
export const destroyVault = async () => {
  key = null;
  stored = undefined;
  await storage.save(undefined);
  set({ status: 'none', names: [], secrets: [], unlockRequested: false });
};

export const requestUnlock = () => set({ unlockRequested: true });
export const dismissUnlock = () => set({ unlockRequested: false });

/* ------------------------------------------------------------------ */
/* Use in requests                                                     */
/* ------------------------------------------------------------------ */

/** `{{vault.name}}` variables. Masked (for previews and autocomplete) unless `real`. */
export const vaultVariables = (real = false): KeyValueItem[] => {
  if (real) touch();
  if (state.status === 'unlocked') return state.secrets.map((s, i) => ({ id: -5000 - i, key: `${VAULT_PREFIX}${s.name}`, value: real ? s.value : MASK, enabled: true }));
  return [];
};

const REF = /\{\{\s*vault\.([^{}\s]+)\s*\}\}/gi;

/** Vault names a request (or anything JSON-like) references. */
export const vaultReferences = (value: unknown): string[] => {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
  return [...new Set([...text.matchAll(REF)].map((m) => m[1]))];
};

/**
 * Before sending: true when the request can go out. When it references the vault
 * and the vault is locked, asks for the passphrase and returns false.
 */
export const ensureVaultFor = (value: unknown): boolean => {
  if (state.status === 'unlocked' || !vaultReferences(value).length) return true;
  if (state.status === 'locked') {
    requestUnlock();
    return false;
  }
  return true; // no vault: the reference stays unresolved and the usual warning applies
};

const isPlain = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && (Object.getPrototypeOf(v) === Object.prototype || Array.isArray(v));

/** Replace vault values with a mask anywhere in strings of a plain object tree (history, saved responses). */
export const redactVault = <T>(value: T): T => {
  const values = state.secrets.map((s) => s.value).filter((v) => v.length >= 4).sort((a, b) => b.length - a.length);
  if (!values.length) return value;
  const scrub = (s: string) => values.reduce((acc, v) => (acc.includes(v) ? acc.split(v).join(MASK) : acc), s);
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return scrub(v);
    if (Array.isArray(v)) return v.map(walk);
    if (isPlain(v)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v; // FormData, Blob and the like are left alone
  };
  return walk(value) as T;
};
