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

type Agent struct {
	ID              string                      `json:"id"`
	Name            string                      `json:"name"`
	Cwd             string                      `json:"cwd"`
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

type CICheck struct {
	Name     string `json:"name"`
	Status   string `json:"status"`
	Duration string `json:"duration,omitempty"`
}

type PRThread struct {
	ID          string `json:"id"`
	Author      string `json:"author"`
	FilePath    string `json:"filePath"`
	LineNumber  int    `json:"lineNumber"`
	Body        string `json:"body"`
	CodeSnippet string `json:"codeSnippet"`
	Resolved    bool   `json:"resolved"`
	CreatedAt   string `json:"createdAt"`
}

type PullRequest struct {
	TargetID     string     `json:"targetId"`
	TargetName   string     `json:"targetName"`
	TargetBranch string     `json:"targetBranch,omitempty"`
	Number       int        `json:"number"`
	Title        string     `json:"title"`
	URL          string     `json:"url"`
	State        string     `json:"state"`
	Checks       []CICheck  `json:"checks"`
	Threads      []PRThread `json:"threads"`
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

type AgentPlan struct {
	ID        string     `json:"id"`
	AgentID   string     `json:"agentId"`
	Title     string     `json:"title"`
	Summary   string     `json:"summary"`
	Version   int        `json:"version"`
	Status    PlanStatus `json:"status"`
	Questions []string   `json:"questions"`
	Risks     []string   `json:"risks"`
	Steps     []PlanStep `json:"steps"`
	UpdatedAt string     `json:"updatedAt"`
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
	Targets        []CreateTargetInput `json:"targets"`
	PermissionMode string              `json:"permissionMode,omitempty"`
	InitialPrompt  string              `json:"initialPrompt,omitempty"`
}

type UpdateAgentInput struct {
	Name            *string      `json:"name,omitempty"`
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
	ToolInput     json.RawMessage `json:"tool_input,omitempty"`
	ToolUseID     string          `json:"tool_use_id,omitempty"`
	Cwd           string          `json:"cwd,omitempty"`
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
		loc := item.FilePath
		if item.LineNumber != nil {
			loc = fmt.Sprintf("%s:%d", item.FilePath, *item.LineNumber)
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

type WorkflowOption struct {
	ID         int64               `json:"id"`
	Name       string              `json:"name"`
	Path       string              `json:"path"`
	DefaultRef string              `json:"defaultRef"`
	Inputs     []WorkflowInputSpec `json:"inputs,omitempty"`
}

type DeploymentEnvironment struct {
	ID           int64           `json:"id"`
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
	ID               int64           `json:"id"`
	Name             string          `json:"name"`
	WorkflowPath     string          `json:"workflowPath"`
	Environment      string          `json:"environment,omitempty"`
	Ref              string          `json:"ref"`
	SHA              string          `json:"sha"`
	Status           DeploymentState `json:"status"`
	Actor            string          `json:"actor"`
	CreatedAt        string          `json:"createdAt"`
	Duration         string          `json:"duration,omitempty"`
	URL              string          `json:"url"`
	FailedSummary    string          `json:"failedSummary,omitempty"`
	FailedLogSnippet string          `json:"failedLogSnippet,omitempty"`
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
	UpdatedAt        string                      `json:"updatedAt"`
}

type DispatchDeploymentInput struct {
	TargetID     string            `json:"targetId"`
	Repo         string            `json:"repo"`
	Mode         string            `json:"mode"`
	WorkflowPath string            `json:"workflowPath,omitempty"`
	Environment  string            `json:"environment,omitempty"`
	Ref          string            `json:"ref"`
	Inputs       map[string]string `json:"inputs,omitempty"`
	Description  string            `json:"description,omitempty"`
}
