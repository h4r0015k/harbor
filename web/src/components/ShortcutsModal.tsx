import { createEffect, For, onCleanup, Show } from 'solid-js';
import { THEMES } from '../lib/themes';
import {
  fontScale,
  setFontScale,
  setShortcutsModalOpen,
  setTheme,
  shortcutsModalOpen,
  theme,
} from '../store/harborStore';
import type { FontScale } from '../types';
import { IconCheck, IconX } from './Icons';

interface ShortcutGroup {
  title: string;
  items: { keys: string; label: string }[];
}

const FONT_SCALE_OPTIONS: { id: FontScale; label: string; sample: string }[] = [
  { id: 'compact', label: 'Compact', sample: '12px' },
  { id: 'default', label: 'Default', sample: '13px' },
  { id: 'large', label: 'Large', sample: '14px' },
];

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    title: 'Workspace',
    items: [
      { keys: '[ / Alt+[', label: 'Toggle sessions sidebar' },
      { keys: '] / Alt+]', label: 'Toggle review panel' },
      { keys: 'Ctrl+\\', label: 'Cycle review width (Std / Wide / Full)' },
      { keys: 'Alt+1–6', label: 'Switch review tab' },
      { keys: 'Esc', label: 'Return from Secrets or Full review' },
      { keys: 'Alt+M', label: 'Toggle split terminal pane' },
      { keys: 'Alt+T', label: 'Cycle color theme' },
      { keys: '?', label: 'Open shortcuts & theme' },
    ],
  },
  {
    title: 'Plan Tab',
    items: [
      { keys: 'j / k', label: 'Navigate execution steps' },
      { keys: 'n', label: 'Add note to focused step' },
      { keys: 'e', label: 'Edit focused step (draft)' },
      { keys: 's', label: 'Skip / restore focused step' },
      { keys: 'a', label: 'Add step (draft)' },
      { keys: 'Alt+↑ / ↓', label: 'Reorder focused step (draft)' },
    ],
  },
  {
    title: 'Changes Tab',
    items: [
      { keys: 'j / k', label: 'Previous / next file' },
      { keys: 'v', label: 'Mark file viewed / unreviewed' },
      { keys: 'n', label: 'Jump to next unreviewed file' },
      { keys: '\\', label: 'Toggle changed files rail' },
    ],
  },
  {
    title: 'Issues Tab',
    items: [
      { keys: 'j / k', label: 'Navigate open findings' },
      { keys: 'x', label: 'Select / deselect finding' },
      { keys: 'n', label: 'Add instruction to focused finding' },
      { keys: 'd', label: 'Dismiss focused finding' },
      { keys: 'p', label: 'Compose inline PR comment' },
    ],
  },
  {
    title: 'PR Tab',
    items: [{ keys: 'r', label: 'Refresh pull requests' }],
  },
  {
    title: 'Deploy Tab',
    items: [
      { keys: 'j / k', label: 'Navigate recent runs' },
      { keys: 'd', label: 'New deployment view' },
      { keys: 'Ctrl+Enter', label: 'Dispatch from deploy view' },
      { keys: 'r', label: 'Refresh GitHub deployments' },
    ],
  },
];

export function ShortcutsModal() {
  createEffect(() => {
    if (!shortcutsModalOpen()) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setShortcutsModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown, true));
  });

  return (
    <Show when={shortcutsModalOpen()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label="Keyboard shortcuts and theme"
        onClick={() => setShortcutsModalOpen(false)}
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-4"
      >
        <div
          onClick={(e) => e.stopPropagation()}
          class="w-full max-w-xl rounded-lg border border-border-strong bg-surface shadow-2xl overflow-hidden"
        >
          <div class="flex items-center justify-between border-b border-border px-4 py-2.5">
            <h2 class="text-md font-semibold text-fg">
              Shortcuts &amp; Appearance
            </h2>
            <button
              type="button"
              aria-label="Close"
              onClick={() => setShortcutsModalOpen(false)}
              class="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
            >
              <IconX class="h-3.5 w-3.5" />
            </button>
          </div>

          <div class="p-4 space-y-4 max-h-[75vh] overflow-y-auto">
            {/* Theme selector */}
            <div class="space-y-1.5">
              <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                Theme (Alt+T)
              </div>
              <div class="grid grid-cols-2 sm:grid-cols-4 gap-1.5">
                <For each={THEMES}>
                  {(item) => {
                    const active = () => theme() === item.id;
                    return (
                      <button
                        type="button"
                        onClick={() => setTheme(item.id)}
                        class={`flex items-center justify-between gap-2 rounded border px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                          active()
                            ? 'border-accent bg-surface-2 text-fg font-medium'
                            : 'border-border bg-canvas text-fg-muted hover:border-border-strong hover:text-fg'
                        }`}
                      >
                        <span class="flex items-center gap-2 min-w-0">
                          <span
                            class="h-2.5 w-2.5 rounded-full border border-border-strong shrink-0"
                            style={{ background: item.swatch.bg }}
                          />
                          <span class="truncate">{item.name}</span>
                        </span>
                        <Show when={active()}>
                          <IconCheck class="h-3 w-3 shrink-0 text-accent" />
                        </Show>
                      </button>
                    );
                  }}
                </For>
              </div>
            </div>

            {/* Text Size selector */}
            <div class="space-y-1.5">
              <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                Text Size
              </div>
              <div class="grid grid-cols-3 gap-1.5">
                <For each={FONT_SCALE_OPTIONS}>
                  {(opt) => {
                    const active = () => fontScale() === opt.id;
                    return (
                      <button
                        type="button"
                        onClick={() => setFontScale(opt.id)}
                        class={`flex items-center justify-between gap-2 rounded border px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                          active()
                            ? 'border-accent bg-surface-2 text-fg font-medium'
                            : 'border-border bg-canvas text-fg-muted hover:border-border-strong hover:text-fg'
                        }`}
                      >
                        <span>{opt.label}</span>
                        <span class="font-mono-code text-2xs text-fg-subtle">
                          {opt.sample}
                        </span>
                      </button>
                    );
                  }}
                </For>
              </div>
            </div>

            {/* Keyboard shortcuts */}
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-border">
              <For each={SHORTCUT_GROUPS}>
                {(group) => (
                  <div class="space-y-1.5">
                    <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                      {group.title}
                    </div>
                    <div class="space-y-1">
                      <For each={group.items}>
                        {(item) => (
                          <div class="flex items-center justify-between gap-2 text-xs">
                            <span class="text-fg-muted">{item.label}</span>
                            <kbd class="shrink-0 rounded border border-border bg-canvas px-1.5 py-0.5 font-mono-code text-2xs text-fg-subtle">
                              {item.keys}
                            </kbd>
                          </div>
                        )}
                      </For>
                    </div>
                  </div>
                )}
              </For>
            </div>
          </div>
        </div>
      </div>
    </Show>
  );
}
