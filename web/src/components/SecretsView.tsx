import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import { isMockMode } from '../lib/api';
import {
  closeSecrets,
  deleteSecret,
  fetchSecretAudit,
  fetchSecrets,
  lockSecretsVault,
  revealSecretValue,
  secretAccessToastsEnabled,
  secrets,
  secretsError,
  secretsKeyBackend,
  secretsLoading,
  secretsLocked,
  secretsPassphraseProtected,
  setSecretAccessToastsEnabled,
} from '../store/harborStore';
import { IconKey, IconLock, IconPlus, IconShield, IconX } from './Icons';
import { PassphrasePanel } from './secrets/PassphrasePanel';
import { SecretAuditPanel } from './secrets/SecretAuditPanel';
import { SecretForm } from './secrets/SecretForm';
import { SecretRow } from './secrets/SecretRow';
import { VaultUnlockCard } from './secrets/VaultUnlockCard';

export function SecretsView() {
  const [envFilter, setEnvFilter] = createSignal<string>('all');
  const [query, setQuery] = createSignal('');

  const [addingOpen, setAddingOpen] = createSignal(false);
  const [editingId, setEditingId] = createSignal<string | null>(null);
  const [passPanelOpen, setPassPanelOpen] = createSignal(false);
  const [auditPanelOpen, setAuditPanelOpen] = createSignal(false);

  // Per-row reveal, copy & 2-click delete state
  const [revealedValues, setRevealedValues] = createSignal<
    Record<string, string>
  >({});
  const [copiedTarget, setCopiedTarget] = createSignal<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = createSignal<string | null>(
    null,
  );

  createEffect(() => {
    if (secretsLocked()) {
      setRevealedValues({});
      setAddingOpen(false);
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
      if (item.env && item.env !== 'all') envs.add(item.env);
    }
    return ['all', ...Array.from(envs).sort()];
  });

  const envCounts = createMemo(() => {
    const counts: Record<string, number> = { all: secrets().length };
    for (const item of secrets()) {
      if (!item.env || item.env === 'all') continue;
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

  const defaultFormEnv = () => (envFilter() !== 'all' ? envFilter() : 'dev3');

  const openAddForm = () => {
    setEditingId(null);
    setAddingOpen(true);
  };

  const closeForm = () => {
    setAddingOpen(false);
    setEditingId(null);
  };

  const handleToggleReveal = async (id: string) => {
    if (revealedValues()[id] !== undefined) {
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
      setEditingId(null);
    }
    await deleteSecret(id);
  };

  const handleLockClick = async () => {
    setRevealedValues({});
    closeForm();
    setPassPanelOpen(false);
    await lockSecretsVault();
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
          <Show
            when={
              !isMockMode() && secretsPassphraseProtected() && !secretsLocked()
            }
          >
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
              onClick={() => setPassPanelOpen((v) => !v)}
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
          <button
            type="button"
            onClick={() =>
              setSecretAccessToastsEnabled(!secretAccessToastsEnabled())
            }
            title={
              secretAccessToastsEnabled()
                ? 'Toast notifications when Claude calls harbor_get_secret are On (click to turn off)'
                : 'Toast notifications when Claude calls harbor_get_secret are Off (click to turn on)'
            }
            class="inline-flex h-6 items-center gap-1.5 rounded border border-border bg-canvas px-2 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
          >
            <span
              class={`h-1.5 w-1.5 rounded-full ${
                secretAccessToastsEnabled() ? 'bg-warn' : 'bg-fg-subtle/50'
              }`}
            />
            <span>
              {secretAccessToastsEnabled()
                ? 'Read toasts: On'
                : 'Read toasts: Off'}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              const next = !auditPanelOpen();
              setAuditPanelOpen(next);
              if (next) void fetchSecretAudit();
            }}
            title="View recent MCP secret accesses, approvals, and blocks"
            class={`inline-flex h-6 items-center gap-1 rounded border px-2 text-2xs transition cursor-pointer ${
              auditPanelOpen()
                ? 'border-border-strong bg-surface-2 text-fg'
                : 'border-border bg-canvas text-fg-muted hover:border-border-strong hover:text-fg'
            }`}
          >
            <span>Access log</span>
          </button>
          <Show when={!secretsLocked()}>
            <button
              type="button"
              onClick={() => (addingOpen() ? closeForm() : openAddForm())}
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

          <Show when={auditPanelOpen()}>
            <SecretAuditPanel onClose={() => setAuditPanelOpen(false)} />
          </Show>

          <Show when={!secretsLocked()} fallback={<VaultUnlockCard />}>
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
                    Master key is currently stored unencrypted on disk (
                    <code class="font-mono-code text-fg">secrets.key</code>). Set an Argon2id passphrase to remove the keyfile and require unlock on restart.
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setPassPanelOpen(true)}
                  class="shrink-0 rounded border border-border-strong bg-surface px-2.5 py-1 text-2xs font-medium text-fg hover:bg-surface-2 transition cursor-pointer"
                >
                  Enable passphrase
                </button>
              </div>
            </Show>

            {/* Passphrase Settings Panel */}
            <Show when={passPanelOpen()}>
              <PassphrasePanel onClose={() => setPassPanelOpen(false)} />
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

            {/* Inline Add Form */}
            <Show when={addingOpen()}>
              <SecretForm
                defaultEnv={defaultFormEnv()}
                onClose={closeForm}
              />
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
                    {(entry) => (
                      <SecretRow
                        entry={entry}
                        revealedValue={revealedValues()[entry.id]}
                        copiedTarget={copiedTarget()}
                        confirmDelete={confirmDeleteId() === entry.id}
                        isEditing={editingId() === entry.id}
                        onToggleReveal={handleToggleReveal}
                        onCopyText={handleCopyText}
                        onCopySecret={handleCopySecret}
                        onStartEdit={(id) => {
                          setAddingOpen(false);
                          setEditingId(id);
                        }}
                        onCloseEdit={() => setEditingId(null)}
                        onSavedEdit={(editedId, rawValue) => {
                          if (editedId && rawValue) {
                            setRevealedValues((prev) =>
                              prev[editedId] !== undefined
                                ? { ...prev, [editedId]: rawValue }
                                : prev,
                            );
                          }
                        }}
                        onDelete={handleDelete}
                        onCancelDelete={(id) =>
                          setConfirmDeleteId((cur) => (cur === id ? null : cur))
                        }
                      />
                    )}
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
              <code class="font-mono-code text-fg-muted">
                harbor_get_secret
              </code>{' '}
              only when <span class="text-fg-muted">MCP On</span> is enabled.
            </p>
          </Show>
        </div>
      </div>
    </div>
  );
}
