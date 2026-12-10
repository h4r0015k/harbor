import { createSignal, For, Show } from 'solid-js';
import {
  dismissSecretAccessToast,
  pendingSecretApprovals,
  resolveSecretApproval,
  secretAccessToasts,
  setSecretAccessToastsEnabled,
} from '../store/harborStore';
import { IconKey, IconX } from './Icons';

export function SecretApprovalToast() {
  const [busyId, setBusyId] = createSignal<string | null>(null);

  const current = () => pendingSecretApprovals()[0];
  const remaining = () => Math.max(0, pendingSecretApprovals().length - 1);

  const decide = async (
    id: string,
    decision: 'allow_once' | 'allow_session' | 'deny',
  ) => {
    if (busyId()) return;
    setBusyId(id);
    try {
      await resolveSecretApproval(id, decision);
    } finally {
      setBusyId(null);
    }
  };

  return (
    <>
      <Show when={secretAccessToasts().length > 0}>
        <div class="pointer-events-none fixed top-12 right-4 layer-toast flex flex-col items-end gap-2.5 max-w-[calc(100vw-2rem)]">
          <For each={secretAccessToasts()}>
            {(toast) => (
              <div
                role="status"
                aria-live="polite"
                class="pointer-events-auto secret-toast-enter relative w-[390px] max-w-full overflow-hidden rounded-xl border border-warn-border border-l-[3px] border-l-warn bg-surface-2 shadow-[0_18px_48px_rgba(0,0,0,0.68),0_0_0_1px_rgba(251,191,36,0.14)]"
              >
                <div class="flex items-start gap-3 px-3.5 py-3">
                  <div class="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-warn-border/70 bg-warn-bg text-warn">
                    <IconKey class="h-4 w-4" />
                  </div>
                  <div class="min-w-0 flex-1">
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-[13px] font-semibold leading-tight text-fg">
                        Secret read by Claude
                      </span>
                      <button
                        type="button"
                        onClick={() => dismissSecretAccessToast(toast.id)}
                        title="Dismiss notification"
                        aria-label="Dismiss secret access notification"
                        class="flex h-6 w-6 shrink-0 items-center justify-center rounded-md text-fg-muted hover:bg-surface-3 hover:text-fg transition cursor-pointer"
                      >
                        <IconX class="h-3.5 w-3.5" />
                      </button>
                    </div>
                    <div class="mt-2 flex flex-wrap items-center gap-1.5">
                      <span class="rounded-md border border-warn-border/60 bg-canvas px-2 py-0.5 font-mono-code text-[12.5px] font-semibold text-warn break-all">
                        {toast.key}
                      </span>
                      <Show when={toast.env}>
                        <span class="rounded border border-border-strong bg-surface-3 px-1.5 py-0.5 font-mono-code text-[10.5px] font-medium text-fg-muted">
                          {toast.env}
                        </span>
                      </Show>
                    </div>
                    <div class="mt-2 flex items-center justify-between gap-2 text-[11.5px]">
                      <div class="min-w-0 truncate">
                        <span class="font-medium text-fg-muted">
                          {toast.agentName || 'Session'}
                        </span>
                        <span class="font-mono-code text-[11px] text-fg-subtle">
                          {' '}
                          · harbor_get_secret
                        </span>
                      </div>
                      <button
                        type="button"
                        onClick={() => setSecretAccessToastsEnabled(false)}
                        title="Turn off secret read notifications"
                        class="shrink-0 text-[11px] font-medium text-fg-subtle hover:text-fg hover:underline underline-offset-2 transition cursor-pointer"
                      >
                        Turn off
                      </button>
                    </div>
                  </div>
                </div>
                <div class="h-[2px] w-full bg-warn/15">
                  <div class="secret-toast-progress h-full w-full bg-warn/85" />
                </div>
              </div>
            )}
          </For>
        </div>
      </Show>

      <Show when={current()}>
        {(req) => {
          const isExec = () => req().tool === 'harbor_run_with_secrets';
          const isBusy = () => busyId() === req().id;
          return (
            <div
              role="alertdialog"
              aria-label="Approve MCP secret access"
              class="fixed bottom-11 right-4 layer-toast w-[420px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border-strong bg-surface shadow-[0_20px_52px_rgba(0,0,0,0.62)]"
            >
            {/* Header */}
            <div class="px-4 pt-3.5 pb-2.5">
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-2 min-w-0">
                  <span class="h-2 w-2 shrink-0 rounded-full bg-warn" />
                  <span class="text-xs font-semibold text-fg truncate">
                    {isExec()
                      ? 'Allow command with secret'
                      : 'Allow reading secret'}
                  </span>
                </div>
                <div class="flex items-center gap-1.5 shrink-0">
                  <span class="text-xs text-fg-subtle truncate max-w-[140px]">
                    {req().agentName}
                  </span>
                  <Show when={remaining() > 0}>
                    <span class="rounded border border-border-strong bg-canvas px-1.5 py-px font-mono-code text-[10px] text-fg-muted tabular-nums">
                      +{remaining()}
                    </span>
                  </Show>
                </div>
              </div>

              <div class="mt-2 flex flex-wrap items-center gap-1.5">
                <For each={req().secretKeys}>
                  {(key) => (
                    <span class="rounded-md border border-border bg-canvas px-2 py-0.5 font-mono-code text-[11px] font-medium text-fg">
                      {key}
                    </span>
                  )}
                </For>
              </div>
            </div>

            {/* Command / Read Warning */}
            <div class="px-4 pb-3">
              <Show
                when={req().command}
                fallback={
                  <p class="rounded-lg border border-warn-border/40 bg-warn-bg/40 px-3 py-2 text-xs text-warn">
                    Raw value will be sent into Claude&apos;s context.
                  </p>
                }
              >
                {(cmd) => (
                  <div class="max-h-36 overflow-y-auto rounded-lg border border-border/80 bg-canvas px-3 py-2 font-mono-code text-xs leading-relaxed text-fg-muted whitespace-pre-wrap break-words select-text">
                    <span class="text-fg-subtle select-none">$ </span>
                    {cmd()}
                  </div>
                )}
              </Show>
            </div>

            {/* Calm Split Footer */}
            <div class="flex items-center justify-between gap-2 border-t border-border/70 bg-canvas/50 px-3.5 py-2.5">
              <button
                type="button"
                disabled={isBusy()}
                onClick={() => void decide(req().id, 'deny')}
                class="rounded-md px-2.5 py-1 text-xs font-medium text-fg-muted hover:bg-danger-bg/60 hover:text-danger disabled:opacity-50 transition cursor-pointer"
              >
                Deny
              </button>
              <div class="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={isBusy()}
                  onClick={() => void decide(req().id, 'allow_session')}
                  class="rounded-md border border-border-strong bg-surface px-2.5 py-1 text-xs font-medium text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-50 transition cursor-pointer"
                >
                  Allow session
                </button>
                <button
                  type="button"
                  disabled={isBusy()}
                  onClick={() => void decide(req().id, 'allow_once')}
                  class="rounded-md bg-primary-bg px-3 py-1 text-xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-50 transition cursor-pointer"
                >
                  Allow once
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
