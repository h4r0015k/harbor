import { For, Show } from 'solid-js';
import {
  activePlanNotes,
  approveActivePlan,
  clearActivePlanNotes,
  isActivePlanPending,
} from '../../store/harborStore';
import type { AgentPlan, PlanNoteKind } from '../../types';
import { IconCheck, IconPencil, IconSend } from '../Icons';

export interface PlanActionDockProps {
  plan: AgentPlan;
  isDraft: boolean;
  isViewingOlder: boolean;
  canDirectlyApprove: boolean;
  openGates: string[];
  globalKind: PlanNoteKind;
  globalBody: string;
  reviseOpen: boolean;
  reviseText: string;
  approveConfirmOpen: boolean;
  onToggleGlobalKind: () => void;
  onGlobalBodyInput: (val: string) => void;
  onSubmitGlobalQueue: () => void;
  onSubmitGlobalDirectOrBatch: () => void;
  onScrollToGates: () => void;
  onToggleReviseOpen: () => void;
  onSetReviseOpen: (open: boolean) => void;
  onReviseTextInput: (val: string) => void;
  onSubmitReviseRemaining: () => void;
  onToggleApproveConfirm: () => void;
  onSetApproveConfirm: (open: boolean) => void;
}

export function PlanActionDock(props: PlanActionDockProps) {
  return (
    <div class="relative shrink-0 border-t border-border bg-surface px-3 py-2 space-y-2">
      <div class="flex items-center gap-1.5 rounded border border-border bg-canvas px-2 py-1 focus-within:border-border-strong">
        <button
          type="button"
          disabled={props.isViewingOlder}
          onClick={() => props.onToggleGlobalKind()}
          title="Click or press Tab to switch between Note and Ask"
          class={`shrink-0 font-mono-code text-xs font-medium transition cursor-pointer disabled:opacity-40 ${
            props.globalKind === 'question' ? 'text-note' : 'text-info'
          }`}
        >
          {props.globalKind === 'question' ? 'Ask' : 'Note'}
        </button>

        <input
          type="text"
          disabled={props.isViewingOlder || isActivePlanPending()}
          value={props.globalBody}
          onInput={(e) => props.onGlobalBodyInput(e.currentTarget.value)}
          onKeyDown={(e) => {
            if (e.key === 'Tab' && !e.shiftKey) {
              e.preventDefault();
              props.onToggleGlobalKind();
            } else if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              if (activePlanNotes().length === 0) {
                props.onSubmitGlobalDirectOrBatch();
              } else {
                props.onSubmitGlobalQueue();
              }
            }
          }}
          placeholder={
            activePlanNotes().length === 0
              ? props.globalKind === 'question'
                ? 'Ask Claude about this plan… (Enter sends, Tab switches)'
                : 'Request a plan change… (Enter sends, Tab switches)'
              : 'Add another note to queue… (Enter queues)'
          }
          class="min-w-0 flex-1 bg-transparent px-1 py-0.5 text-sm text-fg placeholder:text-fg-subtle focus:outline-none disabled:opacity-40"
        />

        <Show when={props.globalBody.trim().length > 0 && !props.isViewingOlder}>
          <button
            type="button"
            onClick={() => props.onSubmitGlobalQueue()}
            title="Queue with other notes before sending"
            class="rounded border border-border bg-canvas px-2 py-0.5 text-xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
          >
            Queue
          </button>
          <Show when={activePlanNotes().length === 0}>
            <button
              type="button"
              disabled={isActivePlanPending()}
              onClick={() => props.onSubmitGlobalDirectOrBatch()}
              class="inline-flex items-center gap-1 rounded bg-primary-bg px-2 py-0.5 text-xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-40 transition cursor-pointer"
            >
              <IconSend class="w-3 h-3" />
              <span>Send</span>
            </button>
          </Show>
        </Show>
      </div>

      <div class="flex items-center justify-between gap-2">
        <div class="flex items-center gap-2 text-xs">
          <Show
            when={activePlanNotes().length > 0}
            fallback={
              <Show
                when={props.openGates.length > 0}
                fallback={
                  <span class="inline-flex items-center gap-1 text-ok">
                    <IconCheck class="w-3 h-3" />
                    <span>Ready to execute</span>
                  </span>
                }
              >
                <button
                  type="button"
                  onClick={() => props.onScrollToGates()}
                  class="inline-flex items-center gap-1 text-fg-subtle hover:text-fg transition cursor-pointer tabular-nums"
                >
                  <span>{props.openGates[0]}</span>
                </button>
              </Show>
            }
          >
            <span class="font-medium text-fg tabular-nums">
              {activePlanNotes().length} note
              {activePlanNotes().length === 1 ? '' : 's'} queued
            </span>
            <button
              type="button"
              onClick={clearActivePlanNotes}
              class="text-fg-muted hover:text-fg underline underline-offset-2 cursor-pointer"
            >
              Clear
            </button>
          </Show>
        </div>

        <div class="relative flex items-center gap-1.5">
          <Show when={activePlanNotes().length > 0}>
            <button
              type="button"
              disabled={isActivePlanPending() || props.isViewingOlder}
              onClick={() => props.onSubmitGlobalDirectOrBatch()}
              class="inline-flex items-center gap-1.5 rounded bg-primary-bg px-2.5 py-1 text-xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-40 transition cursor-pointer"
            >
              <IconSend class="w-3 h-3" />
              <span>
                Send {activePlanNotes().length} Note
                {activePlanNotes().length === 1 ? '' : 's'}
              </span>
            </button>
          </Show>

          <Show
            when={!props.isViewingOlder && props.plan.status === 'executing'}
          >
            <button
              type="button"
              disabled={isActivePlanPending()}
              onClick={() => props.onToggleReviseOpen()}
              title="Pause and revise remaining steps (creates next draft version)"
              class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2.5 py-1 text-xs font-medium text-fg-muted hover:border-border-strong hover:text-fg disabled:opacity-40 transition cursor-pointer"
            >
              <IconPencil class="w-3 h-3" />
              <span>Revise</span>
            </button>
          </Show>

          <button
            type="button"
            disabled={
              props.isViewingOlder ||
              isActivePlanPending() ||
              props.plan.status === 'executing' ||
              props.plan.status === 'completed'
            }
            onClick={() => {
              if (!props.isDraft || props.canDirectlyApprove) {
                approveActivePlan();
              } else {
                props.onToggleApproveConfirm();
              }
            }}
            title={
              props.isViewingOlder
                ? 'Switch to latest plan or restore this version to approve'
                : props.openGates.length > 0
                  ? `Open gates: ${props.openGates.join(', ')}`
                  : 'Approve plan and start execution in terminal'
            }
            class={`inline-flex items-center gap-1 rounded px-2.5 py-1 text-xs font-medium disabled:opacity-40 transition cursor-pointer ${
              props.plan.status === 'executing' ||
              props.plan.status === 'completed'
                ? 'border border-border bg-surface-2 text-fg-muted'
                : !props.isViewingOlder &&
                    props.isDraft &&
                    props.canDirectlyApprove &&
                    activePlanNotes().length === 0
                  ? 'bg-primary-bg text-primary-fg hover:bg-primary-hover font-semibold'
                  : 'border border-border bg-canvas text-fg-muted hover:border-border-strong hover:text-fg'
            }`}
          >
            <IconCheck class="w-3 h-3" />
            <span>
              {props.plan.status === 'executing'
                ? 'Executing'
                : props.plan.status === 'completed'
                  ? 'Done'
                  : 'Approve plan'}
            </span>
          </button>

          {/* Mid-Execution Revise Popover */}
          <Show when={props.reviseOpen && props.plan.status === 'executing'}>
            <div class="absolute right-0 bottom-full mb-2 z-30 w-80 rounded-md border border-border-strong bg-surface p-3 shadow-2xl space-y-2.5">
              <div class="text-xs font-semibold text-fg">
                Revise remaining steps (v{props.plan.version} → v
                {props.plan.version + 1})
              </div>
              <p class="text-2xs text-fg-subtle">
                Completed steps stay marked done; remaining steps will be
                replanned as a draft.
              </p>
              <textarea
                rows={3}
                autofocus
                value={props.reviseText}
                onInput={(e) => props.onReviseTextInput(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    props.onSetReviseOpen(false);
                  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    props.onSubmitReviseRemaining();
                  }
                }}
                placeholder="What should change in the remaining steps?"
                class="w-full resize-none rounded border border-border bg-canvas px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-subtle focus:border-accent focus:outline-none"
              />
              <div class="flex items-center justify-end gap-1.5 pt-1 border-t border-border">
                <button
                  type="button"
                  onClick={() => props.onSetReviseOpen(false)}
                  class="rounded px-2 py-1 text-xs text-fg-muted hover:text-fg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!props.reviseText.trim()}
                  onClick={() => props.onSubmitReviseRemaining()}
                  class="inline-flex items-center gap-1 rounded bg-primary-bg px-2.5 py-1 text-xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-40 cursor-pointer"
                >
                  <IconSend class="w-3 h-3" />
                  <span>Send revision</span>
                </button>
              </div>
            </div>
          </Show>

          {/* Gate Confirmation Popover */}
          <Show when={props.approveConfirmOpen && props.openGates.length > 0}>
            <div class="absolute right-0 bottom-full mb-2 z-30 w-72 rounded-md border border-border-strong bg-surface p-3 shadow-2xl space-y-2.5">
              <div class="text-xs font-semibold text-fg">
                Open items remain
              </div>
              <ul class="space-y-1 text-xs text-fg-muted">
                <For each={props.openGates}>
                  {(gate) => (
                    <li class="flex items-center gap-1.5">
                      <span class="h-1.5 w-1.5 rounded-full bg-warn shrink-0" />
                      <span>{gate}</span>
                    </li>
                  )}
                </For>
              </ul>
              <div class="flex items-center justify-end gap-1.5 pt-1 border-t border-border">
                <button
                  type="button"
                  onClick={() => props.onSetApproveConfirm(false)}
                  class="rounded px-2 py-1 text-xs text-fg-muted hover:text-fg cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    props.onSetApproveConfirm(false);
                    approveActivePlan();
                  }}
                  class="rounded border border-warn-border bg-warn-bg px-2.5 py-1 text-xs font-medium text-warn hover:brightness-110 transition cursor-pointer"
                >
                  Approve with open items
                </button>
              </div>
            </div>
          </Show>
        </div>
      </div>
    </div>
  );
}
