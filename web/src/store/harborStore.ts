import { createMemo, createSignal } from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import { emitTerminalOutput } from './terminalStream';
export { subscribeTerminalOutput } from './terminalStream';
import {
  api,
  apiUrl,
  daemonBaseUrl,
  DAEMON_URL_STORAGE_KEY,
  IS_HOSTED_BUILD,
  isMockMode,
  normalizeDaemonUrl,
  probeDaemon,
  resetMockState,
  setDaemonBaseUrl,
  setMockMode,
} from '../lib/api';
import {
  computeContentHash,
  formatPlanFollowupPrompt,
  isFileInPlan,
  issuesToFeedbackItems,
} from '../lib/format';
import {
  resolveInitialTheme,
  THEME_STORAGE_KEY,
  THEMES,
  type ThemeId,
} from '../lib/themes';
import type {
  Agent,
  AgentPlan,
  AgentStatus,
  CreateAgentInput,
  DeployProvider,
  DeploymentRun,
  DiffFile,
  DiffMode,
  DiffViewStyle,
  DispatchDeploymentInput,
  DraftComment,
  FeedbackItem,
  FontScale,
  GlobalStats,
  JenkinsConfig,
  JenkinsDiscoverResult,
  JenkinsJobMapping,
  JenkinsJobSummary,
  JenkinsTestResult,
  PlanNote,
  PlanNoteKind,
  PlanStep,
  PullRequest,
  RepoDeployments,
  ReviewIssue,
  ReviewSize,
  SecretAccessNotice,
  SecretApprovalRequest,
  SecretEntry,
  SettledPlanDecision,
  TestCase,
  TestOwner,
  TestStage,
  TestStatus,
  UpsertSecretInput,
  WorkspaceTarget,
} from '../types';

export type ReviewTab = 'plan' | 'local' | 'issues' | 'tests' | 'pr' | 'deploy';
export type SplitDirection = 'horizontal' | 'vertical';
export type DropZone = 'left' | 'right' | 'top' | 'bottom' | 'center';

interface DiffJumpTarget {
  targetId: string;
  filePath: string;
  lineNumber?: number;
}

const MAX_TERMINAL_CHUNKS = 500;

interface TerminalBanner {
  tab: ReviewTab;
  text: string;
}

interface HarborState {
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
}

export type FileReviewState = 'unreviewed' | 'viewed' | 'outdated';

const [state, setState] = createStore<HarborState>({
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
});

// Scalar UI signals
const [activeAgentId, setActiveAgentId] = createSignal<string | null>(null);
const [reviewTab, _setReviewTab] = createSignal<ReviewTab>(
  IS_HOSTED_BUILD || isMockMode() ? 'plan' : 'local',
);
function setReviewTab(next: ReviewTab): void {
  _setReviewTab(next);
  const id = activeAgentId();
  if (id && state.terminalBannerByAgent[id]?.tab === next) {
    setState('terminalBannerByAgent', id, null);
  }
  if (
    next === 'deploy' &&
    id &&
    !isMockMode() &&
    state.deploymentsByAgent[id] === undefined
  ) {
    void loadAgentDeployments(id);
  }
  if (next === 'pr' && id && !isMockMode()) {
    void loadAgentPRs(id);
  }
}
const [diffMode, _setDiffMode] = createSignal<DiffMode>('working');
function setDiffMode(
  next: DiffMode | ((prev: DiffMode) => DiffMode),
): void {
  const resolved = typeof next === 'function' ? next(diffMode()) : next;
  _setDiffMode(resolved);
  const id = activeAgentId();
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
const [diffViewStyle, setDiffViewStyle] =
  createSignal<DiffViewStyle>('unified');
const [testsStageFilter, setTestsStageFilter] = createSignal<
  'all' | TestStage
>('all');
const [jumpTarget, setJumpTarget] = createSignal<DiffJumpTarget | null>(null);
const [sidebarOpen, setSidebarOpen] = createSignal(true);
const [sidebarCompact, setSidebarCompact] = createSignal(false);
const [reviewOpen, setReviewOpen] = createSignal(true);
const [reviewSize, setReviewSize] = createSignal<ReviewSize>('wide');
const [workspacePanes, setWorkspacePanes] = createSignal<string[]>([]);
const [splitDirection, setSplitDirection] =
  createSignal<SplitDirection>('horizontal');
const [draggingAgentId, setDraggingAgentId] = createSignal<string | null>(null);
const [sidebarWidth, setSidebarWidth] = createSignal(248);
const [reviewWidth, setReviewWidth] = createSignal(540);
const [newAgentModalOpen, setNewAgentModalOpen] = createSignal(false);
const [shortcutsModalOpen, setShortcutsModalOpen] = createSignal(false);
const [overviewOpen, setOverviewOpen] = createSignal(false);
const [secretsOpen, setSecretsOpen] = createSignal(false);
const [secrets, setSecrets] = createSignal<SecretEntry[]>([]);
const [secretsKeyBackend, setSecretsKeyBackend] = createSignal<string>('');
const [secretsLocked, setSecretsLocked] = createSignal(false);
const [secretsPassphraseProtected, setSecretsPassphraseProtected] =
  createSignal(false);
const [pendingSecretApprovals, setPendingSecretApprovals] = createSignal<
  SecretApprovalRequest[]
>([]);
const [secretAccessToasts, setSecretAccessToasts] = createSignal<
  SecretAccessNotice[]
>([]);
const secretAccessTimers = new Map<string, number>();

const SECRET_ACCESS_TOAST_STORAGE_KEY = 'harbor.secretAccessToasts';

function resolveInitialSecretAccessToastsEnabled(): boolean {
  try {
    const saved = window.localStorage.getItem(SECRET_ACCESS_TOAST_STORAGE_KEY);
    if (saved === '0' || saved === 'false') return false;
  } catch {
    // Storage unavailable
  }
  return true;
}

const [secretAccessToastsEnabled, setSecretAccessToastsEnabledSignal] =
  createSignal<boolean>(resolveInitialSecretAccessToastsEnabled());

export function setSecretAccessToastsEnabled(enabled: boolean): void {
  setSecretAccessToastsEnabledSignal(enabled);
  try {
    window.localStorage.setItem(
      SECRET_ACCESS_TOAST_STORAGE_KEY,
      enabled ? '1' : '0',
    );
  } catch {
    // Storage unavailable
  }
  if (!enabled) {
    for (const timer of secretAccessTimers.values()) {
      window.clearTimeout(timer);
    }
    secretAccessTimers.clear();
    setSecretAccessToasts([]);
  }
}

export function dismissSecretAccessToast(id: string): void {
  const timer = secretAccessTimers.get(id);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    secretAccessTimers.delete(id);
  }
  setSecretAccessToasts((prev) => prev.filter((t) => t.id !== id));
}

function pushSecretAccessToast(
  notice: Omit<SecretAccessNotice, 'id'>,
): void {
  if (!secretAccessToastsEnabled()) return;
  const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const entry: SecretAccessNotice = { id, ...notice };
  setSecretAccessToasts((prev) => {
    const next = [...prev, entry];
    if (next.length > 4) {
      for (const dropped of next.slice(0, next.length - 4)) {
        const timer = secretAccessTimers.get(dropped.id);
        if (timer !== undefined) {
          window.clearTimeout(timer);
          secretAccessTimers.delete(dropped.id);
        }
      }
      return next.slice(-4);
    }
    return next;
  });
  const timer = window.setTimeout(() => {
    secretAccessTimers.delete(id);
    setSecretAccessToasts((prev) => prev.filter((t) => t.id !== id));
  }, 7000);
  secretAccessTimers.set(id, timer);
}
const [secretsLoading, setSecretsLoading] = createSignal(false);
const [secretsError, setSecretsError] = createSignal<string | null>(null);
const [globalStats, setGlobalStats] = createSignal<GlobalStats | null>(null);
const [globalStatsLoading, setGlobalStatsLoading] = createSignal(false);
const [globalStatsError, setGlobalStatsError] = createSignal<string | null>(
  null,
);
const [jenkinsConfig, setJenkinsConfig] = createSignal<JenkinsConfig>({
  secretId: '',
  repoJobs: {},
});
const [jenkinsConfigLoading, setJenkinsConfigLoading] = createSignal(false);
const [jenkinsJobs, setJenkinsJobs] = createSignal<JenkinsJobSummary[]>([]);
const [jenkinsJobsLoading, setJenkinsJobsLoading] = createSignal(false);
const FONT_SCALE_STORAGE_KEY = 'harbor.fontScale';

function resolveInitialFontScale(): FontScale {
  try {
    const saved = window.localStorage.getItem(FONT_SCALE_STORAGE_KEY);
    if (saved === 'compact' || saved === 'default' || saved === 'large') {
      return saved;
    }
  } catch {
    // Storage unavailable
  }
  return 'default';
}

const [theme, setThemeSignal] = createSignal<ThemeId>(resolveInitialTheme());
const [fontScale, setFontScaleSignal] = createSignal<FontScale>(
  resolveInitialFontScale(),
);
const [statusAnnouncement, setStatusAnnouncement] = createSignal('');
const [localDaemonDetected, setLocalDaemonDetected] = createSignal(false);

export function cycleReviewSize(): void {
  const cur = reviewSize();
  const next: ReviewSize =
    cur === 'normal' ? 'wide' : cur === 'wide' ? 'full' : 'normal';
  setReviewSize(next);
}

function applyThemeToDom(next: ThemeId): void {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.theme = next;
  }
}

function applyFontScaleToDom(next: FontScale): void {
  if (typeof document !== 'undefined') {
    document.documentElement.dataset.fontScale = next;
  }
}

applyThemeToDom(theme());
applyFontScaleToDom(fontScale());

export function setTheme(next: ThemeId): void {
  setThemeSignal(next);
  applyThemeToDom(next);
  try {
    window.localStorage.setItem(THEME_STORAGE_KEY, next);
  } catch {
    // Storage unavailable
  }
}

export function setFontScale(next: FontScale): void {
  setFontScaleSignal(next);
  applyFontScaleToDom(next);
  try {
    window.localStorage.setItem(FONT_SCALE_STORAGE_KEY, next);
  } catch {
    // Storage unavailable
  }
}

export function getTerminalFontSize(scale: FontScale, compact = false): number {
  if (scale === 'compact') return compact ? 10.5 : 12;
  if (scale === 'large') return compact ? 12.5 : 14;
  return compact ? 11.5 : 13;
}

export function cycleTheme(): void {
  const idx = THEMES.findIndex((t) => t.id === theme());
  const next = THEMES[(idx + 1) % THEMES.length];
  setTheme(next.id);
  setStatusAnnouncement(`Theme switched to ${next.name}`);
}

function announce(message: string): void {
  setStatusAnnouncement('');
  queueMicrotask(() => setStatusAnnouncement(message));
}

// Derived state via createMemo
const activeAgent = createMemo<Agent | undefined>(() =>
  state.agents.find((a) => a.id === activeAgentId()),
);

const activeAgents = createMemo<Agent[]>(() =>
  state.agents.filter((a) => !a.archived),
);

const archivedAgents = createMemo<Agent[]>(() =>
  state.agents.filter((a) => Boolean(a.archived)),
);

const activeDiffs = createMemo<DiffFile[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.diffsByAgent[id]?.[diffMode()] ?? [];
});

const activePRs = createMemo<PullRequest[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.prsByAgent[id] ?? [];
});

const activeIssues = createMemo<ReviewIssue[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.issuesByAgent[id] ?? [];
});

const activePlan = createMemo<AgentPlan | null>(() => {
  const id = activeAgentId();
  if (!id) return null;
  return state.plansByAgent[id] ?? null;
});

const activePlanHistory = createMemo<AgentPlan[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.planHistoryByAgent[id] ?? [];
});

const activeSettledDecisions = createMemo<SettledPlanDecision[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.settledDecisionsByAgent[id] ?? [];
});

const activePlanNotes = createMemo<PlanNote[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.planNotes.filter((n) => n.agentId === id);
});

const isActivePlanPending = createMemo<boolean>(() =>
  Boolean(state.planPendingByAgent[activeAgentId() ?? '']),
);

const openIssueCount = createMemo<number>(
  () => activeIssues().filter((i) => i.status === 'open').length,
);

const activeTests = createMemo<TestCase[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.testsByAgent[id] ?? [];
});

const failedTestsCount = createMemo<number>(
  () => activeTests().filter((t) => t.status === 'failed').length,
);

const pendingPostDeployTestsCount = createMemo<number>(
  () =>
    activeTests().filter(
      (t) =>
        t.stage === 'post_deploy' &&
        (t.status === 'pending' || t.status === 'running' || t.status === 'failed'),
    ).length,
);

const activeDiffUpdatedLabel = createMemo<string | null>(
  () => state.lastDiffUpdateByAgent[activeAgentId() ?? ''] ?? null,
);

const activeDraftComments = createMemo<DraftComment[]>(() => {
  const id = activeAgentId();
  if (!id) return [];
  return state.draftComments.filter((c) => c.agentId === id);
});

const needsAttentionCount = createMemo<number>(
  () => state.agents.filter((a) => a.status === 'needs_attention').length,
);

const activeTerminalBanner = createMemo<TerminalBanner | null>(
  () => state.terminalBannerByAgent[activeAgentId() ?? ''] ?? null,
);

const activeDeployments = createMemo<RepoDeployments[]>(
  () => state.deploymentsByAgent[activeAgentId() ?? ''] ?? [],
);

const activeDeploymentsLoading = createMemo<boolean>(() =>
  Boolean(state.deploymentsLoadingByAgent[activeAgentId() ?? '']),
);

const activePRsLoading = createMemo<boolean>(() =>
  Boolean(state.prsLoadingByAgent[activeAgentId() ?? '']),
);

const activePRsError = createMemo<string | null>(
  () => state.prsErrorByAgent[activeAgentId() ?? ''] ?? null,
);

const activeDeploymentsError = createMemo<string | null>(
  () => state.deploymentsErrorByAgent[activeAgentId() ?? ''] ?? null,
);

const pendingDeploymentApprovalCount = createMemo<number>(() =>
  activeDeployments().reduce((sum, r) => sum + r.pendingApprovals.length, 0),
);

const hasActiveDeploymentRun = createMemo<boolean>(() =>
  activeDeployments().some((r) =>
    r.runs.some((run) => run.status === 'queued' || run.status === 'in_progress'),
  ),
);

const hasFailedLatestDeployment = createMemo<boolean>(() =>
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
): void {
  setState(
    'agents',
    (a) => a.id === agentId,
    produce((agent) => {
      agent.status = status;
      agent.updatedAt = 'just now';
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
    state.viewedFilesByAgent[agentId]?.[diffFileKey(file.targetId, file.path)];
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

function normalizeQuestionText(text: string): string {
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

export function isFileViewed(
  agentId: string,
  targetId: string,
  filePath: string,
): boolean {
  const key = diffFileKey(targetId, filePath);
  const saved = state.viewedFilesByAgent[agentId]?.[key];
  if (!saved) return false;
  const list = state.diffsByAgent[agentId]?.[diffMode()] ?? [];
  const file = list.find((f) => f.targetId === targetId && f.path === filePath);
  if (!file) return true;
  return saved === diffFileFingerprint(file);
}

export function markFileViewed(
  agentId: string,
  targetId: string,
  filePath: string,
): void {
  const key = diffFileKey(targetId, filePath);
  const list = state.diffsByAgent[agentId]?.[diffMode()] ?? [];
  const file = list.find((f) => f.targetId === targetId && f.path === filePath);
  const sig = file ? diffFileFingerprint(file) : 'viewed';
  if (!state.viewedFilesByAgent[agentId]) {
    setState('viewedFilesByAgent', agentId, { [key]: sig });
    return;
  }
  setState('viewedFilesByAgent', agentId, key, sig);
}

export function toggleFileViewed(
  agentId: string,
  targetId: string,
  filePath: string,
): void {
  const key = diffFileKey(targetId, filePath);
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

function syncTargetStatsFromDiff(agentId: string): void {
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

async function hydrateAgentReviewData(agentId: string): Promise<void> {
  const [
    workingDiffRes,
    branchDiffRes,
    prsRes,
    planRes,
    planHistoryRes,
    issuesRes,
    testsRes,
    deploymentsRes,
  ] = await Promise.allSettled([
    api.getDiff(agentId, 'working'),
    api.getDiff(agentId, 'branch'),
    api.getPRs(agentId),
    api.getPlan(agentId),
    api.getPlanHistory(agentId),
    api.getIssues(agentId),
    api.getTests(agentId),
    isMockMode() ? api.getDeployments(agentId) : Promise.resolve(undefined),
  ]);

  if (
    workingDiffRes.status === 'fulfilled' ||
    branchDiffRes.status === 'fulfilled'
  ) {
    const prev = state.diffsByAgent[agentId];
    setState('diffsByAgent', agentId, {
      working:
        workingDiffRes.status === 'fulfilled'
          ? workingDiffRes.value
          : (prev?.working ?? []),
      branch:
        branchDiffRes.status === 'fulfilled'
          ? branchDiffRes.value
          : (prev?.branch ?? []),
    });
  }
  if (prsRes.status === 'fulfilled') {
    setState('prsByAgent', agentId, prsRes.value);
    setState('prsErrorByAgent', agentId, null);
  } else {
    setState(
      'prsErrorByAgent',
      agentId,
      prsRes.reason instanceof Error
        ? prsRes.reason.message
        : 'Unable to load GitHub pull requests',
    );
  }
  if (planRes.status === 'fulfilled') {
    setState('plansByAgent', agentId, planRes.value);
  }
  if (planHistoryRes.status === 'fulfilled') {
    setState('planHistoryByAgent', agentId, planHistoryRes.value);
  }
  if (issuesRes.status === 'fulfilled') {
    setState('issuesByAgent', agentId, issuesRes.value);
  }
  if (testsRes.status === 'fulfilled') {
    setState('testsByAgent', agentId, testsRes.value);
  }
  if (deploymentsRes.status === 'fulfilled' && deploymentsRes.value !== undefined) {
    setState('deploymentsByAgent', agentId, deploymentsRes.value);
  }
}

function defaultBootScrollback(
  agent: Agent,
  scrollbackByAgent?: Record<string, string[]>,
): string[] {
  return (
    scrollbackByAgent?.[agent.id] ?? [
      `\x1b[90m╭─ harbor cwd: ${agent.cwd}\x1b[0m\r\n`,
      '\x1b[1;32mclaude>\x1b[0m ',
    ]
  );
}

const GLOBAL_SSE_KEY = '__harborEventSource';

let eventSource: EventSource | null = null;
let sseReconnectTimer: number | null = null;
let sseNeedsResync = false;

function globalSSEStore(): Record<string, EventSource | undefined> {
  return globalThis as unknown as Record<string, EventSource | undefined>;
}

export function disconnectEventStream(): void {
  if (sseReconnectTimer !== null) {
    clearTimeout(sseReconnectTimer);
    sseReconnectTimer = null;
  }
  const store = globalSSEStore();
  const existing = eventSource ?? store[GLOBAL_SSE_KEY];
  if (existing) {
    existing.close();
  }
  eventSource = null;
  delete store[GLOBAL_SSE_KEY];
}

async function resyncAfterReconnect(): Promise<void> {
  try {
    const agents = await api.listAgents();
    setState('agents', agents);
    const cur = activeAgentId();
    if (agents.length > 0 && (!cur || !agents.some((a) => a.id === cur))) {
      setActiveAgentId(agents[0].id);
    }
    await Promise.allSettled(agents.map((a) => hydrateAgentReviewData(a.id)));
  } catch {
    // Retry on next reconnect or user action
  }
}

function parseSSE<T>(e: Event): T | null {
  try {
    return JSON.parse((e as MessageEvent).data) as T;
  } catch {
    return null;
  }
}

function connectEventStream(): void {
  if (isMockMode() || typeof EventSource === 'undefined') {
    return;
  }
  if (eventSource && eventSource.readyState !== EventSource.CLOSED) {
    return;
  }

  disconnectEventStream();
  const es = new EventSource(apiUrl('/api/events'));
  eventSource = es;
  globalSSEStore()[GLOBAL_SSE_KEY] = es;

  es.onopen = () => {
    if (es !== eventSource) return;
    if (sseNeedsResync) {
      sseNeedsResync = false;
      void resyncAfterReconnect();
    }
  };

  es.onerror = () => {
    if (es !== eventSource) return;
    sseNeedsResync = true;
    if (es.readyState === EventSource.CLOSED) {
      disconnectEventStream();
      sseReconnectTimer = window.setTimeout(() => {
        sseReconnectTimer = null;
        connectEventStream();
      }, 2000);
    }
  };

  const upsertAgent = (incoming: Agent) => {
    const exists = state.agents.some((a) => a.id === incoming.id);
    if (exists) {
      setState(
        'agents',
        (a) => a.id === incoming.id,
        produce((target) => {
          target.name = incoming.name;
          target.cwd = incoming.cwd;
          target.command = incoming.command;
          target.model = incoming.model;
          target.archived = incoming.archived;
          target.contextPercent = incoming.contextPercent;
          target.contextTokens = incoming.contextTokens;
          target.targets = incoming.targets;
          target.claudeSessionId = incoming.claudeSessionId;
          target.status = incoming.status;
          target.statusDetail = incoming.statusDetail;
          target.updatedAt = incoming.updatedAt;
        }),
      );
      return;
    }

    setState('agents', (prev) => [incoming, ...prev]);
    if (isMockMode() && !state.terminalBuffers[incoming.id]) {
      void import('../lib/mockData').then((m) => {
        if (!state.terminalBuffers[incoming.id]) {
          setState(
            'terminalBuffers',
            incoming.id,
            defaultBootScrollback(incoming, m.INITIAL_TERMINAL_SCROLLBACK),
          );
        }
      });
    }
    if (!activeAgentId()) {
      setActiveAgentId(incoming.id);
    }
    void hydrateAgentReviewData(incoming.id).catch(() => {});
  };

  es.addEventListener('agent.created', (e) => {
    const ev = parseSSE<{ payload?: Agent }>(e);
    if (ev?.payload) upsertAgent(ev.payload);
  });

  es.addEventListener('agent.updated', (e) => {
    const ev = parseSSE<{ payload?: Agent }>(e);
    if (ev?.payload) upsertAgent(ev.payload);
  });

  es.addEventListener('agent.deleted', (e) => {
    const ev = parseSSE<{ agentId?: string }>(e);
    if (ev?.agentId) removeAgentLocalState(ev.agentId);
  });

  es.addEventListener('plan.updated', (e) => {
    const ev = parseSSE<{ agentId?: string; payload?: AgentPlan }>(e);
    if (!ev?.agentId || !ev.payload) return;
    const prev = state.plansByAgent[ev.agentId];
    if (prev && ev.payload.version > prev.version) {
      setState('planHistoryByAgent', ev.agentId, (hist = []) => {
        if (hist.some((h) => h.version === prev.version)) return hist;
        return [...hist, prev].slice(-10);
      });
      setState('planLocalEditedByAgent', ev.agentId, false);
    }
    setState('plansByAgent', ev.agentId, ev.payload);
    setState('planPendingByAgent', ev.agentId, false);
    if (
      ev.payload.status === 'draft' &&
      (!prev || ev.payload.version > prev.version)
    ) {
      if (ev.agentId === activeAgentId()) {
        setReviewTab('plan');
      }
      setState('terminalBannerByAgent', ev.agentId, {
        tab: 'plan',
        text: `Plan v${ev.payload.version} ready for review`,
      });
    } else if (
      ev.payload.status !== 'draft' &&
      state.terminalBannerByAgent[ev.agentId]?.tab === 'plan'
    ) {
      setState('terminalBannerByAgent', ev.agentId, null);
    }
    announce(`Plan v${ev.payload.version} updated`);
  });

  es.addEventListener('issues.updated', (e) => {
    const ev = parseSSE<{ agentId?: string; payload?: ReviewIssue[] }>(e);
    if (!ev?.agentId || !ev.payload) return;
    const prevList = state.issuesByAgent[ev.agentId] ?? [];
    const prevOpenIds = new Set(
      prevList.filter((i) => i.status === 'open').map((i) => i.id),
    );
    const hasNewOpen = ev.payload.some(
      (i) => i.status === 'open' && !prevOpenIds.has(i.id),
    );
    setState('issuesByAgent', ev.agentId, ev.payload);
    const openCount = ev.payload.filter((i) => i.status === 'open').length;
    if (hasNewOpen) {
      if (ev.agentId === activeAgentId()) {
        setReviewTab('issues');
      }
      setState('terminalBannerByAgent', ev.agentId, {
        tab: 'issues',
        text: `${openCount} finding${openCount === 1 ? '' : 's'} posted`,
      });
    } else if (
      openCount === 0 &&
      state.terminalBannerByAgent[ev.agentId]?.tab === 'issues'
    ) {
      setState('terminalBannerByAgent', ev.agentId, null);
    }
    announce(`Issues updated: ${openCount} open`);
  });

  es.addEventListener('tests.updated', (e) => {
    const ev = parseSSE<{ agentId?: string; payload?: TestCase[] }>(e);
    if (!ev?.agentId || !ev.payload) return;
    setState('testsByAgent', ev.agentId, ev.payload);
    const passed = ev.payload.filter((t) => t.status === 'passed').length;
    const failed = ev.payload.filter((t) => t.status === 'failed').length;
    announce(
      `Tests updated: ${passed}/${ev.payload.length} passed${failed > 0 ? `, ${failed} failed` : ''}`,
    );
  });

  es.addEventListener('prs.updated', (e) => {
    const ev = parseSSE<{ agentId?: string; payload?: PullRequest[] }>(e);
    if (!ev?.agentId || !ev.payload) return;
    setState('prsByAgent', ev.agentId, ev.payload);
    setState('prsErrorByAgent', ev.agentId, null);
    if (ev.payload.length > 0) {
      announce(
        `Linked ${ev.payload.length} pull request${ev.payload.length === 1 ? '' : 's'}`,
      );
    }
  });

  es.addEventListener('diff.updated', (e) => {
    const ev = parseSSE<{ agentId?: string }>(e);
    if (!ev?.agentId) return;
    const id = ev.agentId;
    const mode = diffMode();
    void api
      .getDiff(id, mode)
      .then((files) => {
        if (!hasAgent(id)) return;
        setState('diffsByAgent', id, mode, files);
        setState('lastDiffUpdateByAgent', id, 'Diff updated just now');
        if (mode === 'working') {
          syncTargetStatsFromDiff(id);
        }
      })
      .catch(() => {});
  });

  es.addEventListener('secrets.updated', () => {
    void fetchSecrets();
  });

  es.addEventListener('secret.accessed', (e) => {
    const ev = parseSSE<{
      payload?: {
        key?: string;
        env?: string;
        agentId?: string;
        agentName?: string;
        tool?: string;
        at?: string;
      };
    }>(e);
    const p = ev?.payload;
    if (!p?.key) return;
    pushSecretAccessToast({
      key: p.key,
      env: p.env,
      agentId: p.agentId,
      agentName: p.agentName,
      tool: p.tool,
      at: p.at || new Date().toISOString(),
    });
  });

  es.addEventListener('secret.approval.requested', (e) => {
    const ev = parseSSE<{ payload?: SecretApprovalRequest }>(e);
    const req = ev?.payload;
    if (!req?.id) return;
    setPendingSecretApprovals((prev) =>
      prev.some((p) => p.id === req.id) ? prev : [...prev, req],
    );
  });

  es.addEventListener('secret.approval.resolved', (e) => {
    const ev = parseSSE<{ payload?: { id?: string } }>(e);
    const id = ev?.payload?.id;
    if (!id) return;
    setPendingSecretApprovals((prev) => prev.filter((p) => p.id !== id));
  });
}

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    disconnectEventStream();
  });
}

export async function loadSingleFileDiff(
  agentId: string,
  targetId: string,
  filePath: string,
): Promise<void> {
  const mode = diffMode();
  const full = await api.getSingleFileDiff(agentId, targetId, filePath, mode);
  if (!hasAgent(agentId)) return;
  if (!state.diffsByAgent[agentId]) {
    setState('diffsByAgent', agentId, { working: [], branch: [] });
  }
  setState('diffsByAgent', agentId, mode, (prev) => {
    const current = prev ?? [];
    const idx = current.findIndex(
      (f) => f.targetId === targetId && f.path === filePath,
    );
    if (idx === -1) return [...current, full];
    return current.map((f, i) => (i === idx ? full : f));
  });
}

export async function loadInitialData(): Promise<void> {
  try {
    const agents = await api.listAgents();
    setState('agents', agents);

    if (isMockMode()) {
      const { INITIAL_TERMINAL_SCROLLBACK } = await import('../lib/mockData');
      for (const agent of agents) {
        setState(
          'terminalBuffers',
          agent.id,
          defaultBootScrollback(agent, INITIAL_TERMINAL_SCROLLBACK),
        );
      }
    }

    const firstActive = agents.find((a) => !a.archived) ?? agents[0];
    if (firstActive && !activeAgentId()) {
      setActiveAgentId(firstActive.id);
    }

    const currentMain = activeAgentId();
    if (currentMain && workspacePanes().length === 0) {
      setWorkspacePanes([currentMain]);
    }

    await Promise.allSettled([
      ...agents.map((a) => hydrateAgentReviewData(a.id)),
      fetchSecrets(),
      api
        .listSecretApprovals()
        .then((list) => setPendingSecretApprovals(list))
        .catch(() => {}),
    ]);
  } catch (err) {
    console.warn('Unable to reach Harbor API:', err);
  }
  connectEventStream();
}

function normalizedWorkspacePanes(): string[] {
  const cur = workspacePanes().filter((id) => hasAgent(id));
  if (cur.length > 0) return cur;
  const current = activeAgentId();
  return current && hasAgent(current) ? [current] : [];
}

export function openAgentInSplit(
  agentId: string,
  zone: DropZone = 'right',
): void {
  if (!hasAgent(agentId)) return;
  setOverviewOpen(false);
  setSecretsOpen(false);
  const cur = normalizedWorkspacePanes();

  if (zone === 'center') {
    if (cur.includes(agentId)) {
      selectAgent(agentId);
      return;
    }
    if (cur.length <= 1) {
      setWorkspacePanes([agentId]);
    } else {
      const target = activeAgentId();
      const idx = target ? cur.indexOf(target) : -1;
      const replaceIdx = idx !== -1 ? idx : 0;
      const next = [...cur];
      next[replaceIdx] = agentId;
      setWorkspacePanes(next);
    }
    selectAgent(agentId);
    return;
  }

  const nextDir: SplitDirection =
    zone === 'top' || zone === 'bottom' ? 'vertical' : 'horizontal';
  setSplitDirection(nextDir);

  const insertBefore = zone === 'left' || zone === 'top';
  if (cur.includes(agentId)) {
    if (cur.length >= 2) {
      const rest = cur.filter((id) => id !== agentId);
      setWorkspacePanes(insertBefore ? [agentId, ...rest] : [...rest, agentId]);
    }
    selectAgent(agentId);
    return;
  }

  let next = [...cur];
  if (next.length >= 4) {
    const active = activeAgentId();
    let dropIdx = -1;
    for (let i = next.length - 1; i >= 0; i--) {
      if (next[i] !== active) {
        dropIdx = i;
        break;
      }
    }
    if (dropIdx === -1) dropIdx = next.length - 1;
    next.splice(dropIdx, 1);
    announce('Max 4 split panes — replaced oldest pane');
  }

  next = insertBefore ? [agentId, ...next] : [...next, agentId];
  const wasSingle = cur.length <= 1;
  setWorkspacePanes(next);

  if (wasSingle && next.length > 1) {
    if (reviewSize() === 'full') {
      setReviewSize('normal');
    }
    if (reviewWidth() > 440) {
      setReviewWidth(440);
    }
  }

  selectAgent(agentId);
}

export function closeWorkspacePane(agentId: string): void {
  const cur = normalizedWorkspacePanes();
  const next = cur.filter((id) => id !== agentId);
  if (next.length === 0) {
    setWorkspacePanes(cur.includes(agentId) ? [agentId] : []);
    return;
  }
  setWorkspacePanes(next);
  if (activeAgentId() === agentId) {
    selectAgent(next[0]);
  }
}

export function collapseToSinglePane(keepAgentId?: string): void {
  const target =
    keepAgentId && hasAgent(keepAgentId) ? keepAgentId : activeAgentId();
  setWorkspacePanes(target && hasAgent(target) ? [target] : []);
  if (target && hasAgent(target) && activeAgentId() !== target) {
    selectAgent(target);
  }
}

export function toggleSplitNextAgent(): void {
  const cur = normalizedWorkspacePanes();
  if (cur.length > 1) {
    collapseToSinglePane();
    return;
  }
  const active = activeAgentId();
  const other = state.agents.find((a) => a.id !== active);
  if (other) {
    openAgentInSplit(other.id, 'right');
  }
}

export function selectAgent(id: string): void {
  setOverviewOpen(false);
  setSecretsOpen(false);
  const previousMain = activeAgentId();
  const cur = workspacePanes().filter((paneId) => hasAgent(paneId));
  if (!cur.includes(id)) {
    if (cur.length <= 1) {
      setWorkspacePanes([id]);
    } else {
      const replaceIdx = previousMain ? cur.indexOf(previousMain) : -1;
      const next = [...cur];
      next[replaceIdx !== -1 ? replaceIdx : 0] = id;
      setWorkspacePanes(next);
    }
  }

  if (previousMain === id) return;

  setActiveAgentId(id);
  if (
    reviewTab() === 'deploy' &&
    !isMockMode() &&
    state.deploymentsByAgent[id] === undefined
  ) {
    void loadAgentDeployments(id);
  }
  if (reviewTab() === 'pr' && !isMockMode()) {
    void loadAgentPRs(id);
  }
}

export async function spawnAgent(input: CreateAgentInput): Promise<Agent> {
  const created = await api.createAgent(input);
  if (!state.agents.some((a) => a.id === created.id)) {
    setState('agents', (prev) => [created, ...prev]);
  }

  if (isMockMode()) {
    const bootLines = [
      `\x1b[90m╭─ harbor cwd: ${created.cwd}\x1b[0m\r\n`,
      ...created.targets
        .slice(1)
        .map(
          (t) =>
            `\x1b[90m│  --add-dir ${t.path} (${t.kind}${t.branch ? ` · ${t.branch}` : ''})\x1b[0m\r\n`,
        ),
      '\x1b[1;36mclaude\x1b[0m \x1b[90mv1.0 · Ready\x1b[0m\r\n\r\n',
    ];
    if (input.initialPrompt?.trim()) {
      bootLines.push(
        `\x1b[34m❯\x1b[0m ${input.initialPrompt.trim()}\r\n`,
        '\x1b[32m✻ Planning changes across attached targets...\x1b[0m\r\n\r\n',
      );
      setTimeout(() => {
        if (!hasAgent(created.id)) return;
        setAgentStatus(created.id, 'idle', 'Awaiting next instruction');
        appendTerminalOutput(
          created.id,
          '\x1b[90mReady. Inspect diffs in the right pane anytime.\x1b[0m\r\n\r\n\x1b[1;32mclaude>\x1b[0m ',
        );
      }, 1800);
    }
    bootLines.push('\x1b[1;32mclaude>\x1b[0m ');
    setState('terminalBuffers', created.id, bootLines);
  }
  if (!state.diffsByAgent[created.id]) {
    setState('diffsByAgent', created.id, { working: [], branch: [] });
  }
  if (state.plansByAgent[created.id] === undefined) {
    setState('plansByAgent', created.id, null);
  }
  if (!state.prsByAgent[created.id]) {
    setState('prsByAgent', created.id, []);
  }
  if (!state.issuesByAgent[created.id]) {
    setState('issuesByAgent', created.id, []);
  }
  if (!state.testsByAgent[created.id]) {
    setState('testsByAgent', created.id, []);
  }

  selectAgent(created.id);
  return created;
}

export async function renameAgent(id: string, name: string): Promise<void> {
  const trimmed = name.trim();
  const existing = state.agents.find((a) => a.id === id);
  if (!existing || !trimmed || existing.name === trimmed) return;

  const updated = await api.renameAgent(id, trimmed);
  setState(
    'agents',
    (a) => a.id === id,
    produce((agent) => {
      agent.name = updated.name;
      agent.updatedAt = updated.updatedAt;
    }),
  );
}

export async function archiveAgent(id: string): Promise<void> {
  const updated = await api.archiveAgent(id);
  setState(
    'agents',
    (a) => a.id === id,
    produce((agent) => {
      agent.archived = true;
      agent.status = updated.status;
      agent.statusDetail = updated.statusDetail;
      agent.updatedAt = updated.updatedAt;
    }),
  );

  const nextPanes = workspacePanes().filter(
    (paneId) => paneId !== id && state.agents.some((a) => a.id === paneId && !a.archived),
  );
  if (activeAgentId() === id) {
    const remaining = state.agents.filter((a) => !a.archived);
    if (remaining.length === 0) {
      setActiveAgentId(null);
      setWorkspacePanes([]);
    } else {
      const promotedId = nextPanes[0] ?? remaining[0].id;
      setActiveAgentId(promotedId);
      setWorkspacePanes(nextPanes.length > 0 ? nextPanes : [promotedId]);
    }
  } else {
    setWorkspacePanes(nextPanes);
  }
  announce(`Archived session "${updated.name}"`);
}

export async function restoreAgent(id: string): Promise<void> {
  const updated = await api.restoreAgent(id);
  setState(
    'agents',
    (a) => a.id === id,
    produce((agent) => {
      agent.archived = false;
      agent.status = updated.status;
      agent.statusDetail = updated.statusDetail;
      agent.updatedAt = updated.updatedAt;
    }),
  );
  selectAgent(id);
  announce(`Restored session "${updated.name}"`);
}

export async function deleteAgentPermanently(id: string): Promise<void> {
  await api.deleteAgent(id);
  removeAgentLocalState(id);
  announce('Permanently deleted session');
}

export async function removeAgentTarget(
  agentId: string,
  targetId: string,
): Promise<void> {
  const targetName = state.agents
    .find((a) => a.id === agentId)
    ?.targets.find((t) => t.id === targetId)?.name;

  await api.removeTarget(agentId, targetId);

  setState(
    'agents',
    (a) => a.id === agentId,
    produce((agent) => {
      agent.targets = agent.targets.filter((t) => t.id !== targetId);
      agent.updatedAt = 'just now';
    }),
  );

  void Promise.allSettled([
    api.getDiff(agentId, 'working').then((files) => {
      if (!hasAgent(agentId)) return;
      setState('diffsByAgent', agentId, 'working', files);
      setState('lastDiffUpdateByAgent', agentId, 'Diff updated just now');
      syncTargetStatsFromDiff(agentId);
    }),
    api.getDiff(agentId, 'branch').then((files) => {
      if (!hasAgent(agentId)) return;
      setState('diffsByAgent', agentId, 'branch', files);
    }),
    loadAgentPRs(agentId, { refresh: true }),
    loadAgentDeployments(agentId, { refresh: true }),
  ]);

  announce(`Detached ${targetName ?? 'target'} from session`);
}

function removeAgentLocalState(id: string): void {
  const idx = state.agents.findIndex((a) => a.id === id);
  if (idx === -1) return;

  setState('agents', (prev) => prev.filter((a) => a.id !== id));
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

  const nextPanes = workspacePanes().filter((paneId) => paneId !== id && hasAgent(paneId));

  if (activeAgentId() === id) {
    const remaining = state.agents;
    if (remaining.length === 0) {
      setActiveAgentId(null);
      setWorkspacePanes([]);
    } else {
      const nextIndex = Math.min(idx, remaining.length - 1);
      const promotedId =
        nextPanes[0] ?? remaining[Math.max(0, nextIndex)].id;
      setActiveAgentId(promotedId);
      setWorkspacePanes(nextPanes.length > 0 ? nextPanes : [promotedId]);
    }
  } else {
    setWorkspacePanes(nextPanes);
  }
}

export function dismissIssue(agentId: string, issueId: string): void {
  setState(
    'issuesByAgent',
    agentId,
    (issue) => issue.id === issueId,
    produce((issue) => {
      issue.status = 'dismissed';
    }),
  );
  void api.updateIssueStatus(agentId, issueId, 'dismissed').catch(() => {});
}

export function reopenIssue(agentId: string, issueId: string): void {
  setState(
    'issuesByAgent',
    agentId,
    (issue) => issue.id === issueId,
    produce((issue) => {
      issue.status = 'open';
      issue.resolution = undefined;
    }),
  );
  void api
    .updateIssueStatus(agentId, issueId, 'open')
    .then(() => announce('Issue reopened'))
    .catch(() => {});
}

export async function postIssueToGitHub(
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
): Promise<{ commentId: number; commentUrl: string }> {
  const res = await api.postIssueGitHubComment(agentId, issueId, payload);
  setState(
    'issuesByAgent',
    agentId,
    (issue) => issue.id === issueId,
    () => res.issue,
  );
  announce('Posted issue comment to GitHub PR');
  return { commentId: res.commentId, commentUrl: res.commentUrl };
}

export async function postIssuesReviewToGitHub(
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
}> {
  const res = await api.postIssuesGitHubReview(agentId, payload);
  setState('issuesByAgent', agentId, res.issues);
  announce(
    `Submitted ${res.count} issue comment${res.count === 1 ? '' : 's'} to GitHub PR`,
  );
  return {
    reviewId: res.reviewId,
    reviewUrl: res.reviewUrl,
    state: res.state,
    count: res.count,
  };
}

export function queueIssueAsComment(
  issue: ReviewIssue,
  instruction?: string,
): void {
  const alreadyQueued = state.draftComments.some(
    (c) =>
      c.agentId === issue.agentId &&
      c.targetId === issue.targetId &&
      c.filePath === issue.filePath &&
      c.lineNumber === issue.lineNumber &&
      c.body.includes(issue.title),
  );
  if (alreadyQueued) return;

  const baseBody = issue.suggestion
    ? `[${issue.severity.toUpperCase()} · ${issue.category}] ${issue.title}\n${issue.detail}\nSuggested fix: ${issue.suggestion}`
    : `[${issue.severity.toUpperCase()} · ${issue.category}] ${issue.title}\n${issue.detail}`;
  const extra = instruction?.trim();
  const body = extra ? `${baseBody}\nUser instruction: ${extra}` : baseBody;

  addDraftComment({
    agentId: issue.agentId,
    targetId: issue.targetId,
    targetName: issue.targetName,
    filePath: issue.filePath,
    lineNumber: issue.lineNumber,
    side: 'new',
    codeSnippet: issue.suggestion,
    body,
  });
}

export async function fixIssuesNow(
  agentId: string,
  issueIds: string[],
  promptOverride?: string,
): Promise<void> {
  const issues = (state.issuesByAgent[agentId] ?? []).filter(
    (i) => issueIds.includes(i.id) && i.status === 'open',
  );
  if (issues.length === 0) return;

  const items = issuesToFeedbackItems(issues);
  await dispatchFeedbackToAgent(agentId, items, issues, promptOverride);
}

export function jumpToDiffLocation(
  targetId: string,
  filePath: string,
  lineNumber?: number,
): void {
  setReviewTab('local');
  setJumpTarget({ targetId, filePath, lineNumber });
}

export function addDraftComment(params: {
  agentId: string;
  targetId: string;
  targetName: string;
  filePath: string;
  lineNumber?: number;
  side?: 'new' | 'old';
  codeSnippet?: string;
  body: string;
}): void {
  const comment: DraftComment = {
    id: `draft-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    agentId: params.agentId,
    targetId: params.targetId,
    targetName: params.targetName,
    filePath: params.filePath,
    lineNumber: params.lineNumber,
    side: params.side,
    codeSnippet: params.codeSnippet,
    body: params.body.trim(),
    createdAt: 'just now',
  };
  setState('draftComments', (prev) => [...prev, comment]);
}

export function removeDraftComment(id: string): void {
  setState('draftComments', (prev) => prev.filter((c) => c.id !== id));
}

export function clearActiveDraftComments(): void {
  const id = activeAgentId();
  if (!id) return;
  setState('draftComments', (prev) => prev.filter((c) => c.agentId !== id));
}

function commentToFeedbackItem(c: DraftComment): FeedbackItem {
  return {
    source: 'local_diff',
    targetId: c.targetId,
    targetName: c.targetName,
    filePath: c.filePath,
    lineNumber: c.lineNumber,
    codeSnippet: c.codeSnippet,
    body: c.body,
  };
}

async function applyAllFixesToAgentDiffs(
  agentId: string,
  items: FeedbackItem[],
  explicitIssues?: ReviewIssue[],
): Promise<void> {
  const agentDiffs = state.diffsByAgent[agentId];
  if (!agentDiffs) return;

  const { applyFeedbackToDiff, applyMockFixToDiff } = await import(
    '../lib/mockData'
  );
  if (!hasAgent(agentId)) return;

  const issuesToFix = new Set<string>(
    (explicitIssues ?? []).map((i) => i.id),
  );
  const agentIssues = state.issuesByAgent[agentId] ?? [];

  // Also match open issues whose line/title matches queued comments
  for (const item of items) {
    for (const iss of agentIssues) {
      if (
        iss.status === 'open' &&
        iss.targetId === item.targetId &&
        iss.filePath === item.filePath &&
        (item.lineNumber === iss.lineNumber || item.body.includes(iss.title))
      ) {
        issuesToFix.add(iss.id);
      }
    }
  }

  let nextWorking = agentDiffs.working ?? [];
  let nextBranch = agentDiffs.branch ?? [];

  for (const iss of agentIssues) {
    if (issuesToFix.has(iss.id)) {
      nextWorking = applyMockFixToDiff(nextWorking, iss);
      nextBranch = applyMockFixToDiff(nextBranch, iss);
    }
  }

  if (issuesToFix.size === 0) {
    for (const item of items) {
      nextWorking = applyFeedbackToDiff(nextWorking, item);
      nextBranch = applyFeedbackToDiff(nextBranch, item);
    }
  }

  setState('diffsByAgent', agentId, {
    working: nextWorking,
    branch: nextBranch,
  });

  if (issuesToFix.size > 0) {
    setState(
      'issuesByAgent',
      agentId,
      (iss) => issuesToFix.has(iss.id),
      produce((iss) => {
        iss.status = 'fixed';
      }),
    );
    for (const issueId of issuesToFix) {
      void api.updateIssueStatus(agentId, issueId, 'fixed').catch(() => {});
    }
  }

  syncTargetStatsFromDiff(agentId);
  setState('lastDiffUpdateByAgent', agentId, 'Diff updated just now');
}

async function dispatchFeedbackToAgent(
  agentId: string,
  items: FeedbackItem[],
  explicitIssues?: ReviewIssue[],
  promptOverride?: string,
): Promise<void> {
  if (items.length === 0) return;

  const { formattedPrompt, injected } = await api.sendFeedback(
    agentId,
    items,
    promptOverride,
  );
  if (!hasAgent(agentId)) return;

  setAgentStatus(
    agentId,
    'working',
    `Addressing ${items.length} review point${items.length > 1 ? 's' : ''}`,
  );

  if (!isMockMode() && injected) {
    announce(`Sent ${items.length} review point${items.length > 1 ? 's' : ''} to Claude`);
    return;
  }

  const terminalFormatted = formattedPrompt.replace(/\n/g, '\r\n');

  appendTerminalOutput(
    agentId,
    `\r\n\x1b[34m❯ [harbor review]\x1b[0m\r\n${terminalFormatted}\r\n\r\n\x1b[32m✻ Applying changes across ${items.length} point${items.length > 1 ? 's' : ''}...\x1b[0m\r\n`,
  );

  setTimeout(() => {
    void (async () => {
      if (!hasAgent(agentId)) return;
      await applyAllFixesToAgentDiffs(agentId, items, explicitIssues);
      if (!hasAgent(agentId)) return;
      appendTerminalOutput(
        agentId,
        `\x1b[32m✓ Applied ${items.length} update${items.length > 1 ? 's' : ''}. Diff refreshed in Review sidepane.\x1b[0m\r\n\r\n\x1b[1;32mclaude>\x1b[0m `,
      );
      setAgentStatus(agentId, 'idle', 'Changes updated · ready to review');
      announce(`Applied ${items.length} review update${items.length > 1 ? 's' : ''} and refreshed diff`);
    })();
  }, 1100);
}

export async function sendDraftCommentsToAgent(): Promise<void> {
  const id = activeAgentId();
  if (!id) return;

  const comments = activeDraftComments();
  if (comments.length === 0) return;

  const items = comments.map(commentToFeedbackItem);
  clearActiveDraftComments();
  await dispatchFeedbackToAgent(id, items);
}

export async function sendImmediateFeedback(
  agentId: string,
  item: FeedbackItem,
): Promise<void> {
  await dispatchFeedbackToAgent(agentId, [item]);
}

export async function sendPRThreadsToAgent(threadIds: string[]): Promise<void> {
  const id = activeAgentId();
  const prs = activePRs();
  if (!id || prs.length === 0 || threadIds.length === 0) return;

  const items: FeedbackItem[] = [];
  for (const pr of prs) {
    for (const thread of pr.threads) {
      if (threadIds.includes(thread.id)) {
        items.push({
          source: 'pr_review',
          targetId: pr.targetId,
          targetName: pr.targetName,
          filePath: thread.filePath,
          lineNumber: thread.lineNumber > 0 ? thread.lineNumber : undefined,
          codeSnippet: thread.codeSnippet,
          body: thread.body,
          author: thread.author,
        });
      }
    }
  }

  if (items.length === 0) return;
  await dispatchFeedbackToAgent(id, items);
}

export function addPlanNote(input: {
  agentId: string;
  stepId?: string;
  stepTitle?: string;
  questionIndex?: number;
  riskIndex?: number;
  targetLabel?: string;
  kind: PlanNoteKind;
  body: string;
}): void {
  const body = input.body.trim();
  if (!body) return;

  const note: PlanNote = {
    id: `pnote-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    agentId: input.agentId,
    stepId: input.stepId,
    stepTitle: input.stepTitle,
    questionIndex: input.questionIndex,
    riskIndex: input.riskIndex,
    targetLabel: input.targetLabel,
    kind: input.kind,
    body,
    createdAt: 'just now',
  };
  setState('planNotes', (prev) => [...prev, note]);
}

export function removePlanNote(id: string): void {
  setState('planNotes', (prev) => prev.filter((n) => n.id !== id));
}

export function setQuestionDecisionNote(
  questionIndex: number,
  questionText: string,
  answer: string,
): void {
  const id = activeAgentId();
  const body = answer.trim();
  if (!id || !body) return;

  const existing = state.planNotes.find(
    (n) => n.agentId === id && n.questionIndex === questionIndex,
  );
  if (existing && existing.body.trim() === body) {
    setState('planNotes', (prev) => prev.filter((n) => n.id !== existing.id));
    return;
  }

  const nextNote: PlanNote = {
    id:
      existing?.id ??
      `pnote-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    agentId: id,
    questionIndex,
    targetLabel: questionText,
    kind: 'question',
    body,
    createdAt: 'just now',
  };
  setState('planNotes', (prev) => [
    ...prev.filter(
      (n) => !(n.agentId === id && n.questionIndex === questionIndex),
    ),
    nextNote,
  ]);
}

function parseStepFilesInput(
  raw: string,
  targets: WorkspaceTarget[],
): PlanStep['files'] | undefined {
  const tokens = raw
    .split(',')
    .map((t) => t.trim())
    .filter(Boolean);
  if (tokens.length === 0) return undefined;

  const defaultTarget = targets.find((t) => t.kind !== 'folder')?.name ?? targets[0]?.name ?? 'workspace';
  const targetNames = new Set(targets.map((t) => t.name.toLowerCase()));

  return tokens.map((token) => {
    let targetName = defaultTarget;
    let rest = token;
    const colonIdx = token.indexOf(':');
    if (colonIdx > 1) {
      const maybeTarget = token.slice(0, colonIdx).trim();
      if (targetNames.has(maybeTarget.toLowerCase())) {
        targetName =
          targets.find((t) => t.name.toLowerCase() === maybeTarget.toLowerCase())
            ?.name ?? maybeTarget;
        rest = token.slice(colonIdx + 1).trim();
      }
    }
    let lineNumber: number | undefined;
    const lineMatch = rest.match(/^(.*):(\d+)$/);
    if (lineMatch && lineMatch[1].trim()) {
      rest = lineMatch[1].trim();
      lineNumber = Number(lineMatch[2]);
    }
    return {
      targetName,
      filePath: rest,
      ...(lineNumber !== undefined ? { lineNumber } : {}),
    };
  });
}

export async function addActivePlanStep(
  title: string,
  detail: string,
  filesRaw = '',
): Promise<void> {
  const id = activeAgentId();
  const plan = activePlan();
  const nextTitle = title.trim();
  if (
    !id ||
    !plan ||
    plan.status !== 'draft' ||
    state.planPendingByAgent[id] ||
    !nextTitle
  ) {
    return;
  }

  let nextNum = plan.steps.length + 1;
  const existingIds = new Set(plan.steps.map((s) => s.id));
  while (existingIds.has(`step-${nextNum}`)) {
    nextNum++;
  }
  const files = parseStepFilesInput(filesRaw, activeAgent()?.targets ?? []);
  const newStep: PlanStep = {
    id: `step-${nextNum}`,
    title: nextTitle,
    detail: detail.trim() || nextTitle,
    ...(files ? { files } : {}),
    status: 'pending',
  };

  const nextPlan: AgentPlan = {
    ...plan,
    steps: [...plan.steps, newStep],
    updatedAt: 'just now',
  };

  setState('plansByAgent', id, nextPlan);
  setState('planLocalEditedByAgent', id, true);

  try {
    const saved = await api.submitPlan(id, nextPlan);
    setState('plansByAgent', id, saved);
    announce(`Added step "${nextTitle}"`);
  } catch {
    setState('plansByAgent', id, plan);
    announce('Failed to add step');
  }
}

export async function moveActivePlanStep(
  stepId: string,
  direction: 'up' | 'down',
): Promise<void> {
  const id = activeAgentId();
  const plan = activePlan();
  if (!id || !plan || plan.status !== 'draft' || state.planPendingByAgent[id]) {
    return;
  }
  const index = plan.steps.findIndex((s) => s.id === stepId);
  const swapIndex = direction === 'up' ? index - 1 : index + 1;
  if (index === -1 || swapIndex < 0 || swapIndex >= plan.steps.length) {
    return;
  }

  const nextSteps = [...plan.steps];
  const [item] = nextSteps.splice(index, 1);
  nextSteps.splice(swapIndex, 0, item);

  const nextPlan: AgentPlan = {
    ...plan,
    steps: nextSteps,
    updatedAt: 'just now',
  };

  setState('plansByAgent', id, nextPlan);
  setState('planLocalEditedByAgent', id, true);

  try {
    const saved = await api.submitPlan(id, nextPlan);
    setState('plansByAgent', id, saved);
    announce(`Moved "${item.title}" ${direction}`);
  } catch {
    setState('plansByAgent', id, plan);
    announce('Failed to reorder step');
  }
}

export async function togglePlanVerificationItem(
  verifyId: string,
): Promise<void> {
  const id = activeAgentId();
  const plan = activePlan();
  if (!id || !plan || !plan.verification || state.planPendingByAgent[id]) {
    return;
  }
  const target = plan.verification.find((v) => v.id === verifyId);
  if (!target) return;

  const nextStatus = target.status === 'passed' ? 'pending' : 'passed';
  const nextPlan: AgentPlan = {
    ...plan,
    verification: plan.verification.map((v) =>
      v.id === verifyId ? { ...v, status: nextStatus } : v,
    ),
    updatedAt: 'just now',
  };

  setState('plansByAgent', id, nextPlan);
  try {
    const saved = await api.submitPlan(id, nextPlan);
    setState('plansByAgent', id, saved);
  } catch {
    setState('plansByAgent', id, plan);
    announce('Failed to update verification check');
  }
}

export async function reviseRemainingPlan(instruction: string): Promise<void> {
  const id = activeAgentId();
  const plan = activePlan();
  const trimmed = instruction.trim();
  if (!id || !plan || !trimmed || !hasAgent(id) || state.planPendingByAgent[id]) {
    return;
  }

  const doneTitles = plan.steps
    .filter((s) => s.status === 'done')
    .map((s) => s.title);
  const remainingLines = plan.steps
    .filter((s) => s.status === 'pending' || s.status === 'in_progress')
    .map((s) => `- ${s.title} (${s.id})`);

  const lines = [
    `Pause current execution of Plan v${plan.version} ("${plan.title}") and revise the remaining work:`,
    `Revision request: ${trimmed}`,
  ];
  if (doneTitles.length > 0) {
    lines.push(
      `Already completed steps (preserve as "done"): ${doneTitles.join(', ')}`,
    );
  }
  if (remainingLines.length > 0) {
    lines.push('Remaining steps to revise:', ...remainingLines);
  }
  lines.push(
    `Publish the updated plan as v${plan.version + 1} (status "draft") via mcp__harbor__harbor_submit_plan and wait for approval before continuing.`,
  );

  const prompt = lines.join('\n');
  setState('planPendingByAgent', id, true);
  setAgentStatus(id, 'working', `Revising Plan v${plan.version}`);

  if (!isMockMode()) {
    try {
      const res = await api.sendPlanFeedback(id, prompt);
      if (!res.injected) {
        setState('planPendingByAgent', id, false);
        announce('Unable to deliver revision request to terminal');
      } else {
        announce(`Requested revision for Plan v${plan.version}`);
      }
    } catch {
      setState('planPendingByAgent', id, false);
      announce('Failed to send plan revision request');
    }
    return;
  }

  const note: PlanNote = {
    id: `pnote-${Date.now()}`,
    agentId: id,
    kind: 'suggestion',
    body: trimmed,
    createdAt: 'just now',
  };
  appendTerminalOutput(
    id,
    `\r\n\x1b[34m❯ [harbor plan revision]\x1b[0m\r\n${prompt.replace(/\n/g, '\r\n')}\r\n\r\n\x1b[32m✻ Revising remaining steps via harbor_submit_plan...\x1b[0m\r\n`,
  );

  setTimeout(() => {
    void import('../lib/mockData').then(({ reviseMockPlan }) => {
      if (!hasAgent(id)) return;
      const current = state.plansByAgent[id] ?? plan;
      const revised = {
        ...reviseMockPlan(current, [note]),
        status: 'draft' as const,
      };
      if (revised.version > current.version) {
        setState('planHistoryByAgent', id, (hist = []) => {
          if (hist.some((h) => h.version === current.version)) return hist;
          return [...hist, current].slice(-10);
        });
      }
      setState('plansByAgent', id, revised);
      setState('planPendingByAgent', id, false);
      void api.submitPlan(id, revised).catch(() => {});
      appendTerminalOutput(
        id,
        `\x1b[32m✓ Published revised Plan v${revised.version} in Review → Plan.\x1b[0m\r\n\r\n\x1b[1;32mclaude>\x1b[0m `,
      );
      setAgentStatus(
        id,
        'needs_attention',
        `Plan v${revised.version} ready for review`,
      );
      announce(`Plan updated to v${revised.version}`);
    });
  }, 850);
}

export function clearActivePlanNotes(): void {
  const id = activeAgentId();
  if (!id) return;
  setState('planNotes', (prev) => prev.filter((n) => n.agentId !== id));
}

export async function toggleActivePlanStepSkipped(
  stepId: string,
): Promise<void> {
  const id = activeAgentId();
  const plan = activePlan();
  if (!id || !plan || plan.status !== 'draft' || state.planPendingByAgent[id]) {
    return;
  }
  const target = plan.steps.find((s) => s.id === stepId);
  if (!target) return;

  const prevStatus = target.status;
  const nextStatus: PlanStep['status'] =
    prevStatus === 'skipped' ? 'pending' : 'skipped';

  setState('plansByAgent', id, {
    ...plan,
    steps: plan.steps.map((s) =>
      s.id === stepId ? { ...s, status: nextStatus } : s,
    ),
    updatedAt: 'just now',
  });

  try {
    const saved = await api.updatePlanStep(id, stepId, nextStatus);
    setState('plansByAgent', id, saved);
    announce(
      nextStatus === 'skipped'
        ? `Marked step "${target.title}" skipped`
        : `Restored step "${target.title}"`,
    );
  } catch {
    setState('plansByAgent', id, plan);
    announce('Failed to update step status');
  }
}

export async function editActivePlanStep(
  stepId: string,
  title: string,
  detail: string,
): Promise<void> {
  const id = activeAgentId();
  const plan = activePlan();
  const nextTitle = title.trim();
  if (
    !id ||
    !plan ||
    plan.status !== 'draft' ||
    state.planPendingByAgent[id] ||
    !nextTitle
  ) {
    return;
  }

  const nextPlan: AgentPlan = {
    ...plan,
    steps: plan.steps.map((s) =>
      s.id === stepId ? { ...s, title: nextTitle, detail: detail.trim() } : s,
    ),
    updatedAt: 'just now',
  };

  setState('plansByAgent', id, nextPlan);
  setState('planLocalEditedByAgent', id, true);

  try {
    const saved = await api.submitPlan(id, nextPlan);
    setState('plansByAgent', id, saved);
    announce(`Updated step "${nextTitle}"`);
  } catch {
    setState('plansByAgent', id, plan);
    announce('Failed to save step edit');
  }
}

export async function restorePlanVersion(
  versionPlan: AgentPlan,
): Promise<void> {
  const id = activeAgentId();
  const current = activePlan();
  if (!id || !current || !hasAgent(id) || state.planPendingByAgent[id]) {
    return;
  }

  const nextDraft: AgentPlan = {
    ...versionPlan,
    id: current.id,
    agentId: id,
    version: 0,
    status: 'draft',
    steps: versionPlan.steps.map((s) => ({
      ...s,
      status: s.status === 'skipped' ? 'skipped' : 'pending',
    })),
    updatedAt: 'just now',
  };

  try {
    const saved = await api.submitPlan(id, nextDraft);
    setState('planHistoryByAgent', id, (hist = []) => {
      if (hist.some((h) => h.version === current.version)) return hist;
      return [...hist, current].slice(-10);
    });
    setState('plansByAgent', id, saved);
    setState('planLocalEditedByAgent', id, false);
    announce(`Restored v${versionPlan.version} as draft v${saved.version}`);
  } catch {
    announce(`Failed to restore Plan v${versionPlan.version}`);
  }
}

export async function sendPlanNotesToAgent(extraNote?: {
  kind: PlanNoteKind;
  body: string;
}): Promise<void> {
  const id = activeAgentId();
  const plan = activePlan();
  if (!id || !plan || !hasAgent(id) || state.planPendingByAgent[id]) return;

  const notes: PlanNote[] = [...activePlanNotes()];
  const extraBody = extraNote?.body.trim() ?? '';
  if (extraNote && extraBody) {
    notes.push({
      id: `pnote-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      agentId: id,
      kind: extraNote.kind,
      body: extraBody,
      createdAt: 'just now',
    });
  }
  if (notes.length === 0) return;

  // Record answered questions as settled decisions before clearing queued notes
  const answered = notes.filter(
    (n) => n.questionIndex !== undefined && Boolean(n.targetLabel),
  );
  if (answered.length > 0) {
    setState('settledDecisionsByAgent', id, (existing = []) => {
      const next = [...existing];
      for (const note of answered) {
        const questionText = note.targetLabel!;
        const norm = normalizeQuestionText(questionText);
        const entry: SettledPlanDecision = {
          id: `dec-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          question: questionText,
          answer: note.body,
          version: plan.version,
        };
        const prevIdx = next.findIndex(
          (d) => normalizeQuestionText(d.question) === norm,
        );
        if (prevIdx !== -1) {
          next[prevIdx] = entry;
        } else {
          next.push(entry);
        }
      }
      return next;
    });
  }

  const prompt = formatPlanFollowupPrompt(plan, notes);
  const terminalFormatted = prompt.replace(/\n/g, '\r\n');

  clearActivePlanNotes();
  setState('planPendingByAgent', id, true);
  setAgentStatus(
    id,
    'working',
    `Revising plan from ${notes.length} note${notes.length > 1 ? 's' : ''}`,
  );

  if (!isMockMode()) {
    try {
      const res = await api.sendPlanFeedback(id, prompt);
      if (!res.injected) {
        setState('planPendingByAgent', id, false);
        announce('Unable to deliver plan notes to terminal');
      } else {
        announce(`Sent ${notes.length} plan note(s) to Claude`);
      }
    } catch {
      setState('planPendingByAgent', id, false);
      announce('Failed to send plan notes');
    }
    return;
  }

  appendTerminalOutput(
    id,
    `\r\n\x1b[34m❯ [harbor plan review]\x1b[0m\r\n${terminalFormatted}\r\n\r\n\x1b[32m✻ Updating plan via harbor_submit_plan...\x1b[0m\r\n`,
  );

  setTimeout(() => {
    void import('../lib/mockData').then(({ reviseMockPlan }) => {
      if (!hasAgent(id)) return;
      const current = state.plansByAgent[id] ?? plan;
      const revised = reviseMockPlan(current, notes);
      if (revised.version > current.version) {
        setState('planHistoryByAgent', id, (hist = []) => {
          if (hist.some((h) => h.version === current.version)) return hist;
          return [...hist, current].slice(-10);
        });
      }
      setState('plansByAgent', id, revised);
      setState('planPendingByAgent', id, false);
      void api.submitPlan(id, revised).catch(() => {});
      appendTerminalOutput(
        id,
        `\x1b[32m✓ Updated Plan v${revised.version} in Review → Plan.\x1b[0m\r\n\r\n\x1b[1;32mclaude>\x1b[0m `,
      );
      setAgentStatus(
        id,
        'needs_attention',
        `Plan v${revised.version} ready for review`,
      );
      announce(`Plan updated to v${revised.version}`);
    });
  }, 850);
}

export function approveActivePlan(): void {
  const id = activeAgentId();
  const plan = activePlan();
  if (!id || !plan || !hasAgent(id) || state.planPendingByAgent[id]) return;

  const syncSteps = Boolean(state.planLocalEditedByAgent[id]);
  const executingPlan: AgentPlan = {
    ...plan,
    status: 'executing',
    updatedAt: 'just now',
  };
  setState('plansByAgent', id, executingPlan);
  setState('planLocalEditedByAgent', id, false);
  void api.submitPlan(id, executingPlan, { syncSteps }).catch(() => {});
  setAgentStatus(id, 'working', `Executing Plan v${plan.version}`);
  if (isMockMode()) {
    appendTerminalOutput(
      id,
      `\r\n\x1b[34m❯ [harbor plan approved]\x1b[0m Executing Plan v${plan.version}: ${plan.title}\r\n\x1b[32m✻ Running approved steps (reporting progress via harbor_update_plan_step)...\x1b[0m\r\n\r\n\x1b[1;32mclaude>\x1b[0m `,
    );
  }
  announce(`Approved and started Plan v${plan.version}`);
}

export async function restartAgentSession(
  agentId: string,
  opts?: { fresh?: boolean; handoff?: boolean },
): Promise<void> {
  const agent = state.agents.find((a) => a.id === agentId);
  if (!agent) return;

  if (isMockMode()) {
    const updated = await api.restartAgent(agentId, opts);
    setState(
      'agents',
      (a) => a.id === agentId,
      produce((target) => {
        target.claudeSessionId = updated.claudeSessionId;
        target.contextPercent = 0;
        target.contextTokens = 0;
        target.status = updated.status;
        target.statusDetail = updated.statusDetail;
      }),
    );
    appendTerminalOutput(
      agentId,
      `\r\n\x1b[90m─── ${opts?.handoff ? 'Continued fresh (handoff)' : opts?.fresh ? 'Started fresh' : 'Restarted'} session in ${agent.cwd} ───\x1b[0m\r\n\x1b[1;32mclaude>\x1b[0m `,
    );
    return;
  }

  try {
    const updated = await api.restartAgent(agentId, opts);
    setState(
      'agents',
      (a) => a.id === agentId,
      produce((target) => {
        target.claudeSessionId = updated.claudeSessionId;
        target.contextPercent = updated.contextPercent ?? 0;
        target.contextTokens = updated.contextTokens ?? 0;
        target.status = updated.status;
        target.statusDetail = updated.statusDetail;
      }),
    );
    setState('terminalEpochByAgent', agentId, (n) => (n ?? 0) + 1);
  } catch (err) {
    console.warn('Restart session failed:', err);
  }
}

export async function discardDiffFile(
  agentId: string,
  targetId: string,
  filePath: string,
): Promise<void> {
  await api.discardDiffFile(agentId, targetId, filePath);
  const files = await api.getDiff(agentId, 'working');
  if (!hasAgent(agentId)) return;
  setState('diffsByAgent', agentId, 'working', files);
  setState('lastDiffUpdateByAgent', agentId, 'Diff updated just now');
  syncTargetStatsFromDiff(agentId);
  announce(`Discarded changes in ${filePath}`);
}

function clearStoreSlices(): void {
  const nextEpochs: Record<string, number> = {};
  for (const ag of state.agents) {
    nextEpochs[ag.id] = (state.terminalEpochByAgent[ag.id] ?? 0) + 1;
  }
  setActiveAgentId(null);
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
  });
}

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

export async function loadAgentDeployments(
  agentId: string,
  opts?: { refresh?: boolean },
): Promise<void> {
  if (!agentId || !hasAgent(agentId)) return;

  setState('deploymentsLoadingByAgent', agentId, true);
  setState('deploymentsErrorByAgent', agentId, null);
  try {
    const list = await api.getDeployments(agentId, opts);
    if (!hasAgent(agentId)) return;
    setState('deploymentsByAgent', agentId, list);
  } catch (err) {
    if (!hasAgent(agentId)) return;
    setState(
      'deploymentsErrorByAgent',
      agentId,
      err instanceof Error ? err.message : 'Unable to load GitHub deployments',
    );
  } finally {
    if (hasAgent(agentId)) {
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
    const res = await api.sendDeploymentFailureToAgent(id, {
      repo,
      runId: run.id,
      prompt: body,
      provider: run.provider,
      workflowPath: run.workflowPath,
      buildNumber: run.buildNumber,
    });
    if (res.injected) {
      announce(`Sent failed deploy #${displayNum} logs to Claude`);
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

export async function loadJenkinsConfig(): Promise<JenkinsConfig> {
  setJenkinsConfigLoading(true);
  try {
    const cfg = await api.getJenkinsConfig();
    const normalized: JenkinsConfig = {
      secretId: cfg.secretId ?? '',
      secretKey: cfg.secretKey,
      proxySecretId: cfg.proxySecretId ?? '',
      proxySecretKey: cfg.proxySecretKey,
      serverUrl: cfg.serverUrl,
      repoJobs: cfg.repoJobs ?? {},
    };
    setJenkinsConfig(normalized);
    return normalized;
  } catch {
    const fallback: JenkinsConfig = { secretId: '', repoJobs: {} };
    setJenkinsConfig(fallback);
    return fallback;
  } finally {
    setJenkinsConfigLoading(false);
  }
}

export async function saveJenkinsConfig(input: {
  secretId: string;
  proxySecretId?: string;
  repoJobs: Record<string, JenkinsJobMapping[]>;
}): Promise<JenkinsConfig> {
  const saved = await api.saveJenkinsConfig(input);
  const normalized: JenkinsConfig = {
    secretId: saved.secretId ?? '',
    secretKey: saved.secretKey,
    proxySecretId: saved.proxySecretId ?? '',
    proxySecretKey: saved.proxySecretKey,
    serverUrl: saved.serverUrl,
    repoJobs: saved.repoJobs ?? {},
  };
  setJenkinsConfig(normalized);
  const id = activeAgentId();
  if (id && hasAgent(id)) {
    void loadAgentDeployments(id, { refresh: true });
  }
  announce('Saved Jenkins configuration');
  return normalized;
}

export function testJenkinsConnection(
  secretId: string,
  proxySecretId?: string,
): Promise<JenkinsTestResult> {
  return api.testJenkinsConnection(secretId, proxySecretId);
}

export async function loadJenkinsJobs(
  secretId?: string,
  proxySecretId?: string,
): Promise<JenkinsJobSummary[]> {
  setJenkinsJobsLoading(true);
  try {
    const list = await api.listJenkinsJobs(secretId, proxySecretId);
    setJenkinsJobs(list ?? []);
    return list ?? [];
  } finally {
    setJenkinsJobsLoading(false);
  }
}

export function discoverJenkinsMappings(
  secretId: string,
  repos: string[],
  proxySecretId?: string,
): Promise<JenkinsDiscoverResult> {
  return api.discoverJenkinsMappings(secretId, repos, proxySecretId);
}

export async function checkLocalDaemon(customUrl?: string): Promise<boolean> {
  const target = customUrl ?? daemonBaseUrl();
  const ok = await probeDaemon(target);
  setLocalDaemonDetected(ok);
  return ok;
}

export async function connectToLocalDaemon(
  customUrl?: string,
): Promise<boolean> {
  const targetUrl = normalizeDaemonUrl(customUrl ?? daemonBaseUrl());
  if (!targetUrl) {
    setLocalDaemonDetected(false);
    return false;
  }
  const ok = await probeDaemon(targetUrl);
  setLocalDaemonDetected(ok);
  if (!ok) {
    return false;
  }

  disconnectEventStream();
  clearStoreSlices();
  setDaemonBaseUrl(targetUrl);
  setMockMode(false);
  try {
    window.localStorage.setItem(DAEMON_URL_STORAGE_KEY, targetUrl);
  } catch {
    // Storage unavailable
  }
  await loadInitialData();
  announce(`Connected to Harbor daemon at ${targetUrl}`);
  return true;
}

export async function switchToPreviewMode(): Promise<void> {
  disconnectEventStream();
  resetMockState();
  clearStoreSlices();
  setMockMode(true);
  setReviewTab('plan');
  await loadInitialData();
  announce('Switched to Harbor preview mode');
}

export async function resetPreviewState(): Promise<void> {
  if (!isMockMode()) return;
  resetMockState();
  clearStoreSlices();
  setReviewTab('plan');
  setWorkspacePanes([]);
  setSplitDirection('horizontal');
  setDraggingAgentId(null);
  setNewAgentModalOpen(false);
  await loadInitialData();
  announce('Workspace reset');
}

export async function setTestStatus(
  testId: string,
  status: TestStatus,
  evidence?: string,
): Promise<void> {
  const id = activeAgentId();
  if (!id) return;
  const prev = structuredClone(state.testsByAgent[id] ?? []);
  setState(
    'testsByAgent',
    id,
    produce((list) => {
      const target = list.find((t) => t.id === testId);
      if (!target) return;
      target.status = status;
      target.updatedAt = 'just now';
      if (evidence !== undefined) {
        target.evidence = evidence;
      }
    }),
  );
  try {
    const saved = await api.updateTest(id, testId, { status, evidence });
    if (hasAgent(id)) {
      setState('testsByAgent', id, saved);
    }
  } catch (err) {
    setState('testsByAgent', id, prev);
    announce(
      err instanceof Error ? err.message : 'Unable to update test status',
    );
  }
}

export function toggleManualTest(testId: string): void {
  const id = activeAgentId();
  if (!id) return;
  const current = (state.testsByAgent[id] ?? []).find((t) => t.id === testId);
  if (!current) return;
  void setTestStatus(testId, current.status === 'passed' ? 'pending' : 'passed');
}

export async function addTestCase(input: {
  title: string;
  owner: TestOwner;
  stage: TestStage;
  expected?: string;
  command?: string;
}): Promise<void> {
  const id = activeAgentId();
  const title = input.title.trim();
  if (!id || !title) return;
  const saved = await api.upsertTests(id, {
    tests: [
      {
        title,
        owner: input.owner,
        stage: input.stage,
        status: 'pending',
        expected: input.expected?.trim() || undefined,
        command: input.command?.trim() || undefined,
        source: 'manual',
      },
    ],
  });
  if (hasAgent(id)) {
    setState('testsByAgent', id, saved);
  }
}

export async function removeTestCase(testId: string): Promise<void> {
  const id = activeAgentId();
  if (!id) return;
  const prev = structuredClone(state.testsByAgent[id] ?? []);
  setState('testsByAgent', id, (cur = []) =>
    cur.filter((t) => t.id !== testId),
  );
  try {
    const saved = await api.deleteTest(id, testId);
    if (hasAgent(id)) {
      setState('testsByAgent', id, saved);
    }
  } catch (err) {
    setState('testsByAgent', id, prev);
    announce(err instanceof Error ? err.message : 'Unable to delete test case');
  }
}

export async function runAgentTests(testIds?: string[]): Promise<void> {
  const id = activeAgentId();
  if (!id) return;
  const list = state.testsByAgent[id] ?? [];
  const targets = testIds
    ? list.filter((t) => testIds.includes(t.id))
    : list.filter(
        (t) =>
          t.owner === 'agent' &&
          (t.status === 'pending' || t.status === 'failed'),
      );
  if (targets.length === 0) return;

  await Promise.all(targets.map((tc) => setTestStatus(tc.id, 'running')));

  if (isMockMode()) {
    window.setTimeout(() => {
      for (const tc of targets) {
        const current = state.testsByAgent[id]?.find((t) => t.id === tc.id);
        if (!current || current.status !== 'running') continue;
        void setTestStatus(
          tc.id,
          'passed',
          current.command
            ? `ok (${current.command}) — mock check verified`
            : 'Verified cleanly in mock preview',
        );
      }
    }, 650);
    return;
  }

  const lines = [
    `Run and verify the following ${targets.length} test case(s) for this Harbor session, then update each via mcp__harbor__harbor_update_test (status: "passed" or "failed" with concise evidence):`,
    '',
    ...targets.map((tc, i) => {
      const cmd = tc.command ? ` [cmd: \`${tc.command}\`]` : '';
      const exp = tc.expected ? ` — Expected: ${tc.expected}` : '';
      return `${i + 1}. [${tc.id}] ${tc.title}${cmd}${exp}`;
    }),
  ];
  await api.sendFeedback(id, [], lines.join('\n'));
  announce(`Sent ${targets.length} test(s) to agent`);
}

export async function generateTestsWithAgent(): Promise<void> {
  const id = activeAgentId();
  if (!id) return;
  if (isMockMode()) {
    await addTestCase({
      title: 'Generated: verify auth refresh fallback handles 401 cleanly',
      owner: 'agent',
      stage: 'local',
      command: 'go test -run TestAuthFallback ./internal/auth',
      expected: 'Expired token triggers single refresh without concurrent retry storm.',
    });
    announce('Generated sample test case');
    return;
  }

  const prompt = [
    'Review the current diff, open/resolved issues, and active plan for this session, check mcp__harbor__harbor_list_secrets for available dev/staging credentials and URLs, and publish a concise test checklist via mcp__harbor__harbor_upsert_tests:',
    '- Put runnable CLI/unit/integration/curl checks AND Playwright/Chrome browser/login flows runnable with available Harbor Secrets (or localhost) under owner="agent" with command or concrete steps + expected.',
    '- Put checks requiring subjective human visual judgment, external 2FA/email inboxes, or missing credentials under owner="user" with concrete steps + expected.',
    '- Tag pre-PR checks stage="local" and checks requiring staging/dev deployment stage="post_deploy".',
    '- Run any safe local agent checks you can now (prefer mcp__harbor__harbor_run_with_secrets for shell/curl, or mcp__harbor__harbor_get_secret for Playwright) and report results via mcp__harbor__harbor_update_test.',
  ].join('\n');
  await api.sendFeedback(id, [], prompt);
  announce('Requested test generation from agent');
}

export async function sendFailedTestToAgent(
  tc: TestCase,
  note: string,
): Promise<void> {
  const id = activeAgentId();
  if (!id) return;
  const cleanNote = note.trim();
  await setTestStatus(
    tc.id,
    'failed',
    cleanNote || tc.evidence || 'Marked failed during QA',
  );
  if (isMockMode()) {
    announce(`Marked "${tc.title}" failed`);
    return;
  }

  const lines = [
    `Test case failed: ${tc.title} [${tc.id}]`,
    cleanNote ? `Observed failure: ${cleanNote}` : '',
    tc.command ? `Command: \`${tc.command}\`` : '',
    tc.expected ? `Expected: ${tc.expected}` : '',
    tc.steps && tc.steps.length > 0
      ? `Steps:\n${tc.steps.map((s, idx) => `${idx + 1}. ${s}`).join('\n')}`
      : '',
    'Investigate, fix the underlying issue, re-verify, and update the test via mcp__harbor__harbor_update_test.',
  ].filter(Boolean);
  await api.sendFeedback(id, [], lines.join('\n\n'));
  announce('Sent failed test to agent');
}

export async function delegateTestToAgent(
  tc: TestCase,
  providedInput?: string,
): Promise<void> {
  const id = activeAgentId();
  if (!id) return;
  const extra = providedInput?.trim() ?? '';
  await setTestStatus(tc.id, 'running');

  if (isMockMode()) {
    window.setTimeout(() => {
      const current = state.testsByAgent[id]?.find((t) => t.id === tc.id);
      if (!current || current.status !== 'running') return;
      void setTestStatus(
        tc.id,
        'passed',
        extra
          ? 'Verified by Claude using provided input (mock preview)'
          : 'Verified cleanly by Claude (mock preview)',
      );
    }, 650);
    return;
  }

  const lines = [
    `Run/verify this Harbor QA test case [${tc.id}] (${tc.stage}): ${tc.title}`,
    tc.steps && tc.steps.length > 0
      ? `Steps:\n${tc.steps.map((s, idx) => `${idx + 1}. ${s}`).join('\n')}`
      : '',
    tc.expected ? `Expected: ${tc.expected}` : '',
    tc.command ? `Command: \`${tc.command}\`` : '',
    extra ? `Provided input / context:\n${extra}` : '',
    'Check mcp__harbor__harbor_list_secrets for any dev/staging logins, tokens, or URLs needed (prefer harbor_run_with_secrets for CLI/curl, or harbor_get_secret for Playwright/Chrome), and update the test result via mcp__harbor__harbor_update_test (status: "passed" or "failed" with concise evidence).',
  ].filter(Boolean);
  await api.sendFeedback(id, [], lines.join('\n\n'));
  announce('Sent test case to Claude');
}

export function openPostDeployTests(): void {
  setOverviewOpen(false);
  setSecretsOpen(false);
  setTestsStageFilter('post_deploy');
  setReviewTab('tests');
}

export async function fetchGlobalStats(refresh = false): Promise<void> {
  setGlobalStatsLoading(true);
  setGlobalStatsError(null);
  try {
    const res = await api.getGlobalStats({ refresh });
    setGlobalStats(res);
  } catch (err) {
    setGlobalStatsError(
      err instanceof Error ? err.message : 'Unable to load global stats',
    );
  } finally {
    setGlobalStatsLoading(false);
  }
}

export function openOverview(): void {
  setSecretsOpen(false);
  setOverviewOpen(true);
  void fetchGlobalStats(false);
}

export function closeOverview(): void {
  setOverviewOpen(false);
}

export function refreshOverview(): void {
  void fetchGlobalStats(true);
}

export async function fetchSecrets(): Promise<void> {
  setSecretsLoading(true);
  setSecretsError(null);
  try {
    const res = await api.listSecrets();
    setSecrets(res.secrets ?? []);
    if (res.keyBackend) {
      setSecretsKeyBackend(res.keyBackend);
    }
    setSecretsLocked(Boolean(res.locked));
    setSecretsPassphraseProtected(Boolean(res.passphraseProtected));
  } catch (err) {
    setSecretsError(
      err instanceof Error ? err.message : 'Unable to load secrets',
    );
  } finally {
    setSecretsLoading(false);
  }
}

export async function unlockSecretsVault(passphrase: string): Promise<void> {
  await api.unlockSecrets(passphrase);
  await fetchSecrets();
  announce('Secrets vault unlocked');
}

export async function lockSecretsVault(): Promise<void> {
  await api.lockSecrets();
  await fetchSecrets();
  announce('Secrets vault locked');
}

export async function setSecretsVaultPassphrase(
  newPassphrase: string,
  currentPassphrase?: string,
): Promise<void> {
  await api.setSecretsPassphrase(newPassphrase, currentPassphrase);
  await fetchSecrets();
  announce('Updated vault passphrase');
}

export async function removeSecretsVaultPassphrase(
  currentPassphrase: string,
): Promise<void> {
  await api.removeSecretsPassphrase(currentPassphrase);
  await fetchSecrets();
  announce('Removed vault passphrase');
}

export function openSecrets(): void {
  setOverviewOpen(false);
  setSecretsOpen(true);
  void fetchSecrets();
}

export function closeSecrets(): void {
  setSecretsOpen(false);
}

export async function addSecret(input: UpsertSecretInput): Promise<void> {
  const created = await api.createSecret(input);
  setSecrets((prev) => [created, ...prev.filter((s) => s.id !== created.id)]);
  announce(`Added secret ${created.key}`);
}

export async function updateSecret(
  id: string,
  input: UpsertSecretInput,
): Promise<void> {
  const updated = await api.updateSecret(id, input);
  setSecrets((prev) => prev.map((s) => (s.id === id ? updated : s)));
  announce(`Updated secret ${updated.key}`);
}

export async function deleteSecret(id: string): Promise<void> {
  const target = secrets().find((s) => s.id === id);
  await api.deleteSecret(id);
  setSecrets((prev) => prev.filter((s) => s.id !== id));
  if (target) announce(`Deleted secret ${target.key}`);
}

export async function toggleSecretMcp(id: string): Promise<void> {
  const target = secrets().find((s) => s.id === id);
  if (!target) return;
  const updated = await api.updateSecret(id, { allowMcp: !target.allowMcp });
  setSecrets((prev) => prev.map((s) => (s.id === id ? updated : s)));
}

export async function toggleSecretApproval(id: string): Promise<void> {
  const target = secrets().find((s) => s.id === id);
  if (!target) return;
  const updated = await api.updateSecret(id, {
    requireApproval: !target.requireApproval,
  });
  setSecrets((prev) => prev.map((s) => (s.id === id ? updated : s)));
}

export async function toggleSecretProxy(id: string): Promise<void> {
  const target = secrets().find((s) => s.id === id);
  if (!target) return;
  const updated = await api.updateSecret(id, {
    proxyOnly: !target.proxyOnly,
  });
  setSecrets((prev) => prev.map((s) => (s.id === id ? updated : s)));
}

export async function resolveSecretApproval(
  id: string,
  decision: 'allow_once' | 'allow_session' | 'deny',
): Promise<void> {
  try {
    await api.resolveSecretApproval(id, decision);
  } finally {
    setPendingSecretApprovals((prev) => prev.filter((p) => p.id !== id));
  }
}

export async function revealSecretValue(id: string): Promise<string> {
  return api.revealSecret(id);
}

export async function sendTerminalPrompt(
  agentId: string,
  rawPrompt: string,
  opts?: { submit?: boolean },
): Promise<boolean> {
  const cleanPrompt = rawPrompt.replace(/[\r\n]+$/, '');
  if (!agentId || !cleanPrompt.trim()) return false;
  const submit = opts?.submit !== false;

  if (!isMockMode()) {
    const res = await api.sendPrompt(agentId, cleanPrompt, opts);
    if (res.injected) {
      if (submit) {
        setAgentStatus(agentId, 'working', 'Processing prompt');
        announce('Sent prompt to terminal');
      } else {
        announce('Staged prompt in terminal');
      }
      return true;
    }
    return false;
  }

  if (!submit) {
    appendTerminalOutput(
      agentId,
      `\r\n\x1b[90m[staged in prompt]\x1b[0m ${cleanPrompt.replace(/\n/g, '\r\n')}`,
    );
    announce('Staged prompt in terminal');
    return true;
  }

  setAgentStatus(agentId, 'working', 'Processing prompt');
  appendTerminalOutput(
    agentId,
    `\r\n\x1b[34m❯ [harbor composer]\x1b[0m\r\n${cleanPrompt.replace(/\n/g, '\r\n')}\r\n\x1b[32m✻ [mock claude] Working on multiline prompt...\x1b[0m\r\n`,
  );
  window.setTimeout(() => {
    if (!hasAgent(agentId)) return;
    appendTerminalOutput(
      agentId,
      '\x1b[90m(Simulated PTY — connect a local Harbor daemon for live Claude Code)\x1b[0m\r\n\r\n\x1b[1;32mclaude>\x1b[0m ',
    );
    setAgentStatus(agentId, 'idle', 'Awaiting next instruction');
  }, 800);
  announce('Sent prompt to terminal');
  return true;
}

export {
  state,
  activeAgentId,
  overviewOpen,
  setOverviewOpen,
  secretsOpen,
  setSecretsOpen,
  secrets,
  secretsKeyBackend,
  secretsLocked,
  secretsPassphraseProtected,
  pendingSecretApprovals,
  secretAccessToasts,
  secretAccessToastsEnabled,
  secretsLoading,
  secretsError,
  globalStats,
  globalStatsLoading,
  globalStatsError,
  jenkinsConfig,
  jenkinsConfigLoading,
  jenkinsJobs,
  jenkinsJobsLoading,
  reviewTab,
  setReviewTab,
  diffMode,
  setDiffMode,
  diffViewStyle,
  setDiffViewStyle,
  testsStageFilter,
  setTestsStageFilter,
  jumpTarget,
  setJumpTarget,
  sidebarOpen,
  setSidebarOpen,
  sidebarCompact,
  setSidebarCompact,
  reviewOpen,
  setReviewOpen,
  reviewSize,
  setReviewSize,
  workspacePanes,
  splitDirection,
  setSplitDirection,
  draggingAgentId,
  setDraggingAgentId,
  sidebarWidth,
  setSidebarWidth,
  reviewWidth,
  setReviewWidth,
  newAgentModalOpen,
  setNewAgentModalOpen,
  shortcutsModalOpen,
  setShortcutsModalOpen,
  theme,
  fontScale,
  statusAnnouncement,
  localDaemonDetected,
  activeAgent,
  activeAgents,
  archivedAgents,
  activeTerminalBanner,
  activeDiffs,
  activePlan,
  activePlanHistory,
  activeSettledDecisions,
  activePlanNotes,
  isActivePlanPending,
  activePRs,
  activePRsLoading,
  activePRsError,
  activeIssues,
  openIssueCount,
  activeTests,
  failedTestsCount,
  pendingPostDeployTestsCount,
  activeDiffUpdatedLabel,
  activeDraftComments,
  needsAttentionCount,
  activeDeployments,
  activeDeploymentsLoading,
  activeDeploymentsError,
  pendingDeploymentApprovalCount,
  hasActiveDeploymentRun,
  hasFailedLatestDeployment,
};
