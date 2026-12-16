package server

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"harbor/internal/events"
	"harbor/internal/git"
	"harbor/internal/github"
	"harbor/internal/model"
	"harbor/internal/store"
)

func (s *Server) handleEvents(w http.ResponseWriter, r *http.Request) {
	rc := http.NewResponseController(w)

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-cache")
	w.Header().Set("Connection", "keep-alive")
	w.Header().Set("X-Accel-Buffering", "no")

	ch, unsubscribe := s.broker.Subscribe()
	defer unsubscribe()

	_, _ = fmt.Fprint(w, ": connected\n\n")
	if err := rc.Flush(); err != nil {
		return
	}

	heartbeat := time.NewTicker(25 * time.Second)
	defer heartbeat.Stop()

	for {
		select {
		case <-r.Context().Done():
			return
		case <-heartbeat.C:
			_, _ = fmt.Fprint(w, ": ping\n\n")
			if err := rc.Flush(); err != nil {
				return
			}
		case ev, open := <-ch:
			if !open {
				return
			}
			data, err := json.Marshal(ev)
			if err != nil {
				continue
			}
			if ev.ID > 0 {
				_, _ = fmt.Fprintf(w, "event: %s\nid: %d\ndata: %s\n\n", ev.Type, ev.ID, data)
			} else {
				_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Type, data)
			}
			if err := rc.Flush(); err != nil {
				return
			}
		}
	}
}

func (s *Server) handleGetPlan(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	plan, err := s.store.GetPlan(id)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, plan)
}

func (s *Server) handleGetPlanHistory(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	history, err := s.store.GetPlanHistory(id)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, history)
}

func (s *Server) handleUpsertPlan(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	r.Body = http.MaxBytesReader(w, r.Body, maxRequestBodyBytes)
	raw, err := io.ReadAll(r.Body)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(bytes.TrimSpace(raw)) == 0 {
		writeError(w, http.StatusBadRequest, "request body is empty")
		return
	}
	plan, err := model.DecodeAgentPlan(raw)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	prev, _ := s.store.GetPlan(id)

	saved, err := s.store.UpsertPlan(id, plan)
	if err != nil {
		writeStoreError(w, err)
		return
	}

	s.broker.Publish(events.Event{
		Type:    "plan.updated",
		AgentID: id,
		Payload: saved,
	})
	if agent, ok := s.store.GetAgent(id); ok {
		s.broker.Publish(events.Event{
			Type:    "agent.updated",
			AgentID: id,
			Payload: agent,
		})
	}
	if saved.Status == model.PlanStatusExecuting && (prev == nil || prev.Status != model.PlanStatusExecuting) {
		var b strings.Builder
		fmt.Fprintf(&b, "Plan v%d (%s) approved. Execute the approved steps and report progress via harbor_update_plan_step.", saved.Version, saved.Title)

		var skipped []string
		var active []model.PlanStep
		for _, st := range saved.Steps {
			if st.Status == "skipped" {
				skipped = append(skipped, st.Title)
			} else {
				active = append(active, st)
			}
		}
		if len(skipped) > 0 {
			fmt.Fprintf(&b, "\nSkip these dropped steps: %s.", strings.Join(skipped, ", "))
		}
		if r.URL.Query().Get("syncSteps") == "1" && len(active) > 0 {
			b.WriteString("\nApproved steps:")
			for i, st := range active {
				if detail := strings.TrimSpace(st.Detail); detail != "" {
					fmt.Fprintf(&b, "\n%d. %s — %s", i+1, st.Title, detail)
				} else {
					fmt.Fprintf(&b, "\n%d. %s", i+1, st.Title)
				}
			}
		}
		_ = s.term.SubmitPrompt(id, b.String())
	}
	writeJSON(w, http.StatusOK, saved)
}

func (s *Server) handleUpdatePlanStep(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	stepID := r.PathValue("stepId")

	var in model.UpdateStepStatusInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	saved, err := s.store.UpdatePlanStep(id, stepID, in.Status)
	if err != nil {
		writeStoreError(w, err)
		return
	}

	s.broker.Publish(events.Event{
		Type:    "plan.updated",
		AgentID: id,
		Payload: saved,
	})
	writeJSON(w, http.StatusOK, saved)
}

func parseDiffMode(raw string) (model.DiffMode, bool) {
	if raw == "" {
		return model.DiffModeWorking, true
	}
	switch model.DiffMode(raw) {
	case model.DiffModeWorking, model.DiffModeBranch:
		return model.DiffMode(raw), true
	default:
		return "", false
	}
}

func (s *Server) refreshAgentDiff(agentID string) {
	agent, ok := s.store.GetAgent(agentID)
	if !ok || len(agent.TouchedRepos) == 0 {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	files, hasReal, branches := git.CollectAgentDiffs(ctx, agent, model.DiffModeWorking, model.DiffScopeSession)
	if !hasReal {
		return
	}
	if updated, changed := s.store.UpdateTargetStats(agent.ID, files, branches); changed {
		s.broker.Publish(events.Event{
			Type:    "agent.updated",
			AgentID: agent.ID,
			Payload: updated,
		})
	}
	s.broker.Publish(events.Event{
		Type:    "diff.updated",
		AgentID: agent.ID,
	})
}

func (s *Server) handleGetDiff(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	mode, ok := parseDiffMode(r.URL.Query().Get("mode"))
	if !ok {
		writeError(w, http.StatusBadRequest, "mode must be working or branch")
		return
	}

	rawScope := r.URL.Query().Get("scope")
	scope := model.DiffScopeSession
	if rawScope != "" {
		switch model.DiffScope(rawScope) {
		case model.DiffScopeSession, model.DiffScopeWorkspace:
			scope = model.DiffScope(rawScope)
		default:
			writeError(w, http.StatusBadRequest, "scope must be session or workspace")
			return
		}
	}

	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	files, hasReal, branches := git.CollectAgentDiffs(r.Context(), agent, mode, scope)
	if hasReal {
		if mode == model.DiffModeWorking && scope == model.DiffScopeSession {
			if updated, changed := s.store.UpdateTargetStats(id, files, branches); changed {
				s.broker.Publish(events.Event{
					Type:    "agent.updated",
					AgentID: id,
					Payload: updated,
				})
			}
		}
		if files == nil {
			files = []model.DiffFile{}
		}
		writeJSON(w, http.StatusOK, files)
		return
	}

	files, err := s.store.GetDiff(id, mode)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, files)
}

func (s *Server) handleGetSingleFileDiff(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	targetID := r.URL.Query().Get("targetId")
	reqPath := r.URL.Query().Get("path")
	if strings.TrimSpace(reqPath) == "" {
		writeError(w, http.StatusBadRequest, "path is required")
		return
	}

	mode, ok := parseDiffMode(r.URL.Query().Get("mode"))
	if !ok {
		writeError(w, http.StatusBadRequest, "mode must be working or branch")
		return
	}

	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	if file, found := git.CollectSingleFileDiff(r.Context(), agent, targetID, reqPath, mode); found {
		writeJSON(w, http.StatusOK, file)
		return
	}

	// Fallback to stored/demo diff entry if available
	stored, err := s.store.GetDiff(id, mode)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	for _, f := range stored {
		if (targetID == "" || f.TargetID == targetID) && f.Path == reqPath {
			writeJSON(w, http.StatusOK, f)
			return
		}
	}
	writeError(w, http.StatusNotFound, "diff file not found")
}

func (s *Server) handleDiscardDiffFile(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in struct {
		TargetID string `json:"targetId"`
		FilePath string `json:"filePath"`
	}
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if strings.TrimSpace(in.FilePath) == "" {
		writeError(w, http.StatusBadRequest, "filePath is required")
		return
	}

	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	if err := git.DiscardAgentFileChange(r.Context(), agent, in.TargetID, in.FilePath); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.refreshAgentDiff(id)
	w.WriteHeader(http.StatusNoContent)
}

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
			Status:       &status,
			StatusDetail: &detail,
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

func (s *Server) handleSendPlanFeedback(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, ok := s.store.GetAgent(id); !ok {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	var payload struct {
		Prompt string `json:"prompt"`
	}
	if err := decodeJSON(w, r, &payload); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	prompt := strings.TrimSpace(payload.Prompt)
	if prompt == "" {
		writeError(w, http.StatusBadRequest, "prompt cannot be empty")
		return
	}

	injected := s.term.SubmitPrompt(id, prompt) == nil
	if injected {
		status := model.AgentStatusWorking
		detail := "Revising plan from review notes"
		if updated, err := s.store.UpdateAgent(id, model.UpdateAgentInput{
			Status:       &status,
			StatusDetail: &detail,
		}); err == nil {
			s.broker.Publish(events.Event{
				Type:    "agent.updated",
				AgentID: id,
				Payload: updated,
			})
		}
	}

	writeJSON(w, http.StatusOK, map[string]any{
		"injected": injected,
	})
}

func (s *Server) maybePublishFallbackPlan(agentID, markdown string) {
	parsed, ok := parseMarkdownPlan(markdown)
	if !ok {
		return
	}
	if existing, err := s.store.GetPlan(agentID); err == nil && existing != nil {
		if existing.Status == model.PlanStatusDraft &&
			strings.EqualFold(existing.Title, parsed.Title) &&
			len(existing.Steps) >= len(parsed.Steps) {
			return
		}
	}

	saved, err := s.store.UpsertPlan(agentID, parsed)
	if err != nil {
		return
	}
	s.broker.Publish(events.Event{
		Type:    "plan.updated",
		AgentID: agentID,
		Payload: saved,
	})
	if agent, ok := s.store.GetAgent(agentID); ok {
		s.broker.Publish(events.Event{
			Type:    "agent.updated",
			AgentID: agentID,
			Payload: agent,
		})
	}
}

func (s *Server) promoteDraftPlanToExecuting(agentID string) (model.AgentPlan, bool) {
	saved, promoted, err := s.store.PromoteDraftPlanToExecuting(agentID)
	if err != nil || !promoted {
		return model.AgentPlan{}, false
	}
	s.broker.Publish(events.Event{
		Type:    "plan.updated",
		AgentID: agentID,
		Payload: saved,
	})
	return saved, true
}

func (s *Server) saveBashSnapshot(key string, entry bashSnapEntry) {
	s.bashMu.Lock()
	defer s.bashMu.Unlock()
	cutoff := time.Now().Add(-10 * time.Minute)
	for k, v := range s.bashSnaps {
		if v.at.Before(cutoff) {
			delete(s.bashSnaps, k)
		}
	}
	s.bashSnaps[key] = entry
}

func (s *Server) popBashSnapshot(key string) (bashSnapEntry, bool) {
	s.bashMu.Lock()
	defer s.bashMu.Unlock()
	entry, ok := s.bashSnaps[key]
	if ok {
		delete(s.bashSnaps, key)
	}
	return entry, ok
}

var planIntentRe = regexp.MustCompile(`(?i)\b(plan|plans|planning|design|outline|architect|architecture|roadmap|blueprint|proposal|propose|spec\s+out|step-by-step)\b`)
var reviewIntentRe = regexp.MustCompile(`(?i)\b(review|audit|critique|code\s+review|pr\s+review|find\s+bugs|check\s+(?:this|the|my)?\s*(?:code|changes|diff|pr|pull\s+request|repo))\b`)
var prURLRe = regexp.MustCompile(`(?i)github\.com/[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+/pull/\d+`)

var planApprovalPrefixes = []string{
	"go ahead",
	"proceed",
	"execute",
	"implement",
	"approve",
	"start",
	"looks good",
	"do it",
	"run it",
	"ship it",
	"lgtm",
	"yes",
}

var planExecutionExtraPrefixes = []string{
	"ok",
	"okay",
	"sure",
	"build it",
	"go for it",
	"sounds good",
	"continue",
	"carry on",
	"keep going",
}

func wantsPlanRevision(trimmed string) bool {
	return strings.Contains(trimmed, "revise") ||
		strings.Contains(trimmed, "re-plan") ||
		strings.Contains(trimmed, "replan") ||
		strings.Contains(trimmed, "update the plan") ||
		strings.Contains(trimmed, "change the plan")
}

func hasPrefixPhrase(trimmed, prefix string) bool {
	if trimmed == prefix {
		return true
	}
	if !strings.HasPrefix(trimmed, prefix) {
		return false
	}
	next := trimmed[len(prefix)]
	return next == ' ' || next == ',' || next == '.' || next == '!' || next == ';'
}

func promptRequestsPlan(prompt string) bool {
	trimmed := strings.ToLower(strings.TrimSpace(prompt))
	if trimmed == "" {
		return false
	}
	if !wantsPlanRevision(trimmed) {
		for _, prefix := range planApprovalPrefixes {
			if hasPrefixPhrase(trimmed, prefix) {
				return false
			}
		}
	}
	return planIntentRe.MatchString(trimmed)
}

func promptApprovesExecution(prompt string) bool {
	trimmed := strings.ToLower(strings.TrimSpace(prompt))
	if trimmed == "" || wantsPlanRevision(trimmed) || promptRequestsPlan(prompt) || promptRequestsReview(prompt) {
		return false
	}
	for _, prefix := range planApprovalPrefixes {
		if hasPrefixPhrase(trimmed, prefix) {
			return true
		}
	}
	for _, prefix := range planExecutionExtraPrefixes {
		if hasPrefixPhrase(trimmed, prefix) {
			return true
		}
	}
	return false
}

func formatPlanExecutionReminder(plan model.AgentPlan) string {
	var remaining []string
	for _, st := range plan.Steps {
		if st.Status != "pending" && st.Status != "in_progress" {
			continue
		}
		remaining = append(remaining, fmt.Sprintf("%s: %s", st.ID, st.Title))
		if len(remaining) >= 15 {
			break
		}
	}
	if len(remaining) == 0 {
		return ""
	}
	return fmt.Sprintf(
		"HARBOR PLAN EXEC: Plan v%d (%s) is executing — update progress via mcp__harbor__harbor_update_plan_step. Remaining: %s.",
		plan.Version,
		plan.Title,
		strings.Join(remaining, "; "),
	)
}

func promptRequestsReview(prompt string) bool {
	trimmed := strings.ToLower(strings.TrimSpace(prompt))
	if trimmed == "" {
		return false
	}
	if strings.Contains(trimmed, "re-review") || strings.Contains(trimmed, "review again") {
		return true
	}
	for _, prefix := range []string{"please address", "fix ", "address ", "go ahead", "proceed", "implement", "approve", "yes"} {
		if trimmed == strings.TrimSpace(prefix) || strings.HasPrefix(trimmed, prefix) {
			return false
		}
	}
	if reviewIntentRe.MatchString(trimmed) {
		return true
	}
	if prURLRe.MatchString(trimmed) && (strings.Contains(trimmed, "check") || strings.Contains(trimmed, "look") || strings.Contains(trimmed, "feedback") || strings.Contains(trimmed, "issues") || strings.Contains(trimmed, "bugs")) {
		return true
	}
	return false
}

func promptHasTopicForTitle(prompt string) bool {
	trimmed := strings.TrimSpace(prompt)
	if trimmed == "" || strings.HasPrefix(trimmed, "/") {
		return false
	}
	switch strings.ToLower(trimmed) {
	case "y", "n", "yes", "no", "ok", "okay", "continue", "proceed", "go ahead", "approve", "approved", "fetch it", "do it":
		return false
	}
	return len(trimmed) >= 8 || len(strings.Fields(trimmed)) >= 3
}

func readTranscriptContextUsage(path string) (tokens int, percent int, ok bool) {
	p := model.ExpandHome(path)
	if strings.TrimSpace(p) == "" {
		return 0, 0, false
	}
	f, err := os.Open(p)
	if err != nil {
		return 0, 0, false
	}
	defer func() { _ = f.Close() }()

	const tailBytes = 64 * 1024
	if info, statErr := f.Stat(); statErr == nil && info.Size() > tailBytes {
		_, _ = f.Seek(info.Size()-tailBytes, io.SeekStart)
	}
	raw, err := io.ReadAll(f)
	if err != nil || len(raw) == 0 {
		return 0, 0, false
	}

	type tokenUsage struct {
		InputTokens              int `json:"input_tokens"`
		CacheReadInputTokens     int `json:"cache_read_input_tokens"`
		CacheCreationInputTokens int `json:"cache_creation_input_tokens"`
	}
	lines := bytes.Split(raw, []byte{'\n'})
	for i := len(lines) - 1; i >= 0; i-- {
		line := bytes.TrimSpace(lines[i])
		if len(line) == 0 || !bytes.Contains(line, []byte("input_tokens")) {
			continue
		}
		var entry struct {
			Usage   *tokenUsage `json:"usage"`
			Message *struct {
				Usage *tokenUsage `json:"usage"`
			} `json:"message"`
		}
		if err := json.Unmarshal(line, &entry); err != nil {
			continue
		}
		u := entry.Usage
		if u == nil && entry.Message != nil {
			u = entry.Message.Usage
		}
		if u == nil {
			continue
		}
		total := u.InputTokens + u.CacheReadInputTokens + u.CacheCreationInputTokens
		if total <= 0 {
			continue
		}
		pct := (total * 100) / 200000
		if pct > 100 {
			pct = 100
		}
		if pct < 1 {
			pct = 1
		}
		return total, pct, true
	}
	return 0, 0, false
}

func formatPreCompactReminder(plan *model.AgentPlan, issues []model.ReviewIssue) string {
	var parts []string
	if plan != nil {
		var rem []string
		for _, st := range plan.Steps {
			if st.Status == "pending" || st.Status == "in_progress" {
				rem = append(rem, st.ID+":"+st.Title)
				if len(rem) >= 10 {
					break
				}
			}
		}
		if len(rem) > 0 {
			parts = append(parts, fmt.Sprintf("Plan v%d remaining steps [%s] (update with harbor_update_plan_step)", plan.Version, strings.Join(rem, ", ")))
		}
	}
	var openIDs []string
	for _, iss := range issues {
		if iss.Status == model.IssueStatusOpen {
			openIDs = append(openIDs, iss.ID)
			if len(openIDs) >= 10 {
				break
			}
		}
	}
	if len(openIDs) > 0 {
		parts = append(parts, fmt.Sprintf("Open Harbor issue IDs: %s (mark resolved via harbor_update_issue)", strings.Join(openIDs, ", ")))
	}
	if len(parts) == 0 {
		return ""
	}
	return "HARBOR STATE: " + strings.Join(parts, ". ")
}

func splitReadOnlyShellSegments(raw string) ([]string, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.Contains(trimmed, "\n") {
		return nil, false
	}

	var segments []string
	var cur strings.Builder
	inSingle := false
	inDouble := false

	for i := 0; i < len(trimmed); i++ {
		ch := trimmed[i]
		if !inSingle && ch == '\\' && i+1 < len(trimmed) {
			cur.WriteByte(ch)
			i++
			cur.WriteByte(trimmed[i])
			continue
		}
		if ch == '\'' && !inDouble {
			inSingle = !inSingle
			cur.WriteByte(ch)
			continue
		}
		if ch == '"' && !inSingle {
			inDouble = !inDouble
			cur.WriteByte(ch)
			continue
		}
		if inSingle {
			cur.WriteByte(ch)
			continue
		}
		// Command substitution outside single quotes can run arbitrary commands.
		if ch == '`' || (ch == '$' && i+1 < len(trimmed) && trimmed[i+1] == '(') {
			return nil, false
		}
		if inDouble {
			cur.WriteByte(ch)
			continue
		}
		// Harmless stderr discards (`2>/dev/null`, `2>&1`) do not mutate workspace files.
		if strings.HasPrefix(trimmed[i:], "2>/dev/null") {
			i += len("2>/dev/null") - 1
			continue
		}
		if strings.HasPrefix(trimmed[i:], "2>&1") {
			i += len("2>&1") - 1
			continue
		}
		if ch == '>' {
			return nil, false
		}
		if ch == ';' || ch == '|' {
			if ch == '|' && i+1 < len(trimmed) && trimmed[i+1] == '|' {
				i++
			}
			segments = append(segments, cur.String())
			cur.Reset()
			continue
		}
		if ch == '&' {
			if i+1 < len(trimmed) && trimmed[i+1] == '&' {
				i++
				segments = append(segments, cur.String())
				cur.Reset()
				continue
			}
			// Background `&` or `&>` is not treated as a simple read-only command.
			return nil, false
		}
		cur.WriteByte(ch)
	}
	if inSingle || inDouble {
		return nil, false
	}
	segments = append(segments, cur.String())
	return segments, true
}

func isReadOnlyBashSegment(seg string) bool {
	fields := strings.Fields(strings.TrimSpace(seg))
	if len(fields) == 0 {
		return false
	}
	cmd := strings.ToLower(fields[0])
	switch cmd {
	case "ls", "cat", "head", "tail", "pwd", "rg", "grep", "egrep", "fgrep",
		"wc", "cut", "sort", "uniq", "tr", "awk", "jq", "echo", "printf",
		"which", "stat", "file", "dirname", "basename", "realpath":
		return true
	case "sed":
		for _, arg := range fields[1:] {
			low := strings.ToLower(arg)
			if low == "--in-place" || strings.HasPrefix(low, "--in-place=") ||
				(strings.HasPrefix(low, "-") && !strings.HasPrefix(low, "--") && strings.Contains(low[1:], "i")) {
				return false
			}
		}
		return true
	case "find":
		for _, arg := range fields[1:] {
			switch strings.ToLower(arg) {
			case "-delete", "-exec", "-execdir", "-ok", "-okdir":
				return false
			}
		}
		return true
	case "git":
		if len(fields) < 2 {
			return false
		}
		sub := strings.ToLower(fields[1])
		switch sub {
		case "status", "diff", "log", "show", "rev-parse", "ls-files":
			return true
		case "branch":
			for _, arg := range fields[2:] {
				switch arg {
				case "-d", "-D", "-m", "-M", "-c", "-C", "--delete", "--move", "--copy":
					return false
				}
				if !strings.HasPrefix(arg, "-") {
					return false
				}
			}
			return true
		}
		return false
	case "gh":
		if len(fields) < 3 {
			return false
		}
		sub := strings.ToLower(fields[1] + " " + fields[2])
		switch sub {
		case "pr view", "pr diff", "pr list", "run view", "run list":
			return true
		}
		return false
	default:
		return false
	}
}

func isReadOnlyBashCommand(raw string) bool {
	segments, ok := splitReadOnlyShellSegments(raw)
	if !ok || len(segments) == 0 {
		return false
	}
	hasSegment := false
	for _, seg := range segments {
		if strings.TrimSpace(seg) == "" {
			continue
		}
		hasSegment = true
		if !isReadOnlyBashSegment(seg) {
			return false
		}
	}
	return hasSegment
}

func (s *Server) otherActiveSessionRepos(agentID string) map[string]bool {
	owned := make(map[string]bool)
	for _, other := range s.store.ListAgents() {
		if other.ID == agentID || other.Archived {
			continue
		}
		for _, tgt := range other.Targets {
			if tgt.Kind == model.TargetKindFolder {
				continue
			}
			clean := filepath.Clean(model.ExpandHome(tgt.Path))
			if clean != "" && clean != "." {
				owned[clean] = true
			}
		}
		for root := range other.TouchedRepos {
			clean := filepath.Clean(model.ExpandHome(root))
			if clean != "" && clean != "." {
				owned[clean] = true
			}
		}
	}
	return owned
}

func agentOwnsRepo(agent model.Agent, cleanRoot string) bool {
	if cleanRoot == "" || cleanRoot == "." {
		return false
	}
	if _, ok := agent.TouchedRepos[cleanRoot]; ok {
		return true
	}
	for _, tgt := range agent.Targets {
		if tgt.Kind != model.TargetKindFolder && filepath.Clean(model.ExpandHome(tgt.Path)) == cleanRoot {
			return true
		}
	}
	return strings.TrimSpace(agent.Cwd) != "" &&
		filepath.Clean(model.ExpandHome(agent.Cwd)) == cleanRoot
}

func bashCommandMentionsRepo(cmd, cleanRoot string) bool {
	if strings.TrimSpace(cmd) == "" || cleanRoot == "" || cleanRoot == "." {
		return false
	}
	if strings.Contains(cmd, cleanRoot) {
		return true
	}
	base := filepath.Base(cleanRoot)
	return base != "" && base != "." && base != string(filepath.Separator) && strings.Contains(cmd, base)
}

func (s *Server) handleHook(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in model.HookEventInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	curAgent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	eventName := in.Event
	if eventName == "" {
		eventName = in.HookEventName
	}

	hookCwd := strings.TrimSpace(in.Cwd)
	if hookCwd == "" {
		hookCwd = curAgent.Cwd
	}

	snapKey := id + ":bash"
	if strings.TrimSpace(in.ToolUseID) != "" {
		snapKey = id + ":" + strings.TrimSpace(in.ToolUseID)
	}

	extraRoots := make([]string, 0, len(curAgent.Targets)+len(curAgent.TouchedRepos))
	for _, tgt := range curAgent.Targets {
		if strings.TrimSpace(tgt.Path) != "" {
			extraRoots = append(extraRoots, tgt.Path)
		}
	}
	for root := range curAgent.TouchedRepos {
		extraRoots = append(extraRoots, root)
	}

	targetAdded := false
	touchUpdated := false
	refreshDiff := false
	exitedPlanMode := false
	planExecReminder := ""

	switch eventName {
	case "PreToolUse":
		if strings.EqualFold(in.ToolName, "Bash") {
			var bashArgs struct {
				Command string `json:"command"`
			}
			_ = json.Unmarshal(in.ToolInput, &bashArgs)
			if !isReadOnlyBashCommand(bashArgs.Command) {
				snaps := git.SnapshotWorkspaceDirty(r.Context(), hookCwd, extraRoots)
				s.saveBashSnapshot(snapKey, bashSnapEntry{
					rootDir:    hookCwd,
					extraRoots: extraRoots,
					repos:      snaps,
					at:         time.Now(),
				})
			}
		}

	case "PostToolUse":
		switch in.ToolName {
		case "Edit", "Write", "MultiEdit", "NotebookEdit":
			var args struct {
				FilePath     string `json:"file_path"`
				NotebookPath string `json:"notebook_path"`
			}
			_ = json.Unmarshal(in.ToolInput, &args)
			editedPath := strings.TrimSpace(args.FilePath)
			if editedPath == "" {
				editedPath = strings.TrimSpace(args.NotebookPath)
			}
			if editedPath != "" {
				isClaudePlanFile := strings.Contains(filepath.ToSlash(editedPath), "/.claude/plans/")
				if strings.EqualFold(in.ToolName, "Write") && isClaudePlanFile {
					resolvedPlanPath := model.ExpandHome(editedPath)
					if !filepath.IsAbs(resolvedPlanPath) && hookCwd != "" {
						resolvedPlanPath = filepath.Join(hookCwd, resolvedPlanPath)
					}
					if raw, err := os.ReadFile(resolvedPlanPath); err == nil && len(raw) <= 128*1024 {
						s.maybePublishFallbackPlan(id, string(raw))
					}
				}
				if repoRoot, relPath, ok := git.ResolveRepoFile(editedPath, hookCwd); ok {
					if !isClaudePlanFile {
						s.promoteDraftPlanToExecuting(id)
					}
					if updated, added, changed, err := s.store.RecordSessionTouch(id, repoRoot, relPath, relPath == ""); err == nil {
						curAgent = updated
						if added {
							targetAdded = true
						}
						if changed {
							touchUpdated = true
						}
						refreshDiff = true
					}
				}
			}

		case "ExitPlanMode":
			hadPlan := false
			if existing, err := s.store.GetPlan(id); err == nil && existing != nil {
				hadPlan = true
			}
			var args struct {
				Plan string `json:"plan"`
			}
			_ = json.Unmarshal(in.ToolInput, &args)
			if strings.TrimSpace(args.Plan) != "" {
				s.maybePublishFallbackPlan(id, args.Plan)
			}
			if hadPlan {
				s.promoteDraftPlanToExecuting(id)
			}
			exitedPlanMode = true

		case "Bash":
			var bashArgs struct {
				Command string `json:"command"`
			}
			_ = json.Unmarshal(in.ToolInput, &bashArgs)

			snap, ok := s.popBashSnapshot(snapKey)
			if !ok && snapKey != id+":bash" {
				snap, ok = s.popBashSnapshot(id + ":bash")
			}
			if ok {
				after := git.SnapshotWorkspaceDirty(r.Context(), snap.rootDir, snap.extraRoots)
				fileTouches, newRepos := git.DiffWorkspaceSnapshots(snap.repos, after)
				otherOwned := s.otherActiveSessionRepos(id)
				shouldAttribute := func(repoRoot string) bool {
					cleanRoot := filepath.Clean(model.ExpandHome(repoRoot))
					return agentOwnsRepo(curAgent, cleanRoot) ||
						!otherOwned[cleanRoot] ||
						bashCommandMentionsRepo(bashArgs.Command, cleanRoot)
				}
				for _, repoRoot := range newRepos {
					if !shouldAttribute(repoRoot) {
						continue
					}
					if updated, added, changed, err := s.store.RecordSessionTouch(id, repoRoot, "", true); err == nil {
						curAgent = updated
						if added {
							targetAdded = true
						}
						if changed {
							touchUpdated = true
						}
					}
				}
				for repoRoot, relPaths := range fileTouches {
					if !shouldAttribute(repoRoot) {
						continue
					}
					for _, rel := range relPaths {
						if updated, added, changed, err := s.store.RecordSessionTouch(id, repoRoot, rel, false); err == nil {
							curAgent = updated
							if added {
								targetAdded = true
							}
							if changed {
								touchUpdated = true
							}
						}
					}
				}
			}
			refreshDiff = touchUpdated || targetAdded || len(curAgent.TouchedRepos) > 0
			cmdLower := strings.ToLower(bashArgs.Command)
			isGHAPIPR := strings.Contains(cmdLower, "gh api") &&
				(strings.Contains(cmdLower, "pulls") ||
					strings.Contains(cmdLower, "review") ||
					strings.Contains(cmdLower, "comment") ||
					strings.Contains(cmdLower, "graphql"))
			if strings.Contains(cmdLower, "gh pr") || strings.Contains(cmdLower, "git push") || isGHAPIPR {
				s.invalidatePRCache(id)
				go s.refreshAgentPRs(id)
			}
		}

	case "Stop":
		refreshDiff = len(curAgent.TouchedRepos) > 0
	}

	if eventName == "PreToolUse" || eventName == "PostToolUse" {
		log.Printf("hook agent=%s event=%s tool=%s cwd=%q targetAdded=%v changed=%v", id, eventName, in.ToolName, hookCwd, targetAdded, touchUpdated)
	}

	if targetAdded && s.watcher != nil {
		s.watcher.SyncAgent(curAgent)
	}

	prevStatus := curAgent.Status
	prevDetail := curAgent.StatusDetail
	prevSessionID := curAgent.ClaudeSessionID

	status := in.Status
	if status == "" {
		switch eventName {
		case "Stop", "SessionStart":
			status = model.AgentStatusIdle
		case "Notification", "PermissionRequest":
			status = model.AgentStatusNeedsAttention
		default:
			status = model.AgentStatusWorking
		}
	}

	update := model.UpdateAgentInput{Status: &status}
	detail := in.Detail
	if detail == "" {
		detail = in.Message
	}
	if detail == "" && eventName == "PostToolUse" && in.ToolName != "" {
		detail = "Used " + in.ToolName
	}
	if detail != "" {
		update.StatusDetail = &detail
	}
	if sid := strings.TrimSpace(in.SessionID); sid != "" && eventName != "SessionStart" && sid != prevSessionID {
		update.ClaudeSessionID = &sid
	}
	if in.TranscriptPath != "" && (eventName == "Stop" || eventName == "PostToolUse" || eventName == "PreCompact") {
		if totalTok, pct, ok := readTranscriptContextUsage(in.TranscriptPath); ok {
			update.ContextTokens = &totalTok
			update.ContextPercent = &pct
		}
	}

	agent, err := s.store.UpdateAgent(id, update)
	if err != nil {
		writeStoreError(w, err)
		return
	}

	statusChanged := agent.Status != prevStatus || agent.StatusDetail != prevDetail || agent.ClaudeSessionID != prevSessionID || agent.ContextPercent != curAgent.ContextPercent
	if touchUpdated || targetAdded || statusChanged {
		s.broker.Publish(events.Event{
			Type:    "agent.updated",
			AgentID: id,
			Payload: agent,
		})
	}
	if refreshDiff {
		go s.refreshAgentDiff(id)
	}
	if eventName == "UserPromptSubmit" && !promptRequestsReview(in.Prompt) && !promptRequestsPlan(in.Prompt) {
		if plan, err := s.store.GetPlan(id); err == nil && plan != nil && promptApprovesExecution(in.Prompt) {
			if plan.Status == model.PlanStatusDraft || plan.Status == model.PlanStatusApproved {
				if promoted, ok := s.promoteDraftPlanToExecuting(id); ok {
					plan = &promoted
				}
			}
			if plan.Status == model.PlanStatusExecuting {
				planExecReminder = formatPlanExecutionReminder(*plan)
			}
		}
	}
	if r.URL.Query().Get("claude") == "1" {
		switch {
		case eventName == "SessionStart":
			writeJSON(w, http.StatusOK, map[string]any{})
			return
		case eventName == "PreCompact":
			plan, _ := s.store.GetPlan(id)
			issues, _ := s.store.GetIssues(id)
			if rem := formatPreCompactReminder(plan, issues); rem != "" {
				writeJSON(w, http.StatusOK, map[string]any{
					"hookSpecificOutput": map[string]any{
						"hookEventName":     "PreCompact",
						"additionalContext": rem,
					},
				})
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{})
			return
		case eventName == "UserPromptSubmit":
			var hints []string
			switch {
			case promptRequestsReview(in.Prompt):
				log.Printf("hook agent=%s event=UserPromptSubmit injectedReviewHint=true", id)
				hints = append(hints, `HARBOR REVIEW: Publish findings via mcp__harbor__harbor_raise_issues (with pr metadata for PRs), resolve old ones via harbor_update_issue, and keep terminal reply brief.`)
			case promptRequestsPlan(in.Prompt):
				log.Printf("hook agent=%s event=UserPromptSubmit injectedPlanHint=true", id)
				hints = append(hints, `HARBOR PLAN: Publish concise pointer steps via mcp__harbor__harbor_submit_plan and reply in 1-2 lines pointing to the Plan tab.`)
			case planExecReminder != "":
				log.Printf("hook agent=%s event=UserPromptSubmit injectedPlanExecHint=true", id)
				hints = append(hints, planExecReminder)
			}
			if store.NeedsAutoTitle(agent) && promptHasTopicForTitle(in.Prompt) {
				log.Printf("hook agent=%s event=UserPromptSubmit injectedTitleHint=true", id)
				hints = append(hints, fmt.Sprintf(
					`HARBOR TITLE: Session still uses default name %q. Load and call mcp__harbor__harbor_rename_session with a concise 2-4 word title or ticket ID for this task.`,
					agent.Name,
				))
			}
			if len(hints) > 0 {
				writeJSON(w, http.StatusOK, map[string]any{
					"hookSpecificOutput": map[string]any{
						"hookEventName":     "UserPromptSubmit",
						"additionalContext": strings.Join(hints, "\n"),
					},
				})
				return
			}
			writeJSON(w, http.StatusOK, map[string]any{})
			return
		case eventName == "PostToolUse" && exitedPlanMode:
			if plan, err := s.store.GetPlan(id); err == nil && plan != nil {
				if rem := formatPlanExecutionReminder(*plan); rem != "" {
					writeJSON(w, http.StatusOK, map[string]any{
						"hookSpecificOutput": map[string]any{
							"hookEventName":     "PostToolUse",
							"additionalContext": rem,
						},
					})
					return
				}
			}
			writeJSON(w, http.StatusOK, map[string]any{})
			return
		default:
			writeJSON(w, http.StatusOK, map[string]any{})
			return
		}
	}
	writeJSON(w, http.StatusOK, agent)
}
