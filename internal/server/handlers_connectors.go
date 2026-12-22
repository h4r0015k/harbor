package server

import (
	"errors"
	"io"
	"maps"
	"net/http"
	"strings"

	"harbor/internal/connectors"
	"harbor/internal/events"
	"harbor/internal/model"
)

func writeConnectorError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, connectors.ErrNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, connectors.ErrInvalidInput):
		writeError(w, http.StatusBadRequest, err.Error())
	case errors.Is(err, connectors.ErrConflict):
		writeError(w, http.StatusConflict, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, err.Error())
	}
}

func (s *Server) publishHooksUpdated() {
	s.broker.Publish(events.Event{
		Type:    "hooks.updated",
		Payload: s.connectors.ListHooks(),
	})
}

func (s *Server) handleListConnectors(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.connectors.ListHooks())
}

func (s *Server) handleCreateConnector(w http.ResponseWriter, r *http.Request) {
	var in model.CreateConnectorInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	hook, err := s.connectors.CreateHook(in)
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	s.publishHooksUpdated()
	writeJSON(w, http.StatusCreated, hook)
}

func (s *Server) handleUpdateConnector(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	var in model.UpdateConnectorInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	hook, err := s.connectors.UpdateHook(id, in)
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	s.publishHooksUpdated()
	writeJSON(w, http.StatusOK, hook)
}

func (s *Server) handleDeleteConnector(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	cancelled, err := s.connectors.DeleteHook(id)
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	for _, item := range cancelled {
		s.broker.Publish(events.Event{Type: "hook.outbox", Payload: item})
	}
	s.publishHooksUpdated()
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleRotateConnectorToken(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	hook, err := s.connectors.RotateToken(id)
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	s.publishHooksUpdated()
	writeJSON(w, http.StatusOK, hook)
}

func (s *Server) handleTestConnector(w http.ResponseWriter, r *http.Request) {
	id := r.PathValue("id")
	hook, ok := s.connectors.GetHook(id)
	if !ok {
		writeError(w, http.StatusNotFound, "connector not found")
		return
	}
	res := connectors.TestOutbound(r.Context(), hook, s.vault)
	writeJSON(w, http.StatusOK, res)
}

func (s *Server) handleListConnectorInbox(w http.ResponseWriter, r *http.Request) {
	hookID := r.URL.Query().Get("hookId")
	status := r.URL.Query().Get("status")
	writeJSON(w, http.StatusOK, s.connectors.ListInbox(hookID, status))
}

func (s *Server) handleDispatchConnectorInbox(w http.ResponseWriter, r *http.Request) {
	itemID := r.PathValue("itemId")
	item, ok := s.connectors.GetInboxItem(itemID)
	if !ok {
		writeError(w, http.StatusNotFound, "inbox item not found")
		return
	}
	hook, hookOK := s.connectors.GetHook(item.HookID)
	if !hookOK {
		hook = model.ConnectorHook{ID: item.HookID, Name: item.HookName}
	}

	var body struct {
		Cwd     string `json:"cwd,omitempty"`
		AgentID string `json:"agentId,omitempty"`
	}
	if r.Body != nil && r.ContentLength != 0 {
		if err := decodeJSON(w, r, &body); err != nil && !errors.Is(err, io.EOF) {
			writeError(w, http.StatusBadRequest, err.Error())
			return
		}
	}

	updated, err := s.dispatchInboxItemToSession(item, hook, body.Cwd, body.AgentID)
	if err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	s.broker.Publish(events.Event{
		Type:    "hook.inbound",
		Payload: updated,
	})
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleUpdateConnectorInbox(w http.ResponseWriter, r *http.Request) {
	itemID := r.PathValue("itemId")
	var body struct {
		Status string `json:"status"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	updated, err := s.connectors.UpdateInboxItem(itemID, strings.TrimSpace(body.Status), "", "")
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	s.broker.Publish(events.Event{
		Type:    "hook.inbound",
		Payload: updated,
	})
	writeJSON(w, http.StatusOK, updated)
}

func (s *Server) handleDeleteConnectorInbox(w http.ResponseWriter, r *http.Request) {
	itemID := r.PathValue("itemId")
	if err := s.connectors.DeleteInboxItem(itemID); err != nil {
		writeConnectorError(w, err)
		return
	}
	s.broker.Publish(events.Event{
		Type:    "hook.inbox.deleted",
		Payload: map[string]string{"id": itemID},
	})
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleListConnectorOutbox(w http.ResponseWriter, _ *http.Request) {
	writeJSON(w, http.StatusOK, s.connectors.ListOutbox())
}

func (s *Server) handleResolveConnectorOutbox(w http.ResponseWriter, r *http.Request) {
	pushID := r.PathValue("pushId")
	item, ok := s.connectors.GetOutboxItem(pushID)
	if !ok {
		writeError(w, http.StatusNotFound, "outbox item not found")
		return
	}
	if item.Status != "pending" {
		writeError(w, http.StatusConflict, "outbox item already resolved")
		return
	}

	var body struct {
		Decision string         `json:"decision"` // "approve" | "deny"
		Payload  map[string]any `json:"payload,omitempty"`
		Reason   string         `json:"reason,omitempty"`
	}
	if err := decodeJSON(w, r, &body); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}

	decision := strings.ToLower(strings.TrimSpace(body.Decision))
	if decision != "approve" && decision != "deny" {
		writeError(w, http.StatusBadRequest, "decision must be approve or deny")
		return
	}

	switch decision {
	case "deny":
		if _, err := s.connectors.ClaimOutboxItem(pushID, "pending", "denied"); err != nil {
			writeConnectorError(w, err)
			return
		}
		reason := strings.TrimSpace(body.Reason)
		if reason == "" {
			reason = "Denied by user in Harbor"
		}
		updated, err := s.connectors.UpdateOutboxItem(pushID, "denied", "", reason, nil)
		if err != nil {
			writeConnectorError(w, err)
			return
		}
		s.connectors.ResolveWaiter(pushID, connectors.PushResolution{Item: updated})
		s.broker.Publish(events.Event{Type: "hook.outbox", Payload: updated})
		writeJSON(w, http.StatusOK, updated)

	case "approve":
		hook, hookOK := s.connectors.GetHook(item.HookID)
		if !hookOK {
			writeError(w, http.StatusNotFound, "connector hook no longer exists")
			return
		}
		claimed, err := s.connectors.ClaimOutboxItem(pushID, "pending", "sending")
		if err != nil {
			writeConnectorError(w, err)
			return
		}
		payload := claimed.Payload
		if body.Payload != nil {
			payload = maps.Clone(body.Payload)
		}
		out, _, execErr := connectors.ExecuteOutbound(r.Context(), hook, s.vault, connectors.OutboundRequest{
			Action:     claimed.Action,
			ExternalID: claimed.ExternalID,
			Payload:    payload,
		})
		status := "sent"
		errMsg := ""
		if execErr != nil {
			status = "failed"
			errMsg = execErr.Error()
		}
		updated, err := s.connectors.UpdateOutboxItem(pushID, status, out, errMsg, payload)
		if err != nil {
			writeConnectorError(w, err)
			return
		}
		s.connectors.ResolveWaiter(pushID, connectors.PushResolution{Item: updated, Err: execErr})
		s.broker.Publish(events.Event{Type: "hook.outbox", Payload: updated})
		writeJSON(w, http.StatusOK, updated)
	}
}

func (s *Server) handleRetryConnectorOutbox(w http.ResponseWriter, r *http.Request) {
	pushID := r.PathValue("pushId")
	item, ok := s.connectors.GetOutboxItem(pushID)
	if !ok {
		writeError(w, http.StatusNotFound, "outbox item not found")
		return
	}
	if item.Status != "failed" {
		writeError(w, http.StatusConflict, "only failed outbox items can be retried")
		return
	}
	hook, hookOK := s.connectors.GetHook(item.HookID)
	if !hookOK {
		writeError(w, http.StatusNotFound, "connector hook no longer exists")
		return
	}
	claimed, err := s.connectors.ClaimOutboxItem(pushID, "failed", "sending")
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	out, _, execErr := connectors.ExecuteOutbound(r.Context(), hook, s.vault, connectors.OutboundRequest{
		Action:     claimed.Action,
		ExternalID: claimed.ExternalID,
		Payload:    claimed.Payload,
	})
	status := "sent"
	errMsg := ""
	if execErr != nil {
		status = "failed"
		errMsg = execErr.Error()
	}
	updated, err := s.connectors.UpdateOutboxItem(pushID, status, out, errMsg, nil)
	if err != nil {
		writeConnectorError(w, err)
		return
	}
	s.broker.Publish(events.Event{Type: "hook.outbox", Payload: updated})
	writeJSON(w, http.StatusOK, updated)
}
