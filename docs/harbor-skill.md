# Harbor Claude Skill & MCP Bridge

Harbor renders plans, code diffs, review issues, and PR feedback in the right-hand Review panel instead of inside the noisy PTY stream.

## Rules for Claude inside Harbor

When running inside a Harbor session (`HARBOR_AGENT_ID` is set and the `harbor` MCP server is connected):

1. **Never dump full plans into stdout.** Call `harbor_submit_plan` with structured steps, file paths, open questions, and risks. In the terminal, output only a 1–2 line summary (e.g., `Plan v1 submitted to Harbor Review -> Plan. Waiting for approval or follow-up.`).
2. **Wait for review before executing.** After calling `harbor_submit_plan`, pause for user approval or follow-up notes sent back into the session. When follow-ups arrive, revise via `harbor_submit_plan` with `version + 1` instead of pasting an updated wall of text in chat.
3. **Track progress cleanly.** As you complete steps, call `harbor_update_plan_step` rather than reprinting checklists.
4. **Never dump code reviews into stdout.** When asked to review code or check for bugs, call `harbor_raise_issues` with file, line, severity, category, and fix suggestion, then print a 1-line summary of raised issue counts.
5. **Surface attention states promptly.** Call `harbor_notify` when blocked on a decision or ready for review.

---

## MCP Tools (`harbor`)

All calls include `agent_id` (defaults to `HARBOR_AGENT_ID` env var on the local Go bridge `POST /api/mcp` or HTTP endpoints under `/api/agents/:id/...`).

### `harbor_submit_plan`
Publishes or updates the active plan in **Review → Plan** (`POST /api/agents/:id/plan`).

```json
{
  "title": "Token rotation & 401 refresh lock",
  "summary": "Short 1-2 sentence goal and approach.",
  "version": 1,
  "status": "draft",
  "questions": [
    "Should expired refresh tokens revoke only the current device or all sessions?"
  ],
  "risks": [
    "Concurrent tabs hitting 401 simultaneously can trigger duplicate rotations without a mutex."
  ],
  "steps": [
    {
      "id": "step-1",
      "title": "Add single-flight refresh mutex in auth client",
      "detail": "Queue concurrent 401 responses behind one in-flight /auth/refresh request.",
      "files": [
        { "targetName": "web-app", "filePath": "src/auth/client.ts", "lineNumber": 24 }
      ],
      "status": "pending"
    }
  ]
}
```

### `harbor_update_plan_step`
Updates a single step's execution state (`pending` | `in_progress` | `done` | `skipped`) without re-sending the entire plan.

```json
{
  "stepId": "step-1",
  "status": "done"
}
```

### `harbor_raise_issues`
Publishes severity-ranked bugs, races, security issues, or edge cases into **Review → Issues** and inline on diffs (`POST /api/agents/:id/review`).

```json
{
  "issues": [
    {
      "targetName": "api-server",
      "filePath": "internal/auth/refresh.go",
      "lineNumber": 88,
      "severity": "high",
      "category": "race",
      "title": "Unchecked concurrent token rotation",
      "detail": "Two parallel refresh requests invalidate each other's family token.",
      "suggestion": "Acquire per-user mutex before rotating refresh family."
    }
  ]
}
```

### `harbor_notify`
Updates the session indicator in Harbor's sidebar and header (`working` | `attention` | `idle`) with a concise status line.

```json
{
  "status": "attention",
  "detail": "Plan v1 ready for review (1 open question)"
}
```
