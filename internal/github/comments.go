package github

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"path"
	"path/filepath"
	"strings"
)

var (
	// ErrLineNotInDiff indicates GitHub rejected an inline line/side anchor because the line is not part of the PR diff hunk.
	ErrLineNotInDiff = errors.New("line is not part of the PR diff")
	// ErrAuthOrNotFound indicates GitHub CLI authentication, permission, or PR lookup failure.
	ErrAuthOrNotFound = errors.New("github authentication or repository access error")
)

type ghRunner func(ctx context.Context, stdin []byte, args ...string) ([]byte, error)

var runGH ghRunner = defaultRunGH

func defaultRunGH(ctx context.Context, stdin []byte, args ...string) ([]byte, error) {
	cmd := exec.CommandContext(ctx, "gh", args...)
	if len(stdin) > 0 {
		cmd.Stdin = bytes.NewReader(stdin)
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout = &stdout
	cmd.Stderr = &stderr
	if err := cmd.Run(); err != nil {
		msg := strings.TrimSpace(stderr.String())
		if msg == "" {
			msg = strings.TrimSpace(stdout.String())
		}
		if msg == "" {
			return nil, err
		}
		return nil, fmt.Errorf("%w: %s", err, msg)
	}
	return stdout.Bytes(), nil
}

func classifyGHError(err error) error {
	if err == nil {
		return nil
	}
	msg := err.Error()
	lower := strings.ToLower(msg)
	hasDiffHint := strings.Contains(lower, "line") ||
		strings.Contains(lower, "position") ||
		strings.Contains(lower, "diff") ||
		strings.Contains(lower, "path") ||
		strings.Contains(lower, "side") ||
		strings.Contains(lower, "subject_type")
	if strings.Contains(lower, "line must be part of the diff") ||
		strings.Contains(lower, "pull_request_review_thread.line") ||
		strings.Contains(lower, "could not resolve") ||
		((strings.Contains(lower, "http 422") || strings.Contains(lower, "validation failed")) && hasDiffHint) {
		return fmt.Errorf("%w (%s)", ErrLineNotInDiff, msg)
	}
	if strings.Contains(lower, "http 401") ||
		strings.Contains(lower, "http 403") ||
		strings.Contains(lower, "http 404") ||
		strings.Contains(lower, "not logged into") ||
		strings.Contains(lower, "authentication") {
		return fmt.Errorf("%w: %s (check active account with `gh auth status` / `gh auth switch`)", ErrAuthOrNotFound, msg)
	}
	return err
}

// NormalizePRPath converts a file path to repo-relative POSIX form for GitHub PR comments.
func NormalizePRPath(repo, rawPath string) string {
	p := strings.TrimSpace(filepath.ToSlash(rawPath))
	p = strings.TrimPrefix(p, "./")
	p = strings.TrimPrefix(p, "/")
	p = path.Clean(p)
	if p == "." || p == ".." || strings.HasPrefix(p, "../") || strings.HasPrefix(p, "/") {
		return ""
	}
	if idx := strings.IndexByte(repo, '/'); idx != -1 {
		repoName := strings.TrimSpace(repo[idx+1:])
		if repoName != "" && strings.HasPrefix(p, repoName+"/") {
			p = strings.TrimPrefix(p, repoName+"/")
		}
	}
	if p == "" || p == "." || p == ".." || strings.HasPrefix(p, "../") {
		return ""
	}
	return p
}

func normalizeDiffSide(side string) string {
	if strings.EqualFold(strings.TrimSpace(side), "LEFT") {
		return "LEFT"
	}
	return "RIGHT"
}

// ResolvePRHeadSHA looks up the latest head commit SHA for a GitHub PR via gh api.
func ResolvePRHeadSHA(ctx context.Context, repo string, prNumber int) (string, error) {
	if strings.TrimSpace(repo) == "" || prNumber <= 0 {
		return "", errors.New("prRepo and prNumber are required")
	}
	endpoint := fmt.Sprintf("repos/%s/pulls/%d", repo, prNumber)
	out, err := runGH(ctx, nil, "api", endpoint, "--jq", ".head.sha")
	if err != nil {
		return "", classifyGHError(err)
	}
	sha := strings.TrimSpace(string(out))
	if sha == "" {
		return "", errors.New("empty head SHA returned from GitHub")
	}
	return sha, nil
}

type InlineCommentInput struct {
	Repo      string
	PRNumber  int
	CommitSHA string
	Path      string
	Line      int
	StartLine int
	Side      string
	Body      string
}

type CommentResult struct {
	ID  int64  `json:"id"`
	URL string `json:"html_url"`
}

// PostInlinePRComment creates a single inline review comment anchored to a diff line/range on a GitHub PR.
func PostInlinePRComment(ctx context.Context, in InlineCommentInput) (CommentResult, error) {
	body := strings.TrimSpace(in.Body)
	if body == "" {
		return CommentResult{}, errors.New("comment body is required")
	}
	if strings.TrimSpace(in.Repo) == "" || in.PRNumber <= 0 {
		return CommentResult{}, errors.New("prRepo and prNumber are required")
	}
	normPath := NormalizePRPath(in.Repo, in.Path)
	if normPath == "" || in.Line <= 0 {
		return CommentResult{}, fmt.Errorf("%w: valid file path and positive line number required", ErrLineNotInDiff)
	}

	commitSHA := strings.TrimSpace(in.CommitSHA)
	if commitSHA == "" {
		var err error
		commitSHA, err = ResolvePRHeadSHA(ctx, in.Repo, in.PRNumber)
		if err != nil {
			return CommentResult{}, err
		}
	}

	side := normalizeDiffSide(in.Side)
	payload := map[string]any{
		"commit_id": commitSHA,
		"path":      normPath,
		"line":      in.Line,
		"side":      side,
		"body":      body,
	}
	if in.StartLine > 0 && in.StartLine < in.Line {
		payload["start_line"] = in.StartLine
		payload["start_side"] = side
	}

	raw, err := json.Marshal(payload)
	if err != nil {
		return CommentResult{}, err
	}
	endpoint := fmt.Sprintf("repos/%s/pulls/%d/comments", in.Repo, in.PRNumber)
	out, err := runGH(ctx, raw, "api", "--method", "POST", endpoint, "--input", "-")
	if err != nil {
		return CommentResult{}, classifyGHError(err)
	}
	var res CommentResult
	if err := json.Unmarshal(out, &res); err != nil {
		return CommentResult{}, fmt.Errorf("parse GitHub comment response: %w", err)
	}
	return res, nil
}

// PostGeneralPRComment posts a top-level PR conversation comment as fallback when an inline diff line isn't reachable.
func PostGeneralPRComment(ctx context.Context, repo string, prNumber int, body string) (CommentResult, error) {
	trimmed := strings.TrimSpace(body)
	if trimmed == "" {
		return CommentResult{}, errors.New("comment body is required")
	}
	if strings.TrimSpace(repo) == "" || prNumber <= 0 {
		return CommentResult{}, errors.New("prRepo and prNumber are required")
	}
	raw, err := json.Marshal(map[string]string{"body": trimmed})
	if err != nil {
		return CommentResult{}, err
	}
	endpoint := fmt.Sprintf("repos/%s/issues/%d/comments", repo, prNumber)
	out, err := runGH(ctx, raw, "api", "--method", "POST", endpoint, "--input", "-")
	if err != nil {
		return CommentResult{}, classifyGHError(err)
	}
	var res CommentResult
	if err := json.Unmarshal(out, &res); err != nil {
		return CommentResult{}, fmt.Errorf("parse GitHub comment response: %w", err)
	}
	return res, nil
}

type ReviewCommentDraft struct {
	Path      string
	Line      int
	StartLine int
	Side      string
	Body      string
}

type BatchReviewInput struct {
	Repo      string
	PRNumber  int
	CommitSHA string
	Event     string // "PENDING" (default, creates draft review) or "COMMENT"
	Body      string
	Comments  []ReviewCommentDraft
}

type ReviewResult struct {
	ID    int64  `json:"id"`
	URL   string `json:"html_url"`
	State string `json:"state"`
}

// PostPRReview submits multiple inline comments in a single GitHub PR review (draft PENDING by default, or published COMMENT).
func PostPRReview(ctx context.Context, in BatchReviewInput) (ReviewResult, error) {
	if strings.TrimSpace(in.Repo) == "" || in.PRNumber <= 0 {
		return ReviewResult{}, errors.New("prRepo and prNumber are required")
	}
	if len(in.Comments) == 0 {
		return ReviewResult{}, errors.New("at least one comment is required")
	}

	commitSHA := strings.TrimSpace(in.CommitSHA)
	if commitSHA == "" {
		var err error
		commitSHA, err = ResolvePRHeadSHA(ctx, in.Repo, in.PRNumber)
		if err != nil {
			return ReviewResult{}, err
		}
	}

	commentsPayload := make([]map[string]any, 0, len(in.Comments))
	for _, c := range in.Comments {
		normPath := NormalizePRPath(in.Repo, c.Path)
		body := strings.TrimSpace(c.Body)
		if normPath == "" || c.Line <= 0 || body == "" {
			return ReviewResult{}, fmt.Errorf("%w: invalid comment target %q:%d", ErrLineNotInDiff, c.Path, c.Line)
		}
		side := normalizeDiffSide(c.Side)
		entry := map[string]any{
			"path": normPath,
			"line": c.Line,
			"side": side,
			"body": body,
		}
		if c.StartLine > 0 && c.StartLine < c.Line {
			entry["start_line"] = c.StartLine
			entry["start_side"] = side
		}
		commentsPayload = append(commentsPayload, entry)
	}

	payload := map[string]any{
		"commit_id": commitSHA,
		"comments":  commentsPayload,
	}
	if strings.TrimSpace(in.Body) != "" {
		payload["body"] = strings.TrimSpace(in.Body)
	}
	// GitHub creates a PENDING draft review when "event" is omitted.
	if strings.EqualFold(strings.TrimSpace(in.Event), "COMMENT") {
		payload["event"] = "COMMENT"
	}

	raw, err := json.Marshal(payload)
	if err != nil {
		return ReviewResult{}, err
	}
	endpoint := fmt.Sprintf("repos/%s/pulls/%d/reviews", in.Repo, in.PRNumber)
	out, err := runGH(ctx, raw, "api", "--method", "POST", endpoint, "--input", "-")
	if err != nil {
		return ReviewResult{}, classifyGHError(err)
	}
	var res ReviewResult
	if err := json.Unmarshal(out, &res); err != nil {
		return ReviewResult{}, fmt.Errorf("parse GitHub review response: %w", err)
	}
	return res, nil
}
