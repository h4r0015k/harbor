package mcp

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"harbor/internal/events"
	"harbor/internal/model"
	"harbor/internal/store"
)

func postRPC(t *testing.T, mux *http.ServeMux, agentID string, body any) *httptest.ResponseRecorder {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("marshal rpc: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, "/mcp/agents/"+agentID, bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	return rec
}

func runGit(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", append([]string{"-C", dir}, args...)...)
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v: %v\n%s", args, err, string(out))
	}
}

func TestMCPLifecycleAndTools(t *testing.T) {
	workspace := t.TempDir()
	extRepo := filepath.Join(t.TempDir(), "ext-repo")
	if err := os.MkdirAll(extRepo, 0o755); err != nil {
		t.Fatalf("mkdir extRepo: %v", err)
	}
	runGit(t, extRepo, "init", "-b", "main")
	runGit(t, extRepo, "config", "user.email", "test@example.com")
	runGit(t, extRepo, "config", "user.name", "Test")
	targetFile := filepath.Join(extRepo, "service.go")
	if err := os.WriteFile(targetFile, []byte("package ext\n"), 0o644); err != nil {
		t.Fatalf("write service.go: %v", err)
	}
	runGit(t, extRepo, "add", "service.go")
	runGit(t, extRepo, "commit", "-m", "init")

	st, err := store.New("")
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	agent, err := st.CreateAgent(model.CreateAgentInput{
		Name: "mcp-agent",
		Cwd:  workspace,
		Targets: []model.CreateTargetInput{
			{Name: "ws", Path: workspace, Kind: model.TargetKindFolder},
		},
	})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	broker := events.NewBroker()
	refreshCh := make(chan string, 4)
	h := NewHandler(st, broker, nil, func(id string) {
		refreshCh <- id
	})
	mux := http.NewServeMux()
	mux.Handle("/mcp/agents/{id}", h)

	// 1. initialize
	rec := postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "initialize",
		"params":  map[string]any{"protocolVersion": "2025-03-26"},
	})
	if rec.Code != http.StatusOK || rec.Header().Get("Mcp-Session-Id") == "" {
		t.Fatalf("initialize status=%d headers=%v body=%s", rec.Code, rec.Header(), rec.Body.String())
	}
	var initResp struct {
		Result struct {
			Instructions string `json:"instructions"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &initResp); err != nil {
		t.Fatalf("decode initialize: %v", err)
	}
	if !strings.Contains(initResp.Result.Instructions, "mcp__harbor__harbor_submit_plan") || !strings.Contains(initResp.Result.Instructions, "ToolSearch") {
		t.Fatalf("initialize missing Harbor instructions: %q", initResp.Result.Instructions)
	}

	// 2. notifications/initialized -> 202 Accepted
	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"method":  "notifications/initialized",
	})
	if rec.Code != http.StatusAccepted {
		t.Fatalf("notification status=%d, want 202", rec.Code)
	}

	// 3. tools/list -> 6 tools
	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/list",
	})
	var listResp struct {
		Result struct {
			Tools []struct {
				Name string `json:"name"`
			} `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &listResp); err != nil {
		t.Fatalf("decode tools/list: %v", err)
	}
	if len(listResp.Result.Tools) != 6 {
		t.Fatalf("len(tools) = %d, want 6", len(listResp.Result.Tools))
	}

	// 4. harbor_report_changes on external repo file
	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_report_changes",
			"arguments": map[string]any{
				"paths":   []string{targetFile},
				"summary": "updated external repo",
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("harbor_report_changes status=%d body=%s", rec.Code, rec.Body.String())
	}
	updated, ok := st.GetAgent(agent.ID)
	if !ok || len(updated.Targets) != 2 || len(updated.TouchedRepos[extRepo].Files) != 1 {
		t.Fatalf("expected auto-attached extRepo + touched file, got %+v", updated)
	}

	// 5. harbor_submit_plan + harbor_update_plan_step + harbor_raise_issues
	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      4,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_submit_plan",
			"arguments": map[string]any{
				"title":   "MCP Plan",
				"summary": "Step list",
				"steps": []map[string]any{
					{"id": "step-1", "title": "First", "detail": "Do thing"},
				},
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("harbor_submit_plan status=%d", rec.Code)
	}
	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      5,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_update_plan_step",
			"arguments": map[string]any{
				"stepId": "step-1",
				"status": "done",
			},
		},
	})
	plan, err := st.GetPlan(agent.ID)
	if err != nil || plan == nil || plan.Steps[0].Status != "done" {
		t.Fatalf("unexpected plan after update step: %+v err=%v", plan, err)
	}

	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      6,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_raise_issues",
			"arguments": map[string]any{
				"pr": map[string]any{
					"url":     "https://github.com/acme/repo/pull/412",
					"headSha": "abc1234",
				},
				"issues": []map[string]any{
					{
						"filePath":   "z_low.go",
						"lineNumber": 9,
						"severity":   "low",
						"title":      "Minor naming",
						"detail":     "Consider clearer name",
					},
					{
						"filePath":   "service.go",
						"lineNumber": 1,
						"severity":   "critical",
						"title":      "Check error",
						"detail":     "Missing check",
					},
				},
			},
		},
	})
	issues, err := st.GetIssues(agent.ID)
	if err != nil || len(issues) != 2 || issues[0].Severity != model.SeverityCritical || issues[0].PRRepo != "acme/repo" || issues[0].PRNumber != 412 || issues[0].CommitSHA != "abc1234" {
		t.Fatalf("unexpected issues ordering/PR propagation: %+v err=%v", issues, err)
	}

	// 6. harbor_update_issue marks fixed + deferred/ignored as dismissed
	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      7,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_update_issue",
			"arguments": map[string]any{
				"updates": []map[string]any{
					{
						"issueId": issues[0].ID,
						"status":  "fixed",
					},
					{
						"filePath":   "z_low.go",
						"lineNumber": 9,
						"status":     "deferred",
					},
				},
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("harbor_update_issue status=%d body=%s", rec.Code, rec.Body.String())
	}
	updatedIssues, err := st.GetIssues(agent.ID)
	if err != nil {
		t.Fatalf("GetIssues after update: %v", err)
	}
	if updatedIssues[0].Status != model.IssueStatusFixed {
		t.Fatalf("expected critical issue fixed, got %+v", updatedIssues[0])
	}
	if updatedIssues[1].Status != model.IssueStatusDismissed || updatedIssues[1].Resolution != "deferred" {
		t.Fatalf("expected low issue dismissed/deferred, got %+v", updatedIssues[1])
	}

	// 7. Defensive sanitization when harbor_raise_issues sends bracket-tagged resolved titles
	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      8,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_raise_issues",
			"arguments": map[string]any{
				"issues": []map[string]any{
					{"filePath": "a.js", "lineNumber": 1, "severity": "medium", "title": "[ACCEPTED] Same deletions", "detail": "kept"},
					{"filePath": "b.js", "lineNumber": 2, "severity": "low", "title": "[DEFERRED] Fiat dashboard", "detail": "ignored for now"},
					{"filePath": "c.js", "lineNumber": 3, "severity": "low", "title": "[RESOLVED - KEPT] Date order", "detail": "kept"},
					{"filePath": "d.js", "lineNumber": 4, "severity": "low", "title": "[FIXED] Docs rows", "detail": "fixed"},
					{"filePath": "e.js", "lineNumber": 5, "severity": "low", "title": "[NO CHANGE NEEDED] Test case", "detail": "informational"},
				},
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("harbor_raise_issues sanitized status=%d body=%s", rec.Code, rec.Body.String())
	}
	sanitized, err := st.GetIssues(agent.ID)
	if err != nil || len(sanitized) != 5 {
		t.Fatalf("expected 5 sanitized issues, got %+v err=%v", sanitized, err)
	}
	for _, iss := range sanitized {
		if iss.Status == model.IssueStatusOpen {
			t.Fatalf("expected sanitized issue not open: %+v", iss)
		}
		if strings.HasPrefix(iss.Title, "[") {
			t.Fatalf("expected bracket prefix stripped from title: %+v", iss)
		}
	}
}
