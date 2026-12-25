import { type JSX, lazy, onCleanup, onMount, Show, Suspense } from 'solid-js';
import { isTypingContext } from '../lib/format';
import {
  closeHooks,
  closeSecrets,
  cycleReviewSize,
  cycleTheme,
  hooksOpen,
  imagePreview,
  newAgentModalOpen,
  reviewOpen,
  reviewSize,
  reviewWidth,
  secretsOpen,
  setReviewOpen,
  setReviewSize,
  setReviewTab,
  setReviewWidth,
  setShortcutsModalOpen,
  setSidebarCompact,
  setSidebarOpen,
  setSidebarWidth,
  shortcutsModalOpen,
  sidebarCompact,
  sidebarOpen,
  sidebarWidth,
  statusAnnouncement,
  toggleSplitNextAgent,
} from '../store/harborStore';
import { AgentSidebar } from './AgentSidebar';
import { HookPushToast } from './HookPushToast';
import { LazyErrorBoundary } from './LazyErrorBoundary';
import { ReviewPanel } from './ReviewPanel';
import { SecretApprovalToast } from './SecretApprovalToast';
import { TerminalPane } from './TerminalPane';

const NewAgentModal = lazy(() =>
  import('./NewAgentModal').then((m) => ({ default: m.NewAgentModal })),
);
const ImagePreviewModal = lazy(() =>
  import('./ImagePreviewModal').then((m) => ({
    default: m.ImagePreviewModal,
  })),
);
const SecretsView = lazy(() =>
  import('./SecretsView').then((m) => ({ default: m.SecretsView })),
);
const HooksView = lazy(() =>
  import('./HooksView').then((m) => ({ default: m.HooksView })),
);
const ShortcutsModal = lazy(() =>
  import('./ShortcutsModal').then((m) => ({ default: m.ShortcutsModal })),
);

export type MobileWorkbenchPane = 'sessions' | 'terminal' | 'review';

const ALT_TAB_KEYS = {
  '1': 'plan',
  '2': 'local',
  '3': 'issues',
  '4': 'tests',
  '5': 'pr',
  '6': 'deploy',
} as const;

interface WorkbenchProps {
  embedded?: boolean;
  mobilePane?: MobileWorkbenchPane;
}

export function Workbench(props: WorkbenchProps) {
  let reviewPaneRef: HTMLDivElement | undefined;

  onMount(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && e.key === '[') {
        e.preventDefault();
        setSidebarOpen((v) => !v);
        return;
      }
      if (e.altKey && e.key === ']') {
        e.preventDefault();
        setReviewOpen((v) => !v);
        return;
      }
      if (e.altKey && !e.metaKey && !e.ctrlKey && e.key in ALT_TAB_KEYS) {
        e.preventDefault();
        closeSecrets();
        closeHooks();
        setReviewOpen(true);
        setReviewTab(ALT_TAB_KEYS[e.key as keyof typeof ALT_TAB_KEYS]);
        return;
      }
      if (e.altKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        toggleSplitNextAgent();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === '\\') {
        e.preventDefault();
        cycleReviewSize();
        return;
      }
      if (e.altKey && e.key.toLowerCase() === 't') {
        e.preventDefault();
        cycleTheme();
        return;
      }

      if (
        e.key === '?' &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.altKey &&
        !isTypingContext(e.target)
      ) {
        e.preventDefault();
        setShortcutsModalOpen((v) => !v);
        return;
      }

      if (
        e.key === 'Escape' &&
        !isTypingContext(e.target) &&
        secretsOpen()
      ) {
        e.preventDefault();
        closeSecrets();
        return;
      }

      if (
        e.key === 'Escape' &&
        !isTypingContext(e.target) &&
        hooksOpen()
      ) {
        e.preventDefault();
        closeHooks();
        return;
      }

      if (
        e.key === 'Escape' &&
        !isTypingContext(e.target) &&
        reviewOpen() &&
        reviewSize() === 'full'
      ) {
        e.preventDefault();
        setReviewSize('wide');
        return;
      }

      if (!e.metaKey && !e.ctrlKey && !e.altKey && !isTypingContext(e.target)) {
        if (e.key === '[') {
          e.preventDefault();
          setSidebarOpen((v) => !v);
        } else if (e.key === ']') {
          e.preventDefault();
          setReviewOpen((v) => !v);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => {
      window.removeEventListener('keydown', onKeyDown);
    });
  });

  const startResize = (side: 'left' | 'right', startEvent: PointerEvent) => {
    startEvent.preventDefault();
    const startX = startEvent.clientX;
    let initialWidth =
      side === 'left'
        ? sidebarCompact()
          ? 52
          : sidebarWidth()
        : reviewWidth();
    if (side === 'right' && reviewSize() !== 'normal') {
      if (reviewPaneRef) {
        initialWidth = Math.min(
          880,
          Math.max(360, Math.round(reviewPaneRef.getBoundingClientRect().width)),
        );
        setReviewWidth(initialWidth);
      }
      setReviewSize('normal');
    }

    const onMove = (moveEvent: PointerEvent) => {
      const delta = moveEvent.clientX - startX;
      if (side === 'left') {
        const rawWidth = initialWidth + delta;
        if (rawWidth < 130) {
          if (!sidebarCompact()) setSidebarCompact(true);
          return;
        }
        if (sidebarCompact() && rawWidth >= 140) {
          setSidebarCompact(false);
        }
        const next = Math.min(360, Math.max(190, rawWidth));
        setSidebarWidth(next);
      } else {
        const next = Math.min(880, Math.max(360, initialWidth - delta));
        setReviewWidth(next);
      }
    };

    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const activeSidebarWidth = () =>
    sidebarCompact() ? '52px' : `${sidebarWidth()}px`;

  const isReviewFull = () => reviewOpen() && reviewSize() === 'full';

  const activeReviewWidth = () =>
    reviewSize() === 'wide'
      ? props.embedded
        ? 'min(50%, 620px)'
        : 'min(56vw, 880px)'
      : `${reviewWidth()}px`;

  const showMobilePane = (pane: MobileWorkbenchPane) =>
    !props.mobilePane || props.mobilePane === pane;

  return (
    <div
      class={
        props.embedded
          ? 'flex flex-1 min-h-0 w-full overflow-hidden bg-canvas text-fg'
          : 'flex h-screen w-screen overflow-hidden bg-canvas text-fg'
      }
    >
      <div role="status" aria-live="polite" class="sr-only">
        {statusAnnouncement()}
      </div>

      {/* Left Pane: Active Agents */}
      <Show when={sidebarOpen()}>
        <div
          class={`h-full shrink-0 ${
            props.mobilePane
              ? showMobilePane('sessions')
                ? 'w-full lg:w-[var(--pane-w)]'
                : 'hidden lg:block lg:w-[var(--pane-w)]'
              : ''
          }`}
          style={
            props.mobilePane
              ? ({ '--pane-w': activeSidebarWidth() } as JSX.CSSProperties)
              : { width: activeSidebarWidth() }
          }
        >
          <AgentSidebar />
        </div>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize agents sidebar"
          onPointerDown={(e) => startResize('left', e)}
          class={`${props.mobilePane ? 'hidden lg:block' : ''} group relative w-0 shrink-0 cursor-col-resize`}
        >
          <div class="absolute inset-y-0 -left-0.5 w-1.5 hover:bg-border-strong active:bg-accent transition-colors z-20" />
        </div>
      </Show>

      {/* Full-Pane Secrets Vault */}
      <Show when={secretsOpen()}>
        <div class="flex-1 min-w-0 h-full overflow-hidden">
          <LazyErrorBoundary label="Secrets Vault" onClose={closeSecrets}>
            <Suspense
              fallback={
                <div class="flex items-center justify-center h-full text-xs text-fg-muted">
                  Loading secrets…
                </div>
              }
            >
              <SecretsView />
            </Suspense>
          </LazyErrorBoundary>
        </div>
      </Show>

      {/* Full-Pane External Hooks */}
      <Show when={hooksOpen()}>
        <div class="flex-1 min-w-0 h-full overflow-hidden">
          <LazyErrorBoundary label="Hooks" onClose={closeHooks}>
            <Suspense
              fallback={
                <div class="flex items-center justify-center h-full text-xs text-fg-muted">
                  Loading hooks…
                </div>
              }
            >
              <HooksView />
            </Suspense>
          </LazyErrorBoundary>
        </div>
      </Show>

      {/* Middle Pane: Active Agent Terminal (kept mounted when Secrets/Hooks is open to preserve PTY WS) */}
      <div
        class={
          secretsOpen() || hooksOpen() || isReviewFull()
            ? 'hidden'
            : `flex-1 min-w-0 lg:min-w-[280px] h-full overflow-hidden ${
                props.mobilePane && !showMobilePane('terminal')
                  ? 'hidden lg:block'
                  : ''
              }`
        }
      >
        <TerminalPane />
      </div>

      {/* Right Pane: Code & PR Review */}
      <Show when={!secretsOpen() && !hooksOpen() && reviewOpen()}>
        <Show when={!isReviewFull()}>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize review panel"
            onPointerDown={(e) => startResize('right', e)}
            class={`${props.mobilePane ? 'hidden lg:block' : ''} group relative w-0 shrink-0 cursor-col-resize`}
          >
            <div class="absolute inset-y-0 -left-1 w-1.5 hover:bg-border-strong active:bg-accent transition-colors z-20" />
          </div>
        </Show>
        <div
          ref={reviewPaneRef}
          class={`${
            isReviewFull() ? 'flex-1 min-w-0 h-full' : 'h-full shrink-0'
          } ${
            props.mobilePane
              ? showMobilePane('review')
                ? 'w-full lg:w-[var(--pane-w)]'
                : 'hidden lg:block lg:w-[var(--pane-w)]'
              : ''
          }`}
          style={
            isReviewFull()
              ? undefined
              : props.mobilePane
                ? ({ '--pane-w': activeReviewWidth() } as JSX.CSSProperties)
                : { width: activeReviewWidth() }
          }
        >
          <ReviewPanel />
        </div>
      </Show>

      <Show when={newAgentModalOpen()}>
        <LazyErrorBoundary label="New Session modal">
          <Suspense>
            <NewAgentModal />
          </Suspense>
        </LazyErrorBoundary>
      </Show>
      <Show when={imagePreview()}>
        <LazyErrorBoundary label="Image Preview">
          <Suspense>
            <ImagePreviewModal />
          </Suspense>
        </LazyErrorBoundary>
      </Show>
      <Show when={shortcutsModalOpen()}>
        <LazyErrorBoundary label="Shortcuts modal">
          <Suspense>
            <ShortcutsModal />
          </Suspense>
        </LazyErrorBoundary>
      </Show>
      <SecretApprovalToast />
      <Show when={!props.embedded}>
        <HookPushToast />
      </Show>
    </div>
  );
}
