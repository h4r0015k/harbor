import type {
  DeploymentRun,
  DeploymentState,
  RepoDeployments,
  WorkflowOption,
} from '../../types';

export interface MultiRepoDispatchPlan {
  repoObj: RepoDeployments;
  wf: WorkflowOption | undefined;
  mode: 'workflow' | 'deployment';
  twoStage: boolean;
  strategy: 'build_only' | 'build_and_deploy' | undefined;
  inputs: Record<string, string> | undefined;
}

export const STATE_DOT: Record<
  DeploymentState,
  { dot: string; label: string; badge: string }
> = {
  active: { dot: 'bg-ok', label: 'Active', badge: 'bg-ok-bg text-ok border-ok-border' },
  success: { dot: 'bg-ok', label: 'Passed', badge: 'bg-ok-bg text-ok border-ok-border' },
  in_progress: {
    dot: 'bg-accent animate-pulse',
    label: 'Running',
    badge: 'bg-info-bg text-info border-info-border',
  },
  queued: {
    dot: 'bg-accent animate-pulse',
    label: 'Queued',
    badge: 'bg-info-bg text-info border-info-border',
  },
  waiting: {
    dot: 'bg-warn',
    label: 'Waiting',
    badge: 'bg-warn-bg text-warn border-warn-border',
  },
  failure: {
    dot: 'bg-danger',
    label: 'Failed',
    badge: 'bg-danger-bg text-danger border-danger-border',
  },
  cancelled: {
    dot: 'bg-fg-subtle',
    label: 'Cancelled',
    badge: 'bg-surface-2 text-fg-subtle border-border',
  },
  inactive: {
    dot: 'bg-fg-subtle',
    label: 'Inactive',
    badge: 'bg-surface-2 text-fg-subtle border-border',
  },
};

export function splitRepoSlug(slug: string): { owner: string; name: string } {
  const idx = slug.indexOf('/');
  if (idx <= 0) return { owner: '', name: slug };
  return { owner: slug.slice(0, idx), name: slug.slice(idx + 1) };
}

export function isProdEnvName(name: string): boolean {
  return /^(prod|production)$/i.test(name.trim());
}

export function runTitleAlreadyHasEnv(name: string, env?: string): boolean {
  const e = env?.trim().toLowerCase();
  if (!e) return false;
  return name.trim().toLowerCase().endsWith(e);
}

export function formatDefaultFailurePrompt(repo: string, run: DeploymentRun): string {
  const target = run.environment ? `${repo} (${run.environment})` : repo;
  const isJenkins = run.provider === 'jenkins';
  const numLabel = run.buildNumber ?? run.id;
  const sourceLabel = isJenkins ? 'Jenkins build' : 'GitHub deployment run';
  const workflowLabel = isJenkins ? 'Job' : 'Workflow';
  const lines = [
    `Investigate failed ${sourceLabel} #${numLabel} for ${target} on ref ${run.ref} (${run.sha}):`,
    `- ${workflowLabel}: ${run.name} (${run.workflowPath})`,
  ];
  if (run.failedSummary) {
    lines.push(`- Failure: ${run.failedSummary}`);
  }
  if (run.failedLogSnippet) {
    lines.push('', 'Failed log excerpt:', run.failedLogSnippet);
  }
  lines.push(
    '',
    'Locate the root cause in the repository and propose or apply a fix.',
  );
  return lines.join('\n');
}
