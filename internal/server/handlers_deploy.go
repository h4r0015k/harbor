package server

import (
	"context"
	"fmt"
	"net/http"
	"path"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"harbor/internal/events"
	"harbor/internal/git"
	"harbor/internal/github"
	"harbor/internal/jenkins"
	"harbor/internal/model"
	"harbor/internal/store"
)

const (
	deployCacheTTL = 30 * time.Second
	prCacheTTL     = 30 * time.Second
)

type deployCacheEntry struct {
	repos      []model.RepoDeployments
	touchedKey string
	at         time.Time
}

type prCacheEntry struct {
	prs []model.PullRequest
	key string
	at  time.Time
}

func touchedReposKey(touched map[string]model.SessionRepoTouch) string {
	if len(touched) == 0 {
		return ""
	}
	keys := make([]string, 0, len(touched))
	for k := range touched {
		keys = append(keys, k)
	}
	sort.Strings(keys)
	return strings.Join(keys, "\x00")
}

type deployClient interface {
	ResolveRepos(ctx context.Context, agent model.Agent) []github.RepoDeploymentsRequest
	FetchRepoDeployments(ctx context.Context, req github.RepoDeploymentsRequest) (model.RepoDeployments, error)
	FetchBranchPullRequests(ctx context.Context, req github.RepoDeploymentsRequest) ([]model.PullRequest, error)
	DispatchWorkflow(ctx context.Context, repo, workflowPath, ref string, inputs map[string]string) error
	CreateGitHubDeployment(ctx context.Context, repo, ref, environment, description string) (model.DeploymentRun, error)
	ReviewPendingDeployment(ctx context.Context, repo string, runID, environmentID int64, state, comment string) error
	RerunWorkflow(ctx context.Context, repo string, runID int64, failedOnly bool) error
	CancelWorkflowRun(ctx context.Context, repo string, runID int64) error
	FetchRunFailedLogs(ctx context.Context, repo string, runID int64) (string, error)
}

type defaultDeployClient struct{}

func (defaultDeployClient) ResolveRepos(ctx context.Context, agent model.Agent) []github.RepoDeploymentsRequest {
	return resolveAgentGitHubRepos(ctx, agent)
}

func (defaultDeployClient) FetchRepoDeployments(ctx context.Context, req github.RepoDeploymentsRequest) (model.RepoDeployments, error) {
	return github.FetchRepoDeployments(ctx, req)
}

func (defaultDeployClient) FetchBranchPullRequests(ctx context.Context, req github.RepoDeploymentsRequest) ([]model.PullRequest, error) {
	return github.FetchBranchPullRequests(ctx, req)
}

func (defaultDeployClient) DispatchWorkflow(ctx context.Context, repo, workflowPath, ref string, inputs map[string]string) error {
	return github.DispatchWorkflow(ctx, repo, workflowPath, ref, inputs)
}

func (defaultDeployClient) CreateGitHubDeployment(ctx context.Context, repo, ref, environment, description string) (model.DeploymentRun, error) {
	return github.CreateGitHubDeployment(ctx, repo, ref, environment, description)
}

func (defaultDeployClient) ReviewPendingDeployment(ctx context.Context, repo string, runID, environmentID int64, state, comment string) error {
	return github.ReviewPendingDeployment(ctx, repo, runID, environmentID, state, comment)
}

func (defaultDeployClient) RerunWorkflow(ctx context.Context, repo string, runID int64, failedOnly bool) error {
	return github.RerunWorkflow(ctx, repo, runID, failedOnly)
}

func (defaultDeployClient) CancelWorkflowRun(ctx context.Context, repo string, runID int64) error {
	return github.CancelWorkflowRun(ctx, repo, runID)
}

func (defaultDeployClient) FetchRunFailedLogs(ctx context.Context, repo string, runID int64) (string, error) {
	return github.FetchRunFailedLogs(ctx, repo, runID)
}

func resolveAgentGitHubRepos(ctx context.Context, agent model.Agent) []github.RepoDeploymentsRequest {
	if len(agent.TouchedRepos) == 0 {
		return nil
	}

	roots := make([]string, 0, len(agent.TouchedRepos))
	for rawRoot := range agent.TouchedRepos {
		roots = append(roots, rawRoot)
	}
	sort.Strings(roots)

	matchTarget := func(cleanRoot string) (targetID, targetName, branchHint, baseHint string) {
		bestLen := -1
		var best *model.WorkspaceTarget
		exact := false
		for i := range agent.Targets {
			cleanTgt := filepath.Clean(model.ExpandHome(agent.Targets[i].Path))
			if cleanTgt == "" || cleanTgt == "." {
				continue
			}
			if cleanTgt == cleanRoot {
				best = &agent.Targets[i]
				exact = true
				break
			}
			rel, err := filepath.Rel(cleanTgt, cleanRoot)
			if err == nil && rel != "." && !strings.HasPrefix(rel, "..") && len(cleanTgt) > bestLen {
				bestLen = len(cleanTgt)
				best = &agent.Targets[i]
			}
		}

		baseName := filepath.Base(cleanRoot)
		if best == nil {
			return cleanRoot, baseName, "", ""
		}
		if exact {
			name := best.Name
			if name == "" {
				name = baseName
			}
			return best.ID, name, best.Branch, best.BaseBranch
		}
		return best.ID + ":" + baseName, baseName, best.Branch, best.BaseBranch
	}

	seen := make(map[string]struct{})
	out := make([]github.RepoDeploymentsRequest, 0, len(roots))
	for _, rawRoot := range roots {
		cleanRoot := filepath.Clean(model.ExpandHome(rawRoot))
		if cleanRoot == "" || cleanRoot == "." {
			continue
		}
		repo, curBranch, defBranch, ok := git.ResolveGitHubRepo(ctx, cleanRoot)
		if !ok {
			continue
		}
		key := strings.ToLower(repo)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}

		targetID, targetName, branchHint, baseHint := matchTarget(cleanRoot)
		if targetID == cleanRoot {
			targetID = repo
		}
		if curBranch == "" {
			curBranch = strings.TrimSpace(branchHint)
		}
		if defBranch == "" {
			defBranch = strings.TrimSpace(baseHint)
		}
		out = append(out, github.RepoDeploymentsRequest{
			TargetID:      targetID,
			TargetName:    targetName,
			RepoRoot:      cleanRoot,
			Repo:          repo,
			CurrentBranch: curBranch,
			DefaultBranch: defBranch,
		})
	}

	return out
}

func (s *Server) invalidateDeployCache(agentID string) {
	s.deployMu.Lock()
	delete(s.deployCache, agentID)
	s.deployMu.Unlock()
}

func (s *Server) invalidateAllDeployCaches() {
	s.deployMu.Lock()
	clear(s.deployCache)
	s.deployMu.Unlock()
}

func (s *Server) hasActiveJenkinsChain(agentID string, reqs []github.RepoDeploymentsRequest) bool {
	if s.jenkinsChains == nil {
		return false
	}
	for _, r := range reqs {
		for _, run := range s.jenkinsChains.ActiveRuns(agentID, r.Repo) {
			if run.Status == model.DeploymentStateInProgress || run.Status == model.DeploymentStateQueued {
				return true
			}
		}
	}
	return false
}

func (s *Server) mergeJenkinsDeployments(ctx context.Context, agentID string, req github.RepoDeploymentsRequest, dep *model.RepoDeployments) bool {
	if s.jenkinsCfg == nil {
		return false
	}
	mappings := s.jenkinsCfg.JobsForRepo(req.Repo)
	var activeRuns []model.DeploymentRun
	if s.jenkinsChains != nil {
		activeRuns = s.jenkinsChains.ActiveRuns(agentID, req.Repo)
	}
	if len(mappings) == 0 && len(activeRuns) == 0 {
		return false
	}

	if len(mappings) > 0 {
		client, _, err := s.activeJenkinsClient()
		if err != nil {
			dep.JenkinsError = err.Error()
		} else {
			// Prefetch each unique BuildJobPath once instead of repeating per environment.
			artifactsByJob := make(map[string][]model.JenkinsArtifactBuild)
			var uniqueBuildJobs []string
			seenBuildJobs := make(map[string]struct{})
			for _, m := range mappings {
				if m.BuildJobPath == "" {
					continue
				}
				if _, ok := seenBuildJobs[m.BuildJobPath]; !ok {
					seenBuildJobs[m.BuildJobPath] = struct{}{}
					uniqueBuildJobs = append(uniqueBuildJobs, m.BuildJobPath)
				}
			}
			if len(uniqueBuildJobs) > 0 {
				var artMu sync.Mutex
				var artWG sync.WaitGroup
				for _, buildPath := range uniqueBuildJobs {
					artWG.Add(1)
					go func(bp string) {
						defer artWG.Done()
						artifacts, _ := client.FetchRecentArtifacts(ctx, bp)
						artMu.Lock()
						artifactsByJob[bp] = artifacts
						artMu.Unlock()
					}(buildPath)
				}
				artWG.Wait()
			}

			type jobFetchResult struct {
				env  model.DeploymentEnvironment
				wf   model.WorkflowOption
				runs []model.DeploymentRun
				err  error
			}
			resList := make([]jobFetchResult, len(mappings))
			var wg sync.WaitGroup
			defaultRef := req.CurrentBranch
			if defaultRef == "" {
				defaultRef = req.DefaultBranch
			}
			for i, m := range mappings {
				wg.Add(1)
				go func(idx int, mapping model.JenkinsJobMapping) {
					defer wg.Done()
					hasPrefetched := mapping.BuildJobPath != ""
					env, wf, runs, jErr := client.FetchJobDeploymentsWithArtifacts(
						ctx,
						mapping,
						defaultRef,
						s.vault.Redact,
						artifactsByJob[mapping.BuildJobPath],
						hasPrefetched,
					)
					resList[idx] = jobFetchResult{env: env, wf: wf, runs: runs, err: jErr}
				}(i, m)
			}
			wg.Wait()

			var errMsgs []string
			for _, jr := range resList {
				if jr.err != nil {
					errMsgs = append(errMsgs, jr.err.Error())
					continue
				}
				dep.Environments = append(dep.Environments, jr.env)
				dep.Workflows = append(dep.Workflows, jr.wf)
				dep.Runs = append(dep.Runs, jr.runs...)
			}
			if len(errMsgs) > 0 {
				dep.JenkinsError = s.vault.Redact(errMsgs[0])
			}
		}
	}

	if len(activeRuns) > 0 {
		merged := make([]model.DeploymentRun, 0, len(activeRuns)+len(dep.Runs))
		replaced := make(map[string]struct{}, len(activeRuns))
		for _, ar := range activeRuns {
			if ar.BuildNumber > 0 {
				replaced[strings.ToLower(ar.WorkflowPath)+"#"+strconv.FormatInt(ar.BuildNumber, 10)] = struct{}{}
			}
			merged = append(merged, ar)
		}
		for _, r := range dep.Runs {
			if r.Provider == "jenkins" && r.BuildNumber > 0 {
				key := strings.ToLower(r.WorkflowPath) + "#" + strconv.FormatInt(r.BuildNumber, 10)
				if _, dup := replaced[key]; dup {
					continue
				}
			}
			merged = append(merged, r)
		}
		dep.Runs = merged
	}
	return true
}

func (s *Server) validateAgentRepo(ctx context.Context, agent model.Agent, repo string) (github.RepoDeploymentsRequest, bool) {
	trimmed := strings.TrimSpace(repo)
	if trimmed == "" {
		return github.RepoDeploymentsRequest{}, false
	}
	for _, r := range s.deployAPI.ResolveRepos(ctx, agent) {
		if strings.EqualFold(r.Repo, trimmed) {
			return r, true
		}
	}
	return github.RepoDeploymentsRequest{}, false
}

func (s *Server) getAgentDeployments(ctx context.Context, agent model.Agent, refresh bool) ([]model.RepoDeployments, error) {
	reqs := s.deployAPI.ResolveRepos(ctx, agent)
	if len(reqs) == 0 {
		return []model.RepoDeployments{}, nil
	}

	currentTouchedKey := touchedReposKey(agent.TouchedRepos)
	if !refresh && !s.hasActiveJenkinsChain(agent.ID, reqs) {
		s.deployMu.Lock()
		cached, exists := s.deployCache[agent.ID]
		if exists && cached.touchedKey == currentTouchedKey && time.Since(cached.at) < deployCacheTTL {
			s.deployMu.Unlock()
			return cached.repos, nil
		}
		s.deployMu.Unlock()
	}

	results := make([]model.RepoDeployments, len(reqs))
	errs := make([]error, len(reqs))
	var wg sync.WaitGroup
	for i, req := range reqs {
		wg.Add(1)
		go func(idx int, item github.RepoDeploymentsRequest) {
			defer wg.Done()
			dep, ghErr := s.deployAPI.FetchRepoDeployments(ctx, item)
			if ghErr != nil {
				dep = model.RepoDeployments{
					TargetID:         item.TargetID,
					TargetName:       item.TargetName,
					Repo:             item.Repo,
					DefaultBranch:    item.DefaultBranch,
					CurrentBranch:    item.CurrentBranch,
					Environments:     []model.DeploymentEnvironment{},
					Workflows:        []model.WorkflowOption{},
					PendingApprovals: []model.PendingDeploymentApproval{},
					Runs:             []model.DeploymentRun{},
					UpdatedAt:        "just now",
				}
			}
			hasJenkins := s.mergeJenkinsDeployments(ctx, agent.ID, item, &dep)
			if ghErr != nil && !hasJenkins {
				errs[idx] = ghErr
				return
			}
			results[idx] = dep
		}(i, req)
	}
	wg.Wait()

	final := make([]model.RepoDeployments, 0, len(results))
	var firstErr error
	for i, err := range errs {
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		final = append(final, results[i])
	}
	if len(final) == 0 && firstErr != nil {
		return nil, firstErr
	}

	s.deployMu.Lock()
	s.deployCache[agent.ID] = deployCacheEntry{
		repos:      final,
		touchedKey: currentTouchedKey,
		at:         time.Now(),
	}
	s.deployMu.Unlock()

	return final, nil
}

func (s *Server) fetchAgentDeploymentsForMCP(ctx context.Context, agentID string, refresh bool) ([]model.RepoDeployments, error) {
	agent, ok := s.store.GetAgent(agentID)
	if !ok {
		return nil, fmt.Errorf("agent not found")
	}
	return s.getAgentDeployments(ctx, agent, refresh)
}

func (s *Server) handleGetDeployments(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	refresh := r.URL.Query().Get("refresh") == "1"
	final, err := s.getAgentDeployments(ctx, agent, refresh)
	if err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}

	writeJSON(w, http.StatusOK, final)
}

func (s *Server) resolveAllowedJenkinsJob(repo, requestedPath string) (model.JenkinsJobMapping, string, bool) {
	mapping, allowed := s.jenkinsCfg.FindJobForRepo(repo, requestedPath)
	if !allowed {
		return model.JenkinsJobMapping{}, "", false
	}
	target := strings.Trim(strings.TrimSpace(requestedPath), "/")
	if mapping.BuildJobPath != "" && strings.EqualFold(mapping.BuildJobPath, target) {
		return mapping, mapping.BuildJobPath, true
	}
	return mapping, mapping.JobPath, true
}

func (s *Server) handleDispatchDeployment(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	var in model.DispatchDeploymentInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	in.Repo = strings.TrimSpace(in.Repo)
	in.Ref = strings.TrimSpace(in.Ref)
	in.Provider = strings.ToLower(strings.TrimSpace(in.Provider))
	in.Mode = strings.TrimSpace(in.Mode)
	in.WorkflowPath = strings.TrimSpace(in.WorkflowPath)
	in.BuildJobPath = strings.TrimSpace(in.BuildJobPath)
	in.JenkinsStrategy = strings.TrimSpace(in.JenkinsStrategy)
	in.Environment = strings.TrimSpace(in.Environment)

	isExistingArtifactDeploy := in.Provider == "jenkins" && in.JenkinsStrategy == "deploy_artifact" && in.ArtifactBuildNumber > 0
	if in.Repo == "" || (!isExistingArtifactDeploy && in.Ref == "") {
		writeError(w, http.StatusBadRequest, "repo and ref are required")
		return
	}
	if in.Mode == "" {
		in.Mode = "workflow"
	}
	if in.Mode != "workflow" && in.Mode != "deployment" {
		writeError(w, http.StatusBadRequest, "mode must be workflow or deployment")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	matchedRepo, owned := s.validateAgentRepo(ctx, agent, in.Repo)
	if !owned {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("repository %q is not attached to this session", in.Repo))
		return
	}

	if in.Provider == "jenkins" {
		if in.WorkflowPath == "" {
			writeError(w, http.StatusBadRequest, "workflowPath is required for Jenkins deployment")
			return
		}
		mapping, allowed := s.jenkinsCfg.FindJobForRepo(matchedRepo.Repo, in.WorkflowPath)
		if !allowed {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("Jenkins job %q is not mapped for repository %q", in.WorkflowPath, matchedRepo.Repo))
			return
		}
		if in.BuildJobPath != "" && !strings.EqualFold(strings.Trim(in.BuildJobPath, "/"), mapping.BuildJobPath) {
			writeError(w, http.StatusBadRequest, "buildJobPath does not match mapped Jenkins job")
			return
		}
		client, _, err := s.activeJenkinsClient()
		if err != nil {
			writeError(w, http.StatusBadRequest, s.vault.Redact(err.Error()))
			return
		}

		// Step 1 only (non-auto-chain): trigger upstream artifact build without deploying
		if mapping.BuildJobPath != "" && in.JenkinsStrategy == "build_only" {
			buildParams, err := client.InjectBranchParam(ctx, mapping.BuildJobPath, in.Ref, in.Inputs)
			if err != nil {
				writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
				return
			}
			if _, err := client.TriggerBuild(ctx, mapping.BuildJobPath, buildParams); err != nil {
				writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
				return
			}
			s.invalidateDeployCache(id)
			s.store.RecordActivity(store.ActivityDeployTriggered, id)
			writeJSON(w, http.StatusOK, model.DeploymentRun{
				ID:           jenkins.StableID(fmt.Sprintf("%s:build:%d", mapping.BuildJobPath, time.Now().UnixNano())),
				Provider:     "jenkins",
				Name:         path.Base(mapping.BuildJobPath),
				WorkflowPath: mapping.BuildJobPath,
				Ref:          in.Ref,
				Status:       model.DeploymentStateQueued,
				CreatedAt:    "just now",
				URL:          client.JobURL(mapping.BuildJobPath),
			})
			return
		}

		// Two-stage auto-chain: Build Artifact -> Auto-Deploy
		if mapping.BuildJobPath != "" && in.JenkinsStrategy != "deploy_artifact" {
			run, err := s.jenkinsChains.Start(ctx, jenkins.ChainStartRequest{
				AgentID:     id,
				Repo:        matchedRepo.Repo,
				Mapping:     mapping,
				Ref:         in.Ref,
				ExtraInputs: in.Inputs,
				Client:      client,
				Redact:      s.vault.Redact,
				OnStateChange: func(agentID string) {
					s.invalidateDeployCache(agentID)
				},
			})
			if err != nil {
				writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
				return
			}
			s.invalidateDeployCache(id)
			s.store.RecordActivity(store.ActivityDeployTriggered, id)
			writeJSON(w, http.StatusOK, run)
			return
		}

		// Two-stage existing artifact deploy OR single-stage Jenkins build
		var artPtr *jenkins.BuildInfo
		var upstreamNum int64
		if mapping.BuildJobPath != "" && in.JenkinsStrategy == "deploy_artifact" {
			if in.ArtifactBuildNumber <= 0 {
				writeError(w, http.StatusBadRequest, "artifactBuildNumber must be positive")
				return
			}
			artInfo, err := client.GetBuildInfo(ctx, mapping.BuildJobPath, in.ArtifactBuildNumber)
			if err != nil {
				writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
				return
			}
			artPtr = &artInfo
			upstreamNum = artInfo.Number
			if in.Ref == "" {
				in.Ref = artInfo.Ref
			}
		}

		params, err := client.BuildDeployParams(ctx, mapping.JobPath, artPtr, in.Ref, in.Inputs)
		if err != nil {
			writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
			return
		}
		if _, err := client.TriggerBuild(ctx, mapping.JobPath, params); err != nil {
			writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
			return
		}
		s.invalidateDeployCache(id)
		s.store.RecordActivity(store.ActivityDeployTriggered, id)
		var stage, upstreamJobName, upstreamBuildURL string
		if upstreamNum > 0 {
			stage = "deploying"
			upstreamJobName = path.Base(strings.TrimRight(mapping.BuildJobPath, "/"))
			if artPtr != nil && artPtr.URL != "" {
				upstreamBuildURL = artPtr.URL
			} else {
				upstreamBuildURL = fmt.Sprintf("%s%d/", client.JobURL(mapping.BuildJobPath), upstreamNum)
			}
		}
		writeJSON(w, http.StatusOK, model.DeploymentRun{
			ID:                  jenkins.StableID(fmt.Sprintf("%s:dispatch:%d", mapping.JobPath, time.Now().UnixNano())),
			Provider:            "jenkins",
			ChainStage:          stage,
			UpstreamBuildNumber: upstreamNum,
			UpstreamJobName:     upstreamJobName,
			UpstreamBuildURL:    upstreamBuildURL,
			Name:                path.Base(mapping.JobPath),
			WorkflowPath:        mapping.JobPath,
			Environment:         mapping.Environment,
			Ref:                 in.Ref,
			Status:              model.DeploymentStateQueued,
			CreatedAt:           "just now",
			URL:                 client.JobURL(mapping.JobPath),
		})
		return
	}

	if in.Mode == "deployment" {
		if in.Environment == "" {
			writeError(w, http.StatusBadRequest, "environment is required for deployment mode")
			return
		}
		run, err := s.deployAPI.CreateGitHubDeployment(ctx, matchedRepo.Repo, in.Ref, in.Environment, in.Description)
		if err != nil {
			writeError(w, http.StatusBadGateway, err.Error())
			return
		}
		s.invalidateDeployCache(id)
		s.store.RecordActivity(store.ActivityDeployTriggered, id)
		writeJSON(w, http.StatusOK, run)
		return
	}

	if in.WorkflowPath == "" {
		writeError(w, http.StatusBadRequest, "workflowPath is required for workflow dispatch")
		return
	}
	if err := s.deployAPI.DispatchWorkflow(ctx, matchedRepo.Repo, in.WorkflowPath, in.Ref, in.Inputs); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.invalidateDeployCache(id)
	s.store.RecordActivity(store.ActivityDeployTriggered, id)

	envName := in.Environment
	if envName == "" && in.Inputs != nil {
		envName = strings.TrimSpace(in.Inputs["environment"])
	}
	writeJSON(w, http.StatusOK, model.DeploymentRun{
		ID:           time.Now().UnixMilli(),
		Name:         path.Base(in.WorkflowPath),
		WorkflowPath: in.WorkflowPath,
		Environment:  envName,
		Ref:          in.Ref,
		Status:       model.DeploymentStateQueued,
		CreatedAt:    "just now",
		URL:          fmt.Sprintf("https://github.com/%s/actions", matchedRepo.Repo),
	})
}

func (s *Server) handleReviewDeploymentApproval(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	var in struct {
		Repo          string `json:"repo"`
		RunID         int64  `json:"runId"`
		EnvironmentID int64  `json:"environmentId"`
		State         string `json:"state"`
		Comment       string `json:"comment,omitempty"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if in.RunID <= 0 || in.EnvironmentID <= 0 {
		writeError(w, http.StatusBadRequest, "runId and environmentId must be positive")
		return
	}
	state := strings.ToLower(strings.TrimSpace(in.State))
	if state != "approved" && state != "rejected" {
		writeError(w, http.StatusBadRequest, "state must be approved or rejected")
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	matchedRepo, owned := s.validateAgentRepo(ctx, agent, in.Repo)
	if !owned {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("repository %q is not attached to this session", in.Repo))
		return
	}

	if err := s.deployAPI.ReviewPendingDeployment(ctx, matchedRepo.Repo, in.RunID, in.EnvironmentID, state, in.Comment); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.invalidateDeployCache(id)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleRerunDeploymentRun(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	runID, err := strconv.ParseInt(r.PathValue("runId"), 10, 64)
	if err != nil || runID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid runId")
		return
	}

	var in struct {
		Repo         string `json:"repo"`
		FailedOnly   bool   `json:"failedOnly"`
		Provider     string `json:"provider,omitempty"`
		WorkflowPath string `json:"workflowPath,omitempty"`
		BuildNumber  int64  `json:"buildNumber,omitempty"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	matchedRepo, owned := s.validateAgentRepo(ctx, agent, in.Repo)
	if !owned {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("repository %q is not attached to this session", in.Repo))
		return
	}

	if strings.EqualFold(strings.TrimSpace(in.Provider), "jenkins") {
		if in.BuildNumber <= 0 {
			writeError(w, http.StatusBadRequest, "buildNumber must be positive for Jenkins rebuild")
			return
		}
		mapping, jobPath, allowed := s.resolveAllowedJenkinsJob(matchedRepo.Repo, in.WorkflowPath)
		if !allowed {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("Jenkins job %q is not mapped for repository %q", in.WorkflowPath, matchedRepo.Repo))
			return
		}
		client, _, err := s.activeJenkinsClient()
		if err != nil {
			writeError(w, http.StatusBadRequest, s.vault.Redact(err.Error()))
			return
		}
		if _, err := client.Rebuild(ctx, jobPath, in.BuildNumber); err != nil {
			writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
			return
		}
		s.invalidateDeployCache(id)
		writeJSON(w, http.StatusOK, model.DeploymentRun{
			ID:           runID,
			Provider:     "jenkins",
			BuildNumber:  in.BuildNumber,
			Name:         path.Base(jobPath),
			WorkflowPath: jobPath,
			Environment:  mapping.Environment,
			Status:       model.DeploymentStateQueued,
			CreatedAt:    "just now",
			URL:          client.JobURL(jobPath),
		})
		return
	}

	if err := s.deployAPI.RerunWorkflow(ctx, matchedRepo.Repo, runID, in.FailedOnly); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.invalidateDeployCache(id)
	writeJSON(w, http.StatusOK, model.DeploymentRun{
		ID:        runID,
		Name:      fmt.Sprintf("Run #%d", runID),
		Status:    model.DeploymentStateQueued,
		CreatedAt: "just now",
		URL:       fmt.Sprintf("https://github.com/%s/actions/runs/%d", matchedRepo.Repo, runID),
	})
}

func (s *Server) handleCancelDeploymentRun(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	runID, err := strconv.ParseInt(r.PathValue("runId"), 10, 64)
	if err != nil || runID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid runId")
		return
	}

	var in struct {
		Repo         string `json:"repo"`
		Provider     string `json:"provider,omitempty"`
		WorkflowPath string `json:"workflowPath,omitempty"`
		BuildNumber  int64  `json:"buildNumber,omitempty"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	matchedRepo, owned := s.validateAgentRepo(ctx, agent, in.Repo)
	if !owned {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("repository %q is not attached to this session", in.Repo))
		return
	}

	if strings.EqualFold(strings.TrimSpace(in.Provider), "jenkins") {
		if s.jenkinsChains != nil && s.jenkinsChains.Cancel(ctx, id, runID) {
			s.invalidateDeployCache(id)
			w.WriteHeader(http.StatusNoContent)
			return
		}
		_, jobPath, allowed := s.resolveAllowedJenkinsJob(matchedRepo.Repo, in.WorkflowPath)
		if !allowed {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("Jenkins job %q is not mapped for repository %q", in.WorkflowPath, matchedRepo.Repo))
			return
		}
		if in.BuildNumber <= 0 {
			writeError(w, http.StatusBadRequest, "buildNumber must be positive to stop a Jenkins build")
			return
		}
		client, _, err := s.activeJenkinsClient()
		if err != nil {
			writeError(w, http.StatusBadRequest, s.vault.Redact(err.Error()))
			return
		}
		if err := client.StopBuild(ctx, jobPath, in.BuildNumber); err != nil {
			writeError(w, http.StatusBadGateway, s.vault.Redact(err.Error()))
			return
		}
		s.invalidateDeployCache(id)
		w.WriteHeader(http.StatusNoContent)
		return
	}

	if err := s.deployAPI.CancelWorkflowRun(ctx, matchedRepo.Repo, runID); err != nil {
		writeError(w, http.StatusBadGateway, err.Error())
		return
	}
	s.invalidateDeployCache(id)
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleSendDeploymentFailureLogs(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	runID, err := strconv.ParseInt(r.PathValue("runId"), 10, 64)
	if err != nil || runID <= 0 {
		writeError(w, http.StatusBadRequest, "invalid runId")
		return
	}

	var in struct {
		Repo         string `json:"repo"`
		Prompt       string `json:"prompt"`
		Provider     string `json:"provider,omitempty"`
		WorkflowPath string `json:"workflowPath,omitempty"`
		BuildNumber  int64  `json:"buildNumber,omitempty"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	matchedRepo, owned := s.validateAgentRepo(ctx, agent, in.Repo)
	if !owned {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("repository %q is not attached to this session", in.Repo))
		return
	}

	displayNum := runID
	if in.BuildNumber > 0 {
		displayNum = in.BuildNumber
	}

	prompt := strings.TrimSpace(in.Prompt)
	if prompt == "" {
		if strings.EqualFold(strings.TrimSpace(in.Provider), "jenkins") {
			if in.BuildNumber <= 0 {
				writeError(w, http.StatusBadRequest, "buildNumber must be positive to fetch Jenkins logs")
				return
			}
			_, jobPath, allowed := s.resolveAllowedJenkinsJob(matchedRepo.Repo, in.WorkflowPath)
			if !allowed {
				writeError(w, http.StatusBadRequest, fmt.Sprintf("Jenkins job %q is not mapped for repository %q", in.WorkflowPath, matchedRepo.Repo))
				return
			}
			client, _, err := s.activeJenkinsClient()
			if err != nil {
				writeError(w, http.StatusBadRequest, s.vault.Redact(err.Error()))
				return
			}
			logs, logErr := client.FetchConsoleTail(ctx, jobPath, in.BuildNumber, 150)
			if logErr != nil {
				writeError(w, http.StatusBadGateway, s.vault.Redact(logErr.Error()))
				return
			}
			logs = s.vault.Redact(logs)
			if logs != "" {
				prompt = fmt.Sprintf("Investigate failed Jenkins build #%d for %s (%s):\n\nFailed log excerpt:\n%s\n\nLocate the root cause and fix it.", in.BuildNumber, matchedRepo.Repo, jobPath, logs)
			} else {
				prompt = fmt.Sprintf("Investigate failed Jenkins build #%d for %s (%s) and locate the root cause.", in.BuildNumber, matchedRepo.Repo, jobPath)
			}
		} else {
			logs, logErr := s.deployAPI.FetchRunFailedLogs(ctx, matchedRepo.Repo, runID)
			if logErr != nil {
				writeError(w, http.StatusBadGateway, logErr.Error())
				return
			}
			logs = s.vault.Redact(logs)
			if logs != "" {
				prompt = fmt.Sprintf("Investigate failed GitHub deployment run #%d for %s:\n\nFailed log excerpt:\n%s\n\nLocate the root cause and fix it.", runID, matchedRepo.Repo, logs)
			} else {
				prompt = fmt.Sprintf("Investigate failed GitHub deployment run #%d for %s and locate the root cause.", runID, matchedRepo.Repo)
			}
		}
	} else {
		prompt = s.vault.Redact(prompt)
	}

	injected := s.term.SubmitPrompt(id, prompt) == nil
	if injected {
		status := model.AgentStatusWorking
		detail := fmt.Sprintf("Investigating failed deploy #%d", displayNum)
		if updated, err := s.store.UpdateAgent(id, model.UpdateAgentInput{
			Status:       &status,
			StatusDetail: &detail,
		}); err == nil {
			s.broker.Publish(events.Event{
				Type:    "agent.updated",
				AgentID: id,
				Payload: updated,
			})
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"injected": injected,
	})
}

func prCacheKey(reqs []github.RepoDeploymentsRequest, agent model.Agent) string {
	var b strings.Builder
	b.WriteString(touchedReposKey(agent.TouchedRepos))
	for _, req := range reqs {
		b.WriteByte('|')
		b.WriteString(req.Repo)
		b.WriteByte('@')
		b.WriteString(req.CurrentBranch)
	}
	return b.String()
}

func (s *Server) invalidatePRCache(agentID string) {
	s.prMu.Lock()
	delete(s.prCache, agentID)
	s.prMu.Unlock()
}

func (s *Server) resolvePRRepos(ctx context.Context, agent model.Agent) []github.RepoDeploymentsRequest {
	reqs := s.deployAPI.ResolveRepos(ctx, agent)
	if _, isDefault := s.deployAPI.(defaultDeployClient); !isDefault {
		return reqs
	}

	seen := make(map[string]struct{}, len(reqs))
	for _, r := range reqs {
		seen[strings.ToLower(r.Repo)+"@"+strings.ToLower(r.CurrentBranch)] = struct{}{}
	}
	for _, tgt := range agent.Targets {
		if tgt.Kind == model.TargetKindFolder || strings.TrimSpace(tgt.Path) == "" {
			continue
		}
		cleanRoot := filepath.Clean(model.ExpandHome(tgt.Path))
		repo, curBranch, defBranch, ok := git.ResolveGitHubRepo(ctx, cleanRoot)
		if !ok {
			continue
		}
		if curBranch == "" {
			curBranch = strings.TrimSpace(tgt.Branch)
		}
		if defBranch == "" {
			defBranch = strings.TrimSpace(tgt.BaseBranch)
		}
		key := strings.ToLower(repo) + "@" + strings.ToLower(curBranch)
		if _, dup := seen[key]; dup {
			continue
		}
		seen[key] = struct{}{}
		name := tgt.Name
		if name == "" {
			name = filepath.Base(cleanRoot)
		}
		reqs = append(reqs, github.RepoDeploymentsRequest{
			TargetID:      tgt.ID,
			TargetName:    name,
			RepoRoot:      cleanRoot,
			Repo:          repo,
			CurrentBranch: curBranch,
			DefaultBranch: defBranch,
		})
	}
	return reqs
}

func (s *Server) fetchLiveAgentPRs(ctx context.Context, agent model.Agent, refresh bool) ([]model.PullRequest, bool, error) {
	reqs := s.resolvePRRepos(ctx, agent)
	if len(reqs) == 0 {
		return nil, false, nil
	}

	key := prCacheKey(reqs, agent)
	if !refresh {
		s.prMu.Lock()
		cached, exists := s.prCache[agent.ID]
		if exists && cached.key == key && time.Since(cached.at) < prCacheTTL {
			s.prMu.Unlock()
			return cached.prs, true, nil
		}
		s.prMu.Unlock()
	}

	results := make([][]model.PullRequest, len(reqs))
	errs := make([]error, len(reqs))
	var wg sync.WaitGroup
	for i, req := range reqs {
		wg.Add(1)
		go func(idx int, item github.RepoDeploymentsRequest) {
			defer wg.Done()
			results[idx], errs[idx] = s.deployAPI.FetchBranchPullRequests(ctx, item)
		}(i, req)
	}
	wg.Wait()

	prs := make([]model.PullRequest, 0)
	var firstErr error
	anyOK := false
	for i, err := range errs {
		if err != nil {
			if firstErr == nil {
				firstErr = err
			}
			continue
		}
		anyOK = true
		prs = append(prs, results[i]...)
	}
	if !anyOK && firstErr != nil {
		return nil, true, firstErr
	}

	s.prMu.Lock()
	s.prCache[agent.ID] = prCacheEntry{
		prs: prs,
		key: key,
		at:  time.Now(),
	}
	s.prMu.Unlock()

	return prs, true, nil
}

func (s *Server) refreshAgentPRs(agentID string) {
	agent, ok := s.store.GetAgent(agentID)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()

	prs, hasRepos, err := s.fetchLiveAgentPRs(ctx, agent, true)
	if err != nil || !hasRepos {
		return
	}
	s.broker.Publish(events.Event{
		Type:    "prs.updated",
		AgentID: agentID,
		Payload: prs,
	})
}

func (s *Server) handleGetPRs(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	stored, err := s.store.GetPRs(id)
	if err != nil {
		writeStoreError(w, err)
		return
	}

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	refresh := r.URL.Query().Get("refresh") == "1"
	live, hasRepos, liveErr := s.fetchLiveAgentPRs(ctx, agent, refresh)
	if !hasRepos {
		writeJSON(w, http.StatusOK, stored)
		return
	}
	if liveErr != nil {
		if len(stored) > 0 {
			writeJSON(w, http.StatusOK, stored)
			return
		}
		writeError(w, http.StatusBadGateway, liveErr.Error())
		return
	}
	if len(live) == 0 && len(stored) > 0 {
		writeJSON(w, http.StatusOK, stored)
		return
	}
	writeJSON(w, http.StatusOK, live)
}
