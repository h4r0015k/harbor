import { createSignal, For, Show } from 'solid-js';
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
  needsAttentionCount,
  openAgentInSplit,
  openOverview,
  overviewOpen,
  closeOverview,
  openSecrets,
  secretsOpen,
  closeSecrets,
  secrets,
  renameAgent,
  restoreAgent,
  selectAgent,
  setDraggingAgentId,
  setNewAgentModalOpen,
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
  IconHelpCircle,
  IconKey,
  IconMoon,
  IconOverview,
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

  const startEditing = (agent: Agent, e?: MouseEvent) => {
    e?.stopPropagation();
    setEditingId(agent.id);
  };

  const handleArchive = (e: MouseEvent, agent: Agent) => {
    e.stopPropagation();
    void archiveAgent(agent.id);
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

            <div class="shrink-0 flex flex-col items-center border-b border-border py-2">
              <button
                type="button"
                aria-label="Global overview"
                aria-current={overviewOpen() ? 'page' : undefined}
                title="Overview & PR stats"
                onClick={() =>
                  overviewOpen() ? closeOverview() : openOverview()
                }
                class={`relative flex h-8 w-8 items-center justify-center rounded-md border transition cursor-pointer ${
                  overviewOpen()
                    ? 'border-border-strong bg-surface-2 text-fg'
                    : 'border-transparent text-fg-subtle hover:bg-surface-2 hover:text-fg'
                }`}
              >
                <Show when={overviewOpen()}>
                  <span class="absolute -left-[10px] inset-y-1.5 w-[2px] rounded-r bg-accent" />
                </Show>
                <IconOverview class="h-3.5 w-3.5" />
              </button>
            </div>

            <ul class="flex-1 overflow-y-auto py-2 space-y-1.5 flex flex-col items-center">
              <For each={activeAgents()}>
                {(agent) => {
                  const isSelected = () =>
                    activeAgentId() === agent.id &&
                    !overviewOpen() &&
                    !secretsOpen();
                  const meta = () => AGENT_STATUS_META[agent.status];
                  const stats = () => getAgentStats(agent);
                  const paneNumber = () => getAgentPaneNumber(agent.id);
                  const tooltip = () => {
                    const targets = agent.targets
                      .map((t) => (t.branch ? `${t.name}:${t.branch}` : t.name))
                      .join(', ');
                    const detail = agent.statusDetail
                      ? `\n${agent.statusDetail}`
                      : '';
                    return `${agent.name} · ${meta().label}${detail}\n${targets} (+${stats().additions} -${stats().deletions})\nDrag into terminal or Shift+Click to split`;
                  };

                  return (
                    <li>
                      <button
                        type="button"
                        draggable={true}
                        onDragStart={(e) => startAgentDrag(e, agent.id)}
                        onDragEnd={() => setDraggingAgentId(null)}
                        aria-label={`${agent.name} (${meta().label})`}
                        aria-current={isSelected() ? 'true' : undefined}
                        title={tooltip()}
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
                onClick={() => setNewAgentModalOpen(true)}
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

        {/* Top Primary Nav: Overview */}
        <div class="shrink-0 border-b border-border px-2 py-2">
          <button
            type="button"
            aria-current={overviewOpen() ? 'page' : undefined}
            onClick={() => (overviewOpen() ? closeOverview() : openOverview())}
            class={`relative flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-xs font-medium transition cursor-pointer ${
              overviewOpen()
                ? 'bg-surface-2 text-fg ring-1 ring-border-strong'
                : 'text-fg-muted hover:bg-surface-2/60 hover:text-fg'
            }`}
          >
            <IconOverview
              class={`h-3.5 w-3.5 ${
                overviewOpen() ? 'text-accent' : 'text-fg-subtle'
              }`}
            />
            <span>Overview</span>
          </button>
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
              onClick={() => setNewAgentModalOpen(true)}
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
              <ul class="divide-y divide-border border-t border-border/60">
              <For each={activeAgents()}>
                {(agent) => {
                  const isSelected = () =>
                    activeAgentId() === agent.id &&
                    !overviewOpen() &&
                    !secretsOpen();
                  const meta = () => AGENT_STATUS_META[agent.status];
                  const stats = () => getAgentStats(agent);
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

                  return (
                    <li
                      draggable={editingId() !== agent.id}
                      onDragStart={(e) => {
                        if (editingId() === agent.id) return;
                        startAgentDrag(e, agent.id);
                      }}
                      onDragEnd={() => setDraggingAgentId(null)}
                      class={`group relative transition ${
                        isSelected()
                          ? 'bg-surface-2'
                          : 'hover:bg-surface-2/60'
                      }`}
                    >
                      <Show when={isSelected()}>
                        <div class="absolute inset-y-0 left-0 w-[2px] bg-accent" />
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
                            title="Click to focus · Drag to terminal or Shift+Click to split"
                            class="block w-full px-3 py-2.5 text-left transition cursor-pointer"
                          >
                            {/* Row 1: status dot + name + pane/time */}
                            <div class="flex items-center justify-between gap-2">
                              <div class="flex items-center gap-2 min-w-0 flex-1 pr-10">
                                <span
                                  title={meta().label}
                                  class={`h-1.5 w-1.5 shrink-0 rounded-full ${meta().dotClass}`}
                                />
                                <span
                                  class={`truncate text-sm font-medium ${
                                    isSelected() ? 'text-fg' : 'text-fg-muted group-hover:text-fg'
                                  }`}
                                >
                                  {agent.name}
                                </span>
                              </div>

                              <div class="flex items-center gap-1 shrink-0 group-hover:opacity-0 group-focus-within:opacity-0 transition-opacity">
                                <Show when={paneNumber()}>
                                  {(num) => (
                                    <span class="rounded border border-border bg-canvas px-1 font-mono-code text-2xs text-fg-subtle">
                                      {num()}
                                    </span>
                                  )}
                                </Show>
                                <span class="text-2xs text-fg-subtle">
                                  {agent.updatedAt}
                                </span>
                              </div>
                            </div>

                            {/* Row 2: target scope(s) + PRs + diff stats */}
                            <div class="mt-1 flex items-center justify-between gap-2 pl-3.5 text-xs">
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
                                  <span class="shrink-0 rounded border border-border bg-canvas px-1 text-2xs text-fg-subtle tabular-nums">
                                    {displayTargets().length}
                                  </span>
                                </Show>

                                <Show when={protectedDirty()}>
                                  {(pt) => (
                                    <span
                                      title={`Editing directly on ${pt().branch}`}
                                      class="shrink-0 rounded border border-warn-border bg-warn-bg px-1 font-mono-code text-2xs text-warn"
                                    >
                                      {pt().branch}
                                    </span>
                                  )}
                                </Show>

                                <For each={stats().prNumbers}>
                                  {(prNum) => (
                                    <span class="shrink-0 font-mono-code text-2xs text-fg-subtle">
                                      #{prNum}
                                    </span>
                                  )}
                                </For>
                              </div>

                              <div class="flex items-center gap-1 shrink-0 font-mono-code tabular-nums text-xs">
                                <span class="text-ok">
                                  +{stats().additions}
                                </span>
                                <span class="text-danger">
                                  -{stats().deletions}
                                </span>
                              </div>
                            </div>

                            {/* Row 3: high-signal control summary */}
                            <Show when={controlLine()}>
                              {(line) => (
                                <p
                                  class={`mt-1 pl-3.5 truncate text-xs ${
                                    line().warn ? 'text-warn' : 'text-fg-subtle'
                                  }`}
                                >
                                  {line().text}
                                </p>
                              )}
                            </Show>
                          </button>
                        }
                      >
                        <div class="px-3 py-2.5">
                          <div class="flex items-center gap-2">
                            <span
                              class={`h-1.5 w-1.5 shrink-0 rounded-full ${meta().dotClass}`}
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

                      {/* Sibling actions (avoids invalid nested interactive elements) */}
                      <Show when={editingId() !== agent.id}>
                        <div class="absolute right-2 top-2 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-opacity">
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
                              title="Open in split pane (or drag to terminal / Shift+Click)"
                              onClick={(e) => {
                                e.stopPropagation();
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
                            title="Rename agent (or double-click row)"
                            onClick={(e) => startEditing(agent, e)}
                            class="rounded p-1 text-fg-subtle hover:bg-surface-3 hover:text-fg focus-visible:opacity-100 transition cursor-pointer"
                          >
                            <IconPencil class="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            aria-label={`Archive ${agent.name}`}
                            title="Archive agent & clean up session"
                            onClick={(e) => handleArchive(e, agent)}
                            class="rounded p-1 text-fg-subtle hover:bg-surface-3 hover:text-danger focus-visible:opacity-100 transition cursor-pointer"
                          >
                            <IconX class="h-3 w-3" />
                          </button>
                        </div>
                      </Show>
                    </li>
                  );
                }}
              </For>
            </ul>
          </Show>

          <Show when={archivedAgents().length > 0}>
            <div class="border-t border-border bg-canvas/40">
              <button
                type="button"
                aria-expanded={archivedOpen()}
                onClick={() => setArchivedOpen((v) => !v)}
                class="flex w-full items-center justify-between px-3 py-2 text-2xs font-semibold uppercase tracking-wider text-fg-subtle hover:text-fg-muted transition cursor-pointer"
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
                <ul class="divide-y divide-border/70 border-t border-border/70">
                  <For each={archivedAgents()}>
                    {(arch) => (
                      <li class="flex items-center justify-between gap-2 px-3 py-2 text-xs text-fg-muted hover:bg-surface-2/40">
                        <div class="min-w-0 flex-1">
                          <div class="truncate font-medium text-fg-muted">
                            {arch.name}
                          </div>
                          <div class="truncate font-mono-code text-2xs text-fg-subtle">
                            {arch.cwd}
                          </div>
                        </div>
                        <div class="flex items-center gap-1 shrink-0">
                          <button
                            type="button"
                            onClick={() => void restoreAgent(arch.id)}
                            title="Restore session"
                            class="inline-flex items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                          >
                            <IconRotate class="h-2.5 w-2.5" />
                            <span>Restore</span>
                          </button>
                          <button
                            type="button"
                            aria-label={`Delete ${arch.name} permanently`}
                            title="Delete permanently"
                            onClick={() => void deleteAgentPermanently(arch.id)}
                            class="rounded p-1 text-fg-subtle hover:bg-surface-3 hover:text-danger transition cursor-pointer"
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
