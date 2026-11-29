import { onCleanup, onMount, Show } from 'solid-js';
import { AgentSidebar } from './components/AgentSidebar';
import { NewAgentModal } from './components/NewAgentModal';
import { ReviewPanel } from './components/ReviewPanel';
import { ShortcutsModal } from './components/ShortcutsModal';
import { TerminalPane } from './components/TerminalPane';
import { isTypingContext } from './lib/format';
import {
  cycleReviewSize,
  cycleTheme,
  disconnectEventStream,
  loadInitialData,
  reviewOpen,
  reviewSize,
  reviewWidth,
  setReviewOpen,
  setReviewSize,
  setReviewWidth,
  setShortcutsModalOpen,
  setSidebarCompact,
  setSidebarOpen,
  setSidebarWidth,
  sidebarCompact,
  sidebarOpen,
  sidebarWidth,
  statusAnnouncement,
  toggleTerminalLayout,
} from './store/harborStore';

export function App() {
  let reviewPaneRef: HTMLDivElement | undefined;

  onMount(() => {
    void loadInitialData();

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
      if (e.altKey && e.key.toLowerCase() === 'm') {
        e.preventDefault();
        toggleTerminalLayout();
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
    window.addEventListener('beforeunload', disconnectEventStream);
    onCleanup(() => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('beforeunload', disconnectEventStream);
      disconnectEventStream();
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
    reviewSize() === 'wide' ? 'min(56vw, 880px)' : `${reviewWidth()}px`;

  return (
    <main class="flex h-screen w-screen overflow-hidden bg-canvas text-fg">
      <div role="status" aria-live="polite" class="sr-only">
        {statusAnnouncement()}
      </div>

      {/* Left Pane: Active Agents */}
      <Show when={sidebarOpen()}>
        <div
          class="h-full shrink-0"
          style={{ width: activeSidebarWidth() }}
        >
          <AgentSidebar />
        </div>
        <div
          role="separator"
          aria-orientation="vertical"
          aria-label="Resize agents sidebar"
          onPointerDown={(e) => startResize('left', e)}
          class="group relative w-0 shrink-0 cursor-col-resize"
        >
          <div class="absolute inset-y-0 -left-0.5 w-1.5 hover:bg-border-strong active:bg-accent transition-colors z-20" />
        </div>
      </Show>

      {/* Middle Pane: Active Agent Terminal */}
      <div
        class={
          isReviewFull()
            ? 'hidden'
            : 'flex-1 min-w-[320px] h-full overflow-hidden'
        }
      >
        <TerminalPane />
      </div>

      {/* Right Pane: Code & PR Review */}
      <Show when={reviewOpen()}>
        <Show when={!isReviewFull()}>
          <div
            role="separator"
            aria-orientation="vertical"
            aria-label="Resize review panel"
            onPointerDown={(e) => startResize('right', e)}
            class="group relative w-0 shrink-0 cursor-col-resize"
          >
            <div class="absolute inset-y-0 -left-1 w-1.5 hover:bg-border-strong active:bg-accent transition-colors z-20" />
          </div>
        </Show>
        <div
          ref={reviewPaneRef}
          class={isReviewFull() ? 'flex-1 min-w-0 h-full' : 'h-full shrink-0'}
          style={isReviewFull() ? undefined : { width: activeReviewWidth() }}
        >
          <ReviewPanel />
        </div>
      </Show>

      <NewAgentModal />
      <ShortcutsModal />
    </main>
  );
}

export default App;
