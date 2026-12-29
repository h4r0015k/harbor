package server

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"
	"time"

	"harbor/internal/events"
	"harbor/internal/github"
	"harbor/internal/model"
	"harbor/internal/store"
)

func (s *Server) handleGetIssues(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	issues, err := s.store.GetIssues(id)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, issues)
}

func (s *Server) handleRaiseIssues(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in model.RaiseIssuesInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	issues, err := s.store.UpsertIssues(id, model.ApplyPRContextToIssues(in.PR, in.Issues))
	if err != nil {
		writeStoreError(w, err)
		return
	}

	s.broker.Publish(events.Event{
		Type:    "issues.updated",
		AgentID: id,
		Payload: issues,
	})
	writeJSON(w, http.StatusOK, issues)
}

var (
	codeSuggestionStartRe = regexp.MustCompile(`^(?:if|for|while|switch|return|const|let|var|throw|await|async|func|def|import|export)\b[\s({]`)
	codeSuggestionOpsRe   = regexp.MustCompile(`(?:=>|===|!==|==|!=|<=|>=|\?\.|::|:=|&&|\|\||\$\{|;\s*$|\{\s*\}|\)\s*\{)`)
	proseSentenceSplitRe  = regexp.MustCompile(`\.\s+[A-Z]`)
	proseSentenceStartRe  = regexp.MustCompile(`^[A-Z][a-z]+\s+[a-z]+\s+[a-z]+`)
)

func looksLikeCodeSuggestion(s string) bool {
	t := strings.TrimSpace(s)
	if t == "" {
		return false
	}
	if strings.Contains(t, "\n") {
		return true
	}
	if codeSuggestionStartRe.MatchString(t) || codeSuggestionOpsRe.MatchString(t) {
		return true
	}
	if !proseSentenceSplitRe.MatchString(t) && !proseSentenceStartRe.MatchString(t) && strings.ContainsAny(t, "=()[]{}") {
		return true
	}
	return false
}

func defaultIssuePRComment(iss model.ReviewIssue) string {
	if trimmed := strings.TrimSpace(iss.PRComment); trimmed != "" {
		return trimmed
	}
	var b strings.Builder
	fmt.Fprintf(&b, "**[%s] %s**\n\n%s", strings.ToUpper(string(iss.Severity)), iss.Title, iss.Detail)
	if sug := strings.TrimSpace(iss.Suggestion); sug != "" {
		if looksLikeCodeSuggestion(sug) {
			fmt.Fprintf(&b, "\n\nSuggested fix:\n```suggestion\n%s\n```", sug)
		} else {
			fmt.Fprintf(&b, "\n\n**Suggested fix:** %s", sug)
		}
	}
	return b.String()
}

func writeGitHubPostError(w http.ResponseWriter, err error) {
	if errors.Is(err, github.ErrLineNotInDiff) {
		writeJSON(w, http.StatusUnprocessableEntity, map[string]string{
			"error": err.Error(),
			"code":  "line_not_in_diff",
		})
		return
	}
	writeError(w, http.StatusBadGateway, err.Error())
}

func (s *Server) handlePostIssueGitHubComment(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	issueID := r.PathValue("issueId")

	var in struct {
		Body            string `json:"body"`
		Path            string `json:"path,omitempty"`
		Line            int    `json:"line,omitempty"`
		StartLine       int    `json:"startLine,omitempty"`
		Side            string `json:"side,omitempty"`
		FallbackGeneral bool   `json:"fallbackGeneral,omitempty"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	issues, err := s.store.GetIssues(id)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	var target model.ReviewIssue
	found := false
	for _, iss := range issues {
		if iss.ID == issueID {
			target = iss
			found = true
			break
		}
	}
	if !found {
		writeError(w, http.StatusNotFound, "issue not found")
		return
	}
	if target.GitHubCommentID != 0 {
		writeError(w, http.StatusConflict, "issue already posted to GitHub")
		return
	}

	prRepo, prNumber, _ := model.NormalizePRContext(target.PRRepo, target.PRNumber, target.PRURL)
	if prRepo == "" || prNumber <= 0 {
		writeError(w, http.StatusBadRequest, "issue is not linked to a GitHub PR")
		return
	}

	body := strings.TrimSpace(in.Body)
	if body == "" {
		body = defaultIssuePRComment(target)
	}
	path := strings.TrimSpace(in.Path)
	if path == "" {
		path = target.FilePath
	}
	line := in.Line
	startLine := in.StartLine
	if line <= 0 {
		if target.EndLine > target.LineNumber {
			startLine = target.LineNumber
			line = target.EndLine
		} else {
			line = target.LineNumber
		}
	}
	side := strings.TrimSpace(in.Side)
	if side == "" {
		side = target.DiffSide
	}

	ctx, cancel := context.WithTimeout(r.Context(), 15*time.Second)
	defer cancel()

	var res github.CommentResult
	if in.FallbackGeneral {
		normPath := github.NormalizePRPath(prRepo, path)
		generalBody := body
		if normPath != "" && line > 0 {
			generalBody = fmt.Sprintf("**`%s:%d`**\n\n%s", normPath, line, body)
		} else if normPath != "" {
			generalBody = fmt.Sprintf("**`%s`**\n\n%s", normPath, body)
		}
		res, err = github.PostGeneralPRComment(ctx, prRepo, prNumber, generalBody)
	} else {
		res, err = github.PostInlinePRComment(ctx, github.InlineCommentInput{
			Repo:      prRepo,
			PRNumber:  prNumber,
			CommitSHA: target.CommitSHA,
			Path:      path,
			Line:      line,
			StartLine: startLine,
			Side:      side,
			Body:      body,
		})
	}
	if err != nil {
		writeGitHubPostError(w, err)
		return
	}

	all, err := s.store.RecordIssuesGitHubComment(id, []string{issueID}, res.ID, res.URL)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	s.store.RecordActivity(store.ActivityCommentPosted, id)
	updated := target
	for _, iss := range all {
		if iss.ID == issueID {
			updated = iss
			break
		}
	}
	s.broker.Publish(events.Event{
		Type:    "issues.updated",
		AgentID: id,
		Payload: all,
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"issue":      updated,
		"commentId":  res.ID,
		"commentUrl": res.URL,
	})
}

func (s *Server) handlePostIssuesGitHubReview(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in struct {
		IssueIDs      []string          `json:"issueIds"`
		Event         string            `json:"event"`
		Body          string            `json:"body,omitempty"`
		CommentBodies map[string]string `json:"commentBodies,omitempty"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(in.IssueIDs) == 0 {
		writeError(w, http.StatusBadRequest, "issueIds cannot be empty")
		return
	}

	event := strings.ToUpper(strings.TrimSpace(in.Event))
	if event == "" {
		event = "PENDING"
	}
	if event != "PENDING" && event != "COMMENT" {
		writeError(w, http.StatusBadRequest, "event must be PENDING or COMMENT")
		return
	}

	issues, err := s.store.GetIssues(id)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	byID := make(map[string]model.ReviewIssue, len(issues))
	for _, iss := range issues {
		byID[iss.ID] = iss
	}

	var prRepo, commitSHA string
	var prNumber int
	postedIDs := make([]string, 0, len(in.IssueIDs))
	drafts := make([]github.ReviewCommentDraft, 0, len(in.IssueIDs))
	seen := make(map[string]struct{}, len(in.IssueIDs))

	for _, issID := range in.IssueIDs {
		if _, dup := seen[issID]; dup {
			continue
		}
		seen[issID] = struct{}{}

		iss, ok := byID[issID]
		if !ok {
			writeError(w, http.StatusNotFound, fmt.Sprintf("issue %q not found", issID))
			return
		}
		if iss.GitHubCommentID != 0 {
			writeError(w, http.StatusConflict, fmt.Sprintf("issue %q already posted to GitHub", issID))
			return
		}
		repo, num, _ := model.NormalizePRContext(iss.PRRepo, iss.PRNumber, iss.PRURL)
		if repo == "" || num <= 0 {
			writeError(w, http.StatusBadRequest, fmt.Sprintf("issue %q is not linked to a GitHub PR", issID))
			return
		}
		if prRepo == "" {
			prRepo = repo
			prNumber = num
		} else if prRepo != repo || prNumber != num {
			writeError(w, http.StatusBadRequest, "selected issues must belong to the same GitHub PR")
			return
		}
		if commitSHA == "" && iss.CommitSHA != "" {
			commitSHA = iss.CommitSHA
		}

		body := strings.TrimSpace(in.CommentBodies[iss.ID])
		if body == "" {
			body = defaultIssuePRComment(iss)
		}
		line := iss.LineNumber
		startLine := 0
		if iss.EndLine > iss.LineNumber {
			startLine = iss.LineNumber
			line = iss.EndLine
		}
		postedIDs = append(postedIDs, iss.ID)
		drafts = append(drafts, github.ReviewCommentDraft{
			Path:      iss.FilePath,
			Line:      line,
			StartLine: startLine,
			Side:      iss.DiffSide,
			Body:      body,
		})
	}

	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()

	res, err := github.PostPRReview(ctx, github.BatchReviewInput{
		Repo:      prRepo,
		PRNumber:  prNumber,
		CommitSHA: commitSHA,
		Event:     event,
		Body:      in.Body,
		Comments:  drafts,
	})
	if err != nil {
		writeGitHubPostError(w, err)
		return
	}

	all, err := s.store.RecordIssuesGitHubComment(id, postedIDs, res.ID, res.URL)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	s.store.RecordActivity(store.ActivityCommentPosted, id)
	s.broker.Publish(events.Event{
		Type:    "issues.updated",
		AgentID: id,
		Payload: all,
	})
	writeJSON(w, http.StatusOK, map[string]any{
		"reviewId":  res.ID,
		"reviewUrl": res.URL,
		"state":     res.State,
		"count":     len(postedIDs),
		"issues":    all,
	})
}

func (s *Server) handleUpdateIssueStatus(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	issueID := r.PathValue("issueId")

	var in model.UpdateIssueStatusInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	normStatus, normRes, ok := model.NormalizeIssueStatus(string(in.Status))
	if !ok {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("invalid issue status %q", in.Status))
		return
	}
	resolution := strings.TrimSpace(in.Resolution)
	if resolution == "" {
		resolution = normRes
	}
	if normStatus == model.IssueStatusDismissed && resolution == "" {
		resolution = "dismissed by user"
	}
	all, _, err := s.store.UpdateIssuesBatch(id, []model.IssueUpdateInput{{
		IssueID:    issueID,
		Status:     string(normStatus),
		Resolution: resolution,
	}})
	if err != nil {
		writeStoreError(w, err)
		return
	}

	var updated model.ReviewIssue
	for _, iss := range all {
		if iss.ID == issueID {
			updated = iss
			break
		}
	}
	s.broker.Publish(events.Event{
		Type:    "issues.updated",
		AgentID: id,
		Payload: all,
	})
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleGetTests(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	tests, err := s.store.GetTests(id)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, tests)
}

func (s *Server) handleUpsertTests(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in model.UpsertTestsInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	tests, err := s.store.UpsertTests(id, in.Tests, in.Replace)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	s.broker.Publish(events.Event{
		Type:    "tests.updated",
		AgentID: id,
		Payload: tests,
	})
	writeJSON(w, http.StatusOK, tests)
}

func (s *Server) handleUpdateTest(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	testID := r.PathValue("testId")

	var in struct {
		Status   model.TestStatus `json:"status"`
		Evidence *string          `json:"evidence"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if !model.ValidTestStatus(model.TestStatus(strings.ToLower(strings.TrimSpace(string(in.Status))))) {
		writeError(w, http.StatusBadRequest, fmt.Sprintf("invalid test status %q", in.Status))
		return
	}

	all, _, err := s.store.UpdateTestsBatch(id, []model.TestUpdateInput{{
		TestID:   testID,
		Status:   in.Status,
		Evidence: in.Evidence,
	}})
	if err != nil {
		writeStoreError(w, err)
		return
	}

	s.broker.Publish(events.Event{
		Type:    "tests.updated",
		AgentID: id,
		Payload: all,
	})
	writeJSON(w, http.StatusOK, all)
}

func (s *Server) handleDeleteTest(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	testID := r.PathValue("testId")

	all, err := s.store.DeleteTest(id, testID)
	if err != nil {
		writeStoreError(w, err)
		return
	}

	s.broker.Publish(events.Event{
		Type:    "tests.updated",
		AgentID: id,
		Payload: all,
	})
	writeJSON(w, http.StatusOK, all)
}

func (s *Server) handleSendFeedback(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, ok := s.store.GetAgent(id); !ok {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	var payload struct {
		Items  []model.FeedbackItem `json:"items"`
		Prompt string               `json:"prompt,omitempty"`
	}
	if err := decodeJSON(w, r, &payload); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	prompt := strings.TrimSpace(payload.Prompt)
	if len(payload.Items) == 0 && prompt == "" {
		writeError(w, http.StatusBadRequest, "items or prompt cannot be empty")
		return
	}

	if prompt == "" {
		prompt = model.FormatFeedbackPrompt(payload.Items)
	}
	injected := s.term.SubmitPrompt(id, prompt) == nil
	if injected {
		status := model.AgentStatusWorking
		detail := "Addressing review feedback"
		if len(payload.Items) > 0 {
			detail = fmt.Sprintf("Addressing %d review point(s)", len(payload.Items))
		}
		if updated, err := s.store.UpdateAgent(id, model.UpdateAgentInput{
			Status:        &status,
			StatusDetail:  &detail,
			TouchLastUsed: true,
		}); err == nil {
			s.broker.Publish(events.Event{
				Type:    "agent.updated",
				AgentID: id,
				Payload: updated,
			})
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"formattedPrompt": prompt,
		"injected":        injected,
	})
}
