package store

import (
	"time"

	"harbor/internal/model"
)

func intPtr(v int) *int {
	return &v
}

// SeedDemoIfEmpty populates realistic sample sessions so the UI can be exercised
// immediately before PTY and git diff integrations are wired in Bricks 4 and 6.
func (s *Store) SeedDemoIfEmpty() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if len(s.snap.Agents) > 0 {
		return nil
	}

	now := time.Now().UTC().Truncate(time.Millisecond)
	authTs := now.Format(agentTimestampLayout)
	diffTs := now.Add(-2 * time.Minute).Format(agentTimestampLayout)

	s.snap.Agents = []model.Agent{
		{
			ID:           "agent-auth-refresh",
			Name:         "auth-refresh",
			Cwd:          "/Users/dev/work/.harbor/worktrees/api-server-auth",
			Status:       model.AgentStatusIdle,
			StatusDetail: "3 files changed · 1 open plan question",
			UpdatedAt:    authTs,
			LastUsedAt:   authTs,
			Targets: []model.WorkspaceTarget{
				{
					ID:           "tgt-api-server",
					Name:         "api-server",
					Path:         "/Users/dev/work/.harbor/worktrees/api-server-auth",
					Kind:         model.TargetKindWorktree,
					Branch:       "agent/auth-refresh",
					BaseBranch:   "main",
					Additions:    28,
					Deletions:    8,
					FilesChanged: 2,
					PRNumber:     intPtr(412),
				},
				{
					ID:           "tgt-web-app",
					Name:         "web-app",
					Path:         "/Users/dev/work/web-app",
					Kind:         model.TargetKindRepo,
					Branch:       "feat/auth-refresh-ui",
					BaseBranch:   "main",
					Additions:    14,
					Deletions:    4,
					FilesChanged: 1,
					PRNumber:     intPtr(89),
				},
			},
		},
		{
			ID:           "agent-diff-parser",
			Name:         "diff-parser",
			Cwd:          "/Users/dev/work/.harbor/worktrees/harbor-diff",
			Status:       model.AgentStatusNeedsAttention,
			StatusDetail: "Waiting for permission: run `go test ./internal/git/...`",
			UpdatedAt:    diffTs,
			LastUsedAt:   diffTs,
			Targets: []model.WorkspaceTarget{
				{
					ID:           "tgt-harbor-diff",
					Name:         "harbor",
					Path:         "/Users/dev/work/.harbor/worktrees/harbor-diff",
					Kind:         model.TargetKindWorktree,
					Branch:       "agent/diff-parser",
					BaseBranch:   "main",
					Additions:    42,
					Deletions:    0,
					FilesChanged: 1,
				},
				{
					ID:   "tgt-design-docs",
					Name: "design-docs",
					Path: "/Users/dev/notes/harbor-specs",
					Kind: model.TargetKindFolder,
				},
			},
		},
	}

	s.snap.Diffs["agent-auth-refresh"] = map[model.DiffMode][]model.DiffFile{
		model.DiffModeWorking: {
			{
				TargetID:     "tgt-api-server",
				TargetName:   "api-server",
				TargetBranch: "agent/auth-refresh",
				Path:         "internal/auth/refresh.go",
				Status:       "modified",
				Additions:    14,
				Deletions:    5,
				Hunks: []model.DiffHunk{
					{
						Header:   "@@ -38,12 +38,21 @@ func (s *Service) RefreshToken(ctx context.Context, token string) (*TokenPair, error) {",
						OldStart: 38,
						OldLines: 12,
						NewStart: 38,
						NewLines: 21,
						Lines: []model.DiffLine{
							{Type: "context", OldLine: intPtr(38), NewLine: intPtr(38), Content: "func (s *Service) RefreshToken(ctx context.Context, token string) (*TokenPair, error) {"},
							{Type: "del", OldLine: intPtr(39), Content: "\tpair, err := s.exchangeToken(ctx, token)"},
							{Type: "del", OldLine: intPtr(40), Content: "\tif err != nil {"},
							{Type: "del", OldLine: intPtr(41), Content: "\t\treturn nil, err"},
							{Type: "del", OldLine: intPtr(42), Content: "\t}"},
							{Type: "del", OldLine: intPtr(43), Content: "\treturn pair, nil"},
							{Type: "add", NewLine: intPtr(39), Content: "\tres, err, _ := s.sf.Do(tokenHash(token), func() (any, error) {"},
							{Type: "add", NewLine: intPtr(40), Content: "\t\t// Detach cancellation so one cancelled tab does not abort peers"},
							{Type: "add", NewLine: intPtr(41), Content: "\t\tbgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)"},
							{Type: "add", NewLine: intPtr(42), Content: "\t\tdefer cancel()"},
							{Type: "add", NewLine: intPtr(43), Content: "\t\treturn s.exchangeToken(bgCtx, token)"},
							{Type: "add", NewLine: intPtr(44), Content: "\t})"},
							{Type: "add", NewLine: intPtr(45), Content: "\tif err != nil {"},
							{Type: "add", NewLine: intPtr(46), Content: "\t\treturn nil, fmt.Errorf(\"refresh token exchange: %w\", err)"},
							{Type: "add", NewLine: intPtr(47), Content: "\t}"},
							{Type: "add", NewLine: intPtr(48), Content: "\treturn res.(*TokenPair), nil"},
							{Type: "context", OldLine: intPtr(44), NewLine: intPtr(49), Content: "}"},
						},
					},
				},
			},
			{
				TargetID:     "tgt-web-app",
				TargetName:   "web-app",
				TargetBranch: "feat/auth-refresh-ui",
				Path:         "src/auth/client.ts",
				Status:       "modified",
				Additions:    14,
				Deletions:    4,
				Hunks: []model.DiffHunk{
					{
						Header:   "@@ -18,6 +18,14 @@ export async function ensureFreshSession(): Promise<string> {",
						OldStart: 18,
						OldLines: 6,
						NewStart: 18,
						NewLines: 14,
						Lines: []model.DiffLine{
							{Type: "context", OldLine: intPtr(18), NewLine: intPtr(18), Content: "export async function ensureFreshSession(): Promise<string> {"},
							{Type: "del", OldLine: intPtr(19), Content: "  return postRefresh();"},
							{Type: "add", NewLine: intPtr(19), Content: "  if (!refreshPromise) {"},
							{Type: "add", NewLine: intPtr(20), Content: "    refreshPromise = postRefresh().finally(() => {"},
							{Type: "add", NewLine: intPtr(21), Content: "      refreshPromise = null;"},
							{Type: "add", NewLine: intPtr(22), Content: "    });"},
							{Type: "add", NewLine: intPtr(23), Content: "  }"},
							{Type: "add", NewLine: intPtr(24), Content: "  return refreshPromise;"},
							{Type: "context", OldLine: intPtr(20), NewLine: intPtr(25), Content: "}"},
						},
					},
				},
			},
		},
		model.DiffModeBranch: {},
	}
	s.snap.Diffs["agent-auth-refresh"][model.DiffModeBranch] = cloneDiffFiles(
		s.snap.Diffs["agent-auth-refresh"][model.DiffModeWorking],
	)

	s.snap.Plans["agent-auth-refresh"] = &model.AgentPlan{
		ID:      "plan-auth-refresh",
		AgentID: "agent-auth-refresh",
		Title:   "Single-flight token rotation & 401 replay",
		Summary: "Serialize concurrent refresh calls on both backend and browser client so rotating tokens do not invalidate parallel tab requests.",
		Version: 1,
		Status:  model.PlanStatusDraft,
		Questions: []string{
			"When refresh reuse is detected, should we revoke only the active device family or all active sessions for the user?",
		},
		Risks: []string{
			"Without a per-user mutex in RefreshHandler, two concurrent requests can trigger false-positive reuse revocation.",
			"Replaying queued 401 requests in web-app must bypass the interceptor to avoid infinite retry loops.",
		},
		Steps: []model.PlanStep{
			{
				ID:     "step-1",
				Title:  "Enforce single-flight rotation in RefreshToken",
				Detail: "Coalesce concurrent refresh requests per token hash inside Service.RefreshToken.",
				Files: []model.PlanStepFile{
					{TargetName: "api-server", FilePath: "internal/auth/refresh.go", LineNumber: intPtr(39)},
				},
				Status: "done",
			},
			{
				ID:     "step-2",
				Title:  "Add single-flight refresh lock in browser auth client",
				Detail: "Share one in-flight refresh Promise across concurrent 401 responses.",
				Files: []model.PlanStepFile{
					{TargetName: "web-app", FilePath: "src/auth/client.ts", LineNumber: intPtr(19)},
				},
				Status: "in_progress",
			},
			{
				ID:     "step-3",
				Title:  "Run race tests across concurrent callers",
				Detail: "Execute go test -race ./internal/auth/... and verify multi-tab replay.",
				Status: "pending",
			},
		},
		UpdatedAt: "just now",
	}

	s.snap.Issues["agent-auth-refresh"] = []model.ReviewIssue{
		{
			ID:         "iss-auth-1",
			AgentID:    "agent-auth-refresh",
			TargetID:   "tgt-api-server",
			TargetName: "api-server",
			FilePath:   "internal/auth/refresh.go",
			LineNumber: 41,
			Severity:   model.SeverityHigh,
			Category:   "race",
			Title:      "Detached context outlives revoked token & caches transient 5xx",
			Detail:     "Using context.WithoutCancel keeps the upstream call alive even when all tabs close, and singleflight shares transient 5xx failures across callers.",
			Suggestion: "bgCtx, cancel := context.WithTimeout(ctx, 10*time.Second); defer cancel()",
			Status:     model.IssueStatusOpen,
			CreatedAt:  "just now",
		},
	}

	s.snap.PRs["agent-auth-refresh"] = []model.PullRequest{
		{
			TargetID:     "tgt-api-server",
			TargetName:   "api-server",
			TargetBranch: "agent/auth-refresh",
			Number:       412,
			Title:        "auth: coalesce concurrent token refreshes with singleflight",
			URL:          "https://github.com/example/api-server/pull/412",
			State:        "open",
			Checks: []model.CICheck{
				{Name: "go test -race", Status: "pass", Duration: "42s"},
				{Name: "golangci-lint", Status: "pass", Duration: "18s"},
			},
			Threads: []model.PRThread{
				{
					ID:          "thr-412-1",
					Author:      "maya",
					FilePath:    "internal/auth/refresh.go",
					LineNumber:  41,
					Body:        "Should we guard ContextWithoutCancel with a bounded deadline metric so hung upstream auth calls don't stall Waiters?",
					CodeSnippet: "bgCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)",
					Resolved:    false,
					CreatedAt:   "12m ago",
				},
			},
		},
	}

	return s.saveLocked()
}
