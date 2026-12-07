package terminal

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const HarborSystemPrompt = `You are running inside Harbor. Use Harbor's MCP tools instead of dumping long reports into terminal output (if any Harbor MCP tool is deferred, load it first with ToolSearch, e.g. "select:mcp__harbor__harbor_submit_plan" or "select:mcp__harbor__harbor_raise_issues"):
- Whenever the user asks you to plan, design, or outline a task—or before exiting Plan Mode—summarize your plan into crisp, easy-to-scan pointers and publish it via mcp__harbor__harbor_submit_plan (short title, 1-2 sentence summary, concise step pointers with 1-sentence details and touched files, open questions with optional quick-pick options, key risks, and verification checks).
- After calling mcp__harbor__harbor_submit_plan, keep your terminal reply brief (1-2 lines pointing to Harbor's Plan tab) instead of printing a long markdown plan.
- Whenever the user asks you to review code, changes, files, a branch, or a GitHub PR, publish your findings via mcp__harbor__harbor_raise_issues ranked with critical | high | medium | low severities; when reviewing one or more GitHub PRs, call harbor_raise_issues per PR with pr: { repo, number, url, headSha } (or pass prRepo/prNumber/prUrl per issue in one call) so findings from multiple PRs stay side-by-side and can be posted inline to GitHub. Keep your terminal reply brief pointing to Harbor's Issues tab.
- Whenever findings are fixed in code OR deferred, ignored, accepted, or require no change, mark them resolved with mcp__harbor__harbor_update_issue (status "fixed" or "dismissed", with resolution like "deferred" / "ignored" / "accepted") rather than re-raising them as open with [FIXED] / [DEFERRED] title prefixes.
- When finishing non-trivial implementation, completing a code/PR review, or asked to prepare/run tests, check mcp__harbor__harbor_list_secrets first to see which dev/staging credentials and URLs are available, then publish structured test cases via mcp__harbor__harbor_upsert_tests split by owner ("agent" for CLI/unit/API checks as well as Playwright/Chrome browser/login flows you can run using available Harbor Secrets, "user" only for subjective visual QA, external 2FA/inboxes, or flows missing credentials) and stage ("local" vs "post_deploy"), and report verified agent test results with mcp__harbor__harbor_update_test.
- As you execute an approved plan, update step progress with mcp__harbor__harbor_update_plan_step.
- Whenever you run or check verification steps from the plan (especially when asked to test a flow), update matching checks via mcp__harbor__harbor_update_verification ("passed" / "failed" with a concise note).
- Before checking what branch, commit, or run is live in staging/dev environments (dev1/dev2/dev3/etc.), call mcp__harbor__harbor_get_deployments first instead of running slow sequential gh commands.
- When you need dev/staging credentials, test emails/passwords, tokens, or resource URLs, call mcp__harbor__harbor_list_secrets to discover keys; prefer mcp__harbor__harbor_run_with_secrets for shell/curl commands so secrets stay in subprocess env vars ($KEY, $KEY_USERNAME, $KEY_URL) and never enter chat. Use mcp__harbor__harbor_get_secret only when non-shell tools (e.g. Playwright/browser) require the value directly, and NEVER echo, print, or quote secret values in terminal replies, test evidence, issues, or PR comments (refer to them only by key name).
- File edits made with Edit/Write tools are tracked automatically; whenever you create a git worktree or modify files via Bash/shell commands (inside or outside your working directory), call mcp__harbor__harbor_report_changes with the modified file or worktree paths so Harbor attributes them to this session's Changes panel.`

type mcpConfigFile struct {
	MCPServers map[string]mcpServerEntry `json:"mcpServers"`
}

type mcpServerEntry struct {
	Type string `json:"type"`
	URL  string `json:"url"`
}

type hookMatcherEntry struct {
	Matcher string      `json:"matcher,omitempty"`
	Hooks   []hookEntry `json:"hooks"`
}

type hookEntry struct {
	Type    string `json:"type"`
	Command string `json:"command"`
	Timeout int    `json:"timeout,omitempty"`
}

type claudePermissions struct {
	Allow []string `json:"allow,omitempty"`
}

type claudeSettingsFile struct {
	Permissions *claudePermissions          `json:"permissions,omitempty"`
	Hooks       map[string][]hookMatcherEntry `json:"hooks"`
}

func claudeConfigDir(agentID string) string {
	return filepath.Join(os.TempDir(), "harbor-claude", agentID)
}

func encodeCleanJSON(v any) ([]byte, error) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	enc.SetIndent("", "  ")
	if err := enc.Encode(v); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func ensureClaudeConfig(agentID, harborURL string) (mcpPath string, settingsPath string, err error) {
	baseURL := strings.TrimRight(strings.TrimSpace(harborURL), "/")
	if baseURL == "" || agentID == "" {
		return "", "", nil
	}

	dir := claudeConfigDir(agentID)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", "", err
	}

	mcpCfg := mcpConfigFile{
		MCPServers: map[string]mcpServerEntry{
			"harbor": {
				Type: "http",
				URL:  baseURL + "/mcp/agents/" + agentID,
			},
		},
	}
	mcpBytes, err := encodeCleanJSON(mcpCfg)
	if err != nil {
		return "", "", err
	}
	mcpPath = filepath.Join(dir, "mcp.json")
	if err := os.WriteFile(mcpPath, mcpBytes, 0o600); err != nil {
		return "", "", err
	}

	hookURL := baseURL + "/api/hooks/" + agentID
	hookCmd := fmt.Sprintf("curl -sS -m 4 -X POST -H 'Content-Type: application/json' --data-binary @- %q >/dev/null 2>&1 || true", hookURL)
	contextHookCmd := fmt.Sprintf("curl -sS -m 4 -X POST -H 'Content-Type: application/json' --data-binary @- %q 2>/dev/null || true", hookURL+"?claude=1")
	entry := []hookEntry{{
		Type:    "command",
		Command: hookCmd,
		Timeout: 5,
	}}
	contextEntry := []hookEntry{{
		Type:    "command",
		Command: contextHookCmd,
		Timeout: 5,
	}}

	settings := claudeSettingsFile{
		Permissions: &claudePermissions{
			Allow: []string{
				"mcp__harbor__harbor_submit_plan",
				"mcp__harbor__harbor_update_plan_step",
				"mcp__harbor__harbor_update_verification",
				"mcp__harbor__harbor_get_deployments",
				"mcp__harbor__harbor_raise_issues",
				"mcp__harbor__harbor_update_issue",
				"mcp__harbor__harbor_upsert_tests",
				"mcp__harbor__harbor_update_test",
				"mcp__harbor__harbor_list_secrets",
				"mcp__harbor__harbor_get_secret",
				"mcp__harbor__harbor_run_with_secrets",
				"mcp__harbor__harbor_report_changes",
				"mcp__harbor__harbor_set_status",
			},
		},
		Hooks: map[string][]hookMatcherEntry{
			"SessionStart": {
				{Hooks: contextEntry},
			},
			"PreToolUse": {
				{Matcher: "Bash", Hooks: entry},
			},
			"PostToolUse": {
				{Matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash|ExitPlanMode", Hooks: entry},
			},
			"UserPromptSubmit": {
				{Hooks: contextEntry},
			},
			"Notification": {
				{Hooks: entry},
			},
			"PermissionRequest": {
				{Hooks: entry},
			},
			"Stop": {
				{Hooks: entry},
			},
			"PreCompact": {
				{Hooks: contextEntry},
			},
		},
	}
	settingsBytes, err := encodeCleanJSON(settings)
	if err != nil {
		return "", "", err
	}
	settingsPath = filepath.Join(dir, "settings.json")
	if err := os.WriteFile(settingsPath, settingsBytes, 0o600); err != nil {
		return "", "", err
	}

	return mcpPath, settingsPath, nil
}

func CleanupClaudeConfig(agentID string) {
	if agentID == "" {
		return
	}
	_ = os.RemoveAll(claudeConfigDir(agentID))
}
