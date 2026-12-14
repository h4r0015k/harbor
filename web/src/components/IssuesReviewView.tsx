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
import {
  buildIssuesFixPrompt,
  formatDisplayPath,
  isTypingContext,
} from '../lib/format';
import {
  activeAgent,
  activeAgentId,
  activeDiffs,
  activeIssues,
  dismissIssue,
  fixIssuesNow,
  jumpToDiffLocation,
  postIssuesReviewToGitHub,
  postIssueToGitHub,
  queueIssueAsComment,
  reopenIssue,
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

const SEVERITY_ORDER: IssueSeverity[] = ['critical', 'high', 'medium', 'low'];

export function IssuesReviewView() {
  const [statusFilter, setStatusFilter] = createSignal<StatusFilter>('open');
  const [selectedPRKey, setSelectedPRKey] = createSignal<'all' | string>('all');
  const [expandAll, setExpandAll] = createSignal(false);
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
  const [fixPreview, setFixPreview] = createSignal<{
    issueIds: string[];
    prompt: string;
  } | null>(null);
  const [issueNotes, setIssueNotes] = createSignal<Record<string, string>>({});
  const [editingNoteId, setEditingNoteId] = createSignal<string | null>(null);
  const [noteDraft, setNoteDraft] = createSignal('');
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
    setSelectedPRKey('all');
    setExpandAll(false);
    setExpandedIds({});
    setCollapsedSeverities({
      critical: false,
      high: false,
      medium: false,
      low: false,
    });
    setCopiedKey(null);
    setFocusedIdx(0);
    setFixPreview(null);
    setIssueNotes({});
    setEditingNoteId(null);
    setNoteDraft('');
    setComposer(null);
    setBatchError(null);
    setLastBatchReview(null);
  });

  const targets = createMemo(() => activeAgent()?.targets ?? []);
  const validTargetNames = createMemo(
    () => new Set(targets().map((t) => t.name)),
  );
  const isMultiTarget = () => validTargetNames().size > 1;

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

  const prGroups = createMemo(() => {
    const byKey = new Map<
      string,
      {
        key: string;
        repo: string;
        shortRepo: string;
        number: number;
        url: string;
        openCount: number;
        total: number;
        posted: number;
      }
    >();
    const repos = new Set<string>();
    for (const iss of sortedAllIssues()) {
      if (!iss.prRepo || !iss.prNumber || iss.prNumber <= 0) continue;
      const key = `${iss.prRepo}#${iss.prNumber}`;
      repos.add(iss.prRepo);
      let entry = byKey.get(key);
      if (!entry) {
        const parts = iss.prRepo.split('/');
        entry = {
          key,
          repo: iss.prRepo,
          shortRepo: parts[parts.length - 1] || iss.prRepo,
          number: iss.prNumber,
          url: iss.prUrl || `https://github.com/${iss.prRepo}/pull/${iss.prNumber}`,
          openCount: 0,
          total: 0,
          posted: 0,
        };
        byKey.set(key, entry);
      }
      entry.total++;
      if (iss.status === 'open') entry.openCount++;
      if (iss.githubCommentId) entry.posted++;
    }
    const multiRepo = repos.size > 1;
    return Array.from(byKey.values()).map((g) => ({ ...g, multiRepo }));
  });

  createEffect(() => {
    const key = selectedPRKey();
    if (key !== 'all' && !prGroups().some((g) => g.key === key)) {
      setSelectedPRKey('all');
    }
  });

  const activePRGroup = createMemo(() => {
    const groups = prGroups();
    if (groups.length === 0) return null;
    const key = selectedPRKey();
    if (key !== 'all') {
      return groups.find((g) => g.key === key) ?? null;
    }
    if (groups.length === 1) return groups[0];
    return null;
  });

  const prBannerTotals = createMemo(() => {
    const groups = prGroups();
    const total = groups.reduce((acc, g) => acc + g.total, 0);
    const posted = groups.reduce((acc, g) => acc + g.posted, 0);
    return { total, posted };
  });

  const scopedIssues = createMemo<ReviewIssue[]>(() => {
    const key = selectedPRKey();
    const list = sortedAllIssues();
    if (key === 'all') return list;
    return list.filter((i) => `${i.prRepo}#${i.prNumber}` === key);
  });

  const openIssues = createMemo(() =>
    scopedIssues().filter((i) => i.status === 'open'),
  );

  const visibleIssues = createMemo<ReviewIssue[]>(() => {
    const f = statusFilter();
    const list = scopedIssues();
    if (f === 'open') return list.filter((i) => i.status === 'open');
    if (f === 'resolved') return list.filter((i) => i.status !== 'open');
    return list;
  });

  const navigableIssues = createMemo<ReviewIssue[]>(() => {
    const collapsed = collapsedSeverities();
    return visibleIssues().filter((i) => !collapsed[i.severity]);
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
      } else if (e.key === 'n' && current?.status === 'open') {
        e.preventDefault();
        openNoteEditor(current);
      } else if (
        e.key === 'p' &&
        current &&
        current.prRepo &&
        current.prNumber &&
        !current.githubCommentId
      ) {
        e.preventDefault();
        openPRComposer(current);
      } else if ((e.key === 'Enter' || e.key === ' ') && current) {
        e.preventDefault();
        toggleExpanded(current.id);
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

  const isIssueExpanded = (id: string) =>
    expandAll() ? expandedIds()[id] !== false : Boolean(expandedIds()[id]);

  const toggleExpanded = (id: string) => {
    const next = !isIssueExpanded(id);
    setExpandedIds((prev) => ({ ...prev, [id]: next }));
  };

  const toggleExpandAll = () => {
    setExpandAll((v) => !v);
    setExpandedIds({});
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

  const selectedIssues = createMemo(() => {
    const idSet = new Set(selectedIds());
    return sortedAllIssues().filter((i) => idSet.has(i.id));
  });

  const selectedOpenIssues = createMemo(() =>
    selectedIssues().filter((i) => i.status === 'open'),
  );

  const selectedPostablePRIssues = createMemo(() =>
    selectedIssues().filter(
      (i) => Boolean(i.prRepo && i.prNumber && !i.githubCommentId),
    ),
  );

  const openNoteEditor = (issue: ReviewIssue) => {
    if (editingNoteId() === issue.id) {
      setEditingNoteId(null);
      setNoteDraft('');
      return;
    }
    setEditingNoteId(issue.id);
    setNoteDraft(issueNotes()[issue.id] ?? '');
  };

  const saveIssueNote = (
    issueId: string,
    text = noteDraft(),
  ): Record<string, string> => {
    const trimmed = text.trim();
    const next = { ...issueNotes() };
    if (trimmed) {
      next[issueId] = trimmed;
      setSelectedIds((prev) =>
        prev.includes(issueId) ? prev : [...prev, issueId],
      );
    } else {
      delete next[issueId];
    }
    setIssueNotes(next);
    setEditingNoteId(null);
    setNoteDraft('');
    return next;
  };

  const clearIssueNote = (issueId: string) => {
    setIssueNotes((prev) => {
      if (!(issueId in prev)) return prev;
      const next = { ...prev };
      delete next[issueId];
      return next;
    });
    if (editingNoteId() === issueId) {
      setEditingNoteId(null);
      setNoteDraft('');
    }
  };

  const selectOpenForFix = () => openFixPreview(selectedOpenIssues());

  const openFixPreview = (
    issues: ReviewIssue[],
    notesOverride?: Record<string, string>,
  ) => {
    const openOnly = issues.filter((i) => i.status === 'open');
    if (openOnly.length === 0) return;
    const activeEditingId = editingNoteId();
    const notes =
      notesOverride ??
      (activeEditingId && openOnly.some((i) => i.id === activeEditingId)
        ? saveIssueNote(activeEditingId)
        : issueNotes());
    setFixPreview({
      issueIds: openOnly.map((i) => i.id),
      prompt: buildIssuesFixPrompt(openOnly, notes),
    });
  };

  const submitFixPreview = async () => {
    const id = activeAgentId();
    const preview = fixPreview();
    if (!id || !preview || !preview.prompt.trim() || fixing()) return;
    setFixing(true);
    try {
      const ids = preview.issueIds;
      const prompt = preview.prompt.trim();
      setFixPreview(null);
      setSelectedIds((prev) => prev.filter((x) => !ids.includes(x)));
      setIssueNotes((prev) => {
        const next = { ...prev };
        for (const dispatchedId of ids) delete next[dispatchedId];
        return next;
      });
      await fixIssuesNow(id, ids, prompt);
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
      const groups = new Map<string, ReviewIssue[]>();
      for (const iss of list) {
        const key = `${iss.prRepo}#${iss.prNumber}`;
        const arr = groups.get(key) ?? [];
        arr.push(iss);
        groups.set(key, arr);
      }

      let totalPosted = 0;
      let lastRes: { reviewUrl: string; state: string; count: number } | null =
        null;
      for (const groupIssues of groups.values()) {
        const res = await postIssuesReviewToGitHub(agentId, {
          issueIds: groupIssues.map((i) => i.id),
          event: batchEvent(),
          commentBodies,
        });
        totalPosted += res.count;
        lastRes = res;
      }

      setSelectedIds([]);
      setComposer(null);
      if (lastRes) {
        setLastBatchReview({
          url: lastRes.reviewUrl,
          state: lastRes.state,
          count: totalPosted,
        });
      }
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
    const targetPrefix = () =>
      isMultiTarget() && validTargetNames().has(issue.targetName)
        ? issue.targetName
        : undefined;
    const prBadge = () => {
      const groups = prGroups();
      if (
        selectedPRKey() !== 'all' ||
        groups.length <= 1 ||
        !issue.prRepo ||
        !issue.prNumber
      ) {
        return undefined;
      }
      const multiRepo = groups[0]?.multiRepo ?? false;
      const parts = issue.prRepo.split('/');
      const shortRepo = parts[parts.length - 1] || issue.prRepo;
      return multiRepo ? `${shortRepo}#${issue.prNumber}` : `#${issue.prNumber}`;
    };
    const displayPath = () => formatDisplayPath(issue.filePath, targets());
    return (
      <IssueCard
        issue={issue}
        grouped
        targetPrefix={targetPrefix()}
        prBadge={prBadge()}
        displayPath={displayPath()}
        expanded={isIssueExpanded(issue.id)}
        checked={selectedIds().includes(issue.id)}
        focused={idx() !== undefined && focusedIdx() === idx()}
        canJumpDiff={hasDiffFile(issue)}
        fixing={fixing()}
        locCopied={copiedKey() === `loc:${issue.id}`}
        sugCopied={copiedKey() === `sug:${issue.id}`}
        note={issueNotes()[issue.id]}
        editingNote={editingNoteId() === issue.id}
        noteDraft={editingNoteId() === issue.id ? noteDraft() : ''}
        composer={activeComp()}
        onMountRef={(el) => rowRefs.set(issue.id, el)}
        onFocus={() => {
          const i = idx();
          if (i !== undefined) setFocusedIdx(i);
        }}
        onToggleSelect={() => toggleSelected(issue.id)}
        onToggleExpand={() => toggleExpanded(issue.id)}
        onDismiss={() => dismissIssue(issue.agentId, issue.id)}
        onReopen={() => reopenIssue(issue.agentId, issue.id)}
        onOpenNote={() => openNoteEditor(issue)}
        onUpdateNoteDraft={(val) => setNoteDraft(val)}
        onSaveNote={() => saveIssueNote(issue.id)}
        onSaveAndFixNote={() => {
          const nextNotes = saveIssueNote(issue.id);
          openFixPreview([issue], nextNotes);
        }}
        onCancelNote={() => {
          setEditingNoteId(null);
          setNoteDraft('');
        }}
        onClearNote={() => clearIssueNote(issue.id)}
        onQueue={() => queueIssueAsComment(issue, issueNotes()[issue.id])}
        onFix={() => openFixPreview([issue])}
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
      {/* PR Context / Selector Strip (shown only when PR-linked issues exist) */}
      <Show when={prGroups().length > 0}>
        <div class="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface/80 px-3 py-1.5 text-xs">
          <Show
            when={prGroups().length > 1}
            fallback={
              <Show when={activePRGroup()}>
                {(pr) => (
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
                    <IconExternal class="h-3 w-3 shrink-0 text-fg-subtle" />
                  </a>
                )}
              </Show>
            }
          >
            <div class="no-scrollbar flex items-center gap-1 overflow-x-auto min-w-0">
              <button
                type="button"
                onClick={() => setSelectedPRKey('all')}
                class={`shrink-0 rounded px-2 py-0.5 transition cursor-pointer ${
                  selectedPRKey() === 'all'
                    ? 'bg-surface-2 text-fg font-medium'
                    : 'text-fg-subtle hover:text-fg-muted'
                }`}
              >
                All ({prBannerTotals().total})
              </button>
              <For each={prGroups()}>
                {(grp) => {
                  const isSelected = () => selectedPRKey() === grp.key;
                  const label = () =>
                    grp.multiRepo
                      ? `${grp.shortRepo}#${grp.number}`
                      : `#${grp.number}`;
                  return (
                    <button
                      type="button"
                      onClick={() => setSelectedPRKey(grp.key)}
                      title={`${grp.repo} #${grp.number}`}
                      class={`inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 font-mono-code transition cursor-pointer ${
                        isSelected()
                          ? 'bg-surface-2 text-fg font-medium'
                          : 'text-fg-subtle hover:text-fg-muted'
                      }`}
                    >
                      <span>{label()}</span>
                      <span class="text-fg-subtle tabular-nums">
                        ({grp.openCount})
                      </span>
                    </button>
                  );
                }}
              </For>
            </div>
          </Show>

          <div class="flex items-center gap-2 shrink-0">
            <Show when={prGroups().length > 1 && activePRGroup()}>
              {(pr) => (
                <a
                  href={pr().url}
                  target="_blank"
                  rel="noreferrer"
                  title={`Open ${pr().repo} #${pr().number} on GitHub`}
                  class="inline-flex items-center gap-1 text-2xs text-fg-muted hover:text-fg transition"
                >
                  <span>GitHub</span>
                  <IconExternal class="h-3 w-3" />
                </a>
              )}
            </Show>
            <span class="font-mono-code text-2xs text-fg-subtle tabular-nums">
              {activePRGroup()?.posted ?? prBannerTotals().posted}/
              {activePRGroup()?.total ?? prBannerTotals().total} posted
            </span>
          </div>
        </div>
      </Show>

      {/* Clean Single Status & View Filter Bar */}
      <div class="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5 text-xs">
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

        <button
          type="button"
          aria-pressed={expandAll()}
          onClick={toggleExpandAll}
          title={expandAll() ? 'Collapse all issue details' : 'Expand all issue details'}
          class={`rounded border px-2 py-0.5 transition cursor-pointer ${
            expandAll()
              ? 'border-border-strong bg-surface-2 text-fg font-medium'
              : 'border-border bg-canvas text-fg-subtle hover:text-fg-muted'
          }`}
        >
          {expandAll() ? 'Collapse all' : 'Expand all'}
        </button>
      </div>

      {/* Issue List */}
      <div class="flex-1 overflow-y-auto select-text">
        <Show
          when={visibleIssues().length > 0}
          fallback={
            <div class="flex h-full flex-col items-center justify-center gap-2 p-8 text-center">
              <IconAlertCircle class="h-5 w-5 text-fg-subtle" />
              <div class="max-w-xs space-y-1">
                <p class="text-xs font-medium text-fg">
                  {activeIssues().length === 0
                    ? 'No review issues raised yet'
                    : 'No matching issues'}
                </p>
                <p class="text-xs leading-relaxed text-fg-subtle">
                  {activeIssues().length === 0
                    ? 'Ask Claude to review your code, changes, or a PR to triage findings here.'
                    : 'Switch status filter above to inspect other findings.'}
                </p>
              </div>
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
                  <div class="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-border bg-surface/95 backdrop-blur-xs px-3 py-1.5 text-xs">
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
                      <span class="font-mono-code text-2xs font-semibold uppercase tracking-wide text-fg">
                        {meta().label}
                      </span>
                      <span class="font-mono-code text-2xs text-fg-subtle tabular-nums">
                        ({group.items.length})
                      </span>
                    </button>

                    <Show when={openInGroup().length > 0}>
                      <button
                        type="button"
                        onClick={() => selectSeverityOpen(group.severity)}
                        class="rounded px-1.5 py-0.5 text-2xs font-medium text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer tabular-nums"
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
      </div>

      {/* Batch review feedback / error banner */}
      <Show when={batchError()}>
        <div class="flex shrink-0 items-center justify-between gap-2 border-t border-danger-border bg-danger-bg px-3 py-1.5 text-xs text-danger">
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
          <div class="flex shrink-0 items-center justify-between gap-2 border-t border-ok-border bg-ok-bg px-3 py-1.5 text-xs text-ok">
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

      {/* C6: Prompt Preview Dock before dispatching Fix to agent */}
      <Show when={fixPreview()}>
        {(preview) => (
          <div class="shrink-0 border-t border-border-strong bg-surface p-3 space-y-2">
            <div class="flex items-center justify-between gap-2 text-xs">
              <span class="font-medium text-fg">
                Preview prompt for agent ({preview().issueIds.length} issue
                {preview().issueIds.length === 1 ? '' : 's'})
              </span>
              <button
                type="button"
                aria-label="Close prompt preview"
                onClick={() => setFixPreview(null)}
                class="rounded p-0.5 text-fg-subtle hover:bg-surface-2 hover:text-fg cursor-pointer"
              >
                <IconX class="h-3.5 w-3.5" />
              </button>
            </div>
            <textarea
              rows={5}
              autofocus
              value={preview().prompt}
              onInput={(e) =>
                setFixPreview({ ...preview(), prompt: e.currentTarget.value })
              }
              onKeyDown={(e) => {
                if (e.key === 'Escape') {
                  setFixPreview(null);
                } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  void submitFixPreview();
                }
              }}
              class="w-full resize-y rounded border border-border bg-canvas px-2.5 py-1.5 font-mono-code text-sm leading-relaxed text-fg focus:border-border-strong focus:outline-none"
            />
            <div class="flex items-center justify-between gap-2">
              <span class="font-mono-code text-2xs text-fg-subtle">
                Ctrl+Enter to send
              </span>
              <div class="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setFixPreview(null)}
                  class="rounded px-2 py-1 text-xs text-fg-muted hover:text-fg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={fixing() || !preview().prompt.trim()}
                  onClick={() => void submitFixPreview()}
                  class="inline-flex items-center gap-1.5 rounded bg-primary-bg hover:bg-primary-hover disabled:opacity-40 px-2.5 py-1 text-xs font-semibold text-primary-fg transition cursor-pointer"
                >
                  <IconSend class="h-3 w-3" />
                  <span>{fixing() ? 'Sending...' : 'Send to agent'}</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </Show>

      {/* Selection-only sticky bottom action footer */}
      <Show when={selectedIds().length > 0}>
        <div class="flex flex-wrap shrink-0 items-center justify-between gap-2 border-t border-border bg-surface px-3 py-2">
          <div class="flex items-center gap-2.5 text-xs">
            <span class="text-fg-subtle tabular-nums">
              {selectedIds().length} selected
            </span>
            <button
              type="button"
              onClick={() => setSelectedIds([])}
              class="text-fg-muted hover:text-fg underline underline-offset-2 cursor-pointer"
            >
              Clear
            </button>
          </div>

          <div class="flex items-center gap-1.5">
            <Show when={selectedPostablePRIssues().length > 0}>
              <div
                role="group"
                aria-label="GitHub review mode"
                class="inline-flex items-center rounded border border-border bg-canvas p-0.5 text-2xs"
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
                class="inline-flex items-center gap-1.5 rounded border border-info-border bg-info-bg hover:brightness-110 disabled:opacity-40 px-2.5 py-1 text-xs font-medium text-info transition cursor-pointer"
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
              onClick={selectOpenForFix}
              class="inline-flex items-center gap-1.5 rounded bg-primary-bg hover:bg-primary-hover disabled:bg-surface-2 disabled:text-fg-subtle disabled:border disabled:border-border px-2.5 py-1 text-xs font-medium text-primary-fg transition cursor-pointer"
            >
              <IconSend class="h-3 w-3" />
              <span>
                {fixing()
                  ? 'Sending...'
                  : `Fix Selected (${selectedOpenIssues().length})`}
              </span>
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
}
