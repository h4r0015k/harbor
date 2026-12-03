package server

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"harbor/internal/model"
)

func seedTestDraftPlan(t *testing.T, srv *Server, cwd string) (model.Agent, model.AgentPlan) {
	t.Helper()
	agent, err := srv.store.CreateAgent(model.CreateAgentInput{
		Name: "plan-sync-agent",
		Cwd:  cwd,
	})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}
	plan, err := srv.store.UpsertPlan(agent.ID, model.AgentPlan{
		Title:  "Auth fix",
		Status: model.PlanStatusDraft,
		Steps: []model.PlanStep{
			{ID: "s1", Title: "Add guard", Status: "pending"},
			{ID: "s2", Title: "Write tests", Status: "pending"},
		},
	})
	if err != nil {
		t.Fatalf("UpsertPlan: %v", err)
	}
	return agent, plan
}

func postHookJSON(t *testing.T, srv *Server, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatalf("marshal body: %v", err)
	}
	req := httptest.NewRequest(http.MethodPost, path, bytes.NewReader(raw))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("POST %s status = %d, want 200 (%s)", path, rec.Code, rec.Body.String())
	}
	return rec
}

func TestUpdatePlanStepAutoPromotesPlanStatus(t *testing.T) {
	srv, _ := newTestServer(t, "")
	agent, _ := seedTestDraftPlan(t, srv, t.TempDir())

	// Skipping a step inside a draft keeps the plan in draft.
	p, err := srv.store.UpdatePlanStep(agent.ID, "s2", "skipped")
	if err != nil {
		t.Fatalf("UpdatePlanStep skip: %v", err)
	}
	if p.Status != model.PlanStatusDraft {
		t.Fatalf("status after draft skip = %q, want draft", p.Status)
	}

	// Starting work on a step promotes draft -> executing.
	p, err = srv.store.UpdatePlanStep(agent.ID, "s1", "in_progress")
	if err != nil {
		t.Fatalf("UpdatePlanStep in_progress: %v", err)
	}
	if p.Status != model.PlanStatusExecuting {
		t.Fatalf("status after in_progress = %q, want executing", p.Status)
	}

	// Completing remaining steps (s1=done, s2=skipped) promotes executing -> completed.
	p, err = srv.store.UpdatePlanStep(agent.ID, "s1", "done")
	if err != nil {
		t.Fatalf("UpdatePlanStep done: %v", err)
	}
	if p.Status != model.PlanStatusCompleted {
		t.Fatalf("status after all finished = %q, want completed", p.Status)
	}

	// Re-opening a step reverts completed -> executing.
	p, err = srv.store.UpdatePlanStep(agent.ID, "s2", "in_progress")
	if err != nil {
		t.Fatalf("UpdatePlanStep reopen: %v", err)
	}
	if p.Status != model.PlanStatusExecuting {
		t.Fatalf("status after reopen = %q, want executing", p.Status)
	}
}

func TestHookExitPlanModePromotesAndReminds(t *testing.T) {
	srv, _ := newTestServer(t, "")
	agent, _ := seedTestDraftPlan(t, srv, t.TempDir())

	rec := postHookJSON(t, srv, "/api/hooks/"+agent.ID+"?claude=1", map[string]any{
		"hook_event_name": "PostToolUse",
		"tool_name":       "ExitPlanMode",
		"tool_input":      map[string]any{},
	})

	plan, err := srv.store.GetPlan(agent.ID)
	if err != nil || plan == nil {
		t.Fatalf("GetPlan: %v", err)
	}
	if plan.Status != model.PlanStatusExecuting {
		t.Fatalf("plan status = %q, want executing", plan.Status)
	}

	var resp struct {
		HookSpecificOutput struct {
			HookEventName     string `json:"hookEventName"`
			AdditionalContext string `json:"additionalContext"`
		} `json:"hookSpecificOutput"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if resp.HookSpecificOutput.HookEventName != "PostToolUse" {
		t.Fatalf("hookEventName = %q, want PostToolUse", resp.HookSpecificOutput.HookEventName)
	}
	ctx := resp.HookSpecificOutput.AdditionalContext
	if !strings.Contains(ctx, "harbor_update_plan_step") || !strings.Contains(ctx, "s1: Add guard") {
		t.Fatalf("expected execution reminder with step IDs, got %q", ctx)
	}
}

func TestHookRepoEditPromotesDraftButPlanFileWriteDoesNot(t *testing.T) {
	srv, _ := newTestServer(t, "")
	tmp := t.TempDir()
	runGitForTest(t, tmp, "init")

	planFile := filepath.Join(tmp, ".claude", "plans", "auth-fix.md")
	if err := os.MkdirAll(filepath.Dir(planFile), 0o755); err != nil {
		t.Fatalf("mkdir plans: %v", err)
	}
	if err := os.WriteFile(planFile, []byte("# Plan: Auth fix\n1. Add guard\n2. Write tests\n"), 0o644); err != nil {
		t.Fatalf("write plan file: %v", err)
	}

	codeFile := filepath.Join(tmp, "main.go")
	if err := os.WriteFile(codeFile, []byte("package main\n"), 0o644); err != nil {
		t.Fatalf("write code file: %v", err)
	}

	agent, _ := seedTestDraftPlan(t, srv, tmp)

	// Writing to /.claude/plans/ must NOT promote a draft plan.
	postHookJSON(t, srv, "/api/hooks/"+agent.ID+"?claude=1", map[string]any{
		"hook_event_name": "PostToolUse",
		"tool_name":       "Write",
		"cwd":             tmp,
		"tool_input": map[string]any{
			"file_path": planFile,
		},
	})
	plan, _ := srv.store.GetPlan(agent.ID)
	if plan.Status != model.PlanStatusDraft {
		t.Fatalf("status after plan file write = %q, want draft", plan.Status)
	}

	// Editing a real repository file MUST promote the draft plan to executing.
	postHookJSON(t, srv, "/api/hooks/"+agent.ID+"?claude=1", map[string]any{
		"hook_event_name": "PostToolUse",
		"tool_name":       "Edit",
		"cwd":             tmp,
		"tool_input": map[string]any{
			"file_path": codeFile,
		},
	})
	plan, _ = srv.store.GetPlan(agent.ID)
	if plan.Status != model.PlanStatusExecuting {
		t.Fatalf("status after repo Edit = %q, want executing", plan.Status)
	}
}

func TestHookUserPromptApprovalVsRevision(t *testing.T) {
	srv, _ := newTestServer(t, "")
	agent, _ := seedTestDraftPlan(t, srv, t.TempDir())

	// A revision request must keep the plan as draft.
	postHookJSON(t, srv, "/api/hooks/"+agent.ID+"?claude=1", map[string]any{
		"hook_event_name": "UserPromptSubmit",
		"prompt":          "revise the plan to add rollback steps",
	})
	plan, _ := srv.store.GetPlan(agent.ID)
	if plan.Status != model.PlanStatusDraft {
		t.Fatalf("status after revise prompt = %q, want draft", plan.Status)
	}

	// A direct approval in terminal promotes draft -> executing and nudges Claude.
	rec := postHookJSON(t, srv, "/api/hooks/"+agent.ID+"?claude=1", map[string]any{
		"hook_event_name": "UserPromptSubmit",
		"prompt":          "looks good, go ahead",
	})
	plan, _ = srv.store.GetPlan(agent.ID)
	if plan.Status != model.PlanStatusExecuting {
		t.Fatalf("status after approval prompt = %q, want executing", plan.Status)
	}

	var resp struct {
		HookSpecificOutput struct {
			HookEventName     string `json:"hookEventName"`
			AdditionalContext string `json:"additionalContext"`
		} `json:"hookSpecificOutput"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &resp); err != nil {
		t.Fatalf("unmarshal response: %v", err)
	}
	if resp.HookSpecificOutput.HookEventName != "UserPromptSubmit" {
		t.Fatalf("hookEventName = %q, want UserPromptSubmit", resp.HookSpecificOutput.HookEventName)
	}
	ctx := resp.HookSpecificOutput.AdditionalContext
	if !strings.Contains(ctx, "harbor_update_plan_step") || !strings.Contains(ctx, "s2: Write tests") {
		t.Fatalf("expected execution reminder with step IDs, got %q", ctx)
	}
}

func TestParseMarkdownPlanExtractsVerification(t *testing.T) {
	md := `# Token Rotation

Update refresh flow cleanly.

## Steps
1. Lock rotation — Add per-family mutex.

## Verification
- Run unit race suite: ` + "`go test -race ./internal/auth/...`" + `
- Confirm single refresh request in DevTools Network tab
`
	plan, ok := parseMarkdownPlan(md)
	if !ok {
		t.Fatalf("expected parseMarkdownPlan to succeed")
	}
	if len(plan.Verification) != 2 {
		t.Fatalf("expected 2 verification items, got %+v", plan.Verification)
	}
	if plan.Verification[0].Command != "go test -race ./internal/auth/..." {
		t.Fatalf("unexpected command: %q", plan.Verification[0].Command)
	}
	if plan.Verification[1].Command != "" || plan.Verification[1].Status != "pending" {
		t.Fatalf("unexpected 2nd verification item: %+v", plan.Verification[1])
	}
}
