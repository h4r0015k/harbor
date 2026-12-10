import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { isMockMode } from '../lib/api';
import {
  addSecret,
  closeSecrets,
  deleteSecret,
  fetchSecrets,
  lockSecretsVault,
  removeSecretsVaultPassphrase,
  revealSecretValue,
  secrets,
  secretsError,
  secretsKeyBackend,
  secretsLoading,
  secretsLocked,
  secretsPassphraseProtected,
  setSecretsVaultPassphrase,
  toggleSecretApproval,
  toggleSecretMcp,
  toggleSecretProxy,
  unlockSecretsVault,
  updateSecret,
} from '../store/harborStore';
import type { SecretEntry } from '../types';
import {
  IconCheck,
  IconCopy,
  IconExternal,
  IconEye,
  IconEyeOff,
  IconKey,
  IconLock,
  IconPencil,
  IconPlus,
  IconShield,
  IconTrash,
  IconUnlock,
  IconX,
} from './Icons';

const DEFAULT_ENV_SUGGESTIONS = ['dev3', 'dev1', 'staging', 'local'];

function formatSecretKeyInput(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function safeHttpUrl(raw?: string): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.toString();
    }
  } catch {
    // Not a valid http(s) URL
  }
  return null;
}

function formatUrlLabel(raw: string): string {
  try {
    const u = new URL(raw);
    const path = u.pathname === '/' ? '' : u.pathname;
    return `${u.host}${path}`;
  } catch {
    return raw;
  }
}

function formatRelativeTime(raw?: string): string {
  if (!raw) return '';
  const ts = Date.parse(raw);
  if (Number.isNaN(ts)) return raw;
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 45) return 'just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString(undefined, {
    month: 'short',
    day: 'numeric',
  });
}

export function SecretsView() {
  const [envFilter, setEnvFilter] = createSignal<string>('all');
  const [query, setQuery] = createSignal('');

  // Inline add / edit form state
  const [formOpen, setFormOpen] = createSignal(false);
  const [editingId, setEditingId] = createSignal<string | null>(null);
  const [formKey, setFormKey] = createSignal('');
  const [formEnv, setFormEnv] = createSignal('dev3');
  const [formUsername, setFormUsername] = createSignal('');
  const [formValue, setFormValue] = createSignal('');
  const [formShowValue, setFormShowValue] = createSignal(false);
  const [formUrl, setFormUrl] = createSignal('');
  const [formDesc, setFormDesc] = createSignal('');
  const [formAllowMcp, setFormAllowMcp] = createSignal(true);
  const [formRequireApproval, setFormRequireApproval] = createSignal(false);
  const [formProxyOnly, setFormProxyOnly] = createSignal(false);
  const [formError, setFormError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);

  // Per-row reveal, copy & 2-click delete state
  const [revealedValues, setRevealedValues] = createSignal<
    Record<string, string>
  >({});
  const [copiedTarget, setCopiedTarget] = createSignal<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = createSignal<string | null>(
    null,
  );

  // Unlock / passphrase panel state
  const [unlockPass, setUnlockPass] = createSignal('');
  const [showUnlockPass, setShowUnlockPass] = createSignal(false);
  const [unlocking, setUnlocking] = createSignal(false);
  const [unlockError, setUnlockError] = createSignal<string | null>(null);

  const [passPanelOpen, setPassPanelOpen] = createSignal(false);
  const [passMode, setPassMode] = createSignal<'set' | 'remove'>('set');
  const [curPass, setCurPass] = createSignal('');
  const [newPass, setNewPass] = createSignal('');
  const [confirmPass, setConfirmPass] = createSignal('');
  const [passBusy, setPassBusy] = createSignal(false);
  const [passError, setPassError] = createSignal<string | null>(null);

  createEffect(() => {
    if (secretsLocked()) {
      setRevealedValues({});
      setFormOpen(false);
      setEditingId(null);
      setPassPanelOpen(false);
    }
  });

  let copyTimer: number | undefined;
  onCleanup(() => {
    if (copyTimer) window.clearTimeout(copyTimer);
    setRevealedValues({});
  });

  const envOptions = createMemo(() => {
    const envs = new Set<string>();
    for (const item of secrets()) {
      if (item.env) envs.add(item.env);
    }
    return ['all', ...Array.from(envs).sort()];
  });

  const envCounts = createMemo(() => {
    const counts: Record<string, number> = { all: secrets().length };
    for (const item of secrets()) {
      counts[item.env] = (counts[item.env] ?? 0) + 1;
    }
    return counts;
  });

  const mcpEnabledCount = createMemo(
    () => secrets().filter((s) => s.allowMcp).length,
  );

  const filteredSecrets = createMemo(() => {
    const env = envFilter();
    const q = query().trim().toLowerCase();
    return secrets().filter((item) => {
      if (env !== 'all' && item.env !== env) return false;
      if (!q) return true;
      return (
        item.key.toLowerCase().includes(q) ||
        item.env.toLowerCase().includes(q) ||
        (item.username ?? '').toLowerCase().includes(q) ||
        (item.url ?? '').toLowerCase().includes(q) ||
        (item.description ?? '').toLowerCase().includes(q)
      );
    });
  });

  const openAddForm = () => {
    const defaultEnv = envFilter() !== 'all' ? envFilter() : 'dev3';
    setEditingId(null);
    setFormKey('');
    setFormEnv(defaultEnv);
    setFormUsername('');
    setFormValue('');
    setFormShowValue(false);
    setFormUrl('');
    setFormDesc('');
    setFormAllowMcp(true);
    setFormRequireApproval(false);
    setFormProxyOnly(false);
    setFormError(null);
    setFormOpen(true);
  };

  const openEditForm = (entry: SecretEntry) => {
    setEditingId(entry.id);
    setFormKey(entry.key);
    setFormEnv(entry.env);
    setFormUsername(entry.username ?? '');
    setFormValue('');
    setFormShowValue(false);
    setFormUrl(entry.url ?? '');
    setFormDesc(entry.description ?? '');
    setFormAllowMcp(entry.allowMcp);
    setFormRequireApproval(Boolean(entry.requireApproval));
    setFormProxyOnly(Boolean(entry.proxyOnly));
    setFormError(null);
    setFormOpen(true);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditingId(null);
    setFormError(null);
  };

  const handleSave = async (e: SubmitEvent) => {
    e.preventDefault();
    const normalizedKey = formatSecretKeyInput(formKey());
    if (!normalizedKey) {
      setFormError('Secret key is required (e.g. DEV3_TEST_CUSTOMER).');
      return;
    }
    const currentEditingId = editingId();
    const duplicate = secrets().find(
      (s) => s.key === normalizedKey && s.id !== currentEditingId,
    );
    if (duplicate) {
      setFormError(`Secret key ${normalizedKey} already exists.`);
      return;
    }
    const rawValue = formValue().trim();
    if (!currentEditingId && !rawValue) {
      setFormError('Password / value is required when creating a secret.');
      return;
    }
    const wantProxy = formAllowMcp() && formProxyOnly();
    if (wantProxy && !safeHttpUrl(formUrl())) {
      setFormError(
        'Add an http:// or https:// URL so Proxy mode knows which host is allowed.',
      );
      return;
    }

    setSaving(true);
    setFormError(null);
    try {
      const payload = {
        key: normalizedKey,
        value: rawValue || undefined,
        env: formEnv().trim().toLowerCase() || 'dev',
        username: formUsername().trim(),
        url: formUrl().trim(),
        description: formDesc().trim(),
        allowMcp: formAllowMcp(),
        requireApproval: formRequireApproval(),
        proxyOnly: wantProxy,
      };
      if (currentEditingId) {
        await updateSecret(currentEditingId, payload);
        if (rawValue && revealedValues()[currentEditingId] !== undefined) {
          setRevealedValues((prev) => ({
            ...prev,
            [currentEditingId]: rawValue,
          }));
        }
      } else {
        await addSecret(payload);
      }
      closeForm();
    } catch (err) {
      setFormError(
        err instanceof Error ? err.message : 'Unable to save secret',
      );
    } finally {
      setSaving(false);
    }
  };

  const handleToggleReveal = async (id: string) => {
    const current = revealedValues()[id];
    if (current !== undefined) {
      setRevealedValues((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      return;
    }
    const val = await revealSecretValue(id);
    setRevealedValues((prev) => ({ ...prev, [id]: val }));
  };

  const markCopied = (targetKey: string) => {
    setCopiedTarget(targetKey);
    if (copyTimer) window.clearTimeout(copyTimer);
    copyTimer = window.setTimeout(() => setCopiedTarget(null), 1500);
  };

  const handleCopyText = async (targetKey: string, text: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      markCopied(targetKey);
    } catch {
      // Clipboard unavailable
    }
  };

  const handleCopySecret = async (id: string) => {
    const val = revealedValues()[id] ?? (await revealSecretValue(id));
    await handleCopyText(`val:${id}`, val);
  };

  const handleDelete = async (id: string) => {
    if (confirmDeleteId() !== id) {
      setConfirmDeleteId(id);
      return;
    }
    setConfirmDeleteId(null);
    setRevealedValues((prev) => {
      const next = { ...prev };
      delete next[id];
      return next;
    });
    if (editingId() === id) {
      closeForm();
    }
    await deleteSecret(id);
  };

  const openPassphrasePanel = () => {
    setPassMode('set');
    setCurPass('');
    setNewPass('');
    setConfirmPass('');
    setPassError(null);
    setPassPanelOpen(true);
  };

  const handleUnlockSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (!unlockPass() || unlocking()) return;
    setUnlocking(true);
    setUnlockError(null);
    try {
      await unlockSecretsVault(unlockPass());
      setUnlockPass('');
      setShowUnlockPass(false);
    } catch (err) {
      setUnlockError(
        err instanceof Error ? err.message : 'Invalid passphrase',
      );
    } finally {
      setUnlocking(false);
    }
  };

  const handleLockClick = async () => {
    setRevealedValues({});
    closeForm();
    setPassPanelOpen(false);
    await lockSecretsVault();
  };

  const handlePassphraseSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (passBusy()) return;
    setPassError(null);

    if (passMode() === 'remove') {
      if (!curPass()) {
        setPassError('Enter your current passphrase to remove protection.');
        return;
      }
      setPassBusy(true);
      try {
        await removeSecretsVaultPassphrase(curPass());
        setCurPass('');
        setPassPanelOpen(false);
      } catch (err) {
        setPassError(
          err instanceof Error ? err.message : 'Failed to remove passphrase',
        );
      } finally {
        setPassBusy(false);
      }
      return;
    }

    if (secretsPassphraseProtected() && !curPass()) {
      setPassError('Enter your current passphrase.');
      return;
    }
    if (newPass().length < 8) {
      setPassError('Passphrase must be at least 8 characters.');
      return;
    }
    if (newPass() !== confirmPass()) {
      setPassError('Passphrases do not match.');
      return;
    }

    setPassBusy(true);
    try {
      await setSecretsVaultPassphrase(
        newPass(),
        secretsPassphraseProtected() ? curPass() : undefined,
      );
      setCurPass('');
      setNewPass('');
      setConfirmPass('');
      setPassPanelOpen(false);
    } catch (err) {
      setPassError(
        err instanceof Error ? err.message : 'Failed to set passphrase',
      );
    } finally {
      setPassBusy(false);
    }
  };

  const backendBadge = () => {
    const backend = secretsKeyBackend();
    if (secretsPassphraseProtected() || backend === 'passphrase') {
      return {
        label: 'Argon2id · Passphrase',
        cls: 'border-ok-border bg-ok-bg text-ok',
      };
    }
    if (backend === 'keyring') {
      return {
        label: 'OS Keyring',
        cls: 'border-border-strong bg-surface-2 text-fg-muted',
      };
    }
    if (backend === 'env') {
      return {
        label: 'Env Key',
        cls: 'border-border-strong bg-surface-2 text-fg-muted',
      };
    }
    if (backend === 'keyfile') {
      return {
        label: 'Keyfile on disk',
        cls: 'border-warn-border bg-warn-bg text-warn',
      };
    }
    return {
      label: backend && backend !== 'preview' ? backend : 'AES-256-GCM',
      cls: 'border-border bg-surface-2 text-fg-subtle',
    };
  };

  return (
    <div class="flex h-full flex-col bg-canvas">
      {/* 40px Header */}
      <div class="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-4">
        <div class="flex items-center gap-2.5 min-w-0">
          <IconKey class="h-3.5 w-3.5 shrink-0 text-accent" />
          <span class="text-[13px] font-semibold text-fg">Secrets</span>
          <span
            class={`hidden sm:inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono-code text-[10px] ${backendBadge().cls}`}
          >
            {backendBadge().label}
          </span>
          <Show when={isMockMode()}>
            <span class="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono-code text-[10px] text-fg-subtle">
              preview
            </span>
          </Show>
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <Show when={!isMockMode() && secretsPassphraseProtected() && !secretsLocked()}>
            <button
              type="button"
              onClick={() => void handleLockClick()}
              title="Wipe decrypted secrets from memory and lock vault"
              class="inline-flex h-6 items-center gap-1 rounded border border-border bg-canvas px-2 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
            >
              <IconLock class="h-3 w-3" />
              <span>Lock</span>
            </button>
          </Show>
          <Show when={!isMockMode() && !secretsLocked()}>
            <button
              type="button"
              onClick={() =>
                passPanelOpen() ? setPassPanelOpen(false) : openPassphrasePanel()
              }
              title={
                secretsPassphraseProtected()
                  ? 'Change or remove Argon2id passphrase'
                  : 'Protect vault with an Argon2id master passphrase'
              }
              class="inline-flex h-6 items-center gap-1 rounded border border-border bg-canvas px-2 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
            >
              <IconShield class="h-3 w-3" />
              <span>
                {secretsPassphraseProtected() ? 'Passphrase' : 'Set Passphrase'}
              </span>
            </button>
          </Show>
          <Show when={!secretsLocked()}>
            <button
              type="button"
              onClick={() =>
                formOpen() && !editingId() ? closeForm() : openAddForm()
              }
              class="inline-flex h-6 items-center gap-1 rounded border border-border-strong bg-surface-2 px-2 text-2xs font-medium text-fg hover:bg-surface-2/80 transition cursor-pointer"
            >
              <IconPlus class="h-3 w-3" />
              <span>Add secret</span>
            </button>
          </Show>
          <button
            type="button"
            onClick={() => closeSecrets()}
            class="inline-flex h-6 items-center gap-1.5 rounded border border-border bg-canvas px-2 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
          >
            <span>Workbench</span>
            <kbd class="font-mono-code text-[10px] text-fg-subtle">Esc</kbd>
          </button>
        </div>
      </div>

      {/* Centered Body */}
      <div class="flex-1 overflow-y-auto select-text">
        <div class="mx-auto max-w-[1100px] px-5 py-5 space-y-4">
          <Show when={secretsError()}>
            {(err) => (
              <div class="flex items-center justify-between gap-2 rounded-md border border-danger-border bg-danger-bg/60 px-3.5 py-2 text-xs text-danger">
                <span class="min-w-0 truncate">{err()}</span>
                <button
                  type="button"
                  onClick={() => void fetchSecrets()}
                  class="shrink-0 rounded border border-danger-border px-2 py-0.5 text-2xs hover:bg-canvas transition cursor-pointer"
                >
                  Retry
                </button>
              </div>
            )}
          </Show>

          <Show
            when={!secretsLocked()}
            fallback={
              <div class="mx-auto max-w-md py-10">
                <form
                  onSubmit={(e) => void handleUnlockSubmit(e)}
                  class="rounded-xl border border-border-strong bg-surface p-6 space-y-4 shadow-lg"
                >
                  <div class="flex items-start gap-3">
                    <div class="flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-border-strong bg-canvas text-accent">
                      <IconLock class="h-4 w-4" />
                    </div>
                    <div class="space-y-1">
                      <h2 class="text-sm font-semibold text-fg">
                        Secrets Vault Locked
                      </h2>
                      <p class="text-xs text-fg-muted">
                        Protected with Argon2id + AES-256-GCM. Unlock to view secrets or share MCP credentials with Claude.
                      </p>
                    </div>
                  </div>

                  <div class="space-y-1.5">
                    <label class="block text-[11px] font-medium text-fg-muted">
                      Master Passphrase
                    </label>
                    <div class="relative">
                      <input
                        type={showUnlockPass() ? 'text' : 'password'}
                        value={unlockPass()}
                        onInput={(e) => setUnlockPass(e.currentTarget.value)}
                        placeholder="Enter vault passphrase"
                        autocomplete="current-password"
                        autofocus
                        class="h-9 w-full rounded-md border border-border-strong bg-canvas px-3 pr-9 font-mono-code text-xs text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
                      />
                      <button
                        type="button"
                        onClick={() => setShowUnlockPass((v) => !v)}
                        aria-label={
                          showUnlockPass() ? 'Hide passphrase' : 'Show passphrase'
                        }
                        class="absolute right-2.5 top-1/2 -translate-y-1/2 text-fg-subtle hover:text-fg cursor-pointer"
                      >
                        <Show
                          when={showUnlockPass()}
                          fallback={<IconEye class="h-3.5 w-3.5" />}
                        >
                          <IconEyeOff class="h-3.5 w-3.5" />
                        </Show>
                      </button>
                    </div>
                  </div>

                  <Show when={unlockError()}>
                    {(err) => (
                      <div class="rounded border border-danger-border bg-danger-bg/60 px-2.5 py-1.5 text-xs text-danger">
                        {err()}
                      </div>
                    )}
                  </Show>

                  <button
                    type="submit"
                    disabled={unlocking() || !unlockPass()}
                    class="inline-flex h-9 w-full items-center justify-center gap-1.5 rounded-md bg-primary-bg px-3 text-xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-50 transition cursor-pointer"
                  >
                    <IconUnlock class="h-3.5 w-3.5" />
                    <span>{unlocking() ? 'Unlocking…' : 'Unlock Vault'}</span>
                  </button>
                </form>
              </div>
            }
          >
            {/* Keyfile Upgrade Prompt */}
            <Show
              when={
                !isMockMode() &&
                !secretsPassphraseProtected() &&
                secretsKeyBackend() === 'keyfile' &&
                !passPanelOpen()
              }
            >
              <div class="flex flex-wrap items-center justify-between gap-2.5 rounded-md border border-warn-border/60 bg-warn-bg/50 px-3.5 py-2.5 text-xs">
                <div class="flex items-center gap-2 text-fg-muted min-w-0">
                  <IconShield class="h-3.5 w-3.5 shrink-0 text-warn" />
                  <span>
                    Master key is currently stored unencrypted on disk (<code class="font-mono-code text-fg">secrets.key</code>). Set an Argon2id passphrase to remove the keyfile and require unlock on restart.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={openPassphrasePanel}
                  class="shrink-0 rounded border border-border-strong bg-surface px-2.5 py-1 text-2xs font-medium text-fg hover:bg-surface-2 transition cursor-pointer"
                >
                  Enable passphrase
                </button>
              </div>
            </Show>

            {/* Passphrase Settings Panel */}
            <Show when={passPanelOpen()}>
              <form
                onSubmit={(e) => void handlePassphraseSubmit(e)}
                class="rounded-md border border-border-strong bg-surface p-3.5 space-y-3"
              >
                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-2">
                    <IconShield class="h-3.5 w-3.5 text-accent" />
                    <span class="text-xs font-semibold text-fg">
                      {secretsPassphraseProtected()
                        ? 'Manage Argon2id Vault Passphrase'
                        : 'Set Argon2id Master Passphrase'}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setPassPanelOpen(false)}
                    aria-label="Close passphrase panel"
                    class="text-fg-subtle hover:text-fg cursor-pointer"
                  >
                    <IconX class="h-3.5 w-3.5" />
                  </button>
                </div>

                <Show when={secretsPassphraseProtected()}>
                  <div class="flex items-center gap-1.5 text-2xs">
                    <button
                      type="button"
                      onClick={() => {
                        setPassMode('set');
                        setPassError(null);
                      }}
                      class={`rounded px-2 py-1 font-medium transition cursor-pointer ${
                        passMode() === 'set'
                          ? 'bg-surface-2 text-fg border border-border-strong'
                          : 'text-fg-muted hover:text-fg'
                      }`}
                    >
                      Change passphrase
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setPassMode('remove');
                        setPassError(null);
                      }}
                      class={`rounded px-2 py-1 font-medium transition cursor-pointer ${
                        passMode() === 'remove'
                          ? 'bg-danger-bg text-danger border border-danger-border'
                          : 'text-fg-muted hover:text-fg'
                      }`}
                    >
                      Disable passphrase
                    </button>
                  </div>
                </Show>

                <div class="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                  <Show when={secretsPassphraseProtected()}>
                    <div>
                      <label class="block text-[11px] font-medium text-fg-muted mb-1">
                        Current Passphrase
                      </label>
                      <input
                        type="password"
                        value={curPass()}
                        onInput={(e) => setCurPass(e.currentTarget.value)}
                        placeholder="Current passphrase"
                        autocomplete="current-password"
                        class="h-8 w-full rounded border border-border bg-canvas px-2.5 font-mono-code text-xs text-fg focus:border-border-strong focus:outline-none"
                      />
                    </div>
                  </Show>
                  <Show when={passMode() === 'set'}>
                    <div>
                      <label class="block text-[11px] font-medium text-fg-muted mb-1">
                        New Passphrase (min 8 chars)
                      </label>
                      <input
                        type="password"
                        value={newPass()}
                        onInput={(e) => setNewPass(e.currentTarget.value)}
                        placeholder="At least 8 characters"
                        autocomplete="new-password"
                        class="h-8 w-full rounded border border-border bg-canvas px-2.5 font-mono-code text-xs text-fg focus:border-border-strong focus:outline-none"
                      />
                    </div>
                    <div>
                      <label class="block text-[11px] font-medium text-fg-muted mb-1">
                        Confirm Passphrase
                      </label>
                      <input
                        type="password"
                        value={confirmPass()}
                        onInput={(e) => setConfirmPass(e.currentTarget.value)}
                        placeholder="Repeat passphrase"
                        autocomplete="new-password"
                        class="h-8 w-full rounded border border-border bg-canvas px-2.5 font-mono-code text-xs text-fg focus:border-border-strong focus:outline-none"
                      />
                    </div>
                  </Show>
                </div>

                <Show when={passError()}>
                  {(err) => (
                    <div class="rounded border border-danger-border bg-danger-bg/60 px-2.5 py-1.5 text-xs text-danger">
                      {err()}
                    </div>
                  )}
                </Show>

                <div class="flex flex-wrap items-center justify-between gap-2 text-2xs text-fg-subtle">
                  <span>
                    {passMode() === 'remove'
                      ? 'Removing the passphrase stores a local master key on disk/keyring for automatic unlock.'
                      : 'Secrets are re-encrypted with Argon2id (64 MiB), secrets.key is shredded, and the vault cannot be recovered if you forget the passphrase.'}
                  </span>
                  <div class="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => setPassPanelOpen(false)}
                      class="h-7 rounded border border-border px-2.5 text-fg-muted hover:text-fg cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={passBusy()}
                      class={`h-7 rounded px-3 font-semibold transition cursor-pointer ${
                        passMode() === 'remove'
                          ? 'bg-danger-bg border border-danger-border text-danger hover:opacity-90'
                          : 'bg-primary-bg text-primary-fg hover:bg-primary-hover'
                      }`}
                    >
                      {passBusy()
                        ? 'Saving…'
                        : passMode() === 'remove'
                          ? 'Disable Passphrase'
                          : 'Encrypt with Passphrase'}
                    </button>
                  </div>
                </div>
              </form>
            </Show>

          {/* Filter Bar */}
          <div class="flex flex-wrap items-center justify-between gap-2.5">
            <div class="flex flex-wrap items-center gap-1">
              <For each={envOptions()}>
                {(env) => {
                  const active = () => envFilter() === env;
                  const count = () => envCounts()[env] ?? 0;
                  return (
                    <button
                      type="button"
                      onClick={() => setEnvFilter(env)}
                      class={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                        active()
                          ? 'border border-border-strong bg-surface-2 text-fg'
                          : 'border border-transparent text-fg-muted hover:bg-surface-2/50 hover:text-fg'
                      }`}
                    >
                      <span class={env === 'all' ? '' : 'font-mono-code'}>
                        {env === 'all' ? 'All' : env}
                      </span>
                      <span class="font-mono-code text-[11px] tabular-nums text-fg-subtle">
                        {count()}
                      </span>
                    </button>
                  );
                }}
              </For>
            </div>

            <div class="flex items-center gap-3">
              <span class="hidden sm:inline text-xs text-fg-subtle tabular-nums">
                {mcpEnabledCount()}/{secrets().length} MCP enabled
              </span>
              <div class="relative">
                <input
                  type="text"
                  value={query()}
                  onInput={(e) => setQuery(e.currentTarget.value)}
                  placeholder="Filter key, user, URL, or note…"
                  class="h-7 w-56 rounded-md border border-border bg-surface px-2.5 pr-6 text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                />
                <Show when={query()}>
                  <button
                    type="button"
                    aria-label="Clear filter"
                    onClick={() => setQuery('')}
                    class="absolute right-1.5 top-1/2 -translate-y-1/2 text-fg-subtle hover:text-fg cursor-pointer"
                  >
                    <IconX class="h-3 w-3" />
                  </button>
                </Show>
              </div>
            </div>
          </div>

          {/* Inline Add / Edit Form */}
          <Show when={formOpen()}>
            <form
              onSubmit={(e) => void handleSave(e)}
              class="rounded-md border border-border-strong bg-surface p-3.5 space-y-3"
            >
              <div class="flex items-center justify-between gap-2">
                <span class="text-xs font-semibold text-fg">
                  {editingId() ? 'Edit secret' : 'New secret'}
                </span>
                <button
                  type="button"
                  onClick={closeForm}
                  aria-label="Close form"
                  class="text-fg-subtle hover:text-fg cursor-pointer"
                >
                  <IconX class="h-3.5 w-3.5" />
                </button>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-[minmax(0,1.1fr)_120px_minmax(0,1.2fr)] gap-2.5">
                <div>
                  <label class="block text-[11px] font-medium text-fg-muted mb-1">
                    Key
                  </label>
                  <input
                    type="text"
                    value={formKey()}
                    onInput={(e) => setFormKey(e.currentTarget.value)}
                    onBlur={() => setFormKey(formatSecretKeyInput(formKey()))}
                    placeholder="DEV3_TEST_CUSTOMER"
                    class="h-8 w-full rounded border border-border bg-canvas px-2.5 font-mono-code text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                    autofocus
                  />
                </div>

                <div>
                  <label class="block text-[11px] font-medium text-fg-muted mb-1">
                    Env
                  </label>
                  <input
                    type="text"
                    list="harbor-secret-envs"
                    value={formEnv()}
                    onInput={(e) => setFormEnv(e.currentTarget.value)}
                    placeholder="dev3"
                    class="h-8 w-full rounded border border-border bg-canvas px-2.5 font-mono-code text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                  />
                  <datalist id="harbor-secret-envs">
                    <For each={DEFAULT_ENV_SUGGESTIONS}>
                      {(env) => <option value={env} />}
                    </For>
                  </datalist>
                </div>

                <div>
                  <label class="block text-[11px] font-medium text-fg-muted mb-1">
                    Username / Email (optional)
                  </label>
                  <input
                    type="text"
                    value={formUsername()}
                    onInput={(e) => setFormUsername(e.currentTarget.value)}
                    placeholder="qa.user@example.com (blank for tokens)"
                    class="h-8 w-full rounded border border-border bg-canvas px-2.5 font-mono-code text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                  />
                </div>
              </div>

              <div class="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <div>
                  <label class="block text-[11px] font-medium text-fg-muted mb-1">
                    Password / Value
                  </label>
                  <div class="relative">
                    <input
                      type={formShowValue() ? 'text' : 'password'}
                      value={formValue()}
                      onInput={(e) => setFormValue(e.currentTarget.value)}
                      placeholder={
                        editingId()
                          ? 'Leave blank to keep existing value'
                          : 'Enter password, token, or API key'
                      }
                      autocomplete="off"
                      class="h-8 w-full rounded border border-border bg-canvas px-2.5 pr-8 font-mono-code text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                    />
                    <button
                      type="button"
                      onClick={() => setFormShowValue((v) => !v)}
                      title={formShowValue() ? 'Hide value' : 'Show value'}
                      aria-label={formShowValue() ? 'Hide value' : 'Show value'}
                      class="absolute right-2 top-1/2 -translate-y-1/2 text-fg-subtle hover:text-fg cursor-pointer"
                    >
                      <Show
                        when={formShowValue()}
                        fallback={<IconEye class="h-3.5 w-3.5" />}
                      >
                        <IconEyeOff class="h-3.5 w-3.5" />
                      </Show>
                    </button>
                  </div>
                </div>

                <div>
                  <label class="block text-[11px] font-medium text-fg-muted mb-1">
                    URL (optional)
                  </label>
                  <input
                    type="text"
                    value={formUrl()}
                    onInput={(e) => setFormUrl(e.currentTarget.value)}
                    placeholder="https://admin.dev3.example"
                    class="h-8 w-full rounded border border-border bg-canvas px-2.5 font-mono-code text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                  />
                </div>
              </div>

              <div class="flex flex-wrap items-end justify-between gap-2.5">
                <div class="flex-1 min-w-[220px]">
                  <label class="block text-[11px] font-medium text-fg-muted mb-1">
                    Description
                  </label>
                  <input
                    type="text"
                    value={formDesc()}
                    onInput={(e) => setFormDesc(e.currentTarget.value)}
                    placeholder="What this credential is for (visible to Claude)"
                    class="h-8 w-full rounded border border-border bg-canvas px-2.5 text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                  />
                </div>

                <label class="inline-flex h-8 items-center gap-2 rounded border border-border bg-canvas px-2.5 text-xs text-fg cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={formAllowMcp()}
                    onChange={(e) => setFormAllowMcp(e.currentTarget.checked)}
                    class="accent-[var(--accent)] cursor-pointer"
                  />
                  <span>Allow MCP</span>
                </label>

                <label
                  title="Prompt for explicit approval in Harbor before Claude can use this secret"
                  class={`inline-flex h-8 items-center gap-2 rounded border border-border bg-canvas px-2.5 text-xs select-none ${
                    formAllowMcp()
                      ? 'text-fg cursor-pointer'
                      : 'text-fg-subtle opacity-55 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!formAllowMcp()}
                    checked={formRequireApproval()}
                    onChange={(e) =>
                      setFormRequireApproval(e.currentTarget.checked)
                    }
                    class="accent-[var(--accent)] cursor-pointer disabled:cursor-not-allowed"
                  />
                  <span>Ask approval</span>
                </label>

                <label
                  title="Injects a fake placeholder in env and swaps it in flight only to the configured URL host; blocks harbor_get_secret"
                  class={`inline-flex h-8 items-center gap-2 rounded border border-border bg-canvas px-2.5 text-xs select-none ${
                    formAllowMcp()
                      ? 'text-fg cursor-pointer'
                      : 'text-fg-subtle opacity-55 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="checkbox"
                    disabled={!formAllowMcp()}
                    checked={formProxyOnly()}
                    onChange={(e) =>
                      setFormProxyOnly(e.currentTarget.checked)
                    }
                    class="accent-[var(--accent)] cursor-pointer disabled:cursor-not-allowed"
                  />
                  <span>Proxy only</span>
                </label>

                <div class="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={closeForm}
                    class="h-8 rounded border border-border px-3 text-xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={saving()}
                    class="h-8 rounded bg-accent px-3 text-xs font-medium text-accent-fg hover:opacity-90 disabled:opacity-50 transition cursor-pointer"
                  >
                    {editingId() ? 'Save changes' : 'Save secret'}
                  </button>
                </div>
              </div>

              <Show when={formError()}>
                {(err) => <p class="text-xs text-danger">{err()}</p>}
              </Show>
            </form>
          </Show>

          {/* Secrets List */}
          <div class="rounded-md border border-border bg-surface overflow-hidden">
            <Show
              when={filteredSecrets().length > 0}
              fallback={
                <div class="px-5 py-10 text-center space-y-1.5">
                  <p class="text-[13px] text-fg-muted">
                    {secretsLoading() && secrets().length === 0
                      ? 'Loading encrypted vault…'
                      : secrets().length === 0
                        ? 'No secrets stored yet.'
                        : 'No secrets match this filter.'}
                  </p>
                  <p class="text-xs text-fg-subtle">
                    {secrets().length === 0
                      ? 'Click + Add secret to store dev or staging credentials locally.'
                      : 'Clear the search query or switch environment filters.'}
                  </p>
                </div>
              }
            >
              {/* Column Header */}
              <div class="hidden md:grid grid-cols-[minmax(0,2.2fr)_minmax(0,1.3fr)_165px_145px_96px] items-center gap-3 border-b border-border bg-surface-2/40 px-4 py-2 text-[11px] font-medium uppercase tracking-wider text-fg-subtle">
                <span>Key &amp; Account</span>
                <span>Password / Value</span>
                <span>MCP</span>
                <span>Last used</span>
                <span class="text-right">Actions</span>
              </div>

              <ul class="divide-y divide-border/60">
                <For each={filteredSecrets()}>
                  {(entry) => {
                    const revealed = () => revealedValues()[entry.id];
                    const isRevealed = () => revealed() !== undefined;
                    const isUserCopied = () =>
                      copiedTarget() === `user:${entry.id}`;
                    const isValCopied = () =>
                      copiedTarget() === `val:${entry.id}`;
                    const isConfirmDelete = () =>
                      confirmDeleteId() === entry.id;
                    const linkUrl = () => safeHttpUrl(entry.url);

                    return (
                      <li class="grid grid-cols-1 md:grid-cols-[minmax(0,2.2fr)_minmax(0,1.3fr)_165px_145px_96px] items-center gap-2.5 md:gap-3 px-4 py-3 hover:bg-surface-2/25 transition">
                        {/* Key, Env, Username, URL & Description */}
                        <div class="min-w-0">
                          <div class="flex flex-wrap items-center gap-2">
                            <span class="font-mono-code text-[13px] font-medium text-fg break-all">
                              {entry.key}
                            </span>
                            <span class="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono-code text-[10px] text-fg-muted">
                              {entry.env}
                            </span>
                          </div>
                          <Show when={entry.username}>
                            {(uname) => (
                              <div class="mt-1 flex items-center gap-1.5 min-w-0">
                                <span
                                  class="truncate font-mono-code text-xs text-fg-muted select-all"
                                  title={uname()}
                                >
                                  {uname()}
                                </span>
                                <button
                                  type="button"
                                  onClick={() =>
                                    void handleCopyText(
                                      `user:${entry.id}`,
                                      uname(),
                                    )
                                  }
                                  title={
                                    isUserCopied()
                                      ? 'Copied username'
                                      : 'Copy username'
                                  }
                                  aria-label={`Copy username for ${entry.key}`}
                                  class={`inline-flex h-5 shrink-0 items-center gap-1 rounded px-1 text-[11px] transition cursor-pointer ${
                                    isUserCopied()
                                      ? 'bg-ok-bg text-ok'
                                      : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
                                  }`}
                                >
                                  <Show
                                    when={isUserCopied()}
                                    fallback={<IconCopy class="h-3 w-3" />}
                                  >
                                    <IconCheck class="h-3 w-3" />
                                    <span>Copied</span>
                                  </Show>
                                </button>
                              </div>
                            )}
                          </Show>
                          <Show when={linkUrl()}>
                            {(href) => (
                              <a
                                href={href()}
                                target="_blank"
                                rel="noreferrer"
                                title={href()}
                                class="mt-0.5 inline-flex max-w-full items-center gap-1 font-mono-code text-[11.5px] text-accent/90 hover:text-accent hover:underline"
                              >
                                <span class="truncate">
                                  {formatUrlLabel(href())}
                                </span>
                                <IconExternal class="h-3 w-3 shrink-0" />
                              </a>
                            )}
                          </Show>
                          <Show when={entry.url && !linkUrl()}>
                            <p class="mt-0.5 truncate font-mono-code text-[11.5px] text-fg-subtle">
                              {entry.url}
                            </p>
                          </Show>
                          <Show when={entry.description}>
                            <p class="mt-0.5 text-xs text-fg-subtle leading-snug">
                              {entry.description}
                            </p>
                          </Show>
                        </div>

                        {/* Value Mask / Reveal / Copy */}
                        <div class="flex items-center gap-1.5 min-w-0">
                          <span
                            title={isRevealed() ? revealed() : 'Hidden value'}
                            class={`min-w-0 flex-1 truncate font-mono-code text-xs ${
                              isRevealed()
                                ? 'text-fg select-all'
                                : 'text-fg-subtle tracking-widest'
                            }`}
                          >
                            {isRevealed() ? revealed() : '••••••••••••'}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleToggleReveal(entry.id)}
                            title={isRevealed() ? 'Hide value' : 'Reveal value'}
                            aria-label={
                              isRevealed()
                                ? `Hide ${entry.key}`
                                : `Reveal ${entry.key}`
                            }
                            class="flex h-6 w-6 shrink-0 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                          >
                            <Show
                              when={isRevealed()}
                              fallback={<IconEye class="h-3.5 w-3.5" />}
                            >
                              <IconEyeOff class="h-3.5 w-3.5" />
                            </Show>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCopySecret(entry.id)}
                            title={isValCopied() ? 'Copied' : 'Copy value'}
                            aria-label={`Copy value for ${entry.key}`}
                            class={`flex h-6 items-center gap-1 rounded px-1.5 text-2xs transition cursor-pointer ${
                              isValCopied()
                                ? 'bg-ok-bg text-ok'
                                : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
                            }`}
                          >
                            <Show
                              when={isValCopied()}
                              fallback={<IconCopy class="h-3.5 w-3.5" />}
                            >
                              <IconCheck class="h-3 w-3" />
                              <span>Copied</span>
                            </Show>
                          </button>
                        </div>

                        {/* MCP & Approval Toggles */}
                        <div class="flex items-center gap-1 flex-wrap">
                          <button
                            type="button"
                            onClick={() => void toggleSecretMcp(entry.id)}
                            title={
                              entry.allowMcp
                                ? 'Claude can request this secret via MCP (click to disable)'
                                : 'Blocked from Claude MCP tools (click to enable)'
                            }
                            class={`inline-flex h-6 items-center rounded border px-2 text-[11px] font-medium transition cursor-pointer ${
                              entry.allowMcp
                                ? 'border-ok-border bg-ok-bg/70 text-ok hover:bg-ok-bg'
                                : 'border-border bg-surface-2/60 text-fg-subtle hover:text-fg'
                            }`}
                          >
                            {entry.allowMcp ? 'MCP On' : 'Off'}
                          </button>
                          <Show when={entry.allowMcp}>
                            <button
                              type="button"
                              onClick={() => void toggleSecretApproval(entry.id)}
                              title={
                                entry.requireApproval
                                  ? 'Requires your click to approve each command/read (click to allow automatically)'
                                  : 'Allowed automatically for MCP without prompt (click to require approval)'
                              }
                              class={`inline-flex h-6 items-center rounded border px-1.5 text-[11px] font-medium transition cursor-pointer ${
                                entry.requireApproval
                                  ? 'border-warn-border bg-warn-bg/80 text-warn hover:bg-warn-bg'
                                  : 'border-border bg-canvas text-fg-subtle hover:border-border-strong hover:text-fg'
                              }`}
                            >
                              {entry.requireApproval ? 'Ask' : 'Auto'}
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                if (!linkUrl()) {
                                  openEditForm(entry);
                                  setFormProxyOnly(true);
                                  setFormError(
                                    'Add an http:// or https:// URL so Proxy mode knows which host is allowed.',
                                  );
                                  return;
                                }
                                void toggleSecretProxy(entry.id);
                              }}
                              title={
                                entry.proxyOnly
                                  ? 'Proxy mode: injects fake placeholder in env and swaps in flight only to allowed URL (blocks harbor_get_secret)'
                                  : linkUrl()
                                    ? 'Direct mode: injects real secret into subprocess env (click for placeholder Proxy mode)'
                                    : 'Direct mode: click to set a URL and enable placeholder Proxy mode'
                              }
                              class={`inline-flex h-6 items-center rounded border px-1.5 text-[11px] font-medium transition cursor-pointer ${
                                entry.proxyOnly
                                  ? 'border-info-border bg-info-bg/80 text-info hover:bg-info-bg'
                                  : 'border-border bg-canvas text-fg-subtle hover:border-border-strong hover:text-fg'
                              }`}
                            >
                              {entry.proxyOnly ? 'Proxy' : 'Direct'}
                            </button>
                          </Show>
                        </div>

                        {/* Last Used */}
                        <div class="text-xs text-fg-subtle truncate">
                          <Show
                            when={entry.lastUsedAt}
                            fallback={<span>Never</span>}
                          >
                            <span>
                              {formatRelativeTime(entry.lastUsedAt)}
                              {entry.lastUsedBy ? ` · ${entry.lastUsedBy}` : ''}
                            </span>
                          </Show>
                        </div>

                        {/* Actions */}
                        <div class="flex items-center justify-end gap-1">
                          <button
                            type="button"
                            onClick={() => openEditForm(entry)}
                            title={`Edit ${entry.key}`}
                            aria-label={`Edit ${entry.key}`}
                            class="flex h-6 w-6 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                          >
                            <IconPencil class="h-3.5 w-3.5" />
                          </button>
                          <Show
                            when={isConfirmDelete()}
                            fallback={
                              <button
                                type="button"
                                onClick={() => void handleDelete(entry.id)}
                                title={`Delete ${entry.key}`}
                                aria-label={`Delete ${entry.key}`}
                                class="flex h-6 w-6 items-center justify-center rounded text-fg-subtle hover:bg-danger-bg hover:text-danger transition cursor-pointer"
                              >
                                <IconTrash class="h-3.5 w-3.5" />
                              </button>
                            }
                          >
                            <button
                              type="button"
                              onClick={() => void handleDelete(entry.id)}
                              onBlur={() =>
                                setConfirmDeleteId((cur) =>
                                  cur === entry.id ? null : cur,
                                )
                              }
                              class="h-6 rounded border border-danger-border bg-danger-bg px-2 text-[11px] font-medium text-danger hover:opacity-90 transition cursor-pointer"
                            >
                              Delete?
                            </button>
                          </Show>
                        </div>
                      </li>
                    );
                  }}
                </For>
              </ul>
            </Show>
          </div>

          {/* Footer Note */}
          <p class="text-xs text-fg-subtle">
            Claude discovers keys via{' '}
            <code class="font-mono-code text-fg-muted">
              harbor_list_secrets
            </code>
            , injects env vars into CLI runs via{' '}
            <code class="font-mono-code text-fg-muted">
              harbor_run_with_secrets
            </code>
            , or pulls browser credentials via{' '}
            <code class="font-mono-code text-fg-muted">harbor_get_secret</code>{' '}
            only when <span class="text-fg-muted">MCP On</span> is enabled.
          </p>
          </Show>
        </div>
      </div>
    </div>
  );
}
