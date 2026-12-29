import type {
  Agent,
  AgentPlan,
  CreateTargetInput,
  DeployProvider,
  DeploymentRun,
  DiffFile,
  DiffMode,
  DirInfo,
  JenkinsConfig,
  JenkinsJobMapping,
  JenkinsJobSummary,
  PullRequest,
  RepoDeployments,
  ReviewIssue,
  SecretEntry,
  TestCase,
  WorkspaceTarget,
} from '../../types';
import { formatFeedbackPrompt, slugify } from '../format';
import { ApiError } from './config';
import { mockConnectorsApi, resetMockConnectors } from './connectorsMockApi';
import type { AgentFileMatch, HarborAPI } from './types';

interface MockState {
  agents: Agent[];
  diffs: Record<string, Record<DiffMode, DiffFile[]>>;
  plans: Record<string, AgentPlan>;
  planHistory: Record<string, AgentPlan[]>;
  prs: Record<string, PullRequest[]>;
  issues: Record<string, ReviewIssue[]>;
  tests: Record<string, TestCase[]>;
  deployments: Record<string, RepoDeployments[]>;
  secrets: SecretEntry[];
  secretValues: Record<string, string>;
  jenkinsConfig: JenkinsConfig;
  jenkinsJobs: JenkinsJobSummary[];
}

let mockStatePromise: Promise<MockState> | null = null;

function getMockState(): Promise<MockState> {
  if (!mockStatePromise) {
    mockStatePromise = import('../mockData').then((m) => ({
      agents: structuredClone(m.INITIAL_AGENTS),
      diffs: structuredClone(m.INITIAL_DIFFS),
      plans: structuredClone(m.INITIAL_PLANS),
      planHistory: structuredClone(m.INITIAL_PLAN_HISTORY),
      prs: structuredClone(m.INITIAL_PRS),
      issues: structuredClone(m.INITIAL_REVIEW_ISSUES),
      tests: structuredClone(m.INITIAL_TESTS_BY_AGENT),
      deployments: structuredClone(m.INITIAL_DEPLOYMENTS),
      secrets: structuredClone(m.MOCK_SECRETS),
      secretValues: structuredClone(m.MOCK_SECRET_VALUES),
      jenkinsConfig: structuredClone(m.MOCK_JENKINS_CONFIG),
      jenkinsJobs: structuredClone(m.MOCK_JENKINS_JOBS),
    }));
  }
  return mockStatePromise;
}

export function resetMockState(): void {
  mockStatePromise = null;
  resetMockConnectors();
}

function buildTarget(input: CreateTargetInput): WorkspaceTarget {
  const slug = slugify(input.name, `item-${Date.now()}`);
  return {
    id: `tgt-${slug}-${Math.random().toString(36).slice(2, 6)}`,
    name: input.name.trim() || slug,
    path:
      input.path.trim() ||
      (input.kind === 'worktree'
        ? `/Users/dev/work/.harbor/worktrees/${slug}`
        : `/Users/dev/work/${slug}`),
    kind: input.kind,
    branch:
      input.kind === 'folder'
        ? undefined
        : input.branch?.trim() || `agent/${slug}`,
    baseBranch:
      input.kind === 'folder'
        ? undefined
        : input.baseBranch?.trim() || 'main',
    additions: 0,
    deletions: 0,
    filesChanged: 0,
  };
}

export const mockApi: HarborAPI = {
  ...mockConnectorsApi,
  async getVersion() {
    return {
      version:
        (import.meta.env.VITE_APP_VERSION as string | undefined) || 'preview',
    };
  },
  async listAgents() {
    const ms = await getMockState();
    return structuredClone(ms.agents);
  },

  async createAgent(input) {
    const ms = await getMockState();
    const trimmedCwd = input.cwd.trim();
    const derivedName =
      input.name.trim() ||
      trimmedCwd.split('/').filter(Boolean).pop() ||
      `agent-${ms.agents.length + 1}`;
    const slug = slugify(derivedName, `item-${Date.now()}`);
    const cwd = trimmedCwd || input.targets[0]?.path || `/Users/dev/work/${slug}`;
    const rawTargets =
      input.targets.length > 0
        ? input.targets
        : [{ name: derivedName, path: cwd, kind: 'folder' as const }];
    const targets = rawTargets.map(buildTarget);

    const rawParent = input.parentId?.trim();
    let parentId: string | undefined;
    if (rawParent) {
      const parent = ms.agents.find((a) => a.id === rawParent);
      if (parent) {
        parentId = parent.parentId || parent.id;
      }
    }

    const now = new Date().toISOString();
    const agent: Agent = {
      id: `agent-${slug}-${Math.random().toString(36).slice(2, 6)}`,
      parentId,
      name: derivedName,
      cwd,
      targets,
      permissionMode: input.permissionMode,
      status: input.initialPrompt ? 'working' : 'idle',
      statusDetail: input.initialPrompt
        ? 'Starting task from initial prompt'
        : `Ready (${targets.length} target${targets.length > 1 ? 's' : ''})`,
      updatedAt: now,
      lastUsedAt: now,
    };

    ms.agents = [agent, ...ms.agents];
    ms.diffs[agent.id] = { working: [], branch: [] };
    ms.prs[agent.id] = [];
    ms.issues[agent.id] = [];
    return structuredClone(agent);
  },

  async browseDirs(path) {
    const ms = await getMockState();
    const homeDir = '/Users/dev/work';
    const seen = new Set<string>();
    const recent: DirInfo[] = [];
    for (const agent of ms.agents) {
      const target = agent.targets[0];
      const dirPath = agent.cwd || target?.path;
      if (!dirPath || seen.has(dirPath)) continue;
      seen.add(dirPath);
      const branch = target?.branch;
      recent.push({
        path: dirPath,
        name: dirPath.split('/').filter(Boolean).pop() || dirPath,
        exists: true,
        isDir: true,
        isGitRepo: target?.kind === 'repo' || target?.kind === 'worktree',
        isWorktree: target?.kind === 'worktree',
        branch,
        protectedBranch: branch === 'main' || branch === 'master',
      });
    }
    const requested = path?.trim() || recent[0]?.path || homeDir;
    const matched = recent.find((d) => d.path === requested);
    const current: DirInfo = matched ?? {
      path: requested,
      name: requested.split('/').filter(Boolean).pop() || requested,
      exists: true,
      isDir: true,
      isGitRepo: false,
      isWorktree: false,
    };
    const parts = requested.split('/').filter(Boolean);
    const parent = parts.length > 1 ? `/${parts.slice(0, -1).join('/')}` : '/';
    return {
      homeDir,
      current,
      browseDir: requested,
      parent,
      entries: recent,
      recent,
    };
  },

  async renameAgent(id, name) {
    const ms = await getMockState();
    const trimmed = name.trim();
    const now = new Date().toISOString();
    let updated: Agent | undefined;
    ms.agents = ms.agents.map((a) => {
      if (a.id !== id) return a;
      updated = { ...a, name: trimmed, updatedAt: now, lastUsedAt: now };
      return updated;
    });
    if (!updated) {
      throw new Error(`agent ${id} not found`);
    }
    return structuredClone(updated);
  },

  async setAgentParent(id, parentId) {
    const ms = await getMockState();
    const rawParent = parentId?.trim() || '';
    if (rawParent === id) {
      throw new Error('session cannot be its own parent');
    }
    let nextParent = '';
    if (rawParent) {
      const targetParent = ms.agents.find((a) => a.id === rawParent);
      if (!targetParent) {
        throw new Error(`parent session ${rawParent} not found`);
      }
      nextParent = targetParent.parentId || targetParent.id;
      if (nextParent === id) {
        throw new Error('session cannot be its own parent');
      }
    }
    const now = new Date().toISOString();
    let updated: Agent | undefined;
    ms.agents = ms.agents.map((a) => {
      if (a.id === id) {
        updated = {
          ...a,
          parentId: nextParent || undefined,
          updatedAt: now,
          lastUsedAt: now,
        };
        return updated;
      }
      if (nextParent && a.parentId === id) {
        return { ...a, parentId: nextParent, updatedAt: now };
      }
      return a;
    });
    if (!updated) {
      throw new Error(`agent ${id} not found`);
    }
    return structuredClone(updated);
  },

  async archiveAgent(id) {
    const ms = await getMockState();
    const idx = ms.agents.findIndex((a) => a.id === id);
    if (idx === -1) throw new Error(`agent ${id} not found`);
    ms.agents[idx].archived = true;
    ms.agents[idx].status = 'idle';
    ms.agents[idx].statusDetail = 'Archived';
    ms.agents[idx].updatedAt = new Date().toISOString();
    return structuredClone(ms.agents[idx]);
  },

  async restoreAgent(id) {
    const ms = await getMockState();
    const idx = ms.agents.findIndex((a) => a.id === id);
    if (idx === -1) throw new Error(`agent ${id} not found`);
    const now = new Date().toISOString();
    ms.agents[idx].archived = false;
    ms.agents[idx].statusDetail = 'Restored';
    ms.agents[idx].updatedAt = now;
    ms.agents[idx].lastUsedAt = now;
    return structuredClone(ms.agents[idx]);
  },

  async touchAgent(id) {
    const ms = await getMockState();
    const idx = ms.agents.findIndex((a) => a.id === id);
    if (idx === -1) throw new Error(`agent ${id} not found`);
    const now = new Date().toISOString();
    ms.agents[idx].updatedAt = now;
    ms.agents[idx].lastUsedAt = now;
    return structuredClone(ms.agents[idx]);
  },

  async deleteAgent(id) {
    const ms = await getMockState();
    ms.agents = ms.agents
      .filter((a) => a.id !== id)
      .map((a) => (a.parentId === id ? { ...a, parentId: undefined } : a));
    delete ms.diffs[id];
    delete ms.plans[id];
    delete ms.prs[id];
    delete ms.issues[id];
  },

  async removeTarget(agentId, targetId) {
    const ms = await getMockState();
    const agent = ms.agents.find((a) => a.id === agentId);
    if (agent) {
      agent.targets = agent.targets.filter((t) => t.id !== targetId);
    }
    const diffs = ms.diffs[agentId];
    if (diffs) {
      diffs.working = diffs.working.filter((f) => f.targetId !== targetId);
      diffs.branch = diffs.branch.filter((f) => f.targetId !== targetId);
    }
  },

  async restartAgent(id, opts) {
    const ms = await getMockState();
    const idx = ms.agents.findIndex((a) => a.id === id);
    if (idx === -1) {
      throw new Error(`agent ${id} not found`);
    }
    const existing = ms.agents[idx];
    const now = new Date().toISOString();
    const next: Agent = {
      ...existing,
      claudeSessionId: opts?.fresh ? undefined : existing.claudeSessionId,
      canaryStatus: opts?.fresh ? undefined : existing.canaryStatus,
      canaryMisses: opts?.fresh ? 0 : existing.canaryMisses,
      status: 'idle',
      statusDetail: opts?.fresh
        ? 'Fresh session started'
        : existing.claudeSessionId
          ? 'Session resumed'
          : 'Session restarted',
      updatedAt: now,
      lastUsedAt: now,
    };
    ms.agents[idx] = next;
    return structuredClone(next);
  },

  async discardDiffFile(agentId, targetId, filePath) {
    const ms = await getMockState();
    const list = ms.diffs[agentId]?.working;
    if (list) {
      ms.diffs[agentId].working = list.filter(
        (f) => !(f.path === filePath && (!targetId || f.targetId === targetId)),
      );
    }
  },

  async getDiff(agentId, mode) {
    const ms = await getMockState();
    return structuredClone(ms.diffs[agentId]?.[mode] ?? []);
  },

  async getSingleFileDiff(agentId, targetId, path, mode) {
    const ms = await getMockState();
    const list = ms.diffs[agentId]?.[mode] ?? [];
    const found = list.find(
      (f) => (!targetId || f.targetId === targetId) && f.path === path,
    );
    if (!found) {
      throw new Error(`diff file ${path} not found`);
    }
    return structuredClone(found);
  },

  async getPlan(agentId) {
    const ms = await getMockState();
    const plan = ms.plans[agentId];
    return plan ? structuredClone(plan) : null;
  },

  async getPlanHistory(agentId) {
    const ms = await getMockState();
    return structuredClone(ms.planHistory[agentId] ?? []);
  },

  async submitPlan(agentId, plan) {
    const ms = await getMockState();
    const prev = ms.plans[agentId];
    const next = structuredClone(plan);
    if (!next.version || next.version <= 0) {
      next.version = prev ? prev.version + 1 : 1;
    }
    if (prev && next.version > prev.version) {
      const hist = ms.planHistory[agentId] ?? [];
      if (hist.length === 0 || hist[hist.length - 1].version !== prev.version) {
        ms.planHistory[agentId] = [...hist, structuredClone(prev)].slice(-10);
      }
    }
    ms.plans[agentId] = next;
    return structuredClone(next);
  },

  async updatePlanStep(agentId, stepId, status) {
    const ms = await getMockState();
    const plan = ms.plans[agentId];
    if (!plan) {
      throw new Error(`plan for ${agentId} not found`);
    }
    const updated: AgentPlan = {
      ...plan,
      steps: plan.steps.map((s) => (s.id === stepId ? { ...s, status } : s)),
      updatedAt: 'just now',
    };
    ms.plans[agentId] = updated;
    return structuredClone(updated);
  },

  async sendPlanFeedback() {
    return { injected: false };
  },

  async getPRs(agentId) {
    const ms = await getMockState();
    return structuredClone(ms.prs[agentId] ?? []);
  },

  async getIssues(agentId) {
    const ms = await getMockState();
    return structuredClone(ms.issues[agentId] ?? []);
  },

  async updateIssueStatus(agentId, issueId, status) {
    const ms = await getMockState();
    const list = ms.issues[agentId];
    if (!list) return;
    ms.issues[agentId] = list.map((iss) =>
      iss.id === issueId ? { ...iss, status } : iss,
    );
  },

  async getTests(agentId) {
    const ms = await getMockState();
    return structuredClone(ms.tests[agentId] ?? []);
  },

  async upsertTests(agentId, input) {
    const ms = await getMockState();
    const existing = input.replace ? [] : [...(ms.tests[agentId] ?? [])];
    for (const raw of input.tests) {
      const title = raw.title.trim();
      if (!title) continue;
      const idx = existing.findIndex(
        (t) =>
          (raw.id && t.id === raw.id) ||
          t.title.toLowerCase() === title.toLowerCase(),
      );
      const next: TestCase = {
        id:
          (idx !== -1 ? existing[idx].id : raw.id) ||
          `tc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
        title,
        owner: raw.owner ?? 'agent',
        stage: raw.stage ?? 'local',
        status: raw.status ?? 'pending',
        steps: raw.steps,
        expected: raw.expected,
        command: raw.command,
        evidence: raw.evidence,
        filePath: raw.filePath,
        source: raw.source,
        updatedAt: 'just now',
      };
      if (idx !== -1) {
        existing[idx] = next;
      } else {
        existing.push(next);
      }
    }
    ms.tests[agentId] = existing;
    return structuredClone(existing);
  },

  async updateTest(agentId, testId, patch) {
    const ms = await getMockState();
    const list = ms.tests[agentId] ?? [];
    const next = list.map((tc) =>
      tc.id === testId
        ? {
            ...tc,
            status: patch.status,
            evidence:
              patch.evidence !== undefined ? patch.evidence : tc.evidence,
            updatedAt: 'just now',
          }
        : tc,
    );
    ms.tests[agentId] = next;
    return structuredClone(next);
  },

  async deleteTest(agentId, testId) {
    const ms = await getMockState();
    const next = (ms.tests[agentId] ?? []).filter((tc) => tc.id !== testId);
    ms.tests[agentId] = next;
    return structuredClone(next);
  },

  async postIssueGitHubComment(agentId, issueId) {
    const ms = await getMockState();
    const list = ms.issues[agentId] ?? [];
    const target = list.find((iss) => iss.id === issueId);
    if (!target) {
      throw new Error(`issue ${issueId} not found`);
    }
    const commentId = Math.floor(Date.now() % 100000);
    const commentUrl = `${target.prUrl ?? 'https://github.com/mock/repo/pull/1'}#discussion_r${commentId}`;
    const updated: ReviewIssue = {
      ...target,
      githubCommentId: commentId,
      githubCommentUrl: commentUrl,
    };
    ms.issues[agentId] = list.map((iss) =>
      iss.id === issueId ? updated : iss,
    );
    return { issue: structuredClone(updated), commentId, commentUrl };
  },

  async postIssuesGitHubReview(agentId, payload) {
    const ms = await getMockState();
    const reviewId = Math.floor(Date.now() % 100000);
    const reviewUrl = `https://github.com/mock/repo/pull/1#pullrequestreview-${reviewId}`;
    const list = ms.issues[agentId] ?? [];
    ms.issues[agentId] = list.map((iss) =>
      payload.issueIds.includes(iss.id)
        ? { ...iss, githubCommentId: reviewId, githubCommentUrl: reviewUrl }
        : iss,
    );
    return {
      reviewId,
      reviewUrl,
      state: payload.event,
      count: payload.issueIds.length,
      issues: structuredClone(ms.issues[agentId]),
    };
  },

  async sendFeedback(_agentId, items, prompt) {
    return {
      formattedPrompt: prompt?.trim() || formatFeedbackPrompt(items),
    };
  },

  async sendPrompt(_agentId, _prompt, _opts) {
    return { injected: true };
  },

  async uploadAttachment(agentId, file) {
    const safeName = file.name || 'screenshot.png';
    return {
      path: `/tmp/harbor-attachments/${agentId}/${safeName}`,
      name: safeName,
      size: file.size || 1024,
      mimeType: file.type || 'image/png',
    };
  },

  async searchAgentFiles(agentId, query) {
    const ms = await getMockState();
    const q = query.trim().toLowerCase();
    const seen = new Set<string>();
    const out: AgentFileMatch[] = [];
    const diffs = ms.diffs[agentId];
    for (const f of [...(diffs?.working ?? []), ...(diffs?.branch ?? [])]) {
      const key = `${f.targetName}:${f.path}`;
      if (seen.has(key)) continue;
      if (!q || f.path.toLowerCase().includes(q) || f.targetName.toLowerCase().includes(q)) {
        seen.add(key);
        out.push({
          path: f.path,
          fullPath: f.path,
          targetName: f.targetName,
        });
      }
      if (out.length >= 50) break;
    }
    return out;
  },

  async getDeployments(agentId) {
    const ms = await getMockState();
    return structuredClone(ms.deployments[agentId] ?? []);
  },

  async dispatchDeployment(agentId, input) {
    const ms = await getMockState();
    const list = ms.deployments[agentId] ?? [];
    const target = list.find((d) => d.repo === input.repo || d.targetId === input.targetId);
    const runId = Math.floor(8850000 + (Date.now() % 10000));
    const wf = target?.workflows.find((w) => w.path === input.workflowPath);
    const provider: DeployProvider = input.provider ?? wf?.provider ?? 'github';
    const buildNumber =
      provider === 'jenkins' ? Math.floor(143 + (Date.now() % 100)) : undefined;
    const resolvedBuildJob = input.buildJobPath ?? wf?.buildJobPath ?? '';
    const isBuildOnly =
      provider === 'jenkins' &&
      Boolean(resolvedBuildJob) &&
      input.jenkinsStrategy === 'build_only';
    const hasChainBuild =
      provider === 'jenkins' && Boolean(resolvedBuildJob) && !isBuildOnly;
    const chainStage: DeploymentRun['chainStage'] = hasChainBuild
      ? input.jenkinsStrategy === 'deploy_artifact'
        ? 'deploying'
        : 'building_artifact'
      : undefined;
    const upstreamBuildNumber =
      hasChainBuild && input.jenkinsStrategy === 'deploy_artifact'
        ? input.artifactBuildNumber ?? wf?.recentArtifacts?.[0]?.number ?? 2194
        : undefined;
    const baseUrl = ms.jenkinsConfig.serverUrl || 'https://jenkins.acme-internal.example';
    const runWorkflowPath = isBuildOnly
      ? resolvedBuildJob
      : input.workflowPath || '.github/workflows/deploy.yml';
    const jobSegments = runWorkflowPath
      .split('/')
      .filter(Boolean)
      .map((seg) => `job/${encodeURIComponent(seg)}`)
      .join('/');
    const run: DeploymentRun = {
      id: runId,
      provider,
      buildNumber,
      chainStage,
      upstreamBuildNumber,
      name: isBuildOnly
        ? resolvedBuildJob.split('/').pop() || 'Artifact build'
        : input.mode === 'workflow'
          ? wf?.name || input.workflowPath?.split('/').pop() || 'Workflow dispatch'
          : `Deploy to ${input.environment || 'production'}`,
      workflowPath: runWorkflowPath,
      environment: isBuildOnly
        ? undefined
        : input.environment || wf?.environment || input.inputs?.environment || 'staging',
      ref: input.ref,
      sha: '9e2a41f',
      status: chainStage === 'building_artifact' ? 'in_progress' : 'queued',
      actor: 'h4r0015k',
      createdAt: 'just now',
      url:
        provider === 'jenkins'
          ? `${baseUrl.replace(/\/$/, '')}/${jobSegments}/${buildNumber}/`
          : `https://github.com/${input.repo}/actions/runs/${runId}`,
    };
    if (target) {
      target.runs = [run, ...target.runs];
    }
    return structuredClone(run);
  },

  async reviewDeploymentApproval(agentId, payload) {
    const ms = await getMockState();
    const list = ms.deployments[agentId] ?? [];
    const target = list.find((d) => d.repo === payload.repo);
    if (!target) return;
    target.pendingApprovals = target.pendingApprovals.filter(
      (a) => !(a.runId === payload.runId && a.environmentId === payload.environmentId),
    );
    target.runs = target.runs.map((r) =>
      r.id === payload.runId
        ? { ...r, status: payload.state === 'approved' ? 'in_progress' : 'cancelled' }
        : r,
    );
  },

  async rerunDeploymentRun(agentId, payload) {
    const ms = await getMockState();
    const list = ms.deployments[agentId] ?? [];
    const target = list.find((d) => d.repo === payload.repo);
    const existing = target?.runs.find((r) => r.id === payload.runId);
    const nextRun: DeploymentRun = {
      ...(existing ?? {
        id: payload.runId,
        name: 'Deployment run',
        workflowPath: '.github/workflows/deploy.yml',
        ref: 'main',
        sha: '8f41c2a',
        actor: 'h4r0015k',
        url: `https://github.com/${payload.repo}/actions/runs/${payload.runId}`,
      }),
      id: Math.floor(8860000 + (Date.now() % 10000)),
      status: 'queued',
      createdAt: 'just now',
      duration: undefined,
      failedSummary: undefined,
      failedLogSnippet: undefined,
    };
    if (target) {
      target.runs = [nextRun, ...target.runs];
    }
    return structuredClone(nextRun);
  },

  async cancelDeploymentRun(agentId, payload) {
    const ms = await getMockState();
    const list = ms.deployments[agentId] ?? [];
    const target = list.find((d) => d.repo === payload.repo);
    if (!target) return;
    target.pendingApprovals = target.pendingApprovals.filter((a) => a.runId !== payload.runId);
    target.runs = target.runs.map((r) =>
      r.id === payload.runId ? { ...r, status: 'cancelled' } : r,
    );
  },

  async sendDeploymentFailureToAgent() {
    return { injected: false };
  },

  async listSecrets() {
    const ms = await getMockState();
    return {
      secrets: structuredClone(ms.secrets),
      keyBackend: 'preview',
      locked: false,
      passphraseProtected: false,
    };
  },

  async unlockSecrets() {
    return {
      unlocked: true,
      keyBackend: 'preview',
      locked: false,
      passphraseProtected: false,
    };
  },

  async lockSecrets() {
    return {
      locked: false,
      keyBackend: 'preview',
      passphraseProtected: false,
    };
  },

  async setSecretsPassphrase() {
    return {
      keyBackend: 'preview',
      locked: false,
      passphraseProtected: false,
    };
  },

  async removeSecretsPassphrase() {
    return {
      keyBackend: 'preview',
      locked: false,
      passphraseProtected: false,
    };
  },

  async listSecretApprovals() {
    return [];
  },

  async listSecretAudit() {
    return [];
  },

  async resolveSecretApproval() {},

  async createSecret(input) {
    const ms = await getMockState();
    const key = input.key
      .trim()
      .toUpperCase()
      .replace(/[^A-Z0-9_]+/g, '_')
      .replace(/^_+|_+$/g, '');
    const value = (input.value ?? '').trim();
    if (!key || !value) {
      throw new ApiError('Key and value are required');
    }
    if (ms.secrets.some((s) => s.key === key)) {
      throw new ApiError(`Secret key ${key} already exists`);
    }
    const id = `sec-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
    const entry: SecretEntry = {
      id,
      key,
      env: input.env.trim().toLowerCase() || 'dev',
      url: input.url?.trim() || undefined,
      username: input.username?.trim() || undefined,
      description: input.description?.trim() || undefined,
      allowMcp: input.allowMcp,
      hasValue: true,
      updatedAt: new Date().toISOString(),
    };
    ms.secretValues[id] = value;
    ms.secrets = [entry, ...ms.secrets];
    return structuredClone(entry);
  },

  async updateSecret(id, patch) {
    const ms = await getMockState();
    const idx = ms.secrets.findIndex((s) => s.id === id);
    if (idx === -1) {
      throw new ApiError('Secret not found');
    }
    const cur = ms.secrets[idx];
    const nextKey =
      patch.key !== undefined
        ? patch.key
            .trim()
            .toUpperCase()
            .replace(/[^A-Z0-9_]+/g, '_')
            .replace(/^_+|_+$/g, '')
        : cur.key;
    if (!nextKey) throw new ApiError('Key is required');
    if (ms.secrets.some((s) => s.id !== id && s.key === nextKey)) {
      throw new ApiError(`Secret key ${nextKey} already exists`);
    }
    const nextVal = patch.value?.trim();
    if (nextVal) {
      ms.secretValues[id] = nextVal;
    }
    const updated: SecretEntry = {
      ...cur,
      key: nextKey,
      env:
        patch.env !== undefined
          ? patch.env.trim().toLowerCase() || 'dev'
          : cur.env,
      url:
        patch.url !== undefined ? patch.url.trim() || undefined : cur.url,
      username:
        patch.username !== undefined
          ? patch.username.trim() || undefined
          : cur.username,
      description:
        patch.description !== undefined
          ? patch.description.trim() || undefined
          : cur.description,
      allowMcp:
        patch.allowMcp !== undefined ? patch.allowMcp : cur.allowMcp,
      requireApproval:
        patch.requireApproval !== undefined
          ? patch.requireApproval
          : cur.requireApproval,
      proxyOnly:
        patch.proxyOnly !== undefined ? patch.proxyOnly : cur.proxyOnly,
      updatedAt: new Date().toISOString(),
    };
    ms.secrets[idx] = updated;
    return structuredClone(updated);
  },

  async deleteSecret(id) {
    const ms = await getMockState();
    delete ms.secretValues[id];
    ms.secrets = ms.secrets.filter((s) => s.id !== id);
  },

  async revealSecret(id) {
    const ms = await getMockState();
    return ms.secretValues[id] ?? '';
  },

  async getJenkinsConfig() {
    const ms = await getMockState();
    return structuredClone(ms.jenkinsConfig);
  },

  async saveJenkinsConfig(input) {
    const ms = await getMockState();
    const sec = ms.secrets.find((s) => s.id === input.secretId);
    const proxySec = input.proxySecretId
      ? ms.secrets.find((s) => s.id === input.proxySecretId)
      : undefined;
    ms.jenkinsConfig = {
      secretId: input.secretId,
      secretKey: sec?.key,
      proxySecretId: input.proxySecretId || undefined,
      proxySecretKey: proxySec?.key,
      serverUrl: sec?.url,
      repoJobs: structuredClone(input.repoJobs),
    };
    return structuredClone(ms.jenkinsConfig);
  },

  async testJenkinsConnection(secretId, proxySecretId) {
    const ms = await getMockState();
    const sec = ms.secrets.find((s) => s.id === secretId);
    if (!sec) {
      return { ok: false, error: 'Secret not found' };
    }
    if (!sec.url) {
      return { ok: false, error: 'Selected secret has no Jenkins URL' };
    }
    if (proxySecretId) {
      const pSec = ms.secrets.find((s) => s.id === proxySecretId);
      if (!pSec || !pSec.username) {
        return {
          ok: false,
          error: 'Reverse proxy secret must include a username and password',
        };
      }
    }
    return {
      ok: true,
      url: sec.url,
      nodeName: 'built-in',
    };
  },

  async listJenkinsJobs() {
    const ms = await getMockState();
    return structuredClone(ms.jenkinsJobs);
  },

  async discoverJenkinsMappings(secretId, repos) {
    const ms = await getMockState();
    const sec = ms.secrets.find((s) => s.id === secretId);
    if (!sec) {
      throw new ApiError('Selected Vault secret not found');
    }
    const repoJobs: Record<string, JenkinsJobMapping[]> = {};
    let matchedCount = 0;
    for (const repo of repos) {
      const existing = ms.jenkinsConfig.repoJobs[repo];
      if (existing && existing.length > 0) {
        repoJobs[repo] = structuredClone(existing);
        matchedCount += existing.length;
        continue;
      }
      const base = repo.split('/').pop() || repo;
      const generated: JenkinsJobMapping[] = [
        {
          environment: 'dev',
          jobPath: `1-${base}-feature-deploy-to-dev`,
          buildJobPath: `${base}-feature-artifact`,
          pipelineName: `${base}-feature-pipeline`,
          protected: false,
        },
        {
          environment: 'dev2',
          jobPath: `1-${base}-feature-deploy-to-dev2`,
          buildJobPath: `${base}-feature-artifact`,
          pipelineName: `${base}-feature-pipeline`,
          protected: false,
        },
      ];
      repoJobs[repo] = generated;
      matchedCount += generated.length;
    }
    return { repoJobs, matchedCount };
  },
};
