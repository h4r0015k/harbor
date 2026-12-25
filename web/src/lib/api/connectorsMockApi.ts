import type {
  ConnectorHook,
  ConnectorInboxItem,
  ConnectorOutboxItem,
} from '../../types';
import { ApiError } from './config';
import type { ConnectorsAPI } from './connectorsApi';

const INITIAL_MOCK_HOOKS: ConnectorHook[] = [
  {
    id: 'slack',
    name: 'Slack #eng-incidents',
    enabled: true,
    defaultCwd: '/Users/dev/work/.harbor/worktrees/api-server-auth',
    defaultMode: 'dispatch',
    autoDispatchMatch: ['/claude', '500'],
    tokenPreview: '7f9a...c20e',
    outboundType: 'http',
    outboundTarget: 'http://127.0.0.1:9101/slack/push',
    secretKeys: ['SLACK_WEBHOOK'],
    requireApproval: true,
    createdAt: '2026-12-19T08:00:00Z',
    lastSeenAt: '2026-12-19T12:10:00Z',
  },
  {
    id: 'github-triage',
    name: 'GitHub Issue Triage',
    enabled: true,
    defaultCwd: '/Users/dev/work/web-app',
    defaultMode: 'inbox',
    tokenPreview: '3b41...98a4',
    outboundType: 'cli',
    outboundTarget: '~/harbor-hooks/gh-reply.py',
    secretKeys: ['GH_TRIAGE_TOKEN'],
    requireApproval: true,
    createdAt: '2026-12-18T14:20:00Z',
    lastSeenAt: '2026-12-19T11:42:00Z',
  },
];

const INITIAL_MOCK_INBOX: ConnectorInboxItem[] = [
  {
    id: 'inb-demo-1',
    hookId: 'slack',
    hookName: 'Slack #eng-incidents',
    externalId: 'C08ENG/p17346102',
    title: 'Silent 401 loops on staging after refresh token rotation',
    sender: 'maya',
    body: 'Hey /claude, users with two open tabs hit 401 on POST /api/session/refresh when both tabs rotate at once. Can you trace RefreshToken?',
    url: 'https://slack.com',
    status: 'open',
    receivedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
  },
  {
    id: 'inb-demo-2',
    hookId: 'github-triage',
    hookName: 'GitHub Issue Triage',
    externalId: 'PR #412',
    title: 'web-app #89: Concurrent fetch retries double-post refresh request',
    sender: 'CI Triage',
    body: 'Browser integration test shows duplicate POST /api/auth/refresh calls when parallel requests receive 401 simultaneously.',
    status: 'open',
    receivedAt: new Date(Date.now() - 22 * 60_000).toISOString(),
  },
];

const INITIAL_MOCK_OUTBOX: ConnectorOutboxItem[] = [
  {
    id: 'out-demo-1',
    hookId: 'slack',
    hookName: 'Slack #eng-incidents',
    agentId: 'agent-auth-refresh',
    agentName: 'auth-refresh',
    externalId: 'C08ENG/p17346102',
    action: 'reply',
    payload: {
      to: '#eng-incidents',
      body: 'Found the race in api-server: RefreshToken wasn’t wrapped in singleflight.Group, so concurrent tab retries invalidated each other. Fix queued in agent/auth-refresh.',
    },
    status: 'sent',
    createdAt: new Date(Date.now() - 90_000).toISOString(),
    resolvedAt: new Date(Date.now() - 30_000).toISOString(),
  },
];

let mockHooks = structuredClone(INITIAL_MOCK_HOOKS);
let mockInbox = structuredClone(INITIAL_MOCK_INBOX);
let mockOutbox = structuredClone(INITIAL_MOCK_OUTBOX);

export function resetMockConnectors(): void {
  mockHooks = structuredClone(INITIAL_MOCK_HOOKS);
  mockInbox = structuredClone(INITIAL_MOCK_INBOX);
  mockOutbox = structuredClone(INITIAL_MOCK_OUTBOX);
}

export const mockConnectorsApi: ConnectorsAPI = {
  async listConnectors() {
    return structuredClone(mockHooks);
  },
  async createConnector(input) {
    const cleanId = input.id.trim().toLowerCase();
    if (!cleanId) throw new ApiError('Hook ID is required');
    if (mockHooks.some((h) => h.id === cleanId)) {
      throw new ApiError(`Hook "${cleanId}" already exists`);
    }
    const token = `mock_${Math.random().toString(36).slice(2, 14)}${Math.random().toString(36).slice(2, 10)}`;
    const created: ConnectorHook = {
      id: cleanId,
      name: input.name.trim() || cleanId,
      enabled: input.enabled ?? true,
      defaultCwd: input.defaultCwd.trim(),
      defaultMode: input.defaultMode ?? 'inbox',
      autoDispatchMatch: input.autoDispatchMatch ?? [],
      token,
      tokenPreview: `${token.slice(0, 4)}...${token.slice(-4)}`,
      outboundType: input.outboundType ?? 'none',
      outboundTarget: input.outboundTarget?.trim() || undefined,
      secretKeys: input.secretKeys ?? [],
      requireApproval: input.requireApproval ?? true,
      createdAt: new Date().toISOString(),
    };
    mockHooks = [...mockHooks, { ...created, token: undefined }];
    return created;
  },
  async updateConnector(id, patch) {
    const idx = mockHooks.findIndex((h) => h.id === id);
    if (idx === -1) throw new ApiError('Hook not found', undefined, 404);
    const updated: ConnectorHook = {
      ...mockHooks[idx],
      ...patch,
    };
    mockHooks = mockHooks.map((h, i) => (i === idx ? updated : h));
    return structuredClone(updated);
  },
  async deleteConnector(id) {
    mockHooks = mockHooks.filter((h) => h.id !== id);
  },
  async rotateConnectorToken(id) {
    const idx = mockHooks.findIndex((h) => h.id === id);
    if (idx === -1) throw new ApiError('Hook not found', undefined, 404);
    const token = `mock_${Math.random().toString(36).slice(2, 16)}`;
    const updated: ConnectorHook = {
      ...mockHooks[idx],
      tokenPreview: `${token.slice(0, 4)}...${token.slice(-4)}`,
    };
    mockHooks = mockHooks.map((h, i) => (i === idx ? updated : h));
    return { ...updated, token };
  },
  async testConnector(id) {
    const hk = mockHooks.find((h) => h.id === id);
    if (!hk) throw new ApiError('Hook not found', undefined, 404);
    return {
      ok: hk.outboundType !== 'none',
      statusCode: hk.outboundType === 'http' ? 200 : 0,
      output:
        hk.outboundType === 'none'
          ? ''
          : `Mock ${hk.outboundType} test ok (${hk.outboundTarget})`,
      error:
        hk.outboundType === 'none'
          ? 'No outbound handler configured'
          : undefined,
      durationMs: 42,
    };
  },
  async listConnectorInbox(opts) {
    return structuredClone(
      mockInbox.filter((i) => {
        if (opts?.hookId && i.hookId !== opts.hookId) return false;
        if (opts?.status && i.status !== opts.status) return false;
        return true;
      }),
    );
  },
  async dispatchConnectorInbox(itemId, opts) {
    const idx = mockInbox.findIndex((i) => i.id === itemId);
    if (idx === -1) throw new ApiError('Inbox item not found', undefined, 404);
    const updated: ConnectorInboxItem = {
      ...mockInbox[idx],
      status: 'dispatched',
      agentId: opts?.agentId || 'agent-auth-1',
      agentName: mockInbox[idx].title.slice(0, 36),
      updatedAt: new Date().toISOString(),
    };
    mockInbox = mockInbox.map((i, k) => (k === idx ? updated : i));
    return structuredClone(updated);
  },
  async updateConnectorInbox(itemId, status) {
    const idx = mockInbox.findIndex((i) => i.id === itemId);
    if (idx === -1) throw new ApiError('Inbox item not found', undefined, 404);
    const updated: ConnectorInboxItem = {
      ...mockInbox[idx],
      status,
      updatedAt: new Date().toISOString(),
    };
    mockInbox = mockInbox.map((i, k) => (k === idx ? updated : i));
    return structuredClone(updated);
  },
  async deleteConnectorInbox(itemId) {
    mockInbox = mockInbox.filter((i) => i.id !== itemId);
  },
  async listConnectorOutbox() {
    return structuredClone(mockOutbox);
  },
  async resolveConnectorOutbox(pushId, body) {
    const idx = mockOutbox.findIndex((o) => o.id === pushId);
    if (idx === -1) throw new ApiError('Outbox item not found', undefined, 404);
    const updated: ConnectorOutboxItem = {
      ...mockOutbox[idx],
      status: body.decision === 'approve' ? 'sent' : 'denied',
      payload: body.payload ?? mockOutbox[idx].payload,
      response:
        body.decision === 'approve' ? '200 OK (mock delivery)' : undefined,
      error:
        body.decision === 'deny'
          ? body.reason || 'Denied by user in Harbor'
          : undefined,
      resolvedAt: new Date().toISOString(),
    };
    mockOutbox = mockOutbox.map((o, k) => (k === idx ? updated : o));
    return structuredClone(updated);
  },
  async retryConnectorOutbox(pushId) {
    const idx = mockOutbox.findIndex((o) => o.id === pushId);
    if (idx === -1) throw new ApiError('Outbox item not found', undefined, 404);
    const updated: ConnectorOutboxItem = {
      ...mockOutbox[idx],
      status: 'sent',
      response: '200 OK (mock retry)',
      error: undefined,
      resolvedAt: new Date().toISOString(),
    };
    mockOutbox = mockOutbox.map((o, k) => (k === idx ? updated : o));
    return structuredClone(updated);
  },
};
