import { createSignal, For, onCleanup, Show } from 'solid-js';
import { apiUrl as buildApiUrl } from '../../lib/api';
import { formatRelativeTime as relTime } from '../../lib/format';
import {
  createHook,
  deleteHook,
  hooks,
  rotateHookToken,
  testHookOutbound,
  updateHook,
} from '../../store/harborStore';
import type {
  ConnectorHook,
  ConnectorTestResult,
  CreateConnectorInput,
} from '../../types';
import { IconCheck, IconCopy, IconPencil, IconPlus, IconRotate, IconTrash } from '../Icons';
import { HookForm } from './HookForm';

export function HooksRegistryTab() {
  const [formOpen, setFormOpen] = createSignal(false);
  const [editing, setEditing] = createSignal<ConnectorHook | null>(null);
  const [revealedToken, setRevealedToken] = createSignal<{
    id: string;
    token: string;
  } | null>(null);
  const [copiedId, setCopiedId] = createSignal<string | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = createSignal<string | null>(
    null,
  );
  const [testResults, setTestResults] = createSignal<
    Record<string, ConnectorTestResult>
  >({});
  const [testingId, setTestingId] = createSignal<string | null>(null);
  const [actionError, setActionError] = createSignal<string | null>(null);
  let copyTimer: number | undefined;

  onCleanup(() => {
    if (copyTimer !== undefined) {
      window.clearTimeout(copyTimer);
    }
  });

  const inboundEndpoint = (id: string) =>
    buildApiUrl(`/api/connectors/${id}/inbound`);

  const fullInboundUrl = (id: string) => {
    const path = inboundEndpoint(id);
    if (path.startsWith('http')) return path;
    return `${window.location.origin}${path}`;
  };

  const copyText = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedId(key);
    if (copyTimer !== undefined) {
      window.clearTimeout(copyTimer);
    }
    copyTimer = window.setTimeout(() => {
      copyTimer = undefined;
      if (copiedId() === key) setCopiedId(null);
    }, 1500);
  };

  const handleSave = async (input: CreateConnectorInput, isEdit: boolean) => {
    setActionError(null);
    if (isEdit && editing()) {
      await updateHook(editing()!.id, input);
    } else {
      const created = await createHook(input);
      if (created.token) {
        setRevealedToken({ id: created.id, token: created.token });
      }
    }
    setFormOpen(false);
    setEditing(null);
  };

  const handleToggleEnabled = async (hk: ConnectorHook) => {
    setActionError(null);
    try {
      await updateHook(hk.id, { enabled: !hk.enabled });
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to update hook',
      );
    }
  };

  const handleDelete = async (id: string) => {
    setActionError(null);
    try {
      await deleteHook(id);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to delete hook',
      );
    }
  };

  const handleRotate = async (id: string) => {
    setActionError(null);
    try {
      const updated = await rotateHookToken(id);
      if (updated.token) {
        setRevealedToken({ id: updated.id, token: updated.token });
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to rotate hook token',
      );
    }
  };

  const handleTest = async (id: string) => {
    setTestingId(id);
    setActionError(null);
    try {
      const res = await testHookOutbound(id);
      setTestResults((prev) => ({ ...prev, [id]: res }));
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to test hook outbound',
      );
    } finally {
      setTestingId(null);
    }
  };

  return (
    <div class="h-full overflow-y-auto p-5">
      <div class="mx-auto max-w-3xl space-y-4">
        <div class="flex items-center justify-between gap-3">
          <div>
            <p class="text-xs text-fg-muted">
              Register external hooks (Google Chat, Mail, Zoho). External
              scripts POST events in; Harbor holds outbound Claude replies for
              review.
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setEditing(null);
              setFormOpen(true);
            }}
            class="inline-flex shrink-0 items-center gap-1.5 rounded-md bg-primary-bg px-3 py-1.5 text-xs font-semibold text-primary-fg hover:bg-primary-hover transition cursor-pointer"
          >
            <IconPlus class="h-3.5 w-3.5" />
            <span>Add hook</span>
          </button>
        </div>

        <Show when={actionError()}>
          <div class="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger">
            {actionError()}
          </div>
        </Show>

        <Show when={revealedToken()}>
          {(rt) => (
            <div class="rounded-lg border border-ok-border bg-ok-bg/40 p-3 text-xs space-y-1.5">
              <div class="flex items-center justify-between gap-2">
                <span class="font-semibold text-ok">
                  New inbound token for {rt().id} (copy now — shown once)
                </span>
                <button
                  type="button"
                  onClick={() => setRevealedToken(null)}
                  class="text-fg-subtle hover:text-fg cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
              <div class="flex items-center gap-2">
                <code class="flex-1 rounded bg-canvas px-2.5 py-1 font-mono-code text-[11px] text-fg select-all">
                  {rt().token}
                </code>
                <button
                  type="button"
                  onClick={() => copyText(`tok-${rt().id}`, rt().token)}
                  class="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-1 text-[11px] text-fg hover:bg-surface-2 cursor-pointer"
                >
                  <Show
                    when={copiedId() === `tok-${rt().id}`}
                    fallback={<IconCopy class="h-3 w-3" />}
                  >
                    <IconCheck class="h-3 w-3 text-ok" />
                  </Show>
                  <span>Copy</span>
                </button>
              </div>
            </div>
          )}
        </Show>

        <Show when={formOpen()}>
          <HookForm
            editing={editing()}
            onCancel={() => {
              setFormOpen(false);
              setEditing(null);
            }}
            onSave={handleSave}
          />
        </Show>

        <Show
          when={hooks().length > 0}
          fallback={
            <div class="rounded-xl border border-dashed border-border p-8 text-center text-xs text-fg-subtle">
              No external hooks configured yet. Click <strong>Add hook</strong>{' '}
              to connect Google Chat, Mail, or Zoho.
            </div>
          }
        >
          <div class="space-y-3">
            <For each={hooks()}>
              {(hk) => {
                const testRes = () => testResults()[hk.id];
                const snippet = () =>
                  `curl -sX POST "${fullInboundUrl(hk.id)}" \\\n  -H "Authorization: Bearer <HOOK_TOKEN>" \\\n  -H "Content-Type: application/json" \\\n  -d '{"externalId":"thread-1","sender":"Arjun","title":"Checkout 500","body":"Seeing 500s on dev1"}'`;
                return (
                  <div class="rounded-xl border border-border bg-surface p-4 space-y-2.5">
                    <div class="flex flex-wrap items-start justify-between gap-2">
                      <div>
                        <div class="flex flex-wrap items-center gap-2">
                          <span class="font-mono-code text-sm font-semibold text-fg">
                            {hk.id}
                          </span>
                          <span class="text-xs text-fg-muted">{hk.name}</span>
                          <span
                            class={`rounded px-1.5 py-px text-[10px] font-medium ${
                              hk.defaultMode === 'dispatch'
                                ? 'bg-accent/15 text-accent border border-accent/30'
                                : 'bg-surface-2 text-fg-muted'
                            }`}
                          >
                            {hk.defaultMode === 'dispatch'
                              ? 'Auto-dispatch'
                              : 'Inbox'}
                          </span>
                          <span class="rounded border border-border bg-canvas px-1.5 py-px font-mono-code text-[10px] text-fg-subtle">
                            {hk.outboundType === 'none'
                              ? 'inbound only'
                              : `${hk.outboundType}${hk.requireApproval ? ' · approval' : ''}`}
                          </span>
                        </div>
                        <div class="mt-1 flex flex-wrap items-center gap-3 text-[11px] text-fg-subtle">
                          <Show when={hk.defaultCwd}>
                            <span class="font-mono-code">{hk.defaultCwd}</span>
                          </Show>
                          <Show when={hk.lastSeenAt}>
                            <span>Last event {relTime(hk.lastSeenAt!)}</span>
                          </Show>
                        </div>
                      </div>

                      <div class="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void handleToggleEnabled(hk)}
                          class={`rounded border px-2 py-0.5 text-[11px] transition cursor-pointer ${
                            hk.enabled
                              ? 'border-ok-border bg-ok-bg/40 text-ok'
                              : 'border-border bg-canvas text-fg-subtle'
                          }`}
                        >
                          {hk.enabled ? 'Enabled' : 'Paused'}
                        </button>
                        <Show when={hk.outboundType !== 'none'}>
                          <button
                            type="button"
                            disabled={testingId() === hk.id}
                            onClick={() => void handleTest(hk.id)}
                            class="rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-fg-muted hover:text-fg transition cursor-pointer"
                          >
                            {testingId() === hk.id ? 'Testing…' : 'Test'}
                          </button>
                        </Show>
                        <button
                          type="button"
                          title="Edit hook"
                          onClick={() => {
                            setEditing(hk);
                            setFormOpen(true);
                          }}
                          class="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg cursor-pointer"
                        >
                          <IconPencil class="h-3.5 w-3.5" />
                        </button>
                        <Show
                          when={confirmDeleteId() === hk.id}
                          fallback={
                            <button
                              type="button"
                              title="Delete hook"
                              onClick={() => setConfirmDeleteId(hk.id)}
                              class="rounded p-1 text-fg-subtle hover:bg-danger-bg hover:text-danger cursor-pointer"
                            >
                              <IconTrash class="h-3.5 w-3.5" />
                            </button>
                          }
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteId(null);
                              void handleDelete(hk.id);
                            }}
                            class="rounded border border-danger-border bg-danger-bg px-2 py-0.5 text-[11px] font-medium text-danger cursor-pointer"
                          >
                            Confirm
                          </button>
                        </Show>
                      </div>
                    </div>

                    <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-canvas px-3 py-2 text-[11px]">
                      <div class="flex items-center gap-2 min-w-0">
                        <span class="text-fg-subtle shrink-0">Inbound:</span>
                        <code class="truncate font-mono-code text-fg-muted">
                          POST {fullInboundUrl(hk.id)}
                        </code>
                        <span class="font-mono-code text-fg-subtle shrink-0">
                          ({hk.tokenPreview || 'token'})
                        </span>
                      </div>
                      <div class="flex items-center gap-2 shrink-0">
                        <button
                          type="button"
                          onClick={() => copyText(`curl-${hk.id}`, snippet())}
                          class="inline-flex items-center gap-1 text-fg-muted hover:text-fg cursor-pointer"
                        >
                          <Show
                            when={copiedId() === `curl-${hk.id}`}
                            fallback={<IconCopy class="h-3 w-3" />}
                          >
                            <IconCheck class="h-3 w-3 text-ok" />
                          </Show>
                          <span>Copy curl</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleRotate(hk.id)}
                          class="inline-flex items-center gap-1 text-fg-muted hover:text-fg cursor-pointer"
                        >
                          <IconRotate class="h-3 w-3" />
                          <span>Rotate token</span>
                        </button>
                      </div>
                    </div>

                    <Show when={testRes()}>
                      {(res) => (
                        <div
                          class={`rounded-md border px-3 py-2 text-xs font-mono-code ${
                            res().ok
                              ? 'border-ok-border bg-ok-bg/30 text-ok'
                              : 'border-danger-border bg-danger-bg text-danger'
                          }`}
                        >
                          <div>
                            {res().ok ? 'Test passed' : 'Test failed'} (
                            {res().durationMs}ms)
                            {res().error ? ` — ${res().error}` : ''}
                          </div>
                          <Show when={res().output}>
                            <pre class="mt-1 whitespace-pre-wrap text-[11px] text-fg-muted">
                              {res().output}
                            </pre>
                          </Show>
                        </div>
                      )}
                    </Show>
                  </div>
                );
              }}
            </For>
          </div>
        </Show>
      </div>
    </div>
  );
}
