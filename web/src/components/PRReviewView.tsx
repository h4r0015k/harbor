import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';
import { isTypingContext, safeExternalUrl } from '../lib/format';
import type { CICheck, PullRequest } from '../types';
import {
  activeAgentId,
  activePlan,
  activePRs,
  activePRsError,
  activePRsLoading,
  getAgentReviewSummary,
  jumpToDiffLocation,
  loadAgentPRs,
  sendPRThreadsToAgent,
  setReviewTab,
} from '../store/harborStore';
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconExternal,
  IconRotate,
  IconSend,
  IconX,
} from './Icons';
import { PRThreadRow } from './pr/PRThreadRow';

const CHECK_TEXT: Record<CICheck['status'], string> = {
  pass: 'text-ok',
  fail: 'text-danger',
  pending: 'text-warn',
};

const PR_STATE_META: Record<
  PullRequest['state'],
  { label: string; pill: string; rail: string; dot: string }
> = {
  open: {
    label: 'OPEN',
    pill: 'border-ok-border bg-ok-bg text-ok',
    rail: 'border-l-ok',
    dot: 'bg-ok',
  },
  draft: {
    label: 'DRAFT',
    pill: 'border-border bg-surface-2 text-fg-muted',
    rail: 'border-l-border-strong',
    dot: 'bg-fg-subtle',
  },
  merged: {
    label: 'MERGED',
    pill: 'border-note/35 bg-note-bg text-note',
    rail: 'border-l-note',
    dot: 'bg-note',
  },
};

function prKey(pr: PullRequest): string {
  return `${pr.targetId}:${pr.number}`;
}

function shortTargetName(name: string): string {
  const idx = name.indexOf('-wt-');
  return idx > 0 ? name.slice(0, idx) : name;
}

export function PRReviewView() {
  const [selectedPRKey, setSelectedPRKey] = createSignal<'all' | string>('all');
  const [selectedIds, setSelectedIds] = createSignal<string[]>([]);
  const [expandAll, setExpandAll] = createSignal(false);
  const [expandedIds, setExpandedIds] = createSignal<Record<string, boolean>>(
    {},
  );
  const [expandedChecksByPR, setExpandedChecksByPR] = createSignal<
    Record<string, boolean>
  >({});
  const [threadNotes, setThreadNotes] = createSignal<Record<string, string>>(
    {},
  );
  const [editingNoteId, setEditingNoteId] = createSignal<string | null>(null);
  const [noteDraft, setNoteDraft] = createSignal('');
  const [sending, setSending] = createSignal(false);

  createEffect(() => {
    activeAgentId();
    setSelectedPRKey('all');
    setSelectedIds([]);
    setExpandAll(false);
    setExpandedIds({});
    setExpandedChecksByPR({});
    setThreadNotes({});
    setEditingNoteId(null);
    setNoteDraft('');
  });

  createEffect(() => {
    const prs = activePRs();
    const curKey = selectedPRKey();
    if (curKey !== 'all' && !prs.some((pr) => prKey(pr) === curKey)) {
      setSelectedPRKey('all');
    }
    const unresolvedIds = new Set<string>();
    for (const pr of prs) {
      for (const t of pr.threads) {
        if (!t.resolved) unresolvedIds.add(t.id);
      }
    }
    setSelectedIds((prev) => {
      const next = prev.filter((id) => unresolvedIds.has(id));
      return next.length === prev.length ? prev : next;
    });
  });

  onMount(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || isTypingContext(e.target)) {
        return;
      }
      if (e.key === 'r') {
        const id = activeAgentId();
        if (id) {
          e.preventDefault();
          void loadAgentPRs(id, { refresh: true });
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown));
  });

  const visiblePRs = createMemo<PullRequest[]>(() => {
    const prs = activePRs();
    const key = selectedPRKey();
    if (key === 'all') return prs;
    return prs.filter((pr) => prKey(pr) === key);
  });

  const totalUnresolvedCount = createMemo(() =>
    visiblePRs().reduce(
      (sum, pr) => sum + pr.threads.filter((t) => !t.resolved).length,
      0,
    ),
  );

  const repliedUnresolvedCount = createMemo(() =>
    visiblePRs().reduce(
      (sum, pr) =>
        sum +
        pr.threads.filter(
          (t) => !t.resolved && (t.replyCount ?? t.replies?.length ?? 0) > 0,
        ).length,
      0,
    ),
  );

  const toggleThread = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id],
    );
  };

  const isThreadExpanded = (id: string) =>
    expandAll() ? expandedIds()[id] !== false : Boolean(expandedIds()[id]);

  const toggleThreadExpanded = (id: string) => {
    const next = !isThreadExpanded(id);
    setExpandedIds((prev) => ({ ...prev, [id]: next }));
  };

  const toggleExpandAll = () => {
    setExpandAll((v) => !v);
    setExpandedIds({});
  };

  const toggleChecksExpanded = (key: string) => {
    setExpandedChecksByPR((prev) => ({ ...prev, [key]: !prev[key] }));
  };

  const selectAllUnresolved = () => {
    const ids: string[] = [];
    for (const pr of visiblePRs()) {
      for (const thread of pr.threads) {
        if (!thread.resolved) ids.push(thread.id);
      }
    }
    setSelectedIds(ids);
  };

  const openNoteEditor = (threadId: string) => {
    if (editingNoteId() === threadId) {
      setEditingNoteId(null);
      setNoteDraft('');
      return;
    }
    setEditingNoteId(threadId);
    setNoteDraft(threadNotes()[threadId] ?? '');
  };

  const saveThreadNote = (threadId: string) => {
    const trimmed = noteDraft().trim();
    setThreadNotes((prev) => {
      const next = { ...prev };
      if (trimmed) {
        next[threadId] = trimmed;
      } else {
        delete next[threadId];
      }
      return next;
    });
    if (trimmed && !selectedIds().includes(threadId)) {
      setSelectedIds((prev) => [...prev, threadId]);
    }
    setEditingNoteId(null);
    setNoteDraft('');
  };

  const clearThreadNote = (threadId: string) => {
    setThreadNotes((prev) => {
      if (!(threadId in prev)) return prev;
      const next = { ...prev };
      delete next[threadId];
      return next;
    });
    if (editingNoteId() === threadId) {
      setEditingNoteId(null);
      setNoteDraft('');
    }
  };

  const saveAndSendThreadNote = async (threadId: string) => {
    if (sending()) return;
    const trimmed = noteDraft().trim();
    setEditingNoteId(null);
    setNoteDraft('');
    setSending(true);
    try {
      await sendPRThreadsToAgent(
        [threadId],
        trimmed ? { [threadId]: trimmed } : undefined,
      );
      setSelectedIds((prev) => prev.filter((id) => id !== threadId));
      setThreadNotes((prev) => {
        if (!(threadId in prev)) return prev;
        const next = { ...prev };
        delete next[threadId];
        return next;
      });
    } finally {
      setSending(false);
    }
  };

  const handleSendSelected = async () => {
    const ids = selectedIds();
    if (ids.length === 0 || sending()) return;
    const notesToSend: Record<string, string> = { ...threadNotes() };
    const editingId = editingNoteId();
    const draft = noteDraft().trim();
    if (editingId && ids.includes(editingId) && draft) {
      notesToSend[editingId] = draft;
    }
    setSending(true);
    try {
      await sendPRThreadsToAgent(ids, notesToSend);
      setSelectedIds([]);
      setThreadNotes((prev) => {
        const next = { ...prev };
        for (const id of ids) delete next[id];
        return next;
      });
      if (editingId && ids.includes(editingId)) {
        setEditingNoteId(null);
        setNoteDraft('');
      }
    } finally {
      setSending(false);
    }
  };

  const RefreshButton = () => (
    <button
      type="button"
      aria-label="Refresh pull requests"
      title="Refresh pull requests (r)"
      disabled={activePRsLoading()}
      onClick={() => {
        const id = activeAgentId();
        if (id) void loadAgentPRs(id, { refresh: true });
      }}
      class="flex h-6 w-6 shrink-0 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg disabled:opacity-45 transition cursor-pointer"
    >
      <IconRotate
        class={`h-3.5 w-3.5 ${activePRsLoading() ? 'animate-spin' : ''}`}
      />
    </button>
  );

  return (
    <div class="flex h-full flex-col min-h-0 bg-canvas">
      {/* Multi-PR selector strip (only when >1 PR) */}
      <Show when={activePRs().length > 1}>
        <div class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 text-xs">
          <div class="no-scrollbar flex items-center gap-1.5 overflow-x-auto min-w-0">
            <button
              type="button"
              onClick={() => setSelectedPRKey('all')}
              class={`shrink-0 rounded px-2 py-0.5 transition cursor-pointer ${
                selectedPRKey() === 'all'
                  ? 'bg-surface-2 text-fg font-medium'
                  : 'text-fg-subtle hover:text-fg-muted'
              }`}
            >
              All ({activePRs().length})
            </button>

            <For each={activePRs()}>
              {(pr) => {
                const key = () => prKey(pr);
                const isSelected = () => selectedPRKey() === key();
                const stateMeta = () =>
                  PR_STATE_META[pr.state] ?? PR_STATE_META.open;
                const unresolvedCount = () =>
                  pr.threads.filter((t) => !t.resolved).length;
                return (
                  <button
                    type="button"
                    title={`${pr.targetName} #${pr.number} (${pr.state})`}
                    onClick={() => setSelectedPRKey(key())}
                    class={`inline-flex shrink-0 items-center gap-1.5 rounded px-2 py-0.5 font-mono-code transition cursor-pointer ${
                      isSelected()
                        ? 'bg-surface-2 text-fg font-medium'
                        : 'text-fg-subtle hover:text-fg-muted'
                    }`}
                  >
                    <span
                      class={`h-1.5 w-1.5 rounded-full shrink-0 ${stateMeta().dot}`}
                    />
                    <span>{shortTargetName(pr.targetName)}</span>
                    <span class="text-fg-subtle">#{pr.number}</span>
                    <Show when={unresolvedCount() > 0}>
                      <span class="rounded bg-warn-bg px-1 text-2xs font-medium text-warn tabular-nums">
                        {unresolvedCount()}
                      </span>
                    </Show>
                  </button>
                );
              }}
            </For>
          </div>

          <RefreshButton />
        </div>
      </Show>

      {/* Hairline Fetch Indicator */}
      <Show when={activePRsLoading()}>
        <div
          aria-hidden="true"
          class="h-[2px] w-full shrink-0 overflow-hidden bg-surface-2/60"
        >
          <div class="deploy-beam h-full" />
        </div>
      </Show>

      <Show when={activePRsError()}>
        {(err) => (
          <div class="flex items-start justify-between gap-2 border-b border-border border-l-2 border-l-warn bg-warn-bg/35 px-3 py-2 text-xs">
            <span class="text-warn break-words">{err()}</span>
            <button
              type="button"
              onClick={() => {
                const id = activeAgentId();
                if (id) void loadAgentPRs(id, { refresh: true });
              }}
              class="shrink-0 rounded border border-border bg-canvas px-2 py-0.5 text-2xs font-medium text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
            >
              Retry
            </button>
          </div>
        )}
      </Show>

      <div class="flex-1 overflow-y-auto p-3 space-y-3 select-text">
        <Show
          when={visiblePRs().length > 0}
          fallback={(() => {
            const summary = () => {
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
            };
            const reviewedFiles = () =>
              Math.max(
                0,
                summary().total - summary().unreviewed - summary().outdated,
              );
            const planOk = () => {
              const p = activePlan();
              return Boolean(
                p &&
                  (p.status === 'approved' ||
                    p.status === 'executing' ||
                    p.status === 'completed'),
              );
            };
            const changesOk = () =>
              summary().total === 0 ||
              (summary().unreviewed === 0 && summary().outdated === 0);
            const issuesOk = () => summary().blockingIssues === 0;
            const scopeOk = () => summary().offPlanFiles === 0;

            return (
              <div class="p-1 space-y-3">
                <div class="flex items-start justify-between gap-2">
                  <div>
                    <h3 class="text-sm font-semibold text-fg">
                      Ship readiness
                    </h3>
                    <p class="mt-0.5 text-xs text-fg-subtle">
                      No open pull request linked to this session yet.
                    </p>
                  </div>
                  <RefreshButton />
                </div>

                <div class="divide-y divide-border rounded border border-border bg-surface/40">
                  <button
                    type="button"
                    onClick={() => setReviewTab('plan')}
                    class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-surface-2/60 transition cursor-pointer"
                  >
                    <span class="flex items-center gap-2 text-fg">
                      <span
                        class={`h-1.5 w-1.5 rounded-full ${
                          planOk()
                            ? 'bg-ok'
                            : activePlan()
                              ? 'bg-warn'
                              : 'bg-fg-subtle'
                        }`}
                      />
                      <span>Plan</span>
                    </span>
                    <span class="text-fg-muted">
                      {!activePlan()
                        ? 'None yet'
                        : planOk()
                          ? `v${activePlan()!.version} approved`
                          : summary().unansweredDecisions > 0
                            ? `${summary().unansweredDecisions} decision(s) open`
                            : `v${activePlan()!.version} draft`}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setReviewTab('local')}
                    class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-surface-2/60 transition cursor-pointer"
                  >
                    <span class="flex items-center gap-2 text-fg">
                      <span
                        class={`h-1.5 w-1.5 rounded-full ${
                          changesOk()
                            ? 'bg-ok'
                            : summary().outdated > 0
                              ? 'bg-warn'
                              : 'bg-fg-subtle'
                        }`}
                      />
                      <span>Changes reviewed</span>
                    </span>
                    <span class="font-mono-code tabular-nums text-fg-muted">
                      {reviewedFiles()}/{summary().total}
                      <Show when={summary().outdated > 0}>
                        <span class="text-warn">
                          {' '}
                          ({summary().outdated} changed)
                        </span>
                      </Show>
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setReviewTab('issues')}
                    class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-surface-2/60 transition cursor-pointer"
                  >
                    <span class="flex items-center gap-2 text-fg">
                      <span
                        class={`h-1.5 w-1.5 rounded-full ${
                          issuesOk() ? 'bg-ok' : 'bg-danger'
                        }`}
                      />
                      <span>Blocking issues</span>
                    </span>
                    <span class="font-mono-code tabular-nums text-fg-muted">
                      {summary().blockingIssues > 0
                        ? `${summary().blockingIssues} crit/high`
                        : summary().openIssues > 0
                          ? `0 (${summary().openIssues} low/med)`
                          : '0 open'}
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => setReviewTab('local')}
                    class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs hover:bg-surface-2/60 transition cursor-pointer"
                  >
                    <span class="flex items-center gap-2 text-fg">
                      <span
                        class={`h-1.5 w-1.5 rounded-full ${
                          scopeOk() ? 'bg-ok' : 'bg-warn'
                        }`}
                      />
                      <span>Scope</span>
                    </span>
                    <span class="font-mono-code tabular-nums text-fg-muted">
                      {summary().offPlanFiles === 0
                        ? 'On plan'
                        : `${summary().offPlanFiles} off-plan`}
                    </span>
                  </button>
                </div>
              </div>
            );
          })()}
        >
          <For each={visiblePRs()}>
            {(pr) => {
              const key = () => prKey(pr);
              const stateMeta = () =>
                PR_STATE_META[pr.state] ?? PR_STATE_META.open;
              const unresolved = () => pr.threads.filter((t) => !t.resolved);
              const resolved = () => pr.threads.filter((t) => t.resolved);
              const failedChecks = () =>
                pr.checks.filter((c) => c.status === 'fail');
              const pendingChecks = () =>
                pr.checks.filter((c) => c.status === 'pending');
              const passedChecks = () =>
                pr.checks.filter((c) => c.status === 'pass');
              const checksExpanded = () =>
                Boolean(expandedChecksByPR()[key()]);

              return (
                <div
                  class={`rounded-lg border border-border border-l-2 ${stateMeta().rail} bg-surface/25 overflow-hidden`}
                >
                  {/* Distinct PR Card Header */}
                  <div class="bg-surface/80 px-3.5 py-2.5 space-y-2">
                    <div class="flex items-start justify-between gap-2">
                      <div class="min-w-0 space-y-0.5">
                        <div class="flex items-center gap-2 flex-wrap text-xs">
                          <span
                            title={pr.targetName}
                            class="font-mono-code font-medium text-fg-muted"
                          >
                            {shortTargetName(pr.targetName)} · #{pr.number}
                          </span>
                          <span
                            class={`rounded border px-1.5 py-px font-mono-code text-[10px] font-semibold uppercase ${stateMeta().pill}`}
                          >
                            {stateMeta().label}
                          </span>
                        </div>
                        <h3 class="text-sm font-semibold text-fg leading-snug">
                          {pr.title}
                        </h3>
                      </div>

                      <div class="flex items-center gap-1 shrink-0">
                        <Show when={activePRs().length === 1}>
                          <RefreshButton />
                        </Show>
                        <a
                          href={safeExternalUrl(pr.url)}
                          target="_blank"
                          rel="noreferrer"
                          class="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg transition"
                        >
                          <span>GitHub</span>
                          <IconExternal class="h-3 w-3" />
                        </a>
                      </div>
                    </div>

                    {/* Unified Review + Compact CI Status Strip */}
                    <Show
                      when={
                        (pr.approvedBy?.length ?? 0) > 0 ||
                        (pr.changesRequestedBy?.length ?? 0) > 0 ||
                        (pr.state === 'open' &&
                          pr.reviewDecision === 'review_required') ||
                        pr.checks.length > 0 ||
                        unresolved().length > 0
                      }
                    >
                      <div class="flex flex-wrap items-center gap-1.5 text-xs">
                        <Show when={(pr.approvedBy?.length ?? 0) > 0}>
                          <span class="inline-flex items-center gap-1 rounded border border-ok-border bg-ok-bg px-1.5 py-0.5 text-2xs font-medium text-ok">
                            <IconCheck class="h-2.5 w-2.5 shrink-0" />
                            <span>
                              Approved by{' '}
                              {pr.approvedBy!.map((u) => `@${u}`).join(', ')}
                            </span>
                          </span>
                        </Show>

                        <Show when={(pr.changesRequestedBy?.length ?? 0) > 0}>
                          <span class="inline-flex items-center gap-1 rounded border border-warn-border bg-warn-bg px-1.5 py-0.5 text-2xs font-medium text-warn">
                            <span>
                              Changes requested by{' '}
                              {pr
                                .changesRequestedBy!.map((u) => `@${u}`)
                                .join(', ')}
                            </span>
                          </span>
                        </Show>

                        <Show
                          when={
                            (pr.approvedBy?.length ?? 0) === 0 &&
                            (pr.changesRequestedBy?.length ?? 0) === 0 &&
                            pr.state === 'open' &&
                            pr.reviewDecision === 'review_required'
                          }
                        >
                          <span class="inline-flex items-center rounded border border-border bg-canvas px-1.5 py-0.5 text-2xs text-fg-subtle">
                            Review required
                          </span>
                        </Show>

                        <For each={failedChecks()}>
                          {(check) => (
                            <span class="inline-flex items-center gap-1 rounded border border-danger-border bg-danger-bg px-1.5 py-0.5 text-2xs font-medium text-danger">
                              <IconX class="h-2.5 w-2.5 shrink-0" />
                              <span>{check.name}</span>
                            </span>
                          )}
                        </For>

                        <For each={pendingChecks()}>
                          {(check) => (
                            <span class="inline-flex items-center gap-1 rounded border border-warn-border bg-warn-bg px-1.5 py-0.5 text-2xs font-medium text-warn">
                              <span class="h-1.5 w-1.5 rounded-full bg-warn animate-pulse shrink-0" />
                              <span>{check.name}</span>
                            </span>
                          )}
                        </For>

                        <Show when={passedChecks().length > 0}>
                          <button
                            type="button"
                            aria-expanded={checksExpanded()}
                            onClick={() => toggleChecksExpanded(key())}
                            title="Show CI check details"
                            class="inline-flex items-center gap-1 rounded border border-ok-border/50 bg-ok-bg/40 px-1.5 py-0.5 text-2xs font-medium text-ok hover:brightness-110 transition cursor-pointer"
                          >
                            <IconCheck class="h-2.5 w-2.5 shrink-0" />
                            <span>
                              {passedChecks().length}{' '}
                              {passedChecks().length === 1 ? 'check' : 'checks'}
                            </span>
                            <Show
                              when={checksExpanded()}
                              fallback={
                                <IconChevronRight class="h-2.5 w-2.5 opacity-80" />
                              }
                            >
                              <IconChevronDown class="h-2.5 w-2.5 opacity-80" />
                            </Show>
                          </button>
                        </Show>

                        <Show when={unresolved().length > 0}>
                          <span class="rounded border border-border bg-canvas px-1.5 py-0.5 text-2xs text-fg-muted tabular-nums">
                            {unresolved().length} open
                          </span>
                        </Show>
                      </div>
                    </Show>

                    {/* Expandable Individual CI Check Breakdown */}
                    <Show when={checksExpanded() && pr.checks.length > 0}>
                      <div class="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border/60 pt-1.5 text-xs">
                        <For each={pr.checks}>
                          {(check) => (
                            <span
                              class={`inline-flex items-center gap-1 ${CHECK_TEXT[check.status]}`}
                            >
                              <Show
                                when={check.status === 'pass'}
                                fallback={
                                  check.status === 'fail' ? (
                                    <IconX class="h-3 w-3" />
                                  ) : (
                                    <span class="h-1.5 w-1.5 rounded-full bg-warn" />
                                  )
                                }
                              >
                                <IconCheck class="h-3 w-3" />
                              </Show>
                              <span class="text-fg-muted">{check.name}</span>
                              <Show when={check.duration}>
                                <span class="text-fg-subtle tabular-nums">
                                  {check.duration}
                                </span>
                              </Show>
                            </span>
                          )}
                        </For>
                      </div>
                    </Show>
                  </div>

                  {/* Unresolved Threads */}
                  <Show when={unresolved().length > 0}>
                    <div class="divide-y divide-border/70 border-t border-border">
                      <For each={unresolved()}>
                        {(thread) => (
                          <PRThreadRow
                            thread={thread}
                            prUrl={pr.url}
                            checked={selectedIds().includes(thread.id)}
                            expanded={isThreadExpanded(thread.id)}
                            note={threadNotes()[thread.id]}
                            editingNote={editingNoteId() === thread.id}
                            noteDraft={
                              editingNoteId() === thread.id ? noteDraft() : ''
                            }
                            sending={sending()}
                            onToggleSelect={() => toggleThread(thread.id)}
                            onToggleExpand={() =>
                              toggleThreadExpanded(thread.id)
                            }
                            onOpenNote={() => openNoteEditor(thread.id)}
                            onUpdateNoteDraft={(v) => setNoteDraft(v)}
                            onSaveNote={() => saveThreadNote(thread.id)}
                            onSaveAndSendNote={() =>
                              void saveAndSendThreadNote(thread.id)
                            }
                            onCancelNote={() => {
                              setEditingNoteId(null);
                              setNoteDraft('');
                            }}
                            onClearNote={() => clearThreadNote(thread.id)}
                            onJumpToDiff={(filePath, lineNumber) =>
                              jumpToDiffLocation(
                                pr.targetId,
                                filePath,
                                lineNumber,
                              )
                            }
                          />
                        )}
                      </For>
                    </div>
                  </Show>

                  {/* Resolved Threads */}
                  <Show when={resolved().length > 0}>
                    <details class="border-t border-border px-3.5 py-2 text-xs text-fg-subtle">
                      <summary class="cursor-pointer hover:text-fg-muted">
                        {resolved().length} resolved thread
                        {resolved().length > 1 ? 's' : ''}
                      </summary>
                      <div class="mt-2 space-y-2 pl-2.5 border-l border-border">
                        <For each={resolved()}>
                          {(thread) => {
                            const count = () =>
                              Math.max(
                                thread.replyCount ?? 0,
                                thread.replies?.length ?? 0,
                              );
                            return (
                              <div>
                                <span class="font-medium text-fg-muted">
                                  @{thread.author}
                                </span>{' '}
                                ·{' '}
                                <Show
                                  when={thread.filePath}
                                  fallback={
                                    <span class="text-fg-subtle">
                                      {thread.kind === 'review'
                                        ? 'Review comment'
                                        : 'General comment'}
                                    </span>
                                  }
                                >
                                  <span class="font-mono-code text-fg-subtle">
                                    {thread.filePath}:{thread.lineNumber}
                                  </span>
                                </Show>
                                <Show when={count() > 0}>
                                  <span class="text-fg-subtle">
                                    {' '}
                                    · {count()}{' '}
                                    {count() === 1 ? 'reply' : 'replies'}
                                  </span>
                                </Show>
                                <p class="mt-0.5 text-fg-subtle whitespace-pre-wrap break-words leading-relaxed">
                                  {thread.body}
                                </p>
                              </div>
                            );
                          }}
                        </For>
                      </div>
                    </details>
                  </Show>
                </div>
              );
            }}
          </For>
        </Show>
      </div>

      {/* Sticky Bottom Action Bar */}
      <Show when={totalUnresolvedCount() > 0}>
        <div class="flex h-9 shrink-0 items-center justify-between gap-2 border-t border-border bg-surface px-3">
          <div class="flex items-center gap-3 text-xs">
            <span class="text-fg-subtle tabular-nums">
              {totalUnresolvedCount()} unresolved
              <Show when={repliedUnresolvedCount() > 0}>
                <span class="text-ok">
                  {' '}
                  · {repliedUnresolvedCount()} replied
                </span>
              </Show>
            </span>
            <button
              type="button"
              onClick={selectAllUnresolved}
              class="text-fg-muted hover:text-fg cursor-pointer"
            >
              Select all
            </button>
            <button
              type="button"
              onClick={toggleExpandAll}
              class="text-fg-muted hover:text-fg cursor-pointer"
            >
              {expandAll() ? 'Collapse all' : 'Expand all'}
            </button>
          </div>

          <button
            type="button"
            disabled={selectedIds().length === 0 || sending()}
            onClick={() => void handleSendSelected()}
            class="inline-flex items-center gap-1.5 rounded bg-primary-bg hover:bg-primary-hover disabled:bg-surface-2 disabled:text-fg-subtle disabled:border disabled:border-border px-3 py-1 text-xs font-medium text-primary-fg transition cursor-pointer"
          >
            <IconSend class="h-3 w-3" />
            <span>
              {sending()
                ? 'Sending...'
                : selectedIds().length > 0
                  ? `Send (${selectedIds().length}) to Agent`
                  : 'Send to Agent'}
            </span>
          </button>
        </div>
      </Show>
    </div>
  );
}
