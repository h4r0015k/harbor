import { createSignal, For, Show } from 'solid-js';
import {
  dismissHookDispatchToast,
  hookDispatchToasts,
  openHooks,
  pendingHookOutbox,
  pendingSecretApprovals,
  resolveOutboxPush,
  selectAgent,
} from '../store/harborStore';
import { IconSend, IconWebhook, IconX } from './Icons';

function outboxPreview(payload?: Record<string, unknown>): string {
  if (!payload) return '';
  const body =
    (typeof payload.body === 'string' && payload.body) ||
    (typeof payload.message === 'string' && payload.message) ||
    (typeof payload.text === 'string' && payload.text);
  if (body) return body;
  return JSON.stringify(payload);
}

export function HookPushToast() {
  const [busyId, setBusyId] = createSignal<string | null>(null);

  const currentPush = () => pendingHookOutbox()[0];
  const remaining = () => Math.max(0, pendingHookOutbox().length - 1);
  const stackOffsetClass = () =>
    pendingSecretApprovals().length > 0 ? 'bottom-[17rem]' : 'bottom-11';

  const decide = async (id: string, decision: 'approve' | 'deny') => {
    if (busyId()) return;
    setBusyId(id);
    try {
      await resolveOutboxPush(id, decision);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <Show when={hookDispatchToasts().length > 0}>
        <div class="pointer-events-none fixed bottom-4 left-4 layer-toast flex flex-col gap-2 max-w-[calc(100vw-2rem)]">
          <For each={hookDispatchToasts()}>
            {(notice) => (
              <div class="pointer-events-auto flex items-center gap-2.5 rounded-lg border border-border-strong bg-surface-2 px-3 py-2 text-xs shadow-lg">
                <IconWebhook class="h-3.5 w-3.5 shrink-0 text-accent" />
                <div class="min-w-0">
                  <span class="font-mono-code font-medium text-fg">
                    {notice.hookId}
                  </span>{' '}
                  <span class="text-fg-muted">→ {notice.agentName}</span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    dismissHookDispatchToast(notice.id);
                    selectAgent(notice.agentId);
                  }}
                  class="rounded bg-primary-bg px-2 py-0.5 text-[11px] font-medium text-primary-fg hover:bg-primary-hover cursor-pointer"
                >
                  Open
                </button>
                <button
                  type="button"
                  aria-label="Dismiss notification"
                  onClick={() => dismissHookDispatchToast(notice.id)}
                  class="text-fg-subtle hover:text-fg cursor-pointer"
                >
                  <IconX class="h-3 w-3" />
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>

      <Show when={currentPush()}>
        {(item) => {
          const isBusy = () => busyId() === item().id;
          return (
            <div
              role="alertdialog"
              aria-label="Approve outbound hook push"
              class={`fixed ${stackOffsetClass()} right-4 layer-toast w-[420px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border-strong bg-surface shadow-[0_20px_52px_rgba(0,0,0,0.62)]`}
            >
              <div class="px-4 pt-3.5 pb-2.5">
                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-2 min-w-0">
                    <span class="h-2 w-2 shrink-0 rounded-full bg-warn" />
                    <span class="text-xs font-semibold text-fg truncate">
                      {item().hookId} · {item().action}
                    </span>
                  </div>
                  <div class="flex items-center gap-1.5 shrink-0">
                    <Show when={item().agentName}>
                      <span class="text-xs text-fg-subtle truncate max-w-[140px]">
                        {item().agentName}
                      </span>
                    </Show>
                    <Show when={remaining() > 0}>
                      <span class="rounded border border-border-strong bg-canvas px-1.5 py-px font-mono-code text-[10px] text-fg-muted tabular-nums">
                        +{remaining()}
                      </span>
                    </Show>
                  </div>
                </div>

                <Show when={item().externalId}>
                  <p class="mt-1 font-mono-code text-[11px] text-fg-subtle truncate">
                    thread #{item().externalId}
                  </p>
                </Show>

                <p class="mt-2 line-clamp-2 rounded-lg border border-border/70 bg-canvas px-3 py-2 text-xs text-fg-muted whitespace-pre-wrap break-words">
                  {outboxPreview(item().payload) || '(empty payload)'}
                </p>
              </div>

              <div class="flex items-center justify-between gap-2 border-t border-border/70 bg-canvas/50 px-3.5 py-2.5">
                <button
                  type="button"
                  disabled={isBusy()}
                  onClick={() => void decide(item().id, 'deny')}
                  class="rounded-md px-2.5 py-1 text-xs font-medium text-fg-muted hover:bg-danger-bg/60 hover:text-danger disabled:opacity-50 transition cursor-pointer"
                >
                  Deny
                </button>
                <div class="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => openHooks('outbox', item().id)}
                    class="rounded-md border border-border-strong bg-surface px-2.5 py-1 text-xs font-medium text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                  >
                    Edit
                  </button>
                  <button
                    type="button"
                    disabled={isBusy()}
                    onClick={() => void decide(item().id, 'approve')}
                    class="inline-flex items-center gap-1 rounded-md bg-primary-bg px-3 py-1 text-xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-50 transition cursor-pointer"
                  >
                    <IconSend class="h-3 w-3" />
                    <span>Approve &amp; Send</span>
                  </button>
                </div>
              </div>
            </div>
          );
        }}
      </Show>
    </>
  );
}
