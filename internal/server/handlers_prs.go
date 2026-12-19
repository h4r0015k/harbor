package server

import (
	"context"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"harbor/internal/events"
	"harbor/internal/git"
	"harbor/internal/github"
	"harbor/internal/model"
)

const prCacheTTL = 30 * time.Second

type prCacheEntry struct {
	prs []model.PullRequest
	key string
	at  time.Time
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
