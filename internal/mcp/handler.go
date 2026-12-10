package mcp

import (
	"bytes"
	"context"
	"crypto/rand"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"syscall"
	"time"

	"harbor/internal/events"
	"harbor/internal/git"
	"harbor/internal/model"
	"harbor/internal/secrets"
	"harbor/internal/store"
	"harbor/internal/watcher"
)

const (
	protocolVersionDefault = "2025-03-26"
	maxMCPBodyBytes        = 2 << 20
	maxRunOutputBytes      = 64 << 10
	harborMCPInstructions  = `Harbor session MCP server. Load deferred tools via ToolSearch (e.g. "select:mcp__harbor__harbor_submit_plan").`
)

type DeploymentsFetcher func(ctx context.Context, agentID string, refresh bool) ([]model.RepoDeployments, error)

const (
	ApprovalAllowOnce    = "allow_once"
	ApprovalAllowSession = "allow_session"
	ApprovalDeny         = "deny"
)

type pendingApproval struct {
	req model.SecretApprovalRequest
	ch  chan string
}

type Handler struct {
	store            *store.Store
	vault            *secrets.Vault
	broker           *events.Broker
	watcher          *watcher.Manager
	refreshDiff      func(agentID string)
	fetchDeployments DeploymentsFetcher

	approvalMu       sync.Mutex
	pendingApprovals map[string]*pendingApproval
	sessionGrants    map[string]map[string]bool
	approvalTimeout  time.Duration
}

func NewHandler(st *store.Store, broker *events.Broker, watch *watcher.Manager, refreshDiff func(string)) *Handler {
	return &Handler{
		store:            st,
		broker:           broker,
		watcher:          watch,
		refreshDiff:      refreshDiff,
		pendingApprovals: make(map[string]*pendingApproval),
		sessionGrants:    make(map[string]map[string]bool),
		approvalTimeout:  120 * time.Second,
	}
}

func (h *Handler) SetDeploymentsFetcher(fn DeploymentsFetcher) {
	h.fetchDeployments = fn
}

func (h *Handler) SetSecretsVault(v *secrets.Vault) {
	h.vault = v
}

type rpcRequest struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcResponse struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Result  any             `json:"result,omitempty"`
	Error   *rpcError       `json:"error,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

type toolDefinition struct {
	Name        string         `json:"name"`
	Description string         `json:"description"`
	InputSchema map[string]any `json:"inputSchema"`
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	switch r.Method {
	case http.MethodDelete:
		w.WriteHeader(http.StatusOK)
		return
	case http.MethodGet:
		w.Header().Set("Allow", "POST, DELETE")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	case http.MethodPost:
	default:
		w.Header().Set("Allow", "POST, DELETE")
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	agentID := r.PathValue("id")
	agent, ok := h.store.GetAgent(agentID)
	if !ok {
		writeRPCError(w, http.StatusNotFound, nil, -32001, "agent not found")
		return
	}

	body := http.MaxBytesReader(w, r.Body, maxMCPBodyBytes)
	raw, err := io.ReadAll(body)
	if err != nil {
		writeRPCError(w, http.StatusBadRequest, nil, -32700, "failed to read request body")
		return
	}

	var req rpcRequest
	if err := json.Unmarshal(raw, &req); err != nil {
		writeRPCError(w, http.StatusBadRequest, nil, -32700, "invalid JSON-RPC payload")
		return
	}

	w.Header().Set("Mcp-Session-Id", "harbor-"+agentID)

	// Notifications have no id (or explicit null id); acknowledge with 202 Accepted.
	trimmedID := strings.TrimSpace(string(req.ID))
	isNotification := trimmedID == "" || trimmedID == "null"
	if isNotification || strings.HasPrefix(req.Method, "notifications/") {
		w.WriteHeader(http.StatusAccepted)
		return
	}

	switch req.Method {
	case "initialize":
		var params struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &params)
		ver := strings.TrimSpace(params.ProtocolVersion)
		if ver == "" {
			ver = protocolVersionDefault
		}
		writeRPCResult(w, req.ID, map[string]any{
			"protocolVersion": ver,
			"capabilities": map[string]any{
				"tools": map[string]any{},
			},
			"serverInfo": map[string]any{
				"name":    "harbor",
				"version": "0.1.0",
			},
			"instructions": harborMCPInstructions,
		})

	case "ping":
		writeRPCResult(w, req.ID, map[string]any{})

	case "tools/list":
		writeRPCResult(w, req.ID, map[string]any{
			"tools": toolDefinitions(),
		})

	case "tools/call":
		var params struct {
			Name      string          `json:"name"`
			Arguments json.RawMessage `json:"arguments"`
		}
		if err := json.Unmarshal(req.Params, &params); err != nil {
			writeRPCError(w, http.StatusOK, req.ID, -32602, "invalid tools/call params")
			return
		}
		text, isErr := h.callTool(r.Context(), agent, params.Name, params.Arguments)
		log.Printf("mcp agent=%s tool=%s isErr=%v", agent.ID, params.Name, isErr)
		writeRPCResult(w, req.ID, map[string]any{
			"content": []map[string]any{
				{"type": "text", "text": text},
			},
			"isError": isErr,
		})

	default:
		writeRPCError(w, http.StatusOK, req.ID, -32601, fmt.Sprintf("method not found: %s", req.Method))
	}
}

func (h *Handler) callTool(ctx context.Context, agent model.Agent, name string, rawArgs json.RawMessage) (string, bool) {
	switch name {
	case "harbor_report_changes":
		return h.toolReportChanges(agent, rawArgs)
	case "harbor_submit_plan":
		return h.toolSubmitPlan(agent, rawArgs)
	case "harbor_update_plan_step":
		return h.toolUpdatePlanStep(agent, rawArgs)
	case "harbor_update_verification":
		return h.toolUpdateVerification(agent, rawArgs)
	case "harbor_get_deployments":
		return h.toolGetDeployments(agent, rawArgs)
	case "harbor_raise_issues":
		return h.toolRaiseIssues(agent, rawArgs)
	case "harbor_update_issue":
		return h.toolUpdateIssue(agent, rawArgs)
	case "harbor_upsert_tests":
		return h.toolUpsertTests(agent, rawArgs)
	case "harbor_update_test":
		return h.toolUpdateTest(agent, rawArgs)
	case "harbor_list_secrets":
		return h.toolListSecrets(rawArgs)
	case "harbor_get_secret":
		return h.toolGetSecret(ctx, agent, rawArgs)
	case "harbor_run_with_secrets":
		return h.toolRunWithSecrets(ctx, agent, rawArgs)
	case "harbor_set_status":
		return h.toolSetStatus(agent, rawArgs)
	case "harbor_rename_session":
		return h.toolRenameSession(agent, rawArgs)
	default:
		return fmt.Sprintf("unknown tool: %s", name), true
	}
}

func (h *Handler) toolReportChanges(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	var args struct {
		Paths   []string `json:"paths"`
		Summary string   `json:"summary"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid arguments: %v", err), true
	}
	if len(args.Paths) == 0 {
		return "paths array must contain at least one file or repository path", true
	}

	var recorded []string
	var ignored []string
	var latestAgent model.Agent
	anyTargetAdded := false
	anyChanged := false

	for _, rawPath := range args.Paths {
		p := strings.TrimSpace(rawPath)
		if p == "" {
			continue
		}
		repoRoot, relPath, ok := git.ResolveRepoFile(p, agent.Cwd)
		if !ok {
			ignored = append(ignored, p)
			continue
		}
		allFiles := relPath == ""
		updated, targetAdded, changed, err := h.store.RecordSessionTouch(agent.ID, repoRoot, relPath, allFiles)
		if err != nil {
			return fmt.Sprintf("failed to record path %q: %v", p, err), true
		}
		latestAgent = updated
		if targetAdded {
			anyTargetAdded = true
		}
		if changed {
			anyChanged = true
		}
		if allFiles {
			recorded = append(recorded, repoRoot+" (repo)")
		} else {
			recorded = append(recorded, repoRoot+":"+relPath)
		}
	}

	if len(recorded) == 0 {
		return fmt.Sprintf("none of the supplied paths resolved to a git repository (%s)", strings.Join(ignored, ", ")), true
	}

	if anyTargetAdded && h.watcher != nil {
		h.watcher.SyncAgent(latestAgent)
	}
	if anyChanged {
		h.broker.Publish(events.Event{
			Type:    "agent.updated",
			AgentID: agent.ID,
			Payload: latestAgent,
		})
	}
	if h.refreshDiff != nil {
		go h.refreshDiff(agent.ID)
	}

	msg := fmt.Sprintf("Recorded %d path(s) for session %s: %s", len(recorded), agent.ID, strings.Join(recorded, ", "))
	if len(ignored) > 0 {
		msg += fmt.Sprintf(" (skipped non-git paths: %s)", strings.Join(ignored, ", "))
	}
	return msg, false
}

func (h *Handler) redact(s string) string {
	if h.vault == nil || s == "" {
		return s
	}
	return h.vault.Redact(s)
}

func (h *Handler) toolSubmitPlan(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	plan, err := model.DecodeAgentPlan(rawArgs)
	if err != nil {
		return fmt.Sprintf("invalid plan arguments: %v", err), true
	}

	plan.Title = h.redact(plan.Title)
	plan.Summary = h.redact(plan.Summary)
	for i := range plan.Steps {
		plan.Steps[i].Title = h.redact(plan.Steps[i].Title)
		plan.Steps[i].Detail = h.redact(plan.Steps[i].Detail)
	}
	for i := range plan.Questions {
		plan.Questions[i] = h.redact(plan.Questions[i])
	}
	for i := range plan.DecisionOptions {
		plan.DecisionOptions[i].Question = h.redact(plan.DecisionOptions[i].Question)
		plan.DecisionOptions[i].Recommended = h.redact(plan.DecisionOptions[i].Recommended)
		for j := range plan.DecisionOptions[i].Options {
			plan.DecisionOptions[i].Options[j] = h.redact(plan.DecisionOptions[i].Options[j])
		}
	}
	for i := range plan.Risks {
		plan.Risks[i] = h.redact(plan.Risks[i])
	}
	for i := range plan.Verification {
		plan.Verification[i].Label = h.redact(plan.Verification[i].Label)
		plan.Verification[i].Command = h.redact(plan.Verification[i].Command)
		plan.Verification[i].Note = h.redact(plan.Verification[i].Note)
	}

	saved, err := h.store.UpsertPlan(agent.ID, plan)
	if err != nil {
		return fmt.Sprintf("failed to submit plan: %v", err), true
	}

	h.broker.Publish(events.Event{
		Type:    "plan.updated",
		AgentID: agent.ID,
		Payload: saved,
	})
	if updatedAgent, ok := h.store.GetAgent(agent.ID); ok {
		h.broker.Publish(events.Event{
			Type:    "agent.updated",
			AgentID: agent.ID,
			Payload: updatedAgent,
		})
	}
	return fmt.Sprintf("Submitted plan v%d (%s) with %d step(s)", saved.Version, saved.Status, len(saved.Steps)), false
}

func (h *Handler) toolUpdatePlanStep(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	var args struct {
		StepID string `json:"stepId"`
		Status string `json:"status"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid step update arguments: %v", err), true
	}

	saved, err := h.store.UpdatePlanStep(agent.ID, args.StepID, args.Status)
	if err != nil {
		return fmt.Sprintf("failed to update step %q: %v", args.StepID, err), true
	}

	h.broker.Publish(events.Event{
		Type:    "plan.updated",
		AgentID: agent.ID,
		Payload: saved,
	})
	return fmt.Sprintf("Updated plan step %s -> %s", args.StepID, args.Status), false
}

func (h *Handler) toolUpdateVerification(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	var args struct {
		Updates []model.VerificationUpdateInput `json:"updates"`
		ID      string                          `json:"id"`
		Label   string                          `json:"label"`
		Status  string                          `json:"status"`
		Note    string                          `json:"note"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid verification update arguments: %v", err), true
	}

	updates := args.Updates
	if len(updates) == 0 && strings.TrimSpace(args.Status) != "" {
		updates = []model.VerificationUpdateInput{{
			ID:     args.ID,
			Label:  args.Label,
			Status: args.Status,
			Note:   args.Note,
		}}
	}
	if len(updates) == 0 {
		return "provide either updates array or status with id/label", true
	}
	for i := range updates {
		updates[i].Note = h.redact(updates[i].Note)
	}

	saved, matched, err := h.store.UpdatePlanVerificationBatch(agent.ID, updates)
	if err != nil {
		return fmt.Sprintf("failed to update verification checks: %v", err), true
	}

	h.broker.Publish(events.Event{
		Type:    "plan.updated",
		AgentID: agent.ID,
		Payload: saved,
	})

	passed, failed, pending := 0, 0, 0
	for _, v := range saved.Verification {
		switch v.Status {
		case "passed":
			passed++
		case "failed":
			failed++
		default:
			pending++
		}
	}
	return fmt.Sprintf("Updated %d verification check(s); %d passed, %d failed, %d pending", matched, passed, failed, pending), false
}

func (h *Handler) toolGetDeployments(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	if h.fetchDeployments == nil {
		return "deployment inspection is not configured on this server", true
	}

	var args struct {
		Refresh          bool   `json:"refresh"`
		Environment      string `json:"environment"`
		IncludeWorkflows bool   `json:"includeWorkflows"`
		IncludeLogs      bool   `json:"includeLogs"`
	}
	if len(rawArgs) > 0 && string(rawArgs) != "null" {
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return fmt.Sprintf("invalid deployment arguments: %v", err), true
		}
	}

	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()

	repos, err := h.fetchDeployments(ctx, agent.ID, args.Refresh)
	if err != nil {
		return fmt.Sprintf("failed to query deployments: %v", err), true
	}

	envFilter := strings.ToLower(strings.TrimSpace(args.Environment))
	trimmed := make([]model.RepoDeployments, 0, len(repos))
	for _, repo := range repos {
		repoCopy := repo
		if envFilter != "" {
			matchedEnvs := make([]model.DeploymentEnvironment, 0, len(repo.Environments))
			for _, env := range repo.Environments {
				if strings.EqualFold(env.Name, envFilter) || strings.Contains(strings.ToLower(env.Name), envFilter) {
					matchedEnvs = append(matchedEnvs, env)
				}
			}
			matchedApprovals := make([]model.PendingDeploymentApproval, 0, len(repo.PendingApprovals))
			for _, app := range repo.PendingApprovals {
				if strings.EqualFold(app.EnvironmentName, envFilter) || strings.Contains(strings.ToLower(app.EnvironmentName), envFilter) {
					matchedApprovals = append(matchedApprovals, app)
				}
			}
			matchedRuns := make([]model.DeploymentRun, 0, len(repo.Runs))
			for _, run := range repo.Runs {
				if strings.EqualFold(run.Environment, envFilter) ||
					strings.Contains(strings.ToLower(run.Environment), envFilter) ||
					strings.Contains(strings.ToLower(run.Name), envFilter) {
					matchedRuns = append(matchedRuns, run)
				}
			}
			repoCopy.Environments = matchedEnvs
			repoCopy.PendingApprovals = matchedApprovals
			repoCopy.Runs = matchedRuns
		}
		if !args.IncludeWorkflows {
			repoCopy.Workflows = nil
		}
		if !args.IncludeLogs && len(repoCopy.Runs) > 0 {
			runsCopy := make([]model.DeploymentRun, len(repoCopy.Runs))
			copy(runsCopy, repoCopy.Runs)
			for i := range runsCopy {
				runsCopy[i].FailedLogSnippet = ""
			}
			repoCopy.Runs = runsCopy
		}
		trimmed = append(trimmed, repoCopy)
	}
	repos = trimmed

	encoded, err := json.Marshal(repos)
	if err != nil {
		return fmt.Sprintf("failed to encode deployments: %v", err), true
	}
	return string(encoded), false
}

func summarizeIssueCounts(saved []model.ReviewIssue) (openCount, fixedCount, dismissedCount, userDismissedCount int) {
	for _, iss := range saved {
		switch iss.Status {
		case model.IssueStatusOpen:
			openCount++
		case model.IssueStatusFixed:
			fixedCount++
		case model.IssueStatusDismissed:
			dismissedCount++
			if strings.EqualFold(strings.TrimSpace(iss.Resolution), "dismissed by user") {
				userDismissedCount++
			}
		}
	}
	return openCount, fixedCount, dismissedCount, userDismissedCount
}

func (h *Handler) toolRaiseIssues(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	var args struct {
		PR         *model.PRReviewContext `json:"pr"`
		Issues     []model.ReviewIssue    `json:"issues"`
		ReplaceAll bool                   `json:"replaceAll"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid issues arguments: %v", err), true
	}

	issues := model.ApplyPRContextToIssues(args.PR, args.Issues)
	for i := range issues {
		issues[i].Title = h.redact(issues[i].Title)
		issues[i].Detail = h.redact(issues[i].Detail)
		issues[i].Suggestion = h.redact(issues[i].Suggestion)
		issues[i].Resolution = h.redact(issues[i].Resolution)
	}
	saved, err := h.store.UpsertIssuesScoped(agent.ID, issues, args.PR, args.ReplaceAll)
	if err != nil {
		return fmt.Sprintf("failed to raise issues: %v", err), true
	}

	h.broker.Publish(events.Event{
		Type:    "issues.updated",
		AgentID: agent.ID,
		Payload: saved,
	})
	openCount, fixedCount, dismissedCount, userDismissedCount := summarizeIssueCounts(saved)
	summaryParts := make([]string, 0, len(saved))
	for _, iss := range saved {
		if len(summaryParts) < 20 {
			summaryParts = append(summaryParts, fmt.Sprintf("%s (%s:%d [%s])", iss.ID, iss.FilePath, iss.LineNumber, iss.Status))
		}
	}
	if len(saved) == 0 {
		return "Recorded 0 review issues", false
	}
	userNote := ""
	if userDismissedCount > 0 {
		userNote = fmt.Sprintf(", %d dismissed by user in Harbor UI", userDismissedCount)
	}
	return fmt.Sprintf("Recorded %d review issue(s) (%d open, %d fixed, %d dismissed%s): %s", len(saved), openCount, fixedCount, dismissedCount, userNote, strings.Join(summaryParts, ", ")), false
}

func (h *Handler) toolUpdateIssue(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	var args struct {
		Updates    []model.IssueUpdateInput `json:"updates"`
		IssueID    string                   `json:"issueId"`
		FilePath   string                   `json:"filePath"`
		LineNumber int                      `json:"lineNumber"`
		Title      string                   `json:"title"`
		Status     string                   `json:"status"`
		Resolution string                   `json:"resolution"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid issue update arguments: %v", err), true
	}

	updates := args.Updates
	if len(updates) == 0 && strings.TrimSpace(args.Status) != "" {
		updates = []model.IssueUpdateInput{{
			IssueID:    args.IssueID,
			FilePath:   args.FilePath,
			LineNumber: args.LineNumber,
			Title:      args.Title,
			Status:     args.Status,
			Resolution: args.Resolution,
		}}
	}
	if len(updates) == 0 {
		return "provide either updates array or status with issueId/filePath/title", true
	}
	for i := range updates {
		updates[i].Resolution = h.redact(updates[i].Resolution)
	}

	saved, matched, skippedUserDismissed, err := h.store.UpdateIssuesBatchOpts(agent.ID, updates, true)
	if err != nil {
		return fmt.Sprintf("failed to update issues: %v", err), true
	}

	if matched > 0 {
		h.broker.Publish(events.Event{
			Type:    "issues.updated",
			AgentID: agent.ID,
			Payload: saved,
		})
	}

	openCount, fixedCount, dismissedCount, userDismissedCount := summarizeIssueCounts(saved)
	var b strings.Builder
	if skippedUserDismissed > 0 {
		fmt.Fprintf(&b, "Kept %d user-dismissed issue(s) dismissed (dismissed by user in Harbor UI). ", skippedUserDismissed)
	}
	userNote := ""
	if userDismissedCount > 0 {
		userNote = fmt.Sprintf(" (%d dismissed by user in Harbor UI — do not reopen user-dismissed issues)", userDismissedCount)
	}
	fmt.Fprintf(&b, "Updated %d issue(s); %d open, %d fixed, %d dismissed%s", matched, openCount, fixedCount, dismissedCount, userNote)
	return b.String(), false
}

func (h *Handler) toolUpsertTests(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	var args struct {
		Replace bool             `json:"replace"`
		Tests   []model.TestCase `json:"tests"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid tests arguments: %v", err), true
	}

	for i := range args.Tests {
		args.Tests[i].Title = h.redact(args.Tests[i].Title)
		args.Tests[i].Expected = h.redact(args.Tests[i].Expected)
		args.Tests[i].Command = h.redact(args.Tests[i].Command)
		args.Tests[i].Evidence = h.redact(args.Tests[i].Evidence)
		for j := range args.Tests[i].Steps {
			args.Tests[i].Steps[j] = h.redact(args.Tests[i].Steps[j])
		}
	}

	saved, err := h.store.UpsertTests(agent.ID, args.Tests, args.Replace)
	if err != nil {
		return fmt.Sprintf("failed to save test cases: %v", err), true
	}

	h.broker.Publish(events.Event{
		Type:    "tests.updated",
		AgentID: agent.ID,
		Payload: saved,
	})

	agentCount, userCount := 0, 0
	summaryParts := make([]string, 0, len(saved))
	for _, tc := range saved {
		if tc.Owner == model.TestOwnerUser {
			userCount++
		} else {
			agentCount++
		}
		if len(summaryParts) < 20 {
			summaryParts = append(summaryParts, fmt.Sprintf("%s (%s/%s [%s])", tc.ID, tc.Owner, tc.Stage, tc.Status))
		}
	}
	if len(saved) == 0 {
		return "Recorded 0 test cases", false
	}
	return fmt.Sprintf("Recorded %d test case(s) (%d agent, %d manual QA): %s", len(saved), agentCount, userCount, strings.Join(summaryParts, ", ")), false
}

func (h *Handler) toolUpdateTest(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	var args struct {
		Updates  []model.TestUpdateInput `json:"updates"`
		TestID   string                  `json:"testId"`
		Title    string                  `json:"title"`
		Status   model.TestStatus        `json:"status"`
		Evidence *string                 `json:"evidence"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid test update arguments: %v", err), true
	}

	updates := args.Updates
	if len(updates) == 0 && strings.TrimSpace(string(args.Status)) != "" {
		updates = []model.TestUpdateInput{{
			TestID:   args.TestID,
			Title:    args.Title,
			Status:   args.Status,
			Evidence: args.Evidence,
		}}
	}
	if len(updates) == 0 {
		return "provide either updates array or status with testId/title", true
	}
	for i := range updates {
		if updates[i].Evidence != nil {
			redacted := h.redact(*updates[i].Evidence)
			updates[i].Evidence = &redacted
		}
	}

	saved, matched, err := h.store.UpdateTestsBatch(agent.ID, updates)
	if err != nil {
		return fmt.Sprintf("failed to update tests: %v", err), true
	}

	h.broker.Publish(events.Event{
		Type:    "tests.updated",
		AgentID: agent.ID,
		Payload: saved,
	})

	passed, failed, pending := 0, 0, 0
	for _, tc := range saved {
		switch tc.Status {
		case model.TestStatusPassed:
			passed++
		case model.TestStatusFailed:
			failed++
		case model.TestStatusPending, model.TestStatusRunning:
			pending++
		}
	}
	return fmt.Sprintf("Updated %d test case(s); %d passed, %d failed, %d pending", matched, passed, failed, pending), false
}

func (h *Handler) toolSetStatus(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	var args struct {
		Status model.AgentStatus `json:"status"`
		Detail string            `json:"detail"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid status arguments: %v", err), true
	}
	if args.Status != "" && !model.ValidAgentStatus(args.Status) {
		return fmt.Sprintf("invalid status %q", args.Status), true
	}

	var update model.UpdateAgentInput
	if args.Status != "" {
		update.Status = &args.Status
	}
	if detail := h.redact(strings.TrimSpace(args.Detail)); detail != "" {
		update.StatusDetail = &detail
	}
	if update.Status == nil && update.StatusDetail == nil {
		return "either status or detail is required", true
	}

	updated, err := h.store.UpdateAgent(agent.ID, update)
	if err != nil {
		return fmt.Sprintf("failed to update agent status: %v", err), true
	}

	h.broker.Publish(events.Event{
		Type:    "agent.updated",
		AgentID: agent.ID,
		Payload: updated,
	})
	return fmt.Sprintf("Agent status updated: %s (%s)", updated.Status, updated.StatusDetail), false
}

func (h *Handler) toolRenameSession(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	var args struct {
		Name string `json:"name"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid arguments: %v", err), true
	}
	if strings.TrimSpace(args.Name) == "" {
		return "name is required", true
	}

	updated, renamed, err := h.store.AutoRenameAgent(agent.ID, args.Name)
	if err != nil {
		return err.Error(), true
	}
	if !renamed {
		if updated.NameSource == model.AgentNameSourceAuto {
			return fmt.Sprintf("Session is already named %q.", updated.Name), false
		}
		return fmt.Sprintf("Kept user-set session title %q (manual title is locked).", updated.Name), false
	}

	h.broker.Publish(events.Event{
		Type:    "agent.updated",
		AgentID: agent.ID,
		Payload: updated,
	})
	return fmt.Sprintf("Renamed session to %q.", updated.Name), false
}

func (h *Handler) toolListSecrets(rawArgs json.RawMessage) (string, bool) {
	if h.vault == nil {
		return "secrets vault is unavailable", true
	}
	if h.vault.IsLocked() {
		return "Harbor Secrets vault is locked. Ask the user to unlock it in Harbor's Secrets view.", true
	}
	var args struct {
		Env string `json:"env"`
	}
	if len(strings.TrimSpace(string(rawArgs))) > 0 {
		if err := json.Unmarshal(rawArgs, &args); err != nil {
			return fmt.Sprintf("invalid arguments: %v", err), true
		}
	}

	entries := h.vault.List(args.Env)
	type secretMeta struct {
		Key             string `json:"key"`
		Env             string `json:"env"`
		URL             string `json:"url,omitempty"`
		Username        string `json:"username,omitempty"`
		Description     string `json:"description,omitempty"`
		AllowMCP        bool   `json:"allowMcp"`
		RequireApproval bool   `json:"requireApproval,omitempty"`
		ProxyOnly       bool   `json:"proxyOnly,omitempty"`
		LastUsedAt      string `json:"lastUsedAt,omitempty"`
		LastUsedBy      string `json:"lastUsedBy,omitempty"`
	}
	items := make([]secretMeta, 0, len(entries))
	for _, e := range entries {
		items = append(items, secretMeta{
			Key:             e.Key,
			Env:             e.Env,
			URL:             e.URL,
			Username:        e.Username,
			Description:     e.Description,
			AllowMCP:        e.AllowMCP,
			RequireApproval: e.RequireApproval,
			ProxyOnly:       e.ProxyOnly,
			LastUsedAt:      e.LastUsedAt,
			LastUsedBy:      e.LastUsedBy,
		})
	}
	b, err := json.MarshalIndent(map[string]any{
		"secrets": items,
	}, "", "  ")
	if err != nil {
		return fmt.Sprintf("failed to encode secrets list: %v", err), true
	}
	return string(b), false
}

// ListPendingApprovals returns currently waiting MCP secret approval requests sorted newest-last.
func (h *Handler) ListPendingApprovals() []model.SecretApprovalRequest {
	h.approvalMu.Lock()
	defer h.approvalMu.Unlock()

	out := make([]model.SecretApprovalRequest, 0, len(h.pendingApprovals))
	for _, pa := range h.pendingApprovals {
		out = append(out, pa.req)
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].CreatedAt != out[j].CreatedAt {
			return out[i].CreatedAt < out[j].CreatedAt
		}
		return out[i].ID < out[j].ID
	})
	return out
}

// ResolveApproval delivers a user's allow/deny decision to a waiting MCP secret call.
func (h *Handler) ResolveApproval(id, decision string) (model.SecretApprovalRequest, bool) {
	switch decision {
	case ApprovalAllowOnce, ApprovalAllowSession, ApprovalDeny:
	default:
		return model.SecretApprovalRequest{}, false
	}

	h.approvalMu.Lock()
	pa, ok := h.pendingApprovals[id]
	if ok {
		delete(h.pendingApprovals, id)
	}
	h.approvalMu.Unlock()

	if !ok {
		return model.SecretApprovalRequest{}, false
	}

	select {
	case pa.ch <- decision:
	default:
	}

	if h.broker != nil {
		h.broker.Publish(events.Event{
			Type:    "secret.approval.resolved",
			AgentID: pa.req.AgentID,
			Payload: map[string]any{
				"id":       id,
				"decision": decision,
			},
		})
	}
	return pa.req, true
}

func (h *Handler) requestSecretApproval(ctx context.Context, agent model.Agent, tool string, keys []string, command string) (string, bool) {
	needs, err := h.vault.CheckMCPApproval(keys, tool == "harbor_get_secret")
	if err != nil {
		switch {
		case errors.Is(err, secrets.ErrVaultLocked):
			return "Harbor Secrets vault is locked. Ask the user to unlock it in Harbor's Secrets view.", false
		case errors.Is(err, secrets.ErrProxyOnly):
			return fmt.Sprintf("%s is restricted to Proxy mode; use harbor_run_with_secrets to make HTTP/HTTPS requests to its configured URL.", strings.Join(keys, ", ")), false
		case errors.Is(err, secrets.ErrMCPDenied):
			return fmt.Sprintf("%v; enable 'MCP On' in Harbor Secrets to share it.", err), false
		case errors.Is(err, secrets.ErrNotFound):
			return fmt.Sprintf("%v in Harbor Secrets", err), false
		default:
			return fmt.Sprintf("failed to check secret policy: %v", err), false
		}
	}
	if len(needs) == 0 {
		return "", true
	}

	var rnd [6]byte
	_, _ = rand.Read(rnd[:])
	reqID := "apr-" + hex.EncodeToString(rnd[:])

	h.approvalMu.Lock()
	grants := h.sessionGrants[agent.ID]
	var ungranted []string
	for _, k := range needs {
		if !grants[k] {
			ungranted = append(ungranted, k)
		}
	}
	if len(ungranted) == 0 {
		h.approvalMu.Unlock()
		return "", true
	}

	timeout := h.approvalTimeout
	if timeout <= 0 {
		timeout = 120 * time.Second
	}

	req := model.SecretApprovalRequest{
		ID:         reqID,
		AgentID:    agent.ID,
		AgentName:  agent.Name,
		Tool:       tool,
		SecretKeys: ungranted,
		Command:    strings.TrimSpace(command),
		CreatedAt:  time.Now().UTC().Format(time.RFC3339Nano),
	}
	pa := &pendingApproval{
		req: req,
		ch:  make(chan string, 1),
	}
	h.pendingApprovals[reqID] = pa
	h.approvalMu.Unlock()

	if h.broker != nil {
		h.broker.Publish(events.Event{
			Type:    "secret.approval.requested",
			AgentID: agent.ID,
			Payload: req,
		})
	}

	timer := time.NewTimer(timeout)
	defer timer.Stop()

	select {
	case decision := <-pa.ch:
		switch decision {
		case ApprovalAllowSession:
			h.approvalMu.Lock()
			if h.sessionGrants[agent.ID] == nil {
				h.sessionGrants[agent.ID] = make(map[string]bool)
			}
			for _, k := range ungranted {
				h.sessionGrants[agent.ID][k] = true
			}
			h.approvalMu.Unlock()
			return "", true
		case ApprovalAllowOnce:
			return "", true
		default:
			return fmt.Sprintf("Secret access denied by user for %s.", strings.Join(ungranted, ", ")), false
		}
	case <-ctx.Done():
		h.cleanupTimedOutApproval(reqID, agent.ID, "cancelled")
		return "Secret approval request cancelled.", false
	case <-timer.C:
		h.cleanupTimedOutApproval(reqID, agent.ID, "timeout")
		return fmt.Sprintf("Secret approval timed out after %s waiting for user confirmation in Harbor.", timeout), false
	}
}

func (h *Handler) cleanupTimedOutApproval(id, agentID, reason string) {
	h.approvalMu.Lock()
	_, existed := h.pendingApprovals[id]
	if existed {
		delete(h.pendingApprovals, id)
	}
	h.approvalMu.Unlock()

	if existed && h.broker != nil {
		h.broker.Publish(events.Event{
			Type:    "secret.approval.resolved",
			AgentID: agentID,
			Payload: map[string]any{
				"id":       id,
				"decision": reason,
			},
		})
	}
}

func (h *Handler) toolGetSecret(ctx context.Context, agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	if h.vault == nil {
		return "secrets vault is unavailable", true
	}
	var args struct {
		Key string `json:"key"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid arguments: %v", err), true
	}

	if errMsg, ok := h.requestSecretApproval(ctx, agent, "harbor_get_secret", []string{args.Key}, ""); !ok {
		return errMsg, true
	}

	val, meta, err := h.vault.GetForMCP(args.Key, agent.Name)
	if err != nil {
		switch {
		case errors.Is(err, secrets.ErrVaultLocked):
			return "Harbor Secrets vault is locked. Ask the user to unlock it in Harbor's Secrets view.", true
		case errors.Is(err, secrets.ErrProxyOnly):
			return fmt.Sprintf("%s is restricted to Proxy/script-only mode; use harbor_run_with_secrets instead of harbor_get_secret.", meta.Key), true
		case errors.Is(err, secrets.ErrMCPDenied):
			return fmt.Sprintf("MCP access is disabled for %s; enable 'MCP On' in Harbor Secrets to share it.", meta.Key), true
		case errors.Is(err, secrets.ErrNotFound):
			return fmt.Sprintf("secret %q not found in Harbor Secrets", args.Key), true
		default:
			return fmt.Sprintf("failed to get secret: %v", err), true
		}
	}

	if h.broker != nil {
		h.broker.Publish(events.Event{
			Type: "secrets.updated",
		})
		h.broker.Publish(events.Event{
			Type:    "secret.accessed",
			AgentID: agent.ID,
			Payload: map[string]any{
				"key":       meta.Key,
				"env":       meta.Env,
				"agentId":   agent.ID,
				"agentName": agent.Name,
				"tool":      "harbor_get_secret",
				"at":        time.Now().UTC().Format(time.RFC3339),
			},
		})
	}

	resp := map[string]string{
		"key":     meta.Key,
		"env":     meta.Env,
		"value":   val,
		"warning": "Do not echo, print, or quote this secret value in terminal output, chat replies, test evidence, or comments; refer to it only by key name. Prefer harbor_run_with_secrets for shell/curl commands.",
	}
	if meta.URL != "" {
		resp["url"] = meta.URL
	}
	if meta.Username != "" {
		resp["username"] = meta.Username
	}
	b, err := json.MarshalIndent(resp, "", "  ")
	if err != nil {
		return fmt.Sprintf("failed to encode secret: %v", err), true
	}
	return string(b), false
}

type cappedBuffer struct {
	buf       bytes.Buffer
	limit     int
	truncated bool
}

func (c *cappedBuffer) Write(p []byte) (int, error) {
	if c.limit <= 0 {
		return len(p), nil
	}
	remain := c.limit - c.buf.Len()
	if remain > 0 {
		if len(p) <= remain {
			_, _ = c.buf.Write(p)
		} else {
			_, _ = c.buf.Write(p[:remain])
			c.truncated = true
		}
	} else {
		c.truncated = true
	}
	return len(p), nil
}

func (c *cappedBuffer) String() string {
	s := c.buf.String()
	if c.truncated {
		s += "\n... (output truncated)"
	}
	return s
}

func scrubInjectedOutput(text string, vault *secrets.Vault, envVars map[string]string, entries []model.SecretEntry, extraSecrets ...string) string {
	out := vault.Redact(text)
	type pair struct {
		key string
		val string
	}
	pairs := make([]pair, 0, len(entries)+len(extraSecrets))
	for _, entry := range entries {
		val := envVars[entry.Key]
		if len(val) < 4 {
			continue
		}
		lower := strings.ToLower(val)
		if strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://") {
			continue
		}
		pairs = append(pairs, pair{key: entry.Key, val: val})
	}
	for _, tok := range extraSecrets {
		if len(tok) >= 6 {
			pairs = append(pairs, pair{key: "HARBOR_PROXY_TOKEN", val: tok})
		}
	}
	sort.Slice(pairs, func(i, j int) bool {
		if len(pairs[i].val) != len(pairs[j].val) {
			return len(pairs[i].val) > len(pairs[j].val)
		}
		return pairs[i].key < pairs[j].key
	})
	for _, p := range pairs {
		if strings.Contains(out, p.val) {
			out = strings.ReplaceAll(out, p.val, "[REDACTED:"+p.key+"]")
		}
	}
	return out
}

func (h *Handler) toolRunWithSecrets(ctx context.Context, agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	if h.vault == nil {
		return "secrets vault is unavailable", true
	}
	var args struct {
		SecretKeys     []string `json:"secretKeys"`
		Command        string   `json:"command"`
		Cwd            string   `json:"cwd"`
		TimeoutSeconds int      `json:"timeoutSeconds"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid arguments: %v", err), true
	}
	command := strings.TrimSpace(args.Command)
	if command == "" {
		return "command is required", true
	}

	cwd := model.ExpandHome(strings.TrimSpace(args.Cwd))
	if cwd == "" {
		cwd = agent.Cwd
	} else if !filepath.IsAbs(cwd) && agent.Cwd != "" {
		cwd = filepath.Join(agent.Cwd, cwd)
	}
	if cwd != "" {
		info, err := os.Stat(cwd)
		if err != nil || !info.IsDir() {
			return fmt.Sprintf("invalid working directory %q", cwd), true
		}
	}

	if errMsg, ok := h.requestSecretApproval(ctx, agent, "harbor_run_with_secrets", args.SecretKeys, command); !ok {
		return errMsg, true
	}

	envVars, entries, err := h.vault.ResolveForMCP(args.SecretKeys, agent.Name)
	if err != nil {
		switch {
		case errors.Is(err, secrets.ErrVaultLocked):
			return "Harbor Secrets vault is locked. Ask the user to unlock it in Harbor's Secrets view.", true
		case errors.Is(err, secrets.ErrMCPDenied):
			keyName := ""
			if len(entries) > 0 {
				keyName = entries[0].Key
			}
			return fmt.Sprintf("MCP access is disabled for %s; enable 'MCP On' in Harbor Secrets to share it.", keyName), true
		case errors.Is(err, secrets.ErrNotFound):
			return fmt.Sprintf("%v in Harbor Secrets", err), true
		default:
			return fmt.Sprintf("failed to resolve secrets: %v", err), true
		}
	}

	if h.broker != nil {
		h.broker.Publish(events.Event{
			Type: "secrets.updated",
		})
	}

	childEnvVars := make(map[string]string, len(envVars)+16)
	for k, v := range envVars {
		childEnvVars[k] = v
	}

	var proxy *secrets.SecretProxy
	var proxiedKeys []string
	var proxyToken string
	needsProxy := false
	for _, entry := range entries {
		if entry.ProxyOnly && secrets.IsValidHTTPURL(entry.URL) {
			needsProxy = true
			break
		}
	}
	if needsProxy {
		var placeholders map[string]string
		proxy, placeholders, err = secrets.StartSecretProxy(entries, envVars)
		if err != nil {
			return fmt.Sprintf("failed to start secret proxy: %v", err), true
		}
		defer proxy.Close()
		proxyToken = proxy.ProxyToken()
		for k, ph := range placeholders {
			childEnvVars[k] = ph
			proxiedKeys = append(proxiedKeys, k)
		}
		sort.Strings(proxiedKeys)
		for k, v := range proxy.EnvOverrides() {
			childEnvVars[k] = v
		}
	}

	timeoutSec := args.TimeoutSeconds
	if timeoutSec <= 0 {
		timeoutSec = 30
	} else if timeoutSec > 120 {
		timeoutSec = 120
	}

	execCtx, cancel := context.WithTimeout(ctx, time.Duration(timeoutSec)*time.Second)
	defer cancel()

	cmd := exec.CommandContext(execCtx, "sh", "-c", command)
	if cwd != "" {
		cmd.Dir = cwd
	}
	cmd.SysProcAttr = &syscall.SysProcAttr{Setpgid: true}
	cmd.Cancel = func() error {
		if cmd.Process != nil {
			return syscall.Kill(-cmd.Process.Pid, syscall.SIGKILL)
		}
		return nil
	}
	cmd.WaitDelay = 2 * time.Second

	rawEnv := os.Environ()
	envList := make([]string, 0, len(rawEnv)+len(childEnvVars))
	for _, kv := range rawEnv {
		if key, _, ok := strings.Cut(kv, "="); ok {
			if _, override := childEnvVars[key]; override {
				continue
			}
		}
		envList = append(envList, kv)
	}
	envKeys := make([]string, 0, len(childEnvVars))
	for k := range childEnvVars {
		envKeys = append(envKeys, k)
	}
	sort.Strings(envKeys)
	for _, k := range envKeys {
		envList = append(envList, k+"="+childEnvVars[k])
	}
	cmd.Env = envList

	stdoutBuf := &cappedBuffer{limit: maxRunOutputBytes}
	stderrBuf := &cappedBuffer{limit: maxRunOutputBytes}
	cmd.Stdout = stdoutBuf
	cmd.Stderr = stderrBuf

	runErr := cmd.Run()
	timedOut := errors.Is(execCtx.Err(), context.DeadlineExceeded)
	exitCode := 0
	if runErr != nil {
		var exitErr *exec.ExitError
		if errors.As(runErr, &exitErr) {
			exitCode = exitErr.ExitCode()
		} else if timedOut {
			exitCode = 124
		} else {
			return fmt.Sprintf("failed to execute command: %v", runErr), true
		}
	}

	injectedKeys := make([]string, 0, len(entries))
	for _, entry := range entries {
		injectedKeys = append(injectedKeys, entry.Key)
	}

	payload := map[string]any{
		"exitCode":     exitCode,
		"timedOut":     timedOut,
		"stdout":       scrubInjectedOutput(stdoutBuf.String(), h.vault, envVars, entries, proxyToken),
		"stderr":       scrubInjectedOutput(stderrBuf.String(), h.vault, envVars, entries, proxyToken),
		"injectedKeys": injectedKeys,
	}
	if len(proxiedKeys) > 0 {
		payload["proxiedKeys"] = proxiedKeys
	}
	outPayload, err := json.MarshalIndent(payload, "", "  ")
	if err != nil {
		return fmt.Sprintf("failed to encode command output: %v", err), true
	}
	return string(outPayload), false
}

func toolDefinitions() []toolDefinition {
	return []toolDefinition{
		{
			Name:        "harbor_report_changes",
			Description: "Register files or external git repos modified by this session (e.g. via Bash or worktrees) so Harbor tracks their diffs.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"paths": map[string]any{
						"type":        "array",
						"items":       map[string]any{"type": "string"},
						"description": "Modified file or repository directory paths.",
					},
					"summary": map[string]any{
						"type":        "string",
						"description": "Optional brief summary.",
					},
				},
				"required": []string{"paths"},
			},
		},
		{
			Name:        "harbor_submit_plan",
			Description: "Publish a concise, scannable plan with pointer steps to Harbor's Plan tab.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"title":   map[string]any{"type": "string", "description": "Short descriptive title."},
					"summary": map[string]any{"type": "string", "description": "1-2 sentence overview."},
					"status":  map[string]any{"type": "string", "enum": []string{"draft", "approved", "executing", "completed"}},
					"questions": map[string]any{
						"type":        "array",
						"description": "Open questions (strings or { question, options, recommended }).",
						"items":       map[string]any{},
					},
					"risks": map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Key risks as short bullets."},
					"verification": map[string]any{
						"type":        "array",
						"description": "Verification commands/checks (strings or { label, command, status }).",
						"items":       map[string]any{},
					},
					"steps": map[string]any{
						"type":        "array",
						"description": "Ordered concise pointer steps.",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"id":     map[string]any{"type": "string"},
								"title":  map[string]any{"type": "string", "description": "Short step title (3-8 words)."},
								"detail": map[string]any{"type": "string", "description": "1-sentence summary of what changes and why."},
								"status": map[string]any{"type": "string", "enum": []string{"pending", "in_progress", "done", "skipped"}},
								"files": map[string]any{
									"type": "array",
									"items": map[string]any{
										"type": "object",
										"properties": map[string]any{
											"targetName": map[string]any{"type": "string"},
											"filePath":   map[string]any{"type": "string"},
											"lineNumber": map[string]any{"type": "integer"},
										},
									},
								},
							},
							"required": []string{"title", "detail"},
						},
					},
				},
				"required": []string{"title", "summary", "steps"},
			},
		},
		{
			Name:        "harbor_update_plan_step",
			Description: "Update the status of a step in the active Harbor plan.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"stepId": map[string]any{"type": "string"},
					"status": map[string]any{"type": "string", "enum": []string{"pending", "in_progress", "done", "skipped"}},
				},
				"required": []string{"stepId", "status"},
			},
		},
		{
			Name:        "harbor_update_verification",
			Description: "Update one or more verification items on the active Harbor plan.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"id":     map[string]any{"type": "string", "description": "Verification ID (e.g. verify-1)."},
					"label":  map[string]any{"type": "string", "description": "Label/command match when id is omitted."},
					"status": map[string]any{"type": "string", "enum": []string{"pending", "passed", "failed"}},
					"note":   map[string]any{"type": "string", "description": "Short result note (<120 chars)."},
					"updates": map[string]any{
						"type":        "array",
						"description": "Batch updates.",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"id":     map[string]any{"type": "string"},
								"label":  map[string]any{"type": "string"},
								"status": map[string]any{"type": "string", "enum": []string{"pending", "passed", "failed"}},
								"note":   map[string]any{"type": "string"},
							},
							"required": []string{"status"},
						},
					},
				},
			},
		},
		{
			Name:        "harbor_get_deployments",
			Description: "Get Harbor's cached GitHub environment deployments and recent workflow runs for touched repos.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"environment":      map[string]any{"type": "string", "description": "Filter by environment (e.g. dev1, dev2)."},
					"refresh":          map[string]any{"type": "boolean", "description": "Bypass 30s cache."},
					"includeWorkflows": map[string]any{"type": "boolean", "description": "Include dispatchable workflows."},
					"includeLogs":      map[string]any{"type": "boolean", "description": "Include failed run log snippets."},
				},
			},
		},
		{
			Name:        "harbor_raise_issues",
			Description: "Publish review findings to Harbor's Issues tab and inline diff view (merges with existing issues unless replaceAll: true).",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"pr": map[string]any{
						"type":        "object",
						"description": "GitHub PR metadata for inline comments.",
						"properties": map[string]any{
							"repo":    map[string]any{"type": "string", "description": "owner/repo"},
							"number":  map[string]any{"type": "integer"},
							"url":     map[string]any{"type": "string"},
							"headSha": map[string]any{"type": "string"},
						},
					},
					"replaceAll": map[string]any{
						"type":        "boolean",
						"description": "Replace all existing issues (default false appends/merges).",
					},
					"issues": map[string]any{
						"type": "array",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"id":         map[string]any{"type": "string", "description": "Existing issue ID to update."},
								"targetName": map[string]any{"type": "string"},
								"filePath":   map[string]any{"type": "string", "description": "Repo-relative file path."},
								"lineNumber": map[string]any{"type": "integer", "description": "Diff line (or range start)."},
								"endLine":    map[string]any{"type": "integer", "description": "Inclusive range end line."},
								"diffSide":   map[string]any{"type": "string", "enum": []string{"RIGHT", "LEFT"}, "description": "PR diff side (default RIGHT)."},
								"severity":   map[string]any{"type": "string", "enum": []string{"critical", "high", "medium", "low"}},
								"category":   map[string]any{"type": "string", "enum": []string{"bug", "security", "race", "edge-case", "perf", "quality"}},
								"title":      map[string]any{"type": "string", "description": "Concise title without status prefixes."},
								"detail":     map[string]any{"type": "string"},
								"status":     map[string]any{"type": "string", "enum": []string{"open", "fixed", "dismissed"}},
								"resolution": map[string]any{"type": "string", "description": "Short reason (e.g. deferred, ignored, accepted)."},
								"suggestion": map[string]any{"type": "string", "description": "Optional fix snippet."},
								"prComment":  map[string]any{"type": "string", "description": "Optional markdown PR comment."},
								"prRepo":     map[string]any{"type": "string"},
								"prNumber":   map[string]any{"type": "integer"},
								"prUrl":      map[string]any{"type": "string"},
								"commitSha":  map[string]any{"type": "string"},
							},
							"required": []string{"filePath", "lineNumber", "severity", "title", "detail"},
						},
					},
				},
				"required": []string{"issues"},
			},
		},
		{
			Name:        "harbor_update_issue",
			Description: "Mark one or more Harbor issues as fixed, dismissed, or open.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"issueId":    map[string]any{"type": "string"},
					"filePath":   map[string]any{"type": "string", "description": "Match when issueId is omitted."},
					"lineNumber": map[string]any{"type": "integer"},
					"title":      map[string]any{"type": "string", "description": "Title match fallback."},
					"status":     map[string]any{"type": "string", "description": "fixed | dismissed | open"},
					"resolution": map[string]any{"type": "string", "description": "Short reason (e.g. deferred, ignored, accepted)."},
					"updates": map[string]any{
						"type":        "array",
						"description": "Batch updates.",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"issueId":    map[string]any{"type": "string"},
								"filePath":   map[string]any{"type": "string"},
								"lineNumber": map[string]any{"type": "integer"},
								"title":      map[string]any{"type": "string"},
								"status":     map[string]any{"type": "string"},
								"resolution": map[string]any{"type": "string"},
							},
							"required": []string{"status"},
						},
					},
				},
			},
		},
		{
			Name:        "harbor_set_status",
			Description: "Update session status and detail in Harbor's sidebar.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"status": map[string]any{"type": "string", "enum": []string{"working", "needs_attention", "idle"}},
					"detail": map[string]any{"type": "string"},
				},
				"required": []string{"detail"},
			},
		},
		{
			Name:        "harbor_rename_session",
			Description: "Auto-rename this Harbor session to a ticket ID or short task title (no-op if user set a custom title).",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"name": map[string]any{"type": "string", "description": "Concise title, e.g. JUNO-3466 or JUNO-3466 rate limits (max 48 chars)."},
				},
				"required": []string{"name"},
			},
		},
		{
			Name:        "harbor_upsert_tests",
			Description: "Publish or update QA test cases in Harbor's Tests tab, split by owner (agent vs user) and stage (local vs post_deploy).",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"replace": map[string]any{
						"type":        "boolean",
						"description": "Replace all existing tests (default false merges by id/title).",
					},
					"tests": map[string]any{
						"type": "array",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"id":       map[string]any{"type": "string"},
								"title":    map[string]any{"type": "string"},
								"owner":    map[string]any{"type": "string", "enum": []string{"agent", "user"}},
								"stage":    map[string]any{"type": "string", "enum": []string{"local", "post_deploy"}},
								"status":   map[string]any{"type": "string", "enum": []string{"pending", "running", "passed", "failed", "skipped"}},
								"steps":    map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
								"expected": map[string]any{"type": "string"},
								"command":  map[string]any{"type": "string", "description": "Shell command for agent-runnable tests."},
								"evidence": map[string]any{"type": "string", "description": "Short observed output/result."},
								"filePath": map[string]any{"type": "string"},
								"source":   map[string]any{"type": "string"},
							},
							"required": []string{"title"},
						},
					},
				},
				"required": []string{"tests"},
			},
		},
		{
			Name:        "harbor_update_test",
			Description: "Update status and evidence for one or more Harbor test cases.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"testId":   map[string]any{"type": "string"},
					"title":    map[string]any{"type": "string"},
					"status":   map[string]any{"type": "string", "enum": []string{"pending", "running", "passed", "failed", "skipped"}},
					"evidence": map[string]any{"type": "string"},
					"updates": map[string]any{
						"type": "array",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"testId":   map[string]any{"type": "string"},
								"title":    map[string]any{"type": "string"},
								"status":   map[string]any{"type": "string", "enum": []string{"pending", "running", "passed", "failed", "skipped"}},
								"evidence": map[string]any{"type": "string"},
							},
							"required": []string{"status"},
						},
					},
				},
			},
		},
		{
			Name:        "harbor_list_secrets",
			Description: "List Harbor Secrets metadata (key, env, url, username, description, allowMcp) without returning secret values.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"env": map[string]any{"type": "string", "description": "Optional env filter (e.g. dev3, staging)."},
				},
			},
		},
		{
			Name:        "harbor_get_secret",
			Description: "Read one MCP-enabled Harbor Secret by key for non-shell tools (e.g. Playwright). Never echo values; prefer harbor_run_with_secrets for shell.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"key": map[string]any{"type": "string", "description": "Secret key name."},
				},
				"required": []string{"key"},
			},
		},
		{
			Name:        "harbor_run_with_secrets",
			Description: "Run a shell command with MCP-enabled Harbor Secrets injected as env vars ($KEY, $KEY_USERNAME, $KEY_URL) and stdout/stderr redaction.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"secretKeys": map[string]any{
						"type":        "array",
						"items":       map[string]any{"type": "string"},
						"description": "Secret keys to inject as env vars.",
					},
					"command":        map[string]any{"type": "string", "description": "Shell command referencing $KEY env vars."},
					"cwd":            map[string]any{"type": "string", "description": "Optional working dir (default: session cwd)."},
					"timeoutSeconds": map[string]any{"type": "integer", "description": "Timeout seconds (default 30, max 120)."},
				},
				"required": []string{"secretKeys", "command"},
			},
		},
	}
}

func writeRPCResult(w http.ResponseWriter, id json.RawMessage, result any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusOK)
	_ = json.NewEncoder(w).Encode(rpcResponse{
		JSONRPC: "2.0",
		ID:      id,
		Result:  result,
	})
}

func writeRPCError(w http.ResponseWriter, httpStatus int, id json.RawMessage, code int, msg string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(httpStatus)
	_ = json.NewEncoder(w).Encode(rpcResponse{
		JSONRPC: "2.0",
		ID:      id,
		Error: &rpcError{
			Code:    code,
			Message: msg,
		},
	})
}
