import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { daemonBaseUrl, IS_HOSTED_BUILD, isMockMode } from '../lib/api';
import { getThemeDefinition } from '../lib/themes';
import type { Agent } from '../types';
import {
  activeAgentId,
  activeAgents,
  archiveAgent,
  archivedAgents,
  cycleTheme,
  deleteAgentPermanently,
  getAgentPaneNumber,
  getAgentReviewSummary,
  getAgentStats,
  getPrimaryDisplayTargets,
  isProtectedBranch,
  linkAgentToParent,
  needsAttentionCount,
  openAgentInSplit,
  openNewAgentModal,
  openSecrets,
  secretsOpen,
  closeSecrets,
  secrets,
  renameAgent,
  restoreAgent,
  selectAgent,
  setDraggingAgentId,
  setShortcutsModalOpen,
  setSidebarCompact,
  sidebarCompact,
  switchToPreviewMode,
  theme,
} from '../store/harborStore';
import { AGENT_STATUS_META, TargetKindIcon } from './AgentMeta';
import {
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconColumns,
  IconCornerDownRight,
  IconHelpCircle,
  IconKey,
  IconLink,
  IconMoon,
  IconPencil,
  IconPlus,
  IconRepo,
  IconRotate,
  IconSun,
  IconTrash,
  IconX,
} from './Icons';
import { InlineRenameInput } from './InlineRenameInput';

function startAgentDrag(e: DragEvent, agentId: string) {
  if (e.dataTransfer) {
    e.dataTransfer.setData('application/x-harbor-agent', agentId);
    e.dataTransfer.setData('text/plain', agentId);
    e.dataTransfer.effectAllowed = 'copyMove';
  }
  setDraggingAgentId(agentId);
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
  const [hoveredRail, setHoveredRail] = createSignal<{
    agentId: string;
    top: number;
    left: number;
  } | null>(null);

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
    const ids = activeIdSet();
    return activeAgents().filter((a) => !a.parentId || !ids.has(a.parentId));
  });

  const toggleParentCollapsed = (e: MouseEvent, parentId: string) => {
    e.stopPropagation();
    setCollapsedParents((prev) => ({
      ...prev,
      [parentId]: !prev[parentId],
    }));
  };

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

  const startEditing = (agent: Agent, e?: MouseEvent) => {
    e?.stopPropagation();
    setConfirmDeleteId(null);
    setEditingId(agent.id);
  };

  const handleArchive = (e: MouseEvent, agent: Agent) => {
    e.stopPropagation();
    setConfirmDeleteId(null);
    void archiveAgent(agent.id);
  };

  const handleDirectDelete = (e: MouseEvent, agent: Agent) => {
    e.stopPropagation();
    if (confirmDeleteId() !== agent.id) {
      setConfirmDeleteId(agent.id);
      return;
    }
    setConfirmDeleteId(null);
    void deleteAgentPermanently(agent.id);
  };

  const currentTheme = () => getThemeDefinition(theme());

  const agentControlLine = (agent: Agent): { text: string; warn: boolean } | null => {
    if (agent.status === 'needs_attention' && agent.statusDetail) {
      return { text: agent.statusDetail, warn: true };
    }
    const s = getAgentReviewSummary(agent.id);
    const parts: string[] = [];
    if (s.outdated > 0) parts.push(`${s.outdated} changed`);
    if (s.unansweredDecisions > 0) {
      parts.push(
        `${s.unansweredDecisions} decision${s.unansweredDecisions === 1 ? '' : 's'}`,
      );
    }
    const needReview = s.unreviewed;
    if (needReview > 0) {
      parts.push(`${needReview} file${needReview === 1 ? '' : 's'} unreviewed`);
    }
    if (s.blockingIssues > 0) {
      parts.push(`${s.blockingIssues} high`);
    } else if (s.openIssues > 0) {
      parts.push(`${s.openIssues} issue${s.openIssues === 1 ? '' : 's'}`);
    }
    if (parts.length === 0) return null;
    return { text: parts.join(' · '), warn: s.needsHuman };
  };

  const renderAgentRow = (agent: Agent, isChild: boolean) => {
    const children = () =>
      isChild ? [] : (childrenByParent().get(agent.id) ?? []);
    const isSelected = () => activeAgentId() === agent.id && !secretsOpen();
    const meta = () => AGENT_STATUS_META[agent.status];
    const stats = () => getAgentStats(agent);
    const hasDiffStats = () =>
      stats().additions > 0 || stats().deletions > 0;
    const displayTargets = () => getPrimaryDisplayTargets(agent);
    const primaryTarget = () => displayTargets()[0];
    const isMultiTarget = () => displayTargets().length > 1;
    const targetSummary = () =>
      displayTargets()
        .map((t) => t.name)
        .join(', ');
    const protectedDirty = () =>
      displayTargets().find(
        (t) => t.filesChanged > 0 && isProtectedBranch(t.branch),
      );
    const controlLine = () => agentControlLine(agent);
    const paneNumber = () => getAgentPaneNumber(agent.id);
    const isConfirmDelete = () => confirmDeleteId() === agent.id;
    const isLinking = () => linkingAgentId() === agent.id;
    const isCollapsed = () => Boolean(collapsedParents()[agent.id]);
    const childAttnCount = () =>
      children().filter((c) => c.status === 'needs_attention').length;
    const eligibleParents = () =>
      topLevelAgents().filter(
        (p) => p.id !== agent.id && p.id !== agent.parentId,
      );

    return (
      <li
        draggable={editingId() !== agent.id && !isLinking()}
        onDragStart={(e) => {
          e.stopPropagation();
          if (editingId() === agent.id || isLinking()) {
            e.preventDefault();
            return;
          }
          startAgentDrag(e, agent.id);
        }}
        onDragEnd={() => setDraggingAgentId(null)}
        onMouseLeave={() => {
          if (confirmDeleteId() === agent.id) {
            setConfirmDeleteId(null);
          }
        }}
      >
        <div
          class={`group relative rounded-lg transition-colors ${
            isSelected()
              ? 'bg-surface-2/95 ring-1 ring-inset ring-border-strong/70'
              : 'hover:bg-surface-2/55'
          }`}
        >
          <Show when={isSelected()}>
            <div class="absolute left-0 top-2 bottom-2 w-[2.5px] rounded-r-full bg-accent" />
          </Show>

          <Show
            when={editingId() === agent.id}
            fallback={
              <button
                type="button"
                aria-current={isSelected() ? 'true' : undefined}
                onClick={(e) =>
                  e.shiftKey
                    ? openAgentInSplit(agent.id, 'right')
                    : selectAgent(agent.id)
                }
                onDblClick={(e) => startEditing(agent, e)}
                class={`block w-full rounded-lg px-2.5 text-left transition cursor-pointer ${
                  isChild ? 'py-1.5' : 'py-2'
                }`}
              >
                {/* Row 1: optional collapse toggle + status dot + name + pane/time */}
                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-1.5 min-w-0 flex-1 pr-1">
                    <Show when={children().length > 0}>
                      <span
                        role="button"
                        tabIndex={0}
                        aria-expanded={!isCollapsed()}
                        aria-label={
                          isCollapsed()
                            ? `Expand ${children().length} linked sessions`
                            : `Collapse ${children().length} linked sessions`
                        }
                        title={
                          isCollapsed()
                            ? 'Expand linked sessions'
                            : 'Collapse linked sessions'
                        }
                        onClick={(e) => toggleParentCollapsed(e, agent.id)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault();
                            toggleParentCollapsed(
                              e as unknown as MouseEvent,
                              agent.id,
                            );
                          }
                        }}
                        class="flex h-4 w-4 -ml-1 shrink-0 items-center justify-center rounded text-fg-subtle hover:bg-surface-3 hover:text-fg transition cursor-pointer"
                      >
                        <Show
                          when={isCollapsed()}
                          fallback={<IconChevronDown class="h-3 w-3" />}
                        >
                          <IconChevronRight class="h-3 w-3" />
                        </Show>
                      </span>
                    </Show>

                    <span
                      title={meta().label}
                      class={`h-2 w-2 shrink-0 rounded-full ${meta().dotClass}`}
                    />
                    <span
                      class={`truncate text-[13px] font-medium leading-tight ${
                        isSelected()
                          ? 'text-fg'
                          : 'text-fg-muted group-hover:text-fg'
                      }`}
                    >
                      {agent.name}
                    </span>
                  </div>

                  <div
                    class={`flex items-center gap-1 shrink-0 transition-opacity ${
                      isConfirmDelete()
                        ? 'opacity-0'
                        : 'group-hover:opacity-0 group-focus-within:opacity-0'
                    }`}
                  >
                    <Show when={children().length > 0 && isCollapsed()}>
                      <span class="rounded border border-border bg-canvas px-1 font-mono-code text-[10px] text-fg-muted tabular-nums">
                        {children().length} sub
                      </span>
                      <Show when={childAttnCount() > 0}>
                        <span class="rounded border border-warn-border bg-warn-bg px-1 font-mono-code text-[10px] text-warn tabular-nums">
                          {childAttnCount()} attn
                        </span>
                      </Show>
                    </Show>
                    <Show when={paneNumber()}>
                      {(num) => (
                        <span class="rounded border border-border bg-canvas px-1 font-mono-code text-[10px] text-fg-subtle">
                          {num()}
                        </span>
                      )}
                    </Show>
                    <span class="text-[10px] text-fg-subtle/80 tabular-nums">
                      {agent.updatedAt}
                    </span>
                  </div>
                </div>

                {/* Row 2: target scope(s) + PRs + diff stats */}
                <div class="mt-1 flex items-center justify-between gap-2 pl-4 text-[11px]">
                  <div class="flex items-center gap-1.5 min-w-0">
                    <Show
                      when={isMultiTarget()}
                      fallback={
                        <Show when={primaryTarget()}>
                          {(t) => (
                            <>
                              <TargetKindIcon kind={t().kind} />
                              <span class="truncate font-mono-code text-fg-subtle">
                                {t().branch ?? t().name}
                              </span>
                            </>
                          )}
                        </Show>
                      }
                    >
                      <IconRepo class="h-3 w-3 shrink-0 text-fg-subtle" />
                      <span
                        title={targetSummary()}
                        class="truncate font-mono-code text-fg-subtle"
                      >
                        {targetSummary()}
                      </span>
                      <span class="shrink-0 rounded-md border border-border bg-canvas/80 px-1.5 py-px text-[10px] text-fg-subtle tabular-nums">
                        {displayTargets().length}
                      </span>
                    </Show>

                    <Show when={protectedDirty()}>
                      {(pt) => (
                        <span
                          title={`Editing directly on ${pt().branch}`}
                          class="shrink-0 rounded border border-warn-border bg-warn-bg px-1 font-mono-code text-[10px] text-warn"
                        >
                          {pt().branch}
                        </span>
                      )}
                    </Show>

                    <For each={stats().prNumbers}>
                      {(prNum) => (
                        <span class="shrink-0 font-mono-code text-[10px] text-fg-subtle">
                          #{prNum}
                        </span>
                      )}
                    </For>
                  </div>

                  <Show when={hasDiffStats()}>
                    <div class="flex items-center gap-1 shrink-0 font-mono-code tabular-nums text-[11px]">
                      <span class="text-ok">+{stats().additions}</span>
                      <span class="text-danger">-{stats().deletions}</span>
                    </div>
                  </Show>
                </div>

                {/* Row 3: high-signal control summary */}
                <Show when={controlLine()}>
                  {(line) => (
                    <Show
                      when={line().warn}
                      fallback={
                        <p class="mt-1 pl-4 truncate text-[11px] text-fg-subtle">
                          {line().text}
                        </p>
                      }
                    >
                      <div class="mt-1.5 ml-4 inline-flex max-w-[calc(100%-1rem)] items-center rounded-md border border-warn-border/40 bg-warn-bg/60 px-1.5 py-0.5 text-[11px] font-medium text-warn">
                        <span class="truncate">{line().text}</span>
                      </div>
                    </Show>
                  )}
                </Show>
              </button>
            }
          >
            <div class="px-2.5 py-2">
              <div class="flex items-center gap-2">
                <span
                  class={`h-2 w-2 shrink-0 rounded-full ${meta().dotClass}`}
                />
                <InlineRenameInput
                  initialValue={agent.name}
                  onCommit={(nextName) => {
                    setEditingId(null);
                    void renameAgent(agent.id, nextName);
                  }}
                  onCancel={() => setEditingId(null)}
                />
              </div>
            </div>
          </Show>

          {/* Floating Row Actions Pill */}
          <Show when={editingId() !== agent.id}>
            <div
              class={`absolute right-1.5 top-1.5 flex items-center gap-0.5 rounded-md border border-border-strong/80 bg-surface/95 p-0.5 shadow-md backdrop-blur-sm transition-opacity ${
                isConfirmDelete() || isLinking()
                  ? 'opacity-100'
                  : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
              }`}
            >
              <button
                type="button"
                aria-label={`New child session under ${agent.name}`}
                title="Spawn linked child session"
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmDeleteId(null);
                  setLinkingAgentId(null);
                  openNewAgentModal(agent.parentId || agent.id);
                }}
                class="rounded p-1 text-fg-subtle hover:bg-surface-3 hover:text-fg focus-visible:opacity-100 transition cursor-pointer"
              >
                <IconCornerDownRight class="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label={`Link ${agent.name} to parent`}
                title={
                  agent.parentId
                    ? 'Change or unlink parent session'
                    : 'Link under an existing session'
                }
                onClick={(e) => {
                  e.stopPropagation();
                  setConfirmDeleteId(null);
                  setLinkingAgentId((cur) =>
                    cur === agent.id ? null : agent.id,
                  );
                }}
                class={`rounded p-1 focus-visible:opacity-100 transition cursor-pointer ${
                  isLinking() || agent.parentId
                    ? 'text-accent hover:bg-surface-3'
                    : 'text-fg-subtle hover:bg-surface-3 hover:text-fg'
                }`}
              >
                <IconLink class="h-3 w-3" />
              </button>
              <Show
                when={
                  activeAgents().length > 1 &&
                  paneNumber() === null &&
                  activeAgentId() !== agent.id
                }
              >
                <button
                  type="button"
                  aria-label={`Open ${agent.name} in split pane`}
                  title="Open in split pane (or Shift+Click)"
                  onClick={(e) => {
                    e.stopPropagation();
                    setConfirmDeleteId(null);
                    openAgentInSplit(agent.id, 'right');
                  }}
                  class="rounded p-1 text-fg-subtle hover:bg-surface-3 hover:text-fg focus-visible:opacity-100 transition cursor-pointer"
                >
                  <IconColumns class="h-3 w-3" />
                </button>
              </Show>
              <button
                type="button"
                aria-label={`Rename ${agent.name}`}
                title="Rename session (or double-click row)"
                onClick={(e) => startEditing(agent, e)}
                class="rounded p-1 text-fg-subtle hover:bg-surface-3 hover:text-fg focus-visible:opacity-100 transition cursor-pointer"
              >
                <IconPencil class="h-3 w-3" />
              </button>
              <button
                type="button"
                aria-label={`Archive ${agent.name}`}
                title="Archive session"
                onClick={(e) => handleArchive(e, agent)}
                class="rounded p-1 text-fg-subtle hover:bg-surface-3 hover:text-fg focus-visible:opacity-100 transition cursor-pointer"
              >
                <IconX class="h-3 w-3" />
              </button>
              <Show
                when={isConfirmDelete()}
                fallback={
                  <button
                    type="button"
                    aria-label={`Delete ${agent.name} permanently`}
                    title="Delete session permanently"
                    onClick={(e) => handleDirectDelete(e, agent)}
                    class="rounded p-1 text-fg-subtle hover:bg-danger-bg hover:text-danger focus-visible:opacity-100 transition cursor-pointer"
                  >
                    <IconTrash class="h-3 w-3" />
                  </button>
                }
              >
                <button
                  type="button"
                  aria-label={`Confirm delete ${agent.name}`}
                  onClick={(e) => handleDirectDelete(e, agent)}
                  onBlur={() =>
                    setConfirmDeleteId((cur) =>
                      cur === agent.id ? null : cur,
                    )
                  }
                  class="rounded border border-danger-border bg-danger-bg px-1.5 py-0.5 text-[10px] font-semibold text-danger hover:opacity-90 transition cursor-pointer"
                >
                  Delete?
                </button>
              </Show>
            </div>
          </Show>
        </div>

        {/* Inline parent link picker */}
        <Show when={isLinking()}>
          <div
            onClick={(e) => e.stopPropagation()}
            class="mt-1 rounded-md border border-border-strong bg-canvas/95 p-1.5 text-xs shadow-sm space-y-1"
          >
            <div class="flex items-center justify-between px-1 text-[10px] font-semibold uppercase tracking-wider text-fg-subtle">
              <span>{agent.parentId ? 'Parent link' : 'Link under session'}</span>
              <button
                type="button"
                onClick={() => setLinkingAgentId(null)}
                class="text-fg-subtle hover:text-fg cursor-pointer"
                title="Close"
              >
                <IconX class="h-2.5 w-2.5" />
              </button>
            </div>

            <Show when={agent.parentId}>
              <button
                type="button"
                onClick={() => {
                  setLinkingAgentId(null);
                  void linkAgentToParent(agent.id, null);
                }}
                class="flex w-full items-center justify-between rounded px-2 py-1 text-left text-[11px] text-warn hover:bg-warn-bg/50 transition cursor-pointer"
              >
                <span>Unlink from parent</span>
                <IconX class="h-3 w-3" />
              </button>
            </Show>

            <Show
              when={eligibleParents().length > 0}
              fallback={
                <p class="px-2 py-1 text-[11px] text-fg-subtle">
                  No other top-level sessions available.
                </p>
              }
            >
              <div class="max-h-36 overflow-y-auto space-y-0.5">
                <For each={eligibleParents()}>
                  {(parent) => (
                    <button
                      type="button"
                      onClick={() => {
                        setLinkingAgentId(null);
                        void linkAgentToParent(agent.id, parent.id);
                      }}
                      class="flex w-full items-center gap-1.5 rounded px-2 py-1 text-left text-[11px] text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                    >
                      <span
                        class={`h-1.5 w-1.5 shrink-0 rounded-full ${AGENT_STATUS_META[parent.status].dotClass}`}
                      />
                      <span class="truncate">{parent.name}</span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>

        {/* Nested linked child sessions */}
        <Show when={children().length > 0 && !isCollapsed()}>
          <ul class="ml-3 mt-1 space-y-1 border-l border-border-strong/60 pl-2">
            <For each={children()}>
              {(child) => renderAgentRow(child, true)}
            </For>
          </ul>
        </Show>
      </li>
    );
  };

  return (
    <aside
      aria-label="Agent sessions"
      class="flex h-full flex-col bg-surface border-r border-border"
    >
      <Show
        when={!sidebarCompact()}
        fallback={
          /* 52px Compact Rail View */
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
                    activeAgentId() === agent.id && !secretsOpen();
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
                          startAgentDrag(e, agent.id);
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

                        {/* Live status dot */}
                        <span
                          class={`absolute -top-0.5 -right-0.5 h-2 w-2 rounded-full ring-2 ring-surface ${meta().dotClass}`}
                        />

                        {/* Split pane number badge */}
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
                aria-label="Secrets vault"
                aria-current={secretsOpen() ? 'page' : undefined}
                title="Secrets vault"
                onClick={() =>
                  secretsOpen() ? closeSecrets() : openSecrets()
                }
                class={`relative flex h-7 w-7 items-center justify-center rounded border transition cursor-pointer ${
                  secretsOpen()
                    ? 'border-border-strong bg-surface-2 text-fg'
                    : 'border-transparent text-fg-subtle hover:bg-surface-2 hover:text-fg'
                }`}
              >
                <Show when={secretsOpen()}>
                  <span class="absolute -left-[12px] inset-y-1 w-[2px] rounded-r bg-accent" />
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
        }
      >
        {/* Expanded Sidebar View */}
        <div class="flex h-10 shrink-0 items-center justify-between px-3 border-b border-border">
          <div class="flex items-center gap-2 min-w-0">
            <span class="text-md font-semibold tracking-tight text-fg">
              harbor
            </span>
            <Show when={needsAttentionCount() > 0}>
              <span
                title="Agents waiting for your input"
                class="rounded bg-warn-bg border border-warn-border px-1.5 py-0.5 text-2xs font-medium text-warn tabular-nums"
              >
                {needsAttentionCount()} attn
              </span>
            </Show>
          </div>

          <div class="flex items-center gap-0.5 shrink-0">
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

          <div class="flex-1 min-h-0 overflow-y-auto">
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
                  {(agent) => renderAgentRow(agent, false)}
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

        {/* Bottom Utility Footer: Secrets & Shortcuts */}
        <div class="shrink-0 border-t border-border p-2 flex items-center gap-1.5 bg-surface">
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
            <span class="font-mono-code text-[10px] text-fg-subtle tabular-nums">
              {secrets().length}
            </span>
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

        <Show when={IS_HOSTED_BUILD && !isMockMode()}>
          <div class="shrink-0 border-t border-border px-3 py-2 flex items-center justify-between gap-2 bg-canvas text-2xs">
            <span class="flex items-center gap-1.5 min-w-0 font-mono-code text-fg-muted truncate" title={daemonBaseUrl()}>
              <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-ok" />
              <span class="truncate">{daemonBaseUrl().replace(/^https?:\/\//, '')}</span>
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
