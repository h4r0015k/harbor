import { For, Show } from 'solid-js';
import type {
  DiffFile,
  ReviewIssue,
  SecretEntry,
  TestCase,
} from '../../types';
import { IconX } from '../Icons';
import {
  type ComposerTemplate,
  formatChangedFilesContext,
  formatFailedTestsContext,
  formatOpenIssuesContext,
  formatSecretRefSnippet,
} from './composerData';
import type { AutocompleteOption, ComposerPanel } from './composerHelpers';

export interface AutocompletePopoverProps {
  options: AutocompleteOption[];
  selectedIndex: number;
  onMountRef: (el: HTMLDivElement) => void;
  onSelect: (opt: AutocompleteOption) => void;
}

export function AutocompletePopover(props: AutocompletePopoverProps) {
  return (
    <Show when={props.options.length > 0}>
      <div
        ref={(el) => props.onMountRef(el)}
        role="listbox"
        aria-label="Composer suggestions"
        class="absolute left-0 right-0 bottom-full mb-2 layer-popover max-h-56 max-w-xl overflow-y-auto rounded-xl border border-border-strong/90 bg-surface/95 p-1 backdrop-blur-md shadow-[0_14px_34px_rgba(0,0,0,0.55)] select-text"
      >
        <For each={props.options}>
          {(opt, idx) => (
            <button
              type="button"
              role="option"
              aria-selected={idx() === props.selectedIndex}
              onMouseDown={(e) => {
                e.preventDefault();
                props.onSelect(opt);
              }}
              class={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs transition cursor-pointer ${
                idx() === props.selectedIndex
                  ? 'bg-surface-2 text-fg'
                  : 'text-fg-muted hover:bg-surface-2/60 hover:text-fg'
              }`}
            >
              <div class="flex items-center gap-2 min-w-0">
                <span class="rounded border border-border bg-canvas px-1.5 py-px font-mono-code text-[10px] text-fg-subtle shrink-0">
                  {opt.badge}
                </span>
                <span class="font-mono-code text-fg truncate">{opt.label}</span>
              </div>
              <span class="font-mono-code text-[11px] text-fg-subtle truncate max-w-[200px] shrink-0">
                {opt.detail}
              </span>
            </button>
          )}
        </For>
      </div>
    </Show>
  );
}

export interface ToolbarPopoverProps {
  openPanel: ComposerPanel;
  diffs: DiffFile[];
  issues: ReviewIssue[];
  tests: TestCase[];
  openIssuesCount: number;
  failedTestsCount: number;
  enabledSecrets: SecretEntry[];
  draft: string;
  templates: ComposerTemplate[];
  newTemplateTitle: string;
  history: string[];
  onInsertSnippet: (snippet: string) => void;
  onNewTemplateTitleInput: (val: string) => void;
  onSaveTemplate: (e: SubmitEvent) => void;
  onDeleteTemplate: (id: string) => void;
  onSelectHistory: (entry: string) => void;
}

export function ComposerToolbarPopover(props: ToolbarPopoverProps) {
  return (
    <Show when={props.openPanel !== null}>
      <div class="absolute left-0 bottom-full mb-2 layer-popover w-80 max-w-[calc(100%-0.5rem)] max-h-64 overflow-y-auto rounded-xl border border-border-strong/90 bg-surface/95 backdrop-blur-md shadow-[0_14px_34px_rgba(0,0,0,0.55)] select-text">
        <Show when={props.openPanel === 'context'}>
          <div class="p-2 space-y-2 text-xs">
            <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle px-1">
              Insert session context
            </div>
            <div class="space-y-1">
              <button
                type="button"
                disabled={props.diffs.length === 0}
                onClick={() =>
                  props.onInsertSnippet(formatChangedFilesContext(props.diffs))
                }
                class="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              >
                <span>Changed files</span>
                <span class="font-mono-code text-2xs text-fg-subtle tabular-nums">
                  {props.diffs.length}
                </span>
              </button>
              <button
                type="button"
                disabled={props.openIssuesCount === 0}
                onClick={() =>
                  props.onInsertSnippet(formatOpenIssuesContext(props.issues))
                }
                class="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              >
                <span>Open review issues</span>
                <span class="font-mono-code text-2xs text-fg-subtle tabular-nums">
                  {props.openIssuesCount}
                </span>
              </button>
              <button
                type="button"
                disabled={props.failedTestsCount === 0}
                onClick={() =>
                  props.onInsertSnippet(formatFailedTestsContext(props.tests))
                }
                class="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-fg-muted hover:bg-surface-2 hover:text-fg disabled:opacity-40 disabled:cursor-not-allowed transition cursor-pointer"
              >
                <span>Failed QA tests</span>
                <span class="font-mono-code text-2xs text-fg-subtle tabular-nums">
                  {props.failedTestsCount}
                </span>
              </button>
            </div>

            <Show when={props.enabledSecrets.length > 0}>
              <div class="border-t border-border pt-2 space-y-1">
                <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle px-1">
                  Vault secret reference
                </div>
                <For each={props.enabledSecrets}>
                  {(sec) => (
                    <button
                      type="button"
                      onClick={() =>
                        props.onInsertSnippet(formatSecretRefSnippet(sec))
                      }
                      class="flex w-full items-center justify-between gap-2 rounded-lg px-2 py-1.5 text-left text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                    >
                      <span class="font-mono-code text-xs text-fg truncate">
                        {sec.key}
                      </span>
                      <span class="font-mono-code text-2xs text-fg-subtle shrink-0">
                        {sec.env}
                      </span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>

        <Show when={props.openPanel === 'templates'}>
          <div class="p-2 space-y-2 text-xs">
            <div class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle px-1">
              Prompt templates
            </div>
            <Show when={props.draft.trim().length > 0}>
              <form
                onSubmit={(e) => props.onSaveTemplate(e)}
                class="flex items-center gap-1.5 px-1"
              >
                <input
                  type="text"
                  value={props.newTemplateTitle}
                  onInput={(e) =>
                    props.onNewTemplateTitleInput(e.currentTarget.value)
                  }
                  placeholder="Save draft as template…"
                  class="min-w-0 flex-1 rounded-lg border border-border-strong bg-canvas px-2 py-1 text-2xs text-fg outline-none focus:border-accent"
                />
                <button
                  type="submit"
                  disabled={!props.newTemplateTitle.trim()}
                  class="rounded-lg bg-primary-bg px-2.5 py-1 text-2xs font-semibold text-primary-fg hover:bg-primary-hover disabled:opacity-45 cursor-pointer"
                >
                  Save
                </button>
              </form>
            </Show>
            <div class="divide-y divide-border/60">
              <For each={props.templates}>
                {(tpl) => (
                  <div class="flex items-start justify-between gap-1.5 py-1.5 px-1 hover:bg-surface-2/60 rounded-lg transition">
                    <button
                      type="button"
                      onClick={() => props.onInsertSnippet(tpl.body)}
                      class="min-w-0 flex-1 text-left cursor-pointer"
                    >
                      <div class="font-medium text-fg truncate">
                        {tpl.title}
                      </div>
                      <div class="text-2xs text-fg-subtle line-clamp-2">
                        {tpl.body}
                      </div>
                    </button>
                    <Show when={!tpl.builtin}>
                      <button
                        type="button"
                        aria-label={`Delete template ${tpl.title}`}
                        onClick={() => props.onDeleteTemplate(tpl.id)}
                        class="shrink-0 rounded-md p-1 text-fg-subtle hover:bg-surface-3 hover:text-danger cursor-pointer"
                      >
                        <IconX class="h-3 w-3" />
                      </button>
                    </Show>
                  </div>
                )}
              </For>
            </div>
          </div>
        </Show>

        <Show when={props.openPanel === 'history'}>
          <div class="p-2 space-y-1.5 text-xs">
            <div class="flex items-center justify-between px-1">
              <span class="text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
                Prompt history
              </span>
              <span class="font-mono-code text-[10px] text-fg-subtle">
                Alt+↑/↓
              </span>
            </div>
            <Show
              when={props.history.length > 0}
              fallback={
                <div class="px-2 py-2 text-2xs text-fg-subtle">
                  Sent prompts will appear here.
                </div>
              }
            >
              <div class="divide-y divide-border/60">
                <For each={props.history}>
                  {(entry) => (
                    <button
                      type="button"
                      onClick={() => props.onSelectHistory(entry)}
                      class="block w-full rounded-lg px-2 py-1.5 text-left hover:bg-surface-2 transition cursor-pointer"
                    >
                      <div class="font-mono-code text-2xs text-fg line-clamp-2 whitespace-pre-wrap">
                        {entry}
                      </div>
                    </button>
                  )}
                </For>
              </div>
            </Show>
          </div>
        </Show>
      </div>
    </Show>
  );
}
