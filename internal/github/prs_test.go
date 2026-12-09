package github

import (
	"context"
	"strings"
	"testing"
)

func TestFetchBranchPullRequestsSkipsDefaultBranch(t *testing.T) {
	orig := runGH
	defer func() { runGH = orig }()

	called := false
	runGH = func(_ context.Context, _ []byte, _ ...string) ([]byte, error) {
		called = true
		return nil, nil
	}

	for _, branch := range []string{"", "main", "master"} {
		prs, err := FetchBranchPullRequests(context.Background(), RepoDeploymentsRequest{
			TargetID:      "t1",
			TargetName:    "api",
			Repo:          "acme/api",
			DefaultBranch: "master",
			CurrentBranch: branch,
		})
		if err != nil {
			t.Fatalf("FetchBranchPullRequests(%q) err: %v", branch, err)
		}
		if len(prs) != 0 {
			t.Fatalf("expected 0 PRs on default branch %q, got %+v", branch, prs)
		}
	}
	if called {
		t.Fatalf("expected runGH not to be called for default branches")
	}
}

func TestFetchBranchPullRequestsMapping(t *testing.T) {
	orig := runGH
	defer func() { runGH = orig }()

	var capturedArgs []string
	runGH = func(_ context.Context, _ []byte, args ...string) ([]byte, error) {
		capturedArgs = args
		return []byte(`{
  "data": {
    "repository": {
      "pullRequests": {
        "nodes": [
          {
            "number": 1373,
            "title": "[JUNO-3410] Require admin auth",
            "url": "https://github.com/bigpicture-cryptonyte/cp-junomoney-restapi/pull/1373",
            "state": "OPEN",
            "isDraft": false,
            "headRefName": "fix-JUNO-3410-admin-route-guards",
            "reviewDecision": "APPROVED",
            "latestOpinionatedReviews": {
              "nodes": [
                { "author": { "login": "subodh-bigpicture" }, "state": "APPROVED" },
                { "author": { "login": "subodh-bigpicture" }, "state": "APPROVED" },
                { "author": { "login": "chetan" }, "state": "APPROVED" }
              ]
            },
            "commits": {
              "nodes": [
                {
                  "commit": {
                    "statusCheckRollup": {
                      "contexts": {
                        "nodes": [
                          {
                            "__typename": "CheckRun",
                            "name": "notify / notify",
                            "status": "COMPLETED",
                            "conclusion": "SUCCESS",
                            "startedAt": "2026-12-02T08:03:17Z",
                            "completedAt": "2026-12-02T08:03:21Z"
                          },
                          {
                            "__typename": "StatusContext",
                            "context": "ci/lint",
                            "state": "FAILURE"
                          }
                        ]
                      }
                    }
                  }
                }
              ]
            },
            "comments": {
              "nodes": [
                {
                  "id": "ic-1",
                  "author": { "login": "subodh-bigpicture" },
                  "body": "Three follow-up requests as a general comment.",
                  "createdAt": "2026-12-02T08:12:00Z",
                  "url": "https://github.com/bigpicture-cryptonyte/cp-junomoney-restapi/pull/1373#issuecomment-1",
                  "isMinimized": false
                },
                {
                  "id": "ic-hidden",
                  "author": { "login": "bot" },
                  "body": "Outdated hidden comment",
                  "createdAt": "2026-12-02T08:01:00Z",
                  "isMinimized": true
                }
              ]
            },
            "reviews": {
              "nodes": [
                {
                  "id": "rv-empty",
                  "author": { "login": "chetan" },
                  "body": "",
                  "state": "APPROVED",
                  "submittedAt": "2026-12-02T08:09:00Z"
                },
                {
                  "id": "rv-1",
                  "author": { "login": "subodh-bigpicture" },
                  "body": "Approved pending small cleanup",
                  "state": "APPROVED",
                  "submittedAt": "2026-12-02T08:15:00Z",
                  "url": "https://github.com/bigpicture-cryptonyte/cp-junomoney-restapi/pull/1373#pullrequestreview-1"
                }
              ]
            },
            "reviewThreads": {
              "nodes": [
                {
                  "id": "th-1",
                  "isResolved": false,
                  "path": "route.js",
                  "line": 387,
                  "originalLine": 387,
                  "comments": {
                    "totalCount": 2,
                    "nodes": [
                      {
                        "id": "c-1",
                        "author": { "login": "alice" },
                        "body": "Guard missing here",
                        "diffHunk": "@@ -385,2 +385,2 @@\n-oldLine()\n+newLine()",
                        "createdAt": "2026-12-02T08:05:00Z",
                        "url": "https://github.com/bigpicture-cryptonyte/cp-junomoney-restapi/pull/1373#discussion_r1"
                      },
                      {
                        "id": "c-2",
                        "author": { "login": "nikhil" },
                        "body": "Added guard and test case.",
                        "diffHunk": "",
                        "createdAt": "2026-12-02T08:10:00Z",
                        "url": "https://github.com/bigpicture-cryptonyte/cp-junomoney-restapi/pull/1373#discussion_r2"
                      }
                    ]
                  }
                },
                {
                  "id": "th-2",
                  "isResolved": true,
                  "path": "route.js",
                  "line": 100,
                  "originalLine": 100,
                  "comments": {
                    "nodes": [
                      {
                        "author": { "login": "bob" },
                        "body": "Resolved item",
                        "diffHunk": "",
                        "createdAt": "2026-12-02T08:00:00Z"
                      }
                    ]
                  }
                }
              ]
            }
          }
        ]
      }
    }
  }
}`), nil
	}

	prs, err := FetchBranchPullRequests(context.Background(), RepoDeploymentsRequest{
		TargetID:      "tgt-1",
		TargetName:    "restapi",
		Repo:          "bigpicture-cryptonyte/cp-junomoney-restapi",
		DefaultBranch: "master",
		CurrentBranch: "fix-JUNO-3410-admin-route-guards",
	})
	if err != nil {
		t.Fatalf("FetchBranchPullRequests: %v", err)
	}
	if !strings.Contains(strings.Join(capturedArgs, " "), "graphql") {
		t.Fatalf("expected graphql invocation, got %v", capturedArgs)
	}
	if len(prs) != 1 {
		t.Fatalf("len(prs) = %d, want 1", len(prs))
	}
	pr := prs[0]
	if pr.Number != 1373 || pr.State != "open" || pr.TargetBranch != "fix-JUNO-3410-admin-route-guards" {
		t.Fatalf("unexpected pr metadata: %+v", pr)
	}
	if pr.ReviewDecision != "approved" || len(pr.ApprovedBy) != 2 || pr.ApprovedBy[0] != "subodh-bigpicture" || pr.ApprovedBy[1] != "chetan" {
		t.Fatalf("unexpected approval metadata: decision=%q approvedBy=%+v", pr.ReviewDecision, pr.ApprovedBy)
	}
	if len(pr.Checks) != 2 || pr.Checks[0].Status != "pass" || pr.Checks[0].Duration != "4s" || pr.Checks[1].Status != "fail" {
		t.Fatalf("unexpected checks: %+v", pr.Checks)
	}
	if len(pr.Threads) != 4 || pr.Threads[0].Author != "alice" || pr.Threads[0].Kind != "inline" || pr.Threads[0].CodeSnippet != "newLine()" || pr.Threads[0].Resolved || !pr.Threads[1].Resolved {
		t.Fatalf("unexpected threads: %+v", pr.Threads)
	}
	if pr.Threads[0].URL != "https://github.com/bigpicture-cryptonyte/cp-junomoney-restapi/pull/1373#discussion_r1" {
		t.Fatalf("unexpected root thread URL: %q", pr.Threads[0].URL)
	}
	if pr.Threads[0].ReplyCount != 1 || len(pr.Threads[0].Replies) != 1 {
		t.Fatalf("expected 1 reply on thread[0], got count=%d replies=%+v", pr.Threads[0].ReplyCount, pr.Threads[0].Replies)
	}
	if r := pr.Threads[0].Replies[0]; r.ID != "c-2" || r.Author != "nikhil" || r.Body != "Added guard and test case." || r.URL == "" {
		t.Fatalf("unexpected thread[0] reply: %+v", r)
	}
	if gc := pr.Threads[2]; gc.ID != "ic-1" || gc.Kind != "comment" || gc.Author != "subodh-bigpicture" || gc.FilePath != "" || gc.LineNumber != 0 || gc.Resolved || !strings.Contains(gc.Body, "Three follow-up requests") {
		t.Fatalf("unexpected general comment: %+v", gc)
	}
	if rv := pr.Threads[3]; rv.ID != "rv-1" || rv.Kind != "review" || rv.ReviewState != "approved" || rv.Author != "subodh-bigpicture" || rv.Body != "Approved pending small cleanup" {
		t.Fatalf("unexpected review summary comment: %+v", rv)
	}
}
