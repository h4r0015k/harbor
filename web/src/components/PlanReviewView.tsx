import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';
import { formatDisplayPath, isTypingContext } from '../lib/format';
import {
  activeAgent,
  activeAgentId,
  activeDiffs,
  activePlan,
  activePlanNotes,
  addPlanNote,
  approveActivePlan,
  clearActivePlanNotes,
  getPlanStepReviewState,
  isActivePlanPending,
  isPlanRiskAcknowledged,
  jumpToDiffLocation,
  removePlanNote,
  reviewOpen,
  reviewTab,
  sendPlanNotesToAgent,
  togglePlanRiskAcknowledged,
  togglePlanStepReviewed,
} from '../store/harborStore';
import type {
  AgentPlan,
  PlanNote,
  PlanNoteKind,
  PlanStatus,
  PlanStep,
  PlanStepReviewState,
} from '../types';
import {
  IconAlertCircle,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconMessage,
  IconSend,
  IconX,
} from './Icons';
import { RichInlineText } from './RichInlineText';

const STATUS_LABEL: Record<PlanStatus, string> = {
  draft: 'Draft',
  approved: 'Approved',
  executing: 'Executing',
  completed: 'Completed',
};

interface SplitFileRef {
  repo: string;
  relPath: string;
  displayPath: string;
  rawTargetName: string;
  rawFilePath: string;
  lineNumber?: number;
}

function splitFileRef(
  ref: { targetName: string; filePath: string; lineNumber?: number },
  targets: { name: string; path: string }[],
  targetNames: Set<string>,
): SplitFileRef {
  const display = formatDisplayPath(ref.filePath, targets);
  const cleanPath = ref.filePath.replace(/\\/g, '/').trim().replace(/^\.\//, '');
  const explicitTarget = ref.targetName.trim();
  if (explicitTarget) {
    const rel = cleanPath.startsWith('/') ? display : cleanPath;
    return {
      repo: explicitTarget,
      relPath: rel,
      displayPath: targets.length > 1 ? `${explicitTarget}/${rel}` : rel,
      rawTargetName: explicitTarget,
      rawFilePath: ref.filePath,
      lineNumber: ref.lineNumber,
    };
  }
  const slashIdx = display.indexOf('/');
  if (slashIdx > 0) {
    const first = display.slice(0, slashIdx);
    const rest = display.slice(slashIdx + 1);
    if (rest && (targetNames.has(first) || first.includes('-'))) {
      return {
        repo: first,
        relPath: rest,
        displayPath: display,
        rawTargetName: '',
        rawFilePath: ref.filePath,
        lineNumber: ref.lineNumber,
      };
    }
  }
  return {
    repo: '',
    relPath: display,
    displayPath: display,
    rawTargetName: '',
    rawFilePath: ref.filePath,
    lineNumber: ref.lineNumber,
  };
}

function countPlanFiles(
  plan: AgentPlan,
  targets: { name: string; path: string }[],
  targetNames: Set<string>,
): number {
  const allFiles = new Set<string>();
  for (const step of plan.steps) {
    for (const ref of step.files ?? []) {
      const split = splitFileRef(ref, targets, targetNames);
      allFiles.add(`${split.repo}:${split.relPath}`);
    }
  }
  return allFiles.size;
}

function splitRiskLead(risk: string): { lead: string; body: string } {
  const idx = risk.indexOf(':');
  if (idx > 0 && idx <= 60) {
    const after = risk.slice(idx + 1);
    if (!after.startsWith('//')) {
      return {
        lead: risk.slice(0, idx).trim(),
        body: after.trim(),
      };
    }
  }
  return { lead: '', body: risk };
}

function InlineTextComposer(props: {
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
        class="min-w-0 flex-1 bg-transparent px-1.5 py-0.5 text-xs text-fg placeholder:text-fg-subtle focus:outline-none"
      />
      <button
        type="button"
        onClick={() => props.onCancel()}
        class="rounded px-2 py-0.5 text-[11px] text-fg-muted hover:text-fg cursor-pointer"
      >
        Cancel
      </button>
      <button
        type="button"
        disabled={!props.value.trim()}
        onClick={() => props.onSubmit()}
        class="rounded border border-border-strong bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-fg hover:bg-surface-3 disabled:opacity-40 cursor-pointer"
      >
        Queue
      </button>
    </div>
  );
}

function StepMarker(props: {
  step: PlanStep;
  index: number;
  isDraft: boolean;
  reviewState: PlanStepReviewState;
  onToggleReviewed?: () => void;
}) {
  if (props.isDraft) {
    const reviewed = () => props.reviewState === 'reviewed';
    const changed = () => props.reviewState === 'changed';
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          props.onToggleReviewed?.();
        }}
        title={
          reviewed()
            ? 'Marked reviewed (click or press v to unmark)'
            : changed()
              ? 'Step changed since review — click or press v to re-verify'
              : 'Mark step reviewed (click or press v)'
        }
        aria-pressed={reviewed()}
        class={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border font-mono-code text-[10px] transition cursor-pointer ${
          reviewed()
            ? 'border-ok-border bg-ok-bg text-ok'
            : changed()
              ? 'border-warn-border bg-warn-bg text-warn'
              : 'border-border-strong bg-surface text-fg-muted hover:border-fg-subtle hover:text-fg'
        }`}
      >
        <Show when={reviewed()} fallback={<>{props.index + 1}</>}>
          <IconCheck class="w-3 h-3" />
        </Show>
      </button>
    );
  }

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

function QueuedNotesList(props: { notes: PlanNote[]; badgeLabel?: string }) {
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
              <div class="flex items-start justify-between gap-2 text-[11.5px]">
                <div class="min-w-0 leading-relaxed">
                  <span
                    class={`mr-1.5 rounded px-1 py-0.2 font-mono-code text-[9.5px] uppercase ${badgeCls}`}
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

type ActiveComposer =
  | { scope: 'question'; index: number; text: string }
  | {
      scope: 'step';
      stepId: string;
      stepTitle: string;
      kind: PlanNoteKind;
      text: string;
    }
  | { scope: 'risk'; index: number; text: string };

export function PlanReviewView() {
  const [gatesShowOverride, setGatesShowOverride] = createSignal<
    boolean | null
  >(null);
  const [composer, setComposer] = createSignal<ActiveComposer | null>(null);
  const [focusedStepIdx, setFocusedStepIdx] = createSignal(0);
  const [approveConfirmOpen, setApproveConfirmOpen] = createSignal(false);

  const [globalKind, setGlobalKind] = createSignal<PlanNoteKind>('suggestion');
  const [globalBody, setGlobalBody] = createSignal('');

  let scrollContainerRef: HTMLDivElement | undefined;
  const stepElementMap = new Map<string, HTMLDivElement>();

  const targets = createMemo(() => activeAgent()?.targets ?? []);
  const targetNameSet = createMemo(
    () => new Set(targets().map((t) => t.name)),
  );

  // Reset transient UI state when switching agents or plan versions
  createEffect(() => {
    const plan = activePlan();
    void plan?.id;
    void plan?.version;
    setFocusedStepIdx(0);
    setComposer(null);
    setGatesShowOverride(null);
    setApproveConfirmOpen(false);
  });

  const scrollToSection = (sectionId: string) => {
    const el = scrollContainerRef?.querySelector<HTMLElement>(`#${sectionId}`);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  const scrollStepIntoView = (stepId: string) => {
    const el = stepElementMap.get(stepId);
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    }
  };

  onMount(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && approveConfirmOpen()) {
        setApproveConfirmOpen(false);
        return;
      }
      if (
        !reviewOpen() ||
        reviewTab() !== 'plan' ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        isTypingContext(e.target)
      ) {
        return;
      }
      const plan = activePlan();
      const agentId = activeAgentId();
      if (!plan || !agentId || plan.steps.length === 0) return;

      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        const next = Math.min(plan.steps.length - 1, focusedStepIdx() + 1);
        setFocusedStepIdx(next);
        scrollStepIntoView(plan.steps[next].id);
      } else if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        const prev = Math.max(0, focusedStepIdx() - 1);
        setFocusedStepIdx(prev);
        scrollStepIntoView(plan.steps[prev].id);
      } else if (e.key === 'v' && plan.status === 'draft') {
        e.preventDefault();
        const step = plan.steps[focusedStepIdx()];
        if (step) {
          togglePlanStepReviewed(agentId, plan.id, step);
        }
      } else if (e.key === 'n') {
        e.preventDefault();
        const step = plan.steps[focusedStepIdx()];
        if (step) {
          setComposer({
            scope: 'step',
            stepId: step.id,
            stepTitle: step.title,
            kind: 'suggestion',
            text: '',
          });
          scrollStepIntoView(step.id);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown));
  });

  const findMatchingDiff = (split: SplitFileRef) => {
    const target = split.repo || split.rawTargetName;
    return activeDiffs().find((f) => {
      if (target) {
        return (
          (f.targetName === target &&
            (f.path === split.relPath || f.path === split.rawFilePath)) ||
          f.path === split.rawFilePath
        );
      }
      return (
        f.path === split.relPath ||
        split.rawFilePath.endsWith(`/${f.path}`)
      );
    });
  };

  const submitInlineComposer = () => {
    const current = composer();
    const agentId = activeAgentId();
    const plan = activePlan();
    if (!current || !agentId || !plan) return;
    const body = current.text.trim();
    if (!body) return;

    if (current.scope === 'question') {
      addPlanNote({
        agentId,
        questionIndex: current.index,
        targetLabel: plan.questions[current.index],
        kind: 'question',
        body,
      });
    } else if (current.scope === 'risk') {
      addPlanNote({
        agentId,
        riskIndex: current.index,
        targetLabel: plan.risks[current.index],
        kind: 'suggestion',
        body,
      });
    } else {
      addPlanNote({
        agentId,
        stepId: current.stepId,
        stepTitle: current.stepTitle,
        kind: current.kind,
        body,
      });
    }
    setComposer(null);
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

  const notesForQuestion = (index: number) =>
    activePlanNotes().filter((n) => n.questionIndex === index);

  const notesForStep = (stepId: string) =>
    activePlanNotes().filter((n) => n.stepId === stepId);

  const notesForRisk = (index: number) =>
    activePlanNotes().filter((n) => n.riskIndex === index);

  const globalNotes = () =>
    activePlanNotes().filter(
      (n) =>
        !n.stepId &&
        n.questionIndex === undefined &&
        n.riskIndex === undefined,
    );

  return (
    <div class="flex h-full flex-col bg-canvas">
      <Show
        when={activePlan()}
        fallback={
          <div class="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <div class="max-w-sm space-y-1.5">
              <p class="text-xs font-medium text-fg">
                No plan yet for{' '}
                <span class="font-mono-code">
                  {activeAgent()?.name ?? 'session'}
                </span>
              </p>
              <p class="text-[11px] leading-relaxed text-fg-subtle">
                Ask Claude to plan a task in the terminal to review steps and
                decisions here.
              </p>
            </div>
          </div>
        }
      >
        {(plan) => {
          const isDraft = () => plan().status === 'draft';
          const agentId = () => activeAgentId() ?? '';

          const answeredQuestionCount = () =>
            plan().questions.filter((_, idx) => notesForQuestion(idx).length > 0)
              .length;

          const unansweredQuestionCount = () =>
            plan().questions.length - answeredQuestionCount();

          const ackedRiskCount = () => {
            const id = agentId();
            if (!id) return 0;
            return plan().risks.filter((r, idx) =>
              isPlanRiskAcknowledged(id, plan().id, idx, r),
            ).length;
          };

          const unackedRiskCount = () =>
            plan().risks.length - ackedRiskCount();

          const openGateItems = () =>
            unansweredQuestionCount() + unackedRiskCount();

          const gatesExpanded = () =>
            gatesShowOverride() ?? openGateItems() > 0;

          const reviewedStepCount = () => {
            const id = agentId();
            if (!id) return 0;
            return plan().steps.filter(
              (s) => getPlanStepReviewState(id, plan().id, s) === 'reviewed',
            ).length;
          };

          const unreviewedStepCount = () =>
            Math.max(0, plan().steps.length - reviewedStepCount());

          const totalFiles = createMemo(() =>
            countPlanFiles(plan(), targets(), targetNameSet()),
          );

          const openGates = createMemo(() => {
            const gates: string[] = [];
            const uq = unansweredQuestionCount();
            if (uq > 0) {
              gates.push(`${uq} unanswered decision${uq === 1 ? '' : 's'}`);
            }
            const ur = unackedRiskCount();
            if (ur > 0) {
              gates.push(`${ur} unacknowledged risk${ur === 1 ? '' : 's'}`);
            }
            const us = isDraft() ? unreviewedStepCount() : 0;
            if (us > 0) {
              gates.push(`${us} unreviewed step${us === 1 ? '' : 's'}`);
            }
            return gates;
          });

          const canDirectlyApprove = () => openGates().length === 0;

          return (
            <>
              {/* Scrollable Plan Document */}
              <div
                ref={scrollContainerRef}
                class="flex-1 min-h-0 overflow-y-auto select-text"
              >
                {/* Clean Header */}
                <div class="border-b border-border px-4 pt-3.5 pb-3">
                  <h2 class="text-[13.5px] font-semibold tracking-tight text-fg leading-snug">
                    {plan().title}
                  </h2>
                  <div class="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-fg-subtle tabular-nums">
                    <span
                      class={
                        isDraft()
                          ? 'text-warn font-medium'
                          : plan().status === 'executing'
                            ? 'text-info font-medium'
                            : 'text-fg-muted'
                      }
                    >
                      {STATUS_LABEL[plan().status]}
                    </span>
                    <span>·</span>
                    <span>
                      {isActivePlanPending() ? 'updating...' : plan().updatedAt}
                    </span>
                    <Show when={totalFiles() > 0}>
                      <span>·</span>
                      <span>
                        {totalFiles()} {totalFiles() === 1 ? 'file' : 'files'}
                      </span>
                    </Show>
                  </div>
                  <p class="mt-2 text-[12px] leading-[1.55] text-fg-muted">
                    <RichInlineText text={plan().summary} />
                  </p>
                </div>

                {/* Unified "Before you approve" block: Decisions + Risks */}
                <Show
                  when={plan().questions.length > 0 || plan().risks.length > 0}
                >
                  <div
                    id="plan-gates"
                    class={`border-b border-border border-l-2 ${
                      openGateItems() > 0 ? 'border-l-warn' : 'border-l-ok'
                    }`}
                  >
                    <button
                      type="button"
                      aria-expanded={gatesExpanded()}
                      onClick={() => setGatesShowOverride(!gatesExpanded())}
                      class={`flex w-full items-center justify-between gap-2 px-4 py-2 text-left transition cursor-pointer ${
                        openGateItems() > 0
                          ? 'bg-warn-bg/50 hover:bg-warn-bg/70'
                          : 'bg-ok-bg/35 hover:bg-ok-bg/50'
                      }`}
                    >
                      <div
                        class={`flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider ${
                          openGateItems() > 0 ? 'text-warn' : 'text-ok'
                        }`}
                      >
                        <Show
                          when={openGateItems() === 0}
                          fallback={
                            <IconAlertCircle class="w-3.5 h-3.5 shrink-0" />
                          }
                        >
                          <IconCheck class="w-3.5 h-3.5 shrink-0" />
                        </Show>
                        <span>
                          {openGateItems() > 0
                            ? 'Before you approve'
                            : 'Decisions answered · risks acknowledged'}
                        </span>
                      </div>

                      <div class="flex items-center gap-2 text-[10.5px] text-fg-subtle">
                        <Show when={openGateItems() > 0}>
                          <span class="font-mono-code tabular-nums text-warn">
                            {openGateItems()} open
                          </span>
                        </Show>
                        <Show
                          when={gatesExpanded()}
                          fallback={<IconChevronRight class="w-3.5 h-3.5" />}
                        >
                          <IconChevronDown class="w-3.5 h-3.5" />
                        </Show>
                      </div>
                    </button>

                    <Show when={gatesExpanded()}>
                      <div class="divide-y divide-border/70 border-t border-border/60">
                        {/* Decisions list */}
                        <For each={plan().questions}>
                          {(question, idx) => {
                            const qNotes = () => notesForQuestion(idx());
                            const isAnswered = () => qNotes().length > 0;
                            const isComposingHere = () => {
                              const c = composer();
                              return (
                                c?.scope === 'question' && c.index === idx()
                              );
                            };

                            return (
                              <div
                                onClick={() => {
                                  if (window.getSelection()?.toString()) return;
                                  setComposer(
                                    isComposingHere()
                                      ? null
                                      : {
                                          scope: 'question',
                                          index: idx(),
                                          text: '',
                                        },
                                  );
                                }}
                                class="group px-4 py-2.5 bg-canvas/50 hover:bg-surface/40 transition cursor-pointer"
                              >
                                <div class="flex items-start justify-between gap-3">
                                  <div class="flex items-start gap-2.5 min-w-0">
                                    <span
                                      class={`mt-0.5 shrink-0 font-mono-code text-[11px] font-medium tabular-nums ${
                                        isAnswered()
                                          ? 'text-ok'
                                          : 'text-fg-subtle'
                                      }`}
                                    >
                                      <Show
                                        when={!isAnswered()}
                                        fallback={<>✓ Q{idx() + 1}</>}
                                      >
                                        Q{idx() + 1}
                                      </Show>
                                    </span>
                                    <p class="text-[12px] leading-[1.55] text-fg">
                                      <RichInlineText text={question} />
                                    </p>
                                  </div>

                                  <span class="shrink-0 text-[11px] text-fg-subtle opacity-0 group-hover:opacity-100 transition-opacity">
                                    {isAnswered() ? '+ Add' : 'Answer'}
                                  </span>
                                </div>

                                <div class="pl-7">
                                  <QueuedNotesList
                                    notes={qNotes()}
                                    badgeLabel="answer"
                                  />

                                  <Show when={isComposingHere()}>
                                    <InlineTextComposer
                                      value={composer()?.text ?? ''}
                                      placeholder={`Answer Q${idx() + 1}… (Enter to queue)`}
                                      onInput={(text) => {
                                        const cur = composer();
                                        if (cur?.scope === 'question') {
                                          setComposer({ ...cur, text });
                                        }
                                      }}
                                      onCancel={() => setComposer(null)}
                                      onSubmit={submitInlineComposer}
                                    />
                                  </Show>
                                </div>
                              </div>
                            );
                          }}
                        </For>

                        {/* Risks sub-list (require explicit ack) */}
                        <Show when={plan().risks.length > 0}>
                          <div class="bg-surface/25 px-4 py-1.5 text-[10px] font-semibold uppercase tracking-wider text-fg-subtle">
                            Risks to acknowledge ({ackedRiskCount()}/
                            {plan().risks.length})
                          </div>
                        </Show>
                        <For each={plan().risks}>
                          {(risk, idx) => {
                            const parsed = createMemo(() =>
                              splitRiskLead(risk),
                            );
                            const acked = () =>
                              Boolean(agentId()) &&
                              isPlanRiskAcknowledged(
                                agentId(),
                                plan().id,
                                idx(),
                                risk,
                              );
                            const rNotes = () => notesForRisk(idx());
                            const isComposingHere = () => {
                              const c = composer();
                              return c?.scope === 'risk' && c.index === idx();
                            };

                            return (
                              <div class="group px-4 py-2.5 hover:bg-surface/35 transition">
                                <div class="flex items-start justify-between gap-3">
                                  <label class="flex items-start gap-2.5 min-w-0 text-[12px] leading-[1.55] cursor-pointer flex-1">
                                    <input
                                      type="checkbox"
                                      checked={acked()}
                                      onChange={() => {
                                        if (agentId()) {
                                          togglePlanRiskAcknowledged(
                                            agentId(),
                                            plan().id,
                                            idx(),
                                            risk,
                                          );
                                        }
                                      }}
                                      aria-label={`Acknowledge risk: ${risk}`}
                                      class="mt-1 rounded border-border-strong bg-canvas accent-accent cursor-pointer shrink-0"
                                    />
                                    <div
                                      class={`min-w-0 ${acked() ? 'text-fg-subtle' : ''}`}
                                    >
                                      <Show when={parsed().lead}>
                                        <span
                                          class={`font-medium ${acked() ? 'text-fg-subtle' : 'text-fg'}`}
                                        >
                                          {parsed().lead}:{' '}
                                        </span>
                                      </Show>
                                      <span class="text-fg-muted">
                                        <RichInlineText text={parsed().body} />
                                      </span>
                                    </div>
                                  </label>

                                  <button
                                    type="button"
                                    onClick={() =>
                                      setComposer({
                                        scope: 'risk',
                                        index: idx(),
                                        text: '',
                                      })
                                    }
                                    class="shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                                    title="Add mitigation or note for this risk"
                                  >
                                    <IconMessage class="w-3 h-3" />
                                    <span>Note</span>
                                  </button>
                                </div>

                                <div class="pl-6">
                                  <QueuedNotesList
                                    notes={rNotes()}
                                    badgeLabel="risk"
                                  />

                                  <Show when={isComposingHere()}>
                                    <InlineTextComposer
                                      value={composer()?.text ?? ''}
                                      placeholder="Mitigation or constraint for this risk… (Enter to queue)"
                                      onInput={(text) => {
                                        const cur = composer();
                                        if (cur?.scope === 'risk') {
                                          setComposer({ ...cur, text });
                                        }
                                      }}
                                      onCancel={() => setComposer(null)}
                                      onSubmit={submitInlineComposer}
                                    />
                                  </Show>
                                </div>
                              </div>
                            );
                          }}
                        </For>
                      </div>
                    </Show>
                  </div>
                </Show>

                {/* Section 2: Execution Steps */}
                <div id="plan-steps">
                  <div class="flex items-center justify-between gap-2 border-b border-border bg-surface/40 px-4 py-2">
                    <span class="text-[10.5px] font-semibold uppercase tracking-wider text-fg-subtle">
                      Execution steps
                    </span>

                    <Show when={isDraft() && plan().steps.length > 0}>
                      <span class="font-mono-code text-[10.5px] text-fg-muted tabular-nums">
                        {reviewedStepCount()}/{plan().steps.length} reviewed
                      </span>
                    </Show>
                  </div>

                  <div class="divide-y divide-border">
                    <For each={plan().steps}>
                      {(step, idx) => {
                        const sNotes = () => notesForStep(step.id);
                        const reviewState = (): PlanStepReviewState =>
                          agentId()
                            ? getPlanStepReviewState(agentId(), plan().id, step)
                            : 'unreviewed';
                        const isFocused = () => focusedStepIdx() === idx();
                        const isComposingHere = () => {
                          const c = composer();
                          return c?.scope === 'step' && c.stepId === step.id;
                        };
                        const stepDraftKind = () => {
                          const c = composer();
                          return c?.scope === 'step' ? c.kind : 'suggestion';
                        };

                        return (
                          <div
                            ref={(el) => stepElementMap.set(step.id, el)}
                            onClick={() => setFocusedStepIdx(idx())}
                            class={`group border-l-2 px-4 py-2.5 transition ${
                              isFocused()
                                ? 'border-l-accent bg-surface/45'
                                : 'border-l-transparent hover:bg-surface/35'
                            }`}
                          >
                            <div class="flex items-start gap-2.5">
                              <div class="pt-0.5">
                                <StepMarker
                                  step={step}
                                  index={idx()}
                                  isDraft={isDraft()}
                                  reviewState={reviewState()}
                                  onToggleReviewed={() =>
                                    togglePlanStepReviewed(
                                      agentId(),
                                      plan().id,
                                      step,
                                    )
                                  }
                                />
                              </div>

                              <div class="min-w-0 flex-1 space-y-1">
                                <div class="flex items-start justify-between gap-2">
                                  <div class="flex items-center gap-1.5 min-w-0 flex-wrap">
                                    <span
                                      class={`text-[12.5px] font-semibold leading-snug ${
                                        step.status === 'skipped'
                                          ? 'text-fg-subtle line-through'
                                          : isDraft() &&
                                              reviewState() === 'reviewed'
                                            ? 'text-fg-muted'
                                            : 'text-fg'
                                      }`}
                                    >
                                      {step.title}
                                    </span>
                                    <Show
                                      when={
                                        isDraft() && reviewState() === 'changed'
                                      }
                                    >
                                      <span
                                        title="Step changed since you reviewed it"
                                        class="rounded bg-warn-bg px-1.5 py-0.2 font-mono-code text-[9.5px] font-medium text-warn"
                                      >
                                        changed
                                      </span>
                                    </Show>
                                  </div>

                                  <button
                                    type="button"
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      setFocusedStepIdx(idx());
                                      setComposer({
                                        scope: 'step',
                                        stepId: step.id,
                                        stepTitle: step.title,
                                        kind: 'suggestion',
                                        text: '',
                                      });
                                    }}
                                    class={`shrink-0 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer ${
                                      isFocused() || isComposingHere()
                                        ? 'opacity-100'
                                        : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100'
                                    }`}
                                    title="Add note or question on this step (n)"
                                  >
                                    <IconMessage class="w-3 h-3" />
                                    <span>Note</span>
                                  </button>
                                </div>

                                <p class="text-[12px] leading-[1.55] text-fg-muted">
                                  <RichInlineText text={step.detail} />
                                </p>

                                {/* Quiet comma-separated repo-relative file list */}
                                <Show when={step.files && step.files.length > 0}>
                                  <div class="flex flex-wrap items-center gap-x-1 gap-y-0.5 pt-0.5 font-mono-code text-[11px] text-fg-subtle">
                                    <For each={step.files}>
                                      {(rawRef, fIdx) => {
                                        const split = createMemo(() =>
                                          splitFileRef(
                                            rawRef,
                                            targets(),
                                            targetNameSet(),
                                          ),
                                        );
                                        const match = createMemo(() =>
                                          findMatchingDiff(split()),
                                        );
                                        const lineSuffix = () =>
                                          split().lineNumber !== undefined
                                            ? `:${split().lineNumber}`
                                            : '';

                                        return (
                                          <>
                                            <Show when={fIdx() > 0}>
                                              <span>,</span>
                                            </Show>
                                            <Show
                                              when={match()}
                                              fallback={
                                                <span
                                                  title={`${rawRef.filePath}${lineSuffix()}`}
                                                  class="text-fg-subtle"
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
                                                  title={`Open ${rawRef.filePath}${lineSuffix()} in Changes`}
                                                  class="text-info hover:underline underline-offset-2 cursor-pointer"
                                                >
                                                  {split().displayPath}
                                                  {lineSuffix()}
                                                </button>
                                              )}
                                            </Show>
                                          </>
                                        );
                                      }}
                                    </For>
                                  </div>
                                </Show>

                                <QueuedNotesList notes={sNotes()} />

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
                                          aria-pressed={
                                            stepDraftKind() === 'suggestion'
                                          }
                                          onClick={() => {
                                            const cur = composer();
                                            if (cur?.scope === 'step') {
                                              setComposer({
                                                ...cur,
                                                kind: 'suggestion',
                                              });
                                            }
                                          }}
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
                                          aria-pressed={
                                            stepDraftKind() === 'question'
                                          }
                                          onClick={() => {
                                            const cur = composer();
                                            if (cur?.scope === 'step') {
                                              setComposer({
                                                ...cur,
                                                kind: 'question',
                                              });
                                            }
                                          }}
                                          class={`rounded px-2 py-0.5 text-[10px] font-medium transition cursor-pointer ${
                                            stepDraftKind() === 'question'
                                              ? 'bg-note-bg text-note'
                                              : 'text-fg-subtle hover:text-fg-muted'
                                          }`}
                                        >
                                          Question
                                        </button>
                                      </div>
                                      <span class="font-mono-code text-[10px] text-fg-subtle">
                                        Ctrl+Enter to queue
                                      </span>
                                    </div>

                                    <textarea
                                      rows={2}
                                      autofocus
                                      value={composer()?.text ?? ''}
                                      onInput={(e) => {
                                        const cur = composer();
                                        if (cur?.scope === 'step') {
                                          setComposer({
                                            ...cur,
                                            text: e.currentTarget.value,
                                          });
                                        }
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Escape') {
                                          setComposer(null);
                                        } else if (
                                          e.key === 'Enter' &&
                                          (e.metaKey || e.ctrlKey)
                                        ) {
                                          e.preventDefault();
                                          submitInlineComposer();
                                        }
                                      }}
                                      placeholder={
                                        stepDraftKind() === 'question'
                                          ? 'Ask Claude a question about this step…'
                                          : 'Suggest a change to this step…'
                                      }
                                      class="w-full resize-none rounded border border-border bg-canvas px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                                    />

                                    <div class="flex items-center justify-end gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => setComposer(null)}
                                        class="rounded px-2 py-1 text-[11px] text-fg-muted hover:text-fg cursor-pointer"
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        type="button"
                                        disabled={
                                          !(composer()?.text ?? '').trim()
                                        }
                                        onClick={submitInlineComposer}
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
                </div>

                {/* Overall Queued Notes */}
                <Show when={globalNotes().length > 0}>
                  <div class="border-t border-border bg-surface/60 px-4 py-2.5">
                    <div class="text-[10px] font-semibold uppercase tracking-wider text-fg-subtle">
                      Overall follow-up notes ({globalNotes().length})
                    </div>
                    <QueuedNotesList notes={globalNotes()} />
                  </div>
                </Show>
              </div>

              {/* Slim Bottom Action Dock with Gate Confirmation */}
              <div class="relative shrink-0 border-t border-border bg-surface px-3 py-2 space-y-2">
                <div class="flex items-center gap-1.5 rounded border border-border bg-canvas px-2 py-1 focus-within:border-border-strong">
                  <button
                    type="button"
                    onClick={() =>
                      setGlobalKind((k) =>
                        k === 'suggestion' ? 'question' : 'suggestion',
                      )
                    }
                    title="Click or press Tab to switch between Note and Ask"
                    class={`shrink-0 font-mono-code text-[10.5px] font-medium transition cursor-pointer ${
                      globalKind() === 'question' ? 'text-note' : 'text-info'
                    }`}
                  >
                    {globalKind() === 'question' ? 'Ask' : 'Note'}
                  </button>

                  <input
                    type="text"
                    value={globalBody()}
                    onInput={(e) => setGlobalBody(e.currentTarget.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Tab' && !e.shiftKey) {
                        e.preventDefault();
                        setGlobalKind((k) =>
                          k === 'suggestion' ? 'question' : 'suggestion',
                        );
                      } else if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault();
                        submitGlobalNote();
                      }
                    }}
                    placeholder={
                      globalKind() === 'question'
                        ? 'Ask the agent… (Enter to queue, Tab for Note)'
                        : 'Note for the agent… (Enter to queue, Tab for Ask)'
                    }
                    class="min-w-0 flex-1 bg-transparent px-1 py-0.5 text-xs text-fg placeholder:text-fg-subtle focus:outline-none"
                  />

                  <Show when={globalBody().trim().length > 0}>
                    <button
                      type="button"
                      onClick={submitGlobalNote}
                      class="rounded border border-border bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-fg hover:border-border-strong transition cursor-pointer"
                    >
                      Queue
                    </button>
                  </Show>
                </div>

                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-2 text-[11px]">
                    <Show
                      when={activePlanNotes().length > 0}
                      fallback={
                        <Show
                          when={openGates().length > 0}
                          fallback={
                            <span class="inline-flex items-center gap-1 text-ok">
                              <IconCheck class="w-3 h-3" />
                              <span>Ready to execute</span>
                            </span>
                          }
                        >
                          <button
                            type="button"
                            onClick={() => scrollToSection('plan-gates')}
                            class="inline-flex items-center gap-1 text-fg-subtle hover:text-fg transition cursor-pointer tabular-nums"
                          >
                            <span>{openGates()[0]}</span>
                          </button>
                        </Show>
                      }
                    >
                      <span class="font-medium text-fg tabular-nums">
                        {activePlanNotes().length} note
                        {activePlanNotes().length === 1 ? '' : 's'} queued
                      </span>
                      <button
                        type="button"
                        onClick={clearActivePlanNotes}
                        class="text-fg-muted hover:text-fg underline underline-offset-2 cursor-pointer"
                      >
                        Clear
                      </button>
                    </Show>
                  </div>

                  <div class="relative flex items-center gap-1.5">
                    <Show when={activePlanNotes().length > 0}>
                      <button
                        type="button"
                        disabled={isActivePlanPending()}
                        onClick={() => void sendPlanNotesToAgent()}
                        class="inline-flex items-center gap-1.5 rounded bg-primary-bg px-2.5 py-1 text-[11px] font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-40 transition cursor-pointer"
                      >
                        <IconSend class="w-3 h-3" />
                        <span>
                          Send {activePlanNotes().length} Note
                          {activePlanNotes().length === 1 ? '' : 's'}
                        </span>
                      </button>
                    </Show>

                    <button
                      type="button"
                      disabled={
                        isActivePlanPending() ||
                        plan().status === 'executing' ||
                        plan().status === 'completed'
                      }
                      onClick={() => {
                        if (!isDraft() || canDirectlyApprove()) {
                          approveActivePlan();
                        } else {
                          setApproveConfirmOpen((v) => !v);
                        }
                      }}
                      title={
                        openGates().length > 0
                          ? `Open gates: ${openGates().join(', ')}`
                          : 'Approve plan and start execution in terminal'
                      }
                      class={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-[11px] font-medium disabled:opacity-40 transition cursor-pointer ${
                        plan().status === 'executing' ||
                        plan().status === 'completed'
                          ? 'border border-border bg-surface-2 text-fg-muted'
                          : isDraft() &&
                              canDirectlyApprove() &&
                              activePlanNotes().length === 0
                            ? 'bg-primary-bg text-primary-fg hover:bg-primary-hover font-semibold'
                            : 'border border-border bg-canvas text-fg-muted hover:border-border-strong hover:text-fg'
                      }`}
                    >
                      <IconCheck class="w-3 h-3" />
                      <span>
                        {plan().status === 'executing'
                          ? 'Executing'
                          : plan().status === 'completed'
                            ? 'Done'
                            : 'Approve plan'}
                      </span>
                    </button>

                    {/* Gate Confirmation Popover */}
                    <Show when={approveConfirmOpen() && openGates().length > 0}>
                      <div class="absolute right-0 bottom-full mb-2 z-30 w-72 rounded-md border border-border-strong bg-surface p-3 shadow-2xl space-y-2.5">
                        <div class="text-xs font-semibold text-fg">
                          Open items remain
                        </div>
                        <ul class="space-y-1 text-[11px] text-fg-muted">
                          <For each={openGates()}>
                            {(gate) => (
                              <li class="flex items-center gap-1.5">
                                <span class="h-1.5 w-1.5 rounded-full bg-warn shrink-0" />
                                <span>{gate}</span>
                              </li>
                            )}
                          </For>
                        </ul>
                        <div class="flex items-center justify-end gap-1.5 pt-1 border-t border-border">
                          <button
                            type="button"
                            onClick={() => setApproveConfirmOpen(false)}
                            class="rounded px-2 py-1 text-[11px] text-fg-muted hover:text-fg cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setApproveConfirmOpen(false);
                              approveActivePlan();
                            }}
                            class="rounded border border-warn-border bg-warn-bg px-2.5 py-1 text-[11px] font-medium text-warn hover:brightness-110 transition cursor-pointer"
                          >
                            Approve with open items
                          </button>
                        </div>
                      </div>
                    </Show>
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
