import { createMemo, lazy, Show, Suspense } from 'solid-js';
import {
  activeAgentId,
  activeDraftComments,
  activeIssues,
  activePlan,
  activePlanNotes,
  activePRs,
  activeTests,
  diffMode,
  diffViewStyle,
  failedTestsCount,
  getAgentReviewSummary,
  hasActiveDeploymentRun,
  hasFailedLatestDeployment,
  openIssueCount,
  pendingDeploymentApprovalCount,
  reviewSize,
  type ReviewTab,
  reviewTab,
  setDiffMode,
  setDiffViewStyle,
  setReviewSize,
  setReviewTab,
} from '../store/harborStore';
import { ISSUE_SEVERITY_META, ISSUE_SEVERITY_RANK } from './AgentMeta';
import {
  IconAlertCircle,
  IconCheck,
  IconColumns,
  IconFileDiff,
  IconFlask,
  IconGitPullRequest,
  IconLayoutFull,
  IconLayoutStd,
  IconLayoutWide,
  IconListChecks,
  IconRocket,
} from './Icons';
import { LazyErrorBoundary } from './LazyErrorBoundary';
import { LocalDiffView } from './LocalDiffView';

const PlanReviewView = lazy(() =>
  import('./PlanReviewView').then((m) => ({ default: m.PlanReviewView })),
);
const IssuesReviewView = lazy(() =>
  import('./IssuesReviewView').then((m) => ({ default: m.IssuesReviewView })),
);
const TestsReviewView = lazy(() =>
  import('./TestsReviewView').then((m) => ({ default: m.TestsReviewView })),
);
const PRReviewView = lazy(() =>
  import('./PRReviewView').then((m) => ({ default: m.PRReviewView })),
);
const DeployReviewView = lazy(() =>
  import('./DeployReviewView').then((m) => ({ default: m.DeployReviewView })),
);

const REVIEW_SIZE_LABEL = {
  normal: 'Std',
  wide: 'Wide',
  full: 'Full',
} as const;

const TAB_ORDER: readonly ReviewTab[] = [
  'plan',
  'local',
  'issues',
  'tests',
  'pr',
  'deploy',
];

const tabButtonClass = (active: boolean) =>
  `group relative inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md px-2 text-xs font-medium transition-colors cursor-pointer outline-none focus-visible:ring-1 focus-visible:ring-accent ${
    active
      ? 'bg-surface-2 text-fg shadow-[inset_0_0_0_1px_var(--border-strong)]'
      : 'text-fg-muted hover:bg-surface-2/65 hover:text-fg'
  }`;

const tabIconClass = (active: boolean) =>
  `h-3.5 w-3.5 shrink-0 transition-colors ${
    active ? 'text-accent' : 'text-fg-subtle group-hover:text-fg-muted'
  }`;

const chipClass = (active: boolean) =>
  `rounded px-1 py-px font-mono-code text-[10px] leading-tight tabular-nums ${
    active
      ? 'bg-canvas/90 text-fg-muted border border-border/70'
      : 'bg-surface-2/90 text-fg-subtle'
  }`;

const countPillClass = (active: boolean) =>
  `rounded-full px-1.5 py-px font-mono-code text-[10px] leading-tight tabular-nums ${
    active
      ? 'bg-canvas/90 text-fg-muted border border-border/70'
      : 'bg-surface-2 text-fg-muted'
  }`;

export function ReviewPanel() {
  const tabRefs: Partial<Record<ReviewTab, HTMLButtonElement>> = {};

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

  const onTabListKeyDown = (e: KeyboardEvent) => {
    const currentIndex = TAB_ORDER.indexOf(reviewTab());
    if (currentIndex === -1) return;

    let nextTab: ReviewTab | null = null;
    if (e.key === 'ArrowRight') {
      nextTab = TAB_ORDER[(currentIndex + 1) % TAB_ORDER.length];
    } else if (e.key === 'ArrowLeft') {
      nextTab =
        TAB_ORDER[(currentIndex - 1 + TAB_ORDER.length) % TAB_ORDER.length];
    } else if (e.key === 'Home') {
      nextTab = TAB_ORDER[0];
    } else if (e.key === 'End') {
      nextTab = TAB_ORDER[TAB_ORDER.length - 1];
    }

    if (!nextTab) return;
    e.preventDefault();
    setReviewTab(nextTab);
    tabRefs[nextTab]?.focus();
  };

  return (
    <aside
      aria-label="Review panel"
      class="flex h-full flex-col bg-canvas border-l border-border"
    >
      {/* Aligned 40px header (Bar 1) */}
      <div class="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-2.5">
        <div
          role="tablist"
          aria-label="Review sections"
          onKeyDown={onTabListKeyDown}
          class="no-scrollbar flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1"
        >
          <button
            ref={(el) => {
              tabRefs.plan = el;
            }}
            id="review-tab-plan"
            type="button"
            role="tab"
            tabIndex={reviewTab() === 'plan' ? 0 : -1}
            aria-selected={reviewTab() === 'plan'}
            aria-controls="review-tabpanel"
            title="Plan (Alt+1)"
            onClick={() => setReviewTab('plan')}
            class={tabButtonClass(reviewTab() === 'plan')}
          >
            <IconListChecks class={tabIconClass(reviewTab() === 'plan')} />
            <span>Plan</span>
            <Show when={activePlan()}>
              <span class={chipClass(reviewTab() === 'plan')}>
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
              <span class="rounded-full bg-primary-bg px-1.5 py-px font-mono-code text-[10px] leading-tight font-semibold text-primary-fg tabular-nums">
                {activePlanNotes().length}
              </span>
            </Show>
          </button>

          <button
            ref={(el) => {
              tabRefs.local = el;
            }}
            id="review-tab-local"
            type="button"
            role="tab"
            tabIndex={reviewTab() === 'local' ? 0 : -1}
            aria-selected={reviewTab() === 'local'}
            aria-controls="review-tabpanel"
            title="Changes (Alt+2)"
            onClick={() => setReviewTab('local')}
            class={tabButtonClass(reviewTab() === 'local')}
          >
            <IconFileDiff class={tabIconClass(reviewTab() === 'local')} />
            <span>Changes</span>
            <Show when={unreviewedDiffCount() > 0}>
              <span
                title={`${unreviewedDiffCount()} file(s) need review`}
                class={countPillClass(reviewTab() === 'local')}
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
              <span class="rounded-full bg-primary-bg px-1.5 py-px font-mono-code text-[10px] leading-tight font-semibold text-primary-fg tabular-nums">
                {activeDraftComments().length}
              </span>
            </Show>
          </button>

          <button
            ref={(el) => {
              tabRefs.issues = el;
            }}
            id="review-tab-issues"
            type="button"
            role="tab"
            tabIndex={reviewTab() === 'issues' ? 0 : -1}
            aria-selected={reviewTab() === 'issues'}
            aria-controls="review-tabpanel"
            title="Issues (Alt+3)"
            onClick={() => setReviewTab('issues')}
            class={tabButtonClass(reviewTab() === 'issues')}
          >
            <IconAlertCircle class={tabIconClass(reviewTab() === 'issues')} />
            <span>Issues</span>
            <Show when={openIssueCount() > 0}>
              <Show
                when={showCriticalIssueDot()}
                fallback={
                  <span class={countPillClass(reviewTab() === 'issues')}>
                    {openIssueCount()}
                  </span>
                }
              >
                <span class="inline-flex items-center gap-1 rounded-full border border-danger-border bg-danger-bg px-1.5 py-px font-mono-code text-[10px] leading-tight font-medium text-danger tabular-nums">
                  <span
                    class={`h-1.5 w-1.5 rounded-full ${ISSUE_SEVERITY_META[highestOpenSeverity()!].dot}`}
                  />
                  {openIssueCount()}
                </span>
              </Show>
            </Show>
          </button>

          <button
            ref={(el) => {
              tabRefs.tests = el;
            }}
            id="review-tab-tests"
            type="button"
            role="tab"
            tabIndex={reviewTab() === 'tests' ? 0 : -1}
            aria-selected={reviewTab() === 'tests'}
            aria-controls="review-tabpanel"
            title="Tests (Alt+4)"
            onClick={() => setReviewTab('tests')}
            class={tabButtonClass(reviewTab() === 'tests')}
          >
            <IconFlask class={tabIconClass(reviewTab() === 'tests')} />
            <span>Tests</span>
            <Show when={activeTests().length > 0}>
              <span class={chipClass(reviewTab() === 'tests')}>
                {activeTests().filter((t) => t.status === 'passed').length}/
                {activeTests().length}
              </span>
            </Show>
            <Show when={failedTestsCount() > 0}>
              <span
                title={`${failedTestsCount()} failed test(s)`}
                class="h-1.5 w-1.5 rounded-full bg-danger"
              />
            </Show>
          </button>

          <button
            ref={(el) => {
              tabRefs.pr = el;
            }}
            id="review-tab-pr"
            type="button"
            role="tab"
            tabIndex={reviewTab() === 'pr' ? 0 : -1}
            aria-selected={reviewTab() === 'pr'}
            aria-controls="review-tabpanel"
            title="Pull requests (Alt+5)"
            onClick={() => setReviewTab('pr')}
            class={tabButtonClass(reviewTab() === 'pr')}
          >
            <IconGitPullRequest class={tabIconClass(reviewTab() === 'pr')} />
            <span>PR</span>
            <Show when={activePRs().length === 1}>
              <span class={chipClass(reviewTab() === 'pr')}>
                #{activePRs()[0].number}
              </span>
            </Show>
            <Show when={activePRs().length > 1}>
              <span class={countPillClass(reviewTab() === 'pr')}>
                {activePRs().length}
              </span>
            </Show>
            <Show when={unresolvedPRCount() > 0}>
              <span
                title={`${unresolvedPRCount()} unresolved review thread(s)`}
                class="h-1.5 w-1.5 rounded-full bg-warn"
              />
            </Show>
          </button>

          <button
            ref={(el) => {
              tabRefs.deploy = el;
            }}
            id="review-tab-deploy"
            type="button"
            role="tab"
            tabIndex={reviewTab() === 'deploy' ? 0 : -1}
            aria-selected={reviewTab() === 'deploy'}
            aria-controls="review-tabpanel"
            title="Deployments (Alt+6)"
            onClick={() => setReviewTab('deploy')}
            class={tabButtonClass(reviewTab() === 'deploy')}
          >
            <IconRocket class={tabIconClass(reviewTab() === 'deploy')} />
            <span>Deploy</span>
            <Show
              when={pendingDeploymentApprovalCount() > 0}
              fallback={
                <Show
                  when={hasActiveDeploymentRun()}
                  fallback={
                    <Show when={hasFailedLatestDeployment()}>
                      <span
                        title="Latest deployment failed"
                        class="h-1.5 w-1.5 rounded-full bg-danger"
                      />
                    </Show>
                  }
                >
                  <span
                    title="Deployment in progress"
                    class="h-1.5 w-1.5 rounded-full bg-accent animate-pulse"
                  />
                </Show>
              }
            >
              <span
                title={`${pendingDeploymentApprovalCount()} pending approval(s)`}
                class="h-1.5 w-1.5 rounded-full bg-warn"
              />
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
              class="inline-flex h-6 items-center rounded-md border border-border bg-canvas px-2 text-2xs font-medium text-fg-muted hover:border-border-strong hover:bg-surface-2/60 hover:text-fg transition-colors cursor-pointer"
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
              class={`inline-flex h-6 w-6 items-center justify-center rounded-md border transition-colors cursor-pointer ${
                diffViewStyle() === 'split'
                  ? 'border-border-strong bg-surface-2 text-fg'
                  : 'border-transparent text-fg-subtle hover:bg-surface-2 hover:text-fg'
              }`}
            >
              <IconColumns class="h-3.5 w-3.5" />
            </button>

            <div class="mx-0.5 h-3.5 w-px bg-border" />
          </Show>

          <div
            role="group"
            aria-label="Review panel width (Ctrl+\ cycles)"
            title="Panel width (Ctrl+\ to cycle, or drag left edge)"
            class="inline-flex h-6 items-center rounded-md border border-border bg-canvas p-0.5 gap-0.5"
          >
            <button
              type="button"
              aria-pressed={reviewSize() === 'normal'}
              onClick={() => setReviewSize('normal')}
              title="Standard width (narrow inspector)"
              class={`inline-flex h-5 items-center gap-1 rounded px-1.5 text-2xs font-medium transition-colors cursor-pointer ${
                reviewSize() === 'normal'
                  ? 'bg-surface-2 text-fg shadow-xs'
                  : 'text-fg-subtle hover:text-fg hover:bg-surface-2/40'
              }`}
            >
              <IconLayoutStd class="h-3 w-3" />
              <span class="hidden sm:inline">{REVIEW_SIZE_LABEL.normal}</span>
            </button>
            <button
              type="button"
              aria-pressed={reviewSize() === 'wide'}
              onClick={() => setReviewSize('wide')}
              title="Wide split (balanced terminal & review)"
              class={`inline-flex h-5 items-center gap-1 rounded px-1.5 text-2xs font-medium transition-colors cursor-pointer ${
                reviewSize() === 'wide'
                  ? 'bg-surface-2 text-fg shadow-xs'
                  : 'text-fg-subtle hover:text-fg hover:bg-surface-2/40'
              }`}
            >
              <IconLayoutWide class="h-3 w-3" />
              <span class="hidden sm:inline">{REVIEW_SIZE_LABEL.wide}</span>
            </button>
            <button
              type="button"
              aria-pressed={reviewSize() === 'full'}
              onClick={() => setReviewSize('full')}
              title="Full width (maximize review panel)"
              class={`inline-flex h-5 items-center gap-1 rounded px-1.5 text-2xs font-medium transition-colors cursor-pointer ${
                reviewSize() === 'full'
                  ? 'bg-surface-2 text-fg shadow-xs'
                  : 'text-fg-subtle hover:text-fg hover:bg-surface-2/40'
              }`}
            >
              <IconLayoutFull class="h-3 w-3" />
              <span class="hidden sm:inline">{REVIEW_SIZE_LABEL.full}</span>
            </button>
          </div>
        </div>
      </div>

      {/* Tab Body */}
      <div
        id="review-tabpanel"
        role="tabpanel"
        aria-labelledby={`review-tab-${reviewTab()}`}
        class="flex-1 min-h-0"
      >
        <LazyErrorBoundary label="review panel">
          <Suspense
            fallback={
              <div class="flex items-center justify-center h-full text-xs text-fg-muted">
                Loading…
              </div>
            }
          >
            <Show when={reviewTab() === 'plan'}>
              <PlanReviewView />
            </Show>
            <Show when={reviewTab() === 'local'}>
              <LocalDiffView />
            </Show>
            <Show when={reviewTab() === 'issues'}>
              <IssuesReviewView />
            </Show>
            <Show when={reviewTab() === 'tests'}>
              <TestsReviewView />
            </Show>
            <Show when={reviewTab() === 'pr'}>
              <PRReviewView />
            </Show>
            <Show when={reviewTab() === 'deploy'}>
              <DeployReviewView />
            </Show>
          </Suspense>
        </LazyErrorBoundary>
      </div>
    </aside>
  );
}
