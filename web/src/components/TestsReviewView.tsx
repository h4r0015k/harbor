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
  IconCopy,
  IconPlay,
  IconPlus,
  IconSend,
} from './Icons';
import { AddTestForm } from './tests/AddTestForm';
import { AgentTestRow } from './tests/AgentTestRow';
import { ManualTestRow } from './tests/ManualTestRow';
import {
  formatTestsMarkdown,
  hasRowDetails,
  TestSectionHeader,
} from './tests/TestRowPrimitives';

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
    setFailNote(tc.status === 'failed' ? (tc.evidence ?? '') : '');
  };

  const toggleAddForm = (forceOpen?: boolean) => {
    const nextOpen = forceOpen !== undefined ? forceOpen : !addOpen();
    if (nextOpen) {
      setNewStage(
        testsStageFilter() === 'post_deploy' ? 'post_deploy' : 'local',
      );
    }
    setAddOpen(nextOpen);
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
            onClick={() => toggleAddForm()}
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
        <AddTestForm
          title={newTitle()}
          owner={newOwner()}
          stage={newStage()}
          expected={newExpected()}
          onTitleInput={setNewTitle}
          onOwnerChange={setNewOwner}
          onStageChange={setNewStage}
          onExpectedInput={setNewExpected}
          onCancel={() => setAddOpen(false)}
          onSubmit={handleAddSubmit}
        />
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
                        onClick={() => toggleAddForm(true)}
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
                    {(tc) => (
                      <AgentTestRow
                        tc={tc}
                        expanded={Boolean(expandedIds()[tc.id])}
                        onToggleExpand={() => toggleExpand(tc.id)}
                        onRun={() => void runAgentTests([tc.id])}
                        onMarkFailed={() =>
                          void setTestStatus(
                            tc.id,
                            'failed',
                            tc.status === 'failed'
                              ? tc.evidence || 'Marked failed'
                              : 'Marked failed',
                          )
                        }
                        onSendFailed={() =>
                          void sendFailedTestToAgent(tc, tc.evidence ?? '')
                        }
                        onDelete={() => void removeTestCase(tc.id)}
                      />
                    )}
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
                    {(tc) => (
                      <ManualTestRow
                        tc={tc}
                        expanded={Boolean(expandedIds()[tc.id])}
                        isFailing={failingId() === tc.id}
                        isDelegating={delegatingId() === tc.id}
                        failNote={failNote()}
                        delegateInput={delegateInput()}
                        onToggleExpand={() => toggleExpand(tc.id)}
                        onToggleManual={() => toggleManualTest(tc.id)}
                        onOpenDelegate={() => openDelegateComposer(tc)}
                        onOpenFail={() => openFailComposer(tc)}
                        onDelete={() => void removeTestCase(tc.id)}
                        onDelegateInput={setDelegateInput}
                        onCancelDelegate={() => {
                          setDelegatingId(null);
                          setDelegateInput('');
                        }}
                        onSubmitDelegate={() => {
                          void delegateTestToAgent(tc, delegateInput());
                          setDelegatingId(null);
                          setDelegateInput('');
                        }}
                        onFailNoteInput={setFailNote}
                        onCancelFail={() => setFailingId(null)}
                        onSubmitFail={(sendToAgent) =>
                          submitFailNote(tc, sendToAgent)
                        }
                      />
                    )}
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
