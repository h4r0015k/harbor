package github

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"harbor/internal/model"
)

const globalStatsGraphQLQuery = `
query(
  $openQ: String!,
  $reviewReqQ: String!,
  $openedTodayQ: String!,
  $mergedTodayQ: String!,
  $reviewedTodayQ: String!
) {
  viewer { login }
  openPRs: search(query: $openQ, type: ISSUE, first: 25) {
    nodes { ...PRSummary }
  }
  reviewRequested: search(query: $reviewReqQ, type: ISSUE, first: 25) {
    nodes { ...PRSummary }
  }
  openedToday: search(query: $openedTodayQ, type: ISSUE, first: 1) {
    issueCount
  }
  mergedToday: search(query: $mergedTodayQ, type: ISSUE, first: 20) {
    issueCount
    nodes { ...PRSummary }
  }
  reviewedToday: search(query: $reviewedTodayQ, type: ISSUE, first: 20) {
    issueCount
    nodes { ...PRSummary }
  }
}

fragment PRSummary on PullRequest {
  number
  title
  url
  state
  isDraft
  headRefName
  additions
  deletions
  createdAt
  updatedAt
  mergedAt
  reviewDecision
  repository { nameWithOwner }
  author { login }
  latestOpinionatedReviews(first: 15) {
    nodes {
      author { login }
      state
    }
  }
  commits(last: 1) {
    nodes {
      commit {
        statusCheckRollup { state }
      }
    }
  }
  reviewThreads(first: 40) {
    nodes { isResolved }
  }
}
`

type GlobalStatsResult struct {
	ViewerLogin        string
	OpenedToday        int
	MergedTodayCount   int
	ReviewedTodayCount int
	OpenPRs            []model.GlobalPRSummary
	ReviewRequested    []model.GlobalPRSummary
	MergedToday        []model.GlobalPRSummary
	ReviewedToday      []model.GlobalPRSummary
}

type ghGlobalPRNode struct {
	Number         int    `json:"number"`
	Title          string `json:"title"`
	URL            string `json:"url"`
	State          string `json:"state"`
	IsDraft        bool   `json:"isDraft"`
	HeadRefName    string `json:"headRefName"`
	Additions      int    `json:"additions"`
	Deletions      int    `json:"deletions"`
	CreatedAt      string `json:"createdAt"`
	UpdatedAt      string `json:"updatedAt"`
	MergedAt       string `json:"mergedAt"`
	ReviewDecision string `json:"reviewDecision"`
	Repository     struct {
		NameWithOwner string `json:"nameWithOwner"`
	} `json:"repository"`
	Author struct {
		Login string `json:"login"`
	} `json:"author"`
	LatestOpinionatedReviews struct {
		Nodes []struct {
			Author struct {
				Login string `json:"login"`
			} `json:"author"`
			State string `json:"state"`
		} `json:"nodes"`
	} `json:"latestOpinionatedReviews"`
	Commits struct {
		Nodes []struct {
			Commit struct {
				StatusCheckRollup *struct {
					State string `json:"state"`
				} `json:"statusCheckRollup"`
			} `json:"commit"`
		} `json:"nodes"`
	} `json:"commits"`
	ReviewThreads struct {
		Nodes []struct {
			IsResolved bool `json:"isResolved"`
		} `json:"nodes"`
	} `json:"reviewThreads"`
}

type ghSearchBucket struct {
	IssueCount int              `json:"issueCount"`
	Nodes      []ghGlobalPRNode `json:"nodes"`
}

type ghGlobalStatsResp struct {
	Data struct {
		Viewer struct {
			Login string `json:"login"`
		} `json:"viewer"`
		OpenPRs         ghSearchBucket `json:"openPRs"`
		ReviewRequested ghSearchBucket `json:"reviewRequested"`
		OpenedToday     ghSearchBucket `json:"openedToday"`
		MergedToday     ghSearchBucket `json:"mergedToday"`
		ReviewedToday   ghSearchBucket `json:"reviewedToday"`
	} `json:"data"`
}

func mapRollupChecksState(state string) string {
	switch strings.ToUpper(strings.TrimSpace(state)) {
	case "SUCCESS":
		return "passing"
	case "FAILURE", "ERROR":
		return "failing"
	case "PENDING", "EXPECTED":
		return "pending"
	default:
		return "none"
	}
}

func mapGlobalPRState(state string, isDraft bool) string {
	if isDraft && !strings.EqualFold(strings.TrimSpace(state), "MERGED") {
		return "draft"
	}
	switch strings.ToUpper(strings.TrimSpace(state)) {
	case "MERGED":
		return "merged"
	case "CLOSED":
		return "closed"
	default:
		return "open"
	}
}

func mapGlobalPRNodes(nodes []ghGlobalPRNode) []model.GlobalPRSummary {
	out := make([]model.GlobalPRSummary, 0, len(nodes))
	for _, n := range nodes {
		if n.Number <= 0 {
			continue
		}
		var approvals []string
		for _, rev := range n.LatestOpinionatedReviews.Nodes {
			if strings.EqualFold(strings.TrimSpace(rev.State), "APPROVED") && strings.TrimSpace(rev.Author.Login) != "" {
				approvals = append(approvals, strings.TrimSpace(rev.Author.Login))
			}
		}
		checksState := "none"
		if len(n.Commits.Nodes) > 0 && n.Commits.Nodes[0].Commit.StatusCheckRollup != nil {
			checksState = mapRollupChecksState(n.Commits.Nodes[0].Commit.StatusCheckRollup.State)
		}
		unresolved := 0
		for _, th := range n.ReviewThreads.Nodes {
			if !th.IsResolved {
				unresolved++
			}
		}
		pr := model.GlobalPRSummary{
			Repo:              strings.TrimSpace(n.Repository.NameWithOwner),
			Number:            n.Number,
			Title:             strings.TrimSpace(n.Title),
			URL:               strings.TrimSpace(n.URL),
			State:             mapGlobalPRState(n.State, n.IsDraft),
			HeadBranch:        strings.TrimSpace(n.HeadRefName),
			Author:            strings.TrimSpace(n.Author.Login),
			ReviewDecision:    strings.TrimSpace(n.ReviewDecision),
			Approvals:         approvals,
			ChecksState:       checksState,
			UnresolvedThreads: unresolved,
			Additions:         n.Additions,
			Deletions:         n.Deletions,
			UpdatedAt:         formatRelativeTime(n.UpdatedAt),
		}
		if n.CreatedAt != "" {
			pr.CreatedAt = formatRelativeTime(n.CreatedAt)
		}
		if n.MergedAt != "" {
			pr.MergedAt = formatRelativeTime(n.MergedAt)
		}
		out = append(out, pr)
	}
	return out
}

// FetchGlobalStats fetches global GitHub PR queues and today counts for the authenticated user via a single GraphQL query.
func FetchGlobalStats(ctx context.Context, now time.Time) (GlobalStatsResult, error) {
	todayISO := now.Format("2006-01-02")
	out, err := runGH(
		ctx,
		nil,
		"api", "graphql",
		"-f", "query="+globalStatsGraphQLQuery,
		"-f", "openQ=is:pr is:open author:@me sort:updated-desc",
		"-f", "reviewReqQ=is:pr is:open review-requested:@me sort:updated-desc",
		"-f", "openedTodayQ=is:pr author:@me created:>="+todayISO,
		"-f", "mergedTodayQ=is:pr is:merged author:@me merged:>="+todayISO+" sort:updated-desc",
		"-f", "reviewedTodayQ=is:pr reviewed-by:@me -author:@me updated:>="+todayISO+" sort:updated-desc",
	)
	if err != nil {
		return GlobalStatsResult{}, classifyGHError(err)
	}

	var parsed ghGlobalStatsResp
	if err := json.Unmarshal(out, &parsed); err != nil {
		return GlobalStatsResult{}, err
	}

	openPRs := mapGlobalPRNodes(parsed.Data.OpenPRs.Nodes)
	reviewReq := mapGlobalPRNodes(parsed.Data.ReviewRequested.Nodes)
	merged := mapGlobalPRNodes(parsed.Data.MergedToday.Nodes)
	reviewed := mapGlobalPRNodes(parsed.Data.ReviewedToday.Nodes)

	return GlobalStatsResult{
		ViewerLogin:        strings.TrimSpace(parsed.Data.Viewer.Login),
		OpenedToday:        parsed.Data.OpenedToday.IssueCount,
		MergedTodayCount:   parsed.Data.MergedToday.IssueCount,
		ReviewedTodayCount: parsed.Data.ReviewedToday.IssueCount,
		OpenPRs:            openPRs,
		ReviewRequested:    reviewReq,
		MergedToday:        merged,
		ReviewedToday:      reviewed,
	}, nil
}
