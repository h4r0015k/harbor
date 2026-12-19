import { announce } from './uiPrefs';
import { setJenkinsSavedHandler } from './jenkinsStore';
import { api, isMockMode } from '../lib/api';
import {
  activeAgentId,
  appendTerminalOutput,
  hasAgent,
  setAgentStatus,
  setState,
} from './coreState';
import type {
  DeployProvider,
  DeploymentRun,
  DispatchDeploymentInput,
} from '../types';

function scheduleSimulatedRunCompletion(
  agentId: string,
  repoSlug: string,
  runId: number,
  envName: string | undefined,
  ref: string,
  sha: string,
): void {
  window.setTimeout(() => {
    if (!hasAgent(agentId)) return;
    setState(
      'deploymentsByAgent',
      agentId,
      (list = []) =>
        list.map((r) =>
          r.repo !== repoSlug
            ? r
            : {
                ...r,
                runs: r.runs.map((run) => {
                  if (run.id !== runId) return run;
                  if (run.chainStage === 'building_artifact') {
                    return {
                      ...run,
                      status: 'in_progress' as const,
                      chainStage: 'deploying' as const,
                      upstreamBuildNumber: run.upstreamBuildNumber ?? 2195,
                    };
                  }
                  if (run.status === 'queued') {
                    return { ...run, status: 'in_progress' as const };
                  }
                  return run;
                }),
              },
        ),
    );
  }, 1100);

  window.setTimeout(() => {
    if (!hasAgent(agentId)) return;
    let completed = false;
    setState(
      'deploymentsByAgent',
      agentId,
      (list = []) =>
        list.map((r) => {
          if (r.repo !== repoSlug) return r;
          const nextRuns = r.runs.map((run) => {
            if (run.id !== runId || run.status === 'cancelled') return run;
            completed = true;
            return {
              ...run,
              status: 'success' as const,
              duration: '24s',
              ...(run.chainStage
                ? { chainStage: 'chained_complete' as const }
                : {}),
            };
          });
          if (!completed || !envName) return { ...r, runs: nextRuns };
          const hasEnv = r.environments.some((e) => e.name === envName);
          const nextEnvs = hasEnv
            ? r.environments.map((e) =>
                e.name === envName
                  ? { ...e, state: 'active' as const, ref, sha, updatedAt: 'just now' }
                  : e,
              )
            : [
                {
                  id: Date.now(),
                  name: envName,
                  protected: /prod/i.test(envName),
                  state: 'active' as const,
                  ref,
                  sha,
                  actor: 'h4r0015k',
                  updatedAt: 'just now',
                },
                ...r.environments,
              ];
          return { ...r, environments: nextEnvs, runs: nextRuns, updatedAt: 'just now' };
        }),
    );
    if (completed) {
      announce(`Deployment run finished on ${envName || repoSlug}`);
    }
  }, 2200);
}

export async function loadAgentPRs(
  agentId: string,
  opts?: { refresh?: boolean },
): Promise<void> {
  if (!agentId || !hasAgent(agentId)) return;
  if (isMockMode()) {
    const prs = await api.getPRs(agentId, opts);
    if (hasAgent(agentId)) {
      setState('prsByAgent', agentId, prs);
    }
    return;
  }

  setState('prsLoadingByAgent', agentId, true);
  setState('prsErrorByAgent', agentId, null);
  try {
    const prs = await api.getPRs(agentId, opts);
    if (!hasAgent(agentId)) return;
    setState('prsByAgent', agentId, prs);
  } catch (err) {
    if (!hasAgent(agentId)) return;
    setState(
      'prsErrorByAgent',
      agentId,
      err instanceof Error
        ? err.message
        : 'Unable to load GitHub pull requests',
    );
  } finally {
    if (hasAgent(agentId)) {
      setState('prsLoadingByAgent', agentId, false);
    }
  }
}

const deployLoadGenByAgent = new Map<string, number>();

export async function loadAgentDeployments(
  agentId: string,
  opts?: { refresh?: boolean },
): Promise<void> {
  if (!agentId || !hasAgent(agentId)) return;

  const gen = (deployLoadGenByAgent.get(agentId) ?? 0) + 1;
  deployLoadGenByAgent.set(agentId, gen);
  const isLatest = () =>
    deployLoadGenByAgent.get(agentId) === gen && hasAgent(agentId);

  setState('deploymentsLoadingByAgent', agentId, true);
  setState('deploymentsErrorByAgent', agentId, null);
  try {
    const list = await api.getDeployments(agentId, opts);
    if (!isLatest()) return;
    setState('deploymentsByAgent', agentId, list);
  } catch (err) {
    if (!isLatest()) return;
    setState(
      'deploymentsErrorByAgent',
      agentId,
      err instanceof Error ? err.message : 'Unable to load GitHub deployments',
    );
  } finally {
    if (isLatest()) {
      setState('deploymentsLoadingByAgent', agentId, false);
    }
  }
}

export async function dispatchAgentDeployment(
  input: DispatchDeploymentInput,
): Promise<void> {
  const id = activeAgentId();
  if (!id || !hasAgent(id)) return;

  if (isMockMode()) {
    const newRun = await api.dispatchDeployment(id, input);
    setState('deploymentsByAgent', id, (prev = []) =>
      prev.map((r) =>
        r.repo === input.repo ? { ...r, runs: [newRun, ...r.runs] } : r,
      ),
    );
    const envName =
      newRun.environment ||
      input.environment ||
      input.inputs?.environment ||
      'staging';
    appendTerminalOutput(
      id,
      `\r\n\x1b[34m❯ [harbor deploy]\x1b[0m Triggered ${newRun.name} on \x1b[1m${input.ref}\x1b[0m (${envName})\r\n\x1b[1;32mclaude>\x1b[0m `,
    );
    scheduleSimulatedRunCompletion(
      id,
      input.repo,
      newRun.id,
      envName,
      input.ref,
      newRun.sha,
    );
    announce(`Triggered ${newRun.name} on ${input.ref}`);
    return;
  }

  await api.dispatchDeployment(id, input);
  await loadAgentDeployments(id, { refresh: true });
  announce(`Triggered deployment on ${input.ref}`);
}

export async function reviewAgentDeploymentApproval(payload: {
  repo: string;
  runId: number;
  environmentId: number;
  environmentName: string;
  state: 'approved' | 'rejected';
  comment?: string;
}): Promise<void> {
  const id = activeAgentId();
  if (!id || !hasAgent(id)) return;

  if (!isMockMode()) {
    await api.reviewDeploymentApproval(id, payload);
    await loadAgentDeployments(id, { refresh: true });
    announce(
      `${payload.state === 'approved' ? 'Approved' : 'Rejected'} ${payload.environmentName} deployment`,
    );
    return;
  }

  let runRef = 'main';
  let runSha = '8f41c2a';
  setState('deploymentsByAgent', id, (prev = []) =>
    prev.map((r) => {
      if (r.repo !== payload.repo) return r;
      const matched = r.runs.find((x) => x.id === payload.runId);
      if (matched) {
        runRef = matched.ref;
        runSha = matched.sha;
      }
      return {
        ...r,
        pendingApprovals: r.pendingApprovals.filter(
          (a) => !(a.runId === payload.runId && a.environmentId === payload.environmentId),
        ),
        runs: r.runs.map((run) =>
          run.id === payload.runId
            ? {
                ...run,
                status: payload.state === 'approved' ? 'in_progress' : 'cancelled',
              }
            : run,
        ),
      };
    }),
  );

  void api.reviewDeploymentApproval(id, payload).catch(() => {});
  appendTerminalOutput(
    id,
    `\r\n\x1b[33m❯ [harbor deploy]\x1b[0m ${payload.state === 'approved' ? 'Approved' : 'Rejected'} ${payload.environmentName} gate for run #${payload.runId}\r\n\x1b[1;32mclaude>\x1b[0m `,
  );
  if (payload.state === 'approved') {
    scheduleSimulatedRunCompletion(
      id,
      payload.repo,
      payload.runId,
      payload.environmentName,
      runRef,
      runSha,
    );
  }
  announce(
    `${payload.state === 'approved' ? 'Approved' : 'Rejected'} ${payload.environmentName} deployment`,
  );
}

export async function rerunAgentDeploymentRun(payload: {
  repo: string;
  runId: number;
  failedOnly?: boolean;
  provider?: DeployProvider;
  workflowPath?: string;
  buildNumber?: number;
}): Promise<void> {
  const id = activeAgentId();
  if (!id || !hasAgent(id)) return;

  if (!isMockMode()) {
    await api.rerunDeploymentRun(id, payload);
    await loadAgentDeployments(id, { refresh: true });
    announce(`Re-running workflow #${payload.buildNumber ?? payload.runId}`);
    return;
  }

  const cloned = await api.rerunDeploymentRun(id, payload);
  setState('deploymentsByAgent', id, (prev = []) =>
    prev.map((r) =>
      r.repo === payload.repo ? { ...r, runs: [cloned, ...r.runs] } : r,
    ),
  );
  scheduleSimulatedRunCompletion(
    id,
    payload.repo,
    cloned.id,
    cloned.environment,
    cloned.ref,
    cloned.sha,
  );
  announce(`Re-running workflow #${payload.buildNumber ?? payload.runId}`);
}

export async function cancelAgentDeploymentRun(payload: {
  repo: string;
  runId: number;
  provider?: DeployProvider;
  workflowPath?: string;
  buildNumber?: number;
}): Promise<void> {
  const id = activeAgentId();
  if (!id || !hasAgent(id)) return;

  if (!isMockMode()) {
    await api.cancelDeploymentRun(id, payload);
    await loadAgentDeployments(id, { refresh: true });
    announce(`Cancelled workflow #${payload.buildNumber ?? payload.runId}`);
    return;
  }

  setState('deploymentsByAgent', id, (prev = []) =>
    prev.map((r) =>
      r.repo !== payload.repo
        ? r
        : {
            ...r,
            pendingApprovals: r.pendingApprovals.filter((a) => a.runId !== payload.runId),
            runs: r.runs.map((run) =>
              run.id === payload.runId ? { ...run, status: 'cancelled' } : run,
            ),
          },
    ),
  );
  void api.cancelDeploymentRun(id, payload).catch(() => {});
  announce(`Cancelled workflow #${payload.buildNumber ?? payload.runId}`);
}

export async function sendDeploymentFailureToAgent(
  repo: string,
  run: DeploymentRun,
  prompt: string,
): Promise<void> {
  const id = activeAgentId();
  if (!id || !hasAgent(id)) return;
  const body = prompt.trim();
  if (!body) return;

  const displayNum = run.buildNumber ?? run.id;
  setAgentStatus(id, 'working', `Investigating failed deploy #${displayNum}`);
  if (!isMockMode()) {
    try {
      const res = await api.sendDeploymentFailureToAgent(id, {
        repo,
        runId: run.id,
        prompt: body,
        provider: run.provider,
        workflowPath: run.workflowPath,
        buildNumber: run.buildNumber,
      });
      if (!res.injected) {
        if (hasAgent(id)) {
          setAgentStatus(id, 'idle');
        }
        announce('Agent is not running — failed deploy logs were not sent');
        return;
      }
      announce(`Sent failed deploy #${displayNum} logs to Claude`);
    } catch (err) {
      if (hasAgent(id)) {
        setAgentStatus(id, 'idle');
      }
      announce(
        err instanceof Error ? err.message : 'Unable to send failure to Claude',
      );
    }
    return;
  }

  const formatted = body.replace(/\n/g, '\r\n');
  appendTerminalOutput(
    id,
    `\r\n\x1b[34m❯ [harbor deploy failure]\x1b[0m\r\n${formatted}\r\n\r\n\x1b[32m✻ Analyzing deployment failure on ${run.environment || repo}...\x1b[0m\r\n\r\n\x1b[1;32mclaude>\x1b[0m `,
  );
  announce(`Sent failed deploy #${displayNum} to agent`);
}

setJenkinsSavedHandler(() => {
  const id = activeAgentId();
  if (id && hasAgent(id)) {
    void loadAgentDeployments(id, { refresh: true });
  }
});
