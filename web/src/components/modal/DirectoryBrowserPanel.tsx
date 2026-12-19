import { For, Show } from 'solid-js';
import type { DirBrowseResponse, DirInfo, TargetKind } from '../../types';
import { TargetKindIcon } from '../AgentMeta';
import { IconArrowUp, IconCheck } from '../Icons';

export function dirInfoKind(info: DirInfo | null | undefined): TargetKind {
  if (!info) return 'folder';
  if (info.isWorktree) return 'worktree';
  if (info.isGitRepo) return 'repo';
  return 'folder';
}

export interface DirectoryBrowserPanelProps {
  browseData: DirBrowseResponse | null;
  homeDir: string;
  browserTarget: 'primary' | number;
  browseFilter: string;
  browsing: boolean;
  browseError: string | null;
  entries: DirInfo[];
  isEntryActive: (entry: DirInfo) => boolean;
  onLoadBrowse: (path?: string) => void;
  onSetBrowseFilter: (next: string) => void;
  onClose: () => void;
  onSelectEntry: (entry: DirInfo) => void;
}

export function DirectoryBrowserPanel(props: DirectoryBrowserPanelProps) {
  return (
    <div class="mt-2 overflow-hidden rounded border border-border-strong bg-bg">
      <div class="flex items-center justify-between gap-2 border-b border-border bg-surface-raised px-2.5 py-1.5">
        <div class="flex min-w-0 items-center gap-1.5">
          <button
            type="button"
            disabled={
              !props.browseData?.parent ||
              props.browseData?.parent === props.browseData?.browseDir
            }
            onClick={() => {
              const parent = props.browseData?.parent;
              if (parent) props.onLoadBrowse(parent);
            }}
            class="inline-flex h-6 shrink-0 items-center gap-1 rounded border border-border bg-bg px-1.5 text-xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg disabled:cursor-not-allowed disabled:opacity-40"
            title="Parent folder"
          >
            <IconArrowUp class="h-3 w-3" />
            <span>Up</span>
          </button>
          <Show
            when={
              props.homeDir && props.browseData?.browseDir !== props.homeDir
            }
          >
            <button
              type="button"
              onClick={() => props.onLoadBrowse(props.homeDir)}
              class="h-6 shrink-0 rounded border border-border bg-bg px-1.5 text-xs text-fg-muted transition-colors hover:bg-surface-hover hover:text-fg"
            >
              Home
            </button>
          </Show>
          <span
            class="truncate font-mono text-xs text-fg-muted"
            title={props.browseData?.browseDir}
          >
            {props.browseData?.browseDir ?? '...'}
          </span>
        </div>

        <div class="flex shrink-0 items-center gap-1.5">
          <Show when={props.browserTarget !== 'primary'}>
            <span class="rounded bg-accent-muted px-1.5 py-0.5 text-2xs text-fg">
              Extra dir
            </span>
          </Show>
          <button
            type="button"
            onClick={props.onClose}
            class="rounded px-1.5 py-0.5 text-xs text-fg-subtle hover:bg-surface-hover hover:text-fg"
          >
            Done
          </button>
        </div>
      </div>

      <div class="border-b border-border px-2 py-1">
        <input
          type="text"
          value={props.browseFilter}
          onInput={(e) => props.onSetBrowseFilter(e.currentTarget.value)}
          placeholder="Filter subfolders..."
          class="w-full bg-transparent text-xs text-fg outline-none placeholder:text-fg-subtle"
        />
      </div>

      <Show when={props.browseError}>
        <div class="px-2.5 py-2 text-xs text-danger">{props.browseError}</div>
      </Show>

      <div class="max-h-44 overflow-y-auto divide-y divide-border/60">
        <Show
          when={!props.browsing || props.entries.length > 0}
          fallback={
            <div class="px-2.5 py-3 text-center text-xs text-fg-subtle">
              Loading directories...
            </div>
          }
        >
          <For
            each={props.entries}
            fallback={
              <div class="px-2.5 py-3 text-center text-xs text-fg-subtle">
                {props.browseFilter.trim()
                  ? 'No matching subfolders'
                  : 'No subfolders here'}
              </div>
            }
          >
            {(entry) => (
              <button
                type="button"
                onClick={() => props.onSelectEntry(entry)}
                class={`flex w-full items-center justify-between gap-2 px-2.5 py-1.5 text-left text-xs transition-colors ${
                  props.isEntryActive(entry)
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
                <span class="flex shrink-0 items-center gap-1.5">
                  <Show when={entry.branch}>
                    <span
                      class={`font-mono text-2xs ${
                        entry.protectedBranch ? 'text-warn' : 'text-fg-subtle'
                      }`}
                    >
                      {entry.branch}
                    </span>
                  </Show>
                  <Show when={props.isEntryActive(entry)}>
                    <IconCheck class="h-3 w-3 text-accent" />
                  </Show>
                </span>
              </button>
            )}
          </For>
        </Show>
      </div>
    </div>
  );
}
