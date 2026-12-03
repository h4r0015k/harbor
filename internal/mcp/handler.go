package mcp

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"strings"
	"time"

	"harbor/internal/events"
	"harbor/internal/git"
	"harbor/internal/model"
	"harbor/internal/store"
	"harbor/internal/watcher"
)

const (
	protocolVersionDefault = "2025-03-26"
	maxMCPBodyBytes        = 2 << 20
	harborMCPInstructions  = `You are running inside Harbor. Harbor's MCP tools may be deferred — use ToolSearch (e.g. "select:mcp__harbor__harbor_submit_plan" or "select:mcp__harbor__harbor_raise_issues") to load them before calling:
- Whenever the user asks you to plan, design, outline, or architect a task (or before exiting Plan Mode), summarize your plan into crisp, easy-to-scan pointers and call mcp__harbor__harbor_submit_plan (short title, 1-2 sentence summary, concise step pointers with 1-sentence details and touched files, open questions with optional quick-pick options, key risks, and verification checks).
- After calling mcp__harbor__harbor_submit_plan, keep your terminal reply brief (1-2 lines pointing to Harbor's Plan tab) instead of printing a long markdown plan.
- Whenever the user asks you to review code, changes, files, a branch, or a GitHub PR, load and call mcp__harbor__harbor_raise_issues with structured findings ranked critical | high | medium | low. For GitHub PR reviews, populate the top-level pr object (repo, number, url, headSha) and repo-relative filePath + exact diff lineNumber on each issue; keep your terminal reply brief pointing to Harbor's Issues tab.
- When findings are fixed in code OR deferred, ignored, accepted, or require no change, update them via mcp__harbor__harbor_update_issue (status "fixed" or "dismissed", with resolution like "deferred" / "ignored" / "accepted") — NEVER re-raise resolved or deferred items as open with [FIXED] / [DEFERRED] title prefixes.
- As you execute an approved plan, update step progress with mcp__harbor__harbor_update_plan_step.
- Whenever you run or verify checks from the plan (especially when asked to test a flow), update verification items via mcp__harbor__harbor_update_verification (status "passed" | "failed" | "pending" with a short note).
- Before inspecting what branch, commit, or run is currently live in staging/dev environments (e.g. dev1/dev2/dev3), call mcp__harbor__harbor_get_deployments first instead of running slow sequential gh commands.
- Whenever you create a git worktree or modify files via Bash, call mcp__harbor__harbor_report_changes with the modified paths.`
)

type DeploymentsFetcher func(ctx context.Context, agentID string, refresh bool) ([]model.RepoDeployments, error)

type Handler struct {
	store            *store.Store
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

func (h *Handler) toolSubmitPlan(agent model.Agent, rawArgs json.RawMessage) (string, bool) {
	plan, err := model.DecodeAgentPlan(rawArgs)
	if err != nil {
		return fmt.Sprintf("invalid plan arguments: %v", err), true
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
		Refresh     bool   `json:"refresh"`
		Environment string `json:"environment"`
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
	if envFilter != "" {
		filtered := make([]model.RepoDeployments, 0, len(repos))
		for _, repo := range repos {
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
			repoCopy := repo
			repoCopy.Environments = matchedEnvs
			repoCopy.PendingApprovals = matchedApprovals
			repoCopy.Runs = matchedRuns
			filtered = append(filtered, repoCopy)
		}
		repos = filtered
	}

	encoded, err := json.Marshal(repos)
	if err != nil {
		return fmt.Sprintf("failed to encode deployments: %v", err), true
	}
	return string(encoded), false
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
	saved, err := h.store.UpsertIssuesScoped(agent.ID, issues, args.PR, args.ReplaceAll)
	if err != nil {
		return fmt.Sprintf("failed to raise issues: %v", err), true
	}

	h.broker.Publish(events.Event{
		Type:    "issues.updated",
		AgentID: agent.ID,
		Payload: saved,
	})
	openCount := 0
	resolvedCount := 0
	summaryParts := make([]string, 0, len(saved))
	for _, iss := range saved {
		if iss.Status == model.IssueStatusOpen {
			openCount++
		} else {
			resolvedCount++
		}
		if len(summaryParts) < 20 {
			summaryParts = append(summaryParts, fmt.Sprintf("%s (%s:%d [%s])", iss.ID, iss.FilePath, iss.LineNumber, iss.Status))
		}
	}
	if len(saved) == 0 {
		return "Recorded 0 review issues", false
	}
	return fmt.Sprintf("Recorded %d review issue(s) (%d open, %d resolved): %s", len(saved), openCount, resolvedCount, strings.Join(summaryParts, ", ")), false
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

	saved, matched, err := h.store.UpdateIssuesBatch(agent.ID, updates)
	if err != nil {
		return fmt.Sprintf("failed to update issues: %v", err), true
	}

	h.broker.Publish(events.Event{
		Type:    "issues.updated",
		AgentID: agent.ID,
		Payload: saved,
	})

	openCount, resolvedCount := 0, 0
	for _, iss := range saved {
		if iss.Status == model.IssueStatusOpen {
			openCount++
		} else {
			resolvedCount++
		}
	}
	return fmt.Sprintf("Updated %d issue(s); %d open, %d resolved", matched, openCount, resolvedCount), false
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
	if detail := strings.TrimSpace(args.Detail); detail != "" {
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
					"environment": map[string]any{"type": "string", "description": "Optional environment name filter (e.g. dev1, dev2, dev3)."},
					"refresh":     map[string]any{"type": "boolean", "description": "Set true to bypass Harbor's 30s deployment cache."},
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
