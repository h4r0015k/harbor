package server

import (
	"context"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"harbor/internal/events"
	"harbor/internal/git"
	"harbor/internal/model"
	"harbor/internal/terminal"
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
			_, _ = fmt.Fprintf(w, "event: %s\ndata: %s\n\n", ev.Type, data)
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

func (s *Server) handleUpsertPlan(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var plan model.AgentPlan
	if err := decodeJSON(w, r, &plan); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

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
	if saved.Status == model.PlanStatusExecuting {
		msg := fmt.Sprintf("Plan v%d (%s) approved. Execute the approved steps and report progress via harbor_update_plan_step.", saved.Version, saved.Title)
		_ = s.term.SubmitPrompt(id, msg)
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

	issues, err := s.store.UpsertIssues(id, in.Issues)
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

func (s *Server) handleUpdateIssueStatus(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	issueID := r.PathValue("issueId")

	var in model.UpdateIssueStatusInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	updated, err := s.store.UpdateIssueStatus(id, issueID, in.Status)
	if err != nil {
		writeStoreError(w, err)
		return
	}

	if all, err := s.store.GetIssues(id); err == nil {
		s.broker.Publish(events.Event{
			Type:    "issues.updated",
			AgentID: id,
			Payload: all,
		})
	}
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleRunCodeReview(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	issues, err := s.store.GetIssues(id)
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

func (s *Server) handleSendFeedback(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if _, ok := s.store.GetAgent(id); !ok {
		writeError(w, http.StatusNotFound, "not found")
		return
	}

	var payload struct {
		Items []model.FeedbackItem `json:"items"`
	}
	if err := decodeJSON(w, r, &payload); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	if len(payload.Items) == 0 {
		writeError(w, http.StatusBadRequest, "items cannot be empty")
		return
	}

	prompt := model.FormatFeedbackPrompt(payload.Items)
	injected := s.term.SubmitPrompt(id, prompt) == nil
	if injected {
		status := model.AgentStatusWorking
		detail := fmt.Sprintf("Addressing %d review point(s)", len(payload.Items))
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

func (s *Server) handleGetPRs(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	prs, err := s.store.GetPRs(id)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, prs)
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

func promptRequestsPlan(prompt string) bool {
	trimmed := strings.ToLower(strings.TrimSpace(prompt))
	if trimmed == "" {
		return false
	}
	wantsRevision := strings.Contains(trimmed, "revise") ||
		strings.Contains(trimmed, "re-plan") ||
		strings.Contains(trimmed, "replan") ||
		strings.Contains(trimmed, "update the plan") ||
		strings.Contains(trimmed, "change the plan")
	if !wantsRevision {
		for _, prefix := range planApprovalPrefixes {
			if trimmed == prefix || strings.HasPrefix(trimmed, prefix+" ") || strings.HasPrefix(trimmed, prefix+",") || strings.HasPrefix(trimmed, prefix+".") {
				return false
			}
		}
	}
	return planIntentRe.MatchString(trimmed)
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

	switch eventName {
	case "PreToolUse":
		if strings.EqualFold(in.ToolName, "Bash") {
			snaps := git.SnapshotWorkspaceDirty(r.Context(), hookCwd, extraRoots)
			s.saveBashSnapshot(snapKey, bashSnapEntry{
				rootDir:    hookCwd,
				extraRoots: extraRoots,
				repos:      snaps,
				at:         time.Now(),
			})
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
				if strings.EqualFold(in.ToolName, "Write") && strings.Contains(filepath.ToSlash(editedPath), "/.claude/plans/") {
					resolvedPlanPath := model.ExpandHome(editedPath)
					if !filepath.IsAbs(resolvedPlanPath) && hookCwd != "" {
						resolvedPlanPath = filepath.Join(hookCwd, resolvedPlanPath)
					}
					if raw, err := os.ReadFile(resolvedPlanPath); err == nil && len(raw) <= 128*1024 {
						s.maybePublishFallbackPlan(id, string(raw))
					}
				}
				if repoRoot, relPath, ok := git.ResolveRepoFile(editedPath, hookCwd); ok {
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
			var args struct {
				Plan string `json:"plan"`
			}
			_ = json.Unmarshal(in.ToolInput, &args)
			if strings.TrimSpace(args.Plan) != "" {
				s.maybePublishFallbackPlan(id, args.Plan)
			}

		case "Bash":
			snap, ok := s.popBashSnapshot(snapKey)
			if !ok && snapKey != id+":bash" {
				snap, ok = s.popBashSnapshot(id + ":bash")
			}
			if ok {
				after := git.SnapshotWorkspaceDirty(r.Context(), snap.rootDir, snap.extraRoots)
				fileTouches, newRepos := git.DiffWorkspaceSnapshots(snap.repos, after)
				for _, repoRoot := range newRepos {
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

	agent, err := s.store.UpdateAgent(id, update)
	if err != nil {
		writeStoreError(w, err)
		return
	}

	statusChanged := agent.Status != prevStatus || agent.StatusDetail != prevDetail || agent.ClaudeSessionID != prevSessionID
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
	if r.URL.Query().Get("claude") == "1" {
		switch {
		case eventName == "SessionStart":
			writeJSON(w, http.StatusOK, map[string]any{
				"hookSpecificOutput": map[string]any{
					"hookEventName":     "SessionStart",
					"additionalContext": terminal.HarborSystemPrompt,
				},
			})
			return
		case eventName == "UserPromptSubmit" && promptRequestsPlan(in.Prompt):
			log.Printf("hook agent=%s event=UserPromptSubmit injectedPlanHint=true", id)
			writeJSON(w, http.StatusOK, map[string]any{
				"hookSpecificOutput": map[string]any{
					"hookEventName":     "UserPromptSubmit",
					"additionalContext": `HARBOR PLAN MODE REMINDER: The user is asking for a plan. Before finishing your reply, load mcp__harbor__harbor_submit_plan (via ToolSearch with query "select:mcp__harbor__harbor_submit_plan" if deferred) and call it with concise, easy-to-scan pointer steps (short title, 1-2 sentence summary, crisp 1-sentence step details with file refs, open questions, and key risks). Then keep your terminal reply brief (1-2 lines pointing to Harbor's Plan tab) instead of printing the full plan in the terminal.`,
				},
			})
			return
		default:
			writeJSON(w, http.StatusOK, map[string]any{})
			return
		}
	}
	writeJSON(w, http.StatusOK, agent)
}
