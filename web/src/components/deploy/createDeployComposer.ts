import { createMemo, createSignal } from 'solid-js';
import {
  activeDeployments,
  activeIssues,
  dispatchAgentDeployment,
} from '../../store/harborStore';
import type {
  DeploymentEnvironment,
  RepoDeployments,
  WorkflowOption,
} from '../../types';
import { isProdEnvName } from './deployHelpers';

const BRANCH_PARAM_NAMES = new Set(['branch', 'git_branch', 'branch_name', 'ref']);

export interface CreateDeployComposerOptions {
  visibleRepos: () => RepoDeployments[];
  selectedRepoKey: () => 'all' | string;
  onBeforeOpen: () => void;
  onToast: (msg: string) => void;
  setActionError: (msg: string | null) => void;
}

/** Manages deployment composer reactive state, validation, and dispatch actions. */
export function createDeployComposer(opts: CreateDeployComposerOptions) {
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

  const composerRepoObj = createMemo<RepoDeployments | undefined>(() => {
    const list = activeDeployments();
    return (
      list.find((r) => r.repo === composerRepo()) ??
      opts.visibleRepos()[0] ??
      list[0]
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

  const openComposer = (openOpts?: {
    repo?: RepoDeployments;
    ref?: string;
    environment?: string;
    workflowPath?: string;
    intent?: 'deploy' | 'rollback';
    jenkinsStrategy?: 'build_and_deploy' | 'build_only' | 'deploy_artifact';
    artifactBuildNumber?: string;
  }) => {
    const allRepos = activeDeployments();
    const repoObj = openOpts?.repo ?? opts.visibleRepos()[0] ?? allRepos[0];
    if (!repoObj) return;
    opts.onBeforeOpen();
    setComposerRepo(repoObj.repo);
    const intent = openOpts?.intent ?? 'deploy';
    setComposerIntent(intent);
    if (
      intent !== 'rollback' &&
      !openOpts?.repo &&
      opts.selectedRepoKey() === 'all' &&
      allRepos.length > 1
    ) {
      setComposerRepos(allRepos.map((r) => r.repo));
    } else {
      setComposerRepos([repoObj.repo]);
    }
    setRollbackSha(intent === 'rollback' ? (openOpts?.ref ?? '') : '');
    const wf =
      (openOpts?.workflowPath &&
        repoObj.workflows.find((w) => w.path === openOpts.workflowPath)) ||
      (openOpts?.environment &&
        repoObj.workflows.find(
          (w) => w.provider === 'jenkins' && w.environment === openOpts.environment,
        )) ||
      repoObj.workflows[0];
    const wfEnvSpec = wf?.inputs?.find((i) => i.name === 'environment');
    const wfDefaultEnv = wfEnvSpec?.default || wfEnvSpec?.options?.[0];
    const preferredEnv =
      openOpts?.environment ??
      wf?.environment ??
      wfDefaultEnv ??
      repoObj.environments[0]?.name ??
      'staging';
    const nextRef =
      openOpts?.ref ??
      repoObj.currentBranch ??
      wf?.defaultRef ??
      repoObj.defaultBranch;
    setTriggerMode(wf ? 'workflow' : 'deployment');
    setWorkflowPath(wf?.path ?? '');
    setDeployEnv(preferredEnv);
    resetJenkinsStageState(wf);
    if (openOpts?.jenkinsStrategy) {
      setJenkinsStrategy(openOpts.jenkinsStrategy);
    }
    if (openOpts?.artifactBuildNumber) {
      setArtifactBuildNumber(openOpts.artifactBuildNumber);
    }
    syncInputsForWorkflow(wf, preferredEnv, nextRef);
    setDeployRef(nextRef);
    setDeployDescription('');
    setAdvancedOpen(false);
    setProdConfirm('');
    setComposerOpen(true);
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
        const envName =
          deployEnv().trim() || single.environments[0]?.name || 'staging';
        const ref =
          deployRef().trim() || single.currentBranch || single.defaultBranch;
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
        setTriggerMode('workflow');
        setWorkflowPath(ghWf.path);
        resetJenkinsStageState(ghWf);
        syncInputsForWorkflow(ghWf, envName, deployRef().trim());
        return;
      }
      setTriggerMode('deployment');
      setWorkflowPath('');
      setWorkflowInputs({});
      return;
    }
    if (curWf?.inputs?.some((i) => i.name === 'environment')) {
      setWorkflowInputs((prev) => ({ ...prev, environment: envName }));
    }
  };

  const resetComposer = () => {
    setComposerOpen(false);
    setComposerIntent('deploy');
    setRollbackSha('');
    setProdConfirm('');
  };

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
    const allBuildOnly = isMultiRepoDispatch()
      ? multiRepoPlans().every((p) => p.twoStage) &&
        jenkinsStrategy() === 'build_only'
      : isTwoStageJenkins() && jenkinsStrategy() === 'build_only';
    if (allBuildOnly) {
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
    opts.setActionError(null);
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
          if (failedRepos.length === 1) {
            const single = activeDeployments().find((r) => r.repo === failedRepos[0]);
            if (single) {
              const envName =
                deployEnv().trim() || single.environments[0]?.name || 'staging';
              const wf = resolveWorkflowForRepo(single, envName);
              setTriggerMode(wf ? 'workflow' : 'deployment');
              setWorkflowPath(wf?.path ?? '');
              resetJenkinsStageState(wf);
              syncInputsForWorkflow(wf, envName, ref);
            }
          }
          opts.setActionError(errMsgs.join(' · '));
          return;
        }
        setComposerOpen(false);
        setProdConfirm('');
        if (isTwoStageJenkins() && jenkinsStrategy() === 'build_only') {
          opts.onToast(`Started builds on ${ref} across ${plans.length} repos`);
        } else {
          opts.onToast(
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
        opts.onToast(`Started artifact build on ${ref}`);
      } else if (twoStage && strategy === 'build_and_deploy') {
        opts.onToast(
          `Started artifact build → auto-deploy to ${env || 'target'}`,
        );
      } else if (twoStage && strategy === 'deploy_artifact') {
        opts.onToast(`Deploying artifact #${buildNum} to ${env || 'target'}`);
      } else {
        opts.onToast(`Dispatched ${env || 'deploy'} on ${ref}`);
      }
    } catch (err) {
      opts.setActionError(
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

  const pickQuickRef = (refName: string) => {
    const prev = deployRef().trim();
    setDeployRef(refName);
    updateBranchInputsIfSynced(refName, prev, true);
  };

  const handleDeployRefInput = (nextVal: string) => {
    const prev = deployRef().trim();
    setDeployRef(nextVal);
    updateBranchInputsIfSynced(nextVal.trim(), prev);
  };

  const selectWorkflow = (wf: WorkflowOption) => {
    setWorkflowPath(wf.path);
    const wfEnvSpec = wf.inputs?.find((i) => i.name === 'environment');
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
  };

  const updateWorkflowInput = (name: string, val: string) => {
    setWorkflowInputs((prev) => ({ ...prev, [name]: val }));
  };

  return {
    composerOpen,
    setComposerOpen,
    composerRepoObj,
    selectedComposerRepos,
    isMultiRepoDispatch,
    composerIntent,
    composerEnvironments,
    targetEnvName,
    selectedEnvObj,
    activeWorkflowObj,
    triggerMode,
    setTriggerMode,
    workflowPath,
    deployEnv,
    setDeployEnv,
    deployRef,
    workflowInputs,
    visibleWorkflowInputs,
    jenkinsStrategy,
    setJenkinsStrategy,
    isTwoStageJenkins,
    artifactBuildNumber,
    setArtifactBuildNumber,
    parsedArtifactBuildNum,
    deployDescription,
    setDeployDescription,
    advancedOpen,
    toggleAdvanced: () => setAdvancedOpen((v) => !v),
    prodConfirm,
    setProdConfirm,
    isProtectedTarget,
    isProdConfirmed,
    blockingIssueCount,
    canDispatch,
    primaryCtaLabel,
    quickRefs,
    multiRepoPlans,
    openComposer,
    resetComposer,
    toggleComposerRepo,
    selectAllComposerRepos,
    selectEnvironment,
    pickQuickRef,
    handleDeployRefInput,
    selectWorkflow,
    updateWorkflowInput,
    submitDispatch,
    handleDispatch,
    mountRefInput: (el: HTMLInputElement) => {
      if (composerOpen()) {
        queueMicrotask(() => el.focus());
      }
    },
  };
}
