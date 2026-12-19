import { createSignal } from 'solid-js';
import { api, ApiError } from '../lib/api';
import type {
  SecretAccessNotice,
  SecretApprovalRequest,
  SecretAuditEntry,
  SecretEntry,
  UpsertSecretInput,
} from '../types';
import { announce } from './uiPrefs';

const [secretsOpen, setSecretsOpen] = createSignal(false);
const [secrets, setSecrets] = createSignal<SecretEntry[]>([]);
const [secretsKeyBackend, setSecretsKeyBackend] = createSignal<string>('');
const [secretsLocked, setSecretsLocked] = createSignal(false);
const [secretsPassphraseProtected, setSecretsPassphraseProtected] =
  createSignal(false);
const [pendingSecretApprovals, setPendingSecretApprovals] = createSignal<
  SecretApprovalRequest[]
>([]);
const [secretAccessToasts, setSecretAccessToasts] = createSignal<
  SecretAccessNotice[]
>([]);
const secretAccessTimers = new Map<string, number>();

const SECRET_ACCESS_TOAST_STORAGE_KEY = 'harbor.secretAccessToasts';

function resolveInitialSecretAccessToastsEnabled(): boolean {
  try {
    const saved = window.localStorage.getItem(SECRET_ACCESS_TOAST_STORAGE_KEY);
    if (saved === '0' || saved === 'false') return false;
  } catch {
    // Storage unavailable
  }
  return true;
}

const [secretAccessToastsEnabled, setSecretAccessToastsEnabledSignal] =
  createSignal<boolean>(resolveInitialSecretAccessToastsEnabled());

export function setSecretAccessToastsEnabled(enabled: boolean): void {
  setSecretAccessToastsEnabledSignal(enabled);
  try {
    window.localStorage.setItem(
      SECRET_ACCESS_TOAST_STORAGE_KEY,
      enabled ? '1' : '0',
    );
  } catch {
    // Storage unavailable
  }
  if (!enabled) {
    for (const timer of secretAccessTimers.values()) {
      window.clearTimeout(timer);
    }
    secretAccessTimers.clear();
    setSecretAccessToasts([]);
  }
}

export function dismissSecretAccessToast(id: string): void {
  const timer = secretAccessTimers.get(id);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    secretAccessTimers.delete(id);
  }
  setSecretAccessToasts((prev) => prev.filter((t) => t.id !== id));
}

export function pushSecretAccessToast(
  notice: Omit<SecretAccessNotice, 'id'>,
): void {
  if (!secretAccessToastsEnabled()) return;
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const entry: SecretAccessNotice = { id, ...notice };
  setSecretAccessToasts((prev) => {
    const next = [...prev, entry];
    if (next.length > 4) {
      for (const dropped of next.slice(0, next.length - 4)) {
        const timer = secretAccessTimers.get(dropped.id);
        if (timer !== undefined) {
          window.clearTimeout(timer);
          secretAccessTimers.delete(dropped.id);
        }
      }
      return next.slice(-4);
    }
    return next;
  });
  const timer = window.setTimeout(() => {
    secretAccessTimers.delete(id);
    setSecretAccessToasts((prev) => prev.filter((t) => t.id !== id));
  }, 7000);
  secretAccessTimers.set(id, timer);
}

const [secretsLoading, setSecretsLoading] = createSignal(false);
const [secretsError, setSecretsError] = createSignal<string | null>(null);
const [secretAudit, setSecretAudit] = createSignal<SecretAuditEntry[]>([]);
const [secretAuditLoading, setSecretAuditLoading] = createSignal(false);

export async function fetchSecretAudit(): Promise<void> {
  setSecretAuditLoading(true);
  try {
    const entries = await api.listSecretAudit();
    setSecretAudit(entries ?? []);
  } finally {
    setSecretAuditLoading(false);
  }
}

export function addPendingSecretApproval(req: SecretApprovalRequest): void {
  setPendingSecretApprovals((prev) =>
    prev.some((p) => p.id === req.id) ? prev : [...prev, req],
  );
}

export function removePendingSecretApproval(id: string): void {
  setPendingSecretApprovals((prev) => prev.filter((p) => p.id !== id));
}

export async function fetchSecrets(): Promise<void> {
  setSecretsLoading(true);
  setSecretsError(null);
  try {
    const res = await api.listSecrets();
    setSecrets(res.secrets ?? []);
    if (res.keyBackend) {
      setSecretsKeyBackend(res.keyBackend);
    }
    setSecretsLocked(Boolean(res.locked));
    setSecretsPassphraseProtected(Boolean(res.passphraseProtected));
  } catch (err) {
    setSecretsError(
      err instanceof Error ? err.message : 'Unable to load secrets',
    );
  } finally {
    setSecretsLoading(false);
  }
}

export async function unlockSecretsVault(passphrase: string): Promise<void> {
  await api.unlockSecrets(passphrase);
  await fetchSecrets();
  announce('Secrets vault unlocked');
}

export async function lockSecretsVault(): Promise<void> {
  await api.lockSecrets();
  await fetchSecrets();
  announce('Secrets vault locked');
}

export async function setSecretsVaultPassphrase(
  newPassphrase: string,
  currentPassphrase?: string,
): Promise<void> {
  await api.setSecretsPassphrase(newPassphrase, currentPassphrase);
  await fetchSecrets();
  announce('Updated vault passphrase');
}

export async function removeSecretsVaultPassphrase(
  currentPassphrase: string,
): Promise<void> {
  await api.removeSecretsPassphrase(currentPassphrase);
  await fetchSecrets();
  announce('Removed vault passphrase');
}

export function closeSecrets(): void {
  setSecretsOpen(false);
}

export async function addSecret(input: UpsertSecretInput): Promise<void> {
  const created = await api.createSecret(input);
  setSecrets((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
  announce(`Added secret ${created.key}`);
}

export async function updateSecret(
  id: string,
  input: UpsertSecretInput,
): Promise<void> {
  const updated = await api.updateSecret(id, input);
  setSecrets((prev) => prev.map((s) => (s.id === id ? updated : s)));
  announce(`Updated secret ${updated.key}`);
}

export async function deleteSecret(id: string): Promise<void> {
  const target = secrets().find((s) => s.id === id);
  await api.deleteSecret(id);
  setSecrets((prev) => prev.filter((s) => s.id !== id));
  if (target) announce(`Deleted secret ${target.key}`);
}

export async function toggleSecretMcp(id: string): Promise<void> {
  const target = secrets().find((s) => s.id === id);
  if (!target) return;
  const updated = await api.updateSecret(id, { allowMcp: !target.allowMcp });
  setSecrets((prev) => prev.map((s) => (s.id === id ? updated : s)));
}

export async function toggleSecretApproval(id: string): Promise<void> {
  const target = secrets().find((s) => s.id === id);
  if (!target) return;
  const updated = await api.updateSecret(id, {
    requireApproval: !target.requireApproval,
  });
  setSecrets((prev) => prev.map((s) => (s.id === id ? updated : s)));
}

export async function toggleSecretProxy(id: string): Promise<void> {
  const target = secrets().find((s) => s.id === id);
  if (!target) return;
  const updated = await api.updateSecret(id, {
    proxyOnly: !target.proxyOnly,
  });
  setSecrets((prev) => prev.map((s) => (s.id === id ? updated : s)));
}

export function resetSecretsTransientState(): void {
  for (const timer of secretAccessTimers.values()) {
    window.clearTimeout(timer);
  }
  secretAccessTimers.clear();
  setSecretAccessToasts([]);
  setPendingSecretApprovals([]);
  setSecretAudit([]);
  setSecretsError(null);
}

export async function resolveSecretApproval(
  id: string,
  decision: 'allow_once' | 'allow_session' | 'deny',
): Promise<void> {
  try {
    await api.resolveSecretApproval(id, decision);
    setPendingSecretApprovals((prev) => prev.filter((p) => p.id !== id));
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.status === 410)) {
      setPendingSecretApprovals((prev) => prev.filter((p) => p.id !== id));
      return;
    }
    announce(
      err instanceof Error
        ? `Secret approval failed: ${err.message}`
        : 'Failed to submit secret approval',
    );
    throw err;
  }
}

export async function revealSecretValue(id: string): Promise<string> {
  return api.revealSecret(id);
}

export {
  secretsOpen,
  setSecretsOpen,
  secrets,
  secretsKeyBackend,
  secretsLocked,
  secretsPassphraseProtected,
  pendingSecretApprovals,
  setPendingSecretApprovals,
  secretAccessToasts,
  secretAccessToastsEnabled,
  secretAudit,
  secretAuditLoading,
  secretsLoading,
  secretsError,
};
