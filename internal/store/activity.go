package store

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"time"

	"harbor/internal/model"
)

const (
	ActivitySessionStarted  = "session_started"
	ActivityPlanApproved    = "plan_approved"
	ActivityTestPassed      = "test_passed"
	ActivityCommentPosted   = "comment_posted"
	ActivityDeployTriggered = "deploy_triggered"
)

type activityEvent struct {
	Timestamp time.Time `json:"ts"`
	Kind      string    `json:"kind"`
	AgentID   string    `json:"agentId,omitempty"`
}

func (s *Store) activityPath() string {
	if s.dataPath == "" {
		return ""
	}
	return filepath.Join(filepath.Dir(s.dataPath), "activity.jsonl")
}

func (s *Store) loadActivities() {
	p := s.activityPath()
	if p == "" {
		return
	}
	f, err := os.Open(p)
	if err != nil {
		return
	}
	defer func() { _ = f.Close() }()

	cutoff := time.Now().Add(-7 * 24 * time.Hour)
	scanner := bufio.NewScanner(f)
	for scanner.Scan() {
		line := strings.TrimSpace(scanner.Text())
		if line == "" {
			continue
		}
		var ev activityEvent
		if err := json.Unmarshal([]byte(line), &ev); err != nil {
			continue
		}
		if ev.Timestamp.Before(cutoff) {
			continue
		}
		s.activities = append(s.activities, ev)
	}
}

func (s *Store) RecordActivity(kind, agentID string) {
	kind = strings.TrimSpace(kind)
	if kind == "" {
		return
	}
	ev := activityEvent{
		Timestamp: time.Now(),
		Kind:      kind,
		AgentID:   strings.TrimSpace(agentID),
	}

	s.activityMu.Lock()
	defer s.activityMu.Unlock()

	s.activities = append(s.activities, ev)

	p := s.activityPath()
	if p == "" {
		return
	}
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		return
	}
	raw, err := json.Marshal(ev)
	if err != nil {
		return
	}
	f, err := os.OpenFile(p, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return
	}
	defer func() { _ = f.Close() }()
	_, _ = f.Write(append(raw, '\n'))
}

func (s *Store) TodayActivityCounts(now time.Time) (plansApproved, testsPassed, commentsPosted, deploysTriggered, sessionsStarted int) {
	loc := now.Location()
	midnight := time.Date(now.Year(), now.Month(), now.Day(), 0, 0, 0, 0, loc)

	s.activityMu.Lock()
	defer s.activityMu.Unlock()

	for _, ev := range s.activities {
		if ev.Timestamp.In(loc).Before(midnight) {
			continue
		}
		switch ev.Kind {
		case ActivityPlanApproved:
			plansApproved++
		case ActivityTestPassed:
			testsPassed++
		case ActivityCommentPosted:
			commentsPosted++
		case ActivityDeployTriggered:
			deploysTriggered++
		case ActivitySessionStarted:
			sessionsStarted++
		}
	}
	return plansApproved, testsPassed, commentsPosted, deploysTriggered, sessionsStarted
}

func (s *Store) ComputeWorkspaceStats() model.WorkspaceStats {
	s.mu.RLock()
	defer s.mu.RUnlock()

	var stats model.WorkspaceStats
	for _, ag := range s.snap.Agents {
		if ag.Archived {
			stats.ArchivedSessions++
			continue
		}
		stats.ActiveSessions++
		switch ag.Status {
		case model.AgentStatusWorking, model.AgentStatusStarting:
			stats.WorkingSessions++
		case model.AgentStatusNeedsAttention:
			stats.NeedsAttention++
		default:
			stats.IdleSessions++
		}
		for _, tgt := range ag.Targets {
			stats.TotalAdditions += tgt.Additions
			stats.TotalDeletions += tgt.Deletions
			stats.TotalFilesChanged += tgt.FilesChanged
		}
		if plan := s.snap.Plans[ag.ID]; plan != nil && plan.Status == model.PlanStatusDraft {
			stats.PendingPlans++
		}
		for _, iss := range s.snap.Issues[ag.ID] {
			if iss.Status == model.IssueStatusOpen {
				stats.OpenIssues++
			}
		}
		for _, tc := range s.snap.Tests[ag.ID] {
			if tc.Status == model.TestStatusPending || tc.Status == model.TestStatusRunning || tc.Status == model.TestStatusFailed {
				stats.PendingTests++
				if tc.Stage == model.TestStagePostDeploy {
					stats.PendingPostDeployTests++
				}
			}
		}
	}
	return stats
}
