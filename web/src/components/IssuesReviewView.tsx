import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { TOKEN_CLASS, tokenizeCodeLine } from '../lib/syntax';
import type { ReviewIssue } from '../types';
import {
  activeAgentId,
  activeIssues,
  dismissIssue,
  fixIssuesNow,
  isActiveReviewRunning,
  jumpToDiffLocation,
  queueIssueAsComment,
  runAgentCodeReview,
} from '../store/harborStore';
import { ISSUE_SEVERITY_META } from './AgentMeta';
import { IconAlertCircle, IconCheck, IconRotate, IconSend } from './Icons';

type IssueFilter = 'open' | 'fixed' | 'all';

export function IssuesReviewView() {
  const [filter, setFilter] = createSignal<IssueFilter>('open');
  const [selectedIds, setSelectedIds] = createSignal<string[]>([]);
  const [fixing, setFixing] = createSignal(false);

  createEffect(() => {
    activeAgentId();
    setSelectedIds([]);
    setFilter('open');
  });

  const openIssues = createMemo(() =>
    activeIssues().filter((i) => i.status === 'open'),
  );

  const counts = createMemo(() => {
    let high = 0;
    let medium = 0;
    let low = 0;
    for (const iss of openIssues()) {
      if (iss.severity === 'high') high++;
      else if (iss.severity === 'medium') medium++;
      else low++;
    }
    return { high, medium, low, open: openIssues().length };
  });

  const visibleIssues = createMemo<ReviewIssue[]>(() => {
    const all = activeIssues();
    const f = filter();
    if (f === 'open') return all.filter((i) => i.status === 'open');
    if (f === 'fixed') return all.filter((i) => i.status === 'fixed');
    return all;
  });

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const selectAllOpen = () => {
    setSelectedIds(openIssues().map((i) => i.id));
  };

  const handleFixSelected = async () => {
    const id = activeAgentId();
    const ids = selectedIds();
    if (!id || ids.length === 0 || fixing()) return;
    setFixing(true);
    try {
      setSelectedIds([]);
      await fixIssuesNow(id, ids);
    } finally {
      setFixing(false);
    }
  };

  const handleFixSingle = async (issue: ReviewIssue) => {
    if (fixing()) return;
    setFixing(true);
    try {
      await fixIssuesNow(issue.agentId, [issue.id]);
    } finally {
      setFixing(false);
    }
  };

  return (
    <div class="flex h-full flex-col min-h-0 bg-canvas">
      {/* Filter & summary bar */}
      <div class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 text-[11px]">
        <div
          role="group"
          aria-label="Filter issues by status"
          class="inline-flex rounded border border-border bg-canvas p-0.5"
        >
          <button
            type="button"
            aria-pressed={filter() === 'open'}
            onClick={() => setFilter('open')}
            class={`rounded-xs px-2 py-0.5 transition cursor-pointer ${
              filter() === 'open'
                ? 'bg-surface-2 text-fg font-medium'
                : 'text-fg-subtle hover:text-fg-muted'
            }`}
          >
            Open ({counts().open})
          </button>
          <button
            type="button"
            aria-pressed={filter() === 'fixed'}
            onClick={() => setFilter('fixed')}
            class={`rounded-xs px-2 py-0.5 transition cursor-pointer ${
              filter() === 'fixed'
                ? 'bg-surface-2 text-fg font-medium'
                : 'text-fg-subtle hover:text-fg-muted'
            }`}
          >
            Fixed
          </button>
          <button
            type="button"
            aria-pressed={filter() === 'all'}
            onClick={() => setFilter('all')}
            class={`rounded-xs px-2 py-0.5 transition cursor-pointer ${
              filter() === 'all'
                ? 'bg-surface-2 text-fg font-medium'
                : 'text-fg-subtle hover:text-fg-muted'
            }`}
          >
            All ({activeIssues().length})
          </button>
        </div>

        <div class="flex items-center gap-2.5">
          <div class="flex items-center gap-2 font-mono-code tabular-nums text-[10.5px]">
            <Show when={counts().high > 0}>
              <span class="text-danger">{counts().high} high</span>
            </Show>
            <Show when={counts().medium > 0}>
              <span class="text-warn">{counts().medium} med</span>
            </Show>
            <Show when={counts().low > 0}>
              <span class="text-info">{counts().low} low</span>
            </Show>
          </div>

          <button
            type="button"
            disabled={isActiveReviewRunning()}
            onClick={() => void runAgentCodeReview()}
            title="Re-run agent code review"
            class="inline-flex items-center gap-1 text-fg-muted hover:text-fg disabled:opacity-40 cursor-pointer"
          >
            <IconRotate
              class={`h-3 w-3 ${isActiveReviewRunning() ? 'animate-spin' : ''}`}
            />
            <span>Re-run</span>
          </button>
        </div>
      </div>

      {/* Issue list */}
      <div class="flex-1 overflow-y-auto divide-y divide-border select-text">
        <Show
          when={visibleIssues().length > 0}
          fallback={
            <div class="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
              <IconAlertCircle class="h-5 w-5 text-fg-subtle" />
              <div class="space-y-1">
                <p class="text-xs font-medium text-fg">
                  {activeIssues().length === 0
                    ? 'No review issues raised yet'
                    : `No ${filter()} issues`}
                </p>
                <p class="text-[11px] text-fg-subtle">
                  Click <span class="text-fg">Review</span> above or type{' '}
                  <span class="font-mono-code text-fg-muted">review the code</span>{' '}
                  in the terminal.
                </p>
              </div>
              <Show when={activeIssues().length === 0}>
                <button
                  type="button"
                  disabled={isActiveReviewRunning()}
                  onClick={() => void runAgentCodeReview()}
                  class="rounded bg-primary-bg hover:bg-primary-hover disabled:opacity-40 px-3 py-1.5 text-xs font-medium text-primary-fg transition cursor-pointer"
                >
                  {isActiveReviewRunning()
                    ? 'Reviewing changes...'
                    : 'Run Code Review'}
                </button>
              </Show>
            </div>
          }
        >
          <For each={visibleIssues()}>
            {(issue) => {
              const sev = () => ISSUE_SEVERITY_META[issue.severity];
              const isOpen = () => issue.status === 'open';
              const isChecked = () => selectedIds().includes(issue.id);

              return (
                <div class="relative px-3.5 py-3 hover:bg-surface/70 transition">
                  <div
                    class={`absolute inset-y-0 left-0 w-[2px] ${
                      isOpen() ? sev().dot : 'bg-border-strong'
                    }`}
                  />

                  <div class="flex items-start gap-2.5">
                    <Show when={isOpen()}>
                      <input
                        type="checkbox"
                        aria-label={`Select issue: ${issue.title}`}
                        checked={isChecked()}
                        onChange={() => toggleSelected(issue.id)}
                        class="mt-1 rounded border-border-strong bg-canvas accent-accent cursor-pointer"
                      />
                    </Show>

                    <div class="min-w-0 flex-1 space-y-1.5">
                      {/* Meta row */}
                      <div class="flex items-center justify-between gap-2">
                        <div class="flex items-center gap-2 min-w-0">
                          <span
                            class={`font-mono-code text-[10.5px] font-semibold uppercase shrink-0 ${sev().text}`}
                          >
                            {sev().shortLabel} · {issue.category}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              jumpToDiffLocation(
                                issue.targetId,
                                issue.filePath,
                                issue.lineNumber,
                              )
                            }
                            title="Jump to this line in Changes"
                            class="truncate font-mono-code text-[11px] text-fg-muted hover:text-fg underline decoration-border-strong underline-offset-2 cursor-pointer"
                          >
                            [{issue.targetName}] {issue.filePath}:
                            {issue.lineNumber}
                          </button>
                        </div>

                        <Show when={!isOpen()}>
                          <span
                            class={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-[10px] font-medium ${
                              issue.status === 'fixed'
                                ? 'border-ok-border bg-ok-bg text-ok'
                                : 'border-border bg-surface text-fg-subtle'
                            }`}
                          >
                            <Show when={issue.status === 'fixed'}>
                              <IconCheck class="h-2.5 w-2.5" />
                            </Show>
                            <span>{issue.status}</span>
                          </span>
                        </Show>
                      </div>

                      {/* Title & detail */}
                      <h4 class="text-[12.5px] font-medium text-fg leading-snug">
                        {issue.title}
                      </h4>
                      <p class="text-xs text-fg-muted leading-relaxed">
                        {issue.detail}
                      </p>

                      {/* Optional suggestion snippet */}
                      <Show when={issue.suggestion}>
                        {(sug) => {
                          const tokens = tokenizeCodeLine(sug());
                          return (
                            <pre class="rounded border border-border bg-surface px-2.5 py-1.5 font-mono-code text-[11.5px] overflow-x-auto whitespace-pre">
                              <For each={tokens}>
                                {(tok) => (
                                  <span class={TOKEN_CLASS[tok.kind]}>
                                    {tok.text}
                                  </span>
                                )}
                              </For>
                            </pre>
                          );
                        }}
                      </Show>

                      {/* Actions */}
                      <Show when={isOpen()}>
                        <div class="flex items-center justify-end gap-1.5 pt-1">
                          <button
                            type="button"
                            onClick={() => dismissIssue(issue.agentId, issue.id)}
                            class="rounded px-2 py-0.5 text-[11px] text-fg-subtle hover:bg-surface-2 hover:text-fg cursor-pointer"
                          >
                            Dismiss
                          </button>
                          <button
                            type="button"
                            onClick={() => queueIssueAsComment(issue)}
                            class="rounded border border-border bg-surface hover:border-border-strong px-2 py-0.5 text-[11px] text-fg-muted hover:text-fg cursor-pointer"
                          >
                            Queue
                          </button>
                          <button
                            type="button"
                            disabled={fixing()}
                            onClick={() => void handleFixSingle(issue)}
                            class="rounded border border-border-strong bg-surface-2 hover:bg-surface-3 disabled:opacity-40 px-2.5 py-0.5 text-[11px] font-medium text-fg cursor-pointer"
                          >
                            Fix
                          </button>
                        </div>
                      </Show>
                    </div>
                  </div>
                </div>
              );
            }}
          </For>
        </Show>
      </div>

      {/* Sticky bottom batch fix bar */}
      <Show when={openIssues().length > 0}>
        <div class="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-surface px-3 py-2">
          <div class="flex items-center gap-3 text-[11px]">
            <span class="text-fg-subtle tabular-nums">
              {openIssues().length} open
            </span>
            <button
              type="button"
              onClick={selectAllOpen}
              class="text-fg-muted hover:text-fg cursor-pointer"
            >
              Select all
            </button>
          </div>

          <button
            type="button"
            disabled={selectedIds().length === 0 || fixing()}
            onClick={() => void handleFixSelected()}
            class="inline-flex items-center gap-1.5 rounded bg-primary-bg hover:bg-primary-hover disabled:bg-surface-2 disabled:text-fg-subtle disabled:border disabled:border-border px-3 py-1.5 text-xs font-medium text-primary-fg transition cursor-pointer"
          >
            <IconSend class="h-3.5 w-3.5" />
            <span>
              {fixing()
                ? 'Fixing...'
                : selectedIds().length > 0
                  ? `Fix Selected (${selectedIds().length})`
                  : 'Fix Selected'}
            </span>
          </button>
        </div>
      </Show>
    </div>
  );
}
