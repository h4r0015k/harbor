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
  MOCK_REVIEW_ISSUES,
} from './mockData';

/**
 * HarborAPI is the narrow contract between the SolidJS UI (Brick 1)
 * and the Go daemon (Brick 2+).
 *
 * In Brick 2, we implement `httpApi: HarborAPI` calling `fetch('/api/...')`
 * and swap the exported `api` instance without modifying UI components.
 */
interface HarborAPI {
  listAgents(): Promise<Agent[]>;
  createAgent(input: CreateAgentInput): Promise<Agent>;
  renameAgent(id: string, name: string): Promise<Agent>;
  deleteAgent(id: string): Promise<void>;
  getDiff(agentId: string, mode: DiffMode): Promise<DiffFile[]>;
  getPlan(agentId: string): Promise<AgentPlan | null>;
  getPRs(agentId: string): Promise<PullRequest[]>;
  runCodeReview(agentId: string): Promise<ReviewIssue[]>;
  sendFeedback(
    agentId: string,
    items: FeedbackItem[],
  ): Promise<{ formattedPrompt: string }>;
}

let mockAgents: Agent[] = structuredClone(INITIAL_AGENTS);
const mockDiffs: Record<string, Record<DiffMode, DiffFile[]>> =
  structuredClone(INITIAL_DIFFS);
const mockPlans: Record<string, AgentPlan> = structuredClone(INITIAL_PLANS);
const mockPRs: Record<string, PullRequest[]> = structuredClone(INITIAL_PRS);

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
    delete mockPRs[id];
  },

  async getDiff(agentId, mode) {
    return structuredClone(mockDiffs[agentId]?.[mode] ?? []);
  },

  async getPlan(agentId) {
    const plan = mockPlans[agentId];
    return plan ? structuredClone(plan) : null;
  },

  async getPRs(agentId) {
    return structuredClone(mockPRs[agentId] ?? []);
  },

  async runCodeReview(agentId) {
    return structuredClone(MOCK_REVIEW_ISSUES[agentId] ?? []);
  },

  async sendFeedback(_agentId, items) {
    return {
      formattedPrompt: formatFeedbackPrompt(items),
    };
  },
};

export const api: HarborAPI = mockApi;
