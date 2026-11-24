import { createEffect, createSignal, For, onCleanup, Show } from 'solid-js';
import { slugify } from '../lib/format';
import type { CreateTargetInput, TargetKind } from '../types';
import {
  newAgentModalOpen,
  setNewAgentModalOpen,
  spawnAgent,
} from '../store/harborStore';
import { IconPlus, IconTrash, IconX } from './Icons';

interface DraftTargetRow extends CreateTargetInput {
  key: string;
}

function makeTargetRow(kind: TargetKind = 'worktree'): DraftTargetRow {
  return {
    key: `row-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    kind,
    name: '',
    path: '',
    branch: kind === 'folder' ? undefined : '',
    baseBranch: kind === 'folder' ? undefined : 'main',
  };
}

export function NewAgentModal() {
  const [name, setName] = createSignal('');
  const [cwd, setCwd] = createSignal('');
  const [cwdEdited, setCwdEdited] = createSignal(false);
  const [targets, setTargets] = createSignal<DraftTargetRow[]>([
    makeTargetRow('worktree'),
  ]);
  const [initialPrompt, setInitialPrompt] = createSignal('');
  const [submitting, setSubmitting] = createSignal(false);

  let nameInputRef: HTMLInputElement | undefined;

  createEffect(() => {
    if (newAgentModalOpen()) {
      setName('');
      setCwd('');
      setCwdEdited(false);
      setTargets([makeTargetRow('worktree')]);
      setInitialPrompt('');
      queueMicrotask(() => nameInputRef?.focus());
    }
  });

  createEffect(() => {
    if (!newAgentModalOpen()) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setNewAgentModalOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => window.removeEventListener('keydown', onKeyDown));
  });

  const handleNameInput = (value: string) => {
    setName(value);
    const slug = slugify(value);
    if (!cwdEdited()) {
      setCwd(slug ? `/Users/dev/work/.harbor/worktrees/${slug}` : '');
    }
    setTargets((prev) =>
      prev.map((row, idx) => {
        if (idx !== 0) return row;
        return {
          ...row,
          name: row.name || slug,
          branch:
            row.kind === 'folder'
              ? undefined
              : row.branch || (slug ? `agent/${slug}` : ''),
        };
      }),
    );
  };

  const updateTargetRow = (
    key: string,
    patch: Partial<DraftTargetRow>,
  ) => {
    setTargets((prev) =>
      prev.map((row) => (row.key === key ? { ...row, ...patch } : row)),
    );
  };

  const addTargetRow = () => {
    setTargets((prev) => [...prev, makeTargetRow('repo')]);
  };

  const removeTargetRow = (key: string) => {
    setTargets((prev) =>
      prev.length > 1 ? prev.filter((r) => r.key !== key) : prev,
    );
  };

  const handleSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    if (!name().trim() || submitting()) return;
    setSubmitting(true);
    try {
      const slug = slugify(name());
      const cleanedTargets: CreateTargetInput[] = targets().map((t, idx) => ({
        kind: t.kind,
        name: t.name.trim() || (idx === 0 ? slug : `target-${idx + 1}`),
        path: t.path.trim() || (idx === 0 ? cwd().trim() : ''),
        branch: t.kind === 'folder' ? undefined : t.branch?.trim() || undefined,
        baseBranch:
          t.kind === 'folder' ? undefined : t.baseBranch?.trim() || 'main',
      }));

      await spawnAgent({
        name: name().trim(),
        cwd: cwd().trim() || cleanedTargets[0]?.path || '',
        targets: cleanedTargets,
        initialPrompt: initialPrompt().trim() || undefined,
      });
      setNewAgentModalOpen(false);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Show when={newAgentModalOpen()}>
      <div
        class="fixed inset-0 z-50 flex items-center justify-center bg-overlay p-4"
        onClick={(e) => {
          if (e.target === e.currentTarget) setNewAgentModalOpen(false);
        }}
      >
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="spawn-agent-title"
          class="w-full max-w-lg max-h-[90vh] overflow-y-auto rounded-lg border border-border-strong bg-surface shadow-2xl"
        >
          <div class="flex items-center justify-between border-b border-border px-4 py-3">
            <div>
              <h2 id="spawn-agent-title" class="text-sm font-semibold text-fg">
                Spawn Agent
              </h2>
              <p class="text-[11px] text-fg-subtle">
                Attach one or more worktrees, repos, or folders (--add-dir).
              </p>
            </div>
            <button
              type="button"
              aria-label="Close modal"
              onClick={() => setNewAgentModalOpen(false)}
              class="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-fg cursor-pointer"
            >
              <IconX class="h-3.5 w-3.5" />
            </button>
          </div>

          <form onSubmit={handleSubmit} class="space-y-4 p-4">
            <div class="grid grid-cols-2 gap-3">
              <div>
                <label
                  for="spawn-agent-name"
                  class="block text-xs font-medium text-fg-muted mb-1"
                >
                  Session Name
                </label>
                <input
                  id="spawn-agent-name"
                  ref={nameInputRef}
                  type="text"
                  required
                  placeholder="e.g. auth-refresh"
                  value={name()}
                  onInput={(e) => handleNameInput(e.currentTarget.value)}
                  class="w-full rounded border border-border bg-canvas px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                />
              </div>

              <div>
                <label
                  for="spawn-agent-cwd"
                  class="block text-xs font-medium text-fg-muted mb-1"
                >
                  Primary Working Dir
                </label>
                <input
                  id="spawn-agent-cwd"
                  type="text"
                  placeholder="/path/to/primary"
                  value={cwd()}
                  onInput={(e) => {
                    setCwdEdited(true);
                    setCwd(e.currentTarget.value);
                  }}
                  class="w-full rounded border border-border bg-canvas px-2.5 py-1.5 font-mono-code text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                />
              </div>
            </div>

            {/* Attached Targets */}
            <div class="space-y-2">
              <div class="flex items-center justify-between">
                <span class="text-xs font-medium text-fg-muted">
                  Attached Targets ({targets().length})
                </span>
                <button
                  type="button"
                  onClick={addTargetRow}
                  class="inline-flex items-center gap-1 rounded border border-border bg-surface-2 hover:border-border-strong px-2 py-0.5 text-[11px] text-fg cursor-pointer"
                >
                  <IconPlus class="h-3 w-3" />
                  <span>Add repo / folder</span>
                </button>
              </div>

              <div class="space-y-2">
                <For each={targets()}>
                  {(row) => (
                    <div class="rounded border border-border bg-canvas p-2.5 space-y-2">
                      <div class="flex items-center gap-2">
                        <select
                          aria-label="Target kind"
                          value={row.kind}
                          onChange={(e) => {
                            const kind = e.currentTarget.value as TargetKind;
                            updateTargetRow(row.key, {
                              kind,
                              branch:
                                kind === 'folder' ? undefined : row.branch ?? '',
                              baseBranch:
                                kind === 'folder'
                                  ? undefined
                                  : row.baseBranch ?? 'main',
                            });
                          }}
                          class="rounded border border-border bg-surface px-2 py-1 text-[11px] text-fg focus:border-border-strong focus:outline-none"
                        >
                          <option value="worktree">worktree</option>
                          <option value="repo">repo</option>
                          <option value="folder">folder</option>
                        </select>

                        <input
                          type="text"
                          aria-label="Target name"
                          placeholder="name (e.g. web-app)"
                          value={row.name}
                          onInput={(e) =>
                            updateTargetRow(row.key, {
                              name: e.currentTarget.value,
                            })
                          }
                          class="w-32 rounded border border-border bg-surface px-2 py-1 font-mono-code text-[11px] text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                        />

                        <input
                          type="text"
                          aria-label="Target path"
                          placeholder="/path/on/disk"
                          value={row.path}
                          onInput={(e) =>
                            updateTargetRow(row.key, {
                              path: e.currentTarget.value,
                            })
                          }
                          class="flex-1 min-w-0 rounded border border-border bg-surface px-2 py-1 font-mono-code text-[11px] text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                        />

                        <Show when={targets().length > 1}>
                          <button
                            type="button"
                            aria-label="Remove target"
                            title="Remove target"
                            onClick={() => removeTargetRow(row.key)}
                            class="p-1 text-fg-subtle hover:text-danger cursor-pointer"
                          >
                            <IconTrash class="h-3.5 w-3.5" />
                          </button>
                        </Show>
                      </div>

                      <Show when={row.kind !== 'folder'}>
                        <div class="grid grid-cols-2 gap-2">
                          <input
                            type="text"
                            aria-label="Target branch"
                            placeholder="branch (e.g. agent/auth)"
                            value={row.branch ?? ''}
                            onInput={(e) =>
                              updateTargetRow(row.key, {
                                branch: e.currentTarget.value,
                              })
                            }
                            class="rounded border border-border bg-surface px-2 py-1 font-mono-code text-[11px] text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                          />
                          <input
                            type="text"
                            aria-label="Target base branch"
                            placeholder="base (main)"
                            value={row.baseBranch ?? 'main'}
                            onInput={(e) =>
                              updateTargetRow(row.key, {
                                baseBranch: e.currentTarget.value,
                              })
                            }
                            class="rounded border border-border bg-surface px-2 py-1 font-mono-code text-[11px] text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                          />
                        </div>
                      </Show>
                    </div>
                  )}
                </For>
              </div>
            </div>

            <div>
              <label
                for="spawn-initial-prompt"
                class="block text-xs font-medium text-fg-muted mb-1"
              >
                Initial Prompt{' '}
                <span class="text-fg-subtle font-normal">(optional)</span>
              </label>
              <textarea
                id="spawn-initial-prompt"
                rows={3}
                placeholder="Describe the task for Claude..."
                value={initialPrompt()}
                onInput={(e) => setInitialPrompt(e.currentTarget.value)}
                class="w-full rounded border border-border bg-canvas px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none resize-none"
              />
            </div>

            <div class="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setNewAgentModalOpen(false)}
                class="rounded border border-border px-3 py-1.5 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting() || !name().trim()}
                class="rounded bg-primary-bg hover:bg-primary-hover disabled:opacity-40 px-3.5 py-1.5 text-xs font-medium text-primary-fg transition cursor-pointer"
              >
                {submitting() ? 'Spawning...' : 'Launch Session'}
              </button>
            </div>
          </form>
        </div>
      </div>
    </Show>
  );
}
