import { For, Show } from 'solid-js';
import type { TestCase } from '../../types';
import {
  IconCheck,
  IconChevronDown,
  IconChevronRight,
  IconX,
} from '../Icons';
import { RichInlineText } from '../RichInlineText';

export function hasRowDetails(tc: TestCase): boolean {
  return Boolean(
    tc.command ||
      tc.expected ||
      tc.evidence ||
      tc.filePath ||
      (tc.steps && tc.steps.length > 0),
  );
}

export function TestStatusGlyph(props: { tc: TestCase }) {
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

export function TestSectionHeader(props: {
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

export function TestDetailsBody(props: { tc: TestCase; hideEvidence?: boolean }) {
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

export function formatTestsMarkdown(tests: TestCase[]): string {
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
