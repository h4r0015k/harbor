import type {
  ConnectorHook,
  ConnectorInboxItem,
  ConnectorOutboxItem,
  ConnectorTestResult,
  CreateConnectorInput,
  HookInboxStatus,
  UpdateConnectorInput,
} from '../../types';
import { apiUrl, asArray, jsonRequest } from './config';

export interface ConnectorsAPI {
  listConnectors(): Promise<ConnectorHook[]>;
  createConnector(input: CreateConnectorInput): Promise<ConnectorHook>;
  updateConnector(
    id: string,
    patch: UpdateConnectorInput,
  ): Promise<ConnectorHook>;
  deleteConnector(id: string): Promise<void>;
  rotateConnectorToken(id: string): Promise<ConnectorHook>;
  testConnector(id: string): Promise<ConnectorTestResult>;
  listConnectorInbox(opts?: {
    hookId?: string;
    status?: HookInboxStatus;
  }): Promise<ConnectorInboxItem[]>;
  dispatchConnectorInbox(
    itemId: string,
    opts?: { cwd?: string; agentId?: string },
  ): Promise<ConnectorInboxItem>;
  updateConnectorInbox(
    itemId: string,
    status: HookInboxStatus,
  ): Promise<ConnectorInboxItem>;
  deleteConnectorInbox(itemId: string): Promise<void>;
  listConnectorOutbox(): Promise<ConnectorOutboxItem[]>;
  resolveConnectorOutbox(
    pushId: string,
    body: {
      decision: 'approve' | 'deny';
      payload?: Record<string, unknown>;
      reason?: string;
    },
  ): Promise<ConnectorOutboxItem>;
  retryConnectorOutbox(pushId: string): Promise<ConnectorOutboxItem>;
}

export const httpConnectorsApi: ConnectorsAPI = {
  async listConnectors() {
    return asArray<ConnectorHook>(
      await jsonRequest<ConnectorHook[]>(apiUrl('/api/connectors')),
    );
  },
  createConnector(input) {
    return jsonRequest<ConnectorHook>(apiUrl('/api/connectors'), {
      method: 'POST',
      body: JSON.stringify(input),
    });
  },
  updateConnector(id, patch) {
    return jsonRequest<ConnectorHook>(
      apiUrl(`/api/connectors/${encodeURIComponent(id)}`),
      {
        method: 'PATCH',
        body: JSON.stringify(patch),
      },
    );
  },
  deleteConnector(id) {
    return jsonRequest<void>(
      apiUrl(`/api/connectors/${encodeURIComponent(id)}`),
      { method: 'DELETE' },
    );
  },
  rotateConnectorToken(id) {
    return jsonRequest<ConnectorHook>(
      apiUrl(`/api/connectors/${encodeURIComponent(id)}/token/rotate`),
      { method: 'POST' },
    );
  },
  testConnector(id) {
    return jsonRequest<ConnectorTestResult>(
      apiUrl(`/api/connectors/${encodeURIComponent(id)}/test`),
      { method: 'POST' },
    );
  },
  async listConnectorInbox(opts) {
    const params = new URLSearchParams();
    if (opts?.hookId) params.set('hookId', opts.hookId);
    if (opts?.status) params.set('status', opts.status);
    const qs = params.toString();
    return asArray<ConnectorInboxItem>(
      await jsonRequest<ConnectorInboxItem[]>(
        apiUrl(`/api/connectors/inbox${qs ? `?${qs}` : ''}`),
      ),
    );
  },
  dispatchConnectorInbox(itemId, opts) {
    return jsonRequest<ConnectorInboxItem>(
      apiUrl(`/api/connectors/inbox/${encodeURIComponent(itemId)}/dispatch`),
      {
        method: 'POST',
        body: JSON.stringify(opts ?? {}),
      },
    );
  },
  updateConnectorInbox(itemId, status) {
    return jsonRequest<ConnectorInboxItem>(
      apiUrl(`/api/connectors/inbox/${encodeURIComponent(itemId)}`),
      {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      },
    );
  },
  deleteConnectorInbox(itemId) {
    return jsonRequest<void>(
      apiUrl(`/api/connectors/inbox/${encodeURIComponent(itemId)}`),
      { method: 'DELETE' },
    );
  },
  async listConnectorOutbox() {
    return asArray<ConnectorOutboxItem>(
      await jsonRequest<ConnectorOutboxItem[]>(apiUrl('/api/connectors/outbox')),
    );
  },
  resolveConnectorOutbox(pushId, body) {
    return jsonRequest<ConnectorOutboxItem>(
      apiUrl(`/api/connectors/outbox/${encodeURIComponent(pushId)}/resolve`),
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    );
  },
  retryConnectorOutbox(pushId) {
    return jsonRequest<ConnectorOutboxItem>(
      apiUrl(`/api/connectors/outbox/${encodeURIComponent(pushId)}/retry`),
      { method: 'POST' },
    );
  },
};
