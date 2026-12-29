package server

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/coder/websocket"

	"harbor/internal/events"
	"harbor/internal/git"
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
	workspace := t.TempDir()
	repoDir := filepath.Join(workspace, "app")
	if err := os.MkdirAll(repoDir, 0o755); err != nil {
		t.Fatalf("mkdir repoDir: %v", err)
	}
	runGitForTest(t, repoDir, "init")
	runGitForTest(t, repoDir, "config", "user.email", "test@example.com")
	runGitForTest(t, repoDir, "config", "user.name", "Test")

	mainPath := filepath.Join(repoDir, "main.go")
	otherPath := filepath.Join(repoDir, "other.go")
	if err := os.WriteFile(mainPath, []byte("package main\nfunc main() {}\n"), 0o644); err != nil {
		t.Fatalf("write initial main.go: %v", err)
	}
	if err := os.WriteFile(otherPath, []byte("package main\nfunc other() {}\n"), 0o644); err != nil {
		t.Fatalf("write initial other.go: %v", err)
	}
	runGitForTest(t, repoDir, "add", ".")
	runGitForTest(t, repoDir, "commit", "-m", "init")

	// Pre-existing dirty change in other.go should NOT leak into an untouched session
	if err := os.WriteFile(otherPath, []byte("package main\nfunc other() { _ = 1 }\n"), 0o644); err != nil {
		t.Fatalf("dirty other.go: %v", err)
	}
	if err := os.WriteFile(mainPath, []byte("package main\n\nimport \"fmt\"\n\nfunc main() {\n\tfmt.Println(\"hi\")\n}\n"), 0o644); err != nil {
		t.Fatalf("write modified main.go: %v", err)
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

	// 1. Before any hook/MCP touch, session diff is empty (no pre-existing dirty leak)
	diffResp, err := http.Get(ts.URL + "/api/agents/" + created.ID + "/diff?mode=working")
	if err != nil {
		t.Fatalf("GET session diff: %v", err)
	}
	var emptyFiles []model.DiffFile
	if err := json.NewDecoder(diffResp.Body).Decode(&emptyFiles); err != nil {
		diffResp.Body.Close()
		t.Fatalf("decode empty diff: %v", err)
	}
	diffResp.Body.Close()
	if len(emptyFiles) != 0 {
		t.Fatalf("expected 0 session diffs before touches, got %+v", emptyFiles)
	}

	// Workspace scope still returns both dirty files when explicitly requested
	wsResp, err := http.Get(ts.URL + "/api/agents/" + created.ID + "/diff?mode=working&scope=workspace")
	if err != nil {
		t.Fatalf("GET workspace diff: %v", err)
	}
	var wsFiles []model.DiffFile
	if err := json.NewDecoder(wsResp.Body).Decode(&wsFiles); err != nil {
		wsResp.Body.Close()
		t.Fatalf("decode workspace diff: %v", err)
	}
	wsResp.Body.Close()
	if len(wsFiles) != 2 {
		t.Fatalf("expected 2 workspace diffs, got %d (%+v)", len(wsFiles), wsFiles)
	}

	// 2. PostToolUse (Edit) records main.go -> session diff returns ONLY main.go
	editHookBody, _ := json.Marshal(map[string]any{
		"hook_event_name": "PostToolUse",
		"tool_name":       "Edit",
		"cwd":             repoDir,
		"tool_input":      map[string]any{"file_path": mainPath},
	})
	hookResp, err := http.Post(ts.URL+"/api/hooks/"+created.ID, "application/json", bytes.NewReader(editHookBody))
	if err != nil {
		t.Fatalf("POST edit hook: %v", err)
	}
	hookResp.Body.Close()
	if hookResp.StatusCode != http.StatusOK {
		t.Fatalf("hook status = %d, want 200", hookResp.StatusCode)
	}

	diffResp2, err := http.Get(ts.URL + "/api/agents/" + created.ID + "/diff?mode=working")
	if err != nil {
		t.Fatalf("GET diff after edit hook: %v", err)
	}
	var files []model.DiffFile
	if err := json.NewDecoder(diffResp2.Body).Decode(&files); err != nil {
		diffResp2.Body.Close()
		t.Fatalf("decode diff files: %v", err)
	}
	diffResp2.Body.Close()
	if len(files) != 1 || files[0].Path != "main.go" || files[0].Additions == 0 {
		t.Fatalf("expected only main.go in session diff, got %+v", files)
	}

	// Target stats reflect ONLY main.go
	agentsResp, err := http.Get(ts.URL + "/api/agents")
	if err != nil {
		t.Fatalf("GET /api/agents: %v", err)
	}
	var agents []model.Agent
	if err := json.NewDecoder(agentsResp.Body).Decode(&agents); err != nil {
		agentsResp.Body.Close()
		t.Fatalf("decode agents: %v", err)
	}
	agentsResp.Body.Close()
	tgt := agents[0].Targets[0]
	if tgt.FilesChanged != 1 || tgt.Additions != files[0].Additions {
		t.Fatalf("target stats not updated cleanly: %+v (diff additions=%d)", tgt, files[0].Additions)
	}

	// 3. Single-file endpoint loads main.go on demand
	singleResp, err := http.Get(ts.URL + "/api/agents/" + created.ID + "/diff/file?targetId=" + tgt.ID + "&path=main.go&mode=working")
	if err != nil {
		t.Fatalf("GET single diff: %v", err)
	}
	var singleFile model.DiffFile
	if err := json.NewDecoder(singleResp.Body).Decode(&singleFile); err != nil {
		singleResp.Body.Close()
		t.Fatalf("decode single diff: %v", err)
	}
	singleResp.Body.Close()
	if singleFile.Path != "main.go" || len(singleFile.Hunks) == 0 {
		t.Fatalf("unexpected single file diff: %+v", singleFile)
	}

	// 4. PreToolUse(Bash) -> create new script file -> PostToolUse(Bash) attributes ONLY bash-gen.txt (still ignores other.go)
	preBashBody, _ := json.Marshal(map[string]any{
		"hook_event_name": "PreToolUse",
		"tool_name":       "Bash",
		"tool_use_id":     "tu-bash-1",
		"cwd":             repoDir,
	})
	preResp, err := http.Post(ts.URL+"/api/hooks/"+created.ID, "application/json", bytes.NewReader(preBashBody))
	if err != nil {
		t.Fatalf("POST pre bash hook: %v", err)
	}
	preResp.Body.Close()

	if err := os.WriteFile(filepath.Join(repoDir, "bash-gen.txt"), []byte("generated\n"), 0o644); err != nil {
		t.Fatalf("write bash-gen.txt: %v", err)
	}

	postBashBody, _ := json.Marshal(map[string]any{
		"hook_event_name": "PostToolUse",
		"tool_name":       "Bash",
		"tool_use_id":     "tu-bash-1",
		"cwd":             repoDir,
	})
	postResp, err := http.Post(ts.URL+"/api/hooks/"+created.ID, "application/json", bytes.NewReader(postBashBody))
	if err != nil {
		t.Fatalf("POST post bash hook: %v", err)
	}
	postResp.Body.Close()

	diffResp3, err := http.Get(ts.URL + "/api/agents/" + created.ID + "/diff?mode=working")
	if err != nil {
		t.Fatalf("GET diff after bash hook: %v", err)
	}
	var afterBashFiles []model.DiffFile
	if err := json.NewDecoder(diffResp3.Body).Decode(&afterBashFiles); err != nil {
		diffResp3.Body.Close()
		t.Fatalf("decode diff after bash: %v", err)
	}
	diffResp3.Body.Close()
	if len(afterBashFiles) != 2 {
		t.Fatalf("expected main.go + bash-gen.txt, got %+v", afterBashFiles)
	}

	// 5. MCP POST /mcp/agents/{id} harbor_report_changes attaches an external repo
	extRepo := filepath.Join(workspace, "external")
	if err := os.MkdirAll(extRepo, 0o755); err != nil {
		t.Fatalf("mkdir extRepo: %v", err)
	}
	runGitForTest(t, extRepo, "init")
	runGitForTest(t, extRepo, "config", "user.email", "test@example.com")
	runGitForTest(t, extRepo, "config", "user.name", "Test")
	extFile := filepath.Join(extRepo, "ext.txt")
	if err := os.WriteFile(extFile, []byte("v1\n"), 0o644); err != nil {
		t.Fatalf("write extFile: %v", err)
	}
	runGitForTest(t, extRepo, "add", ".")
	runGitForTest(t, extRepo, "commit", "-m", "init")
	if err := os.WriteFile(extFile, []byte("v2\n"), 0o644); err != nil {
		t.Fatalf("modify extFile: %v", err)
	}

	mcpBody, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0",
		"id":      10,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "harbor_report_changes",
			"arguments": map[string]any{"paths": []string{extFile}},
		},
	})
	mcpResp, err := http.Post(ts.URL+"/mcp/agents/"+created.ID, "application/json", bytes.NewReader(mcpBody))
	if err != nil {
		t.Fatalf("POST mcp harbor_report_changes: %v", err)
	}
	mcpResp.Body.Close()
	if mcpResp.StatusCode != http.StatusOK {
		t.Fatalf("mcp status = %d, want 200", mcpResp.StatusCode)
	}

	diffResp4, err := http.Get(ts.URL + "/api/agents/" + created.ID + "/diff?mode=working")
	if err != nil {
		t.Fatalf("GET diff after mcp report: %v", err)
	}
	var multiRepoFiles []model.DiffFile
	if err := json.NewDecoder(diffResp4.Body).Decode(&multiRepoFiles); err != nil {
		diffResp4.Body.Close()
		t.Fatalf("decode multiRepoFiles: %v", err)
	}
	diffResp4.Body.Close()
	if len(multiRepoFiles) != 3 {
		t.Fatalf("expected 3 session diffs (main.go, bash-gen.txt, ext.txt), got %d (%+v)", len(multiRepoFiles), multiRepoFiles)
	}
}

func TestContainerBashWorktreeDeltaHook(t *testing.T) {
	container := t.TempDir()
	dirtySibling := filepath.Join(container, "dirty-sibling")
	restapi := filepath.Join(container, "restapi")
	for _, dir := range []string{dirtySibling, restapi} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatalf("mkdir %s: %v", dir, err)
		}
		runGitForTest(t, dir, "init")
		runGitForTest(t, dir, "config", "user.email", "test@example.com")
		runGitForTest(t, dir, "config", "user.name", "Test")
	}

	if err := os.WriteFile(filepath.Join(dirtySibling, "old.txt"), []byte("clean\n"), 0o644); err != nil {
		t.Fatalf("write sibling file: %v", err)
	}
	runGitForTest(t, dirtySibling, "add", ".")
	runGitForTest(t, dirtySibling, "commit", "-m", "init")
	if err := os.WriteFile(filepath.Join(dirtySibling, "old.txt"), []byte("pre-existing dirty\n"), 0o644); err != nil {
		t.Fatalf("dirty sibling file: %v", err)
	}

	if err := os.WriteFile(filepath.Join(restapi, "README.md"), []byte("# restapi\n"), 0o644); err != nil {
		t.Fatalf("write README.md: %v", err)
	}
	runGitForTest(t, restapi, "add", ".")
	runGitForTest(t, restapi, "commit", "-m", "init")

	srv, _ := newTestServer(t, "")
	ts := httptest.NewServer(srv)
	defer ts.Close()

	createBody, _ := json.Marshal(map[string]any{
		"name": "container-agent",
		"cwd":  container,
		"targets": []map[string]any{
			{"name": "dev", "path": container, "kind": "folder"},
		},
	})
	resp, err := http.Post(ts.URL+"/api/agents", "application/json", bytes.NewReader(createBody))
	if err != nil {
		t.Fatalf("POST /api/agents: %v", err)
	}
	var created model.Agent
	if err := json.NewDecoder(resp.Body).Decode(&created); err != nil {
		resp.Body.Close()
		t.Fatalf("decode agent: %v", err)
	}
	resp.Body.Close()

	// Fire PreToolUse(Bash) from the container cwd (not itself a git repo)
	preBody, _ := json.Marshal(map[string]any{
		"hook_event_name": "PreToolUse",
		"tool_name":       "Bash",
		"tool_use_id":     "tu-wt-1",
		"cwd":             container,
	})
	r1, err := http.Post(ts.URL+"/api/hooks/"+created.ID, "application/json", bytes.NewReader(preBody))
	if err != nil {
		t.Fatalf("POST PreToolUse: %v", err)
	}
	r1.Body.Close()

	// Simulate Bash creating a new worktree inside container and editing README.md
	wtDir := filepath.Join(container, "restapi-wt-dummy")
	runGitForTest(t, restapi, "worktree", "add", "-b", "dummy-change", wtDir)
	if err := os.WriteFile(filepath.Join(wtDir, "README.md"), []byte("# restapi\n\n"), 0o644); err != nil {
		t.Fatalf("edit README.md in worktree: %v", err)
	}

	postBody, _ := json.Marshal(map[string]any{
		"hook_event_name": "PostToolUse",
		"tool_name":       "Bash",
		"tool_use_id":     "tu-wt-1",
		"cwd":             container,
	})
	r2, err := http.Post(ts.URL+"/api/hooks/"+created.ID, "application/json", bytes.NewReader(postBody))
	if err != nil {
		t.Fatalf("POST PostToolUse: %v", err)
	}
	r2.Body.Close()

	diffResp, err := http.Get(ts.URL + "/api/agents/" + created.ID + "/diff?mode=working")
	if err != nil {
		t.Fatalf("GET session diff: %v", err)
	}
	defer diffResp.Body.Close()
	var files []model.DiffFile
	if err := json.NewDecoder(diffResp.Body).Decode(&files); err != nil {
		t.Fatalf("decode session diff: %v", err)
	}
	if len(files) != 1 || files[0].Path != "README.md" {
		t.Fatalf("expected only worktree README.md, got %+v", files)
	}
}

func TestPlanMarkdownFallbackAndPlanFeedback(t *testing.T) {
	srv, st := newTestServer(t, "")
	ts := httptest.NewServer(srv)
	defer ts.Close()

	agent, err := st.CreateAgent(model.CreateAgentInput{
		Name: "plan-agent",
		Cwd:  t.TempDir(),
	})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	mdPlan := `# Retry Queue Rollout

Add exponential backoff without blocking sibling workers.

## Steps
1. Wire Retry Helper — Extract backoff calculator into queues/retry.js.
2. Add Tests — Verify cap at 5 attempts.

## Open Questions
- Should dead-letter jobs notify Slack?

## Risks
- Misconfigured jitter could bunch retries.
`

	hookBody, _ := json.Marshal(map[string]any{
		"hook_event_name": "PostToolUse",
		"tool_name":       "ExitPlanMode",
		"tool_input": map[string]any{
			"plan": mdPlan,
		},
	})
	hookResp, err := http.Post(ts.URL+"/api/hooks/"+agent.ID, "application/json", bytes.NewReader(hookBody))
	if err != nil {
		t.Fatalf("POST ExitPlanMode hook: %v", err)
	}
	hookResp.Body.Close()
	if hookResp.StatusCode != http.StatusOK {
		t.Fatalf("ExitPlanMode hook status = %d, want 200", hookResp.StatusCode)
	}

	plan, err := st.GetPlan(agent.ID)
	if err != nil || plan == nil {
		t.Fatalf("GetPlan: %v (plan=%v)", err, plan)
	}
	if plan.Title != "Retry Queue Rollout" || plan.Status != model.PlanStatusDraft {
		t.Fatalf("unexpected plan header: %+v", plan)
	}
	if len(plan.Steps) != 2 || plan.Steps[0].Title != "Wire Retry Helper" {
		t.Fatalf("unexpected plan steps: %+v", plan.Steps)
	}
	if len(plan.Questions) != 1 || len(plan.Risks) != 1 {
		t.Fatalf("expected 1 question & 1 risk, got q=%v r=%v", plan.Questions, plan.Risks)
	}

	emptyRec := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/plan/feedback", map[string]any{
		"prompt": "   ",
	})
	if emptyRec.Code != http.StatusBadRequest {
		t.Fatalf("empty plan feedback status = %d, want 400", emptyRec.Code)
	}

	okRec := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/plan/feedback", map[string]any{
		"prompt": "Revise step 1 to cap delay at 30s.",
	})
	if okRec.Code != http.StatusOK {
		t.Fatalf("valid plan feedback status = %d, body = %s", okRec.Code, okRec.Body.String())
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
		Issues: []model.ReviewIssue{{Title: "Bad sev", Severity: "blocker"}},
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

	// ?claude=1 SessionStart returns empty JSON (system prompt is already passed via --append-system-prompt).
	ssRec := doJSON(t, srv, http.MethodPost, "/api/hooks/"+agent.ID+"?claude=1", map[string]string{
		"hook_event_name": "SessionStart",
	})
	if ssRec.Code != http.StatusOK {
		t.Fatalf("SessionStart hook status = %d, body = %s", ssRec.Code, ssRec.Body.String())
	}
	var ssBody struct {
		HookSpecificOutput struct {
			HookEventName     string `json:"hookEventName"`
			AdditionalContext string `json:"additionalContext"`
		} `json:"hookSpecificOutput"`
	}
	if err := json.Unmarshal(ssRec.Body.Bytes(), &ssBody); err != nil {
		t.Fatalf("unmarshal SessionStart: %v", err)
	}
	if ssBody.HookSpecificOutput.AdditionalContext != "" {
		t.Fatalf("expected empty additionalContext on SessionStart, got %+v", ssBody)
	}

	// ?claude=1 UserPromptSubmit requesting a plan returns plan reminder context.
	upPlanRec := doJSON(t, srv, http.MethodPost, "/api/hooks/"+agent.ID+"?claude=1", map[string]string{
		"hook_event_name": "UserPromptSubmit",
		"prompt":          "plan out a plan to extend logging functionality in admin ui frontend",
	})
	if upPlanRec.Code != http.StatusOK {
		t.Fatalf("UserPromptSubmit plan status = %d, body = %s", upPlanRec.Code, upPlanRec.Body.String())
	}
	var upPlanBody struct {
		HookSpecificOutput struct {
			HookEventName     string `json:"hookEventName"`
			AdditionalContext string `json:"additionalContext"`
		} `json:"hookSpecificOutput"`
	}
	if err := json.Unmarshal(upPlanRec.Body.Bytes(), &upPlanBody); err != nil {
		t.Fatalf("unmarshal UserPromptSubmit plan: %v", err)
	}
	if upPlanBody.HookSpecificOutput.HookEventName != "UserPromptSubmit" || !strings.Contains(upPlanBody.HookSpecificOutput.AdditionalContext, "mcp__harbor__harbor_submit_plan") {
		t.Fatalf("unexpected UserPromptSubmit plan hookSpecificOutput: %+v", upPlanBody)
	}

	// ?claude=1 UserPromptSubmit approving execution returns {} without hookSpecificOutput.
	upExecRec := doJSON(t, srv, http.MethodPost, "/api/hooks/"+agent.ID+"?claude=1", map[string]string{
		"hook_event_name": "UserPromptSubmit",
		"prompt":          "go ahead with the error logging plan",
	})
	if upExecRec.Code != http.StatusOK {
		t.Fatalf("UserPromptSubmit exec status = %d, body = %s", upExecRec.Code, upExecRec.Body.String())
	}
	if strings.Contains(upExecRec.Body.String(), "hookSpecificOutput") {
		t.Fatalf("expected silent {} for approval prompt, got: %s", upExecRec.Body.String())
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

	// Hook capture + resume + fresh restart lifecycle.
	ssHook := doJSON(t, srv, http.MethodPost, "/api/hooks/"+agent.ID+"?claude=1", map[string]string{
		"hook_event_name": "SessionStart",
		"session_id":      "sess-ignore-boot",
	})
	if ssHook.Code != http.StatusOK {
		t.Fatalf("SessionStart hook status = %d", ssHook.Code)
	}
	listAfterBoot := doJSON(t, srv, http.MethodGet, "/api/agents", nil)
	if strings.Contains(listAfterBoot.Body.String(), "sess-ignore-boot") {
		t.Fatalf("SessionStart should not persist claudeSessionId yet: %s", listAfterBoot.Body.String())
	}

	upHook := doJSON(t, srv, http.MethodPost, "/api/hooks/"+agent.ID+"?claude=1", map[string]string{
		"hook_event_name": "UserPromptSubmit",
		"session_id":      "sess-active-9999",
		"prompt":          "check status",
	})
	if upHook.Code != http.StatusOK {
		t.Fatalf("UserPromptSubmit hook status = %d", upHook.Code)
	}

	resumeRestart := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/restart", nil)
	if resumeRestart.Code != http.StatusOK {
		t.Fatalf("resume restart = %d, body = %s", resumeRestart.Code, resumeRestart.Body.String())
	}
	var resumedAgent model.Agent
	if err := json.Unmarshal(resumeRestart.Body.Bytes(), &resumedAgent); err != nil {
		t.Fatalf("unmarshal resumedAgent: %v", err)
	}
	if resumedAgent.ClaudeSessionID != "sess-active-9999" || resumedAgent.StatusDetail != "Session resumed" {
		t.Fatalf("expected preserved claudeSessionId and 'Session resumed', got %+v", resumedAgent)
	}

	freshRestart := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/restart?fresh=1", nil)
	if freshRestart.Code != http.StatusOK {
		t.Fatalf("fresh restart = %d, body = %s", freshRestart.Code, freshRestart.Body.String())
	}
	var freshAgent model.Agent
	if err := json.Unmarshal(freshRestart.Body.Bytes(), &freshAgent); err != nil {
		t.Fatalf("unmarshal freshAgent: %v", err)
	}
	if freshAgent.ClaudeSessionID != "" || freshAgent.StatusDetail != "Fresh session started" {
		t.Fatalf("expected cleared claudeSessionId and 'Fresh session started', got %+v", freshAgent)
	}
}

func TestReviewHookAndGitHubCommentValidation(t *testing.T) {
	srv, st := newTestServer(t, "")
	agent, err := st.CreateAgent(model.CreateAgentInput{Name: "review-agent"})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	// Review prompt injects HARBOR REVIEW REMINDER.
	revHook := doJSON(t, srv, http.MethodPost, "/api/hooks/"+agent.ID+"?claude=1", map[string]string{
		"hook_event_name": "UserPromptSubmit",
		"prompt":          "review https://github.com/acme/api/pull/412 for security issues",
	})
	if revHook.Code != http.StatusOK {
		t.Fatalf("review hook status = %d", revHook.Code)
	}
	if !strings.Contains(revHook.Body.String(), "mcp__harbor__harbor_raise_issues") {
		t.Fatalf("expected harbor_raise_issues hint, got: %s", revHook.Body.String())
	}

	// Fix prompt should NOT trigger review hint.
	fixHook := doJSON(t, srv, http.MethodPost, "/api/hooks/"+agent.ID+"?claude=1", map[string]string{
		"hook_event_name": "UserPromptSubmit",
		"prompt":          "please address these review notes on main.go",
	})
	if strings.Contains(fixHook.Body.String(), "hookSpecificOutput") {
		t.Fatalf("expected silent {} for feedback prompt, got: %s", fixHook.Body.String())
	}

	// Raise issues with top-level PR + critical severity -> sorted critical first.
	raiseRec := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/issues", model.RaiseIssuesInput{
		PR: &model.PRReviewContext{
			URL: "https://github.com/acme/api/pull/412",
		},
		Issues: []model.ReviewIssue{
			{
				ID:         "iss-low",
				FilePath:   "z.go",
				LineNumber: 5,
				Severity:   model.SeverityLow,
				Title:      "Low nit",
				Detail:     "Nit detail",
			},
			{
				ID:         "iss-crit",
				FilePath:   "auth.go",
				LineNumber: 12,
				Severity:   model.SeverityCritical,
				Category:   "security",
				Title:      "Auth bypass",
				Detail:     "Missing signature verification",
			},
		},
	})
	if raiseRec.Code != http.StatusOK {
		t.Fatalf("raise issues = %d, body = %s", raiseRec.Code, raiseRec.Body.String())
	}
	var raised []model.ReviewIssue
	if err := json.Unmarshal(raiseRec.Body.Bytes(), &raised); err != nil {
		t.Fatalf("unmarshal raised: %v", err)
	}
	if len(raised) != 2 || raised[0].ID != "iss-crit" || raised[0].PRRepo != "acme/api" || raised[0].PRNumber != 412 {
		t.Fatalf("expected sorted critical PR issue first, got %+v", raised)
	}

	// Batch review validates event enum cleanly without invoking gh.
	badEvent := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/issues/github-review", map[string]any{
		"issueIds": []string{"iss-crit"},
		"event":    "APPROVE",
	})
	if badEvent.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid event, got %d (%s)", badEvent.Code, badEvent.Body.String())
	}

	// Verify code vs prose suggestion formatting for PR comments.
	codeBody := defaultIssuePRComment(model.ReviewIssue{
		Severity:   model.SeverityHigh,
		Title:      "Nil deref",
		Detail:     "Missing check.",
		Suggestion: "if tok == nil {\n\treturn err\n}",
	})
	if !strings.Contains(codeBody, "```suggestion\n") {
		t.Fatalf("expected code suggestion block, got: %s", codeBody)
	}
	proseBody := defaultIssuePRComment(model.ReviewIssue{
		Severity:   model.SeverityMedium,
		Title:      "CSV injection",
		Detail:     "Escape cells.",
		Suggestion: "Run text cells through the leading-quote escaper before serializing.",
	})
	if strings.Contains(proseBody, "```suggestion") || !strings.Contains(proseBody, "**Suggested fix:**") {
		t.Fatalf("expected prose fix text without code fence, got: %s", proseBody)
	}

	// Verify batch RecordIssuesGitHubComment updates multiple issues cleanly.
	updatedIssues, err := st.RecordIssuesGitHubComment(agent.ID, []string{"iss-crit", "iss-low"}, 8801, "https://github.com/acme/api/pull/412#pullrequestreview-8801")
	if err != nil {
		t.Fatalf("RecordIssuesGitHubComment: %v", err)
	}
	for _, iss := range updatedIssues {
		if iss.GitHubCommentID != 8801 || iss.GitHubCommentURL != "https://github.com/acme/api/pull/412#pullrequestreview-8801" {
			t.Fatalf("expected updated GitHub comment metadata on %s, got %+v", iss.ID, iss)
		}
	}

	// Verify custom feedback prompt override works without requiring items.
	fbRec := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/feedback", map[string]any{
		"prompt": "Custom fix prompt",
	})
	if fbRec.Code != http.StatusOK {
		t.Fatalf("custom prompt feedback = %d, body = %s", fbRec.Code, fbRec.Body.String())
	}
	var fbBody struct {
		FormattedPrompt string `json:"formattedPrompt"`
	}
	if err := json.Unmarshal(fbRec.Body.Bytes(), &fbBody); err != nil {
		t.Fatalf("unmarshal feedback: %v", err)
	}
	if fbBody.FormattedPrompt != "Custom fix prompt" {
		t.Fatalf("formattedPrompt = %q, want %q", fbBody.FormattedPrompt, "Custom fix prompt")
	}
}

func TestListDirsAndSpawnDefaults(t *testing.T) {
	srv, _ := newTestServer(t, "")
	tmpDir := t.TempDir()

	repoDir := filepath.Join(tmpDir, "my-repo")
	if err := os.MkdirAll(filepath.Join(repoDir, ".git"), 0o755); err != nil {
		t.Fatalf("mkdir .git: %v", err)
	}
	if err := os.WriteFile(filepath.Join(repoDir, ".git", "HEAD"), []byte("ref: refs/heads/master\n"), 0o644); err != nil {
		t.Fatalf("write HEAD: %v", err)
	}
	notesDir := filepath.Join(tmpDir, "notes")
	if err := os.MkdirAll(notesDir, 0o755); err != nil {
		t.Fatalf("mkdir notes: %v", err)
	}

	dirRec := doJSON(t, srv, http.MethodGet, "/api/fs/dirs?path="+url.QueryEscape(tmpDir), nil)
	if dirRec.Code != http.StatusOK {
		t.Fatalf("GET /api/fs/dirs = %d, body = %s", dirRec.Code, dirRec.Body.String())
	}
	var browse struct {
		Current git.DirInfo   `json:"current"`
		Entries []git.DirInfo `json:"entries"`
	}
	if err := json.Unmarshal(dirRec.Body.Bytes(), &browse); err != nil {
		t.Fatalf("unmarshal dirs: %v", err)
	}
	if !browse.Current.Exists || !browse.Current.IsDir {
		t.Fatalf("expected existing browse dir, got %+v", browse.Current)
	}
	if len(browse.Entries) < 2 || browse.Entries[0].Name != "my-repo" || !browse.Entries[0].IsGitRepo || browse.Entries[0].Branch != "master" || !browse.Entries[0].ProtectedBranch {
		t.Fatalf("expected sorted git repo first with master branch & protected flag, got %+v", browse.Entries)
	}

	// Create agent with only cwd & permissionMode (no name/targets supplied).
	spawnRec := doJSON(t, srv, http.MethodPost, "/api/agents", model.CreateAgentInput{
		Cwd:            repoDir,
		PermissionMode: "plan",
	})
	if spawnRec.Code != http.StatusCreated {
		t.Fatalf("spawn with defaults = %d, body = %s", spawnRec.Code, spawnRec.Body.String())
	}
	var spawned model.Agent
	if err := json.Unmarshal(spawnRec.Body.Bytes(), &spawned); err != nil {
		t.Fatalf("unmarshal spawned: %v", err)
	}
	if spawned.Name != "my-repo" || spawned.PermissionMode != "plan" || len(spawned.Targets) != 1 {
		t.Fatalf("unexpected spawned defaults: %+v", spawned)
	}
	if spawned.Targets[0].Kind != model.TargetKindRepo || spawned.Targets[0].Branch != "master" {
		t.Fatalf("unexpected auto-detected target: %+v", spawned.Targets[0])
	}

	// Invalid permissionMode returns 400.
	badRec := doJSON(t, srv, http.MethodPost, "/api/agents", model.CreateAgentInput{
		Name:           "bad",
		PermissionMode: "bogus",
	})
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 for invalid permissionMode, got %d (%s)", badRec.Code, badRec.Body.String())
	}
}

func TestPlanHistoryAndApprovalSync(t *testing.T) {
	srv, _ := newTestServer(t, "")
	rec := doJSON(t, srv, http.MethodPost, "/api/agents", model.CreateAgentInput{Name: "plan-hist"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create agent = %d, body = %s", rec.Code, rec.Body.String())
	}
	var agent model.Agent
	if err := json.Unmarshal(rec.Body.Bytes(), &agent); err != nil {
		t.Fatalf("unmarshal agent: %v", err)
	}

	v1Rec := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/plan", model.AgentPlan{
		Title:   "Refactor auth",
		Summary: "Initial plan",
		Steps: []model.PlanStep{
			{ID: "step-1", Title: "Read middleware", Detail: "Inspect current JWT check"},
			{ID: "step-2", Title: "Add refresh", Detail: "Store refresh token"},
		},
	})
	if v1Rec.Code != http.StatusOK {
		t.Fatalf("post v1 = %d, body = %s", v1Rec.Code, v1Rec.Body.String())
	}

	v2Rec := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/plan", model.AgentPlan{
		Title:   "Refactor auth",
		Summary: "Revised plan",
		Steps: []model.PlanStep{
			{ID: "step-1", Title: "Read middleware", Detail: "Inspect current JWT check"},
			{ID: "step-2", Title: "Add refresh", Detail: "Rotate refresh token"},
			{ID: "step-3", Title: "Add tests", Detail: "Verify expiry handling"},
		},
	})
	if v2Rec.Code != http.StatusOK {
		t.Fatalf("post v2 = %d, body = %s", v2Rec.Code, v2Rec.Body.String())
	}
	var v2Plan model.AgentPlan
	if err := json.Unmarshal(v2Rec.Body.Bytes(), &v2Plan); err != nil {
		t.Fatalf("unmarshal v2: %v", err)
	}
	if v2Plan.Version != 2 {
		t.Fatalf("expected v2Plan version=2, got %d", v2Plan.Version)
	}

	histRec := doJSON(t, srv, http.MethodGet, "/api/agents/"+agent.ID+"/plan/history", nil)
	if histRec.Code != http.StatusOK {
		t.Fatalf("GET plan history = %d, body = %s", histRec.Code, histRec.Body.String())
	}
	var history []model.AgentPlan
	if err := json.Unmarshal(histRec.Body.Bytes(), &history); err != nil {
		t.Fatalf("unmarshal history: %v", err)
	}
	if len(history) != 1 || history[0].Version != 1 || history[0].Summary != "Initial plan" {
		t.Fatalf("unexpected history = %+v", history)
	}

	// Skip step-2 and verify history length stays 1.
	patchRec := doJSON(t, srv, http.MethodPatch, "/api/agents/"+agent.ID+"/plan/steps/step-2", map[string]string{"status": "skipped"})
	if patchRec.Code != http.StatusOK {
		t.Fatalf("PATCH step-2 = %d, body = %s", patchRec.Code, patchRec.Body.String())
	}
	var patched model.AgentPlan
	if err := json.Unmarshal(patchRec.Body.Bytes(), &patched); err != nil {
		t.Fatalf("unmarshal patched: %v", err)
	}
	if patched.Steps[1].Status != "skipped" {
		t.Fatalf("expected step-2 status=skipped, got %q", patched.Steps[1].Status)
	}

	// Editing v2 in-place (version=2) should not add a duplicate history entry.
	patched.Steps[0].Detail = "Edited detail in place"
	editRec := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/plan?syncSteps=1", patched)
	if editRec.Code != http.StatusOK {
		t.Fatalf("in-place edit = %d, body = %s", editRec.Code, editRec.Body.String())
	}
	histRec2 := doJSON(t, srv, http.MethodGet, "/api/agents/"+agent.ID+"/plan/history", nil)
	var history2 []model.AgentPlan
	if err := json.Unmarshal(histRec2.Body.Bytes(), &history2); err != nil {
		t.Fatalf("unmarshal history2: %v", err)
	}
	if len(history2) != 1 {
		t.Fatalf("expected history len=1 after in-place v2 update, got %d", len(history2))
	}
}

func TestCORSAndPrivateNetworkAccess(t *testing.T) {
	srv, _ := newTestServer(t, "")
	ts := httptest.NewServer(srv)
	defer ts.Close()

	// 1. Preflight OPTIONS with Private Network Access header from GitHub Pages origin.
	reqOpt, err := http.NewRequest(http.MethodOptions, ts.URL+"/api/agents", nil)
	if err != nil {
		t.Fatalf("NewRequest OPTIONS: %v", err)
	}
	reqOpt.Header.Set("Origin", "https://h4r0015k.github.io")
	reqOpt.Header.Set("Access-Control-Request-Private-Network", "true")

	resOpt, err := http.DefaultClient.Do(reqOpt)
	if err != nil {
		t.Fatalf("Do OPTIONS: %v", err)
	}
	resOpt.Body.Close()
	if resOpt.StatusCode != http.StatusNoContent {
		t.Fatalf("OPTIONS status = %d, want 204", resOpt.StatusCode)
	}
	if got := resOpt.Header.Get("Access-Control-Allow-Origin"); got != "https://h4r0015k.github.io" {
		t.Fatalf("Access-Control-Allow-Origin = %q, want https://h4r0015k.github.io", got)
	}
	if got := resOpt.Header.Get("Access-Control-Allow-Private-Network"); got != "true" {
		t.Fatalf("Access-Control-Allow-Private-Network = %q, want true", got)
	}
	if got := resOpt.Header.Get("Access-Control-Max-Age"); got != "600" {
		t.Fatalf("Access-Control-Max-Age = %q, want 600", got)
	}

	// 2. GET /api/health from hosted origins (GitHub Pages & custom domain).
	for _, allowed := range []string{"https://h4r0015k.github.io", "https://nikhilsahani.com"} {
		reqGet, err := http.NewRequest(http.MethodGet, ts.URL+"/api/health", nil)
		if err != nil {
			t.Fatalf("NewRequest GET: %v", err)
		}
		reqGet.Header.Set("Origin", allowed)
		resGet, err := http.DefaultClient.Do(reqGet)
		if err != nil {
			t.Fatalf("Do GET: %v", err)
		}
		resGet.Body.Close()
		if resGet.StatusCode != http.StatusOK {
			t.Fatalf("GET /api/health status = %d, want 200", resGet.StatusCode)
		}
		if got := resGet.Header.Get("Access-Control-Allow-Origin"); got != allowed {
			t.Fatalf("GET Access-Control-Allow-Origin = %q, want %q", got, allowed)
		}
	}

	// 3. Untrusted origin or origin containing path must not receive Access-Control-Allow-Origin.
	for _, badOrigin := range []string{"https://evil.example.com", "https://h4r0015k.github.io/evil"} {
		reqEvil, err := http.NewRequest(http.MethodGet, ts.URL+"/api/health", nil)
		if err != nil {
			t.Fatalf("NewRequest evil GET: %v", err)
		}
		reqEvil.Header.Set("Origin", badOrigin)
		resEvil, err := http.DefaultClient.Do(reqEvil)
		if err != nil {
			t.Fatalf("Do evil GET: %v", err)
		}
		resEvil.Body.Close()
		if got := resEvil.Header.Get("Access-Control-Allow-Origin"); got != "" {
			t.Fatalf("expected empty Access-Control-Allow-Origin for %q, got %q", badOrigin, got)
		}
	}

	// 4. Custom HARBOR_ALLOWED_ORIGINS is honored for HTTP CORS and WS OriginPatterns.
	t.Setenv("HARBOR_ALLOWED_ORIGINS", "https://preview.example.dev")
	reqCustom, err := http.NewRequest(http.MethodGet, ts.URL+"/api/health", nil)
	if err != nil {
		t.Fatalf("NewRequest custom GET: %v", err)
	}
	reqCustom.Header.Set("Origin", "https://preview.example.dev")
	resCustom, err := http.DefaultClient.Do(reqCustom)
	if err != nil {
		t.Fatalf("Do custom GET: %v", err)
	}
	resCustom.Body.Close()
	if got := resCustom.Header.Get("Access-Control-Allow-Origin"); got != "https://preview.example.dev" {
		t.Fatalf("custom Access-Control-Allow-Origin = %q, want https://preview.example.dev", got)
	}
	patterns := wsOriginPatterns()
	foundWS := false
	for _, p := range patterns {
		if p == "preview.example.dev" {
			foundWS = true
			break
		}
	}
	if !foundWS {
		t.Fatalf("expected preview.example.dev in wsOriginPatterns(), got %v", patterns)
	}

	// 5. Untrusted origin mutating requests (CSRF) must be rejected with 403.
	reqCSRF, err := http.NewRequest(http.MethodPost, ts.URL+"/api/secrets/lock", nil)
	if err != nil {
		t.Fatalf("NewRequest CSRF POST: %v", err)
	}
	reqCSRF.Header.Set("Origin", "https://evil.example.com")
	resCSRF, err := http.DefaultClient.Do(reqCSRF)
	if err != nil {
		t.Fatalf("Do CSRF POST: %v", err)
	}
	resCSRF.Body.Close()
	if resCSRF.StatusCode != http.StatusForbidden {
		t.Fatalf("expected 403 for untrusted-origin POST, got %d", resCSRF.StatusCode)
	}
}

func TestServerAuthTokenGate(t *testing.T) {
	st, err := store.New("")
	if err != nil {
		t.Fatalf("store.New: %v", err)
	}
	srv := New(st, events.NewBroker(), nil, nil)
	srv.SetAuthToken("secret-token-123")

	// /api/health remains open
	req := httptest.NewRequest(http.MethodGet, "/api/health", nil)
	rec := httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected /api/health 200 without token, got %d", rec.Code)
	}

	// /api/agents requires bearer or query token
	req = httptest.NewRequest(http.MethodGet, "/api/agents", nil)
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("expected /api/agents 401 without token, got %d", rec.Code)
	}

	req = httptest.NewRequest(http.MethodGet, "/api/agents", nil)
	req.Header.Set("Authorization", "Bearer secret-token-123")
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected /api/agents 200 with bearer token, got %d", rec.Code)
	}

	req = httptest.NewRequest(http.MethodGet, "/api/agents?token=secret-token-123", nil)
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("expected /api/agents 200 with query token, got %d", rec.Code)
	}

	// /api/hooks allows loopback without bearer token
	req = httptest.NewRequest(http.MethodPost, "/api/hooks/missing-agent", strings.NewReader(`{}`))
	req.RemoteAddr = "127.0.0.1:54321"
	rec = httptest.NewRecorder()
	srv.ServeHTTP(rec, req)
	if rec.Code == http.StatusUnauthorized {
		t.Fatalf("expected loopback hook request not to return 401")
	}
}

func TestAgentTestsEndpointsAndMCP(t *testing.T) {
	srv, _ := newTestServer(t, "")
	rec := doJSON(t, srv, http.MethodPost, "/api/agents", model.CreateAgentInput{Name: "tests-flow"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create agent = %d, body = %s", rec.Code, rec.Body.String())
	}
	var agent model.Agent
	if err := json.Unmarshal(rec.Body.Bytes(), &agent); err != nil {
		t.Fatalf("unmarshal agent: %v", err)
	}

	// MCP harbor_upsert_tests creates agent + manual post_deploy tests.
	mcpUpsert := map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_upsert_tests",
			"arguments": map[string]any{
				"tests": []map[string]any{
					{
						"title":   "Run unit suite",
						"owner":   "agent",
						"stage":   "local",
						"command": "go test ./...",
					},
					{
						"title":    "Check dev1 login cookie",
						"owner":    "user",
						"stage":    "post_deploy",
						"steps":    []string{"Sign in on dev1", "Log out"},
						"expected": "401 on replay",
					},
				},
			},
		},
	}
	mcpRec := doJSON(t, srv, http.MethodPost, "/mcp/agents/"+agent.ID, mcpUpsert)
	if mcpRec.Code != http.StatusOK {
		t.Fatalf("MCP harbor_upsert_tests = %d, body = %s", mcpRec.Code, mcpRec.Body.String())
	}

	// GET returns persisted tests.
	getRec := doJSON(t, srv, http.MethodGet, "/api/agents/"+agent.ID+"/tests", nil)
	if getRec.Code != http.StatusOK {
		t.Fatalf("GET /tests = %d, body = %s", getRec.Code, getRec.Body.String())
	}
	var tests []model.TestCase
	if err := json.Unmarshal(getRec.Body.Bytes(), &tests); err != nil {
		t.Fatalf("unmarshal tests: %v", err)
	}
	if len(tests) != 2 || tests[0].ID == "" || tests[1].Stage != model.TestStagePostDeploy {
		t.Fatalf("unexpected tests: %+v", tests)
	}

	// MCP harbor_update_test marks agent test passed with evidence.
	mcpUpdate := map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_update_test",
			"arguments": map[string]any{
				"testId":   tests[0].ID,
				"status":   "passed",
				"evidence": "ok harbor/internal/server 0.5s",
			},
		},
	}
	updRec := doJSON(t, srv, http.MethodPost, "/mcp/agents/"+agent.ID, mcpUpdate)
	if updRec.Code != http.StatusOK {
		t.Fatalf("MCP harbor_update_test = %d, body = %s", updRec.Code, updRec.Body.String())
	}

	// REST PATCH marks manual post_deploy test passed.
	patchRec := doJSON(t, srv, http.MethodPatch, "/api/agents/"+agent.ID+"/tests/"+tests[1].ID, map[string]any{
		"status":   "passed",
		"evidence": "Verified on dev1",
	})
	if patchRec.Code != http.StatusOK {
		t.Fatalf("PATCH /tests = %d, body = %s", patchRec.Code, patchRec.Body.String())
	}
	var patched []model.TestCase
	if err := json.Unmarshal(patchRec.Body.Bytes(), &patched); err != nil {
		t.Fatalf("unmarshal patched: %v", err)
	}
	if patched[0].Status != model.TestStatusPassed || patched[1].Status != model.TestStatusPassed {
		t.Fatalf("expected both passed, got %+v", patched)
	}

	// REST POST merges/adds a third test without clobbering passed statuses.
	addRec := doJSON(t, srv, http.MethodPost, "/api/agents/"+agent.ID+"/tests", model.UpsertTestsInput{
		Tests: []model.TestCase{{Title: "Edge case", Owner: model.TestOwnerAgent, Stage: model.TestStageLocal}},
	})
	if addRec.Code != http.StatusOK {
		t.Fatalf("POST /tests = %d, body = %s", addRec.Code, addRec.Body.String())
	}
	var afterAdd []model.TestCase
	if err := json.Unmarshal(addRec.Body.Bytes(), &afterAdd); err != nil {
		t.Fatalf("unmarshal afterAdd: %v", err)
	}
	if len(afterAdd) != 3 {
		t.Fatalf("expected 3 tests after merge, got %d", len(afterAdd))
	}

	// REST DELETE removes the third test.
	delRec := doJSON(t, srv, http.MethodDelete, "/api/agents/"+agent.ID+"/tests/"+afterAdd[2].ID, nil)
	if delRec.Code != http.StatusOK {
		t.Fatalf("DELETE /tests = %d, body = %s", delRec.Code, delRec.Body.String())
	}
	var afterDel []model.TestCase
	if err := json.Unmarshal(delRec.Body.Bytes(), &afterDel); err != nil {
		t.Fatalf("unmarshal afterDel: %v", err)
	}
	if len(afterDel) != 2 {
		t.Fatalf("expected 2 tests after delete, got %d", len(afterDel))
	}
}

func TestUserDismissedIssuesStayDismissedAcrossReopenAndUpsert(t *testing.T) {
	srv, _ := newTestServer(t, "")
	rec := doJSON(t, srv, http.MethodPost, "/api/agents", model.CreateAgentInput{Name: "dismiss-guard"})
	if rec.Code != http.StatusCreated {
		t.Fatalf("create agent = %d, body = %s", rec.Code, rec.Body.String())
	}
	var agent model.Agent
	if err := json.Unmarshal(rec.Body.Bytes(), &agent); err != nil {
		t.Fatalf("unmarshal agent: %v", err)
	}

	// 1. Raise 2 issues via MCP harbor_raise_issues.
	mcpRaise := func(issues []map[string]any) {
		r := doJSON(t, srv, http.MethodPost, "/mcp/agents/"+agent.ID, map[string]any{
			"jsonrpc": "2.0",
			"id":      1,
			"method":  "tools/call",
			"params": map[string]any{
				"name":      "harbor_raise_issues",
				"arguments": map[string]any{"issues": issues},
			},
		})
		if r.Code != http.StatusOK {
			t.Fatalf("MCP harbor_raise_issues = %d, body = %s", r.Code, r.Body.String())
		}
	}
	mcpRaise([]map[string]any{
		{
			"filePath":   "services/paymentProviderClientService.js",
			"lineNumber": 679,
			"severity":   "high",
			"title":      "Anyone who knows a customer's email can kill their reset link",
			"detail":     "Junk tokens count toward mismatch limit.",
		},
		{
			"filePath":   "middleware/rateLimiter.js",
			"lineNumber": 228,
			"severity":   "medium",
			"title":      "Count-only flag turns off IP limiter",
			"detail":     "Shared flag turns off prod limit.",
		},
	})

	getRec := doJSON(t, srv, http.MethodGet, "/api/agents/"+agent.ID+"/issues", nil)
	var issues []model.ReviewIssue
	if err := json.Unmarshal(getRec.Body.Bytes(), &issues); err != nil {
		t.Fatalf("unmarshal issues: %v", err)
	}
	if len(issues) != 2 {
		t.Fatalf("expected 2 issues, got %d", len(issues))
	}
	dismissedID := issues[0].ID

	// 2. User dismisses issue #1 via REST PATCH.
	dismissRec := doJSON(t, srv, http.MethodPatch, "/api/agents/"+agent.ID+"/issues/"+dismissedID, map[string]any{
		"status": "dismissed",
	})
	if dismissRec.Code != http.StatusOK {
		t.Fatalf("PATCH dismiss = %d, body = %s", dismissRec.Code, dismissRec.Body.String())
	}
	var dismissedIssue model.ReviewIssue
	if err := json.Unmarshal(dismissRec.Body.Bytes(), &dismissedIssue); err != nil {
		t.Fatalf("unmarshal dismissed: %v", err)
	}
	if dismissedIssue.Status != model.IssueStatusDismissed || dismissedIssue.Resolution != "dismissed by user" {
		t.Fatalf("expected dismissed by user resolution, got %+v", dismissedIssue)
	}

	// 3. Claude tries to reopen issue #1 via MCP harbor_update_issue -> blocked and kept dismissed.
	reopenAttempt := doJSON(t, srv, http.MethodPost, "/mcp/agents/"+agent.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      2,
		"method":  "tools/call",
		"params": map[string]any{
			"name": "harbor_update_issue",
			"arguments": map[string]any{
				"issueId": dismissedID,
				"status":  "open",
			},
		},
	})
	if reopenAttempt.Code != http.StatusOK {
		t.Fatalf("MCP harbor_update_issue = %d, body = %s", reopenAttempt.Code, reopenAttempt.Body.String())
	}
	if !strings.Contains(reopenAttempt.Body.String(), "dismissed by user") {
		t.Fatalf("expected MCP response to mention dismissed by user, got %s", reopenAttempt.Body.String())
	}

	// 4. Re-raising issue #1 with a shifted line number (+6 lines) keeps it dismissed.
	mcpRaise([]map[string]any{
		{
			"filePath":   "services/paymentProviderClientService.js",
			"lineNumber": 685,
			"severity":   "high",
			"title":      "Anyone who knows a customer's email can kill their reset link",
			"detail":     "Updated detail.",
		},
	})

	getRec = doJSON(t, srv, http.MethodGet, "/api/agents/"+agent.ID+"/issues", nil)
	if err := json.Unmarshal(getRec.Body.Bytes(), &issues); err != nil {
		t.Fatalf("unmarshal issues after shifted re-raise: %v", err)
	}
	if len(issues) != 2 || issues[0].ID != dismissedID || issues[0].Status != model.IssueStatusDismissed {
		t.Fatalf("expected shifted re-raise to stay dismissed with stable ID %q and open issue preserved, got %+v", dismissedID, issues)
	}

	// 5. Raising a brand-new issue #3 preserves both prior issues (#1 dismissed and #2 open).
	mcpRaise([]map[string]any{
		{
			"filePath":   "routes/route.js",
			"lineNumber": 12,
			"severity":   "low",
			"title":      "New minor finding",
			"detail":     "Separate issue.",
		},
	})
	getRec = doJSON(t, srv, http.MethodGet, "/api/agents/"+agent.ID+"/issues", nil)
	if err := json.Unmarshal(getRec.Body.Bytes(), &issues); err != nil {
		t.Fatalf("unmarshal issues after new issue: %v", err)
	}
	if len(issues) != 3 {
		t.Fatalf("expected dismissed and open prior issues preserved alongside new issue (len 3), got %+v", issues)
	}
	foundDismissed := false
	for _, iss := range issues {
		if iss.ID == dismissedID && iss.Status == model.IssueStatusDismissed {
			foundDismissed = true
		}
	}
	if !foundDismissed {
		t.Fatalf("dismissed issue %q missing or reopened: %+v", dismissedID, issues)
	}

	// 6. Explicit REST UI Reopen still works.
	uiReopen := doJSON(t, srv, http.MethodPatch, "/api/agents/"+agent.ID+"/issues/"+dismissedID, map[string]any{
		"status": "open",
	})
	if uiReopen.Code != http.StatusOK {
		t.Fatalf("REST reopen = %d, body = %s", uiReopen.Code, uiReopen.Body.String())
	}
	var reopened model.ReviewIssue
	if err := json.Unmarshal(uiReopen.Body.Bytes(), &reopened); err != nil {
		t.Fatalf("unmarshal reopened: %v", err)
	}
	if reopened.Status != model.IssueStatusOpen || reopened.Resolution != "" {
		t.Fatalf("expected reopened open issue with empty resolution, got %+v", reopened)
	}
}

func TestSecretsEndpointsAndMCP(t *testing.T) {
	t.Setenv("HARBOR_DISABLE_KEYRING", "1")
	dataPath := filepath.Join(t.TempDir(), "state.json")
	srv, st := newTestServer(t, dataPath)

	ag, err := st.CreateAgent(model.CreateAgentInput{
		Name: "qa-agent",
		Targets: []model.CreateTargetInput{
			{Name: "repo", Path: t.TempDir(), Kind: model.TargetKindFolder},
		},
	})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	// 1. POST /api/secrets creates encrypted entry with URL & Username.
	createRec := doJSON(t, srv, http.MethodPost, "/api/secrets", map[string]any{
		"key":         "dev3_admin_token",
		"value":       "tok-987654",
		"env":         "dev3",
		"url":         "https://admin.dev3.example",
		"username":    "admin@dev3.example",
		"description": "Dev3 admin bearer token",
		"allowMcp":    true,
	})
	if createRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/secrets = %d, body = %s", createRec.Code, createRec.Body.String())
	}
	if cc := createRec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", cc)
	}
	var created model.SecretEntry
	if err := json.Unmarshal(createRec.Body.Bytes(), &created); err != nil {
		t.Fatalf("unmarshal created secret: %v", err)
	}
	if created.Key != "DEV3_ADMIN_TOKEN" || created.URL != "https://admin.dev3.example" || created.Username != "admin@dev3.example" || !created.AllowMCP {
		t.Fatalf("unexpected created secret: %+v", created)
	}

	// Duplicate key returns 409 Conflict.
	dupRec := doJSON(t, srv, http.MethodPost, "/api/secrets", map[string]any{
		"key":   "DEV3_ADMIN_TOKEN",
		"value": "other",
	})
	if dupRec.Code != http.StatusConflict {
		t.Fatalf("duplicate POST /api/secrets = %d, want 409", dupRec.Code)
	}

	// 2. GET /api/secrets lists metadata without plaintext value.
	listRec := doJSON(t, srv, http.MethodGet, "/api/secrets", nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("GET /api/secrets = %d, body = %s", listRec.Code, listRec.Body.String())
	}
	if strings.Contains(listRec.Body.String(), "tok-987654") {
		t.Fatalf("GET /api/secrets leaked secret value: %s", listRec.Body.String())
	}
	var listBody struct {
		Secrets    []model.SecretEntry `json:"secrets"`
		KeyBackend string              `json:"keyBackend"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listBody); err != nil {
		t.Fatalf("unmarshal list: %v", err)
	}
	if listBody.KeyBackend != "keyfile" || len(listBody.Secrets) != 1 {
		t.Fatalf("unexpected list response: %+v", listBody)
	}

	// 3. GET /api/secrets/{id}/reveal returns value with Cache-Control: no-store.
	revealRec := doJSON(t, srv, http.MethodGet, "/api/secrets/"+created.ID+"/reveal", nil)
	if revealRec.Code != http.StatusOK || revealRec.Header().Get("Cache-Control") != "no-store" {
		t.Fatalf("reveal status=%d cc=%q body=%s", revealRec.Code, revealRec.Header().Get("Cache-Control"), revealRec.Body.String())
	}
	var revealBody struct {
		Value string `json:"value"`
	}
	if err := json.Unmarshal(revealRec.Body.Bytes(), &revealBody); err != nil || revealBody.Value != "tok-987654" {
		t.Fatalf("reveal value = %q err=%v", revealBody.Value, err)
	}

	// 4. MCP harbor_get_secret succeeds and records LastUsedBy.
	mcpRec := doJSON(t, srv, http.MethodPost, "/mcp/agents/"+ag.ID, map[string]any{
		"jsonrpc": "2.0",
		"id":      1,
		"method":  "tools/call",
		"params": map[string]any{
			"name":      "harbor_get_secret",
			"arguments": map[string]any{"key": "DEV3_ADMIN_TOKEN"},
		},
	})
	if mcpRec.Code != http.StatusOK || !strings.Contains(mcpRec.Body.String(), "tok-987654") {
		t.Fatalf("MCP harbor_get_secret = %d body=%s", mcpRec.Code, mcpRec.Body.String())
	}

	// 5. PATCH toggles allowMcp off and preserves value.
	patchRec := doJSON(t, srv, http.MethodPatch, "/api/secrets/"+created.ID, map[string]any{
		"allowMcp": false,
		"url":      "https://admin2.dev3.example",
		"username": "admin2@dev3.example",
	})
	if patchRec.Code != http.StatusOK {
		t.Fatalf("PATCH /api/secrets = %d body=%s", patchRec.Code, patchRec.Body.String())
	}
	var patched model.SecretEntry
	if err := json.Unmarshal(patchRec.Body.Bytes(), &patched); err != nil {
		t.Fatalf("unmarshal patched: %v", err)
	}
	if patched.AllowMCP || patched.URL != "https://admin2.dev3.example" || patched.Username != "admin2@dev3.example" || patched.LastUsedBy != "qa-agent" {
		t.Fatalf("unexpected patched secret: %+v", patched)
	}

	// 6. DELETE removes entry.
	delRec := doJSON(t, srv, http.MethodDelete, "/api/secrets/"+created.ID, nil)
	if delRec.Code != http.StatusNoContent {
		t.Fatalf("DELETE /api/secrets = %d", delRec.Code)
	}
}

func TestHandleSendPrompt(t *testing.T) {
	srv, st := newTestServer(t, "")
	ag, err := st.CreateAgent(model.CreateAgentInput{
		Name: "composer-agent",
		Cwd:  t.TempDir(),
	})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	missing := doJSON(t, srv, http.MethodPost, "/api/agents/does-not-exist/prompt", map[string]any{
		"prompt": "hello",
	})
	if missing.Code != http.StatusNotFound {
		t.Fatalf("unknown agent status = %d, want 404", missing.Code)
	}

	empty := doJSON(t, srv, http.MethodPost, "/api/agents/"+ag.ID+"/prompt", map[string]any{
		"prompt": "  \n\t ",
	})
	if empty.Code != http.StatusBadRequest {
		t.Fatalf("empty prompt status = %d, want 400", empty.Code)
	}

	valid := doJSON(t, srv, http.MethodPost, "/api/agents/"+ag.ID+"/prompt", map[string]any{
		"prompt": "line one\n  indented line two",
	})
	if valid.Code != http.StatusOK {
		t.Fatalf("valid multiline prompt status = %d, want 200 (body=%s)", valid.Code, valid.Body.String())
	}
	var body struct {
		Injected bool `json:"injected"`
	}
	if err := json.Unmarshal(valid.Body.Bytes(), &body); err != nil {
		t.Fatalf("unmarshal prompt response: %v", err)
	}
}

func TestDeleteTargetRemovesTouchedRepo(t *testing.T) {
	srv, st := newTestServer(t, "")
	cwdDir := t.TempDir()
	extraRepo := t.TempDir()

	ag, err := st.CreateAgent(model.CreateAgentInput{
		Name: "detach-agent",
		Cwd:  cwdDir,
		Targets: []model.CreateTargetInput{
			{Name: "main", Path: cwdDir, Kind: model.TargetKindFolder},
			{Name: "extra-repo", Path: extraRepo, Kind: model.TargetKindRepo},
		},
	})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}
	if _, _, _, err := st.RecordSessionTouch(ag.ID, extraRepo, "README.md", false); err != nil {
		t.Fatalf("RecordSessionTouch: %v", err)
	}
	extraTargetID := ag.Targets[1].ID

	delRec := doJSON(t, srv, http.MethodDelete, "/api/agents/"+ag.ID+"/targets/"+extraTargetID, nil)
	if delRec.Code != http.StatusNoContent {
		t.Fatalf("DELETE target status = %d, want 204 (body=%s)", delRec.Code, delRec.Body.String())
	}

	updated, ok := st.GetAgent(ag.ID)
	if !ok {
		t.Fatalf("GetAgent failed after target delete")
	}
	if len(updated.Targets) != 1 || updated.Targets[0].ID == extraTargetID {
		t.Fatalf("expected extra target removed, got %+v", updated.Targets)
	}
	if _, stillTouched := updated.TouchedRepos[filepath.Clean(extraRepo)]; stillTouched {
		t.Fatalf("expected detached repo removed from TouchedRepos, got %+v", updated.TouchedRepos)
	}
}

func TestLegacySessionAutoRenameCompatibility(t *testing.T) {
	dataPath := filepath.Join(t.TempDir(), "state.json")
	repoDir := filepath.Join(t.TempDir(), "dev-repo")
	if err := os.MkdirAll(repoDir, 0o755); err != nil {
		t.Fatalf("mkdir repoDir: %v", err)
	}

	// Seed legacy state.json with no nameSource field: one default folder name, one custom name.
	legacyState := map[string]any{
		"agents": []map[string]any{
			{
				"id":        "agent-legacy-default",
				"name":      "dev-repo",
				"cwd":       repoDir,
				"targets":   []any{},
				"status":    "idle",
				"updatedAt": "just now",
			},
			{
				"id":        "agent-legacy-custom",
				"name":      "rate limits",
				"cwd":       repoDir,
				"targets":   []any{},
				"status":    "idle",
				"updatedAt": "just now",
			},
		},
	}
	raw, err := json.Marshal(legacyState)
	if err != nil {
		t.Fatalf("marshal legacy state: %v", err)
	}
	if err := os.WriteFile(dataPath, raw, 0o600); err != nil {
		t.Fatalf("write legacy state: %v", err)
	}

	_, st := newTestServer(t, dataPath)

	updatedDefault, renamed, err := st.AutoRenameAgent("agent-legacy-default", "JUNO-3466")
	if err != nil || !renamed || updatedDefault.Name != "JUNO-3466" || updatedDefault.NameSource != model.AgentNameSourceAuto {
		t.Fatalf("legacy default agent auto-rename failed: renamed=%v err=%v agent=%+v", renamed, err, updatedDefault)
	}

	keptCustom, renamedCustom, err := st.AutoRenameAgent("agent-legacy-custom", "JUNO-9999")
	if err != nil || renamedCustom || keptCustom.Name != "rate limits" {
		t.Fatalf("legacy custom agent should stay protected: renamed=%v err=%v agent=%+v", renamedCustom, err, keptCustom)
	}
}

func TestSecretsPassphraseLockAndUnlockEndpoints(t *testing.T) {
	t.Setenv("HARBOR_DISABLE_KEYRING", "1")
	dataPath := filepath.Join(t.TempDir(), "state.json")
	srv, _ := newTestServer(t, dataPath)

	createRec := doJSON(t, srv, http.MethodPost, "/api/secrets", map[string]any{
		"key":   "DEV3_DB_PASS",
		"value": "ultra-secret-pass",
		"env":   "dev3",
	})
	if createRec.Code != http.StatusCreated {
		t.Fatalf("POST /api/secrets = %d body=%s", createRec.Code, createRec.Body.String())
	}
	var created model.SecretEntry
	if err := json.Unmarshal(createRec.Body.Bytes(), &created); err != nil {
		t.Fatalf("decode secret: %v", err)
	}

	setPassRec := doJSON(t, srv, http.MethodPost, "/api/secrets/passphrase", map[string]any{
		"newPassphrase": "harbor-master-passphrase",
	})
	if setPassRec.Code != http.StatusOK {
		t.Fatalf("POST /api/secrets/passphrase = %d body=%s", setPassRec.Code, setPassRec.Body.String())
	}
	if cc := setPassRec.Header().Get("Cache-Control"); cc != "no-store" {
		t.Fatalf("Cache-Control = %q, want no-store", cc)
	}

	lockRec := doJSON(t, srv, http.MethodPost, "/api/secrets/lock", map[string]any{})
	if lockRec.Code != http.StatusOK {
		t.Fatalf("POST /api/secrets/lock = %d body=%s", lockRec.Code, lockRec.Body.String())
	}

	listRec := doJSON(t, srv, http.MethodGet, "/api/secrets", nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("GET /api/secrets = %d", listRec.Code)
	}
	var listBody struct {
		Secrets             []model.SecretEntry `json:"secrets"`
		KeyBackend          string              `json:"keyBackend"`
		Locked              bool                `json:"locked"`
		PassphraseProtected bool                `json:"passphraseProtected"`
	}
	if err := json.Unmarshal(listRec.Body.Bytes(), &listBody); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if !listBody.Locked || !listBody.PassphraseProtected || listBody.KeyBackend != "passphrase" || len(listBody.Secrets) != 0 {
		t.Fatalf("unexpected locked list payload: %+v", listBody)
	}

	revealLocked := doJSON(t, srv, http.MethodGet, "/api/secrets/"+created.ID+"/reveal", nil)
	if revealLocked.Code != http.StatusLocked {
		t.Fatalf("reveal while locked = %d, want 423", revealLocked.Code)
	}

	unlockWrong := doJSON(t, srv, http.MethodPost, "/api/secrets/unlock", map[string]any{
		"passphrase": "wrong-passphrase",
	})
	if unlockWrong.Code != http.StatusUnauthorized {
		t.Fatalf("unlock wrong = %d, want 401", unlockWrong.Code)
	}

	unlockOK := doJSON(t, srv, http.MethodPost, "/api/secrets/unlock", map[string]any{
		"passphrase": "harbor-master-passphrase",
	})
	if unlockOK.Code != http.StatusOK {
		t.Fatalf("unlock ok = %d body=%s", unlockOK.Code, unlockOK.Body.String())
	}

	revealOK := doJSON(t, srv, http.MethodGet, "/api/secrets/"+created.ID+"/reveal", nil)
	if revealOK.Code != http.StatusOK || !strings.Contains(revealOK.Body.String(), "ultra-secret-pass") {
		t.Fatalf("reveal after unlock = %d body=%s", revealOK.Code, revealOK.Body.String())
	}
}

func TestUserPromptSubmitAutoTitleHint(t *testing.T) {
	srv, st := newTestServer(t, "")
	cwd := filepath.Join(t.TempDir(), "dev")
	if err := os.MkdirAll(cwd, 0o755); err != nil {
		t.Fatalf("mkdir cwd: %v", err)
	}
	ag, err := st.CreateAgent(model.CreateAgentInput{Cwd: cwd})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	for _, trivial := range []string{"yes", "/clear", "fetch it"} {
		rec := doJSON(t, srv, http.MethodPost, "/api/hooks/"+ag.ID+"?claude=1", map[string]string{
			"hook_event_name": "UserPromptSubmit",
			"prompt":          trivial,
		})
		if strings.Contains(rec.Body.String(), "hookSpecificOutput") {
			t.Fatalf("expected silent {} for trivial prompt %q, got: %s", trivial, rec.Body.String())
		}
	}

	subRec := doJSON(t, srv, http.MethodPost, "/api/hooks/"+ag.ID+"?claude=1", map[string]string{
		"hook_event_name": "UserPromptSubmit",
		"prompt":          "investigate why login rate limit fails on dev3",
	})
	if !strings.Contains(subRec.Body.String(), "mcp__harbor__harbor_rename_session") {
		t.Fatalf("expected auto-title hint, got: %s", subRec.Body.String())
	}

	if _, renamed, err := st.AutoRenameAgent(ag.ID, "login rate limit"); err != nil || !renamed {
		t.Fatalf("AutoRenameAgent: renamed=%v err=%v", renamed, err)
	}

	afterRec := doJSON(t, srv, http.MethodPost, "/api/hooks/"+ag.ID+"?claude=1", map[string]string{
		"hook_event_name": "UserPromptSubmit",
		"prompt":          "now inspect the middleware configuration too",
	})
	if strings.Contains(afterRec.Body.String(), "harbor_rename_session") {
		t.Fatalf("expected no auto-title hint once renamed, got: %s", afterRec.Body.String())
	}
}

func TestSecretApprovalEndpoints(t *testing.T) {
	srv, _ := newTestServer(t, "")

	listRec := doJSON(t, srv, http.MethodGet, "/api/secrets/approvals", nil)
	if listRec.Code != http.StatusOK || !strings.Contains(listRec.Body.String(), `"approvals"`) {
		t.Fatalf("GET /api/secrets/approvals = %d body=%s", listRec.Code, listRec.Body.String())
	}

	badRec := doJSON(t, srv, http.MethodPost, "/api/secrets/approvals/apr-missing", map[string]string{
		"decision": "invalid",
	})
	if badRec.Code != http.StatusBadRequest {
		t.Fatalf("invalid decision status = %d, want 400", badRec.Code)
	}

	missRec := doJSON(t, srv, http.MethodPost, "/api/secrets/approvals/apr-missing", map[string]string{
		"decision": "deny",
	})
	if missRec.Code != http.StatusNotFound {
		t.Fatalf("missing approval status = %d, want 404", missRec.Code)
	}

	auditRec := doJSON(t, srv, http.MethodGet, "/api/secrets/audit", nil)
	if auditRec.Code != http.StatusOK || !strings.Contains(auditRec.Body.String(), `"entries"`) {
		t.Fatalf("GET /api/secrets/audit = %d body=%s", auditRec.Code, auditRec.Body.String())
	}
}

func TestIsReadOnlyBashCommand(t *testing.T) {
	cases := []struct {
		cmd  string
		want bool
	}{
		{cmd: `cat foo.js | sed -n '40,200p'; grep -rn "User-Agent\|interface" src 2>/dev/null | cut -c1-200 | head -30`, want: true},
		{cmd: `git status && git diff --stat`, want: true},
		{cmd: `git branch -a`, want: true},
		{cmd: `git branch -D feature`, want: false},
		{cmd: `sed -i 's/foo/bar/' app.js`, want: false},
		{cmd: `find . -name '*.js' | head -10`, want: true},
		{cmd: `find . -name '*.tmp' -delete`, want: false},
		{cmd: `find . -exec rm {} +`, want: false},
		{cmd: `cat foo.txt > bar.txt`, want: false},
		{cmd: `ls -la | tee out.txt`, want: false},
		{cmd: `echo $(rm -rf tmp)`, want: false},
		{cmd: `mongosh --eval "db.stats()"`, want: false},
		{cmd: `; |`, want: false},
		{cmd: ``, want: false},
	}

	for _, tc := range cases {
		if got := isReadOnlyBashCommand(tc.cmd); got != tc.want {
			t.Errorf("isReadOnlyBashCommand(%q) = %v, want %v", tc.cmd, got, tc.want)
		}
	}
}

func TestBashSnapshotDoesNotStealOtherSessionRepo(t *testing.T) {
	srv, st := newTestServer(t, "")
	ts := httptest.NewServer(srv)
	defer ts.Close()

	container := t.TempDir()
	mainRepo := filepath.Join(container, "admin-ui")
	if err := os.MkdirAll(mainRepo, 0o755); err != nil {
		t.Fatalf("mkdir mainRepo: %v", err)
	}
	runGitForTest(t, mainRepo, "init")
	runGitForTest(t, mainRepo, "config", "user.email", "test@example.com")
	runGitForTest(t, mainRepo, "config", "user.name", "Test")
	if err := os.WriteFile(filepath.Join(mainRepo, "HeldSendReview.test.js"), []byte("test('ok', () => {});\n"), 0o644); err != nil {
		t.Fatalf("write initial file: %v", err)
	}
	runGitForTest(t, mainRepo, "add", ".")
	runGitForTest(t, mainRepo, "commit", "-m", "init")

	wtDir := filepath.Join(container, "admin-ui-wt-JUNO-3505")
	runGitForTest(t, mainRepo, "worktree", "add", "-b", "JUNO-3505", wtDir)

	reader, err := st.CreateAgent(model.CreateAgentInput{
		Name: "Mobile app usage",
		Cwd:  container,
	})
	if err != nil {
		t.Fatalf("create reader: %v", err)
	}
	worker, err := st.CreateAgent(model.CreateAgentInput{
		Name: "JUNO-3505",
		Cwd:  wtDir,
	})
	if err != nil {
		t.Fatalf("create worker: %v", err)
	}
	if len(worker.Targets) == 0 || worker.Targets[0].Kind != model.TargetKindWorktree {
		t.Fatalf("expected worker worktree target, got %+v", worker.Targets)
	}

	preBody, _ := json.Marshal(map[string]any{
		"hook_event_name": "PreToolUse",
		"tool_name":       "Bash",
		"tool_use_id":     "tu-race-1",
		"cwd":             container,
		"tool_input": map[string]any{
			"command": `mongosh --eval "db.stats()"`,
		},
	})
	r1, err := http.Post(ts.URL+"/api/hooks/"+reader.ID, "application/json", bytes.NewReader(preBody))
	if err != nil {
		t.Fatalf("POST PreToolUse: %v", err)
	}
	r1.Body.Close()

	// Concurrent edit in worker's worktree while reader runs Bash.
	if err := os.WriteFile(filepath.Join(wtDir, "HeldSendReview.test.js"), []byte("test('updated', () => {});\n"), 0o644); err != nil {
		t.Fatalf("edit file in wtDir: %v", err)
	}

	postBody, _ := json.Marshal(map[string]any{
		"hook_event_name": "PostToolUse",
		"tool_name":       "Bash",
		"tool_use_id":     "tu-race-1",
		"cwd":             container,
		"tool_input": map[string]any{
			"command": `mongosh --eval "db.stats()"`,
		},
	})
	r2, err := http.Post(ts.URL+"/api/hooks/"+reader.ID, "application/json", bytes.NewReader(postBody))
	if err != nil {
		t.Fatalf("POST PostToolUse: %v", err)
	}
	r2.Body.Close()

	gotReader, ok := st.GetAgent(reader.ID)
	if !ok {
		t.Fatalf("reader disappeared")
	}
	for _, tgt := range gotReader.Targets {
		if filepath.Clean(tgt.Path) == filepath.Clean(wtDir) {
			t.Fatalf("reader stole worker's worktree %q into targets: %+v", wtDir, gotReader.Targets)
		}
	}
	if _, stolen := gotReader.TouchedRepos[filepath.Clean(wtDir)]; stolen {
		t.Fatalf("reader recorded worker's worktree in TouchedRepos: %+v", gotReader.TouchedRepos)
	}

	diffResp, err := http.Get(ts.URL + "/api/agents/" + reader.ID + "/diff?mode=working")
	if err != nil {
		t.Fatalf("GET reader diff: %v", err)
	}
	defer diffResp.Body.Close()
	var files []model.DiffFile
	if err := json.NewDecoder(diffResp.Body).Decode(&files); err != nil {
		t.Fatalf("decode reader diff: %v", err)
	}
	if len(files) != 0 {
		t.Fatalf("expected 0 diff files for reader, got %+v", files)
	}
}

func TestWriteJSONNilSliceEncodesEmptyArray(t *testing.T) {
	rec := httptest.NewRecorder()
	writeJSON(rec, http.StatusOK, ([]string)(nil))
	if got := strings.TrimSpace(rec.Body.String()); got != "[]" {
		t.Fatalf("writeJSON(nil slice) = %q, want []", got)
	}

	ptrRec := httptest.NewRecorder()
	writeJSON(ptrRec, http.StatusOK, (*model.AgentPlan)(nil))
	if got := strings.TrimSpace(ptrRec.Body.String()); got != "null" {
		t.Fatalf("writeJSON(nil pointer) = %q, want null", got)
	}
}

func TestVersionEndpointAllowedWithoutAuthToken(t *testing.T) {
	s, _ := newTestServer(t, "")
	s.SetAuthToken("secret-token")

	req := httptest.NewRequest(http.MethodGet, "/api/version", nil)
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("GET /api/version status = %d, want 200 (body=%s)", rec.Code, rec.Body.String())
	}
	var payload struct {
		Version string `json:"version"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
		t.Fatalf("decode /api/version: %v", err)
	}
	if strings.TrimSpace(payload.Version) == "" {
		t.Fatalf("expected non-empty version field, got %s", rec.Body.String())
	}
}

func TestTouchAgentEndpointAndOrdering(t *testing.T) {
	srv, _ := newTestServer(t, filepath.Join(t.TempDir(), "state.json"))

	recA := doJSON(t, srv, http.MethodPost, "/api/agents", model.CreateAgentInput{
		Name: "session-a",
		Cwd:  "/tmp",
	})
	if recA.Code != http.StatusCreated {
		t.Fatalf("create A status=%d body=%s", recA.Code, recA.Body.String())
	}
	var agA model.Agent
	if err := json.Unmarshal(recA.Body.Bytes(), &agA); err != nil {
		t.Fatalf("decode A: %v", err)
	}

	recB := doJSON(t, srv, http.MethodPost, "/api/agents", model.CreateAgentInput{
		Name: "session-b",
		Cwd:  "/tmp",
	})
	if recB.Code != http.StatusCreated {
		t.Fatalf("create B status=%d body=%s", recB.Code, recB.Body.String())
	}
	var agB model.Agent
	if err := json.Unmarshal(recB.Body.Bytes(), &agB); err != nil {
		t.Fatalf("decode B: %v", err)
	}

	// Touch A via HTTP endpoint -> promotes A before B.
	touchRec := doJSON(t, srv, http.MethodPost, "/api/agents/"+agA.ID+"/touch", nil)
	if touchRec.Code != http.StatusOK {
		t.Fatalf("touch A status=%d body=%s", touchRec.Code, touchRec.Body.String())
	}
	var touchedA model.Agent
	if err := json.Unmarshal(touchRec.Body.Bytes(), &touchedA); err != nil {
		t.Fatalf("decode touched A: %v", err)
	}
	if touchedA.LastUsedAt == "" || touchedA.LastUsedAt == agA.LastUsedAt {
		t.Fatalf("expected updated LastUsedAt on touched A, got %q (prev %q)", touchedA.LastUsedAt, agA.LastUsedAt)
	}

	listRec := doJSON(t, srv, http.MethodGet, "/api/agents", nil)
	if listRec.Code != http.StatusOK {
		t.Fatalf("list status=%d", listRec.Code)
	}
	var agents []model.Agent
	if err := json.Unmarshal(listRec.Body.Bytes(), &agents); err != nil {
		t.Fatalf("decode list: %v", err)
	}
	if len(agents) != 2 || agents[0].ID != agA.ID || agents[1].ID != agB.ID {
		t.Fatalf("expected [A, B] after touch A, got [%s, %s]", agents[0].ID, agents[1].ID)
	}

	if missing := doJSON(t, srv, http.MethodPost, "/api/agents/does-not-exist/touch", nil); missing.Code != http.StatusNotFound {
		t.Fatalf("touch missing agent status=%d, want 404", missing.Code)
	}

	// UserPromptSubmit hook on B promotes B above A.
	promptHook := doJSON(t, srv, http.MethodPost, "/api/hooks/"+agB.ID, map[string]any{
		"event":  "UserPromptSubmit",
		"prompt": "Check recent ordering",
	})
	if promptHook.Code != http.StatusOK {
		t.Fatalf("UserPromptSubmit status=%d body=%s", promptHook.Code, promptHook.Body.String())
	}
	listRec2 := doJSON(t, srv, http.MethodGet, "/api/agents", nil)
	if err := json.Unmarshal(listRec2.Body.Bytes(), &agents); err != nil {
		t.Fatalf("decode list2: %v", err)
	}
	if agents[0].ID != agB.ID || agents[1].ID != agA.ID {
		t.Fatalf("expected [B, A] after UserPromptSubmit on B, got [%s, %s]", agents[0].ID, agents[1].ID)
	}

	// Background PostToolUse hook on A must NOT promote A above B.
	toolHook := doJSON(t, srv, http.MethodPost, "/api/hooks/"+agA.ID, map[string]any{
		"event":     "PostToolUse",
		"tool_name": "Read",
	})
	if toolHook.Code != http.StatusOK {
		t.Fatalf("PostToolUse status=%d body=%s", toolHook.Code, toolHook.Body.String())
	}
	listRec3 := doJSON(t, srv, http.MethodGet, "/api/agents", nil)
	if err := json.Unmarshal(listRec3.Body.Bytes(), &agents); err != nil {
		t.Fatalf("decode list3: %v", err)
	}
	if agents[0].ID != agB.ID || agents[1].ID != agA.ID {
		t.Fatalf("expected [B, A] unchanged after PostToolUse on A, got [%s, %s]", agents[0].ID, agents[1].ID)
	}
}
