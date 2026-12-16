import { For, Show, createEffect, createMemo, createSignal, onCleanup } from 'solid-js';
import { api, isMockMode } from '../lib/api';
import { fileBaseName } from '../lib/format';
import {
  activeAgent,
  activeAgents,
  getAgentPlan,
  newAgentModalOpen,
  newAgentParentId,
  setNewAgentModalOpen,
  setNewAgentParentId,
  spawnAgent,
} from '../store/harborStore';
import type {
  AgentPlan,
  CreateTargetInput,
  DirBrowseResponse,
  DirInfo,
  PermissionMode,
  TargetKind,
} from '../types';
import { TargetKindIcon } from './AgentMeta';
import {
  IconAlertCircle,
  IconArrowUp,
  IconCheck,
  IconCornerDownRight,
  IconFolder,
  IconGitBranch,
  IconPlus,
  IconX,
} from './Icons';

interface ExtraDirRow {
  key: number;
  path: string;
  info: DirInfo | null;
  checking: boolean;
}

const PERMISSION_MODES: {
  id: PermissionMode;
  label: string;
  hint: string;
}[] = [
  { id: 'manual', label: 'Ask', hint: 'Confirm edits & commands' },
  { id: 'plan', label: 'Plan', hint: 'Read-only planning first' },
  { id: 'auto', label: 'Auto-edit', hint: 'Apply file edits automatically' },
];

function dirInfoKind(info: DirInfo | null | undefined): TargetKind {
  if (!info) return 'folder';
  if (info.isWorktree) return 'worktree';
  if (info.isGitRepo) return 'repo';
  return 'folder';
}

function dirInfoToTarget(path: string, info: DirInfo | null): CreateTargetInput {
  return {
    name: info?.name || fileBaseName(path) || 'target',
    path,
    kind: dirInfoKind(info),
    branch: info?.branch,
  };
}

function formatParentPlanContext(parentName: string, plan: AgentPlan): string {
  const lines: string[] = [
    `[Parent context from "${parentName}"]`,
    `Plan: ${plan.title} (v${plan.version}, ${plan.status})`,
  ];
  if (plan.summary?.trim()) {
    lines.push(`Summary: ${plan.summary.trim()}`);
  }
  if (plan.steps.length > 0) {
    lines.push('Steps:');
    for (const s of plan.steps) {
      lines.push(`- [${s.status}] ${s.title}`);
    }
  }
  return lines.join('\n');
}

export function NewAgentModal() {
  let cwdInputRef: HTMLInputElement | undefined;
  let nextRowKey = 1;
  let primaryInspectTimer: number | undefined;
  let browseSeq = 0;
  let primaryInspectSeq = 0;
  const extraInspectTimers = new Map<number, number>();
  const extraInspectSeqs = new Map<number, number>();

  const [cwd, setCwd] = createSignal('');
  const [homeDir, setHomeDir] = createSignal('');
  const [currentInfo, setCurrentInfo] = createSignal<DirInfo | null>(null);
  const [inspectingCwd, setInspectingCwd] = createSignal(false);

  const [recentDirs, setRecentDirs] = createSignal<DirInfo[]>([]);
  const [browserOpen, setBrowserOpen] = createSignal(false);
  const [browserTarget, setBrowserTarget] = createSignal<'primary' | number>(
    'primary',
  );
  const [browseData, setBrowseData] = createSignal<DirBrowseResponse | null>(
    null,
  );
  const [browseFilter, setBrowseFilter] = createSignal('');
  const [browsing, setBrowsing] = createSignal(false);
  const [browseError, setBrowseError] = createSignal<string | null>(null);

  const [sessionName, setSessionName] = createSignal('');
  const [permissionMode, setPermissionMode] =
    createSignal<PermissionMode>('manual');
  const [modelName, setModelName] = createSignal('');
  const [commandName, setCommandName] = createSignal<'claude' | 'bash'>('claude');
  const [extraDirs, setExtraDirs] = createSignal<ExtraDirRow[]>([]);
  const [linkedParentId, setLinkedParentId] = createSignal<string | null>(null);
  const [includeParentPlan, setIncludeParentPlan] = createSignal(true);
  const [initialPrompt, setInitialPrompt] = createSignal('');
  const [submitting, setSubmitting] = createSignal(false);
  const [submitError, setSubmitError] = createSignal<string | null>(null);

  const linkedParent = createMemo(() => {
    const pid = linkedParentId();
    if (!pid) return undefined;
    return activeAgents().find((a) => a.id === pid);
  });

  const parentPlan = createMemo(() => {
    const p = linkedParent();
    return p ? getAgentPlan(p.id) : null;
  });

  function clearPendingTimers() {
    if (primaryInspectTimer !== undefined) {
      window.clearTimeout(primaryInspectTimer);
      primaryInspectTimer = undefined;
    }
    for (const timer of extraInspectTimers.values()) {
      window.clearTimeout(timer);
    }
    extraInspectTimers.clear();
  }

  onCleanup(clearPendingTimers);

  async function loadBrowse(
    path?: string,
    opts?: { applyPrimary?: boolean; syncCwdIfEmpty?: boolean },
  ) {
    const seq = ++browseSeq;
    setBrowsing(true);
    setBrowseError(null);
    try {
      const res = await api.browseDirs(path);
      if (seq !== browseSeq) return;
      setHomeDir(res.homeDir);
      setRecentDirs(res.recent);
      setBrowseData(res);
      setBrowseFilter('');
      if (opts?.syncCwdIfEmpty && !cwd().trim()) {
        const seed = res.recent[0]?.path || res.homeDir;
        setCwd(seed);
        if (seed === res.current.path) {
          setCurrentInfo(res.current);
        } else {
          void inspectPrimaryNow(seed);
        }
      } else if (opts?.applyPrimary) {
        setCurrentInfo(res.current);
      }
    } catch (err) {
      if (seq !== browseSeq) return;
      setBrowseError(
        err instanceof Error ? err.message : 'Failed to list directories',
      );
    } finally {
      if (seq === browseSeq) {
        setBrowsing(false);
      }
    }
  }

  async function inspectPrimaryNow(path: string) {
    const trimmed = path.trim();
    if (!trimmed) {
      primaryInspectSeq++;
      setCurrentInfo(null);
      setInspectingCwd(false);
      return;
    }
    const seq = ++primaryInspectSeq;
    setInspectingCwd(true);
    try {
      const res = await api.browseDirs(trimmed);
      if (seq !== primaryInspectSeq) return;
      setHomeDir(res.homeDir);
      setRecentDirs(res.recent);
      setCurrentInfo(res.current);
      if (browserOpen() && browserTarget() === 'primary') {
        setBrowseData(res);
        setBrowseFilter('');
      }
    } catch {
      if (seq !== primaryInspectSeq) return;
      setCurrentInfo(null);
    } finally {
      if (seq === primaryInspectSeq) {
        setInspectingCwd(false);
      }
    }
  }

  function handleCwdInput(next: string) {
    setCwd(next);
    setSubmitError(null);
    if (primaryInspectTimer !== undefined) {
      window.clearTimeout(primaryInspectTimer);
    }
    const trimmed = next.trim();
    if (!trimmed) {
      setCurrentInfo(null);
      setInspectingCwd(false);
      return;
    }
    setInspectingCwd(true);
    primaryInspectTimer = window.setTimeout(() => {
      primaryInspectTimer = undefined;
      void inspectPrimaryNow(trimmed);
    }, 180);
  }

  function applyPrimaryDir(dirPath: string, knownInfo?: DirInfo) {
    if (primaryInspectTimer !== undefined) {
      window.clearTimeout(primaryInspectTimer);
      primaryInspectTimer = undefined;
    }
    setCwd(dirPath);
    setSubmitError(null);
    if (knownInfo) {
      setCurrentInfo(knownInfo);
      setInspectingCwd(false);
    }
    if (browserOpen() && browserTarget() === 'primary') {
      void loadBrowse(dirPath, { applyPrimary: !knownInfo });
    } else if (!knownInfo) {
      void inspectPrimaryNow(dirPath);
    }
  }

  async function inspectExtraRowNow(key: number, path: string) {
    const trimmed = path.trim();
    const seq = (extraInspectSeqs.get(key) ?? 0) + 1;
    extraInspectSeqs.set(key, seq);

    if (!trimmed) {
      setExtraDirs((rows) =>
        rows.map((r) => (r.key === key ? { ...r, info: null, checking: false } : r)),
      );
      return;
    }

    setExtraDirs((rows) =>
      rows.map((r) => (r.key === key ? { ...r, checking: true } : r)),
    );
    try {
      const res = await api.browseDirs(trimmed);
      if (extraInspectSeqs.get(key) !== seq) return;
      setExtraDirs((rows) =>
        rows.map((r) =>
          r.key === key ? { ...r, info: res.current, checking: false } : r,
        ),
      );
    } catch {
      if (extraInspectSeqs.get(key) !== seq) return;
      setExtraDirs((rows) =>
        rows.map((r) => (r.key === key ? { ...r, info: null, checking: false } : r)),
      );
    }
  }

  function handleExtraPathInput(key: number, nextPath: string) {
    setSubmitError(null);
    setExtraDirs((rows) =>
      rows.map((r) => (r.key === key ? { ...r, path: nextPath } : r)),
    );
    const existingTimer = extraInspectTimers.get(key);
    if (existingTimer !== undefined) {
      window.clearTimeout(existingTimer);
    }
    const timer = window.setTimeout(() => {
      extraInspectTimers.delete(key);
      void inspectExtraRowNow(key, nextPath);
    }, 180);
    extraInspectTimers.set(key, timer);
  }

  function openBrowserFor(target: 'primary' | number) {
    if (browserOpen() && browserTarget() === target) {
      setBrowserOpen(false);
      return;
    }
    setBrowserTarget(target);
    setBrowserOpen(true);
    const targetPath =
      target === 'primary'
        ? cwd().trim()
        : extraDirs().find((r) => r.key === target)?.path.trim() ||
          cwd().trim();
    void loadBrowse(targetPath || undefined);
  }

  function handleBrowserEntryClick(entry: DirInfo) {
    const target = browserTarget();
    if (target === 'primary') {
      applyPrimaryDir(entry.path, entry);
      return;
    }
    setExtraDirs((rows) =>
      rows.map((r) =>
        r.key === target ? { ...r, path: entry.path, info: entry, checking: false } : r,
      ),
    );
    void loadBrowse(entry.path);
  }

  function addExtraDir() {
    const key = nextRowKey++;
    setExtraDirs((rows) => [
      ...rows,
      { key, path: '', info: null, checking: false },
    ]);
  }

  function removeExtraDir(key: number) {
    const timer = extraInspectTimers.get(key);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      extraInspectTimers.delete(key);
    }
    extraInspectSeqs.delete(key);
    if (browserTarget() === key) {
      setBrowserTarget('primary');
    }
    setExtraDirs((rows) => rows.filter((r) => r.key !== key));
  }

  createEffect(() => {
    if (!newAgentModalOpen()) {
      clearPendingTimers();
      return;
    }

    const reqParentId = newAgentParentId();
    const rawParent = reqParentId
      ? activeAgents().find((a) => a.id === reqParentId)
      : undefined;
    const resolvedParent = rawParent?.parentId
      ? activeAgents().find((a) => a.id === rawParent.parentId) ?? rawParent
      : rawParent;
    setLinkedParentId(resolvedParent?.id ?? null);

    const seedCwd = resolvedParent?.cwd ?? activeAgent()?.cwd ?? '';
    setCwd(seedCwd);
    setCurrentInfo(null);
    setInspectingCwd(Boolean(seedCwd));
    setBrowserOpen(false);
    setBrowserTarget('primary');
    setBrowseFilter('');
    setBrowseError(null);
    setSessionName('');
    setPermissionMode('manual');
    setModelName('');
    setCommandName('claude');

    const inheritedExtras: ExtraDirRow[] = resolvedParent
      ? resolvedParent.targets
          .filter((t) => t.path && t.path !== seedCwd)
          .map((t) => ({
            key: nextRowKey++,
            path: t.path,
            info: {
              path: t.path,
              name: t.name,
              exists: true,
              isDir: true,
              isGitRepo: t.kind === 'repo' || t.kind === 'worktree',
              isWorktree: t.kind === 'worktree',
              branch: t.branch,
            },
            checking: false,
          }))
      : [];
    setExtraDirs(inheritedExtras);
    setIncludeParentPlan(
      Boolean(resolvedParent && getAgentPlan(resolvedParent.id)),
    );
    setInitialPrompt('');
    setSubmitError(null);
    setSubmitting(false);

    void loadBrowse(seedCwd || undefined, {
      applyPrimary: Boolean(seedCwd),
      syncCwdIfEmpty: !seedCwd,
    });
    queueMicrotask(() => cwdInputRef?.focus());
  });

  const filteredEntries = createMemo(() => {
    const entries = browseData()?.entries ?? [];
    const q = browseFilter().trim().toLowerCase();
    if (!q) return entries;
    return entries.filter((entry) => entry.name.toLowerCase().includes(q));
  });

  const namePlaceholder = createMemo(
    () => fileBaseName(cwd().trim()) || 'session',
  );

  const activeModeHint = createMemo(
    () =>
      PERMISSION_MODES.find((m) => m.id === permissionMode())?.hint ?? '',
  );

  const invalidExtraRow = createMemo(() => {
    if (isMockMode()) return false;
    return extraDirs().some(
      (row) => row.path.trim() !== '' && row.info && (!row.info.exists || !row.info.isDir),
    );
  });

  const canSubmit = createMemo(() => {
    if (submitting()) return false;
    const trimmedCwd = cwd().trim();
    if (!trimmedCwd) return false;
    if (!isMockMode()) {
      const info = currentInfo();
      if (info && (!info.exists || !info.isDir)) return false;
      if (invalidExtraRow()) return false;
    }
    return true;
  });

  function close() {
    if (submitting()) return;
    setNewAgentModalOpen(false);
    setNewAgentParentId(null);
  }

  async function handleSubmit(e?: SubmitEvent) {
    e?.preventDefault();
    if (!canSubmit()) return;

    const trimmedCwd = cwd().trim();
    const extraTargets = extraDirs()
      .map((row) => ({ ...row, path: row.path.trim() }))
      .filter((row) => row.path.length > 0 && row.path !== trimmedCwd)
      .map((row) => dirInfoToTarget(row.path, row.info));

    const targets: CreateTargetInput[] =
      extraTargets.length > 0
        ? [dirInfoToTarget(trimmedCwd, currentInfo()), ...extraTargets]
        : [];

    const parent = linkedParent();
    const plan = parentPlan();
    const userPrompt = initialPrompt().trim();
    const contextPrefix =
      parent && plan && includeParentPlan()
        ? formatParentPlanContext(parent.name, plan)
        : '';
    const finalPrompt =
      contextPrefix && userPrompt
        ? `${contextPrefix}\n\nTask:\n${userPrompt}`
        : contextPrefix || userPrompt || undefined;

    setSubmitting(true);
    setSubmitError(null);
    try {
      await spawnAgent({
        parentId: parent?.id || undefined,
        name: sessionName().trim(),
        cwd: trimmedCwd,
        command: commandName() !== 'claude' ? commandName() : undefined,
        model: commandName() === 'claude' && modelName() ? modelName() : undefined,
        targets,
        permissionMode: permissionMode(),
        initialPrompt: finalPrompt,
      });
      setNewAgentModalOpen(false);
      setNewAgentParentId(null);
    } catch (err) {
      setSubmitError(
        err instanceof Error ? err.message : 'Failed to launch session',
      );
    } finally {
      setSubmitting(false);
    }
  }

  function handleModalKeyDown(e: KeyboardEvent) {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
      e.preventDefault();
      void handleSubmit();
    }
  }

  return (
    <Show when={newAgentModalOpen()}>
      <div
        class="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget) close();
        }}
        onKeyDown={handleModalKeyDown}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-label="New session"
          class="flex max-h-[90vh] w-full max-w-lg flex-col overflow-hidden rounded border border-border-strong bg-surface shadow-2xl"
        >
          {/* Header */}
          <div class="flex shrink-0 items-center justify-between border-b border-border px-4 py-3">
            <div>
              <h2 class="text-md font-semibold text-fg">New Session</h2>
              <p class="text-xs text-fg-subtle">
                Pick a working directory, starting permissions, and optional task prompt
              </p>
            </div>
            <button
              type="button"
              onClick={close}
              class="rounded p-1 text-fg-subtle transition-colors hover:bg-surface-hover hover:text-fg"
              title="Close (Esc)"
            >
              <IconX class="h-4 w-4" />
            </button>
          </div>

          <form
            onSubmit={(e) => void handleSubmit(e)}
            class="flex-1 space-y-4 overflow-y-auto px-4 py-3.5"
          >
            {/* Linked parent session banner */}
            <Show when={linkedParent()}>
              {(parent) => (
                <div class="flex items-center justify-between gap-2 rounded border border-accent/40 bg-info-bg/40 px-2.5 py-1.5 text-xs">
                  <span class="flex items-center gap-1.5 min-w-0 text-fg-muted">
                    <IconCornerDownRight class="h-3.5 w-3.5 shrink-0 text-accent" />
                    <span class="shrink-0">Linked child of</span>
                    <span class="truncate font-semibold text-fg">
                      {parent().name}
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      setLinkedParentId(null);
                      setIncludeParentPlan(false);
                    }}
                    class="shrink-0 rounded px-1.5 py-0.5 text-2xs text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                    title="Create standalone session instead"
                  >
                    Unlink
                  </button>
                </div>
              )}
            </Show>

            {/* Working Directory */}
            <div>
              <div class="mb-1 flex items-center justify-between">
                <label class="text-xs font-medium text-fg-muted">
                  Working Directory
                </label>
                <Show when={homeDir() && cwd().trim() !== homeDir()}>
                  <button
                    type="button"
                    onClick={() => applyPrimaryDir(homeDir())}
                    class="text-xs text-fg-subtle transition-colors hover:text-fg"
                  >
                    Use home
                  </button>
                </Show>
              </div>

              <div class="flex items-center gap-1.5">
                <input
                  ref={cwdInputRef}
                  type="text"
                  value={cwd()}
                  onInput={(e) => handleCwdInput(e.currentTarget.value)}
                  placeholder={homeDir() || '/path/to/repo'}
                  class="h-8 min-w-0 flex-1 rounded border border-border-strong bg-bg px-2.5 font-mono text-xs text-fg outline-none focus:border-accent"
                />
                <button
                  type="button"
                  onClick={() => openBrowserFor('primary')}
                  class={`flex h-8 shrink-0 items-center gap-1.5 rounded border px-2.5 text-xs font-medium transition-colors ${
                    browserOpen() && browserTarget() === 'primary'
                      ? 'border-accent bg-accent-muted text-fg'
                      : 'border-border-strong bg-bg text-fg-muted hover:bg-surface-hover hover:text-fg'
                  }`}
                >
                  <IconFolder class="h-3.5 w-3.5" />
                  <span>Browse</span>
                </button>
              </div>

              {/* Live directory inspection */}
              <div class="mt-1.5 flex min-h-5 flex-wrap items-center gap-1.5 text-xs">
                <Show
                  when={currentInfo()}
                  fallback={
                    <Show when={inspectingCwd() && cwd().trim()}>
                      <span class="text-fg-subtle">Checking directory...</span>
                    </Show>
                  }
                >
                  {(info) => (
                    <Show
                      when={info().exists && info().isDir}
                      fallback={
                        <span class="inline-flex items-center gap-1 text-danger">
                          <IconAlertCircle class="h-3 w-3 shrink-0" />
                          <span>Directory not found</span>
                        </span>
                      }
                    >
                      <span class="inline-flex items-center gap-1 rounded border border-border bg-bg px-1.5 py-0.5 text-fg-muted">
                        <TargetKindIcon
                          kind={dirInfoKind(info())}
                          class="h-3 w-3 shrink-0 text-fg-subtle"
                        />
                        <span>
                          {info().isWorktree
                            ? 'worktree'
                            : info().isGitRepo
                              ? 'git repo'
                              : 'folder'}
                        </span>
                      </span>

                      <Show when={info().branch}>
                        <span class="inline-flex items-center gap-1 rounded border border-border bg-bg px-1.5 py-0.5 font-mono text-fg-muted">
                          <IconGitBranch class="h-3 w-3 shrink-0 text-fg-subtle" />
                          <span>{info().branch}</span>
                        </span>
                      </Show>

                      <Show when={info().protectedBranch}>
                        <span class="inline-flex items-center gap-1 rounded border border-warn-border bg-warn-bg px-1.5 py-0.5 text-warn">
                          <IconAlertCircle class="h-3 w-3 shrink-0" />
                          <span>Protected branch</span>
                        </span>
                      </Show>
                    </Show>
                  )}
                </Show>
              </div>

              {/* Recent directories */}
              <Show when={recentDirs().length > 0}>
                <div class="mt-2 flex items-center gap-1.5 overflow-x-auto pb-0.5">
                  <span class="shrink-0 text-2xs font-medium uppercase tracking-wider text-fg-subtle">
                    Recent
                  </span>
                  <For each={recentDirs().slice(0, 5)}>
                    {(dir) => {
                      const isSelected = () => cwd().trim() === dir.path;
                      return (
                        <button
                          type="button"
                          onClick={() => applyPrimaryDir(dir.path, dir)}
                          title={dir.path}
                          class={`inline-flex shrink-0 items-center gap-1 rounded border px-2 py-0.5 text-xs transition-colors ${
                            isSelected()
                              ? 'border-accent bg-accent-muted text-fg'
                              : 'border-border bg-bg text-fg-muted hover:border-border-strong hover:text-fg'
                          }`}
                        >
                          <TargetKindIcon
                            kind={dirInfoKind(dir)}
                            class="h-3 w-3 shrink-0 text-fg-subtle"
                          />
                          <span class="max-w-28 truncate">{dir.name}</span>
                          <Show when={dir.branch}>
                            <span class="max-w-20 truncate font-mono text-2xs text-fg-subtle">
                              {dir.branch}
                            </span>
                          </Show>
                        </button>
                      );
                    }}
                  </For>
                </div>
              </Show>

              {/* Inline Folder Browser */}
              <Show when={browserOpen()}>
                <div class="mt-2 overflow-hidden rounded border border-border-strong bg-bg">
                  <div class="flex items-center justify-between gap-2 border-b border-border bg-surface-raised px-2.5 py-1.5">
                    <div class="flex min-w-0 items-center gap-1.5">
                      <button
                        type="button"
                        disabled={
                          !browseData()?.parent ||
                          browseData()?.parent === browseData()?.browseDir
                        }
                        onClick={() => {
                          const parent = browseData()?.parent;
                          if (parent) void loadBrowse(parent);
                        }}
                        class="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-border bg-bg px-1.5 text-xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
                        title="Parent folder"
                      >
                        <IconArrowUp class="h-3 w-3" />
                        <span>Up</span>
                      </button>
                      <Show
                        when={
                          homeDir() && browseData()?.browseDir !== homeDir()
                        }
                      >
                        <button
                          type="button"
                          onClick={() => void loadBrowse(homeDir())}
                          class="h-6 shrink-0 rounded border border-border bg-bg px-1.5 text-xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                        >
                          Home
                        </button>
                      </Show>
                      <span
                        class="truncate font-mono text-xs text-fg-muted"
                        title={browseData()?.browseDir}
                      >
                        {browseData()?.browseDir ?? '...'}
                      </span>
                    </div>

                    <div class="flex shrink-0 items-center gap-1.5">
                      <Show when={browserTarget() !== 'primary'}>
                        <span class="rounded bg-accent-muted px-1.5 py-0.5 text-2xs text-fg">
                          Extra dir
                        </span>
                      </Show>
                      <button
                        type="button"
                        onClick={() => setBrowserOpen(false)}
                        class="rounded px-1.5 py-0.5 text-xs text-fg-subtle hover:bg-surface-hover hover:text-fg"
                      >
                        Done
                      </button>
                    </div>
                  </div>

                  <div class="border-b border-border px-2 py-1">
                    <input
                      type="text"
                      value={browseFilter()}
                      onInput={(e) => setBrowseFilter(e.currentTarget.value)}
                      placeholder="Filter subfolders..."
                      class="w-full bg-transparent text-xs text-fg outline-none placeholder:text-fg-subtle"
                    />
                  </div>

                  <Show when={browseError()}>
                    <div class="px-2.5 py-2 text-xs text-danger">
                      {browseError()}
                    </div>
                  </Show>

                  <div class="max-h-44 overflow-y-auto divide-y divide-border/60">
                    <Show
                      when={!browsing() || filteredEntries().length > 0}
                      fallback={
                        <div class="px-2.5 py-3 text-center text-xs text-fg-subtle">
                          Loading directories...
                        </div>
                      }
                    >
                      <For
                        each={filteredEntries()}
                        fallback={
                          <div class="px-2.5 py-3 text-center text-xs text-fg-subtle">
                            {browseFilter().trim()
                              ? 'No matching subfolders'
                              : 'No subfolders here'}
                          </div>
                        }
                      >
                        {(entry) => {
                          const isActive = () =>
                            browserTarget() === 'primary'
                              ? cwd().trim() === entry.path
                              : extraDirs().find((r) => r.key === browserTarget())
                                  ?.path.trim() === entry.path;
                          return (
                            <button
                              type="button"
                              onClick={() => handleBrowserEntryClick(entry)}
                              class={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition-colors ${
                                isActive()
                                  ? 'bg-accent-muted/70 text-fg'
                                  : 'text-fg-muted hover:bg-surface-hover hover:text-fg'
                              }`}
                            >
                              <span class="flex min-w-0 items-center gap-2">
                                <TargetKindIcon
                                  kind={dirInfoKind(entry)}
                                  class="h-3.5 w-3.5 shrink-0 text-fg-subtle"
                                />
                                <span class="truncate">{entry.name}</span>
                              </span>
                              <Show when={entry.branch}>
                                <span
                                  class={`shrink-0 font-mono text-2xs ${
                                    entry.protectedBranch
                                      ? 'text-warn'
                                      : 'text-fg-subtle'
                                  }`}
                                >
                                  {entry.branch}
                                </span>
                              </Show>
                            </button>
                          );
                        }}
                      </For>
                    </Show>
                  </div>
                </div>
              </Show>
            </div>

            {/* Session Name & Start Mode */}
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div class="sm:col-span-5">
                <label class="mb-1 block text-xs font-medium text-fg-muted">
                  Session Name{' '}
                  <span class="font-normal text-fg-subtle">(optional)</span>
                </label>
                <input
                  type="text"
                  value={sessionName()}
                  onInput={(e) => setSessionName(e.currentTarget.value)}
                  placeholder={namePlaceholder()}
                  class="h-8 w-full rounded border border-border-strong bg-bg px-2.5 text-xs text-fg outline-none focus:border-accent"
                />
              </div>

              <div class="sm:col-span-7">
                <div class="mb-1 flex items-center justify-between">
                  <label class="text-xs font-medium text-fg-muted">
                    Start Mode
                  </label>
                  <span class="text-2xs text-fg-subtle">
                    {activeModeHint()}
                  </span>
                </div>
                <div class="grid h-8 grid-cols-3 rounded border border-border-strong bg-bg p-0.5">
                  <For each={PERMISSION_MODES}>
                    {(mode) => {
                      const active = () => permissionMode() === mode.id;
                      return (
                        <button
                          type="button"
                          onClick={() => setPermissionMode(mode.id)}
                          title={mode.hint}
                          class={`flex items-center justify-center gap-1 rounded-sm text-xs font-medium transition-colors ${
                            active()
                              ? 'bg-accent text-white'
                              : 'text-fg-muted hover:text-fg'
                          }`}
                        >
                          <Show when={active()}>
                            <IconCheck class="h-3 w-3 shrink-0" />
                          </Show>
                          <span>{mode.label}</span>
                        </button>
                      );
                    }}
                  </For>
                </div>
              </div>
            </div>

            {/* CLI & Model Options */}
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-12">
              <div class="sm:col-span-5">
                <label class="mb-1 block text-xs font-medium text-fg-muted">
                  Runtime CLI
                </label>
                <div class="grid h-8 grid-cols-2 rounded border border-border-strong bg-bg p-0.5">
                  {(['claude', 'bash'] as const).map((cli) => (
                    <button
                      type="button"
                      onClick={() => setCommandName(cli)}
                      class={`rounded-sm font-mono-code text-xs font-medium transition-colors ${
                        commandName() === cli
                          ? 'bg-surface-2 text-fg'
                          : 'text-fg-muted hover:text-fg'
                      }`}
                    >
                      {cli}
                    </button>
                  ))}
                </div>
              </div>

              <Show when={commandName() === 'claude'}>
                <div class="sm:col-span-7">
                  <label class="mb-1 block text-xs font-medium text-fg-muted">
                    Claude Model
                  </label>
                  <div class="grid h-8 grid-cols-4 rounded border border-border-strong bg-bg p-0.5">
                    {(
                      [
                        { id: '', label: 'Default' },
                        { id: 'sonnet', label: 'Sonnet' },
                        { id: 'opus', label: 'Opus' },
                        { id: 'haiku', label: 'Haiku' },
                      ] as const
                    ).map((opt) => (
                      <button
                        type="button"
                        onClick={() => setModelName(opt.id)}
                        class={`rounded-sm text-xs font-medium transition-colors ${
                          modelName() === opt.id
                            ? 'bg-surface-2 text-fg'
                            : 'text-fg-muted hover:text-fg'
                        }`}
                      >
                        {opt.label}
                      </button>
                    ))}
                  </div>
                </div>
              </Show>
            </div>

            {/* Extra Directories (--add-dir) */}
            <div>
              <Show
                when={extraDirs().length > 0}
                fallback={
                  <button
                    type="button"
                    onClick={addExtraDir}
                    class="inline-flex items-center gap-1 text-xs text-fg-subtle transition-colors hover:text-fg"
                  >
                    <IconPlus class="h-3 w-3" />
                    <span>Add extra directory (--add-dir)</span>
                  </button>
                }
              >
                <div class="mb-1.5 flex items-center justify-between">
                  <span class="text-xs font-medium text-fg-muted">
                    Extra Directories{' '}
                    <span class="font-mono text-2xs font-normal text-fg-subtle">
                      (--add-dir)
                    </span>
                  </span>
                  <button
                    type="button"
                    onClick={addExtraDir}
                    class="inline-flex items-center gap-1 rounded border border-border bg-bg px-2 py-0.5 text-xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
                  >
                    <IconPlus class="h-3 w-3" />
                    <span>Add</span>
                  </button>
                </div>

                <div class="space-y-2">
                  <For each={extraDirs()}>
                    {(row) => (
                      <div class="space-y-1">
                        <div class="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={row.path}
                            onInput={(e) =>
                              handleExtraPathInput(row.key, e.currentTarget.value)
                            }
                            placeholder="/path/to/additional/repo"
                            class="h-7 min-w-0 flex-1 rounded border border-border-strong bg-bg px-2 font-mono text-xs text-fg outline-none focus:border-accent"
                          />
                          <button
                            type="button"
                            onClick={() => openBrowserFor(row.key)}
                            class={`flex h-7 shrink-0 items-center gap-1 rounded border px-2 text-xs transition-colors ${
                              browserOpen() && browserTarget() === row.key
                                ? 'border-accent bg-accent-muted text-fg'
                                : 'border-border-strong bg-bg text-fg-muted hover:bg-surface-hover hover:text-fg'
                            }`}
                          >
                            <IconFolder class="h-3 w-3" />
                            <span>Browse</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => removeExtraDir(row.key)}
                            class="flex h-7 w-7 shrink-0 items-center justify-center rounded border border-border bg-bg text-fg-subtle transition-colors hover:border-danger-border hover:text-danger"
                            title="Remove directory"
                          >
                            <IconX class="h-3 w-3" />
                          </button>
                        </div>

                        <Show when={row.path.trim()}>
                          <div class="flex items-center gap-1.5 pl-0.5 text-2xs">
                            <Show
                              when={row.info}
                              fallback={
                                <Show when={row.checking}>
                                  <span class="text-fg-subtle">Checking...</span>
                                </Show>
                              }
                            >
                              {(info) => (
                                <Show
                                  when={info().exists && info().isDir}
                                  fallback={
                                    <span class="text-danger">
                                      Directory not found
                                    </span>
                                  }
                                >
                                  <span class="inline-flex items-center gap-1 text-fg-subtle">
                                    <TargetKindIcon
                                      kind={dirInfoKind(info())}
                                      class="h-2.5 w-2.5"
                                    />
                                    <span>
                                      {info().isWorktree
                                        ? 'worktree'
                                        : info().isGitRepo
                                          ? 'repo'
                                          : 'folder'}
                                    </span>
                                    <Show when={info().branch}>
                                      <span class="font-mono">
                                        · {info().branch}
                                      </span>
                                    </Show>
                                  </span>
                                </Show>
                              )}
                            </Show>
                          </div>
                        </Show>
                      </div>
                    )}
                  </For>
                </div>
              </Show>
            </div>

            {/* Initial Prompt */}
            <div class="space-y-1.5">
              <Show when={linkedParent() && parentPlan()}>
                <label class="flex items-start gap-2 rounded border border-border bg-bg px-2.5 py-1.5 text-xs cursor-pointer hover:border-border-strong transition-colors">
                  <input
                    type="checkbox"
                    checked={includeParentPlan()}
                    onChange={(e) => setIncludeParentPlan(e.currentTarget.checked)}
                    class="mt-0.5 rounded border-border-strong bg-canvas accent-accent cursor-pointer shrink-0"
                  />
                  <span class="min-w-0 flex-1">
                    <span class="block font-medium text-fg-muted">
                      Include parent plan context
                    </span>
                    <span class="block truncate text-2xs text-fg-subtle">
                      {parentPlan()!.title} ({parentPlan()!.steps.length} steps)
                    </span>
                  </span>
                </label>
              </Show>

              <label class="mb-1 block text-xs font-medium text-fg-muted">
                Initial Prompt{' '}
                <span class="font-normal text-fg-subtle">(optional)</span>
              </label>
              <textarea
                rows={2}
                value={initialPrompt()}
                onInput={(e) => setInitialPrompt(e.currentTarget.value)}
                placeholder="Describe the first task for Claude..."
                class="w-full resize-none rounded border border-border-strong bg-bg px-2.5 py-2 text-sm text-fg outline-none placeholder:text-fg-subtle focus:border-accent"
              />
            </div>

            {/* Submit error */}
            <Show when={submitError()}>
              <div class="flex items-center gap-2 rounded border border-danger-border bg-danger-bg px-2.5 py-1.5 text-xs text-danger">
                <IconAlertCircle class="h-3.5 w-3.5 shrink-0" />
                <span>{submitError()}</span>
              </div>
            </Show>

            {/* Footer */}
            <div class="flex items-center justify-between border-t border-border pt-3">
              <span class="text-2xs text-fg-subtle">
                Ctrl+Enter to launch
              </span>
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  onClick={close}
                  disabled={submitting()}
                  class="rounded border border-border-strong bg-bg px-3 py-1.5 text-xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!canSubmit()}
                  class="rounded bg-accent px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-accent-hover disabled:cursor-not-allowed disabled:opacity-40"
                >
                  {submitting() ? 'Launching...' : 'Launch Session'}
                </button>
              </div>
            </div>
          </form>
        </div>
      </div>
    </Show>
  );
}
