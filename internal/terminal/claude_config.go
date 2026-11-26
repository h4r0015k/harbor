package terminal

import (
	"bytes"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

const harborSystemPrompt = `You are running inside Harbor. Use Harbor's MCP tools instead of dumping long reports into terminal output:
- Submit implementation plans via harbor_submit_plan and track progress with harbor_update_plan_step.
- Report structured code review findings via harbor_raise_issues.
- File edits made with Edit/Write tools are tracked automatically; whenever you create a git worktree or modify files via Bash/shell commands (inside or outside your working directory), call harbor_report_changes with the modified file or worktree paths so Harbor attributes them to this session's Changes panel.`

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

type claudeSettingsFile struct {
	Hooks map[string][]hookMatcherEntry `json:"hooks"`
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
	entry := []hookEntry{{
		Type:    "command",
		Command: hookCmd,
		Timeout: 5,
	}}

	settings := claudeSettingsFile{
		Hooks: map[string][]hookMatcherEntry{
			"PreToolUse": {
				{Matcher: "Bash", Hooks: entry},
			},
			"PostToolUse": {
				{Matcher: "Edit|Write|MultiEdit|NotebookEdit|Bash", Hooks: entry},
			},
			"UserPromptSubmit": {
				{Hooks: entry},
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
