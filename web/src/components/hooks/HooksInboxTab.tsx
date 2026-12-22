import { createEffect, createMemo, createSignal, For, Show } from 'solid-js';
import { formatRelativeTime } from '../../lib/format';
import {
  activeAgentId,
  activeAgents,
  deleteInboxItem,
  dispatchInboxItem,
  focusedInboxId,
  hookInbox,
  hooks,
  selectAgent,
  setFocusedInboxId,
  updateInboxStatus,
} from '../../store/harborStore';
import type { ConnectorInboxItem, HookInboxStatus } from '../../types';
import { HookInboxDetail } from './HookInboxDetail';

const STATUS_FILTERS: Array<{ id: 'all' | HookInboxStatus; label: string }> = [
  { id: 'open', label: 'Open' },
  { id: 'dispatched', label: 'Dispatched' },
  { id: 'dismissed', label: 'Dismissed' },
  { id: 'all', label: 'All' },
];

export function HooksInboxTab() {
  const [sourceFilter, setSourceFilter] = createSignal<string>('all');
  const [statusFilter, setStatusFilter] = createSignal<
    'all' | HookInboxStatus
  >('open');
  const [query, setQuery] = createSignal('');
  const [cwdOverride, setCwdOverride] = createSignal('');
  const [busyId, setBusyId] = createSignal<string | null>(null);
  const [errorMsg, setErrorMsg] = createSignal<string | null>(null);

  const sourceIds = createMemo(() => {
    const ids = new Set<string>();
    for (const h of hooks()) ids.add(h.id);
    for (const item of hookInbox()) ids.add(item.hookId);
    return Array.from(ids);
  });

  const filtered = createMemo(() => {
    const src = sourceFilter();
    const st = statusFilter();
    const q = query().trim().toLowerCase();
    return hookInbox().filter((item) => {
      if (src !== 'all' && item.hookId !== src) return false;
      if (st !== 'all' && item.status !== st) return false;
      if (!q) return true;
      return (
        item.title.toLowerCase().includes(q) ||
        (item.sender ?? '').toLowerCase().includes(q) ||
        item.body.toLowerCase().includes(q) ||
        item.hookId.toLowerCase().includes(q)
      );
    });
  });

  let prevFocusedId: string | null = null;
  createEffect(() => {
    const list = filtered();
    const cur = focusedInboxId();
    const focusChanged = cur !== prevFocusedId;
    prevFocusedId = cur;

    if (focusChanged && cur && !list.some((i) => i.id === cur)) {
      const hiddenItem = hookInbox().find((i) => i.id === cur);
      if (hiddenItem) {
        if (statusFilter() !== 'all' && hiddenItem.status !== statusFilter()) {
          setStatusFilter('all');
          return;
        }
        if (sourceFilter() !== 'all' && hiddenItem.hookId !== sourceFilter()) {
          setSourceFilter('all');
          return;
        }
        if (query().trim() !== '') {
          setQuery('');
          return;
        }
      }
    }

    if (list.length > 0 && (!cur || !list.some((i) => i.id === cur))) {
      prevFocusedId = list[0].id;
      setFocusedInboxId(list[0].id);
    } else if (list.length === 0 && cur !== null) {
      prevFocusedId = null;
      setFocusedInboxId(null);
    }
  });

  const selected = createMemo<ConnectorInboxItem | undefined>(() =>
    filtered().find((i) => i.id === focusedInboxId()),
  );

  createEffect(() => {
    const sel = selected();
    if (!sel) {
      setCwdOverride('');
      return;
    }
    const hk = hooks().find((h) => h.id === sel.hookId);
    setCwdOverride(hk?.defaultCwd ?? '');
    setErrorMsg(null);
  });

  const activeSession = createMemo(() =>
    activeAgents().find((a) => a.id === activeAgentId()),
  );

  const linkedActiveAgent = createMemo(() => {
    const sel = selected();
    if (!sel?.agentId) return undefined;
    return activeAgents().find((a) => a.id === sel.agentId);
  });

  const runDispatch = async (
    item: ConnectorInboxItem,
    opts?: { cwd?: string; agentId?: string },
  ) => {
    setBusyId(item.id);
    setErrorMsg(null);
    try {
      const updated = await dispatchInboxItem(item.id, opts);
      if (updated.agentId) {
        selectAgent(updated.agentId);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to dispatch hook item',
      );
    } finally {
      setBusyId(null);
    }
  };

  const runDismiss = async (itemId: string) => {
    setBusyId(itemId);
    setErrorMsg(null);
    try {
      await updateInboxStatus(itemId, 'dismissed');
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to dismiss hook item',
      );
    } finally {
      setBusyId(null);
    }
  };

  const runDelete = async (itemId: string) => {
    setBusyId(itemId);
    setErrorMsg(null);
    try {
      await deleteInboxItem(itemId);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to delete hook item',
      );
    } finally {
      setBusyId(null);
    }
  };

  return (
    <div class="flex h-full flex-col overflow-hidden">
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2 shrink-0 bg-surface/40">
        <div class="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={() => setSourceFilter('all')}
            class={`rounded-md px-2 py-0.5 text-xs transition cursor-pointer ${
              sourceFilter() === 'all'
                ? 'bg-surface-2 text-fg font-medium border border-border-strong'
                : 'text-fg-muted hover:text-fg'
            }`}
          >
            All
          </button>
          <For each={sourceIds()}>
            {(id) => {
              const unread = () =>
                hookInbox().filter(
                  (i) => i.hookId === id && i.status === 'open',
                ).length;
              return (
                <button
                  type="button"
                  onClick={() => setSourceFilter(id)}
                  class={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 font-mono-code text-[11px] transition cursor-pointer ${
                    sourceFilter() === id
                      ? 'bg-surface-2 text-fg font-medium border border-border-strong'
                      : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  <span>{id}</span>
                  <Show when={unread() > 0}>
                    <span class="rounded-full bg-accent/15 px-1 text-[10px] text-accent tabular-nums">
                      {unread()}
                    </span>
                  </Show>
                </button>
              );
            }}
          </For>
        </div>

        <div class="flex items-center gap-2">
          <div class="inline-flex rounded-md border border-border bg-surface p-0.5 text-2xs">
            <For each={STATUS_FILTERS}>
              {(tab) => (
                <button
                  type="button"
                  onClick={() => setStatusFilter(tab.id)}
                  class={`rounded px-2 py-0.5 transition cursor-pointer ${
                    statusFilter() === tab.id
                      ? 'bg-surface-2 text-fg font-medium'
                      : 'text-fg-subtle hover:text-fg-muted'
                  }`}
                >
                  {tab.label}
                </button>
              )}
            </For>
          </div>
          <input
            type="search"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            placeholder="Filter…"
            class="h-6 w-36 rounded-md border border-border bg-canvas px-2 text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
          />
        </div>
      </div>

      <div class="flex flex-1 min-h-0 overflow-hidden">
        <div class="w-72 shrink-0 overflow-y-auto border-r border-border divide-y divide-border/50">
          <Show
            when={filtered().length > 0}
            fallback={
              <div class="px-4 py-8 text-center text-xs text-fg-subtle">
                No {statusFilter() === 'all' ? '' : `${statusFilter()} `}hook
                messages.
              </div>
            }
          >
            <For each={filtered()}>
              {(item) => {
                const isSel = () => focusedInboxId() === item.id;
                return (
                  <button
                    type="button"
                    onClick={() => setFocusedInboxId(item.id)}
                    class={`block w-full px-3.5 py-2.5 text-left transition cursor-pointer ${
                      isSel() ? 'bg-surface-2' : 'hover:bg-surface/60'
                    }`}
                  >
                    <div class="flex items-center justify-between gap-2 text-[11px]">
                      <span class="rounded border border-border bg-canvas px-1.5 py-px font-mono-code text-[10px] text-fg-muted">
                        {item.hookId}
                      </span>
                      <span class="text-fg-subtle tabular-nums">
                        {formatRelativeTime(item.receivedAt)}
                      </span>
                    </div>
                    <p class="mt-1 truncate text-xs font-medium text-fg">
                      {item.title}
                    </p>
                    <div class="mt-0.5 flex items-center justify-between gap-2 text-[11px] text-fg-subtle">
                      <span class="truncate">
                        {item.sender || item.externalId || 'External event'}
                      </span>
                      <Show when={item.agentId}>
                        <span class="shrink-0 text-[10px] text-accent">
                          → session
                        </span>
                      </Show>
                    </div>
                  </button>
                );
              }}
            </For>
          </Show>
        </div>

        <HookInboxDetail
          item={selected()}
          cwdOverride={cwdOverride()}
          onCwdInput={setCwdOverride}
          busy={Boolean(selected() && busyId() === selected()!.id)}
          errorMsg={errorMsg()}
          linkedActiveAgent={linkedActiveAgent()}
          activeSession={activeSession()}
          onDispatch={(item, opts) => void runDispatch(item, opts)}
          onDismiss={(itemId) => void runDismiss(itemId)}
          onDelete={(itemId) => void runDelete(itemId)}
          onSelectAgent={selectAgent}
        />
      </div>
    </div>
  );
}
