import { For, Show } from 'solid-js';
import { fileBaseName } from '../../lib/format';
import type { DiffFile, DraftComment } from '../../types';
import { diffFileKey } from '../../store/harborStore';
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconSend,
  IconTrash,
} from '../Icons';

export interface DiffReviewDockProps {
  queueOpen: boolean;
  draftComments: DraftComment[];
  viewLayout: 'step' | 'all';
  activeFile: DiffFile | undefined;
  expandDockNote: boolean;
  activeDockNote: string;
  sending: boolean;
  totalFiles: number;
  viewedCount: number;
  outdatedCount: number;
  onToggleQueueOpen: () => void;
  onClearDraftComments: () => void;
  onRemoveDraftComment: (id: string) => void;
  onDockNoteFocusChange: (focused: boolean) => void;
  onDraftChangeNoteInput: (compositeKey: string, val: string) => void;
  onQueueChangeMessage: (file: DiffFile, advanceAfter: boolean) => void;
  onSendOnlyThis: (file: DiffFile) => void;
  onAdvanceToNextUnreviewed: (file: DiffFile) => void;
  onSendAll: () => void;
}

export function DiffReviewDock(props: DiffReviewDockProps) {
  return (
    <div class="shrink-0 border-t border-border bg-surface">
      {/* Expandable Queued Messages Drawer */}
      <Show when={props.queueOpen && props.draftComments.length > 0}>
        <div class="max-h-52 overflow-y-auto border-b border-border bg-canvas p-3 space-y-2">
          <div class="flex items-center justify-between">
            <span class="text-xs font-medium text-fg">
              Queued messages ({props.draftComments.length})
            </span>
            <button
              type="button"
              onClick={() => props.onClearDraftComments()}
              class="text-xs text-fg-subtle hover:text-danger cursor-pointer"
            >
              Clear all
            </button>
          </div>
          <For each={props.draftComments}>
            {(item) => (
              <div class="flex items-start justify-between gap-2 rounded border border-border bg-surface px-2.5 py-1.5 text-xs">
                <div class="min-w-0">
                  <div class="font-mono-code text-xs text-fg-muted">
                    [{item.targetName}] {item.filePath}
                    {item.lineNumber !== undefined ? `:${item.lineNumber}` : ''}
                  </div>
                  <p class="mt-0.5 text-fg whitespace-pre-wrap">
                    {item.body}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Remove queued comment"
                  title="Remove queued comment"
                  onClick={() => props.onRemoveDraftComment(item.id)}
                  class="shrink-0 p-0.5 text-fg-subtle hover:text-danger cursor-pointer"
                >
                  <IconTrash class="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>

      {/* Anchored Note Bar (in Step mode) */}
      <Show when={props.viewLayout === 'step' && props.activeFile}>
        {(file) => {
          const compositeKey = () =>
            diffFileKey(file().targetId, file().path);

          return (
            <div class="flex items-end gap-2 border-b border-border px-3 py-2">
              <textarea
                rows={props.expandDockNote ? 2 : 1}
                value={props.activeDockNote}
                onFocus={() => props.onDockNoteFocusChange(true)}
                onBlur={() => props.onDockNoteFocusChange(false)}
                onInput={(e) =>
                  props.onDraftChangeNoteInput(
                    compositeKey(),
                    e.currentTarget.value,
                  )
                }
                onKeyDown={(e) => {
                  if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    props.onQueueChangeMessage(file(), true);
                  }
                }}
                placeholder={`Note on ${fileBaseName(file().path)} (${file().targetName}) · Ctrl+Enter to queue`}
                class="flex-1 min-w-0 rounded border border-border bg-canvas px-2.5 py-1 text-sm text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none resize-none leading-5"
              />

              <Show when={props.activeDockNote.trim().length > 0}>
                <button
                  type="button"
                  disabled={props.sending}
                  onClick={() => props.onSendOnlyThis(file())}
                  class="shrink-0 rounded border border-border bg-surface-2 hover:border-border-strong px-2.5 py-1 text-xs text-fg transition cursor-pointer"
                >
                  Send now
                </button>
                <button
                  type="button"
                  onClick={() => props.onQueueChangeMessage(file(), true)}
                  class="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-surface-2 hover:border-border-strong px-2.5 py-1 text-xs font-medium text-fg transition cursor-pointer"
                >
                  <span>Queue</span>
                  <IconChevronRight class="h-3 w-3" />
                </button>
              </Show>

              <Show when={props.activeDockNote.trim().length === 0}>
                <button
                  type="button"
                  onClick={() => props.onAdvanceToNextUnreviewed(file())}
                  title="Next unreviewed file (n)"
                  class="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-surface-2 hover:border-border-strong px-2.5 py-1 text-xs text-fg transition cursor-pointer"
                >
                  <span>Next</span>
                  <IconChevronRight class="h-3 w-3" />
                </button>
              </Show>
            </div>
          );
        }}
      </Show>

      {/* Slim h-9 Status & Batch Send Row */}
      <div class="flex h-9 items-center justify-between gap-3 px-3">
        <div class="flex items-center gap-2 text-xs min-w-0">
          <Show
            when={props.totalFiles > 0 && props.viewedCount === props.totalFiles}
            fallback={
              <span class="inline-flex items-center gap-1.5 tabular-nums text-fg-muted">
                <span>
                  {props.viewedCount}/{props.totalFiles} reviewed
                </span>
              </span>
            }
          >
            <span class="inline-flex items-center gap-1 rounded border border-ok-border bg-ok-bg px-1.5 py-0.5 text-2xs font-medium text-ok tabular-nums">
              <IconCheck class="h-3 w-3" />
              <span>All reviewed</span>
            </span>
          </Show>

          <Show when={props.outdatedCount > 0}>
            <span class="rounded border border-warn-border bg-warn-bg px-1.5 py-0.5 text-2xs font-medium text-warn tabular-nums">
              {props.outdatedCount} changed
            </span>
          </Show>

          <Show when={props.draftComments.length > 0}>
            <button
              type="button"
              aria-expanded={props.queueOpen}
              onClick={() => props.onToggleQueueOpen()}
              class="inline-flex items-center gap-1 rounded border border-border bg-surface-2 hover:border-border-strong px-2 py-0.5 text-fg tabular-nums cursor-pointer"
            >
              <span>{props.draftComments.length} queued</span>
              <IconChevronDown
                class={`h-3 w-3 text-fg-subtle transition-transform ${
                  props.queueOpen ? '' : 'rotate-180'
                }`}
              />
            </button>
          </Show>
        </div>

        <button
          type="button"
          disabled={props.sending || props.draftComments.length === 0}
          onClick={() => props.onSendAll()}
          class="inline-flex items-center gap-1.5 rounded bg-primary-bg hover:bg-primary-hover disabled:bg-surface-2 disabled:text-fg-subtle disabled:border disabled:border-border px-3 py-1 text-xs font-medium text-primary-fg transition cursor-pointer"
        >
          <IconSend class="h-3 w-3" />
          <span>
            {props.sending
              ? 'Sending...'
              : props.draftComments.length > 0
                ? `Send All (${props.draftComments.length})`
                : 'Send All'}
          </span>
        </button>
      </div>
    </div>
  );
}
