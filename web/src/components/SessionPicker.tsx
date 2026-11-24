import { For, Show } from 'solid-js';
import { useDismissible } from '../lib/useDismissible';
import { getAgentPlacement, state } from '../store/harborStore';
import { AGENT_STATUS_META } from './AgentMeta';
import { IconCheck, IconPlus, IconX } from './Icons';

interface SessionPickerProps {
  title: string;
  open: boolean;
  selectedId: string | null;
  anchorSelector: string;
  alignRight?: boolean;
  showClear?: boolean;
  showNew?: boolean;
  onSelect: (agentId: string) => void;
  onClear?: () => void;
  onNew?: () => void;
  onClose: () => void;
}

export function SessionPicker(props: SessionPickerProps) {
  useDismissible(
    () => props.open,
    () => props.anchorSelector,
    () => props.onClose(),
  );

  return (
    <Show when={props.open}>
      <div
        role="menu"
        aria-label={props.title}
        onClick={(e) => e.stopPropagation()}
        onDblClick={(e) => e.stopPropagation()}
        class={`absolute top-full mt-1 z-30 w-56 rounded-md border border-border-strong bg-surface py-1 shadow-xl ${
          props.alignRight ? 'right-0' : 'left-0'
        }`}
      >
        <div class="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-fg-subtle">
          {props.title}
        </div>

        <div class="max-h-52 overflow-y-auto">
          <For each={state.agents}>
            {(candidate) => {
              const isCurrent = () => props.selectedId === candidate.id;
              const place = () => getAgentPlacement(candidate.id);
              return (
                <button
                  type="button"
                  role="menuitemradio"
                  aria-checked={isCurrent()}
                  onClick={() => {
                    props.onSelect(candidate.id);
                    props.onClose();
                  }}
                  class={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                    isCurrent()
                      ? 'bg-surface-2 text-fg font-medium'
                      : 'text-fg-muted hover:bg-surface-2 hover:text-fg'
                  }`}
                >
                  <div class="flex items-center gap-2 min-w-0">
                    <span
                      class={`h-1.5 w-1.5 shrink-0 rounded-full ${AGENT_STATUS_META[candidate.status].dotClass}`}
                    />
                    <span class="truncate">{candidate.name}</span>
                  </div>
                  <div class="flex items-center gap-1.5 shrink-0">
                    <Show when={place()}>
                      {(label) => (
                        <span class="font-mono-code text-[10px] text-fg-subtle">
                          {label()}
                        </span>
                      )}
                    </Show>
                    <Show when={isCurrent()}>
                      <IconCheck class="h-3 w-3 text-fg" />
                    </Show>
                  </div>
                </button>
              );
            }}
          </For>
        </div>

        <Show when={(props.showClear && props.selectedId !== null) || props.showNew}>
          <div class="my-1 border-t border-border" />
        </Show>

        <Show when={props.showClear && props.selectedId !== null}>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              props.onClear?.();
              props.onClose();
            }}
            class="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] text-fg-muted hover:bg-surface-2 hover:text-fg cursor-pointer"
          >
            <IconX class="h-3 w-3" />
            <span>Clear slot</span>
          </button>
        </Show>

        <Show when={props.showNew}>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              props.onClose();
              props.onNew?.();
            }}
            class="flex w-full items-center gap-2 px-2.5 py-1.5 text-left text-[11px] text-fg-muted hover:bg-surface-2 hover:text-fg cursor-pointer"
          >
            <IconPlus class="h-3 w-3" />
            <span>New session...</span>
          </button>
        </Show>
      </div>
    </Show>
  );
}
