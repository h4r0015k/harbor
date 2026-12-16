import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  Show,
} from 'solid-js';
import { localImageUrl } from '../lib/api';
import { fileBaseName } from '../lib/format';
import {
  closeImagePreview,
  imagePreview,
  setImagePreviewIndex,
} from '../store/harborStore';
import {
  IconAlertCircle,
  IconCheck,
  IconChevronLeft,
  IconChevronRight,
  IconCopy,
  IconExternal,
  IconImage,
  IconX,
} from './Icons';

export function ImagePreviewModal() {
  const [zoomFull, setZoomFull] = createSignal(false);
  const [loading, setLoading] = createSignal(true);
  const [loadError, setLoadError] = createSignal(false);
  const [copied, setCopied] = createSignal(false);

  const preview = () => imagePreview();
  const current = createMemo(() => {
    const p = preview();
    if (!p || p.images.length === 0) return null;
    return p.images[p.index] ?? p.images[0] ?? null;
  });

  const currentUrl = createMemo(() => {
    const item = current();
    if (!item) return '';
    return localImageUrl(item.path, item.agentId);
  });

  createEffect(() => {
    const item = current();
    if (!item) return;
    setLoading(true);
    setLoadError(false);
    setZoomFull(false);
    setCopied(false);
  });

  const isOpen = createMemo(() => Boolean(preview()));

  createEffect(() => {
    if (!isOpen()) return;

    const onKeyDown = (e: KeyboardEvent) => {
      const p = preview();
      if (!p) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeImagePreview();
      } else if (e.key === 'ArrowLeft' && p.images.length > 1) {
        e.preventDefault();
        const prevIdx = (p.index - 1 + p.images.length) % p.images.length;
        setImagePreviewIndex(prevIdx);
      } else if (e.key === 'ArrowRight' && p.images.length > 1) {
        e.preventDefault();
        const nextIdx = (p.index + 1) % p.images.length;
        setImagePreviewIndex(nextIdx);
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown, true));
  });

  const handleCopyPath = async () => {
    const item = current();
    if (!item) return;
    try {
      await navigator.clipboard.writeText(item.path);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      // Ignore clipboard failures
    }
  };

  return (
    <Show when={preview()}>
      {(p) => (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Screenshot preview"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeImagePreview();
          }}
          class="fixed inset-0 z-50 flex flex-col bg-black/85 backdrop-blur-xs select-none"
        >
          {/* Header bar */}
          <div class="flex h-11 shrink-0 items-center justify-between gap-3 border-b border-border/80 bg-surface/95 px-4">
            <div class="flex items-center gap-2 min-w-0 flex-1">
              <IconImage class="h-4 w-4 shrink-0 text-accent" />
              <span class="truncate text-xs font-semibold text-fg">
                {fileBaseName(current()?.path ?? '') || 'Screenshot'}
              </span>
              <Show when={current()?.path}>
                <span
                  title={current()!.path}
                  class="hidden sm:inline truncate font-mono-code text-2xs text-fg-subtle"
                >
                  {current()!.path}
                </span>
              </Show>
              <Show when={p().images.length > 1}>
                <span class="shrink-0 rounded border border-border bg-canvas px-1.5 py-0.5 font-mono-code text-2xs text-fg-muted tabular-nums">
                  {p().index + 1} / {p().images.length}
                </span>
              </Show>
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={() => void handleCopyPath()}
                title="Copy file path"
                class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-1 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
              >
                <Show
                  when={copied()}
                  fallback={<IconCopy class="h-3 w-3" />}
                >
                  <IconCheck class="h-3 w-3 text-ok" />
                </Show>
                <span>{copied() ? 'Copied' : 'Copy path'}</span>
              </button>

              <button
                type="button"
                onClick={() => setZoomFull((v) => !v)}
                title={zoomFull() ? 'Fit to screen' : 'View at 100% size'}
                class={`rounded border px-2 py-1 text-2xs font-medium transition cursor-pointer ${
                  zoomFull()
                    ? 'border-accent bg-info-bg text-info'
                    : 'border-border bg-canvas text-fg-muted hover:border-border-strong hover:text-fg'
                }`}
              >
                {zoomFull() ? 'Fit' : '100%'}
              </button>

              <Show when={currentUrl()}>
                <a
                  href={currentUrl()}
                  target="_blank"
                  rel="noreferrer"
                  title="Open raw image in new tab"
                  class="inline-flex h-7 w-7 items-center justify-center rounded border border-border bg-canvas text-fg-muted hover:border-border-strong hover:text-fg transition"
                >
                  <IconExternal class="h-3.5 w-3.5" />
                </a>
              </Show>

              <button
                type="button"
                aria-label="Close preview"
                title="Close (Esc)"
                onClick={closeImagePreview}
                class="inline-flex h-7 w-7 items-center justify-center rounded border border-border bg-canvas text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
              >
                <IconX class="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Image viewport */}
          <div
            onClick={(e) => {
              if (e.target === e.currentTarget) closeImagePreview();
            }}
            class="relative flex-1 min-h-0 flex items-center justify-center overflow-auto p-6"
          >
            <Show when={p().images.length > 1}>
              <button
                type="button"
                aria-label="Previous screenshot"
                title="Previous (←)"
                onClick={(e) => {
                  e.stopPropagation();
                  const prevIdx =
                    (p().index - 1 + p().images.length) % p().images.length;
                  setImagePreviewIndex(prevIdx);
                }}
                class="fixed left-4 top-1/2 -translate-y-1/2 z-10 flex h-9 w-9 items-center justify-center rounded-full border border-border-strong bg-surface/90 text-fg-muted hover:bg-surface-2 hover:text-fg shadow-lg transition cursor-pointer"
              >
                <IconChevronLeft class="h-4 w-4" />
              </button>
              <button
                type="button"
                aria-label="Next screenshot"
                title="Next (→)"
                onClick={(e) => {
                  e.stopPropagation();
                  const nextIdx = (p().index + 1) % p().images.length;
                  setImagePreviewIndex(nextIdx);
                }}
                class="fixed right-4 top-1/2 -translate-y-1/2 z-10 flex h-9 w-9 items-center justify-center rounded-full border border-border-strong bg-surface/90 text-fg-muted hover:bg-surface-2 hover:text-fg shadow-lg transition cursor-pointer"
              >
                <IconChevronRight class="h-4 w-4" />
              </button>
            </Show>

            <Show
              when={!loadError()}
              fallback={
                <div class="flex flex-col items-center gap-2 rounded-lg border border-border-strong bg-surface px-6 py-5 text-center shadow-xl">
                  <IconAlertCircle class="h-6 w-6 text-warn" />
                  <p class="text-xs font-medium text-fg">
                    Could not load screenshot
                  </p>
                  <p class="max-w-md break-all font-mono-code text-2xs text-fg-subtle">
                    {current()?.path}
                  </p>
                </div>
              }
            >
              <div class="relative flex items-center justify-center">
                <Show when={loading()}>
                  <div class="rounded border border-border bg-surface/90 px-3 py-1.5 text-xs text-fg-muted">
                    Loading image...
                  </div>
                </Show>
                <img
                  src={currentUrl()}
                  alt={fileBaseName(current()?.path ?? '') || 'Screenshot'}
                  onLoad={() => {
                    setLoading(false);
                    setLoadError(false);
                  }}
                  onError={() => {
                    setLoading(false);
                    setLoadError(true);
                  }}
                  onClick={(e) => {
                    e.stopPropagation();
                    setZoomFull((v) => !v);
                  }}
                  title={
                    zoomFull()
                      ? 'Click to fit screen'
                      : 'Click to view 100% size'
                  }
                  class={`rounded border border-border-strong/70 shadow-2xl transition ${
                    loading() ? 'hidden' : 'block'
                  } ${
                    zoomFull()
                      ? 'max-w-none max-h-none cursor-zoom-out'
                      : 'max-h-[calc(100vh-9rem)] max-w-[calc(100vw-6rem)] object-contain cursor-zoom-in'
                  }`}
                />
              </div>
            </Show>
          </div>

          {/* Multi-screenshot filename strip */}
          <Show when={p().images.length > 1}>
            <div class="shrink-0 border-t border-border/80 bg-surface/95 px-4 py-2 flex items-center justify-center gap-1.5 overflow-x-auto">
              <For each={p().images}>
                {(item, idx) => (
                  <button
                    type="button"
                    onClick={() => setImagePreviewIndex(idx())}
                    title={item.path}
                    class={`shrink-0 rounded border px-2 py-0.5 font-mono-code text-2xs transition cursor-pointer ${
                      idx() === p().index
                        ? 'border-accent bg-info-bg text-info font-medium'
                        : 'border-border bg-canvas text-fg-muted hover:border-border-strong hover:text-fg'
                    }`}
                  >
                    {fileBaseName(item.path) || item.path}
                  </button>
                )}
              </For>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}
