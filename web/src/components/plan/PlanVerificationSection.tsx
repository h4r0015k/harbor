import { For, Show } from 'solid-js';
import { togglePlanVerificationItem } from '../../store/harborStore';
import type { PlanNote, PlanVerificationItem } from '../../types';
import { IconCheck, IconCopy, IconX } from '../Icons';
import { RichInlineText } from '../RichInlineText';
import { QueuedNotesList } from './PlanWidgets';

export interface PlanVerificationSectionProps {
  verification: PlanVerificationItem[];
  isViewingOlder: boolean;
  copiedVerifyId: string | null;
  globalNotes: PlanNote[];
  onCopyCommand: (id: string, command: string) => void;
}

export function PlanVerificationSection(props: PlanVerificationSectionProps) {
  return (
    <>
      {/* Section 3: Verification Checklist */}
      <Show when={props.verification.length > 0}>
        <div id="plan-verification" class="border-t border-border">
          <div class="flex items-center justify-between gap-2 border-b border-border bg-surface/40 px-4 py-2">
            <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
              Verification (
              {props.verification.filter((v) => v.status === 'passed').length}/
              {props.verification.length})
            </span>
          </div>
          <div class="divide-y divide-border/70">
            <For each={props.verification}>
              {(item) => {
                const passed = () => item.status === 'passed';
                const failed = () => item.status === 'failed';
                return (
                  <div
                    class={`flex items-start justify-between gap-3 px-4 py-2 text-xs transition ${
                      failed()
                        ? 'bg-danger-bg/40 hover:bg-danger-bg/55'
                        : 'hover:bg-surface/35'
                    }`}
                  >
                    <label class="flex items-start gap-2.5 min-w-0 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={passed()}
                        disabled={props.isViewingOlder}
                        onChange={() => void togglePlanVerificationItem(item.id)}
                        class="mt-0.5 rounded border-border-strong bg-canvas accent-ok cursor-pointer shrink-0 disabled:opacity-50"
                      />
                      <div class="min-w-0 space-y-1">
                        <div class="flex flex-wrap items-center gap-1.5">
                          <span
                            class={`text-sm leading-snug ${
                              passed()
                                ? 'text-fg-subtle line-through'
                                : failed()
                                  ? 'font-medium text-danger'
                                  : 'text-fg'
                            }`}
                          >
                            <RichInlineText text={item.label} />
                          </span>
                          <Show when={failed()}>
                            <span class="inline-flex items-center gap-1 rounded border border-danger-border bg-danger-bg px-1.5 py-0.5 text-2xs font-medium text-danger">
                              <IconX class="h-2.5 w-2.5" />
                              Failed
                            </span>
                          </Show>
                        </div>
                        <Show when={item.command}>
                          <div class="inline-flex items-center gap-1.5 rounded border border-border bg-surface px-2 py-0.5 font-mono-code text-2xs text-fg-muted">
                            <span>{item.command}</span>
                          </div>
                        </Show>
                        <Show when={item.note}>
                          <div
                            class={`text-2xs leading-snug ${
                              failed()
                                ? 'text-danger/90'
                                : passed()
                                  ? 'text-ok/90'
                                  : 'text-fg-muted'
                            }`}
                          >
                            {item.note}
                          </div>
                        </Show>
                      </div>
                    </label>
                    <Show when={item.command}>
                      <button
                        type="button"
                        onClick={() => props.onCopyCommand(item.id, item.command!)}
                        title="Copy verification command"
                        class="inline-flex shrink-0 items-center gap-1 rounded border border-border bg-canvas px-1.5 py-0.5 text-2xs text-fg-subtle hover:border-border-strong hover:text-fg transition cursor-pointer"
                      >
                        <Show
                          when={props.copiedVerifyId === item.id}
                          fallback={<IconCopy class="h-3 w-3" />}
                        >
                          <IconCheck class="h-3 w-3 text-ok" />
                        </Show>
                        <span>
                          {props.copiedVerifyId === item.id ? 'Copied' : 'Copy'}
                        </span>
                      </button>
                    </Show>
                  </div>
                );
              }}
            </For>
          </div>
        </div>
      </Show>

      {/* Overall Queued Notes */}
      <Show when={props.globalNotes.length > 0}>
        <div class="border-t border-border bg-surface/60 px-4 py-2.5">
          <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
            Overall follow-up notes ({props.globalNotes.length})
          </div>
          <QueuedNotesList notes={props.globalNotes} />
        </div>
      </Show>
    </>
  );
}
