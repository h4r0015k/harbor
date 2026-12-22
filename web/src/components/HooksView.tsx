import { Show } from 'solid-js';
import {
  closeHooks,
  fetchHooksData,
  hooks,
  hooksError,
  hooksLoading,
  hooksTab,
  openInboxCount,
  pendingOutboxCount,
  setHooksTab,
} from '../store/harborStore';
import { IconRotate, IconWebhook, IconX } from './Icons';
import { HooksInboxTab } from './hooks/HooksInboxTab';
import { HooksOutboxTab } from './hooks/HooksOutboxTab';
import { HooksRegistryTab } from './hooks/HooksRegistryTab';

export function HooksView() {
  return (
    <div class="flex h-full flex-col bg-canvas text-fg">
      <div class="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border px-4 bg-surface">
        <div class="flex items-center gap-3 min-w-0">
          <div class="flex items-center gap-2 shrink-0">
            <IconWebhook class="h-4 w-4 text-accent" />
            <h2 class="text-sm font-semibold tracking-tight">Hooks</h2>
          </div>

          <div
            role="tablist"
            aria-label="Hooks sections"
            class="inline-flex items-center rounded-lg border border-border bg-canvas p-0.5 text-xs"
          >
            <button
              type="button"
              role="tab"
              aria-selected={hooksTab() === 'inbox'}
              onClick={() => setHooksTab('inbox')}
              class={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition cursor-pointer ${
                hooksTab() === 'inbox'
                  ? 'bg-surface-2 text-fg font-medium'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              <span>Inbox</span>
              <Show when={openInboxCount() > 0}>
                <span class="rounded-full bg-accent/15 px-1.5 py-px font-mono-code text-[10px] text-accent tabular-nums">
                  {openInboxCount()}
                </span>
              </Show>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={hooksTab() === 'outbox'}
              onClick={() => setHooksTab('outbox')}
              class={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition cursor-pointer ${
                hooksTab() === 'outbox'
                  ? 'bg-surface-2 text-fg font-medium'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              <span>Outbox</span>
              <Show when={pendingOutboxCount() > 0}>
                <span class="rounded-full bg-warn-bg border border-warn-border px-1.5 py-px font-mono-code text-[10px] text-warn tabular-nums">
                  {pendingOutboxCount()}
                </span>
              </Show>
            </button>

            <button
              type="button"
              role="tab"
              aria-selected={hooksTab() === 'hooks'}
              onClick={() => setHooksTab('hooks')}
              class={`inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 transition cursor-pointer ${
                hooksTab() === 'hooks'
                  ? 'bg-surface-2 text-fg font-medium'
                  : 'text-fg-muted hover:text-fg'
              }`}
            >
              <span>Hooks</span>
              <span class="font-mono-code text-[10px] text-fg-subtle tabular-nums">
                {hooks().length}
              </span>
            </button>
          </div>
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={hooksLoading()}
            onClick={() => void fetchHooksData()}
            title="Refresh hooks"
            class="inline-flex items-center gap-1 rounded-md border border-border px-2 py-1 text-xs text-fg-muted hover:border-border-strong hover:text-fg disabled:opacity-50 transition cursor-pointer"
          >
            <IconRotate
              class={`h-3 w-3 ${hooksLoading() ? 'animate-spin' : ''}`}
            />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            aria-label="Close Hooks"
            title="Close (Esc)"
            onClick={() => closeHooks()}
            class="flex h-7 w-7 items-center justify-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
          >
            <IconX class="h-4 w-4" />
          </button>
        </div>
      </div>

      <Show when={hooksError()}>
        <div class="border-b border-danger-border bg-danger-bg px-4 py-2 text-xs text-danger">
          {hooksError()}
        </div>
      </Show>

      <div class="flex-1 min-h-0 overflow-hidden">
        <Show when={hooksTab() === 'inbox'}>
          <HooksInboxTab />
        </Show>
        <Show when={hooksTab() === 'outbox'}>
          <HooksOutboxTab />
        </Show>
        <Show when={hooksTab() === 'hooks'}>
          <HooksRegistryTab />
        </Show>
      </div>
    </div>
  );
}
