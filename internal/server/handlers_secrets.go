package server

import (
	"errors"
	"net/http"

	"harbor/internal/events"
	"harbor/internal/model"
	"harbor/internal/secrets"
)

func writeSecretError(w http.ResponseWriter, err error) {
	switch {
	case errors.Is(err, secrets.ErrNotFound):
		writeError(w, http.StatusNotFound, err.Error())
	case errors.Is(err, secrets.ErrDuplicateKey):
		writeError(w, http.StatusConflict, err.Error())
	case errors.Is(err, secrets.ErrInvalidInput):
		writeError(w, http.StatusBadRequest, err.Error())
	default:
		writeError(w, http.StatusInternalServerError, err.Error())
	}
}

func (s *Server) broadcastSecretsUpdated() {
	if s.broker == nil {
		return
	}
	s.broker.Publish(events.Event{
		Type: "secrets.updated",
	})
}

func (s *Server) handleListSecrets(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.vault == nil {
		writeJSON(w, http.StatusOK, map[string]any{
			"secrets":    []model.SecretEntry{},
			"keyBackend": "unavailable",
		})
		return
	}
	envFilter := r.URL.Query().Get("env")
	writeJSON(w, http.StatusOK, map[string]any{
		"secrets":    s.vault.List(envFilter),
		"keyBackend": s.vault.KeyBackend(),
	})
}

func (s *Server) handleCreateSecret(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.vault == nil {
		writeError(w, http.StatusServiceUnavailable, "secrets vault unavailable")
		return
	}
	var in model.UpsertSecretInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	entry, err := s.vault.Create(in)
	if err != nil {
		writeSecretError(w, err)
		return
	}
	s.broadcastSecretsUpdated()
	writeJSON(w, http.StatusCreated, entry)
}

func (s *Server) handleUpdateSecret(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.vault == nil {
		writeError(w, http.StatusServiceUnavailable, "secrets vault unavailable")
		return
	}
	id := r.PathValue("id")
	var in model.UpdateSecretInput
	if err := decodeJSON(w, r, &in); err != nil {
		writeError(w, http.StatusBadRequest, err.Error())
		return
	}
	entry, err := s.vault.Update(id, in)
	if err != nil {
		writeSecretError(w, err)
		return
	}
	s.broadcastSecretsUpdated()
	writeJSON(w, http.StatusOK, entry)
}

func (s *Server) handleDeleteSecret(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.vault == nil {
		writeError(w, http.StatusServiceUnavailable, "secrets vault unavailable")
		return
	}
	id := r.PathValue("id")
	if err := s.vault.Delete(id); err != nil {
		writeSecretError(w, err)
		return
	}
	s.broadcastSecretsUpdated()
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) handleRevealSecret(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if s.vault == nil {
		writeError(w, http.StatusServiceUnavailable, "secrets vault unavailable")
		return
	}
	id := r.PathValue("id")
	val, err := s.vault.Reveal(id)
	if err != nil {
		writeSecretError(w, err)
		return
	}
	writeJSON(w, http.StatusOK, map[string]string{
		"value": val,
	})
}
