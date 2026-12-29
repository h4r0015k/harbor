import { For, Show } from 'solid-js';
import {
  agentRecencyMs,
  formatAbsoluteTime,
  formatRelativeTime,
} from '../../lib/format';
import type { Agent } from '../../types';
import {
  activeAgentId,
  activeAgents,
  archiveAgent,
  deleteAgentPermanently,
  getAgentPaneNumber,
  getAgentReviewSummary,
  getAgentStats,
  getPrimaryDisplayTargets,
  hooksOpen,
  isProtectedBranch,
  linkAgentToParent,
  openAgentInSplit,
  openNewAgentModal,
  renameAgent,
  secretsOpen,
  selectAgent,
  setDraggingAgentId,
} from '../../store/harborStore';
import { AGENT_STATUS_META, TargetKindIcon } from '../AgentMeta';
import {
  IconChevronDown,
  IconChevronRight,
  IconColumns,
  IconCornerDownRight,
  IconLink,
  IconPencil,
  IconRepo,
  IconTrash,
  IconX,
} from '../Icons';
import { InlineRenameInput } from '../InlineRenameInput';

export interface AgentSidebarRowProps {
  agent: Agent;
  nowMs: number;
  isChild: boolean;
  childrenByParent: Map<string, Agent[]>;
  topLevelAgents: Agent[];
  editingId: string | null;
  confirmDeleteId: string | null;
  linkingAgentId: string | null;
  collapsedParents: Record<string, boolean>;
  onStartEditing: (agent: Agent, e?: MouseEvent) => void;
  onCancelEditing: () => void;
  onSetConfirmDeleteId: (id: string | null) => void;
  onSetLinkingAgentId: (id: string | null) => void;
  onToggleParentCollapsed: (e: MouseEvent, parentId: string) => void;
  onDragStartAgent: (e: DragEvent, agentId: string) => void;
}

function agentControlLine(agent: Agent): { text: string; warn: boolean } | null {
  if (agent.status === 'needs_attention' && agent.statusDetail) {
    return { text: agent.statusDetail, warn: true };
  }
  const s = getAgentReviewSummary(agent.id);
  const parts: string[] = [];
  if (agent.canaryStatus === 'missing') {
    parts.push('canary missed');
  }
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
  return {
    text: parts.join(' · '),
    warn: s.needsHuman || agent.canaryStatus === 'missing',
  };
}

export function AgentSidebarRow(props: AgentSidebarRowProps) {
  const children = () =>
    props.isChild ? [] : (props.childrenByParent.get(props.agent.id) ?? []);
  const isSelected = () =>
    activeAgentId() === props.agent.id && !secretsOpen() && !hooksOpen();
  const meta = () => AGENT_STATUS_META[props.agent.status];
  const stats = () => getAgentStats(props.agent);
  const hasDiffStats = () => stats().additions > 0 || stats().deletions > 0;
  const displayTargets = () => getPrimaryDisplayTargets(props.agent);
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
  const controlLine = () => agentControlLine(props.agent);
  const paneNumber = () => getAgentPaneNumber(props.agent.id);
  const isEditing = () => props.editingId === props.agent.id;
  const isConfirmDelete = () => props.confirmDeleteId === props.agent.id;
  const isLinking = () => props.linkingAgentId === props.agent.id;
  const isCollapsed = () => Boolean(props.collapsedParents[props.agent.id]);
  const childAttnCount = () =>
    children().filter((c) => c.status === 'needs_attention').length;
  const eligibleParents = () =>
    props.topLevelAgents.filter(
      (p) => p.id !== props.agent.id && p.id !== props.agent.parentId,
    );
  const displayTimestamp = () => {
    let bestIso = props.agent.lastUsedAt || props.agent.updatedAt;
    if (children().length > 0 && isCollapsed()) {
      let bestMs = agentRecencyMs(props.agent);
      for (const child of children()) {
        const cMs = agentRecencyMs(child);
        if (cMs > bestMs) {
          bestMs = cMs;
          bestIso = child.lastUsedAt || child.updatedAt;
        }
      }
    }
    return bestIso;
  };
  const timestampLabel = () =>
    formatRelativeTime(displayTimestamp(), props.nowMs);
  const timestampTitle = () => formatAbsoluteTime(displayTimestamp());

  const handleArchive = (e: MouseEvent) => {
    e.stopPropagation();
    props.onSetConfirmDeleteId(null);
    void archiveAgent(props.agent.id);
  };

  const handleDirectDelete = (e: MouseEvent) => {
    e.stopPropagation();
    if (props.confirmDeleteId !== props.agent.id) {
      props.onSetConfirmDeleteId(props.agent.id);
      return;
    }
    props.onSetConfirmDeleteId(null);
    void deleteAgentPermanently(props.agent.id);
  };

  return (
    <li
      data-agent-id={props.agent.id}
      draggable={!isEditing() && !isLinking()}
      onDragStart={(e) => {
        e.stopPropagation();
        if (isEditing() || isLinking()) {
          e.preventDefault();
          return;
        }
        props.onDragStartAgent(e, props.agent.id);
      }}
      onDragEnd={() => setDraggingAgentId(null)}
      onMouseLeave={() => {
        if (isConfirmDelete()) {
          props.onSetConfirmDeleteId(null);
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
          when={isEditing()}
          fallback={
            <button
              type="button"
              aria-current={isSelected() ? 'true' : undefined}
              onClick={(e) =>
                e.shiftKey
                  ? openAgentInSplit(props.agent.id, 'right')
                  : selectAgent(props.agent.id)
              }
              onDblClick={(e) => props.onStartEditing(props.agent, e)}
              class={`block w-full rounded-lg px-2.5 text-left transition cursor-pointer ${
                props.isChild ? 'py-1.5' : 'py-2'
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
                      onClick={(e) =>
                        props.onToggleParentCollapsed(e, props.agent.id)
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          props.onToggleParentCollapsed(
                            e as unknown as MouseEvent,
                            props.agent.id,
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
                    {props.agent.name}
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
                  <Show when={timestampLabel()}>
                    {(label) => (
                      <span
                        title={timestampTitle()}
                        class="text-[10px] text-fg-subtle/80 tabular-nums"
                      >
                        {label()}
                      </span>
                    )}
                  </Show>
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

                  <Show when={props.agent.hookSource}>
                    {(hs) => (
                      <span
                        title={`From ${hs().hookName || hs().hookId}`}
                        class="shrink-0 rounded border border-border bg-canvas/80 px-1 py-px font-mono-code text-[10px] text-accent"
                      >
                        {hs().hookId}
                      </span>
                    )}
                  </Show>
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
                initialValue={props.agent.name}
                onCommit={(nextName) => {
                  props.onCancelEditing();
                  void renameAgent(props.agent.id, nextName);
                }}
                onCancel={props.onCancelEditing}
              />
            </div>
          </div>
        </Show>

        {/* Floating Row Actions Pill */}
        <Show when={!isEditing()}>
          <div
            class={`absolute right-1.5 top-1.5 flex items-center gap-0.5 rounded-md border border-border-strong/80 bg-surface/95 p-0.5 shadow-md backdrop-blur-sm transition-opacity ${
              isConfirmDelete() || isLinking()
                ? 'opacity-100'
                : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
            }`}
          >
            <button
              type="button"
              aria-label={`New child session under ${props.agent.name}`}
              title="Spawn linked child session"
              onClick={(e) => {
                e.stopPropagation();
                props.onSetConfirmDeleteId(null);
                props.onSetLinkingAgentId(null);
                const rawParentId = props.agent.parentId;
                const activeParentId =
                  rawParentId && activeAgents().some((a) => a.id === rawParentId)
                    ? rawParentId
                    : props.agent.id;
                openNewAgentModal(activeParentId);
              }}
              class="rounded p-1 text-fg-subtle hover:bg-surface-3 hover:text-fg focus-visible:opacity-100 transition cursor-pointer"
            >
              <IconCornerDownRight class="h-3 w-3" />
            </button>
            <button
              type="button"
              aria-label={`Link ${props.agent.name} to parent`}
              title={
                props.agent.parentId
                  ? 'Change or unlink parent session'
                  : 'Link under an existing session'
              }
              onClick={(e) => {
                e.stopPropagation();
                props.onSetConfirmDeleteId(null);
                props.onSetLinkingAgentId(isLinking() ? null : props.agent.id);
              }}
              class={`rounded p-1 focus-visible:opacity-100 transition cursor-pointer ${
                isLinking() || props.agent.parentId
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
                activeAgentId() !== props.agent.id
              }
            >
              <button
                type="button"
                aria-label={`Open ${props.agent.name} in split pane`}
                title="Open in split pane (or Shift+Click)"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onSetConfirmDeleteId(null);
                  openAgentInSplit(props.agent.id, 'right');
                }}
                class="rounded p-1 text-fg-subtle hover:bg-surface-3 hover:text-fg focus-visible:opacity-100 transition cursor-pointer"
              >
                <IconColumns class="h-3 w-3" />
              </button>
            </Show>
            <button
              type="button"
              aria-label={`Rename ${props.agent.name}`}
              title="Rename session (or double-click row)"
              onClick={(e) => props.onStartEditing(props.agent, e)}
              class="rounded p-1 text-fg-subtle hover:bg-surface-3 hover:text-fg focus-visible:opacity-100 transition cursor-pointer"
            >
              <IconPencil class="h-3 w-3" />
            </button>
            <button
              type="button"
              aria-label={`Archive ${props.agent.name}`}
              title="Archive session"
              onClick={handleArchive}
              class="rounded p-1 text-fg-subtle hover:bg-surface-3 hover:text-fg focus-visible:opacity-100 transition cursor-pointer"
            >
              <IconX class="h-3 w-3" />
            </button>
            <Show
              when={isConfirmDelete()}
              fallback={
                <button
                  type="button"
                  aria-label={`Delete ${props.agent.name} permanently`}
                  title="Delete session permanently"
                  onClick={handleDirectDelete}
                  class="rounded p-1 text-fg-subtle hover:bg-danger-bg hover:text-danger focus-visible:opacity-100 transition cursor-pointer"
                >
                  <IconTrash class="h-3 w-3" />
                </button>
              }
            >
              <button
                type="button"
                aria-label={`Confirm delete ${props.agent.name}`}
                onClick={handleDirectDelete}
                onBlur={() => {
                  if (props.confirmDeleteId === props.agent.id) {
                    props.onSetConfirmDeleteId(null);
                  }
                }}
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
            <span>
              {props.agent.parentId ? 'Parent link' : 'Link under session'}
            </span>
            <button
              type="button"
              onClick={() => props.onSetLinkingAgentId(null)}
              class="text-fg-subtle hover:text-fg cursor-pointer"
              title="Close"
            >
              <IconX class="h-2.5 w-2.5" />
            </button>
          </div>

          <Show when={props.agent.parentId}>
            <button
              type="button"
              onClick={() => {
                props.onSetLinkingAgentId(null);
                void linkAgentToParent(props.agent.id, null);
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
                      props.onSetLinkingAgentId(null);
                      void linkAgentToParent(props.agent.id, parent.id);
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
            {(child) => (
              <AgentSidebarRow
                agent={child}
                nowMs={props.nowMs}
                isChild={true}
                childrenByParent={props.childrenByParent}
                topLevelAgents={props.topLevelAgents}
                editingId={props.editingId}
                confirmDeleteId={props.confirmDeleteId}
                linkingAgentId={props.linkingAgentId}
                collapsedParents={props.collapsedParents}
                onStartEditing={props.onStartEditing}
                onCancelEditing={props.onCancelEditing}
                onSetConfirmDeleteId={props.onSetConfirmDeleteId}
                onSetLinkingAgentId={props.onSetLinkingAgentId}
                onToggleParentCollapsed={props.onToggleParentCollapsed}
                onDragStartAgent={props.onDragStartAgent}
              />
            )}
          </For>
        </ul>
      </Show>
    </li>
  );
}
