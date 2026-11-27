import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';
import { isTypingContext } from '../lib/format';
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
  isPlanStepReviewed,
  jumpToDiffLocation,
  removePlanNote,
  reviewOpen,
  reviewTab,
  sendPlanNotesToAgent,
  setAllPlanStepsReviewed,
  togglePlanStepReviewed,
} from '../store/harborStore';
import type {
  AgentPlan,
  PlanNote,
  PlanNoteKind,
  PlanStatus,
  PlanStep,
} from '../types';
import {
  IconAlertCircle,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconMessage,
  IconRepo,
  IconSend,
  IconX,
} from './Icons';

const STATUS_BADGE: Record<
  PlanStatus,
  { label: string; cls: string; dot: string }
> = {
  draft: {
    label: 'Draft · Review',
    cls: 'border-warn-border bg-warn-bg text-warn',
    dot: 'bg-warn',
  },
  approved: {
    label: 'Approved',
    cls: 'border-ok-border bg-ok-bg text-ok',
    dot: 'bg-ok',
  },
  executing: {
    label: 'Executing',
    cls: 'border-info-border bg-info-bg text-info',
    dot: 'bg-info animate-pulse',
  },
  completed: {
    label: 'Completed',
    cls: 'border-border bg-surface-2 text-fg-muted',
    dot: 'bg-fg-subtle',
  },
};

interface TextSegment {
  text: string;
  code: boolean;
}

const PLAN_TOKEN_RE =
  /`[^`\n]+`|\b(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS)\s+\/[A-Za-z0-9_./:{}-]+|\b[A-Za-z_][A-Za-z0-9_]*=(?:\{[^}\s]+\}|'[^']*')|\b[A-Za-z_][A-Za-z0-9_]*\([^()\n]{1,40}\)|\b[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_.*]*(?:\/[A-Za-z0-9_.*]+)*|\b(?:[A-Za-z0-9_.-]+\/)+[A-Za-z0-9_.-]+\.[A-Za-z0-9]{1,8}\b|\b(?:[1-5]xx|401\/403)\b/g;

function tokenizePlanText(text: string): TextSegment[] {
  if (!text) return [];
  const out: TextSegment[] = [];
  let lastIdx = 0;
  PLAN_TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = PLAN_TOKEN_RE.exec(text)) !== null) {
    if (match.index > lastIdx) {
      out.push({ text: text.slice(lastIdx, match.index), code: false });
    }
    const raw = match[0];
    const clean =
      raw.startsWith('`') && raw.endsWith('`') && raw.length >= 2
        ? raw.slice(1, -1)
        : raw;
    out.push({ text: clean, code: true });
    lastIdx = match.index + raw.length;
  }

  if (lastIdx < text.length) {
    out.push({ text: text.slice(lastIdx), code: false });
  }
  return out;
}

function RichPlanText(props: { text: string }) {
  const segments = createMemo(() => tokenizePlanText(props.text));
  return (
    <For each={segments()}>
      {(seg) => (
        <Show when={seg.code} fallback={<>{seg.text}</>}>
          <code class="rounded bg-surface-2 border border-border/70 px-1 py-0.2 font-mono-code text-[11px] text-fg">
            {seg.text}
          </code>
        </Show>
      )}
    </For>
  );
}

interface SplitFileRef {
  repo: string;
  relPath: string;
  rawTargetName: string;
  rawFilePath: string;
  lineNumber?: number;
}

function splitFileRef(
  ref: { targetName: string; filePath: string; lineNumber?: number },
  targetNames: Set<string>,
): SplitFileRef {
  const cleanPath = ref.filePath.replace(/^\.\//, '');
  const explicitTarget = ref.targetName.trim();
  if (explicitTarget) {
    return {
      repo: explicitTarget,
      relPath: cleanPath,
      rawTargetName: explicitTarget,
      rawFilePath: ref.filePath,
      lineNumber: ref.lineNumber,
    };
  }
  const slashIdx = cleanPath.indexOf('/');
  if (slashIdx > 0) {
    const first = cleanPath.slice(0, slashIdx);
    const rest = cleanPath.slice(slashIdx + 1);
    if (rest && (targetNames.has(first) || first.includes('-'))) {
      return {
        repo: first,
        relPath: rest,
        rawTargetName: '',
        rawFilePath: ref.filePath,
        lineNumber: ref.lineNumber,
      };
    }
  }
  return {
    repo: '',
    relPath: cleanPath,
    rawTargetName: '',
    rawFilePath: ref.filePath,
    lineNumber: ref.lineNumber,
  };
}

interface RepoScope {
  repo: string;
  fileCount: number;
}

function computePlanScope(
  plan: AgentPlan,
  targetNames: Set<string>,
): { repos: RepoScope[]; totalFiles: number } {
  const repoFiles = new Map<string, Set<string>>();
  const allFiles = new Set<string>();

  for (const step of plan.steps) {
    for (const ref of step.files ?? []) {
      const split = splitFileRef(ref, targetNames);
      const uniqueKey = `${split.repo}:${split.relPath}`;
      allFiles.add(uniqueKey);
      if (split.repo) {
        let set = repoFiles.get(split.repo);
        if (!set) {
          set = new Set<string>();
          repoFiles.set(split.repo, set);
        }
        set.add(split.relPath);
      }
    }
  }

  const repos: RepoScope[] = Array.from(repoFiles.entries()).map(
    ([repo, files]) => ({ repo, fileCount: files.size }),
  );
  return { repos, totalFiles: allFiles.size };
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
    <div class="mt-2 flex items-center gap-1.5 rounded border border-border-strong bg-surface p-1.5">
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
  reviewed: boolean;
  onToggleReviewed?: () => void;
}) {
  if (props.isDraft) {
    return (
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          props.onToggleReviewed?.();
        }}
        title={
          props.reviewed
            ? 'Marked reviewed (click or press v to unmark)'
            : 'Mark step reviewed (click or press v)'
        }
        aria-pressed={props.reviewed}
        class={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border font-mono-code text-[10px] transition cursor-pointer ${
          props.reviewed
            ? 'border-ok-border bg-ok-bg text-ok'
            : 'border-border-strong bg-surface text-fg-muted hover:border-fg-subtle hover:text-fg'
        }`}
      >
        <Show when={props.reviewed} fallback={<>{props.index + 1}</>}>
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
                  onClick={() => removePlanNote(note.id)}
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
  const [risksOpen, setRisksOpen] = createSignal(true);
  const [composer, setComposer] = createSignal<ActiveComposer | null>(null);
  const [focusedStepIdx, setFocusedStepIdx] = createSignal(0);

  const [globalKind, setGlobalKind] = createSignal<PlanNoteKind>('suggestion');
  const [globalBody, setGlobalBody] = createSignal('');

  let scrollContainerRef: HTMLDivElement | undefined;
  const stepElementMap = new Map<string, HTMLDivElement>();

  const targetNameSet = createMemo(
    () => new Set((activeAgent()?.targets ?? []).map((t) => t.name)),
  );

  // Reset transient UI state when switching agents or plan versions
  createEffect(() => {
    const plan = activePlan();
    void plan?.id;
    void plan?.version;
    setFocusedStepIdx(0);
    setComposer(null);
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
          togglePlanStepReviewed(agentId, plan.id, plan.version, step.id);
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
            <div class="max-w-sm space-y-2.5">
              <p class="text-xs font-medium text-fg">
                No plan yet for{' '}
                <span class="font-mono-code">
                  {activeAgent()?.name ?? 'session'}
                </span>
              </p>
              <p class="text-[11px] leading-relaxed text-fg-subtle">
                Ask Claude to plan a task in the terminal (or use Plan Mode).
                Harbor will capture the summarized pointers here automatically.
              </p>
            </div>
          </div>
        }
      >
        {(plan) => {
          const badge = () => STATUS_BADGE[plan().status];
          const isDraft = () => plan().status === 'draft';
          const agentId = () => activeAgentId() ?? '';

          const answeredQuestionCount = () =>
            plan().questions.filter((_, idx) => notesForQuestion(idx).length > 0)
              .length;

          const unansweredQuestionCount = () =>
            plan().questions.length - answeredQuestionCount();

          const reviewedStepCount = () => {
            const id = agentId();
            if (!id) return 0;
            return plan().steps.filter((s) =>
              isPlanStepReviewed(id, plan().id, plan().version, s.id),
            ).length;
          };

          const allStepsReviewed = () =>
            plan().steps.length > 0 &&
            reviewedStepCount() === plan().steps.length;

          const doneCount = () =>
            plan().steps.filter((s) => s.status === 'done').length;

          const scope = createMemo(() =>
            computePlanScope(plan(), targetNameSet()),
          );

          return (
            <>
              {/* Scrollable Plan Document */}
              <div
                ref={scrollContainerRef}
                class="flex-1 min-h-0 overflow-y-auto select-text"
              >
                {/* Header */}
                <div class="border-b border-border px-4 pt-3.5 pb-3">
                  <div class="flex items-start justify-between gap-3">
                    <h2 class="text-[14px] font-semibold tracking-tight text-fg leading-snug">
                      {plan().title}
                    </h2>
                    <div class="flex shrink-0 items-center gap-1.5 pt-0.5">
                      <span class="rounded border border-border bg-surface px-1.5 py-0.5 font-mono-code text-[10px] text-fg-muted">
                        v{plan().version}
                      </span>
                      <span
                        class={`inline-flex items-center gap-1.5 rounded border px-1.5 py-0.5 text-[10px] font-medium ${badge().cls}`}
                      >
                        <span class={`h-1.5 w-1.5 rounded-full ${badge().dot}`} />
                        <span>{badge().label}</span>
                      </span>
                      <span class="text-[10px] text-fg-subtle tabular-nums">
                        {isActivePlanPending()
                          ? 'updating...'
                          : plan().updatedAt}
                      </span>
                    </div>
                  </div>
                  <p class="mt-1.5 text-[12px] leading-[1.55] text-fg-muted">
                    <RichPlanText text={plan().summary} />
                  </p>
                </div>

                {/* Attention & Blast-Radius Bar */}
                <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface/70 px-4 py-2">
                  <div class="flex flex-wrap items-center gap-1.5">
                    <Show when={plan().questions.length > 0}>
                      <button
                        type="button"
                        onClick={() => scrollToSection('plan-questions')}
                        class={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                          unansweredQuestionCount() > 0
                            ? 'border-warn-border bg-warn-bg text-warn hover:brightness-110'
                            : 'border-ok-border bg-ok-bg text-ok hover:brightness-110'
                        }`}
                      >
                        <Show
                          when={unansweredQuestionCount() === 0}
                          fallback={
                            <span class="h-1.5 w-1.5 rounded-full bg-warn" />
                          }
                        >
                          <IconCheck class="w-3 h-3" />
                        </Show>
                        <span class="tabular-nums">
                          {unansweredQuestionCount() > 0
                            ? `${unansweredQuestionCount()} unanswered`
                            : `${plan().questions.length}/${plan().questions.length} answered`}
                        </span>
                      </button>
                    </Show>

                    <button
                      type="button"
                      onClick={() => scrollToSection('plan-steps')}
                      class={`inline-flex items-center gap-1.5 rounded border px-2 py-0.5 text-[11px] font-medium transition cursor-pointer ${
                        (isDraft() && allStepsReviewed()) ||
                        (!isDraft() &&
                          plan().steps.length > 0 &&
                          doneCount() === plan().steps.length)
                          ? 'border-ok-border bg-ok-bg text-ok hover:brightness-110'
                          : 'border-border bg-canvas text-fg-muted hover:border-border-strong hover:text-fg'
                      }`}
                    >
                      <Show
                        when={
                          (isDraft() && allStepsReviewed()) ||
                          (!isDraft() &&
                            plan().steps.length > 0 &&
                            doneCount() === plan().steps.length)
                        }
                      >
                        <IconCheck class="w-3 h-3" />
                      </Show>
                      <span class="tabular-nums">
                        {isDraft()
                          ? `${reviewedStepCount()}/${plan().steps.length} reviewed`
                          : `${doneCount()}/${plan().steps.length} done`}
                      </span>
                    </button>

                    <Show when={plan().risks.length > 0}>
                      <button
                        type="button"
                        onClick={() => {
                          setRisksOpen(true);
                          scrollToSection('plan-risks');
                        }}
                        class="inline-flex items-center gap-1.5 rounded border border-danger-border bg-danger-bg px-2 py-0.5 text-[11px] font-medium text-danger hover:brightness-110 transition cursor-pointer"
                      >
                        <span class="h-1.5 w-1.5 rounded-full bg-danger" />
                        <span class="tabular-nums">
                          {plan().risks.length} risk
                          {plan().risks.length === 1 ? '' : 's'}
                        </span>
                      </button>
                    </Show>
                  </div>

                  <Show when={scope().totalFiles > 0}>
                    <div class="flex flex-wrap items-center gap-1.5 text-[10.5px] text-fg-subtle">
                      <IconRepo class="w-3 h-3 shrink-0" />
                      <Show
                        when={scope().repos.length > 0}
                        fallback={
                          <span class="font-mono-code tabular-nums">
                            {scope().totalFiles} file
                            {scope().totalFiles === 1 ? '' : 's'}
                          </span>
                        }
                      >
                        <For each={scope().repos}>
                          {(item) => (
                            <span
                              title={item.repo}
                              class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-1.5 py-0.2 font-mono-code text-[10px] text-fg-muted"
                            >
                              <span class="truncate max-w-[160px]">
                                {item.repo}
                              </span>
                              <span class="text-fg-subtle tabular-nums">
                                · {item.fileCount}
                              </span>
                            </span>
                          )}
                        </For>
                      </Show>
                    </div>
                  </Show>
                </div>

                {/* Section 1: Decisions Required (Open Questions) */}
                <Show when={plan().questions.length > 0}>
                  <div
                    id="plan-questions"
                    class={`border-b border-border border-l-2 ${
                      unansweredQuestionCount() > 0
                        ? 'border-l-warn'
                        : 'border-l-ok'
                    }`}
                  >
                    <div
                      class={`flex items-center justify-between gap-2 px-4 py-2 border-b border-border/60 ${
                        unansweredQuestionCount() > 0
                          ? 'bg-warn-bg/60'
                          : 'bg-ok-bg/40'
                      }`}
                    >
                      <div
                        class={`flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider ${
                          unansweredQuestionCount() > 0 ? 'text-warn' : 'text-ok'
                        }`}
                      >
                        <Show
                          when={unansweredQuestionCount() === 0}
                          fallback={<IconAlertCircle class="w-3.5 h-3.5 shrink-0" />}
                        >
                          <IconCheck class="w-3.5 h-3.5 shrink-0" />
                        </Show>
                        <span>Decisions required</span>
                      </div>
                      <span
                        class={`font-mono-code text-[10px] tabular-nums ${
                          unansweredQuestionCount() > 0
                            ? 'text-warn'
                            : 'text-ok'
                        }`}
                      >
                        {answeredQuestionCount()}/{plan().questions.length}{' '}
                        answered
                      </span>
                    </div>

                    <div class="divide-y divide-border/70">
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
                            <div class="px-4 py-2.5 bg-canvas/50">
                              <div class="flex items-start justify-between gap-3">
                                <div class="flex items-start gap-2.5 min-w-0">
                                  <span
                                    class={`mt-0.5 shrink-0 rounded border px-1.5 py-0.2 font-mono-code text-[10px] font-semibold ${
                                      isAnswered()
                                        ? 'border-ok-border bg-ok-bg text-ok'
                                        : 'border-warn-border bg-warn-bg text-warn'
                                    }`}
                                  >
                                    Q{idx() + 1}
                                  </span>
                                  <p class="text-[12px] leading-[1.55] text-fg">
                                    <RichPlanText text={question} />
                                  </p>
                                </div>

                                <button
                                  type="button"
                                  onClick={() =>
                                    setComposer({
                                      scope: 'question',
                                      index: idx(),
                                      text: '',
                                    })
                                  }
                                  class={`shrink-0 rounded border px-2 py-0.5 text-[10.5px] font-medium transition cursor-pointer ${
                                    isAnswered()
                                      ? 'border-border bg-surface text-fg-muted hover:border-border-strong hover:text-fg'
                                      : 'border-warn-border bg-warn-bg text-warn hover:brightness-110'
                                  }`}
                                >
                                  {isAnswered() ? '+ Add' : 'Answer'}
                                </button>
                              </div>

                              <div class="pl-8">
                                <QueuedNotesList
                                  notes={qNotes()}
                                  badgeLabel="answer"
                                />

                                <Show when={isComposingHere()}>
                                  <InlineTextComposer
                                    value={composer()?.text ?? ''}
                                    placeholder={`Answer Q${idx() + 1}... (Enter to queue)`}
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
                    </div>
                  </div>
                </Show>

                {/* Section 2: Execution Steps */}
                <div id="plan-steps">
                  <div class="flex items-center justify-between gap-2 border-b border-border bg-surface/40 px-4 py-2">
                    <div class="flex items-center gap-2.5">
                      <span class="text-[10.5px] font-semibold uppercase tracking-wider text-fg-subtle">
                        Execution steps
                      </span>
                      <span class="hidden sm:inline font-mono-code text-[10px] text-fg-subtle">
                        j/k · v reviewed · n note
                      </span>
                    </div>

                    <Show when={isDraft() && plan().steps.length > 0}>
                      <div class="flex items-center gap-2">
                        <span class="font-mono-code text-[10.5px] text-fg-muted tabular-nums">
                          {reviewedStepCount()}/{plan().steps.length} reviewed
                        </span>
                        <button
                          type="button"
                          onClick={() =>
                            setAllPlanStepsReviewed(
                              agentId(),
                              plan().id,
                              plan().version,
                              plan().steps.map((s) => s.id),
                              !allStepsReviewed(),
                            )
                          }
                          class="rounded border border-border bg-surface px-2 py-0.5 text-[10.5px] font-medium text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                        >
                          {allStepsReviewed() ? 'Reset' : 'Mark all reviewed'}
                        </button>
                      </div>
                    </Show>
                  </div>

                  <div class="divide-y divide-border">
                    <For each={plan().steps}>
                      {(step, idx) => {
                        const sNotes = () => notesForStep(step.id);
                        const reviewed = () =>
                          Boolean(agentId()) &&
                          isPlanStepReviewed(
                            agentId(),
                            plan().id,
                            plan().version,
                            step.id,
                          );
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
                            class={`border-l-2 px-4 py-3 transition ${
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
                                  reviewed={reviewed()}
                                  onToggleReviewed={() =>
                                    togglePlanStepReviewed(
                                      agentId(),
                                      plan().id,
                                      plan().version,
                                      step.id,
                                    )
                                  }
                                />
                              </div>

                              <div class="min-w-0 flex-1 space-y-1.5">
                                <div class="flex items-start justify-between gap-2">
                                  <span
                                    class={`text-[12.5px] font-semibold leading-snug ${
                                      step.status === 'skipped'
                                        ? 'text-fg-subtle line-through'
                                        : isDraft() && reviewed()
                                          ? 'text-fg-muted'
                                          : 'text-fg'
                                    }`}
                                  >
                                    {step.title}
                                  </span>

                                  <div class="flex shrink-0 items-center gap-1">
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
                                      class="inline-flex items-center gap-1 rounded border border-border/80 bg-surface px-1.5 py-0.5 text-[10.5px] font-medium text-fg-subtle hover:border-border-strong hover:text-fg transition cursor-pointer"
                                      title="Add suggestion or question on this step (n)"
                                    >
                                      <IconMessage class="w-3 h-3" />
                                      <span>Note</span>
                                    </button>

                                    <Show when={isDraft()}>
                                      <button
                                        type="button"
                                        aria-pressed={reviewed()}
                                        onClick={(e) => {
                                          e.stopPropagation();
                                          setFocusedStepIdx(idx());
                                          togglePlanStepReviewed(
                                            agentId(),
                                            plan().id,
                                            plan().version,
                                            step.id,
                                          );
                                        }}
                                        title="Toggle step reviewed (v)"
                                        class={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10.5px] font-medium transition cursor-pointer ${
                                          reviewed()
                                            ? 'border-ok-border bg-ok-bg text-ok'
                                            : 'border-border bg-surface text-fg-subtle hover:border-border-strong hover:text-fg-muted'
                                        }`}
                                      >
                                        <Show when={reviewed()}>
                                          <IconCheck class="w-3 h-3" />
                                        </Show>
                                        <span>
                                          {reviewed() ? 'Reviewed' : 'Review'}
                                        </span>
                                      </button>
                                    </Show>
                                  </div>
                                </div>

                                <p class="text-[12px] leading-[1.55] text-fg-muted">
                                  <RichPlanText text={step.detail} />
                                </p>

                                {/* Split File Target Chips */}
                                <Show when={step.files && step.files.length > 0}>
                                  <div class="flex flex-wrap gap-1.5 pt-0.5">
                                    <For each={step.files}>
                                      {(rawRef) => {
                                        const split = createMemo(() =>
                                          splitFileRef(rawRef, targetNameSet()),
                                        );
                                        const match = createMemo(() =>
                                          findMatchingDiff(split()),
                                        );

                                        return (
                                          <Show
                                            when={match()}
                                            fallback={
                                              <span class="inline-flex items-center overflow-hidden rounded border border-border bg-surface font-mono-code text-[10.5px]">
                                                <Show when={split().repo}>
                                                  <span class="border-r border-border bg-surface-2 px-1.5 py-0.5 text-fg-subtle">
                                                    {split().repo}
                                                  </span>
                                                </Show>
                                                <span class="px-1.5 py-0.5 text-fg-muted">
                                                  {split().relPath}
                                                  <Show
                                                    when={
                                                      split().lineNumber !==
                                                      undefined
                                                    }
                                                  >
                                                    <span class="text-fg-subtle">
                                                      :{split().lineNumber}
                                                    </span>
                                                  </Show>
                                                </span>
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
                                                title="Open file in Changes"
                                                class="inline-flex items-center overflow-hidden rounded border border-info-border bg-info-bg font-mono-code text-[10.5px] hover:brightness-110 transition cursor-pointer"
                                              >
                                                <Show when={split().repo}>
                                                  <span class="border-r border-info-border/60 bg-info-bg px-1.5 py-0.5 text-info/80">
                                                    {split().repo}
                                                  </span>
                                                </Show>
                                                <span class="px-1.5 py-0.5 text-info">
                                                  {split().relPath}
                                                  <Show
                                                    when={
                                                      split().lineNumber !==
                                                      undefined
                                                    }
                                                  >
                                                    <span>
                                                      :{split().lineNumber}
                                                    </span>
                                                  </Show>
                                                </span>
                                              </button>
                                            )}
                                          </Show>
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
                                          ? 'Ask Claude a question about this step...'
                                          : 'Suggest a change to this step...'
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

                {/* Section 3: Risks & Edge Cases (Open by Default) */}
                <Show when={plan().risks.length > 0}>
                  <div
                    id="plan-risks"
                    class="border-t border-border border-l-2 border-l-danger/60"
                  >
                    <button
                      type="button"
                      aria-expanded={risksOpen()}
                      onClick={() => setRisksOpen((v) => !v)}
                      class="flex w-full items-center justify-between gap-2 bg-surface/50 px-4 py-2 text-left hover:bg-surface transition cursor-pointer"
                    >
                      <span class="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-fg-muted">
                        <Show
                          when={risksOpen()}
                          fallback={<IconChevronRight class="w-3.5 h-3.5" />}
                        >
                          <IconChevronDown class="w-3.5 h-3.5" />
                        </Show>
                        <span>
                          Risks &amp; edge cases ({plan().risks.length})
                        </span>
                      </span>
                      <span class="text-[10px] text-fg-subtle">
                        {risksOpen() ? 'Hide' : 'Show'}
                      </span>
                    </button>

                    <Show when={risksOpen()}>
                      <div class="divide-y divide-border/70 border-t border-border/60">
                        <For each={plan().risks}>
                          {(risk, idx) => {
                            const parsed = createMemo(() =>
                              splitRiskLead(risk),
                            );
                            const rNotes = () => notesForRisk(idx());
                            const isComposingHere = () => {
                              const c = composer();
                              return c?.scope === 'risk' && c.index === idx();
                            };

                            return (
                              <div class="px-4 py-2.5">
                                <div class="flex items-start justify-between gap-3">
                                  <div class="flex items-start gap-2.5 min-w-0 text-[12px] leading-[1.55]">
                                    <span class="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-danger/80" />
                                    <div class="min-w-0">
                                      <Show when={parsed().lead}>
                                        <span class="font-semibold text-fg">
                                          {parsed().lead}:{' '}
                                        </span>
                                      </Show>
                                      <span class="text-fg-muted">
                                        <RichPlanText text={parsed().body} />
                                      </span>
                                    </div>
                                  </div>

                                  <button
                                    type="button"
                                    onClick={() =>
                                      setComposer({
                                        scope: 'risk',
                                        index: idx(),
                                        text: '',
                                      })
                                    }
                                    class="shrink-0 inline-flex items-center gap-1 rounded border border-border/80 bg-surface px-1.5 py-0.5 text-[10.5px] font-medium text-fg-subtle hover:border-border-strong hover:text-fg transition cursor-pointer"
                                    title="Add note or mitigation for this risk"
                                  >
                                    <IconMessage class="w-3 h-3" />
                                    <span>Note</span>
                                  </button>
                                </div>

                                <div class="pl-4">
                                  <QueuedNotesList
                                    notes={rNotes()}
                                    badgeLabel="risk"
                                  />

                                  <Show when={isComposingHere()}>
                                    <InlineTextComposer
                                      value={composer()?.text ?? ''}
                                      placeholder="Note or constraint for this risk... (Enter to queue)"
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

              {/* Unified Compact Bottom Action Dock */}
              <div class="shrink-0 border-t border-border bg-surface px-3 py-2.5 space-y-2">
                <div class="flex items-center gap-1.5 rounded border border-border bg-canvas px-1.5 py-1 focus-within:border-border-strong">
                  <div class="flex shrink-0 items-center rounded bg-surface p-0.5">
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
                      Note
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
                        ? 'Ask an overall question... (Enter to queue)'
                        : 'Add overall note or constraint... (Enter to queue)'
                    }
                    class="min-w-0 flex-1 bg-transparent px-1.5 py-0.5 text-xs text-fg placeholder:text-fg-subtle focus:outline-none"
                  />

                  <button
                    type="button"
                    disabled={!globalBody().trim()}
                    onClick={submitGlobalNote}
                    class="rounded border border-border bg-surface-2 px-2 py-0.5 text-[11px] font-medium text-fg hover:border-border-strong disabled:opacity-40 transition cursor-pointer"
                    title="Queue overall note"
                  >
                    Queue
                  </button>
                </div>

                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-2 text-[11px]">
                    <Show
                      when={activePlanNotes().length > 0}
                      fallback={
                        <Show
                          when={unansweredQuestionCount() > 0}
                          fallback={
                            <Show
                              when={
                                isDraft() &&
                                reviewedStepCount() < plan().steps.length
                              }
                              fallback={
                                <span class="inline-flex items-center gap-1 text-ok">
                                  <IconCheck class="w-3 h-3" />
                                  <span>Ready to execute</span>
                                </span>
                              }
                            >
                              <span class="text-fg-subtle tabular-nums">
                                {reviewedStepCount()}/{plan().steps.length}{' '}
                                steps reviewed
                              </span>
                            </Show>
                          }
                        >
                          <button
                            type="button"
                            onClick={() => scrollToSection('plan-questions')}
                            class="inline-flex items-center gap-1 text-warn hover:underline underline-offset-2 cursor-pointer"
                          >
                            <IconAlertCircle class="w-3 h-3" />
                            <span>
                              {unansweredQuestionCount()} question
                              {unansweredQuestionCount() === 1 ? '' : 's'}{' '}
                              unanswered
                            </span>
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

                  <div class="flex items-center gap-1.5">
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
                      onClick={approveActivePlan}
                      title={
                        unansweredQuestionCount() > 0
                          ? `${unansweredQuestionCount()} open question(s) still unanswered`
                          : 'Approve plan and start execution in terminal'
                      }
                      class={`inline-flex items-center gap-1 rounded border px-2.5 py-1 text-[11px] font-medium disabled:opacity-40 transition cursor-pointer ${
                        activePlanNotes().length > 0
                          ? 'border-border bg-surface-2 text-fg-muted hover:border-border-strong hover:text-fg'
                          : unansweredQuestionCount() > 0 && isDraft()
                            ? 'border-warn-border bg-warn-bg text-warn hover:brightness-110'
                            : 'border-ok-border bg-ok-bg text-ok hover:brightness-110'
                      }`}
                    >
                      <IconCheck class="w-3 h-3" />
                      <span>
                        {plan().status === 'executing'
                          ? 'Executing'
                          : plan().status === 'completed'
                            ? 'Done'
                            : unansweredQuestionCount() > 0 &&
                                isDraft() &&
                                activePlanNotes().length === 0
                              ? 'Approve anyway'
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
