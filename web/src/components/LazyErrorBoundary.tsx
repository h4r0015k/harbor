import { ErrorBoundary, type JSX, Show } from 'solid-js';

interface LazyErrorBoundaryProps {
  label?: string;
  onClose?: () => void;
  children: JSX.Element;
}

/** Catches dynamic chunk / render failures inside lazy panels and offers retry, close, or reload. */
export function LazyErrorBoundary(props: LazyErrorBoundaryProps) {
  return (
    <ErrorBoundary
      fallback={(err, reset) => (
        <div class="flex h-full min-h-[120px] flex-col items-center justify-center gap-2 p-4 text-center">
          <p class="text-xs font-medium text-danger">
            Failed to load {props.label ?? 'panel'}
          </p>
          <p class="max-w-xs text-2xs text-fg-subtle break-words">
            {err instanceof Error ? err.message : String(err)}
          </p>
          <div class="flex items-center gap-2 mt-1">
            <button
              type="button"
              onClick={reset}
              class="rounded border border-border-strong bg-surface px-2.5 py-1 text-2xs font-medium text-fg hover:bg-surface-2 cursor-pointer"
            >
              Retry
            </button>
            <Show when={props.onClose}>
              <button
                type="button"
                onClick={() => props.onClose?.()}
                class="rounded border border-border-strong bg-surface px-2.5 py-1 text-2xs font-medium text-fg-muted hover:text-fg hover:bg-surface-2 cursor-pointer"
              >
                Close
              </button>
            </Show>
            <button
              type="button"
              onClick={() => window.location.reload()}
              class="rounded bg-primary-bg px-2.5 py-1 text-2xs font-medium text-primary-fg hover:bg-primary-hover cursor-pointer"
            >
              Reload page
            </button>
          </div>
        </div>
      )}
    >
      {props.children}
    </ErrorBoundary>
  );
}
