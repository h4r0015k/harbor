import { createEffect, createSignal, For, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { daemonBaseUrl, IS_HOSTED_BUILD, isMockMode } from '../../lib/api';
import { getThemeDefinition } from '../../lib/themes';
import {
  activeAgentId,
  activeAgents,
  closeHooks,
  closeSecrets,
  cycleTheme,
  getAgentPaneNumber,
  getAgentStats,
  hooksOpen,
  openAgentInSplit,
  openHooks,
  openInboxCount,
  openNewAgentModal,
  openSecrets,
  pendingOutboxCount,
  secretsLocked,
  secretsOpen,
  selectAgent,
  setDraggingAgentId,
  setSidebarCompact,
  sidebarCompact,
  switchToPreviewMode,
  theme,
} from '../../store/harborStore';
import { AGENT_STATUS_META } from '../AgentMeta';
import {
  IconChevronRight,
  IconKey,
  IconMoon,
  IconPlus,
  IconSun,
  IconWebhook,
} from '../Icons';

export interface CompactAgentRailProps {
  onDragStartAgent: (e: DragEvent, agentId: string) => void;
}

function agentMonogram(name: string): string {
  const parts = name
    .trim()
    .split(/[-_\s]+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return name.trim().slice(0, 2).toUpperCase() || 'AG';
}

export function CompactAgentRail(props: CompactAgentRailProps) {
  const [hoveredRail, setHoveredRail] = createSignal<{
    agentId: string;
    top: number;
    left: number;
  } | null>(null);

  createEffect(() => {
    if (!sidebarCompact()) {
      setHoveredRail(null);
    }
  });

  const showRailBubble = (agentId: string, el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    const top = Math.max(
      56,
      Math.min(rect.top + rect.height / 2, window.innerHeight - 72),
    );
    setHoveredRail({
      agentId,
      top,
      left: rect.right + 10,
    });
  };

  const currentTheme = () => getThemeDefinition(theme());

  return (
    <>
      <div class="flex h-10 shrink-0 items-center justify-center border-b border-border">
        <button
          type="button"
          aria-label="Expand sidebar"
          title="Expand sidebar"
          onClick={() => setSidebarCompact(false)}
          class="flex h-6 w-6 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
        >
          <IconChevronRight class="h-3.5 w-3.5" />
        </button>
      </div>

      <ul
        onScroll={() => setHoveredRail(null)}
        class="flex-1 overflow-y-auto py-2 space-y-1.5 flex flex-col items-center"
      >
        <For each={activeAgents()}>
          {(agent) => {
            const isSelected = () =>
              activeAgentId() === agent.id && !secretsOpen() && !hooksOpen();
            const meta = () => AGENT_STATUS_META[agent.status];
            const paneNumber = () => getAgentPaneNumber(agent.id);

            return (
              <li>
                <button
                  type="button"
                  draggable={true}
                  onMouseEnter={(e) =>
                    showRailBubble(agent.id, e.currentTarget)
                  }
                  onMouseLeave={() => setHoveredRail(null)}
                  onFocus={(e) =>
                    showRailBubble(agent.id, e.currentTarget)
                  }
                  onBlur={() => setHoveredRail(null)}
                  onDragStart={(e) => {
                    setHoveredRail(null);
                    props.onDragStartAgent(e, agent.id);
                  }}
                  onDragEnd={() => setDraggingAgentId(null)}
                  aria-label={`${agent.name} (${meta().label})`}
                  aria-current={isSelected() ? 'true' : undefined}
                  onClick={(e) =>
                    e.shiftKey
                      ? openAgentInSplit(agent.id, 'right')
                      : selectAgent(agent.id)
                  }
                  class={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-md border text-xs font-semibold tracking-tight transition cursor-pointer ${
                    isSelected()
                      ? 'border-border-strong bg-surface-2 text-fg'
                      : 'border-border bg-canvas text-fg-muted hover:border-border-strong hover:text-fg'
                  }`}
                >
                  <Show when={isSelected()}>
                    <span class="absolute -left-[8px] inset-y-1.5 w-[2px] rounded-r bg-accent" />
                  </Show>

                  <span>{agentMonogram(agent.name)}</span>

                  <span
                    class={`absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full ring-2 ring-surface ${meta().dotClass}`}
                  />

                  <Show when={paneNumber()}>
                    {(num) => (
                      <span class="absolute -bottom-1 -right-1 rounded bg-surface-2 border border-border px-1 font-mono-code text-2xs leading-tight text-fg-muted">
                        {num()}
                      </span>
                    )}
                  </Show>
                </button>
              </li>
            );
          }}
        </For>
      </ul>

      <Show when={hoveredRail()}>
        {(pos) => {
          const hoveredAgent = () =>
            activeAgents().find((a) => a.id === pos().agentId);
          return (
            <Show when={hoveredAgent()}>
              {(agent) => {
                const meta = () => AGENT_STATUS_META[agent().status];
                const stats = () => getAgentStats(agent());
                const targetSummary = () =>
                  agent()
                    .targets.map((t) =>
                      t.branch ? `${t.name}:${t.branch}` : t.name,
                    )
                    .join(', ');
                return (
                  <Portal>
                    <div
                      role="tooltip"
                      style={{
                        top: `${pos().top}px`,
                        left: `${pos().left}px`,
                        transform: 'translateY(-50%)',
                      }}
                      class="fixed z-50 pointer-events-none select-none"
                    >
                      <div class="relative w-64 rounded-xl border border-border-strong/90 bg-surface/95 px-3 py-2.5 backdrop-blur-md shadow-[0_14px_34px_rgba(0,0,0,0.52),inset_0_1px_0_rgba(255,255,255,0.05)]">
                        <span class="absolute -left-1.5 top-1/2 -translate-y-1/2 h-2.5 w-2.5 rotate-45 border-l border-b border-border-strong/90 bg-surface" />

                        <div class="flex items-center justify-between gap-2">
                          <span class="text-xs font-semibold text-fg truncate">
                            {agent().name}
                          </span>
                          <span class="inline-flex items-center gap-1.5 rounded-full border border-border bg-canvas/80 px-1.5 py-0.5 text-[10px] font-medium text-fg-muted shrink-0">
                            <span
                              class={`h-1.5 w-1.5 rounded-full ${meta().dotClass}`}
                            />
                            <span>{meta().label}</span>
                          </span>
                        </div>

                        <Show when={agent().statusDetail}>
                          <div class="mt-1 text-[11px] leading-snug text-fg-muted line-clamp-2">
                            {agent().statusDetail}
                          </div>
                        </Show>

                        <div class="mt-1.5 flex items-center justify-between gap-2 text-[11px]">
                          <span class="font-mono-code text-fg-subtle truncate">
                            {targetSummary() || agent().cwd}
                          </span>
                          <span class="font-mono-code tabular-nums shrink-0 space-x-1">
                            <span class="text-ok">+{stats().additions}</span>
                            <span class="text-danger">-{stats().deletions}</span>
                          </span>
                        </div>

                        <div class="mt-2 flex items-center justify-between border-t border-border/60 pt-1.5 text-[10px] text-fg-subtle">
                          <span>Drag to terminal</span>
                          <span>
                            <kbd class="rounded border border-border bg-canvas/70 px-1 py-px font-mono-code text-[9px] text-fg-muted">
                              Shift+Click
                            </kbd>{' '}
                            split
                          </span>
                        </div>
                      </div>
                    </div>
                  </Portal>
                );
              }}
            </Show>
          );
        }}
      </Show>

      <div class="shrink-0 border-t border-border py-2 flex flex-col items-center gap-1">
        <button
          type="button"
          aria-label="External hooks"
          aria-current={hooksOpen() ? 'page' : undefined}
          title={
            pendingOutboxCount() > 0
              ? `Hooks (${pendingOutboxCount()} pending push)`
              : openInboxCount() > 0
                ? `Hooks (${openInboxCount()} unread)`
                : 'Hooks'
          }
          onClick={() => (hooksOpen() ? closeHooks() : openHooks())}
          class={`relative flex h-7 w-7 items-center justify-center rounded border transition cursor-pointer ${
            hooksOpen()
              ? 'border-border-strong bg-surface-2 text-fg'
              : 'border-transparent text-fg-subtle hover:bg-surface-2 hover:text-fg'
          }`}
        >
          <Show when={hooksOpen()}>
            <span class="absolute -left-[12px] inset-y-1 w-[2px] rounded-r bg-accent" />
          </Show>
          <Show when={pendingOutboxCount() > 0}>
            <span class="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-warn" />
          </Show>
          <Show when={pendingOutboxCount() === 0 && openInboxCount() > 0}>
            <span class="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-accent" />
          </Show>
          <IconWebhook class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label="Secrets vault"
          aria-current={secretsOpen() ? 'page' : undefined}
          title={secretsLocked() ? 'Secrets vault (locked)' : 'Secrets vault'}
          onClick={() => (secretsOpen() ? closeSecrets() : openSecrets())}
          class={`relative flex h-7 w-7 items-center justify-center rounded border transition cursor-pointer ${
            secretsOpen()
              ? 'border-border-strong bg-surface-2 text-fg'
              : 'border-transparent text-fg-subtle hover:bg-surface-2 hover:text-fg'
          }`}
        >
          <Show when={secretsOpen()}>
            <span class="absolute -left-[12px] inset-y-1 w-[2px] rounded-r bg-accent" />
          </Show>
          <Show when={secretsLocked()}>
            <span class="absolute top-1 right-1 h-1.5 w-1.5 rounded-full bg-warn" />
          </Show>
          <IconKey class="h-3.5 w-3.5" />
        </button>
        <button
          type="button"
          aria-label={`Switch theme (${currentTheme().name})`}
          title={`Theme: ${currentTheme().name} (Alt+T)`}
          onClick={cycleTheme}
          class="flex h-7 w-7 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
        >
          <Show
            when={currentTheme().colorScheme === 'light'}
            fallback={<IconSun class="h-3.5 w-3.5" />}
          >
            <IconMoon class="h-3.5 w-3.5" />
          </Show>
        </button>
        <button
          type="button"
          aria-label="Spawn new agent"
          title="Spawn new agent"
          onClick={() => openNewAgentModal()}
          class="flex h-7 w-7 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
        >
          <IconPlus class="h-3.5 w-3.5" />
        </button>
        <Show when={IS_HOSTED_BUILD && !isMockMode()}>
          <button
            type="button"
            aria-label="Connected to local daemon — switch to preview"
            title={`Connected: ${daemonBaseUrl()} (click to switch to preview)`}
            onClick={() => void switchToPreviewMode()}
            class="flex h-7 w-7 items-center justify-center rounded hover:bg-surface-2 transition cursor-pointer"
          >
            <span class="h-2 w-2 rounded-full bg-ok" />
          </button>
        </Show>
      </div>
    </>
  );
}
