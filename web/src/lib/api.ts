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
import { slugify } from './format';
import {
  formatFeedbackPrompt,
  INITIAL_AGENTS,
  INITIAL_DIFFS,
  INITIAL_PLANS,
  INITIAL_PRS,
  INITIAL_REVIEW_ISSUES,
  MOCK_REVIEW_ISSUES,
} from './mockData';

/**
 * HarborAPI is the narrow contract between the SolidJS UI and the Go daemon.
 */
interface HarborAPI {
  listAgents(): Promise<Agent[]>;
  createAgent(input: CreateAgentInput): Promise<Agent>;
  renameAgent(id: string, name: string): Promise<Agent>;
  deleteAgent(id: string): Promise<void>;
  restartAgent(id: string): Promise<Agent>;
  getDiff(agentId: string, mode: DiffMode): Promise<DiffFile[]>;
  getSingleFileDiff(
    agentId: string,
    targetId: string,
    path: string,
    mode: DiffMode,
  ): Promise<DiffFile>;
  getPlan(agentId: string): Promise<AgentPlan | null>;
  submitPlan(agentId: string, plan: AgentPlan): Promise<AgentPlan>;
  getPRs(agentId: string): Promise<PullRequest[]>;
  getIssues(agentId: string): Promise<ReviewIssue[]>;
  runCodeReview(agentId: string): Promise<ReviewIssue[]>;
  updateIssueStatus(
    agentId: string,
    issueId: string,
    status: 'open' | 'fixed' | 'dismissed',
  ): Promise<void>;
  sendFeedback(
    agentId: string,
    items: FeedbackItem[],
  ): Promise<{ formattedPrompt: string; injected?: boolean }>;
}

let mockAgents: Agent[] = structuredClone(INITIAL_AGENTS);
const mockDiffs: Record<string, Record<DiffMode, DiffFile[]>> =
  structuredClone(INITIAL_DIFFS);
const mockPlans: Record<string, AgentPlan> = structuredClone(INITIAL_PLANS);
const mockPRs: Record<string, PullRequest[]> = structuredClone(INITIAL_PRS);
const mockIssues: Record<string, ReviewIssue[]> = structuredClone(
  INITIAL_REVIEW_ISSUES,
);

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
    return structuredClone(mockAgents);
  },

  async createAgent(input) {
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

    mockAgents = [agent, ...mockAgents];
    mockDiffs[agent.id] = { working: [], branch: [] };
    mockPRs[agent.id] = [];
    mockIssues[agent.id] = [];
    return structuredClone(agent);
  },

  async renameAgent(id, name) {
    const trimmed = name.trim();
    let updated: Agent | undefined;
    mockAgents = mockAgents.map((a) => {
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
    mockAgents = mockAgents.filter((a) => a.id !== id);
    delete mockDiffs[id];
    delete mockPlans[id];
    delete mockPRs[id];
    delete mockIssues[id];
  },

  async restartAgent(id) {
    const found = mockAgents.find((a) => a.id === id);
    if (!found) {
      throw new Error(`agent ${id} not found`);
    }
    return structuredClone({ ...found, status: 'idle', statusDetail: 'Session restarted' });
  },

  async getDiff(agentId, mode) {
    return structuredClone(mockDiffs[agentId]?.[mode] ?? []);
  },

  async getSingleFileDiff(agentId, targetId, path, mode) {
    const list = mockDiffs[agentId]?.[mode] ?? [];
    const found = list.find(
      (f) => (!targetId || f.targetId === targetId) && f.path === path,
    );
    if (!found) {
      throw new Error(`diff file ${path} not found`);
    }
    return structuredClone(found);
  },

  async getPlan(agentId) {
    const plan = mockPlans[agentId];
    return plan ? structuredClone(plan) : null;
  },

  async submitPlan(agentId, plan) {
    mockPlans[agentId] = structuredClone(plan);
    return structuredClone(plan);
  },

  async getPRs(agentId) {
    return structuredClone(mockPRs[agentId] ?? []);
  },

  async getIssues(agentId) {
    return structuredClone(mockIssues[agentId] ?? []);
  },

  async runCodeReview(agentId) {
    const issues = structuredClone(MOCK_REVIEW_ISSUES[agentId] ?? []);
    mockIssues[agentId] = issues;
    return structuredClone(issues);
  },

  async updateIssueStatus(agentId, issueId, status) {
    const list = mockIssues[agentId];
    if (!list) return;
    mockIssues[agentId] = list.map((iss) =>
      iss.id === issueId ? { ...iss, status } : iss,
    );
  },

  async sendFeedback(_agentId, items) {
    return {
      formattedPrompt: formatFeedbackPrompt(items),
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
    throw new Error(`${res.status} ${res.statusText}${text ? `: ${text}` : ''}`);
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

  restartAgent(id) {
    return jsonRequest<Agent>(`/api/agents/${encodeURIComponent(id)}/restart`, {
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

  runCodeReview(agentId) {
    return jsonRequest<ReviewIssue[]>(
      `/api/agents/${encodeURIComponent(agentId)}/review`,
      { method: 'POST' },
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

  sendFeedback(agentId, items) {
    return jsonRequest<{ formattedPrompt: string; injected?: boolean }>(
      `/api/agents/${encodeURIComponent(agentId)}/feedback`,
      {
        method: 'POST',
        body: JSON.stringify({ items }),
      },
    );
  },
};

export const USE_MOCK_API = import.meta.env.VITE_MOCK === '1';

export const api: HarborAPI = USE_MOCK_API ? mockApi : httpApi;
