package server

import (
	"context"
	"fmt"
	"net/http"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"harbor/internal/git"
	"harbor/internal/github"
	"harbor/internal/model"
)

const deployCacheTTL = 30 * time.Second

type deployCacheEntry struct {
	repos      []model.RepoDeployments
	touchedKey string
	at         time.Time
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
	sort.SliceStable(dep.Runs, func(i, j int) bool {
		return dep.Runs[i].CreatedAtUnix > dep.Runs[j].CreatedAtUnix
	})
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
