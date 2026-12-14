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
import { isTypingContext } from '../lib/format';
import {
  activeAgentId,
  activeDeployments,
  activeDeploymentsError,
  activeDeploymentsLoading,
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
} from '../store/harborStore';
import type {
  DeploymentEnvironment,
  DeploymentRun,
  RepoDeployments,
  WorkflowOption,
} from '../types';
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
import { DeployComposerDrawer } from './deploy/DeployComposerDrawer';
import { DeployEnvironmentsSection } from './deploy/DeployEnvironmentsSection';
import { DeployRunsSection } from './deploy/DeployRunsSection';
import { isProdEnvName, splitRepoSlug } from './deploy/deployHelpers';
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
  const [composerRepos, setComposerRepos] = createSignal<string[]>([]);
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

  const selectedComposerRepos = createMemo<RepoDeployments[]>(() => {
    if (composerIntent() === 'rollback') {
      const single = composerRepoObj();
      return single ? [single] : [];
    }
    const list = activeDeployments();
    const picked = new Set(composerRepos());
    const matched = list.filter((r) => picked.has(r.repo));
    if (matched.length > 0) return matched;
    const fallback = composerRepoObj();
    return fallback ? [fallback] : [];
  });

  const isMultiRepoDispatch = createMemo(
    () => selectedComposerRepos().length > 1,
  );

  const activeWorkflowObj = createMemo<WorkflowOption | undefined>(() => {
    const repoObj = composerRepoObj();
    if (!repoObj) return undefined;
    return (
      repoObj.workflows.find((w) => w.path === workflowPath()) ??
      repoObj.workflows[0]
    );
  });

  const resolveWorkflowForRepo = (
    repoObj: RepoDeployments,
    envName: string,
  ): WorkflowOption | undefined =>
    repoObj.workflows.find(
      (w) => w.provider === 'jenkins' && w.environment === envName,
    ) ??
    repoObj.workflows.find((w) => w.provider !== 'jenkins') ??
    repoObj.workflows[0];

  const buildInputsForWorkflow = (
    wf?: WorkflowOption,
    preferEnv?: string,
    preferRef?: string,
  ): Record<string, string> => {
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
    return defaults;
  };

  const syncInputsForWorkflow = (
    wf?: WorkflowOption,
    preferEnv?: string,
    preferRef?: string,
  ) => {
    setWorkflowInputs(buildInputsForWorkflow(wf, preferEnv, preferRef));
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
    const allRepos = activeDeployments();
    const repoObj = opts?.repo ?? visibleRepos()[0] ?? allRepos[0];
    if (!repoObj) return;
    setJenkinsConfigOpen(false);
    setComposerRepo(repoObj.repo);
    const intent = opts?.intent ?? 'deploy';
    setComposerIntent(intent);
    if (
      intent !== 'rollback' &&
      !opts?.repo &&
      selectedRepoKey() === 'all' &&
      allRepos.length > 1
    ) {
      setComposerRepos(allRepos.map((r) => r.repo));
    } else {
      setComposerRepos([repoObj.repo]);
    }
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

  const toggleComposerRepo = (repoObj: RepoDeployments) => {
    if (composerIntent() === 'rollback') return;
    const list = activeDeployments();
    const cur = composerRepos();
    const nextSet = new Set(cur);
    if (nextSet.has(repoObj.repo)) {
      if (nextSet.size <= 1) return;
      nextSet.delete(repoObj.repo);
    } else {
      nextSet.add(repoObj.repo);
    }
    const next = list.filter((r) => nextSet.has(r.repo)).map((r) => r.repo);
    setComposerRepos(next);
    if (next.length > 1 && jenkinsStrategy() === 'deploy_artifact') {
      setJenkinsStrategy('build_and_deploy');
    }
    if (!next.includes(composerRepo()) && next[0]) {
      setComposerRepo(next[0]);
    }
    if (next.length === 1) {
      const single = list.find((r) => r.repo === next[0]);
      if (single) {
        setComposerRepo(single.repo);
        const envName = deployEnv().trim() || single.environments[0]?.name || 'staging';
        const ref = deployRef().trim() || single.currentBranch || single.defaultBranch;
        const wf = resolveWorkflowForRepo(single, envName);
        setTriggerMode(wf ? 'workflow' : 'deployment');
        setWorkflowPath(wf?.path ?? '');
        resetJenkinsStageState(wf);
        syncInputsForWorkflow(wf, envName, ref);
      }
    }
  };

  const selectAllComposerRepos = () => {
    if (composerIntent() === 'rollback') return;
    const all = activeDeployments().map((r) => r.repo);
    if (all.length === 0) return;
    setComposerRepos(all);
    if (all.length > 1 && jenkinsStrategy() === 'deploy_artifact') {
      setJenkinsStrategy('build_and_deploy');
    }
  };

  const selectEnvironment = (envName: string) => {
    setDeployEnv(envName);
    setProdConfirm('');
    if (isMultiRepoDispatch()) {
      return;
    }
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
    if (isMultiRepoDispatch() || triggerMode() === 'deployment') {
      return deployEnv().trim();
    }
    return (
      workflowInputs().environment?.trim() ||
      deployEnv().trim() ||
      composerRepoObj()?.environments[0]?.name ||
      ''
    );
  });

  const composerEnvironments = createMemo<DeploymentEnvironment[]>(() => {
    const repos = selectedComposerRepos();
    if (repos.length === 0) return [];
    const out: DeploymentEnvironment[] = [];
    const idxByName = new Map<string, number>();

    const upsertEnv = (env: DeploymentEnvironment) => {
      const existingIdx = idxByName.get(env.name);
      if (existingIdx !== undefined) {
        if (env.protected && !out[existingIdx].protected) {
          out[existingIdx] = { ...out[existingIdx], protected: true };
        }
        return;
      }
      idxByName.set(env.name, out.length);
      out.push(env);
    };

    for (const repoObj of repos) {
      for (const env of repoObj.environments) {
        upsertEnv(env);
      }
      for (const wf of repoObj.workflows) {
        if (wf.provider === 'jenkins' && wf.environment) {
          upsertEnv({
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
      if (triggerMode() === 'workflow' || isMultiRepoDispatch()) {
        const wfForInputs = isMultiRepoDispatch()
          ? resolveWorkflowForRepo(repoObj, deployEnv().trim())
          : activeWorkflowObj();
        const envSpec = wfForInputs?.inputs?.find(
          (i) => i.name === 'environment',
        );
        if (envSpec?.options && envSpec.options.length > 0) {
          envSpec.options.forEach((name, idx) => {
            upsertEnv({
              id: -(idx + 1),
              name,
              protected: isProdEnvName(name),
              state: 'inactive',
              ref: repoObj.defaultBranch || 'main',
              sha: '',
              actor: '',
              updatedAt: 'never',
            });
          });
        }
      }
    }
    return out;
  });

  const multiRepoPlans = createMemo(() => {
    const envName = targetEnvName();
    const ref = deployRef().trim();
    return selectedComposerRepos().map((repoObj) => {
      const wf = resolveWorkflowForRepo(repoObj, envName);
      const mode: 'workflow' | 'deployment' = wf ? 'workflow' : 'deployment';
      const twoStage =
        mode === 'workflow' &&
        wf?.provider === 'jenkins' &&
        Boolean(wf.buildJobPath);
      const strategy = twoStage
        ? jenkinsStrategy() === 'build_only'
          ? ('build_only' as const)
          : ('build_and_deploy' as const)
        : undefined;
      const inputs =
        mode === 'workflow'
          ? buildInputsForWorkflow(wf, envName, ref)
          : undefined;
      return { repoObj, wf, mode, twoStage, strategy, inputs };
    });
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
    if (isMultiRepoDispatch()) {
      return multiRepoPlans().some((p) => p.twoStage);
    }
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
    if (isMultiRepoDispatch()) {
      return (
        selectedComposerRepos().length > 0 &&
        Boolean(deployRef().trim()) &&
        isProdConfirmed()
      );
    }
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
    if (isMultiRepoDispatch()) {
      const count = selectedComposerRepos().length;
      if (isTwoStageJenkins()) {
        if (jenkinsStrategy() === 'build_only') {
          return `Build ${count} repos`;
        }
        return env
          ? `Build & deploy ${count} repos to ${env}`
          : `Build & deploy ${count} repos`;
      }
      return env ? `Deploy ${count} repos to ${env}` : `Deploy ${count} repos`;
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
    if (!canDispatch()) return;
    setActionError(null);
    setSubmitting(true);
    try {
      if (isMultiRepoDispatch()) {
        const plans = multiRepoPlans();
        const ref = deployRef().trim();
        const env = targetEnvName();
        const desc = deployDescription().trim() || undefined;
        const results = await Promise.allSettled(
          plans.map((p) =>
            dispatchAgentDeployment({
              targetId: p.repoObj.targetId,
              repo: p.repoObj.repo,
              provider: p.mode === 'workflow' ? p.wf?.provider : 'github',
              mode: p.mode,
              workflowPath: p.mode === 'workflow' ? p.wf?.path : undefined,
              buildJobPath: p.twoStage ? p.wf?.buildJobPath : undefined,
              jenkinsStrategy: p.strategy,
              environment: env || undefined,
              ref,
              inputs: p.inputs,
              description: desc,
            }),
          ),
        );
        const failedRepos: string[] = [];
        const errMsgs: string[] = [];
        results.forEach((res, idx) => {
          if (res.status === 'rejected') {
            const r = plans[idx].repoObj;
            failedRepos.push(r.repo);
            const msg =
              res.reason instanceof Error ? res.reason.message : 'failed';
            errMsgs.push(`${r.targetName}: ${msg}`);
          }
        });
        if (failedRepos.length > 0) {
          setComposerRepos(failedRepos);
          setComposerRepo(failedRepos[0]);
          setActionError(errMsgs.join(' · '));
          return;
        }
        setComposerOpen(false);
        setProdConfirm('');
        if (isTwoStageJenkins() && jenkinsStrategy() === 'build_only') {
          showToast(`Started builds on ${ref} across ${plans.length} repos`);
        } else {
          showToast(
            `Dispatched ${env || 'deploy'} on ${ref} across ${plans.length} repos`,
          );
        }
        return;
      }

      const repoObj = composerRepoObj();
      if (!repoObj) return;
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
    const repos = selectedComposerRepos();
    if (repos.length === 0) return [];
    const seen = new Set<string>();
    const refs: string[] = [];
    const candidates: (string | undefined)[] = [
      rollbackSha() || undefined,
      ...repos.map((r) => r.currentBranch),
      ...repos.map((r) => r.defaultBranch),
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
          <DeployComposerDrawer
            allRepos={activeDeployments()}
            composerRepoObj={composerRepoObj()!}
            selectedComposerRepos={selectedComposerRepos()}
            isMultiRepoDispatch={isMultiRepoDispatch()}
            composerIntent={composerIntent()}
            composerEnvironments={composerEnvironments()}
            targetEnvName={targetEnvName()}
            selectedEnvObj={selectedEnvObj()}
            activeWorkflowObj={activeWorkflowObj()}
            triggerMode={triggerMode()}
            workflowPath={workflowPath()}
            deployEnv={deployEnv()}
            deployRef={deployRef()}
            workflowInputs={workflowInputs()}
            visibleWorkflowInputs={visibleWorkflowInputs()}
            jenkinsStrategy={jenkinsStrategy()}
            isTwoStageJenkins={isTwoStageJenkins()}
            artifactBuildNumber={artifactBuildNumber()}
            parsedArtifactBuildNum={parsedArtifactBuildNum()}
            deployDescription={deployDescription()}
            advancedOpen={advancedOpen()}
            prodConfirm={prodConfirm()}
            isProtectedTarget={isProtectedTarget()}
            isProdConfirmed={isProdConfirmed()}
            blockingIssueCount={blockingIssueCount()}
            canDispatch={canDispatch()}
            primaryCtaLabel={primaryCtaLabel()}
            quickRefs={quickRefs()}
            multiRepoPlans={multiRepoPlans()}
            actionError={actionError()}
            onDismissActionError={() => setActionError(null)}
            onMountRefInput={(el) => {
              refInputEl = el;
            }}
            onClose={() => setComposerOpen(false)}
            onSubmit={handleDispatch}
            onSubmitDispatch={() => void submitDispatch()}
            onSelectAllRepos={selectAllComposerRepos}
            onToggleRepo={toggleComposerRepo}
            onSelectEnvironment={selectEnvironment}
            onSetJenkinsStrategy={setJenkinsStrategy}
            onSetArtifactBuildNumber={setArtifactBuildNumber}
            onPickQuickRef={(refName) => {
              const prev = deployRef().trim();
              setDeployRef(refName);
              updateBranchInputsIfSynced(refName, prev, true);
            }}
            onDeployRefInput={(nextVal) => {
              const prev = deployRef().trim();
              setDeployRef(nextVal);
              updateBranchInputsIfSynced(nextVal.trim(), prev);
            }}
            onSelectWorkflow={(wf) => {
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
              syncInputsForWorkflow(wf, nextEnv, deployRef().trim());
            }}
            onUpdateWorkflowInput={(name, val) =>
              setWorkflowInputs((prev) => ({ ...prev, [name]: val }))
            }
            onSetProdConfirm={setProdConfirm}
            onToggleAdvanced={() => setAdvancedOpen((v) => !v)}
            onSetTriggerMode={setTriggerMode}
            onSetDeployEnv={setDeployEnv}
            onSetDeployDescription={setDeployDescription}
            onJumpToTab={() => setComposerOpen(false)}
          />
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
                      onOpenComposer={openComposer}
                    />

                    <DeployRunsSection
                      repo={repo}
                      runs={visibleRunsForRepo(repo)}
                      runFilter={runFilter()}
                      failedRunCount={failedRunCount()}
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
                      onRollback={openComposer}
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
