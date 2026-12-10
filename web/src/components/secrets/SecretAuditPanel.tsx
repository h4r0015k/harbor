import { For, Show } from 'solid-js';
import {
  fetchSecretAudit,
  secretAudit,
  secretAuditLoading,
} from '../../store/harborStore';
import { IconX } from '../Icons';
import { formatRelativeTime } from './secretHelpers';

interface SecretAuditPanelProps {
  onClose: () => void;
}

export function SecretAuditPanel(props: SecretAuditPanelProps) {
  const outcomeBadge = (outcome: string) => {
    if (outcome === 'allowed') {
      return 'border-ok-border bg-ok-bg/70 text-ok';
    }
    if (outcome === 'denied') {
      return 'border-danger-border bg-danger-bg/70 text-danger';
    }
    return 'border-warn-border bg-warn-bg/70 text-warn';
  };

  const modeLabel = (mode?: string) => {
    switch (mode) {
      case 'proxy':
        return 'Proxy';
      case 'script':
        return 'Script';
      case 'direct':
        return 'Direct';
      case 'raw':
        return 'Raw read';
      default:
        return '';
    }
  };

  return (
    <div class="rounded-md border border-border-strong bg-surface overflow-hidden">
      <div class="flex items-center justify-between gap-2 border-b border-border bg-surface-2/40 px-3.5 py-2.5">
        <div class="flex items-center gap-2 min-w-0">
          <span class="text-xs font-semibold text-fg">
            MCP secret access log
          </span>
          <span class="rounded border border-border bg-canvas px-1.5 py-px font-mono-code text-[10px] text-fg-subtle tabular-nums">
            {secretAudit().length}
          </span>
          <span class="hidden sm:inline text-[11px] text-fg-subtle truncate">
            Last 200 MCP secret checks &amp; reads (metadata only, current daemon run)
          </span>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={secretAuditLoading()}
            onClick={() => void fetchSecretAudit()}
            class="h-6 rounded border border-border bg-canvas px-2 text-2xs text-fg-muted hover:border-border-strong hover:text-fg disabled:opacity-50 transition cursor-pointer"
          >
            {secretAuditLoading() ? 'Refreshing…' : 'Refresh'}
          </button>
          <button
            type="button"
            onClick={() => props.onClose()}
            aria-label="Close access log"
            class="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
          >
            <IconX class="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <Show
        when={secretAudit().length > 0}
        fallback={
          <div class="px-4 py-6 text-center text-xs text-fg-subtle">
            {secretAuditLoading()
              ? 'Loading access history…'
              : 'No MCP secret accesses recorded yet in this daemon session.'}
          </div>
        }
      >
        <ul class="max-h-64 overflow-y-auto divide-y divide-border/60">
          <For each={secretAudit()}>
            {(entry) => (
              <li class="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 text-xs hover:bg-surface-2/25">
                <div class="flex flex-wrap items-center gap-1.5 min-w-0">
                  <span
                    class={`rounded border px-1.5 py-px text-[10px] font-medium uppercase ${outcomeBadge(entry.outcome)}`}
                  >
                    {entry.outcome}
                  </span>
                  <Show when={modeLabel(entry.mode)}>
                    <span class="rounded border border-border bg-canvas px-1.5 py-px font-mono-code text-[10px] text-fg-muted">
                      {modeLabel(entry.mode)}
                    </span>
                  </Show>
                  <For each={entry.keys}>
                    {(k) => (
                      <span class="rounded border border-border-strong bg-surface-2 px-1.5 py-px font-mono-code text-[11px] font-medium text-fg">
                        {k}
                      </span>
                    )}
                  </For>
                  <Show when={entry.reason}>
                    <span class="text-[11px] text-fg-subtle">
                      ({entry.reason})
                    </span>
                  </Show>
                </div>
                <div class="flex items-center gap-2 text-[11px] text-fg-subtle shrink-0">
                  <span class="text-fg-muted truncate max-w-[140px]">
                    {entry.agentName || 'Session'}
                  </span>
                  <span class="font-mono-code">{entry.tool}</span>
                  <span title={entry.at}>{formatRelativeTime(entry.at)}</span>
                </div>
              </li>
            )}
          </For>
        </ul>
      </Show>
    </div>
  );
}
