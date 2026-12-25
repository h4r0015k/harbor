import { createMemo, createSignal, For, Show } from 'solid-js';
import { IconCheck, IconCopy, IconExternal } from '../Icons';
import {
  BINARY_TARGETS,
  type BinaryTargetId,
  DAEMON_ONLY_CMD,
  HARBOR_RELEASES_LATEST_URL,
  HARBOR_VERSION,
  SOURCE_BUILD_CMD,
} from './hostedData';

export interface HostedQuickStartProps {
  copiedKey: string | null;
  onCopy: (key: string, text: string) => void;
  selectedTarget: BinaryTargetId;
  onSelectTarget: (id: BinaryTargetId) => void;
}

export function HostedQuickStart(props: HostedQuickStartProps) {
  const [secondaryTab, setSecondaryTab] = createSignal<'source' | 'daemon'>(
    'source',
  );

  const activeBinary = createMemo(
    () =>
      BINARY_TARGETS.find((t) => t.id === props.selectedTarget) ??
      BINARY_TARGETS[0],
  );

  const secondaryCommand = () =>
    secondaryTab() === 'source' ? SOURCE_BUILD_CMD : DAEMON_ONLY_CMD;

  return (
    <section id="quickstart" class="mt-14 scroll-mt-16" aria-labelledby="qs-heading">
      <div class="mb-4 flex flex-wrap items-baseline justify-between gap-3">
        <div>
          <h2
            id="qs-heading"
            class="text-[17px] font-semibold tracking-[-0.02em] text-fg"
          >
            Run Harbor Locally
          </h2>
          <p class="mt-0.5 text-xs text-fg-muted">
            Grab a standalone {HARBOR_VERSION} binary with embedded UI, or build
            from source.
          </p>
        </div>
        <a
          href={HARBOR_RELEASES_LATEST_URL}
          target="_blank"
          rel="noreferrer"
          class="inline-flex items-center gap-1 font-mono-code text-xs text-fg-muted hover:text-fg hover:underline"
        >
          <span>All {HARBOR_VERSION} archives &amp; checksums</span>
          <IconExternal class="h-3 w-3" />
        </a>
      </div>

      <div class="grid grid-cols-1 lg:grid-cols-[1.15fr_0.85fr] gap-3.5">
        {/* Primary: Prebuilt Release Binary */}
        <div class="flex flex-col overflow-hidden rounded-lg border border-border-strong bg-canvas">
          <div class="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-surface px-3.5 py-2">
            <div class="flex items-center gap-2">
              <span class="rounded bg-ok-bg px-1.5 py-0.5 font-mono-code text-[10px] font-semibold text-ok border border-ok-border">
                Recommended
              </span>
              <span class="text-xs font-semibold text-fg">
                Download {HARBOR_VERSION} binary
              </span>
            </div>
            <button
              type="button"
              onClick={() => props.onCopy('qs-binary', activeBinary().command)}
              class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
            >
              <Show
                when={props.copiedKey === 'qs-binary'}
                fallback={<IconCopy class="h-3 w-3" />}
              >
                <IconCheck class="h-3 w-3 text-ok" />
              </Show>
              <span class={props.copiedKey === 'qs-binary' ? 'text-ok' : ''}>
                {props.copiedKey === 'qs-binary' ? 'Copied' : 'Copy'}
              </span>
            </button>
          </div>

          <div class="flex flex-wrap items-center gap-1 border-b border-border/70 bg-surface/50 px-3.5 py-2">
            <For each={BINARY_TARGETS}>
              {(target) => {
                const active = () => props.selectedTarget === target.id;
                return (
                  <button
                    type="button"
                    onClick={() => props.onSelectTarget(target.id)}
                    class={`rounded px-2 py-1 text-[11px] font-medium transition cursor-pointer ${
                      active()
                        ? 'bg-surface-3 text-fg shadow-[inset_0_0_0_1px_var(--border-strong)]'
                        : 'text-fg-muted hover:bg-surface-2 hover:text-fg'
                    }`}
                  >
                    {target.label}
                  </button>
                );
              }}
            </For>
          </div>

          <div class="flex flex-1 flex-col justify-between p-3.5">
            <pre class="m-0 overflow-x-auto font-mono-code text-xs leading-relaxed text-fg">
              {activeBinary().command}
            </pre>
            <div class="mt-3 space-y-1 border-t border-border/60 pt-2.5 text-xs text-fg-muted">
              <p>
                Open{' '}
                <code class="rounded border border-border bg-surface-2 px-1 font-mono-code text-[0.9em] text-fg">
                  http://127.0.0.1:7777
                </code>{' '}
                — includes Go daemon, MCP bridge, and embedded SolidJS UI.
              </p>
              <Show when={activeBinary().isMac}>
                <p class="text-2xs text-fg-subtle">
                  macOS unsigned binary: if Gatekeeper prompts, run{' '}
                  <code class="rounded border border-border bg-surface-2 px-1 font-mono-code text-fg-muted">
                    xattr -d com.apple.quarantine ./harbor
                  </code>
                  .
                </p>
              </Show>
            </div>
          </div>
        </div>

        {/* Secondary: Source / Hosted Daemon */}
        <div class="flex flex-col overflow-hidden rounded-lg border border-border bg-canvas">
          <div class="flex items-center justify-between gap-2 border-b border-border bg-surface px-3.5 py-2">
            <div class="inline-flex items-center gap-1">
              <button
                type="button"
                onClick={() => setSecondaryTab('source')}
                class={`rounded px-2 py-0.5 text-xs font-medium transition cursor-pointer ${
                  secondaryTab() === 'source'
                    ? 'bg-surface-3 text-fg shadow-[inset_0_0_0_1px_var(--border-strong)]'
                    : 'text-fg-muted hover:text-fg'
                }`}
              >
                Build from source
              </button>
              <button
                type="button"
                onClick={() => setSecondaryTab('daemon')}
                class={`rounded px-2 py-0.5 text-xs font-medium transition cursor-pointer ${
                  secondaryTab() === 'daemon'
                    ? 'bg-surface-3 text-fg shadow-[inset_0_0_0_1px_var(--border-strong)]'
                    : 'text-fg-muted hover:text-fg'
                }`}
              >
                Hosted UI + Daemon
              </button>
            </div>
            <button
              type="button"
              onClick={() => props.onCopy('qs-secondary', secondaryCommand())}
              class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
            >
              <Show
                when={props.copiedKey === 'qs-secondary'}
                fallback={<IconCopy class="h-3 w-3" />}
              >
                <IconCheck class="h-3 w-3 text-ok" />
              </Show>
              <span class={props.copiedKey === 'qs-secondary' ? 'text-ok' : ''}>
                {props.copiedKey === 'qs-secondary' ? 'Copied' : 'Copy'}
              </span>
            </button>
          </div>

          <div class="flex flex-1 flex-col justify-between p-3.5">
            <pre class="m-0 overflow-x-auto font-mono-code text-xs leading-relaxed text-fg-muted">
              {secondaryCommand()}
            </pre>
            <p class="mt-3 border-t border-border/60 pt-2.5 text-xs text-fg-muted">
              {secondaryTab() === 'source' ? (
                <>
                  Compiles the embedded UI and{' '}
                  <code class="rounded border border-border bg-surface-2 px-1 font-mono-code text-[0.9em] text-fg">
                    ./harbor
                  </code>{' '}
                  binary locally (requires Go 1.27 and Node.js).
                </>
              ) : (
                <>
                  Skip Node.js completely — start the Go daemon, then click{' '}
                  <strong class="text-fg">Connect local</strong> in the header
                  above to attach this hosted UI to{' '}
                  <code class="rounded border border-border bg-surface-2 px-1 font-mono-code text-[0.9em] text-fg">
                    127.0.0.1:7777
                  </code>
                  .
                </>
              )}
            </p>
          </div>
        </div>
      </div>

      <p class="mt-3 text-xs text-fg-subtle">
        Requires Claude Code CLI (
        <code class="rounded border border-border bg-surface-2 px-1 font-mono-code text-fg-muted">
          claude
        </code>
        ). Optional: GitHub CLI (
        <code class="rounded border border-border bg-surface-2 px-1 font-mono-code text-fg-muted">
          gh
        </code>
        ) for PR threads, CI checks, and deployments.
      </p>
    </section>
  );
}
