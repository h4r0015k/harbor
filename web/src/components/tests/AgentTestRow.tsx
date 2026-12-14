import { Show } from 'solid-js';
import type { TestCase } from '../../types';
import {
  IconChevronDown,
  IconChevronRight,
  IconPlay,
  IconSend,
  IconX,
} from '../Icons';
import { RichInlineText } from '../RichInlineText';
import {
  hasRowDetails,
  TestDetailsBody,
  TestStatusGlyph,
} from './TestRowPrimitives';

export interface AgentTestRowProps {
  tc: TestCase;
  expanded: boolean;
  onToggleExpand: () => void;
  onRun: () => void;
  onMarkFailed: () => void;
  onSendFailed: () => void;
  onDelete: () => void;
}

export function AgentTestRow(props: AgentTestRowProps) {
  const canExpand = () => hasRowDetails(props.tc);
  const isCommandPreview = () =>
    !props.tc.evidence &&
    Boolean(props.tc.command) &&
    props.tc.status === 'pending';
  const previewText = () =>
    props.tc.status === 'failed' || props.tc.status === 'passed'
      ? props.tc.evidence || props.tc.command || props.tc.expected
      : props.tc.command || props.tc.expected;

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
        <TestStatusGlyph tc={props.tc} />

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
          </div>

          <Show when={!props.expanded && previewText()}>
            <p
              class={`mt-1 truncate text-xs leading-normal ${
                props.tc.status === 'failed'
                  ? 'text-danger/90'
                  : isCommandPreview()
                    ? 'font-mono-code text-fg-muted'
                    : 'text-fg-muted'
              }`}
            >
              <Show when={!isCommandPreview()} fallback={previewText()}>
                <RichInlineText text={previewText()!} />
              </Show>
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
                  onClick={() => props.onRun()}
                  title="Run test case with Claude"
                  class="rounded px-1.5 py-0.5 text-2xs text-fg-muted hover:bg-surface-2 hover:text-fg cursor-pointer"
                >
                  {props.tc.status === 'failed' ? 'Retry' : 'Run'}
                </button>
              </Show>
              <Show when={props.tc.status !== 'failed'}>
                <button
                  type="button"
                  onClick={() => props.onMarkFailed()}
                  title="Mark failed"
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

          <Show when={canExpand()}>
            <span class="ml-0.5 text-fg-subtle">
              <Show
                when={props.expanded}
                fallback={<IconChevronRight class="h-3.5 w-3.5" />}
              >
                <IconChevronDown class="h-3.5 w-3.5" />
              </Show>
            </span>
          </Show>
        </div>
      </div>

      <Show when={props.expanded}>
        <div class="pl-10 pr-4 pb-3.5 pt-0.5 space-y-3">
          <div class="max-w-[68ch] space-y-3">
            <TestDetailsBody tc={props.tc} />
          </div>

          <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
            <div class="flex flex-wrap items-center gap-1.5">
              <Show when={props.tc.status !== 'running'}>
                <button
                  type="button"
                  onClick={() => props.onRun()}
                  class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                >
                  <IconPlay class="h-2.5 w-2.5" />
                  <span>{props.tc.status === 'failed' ? 'Retry' : 'Run'}</span>
                </button>
              </Show>
              <Show when={props.tc.status === 'failed'}>
                <button
                  type="button"
                  onClick={() => props.onSendFailed()}
                  class="inline-flex items-center gap-1 rounded border border-info-border/50 bg-info-bg/40 px-2 py-0.5 text-2xs font-medium text-info hover:brightness-110 transition cursor-pointer"
                >
                  <IconSend class="h-2.5 w-2.5" />
                  <span>Fix with Claude</span>
                </button>
              </Show>
              <Show when={props.tc.status !== 'failed'}>
                <button
                  type="button"
                  onClick={() => props.onMarkFailed()}
                  class="rounded px-2 py-0.5 text-2xs text-fg-subtle hover:bg-surface-2 hover:text-danger transition cursor-pointer"
                >
                  Mark failed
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
        </div>
      </Show>
    </div>
  );
}
