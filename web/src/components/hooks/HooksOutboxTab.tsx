import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { formatRelativeTime } from '../../lib/format';
import {
  focusedOutboxId,
  hookOutbox,
  resolveOutboxPush,
  retryOutboxPush,
  selectAgent,
} from '../../store/harborStore';
import type { ConnectorOutboxItem } from '../../types';
import { IconCheck, IconRotate, IconSend, IconX } from '../Icons';

function editableStringFields(
  payload: Record<string, unknown> | undefined,
): Array<[string, string]> {
  if (!payload) return [];
  return Object.entries(payload)
    .filter(([, v]) => typeof v === 'string')
    .map(([k, v]) => [k, v as string]);
}

function parseRawJsonObject(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw || '{}');
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

function OutboxPendingCard(props: { item: ConnectorOutboxItem }) {
  const [draftPayload, setDraftPayload] = createSignal<Record<string, unknown>>(
    structuredClone(props.item.payload ?? {}),
  );
  const [rawOpen, setRawOpen] = createSignal(false);
  const [rawJson, setRawJson] = createSignal('');
  const [rawError, setRawError] = createSignal<string | null>(null);
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [denyOpen, setDenyOpen] = createSignal(false);
  const [denyReason, setDenyReason] = createSignal('');
  const [busy, setBusy] = createSignal(false);

  let lastItemId = '';
  createEffect(() => {
    const id = props.item.id;
    if (id === lastItemId) return;
    lastItemId = id;
    const next = structuredClone(props.item.payload ?? {});
    setDraftPayload(next);
    setRawJson(JSON.stringify(next, null, 2));
    setRawError(null);
    setActionError(null);
  });

  const isFocused = () => focusedOutboxId() === props.item.id;
  const fields = () => editableStringFields(draftPayload());

  const updateField = (key: string, value: string) => {
    setDraftPayload((prev) => {
      const next = { ...prev, [key]: value };
      setRawJson(JSON.stringify(next, null, 2));
      return next;
    });
  };

  const toggleRaw = () => {
    if (rawOpen()) {
      const parsed = parseRawJsonObject(rawJson());
      if (!parsed) {
        setRawError('Payload must be a valid JSON object');
        return;
      }
      setDraftPayload(parsed);
      setRawError(null);
      setRawOpen(false);
    } else {
      setRawJson(JSON.stringify(draftPayload(), null, 2));
      setRawError(null);
      setRawOpen(true);
    }
  };

  const approve = async () => {
    let payloadToSend = draftPayload();
    if (rawOpen()) {
      const parsed = parseRawJsonObject(rawJson());
      if (!parsed) {
        setRawError('Payload must be a valid JSON object');
        return;
      }
      payloadToSend = parsed;
      setRawError(null);
    }
    setBusy(true);
    setActionError(null);
    try {
      await resolveOutboxPush(props.item.id, 'approve', {
        payload: payloadToSend,
      });
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to send hook push',
      );
    } finally {
      setBusy(false);
    }
  };

  const deny = async () => {
    setBusy(true);
    setActionError(null);
    try {
      await resolveOutboxPush(props.item.id, 'deny', {
        reason: denyReason().trim() || undefined,
      });
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Unable to deny hook push',
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      class={`rounded-xl border bg-surface p-4 space-y-3 ${
        isFocused()
          ? 'border-accent shadow-[0_0_0_1px_var(--accent)]'
          : 'border-warn-border/60'
      }`}
    >
      <div class="flex flex-wrap items-center justify-between gap-2">
        <div class="flex flex-wrap items-center gap-2 text-xs">
          <span class="h-2 w-2 rounded-full bg-warn" />
          <span class="font-mono-code font-semibold text-fg">
            {props.item.hookId}
          </span>
          <span class="rounded border border-border bg-canvas px-1.5 py-px font-mono-code text-[11px] text-fg-muted">
            {props.item.action}
          </span>
          <Show when={props.item.externalId}>
            <span class="font-mono-code text-[11px] text-fg-subtle">
              #{props.item.externalId}
            </span>
          </Show>
        </div>

        <div class="flex items-center gap-2 text-xs text-fg-subtle">
          <Show when={props.item.agentId}>
            <button
              type="button"
              onClick={() => selectAgent(props.item.agentId!)}
              class="text-accent hover:underline cursor-pointer"
            >
              {props.item.agentName || 'Session'}
            </button>
          </Show>
          <span>{formatRelativeTime(props.item.createdAt)}</span>
        </div>
      </div>

      <Show when={fields().length > 0}>
        <div class="space-y-2">
          <For each={fields()}>
            {([key, val]) => (
              <div>
                <label class="mb-1 block font-mono-code text-[11px] text-fg-subtle">
                  {key}
                </label>
                <Show
                  when={val.length > 80 || val.includes('\n') || key === 'body' || key === 'message'}
                  fallback={
                    <input
                      type="text"
                      value={val}
                      onInput={(e) => updateField(key, e.currentTarget.value)}
                      class="w-full rounded-md border border-border bg-canvas px-2.5 py-1.5 text-xs text-fg focus:border-border-strong focus:outline-none"
                    />
                  }
                >
                  <textarea
                    rows={3}
                    value={val}
                    onInput={(e) => updateField(key, e.currentTarget.value)}
                    class="w-full rounded-md border border-border bg-canvas px-2.5 py-1.5 text-xs leading-relaxed text-fg focus:border-border-strong focus:outline-none"
                  />
                </Show>
              </div>
            )}
          </For>
        </div>
      </Show>

      <div>
        <button
          type="button"
          onClick={toggleRaw}
          class="text-[11px] text-fg-subtle hover:text-fg transition cursor-pointer"
        >
          {rawOpen() ? 'Hide raw JSON payload' : 'Edit raw JSON payload'}
        </button>
        <Show when={rawOpen()}>
          <textarea
            rows={5}
            value={rawJson()}
            onInput={(e) => setRawJson(e.currentTarget.value)}
            class="mt-1.5 w-full rounded-md border border-border bg-canvas px-2.5 py-2 font-mono-code text-xs text-fg focus:border-border-strong focus:outline-none"
          />
          <Show when={rawError()}>
            <p class="mt-1 text-xs text-danger">{rawError()}</p>
          </Show>
        </Show>
      </div>

      <Show when={actionError()}>
        <p class="text-xs text-danger">{actionError()}</p>
      </Show>

      <Show when={denyOpen()}>
        <div class="flex items-center gap-2">
          <input
            type="text"
            value={denyReason()}
            onInput={(e) => setDenyReason(e.currentTarget.value)}
            placeholder="Optional note back to Claude..."
            class="flex-1 rounded-md border border-border bg-canvas px-2.5 py-1 text-xs text-fg focus:border-border-strong focus:outline-none"
          />
          <button
            type="button"
            disabled={busy()}
            onClick={() => void deny()}
            class="rounded-md bg-danger-bg border border-danger-border px-2.5 py-1 text-xs font-medium text-danger hover:brightness-110 transition cursor-pointer"
          >
            Confirm deny
          </button>
        </div>
      </Show>

      <div class="flex items-center justify-between pt-1 border-t border-border/60">
        <button
          type="button"
          disabled={busy()}
          onClick={() => setDenyOpen((v) => !v)}
          class="inline-flex items-center gap-1 rounded-md px-2.5 py-1 text-xs text-fg-muted hover:bg-danger-bg hover:text-danger disabled:opacity-50 transition cursor-pointer"
        >
          <IconX class="h-3 w-3" />
          <span>Deny</span>
        </button>
        <button
          type="button"
          disabled={busy()}
          onClick={() => void approve()}
          class="inline-flex items-center gap-1.5 rounded-md bg-primary-bg px-3 py-1.5 text-xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-50 transition cursor-pointer"
        >
          <IconSend class="h-3 w-3" />
          <span>{busy() ? 'Sending…' : 'Approve & Send'}</span>
        </button>
      </div>
    </div>
  );
}

export function HooksOutboxTab() {
  const [retryingId, setRetryingId] = createSignal<string | null>(null);
  const [retryError, setRetryError] = createSignal<string | null>(null);

  const pending = createMemo(() =>
    hookOutbox().filter((o) => o.status === 'pending'),
  );
  const history = createMemo(() =>
    hookOutbox().filter((o) => o.status !== 'pending'),
  );

  const runRetry = async (pushId: string) => {
    setRetryingId(pushId);
    setRetryError(null);
    try {
      await retryOutboxPush(pushId);
    } catch (err) {
      setRetryError(
        err instanceof Error ? err.message : 'Unable to retry outbound push',
      );
    } finally {
      setRetryingId(null);
    }
  };

  return (
    <div class="h-full overflow-y-auto p-5">
      <div class="mx-auto max-w-3xl space-y-6">
        <section class="space-y-3">
          <div class="flex items-center justify-between">
            <h3 class="text-xs font-semibold uppercase tracking-wider text-fg-subtle">
              Pending Approval ({pending().length})
            </h3>
          </div>

          <Show
            when={pending().length > 0}
            fallback={
              <div class="rounded-lg border border-dashed border-border px-4 py-6 text-center text-xs text-fg-subtle">
                No outbound hook pushes waiting for your approval.
              </div>
            }
          >
            <div class="space-y-3">
              <For each={pending()}>
                {(item) => <OutboxPendingCard item={item} />}
              </For>
            </div>
          </Show>
        </section>

        <Show when={history().length > 0}>
          <section class="space-y-2.5">
            <h3 class="text-xs font-semibold uppercase tracking-wider text-fg-subtle">
              Recent Deliveries ({history().length})
            </h3>
            <Show when={retryError()}>
              <div class="rounded-md border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger">
                {retryError()}
              </div>
            </Show>
            <div class="divide-y divide-border rounded-xl border border-border bg-surface">
              <For each={history()}>
                {(item) => (
                  <div class="px-4 py-3 space-y-1.5">
                    <div class="flex items-center justify-between gap-2 text-xs">
                      <div class="flex items-center gap-2 min-w-0">
                        <Show
                          when={item.status === 'sent'}
                          fallback={
                            <span
                              class={`rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                item.status === 'failed'
                                  ? 'bg-danger-bg text-danger border border-danger-border'
                                  : 'bg-surface-2 text-fg-subtle'
                              }`}
                            >
                              {item.status}
                            </span>
                          }
                        >
                          <span class="inline-flex items-center gap-1 rounded bg-ok-bg border border-ok-border px-1.5 py-0.5 text-[10px] font-medium text-ok">
                            <IconCheck class="h-2.5 w-2.5" />
                            <span>sent</span>
                          </span>
                        </Show>
                        <span class="font-mono-code font-medium text-fg">
                          {item.hookId}
                        </span>
                        <span class="font-mono-code text-fg-subtle">
                          {item.action}
                        </span>
                      </div>

                      <div class="flex items-center gap-2 shrink-0 text-fg-subtle">
                        <span>
                          {formatRelativeTime(item.resolvedAt || item.createdAt)}
                        </span>
                        <Show when={item.status === 'failed'}>
                          <button
                            type="button"
                            disabled={retryingId() === item.id}
                            onClick={() => void runRetry(item.id)}
                            class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-[11px] text-fg-muted hover:text-fg hover:border-border-strong disabled:opacity-50 transition cursor-pointer"
                          >
                            <IconRotate class="h-2.5 w-2.5" />
                            <span>
                              {retryingId() === item.id ? 'Retrying…' : 'Retry'}
                            </span>
                          </button>
                        </Show>
                      </div>
                    </div>

                    <Show when={item.error}>
                      <p class="text-xs text-danger select-text">{item.error}</p>
                    </Show>
                    <Show when={item.response}>
                      <pre class="max-h-24 overflow-y-auto rounded bg-canvas px-2.5 py-1.5 font-mono-code text-[11px] text-fg-muted whitespace-pre-wrap select-text">
                        {item.response}
                      </pre>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </section>
        </Show>
      </div>
    </div>
  );
}
