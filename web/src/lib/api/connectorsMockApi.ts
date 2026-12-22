import type {
  ConnectorHook,
  ConnectorInboxItem,
  ConnectorOutboxItem,
} from '../../types';
import { ApiError } from './config';
import type { ConnectorsAPI } from './connectorsApi';

const INITIAL_MOCK_HOOKS: ConnectorHook[] = [
  {
    id: 'gchat',
    name: 'Work Google Chat',
    enabled: true,
    defaultCwd: '/home/dev/payments-api',
    defaultMode: 'dispatch',
    autoDispatchMatch: ['/claude', '500'],
    tokenPreview: '7f9a...c20e',
    outboundType: 'http',
    outboundTarget: 'http://127.0.0.1:9101/gchat/push',
    secretKeys: ['GCHAT_WEBHOOK'],
    requireApproval: true,
    createdAt: '2026-12-19T08:00:00Z',
    lastSeenAt: '2026-12-19T12:10:00Z',
  },
  {
    id: 'zoho',
    name: 'Zoho Desk Support',
    enabled: true,
    defaultCwd: '/home/dev/admin-ui',
    defaultMode: 'inbox',
    tokenPreview: '3b41...98a4',
    outboundType: 'cli',
    outboundTarget: '~/harbor-hooks/zoho-reply.py',
    secretKeys: ['ZOHO_API_TOKEN'],
    requireApproval: true,
    createdAt: '2026-12-18T14:20:00Z',
    lastSeenAt: '2026-12-19T11:42:00Z',
  },
];

const INITIAL_MOCK_INBOX: ConnectorInboxItem[] = [
  {
    id: 'inb-demo-1',
    hookId: 'gchat',
    hookName: 'Work Google Chat',
    externalId: 'spaces/AAQA9x/threads/9921',
    title: 'Checkout 500s on dev1 after address hold deploy',
    sender: 'Arjun',
    body: 'Hey, /claude can you check why POST /restapi/send is returning 500 on dev1 right after the address cool-off deploy?',
    url: 'https://chat.google.com',
    status: 'open',
    receivedAt: new Date(Date.now() - 4 * 60_000).toISOString(),
  },
  {
    id: 'inb-demo-2',
    hookId: 'zoho',
    hookName: 'Zoho Desk Support',
    externalId: 'ZOHO-4412',
    title: 'Ticket #4412: Passkey prompt loops on Safari iOS',
    sender: 'Support Escalation',
    body: 'Customer reports WebAuthn modal re-opens twice on HeldSendReview when confirming an address override on Safari 18.',
    status: 'open',
    receivedAt: new Date(Date.now() - 22 * 60_000).toISOString(),
  },
];

const INITIAL_MOCK_OUTBOX: ConnectorOutboxItem[] = [
  {
    id: 'out-demo-1',
    hookId: 'gchat',
    hookName: 'Work Google Chat',
    agentId: 'agent-auth-1',
    agentName: 'JUNO-3508 Hold Review',
    externalId: 'spaces/AAQA9x/threads/9921',
    action: 'reply',
    payload: {
      to: 'Engineering · Payments',
      body: 'Found the 500 on dev1: heldSendValidator assumed adminApproval.requiredCount was non-zero for single-admin paths. Patch ready in branch.',
    },
    status: 'pending',
    createdAt: new Date(Date.now() - 90_000).toISOString(),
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
