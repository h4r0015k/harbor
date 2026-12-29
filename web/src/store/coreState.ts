import { createMemo, createSignal } from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import { emitTerminalOutput } from './terminalStream';
import { api, IS_HOSTED_BUILD, isMockMode } from '../lib/api';
import { agentRecencyMs, computeContentHash, isFileInPlan } from '../lib/format';
import type {
  Agent,
  AgentPlan,
  AgentStatus,
  DiffFile,
  DiffMode,
  DiffViewStyle,
  DraftComment,
  PlanNote,
  PullRequest,
  RepoDeployments,
  ReviewIssue,
  ReviewSize,
  SettledPlanDecision,
  TestCase,
  TestStage,
  WorkspaceTarget,
} from '../types';

export type ReviewTab = 'plan' | 'local' | 'issues' | 'tests' | 'pr' | 'deploy';
export type SplitDirection = 'horizontal' | 'vertical';
export type DropZone = 'left' | 'right' | 'top' | 'bottom' | 'center';

export interface DiffJumpTarget {
  targetId: string;
  filePath: string;
  lineNumber?: number;
}

export const MAX_TERMINAL_CHUNKS = 500;

export interface TerminalBanner {
  tab: ReviewTab;
  text: string;
}

export interface HarborState {
  agents: Agent[];
  diffsByAgent: Record<string, Partial<Record<DiffMode, DiffFile[]>>>;
  plansByAgent: Record<string, AgentPlan | null>;
  planHistoryByAgent: Record<string, AgentPlan[]>;
  settledDecisionsByAgent: Record<string, SettledPlanDecision[]>;
  planLocalEditedByAgent: Record<string, boolean>;
  prsByAgent: Record<string, PullRequest[]>;
  prsLoadingByAgent: Record<string, boolean>;
  prsErrorByAgent: Record<string, string | null>;
  issuesByAgent: Record<string, ReviewIssue[]>;
  testsByAgent: Record<string, TestCase[]>;
  planPendingByAgent: Record<string, boolean>;
  lastDiffUpdateByAgent: Record<string, string>;
  draftComments: DraftComment[];
  planNotes: PlanNote[];
  acknowledgedPlanRisksByAgent: Record<string, Record<string, string>>;
  viewedFilesByAgent: Record<string, Record<string, string>>;
  terminalBannerByAgent: Record<string, TerminalBanner | null>;
  terminalBuffers: Record<string, string[]>;
  terminalEpochByAgent: Record<string, number>;
  deploymentsByAgent: Record<string, RepoDeployments[]>;
  deploymentsLoadingByAgent: Record<string, boolean>;
  deploymentsErrorByAgent: Record<string, string | null>;
  reviewTabByAgent: Record<string, ReviewTab>;
  diffModeByAgent: Record<string, DiffMode>;
  testsStageFilterByAgent: Record<string, 'all' | TestStage>;
}

export type FileReviewState = 'unreviewed' | 'viewed' | 'outdated';

export const [state, setState] = createStore<HarborState>({
  agents: [],
  diffsByAgent: {},
  plansByAgent: {},
  planHistoryByAgent: {},
  settledDecisionsByAgent: {},
  planLocalEditedByAgent: {},
  prsByAgent: {},
  prsLoadingByAgent: {},
  prsErrorByAgent: {},
  issuesByAgent: {},
  testsByAgent: {},
  planPendingByAgent: {},
  lastDiffUpdateByAgent: {},
  draftComments: [],
  planNotes: [],
  acknowledgedPlanRisksByAgent: {},
  viewedFilesByAgent: {},
  terminalBannerByAgent: {},
  terminalBuffers: {},
  terminalEpochByAgent: {},
  deploymentsByAgent: {},
  deploymentsLoadingByAgent: {},
  deploymentsErrorByAgent: {},
  reviewTabByAgent: {},
  diffModeByAgent: {},
  testsStageFilterByAgent: {},
});

let reviewTabLoaders: {
  loadPRs?: (agentId: string) => Promise<void>;
  loadDeployments?: (agentId: string) => Promise<void>;
} = {};

/** Registers lazy PR/deployment loaders to keep coreState free of circular imports. */
export function registerReviewTabLoaders(loaders: typeof reviewTabLoaders): void {
  reviewTabLoaders = loaders;
}

// Scalar UI signals
export const [activeAgentId, setActiveAgentId] = createSignal<string | null>(null);
const [_fallbackReviewTab, _setFallbackReviewTab] = createSignal<ReviewTab>(
  IS_HOSTED_BUILD || isMockMode() ? 'plan' : 'local',
);
export const reviewTab = (): ReviewTab => {
  const id = activeAgentId();
  return (id && state.reviewTabByAgent[id]) || _fallbackReviewTab();
};
export function setReviewTab(next: ReviewTab, agentId?: string): void {
  const id = agentId ?? activeAgentId();
  if (id) {
    setState('reviewTabByAgent', id, next);
  } else {
    _setFallbackReviewTab(next);
  }
  if (id && state.terminalBannerByAgent[id]?.tab === next) {
    setState('terminalBannerByAgent', id, null);
  }
  if (
    next === 'deploy' &&
    id &&
    !isMockMode() &&
    state.deploymentsByAgent[id] === undefined
  ) {
    void reviewTabLoaders.loadDeployments?.(id);
  }
  if (next === 'pr' && id && !isMockMode()) {
    void reviewTabLoaders.loadPRs?.(id);
  }
}

const [_fallbackDiffMode, _setFallbackDiffMode] =
  createSignal<DiffMode>('working');
export const diffMode = (): DiffMode => {
  const id = activeAgentId();
  return (id && state.diffModeByAgent[id]) || _fallbackDiffMode();
};
export function setDiffMode(
  next: DiffMode | ((prev: DiffMode) => DiffMode),
): void {
  const resolved = typeof next === 'function' ? next(diffMode()) : next;
  const id = activeAgentId();
  if (id) {
    setState('diffModeByAgent', id, resolved);
  } else {
    _setFallbackDiffMode(resolved);
  }
  if (!id || isMockMode()) return;
  void api
    .getDiff(id, resolved)
    .then((files) => {
      if (!hasAgent(id)) return;
      setState('diffsByAgent', id, resolved, files);
      if (resolved === 'working') {
        syncTargetStatsFromDiff(id);
      }
    })
    .catch(() => {});
}

export const [diffViewStyle, setDiffViewStyle] =
  createSignal<DiffViewStyle>('unified');
const [_fallbackTestsStageFilter, _setFallbackTestsStageFilter] = createSignal<
  'all' | TestStage
>('all');
export const testsStageFilter = (): 'all' | TestStage => {
  const id = activeAgentId();
  return (
    (id && state.testsStageFilterByAgent[id]) || _fallbackTestsStageFilter()
  );
};
export function setTestsStageFilter(next: 'all' | TestStage): void {
  const id = activeAgentId();
  if (id) {
    setState('testsStageFilterByAgent', id, next);
  } else {
    _setFallbackTestsStageFilter(next);
  }
}

export const [jumpTarget, setJumpTarget] = createSignal<DiffJumpTarget | null>(null);
export const [sidebarOpen, setSidebarOpen] = createSignal(true);
export const [sidebarCompact, setSidebarCompact] = createSignal(false);
export const [reviewOpen, setReviewOpen] = createSignal(true);
export const [reviewSize, setReviewSize] = createSignal<ReviewSize>('wide');
export const [workspacePanes, setWorkspacePanes] = createSignal<string[]>([]);
export const [splitDirection, setSplitDirection] =
  createSignal<SplitDirection>('horizontal');
export const [draggingAgentId, setDraggingAgentId] = createSignal<string | null>(null);
export const [sidebarWidth, setSidebarWidth] = createSignal(248);
export const [reviewWidth, setReviewWidth] = createSignal(540);
export const [newAgentModalOpen, setNewAgentModalOpen] = createSignal(false);
export const [newAgentParentId, setNewAgentParentId] = createSignal<string | null>(null);

export interface ImagePreviewItem {
  path: string;
  agentId?: string;
}

export interface ImagePreviewState {
  images: ImagePreviewItem[];
  index: number;
}

export const [imagePreview, setImagePreview] =
  createSignal<ImagePreviewState | null>(null);

export function openImagePreview(
  images: ImagePreviewItem[],
  index = 0,
): void {
  if (images.length === 0) return;
  const clamped = Math.max(0, Math.min(index, images.length - 1));
  setImagePreview({ images, index: clamped });
}

export function setImagePreviewIndex(index: number): void {
  const cur = imagePreview();
  if (!cur || cur.images.length === 0) return;
  const clamped = Math.max(0, Math.min(index, cur.images.length - 1));
  setImagePreview({ ...cur, index: clamped });
}

export function closeImagePreview(): void {
  setImagePreview(null);
}

export const [shortcutsModalOpen, setShortcutsModalOpen] = createSignal(false);

export function openNewAgentModal(parentId?: string | null): void {
  setNewAgentParentId(parentId?.trim() || null);
  setNewAgentModalOpen(true);
}

export function getAgentPlan(agentId: string): AgentPlan | null {
  return state.plansByAgent[agentId] ?? null;
}

export const [localDaemonDetected, setLocalDaemonDetected] = createSignal(false);

export function cycleReviewSize(): void {
  const cur = reviewSize();
  const next: ReviewSize =
    cur === 'normal' ? 'wide' : cur === 'wide' ? 'full' : 'normal';
  setReviewSize(next);
}

export function sortAgentsByRecency(list: Agent[]): Agent[] {
  return list
    .map((agent, index) => ({ agent, index, ts: agentRecencyMs(agent) }))
    .sort((a, b) => (b.ts !== a.ts ? b.ts - a.ts : a.index - b.index))
    .map((entry) => entry.agent);
}

// Derived state via createMemo
export const activeAgent = createMemo<Agent | undefined>(() =>
  state.agents.find((a) => a.id === activeAgentId()),
);

export const activeAgents = createMemo<Agent[]>(() =>
  sortAgentsByRecency(state.agents.filter((a) => !a.archived)),
);

export const archivedAgents = createMemo<Agent[]>(() =>
  sortAgentsByRecency(state.agents.filter((a) => Boolean(a.archived))),
);

export const activeDiffs = createMemo<DiffFile[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.diffsByAgent[id]?.[diffMode()] ?? [];
});

export const activePRs = createMemo<PullRequest[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.prsByAgent[id] ?? [];
});

export const activeIssues = createMemo<ReviewIssue[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.issuesByAgent[id] ?? [];
});

export const activePlan = createMemo<AgentPlan | null>(() => {
  const id = activeAgentId();
  if (!id) return null;
  return state.plansByAgent[id] ?? null;
});

export const activePlanHistory = createMemo<AgentPlan[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.planHistoryByAgent[id] ?? [];
});

export const activeSettledDecisions = createMemo<SettledPlanDecision[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.settledDecisionsByAgent[id] ?? [];
});

export const activePlanNotes = createMemo<PlanNote[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.planNotes.filter((n) => n.agentId === id);
});

export const isActivePlanPending = createMemo<boolean>(() =>
  Boolean(state.planPendingByAgent[activeAgentId() ?? '']),
);

export const openIssueCount = createMemo<number>(
  () => activeIssues().filter((i) => i.status === 'open').length,
);

export const activeTests = createMemo<TestCase[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.testsByAgent[id] ?? [];
});

export const failedTestsCount = createMemo<number>(
  () => activeTests().filter((t) => t.status === 'failed').length,
);

export const pendingPostDeployTestsCount = createMemo<number>(
  () =>
    activeTests().filter(
      (t) =>
        t.stage === 'post_deploy' &&
        (t.status === 'pending' || t.status === 'running' || t.status === 'failed'),
    ).length,
);

export const activeDiffUpdatedLabel = createMemo<string | null>(
  () => state.lastDiffUpdateByAgent[activeAgentId() ?? ''] ?? null,
);

export const activeDraftComments = createMemo<DraftComment[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.draftComments.filter((c) => c.agentId === id);
});

export const needsAttentionCount = createMemo<number>(
  () => state.agents.filter((a) => a.status === 'needs_attention').length,
);

export const activeTerminalBanner = createMemo<TerminalBanner | null>(
  () => state.terminalBannerByAgent[activeAgentId() ?? ''] ?? null,
);

export const activeDeployments = createMemo<RepoDeployments[]>(
  () => state.deploymentsByAgent[activeAgentId() ?? ''] ?? [],
);

export const activeDeploymentsLoading = createMemo<boolean>(() =>
  Boolean(state.deploymentsLoadingByAgent[activeAgentId() ?? '']),
);

export const activePRsLoading = createMemo<boolean>(() =>
  Boolean(state.prsLoadingByAgent[activeAgentId() ?? '']),
);

export const activePRsError = createMemo<string | null>(
  () => state.prsErrorByAgent[activeAgentId() ?? ''] ?? null,
);

export const activeDeploymentsError = createMemo<string | null>(
  () => state.deploymentsErrorByAgent[activeAgentId() ?? ''] ?? null,
);

export const pendingDeploymentApprovalCount = createMemo<number>(() =>
  activeDeployments().reduce((sum, r) => sum + r.pendingApprovals.length, 0),
);

export const hasActiveDeploymentRun = createMemo<boolean>(() =>
  activeDeployments().some((r) =>
    r.runs.some(
      (run) =>
        run.status === 'queued' ||
        run.status === 'in_progress' ||
        run.status === 'waiting',
    ),
  ),
);

export const hasFailedLatestDeployment = createMemo<boolean>(() =>
  activeDeployments().some((r) => r.runs[0]?.status === 'failure'),
);

export function dismissTerminalBanner(agentId: string): void {
  if (!state.terminalBannerByAgent[agentId]) return;
  setState('terminalBannerByAgent', agentId, null);
}

export function diffFileKey(targetId: string, filePath: string): string {
  return `${targetId}:${filePath}`;
}

export function hasAgent(agentId: string): boolean {
  return state.agents.some((a) => a.id === agentId);
}

export function getAgentPaneNumber(agentId: string): number | null {
  const panes = workspacePanes();
  if (panes.length <= 1) return null;
  const idx = panes.indexOf(agentId);
  return idx !== -1 ? idx + 1 : null;
}

export function getAgentPlacement(agentId: string): string | null {
  const panes = workspacePanes();
  if (panes.length > 1) {
    const idx = panes.indexOf(agentId);
    return idx !== -1 ? `pane ${idx + 1}` : null;
  }
  return activeAgentId() === agentId ? 'active' : null;
}

export function getAgentStats(agent: Agent): {
  additions: number;
  deletions: number;
  filesChanged: number;
  prNumbers: number[];
} {
  let additions = 0;
  let deletions = 0;
  let filesChanged = 0;
  const prNumbers: number[] = [];

  for (const t of agent.targets) {
    additions += t.additions;
    deletions += t.deletions;
    filesChanged += t.filesChanged;
    if (t.prNumber !== undefined) {
      prNumbers.push(t.prNumber);
    }
  }

  return { additions, deletions, filesChanged, prNumbers };
}

function pushTerminalBuffer(agentId: string, chunk: string): void {
  setState('terminalBuffers', agentId, (existing = []) => {
    const next = [...existing, chunk];
    return next.length > MAX_TERMINAL_CHUNKS
      ? next.slice(next.length - MAX_TERMINAL_CHUNKS)
      : next;
  });
}

export function recordTerminalHistoryOnly(agentId: string, chunk: string): void {
  if (!hasAgent(agentId)) return;
  pushTerminalBuffer(agentId, chunk);
}

export function appendTerminalOutput(agentId: string, chunk: string): void {
  if (!hasAgent(agentId)) return;
  pushTerminalBuffer(agentId, chunk);
  emitTerminalOutput(agentId, chunk);
}

export function getTerminalScrollback(agentId: string): string[] {
  return state.terminalBuffers[agentId] ?? [];
}

export function getTerminalEpoch(agentId: string): number {
  return state.terminalEpochByAgent[agentId] ?? 0;
}

export function setAgentStatus(
  agentId: string,
  status: AgentStatus,
  statusDetail?: string,
  opts?: { touch?: boolean },
): void {
  const now = new Date().toISOString();
  setState(
    'agents',
    (a) => a.id === agentId,
    produce((agent) => {
      agent.status = status;
      agent.updatedAt = now;
      if (opts?.touch) {
        agent.lastUsedAt = now;
      }
      if (statusDetail !== undefined) {
        agent.statusDetail = statusDetail;
      }
    }),
  );
}

export function isProtectedBranch(branch?: string): boolean {
  return branch === 'main' || branch === 'master';
}

export function getPrimaryDisplayTargets(agent: Agent): WorkspaceTarget[] {
  if (agent.targets.length <= 1) return agent.targets;
  const nonContainers = agent.targets.filter((candidate) => {
    const cleanCandidate = candidate.path.replace(/\/+$/, '');
    const isParentContainer = agent.targets.some((other) => {
      if (other.id === candidate.id) return false;
      const cleanOther = other.path.replace(/\/+$/, '');
      return cleanOther.startsWith(`${cleanCandidate}/`);
    });
    return !(candidate.kind === 'folder' || isParentContainer);
  });
  return nonContainers.length > 0 ? nonContainers : agent.targets;
}

function diffFileFingerprint(file: DiffFile): string {
  const hunkSig = file.hunks
    .map((h) => {
      const body = h.lines.map((l) => `${l.type}:${l.content}`).join('\n');
      return `${h.header}:${computeContentHash(body)}`;
    })
    .join('|');
  return `${file.status}:${file.additions}:${file.deletions}:${file.hunks.length}:${computeContentHash(hunkSig)}`;
}

export function getFileReviewState(
  agentId: string,
  file: DiffFile,
): FileReviewState {
  const saved =
    state.viewedFilesByAgent[agentId]?.[`working:${diffFileKey(file.targetId, file.path)}`];
  if (!saved) return 'unreviewed';
  return saved === diffFileFingerprint(file) ? 'viewed' : 'outdated';
}

export function countOffPlanFiles(agentId: string): number {
  const plan = state.plansByAgent[agentId] ?? null;
  if (!plan) return 0;
  const files = state.diffsByAgent[agentId]?.working ?? [];
  let offPlan = 0;
  for (const f of files) {
    if (!isFileInPlan(f, plan)) offPlan++;
  }
  return offPlan;
}

export function normalizeQuestionText(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase();
}

export function getAgentReviewSummary(agentId: string): {
  total: number;
  unreviewed: number;
  outdated: number;
  openIssues: number;
  blockingIssues: number;
  unansweredDecisions: number;
  unackedRisks: number;
  offPlanFiles: number;
  needsHuman: boolean;
} {
  const files = state.diffsByAgent[agentId]?.working ?? [];
  let unreviewed = 0;
  let outdated = 0;
  for (const file of files) {
    const reviewState = getFileReviewState(agentId, file);
    if (reviewState === 'outdated') outdated++;
    else if (reviewState === 'unreviewed') unreviewed++;
  }
  const issues = state.issuesByAgent[agentId] ?? [];
  const openList = issues.filter((i) => i.status === 'open');
  const openIssues = openList.length;
  const blockingIssues = openList.filter(
    (i) => i.severity === 'critical' || i.severity === 'high',
  ).length;

  const plan = state.plansByAgent[agentId] ?? null;
  const settled = state.settledDecisionsByAgent[agentId] ?? [];
  let unansweredDecisions = 0;
  let unackedRisks = 0;
  if (plan && plan.status === 'draft') {
    unansweredDecisions = plan.questions.filter((q, idx) => {
      const hasQueued = state.planNotes.some(
        (n) => n.agentId === agentId && n.questionIndex === idx,
      );
      if (hasQueued) return false;
      const norm = normalizeQuestionText(q);
      return !settled.some((d) => normalizeQuestionText(d.question) === norm);
    }).length;
    unackedRisks = plan.risks.filter(
      (r, idx) => !isPlanRiskAcknowledged(agentId, plan.id, idx, r),
    ).length;
  }
  const offPlanFiles = countOffPlanFiles(agentId);
  const agent = state.agents.find((a) => a.id === agentId);
  const needsHuman =
    agent?.status === 'needs_attention' ||
    outdated > 0 ||
    unansweredDecisions > 0 ||
    blockingIssues > 0;

  return {
    total: files.length,
    unreviewed,
    outdated,
    openIssues,
    blockingIssues,
    unansweredDecisions,
    unackedRisks,
    offPlanFiles,
    needsHuman,
  };
}

function agentDiffMode(agentId: string): DiffMode {
  return state.diffModeByAgent[agentId] ?? 'working';
}

function viewedDiffKey(mode: DiffMode, targetId: string, filePath: string): string {
  return `${mode}:${diffFileKey(targetId, filePath)}`;
}

export function isFileViewed(
  agentId: string,
  targetId: string,
  filePath: string,
): boolean {
  const mode = agentDiffMode(agentId);
  const key = viewedDiffKey(mode, targetId, filePath);
  const saved = state.viewedFilesByAgent[agentId]?.[key];
  if (!saved) return false;
  const list = state.diffsByAgent[agentId]?.[mode] ?? [];
  const file = list.find((f) => f.targetId === targetId && f.path === filePath);
  if (!file) return true;
  return saved === diffFileFingerprint(file);
}

export function markFileViewed(
  agentId: string,
  targetId: string,
  filePath: string,
): void {
  const mode = agentDiffMode(agentId);
  const key = viewedDiffKey(mode, targetId, filePath);
  const list = state.diffsByAgent[agentId]?.[mode] ?? [];
  const file = list.find((f) => f.targetId === targetId && f.path === filePath);
  const sig = file ? diffFileFingerprint(file) : 'viewed';
  if (!state.viewedFilesByAgent[agentId]) {
    setState('viewedFilesByAgent', agentId, { [key]: sig });
    return;
  }
  setState('viewedFilesByAgent', agentId, key, sig);
}

export function clearFileViewed(
  agentId: string,
  targetId: string,
  filePath: string,
): void {
  if (!state.viewedFilesByAgent[agentId]) return;
  for (const mode of ['working', 'branch'] as const) {
    const key = viewedDiffKey(mode, targetId, filePath);
    if (state.viewedFilesByAgent[agentId][key]) {
      setState('viewedFilesByAgent', agentId, key, '');
    }
  }
}

export function toggleFileViewed(
  agentId: string,
  targetId: string,
  filePath: string,
): void {
  const mode = agentDiffMode(agentId);
  const key = viewedDiffKey(mode, targetId, filePath);
  const current = isFileViewed(agentId, targetId, filePath);
  if (current) {
    if (!state.viewedFilesByAgent[agentId]) return;
    setState('viewedFilesByAgent', agentId, key, '');
    return;
  }
  markFileViewed(agentId, targetId, filePath);
}

function planRiskKey(planId: string, idx: number): string {
  return `${planId}:${idx}`;
}

export function isPlanRiskAcknowledged(
  agentId: string,
  planId: string,
  idx: number,
  riskText: string,
): boolean {
  const saved =
    state.acknowledgedPlanRisksByAgent[agentId]?.[planRiskKey(planId, idx)];
  return Boolean(saved && saved === computeContentHash(riskText));
}

export function acknowledgeAllPlanRisks(agentId: string, plan: AgentPlan): void {
  if (plan.risks.length === 0) return;
  const updates: Record<string, string> = {};
  plan.risks.forEach((riskText, idx) => {
    updates[planRiskKey(plan.id, idx)] = computeContentHash(riskText);
  });
  setState('acknowledgedPlanRisksByAgent', agentId, (existing = {}) => ({
    ...existing,
    ...updates,
  }));
}

export function togglePlanRiskAcknowledged(
  agentId: string,
  planId: string,
  idx: number,
  riskText: string,
): void {
  const key = planRiskKey(planId, idx);
  if (isPlanRiskAcknowledged(agentId, planId, idx, riskText)) {
    if (!state.acknowledgedPlanRisksByAgent[agentId]) return;
    setState(
      'acknowledgedPlanRisksByAgent',
      agentId,
      produce((map) => {
        delete map[key];
      }),
    );
    return;
  }
  const sig = computeContentHash(riskText);
  if (!state.acknowledgedPlanRisksByAgent[agentId]) {
    setState('acknowledgedPlanRisksByAgent', agentId, { [key]: sig });
    return;
  }
  setState('acknowledgedPlanRisksByAgent', agentId, key, sig);
}

export function syncTargetStatsFromDiff(agentId: string): void {
  const working = state.diffsByAgent[agentId]?.working;
  if (!working) return;
  setState(
    'agents',
    (a) => a.id === agentId,
    produce((agent) => {
      for (const target of agent.targets) {
        const files = working.filter((f) => f.targetId === target.id);
        target.additions = files.reduce((s, f) => s + f.additions, 0);
        target.deletions = files.reduce((s, f) => s + f.deletions, 0);
        target.filesChanged = files.length;
      }
    }),
  );
}

export function clearStoreSlices(): void {
  const nextEpochs: Record<string, number> = {};
  for (const ag of state.agents) {
    nextEpochs[ag.id] = (state.terminalEpochByAgent[ag.id] ?? 0) + 1;
  }
  setActiveAgentId(null);
  setJumpTarget(null);
  setWorkspacePanes([]);
  setSplitDirection('horizontal');
  setDraggingAgentId(null);
  setState({
    agents: [],
    diffsByAgent: {},
    plansByAgent: {},
    planHistoryByAgent: {},
    settledDecisionsByAgent: {},
    planLocalEditedByAgent: {},
    prsByAgent: {},
    prsLoadingByAgent: {},
    prsErrorByAgent: {},
    issuesByAgent: {},
    testsByAgent: {},
    planPendingByAgent: {},
    lastDiffUpdateByAgent: {},
    draftComments: [],
    planNotes: [],
    acknowledgedPlanRisksByAgent: {},
    viewedFilesByAgent: {},
    terminalBannerByAgent: {},
    terminalBuffers: {},
    terminalEpochByAgent: nextEpochs,
    deploymentsByAgent: {},
    deploymentsLoadingByAgent: {},
    deploymentsErrorByAgent: {},
    reviewTabByAgent: {},
    diffModeByAgent: {},
    testsStageFilterByAgent: {},
  });
}

export function removeAgentLocalState(id: string): void {
  const idx = state.agents.findIndex((a) => a.id === id);
  if (idx === -1) return;

  setState('agents', (prev) =>
    prev
      .filter((a) => a.id !== id)
      .map((a) => (a.parentId === id ? { ...a, parentId: undefined } : a)),
  );
  setState('draftComments', (prev) => prev.filter((c) => c.agentId !== id));
  setState('planNotes', (prev) => prev.filter((n) => n.agentId !== id));
  setState('diffsByAgent', produce((m) => { delete m[id]; }));
  setState('plansByAgent', produce((m) => { delete m[id]; }));
  setState('planHistoryByAgent', produce((m) => { delete m[id]; }));
  setState('settledDecisionsByAgent', produce((m) => { delete m[id]; }));
  setState('planLocalEditedByAgent', produce((m) => { delete m[id]; }));
  setState('prsByAgent', produce((m) => { delete m[id]; }));
  setState('prsLoadingByAgent', produce((m) => { delete m[id]; }));
  setState('prsErrorByAgent', produce((m) => { delete m[id]; }));
  setState('issuesByAgent', produce((m) => { delete m[id]; }));
  setState('testsByAgent', produce((m) => { delete m[id]; }));
  setState('planPendingByAgent', produce((m) => { delete m[id]; }));
  setState('lastDiffUpdateByAgent', produce((m) => { delete m[id]; }));
  setState('acknowledgedPlanRisksByAgent', produce((m) => { delete m[id]; }));
  setState('viewedFilesByAgent', produce((m) => { delete m[id]; }));
  setState('terminalBannerByAgent', produce((m) => { delete m[id]; }));
  setState('terminalBuffers', produce((m) => { delete m[id]; }));
  setState('terminalEpochByAgent', produce((m) => { delete m[id]; }));
  setState('deploymentsByAgent', produce((m) => { delete m[id]; }));
  setState('deploymentsLoadingByAgent', produce((m) => { delete m[id]; }));
  setState('deploymentsErrorByAgent', produce((m) => { delete m[id]; }));
  setState('reviewTabByAgent', produce((m) => { delete m[id]; }));
  setState('diffModeByAgent', produce((m) => { delete m[id]; }));
  setState('testsStageFilterByAgent', produce((m) => { delete m[id]; }));

  const nextPanes = workspacePanes().filter((paneId) =>
    state.agents.some((a) => a.id === paneId && !a.archived),
  );

  if (activeAgentId() === id) {
    const remaining = state.agents.filter((a) => !a.archived);
    if (remaining.length === 0) {
      setActiveAgentId(null);
      setWorkspacePanes([]);
    } else {
      const nextIndex = Math.min(idx, remaining.length - 1);
      const promotedId =
        nextPanes[0] ?? remaining[Math.max(0, nextIndex)].id;
      setActiveAgentId(promotedId);
      setWorkspacePanes(nextPanes.length > 0 ? nextPanes : [promotedId]);
      const tab = state.reviewTabByAgent[promotedId] || _fallbackReviewTab();
      if (
        tab === 'deploy' &&
        !isMockMode() &&
        state.deploymentsByAgent[promotedId] === undefined
      ) {
        void reviewTabLoaders.loadDeployments?.(promotedId);
      } else if (tab === 'pr' && !isMockMode()) {
        void reviewTabLoaders.loadPRs?.(promotedId);
      }
    }
  } else {
    setWorkspacePanes(nextPanes);
  }
}
