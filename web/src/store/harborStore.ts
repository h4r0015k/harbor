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
  closeHooks,
  createHook,
  deleteHook,
  deleteInboxItem,
  dismissHookDispatchToast,
  dispatchInboxItem,
  fetchHooksData,
  focusedInboxId,
  focusedOutboxId,
  hookDispatchToasts,
  hookInbox,
  hookOutbox,
  hooks,
  hooksError,
  hooksLoading,
  hooksOpen,
  hooksTab,
  openHooks,
  openInboxCount,
  pendingHookOutbox,
  pendingOutboxCount,
  resolveOutboxPush,
  retryOutboxPush,
  rotateHookToken,
  setFocusedInboxId,
  setFocusedOutboxId,
  setHooksOpen,
  setHooksTab,
  testHookOutbound,
  updateHook,
  updateInboxStatus,
} from './hooksStore';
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
export {
  disconnectEventStream,
  loadInitialData,
  loadSingleFileDiff,
} from './sseStream';
export {
  addDraftComment,
  clearActiveDraftComments,
  dismissIssue,
  fixIssuesNow,
  jumpToDiffLocation,
  postIssuesReviewToGitHub,
  postIssueToGitHub,
  queueIssueAsComment,
  removeDraftComment,
  reopenIssue,
  sendDraftCommentsToAgent,
  sendImmediateFeedback,
  sendPRThreadsToAgent,
} from './feedbackActions';
import {
  fetchSecrets,
  resetSecretsTransientState,
  secretsOpen,
  setSecretsOpen,
} from './secretsStore';
import {
  hooksOpen,
  resetHooksTransientState,
  setHooksOpen,
} from './hooksStore';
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
  clearFileViewed,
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
  removeAgentLocalState,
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
import {
  disconnectEventStream,
  loadInitialData,
} from './sseStream';
import { loadAgentDeployments, loadAgentPRs } from './deployActions';
import {
  api,
  daemonBaseUrl,
  DAEMON_URL_STORAGE_KEY,
  isMockMode,
  normalizeDaemonUrl,
  probeDaemon,
  resetMockState,
  setDaemonBaseUrl,
  setMockMode,
} from '../lib/api';
import { agentRecencyMs, parseAgentTimestampMs } from '../lib/format';
import type { Agent, CreateAgentInput } from '../types';

registerReviewTabLoaders({
  loadPRs: loadAgentPRs,
  loadDeployments: loadAgentDeployments,
});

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
    selectAgent(next[0], { touch: false });
  }
}

export function collapseToSinglePane(keepAgentId?: string): void {
  const target =
    keepAgentId && hasAgent(keepAgentId) ? keepAgentId : activeAgentId();
  setWorkspacePanes(target && hasAgent(target) ? [target] : []);
  if (target && hasAgent(target) && activeAgentId() !== target) {
    selectAgent(target, { touch: false });
  }
}

export function toggleSplitNextAgent(): void {
  const cur = normalizedWorkspacePanes();
  if (cur.length > 1) {
    collapseToSinglePane();
    return;
  }
  const active = activeAgentId();
  const other = activeAgents().find((a) => a.id !== active);
  if (other) {
    openAgentInSplit(other.id, 'right');
  }
}

export function touchAgentUsage(id: string): void {
  const existing = state.agents.find((a) => a.id === id);
  if (!existing || existing.archived) return;
  if (
    activeAgents()[0]?.id === id &&
    Date.now() - agentRecencyMs(existing) < 5000
  ) {
    return;
  }

  const nowIso = new Date().toISOString();
  setState(
    'agents',
    (a) => a.id === id,
    produce((agent) => {
      agent.lastUsedAt = nowIso;
      agent.updatedAt = nowIso;
    }),
  );

  void api
    .touchAgent(id)
    .then((updated) => {
      setState(
        'agents',
        (a) => a.id === id,
        produce((cur) => {
          const incomingMs = parseAgentTimestampMs(updated.lastUsedAt);
          const currentMs = parseAgentTimestampMs(cur.lastUsedAt);
          if (incomingMs > 0 && (currentMs === 0 || incomingMs >= currentMs - 2000)) {
            cur.lastUsedAt = updated.lastUsedAt;
            cur.updatedAt = updated.updatedAt;
          }
        }),
      );
    })
    .catch(() => {});
}

export function selectAgent(id: string, opts?: { touch?: boolean }): void {
  const wasOverlayOpen = secretsOpen() || hooksOpen();
  setSecretsOpen(false);
  setHooksOpen(false);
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

  if (previousMain === id) {
    if (opts?.touch !== false && (wasOverlayOpen || activeAgents()[0]?.id !== id)) {
      touchAgentUsage(id);
    }
    return;
  }

  setActiveAgentId(id);
  if (opts?.touch !== false) {
    touchAgentUsage(id);
  }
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

  selectAgent(created.id, { touch: false });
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
      if (updated.lastUsedAt) {
        agent.lastUsedAt = updated.lastUsedAt;
      }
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
      if (agent.id === id && updated.lastUsedAt) {
        agent.lastUsedAt = updated.lastUsedAt;
      }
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
      if (updated.lastUsedAt) {
        agent.lastUsedAt = updated.lastUsedAt;
      }
    }),
  );

  const nextPanes = workspacePanes().filter(
    (paneId) => paneId !== id && state.agents.some((a) => a.id === paneId && !a.archived),
  );
  if (activeAgentId() === id) {
    const remaining = activeAgents();
    if (remaining.length === 0) {
      setActiveAgentId(null);
      setWorkspacePanes([]);
    } else {
      const promotedId = nextPanes[0] ?? remaining[0].id;
      setWorkspacePanes(nextPanes.length > 0 ? nextPanes : [promotedId]);
      selectAgent(promotedId, { touch: false });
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
      if (updated.lastUsedAt) {
        agent.lastUsedAt = updated.lastUsedAt;
      }
    }),
  );
  selectAgent(id, { touch: false });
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

  const now = new Date().toISOString();
  setState(
    'agents',
    (a) => a.id === agentId,
    produce((agent) => {
      agent.targets = agent.targets.filter((t) => t.id !== targetId);
      agent.updatedAt = now;
      agent.lastUsedAt = now;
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
        target.updatedAt = updated.updatedAt;
        if (updated.lastUsedAt) {
          target.lastUsedAt = updated.lastUsedAt;
        }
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
        target.canaryStatus = updated.canaryStatus;
        target.canaryMisses = updated.canaryMisses ?? 0;
        target.status = updated.status;
        target.statusDetail = updated.statusDetail;
        target.updatedAt = updated.updatedAt;
        if (updated.lastUsedAt) {
          target.lastUsedAt = updated.lastUsedAt;
        }
      }),
    );
    setState('planPendingByAgent', agentId, false);
    setState('terminalEpochByAgent', agentId, (n) => (n ?? 0) + 1);
  } catch (err) {
    console.warn('Restart session failed:', err);
    announce(err instanceof Error ? `Restart failed: ${err.message}` : 'Failed to restart session');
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
  setState('draftComments', (prev) =>
    prev.filter(
      (c) => !(c.agentId === agentId && c.targetId === targetId && c.filePath === filePath),
    ),
  );
  clearFileViewed(agentId, targetId, filePath);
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
  resetSecretsTransientState();
  resetHooksTransientState();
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
  resetSecretsTransientState();
  resetHooksTransientState();
  setMockMode(true);
  setReviewTab('plan');
  await loadInitialData();
  announce('Switched to Harbor preview mode');
}

export async function resetPreviewState(): Promise<void> {
  if (!isMockMode()) return;
  resetMockState();
  clearStoreSlices();
  resetSecretsTransientState();
  resetHooksTransientState();
  setReviewTab('plan');
  setWorkspacePanes([]);
  setSplitDirection('horizontal');
  setDraggingAgentId(null);
  setNewAgentModalOpen(false);
  await loadInitialData();
  announce('Workspace reset');
}

export function openSecrets(): void {
  setHooksOpen(false);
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
        setAgentStatus(agentId, 'working', 'Processing prompt', { touch: true });
        announce('Sent prompt to terminal');
      } else {
        touchAgentUsage(agentId);
        announce('Staged prompt in terminal');
      }
      return true;
    }
    return false;
  }

  touchAgentUsage(agentId);
  if (!submit) {
    appendTerminalOutput(
      agentId,
      `\r\n\x1b[90m[staged in prompt]\x1b[0m ${cleanPrompt.replace(/\n/g, '\r\n')}`,
    );
    announce('Staged prompt in terminal');
    return true;
  }

  setAgentStatus(agentId, 'working', 'Processing prompt', { touch: true });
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
