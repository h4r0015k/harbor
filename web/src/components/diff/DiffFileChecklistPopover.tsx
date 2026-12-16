import { For, Show } from 'solid-js';
import type {
  DiffFile,
  IssueSeverity,
  WorkspaceTarget,
} from '../../types';
import {
  activeAgentId,
  diffFileKey,
  isFileViewed,
} from '../../store/harborStore';
import { FILE_STATUS_META, ISSUE_SEVERITY_META } from '../AgentMeta';
import { IconCheck } from '../Icons';

export interface DiffFileChecklistPopoverProps {
  isMultiTarget: boolean;
  selectedTargetId: 'all' | string;
  agentTargets: WorkspaceTarget[];
  allDiffs: DiffFile[];
  filteredDiffs: DiffFile[];
  fileFilter: string;
  currentIndex: number;
  countByFile: Map<string, number>;
  openSeverityByFile: Map<string, IssueSeverity>;
  onSelectTarget: (targetId: 'all' | string) => void;
  onFileFilterInput: (value: string) => void;
  onSelectFile: (index: number) => void;
}

export function DiffFileChecklistPopover(props: DiffFileChecklistPopoverProps) {
  return (
    <div
      role="menu"
      aria-label="Changed files"
      class="absolute left-0 top-full mt-1 z-30 w-[min(28rem,calc(100vw-2rem))] rounded-md border border-border-strong bg-surface shadow-2xl overflow-hidden"
    >
      <Show when={props.isMultiTarget}>
        <div class="flex max-h-24 flex-wrap items-center gap-1 overflow-y-auto border-b border-border px-2.5 py-2 text-xs">
          <button
            type="button"
            onClick={() => props.onSelectTarget('all')}
            class={`shrink-0 whitespace-nowrap rounded px-2 py-0.5 text-2xs transition cursor-pointer ${
              props.selectedTargetId === 'all'
                ? 'bg-surface-2 text-fg font-medium'
                : 'text-fg-subtle hover:text-fg-muted'
            }`}
          >
            All ({props.allDiffs.length})
          </button>
          <For each={props.agentTargets}>
            {(target) => {
              const count = () =>
                props.allDiffs.filter((f) => f.targetId === target.id).length;
              return (
                <button
                  type="button"
                  onClick={() => props.onSelectTarget(target.id)}
                  title={`${target.name} (${count()})`}
                  class={`inline-flex max-w-[180px] items-center gap-1 rounded px-2 py-0.5 font-mono-code text-2xs transition cursor-pointer ${
                    props.selectedTargetId === target.id
                      ? 'bg-surface-2 text-fg font-medium'
                      : 'text-fg-subtle hover:text-fg-muted'
                  }`}
                >
                  <span class="truncate">{target.name}</span>
                  <span class="shrink-0 opacity-70 tabular-nums">
                    ({count()})
                  </span>
                </button>
              );
            }}
          </For>
        </div>
      </Show>

      <Show when={props.filteredDiffs.length >= 6}>
        <div class="border-b border-border px-2.5 py-1.5">
          <input
            type="text"
            value={props.fileFilter}
            onInput={(e) => props.onFileFilterInput(e.currentTarget.value)}
            placeholder="Filter files..."
            class="w-full rounded border border-border bg-canvas px-2 py-1 text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
          />
        </div>
      </Show>

      <div class="max-h-72 overflow-y-auto divide-y divide-border">
        <For
          each={props.filteredDiffs
            .map((file, index) => ({ file, index }))
            .filter(({ file }) => {
              const q = props.fileFilter.trim().toLowerCase();
              return !q || file.path.toLowerCase().includes(q);
            })}
        >
          {({ file, index }) => {
            const fKey = () => diffFileKey(file.targetId, file.path);
            const isCurrent = () => props.currentIndex === index;
            const viewed = () => {
              const id = activeAgentId();
              return id ? isFileViewed(id, file.targetId, file.path) : false;
            };
            const queuedCount = () => props.countByFile.get(fKey()) ?? 0;
            const openSev = () => props.openSeverityByFile.get(fKey());
            const slash = file.path.lastIndexOf('/');
            const fileName =
              slash === -1 ? file.path : file.path.slice(slash + 1);
            const dirName = slash === -1 ? '' : file.path.slice(0, slash);
            const metaLine = () => {
              if (props.isMultiTarget && props.selectedTargetId === 'all') {
                return dirName
                  ? `${file.targetName} · ${dirName}`
                  : file.targetName;
              }
              return dirName;
            };

            return (
              <button
                type="button"
                role="menuitem"
                title={
                  props.isMultiTarget
                    ? `${file.targetName} · ${file.path}`
                    : file.path
                }
                onClick={() => props.onSelectFile(index)}
                class={`flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition cursor-pointer ${
                  isCurrent()
                    ? 'bg-surface-2 text-fg font-medium'
                    : 'text-fg-muted hover:bg-surface-2/60 hover:text-fg'
                }`}
              >
                <div class="flex flex-1 items-center gap-2 min-w-0">
                  <span
                    class={`font-mono-code text-2xs font-semibold shrink-0 ${FILE_STATUS_META[file.status].textClass}`}
                  >
                    {FILE_STATUS_META[file.status].label}
                  </span>
                  <div class="min-w-0 flex-1">
                    <div class="truncate font-mono-code text-xs font-medium">
                      {fileName}
                    </div>
                    <Show when={metaLine()}>
                      {(line) => (
                        <div class="truncate font-mono-code text-2xs text-fg-subtle">
                          {line()}
                        </div>
                      )}
                    </Show>
                  </div>
                </div>

                <div class="flex items-center gap-2 shrink-0">
                  <Show when={file.mustReview}>
                    <span
                      title={
                        file.mustReviewReason ||
                        'Flagged by Claude for careful review'
                      }
                      class="rounded border border-warn-border/70 bg-warn-bg px-1 font-mono-code text-2xs font-medium text-warn"
                    >
                      must
                    </span>
                  </Show>
                  <Show when={openSev()}>
                    {(sev) => (
                      <span
                        class={`h-1.5 w-1.5 rounded-full ${ISSUE_SEVERITY_META[sev()].dot}`}
                      />
                    )}
                  </Show>
                  <Show when={queuedCount() > 0}>
                    <span class="rounded bg-primary-bg px-1 text-2xs font-semibold text-primary-fg tabular-nums">
                      {queuedCount()}
                    </span>
                  </Show>
                  <span class="font-mono-code tabular-nums text-2xs text-fg-subtle">
                    +{file.additions} -{file.deletions}
                  </span>
                  <Show when={viewed()}>
                    <IconCheck class="h-3 w-3 text-ok" />
                  </Show>
                </div>
              </button>
            );
          }}
        </For>
      </div>
    </div>
  );
}
