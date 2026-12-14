package model

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
)

func ExpandHome(p string) string {
	p = strings.TrimSpace(p)
	if p == "" || (p != "~" && !strings.HasPrefix(p, "~/")) {
		return p
	}
	home, err := os.UserHomeDir()
	if err != nil || home == "" {
		return p
	}
	if p == "~" {
		return home
	}
	return filepath.Join(home, strings.TrimPrefix(p, "~/"))
}

type AgentStatus string

const (
	AgentStatusStarting       AgentStatus = "starting"
	AgentStatusWorking        AgentStatus = "working"
	AgentStatusNeedsAttention AgentStatus = "needs_attention"
	AgentStatusIdle           AgentStatus = "idle"
	AgentStatusExited         AgentStatus = "exited"
)

func ValidAgentStatus(s AgentStatus) bool {
	switch s {
	case AgentStatusStarting, AgentStatusWorking, AgentStatusNeedsAttention, AgentStatusIdle, AgentStatusExited:
		return true
	default:
		return false
	}
}

type TargetKind string

const (
	TargetKindWorktree TargetKind = "worktree"
	TargetKindRepo     TargetKind = "repo"
	TargetKindFolder   TargetKind = "folder"
)

type WorkspaceTarget struct {
	ID           string     `json:"id"`
	Name         string     `json:"name"`
	Path         string     `json:"path"`
	Kind         TargetKind `json:"kind"`
	Branch       string     `json:"branch,omitempty"`
	BaseBranch   string     `json:"baseBranch,omitempty"`
	Additions    int        `json:"additions"`
	Deletions    int        `json:"deletions"`
	FilesChanged int        `json:"filesChanged"`
	PRNumber     *int       `json:"prNumber,omitempty"`
}

type SessionRepoTouch struct {
	Files    []string `json:"files,omitempty"`
	AllFiles bool     `json:"allFiles,omitempty"`
}

const (
	AgentNameSourceDefault = "default"
	AgentNameSourceAuto    = "auto"
	AgentNameSourceManual  = "manual"
)

type Agent struct {
	ID              string                      `json:"id"`
	Name            string                      `json:"name"`
	NameSource      string                      `json:"nameSource,omitempty"`
	Cwd             string                      `json:"cwd"`
	Command         string                      `json:"command,omitempty"`
	Model           string                      `json:"model,omitempty"`
	Archived        bool                        `json:"archived,omitempty"`
	ContextPercent  int                         `json:"contextPercent,omitempty"`
	ContextTokens   int                         `json:"contextTokens,omitempty"`
	Targets         []WorkspaceTarget           `json:"targets"`
	TouchedRepos    map[string]SessionRepoTouch `json:"touchedRepos,omitempty"`
	ClaudeSessionID string                      `json:"claudeSessionId,omitempty"`
	PermissionMode  string                      `json:"permissionMode,omitempty"`
	InitialPrompt   string                      `json:"initialPrompt,omitempty"`
	Status          AgentStatus                 `json:"status"`
	StatusDetail    string                      `json:"statusDetail,omitempty"`
	UpdatedAt       string                      `json:"updatedAt"`
}

func ValidPermissionMode(mode string) bool {
	switch strings.TrimSpace(mode) {
	case "", "manual", "plan", "auto", "acceptEdits":
		return true
	default:
		return false
	}
}

type DiffMode string

const (
	DiffModeWorking DiffMode = "working"
	DiffModeBranch  DiffMode = "branch"
)

type DiffScope string

const (
	DiffScopeSession   DiffScope = "session"
	DiffScopeWorkspace DiffScope = "workspace"
)

type DiffLine struct {
	Type    string `json:"type"`
	OldLine *int   `json:"oldLine,omitempty"`
	NewLine *int   `json:"newLine,omitempty"`
	Content string `json:"content"`
}

type DiffHunk struct {
	Header   string     `json:"header"`
	OldStart int        `json:"oldStart"`
	OldLines int        `json:"oldLines"`
	NewStart int        `json:"newStart"`
	NewLines int        `json:"newLines"`
	Lines    []DiffLine `json:"lines"`
}

type DiffFile struct {
	TargetID     string     `json:"targetId"`
	TargetName   string     `json:"targetName"`
	TargetBranch string     `json:"targetBranch,omitempty"`
	Path         string     `json:"path"`
	Status       string     `json:"status"`
	Additions    int        `json:"additions"`
	Deletions    int        `json:"deletions"`
	Binary       bool       `json:"binary,omitempty"`
	Generated    bool       `json:"generated,omitempty"`
	TooLarge     bool       `json:"tooLarge,omitempty"`
	Truncated    bool       `json:"truncated,omitempty"`
	OmittedLines int        `json:"omittedLines,omitempty"`
	Hunks        []DiffHunk `json:"hunks"`
}

type IssueSeverity string

const (
	SeverityCritical IssueSeverity = "critical"
	SeverityHigh     IssueSeverity = "high"
	SeverityMedium   IssueSeverity = "medium"
	SeverityLow      IssueSeverity = "low"
)

func ValidIssueSeverity(s IssueSeverity) bool {
	return s == SeverityCritical || s == SeverityHigh || s == SeverityMedium || s == SeverityLow
}

func IssueSeverityRank(s IssueSeverity) int {
	switch s {
	case SeverityCritical:
		return 0
	case SeverityHigh:
		return 1
	case SeverityMedium:
		return 2
	case SeverityLow:
		return 3
	default:
		return 4
	}
}

type IssueStatus string

const (
	IssueStatusOpen      IssueStatus = "open"
	IssueStatusFixed     IssueStatus = "fixed"
	IssueStatusDismissed IssueStatus = "dismissed"
)

func ValidIssueStatus(s IssueStatus) bool {
	return s == IssueStatusOpen || s == IssueStatusFixed || s == IssueStatusDismissed
}

var (
	issueTitleBracketTagRe = regexp.MustCompile(`^\[([^\]]+)\]\s*(.+)$`)
	issueDetailStatusRe    = regexp.MustCompile(`(?i)^status:\s*([^\n.;(]+)`)
)

// NormalizeIssueStatus maps status strings (including deferred, ignored, accepted, kept, etc.)
// to a canonical IssueStatus plus an optional human-readable Resolution label.
func NormalizeIssueStatus(raw string) (IssueStatus, string, bool) {
	cleaned := strings.ToLower(strings.TrimSpace(raw))
	if cleaned == "" {
		return "", "", false
	}
	cleaned = strings.NewReplacer("_", " ", "-", " ").Replace(cleaned)
	cleaned = strings.Join(strings.Fields(cleaned), " ")

	switch cleaned {
	case "open", "reopen", "reopened":
		return IssueStatusOpen, "", true
	case "fixed":
		return IssueStatusFixed, "", true
	case "resolved", "done", "addressed":
		return IssueStatusFixed, "resolved", true
	case "dismissed":
		return IssueStatusDismissed, "", true
	case "deferred", "defer":
		return IssueStatusDismissed, "deferred", true
	case "ignored", "ignore", "user said ignore", "user said ignore for now":
		return IssueStatusDismissed, "ignored", true
	case "accepted", "accepted by user":
		return IssueStatusDismissed, "accepted", true
	case "kept", "user chose to keep", "user chose to keep it", "resolved kept":
		return IssueStatusDismissed, "kept", true
	case "wontfix", "won't fix", "wont fix":
		return IssueStatusDismissed, "wontfix", true
	case "skipped", "skip":
		return IssueStatusDismissed, "skipped", true
	case "no change", "no change needed", "no changes needed":
		return IssueStatusDismissed, "no change needed", true
	case "informational", "info", "note":
		return IssueStatusDismissed, "informational", true
	default:
		return "", "", false
	}
}

// SanitizeRaisedIssue normalizes non-canonical statuses and cleans up leading bracketed
// status prefixes (e.g. "[FIXED]", "[DEFERRED]") or leading "Status: ..." prefixes.
func SanitizeRaisedIssue(iss ReviewIssue) (ReviewIssue, bool) {
	changed := false

	if rawStatus := strings.TrimSpace(string(iss.Status)); rawStatus != "" && !ValidIssueStatus(iss.Status) {
		if norm, label, ok := NormalizeIssueStatus(rawStatus); ok {
			iss.Status = norm
			if iss.Resolution == "" && label != "" {
				iss.Resolution = label
			}
			changed = true
		}
	}

	trimmedTitle := strings.TrimSpace(iss.Title)
	if m := issueTitleBracketTagRe.FindStringSubmatch(trimmedTitle); len(m) == 3 {
		if norm, label, ok := NormalizeIssueStatus(m[1]); ok && norm != IssueStatusOpen {
			iss.Title = strings.TrimSpace(m[2])
			if iss.Status == "" || iss.Status == IssueStatusOpen {
				iss.Status = norm
			}
			if iss.Resolution == "" && label != "" {
				iss.Resolution = label
			}
			changed = true
		}
	}

	if iss.Status == "" || iss.Status == IssueStatusOpen {
		trimmedDetail := strings.TrimSpace(iss.Detail)
		if m := issueDetailStatusRe.FindStringSubmatch(trimmedDetail); len(m) == 2 {
			candidate := strings.TrimSpace(m[1])
			if norm, label, ok := NormalizeIssueStatus(candidate); ok && norm != IssueStatusOpen {
				iss.Status = norm
				if iss.Resolution == "" && label != "" {
					iss.Resolution = label
				}
				changed = true
			} else {
				lower := strings.ToLower(candidate)
				switch {
				case strings.HasPrefix(lower, "fixed"):
					iss.Status = IssueStatusFixed
					changed = true
				case strings.HasPrefix(lower, "accepted by user") || strings.HasPrefix(lower, "accepted"):
					iss.Status = IssueStatusDismissed
					if iss.Resolution == "" {
						iss.Resolution = "accepted"
					}
					changed = true
				case strings.HasPrefix(lower, "user said ignore") || strings.HasPrefix(lower, "ignored"):
					iss.Status = IssueStatusDismissed
					if iss.Resolution == "" {
						iss.Resolution = "ignored"
					}
					changed = true
				case strings.HasPrefix(lower, "deferred"):
					iss.Status = IssueStatusDismissed
					if iss.Resolution == "" {
						iss.Resolution = "deferred"
					}
					changed = true
				case strings.HasPrefix(lower, "user chose to keep"):
					iss.Status = IssueStatusDismissed
					if iss.Resolution == "" {
						iss.Resolution = "kept"
					}
					changed = true
				case strings.HasPrefix(lower, "informational"):
					iss.Status = IssueStatusDismissed
					if iss.Resolution == "" {
						iss.Resolution = "informational"
					}
					changed = true
				}
			}
		}
	}

	return iss, changed
}

type PRReviewContext struct {
	Repo    string `json:"repo,omitempty"`
	Number  int    `json:"number,omitempty"`
	URL     string `json:"url,omitempty"`
	HeadSHA string `json:"headSha,omitempty"`
}

// ParseGitHubPRURL extracts "owner/repo" and PR number from a GitHub pull request URL.
func ParseGitHubPRURL(raw string) (string, int, bool) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", 0, false
	}
	trimmed = strings.SplitN(trimmed, "?", 2)[0]
	trimmed = strings.SplitN(trimmed, "#", 2)[0]
	for _, prefix := range []string{"https://github.com/", "http://github.com/"} {
		if strings.HasPrefix(trimmed, prefix) {
			trimmed = strings.TrimPrefix(trimmed, prefix)
			break
		}
	}
	parts := strings.Split(strings.Trim(trimmed, "/"), "/")
	if len(parts) < 4 || parts[2] != "pull" {
		return "", 0, false
	}
	owner, repo := strings.TrimSpace(parts[0]), strings.TrimSpace(parts[1])
	num, err := strconv.Atoi(parts[3])
	if owner == "" || repo == "" || err != nil || num <= 0 {
		return "", 0, false
	}
	return owner + "/" + repo, num, true
}

// NormalizePRContext fills missing repo/number/url fields consistently from either PRRepo+PRNumber or PRURL.
func NormalizePRContext(repo string, number int, prURL string) (string, int, string) {
	repo = strings.TrimSpace(repo)
	prURL = strings.TrimSpace(prURL)
	if parsedRepo, parsedNum, ok := ParseGitHubPRURL(prURL); ok {
		if repo == "" {
			repo = parsedRepo
		}
		if number <= 0 {
			number = parsedNum
		}
	}
	if prURL == "" && repo != "" && number > 0 {
		prURL = fmt.Sprintf("https://github.com/%s/pull/%d", repo, number)
	}
	return repo, number, prURL
}

// ApplyPRContextToIssues propagates top-level PR metadata onto issues missing per-issue PR fields.
func ApplyPRContextToIssues(pr *PRReviewContext, issues []ReviewIssue) []ReviewIssue {
	if pr == nil || len(issues) == 0 {
		return issues
	}
	baseRepo, baseNum, baseURL := NormalizePRContext(pr.Repo, pr.Number, pr.URL)
	baseSHA := strings.TrimSpace(pr.HeadSHA)
	out := make([]ReviewIssue, len(issues))
	copy(out, issues)
	for i := range out {
		if out[i].PRRepo == "" && baseRepo != "" {
			out[i].PRRepo = baseRepo
		}
		if out[i].PRNumber <= 0 && baseNum > 0 {
			out[i].PRNumber = baseNum
		}
		if out[i].PRURL == "" && baseURL != "" {
			out[i].PRURL = baseURL
		}
		if out[i].CommitSHA == "" && baseSHA != "" {
			out[i].CommitSHA = baseSHA
		}
	}
	return out
}

type ReviewIssue struct {
	ID               string        `json:"id"`
	AgentID          string        `json:"agentId"`
	TargetID         string        `json:"targetId"`
	TargetName       string        `json:"targetName"`
	FilePath         string        `json:"filePath"`
	LineNumber       int           `json:"lineNumber"`
	EndLine          int           `json:"endLine,omitempty"`
	DiffSide         string        `json:"diffSide,omitempty"`
	Severity         IssueSeverity `json:"severity"`
	Category         string        `json:"category"`
	Title            string        `json:"title"`
	Detail           string        `json:"detail"`
	Suggestion       string        `json:"suggestion,omitempty"`
	PRComment        string        `json:"prComment,omitempty"`
	PRRepo           string        `json:"prRepo,omitempty"`
	PRNumber         int           `json:"prNumber,omitempty"`
	PRURL            string        `json:"prUrl,omitempty"`
	CommitSHA        string        `json:"commitSha,omitempty"`
	GitHubCommentID  int64         `json:"githubCommentId,omitempty"`
	GitHubCommentURL string        `json:"githubCommentUrl,omitempty"`
	Status           IssueStatus   `json:"status"`
	Resolution       string        `json:"resolution,omitempty"`
	CreatedAt        string        `json:"createdAt"`
}

type TestOwner string

const (
	TestOwnerAgent TestOwner = "agent"
	TestOwnerUser  TestOwner = "user"
)

func ValidTestOwner(o TestOwner) bool {
	return o == TestOwnerAgent || o == TestOwnerUser
}

type TestStage string

const (
	TestStageLocal      TestStage = "local"
	TestStagePostDeploy TestStage = "post_deploy"
)

func ValidTestStage(s TestStage) bool {
	return s == TestStageLocal || s == TestStagePostDeploy
}

type TestStatus string

const (
	TestStatusPending TestStatus = "pending"
	TestStatusRunning TestStatus = "running"
	TestStatusPassed  TestStatus = "passed"
	TestStatusFailed  TestStatus = "failed"
	TestStatusSkipped TestStatus = "skipped"
)

func ValidTestStatus(s TestStatus) bool {
	switch s {
	case TestStatusPending, TestStatusRunning, TestStatusPassed, TestStatusFailed, TestStatusSkipped:
		return true
	default:
		return false
	}
}

type TestCase struct {
	ID        string     `json:"id"`
	Title     string     `json:"title"`
	Owner     TestOwner  `json:"owner"`
	Stage     TestStage  `json:"stage"`
	Status    TestStatus `json:"status"`
	Steps     []string   `json:"steps,omitempty"`
	Expected  string     `json:"expected,omitempty"`
	Command   string     `json:"command,omitempty"`
	Evidence  string     `json:"evidence,omitempty"`
	FilePath  string     `json:"filePath,omitempty"`
	Source    string     `json:"source,omitempty"`
	UpdatedAt string     `json:"updatedAt"`
}

type UpsertTestsInput struct {
	Replace bool       `json:"replace,omitempty"`
	Tests   []TestCase `json:"tests"`
}

type TestUpdateInput struct {
	TestID   string     `json:"testId,omitempty"`
	Title    string     `json:"title,omitempty"`
	Status   TestStatus `json:"status"`
	Evidence *string    `json:"evidence,omitempty"`
}

func NormalizeTestCase(tc TestCase) TestCase {
	tc.ID = strings.TrimSpace(tc.ID)
	tc.Title = strings.TrimSpace(tc.Title)
	tc.Owner = TestOwner(strings.ToLower(strings.TrimSpace(string(tc.Owner))))
	if !ValidTestOwner(tc.Owner) {
		tc.Owner = TestOwnerAgent
	}
	tc.Stage = TestStage(strings.ToLower(strings.TrimSpace(string(tc.Stage))))
	if !ValidTestStage(tc.Stage) {
		tc.Stage = TestStageLocal
	}
	tc.Status = TestStatus(strings.ToLower(strings.TrimSpace(string(tc.Status))))
	if !ValidTestStatus(tc.Status) {
		tc.Status = TestStatusPending
	}
	tc.Expected = strings.TrimSpace(tc.Expected)
	tc.Command = strings.TrimSpace(tc.Command)
	tc.Evidence = strings.TrimSpace(tc.Evidence)
	tc.FilePath = strings.TrimSpace(tc.FilePath)
	tc.Source = strings.TrimSpace(tc.Source)
	tc.UpdatedAt = strings.TrimSpace(tc.UpdatedAt)
	if len(tc.Steps) > 0 {
		cleaned := make([]string, 0, len(tc.Steps))
		for _, step := range tc.Steps {
			if s := strings.TrimSpace(step); s != "" {
				cleaned = append(cleaned, s)
			}
		}
		tc.Steps = cleaned
	}
	return tc
}

type CICheck struct {
	Name     string `json:"name"`
	Status   string `json:"status"`
	Duration string `json:"duration,omitempty"`
}

type PRThreadReply struct {
	ID        string `json:"id"`
	Author    string `json:"author"`
	Body      string `json:"body"`
	CreatedAt string `json:"createdAt"`
	URL       string `json:"url,omitempty"`
}

type PRThread struct {
	ID          string          `json:"id"`
	Kind        string          `json:"kind,omitempty"`
	ReviewState string          `json:"reviewState,omitempty"`
	Author      string          `json:"author"`
	FilePath    string          `json:"filePath"`
	LineNumber  int             `json:"lineNumber"`
	Body        string          `json:"body"`
	CodeSnippet string          `json:"codeSnippet"`
	Resolved    bool            `json:"resolved"`
	CreatedAt   string          `json:"createdAt"`
	URL         string          `json:"url,omitempty"`
	Replies     []PRThreadReply `json:"replies,omitempty"`
	ReplyCount  int             `json:"replyCount,omitempty"`
}

type PullRequest struct {
	TargetID           string     `json:"targetId"`
	TargetName         string     `json:"targetName"`
	TargetBranch       string     `json:"targetBranch,omitempty"`
	Number             int        `json:"number"`
	Title              string     `json:"title"`
	URL                string     `json:"url"`
	State              string     `json:"state"`
	ReviewDecision     string     `json:"reviewDecision,omitempty"`
	ApprovedBy         []string   `json:"approvedBy,omitempty"`
	ChangesRequestedBy []string   `json:"changesRequestedBy,omitempty"`
	Checks             []CICheck  `json:"checks"`
	Threads            []PRThread `json:"threads"`
}

type PlanStatus string

const (
	PlanStatusDraft     PlanStatus = "draft"
	PlanStatusApproved  PlanStatus = "approved"
	PlanStatusExecuting PlanStatus = "executing"
	PlanStatusCompleted PlanStatus = "completed"
)

func ValidPlanStatus(s PlanStatus) bool {
	switch s {
	case PlanStatusDraft, PlanStatusApproved, PlanStatusExecuting, PlanStatusCompleted:
		return true
	default:
		return false
	}
}

func ValidPlanStepStatus(s string) bool {
	switch s {
	case "pending", "in_progress", "done", "skipped":
		return true
	default:
		return false
	}
}

type PlanStepFile struct {
	TargetName string `json:"targetName"`
	FilePath   string `json:"filePath"`
	LineNumber *int   `json:"lineNumber,omitempty"`
}

type PlanStep struct {
	ID     string         `json:"id"`
	Title  string         `json:"title"`
	Detail string         `json:"detail"`
	Files  []PlanStepFile `json:"files,omitempty"`
	Status string         `json:"status"`
}

type PlanDecisionOption struct {
	Question    string   `json:"question"`
	Options     []string `json:"options,omitempty"`
	Recommended string   `json:"recommended,omitempty"`
}

type PlanVerificationItem struct {
	ID      string `json:"id"`
	Label   string `json:"label"`
	Command string `json:"command,omitempty"`
	Status  string `json:"status"`
	Note    string `json:"note,omitempty"`
}

type VerificationUpdateInput struct {
	ID     string `json:"id,omitempty"`
	Label  string `json:"label,omitempty"`
	Status string `json:"status"`
	Note   string `json:"note,omitempty"`
}

func ValidPlanVerificationStatus(s string) bool {
	switch s {
	case "pending", "passed", "failed":
		return true
	default:
		return false
	}
}

func NormalizePlanVerificationStatus(raw string) (string, bool) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "passed", "pass", "ok", "verified", "succeeded":
		return "passed", true
	case "failed", "fail", "error", "broken":
		return "failed", true
	case "pending", "todo", "reset":
		return "pending", true
	default:
		return "", false
	}
}

type AgentPlan struct {
	ID              string                 `json:"id"`
	AgentID         string                 `json:"agentId"`
	Title           string                 `json:"title"`
	Summary         string                 `json:"summary"`
	Version         int                    `json:"version"`
	Status          PlanStatus             `json:"status"`
	Questions       []string               `json:"questions"`
	DecisionOptions []PlanDecisionOption   `json:"decisionOptions,omitempty"`
	Risks           []string               `json:"risks"`
	Steps           []PlanStep             `json:"steps"`
	Verification    []PlanVerificationItem `json:"verification,omitempty"`
	UpdatedAt       string                 `json:"updatedAt"`
}

// DecodeAgentPlan decodes an AgentPlan JSON payload, accepting both plain strings
// and structured quick-pick objects in `questions` or `verification`.
func DecodeAgentPlan(raw []byte) (AgentPlan, error) {
	var wire struct {
		ID              string               `json:"id"`
		AgentID         string               `json:"agentId"`
		Title           string               `json:"title"`
		Summary         string               `json:"summary"`
		Version         int                  `json:"version"`
		Status          PlanStatus           `json:"status"`
		Questions       []json.RawMessage    `json:"questions"`
		DecisionOptions []PlanDecisionOption `json:"decisionOptions,omitempty"`
		Risks           []string             `json:"risks"`
		Steps           []PlanStep           `json:"steps"`
		Verification    []json.RawMessage    `json:"verification"`
		UpdatedAt       string               `json:"updatedAt"`
	}
	if err := json.Unmarshal(raw, &wire); err != nil {
		return AgentPlan{}, err
	}

	plan := AgentPlan{
		ID:        wire.ID,
		AgentID:   wire.AgentID,
		Title:     wire.Title,
		Summary:   wire.Summary,
		Version:   wire.Version,
		Status:    wire.Status,
		Risks:     wire.Risks,
		Steps:     wire.Steps,
		UpdatedAt: wire.UpdatedAt,
	}

	optionByQuestion := make(map[string]PlanDecisionOption)
	optionOrder := make([]string, 0)
	addOption := func(opt PlanDecisionOption) {
		q := strings.TrimSpace(opt.Question)
		if q == "" {
			return
		}
		var cleaned []string
		for _, choice := range opt.Options {
			if c := strings.TrimSpace(choice); c != "" {
				cleaned = append(cleaned, c)
			}
		}
		if len(cleaned) == 0 {
			return
		}
		key := strings.ToLower(q)
		if _, exists := optionByQuestion[key]; !exists {
			optionOrder = append(optionOrder, key)
		}
		optionByQuestion[key] = PlanDecisionOption{
			Question:    q,
			Options:     cleaned,
			Recommended: strings.TrimSpace(opt.Recommended),
		}
	}

	for _, opt := range wire.DecisionOptions {
		addOption(opt)
	}

	for _, item := range wire.Questions {
		trimmed := strings.TrimSpace(string(item))
		if trimmed == "" || trimmed == "null" {
			continue
		}
		if strings.HasPrefix(trimmed, "\"") {
			var q string
			if err := json.Unmarshal(item, &q); err != nil {
				return AgentPlan{}, fmt.Errorf("invalid question string: %w", err)
			}
			if q = strings.TrimSpace(q); q != "" {
				plan.Questions = append(plan.Questions, q)
			}
			continue
		}
		var obj PlanDecisionOption
		if err := json.Unmarshal(item, &obj); err != nil {
			return AgentPlan{}, fmt.Errorf("invalid question object: %w", err)
		}
		if q := strings.TrimSpace(obj.Question); q != "" {
			plan.Questions = append(plan.Questions, q)
			addOption(obj)
		}
	}

	if len(optionOrder) > 0 {
		plan.DecisionOptions = make([]PlanDecisionOption, 0, len(optionOrder))
		for _, key := range optionOrder {
			plan.DecisionOptions = append(plan.DecisionOptions, optionByQuestion[key])
		}
	}

	for _, item := range wire.Verification {
		trimmed := strings.TrimSpace(string(item))
		if trimmed == "" || trimmed == "null" {
			continue
		}
		if strings.HasPrefix(trimmed, "\"") {
			var label string
			if err := json.Unmarshal(item, &label); err != nil {
				return AgentPlan{}, fmt.Errorf("invalid verification item: %w", err)
			}
			if label = strings.TrimSpace(label); label != "" {
				plan.Verification = append(plan.Verification, PlanVerificationItem{
					Label:  label,
					Status: "pending",
				})
			}
			continue
		}
		var v PlanVerificationItem
		if err := json.Unmarshal(item, &v); err != nil {
			return AgentPlan{}, fmt.Errorf("invalid verification object: %w", err)
		}
		if strings.TrimSpace(v.Label) != "" || strings.TrimSpace(v.Command) != "" {
			plan.Verification = append(plan.Verification, v)
		}
	}

	return plan, nil
}

type CreateTargetInput struct {
	Name       string     `json:"name"`
	Path       string     `json:"path"`
	Kind       TargetKind `json:"kind"`
	Branch     string     `json:"branch,omitempty"`
	BaseBranch string     `json:"baseBranch,omitempty"`
}

type CreateAgentInput struct {
	Name           string              `json:"name"`
	Cwd            string              `json:"cwd"`
	Command        string              `json:"command,omitempty"`
	Model          string              `json:"model,omitempty"`
	Targets        []CreateTargetInput `json:"targets"`
	PermissionMode string              `json:"permissionMode,omitempty"`
	InitialPrompt  string              `json:"initialPrompt,omitempty"`
}

type UpdateAgentInput struct {
	Name            *string      `json:"name,omitempty"`
	Model           *string      `json:"model,omitempty"`
	Archived        *bool        `json:"archived,omitempty"`
	ContextPercent  *int         `json:"contextPercent,omitempty"`
	ContextTokens   *int         `json:"contextTokens,omitempty"`
	Status          *AgentStatus `json:"status,omitempty"`
	StatusDetail    *string      `json:"statusDetail,omitempty"`
	ClaudeSessionID *string      `json:"claudeSessionId,omitempty"`
}

type FeedbackItem struct {
	Source      string `json:"source"`
	TargetID    string `json:"targetId"`
	TargetName  string `json:"targetName"`
	FilePath    string `json:"filePath"`
	LineNumber  *int   `json:"lineNumber,omitempty"`
	CodeSnippet string `json:"codeSnippet,omitempty"`
	Body        string `json:"body"`
	Author      string `json:"author,omitempty"`
}

type HookEventInput struct {
	SessionID     string          `json:"session_id,omitempty"`
	Status        AgentStatus     `json:"status"`
	Detail        string          `json:"detail,omitempty"`
	Message       string          `json:"message,omitempty"`
	Prompt        string          `json:"prompt,omitempty"`
	Event         string          `json:"event,omitempty"`
	HookEventName string          `json:"hook_event_name,omitempty"`
	ToolName      string          `json:"tool_name,omitempty"`
	ToolInput      json.RawMessage `json:"tool_input,omitempty"`
	ToolUseID      string          `json:"tool_use_id,omitempty"`
	Cwd            string          `json:"cwd,omitempty"`
	TranscriptPath string          `json:"transcript_path,omitempty"`
}

type UpdateStepStatusInput struct {
	Status string `json:"status"`
}

type UpdateIssueStatusInput struct {
	Status     IssueStatus `json:"status"`
	Resolution string      `json:"resolution,omitempty"`
}

type IssueUpdateInput struct {
	IssueID    string `json:"issueId,omitempty"`
	FilePath   string `json:"filePath,omitempty"`
	LineNumber int    `json:"lineNumber,omitempty"`
	Title      string `json:"title,omitempty"`
	Status     string `json:"status"`
	Resolution string `json:"resolution,omitempty"`
}

type RaiseIssuesInput struct {
	PR     *PRReviewContext `json:"pr,omitempty"`
	Issues []ReviewIssue    `json:"issues"`
}

func FormatFeedbackPrompt(items []FeedbackItem) string {
	var b strings.Builder
	b.WriteString("Please address these review notes:\n")
	for _, item := range items {
		loc := strings.TrimSpace(item.FilePath)
		if loc == "" {
			loc = "PR comment"
		} else if item.LineNumber != nil && *item.LineNumber > 0 {
			loc = fmt.Sprintf("%s:%d", loc, *item.LineNumber)
		}
		if item.Author != "" {
			fmt.Fprintf(&b, "- [%s] %s (PR @%s): %s\n", item.TargetName, loc, item.Author, item.Body)
		} else {
			fmt.Fprintf(&b, "- [%s] %s: %s\n", item.TargetName, loc, item.Body)
		}
	}
	return strings.TrimRight(b.String(), "\n")
}

type DeploymentState string

const (
	DeploymentStateActive     DeploymentState = "active"
	DeploymentStateSuccess    DeploymentState = "success"
	DeploymentStateInProgress DeploymentState = "in_progress"
	DeploymentStateQueued     DeploymentState = "queued"
	DeploymentStateWaiting    DeploymentState = "waiting"
	DeploymentStateFailure    DeploymentState = "failure"
	DeploymentStateCancelled  DeploymentState = "cancelled"
	DeploymentStateInactive   DeploymentState = "inactive"
)

type WorkflowInputSpec struct {
	Name        string   `json:"name"`
	Description string   `json:"description,omitempty"`
	Required    bool     `json:"required,omitempty"`
	Type        string   `json:"type"`
	Default     string   `json:"default,omitempty"`
	Options     []string `json:"options,omitempty"`
}

type JenkinsArtifactBuild struct {
	Number    int64  `json:"number"`
	Branch    string `json:"branch,omitempty"`
	SHA       string `json:"sha,omitempty"`
	Timestamp string `json:"timestamp,omitempty"`
	CreatedAt string `json:"createdAt"`
	URL       string `json:"url,omitempty"`
}

type WorkflowOption struct {
	ID              int64                  `json:"id"`
	Provider        string                 `json:"provider,omitempty"`
	Environment     string                 `json:"environment,omitempty"`
	PipelineName    string                 `json:"pipelineName,omitempty"`
	BuildJobPath    string                 `json:"buildJobPath,omitempty"`
	RecentArtifacts []JenkinsArtifactBuild `json:"recentArtifacts,omitempty"`
	Name            string                 `json:"name"`
	Path            string                 `json:"path"`
	DefaultRef      string                 `json:"defaultRef"`
	Inputs          []WorkflowInputSpec    `json:"inputs,omitempty"`
}

type DeploymentEnvironment struct {
	ID           int64           `json:"id"`
	Provider     string          `json:"provider,omitempty"`
	Name         string          `json:"name"`
	Protected    bool            `json:"protected"`
	State        DeploymentState `json:"state"`
	Ref          string          `json:"ref"`
	SHA          string          `json:"sha"`
	Actor        string          `json:"actor"`
	UpdatedAt    string          `json:"updatedAt"`
	URL          string          `json:"url,omitempty"`
	DeploymentID int64           `json:"deploymentId,omitempty"`
}

type PendingDeploymentApproval struct {
	ID              string `json:"id"`
	RunID           int64  `json:"runId"`
	RunName         string `json:"runName"`
	WorkflowPath    string `json:"workflowPath"`
	EnvironmentID   int64  `json:"environmentId"`
	EnvironmentName string `json:"environmentName"`
	Ref             string `json:"ref"`
	SHA             string `json:"sha"`
	Actor           string `json:"actor"`
	RequestedAt     string `json:"requestedAt"`
	URL             string `json:"url"`
}

type DeploymentRun struct {
	ID                  int64           `json:"id"`
	Provider            string          `json:"provider,omitempty"`
	BuildNumber         int64           `json:"buildNumber,omitempty"`
	ChainStage          string          `json:"chainStage,omitempty"`
	UpstreamBuildNumber int64           `json:"upstreamBuildNumber,omitempty"`
	UpstreamJobName     string          `json:"upstreamJobName,omitempty"`
	UpstreamBuildURL    string          `json:"upstreamBuildUrl,omitempty"`
	Name                string          `json:"name"`
	WorkflowPath        string          `json:"workflowPath"`
	Environment         string          `json:"environment,omitempty"`
	Ref                 string          `json:"ref"`
	SHA                 string          `json:"sha"`
	Status              DeploymentState `json:"status"`
	Actor               string          `json:"actor"`
	CreatedAt           string          `json:"createdAt"`
	Duration            string          `json:"duration,omitempty"`
	URL                 string          `json:"url"`
	FailedSummary       string          `json:"failedSummary,omitempty"`
	FailedLogSnippet    string          `json:"failedLogSnippet,omitempty"`
}

type RepoDeployments struct {
	TargetID         string                      `json:"targetId"`
	TargetName       string                      `json:"targetName"`
	Repo             string                      `json:"repo"`
	DefaultBranch    string                      `json:"defaultBranch"`
	CurrentBranch    string                      `json:"currentBranch,omitempty"`
	Environments     []DeploymentEnvironment     `json:"environments"`
	Workflows        []WorkflowOption            `json:"workflows"`
	PendingApprovals []PendingDeploymentApproval `json:"pendingApprovals"`
	Runs             []DeploymentRun             `json:"runs"`
	JenkinsError     string                      `json:"jenkinsError,omitempty"`
	UpdatedAt        string                      `json:"updatedAt"`
}

type DispatchDeploymentInput struct {
	TargetID            string            `json:"targetId"`
	Repo                string            `json:"repo"`
	Provider            string            `json:"provider,omitempty"`
	Mode                string            `json:"mode"`
	WorkflowPath        string            `json:"workflowPath,omitempty"`
	BuildJobPath        string            `json:"buildJobPath,omitempty"`
	JenkinsStrategy     string            `json:"jenkinsStrategy,omitempty"`
	ArtifactBuildNumber int64             `json:"artifactBuildNumber,omitempty"`
	Environment         string            `json:"environment,omitempty"`
	Ref                 string            `json:"ref"`
	Inputs              map[string]string `json:"inputs,omitempty"`
	Description         string            `json:"description,omitempty"`
}

type JenkinsJobMapping struct {
	Environment  string `json:"environment"`
	JobPath      string `json:"jobPath"`
	BuildJobPath string `json:"buildJobPath,omitempty"`
	PipelineName string `json:"pipelineName,omitempty"`
	Protected    bool   `json:"protected,omitempty"`
}

type JenkinsConfig struct {
	SecretID       string                         `json:"secretId"`
	SecretKey      string                         `json:"secretKey,omitempty"`
	ProxySecretID  string                         `json:"proxySecretId,omitempty"`
	ProxySecretKey string                         `json:"proxySecretKey,omitempty"`
	ServerURL      string                         `json:"serverUrl,omitempty"`
	RepoJobs       map[string][]JenkinsJobMapping `json:"repoJobs"`
}

type JenkinsJobSummary struct {
	Name     string `json:"name"`
	FullName string `json:"fullName"`
	URL      string `json:"url"`
}

type JenkinsTestResult struct {
	OK       bool   `json:"ok"`
	URL      string `json:"url,omitempty"`
	NodeName string `json:"nodeName,omitempty"`
	Error    string `json:"error,omitempty"`
}

type JenkinsDiscoverResult struct {
	RepoJobs     map[string][]JenkinsJobMapping `json:"repoJobs"`
	MatchedCount int                            `json:"matchedCount"`
}

type GlobalPRSummary struct {
	Repo              string   `json:"repo"`
	Number            int      `json:"number"`
	Title             string   `json:"title"`
	URL               string   `json:"url"`
	State             string   `json:"state"`
	HeadBranch        string   `json:"headBranch"`
	Author            string   `json:"author"`
	ReviewDecision    string   `json:"reviewDecision,omitempty"`
	Approvals         []string `json:"approvals,omitempty"`
	ChecksState       string   `json:"checksState"`
	UnresolvedThreads int      `json:"unresolvedThreads"`
	Additions         int      `json:"additions"`
	Deletions         int      `json:"deletions"`
	UpdatedAt         string   `json:"updatedAt"`
	CreatedAt         string   `json:"createdAt,omitempty"`
	MergedAt          string   `json:"mergedAt,omitempty"`
	LinkedAgentID     string   `json:"linkedAgentId,omitempty"`
	LinkedAgentName   string   `json:"linkedAgentName,omitempty"`
}

type TodayStats struct {
	Date             string `json:"date"`
	PRsOpened        int    `json:"prsOpened"`
	PRsMerged        int    `json:"prsMerged"`
	PRsReviewed      int    `json:"prsReviewed"`
	PlansApproved    int    `json:"plansApproved"`
	TestsPassed      int    `json:"testsPassed"`
	CommentsPosted   int    `json:"commentsPosted"`
	DeploysTriggered int    `json:"deploysTriggered"`
	SessionsStarted  int    `json:"sessionsStarted"`
}

type WorkspaceStats struct {
	ActiveSessions         int `json:"activeSessions"`
	WorkingSessions        int `json:"workingSessions"`
	NeedsAttention         int `json:"needsAttention"`
	IdleSessions           int `json:"idleSessions"`
	ArchivedSessions       int `json:"archivedSessions"`
	TotalAdditions         int `json:"totalAdditions"`
	TotalDeletions         int `json:"totalDeletions"`
	TotalFilesChanged      int `json:"totalFilesChanged"`
	PendingPlans           int `json:"pendingPlans"`
	OpenIssues             int `json:"openIssues"`
	PendingTests           int `json:"pendingTests"`
	PendingPostDeployTests int `json:"pendingPostDeployTests"`
}

type GlobalStats struct {
	ViewerLogin     string            `json:"viewerLogin"`
	GeneratedAt     string            `json:"generatedAt"`
	GitHubError     string            `json:"githubError,omitempty"`
	Today           TodayStats        `json:"today"`
	Workspace       WorkspaceStats    `json:"workspace"`
	OpenPRs         []GlobalPRSummary `json:"openPRs"`
	ReviewRequested []GlobalPRSummary `json:"reviewRequested"`
	MergedToday     []GlobalPRSummary `json:"mergedToday"`
	ReviewedToday   []GlobalPRSummary `json:"reviewedToday"`
}

type SecretEntry struct {
	ID              string `json:"id"`
	Key             string `json:"key"`
	Env             string `json:"env"`
	URL             string `json:"url,omitempty"`
	Username        string `json:"username,omitempty"`
	Description     string `json:"description,omitempty"`
	AllowMCP        bool   `json:"allowMcp"`
	RequireApproval bool   `json:"requireApproval,omitempty"`
	ProxyOnly       bool   `json:"proxyOnly,omitempty"`
	ValueKind       string `json:"valueKind,omitempty"`
	HasValue        bool   `json:"hasValue"`
	UpdatedAt       string `json:"updatedAt"`
	LastUsedAt      string `json:"lastUsedAt,omitempty"`
	LastUsedBy      string `json:"lastUsedBy,omitempty"`
}

type UpsertSecretInput struct {
	Key             string `json:"key"`
	Value           string `json:"value,omitempty"`
	Env             string `json:"env"`
	URL             string `json:"url,omitempty"`
	Username        string `json:"username,omitempty"`
	Description     string `json:"description,omitempty"`
	AllowMCP        *bool  `json:"allowMcp,omitempty"`
	RequireApproval *bool  `json:"requireApproval,omitempty"`
	ProxyOnly       *bool  `json:"proxyOnly,omitempty"`
}

type UpdateSecretInput struct {
	Key             *string `json:"key,omitempty"`
	Value           *string `json:"value,omitempty"`
	Env             *string `json:"env,omitempty"`
	URL             *string `json:"url,omitempty"`
	Username        *string `json:"username,omitempty"`
	Description     *string `json:"description,omitempty"`
	AllowMCP        *bool   `json:"allowMcp,omitempty"`
	RequireApproval *bool   `json:"requireApproval,omitempty"`
	ProxyOnly       *bool   `json:"proxyOnly,omitempty"`
}

type SecretApprovalRequest struct {
	ID         string   `json:"id"`
	AgentID    string   `json:"agentId"`
	AgentName  string   `json:"agentName"`
	Tool       string   `json:"tool"`
	SecretKeys []string `json:"secretKeys"`
	Command    string   `json:"command,omitempty"`
	CreatedAt  string   `json:"createdAt"`
}

type SecretAuditEntry struct {
	ID        string   `json:"id"`
	At        string   `json:"at"`
	AgentID   string   `json:"agentId,omitempty"`
	AgentName string   `json:"agentName,omitempty"`
	Tool      string   `json:"tool"`
	Keys      []string `json:"keys"`
	Outcome   string   `json:"outcome"`
	Mode      string   `json:"mode,omitempty"`
	Reason    string   `json:"reason,omitempty"`
}
