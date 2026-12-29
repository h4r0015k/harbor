import { produce } from 'solid-js/store';
import { announce } from './uiPrefs';
import {
  fetchSecretAudit,
  fetchSecrets,
  pushSecretAccessToast,
  secretsOpen,
  setPendingSecretApprovals,
} from './secretsStore';
import {
  fetchHooksData,
  removeHookInboxItem,
  setHooksList,
  upsertHookInboxItem,
  upsertHookOutboxItem,
} from './hooksStore';
import {
  activeAgentId,
  diffMode,
  hasAgent,
  removeAgentLocalState,
  setActiveAgentId,
  setReviewTab,
  setState,
  setWorkspacePanes,
  sortAgentsByRecency,
  state,
  syncTargetStatsFromDiff,
  workspacePanes,
} from './coreState';
import { api, apiUrl, isMockMode } from '../lib/api';
import { parseAgentTimestampMs } from '../lib/format';
import type {
  Agent,
  AgentPlan,
  ConnectorHook,
  ConnectorInboxItem,
  ConnectorOutboxItem,
  PullRequest,
  ReviewIssue,
  SecretApprovalRequest,
  TestCase,
} from '../types';

export async function hydrateAgentReviewData(agentId: string): Promise<void> {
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
  if (!hasAgent(agentId)) return;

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
  sseNeedsResync = false;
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
    setState('planPendingByAgent', {});
    const activeList = sortAgentsByRecency(agents.filter((a) => !a.archived));
    const cur = activeAgentId();
    if (!cur || !activeList.some((a) => a.id === cur)) {
      const next = activeList[0]?.id ?? null;
      setActiveAgentId(next);
      setWorkspacePanes(next ? [next] : []);
    }
    await Promise.allSettled([
      ...agents.map((a) => hydrateAgentReviewData(a.id)),
      fetchSecrets(),
      fetchHooksData(),
      api
        .listSecretApprovals()
        .then((list) => setPendingSecretApprovals(list))
        .catch(() => {}),
      secretsOpen() ? fetchSecretAudit() : Promise.resolve(),
    ]);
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

export function connectEventStream(): void {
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
          target.hookSource = incoming.hookSource;
          target.canaryStatus = incoming.canaryStatus;
          target.canaryMisses = incoming.canaryMisses;
          target.status = incoming.status;
          target.statusDetail = incoming.statusDetail;
          target.updatedAt = incoming.updatedAt;
          if (incoming.lastUsedAt) {
            const incomingMs = parseAgentTimestampMs(incoming.lastUsedAt);
            const currentMs = parseAgentTimestampMs(target.lastUsedAt);
            if (currentMs === 0 || incomingMs >= currentMs - 2000) {
              target.lastUsedAt = incoming.lastUsedAt;
            }
          }
        }),
      );
      if (
        (incoming.status === 'idle' || incoming.status === 'needs_attention') &&
        state.planPendingByAgent[incoming.id]
      ) {
        setState('planPendingByAgent', incoming.id, false);
      }
      if (incoming.archived) {
        const nextPanes = workspacePanes().filter((paneId) =>
          state.agents.some((a) => a.id === paneId && !a.archived),
        );
        if (activeAgentId() === incoming.id) {
          const remaining = sortAgentsByRecency(
            state.agents.filter((a) => !a.archived),
          );
          const promotedId = nextPanes[0] ?? remaining[0]?.id ?? null;
          setActiveAgentId(promotedId);
          setWorkspacePanes(
            nextPanes.length > 0 ? nextPanes : promotedId ? [promotedId] : [],
          );
        } else {
          setWorkspacePanes(nextPanes);
        }
      }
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
    if (!incoming.archived && !activeAgentId()) {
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
    const agentMode = state.diffModeByAgent[id] ?? 'working';
    void api
      .getDiff(id, agentMode)
      .then((files) => {
        if (!hasAgent(id)) return;
        setState('diffsByAgent', id, agentMode, files);
        setState('lastDiffUpdateByAgent', id, 'Diff updated just now');
        if (agentMode === 'working') {
          syncTargetStatsFromDiff(id);
        }
      })
      .catch(() => {});
    if (agentMode !== 'working') {
      void api
        .getDiff(id, 'working')
        .then((files) => {
          if (!hasAgent(id)) return;
          setState('diffsByAgent', id, 'working', files);
          syncTargetStatsFromDiff(id);
        })
        .catch(() => {});
    }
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

  es.addEventListener('hooks.updated', (e) => {
    const ev = parseSSE<{ payload?: ConnectorHook[] }>(e);
    if (Array.isArray(ev?.payload)) {
      setHooksList(ev.payload);
    } else {
      void fetchHooksData();
    }
  });

  es.addEventListener('hook.inbound', (e) => {
    const ev = parseSSE<{ payload?: ConnectorInboxItem }>(e);
    const item = ev?.payload;
    if (!item?.id) return;
    upsertHookInboxItem(item, { notifyDispatch: true });
    if (item.status === 'open') {
      announce(`New ${item.hookId} message: ${item.title}`);
    }
  });

  es.addEventListener('hook.inbox.deleted', (e) => {
    const ev = parseSSE<{ payload?: { id?: string } }>(e);
    const id = ev?.payload?.id;
    if (!id) return;
    removeHookInboxItem(id);
  });

  es.addEventListener('hook.outbox', (e) => {
    const ev = parseSSE<{ payload?: ConnectorOutboxItem }>(e);
    const item = ev?.payload;
    if (!item?.id) return;
    upsertHookOutboxItem(item);
    if (item.status === 'pending') {
      announce(`Claude wants to push to ${item.hookId} (${item.action})`);
    }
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

    const firstActive = sortAgentsByRecency(agents.filter((a) => !a.archived))[0];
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
      fetchHooksData(),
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
