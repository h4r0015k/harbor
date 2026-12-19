import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';
import { isFileInPlan, isTypingContext } from '../lib/format';
import { useDismissible } from '../lib/useDismissible';
import type {
  DiffFile,
  DiffLine,
  DraftComment,
  IssueSeverity,
  ReviewIssue,
} from '../types';
import {
  activeAgent,
  activeAgentId,
  activeDiffs,
  activeDiffUpdatedLabel,
  activeDraftComments,
  activeIssues,
  activePlan,
  addDraftComment,
  clearActiveDraftComments,
  diffFileKey,
  diffMode,
  diffViewStyle,
  discardDiffFile,
  dismissIssue,
  fixIssuesNow,
  getFileReviewState,
  isFileViewed,
  jumpTarget,
  jumpToDiffLocation,
  loadSingleFileDiff,
  markFileViewed,
  queueIssueAsComment,
  removeDraftComment,
  reviewSize,
  reviewTab,
  sendDraftCommentsToAgent,
  sendImmediateFeedback,
  setJumpTarget,
  toggleFileViewed,
} from '../store/harborStore';
import {
  FILE_STATUS_META,
  ISSUE_SEVERITY_META,
  ISSUE_SEVERITY_RANK,
} from './AgentMeta';
import { type ActiveLineTarget, DiffFileCard } from './DiffFileCard';
import {
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconSidebar,
} from './Icons';
import { DiffFileChecklistPopover } from './diff/DiffFileChecklistPopover';
import { DiffFileRail } from './diff/DiffFileRail';
import { DiffReviewDock } from './diff/DiffReviewDock';

export function LocalDiffView() {
  const [viewLayout, setViewLayout] = createSignal<'step' | 'all'>('step');
  const [selectedTargetId, setSelectedTargetId] = createSignal<'all' | string>(
    'all',
  );
  const [currentIndex, setCurrentIndex] = createSignal(0);
  const [fileMenuOpen, setFileMenuOpen] = createSignal(false);
  const [lineTarget, setLineTarget] = createSignal<ActiveLineTarget | null>(
    null,
  );
  const [lineNote, setLineNote] = createSignal('');
  const [changeNotes, setChangeNotes] = createSignal<Record<string, string>>(
    {},
  );
  const [dockNoteFocused, setDockNoteFocused] = createSignal(false);
  const [queueOpen, setQueueOpen] = createSignal(false);
  const [sending, setSending] = createSignal(false);
  const [highlightedLineKey, setHighlightedLineKey] = createSignal<
    string | null
  >(null);
  const [collapsedFiles, setCollapsedFiles] = createSignal<
    Record<string, boolean>
  >({});
  const [fileFilter, setFileFilter] = createSignal('');
  const [railOpen, setRailOpen] = createSignal(true);
  const [wrapLines, setWrapLines] = createSignal(true);
  const [offPlanOnly, setOffPlanOnly] = createSignal(false);
  const [mustReviewOnly, setMustReviewOnly] = createSignal(false);

  let scrollContainerRef: HTMLDivElement | undefined;

  createEffect(() => {
    activeAgentId();
    setSelectedTargetId('all');
    setOffPlanOnly(false);
    setMustReviewOnly(false);
    setQueueOpen(false);
    setFileMenuOpen(false);
    setHighlightedLineKey(null);
    setCollapsedFiles({});
    setFileFilter('');
  });

  createEffect(() => {
    if (!fileMenuOpen()) {
      setFileFilter('');
    }
  });

  let suppressFilterReset = false;

  createEffect(() => {
    activeAgentId();
    diffMode();
    selectedTargetId();
    offPlanOnly();
    mustReviewOnly();
    if (suppressFilterReset) return;
    setCurrentIndex(0);
    setLineTarget(null);
  });

  useDismissible(
    () => fileMenuOpen(),
    () => '[data-file-menu]',
    () => setFileMenuOpen(false),
  );

  const agentTargets = createMemo(() => activeAgent()?.targets ?? []);
  const isMultiTarget = createMemo(() => agentTargets().length > 1);

  const offPlanKeys = createMemo(() => {
    const plan = activePlan();
    const keys = new Set<string>();
    for (const f of activeDiffs()) {
      if (!isFileInPlan(f, plan)) {
        keys.add(diffFileKey(f.targetId, f.path));
      }
    }
    return keys;
  });

  const mustReviewCount = createMemo(
    () => activeDiffs().filter((f) => f.mustReview).length,
  );

  const filteredDiffs = createMemo<DiffFile[]>(() => {
    const scope = selectedTargetId();
    const onlyOffPlan = offPlanOnly() && offPlanKeys().size > 0;
    const onlyMustReview = mustReviewOnly() && mustReviewCount() > 0;
    const offSet = offPlanKeys();
    return activeDiffs().filter((f) => {
      if (scope !== 'all' && f.targetId !== scope) return false;
      if (onlyOffPlan && !offSet.has(diffFileKey(f.targetId, f.path))) {
        return false;
      }
      if (onlyMustReview && !f.mustReview) {
        return false;
      }
      return true;
    });
  });

  createEffect(() => {
    const len = filteredDiffs().length;
    if (len > 0 && currentIndex() >= len) {
      setCurrentIndex(len - 1);
    }
  });

  const isFileCollapsed = (key: string) => Boolean(collapsedFiles()[key]);

  const toggleFileCollapsed = (key: string) => {
    setCollapsedFiles((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const expandFile = (key: string) => {
    setCollapsedFiles((prev) => (prev[key] ? { ...prev, [key]: false } : prev));
  };

  const allFilesCollapsed = createMemo(() => {
    const list = filteredDiffs();
    return (
      list.length > 0 &&
      list.every((f) => isFileCollapsed(diffFileKey(f.targetId, f.path)))
    );
  });

  const toggleAllCollapsed = () => {
    const list = filteredDiffs();
    if (allFilesCollapsed()) {
      setCollapsedFiles({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const f of list) {
      next[diffFileKey(f.targetId, f.path)] = true;
    }
    setCollapsedFiles(next);
  };

  const activeFile = createMemo<DiffFile | undefined>(() => {
    const files = filteredDiffs();
    if (files.length === 0) return undefined;
    return files[Math.min(currentIndex(), files.length - 1)];
  });

  // React to jumpToDiffLocation() from Issues, Plan, or current file bar
  createEffect(() => {
    const target = jumpTarget();
    if (!target) return;

    suppressFilterReset = true;
    setSelectedTargetId('all');
    setOffPlanOnly(false);
    setMustReviewOnly(false);
    queueMicrotask(() => {
      suppressFilterReset = false;
    });

    const files = activeDiffs();
    let idx = files.findIndex(
      (f) => f.targetId === target.targetId && f.path === target.filePath,
    );
    if (idx === -1) {
      idx = files.findIndex(
        (f) =>
          f.targetId === target.targetId &&
          (f.path.endsWith('/' + target.filePath) ||
            target.filePath.endsWith('/' + f.path)),
      );
    }
    if (idx !== -1) {
      const matched = files[idx];
      setCurrentIndex(idx);
      const compositeKey = diffFileKey(matched.targetId, matched.path);
      if (viewLayout() === 'all') {
        expandFile(compositeKey);
      }
      if (target.lineNumber !== undefined) {
        const lineKey = `${compositeKey}:new:${target.lineNumber}`;
        setHighlightedLineKey(lineKey);
        setTimeout(() => {
          if (highlightedLineKey() === lineKey) {
            setHighlightedLineKey(null);
          }
        }, 2200);
      }

      queueMicrotask(() => {
        if (!scrollContainerRef) return;
        const selector =
          target.lineNumber !== undefined
            ? `[data-line-key="${CSS.escape(`${compositeKey}:new:${target.lineNumber}`)}"]`
            : `[data-file-key="${CSS.escape(compositeKey)}"]`;
        const el =
          scrollContainerRef.querySelector(selector) ??
          scrollContainerRef.querySelector(
            `[data-file-key="${CSS.escape(compositeKey)}"]`,
          );
        el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      });
    }
    setJumpTarget(null);
  });

  const commentIndex = createMemo(() => {
    const countByFile = new Map<string, number>();
    const changeMsgsByFile = new Map<string, DraftComment[]>();
    const lineCommentsByKey = new Map<string, DraftComment[]>();

    for (const c of activeDraftComments()) {
      const fKey = diffFileKey(c.targetId, c.filePath);
      countByFile.set(fKey, (countByFile.get(fKey) ?? 0) + 1);

      if (c.lineNumber === undefined) {
        const list = changeMsgsByFile.get(fKey) ?? [];
        list.push(c);
        changeMsgsByFile.set(fKey, list);
      } else {
        const lKey = `${fKey}:${c.side ?? 'new'}:${c.lineNumber}`;
        const list = lineCommentsByKey.get(lKey) ?? [];
        list.push(c);
        lineCommentsByKey.set(lKey, list);
      }
    }

    return { countByFile, changeMsgsByFile, lineCommentsByKey };
  });

  const issueIndex = createMemo(() => {
    const byLineKey = new Map<string, ReviewIssue[]>();
    const openByFile = new Map<string, ReviewIssue[]>();
    const openSeverityByFile = new Map<string, IssueSeverity>();

    for (const iss of activeIssues()) {
      const fKey = diffFileKey(iss.targetId, iss.filePath);
      const lKey = `${fKey}:new:${iss.lineNumber}`;
      const list = byLineKey.get(lKey) ?? [];
      list.push(iss);
      byLineKey.set(lKey, list);

      if (iss.status === 'open') {
        const fileList = openByFile.get(fKey) ?? [];
        fileList.push(iss);
        openByFile.set(fKey, fileList);

        const prev = openSeverityByFile.get(fKey);
        if (
          !prev ||
          ISSUE_SEVERITY_RANK[iss.severity] < ISSUE_SEVERITY_RANK[prev]
        ) {
          openSeverityByFile.set(fKey, iss.severity);
        }
      }
    }

    return { byLineKey, openByFile, openSeverityByFile };
  });

  const activeFileOpenIssues = createMemo<ReviewIssue[]>(() => {
    const file = activeFile();
    if (!file) return [];
    return (
      issueIndex().openByFile.get(diffFileKey(file.targetId, file.path)) ?? []
    );
  });

  const totals = createMemo(() => {
    let adds = 0;
    let dels = 0;
    for (const file of filteredDiffs()) {
      adds += file.additions;
      dels += file.deletions;
    }
    return { adds, dels, files: filteredDiffs().length };
  });

  const viewedCount = createMemo(() => {
    const id = activeAgentId();
    if (!id) return 0;
    return filteredDiffs().filter((f) => isFileViewed(id, f.targetId, f.path))
      .length;
  });

  const outdatedCount = createMemo(() => {
    const id = activeAgentId();
    if (!id) return 0;
    return filteredDiffs().filter(
      (f) => getFileReviewState(id, f) === 'outdated',
    ).length;
  });

  const unreviewedCount = createMemo(
    () => Math.max(0, totals().files - viewedCount()),
  );

  const showFileRail = createMemo(
    () => reviewSize() !== 'normal' && railOpen() && activeDiffs().length > 1,
  );

  const railGroups = createMemo(() => {
    const q = fileFilter().trim().toLowerCase();
    const groups: {
      targetId: string;
      targetName: string;
      targetBranch?: string;
      items: { file: DiffFile; index: number }[];
    }[] = [];
    const byTarget = new Map<string, number>();

    filteredDiffs().forEach((file, index) => {
      if (q && !file.path.toLowerCase().includes(q)) return;
      let gIdx = byTarget.get(file.targetId);
      if (gIdx === undefined) {
        gIdx = groups.length;
        byTarget.set(file.targetId, gIdx);
        groups.push({
          targetId: file.targetId,
          targetName: file.targetName,
          targetBranch: file.targetBranch,
          items: [],
        });
      }
      groups[gIdx].items.push({ file, index });
    });

    return groups;
  });

  onMount(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.metaKey ||
        e.ctrlKey ||
        e.altKey ||
        reviewTab() !== 'local' ||
        isTypingContext(e.target)
      ) {
        return;
      }
      if (e.key === '\\' && activeDiffs().length > 1) {
        e.preventDefault();
        setRailOpen((v) => !v);
        return;
      }
      const list = filteredDiffs();
      if (list.length === 0) return;
      if (e.key === 'j') {
        e.preventDefault();
        goToChange(currentIndex() + 1);
      } else if (e.key === 'k') {
        e.preventDefault();
        goToChange(currentIndex() - 1);
      } else if (e.key === 'n') {
        const file = activeFile();
        if (file) {
          e.preventDefault();
          advanceToNextUnreviewed(file);
        }
      } else if (e.key === 'v') {
        const file = activeFile();
        const id = activeAgentId();
        if (file && id) {
          e.preventDefault();
          toggleFileViewed(id, file.targetId, file.path);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown));
  });

  const progressPercent = createMemo(() => {
    const total = totals().files;
    if (total === 0) return 0;
    return Math.round((viewedCount() / total) * 100);
  });

  const visibleFiles = createMemo<DiffFile[]>(() => {
    const files = filteredDiffs();
    if (files.length === 0) return [];
    if (viewLayout() === 'all') return files;
    const clamped = Math.min(currentIndex(), files.length - 1);
    return [files[clamped]];
  });

  const goToChange = (index: number) => {
    const files = filteredDiffs();
    if (files.length === 0) return;
    const bounded = Math.max(0, Math.min(files.length - 1, index));
    setCurrentIndex(bounded);
    setLineTarget(null);

    if (viewLayout() === 'all' && scrollContainerRef) {
      const targetFile = files[bounded];
      const compositeKey = diffFileKey(targetFile.targetId, targetFile.path);
      expandFile(compositeKey);
      const container = scrollContainerRef;
      queueMicrotask(() => {
        const el = container.querySelector(
          `[data-file-key="${CSS.escape(compositeKey)}"]`,
        );
        el?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      });
    } else if (scrollContainerRef) {
      scrollContainerRef.scrollTop = 0;
    }
  };

  const advanceToNextUnreviewed = (currentFile: DiffFile) => {
    const agentId = activeAgentId();
    if (!agentId) return;
    markFileViewed(agentId, currentFile.targetId, currentFile.path);

    const files = filteredDiffs();
    const cur = currentIndex();
    for (let offset = 1; offset <= files.length; offset++) {
      const idx = (cur + offset) % files.length;
      const cand = files[idx];
      if (!isFileViewed(agentId, cand.targetId, cand.path)) {
        goToChange(idx);
        return;
      }
    }
    if (cur < files.length - 1) {
      goToChange(cur + 1);
    }
  };

  const openLineComposer = (file: DiffFile, line: DiffLine) => {
    const side: 'new' | 'old' = line.type === 'del' ? 'old' : 'new';
    const lineNumber =
      side === 'old' ? (line.oldLine ?? 0) : (line.newLine ?? line.oldLine ?? 0);

    setLineTarget({
      targetId: file.targetId,
      targetName: file.targetName,
      filePath: file.path,
      lineNumber,
      side,
      codeSnippet: line.content,
    });
    setLineNote('');
  };

  const saveLineComment = () => {
    const target = lineTarget();
    const agentId = activeAgentId();
    if (!target || !agentId || !lineNote().trim()) return;

    addDraftComment({
      agentId,
      targetId: target.targetId,
      targetName: target.targetName,
      filePath: target.filePath,
      lineNumber: target.lineNumber,
      side: target.side,
      codeSnippet: target.codeSnippet,
      body: lineNote(),
    });
    setLineTarget(null);
    setLineNote('');
  };

  const setDraftChangeNote = (compositeKey: string, value: string) => {
    setChangeNotes((prev) => ({ ...prev, [compositeKey]: value }));
  };

  const queueChangeMessage = (file: DiffFile, advanceAfter: boolean) => {
    const agentId = activeAgentId();
    const key = diffFileKey(file.targetId, file.path);
    const text = (changeNotes()[key] ?? '').trim();
    if (!agentId) return;

    if (text) {
      addDraftComment({
        agentId,
        targetId: file.targetId,
        targetName: file.targetName,
        filePath: file.path,
        body: text,
      });
      setDraftChangeNote(key, '');
    }

    if (advanceAfter) {
      advanceToNextUnreviewed(file);
    } else {
      markFileViewed(agentId, file.targetId, file.path);
    }
  };

  const sendOnlyThisChangeMessage = async (file: DiffFile) => {
    const agentId = activeAgentId();
    const key = diffFileKey(file.targetId, file.path);
    const text = (changeNotes()[key] ?? '').trim();
    if (!agentId || !text || sending()) return;

    setSending(true);
    try {
      setDraftChangeNote(key, '');
      markFileViewed(agentId, file.targetId, file.path);
      await sendImmediateFeedback(agentId, {
        source: 'local_diff',
        targetId: file.targetId,
        targetName: file.targetName,
        filePath: file.path,
        body: text,
      });
    } finally {
      setSending(false);
    }
  };

  const handleFixInlineIssue = async (issue: ReviewIssue) => {
    if (sending()) return;
    setSending(true);
    try {
      await fixIssuesNow(issue.agentId, [issue.id]);
    } finally {
      setSending(false);
    }
  };

  const handleSendAll = async () => {
    if (sending() || activeDraftComments().length === 0) return;
    setSending(true);
    try {
      setQueueOpen(false);
      await sendDraftCommentsToAgent();
    } finally {
      setSending(false);
    }
  };

  const activeFileViewed = () => {
    const id = activeAgentId();
    const file = activeFile();
    return id && file ? isFileViewed(id, file.targetId, file.path) : false;
  };

  const activeFileReviewState = () => {
    const id = activeAgentId();
    const file = activeFile();
    return id && file ? getFileReviewState(id, file) : 'unreviewed';
  };

  const activeDockNote = () => {
    const file = activeFile();
    return file ? (changeNotes()[diffFileKey(file.targetId, file.path)] ?? '') : '';
  };

  const expandDockNote = () =>
    dockNoteFocused() || activeDockNote().trim().length > 0;

  return (
    <div class="flex h-full flex-col min-h-0 bg-canvas">
      {/* Bar 2: Single Integrated File & Traversal Navigator (36px) */}
      <div class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-canvas px-3">
        {/* Left: Readiness Summary (All mode) or Clickable File Checklist Trigger (Step mode) */}
        <div class="relative flex items-center gap-2 min-w-0 flex-1" data-file-menu>
          <Show
            when={viewLayout() === 'step'}
            fallback={
              <Show
                when={filteredDiffs().length > 0}
                fallback={
                  <span class="text-xs text-fg-subtle">
                    No {diffMode() === 'working' ? 'uncommitted' : 'branch'} changes
                  </span>
                }
              >
                <div class="flex items-center gap-2 min-w-0">
                  <Show when={!showFileRail()}>
                    <button
                      type="button"
                      aria-label="Open changed files checklist"
                      aria-haspopup="menu"
                      aria-expanded={fileMenuOpen()}
                      onClick={() => setFileMenuOpen((v) => !v)}
                      class="inline-flex items-center gap-1 rounded border border-border bg-surface px-2 py-0.5 text-xs font-medium text-fg hover:border-border-strong transition cursor-pointer"
                    >
                      <span>{totals().files} files</span>
                      <IconChevronDown class="h-3 w-3 text-fg-subtle" />
                    </button>
                  </Show>
                  <Show when={showFileRail()}>
                    <span class="text-xs font-medium text-fg tabular-nums">
                      {totals().files} {totals().files === 1 ? 'file' : 'files'}
                    </span>
                  </Show>
                  <Show
                    when={outdatedCount() > 0}
                    fallback={
                      <Show
                        when={unreviewedCount() > 0}
                        fallback={
                          <span class="inline-flex items-center gap-1 rounded border border-ok-border bg-ok-bg px-1.5 py-0.5 text-2xs font-medium text-ok">
                            <IconCheck class="h-3 w-3" />
                            <span>All reviewed</span>
                          </span>
                        }
                      >
                        <span class="rounded border border-border bg-surface px-1.5 py-0.5 text-2xs text-fg-muted tabular-nums">
                          {unreviewedCount()} to review
                        </span>
                      </Show>
                    }
                  >
                    <span class="rounded border border-warn-border bg-warn-bg px-1.5 py-0.5 text-2xs font-medium text-warn tabular-nums">
                      {outdatedCount()} updated
                    </span>
                  </Show>
                </div>
              </Show>
            }
          >
            <Show
              when={activeFile()}
              fallback={
                <span class="text-xs text-fg-subtle">
                  No {diffMode() === 'working' ? 'uncommitted' : 'branch'} changes
                </span>
              }
            >
              {(file) => {
                const fKey = () => diffFileKey(file().targetId, file().path);
                const statusMeta = () => FILE_STATUS_META[file().status];
                const openSev = () => issueIndex().openSeverityByFile.get(fKey());
                const fileIssues = () => activeFileOpenIssues();

                return (
                  <>
                    <button
                      type="button"
                      aria-label="Open changed files checklist"
                      aria-haspopup="menu"
                      aria-expanded={fileMenuOpen()}
                      onClick={() => setFileMenuOpen((v) => !v)}
                      title={
                        isMultiTarget()
                          ? `${file().targetName} / ${file().path}`
                          : file().path
                      }
                      class="inline-flex min-w-0 max-w-full items-center gap-1.5 overflow-hidden rounded px-1.5 py-1 hover:bg-surface-2 transition cursor-pointer"
                    >
                      <span
                        class={`font-mono-code text-xs font-semibold shrink-0 ${statusMeta().textClass}`}
                      >
                        {statusMeta().label}
                      </span>
                      <Show when={openSev()}>
                        {(sev) => (
                          <span
                            class={`h-1.5 w-1.5 shrink-0 rounded-full ${ISSUE_SEVERITY_META[sev()].dot}`}
                          />
                        )}
                      </Show>
                      <Show when={isMultiTarget() && reviewSize() !== 'normal'}>
                        <span class="max-w-[120px] truncate font-mono-code text-xs text-fg-subtle">
                          {file().targetName} /
                        </span>
                      </Show>
                      <span class="min-w-0 truncate font-mono-code text-xs text-fg">
                        {file().path}
                      </span>
                      <IconChevronDown class="h-3 w-3 shrink-0 text-fg-subtle" />
                    </button>

                  <Show when={reviewSize() !== 'normal' && offPlanKeys().has(fKey())}>
                    <span
                      title="File not listed in current plan steps"
                      class="hidden sm:inline-flex shrink-0 rounded border border-border bg-surface px-1.5 py-0.5 font-mono-code text-2xs text-fg-subtle"
                    >
                      off-plan
                    </span>
                  </Show>

                  <Show when={fileIssues().length > 0 && openSev()}>
                    {(sev) => {
                      const first = () => fileIssues()[0];
                      return (
                        <button
                          type="button"
                          onClick={() =>
                            jumpToDiffLocation(
                              first().targetId,
                              first().filePath,
                              first().lineNumber,
                            )
                          }
                          title="Jump to first open issue in this file"
                          class={`hidden sm:inline-flex shrink-0 items-center gap-1 rounded border px-1.5 py-0.5 text-2xs font-medium transition cursor-pointer ${
                            sev() === 'critical' || sev() === 'high'
                              ? 'border-danger-border bg-danger-bg text-danger'
                              : sev() === 'medium'
                                ? 'border-warn-border bg-warn-bg text-warn'
                                : 'border-info-border bg-info-bg text-info'
                          }`}
                        >
                          <span>
                            {fileIssues().length} issue
                            {fileIssues().length > 1 ? 's' : ''}
                          </span>
                        </button>
                      );
                    }}
                  </Show>
                </>
              );
            }}
          </Show>
          </Show>

          {/* File Tree Checklist Popover */}
          <Show when={fileMenuOpen()}>
            <DiffFileChecklistPopover
              isMultiTarget={isMultiTarget()}
              selectedTargetId={selectedTargetId()}
              agentTargets={agentTargets()}
              allDiffs={activeDiffs()}
              filteredDiffs={filteredDiffs()}
              fileFilter={fileFilter()}
              currentIndex={currentIndex()}
              countByFile={commentIndex().countByFile}
              openSeverityByFile={issueIndex().openSeverityByFile}
              onSelectTarget={setSelectedTargetId}
              onFileFilterInput={setFileFilter}
              onSelectFile={(index) => {
                goToChange(index);
                setFileMenuOpen(false);
              }}
            />
          </Show>
        </div>

        {/* Right: Stats, Viewed toggle, Stepper, Rail, Collapse, Step/All */}
        <div class="flex items-center gap-1.5 shrink-0">
          <Show when={activeDiffUpdatedLabel()}>
            {(label) => (
              <span
                title={label()}
                class="hidden xl:inline-flex items-center gap-1 text-2xs text-ok"
              >
                <span class="h-1.5 w-1.5 rounded-full bg-ok" />
                <span>Updated</span>
              </span>
            )}
          </Show>

          <Show
            when={viewLayout() === 'step' && activeFile()}
            fallback={
              <div class="flex items-center gap-1 font-mono-code tabular-nums text-xs">
                <span class="text-ok">+{totals().adds}</span>
                <span class="text-danger">-{totals().dels}</span>
              </div>
            }
          >
            {(file) => (
              <>
                <div class="flex items-center gap-1 font-mono-code tabular-nums text-xs">
                  <span class="text-ok">+{file().additions}</span>
                  <span class="text-danger">-{file().deletions}</span>
                </div>
                <Show when={activeFileReviewState() === 'outdated'}>
                  <span
                    title="Changed since you last marked this file viewed"
                    class="rounded border border-warn-border bg-warn-bg px-1.5 py-0.5 text-2xs font-medium text-warn"
                  >
                    changed
                  </span>
                </Show>
                <button
                  type="button"
                  aria-pressed={activeFileViewed()}
                  title="Mark file viewed (v)"
                  onClick={() => {
                    const id = activeAgentId();
                    if (id) toggleFileViewed(id, file().targetId, file().path);
                  }}
                  class={`inline-flex shrink-0 whitespace-nowrap items-center gap-1 rounded border px-2 py-0.5 text-xs transition cursor-pointer ${
                    activeFileViewed()
                      ? 'border-ok-border bg-ok-bg text-ok'
                      : activeFileReviewState() === 'outdated'
                        ? 'border-warn-border bg-warn-bg text-warn hover:brightness-110'
                        : 'border-border bg-surface text-fg-muted hover:text-fg'
                  }`}
                >
                  <IconCheck class="h-3 w-3" />
                  <span>
                    {activeFileViewed()
                      ? 'Viewed'
                      : activeFileReviewState() === 'outdated'
                        ? 'Re-verify'
                        : 'Mark viewed'}
                  </span>
                </button>
              </>
            )}
          </Show>

          <Show when={filteredDiffs().length > 1 && viewLayout() === 'step'}>
            <div class="flex items-center gap-0.5 rounded border border-border bg-surface px-1 py-0.5">
              <button
                type="button"
                aria-label="Previous change"
                title="Previous change (k)"
                disabled={currentIndex() === 0}
                onClick={() => goToChange(currentIndex() - 1)}
                class="rounded p-0.5 text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-30 cursor-pointer"
              >
                <IconChevronLeft class="h-3 w-3" />
              </button>
              <span class="px-1 font-mono-code tabular-nums text-xs text-fg-muted">
                {currentIndex() + 1}/{filteredDiffs().length}
              </span>
              <button
                type="button"
                aria-label="Next change"
                title="Next change (j)"
                disabled={currentIndex() >= filteredDiffs().length - 1}
                onClick={() => goToChange(currentIndex() + 1)}
                class="rounded p-0.5 text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-30 cursor-pointer"
              >
                <IconChevronRight class="h-3 w-3" />
              </button>
            </div>
          </Show>

          <Show when={mustReviewCount() > 0}>
            <button
              type="button"
              aria-pressed={mustReviewOnly()}
              onClick={() => setMustReviewOnly((v) => !v)}
              title="Show only complex or critical files flagged by Claude for careful review"
              class={`rounded border px-1.5 py-0.5 text-xs transition cursor-pointer ${
                mustReviewOnly()
                  ? 'border-warn-border bg-warn-bg text-warn font-medium'
                  : 'border-warn-border/45 bg-warn-bg/35 text-warn hover:bg-warn-bg/60'
              }`}
            >
              Must review ({mustReviewCount()})
            </button>
          </Show>

          <Show when={offPlanKeys().size > 0}>
            <button
              type="button"
              aria-pressed={offPlanOnly()}
              onClick={() => setOffPlanOnly((v) => !v)}
              title="Show only files not listed in current plan steps"
              class={`rounded px-1.5 py-0.5 text-xs transition cursor-pointer ${
                offPlanOnly()
                  ? 'bg-warn-bg text-warn border border-warn-border font-medium'
                  : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
              }`}
            >
              Off-plan ({offPlanKeys().size})
            </button>
          </Show>

          <button
            type="button"
            aria-pressed={wrapLines()}
            onClick={() => setWrapLines((v) => !v)}
            title="Toggle line soft-wrapping"
            class={`rounded px-1.5 py-0.5 text-xs transition cursor-pointer ${
              wrapLines()
                ? 'bg-surface-2 text-fg'
                : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
            }`}
          >
            Wrap
          </button>

          <Show when={reviewSize() !== 'normal' && activeDiffs().length > 1}>
            <button
              type="button"
              aria-label="Toggle file list rail"
              aria-pressed={showFileRail()}
              title="Toggle file list rail (\)"
              onClick={() => setRailOpen((v) => !v)}
              class={`rounded p-1 transition cursor-pointer ${
                showFileRail()
                  ? 'bg-surface-2 text-fg'
                  : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
              }`}
            >
              <IconSidebar class="h-3.5 w-3.5" />
            </button>
          </Show>

          <Show when={viewLayout() === 'all' && filteredDiffs().length > 0}>
            <button
              type="button"
              onClick={toggleAllCollapsed}
              title={
                allFilesCollapsed()
                  ? 'Expand all file diffs'
                  : 'Collapse all file diffs into accordion headers'
              }
              class="rounded px-1.5 py-0.5 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
            >
              {allFilesCollapsed() ? 'Expand all' : 'Collapse all'}
            </button>
          </Show>

          <button
            type="button"
            onClick={() =>
              setViewLayout((v) => (v === 'step' ? 'all' : 'step'))
            }
            title={
              viewLayout() === 'step'
                ? 'Show all changed files stacked'
                : 'Step through one file at a time'
            }
            class="rounded px-1.5 py-0.5 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
          >
            {viewLayout() === 'step' ? 'All' : 'Step'}
          </button>
        </div>
      </div>

      {/* 2px Review Progress Hairline */}
      <div class="h-[2px] w-full shrink-0 bg-surface-2">
        <div
          class="h-full bg-ok transition-all duration-200"
          style={{ width: `${progressPercent()}%` }}
        />
      </div>

      {/* Two-Column Body: Persistent Grouped File Rail (Wide/Full) + Diff Canvas */}
      <div class="flex flex-1 min-h-0">
        <Show when={showFileRail()}>
          <DiffFileRail
            totalDiffsCount={activeDiffs().length}
            fileFilter={fileFilter()}
            railGroups={railGroups()}
            currentIndex={currentIndex()}
            offPlanKeys={offPlanKeys()}
            openSeverityByFile={issueIndex().openSeverityByFile}
            countByFile={commentIndex().countByFile}
            onFileFilterInput={setFileFilter}
            onGoToChange={goToChange}
          />
        </Show>

        {/* Diff Canvas */}
        <div
          ref={scrollContainerRef}
          class="flex-1 min-w-0 overflow-y-auto select-text"
        >
          <Show
            when={visibleFiles().length > 0}
            fallback={
              <div class="p-8 text-center text-xs text-fg-subtle">
                {mustReviewOnly()
                  ? 'No must-review files.'
                  : offPlanOnly()
                    ? 'No off-plan files changed.'
                    : `No ${diffMode() === 'working' ? 'uncommitted' : 'branch'} changes made by this session yet.`}
              </div>
            }
          >
            <div class={viewLayout() === 'all' ? 'p-3 space-y-3' : ''}>
              <For each={visibleFiles()}>
                {(file) => {
                  const compositeKey = () => diffFileKey(file.targetId, file.path);
                  const isLastChange = () =>
                    currentIndex() >= filteredDiffs().length - 1;
                  const showNextAction = () =>
                    viewLayout() === 'step' && !isLastChange();
                  const fileReviewState = () => {
                    const id = activeAgentId();
                    return id ? getFileReviewState(id, file) : 'unreviewed';
                  };

                  return (
                    <DiffFileCard
                      file={file}
                      compositeKey={compositeKey()}
                      viewStyle={diffViewStyle()}
                      wrapLines={wrapLines()}
                      isOffPlan={offPlanKeys().has(compositeKey())}
                      hideHeader={viewLayout() === 'step'}
                      hideComposer={viewLayout() === 'step'}
                      cardFramed={viewLayout() === 'all'}
                      reviewState={fileReviewState()}
                      collapsed={
                        viewLayout() === 'all' && isFileCollapsed(compositeKey())
                      }
                      onToggleCollapsed={() =>
                        toggleFileCollapsed(compositeKey())
                      }
                      onLoadDiff={async () => {
                        const id = activeAgentId();
                        if (id) {
                          await loadSingleFileDiff(id, file.targetId, file.path);
                        }
                      }}
                      onDiscard={
                        diffMode() === 'working'
                          ? async () => {
                              const id = activeAgentId();
                              if (id) {
                                await discardDiffFile(id, file.targetId, file.path);
                              }
                            }
                          : undefined
                      }
                      isMultiTarget={isMultiTarget()}
                  viewed={(() => {
                    const id = activeAgentId();
                    return id
                      ? isFileViewed(id, file.targetId, file.path)
                      : false;
                  })()}
                  noteValue={changeNotes()[compositeKey()] ?? ''}
                  changeMessages={
                    commentIndex().changeMsgsByFile.get(compositeKey()) ?? []
                  }
                  lineCommentsByKey={commentIndex().lineCommentsByKey}
                  issuesByLineKey={issueIndex().byLineKey}
                  highlightedLineKey={highlightedLineKey()}
                  lineTarget={lineTarget()}
                  lineNote={lineNote()}
                  sending={sending()}
                  showNextAction={showNextAction()}
                  onToggleViewed={() => {
                    const id = activeAgentId();
                    if (id) toggleFileViewed(id, file.targetId, file.path);
                  }}
                  onOpenLineComposer={(line) => openLineComposer(file, line)}
                  onLineNoteInput={(val) => setLineNote(val)}
                  onSaveLineComment={saveLineComment}
                  onCancelLineComposer={() => setLineTarget(null)}
                  onRemoveComment={(id) => removeDraftComment(id)}
                  onQueueIssue={(iss) => queueIssueAsComment(iss)}
                  onFixIssue={(iss) => void handleFixInlineIssue(iss)}
                  onDismissIssue={(iss) =>
                    dismissIssue(iss.agentId, iss.id)
                  }
                  onChangeNoteInput={(val) =>
                    setDraftChangeNote(compositeKey(), val)
                  }
                  onQueueChange={() =>
                    queueChangeMessage(file, showNextAction())
                  }
                  onSendOnlyThis={() => void sendOnlyThisChangeMessage(file)}
                />
              );
            }}
          </For>
            </div>
          </Show>
        </div>
      </div>

      {/* Unified Bottom Review Dock */}
      <DiffReviewDock
        queueOpen={queueOpen()}
        draftComments={activeDraftComments()}
        viewLayout={viewLayout()}
        activeFile={activeFile()}
        expandDockNote={expandDockNote()}
        activeDockNote={activeDockNote()}
        sending={sending()}
        totalFiles={totals().files}
        viewedCount={viewedCount()}
        outdatedCount={outdatedCount()}
        onToggleQueueOpen={() => setQueueOpen((v) => !v)}
        onClearDraftComments={() => {
          clearActiveDraftComments();
          setQueueOpen(false);
        }}
        onRemoveDraftComment={(id) => removeDraftComment(id)}
        onDockNoteFocusChange={setDockNoteFocused}
        onDraftChangeNoteInput={(compositeKey, val) =>
          setDraftChangeNote(compositeKey, val)
        }
        onQueueChangeMessage={(file, advanceAfter) =>
          queueChangeMessage(file, advanceAfter)
        }
        onSendOnlyThis={(file) => void sendOnlyThisChangeMessage(file)}
        onAdvanceToNextUnreviewed={(file) => advanceToNextUnreviewed(file)}
        onSendAll={() => void handleSendAll()}
      />
    </div>
  );
}
