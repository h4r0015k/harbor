package github

import (
	"context"
	"errors"
	"slices"
	"strings"
	"testing"
	"time"
)

func TestFetchGlobalStats(t *testing.T) {
	origRun := runGH
	t.Cleanup(func() { runGH = origRun })

	var capturedArgs []string
	runGH = func(_ context.Context, _ []byte, args ...string) ([]byte, error) {
		capturedArgs = slices.Clone(args)
		return []byte(`{
			"data": {
				"viewer": { "login": "h4r0015k" },
				"openPRs": {
					"nodes": [
						{
							"number": 412,
							"title": "Rotate refresh tokens",
							"url": "https://github.com/acme/api/pull/412",
							"state": "OPEN",
							"isDraft": false,
							"headRefName": "feat/auth-refresh",
							"additions": 64,
							"deletions": 15,
							"createdAt": "2026-12-07T08:00:00Z",
							"updatedAt": "2026-12-07T10:00:00Z",
							"reviewDecision": "APPROVED",
							"repository": { "nameWithOwner": "acme/api" },
							"author": { "login": "h4r0015k" },
							"latestOpinionatedReviews": {
								"nodes": [{ "author": { "login": "alice" }, "state": "APPROVED" }]
							},
							"commits": {
								"nodes": [{ "commit": { "statusCheckRollup": { "state": "SUCCESS" } } }]
							},
							"reviewThreads": {
								"nodes": [{ "isResolved": true }, { "isResolved": false }]
							}
						},
						{
							"number": 419,
							"title": "WIP rate limiter",
							"url": "https://github.com/acme/api/pull/419",
							"state": "OPEN",
							"isDraft": true,
							"headRefName": "feat/rl",
							"additions": 20,
							"deletions": 4,
							"updatedAt": "2026-12-07T09:00:00Z",
							"repository": { "nameWithOwner": "acme/api" },
							"author": { "login": "h4r0015k" },
							"commits": {
								"nodes": [{ "commit": { "statusCheckRollup": { "state": "FAILURE" } } }]
							}
						}
					]
				},
				"reviewRequested": {
					"nodes": [
						{
							"number": 500,
							"title": "Logout fix",
							"url": "https://github.com/acme/api/pull/500",
							"state": "OPEN",
							"isDraft": false,
							"headRefName": "fix/logout",
							"additions": 30,
							"deletions": 8,
							"updatedAt": "2026-12-07T09:30:00Z",
							"repository": { "nameWithOwner": "acme/api" },
							"author": { "login": "teammate" }
						}
					]
				},
				"openedToday": { "issueCount": 2 },
				"mergedToday": {
					"issueCount": 1,
					"nodes": [
						{
							"number": 410,
							"title": "Admin guard",
							"url": "https://github.com/acme/api/pull/410",
							"state": "MERGED",
							"isDraft": false,
							"headRefName": "fix/admin",
							"additions": 10,
							"deletions": 2,
							"updatedAt": "2026-12-07T07:00:00Z",
							"mergedAt": "2026-12-07T07:00:00Z",
							"repository": { "nameWithOwner": "acme/api" },
							"author": { "login": "h4r0015k" }
						}
					]
				},
				"reviewedToday": {
					"issueCount": 3,
					"nodes": []
				}
			}
		}`), nil
	}

	now := time.Date(2026, 12, 7, 16, 0, 0, 0, time.UTC)
	res, err := FetchGlobalStats(context.Background(), now)
	if err != nil {
		t.Fatalf("FetchGlobalStats error: %v", err)
	}

	joinedArgs := strings.Join(capturedArgs, " ")
	if !strings.Contains(joinedArgs, "merged:>=2026-12-07") || !strings.Contains(joinedArgs, "reviewed-by:@me") {
		t.Fatalf("expected date-scoped GraphQL search vars, got %v", capturedArgs)
	}
	if res.ViewerLogin != "h4r0015k" || res.OpenedToday != 2 || res.MergedTodayCount != 1 || res.ReviewedTodayCount != 3 {
		t.Fatalf("unexpected counts/viewer: %+v", res)
	}
	if len(res.OpenPRs) != 2 {
		t.Fatalf("expected 2 openPRs, got %d", len(res.OpenPRs))
	}
	if res.OpenPRs[0].ChecksState != "passing" || res.OpenPRs[0].UnresolvedThreads != 1 || len(res.OpenPRs[0].Approvals) != 1 {
		t.Fatalf("unexpected openPR[0]: %+v", res.OpenPRs[0])
	}
	if res.OpenPRs[1].State != "draft" || res.OpenPRs[1].ChecksState != "failing" {
		t.Fatalf("unexpected openPR[1]: %+v", res.OpenPRs[1])
	}
	if len(res.ReviewRequested) != 1 || res.ReviewRequested[0].Author != "teammate" {
		t.Fatalf("unexpected reviewRequested: %+v", res.ReviewRequested)
	}
	if len(res.MergedToday) != 1 || res.MergedToday[0].State != "merged" {
		t.Fatalf("unexpected mergedToday: %+v", res.MergedToday)
	}

	// Verify auth error classification.
	runGH = func(_ context.Context, _ []byte, _ ...string) ([]byte, error) {
		return nil, errors.New("not logged into any GitHub hosts")
	}
	_, err = FetchGlobalStats(context.Background(), now)
	if !errors.Is(err, ErrAuthOrNotFound) {
		t.Fatalf("expected ErrAuthOrNotFound, got %v", err)
	}
}
