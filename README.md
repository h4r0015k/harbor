# harbor

**Steer Claude Code without flying blind.**

An open-source local web UI and session dashboard for running multiple Claude Code sessions in parallel—without losing plans, diffs, review findings, or deploy gates in terminal scrollback. Review versioned plans, live working/branch diffs, GitHub PR threads, QA checks, encrypted MCP secrets, and GitHub/Jenkins deployments from one local Go binary.

**Live preview & hosted UI:** [nikhilsahani.com/harbor](https://nikhilsahani.com/harbor/) · **Latest release:** [v0.1.0](https://github.com/h4r0015k/harbor/releases/tag/v0.1.0)

![Harbor workbench preview](docs/harbor-preview.png)

---

## Why Harbor

- **Plans and diffs shouldn't disappear into terminal scrollback.** Harbor gives Claude structured MCP tools so plans, code review findings, and progress updates render cleanly in a review sidepane instead of noisy markdown walls.
- **Parallel and multi-repo sessions need scope guardrails.** Track multiple attached targets (`--add-dir` repos, git worktrees, plain folders) per session, detect off-plan file edits as the agent writes, and invalidate `viewed` badges automatically when files change again.
- **No wrapper, no cloud, no database.** Harbor spawns the real `claude` CLI inside a Go PTY, exposes a local HTTP/WebSocket/MCP server on `127.0.0.1:7777`, and persists state locally in `~/.harbor/state.json` (with AES-256-GCM secrets stored separately in `~/.harbor/secrets.enc`).

---

## Core Workflows

### 1. Plan (`v1 → v2` diffs & gates)
- Agents publish structured plans (`title`, `summary`, `steps`, `files`, `questions`, `risks`) through `harbor_submit_plan`.
- Compare plan revisions (`v1 → v2`) to highlight added, edited, and removed steps instead of blindly overwriting the previous plan.
- Edit or skip draft steps inline, expand structured markdown details (lists, tables, code blocks), settle open decisions, acknowledge risks, and approve (`Approve & Execute`) with step progress synced back via `harbor_update_plan_step`.

### 2. Changes (live diffs, must-review & off-plan guard)
- Inspect live **Working** (`HEAD` + untracked) or **Branch** diffs in **Unified** or **Split** view backed by `fsnotify` (debounced updates pushed over SSE).
- Content-hashed review tracking flips a previously viewed file or reviewed plan step to `changed` whenever new edits land.
- Files flagged by Claude via `harbor_report_changes` as complex or sensitive appear with a **`Must review`** badge, reason banner, and filter toggle; files touched outside the approved plan's `files` list are flagged `off-plan`.
- Queue per-line or per-file review notes and send them together directly into the session's PTY.

### 3. Issues & GitHub PR Bridge
- Findings raised via `harbor_raise_issues` are written in plain English and grouped by severity (`CRITICAL`, `HIGH`, `MEDIUM`, `LOW`) inside collapsible cards with repo-relative locations, inline code suggestions, and per-issue instructions.
- Agents update fixed, deferred, ignored, or accepted findings via `harbor_update_issue` so resolved items move cleanly to **Resolved** with a clear status pill.
- Single `Fix` or batch `Fix Selected` opens an editable prompt preview before injecting work into the terminal.
- Linked GitHub PRs auto-refresh via `gh` when branches are pushed or PRs are opened, surfacing CI checks and collapsible review threads where you can attach per-thread notes before calling `Send to Agent`.

### 4. Tests & Manual QA
- Agents publish structured checks through `harbor_upsert_tests` and report results via `harbor_update_test`, separated by owner (`CLAUDE` vs `MANUAL QA`) and stage (`local` vs `post-deploy`).
- Auto-collapse passing agent suites while highlighting failed or pending QA checks, and delegate manual QA items to Claude with inline token/input context.

### 5. Multi-Repo Deployments & Gates
- View active environments, pending protection gates, and recent runs across both **GitHub Actions** and **Jenkins** scoped to repositories touched by the session.
- Approve or reject pending environment deployments directly from the Deploy tab, deploy a single branch across multiple repos in one go via the in-pane composer, and send failed run logs straight to Claude for root-cause investigation.

### 6. Encrypted Secrets Vault
- Store dev/staging passwords, tokens, URLs, and optional account **username/email** locally in AES-256-GCM encrypted `~/.harbor/secrets.enc` (OS keyring master key when available, falling back to `0600` `~/.harbor/secrets.key`).
- Toggle **MCP On**, **`Proxy Only`** (script-only injection where `harbor_get_secret` cannot return raw values), per-call approval prompts, and secret-access toast alerts—while recording audit usage on `harbor_list_secrets`, `harbor_get_secret`, and `harbor_run_with_secrets`.

### 7. Parallel Sessions & Split Panes
- Browse local directories in the **New Session** modal with git repo, worktree, branch, and protected-branch detection plus selectable Start Mode (`Ask`, `Plan`, `Auto-edit`) and optional initial model.
- Sessions stay ordered by **most recently used** with live relative timestamps (and selecting or prompting a nested child session automatically surfaces its parent group).
- Link related sessions under an epic parent (**Spawn linked child** or **Link under session**) — or let Claude spawn and check child sessions directly via `harbor_spawn_child_session` and `harbor_list_child_sessions` — with optional inherited targets and parent plan context.
- Switch between active sessions without killing running terminals (with per-agent PTY scrollback, per-session right-pane tab state, and Claude `--resume` persistence), click local screenshot paths printed in the terminal to open Harbor's built-in lightbox viewer (`←`/`→`, zoom, copy path), or toggle **Multi** view for side-by-side panes.

---

## Quick Start

### Prerequisites
- **Claude Code CLI** (`claude` in `PATH`)
- **Optional:** **GitHub CLI** (`gh`, authenticated) for PR checks, threads, and posting inline review comments
- **Only if building from source:** **Go 1.27** (`go.mod`) and **Node.js & npm** (for the embedded UI)

### Option 1 — Download Prebuilt Binary (Recommended)

Standalone binaries with the web UI embedded are published on [GitHub Releases](https://github.com/h4r0015k/harbor/releases/latest) for `darwin/arm64`, `darwin/amd64`, `linux/amd64`, and `linux/arm64` (with `checksums.txt`):

```bash
# Example: macOS Apple Silicon (darwin/arm64)
# Replace darwin_arm64 with darwin_amd64, linux_amd64, or linux_arm64 as needed
curl -LO https://github.com/h4r0015k/harbor/releases/download/v0.1.0/harbor_v0.1.0_darwin_arm64.tar.gz
tar -xzf harbor_v0.1.0_darwin_arm64.tar.gz
./harbor
```

Then open **`http://127.0.0.1:7777`** (on macOS, run `xattr -d com.apple.quarantine ./harbor` if Gatekeeper prompts for the unsigned binary).

### Option 2 — Build Single Binary from Source

Build the SolidJS bundle and embed it directly into the `./harbor` binary:

```bash
git clone https://github.com/h4r0015k/harbor.git
cd harbor
cd web && npm install && cd ..
make build
./harbor
```

Then open **`http://127.0.0.1:7777`**.

### Option 3 — Hosted UI + Local Daemon (no npm install)

No frontend build or `npm install` required:

```bash
git clone https://github.com/h4r0015k/harbor.git
cd harbor
go run ./cmd/harbor
```

Then open **[https://nikhilsahani.com/harbor/](https://nikhilsahani.com/harbor/)** and click **Connect local** (`127.0.0.1:7777` + Private Network Access CORS is already allowed by default).

### Option 4 — Full Local Dev (`:7777` + `:5173`)

Terminal 1 (Go backend):

```bash
git clone https://github.com/h4r0015k/harbor.git
cd harbor
go run ./cmd/harbor
```

Terminal 2 (SolidJS UI):

```bash
cd harbor/web
npm install
npm run dev
```

Open `http://127.0.0.1:5173`.

---

## Architecture & How It Works

```mermaid
flowchart LR
  Claude["Claude Code CLI<br/>PTY + Hooks + MCP"] <-->|"WebSocket I/O · HTTP Hooks · /mcp/agents/:id"| Daemon["Harbor Go Daemon<br/>127.0.0.1:7777 · fsnotify · ~/.harbor/state.json"]
  Daemon <-->|"REST · SSE /api/events · WS /ws/agents/:id/terminal"| UI["SolidJS + xterm.js UI<br/>embedded on 127.0.0.1:7777 or nikhilsahani.com/harbor"]
```

Harbor writes session-scoped MCP/hook configuration for each spawned agent automatically (no manual edits to your global Claude config):

| MCP Tool | Purpose |
|---|---|
| `harbor_submit_plan` | Publish or revise a versioned plan (`questions`, `risks`, `steps`, `files`, `verification`). |
| `harbor_update_plan_step` | Report step execution status (`pending`, `in_progress`, `done`, `skipped`). |
| `harbor_update_verification` | Update verification checklist items (`pending`, `passed`, `failed`, `note`). |
| `harbor_get_deployments` | Inspect cached GitHub environment deployments and workflow runs for session repos. |
| `harbor_raise_issues` | Post severity-ranked findings (`critical`–`low`) and optional PR metadata. |
| `harbor_update_issue` | Mark findings as `fixed`, `dismissed` (`deferred` / `ignored` / `accepted`), or `open`. |
| `harbor_upsert_tests` | Publish agent and manual QA test cases split across `local` and `post_deploy` stages. |
| `harbor_update_test` | Update status and evidence (`pending`, `running`, `passed`, `failed`, `skipped`) for test cases. |
| `harbor_list_secrets` | List secret metadata (`key`, `env`, optional `url` & `username`, `allowMcp`, `lastUsed`) without values. |
| `harbor_get_secret` | Retrieve an MCP-enabled credential for non-shell tools (`value`, optional `username` & `url`) and record audit usage. |
| `harbor_run_with_secrets` | Execute a shell command with MCP-enabled secrets injected into subprocess env vars (`$KEY`) and redacted stdout/stderr. |
| `harbor_report_changes` | Register worktrees or files modified outside standard Edit/Write hooks and flag `mustReview` files with a reason. |
| `harbor_set_status` | Update the agent's live sidebar status (`working`, `needs_attention`, `idle`). |
| `harbor_rename_session` | Auto-title or rename the current session in the sidebar (respects manual user renames). |
| `harbor_spawn_child_session` | Spawn, start, and link a parallel child session under the current parent session. |
| `harbor_list_child_sessions` | List linked sibling/child sessions in the same group with live status and targets. |
| `harbor_hooks_list` | List configured external connector hooks and filter open/acked inbound items. |
| `harbor_hooks_read` | Inspect full inbound webhook payloads and metadata by inbox item ID. |
| `harbor_hook_push` | Queue an approval-gated outbound push to an external connector (`Hooks → Outbox`). |

---

## Configuration & CLI Flags

`cmd/harbor` flags:

| Flag | Default | Description |
|---|---|---|
| `-addr` | `127.0.0.1:7777` | HTTP / WebSocket / MCP listen address. |
| `-data` | `~/.harbor/state.json` | JSON persistence path (pass `""` for in-memory only). |
| `-cmd` | `claude` | Command spawned inside each agent PTY (`claude`, `bash`, etc.). |
| `-demo` | `false` | Seed sample sessions, plans, diffs, and issues when state is empty. |
| `-ui-dir` | `""` | Optional directory of built web UI assets (overrides embedded UI). |
| `-token` | `HARBOR_TOKEN` | Optional bearer token required for API, WebSocket, and remote access (auto-generated on non-loopback binds if omitted). |
| `-version`, `-v` | `false` | Print Harbor version, commit, and build date, then exit. |

Environment variables:

| Variable | Where | Description |
|---|---|---|
| `HARBOR_TOKEN` | Go server | Bearer token used by `-token` to guard `/api/*`, `/ws/*`, and remote access. |
| `HARBOR_DISABLE_KEYRING` | Go server | Set `1` to bypass OS keyring lookup (`secret-tool` / `security`) and store the vault key in `0600` `~/.harbor/secrets.key`. |
| `HARBOR_ALLOWED_ORIGINS` | Go server | Comma-separated extra origins allowed for CORS & terminal WebSockets (e.g. `https://example.dev`). `localhost`, `127.0.0.1`, `[::1]`, `https://h4r0015k.github.io`, and `https://nikhilsahani.com` are allowed by default. |
| `VITE_MOCK=1` | `web/` | Run the local Vite UI entirely against in-browser mock data. |
| `VITE_HOSTED=1` | `web/` | Build/serve the hosted showcase + **Connect local** landing shell. |
| `VITE_BASE=/harbor/` | `web/` | Asset base path used for GitHub Pages builds. |

---

## Keyboard Shortcuts

Press `?` anywhere outside an input to open **Shortcuts & Appearance** (theme + `Compact` / `Default` / `Large` font scale):

| Context | Keys | Action |
|---|---|---|
| Global | `[` / `Alt+[` | Toggle sessions sidebar |
| Global | `]` / `Alt+]` | Toggle review panel |
| Global | `Ctrl+\` | Cycle review panel width (`Std` / `Wide` / `Full`) |
| Global | `Alt+1–6` | Switch review tab (`Plan`, `Changes`, `Issues`, `Tests`, `PR`, `Deploy`) |
| Global | `Esc` | Return to workbench from **Secrets**, `Full` review mode, or screenshot preview |
| Global | `Alt+M` | Toggle split terminal pane |
| Global | `Alt+T` | Cycle color theme (`Obsidian` / `Paper`) |
| Global | `?` | Open Shortcuts & Appearance modal |
| Plan tab | `j` / `k` | Navigate execution steps |
| Plan tab | `n` / `e` / `s` | Add note / edit step (draft) / skip or restore step |
| Changes tab | `j` / `k` | Previous / next changed file |
| Changes tab | `v` / `n` / `\` | Toggle viewed / jump next unreviewed / toggle file rail |
| Issues tab | `j` / `k` / `x` | Navigate findings / toggle selection |
| Issues tab | `n` / `d` / `p` | Add instruction / dismiss / compose inline PR comment |
| PR tab | `r` | Refresh live GitHub pull requests |
| Deploy tab | `j` / `k` / `d` / `r` | Navigate recent runs / new deployment / refresh GitHub deployments |

---

## Development, Testing & Roadmap

Run backend tests:

```bash
go test -race ./...
```

Type-check and build the frontend:

```bash
cd web
npx tsc --noEmit
npm run build
```

Build the hosted GitHub Pages bundle locally:

```bash
cd web
VITE_HOSTED=1 VITE_BASE=/harbor/ npm run build
```

### Roadmap
- Automatic `git worktree add` creation on session spawn and cleanup on archive
- Dedicated one-click code review endpoint (`POST /api/agents/:id/review`)
- Command palette (`Ctrl+K`) and teammate PR checkout for co-review
