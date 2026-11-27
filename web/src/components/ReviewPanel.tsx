import { createMemo, Show } from 'solid-js';
import {
  activeAgentId,
  activeDiffs,
  activeDraftComments,
  activeIssues,
  activePlan,
  activePlanNotes,
  activePRs,
  diffMode,
  diffViewStyle,
  getAgentReviewSummary,
  isActiveReviewRunning,
  openIssueCount,
  reviewSize,
  reviewTab,
  runAgentCodeReview,
  setDiffMode,
  setDiffViewStyle,
  setReviewSize,
  setReviewTab,
} from '../store/harborStore';
import { ISSUE_SEVERITY_META } from './AgentMeta';
import { IconAlertCircle, IconCheck, IconColumns } from './Icons';
import { IssuesReviewView } from './IssuesReviewView';
import { LocalDiffView } from './LocalDiffView';
import { PlanReviewView } from './PlanReviewView';
import { PRReviewView } from './PRReviewView';

export function ReviewPanel() {
  const reviewSummary = createMemo(() => {
    const id = activeAgentId();
    return id
      ? getAgentReviewSummary(id)
      : { total: 0, unreviewed: 0, outdated: 0, openIssues: 0 };
  });

  const unresolvedPRCount = createMemo(() =>
    activePRs().reduce(
      (sum, pr) => sum + pr.threads.filter((t) => !t.resolved).length,
      0,
    ),
  );

  const highestOpenSeverity = createMemo(() => {
    const open = activeIssues().filter((i) => i.status === 'open');
    if (open.some((i) => i.severity === 'high')) return 'high';
    if (open.some((i) => i.severity === 'medium')) return 'medium';
    if (open.length > 0) return 'low';
    return null;
  });

  const severityDotClass = () => {
    const sev = highestOpenSeverity();
    return sev ? ISSUE_SEVERITY_META[sev].dot : '';
  };

  const planDotClass = () => {
    const status = activePlan()?.status;
    if (status === 'draft') return 'bg-warn';
    if (status === 'executing') return 'bg-info';
    if (status === 'approved') return 'bg-ok';
    return '';
  };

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
            <Show when={activePlan()?.status === 'draft'}>
              <span class="rounded border border-warn-border bg-warn-bg px-1 py-0.2 font-mono-code text-[9.5px] font-medium text-warn">
                v{activePlan()!.version}
              </span>
            </Show>
            <Show when={planDotClass() && activePlan()?.status !== 'draft'}>
              <span class={`h-1.5 w-1.5 rounded-full ${planDotClass()}`} />
            </Show>
            <Show when={activePlanNotes().length > 0}>
              <span class="rounded bg-primary-bg px-1.5 py-0.5 text-[10px] font-semibold text-primary-fg tabular-nums">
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
            <span class="tabular-nums text-[11px] text-fg-subtle">
              {activeDiffs().length}
            </span>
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
              <span class="rounded bg-primary-bg px-1.5 py-0.5 text-[10px] font-semibold text-primary-fg tabular-nums">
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
                <span class={`h-1.5 w-1.5 rounded-full ${severityDotClass()}`} />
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
            disabled={!activeAgentId() || isActiveReviewRunning()}
            onClick={() => void runAgentCodeReview()}
            title="Ask agent to review current code changes and raise issues"
            class="inline-flex items-center gap-1.5 rounded border border-border bg-surface-2 hover:border-border-strong disabled:opacity-50 px-2 py-1 text-[11px] font-medium text-fg transition cursor-pointer"
          >
            <IconAlertCircle
              class={`h-3 w-3 ${isActiveReviewRunning() ? 'text-warn animate-pulse' : 'text-fg-subtle'}`}
            />
            <span>{isActiveReviewRunning() ? 'Reviewing...' : 'AI Review'}</span>
          </button>

          <div
            role="group"
            aria-label="Review panel width"
            class="inline-flex items-center rounded border border-border bg-canvas p-0.5 text-[10.5px]"
          >
            {(
              [
                { id: 'normal', label: 'Std', title: 'Standard side review panel' },
                { id: 'wide', label: 'Wide', title: 'Widen review panel' },
                {
                  id: 'full',
                  label: 'Full',
                  title: 'Expand review to full width (Esc to exit)',
                },
              ] as const
            ).map((opt) => (
              <button
                type="button"
                title={opt.title}
                aria-pressed={reviewSize() === opt.id}
                onClick={() => setReviewSize(opt.id)}
                class={`rounded px-1.5 py-0.5 font-medium transition cursor-pointer ${
                  reviewSize() === opt.id
                    ? 'bg-surface-2 text-fg'
                    : 'text-fg-subtle hover:text-fg-muted'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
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
