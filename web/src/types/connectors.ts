export interface HookSourceRef {
  hookId: string;
  hookName?: string;
  externalId?: string;
  url?: string;
}

export type HookDispatchMode = 'inbox' | 'dispatch';
export type HookOutboundType = 'none' | 'cli' | 'http';
export type HookInboxStatus = 'open' | 'dispatched' | 'dismissed';
export type HookOutboxStatus = 'pending' | 'sent' | 'failed' | 'denied';

export interface ConnectorHook {
  id: string;
  name: string;
  enabled: boolean;
  defaultCwd: string;
  defaultMode: HookDispatchMode;
  autoDispatchMatch?: string[];
  token?: string;
  tokenPreview?: string;
  outboundType: HookOutboundType;
  outboundTarget?: string;
  secretKeys?: string[];
  requireApproval: boolean;
  createdAt: string;
  lastSeenAt?: string;
}

export interface CreateConnectorInput {
  id: string;
  name: string;
  enabled?: boolean;
  defaultCwd: string;
  defaultMode?: HookDispatchMode;
  autoDispatchMatch?: string[];
  outboundType?: HookOutboundType;
  outboundTarget?: string;
  secretKeys?: string[];
  requireApproval?: boolean;
}

export type UpdateConnectorInput = Partial<Omit<CreateConnectorInput, 'id'>>;

export interface ConnectorInboxItem {
  id: string;
  hookId: string;
  hookName?: string;
  externalId?: string;
  title: string;
  sender?: string;
  body: string;
  url?: string;
  metadata?: Record<string, unknown>;
  status: HookInboxStatus;
  agentId?: string;
  agentName?: string;
  receivedAt: string;
  updatedAt?: string;
}

export interface ConnectorOutboxItem {
  id: string;
  hookId: string;
  hookName?: string;
  agentId?: string;
  agentName?: string;
  externalId?: string;
  action: string;
  payload?: Record<string, unknown>;
  status: HookOutboxStatus;
  response?: string;
  error?: string;
  createdAt: string;
  resolvedAt?: string;
}

export interface ConnectorTestResult {
  ok: boolean;
  statusCode?: number;
  output?: string;
  error?: string;
  durationMs: number;
}

export interface HookDispatchNotice {
  id: string;
  hookId: string;
  title: string;
  agentId: string;
  agentName: string;
  at: string;
}
