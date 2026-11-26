package server

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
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
		msg := fmt.Sprintf("Plan v%d (%s) approved. Execute the approved steps and report progress via harbor_update_plan_step.\r", saved.Version, saved.Title)
		_ = s.term.Write(id, []byte(msg))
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

func (s *Server) refreshAgentDiff(agentID string) {
	agent, ok := s.store.GetAgent(agentID)
	if !ok {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()

	files, hasReal, branches := git.CollectAgentDiffs(ctx, agent, model.DiffModeWorking)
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
	rawMode := r.URL.Query().Get("mode")
	mode := model.DiffModeWorking
	if rawMode != "" {
		switch model.DiffMode(rawMode) {
		case model.DiffModeWorking, model.DiffModeBranch:
			mode = model.DiffMode(rawMode)
		default:
			writeError(w, http.StatusBadRequest, "mode must be working or branch")
			return
		}
	}

	agent, ok := s.store.GetAgent(id)
	if !ok {
		writeError(w, http.StatusNotFound, "agent not found")
		return
	}

	files, hasReal, branches := git.CollectAgentDiffs(r.Context(), agent, mode)
	if hasReal {
		if mode == model.DiffModeWorking {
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
	injected := s.term.Write(id, []byte(prompt+"\r")) == nil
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

func (s *Server) handleHook(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in model.HookEventInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	eventName := in.Event
	if eventName == "" {
		eventName = in.HookEventName
	}

	status := in.Status
	if status == "" {
		switch eventName {
		case "Stop":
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
	if detail != "" {
		update.StatusDetail = &detail
	}

	agent, err := s.store.UpdateAgent(id, update)
	if err != nil {
		writeStoreError(w, err)
		return
	}

	s.broker.Publish(events.Event{
		Type:    "agent.updated",
		AgentID: id,
		Payload: agent,
	})
	writeJSON(w, http.StatusOK, agent)
}
