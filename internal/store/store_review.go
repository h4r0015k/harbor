package store

import (
	"fmt"
	"path/filepath"
	"slices"
	"strconv"
	"strings"

	"harbor/internal/model"
)

func (s *Store) GetPlan(agentID string) (*model.AgentPlan, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}
	plan := s.snap.Plans[agentID]
	if plan == nil {
		return nil, nil
	}
	cp := clonePlan(*plan)
	return &cp, nil
}

func (s *Store) GetPlanHistory(agentID string) ([]model.AgentPlan, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}
	history := s.snap.PlanHistory[agentID]
	out := make([]model.AgentPlan, len(history))
	for i, p := range history {
		out[i] = clonePlan(p)
	}
	return out, nil
}

func (s *Store) UpsertPlan(agentID string, plan model.AgentPlan) (model.AgentPlan, error) {
	if strings.TrimSpace(plan.Title) == "" {
		return model.AgentPlan{}, fmt.Errorf("%w: plan title is required", ErrInvalidInput)
	}
	if plan.Status == "" {
		plan.Status = model.PlanStatusDraft
	} else if !model.ValidPlanStatus(plan.Status) {
		return model.AgentPlan{}, fmt.Errorf("%w: invalid plan status %q", ErrInvalidInput, plan.Status)
	}
	for i := range plan.Steps {
		if plan.Steps[i].Status == "" {
			plan.Steps[i].Status = "pending"
		} else if !model.ValidPlanStepStatus(plan.Steps[i].Status) {
			return model.AgentPlan{}, fmt.Errorf("%w: invalid step status %q", ErrInvalidInput, plan.Steps[i].Status)
		}
		if plan.Steps[i].ID == "" {
			plan.Steps[i].ID = fmt.Sprintf("step-%d", i+1)
		}
	}

	if len(plan.DecisionOptions) > 0 {
		cleanedOpts := make([]model.PlanDecisionOption, 0, len(plan.DecisionOptions))
		for _, opt := range plan.DecisionOptions {
			q := strings.TrimSpace(opt.Question)
			if q == "" {
				continue
			}
			var choices []string
			for _, c := range opt.Options {
				if trimmed := strings.TrimSpace(c); trimmed != "" {
					choices = append(choices, trimmed)
				}
			}
			if len(choices) == 0 {
				continue
			}
			cleanedOpts = append(cleanedOpts, model.PlanDecisionOption{
				Question:    q,
				Options:     choices,
				Recommended: strings.TrimSpace(opt.Recommended),
			})
		}
		plan.DecisionOptions = cleanedOpts
	}

	if len(plan.Verification) > 0 {
		cleanedVerify := make([]model.PlanVerificationItem, 0, len(plan.Verification))
		for _, v := range plan.Verification {
			label := strings.TrimSpace(v.Label)
			cmd := strings.TrimSpace(v.Command)
			if label == "" && cmd == "" {
				continue
			}
			if label == "" {
				label = cmd
			}
			st := strings.TrimSpace(v.Status)
			if st == "" {
				st = "pending"
			} else if !model.ValidPlanVerificationStatus(st) {
				return model.AgentPlan{}, fmt.Errorf("%w: invalid verification status %q", ErrInvalidInput, v.Status)
			}
			vid := strings.TrimSpace(v.ID)
			if vid == "" {
				vid = fmt.Sprintf("verify-%d", len(cleanedVerify)+1)
			}
			cleanedVerify = append(cleanedVerify, model.PlanVerificationItem{
				ID:      vid,
				Label:   label,
				Command: cmd,
				Status:  st,
				Note:    strings.TrimSpace(v.Note),
			})
		}
		plan.Verification = cleanedVerify
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	idx := s.agentIndexLocked(agentID)
	if idx == -1 {
		return model.AgentPlan{}, ErrNotFound
	}

	existing := s.snap.Plans[agentID]
	if plan.ID == "" {
		if existing != nil && existing.ID != "" {
			plan.ID = existing.ID
		} else {
			plan.ID = fmt.Sprintf("plan-%s", shortRand())
		}
	}
	plan.AgentID = agentID
	if plan.Version <= 0 {
		if existing != nil {
			plan.Version = existing.Version + 1
		} else {
			plan.Version = 1
		}
	}
	if plan.Questions == nil {
		plan.Questions = []string{}
	}
	if plan.Risks == nil {
		plan.Risks = []string{}
	}
	if plan.Steps == nil {
		plan.Steps = []model.PlanStep{}
	}
	plan.UpdatedAt = "just now"

	if existing != nil && plan.Version > existing.Version {
		hist := s.snap.PlanHistory[agentID]
		if len(hist) == 0 || hist[len(hist)-1].Version != existing.Version {
			hist = append(hist, clonePlan(*existing))
			if len(hist) > 10 {
				hist = hist[len(hist)-10:]
			}
			s.snap.PlanHistory[agentID] = hist
			if err := s.savePlanHistoryLocked(agentID); err != nil {
				return model.AgentPlan{}, err
			}
		}
	}

	stored := clonePlan(plan)
	prevApproved := existing != nil && existing.Status == model.PlanStatusApproved
	s.snap.Plans[agentID] = &stored

	if plan.Status == model.PlanStatusDraft {
		s.snap.Agents[idx].Status = model.AgentStatusNeedsAttention
		s.snap.Agents[idx].StatusDetail = fmt.Sprintf("Plan v%d ready for review", plan.Version)
	} else if plan.Status == model.PlanStatusExecuting {
		s.snap.Agents[idx].Status = model.AgentStatusWorking
		s.snap.Agents[idx].StatusDetail = fmt.Sprintf("Executing Plan v%d", plan.Version)
	}
	s.snap.Agents[idx].UpdatedAt = s.nextTimestampLocked()

	if err := s.saveLocked(); err != nil {
		return model.AgentPlan{}, err
	}
	if plan.Status == model.PlanStatusApproved && !prevApproved {
		s.RecordActivity(ActivityPlanApproved, agentID)
	}
	return clonePlan(stored), nil
}

func (s *Store) UpdatePlanStep(agentID, stepID, status string) (model.AgentPlan, error) {
	if !model.ValidPlanStepStatus(status) {
		return model.AgentPlan{}, fmt.Errorf("%w: invalid step status %q", ErrInvalidInput, status)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return model.AgentPlan{}, ErrNotFound
	}
	plan := s.snap.Plans[agentID]
	if plan == nil {
		return model.AgentPlan{}, ErrNotFound
	}

	sIdx := slices.IndexFunc(plan.Steps, func(st model.PlanStep) bool {
		return st.ID == stepID
	})
	if sIdx == -1 {
		return model.AgentPlan{}, ErrNotFound
	}
	plan.Steps[sIdx].Status = status
	if (status == "in_progress" || status == "done") &&
		(plan.Status == model.PlanStatusDraft || plan.Status == model.PlanStatusApproved) {
		plan.Status = model.PlanStatusExecuting
	}
	if len(plan.Steps) > 0 {
		allFinished := true
		anyDone := false
		for _, st := range plan.Steps {
			if st.Status == "done" {
				anyDone = true
			} else if st.Status != "skipped" {
				allFinished = false
				break
			}
		}
		if allFinished && anyDone {
			plan.Status = model.PlanStatusCompleted
		} else if plan.Status == model.PlanStatusCompleted && (status == "pending" || status == "in_progress") {
			plan.Status = model.PlanStatusExecuting
		}
	}
	plan.UpdatedAt = "just now"

	if err := s.saveLocked(); err != nil {
		return model.AgentPlan{}, err
	}
	return clonePlan(*plan), nil
}

func (s *Store) UpdatePlanVerificationBatch(agentID string, updates []model.VerificationUpdateInput) (model.AgentPlan, int, error) {
	if len(updates) == 0 {
		return model.AgentPlan{}, 0, fmt.Errorf("%w: updates cannot be empty", ErrInvalidInput)
	}

	type parsedVerification struct {
		upd    model.VerificationUpdateInput
		status string
		note   string
	}
	parsed := make([]parsedVerification, 0, len(updates))
	for _, u := range updates {
		status, ok := model.NormalizePlanVerificationStatus(u.Status)
		if !ok {
			return model.AgentPlan{}, 0, fmt.Errorf("%w: invalid verification status %q", ErrInvalidInput, u.Status)
		}
		parsed = append(parsed, parsedVerification{
			upd:    u,
			status: status,
			note:   strings.TrimSpace(u.Note),
		})
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return model.AgentPlan{}, 0, ErrNotFound
	}
	plan := s.snap.Plans[agentID]
	if plan == nil {
		return model.AgentPlan{}, 0, ErrNotFound
	}

	matchedCount := 0
	for _, item := range parsed {
		u := item.upd
		matchIdx := -1

		if id := strings.TrimSpace(u.ID); id != "" {
			for i := range plan.Verification {
				if plan.Verification[i].ID == id {
					matchIdx = i
					break
				}
			}
		}

		cleanLabel := strings.ToLower(strings.TrimSpace(u.Label))
		if matchIdx == -1 && cleanLabel != "" {
			for i := range plan.Verification {
				lbl := strings.ToLower(strings.TrimSpace(plan.Verification[i].Label))
				cmd := strings.ToLower(strings.TrimSpace(plan.Verification[i].Command))
				if lbl == cleanLabel || cmd == cleanLabel {
					matchIdx = i
					break
				}
			}
		}
		if matchIdx == -1 && cleanLabel != "" {
			for i := range plan.Verification {
				lbl := strings.ToLower(strings.TrimSpace(plan.Verification[i].Label))
				cmd := strings.ToLower(strings.TrimSpace(plan.Verification[i].Command))
				if strings.Contains(lbl, cleanLabel) || strings.Contains(cleanLabel, lbl) ||
					(cmd != "" && (strings.Contains(cmd, cleanLabel) || strings.Contains(cleanLabel, cmd))) {
					matchIdx = i
					break
				}
			}
		}

		if matchIdx == -1 {
			continue
		}

		plan.Verification[matchIdx].Status = item.status
		plan.Verification[matchIdx].Note = item.note
		matchedCount++
	}

	if matchedCount == 0 {
		return model.AgentPlan{}, 0, fmt.Errorf("%w: no matching verification items found", ErrNotFound)
	}

	plan.UpdatedAt = "just now"
	if err := s.saveLocked(); err != nil {
		return model.AgentPlan{}, 0, err
	}
	return clonePlan(*plan), matchedCount, nil
}

// PromoteDraftPlanToExecuting advances an agent's active draft/approved plan to executing.
func (s *Store) PromoteDraftPlanToExecuting(agentID string) (model.AgentPlan, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return model.AgentPlan{}, false, ErrNotFound
	}
	plan := s.snap.Plans[agentID]
	if plan == nil || (plan.Status != model.PlanStatusDraft && plan.Status != model.PlanStatusApproved) {
		return model.AgentPlan{}, false, nil
	}

	plan.Status = model.PlanStatusExecuting
	plan.UpdatedAt = "just now"
	if err := s.saveLocked(); err != nil {
		return model.AgentPlan{}, false, err
	}
	return clonePlan(*plan), true, nil
}

func (s *Store) GetIssues(agentID string) ([]model.ReviewIssue, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}
	return cloneIssues(s.snap.Issues[agentID]), nil
}

func issuePRScope(repo string, number int) string {
	cleanRepo := strings.ToLower(strings.TrimSpace(repo))
	if cleanRepo == "" || number <= 0 {
		return ""
	}
	return cleanRepo + "#" + strconv.Itoa(number)
}

func (s *Store) UpsertIssues(agentID string, incoming []model.ReviewIssue) ([]model.ReviewIssue, error) {
	return s.UpsertIssuesScoped(agentID, incoming, nil, false)
}

func (s *Store) UpsertIssuesScoped(agentID string, incoming []model.ReviewIssue, scopePR *model.PRReviewContext, replaceAll bool) ([]model.ReviewIssue, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	idx := s.agentIndexLocked(agentID)
	if idx == -1 {
		return nil, ErrNotFound
	}

	incomingScopes := make(map[string]bool)
	if scopePR != nil {
		repo, num, _ := model.NormalizePRContext(scopePR.Repo, scopePR.Number, scopePR.URL)
		if sc := issuePRScope(repo, num); sc != "" {
			incomingScopes[sc] = true
		}
	}
	for _, iss := range incoming {
		repo, num, _ := model.NormalizePRContext(iss.PRRepo, iss.PRNumber, iss.PRURL)
		if sc := issuePRScope(repo, num); sc != "" {
			incomingScopes[sc] = true
		}
	}
	preserveOtherPRs := !replaceAll && len(incomingScopes) > 0

	agent := s.snap.Agents[idx]
	type prevIssueEntry struct {
		id         string
		filePath   string
		title      string
		scope      string
		status     model.IssueStatus
		resolution string
		commentID  int64
		commentURL string
		raw        model.ReviewIssue
	}
	existingByID := make(map[string]prevIssueEntry, len(s.snap.Issues[agentID]))
	existingByKey := make(map[string]prevIssueEntry, len(s.snap.Issues[agentID]))
	prevList := make([]prevIssueEntry, 0, len(s.snap.Issues[agentID]))
	issueKey := func(iss model.ReviewIssue) string {
		cleanTitle := strings.ToLower(strings.TrimSpace(iss.Title))
		return fmt.Sprintf("%s|%d|%s|%d|%s", strings.ToLower(strings.TrimSpace(iss.PRRepo)), iss.PRNumber, normalizeIssueMatchPath(iss.FilePath), iss.LineNumber, cleanTitle)
	}
	var kept []model.ReviewIssue
	usedIDs := make(map[string]bool, len(s.snap.Issues[agentID]))
	for _, old := range s.snap.Issues[agentID] {
		normOld, _ := model.SanitizeRaisedIssue(old)
		normOld.PRRepo, normOld.PRNumber, normOld.PRURL = model.NormalizePRContext(normOld.PRRepo, normOld.PRNumber, normOld.PRURL)
		oldScope := issuePRScope(normOld.PRRepo, normOld.PRNumber)
		if preserveOtherPRs && oldScope != "" && !incomingScopes[oldScope] {
			kept = append(kept, normOld)
			if normOld.ID != "" {
				usedIDs[normOld.ID] = true
			}
			continue
		}
		entry := prevIssueEntry{
			id:         normOld.ID,
			filePath:   normOld.FilePath,
			title:      strings.TrimSpace(normOld.Title),
			scope:      oldScope,
			status:     normOld.Status,
			resolution: normOld.Resolution,
			commentID:  normOld.GitHubCommentID,
			commentURL: normOld.GitHubCommentURL,
			raw:        normOld,
		}
		if normOld.ID != "" {
			existingByID[normOld.ID] = entry
		}
		existingByKey[issueKey(normOld)] = entry
		prevList = append(prevList, entry)
	}

	matchedPrevIDs := make(map[string]bool, len(prevList))
	resolved := make([]model.ReviewIssue, 0, len(incoming))
	for i, iss := range incoming {
		iss, _ = model.SanitizeRaisedIssue(iss)
		if strings.TrimSpace(iss.Title) == "" {
			return nil, fmt.Errorf("%w: issue title is required", ErrInvalidInput)
		}
		if iss.Severity == "" {
			iss.Severity = model.SeverityMedium
		} else if !model.ValidIssueSeverity(iss.Severity) {
			return nil, fmt.Errorf("%w: invalid issue severity %q", ErrInvalidInput, iss.Severity)
		}
		if iss.Status != "" && !model.ValidIssueStatus(iss.Status) {
			return nil, fmt.Errorf("%w: invalid issue status %q", ErrInvalidInput, iss.Status)
		}
		iss.AgentID = agentID
		iss.PRRepo, iss.PRNumber, iss.PRURL = model.NormalizePRContext(iss.PRRepo, iss.PRNumber, iss.PRURL)

		var prev prevIssueEntry
		hasPrev := false
		if iss.ID != "" {
			prev, hasPrev = existingByID[iss.ID]
		}
		if !hasPrev {
			prev, hasPrev = existingByKey[issueKey(iss)]
		}
		if !hasPrev {
			issScope := issuePRScope(iss.PRRepo, iss.PRNumber)
			cleanTitle := strings.TrimSpace(iss.Title)
			for _, candidate := range prevList {
				if !strings.EqualFold(candidate.title, cleanTitle) {
					continue
				}
				if !issuePathsMatch(candidate.filePath, iss.FilePath) {
					continue
				}
				if candidate.scope != "" && issScope != "" && candidate.scope != issScope {
					continue
				}
				prev = candidate
				hasPrev = true
				break
			}
		}

		if hasPrev && prev.id != "" {
			matchedPrevIDs[prev.id] = true
			if iss.ID == "" && !usedIDs[prev.id] {
				iss.ID = prev.id
			}
		}
		if iss.ID == "" {
			iss.ID = fmt.Sprintf("iss-%s-%d", shortRand(), i+1)
		}
		if usedIDs[iss.ID] {
			candidate := iss.ID
			if iss.PRNumber > 0 {
				candidate = fmt.Sprintf("%s-pr%d", iss.ID, iss.PRNumber)
			}
			if usedIDs[candidate] {
				candidate = fmt.Sprintf("iss-%s-%d", shortRand(), i+1)
			}
			iss.ID = candidate
		}
		usedIDs[iss.ID] = true
		if iss.EndLine <= iss.LineNumber {
			iss.EndLine = 0
		}
		if iss.DiffSide != "" {
			if strings.EqualFold(strings.TrimSpace(iss.DiffSide), "LEFT") {
				iss.DiffSide = "LEFT"
			} else {
				iss.DiffSide = "RIGHT"
			}
		}
		if iss.TargetID == "" {
			for _, tgt := range agent.Targets {
				if tgt.Name == iss.TargetName {
					iss.TargetID = tgt.ID
					break
				}
			}
			if iss.TargetID == "" && len(agent.Targets) > 0 {
				iss.TargetID = agent.Targets[0].ID
				if iss.TargetName == "" {
					iss.TargetName = agent.Targets[0].Name
				}
			}
		}
		if iss.Category == "" {
			iss.Category = "bug"
		}
		if hasPrev {
			if iss.Status == "" {
				if prev.status != model.IssueStatusOpen && prev.status != "" {
					iss.Status = prev.status
				} else {
					iss.Status = model.IssueStatusOpen
				}
			} else if iss.Status == model.IssueStatusOpen && prev.status != model.IssueStatusOpen && prev.status != "" {
				iss.Status = prev.status
			}
			if iss.Resolution == "" && iss.Status != model.IssueStatusOpen {
				iss.Resolution = prev.resolution
			}
			if iss.GitHubCommentID == 0 && prev.commentID != 0 {
				iss.GitHubCommentID = prev.commentID
				iss.GitHubCommentURL = prev.commentURL
			}
		} else if iss.Status == "" {
			iss.Status = model.IssueStatusOpen
		}
		if iss.CreatedAt == "" {
			iss.CreatedAt = "just now"
		}
		resolved = append(resolved, iss)
	}

	if !replaceAll {
		for _, entry := range prevList {
			if matchedPrevIDs[entry.id] {
				continue
			}
			if len(incoming) > 0 || (entry.status == model.IssueStatusDismissed &&
				strings.EqualFold(strings.TrimSpace(entry.resolution), "dismissed by user")) {
				kept = append(kept, entry.raw)
			}
		}
	}

	merged := make([]model.ReviewIssue, 0, len(kept)+len(resolved))
	merged = append(merged, kept...)
	merged = append(merged, resolved...)

	slices.SortStableFunc(merged, func(a, b model.ReviewIssue) int {
		if rA, rB := model.IssueSeverityRank(a.Severity), model.IssueSeverityRank(b.Severity); rA != rB {
			return rA - rB
		}
		if c := strings.Compare(a.FilePath, b.FilePath); c != 0 {
			return c
		}
		return a.LineNumber - b.LineNumber
	})

	s.snap.Issues[agentID] = merged
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	return cloneIssues(merged), nil
}

func (s *Store) RecordIssuesGitHubComment(agentID string, issueIDs []string, commentID int64, commentURL string) ([]model.ReviewIssue, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}
	want := make(map[string]struct{}, len(issueIDs))
	for _, id := range issueIDs {
		want[id] = struct{}{}
	}
	issues := s.snap.Issues[agentID]
	matched := 0
	trimmedURL := strings.TrimSpace(commentURL)
	for i := range issues {
		if _, ok := want[issues[i].ID]; ok {
			issues[i].GitHubCommentID = commentID
			issues[i].GitHubCommentURL = trimmedURL
			matched++
		}
	}
	if matched == 0 {
		return nil, ErrNotFound
	}

	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	return cloneIssues(issues), nil
}

func normalizeIssueMatchPath(p string) string {
	s := strings.TrimSpace(filepath.ToSlash(p))
	s = strings.TrimPrefix(s, "./")
	s = strings.TrimPrefix(s, "/")
	return s
}

func issuePathsMatch(a, b string) bool {
	na, nb := normalizeIssueMatchPath(a), normalizeIssueMatchPath(b)
	if na == "" || nb == "" {
		return false
	}
	return na == nb || strings.HasSuffix(na, "/"+nb) || strings.HasSuffix(nb, "/"+na)
}

func (s *Store) UpdateIssuesBatch(agentID string, updates []model.IssueUpdateInput) ([]model.ReviewIssue, int, error) {
	issues, matched, _, err := s.UpdateIssuesBatchOpts(agentID, updates, false)
	return issues, matched, err
}

func (s *Store) UpdateIssuesBatchOpts(agentID string, updates []model.IssueUpdateInput, protectUserDismissed bool) ([]model.ReviewIssue, int, int, error) {
	if len(updates) == 0 {
		return nil, 0, 0, fmt.Errorf("%w: updates cannot be empty", ErrInvalidInput)
	}

	type parsedUpdate struct {
		upd        model.IssueUpdateInput
		status     model.IssueStatus
		resolution string
	}
	parsed := make([]parsedUpdate, 0, len(updates))
	for _, u := range updates {
		status, label, ok := model.NormalizeIssueStatus(u.Status)
		if !ok {
			return nil, 0, 0, fmt.Errorf("%w: invalid issue status %q", ErrInvalidInput, u.Status)
		}
		resLabel := strings.TrimSpace(u.Resolution)
		if status == model.IssueStatusOpen {
			resLabel = ""
		} else if resLabel == "" {
			resLabel = label
		}
		parsed = append(parsed, parsedUpdate{
			upd:        u,
			status:     status,
			resolution: resLabel,
		})
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, 0, 0, ErrNotFound
	}

	issues := s.snap.Issues[agentID]
	matchedCount := 0
	skippedUserDismissed := 0
	for _, item := range parsed {
		u := item.upd
		matchIdx := -1

		if id := strings.TrimSpace(u.IssueID); id != "" {
			for i := range issues {
				if issues[i].ID == id {
					matchIdx = i
					break
				}
			}
		}

		if matchIdx == -1 && strings.TrimSpace(u.FilePath) != "" && u.LineNumber > 0 {
			for i := range issues {
				if issuePathsMatch(issues[i].FilePath, u.FilePath) && issues[i].LineNumber == u.LineNumber {
					matchIdx = i
					break
				}
			}
		}

		cleanTitle := strings.ToLower(strings.TrimSpace(u.Title))
		if matchIdx == -1 && strings.TrimSpace(u.FilePath) != "" && cleanTitle != "" {
			for i := range issues {
				t := strings.ToLower(strings.TrimSpace(issues[i].Title))
				if issuePathsMatch(issues[i].FilePath, u.FilePath) && (t == cleanTitle || strings.Contains(t, cleanTitle) || strings.Contains(cleanTitle, t)) {
					matchIdx = i
					break
				}
			}
		}

		if matchIdx == -1 && cleanTitle != "" {
			for i := range issues {
				t := strings.ToLower(strings.TrimSpace(issues[i].Title))
				if t == cleanTitle || strings.Contains(t, cleanTitle) || strings.Contains(cleanTitle, t) {
					matchIdx = i
					break
				}
			}
		}

		if matchIdx == -1 {
			continue
		}

		if protectUserDismissed &&
			item.status == model.IssueStatusOpen &&
			issues[matchIdx].Status == model.IssueStatusDismissed &&
			strings.EqualFold(strings.TrimSpace(issues[matchIdx].Resolution), "dismissed by user") {
			skippedUserDismissed++
			continue
		}

		issues[matchIdx].Status = item.status
		issues[matchIdx].Resolution = item.resolution
		matchedCount++
	}

	if matchedCount == 0 && skippedUserDismissed == 0 {
		return nil, 0, 0, fmt.Errorf("%w: no matching issues found", ErrNotFound)
	}
	if matchedCount == 0 {
		return cloneIssues(issues), 0, skippedUserDismissed, nil
	}

	if err := s.saveLocked(); err != nil {
		return nil, 0, 0, err
	}
	return cloneIssues(issues), matchedCount, skippedUserDismissed, nil
}

func (s *Store) GetTests(agentID string) ([]model.TestCase, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}
	return cloneTests(s.snap.Tests[agentID]), nil
}

func (s *Store) UpsertTests(agentID string, incoming []model.TestCase, replace bool) ([]model.TestCase, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}

	existing := s.snap.Tests[agentID]
	var next []model.TestCase
	if !replace && len(existing) > 0 {
		next = cloneTests(existing)
	}

	findIndex := func(id, title string) int {
		if id != "" {
			for i := range next {
				if next[i].ID == id {
					return i
				}
			}
		}
		if title != "" {
			lower := strings.ToLower(title)
			for i := range next {
				if strings.ToLower(next[i].Title) == lower {
					return i
				}
			}
		}
		return -1
	}

	existingByID := make(map[string]model.TestCase, len(existing))
	existingByTitle := make(map[string]model.TestCase, len(existing))
	for _, tc := range existing {
		if tc.ID != "" {
			existingByID[tc.ID] = tc
		}
		if tc.Title != "" {
			existingByTitle[strings.ToLower(tc.Title)] = tc
		}
	}

	for _, raw := range incoming {
		rawStatusSpecified := strings.TrimSpace(string(raw.Status)) != ""
		tc := model.NormalizeTestCase(raw)
		if tc.Title == "" {
			continue
		}

		prev, hasPrev := existingByID[tc.ID]
		if !hasPrev {
			prev, hasPrev = existingByTitle[strings.ToLower(tc.Title)]
		}
		if hasPrev {
			if tc.ID == "" {
				tc.ID = prev.ID
			}
			if !rawStatusSpecified && prev.Status != "" && prev.Status != model.TestStatusPending {
				tc.Status = prev.Status
				if tc.Evidence == "" {
					tc.Evidence = prev.Evidence
				}
			}
		}
		if tc.ID == "" {
			tc.ID = fmt.Sprintf("tc-%s", shortRand())
		}
		if tc.UpdatedAt == "" {
			tc.UpdatedAt = "just now"
		}

		if !replace {
			if idx := findIndex(tc.ID, tc.Title); idx != -1 {
				next[idx] = tc
				continue
			}
		}
		next = append(next, tc)
	}

	s.snap.Tests[agentID] = next
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	return cloneTests(next), nil
}

func (s *Store) UpdateTestsBatch(agentID string, updates []model.TestUpdateInput) ([]model.TestCase, int, error) {
	if len(updates) == 0 {
		return nil, 0, fmt.Errorf("%w: updates cannot be empty", ErrInvalidInput)
	}
	for _, u := range updates {
		status := model.TestStatus(strings.ToLower(strings.TrimSpace(string(u.Status))))
		if !model.ValidTestStatus(status) {
			return nil, 0, fmt.Errorf("%w: invalid test status %q", ErrInvalidInput, u.Status)
		}
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, 0, ErrNotFound
	}

	tests := s.snap.Tests[agentID]
	matchedCount := 0
	newlyPassed := 0
	for _, u := range updates {
		status := model.TestStatus(strings.ToLower(strings.TrimSpace(string(u.Status))))
		matchIdx := -1
		if id := strings.TrimSpace(u.TestID); id != "" {
			for i := range tests {
				if tests[i].ID == id {
					matchIdx = i
					break
				}
			}
		}
		cleanTitle := strings.ToLower(strings.TrimSpace(u.Title))
		if matchIdx == -1 && cleanTitle != "" {
			for i := range tests {
				if strings.ToLower(strings.TrimSpace(tests[i].Title)) == cleanTitle {
					matchIdx = i
					break
				}
			}
		}
		if matchIdx == -1 && cleanTitle != "" {
			for i := range tests {
				t := strings.ToLower(strings.TrimSpace(tests[i].Title))
				if strings.Contains(t, cleanTitle) || strings.Contains(cleanTitle, t) {
					matchIdx = i
					break
				}
			}
		}
		if matchIdx == -1 {
			continue
		}
		if status == model.TestStatusPassed && tests[matchIdx].Status != model.TestStatusPassed {
			newlyPassed++
		}
		tests[matchIdx].Status = status
		if u.Evidence != nil {
			tests[matchIdx].Evidence = strings.TrimSpace(*u.Evidence)
		}
		tests[matchIdx].UpdatedAt = "just now"
		matchedCount++
	}

	if matchedCount == 0 {
		return nil, 0, fmt.Errorf("%w: no matching tests found", ErrNotFound)
	}

	if err := s.saveLocked(); err != nil {
		return nil, 0, err
	}
	for i := 0; i < newlyPassed; i++ {
		s.RecordActivity(ActivityTestPassed, agentID)
	}
	return cloneTests(tests), matchedCount, nil
}

func (s *Store) DeleteTest(agentID, testID string) ([]model.TestCase, error) {
	id := strings.TrimSpace(testID)
	if id == "" {
		return nil, fmt.Errorf("%w: test id is required", ErrInvalidInput)
	}

	s.mu.Lock()
	defer s.mu.Unlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}

	tests := s.snap.Tests[agentID]
	idx := -1
	for i := range tests {
		if tests[i].ID == id {
			idx = i
			break
		}
	}
	if idx == -1 {
		return nil, ErrNotFound
	}
	tests = slices.Delete(tests, idx, idx+1)
	s.snap.Tests[agentID] = tests
	if err := s.saveLocked(); err != nil {
		return nil, err
	}
	return cloneTests(tests), nil
}

func (s *Store) GetPRs(agentID string) ([]model.PullRequest, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()

	if s.agentIndexLocked(agentID) == -1 {
		return nil, ErrNotFound
	}
	return clonePRs(s.snap.PRs[agentID]), nil
}

