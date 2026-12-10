import { createSignal, For, Show } from 'solid-js';
import {
  pendingSecretApprovals,
  resolveSecretApproval,
} from '../store/harborStore';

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
    <Show when={current()}>
      {(req) => {
        const isExec = () => req().tool === 'harbor_run_with_secrets';
        const isBusy = () => busyId() === req().id;
        return (
          <div
            role="alertdialog"
            aria-label="Approve MCP secret access"
            class="fixed bottom-11 right-4 z-50 w-[420px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-xl border border-border-strong bg-surface shadow-[0_20px_52px_rgba(0,0,0,0.62)]"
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
  );
}
