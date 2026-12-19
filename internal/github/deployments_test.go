package github

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"testing"
)

func TestParseWorkflowDispatchYAML(t *testing.T) {
	pagesYAML := `name: Deploy Harbor to GitHub Pages

on:
  push:
    branches: [master]
  workflow_dispatch:

jobs:
  build:
    runs-on: ubuntu-latest
`
	hasDispatch, inputs := ParseWorkflowDispatchYAML(pagesYAML)
	if !hasDispatch || len(inputs) != 0 {
		t.Fatalf("pages.yml = (%v, %+v), want (true, empty)", hasDispatch, inputs)
	}

	multiInputYAML := `name: Deploy Service
on:
  workflow_dispatch:
    inputs:
      environment:
        description: Target environment
        type: choice
        required: true
        default: staging
        options:
          - staging
          - production
      dry_run:
        description: Plan only # comment
        type: boolean
        default: 'false'
      note:
        description: Release note
        type: string
jobs:
  deploy:
    runs-on: ubuntu-latest
`
	hasDispatch, inputs = ParseWorkflowDispatchYAML(multiInputYAML)
	if !hasDispatch {
		t.Fatalf("expected hasDispatch=true")
	}
	if len(inputs) != 3 {
		t.Fatalf("len(inputs) = %d, want 3: %+v", len(inputs), inputs)
	}
	if inputs[0].Name != "environment" || inputs[0].Type != "choice" || !inputs[0].Required || inputs[0].Default != "staging" || len(inputs[0].Options) != 2 {
		t.Fatalf("unexpected input[0]: %+v", inputs[0])
	}
	if inputs[1].Name != "dry_run" || inputs[1].Type != "boolean" || inputs[1].Description != "Plan only" || inputs[1].Default != "false" {
		t.Fatalf("unexpected input[1]: %+v", inputs[1])
	}
	if inputs[2].Name != "note" || inputs[2].Type != "string" {
		t.Fatalf("unexpected input[2]: %+v", inputs[2])
	}

	noDispatchYAML := `on: [push, pull_request]
jobs:
  test:
    runs-on: ubuntu-latest
`
	hasDispatch, _ = ParseWorkflowDispatchYAML(noDispatchYAML)
	if hasDispatch {
		t.Fatalf("expected hasDispatch=false for push/pull_request only")
	}
}

func TestClassifyDeployGHError(t *testing.T) {
	err422 := errors.New("exit status 1: gh: Unprocessable Entity (HTTP 422)")
	classified422 := classifyDeployGHError(err422)
	if errors.Is(classified422, ErrLineNotInDiff) {
		t.Fatalf("422 deployment error must not wrap ErrLineNotInDiff")
	}
	if errors.Is(classified422, ErrAuthOrNotFound) {
		t.Fatalf("422 deployment error must not wrap ErrAuthOrNotFound")
	}

	err403 := errors.New("exit status 1: gh: Resource not accessible (HTTP 403)")
	if !errors.Is(classifyDeployGHError(err403), ErrAuthOrNotFound) {
		t.Fatalf("expected 403 to wrap ErrAuthOrNotFound")
	}
}

func TestFetchRepoDeploymentsAndMutations(t *testing.T) {
	orig := runGH
	defer func() { runGH = orig }()

	wfYAML := base64.StdEncoding.EncodeToString([]byte(`name: Deploy
on:
  workflow_dispatch:
    inputs:
      environment:
        type: choice
        options: [staging, production]
`))

	var mu sync.Mutex
	var payloads []map[string]any
	rerunCalledFull := false

	runGH = func(_ context.Context, stdin []byte, args ...string) ([]byte, error) {
		if len(stdin) > 0 {
			var m map[string]any
			if err := json.Unmarshal(stdin, &m); err != nil {
				t.Fatalf("unmarshal stdin: %v", err)
			}
			mu.Lock()
			payloads = append(payloads, m)
			mu.Unlock()
		}

		if args[0] == "run" && args[1] == "view" {
			return []byte("line 1\nError: build failed\n"), nil
		}

		endpoint := ""
		for _, a := range args {
			if strings.HasPrefix(a, "repos/") {
				endpoint = a
				break
			}
		}

		switch endpoint {
		case "repos/acme/api":
			return []byte("main\n"), nil
		case "repos/acme/api/environments":
			return []byte(`{"environments":[{"id":10,"name":"production","protection_rules":[{"id":1}]},{"id":11,"name":"staging","protection_rules":[]},{"id":12,"name":"feature-stale-123","protection_rules":[]},{"id":13,"name":"old-preview","protection_rules":[]}]}`), nil
		case "repos/acme/api/deployments?per_page=25":
			return []byte(`[{"id":77,"sha":"abc1234999","ref":"main","environment":"production","created_at":"2026-12-02T06:00:00Z","updated_at":"2026-12-02T06:00:00Z","creator":{"login":"alice"}},{"id":78,"sha":"1112223999","ref":"old-branch","environment":"old-preview","created_at":"2026-12-01T06:00:00Z","updated_at":"2026-12-01T06:00:00Z","creator":{"login":"alice"}}]`), nil
		case "repos/acme/api/deployments/77/statuses?per_page=1":
			return []byte(`[{"state":"success","environment_url":"https://api.example.com","created_at":"2026-12-02T06:01:00Z"}]`), nil
		case "repos/acme/api/deployments/78/statuses?per_page=1":
			return []byte(`[{"state":"inactive","created_at":"2026-12-01T06:01:00Z"}]`), nil
		case "repos/acme/api/actions/workflows?per_page=50":
			return []byte(`{"workflows":[{"id":5,"name":"Deploy","path":".github/workflows/deploy.yml","state":"active"}]}`), nil
		case "repos/acme/api/contents/.github/workflows/deploy.yml":
			return []byte(wfYAML), nil
		case "repos/acme/api/actions/runs?per_page=15":
			return []byte(`{"workflow_runs":[{"id":501,"name":"Deploy","path":".github/workflows/deploy.yml","head_branch":"main","head_sha":"abc1234999","status":"waiting","html_url":"https://github.com/acme/api/actions/runs/501","created_at":"2026-12-02T06:02:00Z","actor":{"login":"alice"}},{"id":500,"name":"Deploy","path":".github/workflows/deploy.yml","head_branch":"feat/x","head_sha":"def5678999","status":"completed","conclusion":"failure","html_url":"https://github.com/acme/api/actions/runs/500","created_at":"2026-12-02T05:00:00Z","run_started_at":"2026-12-02T05:00:00Z","updated_at":"2026-12-02T05:01:12Z","actor":{"login":"bob"}},{"id":499,"name":"Deploy","path":".github/workflows/deploy.yml","head_branch":"main","head_sha":"1111111999","status":"completed","conclusion":"success","html_url":"https://github.com/acme/api/actions/runs/499","created_at":"2026-12-02T04:00:00Z","actor":{"login":"bob"}},{"id":498,"name":"Deploy","path":".github/workflows/deploy.yml","head_branch":"main","head_sha":"2222222999","status":"completed","conclusion":"success","html_url":"https://github.com/acme/api/actions/runs/498","created_at":"2026-12-02T03:00:00Z","actor":{"login":"bob"}}]}`), nil
		case "repos/acme/api/actions/runs/501/pending_deployments":
			if len(stdin) > 0 {
				return []byte(`{}`), nil
			}
			return []byte(`[{"environment":{"id":10,"name":"production"}}]`), nil
		case "repos/acme/api/actions/runs/500/jobs?per_page=20":
			return []byte(`{"jobs":[{"name":"deploy-prod","conclusion":"failure","steps":[{"name":"Run smoke test","conclusion":"failure"}]}]}`), nil
		case "repos/acme/api/actions/workflows/deploy.yml/dispatches":
			return nil, nil
		case "repos/acme/api/deployments":
			return []byte(`{"id":88,"sha":"111222333","ref":"feat/x","environment":"staging","creator":{"login":"alice"}}`), nil
		case "repos/acme/api/actions/runs/500/rerun-failed-jobs":
			return nil, errors.New("exit status 1: HTTP 422")
		case "repos/acme/api/actions/runs/500/rerun":
			rerunCalledFull = true
			return nil, nil
		case "repos/acme/api/actions/runs/501/cancel":
			return nil, nil
		}
		t.Fatalf("unexpected gh call: %v", args)
		return nil, nil
	}

	repoData, err := FetchRepoDeployments(context.Background(), RepoDeploymentsRequest{
		TargetID:      "t1",
		TargetName:    "api",
		Repo:          "acme/api",
		CurrentBranch: "feat/x",
	})
	if err != nil {
		t.Fatalf("FetchRepoDeployments: %v", err)
	}
	if repoData.DefaultBranch != "main" {
		t.Errorf("DefaultBranch = %q, want main", repoData.DefaultBranch)
	}
	if len(repoData.Environments) != 2 || repoData.Environments[0].Name != "production" || repoData.Environments[0].State != "active" || !repoData.Environments[0].Protected || repoData.Environments[1].Name != "staging" {
		t.Fatalf("expected active production + workflow-declared staging only (stale/inactive filtered), got: %+v", repoData.Environments)
	}
	if len(repoData.Workflows) != 1 || len(repoData.Workflows[0].Inputs) != 1 {
		t.Fatalf("unexpected workflows: %+v", repoData.Workflows)
	}
	if len(repoData.PendingApprovals) != 1 || repoData.PendingApprovals[0].EnvironmentName != "production" {
		t.Fatalf("unexpected pendingApprovals: %+v", repoData.PendingApprovals)
	}
	if len(repoData.Runs) != 4 || repoData.Runs[1].FailedSummary != "deploy-prod: Run smoke test" || !strings.Contains(repoData.Runs[1].FailedLogSnippet, "Error: build failed") {
		t.Fatalf("unexpected runs (want 4 from fixture within limit 15): %+v", repoData.Runs)
	}

	if err := DispatchWorkflow(context.Background(), "acme/api", ".github/workflows/deploy.yml", "feat/x", map[string]string{"environment": "staging"}); err != nil {
		t.Fatalf("DispatchWorkflow: %v", err)
	}
	created, err := CreateGitHubDeployment(context.Background(), "acme/api", "feat/x", "staging", "ship it")
	if err != nil || created.ID != 88 || created.SHA != "1112223" {
		t.Fatalf("CreateGitHubDeployment: %+v err=%v", created, err)
	}
	if err := ReviewPendingDeployment(context.Background(), "acme/api", 501, 10, "approved", "lgtm"); err != nil {
		t.Fatalf("ReviewPendingDeployment: %v", err)
	}
	if err := RerunWorkflow(context.Background(), "acme/api", 500, true); err != nil || !rerunCalledFull {
		t.Fatalf("RerunWorkflow fallback failed: err=%v rerunCalledFull=%v", err, rerunCalledFull)
	}
	if err := CancelWorkflowRun(context.Background(), "acme/api", 501); err != nil {
		t.Fatalf("CancelWorkflowRun: %v", err)
	}
	if len(payloads) != 3 {
		t.Fatalf("expected 3 JSON mutation payloads, got %d", len(payloads))
	}
}
