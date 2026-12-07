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
  openOverview,
  openSecrets,
  overviewOpen,
  resetPreviewState,
  reviewTab,
  secretsOpen,
  selectAgent,
  setNewAgentModalOpen,
  setReviewTab,
  setShortcutsModalOpen,
  state,
  theme,
  workspacePanes,
} from '../store/harborStore';
import {
  IconCheck,
  IconCopy,
  IconGitHub,
  IconHarbor,
  IconKeyboard,
  IconMoon,
  IconRotate,
  IconSun,
} from './Icons';
import { type MobileWorkbenchPane, Workbench } from './Workbench';

type ScenarioId =
  | 'plan'
  | 'changes'
  | 'issues'
  | 'tests'
  | 'deploy'
  | 'overview'
  | 'secrets'
  | 'spawn';

const SCENARIOS: { id: ScenarioId; label: string; hint: string }[] = [
  {
    id: 'plan',
    label: 'Plan Diff',
    hint: 'Inspect the v1 → v2 diff badge, edit or skip a step, acknowledge risks, or queue answers and Send for v3.',
  },
  {
    id: 'changes',
    label: 'Changes',
    hint: 'Review live hunks across api-server and web-app, toggle viewed state, or click a gutter + to queue line feedback.',
  },
  {
    id: 'issues',
    label: 'Issues & PR',
    hint: 'Triage ranked findings, inspect fixed/deferred statuses, or switch to PR for live CI checks and inline review threads.',
  },
  {
    id: 'tests',
    label: 'Tests',
    hint: 'Inspect agent-verified checks, expand post-deploy manual QA steps, or delegate a test to Claude with inline input.',
  },
  {
    id: 'deploy',
    label: 'Deploy',
    hint: 'Approve a pending production gate, open the in-pane deploy composer, or send failed run logs straight to Claude.',
  },
  {
    id: 'overview',
    label: 'Overview',
    hint: 'Track GitHub PRs merged, opened, and reviewed today alongside workspace pulse and sessions needing attention.',
  },
  {
    id: 'secrets',
    label: 'Secrets',
    hint: 'Store encrypted dev/staging logins, tokens, and URLs locally — reveal, copy, or toggle MCP access per key.',
  },
  {
    id: 'spawn',
    label: 'Multi-Agent',
    hint: 'Run agent terminals side-by-side, drag sessions from the left rail into panes, or click + to spawn a new session.',
  },
];

const MOBILE_PANES: { id: MobileWorkbenchPane; label: string }[] = [
  { id: 'sessions', label: 'Sessions' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'review', label: 'Review' },
];

const ARCH_NODES = [
  {
    title: 'Claude Code (PTY + MCP)',
    meta: 'harbor_submit_plan · harbor_upsert_tests · harbor_get_secret',
  },
  {
    title: 'Harbor Go Binary',
    meta: '127.0.0.1:7777 · embedded UI · AES-256-GCM vault · gh',
  },
  { title: 'Browser Workbench', meta: 'SolidJS · xterm.js · ws stream' },
];

const SINGLE_BINARY_QUICKSTART = `git clone https://github.com/h4r0015k/harbor.git
cd harbor
(cd web && npm install) && make build
./harbor`;

const DAEMON_ONLY_QUICKSTART = `git clone https://github.com/h4r0015k/harbor.git
cd harbor
go run ./cmd/harbor`;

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

  const activeScenario = createMemo<ScenarioId>(() => {
    if (overviewOpen()) return 'overview';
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
    onCleanup(() => window.clearTimeout(copyTimer));
  });

  const applyScenario = (id: ScenarioId) => {
    if (id === 'overview') {
      setNewAgentModalOpen(false);
      openOverview();
      setMobilePane('terminal');
      return;
    }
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
          <a href="#top" class="inline-flex items-center gap-2.5 min-w-0">
            <span class="inline-flex h-6 w-6 items-center justify-center rounded-md border border-border-strong bg-surface text-accent">
              <IconHarbor class="h-3.5 w-3.5" />
            </span>
            <span class="font-mono-code text-[15px] font-bold tracking-tight text-fg">
              harbor
            </span>
          </a>

          <nav aria-label="Primary" class="flex items-center gap-2">
            <a
              href="#quickstart"
              class="hidden sm:inline-flex h-[30px] items-center rounded-md px-2.5 text-xs text-fg-muted hover:bg-surface-2 hover:text-fg transition"
            >
              Quickstart
            </a>
            <a
              href="https://github.com/h4r0015k/harbor"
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

            <button
              type="button"
              onClick={() => setShortcutsModalOpen(true)}
              title="Shortcuts & appearance (?)"
              class="hidden sm:inline-flex h-[30px] items-center gap-1.5 rounded-md border border-border bg-surface px-2.5 text-xs text-fg-muted hover:border-border-strong hover:bg-surface-2 hover:text-fg transition cursor-pointer"
            >
              <IconKeyboard class="h-3.5 w-3.5" />
              <span>Appearance</span>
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
        <div class="mx-auto flex max-w-[1400px] flex-wrap items-end justify-between gap-6 px-4 py-5 sm:px-6">
          <div class="max-w-[680px]">
            <h1 class="text-[26px] sm:text-[32px] font-bold leading-[1.15] tracking-[-0.035em] text-fg">
              Steer Claude Code without flying blind.
            </h1>
            <p class="mt-1.5 max-w-[65ch] text-md text-fg-muted">
              Inspect versioned plans before edits land, catch off-plan diffs in
              real time, triage issues, QA checklists, and live GitHub PRs, and
              manage deployments, stats, and encrypted dev secrets — all from one
              local daemon.
            </p>
          </div>

          <div class="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                copyText(
                  'hero-clone',
                  'git clone https://github.com/h4r0015k/harbor.git',
                )
              }
              title="Copy git clone command"
              class="inline-flex h-[34px] items-center gap-2.5 rounded-md border border-border-strong bg-canvas px-3 font-mono-code text-xs text-fg-muted hover:border-fg-subtle hover:text-fg transition cursor-pointer"
            >
              <span>$ git clone github.com/h4r0015k/harbor</span>
              <span
                class={`inline-flex items-center gap-1 font-sans text-2xs ${
                  copiedKey() === 'hero-clone' ? 'text-ok' : 'text-fg-subtle'
                }`}
              >
                <Show
                  when={copiedKey() === 'hero-clone'}
                  fallback={<IconCopy class="h-3 w-3" />}
                >
                  <IconCheck class="h-3 w-3" />
                </Show>
                <span>{copiedKey() === 'hero-clone' ? 'Copied' : 'Copy'}</span>
              </span>
            </button>
            <a
              href="#quickstart"
              class="inline-flex h-[34px] items-center rounded-md bg-primary-bg px-3.5 text-xs font-semibold text-primary-fg hover:bg-primary-hover transition"
            >
              Run locally
            </a>
          </div>
        </div>
      </section>

      <main class="mx-auto max-w-[1400px] px-4 pb-14 pt-3.5 sm:px-6">
        {/* Guided Workflow Bar */}
        <div class="mb-2.5 space-y-2">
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

          <div class="flex items-center gap-2 text-xs text-fg-muted">
            <span class="font-mono-code text-2xs font-semibold uppercase tracking-wider text-accent shrink-0">
              Try
            </span>
            <span>{activeScenarioHint()}</span>
          </div>
        </div>

        {/* Framed Real SolidJS Workbench */}
        <section
          aria-label="Harbor Workbench"
          class="flex h-[clamp(520px,calc(100vh-230px),720px)] flex-col overflow-hidden rounded-[9px] border border-border-strong bg-canvas shadow-[var(--workbench-shadow)]"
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
            <div class="flex items-center gap-2.5">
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

        {/* How Harbor Works */}
        <section class="mt-11" aria-labelledby="how-heading">
          <div class="mb-3.5 flex flex-wrap items-baseline justify-between gap-3">
            <h2
              id="how-heading"
              class="text-[16px] font-semibold tracking-[-0.02em] text-fg"
            >
              How Harbor Works
            </h2>
            <span class="font-mono-code text-xs text-fg-subtle">
              PTY + MCP + fsnotify + GitHub CLI
            </span>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-2 overflow-hidden rounded-lg border border-border bg-canvas">
            <div class="border-b border-border md:border-r p-5">
              <div class="mb-1.5 font-mono-code text-2xs tracking-wide text-accent">
                01 · Versioned Plans &amp; Gates
              </div>
              <h3 class="mb-1.5 text-md font-semibold tracking-tight text-fg">
                Review <Code>v1 → v2</Code> diffs, not overwritten prose
              </h3>
              <p class="text-sm leading-relaxed text-fg-muted">
                Agents submit structured plans through{' '}
                <Code>harbor_submit_plan</Code>. Inspect added, edited, and
                removed steps between versions, edit or skip steps inline, and
                require open decisions and risk checks before execution starts.
              </p>
            </div>

            <div class="border-b border-border p-5">
              <div class="mb-1.5 font-mono-code text-2xs tracking-wide text-accent">
                02 · Live Diff &amp; Scope Guard
              </div>
              <h3 class="mb-1.5 text-md font-semibold tracking-tight text-fg">
                Catch off-plan changes while the agent writes
              </h3>
              <p class="text-sm leading-relaxed text-fg-muted">
                Harbor watches linked repositories and worktrees with{' '}
                <Code>fsnotify</Code>, tracks per-file viewed state, highlights
                files modified outside the approved plan, and queues
                line-anchored review notes into Claude&apos;s PTY.
              </p>
            </div>

            <div class="border-b border-border md:border-r p-5">
              <div class="mb-1.5 font-mono-code text-2xs tracking-wide text-accent">
                03 · Issues &amp; Live GitHub PRs
              </div>
              <h3 class="mb-1.5 text-md font-semibold tracking-tight text-fg">
                Triage findings, track resolutions &amp; PR threads
              </h3>
              <p class="text-sm leading-relaxed text-fg-muted">
                Rank findings from <Code>CRITICAL</Code> to <Code>LOW</Code>,
                mark fixed or deferred items resolved via{' '}
                <Code>harbor_update_issue</Code>, auto-link pushed branch PRs,
                and post inline comments via <Code>gh</Code>.
              </p>
            </div>

            <div class="border-b border-border p-5">
              <div class="mb-1.5 font-mono-code text-2xs tracking-wide text-accent">
                04 · Tests &amp; Manual QA
              </div>
              <h3 class="mb-1.5 text-md font-semibold tracking-tight text-fg">
                Separate Claude verification from manual QA
              </h3>
              <p class="text-sm leading-relaxed text-fg-muted">
                Publish local and post-deploy test checklists via{' '}
                <Code>harbor_upsert_tests</Code>. Keep passing agent runs tidy,
                track manual QA items step by step, or delegate a test to Claude
                with inline tokens and context.
              </p>
            </div>

            <div class="border-b md:border-b-0 md:border-r border-border p-5">
              <div class="mb-1.5 font-mono-code text-2xs tracking-wide text-accent">
                05 · GitHub Deployments &amp; Gates
              </div>
              <h3 class="mb-1.5 text-md font-semibold tracking-tight text-fg">
                Dispatch workflows, approve gates &amp; debug runs
              </h3>
              <p class="text-sm leading-relaxed text-fg-muted">
                Inspect active environments for touched repos, approve or reject
                pending protection gates, trigger workflows from an in-pane
                composer, and send failed run logs to Claude on{' '}
                <Code>127.0.0.1:7777</Code>.
              </p>
            </div>

            <div class="p-5">
              <div class="mb-1.5 font-mono-code text-2xs tracking-wide text-accent">
                06 · Overview &amp; Encrypted Secrets
              </div>
              <h3 class="mb-1.5 text-md font-semibold tracking-tight text-fg">
                Daily PR pulse &amp; AES-256-GCM dev vault
              </h3>
              <p class="text-sm leading-relaxed text-fg-muted">
                Review GitHub PR activity, approvals, and sessions needing
                attention in Overview, and store encrypted dev/staging logins,
                tokens, and URLs with per-key <Code>MCP On</Code> access for{' '}
                <Code>harbor_get_secret</Code>.
              </p>
            </div>
          </div>

          {/* Minimal Architecture Strip */}
          <div
            aria-label="Local architecture"
            class="mt-5 grid grid-cols-1 md:grid-cols-[1fr_auto_1fr_auto_1fr] items-center gap-3 rounded-lg border border-border bg-surface px-5 py-4"
          >
            <For each={ARCH_NODES}>
              {(node, idx) => (
                <>
                  <Show when={idx() > 0}>
                    <div
                      aria-hidden="true"
                      class="text-center font-mono-code text-xs text-fg-subtle rotate-90 md:rotate-0"
                    >
                      ⇄
                    </div>
                  </Show>
                  <div class="rounded-md border border-border bg-canvas px-3.5 py-2.5">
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

        {/* Quick Start */}
        <section id="quickstart" class="mt-11" aria-labelledby="qs-heading">
          <div class="mb-3.5 flex flex-wrap items-baseline justify-between gap-3">
            <h2
              id="qs-heading"
              class="text-[16px] font-semibold tracking-[-0.02em] text-fg"
            >
              Quick Start
            </h2>
            <span class="text-xs text-fg-subtle">
              One Go binary with embedded UI, or connect this hosted page to a
              local daemon
            </span>
          </div>

          <div class="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div class="overflow-hidden rounded-lg border border-border bg-canvas">
              <div class="flex items-center justify-between border-b border-border bg-surface px-3.5 py-2 text-xs font-semibold text-fg">
                <span>1. Single binary (API + embedded UI)</span>
                <button
                  type="button"
                  onClick={() =>
                    copyText('qs-single', SINGLE_BINARY_QUICKSTART)
                  }
                  class="rounded border border-border bg-canvas px-2 py-0.5 text-2xs font-normal text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                >
                  {copiedKey() === 'qs-single' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div class="p-3.5">
                <pre class="m-0 overflow-x-auto font-mono-code text-xs leading-relaxed text-fg-muted">
                  {SINGLE_BINARY_QUICKSTART}
                </pre>
                <p class="mt-2.5 text-xs text-fg-muted">
                  Serves both API and UI on <Code>http://127.0.0.1:7777</Code> —
                  no separate frontend server.
                </p>
              </div>
            </div>

            <div class="overflow-hidden rounded-lg border border-border bg-canvas">
              <div class="flex items-center justify-between border-b border-border bg-surface px-3.5 py-2 text-xs font-semibold text-fg">
                <span>2. Or daemon only + hosted UI (no Node.js)</span>
                <button
                  type="button"
                  onClick={() =>
                    copyText('qs-daemon', DAEMON_ONLY_QUICKSTART)
                  }
                  class="rounded border border-border bg-canvas px-2 py-0.5 text-2xs font-normal text-fg-muted hover:border-border-strong hover:text-fg transition cursor-pointer"
                >
                  {copiedKey() === 'qs-daemon' ? 'Copied' : 'Copy'}
                </button>
              </div>
              <div class="p-3.5">
                <pre class="m-0 overflow-x-auto font-mono-code text-xs leading-relaxed text-fg-muted">
                  {DAEMON_ONLY_QUICKSTART}
                </pre>
                <p class="mt-2.5 text-xs text-fg-muted">
                  Click <strong class="text-fg">Connect local</strong> in the
                  top bar to attach this hosted UI to{' '}
                  <Code>127.0.0.1:7777</Code>.
                </p>
              </div>
            </div>
          </div>

          <p class="mt-2.5 text-xs text-fg-subtle">
            Requires Go, Claude Code CLI (<Code>claude</Code>), Node.js (only
            when building the embedded UI binary), and optionally GitHub CLI (
            <Code>gh</Code>) for live PRs, inline review comments, and
            deployments.
          </p>
        </section>

        {/* Footer */}
        <footer class="mt-11 flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4 text-xs text-fg-subtle">
          <span class="inline-flex items-center gap-2">
            <IconHarbor class="h-3.5 w-3.5" />
            <span>Harbor · Local workbench for Claude Code</span>
          </span>
          <span class="flex items-center gap-4">
            <a
              href="https://github.com/h4r0015k/harbor"
              target="_blank"
              rel="noreferrer"
              class="hover:text-fg hover:underline"
            >
              github.com/h4r0015k/harbor
            </a>
            <a
              href="https://github.com/h4r0015k/harbor/issues"
              target="_blank"
              rel="noreferrer"
              class="hover:text-fg hover:underline"
            >
              Issues
            </a>
          </span>
        </footer>
      </main>
    </div>
  );
}
