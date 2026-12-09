import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';
import { fileBaseName, isFileInPlan, isTypingContext } from '../lib/format';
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
  isProtectedBranch,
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
  IconSend,
  IconSidebar,
  IconTrash,
} from './Icons';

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

  let scrollContainerRef: HTMLDivElement | undefined;

  createEffect(() => {
    activeAgentId();
    setSelectedTargetId('all');
    setOffPlanOnly(false);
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

  createEffect(() => {
    activeAgentId();
    diffMode();
    selectedTargetId();
    offPlanOnly();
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

  const filteredDiffs = createMemo<DiffFile[]>(() => {
    const scope = selectedTargetId();
    const onlyOffPlan = offPlanOnly() && offPlanKeys().size > 0;
    const offSet = offPlanKeys();
    return activeDiffs().filter((f) => {
      if (scope !== 'all' && f.targetId !== scope) return false;
      if (onlyOffPlan && !offSet.has(diffFileKey(f.targetId, f.path))) {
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

    setSelectedTargetId('all');
    const files = activeDiffs();
    const idx = files.findIndex(
      (f) => f.targetId === target.targetId && f.path === target.filePath,
    );
    if (idx !== -1) {
      setCurrentIndex(idx);
      const compositeKey = diffFileKey(target.targetId, target.filePath);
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
            <div
              role="menu"
              aria-label="Changed files"
              class="absolute left-0 top-full mt-1 z-30 w-[min(28rem,calc(100vw-2rem))] rounded-md border border-border-strong bg-surface shadow-2xl overflow-hidden"
            >
              <Show when={isMultiTarget()}>
                <div class="flex max-h-24 flex-wrap items-center gap-1 overflow-y-auto border-b border-border px-2.5 py-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setSelectedTargetId('all')}
                    class={`shrink-0 whitespace-nowrap rounded px-2 py-0.5 text-2xs transition cursor-pointer ${
                      selectedTargetId() === 'all'
                        ? 'bg-surface-2 text-fg font-medium'
                        : 'text-fg-subtle hover:text-fg-muted'
                    }`}
                  >
                    All ({activeDiffs().length})
                  </button>
                  <For each={agentTargets()}>
                    {(target) => {
                      const count = () =>
                        activeDiffs().filter((f) => f.targetId === target.id)
                          .length;
                      return (
                        <button
                          type="button"
                          onClick={() => setSelectedTargetId(target.id)}
                          title={`${target.name} (${count()})`}
                          class={`inline-flex max-w-[180px] items-center gap-1 rounded px-2 py-0.5 font-mono-code text-2xs transition cursor-pointer ${
                            selectedTargetId() === target.id
                              ? 'bg-surface-2 text-fg font-medium'
                              : 'text-fg-subtle hover:text-fg-muted'
                          }`}
                        >
                          <span class="truncate">{target.name}</span>
                          <span class="shrink-0 opacity-70 tabular-nums">
                            ({count()})
                          </span>
                        </button>
                      );
                    }}
                  </For>
                </div>
              </Show>

              <Show when={filteredDiffs().length >= 6}>
                <div class="border-b border-border px-2.5 py-1.5">
                  <input
                    type="text"
                    value={fileFilter()}
                    onInput={(e) => setFileFilter(e.currentTarget.value)}
                    placeholder="Filter files..."
                    class="w-full rounded border border-border bg-canvas px-2 py-1 text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                  />
                </div>
              </Show>

              <div class="max-h-72 overflow-y-auto divide-y divide-border">
                <For
                  each={filteredDiffs()
                    .map((file, index) => ({ file, index }))
                    .filter(({ file }) => {
                      const q = fileFilter().trim().toLowerCase();
                      return !q || file.path.toLowerCase().includes(q);
                    })}
                >
                  {({ file, index }) => {
                    const fKey = () => diffFileKey(file.targetId, file.path);
                    const isCurrent = () => currentIndex() === index;
                    const viewed = () => {
                      const id = activeAgentId();
                      return id
                        ? isFileViewed(id, file.targetId, file.path)
                        : false;
                    };
                    const queuedCount = () =>
                      commentIndex().countByFile.get(fKey()) ?? 0;
                    const openSev = () =>
                      issueIndex().openSeverityByFile.get(fKey());
                    const slash = file.path.lastIndexOf('/');
                    const fileName =
                      slash === -1 ? file.path : file.path.slice(slash + 1);
                    const dirName = slash === -1 ? '' : file.path.slice(0, slash);
                    const metaLine = () => {
                      if (isMultiTarget() && selectedTargetId() === 'all') {
                        return dirName
                          ? `${file.targetName} · ${dirName}`
                          : file.targetName;
                      }
                      return dirName;
                    };

                    return (
                      <button
                        type="button"
                        role="menuitem"
                        title={
                          isMultiTarget()
                            ? `${file.targetName} · ${file.path}`
                            : file.path
                        }
                        onClick={() => {
                          goToChange(index);
                          setFileMenuOpen(false);
                        }}
                        class={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition cursor-pointer ${
                          isCurrent()
                            ? 'bg-surface-2 text-fg font-medium'
                            : 'text-fg-muted hover:bg-surface-2/60 hover:text-fg'
                        }`}
                      >
                        <div class="flex flex-1 items-center gap-2 min-w-0">
                          <span
                            class={`font-mono-code text-2xs font-semibold shrink-0 ${FILE_STATUS_META[file.status].textClass}`}
                          >
                            {FILE_STATUS_META[file.status].label}
                          </span>
                          <div class="min-w-0 flex-1">
                            <div class="truncate font-mono-code text-xs font-medium">
                              {fileName}
                            </div>
                            <Show when={metaLine()}>
                              {(line) => (
                                <div class="truncate font-mono-code text-2xs text-fg-subtle">
                                  {line()}
                                </div>
                              )}
                            </Show>
                          </div>
                        </div>

                        <div class="flex items-center gap-2 shrink-0">
                          <Show when={openSev()}>
                            {(sev) => (
                              <span
                                class={`h-1.5 w-1.5 rounded-full ${ISSUE_SEVERITY_META[sev()].dot}`}
                              />
                            )}
                          </Show>
                          <Show when={queuedCount() > 0}>
                            <span class="rounded bg-primary-bg px-1 text-2xs font-semibold text-primary-fg tabular-nums">
                              {queuedCount()}
                            </span>
                          </Show>
                          <span class="font-mono-code tabular-nums text-2xs text-fg-subtle">
                            +{file.additions} -{file.deletions}
                          </span>
                          <Show when={viewed()}>
                            <IconCheck class="h-3 w-3 text-ok" />
                          </Show>
                        </div>
                      </button>
                    );
                  }}
                </For>
              </div>
            </div>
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
          <aside
            aria-label="Changed files rail"
            class="flex w-56 shrink-0 flex-col border-r border-border bg-surface/40 min-h-0"
          >
            <Show when={activeDiffs().length >= 5}>
              <div class="border-b border-border p-2">
                <input
                  type="text"
                  value={fileFilter()}
                  onInput={(e) => setFileFilter(e.currentTarget.value)}
                  placeholder="Filter files..."
                  class="w-full rounded border border-border bg-canvas px-2 py-1 text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                />
              </div>
            </Show>

            <div class="flex-1 min-h-0 overflow-y-auto divide-y divide-border/70">
              <For each={railGroups()}>
                {(group) => {
                  const protectedGrp = () =>
                    isProtectedBranch(group.targetBranch);
                  return (
                    <div class="py-1.5">
                      <div class="flex items-center justify-between gap-1.5 px-2.5 py-1 text-2xs">
                        <span
                          title={
                            group.targetBranch
                              ? `${group.targetName} (${group.targetBranch})`
                              : group.targetName
                          }
                          class="truncate font-medium text-fg-muted"
                        >
                          {group.targetName}
                        </span>
                        <Show when={group.targetBranch && protectedGrp()}>
                          <span
                            title={`Protected branch: ${group.targetBranch}`}
                            class="shrink-0 rounded border border-warn-border bg-warn-bg px-1 font-mono-code text-2xs text-warn"
                          >
                            {group.targetBranch}
                          </span>
                        </Show>
                      </div>

                      <div class="space-y-0.5 px-1.5">
                        <For each={group.items}>
                          {({ file, index }) => {
                            const fKey = () =>
                              diffFileKey(file.targetId, file.path);
                            const isCurrent = () => currentIndex() === index;
                            const rState = () => {
                              const id = activeAgentId();
                              return id
                                ? getFileReviewState(id, file)
                                : 'unreviewed';
                            };
                            const openSev = () =>
                              issueIndex().openSeverityByFile.get(fKey());
                            const queued = () =>
                              commentIndex().countByFile.get(fKey()) ?? 0;
                            const slash = file.path.lastIndexOf('/');
                            const fileName =
                              slash === -1
                                ? file.path
                                : file.path.slice(slash + 1);
                            const dirName =
                              slash === -1 ? '' : file.path.slice(0, slash);

                            return (
                              <button
                                type="button"
                                onClick={() => goToChange(index)}
                                title={file.path}
                                class={`group flex w-full items-start justify-between gap-1.5 rounded px-2 py-1.5 text-left transition cursor-pointer ${
                                  isCurrent()
                                    ? 'bg-surface-2 text-fg'
                                    : rState() === 'viewed'
                                      ? 'text-fg-subtle hover:bg-surface-2/60 hover:text-fg-muted'
                                      : 'text-fg-muted hover:bg-surface-2/60 hover:text-fg'
                                }`}
                              >
                                <div class="flex items-start gap-1.5 min-w-0">
                                  <span
                                    class={`mt-0.5 font-mono-code text-2xs font-semibold shrink-0 ${FILE_STATUS_META[file.status].textClass}`}
                                  >
                                    {FILE_STATUS_META[file.status].label}
                                  </span>
                                  <div class="min-w-0">
                                    <div class="truncate font-mono-code text-xs font-medium">
                                      {fileName}
                                    </div>
                                    <Show when={dirName}>
                                      <div class="truncate font-mono-code text-2xs text-fg-subtle">
                                        {dirName}
                                      </div>
                                    </Show>
                                  </div>
                                </div>

                                <div class="flex items-center gap-1 shrink-0 pt-0.5">
                                  <Show when={offPlanKeys().has(fKey())}>
                                    <span
                                      title="File not listed in current plan steps"
                                      class="rounded px-1 font-mono-code text-2xs text-fg-subtle bg-surface-2"
                                    >
                                      off
                                    </span>
                                  </Show>
                                  <Show when={openSev()}>
                                    {(sev) => (
                                      <span
                                        class={`h-1.5 w-1.5 rounded-full ${ISSUE_SEVERITY_META[sev()].dot}`}
                                      />
                                    )}
                                  </Show>
                                  <Show when={queued() > 0}>
                                    <span class="rounded bg-primary-bg px-1 text-2xs font-semibold text-primary-fg tabular-nums">
                                      {queued()}
                                    </span>
                                  </Show>
                                  <Show
                                    when={rState() === 'viewed'}
                                    fallback={
                                      <span
                                        title={
                                          rState() === 'outdated'
                                            ? 'Changed since viewed'
                                            : 'Unreviewed'
                                        }
                                        class={`h-1.5 w-1.5 rounded-full ${
                                          rState() === 'outdated'
                                            ? 'bg-warn'
                                            : 'bg-accent'
                                        }`}
                                      />
                                    }
                                  >
                                    <IconCheck class="h-3 w-3 text-ok" />
                                  </Show>
                                </div>
                              </button>
                            );
                          }}
                        </For>
                      </div>
                    </div>
                  );
                }}
              </For>
            </div>
          </aside>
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
                {offPlanOnly()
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
      <div class="shrink-0 border-t border-border bg-surface">
        {/* Expandable Queued Messages Drawer */}
        <Show when={queueOpen() && activeDraftComments().length > 0}>
          <div class="max-h-52 overflow-y-auto border-b border-border bg-canvas p-3 space-y-2">
            <div class="flex items-center justify-between">
              <span class="text-xs font-medium text-fg">
                Queued messages ({activeDraftComments().length})
              </span>
              <button
                type="button"
                onClick={() => {
                  clearActiveDraftComments();
                  setQueueOpen(false);
                }}
                class="text-xs text-fg-subtle hover:text-danger cursor-pointer"
              >
                Clear all
              </button>
            </div>
            <For each={activeDraftComments()}>
              {(item) => (
                <div class="flex items-start justify-between gap-2 rounded border border-border bg-surface px-2.5 py-1.5 text-xs">
                  <div class="min-w-0">
                    <div class="font-mono-code text-xs text-fg-muted">
                      [{item.targetName}] {item.filePath}
                      {item.lineNumber !== undefined
                        ? `:${item.lineNumber}`
                        : ''}
                    </div>
                    <p class="mt-0.5 text-fg whitespace-pre-wrap">
                      {item.body}
                    </p>
                  </div>
                  <button
                    type="button"
                    aria-label="Remove queued comment"
                    title="Remove queued comment"
                    onClick={() => removeDraftComment(item.id)}
                    class="shrink-0 p-0.5 text-fg-subtle hover:text-danger cursor-pointer"
                  >
                    <IconTrash class="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </For>
          </div>
        </Show>

        {/* Anchored Note Bar (in Step mode) */}
        <Show when={viewLayout() === 'step' && activeFile()}>
          {(file) => {
            const compositeKey = () =>
              diffFileKey(file().targetId, file().path);

            return (
              <div class="flex items-end gap-2 border-b border-border px-3 py-2">
                <textarea
                  rows={expandDockNote() ? 2 : 1}
                  value={activeDockNote()}
                  onFocus={() => setDockNoteFocused(true)}
                  onBlur={() => setDockNoteFocused(false)}
                  onInput={(e) =>
                    setDraftChangeNote(compositeKey(), e.currentTarget.value)
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      queueChangeMessage(file(), true);
                    }
                  }}
                  placeholder={`Note on ${fileBaseName(file().path)} (${file().targetName}) · Ctrl+Enter to queue`}
                  class="flex-1 min-w-0 rounded border border-border bg-canvas px-2.5 py-1 text-sm text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none resize-none leading-5"
                />

                <Show when={activeDockNote().trim().length > 0}>
                  <button
                    type="button"
                    disabled={sending()}
                    onClick={() => void sendOnlyThisChangeMessage(file())}
                    class="shrink-0 rounded border border-border bg-surface-2 hover:border-border-strong px-2.5 py-1 text-xs text-fg transition cursor-pointer"
                  >
                    Send now
                  </button>
                  <button
                    type="button"
                    onClick={() => queueChangeMessage(file(), true)}
                    class="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-surface-2 hover:border-border-strong px-2.5 py-1 text-xs font-medium text-fg transition cursor-pointer"
                  >
                    <span>Queue</span>
                    <IconChevronRight class="h-3 w-3" />
                  </button>
                </Show>

                <Show when={activeDockNote().trim().length === 0}>
                  <button
                    type="button"
                    onClick={() => advanceToNextUnreviewed(file())}
                    title="Next unreviewed file (n)"
                    class="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-surface-2 hover:border-border-strong px-2.5 py-1 text-xs text-fg transition cursor-pointer"
                  >
                    <span>Next</span>
                    <IconChevronRight class="h-3 w-3" />
                  </button>
                </Show>
              </div>
            );
          }}
        </Show>

        {/* Slim h-9 Status & Batch Send Row */}
        <div class="flex h-9 items-center justify-between gap-3 px-3">
          <div class="flex items-center gap-2 text-xs min-w-0">
            <Show
              when={totals().files > 0 && viewedCount() === totals().files}
              fallback={
                <span class="inline-flex items-center gap-1.5 tabular-nums text-fg-muted">
                  <span>
                    {viewedCount()}/{totals().files} reviewed
                  </span>
                </span>
              }
            >
              <span class="inline-flex items-center gap-1 rounded border border-ok-border bg-ok-bg px-1.5 py-0.5 text-2xs font-medium text-ok tabular-nums">
                <IconCheck class="h-3 w-3" />
                <span>All reviewed</span>
              </span>
            </Show>

            <Show when={outdatedCount() > 0}>
              <span class="rounded border border-warn-border bg-warn-bg px-1.5 py-0.5 text-2xs font-medium text-warn tabular-nums">
                {outdatedCount()} changed
              </span>
            </Show>

            <Show when={activeDraftComments().length > 0}>
              <button
                type="button"
                aria-expanded={queueOpen()}
                onClick={() => setQueueOpen((v) => !v)}
                class="inline-flex items-center gap-1 rounded border border-border bg-surface-2 hover:border-border-strong px-2 py-0.5 text-fg tabular-nums cursor-pointer"
              >
                <span>{activeDraftComments().length} queued</span>
                <IconChevronDown
                  class={`h-3 w-3 text-fg-subtle transition-transform ${
                    queueOpen() ? '' : 'rotate-180'
                  }`}
                />
              </button>
            </Show>
          </div>

          <button
            type="button"
            disabled={sending() || activeDraftComments().length === 0}
            onClick={() => void handleSendAll()}
            class="inline-flex items-center gap-1.5 rounded bg-primary-bg hover:bg-primary-hover disabled:bg-surface-2 disabled:text-fg-subtle disabled:border disabled:border-border px-3 py-1 text-xs font-medium text-primary-fg transition cursor-pointer"
          >
            <IconSend class="h-3 w-3" />
            <span>
              {sending()
                ? 'Sending...'
                : activeDraftComments().length > 0
                  ? `Send All (${activeDraftComments().length})`
                  : 'Send All'}
            </span>
          </button>
        </div>
      </div>
    </div>
  );
}
