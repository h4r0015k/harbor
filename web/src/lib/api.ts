import type {
  Agent,
  AgentPlan,
  CreateAgentInput,
  CreateTargetInput,
  DiffFile,
  DiffMode,
  FeedbackItem,
  PullRequest,
  ReviewIssue,
  WorkspaceTarget,
} from '../types';
import { formatFeedbackPrompt, slugify } from './format';

/**
 * HarborAPI is the narrow contract between the SolidJS UI and the Go daemon.
 */
interface HarborAPI {
  listAgents(): Promise<Agent[]>;
  createAgent(input: CreateAgentInput): Promise<Agent>;
  renameAgent(id: string, name: string): Promise<Agent>;
  deleteAgent(id: string): Promise<void>;
  restartAgent(id: string, opts?: { fresh?: boolean }): Promise<Agent>;
  getDiff(agentId: string, mode: DiffMode): Promise<DiffFile[]>;
  getSingleFileDiff(
    agentId: string,
    targetId: string,
    path: string,
    mode: DiffMode,
  ): Promise<DiffFile>;
  getPlan(agentId: string): Promise<AgentPlan | null>;
  submitPlan(agentId: string, plan: AgentPlan): Promise<AgentPlan>;
  sendPlanFeedback(
    agentId: string,
    prompt: string,
  ): Promise<{ injected?: boolean }>;
  getPRs(agentId: string): Promise<PullRequest[]>;
  getIssues(agentId: string): Promise<ReviewIssue[]>;
  updateIssueStatus(
    agentId: string,
    issueId: string,
    status: 'open' | 'fixed' | 'dismissed',
  ): Promise<void>;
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
  prs: Record<string, PullRequest[]>;
  issues: Record<string, ReviewIssue[]>;
}

let mockStatePromise: Promise<MockState> | null = null;

function getMockState(): Promise<MockState> {
  if (!mockStatePromise) {
    mockStatePromise = import('./mockData').then((m) => ({
      agents: structuredClone(m.INITIAL_AGENTS),
      diffs: structuredClone(m.INITIAL_DIFFS),
      plans: structuredClone(m.INITIAL_PLANS),
      prs: structuredClone(m.INITIAL_PRS),
      issues: structuredClone(m.INITIAL_REVIEW_ISSUES),
    }));
  }
  return mockStatePromise;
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
    const slug = slugify(input.name, `item-${Date.now()}`);
    const targets = input.targets.map(buildTarget);
    const cwd = input.cwd.trim() || targets[0]?.path || `/Users/dev/work/${slug}`;

    const agent: Agent = {
      id: `agent-${slug}-${Math.random().toString(36).slice(2, 6)}`,
      name: input.name.trim(),
      cwd,
      targets,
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

  async deleteAgent(id) {
    const ms = await getMockState();
    ms.agents = ms.agents.filter((a) => a.id !== id);
    delete ms.diffs[id];
    delete ms.plans[id];
    delete ms.prs[id];
    delete ms.issues[id];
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

  async submitPlan(agentId, plan) {
    const ms = await getMockState();
    ms.plans[agentId] = structuredClone(plan);
    return structuredClone(plan);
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
};

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (init?.body !== undefined && !headers.has('Content-Type')) {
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
    return jsonRequest<Agent[]>('/api/agents');
  },

  createAgent(input) {
    return jsonRequest<Agent>('/api/agents', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },

  renameAgent(id, name) {
    return jsonRequest<Agent>(`/api/agents/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    });
  },

  deleteAgent(id) {
    return jsonRequest<void>(`/api/agents/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
  },

  restartAgent(id, opts) {
    const qs = opts?.fresh ? '?fresh=1' : '';
    return jsonRequest<Agent>(`/api/agents/${encodeURIComponent(id)}/restart${qs}`, {
      method: 'POST',
    });
  },

  getDiff(agentId, mode) {
    return jsonRequest<DiffFile[]>(
      `/api/agents/${encodeURIComponent(agentId)}/diff?mode=${encodeURIComponent(mode)}`,
    );
  },

  getSingleFileDiff(agentId, targetId, path, mode) {
    const qs = new URLSearchParams({
      targetId,
      path,
      mode,
    });
    return jsonRequest<DiffFile>(
      `/api/agents/${encodeURIComponent(agentId)}/diff/file?${qs.toString()}`,
    );
  },

  getPlan(agentId) {
    return jsonRequest<AgentPlan | null>(
      `/api/agents/${encodeURIComponent(agentId)}/plan`,
    );
  },

  submitPlan(agentId, plan) {
    return jsonRequest<AgentPlan>(
      `/api/agents/${encodeURIComponent(agentId)}/plan`,
      {
        method: 'POST',
        body: JSON.stringify(plan),
      },
    );
  },

  sendPlanFeedback(agentId, prompt) {
    return jsonRequest<{ injected?: boolean }>(
      `/api/agents/${encodeURIComponent(agentId)}/plan/feedback`,
      {
        method: 'POST',
        body: JSON.stringify({ prompt }),
      },
    );
  },

  getPRs(agentId) {
    return jsonRequest<PullRequest[]>(
      `/api/agents/${encodeURIComponent(agentId)}/prs`,
    );
  },

  getIssues(agentId) {
    return jsonRequest<ReviewIssue[]>(
      `/api/agents/${encodeURIComponent(agentId)}/issues`,
    );
  },

  updateIssueStatus(agentId, issueId, status) {
    return jsonRequest<void>(
      `/api/agents/${encodeURIComponent(agentId)}/issues/${encodeURIComponent(issueId)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      },
    );
  },

  postIssueGitHubComment(agentId, issueId, payload) {
    return jsonRequest<{
      issue: ReviewIssue;
      commentId: number;
      commentUrl: string;
    }>(
      `/api/agents/${encodeURIComponent(agentId)}/issues/${encodeURIComponent(issueId)}/github-comment`,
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
      `/api/agents/${encodeURIComponent(agentId)}/issues/github-review`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  },

  sendFeedback(agentId, items, prompt) {
    return jsonRequest<{ formattedPrompt: string; injected?: boolean }>(
      `/api/agents/${encodeURIComponent(agentId)}/feedback`,
      {
        method: 'POST',
        body: JSON.stringify({ items, prompt }),
      },
    );
  },
};

export const USE_MOCK_API = import.meta.env.VITE_MOCK === '1';

export const api: HarborAPI = USE_MOCK_API ? mockApi : httpApi;
