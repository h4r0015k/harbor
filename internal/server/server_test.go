package server

import (
	"bufio"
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

	"github.com/coder/websocket"

	"harbor/internal/events"
	"harbor/internal/model"
	"harbor/internal/store"
	"harbor/internal/terminal"
)

func newTestServer(t *testing.T, dataPath string) (*Server, *store.Store) {
	t.Helper()
	st, err := store.New(dataPath)
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	termMgr := terminal.NewManager(terminal.Options{Command: "/bin/sh"})
	t.Cleanup(termMgr.CloseAll)
	return New(st, events.NewBroker(), termMgr, nil), st
}

func runGitForTest(t *testing.T, dir string, args ...string) {
	t.Helper()
	cmd := exec.Command("git", args...)
	cmd.Dir = dir
	if out, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("git %v failed: %v\n%s", args, err, out)
	}
}

func TestLiveGitDiffEndpoint(t *testing.T) {
	repoDir := t.TempDir()
	runGitForTest(t, repoDir, "init")
	runGitForTest(t, repoDir, "config", "user.email", "test@example.com")
	runGitForTest(t, repoDir, "config", "user.name", "Test")

	filePath := filepath.Join(repoDir, "main.go")
	if err := os.WriteFile(filePath, []byte("package main\nfunc main() {}\n"), 0o644); err != nil {
		t.Fatalf("write initial file: %v", err)
	}
	runGitForTest(t, repoDir, "add", "main.go")
	runGitForTest(t, repoDir, "commit", "-m", "init")

	if err := os.WriteFile(filePath, []byte("package main\n\nimport \"fmt\"\n\nfunc main() {\n\tfmt.Println(\"hi\")\n}\n"), 0o644); err != nil {
		t.Fatalf("write modified file: %v", err)
	}

	srv, _ := newTestServer(t, "")
	ts := httptest.NewServer(srv)
	defer ts.Close()

	createBody, err := json.Marshal(map[string]any{
		"name": "live-diff-agent",
		"cwd":  repoDir,
		"targets": []map[string]any{
			{"name": "repo", "path": repoDir, "kind": "repo"},
		},
	})
	if err != nil {
		t.Fatalf("marshal create request: %v", err)
	}

	resp, err := http.Post(ts.URL+"/api/agents", "application/json", bytes.NewReader(createBody))
	if err != nil {
		t.Fatalf("POST /api/agents: %v", err)
	}
	var created model.Agent
	if err := json.NewDecoder(resp.Body).Decode(&created); err != nil {
		resp.Body.Close()
		t.Fatalf("decode created agent: %v", err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusCreated {
		t.Fatalf("POST /api/agents status = %d, want 201", resp.StatusCode)
	}

	diffResp, err := http.Get(ts.URL + "/api/agents/" + created.ID + "/diff?mode=working")
	if err != nil {
		t.Fatalf("GET diff: %v", err)
	}
	defer diffResp.Body.Close()
	if diffResp.StatusCode != http.StatusOK {
		t.Fatalf("GET diff status = %d, want 200", diffResp.StatusCode)
	}

	var files []model.DiffFile
	if err := json.NewDecoder(diffResp.Body).Decode(&files); err != nil {
		t.Fatalf("decode diff files: %v", err)
	}
	if len(files) != 1 {
		t.Fatalf("len(files) = %d, want 1 (%+v)", len(files), files)
	}
	if files[0].Path != "main.go" || files[0].Additions == 0 {
		t.Fatalf("unexpected diff file: %+v", files[0])
	}

	agentsResp, err := http.Get(ts.URL + "/api/agents")
	if err != nil {
		t.Fatalf("GET /api/agents: %v", err)
	}
	defer agentsResp.Body.Close()
	var agents []model.Agent
	if err := json.NewDecoder(agentsResp.Body).Decode(&agents); err != nil {
		t.Fatalf("decode agents: %v", err)
	}
	if len(agents) != 1 || len(agents[0].Targets) != 1 {
		t.Fatalf("unexpected agents payload: %+v", agents)
	}
	tgt := agents[0].Targets[0]
	if tgt.FilesChanged != 1 || tgt.Additions != files[0].Additions {
		t.Fatalf("target stats not updated: %+v (diff additions=%d)", tgt, files[0].Additions)
	}
}

func doJSON(t *testing.T, h http.Handler, method, path string, body any) *httptest.ResponseRecorder {
	t.Helper()
	var buf bytes.Buffer
	if body != nil {
		if err := json.NewEncoder(&buf).Encode(body); err != nil {
			t.Fatalf("encode body: %v", err)
		}
	}
	req := httptest.NewRequest(method, path, &buf)
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func TestHealthAndAgentLifecycle(t *testing.T) {
	srv, _ := newTestServer(t, "")

	rec := doJSON(t, srv, http.MethodGet, "/api/health", nil)
	if rec.Code != http.StatusOK {
		t.Fatalf("health status = %d, want 200", rec.Code)
	}

	rec = doJSON(t, srv, http.MethodPost, "/api/agents", model.CreateAgentInput{
		Name: "Billing Fix",
		Targets: []model.CreateTargetInput{
			{Name: "api-server", Kind: model.TargetKindWorktree, Branch: "agent/billing"},
		},
		InitialPrompt: "Fix invoice rounding",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create agent status = %d, body = %s", rec.Code, rec.Body.String())
	}

	var created model.Agent
	if err := json.Unmarshal(rec.Body.Bytes(), &created); err != nil {
		t.Fatalf("unmarshal created: %v", err)
	}
	if created.ID == "" || created.Status != model.AgentStatusWorking {
		t.Fatalf("unexpected created agent: %+v", created)
	}

	newName := "billing-v2"
	rec = doJSON(t, srv, http.MethodPatch, "/api/agents/"+created.ID, model.UpdateAgentInput{
		Name: &newName,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("rename agent status = %d, body = %s", rec.Code, rec.Body.String())
	}

	rec = doJSON(t, srv, http.MethodPost, "/api/agents/"+created.ID+"/targets", model.CreateTargetInput{
		Name: "docs",
		Kind: model.TargetKindFolder,
		Path: "/tmp/docs",
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("add target status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var addedTarget model.WorkspaceTarget
	if err := json.Unmarshal(rec.Body.Bytes(), &addedTarget); err != nil {
		t.Fatalf("unmarshal target: %v", err)
	}

	rec = doJSON(t, srv, http.MethodDelete, "/api/agents/"+created.ID+"/targets/"+addedTarget.ID, nil)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("remove target status = %d, want 204", rec.Code)
	}

	rec = doJSON(t, srv, http.MethodDelete, "/api/agents/"+created.ID, nil)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("delete agent status = %d, want 204", rec.Code)
	}

	rec = doJSON(t, srv, http.MethodGet, "/api/agents/"+created.ID+"/plan", nil)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("deleted agent plan lookup = %d, want 404", rec.Code)
	}
}

func TestPlanIssuesFeedbackAndHook(t *testing.T) {
	srv, _ := newTestServer(t, "")

	rec := doJSON(t, srv, http.MethodPost, "/api/agents", model.CreateAgentInput{
		Name: "auth-refresh",
		Targets: []model.CreateTargetInput{
			{Name: "api-server", Kind: model.TargetKindWorktree},
		},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create agent = %d", rec.Code)
	}
	var agent model.Agent
	if err := json.Unmarshal(rec.Body.Bytes(), &agent); err != nil {
		t.Fatalf("unmarshal agent: %v", err)
	}

	rec = doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/plan", model.AgentPlan{
		Title:     "Single-flight refresh lock",
		Summary:   "Coalesce parallel refresh requests.",
		Questions: []string{"Revoke whole token family on reuse?"},
		Steps: []model.PlanStep{
			{ID: "step-1", Title: "Add mutex", Detail: "Guard token rotation", Status: "pending"},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("submit plan = %d, body = %s", rec.Code, rec.Body.String())
	}

	var plan model.AgentPlan
	if err := json.Unmarshal(rec.Body.Bytes(), &plan); err != nil {
		t.Fatalf("unmarshal plan: %v", err)
	}
	if plan.Version != 1 || plan.Status != model.PlanStatusDraft {
		t.Fatalf("unexpected plan: %+v", plan)
	}

	rec = doJSON(t, srv, http.MethodPatch, "/api/agents/"+agent.ID+"/plan/steps/step-1", model.UpdateStepStatusInput{
		Status: "done",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("update plan step = %d, body = %s", rec.Code, rec.Body.String())
	}

	rec = doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/issues", model.RaiseIssuesInput{
		Issues: []model.ReviewIssue{
			{
				TargetName: "api-server",
				FilePath:   "internal/auth/refresh.go",
				LineNumber: 41,
				Severity:   model.SeverityHigh,
				Category:   "race",
				Title:      "Uncancelled background context",
				Detail:     "Use caller ctx with timeout.",
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("raise issues = %d, body = %s", rec.Code, rec.Body.String())
	}
	var issues []model.ReviewIssue
	if err := json.Unmarshal(rec.Body.Bytes(), &issues); err != nil || len(issues) != 1 {
		t.Fatalf("unexpected issues: err=%v len=%d", err, len(issues))
	}

	rec = doJSON(t, srv, http.MethodPatch, "/api/agents/"+agent.ID+"/issues/"+issues[0].ID, model.UpdateIssueStatusInput{
		Status: model.IssueStatusFixed,
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("update issue status = %d", rec.Code)
	}

	line := 41
	rec = doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/feedback", map[string]any{
		"items": []model.FeedbackItem{
			{
				Source:     "local_diff",
				TargetID:   agent.Targets[0].ID,
				TargetName: "api-server",
				FilePath:   "internal/auth/refresh.go",
				LineNumber: &line,
				Body:       "Drop WithoutCancel here",
			},
		},
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("feedback = %d, body = %s", rec.Code, rec.Body.String())
	}
	if !strings.Contains(rec.Body.String(), "[api-server] internal/auth/refresh.go:41") {
		t.Fatalf("unexpected feedback prompt: %s", rec.Body.String())
	}

	rec = doJSON(t, srv, http.MethodPost, "/api/hooks/"+agent.ID, model.HookEventInput{
		Status: model.AgentStatusWorking,
		Detail: "Running go test -race",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("hook = %d, body = %s", rec.Code, rec.Body.String())
	}
}

func TestSSEBroadcastAndDisconnect(t *testing.T) {
	srv, st := newTestServer(t, "")
	agent, err := st.CreateAgent(model.CreateAgentInput{Name: "sse-agent"})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	ts := httptest.NewServer(srv)
	defer func() {
		ts.CloseClientConnections()
		ts.Close()
	}()

	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodGet, ts.URL+"/api/events", nil)
	if err != nil {
		t.Fatalf("NewRequest: %v", err)
	}
	resp, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatalf("GET /api/events: %v", err)
	}
	defer resp.Body.Close()

	reader := bufio.NewReader(resp.Body)
	line, err := reader.ReadString('\n')
	if err != nil || !strings.HasPrefix(line, ": connected") {
		t.Fatalf("expected connected comment, got %q (err=%v)", line, err)
	}
	_, _ = reader.ReadString('\n') // blank line after comment

	rec := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/plan", model.AgentPlan{
		Title:   "Stream test plan",
		Summary: "Verify live SSE",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("submit plan = %d", rec.Code)
	}

	type result struct {
		eventLine string
		err       error
	}
	gotCh := make(chan result, 1)
	go func() {
		evLine, readErr := reader.ReadString('\n')
		gotCh <- result{eventLine: evLine, err: readErr}
	}()

	select {
	case res := <-gotCh:
		if res.err != nil {
			t.Fatalf("reading SSE frame: %v", res.err)
		}
		if !strings.Contains(res.eventLine, "event: plan.updated") {
			t.Fatalf("expected event: plan.updated, got %q", res.eventLine)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for SSE plan.updated event")
	}
}

func TestAtomicJSONPersistence(t *testing.T) {
	stateFile := filepath.Join(t.TempDir(), "state.json")
	st1, err := store.New(stateFile)
	if err != nil {
		t.Fatalf("store.New #1: %v", err)
	}
	created, err := st1.CreateAgent(model.CreateAgentInput{Name: "persist-me"})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}
	if _, err := st1.UpsertPlan(created.ID, model.AgentPlan{
		Title:   "Persisted plan",
		Summary: "Survives restart",
	}); err != nil {
		t.Fatalf("UpsertPlan: %v", err)
	}

	st2, err := store.New(stateFile)
	if err != nil {
		t.Fatalf("store.New #2: %v", err)
	}
	agents := st2.ListAgents()
	if len(agents) != 1 || agents[0].ID != created.ID {
		t.Fatalf("reloaded agents = %+v, want %s", agents, created.ID)
	}
	plan, err := st2.GetPlan(created.ID)
	if err != nil || plan == nil || plan.Title != "Persisted plan" {
		t.Fatalf("reloaded plan = %+v, err=%v", plan, err)
	}
}

func TestValidationAndClaudeHookPayloads(t *testing.T) {
	srv, st := newTestServer(t, "")
	agent, err := st.CreateAgent(model.CreateAgentInput{Name: "validate-agent"})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	if rec := doJSON(t, srv, http.MethodPatch, "/api/agents/"+agent.ID, map[string]any{}); rec.Code != http.StatusBadRequest {
		t.Fatalf("empty patch status = %d, want 400", rec.Code)
	}
	if rec := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/plan", model.AgentPlan{
		Title:  "Bad status plan",
		Status: "bogus",
	}); rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid plan status = %d, want 400", rec.Code)
	}
	if rec := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/plan", model.AgentPlan{
		Title: "Bad step plan",
		Steps: []model.PlanStep{{Title: "Step 1", Status: "unknown"}},
	}); rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid step status = %d, want 400", rec.Code)
	}
	if rec := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/issues", model.RaiseIssuesInput{
		Issues: []model.ReviewIssue{{Title: "Bad sev", Severity: "critical"}},
	}); rec.Code != http.StatusBadRequest {
		t.Fatalf("invalid issue severity = %d, want 400", rec.Code)
	}

	rec := doJSON(t, srv, http.MethodPost, "/api/hooks/"+agent.ID, map[string]string{
		"hook_event_name": "Notification",
		"message":         "Need approval",
	})
	if rec.Code != http.StatusOK {
		t.Fatalf("claude hook status = %d, body = %s", rec.Code, rec.Body.String())
	}
	var updated model.Agent
	if err := json.Unmarshal(rec.Body.Bytes(), &updated); err != nil {
		t.Fatalf("unmarshal updated agent: %v", err)
	}
	if updated.Status != model.AgentStatusNeedsAttention || updated.StatusDetail != "Need approval" {
		t.Fatalf("unexpected hook result: %+v", updated)
	}
}

func TestTerminalWebSocketFeedbackAndRestart(t *testing.T) {
	srv, _ := newTestServer(t, "")
	ts := httptest.NewServer(srv)
	defer func() {
		ts.CloseClientConnections()
		ts.Close()
	}()

	workDir := t.TempDir()
	rec := doJSON(t, srv, http.MethodPost, "/api/agents", model.CreateAgentInput{
		Name: "pty-agent",
		Cwd:  workDir,
		Targets: []model.CreateTargetInput{
			{Name: "api-server", Path: workDir, Kind: model.TargetKindFolder},
		},
	})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create agent = %d, body = %s", rec.Code, rec.Body.String())
	}
	var agent model.Agent
	if err := json.Unmarshal(rec.Body.Bytes(), &agent); err != nil {
		t.Fatalf("unmarshal agent: %v", err)
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	wsURL := "ws" + strings.TrimPrefix(ts.URL, "http") + "/ws/agents/" + agent.ID + "/terminal"
	conn, _, err := websocket.Dial(ctx, wsURL, nil)
	if err != nil {
		t.Fatalf("websocket.Dial: %v", err)
	}
	defer conn.CloseNow()

	if err := conn.Write(ctx, websocket.MessageText, []byte(`{"type":"resize","cols":100,"rows":30}`)); err != nil {
		t.Fatalf("ws resize write: %v", err)
	}
	if err := conn.Write(ctx, websocket.MessageText, []byte(`{"type":"input","data":"echo ws-pty-ok\n"}`)); err != nil {
		t.Fatalf("ws input write: %v", err)
	}

	var out strings.Builder
	for !strings.Contains(out.String(), "ws-pty-ok") {
		_, chunk, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("ws read before echo: %v (got %q)", err, out.String())
		}
		out.Write(chunk)
	}

	fbRec := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/feedback", map[string]any{
		"items": []model.FeedbackItem{
			{
				Source:     "local_diff",
				TargetID:   agent.Targets[0].ID,
				TargetName: "api-server",
				FilePath:   "main.go",
				Body:       "pty-feedback-check",
			},
		},
	})
	if fbRec.Code != http.StatusOK {
		t.Fatalf("feedback status = %d, body = %s", fbRec.Code, fbRec.Body.String())
	}
	if !strings.Contains(fbRec.Body.String(), `"injected":true`) {
		t.Fatalf("expected injected=true in feedback response: %s", fbRec.Body.String())
	}

	for !strings.Contains(out.String(), "pty-feedback-check") {
		_, chunk, err := conn.Read(ctx)
		if err != nil {
			t.Fatalf("ws read waiting for injected feedback: %v (got %q)", err, out.String())
		}
		out.Write(chunk)
	}

	restartRec := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/restart", nil)
	if restartRec.Code != http.StatusOK {
		t.Fatalf("restart status = %d, body = %s", restartRec.Code, restartRec.Body.String())
	}
}
