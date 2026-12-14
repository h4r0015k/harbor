import { For, Show } from 'solid-js';
import { TOKEN_CLASS, tokenizeCodeLine } from '../lib/syntax';
import type { ReviewIssue } from '../types';
import { ISSUE_SEVERITY_META } from './AgentMeta';
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconExternal,
  IconMessage,
  IconRotate,
  IconSend,
  IconX,
} from './Icons';
import { RichInlineText } from './RichInlineText';

export interface PRComposerState {
  issueId: string;
  body: string;
  line: number;
  startLine: number;
  side: 'RIGHT' | 'LEFT';
  includeSuggestion: boolean;
  posting: boolean;
  error: string | null;
  lineNotInDiff: boolean;
}

export function looksLikeCodeSnippet(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  if (t.includes('\n')) return true;
  if (
    /^(?:if|for|while|switch|return|const|let|var|throw|await|async|func|def|import|export)\b[\s({]/.test(
      t,
    )
  ) {
    return true;
  }
  if (
    /(?:=>|===|!==|==|!=|<=|>=|\?\.|::|:=|&&|\|\||\$\{|;\s*$|\{\s*\}|\)\s*\{)/.test(
      t,
    )
  ) {
    return true;
  }
  if (
    !/\.\s+[A-Z]/.test(t) &&
    !/^[A-Z][a-z]+\s+[a-z]+\s+[a-z]+/.test(t) &&
    /[=()[\]{}]/.test(t)
  ) {
    return true;
  }
  return false;
}

export function defaultPRCommentBody(issue: ReviewIssue): string {
  if (issue.prComment?.trim()) return issue.prComment.trim();
  return `**[${issue.severity.toUpperCase()}] ${issue.title}**\n\n${issue.detail}`;
}

export function buildFinalPRBody(
  body: string,
  suggestion: string | undefined,
  includeSuggestion: boolean,
): string {
  const trimmed = body.trim();
  if (
    !includeSuggestion ||
    !suggestion?.trim() ||
    !looksLikeCodeSnippet(suggestion)
  ) {
    return trimmed;
  }
  if (trimmed.includes('```suggestion')) return trimmed;
  return `${trimmed}\n\n\`\`\`suggestion\n${suggestion.trim()}\n\`\`\``;
}

export interface IssueCardProps {
  issue: ReviewIssue;
  grouped: boolean;
  targetPrefix?: string;
  prBadge?: string;
  displayPath: string;
  expanded: boolean;
  checked: boolean;
  focused: boolean;
  canJumpDiff: boolean;
  fixing: boolean;
  locCopied: boolean;
  sugCopied: boolean;
  note?: string;
  editingNote: boolean;
  noteDraft: string;
  composer: PRComposerState | null;
  onMountRef: (el: HTMLDivElement) => void;
  onFocus: () => void;
  onToggleSelect: () => void;
  onToggleExpand: () => void;
  onDismiss: () => void;
  onReopen: () => void;
  onOpenNote: () => void;
  onUpdateNoteDraft: (val: string) => void;
  onSaveNote: () => void;
  onSaveAndFixNote: () => void;
  onCancelNote: () => void;
  onClearNote: () => void;
  onQueue: () => void;
  onFix: () => void;
  onJumpDiff: () => void;
  onCopy: (key: string, value: string) => void;
  onToggleComposer: () => void;
  onUpdateComposer: (next: PRComposerState | null) => void;
  onSubmitComposer: (fallbackGeneral?: boolean) => void;
}

export function IssueCard(props: IssueCardProps) {
  const sev = () => ISSUE_SEVERITY_META[props.issue.severity];
  const isOpen = () => props.issue.status === 'open';
  const isCritical = () => props.issue.severity === 'critical';
  const isLow = () => props.issue.severity === 'low';
  const showDetails = () => props.expanded;
  const hasPR = () => Boolean(props.issue.prRepo && props.issue.prNumber);
  const lineLabel = () =>
    props.issue.endLine && props.issue.endLine > props.issue.lineNumber
      ? `${props.issue.lineNumber}-${props.issue.endLine}`
      : `${props.issue.lineNumber}`;
  const locationText = () => `${props.displayPath}:${lineLabel()}`;
  const hasCodeSuggestion = () =>
    Boolean(props.issue.suggestion && looksLikeCodeSnippet(props.issue.suggestion));
  const actionsVisible = () =>
    props.focused || Boolean(props.composer) || props.editingNote;

  return (
    <div
      ref={(el) => props.onMountRef(el)}
      onClick={() => {
        props.onFocus();
        if (window.getSelection()?.toString()) return;
        props.onToggleExpand();
      }}
      class={`group relative cursor-pointer transition ${
        showDetails() ? 'px-3.5 py-2.5' : 'px-3.5 py-2'
      } ${
        props.focused ? 'ring-1 ring-inset ring-accent/50 bg-surface/50' : ''
      } ${
        isCritical() && isOpen()
          ? 'bg-danger-bg/35'
          : props.focused
            ? ''
            : 'hover:bg-surface/35'
      }`}
    >
      {/* Severity Rail */}
      <div
        class={`absolute inset-y-0 left-0 w-[2px] ${
          !isOpen()
            ? 'bg-border-strong'
            : isLow()
              ? 'bg-info/45'
              : sev().dot
        }`}
      />

      <div class="flex items-start gap-2.5">
        <Show when={isOpen() || (hasPR() && !props.issue.githubCommentId)}>
          <input
            type="checkbox"
            aria-label={`Select issue: ${props.issue.title}`}
            checked={props.checked}
            onClick={(e) => e.stopPropagation()}
            onChange={() => props.onToggleSelect()}
            class="mt-1 rounded border-border-strong bg-canvas accent-accent cursor-pointer shrink-0"
          />
        </Show>

        <div class="min-w-0 flex-1 space-y-1">
          {/* Row 1: Title + optional flat severity badge + inline actions */}
          <div class="flex items-start justify-between gap-2">
            <div class="flex items-start gap-1.5 min-w-0 flex-1">
              <button
                type="button"
                aria-expanded={props.expanded}
                aria-label={props.expanded ? 'Hide details' : 'Show details'}
                title={props.expanded ? 'Hide details' : 'Show details'}
                onClick={(e) => {
                  e.stopPropagation();
                  props.onFocus();
                  props.onToggleExpand();
                }}
                class="mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
              >
                <Show
                  when={props.expanded}
                  fallback={<IconChevronRight class="h-3 w-3" />}
                >
                  <IconChevronDown class="h-3 w-3" />
                </Show>
              </button>
              <Show when={!props.grouped}>
                <span
                  class={`mt-0.5 rounded border px-1.5 py-0.2 font-mono-code text-2xs font-semibold uppercase shrink-0 ${sev().badge}`}
                >
                  {sev().shortLabel}
                </span>
              </Show>
              <h4
                class={`text-sm leading-snug min-w-0 group-hover:text-accent/90 transition-colors ${
                  isCritical() || props.issue.severity === 'high'
                    ? 'font-semibold text-fg'
                    : isLow()
                      ? 'font-medium text-fg-muted'
                      : 'font-medium text-fg'
                }`}
              >
                {props.issue.title}
              </h4>
            </div>

            <div class="flex items-center gap-1 shrink-0 -mt-0.5">
              <Show when={props.issue.githubCommentUrl}>
                <a
                  href={props.issue.githubCommentUrl}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  title="View comment on GitHub PR"
                  class="inline-flex items-center gap-1 rounded border border-ok-border bg-ok-bg px-1.5 py-0.5 text-2xs font-medium text-ok hover:brightness-110 transition"
                >
                  <IconCheck class="h-2.5 w-2.5" />
                  <span>Posted</span>
                  <IconExternal class="h-2.5 w-2.5" />
                </a>
              </Show>

              <Show when={!isOpen()}>
                <span
                  class={`inline-flex items-center gap-1 rounded border px-1.5 py-0.5 text-2xs font-medium ${
                    props.issue.status === 'fixed'
                      ? 'border-ok-border bg-ok-bg text-ok'
                      : 'border-border bg-surface text-fg-subtle'
                  }`}
                >
                  <Show when={props.issue.status === 'fixed'}>
                    <IconCheck class="h-2.5 w-2.5" />
                  </Show>
                  <span>{props.issue.resolution || props.issue.status}</span>
                </span>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onReopen();
                  }}
                  title="Reopen this resolved issue"
                  class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-1.5 py-0.5 text-2xs font-medium text-fg-muted hover:border-border-strong hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                >
                  <IconRotate class="h-2.5 w-2.5" />
                  <span>Reopen</span>
                </button>
              </Show>

              <Show when={isOpen() || (hasPR() && !props.issue.githubCommentId)}>
                <div
                  class={`flex items-center gap-1 transition-opacity ${
                    actionsVisible()
                      ? 'opacity-100'
                      : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                  }`}
                >
                  <Show when={isOpen()}>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onDismiss();
                      }}
                      class="rounded px-1.5 py-0.5 text-xs text-fg-subtle hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                    >
                      Dismiss
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onOpenNote();
                      }}
                      title="Add specific instruction for this issue (n)"
                      class={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs transition cursor-pointer ${
                        props.editingNote || props.note
                          ? 'bg-surface-2 text-fg'
                          : 'text-fg-subtle hover:bg-surface-2 hover:text-fg'
                      }`}
                    >
                      <IconMessage class="h-3 w-3" />
                      <span>{props.note ? 'Edit note' : 'Note'}</span>
                    </button>
                    <Show when={props.canJumpDiff}>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          props.onQueue();
                        }}
                        class="rounded border border-border bg-surface hover:border-border-strong px-1.5 py-0.5 text-xs text-fg-muted hover:text-fg transition cursor-pointer"
                      >
                        Queue
                      </button>
                    </Show>
                    <button
                      type="button"
                      disabled={props.fixing}
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onFix();
                      }}
                      class="rounded border border-border-strong bg-surface-2 hover:bg-surface-3 disabled:opacity-40 px-2 py-0.5 text-xs font-medium text-fg transition cursor-pointer"
                    >
                      Fix
                    </button>
                  </Show>

                  <Show when={hasPR() && !props.issue.githubCommentId}>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onToggleComposer();
                      }}
                      title="Edit and post inline comment on GitHub PR (p)"
                      class={`rounded border px-2 py-0.5 text-xs font-medium transition cursor-pointer ${
                        props.composer
                          ? 'border-border-strong bg-surface-2 text-fg'
                          : 'border-info-border bg-info-bg text-info hover:brightness-110'
                      }`}
                    >
                      {props.composer ? 'Close' : 'Post to PR'}
                    </button>
                  </Show>
                </div>
              </Show>
            </div>
          </div>

          {/* Row 2: Compact category + clean path */}
          <div class="flex items-center gap-1.5 min-w-0 text-xs">
              <Show when={props.prBadge}>
                <span class="shrink-0 rounded border border-border bg-canvas px-1 font-mono-code text-2xs text-fg-muted">
                  {props.prBadge}
                </span>
                <span class="text-border-strong shrink-0">·</span>
              </Show>
              <span class="font-mono-code text-2xs text-fg-subtle shrink-0">
                {props.issue.category}
              </span>
              <span class="text-border-strong shrink-0">·</span>
              <Show when={props.targetPrefix}>
                <span class="font-mono-code text-2xs text-fg-subtle shrink-0">
                  {props.targetPrefix}
                </span>
                <span class="text-border-strong shrink-0">·</span>
              </Show>
              <Show
                when={props.canJumpDiff}
                fallback={
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      props.onCopy(
                        `loc:${props.issue.id}`,
                        `${props.displayPath}:${lineLabel()}`,
                      );
                    }}
                    title={`${props.issue.filePath}:${lineLabel()} (click to copy)`}
                    class="inline-flex items-center gap-1.5 min-w-0 truncate font-mono-code text-xs text-fg-muted hover:text-fg transition cursor-pointer"
                  >
                    <span class="truncate">{locationText()}</span>
                    <Show when={props.locCopied}>
                      <span class="shrink-0 rounded bg-ok-bg px-1 py-0.2 text-2xs text-ok">
                        copied
                      </span>
                    </Show>
                  </button>
                }
              >
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onJumpDiff();
                  }}
                  title="Jump to this line in Changes"
                  class="truncate font-mono-code text-xs text-info hover:underline underline-offset-2 cursor-pointer"
                >
                  {locationText()}
                </button>
              </Show>
          </div>

          {/* Row 3: Detail & Smart Suggestion */}
          <Show
            when={showDetails()}
            fallback={
              <Show when={props.issue.detail}>
                <p class="pt-0.5 text-xs text-fg-subtle line-clamp-1 leading-relaxed">
                  <RichInlineText text={props.issue.detail} />
                </p>
              </Show>
            }
          >
            <div class="pt-1 space-y-2">
              <p class="text-sm text-fg-muted leading-[1.55]">
                <RichInlineText text={props.issue.detail} />
              </p>

              <Show when={props.issue.suggestion}>
                {(sug) => (
                  <Show
                    when={looksLikeCodeSnippet(sug())}
                    fallback={
                      <div class="flex items-start gap-2 rounded bg-surface/60 px-2.5 py-1.5 text-sm leading-relaxed text-fg-muted">
                        <span class="mt-0.5 shrink-0 font-mono-code text-2xs text-fg-subtle">
                          fix
                        </span>
                        <span class="min-w-0 flex-1">
                          <RichInlineText text={sug()} />
                        </span>
                      </div>
                    }
                  >
                    <Show
                      when={sug().includes('\n')}
                      fallback={
                        <div class="group/sug flex items-start justify-between gap-2 rounded bg-surface/80 px-2.5 py-1.5 font-mono-code text-xs">
                          <div class="flex items-start gap-2 min-w-0 flex-1">
                            <span class="shrink-0 text-2xs text-fg-subtle mt-0.5">
                              fix
                            </span>
                            <code class="min-w-0 flex-1 whitespace-pre-wrap break-words leading-relaxed">
                              <For each={tokenizeCodeLine(sug())}>
                                {(tok) => (
                                  <span class={TOKEN_CLASS[tok.kind]}>
                                    {tok.text}
                                  </span>
                                )}
                              </For>
                            </code>
                          </div>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              props.onCopy(`sug:${props.issue.id}`, sug());
                            }}
                            class={`shrink-0 rounded px-1.5 py-0.5 text-2xs transition cursor-pointer ${
                              props.sugCopied
                                ? 'opacity-100 text-ok'
                                : 'opacity-0 group-hover/sug:opacity-100 group-focus-within/sug:opacity-100 text-fg-muted hover:bg-surface-2 hover:text-fg'
                            }`}
                          >
                            {props.sugCopied ? 'Copied' : 'Copy'}
                          </button>
                        </div>
                      }
                    >
                      <div class="rounded border border-border bg-surface overflow-hidden">
                        <div class="flex items-center justify-between border-b border-border/70 bg-surface-2/50 px-2.5 py-1 text-2xs font-mono-code text-fg-subtle">
                          <span>Suggested fix</span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              props.onCopy(`sug:${props.issue.id}`, sug());
                            }}
                            class="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-2xs text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
                          >
                            <Show when={props.sugCopied}>
                              <IconCheck class="h-2.5 w-2.5 text-ok" />
                            </Show>
                            <span class={props.sugCopied ? 'text-ok' : ''}>
                              {props.sugCopied ? 'Copied' : 'Copy'}
                            </span>
                          </button>
                        </div>
                        <pre class="px-2.5 py-2 font-mono-code text-xs leading-relaxed whitespace-pre-wrap break-words">
                          <For each={sug().split('\n')}>
                            {(line, lineIdx) => {
                              const tokens = tokenizeCodeLine(line);
                              return (
                                <>
                                  <Show when={lineIdx() > 0}>{'\n'}</Show>
                                  <For each={tokens}>
                                    {(tok) => (
                                      <span class={TOKEN_CLASS[tok.kind]}>
                                        {tok.text}
                                      </span>
                                    )}
                                  </For>
                                </>
                              );
                            }}
                          </For>
                        </pre>
                      </div>
                    </Show>
                  </Show>
                )}
              </Show>
            </div>
          </Show>

          {/* Saved per-issue instruction callout (always visible when set) */}
          <Show when={props.note && !props.editingNote}>
            <div
              onClick={(e) => {
                e.stopPropagation();
                props.onOpenNote();
              }}
              title="Click to edit instruction"
              class="mt-1.5 flex items-start justify-between gap-2 border-l-2 border-accent pl-2.5 text-sm cursor-pointer"
            >
              <div class="min-w-0 leading-relaxed">
                <span class="mr-1.5 rounded bg-info-bg px-1 py-0.2 font-mono-code text-2xs uppercase text-info">
                  note
                </span>
                <span class="text-fg whitespace-pre-wrap break-words">
                  {props.note}
                </span>
              </div>
              <button
                type="button"
                aria-label="Remove instruction"
                title="Remove instruction"
                onClick={(e) => {
                  e.stopPropagation();
                  props.onClearNote();
                }}
                class="shrink-0 rounded p-0.5 text-fg-subtle hover:bg-surface-2 hover:text-danger transition cursor-pointer"
              >
                <IconX class="h-3 w-3" />
              </button>
            </div>
          </Show>

          {/* Inline per-issue instruction editor */}
          <Show when={props.editingNote}>
            <div
              onClick={(e) => e.stopPropagation()}
              class="mt-2 rounded border border-border-strong bg-surface p-2 space-y-1.5"
            >
              <textarea
                rows={2}
                autofocus
                placeholder="Add specific instruction for this issue..."
                value={props.noteDraft}
                onInput={(e) => props.onUpdateNoteDraft(e.currentTarget.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault();
                    props.onCancelNote();
                  } else if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    props.onSaveAndFixNote();
                  } else if (e.key === 'Enter' && !e.shiftKey) {
                    e.preventDefault();
                    props.onSaveNote();
                  }
                }}
                class="w-full resize-y rounded border border-border bg-canvas px-2 py-1.5 text-sm leading-relaxed text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
              />
              <div class="flex items-center justify-between gap-2">
                <span class="font-mono-code text-2xs text-fg-subtle">
                  Enter save · Ctrl+Enter fix
                </span>
                <div class="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => props.onCancelNote()}
                    class="rounded px-2 py-0.5 text-xs text-fg-muted hover:text-fg cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => props.onSaveNote()}
                    class="rounded border border-border bg-canvas hover:border-border-strong px-2 py-0.5 text-xs text-fg-muted hover:text-fg transition cursor-pointer"
                  >
                    Save
                  </button>
                  <button
                    type="button"
                    disabled={props.fixing}
                    onClick={() => props.onSaveAndFixNote()}
                    class="inline-flex items-center gap-1 rounded bg-primary-bg hover:bg-primary-hover disabled:opacity-40 px-2 py-0.5 text-xs font-medium text-primary-fg transition cursor-pointer"
                  >
                    <IconSend class="h-2.5 w-2.5" />
                    <span>Fix</span>
                  </button>
                </div>
              </div>
            </div>
          </Show>

          {/* Inline Editable "Post to PR" Composer */}
          <Show when={props.composer}>
            {(comp) => (
              <div
                onClick={(e) => e.stopPropagation()}
                class="mt-2 rounded border border-border-strong bg-surface p-2.5 space-y-2"
              >
                <div class="flex flex-wrap items-center justify-between gap-2 text-2xs">
                  <span class="font-mono-code text-fg-muted">
                    Inline comment on {props.issue.prRepo} #{props.issue.prNumber}
                  </span>
                  <div class="flex items-center gap-1.5">
                    <label class="inline-flex items-center gap-1 text-fg-subtle">
                      <span>Line</span>
                      <input
                        type="number"
                        min={1}
                        value={comp().line}
                        onInput={(e) => {
                          const val = parseInt(e.currentTarget.value, 10);
                          if (!Number.isNaN(val) && val > 0) {
                            props.onUpdateComposer({ ...comp(), line: val });
                          }
                        }}
                        class="w-16 rounded border border-border bg-canvas px-1.5 py-0.5 font-mono-code text-xs text-fg focus:border-border-strong focus:outline-none"
                      />
                    </label>
                    <label class="inline-flex items-center gap-1 text-fg-subtle">
                      <span>Start</span>
                      <input
                        type="number"
                        min={0}
                        placeholder="—"
                        value={comp().startLine > 0 ? comp().startLine : ''}
                        onInput={(e) => {
                          const raw = e.currentTarget.value.trim();
                          const val = raw ? parseInt(raw, 10) : 0;
                          props.onUpdateComposer({
                            ...comp(),
                            startLine:
                              !Number.isNaN(val) && val > 0 ? val : 0,
                          });
                        }}
                        class="w-14 rounded border border-border bg-canvas px-1.5 py-0.5 font-mono-code text-xs text-fg focus:border-border-strong focus:outline-none"
                      />
                    </label>
                    <button
                      type="button"
                      onClick={() =>
                        props.onUpdateComposer({
                          ...comp(),
                          side: comp().side === 'RIGHT' ? 'LEFT' : 'RIGHT',
                        })
                      }
                      title="Toggle GitHub diff side (RIGHT = new, LEFT = base)"
                      class="rounded border border-border bg-canvas px-1.5 py-0.5 font-mono-code text-2xs text-fg-muted hover:text-fg cursor-pointer"
                    >
                      {comp().side}
                    </button>
                  </div>
                </div>

                <textarea
                  rows={4}
                  autofocus
                  value={comp().body}
                  onInput={(e) =>
                    props.onUpdateComposer({
                      ...comp(),
                      body: e.currentTarget.value,
                    })
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      props.onUpdateComposer(null);
                    } else if (
                      e.key === 'Enter' &&
                      (e.metaKey || e.ctrlKey)
                    ) {
                      e.preventDefault();
                      props.onSubmitComposer();
                    }
                  }}
                  class="w-full resize-y rounded border border-border bg-canvas px-2.5 py-1.5 text-sm leading-relaxed text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
                />

                <Show when={hasCodeSuggestion()}>
                  <label class="flex items-center gap-2 text-xs text-fg-muted cursor-pointer">
                    <input
                      type="checkbox"
                      checked={comp().includeSuggestion}
                      onChange={(e) =>
                        props.onUpdateComposer({
                          ...comp(),
                          includeSuggestion: e.currentTarget.checked,
                        })
                      }
                      class="rounded border-border-strong bg-canvas accent-accent"
                    />
                    <span>
                      Append GitHub{' '}
                      <code class="font-mono-code text-fg">
                        ```suggestion
                      </code>{' '}
                      block
                    </span>
                  </label>
                </Show>

                <Show when={comp().error}>
                  <div class="rounded border border-danger-border bg-danger-bg px-2.5 py-2 text-xs text-danger space-y-1.5">
                    <p class="leading-relaxed">{comp().error}</p>
                    <Show when={comp().lineNotInDiff}>
                      <button
                        type="button"
                        disabled={comp().posting}
                        onClick={() => props.onSubmitComposer(true)}
                        class="rounded border border-border-strong bg-canvas px-2 py-0.5 text-xs font-medium text-fg hover:bg-surface-2 transition cursor-pointer"
                      >
                        Post as general PR comment instead
                      </button>
                    </Show>
                  </div>
                </Show>

                <div class="flex items-center justify-between gap-2">
                  <span class="font-mono-code text-2xs text-fg-subtle">
                    Ctrl+Enter to post
                  </span>
                  <div class="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => props.onUpdateComposer(null)}
                      class="rounded px-2 py-1 text-xs text-fg-muted hover:text-fg cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={comp().posting || !comp().body.trim()}
                      onClick={() => props.onSubmitComposer()}
                      class="inline-flex items-center gap-1.5 rounded bg-primary-bg hover:bg-primary-hover disabled:opacity-40 px-2.5 py-1 text-xs font-semibold text-primary-fg transition cursor-pointer"
                    >
                      <IconSend class="h-3 w-3" />
                      <span>
                        {comp().posting ? 'Posting...' : 'Post inline comment'}
                      </span>
                    </button>
                  </div>
                </div>
              </div>
            )}
          </Show>
        </div>
      </div>
    </div>
  );
}
