import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';
import { ApiError } from '../lib/api';
import { isTypingContext } from '../lib/format';
import {
  activeAgentId,
  activeDiffs,
  activeIssues,
  dismissIssue,
  fixIssuesNow,
  jumpToDiffLocation,
  postIssuesReviewToGitHub,
  postIssueToGitHub,
  queueIssueAsComment,
  reviewOpen,
  reviewTab,
} from '../store/harborStore';
import type { IssueSeverity, ReviewIssue } from '../types';
import { ISSUE_SEVERITY_META, ISSUE_SEVERITY_RANK } from './AgentMeta';
import {
  IconAlertCircle,
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconExternal,
  IconGitBranch,
  IconSend,
  IconX,
} from './Icons';
import {
  buildFinalPRBody,
  defaultPRCommentBody,
  IssueCard,
  looksLikeCodeSnippet,
  type PRComposerState,
} from './IssueCard';

type StatusFilter = 'open' | 'resolved' | 'all';
type SeverityFilter = 'all' | IssueSeverity;

const SEVERITY_ORDER: IssueSeverity[] = ['critical', 'high', 'medium', 'low'];

export function IssuesReviewView() {
  const [statusFilter, setStatusFilter] = createSignal<StatusFilter>('open');
  const [severityFilter, setSeverityFilter] =
    createSignal<SeverityFilter>('all');
  const [compactMode, setCompactMode] = createSignal(false);
  const [expandedIds, setExpandedIds] = createSignal<Record<string, boolean>>(
    {},
  );
  const [collapsedSeverities, setCollapsedSeverities] = createSignal<
    Record<IssueSeverity, boolean>
  >({
    critical: false,
    high: false,
    medium: false,
    low: false,
  });
  const [copiedKey, setCopiedKey] = createSignal<string | null>(null);
  const [selectedIds, setSelectedIds] = createSignal<string[]>([]);
  const [focusedIdx, setFocusedIdx] = createSignal(0);
  const [fixing, setFixing] = createSignal(false);
  const [composer, setComposer] = createSignal<PRComposerState | null>(null);
  const [batchEvent, setBatchEvent] = createSignal<'PENDING' | 'COMMENT'>(
    'PENDING',
  );
  const [postingBatch, setPostingBatch] = createSignal(false);
  const [batchError, setBatchError] = createSignal<string | null>(null);
  const [lastBatchReview, setLastBatchReview] = createSignal<{
    url: string;
    state: string;
    count: number;
  } | null>(null);

  const rowRefs = new Map<string, HTMLDivElement>();
  let copyTimer: number | undefined;

  const copyText = (key: string, value: string) => {
    void navigator.clipboard?.writeText(value);
    setCopiedKey(key);
    if (copyTimer !== undefined) {
      window.clearTimeout(copyTimer);
    }
    copyTimer = window.setTimeout(() => {
      setCopiedKey((cur) => (cur === key ? null : cur));
    }, 1400);
  };

  onCleanup(() => {
    if (copyTimer !== undefined) {
      window.clearTimeout(copyTimer);
    }
  });

  createEffect(() => {
    activeAgentId();
    rowRefs.clear();
    setSelectedIds([]);
    setStatusFilter('open');
    setSeverityFilter('all');
    setExpandedIds({});
    setCollapsedSeverities({
      critical: false,
      high: false,
      medium: false,
      low: false,
    });
    setCopiedKey(null);
    setFocusedIdx(0);
    setComposer(null);
    setBatchError(null);
    setLastBatchReview(null);
  });

  const sortedAllIssues = createMemo<ReviewIssue[]>(() => {
    return [...activeIssues()].sort((a, b) => {
      const rankDiff =
        ISSUE_SEVERITY_RANK[a.severity] - ISSUE_SEVERITY_RANK[b.severity];
      if (rankDiff !== 0) return rankDiff;
      const fileDiff = a.filePath.localeCompare(b.filePath);
      if (fileDiff !== 0) return fileDiff;
      return a.lineNumber - b.lineNumber;
    });
  });

  const openIssues = createMemo(() =>
    sortedAllIssues().filter((i) => i.status === 'open'),
  );

  const statusScopedIssues = createMemo(() => {
    const f = statusFilter();
    const list = sortedAllIssues();
    if (f === 'open') return list.filter((i) => i.status === 'open');
    if (f === 'resolved') return list.filter((i) => i.status !== 'open');
    return list;
  });

  const severityCounts = createMemo(() => {
    const counts: Record<IssueSeverity, number> = {
      critical: 0,
      high: 0,
      medium: 0,
      low: 0,
    };
    for (const iss of statusScopedIssues()) {
      counts[iss.severity]++;
    }
    return counts;
  });

  const visibleIssues = createMemo<ReviewIssue[]>(() => {
    const sev = severityFilter();
    const scoped = statusScopedIssues();
    if (sev === 'all') return scoped;
    return scoped.filter((i) => i.severity === sev);
  });

  const navigableIssues = createMemo<ReviewIssue[]>(() => {
    const list = visibleIssues();
    if (severityFilter() !== 'all') return list;
    const collapsed = collapsedSeverities();
    return list.filter((i) => !collapsed[i.severity]);
  });

  const issueIndexMap = createMemo(() => {
    const map = new Map<string, number>();
    navigableIssues().forEach((iss, i) => map.set(iss.id, i));
    return map;
  });

  const groupedSections = createMemo(() => {
    const list = visibleIssues();
    return SEVERITY_ORDER.map((sev) => ({
      severity: sev,
      items: list.filter((i) => i.severity === sev),
    })).filter((g) => g.items.length > 0);
  });

  const prBannerInfo = createMemo(() => {
    const prIssues = sortedAllIssues().filter(
      (i) => i.prRepo && i.prNumber && i.prNumber > 0,
    );
    if (prIssues.length === 0) return null;
    const first = prIssues[0];
    const uniquePRs = new Set(prIssues.map((i) => `${i.prRepo}#${i.prNumber}`));
    const posted = prIssues.filter((i) => Boolean(i.githubCommentId)).length;
    return {
      repo: first.prRepo!,
      number: first.prNumber!,
      url:
        first.prUrl ||
        `https://github.com/${first.prRepo}/pull/${first.prNumber}`,
      multiPR: uniquePRs.size > 1,
      posted,
      total: prIssues.length,
    };
  });

  const hasDiffFile = (issue: ReviewIssue) =>
    activeDiffs().some(
      (d) =>
        (d.targetId === issue.targetId || d.targetName === issue.targetName) &&
        (d.path === issue.filePath ||
          issue.filePath.endsWith(`/${d.path}`) ||
          d.path.endsWith(`/${issue.filePath}`)),
    );

  const openPRComposer = (issue: ReviewIssue) => {
    setComposer({
      issueId: issue.id,
      body: defaultPRCommentBody(issue),
      line:
        issue.endLine && issue.endLine > issue.lineNumber
          ? issue.endLine
          : issue.lineNumber,
      startLine:
        issue.endLine && issue.endLine > issue.lineNumber ? issue.lineNumber : 0,
      side: issue.diffSide ?? 'RIGHT',
      includeSuggestion: Boolean(
        issue.suggestion &&
          looksLikeCodeSnippet(issue.suggestion) &&
          !issue.prComment,
      ),
      posting: false,
      error: null,
      lineNotInDiff: false,
    });
  };

  onMount(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        !reviewOpen() ||
        reviewTab() !== 'issues' ||
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        isTypingContext(e.target)
      ) {
        return;
      }
      const list = navigableIssues();
      if (list.length === 0) return;
      const idx = Math.min(focusedIdx(), list.length - 1);
      const current = list[idx];

      if (e.key === 'j' || e.key === 'ArrowDown') {
        e.preventDefault();
        const next = Math.min(list.length - 1, idx + 1);
        setFocusedIdx(next);
        rowRefs.get(list[next].id)?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'k' || e.key === 'ArrowUp') {
        e.preventDefault();
        const prev = Math.max(0, idx - 1);
        setFocusedIdx(prev);
        rowRefs.get(list[prev].id)?.scrollIntoView({ block: 'nearest' });
      } else if (e.key === 'x' && current?.status === 'open') {
        e.preventDefault();
        toggleSelected(current.id);
      } else if (e.key === 'd' && current?.status === 'open') {
        e.preventDefault();
        dismissIssue(current.agentId, current.id);
      } else if (
        e.key === 'p' &&
        current &&
        current.prRepo &&
        current.prNumber &&
        !current.githubCommentId
      ) {
        e.preventDefault();
        openPRComposer(current);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown));
  });

  const toggleSelected = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const toggleExpanded = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const toggleSeverityCollapse = (sev: IssueSeverity) => {
    setCollapsedSeverities((prev) => ({ ...prev, [sev]: !prev[sev] }));
  };

  const selectSeverityOpen = (sev: IssueSeverity) => {
    const openIds = visibleIssues()
      .filter((i) => i.severity === sev && i.status === 'open')
      .map((i) => i.id);
    if (openIds.length === 0) return;
    setSelectedIds((prev) => {
      const prevSet = new Set(prev);
      const allSelected = openIds.every((id) => prevSet.has(id));
      if (allSelected) {
        const dropSet = new Set(openIds);
        return prev.filter((id) => !dropSet.has(id));
      }
      const next = [...prev];
      for (const id of openIds) {
        if (!prevSet.has(id)) next.push(id);
      }
      return next;
    });
  };

  const selectAllVisibleOpen = () => {
    const ids = visibleIssues()
      .filter((i) => i.status === 'open')
      .map((i) => i.id);
    setSelectedIds(ids);
  };

  const selectedIssues = createMemo(() => {
    const idSet = new Set(selectedIds());
    return sortedAllIssues().filter((i) => idSet.has(i.id));
  });

  const selectedOpenIssues = createMemo(() =>
    selectedIssues().filter((i) => i.status === 'open'),
  );

  const selectedPostablePRIssues = createMemo(() => {
    const list = selectedIssues().filter(
      (i) => i.prRepo && i.prNumber && !i.githubCommentId,
    );
    if (list.length === 0) return [];
    const key = `${list[0].prRepo}#${list[0].prNumber}`;
    if (list.some((i) => `${i.prRepo}#${i.prNumber}` !== key)) {
      return [];
    }
    return list;
  });

  const handleFixSelected = async () => {
    const id = activeAgentId();
    const ids = selectedOpenIssues().map((i) => i.id);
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

  const submitSinglePRComment = async (
    issue: ReviewIssue,
    fallbackGeneral = false,
  ) => {
    const cur = composer();
    if (!cur || cur.issueId !== issue.id || cur.posting) return;
    const finalBody = buildFinalPRBody(
      cur.body,
      issue.suggestion,
      cur.includeSuggestion,
    );
    if (!finalBody) return;

    setComposer({ ...cur, posting: true, error: null, lineNotInDiff: false });
    try {
      await postIssueToGitHub(issue.agentId, issue.id, {
        body: finalBody,
        path: issue.filePath,
        line: cur.line,
        startLine:
          cur.startLine > 0 && cur.startLine < cur.line
            ? cur.startLine
            : undefined,
        side: cur.side,
        fallbackGeneral,
      });
      setComposer(null);
    } catch (err) {
      const code = err instanceof ApiError ? err.code : undefined;
      const msg =
        err instanceof Error ? err.message : 'Failed to post PR comment';
      setComposer((prev) =>
        prev && prev.issueId === issue.id
          ? {
              ...prev,
              posting: false,
              error: msg,
              lineNotInDiff: code === 'line_not_in_diff',
            }
          : prev,
      );
    }
  };

  const handleBatchPostPRReview = async () => {
    const agentId = activeAgentId();
    const list = selectedPostablePRIssues();
    if (!agentId || list.length === 0 || postingBatch()) return;

    setPostingBatch(true);
    setBatchError(null);
    try {
      const openComp = composer();
      const commentBodies: Record<string, string> = {};
      if (openComp) {
        const matched = list.find((i) => i.id === openComp.issueId);
        if (matched) {
          commentBodies[matched.id] = buildFinalPRBody(
            openComp.body,
            matched.suggestion,
            openComp.includeSuggestion,
          );
        }
      }
      const res = await postIssuesReviewToGitHub(agentId, {
        issueIds: list.map((i) => i.id),
        event: batchEvent(),
        commentBodies,
      });
      setSelectedIds([]);
      setComposer(null);
      setLastBatchReview({
        url: res.reviewUrl,
        state: res.state,
        count: res.count,
      });
    } catch (err) {
      setBatchError(
        err instanceof Error ? err.message : 'Failed to submit PR review',
      );
    } finally {
      setPostingBatch(false);
    }
  };

  const renderIssue = (issue: ReviewIssue) => {
    const idx = () => issueIndexMap().get(issue.id);
    const activeComp = () => {
      const c = composer();
      return c && c.issueId === issue.id ? c : null;
    };
    return (
      <IssueCard
        issue={issue}
        compact={compactMode()}
        expanded={Boolean(expandedIds()[issue.id])}
        checked={selectedIds().includes(issue.id)}
        focused={idx() !== undefined && focusedIdx() === idx()}
        canJumpDiff={hasDiffFile(issue)}
        fixing={fixing()}
        locCopied={copiedKey() === `loc:${issue.id}`}
        sugCopied={copiedKey() === `sug:${issue.id}`}
        composer={activeComp()}
        onMountRef={(el) => rowRefs.set(issue.id, el)}
        onFocus={() => {
          const i = idx();
          if (i !== undefined) setFocusedIdx(i);
        }}
        onToggleSelect={() => toggleSelected(issue.id)}
        onToggleExpand={() => toggleExpanded(issue.id)}
        onDismiss={() => dismissIssue(issue.agentId, issue.id)}
        onQueue={() => queueIssueAsComment(issue)}
        onFix={() => void handleFixSingle(issue)}
        onJumpDiff={() =>
          jumpToDiffLocation(issue.targetId, issue.filePath, issue.lineNumber)
        }
        onCopy={copyText}
        onToggleComposer={() => {
          if (activeComp()) {
            setComposer(null);
          } else {
            openPRComposer(issue);
          }
        }}
        onUpdateComposer={(next) => setComposer(next)}
        onSubmitComposer={(fallbackGeneral) =>
          void submitSinglePRComment(issue, fallbackGeneral)
        }
      />
    );
  };

  return (
    <div class="flex h-full flex-col min-h-0 bg-canvas">
      {/* PR Context Strip (shown only when PR-linked issues exist) */}
      <Show when={prBannerInfo()}>
        {(pr) => (
          <div class="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface/80 px-3.5 py-1.5 text-[11px]">
            <a
              href={pr().url}
              target="_blank"
              rel="noreferrer"
              class="inline-flex items-center gap-1.5 font-mono-code text-fg hover:text-accent transition min-w-0"
              title="Open Pull Request on GitHub"
            >
              <IconGitBranch class="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
              <span class="truncate">
                {pr().repo} #{pr().number}
              </span>
              <Show when={pr().multiPR}>
                <span class="text-fg-subtle">(+more)</span>
              </Show>
              <IconExternal class="h-3 w-3 shrink-0 text-fg-subtle" />
            </a>
            <span class="font-mono-code text-[10.5px] text-fg-subtle tabular-nums shrink-0">
              {pr().posted}/{pr().total} posted
            </span>
          </div>
        )}
      </Show>

      {/* Severity Triage & Status Filter Bar */}
      <div class="flex flex-wrap shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5 text-[11px]">
        <div
          role="group"
          aria-label="Filter issues by severity"
          class="flex items-center gap-1 flex-wrap"
        >
          <button
            type="button"
            aria-pressed={severityFilter() === 'all'}
            onClick={() => setSeverityFilter('all')}
            class={`rounded px-2 py-0.5 font-medium transition cursor-pointer ${
              severityFilter() === 'all'
                ? 'bg-surface-2 text-fg border border-border-strong'
                : 'text-fg-subtle hover:text-fg-muted border border-transparent'
            }`}
          >
            All ({statusScopedIssues().length})
          </button>

          <For
            each={SEVERITY_ORDER.filter(
              (s) => severityCounts()[s] > 0 || severityFilter() === s,
            )}
          >
            {(sev) => {
              const meta = ISSUE_SEVERITY_META[sev];
              const count = () => severityCounts()[sev];
              const active = () => severityFilter() === sev;
              return (
                <button
                  type="button"
                  aria-pressed={active()}
                  onClick={() =>
                    setSeverityFilter((cur) => (cur === sev ? 'all' : sev))
                  }
                  class={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 font-mono-code text-[10.5px] tabular-nums transition cursor-pointer ${
                    active()
                      ? meta.badge
                      : 'border-border/60 bg-canvas text-fg-muted hover:border-border-strong hover:text-fg'
                  }`}
                >
                  <span class={`h-1.5 w-1.5 rounded-full ${meta.dot}`} />
                  <span>
                    {count()} {meta.shortLabel}
                  </span>
                </button>
              );
            }}
          </For>
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            aria-pressed={compactMode()}
            onClick={() => setCompactMode((v) => !v)}
            title="Toggle compact scan mode (hide details until expanded)"
            class={`rounded border px-2 py-0.5 transition cursor-pointer ${
              compactMode()
                ? 'border-border-strong bg-surface-2 text-fg font-medium'
                : 'border-border bg-canvas text-fg-subtle hover:text-fg-muted'
            }`}
          >
            Compact
          </button>

          <div
            role="group"
            aria-label="Filter issues by status"
            class="inline-flex rounded border border-border bg-canvas p-0.5 shrink-0"
          >
            {(
              [
                { id: 'open', label: `Open (${openIssues().length})` },
                { id: 'resolved', label: 'Resolved' },
                { id: 'all', label: 'All' },
              ] as const
            ).map((opt) => (
              <button
                type="button"
                aria-pressed={statusFilter() === opt.id}
                onClick={() => setStatusFilter(opt.id)}
                class={`rounded-xs px-2 py-0.5 transition cursor-pointer ${
                  statusFilter() === opt.id
                    ? 'bg-surface-2 text-fg font-medium'
                    : 'text-fg-subtle hover:text-fg-muted'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Issue List */}
      <div class="flex-1 overflow-y-auto select-text">
        <Show
          when={visibleIssues().length > 0}
          fallback={
            <div class="flex h-full flex-col items-center justify-center gap-2.5 p-8 text-center">
              <IconAlertCircle class="h-5 w-5 text-fg-subtle" />
              <div class="max-w-xs space-y-1">
                <p class="text-xs font-medium text-fg">
                  {activeIssues().length === 0
                    ? 'No review issues raised yet'
                    : 'No matching issues'}
                </p>
                <p class="text-[11px] leading-relaxed text-fg-subtle">
                  {activeIssues().length === 0
                    ? 'Ask Claude to review your code, local changes, or a GitHub PR in the terminal. Harbor captures ranked findings here automatically.'
                    : 'Adjust the severity or status filter above to inspect other findings.'}
                </p>
              </div>
            </div>
          }
        >
          <Show
            when={severityFilter() === 'all'}
            fallback={
              <div class="divide-y divide-border">
                <For each={visibleIssues()}>{(issue) => renderIssue(issue)}</For>
              </div>
            }
          >
            <For each={groupedSections()}>
              {(group) => {
                const meta = () => ISSUE_SEVERITY_META[group.severity];
                const collapsed = () =>
                  Boolean(collapsedSeverities()[group.severity]);
                const openInGroup = () =>
                  group.items.filter((i) => i.status === 'open');
                const allGroupOpenSelected = () => {
                  const open = openInGroup();
                  if (open.length === 0) return false;
                  const sel = new Set(selectedIds());
                  return open.every((i) => sel.has(i.id));
                };

                return (
                  <section class="border-b border-border last:border-b-0">
                    <div class="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-border bg-surface/95 backdrop-blur-xs px-3 py-1.5 text-[11px]">
                      <button
                        type="button"
                        onClick={() => toggleSeverityCollapse(group.severity)}
                        aria-expanded={!collapsed()}
                        class="flex items-center gap-1.5 text-left hover:text-fg text-fg-muted transition cursor-pointer"
                      >
                        <Show
                          when={!collapsed()}
                          fallback={
                            <IconChevronRight class="h-3.5 w-3.5 text-fg-subtle" />
                          }
                        >
                          <IconChevronDown class="h-3.5 w-3.5 text-fg-subtle" />
                        </Show>
                        <span
                          class={`h-2 w-2 rounded-full shrink-0 ${meta().dot}`}
                        />
                        <span class="font-mono-code text-[10.5px] font-semibold uppercase tracking-wide text-fg">
                          {meta().label}
                        </span>
                        <span class="font-mono-code text-[10.5px] text-fg-subtle tabular-nums">
                          ({group.items.length})
                        </span>
                      </button>

                      <Show when={openInGroup().length > 0}>
                        <button
                          type="button"
                          onClick={() => selectSeverityOpen(group.severity)}
                          class="rounded px-1.5 py-0.5 text-[10.5px] font-medium text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer tabular-nums"
                        >
                          {allGroupOpenSelected()
                            ? 'Deselect group'
                            : `Select ${openInGroup().length}`}
                        </button>
                      </Show>
                    </div>

                    <Show when={!collapsed()}>
                      <div class="divide-y divide-border">
                        <For each={group.items}>
                          {(issue) => renderIssue(issue)}
                        </For>
                      </div>
                    </Show>
                  </section>
                );
              }}
            </For>
          </Show>
        </Show>
      </div>

      {/* Batch review feedback / error banner */}
      <Show when={batchError()}>
        <div class="flex shrink-0 items-center justify-between gap-2 border-t border-danger-border bg-danger-bg px-3 py-1.5 text-[11px] text-danger">
          <span class="truncate">{batchError()}</span>
          <button
            type="button"
            onClick={() => setBatchError(null)}
            class="shrink-0 text-danger hover:brightness-125 cursor-pointer"
          >
            <IconX class="h-3.5 w-3.5" />
          </button>
        </div>
      </Show>

      <Show when={lastBatchReview()}>
        {(rev) => (
          <div class="flex shrink-0 items-center justify-between gap-2 border-t border-ok-border bg-ok-bg px-3 py-1.5 text-[11px] text-ok">
            <a
              href={rev().url}
              target="_blank"
              rel="noreferrer"
              class="inline-flex items-center gap-1.5 hover:underline underline-offset-2"
            >
              <IconCheck class="h-3.5 w-3.5" />
              <span>
                {rev().state === 'PENDING'
                  ? `Draft PR review created (${rev().count} comments)`
                  : `Published PR review (${rev().count} comments)`}
              </span>
              <IconExternal class="h-3 w-3" />
            </a>
            <button
              type="button"
              onClick={() => setLastBatchReview(null)}
              class="shrink-0 text-ok hover:brightness-125 cursor-pointer"
            >
              <IconX class="h-3.5 w-3.5" />
            </button>
          </div>
        )}
      </Show>

      {/* Adaptive sticky bottom batch footer */}
      <Show when={visibleIssues().length > 0 || selectedIds().length > 0}>
        <div class="flex flex-wrap shrink-0 items-center justify-between gap-2 border-t border-border bg-surface px-3 py-2">
          <div class="flex items-center gap-2.5 text-[11px]">
            <span class="text-fg-subtle tabular-nums">
              {selectedIds().length > 0
                ? `${selectedIds().length} selected`
                : `${openIssues().length} open`}
            </span>
            <button
              type="button"
              onClick={() =>
                selectedIds().length > 0
                  ? setSelectedIds([])
                  : selectAllVisibleOpen()
              }
              class="text-fg-muted hover:text-fg underline underline-offset-2 cursor-pointer"
            >
              {selectedIds().length > 0 ? 'Clear' : 'Select all'}
            </button>
            <span class="hidden sm:inline font-mono-code text-[10px] text-fg-subtle">
              j/k · x select · d dismiss
              <Show when={prBannerInfo()}> · p post</Show>
            </span>
          </div>

          <div class="flex items-center gap-1.5">
            <Show when={selectedPostablePRIssues().length > 0}>
              <div
                role="group"
                aria-label="GitHub review mode"
                class="inline-flex items-center rounded border border-border bg-canvas p-0.5 text-[10.5px]"
              >
                <button
                  type="button"
                  aria-pressed={batchEvent() === 'PENDING'}
                  onClick={() => setBatchEvent('PENDING')}
                  title="Create pending draft review on GitHub (submit from GitHub UI)"
                  class={`rounded px-1.5 py-0.5 transition cursor-pointer ${
                    batchEvent() === 'PENDING'
                      ? 'bg-surface-2 text-fg font-medium'
                      : 'text-fg-subtle hover:text-fg-muted'
                  }`}
                >
                  Draft
                </button>
                <button
                  type="button"
                  aria-pressed={batchEvent() === 'COMMENT'}
                  onClick={() => setBatchEvent('COMMENT')}
                  title="Publish review comments immediately to GitHub"
                  class={`rounded px-1.5 py-0.5 transition cursor-pointer ${
                    batchEvent() === 'COMMENT'
                      ? 'bg-surface-2 text-fg font-medium'
                      : 'text-fg-subtle hover:text-fg-muted'
                  }`}
                >
                  Publish
                </button>
              </div>

              <button
                type="button"
                disabled={postingBatch()}
                onClick={() => void handleBatchPostPRReview()}
                class="inline-flex items-center gap-1.5 rounded border border-info-border bg-info-bg hover:brightness-110 disabled:opacity-40 px-2.5 py-1 text-[11px] font-medium text-info transition cursor-pointer"
              >
                <IconSend class="h-3 w-3" />
                <span>
                  {postingBatch()
                    ? 'Posting...'
                    : `Post Review (${selectedPostablePRIssues().length})`}
                </span>
              </button>
            </Show>

            <button
              type="button"
              disabled={selectedOpenIssues().length === 0 || fixing()}
              onClick={() => void handleFixSelected()}
              class="inline-flex items-center gap-1.5 rounded bg-primary-bg hover:bg-primary-hover disabled:bg-surface-2 disabled:text-fg-subtle disabled:border disabled:border-border px-2.5 py-1 text-[11px] font-medium text-primary-fg transition cursor-pointer"
            >
              <IconSend class="h-3 w-3" />
              <span>
                {fixing()
                  ? 'Fixing...'
                  : selectedOpenIssues().length > 0
                    ? `Fix Selected (${selectedOpenIssues().length})`
                    : 'Fix Selected'}
              </span>
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
}
