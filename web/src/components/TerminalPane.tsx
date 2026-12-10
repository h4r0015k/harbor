import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
} from 'solid-js';
import { useDismissible } from '../lib/useDismissible';
import type { WorkspaceTarget } from '../types';
import {
  activeAgent,
  activeAgentId,
  activeTerminalBanner,
  closeWorkspacePane,
  collapseToSinglePane,
  dismissTerminalBanner,
  draggingAgentId,
  type DropZone,
  getPrimaryDisplayTargets,
  isProtectedBranch,
  openAgentInSplit,
  removeAgentTarget,
  renameAgent,
  restartAgentSession,
  reviewOpen,
  selectAgent,
  setDraggingAgentId,
  setReviewOpen,
  setReviewTab,
  setSidebarOpen,
  setSplitDirection,
  sidebarOpen,
  splitDirection,
  state,
  workspacePanes,
} from '../store/harborStore';
import { AGENT_STATUS_META, TargetKindIcon } from './AgentMeta';
import {
  IconCheck,
  IconChevronDown,
  IconColumns,
  IconPanelRight,
  IconPencil,
  IconRotate,
  IconSidebar,
  IconX,
} from './Icons';
import { InlineRenameInput } from './InlineRenameInput';
import { SessionPicker } from './SessionPicker';
import { TerminalComposer } from './TerminalComposer';
import { XtermCanvas } from './XtermCanvas';

function formatContextTokens(tokens: number): string {
  if (tokens >= 1_000_000) {
    return `${(tokens / 1_000_000).toFixed(1)}M`;
  }
  if (tokens >= 1_000) {
    return `${Math.round(tokens / 1_000)}k`;
  }
  return `${tokens}`;
}

export function TerminalPane() {
  let stageRef: HTMLDivElement | undefined;

  const [copiedTargetId, setCopiedTargetId] = createSignal<string | null>(null);
  const [editingName, setEditingName] = createSignal(false);
  const [mainPickerOpen, setMainPickerOpen] = createSignal(false);
  const [targetsOpen, setTargetsOpen] = createSignal(false);
  const [restartMenuOpen, setRestartMenuOpen] = createSignal(false);
  const [dropZone, setDropZone] = createSignal<DropZone | null>(null);

  const visiblePanes = createMemo(() => {
    const valid = workspacePanes().filter((id) =>
      state.agents.some((a) => a.id === id),
    );
    if (valid.length > 0) return valid;
    const id = activeAgentId();
    return id ? [id] : [];
  });

  const isSplit = () => visiblePanes().length > 1;

  const gridClass = createMemo(() => {
    const count = visiblePanes().length;
    if (count <= 1) return 'grid-cols-1 grid-rows-1';
    if (count === 2) {
      return splitDirection() === 'vertical'
        ? 'grid-cols-1 grid-rows-2 gap-px bg-border'
        : 'grid-cols-2 grid-rows-1 gap-px bg-border';
    }
    return 'grid-cols-2 grid-rows-2 gap-px bg-border';
  });

  createEffect(() => {
    if (!draggingAgentId()) {
      setDropZone(null);
    }
  });

  const resolveDropZone = (e: DragEvent): DropZone => {
    if (!stageRef) return 'right';
    const rect = stageRef.getBoundingClientRect();
    const nx = (e.clientX - rect.left) / (rect.width || 1);
    const ny = (e.clientY - rect.top) / (rect.height || 1);
    if (nx < 0.28) return 'left';
    if (nx > 0.72) return 'right';
    if (ny < 0.28) return 'top';
    if (ny > 0.72) return 'bottom';
    return 'center';
  };

  const handleStageDragOver = (e: DragEvent) => {
    const hasCustomType = e.dataTransfer?.types.includes(
      'application/x-harbor-agent',
    );
    if (!draggingAgentId() && !hasCustomType) return;
    e.preventDefault();
    if (e.dataTransfer) {
      e.dataTransfer.dropEffect = 'move';
    }
    setDropZone(resolveDropZone(e));
  };

  const handleStageDragLeave = (e: DragEvent) => {
    const current = e.currentTarget as HTMLElement;
    const related = e.relatedTarget as Node | null;
    if (related && current.contains(related)) return;
    setDropZone(null);
  };

  const handleStageDrop = (e: DragEvent) => {
    const droppedId =
      e.dataTransfer?.getData('application/x-harbor-agent') || draggingAgentId();
    const zone = dropZone() ?? resolveDropZone(e);
    setDropZone(null);
    setDraggingAgentId(null);
    if (!droppedId) return;
    e.preventDefault();
    openAgentInSplit(droppedId, zone);
  };

  let copyTimer: number | undefined;
  onCleanup(() => window.clearTimeout(copyTimer));

  const handleCopyTarget = async (target: WorkspaceTarget) => {
    const value = target.branch ?? target.path;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedTargetId(target.id);
      window.clearTimeout(copyTimer);
      copyTimer = window.setTimeout(() => {
        if (copiedTargetId() === target.id) setCopiedTargetId(null);
      }, 1200);
    } catch {
      // Clipboard unavailable in non-secure context
    }
  };

  createEffect(() => {
    activeAgentId();
    setEditingName(false);
    setMainPickerOpen(false);
    setTargetsOpen(false);
    setRestartMenuOpen(false);
  });

  useDismissible(
    () => targetsOpen(),
    () => '[data-targets-picker]',
    () => setTargetsOpen(false),
  );

  useDismissible(
    () => restartMenuOpen(),
    () => '[data-restart-menu]',
    () => setRestartMenuOpen(false),
  );

  return (
    <section
      aria-label="Active session terminal"
      class="flex h-full min-w-0 flex-1 flex-col bg-canvas"
    >
      {/* Aligned 40px top bar */}
      <header class="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3">
        <div class="flex items-center gap-2 min-w-0 flex-1">
          <button
            type="button"
            aria-label="Toggle agents sidebar"
            aria-pressed={sidebarOpen()}
            onClick={() => setSidebarOpen((v) => !v)}
            title="Toggle agents sidebar (Alt+[)"
            class={`shrink-0 rounded p-1 transition cursor-pointer ${
              sidebarOpen()
                ? 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
                : 'bg-surface-2 text-fg'
            }`}
          >
            <IconSidebar class="h-3.5 w-3.5" />
          </button>

          <Show
            when={activeAgent()}
            fallback={
              <span class="text-xs text-fg-subtle">No agent selected</span>
            }
          >
            {(agent) => {
              const displayTargets = () => getPrimaryDisplayTargets(agent());
              const primaryTarget = () => displayTargets()[0];
              const extraCount = () => Math.max(0, displayTargets().length - 1);
              const isWarnBranch = () => {
                const t = primaryTarget();
                return Boolean(
                  t &&
                    extraCount() === 0 &&
                    t.filesChanged > 0 &&
                    isProtectedBranch(t.branch),
                );
              };

              return (
                <div class="flex items-center gap-2 min-w-0 flex-1">
                  <Show
                    when={editingName()}
                    fallback={
                      <div
                        class="relative group/name flex items-center gap-0.5 shrink-0"
                        data-main-picker
                      >
                        <span
                          onDblClick={() => setEditingName(true)}
                          title="Double-click to rename agent"
                          class="text-md font-medium text-fg cursor-text"
                        >
                          {agent().name}
                        </span>
                        <Show when={state.agents.length > 1}>
                          <button
                            type="button"
                            aria-label="Switch main session"
                            aria-haspopup="menu"
                            aria-expanded={mainPickerOpen()}
                            title="Switch main session"
                            onClick={() => setMainPickerOpen((v) => !v)}
                            class="rounded p-0.5 text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                          >
                            <IconChevronDown class="h-3 w-3" />
                          </button>
                        </Show>
                        <button
                          type="button"
                          aria-label={`Rename ${agent().name}`}
                          title="Rename agent"
                          onClick={() => setEditingName(true)}
                          class="opacity-0 group-hover/name:opacity-100 group-focus-within/name:opacity-100 focus-visible:opacity-100 rounded p-0.5 text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                        >
                          <IconPencil class="h-3 w-3" />
                        </button>

                        <SessionPicker
                          title="Switch session"
                          open={mainPickerOpen()}
                          selectedId={activeAgentId()}
                          anchorSelector="[data-main-picker]"
                          onSelect={(id) => selectAgent(id)}
                          onClose={() => setMainPickerOpen(false)}
                        />
                      </div>
                    }
                  >
                    <InlineRenameInput
                      initialValue={agent().name}
                      class="w-40 shrink-0 rounded border border-border-strong bg-canvas px-2 py-0.5 text-md font-medium text-fg focus:outline-none"
                      onCommit={(nextName) => {
                        setEditingName(false);
                        void renameAgent(agent().id, nextName);
                      }}
                      onCancel={() => setEditingName(false)}
                    />
                  </Show>

                  {/* Clean single-slot target control */}
                  <Show when={primaryTarget()}>
                    {(target) => (
                      <Show
                        when={extraCount() > 0}
                        fallback={
                          <button
                            type="button"
                            onClick={() => void handleCopyTarget(target())}
                            title={`${target().kind} · ${target().path} (click to copy ${target().branch ? 'branch' : 'path'})${isWarnBranch() ? ' — editing directly on protected branch' : ''}`}
                            class={`inline-flex max-w-[240px] items-center gap-1.5 rounded border px-2 py-0.5 font-mono-code text-xs transition cursor-pointer min-w-0 ${
                              isWarnBranch()
                                ? 'border-warn-border bg-warn-bg text-warn hover:brightness-110'
                                : 'border-border bg-canvas hover:border-border-strong text-fg-muted'
                            }`}
                          >
                            <Show
                              when={copiedTargetId() === target().id}
                              fallback={<TargetKindIcon kind={target().kind} />}
                            >
                              <IconCheck class="h-3 w-3 shrink-0 text-ok" />
                            </Show>
                            <span class="truncate">
                              {copiedTargetId() === target().id
                                ? 'copied'
                                : (target().branch ?? target().name)}
                            </span>
                          </button>
                        }
                      >
                        <div class="relative min-w-0" data-targets-picker>
                          <button
                            type="button"
                            aria-haspopup="menu"
                            aria-expanded={targetsOpen()}
                            onClick={() => setTargetsOpen((v) => !v)}
                            title="View all attached worktrees, repos, and folders"
                            class="inline-flex max-w-full items-center gap-1.5 rounded border border-border bg-canvas hover:border-border-strong px-2 py-0.5 font-mono-code text-xs text-fg-muted transition cursor-pointer min-w-0"
                          >
                            <TargetKindIcon kind={target().kind} />
                            <span class="max-w-[140px] truncate">
                              {target().branch ?? target().name}
                            </span>
                            <span class="shrink-0 text-fg-subtle">+{extraCount()}</span>
                            <IconChevronDown class="h-3 w-3 shrink-0 text-fg-subtle" />
                          </button>

                          <Show when={targetsOpen()}>
                            <div
                              role="menu"
                              aria-label="Attached workspace targets"
                              class="absolute left-0 top-full mt-1 z-30 w-72 rounded-md border border-border-strong bg-surface py-1 shadow-xl"
                            >
                              <div class="px-2.5 py-1 text-2xs font-medium uppercase tracking-wider text-fg-subtle">
                                Attached targets ({agent().targets.length})
                              </div>
                              <div class="divide-y divide-border">
                                <For each={agent().targets}>
                                  {(t) => {
                                    const copied = () =>
                                      copiedTargetId() === t.id;
                                    const warnBranch = () =>
                                      t.filesChanged > 0 &&
                                      isProtectedBranch(t.branch);
                                    const canDetach = () =>
                                      agent().targets.length > 1 &&
                                      !(
                                        t.kind === 'folder' &&
                                        t.path === agent().cwd
                                      );
                                    return (
                                      <div
                                        role="menuitem"
                                        class="flex items-start justify-between gap-2 px-2.5 py-2 hover:bg-surface-2 transition"
                                      >
                                        <button
                                          type="button"
                                          onClick={() =>
                                            void handleCopyTarget(t)
                                          }
                                          title={`Click to copy ${t.branch ? 'branch' : 'path'}`}
                                          class="flex min-w-0 flex-1 items-start gap-2 text-left cursor-pointer"
                                        >
                                          <div class="mt-0.5">
                                            <Show
                                              when={copied()}
                                              fallback={
                                                <TargetKindIcon kind={t.kind} />
                                              }
                                            >
                                              <IconCheck class="h-3 w-3 text-ok" />
                                            </Show>
                                          </div>
                                          <div class="min-w-0">
                                            <div class="flex items-center gap-1.5">
                                              <span class="text-xs font-medium text-fg">
                                                {t.name}
                                              </span>
                                              <span class="rounded border border-border bg-canvas px-1 font-mono-code text-2xs text-fg-subtle">
                                                {t.kind}
                                              </span>
                                              <Show when={warnBranch()}>
                                                <span class="rounded border border-warn-border bg-warn-bg px-1 font-mono-code text-2xs text-warn">
                                                  protected
                                                </span>
                                              </Show>
                                            </div>
                                            <Show when={t.branch}>
                                              <div
                                                class={`truncate font-mono-code text-2xs ${
                                                  warnBranch()
                                                    ? 'text-warn'
                                                    : 'text-fg-muted'
                                                }`}
                                              >
                                                {copied() ? 'copied!' : t.branch}
                                              </div>
                                            </Show>
                                            <div class="truncate font-mono-code text-2xs text-fg-subtle">
                                              {t.path}
                                            </div>
                                          </div>
                                        </button>
                                        <div class="flex items-center gap-1.5 shrink-0 font-mono-code tabular-nums text-2xs">
                                          <span>
                                            <span class="text-ok">
                                              +{t.additions}
                                            </span>{' '}
                                            <span class="text-danger">
                                              -{t.deletions}
                                            </span>
                                          </span>
                                          <Show when={canDetach()}>
                                            <button
                                              type="button"
                                              aria-label={`Detach ${t.name} from session`}
                                              title="Detach from session"
                                              onClick={(e) => {
                                                e.stopPropagation();
                                                if (
                                                  agent().targets.length <= 2
                                                ) {
                                                  setTargetsOpen(false);
                                                }
                                                void removeAgentTarget(
                                                  agent().id,
                                                  t.id,
                                                );
                                              }}
                                              class="rounded p-0.5 text-fg-subtle hover:bg-surface-3 hover:text-danger transition cursor-pointer"
                                            >
                                              <IconX class="h-3 w-3" />
                                            </button>
                                          </Show>
                                        </div>
                                      </div>
                                    );
                                  }}
                                </For>
                              </div>
                            </div>
                          </Show>
                        </div>
                      </Show>
                    )}
                  </Show>
                </div>
              );
            }}
          </Show>
        </div>

        <div class="flex items-center gap-0.5 shrink-0">
          <Show when={activeAgent() && (activeAgent()!.contextTokens ?? 0) > 0}>
            <span
              title={`${activeAgent()!.contextTokens!.toLocaleString()} context tokens in last turn. Use Restart → Continue fresh (handoff) when context grows large.`}
              class="mr-1 rounded border border-border bg-canvas px-1.5 py-0.5 font-mono-code text-2xs tabular-nums text-fg-subtle"
            >
              {formatContextTokens(activeAgent()!.contextTokens!)} ctx
            </span>
          </Show>
          <Show when={activeAgent()}>
            {(agent) => (
              <div class="relative flex items-center" data-restart-menu>
                <button
                  type="button"
                  aria-label={
                    agent().claudeSessionId
                      ? 'Restart and resume Claude session'
                      : 'Restart Claude session'
                  }
                  title={
                    agent().claudeSessionId
                      ? 'Restart & resume same Claude session'
                      : 'Restart Claude session'
                  }
                  onClick={() => {
                    setRestartMenuOpen(false);
                    void restartAgentSession(agent().id);
                  }}
                  class="inline-flex items-center gap-1.5 rounded px-1.5 py-1 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                >
                  <IconRotate class="h-3.5 w-3.5" />
                  <span class="hidden 2xl:inline">Restart</span>
                </button>
                <button
                  type="button"
                  aria-label="Session restart options"
                  aria-haspopup="menu"
                  aria-expanded={restartMenuOpen()}
                  title="Resume, start fresh, or hand off session"
                  onClick={() => setRestartMenuOpen((v) => !v)}
                  class="rounded px-0.5 py-1 text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                >
                  <IconChevronDown class="h-3 w-3" />
                </button>
                <Show when={restartMenuOpen()}>
                  <div
                    role="menu"
                    aria-label="Session restart options"
                    class="absolute right-0 top-full mt-1 z-30 w-52 rounded-md border border-border-strong bg-surface py-1 shadow-xl"
                  >
                    <Show when={agent().claudeSessionId}>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setRestartMenuOpen(false);
                          void restartAgentSession(agent().id);
                        }}
                        class="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-fg hover:bg-surface-2 transition cursor-pointer"
                      >
                        <span>Resume session</span>
                        <span class="font-mono-code text-2xs text-fg-subtle">
                          --resume
                        </span>
                      </button>
                    </Show>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setRestartMenuOpen(false);
                        void restartAgentSession(agent().id, {
                          fresh: true,
                          handoff: true,
                        });
                      }}
                      title="Start fresh context seeded with active Plan & Open Issues"
                      class="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-fg hover:bg-surface-2 transition cursor-pointer"
                    >
                      <span>Continue fresh (handoff)</span>
                      <span class="font-mono-code text-2xs text-accent">
                        digest
                      </span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setRestartMenuOpen(false);
                        void restartAgentSession(agent().id, { fresh: true });
                      }}
                      class="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                    >
                      <span>Fresh session</span>
                      <span class="font-mono-code text-2xs text-fg-subtle">
                        new
                      </span>
                    </button>
                  </div>
                </Show>
              </div>
            )}
          </Show>

          <Show when={isSplit()}>
            <div class="inline-flex items-center gap-1 rounded-md border border-border bg-canvas px-1 py-0.5 text-2xs text-fg-muted">
              <Show when={visiblePanes().length === 2}>
                <button
                  type="button"
                  onClick={() =>
                    setSplitDirection((d) =>
                      d === 'horizontal' ? 'vertical' : 'horizontal',
                    )
                  }
                  title="Toggle horizontal / vertical split"
                  class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                >
                  <IconColumns class="h-3 w-3" />
                  <span>
                    {splitDirection() === 'horizontal' ? 'Side' : 'Stack'}
                  </span>
                </button>
              </Show>
              <button
                type="button"
                onClick={() => collapseToSinglePane()}
                title="Collapse split back to focused session (Alt+M)"
                class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-surface-2 hover:text-fg transition cursor-pointer"
              >
                <IconX class="h-3 w-3" />
                <span>Single</span>
              </button>
            </div>
          </Show>

          <button
            type="button"
            aria-label="Toggle review panel"
            aria-pressed={reviewOpen()}
            onClick={() => setReviewOpen((v) => !v)}
            title="Toggle review panel (Alt+])"
            class={`rounded p-1 transition cursor-pointer ${
              reviewOpen()
                ? 'bg-surface-2 text-fg'
                : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
            }`}
          >
            <IconPanelRight class="h-3.5 w-3.5" />
          </button>
        </div>
      </header>

      {/* Auto-tiling middle terminal stage with drag-to-split drop zones */}
      <div
        ref={stageRef}
        onDragOver={handleStageDragOver}
        onDragLeave={handleStageDragLeave}
        onDrop={handleStageDrop}
        class="relative flex flex-1 flex-col min-h-0 min-w-0 bg-canvas"
      >
        <Show
          when={activeAgent()}
          fallback={
            <div class="flex flex-1 items-center justify-center text-xs text-fg-subtle">
              Select or spawn an agent to open its terminal session.
            </div>
          }
        >
          {(agent) => (
            <>
              <Show when={activeTerminalBanner()}>
                {(banner) => (
                  <div class="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface/90 px-3 py-1 text-xs">
                    <div class="flex items-center gap-2 min-w-0">
                      <span class="truncate text-fg-muted">{banner().text}</span>
                      <button
                        type="button"
                        onClick={() => {
                          setReviewOpen(true);
                          setReviewTab(banner().tab);
                          dismissTerminalBanner(agent().id);
                        }}
                        class="shrink-0 font-medium text-accent hover:underline underline-offset-2 cursor-pointer"
                      >
                        Open {banner().tab === 'issues' ? 'Issues' : 'Plan'} →
                      </button>
                    </div>
                    <button
                      type="button"
                      aria-label="Dismiss notification"
                      onClick={() => dismissTerminalBanner(agent().id)}
                      class="shrink-0 rounded p-0.5 text-fg-subtle hover:bg-surface-2 hover:text-fg cursor-pointer"
                    >
                      <IconX class="h-3 w-3" />
                    </button>
                  </div>
                )}
              </Show>

              <div class={`grid flex-1 min-h-0 min-w-0 ${gridClass()}`}>
                <For each={visiblePanes()}>
                  {(paneId, idx) => {
                    const paneAgent = () =>
                      state.agents.find((a) => a.id === paneId);
                    const isFocused = () => activeAgentId() === paneId;
                    const spanThird = () =>
                      visiblePanes().length === 3 && idx() === 2;

                    return (
                      <div
                        onMouseDown={() => selectAgent(paneId)}
                        onFocusIn={() => selectAgent(paneId)}
                        class={`relative flex flex-col min-h-0 min-w-0 overflow-hidden bg-canvas ${
                          spanThird() ? 'col-span-2' : ''
                        }`}
                      >
                        <Show when={isSplit() && paneAgent()}>
                          {(pa) => {
                            const meta = () => AGENT_STATUS_META[pa().status];
                            return (
                              <div
                                class={`flex h-7 shrink-0 items-center justify-between gap-2 border-b px-2.5 text-2xs transition-colors ${
                                  isFocused()
                                    ? 'border-accent/60 bg-surface-2 text-fg'
                                    : 'border-border bg-surface text-fg-muted hover:text-fg'
                                }`}
                              >
                                <div class="flex items-center gap-1.5 min-w-0">
                                  <span class="rounded border border-border bg-canvas px-1 font-mono-code text-2xs text-fg-subtle">
                                    {idx() + 1}
                                  </span>
                                  <span
                                    class={`h-1.5 w-1.5 shrink-0 rounded-full ${meta().dotClass}`}
                                  />
                                  <span class="truncate font-medium">
                                    {pa().name}
                                  </span>
                                </div>
                                <div class="flex items-center gap-1 shrink-0">
                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      collapseToSinglePane(paneId);
                                    }}
                                    title="Focus only this terminal"
                                    class="rounded px-1.5 py-0.5 text-fg-subtle hover:bg-surface-3 hover:text-fg transition cursor-pointer"
                                  >
                                    Focus
                                  </button>
                                  <button
                                    type="button"
                                    aria-label={`Close ${pa().name} pane`}
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      closeWorkspacePane(paneId);
                                    }}
                                    title="Close split pane"
                                    class="rounded p-0.5 text-fg-subtle hover:bg-surface-3 hover:text-fg transition cursor-pointer"
                                  >
                                    <IconX class="h-3 w-3" />
                                  </button>
                                </div>
                              </div>
                            );
                          }}
                        </Show>
                        <div class="flex-1 min-h-0 min-w-0 overflow-hidden">
                          <XtermCanvas agentId={paneId} />
                        </div>
                      </div>
                    );
                  }}
                </For>
              </div>

              <TerminalComposer agentId={agent().id} />
            </>
          )}
        </Show>

        {/* Drop-zone visual preview overlay while dragging a session from sidebar */}
        <Show when={draggingAgentId()}>
          <div class="pointer-events-none absolute inset-0 z-30">
            <Show when={dropZone()}>
              {(zone) => {
                const zoneClass = () => {
                  switch (zone()) {
                    case 'left':
                      return 'inset-y-2 left-2 right-1/2';
                    case 'right':
                      return 'inset-y-2 left-1/2 right-2';
                    case 'top':
                      return 'inset-x-2 top-2 bottom-1/2';
                    case 'bottom':
                      return 'inset-x-2 top-1/2 bottom-2';
                    default:
                      return 'inset-4';
                  }
                };
                const zoneLabel = () => {
                  switch (zone()) {
                    case 'left':
                      return 'Split Left';
                    case 'right':
                      return 'Split Right';
                    case 'top':
                      return 'Split Top';
                    case 'bottom':
                      return 'Split Bottom';
                    default:
                      return 'Switch Active Pane';
                  }
                };
                return (
                  <div
                    class={`absolute flex items-center justify-center rounded-lg border-2 border-dashed border-accent bg-accent/15 backdrop-blur-[1px] transition-all duration-100 ${zoneClass()}`}
                  >
                    <span class="rounded-md border border-accent/50 bg-surface/95 px-2.5 py-1 text-xs font-medium text-fg shadow-md">
                      {zoneLabel()}
                    </span>
                  </div>
                );
              }}
            </Show>
          </div>
        </Show>
      </div>
    </section>
  );
}
