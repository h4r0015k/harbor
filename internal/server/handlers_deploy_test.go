package server

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"testing"

	"harbor/internal/github"
	"harbor/internal/model"
)

type fakeDeployClient struct {
	repos            []github.RepoDeploymentsRequest
	fetchCalls       int
	prFetchCalls     int
	prs              []model.PullRequest
	dispatchedRef    string
	dispatchedPath   string
	dispatchedMode   string
	dispatchedInputs map[string]string
	reviewedRunID    int64
	reviewedEnvID    int64
	reviewedState    string
	rerunID          int64
	cancelledID      int64
	failedLogs       string
}

func (f *fakeDeployClient) ResolveRepos(_ context.Context, _ model.Agent) []github.RepoDeploymentsRequest {
	return f.repos
}

func (f *fakeDeployClient) FetchRepoDeployments(_ context.Context, req github.RepoDeploymentsRequest) (model.RepoDeployments, error) {
	f.fetchCalls++
	return model.RepoDeployments{
		TargetID:         req.TargetID,
		TargetName:       req.TargetName,
		Repo:             req.Repo,
		DefaultBranch:    "main",
		CurrentBranch:    req.CurrentBranch,
		Environments:     []model.DeploymentEnvironment{},
		Workflows:        []model.WorkflowOption{},
		PendingApprovals: []model.PendingDeploymentApproval{},
		Runs:             []model.DeploymentRun{},
		UpdatedAt:        "just now",
	}, nil
}

func (f *fakeDeployClient) DispatchWorkflow(_ context.Context, _ string, workflowPath, ref string, inputs map[string]string) error {
	f.dispatchedMode = "workflow"
	f.dispatchedPath = workflowPath
	f.dispatchedRef = ref
	f.dispatchedInputs = inputs
	return nil
}

func (f *fakeDeployClient) CreateGitHubDeployment(_ context.Context, _ string, ref, environment, _ string) (model.DeploymentRun, error) {
	f.dispatchedMode = "deployment"
	f.dispatchedRef = ref
	return model.DeploymentRun{
		ID:          99,
		Name:        "Deploy to " + environment,
		Environment: environment,
		Ref:         ref,
		Status:      model.DeploymentStateQueued,
	}, nil
}

func (f *fakeDeployClient) ReviewPendingDeployment(_ context.Context, _ string, runID, environmentID int64, state, _ string) error {
	f.reviewedRunID = runID
	f.reviewedEnvID = environmentID
	f.reviewedState = state
	return nil
}

func (f *fakeDeployClient) RerunWorkflow(_ context.Context, _ string, runID int64, _ bool) error {
	f.rerunID = runID
	return nil
}

func (f *fakeDeployClient) CancelWorkflowRun(_ context.Context, _ string, runID int64) error {
	f.cancelledID = runID
	return nil
}

func (f *fakeDeployClient) FetchRunFailedLogs(_ context.Context, _ string, _ int64) (string, error) {
	return f.failedLogs, nil
}

func (f *fakeDeployClient) FetchBranchPullRequests(_ context.Context, _ github.RepoDeploymentsRequest) ([]model.PullRequest, error) {
	f.prFetchCalls++
	if f.prs == nil {
		return []model.PullRequest{}, nil
	}
	return f.prs, nil
}

func TestDeployEndpoints(t *testing.T) {
	srv, st := newTestServer(t, "")
	fake := &fakeDeployClient{
		repos: []github.RepoDeploymentsRequest{
			{
				TargetID:      "tgt-1",
				TargetName:    "harbor",
				Repo:          "h4r0015k/harbor",
				CurrentBranch: "master",
				DefaultBranch: "master",
			},
		},
		failedLogs: "Error: test failure",
	}
	srv.deployAPI = fake

	agent, err := st.CreateAgent(model.CreateAgentInput{
		Name: "deploy-test",
		Cwd:  t.TempDir(),
	})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	ts := httptest.NewServer(srv)
	defer ts.Close()

	// 1. GET deployments populates cache
	resp, err := http.Get(ts.URL + "/api/agents/" + agent.ID + "/deployments")
	if err != nil {
		t.Fatalf("GET deployments: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET deployments status = %d, want 200", resp.StatusCode)
	}
	var list []model.RepoDeployments
	if err := json.NewDecoder(resp.Body).Decode(&list); err != nil {
		t.Fatalf("decode deployments: %v", err)
	}
	if len(list) != 1 || list[0].Repo != "h4r0015k/harbor" || fake.fetchCalls != 1 {
		t.Fatalf("unexpected deployments result=%+v fetchCalls=%d", list, fake.fetchCalls)
	}

	// Second GET without refresh uses cache
	resp2, err := http.Get(ts.URL + "/api/agents/" + agent.ID + "/deployments")
	if err != nil {
		t.Fatalf("GET cached deployments: %v", err)
	}
	resp2.Body.Close()
	if fake.fetchCalls != 1 {
		t.Fatalf("expected cache hit (fetchCalls=1), got %d", fake.fetchCalls)
	}

	// ?refresh=1 bypasses cache
	resp3, err := http.Get(ts.URL + "/api/agents/" + agent.ID + "/deployments?refresh=1")
	if err != nil {
		t.Fatalf("GET refresh deployments: %v", err)
	}
	resp3.Body.Close()
	if fake.fetchCalls != 2 {
		t.Fatalf("expected refresh to fetch (fetchCalls=2), got %d", fake.fetchCalls)
	}

	// Unowned repo fails validation
	badBody, _ := json.Marshal(model.DispatchDeploymentInput{
		Repo:         "evil/other",
		Mode:         "workflow",
		WorkflowPath: ".github/workflows/deploy.yml",
		Ref:          "main",
	})
	badResp, err := http.Post(ts.URL+"/api/agents/"+agent.ID+"/deployments/dispatch", "application/json", bytes.NewReader(badBody))
	if err != nil {
		t.Fatalf("POST dispatch unowned: %v", err)
	}
	badResp.Body.Close()
	if badResp.StatusCode != http.StatusBadRequest {
		t.Fatalf("unowned repo dispatch status = %d, want 400", badResp.StatusCode)
	}

	// 2. Dispatch workflow invalidates cache and returns queued run
	dispBody, _ := json.Marshal(model.DispatchDeploymentInput{
		Repo:         "h4r0015k/harbor",
		Mode:         "workflow",
		WorkflowPath: ".github/workflows/pages.yml",
		Ref:          "master",
		Inputs:       map[string]string{"dry_run": "true"},
	})
	dispResp, err := http.Post(ts.URL+"/api/agents/"+agent.ID+"/deployments/dispatch", "application/json", bytes.NewReader(dispBody))
	if err != nil {
		t.Fatalf("POST dispatch: %v", err)
	}
	defer dispResp.Body.Close()
	if dispResp.StatusCode != http.StatusOK || fake.dispatchedMode != "workflow" || fake.dispatchedRef != "master" || fake.dispatchedInputs["dry_run"] != "true" {
		t.Fatalf("unexpected dispatch result status=%d mode=%q ref=%q inputs=%+v", dispResp.StatusCode, fake.dispatchedMode, fake.dispatchedRef, fake.dispatchedInputs)
	}

	// 3. Review approval
	apprBody, _ := json.Marshal(map[string]any{
		"repo":          "h4r0015k/harbor",
		"runId":         501,
		"environmentId": 10,
		"state":         "approved",
		"comment":       "ship",
	})
	apprResp, err := http.Post(ts.URL+"/api/agents/"+agent.ID+"/deployments/approvals", "application/json", bytes.NewReader(apprBody))
	if err != nil {
		t.Fatalf("POST approval: %v", err)
	}
	apprResp.Body.Close()
	if apprResp.StatusCode != http.StatusNoContent || fake.reviewedRunID != 501 || fake.reviewedState != "approved" {
		t.Fatalf("unexpected approval status=%d run=%d state=%q", apprResp.StatusCode, fake.reviewedRunID, fake.reviewedState)
	}

	// 4. Rerun
	rerunBody, _ := json.Marshal(map[string]any{"repo": "h4r0015k/harbor", "failedOnly": true})
	rerunResp, err := http.Post(ts.URL+"/api/agents/"+agent.ID+"/deployments/runs/500/rerun", "application/json", bytes.NewReader(rerunBody))
	if err != nil {
		t.Fatalf("POST rerun: %v", err)
	}
	rerunResp.Body.Close()
	if rerunResp.StatusCode != http.StatusOK || fake.rerunID != 500 {
		t.Fatalf("unexpected rerun status=%d rerunID=%d", rerunResp.StatusCode, fake.rerunID)
	}

	// 5. Cancel
	cancelBody, _ := json.Marshal(map[string]any{"repo": "h4r0015k/harbor"})
	cancelResp, err := http.Post(ts.URL+"/api/agents/"+agent.ID+"/deployments/runs/501/cancel", "application/json", bytes.NewReader(cancelBody))
	if err != nil {
		t.Fatalf("POST cancel: %v", err)
	}
	cancelResp.Body.Close()
	if cancelResp.StatusCode != http.StatusNoContent || fake.cancelledID != 501 {
		t.Fatalf("unexpected cancel status=%d cancelledID=%d", cancelResp.StatusCode, fake.cancelledID)
	}

	// 6. Send failure logs
	logsBody, _ := json.Marshal(map[string]any{"repo": "h4r0015k/harbor"})
	logsResp, err := http.Post(ts.URL+"/api/agents/"+agent.ID+"/deployments/runs/500/send-logs", "application/json", bytes.NewReader(logsBody))
	if err != nil {
		t.Fatalf("POST send-logs: %v", err)
	}
	defer logsResp.Body.Close()
	if logsResp.StatusCode != http.StatusOK {
		t.Fatalf("POST send-logs status = %d, want 200", logsResp.StatusCode)
	}
}

func initTempGitHubRepo(t *testing.T, dir, remoteURL string) {
	t.Helper()
	if err := os.MkdirAll(dir, 0o755); err != nil {
		t.Fatal(err)
	}
	for _, args := range [][]string{
		{"init", "-b", "main"},
		{"config", "user.email", "test@example.com"},
		{"config", "user.name", "Test"},
		{"remote", "add", "origin", remoteURL},
	} {
		cmd := exec.Command("git", args...)
		cmd.Dir = dir
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v failed: %v\n%s", args, err, out)
		}
	}
}

func TestResolveAgentGitHubReposOnlyTouched(t *testing.T) {
	parent := t.TempDir()
	changed := filepath.Join(parent, "changed-repo")
	untouched := filepath.Join(parent, "untouched-repo")
	initTempGitHubRepo(t, changed, "git@github.com:acme/changed-repo.git")
	initTempGitHubRepo(t, untouched, "git@github.com:acme/untouched-repo.git")

	baseAgent := model.Agent{
		ID:   "agent-1",
		Name: "session",
		Cwd:  parent,
		Targets: []model.WorkspaceTarget{
			{
				ID:   "tgt-dev",
				Name: "dev",
				Path: parent,
				Kind: model.TargetKindFolder,
			},
		},
	}

	if got := resolveAgentGitHubRepos(context.Background(), baseAgent); len(got) != 0 {
		t.Fatalf("expected 0 repos when TouchedRepos is empty, got %+v", got)
	}

	baseAgent.TouchedRepos = map[string]model.SessionRepoTouch{
		changed: {Files: []string{"main.go"}},
	}
	got := resolveAgentGitHubRepos(context.Background(), baseAgent)
	if len(got) != 1 {
		t.Fatalf("expected 1 touched repo, got %+v", got)
	}
	if got[0].Repo != "acme/changed-repo" || got[0].TargetName != "changed-repo" {
		t.Fatalf("unexpected resolved repo: %+v", got[0])
	}
}

func TestPREndpointsAndCache(t *testing.T) {
	srv, st := newTestServer(t, "")
	fake := &fakeDeployClient{
		repos: []github.RepoDeploymentsRequest{
			{
				TargetID:      "tgt-1",
				TargetName:    "restapi",
				Repo:          "bigpicture-cryptonyte/cp-junomoney-restapi",
				CurrentBranch: "fix-JUNO-3410-admin-route-guards",
				DefaultBranch: "master",
			},
		},
		prs: []model.PullRequest{
			{
				TargetID:     "tgt-1",
				TargetName:   "restapi",
				TargetBranch: "fix-JUNO-3410-admin-route-guards",
				Number:       1373,
				Title:        "[JUNO-3410] Require admin auth",
				URL:          "https://github.com/bigpicture-cryptonyte/cp-junomoney-restapi/pull/1373",
				State:        "open",
				Checks:       []model.CICheck{},
				Threads:      []model.PRThread{},
			},
		},
	}
	srv.deployAPI = fake

	agent, err := st.CreateAgent(model.CreateAgentInput{
		Name: "pr-test",
		Cwd:  t.TempDir(),
	})
	if err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}

	ts := httptest.NewServer(srv)
	defer ts.Close()

	resp, err := http.Get(ts.URL + "/api/agents/" + agent.ID + "/prs")
	if err != nil {
		t.Fatalf("GET prs: %v", err)
	}
	defer resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("GET prs status = %d, want 200", resp.StatusCode)
	}
	var got []model.PullRequest
	if err := json.NewDecoder(resp.Body).Decode(&got); err != nil {
		t.Fatalf("decode prs: %v", err)
	}
	if len(got) != 1 || got[0].Number != 1373 || fake.prFetchCalls != 1 {
		t.Fatalf("unexpected prs=%+v prFetchCalls=%d", got, fake.prFetchCalls)
	}

	// Cached second GET
	resp2, err := http.Get(ts.URL + "/api/agents/" + agent.ID + "/prs")
	if err != nil {
		t.Fatalf("GET cached prs: %v", err)
	}
	resp2.Body.Close()
	if fake.prFetchCalls != 1 {
		t.Fatalf("expected cache hit prFetchCalls=1, got %d", fake.prFetchCalls)
	}

	// ?refresh=1 bypasses cache
	resp3, err := http.Get(ts.URL + "/api/agents/" + agent.ID + "/prs?refresh=1")
	if err != nil {
		t.Fatalf("GET refresh prs: %v", err)
	}
	resp3.Body.Close()
	if fake.prFetchCalls != 2 {
		t.Fatalf("expected refresh prFetchCalls=2, got %d", fake.prFetchCalls)
	}
}
