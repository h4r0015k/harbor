package github

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"harbor/internal/model"
)

const branchPRGraphQLQuery = `
query($owner: String!, $name: String!, $head: String!) {
  repository(owner: $owner, name: $name) {
    pullRequests(headRefName: $head, states: [OPEN, MERGED], first: 5, orderBy: {field: UPDATED_AT, direction: DESC}) {
      nodes {
        number
        title
        url
        state
        isDraft
        headRefName
        reviewDecision
        latestOpinionatedReviews(first: 20) {
          nodes {
            author { login }
            state
          }
        }
        commits(last: 1) {
          nodes {
            commit {
              statusCheckRollup {
                contexts(first: 30) {
                  nodes {
                    __typename
                    ... on CheckRun {
                      name
                      status
                      conclusion
                      startedAt
                      completedAt
                    }
                    ... on StatusContext {
                      context
                      state
                    }
                  }
                }
              }
            }
          }
        }
        comments(last: 30) {
          nodes {
            id
            author { login }
            body
            createdAt
            url
            isMinimized
          }
        }
        reviews(last: 20) {
          nodes {
            id
            author { login }
            body
            state
            submittedAt
            url
            isMinimized
          }
        }
        reviewThreads(first: 50) {
          nodes {
            id
            isResolved
            path
            line
            originalLine
            comments(first: 20) {
              totalCount
              nodes {
                id
                author { login }
                body
                diffHunk
                createdAt
                url
              }
            }
          }
        }
      }
    }
  }
}
`

type ghPRGraphQLResp struct {
	Data struct {
		Repository struct {
			PullRequests struct {
				Nodes []ghPRNode `json:"nodes"`
			} `json:"pullRequests"`
		} `json:"repository"`
	} `json:"data"`
}

type ghPRNode struct {
	Number                   int    `json:"number"`
	Title                    string `json:"title"`
	URL                      string `json:"url"`
	State                    string `json:"state"`
	IsDraft                  bool   `json:"isDraft"`
	HeadRefName              string `json:"headRefName"`
	ReviewDecision           string `json:"reviewDecision"`
	LatestOpinionatedReviews struct {
		Nodes []struct {
			Author *struct {
				Login string `json:"login"`
			} `json:"author"`
			State string `json:"state"`
		} `json:"nodes"`
	} `json:"latestOpinionatedReviews"`
	Commits struct {
		Nodes []struct {
			Commit struct {
				StatusCheckRollup *struct {
					Contexts struct {
						Nodes []struct {
							TypeName    string `json:"__typename"`
							Name        string `json:"name"`
							Status      string `json:"status"`
							Conclusion  string `json:"conclusion"`
							StartedAt   string `json:"startedAt"`
							CompletedAt string `json:"completedAt"`
							Context     string `json:"context"`
							State       string `json:"state"`
						} `json:"nodes"`
					} `json:"contexts"`
				} `json:"statusCheckRollup"`
			} `json:"commit"`
		} `json:"nodes"`
	} `json:"commits"`
	Comments struct {
		Nodes []struct {
			ID     string `json:"id"`
			Author *struct {
				Login string `json:"login"`
			} `json:"author"`
			Body        string `json:"body"`
			CreatedAt   string `json:"createdAt"`
			URL         string `json:"url"`
			IsMinimized bool   `json:"isMinimized"`
		} `json:"nodes"`
	} `json:"comments"`
	Reviews struct {
		Nodes []struct {
			ID     string `json:"id"`
			Author *struct {
				Login string `json:"login"`
			} `json:"author"`
			Body        string `json:"body"`
			State       string `json:"state"`
			SubmittedAt string `json:"submittedAt"`
			URL         string `json:"url"`
			IsMinimized bool   `json:"isMinimized"`
		} `json:"nodes"`
	} `json:"reviews"`
	ReviewThreads struct {
		Nodes []struct {
			ID           string `json:"id"`
			IsResolved   bool   `json:"isResolved"`
			Path         string `json:"path"`
			Line         int    `json:"line"`
			OriginalLine int    `json:"originalLine"`
			Comments     struct {
				TotalCount int `json:"totalCount"`
				Nodes      []struct {
					ID     string `json:"id"`
					Author *struct {
						Login string `json:"login"`
					} `json:"author"`
					Body      string `json:"body"`
					DiffHunk  string `json:"diffHunk"`
					CreatedAt string `json:"createdAt"`
					URL       string `json:"url"`
				} `json:"nodes"`
			} `json:"comments"`
		} `json:"nodes"`
	} `json:"reviewThreads"`
}

func isDefaultBranchName(branch, repoDefault string) bool {
	b := strings.TrimSpace(branch)
	if b == "" {
		return true
	}
	if repoDefault != "" && strings.EqualFold(b, strings.TrimSpace(repoDefault)) {
		return true
	}
	return strings.EqualFold(b, "main") || strings.EqualFold(b, "master")
}

func mapCheckRunStatus(status, conclusion string) string {
	if !strings.EqualFold(strings.TrimSpace(status), "COMPLETED") {
		return "pending"
	}
	switch strings.ToUpper(strings.TrimSpace(conclusion)) {
	case "SUCCESS", "NEUTRAL", "SKIPPED":
		return "pass"
	case "FAILURE", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "CANCELLED":
		return "fail"
	default:
		return "pending"
	}
}

func mapCommitStatusContext(state string) string {
	switch strings.ToUpper(strings.TrimSpace(state)) {
	case "SUCCESS":
		return "pass"
	case "FAILURE", "ERROR":
		return "fail"
	default:
		return "pending"
	}
}

func mapPRState(state string, isDraft bool) string {
	if isDraft {
		return "draft"
	}
	switch strings.ToUpper(strings.TrimSpace(state)) {
	case "MERGED":
		return "merged"
	default:
		return "open"
	}
}

func extractSnippetFromDiffHunk(hunk string) string {
	lines := strings.Split(strings.ReplaceAll(hunk, "\r\n", "\n"), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		line := lines[i]
		trimmed := strings.TrimSpace(line)
		if trimmed == "" || strings.HasPrefix(trimmed, "@@") {
			continue
		}
		if len(line) > 0 && (line[0] == '+' || line[0] == '-' || line[0] == ' ') {
			line = line[1:]
		}
		return strings.TrimRight(line, " \t")
	}
	return ""
}

// FetchBranchPullRequests fetches open/merged GitHub PRs matching req.CurrentBranch via `gh api graphql`.
func FetchBranchPullRequests(ctx context.Context, req RepoDeploymentsRequest) ([]model.PullRequest, error) {
	branch := strings.TrimSpace(req.CurrentBranch)
	if isDefaultBranchName(branch, req.DefaultBranch) {
		return []model.PullRequest{}, nil
	}
	repo := strings.TrimSpace(req.Repo)
	if err := validateRepoSlug(repo); err != nil {
		return nil, err
	}
	if err := validateSafeRef(branch); err != nil {
		return nil, err
	}

	parts := strings.SplitN(repo, "/", 2)
	owner, name := parts[0], parts[1]

	out, err := runGH(
		ctx,
		nil,
		"api", "graphql",
		"-F", "owner="+owner,
		"-F", "name="+name,
		"-F", "head="+branch,
		"-f", "query="+branchPRGraphQLQuery,
	)
	if err != nil {
		return nil, classifyDeployGHError(err)
	}

	var parsed ghPRGraphQLResp
	if err := json.Unmarshal(out, &parsed); err != nil {
		return nil, fmt.Errorf("parse GitHub pull requests response: %w", err)
	}

	nodes := parsed.Data.Repository.PullRequests.Nodes
	prs := make([]model.PullRequest, 0, len(nodes))
	for _, node := range nodes {
		checks := []model.CICheck{}
		if len(node.Commits.Nodes) > 0 && node.Commits.Nodes[0].Commit.StatusCheckRollup != nil {
			for _, ctxNode := range node.Commits.Nodes[0].Commit.StatusCheckRollup.Contexts.Nodes {
				switch ctxNode.TypeName {
				case "StatusContext":
					checks = append(checks, model.CICheck{
						Name:   ctxNode.Context,
						Status: mapCommitStatusContext(ctxNode.State),
					})
				default:
					checks = append(checks, model.CICheck{
						Name:     ctxNode.Name,
						Status:   mapCheckRunStatus(ctxNode.Status, ctxNode.Conclusion),
						Duration: formatDuration(ctxNode.StartedAt, ctxNode.CompletedAt),
					})
				}
			}
		}

		threads := []model.PRThread{}
		for _, th := range node.ReviewThreads.Nodes {
			if len(th.Comments.Nodes) == 0 {
				continue
			}
			c := th.Comments.Nodes[0]
			author := "reviewer"
			if c.Author != nil && strings.TrimSpace(c.Author.Login) != "" {
				author = c.Author.Login
			}
			lineNum := th.Line
			if lineNum <= 0 {
				lineNum = th.OriginalLine
			}
			createdAt := formatRelativeTime(c.CreatedAt)
			if createdAt == "" {
				createdAt = "recent"
			}
			var replies []model.PRThreadReply
			if len(th.Comments.Nodes) > 1 {
				replies = make([]model.PRThreadReply, 0, len(th.Comments.Nodes)-1)
				for _, rc := range th.Comments.Nodes[1:] {
					rAuthor := "reviewer"
					if rc.Author != nil && strings.TrimSpace(rc.Author.Login) != "" {
						rAuthor = rc.Author.Login
					}
					rCreatedAt := formatRelativeTime(rc.CreatedAt)
					if rCreatedAt == "" {
						rCreatedAt = "recent"
					}
					replies = append(replies, model.PRThreadReply{
						ID:        rc.ID,
						Author:    rAuthor,
						Body:      strings.TrimSpace(rc.Body),
						CreatedAt: rCreatedAt,
						URL:       strings.TrimSpace(rc.URL),
					})
				}
			}
			replyCount := len(replies)
			if th.Comments.TotalCount > 1 && th.Comments.TotalCount-1 > replyCount {
				replyCount = th.Comments.TotalCount - 1
			}
			threads = append(threads, model.PRThread{
				ID:          th.ID,
				Kind:        "inline",
				Author:      author,
				FilePath:    th.Path,
				LineNumber:  lineNum,
				Body:        strings.TrimSpace(c.Body),
				CodeSnippet: extractSnippetFromDiffHunk(c.DiffHunk),
				Resolved:    th.IsResolved,
				CreatedAt:   createdAt,
				URL:         strings.TrimSpace(c.URL),
				Replies:     replies,
				ReplyCount:  replyCount,
			})
		}

		for i, c := range node.Comments.Nodes {
			if c.IsMinimized {
				continue
			}
			body := strings.TrimSpace(c.Body)
			if body == "" {
				continue
			}
			author := "reviewer"
			if c.Author != nil && strings.TrimSpace(c.Author.Login) != "" {
				author = c.Author.Login
			}
			createdAt := formatRelativeTime(c.CreatedAt)
			if createdAt == "" {
				createdAt = "recent"
			}
			id := strings.TrimSpace(c.ID)
			if id == "" {
				id = fmt.Sprintf("pr-%d-comment-%d", node.Number, i)
			}
			threads = append(threads, model.PRThread{
				ID:        id,
				Kind:      "comment",
				Author:    author,
				Body:      body,
				Resolved:  false,
				CreatedAt: createdAt,
				URL:       strings.TrimSpace(c.URL),
			})
		}

		for i, rev := range node.Reviews.Nodes {
			if rev.IsMinimized {
				continue
			}
			body := strings.TrimSpace(rev.Body)
			if body == "" {
				continue
			}
			author := "reviewer"
			if rev.Author != nil && strings.TrimSpace(rev.Author.Login) != "" {
				author = rev.Author.Login
			}
			createdAt := formatRelativeTime(rev.SubmittedAt)
			if createdAt == "" {
				createdAt = "recent"
			}
			id := strings.TrimSpace(rev.ID)
			if id == "" {
				id = fmt.Sprintf("pr-%d-review-%d", node.Number, i)
			}
			threads = append(threads, model.PRThread{
				ID:          id,
				Kind:        "review",
				ReviewState: strings.ToLower(strings.TrimSpace(rev.State)),
				Author:      author,
				Body:        body,
				Resolved:    false,
				CreatedAt:   createdAt,
				URL:         strings.TrimSpace(rev.URL),
			})
		}

		approvedSeen := make(map[string]struct{})
		changesSeen := make(map[string]struct{})
		var approvedBy []string
		var changesRequestedBy []string
		for _, rev := range node.LatestOpinionatedReviews.Nodes {
			if rev.Author == nil {
				continue
			}
			login := strings.TrimSpace(rev.Author.Login)
			if login == "" {
				continue
			}
			key := strings.ToLower(login)
			switch strings.ToUpper(strings.TrimSpace(rev.State)) {
			case "APPROVED":
				if _, dup := approvedSeen[key]; !dup {
					approvedSeen[key] = struct{}{}
					approvedBy = append(approvedBy, login)
				}
			case "CHANGES_REQUESTED":
				if _, dup := changesSeen[key]; !dup {
					changesSeen[key] = struct{}{}
					changesRequestedBy = append(changesRequestedBy, login)
				}
			}
		}

		prs = append(prs, model.PullRequest{
			TargetID:           req.TargetID,
			TargetName:         req.TargetName,
			TargetBranch:       node.HeadRefName,
			Number:             node.Number,
			Title:              node.Title,
			URL:                node.URL,
			State:              mapPRState(node.State, node.IsDraft),
			ReviewDecision:     strings.ToLower(strings.TrimSpace(node.ReviewDecision)),
			ApprovedBy:         approvedBy,
			ChangesRequestedBy: changesRequestedBy,
			Checks:             checks,
			Threads:            threads,
		})
	}

	return prs, nil
}
