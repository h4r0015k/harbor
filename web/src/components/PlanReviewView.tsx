import {
  createEffect,
  createMemo,
  createSignal,
  For,
  on,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';
import { isTypingContext } from '../lib/format';
import { computePlanDiff } from '../lib/planDiff';
import { useDismissible } from '../lib/useDismissible';
import {
  activeAgent,
  activeAgentId,
  activeDiffs,
  activePlan,
  activePlanHistory,
  activePlanNotes,
  activeSettledDecisions,
  addActivePlanStep,
  addPlanNote,
  countOffPlanFiles,
  editActivePlanStep,
  isActivePlanPending,
  isPlanRiskAcknowledged,
  moveActivePlanStep,
  restorePlanVersion,
  reviewOpen,
  reviewTab,
  reviseRemainingPlan,
  sendPlanNotesToAgent,
  setReviewTab,
  toggleActivePlanStepSkipped,
} from '../store/harborStore';
import type { AgentPlan, DiffFile, PlanNoteKind } from '../types';
import {
  IconChevronDown,
  IconChevronRight,
  IconPlus,
  IconRotate,
} from './Icons';
import { RichInlineText } from './RichInlineText';
import { PlanActionDock } from './plan/PlanActionDock';
import { PlanApprovalGates } from './plan/PlanApprovalGates';
import { PlanStepCard } from './plan/PlanStepCard';
import { PlanVerificationSection } from './plan/PlanVerificationSection';
import {
  type ActiveComposer,
  type SplitFileRef,
  type StepEditDraft,
  countPlanFiles,
  normalizeQuestion,
  splitFileRef,
  STATUS_LABEL,
} from './plan/planHelpers';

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
  const [expandAllSteps, setExpandAllSteps] = createSignal(false);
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

  const planIdentityKey = createMemo(() => {
    const plan = activePlan();
    return plan ? `${plan.id}:${plan.version}` : '';
  });

  // Reset global dock input only when switching agents
  createEffect(
    on(activeAgentId, () => {
      setGlobalKind('suggestion');
      setGlobalBody('');
    }),
  );

  // Reset transient UI state when switching agents or receiving a new plan version (not on step status updates)
  createEffect(
    on([activeAgentId, planIdentityKey], () => {
      setFocusedStepIdx(0);
      setComposer(null);
      setEditingStep(null);
      setGatesShowOverride(null);
      setApproveConfirmOpen(false);
      setViewingVersion(null);
      setVersionMenuOpen(false);
      setShowDiff(true);
      setRemovedOpen(false);
      setExpandAllSteps(false);
      setExpandedStepIds({});
      setAddingStep(null);
      setReviseOpen(false);
      setReviseText('');
    }),
  );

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
      } else if (e.key === 'Enter' || e.key === ' ') {
        const step = plan.steps[focusedStepIdx()];
        if (step) {
          e.preventDefault();
          const curExpanded =
            expandedStepIds()[step.id] ??
            (expandAllSteps() || step.status === 'in_progress');
          setExpandedStepIds((prev) => ({
            ...prev,
            [step.id]: !curExpanded,
          }));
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
                          const targetPlan = plan();
                          setViewingVersion(null);
                          void restorePlanVersion(targetPlan);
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
                <PlanApprovalGates
                  plan={plan()}
                  agentId={agentId()}
                  isViewingOlder={isViewingOlder()}
                  canEditDraft={canEditDraft()}
                  diff={diff()}
                  openGateItems={openGateItems()}
                  gatesExpanded={gatesExpanded()}
                  settledOpen={settledOpen()}
                  ackedRiskCount={ackedRiskCount()}
                  unackedRiskCount={unackedRiskCount()}
                  composer={composer()}
                  notesForQuestion={notesForQuestion}
                  notesForRisk={notesForRisk}
                  settledDecisionForQuestion={settledDecisionForQuestion}
                  decisionOptionsFor={decisionOptionsFor}
                  onToggleGates={() => setGatesShowOverride(!gatesExpanded())}
                  onToggleSettledOpen={() => setSettledOpen((v) => !v)}
                  onSetComposer={setComposer}
                  onSubmitComposer={submitInlineComposer}
                />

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
                        aria-pressed={expandAllSteps()}
                        onClick={() => {
                          setExpandAllSteps((v) => !v);
                          setExpandedStepIds({});
                        }}
                        title={
                          expandAllSteps()
                            ? 'Collapse all steps'
                            : 'Expand all steps'
                        }
                        class={`rounded border px-2 py-0.5 text-2xs transition cursor-pointer ${
                          expandAllSteps()
                            ? 'border-border-strong bg-surface-2 text-fg font-medium'
                            : 'border-border bg-canvas text-fg-subtle hover:border-border-strong hover:text-fg'
                        }`}
                      >
                        {expandAllSteps() ? 'Collapse all' : 'Expand all'}
                      </button>
                    </div>
                  </div>

                  <div class="divide-y divide-border">
                    <For each={plan().steps}>
                      {(step, idx) => (
                        <PlanStepCard
                          plan={plan()}
                          step={step}
                          index={idx()}
                          agentId={agentId()}
                          canEditDraft={canEditDraft()}
                          expandAllSteps={expandAllSteps()}
                          expandedOverride={expandedStepIds()[step.id]}
                          isFocused={focusedStepIdx() === idx()}
                          stepDiff={diff()?.stepById[step.id]}
                          notes={notesForStep(step.id)}
                          composer={composer()}
                          editingStep={editingStep()}
                          targets={targets()}
                          targetNameSet={targetNameSet()}
                          findMatchingDiff={findMatchingDiff}
                          onMountRef={(el) => stepElementMap.set(step.id, el)}
                          onFocusIndex={setFocusedStepIdx}
                          onToggleExpanded={toggleStepExpanded}
                          onSetComposer={setComposer}
                          onSubmitComposer={submitInlineComposer}
                          onSetEditingStep={setEditingStep}
                          onSubmitEditStep={() => void submitEditStep()}
                        />
                      )}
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

                {/* Section 3: Verification Checklist & Overall Queued Notes */}
                <PlanVerificationSection
                  verification={plan().verification ?? []}
                  isViewingOlder={isViewingOlder()}
                  copiedVerifyId={copiedVerifyId()}
                  globalNotes={globalNotes()}
                  onCopyCommand={(id, command) => {
                    void navigator.clipboard?.writeText(command);
                    setCopiedVerifyId(id);
                    window.clearTimeout(verifyCopyTimer);
                    verifyCopyTimer = window.setTimeout(
                      () => setCopiedVerifyId(null),
                      1300,
                    );
                  }}
                />
              </div>

              {/* Slim Bottom Action Dock (1-step Send + optional batch Queue + Gate Confirmation) */}
              <PlanActionDock
                plan={plan()}
                isDraft={isDraft()}
                isViewingOlder={isViewingOlder()}
                canDirectlyApprove={canDirectlyApprove()}
                openGates={openGates()}
                globalKind={globalKind()}
                globalBody={globalBody()}
                reviseOpen={reviseOpen()}
                reviseText={reviseText()}
                approveConfirmOpen={approveConfirmOpen()}
                onToggleGlobalKind={() =>
                  setGlobalKind((k) =>
                    k === 'suggestion' ? 'question' : 'suggestion',
                  )
                }
                onGlobalBodyInput={setGlobalBody}
                onSubmitGlobalQueue={submitGlobalQueue}
                onSubmitGlobalDirectOrBatch={submitGlobalDirectOrBatch}
                onScrollToGates={() => scrollToSection('plan-gates')}
                onToggleReviseOpen={() => setReviseOpen((v) => !v)}
                onSetReviseOpen={setReviseOpen}
                onReviseTextInput={setReviseText}
                onSubmitReviseRemaining={() => void submitReviseRemaining()}
                onToggleApproveConfirm={() => setApproveConfirmOpen((v) => !v)}
                onSetApproveConfirm={setApproveConfirmOpen}
              />
            </>
          );
        }}
      </Show>
    </div>
  );
}
