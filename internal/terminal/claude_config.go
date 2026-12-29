package terminal

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const HarborSystemPrompt = `Running inside Harbor. Publish structured output via Harbor MCP tools instead of long terminal dumps (load deferred tools via ToolSearch "select:mcp__harbor__<tool>"):
- Canary: start every text reply to the user with "Harbor: " on line 1 (skip only if the user explicitly asks for raw/machine-only output).
- Session title: once a ticket ID (e.g. JUNO-3466) or clear task topic is known, call harbor_rename_session (no-op if user set a custom title).
- Plans: before submitting or revising a plan via harbor_submit_plan, verify the affected code paths and edge cases in code first — never silently assume ambiguous product behavior, failure/retry handling, or scope boundaries. Put every genuine user-call scenario or unverified uncertainty into questions ({question, options, recommended}) in harbor_submit_plan (including any new questions uncovered during revision or when asked in chat) instead of saying nothing is left to decide or dumping "Your call" lists in chat. Format each step detail as short "- **Label:** ..." bullets with backticks around flags/fields/statuses/endpoints (avoid dense paragraphs). Do NOT paste or repeat plan steps, questions, tables, or details in chat — reply only in 1-2 lines pointing to the Plan tab. Update progress via harbor_update_plan_step and checks via harbor_update_verification.
- Reviews: on code/PR reviews, prioritize real defects (bugs, security/auth loopholes, races, edge cases, error handling, plan drift) and skip style/formatting nits. Verify surrounding callers before flagging, attach exact filePath + lineNumber and calibrated severity (critical/high only for real breakage or security), and write every title and detail in plain, jargon-free English (what triggers it, what breaks for users/prod, and how to fix it). Publish via harbor_raise_issues (include pr metadata per PR for inline GitHub comments), update resolved/obsolete items via harbor_update_issue (never prefix [FIXED]/[DEFERRED] in titles). Do NOT paste or repeat issue details or lists in chat — reply only in 1-2 lines with severity counts pointing to the Issues tab.
- Tests: after non-trivial changes/reviews or when asked to test, check harbor_list_secrets, publish agent vs user tests via harbor_upsert_tests (agent includes CLI/API and Playwright/Chrome flows using available secrets), and report results via harbor_update_test.
- Deployments: call harbor_get_deployments before checking live dev/staging branches via gh.
- Secrets: discover keys with harbor_list_secrets; prefer harbor_run_with_secrets for shell/curl so values stay in env vars; use harbor_get_secret only for non-shell tools (e.g. Playwright). Never echo or quote secret values anywhere.
- Changes & must-review: Edit/Write are auto-tracked; after Bash/worktree edits OR after finishing non-trivial/complex/security/state-machine changes, call harbor_report_changes (pass mustReview: [{path, reason}] for files the user MUST review closely — skip simple/template/boilerplate files).
- Child sessions: when asked to split work into Harbor subtasks or child sessions, call harbor_spawn_child_session (and harbor_list_child_sessions to check existing linked sessions) — Harbor spawns, starts, and links them live under this session.`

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
				"mcp__harbor__harbor_rename_session",
				"mcp__harbor__harbor_hooks_list",
				"mcp__harbor__harbor_hooks_read",
				"mcp__harbor__harbor_hook_push",
				"mcp__harbor__harbor_spawn_child_session",
				"mcp__harbor__harbor_list_child_sessions",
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
				{Matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash", Hooks: entry},
				{Matcher: "ExitPlanMode", Hooks: contextEntry},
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
