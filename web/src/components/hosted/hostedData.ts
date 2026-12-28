export const HARBOR_VERSION = 'v0.1.0';
export const HARBOR_REPO_URL = 'https://github.com/h4r0015k/harbor';
export const HARBOR_RELEASE_URL =
  'https://github.com/h4r0015k/harbor/releases/tag/v0.1.0';
export const HARBOR_RELEASES_LATEST_URL =
  'https://github.com/h4r0015k/harbor/releases/latest';

export type BinaryTargetId =
  | 'darwin_arm64'
  | 'darwin_amd64'
  | 'linux_amd64'
  | 'linux_arm64';

export interface BinaryTarget {
  id: BinaryTargetId;
  label: string;
  shortLabel: string;
  archive: string;
  command: string;
  isMac: boolean;
}

const makeBinaryCommand = (archive: string) =>
  `curl -LO https://github.com/h4r0015k/harbor/releases/download/${HARBOR_VERSION}/${archive}\ntar -xzf ${archive}\n./harbor`;

export const BINARY_TARGETS: BinaryTarget[] = [
  {
    id: 'darwin_arm64',
    label: 'macOS Apple Silicon',
    shortLabel: 'darwin/arm64',
    archive: `harbor_${HARBOR_VERSION}_darwin_arm64.tar.gz`,
    command: makeBinaryCommand(`harbor_${HARBOR_VERSION}_darwin_arm64.tar.gz`),
    isMac: true,
  },
  {
    id: 'darwin_amd64',
    label: 'macOS Intel',
    shortLabel: 'darwin/amd64',
    archive: `harbor_${HARBOR_VERSION}_darwin_amd64.tar.gz`,
    command: makeBinaryCommand(`harbor_${HARBOR_VERSION}_darwin_amd64.tar.gz`),
    isMac: true,
  },
  {
    id: 'linux_amd64',
    label: 'Linux x64',
    shortLabel: 'linux/amd64',
    archive: `harbor_${HARBOR_VERSION}_linux_amd64.tar.gz`,
    command: makeBinaryCommand(`harbor_${HARBOR_VERSION}_linux_amd64.tar.gz`),
    isMac: false,
  },
  {
    id: 'linux_arm64',
    label: 'Linux ARM64',
    shortLabel: 'linux/arm64',
    archive: `harbor_${HARBOR_VERSION}_linux_arm64.tar.gz`,
    command: makeBinaryCommand(`harbor_${HARBOR_VERSION}_linux_arm64.tar.gz`),
    isMac: false,
  },
];

export function detectDefaultBinaryTarget(): BinaryTargetId {
  if (typeof navigator === 'undefined') return 'darwin_arm64';
  const ua = navigator.userAgent.toLowerCase();
  if (ua.includes('linux')) {
    return ua.includes('aarch64') || ua.includes('arm64')
      ? 'linux_arm64'
      : 'linux_amd64';
  }
  return 'darwin_arm64';
}

export type ScenarioId =
  | 'plan'
  | 'changes'
  | 'issues'
  | 'tests'
  | 'deploy'
  | 'secrets'
  | 'spawn';

export const SCENARIOS: { id: ScenarioId; label: string; hint: string }[] = [
  {
    id: 'plan',
    label: 'Plan Diff',
    hint: 'Compare v1 → v2 plan changes, edit or skip draft steps, resolve decisions, and Approve & Execute.',
  },
  {
    id: 'changes',
    label: 'Changes',
    hint: 'Filter Must review hunks across api-server and web-app, toggle viewed state, or queue line-anchored feedback.',
  },
  {
    id: 'issues',
    label: 'Issues & PR',
    hint: 'Triage severity-ranked findings, attach per-thread PR notes, or send selected fixes back to Claude.',
  },
  {
    id: 'tests',
    label: 'Tests',
    hint: 'Separate passing Claude verification checks from post-deploy manual QA or delegate a case back to Claude.',
  },
  {
    id: 'deploy',
    label: 'Deploy',
    hint: 'Approve a pending environment gate, deploy across touched repos, or send failed run logs to Claude.',
  },
  {
    id: 'secrets',
    label: 'Secrets',
    hint: 'Manage encrypted dev/staging credentials locally with per-key MCP On, approval prompts, and proxy isolation.',
  },
  {
    id: 'spawn',
    label: 'Multi-Agent',
    hint: 'Group linked parent/child epic sessions, view panes side-by-side, or carry over parent plan context.',
  },
];

export interface PrincipleItem {
  tag: string;
  title: string;
  body: string;
}

export const PRINCIPLES: PrincipleItem[] = [
  {
    tag: '01 · REAL CLI, NOT AN SDK WRAPPER',
    title: 'True Claude Code PTY fidelity',
    body: 'Harbor spawns your real claude binary inside a Go PTY. Existing hooks, CLAUDE.md files, permissions, and MCP configs work identically to the terminal.',
  },
  {
    tag: '02 · SESSION-SCOPED GUARDRAILS',
    title: 'Know what each agent changed',
    body: 'PreToolUse and PostToolUse hooks map edits per session across repos and worktrees, flagging Must review and off-plan files live via fsnotify.',
  },
  {
    tag: '03 · LOCAL SINGLE BINARY',
    title: 'No cloud, no database, zero lock-in',
    body: 'Everything runs on 127.0.0.1:7777 with embedded UI assets, JSON persistence in ~/.harbor/state.json, and AES-256-GCM secrets in ~/.harbor/secrets.enc.',
  },
];

export interface WorkflowCard {
  num: string;
  tag: string;
  title: string;
  body: string;
  scenario: ScenarioId;
}

export const WORKFLOW_CARDS: WorkflowCard[] = [
  {
    num: '01',
    tag: 'Versioned Plans & Gates',
    title: 'Review v1 → v2 diffs before edits land',
    body: 'Agents publish plans via harbor_submit_plan. Inspect added, edited, and removed steps, edit or skip steps inline, and settle open questions.',
    scenario: 'plan',
  },
  {
    num: '02',
    tag: 'Live Diff & Off-Plan Guard',
    title: 'Spot risky hunks and stale reviews',
    body: 'Content-hashed tracking resets viewed badges when files change again, highlights Must review hunks, and batches line notes directly to the PTY.',
    scenario: 'changes',
  },
  {
    num: '03',
    tag: 'Issues & GitHub PRs',
    title: 'Triage findings & inline PR threads',
    body: 'Group findings from CRITICAL to LOW, resolve via harbor_update_issue, auto-sync pushed branch PRs, and compose inline comments through gh.',
    scenario: 'issues',
  },
  {
    num: '04',
    tag: 'Tests & Manual QA',
    title: 'Keep Claude checks and QA separate',
    body: 'Publish local and post-deploy suites via harbor_upsert_tests, expand manual QA checklists, or delegate failing cases with inline input context.',
    scenario: 'tests',
  },
  {
    num: '05',
    tag: 'Deployments & Gates',
    title: 'Ship across GitHub Actions & Jenkins',
    body: 'Monitor environment gates across session repos, dispatch multi-repo deploys from one composer, approve gates, and route failed logs to Claude.',
    scenario: 'deploy',
  },
  {
    num: '06',
    tag: 'Encrypted Secrets Vault',
    title: 'Local AES-256-GCM credentials for MCP',
    body: 'Store dev logins and tokens with OS keyring protection, Proxy Only script injection, per-call approval toasts, and redacted stdout/stderr.',
    scenario: 'secrets',
  },
];

export const ARCH_NODES = [
  {
    title: 'Claude Code CLI',
    meta: 'Real PTY · Pre/Post hooks · session MCP',
  },
  {
    title: 'Harbor Go Binary',
    meta: '127.0.0.1:7777 · fsnotify · AES-256-GCM vault',
  },
  {
    title: 'Browser Web UI',
    meta: 'Embedded UI or hosted SPA · WS + SSE',
  },
];

export interface HostedFaqItem {
  q: string;
  a: string;
}

export const HOSTED_FAQS: HostedFaqItem[] = [
  {
    q: 'Does Harbor wrap the Anthropic API or run my real claude CLI?',
    a: 'Harbor spawns your real claude binary inside a Go PTY and streams I/O over WebSockets to xterm.js. Existing hooks, CLAUDE.md files, permissions, MCP servers, and --resume work identically to running claude in your terminal.',
  },
  {
    q: 'How does Harbor handle parallel Claude Code sessions?',
    a: 'Each session keeps its own live PTY buffer, right-hand review tabs, and scoped repository or git worktree path. You can link child sessions under an epic parent, toggle side-by-side split panes, and follow hook-based status updates without polling scrollback.',
  },
  {
    q: 'Does Harbor require Docker, a database, or a cloud account?',
    a: 'No. Harbor ships as a single Go binary for macOS and Linux binding strictly to 127.0.0.1:7777, saving session state locally in ~/.harbor/state.json and encrypting secrets in ~/.harbor/secrets.enc with AES-256-GCM.',
  },
  {
    q: "How is Harbor different from Anthropic's Console Playground (formerly Workbench) or Claude Code on the web?",
    a: "Anthropic's Console Playground is for testing raw API prompts, and Claude Code on the web runs in Anthropic-managed cloud containers. Harbor is an open-source local browser UI for running and reviewing local claude CLI sessions against your own repos on your machine.",
  },
];

export const SOURCE_BUILD_CMD = `git clone https://github.com/h4r0015k/harbor.git
cd harbor
(cd web && npm install) && make build
./harbor`;

export const DAEMON_ONLY_CMD = `git clone https://github.com/h4r0015k/harbor.git
cd harbor
go run ./cmd/harbor`;
