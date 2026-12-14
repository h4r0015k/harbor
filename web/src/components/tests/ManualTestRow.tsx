import { Show } from 'solid-js';
import type { TestCase } from '../../types';
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconPlay,
  IconSend,
  IconX,
} from '../Icons';
import { RichInlineText } from '../RichInlineText';
import { TestDetailsBody } from './TestRowPrimitives';

export interface ManualTestRowProps {
  tc: TestCase;
  expanded: boolean;
  isFailing: boolean;
  isDelegating: boolean;
  failNote: string;
  delegateInput: string;
  onToggleExpand: () => void;
  onToggleManual: () => void;
  onOpenDelegate: () => void;
  onOpenFail: () => void;
  onDelete: () => void;
  onDelegateInput: (val: string) => void;
  onCancelDelegate: () => void;
  onSubmitDelegate: () => void;
  onFailNoteInput: (val: string) => void;
  onCancelFail: () => void;
  onSubmitFail: (sendToAgent: boolean) => void;
}

export function ManualTestRow(props: ManualTestRowProps) {
  const previewText = () =>
    props.tc.status === 'failed' && props.tc.evidence
      ? props.tc.evidence
      : props.tc.evidence || props.tc.expected;

  return (
    <div
      class={`group border-l-2 transition-colors ${
        props.expanded
          ? 'border-l-accent/60 bg-surface/45'
          : 'border-l-transparent hover:bg-surface/40'
      }`}
    >
      <div
        role="button"
        tabIndex={0}
        onClick={() => props.onToggleExpand()}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            props.onToggleExpand();
          }
        }}
        class="flex items-start gap-2.5 px-4 py-3 cursor-pointer"
      >
        <button
          type="button"
          role="checkbox"
          aria-checked={props.tc.status === 'passed'}
          aria-label={`Mark "${props.tc.title}" as ${
            props.tc.status === 'passed' ? 'pending' : 'passed'
          }`}
          onClick={(e) => {
            e.stopPropagation();
            props.onToggleManual();
          }}
          class={`mt-[2px] flex h-4 w-4 shrink-0 items-center justify-center rounded border transition cursor-pointer ${
            props.tc.status === 'passed'
              ? 'border-ok-border bg-ok-bg text-ok'
              : props.tc.status === 'failed'
                ? 'border-danger-border bg-danger-bg text-danger'
                : props.tc.status === 'running'
                  ? 'border-accent/60 bg-canvas'
                  : 'border-fg-subtle/60 bg-canvas hover:border-accent'
          }`}
        >
          <Show when={props.tc.status === 'passed'}>
            <IconCheck class="h-2.5 w-2.5" />
          </Show>
          <Show when={props.tc.status === 'failed'}>
            <IconX class="h-2.5 w-2.5" />
          </Show>
          <Show when={props.tc.status === 'running'}>
            <span class="h-2 w-2 rounded-full bg-accent animate-pulse" />
          </Show>
        </button>

        <div class="min-w-0 flex-1">
          <div class="flex items-baseline gap-2 flex-wrap">
            <span
              class={`text-[13px] leading-snug ${
                props.tc.status === 'passed'
                  ? 'text-fg-muted'
                  : props.tc.status === 'failed'
                    ? 'font-medium text-danger'
                    : 'font-medium text-fg'
              }`}
            >
              {props.tc.title}
            </span>
            <Show when={props.tc.stage === 'post_deploy'}>
              <span class="rounded border border-info-border/50 bg-info-bg/30 px-1 py-px font-mono-code text-[10px] leading-none text-info">
                post-deploy
              </span>
            </Show>
            <Show
              when={!props.expanded && props.tc.steps && props.tc.steps.length > 0}
            >
              <span class="font-mono-code text-[11px] text-fg-subtle">
                {props.tc.steps!.length} steps
              </span>
            </Show>
          </div>

          <Show when={!props.expanded && previewText()}>
            <p
              class={`mt-1 truncate text-xs leading-normal ${
                props.tc.status === 'failed' ? 'text-danger/90' : 'text-fg-muted'
              }`}
            >
              <RichInlineText text={previewText()!} />
            </p>
          </Show>
        </div>

        <div class="flex items-center gap-1 shrink-0 pt-0.5">
          <Show when={!props.expanded}>
            <div
              onClick={(e) => e.stopPropagation()}
              class={`flex items-center gap-1 ${
                props.tc.status === 'running'
                  ? 'opacity-100'
                  : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
              } transition-opacity`}
            >
              <Show when={props.tc.status !== 'running'}>
                <button
                  type="button"
                  onClick={() => props.onOpenDelegate()}
                  title="Send to Claude with optional token, reset link, or note"
                  class="rounded px-1.5 py-0.5 text-2xs text-fg-muted hover:bg-surface-2 hover:text-fg cursor-pointer"
                >
                  Ask Claude
                </button>
                <button
                  type="button"
                  onClick={() => props.onOpenFail()}
                  class="rounded px-1.5 py-0.5 text-2xs text-fg-subtle hover:bg-surface-2 hover:text-danger cursor-pointer"
                >
                  Fail
                </button>
              </Show>
              <button
                type="button"
                aria-label="Delete test case"
                onClick={() => props.onDelete()}
                class="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-danger cursor-pointer"
              >
                <IconX class="h-3 w-3" />
              </button>
            </div>
          </Show>

          <span class="ml-0.5 text-fg-subtle">
            <Show
              when={props.expanded}
              fallback={<IconChevronRight class="h-3.5 w-3.5" />}
            >
              <IconChevronDown class="h-3.5 w-3.5" />
            </Show>
          </span>
        </div>
      </div>

      <Show when={props.expanded}>
        <div class="pl-10 pr-4 pb-3.5 pt-0.5 space-y-3">
          <div class="max-w-[68ch] space-y-3">
            <TestDetailsBody tc={props.tc} hideEvidence={props.isFailing} />

            <Show when={props.isDelegating}>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  props.onSubmitDelegate();
                }}
                class="flex items-center gap-1.5 pt-0.5"
              >
                <input
                  type="text"
                  autofocus
                  value={props.delegateInput}
                  onInput={(e) => props.onDelegateInput(e.currentTarget.value)}
                  placeholder="Optional input for Claude (token, reset link, cookie, note)..."
                  class="min-w-0 flex-1 rounded border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
                />
                <button
                  type="button"
                  onClick={() => props.onCancelDelegate()}
                  class="rounded px-2 py-1 text-2xs text-fg-muted hover:text-fg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  class="inline-flex items-center gap-1 rounded bg-primary-bg px-2.5 py-1.5 text-2xs font-medium text-primary-fg hover:bg-primary-hover cursor-pointer"
                >
                  <IconPlay class="h-2.5 w-2.5" />
                  <span>Run with Claude</span>
                </button>
              </form>
            </Show>

            <Show when={props.isFailing}>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  props.onSubmitFail(true);
                }}
                class="flex items-center gap-1.5 pt-0.5"
              >
                <input
                  type="text"
                  autofocus
                  value={props.failNote}
                  onInput={(e) => props.onFailNoteInput(e.currentTarget.value)}
                  placeholder="What went wrong?"
                  class="min-w-0 flex-1 rounded border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
                />
                <button
                  type="button"
                  onClick={() => props.onCancelFail()}
                  class="rounded px-2 py-1 text-2xs text-fg-muted hover:text-fg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => props.onSubmitFail(false)}
                  class="rounded border border-danger-border bg-danger-bg px-2 py-1.5 text-2xs font-medium text-danger cursor-pointer"
                >
                  Mark failed
                </button>
                <button
                  type="submit"
                  class="inline-flex items-center gap-1 rounded bg-primary-bg px-2.5 py-1.5 text-2xs font-medium text-primary-fg hover:bg-primary-hover cursor-pointer"
                >
                  <IconSend class="h-2.5 w-2.5" />
                  <span>Fail &amp; send</span>
                </button>
              </form>
            </Show>
          </div>

          <Show when={!props.isFailing && !props.isDelegating}>
            <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div class="flex flex-wrap items-center gap-1.5">
                <Show when={props.tc.status !== 'running'}>
                  <button
                    type="button"
                    onClick={() => props.onToggleManual()}
                    class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                  >
                    <IconCheck class="h-2.5 w-2.5" />
                    <span>
                      {props.tc.status === 'passed'
                        ? 'Mark pending'
                        : 'Mark passed'}
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => props.onOpenDelegate()}
                    class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                  >
                    <IconSend class="h-2.5 w-2.5" />
                    <span>Ask Claude</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => props.onOpenFail()}
                    class="rounded px-2 py-0.5 text-2xs text-fg-subtle hover:bg-surface-2 hover:text-danger transition cursor-pointer"
                  >
                    Fail
                  </button>
                </Show>
              </div>

              <button
                type="button"
                onClick={() => props.onDelete()}
                class="rounded px-2 py-0.5 text-2xs text-fg-subtle hover:bg-surface-2 hover:text-danger transition cursor-pointer"
              >
                Delete
              </button>
            </div>
          </Show>
        </div>
      </Show>
    </div>
  );
}
