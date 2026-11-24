import { createSignal, For, Show } from 'solid-js';
import {
  activeAgent,
  activeAgentId,
  activeDiffs,
  activePlan,
  activePlanNotes,
  addPlanNote,
  approveActivePlan,
  clearActivePlanNotes,
  isActivePlanPending,
  jumpToDiffLocation,
  removePlanNote,
  requestAgentPlan,
  sendPlanNotesToAgent,
} from '../store/harborStore';
import type { PlanNoteKind, PlanStatus, PlanStep } from '../types';
import {
  IconAlertCircle,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconMessage,
  IconSend,
  IconTrash,
} from './Icons';

const STATUS_BADGE: Record<PlanStatus, { label: string; cls: string }> = {
  draft: {
    label: 'Draft · Review',
    cls: 'border-warn-border bg-warn-bg text-warn',
  },
  approved: {
    label: 'Approved',
    cls: 'border-ok-border bg-ok-bg text-ok',
  },
  executing: {
    label: 'Executing',
    cls: 'border-info-border bg-info-bg text-info',
  },
  completed: {
    label: 'Completed',
    cls: 'border-border bg-surface-2 text-fg-muted',
  },
};

function StepMarker(props: { step: PlanStep; index: number }) {
  return (
    <Show
      when={props.step.status === 'done'}
      fallback={
        <Show
          when={props.step.status === 'in_progress'}
          fallback={
            <span
              class={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-border-strong bg-surface font-mono-code text-[10px] ${
                props.step.status === 'skipped'
                  ? 'text-fg-subtle line-through'
                  : 'text-fg-muted'
              }`}
            >
              {props.index + 1}
            </span>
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

export function PlanReviewView() {
  const [risksOpen, setRisksOpen] = createSignal(false);
  const [stepDraftStepId, setStepDraftStepId] = createSignal<string | null>(null);
  const [stepDraftKind, setStepDraftKind] = createSignal<PlanNoteKind>('suggestion');
  const [stepDraftBody, setStepDraftBody] = createSignal('');

  const [globalKind, setGlobalKind] = createSignal<PlanNoteKind>('suggestion');
  const [globalBody, setGlobalBody] = createSignal('');
  let globalInputRef: HTMLInputElement | undefined;

  const openStepNote = (stepId: string, kind: PlanNoteKind = 'suggestion') => {
    setStepDraftStepId(stepId);
    setStepDraftKind(kind);
    setStepDraftBody('');
  };

  const submitStepNote = (step: PlanStep) => {
    const agentId = activeAgentId();
    const body = stepDraftBody().trim();
    if (!agentId || !body) return;
    addPlanNote({
      agentId,
      stepId: step.id,
      stepTitle: step.title,
      kind: stepDraftKind(),
      body,
    });
    setStepDraftStepId(null);
    setStepDraftBody('');
  };

  const submitGlobalNote = () => {
    const agentId = activeAgentId();
    const body = globalBody().trim();
    if (!agentId || !body) return;
    addPlanNote({
      agentId,
      kind: globalKind(),
      body,
    });
    setGlobalBody('');
  };

  const prefillQuestionReply = (question: string) => {
    setGlobalKind('question');
    setGlobalBody(
      `Re "${question.slice(0, 48)}${question.length > 48 ? '...' : ''}": `,
    );
    globalInputRef?.focus();
  };

  const tryJumpToFile = (
    targetName: string,
    filePath: string,
    lineNumber?: number,
  ) => {
    const match = activeDiffs().find(
      (f) => f.targetName === targetName && f.path === filePath,
    );
    if (!match) return;
    jumpToDiffLocation(match.targetId, match.path, lineNumber);
  };

  const hasDiffForFile = (targetName: string, filePath: string) =>
    activeDiffs().some(
      (f) => f.targetName === targetName && f.path === filePath,
    );

  const globalNotes = () => activePlanNotes().filter((n) => !n.stepId);

  return (
    <div class="flex h-full flex-col bg-canvas">
      <Show
        when={activePlan()}
        fallback={
          <div class="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <div class="max-w-sm space-y-3">
              <p class="text-xs font-medium text-fg">
                No structured plan yet for{' '}
                <span class="font-mono-code">
                  {activeAgent()?.name ?? 'session'}
                </span>
              </p>
              <p class="text-[11px] leading-relaxed text-fg-subtle">
                Harbor&apos;s skill instructs Claude to call{' '}
                <code class="rounded bg-surface-2 px-1 py-0.5 font-mono-code text-[10px] text-fg-muted">
                  harbor_submit_plan
                </code>{' '}
                here instead of dumping long plans into the terminal.
              </p>
              <div class="pt-1">
                <button
                  type="button"
                  disabled={isActivePlanPending() || !activeAgentId()}
                  onClick={() => void requestAgentPlan()}
                  class="inline-flex items-center gap-1.5 rounded border border-border-strong bg-surface-2 px-3 py-1.5 text-xs font-medium text-fg hover:bg-surface-3 disabled:opacity-50 transition cursor-pointer"
                >
                  {isActivePlanPending() ? 'Drafting plan...' : 'Request Plan'}
                </button>
              </div>
            </div>
          </div>
        }
      >
        {(plan) => {
          const badge = () => STATUS_BADGE[plan().status];
          const doneCount = () =>
            plan().steps.filter((s) => s.status === 'done').length;

          return (
            <>
              {/* Scrollable plan body */}
              <div class="flex-1 min-h-0 overflow-y-auto select-text">
                {/* Plan Header */}
                <div class="border-b border-border px-4 py-3 space-y-1.5">
                  <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2 min-w-0">
                      <span class="rounded border border-border bg-surface px-1.5 py-0.5 font-mono-code text-[10px] text-fg-muted">
                        v{plan().version}
                      </span>
                      <span
                        class={`rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge().cls}`}
                      >
                        {badge().label}
                      </span>
                      <span class="font-mono-code text-[10px] text-fg-subtle">
                        {doneCount()}/{plan().steps.length} steps
                      </span>
                    </div>
                    <span class="text-[10px] text-fg-subtle shrink-0">
                      {isActivePlanPending() ? 'updating...' : plan().updatedAt}
                    </span>
                  </div>

                  <h2 class="text-[13px] font-semibold text-fg leading-snug">
                    {plan().title}
                  </h2>
                  <p class="text-xs leading-relaxed text-fg-muted">
                    {plan().summary}
                  </p>
                </div>

                {/* Open Questions from Agent */}
                <Show when={plan().questions.length > 0}>
                  <div class="border-b border-warn-border bg-warn-bg px-4 py-2.5 space-y-2">
                    <div class="flex items-center gap-1.5 text-[11px] font-medium text-warn">
                      <IconAlertCircle class="w-3.5 h-3.5 shrink-0" />
                      <span>
                        Open question{plan().questions.length > 1 ? 's' : ''} from Claude
                      </span>
                    </div>
                    <div class="space-y-1.5">
                      <For each={plan().questions}>
                        {(question) => (
                          <div class="flex items-start justify-between gap-2 text-xs text-fg">
                            <span class="leading-relaxed">{question}</span>
                            <button
                              type="button"
                              onClick={() => prefillQuestionReply(question)}
                              class="shrink-0 rounded border border-warn-border bg-canvas px-2 py-0.5 text-[10px] font-medium text-warn hover:bg-surface-2 transition cursor-pointer"
                            >
                              Answer
                            </button>
                          </div>
                        )}
                      </For>
                    </div>
                  </div>
                </Show>

                {/* Steps List */}
                <div class="divide-y divide-border">
                  <For each={plan().steps}>
                    {(step, idx) => {
                      const stepNotes = () =>
                        activePlanNotes().filter((n) => n.stepId === step.id);

                      return (
                        <div class="group px-4 py-3 hover:bg-surface/60 transition">
                          <div class="flex items-start gap-2.5">
                            <div class="pt-0.5">
                              <StepMarker step={step} index={idx()} />
                            </div>
                            <div class="min-w-0 flex-1 space-y-1">
                              <div class="flex items-start justify-between gap-2">
                                <span
                                  class={`text-[12.5px] font-medium leading-snug ${
                                    step.status === 'skipped'
                                      ? 'text-fg-subtle line-through'
                                      : 'text-fg'
                                  }`}
                                >
                                  {step.title}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => openStepNote(step.id, 'suggestion')}
                                  class="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-fg-subtle opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                                  title="Add suggestion or question on this step"
                                >
                                  + Note
                                </button>
                              </div>

                              <p class="text-[11.5px] leading-relaxed text-fg-muted">
                                {step.detail}
                              </p>

                              {/* File targets */}
                              <Show when={step.files && step.files.length > 0}>
                                <div class="flex flex-wrap gap-1.5 pt-1">
                                  <For each={step.files}>
                                    {(ref) => {
                                      const linked = () =>
                                        hasDiffForFile(ref.targetName, ref.filePath);
                                      const label = `${ref.targetName}:${ref.filePath}${
                                        ref.lineNumber ? `:${ref.lineNumber}` : ''
                                      }`;
                                      return (
                                        <Show
                                          when={linked()}
                                          fallback={
                                            <span class="rounded border border-border bg-surface px-1.5 py-0.5 font-mono-code text-[10px] text-fg-subtle">
                                              {label}
                                            </span>
                                          }
                                        >
                                          <button
                                            type="button"
                                            onClick={() =>
                                              tryJumpToFile(
                                                ref.targetName,
                                                ref.filePath,
                                                ref.lineNumber,
                                              )
                                            }
                                            class="rounded border border-info-border bg-info-bg px-1.5 py-0.5 font-mono-code text-[10px] text-info hover:brightness-110 transition cursor-pointer"
                                            title="Open file in Changes"
                                          >
                                            {label}
                                          </button>
                                        </Show>
                                      );
                                    }}
                                  </For>
                                </div>
                              </Show>

                              {/* Queued Notes on Step */}
                              <Show when={stepNotes().length > 0}>
                                <div class="mt-2 space-y-1 border-l-2 border-accent pl-2.5">
                                  <For each={stepNotes()}>
                                    {(note) => (
                                      <div class="flex items-start justify-between gap-2 text-[11px]">
                                        <div class="min-w-0">
                                          <span
                                            class={`mr-1.5 rounded px-1 py-0.5 font-mono-code text-[9.5px] uppercase ${
                                              note.kind === 'question'
                                                ? 'bg-note-bg text-note'
                                                : 'bg-info-bg text-info'
                                            }`}
                                          >
                                            {note.kind}
                                          </span>
                                          <span class="text-fg">{note.body}</span>
                                        </div>
                                        <button
                                          type="button"
                                          aria-label="Remove step note"
                                          onClick={() => removePlanNote(note.id)}
                                          class="shrink-0 text-fg-subtle hover:text-danger cursor-pointer"
                                          title="Remove note"
                                        >
                                          <IconTrash class="w-3 h-3" />
                                        </button>
                                      </div>
                                    )}
                                  </For>
                                </div>
                              </Show>

                              {/* Inline Step Note Composer */}
                              <Show when={stepDraftStepId() === step.id}>
                                <div class="mt-2 rounded border border-border-strong bg-surface p-2 space-y-2">
                                  <div class="flex items-center gap-1">
                                    <button
                                      type="button"
                                      aria-pressed={stepDraftKind() === 'suggestion'}
                                      onClick={() => setStepDraftKind('suggestion')}
                                      class={`rounded px-2 py-0.5 text-[10px] font-medium transition cursor-pointer ${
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
                                      onClick={() => setStepDraftKind('question')}
                                      class={`rounded px-2 py-0.5 text-[10px] font-medium transition cursor-pointer ${
                                        stepDraftKind() === 'question'
                                          ? 'bg-note-bg text-note'
                                          : 'text-fg-subtle hover:text-fg-muted'
                                      }`}
                                    >
                                      Question
                                    </button>
                                  </div>
                                  <textarea
                                    rows={2}
                                    value={stepDraftBody()}
                                    onInput={(e) => setStepDraftBody(e.currentTarget.value)}
                                    onKeyDown={(e) => {
                                      if (e.key === 'Escape') {
                                        setStepDraftStepId(null);
                                      } else if (
                                        e.key === 'Enter' &&
                                        (e.metaKey || e.ctrlKey)
                                      ) {
                                        e.preventDefault();
                                        submitStepNote(step);
                                      }
                                    }}
                                    placeholder={
                                      stepDraftKind() === 'question'
                                        ? 'Ask Claude a question about this step...'
                                        : 'Suggest a change to this step...'
                                    }
                                    class="w-full resize-none rounded border border-border bg-canvas px-2 py-1.5 text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                                    autofocus
                                  />
                                  <div class="flex items-center justify-end gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => setStepDraftStepId(null)}
                                      class="rounded px-2 py-1 text-[11px] text-fg-muted hover:text-fg cursor-pointer"
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      disabled={!stepDraftBody().trim()}
                                      onClick={() => submitStepNote(step)}
                                      class="rounded border border-border-strong bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-fg hover:bg-surface-3 disabled:opacity-40 cursor-pointer"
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
                    }}
                  </For>
                </div>

                {/* Collapsible Risks */}
                <Show when={plan().risks.length > 0}>
                  <div class="border-t border-border">
                    <button
                      type="button"
                      aria-expanded={risksOpen()}
                      onClick={() => setRisksOpen((v) => !v)}
                      class="flex w-full items-center gap-1.5 px-4 py-2 text-left text-[11px] font-medium text-fg-muted hover:bg-surface hover:text-fg transition cursor-pointer"
                    >
                      <Show
                        when={risksOpen()}
                        fallback={<IconChevronRight class="w-3.5 h-3.5" />}
                      >
                        <IconChevronDown class="w-3.5 h-3.5" />
                      </Show>
                      <span>Risks &amp; edge cases ({plan().risks.length})</span>
                    </button>
                    <Show when={risksOpen()}>
                      <ul class="space-y-1.5 px-4 pb-3 pl-9 text-[11.5px] leading-relaxed text-fg-muted list-disc">
                        <For each={plan().risks}>
                          {(risk) => <li>{risk}</li>}
                        </For>
                      </ul>
                    </Show>
                  </div>
                </Show>

                {/* Overall Queued Notes */}
                <Show when={globalNotes().length > 0}>
                  <div class="border-t border-border px-4 py-2.5 space-y-1.5 bg-surface">
                    <div class="text-[10px] font-medium uppercase tracking-wide text-fg-subtle">
                      Overall follow-up notes ({globalNotes().length})
                    </div>
                    <For each={globalNotes()}>
                      {(note) => (
                        <div class="flex items-start justify-between gap-2 text-[11.5px]">
                          <div class="min-w-0">
                            <span
                              class={`mr-1.5 rounded px-1 py-0.5 font-mono-code text-[9.5px] uppercase ${
                                note.kind === 'question'
                                  ? 'bg-note-bg text-note'
                                  : 'bg-info-bg text-info'
                              }`}
                            >
                              {note.kind}
                            </span>
                            <span class="text-fg">{note.body}</span>
                          </div>
                          <button
                            type="button"
                            aria-label="Remove overall note"
                            onClick={() => removePlanNote(note.id)}
                            class="shrink-0 text-fg-subtle hover:text-danger cursor-pointer"
                            title="Remove note"
                          >
                            <IconTrash class="w-3 h-3" />
                          </button>
                        </div>
                      )}
                    </For>
                  </div>
                </Show>
              </div>

              {/* Bottom Action Dock */}
              <div class="shrink-0 border-t border-border bg-surface px-3 py-2.5 space-y-2">
                <div class="flex items-center gap-1.5">
                  <div class="flex shrink-0 items-center rounded border border-border bg-canvas p-0.5">
                    <button
                      type="button"
                      aria-pressed={globalKind() === 'suggestion'}
                      onClick={() => setGlobalKind('suggestion')}
                      class={`rounded px-1.5 py-0.5 text-[10px] font-medium transition cursor-pointer ${
                        globalKind() === 'suggestion'
                          ? 'bg-surface-2 text-info'
                          : 'text-fg-subtle hover:text-fg-muted'
                      }`}
                    >
                      Suggest
                    </button>
                    <button
                      type="button"
                      aria-pressed={globalKind() === 'question'}
                      onClick={() => setGlobalKind('question')}
                      class={`rounded px-1.5 py-0.5 text-[10px] font-medium transition cursor-pointer ${
                        globalKind() === 'question'
                          ? 'bg-surface-2 text-note'
                          : 'text-fg-subtle hover:text-fg-muted'
                      }`}
                    >
                      Ask
                    </button>
                  </div>

                  <input
                    ref={globalInputRef}
                    type="text"
                    value={globalBody()}
                    onInput={(e) => setGlobalBody(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        submitGlobalNote();
                      }
                    }}
                    placeholder={
                      globalKind() === 'question'
                        ? 'Ask a follow-up question...'
                        : 'Add suggestion for overall plan...'
                    }
                    class="min-w-0 flex-1 rounded border border-border bg-canvas px-2.5 py-1 text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                  />

                  <button
                    type="button"
                    disabled={!globalBody().trim()}
                    onClick={submitGlobalNote}
                    class="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-surface-2 px-2 py-1 text-[11px] font-medium text-fg hover:border-border-strong disabled:opacity-40 transition cursor-pointer"
                    title="Queue follow-up note"
                  >
                    <IconMessage class="w-3 h-3" />
                    <span>Add</span>
                  </button>
                </div>

                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-2 text-[11px] text-fg-subtle">
                    <Show when={activePlanNotes().length > 0}>
                      <span>{activePlanNotes().length} queued</span>
                      <button
                        type="button"
                        onClick={clearActivePlanNotes}
                        class="text-fg-muted hover:text-fg underline underline-offset-2 cursor-pointer"
                      >
                        Clear
                      </button>
                    </Show>
                  </div>

                  <div class="flex items-center gap-1.5">
                    <button
                      type="button"
                      disabled={
                        activePlanNotes().length === 0 || isActivePlanPending()
                      }
                      onClick={() => void sendPlanNotesToAgent()}
                      class="inline-flex items-center gap-1 rounded border border-border bg-surface-2 px-2.5 py-1 text-[11px] font-medium text-fg hover:border-border-strong disabled:opacity-40 transition cursor-pointer"
                    >
                      <IconSend class="w-3 h-3" />
                      <span>
                        Send Follow-up ({activePlanNotes().length})
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={
                        isActivePlanPending() ||
                        plan().status === 'executing' ||
                        plan().status === 'completed'
                      }
                      onClick={approveActivePlan}
                      class="inline-flex items-center gap-1 rounded border border-ok-border bg-ok-bg px-2.5 py-1 text-[11px] font-medium text-ok hover:brightness-110 disabled:opacity-40 transition cursor-pointer"
                    >
                      <IconCheck class="w-3 h-3" />
                      <span>
                        {plan().status === 'executing'
                          ? 'Executing'
                          : plan().status === 'completed'
                            ? 'Done'
                            : 'Approve & Execute'}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            </>
          );
        }}
      </Show>
    </div>
  );
}
