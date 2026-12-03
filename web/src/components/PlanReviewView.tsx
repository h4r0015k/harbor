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
import { computePlanDiff } from '../lib/planDiff';
import { useDismissible } from '../lib/useDismissible';
import {
  acknowledgeAllPlanRisks,
  activeAgent,
  activeAgentId,
  activeDiffs,
  activePlan,
  activePlanHistory,
  activePlanNotes,
  activeSettledDecisions,
  addActivePlanStep,
  addPlanNote,
  approveActivePlan,
  clearActivePlanNotes,
  countOffPlanFiles,
  editActivePlanStep,
  getFileReviewState,
  isActivePlanPending,
  isPlanRiskAcknowledged,
  jumpToDiffLocation,
  moveActivePlanStep,
  removePlanNote,
  restorePlanVersion,
  reviewOpen,
  reviewTab,
  reviseRemainingPlan,
  sendPlanNotesToAgent,
  setQuestionDecisionNote,
  setReviewTab,
  toggleActivePlanStepSkipped,
  togglePlanRiskAcknowledged,
  togglePlanVerificationItem,
} from '../store/harborStore';
import type {
  AgentPlan,
  DiffFile,
  PlanNote,
  PlanNoteKind,
  PlanStatus,
  PlanStep,
} from '../types';
import {
  IconAlertCircle,
  IconArrowUp,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconMessage,
  IconPencil,
  IconPlus,
  IconRotate,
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

function normalizeQuestion(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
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

function StepMarker(props: { step: PlanStep; index: number }) {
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

interface StepEditDraft {
  stepId: string;
  title: string;
  detail: string;
}

export function PlanReviewView() {
  const [gatesShowOverride, setGatesShowOverride] = createSignal<
    boolean | null
  >(null);
  const [composer, setComposer] = createSignal<ActiveComposer | null>(null);
  const [editingStep, setEditingStep] = createSignal<StepEditDraft | null>(
    null,
  );
  const [focusedStepIdx, setFocusedStepIdx] = createSignal(0);
  const [approveConfirmOpen, setApproveConfirmOpen] = createSignal(false);
  const [viewingVersion, setViewingVersion] = createSignal<number | null>(null);
  const [versionMenuOpen, setVersionMenuOpen] = createSignal(false);
  const [showDiff, setShowDiff] = createSignal(true);
  const [removedOpen, setRemovedOpen] = createSignal(false);
  const [settledOpen, setSettledOpen] = createSignal(false);
  const [compactSteps, setCompactSteps] = createSignal(false);
  const [expandedStepIds, setExpandedStepIds] = createSignal<
    Record<string, boolean>
  >({});
  const [addingStep, setAddingStep] = createSignal<{
    title: string;
    detail: string;
    files: string;
  } | null>(null);
  const [reviseOpen, setReviseOpen] = createSignal(false);
  const [reviseText, setReviseText] = createSignal('');
  const [copiedVerifyId, setCopiedVerifyId] = createSignal<string | null>(null);

  const [globalKind, setGlobalKind] = createSignal<PlanNoteKind>('suggestion');
  const [globalBody, setGlobalBody] = createSignal('');

  let scrollContainerRef: HTMLDivElement | undefined;
  let verifyCopyTimer: number | undefined;
  const stepElementMap = new Map<string, HTMLDivElement>();

  onCleanup(() => window.clearTimeout(verifyCopyTimer));

  const targets = createMemo(() => activeAgent()?.targets ?? []);
  const targetNameSet = createMemo(
    () => new Set(targets().map((t) => t.name)),
  );

  useDismissible(
    () => versionMenuOpen(),
    () => '[data-plan-version-menu]',
    () => setVersionMenuOpen(false),
  );

  // Reset transient UI state when switching agents or receiving a new plan version
  createEffect(() => {
    const plan = activePlan();
    void plan?.id;
    void plan?.version;
    setFocusedStepIdx(0);
    setComposer(null);
    setEditingStep(null);
    setGatesShowOverride(null);
    setApproveConfirmOpen(false);
    setViewingVersion(null);
    setVersionMenuOpen(false);
    setShowDiff(true);
    setRemovedOpen(false);
    setExpandedStepIds({});
    setAddingStep(null);
    setReviseOpen(false);
    setReviseText('');
  });

  const latestPlan = activePlan;

  const allVersions = createMemo<AgentPlan[]>(() => {
    const cur = latestPlan();
    if (!cur) return [];
    const seen = new Set<number>([cur.version]);
    const older: AgentPlan[] = [];
    for (let i = activePlanHistory().length - 1; i >= 0; i--) {
      const p = activePlanHistory()[i];
      if (!seen.has(p.version)) {
        seen.add(p.version);
        older.push(p);
      }
    }
    return [cur, ...older];
  });

  const displayPlan = createMemo<AgentPlan | null>(() => {
    const cur = latestPlan();
    if (!cur) return null;
    const v = viewingVersion();
    if (v === null || v === cur.version) return cur;
    return activePlanHistory().find((p) => p.version === v) ?? cur;
  });

  const isViewingOlder = createMemo(() => {
    const cur = latestPlan();
    const shown = displayPlan();
    return Boolean(cur && shown && shown.version !== cur.version);
  });

  const previousPlan = createMemo<AgentPlan | null>(() => {
    const cur = latestPlan();
    if (!cur) return null;
    const hist = activePlanHistory();
    for (let i = hist.length - 1; i >= 0; i--) {
      if (hist[i].version < cur.version) return hist[i];
    }
    return null;
  });

  const planDiff = createMemo(() => {
    if (isViewingOlder()) return null;
    const cur = latestPlan();
    const prev = previousPlan();
    if (!cur || !prev) return null;
    return computePlanDiff(cur, prev);
  });

  const settledDecisionForQuestion = (question: string) => {
    const norm = normalizeQuestion(question);
    return activeSettledDecisions().find(
      (d) => normalizeQuestion(d.question) === norm,
    );
  };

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
      if (e.key === 'Escape') {
        if (approveConfirmOpen()) {
          setApproveConfirmOpen(false);
          return;
        }
        if (reviseOpen()) {
          setReviseOpen(false);
          return;
        }
        if (addingStep()) {
          setAddingStep(null);
          return;
        }
      }
      if (
        reviewOpen() &&
        reviewTab() === 'plan' &&
        e.altKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !isTypingContext(e.target) &&
        (e.key === 'ArrowUp' || e.key === 'ArrowDown')
      ) {
        const plan = displayPlan();
        if (
          !plan ||
          isViewingOlder() ||
          plan.status !== 'draft' ||
          isActivePlanPending()
        ) {
          return;
        }
        const curIdx = focusedStepIdx();
        const step = plan.steps[curIdx];
        if (!step) return;
        const dir = e.key === 'ArrowUp' ? 'up' : 'down';
        const nextIdx = dir === 'up' ? curIdx - 1 : curIdx + 1;
        if (nextIdx < 0 || nextIdx >= plan.steps.length) return;
        e.preventDefault();
        setFocusedStepIdx(nextIdx);
        void moveActivePlanStep(step.id, dir);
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
      const plan = displayPlan();
      const agentId = activeAgentId();
      if (!plan || !agentId) return;

      if (
        e.key === 'a' &&
        !isViewingOlder() &&
        plan.status === 'draft' &&
        !isActivePlanPending()
      ) {
        e.preventDefault();
        setEditingStep(null);
        setComposer(null);
        setAddingStep({ title: '', detail: '', files: '' });
        scrollToSection('plan-add-step');
        return;
      }

      if (plan.steps.length === 0) return;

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
      } else if (
        e.key === 'n' &&
        !isViewingOlder() &&
        plan.status === 'draft'
      ) {
        e.preventDefault();
        const step = plan.steps[focusedStepIdx()];
        if (step) {
          setEditingStep(null);
          setComposer({
            scope: 'step',
            stepId: step.id,
            stepTitle: step.title,
            kind: 'suggestion',
            text: '',
          });
          scrollStepIntoView(step.id);
        }
      } else if (
        e.key === 'e' &&
        !isViewingOlder() &&
        plan.status === 'draft' &&
        !isActivePlanPending()
      ) {
        e.preventDefault();
        const step = plan.steps[focusedStepIdx()];
        if (step) {
          setComposer(null);
          setEditingStep({
            stepId: step.id,
            title: step.title,
            detail: step.detail,
          });
          scrollStepIntoView(step.id);
        }
      } else if (
        e.key === 's' &&
        !isViewingOlder() &&
        plan.status === 'draft' &&
        !isActivePlanPending()
      ) {
        e.preventDefault();
        const step = plan.steps[focusedStepIdx()];
        if (step) {
          void toggleActivePlanStepSkipped(step.id);
        }
      }
    };

    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown));
  });

  const diffIndex = createMemo(() => {
    const byTargetPath = new Map<string, DiffFile>();
    const byPath = new Map<string, DiffFile>();
    for (const f of activeDiffs()) {
      byTargetPath.set(`${f.targetName}\0${f.path}`, f);
      if (!byPath.has(f.path)) {
        byPath.set(f.path, f);
      }
    }
    return { byTargetPath, byPath, list: activeDiffs() };
  });

  const findMatchingDiff = (split: SplitFileRef) => {
    const { byTargetPath, byPath, list } = diffIndex();
    const target = split.repo || split.rawTargetName;
    if (target) {
      return (
        byTargetPath.get(`${target}\0${split.relPath}`) ??
        byTargetPath.get(`${target}\0${split.rawFilePath}`) ??
        byPath.get(split.rawFilePath)
      );
    }
    return (
      byPath.get(split.relPath) ??
      list.find((f) => split.rawFilePath.endsWith(`/${f.path}`))
    );
  };

  const submitInlineComposer = () => {
    const current = composer();
    const agentId = activeAgentId();
    const plan = latestPlan();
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

  const submitEditStep = async () => {
    const draft = editingStep();
    if (!draft || !draft.title.trim()) return;
    setEditingStep(null);
    await editActivePlanStep(draft.stepId, draft.title, draft.detail);
  };

  const submitAddStep = async () => {
    const draft = addingStep();
    if (!draft || !draft.title.trim()) return;
    setAddingStep(null);
    await addActivePlanStep(draft.title, draft.detail, draft.files);
  };

  const submitReviseRemaining = async () => {
    const body = reviseText().trim();
    if (!body) return;
    setReviseOpen(false);
    setReviseText('');
    await reviseRemainingPlan(body);
  };

  const submitGlobalQueue = () => {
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

  const submitGlobalDirectOrBatch = () => {
    const body = globalBody().trim();
    if (activePlanNotes().length === 0) {
      if (!body) return;
      setGlobalBody('');
      void sendPlanNotesToAgent({ kind: globalKind(), body });
      return;
    }
    const extra = body ? { kind: globalKind(), body } : undefined;
    if (body) setGlobalBody('');
    void sendPlanNotesToAgent(extra);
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
        when={displayPlan()}
        fallback={
          <div class="flex flex-1 flex-col items-center justify-center px-6 text-center">
            <div class="max-w-sm space-y-1.5">
              <p class="text-xs font-medium text-fg">
                No plan yet for{' '}
                <span class="font-mono-code">
                  {activeAgent()?.name ?? 'session'}
                </span>
              </p>
              <p class="text-xs leading-relaxed text-fg-subtle">
                Ask Claude to plan a task in the terminal to review steps and
                decisions here.
              </p>
            </div>
          </div>
        }
      >
        {(plan) => {
          const isDraft = () => plan().status === 'draft';
          const canEditDraft = () =>
            !isViewingOlder() && isDraft() && !isActivePlanPending();
          const agentId = () => activeAgentId() ?? '';
          const diff = () => (showDiff() ? planDiff() : null);

          const answeredQuestionCount = () =>
            plan().questions.filter(
              (q, idx) =>
                notesForQuestion(idx).length > 0 ||
                Boolean(settledDecisionForQuestion(q)),
            ).length;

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

          const totalFiles = createMemo(() =>
            countPlanFiles(plan(), targets(), targetNameSet()),
          );

          const scopeCoverage = createMemo(() => {
            const seen = new Set<string>();
            let plannedTotal = 0;
            let touchedPlanned = 0;
            for (const st of plan().steps) {
              if (st.status === 'skipped' || !st.files) continue;
              for (const rawRef of st.files) {
                const split = splitFileRef(rawRef, targets(), targetNameSet());
                const key = `${split.repo || split.rawTargetName}:${split.relPath || split.rawFilePath}`;
                if (seen.has(key)) continue;
                seen.add(key);
                plannedTotal++;
                if (findMatchingDiff(split)) {
                  touchedPlanned++;
                }
              }
            }
            const id = agentId();
            const offPlanCount = id ? countOffPlanFiles(id) : 0;
            return { plannedTotal, touchedPlanned, offPlanCount };
          });

          const decisionOptionsFor = (question: string) => {
            const norm = normalizeQuestion(question);
            return plan().decisionOptions?.find(
              (d) => normalizeQuestion(d.question) === norm,
            );
          };

          const toggleStepExpanded = (stepId: string, expand: boolean) => {
            setExpandedStepIds((prev) => ({ ...prev, [stepId]: expand }));
          };

          const skippedStepCount = () =>
            plan().steps.filter((s) => s.status === 'skipped').length;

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
            return gates;
          });

          const canDirectlyApprove = () => openGates().length === 0;

          const diffSummaryParts = () => {
            const d = planDiff();
            if (!d || !d.hasChanges) return '';
            const parts: string[] = [];
            if (d.addedCount > 0) parts.push(`+${d.addedCount} added`);
            if (d.updatedCount > 0) parts.push(`${d.updatedCount} edited`);
            if (d.removedCount > 0) parts.push(`-${d.removedCount} removed`);
            if (parts.length === 0 && d.summaryChanged) parts.push('summary edited');
            if (parts.length === 0) parts.push('updated');
            return parts.join(' · ');
          };

          return (
            <>
              {/* Older Version Banner */}
              <Show when={isViewingOlder() && latestPlan()}>
                {(latest) => (
                  <div class="flex shrink-0 items-center justify-between gap-2 border-b border-warn-border bg-warn-bg/60 px-4 py-1.5 text-xs">
                    <span class="font-medium text-warn">
                      Viewing Plan v{plan().version} (read-only)
                    </span>
                    <div class="flex items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isActivePlanPending()}
                        onClick={() => {
                          setViewingVersion(null);
                          void restorePlanVersion(plan());
                        }}
                        class="inline-flex items-center gap-1 rounded border border-border-strong bg-canvas px-2 py-0.5 text-xs font-medium text-fg hover:bg-surface-2 disabled:opacity-40 cursor-pointer"
                      >
                        <IconRotate class="h-3 w-3" />
                        <span>Restore as draft</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setViewingVersion(null)}
                        class="rounded px-2 py-0.5 text-xs text-fg hover:bg-surface-2 cursor-pointer"
                      >
                        Back to v{latest().version}
                      </button>
                    </div>
                  </div>
                )}
              </Show>

              {/* Scrollable Plan Document */}
              <div
                ref={scrollContainerRef}
                class="flex-1 min-h-0 overflow-y-auto select-text"
              >
                {/* Header */}
                <div class="border-b border-border px-4 pt-3.5 pb-3">
                  <div class="flex items-start justify-between gap-2">
                    <h2 class="text-md font-semibold tracking-tight text-fg leading-snug min-w-0">
                      {plan().title}
                    </h2>

                    {/* Version & Diff Controls */}
                    <div class="flex items-center gap-1.5 shrink-0">
                      <Show when={!isViewingOlder() && planDiff()?.hasChanges}>
                        <button
                          type="button"
                          aria-pressed={showDiff()}
                          onClick={() => setShowDiff((v) => !v)}
                          title={`Changes since Plan v${planDiff()!.prevVersion} (click to toggle highlights)`}
                          class={`rounded border px-1.5 py-0.5 font-mono-code text-2xs transition cursor-pointer ${
                            showDiff()
                              ? 'border-warn-border bg-warn-bg text-warn'
                              : 'border-border bg-surface text-fg-subtle hover:text-fg'
                          }`}
                        >
                          {diffSummaryParts()}
                        </button>
                      </Show>

                      <Show when={allVersions().length > 1}>
                        <div class="relative" data-plan-version-menu>
                          <button
                            type="button"
                            aria-haspopup="menu"
                            aria-expanded={versionMenuOpen()}
                            onClick={() => setVersionMenuOpen((v) => !v)}
                            class="inline-flex items-center gap-1 rounded border border-border bg-surface px-1.5 py-0.5 font-mono-code text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                          >
                            <span>v{plan().version}</span>
                            <IconChevronDown class="h-3 w-3 text-fg-subtle" />
                          </button>
                          <Show when={versionMenuOpen()}>
                            <div
                              role="menu"
                              aria-label="Plan versions"
                              class="absolute right-0 top-full mt-1 z-30 w-52 rounded-md border border-border-strong bg-surface py-1 shadow-xl"
                            >
                              <div class="px-2.5 py-1 text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                                Plan History
                              </div>
                              <For each={allVersions()}>
                                {(ver) => {
                                  const isSelected = () =>
                                    plan().version === ver.version;
                                  const isLatest = () =>
                                    latestPlan()?.version === ver.version;
                                  return (
                                    <button
                                      type="button"
                                      role="menuitemradio"
                                      aria-checked={isSelected()}
                                      onClick={() => {
                                        setViewingVersion(
                                          isLatest() ? null : ver.version,
                                        );
                                        setVersionMenuOpen(false);
                                      }}
                                      class={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                                        isSelected()
                                          ? 'bg-surface-2 text-fg font-medium'
                                          : 'text-fg-muted hover:bg-surface-2 hover:text-fg'
                                      }`}
                                    >
                                      <span class="flex items-center gap-1.5 font-mono-code">
                                        <span>v{ver.version}</span>
                                        <Show when={isLatest()}>
                                          <span class="rounded bg-info-bg px-1 text-2xs text-info">
                                            latest
                                          </span>
                                        </Show>
                                      </span>
                                      <span class="text-2xs text-fg-subtle tabular-nums">
                                        {ver.steps.length} steps
                                      </span>
                                    </button>
                                  );
                                }}
                              </For>
                            </div>
                          </Show>
                        </div>
                      </Show>
                    </div>
                  </div>

                  <div class="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-fg-subtle tabular-nums">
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
                    <Show when={skippedStepCount() > 0}>
                      <span>·</span>
                      <span class="text-fg-subtle">
                        {skippedStepCount()} skipped
                      </span>
                    </Show>
                  </div>

                  <p class="mt-2 text-sm leading-[1.55] text-fg-muted">
                    <RichInlineText text={plan().summary} />
                  </p>
                  <Show when={diff()?.summaryChanged && diff()?.prevSummary}>
                    <p class="mt-1.5 rounded border border-border bg-surface/50 px-2 py-1 text-xs text-fg-subtle line-through">
                      Was (v{diff()!.prevVersion}): {diff()!.prevSummary}
                    </p>
                  </Show>
                </div>

                {/* Unified "Before you approve" block: Decisions + Settled + Risks */}
                <Show
                  when={
                    plan().questions.length > 0 ||
                    plan().risks.length > 0 ||
                    activeSettledDecisions().length > 0
                  }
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
                        class={`flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wider ${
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
                            : 'Decisions settled · risks acknowledged'}
                        </span>
                      </div>

                      <div class="flex items-center gap-2 text-2xs text-fg-subtle">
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
                            const settled = () =>
                              settledDecisionForQuestion(question);
                            const quickOptions = () =>
                              decisionOptionsFor(question);
                            const isAnswered = () =>
                              qNotes().length > 0 || Boolean(settled());
                            const isNewQ = () =>
                              Boolean(diff()?.addedQuestions.has(question));
                            const isComposingHere = () => {
                              const c = composer();
                              return (
                                c?.scope === 'question' && c.index === idx()
                              );
                            };

                            return (
                              <div
                                onClick={() => {
                                  if (!canEditDraft()) return;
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
                                class={`group px-4 py-2.5 bg-canvas/50 transition ${
                                  canEditDraft()
                                    ? 'hover:bg-surface/40 cursor-pointer'
                                    : ''
                                }`}
                              >
                                <div class="flex items-start justify-between gap-3">
                                  <div class="flex items-start gap-2.5 min-w-0">
                                    <span
                                      class={`mt-0.5 shrink-0 font-mono-code text-xs font-medium tabular-nums ${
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
                                    <div class="min-w-0 space-y-1">
                                      <p class="text-sm leading-[1.55] text-fg">
                                        <RichInlineText text={question} />
                                        <Show when={isNewQ()}>
                                          <span class="ml-1.5 rounded bg-ok-bg px-1 py-0.2 font-mono-code text-2xs text-ok">
                                            new
                                          </span>
                                        </Show>
                                      </p>
                                      <Show when={qNotes().length === 0 ? settled() : undefined}>
                                        {(dec) => (
                                          <div class="text-xs text-ok">
                                            Decided (v{dec().version}):{' '}
                                            <span class="text-fg-muted">
                                              {dec().answer}
                                            </span>
                                          </div>
                                        )}
                                      </Show>
                                      <Show
                                        when={
                                          canEditDraft() &&
                                          quickOptions() &&
                                          quickOptions()!.options.length > 0
                                        }
                                      >
                                        <div
                                          onClick={(e) => e.stopPropagation()}
                                          class="flex flex-wrap items-center gap-1.5 pt-1"
                                        >
                                          <For each={quickOptions()!.options}>
                                            {(opt) => {
                                              const isSelected = () =>
                                                qNotes()[0]?.body.trim() ===
                                                opt.trim();
                                              const isRec = () =>
                                                Boolean(
                                                  quickOptions()!.recommended &&
                                                    quickOptions()!.recommended!.trim() ===
                                                      opt.trim(),
                                                );
                                              return (
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    setQuestionDecisionNote(
                                                      idx(),
                                                      question,
                                                      opt,
                                                    )
                                                  }
                                                  class={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs transition cursor-pointer ${
                                                    isSelected()
                                                      ? 'border-ok-border bg-ok-bg text-ok font-medium'
                                                      : 'border-border bg-surface text-fg-muted hover:border-border-strong hover:text-fg'
                                                  }`}
                                                >
                                                  <Show when={isSelected()}>
                                                    <IconCheck class="h-3 w-3 shrink-0" />
                                                  </Show>
                                                  <span>{opt}</span>
                                                  <Show when={isRec()}>
                                                    <span class="rounded bg-surface-2 px-1 py-0.2 font-mono-code text-2xs text-accent">
                                                      rec
                                                    </span>
                                                  </Show>
                                                </button>
                                              );
                                            }}
                                          </For>
                                          <button
                                            type="button"
                                            onClick={() =>
                                              setComposer(
                                                isComposingHere()
                                                  ? null
                                                  : {
                                                      scope: 'question',
                                                      index: idx(),
                                                      text: '',
                                                    },
                                              )
                                            }
                                            class="rounded border border-dashed border-border px-2 py-0.5 text-xs text-fg-subtle hover:border-border-strong hover:text-fg transition cursor-pointer"
                                          >
                                            Custom…
                                          </button>
                                        </div>
                                      </Show>
                                    </div>
                                  </div>

                                  <Show when={canEditDraft()}>
                                    <span class="shrink-0 text-xs text-fg-subtle opacity-0 group-hover:opacity-100 transition-opacity">
                                      {isAnswered() ? '+ Add' : 'Answer'}
                                    </span>
                                  </Show>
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

                        {/* Settled Decisions history (persists after Claude removes resolved questions in v2+) */}
                        <Show when={activeSettledDecisions().length > 0}>
                          <div class="bg-surface/20">
                            <button
                              type="button"
                              aria-expanded={settledOpen()}
                              onClick={() => setSettledOpen((v) => !v)}
                              class="flex w-full items-center justify-between gap-2 px-4 py-1.5 text-left text-2xs font-medium text-fg-subtle hover:text-fg transition cursor-pointer"
                            >
                              <span>
                                Settled decisions (
                                {activeSettledDecisions().length})
                              </span>
                              <Show
                                when={settledOpen()}
                                fallback={<IconChevronRight class="h-3 w-3" />}
                              >
                                <IconChevronDown class="h-3 w-3" />
                              </Show>
                            </button>
                            <Show when={settledOpen()}>
                              <div class="divide-y divide-border/50 border-t border-border/50 px-4 py-1.5 space-y-1.5">
                                <For each={activeSettledDecisions()}>
                                  {(dec) => (
                                    <div class="pt-1.5 first:pt-0 text-xs space-y-0.5">
                                      <div class="text-fg-subtle">
                                        v{dec.version} · {dec.question}
                                      </div>
                                      <div class="text-fg">→ {dec.answer}</div>
                                    </div>
                                  )}
                                </For>
                              </div>
                            </Show>
                          </div>
                        </Show>

                        {/* Risks sub-list (require explicit ack) */}
                        <Show when={plan().risks.length > 0}>
                          <div class="flex items-center justify-between bg-surface/25 px-4 py-1.5">
                            <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                              Risks to acknowledge ({ackedRiskCount()}/
                              {plan().risks.length})
                            </span>
                            <Show when={unackedRiskCount() > 0 && !isViewingOlder()}>
                              <button
                                type="button"
                                onClick={() => {
                                  if (agentId()) {
                                    acknowledgeAllPlanRisks(agentId(), plan());
                                  }
                                }}
                                class="text-2xs font-medium text-fg-muted hover:text-fg underline underline-offset-2 cursor-pointer"
                              >
                                Acknowledge all
                              </button>
                            </Show>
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
                            const isNewRisk = () =>
                              Boolean(diff()?.addedRisks.has(risk));
                            const isComposingHere = () => {
                              const c = composer();
                              return c?.scope === 'risk' && c.index === idx();
                            };

                            return (
                              <div class="group px-4 py-2.5 hover:bg-surface/35 transition">
                                <div class="flex items-start justify-between gap-3">
                                  <label class="flex items-start gap-2.5 min-w-0 text-sm leading-[1.55] cursor-pointer flex-1">
                                    <input
                                      type="checkbox"
                                      checked={acked()}
                                      disabled={isViewingOlder()}
                                      onChange={() => {
                                        if (agentId() && !isViewingOlder()) {
                                          togglePlanRiskAcknowledged(
                                            agentId(),
                                            plan().id,
                                            idx(),
                                            risk,
                                          );
                                        }
                                      }}
                                      aria-label={`Acknowledge risk: ${risk}`}
                                      class="mt-1 rounded border-border-strong bg-canvas accent-accent cursor-pointer shrink-0 disabled:opacity-50"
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
                                      <Show when={isNewRisk()}>
                                        <span class="ml-1.5 rounded bg-warn-bg px-1 py-0.2 font-mono-code text-2xs text-warn">
                                          new
                                        </span>
                                      </Show>
                                    </div>
                                  </label>

                                  <Show when={canEditDraft()}>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setComposer({
                                          scope: 'risk',
                                          index: idx(),
                                          text: '',
                                        })
                                      }
                                      class="shrink-0 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                                      title="Add mitigation or note for this risk"
                                    >
                                      <IconMessage class="w-3 h-3" />
                                      <span>Note</span>
                                    </button>
                                  </Show>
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

                {/* Off-Plan Scope Alert Strip */}
                <Show when={!isViewingOlder() && scopeCoverage().offPlanCount > 0}>
                  <div class="flex items-center justify-between gap-2 border-b border-border border-l-2 border-l-warn bg-warn-bg/35 px-4 py-1.5 text-xs">
                    <span class="text-warn font-medium">
                      {scopeCoverage().offPlanCount} file
                      {scopeCoverage().offPlanCount === 1 ? '' : 's'} edited outside this plan
                    </span>
                    <button
                      type="button"
                      onClick={() => setReviewTab('local')}
                      class="font-medium text-fg-muted hover:text-fg underline underline-offset-2 cursor-pointer"
                    >
                      View in Changes →
                    </button>
                  </div>
                </Show>

                {/* Section 2: Execution Steps */}
                <div id="plan-steps">
                  <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface/40 px-4 py-2">
                    <div class="flex items-center gap-2">
                      <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                        Execution steps ({plan().steps.length})
                      </span>
                      <Show
                        when={
                          scopeCoverage().plannedTotal > 0 &&
                          (scopeCoverage().touchedPlanned > 0 || !isDraft())
                        }
                      >
                        <span
                          title="Planned files appearing in live working diff"
                          class="rounded bg-surface-2 px-1.5 py-0.2 font-mono-code text-2xs text-fg-muted tabular-nums"
                        >
                          {scopeCoverage().touchedPlanned}/
                          {scopeCoverage().plannedTotal} touched
                        </span>
                      </Show>
                    </div>
                    <div class="flex items-center gap-1.5">
                      <Show when={canEditDraft()}>
                        <span class="hidden sm:inline font-mono-code text-2xs text-fg-subtle mr-1">
                          j/k · e edit · s skip · a add
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingStep(null);
                            setComposer(null);
                            setAddingStep({ title: '', detail: '', files: '' });
                          }}
                          title="Add a step to draft plan (a)"
                          class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-1.5 py-0.5 text-2xs font-medium text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                        >
                          <IconPlus class="h-3 w-3" />
                          <span>Add step</span>
                        </button>
                      </Show>
                      <button
                        type="button"
                        onClick={() => {
                          setCompactSteps((v) => !v);
                          setExpandedStepIds({});
                        }}
                        title="Toggle compact step view"
                        class={`rounded border px-1.5 py-0.5 text-2xs transition cursor-pointer ${
                          compactSteps()
                            ? 'border-border-strong bg-surface-2 text-fg font-medium'
                            : 'border-border bg-canvas text-fg-subtle hover:border-border-strong hover:text-fg'
                        }`}
                      >
                        {compactSteps() ? 'Expanded' : 'Compact'}
                      </button>
                    </div>
                  </div>

                  <div class="divide-y divide-border">
                    <For each={plan().steps}>
                      {(step, idx) => {
                        const sNotes = () => notesForStep(step.id);
                        const isSkipped = () => step.status === 'skipped';
                        const isFocused = () => focusedStepIdx() === idx();
                        const stepDiff = () => diff()?.stepById[step.id];
                        const isComposingHere = () => {
                          const c = composer();
                          return c?.scope === 'step' && c.stepId === step.id;
                        };
                        const isEditingHere = () =>
                          editingStep()?.stepId === step.id;
                        const stepDraftKind = () => {
                          const c = composer();
                          return c?.scope === 'step' ? c.kind : 'suggestion';
                        };
                        const defaultCollapsed = () => {
                          if (compactSteps()) {
                            return step.status !== 'in_progress';
                          }
                          return (
                            (plan().status === 'executing' ||
                              plan().status === 'completed') &&
                            (step.status === 'done' ||
                              step.status === 'skipped')
                          );
                        };
                        const isCollapsed = () => {
                          if (isEditingHere() || isComposingHere()) {
                            return false;
                          }
                          const override = expandedStepIds()[step.id];
                          return override !== undefined
                            ? !override
                            : defaultCollapsed();
                        };

                        return (
                          <div
                            ref={(el) => stepElementMap.set(step.id, el)}
                            onClick={() => {
                              setFocusedStepIdx(idx());
                              if (isCollapsed()) {
                                toggleStepExpanded(step.id, true);
                              }
                            }}
                            class={`group border-l-2 px-4 transition ${
                              isCollapsed() ? 'py-1.5' : 'py-2.5'
                            } ${
                              isFocused()
                                ? 'border-l-accent bg-surface/45'
                                : stepDiff()?.kind === 'added'
                                  ? 'border-l-ok bg-ok-bg/15 hover:bg-surface/35'
                                  : stepDiff()?.kind === 'updated'
                                    ? 'border-l-warn bg-warn-bg/15 hover:bg-surface/35'
                                    : 'border-l-transparent hover:bg-surface/35'
                            }`}
                          >
                            <div class="flex items-start gap-2.5">
                              <div class="pt-0.5">
                                <StepMarker step={step} index={idx()} />
                              </div>

                              <div class="min-w-0 flex-1 space-y-1">
                                <Show
                                  when={isEditingHere()}
                                  fallback={
                                    <>
                                      <div class="flex items-start justify-between gap-2">
                                        <div class="flex items-center gap-1.5 min-w-0 flex-wrap">
                                          <span
                                            class={`text-sm font-semibold leading-snug ${
                                              isSkipped()
                                                ? 'text-fg-subtle line-through'
                                                : isCollapsed() &&
                                                    step.status === 'done'
                                                  ? 'text-fg-muted'
                                                  : 'text-fg'
                                            }`}
                                          >
                                            {step.title}
                                          </span>

                                          <Show
                                            when={stepDiff()?.kind === 'added'}
                                          >
                                            <span class="rounded border border-ok-border bg-ok-bg px-1.5 py-0.2 font-mono-code text-2xs font-medium text-ok">
                                              new
                                            </span>
                                          </Show>
                                          <Show
                                            when={
                                              stepDiff()?.kind === 'updated'
                                            }
                                          >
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
                                              step.files &&
                                              step.files.length > 0
                                            }
                                          >
                                            <span class="rounded bg-surface-2 px-1.5 py-0.2 font-mono-code text-2xs text-fg-subtle tabular-nums">
                                              {step.files!.length} file
                                              {step.files!.length === 1
                                                ? ''
                                                : 's'}
                                            </span>
                                          </Show>
                                          <Show
                                            when={
                                              isCollapsed() &&
                                              sNotes().length > 0
                                            }
                                          >
                                            <span class="rounded bg-primary-bg px-1.5 py-0.2 font-mono-code text-2xs font-semibold text-primary-fg tabular-nums">
                                              {sNotes().length}
                                            </span>
                                          </Show>
                                        </div>

                                        <div class="shrink-0 flex items-center gap-0.5">
                                          <Show
                                            when={
                                              canEditDraft() && !isCollapsed()
                                            }
                                          >
                                            <div
                                              class={`flex items-center gap-0.5 transition-opacity ${
                                                isFocused() ||
                                                isComposingHere()
                                                  ? 'opacity-100'
                                                  : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                                              }`}
                                            >
                                              <button
                                                type="button"
                                                disabled={idx() === 0}
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  setFocusedStepIdx(
                                                    Math.max(0, idx() - 1),
                                                  );
                                                  void moveActivePlanStep(
                                                    step.id,
                                                    'up',
                                                  );
                                                }}
                                                title="Move step up (Alt+↑)"
                                                class="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg disabled:opacity-30 cursor-pointer"
                                              >
                                                <IconArrowUp class="w-3 h-3" />
                                              </button>
                                              <button
                                                type="button"
                                                disabled={
                                                  idx() ===
                                                  plan().steps.length - 1
                                                }
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  setFocusedStepIdx(
                                                    Math.min(
                                                      plan().steps.length - 1,
                                                      idx() + 1,
                                                    ),
                                                  );
                                                  void moveActivePlanStep(
                                                    step.id,
                                                    'down',
                                                  );
                                                }}
                                                title="Move step down (Alt+↓)"
                                                class="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg disabled:opacity-30 cursor-pointer"
                                              >
                                                <IconArrowUp class="w-3 h-3 rotate-180" />
                                              </button>
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  setFocusedStepIdx(idx());
                                                  setEditingStep(null);
                                                  setComposer({
                                                    scope: 'step',
                                                    stepId: step.id,
                                                    stepTitle: step.title,
                                                    kind: 'suggestion',
                                                    text: '',
                                                  });
                                                }}
                                                class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                                                title="Add note or question on this step (n)"
                                              >
                                                <IconMessage class="w-3 h-3" />
                                                <span>Note</span>
                                              </button>
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  setFocusedStepIdx(idx());
                                                  setComposer(null);
                                                  setEditingStep({
                                                    stepId: step.id,
                                                    title: step.title,
                                                    detail: step.detail,
                                                  });
                                                }}
                                                class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs font-medium text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                                                title="Edit step wording (e)"
                                              >
                                                <IconPencil class="w-3 h-3" />
                                                <span>Edit</span>
                                              </button>
                                              <button
                                                type="button"
                                                onClick={(e) => {
                                                  e.stopPropagation();
                                                  setFocusedStepIdx(idx());
                                                  void toggleActivePlanStepSkipped(
                                                    step.id,
                                                  );
                                                }}
                                                class={`rounded px-1.5 py-0.5 text-xs font-medium transition cursor-pointer ${
                                                  isSkipped()
                                                    ? 'text-info hover:bg-surface-2'
                                                    : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
                                                }`}
                                                title={
                                                  isSkipped()
                                                    ? 'Include step again (s)'
                                                    : 'Skip this step during execution (s)'
                                                }
                                              >
                                                {isSkipped()
                                                  ? 'Restore'
                                                  : 'Skip'}
                                              </button>
                                            </div>
                                          </Show>

                                          <button
                                            type="button"
                                            aria-label={
                                              isCollapsed()
                                                ? 'Expand step'
                                                : 'Collapse step'
                                            }
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              toggleStepExpanded(
                                                step.id,
                                                isCollapsed(),
                                              );
                                            }}
                                            class="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                                            title={
                                              isCollapsed()
                                                ? 'Expand step details'
                                                : 'Collapse step details'
                                            }
                                          >
                                            <Show
                                              when={isCollapsed()}
                                              fallback={
                                                <IconChevronDown class="h-3 w-3" />
                                              }
                                            >
                                              <IconChevronRight class="h-3 w-3" />
                                            </Show>
                                          </button>
                                        </div>
                                      </div>

                                      <Show when={!isCollapsed()}>
                                        <p
                                          class={`text-sm leading-[1.55] ${
                                            isSkipped()
                                              ? 'text-fg-subtle line-through'
                                              : 'text-fg-muted'
                                          }`}
                                        >
                                          <RichInlineText text={step.detail} />
                                        </p>

                                        <Show
                                          when={
                                            stepDiff()?.kind === 'updated' &&
                                            stepDiff()?.prevStep
                                          }
                                        >
                                          {(prevSt) => (
                                            <div class="mt-1 rounded border border-border bg-surface/60 px-2.5 py-1.5 text-xs text-fg-subtle space-y-0.5">
                                              <Show when={stepDiff()?.titleChanged}>
                                                <div class="line-through">
                                                  Title was: {prevSt().title}
                                                </div>
                                              </Show>
                                              <Show when={stepDiff()?.detailChanged}>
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
                                      value={editingStep()?.title ?? ''}
                                      onInput={(e) => {
                                        const cur = editingStep();
                                        if (cur) {
                                          setEditingStep({
                                            ...cur,
                                            title: e.currentTarget.value,
                                          });
                                        }
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Escape') {
                                          setEditingStep(null);
                                        } else if (
                                          e.key === 'Enter' &&
                                          (e.metaKey || e.ctrlKey)
                                        ) {
                                          e.preventDefault();
                                          void submitEditStep();
                                        }
                                      }}
                                      class="w-full rounded border border-border bg-canvas px-2 py-1 text-sm font-medium text-fg focus:border-accent focus:outline-none"
                                    />
                                    <textarea
                                      rows={2}
                                      value={editingStep()?.detail ?? ''}
                                      onInput={(e) => {
                                        const cur = editingStep();
                                        if (cur) {
                                          setEditingStep({
                                            ...cur,
                                            detail: e.currentTarget.value,
                                          });
                                        }
                                      }}
                                      onKeyDown={(e) => {
                                        if (e.key === 'Escape') {
                                          setEditingStep(null);
                                        } else if (
                                          e.key === 'Enter' &&
                                          (e.metaKey || e.ctrlKey)
                                        ) {
                                          e.preventDefault();
                                          void submitEditStep();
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
                                          onClick={() => setEditingStep(null)}
                                          class="rounded px-2 py-0.5 text-xs text-fg-muted hover:text-fg cursor-pointer"
                                        >
                                          Cancel
                                        </button>
                                        <button
                                          type="button"
                                          disabled={
                                            !(editingStep()?.title ?? '').trim()
                                          }
                                          onClick={() => void submitEditStep()}
                                          class="rounded bg-primary-bg px-2.5 py-0.5 text-xs font-medium text-primary-fg hover:bg-primary-hover disabled:opacity-40 cursor-pointer"
                                        >
                                          Save
                                        </button>
                                      </div>
                                    </div>
                                  </div>
                                </Show>

                                {/* Live File-Diff Chips */}
                                <Show when={!isCollapsed() && step.files && step.files.length > 0}>
                                  <div class="flex flex-wrap items-center gap-1.5 pt-1 font-mono-code text-xs text-fg-subtle">
                                    <For each={step.files}>
                                      {(rawRef) => {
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
                                        const reviewState = () => {
                                          const m = match();
                                          const id = agentId();
                                          if (!m || !id) return null;
                                          return getFileReviewState(id, m);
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
                                                  when={
                                                    reviewState() === 'viewed'
                                                  }
                                                  fallback={
                                                    <span
                                                      class={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                                        reviewState() ===
                                                        'outdated'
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
                                  <QueuedNotesList notes={sNotes()} />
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
                                      class="w-full resize-none rounded border border-border bg-canvas px-2.5 py-1.5 text-sm text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                                    />

                                    <div class="flex items-center justify-end gap-1.5">
                                      <button
                                        type="button"
                                        onClick={() => setComposer(null)}
                                        class="rounded px-2 py-1 text-xs text-fg-muted hover:text-fg cursor-pointer"
                                      >
                                        Cancel
                                      </button>
                                      <button
                                        type="button"
                                        disabled={
                                          !(composer()?.text ?? '').trim()
                                        }
                                        onClick={submitInlineComposer}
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
                      }}
                    </For>
                  </div>

                  {/* Inline Add Step Form */}
                  <Show when={canEditDraft() && addingStep()}>
                    <div
                      id="plan-add-step"
                      class="border-t border-border bg-surface/50 px-4 py-3 space-y-2"
                    >
                      <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                        Add step to draft
                      </div>
                      <input
                        type="text"
                        autofocus
                        placeholder="Step title (e.g. Add rate limit middleware)"
                        value={addingStep()?.title ?? ''}
                        onInput={(e) => {
                          const cur = addingStep();
                          if (cur) setAddingStep({ ...cur, title: e.currentTarget.value });
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            setAddingStep(null);
                          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault();
                            void submitAddStep();
                          }
                        }}
                        class="w-full rounded border border-border bg-canvas px-2.5 py-1 text-sm font-medium text-fg focus:border-accent focus:outline-none"
                      />
                      <textarea
                        rows={2}
                        placeholder="Concise 1-sentence description of what changes and why"
                        value={addingStep()?.detail ?? ''}
                        onInput={(e) => {
                          const cur = addingStep();
                          if (cur) setAddingStep({ ...cur, detail: e.currentTarget.value });
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            setAddingStep(null);
                          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault();
                            void submitAddStep();
                          }
                        }}
                        class="w-full resize-y rounded border border-border bg-canvas px-2.5 py-1 text-sm text-fg focus:border-accent focus:outline-none"
                      />
                      <input
                        type="text"
                        placeholder="Optional files (comma-separated, e.g. src/auth.ts, internal/auth/refresh.go:42)"
                        value={addingStep()?.files ?? ''}
                        onInput={(e) => {
                          const cur = addingStep();
                          if (cur) setAddingStep({ ...cur, files: e.currentTarget.value });
                        }}
                        onKeyDown={(e) => {
                          if (e.key === 'Escape') {
                            setAddingStep(null);
                          } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault();
                            void submitAddStep();
                          }
                        }}
                        class="w-full rounded border border-border bg-canvas px-2.5 py-1 font-mono-code text-xs text-fg focus:border-accent focus:outline-none"
                      />
                      <div class="flex items-center justify-between gap-2">
                        <span class="font-mono-code text-2xs text-fg-subtle">
                          Ctrl+Enter add · Esc cancel
                        </span>
                        <div class="flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setAddingStep(null)}
                            class="rounded px-2 py-0.5 text-xs text-fg-muted hover:text-fg cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={!(addingStep()?.title ?? '').trim()}
                            onClick={() => void submitAddStep()}
                            class="rounded bg-primary-bg px-2.5 py-0.5 text-xs font-medium text-primary-fg hover:bg-primary-hover disabled:opacity-40 cursor-pointer"
                          >
                            Add step
                          </button>
                        </div>
                      </div>
                    </div>
                  </Show>

                  {/* Removed Steps Disclosure */}
                  <Show when={diff()?.removedSteps.length}>
                    <div class="border-t border-border bg-surface/25">
                      <button
                        type="button"
                        aria-expanded={removedOpen()}
                        onClick={() => setRemovedOpen((v) => !v)}
                        class="flex w-full items-center justify-between gap-2 px-4 py-2 text-left text-xs text-fg-subtle hover:text-fg transition cursor-pointer"
                      >
                        <span>
                          {diff()!.removedSteps.length} removed step
                          {diff()!.removedSteps.length === 1 ? '' : 's'} since
                          v{diff()!.prevVersion}
                        </span>
                        <Show
                          when={removedOpen()}
                          fallback={<IconChevronRight class="h-3.5 w-3.5" />}
                        >
                          <IconChevronDown class="h-3.5 w-3.5" />
                        </Show>
                      </button>
                      <Show when={removedOpen()}>
                        <div class="divide-y divide-border/60 border-t border-border/60 px-4 py-2 space-y-2">
                          <For each={diff()!.removedSteps}>
                            {(rm) => (
                              <div class="pt-2 first:pt-0 text-xs text-fg-subtle line-through">
                                <div class="font-medium">{rm.title}</div>
                                <div class="mt-0.5">{rm.detail}</div>
                              </div>
                            )}
                          </For>
                        </div>
                      </Show>
                    </div>
                  </Show>
                </div>

                {/* Section 3: Verification Checklist */}
                <Show when={(plan().verification?.length ?? 0) > 0}>
                  <div id="plan-verification" class="border-t border-border">
                    <div class="flex items-center justify-between gap-2 border-b border-border bg-surface/40 px-4 py-2">
                      <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                        Verification (
                        {
                          (plan().verification ?? []).filter(
                            (v) => v.status === 'passed',
                          ).length
                        }
                        /{plan().verification?.length ?? 0})
                      </span>
                    </div>
                    <div class="divide-y divide-border/70">
                      <For each={plan().verification ?? []}>
                        {(item) => {
                          const passed = () => item.status === 'passed';
                          const failed = () => item.status === 'failed';
                          return (
                            <div
                              class={`flex items-start justify-between gap-3 px-4 py-2 text-xs transition ${
                                failed()
                                  ? 'bg-danger-bg/40 hover:bg-danger-bg/55'
                                  : 'hover:bg-surface/35'
                              }`}
                            >
                              <label class="flex items-start gap-2.5 min-w-0 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={passed()}
                                  disabled={isViewingOlder()}
                                  onChange={() =>
                                    void togglePlanVerificationItem(item.id)
                                  }
                                  class="mt-0.5 rounded border-border-strong bg-canvas accent-ok cursor-pointer shrink-0 disabled:opacity-50"
                                />
                                <div class="min-w-0 space-y-1">
                                  <div class="flex flex-wrap items-center gap-1.5">
                                    <span
                                      class={`text-sm leading-snug ${
                                        passed()
                                          ? 'text-fg-subtle line-through'
                                          : failed()
                                            ? 'font-medium text-danger'
                                            : 'text-fg'
                                      }`}
                                    >
                                      <RichInlineText text={item.label} />
                                    </span>
                                    <Show when={failed()}>
                                      <span class="inline-flex items-center gap-1 rounded border border-danger-border bg-danger-bg px-1.5 py-0.5 text-2xs font-medium text-danger">
                                        <IconX class="h-2.5 w-2.5" />
                                        Failed
                                      </span>
                                    </Show>
                                  </div>
                                  <Show when={item.command}>
                                    <div class="inline-flex items-center gap-1.5 rounded border border-border bg-surface px-2 py-0.5 font-mono-code text-2xs text-fg-muted">
                                      <span>{item.command}</span>
                                    </div>
                                  </Show>
                                  <Show when={item.note}>
                                    <div
                                      class={`text-2xs leading-snug ${
                                        failed()
                                          ? 'text-danger/90'
                                          : passed()
                                            ? 'text-ok/90'
                                            : 'text-fg-muted'
                                      }`}
                                    >
                                      {item.note}
                                    </div>
                                  </Show>
                                </div>
                              </label>
                              <Show when={item.command}>
                                <button
                                  type="button"
                                  onClick={() => {
                                    void navigator.clipboard?.writeText(
                                      item.command!,
                                    );
                                    setCopiedVerifyId(item.id);
                                    window.clearTimeout(verifyCopyTimer);
                                    verifyCopyTimer = window.setTimeout(
                                      () => setCopiedVerifyId(null),
                                      1300,
                                    );
                                  }}
                                  title="Copy verification command"
                                  class="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-canvas px-1.5 py-0.5 text-2xs text-fg-subtle hover:border-border-strong hover:text-fg transition cursor-pointer"
                                >
                                  <Show
                                    when={copiedVerifyId() === item.id}
                                    fallback={<IconCopy class="h-3 w-3" />}
                                  >
                                    <IconCheck class="h-3 w-3 text-ok" />
                                  </Show>
                                  <span>
                                    {copiedVerifyId() === item.id
                                      ? 'Copied'
                                      : 'Copy'}
                                  </span>
                                </button>
                              </Show>
                            </div>
                          );
                        }}
                      </For>
                    </div>
                  </div>
                </Show>

                {/* Overall Queued Notes */}
                <Show when={globalNotes().length > 0}>
                  <div class="border-t border-border bg-surface/60 px-4 py-2.5">
                    <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                      Overall follow-up notes ({globalNotes().length})
                    </div>
                    <QueuedNotesList notes={globalNotes()} />
                  </div>
                </Show>
              </div>

              {/* Slim Bottom Action Dock (1-step Send + optional batch Queue + Gate Confirmation) */}
              <div class="relative shrink-0 border-t border-border bg-surface px-3 py-2 space-y-2">
                <div class="flex items-center gap-1.5 rounded border border-border bg-canvas px-2 py-1 focus-within:border-border-strong">
                  <button
                    type="button"
                    disabled={isViewingOlder()}
                    onClick={() =>
                      setGlobalKind((k) =>
                        k === 'suggestion' ? 'question' : 'suggestion',
                      )
                    }
                    title="Click or press Tab to switch between Note and Ask"
                    class={`shrink-0 font-mono-code text-xs font-medium transition cursor-pointer disabled:opacity-40 ${
                      globalKind() === 'question' ? 'text-note' : 'text-info'
                    }`}
                  >
                    {globalKind() === 'question' ? 'Ask' : 'Note'}
                  </button>

                  <input
                    type="text"
                    disabled={isViewingOlder() || isActivePlanPending()}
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
                        if (activePlanNotes().length === 0) {
                          submitGlobalDirectOrBatch();
                        } else {
                          submitGlobalQueue();
                        }
                      }
                    }}
                    placeholder={
                      activePlanNotes().length === 0
                        ? globalKind() === 'question'
                          ? 'Ask Claude about this plan… (Enter sends, Tab switches)'
                          : 'Request a plan change… (Enter sends, Tab switches)'
                        : 'Add another note to queue… (Enter queues)'
                    }
                    class="min-w-0 flex-1 bg-transparent px-1 py-0.5 text-sm text-fg placeholder:text-fg-subtle focus:outline-none disabled:opacity-40"
                  />

                  <Show when={globalBody().trim().length > 0 && !isViewingOlder()}>
                    <button
                      type="button"
                      onClick={submitGlobalQueue}
                      title="Queue with other notes before sending"
                      class="rounded border border-border bg-canvas px-2 py-0.5 text-xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                    >
                      Queue
                    </button>
                    <Show when={activePlanNotes().length === 0}>
                      <button
                        type="button"
                        disabled={isActivePlanPending()}
                        onClick={submitGlobalDirectOrBatch}
                        class="inline-flex items-center gap-1 rounded bg-primary-bg px-2 py-0.5 text-xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-40 transition cursor-pointer"
                      >
                        <IconSend class="w-3 h-3" />
                        <span>Send</span>
                      </button>
                    </Show>
                  </Show>
                </div>

                <div class="flex items-center justify-between gap-2">
                  <div class="flex items-center gap-2 text-xs">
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
                        disabled={isActivePlanPending() || isViewingOlder()}
                        onClick={submitGlobalDirectOrBatch}
                        class="inline-flex items-center gap-1.5 rounded bg-primary-bg px-2.5 py-1 text-xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-40 transition cursor-pointer"
                      >
                        <IconSend class="w-3 h-3" />
                        <span>
                          Send {activePlanNotes().length} Note
                          {activePlanNotes().length === 1 ? '' : 's'}
                        </span>
                      </button>
                    </Show>

                    <Show
                      when={
                        !isViewingOlder() && plan().status === 'executing'
                      }
                    >
                      <button
                        type="button"
                        disabled={isActivePlanPending()}
                        onClick={() => setReviseOpen((v) => !v)}
                        title="Pause and revise remaining steps (creates next draft version)"
                        class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2.5 py-1 text-xs font-medium text-fg-muted hover:border-border-strong hover:text-fg disabled:opacity-40 transition cursor-pointer"
                      >
                        <IconPencil class="w-3 h-3" />
                        <span>Revise</span>
                      </button>
                    </Show>

                    <button
                      type="button"
                      disabled={
                        isViewingOlder() ||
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
                        isViewingOlder()
                          ? 'Switch to latest plan or restore this version to approve'
                          : openGates().length > 0
                            ? `Open gates: ${openGates().join(', ')}`
                            : 'Approve plan and start execution in terminal'
                      }
                      class={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium disabled:opacity-40 transition cursor-pointer ${
                        plan().status === 'executing' ||
                        plan().status === 'completed'
                          ? 'border border-border bg-surface-2 text-fg-muted'
                          : !isViewingOlder() &&
                              isDraft() &&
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

                    {/* Mid-Execution Revise Popover */}
                    <Show when={reviseOpen() && plan().status === 'executing'}>
                      <div class="absolute right-0 bottom-full mb-2 z-30 w-80 rounded-md border border-border-strong bg-surface p-3 shadow-2xl space-y-2.5">
                        <div class="text-xs font-semibold text-fg">
                          Revise remaining steps (v{plan().version} → v
                          {plan().version + 1})
                        </div>
                        <p class="text-2xs text-fg-subtle">
                          Completed steps stay marked done; remaining steps will
                          be replanned as a draft.
                        </p>
                        <textarea
                          rows={3}
                          autofocus
                          value={reviseText()}
                          onInput={(e) => setReviseText(e.currentTarget.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Escape') {
                              setReviseOpen(false);
                            } else if (
                              e.key === 'Enter' &&
                              (e.metaKey || e.ctrlKey)
                            ) {
                              e.preventDefault();
                              void submitReviseRemaining();
                            }
                          }}
                          placeholder="What should change in the remaining steps?"
                          class="w-full resize-none rounded border border-border bg-canvas px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
                        />
                        <div class="flex items-center justify-end gap-1.5 pt-1 border-t border-border">
                          <button
                            type="button"
                            onClick={() => setReviseOpen(false)}
                            class="rounded px-2 py-1 text-xs text-fg-muted hover:text-fg cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            disabled={!reviseText().trim()}
                            onClick={() => void submitReviseRemaining()}
                            class="inline-flex items-center gap-1 rounded bg-primary-bg px-2.5 py-1 text-xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-40 cursor-pointer"
                          >
                            <IconSend class="w-3 h-3" />
                            <span>Send revision</span>
                          </button>
                        </div>
                      </div>
                    </Show>

                    {/* Gate Confirmation Popover */}
                    <Show when={approveConfirmOpen() && openGates().length > 0}>
                      <div class="absolute right-0 bottom-full mb-2 z-30 w-72 rounded-md border border-border-strong bg-surface p-3 shadow-2xl space-y-2.5">
                        <div class="text-xs font-semibold text-fg">
                          Open items remain
                        </div>
                        <ul class="space-y-1 text-xs text-fg-muted">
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
                            class="rounded px-2 py-1 text-xs text-fg-muted hover:text-fg cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setApproveConfirmOpen(false);
                              approveActivePlan();
                            }}
                            class="rounded border border-warn-border bg-warn-bg px-2.5 py-1 text-xs font-medium text-warn hover:brightness-110 transition cursor-pointer"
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
