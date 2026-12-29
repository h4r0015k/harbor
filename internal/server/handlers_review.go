package server

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"harbor/internal/events"
	"harbor/internal/git"
	"harbor/internal/model"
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
	executingNow := saved.Status == model.PlanStatusExecuting && (prev == nil || prev.Status != model.PlanStatusExecuting)
	if executingNow {
		if touched, changed, tErr := s.touchAndPublishAgent(id, 0); tErr == nil && !changed {
			s.broker.Publish(events.Event{
				Type:    "agent.updated",
				AgentID: id,
				Payload: touched,
			})
		}
	} else if agent, ok := s.store.GetAgent(id); ok {
		s.broker.Publish(events.Event{
			Type:    "agent.updated",
			AgentID: id,
			Payload: agent,
		})
	}
	if executingNow {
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
			Status:        &status,
			StatusDetail:  &detail,
			TouchLastUsed: true,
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
