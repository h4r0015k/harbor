import { createSignal, For, Show } from 'solid-js';
import { getThemeDefinition, THEMES } from '../lib/themes';
import { useDismissible } from '../lib/useDismissible';
import type { Agent } from '../types';
import {
  activeAgentId,
  archiveAgent,
  cycleTheme,
  getAgentPlacement,
  getAgentReviewSummary,
  getAgentStats,
  getPrimaryDisplayTargets,
  isProtectedBranch,
  needsAttentionCount,
  renameAgent,
  selectAgent,
  setNewAgentModalOpen,
  setSidebarCompact,
  setTheme,
  sidebarCompact,
  state,
  terminalLayout,
  theme,
} from '../store/harborStore';
import { AGENT_STATUS_META, TargetKindIcon } from './AgentMeta';
import {
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconMoon,
  IconPencil,
  IconPlus,
  IconRepo,
  IconSun,
  IconX,
} from './Icons';
import { InlineRenameInput } from './InlineRenameInput';

const PLACEMENT_BADGE: Record<string, string> = {
  main: 'main',
  'slot 1': 's1',
  'slot 2': 's2',
  'slot 3': 's3',
};

const COMPACT_PLACEMENT: Record<string, string> = {
  main: 'M',
  'slot 1': '1',
  'slot 2': '2',
  'slot 3': '3',
};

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
  const [themeMenuOpen, setThemeMenuOpen] = createSignal(false);

  useDismissible(
    () => themeMenuOpen(),
    () => '[data-theme-picker]',
    () => setThemeMenuOpen(false),
  );

  const startEditing = (agent: Agent, e?: MouseEvent) => {
    e?.stopPropagation();
    setEditingId(agent.id);
  };

  const handleArchive = (e: MouseEvent, agent: Agent) => {
    e.stopPropagation();
    void archiveAgent(agent.id);
  };

  const currentTheme = () => getThemeDefinition(theme());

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

            <ul class="flex-1 overflow-y-auto py-2 space-y-1.5 flex flex-col items-center">
              <For each={state.agents}>
                {(agent) => {
                  const isSelected = () => activeAgentId() === agent.id;
                  const meta = () => AGENT_STATUS_META[agent.status];
                  const stats = () => getAgentStats(agent);
                  const compactPlace = () => {
                    if (terminalLayout() !== 'multi') return null;
                    const place = getAgentPlacement(agent.id);
                    return place ? (COMPACT_PLACEMENT[place] ?? null) : null;
                  };
                  const tooltip = () => {
                    const targets = agent.targets
                      .map((t) => (t.branch ? `${t.name}:${t.branch}` : t.name))
                      .join(', ');
                    const detail = agent.statusDetail
                      ? `\n${agent.statusDetail}`
                      : '';
                    return `${agent.name} · ${meta().label}${detail}\n${targets} (+${stats().additions} -${stats().deletions})`;
                  };

                  return (
                    <li>
                      <button
                        type="button"
                        aria-label={`${agent.name} (${meta().label})`}
                        aria-current={isSelected() ? 'true' : undefined}
                        title={tooltip()}
                        onClick={() => selectAgent(agent.id)}
                        class={`relative flex h-9 w-9 shrink-0 items-center justify-center rounded-md border text-[11px] font-semibold tracking-tight transition cursor-pointer ${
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

                        {/* Multi-view slot badge */}
                        <Show when={compactPlace()}>
                          {(badge) => (
                            <span class="absolute -bottom-1 -right-1 rounded bg-surface-2 border border-border px-1 font-mono-code text-[8.5px] leading-tight text-fg-muted">
                              {badge()}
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
            </div>
          </>
        }
      >
        {/* Expanded Sidebar View */}
        <div class="flex h-10 shrink-0 items-center justify-between px-3 border-b border-border">
          <div class="flex items-center gap-2 min-w-0">
            <span class="text-[13px] font-semibold tracking-tight text-fg">
              harbor
            </span>
            <span class="tabular-nums text-[11px] text-fg-subtle">
              {state.agents.length}
            </span>
            <Show when={needsAttentionCount() > 0}>
              <span
                title="Agents waiting for your input"
                class="rounded bg-warn-bg border border-warn-border px-1.5 py-0.5 text-[10px] font-medium text-warn tabular-nums"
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
            <button
              type="button"
              aria-label="Spawn new agent"
              title="Spawn new agent"
              onClick={() => setNewAgentModalOpen(true)}
              class="flex h-6 w-6 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
            >
              <IconPlus class="h-3.5 w-3.5" />
            </button>
          </div>
        </div>

        {/* Flat semantic agent list */}
        <div class="flex-1 min-h-0 overflow-y-auto">
          <Show
            when={state.agents.length > 0}
            fallback={
              <div class="px-4 py-8 text-center text-xs text-fg-subtle">
                No active agents. Click <span class="text-fg">+</span> to spawn a
                session.
              </div>
            }
          >
            <ul class="divide-y divide-border">
              <For each={state.agents}>
                {(agent) => {
                  const isSelected = () => activeAgentId() === agent.id;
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
                  const reviewSummary = () => getAgentReviewSummary(agent.id);
                  const multiBadge = () => {
                    if (terminalLayout() !== 'multi') return null;
                    const place = getAgentPlacement(agent.id);
                    return place ? (PLACEMENT_BADGE[place] ?? null) : null;
                  };

                  return (
                    <li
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
                            onClick={() => selectAgent(agent.id)}
                            onDblClick={(e) => startEditing(agent, e)}
                            class="block w-full px-3 py-2.5 text-left transition cursor-pointer"
                          >
                            {/* Row 1: status dot + name + placement/time */}
                            <div class="flex items-center justify-between gap-2">
                              <div class="flex items-center gap-2 min-w-0 flex-1 pr-10">
                                <span
                                  title={meta().label}
                                  class={`h-1.5 w-1.5 shrink-0 rounded-full ${meta().dotClass}`}
                                />
                                <span
                                  class={`truncate text-[13px] font-medium ${
                                    isSelected() ? 'text-fg' : 'text-fg-muted group-hover:text-fg'
                                  }`}
                                >
                                  {agent.name}
                                </span>
                              </div>

                              <div class="flex items-center gap-1 shrink-0 group-hover:opacity-0 group-focus-within:opacity-0 transition-opacity">
                                <Show when={multiBadge()}>
                                  {(tag) => (
                                    <span class="rounded border border-border bg-canvas px-1 font-mono-code text-[10px] text-fg-subtle">
                                      {tag()}
                                    </span>
                                  )}
                                </Show>
                                <span class="text-[10px] text-fg-subtle">
                                  {agent.updatedAt}
                                </span>
                              </div>
                            </div>

                            {/* Row 2: target scope(s) + PRs + diff stats */}
                            <div class="mt-1 flex items-center justify-between gap-2 pl-3.5 text-[11px]">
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
                                  <span class="shrink-0 rounded border border-border bg-canvas px-1 text-[10px] text-fg-subtle tabular-nums">
                                    {displayTargets().length}
                                  </span>
                                </Show>

                                <Show when={protectedDirty()}>
                                  {(pt) => (
                                    <span
                                      title={`Editing directly on ${pt().branch}`}
                                      class="shrink-0 rounded border border-warn-border bg-warn-bg px-1 font-mono-code text-[9.5px] text-warn"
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

                              <div class="flex items-center gap-1 shrink-0 font-mono-code tabular-nums text-[11px]">
                                <span class="text-ok">
                                  +{stats().additions}
                                </span>
                                <span class="text-danger">
                                  -{stats().deletions}
                                </span>
                              </div>
                            </div>

                            {/* Row 3: high-signal attention strip */}
                            <Show
                              when={
                                agent.status === 'needs_attention' &&
                                agent.statusDetail
                              }
                              fallback={
                                <Show
                                  when={reviewSummary().outdated > 0}
                                  fallback={
                                    <Show
                                      when={reviewSummary().openIssues > 0}
                                      fallback={
                                        <Show
                                          when={reviewSummary().unreviewed > 0}
                                        >
                                          <p class="mt-1 pl-3.5 text-[10.5px] text-fg-muted">
                                            {reviewSummary().unreviewed}{' '}
                                            unreviewed file
                                            {reviewSummary().unreviewed > 1
                                              ? 's'
                                              : ''}
                                          </p>
                                        </Show>
                                      }
                                    >
                                      <p class="mt-1 pl-3.5 text-[10.5px] text-warn">
                                        {reviewSummary().openIssues} open issue
                                        {reviewSummary().openIssues > 1
                                          ? 's'
                                          : ''}
                                      </p>
                                    </Show>
                                  }
                                >
                                  <p class="mt-1 pl-3.5 text-[10.5px] text-warn">
                                    {reviewSummary().outdated} changed since
                                    viewed
                                  </p>
                                </Show>
                              }
                            >
                              <p class="mt-1.5 pl-3.5 line-clamp-2 text-[11px] leading-snug text-warn">
                                {agent.statusDetail}
                              </p>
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
        </div>

        {/* Calm Footer with Extensible Theme Switcher */}
        <div class="shrink-0 border-t border-border px-2.5 py-1.5 flex items-center justify-between text-[11px] text-fg-subtle">
          <div class="relative" data-theme-picker>
            <button
              type="button"
              aria-label="Choose color theme"
              aria-haspopup="menu"
              aria-expanded={themeMenuOpen()}
              onClick={() => setThemeMenuOpen((v) => !v)}
              class="inline-flex items-center gap-1.5 rounded px-1.5 py-1 text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
            >
              <Show
                when={currentTheme().colorScheme === 'light'}
                fallback={<IconMoon class="h-3 w-3" />}
              >
                <IconSun class="h-3 w-3" />
              </Show>
              <span>{currentTheme().name}</span>
            </button>

            <Show when={themeMenuOpen()}>
              <div
                role="menu"
                aria-label="Themes"
                class="absolute bottom-full left-0 mb-1.5 z-30 w-44 rounded-md border border-border-strong bg-surface py-1 shadow-xl"
              >
                <div class="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-fg-subtle">
                  Theme (Alt+T)
                </div>
                <For each={THEMES}>
                  {(item) => {
                    const active = () => theme() === item.id;
                    return (
                      <button
                        type="button"
                        role="menuitemradio"
                        aria-checked={active()}
                        onClick={() => {
                          setTheme(item.id);
                          setThemeMenuOpen(false);
                        }}
                        class={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                          active()
                            ? 'bg-surface-2 text-fg font-medium'
                            : 'text-fg-muted hover:bg-surface-2 hover:text-fg'
                        }`}
                      >
                        <span class="flex items-center gap-2">
                          <span
                            class="h-3 w-3 rounded-full border border-border-strong shrink-0"
                            style={{ background: item.swatch.bg }}
                          />
                          <span>{item.name}</span>
                        </span>
                        <Show when={active()}>
                          <IconCheck class="h-3 w-3 text-accent" />
                        </Show>
                      </button>
                    );
                  }}
                </For>
              </div>
            </Show>
          </div>

          <span class="font-mono-code text-[10px] text-fg-subtle">
            Alt+T theme
          </span>
        </div>
      </Show>
    </aside>
  );
}
