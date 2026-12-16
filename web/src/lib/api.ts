import { createSignal } from 'solid-js';
import type {
  Agent,
  AgentPlan,
  CreateAgentInput,
  CreateTargetInput,
  DeployProvider,
  DeploymentRun,
  DiffFile,
  DiffMode,
  DirBrowseResponse,
  DirInfo,
  DispatchDeploymentInput,
  FeedbackItem,
  JenkinsConfig,
  JenkinsDiscoverResult,
  JenkinsJobMapping,
  JenkinsJobSummary,
  JenkinsTestResult,
  PlanStep,
  PullRequest,
  RepoDeployments,
  ReviewIssue,
  SecretApprovalRequest,
  SecretAuditEntry,
  SecretEntry,
  TestCase,
  TestStatus,
  UpsertSecretInput,
  UpsertTestsInput,
  WorkspaceTarget,
} from '../types';
import { formatFeedbackPrompt, slugify } from './format';

export const IS_HOSTED_BUILD = import.meta.env.VITE_HOSTED === '1';
export const DAEMON_URL_STORAGE_KEY = 'harbor:daemonUrl';
const DEFAULT_LOCAL_DAEMON_URL = 'http://127.0.0.1:7777';

export function normalizeDaemonUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(trimmed);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      return null;
    }
    return u.origin;
  } catch {
    return null;
  }
}

function resolveInitialDaemonUrl(): string {
  if (!IS_HOSTED_BUILD || typeof window === 'undefined') {
    return '';
  }
  try {
    const param = new URLSearchParams(window.location.search).get('daemon');
    if (param) {
      const parsed = normalizeDaemonUrl(param);
      if (parsed) return parsed;
    }
    const saved = window.localStorage.getItem(DAEMON_URL_STORAGE_KEY);
    if (saved) {
      const parsed = normalizeDaemonUrl(saved);
      if (parsed) return parsed;
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_LOCAL_DAEMON_URL;
}

const [isMockMode, setMockMode] = createSignal<boolean>(
  IS_HOSTED_BUILD || import.meta.env.VITE_MOCK === '1',
);
const [daemonBaseUrl, _setDaemonBaseUrl] = createSignal<string>(
  resolveInitialDaemonUrl(),
);

export function setDaemonBaseUrl(url: string): void {
  _setDaemonBaseUrl(normalizeDaemonUrl(url) ?? '');
}

export function apiUrl(path: string): string {
  const base = daemonBaseUrl();
  return base ? `${base}${path}` : path;
}

export function localImageUrl(path: string, agentId?: string): string {
  const params = new URLSearchParams({ path });
  if (agentId) {
    params.set('agentId', agentId);
  }
  return apiUrl(`/api/fs/image?${params.toString()}`);
}

export function wsUrl(path: string): string {
  const base = daemonBaseUrl();
  if (base) {
    const normalized = normalizeDaemonUrl(base);
    if (normalized) {
      const u = new URL(normalized);
      const proto = u.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${u.host}${path}`;
    }
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${path}`;
}

export async function probeDaemon(baseUrl = daemonBaseUrl()): Promise<boolean> {
  const trimmed = baseUrl.trim();
  let url = '/api/health';
  if (trimmed) {
    const normalized = normalizeDaemonUrl(trimmed);
    if (!normalized) return false;
    url = `${normalized}/api/health`;
  }
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 1200);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    return res.ok;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}

export { isMockMode, setMockMode, daemonBaseUrl };

export interface UploadedAttachment {
  path: string;
  name: string;
  size: number;
  mimeType: string;
}

export interface AgentFileMatch {
  path: string;
  fullPath: string;
  targetName: string;
}

/**
 * HarborAPI is the narrow contract between the SolidJS UI and the Go daemon.
 */
interface HarborAPI {
  listAgents(): Promise<Agent[]>;
  createAgent(input: CreateAgentInput): Promise<Agent>;
  browseDirs(path?: string): Promise<DirBrowseResponse>;
  renameAgent(id: string, name: string): Promise<Agent>;
  setAgentParent(id: string, parentId: string | null): Promise<Agent>;
  archiveAgent(id: string): Promise<Agent>;
  restoreAgent(id: string): Promise<Agent>;
  deleteAgent(id: string): Promise<void>;
  removeTarget(agentId: string, targetId: string): Promise<void>;
  restartAgent(
    id: string,
    opts?: { fresh?: boolean; handoff?: boolean },
  ): Promise<Agent>;
  discardDiffFile(
    agentId: string,
    targetId: string,
    filePath: string,
  ): Promise<void>;
  getDiff(agentId: string, mode: DiffMode): Promise<DiffFile[]>;
  getSingleFileDiff(
    agentId: string,
    targetId: string,
    path: string,
    mode: DiffMode,
  ): Promise<DiffFile>;
  getPlan(agentId: string): Promise<AgentPlan | null>;
  getPlanHistory(agentId: string): Promise<AgentPlan[]>;
  submitPlan(
    agentId: string,
    plan: AgentPlan,
    opts?: { syncSteps?: boolean },
  ): Promise<AgentPlan>;
  updatePlanStep(
    agentId: string,
    stepId: string,
    status: PlanStep['status'],
  ): Promise<AgentPlan>;
  sendPlanFeedback(
    agentId: string,
    prompt: string,
  ): Promise<{ injected?: boolean }>;
  getPRs(agentId: string, opts?: { refresh?: boolean }): Promise<PullRequest[]>;
  getIssues(agentId: string): Promise<ReviewIssue[]>;
  updateIssueStatus(
    agentId: string,
    issueId: string,
    status: 'open' | 'fixed' | 'dismissed',
  ): Promise<void>;
  getTests(agentId: string): Promise<TestCase[]>;
  upsertTests(agentId: string, input: UpsertTestsInput): Promise<TestCase[]>;
  updateTest(
    agentId: string,
    testId: string,
    patch: { status: TestStatus; evidence?: string },
  ): Promise<TestCase[]>;
  deleteTest(agentId: string, testId: string): Promise<TestCase[]>;
  postIssueGitHubComment(
    agentId: string,
    issueId: string,
    payload: {
      body: string;
      path?: string;
      line?: number;
      startLine?: number;
      side?: 'RIGHT' | 'LEFT';
      fallbackGeneral?: boolean;
    },
  ): Promise<{ issue: ReviewIssue; commentId: number; commentUrl: string }>;
  postIssuesGitHubReview(
    agentId: string,
    payload: {
      issueIds: string[];
      event: 'PENDING' | 'COMMENT';
      body?: string;
      commentBodies?: Record<string, string>;
    },
  ): Promise<{
    reviewId: number;
    reviewUrl: string;
    state: string;
    count: number;
    issues: ReviewIssue[];
  }>;
  sendFeedback(
    agentId: string,
    items: FeedbackItem[],
    prompt?: string,
  ): Promise<{ formattedPrompt: string; injected?: boolean }>;
  sendPrompt(
    agentId: string,
    prompt: string,
    opts?: { submit?: boolean },
  ): Promise<{ injected?: boolean }>;
  uploadAttachment(agentId: string, file: File): Promise<UploadedAttachment>;
  searchAgentFiles(agentId: string, query: string): Promise<AgentFileMatch[]>;
  getDeployments(
    agentId: string,
    opts?: { refresh?: boolean },
  ): Promise<RepoDeployments[]>;
  dispatchDeployment(
    agentId: string,
    input: DispatchDeploymentInput,
  ): Promise<DeploymentRun>;
  reviewDeploymentApproval(
    agentId: string,
    payload: {
      repo: string;
      runId: number;
      environmentId: number;
      state: 'approved' | 'rejected';
      comment?: string;
    },
  ): Promise<void>;
  rerunDeploymentRun(
    agentId: string,
    payload: {
      repo: string;
      runId: number;
      failedOnly?: boolean;
      provider?: DeployProvider;
      workflowPath?: string;
      buildNumber?: number;
    },
  ): Promise<DeploymentRun>;
  cancelDeploymentRun(
    agentId: string,
    payload: {
      repo: string;
      runId: number;
      provider?: DeployProvider;
      workflowPath?: string;
      buildNumber?: number;
    },
  ): Promise<void>;
  sendDeploymentFailureToAgent(
    agentId: string,
    payload: {
      repo: string;
      runId: number;
      prompt: string;
      provider?: DeployProvider;
      workflowPath?: string;
      buildNumber?: number;
    },
  ): Promise<{ injected?: boolean }>;
  getJenkinsConfig(): Promise<JenkinsConfig>;
  saveJenkinsConfig(input: {
    secretId: string;
    proxySecretId?: string;
    repoJobs: Record<string, JenkinsJobMapping[]>;
  }): Promise<JenkinsConfig>;
  testJenkinsConnection(
    secretId: string,
    proxySecretId?: string,
  ): Promise<JenkinsTestResult>;
  listJenkinsJobs(
    secretId?: string,
    proxySecretId?: string,
  ): Promise<JenkinsJobSummary[]>;
  discoverJenkinsMappings(
    secretId: string,
    repos: string[],
    proxySecretId?: string,
  ): Promise<JenkinsDiscoverResult>;
  listSecrets(): Promise<{
    secrets: SecretEntry[];
    keyBackend?: string;
    locked?: boolean;
    passphraseProtected?: boolean;
  }>;
  unlockSecrets(passphrase: string): Promise<{
    unlocked: boolean;
    keyBackend?: string;
    locked?: boolean;
    passphraseProtected?: boolean;
  }>;
  lockSecrets(): Promise<{
    locked: boolean;
    keyBackend?: string;
    passphraseProtected?: boolean;
  }>;
  setSecretsPassphrase(
    newPassphrase: string,
    currentPassphrase?: string,
  ): Promise<{
    keyBackend?: string;
    locked?: boolean;
    passphraseProtected?: boolean;
  }>;
  removeSecretsPassphrase(currentPassphrase: string): Promise<{
    keyBackend?: string;
    locked?: boolean;
    passphraseProtected?: boolean;
  }>;
  listSecretApprovals(): Promise<SecretApprovalRequest[]>;
  listSecretAudit(): Promise<SecretAuditEntry[]>;
  resolveSecretApproval(
    id: string,
    decision: 'allow_once' | 'allow_session' | 'deny',
  ): Promise<void>;
  createSecret(input: UpsertSecretInput): Promise<SecretEntry>;
  updateSecret(
    id: string,
    patch: Partial<UpsertSecretInput>,
  ): Promise<SecretEntry>;
  deleteSecret(id: string): Promise<void>;
  revealSecret(id: string): Promise<string>;
}

export class ApiError extends Error {
  code?: string;
  constructor(message: string, code?: string) {
    super(message);
    this.code = code;
  }
}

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
    mockStatePromise = import('./mockData').then((m) => ({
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

const mockApi: HarborAPI = {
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
      updatedAt: 'just now',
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
    let updated: Agent | undefined;
    ms.agents = ms.agents.map((a) => {
      if (a.id !== id) return a;
      updated = { ...a, name: trimmed, updatedAt: 'just now' };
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
    let updated: Agent | undefined;
    ms.agents = ms.agents.map((a) => {
      if (a.id === id) {
        updated = {
          ...a,
          parentId: nextParent || undefined,
          updatedAt: 'just now',
        };
        return updated;
      }
      if (nextParent && a.parentId === id) {
        return { ...a, parentId: nextParent, updatedAt: 'just now' };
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
    return structuredClone(ms.agents[idx]);
  },

  async restoreAgent(id) {
    const ms = await getMockState();
    const idx = ms.agents.findIndex((a) => a.id === id);
    if (idx === -1) throw new Error(`agent ${id} not found`);
    ms.agents[idx].archived = false;
    ms.agents[idx].statusDetail = 'Restored';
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
    const next: Agent = {
      ...existing,
      claudeSessionId: opts?.fresh ? undefined : existing.claudeSessionId,
      status: 'idle',
      statusDetail: opts?.fresh
        ? 'Fresh session started'
        : existing.claudeSessionId
          ? 'Session resumed'
          : 'Session restarted',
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

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (
    init?.body !== undefined &&
    !(init.body instanceof FormData) &&
    !headers.has('Content-Type')
  ) {
    headers.set('Content-Type', 'application/json');
  }
  const res = await fetch(url, {
    ...init,
    headers,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let msg = `${res.status} ${res.statusText}${text ? `: ${text}` : ''}`;
    let code: string | undefined;
    if (text) {
      try {
        const parsed = JSON.parse(text) as { error?: string; code?: string };
        if (parsed.error) msg = parsed.error;
        if (parsed.code) code = parsed.code;
      } catch {
        // Keep raw error text
      }
    }
    throw new ApiError(msg, code);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  return (await res.json()) as T;
}

const httpApi: HarborAPI = {
  listAgents() {
    return jsonRequest<Agent[]>(apiUrl('/api/agents'));
  },

  createAgent(input) {
    return jsonRequest<Agent>(apiUrl('/api/agents'), {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  browseDirs(path) {
    const query = path ? `?path=${encodeURIComponent(path)}` : '';
    return jsonRequest<DirBrowseResponse>(apiUrl(`/api/fs/dirs${query}`));
  },

  renameAgent(id, name) {
    return jsonRequest<Agent>(apiUrl(`/api/agents/${encodeURIComponent(id)}`), {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    });
  },

  setAgentParent(id, parentId) {
    return jsonRequest<Agent>(apiUrl(`/api/agents/${encodeURIComponent(id)}`), {
      method: 'PATCH',
      body: JSON.stringify({ parentId: parentId ?? '' }),
    });
  },

  archiveAgent(id) {
    return jsonRequest<Agent>(
      apiUrl(`/api/agents/${encodeURIComponent(id)}/archive`),
      { method: 'POST' },
    );
  },

  restoreAgent(id) {
    return jsonRequest<Agent>(
      apiUrl(`/api/agents/${encodeURIComponent(id)}/restore`),
      { method: 'POST' },
    );
  },

  deleteAgent(id) {
    return jsonRequest<void>(apiUrl(`/api/agents/${encodeURIComponent(id)}`), {
      method: 'DELETE',
    });
  },

  removeTarget(agentId, targetId) {
    return jsonRequest<void>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/targets/${encodeURIComponent(targetId)}`,
      ),
      { method: 'DELETE' },
    );
  },

  restartAgent(id, opts) {
    const params = new URLSearchParams();
    if (opts?.fresh) params.set('fresh', '1');
    if (opts?.handoff) params.set('handoff', '1');
    const qs = params.toString();
    return jsonRequest<Agent>(
      apiUrl(`/api/agents/${encodeURIComponent(id)}/restart${qs ? `?${qs}` : ''}`),
      {
        method: 'POST',
      },
    );
  },

  discardDiffFile(agentId, targetId, filePath) {
    return jsonRequest<void>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/diff/discard`),
      {
        method: 'POST',
        body: JSON.stringify({ targetId, filePath }),
      },
    );
  },

  getDiff(agentId, mode) {
    return jsonRequest<DiffFile[]>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/diff?mode=${encodeURIComponent(mode)}`,
      ),
    );
  },

  getSingleFileDiff(agentId, targetId, path, mode) {
    const qs = new URLSearchParams({
      targetId,
      path,
      mode,
    });
    return jsonRequest<DiffFile>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/diff/file?${qs.toString()}`,
      ),
    );
  },

  getPlan(agentId) {
    return jsonRequest<AgentPlan | null>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/plan`),
    );
  },

  getPlanHistory(agentId) {
    return jsonRequest<AgentPlan[]>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/plan/history`),
    );
  },

  submitPlan(agentId, plan, opts) {
    const qs = opts?.syncSteps ? '?syncSteps=1' : '';
    return jsonRequest<AgentPlan>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/plan${qs}`),
      {
        method: 'POST',
        body: JSON.stringify(plan),
      },
    );
  },

  updatePlanStep(agentId, stepId, status) {
    return jsonRequest<AgentPlan>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/plan/steps/${encodeURIComponent(stepId)}`,
      ),
      {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      },
    );
  },

  sendPlanFeedback(agentId, prompt) {
    return jsonRequest<{ injected?: boolean }>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/plan/feedback`),
      {
        method: 'POST',
        body: JSON.stringify({ prompt }),
      },
    );
  },

  getPRs(agentId, opts) {
    const qs = opts?.refresh ? '?refresh=1' : '';
    return jsonRequest<PullRequest[]>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/prs${qs}`),
    );
  },

  getIssues(agentId) {
    return jsonRequest<ReviewIssue[]>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/issues`),
    );
  },

  updateIssueStatus(agentId, issueId, status) {
    return jsonRequest<void>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/issues/${encodeURIComponent(issueId)}`,
      ),
      {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      },
    );
  },

  getTests(agentId) {
    return jsonRequest<TestCase[]>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/tests`),
    );
  },

  upsertTests(agentId, input) {
    return jsonRequest<TestCase[]>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/tests`),
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
  },

  updateTest(agentId, testId, patch) {
    return jsonRequest<TestCase[]>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/tests/${encodeURIComponent(testId)}`,
      ),
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
  },

  deleteTest(agentId, testId) {
    return jsonRequest<TestCase[]>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/tests/${encodeURIComponent(testId)}`,
      ),
      {
        method: 'DELETE',
      },
    );
  },

  postIssueGitHubComment(agentId, issueId, payload) {
    return jsonRequest<{
      issue: ReviewIssue;
      commentId: number;
      commentUrl: string;
    }>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/issues/${encodeURIComponent(issueId)}/github-comment`,
      ),
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  postIssuesGitHubReview(agentId, payload) {
    return jsonRequest<{
      reviewId: number;
      reviewUrl: string;
      state: string;
      count: number;
      issues: ReviewIssue[];
    }>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/issues/github-review`,
      ),
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  sendFeedback(agentId, items, prompt) {
    return jsonRequest<{ formattedPrompt: string; injected?: boolean }>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/feedback`),
      {
        method: 'POST',
        body: JSON.stringify({ items, prompt }),
      },
    );
  },

  sendPrompt(agentId, prompt, opts) {
    return jsonRequest<{ injected?: boolean }>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/prompt`),
      {
        method: 'POST',
        body: JSON.stringify({
          prompt,
          ...(opts?.submit !== undefined ? { submit: opts.submit } : {}),
        }),
      },
    );
  },

  uploadAttachment(agentId, file) {
    const fd = new FormData();
    fd.append('file', file);
    return jsonRequest<UploadedAttachment>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/attachments`),
      {
        method: 'POST',
        body: fd,
      },
    );
  },

  searchAgentFiles(agentId, query) {
    return jsonRequest<AgentFileMatch[]>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/files?q=${encodeURIComponent(query)}`,
      ),
    );
  },

  getDeployments(agentId, opts) {
    const qs = opts?.refresh ? '?refresh=1' : '';
    return jsonRequest<RepoDeployments[]>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/deployments${qs}`),
    );
  },

  dispatchDeployment(agentId, input) {
    return jsonRequest<DeploymentRun>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/deployments/dispatch`),
      {
        method: 'POST',
        body: JSON.stringify(input),
      },
    );
  },

  reviewDeploymentApproval(agentId, payload) {
    return jsonRequest<void>(
      apiUrl(`/api/agents/${encodeURIComponent(agentId)}/deployments/approvals`),
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  rerunDeploymentRun(agentId, payload) {
    return jsonRequest<DeploymentRun>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/deployments/runs/${encodeURIComponent(String(payload.runId))}/rerun`,
      ),
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  cancelDeploymentRun(agentId, payload) {
    return jsonRequest<void>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/deployments/runs/${encodeURIComponent(String(payload.runId))}/cancel`,
      ),
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  sendDeploymentFailureToAgent(agentId, payload) {
    return jsonRequest<{ injected?: boolean }>(
      apiUrl(
        `/api/agents/${encodeURIComponent(agentId)}/deployments/runs/${encodeURIComponent(String(payload.runId))}/send-logs`,
      ),
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  listSecrets() {
    return jsonRequest<{
      secrets: SecretEntry[];
      keyBackend?: string;
      locked?: boolean;
      passphraseProtected?: boolean;
    }>(apiUrl('/api/secrets'));
  },

  unlockSecrets(passphrase) {
    return jsonRequest(apiUrl('/api/secrets/unlock'), {
      method: 'POST',
      body: JSON.stringify({ passphrase }),
    });
  },

  lockSecrets() {
    return jsonRequest(apiUrl('/api/secrets/lock'), {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  setSecretsPassphrase(newPassphrase, currentPassphrase) {
    return jsonRequest(apiUrl('/api/secrets/passphrase'), {
      method: 'POST',
      body: JSON.stringify({
        newPassphrase,
        currentPassphrase: currentPassphrase ?? '',
      }),
    });
  },

  removeSecretsPassphrase(currentPassphrase) {
    return jsonRequest(apiUrl('/api/secrets/passphrase/remove'), {
      method: 'POST',
      body: JSON.stringify({ currentPassphrase }),
    });
  },

  listSecretApprovals() {
    return jsonRequest<{ approvals: SecretApprovalRequest[] }>(
      apiUrl('/api/secrets/approvals'),
    ).then((res) => res.approvals ?? []);
  },

  listSecretAudit() {
    return jsonRequest<{ entries: SecretAuditEntry[] }>(
      apiUrl('/api/secrets/audit'),
    ).then((res) => res.entries ?? []);
  },

  resolveSecretApproval(id, decision) {
    return jsonRequest<void>(
      apiUrl(`/api/secrets/approvals/${encodeURIComponent(id)}`),
      {
        method: 'POST',
        body: JSON.stringify({ decision }),
      },
    );
  },

  createSecret(input) {
    return jsonRequest<SecretEntry>(apiUrl('/api/secrets'), {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  updateSecret(id, patch) {
    return jsonRequest<SecretEntry>(
      apiUrl(`/api/secrets/${encodeURIComponent(id)}`),
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
  },

  deleteSecret(id) {
    return jsonRequest<void>(apiUrl(`/api/secrets/${encodeURIComponent(id)}`), {
      method: 'DELETE',
    });
  },

  revealSecret(id) {
    return jsonRequest<{ value: string }>(
      apiUrl(`/api/secrets/${encodeURIComponent(id)}/reveal`),
    ).then((res) => res.value);
  },

  getJenkinsConfig() {
    return jsonRequest<JenkinsConfig>(apiUrl('/api/jenkins/config'));
  },

  saveJenkinsConfig(input) {
    return jsonRequest<JenkinsConfig>(apiUrl('/api/jenkins/config'), {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  },

  testJenkinsConnection(secretId, proxySecretId) {
    return jsonRequest<JenkinsTestResult>(apiUrl('/api/jenkins/test'), {
      method: 'POST',
      body: JSON.stringify({
        secretId,
        ...(proxySecretId ? { proxySecretId } : {}),
      }),
    });
  },

  listJenkinsJobs(secretId, proxySecretId) {
    const params = new URLSearchParams();
    if (secretId) params.set('secretId', secretId);
    if (proxySecretId) params.set('proxySecretId', proxySecretId);
    const qs = params.toString() ? `?${params.toString()}` : '';
    return jsonRequest<JenkinsJobSummary[]>(apiUrl(`/api/jenkins/jobs${qs}`));
  },

  discoverJenkinsMappings(secretId, repos, proxySecretId) {
    return jsonRequest<JenkinsDiscoverResult>(apiUrl('/api/jenkins/discover'), {
      method: 'POST',
      body: JSON.stringify({
        secretId,
        repos,
        ...(proxySecretId ? { proxySecretId } : {}),
      }),
    });
  },
};

function currentApi(): HarborAPI {
  return isMockMode() ? mockApi : httpApi;
}

export const api: HarborAPI = {
  listAgents: () => currentApi().listAgents(),
  createAgent: (input) => currentApi().createAgent(input),
  browseDirs: (path) => currentApi().browseDirs(path),
  renameAgent: (id, name) => currentApi().renameAgent(id, name),
  setAgentParent: (id, parentId) => currentApi().setAgentParent(id, parentId),
  archiveAgent: (id) => currentApi().archiveAgent(id),
  restoreAgent: (id) => currentApi().restoreAgent(id),
  deleteAgent: (id) => currentApi().deleteAgent(id),
  removeTarget: (agentId, targetId) =>
    currentApi().removeTarget(agentId, targetId),
  restartAgent: (id, opts) => currentApi().restartAgent(id, opts),
  discardDiffFile: (agentId, targetId, filePath) =>
    currentApi().discardDiffFile(agentId, targetId, filePath),
  getDiff: (agentId, mode) => currentApi().getDiff(agentId, mode),
  getSingleFileDiff: (agentId, targetId, path, mode) =>
    currentApi().getSingleFileDiff(agentId, targetId, path, mode),
  getPlan: (agentId) => currentApi().getPlan(agentId),
  getPlanHistory: (agentId) => currentApi().getPlanHistory(agentId),
  submitPlan: (agentId, plan, opts) =>
    currentApi().submitPlan(agentId, plan, opts),
  updatePlanStep: (agentId, stepId, status) =>
    currentApi().updatePlanStep(agentId, stepId, status),
  sendPlanFeedback: (agentId, prompt) =>
    currentApi().sendPlanFeedback(agentId, prompt),
  getPRs: (agentId, opts) => currentApi().getPRs(agentId, opts),
  getIssues: (agentId) => currentApi().getIssues(agentId),
  updateIssueStatus: (agentId, issueId, status) =>
    currentApi().updateIssueStatus(agentId, issueId, status),
  getTests: (agentId) => currentApi().getTests(agentId),
  upsertTests: (agentId, input) => currentApi().upsertTests(agentId, input),
  updateTest: (agentId, testId, patch) =>
    currentApi().updateTest(agentId, testId, patch),
  deleteTest: (agentId, testId) => currentApi().deleteTest(agentId, testId),
  postIssueGitHubComment: (agentId, issueId, payload) =>
    currentApi().postIssueGitHubComment(agentId, issueId, payload),
  postIssuesGitHubReview: (agentId, payload) =>
    currentApi().postIssuesGitHubReview(agentId, payload),
  sendFeedback: (agentId, items, prompt) =>
    currentApi().sendFeedback(agentId, items, prompt),
  sendPrompt: (agentId, prompt, opts) => currentApi().sendPrompt(agentId, prompt, opts),
  uploadAttachment: (agentId, file) =>
    currentApi().uploadAttachment(agentId, file),
  searchAgentFiles: (agentId, query) =>
    currentApi().searchAgentFiles(agentId, query),
  getDeployments: (agentId, opts) =>
    currentApi().getDeployments(agentId, opts),
  dispatchDeployment: (agentId, input) =>
    currentApi().dispatchDeployment(agentId, input),
  reviewDeploymentApproval: (agentId, payload) =>
    currentApi().reviewDeploymentApproval(agentId, payload),
  rerunDeploymentRun: (agentId, payload) =>
    currentApi().rerunDeploymentRun(agentId, payload),
  cancelDeploymentRun: (agentId, payload) =>
    currentApi().cancelDeploymentRun(agentId, payload),
  sendDeploymentFailureToAgent: (agentId, payload) =>
    currentApi().sendDeploymentFailureToAgent(agentId, payload),
  listSecrets: () => currentApi().listSecrets(),
  unlockSecrets: (passphrase) => currentApi().unlockSecrets(passphrase),
  lockSecrets: () => currentApi().lockSecrets(),
  setSecretsPassphrase: (newPassphrase, currentPassphrase) =>
    currentApi().setSecretsPassphrase(newPassphrase, currentPassphrase),
  removeSecretsPassphrase: (currentPassphrase) =>
    currentApi().removeSecretsPassphrase(currentPassphrase),
  listSecretApprovals: () => currentApi().listSecretApprovals(),
  listSecretAudit: () => currentApi().listSecretAudit(),
  resolveSecretApproval: (id, decision) =>
    currentApi().resolveSecretApproval(id, decision),
  createSecret: (input) => currentApi().createSecret(input),
  updateSecret: (id, patch) => currentApi().updateSecret(id, patch),
  deleteSecret: (id) => currentApi().deleteSecret(id),
  revealSecret: (id) => currentApi().revealSecret(id),
  getJenkinsConfig: () => currentApi().getJenkinsConfig(),
  saveJenkinsConfig: (input) => currentApi().saveJenkinsConfig(input),
  testJenkinsConnection: (secretId, proxySecretId) =>
    currentApi().testJenkinsConnection(secretId, proxySecretId),
  listJenkinsJobs: (secretId, proxySecretId) =>
    currentApi().listJenkinsJobs(secretId, proxySecretId),
  discoverJenkinsMappings: (secretId, repos, proxySecretId) =>
    currentApi().discoverJenkinsMappings(secretId, repos, proxySecretId),
};
