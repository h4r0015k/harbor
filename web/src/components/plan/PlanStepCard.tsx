import { createMemo, For, Show } from 'solid-js';
import type { StepDiffEntry } from '../../lib/planDiff';
import {
  getFileReviewState,
  jumpToDiffLocation,
  moveActivePlanStep,
  toggleActivePlanStepSkipped,
} from '../../store/harborStore';
import type {
  AgentPlan,
  DiffFile,
  PlanNote,
  PlanStep,
} from '../../types';
import {
  IconArrowUp,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconMessage,
  IconPencil,
} from '../Icons';
import { RichBlockText, plainSummaryText } from '../RichBlockText';
import { RichInlineText } from '../RichInlineText';
import { QueuedNotesList, StepMarker } from './PlanWidgets';
import {
  type ActiveComposer,
  type SplitFileRef,
  type StepEditDraft,
  splitFileRef,
} from './planHelpers';

export interface PlanStepCardProps {
  plan: AgentPlan;
  step: PlanStep;
  index: number;
  agentId: string;
  canEditDraft: boolean;
  expandAllSteps: boolean;
  expandedOverride: boolean | undefined;
  isFocused: boolean;
  stepDiff: StepDiffEntry | undefined;
  notes: PlanNote[];
  composer: ActiveComposer | null;
  editingStep: StepEditDraft | null;
  targets: { name: string; path: string }[];
  targetNameSet: Set<string>;
  findMatchingDiff: (split: SplitFileRef) => DiffFile | undefined;
  onMountRef: (el: HTMLDivElement) => void;
  onFocusIndex: (idx: number) => void;
  onToggleExpanded: (stepId: string, expand: boolean) => void;
  onSetComposer: (next: ActiveComposer | null) => void;
  onSubmitComposer: () => void;
  onSetEditingStep: (next: StepEditDraft | null) => void;
  onSubmitEditStep: () => void;
}

export function PlanStepCard(props: PlanStepCardProps) {
  const isSkipped = () => props.step.status === 'skipped';
  const isComposingHere = () => {
    const c = props.composer;
    return c?.scope === 'step' && c.stepId === props.step.id;
  };
  const isEditingHere = () => props.editingStep?.stepId === props.step.id;
  const stepDraftKind = () => {
    const c = props.composer;
    return c?.scope === 'step' ? c.kind : 'suggestion';
  };
  const defaultCollapsed = () => {
    if (props.expandAllSteps) return false;
    return props.step.status !== 'in_progress';
  };
  const isCollapsed = () => {
    if (isEditingHere() || isComposingHere()) {
      return false;
    }
    return props.expandedOverride !== undefined
      ? !props.expandedOverride
      : defaultCollapsed();
  };
  return (
    <div
      ref={(el) => props.onMountRef(el)}
      onClick={() => {
        props.onFocusIndex(props.index);
        if (isEditingHere() || isComposingHere()) return;
        if (window.getSelection()?.toString()) return;
        props.onToggleExpanded(props.step.id, isCollapsed());
      }}
      class={`group cursor-pointer border-l-2 px-4 transition ${
        isCollapsed() ? 'py-2' : 'py-3'
      } ${
        props.isFocused
          ? 'border-l-accent bg-surface/45'
          : props.stepDiff?.kind === 'added'
            ? 'border-l-ok bg-ok-bg/15 hover:bg-surface/35'
            : props.stepDiff?.kind === 'updated'
              ? 'border-l-warn bg-warn-bg/15 hover:bg-surface/35'
              : 'border-l-transparent hover:bg-surface/35'
      }`}
    >
      <div class="flex items-start gap-2.5">
        <div class="pt-0.5">
          <StepMarker step={props.step} index={props.index} />
        </div>

        <div class="min-w-0 flex-1 space-y-1">
          <Show
            when={isEditingHere()}
            fallback={
              <>
                <div class="flex items-start justify-between gap-2">
                  <div class="flex items-center gap-1.5 min-w-0 flex-wrap">
                    <span
                      class={`text-sm font-semibold leading-snug group-hover:text-accent/90 transition-colors ${
                        isSkipped()
                          ? 'text-fg-subtle line-through'
                          : isCollapsed() && props.step.status === 'done'
                            ? 'text-fg-muted'
                            : 'text-fg'
                      }`}
                    >
                      {props.step.title}
                    </span>

                    <Show when={props.stepDiff?.kind === 'added'}>
                      <span class="rounded border border-ok-border bg-ok-bg px-1.5 py-0.2 font-mono-code text-2xs font-medium text-ok">
                        new
                      </span>
                    </Show>
                    <Show when={props.stepDiff?.kind === 'updated'}>
                      <span class="rounded border border-warn-border bg-warn-bg px-1.5 py-0.2 font-mono-code text-2xs font-medium text-warn">
                        edited
                      </span>
                    </Show>
                    <Show when={isSkipped()}>
                      <span class="rounded border border-border bg-surface px-1.5 py-0.2 font-mono-code text-2xs text-fg-subtle">
                        skipped
                      </span>
                    </Show>
                    <Show
                      when={
                        isCollapsed() &&
                        props.step.files &&
                        props.step.files.length > 0
                      }
                    >
                      <span class="rounded bg-surface-2 px-1.5 py-0.2 font-mono-code text-2xs text-fg-subtle tabular-nums">
                        {props.step.files!.length} file
                        {props.step.files!.length === 1 ? '' : 's'}
                      </span>
                    </Show>
                    <Show when={isCollapsed() && props.notes.length > 0}>
                      <span class="rounded bg-primary-bg px-1.5 py-0.2 font-mono-code text-2xs font-semibold text-primary-fg tabular-nums">
                        {props.notes.length}
                      </span>
                    </Show>
                  </div>

                  <button
                    type="button"
                    aria-expanded={!isCollapsed()}
                    aria-label={isCollapsed() ? 'Expand step' : 'Collapse step'}
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onFocusIndex(props.index);
                      props.onToggleExpanded(props.step.id, isCollapsed());
                    }}
                    class="shrink-0 rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                    title={
                      isCollapsed()
                        ? 'Expand step details'
                        : 'Collapse step details'
                    }
                  >
                    <Show
                      when={isCollapsed()}
                      fallback={<IconChevronDown class="h-3.5 w-3.5" />}
                    >
                      <IconChevronRight class="h-3.5 w-3.5" />
                    </Show>
                  </button>
                </div>

                <Show
                  when={!isCollapsed()}
                  fallback={
                    <Show when={props.step.detail}>
                      <p
                        class={`text-xs leading-relaxed line-clamp-1 ${
                          isSkipped()
                            ? 'text-fg-subtle line-through'
                            : 'text-fg-muted'
                        }`}
                      >
                        <RichInlineText text={plainSummaryText(props.step.detail)} />
                      </p>
                    </Show>
                  }
                >
                  <div class="pt-0.5">
                    <RichBlockText text={props.step.detail} strike={isSkipped()} />
                  </div>

                  <Show
                    when={
                      props.stepDiff?.kind === 'updated' &&
                      props.stepDiff?.prevStep
                    }
                  >
                    {(prevSt) => (
                      <div class="mt-1 rounded border border-border bg-surface/60 px-2.5 py-1.5 text-xs text-fg-subtle space-y-0.5">
                        <Show when={props.stepDiff?.titleChanged}>
                          <div class="line-through">
                            Title was: {prevSt().title}
                          </div>
                        </Show>
                        <Show when={props.stepDiff?.detailChanged}>
                          <div class="line-through">
                            Was: {prevSt().detail}
                          </div>
                        </Show>
                      </div>
                    )}
                  </Show>
                </Show>
              </>
            }
          >
            {/* Inline Step Edit Form */}
            <div
              onClick={(e) => e.stopPropagation()}
              class="rounded border border-border-strong bg-surface p-2 space-y-2"
            >
              <input
                type="text"
                autofocus
                value={props.editingStep?.title ?? ''}
                onInput={(e) => {
                  const cur = props.editingStep;
                  if (cur) {
                    props.onSetEditingStep({
                      ...cur,
                      title: e.currentTarget.value,
                    });
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    props.onSetEditingStep(null);
                  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    props.onSubmitEditStep();
                  }
                }}
                class="w-full rounded border border-border bg-canvas px-2 py-1 text-sm font-medium text-fg focus:border-accent focus:outline-none"
              />
              <textarea
                rows={2}
                value={props.editingStep?.detail ?? ''}
                onInput={(e) => {
                  const cur = props.editingStep;
                  if (cur) {
                    props.onSetEditingStep({
                      ...cur,
                      detail: e.currentTarget.value,
                    });
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    props.onSetEditingStep(null);
                  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    props.onSubmitEditStep();
                  }
                }}
                class="w-full resize-y rounded border border-border bg-canvas px-2 py-1 text-sm text-fg focus:border-accent focus:outline-none"
              />
              <div class="flex items-center justify-between gap-2">
                <span class="font-mono-code text-2xs text-fg-subtle">
                  Ctrl+Enter save · Esc cancel
                </span>
                <div class="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => props.onSetEditingStep(null)}
                    class="rounded px-2 py-0.5 text-xs text-fg-muted hover:text-fg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={!(props.editingStep?.title ?? '').trim()}
                    onClick={() => props.onSubmitEditStep()}
                    class="rounded bg-primary-bg px-2.5 py-0.5 text-xs font-medium text-primary-fg hover:bg-primary-hover disabled:opacity-40 cursor-pointer"
                  >
                    Save
                  </button>
                </div>
              </div>
            </div>
          </Show>

          {/* Live File-Diff Chips */}
          <Show
            when={
              !isCollapsed() &&
              props.step.files &&
              props.step.files.length > 0
            }
          >
            <div class="flex flex-wrap items-center gap-1.5 pt-1 font-mono-code text-xs text-fg-subtle">
              <For each={props.step.files}>
                {(rawRef) => {
                  const split = createMemo(() =>
                    splitFileRef(rawRef, props.targets, props.targetNameSet),
                  );
                  const match = createMemo(() =>
                    props.findMatchingDiff(split()),
                  );
                  const reviewState = () => {
                    const m = match();
                    if (!m || !props.agentId) return null;
                    return getFileReviewState(props.agentId, m);
                  };
                  const lineSuffix = () =>
                    split().lineNumber !== undefined
                      ? `:${split().lineNumber}`
                      : '';

                  return (
                    <Show
                      when={match()}
                      fallback={
                        <span
                          title={`${rawRef.filePath}${lineSuffix()}`}
                          class="inline-flex items-center rounded border border-border/60 bg-surface/40 px-1.5 py-0.5 text-2xs text-fg-subtle"
                        >
                          {split().displayPath}
                          {lineSuffix()}
                        </span>
                      }
                    >
                      {(diffMatch) => (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            jumpToDiffLocation(
                              diffMatch().targetId,
                              diffMatch().path,
                              split().lineNumber,
                            );
                          }}
                          title={`Open ${rawRef.filePath}${lineSuffix()} in Changes (+${diffMatch().additions} -${diffMatch().deletions})`}
                          class="inline-flex items-center gap-1 rounded border border-info-border/50 bg-info-bg/35 px-1.5 py-0.5 text-2xs text-info hover:brightness-110 transition cursor-pointer"
                        >
                          <Show
                            when={reviewState() === 'viewed'}
                            fallback={
                              <span
                                class={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                  reviewState() === 'outdated'
                                    ? 'bg-warn'
                                    : 'bg-accent'
                                }`}
                              />
                            }
                          >
                            <IconCheck class="h-2.5 w-2.5 text-ok shrink-0" />
                          </Show>
                          <span>
                            {split().displayPath}
                            {lineSuffix()}
                          </span>
                          <span class="text-ok tabular-nums">
                            +{diffMatch().additions}
                          </span>
                          <span class="text-danger tabular-nums">
                            -{diffMatch().deletions}
                          </span>
                        </button>
                      )}
                    </Show>
                  );
                }}
              </For>
            </div>
          </Show>

          <Show when={!isCollapsed()}>
            <QueuedNotesList notes={props.notes} />
          </Show>

          {/* Dedicated Bottom Step Action Bar (when expanded & editable) */}
          <Show
            when={
              !isCollapsed() &&
              props.canEditDraft &&
              !isEditingHere() &&
              !isComposingHere()
            }
          >
            <div
              onClick={(e) => e.stopPropagation()}
              class="mt-1 flex items-center justify-between gap-2 border-t border-border/50 pt-2"
            >
              <div class="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    props.onFocusIndex(props.index);
                    props.onSetEditingStep(null);
                    props.onSetComposer({
                      scope: 'step',
                      stepId: props.step.id,
                      stepTitle: props.step.title,
                      kind: 'suggestion',
                      text: '',
                    });
                  }}
                  title="Add note or question on this step (n)"
                  class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-2xs font-medium text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                >
                  <IconMessage class="h-2.5 w-2.5" />
                  <span>Note</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    props.onFocusIndex(props.index);
                    props.onSetComposer(null);
                    props.onSetEditingStep({
                      stepId: props.step.id,
                      title: props.step.title,
                      detail: props.step.detail,
                    });
                  }}
                  title="Edit step wording (e)"
                  class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-2xs font-medium text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                >
                  <IconPencil class="h-2.5 w-2.5" />
                  <span>Edit</span>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    props.onFocusIndex(props.index);
                    void toggleActivePlanStepSkipped(props.step.id);
                  }}
                  title={
                    isSkipped()
                      ? 'Include step again (s)'
                      : 'Skip this step during execution (s)'
                  }
                  class={`rounded px-2 py-0.5 text-2xs font-medium transition cursor-pointer ${
                    isSkipped()
                      ? 'border border-info-border/50 bg-info-bg/35 text-info hover:brightness-110'
                      : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
                  }`}
                >
                  {isSkipped() ? 'Restore' : 'Skip'}
                </button>
              </div>

              <div class="flex items-center gap-1">
                <button
                  type="button"
                  disabled={props.index === 0}
                  onClick={() => {
                    props.onFocusIndex(Math.max(0, props.index - 1));
                    void moveActivePlanStep(props.step.id, 'up');
                  }}
                  title="Move step up (Alt+↑)"
                  aria-label="Move step up"
                  class="rounded border border-border bg-canvas p-1 text-fg-subtle hover:border-border-strong hover:text-fg disabled:opacity-30 transition cursor-pointer"
                >
                  <IconArrowUp class="h-2.5 w-2.5" />
                </button>
                <button
                  type="button"
                  disabled={props.index === props.plan.steps.length - 1}
                  onClick={() => {
                    props.onFocusIndex(
                      Math.min(props.plan.steps.length - 1, props.index + 1),
                    );
                    void moveActivePlanStep(props.step.id, 'down');
                  }}
                  title="Move step down (Alt+↓)"
                  aria-label="Move step down"
                  class="rounded border border-border bg-canvas p-1 text-fg-subtle hover:border-border-strong hover:text-fg disabled:opacity-30 transition cursor-pointer"
                >
                  <IconArrowUp class="h-2.5 w-2.5 rotate-180" />
                </button>
              </div>
            </div>
          </Show>

          {/* Inline Step Note Composer */}
          <Show when={isComposingHere()}>
            <div
              onClick={(e) => e.stopPropagation()}
              class="mt-2 rounded border border-border-strong bg-surface p-2 space-y-2"
            >
              <div class="flex items-center justify-between gap-2">
                <div class="flex items-center gap-1">
                  <button
                    type="button"
                    aria-pressed={stepDraftKind() === 'suggestion'}
                    onClick={() => {
                      const cur = props.composer;
                      if (cur?.scope === 'step') {
                        props.onSetComposer({ ...cur, kind: 'suggestion' });
                      }
                    }}
                    class={`rounded px-2 py-0.5 text-2xs font-medium transition cursor-pointer ${
                      stepDraftKind() === 'suggestion'
                        ? 'bg-info-bg text-info'
                        : 'text-fg-subtle hover:text-fg-muted'
                    }`}
                  >
                    Suggestion
                  </button>
                  <button
                    type="button"
                    aria-pressed={stepDraftKind() === 'question'}
                    onClick={() => {
                      const cur = props.composer;
                      if (cur?.scope === 'step') {
                        props.onSetComposer({ ...cur, kind: 'question' });
                      }
                    }}
                    class={`rounded px-2 py-0.5 text-2xs font-medium transition cursor-pointer ${
                      stepDraftKind() === 'question'
                        ? 'bg-note-bg text-note'
                        : 'text-fg-subtle hover:text-fg-muted'
                    }`}
                  >
                    Question
                  </button>
                </div>
                <span class="font-mono-code text-2xs text-fg-subtle">
                  Ctrl+Enter to queue
                </span>
              </div>

              <textarea
                rows={2}
                autofocus
                value={props.composer?.text ?? ''}
                onInput={(e) => {
                  const cur = props.composer;
                  if (cur?.scope === 'step') {
                    props.onSetComposer({
                      ...cur,
                      text: e.currentTarget.value,
                    });
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    props.onSetComposer(null);
                  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    props.onSubmitComposer();
                  }
                }}
                placeholder={
                  stepDraftKind() === 'question'
                    ? 'Ask Claude a question about this step…'
                    : 'Suggest a change to this step…'
                }
                class="w-full resize-none rounded border border-border bg-canvas px-2.5 py-1.5 text-sm text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
              />

              <div class="flex items-center justify-end gap-1.5">
                <button
                  type="button"
                  onClick={() => props.onSetComposer(null)}
                  class="rounded px-2 py-1 text-xs text-fg-muted hover:text-fg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!(props.composer?.text ?? '').trim()}
                  onClick={() => props.onSubmitComposer()}
                  class="rounded border border-border-strong bg-surface-2 px-2.5 py-1 text-xs font-medium text-fg hover:bg-surface-3 disabled:opacity-40 cursor-pointer"
                >
                  Queue
                </button>
              </div>
            </div>
          </Show>
        </div>
      </div>
    </div>
  );
}
