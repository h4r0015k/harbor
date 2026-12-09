import {
  createEffect,
  createMemo,
  createSignal,
  For,
  onCleanup,
  onMount,
  Show,
} from 'solid-js';
import { isMockMode } from '../lib/api';
import { isTypingContext, safeExternalUrl } from '../lib/format';
import {
  activeAgentId,
  activeDeployments,
  activeDeploymentsError,
  activeDeploymentsLoading,
  activeDiffs,
  activeIssues,
  cancelAgentDeploymentRun,
  dispatchAgentDeployment,
  hasActiveDeploymentRun,
  jenkinsConfig,
  loadAgentDeployments,
  loadJenkinsConfig,
  openPostDeployTests,
  pendingPostDeployTestsCount,
  rerunAgentDeploymentRun,
  reviewAgentDeploymentApproval,
  sendDeploymentFailureToAgent,
  setReviewTab,
} from '../store/harborStore';
import type {
  DeploymentEnvironment,
  DeploymentRun,
  RepoDeployments,
  WorkflowOption,
} from '../types';
import {
  IconCheck,
  IconChevronDown,
  IconChevronLeft,
  IconChevronRight,
  IconExternal,
  IconGitBranch,
  IconPlay,
  IconRepo,
  IconRocket,
  IconRotate,
  IconSend,
  IconShield,
  IconSliders,
  IconStop,
  IconX,
} from './Icons';
import {
  formatDefaultFailurePrompt,
  isProdEnvName,
  runTitleAlreadyHasEnv,
  splitRepoSlug,
  STATE_DOT,
} from './deploy/deployHelpers';
import { JenkinsConfigPanel } from './deploy/JenkinsConfigPanel';

const BRANCH_PARAM_NAMES = new Set(['branch', 'git_branch', 'branch_name', 'ref']);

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

  // In-pane deployment composer & Jenkins config state
  const [jenkinsConfigOpen, setJenkinsConfigOpen] = createSignal(false);
  const [composerOpen, setComposerOpen] = createSignal(false);
  const [composerRepo, setComposerRepo] = createSignal('');
  const [composerIntent, setComposerIntent] = createSignal<'deploy' | 'rollback'>(
    'deploy',
  );
  const [rollbackSha, setRollbackSha] = createSignal('');
  const [triggerMode, setTriggerMode] = createSignal<'workflow' | 'deployment'>(
    'workflow',
  );
  const [workflowPath, setWorkflowPath] = createSignal('');
  const [deployEnv, setDeployEnv] = createSignal('staging');
  const [deployRef, setDeployRef] = createSignal('');
  const [workflowInputs, setWorkflowInputs] = createSignal<
    Record<string, string>
  >({});
  const [jenkinsStrategy, setJenkinsStrategy] = createSignal<
    'build_and_deploy' | 'build_only' | 'deploy_artifact'
  >('build_and_deploy');
  const [artifactBuildNumber, setArtifactBuildNumber] = createSignal('');
  const [deployDescription, setDeployDescription] = createSignal('');
  const [advancedOpen, setAdvancedOpen] = createSignal(false);
  const [prodConfirm, setProdConfirm] = createSignal('');
  const [submitting, setSubmitting] = createSignal(false);
  let refInputEl: HTMLInputElement | undefined;

  // Per-row & transient feedback state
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

  const failedRunCount = createMemo(() =>
    visibleRepos().reduce(
      (sum, r) =>
        sum +
        selectRecentRuns(r.runs).filter((run) => run.status === 'failure')
          .length,
      0,
    ),
  );

  const visibleRunsForRepo = (repo: RepoDeployments): DeploymentRun[] => {
    const recent = selectRecentRuns(repo.runs);
    return runFilter() === 'failed'
      ? recent.filter((r) => r.status === 'failure')
      : recent;
  };

  const flatRunIds = createMemo<number[]>(() =>
    visibleRepos().flatMap((r) => visibleRunsForRepo(r).map((run) => run.id)),
  );

  const composerRepoObj = createMemo<RepoDeployments | undefined>(() => {
    const list = activeDeployments();
    return (
      list.find((r) => r.repo === composerRepo()) ?? visibleRepos()[0] ?? list[0]
    );
  });

  const activeWorkflowObj = createMemo<WorkflowOption | undefined>(() => {
    const repoObj = composerRepoObj();
    if (!repoObj) return undefined;
    return (
      repoObj.workflows.find((w) => w.path === workflowPath()) ??
      repoObj.workflows[0]
    );
  });

  const syncInputsForWorkflow = (
    wf?: WorkflowOption,
    preferEnv?: string,
    preferRef?: string,
  ) => {
    const defaults: Record<string, string> = {};
    if (wf?.inputs) {
      for (const spec of wf.inputs) {
        if (preferRef && BRANCH_PARAM_NAMES.has(spec.name.toLowerCase())) {
          defaults[spec.name] = preferRef;
        } else {
          defaults[spec.name] = spec.default ?? '';
        }
      }
    }
    if (preferEnv && wf?.inputs?.some((i) => i.name === 'environment')) {
      defaults.environment = preferEnv;
    }
    setWorkflowInputs(defaults);
  };

  const updateBranchInputsIfSynced = (
    nextRef: string,
    prevRef?: string,
    force = false,
  ) => {
    const wf = activeWorkflowObj();
    if (!wf?.inputs) return;
    const branchSpecs = wf.inputs.filter((spec) =>
      BRANCH_PARAM_NAMES.has(spec.name.toLowerCase()),
    );
    if (branchSpecs.length === 0) return;
    setWorkflowInputs((prev) => {
      const next = { ...prev };
      let changed = false;
      for (const spec of branchSpecs) {
        const cur = prev[spec.name] ?? '';
        if (
          force ||
          cur === '' ||
          (prevRef !== undefined && cur === prevRef) ||
          (spec.default !== undefined && cur === spec.default)
        ) {
          next[spec.name] = nextRef;
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  };

  const resetJenkinsStageState = (wf?: WorkflowOption) => {
    setJenkinsStrategy('build_and_deploy');
    const latest = wf?.recentArtifacts?.[0]?.number;
    setArtifactBuildNumber(latest ? String(latest) : '');
  };

  const openComposer = (opts?: {
    repo?: RepoDeployments;
    ref?: string;
    environment?: string;
    workflowPath?: string;
    intent?: 'deploy' | 'rollback';
    jenkinsStrategy?: 'build_and_deploy' | 'build_only' | 'deploy_artifact';
    artifactBuildNumber?: string;
  }) => {
    const repoObj = opts?.repo ?? visibleRepos()[0] ?? activeDeployments()[0];
    if (!repoObj) return;
    setJenkinsConfigOpen(false);
    setComposerRepo(repoObj.repo);
    const intent = opts?.intent ?? 'deploy';
    setComposerIntent(intent);
    setRollbackSha(intent === 'rollback' ? (opts?.ref ?? '') : '');
    const wf =
      (opts?.workflowPath &&
        repoObj.workflows.find((w) => w.path === opts.workflowPath)) ||
      (opts?.environment &&
        repoObj.workflows.find(
          (w) => w.provider === 'jenkins' && w.environment === opts.environment,
        )) ||
      repoObj.workflows[0];
    const wfEnvSpec = wf?.inputs?.find((i) => i.name === 'environment');
    const wfDefaultEnv = wfEnvSpec?.default || wfEnvSpec?.options?.[0];
    const preferredEnv =
      opts?.environment ??
      wf?.environment ??
      wfDefaultEnv ??
      repoObj.environments[0]?.name ??
      'staging';
    const nextRef =
      opts?.ref ?? repoObj.currentBranch ?? wf?.defaultRef ?? repoObj.defaultBranch;
    setTriggerMode(wf ? 'workflow' : 'deployment');
    setWorkflowPath(wf?.path ?? '');
    setDeployEnv(preferredEnv);
    resetJenkinsStageState(wf);
    if (opts?.jenkinsStrategy) {
      setJenkinsStrategy(opts.jenkinsStrategy);
    }
    if (opts?.artifactBuildNumber) {
      setArtifactBuildNumber(opts.artifactBuildNumber);
    }
    syncInputsForWorkflow(wf, preferredEnv, nextRef);
    setDeployRef(nextRef);
    setDeployDescription('');
    setAdvancedOpen(false);
    setProdConfirm('');
    setComposerOpen(true);
    queueMicrotask(() => refInputEl?.focus());
  };

  const selectEnvironment = (envName: string) => {
    setDeployEnv(envName);
    setProdConfirm('');
    const repoObj = composerRepoObj();
    const matchedJenkinsWf = repoObj?.workflows.find(
      (w) => w.provider === 'jenkins' && w.environment === envName,
    );
    if (matchedJenkinsWf) {
      setTriggerMode('workflow');
      setWorkflowPath(matchedJenkinsWf.path);
      resetJenkinsStageState(matchedJenkinsWf);
      syncInputsForWorkflow(matchedJenkinsWf, envName, deployRef().trim());
      return;
    }
    const curWf = activeWorkflowObj();
    if (curWf?.provider === 'jenkins') {
      const ghWf = repoObj?.workflows.find((w) => w.provider !== 'jenkins');
      if (ghWf) {
        setWorkflowPath(ghWf.path);
        resetJenkinsStageState(ghWf);
        syncInputsForWorkflow(ghWf, envName, deployRef().trim());
        return;
      }
    }
    if (curWf?.inputs?.some((i) => i.name === 'environment')) {
      setWorkflowInputs((prev) => ({ ...prev, environment: envName }));
    }
  };

  // Reset per-agent UI when switching sessions
  createEffect(() => {
    activeAgentId();
    setSelectedRepoKey('all');
    setRunFilter('all');
    setFocusedRunId(null);
    setExpandedLogIds([]);
    setCommentOpenId(null);
    setJenkinsConfigOpen(false);
    setComposerOpen(false);
    setComposerIntent('deploy');
    setRollbackSha('');
    setActionError(null);
    setFailureDraft(null);
    setProdConfirm('');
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
        if (composerOpen()) {
          e.preventDefault();
          e.stopPropagation();
          setComposerOpen(false);
        } else if (failureDraft()) {
          e.preventDefault();
          setFailureDraft(null);
        } else if (commentOpenId()) {
          e.preventDefault();
          setCommentOpenId(null);
        }
        return;
      }

      if (isTypingContext(e.target) || composerOpen() || jenkinsConfigOpen()) {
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
          openComposer();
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

  const targetEnvName = createMemo(() => {
    if (triggerMode() === 'deployment') return deployEnv().trim();
    return (
      workflowInputs().environment?.trim() ||
      deployEnv().trim() ||
      composerRepoObj()?.environments[0]?.name ||
      ''
    );
  });

  const composerEnvironments = createMemo<DeploymentEnvironment[]>(() => {
    const repoObj = composerRepoObj();
    if (!repoObj) return [];
    const out = [...repoObj.environments];
    const seen = new Set(out.map((e) => e.name));
    for (const wf of repoObj.workflows) {
      if (wf.provider === 'jenkins' && wf.environment && !seen.has(wf.environment)) {
        seen.add(wf.environment);
        out.push({
          id: -wf.id,
          provider: 'jenkins',
          name: wf.environment,
          protected: isProdEnvName(wf.environment),
          state: 'inactive',
          ref: repoObj.defaultBranch || 'main',
          sha: '',
          actor: '',
          updatedAt: 'never',
        });
      }
    }
    if (triggerMode() === 'workflow') {
      const envSpec = activeWorkflowObj()?.inputs?.find(
        (i) => i.name === 'environment',
      );
      if (envSpec?.options && envSpec.options.length > 0) {
        envSpec.options.forEach((name, idx) => {
          if (!seen.has(name)) {
            seen.add(name);
            out.push({
              id: -(idx + 1),
              name,
              protected: isProdEnvName(name),
              state: 'inactive',
              ref: repoObj.defaultBranch || 'main',
              sha: '',
              actor: '',
              updatedAt: 'never',
            });
          }
        });
      }
    }
    return out;
  });

  const selectedEnvObj = createMemo<DeploymentEnvironment | undefined>(() => {
    const envName = targetEnvName();
    if (!envName) return undefined;
    return (
      composerEnvironments().find((e) => e.name === envName) ??
      composerRepoObj()?.environments.find((e) => e.name === envName)
    );
  });

  const visibleWorkflowInputs = createMemo(() => {
    const inputs = activeWorkflowObj()?.inputs ?? [];
    if (composerEnvironments().length > 0) {
      return inputs.filter((spec) => spec.name !== 'environment');
    }
    return inputs;
  });

  const isTwoStageJenkins = createMemo(() => {
    const wf = activeWorkflowObj();
    return (
      triggerMode() === 'workflow' &&
      wf?.provider === 'jenkins' &&
      Boolean(wf.buildJobPath)
    );
  });

  const isProtectedTarget = createMemo(() => {
    if (isTwoStageJenkins() && jenkinsStrategy() === 'build_only') {
      return false;
    }
    const envName = targetEnvName();
    if (!envName) return false;
    const matched = selectedEnvObj();
    return Boolean(matched?.protected || isProdEnvName(envName));
  });

  const isProdConfirmed = createMemo(
    () => !isProtectedTarget() || prodConfirm().trim() === targetEnvName(),
  );

  const blockingIssueCount = createMemo(
    () =>
      activeIssues().filter(
        (i) =>
          i.status === 'open' &&
          (i.severity === 'critical' || i.severity === 'high'),
      ).length,
  );

  const parsedArtifactBuildNum = createMemo(() => {
    const raw = artifactBuildNumber().trim();
    if (!/^\d+$/.test(raw)) return 0;
    const n = Number.parseInt(raw, 10);
    return Number.isSafeInteger(n) && n > 0 ? n : 0;
  });

  const canDispatch = createMemo(() => {
    if (submitting()) return false;
    const repoObj = composerRepoObj();
    if (!repoObj) return false;
    if (isTwoStageJenkins() && jenkinsStrategy() === 'deploy_artifact') {
      if (parsedArtifactBuildNum() <= 0) return false;
    } else if (!deployRef().trim()) {
      return false;
    }
    if (triggerMode() === 'workflow' && !workflowPath()) return false;
    if (triggerMode() === 'deployment' && !deployEnv().trim()) return false;
    if (!isProdConfirmed()) {
      return false;
    }
    return true;
  });

  const primaryCtaLabel = createMemo(() => {
    if (submitting()) return 'Dispatching…';
    const env = targetEnvName();
    if (composerIntent() === 'rollback') {
      return env ? `Rollback ${env}` : 'Rollback deploy';
    }
    if (isTwoStageJenkins()) {
      if (jenkinsStrategy() === 'build_only') {
        return 'Build artifact';
      }
      if (jenkinsStrategy() === 'deploy_artifact') {
        const num = parsedArtifactBuildNum();
        if (num > 0) {
          return env ? `Deploy #${num} to ${env}` : `Deploy #${num}`;
        }
        return env ? `Deploy artifact to ${env}` : 'Deploy artifact';
      }
      return env ? `Build & deploy to ${env}` : 'Build & deploy';
    }
    return env ? `Deploy to ${env}` : 'Dispatch deploy';
  });

  const submitDispatch = async () => {
    const repoObj = composerRepoObj();
    if (!repoObj || !canDispatch()) return;
    setActionError(null);
    setSubmitting(true);
    try {
      const wf = activeWorkflowObj();
      const twoStage = isTwoStageJenkins();
      const strategy = jenkinsStrategy();
      const buildNum = parsedArtifactBuildNum();
      const pickedArtifact = wf?.recentArtifacts?.find(
        (a) => a.number === buildNum,
      );
      const ref =
        twoStage && strategy === 'deploy_artifact'
          ? pickedArtifact?.branch ||
            deployRef().trim() ||
            repoObj.currentBranch ||
            repoObj.defaultBranch
          : deployRef().trim();
      const env = targetEnvName();
      await dispatchAgentDeployment({
        targetId: repoObj.targetId,
        repo: repoObj.repo,
        provider: triggerMode() === 'workflow' ? wf?.provider : 'github',
        mode: triggerMode(),
        workflowPath: triggerMode() === 'workflow' ? workflowPath() : undefined,
        buildJobPath: twoStage ? wf?.buildJobPath : undefined,
        jenkinsStrategy: twoStage ? strategy : undefined,
        artifactBuildNumber:
          twoStage && strategy === 'deploy_artifact' ? buildNum : undefined,
        environment: env || undefined,
        ref,
        inputs: triggerMode() === 'workflow' ? workflowInputs() : undefined,
        description: deployDescription().trim() || undefined,
      });
      setComposerOpen(false);
      setProdConfirm('');
      if (twoStage && strategy === 'build_only') {
        showToast(`Started artifact build on ${ref}`);
      } else if (twoStage && strategy === 'build_and_deploy') {
        showToast(
          `Started artifact build → auto-deploy to ${env || 'target'}`,
        );
      } else if (twoStage && strategy === 'deploy_artifact') {
        showToast(`Deploying artifact #${buildNum} to ${env || 'target'}`);
      } else {
        showToast(`Dispatched ${env || 'deploy'} on ${ref}`);
      }
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Deployment action failed',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleDispatch = async (e: SubmitEvent) => {
    e.preventDefault();
    await submitDispatch();
  };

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

  const quickRefs = createMemo(() => {
    const repoObj = composerRepoObj();
    if (!repoObj) return [];
    const seen = new Set<string>();
    const refs: string[] = [];
    const candidates = [
      rollbackSha() || undefined,
      repoObj.currentBranch,
      repoObj.defaultBranch,
    ];
    for (const r of candidates) {
      if (r && !seen.has(r)) {
        seen.add(r);
        refs.push(r);
      }
    }
    return refs;
  });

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
          <JenkinsConfigPanel
            repos={activeDeployments()}
            onClose={() => setJenkinsConfigOpen(false)}
            onSaved={(msg) => showToast(msg)}
          />
        }
      >
      <Show
        when={!composerOpen() || !composerRepoObj()}
        fallback={
          <form
            onSubmit={handleDispatch}
            onKeyDown={(e) => {
              if (
                (e.metaKey || e.ctrlKey) &&
                e.key === 'Enter' &&
                canDispatch()
              ) {
                e.preventDefault();
                void submitDispatch();
              }
            }}
            class="flex h-full flex-col min-h-0 bg-canvas"
          >
            {/* Sticky Sub-Header */}
            <div class="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border bg-surface px-3 text-xs">
              <div class="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => setComposerOpen(false)}
                  title="Back to deployments (Esc)"
                  class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer shrink-0"
                >
                  <IconChevronLeft class="h-3.5 w-3.5" />
                  <span>Back</span>
                </button>
                <span class="h-3.5 w-px bg-border shrink-0" />
                <span class="font-semibold text-fg truncate">
                  {composerIntent() === 'rollback' ? 'Rollback' : 'New deployment'}
                </span>
                <Show when={composerIntent() === 'rollback'}>
                  <span class="rounded border border-border bg-surface-2 px-1.5 py-0.5 font-mono-code text-2xs text-fg-muted shrink-0">
                    rollback
                  </span>
                </Show>
              </div>
              <span class="font-mono-code text-2xs text-fg-subtle truncate">
                {composerRepoObj()!.repo}
              </span>
            </div>

            {/* Scrollable Form Body */}
            <div class="flex-1 overflow-y-auto divide-y divide-border text-xs select-text">
              {renderActionErrorBanner()}
              {/* Target Repo Picker (only when session spans multiple repos) */}
              <Show when={activeDeployments().length > 1}>
                <div class="px-4 py-3.5 space-y-1.5">
                  <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                    Repository
                  </div>
                  <div class="flex flex-wrap gap-1.5">
                    <For each={activeDeployments()}>
                      {(r) => (
                        <button
                          type="button"
                          onClick={() => openComposer({ repo: r })}
                          class={`rounded border px-2.5 py-1 font-mono-code transition cursor-pointer ${
                            composerRepoObj()!.repo === r.repo
                              ? 'border-accent bg-surface-2 text-fg font-medium'
                              : 'border-border bg-surface/40 text-fg-muted hover:border-border-strong hover:text-fg'
                          }`}
                        >
                          {r.targetName}
                        </button>
                      )}
                    </For>
                  </div>
                </div>
              </Show>

              {/* Target Environment + Currently Live Context Strip */}
              <Show when={composerEnvironments().length > 0}>
                <div class="px-4 py-3.5 space-y-2.5">
                  <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                    Target environment
                  </div>
                  <div class="flex flex-wrap gap-1.5">
                    <For each={composerEnvironments()}>
                      {(env) => {
                        const active = () => targetEnvName() === env.name;
                        return (
                          <button
                            type="button"
                            onClick={() => selectEnvironment(env.name)}
                            class={`inline-flex items-center gap-1.5 rounded border px-2.5 py-1 transition cursor-pointer ${
                              active()
                                ? 'border-accent bg-surface-2 text-fg font-medium'
                                : 'border-border bg-surface/40 text-fg-muted hover:border-border-strong hover:text-fg'
                            }`}
                          >
                            <span
                              class={`h-1.5 w-1.5 rounded-full ${STATE_DOT[env.state].dot}`}
                            />
                            <span>{env.name}</span>
                            <Show when={env.protected}>
                              <IconShield class="h-3 w-3 text-fg-subtle" />
                            </Show>
                          </button>
                        );
                      }}
                    </For>
                  </div>

                  <Show when={selectedEnvObj()}>
                    {(env) => {
                      const nextRef = () => deployRef().trim();
                      const showDiff = () =>
                        Boolean(
                          nextRef() &&
                            nextRef() !== env().ref &&
                            nextRef() !== env().sha,
                        );
                      const liveMeta = () =>
                        [env().ref, env().sha].filter(Boolean).join(' · ');
                      return (
                        <div class="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 rounded border border-border/70 bg-surface/70 px-2.5 py-1.5 font-mono-code text-2xs text-fg-subtle">
                          <span class="truncate">
                            Live: {liveMeta() || 'not deployed'}
                            <Show when={showDiff()}>
                              <span class="text-fg-muted">
                                {' '}
                                → {nextRef()}
                              </span>
                            </Show>
                          </span>
                          <span class="shrink-0">{env().updatedAt}</span>
                        </div>
                      );
                    }}
                  </Show>
                </div>
              </Show>

              {/* 2-Stage Jenkins Pipeline Strategy (Build & Auto-deploy vs Build only vs Deploy existing artifact) */}
              <Show when={isTwoStageJenkins()}>
                <div class="px-4 py-3.5 space-y-2.5">
                  <div class="flex items-center justify-between gap-2">
                    <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                      Pipeline stage
                    </span>
                    <span class="rounded border border-info-border/50 bg-info-bg/35 px-1.5 py-px font-mono-code text-[10px] text-info">
                      {jenkinsStrategy() === 'build_and_deploy'
                        ? '2-step auto-chain'
                        : jenkinsStrategy() === 'build_only'
                          ? 'step 1 only'
                          : 'step 2 only'}
                    </span>
                  </div>

                  <div class="grid grid-cols-3 gap-1 rounded border border-border-strong bg-surface/50 p-1">
                    <button
                      type="button"
                      onClick={() => setJenkinsStrategy('build_and_deploy')}
                      class={`rounded px-2 py-1.5 text-left transition cursor-pointer ${
                        jenkinsStrategy() === 'build_and_deploy'
                          ? 'bg-surface-2 text-fg font-medium shadow-xs'
                          : 'text-fg-muted hover:text-fg'
                      }`}
                    >
                      <div class="text-xs truncate">Build &amp; deploy</div>
                      <div class="text-[10px] text-fg-subtle truncate">
                        Auto-chain 1 → 2
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setJenkinsStrategy('build_only')}
                      class={`rounded px-2 py-1.5 text-left transition cursor-pointer ${
                        jenkinsStrategy() === 'build_only'
                          ? 'bg-surface-2 text-fg font-medium shadow-xs'
                          : 'text-fg-muted hover:text-fg'
                      }`}
                    >
                      <div class="text-xs truncate">Build only</div>
                      <div class="text-[10px] text-fg-subtle truncate">
                        Step 1 · no deploy
                      </div>
                    </button>
                    <button
                      type="button"
                      onClick={() => setJenkinsStrategy('deploy_artifact')}
                      class={`rounded px-2 py-1.5 text-left transition cursor-pointer ${
                        jenkinsStrategy() === 'deploy_artifact'
                          ? 'bg-surface-2 text-fg font-medium shadow-xs'
                          : 'text-fg-muted hover:text-fg'
                      }`}
                    >
                      <div class="text-xs truncate">Deploy artifact</div>
                      <div class="text-[10px] text-fg-subtle truncate">
                        Step 2 · existing #
                      </div>
                    </button>
                  </div>

                  <Show
                    when={jenkinsStrategy() === 'deploy_artifact'}
                    fallback={
                      <Show
                        when={jenkinsStrategy() === 'build_only'}
                        fallback={
                          <div class="rounded border border-border/70 bg-surface/70 px-2.5 py-2 space-y-1 font-mono-code text-2xs">
                            <div class="flex items-center gap-1.5 text-fg">
                              <span class="text-fg-subtle">1.</span>
                              <span class="truncate">
                                Build {activeWorkflowObj()?.buildJobPath}
                              </span>
                            </div>
                            <div class="flex items-center gap-1.5 text-fg-muted">
                              <span class="text-fg-subtle">2.</span>
                              <span class="truncate">
                                Auto-deploy {activeWorkflowObj()?.path}
                              </span>
                            </div>
                          </div>
                        }
                      >
                        <div class="rounded border border-border/70 bg-surface/70 px-2.5 py-2 space-y-1 font-mono-code text-2xs">
                          <div class="flex items-center gap-1.5 text-fg">
                            <span class="text-fg-subtle">1.</span>
                            <span class="truncate">
                              Build {activeWorkflowObj()?.buildJobPath}
                            </span>
                          </div>
                          <div class="text-[10px] text-fg-subtle">
                            Stops after artifact — does not auto-deploy
                          </div>
                        </div>
                      </Show>
                    }
                  >
                    <div class="space-y-2">
                      <Show
                        when={
                          (activeWorkflowObj()?.recentArtifacts?.length ?? 0) >
                          0
                        }
                      >
                        <div class="divide-y divide-border rounded border border-border bg-surface/40 overflow-hidden">
                          <For each={activeWorkflowObj()!.recentArtifacts}>
                            {(art) => {
                              const picked = () =>
                                parsedArtifactBuildNum() === art.number;
                              return (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setArtifactBuildNumber(String(art.number))
                                  }
                                  class={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left transition cursor-pointer ${
                                    picked()
                                      ? 'bg-surface-2 text-fg'
                                      : 'text-fg-muted hover:bg-surface/60 hover:text-fg'
                                  }`}
                                >
                                  <div class="flex items-center gap-2 min-w-0 font-mono-code text-2xs">
                                    <span class="font-semibold text-fg shrink-0 tabular-nums">
                                      #{art.number}
                                    </span>
                                    <Show when={art.branch}>
                                      <span class="truncate">{art.branch}</span>
                                    </Show>
                                    <Show when={art.sha}>
                                      <span class="rounded bg-canvas px-1 py-px text-[10px] text-fg-subtle shrink-0">
                                        {art.sha}
                                      </span>
                                    </Show>
                                  </div>
                                  <div class="flex items-center gap-1.5 shrink-0">
                                    <span class="font-mono-code text-[10px] text-fg-subtle">
                                      {art.createdAt}
                                    </span>
                                    <Show when={picked()}>
                                      <IconCheck class="h-3 w-3 text-accent shrink-0" />
                                    </Show>
                                  </div>
                                </button>
                              );
                            }}
                          </For>
                        </div>
                      </Show>

                      <label class="flex items-center gap-2">
                        <span class="text-2xs text-fg-muted shrink-0">
                          Artifact build #
                        </span>
                        <input
                          type="text"
                          inputMode="numeric"
                          value={artifactBuildNumber()}
                          onInput={(e) =>
                            setArtifactBuildNumber(e.currentTarget.value)
                          }
                          placeholder="e.g. 2194"
                          class="min-w-0 flex-1 rounded border border-border-strong bg-surface px-2.5 py-1 font-mono-code text-xs text-fg outline-none focus:border-accent"
                        />
                      </label>
                    </div>
                  </Show>
                </div>
              </Show>

              {/* Git Ref + Quick Chips */}
              <Show
                when={
                  !(isTwoStageJenkins() && jenkinsStrategy() === 'deploy_artifact')
                }
              >
              <div class="px-4 py-3.5 space-y-1.5">
                <div class="flex items-center justify-between gap-2">
                  <label
                    for="deploy-ref-input"
                    class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle"
                  >
                    Git ref
                  </label>
                  <div class="flex flex-wrap items-center justify-end gap-1">
                    <For each={quickRefs()}>
                      {(refName) => (
                        <button
                          type="button"
                          onClick={() => {
                            const prev = deployRef().trim();
                            setDeployRef(refName);
                            updateBranchInputsIfSynced(refName, prev, true);
                          }}
                          class={`rounded px-1.5 py-0.5 font-mono-code text-2xs transition cursor-pointer ${
                            deployRef().trim() === refName
                              ? 'bg-surface-2 text-fg font-medium'
                              : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
                          }`}
                        >
                          {refName}
                        </button>
                      )}
                    </For>
                  </div>
                </div>
                <input
                  ref={refInputEl}
                  id="deploy-ref-input"
                  type="text"
                  value={deployRef()}
                  onInput={(e) => {
                    const prev = deployRef().trim();
                    const nextVal = e.currentTarget.value;
                    setDeployRef(nextVal);
                    updateBranchInputsIfSynced(nextVal.trim(), prev);
                  }}
                  placeholder="branch, tag, or commit SHA"
                  class="w-full rounded border border-border-strong bg-surface px-2.5 py-1.5 font-mono-code text-xs text-fg outline-none focus:border-accent"
                />
              </div>
              </Show>

              {/* Workflow Selector */}
              <Show
                when={
                  triggerMode() === 'workflow' &&
                  composerRepoObj()!.workflows.length > 0
                }
              >
                <div class="px-4 py-3.5 space-y-1.5">
                  <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                    Workflow / Job
                  </div>
                  <div class="divide-y divide-border rounded border border-border bg-surface/40 overflow-hidden">
                    <For each={composerRepoObj()!.workflows}>
                      {(wf) => {
                        const active = () => workflowPath() === wf.path;
                        const isJenkins = () => wf.provider === 'jenkins';
                        return (
                          <button
                            type="button"
                            onClick={() => {
                              setWorkflowPath(wf.path);
                              const wfEnvSpec = wf.inputs?.find(
                                (i) => i.name === 'environment',
                              );
                              const currentEnv = deployEnv();
                              const nextEnv =
                                wf.environment ??
                                (wfEnvSpec?.options &&
                                wfEnvSpec.options.length > 0 &&
                                !wfEnvSpec.options.includes(currentEnv)
                                  ? wfEnvSpec.default || wfEnvSpec.options[0]
                                  : currentEnv);
                              if (nextEnv !== currentEnv) {
                                setDeployEnv(nextEnv);
                                setProdConfirm('');
                              }
                              resetJenkinsStageState(wf);
                              syncInputsForWorkflow(
                                wf,
                                nextEnv,
                                deployRef().trim(),
                              );
                            }}
                            class={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left transition cursor-pointer ${
                              active()
                                ? 'bg-surface-2 text-fg'
                                : 'text-fg-muted hover:bg-surface/60 hover:text-fg'
                            }`}
                          >
                            <div class="min-w-0">
                              <div class="flex items-center gap-1.5">
                                <span class="font-medium truncate">
                                  {wf.name}
                                </span>
                                <span class="rounded border border-border bg-canvas px-1 py-px font-mono-code text-[10px] text-fg-subtle shrink-0">
                                  {isJenkins() ? 'Jenkins' : 'GitHub'}
                                </span>
                              </div>
                              <div class="font-mono-code text-2xs text-fg-subtle truncate">
                                {wf.path}
                              </div>
                            </div>
                            <Show when={active()}>
                              <IconCheck class="h-3.5 w-3.5 text-accent shrink-0" />
                            </Show>
                          </button>
                        );
                      }}
                    </For>
                  </div>
                </div>
              </Show>

              {/* Declared Workflow Inputs (environment omitted when controlled above) */}
              <Show
                when={
                  triggerMode() === 'workflow' &&
                  visibleWorkflowInputs().length > 0
                }
              >
                <div class="px-4 py-3.5 space-y-2.5">
                  <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                    Inputs
                  </div>
                  <For each={visibleWorkflowInputs()}>
                    {(spec) => {
                      const checked = () => workflowInputs()[spec.name] === 'true';
                    return (
                        <Show
                          when={spec.type === 'boolean'}
                          fallback={
                            <div class="space-y-1">
                              <div class="flex items-center justify-between gap-2">
                                <span class="font-mono-code text-fg-muted">
                                  {spec.name}
                                </span>
                                <Show when={spec.description}>
                                  <span class="text-2xs text-fg-subtle text-right">
                                    {spec.description}
                                  </span>
                                </Show>
                              </div>
                              <Show
                                when={
                                  spec.type === 'choice' &&
                                  spec.options &&
                                  spec.options.length <= 4
                                }
                                fallback={
                                  <input
                                    type="text"
                                    value={workflowInputs()[spec.name] ?? ''}
                                    onInput={(e) => {
                                      const val = e.currentTarget.value;
                                      setWorkflowInputs((prev) => ({
                                        ...prev,
                                        [spec.name]: val,
                                      }));
                                    }}
                                    placeholder={spec.default || spec.name}
                                    class="w-full rounded border border-border-strong bg-surface px-2.5 py-1.5 font-mono-code text-xs text-fg outline-none focus:border-accent"
                                  />
                                }
                              >
                                <div class="flex flex-wrap gap-1.5">
                                  <For each={spec.options}>
                                    {(opt) => {
                                      const picked = () =>
                                        (workflowInputs()[spec.name] ??
                                          spec.options![0]) === opt;
                                    return (
                                        <button
                                          type="button"
                                          onClick={() =>
                                            setWorkflowInputs((prev) => ({
                                              ...prev,
                                              [spec.name]: opt,
                                            }))
                                          }
                                          class={`rounded border px-2.5 py-1 font-mono-code transition cursor-pointer ${
                                            picked()
                                              ? 'border-accent bg-surface-2 text-fg font-medium'
                                              : 'border-border bg-surface/40 text-fg-muted hover:border-border-strong'
                                          }`}
                                        >
                                          {opt}
                                        </button>
                                      );
                                    }}
                                  </For>
                                </div>
                              </Show>
                            </div>
                          }
                        >
                          <div class="flex items-center justify-between gap-3 rounded border border-border bg-surface/40 px-3 py-2">
                            <div class="min-w-0">
                              <div class="font-mono-code text-fg">{spec.name}</div>
                              <Show when={spec.description}>
                                <div class="text-2xs text-fg-subtle">
                                  {spec.description}
                                </div>
                              </Show>
                            </div>
                            <button
                              type="button"
                              role="switch"
                              aria-checked={checked()}
                              aria-label={spec.name}
                              onClick={() =>
                                setWorkflowInputs((prev) => ({
                                  ...prev,
                                  [spec.name]: checked() ? 'false' : 'true',
                                }))
                              }
                              class={`relative inline-flex h-4 w-7 shrink-0 items-center rounded-full transition-colors cursor-pointer ${
                                checked() ? 'bg-accent' : 'bg-border-strong'
                              }`}
                            >
                              <span
                                class={`inline-block h-3 w-3 rounded-full bg-canvas shadow-xs transition-transform ${
                                  checked() ? 'translate-x-3.5' : 'translate-x-0.5'
                                }`}
                              />
                            </button>
                          </div>
                        </Show>
                      );
                    }}
                  </For>
                </div>
              </Show>

              {/* Pre-Flight Checks & Protected Environment Confirmation */}
              <div class="px-4 py-3.5 space-y-2.5">
                <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                  Pre-flight checks
                </div>
                <div class="divide-y divide-border rounded border border-border bg-surface/40 overflow-hidden">
                  <button
                    type="button"
                    onClick={() => {
                      setComposerOpen(false);
                      setReviewTab('local');
                    }}
                    class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-surface-2/60 transition cursor-pointer"
                  >
                    <span class="flex items-center gap-2 text-fg">
                      <span
                        class={`h-1.5 w-1.5 rounded-full ${
                          activeDiffs().length > 0 ? 'bg-warn' : 'bg-ok'
                        }`}
                      />
                      <span>Working tree</span>
                    </span>
                    <span class="inline-flex items-center gap-1.5 text-fg-muted">
                      <span>
                        {activeDiffs().length > 0
                          ? `${activeDiffs().length} uncommitted file(s)`
                          : 'Clean'}
                      </span>
                      <IconChevronRight class="h-3 w-3 text-fg-subtle" />
                    </span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setComposerOpen(false);
                      setReviewTab('issues');
                    }}
                    class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left hover:bg-surface-2/60 transition cursor-pointer"
                  >
                    <span class="flex items-center gap-2 text-fg">
                      <span
                        class={`h-1.5 w-1.5 rounded-full ${
                          blockingIssueCount() > 0 ? 'bg-danger' : 'bg-ok'
                        }`}
                      />
                      <span>Blocking issues</span>
                    </span>
                    <span class="inline-flex items-center gap-1.5 text-fg-muted">
                      <span>
                        {blockingIssueCount() > 0
                          ? `${blockingIssueCount()} critical/high open`
                          : '0 open'}
                      </span>
                      <IconChevronRight class="h-3 w-3 text-fg-subtle" />
                    </span>
                  </button>
                </div>

                <Show when={isProtectedTarget()}>
                  <div class="space-y-2 rounded-r border border-warn-border border-l-2 border-l-warn bg-warn-bg/50 px-3 py-2.5">
                    <div class="flex items-center justify-between gap-2">
                      <span class="text-fg">
                        Protected environment — type{' '}
                        <code class="font-mono-code font-semibold">
                          {targetEnvName()}
                        </code>{' '}
                        to unlock
                      </span>
                      <Show when={isProdConfirmed()}>
                        <IconCheck class="h-3.5 w-3.5 text-ok shrink-0" />
                      </Show>
                    </div>
                    <input
                      type="text"
                      value={prodConfirm()}
                      onInput={(e) => setProdConfirm(e.currentTarget.value)}
                      placeholder={targetEnvName()}
                      class="w-full rounded border border-border-strong bg-canvas px-2.5 py-1.5 font-mono-code text-xs text-fg outline-none focus:border-accent"
                    />
                  </div>
                </Show>
              </div>

              {/* Collapsible Advanced Options */}
              <div class="px-4 py-3">
                <button
                  type="button"
                  onClick={() => setAdvancedOpen((v) => !v)}
                  class="inline-flex items-center gap-1 text-2xs text-fg-subtle hover:text-fg transition cursor-pointer"
                >
                  <Show
                    when={advancedOpen()}
                    fallback={<IconChevronRight class="h-3 w-3" />}
                  >
                    <IconChevronDown class="h-3 w-3" />
                  </Show>
                  <span>Advanced options</span>
                </button>

                <Show when={advancedOpen()}>
                  <div class="mt-2.5 space-y-2.5 rounded border border-border bg-surface/40 p-3">
                    <Show when={activeWorkflowObj()?.provider !== 'jenkins'}>
                      <div class="flex items-center justify-between gap-2">
                        <span class="text-2xs text-fg-muted">Trigger API</span>
                        <div class="inline-flex rounded border border-border-strong bg-canvas p-0.5">
                          <button
                            type="button"
                            onClick={() => setTriggerMode('workflow')}
                            class={`rounded px-2 py-0.5 text-2xs transition cursor-pointer ${
                              triggerMode() === 'workflow'
                                ? 'bg-surface-2 text-fg font-medium'
                                : 'text-fg-subtle hover:text-fg'
                            }`}
                          >
                            Workflow dispatch
                          </button>
                          <button
                            type="button"
                            onClick={() => setTriggerMode('deployment')}
                            class={`rounded px-2 py-0.5 text-2xs transition cursor-pointer ${
                              triggerMode() === 'deployment'
                                ? 'bg-surface-2 text-fg font-medium'
                                : 'text-fg-subtle hover:text-fg'
                            }`}
                          >
                            GitHub Deployment
                          </button>
                        </div>
                      </div>
                    </Show>

                    <Show when={triggerMode() === 'deployment'}>
                      <label class="block space-y-1">
                        <span class="text-2xs text-fg-muted">
                          Custom environment name
                        </span>
                        <input
                          type="text"
                          value={deployEnv()}
                          onInput={(e) => setDeployEnv(e.currentTarget.value)}
                          placeholder="staging"
                          class="w-full rounded border border-border-strong bg-canvas px-2.5 py-1 font-mono-code text-xs text-fg outline-none focus:border-accent"
                        />
                      </label>
                    </Show>

                    <label class="block space-y-1">
                      <span class="text-2xs text-fg-muted">
                        Description (optional)
                      </span>
                      <input
                        type="text"
                        value={deployDescription()}
                        onInput={(e) => setDeployDescription(e.currentTarget.value)}
                        placeholder="Deploy from Harbor workbench"
                        class="w-full rounded border border-border-strong bg-canvas px-2.5 py-1 text-xs text-fg outline-none focus:border-accent"
                      />
                    </label>
                  </div>
                </Show>
              </div>
            </div>

            {/* Sticky Bottom Action Dock */}
            <div class="flex shrink-0 items-center justify-between gap-2 border-t border-border bg-surface px-4 py-2.5 text-xs">
              <div class="min-w-0 truncate text-2xs">
                <Show
                  when={isProtectedTarget() && !isProdConfirmed()}
                  fallback={
                    <span class="font-mono-code text-fg-subtle">
                      {isTwoStageJenkins() && jenkinsStrategy() === 'build_only'
                        ? `${activeWorkflowObj()?.buildJobPath || 'artifact'} · ${deployRef().trim() || 'no ref'}`
                        : `${targetEnvName() || 'deploy'} · ${
                            isTwoStageJenkins() &&
                            jenkinsStrategy() === 'deploy_artifact'
                              ? parsedArtifactBuildNum() > 0
                                ? `artifact #${parsedArtifactBuildNum()}`
                                : 'pick artifact build'
                              : deployRef().trim() || 'no ref'
                          }`}
                    </span>
                  }
                >
                  <span class="text-warn">
                    Confirm &quot;{targetEnvName()}&quot; to unlock
                  </span>
                </Show>
              </div>
              <div class="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setComposerOpen(false)}
                  class="rounded border border-border px-3 py-1 text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!canDispatch()}
                  title="Dispatch (Ctrl+Enter)"
                  class="inline-flex items-center gap-1.5 rounded bg-primary-bg px-3.5 py-1 font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-45 disabled:cursor-not-allowed transition cursor-pointer"
                >
                  <IconPlay class="h-3 w-3" />
                  <span>{primaryCtaLabel()}</span>
                </button>
              </div>
            </div>
          </form>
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
              setComposerOpen(false);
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
              onClick={() => openComposer()}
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

                    {/* Pending Approval Gates (amber rail only when waiting) */}
                    <Show when={repo.pendingApprovals.length > 0}>
                      <div class="border-b border-border border-l-2 border-l-warn bg-warn-bg/50">
                        <div class="px-4 py-1.5 text-2xs font-semibold uppercase tracking-wider text-warn">
                          Waiting for approval ({repo.pendingApprovals.length})
                        </div>
                        <div class="divide-y divide-border/70">
                          <For each={repo.pendingApprovals}>
                            {(appr) => {
                              const busy = () => busyKey() === appr.id;
                              const commentOpen = () => commentOpenId() === appr.id;
                            return (
                                <div class="px-4 py-2.5 text-xs space-y-2">
                                  <div class="flex items-center justify-between gap-2">
                                    <div class="min-w-0">
                                      <div class="flex items-center gap-1.5 flex-wrap">
                                        <span class="font-semibold text-fg">
                                          {appr.environmentName}
                                        </span>
                                        <span class="text-fg-muted">
                                          · {appr.runName}
                                        </span>
                                        <a
                                          href={safeExternalUrl(appr.url)}
                                          target="_blank"
                                          rel="noreferrer"
                                          title="Open waiting run on GitHub"
                                          class="text-fg-subtle hover:text-fg"
                                        >
                                          <IconExternal class="h-3 w-3" />
                                        </a>
                                      </div>
                                      <div class="mt-0.5 font-mono-code text-2xs text-fg-subtle">
                                        {appr.ref} · {appr.sha} · @{appr.actor} ·{' '}
                                        {appr.requestedAt}
                                      </div>
                                    </div>

                                    <div class="flex items-center gap-1.5 shrink-0">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setCommentOpenId(
                                            commentOpen() ? null : appr.id,
                                          )
                                        }
                                        class="rounded px-1.5 py-1 text-2xs text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                                      >
                                        Comment
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busy()}
                                        onClick={() =>
                                          void handleApproval(
                                            repo.repo,
                                            appr.runId,
                                            appr.environmentId,
                                            appr.environmentName,
                                            'rejected',
                                            appr.id,
                                          )
                                        }
                                        class="rounded px-2 py-1 text-2xs text-danger hover:bg-danger-bg disabled:opacity-45 transition cursor-pointer"
                                      >
                                        Reject
                                      </button>
                                      <button
                                        type="button"
                                        disabled={busy()}
                                        onClick={() =>
                                          void handleApproval(
                                            repo.repo,
                                            appr.runId,
                                            appr.environmentId,
                                            appr.environmentName,
                                            'approved',
                                            appr.id,
                                          )
                                        }
                                        class="inline-flex items-center gap-1 rounded bg-primary-bg px-2.5 py-1 text-2xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-45 transition cursor-pointer"
                                      >
                                        <IconCheck class="h-3 w-3" />
                                        <span>Approve</span>
                                      </button>
                                    </div>
                                  </div>

                                  <Show when={commentOpen()}>
                                    <input
                                      type="text"
                                      value={approvalComments()[appr.id] ?? ''}
                                      onInput={(e) =>
                                        setApprovalComments((prev) => ({
                                          ...prev,
                                          [appr.id]: e.currentTarget.value,
                                        }))
                                      }
                                      placeholder="Optional review note recorded on GitHub..."
                                      class="w-full rounded border border-border-strong bg-canvas px-2.5 py-1 text-xs text-fg outline-none focus:border-accent"
                                    />
                                  </Show>
                                </div>
                              );
                            }}
                          </For>
                        </div>
                      </div>
                    </Show>

                    {/* Environments */}
                    <div>
                      <div class="flex items-center justify-between border-b border-border bg-surface/45 px-4 py-1.5">
                        <div class="flex items-center gap-1.5">
                          <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                            Environments
                          </span>
                          <span class="rounded bg-surface-2 px-1.5 py-px font-mono-code text-[10px] text-fg-muted tabular-nums">
                            {repo.environments.length}
                          </span>
                        </div>
                      </div>
                      <Show
                        when={repo.environments.length > 0}
                        fallback={
                          <div class="px-4 py-3 text-xs text-fg-subtle">
                            No GitHub environments configured yet.
                          </div>
                        }
                      >
                        <div class="divide-y divide-border">
                          <For each={repo.environments}>
                            {(env) => {
                              const st = () => STATE_DOT[env.state];
                              const isCurrentBranch = () =>
                                Boolean(
                                  repo.currentBranch &&
                                    env.ref &&
                                    env.ref.toLowerCase() ===
                                      repo.currentBranch.toLowerCase(),
                                );
                              return (
                                <div
                                  class={`group border-l-2 px-4 py-2.5 transition ${
                                    isCurrentBranch()
                                      ? 'border-l-accent bg-surface/35 hover:bg-surface/55'
                                      : 'border-l-transparent hover:bg-surface/35'
                                  }`}
                                >
                                  <div class="flex items-center justify-between gap-2">
                                    <div class="flex items-center gap-2 min-w-0 flex-wrap">
                                      <span
                                        title={st().label}
                                        class={`h-2 w-2 rounded-full shrink-0 ${st().dot}`}
                                      />
                                      <span class="text-sm font-semibold text-fg">
                                        {env.name}
                                      </span>
                                      <Show when={env.provider === 'jenkins'}>
                                        <span class="rounded border border-border bg-surface px-1.5 py-px font-mono-code text-[10px] text-fg-subtle">
                                          Jenkins
                                        </span>
                                      </Show>
                                      <Show when={env.protected}>
                                        <span
                                          title="Protected environment"
                                          class="inline-flex items-center gap-1 rounded border border-border bg-surface px-1.5 py-px text-[10px] text-fg-subtle"
                                        >
                                          <IconShield class="h-2.5 w-2.5" />
                                          <span>Protected</span>
                                        </span>
                                      </Show>
                                      <Show when={isCurrentBranch()}>
                                        <span class="rounded border border-info-border/60 bg-info-bg/50 px-1.5 py-px font-mono-code text-[10px] font-medium text-info">
                                          this branch
                                        </span>
                                      </Show>
                                    </div>

                                    <div class="flex items-center gap-1.5 shrink-0 text-xs">
                                      <Show
                                        when={
                                          env.provider === 'jenkins'
                                            ? repo.workflows.find(
                                                (w) =>
                                                  w.provider === 'jenkins' &&
                                                  w.environment === env.name &&
                                                  (w.recentArtifacts?.length ??
                                                    0) > 0,
                                              )
                                            : undefined
                                        }
                                      >
                                        {(jWf) => {
                                          const art = () =>
                                            jWf().recentArtifacts![0];
                                          return (
                                            <button
                                              type="button"
                                              title={`Deploy existing artifact #${art().number}${art().branch ? ` (${art().branch})` : ''}`}
                                              onClick={() =>
                                                openComposer({
                                                  repo,
                                                  environment: env.name,
                                                  workflowPath: jWf().path,
                                                  ref:
                                                    art().branch ||
                                                    repo.currentBranch ||
                                                    env.ref,
                                                  jenkinsStrategy:
                                                    'deploy_artifact',
                                                  artifactBuildNumber: String(
                                                    art().number,
                                                  ),
                                                })
                                              }
                                              class="rounded border border-info-border/50 bg-info-bg/35 px-2 py-0.5 font-mono-code text-2xs font-medium text-info opacity-85 group-hover:opacity-100 group-focus-within:opacity-100 hover:brightness-110 transition cursor-pointer"
                                            >
                                              Deploy #{art().number}
                                            </button>
                                          );
                                        }}
                                      </Show>
                                      <button
                                        type="button"
                                        onClick={() => {
                                          const jWf = repo.workflows.find(
                                            (w) =>
                                              w.provider === 'jenkins' &&
                                              w.environment === env.name,
                                          );
                                          openComposer({
                                            repo,
                                            environment: env.name,
                                            workflowPath: jWf?.path,
                                            ref: repo.currentBranch || env.ref,
                                          });
                                        }}
                                        class="rounded border border-border bg-canvas px-2 py-0.5 text-2xs font-medium text-fg-muted opacity-80 group-hover:opacity-100 group-focus-within:opacity-100 hover:border-border-strong hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                                      >
                                        Deploy
                                      </button>
                                      <Show when={safeExternalUrl(env.url)}>
                                        <a
                                          href={safeExternalUrl(env.url)}
                                          target="_blank"
                                          rel="noreferrer"
                                          title={env.url}
                                          class="inline-flex items-center gap-1 rounded border border-info-border/50 bg-info-bg/35 px-2 py-0.5 text-2xs font-medium text-info hover:brightness-110 transition"
                                        >
                                          <span>Live</span>
                                          <IconExternal class="h-3 w-3" />
                                        </a>
                                      </Show>
                                    </div>
                                  </div>

                                  <div class="mt-1.5 flex items-center justify-between gap-2 pl-4">
                                    <div class="flex items-center gap-1.5 min-w-0">
                                      <Show when={env.ref}>
                                        <span
                                          class={`inline-flex items-center gap-1 rounded px-1.5 py-px font-mono-code text-2xs truncate ${
                                            isCurrentBranch()
                                              ? 'border border-info-border/50 bg-info-bg/35 text-info'
                                              : 'bg-surface-2 text-fg-muted'
                                          }`}
                                        >
                                          <IconGitBranch class="h-3 w-3 shrink-0" />
                                          <span class="truncate">{env.ref}</span>
                                        </span>
                                      </Show>
                                      <Show when={env.sha}>
                                        <span class="rounded bg-surface-2/70 px-1.5 py-px font-mono-code text-2xs text-fg-subtle tabular-nums shrink-0">
                                          {env.sha}
                                        </span>
                                      </Show>
                                    </div>
                                    <div class="flex items-center gap-1.5 shrink-0 text-2xs">
                                      <Show when={env.actor}>
                                        <span class="text-fg-muted">
                                          @{env.actor}
                                        </span>
                                      </Show>
                                      <Show when={env.actor && env.updatedAt}>
                                        <span class="text-fg-subtle">·</span>
                                      </Show>
                                      <Show when={env.updatedAt}>
                                        <span class="font-mono-code text-fg-subtle tabular-nums">
                                          {env.updatedAt}
                                        </span>
                                      </Show>
                                    </div>
                                  </div>
                                </div>
                              );
                            }}
                          </For>
                        </div>
                      </Show>
                    </div>

                    {/* Recent Runs */}
                    <div>
                      <div class="flex items-center justify-between border-y border-border bg-surface/45 px-4 py-1.5">
                        <div class="flex items-center gap-1.5">
                          <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                            Recent Runs
                          </span>
                          <span class="rounded bg-surface-2 px-1.5 py-px font-mono-code text-[10px] text-fg-muted tabular-nums">
                            {visibleRunsForRepo(repo).length}
                          </span>
                        </div>
                        <Show when={failedRunCount() > 0}>
                          <div class="flex items-center gap-1 text-2xs">
                            <button
                              type="button"
                              onClick={() => setRunFilter('all')}
                              class={`rounded px-1.5 py-0.5 transition cursor-pointer ${
                                runFilter() === 'all'
                                  ? 'bg-surface-2 text-fg font-medium'
                                  : 'text-fg-subtle hover:text-fg'
                              }`}
                            >
                              All
                            </button>
                            <button
                              type="button"
                              onClick={() => setRunFilter('failed')}
                              class={`rounded px-1.5 py-0.5 transition cursor-pointer ${
                                runFilter() === 'failed'
                                  ? 'bg-danger-bg text-danger font-medium'
                                  : 'text-fg-subtle hover:text-fg'
                              }`}
                            >
                              Failed ({failedRunCount()})
                            </button>
                          </div>
                        </Show>
                      </div>

                      <Show
                        when={visibleRunsForRepo(repo).length > 0}
                        fallback={
                          <div class="px-4 py-3 text-xs text-fg-subtle">
                            No matching runs.
                          </div>
                        }
                      >
                        <div class="divide-y divide-border">
                          <For each={visibleRunsForRepo(repo)}>
                            {(run) => {
                              const st = () => STATE_DOT[run.status];
                              const isFocused = () => focusedRunId() === run.id;
                              const isActive = () => isActiveRunState(run);
                              const isCurrentBranch = () =>
                                Boolean(
                                  repo.currentBranch &&
                                    run.ref &&
                                    run.ref.toLowerCase() ===
                                      repo.currentBranch.toLowerCase(),
                                );
                              const logsOpen = () =>
                                expandedLogIds().includes(run.id);
                              const isDraftingThis = () =>
                                failureDraft()?.run.id === run.id;

                              return (
                                <div
                                  data-deploy-run-id={run.id}
                                  onClick={() => setFocusedRunId(run.id)}
                                  class={`group border-l-2 px-4 py-2.5 text-xs space-y-1.5 transition ${
                                    isFocused()
                                      ? 'border-l-accent bg-surface/55'
                                      : 'border-l-transparent hover:bg-surface/35'
                                  }`}
                                >
                                  <div class="flex items-center justify-between gap-2">
                                    <div class="flex items-center gap-2 min-w-0">
                                      <Show
                                        when={run.status === 'success'}
                                        fallback={
                                          <Show
                                            when={run.status === 'failure'}
                                            fallback={
                                              <span
                                                title={st().label}
                                                class={`h-2 w-2 rounded-full shrink-0 ${st().dot}`}
                                              />
                                            }
                                          >
                                            <IconX class="h-3.5 w-3.5 text-danger shrink-0" />
                                          </Show>
                                        }
                                      >
                                        <IconCheck class="h-3.5 w-3.5 text-ok shrink-0" />
                                      </Show>
                                      <span class="text-sm font-medium text-fg truncate">
                                        {run.name}
                                      </span>
                                      <Show when={run.buildNumber !== undefined}>
                                        <span class="font-mono-code text-2xs text-fg-subtle tabular-nums shrink-0">
                                          #{run.buildNumber}
                                        </span>
                                      </Show>
                                      <Show when={run.provider === 'jenkins'}>
                                        <span class="rounded border border-border bg-surface px-1.5 py-px font-mono-code text-[10px] text-fg-subtle shrink-0">
                                          Jenkins
                                        </span>
                                      </Show>
                                      <Show
                                        when={
                                          run.environment &&
                                          !runTitleAlreadyHasEnv(
                                            run.name,
                                            run.environment,
                                          )
                                        }
                                      >
                                        <span class="rounded border border-border bg-surface-2 px-1.5 py-px font-mono-code text-[10px] text-fg-muted shrink-0">
                                          {run.environment}
                                        </span>
                                      </Show>
                                      <Show when={run.status !== 'success'}>
                                        <span
                                          class={`rounded border px-1.5 py-px text-[10px] font-medium shrink-0 ${st().badge}`}
                                        >
                                          {st().label}
                                        </span>
                                      </Show>
                                      <Show
                                        when={
                                          run.chainStage ===
                                            'building_artifact' ||
                                          run.chainStage === 'deploying'
                                        }
                                      >
                                        <span class="rounded border border-info-border/50 bg-info-bg/40 px-1.5 py-px font-mono-code text-[10px] text-info shrink-0">
                                          {run.chainStage ===
                                          'building_artifact'
                                            ? '1/2 Building artifact → auto-deploy'
                                            : '2/2 Deploying'}
                                        </span>
                                      </Show>
                                    </div>

                                    <div class="flex items-center gap-1 shrink-0">
                                      <Show when={isActive()}>
                                        <button
                                          type="button"
                                          disabled={busyKey() === `cancel-${run.id}`}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            void handleCancel(repo.repo, run);
                                          }}
                                          class="inline-flex items-center gap-1 rounded border border-danger-border/60 bg-danger-bg/50 px-1.5 py-0.5 text-2xs text-danger hover:brightness-110 disabled:opacity-45 transition cursor-pointer"
                                        >
                                          <IconStop class="h-2.5 w-2.5" />
                                          <span>Cancel</span>
                                        </button>
                                      </Show>

                                      <Show when={run.status === 'failure'}>
                                        <Show when={run.failedLogSnippet}>
                                          <button
                                            type="button"
                                            onClick={(e) => {
                                              e.stopPropagation();
                                              toggleLogs(run.id);
                                            }}
                                            class="rounded border border-border bg-canvas px-1.5 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                                          >
                                            {logsOpen() ? 'Hide logs' : 'Logs'}
                                          </button>
                                        </Show>

                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            setFailureDraft(
                                              isDraftingThis()
                                                ? null
                                                : {
                                                    repo: repo.repo,
                                                    run,
                                                    prompt:
                                                      formatDefaultFailurePrompt(
                                                        repo.repo,
                                                        run,
                                                      ),
                                                  },
                                            );
                                          }}
                                          class="inline-flex items-center gap-1 rounded border border-info-border/50 bg-info-bg/40 px-1.5 py-0.5 text-2xs font-medium text-info hover:brightness-110 transition cursor-pointer"
                                        >
                                          <IconSend class="h-2.5 w-2.5" />
                                          <span>Fix with Claude</span>
                                        </button>
                                      </Show>

                                      <Show
                                        when={
                                          run.status === 'failure' ||
                                          run.status === 'cancelled'
                                        }
                                      >
                                        <button
                                          type="button"
                                          disabled={busyKey() === `rerun-${run.id}`}
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            void handleRerun(repo.repo, run);
                                          }}
                                          class={`${
                                            isFocused()
                                              ? 'opacity-100'
                                              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                                          } rounded border border-border bg-canvas px-1.5 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg disabled:opacity-45 transition cursor-pointer`}
                                        >
                                          Re-run
                                        </button>
                                      </Show>

                                      <Show when={run.status === 'success'}>
                                        <button
                                          type="button"
                                          onClick={(e) => {
                                            e.stopPropagation();
                                            openComposer({
                                              repo,
                                              environment: run.environment,
                                              workflowPath: run.workflowPath,
                                              ref: run.sha || run.ref,
                                              intent: 'rollback',
                                            });
                                          }}
                                          title={`Rollback to ${run.sha}`}
                                          class={`${
                                            isFocused()
                                              ? 'opacity-100'
                                              : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                                          } rounded border border-border bg-canvas px-1.5 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer`}
                                        >
                                          Rollback
                                        </button>
                                      </Show>

                                      <a
                                        href={safeExternalUrl(run.url)}
                                        target="_blank"
                                        rel="noreferrer"
                                        title={
                                          run.provider === 'jenkins'
                                            ? 'Open build in Jenkins'
                                            : 'Open run on GitHub'
                                        }
                                        onClick={(e) => e.stopPropagation()}
                                        class={`${
                                          isFocused()
                                            ? 'opacity-100'
                                            : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                                        } p-1 text-fg-subtle hover:text-fg transition`}
                                      >
                                        <IconExternal class="h-3 w-3" />
                                      </a>
                                    </div>
                                  </div>

                                  <Show
                                    when={
                                      run.provider === 'jenkins' &&
                                      (run.upstreamBuildNumber !== undefined ||
                                        Boolean(run.chainStage))
                                    }
                                  >
                                    <div class="flex flex-wrap items-center gap-1.5 pl-5 font-mono-code text-2xs">
                                      <Show
                                        when={
                                          run.upstreamBuildNumber !==
                                            undefined &&
                                          Boolean(
                                            safeExternalUrl(
                                              run.upstreamBuildUrl,
                                            ),
                                          )
                                        }
                                        fallback={
                                          <span class="rounded border border-border bg-surface/60 px-1.5 py-px text-fg-muted tabular-nums">
                                            {run.upstreamBuildNumber !== undefined
                                              ? run.upstreamJobName
                                                ? `${run.upstreamJobName} #${run.upstreamBuildNumber}`
                                                : `artifact #${run.upstreamBuildNumber}`
                                              : 'building artifact…'}
                                          </span>
                                        }
                                      >
                                        <a
                                          href={safeExternalUrl(
                                            run.upstreamBuildUrl,
                                          )}
                                          target="_blank"
                                          rel="noreferrer"
                                          onClick={(e) => e.stopPropagation()}
                                          class="rounded border border-border bg-surface/60 px-1.5 py-px text-fg-muted hover:border-border-strong hover:text-fg transition tabular-nums"
                                        >
                                          {run.upstreamJobName
                                            ? `${run.upstreamJobName} #${run.upstreamBuildNumber}`
                                            : `artifact #${run.upstreamBuildNumber}`}
                                        </a>
                                      </Show>
                                      <span class="text-fg-subtle">→</span>
                                      <a
                                        href={safeExternalUrl(run.url)}
                                        target="_blank"
                                        rel="noreferrer"
                                        onClick={(e) => e.stopPropagation()}
                                        class="rounded border border-border bg-surface/60 px-1.5 py-px text-fg-muted hover:border-border-strong hover:text-fg transition tabular-nums"
                                      >
                                        {run.buildNumber !== undefined
                                          ? `${run.name} #${run.buildNumber}`
                                          : 'auto-deploy'}
                                      </a>
                                    </div>
                                  </Show>

                                  <div class="flex items-center justify-between gap-2 pl-5">
                                    <div class="flex items-center gap-1.5 min-w-0">
                                      <Show when={run.ref}>
                                        <span
                                          class={`inline-flex items-center gap-1 rounded px-1.5 py-px font-mono-code text-2xs truncate ${
                                            isCurrentBranch()
                                              ? 'border border-info-border/50 bg-info-bg/35 text-info'
                                              : 'bg-surface-2 text-fg-muted'
                                          }`}
                                        >
                                          <IconGitBranch class="h-3 w-3 shrink-0" />
                                          <span class="truncate">{run.ref}</span>
                                        </span>
                                      </Show>
                                      <Show when={run.sha}>
                                        <span class="rounded bg-surface-2/70 px-1.5 py-px font-mono-code text-2xs text-fg-subtle tabular-nums shrink-0">
                                          {run.sha}
                                        </span>
                                      </Show>
                                    </div>
                                    <div class="flex items-center gap-1.5 shrink-0 font-mono-code text-2xs tabular-nums">
                                      <Show when={run.duration}>
                                        <span class="text-fg-muted">
                                          {run.duration}
                                        </span>
                                        <span class="text-fg-subtle">·</span>
                                      </Show>
                                      <span class="text-fg-subtle">
                                        {run.createdAt}
                                      </span>
                                    </div>
                                  </div>

                                  <Show when={run.failedSummary}>
                                    <div class="ml-3.5 text-xs text-danger">
                                      {run.failedSummary}
                                    </div>
                                  </Show>

                                  <Show when={logsOpen() && run.failedLogSnippet}>
                                    <pre class="ml-3.5 overflow-x-auto rounded border border-border bg-surface p-2 font-mono-code text-2xs text-fg-muted leading-relaxed">
                                      {run.failedLogSnippet}
                                    </pre>
                                  </Show>

                                  <Show when={isDraftingThis() && failureDraft()}>
                                    <form
                                      onSubmit={handleSendFailure}
                                      onClick={(e) => e.stopPropagation()}
                                      class="ml-3.5 mt-1 rounded border border-border-strong bg-surface p-2.5 space-y-2"
                                    >
                                      <div class="text-2xs font-medium text-fg-muted">
                                        Prompt for Claude
                                      </div>
                                      <textarea
                                        rows={4}
                                        value={failureDraft()!.prompt}
                                        onInput={(e) => {
                                          const val = e.currentTarget.value;
                                          setFailureDraft((prev) =>
                                            prev ? { ...prev, prompt: val } : null,
                                          );
                                        }}
                                        class="w-full rounded border border-border-strong bg-canvas p-2 font-mono-code text-2xs text-fg outline-none focus:border-accent"
                                      />
                                      <div class="flex justify-end gap-1.5">
                                        <button
                                          type="button"
                                          onClick={() => setFailureDraft(null)}
                                          class="rounded px-2 py-0.5 text-2xs text-fg-muted hover:bg-surface-2 hover:text-fg cursor-pointer"
                                        >
                                          Cancel
                                        </button>
                                        <button
                                          type="submit"
                                          disabled={busyKey() === `send-${run.id}`}
                                          class="inline-flex items-center gap-1 rounded bg-primary-bg px-2.5 py-0.5 text-2xs font-semibold text-primary-fg hover:bg-primary-hover cursor-pointer"
                                        >
                                          <IconSend class="h-2.5 w-2.5" />
                                          <span>Send to terminal</span>
                                        </button>
                                      </div>
                                    </form>
                                  </Show>
                                </div>
                              );
                            }}
                          </For>
                        </div>
                      </Show>
                    </div>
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
