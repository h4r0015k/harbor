package server

import (
	"context"
	"net/http"
	"slices"
	"strings"
	"time"

	"harbor/internal/github"
	"harbor/internal/model"
)

const statsCacheTTL = 2 * time.Minute

type statsCacheEntry struct {
	data      github.GlobalStatsResult
	fetchedAt time.Time
}

func linkPRsToAgents(prs []model.GlobalPRSummary, agents []model.Agent) []model.GlobalPRSummary {
	if len(prs) == 0 {
		return []model.GlobalPRSummary{}
	}
	out := slices.Clone(prs)
	for i := range out {
		repoName := out[i].Repo
		if idx := strings.LastIndex(repoName, "/"); idx != -1 {
			repoName = repoName[idx+1:]
		}
		repoName = strings.ToLower(strings.TrimSpace(repoName))
		branch := strings.TrimSpace(out[i].HeadBranch)

		for _, ag := range agents {
			if ag.Archived {
				continue
			}
			matched := false
			for _, tgt := range ag.Targets {
				if tgt.PRNumber != nil && *tgt.PRNumber == out[i].Number &&
					(repoName == "" || strings.EqualFold(strings.TrimSpace(tgt.Name), repoName)) {
					matched = true
					break
				}
				if branch != "" && strings.TrimSpace(tgt.Branch) == branch {
					matched = true
					break
				}
			}
			if matched {
				out[i].LinkedAgentID = ag.ID
				out[i].LinkedAgentName = ag.Name
				break
			}
		}
	}
	return out
}

func (s *Server) handleGetStats(w http.ResponseWriter, r *http.Request) {
	now := time.Now()
	forceRefresh := r.URL.Query().Get("refresh") == "1"

	var ghRes github.GlobalStatsResult
	hasGH := false

	s.statsMu.Lock()
	if !forceRefresh && !s.statsCache.fetchedAt.IsZero() && now.Sub(s.statsCache.fetchedAt) < statsCacheTTL {
		ghRes = s.statsCache.data
		hasGH = true
	}
	s.statsMu.Unlock()

	var githubError string
	if !hasGH && s.statsFetcher != nil {
		ctx, cancel := context.WithTimeout(r.Context(), 12*time.Second)
		fetched, err := s.statsFetcher(ctx, now)
		cancel()
		if err != nil {
			githubError = err.Error()
		} else {
			ghRes = fetched
			s.statsMu.Lock()
			s.statsCache = statsCacheEntry{
				data:      fetched,
				fetchedAt: now,
			}
			s.statsMu.Unlock()
		}
	}

	agents := s.store.ListAgents()
	plansApproved, testsPassed, commentsPosted, deploysTriggered, sessionsStarted := s.store.TodayActivityCounts(now)

	resp := model.GlobalStats{
		ViewerLogin: ghRes.ViewerLogin,
		GeneratedAt: now.Format(time.RFC3339),
		GitHubError: githubError,
		Today: model.TodayStats{
			Date:             now.Format("Mon, Jan 2"),
			PRsOpened:        ghRes.OpenedToday,
			PRsMerged:        ghRes.MergedTodayCount,
			PRsReviewed:      ghRes.ReviewedTodayCount,
			PlansApproved:    plansApproved,
			TestsPassed:      testsPassed,
			CommentsPosted:   commentsPosted,
			DeploysTriggered: deploysTriggered,
			SessionsStarted:  sessionsStarted,
		},
		Workspace:       s.store.ComputeWorkspaceStats(),
		OpenPRs:         linkPRsToAgents(ghRes.OpenPRs, agents),
		ReviewRequested: linkPRsToAgents(ghRes.ReviewRequested, agents),
		MergedToday:     linkPRsToAgents(ghRes.MergedToday, agents),
		ReviewedToday:   linkPRsToAgents(ghRes.ReviewedToday, agents),
	}
	writeJSON(w, http.StatusOK, resp)
}
