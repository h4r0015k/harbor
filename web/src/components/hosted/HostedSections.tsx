import { For, Show } from 'solid-js';
import { IconHarbor } from '../Icons';
import {
  ARCH_NODES,
  type BinaryTargetId,
  HARBOR_RELEASE_URL,
  HARBOR_REPO_URL,
  HARBOR_VERSION,
  HOSTED_FAQS,
  PRINCIPLES,
  type ScenarioId,
  WORKFLOW_CARDS,
} from './hostedData';
import { HostedQuickStart } from './HostedQuickStart';

export interface HostedSectionsProps {
  copiedKey: string | null;
  onCopy: (key: string, text: string) => void;
  selectedTarget: BinaryTargetId;
  onSelectTarget: (id: BinaryTargetId) => void;
  onTryScenario: (id: ScenarioId) => void;
}

export function HostedSections(props: HostedSectionsProps) {
  return (
    <>
      {/* Architecture & Design Principles */}
      <section id="architecture" class="mt-14 scroll-mt-16" aria-labelledby="arch-heading">
        <div class="mb-4 flex flex-wrap items-baseline justify-between gap-3">
          <h2
            id="arch-heading"
            class="text-[17px] font-semibold tracking-[-0.02em] text-fg"
          >
            Why a Local PTY Web UI
          </h2>
          <span class="font-mono-code text-xs text-fg-subtle">
            PTY + Hooks + MCP + fsnotify
          </span>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          <For each={PRINCIPLES}>
            {(item) => (
              <div class="flex flex-col rounded-lg border border-border bg-canvas p-4">
                <div class="font-mono-code text-[11px] tracking-wide text-accent">
                  {item.tag}
                </div>
                <h3 class="mt-1.5 text-md font-semibold tracking-tight text-fg">
                  {item.title}
                </h3>
                <p class="mt-1.5 text-sm leading-relaxed text-fg-muted">
                  {item.body}
                </p>
              </div>
            )}
          </For>
        </div>

        <div
          aria-label="Local architecture"
          class="mt-3.5 grid grid-cols-1 md:grid-cols-[1fr_auto_1fr_auto_1fr] items-stretch gap-3 rounded-lg border border-border bg-surface px-4 py-3.5"
        >
          <For each={ARCH_NODES}>
            {(node, idx) => (
              <>
                <Show when={idx() > 0}>
                  <div
                    aria-hidden="true"
                    class="flex items-center justify-center font-mono-code text-xs text-fg-subtle rotate-90 md:rotate-0"
                  >
                    ⇄
                  </div>
                </Show>
                <div class="flex flex-col justify-center rounded-md border border-border bg-canvas px-3.5 py-2.5">
                  <div class="text-xs font-semibold text-fg">{node.title}</div>
                  <div class="mt-0.5 font-mono-code text-2xs text-fg-subtle">
                    {node.meta}
                  </div>
                </div>
              </>
            )}
          </For>
        </div>
      </section>

      {/* Interactive Workflow Breakdown */}
      <section id="workflows" class="mt-14 scroll-mt-16" aria-labelledby="how-heading">
        <div class="mb-4 flex flex-wrap items-baseline justify-between gap-3">
          <div>
            <h2
              id="how-heading"
              class="text-[17px] font-semibold tracking-[-0.02em] text-fg"
            >
              Plans, Live Diffs, PRs &amp; Deploy Gates in One View
            </h2>
            <p class="mt-0.5 text-xs text-fg-muted">
              Click any workflow below to jump straight to that view in the live
              preview above.
            </p>
          </div>
          <span class="font-mono-code text-xs text-fg-subtle">
            6 tabs · zero external cloud
          </span>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
          <For each={WORKFLOW_CARDS}>
            {(card) => (
              <button
                type="button"
                onClick={() => props.onTryScenario(card.scenario)}
                class="group flex flex-col justify-between rounded-lg border border-border bg-canvas p-4 text-left transition hover:border-border-strong hover:bg-surface/40 cursor-pointer"
              >
                <div>
                  <div class="flex items-center justify-between gap-2">
                    <span class="font-mono-code text-2xs tracking-wide text-accent">
                      {card.num} · {card.tag}
                    </span>
                    <span class="font-mono-code text-[11px] text-fg-subtle opacity-0 group-hover:opacity-100 transition">
                      Preview ↑
                    </span>
                  </div>
                  <h3 class="mt-1.5 text-md font-semibold tracking-tight text-fg">
                    {card.title}
                  </h3>
                  <p class="mt-1.5 text-sm leading-relaxed text-fg-muted">
                    {card.body}
                  </p>
                </div>
              </button>
            )}
          </For>
        </div>
      </section>

      <HostedQuickStart
        copiedKey={props.copiedKey}
        onCopy={props.onCopy}
        selectedTarget={props.selectedTarget}
        onSelectTarget={props.onSelectTarget}
      />

      {/* Technical FAQ */}
      <section id="faq" class="mt-14 scroll-mt-16" aria-labelledby="faq-heading">
        <div class="mb-4 flex flex-wrap items-baseline justify-between gap-3">
          <h2
            id="faq-heading"
            class="text-[17px] font-semibold tracking-[-0.02em] text-fg"
          >
            Frequently Asked Questions
          </h2>
          <span class="font-mono-code text-xs text-fg-subtle">
            PTY · Worktrees · Privacy
          </span>
        </div>

        <div class="space-y-2">
          <For each={HOSTED_FAQS}>
            {(item) => (
              <details class="rounded-lg border border-border bg-canvas px-4 py-3">
                <summary class="cursor-pointer list-none text-sm font-medium text-fg flex items-center justify-between gap-3">
                  <span>{item.q}</span>
                  <span class="font-mono-code text-xs text-fg-subtle shrink-0">+</span>
                </summary>
                <p class="mt-2 text-sm leading-relaxed text-fg-muted">
                  {item.a}
                </p>
              </details>
            )}
          </For>
        </div>
      </section>

      {/* Footer */}
      <footer class="mt-14 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-5 text-xs text-fg-subtle">
        <span class="inline-flex items-center gap-2">
          <IconHarbor class="h-3.5 w-3.5" />
          <span>Harbor {HARBOR_VERSION} · Open-source local web UI for Claude Code</span>
        </span>
        <span class="flex flex-wrap items-center gap-4">
          <a
            href="https://nikhilsahani.com/"
            class="hover:text-fg hover:underline"
          >
            nikhilsahani.com
          </a>
          <a
            href={HARBOR_RELEASE_URL}
            target="_blank"
            rel="noreferrer"
            class="hover:text-fg hover:underline"
          >
            Releases
          </a>
          <a
            href={HARBOR_REPO_URL}
            target="_blank"
            rel="noreferrer"
            class="hover:text-fg hover:underline"
          >
            GitHub
          </a>
          <a
            href={`${HARBOR_REPO_URL}/issues`}
            target="_blank"
            rel="noreferrer"
            class="hover:text-fg hover:underline"
          >
            Issues
          </a>
        </span>
      </footer>
    </>
  );
}
