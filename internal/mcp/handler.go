package mcp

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
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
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
	harborMCPInstructions  = `Harbor session MCP server. Harbor system instructions are already provided via --append-system-prompt; if any Harbor MCP tool is deferred, load it via ToolSearch first (e.g. "select:mcp__harbor__harbor_submit_plan").`
)

type DeploymentsFetcher func(ctx context.Context, agentID string, refresh bool) ([]model.RepoDeployments, error)

type Handler struct {
	store            *store.Store
	vault            *secrets.Vault
	broker           *events.Broker
	watcher          *watcher.Manager
	refreshDiff      func(agentID string)
	fetchDeployments DeploymentsFetcher
}

func NewHandler(st *store.Store, broker *events.Broker, watch *watcher.Manager, refreshDiff func(string)) *Handler {
	return &Handler{
		store:       st,
		broker:      broker,
		watcher:     watch,
		refreshDiff: refreshDiff,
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
		text, isErr := h.callTool(agent, params.Name, params.Arguments)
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

func (h *Handler) callTool(agent model.Agent, name string, rawArgs json.RawMessage) (string, bool) {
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
		return h.toolGetSecret(agent, rawArgs)
	case "harbor_run_with_secrets":
		return h.toolRunWithSecrets(agent, rawArgs)
	case "harbor_set_status":
		return h.toolSetStatus(agent, rawArgs)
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

func (h *Handler) toolListSecrets(rawArgs json.RawMessage) (string, bool) {
	if h.vault == nil {
		return "secrets vault is unavailable", true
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
		Key         string `json:"key"`
		Env         string `json:"env"`
		URL         string `json:"url,omitempty"`
		Username    string `json:"username,omitempty"`
		Description string `json:"description,omitempty"`
		AllowMCP    bool   `json:"allowMcp"`
		LastUsedAt  string `json:"lastUsedAt,omitempty"`
		LastUsedBy  string `json:"lastUsedBy,omitempty"`
	}
	items := make([]secretMeta, 0, len(entries))
	for _, e := range entries {
		items = append(items, secretMeta{
			Key:         e.Key,
			Env:         e.Env,
			URL:         e.URL,
			Username:    e.Username,
			Description: e.Description,
			AllowMCP:    e.AllowMCP,
			LastUsedAt:  e.LastUsedAt,
			LastUsedBy:  e.LastUsedBy,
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

func (h *Handler) toolGetSecret(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	if h.vault == nil {
		return "secrets vault is unavailable", true
	}
	var args struct {
		Key string `json:"key"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid arguments: %v", err), true
	}

	val, meta, err := h.vault.GetForMCP(args.Key, agent.Name)
	if err != nil {
		switch {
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

func scrubInjectedOutput(text string, vault *secrets.Vault, envVars map[string]string, entries []model.SecretEntry) string {
	out := vault.Redact(text)
	type pair struct {
		key string
		val string
	}
	pairs := make([]pair, 0, len(entries))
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

func (h *Handler) toolRunWithSecrets(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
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

	envVars, entries, err := h.vault.ResolveForMCP(args.SecretKeys, agent.Name)
	if err != nil {
		switch {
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

	timeoutSec := args.TimeoutSeconds
	if timeoutSec <= 0 {
		timeoutSec = 30
	} else if timeoutSec > 120 {
		timeoutSec = 120
	}

	ctx, cancel := context.WithTimeout(context.Background(), time.Duration(timeoutSec)*time.Second)
	defer cancel()

	cmd := exec.CommandContext(ctx, "sh", "-c", command)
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
	envList := make([]string, 0, len(rawEnv)+len(envVars))
	for _, kv := range rawEnv {
		if key, _, ok := strings.Cut(kv, "="); ok {
			if _, override := envVars[key]; override {
				continue
			}
		}
		envList = append(envList, kv)
	}
	envKeys := make([]string, 0, len(envVars))
	for k := range envVars {
		envKeys = append(envKeys, k)
	}
	sort.Strings(envKeys)
	for _, k := range envKeys {
		envList = append(envList, k+"="+envVars[k])
	}
	cmd.Env = envList

	stdoutBuf := &cappedBuffer{limit: maxRunOutputBytes}
	stderrBuf := &cappedBuffer{limit: maxRunOutputBytes}
	cmd.Stdout = stdoutBuf
	cmd.Stderr = stderrBuf

	runErr := cmd.Run()
	timedOut := errors.Is(ctx.Err(), context.DeadlineExceeded)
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

	outPayload, err := json.MarshalIndent(map[string]any{
		"exitCode":     exitCode,
		"timedOut":     timedOut,
		"stdout":       scrubInjectedOutput(stdoutBuf.String(), h.vault, envVars, entries),
		"stderr":       scrubInjectedOutput(stderrBuf.String(), h.vault, envVars, entries),
		"injectedKeys": injectedKeys,
	}, "", "  ")
	if err != nil {
		return fmt.Sprintf("failed to encode command output: %v", err), true
	}
	return string(outPayload), false
}

func toolDefinitions() []toolDefinition {
	return []toolDefinition{
		{
			Name:        "harbor_report_changes",
			Description: "Register files or external git repositories modified by this session (e.g. via Bash scripts or generators) so Harbor attributes their diffs cleanly to this session.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"paths": map[string]any{
						"type":        "array",
						"items":       map[string]any{"type": "string"},
						"description": "File or repository directory paths modified by this session.",
					},
					"summary": map[string]any{
						"type":        "string",
						"description": "Optional brief description of the change.",
					},
				},
				"required": []string{"paths"},
			},
		},
		{
			Name:        "harbor_submit_plan",
			Description: "Summarize your plan into concise, easy-to-scan pointers and publish it to Harbor's Plan tab whenever asked to plan a task or before exiting Plan Mode.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"title":     map[string]any{"type": "string", "description": "Short descriptive plan title."},
					"summary":   map[string]any{"type": "string", "description": "1-2 sentence overview of the goal and approach."},
					"status":    map[string]any{"type": "string", "enum": []string{"draft", "approved", "executing", "completed"}},
					"questions": map[string]any{
						"type":        "array",
						"description": "Open design decisions or questions for the user (strings or { question, options, recommended } quick-pick objects).",
						"items":       map[string]any{},
					},
					"risks": map[string]any{"type": "array", "items": map[string]any{"type": "string"}, "description": "Key risks, edge cases, or assumptions as short bullets."},
					"verification": map[string]any{
						"type":        "array",
						"description": "Concrete commands or test checks proving the plan works (strings or { label, command, status } objects).",
						"items":       map[string]any{},
					},
					"steps": map[string]any{
						"type":        "array",
						"description": "Ordered list of concise, actionable pointer steps.",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"id":     map[string]any{"type": "string"},
								"title":  map[string]any{"type": "string", "description": "Short scannable pointer title (3-8 words)."},
								"detail": map[string]any{"type": "string", "description": "Concise 1-sentence pointer explaining what this step changes and why."},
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
			Description: "Update status of an individual step in the active Harbor plan.",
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
			Description: "Update one or more verification checklist items on the active Harbor plan after testing or checking them.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"id":     map[string]any{"type": "string", "description": "Verification item ID (e.g. verify-1)."},
					"label":  map[string]any{"type": "string", "description": "Label or command substring to match when id is omitted."},
					"status": map[string]any{"type": "string", "enum": []string{"pending", "passed", "failed"}},
					"note":   map[string]any{"type": "string", "description": "Optional short result note or error summary (under ~120 chars)."},
					"updates": map[string]any{
						"type":        "array",
						"description": "Batch list of verification updates.",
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
			Description: "Return Harbor's cached GitHub environment deployments (branch, commit SHA, actor, age, status, run URL) and recent workflow runs for repos touched by this session.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"environment":      map[string]any{"type": "string", "description": "Optional environment name filter (e.g. dev1, dev2, dev3)."},
					"refresh":          map[string]any{"type": "boolean", "description": "Set true to bypass Harbor's 30s deployment cache."},
					"includeWorkflows": map[string]any{"type": "boolean", "description": "Set true to include dispatchable workflow specs (omitted by default to keep responses compact)."},
					"includeLogs":      map[string]any{"type": "boolean", "description": "Set true to include failed run log snippets (omitted by default to keep responses compact)."},
				},
			},
		},
		{
			Name:        "harbor_raise_issues",
			Description: "Publish structured review findings (critical/high/medium/low) to Harbor's Issues tab and inline diff view whenever asked to review code, changes, or one or more GitHub PRs. Scoping with distinct pr objects preserves findings from other PRs side-by-side. Keep titles clean (do not prefix [FIXED] or [DEFERRED]); pass status fixed/dismissed for already-resolved items or call harbor_update_issue.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"pr": map[string]any{
						"type":        "object",
						"description": "Optional GitHub PR metadata when reviewing a PR (populates inline GitHub comment targets and scopes replacement to that PR).",
						"properties": map[string]any{
							"repo":    map[string]any{"type": "string", "description": "GitHub owner/repo (e.g. acme/api)."},
							"number":  map[string]any{"type": "integer", "description": "Pull request number."},
							"url":     map[string]any{"type": "string", "description": "Full GitHub pull request URL."},
							"headSha": map[string]any{"type": "string", "description": "Head commit SHA of the PR."},
						},
					},
					"replaceAll": map[string]any{
						"type":        "boolean",
						"description": "Set true to clear findings from other PRs; default false preserves other PRs' findings side-by-side.",
					},
					"issues": map[string]any{
						"type": "array",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"id":         map[string]any{"type": "string", "description": "Optional existing issue ID to update in place."},
								"targetName": map[string]any{"type": "string"},
								"filePath":   map[string]any{"type": "string", "description": "Repo-relative file path (e.g. internal/auth/refresh.go)."},
								"lineNumber": map[string]any{"type": "integer", "description": "Diff line number (or start line of a multi-line range)."},
								"endLine":    map[string]any{"type": "integer", "description": "Optional inclusive end line for multi-line comments."},
								"diffSide":   map[string]any{"type": "string", "enum": []string{"RIGHT", "LEFT"}, "description": "PR diff side (default RIGHT)."},
								"severity":   map[string]any{"type": "string", "enum": []string{"critical", "high", "medium", "low"}},
								"category":   map[string]any{"type": "string", "enum": []string{"bug", "security", "race", "edge-case", "perf", "quality"}},
								"title":      map[string]any{"type": "string", "description": "Concise issue title without status bracket prefixes."},
								"detail":     map[string]any{"type": "string"},
								"status":     map[string]any{"type": "string", "enum": []string{"open", "fixed", "dismissed"}, "description": "Defaults to open. Use fixed or dismissed for resolved/deferred/ignored findings."},
								"resolution": map[string]any{"type": "string", "description": "Optional short resolution label (e.g. deferred, ignored, accepted, kept)."},
								"suggestion": map[string]any{"type": "string", "description": "Optional replacement code snippet or concrete fix."},
								"prComment":  map[string]any{"type": "string", "description": "Optional pre-drafted concise markdown comment ready to post on a GitHub PR."},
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
			Description: "Mark one or more Harbor review issues as fixed, dismissed (for deferred, ignored, accepted, kept, or no-change-needed findings), or reopened (open).",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"issueId":    map[string]any{"type": "string", "description": "Existing issue ID (for single update)."},
					"filePath":   map[string]any{"type": "string", "description": "File path to match when issueId is omitted."},
					"lineNumber": map[string]any{"type": "integer", "description": "Line number to match alongside filePath."},
					"title":      map[string]any{"type": "string", "description": "Title substring/exact match fallback."},
					"status":     map[string]any{"type": "string", "description": "Use fixed (code fixed), dismissed (deferred, ignored, accepted, kept, wontfix, no change needed), or open."},
					"resolution": map[string]any{"type": "string", "description": "Optional short reason label shown in Resolved tab (e.g. deferred, ignored, accepted)."},
					"updates": map[string]any{
						"type":        "array",
						"description": "Batch list of issue updates.",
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
			Description: "Update the session status and short status detail shown in Harbor's sidebar.",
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
			Name:        "harbor_upsert_tests",
			Description: "Publish or update test cases in Harbor's Tests tab, split between Claude-verifiable checks (owner: agent — includes CLI/unit/API checks and Playwright/Chrome browser/login flows runnable with credentials/URLs from harbor_list_secrets / harbor_get_secret) and manual QA checks (owner: user — subjective visual QA, external 2FA/inboxes, or flows without stored credentials), tagged local (pre-PR) or post_deploy (staging/dev).",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"replace": map[string]any{
						"type":        "boolean",
						"description": "Set true to replace all existing tests; default false merges by id/title.",
					},
					"tests": map[string]any{
						"type": "array",
						"items": map[string]any{
							"type": "object",
							"properties": map[string]any{
								"id":       map[string]any{"type": "string"},
								"title":    map[string]any{"type": "string", "description": "Short, concrete test case title."},
								"owner":    map[string]any{"type": "string", "enum": []string{"agent", "user"}},
								"stage":    map[string]any{"type": "string", "enum": []string{"local", "post_deploy"}},
								"status":   map[string]any{"type": "string", "enum": []string{"pending", "running", "passed", "failed", "skipped"}},
								"steps":    map[string]any{"type": "array", "items": map[string]any{"type": "string"}},
								"expected": map[string]any{"type": "string"},
								"command":  map[string]any{"type": "string", "description": "Shell/test command for agent-verifiable cases."},
								"evidence": map[string]any{"type": "string", "description": "Short observed command output or QA result."},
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
			Description: "Update status and optional evidence for one or more Harbor test cases (e.g., running, passed, failed, skipped) after verification.",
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
			Description: "List metadata (key, env, optional url, optional username, description, allowMcp, lastUsed) for credentials stored in Harbor Secrets without returning password/secret values.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"env": map[string]any{"type": "string", "description": "Optional environment filter (e.g. dev3, dev1, staging)."},
				},
			},
		},
		{
			Name:        "harbor_get_secret",
			Description: "Retrieve a single credential value from Harbor Secrets by key when non-shell tools (e.g. Playwright/browser) require it (only returns secrets marked MCP On and records audit last-used info). Never echo or quote secret values; prefer harbor_run_with_secrets for shell/curl commands.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"key": map[string]any{"type": "string", "description": "Secret key name (e.g. DEV3_TEST_PASSWORD)."},
				},
				"required": []string{"key"},
			},
		},
		{
			Name:        "harbor_run_with_secrets",
			Description: "Run a shell command with MCP-enabled Harbor Secrets injected as subprocess environment variables ($KEY, plus $KEY_USERNAME and $KEY_URL when set) so raw passwords/tokens never enter chat or terminal output. Any leaked secret values in stdout/stderr are redacted.",
			InputSchema: map[string]any{
				"type": "object",
				"properties": map[string]any{
					"secretKeys": map[string]any{
						"type":        "array",
						"items":       map[string]any{"type": "string"},
						"description": "Vault secret keys to inject as environment variables (e.g. [\"DEV3_ADMIN_NIKHIL\"]).",
					},
					"command":        map[string]any{"type": "string", "description": "Shell command referencing injected env vars (e.g. curl using $KEY)."},
					"cwd":            map[string]any{"type": "string", "description": "Optional working directory (defaults to session cwd)."},
					"timeoutSeconds": map[string]any{"type": "integer", "description": "Optional timeout in seconds (default 30, max 120)."},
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
