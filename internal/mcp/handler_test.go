package mcp

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"harbor/internal/events"
	"harbor/internal/model"
	"harbor/internal/secrets"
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

	// 3. tools/list -> 14 tools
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
	if len(listResp.Result.Tools) != 14 {
		t.Fatalf("len(tools) = %d, want 14", len(listResp.Result.Tools))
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

	// 4b. harbor_report_changes with mustReview flag + reason
	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      30,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_report_changes",
			"arguments": map[string]any{
				"mustReview": []map[string]any{
					{
						"path":   targetFile,
						"reason": "State transition & refund guard needs careful review",
					},
				},
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("harbor_report_changes mustReview status=%d body=%s", rec.Code, rec.Body.String())
	}
	updated, ok = st.GetAgent(agent.ID)
	if !ok || updated.TouchedRepos[extRepo].MustReview["service.go"] != "State transition & refund guard needs careful review" {
		t.Fatalf("expected mustReview reason persisted for service.go, got %+v", updated.TouchedRepos[extRepo])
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
				"replaceAll": true,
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

	// 8. Structured decision options + verification items in harbor_submit_plan
	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      9,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_submit_plan",
			"arguments": map[string]any{
				"title":   "Structured Decisions Plan",
				"summary": "Supports quick-pick options and verification checklist.",
				"questions": []any{
					map[string]any{
						"question":    "Revoke single device or all sessions on reuse?",
						"options":     []string{"Single device family", "All user sessions"},
						"recommended": "Single device family",
					},
					"Any rollout window constraint?",
				},
				"verification": []any{
					map[string]any{"label": "Run auth race tests", "command": "go test -race ./internal/auth/..."},
					"Verify 401 replay manually in browser",
				},
				"steps": []map[string]any{
					{"id": "step-1", "title": "Rotate token", "detail": "Rotate inside lock"},
				},
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("harbor_submit_plan structured status=%d body=%s", rec.Code, rec.Body.String())
	}
	structuredPlan, err := st.GetPlan(agent.ID)
	if err != nil || structuredPlan == nil {
		t.Fatalf("GetPlan structured: %v", err)
	}
	if len(structuredPlan.Questions) != 2 {
		t.Fatalf("expected 2 questions, got %+v", structuredPlan.Questions)
	}
	if len(structuredPlan.DecisionOptions) != 1 || len(structuredPlan.DecisionOptions[0].Options) != 2 || structuredPlan.DecisionOptions[0].Recommended != "Single device family" {
		t.Fatalf("unexpected decisionOptions: %+v", structuredPlan.DecisionOptions)
	}
	if len(structuredPlan.Verification) != 2 || structuredPlan.Verification[0].Command != "go test -race ./internal/auth/..." || structuredPlan.Verification[1].Status != "pending" {
		t.Fatalf("unexpected verification items: %+v", structuredPlan.Verification)
	}

	// 9. harbor_update_verification updates status + note on matching verification checks
	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      10,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_update_verification",
			"arguments": map[string]any{
				"updates": []map[string]any{
					{
						"id":     structuredPlan.Verification[0].ID,
						"status": "passed",
						"note":   "42 tests passed in 1.1s",
					},
					{
						"label":  "401 replay",
						"status": "failed",
						"note":   "dev2 returned 200 instead of 401",
					},
				},
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("harbor_update_verification status=%d body=%s", rec.Code, rec.Body.String())
	}
	verifiedPlan, err := st.GetPlan(agent.ID)
	if err != nil || verifiedPlan == nil {
		t.Fatalf("GetPlan after verification update: %v", err)
	}
	if verifiedPlan.Verification[0].Status != "passed" || verifiedPlan.Verification[0].Note != "42 tests passed in 1.1s" {
		t.Fatalf("expected verification[0] passed with note, got %+v", verifiedPlan.Verification[0])
	}
	if verifiedPlan.Verification[1].Status != "failed" || verifiedPlan.Verification[1].Note != "dev2 returned 200 instead of 401" {
		t.Fatalf("expected verification[1] failed with note, got %+v", verifiedPlan.Verification[1])
	}

	// 10. harbor_get_deployments returns deployment state and supports environment filtering
	h.SetDeploymentsFetcher(func(_ context.Context, gotAgentID string, refresh bool) ([]model.RepoDeployments, error) {
		if gotAgentID != agent.ID {
			t.Fatalf("unexpected agentID=%s", gotAgentID)
		}
		return []model.RepoDeployments{
			{
				TargetName:    "ws",
				Repo:          "acme/repo",
				CurrentBranch: "JUNO-3407",
				Environments: []model.DeploymentEnvironment{
					{Name: "dev1", Ref: "JUNO-3407", SHA: "4fcc477"},
					{Name: "dev2", Ref: "JUNO-3405", SHA: "cd5bc45"},
				},
				PendingApprovals: []model.PendingDeploymentApproval{
					{ID: "app-1", EnvironmentName: "dev1", Ref: "JUNO-3407"},
					{ID: "app-2", EnvironmentName: "dev2", Ref: "JUNO-3405"},
				},
				Runs: []model.DeploymentRun{
					{ID: 1, Name: "Deploy dev1", Environment: "dev1"},
					{ID: 2, Name: "Deploy dev2", Environment: "dev2"},
				},
			},
		}, nil
	})
	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      11,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_get_deployments",
			"arguments": map[string]any{
				"environment": "dev2",
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("harbor_get_deployments status=%d body=%s", rec.Code, rec.Body.String())
	}
	var rpcResp struct {
		Result struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &rpcResp); err != nil {
		t.Fatalf("decode harbor_get_deployments rpc: %v", err)
	}
	if rpcResp.Result.IsError || len(rpcResp.Result.Content) == 0 {
		t.Fatalf("unexpected harbor_get_deployments result: %+v", rpcResp)
	}
	var depOut []model.RepoDeployments
	if err := json.Unmarshal([]byte(rpcResp.Result.Content[0].Text), &depOut); err != nil {
		t.Fatalf("decode harbor_get_deployments payload: %v", err)
	}
	if len(depOut) != 1 || len(depOut[0].Environments) != 1 || depOut[0].Environments[0].Name != "dev2" ||
		len(depOut[0].PendingApprovals) != 1 || depOut[0].PendingApprovals[0].EnvironmentName != "dev2" ||
		len(depOut[0].Runs) != 1 || depOut[0].Runs[0].Environment != "dev2" {
		t.Fatalf("unexpected filtered deployments: %+v", depOut)
	}

	// 11. Multi-PR harbor_raise_issues preserves distinct PRs side-by-side and disambiguates duplicate IDs
	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      12,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_raise_issues",
			"arguments": map[string]any{
				"replaceAll": true,
				"pr":         map[string]any{"repo": "acme/repo", "number": 412},
				"issues": []map[string]any{
					{"id": "dup-1", "filePath": "a.go", "lineNumber": 10, "severity": "high", "title": "First PR bug", "detail": "first"},
				},
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("harbor_raise_issues PR1 status=%d body=%s", rec.Code, rec.Body.String())
	}

	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      13,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_raise_issues",
			"arguments": map[string]any{
				"pr": map[string]any{"repo": "acme/other", "number": 99},
				"issues": []map[string]any{
					{"id": "dup-1", "filePath": "b.go", "lineNumber": 20, "severity": "medium", "title": "Second PR bug", "detail": "second"},
				},
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("harbor_raise_issues PR2 status=%d body=%s", rec.Code, rec.Body.String())
	}

	multiIssues, err := st.GetIssues(agent.ID)
	if err != nil || len(multiIssues) != 2 {
		t.Fatalf("expected 2 issues across two PRs, got %+v err=%v", multiIssues, err)
	}
	if multiIssues[0].ID == multiIssues[1].ID {
		t.Fatalf("expected distinct issue IDs across PRs, both were %q", multiIssues[0].ID)
	}
	if multiIssues[0].PRNumber != 412 || multiIssues[1].PRNumber != 99 {
		t.Fatalf("expected PR #412 and #99 preserved, got %+v", multiIssues)
	}

	// Raise a new issue on PR #412; existing PR #412 AND PR #99 issues must both remain (additive merge)
	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      14,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_raise_issues",
			"arguments": map[string]any{
				"pr": map[string]any{"repo": "acme/repo", "number": 412},
				"issues": []map[string]any{
					{"filePath": "a2.go", "lineNumber": 12, "severity": "critical", "title": "Updated PR1 bug", "detail": "updated"},
				},
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("harbor_raise_issues PR1 update status=%d body=%s", rec.Code, rec.Body.String())
	}
	afterPR1Update, err := st.GetIssues(agent.ID)
	if err != nil || len(afterPR1Update) != 3 || afterPR1Update[0].PRNumber != 412 || afterPR1Update[0].Title != "Updated PR1 bug" {
		t.Fatalf("expected additive merge with 3 issues (both PR #412 issues + PR #99), got %+v err=%v", afterPR1Update, err)
	}

	// Re-raising the same issue title/file updates in place instead of duplicating
	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      141,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_raise_issues",
			"arguments": map[string]any{
				"pr": map[string]any{"repo": "acme/repo", "number": 412},
				"issues": []map[string]any{
					{"filePath": "a2.go", "lineNumber": 12, "severity": "critical", "title": "Updated PR1 bug", "detail": "updated detail v2"},
				},
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("harbor_raise_issues PR1 idempotent update status=%d body=%s", rec.Code, rec.Body.String())
	}
	afterIdempotent, err := st.GetIssues(agent.ID)
	if err != nil || len(afterIdempotent) != 3 || afterIdempotent[0].Detail != "updated detail v2" {
		t.Fatalf("expected in-place update preserving all 3 issues, got %+v err=%v", afterIdempotent, err)
	}

	// Clear only PR #99 via empty issues list scoped to #99; PR #412 must remain
	rec = postRPC(t, mux, agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      15,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_raise_issues",
			"arguments": map[string]any{
				"pr":     map[string]any{"repo": "acme/other", "number": 99},
				"issues": []map[string]any{},
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("harbor_raise_issues clear PR2 status=%d body=%s", rec.Code, rec.Body.String())
	}
	afterPR2Clear, err := st.GetIssues(agent.ID)
	if err != nil || len(afterPR2Clear) != 2 || afterPR2Clear[0].PRNumber != 412 || afterPR2Clear[1].PRNumber != 412 {
		t.Fatalf("expected only PR #412 issues remaining after clearing PR #99, got %+v err=%v", afterPR2Clear, err)
	}
}

func TestMCPSecretsTools(t *testing.T) {
	t.Setenv("HARBOR_DISABLE_KEYRING", "1")
	st, err := store.New("")
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	ag, err := st.CreateAgent(model.CreateAgentInput{
		Name:    "JUNO-3444",
		Targets: []model.CreateTargetInput{{Name: "ws", Path: t.TempDir(), Kind: model.TargetKindFolder}},
	})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	vault, err := secrets.NewVault(t.TempDir())
	if err != nil {
		t.Fatalf("NewVault: %v", err)
	}
	allowTrue, allowFalse := true, false
	if _, err := vault.Create(model.UpsertSecretInput{
		Key:         "DEV3_TEST_PASSWORD",
		Value:       "super-secret-value-123",
		Env:         "dev3",
		URL:         "https://app.dev3.acme.example/login",
		Username:    "qa.user@acme.example",
		Description: "QA user login",
		AllowMCP:    &allowTrue,
	}); err != nil {
		t.Fatalf("Create enabled secret: %v", err)
	}
	if _, err := vault.Create(model.UpsertSecretInput{
		Key:      "PRIVATE_MANUAL_KEY",
		Value:    "should-never-leak",
		Env:      "staging",
		AllowMCP: &allowFalse,
	}); err != nil {
		t.Fatalf("Create disabled secret: %v", err)
	}

	broker := events.NewBroker()
	h := NewHandler(st, broker, nil, nil)
	h.SetSecretsVault(vault)
	mux := http.NewServeMux()
	mux.Handle("/mcp/agents/{id}", h)

	subCh, unsub := broker.Subscribe()
	defer unsub()

	// List returns metadata + URL without any secret values.
	listRec := postRPC(t, mux, ag.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "harbor_list_secrets",
			"arguments": map[string]any{"env": "dev3"},
		},
	})
	if listRec.Code != http.StatusOK {
		t.Fatalf("harbor_list_secrets status=%d body=%s", listRec.Code, listRec.Body.String())
	}
	listBody := listRec.Body.String()
	if strings.Contains(listBody, "super-secret-value-123") || strings.Contains(listBody, "should-never-leak") {
		t.Fatalf("harbor_list_secrets leaked plaintext secret value: %s", listBody)
	}
	if !strings.Contains(listBody, "DEV3_TEST_PASSWORD") || !strings.Contains(listBody, "https://app.dev3.acme.example/login") || !strings.Contains(listBody, "qa.user@acme.example") {
		t.Fatalf("harbor_list_secrets missing expected metadata: %s", listBody)
	}

	// Get returns enabled secret value + URL and records LastUsedBy.
	getRec := postRPC(t, mux, ag.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "harbor_get_secret",
			"arguments": map[string]any{"key": "DEV3_TEST_PASSWORD"},
		},
	})
	var toolResp struct {
		Result struct {
			IsError bool `json:"isError"`
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &toolResp); err != nil {
		t.Fatalf("decode harbor_get_secret: %v", err)
	}
	if toolResp.Result.IsError || len(toolResp.Result.Content) == 0 {
		t.Fatalf("unexpected harbor_get_secret result: %s", getRec.Body.String())
	}
	text := toolResp.Result.Content[0].Text
	if !strings.Contains(text, "super-secret-value-123") || !strings.Contains(text, "https://app.dev3.acme.example/login") || !strings.Contains(text, "qa.user@acme.example") {
		t.Fatalf("expected secret value, URL, and username in response, got %s", text)
	}
	if !strings.Contains(text, "Do not echo, print, or quote") {
		t.Fatalf("expected non-echo warning in harbor_get_secret response, got %s", text)
	}

	entries := vault.List("dev3")
	if len(entries) != 1 || entries[0].LastUsedBy != "JUNO-3444" || entries[0].LastUsedAt == "" {
		t.Fatalf("expected LastUsedBy=JUNO-3444, got %+v", entries)
	}

	var accessEvent *events.Event
drainAccess:
	for {
		select {
		case ev := <-subCh:
			if ev.Type == "secret.accessed" {
				evCopy := ev
				accessEvent = &evCopy
			}
		default:
			break drainAccess
		}
	}
	if accessEvent == nil {
		t.Fatalf("expected secret.accessed event after harbor_get_secret")
	}
	payloadBytes, err := json.Marshal(accessEvent.Payload)
	if err != nil {
		t.Fatalf("marshal secret.accessed payload: %v", err)
	}
	payloadStr := string(payloadBytes)
	if !strings.Contains(payloadStr, `"key":"DEV3_TEST_PASSWORD"`) ||
		!strings.Contains(payloadStr, `"agentName":"JUNO-3444"`) ||
		!strings.Contains(payloadStr, `"tool":"harbor_get_secret"`) {
		t.Fatalf("unexpected secret.accessed payload: %s", payloadStr)
	}
	if strings.Contains(payloadStr, "super-secret-value-123") {
		t.Fatalf("secret.accessed event leaked plaintext secret: %s", payloadStr)
	}

	// Disabled secret must be denied cleanly.
	deniedRec := postRPC(t, mux, ag.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      3,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "harbor_get_secret",
			"arguments": map[string]any{"key": "PRIVATE_MANUAL_KEY"},
		},
	})
	var deniedResp struct {
		Result struct {
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(deniedRec.Body.Bytes(), &deniedResp); err != nil {
		t.Fatalf("decode denied response: %v", err)
	}
	if !deniedResp.Result.IsError {
		t.Fatalf("expected isError=true for MCP-disabled secret, got %s", deniedRec.Body.String())
	}

	// harbor_run_with_secrets injects env vars ($KEY, $KEY_USERNAME, $KEY_URL) overriding stale env and redacts leaked stdout/stderr.
	t.Setenv("DEV3_TEST_PASSWORD", "stale-inherited-value")
	runRec := postRPC(t, mux, ag.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      4,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_run_with_secrets",
			"arguments": map[string]any{
				"secretKeys": []string{"DEV3_TEST_PASSWORD"},
				"command":    `printf "user=%s url=%s pass=%s\n" "$DEV3_TEST_PASSWORD_USERNAME" "$DEV3_TEST_PASSWORD_URL" "$DEV3_TEST_PASSWORD"; printf "err=%s\n" "$DEV3_TEST_PASSWORD" >&2`,
			},
		},
	})
	if err := json.Unmarshal(runRec.Body.Bytes(), &toolResp); err != nil {
		t.Fatalf("decode harbor_run_with_secrets: %v", err)
	}
	if toolResp.Result.IsError || len(toolResp.Result.Content) == 0 {
		t.Fatalf("unexpected harbor_run_with_secrets result: %s", runRec.Body.String())
	}
	runText := toolResp.Result.Content[0].Text
	if strings.Contains(runText, "super-secret-value-123") || strings.Contains(runText, "stale-inherited-value") {
		t.Fatalf("harbor_run_with_secrets leaked secret value or used stale env in output: %s", runText)
	}
	if !strings.Contains(runText, "[REDACTED:DEV3_TEST_PASSWORD]") || !strings.Contains(runText, "qa.user@acme.example") || !strings.Contains(runText, "https://app.dev3.acme.example/login") {
		t.Fatalf("harbor_run_with_secrets missing redacted marker or metadata: %s", runText)
	}

	// harbor_run_with_secrets refuses disabled secrets without running command.
	deniedRunRec := postRPC(t, mux, ag.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      5,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_run_with_secrets",
			"arguments": map[string]any{
				"secretKeys": []string{"DEV3_TEST_PASSWORD", "PRIVATE_MANUAL_KEY"},
				"command":    "echo should-not-run",
			},
		},
	})
	if err := json.Unmarshal(deniedRunRec.Body.Bytes(), &deniedResp); err != nil {
		t.Fatalf("decode denied run response: %v", err)
	}
	if !deniedResp.Result.IsError {
		t.Fatalf("expected isError=true for disabled secret in harbor_run_with_secrets, got %s", deniedRunRec.Body.String())
	}

	audit := h.ListSecretAudit()
	if len(audit) < 4 {
		t.Fatalf("expected >=4 audit entries (get, denied get, run, denied run), got %d: %+v", len(audit), audit)
	}
	auditBytes, err := json.Marshal(audit)
	if err != nil {
		t.Fatalf("marshal secret audit: %v", err)
	}
	auditStr := string(auditBytes)
	if strings.Contains(auditStr, "super-secret-value-123") || strings.Contains(auditStr, "should-never-leak") {
		t.Fatalf("secret audit leaked plaintext secret: %s", auditStr)
	}
	if !strings.Contains(auditStr, `"outcome":"allowed"`) || !strings.Contains(auditStr, `"outcome":"blocked"`) || !strings.Contains(auditStr, `"mode":"raw"`) || !strings.Contains(auditStr, `"mode":"direct"`) {
		t.Fatalf("expected allowed/blocked outcomes and raw/direct modes in audit: %s", auditStr)
	}

	// MCP writes (issues & tests) scrub secret values before storing.
	_ = postRPC(t, mux, ag.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      6,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_raise_issues",
			"arguments": map[string]any{
				"issues": []map[string]any{
					{
						"id":       "iss-sec-1",
						"filePath": "auth.go",
						"severity": "low",
						"title":    "Note about super-secret-value-123",
						"detail":   "password was super-secret-value-123",
					},
				},
			},
		},
	})
	savedIssues, err := st.GetIssues(ag.ID)
	if err != nil || len(savedIssues) != 1 {
		t.Fatalf("GetIssues = %+v err=%v", savedIssues, err)
	}
	if strings.Contains(savedIssues[0].Title, "super-secret-value-123") || !strings.Contains(savedIssues[0].Detail, "[REDACTED:DEV3_TEST_PASSWORD]") {
		t.Fatalf("expected issue text to be redacted, got %+v", savedIssues[0])
	}

	_ = postRPC(t, mux, ag.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      7,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_upsert_tests",
			"arguments": map[string]any{
				"tests": []map[string]any{
					{
						"id":       "tc-sec-1",
						"title":    "Login test",
						"evidence": "logged in with super-secret-value-123",
					},
				},
			},
		},
	})
	savedTests, err := st.GetTests(ag.ID)
	if err != nil || len(savedTests) != 1 {
		t.Fatalf("GetTests = %+v err=%v", savedTests, err)
	}
	if strings.Contains(savedTests[0].Evidence, "super-secret-value-123") || !strings.Contains(savedTests[0].Evidence, "[REDACTED:DEV3_TEST_PASSWORD]") {
		t.Fatalf("expected test evidence to be redacted, got %+v", savedTests[0])
	}
}

func TestMCPRenameSessionRespectsManualTitles(t *testing.T) {
	st, err := store.New("")
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	broker := events.NewBroker()
	h := NewHandler(st, broker, nil, nil)
	mux := http.NewServeMux()
	mux.Handle("/mcp/agents/{id}", h)

	workspace := filepath.Join(t.TempDir(), "my-repo")
	if err := os.MkdirAll(workspace, 0o755); err != nil {
		t.Fatalf("mkdir workspace: %v", err)
	}

	// 1. Session created without explicit name defaults to folder name & allows auto-rename.
	defaultAg, err := st.CreateAgent(model.CreateAgentInput{Cwd: workspace})
	if err != nil {
		t.Fatalf("CreateAgent default: %v", err)
	}
	if defaultAg.NameSource != model.AgentNameSourceDefault {
		t.Fatalf("expected default NameSource, got %q", defaultAg.NameSource)
	}

	subCh, unsub := broker.Subscribe()
	defer unsub()

	callRename := func(agentID, rawName string) (string, bool) {
		t.Helper()
		rec := postRPC(t, mux, agentID, map[string]any{
			"jsonrpc": "2.0",
			"id":      1,
			"method":  "tools/call",
			"params": map[string]any{
				"name":      "harbor_rename_session",
				"arguments": map[string]any{"name": rawName},
			},
		})
		if rec.Code != http.StatusOK {
			t.Fatalf("rename status=%d body=%s", rec.Code, rec.Body.String())
		}
		var resp struct {
			Result struct {
				Content []struct {
					Text string `json:"text"`
				} `json:"content"`
				IsError bool `json:"isError"`
			} `json:"result"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode response: %v", err)
		}
		text := ""
		if len(resp.Result.Content) > 0 {
			text = resp.Result.Content[0].Text
		}
		return text, resp.Result.IsError
	}

	txt, isErr := callRename(defaultAg.ID, "  JUNO-3466\n  rate   limits  ")
	if isErr || !strings.Contains(txt, `"JUNO-3466 rate limits"`) {
		t.Fatalf("unexpected rename response: isErr=%v text=%q", isErr, txt)
	}
	got, _ := st.GetAgent(defaultAg.ID)
	if got.Name != "JUNO-3466 rate limits" || got.NameSource != model.AgentNameSourceAuto {
		t.Fatalf("after auto-rename = %+v", got)
	}
	select {
	case ev := <-subCh:
		if ev.Type != "agent.updated" || ev.AgentID != defaultAg.ID {
			t.Fatalf("unexpected SSE event: %+v", ev)
		}
	default:
		t.Fatalf("expected agent.updated event on auto-rename")
	}

	// Second auto-rename can refine an auto-named session and truncates to 48 runes.
	longTitle := "JUNO-3466 rate limits and approval verification across payment endpoints"
	txt, isErr = callRename(defaultAg.ID, longTitle)
	if isErr {
		t.Fatalf("unexpected error refining auto-rename: %s", txt)
	}
	got, _ = st.GetAgent(defaultAg.ID)
	if got.NameSource != model.AgentNameSourceAuto || len([]rune(got.Name)) > 48 || !strings.HasPrefix(got.Name, "JUNO-3466") {
		t.Fatalf("expected truncated refined auto name, got %q (%d runes)", got.Name, len([]rune(got.Name)))
	}

	// Once user renames via UpdateAgent, NameSource becomes manual and blocks auto-rename.
	manualTitle := "My Custom Title"
	if _, err := st.UpdateAgent(defaultAg.ID, model.UpdateAgentInput{Name: &manualTitle}); err != nil {
		t.Fatalf("UpdateAgent manual rename: %v", err)
	}
	txt, isErr = callRename(defaultAg.ID, "JUNO-9999")
	if isErr || !strings.Contains(txt, "manual title is locked") {
		t.Fatalf("expected locked no-op message, got isErr=%v text=%q", isErr, txt)
	}
	got, _ = st.GetAgent(defaultAg.ID)
	if got.Name != manualTitle || got.NameSource != model.AgentNameSourceManual {
		t.Fatalf("expected manual title preserved, got %+v", got)
	}

	// 2. Session created with an explicit name starts locked as manual.
	explicitAg, err := st.CreateAgent(model.CreateAgentInput{Name: "API Bug Hunt", Cwd: workspace})
	if err != nil {
		t.Fatalf("CreateAgent explicit: %v", err)
	}
	if explicitAg.NameSource != model.AgentNameSourceManual {
		t.Fatalf("expected manual NameSource on explicit create, got %q", explicitAg.NameSource)
	}
	txt, isErr = callRename(explicitAg.ID, "JUNO-1111")
	if isErr || !strings.Contains(txt, "manual title is locked") {
		t.Fatalf("expected explicit session to stay locked, got isErr=%v text=%q", isErr, txt)
	}
	got, _ = st.GetAgent(explicitAg.ID)
	if got.Name != "API Bug Hunt" {
		t.Fatalf("expected explicit title preserved, got %q", got.Name)
	}
}

func TestMCPSecretApprovalGate(t *testing.T) {
	t.Setenv("HARBOR_DISABLE_KEYRING", "1")
	st, err := store.New("")
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	vault, err := secrets.NewVault(t.TempDir())
	if err != nil {
		t.Fatalf("secrets.NewVault: %v", err)
	}
	broker := events.NewBroker()
	h := NewHandler(st, broker, nil, nil)
	h.SetSecretsVault(vault)
	h.approvalTimeout = 3 * time.Second

	mux := http.NewServeMux()
	mux.Handle("/mcp/agents/{id}", h)

	workspace := t.TempDir()
	ag, err := st.CreateAgent(model.CreateAgentInput{Name: "gate-test", Cwd: workspace})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	allowMCP := true
	reqApproval := true
	noApproval := false

	if _, err := vault.Create(model.UpsertSecretInput{
		Key:             "AUTO_KEY",
		Value:           "auto-val-999",
		Env:             "dev",
		AllowMCP:        &allowMCP,
		RequireApproval: &noApproval,
	}); err != nil {
		t.Fatalf("Create AUTO_KEY: %v", err)
	}
	if _, err := vault.Create(model.UpsertSecretInput{
		Key:             "GUARDED_KEY",
		Value:           "guarded-val-999",
		Env:             "prod",
		AllowMCP:        &allowMCP,
		RequireApproval: &reqApproval,
	}); err != nil {
		t.Fatalf("Create GUARDED_KEY: %v", err)
	}

	callRun := func(key, cmd string) (string, bool) {
		rec := postRPC(t, mux, ag.ID, map[string]any{
			"jsonrpc": "2.0",
			"id":      1,
			"method":  "tools/call",
			"params": map[string]any{
				"name": "harbor_run_with_secrets",
				"arguments": map[string]any{
					"secretKeys": []string{key},
					"command":    cmd,
				},
			},
		})
		var resp struct {
			Result struct {
				Content []struct {
					Text string `json:"text"`
				} `json:"content"`
				IsError bool `json:"isError"`
			} `json:"result"`
		}
		if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
			t.Fatalf("decode run: %v", err)
		}
		txt := ""
		if len(resp.Result.Content) > 0 {
			txt = resp.Result.Content[0].Text
		}
		return txt, resp.Result.IsError
	}

	// 1. Secret without RequireApproval executes immediately.
	txt, isErr := callRun("AUTO_KEY", `echo "len=${#AUTO_KEY}"`)
	if isErr || !strings.Contains(txt, "len=12") {
		t.Fatalf("AUTO_KEY run failed: isErr=%v txt=%s", isErr, txt)
	}

	subCh, unsub := broker.Subscribe()
	defer unsub()

	waitApprovalID := func(wantCmd string) string {
		t.Helper()
		deadline := time.After(2 * time.Second)
		for {
			select {
			case ev := <-subCh:
				if ev.Type != "secret.approval.requested" {
					continue
				}
				req, ok := ev.Payload.(model.SecretApprovalRequest)
				if !ok {
					t.Fatalf("unexpected approval payload %T", ev.Payload)
				}
				if req.Command != wantCmd {
					t.Fatalf("approval command = %q, want %q", req.Command, wantCmd)
				}
				return req.ID
			case <-deadline:
				t.Fatalf("timed out waiting for secret.approval.requested event")
			}
		}
	}

	type callRes struct {
		txt   string
		isErr bool
	}

	// 2. Guarded key denied blocks execution and does not record LastUsedBy.
	resCh := make(chan callRes, 1)
	go func() {
		t, e := callRun("GUARDED_KEY", `echo "$GUARDED_KEY"`)
		resCh <- callRes{t, e}
	}()
	reqID := waitApprovalID(`echo "$GUARDED_KEY"`)
	if _, ok := h.ResolveApproval(reqID, ApprovalDeny); !ok {
		t.Fatalf("ResolveApproval deny returned false")
	}
	res := <-resCh
	if !res.isErr || !strings.Contains(res.txt, "denied") {
		t.Fatalf("expected denied error, got isErr=%v txt=%q", res.isErr, res.txt)
	}
	for _, e := range vault.List("all") {
		if e.Key == "GUARDED_KEY" && e.LastUsedBy != "" {
			t.Fatalf("denied call should not record LastUsedBy, got %+v", e)
		}
	}

	// 3. allow_once executes once; subsequent call prompts again.
	go func() {
		t, e := callRun("GUARDED_KEY", `echo "len=${#GUARDED_KEY}"`)
		resCh <- callRes{t, e}
	}()
	reqID = waitApprovalID(`echo "len=${#GUARDED_KEY}"`)
	if _, ok := h.ResolveApproval(reqID, ApprovalAllowOnce); !ok {
		t.Fatalf("ResolveApproval allow_once returned false")
	}
	res = <-resCh
	if res.isErr || !strings.Contains(res.txt, "len=15") {
		t.Fatalf("expected allow_once success, got isErr=%v txt=%q", res.isErr, res.txt)
	}

	// 4. Next call prompts again; allow_session allows it AND future calls in same session.
	go func() {
		t, e := callRun("GUARDED_KEY", `echo "ok-session-1"`)
		resCh <- callRes{t, e}
	}()
	reqID = waitApprovalID(`echo "ok-session-1"`)
	if _, ok := h.ResolveApproval(reqID, ApprovalAllowSession); !ok {
		t.Fatalf("ResolveApproval allow_session returned false")
	}
	res = <-resCh
	if res.isErr || !strings.Contains(res.txt, "ok-session-1") {
		t.Fatalf("expected allow_session success, got isErr=%v txt=%q", res.isErr, res.txt)
	}

	// Follow-up call in same session should NOT block.
	txt, isErr = callRun("GUARDED_KEY", `echo "ok-session-2"`)
	if isErr || !strings.Contains(txt, "ok-session-2") {
		t.Fatalf("follow-up after allow_session should succeed without prompt: isErr=%v txt=%q", isErr, txt)
	}
}

func TestMCPSecretProxyOnlyBlocksGetAndMasksEnv(t *testing.T) {
	t.Setenv("HARBOR_DISABLE_KEYRING", "1")
	st, err := store.New("")
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	vault, err := secrets.NewVault(t.TempDir())
	if err != nil {
		t.Fatalf("secrets.NewVault: %v", err)
	}

	var receivedHeader string
	targetSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		receivedHeader = r.Header.Get("Authorization")
		_, _ = w.Write([]byte(`{"status":"ok"}`))
	}))
	defer targetSrv.Close()

	broker := events.NewBroker()
	h := NewHandler(st, broker, nil, nil)
	h.SetSecretsVault(vault)

	mux := http.NewServeMux()
	mux.Handle("/mcp/agents/{id}", h)

	ag, err := st.CreateAgent(model.CreateAgentInput{Name: "proxy-mcp", Cwd: t.TempDir()})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	allowMCP := true
	proxyTrue := true
	if _, err := vault.Create(model.UpsertSecretInput{
		Key:       "API_PROXY_TOKEN",
		Value:     "real-token-xyz-789",
		Env:       "dev",
		URL:       targetSrv.URL,
		AllowMCP:  &allowMCP,
		ProxyOnly: &proxyTrue,
	}); err != nil {
		t.Fatalf("Create API_PROXY_TOKEN: %v", err)
	}
	if _, err := vault.Create(model.UpsertSecretInput{
		Key:      "MONGO_URI",
		Value:    "mongodb://user:pass@localhost:27017/db",
		Env:      "dev",
		AllowMCP: &allowMCP,
	}); err != nil {
		t.Fatalf("Create MONGO_URI: %v", err)
	}

	// 1. harbor_get_secret is blocked on ProxyOnly keys.
	getRec := postRPC(t, mux, ag.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "harbor_get_secret",
			"arguments": map[string]any{"key": "API_PROXY_TOKEN"},
		},
	})
	var getResp struct {
		Result struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(getRec.Body.Bytes(), &getResp); err != nil {
		t.Fatalf("decode getResp: %v", err)
	}
	if !getResp.Result.IsError || !strings.Contains(getResp.Result.Content[0].Text, "Proxy") {
		t.Fatalf("expected Proxy mode error on harbor_get_secret, got %+v", getResp.Result)
	}

	// 2. harbor_run_with_secrets gives placeholder in $API_PROXY_TOKEN while passing real MONGO_URI and swapping header to targetSrv.
	cmd := `echo "PH=$API_PROXY_TOKEN DB=$MONGO_URI"; curl -sS -H "Authorization: Bearer $API_PROXY_TOKEN" "$API_PROXY_TOKEN_URL/ping"`
	runRec := postRPC(t, mux, ag.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_run_with_secrets",
			"arguments": map[string]any{
				"secretKeys": []string{"API_PROXY_TOKEN", "MONGO_URI"},
				"command":    cmd,
			},
		},
	})
	var runResp struct {
		Result struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
			IsError bool `json:"isError"`
		} `json:"result"`
	}
	if err := json.Unmarshal(runRec.Body.Bytes(), &runResp); err != nil {
		t.Fatalf("decode runResp: %v", err)
	}
	if runResp.Result.IsError {
		t.Fatalf("run failed: %s", runResp.Result.Content[0].Text)
	}
	outText := runResp.Result.Content[0].Text
	if !strings.Contains(outText, "PH=__HARBOR_SECRET_") || strings.Contains(outText, "real-token-xyz-789") {
		t.Fatalf("expected placeholder in env output and no real token, got: %s", outText)
	}
	if !strings.Contains(outText, "[REDACTED:MONGO_URI]") || !strings.Contains(outText, `\"status\":\"ok\"`) {
		t.Fatalf("expected scrubbed DB env and HTTP response, got: %s", outText)
	}
	if !strings.Contains(outText, `"API_PROXY_TOKEN"`) {
		t.Fatalf("expected proxiedKeys metadata, got: %s", outText)
	}
	if receivedHeader != "Bearer real-token-xyz-789" {
		t.Fatalf("target server Authorization = %q, want Bearer real-token-xyz-789", receivedHeader)
	}
}

func TestMCPListSecretsValueKindAndMode(t *testing.T) {
	t.Setenv("HARBOR_DISABLE_KEYRING", "1")
	st, err := store.New("")
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	vault, err := secrets.NewVault(t.TempDir())
	if err != nil {
		t.Fatalf("secrets.NewVault: %v", err)
	}

	allowMCP := true
	proxyTrue := true
	if _, err := vault.Create(model.UpsertSecretInput{
		Key:       "PROD_MONGO",
		Value:     "mongodb://user:p%40ss@10.4.2.20:27017/?authSource=app",
		Env:       "prod",
		URL:       "mongodb://user@10.4.2.20:27017/?authSource=app",
		AllowMCP:  &allowMCP,
		ProxyOnly: &proxyTrue,
	}); err != nil {
		t.Fatalf("Create PROD_MONGO: %v", err)
	}
	if _, err := vault.Create(model.UpsertSecretInput{
		Key:       "PROD_HTTP_TOKEN",
		Value:     "tok_secret_value_999",
		Env:       "prod",
		URL:       "https://api.acme.example",
		AllowMCP:  &allowMCP,
		ProxyOnly: &proxyTrue,
	}); err != nil {
		t.Fatalf("Create PROD_HTTP_TOKEN: %v", err)
	}
	if _, err := vault.Create(model.UpsertSecretInput{
		Key:      "PROD_DIRECT_PASS",
		Value:    "plain-pw-only",
		Env:      "prod",
		AllowMCP: &allowMCP,
	}); err != nil {
		t.Fatalf("Create PROD_DIRECT_PASS: %v", err)
	}

	h := NewHandler(st, events.NewBroker(), nil, nil)
	h.SetSecretsVault(vault)
	mux := http.NewServeMux()
	mux.Handle("/mcp/agents/{id}", h)

	ag, err := st.CreateAgent(model.CreateAgentInput{Name: "secrets-meta", Cwd: t.TempDir()})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	rec := postRPC(t, mux, ag.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "harbor_list_secrets",
			"arguments": map[string]any{"env": "prod"},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("harbor_list_secrets status=%d body=%s", rec.Code, rec.Body.String())
	}
	var rpcResp struct {
		Result struct {
			Content []struct {
				Text string `json:"text"`
			} `json:"content"`
		} `json:"result"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &rpcResp); err != nil {
		t.Fatalf("decode rpcResp: %v", err)
	}
	payloadText := rpcResp.Result.Content[0].Text
	if strings.Contains(payloadText, "p%40ss") || strings.Contains(payloadText, "tok_secret_value_999") || strings.Contains(payloadText, "plain-pw-only") {
		t.Fatalf("harbor_list_secrets leaked secret value: %s", payloadText)
	}

	var parsed struct {
		Secrets []struct {
			Key       string `json:"key"`
			Mode      string `json:"mode"`
			ValueKind string `json:"valueKind"`
		} `json:"secrets"`
	}
	if err := json.Unmarshal([]byte(payloadText), &parsed); err != nil {
		t.Fatalf("decode secrets payload: %v", err)
	}
	got := make(map[string][2]string, len(parsed.Secrets))
	for _, s := range parsed.Secrets {
		got[s.Key] = [2]string{s.Mode, s.ValueKind}
	}
	if got["PROD_MONGO"] != [2]string{"script", "uri"} {
		t.Fatalf("PROD_MONGO (mode, valueKind) = %v, want [script uri]", got["PROD_MONGO"])
	}
	if got["PROD_HTTP_TOKEN"] != [2]string{"proxy", "secret"} {
		t.Fatalf("PROD_HTTP_TOKEN (mode, valueKind) = %v, want [proxy secret]", got["PROD_HTTP_TOKEN"])
	}
	if got["PROD_DIRECT_PASS"] != [2]string{"direct", "secret"} {
		t.Fatalf("PROD_DIRECT_PASS (mode, valueKind) = %v, want [direct secret]", got["PROD_DIRECT_PASS"])
	}
}
