import { createMemo, createSignal, For, Show } from 'solid-js';
import {
  activeAgentId,
  assignDockSlot,
  type DockSlotIndex,
  dockSlots,
  getAgentStats,
  promoteDockSlot,
  setNewAgentModalOpen,
  state,
} from '../store/harborStore';
import { AGENT_STATUS_META } from './AgentMeta';
import {
  IconArrowUp,
  IconChevronDown,
  IconPlus,
  IconX,
} from './Icons';
import { SessionPicker } from './SessionPicker';
import { XtermCanvas } from './XtermCanvas';

const SLOTS: DockSlotIndex[] = [0, 1, 2];

export function MultiAgentDock() {
  const [openSlot, setOpenSlot] = createSignal<DockSlotIndex | null>(null);

  const otherAgentsCount = createMemo(
    () => state.agents.filter((a) => a.id !== activeAgentId()).length,
  );

  const assignedSlotCount = createMemo(() => {
    let last = 0;
    const slots = dockSlots();
    slots.forEach((id, idx) => {
      if (id) last = idx + 1;
    });
    return last;
  });

  const visibleSlots = createMemo<DockSlotIndex[]>(() => {
    const count = Math.min(
      3,
      Math.max(otherAgentsCount(), assignedSlotCount()),
    );
    return SLOTS.slice(0, count);
  });

  const gridColsClass = () => {
    const n = visibleSlots().length;
    if (n <= 1) return 'grid-cols-1';
    if (n === 2) return 'grid-cols-2';
    return 'grid-cols-3';
  };

  return (
    <Show
      when={visibleSlots().length > 0}
      fallback={
        <div class="flex h-full flex-col items-center justify-center gap-2.5 bg-canvas p-6 text-center">
          <p class="text-xs text-fg-subtle">
            Start another session to compare agents side by side.
          </p>
          <button
            type="button"
            onClick={() => setNewAgentModalOpen(true)}
            class="inline-flex items-center gap-1.5 rounded border border-border bg-surface hover:border-border-strong px-2.5 py-1 text-[11px] font-medium text-fg transition cursor-pointer"
          >
            <IconPlus class="h-3.5 w-3.5" />
            <span>New session</span>
          </button>
        </div>
      }
    >
      <div
        class={`grid h-full w-full ${gridColsClass()} grid-rows-[minmax(0,1fr)] overflow-hidden divide-x divide-border bg-canvas`}
      >
        <For each={visibleSlots()}>
          {(slotIdx) => {
            const slotAgentId = () => dockSlots()[slotIdx];
            const agent = () => {
              const id = slotAgentId();
              return id ? state.agents.find((a) => a.id === id) : undefined;
            };
            const isOpen = () => openSlot() === slotIdx;

            return (
              <div class="flex h-full min-h-0 min-w-0 flex-col overflow-hidden bg-canvas">
                <Show
                  when={agent()}
                  fallback={
                    <div class="flex h-full flex-col items-center justify-center gap-2 p-3 text-center">
                      <div class="relative flex items-center" data-slot-picker>
                        <button
                          type="button"
                          aria-label={`Assign session to slot ${slotIdx + 1}`}
                          aria-haspopup="menu"
                          aria-expanded={isOpen()}
                          onClick={() => setOpenSlot(isOpen() ? null : slotIdx)}
                          class="inline-flex items-center gap-1 rounded border border-border bg-surface hover:border-border-strong px-2.5 py-1 text-[11px] text-fg-muted hover:text-fg transition cursor-pointer"
                        >
                          <span>Assign session</span>
                          <IconChevronDown class="h-3 w-3 text-fg-subtle" />
                        </button>
                        <SessionPicker
                          title={`Slot ${slotIdx + 1} session`}
                          open={isOpen()}
                          selectedId={slotAgentId()}
                          anchorSelector="[data-slot-picker]"
                          alignRight={slotIdx === visibleSlots().length - 1}
                          showNew
                          onSelect={(id) => assignDockSlot(slotIdx, id)}
                          onNew={() => setNewAgentModalOpen(true)}
                          onClose={() => setOpenSlot(null)}
                        />
                      </div>
                    </div>
                  }
                >
                {(ag) => {
                  const stats = () => getAgentStats(ag());
                  const tooltip = () => {
                    const branch =
                      ag().targets[0]?.branch ?? ag().targets[0]?.name ?? '';
                    return `${ag().name}${branch ? ` (${branch})` : ''} · +${stats().additions} -${stats().deletions} · Double-click to move to Main`;
                  };

                  return (
                    <>
                      {/* Compact tile header */}
                      <div
                        onDblClick={() => promoteDockSlot(slotIdx)}
                        title={tooltip()}
                        class="relative flex h-8 shrink-0 items-center justify-between gap-1.5 border-b border-border bg-surface px-2"
                      >
                        <div
                          class="relative flex flex-1 items-center min-w-0"
                          data-slot-picker
                        >
                          <button
                            type="button"
                            aria-haspopup="menu"
                            aria-expanded={isOpen()}
                            onClick={(e) => {
                              e.stopPropagation();
                              setOpenSlot(isOpen() ? null : slotIdx);
                            }}
                            onDblClick={(e) => e.stopPropagation()}
                            title="Switch session in this slot"
                            class="inline-flex max-w-full items-center gap-1.5 rounded px-1.5 py-0.5 hover:bg-surface-2 min-w-0 transition cursor-pointer"
                          >
                            <span
                              class={`h-1.5 w-1.5 shrink-0 rounded-full ${AGENT_STATUS_META[ag().status].dotClass}`}
                            />
                            <span class="truncate text-xs font-medium text-fg">
                              {ag().name}
                            </span>
                            <IconChevronDown class="h-3 w-3 shrink-0 text-fg-subtle" />
                          </button>

                          <SessionPicker
                            title={`Slot ${slotIdx + 1} session`}
                            open={isOpen()}
                            selectedId={slotAgentId()}
                            anchorSelector="[data-slot-picker]"
                            alignRight={slotIdx === visibleSlots().length - 1}
                            showClear
                            showNew
                            onSelect={(id) => assignDockSlot(slotIdx, id)}
                            onClear={() => assignDockSlot(slotIdx, null)}
                            onNew={() => setNewAgentModalOpen(true)}
                            onClose={() => setOpenSlot(null)}
                          />
                        </div>

                        <div class="flex items-center gap-0.5 shrink-0">
                          <button
                            type="button"
                            aria-label={`Swap ${ag().name} into main`}
                            title="Swap into Main (top)"
                            onClick={(e) => {
                              e.stopPropagation();
                              promoteDockSlot(slotIdx);
                            }}
                            class="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                          >
                            <IconArrowUp class="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Clear slot ${slotIdx + 1}`}
                            title="Clear slot"
                            onClick={(e) => {
                              e.stopPropagation();
                              assignDockSlot(slotIdx, null);
                            }}
                            class="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                          >
                            <IconX class="h-3 w-3" />
                          </button>
                        </div>
                      </div>

                      {/* Compact interactive terminal contained strictly within column */}
                      <div class="flex-1 min-h-0 min-w-0 overflow-hidden">
                        <XtermCanvas
                          agentId={ag().id}
                          fontSize={11.5}
                          compact
                        />
                      </div>
                    </>
                  );
                }}
              </Show>
            </div>
          );
        }}
      </For>
    </div>
    </Show>
  );
}
