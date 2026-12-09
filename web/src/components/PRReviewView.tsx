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
import { TOKEN_CLASS, tokenizeCodeLine } from '../lib/syntax';
import type { CICheck, PullRequest } from '../types';
import {
  activeAgentId,
  activePlan,
  activePRs,
  activePRsError,
  activePRsLoading,
  getAgentReviewSummary,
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
import { RichInlineText } from './RichInlineText';

const CHECK_TEXT: Record<CICheck['status'], string> = {
  pass: 'text-ok',
  fail: 'text-danger',
  pending: 'text-warn',
};

function prKey(pr: PullRequest): string {
  return `${pr.targetId}:${pr.number}`;
}

export function PRReviewView() {
  const [selectedPRKey, setSelectedPRKey] = createSignal<'all' | string>('all');
  const [selectedIds, setSelectedIds] = createSignal<string[]>([]);
  const [collapsedIds, setCollapsedIds] = createSignal<Record<string, boolean>>(
    {},
  );
  const [sending, setSending] = createSignal(false);

  createEffect(() => {
    activeAgentId();
    setSelectedPRKey('all');
    setSelectedIds([]);
    setCollapsedIds({});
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

  const toggleCollapsed = (id: string) => {
    setCollapsedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const allUnresolvedCollapsed = createMemo(() => {
    const map = collapsedIds();
    let count = 0;
    for (const pr of visiblePRs()) {
      for (const t of pr.threads) {
        if (t.resolved) continue;
        count++;
        if (!map[t.id]) return false;
      }
    }
    return count > 0;
  });

  const toggleCollapseAll = () => {
    if (allUnresolvedCollapsed()) {
      setCollapsedIds({});
      return;
    }
    const next: Record<string, boolean> = {};
    for (const pr of visiblePRs()) {
      for (const t of pr.threads) {
        if (!t.resolved) next[t.id] = true;
      }
    }
    setCollapsedIds(next);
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

  const handleSendSelected = async () => {
    const ids = selectedIds();
    if (ids.length === 0 || sending()) return;
    setSending(true);
    try {
      await sendPRThreadsToAgent(ids);
      setSelectedIds([]);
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
                return (
                  <button
                    type="button"
                    onClick={() => setSelectedPRKey(key())}
                    class={`inline-flex shrink-0 items-center gap-1 rounded px-2 py-0.5 font-mono-code transition cursor-pointer ${
                      isSelected()
                        ? 'bg-surface-2 text-fg font-medium'
                        : 'text-fg-subtle hover:text-fg-muted'
                    }`}
                  >
                    <span>{pr.targetName}</span>
                    <span class="text-fg-subtle">#{pr.number}</span>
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

      <div class="flex-1 overflow-y-auto divide-y divide-border select-text">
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
              <div class="p-4 space-y-3">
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
              const unresolved = () => pr.threads.filter((t) => !t.resolved);
              const resolved = () => pr.threads.filter((t) => t.resolved);

              return (
                <div>
                  {/* Flat PR Header */}
                  <div class="bg-surface px-3.5 py-2.5 border-b border-border space-y-1.5">
                    <div class="flex items-start justify-between gap-2">
                      <div class="min-w-0">
                        <div class="flex items-center gap-2 text-xs">
                          <span class="font-mono-code font-medium text-fg-muted">
                            {pr.targetName} · #{pr.number}
                          </span>
                          <span class="font-mono-code text-2xs uppercase text-ok">
                            {pr.state}
                          </span>
                        </div>
                        <h3 class="mt-0.5 text-md font-medium text-fg leading-snug">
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
                          class="inline-flex shrink-0 items-center gap-1 rounded px-1.5 py-0.5 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg"
                        >
                          <span>GitHub</span>
                          <IconExternal class="h-3 w-3" />
                        </a>
                      </div>
                    </div>

                    {/* Review approvals / status */}
                    <Show
                      when={
                        (pr.approvedBy?.length ?? 0) > 0 ||
                        (pr.changesRequestedBy?.length ?? 0) > 0 ||
                        (pr.state === 'open' &&
                          pr.reviewDecision === 'review_required')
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
                            pr.reviewDecision === 'review_required'
                          }
                        >
                          <span class="inline-flex items-center rounded border border-border bg-canvas px-1.5 py-0.5 text-2xs text-fg-subtle">
                            Review required
                          </span>
                        </Show>
                      </div>
                    </Show>

                    {/* Quiet inline CI checks */}
                    <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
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
                  </div>

                  {/* Unresolved Threads (flat list) */}
                  <Show
                    when={unresolved().length > 0}
                    fallback={
                      <div class="px-3.5 py-3 text-xs text-fg-subtle">
                        {pr.threads.length === 0
                          ? 'No review threads or comments yet.'
                          : 'All review threads resolved.'}
                      </div>
                    }
                  >
                    <div class="divide-y divide-border">
                      <For each={unresolved()}>
                        {(thread) => {
                          const isChecked = () =>
                            selectedIds().includes(thread.id);
                          const isCollapsed = () =>
                            Boolean(collapsedIds()[thread.id]);
                          const tokens = tokenizeCodeLine(thread.codeSnippet);
                          const replies = () => thread.replies ?? [];
                          const replyCount = () =>
                            Math.max(
                              thread.replyCount ?? 0,
                              replies().length,
                            );
                          return (
                            <div
                              class={`px-3.5 py-2.5 transition ${
                                isChecked()
                                  ? 'bg-surface-2'
                                  : 'hover:bg-surface/60'
                              }`}
                            >
                              <div class="flex items-start gap-2.5">
                                <input
                                  type="checkbox"
                                  aria-label={
                                    thread.filePath
                                      ? `Select comment on ${thread.filePath}:${thread.lineNumber}`
                                      : `Select comment from @${thread.author}`
                                  }
                                  checked={isChecked()}
                                  onChange={() => toggleThread(thread.id)}
                                  class="mt-0.5 rounded border-border-strong bg-canvas accent-accent cursor-pointer shrink-0"
                                />
                                <div class="min-w-0 flex-1 space-y-1.5">
                                  <div class="flex items-center justify-between gap-2 text-xs">
                                    <button
                                      type="button"
                                      aria-expanded={!isCollapsed()}
                                      title={
                                        isCollapsed()
                                          ? 'Expand comment'
                                          : 'Minimize comment'
                                      }
                                      onClick={() => toggleCollapsed(thread.id)}
                                      class="flex items-center gap-1.5 min-w-0 flex-1 text-left cursor-pointer group"
                                    >
                                      <Show
                                        when={isCollapsed()}
                                        fallback={
                                          <IconChevronDown class="h-3 w-3 shrink-0 text-fg-subtle group-hover:text-fg transition" />
                                        }
                                      >
                                        <IconChevronRight class="h-3 w-3 shrink-0 text-fg-subtle group-hover:text-fg transition" />
                                      </Show>
                                      <span class="font-medium text-fg shrink-0">
                                        @{thread.author}
                                      </span>
                                      <Show
                                        when={thread.filePath}
                                        fallback={
                                          <span class="rounded border border-border bg-surface-2 px-1.5 py-0.5 text-2xs font-medium text-fg-muted shrink-0">
                                            {thread.kind === 'review'
                                              ? thread.reviewState
                                                ? `Review · ${thread.reviewState.replace('_', ' ')}`
                                                : 'Review comment'
                                              : 'General comment'}
                                          </span>
                                        }
                                      >
                                        <span class="truncate font-mono-code text-fg-subtle">
                                          {thread.filePath}:{thread.lineNumber}
                                        </span>
                                      </Show>
                                      <Show when={replyCount() > 0}>
                                        <span class="inline-flex shrink-0 items-center gap-1 rounded border border-ok-border bg-ok-bg px-1.5 py-0.5 text-2xs font-medium text-ok">
                                          <IconCheck class="h-2.5 w-2.5" />
                                          <span>
                                            {replyCount() === 1
                                              ? 'Replied'
                                              : `${replyCount()} replies`}
                                          </span>
                                        </span>
                                      </Show>
                                    </button>
                                    <div class="flex items-center gap-1.5 shrink-0">
                                      <span class="text-fg-subtle">
                                        {thread.createdAt}
                                      </span>
                                      <Show when={safeExternalUrl(thread.url)}>
                                        <a
                                          href={safeExternalUrl(thread.url)}
                                          target="_blank"
                                          rel="noreferrer"
                                          title="Open review comment on GitHub"
                                          onClick={(e) => e.stopPropagation()}
                                          class="inline-flex items-center text-fg-subtle hover:text-fg transition"
                                        >
                                          <IconExternal class="h-3 w-3" />
                                        </a>
                                      </Show>
                                    </div>
                                  </div>

                                  <Show
                                    when={!isCollapsed()}
                                    fallback={
                                      <p
                                        onClick={() =>
                                          toggleCollapsed(thread.id)
                                        }
                                        class="truncate pl-4 text-xs text-fg-subtle cursor-pointer hover:text-fg-muted"
                                      >
                                        {thread.body}
                                      </p>
                                    }
                                  >
                                    <Show when={thread.codeSnippet}>
                                      <pre class="border-l-2 border-border-strong bg-surface px-2.5 py-1 font-mono-code text-xs overflow-x-auto whitespace-pre">
                                        <For each={tokens}>
                                          {(tok) => (
                                            <span class={TOKEN_CLASS[tok.kind]}>
                                              {tok.text}
                                            </span>
                                          )}
                                        </For>
                                      </pre>
                                    </Show>

                                    <p class="text-sm leading-relaxed text-fg-muted whitespace-pre-wrap break-words">
                                      <RichInlineText text={thread.body} />
                                    </p>

                                    <Show when={replies().length > 0}>
                                      <div class="mt-2 space-y-2 border-l-2 border-ok-border/70 pl-2.5">
                                        <For each={replies()}>
                                          {(reply) => (
                                            <div class="space-y-0.5 text-xs">
                                              <div class="flex items-center justify-between gap-2">
                                                <span class="font-medium text-fg">
                                                  @{reply.author}
                                                </span>
                                                <div class="flex items-center gap-1.5 shrink-0">
                                                  <span class="text-fg-subtle">
                                                    {reply.createdAt}
                                                  </span>
                                                  <Show
                                                    when={safeExternalUrl(
                                                      reply.url,
                                                    )}
                                                  >
                                                    <a
                                                      href={safeExternalUrl(
                                                        reply.url,
                                                      )}
                                                      target="_blank"
                                                      rel="noreferrer"
                                                      title="Open reply on GitHub"
                                                      onClick={(e) =>
                                                        e.stopPropagation()
                                                      }
                                                      class="inline-flex items-center text-fg-subtle hover:text-fg transition"
                                                    >
                                                      <IconExternal class="h-2.5 w-2.5" />
                                                    </a>
                                                  </Show>
                                                </div>
                                              </div>
                                              <p class="text-xs leading-relaxed text-fg-muted whitespace-pre-wrap break-words">
                                                <RichInlineText text={reply.body} />
                                              </p>
                                            </div>
                                          )}
                                        </For>
                                        <Show
                                          when={replyCount() > replies().length}
                                        >
                                          <a
                                            href={safeExternalUrl(
                                              thread.url || pr.url,
                                            )}
                                            target="_blank"
                                            rel="noreferrer"
                                            onClick={(e) => e.stopPropagation()}
                                            class="inline-flex items-center gap-1 text-2xs text-fg-subtle hover:text-fg transition"
                                          >
                                            <span>
                                              +
                                              {replyCount() - replies().length}{' '}
                                              more{' '}
                                              {replyCount() -
                                                replies().length ===
                                              1
                                                ? 'reply'
                                                : 'replies'}
                                            </span>
                                            <IconExternal class="h-2.5 w-2.5" />
                                          </a>
                                        </Show>
                                      </div>
                                    </Show>
                                  </Show>
                                </div>
                              </div>
                            </div>
                          );
                        }}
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
                      <div class="mt-2 space-y-1.5 pl-2 border-l border-border">
                        <For each={resolved()}>
                          {(thread) => {
                            const count = () =>
                              Math.max(
                                thread.replyCount ?? 0,
                                thread.replies?.length ?? 0,
                              );
                            return (
                              <div>
                                <span class="text-fg-muted">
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
                                <p class="mt-0.5 text-fg-subtle whitespace-pre-wrap break-words">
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
              onClick={toggleCollapseAll}
              class="text-fg-muted hover:text-fg cursor-pointer"
            >
              {allUnresolvedCollapsed() ? 'Expand all' : 'Minimize all'}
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
