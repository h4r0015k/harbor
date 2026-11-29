import { createMemo, Show } from 'solid-js';
import {
  activeAgentId,
  activeDraftComments,
  activeIssues,
  activePlan,
  activePlanNotes,
  activePRs,
  cycleReviewSize,
  diffMode,
  diffViewStyle,
  getAgentReviewSummary,
  openIssueCount,
  reviewSize,
  reviewTab,
  setDiffMode,
  setDiffViewStyle,
  setReviewTab,
  setShortcutsModalOpen,
} from '../store/harborStore';
import { ISSUE_SEVERITY_META, ISSUE_SEVERITY_RANK } from './AgentMeta';
import { IconCheck, IconColumns } from './Icons';
import { IssuesReviewView } from './IssuesReviewView';
import { LocalDiffView } from './LocalDiffView';
import { PlanReviewView } from './PlanReviewView';
import { PRReviewView } from './PRReviewView';

const REVIEW_SIZE_LABEL = {
  normal: 'Std',
  wide: 'Wide',
  full: 'Full',
} as const;

export function ReviewPanel() {
  const reviewSummary = createMemo(() => {
    const id = activeAgentId();
    return id
      ? getAgentReviewSummary(id)
      : {
          total: 0,
          unreviewed: 0,
          outdated: 0,
          openIssues: 0,
          blockingIssues: 0,
          unansweredDecisions: 0,
          unackedRisks: 0,
          unreviewedSteps: 0,
          offPlanFiles: 0,
          needsHuman: false,
        };
  });

  const unresolvedPRCount = createMemo(() =>
    activePRs().reduce(
      (sum, pr) => sum + pr.threads.filter((t) => !t.resolved).length,
      0,
    ),
  );

  const highestOpenSeverity = createMemo(() => {
    const open = activeIssues().filter((i) => i.status === 'open');
    if (open.length === 0) return null;
    let best = open[0].severity;
    for (const iss of open) {
      if (ISSUE_SEVERITY_RANK[iss.severity] < ISSUE_SEVERITY_RANK[best]) {
        best = iss.severity;
      }
    }
    return best;
  });

  const showCriticalIssueDot = () => {
    const sev = highestOpenSeverity();
    return sev === 'critical' || sev === 'high';
  };

  const unreviewedDiffCount = () =>
    reviewSummary().unreviewed + reviewSummary().outdated;

  const showPlanDot = () =>
    reviewSummary().unansweredDecisions > 0 || activePlan()?.status === 'draft';

  return (
    <aside
      aria-label="Review panel"
      class="flex h-full flex-col bg-canvas border-l border-border"
    >
      {/* Aligned 40px header (Bar 1) */}
      <div class="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3">
        <div
          role="tablist"
          aria-label="Review sections"
          class="flex h-full items-center gap-3"
        >
          <button
            type="button"
            role="tab"
            aria-selected={reviewTab() === 'plan'}
            onClick={() => setReviewTab('plan')}
            class={`relative flex h-full items-center gap-1.5 text-xs font-medium transition cursor-pointer ${
              reviewTab() === 'plan'
                ? 'text-fg'
                : 'text-fg-subtle hover:text-fg-muted'
            }`}
          >
            <span>Plan</span>
            <Show when={activePlan()}>
              <span class="font-mono-code text-[10.5px] text-fg-subtle tabular-nums">
                v{activePlan()!.version}
              </span>
            </Show>
            <Show when={showPlanDot()}>
              <span
                title={
                  reviewSummary().unansweredDecisions > 0
                    ? `${reviewSummary().unansweredDecisions} decision(s) waiting`
                    : 'Draft plan needs review'
                }
                class="h-1.5 w-1.5 rounded-full bg-warn"
              />
            </Show>
            <Show when={activePlanNotes().length > 0}>
              <span class="rounded bg-primary-bg px-1.5 py-0.2 text-[10px] font-semibold text-primary-fg tabular-nums">
                {activePlanNotes().length}
              </span>
            </Show>
            <Show when={reviewTab() === 'plan'}>
              <span class="absolute inset-x-0 bottom-0 h-[2px] bg-fg" />
            </Show>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={reviewTab() === 'local'}
            onClick={() => setReviewTab('local')}
            class={`relative flex h-full items-center gap-1.5 text-xs font-medium transition cursor-pointer ${
              reviewTab() === 'local'
                ? 'text-fg'
                : 'text-fg-subtle hover:text-fg-muted'
            }`}
          >
            <span>Changes</span>
            <Show when={unreviewedDiffCount() > 0}>
              <span
                title={`${unreviewedDiffCount()} file(s) need review`}
                class="tabular-nums text-[11px] text-fg-muted"
              >
                {unreviewedDiffCount()}
              </span>
            </Show>
            <Show when={reviewSummary().outdated > 0}>
              <span
                title={`${reviewSummary().outdated} file(s) changed since you reviewed them`}
                class="h-1.5 w-1.5 rounded-full bg-warn"
              />
            </Show>
            <Show
              when={
                reviewSummary().outdated === 0 &&
                reviewSummary().total > 0 &&
                reviewSummary().unreviewed === 0
              }
            >
              <IconCheck class="h-3 w-3 text-ok" />
            </Show>
            <Show when={activeDraftComments().length > 0}>
              <span class="rounded bg-primary-bg px-1.5 py-0.2 text-[10px] font-semibold text-primary-fg tabular-nums">
                {activeDraftComments().length}
              </span>
            </Show>
            <Show when={reviewTab() === 'local'}>
              <span class="absolute inset-x-0 bottom-0 h-[2px] bg-fg" />
            </Show>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={reviewTab() === 'issues'}
            onClick={() => setReviewTab('issues')}
            class={`relative flex h-full items-center gap-1.5 text-xs font-medium transition cursor-pointer ${
              reviewTab() === 'issues'
                ? 'text-fg'
                : 'text-fg-subtle hover:text-fg-muted'
            }`}
          >
            <span>Issues</span>
            <Show when={openIssueCount() > 0}>
              <span class="inline-flex items-center gap-1 tabular-nums text-[11px] text-fg-muted">
                <Show when={showCriticalIssueDot()}>
                  <span
                    class={`h-1.5 w-1.5 rounded-full ${ISSUE_SEVERITY_META[highestOpenSeverity()!].dot}`}
                  />
                </Show>
                {openIssueCount()}
              </span>
            </Show>
            <Show when={reviewTab() === 'issues'}>
              <span class="absolute inset-x-0 bottom-0 h-[2px] bg-fg" />
            </Show>
          </button>

          <button
            type="button"
            role="tab"
            aria-selected={reviewTab() === 'pr'}
            onClick={() => setReviewTab('pr')}
            class={`relative flex h-full items-center gap-1.5 text-xs font-medium transition cursor-pointer ${
              reviewTab() === 'pr'
                ? 'text-fg'
                : activePRs().length === 0
                  ? 'text-fg-subtle/60 hover:text-fg-muted'
                  : 'text-fg-subtle hover:text-fg-muted'
            }`}
          >
            <span>PR</span>
            <Show when={activePRs().length === 1}>
              <span class="font-mono-code text-[11px] text-fg-subtle">
                #{activePRs()[0].number}
              </span>
            </Show>
            <Show when={activePRs().length > 1}>
              <span class="tabular-nums text-[11px] text-fg-subtle">
                {activePRs().length}
              </span>
            </Show>
            <Show when={unresolvedPRCount() > 0}>
              <span class="h-1.5 w-1.5 rounded-full bg-warn" />
            </Show>
            <Show when={reviewTab() === 'pr'}>
              <span class="absolute inset-x-0 bottom-0 h-[2px] bg-fg" />
            </Show>
          </button>
        </div>

        <div class="flex items-center gap-1 shrink-0">
          <Show when={reviewTab() === 'local'}>
            <button
              type="button"
              aria-pressed={diffMode() === 'branch'}
              onClick={() =>
                setDiffMode((m) => (m === 'working' ? 'branch' : 'working'))
              }
              title="Switch between uncommitted changes and full branch diff"
              class="rounded px-1.5 py-1 text-[11px] text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
            >
              {diffMode() === 'working' ? 'Working' : 'Branch'}
            </button>

            <button
              type="button"
              aria-label="Toggle split side-by-side diff"
              aria-pressed={diffViewStyle() === 'split'}
              onClick={() =>
                setDiffViewStyle((s) => (s === 'unified' ? 'split' : 'unified'))
              }
              title={
                diffViewStyle() === 'unified'
                  ? 'Switch to split side-by-side diff'
                  : 'Switch to unified diff'
              }
              class={`rounded p-1 transition cursor-pointer ${
                diffViewStyle() === 'split'
                  ? 'bg-surface-2 text-fg'
                  : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
              }`}
            >
              <IconColumns class="h-3.5 w-3.5" />
            </button>

            <div class="mx-0.5 h-3.5 w-px bg-border" />
          </Show>

          <button
            type="button"
            onClick={cycleReviewSize}
            title="Cycle panel width (Ctrl+\) · or drag edge"
            class="rounded border border-border bg-canvas px-1.5 py-0.5 font-mono-code text-[10.5px] font-medium text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
          >
            {REVIEW_SIZE_LABEL[reviewSize()]}
          </button>

          <button
            type="button"
            aria-label="Keyboard shortcuts and theme"
            title="Keyboard shortcuts & theme (?)"
            onClick={() => setShortcutsModalOpen(true)}
            class="rounded px-1.5 py-0.5 font-mono-code text-[11px] text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
          >
            ?
          </button>
        </div>
      </div>

      {/* Tab Body */}
      <div role="tabpanel" class="flex-1 min-h-0">
        <Show when={reviewTab() === 'plan'}>
          <PlanReviewView />
        </Show>
        <Show when={reviewTab() === 'local'}>
          <LocalDiffView />
        </Show>
        <Show when={reviewTab() === 'issues'}>
          <IssuesReviewView />
        </Show>
        <Show when={reviewTab() === 'pr'}>
          <PRReviewView />
        </Show>
      </div>
    </aside>
  );
}
