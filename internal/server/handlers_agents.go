package server

import (
	"net/http"
	"strings"
	"time"

	"harbor/internal/events"
	"harbor/internal/model"
)

func (s *Server) handleHealth(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, map[string]bool{"ok": true})
}

func (s *Server) handleListAgents(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.store.ListAgents())
}

func (s *Server) handleCreateAgent(w http.ResponseWriter, r *http.Request) {
	var in model.CreateAgentInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	agent, err := s.store.CreateAgent(in)
	if err != nil {
		writeStoreError(w, err)
		return
	}

	if s.watcher != nil {
		s.watcher.SyncAgent(agent)
	}
	go s.refreshAgentDiff(agent.ID)

	s.broker.Publish(events.Event{
		Type:    "agent.created",
		AgentID: agent.ID,
		Payload: agent,
	})
	writeJSON(w, http.StatusCreated, agent)
}

func (s *Server) handleUpdateAgent(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in model.UpdateAgentInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	agent, reparented, err := s.store.UpdateAgentWithChildren(id, in)
	if err != nil {
		writeStoreError(w, err)
		return
	}

	s.broker.Publish(events.Event{
		Type:    "agent.updated",
		AgentID: agent.ID,
		Payload: agent,
	})
	for _, child := range reparented {
		s.broker.Publish(events.Event{
			Type:    "agent.updated",
			AgentID: child.ID,
			Payload: child,
		})
	}
	writeJSON(w, http.StatusOK, agent)
}

func (s *Server) handleDeleteAgent(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	if err := s.store.DeleteAgent(id); err != nil {
		writeStoreError(w, err)
		return
	}
	if s.watcher != nil {
		s.watcher.RemoveAgent(id)
	}
	s.term.CleanupAgent(id)
	if s.mcpHandler != nil {
		s.mcpHandler.ClearAgentSecretGrants(id)
	}
	s.invalidateDeployCache(id)
	s.invalidatePRCache(id)
	cleanupAgentAttachments(id)
	s.bashMu.Lock()
	delete(s.bashSnaps, id)
	prefix := id + ":"
	for k := range s.bashSnaps {
		if strings.HasPrefix(k, prefix) {
			delete(s.bashSnaps, k)
		}
	}
	s.bashMu.Unlock()

	s.broker.Publish(events.Event{
		Type:    "agent.deleted",
		AgentID: id,
	})
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) setAgentArchived(w http.ResponseWriter, id string, archived bool) {
	status := model.AgentStatusIdle
	detail := "Restored"
	if archived {
		detail = "Archived"
	}
	agent, err := s.store.UpdateAgent(id, model.UpdateAgentInput{
		Archived:      &archived,
		Status:        &status,
		StatusDetail:  &detail,
		TouchLastUsed: !archived,
	})
	if err != nil {
		writeStoreError(w, err)
		return
	}
	if archived {
		if s.watcher != nil {
			s.watcher.RemoveAgent(id)
		}
		s.term.CleanupAgent(id)
		if s.mcpHandler != nil {
			s.mcpHandler.ClearAgentSecretGrants(id)
		}
	} else {
		if s.watcher != nil {
			s.watcher.SyncAgent(agent)
		}
		go s.refreshAgentDiff(id)
	}
	s.broker.Publish(events.Event{
		Type:    "agent.updated",
		AgentID: id,
		Payload: agent,
	})
	writeJSON(w, http.StatusOK, agent)
}

func (s *Server) handleArchiveAgent(w http.ResponseWriter, r *http.Request) {
	s.setAgentArchived(w, r.PathValue("id"), true)
}

func (s *Server) handleRestoreAgent(w http.ResponseWriter, r *http.Request) {
	s.setAgentArchived(w, r.PathValue("id"), false)
}

func (s *Server) touchAndPublishAgent(id string, minInterval time.Duration) (model.Agent, bool, error) {
	agent, changed, err := s.store.TouchAgent(id, minInterval)
	if err != nil {
		return model.Agent{}, false, err
	}
	if changed {
		s.broker.Publish(events.Event{
			Type:    "agent.updated",
			AgentID: id,
			Payload: agent,
		})
	}
	return agent, changed, nil
}

func (s *Server) handleTouchAgent(w http.ResponseWriter, r *http.Request) {
	agent, _, err := s.touchAndPublishAgent(r.PathValue("id"), 5*time.Second)
	if err != nil {
		writeStoreError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, agent)
}

func (s *Server) handleAddTarget(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in model.CreateTargetInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	target, err := s.store.AddTarget(id, in)
	if err != nil {
		writeStoreError(w, err)
		return
	}

	if agent, ok := s.store.GetAgent(id); ok {
		s.invalidatePRCache(id)
		s.invalidateDeployCache(id)
		if s.watcher != nil {
			s.watcher.SyncAgent(agent)
		}
		go s.refreshAgentDiff(id)
		s.broker.Publish(events.Event{
			Type:    "agent.updated",
			AgentID: id,
			Payload: agent,
		})
	}
	writeJSON(w, http.StatusCreated, target)
}

func (s *Server) handleRemoveTarget(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	targetID := r.PathValue("targetId")
	if err := s.store.RemoveTarget(id, targetID); err != nil {
		writeStoreError(w, err)
		return
	}

	if agent, ok := s.store.GetAgent(id); ok {
		s.invalidatePRCache(id)
		s.invalidateDeployCache(id)
		if s.watcher != nil {
			s.watcher.SyncAgent(agent)
		}
		go s.refreshAgentDiff(id)
		s.broker.Publish(events.Event{
			Type:    "agent.updated",
			AgentID: id,
			Payload: agent,
		})
	}
	w.WriteHeader(http.StatusNoContent)
}
