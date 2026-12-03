import { For, Show } from 'solid-js';
import { removePlanNote } from '../../store/harborStore';
import type { PlanNote, PlanStep } from '../../types';
import { IconCheck, IconX } from '../Icons';

export function InlineTextComposer(props: {
  value: string;
  placeholder: string;
  onInput: (val: string) => void;
  onCancel: () => void;
  onSubmit: () => void;
}) {
  return (
    <div
      onClick={(e) => e.stopPropagation()}
      class="mt-2 flex items-center gap-1.5 rounded border border-border-strong bg-surface p-1.5"
    >
      <input
        type="text"
        autofocus
        value={props.value}
        onInput={(e) => props.onInput(e.currentTarget.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            props.onCancel();
          } else if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            props.onSubmit();
          }
        }}
        placeholder={props.placeholder}
        class="min-w-0 flex-1 bg-transparent px-1.5 py-0.5 text-sm text-fg placeholder:text-fg-subtle focus:outline-none"
      />
      <button
        type="button"
        onClick={() => props.onCancel()}
        class="rounded px-2 py-0.5 text-xs text-fg-muted hover:text-fg cursor-pointer"
      >
        Cancel
      </button>
      <button
        type="button"
        disabled={!props.value.trim()}
        onClick={() => props.onSubmit()}
        class="rounded border border-border-strong bg-surface-2 px-2 py-0.5 text-xs font-medium text-fg hover:bg-surface-3 disabled:opacity-40 cursor-pointer"
      >
        Queue
      </button>
    </div>
  );
}

export function StepMarker(props: { step: PlanStep; index: number }) {
  return (
    <Show
      when={props.step.status === 'done'}
      fallback={
        <Show
          when={props.step.status === 'in_progress'}
          fallback={
            <Show
              when={props.step.status === 'skipped'}
              fallback={
                <span class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border-strong bg-surface font-mono-code text-2xs text-fg-muted">
                  {props.index + 1}
                </span>
              }
            >
              <span
                title="Skipped"
                class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border bg-canvas font-mono-code text-2xs text-fg-subtle"
              >
                —
              </span>
            </Show>
          }
        >
          <span class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-info-border bg-info-bg">
            <span class="h-1.5 w-1.5 rounded-full bg-info animate-pulse" />
          </span>
        </Show>
      }
    >
      <span class="flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-ok-border bg-ok-bg text-ok">
        <IconCheck class="w-3 h-3" />
      </span>
    </Show>
  );
}

export function QueuedNotesList(props: { notes: PlanNote[]; badgeLabel?: string }) {
  return (
    <Show when={props.notes.length > 0}>
      <div class="mt-2 space-y-1 border-l-2 border-accent pl-2.5">
        <For each={props.notes}>
          {(note) => {
            const label =
              props.badgeLabel ??
              (note.questionIndex !== undefined
                ? 'answer'
                : note.riskIndex !== undefined
                  ? 'risk'
                  : note.kind);
            const badgeCls =
              note.questionIndex !== undefined
                ? 'bg-ok-bg text-ok'
                : note.riskIndex !== undefined
                  ? 'bg-warn-bg text-warn'
                  : note.kind === 'question'
                    ? 'bg-note-bg text-note'
                    : 'bg-info-bg text-info';
            return (
              <div class="flex items-start justify-between gap-2 text-xs">
                <div class="min-w-0 leading-relaxed">
                  <span
                    class={`mr-1.5 rounded px-1 py-0.2 font-mono-code text-2xs uppercase ${badgeCls}`}
                  >
                    {label}
                  </span>
                  <span class="text-fg">{note.body}</span>
                </div>
                <button
                  type="button"
                  aria-label="Remove note"
                  onClick={(e) => {
                    e.stopPropagation();
                    removePlanNote(note.id);
                  }}
                  class="shrink-0 rounded p-0.5 text-fg-subtle hover:bg-surface-2 hover:text-danger transition cursor-pointer"
                  title="Remove note"
                >
                  <IconX class="w-3 h-3" />
                </button>
              </div>
            );
          }}
        </For>
      </div>
    </Show>
  );
}
