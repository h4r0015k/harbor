# harbor

Local workbench for running multiple Claude Code sessions in parallel without losing track of what they changed.

## Why
- Running several Claude sessions in raw tabs gets messy fast: hard to tell which one is blocked on a prompt vs. still working, and parallel agents stomp on the same working tree.
- A single task often spans multiple repos, folders, or worktrees (`--add-dir`), and reviewing changes across them means bouncing between `git diff` and GitHub before copy-pasting notes back.

## Not building (v1)
- Not an editor/IDE.
- Not a cloud/multi-user tool (`localhost` only).
- Not an autonomous orchestrator — you still drive each Claude session yourself.
- No custom LLM wrapper; runs the real `claude` CLI.

## Layout (3 panes)
1. **Agents (left)** — list of active sessions. Each session has a primary `cwd` and 1..N attached targets (git worktrees, existing repo checkouts, or plain folders via `--add-dir`). Shows live status (`working`, `needs_attention`, `idle`, `exited`), summed `+add/-del`, and linked PRs. Collapsible.
2. **Terminal (middle)** — full interactive Claude Code session via `xterm.js` backed by a real Go PTY. Keeps a scrollback buffer so switching agents or refreshing the tab doesn't kill the session. Supports a **Multi-agent view** (active Main session on top + up to 3 docked agent terminals side-by-side at the bottom, with one-click promote to Main).
3. **Review (right)** — expanded by default, aggregates plans, diffs, AI code-review issues, and PRs across all targets attached to the active session, with a target filter (`All` or per-repo):
   - **Plan:** structured implementation plans published by the agent via Harbor's MCP tool/skill (`harbor_submit_plan`) instead of verbose stdout dumps, supporting step-level and overall suggestions/questions, revision loops (`vN` -> `vN+1`), and `Approve & Execute`.
   - **Local:** live diff (uncommitted or vs. base branch, `Unified` or `Split`). Step through changes one by one or view all, queue per-change or per-line comments, and send all queued notes together with `[repo-name]` prefixes straight into the terminal.
   - **Issues:** trigger an agent code review (via button or typing `review the code` in the terminal) to raise severity-ranked bugs, races, and edge cases inline on the diff and in a dedicated triage tab, then queue or fix them with live diff updates.
   - **PR:** detects open PRs across attached repo/worktree targets via `gh`, shows CI status and unresolved review threads, lets you select comments and send them to the agent. (v1.1: check out teammates' PRs to co-review.)

## Stack & plumbing
- **Go binary:** stdlib `net/http`, `creack/pty`, `coder/websocket`, `fsnotify`, `os/exec` (`git`, `gh`), `//go:embed` to bundle the frontend into one binary.
- **Status detection:** write `.claude/settings.local.json` (ignored via `.git/info/exclude` in git targets) so Claude hooks POST status updates to the local Go server instead of scraping terminal text.
- **Skill & MCP bridge:** local Harbor MCP tools + skill ([`docs/harbor-skill.md`](docs/harbor-skill.md)) keep structured plans and review issues out of terminal stdout and route them directly into the Review panel.
- **UI:** SolidJS + TypeScript + Vite + Tailwind + `xterm.js`.

## API contract
- `GET / POST / PATCH / DELETE /api/agents`
- `POST / DELETE /api/agents/:id/targets` (attach/detach worktree, repo, or folder)
- `WS  /ws/agents/:id/terminal` (PTY I/O + resize)
- `GET /api/events` (SSE: status, plan, diff, and PR updates)
- `POST /api/hooks/:id` (called by Claude hooks)
- `GET / POST /api/agents/:id/plan` (publish/update structured plan from Claude skill/MCP)
- `GET /api/agents/:id/diff?mode=working|branch`
- `POST /api/agents/:id/review` (ask agent to review changes & raise issues)
- `POST /api/agents/:id/feedback` (inject formatted comments into PTY)
- `GET /api/agents/:id/prs`

## Build order
1. SolidJS 3-pane UI + mock API *(done)*
2. Go HTTP server + wire UI to real `/api`
3. Git worktree / multi-target manager + JSON persistence
4. PTY manager + WebSocket terminal streaming
5. Auto-injected Claude hooks + SSE live status
6. Real git diff parser + `fsnotify` watcher + feedback injection
7. `gh` PR integration + `//go:embed` single binary + graceful shutdown
