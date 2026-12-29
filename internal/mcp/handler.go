package mcp

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"sync"
	"time"

	"harbor/internal/connectors"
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
type SessionStarter func(agent model.Agent) error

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
	connectors       *connectors.Manager
	broker           *events.Broker
	watcher          *watcher.Manager
	refreshDiff      func(agentID string)
	fetchDeployments DeploymentsFetcher
	startSession     SessionStarter

	approvalMu       sync.Mutex
	pendingApprovals map[string]*pendingApproval
	sessionGrants    map[string]map[string]bool
	approvalTimeout  time.Duration

	auditMu  sync.Mutex
	auditLog []model.SecretAuditEntry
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

func (h *Handler) SetConnectorsManager(m *connectors.Manager) {
	h.connectors = m
}

func (h *Handler) SetSessionStarter(fn SessionStarter) {
	h.startSession = fn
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
	case "harbor_hooks_list":
		return h.toolHooksList()
	case "harbor_hooks_read":
		return h.toolHooksRead(rawArgs)
	case "harbor_hook_push":
		return h.toolHookPush(ctx, agent, rawArgs)
	case "harbor_spawn_child_session":
		return h.toolSpawnChildSession(agent, rawArgs)
	case "harbor_list_child_sessions":
		return h.toolListChildSessions(agent, rawArgs)
	default:
		return fmt.Sprintf("unknown tool: %s", name), true
	}
}

func (h *Handler) toolReportChanges(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	var args struct {
		Paths      []string `json:"paths"`
		MustReview []struct {
			Path   string `json:"path"`
			Reason string `json:"reason"`
		} `json:"mustReview"`
		Summary string `json:"summary"`
	}
	if err := json.Unmarshal(rawArgs, &args); err != nil {
		return fmt.Sprintf("invalid arguments: %v", err), true
	}
	if len(args.Paths) == 0 && len(args.MustReview) == 0 {
		return "supply paths and/or mustReview entries", true
	}

	var recorded []string
	var flagged []string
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

	for _, mr := range args.MustReview {
		p := strings.TrimSpace(mr.Path)
		if p == "" {
			continue
		}
		repoRoot, relPath, ok := git.ResolveRepoFile(p, agent.Cwd)
		if !ok || relPath == "" {
			ignored = append(ignored, p)
			continue
		}
		updated, targetAdded, changed, err := h.store.RecordMustReview(agent.ID, repoRoot, relPath, mr.Reason)
		if err != nil {
			return fmt.Sprintf("failed to flag mustReview %q: %v", p, err), true
		}
		latestAgent = updated
		if targetAdded {
			anyTargetAdded = true
		}
		if changed {
			anyChanged = true
		}
		flagged = append(flagged, repoRoot+":"+relPath)
	}

	if len(recorded) == 0 && len(flagged) == 0 {
		return fmt.Sprintf("none of the supplied paths resolved to a git repository file (%s)", strings.Join(ignored, ", ")), true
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

	var parts []string
	if len(recorded) > 0 {
		parts = append(parts, fmt.Sprintf("Recorded %d path(s): %s", len(recorded), strings.Join(recorded, ", ")))
	}
	if len(flagged) > 0 {
		parts = append(parts, fmt.Sprintf("Flagged %d must-review file(s): %s", len(flagged), strings.Join(flagged, ", ")))
	}
	msg := strings.Join(parts, "; ")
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
		issues[i].PRComment = h.redact(issues[i].PRComment)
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
