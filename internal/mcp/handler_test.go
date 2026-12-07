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

	// 3. tools/list -> 13 tools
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
	if len(listResp.Result.Tools) != 13 {
		t.Fatalf("len(tools) = %d, want 13", len(listResp.Result.Tools))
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
				"pr": map[string]any{"repo": "acme/repo", "number": 412},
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

	// Re-raise only PR #412; PR #99 must remain intact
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
	if err != nil || len(afterPR1Update) != 2 || afterPR1Update[0].PRNumber != 412 || afterPR1Update[0].Title != "Updated PR1 bug" || afterPR1Update[1].PRNumber != 99 {
		t.Fatalf("expected PR #412 updated and PR #99 untouched, got %+v err=%v", afterPR1Update, err)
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
	if err != nil || len(afterPR2Clear) != 1 || afterPR2Clear[0].PRNumber != 412 {
		t.Fatalf("expected only PR #412 remaining after clearing PR #99, got %+v err=%v", afterPR2Clear, err)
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

	h := NewHandler(st, events.NewBroker(), nil, nil)
	h.SetSecretsVault(vault)
	mux := http.NewServeMux()
	mux.Handle("/mcp/agents/{id}", h)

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
