import {
  createEffect,
  createMemo,
  createSignal,
  For,
  lazy,
  onCleanup,
  onMount,
  Show,
  Suspense,
} from 'solid-js';
import { isMockMode } from '../lib/api';
import { isTypingContext } from '../lib/format';
import {
  activeAgentId,
  activeDeployments,
  activeDeploymentsError,
  activeDeploymentsLoading,
  cancelAgentDeploymentRun,
  hasActiveDeploymentRun,
  jenkinsConfig,
  loadAgentDeployments,
  loadJenkinsConfig,
  openPostDeployTests,
  pendingPostDeployTestsCount,
  rerunAgentDeploymentRun,
  reviewAgentDeploymentApproval,
  sendDeploymentFailureToAgent,
} from '../store/harborStore';
import type { DeploymentRun, RepoDeployments } from '../types';
import {
  IconCheck,
  IconChevronRight,
  IconGitBranch,
  IconRepo,
  IconRocket,
  IconRotate,
  IconSliders,
  IconX,
} from './Icons';
import { DeployEnvironmentsSection } from './deploy/DeployEnvironmentsSection';
import { DeployRunsSection } from './deploy/DeployRunsSection';
import { splitRepoSlug } from './deploy/deployHelpers';
import { createDeployComposer } from './deploy/createDeployComposer';

const DeployComposerDrawer = lazy(() =>
  import('./deploy/DeployComposerDrawer').then((m) => ({
    default: m.DeployComposerDrawer,
  })),
);
const JenkinsConfigPanel = lazy(() =>
  import('./deploy/JenkinsConfigPanel').then((m) => ({
    default: m.JenkinsConfigPanel,
  })),
);

export function DeployReviewView() {
  const [selectedRepoKey, setSelectedRepoKey] = createSignal<'all' | string>(
    'all',
  );
  const [runFilter, setRunFilter] = createSignal<'all' | 'failed'>('all');
  const [focusedRunId, setFocusedRunId] = createSignal<number | null>(null);
  const [expandedLogIds, setExpandedLogIds] = createSignal<number[]>([]);
  const [commentOpenId, setCommentOpenId] = createSignal<string | null>(null);
  const [approvalComments, setApprovalComments] = createSignal<
    Record<string, string>
  >({});

  // Jenkins config + transient feedback state
  const [jenkinsConfigOpen, setJenkinsConfigOpen] = createSignal(false);
  const [busyKey, setBusyKey] = createSignal<string | null>(null);
  const [actionError, setActionError] = createSignal<string | null>(null);
  const [toastMsg, setToastMsg] = createSignal<string | null>(null);
  const [failureDraft, setFailureDraft] = createSignal<{
    repo: string;
    run: DeploymentRun;
    prompt: string;
  } | null>(null);

  let toastTimer: number | undefined;
  const showToast = (msg: string) => {
    setToastMsg(msg);
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => setToastMsg(null), 3000);
  };

  const visibleRepos = createMemo<RepoDeployments[]>(() => {
    const list = activeDeployments();
    const key = selectedRepoKey();
    if (key === 'all') return list;
    return list.filter((r) => r.repo === key);
  });

  const composer = createDeployComposer({
    visibleRepos,
    selectedRepoKey,
    onBeforeOpen: () => setJenkinsConfigOpen(false),
    onToast: showToast,
    setActionError,
  });

  const isActiveRunState = (run: DeploymentRun) =>
    run.status === 'queued' ||
    run.status === 'in_progress' ||
    run.status === 'waiting';

  const selectRecentRuns = (runs: DeploymentRun[]): DeploymentRun[] => {
    const pickProvider = (list: DeploymentRun[], limit: number) => {
      const active = list.filter(isActiveRunState);
      const rest = list.filter((r) => !isActiveRunState(r));
      return [...active, ...rest].slice(0, limit);
    };
    const ghRuns = pickProvider(
      runs.filter((r) => r.provider !== 'jenkins'),
      3,
    );
    const jenkinsRuns = pickProvider(
      runs.filter((r) => r.provider === 'jenkins'),
      3,
    );
    const merged = [...ghRuns, ...jenkinsRuns];
    merged.sort((a, b) => {
      const aActive = isActiveRunState(a) ? 0 : 1;
      const bActive = isActiveRunState(b) ? 0 : 1;
      return aActive - bActive;
    });
    return merged;
  };

  const visibleRunsForRepo = (repo: RepoDeployments): DeploymentRun[] => {
    const recent = selectRecentRuns(repo.runs);
    return runFilter() === 'failed'
      ? recent.filter((r) => r.status === 'failure')
      : recent;
  };

  const flatRunIds = createMemo<number[]>(() =>
    visibleRepos().flatMap((r) => visibleRunsForRepo(r).map((run) => run.id)),
  );

  // Reset per-agent UI when switching sessions
  createEffect(() => {
    activeAgentId();
    setSelectedRepoKey('all');
    setRunFilter('all');
    setFocusedRunId(null);
    setExpandedLogIds([]);
    setCommentOpenId(null);
    setJenkinsConfigOpen(false);
    composer.resetComposer();
    setActionError(null);
    setFailureDraft(null);
  });

  // Poll live runs every 10s while active
  createEffect(() => {
    const id = activeAgentId();
    const active = hasActiveDeploymentRun();
    if (!id || !active || isMockMode()) return;
    const timer = window.setInterval(() => {
      void loadAgentDeployments(id, { refresh: true });
    }, 10000);
    onCleanup(() => window.clearInterval(timer));
  });

  onMount(() => {
    onCleanup(() => window.clearTimeout(toastTimer));
    void loadJenkinsConfig();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      if (e.key === 'Escape') {
        if (composer.composerOpen()) {
          e.preventDefault();
          e.stopPropagation();
          composer.setComposerOpen(false);
        } else if (failureDraft()) {
          e.preventDefault();
          setFailureDraft(null);
        } else if (commentOpenId()) {
          e.preventDefault();
          setCommentOpenId(null);
        }
        return;
      }

      if (isTypingContext(e.target) || composer.composerOpen() || jenkinsConfigOpen()) {
        return;
      }

      if (e.key === 'r') {
        const id = activeAgentId();
        if (id) {
          e.preventDefault();
          void loadAgentDeployments(id, { refresh: true });
          showToast('Refreshing deployments…');
        }
      } else if (e.key === 'd') {
        if (activeDeployments().length > 0) {
          e.preventDefault();
          composer.openComposer();
        }
      } else if (e.key === 'j' || e.key === 'k') {
        const ids = flatRunIds();
        if (ids.length === 0) return;
        e.preventDefault();
        const curIdx = focusedRunId() === null ? -1 : ids.indexOf(focusedRunId()!);
        const nextIdx =
          e.key === 'j'
            ? curIdx < ids.length - 1
              ? curIdx + 1
              : 0
            : curIdx > 0
              ? curIdx - 1
              : ids.length - 1;
        const nextId = ids[nextIdx];
        setFocusedRunId(nextId);
        document
          .querySelector(`[data-deploy-run-id="${nextId}"]`)
          ?.scrollIntoView({ block: 'nearest' });
      }
    };

    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown));
  });

  const handleApproval = async (
    repo: string,
    runId: number,
    environmentId: number,
    environmentName: string,
    state: 'approved' | 'rejected',
    commentKey: string,
  ) => {
    setActionError(null);
    setBusyKey(commentKey);
    try {
      await reviewAgentDeploymentApproval({
        repo,
        runId,
        environmentId,
        environmentName,
        state,
        comment: approvalComments()[commentKey]?.trim() || undefined,
      });
      setCommentOpenId(null);
      showToast(
        `${state === 'approved' ? 'Approved' : 'Rejected'} ${environmentName} deployment`,
      );
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Deployment action failed',
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleRerun = async (repo: string, run: DeploymentRun) => {
    const num = run.buildNumber ?? run.id;
    setActionError(null);
    setBusyKey(`rerun-${run.id}`);
    try {
      await rerunAgentDeploymentRun({
        repo,
        runId: run.id,
        failedOnly: true,
        provider: run.provider,
        workflowPath: run.workflowPath,
        buildNumber: run.buildNumber,
      });
      showToast(`Re-running #${num}`);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Deployment action failed',
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleCancel = async (repo: string, run: DeploymentRun) => {
    const num = run.buildNumber ?? run.id;
    setActionError(null);
    setBusyKey(`cancel-${run.id}`);
    try {
      await cancelAgentDeploymentRun({
        repo,
        runId: run.id,
        provider: run.provider,
        workflowPath: run.workflowPath,
        buildNumber: run.buildNumber,
      });
      showToast(`Cancelled #${num}`);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Deployment action failed',
      );
    } finally {
      setBusyKey(null);
    }
  };

  const handleSendFailure = async (e: SubmitEvent) => {
    e.preventDefault();
    const draft = failureDraft();
    if (!draft || !draft.prompt.trim()) return;
    const num = draft.run.buildNumber ?? draft.run.id;
    setActionError(null);
    setBusyKey(`send-${draft.run.id}`);
    try {
      await sendDeploymentFailureToAgent(draft.repo, draft.run, draft.prompt);
      setFailureDraft(null);
      showToast(`Sent #${num} logs to terminal`);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Deployment action failed',
      );
    } finally {
      setBusyKey(null);
    }
  };

  const hasJenkinsConfigured = createMemo(() => {
    const cfg = jenkinsConfig();
    if (visibleRepos().some((r) => (cfg.repoJobs[r.repo]?.length ?? 0) > 0)) {
      return true;
    }
    return visibleRepos().some(
      (r) =>
        r.workflows.some((w) => w.provider === 'jenkins') ||
        r.environments.some((e) => e.provider === 'jenkins'),
    );
  });

  const toggleLogs = (runId: number) => {
    setExpandedLogIds((prev) =>
      prev.includes(runId) ? prev.filter((x) => x !== runId) : [...prev, runId],
    );
  };

  const renderActionErrorBanner = () => (
    <Show when={actionError()}>
      {(err) => (
        <div
          role="alert"
          class="m-3 flex items-center justify-between gap-2 rounded border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger"
        >
          <span class="min-w-0 break-words">{err()}</span>
          <button
            type="button"
            aria-label="Dismiss error"
            onClick={() => setActionError(null)}
            class="shrink-0 rounded p-0.5 text-danger/80 hover:bg-canvas hover:text-danger transition cursor-pointer"
          >
            <IconX class="h-3 w-3" />
          </button>
        </div>
      )}
    </Show>
  );

  return (
    <div class="flex h-full flex-col min-h-0 bg-canvas">
      <Show
        when={!jenkinsConfigOpen()}
        fallback={
          <Suspense
            fallback={
              <div class="flex items-center justify-center h-full text-xs text-fg-muted">
                Loading Jenkins config…
              </div>
            }
          >
            <JenkinsConfigPanel
              repos={activeDeployments()}
              onClose={() => setJenkinsConfigOpen(false)}
              onSaved={(msg) => showToast(msg)}
            />
          </Suspense>
        }
      >
      <Show
        when={!composer.composerOpen() || !composer.composerRepoObj()}
        fallback={
          <Suspense
            fallback={
              <div class="flex items-center justify-center h-full text-xs text-fg-muted">
                Loading deploy composer…
              </div>
            }
          >
            <DeployComposerDrawer
              allRepos={activeDeployments()}
              composerRepoObj={composer.composerRepoObj()!}
              selectedComposerRepos={composer.selectedComposerRepos()}
              isMultiRepoDispatch={composer.isMultiRepoDispatch()}
              composerIntent={composer.composerIntent()}
              composerEnvironments={composer.composerEnvironments()}
              targetEnvName={composer.targetEnvName()}
              selectedEnvObj={composer.selectedEnvObj()}
              activeWorkflowObj={composer.activeWorkflowObj()}
              triggerMode={composer.triggerMode()}
              workflowPath={composer.workflowPath()}
              deployEnv={composer.deployEnv()}
              deployRef={composer.deployRef()}
              workflowInputs={composer.workflowInputs()}
              visibleWorkflowInputs={composer.visibleWorkflowInputs()}
              jenkinsStrategy={composer.jenkinsStrategy()}
              isTwoStageJenkins={composer.isTwoStageJenkins()}
              artifactBuildNumber={composer.artifactBuildNumber()}
              parsedArtifactBuildNum={composer.parsedArtifactBuildNum()}
              deployDescription={composer.deployDescription()}
              advancedOpen={composer.advancedOpen()}
              prodConfirm={composer.prodConfirm()}
              isProtectedTarget={composer.isProtectedTarget()}
              isProdConfirmed={composer.isProdConfirmed()}
              blockingIssueCount={composer.blockingIssueCount()}
              canDispatch={composer.canDispatch()}
              primaryCtaLabel={composer.primaryCtaLabel()}
              quickRefs={composer.quickRefs()}
              multiRepoPlans={composer.multiRepoPlans()}
              actionError={actionError()}
              onDismissActionError={() => setActionError(null)}
              onMountRefInput={composer.mountRefInput}
              onClose={() => composer.setComposerOpen(false)}
              onSubmit={composer.handleDispatch}
              onSubmitDispatch={() => void composer.submitDispatch()}
              onSelectAllRepos={composer.selectAllComposerRepos}
              onToggleRepo={composer.toggleComposerRepo}
              onSelectEnvironment={composer.selectEnvironment}
              onSetJenkinsStrategy={composer.setJenkinsStrategy}
              onSetArtifactBuildNumber={composer.setArtifactBuildNumber}
              onPickQuickRef={composer.pickQuickRef}
              onDeployRefInput={composer.handleDeployRefInput}
              onSelectWorkflow={composer.selectWorkflow}
              onUpdateWorkflowInput={composer.updateWorkflowInput}
              onSetProdConfirm={composer.setProdConfirm}
              onToggleAdvanced={composer.toggleAdvanced}
              onSetTriggerMode={composer.setTriggerMode}
              onSetDeployEnv={composer.setDeployEnv}
              onSetDeployDescription={composer.setDeployDescription}
              onJumpToTab={() => composer.setComposerOpen(false)}
            />
          </Suspense>
        }
      >
      {/* Slim Utility Bar */}
      <div class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 text-xs">
        <div class="no-scrollbar flex items-center gap-1.5 overflow-x-auto min-w-0">
          <Show
            when={activeDeployments().length > 1}
            fallback={
              <div class="flex items-center gap-2 min-w-0">
                <Show
                  when={activeDeployments()[0]}
                  fallback={
                    <span class="font-mono-code text-fg-muted truncate">
                      Deployments
                    </span>
                  }
                >
                  {(repoItem) => {
                    const parsed = () => splitRepoSlug(repoItem().repo);
                    return (
                      <>
                        <IconRepo class="h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                        <span class="font-mono-code truncate">
                          <Show when={parsed().owner}>
                            <span class="text-fg-subtle">
                              {parsed().owner}/
                            </span>
                          </Show>
                          <span class="font-medium text-fg">
                            {parsed().name}
                          </span>
                        </span>
                        <Show when={repoItem().currentBranch}>
                          <span class="hidden sm:inline-flex items-center gap-1 rounded border border-border bg-canvas px-1.5 py-0.5 font-mono-code text-2xs text-fg-muted shrink-0">
                            <IconGitBranch class="h-3 w-3 text-accent shrink-0" />
                            <span>{repoItem().currentBranch}</span>
                          </span>
                        </Show>
                      </>
                    );
                  }}
                </Show>
              </div>
            }
          >
            <button
              type="button"
              onClick={() => setSelectedRepoKey('all')}
              class={`shrink-0 rounded px-2 py-0.5 transition cursor-pointer ${
                selectedRepoKey() === 'all'
                  ? 'bg-surface-2 text-fg font-medium'
                  : 'text-fg-subtle hover:text-fg-muted'
              }`}
            >
              All ({activeDeployments().length})
            </button>
            <For each={activeDeployments()}>
              {(repo) => (
                <button
                  type="button"
                  onClick={() => setSelectedRepoKey(repo.repo)}
                  class={`shrink-0 rounded px-2 py-0.5 font-mono-code transition cursor-pointer ${
                    selectedRepoKey() === repo.repo
                      ? 'bg-surface-2 text-fg font-medium'
                      : 'text-fg-subtle hover:text-fg-muted'
                  }`}
                >
                  {repo.targetName}
                </button>
              )}
            </For>
          </Show>
        </div>

        <div class="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              composer.setComposerOpen(false);
              setJenkinsConfigOpen(true);
            }}
            title="Configure Jenkins integration"
            class="inline-flex h-6 items-center gap-1 rounded border border-border bg-canvas px-2 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
          >
            <IconSliders class="h-3 w-3" />
            <span>Jenkins</span>
            <Show when={hasJenkinsConfigured()}>
              <span class="h-1.5 w-1.5 rounded-full bg-ok" />
            </Show>
          </button>

          <button
            type="button"
            aria-label="Refresh deployments"
            title="Refresh deployments (r)"
            disabled={activeDeploymentsLoading()}
            onClick={() =>
              activeAgentId() &&
              void loadAgentDeployments(activeAgentId()!, { refresh: true })
            }
            class="flex h-6 w-6 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg disabled:opacity-45 transition cursor-pointer"
          >
            <IconRotate
              class={`h-3.5 w-3.5 ${activeDeploymentsLoading() ? 'animate-spin' : ''}`}
            />
          </button>

          <Show when={activeDeployments().length > 0}>
            <button
              type="button"
              onClick={() => composer.openComposer()}
              title="New deployment (d)"
              class="inline-flex h-6 items-center gap-1 rounded bg-primary-bg px-2.5 text-xs font-medium text-primary-fg hover:bg-primary-hover transition cursor-pointer"
            >
              <IconRocket class="h-3 w-3" />
              <span>Deploy</span>
            </button>
          </Show>
        </div>
      </div>

      {/* Hairline Indeterminate Fetch Indicator */}
      <Show when={activeDeploymentsLoading()}>
        <div
          aria-hidden="true"
          class="h-[2px] w-full shrink-0 overflow-hidden bg-surface-2/60"
        >
          <div class="deploy-beam h-full" />
        </div>
      </Show>

      {/* Main Scrollable Content */}
      <div class="flex-1 overflow-y-auto select-text">
        <Show when={pendingPostDeployTestsCount() > 0}>
          <div class="flex items-center justify-between gap-2 border-b border-border bg-surface/40 px-4 py-1.5 text-2xs">
            <span class="text-fg-muted">
              {pendingPostDeployTestsCount()} post-deploy test
              {pendingPostDeployTestsCount() === 1 ? '' : 's'} pending
            </span>
            <button
              type="button"
              onClick={() => openPostDeployTests()}
              class="inline-flex items-center gap-1 font-medium text-accent hover:underline cursor-pointer"
            >
              <span>Verify in Tests</span>
              <IconChevronRight class="h-3 w-3" />
            </button>
          </div>
        </Show>
        <Show when={activeDeploymentsError()}>
            {(err) => (
              <div class="m-4 flex items-center justify-between gap-2 rounded border border-danger-border bg-danger-bg px-3 py-2 text-xs text-danger">
                <span>{err()}</span>
                <button
                  type="button"
                  onClick={() =>
                    activeAgentId() &&
                    void loadAgentDeployments(activeAgentId()!, { refresh: true })
                  }
                  class="rounded border border-danger-border px-2 py-0.5 hover:bg-canvas cursor-pointer"
                >
                  Retry
                </button>
              </div>
            )}
          </Show>

          {renderActionErrorBanner()}

          <Show
            when={visibleRepos().length > 0}
            fallback={
              <Show
                when={activeDeploymentsLoading()}
                fallback={
                  <Show when={!activeDeploymentsError()}>
                    <div class="flex h-full flex-col items-center justify-center px-6 text-center">
                      <p class="text-sm font-medium text-fg-muted">
                        No changed repositories to deploy yet
                      </p>
                      <p class="mt-1 max-w-xs text-xs text-fg-subtle">
                        Edit files or create changes in a GitHub repo during this
                        session to inspect environments and trigger deployments.
                      </p>
                    </div>
                  </Show>
                }
              >
                <div
                  role="status"
                  aria-live="polite"
                  class="flex flex-col divide-y divide-border"
                >
                  {/* Telemetry Status Header */}
                  <div class="flex items-center gap-3 px-4 py-4 bg-surface/35">
                    <div class="relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full border border-border bg-surface">
                      <span class="deploy-orbit absolute inset-0 rounded-full border border-transparent border-t-accent border-r-accent/40" />
                      <IconRocket class="h-3.5 w-3.5 text-accent" />
                    </div>
                    <div class="min-w-0">
                      <div class="flex items-center gap-1.5 font-mono-code text-xs font-medium text-fg">
                        <span class="h-1.5 w-1.5 rounded-full bg-accent animate-pulse" />
                        <span>Syncing GitHub deployments…</span>
                      </div>
                      <div class="mt-0.5 font-mono-code text-2xs text-fg-subtle">
                        environments · workflows · last 3 runs
                      </div>
                    </div>
                  </div>

                  {/* Environments Skeleton */}
                  <div>
                    <div class="px-4 py-1.5 text-2xs font-semibold uppercase tracking-wider text-fg-subtle border-b border-border">
                      Environments
                    </div>
                    <div class="divide-y divide-border">
                      <For each={[0, 1]}>
                        {() => (
                          <div class="px-4 py-3 space-y-2">
                            <div class="flex items-center justify-between gap-3">
                              <div class="flex items-center gap-2">
                                <span class="h-2 w-2 rounded-full deploy-shimmer" />
                                <span class="h-3 w-20 rounded deploy-shimmer" />
                              </div>
                              <span class="h-2.5 w-10 rounded deploy-shimmer" />
                            </div>
                            <div class="flex items-center justify-between pl-4">
                              <span class="h-2.5 w-32 rounded deploy-shimmer" />
                              <span class="h-2.5 w-20 rounded deploy-shimmer" />
                            </div>
                          </div>
                        )}
                      </For>
                    </div>
                  </div>

                  {/* Recent Runs Skeleton (last 3) */}
                  <div>
                    <div class="px-4 py-1.5 text-2xs font-semibold uppercase tracking-wider text-fg-subtle border-b border-border">
                      Recent Runs
                    </div>
                    <div class="divide-y divide-border">
                      <For each={[0, 1, 2]}>
                        {() => (
                          <div class="px-4 py-3 space-y-2">
                            <div class="flex items-center justify-between gap-3">
                              <div class="flex items-center gap-2">
                                <span class="h-2 w-2 rounded-full deploy-shimmer" />
                                <span class="h-3 w-36 rounded deploy-shimmer" />
                                <span class="h-2.5 w-12 rounded deploy-shimmer" />
                              </div>
                            </div>
                            <div class="pl-4">
                              <span class="inline-block h-2.5 w-44 rounded deploy-shimmer" />
                            </div>
                          </div>
                        )}
                      </For>
                    </div>
                  </div>
                </div>
              </Show>
            }
          >
            <div class="divide-y divide-border">
              <For each={visibleRepos()}>
                {(repo) => (
                  <div>
                    <Show when={visibleRepos().length > 1}>
                      <div class="flex items-center justify-between border-b border-border bg-surface/50 px-4 py-1.5 text-2xs">
                        <span class="font-mono-code font-semibold text-fg">
                          {repo.repo}
                        </span>
                        <span class="text-fg-subtle">
                          default {repo.defaultBranch}
                        </span>
                      </div>
                    </Show>

                    <Show when={repo.jenkinsError}>
                      {(jErr) => (
                        <div class="flex items-center justify-between gap-2 border-b border-warn-border bg-warn-bg/40 px-4 py-1.5 text-2xs text-warn">
                          <span class="min-w-0 truncate">
                            Jenkins: {jErr()}
                          </span>
                          <button
                            type="button"
                            onClick={() => setJenkinsConfigOpen(true)}
                            class="shrink-0 rounded border border-warn-border px-1.5 py-0.5 font-medium hover:bg-canvas transition cursor-pointer"
                          >
                            Configure
                          </button>
                        </div>
                      )}
                    </Show>

                    <DeployEnvironmentsSection
                      repo={repo}
                      busyKey={busyKey()}
                      commentOpenId={commentOpenId()}
                      approvalComments={approvalComments()}
                      onToggleComment={(id) =>
                        setCommentOpenId((cur) => (cur === id ? null : id))
                      }
                      onApprovalCommentInput={(id, value) =>
                        setApprovalComments((prev) => ({ ...prev, [id]: value }))
                      }
                      onHandleApproval={(
                        repoSlug,
                        runId,
                        environmentId,
                        environmentName,
                        state,
                        commentKey,
                      ) =>
                        void handleApproval(
                          repoSlug,
                          runId,
                          environmentId,
                          environmentName,
                          state,
                          commentKey,
                        )
                      }
                      onOpenComposer={composer.openComposer}
                    />

                    <DeployRunsSection
                      repo={repo}
                      runs={visibleRunsForRepo(repo)}
                      runFilter={runFilter()}
                      failedRunCount={
                        selectRecentRuns(repo.runs).filter(
                          (r) => r.status === 'failure',
                        ).length
                      }
                      focusedRunId={focusedRunId()}
                      expandedLogIds={expandedLogIds()}
                      busyKey={busyKey()}
                      failureDraft={failureDraft()}
                      isActiveRunState={isActiveRunState}
                      onSetRunFilter={setRunFilter}
                      onFocusRun={setFocusedRunId}
                      onToggleLogs={toggleLogs}
                      onCancel={(repoSlug, run) =>
                        void handleCancel(repoSlug, run)
                      }
                      onRerun={(repoSlug, run) =>
                        void handleRerun(repoSlug, run)
                      }
                      onRollback={composer.openComposer}
                      onSetFailureDraft={setFailureDraft}
                      onUpdateFailurePrompt={(prompt) =>
                        setFailureDraft((prev) =>
                          prev ? { ...prev, prompt } : null,
                        )
                      }
                      onSendFailure={(e) => void handleSendFailure(e)}
                    />
                  </div>
                )}
              </For>
            </div>
          </Show>
      </div>
      </Show>
      </Show>

      {/* Subtle Transient Action Feedback */}
      <Show when={toastMsg()}>
        {(msg) => (
          <div
            role="status"
            aria-live="polite"
            class="flex h-7 shrink-0 items-center justify-between border-t border-border bg-surface px-4 text-2xs text-fg-muted"
          >
            <span class="flex items-center gap-1.5">
              <IconCheck class="h-3 w-3 text-ok" />
              <span>{msg()}</span>
            </span>
          </div>
        )}
      </Show>
    </div>
  );
}
