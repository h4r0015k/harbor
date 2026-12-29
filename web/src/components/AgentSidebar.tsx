import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';
import { api, daemonBaseUrl, IS_HOSTED_BUILD, isMockMode } from '../lib/api';
import { agentRecencyMs } from '../lib/format';
import type { VersionInfo } from '../lib/api/types';
import type { Agent } from '../types';
import {
  activeAgentId,
  activeAgents,
  archivedAgents,
  closeHooks,
  closeSecrets,
  deleteAgentPermanently,
  hooks,
  hooksOpen,
  needsAttentionCount,
  openHooks,
  openInboxCount,
  openNewAgentModal,
  openSecrets,
  pendingOutboxCount,
  restoreAgent,
  secrets,
  secretsLocked,
  secretsOpen,
  setDraggingAgentId,
  setShortcutsModalOpen,
  setSidebarCompact,
  sidebarCompact,
  switchToPreviewMode,
} from '../store/harborStore';
import {
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconHelpCircle,
  IconKey,
  IconPlus,
  IconRotate,
  IconTrash,
  IconWebhook,
} from './Icons';
import { AgentSidebarRow } from './sidebar/AgentSidebarRow';
import { CompactAgentRail } from './sidebar/CompactAgentRail';

function formatShortVersion(raw: string): string {
  const trimmed = raw.trim();
  const describeMatch = trimmed.match(/^(v?\d+\.\d+\.\d+)-\d+-g[0-9a-f]+(?:-dirty)?$/i);
  if (describeMatch) {
    return `${describeMatch[1]}-dev`;
  }
  return trimmed.replace(/-dirty$/i, '-dev');
}

function startAgentDrag(e: DragEvent, agentId: string) {
  if (e.dataTransfer) {
    e.dataTransfer.setData('application/x-harbor-agent', agentId);
    e.dataTransfer.setData('text/plain', agentId);
    e.dataTransfer.effectAllowed = 'copyMove';
  }
  setDraggingAgentId(agentId);
}

export function AgentSidebar() {
  const [editingId, setEditingId] = createSignal<string | null>(null);
  const [archivedOpen, setArchivedOpen] = createSignal(false);
  const [confirmDeleteId, setConfirmDeleteId] = createSignal<string | null>(
    null,
  );
  const [collapsedParents, setCollapsedParents] = createSignal<
    Record<string, boolean>
  >({});
  const [linkingAgentId, setLinkingAgentId] = createSignal<string | null>(null);
  const [nowMs, setNowMs] = createSignal(Date.now());
  let listScrollRef: HTMLDivElement | undefined;
  const [versionInfo, setVersionInfo] = createSignal<VersionInfo | null>(
    import.meta.env.VITE_APP_VERSION
      ? { version: String(import.meta.env.VITE_APP_VERSION) }
      : null,
  );

  onMount(() => {
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    onCleanup(() => window.clearInterval(timer));
    void api
      .getVersion()
      .then((info) => {
        if (info?.version) setVersionInfo(info);
      })
      .catch(() => {
        // Ignore version lookup failures
      });
  });

  createEffect(() => {
    const id = activeAgentId();
    if (!id || sidebarCompact()) return;
    queueMicrotask(() => {
      if (!listScrollRef) return;
      const escaped = typeof CSS !== 'undefined' && CSS.escape ? CSS.escape(id) : id;
      const el = listScrollRef.querySelector<HTMLElement>(`[data-agent-id="${escaped}"]`);
      el?.scrollIntoView({ block: 'nearest' });
    });
  });

  const activeIdSet = createMemo(
    () => new Set(activeAgents().map((a) => a.id)),
  );

  const childrenByParent = createMemo(() => {
    const map = new Map<string, Agent[]>();
    const ids = activeIdSet();
    for (const agent of activeAgents()) {
      if (agent.parentId && ids.has(agent.parentId)) {
        const list = map.get(agent.parentId) ?? [];
        list.push(agent);
        map.set(agent.parentId, list);
      }
    }
    return map;
  });

  const topLevelAgents = createMemo(() => {
    const list = activeAgents();
    const ids = activeIdSet();
    const childMap = childrenByParent();
    const top = list.filter((a) => !a.parentId || !ids.has(a.parentId));
    return top
      .map((agent, index) => {
        let best = agentRecencyMs(agent);
        for (const child of childMap.get(agent.id) ?? []) {
          const cTs = agentRecencyMs(child);
          if (cTs > best) best = cTs;
        }
        return { agent, index, best };
      })
      .sort((a, b) => (b.best !== a.best ? b.best - a.best : a.index - b.index))
      .map((entry) => entry.agent);
  });

  const toggleParentCollapsed = (e: MouseEvent, parentId: string) => {
    e.stopPropagation();
    setCollapsedParents((prev) => ({
      ...prev,
      [parentId]: !prev[parentId],
    }));
  };

  const startEditing = (agent: Agent, e?: MouseEvent) => {
    e?.stopPropagation();
    setConfirmDeleteId(null);
    setEditingId(agent.id);
  };

  return (
    <aside
      aria-label="Agent sessions"
      class="flex h-full flex-col bg-surface border-r border-border"
    >
      <Show
        when={!sidebarCompact()}
        fallback={<CompactAgentRail onDragStartAgent={startAgentDrag} />}
      >
        {/* Expanded Sidebar View */}
        <div class="flex h-10 shrink-0 items-center justify-between gap-2 px-3 border-b border-border">
          <div class="flex items-center gap-1.5 min-w-0 flex-1">
            <span class="shrink-0 whitespace-nowrap text-md font-semibold tracking-tight text-fg">
              harbor
            </span>
            <Show when={versionInfo()}>
              {(ver) => (
                <span
                  title={[ver().version, ver().commit, ver().buildDate]
                    .filter(Boolean)
                    .join(' · ')}
                  class="font-mono-code text-[10px] text-fg-subtle truncate min-w-0"
                >
                  {formatShortVersion(ver().version)}
                </span>
              )}
            </Show>
          </div>

          <div class="flex items-center gap-1.5 shrink-0">
            <Show when={needsAttentionCount() > 0}>
              <span
                title="Agents waiting for your input"
                class="shrink-0 whitespace-nowrap leading-none rounded bg-warn-bg border border-warn-border px-1.5 py-0.5 text-2xs font-medium text-warn tabular-nums"
              >
                {needsAttentionCount()} attn
              </span>
            </Show>
            <button
              type="button"
              aria-label="Collapse sidebar to compact rail"
              title="Switch to compact rail"
              onClick={() => setSidebarCompact(true)}
              class="flex h-6 w-6 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
            >
              <IconChevronLeft class="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Sessions Section Header & List */}
        <div class="flex-1 min-h-0 flex flex-col">
          <div class="flex shrink-0 items-center justify-between px-3 pt-2.5 pb-1.5">
            <div class="flex items-center gap-1.5">
              <span class="text-[10px] font-semibold uppercase tracking-wider text-fg-subtle">
                Sessions
              </span>
              <span class="font-mono-code text-[10px] text-fg-subtle tabular-nums">
                {activeAgents().length}
              </span>
            </div>
            <button
              type="button"
              aria-label="Spawn new agent"
              title="Spawn new agent"
              onClick={() => openNewAgentModal()}
              class="flex h-5 w-5 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
            >
              <IconPlus class="h-3 w-3" />
            </button>
          </div>

          <div ref={listScrollRef} class="flex-1 min-h-0 overflow-y-auto">
            <Show
              when={activeAgents().length > 0}
              fallback={
                <div class="px-4 py-8 text-center text-xs text-fg-subtle">
                  No active agents. Click <span class="text-fg">+</span> to spawn a
                  session.
                </div>
              }
            >
              <ul class="px-2 pb-2 space-y-1">
                <For each={topLevelAgents()}>
                  {(agent) => (
                    <AgentSidebarRow
                      agent={agent}
                      nowMs={nowMs()}
                      isChild={false}
                      childrenByParent={childrenByParent()}
                      topLevelAgents={topLevelAgents()}
                      editingId={editingId()}
                      confirmDeleteId={confirmDeleteId()}
                      linkingAgentId={linkingAgentId()}
                      collapsedParents={collapsedParents()}
                      onStartEditing={startEditing}
                      onCancelEditing={() => setEditingId(null)}
                      onSetConfirmDeleteId={setConfirmDeleteId}
                      onSetLinkingAgentId={setLinkingAgentId}
                      onToggleParentCollapsed={toggleParentCollapsed}
                      onDragStartAgent={startAgentDrag}
                    />
                  )}
                </For>
              </ul>
            </Show>

            <Show when={archivedAgents().length > 0}>
              <div class="border-t border-border/70 bg-canvas/35">
                <button
                  type="button"
                  aria-expanded={archivedOpen()}
                  onClick={() => setArchivedOpen((v) => !v)}
                  class="flex w-full items-center justify-between px-3 py-2 text-[10px] font-semibold uppercase tracking-wider text-fg-subtle hover:text-fg-muted transition cursor-pointer"
                >
                  <span class="inline-flex items-center gap-1">
                    <Show
                      when={archivedOpen()}
                      fallback={<IconChevronRight class="h-3 w-3" />}
                    >
                      <IconChevronDown class="h-3 w-3" />
                    </Show>
                    <span>Archived ({archivedAgents().length})</span>
                  </span>
                </button>
                <Show when={archivedOpen()}>
                  <ul class="px-2 pb-2 space-y-1">
                    <For each={archivedAgents()}>
                      {(arch) => (
                        <li class="flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-xs text-fg-muted hover:bg-surface-2/50 transition-colors">
                          <div class="min-w-0 flex-1">
                            <div class="truncate font-medium text-fg-muted">
                              {arch.name}
                            </div>
                            <div class="truncate font-mono-code text-[10px] text-fg-subtle">
                              {arch.cwd}
                            </div>
                          </div>
                          <div class="flex items-center gap-1 shrink-0">
                            <button
                              type="button"
                              onClick={() => void restoreAgent(arch.id)}
                              title="Restore session"
                              class="inline-flex items-center gap-1 rounded-md border border-border bg-surface px-1.5 py-0.5 text-[10px] text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                            >
                              <IconRotate class="h-2.5 w-2.5" />
                              <span>Restore</span>
                            </button>
                            <button
                              type="button"
                              aria-label={`Delete ${arch.name} permanently`}
                              title="Delete permanently"
                              onClick={() => void deleteAgentPermanently(arch.id)}
                              class="rounded-md p-1 text-fg-subtle hover:bg-danger-bg hover:text-danger transition cursor-pointer"
                            >
                              <IconTrash class="h-3 w-3" />
                            </button>
                          </div>
                        </li>
                      )}
                    </For>
                  </ul>
                </Show>
              </div>
            </Show>
          </div>
        </div>

        {/* Bottom Utility Footer: Hooks, Secrets & Shortcuts */}
        <div class="shrink-0 border-t border-border p-2 space-y-1 bg-surface">
          <button
            type="button"
            aria-current={hooksOpen() ? 'page' : undefined}
            onClick={() => (hooksOpen() ? closeHooks() : openHooks())}
            class={`flex w-full items-center justify-between rounded-md px-2.5 py-1.5 text-xs font-medium transition cursor-pointer ${
              hooksOpen()
                ? 'bg-surface-2 text-fg ring-1 ring-border-strong'
                : 'text-fg-muted hover:bg-surface-2/60 hover:text-fg'
            }`}
          >
            <span class="flex items-center gap-2 min-w-0">
              <IconWebhook
                class={`h-3.5 w-3.5 shrink-0 ${
                  hooksOpen() ? 'text-accent' : 'text-fg-subtle'
                }`}
              />
              <span class="truncate">Hooks</span>
            </span>
            <Show
              when={pendingOutboxCount() > 0}
              fallback={
                <Show
                  when={openInboxCount() > 0}
                  fallback={
                    <span class="font-mono-code text-[10px] text-fg-subtle tabular-nums">
                      {hooks().length}
                    </span>
                  }
                >
                  <span class="rounded bg-accent/15 px-1.5 py-0.5 font-mono-code text-[10px] font-medium text-accent tabular-nums">
                    {openInboxCount()}
                  </span>
                </Show>
              }
            >
              <span class="rounded border border-warn-border bg-warn-bg px-1 py-0.5 text-[9px] font-medium text-warn tabular-nums">
                {pendingOutboxCount()} push
              </span>
            </Show>
          </button>

          <div class="flex items-center gap-1.5">
            <button
              type="button"
              aria-current={secretsOpen() ? 'page' : undefined}
              onClick={() => (secretsOpen() ? closeSecrets() : openSecrets())}
              class={`flex flex-1 min-w-0 items-center justify-between rounded-md px-2.5 py-1.5 text-xs font-medium transition cursor-pointer ${
                secretsOpen()
                  ? 'bg-surface-2 text-fg ring-1 ring-border-strong'
                  : 'text-fg-muted hover:bg-surface-2/60 hover:text-fg'
              }`}
            >
              <span class="flex items-center gap-2 min-w-0">
                <IconKey
                  class={`h-3.5 w-3.5 shrink-0 ${
                    secretsOpen() ? 'text-accent' : 'text-fg-subtle'
                  }`}
                />
                <span class="truncate">Secrets</span>
              </span>
              <Show
                when={!secretsLocked()}
                fallback={
                  <span class="rounded border border-warn-border bg-warn-bg px-1 py-0.5 text-[9px] font-medium text-warn">
                    Locked
                  </span>
                }
              >
                <span class="font-mono-code text-[10px] text-fg-subtle tabular-nums">
                  {secrets().length}
                </span>
              </Show>
            </button>

            <button
              type="button"
              aria-label="Keyboard shortcuts and theme"
              title="Shortcuts & theme (?)"
              onClick={() => setShortcutsModalOpen(true)}
              class="flex h-7 w-7 shrink-0 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
            >
              <IconHelpCircle class="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        <Show when={IS_HOSTED_BUILD && !isMockMode()}>
          <div class="shrink-0 border-t border-border px-3 py-2 flex items-center justify-between gap-2 bg-canvas text-2xs">
            <span
              class="flex items-center gap-1.5 min-w-0 font-mono-code text-fg-muted truncate"
              title={daemonBaseUrl()}
            >
              <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-ok" />
              <span class="truncate">
                {daemonBaseUrl().replace(/^https?:\/\//, '')}
              </span>
            </span>
            <button
              type="button"
              onClick={() => void switchToPreviewMode()}
              class="shrink-0 rounded border border-border px-1.5 py-0.5 text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
            >
              Preview
            </button>
          </div>
        </Show>
      </Show>
    </aside>
  );
}
