import { createMemo, createSignal, For, Show } from 'solid-js';
import { isMockMode } from '../lib/api';
import {
  activeAgents,
  archivedAgents,
  closeOverview,
  getAgentReviewSummary,
  getAgentStats,
  globalStats,
  globalStatsError,
  globalStatsLoading,
  refreshOverview,
  selectAgent,
  state,
} from '../store/harborStore';
import type { GlobalPRSummary } from '../types';
import { AGENT_STATUS_META } from './AgentMeta';
import {
  IconCheck,
  IconChevronRight,
  IconExternal,
  IconGitBranch,
  IconOverview,
  IconRotate,
  IconX,
} from './Icons';

type PRBucket = 'openPRs' | 'reviewRequested' | 'mergedToday' | 'reviewedToday';

interface PRSignalBadge {
  label: string;
  cls: string;
}

interface AttentionChip {
  label: string;
  tone: 'warn' | 'danger' | 'neutral';
}

function resolvePRSignals(pr: GlobalPRSummary): {
  glyph: 'ok' | 'danger' | 'warn' | 'muted';
  badges: PRSignalBadge[];
} {
  const badges: PRSignalBadge[] = [];
  let glyph: 'ok' | 'danger' | 'warn' | 'muted' = 'muted';

  if (pr.state === 'merged') {
    return {
      glyph: 'ok',
      badges: [{ label: 'Merged', cls: 'border-ok-border bg-ok-bg text-ok' }],
    };
  }
  if (pr.state === 'draft') {
    return {
      glyph: 'muted',
      badges: [
        { label: 'Draft', cls: 'border-border bg-surface-2 text-fg-subtle' },
      ],
    };
  }

  if (pr.checksState === 'failing') {
    glyph = 'danger';
    badges.push({
      label: 'CI failing',
      cls: 'border-danger-border bg-danger-bg text-danger',
    });
  }
  if (pr.reviewDecision === 'CHANGES_REQUESTED') {
    if (glyph === 'muted') glyph = 'warn';
    badges.push({
      label: 'Changes requested',
      cls: 'border-warn-border bg-warn-bg text-warn',
    });
  }
  if (pr.unresolvedThreads > 0 && badges.length < 2) {
    if (glyph === 'muted') glyph = 'warn';
    badges.push({
      label: `${pr.unresolvedThreads} unresolved`,
      cls: 'border-warn-border bg-warn-bg text-warn',
    });
  }
  if (badges.length === 0) {
    if (pr.reviewDecision === 'APPROVED' && pr.checksState === 'passing') {
      glyph = 'ok';
      badges.push({
        label: 'Ready',
        cls: 'border-ok-border bg-ok-bg text-ok',
      });
    } else if (pr.checksState === 'pending') {
      badges.push({
        label: 'Checks running',
        cls: 'border-info-border bg-info-bg text-info',
      });
    }
  }

  return { glyph, badges: badges.slice(0, 2) };
}

function PRStatusGlyph(props: { kind: 'ok' | 'danger' | 'warn' | 'muted' }) {
  return (
    <Show
      when={props.kind === 'ok'}
      fallback={
        <Show
          when={props.kind === 'danger'}
          fallback={
            <span class="mt-[3px] flex h-4 w-4 shrink-0 items-center justify-center">
              <span
                class={`h-2 w-2 rounded-full ${
                  props.kind === 'warn' ? 'bg-warn' : 'bg-fg-subtle/70'
                }`}
              />
            </span>
          }
        >
          <span class="mt-[3px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-danger-bg text-danger">
            <IconX class="h-2.5 w-2.5" />
          </span>
        </Show>
      }
    >
      <span class="mt-[3px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-ok-bg text-ok">
        <IconCheck class="h-2.5 w-2.5" />
      </span>
    </Show>
  );
}

export function OverviewView() {
  const [prTab, setPrTab] = createSignal<PRBucket>('openPRs');
  const [prFilter, setPrFilter] = createSignal('');

  const stats = () => globalStats();
  const bannerError = () => globalStatsError() || stats()?.githubError || null;

  const liveWorkspace = createMemo(() => {
    const active = activeAgents();
    const archived = archivedAgents();
    let workingSessions = 0;
    let needsAttention = 0;
    let idleSessions = 0;
    let totalAdditions = 0;
    let totalDeletions = 0;
    let totalFilesChanged = 0;
    let pendingPlans = 0;
    let openIssues = 0;
    let pendingTests = 0;
    let pendingPostDeployTests = 0;

    for (const ag of active) {
      if (ag.status === 'working' || ag.status === 'starting') {
        workingSessions++;
      } else if (ag.status === 'needs_attention') {
        needsAttention++;
      } else {
        idleSessions++;
      }
      const s = getAgentStats(ag);
      totalAdditions += s.additions;
      totalDeletions += s.deletions;
      totalFilesChanged += s.filesChanged;

      const plan = state.plansByAgent[ag.id];
      if (plan && plan.status === 'draft') {
        pendingPlans++;
      }
      const issues = state.issuesByAgent[ag.id] ?? [];
      openIssues += issues.filter((i) => i.status === 'open').length;

      const tests = state.testsByAgent[ag.id] ?? [];
      for (const tc of tests) {
        if (
          tc.status === 'pending' ||
          tc.status === 'running' ||
          tc.status === 'failed'
        ) {
          pendingTests++;
          if (tc.stage === 'post_deploy') {
            pendingPostDeployTests++;
          }
        }
      }
    }

    return {
      activeSessions: active.length,
      workingSessions,
      needsAttention,
      idleSessions,
      archivedSessions: archived.length,
      totalAdditions,
      totalDeletions,
      totalFilesChanged,
      pendingPlans,
      openIssues,
      pendingTests,
      pendingPostDeployTests,
    };
  });

  const attentionQueue = createMemo(() => {
    const items: Array<{
      id: string;
      name: string;
      status: (typeof state.agents)[number]['status'];
      chips: AttentionChip[];
    }> = [];
    for (const ag of activeAgents()) {
      const chips: AttentionChip[] = [];
      if (ag.status === 'needs_attention') {
        chips.push({
          label: ag.statusDetail || 'Needs input',
          tone: 'warn',
        });
      }
      const plan = state.plansByAgent[ag.id];
      if (plan?.status === 'draft') {
        chips.push({ label: 'Draft plan', tone: 'neutral' });
      }
      const summary = getAgentReviewSummary(ag.id);
      if (summary.blockingIssues > 0) {
        chips.push({
          label: `${summary.blockingIssues} high/crit`,
          tone: 'danger',
        });
      } else if (summary.openIssues > 0) {
        chips.push({
          label: `${summary.openIssues} issue${summary.openIssues === 1 ? '' : 's'}`,
          tone: 'warn',
        });
      }
      if (summary.unansweredDecisions > 0) {
        chips.push({
          label: `${summary.unansweredDecisions} decision${summary.unansweredDecisions === 1 ? '' : 's'}`,
          tone: 'warn',
        });
      }
      const failedTests = (state.testsByAgent[ag.id] ?? []).filter(
        (t) => t.status === 'failed',
      ).length;
      if (failedTests > 0) {
        chips.push({
          label: `${failedTests} failed test${failedTests === 1 ? '' : 's'}`,
          tone: 'danger',
        });
      }
      if (chips.length > 0) {
        items.push({
          id: ag.id,
          name: ag.name,
          status: ag.status,
          chips,
        });
      }
    }
    return items;
  });

  const findLinkedAgent = (
    pr: GlobalPRSummary,
  ): { id: string; name: string } | null => {
    if (pr.linkedAgentId) {
      const exact = state.agents.find((a) => a.id === pr.linkedAgentId);
      if (exact) return { id: exact.id, name: exact.name };
    }
    const repoName = pr.repo.split('/').pop()?.toLowerCase() ?? '';
    for (const ag of state.agents) {
      if (ag.archived) continue;
      for (const tgt of ag.targets) {
        if (
          tgt.prNumber === pr.number &&
          (!repoName || tgt.name.toLowerCase() === repoName)
        ) {
          return { id: ag.id, name: ag.name };
        }
        if (pr.headBranch && tgt.branch && tgt.branch === pr.headBranch) {
          return { id: ag.id, name: ag.name };
        }
      }
    }
    return null;
  };

  const activePRList = createMemo<GlobalPRSummary[]>(() => {
    const s = stats();
    if (!s) return [];
    const list = s[prTab()] ?? [];
    const q = prFilter().trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (pr) =>
        pr.title.toLowerCase().includes(q) ||
        pr.repo.toLowerCase().includes(q) ||
        pr.headBranch.toLowerCase().includes(q) ||
        pr.author.toLowerCase().includes(q) ||
        `#${pr.number}`.includes(q),
    );
  });

  const prTabs = createMemo(() => {
    const s = stats();
    return [
      { id: 'openPRs' as const, label: 'Your Open', count: s?.openPRs.length ?? 0 },
      {
        id: 'reviewRequested' as const,
        label: 'Review Requested',
        count: s?.reviewRequested.length ?? 0,
      },
      {
        id: 'mergedToday' as const,
        label: 'Merged Today',
        count: s?.mergedToday.length ?? 0,
      },
      {
        id: 'reviewedToday' as const,
        label: 'Reviewed Today',
        count: s?.reviewedToday.length ?? 0,
      },
    ];
  });

  const todayLabel = () =>
    stats()?.today.date ||
    new Date().toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    });

  return (
    <div class="flex h-full flex-col bg-canvas">
      {/* 40px Header */}
      <div class="flex h-10 shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-4">
        <div class="flex items-center gap-2.5 min-w-0">
          <IconOverview class="h-3.5 w-3.5 shrink-0 text-accent" />
          <span class="text-[13px] font-semibold text-fg">Overview</span>
          <Show when={stats()?.viewerLogin}>
            <span class="font-mono-code text-xs text-fg-muted truncate">
              @{stats()!.viewerLogin}
            </span>
          </Show>
          <span class="hidden sm:inline text-xs text-fg-subtle">
            · {todayLabel()}
          </span>
          <Show when={isMockMode()}>
            <span class="hidden sm:inline font-mono-code text-[10px] text-fg-subtle">
              preview
            </span>
          </Show>
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            disabled={globalStatsLoading()}
            onClick={() => refreshOverview()}
            title="Refresh global stats"
            class="inline-flex h-6 items-center gap-1 rounded px-2 text-2xs text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-45 transition cursor-pointer"
          >
            <IconRotate
              class={`h-3 w-3 ${globalStatsLoading() ? 'animate-spin' : ''}`}
            />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => closeOverview()}
            class="inline-flex h-6 items-center gap-1.5 rounded border border-border bg-canvas px-2 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
          >
            <span>Workbench</span>
            <kbd class="font-mono-code text-[10px] text-fg-subtle">Esc</kbd>
          </button>
        </div>
      </div>

      {/* Centered, Max-Width Scrollable Body */}
      <div class="flex-1 overflow-y-auto select-text">
        <div class="mx-auto max-w-[1260px] px-5 py-5 space-y-5">
          <Show when={bannerError()}>
            {(err) => (
              <div class="flex items-center justify-between gap-2 rounded-lg border border-warn-border bg-warn-bg/50 px-3.5 py-2 text-xs text-warn">
                <span class="min-w-0 truncate">
                  GitHub stats unavailable: {err()}
                </span>
                <button
                  type="button"
                  onClick={() => refreshOverview()}
                  class="shrink-0 rounded border border-warn-border px-2 py-0.5 text-2xs hover:bg-canvas transition cursor-pointer"
                >
                  Retry
                </button>
              </div>
            )}
          </Show>

          {/* Balanced Two-Panel Today Digest */}
          <div class="grid grid-cols-1 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)] gap-4">
            {/* GitHub Today */}
            <section class="rounded-lg border border-border bg-surface/45 px-4 py-3.5">
              <div class="flex items-center justify-between gap-2">
                <span class="text-[10px] font-semibold uppercase tracking-wider text-fg-subtle">
                  GitHub Today
                </span>
                <span class="text-[10px] text-fg-subtle">
                  Click to filter
                </span>
              </div>

              <div class="mt-2.5 grid grid-cols-3 gap-2">
                <button
                  type="button"
                  onClick={() => setPrTab('mergedToday')}
                  class={`rounded-md px-2 py-1.5 text-left transition cursor-pointer ${
                    prTab() === 'mergedToday'
                      ? 'bg-surface-2/80 ring-1 ring-border-strong'
                      : 'hover:bg-surface-2/50'
                  }`}
                >
                  <div class="text-[22px] font-semibold tabular-nums leading-none text-ok">
                    {stats()?.today.prsMerged ?? 0}
                  </div>
                  <div class="mt-1.5 text-[11px] text-fg-muted">Merged</div>
                </button>

                <button
                  type="button"
                  onClick={() => setPrTab('openPRs')}
                  class={`rounded-md px-2 py-1.5 text-left transition cursor-pointer ${
                    prTab() === 'openPRs'
                      ? 'bg-surface-2/80 ring-1 ring-border-strong'
                      : 'hover:bg-surface-2/50'
                  }`}
                >
                  <div class="text-[22px] font-semibold tabular-nums leading-none text-fg">
                    {stats()?.today.prsOpened ?? 0}
                  </div>
                  <div class="mt-1.5 text-[11px] text-fg-muted">Opened</div>
                </button>

                <button
                  type="button"
                  onClick={() => setPrTab('reviewedToday')}
                  class={`rounded-md px-2 py-1.5 text-left transition cursor-pointer ${
                    prTab() === 'reviewedToday'
                      ? 'bg-surface-2/80 ring-1 ring-border-strong'
                      : 'hover:bg-surface-2/50'
                  }`}
                >
                  <div class="text-[22px] font-semibold tabular-nums leading-none text-fg">
                    {stats()?.today.prsReviewed ?? 0}
                  </div>
                  <div class="mt-1.5 text-[11px] text-fg-muted">Reviewed</div>
                </button>
              </div>
            </section>

            {/* Harbor Today */}
            <section class="rounded-lg border border-border bg-surface/45 px-4 py-3.5">
              <div class="flex items-center justify-between gap-2">
                <span class="text-[10px] font-semibold uppercase tracking-wider text-fg-subtle">
                  Harbor Today
                </span>
              </div>

              <div class="mt-2.5 grid grid-cols-5 gap-2">
                <div class="px-1 py-1.5">
                  <div class="text-[22px] font-semibold tabular-nums leading-none text-fg">
                    {stats()?.today.plansApproved ?? 0}
                  </div>
                  <div class="mt-1.5 text-[11px] text-fg-muted truncate">
                    Plans
                  </div>
                </div>
                <div class="px-1 py-1.5">
                  <div class="text-[22px] font-semibold tabular-nums leading-none text-fg">
                    {stats()?.today.testsPassed ?? 0}
                  </div>
                  <div class="mt-1.5 text-[11px] text-fg-muted truncate">
                    Tests
                  </div>
                </div>
                <div class="px-1 py-1.5">
                  <div class="text-[22px] font-semibold tabular-nums leading-none text-fg">
                    {stats()?.today.commentsPosted ?? 0}
                  </div>
                  <div class="mt-1.5 text-[11px] text-fg-muted truncate">
                    Comments
                  </div>
                </div>
                <div class="px-1 py-1.5">
                  <div class="text-[22px] font-semibold tabular-nums leading-none text-fg">
                    {stats()?.today.deploysTriggered ?? 0}
                  </div>
                  <div class="mt-1.5 text-[11px] text-fg-muted truncate">
                    Deploys
                  </div>
                </div>
                <div class="px-1 py-1.5">
                  <div class="text-[22px] font-semibold tabular-nums leading-none text-fg">
                    {stats()?.today.sessionsStarted ?? 0}
                  </div>
                  <div class="mt-1.5 text-[11px] text-fg-muted truncate">
                    Sessions
                  </div>
                </div>
              </div>
            </section>
          </div>

          {/* Main 2-Column Content */}
          <div class="grid grid-cols-1 lg:grid-cols-[minmax(0,1fr)_340px] gap-5 items-start">
            {/* Left: Pull Requests Card */}
            <section class="rounded-lg border border-border bg-surface/30 overflow-hidden">
              <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface/50 px-3.5 py-2">
                <div class="flex flex-wrap items-center gap-1">
                  <For each={prTabs()}>
                    {(tab) => {
                      const active = () => prTab() === tab.id;
                      return (
                        <button
                          type="button"
                          onClick={() => setPrTab(tab.id)}
                          class={`inline-flex h-6 items-center gap-1.5 rounded-md px-2.5 text-xs transition cursor-pointer ${
                            active()
                              ? 'bg-surface-2 text-fg font-medium shadow-[inset_0_0_0_1px_var(--border-strong)]'
                              : 'text-fg-muted hover:bg-surface-2/60 hover:text-fg'
                          }`}
                        >
                          <span>{tab.label}</span>
                          <span class="font-mono-code text-[11px] tabular-nums text-fg-subtle">
                            {tab.count}
                          </span>
                        </button>
                      );
                    }}
                  </For>
                </div>

                <input
                  type="search"
                  value={prFilter()}
                  onInput={(e) => setPrFilter(e.currentTarget.value)}
                  placeholder="Filter PRs…"
                  class="h-6 w-40 sm:w-48 rounded-md border border-border bg-canvas px-2 text-xs text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
                />
              </div>

              <Show
                when={activePRList().length > 0}
                fallback={
                  <div class="flex h-40 items-center justify-center text-xs text-fg-subtle">
                    {!stats() && globalStatsLoading()
                      ? 'Loading pull requests from GitHub…'
                      : prFilter().trim()
                        ? 'No pull requests match your filter'
                        : 'No pull requests in this queue'}
                  </div>
                }
              >
                <div class="divide-y divide-border/50">
                  <For each={activePRList()}>
                    {(pr) => {
                      const sig = () => resolvePRSignals(pr);
                      const linked = () => findLinkedAgent(pr);
                      return (
                        <div class="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5 px-4 py-3 hover:bg-surface/50 transition-colors">
                          <div class="flex items-start gap-2.5 min-w-0 flex-1">
                            <PRStatusGlyph kind={sig().glyph} />

                            <div class="min-w-0 flex-1">
                              <a
                                href={pr.url}
                                target="_blank"
                                rel="noreferrer"
                                class="block text-[13.5px] font-medium leading-snug text-fg hover:text-accent transition-colors"
                              >
                                {pr.title}
                              </a>

                              <div class="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-fg-muted">
                                <span class="font-mono-code text-fg-subtle">
                                  {pr.repo} #{pr.number}
                                </span>
                                <span class="inline-flex items-center gap-1 font-mono-code text-fg-muted truncate max-w-[200px]">
                                  <IconGitBranch class="h-3 w-3 shrink-0 text-fg-subtle" />
                                  <span class="truncate">{pr.headBranch}</span>
                                </span>
                                <Show
                                  when={
                                    prTab() === 'reviewRequested' ||
                                    prTab() === 'reviewedToday'
                                  }
                                >
                                  <span class="text-fg-subtle">
                                    @{pr.author}
                                  </span>
                                </Show>
                              </div>
                            </div>
                          </div>

                          <div class="flex flex-wrap items-center gap-2 shrink-0 pl-6 sm:pl-0">
                            <For each={sig().badges}>
                              {(badge) => (
                                <span
                                  class={`rounded border px-1.5 py-0.5 font-mono-code text-[10px] leading-none ${badge.cls}`}
                                >
                                  {badge.label}
                                </span>
                              )}
                            </For>

                            <span class="font-mono-code text-xs tabular-nums">
                              <span class="text-ok">+{pr.additions}</span>{' '}
                              <span class="text-danger">-{pr.deletions}</span>
                            </span>

                            <span class="text-xs text-fg-subtle tabular-nums w-14 text-right">
                              {pr.updatedAt}
                            </span>

                            <Show when={linked()}>
                              {(ag) => (
                                <button
                                  type="button"
                                  onClick={() => selectAgent(ag().id)}
                                  class="inline-flex h-6 items-center gap-1 rounded border border-border-strong bg-surface px-2 text-2xs font-medium text-fg hover:bg-surface-2 transition cursor-pointer"
                                >
                                  <span>{ag().name}</span>
                                  <IconChevronRight class="h-3 w-3 text-fg-subtle" />
                                </button>
                              )}
                            </Show>

                            <a
                              href={pr.url}
                              target="_blank"
                              rel="noreferrer"
                              aria-label={`Open PR #${pr.number} on GitHub`}
                              title="Open on GitHub"
                              class="flex h-6 w-6 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg transition"
                            >
                              <IconExternal class="h-3.5 w-3.5" />
                            </a>
                          </div>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </Show>
            </section>

            {/* Right Column: Workspace Pulse + Needs Attention */}
            <div class="space-y-4">
              {/* Workspace Pulse Card */}
              <section class="rounded-lg border border-border bg-surface/40 overflow-hidden">
                <div class="flex items-center justify-between border-b border-border px-3.5 py-2">
                  <span class="text-[10px] font-semibold uppercase tracking-wider text-fg-subtle">
                    Workspace Pulse
                  </span>
                  <span class="font-mono-code text-[11px] tabular-nums text-fg-muted">
                    {liveWorkspace().activeSessions} active ·{' '}
                    {liveWorkspace().workingSessions} run
                  </span>
                </div>

                <div class="grid grid-cols-2 divide-x divide-y divide-border/50">
                  <div class="px-3.5 py-3">
                    <div
                      class={`text-lg font-semibold tabular-nums leading-none ${
                        liveWorkspace().pendingPlans > 0
                          ? 'text-warn'
                          : 'text-fg'
                      }`}
                    >
                      {liveWorkspace().pendingPlans}
                    </div>
                    <div class="mt-1 text-[11px] text-fg-muted">Draft plans</div>
                  </div>

                  <div class="px-3.5 py-3">
                    <div
                      class={`text-lg font-semibold tabular-nums leading-none ${
                        liveWorkspace().openIssues > 0 ? 'text-warn' : 'text-fg'
                      }`}
                    >
                      {liveWorkspace().openIssues}
                    </div>
                    <div class="mt-1 text-[11px] text-fg-muted">Open issues</div>
                  </div>

                  <div class="px-3.5 py-3">
                    <div class="text-lg font-semibold tabular-nums leading-none text-fg">
                      {liveWorkspace().pendingTests}
                    </div>
                    <div class="mt-1 text-[11px] text-fg-muted">
                      Pending tests
                      <Show when={liveWorkspace().pendingPostDeployTests > 0}>
                        <span class="text-info ml-1">
                          ({liveWorkspace().pendingPostDeployTests} deploy)
                        </span>
                      </Show>
                    </div>
                  </div>

                  <div class="px-3.5 py-3">
                    <Show
                      when={liveWorkspace().totalFilesChanged > 0}
                      fallback={
                        <>
                          <div class="text-lg font-semibold leading-none text-fg-muted">
                            Clean
                          </div>
                          <div class="mt-1 text-[11px] text-fg-subtle">
                            Uncommitted diff
                          </div>
                        </>
                      }
                    >
                      <div class="font-mono-code text-sm font-semibold tabular-nums leading-none">
                        <span class="text-ok">
                          +{liveWorkspace().totalAdditions}
                        </span>{' '}
                        <span class="text-danger">
                          -{liveWorkspace().totalDeletions}
                        </span>
                      </div>
                      <div class="mt-1 text-[11px] text-fg-muted">
                        {liveWorkspace().totalFilesChanged} file
                        {liveWorkspace().totalFilesChanged === 1 ? '' : 's'}{' '}
                        changed
                      </div>
                    </Show>
                  </div>
                </div>

                <Show when={liveWorkspace().archivedSessions > 0}>
                  <div class="flex items-center justify-between border-t border-border/50 px-3.5 py-2 text-xs text-fg-subtle">
                    <span>Archived sessions</span>
                    <span class="font-mono-code tabular-nums">
                      {liveWorkspace().archivedSessions}
                    </span>
                  </div>
                </Show>
              </section>

              {/* Needs Attention Card */}
              <section class="rounded-lg border border-border bg-surface/40 overflow-hidden">
                <div class="flex items-center justify-between border-b border-border px-3.5 py-2">
                  <span class="text-[10px] font-semibold uppercase tracking-wider text-fg-subtle">
                    Needs Attention
                  </span>
                  <span class="font-mono-code text-[11px] tabular-nums text-fg-subtle">
                    {attentionQueue().length}
                  </span>
                </div>

                <Show
                  when={attentionQueue().length > 0}
                  fallback={
                    <div class="px-3.5 py-5 text-xs text-fg-subtle">
                      All active sessions look clear.
                    </div>
                  }
                >
                  <div class="divide-y divide-border/50">
                    <For each={attentionQueue()}>
                      {(item) => {
                        const meta = () => AGENT_STATUS_META[item.status];
                        return (
                          <button
                            type="button"
                            onClick={() => selectAgent(item.id)}
                            class="flex w-full items-start justify-between gap-2 px-3.5 py-3 text-left hover:bg-surface/70 transition-colors cursor-pointer"
                          >
                            <div class="flex items-start gap-2.5 min-w-0">
                              <span
                                class={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${meta().dotClass}`}
                              />
                              <div class="min-w-0">
                                <div class="text-[13px] font-medium text-fg truncate">
                                  {item.name}
                                </div>
                                <div class="mt-1.5 flex flex-wrap gap-1">
                                  <For each={item.chips}>
                                    {(chip) => (
                                      <span
                                        class={`rounded border px-1.5 py-0.5 text-[10px] leading-none ${
                                          chip.tone === 'danger'
                                            ? 'border-danger-border bg-danger-bg text-danger'
                                            : chip.tone === 'warn'
                                              ? 'border-warn-border bg-warn-bg text-warn'
                                              : 'border-border bg-canvas text-fg-muted'
                                        }`}
                                      >
                                        {chip.label}
                                      </span>
                                    )}
                                  </For>
                                </div>
                              </div>
                            </div>
                            <IconChevronRight class="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                          </button>
                        );
                      }}
                    </For>
                  </div>
                </Show>
              </section>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
