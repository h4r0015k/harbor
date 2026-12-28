import { createMemo, createSignal, For, onCleanup, onMount, Show } from 'solid-js';
import { daemonBaseUrl } from '../lib/api';
import { getThemeDefinition } from '../lib/themes';
import { useDismissible } from '../lib/useDismissible';
import {
  checkLocalDaemon,
  collapseToSinglePane,
  connectToLocalDaemon,
  cycleTheme,
  localDaemonDetected,
  newAgentModalOpen,
  openAgentInSplit,
  openSecrets,
  resetPreviewState,
  reviewTab,
  secretsOpen,
  selectAgent,
  setNewAgentModalOpen,
  setReviewTab,
  state,
  theme,
  workspacePanes,
} from '../store/harborStore';
import {
  IconCheck,
  IconCopy,
  IconGitHub,
  IconHarbor,
  IconLayoutFull,
  IconLayoutStd,
  IconMoon,
  IconRotate,
  IconSun,
} from './Icons';
import { HostedSections } from './hosted/HostedSections';
import {
  BINARY_TARGETS,
  type BinaryTargetId,
  detectDefaultBinaryTarget,
  HARBOR_RELEASE_URL,
  HARBOR_REPO_URL,
  HARBOR_VERSION,
  SCENARIOS,
  type ScenarioId,
} from './hosted/hostedData';
import { type MobileWorkbenchPane, Workbench } from './Workbench';

const MOBILE_PANES: { id: MobileWorkbenchPane; label: string }[] = [
  { id: 'sessions', label: 'Sessions' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'review', label: 'Review' },
];

function Code(props: { children: string }) {
  return (
    <code class="rounded border border-border bg-surface-2 px-1 font-mono-code text-[0.9em] text-fg">
      {props.children}
    </code>
  );
}

export function HostedLanding() {
  const [mobilePane, setMobilePane] =
    createSignal<MobileWorkbenchPane>('review');
  const [copiedKey, setCopiedKey] = createSignal<string | null>(null);
  const [selectedTarget, setSelectedTarget] = createSignal<BinaryTargetId>(
    detectDefaultBinaryTarget(),
  );
  const [expandedPreview, setExpandedPreview] = createSignal(false);
  const [connectOpen, setConnectOpen] = createSignal(false);
  const [daemonInput, setDaemonInput] = createSignal(daemonBaseUrl());
  const [connecting, setConnecting] = createSignal(false);
  const [connectError, setConnectError] = createSignal<string | null>(null);
  let copyTimer: number | undefined;

  useDismissible(
    connectOpen,
    () => '[data-connect-anchor]',
    () => setConnectOpen(false),
  );

  const currentTheme = () => getThemeDefinition(theme());

  const activeBinary = createMemo(
    () =>
      BINARY_TARGETS.find((t) => t.id === selectedTarget()) ?? BINARY_TARGETS[0],
  );

  const activeScenario = createMemo<ScenarioId>(() => {
    if (secretsOpen()) return 'secrets';
    if (newAgentModalOpen() || workspacePanes().length > 1) return 'spawn';
    const tab = reviewTab();
    if (tab === 'local') return 'changes';
    if (tab === 'issues' || tab === 'pr') return 'issues';
    if (tab === 'tests') return 'tests';
    if (tab === 'deploy') return 'deploy';
    return 'plan';
  });

  const activeScenarioHint = () =>
    SCENARIOS.find((s) => s.id === activeScenario())?.hint ?? SCENARIOS[0].hint;

  const copyText = (key: string, text: string) => {
    void navigator.clipboard?.writeText(text);
    setCopiedKey(key);
    window.clearTimeout(copyTimer);
    copyTimer = window.setTimeout(() => {
      setCopiedKey(null);
    }, 1400);
  };

  onMount(() => {
    void (async () => {
      const reachable = await checkLocalDaemon();
      const params = new URLSearchParams(window.location.search);
      if (reachable && (params.get('connect') === '1' || params.has('daemon'))) {
        await connectToLocalDaemon();
      }
    })();

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && expandedPreview()) {
        setExpandedPreview(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    onCleanup(() => {
      window.clearTimeout(copyTimer);
      window.removeEventListener('keydown', onKeyDown);
    });
  });

  const applyScenario = (id: ScenarioId) => {
    if (id === 'secrets') {
      setNewAgentModalOpen(false);
      openSecrets();
      setMobilePane('terminal');
      return;
    }
    selectAgent('agent-auth-refresh');
    if (id === 'plan') {
      setReviewTab('plan');
      collapseToSinglePane('agent-auth-refresh');
      setNewAgentModalOpen(false);
      setMobilePane('review');
    } else if (id === 'changes') {
      setReviewTab('local');
      collapseToSinglePane('agent-auth-refresh');
      setNewAgentModalOpen(false);
      setMobilePane('review');
    } else if (id === 'issues') {
      setReviewTab('issues');
      collapseToSinglePane('agent-auth-refresh');
      setNewAgentModalOpen(false);
      setMobilePane('review');
    } else if (id === 'tests') {
      setReviewTab('tests');
      collapseToSinglePane('agent-auth-refresh');
      setNewAgentModalOpen(false);
      setMobilePane('review');
    } else if (id === 'deploy') {
      setReviewTab('deploy');
      collapseToSinglePane('agent-auth-refresh');
      setNewAgentModalOpen(false);
      setMobilePane('review');
    } else {
      const other = state.agents.find((a) => a.id !== 'agent-auth-refresh');
      if (other) {
        openAgentInSplit(other.id, 'right');
      }
      setNewAgentModalOpen(false);
      setMobilePane('terminal');
    }
  };

  const tryScenarioAndScroll = (id: ScenarioId) => {
    applyScenario(id);
    document
      .getElementById('preview')
      ?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  const handleConnectClick = async () => {
    if (localDaemonDetected()) {
      setConnecting(true);
      setConnectError(null);
      const ok = await connectToLocalDaemon(daemonBaseUrl());
      setConnecting(false);
      if (!ok) {
        setConnectOpen(true);
        setConnectError('Local daemon did not respond. Check address below.');
      }
      return;
    }
    setDaemonInput(daemonBaseUrl());
    setConnectError(null);
    setConnectOpen((v) => !v);
  };

  const handleConnectSubmit = async (e: SubmitEvent) => {
    e.preventDefault();
    setConnecting(true);
    setConnectError(null);
    const ok = await connectToLocalDaemon(daemonInput());
    setConnecting(false);
    if (!ok) {
      setConnectError(
        `No valid Harbor daemon reachable at ${daemonInput().trim() || '127.0.0.1:7777'}.`,
      );
      return;
    }
    setConnectOpen(false);
  };

  const handleReset = () => {
    setMobilePane('review');
    void resetPreviewState();
  };

  return (
    <div class="min-h-screen bg-[var(--page-bg)] text-fg">
      {/* Sticky Navigation */}
      <header class="sticky top-0 z-40 h-[52px] border-b border-border bg-[var(--nav-bg)] backdrop-blur-md">
        <div class="mx-auto flex h-full max-w-[1400px] items-center justify-between gap-4 px-4 sm:px-6">
          <div class="flex items-center gap-2.5 min-w-0">
            <a href="#top" class="inline-flex items-center gap-2.5 min-w-0">
              <span class="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border-strong bg-surface text-accent">
                <IconHarbor class="h-3.5 w-3.5" />
              </span>
              <span class="font-mono-code text-[15px] font-bold tracking-tight text-fg">
                harbor
              </span>
            </a>
            <a
              href={HARBOR_RELEASE_URL}
              target="_blank"
              rel="noreferrer"
              class="hidden sm:inline-flex items-center rounded border border-border bg-surface px-1.5 py-0.5 font-mono-code text-[10px] text-fg-muted hover:border-border-strong hover:text-fg transition"
            >
              {HARBOR_VERSION}
            </a>
          </div>

          <nav aria-label="Primary" class="flex items-center gap-1.5 sm:gap-2">
            <a
              href="#architecture"
              class="hidden md:inline-flex h-[30px] items-center rounded-md px-2.5 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg transition"
            >
              How it works
            </a>
            <a
              href="#quickstart"
              class="hidden sm:inline-flex h-[30px] items-center rounded-md px-2.5 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg transition"
            >
              Download
            </a>
            <a
              href={HARBOR_REPO_URL}
              target="_blank"
              rel="noreferrer"
              class="inline-flex h-[30px] items-center gap-1.5 rounded-md px-2.5 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg transition"
            >
              <IconGitHub class="h-3.5 w-3.5" />
              <span class="hidden sm:inline">GitHub</span>
            </a>

            <button
              type="button"
              onClick={cycleTheme}
              aria-label={`Switch theme (${currentTheme().name})`}
              title={`Theme: ${currentTheme().name} (Alt+T)`}
              class="inline-flex h-[30px] w-[30px] items-center justify-center rounded-md border border-border bg-surface text-fg-muted hover:border-border-strong hover:bg-surface-2 hover:text-fg transition cursor-pointer"
            >
              <Show
                when={currentTheme().colorScheme === 'light'}
                fallback={<IconSun class="h-3.5 w-3.5" />}
              >
                <IconMoon class="h-3.5 w-3.5" />
              </Show>
            </button>

            <div class="relative" data-connect-anchor>
              <button
                type="button"
                onClick={() => void handleConnectClick()}
                disabled={connecting()}
                class={`inline-flex h-[30px] items-center gap-1.5 rounded-md border px-2.5 text-xs font-medium transition cursor-pointer ${
                  localDaemonDetected()
                    ? 'border-ok-border bg-ok-bg text-ok hover:brightness-110'
                    : 'border-border bg-surface text-fg-muted hover:border-border-strong hover:bg-surface-2 hover:text-fg'
                }`}
              >
                <span
                  class={`h-1.5 w-1.5 rounded-full ${
                    localDaemonDetected() ? 'bg-ok' : 'bg-fg-subtle'
                  }`}
                />
                <span>{connecting() ? 'Connecting...' : 'Connect local'}</span>
              </button>

              <Show when={connectOpen()}>
                <div
                  role="dialog"
                  aria-label="Connect to local Harbor daemon"
                  class="absolute right-0 mt-2 w-[310px] rounded-lg border border-border-strong bg-surface p-3 shadow-2xl z-50"
                >
                  <div class="text-xs font-semibold text-fg">
                    Connect to local Harbor daemon
                  </div>
                  <p class="mt-1 text-2xs text-fg-muted">
                    Use this hosted UI directly against your local{' '}
                    <Code>harbor</Code> process.
                  </p>
                  <form onSubmit={handleConnectSubmit} class="mt-2.5 space-y-2">
                    <input
                      type="url"
                      value={daemonInput()}
                      onInput={(e) => setDaemonInput(e.currentTarget.value)}
                      placeholder="http://127.0.0.1:7777"
                      class="w-full rounded border border-border-strong bg-canvas px-2.5 py-1.5 font-mono-code text-xs text-fg outline-none focus:border-accent"
                    />
                    <Show when={connectError()}>
                      {(err) => (
                        <div class="text-2xs text-warn">
                          {err()} Start it with <Code>./harbor</Code> or{' '}
                          <Code>go run ./cmd/harbor</Code>.
                        </div>
                      )}
                    </Show>
                    <div class="flex items-center justify-end gap-1.5">
                      <button
                        type="button"
                        onClick={() => setConnectOpen(false)}
                        class="rounded border border-border px-2.5 py-1 text-2xs text-fg-muted hover:text-fg cursor-pointer"
                      >
                        Close
                      </button>
                      <button
                        type="submit"
                        disabled={connecting()}
                        class="rounded bg-primary-bg px-2.5 py-1 text-2xs font-semibold text-primary-fg hover:bg-primary-hover cursor-pointer"
                      >
                        {connecting() ? 'Connecting...' : 'Connect'}
                      </button>
                    </div>
                  </form>
                </div>
              </Show>
            </div>
          </nav>
        </div>
      </header>

      {/* Compact Editorial Hero */}
      <section id="top" class="hero-grid-bg border-b border-border">
        <div class="mx-auto flex max-w-[1400px] flex-wrap items-end justify-between gap-6 px-4 py-6 sm:px-6">
          <div class="max-w-[700px]">
            <div class="mb-2 inline-flex items-center gap-2 font-mono-code text-[11px] text-fg-muted">
              <span class="text-accent">{HARBOR_VERSION}</span>
              <span aria-hidden="true">·</span>
              <span>macOS &amp; Linux</span>
              <span aria-hidden="true">·</span>
              <span>Single Go binary</span>
              <span aria-hidden="true">·</span>
              <span>Zero cloud</span>
            </div>
            <h1 class="text-[28px] sm:text-[34px] font-bold leading-[1.12] tracking-[-0.035em] text-fg">
              Local Web UI for Parallel Claude Code Sessions.
            </h1>
            <p class="mt-2 max-w-[66ch] text-md text-fg-muted">
              Steer multiple Claude Code sessions from one local Go
              binary—without losing versioned plan diffs, off-plan file edits,
              PR threads, QA checks, or deploy gates in terminal scrollback.
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => copyText('hero-install', activeBinary().command)}
              title={`Copy ${activeBinary().label} install command`}
              class="inline-flex h-[34px] items-center gap-2.5 rounded-md border border-border-strong bg-canvas px-3 font-mono-code text-xs text-fg-muted hover:border-fg-subtle hover:text-fg transition cursor-pointer"
            >
              <span class="truncate max-w-[260px] sm:max-w-[340px]">
                $ curl -LO .../{activeBinary().archive}
              </span>
              <span
                class={`inline-flex items-center gap-1 font-sans text-2xs shrink-0 ${
                  copiedKey() === 'hero-install' ? 'text-ok' : 'text-fg-subtle'
                }`}
              >
                <Show
                  when={copiedKey() === 'hero-install'}
                  fallback={<IconCopy class="h-3 w-3" />}
                >
                  <IconCheck class="h-3 w-3" />
                </Show>
                <span>
                  {copiedKey() === 'hero-install' ? 'Copied' : 'Copy'}
                </span>
              </span>
            </button>
            <a
              href="#quickstart"
              class="inline-flex h-[34px] items-center rounded-md bg-primary-bg px-3.5 text-xs font-semibold text-primary-fg hover:bg-primary-hover transition"
            >
              Download {HARBOR_VERSION}
            </a>
          </div>
        </div>
      </section>

      <main class="mx-auto max-w-[1400px] px-4 pb-14 pt-4 sm:px-6">
        {/* Guided Workflow Bar */}
        <div id="preview" class="mb-2.5 space-y-2 scroll-mt-16">
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div
              role="tablist"
              aria-label="Workflow views"
              class="inline-flex flex-wrap items-center gap-0.5 rounded-[7px] border border-border bg-surface p-[3px]"
            >
              <For each={SCENARIOS}>
                {(sc) => {
                  const active = () => activeScenario() === sc.id;
                  return (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={active()}
                      onClick={() => applyScenario(sc.id)}
                      class={`h-[26px] rounded-[5px] px-2.5 text-xs font-medium transition cursor-pointer ${
                        active()
                          ? 'bg-surface-3 text-fg shadow-[inset_0_0_0_1px_var(--border-strong)]'
                          : 'text-fg-muted hover:bg-surface-2 hover:text-fg'
                      }`}
                    >
                      {sc.label}
                    </button>
                  );
                }}
              </For>
            </div>

            <div class="hidden sm:inline-flex items-center gap-1.5 font-mono-code text-[11px] text-fg-subtle">
              <span class="h-1.5 w-1.5 rounded-full bg-ok" />
              <span>Live interactive preview</span>
            </div>
          </div>

          <div class="flex items-center gap-2 text-xs text-fg-muted">
            <span class="font-mono-code text-2xs font-semibold uppercase tracking-wider text-accent shrink-0">
              Try
            </span>
            <span>{activeScenarioHint()}</span>
          </div>
        </div>

        <Show when={expandedPreview()}>
          <div
            onClick={() => setExpandedPreview(false)}
            class="fixed inset-0 z-40 bg-black/60 backdrop-blur-[2px]"
          />
        </Show>

        {/* Framed Real SolidJS Workbench */}
        <section
          aria-label="Harbor Interactive Preview"
          class={
            expandedPreview()
              ? 'fixed inset-3 z-50 flex flex-col overflow-hidden rounded-[9px] border border-border-strong bg-canvas shadow-[var(--workbench-shadow)]'
              : 'flex h-[clamp(560px,calc(100vh-195px),760px)] flex-col overflow-hidden rounded-[9px] border border-border-strong bg-canvas shadow-[var(--workbench-shadow)]'
          }
        >
          <div class="flex h-8 shrink-0 items-center justify-between gap-3 border-b border-border bg-surface px-3">
            <div class="flex items-center gap-1.5" aria-hidden="true">
              <span class="h-[9px] w-[9px] rounded-full border border-border-strong bg-surface-2" />
              <span class="h-[9px] w-[9px] rounded-full border border-border-strong bg-surface-2" />
              <span class="h-[9px] w-[9px] rounded-full border border-border-strong bg-surface-2" />
            </div>
            <div class="flex items-center gap-2 font-mono-code text-2xs text-fg-subtle">
              <span>harbor</span>
              <span>·</span>
              <span>127.0.0.1:7777</span>
            </div>
            <div class="flex items-center gap-2">
              <span class="hidden sm:inline text-2xs text-fg-subtle">
                Press{' '}
                <kbd class="rounded border border-border bg-surface-2 px-1 font-mono-code text-fg">
                  ?
                </kbd>{' '}
                for shortcuts
              </span>
              <button
                type="button"
                onClick={handleReset}
                title="Reset workspace"
                class="inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
              >
                <IconRotate class="h-3 w-3" />
                <span>Reset</span>
              </button>
              <button
                type="button"
                onClick={() => setExpandedPreview((v) => !v)}
                title={
                  expandedPreview()
                    ? 'Exit full preview (Esc)'
                    : 'Expand preview'
                }
                class="hidden sm:inline-flex items-center gap-1 rounded border border-border bg-canvas px-2 py-0.5 text-2xs text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
              >
                <Show
                  when={expandedPreview()}
                  fallback={<IconLayoutFull class="h-3 w-3" />}
                >
                  <IconLayoutStd class="h-3 w-3" />
                </Show>
                <span>{expandedPreview() ? 'Exit' : 'Expand'}</span>
              </button>
            </div>
          </div>

          {/* Mobile Pane Switcher (< lg) */}
          <div
            role="tablist"
            aria-label="Workbench panes"
            class="flex lg:hidden h-9 shrink-0 items-center gap-1 border-b border-border bg-surface px-2"
          >
            <For each={MOBILE_PANES}>
              {(pane) => (
                <button
                  type="button"
                  role="tab"
                  aria-selected={mobilePane() === pane.id}
                  onClick={() => setMobilePane(pane.id)}
                  class={`flex-1 h-[26px] rounded-[5px] text-xs font-medium transition cursor-pointer ${
                    mobilePane() === pane.id
                      ? 'bg-surface-3 text-fg'
                      : 'text-fg-muted hover:text-fg'
                  }`}
                >
                  {pane.label}
                </button>
              )}
            </For>
          </div>

          <Workbench embedded mobilePane={mobilePane()} />
        </section>

        <HostedSections
          copiedKey={copiedKey()}
          onCopy={copyText}
          selectedTarget={selectedTarget()}
          onSelectTarget={setSelectedTarget}
          onTryScenario={tryScenarioAndScroll}
        />
      </main>
    </div>
  );
}
