import { For, Show } from 'solid-js';
import type { DiffFile, IssueSeverity } from '../../types';
import {
  activeAgentId,
  diffFileKey,
  getFileReviewState,
  isProtectedBranch,
} from '../../store/harborStore';
import { FILE_STATUS_META, ISSUE_SEVERITY_META } from '../AgentMeta';
import { IconCheck } from '../Icons';

export interface DiffRailGroup {
  targetId: string;
  targetName: string;
  targetBranch?: string;
  items: { file: DiffFile; index: number }[];
}

export interface DiffFileRailProps {
  totalDiffsCount: number;
  fileFilter: string;
  railGroups: DiffRailGroup[];
  currentIndex: number;
  offPlanKeys: Set<string>;
  openSeverityByFile: Map<string, IssueSeverity>;
  countByFile: Map<string, number>;
  onFileFilterInput: (value: string) => void;
  onGoToChange: (index: number) => void;
}

export function DiffFileRail(props: DiffFileRailProps) {
  return (
    <aside
      aria-label="Changed files rail"
      class="flex w-56 shrink-0 flex-col border-r border-border bg-surface/40 min-h-0"
    >
      <Show when={props.totalDiffsCount >= 5}>
        <div class="border-b border-border p-2">
          <input
            type="text"
            value={props.fileFilter}
            onInput={(e) => props.onFileFilterInput(e.currentTarget.value)}
            placeholder="Filter files..."
            class="w-full rounded border border-border bg-canvas px-2 py-1 text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
          />
        </div>
      </Show>

      <div class="flex-1 min-h-0 overflow-y-auto divide-y divide-border/70">
        <For each={props.railGroups}>
          {(group) => {
            const protectedGrp = () => isProtectedBranch(group.targetBranch);
            return (
              <div class="py-1.5">
                <div class="flex items-center justify-between gap-1.5 px-2.5 py-1 text-2xs">
                  <span
                    title={
                      group.targetBranch
                        ? `${group.targetName} (${group.targetBranch})`
                        : group.targetName
                    }
                    class="truncate font-medium text-fg-muted"
                  >
                    {group.targetName}
                  </span>
                  <Show when={group.targetBranch && protectedGrp()}>
                    <span
                      title={`Protected branch: ${group.targetBranch}`}
                      class="shrink-0 rounded border border-warn-border bg-warn-bg px-1 font-mono-code text-2xs text-warn"
                    >
                      {group.targetBranch}
                    </span>
                  </Show>
                </div>

                <div class="space-y-0.5 px-1.5">
                  <For each={group.items}>
                    {({ file, index }) => {
                      const fKey = () => diffFileKey(file.targetId, file.path);
                      const isCurrent = () => props.currentIndex === index;
                      const rState = () => {
                        const id = activeAgentId();
                        return id ? getFileReviewState(id, file) : 'unreviewed';
                      };
                      const openSev = () => props.openSeverityByFile.get(fKey());
                      const queued = () => props.countByFile.get(fKey()) ?? 0;
                      const slash = file.path.lastIndexOf('/');
                      const fileName =
                        slash === -1 ? file.path : file.path.slice(slash + 1);
                      const dirName =
                        slash === -1 ? '' : file.path.slice(0, slash);

                      return (
                        <button
                          type="button"
                          onClick={() => props.onGoToChange(index)}
                          title={file.path}
                          class={`group flex w-full items-start justify-between gap-1.5 rounded px-2 py-1.5 text-left transition cursor-pointer ${
                            isCurrent()
                              ? 'bg-surface-2 text-fg'
                              : rState() === 'viewed'
                                ? 'text-fg-subtle hover:bg-surface-2/60 hover:text-fg-muted'
                                : 'text-fg-muted hover:bg-surface-2/60 hover:text-fg'
                          }`}
                        >
                          <div class="flex items-start gap-1.5 min-w-0">
                            <span
                              class={`mt-0.5 font-mono-code text-2xs font-semibold shrink-0 ${FILE_STATUS_META[file.status].textClass}`}
                            >
                              {FILE_STATUS_META[file.status].label}
                            </span>
                            <div class="min-w-0">
                              <div class="truncate font-mono-code text-xs font-medium">
                                {fileName}
                              </div>
                              <Show when={dirName}>
                                <div class="truncate font-mono-code text-2xs text-fg-subtle">
                                  {dirName}
                                </div>
                              </Show>
                            </div>
                          </div>

                          <div class="flex items-center gap-1 shrink-0 pt-0.5">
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
                            <Show when={props.offPlanKeys.has(fKey())}>
                              <span
                                title="File not listed in current plan steps"
                                class="rounded px-1 font-mono-code text-2xs text-fg-subtle bg-surface-2"
                              >
                                off
                              </span>
                            </Show>
                            <Show when={openSev()}>
                              {(sev) => (
                                <span
                                  class={`h-1.5 w-1.5 rounded-full ${ISSUE_SEVERITY_META[sev()].dot}`}
                                />
                              )}
                            </Show>
                            <Show when={queued() > 0}>
                              <span class="rounded bg-primary-bg px-1 text-2xs font-semibold text-primary-fg tabular-nums">
                                {queued()}
                              </span>
                            </Show>
                            <Show
                              when={rState() === 'viewed'}
                              fallback={
                                <span
                                  title={
                                    rState() === 'outdated'
                                      ? 'Changed since viewed'
                                      : 'Unreviewed'
                                  }
                                  class={`h-1.5 w-1.5 rounded-full ${
                                    rState() === 'outdated'
                                      ? 'bg-warn'
                                      : 'bg-accent'
                                  }`}
                                />
                              }
                            >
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
          }}
        </For>
      </div>
    </aside>
  );
}
