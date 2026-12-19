import { produce } from 'solid-js/store';
export { subscribeTerminalOutput } from './terminalStream';
export {
  announce,
  cycleTheme,
  fontScale,
  getTerminalFontSize,
  setFontScale,
  setTheme,
  statusAnnouncement,
  theme,
} from './uiPrefs';
export {
  addPendingSecretApproval,
  addSecret,
  closeSecrets,
  deleteSecret,
  dismissSecretAccessToast,
  fetchSecretAudit,
  fetchSecrets,
  lockSecretsVault,
  pendingSecretApprovals,
  pushSecretAccessToast,
  removePendingSecretApproval,
  removeSecretsVaultPassphrase,
  resolveSecretApproval,
  revealSecretValue,
  secretAccessToasts,
  secretAccessToastsEnabled,
  secretAudit,
  secretAuditLoading,
  secrets,
  secretsError,
  secretsKeyBackend,
  secretsLoading,
  secretsLocked,
  secretsOpen,
  secretsPassphraseProtected,
  setPendingSecretApprovals,
  setSecretAccessToastsEnabled,
  setSecretsOpen,
  setSecretsVaultPassphrase,
  toggleSecretApproval,
  toggleSecretMcp,
  toggleSecretProxy,
  unlockSecretsVault,
  updateSecret,
} from './secretsStore';
export {
  discoverJenkinsMappings,
  jenkinsConfig,
  jenkinsConfigLoading,
  jenkinsJobs,
  jenkinsJobsLoading,
  loadJenkinsConfig,
  loadJenkinsJobs,
  saveJenkinsConfig,
  setJenkinsSavedHandler,
  testJenkinsConnection,
} from './jenkinsStore';
export type {
  DropZone,
  FileReviewState,
  ImagePreviewItem,
  ImagePreviewState,
  ReviewTab,
  SplitDirection,
} from './coreState';
export {
  acknowledgeAllPlanRisks,
  appendTerminalOutput,
  closeImagePreview,
  countOffPlanFiles,
  cycleReviewSize,
  diffFileKey,
  dismissTerminalBanner,
  getAgentPaneNumber,
  getAgentPlacement,
  getAgentPlan,
  getAgentReviewSummary,
  getAgentStats,
  getFileReviewState,
  getPrimaryDisplayTargets,
  getTerminalEpoch,
  getTerminalScrollback,
  hasAgent,
  isFileViewed,
  isPlanRiskAcknowledged,
  isProtectedBranch,
  markFileViewed,
  openImagePreview,
  openNewAgentModal,
  recordTerminalHistoryOnly,
  setAgentStatus,
  setImagePreviewIndex,
  toggleFileViewed,
  togglePlanRiskAcknowledged,
} from './coreState';
export {
  cancelAgentDeploymentRun,
  dispatchAgentDeployment,
  loadAgentDeployments,
  loadAgentPRs,
  rerunAgentDeploymentRun,
  reviewAgentDeploymentApproval,
  sendDeploymentFailureToAgent,
} from './deployActions';
export {
  addTestCase,
  delegateTestToAgent,
  generateTestsWithAgent,
  openPostDeployTests,
  removeTestCase,
  runAgentTests,
  sendFailedTestToAgent,
  setTestStatus,
  toggleManualTest,
} from './testActions';
export {
  addActivePlanStep,
  addPlanNote,
  approveActivePlan,
  clearActivePlanNotes,
  editActivePlanStep,
  moveActivePlanStep,
  removePlanNote,
  restorePlanVersion,
  reviseRemainingPlan,
  sendPlanNotesToAgent,
  setQuestionDecisionNote,
  toggleActivePlanStepSkipped,
  togglePlanVerificationItem,
} from './planActions';
import { announce } from './uiPrefs';
import {
  fetchSecretAudit,
  fetchSecrets,
  pushSecretAccessToast,
  secretsOpen,
  setPendingSecretApprovals,
  setSecretsOpen,
} from './secretsStore';
import type { DropZone, SplitDirection } from './coreState';
import {
  activeAgent,
  activeAgentId,
  activeAgents,
  activeDeployments,
  activeDeploymentsError,
  activeDeploymentsLoading,
  activeDiffs,
  activeDiffUpdatedLabel,
  activeDraftComments,
  activeIssues,
  activePlan,
  activePlanHistory,
  activePlanNotes,
  activePRs,
  activePRsError,
  activePRsLoading,
  activeSettledDecisions,
  activeTerminalBanner,
  activeTests,
  appendTerminalOutput,
  archivedAgents,
  clearStoreSlices,
  diffMode,
  diffViewStyle,
  draggingAgentId,
  failedTestsCount,
  hasActiveDeploymentRun,
  hasAgent,
  hasFailedLatestDeployment,
  imagePreview,
  isActivePlanPending,
  jumpTarget,
  localDaemonDetected,
  needsAttentionCount,
  newAgentModalOpen,
  newAgentParentId,
  openIssueCount,
  pendingDeploymentApprovalCount,
  pendingPostDeployTestsCount,
  registerReviewTabLoaders,
  reviewOpen,
  reviewSize,
  reviewTab,
  reviewWidth,
  setActiveAgentId,
  setAgentStatus,
  setDiffMode,
  setDiffViewStyle,
  setDraggingAgentId,
  setJumpTarget,
  setLocalDaemonDetected,
  setNewAgentModalOpen,
  setNewAgentParentId,
  setReviewOpen,
  setReviewSize,
  setReviewTab,
  setReviewWidth,
  setShortcutsModalOpen,
  setSidebarCompact,
  setSidebarOpen,
  setSidebarWidth,
  setSplitDirection,
  setState,
  setTestsStageFilter,
  setWorkspacePanes,
  shortcutsModalOpen,
  sidebarCompact,
  sidebarOpen,
  sidebarWidth,
  splitDirection,
  state,
  syncTargetStatsFromDiff,
  testsStageFilter,
  workspacePanes,
} from './coreState';
import { loadAgentDeployments, loadAgentPRs } from './deployActions';
import {
  api,
  apiUrl,
  daemonBaseUrl,
  DAEMON_URL_STORAGE_KEY,
  isMockMode,
  normalizeDaemonUrl,
  probeDaemon,
  resetMockState,
  setDaemonBaseUrl,
  setMockMode,
} from '../lib/api';
import { issuesToFeedbackItems } from '../lib/format';
import type {
  Agent,
  AgentPlan,
  CreateAgentInput,
  DraftComment,
  FeedbackItem,
  PullRequest,
  ReviewIssue,
  SecretApprovalRequest,
  TestCase,
} from '../types';

registerReviewTabLoaders({
  loadPRs: loadAgentPRs,
  loadDeployments: loadAgentDeployments,
});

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
          target.parentId = incoming.parentId;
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
      setReviewTab('plan', ev.agentId);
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
      setReviewTab('issues', ev.agentId);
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

  es.addEventListener('secrets.audit.updated', () => {
    if (secretsOpen()) {
      void fetchSecretAudit();
    }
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

export async function linkAgentToParent(
  id: string,
  parentId: string | null,
): Promise<void> {
  const existing = state.agents.find((a) => a.id === id);
  if (!existing) return;

  const updated = await api.setAgentParent(id, parentId);
  const nextParent = updated.parentId || undefined;
  setState(
    'agents',
    (a) => a.id === id || (Boolean(nextParent) && a.parentId === id),
    produce((agent) => {
      agent.parentId = nextParent;
      agent.updatedAt = updated.updatedAt;
    }),
  );

  if (nextParent) {
    const parentName =
      state.agents.find((a) => a.id === nextParent)?.name ?? 'parent';
    announce(`Linked "${existing.name}" under "${parentName}"`);
  } else {
    announce(`Unlinked "${existing.name}" from parent session`);
  }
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

export async function sendPRThreadsToAgent(
  threadIds: string[],
  notesByThreadId?: Record<string, string>,
): Promise<void> {
  const id = activeAgentId();
  const prs = activePRs();
  if (!id || prs.length === 0 || threadIds.length === 0) return;

  const items: FeedbackItem[] = [];
  for (const pr of prs) {
    for (const thread of pr.threads) {
      if (threadIds.includes(thread.id)) {
        const note = notesByThreadId?.[thread.id]?.trim();
        items.push({
          source: 'pr_review',
          targetId: pr.targetId,
          targetName: pr.targetName,
          filePath: thread.filePath,
          lineNumber: thread.lineNumber > 0 ? thread.lineNumber : undefined,
          codeSnippet: thread.codeSnippet,
          body: note
            ? `${thread.body}\n\n[User instruction]: ${note}`
            : thread.body,
          author: thread.author,
        });
      }
    }
  }

  if (items.length === 0) return;
  await dispatchFeedbackToAgent(id, items);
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

export function openSecrets(): void {
  setSecretsOpen(true);
  void fetchSecrets();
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
  newAgentParentId,
  setNewAgentParentId,
  imagePreview,
  shortcutsModalOpen,
  setShortcutsModalOpen,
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
