package github

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"testing"
)

func TestNormalizePRPath(t *testing.T) {
	cases := []struct {
		repo string
		in   string
		want string
	}{
		{"acme/restapi", "./utils/logger.js", "utils/logger.js"},
		{"acme/cp-junomoney-restapi", "cp-junomoney-restapi/src/index.js", "src/index.js"},
		{"acme/web", "/src/App.tsx", "src/App.tsx"},
		{"", "internal/store/store.go", "internal/store/store.go"},
	}
	for _, tc := range cases {
		if got := NormalizePRPath(tc.repo, tc.in); got != tc.want {
			t.Errorf("NormalizePRPath(%q, %q) = %q, want %q", tc.repo, tc.in, got, tc.want)
		}
	}
}

func TestPostInlineAndBatchPRReviewPayloads(t *testing.T) {
	orig := runGH
	defer func() { runGH = orig }()

	var calls [][]string
	var payloads []map[string]any
	runGH = func(_ context.Context, stdin []byte, args ...string) ([]byte, error) {
		calls = append(calls, args)
		if len(stdin) > 0 {
			var m map[string]any
			if err := json.Unmarshal(stdin, &m); err != nil {
				t.Fatalf("unmarshal stdin: %v", err)
			}
			payloads = append(payloads, m)
		}
		if len(args) >= 2 && strings.Contains(args[1], "--jq") || (len(args) >= 4 && args[2] == "--jq") {
			return []byte("deadbeef1234\n"), nil
		}
		if len(args) >= 4 && strings.HasSuffix(args[3], "/comments") {
			return []byte(`{"id":9001,"html_url":"https://github.com/acme/api/pull/42#discussion_r9001"}`), nil
		}
		return []byte(`{"id":7002,"html_url":"https://github.com/acme/api/pull/42#pullrequestreview-7002","state":"PENDING"}`), nil
	}

	res, err := PostInlinePRComment(context.Background(), InlineCommentInput{
		Repo:      "acme/api",
		PRNumber:  42,
		Path:      "api/internal/auth.go",
		Line:      24,
		StartLine: 20,
		Side:      "RIGHT",
		Body:      "Check nil token before dereference.",
	})
	if err != nil {
		t.Fatalf("PostInlinePRComment: %v", err)
	}
	if res.ID != 9001 || !strings.Contains(res.URL, "discussion_r9001") {
		t.Fatalf("unexpected inline result: %+v", res)
	}
	if len(payloads) != 1 || payloads[0]["path"] != "internal/auth.go" || payloads[0]["start_line"] != float64(20) {
		t.Fatalf("unexpected inline payload: %+v", payloads)
	}

	// Batch PENDING omits "event" so GitHub creates a draft review.
	batchRes, err := PostPRReview(context.Background(), BatchReviewInput{
		Repo:      "acme/api",
		PRNumber:  42,
		CommitSHA: "deadbeef1234",
		Event:     "PENDING",
		Comments: []ReviewCommentDraft{
			{Path: "internal/auth.go", Line: 10, Body: "Missing guard"},
		},
	})
	if err != nil {
		t.Fatalf("PostPRReview PENDING: %v", err)
	}
	if batchRes.ID != 7002 || batchRes.State != "PENDING" {
		t.Fatalf("unexpected batchRes: %+v", batchRes)
	}
	if _, hasEvent := payloads[1]["event"]; hasEvent {
		t.Fatalf("expected PENDING review payload to omit event field, got %+v", payloads[1])
	}

	// Batch COMMENT sets "event": "COMMENT".
	_, err = PostPRReview(context.Background(), BatchReviewInput{
		Repo:      "acme/api",
		PRNumber:  42,
		CommitSHA: "deadbeef1234",
		Event:     "COMMENT",
		Comments: []ReviewCommentDraft{
			{Path: "internal/auth.go", Line: 10, Body: "Missing guard"},
		},
	})
	if err != nil {
		t.Fatalf("PostPRReview COMMENT: %v", err)
	}
	if payloads[2]["event"] != "COMMENT" {
		t.Fatalf("expected COMMENT event, got %+v", payloads[2]["event"])
	}
}

func TestClassifyGHErrorsAndGeneralFallback(t *testing.T) {
	orig := runGH
	defer func() { runGH = orig }()

	runGH = func(_ context.Context, _ []byte, _ ...string) ([]byte, error) {
		return nil, errors.New("exit status 1: gh: Unprocessable Entity (HTTP 422): line must be part of the diff")
	}
	_, err := PostInlinePRComment(context.Background(), InlineCommentInput{
		Repo:      "acme/api",
		PRNumber:  42,
		CommitSHA: "sha1",
		Path:      "main.go",
		Line:      10,
		Body:      "Note",
	})
	if !errors.Is(err, ErrLineNotInDiff) {
		t.Fatalf("expected ErrLineNotInDiff, got %v", err)
	}

	runGH = func(_ context.Context, _ []byte, _ ...string) ([]byte, error) {
		return nil, errors.New("exit status 1: gh: Resource not accessible by integration (HTTP 403)")
	}
	_, err = ResolvePRHeadSHA(context.Background(), "acme/api", 42)
	if !errors.Is(err, ErrAuthOrNotFound) {
		t.Fatalf("expected ErrAuthOrNotFound, got %v", err)
	}

	var gotEndpoint string
	runGH = func(_ context.Context, _ []byte, args ...string) ([]byte, error) {
		gotEndpoint = args[3]
		return []byte(`{"id":55,"html_url":"https://github.com/acme/api/pull/42#issuecomment-55"}`), nil
	}
	fb, err := PostGeneralPRComment(context.Background(), "acme/api", 42, "`main.go:10` issue")
	if err != nil {
		t.Fatalf("PostGeneralPRComment: %v", err)
	}
	if gotEndpoint != "repos/acme/api/issues/42/comments" || fb.ID != 55 {
		t.Fatalf("unexpected general comment result: endpoint=%q res=%+v", gotEndpoint, fb)
	}
}
