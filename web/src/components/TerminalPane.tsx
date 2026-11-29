import { createEffect, createSignal, For, Show } from 'solid-js';
import { useDismissible } from '../lib/useDismissible';
import type { AutonomyMode, WorkspaceTarget } from '../types';
import {
  activeAgent,
  activeAgentId,
  activeAutonomyMode,
  activeTerminalBanner,
  dismissTerminalBanner,
  getPrimaryDisplayTargets,
  isProtectedBranch,
  mainSplitPercent,
  renameAgent,
  restartAgentSession,
  reviewOpen,
  selectAgent,
  setMainSplitPercent,
  setReviewOpen,
  setReviewTab,
  setSidebarOpen,
  sidebarOpen,
  state,
  terminalLayout,
  toggleTerminalLayout,
} from '../store/harborStore';
import { TargetKindIcon } from './AgentMeta';
import {
  IconCheck,
  IconChevronDown,
  IconMultiPane,
  IconPanelRight,
  IconPencil,
  IconRotate,
  IconSidebar,
  IconX,
} from './Icons';
import { InlineRenameInput } from './InlineRenameInput';
import { MultiAgentDock } from './MultiAgentDock';
import { SessionPicker } from './SessionPicker';
import { XtermCanvas } from './XtermCanvas';

const AUTONOMY_META: Record<
  AutonomyMode,
  { label: string; cls: string; description: string }
> = {
  ask: {
    label: 'Ask',
    cls: 'border-border bg-canvas text-fg-muted',
    description:
      'Claude asks for approval before edits and potentially risky shell commands.',
  },
  auto: {
    label: 'Auto-edit',
    cls: 'border-warn-border bg-warn-bg text-warn',
    description:
      'Auto mode is on — file edits execute automatically without prompting.',
  },
  plan: {
    label: 'Plan',
    cls: 'border-info-border bg-info-bg text-info',
    description:
      'Read-only Plan Mode — Claude inspects code and proposes a plan before modifying files.',
  },
  bypass: {
    label: 'Bypass',
    cls: 'border-danger-border bg-danger-bg text-danger',
    description:
      'Permission prompts are bypassed in this session. Review Changes closely.',
  },
};

export function TerminalPane() {
  let stageRef: HTMLDivElement | undefined;

  const [copiedTargetId, setCopiedTargetId] = createSignal<string | null>(null);
  const [editingName, setEditingName] = createSignal(false);
  const [mainPickerOpen, setMainPickerOpen] = createSignal(false);
  const [targetsOpen, setTargetsOpen] = createSignal(false);
  const [restartMenuOpen, setRestartMenuOpen] = createSignal(false);
  const [autonomyInfoOpen, setAutonomyInfoOpen] = createSignal(false);

  const handleCopyTarget = async (target: WorkspaceTarget) => {
    const value = target.branch ?? target.path;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedTargetId(target.id);
      setTimeout(() => {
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
    setAutonomyInfoOpen(false);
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

  useDismissible(
    () => autonomyInfoOpen(),
    () => '[data-autonomy-pill]',
    () => setAutonomyInfoOpen(false),
  );

  const startVerticalResize = (startEvent: PointerEvent) => {
    if (!stageRef) return;
    startEvent.preventDefault();
    const startY = startEvent.clientY;
    const stageHeight = stageRef.clientHeight || 1;
    const initialPercent = mainSplitPercent();

    const onMove = (moveEvent: PointerEvent) => {
      const deltaPercent = ((moveEvent.clientY - startY) / stageHeight) * 100;
      const clamped = Math.min(75, Math.max(35, initialPercent + deltaPercent));
      setMainSplitPercent(Math.round(clamped * 10) / 10);
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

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
                          class="text-[13px] font-medium text-fg cursor-text"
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
                          title="Main session"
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
                      class="w-40 shrink-0 rounded border border-border-strong bg-canvas px-2 py-0.5 text-[13px] font-medium text-fg focus:outline-none"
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
                            class={`inline-flex max-w-[240px] items-center gap-1.5 rounded border px-2 py-0.5 font-mono-code text-[11px] transition cursor-pointer min-w-0 ${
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
                            class="inline-flex max-w-full items-center gap-1.5 rounded border border-border bg-canvas hover:border-border-strong px-2 py-0.5 font-mono-code text-[11px] text-fg-muted transition cursor-pointer min-w-0"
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
                              <div class="px-2.5 py-1 text-[10px] font-medium uppercase tracking-wider text-fg-subtle">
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
                                    return (
                                      <button
                                        type="button"
                                        role="menuitem"
                                        onClick={() => void handleCopyTarget(t)}
                                        title={`Click to copy ${t.branch ? 'branch' : 'path'}`}
                                        class="flex w-full items-start justify-between gap-2 px-2.5 py-2 text-left hover:bg-surface-2 transition cursor-pointer"
                                      >
                                        <div class="flex items-start gap-2 min-w-0">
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
                                              <span class="rounded border border-border bg-canvas px-1 font-mono-code text-[9.5px] text-fg-subtle">
                                                {t.kind}
                                              </span>
                                              <Show when={warnBranch()}>
                                                <span class="rounded border border-warn-border bg-warn-bg px-1 font-mono-code text-[9.5px] text-warn">
                                                  protected
                                                </span>
                                              </Show>
                                            </div>
                                            <Show when={t.branch}>
                                              <div
                                                class={`truncate font-mono-code text-[10.5px] ${
                                                  warnBranch()
                                                    ? 'text-warn'
                                                    : 'text-fg-muted'
                                                }`}
                                              >
                                                {copied() ? 'copied!' : t.branch}
                                              </div>
                                            </Show>
                                            <div class="truncate font-mono-code text-[10px] text-fg-subtle">
                                              {t.path}
                                            </div>
                                          </div>
                                        </div>
                                        <div class="shrink-0 font-mono-code tabular-nums text-[10.5px]">
                                          <span class="text-ok">
                                            +{t.additions}
                                          </span>{' '}
                                          <span class="text-danger">
                                            -{t.deletions}
                                          </span>
                                        </div>
                                      </button>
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

                  {/* C5: Autonomy mode pill */}
                  <Show when={activeAutonomyMode()}>
                    {(mode) => {
                      const meta = () => AUTONOMY_META[mode()];
                      return (
                        <div class="relative shrink-0" data-autonomy-pill>
                          <button
                            type="button"
                            onClick={() => setAutonomyInfoOpen((v) => !v)}
                            title={meta().description}
                            class={`rounded border px-1.5 py-0.5 font-mono-code text-[10px] font-medium transition cursor-pointer ${meta().cls}`}
                          >
                            {meta().label}
                          </button>
                          <Show when={autonomyInfoOpen()}>
                            <div class="absolute left-0 top-full mt-1 z-30 w-64 rounded-md border border-border-strong bg-surface p-2.5 shadow-xl space-y-1">
                              <div class="text-[11px] font-semibold text-fg">
                                Mode: {meta().label}
                              </div>
                              <p class="text-[11px] leading-relaxed text-fg-muted">
                                {meta().description}
                              </p>
                              <p class="font-mono-code text-[10px] text-fg-subtle">
                                Press Shift+Tab in terminal to cycle.
                              </p>
                            </div>
                          </Show>
                        </div>
                      );
                    }}
                  </Show>
                </div>
              );
            }}
          </Show>
        </div>

        <div class="flex items-center gap-0.5 shrink-0">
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
                  class="inline-flex items-center gap-1.5 rounded px-1.5 py-1 text-[11px] text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                >
                  <IconRotate class="h-3.5 w-3.5" />
                  <span class="hidden 2xl:inline">Restart</span>
                </button>
                <Show when={agent().claudeSessionId}>
                  <button
                    type="button"
                    aria-label="Session restart options"
                    aria-haspopup="menu"
                    aria-expanded={restartMenuOpen()}
                    title="Resume or start fresh session"
                    onClick={() => setRestartMenuOpen((v) => !v)}
                    class="rounded px-0.5 py-1 text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                  >
                    <IconChevronDown class="h-3 w-3" />
                  </button>
                  <Show when={restartMenuOpen()}>
                    <div
                      role="menu"
                      aria-label="Session restart options"
                      class="absolute right-0 top-full mt-1 z-30 w-44 rounded-md border border-border-strong bg-surface py-1 shadow-xl"
                    >
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setRestartMenuOpen(false);
                          void restartAgentSession(agent().id);
                        }}
                        class="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[11.5px] text-fg hover:bg-surface-2 transition cursor-pointer"
                      >
                        <span>Resume session</span>
                        <span class="font-mono-code text-[9.5px] text-fg-subtle">
                          --resume
                        </span>
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        onClick={() => {
                          setRestartMenuOpen(false);
                          void restartAgentSession(agent().id, { fresh: true });
                        }}
                        class="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-[11.5px] text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                      >
                        <span>Fresh session</span>
                        <span class="font-mono-code text-[9.5px] text-fg-subtle">
                          new
                        </span>
                      </button>
                    </div>
                  </Show>
                </Show>
              </div>
            )}
          </Show>

          <button
            type="button"
            disabled={state.agents.length <= 1 && terminalLayout() !== 'multi'}
            aria-pressed={terminalLayout() === 'multi'}
            onClick={toggleTerminalLayout}
            title={
              state.agents.length <= 1 && terminalLayout() !== 'multi'
                ? 'Start another session to use Multi (Alt+M)'
                : 'Toggle multi-agent view: 1 main top + bottom dock (Alt+M)'
            }
            class={`inline-flex items-center gap-1.5 rounded px-2 py-1 text-[11px] transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
              terminalLayout() === 'multi'
                ? 'bg-surface-2 text-fg font-medium'
                : 'text-fg-muted hover:bg-surface-2 hover:text-fg'
            }`}
          >
            <IconMultiPane class="h-3.5 w-3.5" />
            <span>Multi</span>
          </button>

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

      {/* Terminal stage (Single or 1 Main Top + 3 Bottom Dock) */}
      <div
        ref={stageRef}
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
                  <div class="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface/90 px-3 py-1 text-[11px]">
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

              <div
                class={
                  terminalLayout() === 'multi'
                    ? 'min-h-[160px] min-w-0 shrink-0 overflow-hidden'
                    : 'flex-1 min-h-0 min-w-0 overflow-hidden'
                }
                style={
                  terminalLayout() === 'multi'
                    ? { height: `${mainSplitPercent()}%` }
                    : undefined
                }
              >
                <XtermCanvas agentId={agent().id} fontSize={13} />
              </div>

              <Show when={terminalLayout() === 'multi'}>
                <div
                  role="separator"
                  aria-orientation="horizontal"
                  aria-label="Resize main terminal split"
                  onPointerDown={startVerticalResize}
                  class="group relative h-px shrink-0 bg-border cursor-row-resize"
                >
                  <div class="absolute inset-x-0 -top-0.5 h-1.5 hover:bg-border-strong active:bg-accent transition-colors z-20" />
                </div>

                <div class="flex-1 min-h-0 min-w-0 overflow-hidden">
                  <MultiAgentDock />
                </div>
              </Show>
            </>
          )}
        </Show>
      </div>
    </section>
  );
}
