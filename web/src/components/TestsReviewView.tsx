import { createEffect, createMemo, createSignal, For, onCleanup, Show } from 'solid-js';
import {
  activeAgentId,
  activeTests,
  addTestCase,
  delegateTestToAgent,
  generateTestsWithAgent,
  removeTestCase,
  runAgentTests,
  sendFailedTestToAgent,
  setTestsStageFilter,
  setTestStatus,
  testsStageFilter,
  toggleManualTest,
} from '../store/harborStore';
import type { TestCase, TestOwner, TestStage } from '../types';
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconCopy,
  IconPlay,
  IconPlus,
  IconSend,
  IconX,
} from './Icons';
import { RichInlineText } from './RichInlineText';

function hasRowDetails(tc: TestCase): boolean {
  return Boolean(
    tc.command ||
      tc.expected ||
      tc.evidence ||
      tc.filePath ||
      (tc.steps && tc.steps.length > 0),
  );
}

function TestStatusGlyph(props: { tc: TestCase }) {
  return (
    <Show
      when={props.tc.status === 'passed'}
      fallback={
        <Show
          when={props.tc.status === 'failed'}
          fallback={
            <Show
              when={props.tc.status === 'running'}
              fallback={
                <span
                  aria-label="Pending"
                  class="mt-[2px] flex h-4 w-4 shrink-0 items-center justify-center"
                >
                  <span class="h-2.5 w-2.5 rounded-full border border-border-strong" />
                </span>
              }
            >
              <span
                aria-label="Running"
                class="mt-[2px] flex h-4 w-4 shrink-0 items-center justify-center"
              >
                <span class="h-2 w-2 rounded-full bg-accent animate-pulse" />
              </span>
            </Show>
          }
        >
          <span
            aria-label="Failed"
            class="mt-[2px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-danger-bg text-danger"
          >
            <IconX class="h-2.5 w-2.5" />
          </span>
        </Show>
      }
    >
      <span
        aria-label="Passed"
        class="mt-[2px] flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-ok-bg text-ok"
      >
        <IconCheck class="h-2.5 w-2.5" />
      </span>
    </Show>
  );
}

function TestSectionHeader(props: {
  label: string;
  passed: number;
  total: number;
  collapsed: boolean;
  onToggle: () => void;
}) {
  const allPassed = () => props.passed === props.total;
  return (
    <button
      type="button"
      aria-expanded={!props.collapsed}
      onClick={() => props.onToggle()}
      class="flex w-full items-center justify-between border-b border-border/70 bg-surface/35 px-4 py-1.5 text-left hover:bg-surface/60 transition-colors cursor-pointer"
    >
      <span class="flex items-center gap-1.5 text-2xs font-semibold uppercase tracking-wider text-fg-subtle">
        <Show
          when={!props.collapsed}
          fallback={<IconChevronRight class="h-3 w-3" />}
        >
          <IconChevronDown class="h-3 w-3" />
        </Show>
        <span>{props.label}</span>
        <Show when={allPassed()}>
          <IconCheck class="h-3 w-3 text-ok" />
        </Show>
      </span>
      <span class="font-mono-code text-2xs tabular-nums text-fg-subtle">
        {props.passed}/{props.total}
        {allPassed() ? ' passed' : ''}
      </span>
    </button>
  );
}

function TestDetailsBody(props: { tc: TestCase; hideEvidence?: boolean }) {
  const isFailed = () => props.tc.status === 'failed';
  const isAgent = () => props.tc.owner === 'agent';
  return (
    <>
      <Show when={props.tc.command}>
        <div class="rounded-md border border-border bg-canvas/80 px-3 py-2 font-mono-code text-xs leading-relaxed text-fg-muted overflow-x-auto">
          $ {props.tc.command}
        </div>
      </Show>

      <Show when={props.tc.steps && props.tc.steps.length > 0}>
        <div class="space-y-1.5">
          <div class="text-[10px] font-semibold uppercase tracking-wider text-fg-subtle">
            Steps
          </div>
          <ol class="space-y-2 text-[13px] leading-relaxed text-fg/90">
            <For each={props.tc.steps}>
              {(step, idx) => (
                <li class="flex items-start gap-2.5">
                  <span class="w-4.5 shrink-0 pt-0.5 text-right font-mono-code text-[11px] tabular-nums text-fg-subtle">
                    {idx() + 1}.
                  </span>
                  <span class="min-w-0 flex-1">
                    <RichInlineText text={step} />
                  </span>
                </li>
              )}
            </For>
          </ol>
        </div>
      </Show>

      <Show when={props.tc.expected}>
        <div class="rounded-md border border-border/80 bg-canvas/80 px-3 py-2 space-y-1">
          <div class="text-[10px] font-semibold uppercase tracking-wider text-fg-subtle">
            Expected
          </div>
          <p class="text-[13px] leading-relaxed text-fg/90">
            <RichInlineText text={props.tc.expected!} />
          </p>
        </div>
      </Show>

      <Show when={props.tc.evidence && !props.hideEvidence}>
        <div
          class={`rounded-r border-l-2 px-3 py-2 text-xs leading-relaxed ${
            isFailed()
              ? 'border-danger bg-danger-bg/30 text-danger' +
                (isAgent() ? ' font-mono-code' : '')
              : 'border-border-strong bg-canvas/60 font-mono-code text-fg-muted'
          }`}
        >
          {props.tc.evidence}
        </div>
      </Show>

      <Show when={props.tc.filePath}>
        <div class="font-mono-code text-[11px] text-fg-subtle">
          {props.tc.filePath}
        </div>
      </Show>
    </>
  );
}

function formatTestsMarkdown(tests: TestCase[]): string {
  const formatGroup = (label: string, items: TestCase[]) => {
    if (items.length === 0) return '';
    const lines = [`### ${label}`];
    for (const tc of items) {
      const box = tc.status === 'passed' ? 'x' : ' ';
      const who = tc.owner === 'agent' ? 'Claude' : 'Manual';
      lines.push(`- [${box}] **${tc.title}** (${who})`);
      if (tc.expected) lines.push(`  - Expected: ${tc.expected}`);
      if (tc.evidence) lines.push(`  - Result: ${tc.evidence}`);
    }
    return lines.join('\n');
  };

  const local = tests.filter((t) => t.stage === 'local');
  const postDeploy = tests.filter((t) => t.stage === 'post_deploy');
  return [
    formatGroup('Local Checks', local),
    formatGroup('Post-Deploy Checks', postDeploy),
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function TestsReviewView() {
  const [expandedIds, setExpandedIds] = createSignal<Record<string, boolean>>({});
  const [claudeCollapsedOverride, setClaudeCollapsedOverride] = createSignal<
    boolean | null
  >(null);
  const [userCollapsed, setUserCollapsed] = createSignal(false);
  const [hidePassed, setHidePassed] = createSignal(false);
  const [addOpen, setAddOpen] = createSignal(false);
  const [newTitle, setNewTitle] = createSignal('');
  const [newOwner, setNewOwner] = createSignal<TestOwner>('user');
  const [newStage, setNewStage] = createSignal<TestStage>('local');
  const [newExpected, setNewExpected] = createSignal('');
  const [failingId, setFailingId] = createSignal<string | null>(null);
  const [failNote, setFailNote] = createSignal('');
  const [delegatingId, setDelegatingId] = createSignal<string | null>(null);
  const [delegateInput, setDelegateInput] = createSignal('');
  const [copied, setCopied] = createSignal(false);

  let copyTimer: number | undefined;
  onCleanup(() => {
    if (copyTimer !== undefined) window.clearTimeout(copyTimer);
  });

  createEffect(() => {
    activeAgentId();
    setExpandedIds({});
    setClaudeCollapsedOverride(null);
    setUserCollapsed(false);
    setHidePassed(false);
    setAddOpen(false);
    setFailingId(null);
    setFailNote('');
    setDelegatingId(null);
    setDelegateInput('');
  });

  const stageCounts = createMemo(() => {
    const all = activeTests();
    return {
      all: all.length,
      local: all.filter((t) => t.stage === 'local').length,
      postDeploy: all.filter((t) => t.stage === 'post_deploy').length,
    };
  });

  const hasAnyPassed = createMemo(() =>
    activeTests().some((t) => t.status === 'passed'),
  );

  const stageTests = createMemo(() => {
    const stage = testsStageFilter();
    const list = activeTests();
    return stage === 'all' ? list : list.filter((t) => t.stage === stage);
  });

  const filteredTests = createMemo(() => {
    const list = stageTests();
    if (!hidePassed()) return list;
    return list.filter((t) => t.status !== 'passed');
  });

  const agentTests = createMemo(() =>
    filteredTests().filter((t) => t.owner === 'agent'),
  );
  const userTests = createMemo(() =>
    filteredTests().filter((t) => t.owner === 'user'),
  );

  const pendingAgentCount = createMemo(
    () =>
      agentTests().filter(
        (t) => t.status === 'pending' || t.status === 'failed',
      ).length,
  );

  const agentPassed = () =>
    agentTests().filter((t) => t.status === 'passed').length;
  const userPassed = () =>
    userTests().filter((t) => t.status === 'passed').length;
  const userPendingCount = () =>
    userTests().filter(
      (t) => t.status !== 'passed' && t.status !== 'skipped',
    ).length;

  const isClaudeCollapsed = () =>
    claudeCollapsedOverride() ??
    (agentTests().length > 0 &&
      agentPassed() === agentTests().length &&
      userPendingCount() > 0);

  const expandableVisibleIds = createMemo(() =>
    filteredTests()
      .filter((tc) => hasRowDetails(tc))
      .map((tc) => tc.id),
  );

  const allExpanded = createMemo(() => {
    const ids = expandableVisibleIds();
    if (ids.length === 0) return false;
    const map = expandedIds();
    return ids.every((id) => Boolean(map[id]));
  });

  const toggleExpandAll = () => {
    const ids = expandableVisibleIds();
    if (ids.length === 0) return;
    if (allExpanded()) {
      setExpandedIds({});
    } else {
      const next: Record<string, boolean> = {};
      for (const id of ids) next[id] = true;
      setExpandedIds(next);
    }
  };

  const toggleExpand = (id: string) => {
    setExpandedIds((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  const handleCopyMarkdown = () => {
    const md = formatTestsMarkdown(stageTests());
    if (!md) return;
    void navigator.clipboard?.writeText(md);
    setCopied(true);
    if (copyTimer !== undefined) window.clearTimeout(copyTimer);
    copyTimer = window.setTimeout(() => setCopied(false), 1400);
  };

  const handleAddSubmit = (e: Event) => {
    e.preventDefault();
    const title = newTitle().trim();
    if (!title) return;
    const isAgent = newOwner() === 'agent';
    const extra = newExpected().trim();
    void addTestCase({
      title,
      owner: newOwner(),
      stage: newStage(),
      expected: isAgent ? undefined : extra || undefined,
      command: isAgent ? extra || undefined : undefined,
    });
    setNewTitle('');
    setNewExpected('');
    setAddOpen(false);
  };

  const submitFailNote = (tc: TestCase, sendToAgent: boolean) => {
    const note = failNote().trim();
    if (sendToAgent) {
      void sendFailedTestToAgent(tc, note);
    } else {
      void setTestStatus(
        tc.id,
        'failed',
        note || 'Marked failed during manual QA',
      );
    }
    setFailingId(null);
    setFailNote('');
  };

  const openDelegateComposer = (tc: TestCase) => {
    setExpandedIds((p) => ({ ...p, [tc.id]: true }));
    setFailingId(null);
    setDelegatingId(tc.id);
    setDelegateInput('');
  };

  const openFailComposer = (tc: TestCase) => {
    setExpandedIds((p) => ({ ...p, [tc.id]: true }));
    setDelegatingId(null);
    setFailingId(tc.id);
    setFailNote(tc.evidence ?? '');
  };

  return (
    <div class="flex h-full flex-col bg-canvas">
      {/* Toolbar: Filters Left, Actions Right */}
      <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border px-4 py-2 shrink-0">
        <div class="flex items-center gap-2">
          <div class="inline-flex h-6 items-center rounded-md border border-border bg-surface p-0.5 text-2xs">
            <button
              type="button"
              onClick={() => setTestsStageFilter('all')}
              class={`rounded px-2 py-0.5 tabular-nums transition cursor-pointer ${
                testsStageFilter() === 'all'
                  ? 'bg-surface-2 text-fg font-medium'
                  : 'text-fg-subtle hover:text-fg-muted'
              }`}
            >
              All <span class="text-fg-subtle ml-0.5">{stageCounts().all}</span>
            </button>
            <button
              type="button"
              onClick={() => setTestsStageFilter('local')}
              class={`rounded px-2 py-0.5 tabular-nums transition cursor-pointer ${
                testsStageFilter() === 'local'
                  ? 'bg-surface-2 text-fg font-medium'
                  : 'text-fg-subtle hover:text-fg-muted'
              }`}
            >
              Local{' '}
              <span class="text-fg-subtle ml-0.5">{stageCounts().local}</span>
            </button>
            <button
              type="button"
              onClick={() => setTestsStageFilter('post_deploy')}
              class={`rounded px-2 py-0.5 tabular-nums transition cursor-pointer ${
                testsStageFilter() === 'post_deploy'
                  ? 'bg-surface-2 text-fg font-medium'
                  : 'text-fg-subtle hover:text-fg-muted'
              }`}
            >
              Post-deploy{' '}
              <span class="text-fg-subtle ml-0.5">
                {stageCounts().postDeploy}
              </span>
            </button>
          </div>

          <Show when={hasAnyPassed()}>
            <button
              type="button"
              aria-pressed={hidePassed()}
              onClick={() => setHidePassed((v) => !v)}
              class={`inline-flex h-6 items-center rounded-md border px-2 text-2xs transition cursor-pointer ${
                hidePassed()
                  ? 'border-border-strong bg-surface-2 text-fg font-medium'
                  : 'border-transparent text-fg-muted hover:bg-surface-2 hover:text-fg'
              }`}
            >
              Pending only
            </button>
          </Show>
        </div>

        <div class="flex flex-wrap items-center gap-1">
          <Show when={expandableVisibleIds().length > 0}>
            <button
              type="button"
              onClick={toggleExpandAll}
              class="inline-flex h-6 items-center rounded px-2 text-2xs text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
            >
              {allExpanded() ? 'Collapse' : 'Expand'}
            </button>
            <div class="mx-0.5 h-3.5 w-px bg-border" />
          </Show>

          <button
            type="button"
            onClick={() => void generateTestsWithAgent()}
            title="Ask Claude to generate test cases from current changes & issues"
            class="inline-flex h-6 items-center gap-1 rounded px-2 text-2xs text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
          >
            <IconSend class="h-2.5 w-2.5" />
            <span>Generate</span>
          </button>

          <Show when={stageTests().length > 0}>
            <button
              type="button"
              onClick={handleCopyMarkdown}
              title="Copy checklist as Markdown for PR description"
              class="inline-flex h-6 items-center gap-1 rounded px-2 text-2xs text-fg-muted hover:bg-surface-2 hover:text-fg transition cursor-pointer"
            >
              <Show when={copied()} fallback={<IconCopy class="h-3 w-3" />}>
                <IconCheck class="h-3 w-3 text-ok" />
              </Show>
              <span>{copied() ? 'Copied' : 'Copy MD'}</span>
            </button>
          </Show>

          <button
            type="button"
            onClick={() => setAddOpen((v) => !v)}
            class={`inline-flex h-6 items-center gap-1 rounded px-2 text-2xs transition cursor-pointer ${
              addOpen()
                ? 'bg-surface-2 text-fg font-medium'
                : 'text-fg-muted hover:bg-surface-2 hover:text-fg'
            }`}
          >
            <IconPlus class="h-3 w-3" />
            <span>Add</span>
          </button>

          <Show when={pendingAgentCount() > 0}>
            <button
              type="button"
              onClick={() =>
                void runAgentTests(
                  agentTests()
                    .filter(
                      (t) => t.status === 'pending' || t.status === 'failed',
                    )
                    .map((t) => t.id),
                )
              }
              class="inline-flex h-6 items-center gap-1 rounded bg-primary-bg px-2.5 text-2xs font-medium text-primary-fg hover:bg-primary-hover transition cursor-pointer"
            >
              <IconPlay class="h-2.5 w-2.5" />
              <span>Run {pendingAgentCount()}</span>
            </button>
          </Show>
        </div>
      </div>

      {/* Inline Add Test Strip */}
      <Show when={addOpen()}>
        <form
          onSubmit={handleAddSubmit}
          class="border-b border-border bg-surface/60 px-4 py-2.5 space-y-2 shrink-0"
        >
          <div class="flex items-center gap-2">
            <input
              type="text"
              autofocus
              value={newTitle()}
              onInput={(e) => setNewTitle(e.currentTarget.value)}
              placeholder="What should be verified?"
              class="min-w-0 flex-1 rounded border border-border-strong bg-canvas px-2.5 py-1 text-xs text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
            />
            <div class="inline-flex rounded border border-border bg-canvas p-0.5 text-2xs shrink-0">
              <button
                type="button"
                onClick={() => setNewOwner('agent')}
                class={`rounded px-2 py-0.5 transition cursor-pointer ${
                  newOwner() === 'agent'
                    ? 'bg-surface-2 text-fg font-medium'
                    : 'text-fg-subtle hover:text-fg'
                }`}
              >
                Claude
              </button>
              <button
                type="button"
                onClick={() => setNewOwner('user')}
                class={`rounded px-2 py-0.5 transition cursor-pointer ${
                  newOwner() === 'user'
                    ? 'bg-surface-2 text-fg font-medium'
                    : 'text-fg-subtle hover:text-fg'
                }`}
              >
                Manual
              </button>
            </div>
            <div class="inline-flex rounded border border-border bg-canvas p-0.5 text-2xs shrink-0">
              <button
                type="button"
                onClick={() => setNewStage('local')}
                class={`rounded px-2 py-0.5 transition cursor-pointer ${
                  newStage() === 'local'
                    ? 'bg-surface-2 text-fg font-medium'
                    : 'text-fg-subtle hover:text-fg'
                }`}
              >
                Local
              </button>
              <button
                type="button"
                onClick={() => setNewStage('post_deploy')}
                class={`rounded px-2 py-0.5 transition cursor-pointer ${
                  newStage() === 'post_deploy'
                    ? 'bg-surface-2 text-fg font-medium'
                    : 'text-fg-subtle hover:text-fg'
                }`}
              >
                Post-deploy
              </button>
            </div>
          </div>

          <div class="flex items-center gap-2">
            <input
              type="text"
              value={newExpected()}
              onInput={(e) => setNewExpected(e.currentTarget.value)}
              placeholder={
                newOwner() === 'agent'
                  ? 'Optional command (e.g. go test -run TestFoo ./...)'
                  : 'Optional expected outcome'
              }
              class="min-w-0 flex-1 rounded border border-border bg-canvas px-2.5 py-1 text-xs text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
            />
            <button
              type="button"
              onClick={() => setAddOpen(false)}
              class="rounded px-2 py-1 text-2xs text-fg-muted hover:text-fg cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!newTitle().trim()}
              class="rounded bg-primary-bg px-2.5 py-1 text-2xs font-medium text-primary-fg hover:bg-primary-hover disabled:opacity-40 cursor-pointer"
            >
              Add test
            </button>
          </div>
        </form>
      </Show>

      {/* Main Checklist Body */}
      <div class="flex-1 overflow-y-auto select-text">
        <Show
          when={filteredTests().length > 0}
          fallback={
            <div class="flex h-full flex-col items-center justify-center gap-2 px-6 text-center">
              <Show
                when={hidePassed() && stageTests().length > 0}
                fallback={
                  <>
                    <p class="text-[13px] font-medium text-fg-muted">
                      No{' '}
                      {testsStageFilter() === 'post_deploy'
                        ? 'post-deploy '
                        : ''}
                      test cases yet
                    </p>
                    <p class="max-w-xs text-xs text-fg-subtle leading-relaxed">
                      Track Claude-run verification commands alongside your own
                      manual QA checks for local changes and staging deploys.
                    </p>
                    <div class="mt-1 flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => void generateTestsWithAgent()}
                        class="inline-flex items-center gap-1 rounded bg-primary-bg px-2.5 py-1 text-xs font-medium text-primary-fg hover:bg-primary-hover transition cursor-pointer"
                      >
                        <IconSend class="h-3 w-3" />
                        <span>Generate with Claude</span>
                      </button>
                      <button
                        type="button"
                        onClick={() => setAddOpen(true)}
                        class="inline-flex items-center gap-1 rounded border border-border-strong bg-surface px-2.5 py-1 text-xs text-fg hover:bg-surface-2 transition cursor-pointer"
                      >
                        <IconPlus class="h-3 w-3" />
                        <span>Add test case</span>
                      </button>
                    </div>
                  </>
                }
              >
                <p class="text-[13px] font-medium text-fg-muted">
                  All {stageTests().length} test cases passed
                </p>
                <button
                  type="button"
                  onClick={() => setHidePassed(false)}
                  class="mt-1 rounded border border-border-strong bg-surface px-2.5 py-1 text-xs text-fg hover:bg-surface-2 transition cursor-pointer"
                >
                  Show all tests
                </button>
              </Show>
            </div>
          }
        >
          {/* Section 1: Claude / Agent-Verifiable */}
          <Show when={agentTests().length > 0}>
            <section>
              <TestSectionHeader
                label="Claude"
                passed={agentPassed()}
                total={agentTests().length}
                collapsed={isClaudeCollapsed()}
                onToggle={() =>
                  setClaudeCollapsedOverride(!isClaudeCollapsed())
                }
              />

              <Show when={!isClaudeCollapsed()}>
                <div class="divide-y divide-border/50">
                  <For each={agentTests()}>
                    {(tc) => {
                      const expanded = () => Boolean(expandedIds()[tc.id]);
                      const canExpand = () => hasRowDetails(tc);
                      const isCommandPreview = () =>
                        !tc.evidence && Boolean(tc.command) && tc.status === 'pending';
                      const previewText = () =>
                        tc.status === 'failed' || tc.status === 'passed'
                          ? tc.evidence || tc.command || tc.expected
                          : tc.command || tc.expected;
                      return (
                        <div
                          class={`group border-l-2 transition-colors ${
                            expanded()
                              ? 'border-l-accent/60 bg-surface/45'
                              : 'border-l-transparent hover:bg-surface/40'
                          }`}
                        >
                          <div
                            role="button"
                            tabIndex={0}
                            onClick={() => toggleExpand(tc.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                toggleExpand(tc.id);
                              }
                            }}
                            class="flex items-start gap-2.5 px-4 py-3 cursor-pointer"
                          >
                            <TestStatusGlyph tc={tc} />

                            <div class="min-w-0 flex-1">
                              <div class="flex items-baseline gap-2 flex-wrap">
                                <span
                                  class={`text-[13px] leading-snug ${
                                    tc.status === 'passed'
                                      ? 'text-fg-muted'
                                      : tc.status === 'failed'
                                        ? 'font-medium text-danger'
                                        : 'font-medium text-fg'
                                  }`}
                                >
                                  {tc.title}
                                </span>
                                <Show when={tc.stage === 'post_deploy'}>
                                  <span class="rounded border border-info-border/50 bg-info-bg/30 px-1 py-px font-mono-code text-[10px] leading-none text-info">
                                    post-deploy
                                  </span>
                                </Show>
                              </div>

                              <Show when={!expanded() && previewText()}>
                                <p
                                  class={`mt-1 truncate text-xs leading-normal ${
                                    tc.status === 'failed'
                                      ? 'text-danger/90'
                                      : isCommandPreview()
                                        ? 'font-mono-code text-fg-muted'
                                        : 'text-fg-muted'
                                  }`}
                                >
                                  <Show
                                    when={!isCommandPreview()}
                                    fallback={previewText()}
                                  >
                                    <RichInlineText text={previewText()!} />
                                  </Show>
                                </p>
                              </Show>
                            </div>

                            <div class="flex items-center gap-1 shrink-0 pt-0.5">
                              <Show when={!expanded()}>
                                <div
                                  onClick={(e) => e.stopPropagation()}
                                  class={`flex items-center gap-1 ${
                                    tc.status === 'running'
                                      ? 'opacity-100'
                                      : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                                  } transition-opacity`}
                                >
                                  <Show when={tc.status !== 'running'}>
                                    <button
                                      type="button"
                                      onClick={() => void runAgentTests([tc.id])}
                                      title="Run test case with Claude"
                                      class="rounded px-1.5 py-0.5 text-2xs text-fg-muted hover:bg-surface-2 hover:text-fg cursor-pointer"
                                    >
                                      {tc.status === 'failed' ? 'Retry' : 'Run'}
                                    </button>
                                  </Show>
                                  <Show when={tc.status !== 'failed'}>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void setTestStatus(
                                          tc.id,
                                          'failed',
                                          tc.evidence || 'Marked failed',
                                        )
                                      }
                                      title="Mark failed"
                                      class="rounded px-1.5 py-0.5 text-2xs text-fg-subtle hover:bg-surface-2 hover:text-danger cursor-pointer"
                                    >
                                      Fail
                                    </button>
                                  </Show>
                                  <button
                                    type="button"
                                    aria-label="Delete test case"
                                    onClick={() => void removeTestCase(tc.id)}
                                    class="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-danger cursor-pointer"
                                  >
                                    <IconX class="h-3 w-3" />
                                  </button>
                                </div>
                              </Show>

                              <Show when={canExpand()}>
                                <span class="ml-0.5 text-fg-subtle">
                                  <Show
                                    when={expanded()}
                                    fallback={
                                      <IconChevronRight class="h-3.5 w-3.5" />
                                    }
                                  >
                                    <IconChevronDown class="h-3.5 w-3.5" />
                                  </Show>
                                </span>
                              </Show>
                            </div>
                          </div>

                          <Show when={expanded()}>
                            <div class="pl-10 pr-4 pb-3.5 pt-0.5 space-y-3">
                              <div class="max-w-[68ch] space-y-3">
                                <TestDetailsBody tc={tc} />
                              </div>

                              <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                                <div class="flex flex-wrap items-center gap-1.5">
                                  <Show when={tc.status !== 'running'}>
                                    <button
                                      type="button"
                                      onClick={() => void runAgentTests([tc.id])}
                                      class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                                    >
                                      <IconPlay class="h-2.5 w-2.5" />
                                      <span>
                                        {tc.status === 'failed' ? 'Retry' : 'Run'}
                                      </span>
                                    </button>
                                  </Show>
                                  <Show when={tc.status === 'failed'}>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void sendFailedTestToAgent(
                                          tc,
                                          tc.evidence ?? '',
                                        )
                                      }
                                      class="inline-flex items-center gap-1 rounded border border-info-border/50 bg-info-bg/40 px-2 py-0.5 text-2xs font-medium text-info hover:brightness-110 transition cursor-pointer"
                                    >
                                      <IconSend class="h-2.5 w-2.5" />
                                      <span>Fix with Claude</span>
                                    </button>
                                  </Show>
                                  <Show when={tc.status !== 'failed'}>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void setTestStatus(
                                          tc.id,
                                          'failed',
                                          tc.evidence || 'Marked failed',
                                        )
                                      }
                                      class="rounded px-2 py-0.5 text-2xs text-fg-subtle hover:bg-surface-2 hover:text-danger transition cursor-pointer"
                                    >
                                      Mark failed
                                    </button>
                                  </Show>
                                </div>

                                <button
                                  type="button"
                                  onClick={() => void removeTestCase(tc.id)}
                                  class="rounded px-2 py-0.5 text-2xs text-fg-subtle hover:bg-surface-2 hover:text-danger transition cursor-pointer"
                                >
                                  Delete
                                </button>
                              </div>
                            </div>
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </Show>
            </section>
          </Show>

          {/* Section 2: Manual QA (User) */}
          <Show when={userTests().length > 0}>
            <section
              class={agentTests().length > 0 ? 'border-t border-border' : ''}
            >
              <TestSectionHeader
                label="Manual QA"
                passed={userPassed()}
                total={userTests().length}
                collapsed={userCollapsed()}
                onToggle={() => setUserCollapsed((v) => !v)}
              />

              <Show when={!userCollapsed()}>
                <div class="divide-y divide-border/50">
                  <For each={userTests()}>
                    {(tc) => {
                      const expanded = () => Boolean(expandedIds()[tc.id]);
                      const isFailing = () => failingId() === tc.id;
                      const isDelegating = () => delegatingId() === tc.id;
                      const previewText = () =>
                        tc.status === 'failed' && tc.evidence
                          ? tc.evidence
                          : tc.evidence || tc.expected;
                      return (
                        <div
                          class={`group border-l-2 transition-colors ${
                            expanded()
                              ? 'border-l-accent/60 bg-surface/45'
                              : 'border-l-transparent hover:bg-surface/40'
                          }`}
                        >
                          <div
                            role="button"
                            tabIndex={0}
                            onClick={() => toggleExpand(tc.id)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter' || e.key === ' ') {
                                e.preventDefault();
                                toggleExpand(tc.id);
                              }
                            }}
                            class="flex items-start gap-2.5 px-4 py-3 cursor-pointer"
                          >
                            <button
                              type="button"
                              role="checkbox"
                              aria-checked={tc.status === 'passed'}
                              aria-label={`Mark "${tc.title}" as ${
                                tc.status === 'passed' ? 'pending' : 'passed'
                              }`}
                              onClick={(e) => {
                                e.stopPropagation();
                                toggleManualTest(tc.id);
                              }}
                              class={`mt-[2px] flex h-4 w-4 shrink-0 items-center justify-center rounded border transition cursor-pointer ${
                                tc.status === 'passed'
                                  ? 'border-ok-border bg-ok-bg text-ok'
                                  : tc.status === 'failed'
                                    ? 'border-danger-border bg-danger-bg text-danger'
                                    : tc.status === 'running'
                                      ? 'border-accent/60 bg-canvas'
                                      : 'border-fg-subtle/60 bg-canvas hover:border-accent'
                              }`}
                            >
                              <Show when={tc.status === 'passed'}>
                                <IconCheck class="h-2.5 w-2.5" />
                              </Show>
                              <Show when={tc.status === 'failed'}>
                                <IconX class="h-2.5 w-2.5" />
                              </Show>
                              <Show when={tc.status === 'running'}>
                                <span class="h-2 w-2 rounded-full bg-accent animate-pulse" />
                              </Show>
                            </button>

                            <div class="min-w-0 flex-1">
                              <div class="flex items-baseline gap-2 flex-wrap">
                                <span
                                  class={`text-[13px] leading-snug ${
                                    tc.status === 'passed'
                                      ? 'text-fg-muted'
                                      : tc.status === 'failed'
                                        ? 'font-medium text-danger'
                                        : 'font-medium text-fg'
                                  }`}
                                >
                                  {tc.title}
                                </span>
                                <Show when={tc.stage === 'post_deploy'}>
                                  <span class="rounded border border-info-border/50 bg-info-bg/30 px-1 py-px font-mono-code text-[10px] leading-none text-info">
                                    post-deploy
                                  </span>
                                </Show>
                                <Show
                                  when={
                                    !expanded() && tc.steps && tc.steps.length > 0
                                  }
                                >
                                  <span class="font-mono-code text-[11px] text-fg-subtle">
                                    {tc.steps!.length} steps
                                  </span>
                                </Show>
                              </div>

                              <Show when={!expanded() && previewText()}>
                                <p
                                  class={`mt-1 truncate text-xs leading-normal ${
                                    tc.status === 'failed'
                                      ? 'text-danger/90'
                                      : 'text-fg-muted'
                                  }`}
                                >
                                  <RichInlineText text={previewText()!} />
                                </p>
                              </Show>
                            </div>

                            <div class="flex items-center gap-1 shrink-0 pt-0.5">
                              <Show when={!expanded()}>
                                <div
                                  onClick={(e) => e.stopPropagation()}
                                  class={`flex items-center gap-1 ${
                                    tc.status === 'running'
                                      ? 'opacity-100'
                                      : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'
                                  } transition-opacity`}
                                >
                                  <Show when={tc.status !== 'running'}>
                                    <button
                                      type="button"
                                      onClick={() => openDelegateComposer(tc)}
                                      title="Send to Claude with optional token, reset link, or note"
                                      class="rounded px-1.5 py-0.5 text-2xs text-fg-muted hover:bg-surface-2 hover:text-fg cursor-pointer"
                                    >
                                      Ask Claude
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => openFailComposer(tc)}
                                      class="rounded px-1.5 py-0.5 text-2xs text-fg-subtle hover:bg-surface-2 hover:text-danger cursor-pointer"
                                    >
                                      Fail
                                    </button>
                                  </Show>
                                  <button
                                    type="button"
                                    aria-label="Delete test case"
                                    onClick={() => void removeTestCase(tc.id)}
                                    class="rounded p-1 text-fg-subtle hover:bg-surface-2 hover:text-danger cursor-pointer"
                                  >
                                    <IconX class="h-3 w-3" />
                                  </button>
                                </div>
                              </Show>

                              <span class="ml-0.5 text-fg-subtle">
                                <Show
                                  when={expanded()}
                                  fallback={
                                    <IconChevronRight class="h-3.5 w-3.5" />
                                  }
                                >
                                  <IconChevronDown class="h-3.5 w-3.5" />
                                </Show>
                              </span>
                            </div>
                          </div>

                          <Show when={expanded()}>
                            <div class="pl-10 pr-4 pb-3.5 pt-0.5 space-y-3">
                              <div class="max-w-[68ch] space-y-3">
                                <TestDetailsBody
                                  tc={tc}
                                  hideEvidence={isFailing()}
                                />

                                <Show when={isDelegating()}>
                                  <form
                                    onSubmit={(e) => {
                                      e.preventDefault();
                                      void delegateTestToAgent(
                                        tc,
                                        delegateInput(),
                                      );
                                      setDelegatingId(null);
                                      setDelegateInput('');
                                    }}
                                    class="flex items-center gap-1.5 pt-0.5"
                                  >
                                    <input
                                      type="text"
                                      autofocus
                                      value={delegateInput()}
                                      onInput={(e) =>
                                        setDelegateInput(e.currentTarget.value)
                                      }
                                      placeholder="Optional input for Claude (token, reset link, cookie, note)..."
                                      class="min-w-0 flex-1 rounded border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => {
                                        setDelegatingId(null);
                                        setDelegateInput('');
                                      }}
                                      class="rounded px-2 py-1 text-2xs text-fg-muted hover:text-fg cursor-pointer"
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="submit"
                                      class="inline-flex items-center gap-1 rounded bg-primary-bg px-2.5 py-1.5 text-2xs font-medium text-primary-fg hover:bg-primary-hover cursor-pointer"
                                    >
                                      <IconPlay class="h-2.5 w-2.5" />
                                      <span>Run with Claude</span>
                                    </button>
                                  </form>
                                </Show>

                                <Show when={isFailing()}>
                                  <form
                                    onSubmit={(e) => {
                                      e.preventDefault();
                                      submitFailNote(tc, true);
                                    }}
                                    class="flex items-center gap-1.5 pt-0.5"
                                  >
                                    <input
                                      type="text"
                                      autofocus
                                      value={failNote()}
                                      onInput={(e) =>
                                        setFailNote(e.currentTarget.value)
                                      }
                                      placeholder="What went wrong?"
                                      class="min-w-0 flex-1 rounded border border-border-strong bg-canvas px-2.5 py-1.5 text-xs text-fg placeholder:text-fg-subtle outline-none focus:border-accent"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => setFailingId(null)}
                                      class="rounded px-2 py-1 text-2xs text-fg-muted hover:text-fg cursor-pointer"
                                    >
                                      Cancel
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => submitFailNote(tc, false)}
                                      class="rounded border border-danger-border bg-danger-bg px-2 py-1.5 text-2xs font-medium text-danger cursor-pointer"
                                    >
                                      Mark failed
                                    </button>
                                    <button
                                      type="submit"
                                      class="inline-flex items-center gap-1 rounded bg-primary-bg px-2.5 py-1.5 text-2xs font-medium text-primary-fg hover:bg-primary-hover cursor-pointer"
                                    >
                                      <IconSend class="h-2.5 w-2.5" />
                                      <span>Fail &amp; send</span>
                                    </button>
                                  </form>
                                </Show>
                              </div>

                              <Show when={!isFailing() && !isDelegating()}>
                                <div class="flex flex-wrap items-center justify-between gap-2 pt-1">
                                  <div class="flex flex-wrap items-center gap-1.5">
                                    <Show when={tc.status !== 'running'}>
                                      <button
                                        type="button"
                                        onClick={() => toggleManualTest(tc.id)}
                                        class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                                      >
                                        <IconCheck class="h-2.5 w-2.5" />
                                        <span>
                                          {tc.status === 'passed'
                                            ? 'Mark pending'
                                            : 'Mark passed'}
                                        </span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => openDelegateComposer(tc)}
                                        class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                                      >
                                        <IconSend class="h-2.5 w-2.5" />
                                        <span>Ask Claude</span>
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => openFailComposer(tc)}
                                        class="rounded px-2 py-0.5 text-2xs text-fg-subtle hover:bg-surface-2 hover:text-danger transition cursor-pointer"
                                      >
                                        Fail
                                      </button>
                                    </Show>
                                  </div>

                                  <button
                                    type="button"
                                    onClick={() => void removeTestCase(tc.id)}
                                    class="rounded px-2 py-0.5 text-2xs text-fg-subtle hover:bg-surface-2 hover:text-danger transition cursor-pointer"
                                  >
                                    Delete
                                  </button>
                                </div>
                              </Show>
                            </div>
                          </Show>
                        </div>
                      );
                    }}
                  </For>
                </div>
              </Show>
            </section>
          </Show>
        </Show>
      </div>
    </div>
  );
}
