import { For, Show } from 'solid-js';
import { safeExternalUrl } from '../../lib/format';
import { TOKEN_CLASS, tokenizeCodeLine } from '../../lib/syntax';
import type { PRThread } from '../../types';
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconExternal,
  IconMessage,
  IconSend,
  IconX,
} from '../Icons';
import { RichInlineText } from '../RichInlineText';

export interface PRThreadRowProps {
  thread: PRThread;
  prUrl: string;
  checked: boolean;
  expanded: boolean;
  note?: string;
  editingNote: boolean;
  noteDraft: string;
  sending: boolean;
  onToggleSelect: () => void;
  onToggleExpand: () => void;
  onOpenNote: () => void;
  onUpdateNoteDraft: (value: string) => void;
  onSaveNote: () => void;
  onSaveAndSendNote: () => void;
  onCancelNote: () => void;
  onClearNote: () => void;
  onJumpToDiff?: (filePath: string, lineNumber: number) => void;
}

export function PRThreadRow(props: PRThreadRowProps) {
  const tokens = () => tokenizeCodeLine(props.thread.codeSnippet);
  const replies = () => props.thread.replies ?? [];
  const replyCount = () =>
    Math.max(props.thread.replyCount ?? 0, replies().length);

  const kindPill = () => {
    if (props.thread.kind === 'review') {
      if (props.thread.reviewState === 'approved') {
        return {
          label: 'Approved',
          cls: 'border-ok-border bg-ok-bg text-ok',
        };
      }
      if (props.thread.reviewState === 'changes_requested') {
        return {
          label: 'Changes requested',
          cls: 'border-warn-border bg-warn-bg text-warn',
        };
      }
      return {
        label: props.thread.reviewState
          ? `Review · ${props.thread.reviewState.replace(/_/g, ' ')}`
          : 'Review',
        cls: 'border-border bg-surface-2 text-fg-muted',
      };
    }
    return {
      label: 'Comment',
      cls: 'border-border bg-surface-2 text-fg-muted',
    };
  };

  return (
    <div
      onClick={() => {
        if (window.getSelection()?.toString()) return;
        props.onToggleExpand();
      }}
      class={`px-3.5 cursor-pointer transition ${
        props.expanded ? 'py-2.5' : 'py-2'
      } ${props.checked ? 'bg-surface-2' : 'hover:bg-surface/45'}`}
    >
      <div class="flex items-start gap-2.5">
        <input
          type="checkbox"
          aria-label={
            props.thread.filePath
              ? `Select comment on ${props.thread.filePath}:${props.thread.lineNumber}`
              : `Select comment from @${props.thread.author}`
          }
          checked={props.checked}
          onClick={(e) => e.stopPropagation()}
          onChange={() => props.onToggleSelect()}
          class="mt-1 rounded border-border-strong bg-canvas accent-accent cursor-pointer shrink-0"
        />

        <div class="min-w-0 flex-1 space-y-1">
          {/* Row 1: Chevron + Author + Semantic Badge/File + Replies + Time + GitHub */}
          <div class="flex items-center justify-between gap-2 text-xs">
            <div class="flex items-center gap-1.5 min-w-0 flex-1">
              <button
                type="button"
                aria-expanded={props.expanded}
                aria-label={props.expanded ? 'Minimize comment' : 'Expand comment'}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onToggleExpand();
                }}
                class="flex h-4 w-4 shrink-0 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
              >
                <Show
                  when={props.expanded}
                  fallback={<IconChevronRight class="h-3 w-3" />}
                >
                  <IconChevronDown class="h-3 w-3" />
                </Show>
              </button>

              <span class="font-semibold text-fg shrink-0">
                @{props.thread.author}
              </span>

              <Show
                when={props.thread.filePath}
                fallback={
                  <span
                    class={`rounded border px-1.5 py-px text-2xs font-medium shrink-0 ${kindPill().cls}`}
                  >
                    {kindPill().label}
                  </span>
                }
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onJumpToDiff?.(
                      props.thread.filePath!,
                      props.thread.lineNumber || 1,
                    );
                  }}
                  title="Jump to file in Changes"
                  class="truncate rounded border border-border/70 bg-canvas/80 px-1.5 py-px font-mono-code text-2xs text-info hover:border-border-strong hover:bg-surface-2 transition cursor-pointer"
                >
                  {props.thread.filePath}:{props.thread.lineNumber}
                </button>
              </Show>

              <Show when={replyCount() > 0}>
                <span class="inline-flex shrink-0 items-center gap-1 rounded border border-ok-border bg-ok-bg px-1.5 py-px text-2xs font-medium text-ok">
                  <IconCheck class="h-2.5 w-2.5" />
                  <span>
                    {replyCount() === 1
                      ? 'Replied'
                      : `${replyCount()} replies`}
                  </span>
                </span>
              </Show>
            </div>

            <div class="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onOpenNote();
                }}
                title="Add specific instruction for this comment"
                class={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs transition cursor-pointer ${
                  props.editingNote || props.note
                    ? 'bg-surface-2 text-fg'
                    : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
                }`}
              >
                <IconMessage class="h-3 w-3" />
                <span>{props.note ? 'Edit note' : 'Note'}</span>
              </button>
              <span class="text-2xs text-fg-subtle tabular-nums">
                {props.thread.createdAt}
              </span>
              <Show when={safeExternalUrl(props.thread.url)}>
                <a
                  href={safeExternalUrl(props.thread.url)}
                  target="_blank"
                  rel="noreferrer"
                  title="Open comment on GitHub"
                  onClick={(e) => e.stopPropagation()}
                  class="inline-flex items-center rounded p-0.5 text-fg-subtle hover:bg-surface-2 hover:text-fg transition"
                >
                  <IconExternal class="h-3 w-3" />
                </a>
              </Show>
            </div>
          </div>

          {/* Row 2: Scannable 1-line summary when collapsed, full details when expanded */}
          <Show
            when={props.expanded}
            fallback={
              <Show when={props.thread.body}>
                <p class="pl-5 text-xs text-fg-muted line-clamp-1 leading-relaxed">
                  <RichInlineText text={props.thread.body} />
                </p>
              </Show>
            }
          >
            <div class="pl-5 pt-1 space-y-2">
              <Show when={props.thread.codeSnippet}>
                <pre class="rounded border border-border bg-canvas/80 px-2.5 py-1.5 font-mono-code text-xs overflow-x-auto whitespace-pre">
                  <For each={tokens()}>
                    {(tok) => (
                      <span class={TOKEN_CLASS[tok.kind]}>{tok.text}</span>
                    )}
                  </For>
                </pre>
              </Show>

              <p class="text-[13px] leading-[1.6] text-fg/90 whitespace-pre-wrap break-words">
                <RichInlineText text={props.thread.body} />
              </p>

              <Show when={replies().length > 0}>
                <div class="mt-2 space-y-2 border-l-2 border-ok-border/70 pl-3">
                  <For each={replies()}>
                    {(reply) => (
                      <div class="space-y-0.5 text-xs">
                        <div class="flex items-center justify-between gap-2">
                          <span class="font-medium text-fg">
                            @{reply.author}
                          </span>
                          <div class="flex items-center gap-1.5 shrink-0">
                            <span class="text-2xs text-fg-subtle tabular-nums">
                              {reply.createdAt}
                            </span>
                            <Show when={safeExternalUrl(reply.url)}>
                              <a
                                href={safeExternalUrl(reply.url)}
                                target="_blank"
                                rel="noreferrer"
                                title="Open reply on GitHub"
                                onClick={(e) => e.stopPropagation()}
                                class="inline-flex items-center text-fg-subtle hover:text-fg transition"
                              >
                                <IconExternal class="h-2.5 w-2.5" />
                              </a>
                            </Show>
                          </div>
                        </div>
                        <p class="text-xs leading-[1.55] text-fg/85 whitespace-pre-wrap break-words">
                          <RichInlineText text={reply.body} />
                        </p>
                      </div>
                    )}
                  </For>
                  <Show when={replyCount() > replies().length}>
                    <a
                      href={safeExternalUrl(props.thread.url || props.prUrl)}
                      target="_blank"
                      rel="noreferrer"
                      onClick={(e) => e.stopPropagation()}
                      class="inline-flex items-center gap-1 text-2xs text-fg-subtle hover:text-fg transition"
                    >
                      <span>
                        +{replyCount() - replies().length} more{' '}
                        {replyCount() - replies().length === 1
                          ? 'reply'
                          : 'replies'}
                      </span>
                      <IconExternal class="h-2.5 w-2.5" />
                    </a>
                  </Show>
                </div>
              </Show>
            </div>
          </Show>

          {/* Saved per-thread instruction callout */}
          <Show when={props.note && !props.editingNote}>
            <div
              onClick={(e) => {
                e.stopPropagation();
                props.onOpenNote();
              }}
              title="Click to edit instruction"
              class="mt-1.5 ml-5 flex items-start justify-between gap-2 border-l-2 border-accent pl-2.5 text-xs cursor-pointer"
            >
              <div class="min-w-0 leading-relaxed">
                <span class="mr-1.5 rounded bg-info-bg px-1 py-0.2 font-mono-code text-2xs uppercase text-info">
                  note
                </span>
                <span class="text-fg whitespace-pre-wrap break-words">
                  {props.note}
                </span>
              </div>
              <button
                type="button"
                aria-label="Remove instruction"
                title="Remove instruction"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onClearNote();
                }}
                class="shrink-0 rounded p-0.5 text-fg-subtle hover:bg-surface-2 hover:text-danger transition cursor-pointer"
              >
                <IconX class="h-3 w-3" />
              </button>
            </div>
          </Show>

          {/* Inline per-thread instruction editor */}
          <Show when={props.editingNote}>
            <div
              onClick={(e) => e.stopPropagation()}
              class="mt-1.5 ml-5 rounded border border-border-strong bg-surface p-2 space-y-1.5"
            >
              <textarea
                rows={2}
                autofocus
                placeholder="Tell Claude how to handle this comment..."
                value={props.noteDraft}
                onInput={(e) => props.onUpdateNoteDraft(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    props.onCancelNote();
                  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    props.onSaveAndSendNote();
                  } else if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    props.onSaveNote();
                  }
                }}
                class="w-full resize-y rounded border border-border bg-canvas px-2 py-1.5 text-xs leading-relaxed text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
              />
              <div class="flex items-center justify-between gap-2">
                <span class="font-mono-code text-2xs text-fg-subtle">
                  Enter save · Ctrl+Enter send
                </span>
                <div class="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => props.onCancelNote()}
                    class="rounded px-2 py-0.5 text-xs text-fg-muted hover:text-fg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => props.onSaveNote()}
                    class="rounded border border-border bg-canvas hover:border-border-strong px-2 py-0.5 text-xs text-fg-muted hover:text-fg transition cursor-pointer"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    disabled={props.sending}
                    onClick={() => props.onSaveAndSendNote()}
                    class="inline-flex items-center gap-1 rounded bg-primary-bg hover:bg-primary-hover disabled:opacity-40 px-2 py-0.5 text-xs font-medium text-primary-fg transition cursor-pointer"
                  >
                    <IconSend class="h-2.5 w-2.5" />
                    <span>Send</span>
                  </button>
                </div>
              </div>
            </div>
          </Show>
        </div>
      </div>
    </div>
  );
}
