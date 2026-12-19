import { createMemo, createSignal, For, Show } from 'solid-js';
import { fileBaseName } from '../lib/format';
import { TOKEN_CLASS, tokenizeCodeLine } from '../lib/syntax';
import { computeHunkWordDiffs, type DiffSegment } from '../lib/wordDiff';
import {
  announce,
  type FileReviewState,
  isProtectedBranch,
} from '../store/harborStore';
import type {
  DiffFile,
  DiffHunk,
  DiffLine,
  DiffViewStyle,
  DraftComment,
  ReviewIssue,
} from '../types';
import { FILE_STATUS_META, ISSUE_SEVERITY_META } from './AgentMeta';
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconMessage,
  IconPlus,
  IconTrash,
} from './Icons';

const MAX_WORD_DIFF_LINES = 400;
const MAX_HIGHLIGHT_LINE_CHARS = 500;
const MAX_DISPLAY_LINE_CHARS = 2000;

export interface ActiveLineTarget {
  targetId: string;
  targetName: string;
  filePath: string;
  lineNumber: number;
  side: 'new' | 'old';
  codeSnippet: string;
}

function diffLineKey(
  targetId: string,
  filePath: string,
  line: DiffLine,
): string {
  const side: 'new' | 'old' = line.type === 'del' ? 'old' : 'new';
  const num =
    side === 'old' ? (line.oldLine ?? 0) : (line.newLine ?? line.oldLine ?? 0);
  return `${targetId}:${filePath}:${side}:${num}`;
}

interface SplitPair {
  left: DiffLine | null;
  right: DiffLine | null;
}

function pairHunkLinesForSplit(lines: DiffLine[]): SplitPair[] {
  const pairs: SplitPair[] = [];
  let i = 0;
  while (i < lines.length) {
    const cur = lines[i];
    if (cur.type === 'context') {
      pairs.push({ left: cur, right: cur });
      i++;
      continue;
    }

    const dels: DiffLine[] = [];
    while (i < lines.length && lines[i].type === 'del') {
      dels.push(lines[i]);
      i++;
    }
    const adds: DiffLine[] = [];
    while (i < lines.length && lines[i].type === 'add') {
      adds.push(lines[i]);
      i++;
    }

    const count = Math.max(dels.length, adds.length);
    for (let k = 0; k < count; k++) {
      pairs.push({
        left: dels[k] ?? null,
        right: adds[k] ?? null,
      });
    }
  }
  return pairs;
}

function splitFilePath(path: string): { dir: string; name: string } {
  const slash = path.lastIndexOf('/');
  if (slash === -1) return { dir: '', name: path };
  return { dir: path.slice(0, slash + 1), name: path.slice(slash + 1) };
}

function splitHunkHeader(hunk: DiffHunk): { range: string; context: string } {
  const match = hunk.header.match(/^(@@[^@]+@@)\s*(.*)$/);
  const context = match ? match[2] : '';
  const start = hunk.newLines > 0 ? hunk.newStart : hunk.oldStart;
  const count = hunk.newLines > 0 ? hunk.newLines : hunk.oldLines;
  const end = start + Math.max(0, count - 1);
  const range =
    count <= 1
      ? `L${start}`
      : `L${start}–${end}`;
  return { range, context };
}

function renderCodeSegments(
  content: string,
  segments: DiffSegment[] | undefined,
  changedClass: string,
) {
  if (content.length > MAX_HIGHLIGHT_LINE_CHARS) {
    const clipped =
      content.length > MAX_DISPLAY_LINE_CHARS
        ? `${content.slice(0, MAX_DISPLAY_LINE_CHARS)} … (+${content.length - MAX_DISPLAY_LINE_CHARS} chars)`
        : content;
    return <span class="text-fg-muted">{clipped}</span>;
  }

  if (!segments) {
    const tokens = tokenizeCodeLine(content);
    return (
      <For each={tokens}>
        {(tok) => <span class={TOKEN_CLASS[tok.kind]}>{tok.text}</span>}
      </For>
    );
  }

  return (
    <For each={segments}>
      {(seg) => {
        const tokens = tokenizeCodeLine(seg.text);
        return (
          <span class={seg.changed ? changedClass : ''}>
            <For each={tokens}>
              {(tok) => <span class={TOKEN_CLASS[tok.kind]}>{tok.text}</span>}
            </For>
          </span>
        );
      }}
    </For>
  );
}

interface DiffFileCardProps {
  file: DiffFile;
  compositeKey: string;
  viewStyle: DiffViewStyle;
  wrapLines: boolean;
  isOffPlan?: boolean;
  hideHeader?: boolean;
  hideComposer?: boolean;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  onLoadDiff?: () => Promise<void>;
  reviewState?: FileReviewState;
  cardFramed?: boolean;
  isMultiTarget: boolean;
  viewed: boolean;
  noteValue: string;
  changeMessages: DraftComment[];
  lineCommentsByKey: Map<string, DraftComment[]>;
  issuesByLineKey: Map<string, ReviewIssue[]>;
  highlightedLineKey: string | null;
  lineTarget: ActiveLineTarget | null;
  lineNote: string;
  sending: boolean;
  showNextAction: boolean;
  onToggleViewed: () => void;
  onOpenLineComposer: (line: DiffLine) => void;
  onLineNoteInput: (value: string) => void;
  onSaveLineComment: () => void;
  onCancelLineComposer: () => void;
  onRemoveComment: (id: string) => void;
  onQueueIssue: (issue: ReviewIssue) => void;
  onFixIssue: (issue: ReviewIssue) => void;
  onDismissIssue: (issue: ReviewIssue) => void;
  onChangeNoteInput: (value: string) => void;
  onQueueChange: () => void;
  onSendOnlyThis: () => void;
  onDiscard?: () => Promise<void>;
}

export function DiffFileCard(props: DiffFileCardProps) {
  const [noteFocused, setNoteFocused] = createSignal(false);
  const [loadingDiff, setLoadingDiff] = createSignal(false);
  const [composerOpen, setComposerOpen] = createSignal(false);
  const [confirmDiscard, setConfirmDiscard] = createSignal(false);
  const [discarding, setDiscarding] = createSignal(false);

  const handleLoadDiff = async () => {
    if (!props.onLoadDiff || loadingDiff()) return;
    setLoadingDiff(true);
    try {
      await props.onLoadDiff();
    } finally {
      setLoadingDiff(false);
    }
  };

  const badge = () => FILE_STATUS_META[props.file.status];
  const pathParts = () => splitFilePath(props.file.path);
  const isOutdated = () => props.reviewState === 'outdated';
  const isProtected = () => isProtectedBranch(props.file.targetBranch);
  const showComposer = () =>
    !props.hideComposer &&
    (composerOpen() || props.noteValue.trim().length > 0);
  const expandNote = () =>
    noteFocused() || props.noteValue.trim().length > 0;

  const isLineEditing = (key: string) => {
    const t = props.lineTarget;
    return (
      t !== null && `${t.targetId}:${t.filePath}:${t.side}:${t.lineNumber}` === key
    );
  };

  const renderAnnotationsForKey = (key: string) => {
    const lineComments = () => props.lineCommentsByKey.get(key) ?? [];
    const lineIssues = () => props.issuesByLineKey.get(key) ?? [];

    return (
      <>
        {/* High-clarity inline diagnostic strip for AI review issues */}
        <For each={lineIssues()}>
          {(issue) => {
            const sev = () => ISSUE_SEVERITY_META[issue.severity];
            return (
              <Show
                when={issue.status === 'open'}
                fallback={
                  <div class="flex items-center justify-between border-y border-border bg-surface px-3 py-1 font-sans text-xs text-fg-subtle">
                    <span class="truncate">
                      <span
                        class={
                          issue.status === 'fixed' ? 'text-ok mr-1.5' : 'mr-1.5'
                        }
                      >
                        {issue.status === 'fixed' ? '✓ Fixed' : 'Dismissed'}
                      </span>
                      {issue.title}
                    </span>
                  </div>
                }
              >
                <div
                  class={`border-l-2 ${sev().borderLeft} ${sev().surface} px-3 py-2 font-sans text-xs`}
                >
                  <div class="flex items-center justify-between gap-2">
                    <div class="flex items-center gap-2 min-w-0">
                      <span
                        class={`h-1.5 w-1.5 shrink-0 rounded-full ${sev().dot}`}
                      />
                      <span
                        class={`font-mono-code text-2xs font-semibold uppercase shrink-0 ${sev().text}`}
                      >
                        {sev().label} · {issue.category}
                      </span>
                      <span class="font-medium text-fg truncate">
                        {issue.title}
                      </span>
                    </div>

                    <div class="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        onClick={() => props.onDismissIssue(issue)}
                        class="rounded px-1.5 py-0.5 text-xs text-fg-subtle hover:bg-surface-2 hover:text-fg cursor-pointer"
                      >
                        Dismiss
                      </button>
                      <button
                        type="button"
                        onClick={() => props.onQueueIssue(issue)}
                        class="rounded border border-border bg-canvas hover:border-border-strong px-1.5 py-0.5 text-xs text-fg-muted hover:text-fg cursor-pointer"
                      >
                        Queue
                      </button>
                      <button
                        type="button"
                        disabled={props.sending}
                        onClick={() => props.onFixIssue(issue)}
                        class="rounded border border-border-strong bg-surface-2 hover:bg-surface-3 disabled:opacity-40 px-2 py-0.5 text-xs font-medium text-fg cursor-pointer"
                      >
                        Fix
                      </button>
                    </div>
                  </div>
                  <p class="mt-1 pl-3.5 text-sm text-fg-muted leading-relaxed">
                    {issue.detail}
                  </p>
                </div>
              </Show>
            );
          }}
        </For>

        {/* Queued user line comments */}
        <For each={lineComments()}>
          {(comment) => (
            <div class="border-y border-border border-l-2 border-l-accent bg-surface px-3 py-1.5 font-sans text-xs">
              <div class="flex items-center justify-between gap-2 mb-0.5">
                <span class="font-mono-code text-2xs text-fg-muted">
                  L{comment.lineNumber} · queued
                </span>
                <button
                  type="button"
                  aria-label="Remove queued comment"
                  title="Remove queued comment"
                  onClick={() => props.onRemoveComment(comment.id)}
                  class="text-fg-subtle hover:text-danger cursor-pointer"
                >
                  <IconTrash class="h-3 w-3" />
                </button>
              </div>
              <p class="text-fg whitespace-pre-wrap leading-relaxed">
                {comment.body}
              </p>
            </div>
          )}
        </For>

        {/* Inline line comment composer */}
        <Show when={isLineEditing(key)}>
          <div class="border-y border-border-strong bg-surface p-2.5 font-sans">
            <div class="mb-1.5 flex items-center justify-between text-xs text-fg-muted">
              <span class="font-mono-code">
                [{props.file.targetName}] {props.file.path}:
                {props.lineTarget?.lineNumber}
              </span>
              <span>Ctrl+Enter to queue</span>
            </div>
            <textarea
              autofocus
              rows={2}
              value={props.lineNote}
              onInput={(e) => props.onLineNoteInput(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  props.onSaveLineComment();
                } else if (e.key === 'Escape') {
                  props.onCancelLineComposer();
                }
              }}
              placeholder="Note on this line..."
              class="w-full rounded border border-border bg-canvas px-2.5 py-1.5 text-sm text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none resize-none"
            />
            <div class="mt-2 flex justify-end gap-1.5">
              <button
                type="button"
                onClick={props.onCancelLineComposer}
                class="rounded px-2.5 py-1 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={!props.lineNote.trim()}
                onClick={props.onSaveLineComment}
                class="rounded bg-primary-bg hover:bg-primary-hover disabled:opacity-40 px-2.5 py-1 text-xs font-medium text-primary-fg cursor-pointer"
              >
                Queue Line Note
              </button>
            </div>
          </div>
        </Show>
      </>
    );
  };

  return (
    <div
      data-file-key={props.compositeKey}
      class={
        props.cardFramed
          ? 'rounded-md border border-border bg-canvas overflow-hidden'
          : 'bg-canvas border-b border-border'
      }
    >
      {/* Optional slim file header (used in All mode; omitted in Step mode to avoid duplicating Bar 2) */}
      <Show when={!props.hideHeader}>
        <div class="sticky top-0 z-10 flex items-center justify-between gap-2 border-b border-border bg-surface px-3 py-1.5">
          <Show
            when={props.onToggleCollapsed}
            fallback={
              <div class="flex items-center gap-2 min-w-0">
                <span
                  class={`font-mono-code text-xs font-semibold ${badge().textClass}`}
                >
                  {badge().label}
                </span>
                <Show when={props.isMultiTarget}>
                  <span
                    title={props.file.targetBranch ?? props.file.targetName}
                    class="shrink-0 font-mono-code text-xs text-fg-muted"
                  >
                    {props.file.targetName}
                  </span>
                </Show>
                <Show when={props.file.targetBranch}>
                  <span
                    title={
                      isProtected()
                        ? `Editing directly on ${props.file.targetBranch}`
                        : `Branch: ${props.file.targetBranch}`
                    }
                    class={`shrink-0 rounded border px-1.5 py-0.2 font-mono-code text-2xs ${
                      isProtected()
                        ? 'border-warn-border bg-warn-bg text-warn'
                        : 'border-border bg-canvas text-fg-subtle'
                    }`}
                  >
                    {props.file.targetBranch}
                  </span>
                </Show>
                <span class="truncate font-mono-code text-xs">
                  <Show when={pathParts().dir}>
                    <span class="text-fg-subtle">{pathParts().dir}</span>
                  </Show>
                  <span class="font-medium text-fg">{pathParts().name}</span>
                </span>
              </div>
            }
          >
            <button
              type="button"
              onClick={props.onToggleCollapsed}
              aria-expanded={!props.collapsed}
              title={props.collapsed ? 'Expand file diff' : 'Collapse file diff'}
              class="group flex items-center gap-2 min-w-0 flex-1 text-left cursor-pointer"
            >
              <Show
                when={props.collapsed}
                fallback={
                  <IconChevronDown class="h-3.5 w-3.5 shrink-0 text-fg-subtle group-hover:text-fg" />
                }
              >
                <IconChevronRight class="h-3.5 w-3.5 shrink-0 text-fg-subtle group-hover:text-fg" />
              </Show>
              <span
                class={`font-mono-code text-xs font-semibold shrink-0 ${badge().textClass}`}
              >
                {badge().label}
              </span>
              <Show when={props.isMultiTarget}>
                <span
                  title={props.file.targetBranch ?? props.file.targetName}
                  class="shrink-0 font-mono-code text-xs text-fg-muted"
                >
                  {props.file.targetName}
                </span>
              </Show>
              <Show when={props.file.targetBranch}>
                <span
                  title={
                    isProtected()
                      ? `Editing directly on ${props.file.targetBranch}`
                      : `Branch: ${props.file.targetBranch}`
                  }
                  class={`shrink-0 rounded border px-1.5 py-0.2 font-mono-code text-2xs ${
                    isProtected()
                      ? 'border-warn-border bg-warn-bg text-warn'
                      : 'border-border bg-canvas text-fg-subtle'
                  }`}
                >
                  {props.file.targetBranch}
                </span>
              </Show>
              <span class="truncate font-mono-code text-xs">
                <Show when={pathParts().dir}>
                  <span class="text-fg-subtle">{pathParts().dir}</span>
                </Show>
                <span class="font-medium text-fg">{pathParts().name}</span>
              </span>
            </button>
          </Show>

          <div class="flex items-center gap-2 shrink-0">
            <Show when={props.file.mustReview}>
              <span
                title={
                  props.file.mustReviewReason ||
                  'Flagged by Claude for careful review'
                }
                class="rounded border border-warn-border bg-warn-bg px-1.5 py-0.5 text-2xs font-medium text-warn"
              >
                Must review
              </span>
            </Show>
            <Show when={props.isOffPlan}>
              <span
                title="File not listed in current plan steps"
                class="rounded border border-border bg-canvas px-1.5 py-0.5 font-mono-code text-2xs text-fg-subtle"
              >
                off-plan
              </span>
            </Show>
            <Show when={isOutdated()}>
              <span
                title="Changed since you last marked this file viewed"
                class="rounded border border-warn-border bg-warn-bg px-1.5 py-0.5 text-2xs font-medium text-warn"
              >
                changed
              </span>
            </Show>

            <div class="flex items-center gap-1.5 font-mono-code tabular-nums text-xs">
              <span class="text-ok">+{props.file.additions}</span>
              <span class="text-danger">-{props.file.deletions}</span>
            </div>

            <Show when={!props.hideComposer}>
              <button
                type="button"
                aria-expanded={showComposer()}
                title="Add review note for this file"
                onClick={() => setComposerOpen((v) => !v)}
                class={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs transition cursor-pointer ${
                  showComposer()
                    ? 'border-border-strong bg-surface-2 text-fg'
                    : 'border-border bg-canvas text-fg-muted hover:text-fg'
                }`}
              >
                <IconMessage class="h-3 w-3" />
                <span>Comment</span>
              </button>
            </Show>

            <Show when={props.onDiscard}>
              <Show
                when={confirmDiscard()}
                fallback={
                  <button
                    type="button"
                    title="Discard working changes in this file"
                    onClick={() => setConfirmDiscard(true)}
                    class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-1.5 py-0.5 text-xs text-fg-subtle hover:border-danger-border hover:text-danger transition cursor-pointer"
                  >
                    <IconTrash class="h-3 w-3" />
                    <span>Discard</span>
                  </button>
                }
              >
                <div class="inline-flex items-center gap-1">
                  <button
                    type="button"
                    disabled={discarding()}
                    onClick={() => {
                      if (!props.onDiscard || discarding()) return;
                      setDiscarding(true);
                      void props
                        .onDiscard()
                        .catch((err) => {
                          announce(
                            err instanceof Error
                              ? `Discard failed: ${err.message}`
                              : 'Failed to discard changes',
                          );
                        })
                        .finally(() => {
                          setDiscarding(false);
                          setConfirmDiscard(false);
                        });
                    }}
                    class="rounded border border-danger-border bg-danger-bg px-1.5 py-0.5 text-2xs font-medium text-danger hover:brightness-110 disabled:opacity-45 cursor-pointer"
                  >
                    {discarding() ? 'Discarding...' : 'Confirm discard'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmDiscard(false)}
                    class="rounded border border-border bg-canvas px-1.5 py-0.5 text-2xs text-fg-subtle hover:text-fg cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </Show>
            </Show>

            <button
              type="button"
              onClick={props.onToggleViewed}
              class={`inline-flex items-center gap-1 rounded border px-2 py-0.5 text-xs transition cursor-pointer ${
                props.viewed
                  ? 'border-ok-border bg-ok-bg text-ok'
                  : isOutdated()
                    ? 'border-warn-border bg-warn-bg text-warn hover:brightness-110'
                    : 'border-border bg-canvas text-fg-muted hover:text-fg'
              }`}
            >
              <IconCheck class="h-3 w-3" />
              <span>
                {props.viewed
                  ? 'Viewed'
                  : isOutdated()
                    ? 'Re-verify'
                    : 'Mark viewed'}
              </span>
            </button>
          </div>
        </div>
      </Show>

      <Show when={!props.collapsed}>
        <Show when={props.file.mustReview}>
          <div class="flex items-center gap-2 border-b border-border border-l-2 border-l-warn bg-warn-bg/35 px-3 py-1.5 text-xs">
            <span class="shrink-0 rounded border border-warn-border bg-warn-bg px-1.5 py-px font-mono-code text-2xs font-semibold uppercase text-warn">
              Must review
            </span>
            <span class="text-fg/90 leading-snug">
              {props.file.mustReviewReason ||
                'Flagged as a complex or sensitive change.'}
            </span>
          </div>
        </Show>
        <Show
          when={!props.file.binary}
          fallback={
            <div class="px-4 py-6 text-center text-xs text-fg-subtle">
              Binary file changed
            </div>
          }
        >
          <Show
            when={
              !(
                (props.file.tooLarge || props.file.generated) &&
                props.file.hunks.length === 0
              )
            }
            fallback={
              <div class="flex flex-col items-center justify-center gap-2.5 px-4 py-6 text-center">
                <p class="text-xs text-fg-muted">
                  {props.file.generated
                    ? `Generated file diff collapsed (+${props.file.additions} -${props.file.deletions})`
                    : `Large diff (+${props.file.additions} -${props.file.deletions}) collapsed`}
                </p>
                <Show when={props.onLoadDiff}>
                  <button
                    type="button"
                    disabled={loadingDiff()}
                    onClick={() => void handleLoadDiff()}
                    class="rounded border border-border bg-surface-2 hover:border-border-strong disabled:opacity-50 px-3 py-1 text-xs font-medium text-fg transition cursor-pointer"
                  >
                    {loadingDiff() ? 'Loading diff...' : 'Load diff'}
                  </button>
                </Show>
              </div>
            }
          >
            {/* Diff Hunks */}
        <div class="divide-y divide-border bg-canvas">
          <For each={props.file.hunks}>
            {(hunk: DiffHunk) => {
              const wordDiffMap = createMemo(() =>
                hunk.lines.length > MAX_WORD_DIFF_LINES
                  ? new Map<DiffLine, DiffSegment[]>()
                  : computeHunkWordDiffs(hunk.lines),
              );
            const splitPairs = createMemo(() =>
              props.viewStyle === 'split'
                ? pairHunkLinesForSplit(hunk.lines)
                : [],
            );
            const hunkHdr = splitHunkHeader(hunk);

            return (
              <div>
                <div
                  title={hunk.header}
                  class="flex items-center gap-2 border-b border-border bg-surface/70 px-3 py-1 font-mono-code text-xs truncate"
                >
                  <span class="rounded border border-border bg-canvas px-1.5 py-0.2 text-2xs text-fg-muted shrink-0">
                    {hunkHdr.range}
                  </span>
                  <Show when={hunkHdr.context}>
                    <span class="text-fg-subtle truncate">{hunkHdr.context}</span>
                  </Show>
                </div>

                <Show
                  when={props.viewStyle === 'unified'}
                  fallback={
                    /* SPLIT SIDE-BY-SIDE VIEW */
                    <div class={!props.wrapLines ? 'overflow-x-auto' : ''}>
                      <div
                        class={`font-mono-code text-sm leading-[1.6] ${
                          !props.wrapLines ? 'min-w-max' : ''
                        }`}
                      >
                        <For each={splitPairs()}>
                          {(pair) => {
                            const leftKey = pair.left
                              ? diffLineKey(
                                  props.file.targetId,
                                  props.file.path,
                                  pair.left,
                                )
                              : null;
                            const rightKey =
                              pair.right && pair.right !== pair.left
                                ? diffLineKey(
                                    props.file.targetId,
                                    props.file.path,
                                    pair.right,
                                  )
                                : null;

                            const isHighlighted = () =>
                              (leftKey !== null &&
                                props.highlightedLineKey === leftKey) ||
                              (rightKey !== null &&
                                props.highlightedLineKey === rightKey);

                            return (
                              <div
                                data-line-key={rightKey ?? leftKey ?? undefined}
                              >
                                <div
                                  class={`grid grid-cols-2 divide-x divide-border ${
                                    isHighlighted()
                                      ? 'ring-1 ring-inset ring-warn bg-warn-bg'
                                      : ''
                                  }`}
                                >
                                  {/* Left (Before) */}
                                  <div
                                    class={`group flex items-stretch min-w-0 border-l-2 ${
                                      pair.left?.type === 'del'
                                        ? 'diff-line-del'
                                        : pair.left
                                          ? 'border-transparent'
                                          : 'border-transparent bg-surface/50'
                                    }`}
                                  >
                                    <Show
                                      when={pair.left}
                                      fallback={<div class="flex-1" />}
                                    >
                                      {(leftLine) => {
                                        const lineNum = () =>
                                          leftLine().oldLine ?? '';
                                        return (
                                          <>
                                            <div class="relative flex w-10 shrink-0 items-center justify-end border-r border-border bg-surface/50 pr-1.5 select-none">
                                              <span class="tabular-nums text-2xs text-fg-subtle group-hover:opacity-0 group-focus-within:opacity-0">
                                                {lineNum()}
                                              </span>
                                              <button
                                                type="button"
                                                aria-label={`Comment on old line ${lineNum()}`}
                                                title="Comment on this line"
                                                onClick={() =>
                                                  props.onOpenLineComposer(
                                                    leftLine(),
                                                  )
                                                }
                                                class="absolute inset-0 flex items-center justify-center bg-surface-2 text-fg opacity-0 group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
                                              >
                                                <IconPlus class="h-3 w-3" />
                                              </button>
                                            </div>
                                            <pre
                                              class={`flex-1 px-2 ${
                                                props.wrapLines
                                                  ? 'min-w-0 whitespace-pre-wrap break-words'
                                                  : 'whitespace-pre'
                                              }`}
                                            >
                                              {renderCodeSegments(
                                                leftLine().content,
                                                wordDiffMap().get(leftLine()),
                                                'diff-word-del',
                                              )}
                                            </pre>
                                          </>
                                        );
                                      }}
                                    </Show>
                                  </div>

                                  {/* Right (After) */}
                                  <div
                                    class={`group flex items-stretch min-w-0 border-l-2 ${
                                      pair.right?.type === 'add'
                                        ? 'diff-line-add'
                                        : pair.right
                                          ? 'border-transparent'
                                          : 'border-transparent bg-surface/50'
                                    }`}
                                  >
                                    <Show
                                      when={pair.right}
                                      fallback={<div class="flex-1" />}
                                    >
                                      {(rightLine) => {
                                        const lineNum = () =>
                                          rightLine().newLine ??
                                          rightLine().oldLine ??
                                          '';
                                        return (
                                          <>
                                            <div class="relative flex w-10 shrink-0 items-center justify-end border-r border-border bg-surface/50 pr-1.5 select-none">
                                              <span class="tabular-nums text-2xs text-fg-subtle group-hover:opacity-0 group-focus-within:opacity-0">
                                                {lineNum()}
                                              </span>
                                              <button
                                                type="button"
                                                aria-label={`Comment on new line ${lineNum()}`}
                                                title="Comment on this line"
                                                onClick={() =>
                                                  props.onOpenLineComposer(
                                                    rightLine(),
                                                  )
                                                }
                                                class="absolute inset-0 flex items-center justify-center bg-surface-2 text-fg opacity-0 group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
                                              >
                                                <IconPlus class="h-3 w-3" />
                                              </button>
                                            </div>
                                            <pre
                                              class={`flex-1 px-2 ${
                                                props.wrapLines
                                                  ? 'min-w-0 whitespace-pre-wrap break-words'
                                                  : 'whitespace-pre'
                                              }`}
                                            >
                                              {renderCodeSegments(
                                                rightLine().content,
                                                wordDiffMap().get(rightLine()),
                                                'diff-word-add',
                                              )}
                                            </pre>
                                          </>
                                        );
                                      }}
                                    </Show>
                                  </div>
                                </div>

                                <Show when={leftKey}>
                                  {(k) => renderAnnotationsForKey(k())}
                                </Show>
                                <Show when={rightKey}>
                                  {(k) => renderAnnotationsForKey(k())}
                                </Show>
                              </div>
                            );
                          }}
                        </For>
                      </div>
                    </div>
                  }
                >
                  {/* UNIFIED VIEW */}
                  <div class={!props.wrapLines ? 'overflow-x-auto' : ''}>
                    <div
                      class={`font-mono-code text-sm leading-[1.65] ${
                        !props.wrapLines ? 'min-w-max' : ''
                      }`}
                    >
                      <For each={hunk.lines}>
                        {(line) => {
                          const key = diffLineKey(
                            props.file.targetId,
                            props.file.path,
                            line,
                          );

                          const rowClass =
                            line.type === 'add'
                              ? 'diff-line-add border-l-2'
                              : line.type === 'del'
                                ? 'diff-line-del border-l-2'
                                : 'border-l-2 border-transparent hover:bg-surface/60';

                          const prefix =
                            line.type === 'add'
                              ? '+'
                              : line.type === 'del'
                                ? '-'
                                : ' ';

                          const prefixClass =
                            line.type === 'add'
                              ? 'text-ok'
                              : line.type === 'del'
                                ? 'text-danger'
                                : 'text-fg-subtle';

                          const isHighlighted = () =>
                            props.highlightedLineKey === key;

                          const lineLabel =
                            line.newLine ?? line.oldLine ?? '';

                          return (
                            <div
                              data-line-key={key}
                              class={
                                isHighlighted()
                                  ? 'ring-1 ring-inset ring-warn bg-warn-bg'
                                  : ''
                              }
                            >
                              <div
                                class={`group flex items-stretch ${rowClass}`}
                              >
                                {/* Compact line-number gutter with hover/focus + */}
                                <div class="relative flex w-16 shrink-0 items-center justify-end gap-1.5 border-r border-border bg-surface/50 pr-2 select-none">
                                  <span class="w-6 text-right tabular-nums text-2xs text-fg-subtle group-hover:opacity-0 group-focus-within:opacity-0">
                                    {line.oldLine ?? ''}
                                  </span>
                                  <span class="w-6 text-right tabular-nums text-2xs text-fg-subtle group-hover:opacity-0 group-focus-within:opacity-0">
                                    {line.newLine ?? ''}
                                  </span>
                                  <button
                                    type="button"
                                    aria-label={`Comment on line ${lineLabel}`}
                                    title="Comment on this line"
                                    onClick={() =>
                                      props.onOpenLineComposer(line)
                                    }
                                    class="absolute inset-0 flex items-center justify-center bg-surface-2 text-fg opacity-0 group-hover:opacity-100 focus-visible:opacity-100 cursor-pointer"
                                  >
                                    <IconPlus class="h-3 w-3" />
                                  </button>
                                </div>

                                <span
                                  class={`w-5 shrink-0 select-none text-center ${prefixClass}`}
                                >
                                  {prefix}
                                </span>

                                <pre
                                  class={`flex-1 pr-4 ${
                                    props.wrapLines
                                      ? 'min-w-0 whitespace-pre-wrap break-words'
                                      : 'whitespace-pre'
                                  }`}
                                >
                                  {renderCodeSegments(
                                    line.content,
                                    wordDiffMap().get(line),
                                    line.type === 'del'
                                      ? 'diff-word-del'
                                      : 'diff-word-add',
                                  )}
                                </pre>
                              </div>

                              {renderAnnotationsForKey(key)}
                            </div>
                          );
                        }}
                      </For>
                    </div>
                  </div>
                </Show>
              </div>
            );
          }}
        </For>
      </div>
            <Show when={props.file.truncated}>
              <div class="border-t border-border bg-surface px-3 py-1.5 text-center text-xs text-fg-muted">
                Diff truncated · {props.file.omittedLines ?? 0} lines omitted
              </div>
            </Show>
          </Show>
        </Show>

      {/* Inline change-level messages & composer (used in All mode; Step mode uses Unified Bottom Dock) */}
      <Show when={props.changeMessages.length > 0}>
        <div class="border-t border-border bg-surface px-3 py-2 space-y-1.5">
          <For each={props.changeMessages}>
            {(msg) => (
              <div class="flex items-start justify-between gap-2 rounded border border-border bg-canvas px-2.5 py-1.5 text-xs">
                <div class="flex items-start gap-2 min-w-0">
                  <IconMessage class="mt-0.5 h-3.5 w-3.5 shrink-0 text-fg-subtle" />
                  <p class="text-fg whitespace-pre-wrap leading-relaxed">
                    {msg.body}
                  </p>
                </div>
                <button
                  type="button"
                  aria-label="Remove queued message"
                  title="Remove queued message"
                  onClick={() => props.onRemoveComment(msg.id)}
                  class="shrink-0 p-0.5 text-fg-subtle hover:text-danger cursor-pointer"
                >
                  <IconTrash class="h-3.5 w-3.5" />
                </button>
              </div>
            )}
          </For>
        </div>
      </Show>

      <Show when={showComposer()}>
        <div class="border-t border-border bg-surface px-3 py-2">
          <div class="flex items-end gap-2">
            <textarea
              rows={expandNote() ? 2 : 1}
              value={props.noteValue}
              onFocus={() => setNoteFocused(true)}
              onBlur={() => setNoteFocused(false)}
              onInput={(e) => props.onChangeNoteInput(e.currentTarget.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                  e.preventDefault();
                  props.onQueueChange();
                }
              }}
              placeholder={`Note for ${fileBaseName(props.file.path)} (${props.file.targetName}) · Ctrl+Enter to queue`}
              class="flex-1 min-w-0 rounded border border-border bg-canvas px-2.5 py-1 text-sm text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none resize-none leading-5"
            />

            <Show when={props.noteValue.trim().length > 0}>
              <button
                type="button"
                disabled={props.sending}
                onClick={props.onSendOnlyThis}
                class="shrink-0 rounded border border-border bg-surface-2 hover:border-border-strong px-2.5 py-1 text-xs text-fg transition cursor-pointer"
              >
                Send now
              </button>
              <button
                type="button"
                onClick={props.onQueueChange}
                class="inline-flex shrink-0 items-center gap-1 rounded bg-primary-bg hover:bg-primary-hover px-2.5 py-1 text-xs font-medium text-primary-fg transition cursor-pointer"
              >
                <span>{props.showNextAction ? 'Queue & Next' : 'Queue'}</span>
                <Show when={props.showNextAction}>
                  <IconChevronRight class="h-3 w-3" />
                </Show>
              </button>
            </Show>
          </div>
        </div>
      </Show>
      </Show>
    </div>
  );
}
