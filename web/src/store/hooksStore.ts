import { createMemo, createSignal } from 'solid-js';
import { api, ApiError } from '../lib/api';
import { asArray } from '../lib/api/config';
import type {
  ConnectorHook,
  ConnectorInboxItem,
  ConnectorOutboxItem,
  ConnectorTestResult,
  CreateConnectorInput,
  HookDispatchNotice,
  HookInboxStatus,
  UpdateConnectorInput,
} from '../types';
import { setSecretsOpen } from './secretsStore';
import { announce } from './uiPrefs';

export type HooksTab = 'inbox' | 'outbox' | 'hooks';

const [hooks, setHooks] = createSignal<ConnectorHook[]>([]);
const [hookInbox, setHookInbox] = createSignal<ConnectorInboxItem[]>([]);
const [hookOutbox, setHookOutbox] = createSignal<ConnectorOutboxItem[]>([]);
const [hooksOpen, setHooksOpen] = createSignal(false);
const [hooksTab, setHooksTab] = createSignal<HooksTab>('inbox');
const [focusedInboxId, setFocusedInboxId] = createSignal<string | null>(null);
const [focusedOutboxId, setFocusedOutboxId] = createSignal<string | null>(null);
const [hooksLoading, setHooksLoading] = createSignal(false);
const [hooksError, setHooksError] = createSignal<string | null>(null);
const [hookDispatchToasts, setHookDispatchToasts] = createSignal<
  HookDispatchNotice[]
>([]);
const dispatchToastTimers = new Map<string, number>();

export const openInboxCount = createMemo(
  () => asArray<ConnectorInboxItem>(hookInbox()).filter((i) => i.status === 'open').length,
);

export const pendingHookOutbox = createMemo(() =>
  asArray<ConnectorOutboxItem>(hookOutbox()).filter((o) => o.status === 'pending'),
);

export const pendingOutboxCount = createMemo(() => pendingHookOutbox().length);

export function dismissHookDispatchToast(id: string): void {
  const timer = dispatchToastTimers.get(id);
  if (timer !== undefined) {
    window.clearTimeout(timer);
    dispatchToastTimers.delete(id);
  }
  setHookDispatchToasts((prev) => prev.filter((t) => t.id !== id));
}

function pushHookDispatchToast(item: ConnectorInboxItem): void {
  if (!item.agentId) return;
  const notice: HookDispatchNotice = {
    id: item.id,
    hookId: item.hookId,
    title: item.title,
    agentId: item.agentId,
    agentName: item.agentName || item.title,
    at: item.updatedAt || item.receivedAt,
  };
  dismissHookDispatchToast(item.id);
  setHookDispatchToasts((prev) => [...prev.slice(-2), notice]);
  const timer = window.setTimeout(() => {
    dispatchToastTimers.delete(item.id);
    setHookDispatchToasts((prev) => prev.filter((t) => t.id !== item.id));
  }, 6000);
  dispatchToastTimers.set(item.id, timer);
}

export async function fetchHooksData(): Promise<void> {
  setHooksLoading(true);
  setHooksError(null);
  try {
    const [h, inb, out] = await Promise.all([
      api.listConnectors(),
      api.listConnectorInbox(),
      api.listConnectorOutbox(),
    ]);
    setHooks(asArray<ConnectorHook>(h));
    setHookInbox(asArray<ConnectorInboxItem>(inb));
    setHookOutbox(asArray<ConnectorOutboxItem>(out));
  } catch (err) {
    setHooksError(err instanceof Error ? err.message : 'Unable to load hooks');
  } finally {
    setHooksLoading(false);
  }
}

export function setHooksList(list: ConnectorHook[]): void {
  setHooks(asArray<ConnectorHook>(list));
}

export function openHooks(tab?: HooksTab, focusId?: string): void {
  setSecretsOpen(false);
  const nextTab: HooksTab =
    tab ??
    (pendingOutboxCount() > 0
      ? 'outbox'
      : openInboxCount() > 0
        ? 'inbox'
        : asArray(hooks()).length === 0
          ? 'hooks'
          : 'inbox');
  setHooksTab(nextTab);
  if (focusId) {
    if (nextTab === 'outbox') setFocusedOutboxId(focusId);
    if (nextTab === 'inbox') setFocusedInboxId(focusId);
  }
  setHooksOpen(true);
  void fetchHooksData();
}

export function closeHooks(): void {
  setHooksOpen(false);
}

export function upsertHookInboxItem(
  item: ConnectorInboxItem,
  opts?: { notifyDispatch?: boolean },
): void {
  let becameDispatched = false;
  setHookInbox((prev) => {
    const cur = asArray<ConnectorInboxItem>(prev);
    const existing = cur.find((i) => i.id === item.id);
    becameDispatched =
      item.status === 'dispatched' &&
      Boolean(item.agentId) &&
      (!existing || existing.status !== 'dispatched');
    const filtered = cur.filter((i) => i.id !== item.id);
    return [item, ...filtered].slice(0, 200);
  });
  if (opts?.notifyDispatch && becameDispatched) {
    pushHookDispatchToast(item);
  }
}

export function upsertHookOutboxItem(item: ConnectorOutboxItem): void {
  setHookOutbox((prev) => {
    const cur = asArray<ConnectorOutboxItem>(prev);
    const idx = cur.findIndex((o) => o.id === item.id);
    if (idx === -1) return [item, ...cur].slice(0, 200);
    return cur.map((o, i) => (i === idx ? item : o));
  });
}

export function removeHookInboxItem(itemId: string): void {
  setHookInbox((prev) =>
    asArray<ConnectorInboxItem>(prev).filter((i) => i.id !== itemId),
  );
  if (focusedInboxId() === itemId) setFocusedInboxId(null);
}

export async function createHook(
  input: CreateConnectorInput,
): Promise<ConnectorHook> {
  const created = await api.createConnector(input);
  const pub: ConnectorHook = { ...created, token: undefined };
  setHooks((prev) => {
    const cur = asArray<ConnectorHook>(prev);
    return cur.some((h) => h.id === pub.id)
      ? cur.map((h) => (h.id === pub.id ? pub : h))
      : [...cur, pub];
  });
  announce(`Added hook ${created.name}`);
  return created;
}

export async function updateHook(
  id: string,
  patch: UpdateConnectorInput,
): Promise<ConnectorHook> {
  const updated = await api.updateConnector(id, patch);
  setHooks((prev) => prev.map((h) => (h.id === id ? updated : h)));
  announce(`Updated hook ${updated.name}`);
  return updated;
}

export async function deleteHook(id: string): Promise<void> {
  await api.deleteConnector(id);
  setHooks((prev) => prev.filter((h) => h.id !== id));
  announce(`Deleted hook ${id}`);
}

export async function rotateHookToken(id: string): Promise<ConnectorHook> {
  const updated = await api.rotateConnectorToken(id);
  setHooks((prev) =>
    prev.map((h) => (h.id === id ? { ...updated, token: undefined } : h)),
  );
  announce(`Rotated inbound token for ${id}`);
  return updated;
}

export async function testHookOutbound(
  id: string,
): Promise<ConnectorTestResult> {
  return api.testConnector(id);
}

export async function dispatchInboxItem(
  itemId: string,
  opts?: { cwd?: string; agentId?: string },
): Promise<ConnectorInboxItem> {
  const updated = await api.dispatchConnectorInbox(itemId, opts);
  upsertHookInboxItem(updated);
  announce(
    opts?.agentId
      ? `Sent hook message to ${updated.agentName || 'session'}`
      : `Opened ${updated.hookId} message in Claude`,
  );
  return updated;
}

export async function updateInboxStatus(
  itemId: string,
  status: HookInboxStatus,
): Promise<void> {
  const updated = await api.updateConnectorInbox(itemId, status);
  upsertHookInboxItem(updated);
}

export async function deleteInboxItem(itemId: string): Promise<void> {
  await api.deleteConnectorInbox(itemId);
  setHookInbox((prev) => prev.filter((i) => i.id !== itemId));
  if (focusedInboxId() === itemId) setFocusedInboxId(null);
}

export async function resolveOutboxPush(
  pushId: string,
  decision: 'approve' | 'deny',
  opts?: { payload?: Record<string, unknown>; reason?: string },
): Promise<void> {
  try {
    const updated = await api.resolveConnectorOutbox(pushId, {
      decision,
      payload: opts?.payload,
      reason: opts?.reason,
    });
    upsertHookOutboxItem(updated);
    if (decision === 'deny') {
      announce('Denied outbound hook push');
    } else if (updated.status === 'failed') {
      announce(`Hook push failed: ${updated.error || 'execution error'}`);
    } else {
      announce(`Sent via ${updated.hookId}`);
    }
  } catch (err) {
    if (err instanceof ApiError && (err.status === 404 || err.status === 409)) {
      await fetchHooksData();
      return;
    }
    announce(
      err instanceof Error ? err.message : 'Unable to resolve hook push',
    );
    throw err;
  }
}

export async function retryOutboxPush(pushId: string): Promise<void> {
  const updated = await api.retryConnectorOutbox(pushId);
  upsertHookOutboxItem(updated);
  if (updated.status === 'failed') {
    announce(`Retry failed: ${updated.error || 'execution error'}`);
  } else {
    announce(`Sent via ${updated.hookId}`);
  }
}

export function resetHooksTransientState(): void {
  for (const timer of dispatchToastTimers.values()) {
    window.clearTimeout(timer);
  }
  dispatchToastTimers.clear();
  setHookDispatchToasts([]);
  setFocusedInboxId(null);
  setFocusedOutboxId(null);
  setHooksError(null);
  setHooksOpen(false);
}

export {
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
  setFocusedInboxId,
  setFocusedOutboxId,
  setHooks,
  setHooksOpen,
  setHooksTab,
};
